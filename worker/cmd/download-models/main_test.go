package main

import (
	"path/filepath"
	"testing"
)

func TestSafeJoinBlocksZipSlip(t *testing.T) {
	base := t.TempDir()

	if _, err := safeJoin(base, "encoder.int8.onnx"); err != nil {
		t.Fatalf("valid relative path rejected: %v", err)
	}
	if got, err := safeJoin(base, "sub/tokens.txt"); err != nil || got != filepath.Join(base, "sub", "tokens.txt") {
		t.Fatalf("valid nested path failed: got=%q err=%v", got, err)
	}

	bad := []string{
		"../outside.txt",
		"../../etc/passwd",
		"/etc/passwd",
		"sub/../../outside.txt",
	}
	for _, p := range bad {
		if _, err := safeJoin(base, p); err == nil {
			t.Errorf("zip-slip path %q should be rejected", p)
		}
	}
}

func TestStripTopDir(t *testing.T) {
	cases := map[string]string{
		"sherpa-onnx-gigaam/encoder.int8.onnx": "encoder.int8.onnx",
		"./sherpa-onnx-gigaam/tokens.txt":      "tokens.txt",
		"sherpa-onnx-gigaam/":                  "",
		"model.onnx":                           "model.onnx",
	}
	for in, want := range cases {
		if got := stripTopDir(in); got != want {
			t.Errorf("stripTopDir(%q) = %q, want %q", in, got, want)
		}
	}
}
