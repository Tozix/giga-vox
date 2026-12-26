package diarization

import (
	"math"
	"os"
	"path/filepath"
	"testing"
)

func TestCosineSimilarity(t *testing.T) {
	if sim := CosineSimilarity([]float32{1, 0, 0}, []float32{1, 0, 0}); math.Abs(sim-1.0) > 1e-6 {
		t.Fatalf("identical = %f, want 1.0", sim)
	}
	if sim := CosineSimilarity([]float32{1, 0}, []float32{0, 1}); math.Abs(sim) > 1e-6 {
		t.Fatalf("orthogonal = %f, want 0.0", sim)
	}
	if sim := CosineSimilarity([]float32{1, 0}, []float32{-1, 0}); math.Abs(sim+1.0) > 1e-6 {
		t.Fatalf("opposite = %f, want -1.0", sim)
	}
	if sim := CosineSimilarity([]float32{1, 2}, []float32{1}); sim != 0 {
		t.Fatalf("dim mismatch = %f, want 0", sim)
	}
	if sim := CosineSimilarity([]float32{0, 0}, []float32{1, 0}); sim != 0 {
		t.Fatalf("zero vector = %f, want 0", sim)
	}
}

func TestVoiceprintStoreAndMatching(t *testing.T) {
	dir := t.TempDir()
	vpJSON := `{
  "company_id": "12345678-abcd-ef00",
  "operators": [
    {"name": "Мария", "embedding": [1.0, 0.0, 0.0, 0.0]},
    {"name": "Иван",  "embedding": [0.0, 1.0, 0.0, 0.0]}
  ]
}`
	if err := os.WriteFile(filepath.Join(dir, "12345678-abcd-ef00.json"), []byte(vpJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	store, err := LoadVoiceprintStore(dir, nil)
	if err != nil {
		t.Fatalf("LoadVoiceprintStore error: %v", err)
	}
	if store.Count() != 2 {
		t.Fatalf("Count = %d, want 2", store.Count())
	}

	// Matching company hint returns scoped profiles
	profs := store.ProfilesForHint("https://cdn.example/company_12345678-abcd-ef00/call.mp3")
	if len(profs) != 2 {
		t.Fatalf("expected 2 profiles for matching company, got %d", len(profs))
	}

	// Different company hint must NOT cross-match
	other := store.ProfilesForHint("https://cdn.example/company_99999999-ffff-0000/call.mp3")
	if len(other) != 0 {
		t.Fatalf("expected 0 profiles for unknown company, got %d", len(other))
	}

	// Match query close to Мария
	match, ok := MatchEmbedding([]float32{0.95, 0.1, 0.0, 0.0}, profs, 0.55)
	if !ok || match.Name != "Мария" || match.Similarity < 0.9 {
		t.Fatalf("expected Мария match, got ok=%v match=%+v", ok, match)
	}

	// Orthogonal query does not match
	if _, ok := MatchEmbedding([]float32{0.0, 0.0, 1.0, 0.0}, profs, 0.55); ok {
		t.Fatalf("orthogonal query should not match")
	}

	rolesBySpeaker, infos := AssignRolesFromMatches([]string{"Спикер 1", "Спикер 2"}, map[string]VoiceprintMatch{
		"Спикер 1": match,
	})
	if rolesBySpeaker["Спикер 1"] != "operator" || rolesBySpeaker["Спикер 2"] != "client" {
		t.Fatalf("unexpected roles: %+v", rolesBySpeaker)
	}
	if len(infos) != 2 {
		t.Fatalf("expected 2 RoleInfo entries, got %d", len(infos))
	}
}
