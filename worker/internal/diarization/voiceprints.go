package diarization

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

var companyIDRegex = regexp.MustCompile(`(?i)company[_\-]([a-f0-9\-]{8,})`)

// VoiceprintProfile holds a single enrolled operator embedding.
type VoiceprintProfile struct {
	CompanyID string    `json:"company_id,omitempty"`
	Name      string    `json:"name"`
	Embedding []float32 `json:"embedding"`
}

// VoiceprintMatch holds the best voiceprint match for a speaker cluster.
type VoiceprintMatch struct {
	Name       string
	Similarity float64
}

type voiceprintFile struct {
	CompanyID string `json:"company_id"`
	Operators []struct {
		Name      string    `json:"name"`
		Embedding []float32 `json:"embedding"`
	} `json:"operators"`
}

// VoiceprintStore stores enrolled operator voiceprints loaded from VOICEPRINT_DIR.
type VoiceprintStore struct {
	byCompany map[string][]VoiceprintProfile
	all       []VoiceprintProfile
}

// LoadVoiceprintStore loads all *.json operator voiceprint files from dir.
// Missing directory or empty directory yields an empty store without error.
func LoadVoiceprintStore(dir string, logger *slog.Logger) (*VoiceprintStore, error) {
	store := &VoiceprintStore{
		byCompany: make(map[string][]VoiceprintProfile),
	}
	if strings.TrimSpace(dir) == "" {
		return store, nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return store, nil
		}
		return nil, fmt.Errorf("read voiceprint dir %s: %w", dir, err)
	}

	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(strings.ToLower(entry.Name()), ".json") {
			continue
		}
		fullPath := filepath.Join(dir, entry.Name())
		data, err := os.ReadFile(fullPath)
		if err != nil {
			if logger != nil {
				logger.Warn("failed to read voiceprint file", "file", fullPath, "error", err)
			}
			continue
		}
		var vf voiceprintFile
		if err := json.Unmarshal(data, &vf); err != nil {
			if logger != nil {
				logger.Warn("failed to parse voiceprint JSON", "file", fullPath, "error", err)
			}
			continue
		}
		companyID := strings.TrimSpace(vf.CompanyID)
		if companyID == "" {
			companyID = strings.TrimSuffix(entry.Name(), filepath.Ext(entry.Name()))
		}
		for _, op := range vf.Operators {
			if strings.TrimSpace(op.Name) == "" || len(op.Embedding) == 0 {
				continue
			}
			prof := VoiceprintProfile{
				CompanyID: companyID,
				Name:      strings.TrimSpace(op.Name),
				Embedding: L2Normalize(op.Embedding),
			}
			store.byCompany[strings.ToLower(companyID)] = append(store.byCompany[strings.ToLower(companyID)], prof)
			store.all = append(store.all, prof)
		}
	}

	return store, nil
}

// Count returns total enrolled operator profiles across all companies.
func (s *VoiceprintStore) Count() int {
	if s == nil {
		return 0
	}
	return len(s.all)
}

// ProfilesForHint returns company-scoped profiles when audioHint contains company_<id>,
// or all profiles when no company_id is present in the hint.
func (s *VoiceprintStore) ProfilesForHint(audioHint string) []VoiceprintProfile {
	if s == nil || len(s.all) == 0 {
		return nil
	}
	if companyID := ExtractCompanyID(audioHint); companyID != "" {
		if list, ok := s.byCompany[strings.ToLower(companyID)]; ok && len(list) > 0 {
			return list
		}
		// Company ID explicitly detected, but no profiles enrolled for that company: do not cross-match.
		return nil
	}
	return s.all
}

// ExtractCompanyID extracts <id> from paths/URLs containing company_<id> or company-<id>.
func ExtractCompanyID(hint string) string {
	m := companyIDRegex.FindStringSubmatch(hint)
	if len(m) < 2 {
		return ""
	}
	return m[1]
}

// L2Normalize returns a unit-length copy of vec (or zeros if norm is negligible).
func L2Normalize(vec []float32) []float32 {
	out := make([]float32, len(vec))
	var sumSq float64
	for _, v := range vec {
		sumSq += float64(v) * float64(v)
	}
	norm := math.Sqrt(sumSq)
	if norm < 1e-12 {
		return out
	}
	for i, v := range vec {
		out[i] = float32(float64(v) / norm)
	}
	return out
}

// CosineSimilarity computes cosine similarity in [-1, 1] between two float32 embeddings.
// Returns 0 if either slice is empty, dimensions mismatch, or either vector has zero norm.
func CosineSimilarity(a, b []float32) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var dot, normA, normB float64
	for i := range a {
		av := float64(a[i])
		bv := float64(b[i])
		dot += av * bv
		normA += av * av
		normB += bv * bv
	}
	denom := math.Sqrt(normA) * math.Sqrt(normB)
	if denom < 1e-12 {
		return 0
	}
	return dot / denom
}

// MatchEmbedding finds the highest-scoring profile meeting threshold.
func MatchEmbedding(query []float32, profiles []VoiceprintProfile, threshold float64) (VoiceprintMatch, bool) {
	if len(query) == 0 || len(profiles) == 0 {
		return VoiceprintMatch{}, false
	}
	var best VoiceprintMatch
	best.Similarity = -2.0
	for _, p := range profiles {
		sim := CosineSimilarity(query, p.Embedding)
		if sim > best.Similarity {
			best = VoiceprintMatch{
				Name:       p.Name,
				Similarity: math.Round(sim*10000) / 10000,
			}
		}
	}
	if best.Similarity >= threshold {
		return best, true
	}
	return VoiceprintMatch{}, false
}

// AssignRolesFromMatches builds RoleInfo entries for all speaker labels.
// When at least one speaker matches an operator voiceprint, matched speaker(s) get role "operator"
// and unmatched speaker(s) get role "client".
func AssignRolesFromMatches(speakerLabels []string, matches map[string]VoiceprintMatch) (map[string]string, []RoleInfo) {
	rolesBySpeaker := make(map[string]string, len(speakerLabels))
	if len(matches) == 0 {
		return rolesBySpeaker, nil
	}

	// Pick the best operator match if multiple speakers matched; label unmatched as client.
	unique := make([]string, 0, len(speakerLabels))
	seen := make(map[string]struct{}, len(speakerLabels))
	for _, sp := range speakerLabels {
		if _, ok := seen[sp]; !ok {
			seen[sp] = struct{}{}
			unique = append(unique, sp)
		}
	}
	sort.Strings(unique)

	infos := make([]RoleInfo, 0, len(unique))
	for _, sp := range unique {
		if m, ok := matches[sp]; ok {
			rolesBySpeaker[sp] = "operator"
			infos = append(infos, RoleInfo{
				Speaker:      sp,
				Role:         "operator",
				OperatorName: m.Name,
				Similarity:   m.Similarity,
				Source:       "voiceprint",
			})
		} else {
			rolesBySpeaker[sp] = "client"
			infos = append(infos, RoleInfo{
				Speaker: sp,
				Role:    "client",
				Source:  "voiceprint",
			})
		}
	}
	return rolesBySpeaker, infos
}
