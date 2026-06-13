import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Clipboard, CornerDownLeft, Plus, TerminalSquare, X } from 'lucide-react';
import { FitAddon } from '@xterm/addon-fit';
import { SerializeAddon } from '@xterm/addon-serialize';
import { Terminal } from '@xterm/xterm';
import { CoreApi } from '../api';
import { base64ToBytes } from '../lib';
import { useAppStore } from '../store';
import type { RpcEvent, TerminalPane, TerminalSnapshot } from '../types';

const TERMINAL_THEME = {
  background: '#0a0c0a',
  foreground: '#e8ede3',
  cursor: '#9fd067',
  cursorAccent: '#0a0c0a',
  selectionBackground: 'rgba(159, 208, 103, 0.32)',
  black: '#11140f',
  red: '#e2777a',
  green: '#9fd067',
  yellow: '#d8c66a',
  blue: '#6db7c4',
  magenta: '#c08fd0',
  cyan: '#79c7c0',
  white: '#d6dccf',
  brightBlack: '#5c6657',
  brightGreen: '#b6e088',
};

const SCREEN_SNAPSHOT_PREFIX = 'evcod.terminal.screen.v1.';
const MAX_SCREEN_SNAPSHOT_CHARS = 800_000;
const MAX_SCREEN_SNAPSHOT_SCROLLBACK = 500;
const FRESH_SCREEN_SNAPSHOT_MS = 2 * 60 * 1000;
const TERMINAL_EVENT_SESSION =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now());

type CachedTerminalScreen = {
  paneId: string;
  protocolVersion: 1;
  data: string;
  eventSession: string;
  eventSeq: number;
  outputSeq: number;
  rows: number;
  cols: number;
  savedAt: string;
};

// Renders the live terminal for a single pane. The pane tab strip lives in
// PaneTabs (App) so it stays visible in chat mode too; this component is purely
// the xterm surface for whichever pane is active in terminal mode.
export function TerminalView(props: {
  api?: CoreApi;
  projectId?: string;
  paneId?: string;
  panes: TerminalPane[];
  events: RpcEvent[];
  clearRef?: MutableRefObject<(() => void) | null>;
  onNewPane?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const lastSeqRef = useRef(0);
  const lastOutputSeqRef = useRef(0);
  const eventsRef = useRef<RpcEvent[]>(props.events);
  const restorePendingRef = useRef(false);
  const terminalSettings = useAppStore((state) => state.frontendSettings);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteDraft, setPasteDraft] = useState('');
  const [pasteBusy, setPasteBusy] = useState(false);
  const [restoreSource, setRestoreSource] = useState<'screen' | 'server' | 'empty'>('empty');

  const activePane = props.panes.find((pane) => pane.id === props.paneId);
  const hasPane = Boolean(props.paneId && activePane);

  eventsRef.current = props.events;

  async function sendTerminalInput(data: string) {
    if (!data || !props.api || !props.paneId || !hasPane) return;
    await props.api.inputPane(props.paneId, data);
    terminalRef.current?.focus();
  }

  async function submitPaste() {
    const text = pasteDraft;
    if (!text) return;
    setPasteBusy(true);
    try {
      await sendTerminalInput(text);
      setPasteDraft('');
      setPasteOpen(false);
    } finally {
      setPasteBusy(false);
    }
  }

  async function pasteFromClipboard() {
    if (!navigator.clipboard?.readText) return;
    setPasteBusy(true);
    try {
      const text = await navigator.clipboard.readText();
      if (text) await sendTerminalInput(text);
      setPasteOpen(false);
      setPasteDraft('');
    } finally {
      setPasteBusy(false);
    }
  }

  useEffect(() => {
    if (!hostRef.current || !props.paneId) return;
    const paneId = props.paneId;
    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: terminalSettings.terminalFontFamily,
      fontSize: terminalSettings.terminalFontSize,
      lineHeight: terminalSettings.terminalLineHeight,
      letterSpacing: 0,
      scrollback: terminalSettings.terminalScrollback,
      theme: TERMINAL_THEME,
    });
    const fit = new FitAddon();
    const serialize = new SerializeAddon();
    terminal.loadAddon(fit);
    terminal.loadAddon(serialize);
    terminal.open(hostRef.current);
    terminal.clear();
    terminal.focus();
    terminalRef.current = terminal;
    if (props.clearRef) props.clearRef.current = () => terminal.clear();
    lastSeqRef.current = 0;
    lastOutputSeqRef.current = 0;
    restorePendingRef.current = true;
    setRestoreSource('empty');
    let resizeTimer: number | undefined;
    const fitTerminal = () => {
      try {
        fit.fit();
      } catch {
        // The host can briefly report zero dimensions while the grid settles.
      }
    };
    requestAnimationFrame(fitTerminal);

    let cancelled = false;
    const cachedOnAttach = readCachedScreen(paneId);
    if (cachedOnAttach?.data && isFreshCachedScreen(cachedOnAttach)) {
      lastOutputSeqRef.current = cachedOnAttach.outputSeq;
      lastSeqRef.current = cachedOnAttach.eventSession === TERMINAL_EVENT_SESSION ? cachedOnAttach.eventSeq : 0;
      terminal.write(cachedOnAttach.data);
      setRestoreSource('screen');
      restorePendingRef.current = false;
      writeTerminalEvents(terminal, eventsRef.current, paneId, lastSeqRef, lastOutputSeqRef);
    } else if (props.api) {
      void props.api
        .snapshotPane(paneId)
        .then((snapshot) => {
          if (cancelled) return;
          const cached = readCachedScreen(paneId);
          const serverOutputSeq = terminalSnapshotSeq(snapshot);
          const sameSessionScreen = cached?.eventSession === TERMINAL_EVENT_SESSION;
          if (cached && cached.data && (sameSessionScreen || cached.outputSeq >= serverOutputSeq)) {
            lastOutputSeqRef.current = cached.outputSeq;
            lastSeqRef.current = sameSessionScreen ? cached.eventSeq : 0;
            terminal.write(cached.data);
            setRestoreSource('screen');
          } else if (snapshot.data) {
            lastOutputSeqRef.current = serverOutputSeq;
            terminal.write(base64ToBytes(snapshot.data));
            setRestoreSource('server');
          } else {
            setRestoreSource('empty');
          }
          restorePendingRef.current = false;
          writeTerminalEvents(terminal, eventsRef.current, paneId, lastSeqRef, lastOutputSeqRef);
        })
        .catch(() => {
          if (!cancelled) {
            const cached = readCachedScreen(paneId);
            if (cached?.data) {
              lastOutputSeqRef.current = cached.outputSeq;
              lastSeqRef.current = cached.eventSession === TERMINAL_EVENT_SESSION ? cached.eventSeq : 0;
              terminal.write(cached.data);
              setRestoreSource('screen');
            } else {
              terminal.writeln('\x1b[2;37mUnable to load terminal snapshot.\x1b[0m');
              setRestoreSource('empty');
            }
            restorePendingRef.current = false;
            writeTerminalEvents(terminal, eventsRef.current, paneId, lastSeqRef, lastOutputSeqRef);
          }
        });
    } else {
      restorePendingRef.current = false;
    }

    const disposeData = terminal.onData((data) => {
      if (props.api) void props.api.inputPane(paneId, data);
    });
    const resizeObserver = new ResizeObserver(() => {
      if (resizeTimer !== undefined) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        fitTerminal();
        if (terminal.rows > 0 && terminal.cols > 0 && props.api) {
          void props.api.resizePane(paneId, terminal.rows, terminal.cols).catch(() => {});
        }
      }, 40);
    });
    resizeObserver.observe(hostRef.current);
    return () => {
      cancelled = true;
      writeCachedScreen(paneId, serialize, terminal, lastSeqRef.current, lastOutputSeqRef.current);
      if (resizeTimer !== undefined) window.clearTimeout(resizeTimer);
      if (props.clearRef) props.clearRef.current = null;
      disposeData.dispose();
      resizeObserver.disconnect();
      terminal.dispose();
      terminalRef.current = null;
      restorePendingRef.current = false;
    };
  }, [
    props.api,
    props.paneId,
    terminalSettings.terminalFontFamily,
    terminalSettings.terminalFontSize,
    terminalSettings.terminalLineHeight,
    terminalSettings.terminalScrollback,
  ]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal || restorePendingRef.current) return;
    writeTerminalEvents(terminal, props.events, props.paneId, lastSeqRef, lastOutputSeqRef);
  }, [props.events, props.paneId]);

  return (
    <div className="terminal-stage" onClick={() => terminalRef.current?.focus()}>
      <div className="terminal-host" ref={hostRef} data-restore-source={restoreSource} />
      {hasPane ? (
        <div className="terminal-quickbar" aria-label="Terminal quick keys" onClick={(event) => event.stopPropagation()}>
          <TerminalQuickButton label="Esc" title="Send Escape" onClick={() => void sendTerminalInput('\x1b')} />
          <TerminalQuickButton label="Tab" title="Send Tab" onClick={() => void sendTerminalInput('\t')} />
          <TerminalQuickButton icon={<CornerDownLeft size={14} />} label="Enter" title="Send Enter" onClick={() => void sendTerminalInput('\r')} />
          <TerminalQuickButton label="C" title="Send Ctrl+C" prefix="Ctrl" onClick={() => void sendTerminalInput('\x03')} />
          <TerminalQuickButton label="D" title="Send Ctrl+D" prefix="Ctrl" onClick={() => void sendTerminalInput('\x04')} />
          <TerminalQuickButton icon={<ArrowUp size={14} />} label="Up" title="Send Up arrow" onClick={() => void sendTerminalInput('\x1b[A')} />
          <TerminalQuickButton icon={<ArrowDown size={14} />} label="Down" title="Send Down arrow" onClick={() => void sendTerminalInput('\x1b[B')} />
          <TerminalQuickButton icon={<ArrowLeft size={14} />} label="Left" title="Send Left arrow" onClick={() => void sendTerminalInput('\x1b[D')} />
          <TerminalQuickButton icon={<ArrowRight size={14} />} label="Right" title="Send Right arrow" onClick={() => void sendTerminalInput('\x1b[C')} />
          <button
            type="button"
            className="terminal-quick-key paste"
            title="Open terminal paste fallback"
            aria-label="Open terminal paste fallback"
            onClick={() => setPasteOpen(true)}
          >
            <Clipboard size={14} />
            <span>Paste</span>
          </button>
        </div>
      ) : null}
      {pasteOpen ? (
        <div className="terminal-paste-panel" role="dialog" aria-label="Terminal paste fallback" onClick={(event) => event.stopPropagation()}>
          <div className="terminal-paste-head">
            <strong>Paste</strong>
            <button type="button" className="icon-btn xs" aria-label="Close terminal paste" onClick={() => setPasteOpen(false)}>
              <X size={13} />
            </button>
          </div>
          <textarea
            value={pasteDraft}
            onChange={(event) => setPasteDraft(event.target.value)}
            aria-label="Terminal paste text"
            spellCheck={false}
            autoFocus
          />
          <div className="terminal-paste-actions">
            <button type="button" className="ghost-sm" disabled={pasteBusy || !navigator.clipboard?.readText} onClick={() => void pasteFromClipboard()}>
              <Clipboard size={13} /> Clipboard
            </button>
            <button type="button" className="primary-action inline" disabled={pasteBusy || !pasteDraft} onClick={() => void submitPaste()}>
              Send paste
            </button>
          </div>
        </div>
      ) : null}
      {!hasPane ? (
        <div className="terminal-overlay">
          <div className="empty-state">
            <TerminalSquare size={28} />
            <span>{props.projectId ? 'No terminal open for this pane.' : 'Select a project, then open a terminal.'}</span>
            {props.onNewPane ? (
              <button className="primary-action inline" onClick={props.onNewPane}>
                <Plus size={14} /> Create terminal
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function writeTerminalEvents(
  terminal: Terminal,
  events: RpcEvent[],
  paneId: string | undefined,
  lastSeqRef: MutableRefObject<number>,
  lastOutputSeqRef: MutableRefObject<number>,
) {
  if (!paneId) return;
  // Cursor by monotonic seq, not array index: the events buffer is trimmed from
  // the front, so an absolute index would stall once the buffer saturates.
  let maxSeq = lastSeqRef.current;
  for (const event of events) {
    const seq = event.seq ?? 0;
    if (seq <= lastSeqRef.current) continue;
    if (seq > maxSeq) maxSeq = seq;
    if (event.event !== 'terminalOutput' || event.payload.paneId !== paneId) continue;
    const outputSeq = numberFromUnknown(event.payload.seq);
    if (outputSeq > 0 && outputSeq <= lastOutputSeqRef.current) continue;
    const terminalBytes = event.payload.terminalBytes;
    if (terminalBytes instanceof Uint8Array && terminalBytes.length > 0) {
      terminal.write(terminalBytes);
      if (outputSeq > 0) lastOutputSeqRef.current = outputSeq;
      continue;
    }
    const data = event.payload.data;
    if (typeof data === 'string' && data.length > 0) {
      terminal.write(base64ToBytes(data));
      if (outputSeq > 0) lastOutputSeqRef.current = outputSeq;
    }
  }
  lastSeqRef.current = maxSeq;
}

function terminalSnapshotSeq(snapshot: TerminalSnapshot) {
  return numberFromUnknown(snapshot.seq);
}

function numberFromUnknown(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function readCachedScreen(paneId: string): CachedTerminalScreen | undefined {
  try {
    const raw = window.localStorage.getItem(`${SCREEN_SNAPSHOT_PREFIX}${paneId}`);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<CachedTerminalScreen>;
    if (parsed.protocolVersion !== 1 || parsed.paneId !== paneId || typeof parsed.data !== 'string') return undefined;
    return {
      paneId,
      protocolVersion: 1,
      data: parsed.data,
      eventSession: typeof parsed.eventSession === 'string' ? parsed.eventSession : '',
      eventSeq: numberFromUnknown(parsed.eventSeq),
      outputSeq: numberFromUnknown(parsed.outputSeq),
      rows: numberFromUnknown(parsed.rows),
      cols: numberFromUnknown(parsed.cols),
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
    };
  } catch {
    return undefined;
  }
}

function writeCachedScreen(paneId: string, serialize: SerializeAddon, terminal: Terminal, eventSeq: number, outputSeq: number) {
  try {
    const data = serialize.serialize({ scrollback: MAX_SCREEN_SNAPSHOT_SCROLLBACK });
    if (!data || data.length > MAX_SCREEN_SNAPSHOT_CHARS) return;
    const snapshot: CachedTerminalScreen = {
      paneId,
      protocolVersion: 1,
      data,
      eventSession: TERMINAL_EVENT_SESSION,
      eventSeq,
      outputSeq,
      rows: terminal.rows,
      cols: terminal.cols,
      savedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(`${SCREEN_SNAPSHOT_PREFIX}${paneId}`, JSON.stringify(snapshot));
  } catch {
    // Browser storage can be disabled or full; the server ring snapshot remains the fallback.
  }
}

function isFreshCachedScreen(snapshot: CachedTerminalScreen) {
  const savedAt = Date.parse(snapshot.savedAt);
  return Number.isFinite(savedAt) && Date.now() - savedAt < FRESH_SCREEN_SNAPSHOT_MS;
}

function TerminalQuickButton(props: {
  label: string;
  title: string;
  prefix?: string;
  icon?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" className="terminal-quick-key" title={props.title} aria-label={props.title} onClick={props.onClick}>
      {props.icon ?? (props.prefix ? <small>{props.prefix}</small> : null)}
      <span>{props.label}</span>
    </button>
  );
}
