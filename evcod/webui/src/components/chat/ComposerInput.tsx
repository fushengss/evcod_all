import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent, ReactNode } from 'react';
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
  Mic,
  MicOff,
  Plus,
  RefreshCw,
  SendHorizonal,
  ShieldCheck,
  Square,
  Timer,
  X,
  Users,
  Zap,
} from 'lucide-react';
import { cx, formatBytes } from '../../lib';
import { formatFileReference } from '../../fileLinks';
import type { AgentSession, QueuedMessage } from '../../types';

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

type ScratchItem = {
  id: string;
  text: string;
  createdAt: number;
};

type ComposerSuggestion = {
  id: string;
  label: string;
  detail: string;
  replacement: string;
  start: number;
  end: number;
};

const SCRATCH_STORAGE_KEY = 'evcod-composer-scratchlist';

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
  autocompletePaths?: string[];
  queuedMessages?: QueuedMessage[];
  onQueueDraft?: (content: string, scheduledAt?: string) => Promise<boolean>;
  onSendQueued?: (message: QueuedMessage) => Promise<void>;
  onCancelQueued?: (message: QueuedMessage) => Promise<void>;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const recognitionRef = useRef<any>(null);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [syncingConversation, setSyncingConversation] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [cursorPosition, setCursorPosition] = useState(0);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(0);
  const [scratchOpen, setScratchOpen] = useState(false);
  const [scratchItems, setScratchItems] = useState<ScratchItem[]>([]);
  const [dictating, setDictating] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleAt, setScheduleAt] = useState(defaultScheduleLocal());
  const hasSendableContent = props.draft.trim().length > 0 || attachments.length > 0;
  const running = Boolean(props.session?.lockOwner);
  const canCancel = Boolean(
    props.session &&
      (props.session.lockOwner ||
        props.session.status === 'running' ||
        props.session.status === 'pending_turn' ||
        props.session.status === 'blocked_on_permission' ||
        props.session.status === 'cancelling'),
  );
  const primaryCancels = canCancel;
  const primaryDisabled = props.cancelling || (primaryCancels ? false : props.disabled || !hasSendableContent);
  const busy = props.sending || props.starting || props.cancelling;
  const suggestions = buildAutocompleteSuggestions(props.draft, cursorPosition, props.autocompletePaths ?? []);
  const activeQueue = (props.queuedMessages ?? []).filter((item) => item.status === 'queued' || item.status === 'scheduled');
  const speechSupported = typeof window !== 'undefined' && Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  const collaboration = collaborationSummary(props.conversationSummary, props.session);

  useEffect(() => {
    setActiveSuggestionIndex(0);
  }, [props.draft, cursorPosition]);

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(SCRATCH_STORAGE_KEY) ?? '[]');
      if (Array.isArray(stored)) {
        setScratchItems(stored.filter((item) => typeof item?.id === 'string' && typeof item?.text === 'string').slice(0, 12));
      }
    } catch {
      setScratchItems([]);
    }
  }, []);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop?.();
    };
  }, []);

  useEffect(() => {
    if (!scratchOpen && !scheduleOpen) return undefined;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setScratchOpen(false);
      setScheduleOpen(false);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [scheduleOpen, scratchOpen]);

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

  async function handleFiles(files: FileList | File[] | null) {
    if (!files || files.length === 0) return;
    const next: ComposerAttachment[] = [];
    for (const file of Array.from(files)) {
      next.push(await readComposerAttachment(file));
    }
    setAttachments((items) => [...items, ...next]);
  }

  function insertFileReferences(paths: string[]) {
    const refs = paths.map(formatFileReference).filter(Boolean);
    if (refs.length === 0) return;
    const textarea = textareaRef.current;
    const value = props.draft;
    const start = textarea?.selectionStart ?? value.length;
    const end = textarea?.selectionEnd ?? start;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const prefix = before.length === 0 || /\s$/.test(before) ? '' : ' ';
    const suffix = after.length === 0 || /^\s/.test(after) ? '' : ' ';
    const insertion = `${prefix}${refs.join(' ')}${suffix}`;
    props.onDraftChange(`${before}${insertion}${after}`);
    requestAnimationFrame(() => {
      textarea?.focus();
      const cursor = start + insertion.length;
      textarea?.setSelectionRange(cursor, cursor);
    });
  }

  function replaceDraftRange(start: number, end: number, replacement: string) {
    const before = props.draft.slice(0, start);
    const after = props.draft.slice(end);
    const suffix = after.length === 0 || /^\s/.test(after) ? '' : ' ';
    const next = `${before}${replacement}${suffix}${after}`;
    const cursor = before.length + replacement.length + suffix.length;
    props.onDraftChange(next);
    setCursorPosition(cursor);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(cursor, cursor);
    });
  }

  function insertTextAtCursor(text: string) {
    const textarea = textareaRef.current;
    const value = props.draft;
    const start = textarea?.selectionStart ?? value.length;
    const end = textarea?.selectionEnd ?? start;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const prefix = before.length === 0 || /\s$/.test(before) ? '' : ' ';
    const next = `${before}${prefix}${text}${after}`;
    const cursor = start + prefix.length + text.length;
    props.onDraftChange(next);
    setCursorPosition(cursor);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(cursor, cursor);
    });
  }

  function applySuggestion(suggestion = suggestions[activeSuggestionIndex]) {
    if (!suggestion) return;
    replaceDraftRange(suggestion.start, suggestion.end, suggestion.replacement);
  }

  function saveScratch() {
    const text = props.draft.trim();
    if (!text) return;
    const next = [{ id: crypto.randomUUID(), text, createdAt: Date.now() }, ...scratchItems.filter((item) => item.text !== text)].slice(0, 12);
    setScratchItems(next);
    localStorage.setItem(SCRATCH_STORAGE_KEY, JSON.stringify(next));
    setScratchOpen(true);
  }

  function removeScratch(id: string) {
    const next = scratchItems.filter((item) => item.id !== id);
    setScratchItems(next);
    localStorage.setItem(SCRATCH_STORAGE_KEY, JSON.stringify(next));
  }

  function toggleDictation() {
    if (!speechSupported || props.disabled) return;
    if (dictating) {
      recognitionRef.current?.stop?.();
      setDictating(false);
      return;
    }
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.onresult = (event: any) => {
      const transcript = Array.from(event.results ?? [])
        .slice(event.resultIndex ?? 0)
        .map((result: any) => result?.[0]?.transcript ?? '')
        .join(' ')
        .trim();
      if (transcript) insertTextAtCursor(transcript);
    };
    recognition.onerror = () => setDictating(false);
    recognition.onend = () => setDictating(false);
    recognitionRef.current = recognition;
    setDictating(true);
    recognition.start();
  }

  async function queueDraft(scheduledAt?: string) {
    const content = buildSubmissionText(props.draft, attachments);
    if (!content.trim() || !props.onQueueDraft) return;
    const ok = await props.onQueueDraft(content, scheduledAt);
    if (ok) {
      setAttachments([]);
      setScheduleOpen(false);
      setScheduleAt(defaultScheduleLocal());
    }
  }

  async function handleDrop(event: ReactDragEvent<HTMLDivElement | HTMLTextAreaElement>) {
    event.preventDefault();
    setDropActive(false);
    const encoded = event.dataTransfer.getData('application/x-evcod-file-paths') || event.dataTransfer.getData('application/x-evcod-file-path');
    if (encoded) {
      const paths = parseDroppedPaths(encoded);
      insertFileReferences(paths);
      return;
    }
    if (event.dataTransfer.files.length > 0) {
      await handleFiles(event.dataTransfer.files);
    }
  }

  async function handlePaste(event: ReactClipboardEvent<HTMLTextAreaElement>) {
    if (props.disabled) return;
    const files = clipboardImageFiles(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    await handleFiles(files);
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
    <div
      className={cx('composer-shell', props.lockedByTerminal && 'locked', dropActive && 'drop-active')}
      onDragOver={(event) => {
        if (props.disabled) return;
        if (event.dataTransfer.types.includes('application/x-evcod-file-path') || event.dataTransfer.types.includes('application/x-evcod-file-paths') || event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          event.dataTransfer.dropEffect = event.dataTransfer.types.includes('Files') ? 'copy' : 'link';
          setDropActive(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false);
      }}
      onDrop={(event) => void handleDrop(event)}
    >
      <div className="composer">
        {activeQueue.length > 0 ? (
          <div className="queued-message-bar" aria-label="Queued messages">
            {activeQueue.map((message) => (
              <div key={message.id} className={cx('queued-message-pill', message.status === 'scheduled' && 'scheduled')}>
                <span title={message.content}>
                  {message.status === 'scheduled' ? <Timer size={13} /> : <ListChecks size={13} />}
                  <strong>{message.content}</strong>
                  {message.scheduledAt ? <small>{formatScheduleLabel(message.scheduledAt)}</small> : null}
                </span>
                <button type="button" title="Send queued message now" aria-label="Send queued message now" disabled={props.disabled} onClick={() => void props.onSendQueued?.(message)}>
                  <SendHorizonal size={13} />
                </button>
                <button type="button" title="Cancel queued message" aria-label="Cancel queued message" onClick={() => void props.onCancelQueued?.(message)}>
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>
        ) : null}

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
          ref={textareaRef}
          value={props.draft}
          disabled={props.disabled}
          onChange={(event) => {
            props.onDraftChange(event.target.value);
            setCursorPosition(event.currentTarget.selectionStart);
          }}
          onPaste={(event) => void handlePaste(event)}
          onSelect={(event) => setCursorPosition(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            if (suggestions.length > 0) {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveSuggestionIndex((index) => (index + 1) % suggestions.length);
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveSuggestionIndex((index) => (index - 1 + suggestions.length) % suggestions.length);
                return;
              }
              if (event.key === 'Tab' || event.key === 'Enter') {
                event.preventDefault();
                applySuggestion();
                return;
              }
              if (event.key === 'Escape') {
                setActiveSuggestionIndex(0);
                return;
              }
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
          aria-label="Send a prompt"
          placeholder={props.lockedByTerminal ? 'Terminal turn is running' : props.session ? 'Send a prompt' : 'Send a prompt to launch the agent'}
        />
        {suggestions.length > 0 ? (
          <div className="composer-autocomplete" role="listbox" aria-label="Composer autocomplete">
            {suggestions.slice(0, 8).map((suggestion, index) => (
              <button
                key={suggestion.id}
                type="button"
                className={cx(index === activeSuggestionIndex && 'selected')}
                role="option"
                aria-selected={index === activeSuggestionIndex}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applySuggestion(suggestion);
                }}
              >
                <strong>{suggestion.label}</strong>
                <small>{suggestion.detail}</small>
              </button>
            ))}
          </div>
        ) : null}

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
            <div className="composer-info-wrap">
              <button
                type="button"
                className={cx('composer-icon-button', scratchOpen && 'active')}
                title="Scratchlist"
                aria-label="Scratchlist"
                aria-haspopup="dialog"
                aria-expanded={scratchOpen}
                onClick={() => setScratchOpen((value) => !value)}
              >
                <ListChecks size={20} />
              </button>
              {scratchOpen ? (
                <div className="composer-info-popover scratch-popover" role="dialog" aria-label="Scratchlist">
                  <SummaryHeader title="Scratchlist" detail={`${scratchItems.length} saved`} />
                  <button type="button" className="composer-popover-action" disabled={!props.draft.trim()} onClick={saveScratch}>
                    <Plus size={13} />
                    Save draft
                  </button>
                  <div className="scratch-list">
                    {scratchItems.length === 0 ? <small>No saved drafts</small> : null}
                    {scratchItems.map((item) => (
                      <div key={item.id} className="scratch-item">
                        <button type="button" onClick={() => insertTextAtCursor(item.text)} title={item.text}>
                          {item.text}
                        </button>
                        <button type="button" aria-label="Remove scratch item" onClick={() => removeScratch(item.id)}>
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
            <button
              type="button"
              className={cx('composer-icon-button', dictating && 'active')}
              title={speechSupported ? (dictating ? 'Stop dictation' : 'Start dictation') : 'Dictation unavailable'}
              aria-label={dictating ? 'Stop dictation' : 'Start dictation'}
              aria-pressed={dictating}
              disabled={props.disabled || !speechSupported}
              onClick={toggleDictation}
            >
              {dictating ? <MicOff size={20} /> : <Mic size={20} />}
            </button>
            <button
              type="button"
              className="composer-icon-button"
              title="Queue draft"
              aria-label="Queue draft"
              disabled={props.disabled || !hasSendableContent || !props.onQueueDraft}
              onClick={() => void queueDraft()}
            >
              <ListChecks size={20} />
            </button>
            <div className="composer-info-wrap">
              <button
                type="button"
                className={cx('composer-icon-button', scheduleOpen && 'active')}
                title="Schedule draft"
                aria-label="Schedule draft"
                aria-haspopup="dialog"
                aria-expanded={scheduleOpen}
                disabled={props.disabled || !hasSendableContent || !props.onQueueDraft}
                onClick={() => setScheduleOpen((value) => !value)}
              >
                <Timer size={20} />
              </button>
              {scheduleOpen ? (
                <div className="composer-info-popover schedule-popover" role="dialog" aria-label="Schedule draft">
                  <SummaryHeader title="Schedule" detail="Queue for later" />
                  <input className="schedule-input" type="datetime-local" value={scheduleAt} onChange={(event) => setScheduleAt(event.target.value)} />
                  <button type="button" className="composer-popover-action" disabled={!scheduleAt} onClick={() => void queueDraft(localDateTimeToIso(scheduleAt))}>
                    <Timer size={13} />
                    Schedule draft
                  </button>
                </div>
              ) : null}
            </div>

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
            <span className={cx('agent-dot', agentStateTone(props.session))} />
            <span>{props.statusText}</span>
            {props.session?.lockOwner ? (
              <span className="lock-chip">
                <ShieldCheck size={12} /> {props.session.lockOwner}
              </span>
            ) : null}
            {props.lockedByTerminal ? <span className="terminal-drive-chip">Terminal turn</span> : null}
            <span className="collab-chip" title="Collaboration state">
              <Users size={12} /> {collaboration.label}
            </span>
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
                  ['Collab', collaboration.detail],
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

function formatScheduleLabel(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatUsd(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 'Not reported';
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

function collaborationSummary(summary: ComposerConversationSummary, session?: AgentSession) {
  const hasWeb = summary.webMessages > 0;
  const hasTerminal = summary.terminalMessages > 0 || session?.lockOwner === 'terminal';
  if (hasWeb && hasTerminal) return { label: 'Web + Terminal', detail: 'Web and terminal have both contributed' };
  if (hasTerminal) return { label: 'Terminal', detail: 'Terminal-driven conversation' };
  if (hasWeb) return { label: 'Web', detail: 'Web-driven conversation' };
  return { label: 'Solo', detail: 'No shared activity yet' };
}

function defaultScheduleLocal() {
  const date = new Date(Date.now() + 15 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function localDateTimeToIso(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function shortId(value: string) {
  return value.length > 10 ? `${value.slice(0, 4)}...${value.slice(-4)}` : value;
}

function parseDroppedPaths(value: string) {
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map((item) => String(item)).filter(Boolean);
    if (typeof parsed === 'string') return [parsed];
  } catch {
    // Fall through to newline-separated plain text for external integrations.
  }
  return value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function clipboardImageFiles(data: DataTransfer) {
  const fromItems = Array.from(data.items ?? [])
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
  if (fromItems.length > 0) return fromItems;
  return Array.from(data.files ?? []).filter((file) => file.type.startsWith('image/'));
}

function buildAutocompleteSuggestions(draft: string, cursor: number, paths: string[]): ComposerSuggestion[] {
  const start = tokenStart(draft, cursor);
  const token = draft.slice(start, cursor);
  if (token.length < 1) return [];
  if (token.startsWith('/')) {
    const query = token.slice(1).toLowerCase();
    return SLASH_COMMANDS.filter((command) => command.id.includes(query) || command.label.toLowerCase().includes(query))
      .slice(0, 8)
      .map((command) => ({
        id: `slash-${command.id}`,
        label: `/${command.id}`,
        detail: command.label,
        replacement: command.template,
        start,
        end: cursor,
      }));
  }
  if (token.startsWith('@')) {
    const query = token.slice(1).replace(/^["']/, '').toLowerCase();
    return paths
      .filter((path) => path.toLowerCase().includes(query))
      .slice(0, 8)
      .map((path) => ({
        id: `path-${path}`,
        label: formatFileReference(path),
        detail: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) || '/' : 'workspace root',
        replacement: formatFileReference(path),
        start,
        end: cursor,
      }));
  }
  return [];
}

function tokenStart(value: string, cursor: number) {
  let index = Math.max(0, Math.min(cursor, value.length));
  while (index > 0 && !/\s/.test(value[index - 1])) index -= 1;
  return index;
}

function agentStateTone(session?: AgentSession) {
  if (!session) return 'idle';
  if (session.status === 'running' || session.status === 'pending_turn' || session.status === 'initializing') return 'run';
  if (session.status === 'blocked_on_permission' || session.status === 'cancelling') return 'warn';
  if (session.status === 'error' || session.status === 'closed') return 'idle';
  return 'ok';
}

const SLASH_COMMANDS = [
  { id: 'review', label: 'Review diff or files', template: 'Please review this for bugs, regressions, risky behavior, and missing tests: ' },
  { id: 'fix', label: 'Fix a focused issue', template: 'Fix this issue and run the relevant regression tests: ' },
  { id: 'explain', label: 'Explain code or output', template: 'Explain how this works and call out the important tradeoffs: ' },
  { id: 'test', label: 'Plan and run tests', template: 'Run the relevant tests for this change and summarize failures: ' },
  { id: 'plan', label: 'Create an implementation plan', template: 'Create a concrete implementation plan for: ' },
  { id: 'summarize', label: 'Summarize current state', template: 'Summarize the current state, open risks, and next actions for: ' },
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
