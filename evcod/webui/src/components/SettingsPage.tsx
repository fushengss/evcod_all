import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Bot,
  Cpu,
  Database,
  Folder,
  Info,
  KeyRound,
  Palette,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Settings,
  TerminalSquare,
  Trash2,
} from 'lucide-react';
import { CoreApi } from '../api';
import { useAppStore } from '../store';
import { cx } from '../lib';
import { confirmDialog, toast, toastError } from '../feedback';
import type { CoreConnection, CoreRuntimeSettings, FrontendUiStyle } from '../types';
import { DirectoryPicker } from './DirectoryPicker';

const AGENTS = ['claude', 'opencode', 'codex', 'gemini', 'qwen'];
const OPENCODE_MODELS = [
  'opencode/big-pickle',
  'opencode/deepseek-v4-flash-free',
  'opencode/mimo-v2.5-free',
  'opencode/minimax-m3-free',
  'opencode/nemotron-3-ultra-free',
  'openai/gpt-5.5',
  'openai/gpt-5.5-pro',
  'openai/gpt-5.4',
  'openai/gpt-5.4-mini',
  'openai/gpt-5.4-nano',
  'openai/gpt-5.2-codex',
  'anthropic/claude-opus-4-8',
  'anthropic/claude-sonnet-4-6',
  'anthropic/claude-haiku-4-5',
  'google/gemini-3.5-pro',
  'google/gemini-3.5-flash',
  'deepseek/deepseek-chat-v3.2',
  'qwen/qwen3-coder-plus',
  'qwen/qwen3-coder',
  'moonshotai/kimi-k2.6',
];

const UI_STYLES: Array<{ id: FrontendUiStyle; name: string; swatches: string[] }> = [
  { id: 'one-dark', name: 'One Dark', swatches: ['#282c34', '#61afef', '#98c379'] },
  { id: 'forest', name: 'Forest', swatches: ['#080a08', '#9fd067', '#6db7c4'] },
  { id: 'graphite', name: 'Graphite', swatches: ['#0b0d10', '#9ea7b3', '#d2d8de'] },
  { id: 'paper', name: 'Paper', swatches: ['#f6f2e8', '#1e5b4f', '#b45f43'] },
  { id: 'cyber', name: 'Cyber', swatches: ['#070817', '#00e5ff', '#ff4fd8'] },
  { id: 'ember', name: 'Ember', swatches: ['#120b08', '#ff9b54', '#6fd0a5'] },
];

type CoreDraft = Omit<CoreConnection, 'id'>;

export function SettingsPage(props: {
  api?: CoreApi;
  activeCoreId?: string;
  onCore: (id: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const {
    connections,
    frontendSettings,
    addConnection,
    updateConnection,
    removeConnection,
    updateFrontendSettings,
    resetFrontendSettings,
  } = useAppStore();
  const selectedCore = connections.find((core) => core.id === props.activeCoreId) ?? connections[0];
  const [draft, setDraft] = useState<CoreDraft>(() => toDraft(selectedCore));
  const [runtime, setRuntime] = useState<CoreRuntimeSettings | undefined>();
  const [runtimeError, setRuntimeError] = useState('');
  const [testing, setTesting] = useState(false);
  const [loadingRuntime, setLoadingRuntime] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    setDraft(toDraft(selectedCore));
  }, [selectedCore]);

  async function loadRuntime() {
    if (!props.api) {
      setRuntime(undefined);
      setRuntimeError('Connect a core to inspect runtime settings.');
      return;
    }
    setLoadingRuntime(true);
    setRuntimeError('');
    try {
      setRuntime(await props.api.runtimeSettings());
    } catch (error) {
      setRuntime(undefined);
      setRuntimeError(error instanceof Error ? error.message : 'Could not read runtime settings.');
    } finally {
      setLoadingRuntime(false);
    }
  }

  useEffect(() => {
    void loadRuntime();
  }, [props.api]);

  function patchDraft(patch: Partial<CoreDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
  }

  function saveCore() {
    if (!selectedCore) return;
    updateConnection(selectedCore.id, normalizeDraft(draft, frontendSettings.defaultAgentType, frontendSettings.defaultOpenCodeModel));
    toast('Core settings saved', 'success', draft.alias || selectedCore.alias);
  }

  function addCore() {
    const id = addConnection({
      ...normalizeDraft(draft, frontendSettings.defaultAgentType, frontendSettings.defaultOpenCodeModel),
      alias: draft.alias.trim() || `Core ${connections.length + 1}`,
    });
    props.onCore(id);
    toast('Core added', 'success');
  }

  async function deleteCore() {
    if (!selectedCore || connections.length <= 1) return;
    const ok = await confirmDialog({
      title: 'Remove core?',
      message: `${selectedCore.alias} will be removed from this browser. The remote core and its files are not touched.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    removeConnection(selectedCore.id);
    toast('Core removed', 'success');
  }

  async function testConnection() {
    if (!draft.endpoint.trim() || !draft.apiKey.trim()) {
      toast('Endpoint and API key required', 'error');
      return;
    }
    setTesting(true);
    try {
      const probe = new CoreApi({ id: 'probe', ...normalizeDraft(draft, frontendSettings.defaultAgentType, frontendSettings.defaultOpenCodeModel) });
      const info = await probe.system();
      toast('Core reachable', 'success', `${String(info.name ?? 'core')} · protocol ${String(info.protocolVersion ?? 1)}`);
    } catch (error) {
      toastError(error, 'Connection failed');
    } finally {
      setTesting(false);
    }
  }

  const capabilityRows = useMemo(() => Object.entries(runtime?.capabilities ?? {}).sort(([left], [right]) => left.localeCompare(right)), [runtime]);

  return (
    <section className="settings-page" aria-label="Settings">
      <header className="settings-hero">
        <div>
          <span className="eyebrow">
            <Settings size={14} /> Settings
          </span>
          <h1>Control surface for frontend and every core.</h1>
          <p>Frontend preferences stay in this browser. Core cards store endpoint-level defaults, while runtime facts are read from the selected core.</p>
        </div>
        <div className="settings-health-card">
          <span className="settings-health-label">Selected core</span>
          <strong>{selectedCore?.alias ?? 'No core'}</strong>
          <small>{selectedCore?.endpoint ?? 'Add a connection below'}</small>
        </div>
      </header>

      <div className="settings-grid">
        <section className="settings-panel core-list-panel">
          <div className="settings-panel-head">
            <span>
              <Server size={15} /> Cores
            </span>
            <button className="ghost-sm" onClick={addCore}>
              <Plus size={13} /> Add
            </button>
          </div>
          <div className="settings-core-list">
            {connections.map((core) => (
              <button
                className={cx('settings-core-row', core.id === selectedCore?.id && 'selected')}
                key={core.id}
                onClick={() => props.onCore(core.id)}
              >
                <span>{core.alias}</span>
                <small>{core.endpoint.replace(/^https?:\/\//, '')}</small>
                <em>{core.defaultAgentType ?? frontendSettings.defaultAgentType}</em>
              </button>
            ))}
          </div>
        </section>

        <section className="settings-panel core-edit-panel">
          <div className="settings-panel-head">
            <span>
              <KeyRound size={15} /> Core connection
            </span>
            <div className="settings-actions">
              <button className="ghost-sm" onClick={testConnection} disabled={testing}>
                <Plug size={13} /> {testing ? 'Testing' : 'Test'}
              </button>
              <button className="ghost-sm" onClick={saveCore} disabled={!selectedCore}>
                <KeyRound size={13} /> Save
              </button>
              <button className="ghost-sm danger" onClick={deleteCore} disabled={connections.length <= 1}>
                <Trash2 size={13} /> Remove
              </button>
            </div>
          </div>

          <div className="settings-form two">
            <label>
              Alias
              <input value={draft.alias} onChange={(event) => patchDraft({ alias: event.target.value })} placeholder="Local core" />
            </label>
            <label>
              Endpoint
              <input value={draft.endpoint} onChange={(event) => patchDraft({ endpoint: event.target.value })} placeholder="http://127.0.0.1:10065" />
            </label>
            <label className="span-2">
              API key
              <input value={draft.apiKey} onChange={(event) => patchDraft({ apiKey: event.target.value })} placeholder="Bearer token" type="password" />
            </label>
            <label>
              Default agent
              <select value={draft.defaultAgentType ?? frontendSettings.defaultAgentType} onChange={(event) => patchDraft({ defaultAgentType: event.target.value })}>
                {AGENTS.map((agent) => (
                  <option key={agent} value={agent}>
                    {agent}
                  </option>
                ))}
              </select>
            </label>
            <label>
              OpenCode model
              <select
                value={draft.defaultOpenCodeModel ?? frontendSettings.defaultOpenCodeModel}
                onChange={(event) => patchDraft({ defaultOpenCodeModel: event.target.value })}
              >
                {OPENCODE_MODELS.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Terminal rows
              <input
                value={draft.terminalRows ?? ''}
                onChange={(event) => patchDraft({ terminalRows: numberOrUndefined(event.target.value) })}
                placeholder={String(frontendSettings.terminalRows)}
                inputMode="numeric"
              />
            </label>
            <label>
              Terminal cols
              <input
                value={draft.terminalCols ?? ''}
                onChange={(event) => patchDraft({ terminalCols: numberOrUndefined(event.target.value) })}
                placeholder={String(frontendSettings.terminalCols)}
                inputMode="numeric"
              />
            </label>
            <label className="span-2">
              Default project path
              <div className="settings-inline">
                <input
                  value={draft.defaultProjectPath ?? ''}
                  onChange={(event) => patchDraft({ defaultProjectPath: event.target.value })}
                  placeholder="Optional path on this core machine"
                />
                <button className="ghost-sm" onClick={() => setPickerOpen(true)} disabled={!props.api}>
                  <Folder size={13} /> Browse
                </button>
              </div>
            </label>
            <label className="checkbox-row span-2">
              <input
                checked={draft.autoConnect ?? true}
                onChange={(event) => patchDraft({ autoConnect: event.target.checked })}
                type="checkbox"
              />
              Prefer this core for automatic reconnect
            </label>
            <label className="span-2">
              Notes
              <textarea value={draft.notes ?? ''} onChange={(event) => patchDraft({ notes: event.target.value })} placeholder="Machine role, network, token owner, or launch notes." />
            </label>
          </div>
        </section>

        <section className="settings-panel">
          <div className="settings-panel-head">
            <span>
              <TerminalSquare size={15} /> Frontend defaults
            </span>
            <button
              className="ghost-sm"
              onClick={() => {
                resetFrontendSettings();
                toast('Frontend settings reset', 'success');
              }}
            >
              <RotateCcw size={13} /> Reset
            </button>
          </div>
          <div className="settings-form two">
            <div className="style-field span-2">
              <span className="settings-label">
                <Palette size={14} /> UI style
              </span>
              <div className="style-picker" role="radiogroup" aria-label="UI style">
                {UI_STYLES.map((style) => (
                  <button
                    className={cx('style-option', frontendSettings.uiStyle === style.id && 'selected')}
                    key={style.id}
                    onClick={() => updateFrontendSettings({ uiStyle: style.id })}
                    role="radio"
                    aria-checked={frontendSettings.uiStyle === style.id}
                  >
                    <span className="style-swatches">
                      {style.swatches.map((color) => (
                        <i key={color} style={{ backgroundColor: color }} />
                      ))}
                    </span>
                    <strong>{style.name}</strong>
                  </button>
                ))}
              </div>
            </div>
            <label className="span-2">
              Terminal font family
              <input
                value={frontendSettings.terminalFontFamily}
                onChange={(event) => updateFrontendSettings({ terminalFontFamily: event.target.value })}
              />
            </label>
            <label>
              Font size
              <input
                value={frontendSettings.terminalFontSize}
                onChange={(event) => updateFrontendSettings({ terminalFontSize: Number(event.target.value) })}
                inputMode="numeric"
              />
            </label>
            <label>
              Line height
              <input
                value={frontendSettings.terminalLineHeight}
                onChange={(event) => updateFrontendSettings({ terminalLineHeight: Number(event.target.value) })}
                inputMode="decimal"
              />
            </label>
            <label>
              Scrollback
              <input
                value={frontendSettings.terminalScrollback}
                onChange={(event) => updateFrontendSettings({ terminalScrollback: Number(event.target.value) })}
                inputMode="numeric"
              />
            </label>
            <label>
              Default rows
              <input
                value={frontendSettings.terminalRows}
                onChange={(event) => updateFrontendSettings({ terminalRows: Number(event.target.value) })}
                inputMode="numeric"
              />
            </label>
            <label>
              Default cols
              <input
                value={frontendSettings.terminalCols}
                onChange={(event) => updateFrontendSettings({ terminalCols: Number(event.target.value) })}
                inputMode="numeric"
              />
            </label>
            <label className="checkbox-row span-2">
              <input
                checked={frontendSettings.showChatControls}
                onChange={(event) => updateFrontendSettings({ showChatControls: event.target.checked })}
                type="checkbox"
              />
              Show Chat buttons and conversation entry points globally
            </label>
            <label>
              Default agent
              <select value={frontendSettings.defaultAgentType} onChange={(event) => updateFrontendSettings({ defaultAgentType: event.target.value })}>
                {AGENTS.map((agent) => (
                  <option key={agent} value={agent}>
                    {agent}
                  </option>
                ))}
              </select>
            </label>
            <label className="span-2">
              Default OpenCode model
              <select value={frontendSettings.defaultOpenCodeModel} onChange={(event) => updateFrontendSettings({ defaultOpenCodeModel: event.target.value })}>
                {OPENCODE_MODELS.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>

        <section className="settings-panel runtime-panel">
          <div className="settings-panel-head">
            <span>
              <Cpu size={15} /> Selected core runtime
            </span>
            <button className="ghost-sm" onClick={loadRuntime} disabled={loadingRuntime}>
              <RefreshCw className={cx(loadingRuntime && 'spin')} size={13} /> Refresh
            </button>
          </div>
          {runtimeError ? (
            <div className="settings-notice">
              <Info size={15} /> {runtimeError}
            </div>
          ) : null}
          {runtime ? (
            <>
              <div className="runtime-facts">
                <Fact icon={<Server size={14} />} label="Bind" value={runtime.bind} />
                <Fact icon={<Database size={14} />} label="DB path" value={runtime.dbPath} />
                <Fact icon={<TerminalSquare size={14} />} label="Default shell" value={runtime.defaultShell || 'not available'} />
                <Fact icon={<Bot size={14} />} label="Platform" value={runtime.platform} />
              </div>
              <div className="capability-cloud">
                {capabilityRows.map(([name, enabled]) => (
                  <span className={cx('capability-chip', enabled && 'enabled')} key={name}>
                    {name}
                  </span>
                ))}
              </div>
            </>
          ) : null}
        </section>
      </div>

      {pickerOpen ? (
        <DirectoryPicker
          api={props.api}
          initialPath={draft.defaultProjectPath}
          onCancel={() => setPickerOpen(false)}
          onSelect={(path) => {
            patchDraft({ defaultProjectPath: path });
            setPickerOpen(false);
          }}
        />
      ) : null}
    </section>
  );
}

function Fact(props: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="runtime-fact">
      {props.icon}
      <span>{props.label}</span>
      <strong title={props.value}>{props.value}</strong>
    </div>
  );
}

function toDraft(core?: CoreConnection): CoreDraft {
  return {
    alias: core?.alias ?? '',
    endpoint: core?.endpoint ?? 'http://127.0.0.1:10065',
    apiKey: core?.apiKey ?? '',
    autoConnect: core?.autoConnect ?? true,
    defaultProjectPath: core?.defaultProjectPath ?? '',
    defaultAgentType: core?.defaultAgentType,
    defaultOpenCodeModel: core?.defaultOpenCodeModel,
    terminalRows: core?.terminalRows,
    terminalCols: core?.terminalCols,
    notes: core?.notes ?? '',
  };
}

function normalizeDraft(draft: CoreDraft, fallbackAgent: string, fallbackModel: string): CoreDraft {
  return {
    ...draft,
    alias: draft.alias.trim() || 'Core',
    endpoint: draft.endpoint.trim().replace(/\/$/, ''),
    apiKey: draft.apiKey.trim(),
    defaultAgentType: draft.defaultAgentType || fallbackAgent,
    defaultOpenCodeModel: draft.defaultOpenCodeModel || fallbackModel,
    terminalRows: clampOptional(draft.terminalRows, 10, 80),
    terminalCols: clampOptional(draft.terminalCols, 40, 240),
    defaultProjectPath: draft.defaultProjectPath?.trim(),
  };
}

function numberOrUndefined(value: string) {
  if (!value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function clampOptional(value: number | undefined, min: number, max: number) {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, Math.round(value)));
}
