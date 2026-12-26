package asr

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolveModelAliases(t *testing.T) {
	both := []string{ModelV4RNNT, ModelV4CTC}
	rnntOnly := []string{ModelV4RNNT}

	cases := []struct {
		name      string
		req       string
		avail     []string
		wantModel string
		wantAlias bool
	}{
		{"default empty", "", rnntOnly, ModelV4RNNT, false},
		{"native v4_rnnt", "v4_rnnt", rnntOnly, ModelV4RNNT, false},
		{"native v4_ctc available", "v4_ctc", both, ModelV4CTC, false},
		{"v4_ctc fallback when missing", "v4_ctc", rnntOnly, ModelV4RNNT, true},
		{"legacy v3_e2e_rnnt", "v3_e2e_rnnt", both, ModelV4RNNT, true},
		{"legacy v2_rnnt", "v2_rnnt", rnntOnly, ModelV4RNNT, true},
		{"legacy multilingual_v2_rnnt", "multilingual_v2_rnnt", rnntOnly, ModelV4RNNT, true},
		{"legacy v3_ctc with ctc installed", "v3_ctc", both, ModelV4CTC, true},
		{"legacy v2_ctc without ctc installed", "v2_ctc", rnntOnly, ModelV4RNNT, true},
		{"unknown model falls back with warning", "whisper_large", rnntOnly, ModelV4RNNT, true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, aliased, warn := ResolveModel(tc.req, tc.avail)
			if got != tc.wantModel {
				t.Errorf("resolved = %q, want %q", got, tc.wantModel)
			}
			if aliased != tc.wantAlias {
				t.Errorf("aliased = %v, want %v (warn=%q)", aliased, tc.wantAlias, warn)
			}
			if tc.wantAlias && warn == "" {
				t.Errorf("expected non-empty warning when aliased=true")
			}
		})
	}
}

func TestStripPunctuationAndApplyMode(t *testing.T) {
	src := "  Привет, мир! Как дела — «хорошо» (2026)?  "
	wantRaw := "привет мир как дела хорошо 2026"
	if got := StripPunctuation(src); got != wantRaw {
		t.Fatalf("StripPunctuation = %q, want %q", got, wantRaw)
	}

	trBasic, rawBasic, normBasic := ApplyPunctuationMode(src, "basic")
	if normBasic != "Привет, мир! Как дела — «хорошо» (2026)?" {
		t.Fatalf("normalized = %q", normBasic)
	}
	if trBasic != normBasic || rawBasic != wantRaw {
		t.Fatalf("basic mode mismatch: tr=%q raw=%q norm=%q", trBasic, rawBasic, normBasic)
	}

	trNone, rawNone, normNone := ApplyPunctuationMode(src, "none")
	if trNone != wantRaw || rawNone != wantRaw || normNone != normBasic {
		t.Fatalf("none mode mismatch: tr=%q raw=%q norm=%q", trNone, rawNone, normNone)
	}
}

func TestUniformSplitAndMergeAndBoundSegments(t *testing.T) {
	sr := 16000
	audio55s := make([]float32, 55*sr)

	// Uniform fallback splits 55s into 25 + 25 + 5
	segs := UniformSplit(audio55s, sr, 25.0)
	if len(segs) != 3 {
		t.Fatalf("UniformSplit len = %d, want 3", len(segs))
	}
	if segs[0].Start != 0 || segs[0].End != 25 || segs[2].Start != 50 || segs[2].End != 55 {
		t.Fatalf("unexpected UniformSplit bounds: %+v", segs)
	}

	// Nil VAD falls back to uniform split on non-empty audio, returns nil on empty audio.
	var nilVAD *VAD
	if got := nilVAD.Detect(nil, sr); got != nil {
		t.Fatalf("expected nil on empty audio, got %v", got)
	}
	if got := nilVAD.Detect(audio55s, sr); len(got) != 3 {
		t.Fatalf("expected uniform fallback len 3, got %d", len(got))
	}

	// Short pause merge + long segment split
	raw := []Segment{
		{Start: 0.0, End: 4.0},
		{Start: 4.3, End: 8.0},   // gap 0.3s <= 0.5s -> merged with first (span 8.0s <= 20s)
		{Start: 12.0, End: 40.0}, // gap 4.0s > 0.5s; duration 28s > 20s -> split into 20s + 8s
	}
	merged := MergeAndBoundSegments(raw, audio55s, sr, 20.0, 0.5)
	if len(merged) != 3 {
		t.Fatalf("MergeAndBoundSegments len = %d, want 3 (got %+v)", len(merged), merged)
	}
	if merged[0].Start != 0 || merged[0].End != 8.0 {
		t.Errorf("merged[0] = [%.2f, %.2f], want [0, 8]", merged[0].Start, merged[0].End)
	}
	if merged[1].Start != 12.0 || merged[1].End != 32.0 {
		t.Errorf("merged[1] = [%.2f, %.2f], want [12, 32]", merged[1].Start, merged[1].End)
	}
	if merged[2].Start != 32.0 || merged[2].End != 40.0 {
		t.Errorf("merged[2] = [%.2f, %.2f], want [32, 40]", merged[2].Start, merged[2].End)
	}
}

func TestDiscoverModelFilesPrefersInt8(t *testing.T) {
	root := t.TempDir()
	rnntDir := filepath.Join(root, "gigaam-v4-rnnt")
	if err := os.MkdirAll(rnntDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"encoder.onnx", "encoder.int8.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"} {
		if err := os.WriteFile(filepath.Join(rnntDir, f), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	tf, ok := DiscoverTransducerFiles(root)
	if !ok {
		t.Fatalf("expected DiscoverTransducerFiles to succeed")
	}
	if filepath.Base(tf.Encoder) != "encoder.int8.onnx" {
		t.Fatalf("expected encoder.int8.onnx to be preferred, got %s", tf.Encoder)
	}
}
