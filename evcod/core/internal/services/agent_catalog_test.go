package services

import "testing"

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
