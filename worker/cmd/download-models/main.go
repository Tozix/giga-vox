package main

import (
	"archive/tar"
	"bufio"
	"compress/bzip2"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	defaultGigaAMV4URL   = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28.tar.bz2"
	defaultSileroVADURL  = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx"
	defaultPyannoteURL   = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
	default3DSpeakerURL  = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"
	maxArchiveFileBytes  = 1024 * 1024 * 1024 // 1 GiB safety cap per extracted file
)

type artifact struct {
	Name           string
	URL            string
	ExpectedSHA256 string
	IsTarBz2       bool
	TargetPath     string // directory for tar.bz2, file path for direct .onnx
	SentinelFile   string // relative to TargetPath (for tar.bz2) or empty (uses TargetPath)
}

func main() {
	defaultDir := strings.TrimSpace(os.Getenv("MODELS_DIR"))
	if defaultDir == "" {
		defaultDir = "/app/models"
	}

	var (
		dir          = flag.String("dir", defaultDir, "Destination models directory")
		withDiar     = flag.Bool("diarization", false, "Also download speaker diarization models (pyannote-segmentation-3-0 + 3dspeaker)")
		verifySHA256 = flag.Bool("verify-sha256", false, "Verify downloaded/existing files against checksums.sha256 or *_SHA256 env vars")
		force        = flag.Bool("force", false, "Re-download even if model files already exist")
		timeoutSec   = flag.Int("timeout-sec", 600, "Per-artifact HTTP download timeout in seconds")
	)
	flag.Parse()

	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))

	if err := os.MkdirAll(*dir, 0o755); err != nil {
		logger.Error("failed to create models directory", "dir", *dir, "error", err)
		os.Exit(1)
	}

	gigaURL := strings.TrimSpace(os.Getenv("GIGAAM_V4_MODEL_URL"))
	if gigaURL == "" {
		gigaURL = defaultGigaAMV4URL
	}

	artifacts := []artifact{
		{
			Name:           "gigaam-v4-rnnt",
			URL:            gigaURL,
			ExpectedSHA256: strings.TrimSpace(os.Getenv("GIGAAM_V4_MODEL_SHA256")),
			IsTarBz2:       true,
			TargetPath:     filepath.Join(*dir, "gigaam-v4-rnnt"),
			SentinelFile:   "tokens.txt",
		},
		{
			Name:           "silero-vad",
			URL:            defaultSileroVADURL,
			ExpectedSHA256: strings.TrimSpace(os.Getenv("SILERO_VAD_SHA256")),
			IsTarBz2:       false,
			TargetPath:     filepath.Join(*dir, "silero_vad.onnx"),
		},
	}

	if *withDiar {
		artifacts = append(artifacts,
			artifact{
				Name:           "pyannote-segmentation-3-0",
				URL:            defaultPyannoteURL,
				ExpectedSHA256: strings.TrimSpace(os.Getenv("PYANNOTE_SEG_SHA256")),
				IsTarBz2:       true,
				TargetPath:     filepath.Join(*dir, "diarization", "pyannote-segmentation-3-0"),
				SentinelFile:   "model.onnx",
			},
			artifact{
				Name:           "3dspeaker-embedding",
				URL:            default3DSpeakerURL,
				ExpectedSHA256: strings.TrimSpace(os.Getenv("SPEAKER_EMB_SHA256")),
				IsTarBz2:       false,
				TargetPath:     filepath.Join(*dir, "diarization", "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"),
			},
		)
	}

	checksumFile := filepath.Join(*dir, "checksums.sha256")
	savedChecksums := loadChecksums(checksumFile)

	client := &http.Client{
		Timeout: time.Duration(*timeoutSec) * time.Second,
	}

	for _, art := range artifacts {
		expected := strings.ToLower(art.ExpectedSHA256)
		if expected == "" && *verifySHA256 {
			expected = savedChecksums[art.Name]
		}

		if !*force && isAlreadyPresent(art) {
			if !art.IsTarBz2 && *verifySHA256 && expected != "" {
				actual, err := hashFile(art.TargetPath)
				if err != nil {
					logger.Error("failed to hash existing model", "name", art.Name, "error", err)
					os.Exit(1)
				}
				if actual != expected {
					logger.Error("SHA256 mismatch on existing model", "name", art.Name, "expected", expected, "actual", actual)
					os.Exit(1)
				}
				logger.Info("model already present and verified", "name", art.Name, "sha256", actual)
				continue
			}
			logger.Info("model already present; skipping", "name", art.Name, "path", art.TargetPath)
			continue
		}

		logger.Info("downloading model artifact", "name", art.Name, "url", art.URL)
		shaHex, err := downloadAndInstall(context.Background(), client, art, expected)
		if err != nil {
			logger.Error("failed to download/install model", "name", art.Name, "error", err)
			os.Exit(1)
		}
		savedChecksums[art.Name] = shaHex
		logger.Info("model installed", "name", art.Name, "target", art.TargetPath, "sha256", shaHex)
	}

	if err := writeChecksums(checksumFile, savedChecksums); err != nil {
		logger.Warn("failed to write checksums.sha256", "error", err)
	}

	logger.Info("all requested models ready", "dir", *dir, "diarization", *withDiar)
}

func isAlreadyPresent(art artifact) bool {
	checkPath := art.TargetPath
	if art.IsTarBz2 && art.SentinelFile != "" {
		// Also accept model.int8.onnx if sentinel is model.onnx
		p1 := filepath.Join(art.TargetPath, art.SentinelFile)
		if info, err := os.Stat(p1); err == nil && !info.IsDir() {
			return true
		}
		if art.SentinelFile == "model.onnx" {
			p2 := filepath.Join(art.TargetPath, "model.int8.onnx")
			if info, err := os.Stat(p2); err == nil && !info.IsDir() {
				return true
			}
		}
		return false
	}
	info, err := os.Stat(checkPath)
	return err == nil && !info.IsDir() && info.Size() > 0
}

func downloadAndInstall(ctx context.Context, client *http.Client, art artifact, expectedSHA string) (string, error) {
	if err := os.MkdirAll(filepath.Dir(art.TargetPath), 0o755); err != nil {
		return "", err
	}

	tmpFile, err := os.CreateTemp(filepath.Dir(art.TargetPath), ".download-*")
	if err != nil {
		return "", err
	}
	tmpPath := tmpFile.Name()
	defer os.Remove(tmpPath)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, art.URL, nil)
	if err != nil {
		_ = tmpFile.Close()
		return "", err
	}
	req.Header.Set("User-Agent", "giga-vox-download-models/2.0")

	resp, err := client.Do(req)
	if err != nil {
		_ = tmpFile.Close()
		return "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		_ = tmpFile.Close()
		return "", fmt.Errorf("HTTP %d downloading %s", resp.StatusCode, art.URL)
	}

	hasher := sha256.New()
	if _, err := io.Copy(io.MultiWriter(tmpFile, hasher), resp.Body); err != nil {
		_ = tmpFile.Close()
		return "", err
	}
	if err := tmpFile.Close(); err != nil {
		return "", err
	}

	actualSHA := hex.EncodeToString(hasher.Sum(nil))
	if expectedSHA != "" && !strings.EqualFold(actualSHA, expectedSHA) {
		return "", fmt.Errorf("SHA256 mismatch for %s: expected %s, got %s", art.Name, expectedSHA, actualSHA)
	}

	if !art.IsTarBz2 {
		if err := os.Chmod(tmpPath, 0o644); err != nil {
			return "", err
		}
		if err := os.Rename(tmpPath, art.TargetPath); err != nil {
			return "", err
		}
		return actualSHA, nil
	}

	if err := extractTarBz2Safe(tmpPath, art.TargetPath); err != nil {
		return "", err
	}
	return actualSHA, nil
}

// extractTarBz2Safe unpacks a .tar.bz2 archive stripping the top-level directory and blocking zip-slip paths.
func extractTarBz2Safe(archivePath, destDir string) error {
	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer f.Close()

	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return err
	}
	cleanDest, err := filepath.Abs(destDir)
	if err != nil {
		return err
	}

	tr := tar.NewReader(bzip2.NewReader(f))
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("read tar header: %w", err)
		}

		// Strip leading top-level directory from sherpa-onnx release tarballs.
		relPath := stripTopDir(hdr.Name)
		if relPath == "" || relPath == "." {
			continue
		}

		target, err := safeJoin(cleanDest, relPath)
		if err != nil {
			return err
		}

		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
			if err != nil {
				return err
			}
			n, copyErr := io.Copy(out, io.LimitReader(tr, maxArchiveFileBytes+1))
			closeErr := out.Close()
			if copyErr != nil {
				return copyErr
			}
			if closeErr != nil {
				return closeErr
			}
			if n > maxArchiveFileBytes {
				return fmt.Errorf("archive entry %q exceeds size cap", hdr.Name)
			}
		case tar.TypeSymlink, tar.TypeLink:
			return fmt.Errorf("refusing symlink/hardlink entry %q in model archive", hdr.Name)
		}
	}
	return nil
}

func stripTopDir(name string) string {
	cleaned := strings.TrimPrefix(filepath.ToSlash(name), "./")
	cleaned = strings.TrimPrefix(cleaned, "/")
	if idx := strings.IndexByte(cleaned, '/'); idx >= 0 {
		return cleaned[idx+1:]
	}
	return cleaned
}

func safeJoin(baseDir, relPath string) (string, error) {
	cleaned := filepath.Clean(relPath)
	if filepath.IsAbs(cleaned) || cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("unsafe archive path %q (zip-slip blocked)", relPath)
	}
	target := filepath.Join(baseDir, cleaned)
	relToBase, err := filepath.Rel(baseDir, target)
	if err != nil || relToBase == ".." || strings.HasPrefix(relToBase, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("archive entry %q escapes destination directory", relPath)
	}
	return target, nil
}

func hashFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func loadChecksums(path string) map[string]string {
	out := make(map[string]string)
	f, err := os.Open(path)
	if err != nil {
		return out
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) == 2 {
			out[fields[1]] = strings.ToLower(fields[0])
		}
	}
	return out
}

func writeChecksums(path string, m map[string]string) error {
	var b strings.Builder
	for k, v := range m {
		if v != "" {
			fmt.Fprintf(&b, "%s  %s\n", v, k)
		}
	}
	return os.WriteFile(path, []byte(b.String()), 0o644)
}
