package services

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"

	"evcod/core/internal/domain"
)

type agentCatalogSpec struct {
	ID              string
	Label           string
	CommandEnvKeys  []string
	CommandFallback string
	ModelEnvKeys    []string
	ModelsEnvKeys   []string
	ConfigPaths     func(home string) []string
	FallbackModels  []domain.AgentModel
}

func (s *AgentService) Catalog() []domain.AgentCatalogEntry {
	return buildAgentCatalog()
}

func buildAgentCatalog() []domain.AgentCatalogEntry {
	home, _ := os.UserHomeDir()
	entries := make([]domain.AgentCatalogEntry, 0, len(agentCatalogSpecs()))
	for _, spec := range agentCatalogSpecs() {
		command := resolveAgentCommand(spec)
		models, sources := collectAgentModels(spec, home)
		defaultModel := ""
		for _, model := range models {
			if model.IsDefault {
				defaultModel = model.ID
				break
			}
		}
		if defaultModel == "" && len(models) > 0 {
			defaultModel = models[0].ID
		}
		entries = append(entries, domain.AgentCatalogEntry{
			ID:           spec.ID,
			Label:        spec.Label,
			Available:    command != "" || len(sources) > 0,
			Command:      command,
			DefaultModel: defaultModel,
			Models:       models,
			Sources:      sources,
		})
	}
	return entries
}

func agentCatalogSpecs() []agentCatalogSpec {
	return []agentCatalogSpec{
		{
			ID:              "claude",
			Label:           "Claude",
			CommandEnvKeys:  []string{"EVCOD_CLAUDE_BIN", "CLAUDE_BIN"},
			CommandFallback: "claude",
			ModelEnvKeys:    []string{"EVCOD_CLAUDE_MODEL", "CLAUDE_MODEL", "ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL"},
			ModelsEnvKeys:   []string{"EVCOD_CLAUDE_MODELS", "CLAUDE_MODELS", "ANTHROPIC_MODELS"},
			ConfigPaths: func(home string) []string {
				configDir := os.Getenv("CLAUDE_CONFIG_DIR")
				if configDir == "" {
					configDir = filepath.Join(home, ".claude")
				}
				return []string{filepath.Join(configDir, "settings.json")}
			},
			FallbackModels: []domain.AgentModel{
				{ID: "opus", Label: "opus", Description: "Claude Code latest Opus alias", Source: "builtin", IsDefault: true},
				{ID: "sonnet", Label: "sonnet", Description: "Claude Code latest Sonnet alias", Source: "builtin"},
				{ID: "haiku", Label: "haiku", Description: "Claude Code latest Haiku alias", Source: "builtin"},
				{ID: "claude-opus-4-8", Label: "Opus 4.8", Description: "Built-in Claude model", Source: "builtin"},
				{ID: "claude-opus-4-8[1m]", Label: "Opus 4.8 1M", Description: "Built-in Claude model", Source: "builtin"},
				{ID: "claude-opus-4-7", Label: "Opus 4.7", Description: "Built-in Claude model", Source: "builtin"},
				{ID: "claude-opus-4-6", Label: "Opus 4.6", Description: "Built-in Claude model", Source: "builtin"},
				{ID: "claude-sonnet-4-6", Label: "Sonnet 4.6", Description: "Built-in Claude model", Source: "builtin"},
				{ID: "claude-sonnet-4-6[1m]", Label: "Sonnet 4.6 1M", Description: "Built-in Claude model", Source: "builtin"},
				{ID: "claude-sonnet-4-5", Label: "Sonnet 4.5", Description: "Built-in Claude model", Source: "builtin"},
				{ID: "claude-haiku-4-5", Label: "Haiku 4.5", Description: "Built-in Claude model", Source: "builtin"},
				{ID: "claude-haiku-4-5-20251001", Label: "Haiku 4.5 20251001", Description: "Built-in Claude model", Source: "builtin"},
			},
		},
		{
			ID:              "opencode",
			Label:           "OpenCode",
			CommandEnvKeys:  []string{"EVCOD_OPENCODE_BIN", "OPENCODE_BIN"},
			CommandFallback: "opencode",
			ModelEnvKeys:    []string{"EVCOD_OPENCODE_MODEL", "OPENCODE_MODEL"},
			ModelsEnvKeys:   []string{"EVCOD_OPENCODE_MODELS", "OPENCODE_MODELS"},
			ConfigPaths: func(home string) []string {
				return []string{
					filepath.Join(home, ".opencode", "config.json"),
					filepath.Join(home, ".config", "opencode", "opencode.json"),
					filepath.Join(home, ".config", "opencode", "config.json"),
				}
			},
			FallbackModels: []domain.AgentModel{
				{ID: "opencode/big-pickle", Label: "big-pickle", Description: "Built-in OpenCode fallback", Source: "builtin", IsDefault: true},
				{ID: "opencode/deepseek-v4-flash-free", Label: "deepseek-v4-flash-free", Description: "Built-in OpenCode fallback", Source: "builtin"},
				{ID: "opencode/mimo-v2.5-free", Label: "mimo-v2.5-free", Description: "Built-in OpenCode fallback", Source: "builtin"},
				{ID: "opencode/minimax-m3-free", Label: "minimax-m3-free", Description: "Built-in OpenCode fallback", Source: "builtin"},
				{ID: "opencode/nemotron-3-ultra-free", Label: "nemotron-3-ultra-free", Description: "Built-in OpenCode fallback", Source: "builtin"},
				{ID: "openai/gpt-5.5", Label: "GPT-5.5", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "openai/gpt-5.5-pro", Label: "GPT-5.5 Pro", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "openai/gpt-5.4", Label: "GPT-5.4", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "openai/gpt-5.4-mini", Label: "GPT-5.4 Mini", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "openai/gpt-5.4-nano", Label: "GPT-5.4 Nano", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "openai/gpt-5.2-codex", Label: "GPT-5.2 Codex", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "anthropic/claude-opus-4-8", Label: "Claude Opus 4.8", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "anthropic/claude-sonnet-4-6", Label: "Claude Sonnet 4.6", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "anthropic/claude-haiku-4-5", Label: "Claude Haiku 4.5", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "google/gemini-3.5-pro", Label: "Gemini 3.5 Pro", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "google/gemini-3.5-flash", Label: "Gemini 3.5 Flash", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "deepseek/deepseek-chat-v3.2", Label: "DeepSeek V3.2", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "qwen/qwen3-coder-plus", Label: "Qwen3 Coder Plus", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "qwen/qwen3-coder", Label: "Qwen3 Coder", Description: "OpenCode provider/model fallback", Source: "builtin"},
				{ID: "moonshotai/kimi-k2.6", Label: "Kimi K2.6", Description: "OpenCode provider/model fallback", Source: "builtin"},
			},
		},
		{
			ID:              "codex",
			Label:           "Codex",
			CommandEnvKeys:  []string{"EVCOD_CODEX_BIN", "CODEX_BIN"},
			CommandFallback: "codex",
			ModelEnvKeys:    []string{"EVCOD_CODEX_MODEL", "CODEX_MODEL", "OPENAI_MODEL"},
			ModelsEnvKeys:   []string{"EVCOD_CODEX_MODELS", "CODEX_MODELS", "OPENAI_MODELS"},
			ConfigPaths: func(home string) []string {
				return []string{
					filepath.Join(home, ".codex", "config.toml"),
					filepath.Join(home, ".codex", "cc-switch-model-catalog.json"),
				}
			},
			FallbackModels: []domain.AgentModel{
				{ID: "gpt-5.5", Label: "gpt-5.5", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5.5-pro", Label: "gpt-5.5-pro", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5.4", Label: "gpt-5.4", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5.4-pro", Label: "gpt-5.4-pro", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5.4-mini", Label: "gpt-5.4-mini", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5.4-nano", Label: "gpt-5.4-nano", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5.3-codex", Label: "gpt-5.3-codex", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5.2-codex", Label: "gpt-5.2-codex", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5.1-codex-max", Label: "gpt-5.1-codex-max", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5.1-codex-mini", Label: "gpt-5.1-codex-mini", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5-codex", Label: "gpt-5-codex", Description: "Built-in Codex fallback", Source: "builtin", IsDefault: true},
				{ID: "gpt-5.2", Label: "gpt-5.2", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5.1", Label: "gpt-5.1", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5", Label: "gpt-5", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5-mini", Label: "gpt-5-mini", Description: "Built-in Codex fallback", Source: "builtin"},
				{ID: "gpt-5-nano", Label: "gpt-5-nano", Description: "Built-in Codex fallback", Source: "builtin"},
			},
		},
		{
			ID:              "gemini",
			Label:           "Gemini",
			CommandEnvKeys:  []string{"EVCOD_GEMINI_BIN", "GEMINI_BIN"},
			CommandFallback: "gemini",
			ModelEnvKeys:    []string{"EVCOD_GEMINI_MODEL", "GEMINI_MODEL", "GOOGLE_MODEL"},
			ModelsEnvKeys:   []string{"EVCOD_GEMINI_MODELS", "GEMINI_MODELS", "GOOGLE_MODELS"},
			ConfigPaths: func(home string) []string {
				return []string{
					filepath.Join(home, ".gemini", "settings.json"),
					filepath.Join(home, ".gemini", "config.json"),
				}
			},
			FallbackModels: []domain.AgentModel{
				{ID: "gemini-3.5-pro", Label: "gemini-3.5-pro", Description: "Built-in Gemini fallback", Source: "builtin", IsDefault: true},
				{ID: "gemini-3.5-flash", Label: "gemini-3.5-flash", Description: "Built-in Gemini fallback", Source: "builtin"},
				{ID: "gemini-2.5-pro", Label: "gemini-2.5-pro", Description: "Built-in Gemini fallback", Source: "builtin"},
				{ID: "gemini-2.5-flash", Label: "gemini-2.5-flash", Description: "Built-in Gemini fallback", Source: "builtin"},
			},
		},
		{
			ID:              "qwen",
			Label:           "Qwen",
			CommandEnvKeys:  []string{"EVCOD_QWEN_BIN", "QWEN_BIN"},
			CommandFallback: "qwen",
			ModelEnvKeys:    []string{"EVCOD_QWEN_MODEL", "QWEN_MODEL"},
			ModelsEnvKeys:   []string{"EVCOD_QWEN_MODELS", "QWEN_MODELS"},
			ConfigPaths: func(home string) []string {
				return []string{
					filepath.Join(home, ".qwen", "settings.json"),
					filepath.Join(home, ".qwen", "config.json"),
				}
			},
			FallbackModels: []domain.AgentModel{
				{ID: "qwen3-coder-plus", Label: "qwen3-coder-plus", Description: "Built-in Qwen fallback", Source: "builtin", IsDefault: true},
				{ID: "qwen3-coder-flash", Label: "qwen3-coder-flash", Description: "Built-in Qwen fallback", Source: "builtin"},
				{ID: "qwen3-coder-next", Label: "qwen3-coder-next", Description: "Built-in Qwen fallback", Source: "builtin"},
				{ID: "qwen3-coder", Label: "qwen3-coder", Description: "Built-in Qwen fallback", Source: "builtin"},
				{ID: "qwen3-coder-30b-a3b-instruct", Label: "qwen3-coder-30b-a3b-instruct", Description: "Built-in Qwen fallback", Source: "builtin"},
				{ID: "qwen-plus", Label: "qwen-plus", Description: "Built-in Qwen fallback", Source: "builtin"},
				{ID: "qwen-max", Label: "qwen-max", Description: "Built-in Qwen fallback", Source: "builtin"},
			},
		},
	}
}

func resolveAgentCommand(spec agentCatalogSpec) string {
	for _, key := range spec.CommandEnvKeys {
		value := strings.TrimSpace(os.Getenv(key))
		if value != "" {
			return value
		}
	}
	if path, err := exec.LookPath(spec.CommandFallback); err == nil {
		return path
	}
	return ""
}

func collectAgentModels(spec agentCatalogSpec, home string) ([]domain.AgentModel, []string) {
	models := []domain.AgentModel{}
	sources := []string{}
	for _, key := range spec.ModelEnvKeys {
		if addModel(&models, strings.TrimSpace(os.Getenv(key)), key, true) {
			sources = appendUnique(sources, key)
		}
	}
	for _, key := range spec.ModelsEnvKeys {
		before := len(models)
		for _, value := range splitModelList(os.Getenv(key)) {
			addModel(&models, value, key, before == 0 && len(models) == before)
		}
		if len(models) > before {
			sources = appendUnique(sources, key)
		}
	}
	if spec.ConfigPaths != nil {
		for _, path := range spec.ConfigPaths(home) {
			if path == "" {
				continue
			}
			before := len(models)
			models = appendModelList(models, readModelsFromConfig(path)...)
			if len(models) > before {
				sources = appendUnique(sources, path)
			}
		}
	}
	if len(models) == 0 {
		models = appendModelList(models, spec.FallbackModels...)
	} else {
		models = appendModelList(models, spec.FallbackModels...)
	}
	if !hasDefaultModel(models) && len(models) > 0 {
		models[0].IsDefault = true
	}
	return models, sources
}

func readModelsFromConfig(path string) []domain.AgentModel {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	if strings.EqualFold(filepath.Ext(path), ".toml") {
		return readModelsFromToml(string(raw), path)
	}
	var parsed any
	if json.Unmarshal(raw, &parsed) != nil {
		return nil
	}
	models := []domain.AgentModel{}
	extractJSONModels(parsed, path, &models)
	return models
}

var tomlModelRE = regexp.MustCompile(`(?m)^\s*(?:model|model_id|default_model|defaultModel)\s*=\s*"([^"]+)"`)

func readModelsFromToml(raw, source string) []domain.AgentModel {
	models := []domain.AgentModel{}
	for _, match := range tomlModelRE.FindAllStringSubmatch(raw, -1) {
		addModel(&models, match[1], source, len(models) == 0)
	}
	return models
}

func extractJSONModels(value any, source string, out *[]domain.AgentModel) {
	switch typed := value.(type) {
	case map[string]any:
		for key, item := range typed {
			lower := strings.ToLower(key)
			if lower == "model" || lower == "modelid" || lower == "model_id" || strings.HasSuffix(lower, "_model") {
				if text, ok := item.(string); ok {
					addModel(out, text, source, len(*out) == 0)
					continue
				}
			}
			if lower == "models" || lower == "availablemodels" || lower == "available_models" || lower == "modelcatalog" || lower == "model_catalog" {
				extractModelCollection(item, source, out)
				continue
			}
			extractJSONModels(item, source, out)
		}
	case []any:
		for _, item := range typed {
			extractJSONModels(item, source, out)
		}
	}
}

func extractModelCollection(value any, source string, out *[]domain.AgentModel) {
	switch typed := value.(type) {
	case string:
		for _, item := range splitModelList(typed) {
			addModel(out, item, source, len(*out) == 0)
		}
	case []any:
		for _, item := range typed {
			switch model := item.(type) {
			case string:
				addModel(out, model, source, len(*out) == 0)
			case map[string]any:
				addModel(out, firstString(model, "id", "model", "modelId", "name"), source, len(*out) == 0)
			}
		}
	case map[string]any:
		for key, item := range typed {
			if key != "" {
				addModel(out, key, source, len(*out) == 0)
			}
			extractJSONModels(item, source, out)
		}
	}
}

func firstString(values map[string]any, keys ...string) string {
	for _, key := range keys {
		if value, ok := values[key].(string); ok {
			return value
		}
	}
	return ""
}

func splitModelList(value string) []string {
	fields := strings.FieldsFunc(value, func(r rune) bool {
		return r == ',' || r == ';' || r == '\n' || r == '\r' || r == '\t'
	})
	out := []string{}
	for _, field := range fields {
		trimmed := strings.TrimSpace(field)
		if trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func addModel(models *[]domain.AgentModel, id, source string, isDefault bool) bool {
	id = strings.TrimSpace(id)
	if id == "" {
		return false
	}
	for i := range *models {
		if (*models)[i].ID == id {
			if isDefault {
				(*models)[i].IsDefault = true
			}
			return false
		}
	}
	*models = append(*models, domain.AgentModel{
		ID:          id,
		Label:       shortModelLabel(id),
		Description: "Discovered from " + source,
		Source:      source,
		IsDefault:   isDefault,
	})
	return true
}

func appendModelList(models []domain.AgentModel, next ...domain.AgentModel) []domain.AgentModel {
	for _, model := range next {
		if model.ID == "" {
			continue
		}
		exists := false
		for i := range models {
			if models[i].ID == model.ID {
				if model.IsDefault {
					models[i].IsDefault = true
				}
				exists = true
				break
			}
		}
		if !exists {
			if model.Label == "" {
				model.Label = shortModelLabel(model.ID)
			}
			models = append(models, model)
		}
	}
	return models
}

func hasDefaultModel(models []domain.AgentModel) bool {
	for _, model := range models {
		if model.IsDefault {
			return true
		}
	}
	return false
}

func shortModelLabel(value string) string {
	if slash := strings.LastIndex(value, "/"); slash >= 0 && slash+1 < len(value) {
		return value[slash+1:]
	}
	return value
}

func appendUnique(values []string, value string) []string {
	value = strings.TrimSpace(value)
	if value == "" {
		return values
	}
	for _, existing := range values {
		if existing == value {
			return values
		}
	}
	return append(values, value)
}
