import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  ArrowUp,
  BarChart3,
  Bot,
  Brain,
  ChevronDown,
  Check,
  FileText,
  Gauge,
  ListChecks,
  LoaderCircle,
  MessageSquare,
  Plus,
  RefreshCw,
  ShieldCheck,
  Square,
  X,
  Zap,
} from 'lucide-react';
import { cx, formatBytes } from '../../lib';
import type { AgentSession } from '../../types';

export type ComposerOption = {
  value: string;
  label: string;
  description?: string;
};

export type ComposerConversationSummary = {
  conversationId?: string;
  totalMessages: number;
  userMessages: number;
  assistantMessages: number;
  terminalMessages: number;
  webMessages: number;
  lastMessageAt?: string;
};

export type ComposerContextSummary = {
  usedTokens: number;
  maxTokens: number;
  percentage: number;
  measured: boolean;
  messageCount: number;
  activeModes: string[];
  modelLabel: string;
};

export type ComposerUsageSummary = {
  hasUsage: boolean;
  turns: number;
  input: number;
  output: number;
  reasoning: number;
  total: number;
  lastInput?: number;
  lastOutput?: number;
  lastReasoning?: number;
  lastTotal?: number;
  totalCostUsd?: number;
};

type ComposerAttachment = {
  id: string;
  name: string;
  type: string;
  size: number;
  content?: string;
};

export function ComposerInput(props: {
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: (content: string) => Promise<boolean>;
  onCancel: () => Promise<void>;
  agentType: string;
  model: string;
  agentOptions: ComposerOption[];
  modelOptions: ComposerOption[];
  onAgentTypeChange: (value: string) => void;
  onModelChange: (value: string) => void;
  effort: string;
  onEffortChange: (value: string) => void;
  permissionMode: string;
  onPermissionModeChange: (value: string) => void;
  fastMode: boolean;
  onFastModeChange: (value: boolean) => void;
  planMode: boolean;
  onPlanModeChange: (value: boolean) => void;
  conversationSummary: ComposerConversationSummary;
  contextSummary: ComposerContextSummary;
  usageSummary: ComposerUsageSummary;
  onSyncConversation: () => Promise<void>;
  session?: AgentSession;
  statusText: string;
  disabled: boolean;
  lockedByTerminal: boolean;
  sending: boolean;
  starting: boolean;
  cancelling: boolean;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [syncingConversation, setSyncingConversation] = useState(false);
  const hasSendableContent = props.draft.trim().length > 0 || attachments.length > 0;
  const running = Boolean(props.session?.lockOwner);
  const canCancel = Boolean(props.session && (props.session.lockOwner || props.session.status === 'running' || props.session.status === 'cancelling'));
  const primaryCancels = canCancel;
  const primaryDisabled = props.cancelling || (primaryCancels ? false : props.disabled || !hasSendableContent);
  const busy = props.sending || props.starting || props.cancelling;

  async function submit() {
    if (primaryCancels) {
      await props.onCancel();
      return;
    }
    const content = buildSubmissionText(props.draft, attachments);
    if (!content.trim()) return;
    const ok = await props.onSend(content);
    if (ok) setAttachments([]);
  }

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    const next: ComposerAttachment[] = [];
    for (const file of Array.from(files)) {
      next.push(await readComposerAttachment(file));
    }
    setAttachments((items) => [...items, ...next]);
  }

  async function syncConversation() {
    setSyncingConversation(true);
    try {
      await props.onSyncConversation();
    } finally {
      setSyncingConversation(false);
    }
  }

  return (
    <div className={cx('composer-shell', props.lockedByTerminal && 'locked')}>
      <div className="composer">
        {attachments.length > 0 ? (
          <div className="composer-attachments" aria-label="Selected attachments">
            {attachments.map((attachment) => (
              <button
                key={attachment.id}
                type="button"
                className="composer-attachment-pill"
                title={`Remove ${attachment.name}`}
                onClick={() => setAttachments((items) => items.filter((item) => item.id !== attachment.id))}
              >
                <FileText size={14} />
                <span>{attachment.name}</span>
                <small>{formatBytes(attachment.size)}</small>
                <X size={13} />
              </button>
            ))}
          </div>
        ) : null}

        <textarea
          value={props.draft}
          disabled={props.disabled}
          onChange={(event) => props.onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
          aria-label="Send a prompt"
          placeholder={props.lockedByTerminal ? 'Terminal turn is running' : props.session ? 'Send a prompt' : 'Send a prompt to launch the agent'}
        />

        <div className="composer-toolbar">
          <div className="composer-toolbar-left">
            <input
              ref={fileInputRef}
              className="composer-file-input"
              type="file"
              multiple
              onChange={(event) => {
                void handleFiles(event.currentTarget.files);
                event.currentTarget.value = '';
              }}
            />
            <button
              type="button"
              className="composer-icon-button"
              title="Add attachment"
              aria-label="Add attachment"
              disabled={props.disabled}
              onClick={() => fileInputRef.current?.click()}
            >
              <Plus size={22} />
            </button>

            <ComposerMenuChip
              title="AI Agent type"
              icon={<Bot size={20} />}
              value={props.agentType}
              disabled={props.disabled || running}
              options={props.agentOptions}
              onChange={props.onAgentTypeChange}
            />

            <ComposerMenuChip
              title="AI Agent model"
              icon={<Bot size={20} />}
              value={props.model}
              disabled={props.disabled || running}
              options={props.modelOptions}
              onChange={props.onModelChange}
            />

            <ComposerMenuChip
              title="Thinking effort"
              icon={<Brain size={20} />}
              value={props.effort}
              disabled={props.disabled || running}
              options={EFFORT_OPTIONS}
              onChange={props.onEffortChange}
            />

            <ComposerMenuChip
              title="Permission mode"
              icon={<ShieldCheck size={20} />}
              value={props.permissionMode}
              disabled={props.disabled || running}
              options={PERMISSION_OPTIONS}
              onChange={props.onPermissionModeChange}
            />

          </div>

          <div className="composer-toolbar-right">
            <span
              className={cx('composer-activity', (busy || running) && 'active')}
              title={props.statusText}
              aria-label={props.statusText}
            >
              <LoaderCircle size={25} />
            </span>
            <button
              type="button"
              className={cx('composer-send-button', primaryCancels && 'cancel')}
              aria-label={primaryCancels ? 'Cancel' : 'Send'}
              title={primaryCancels ? 'Cancel' : 'Send'}
              disabled={primaryDisabled}
              onClick={() => void submit()}
            >
              {busy ? <LoaderCircle className="composer-loader" size={22} /> : primaryCancels ? <Square size={17} /> : <ArrowUp size={24} />}
            </button>
          </div>
        </div>

        <div className="composer-status-row">
          <span className="agent-state">
            <span className={cx('agent-dot', props.session?.status === 'running' ? 'run' : props.session ? 'ok' : 'idle')} />
            <span>{props.statusText}</span>
            {props.session?.lockOwner ? (
              <span className="lock-chip">
                <ShieldCheck size={12} /> {props.session.lockOwner}
              </span>
            ) : null}
            {props.lockedByTerminal ? <span className="terminal-drive-chip">Terminal turn</span> : null}
          </span>
          <div className="composer-footer-tools" aria-label="Composer controls">
            <ComposerFooterToggle
              title={props.fastMode ? 'Fast mode on' : 'Fast mode off'}
              label="Fast"
              icon={<Zap size={15} />}
              active={props.fastMode}
              disabled={props.disabled || running}
              onClick={() => props.onFastModeChange(!props.fastMode)}
              ariaLabel="Toggle fast mode"
            />
            <ComposerFooterToggle
              title={props.planMode ? 'Plan mode on' : 'Plan mode off'}
              label="Plan"
              icon={<ListChecks size={15} />}
              active={props.planMode}
              disabled={props.disabled || running}
              onClick={() => props.onPlanModeChange(!props.planMode)}
              ariaLabel="Toggle plan mode"
            />
            <ComposerInfoButton title="Conversation summary" label="Chat" icon={<MessageSquare size={15} />}>
              <SummaryHeader title="Conversation" detail={props.conversationSummary.conversationId ? shortId(props.conversationSummary.conversationId) : 'No conversation'} />
              <SummaryGrid
                rows={[
                  ['Messages', formatCount(props.conversationSummary.totalMessages)],
                  ['User', formatCount(props.conversationSummary.userMessages)],
                  ['Assistant', formatCount(props.conversationSummary.assistantMessages)],
                  ['Terminal', formatCount(props.conversationSummary.terminalMessages)],
                  ['Chat', formatCount(props.conversationSummary.webMessages)],
                  ['Updated', props.conversationSummary.lastMessageAt ? formatClock(props.conversationSummary.lastMessageAt) : 'Never'],
                ]}
              />
              <button type="button" className="composer-popover-action" disabled={syncingConversation || !props.conversationSummary.conversationId} onClick={() => void syncConversation()}>
                <RefreshCw size={13} className={syncingConversation ? 'spin' : undefined} />
                Sync conversation
              </button>
            </ComposerInfoButton>
            <ComposerInfoButton title="Context summary" label="Context" icon={<Gauge size={15} />} metric={`${Math.round(props.contextSummary.percentage)}%`}>
              <SummaryHeader title="Context" detail={props.contextSummary.measured ? 'Reported by agent' : 'Estimated from conversation'} />
              <ContextMeter percentage={props.contextSummary.percentage} />
              <SummaryGrid
                rows={[
                  ['Used', formatCount(props.contextSummary.usedTokens)],
                  ['Window', formatCount(props.contextSummary.maxTokens)],
                  ['Messages', formatCount(props.contextSummary.messageCount)],
                  ['Model', props.contextSummary.modelLabel || 'CLI default'],
                  ['Modes', props.contextSummary.activeModes.length ? props.contextSummary.activeModes.join(', ') : 'Default'],
                ]}
              />
            </ComposerInfoButton>
            <ComposerInfoButton title="Usage summary" label="Usage" icon={<BarChart3 size={15} />} metric={props.usageSummary.hasUsage ? formatTokenLabel(props.usageSummary.total) : '0'}>
              <SummaryHeader title="Usage" detail={props.usageSummary.hasUsage ? `${props.usageSummary.turns} reported turns` : 'No usage event yet'} />
              <SummaryGrid
                rows={[
                  ['Input', formatCount(props.usageSummary.input)],
                  ['Output', formatCount(props.usageSummary.output)],
                  ['Reasoning', formatCount(props.usageSummary.reasoning)],
                  ['Total', formatCount(props.usageSummary.total)],
                  ['Last turn', props.usageSummary.lastTotal !== undefined ? formatTokenLabel(props.usageSummary.lastTotal) : 'None'],
                  ['Cost', props.usageSummary.totalCostUsd !== undefined ? formatUsd(props.usageSummary.totalCostUsd) : 'Not reported'],
                ]}
              />
            </ComposerInfoButton>
          </div>
        </div>
      </div>
    </div>
  );
}

function ComposerFooterToggle(props: {
  title: string;
  label: string;
  icon: ReactNode;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      className={cx('composer-footer-button', props.active && 'active')}
      title={props.title}
      aria-label={props.ariaLabel}
      aria-pressed={props.active}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.icon}
      <span>{props.label}</span>
    </button>
  );
}

function ComposerInfoButton(props: { title: string; label: string; icon: ReactNode; metric?: string; children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);
  return (
    <div ref={rootRef} className="composer-info-wrap">
      <button
        type="button"
        className={cx('composer-footer-button', open && 'open')}
        title={props.title}
        aria-label={props.title}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {props.icon}
        <span>{props.label}</span>
        {props.metric ? <em>{props.metric}</em> : null}
      </button>
      {open ? (
        <div className="composer-info-popover" role="dialog" aria-label={props.title}>
          {props.children}
        </div>
      ) : null}
    </div>
  );
}

function SummaryHeader(props: { title: string; detail: string }) {
  return (
    <div className="composer-summary-header">
      <strong>{props.title}</strong>
      <small>{props.detail}</small>
    </div>
  );
}

function SummaryGrid(props: { rows: Array<[string, string]> }) {
  return (
    <div className="composer-summary-grid">
      {props.rows.map(([label, value]) => (
        <div key={label}>
          <span>{label}</span>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}

function ContextMeter(props: { percentage: number }) {
  const clamped = Math.max(0, Math.min(100, props.percentage));
  const style = { '--context-progress': `${clamped * 3.6}deg` } as CSSProperties;
  return (
    <div className="composer-context-meter-row">
      <span className={cx('composer-context-meter', clamped >= 90 ? 'danger' : clamped >= 70 ? 'warn' : undefined)} style={style}>
        <span />
      </span>
      <strong>{Math.round(props.percentage)}% used</strong>
    </div>
  );
}

function ComposerMenuChip(props: {
  title: string;
  icon: ReactNode;
  value: string;
  options: ComposerOption[];
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const selected = props.options.find((option) => option.value === props.value);
  useEffect(() => {
    if (!open) return undefined;
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="composer-menu-chip">
      <button
        type="button"
        className={cx('composer-chip', open && 'open')}
        title={props.title}
        aria-label={props.title}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={props.disabled}
        onClick={() => setOpen((value) => !value)}
      >
        {props.icon}
        <span>{(selected?.label ?? props.value) || 'CLI default'}</span>
        <ChevronDown size={16} />
      </button>
      {open ? (
        <div className="composer-menu-popover" role="listbox" aria-label={props.title}>
          {props.options.map((option) => {
            const active = option.value === props.value;
            return (
              <button
                key={option.value}
                type="button"
                className={cx('composer-menu-option', active && 'selected')}
                role="option"
                aria-selected={active}
                onClick={() => {
                  props.onChange(option.value);
                  setOpen(false);
                }}
              >
                <span>
                  <strong>{option.label}</strong>
                  {option.description ? <small>{option.description}</small> : null}
                </span>
                {active ? <Check size={15} /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

const EFFORT_OPTIONS: ComposerOption[] = [
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'extra-high', label: 'Extra high' },
];

const PERMISSION_OPTIONS: ComposerOption[] = [
  { value: 'full-access', label: 'Full access' },
  { value: 'ask-first', label: 'Ask first' },
  { value: 'read-only', label: 'Read only' },
];

function formatCount(value: number) {
  if (!Number.isFinite(value)) return '0';
  return Math.round(value).toLocaleString();
}

function formatTokenLabel(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(value));
}

function formatClock(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatUsd(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 'Not reported';
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

function shortId(value: string) {
  return value.length > 10 ? `${value.slice(0, 4)}...${value.slice(-4)}` : value;
}

async function readComposerAttachment(file: File): Promise<ComposerAttachment> {
  const base = {
    id: crypto.randomUUID(),
    name: file.name,
    type: file.type || 'application/octet-stream',
    size: file.size,
  };
  if (!isTextAttachment(file) || file.size > 512 * 1024) return base;
  return { ...base, content: await file.text() };
}

function isTextAttachment(file: File) {
  if (file.type.startsWith('text/')) return true;
  return /\.(md|txt|json|ya?ml|toml|ini|log|js|jsx|ts|tsx|css|scss|html|xml|go|rs|py|java|c|cpp|h|hpp|cs|sh|ps1|sql)$/i.test(file.name);
}

function buildSubmissionText(draft: string, attachments: ComposerAttachment[]) {
  const text = draft.trim();
  if (attachments.length === 0) return text;
  const rendered = attachments.map((attachment) => {
    if (attachment.content !== undefined) {
      return [
        `Attached file: ${attachment.name} (${formatBytes(attachment.size)})`,
        '',
        '```',
        attachment.content,
        '```',
      ].join('\n');
    }
    return `Attached file: ${attachment.name} (${attachment.type}, ${formatBytes(attachment.size)})`;
  });
  return [text, 'Attachments:', ...rendered].filter(Boolean).join('\n\n');
}
