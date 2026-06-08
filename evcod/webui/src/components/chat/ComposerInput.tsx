import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ArrowUp,
  Bot,
  Brain,
  ChevronDown,
  Check,
  FileText,
  ListChecks,
  LoaderCircle,
  Plus,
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
  const hasSendableContent = props.draft.trim().length > 0 || attachments.length > 0;
  const running = Boolean(props.session?.lockOwner);
  const primaryCancels = running && !hasSendableContent;
  const primaryDisabled = props.disabled || props.cancelling || (!hasSendableContent && !primaryCancels);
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

            <button
              type="button"
              className={cx('composer-icon-button', props.fastMode && 'active')}
              title={props.fastMode ? 'Fast mode on' : 'Fast mode off'}
              aria-label="Toggle fast mode"
              aria-pressed={props.fastMode}
              disabled={props.disabled || running}
              onClick={() => props.onFastModeChange(!props.fastMode)}
            >
              <Zap size={20} />
            </button>

            <button
              type="button"
              className={cx('composer-icon-button', props.planMode && 'active')}
              title={props.planMode ? 'Plan mode on' : 'Plan mode off'}
              aria-label="Toggle plan mode"
              aria-pressed={props.planMode}
              disabled={props.disabled || running}
              onClick={() => props.onPlanModeChange(!props.planMode)}
            >
              <ListChecks size={20} />
            </button>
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
          </span>
          {props.lockedByTerminal ? <span>Terminal is driving this turn</span> : null}
        </div>
      </div>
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
