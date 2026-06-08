package services

import (
	"testing"

	"evcod/core/internal/domain"
)

func TestSplitModelList(t *testing.T) {
	got := splitModelList("alpha, beta;gamma\n delta\t")
	want := []string{"alpha", "beta", "gamma", "delta"}
	if len(got) != len(want) {
		t.Fatalf("unexpected model count: got %#v want %#v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("unexpected model at %d: got %q want %q", i, got[i], want[i])
		}
	}
}

func TestReadModelsFromToml(t *testing.T) {
	models := readModelsFromToml(`
model = "gpt-5-codex"
model_provider = "custom"
default_model = "gpt-5.5"
`, "config.toml")
	if len(models) != 2 {
		t.Fatalf("unexpected models: %#v", models)
	}
	if models[0].ID != "gpt-5-codex" || !models[0].IsDefault {
		t.Fatalf("unexpected first model: %#v", models[0])
	}
	if models[1].ID != "gpt-5.5" {
		t.Fatalf("unexpected second model: %#v", models[1])
	}
}

func TestAgentCatalogFallbackModelsCoverNativeAgents(t *testing.T) {
	specs := agentCatalogSpecs()
	byID := map[string]agentCatalogSpec{}
	for _, spec := range specs {
		byID[spec.ID] = spec
	}
	assertHasModel(t, byID["claude"].FallbackModels, "opus")
	assertHasModel(t, byID["claude"].FallbackModels, "claude-sonnet-4-6")
	assertHasModel(t, byID["codex"].FallbackModels, "gpt-5.5")
	assertHasModel(t, byID["codex"].FallbackModels, "gpt-5-codex")
	assertHasModel(t, byID["opencode"].FallbackModels, "opencode/big-pickle")
	assertHasModel(t, byID["opencode"].FallbackModels, "openai/gpt-5.5")
	assertHasModel(t, byID["opencode"].FallbackModels, "anthropic/claude-sonnet-4-6")
}

func assertHasModel(t *testing.T, models []domain.AgentModel, id string) {
	t.Helper()
	for _, model := range models {
		if model.ID == id {
			return
		}
	}
	t.Fatalf("expected model %q in %#v", id, models)
}
