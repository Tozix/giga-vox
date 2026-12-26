package pipeline

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/tozix/giga-vox/worker/internal/audio"
	"github.com/tozix/giga-vox/worker/internal/ws"
)

func TestClassifyError(t *testing.T) {
	cases := []struct {
		err           error
		wantCode      string
		wantRetryable bool
	}{
		{fmt.Errorf("wrap: %w", audio.ErrSSRFBlocked), "ssrf_blocked", false},
		{fmt.Errorf("wrap: %w", audio.ErrFileTooLarge), "file_too_large", false},
		{fmt.Errorf("wrap: %w", audio.ErrDownload), "download_failed", true},
		{fmt.Errorf("wrap: %w", audio.ErrDurationExceeded), "duration_exceeded", false},
		{fmt.Errorf("wrap: %w", audio.ErrFFmpegFailed), "ffmpeg_failed", false},
		{fmt.Errorf("wrap: %w", ErrDiarizationFailed), "diarization_failed", false},
		{fmt.Errorf("wrap: %w", ErrASRFailed), "asr_failed", false},
		{context.DeadlineExceeded, "timeout", true},
		{fmt.Errorf("unexpected"), "internal", false},
	}

	for _, tc := range cases {
		code, retryable := ClassifyError(tc.err)
		if code != tc.wantCode || retryable != tc.wantRetryable {
			t.Errorf("ClassifyError(%v) = (%q, %v), want (%q, %v)", tc.err, code, retryable, tc.wantCode, tc.wantRetryable)
		}
	}
}

func TestFormatSpeakerTexts(t *testing.T) {
	segs := []ws.TranscriptSegment{
		{Start: 0.0, End: 5.2, Speaker: "Спикер 1", Role: "operator", Text: "Здравствуйте!"},
		{Start: 5.5, End: 12.1, Speaker: "Спикер 2", Role: "client", Text: "Добрый день."},
	}
	plain, withTS := formatSpeakerTexts(segs)
	if !strings.Contains(plain, "Спикер 1 (оператор): Здравствуйте!") || !strings.Contains(plain, "Спикер 2 (клиент): Добрый день.") {
		t.Fatalf("unexpected plain speaker text: %q", plain)
	}
	if !strings.Contains(withTS, "[0:00 - 0:05] Спикер 1 (оператор): Здравствуйте!") || !strings.Contains(withTS, "[0:05 - 0:12] Спикер 2 (клиент): Добрый день.") {
		t.Fatalf("unexpected timestamped speaker text: %q", withTS)
	}
}
