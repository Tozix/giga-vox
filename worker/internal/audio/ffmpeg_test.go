package audio

import (
	"context"
	"encoding/binary"
	"errors"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func writeTestWAV(t *testing.T, path string, sampleRate int, durationSec float64) {
	t.Helper()
	numSamples := int(float64(sampleRate) * durationSec)
	dataSize := uint32(numSamples * 2)
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	// RIFF header
	_, _ = f.Write([]byte("RIFF"))
	_ = binary.Write(f, binary.LittleEndian, uint32(36+dataSize))
	_, _ = f.Write([]byte("WAVE"))

	// fmt chunk
	_, _ = f.Write([]byte("fmt "))
	_ = binary.Write(f, binary.LittleEndian, uint32(16))
	_ = binary.Write(f, binary.LittleEndian, uint16(1)) // PCM
	_ = binary.Write(f, binary.LittleEndian, uint16(1)) // mono
	_ = binary.Write(f, binary.LittleEndian, uint32(sampleRate))
	_ = binary.Write(f, binary.LittleEndian, uint32(sampleRate*2))
	_ = binary.Write(f, binary.LittleEndian, uint16(2))
	_ = binary.Write(f, binary.LittleEndian, uint16(16))

	// data chunk
	_, _ = f.Write([]byte("data"))
	_ = binary.Write(f, binary.LittleEndian, dataSize)
	for i := 0; i < numSamples; i++ {
		val := int16(16000 * math.Sin(2*math.Pi*440*float64(i)/float64(sampleRate)))
		_ = binary.Write(f, binary.LittleEndian, val)
	}
}

func TestConvertToWAV16kMonoAndDurationLimit(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed in test environment")
	}

	dir := t.TempDir()
	inPath := filepath.Join(dir, "in_8k.wav")
	writeTestWAV(t, inPath, 8000, 1.5)

	samples, dur, err := ConvertToWAV16kMono(context.Background(), inPath, 1, 10)
	if err != nil {
		t.Fatalf("ConvertToWAV16kMono failed: %v", err)
	}
	if math.Abs(dur-1.5) > 0.1 {
		t.Fatalf("duration = %.3f, want ~1.5", dur)
	}
	if len(samples) < 22000 || len(samples) > 26000 {
		t.Fatalf("unexpected resampled sample count: %d", len(samples))
	}

	// Enforce MAX_AUDIO_DURATION_SEC
	_, _, err = ConvertToWAV16kMono(context.Background(), inPath, 1, 1)
	if !errors.Is(err, ErrDurationExceeded) {
		t.Fatalf("expected ErrDurationExceeded, got %v", err)
	}
}

func TestReadWAV16kMonoRejectsInvalid(t *testing.T) {
	p := filepath.Join(t.TempDir(), "bad.wav")
	if err := os.WriteFile(p, []byte("not-a-wav-file"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ReadWAV16kMono(p); err == nil {
		t.Fatalf("expected error on invalid WAV")
	}
}

func TestReadWAV16kMonoBoundedRejectsHugeChunkWithoutOOM(t *testing.T) {
	dir := t.TempDir()

	// 1. Malformed WAV claiming ~2 GiB data chunk in a 44-byte file must be rejected before allocation.
	hugePath := filepath.Join(dir, "huge_header.wav")
	f, err := os.Create(hugePath)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.Write([]byte("RIFF"))
	_ = binary.Write(f, binary.LittleEndian, uint32(0x7FFFFFF0))
	_, _ = f.Write([]byte("WAVE"))
	_, _ = f.Write([]byte("fmt "))
	_ = binary.Write(f, binary.LittleEndian, uint32(16))
	_ = binary.Write(f, binary.LittleEndian, uint16(1))
	_ = binary.Write(f, binary.LittleEndian, uint16(1))
	_ = binary.Write(f, binary.LittleEndian, uint32(TargetSampleRate))
	_ = binary.Write(f, binary.LittleEndian, uint32(TargetSampleRate*2))
	_ = binary.Write(f, binary.LittleEndian, uint16(2))
	_ = binary.Write(f, binary.LittleEndian, uint16(16))
	_, _ = f.Write([]byte("data"))
	_ = binary.Write(f, binary.LittleEndian, uint32(0x7FFFFFF0)) // ~2 GiB claimed
	_ = f.Close()

	if _, _, err := ReadWAV16kMonoBounded(hugePath, 10); !errors.Is(err, ErrDurationExceeded) {
		t.Fatalf("expected ErrDurationExceeded for huge data chunkSize, got %v", err)
	}

	// 2. Streaming WAV (0xFFFFFFFF) exceeding (maxDurationSec+1) seconds must be capped and rejected.
	streamPath := filepath.Join(dir, "streaming_over_limit.wav")
	sf, err := os.Create(streamPath)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = sf.Write([]byte("RIFF"))
	_ = binary.Write(sf, binary.LittleEndian, uint32(0xFFFFFFFF))
	_, _ = sf.Write([]byte("WAVE"))
	_, _ = sf.Write([]byte("fmt "))
	_ = binary.Write(sf, binary.LittleEndian, uint32(16))
	_ = binary.Write(sf, binary.LittleEndian, uint16(1))
	_ = binary.Write(sf, binary.LittleEndian, uint16(1))
	_ = binary.Write(sf, binary.LittleEndian, uint32(TargetSampleRate))
	_ = binary.Write(sf, binary.LittleEndian, uint32(TargetSampleRate*2))
	_ = binary.Write(sf, binary.LittleEndian, uint16(2))
	_ = binary.Write(sf, binary.LittleEndian, uint16(16))
	_, _ = sf.Write([]byte("data"))
	_ = binary.Write(sf, binary.LittleEndian, uint32(0xFFFFFFFF))
	// Write 3 seconds of PCM (3 * 16000 * 2 = 96000 bytes) while maxDurationSec=1 (cap 2s = 64000 bytes).
	_, _ = sf.Write(make([]byte, 3*TargetSampleRate*2))
	_ = sf.Close()

	if _, _, err := ReadWAV16kMonoBounded(streamPath, 1); !errors.Is(err, ErrDurationExceeded) {
		t.Fatalf("expected ErrDurationExceeded for streaming WAV over limit, got %v", err)
	}
}
