package asr

import (
	"strings"
	"unicode"
)

// NormalizePunctuationMode canonicalizes punctuation_mode values from Master offers.
func NormalizePunctuationMode(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "none", "off", "false", "raw":
		return "none"
	case "pro":
		return "pro"
	case "e2e":
		return "e2e"
	default:
		return "basic"
	}
}

// StripPunctuation removes punctuation marks, lowercases words, and normalizes whitespace.
// Used to derive raw_text from GigaAM v4 e2e punctuated output.
func StripPunctuation(text string) string {
	var b strings.Builder
	b.Grow(len(text))

	prevSpace := true
	for _, r := range text {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			b.WriteRune(unicode.ToLower(r))
			prevSpace = false
		case unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.IsSymbol(r):
			if !prevSpace {
				b.WriteByte(' ')
				prevSpace = true
			}
		}
	}
	return strings.TrimSpace(b.String())
}

// NormalizeWhitespace collapses repeated whitespace and trims ends.
func NormalizeWhitespace(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

// ApplyPunctuationMode returns (transcriptText, rawText, normalizedText) according to Unified Contracts §1.
func ApplyPunctuationMode(e2eText string, mode string) (transcriptText, rawText, normalizedText string) {
	normalizedText = NormalizeWhitespace(e2eText)
	rawText = StripPunctuation(normalizedText)
	if NormalizePunctuationMode(mode) == "none" {
		return rawText, rawText, normalizedText
	}
	return normalizedText, rawText, normalizedText
}
