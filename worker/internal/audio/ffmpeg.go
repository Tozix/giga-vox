package audio

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
)

const (
	TargetSampleRate      = 16000
	defaultMaxDurationSec = 7200
	maxFmtChunkBytes      = 64 * 1024
)

var (
	ErrFFmpegFailed     = errors.New("ffmpeg_failed")
	ErrDurationExceeded = errors.New("duration_exceeded")
)

// ConvertToWAV16kMono runs ffmpeg to normalize any audio input into 16kHz mono float32 PCM samples.
// The intermediate temporary WAV file is always removed before returning.
func ConvertToWAV16kMono(ctx context.Context, inputPath string, ffmpegThreads int, maxDurationSec int) ([]float32, float64, error) {
	if ffmpegThreads < 1 {
		ffmpegThreads = 1
	}

	tmpWAV, err := os.CreateTemp("", "gigavox-wav-*.wav")
	if err != nil {
		return nil, 0, fmt.Errorf("%w: create temp wav: %v", ErrFFmpegFailed, err)
	}
	wavPath := tmpWAV.Name()
	_ = tmpWAV.Close()
	defer os.Remove(wavPath)

	args := []string{
		"-nostdin",
		"-y",
		"-hide_banner",
		"-loglevel", "error",
		"-threads", strconv.Itoa(ffmpegThreads),
		"-i", inputPath,
		"-ac", "1",
		"-ar", strconv.Itoa(TargetSampleRate),
		"-sample_fmt", "s16",
	}
	if maxDurationSec > 0 {
		// Stop decoding right past maxDurationSec so long compressed files cannot exhaust disk space.
		args = append(args, "-t", strconv.Itoa(maxDurationSec+1))
	}
	args = append(args, "-f", "wav", wavPath)

	cmd := exec.CommandContext(ctx, "ffmpeg", args...)
	var stderr boundedBuffer
	stderr.limit = 4096
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, 0, ctx.Err()
		}
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return nil, 0, fmt.Errorf("%w: %v (%s)", ErrFFmpegFailed, err, msg)
		}
		return nil, 0, fmt.Errorf("%w: %v", ErrFFmpegFailed, err)
	}

	samples, sampleRate, err := ReadWAV16kMonoBounded(wavPath, maxDurationSec)
	if err != nil {
		if errors.Is(err, ErrDurationExceeded) {
			return nil, 0, err
		}
		return nil, 0, fmt.Errorf("%w: %v", ErrFFmpegFailed, err)
	}
	if sampleRate != TargetSampleRate {
		return nil, 0, fmt.Errorf("%w: expected %dHz WAV, got %dHz", ErrFFmpegFailed, TargetSampleRate, sampleRate)
	}

	durationSec := float64(len(samples)) / float64(sampleRate)
	if maxDurationSec > 0 && durationSec > float64(maxDurationSec) {
		return nil, durationSec, fmt.Errorf(
			"%w: audio duration %.1fs exceeds max %ds",
			ErrDurationExceeded, durationSec, maxDurationSec,
		)
	}

	return samples, durationSec, nil
}

// ReadWAV16kMono decodes a PCM 16-bit mono WAV file into float32 samples normalized to [-1, 1],
// enforcing the default maximum duration cap against oversized WAV allocations.
func ReadWAV16kMono(path string) ([]float32, int, error) {
	return ReadWAV16kMonoBounded(path, defaultMaxDurationSec)
}

// ReadWAV16kMonoBounded decodes a PCM 16-bit mono WAV file while capping data chunk allocations
// to (maxDurationSec + 1) * TargetSampleRate * 2 bytes before allocating PCM/sample buffers.
func ReadWAV16kMonoBounded(path string, maxDurationSec int) ([]float32, int, error) {
	capSec := maxDurationSec
	if capSec <= 0 {
		capSec = defaultMaxDurationSec
	}
	maxPCMBytes := int64(capSec+1) * TargetSampleRate * 2

	f, err := os.Open(path)
	if err != nil {
		return nil, 0, fmt.Errorf("open wav: %w", err)
	}
	defer f.Close()

	var header [12]byte
	if _, err := io.ReadFull(f, header[:]); err != nil {
		return nil, 0, fmt.Errorf("read RIFF header: %w", err)
	}
	if string(header[0:4]) != "RIFF" || string(header[8:12]) != "WAVE" {
		return nil, 0, errors.New("not a valid RIFF/WAVE file")
	}

	var (
		audioFormat   uint16
		numChannels   uint16
		sampleRate    uint32
		bitsPerSample uint16
		hasFmt        bool
		pcmBytes      []byte
	)

	var chunkHdr [8]byte
	for {
		_, err := io.ReadFull(f, chunkHdr[:])
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			break
		}
		if err != nil {
			return nil, 0, fmt.Errorf("read chunk header: %w", err)
		}
		chunkID := string(chunkHdr[0:4])
		chunkSize := int64(binary.LittleEndian.Uint32(chunkHdr[4:8]))

		switch chunkID {
		case "fmt ":
			if chunkSize < 16 || chunkSize > maxFmtChunkBytes {
				return nil, 0, fmt.Errorf("invalid fmt chunk size %d", chunkSize)
			}
			buf := make([]byte, chunkSize)
			if _, err := io.ReadFull(f, buf); err != nil {
				return nil, 0, fmt.Errorf("read fmt chunk: %w", err)
			}
			audioFormat = binary.LittleEndian.Uint16(buf[0:2])
			numChannels = binary.LittleEndian.Uint16(buf[2:4])
			sampleRate = binary.LittleEndian.Uint32(buf[4:8])
			bitsPerSample = binary.LittleEndian.Uint16(buf[14:16])
			hasFmt = true
		case "data":
			// Guard against malformed or streaming 0xFFFFFFFF chunk sizes before allocating memory.
			if chunkSize == 0xFFFFFFFF {
				pcmBytes, err = io.ReadAll(io.LimitReader(f, maxPCMBytes+2))
				if err == nil && int64(len(pcmBytes)) > maxPCMBytes {
					return nil, 0, fmt.Errorf(
						"%w: streaming WAV data exceeds max %d bytes (limit %ds)",
						ErrDurationExceeded, maxPCMBytes, capSec,
					)
				}
			} else {
				if chunkSize > maxPCMBytes {
					return nil, 0, fmt.Errorf(
						"%w: WAV data chunk size %d exceeds max %d bytes (limit %ds)",
						ErrDurationExceeded, chunkSize, maxPCMBytes, capSec,
					)
				}
				pcmBytes = make([]byte, chunkSize)
				var n int
				n, err = io.ReadFull(f, pcmBytes)
				if errors.Is(err, io.ErrUnexpectedEOF) {
					pcmBytes = pcmBytes[:n]
					err = nil
				}
			}
			if err != nil {
				return nil, 0, fmt.Errorf("read data chunk: %w", err)
			}
		default:
			if _, err := io.CopyN(io.Discard, f, chunkSize); err != nil {
				return nil, 0, fmt.Errorf("skip chunk %q: %w", chunkID, err)
			}
		}

		// RIFF chunks are word-aligned (padded to even byte count).
		if chunkSize%2 == 1 {
			_, _ = io.CopyN(io.Discard, f, 1)
		}

		if hasFmt && pcmBytes != nil {
			break
		}
	}

	if !hasFmt {
		return nil, 0, errors.New("WAV missing fmt chunk")
	}
	if audioFormat != 1 {
		return nil, 0, fmt.Errorf("unsupported WAV audio format %d (expected PCM=1)", audioFormat)
	}
	if numChannels != 1 {
		return nil, 0, fmt.Errorf("expected mono WAV, got %d channels", numChannels)
	}
	if bitsPerSample != 16 {
		return nil, 0, fmt.Errorf("expected 16-bit PCM WAV, got %d-bit", bitsPerSample)
	}

	numSamples := len(pcmBytes) / 2
	samples := make([]float32, numSamples)
	for i := 0; i < numSamples; i++ {
		s := int16(binary.LittleEndian.Uint16(pcmBytes[2*i : 2*i+2]))
		samples[i] = float32(s) / 32768.0
	}

	return samples, int(sampleRate), nil
}

type boundedBuffer struct {
	buf   bytes.Buffer
	limit int
}

func (b *boundedBuffer) Write(p []byte) (int, error) {
	if b.buf.Len() < b.limit {
		rem := b.limit - b.buf.Len()
		if len(p) > rem {
			_, _ = b.buf.Write(p[:rem])
		} else {
			_, _ = b.buf.Write(p)
		}
	}
	return len(p), nil
}

func (b *boundedBuffer) String() string {
	return b.buf.String()
}
