import { useEffect, useRef, type MutableRefObject } from 'react';
import { Plus, TerminalSquare } from 'lucide-react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { CoreApi } from '../api';
import { base64ToBytes } from '../lib';
import { useAppStore } from '../store';
import type { RpcEvent, TerminalPane } from '../types';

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
  const terminalSettings = useAppStore((state) => state.frontendSettings);

  const activePane = props.panes.find((pane) => pane.id === props.paneId);
  const hasPane = Boolean(props.paneId && activePane);

  useEffect(() => {
    if (!hostRef.current || !props.paneId) return;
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
    terminal.loadAddon(fit);
    terminal.open(hostRef.current);
    terminal.clear();
    terminal.focus();
    terminalRef.current = terminal;
    if (props.clearRef) props.clearRef.current = () => terminal.clear();
    // Skip events that predate this attach (the snapshot already covers them).
    lastSeqRef.current = props.events.reduce((max, event) => Math.max(max, event.seq ?? 0), 0);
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
    if (props.api && props.paneId) {
      void props.api
        .snapshotPane(props.paneId)
        .then((snapshot) => {
          if (!cancelled && snapshot.data) terminal.write(base64ToBytes(snapshot.data));
        })
        .catch(() => {
          if (!cancelled) terminal.writeln('\x1b[2;37mUnable to load terminal snapshot.\x1b[0m');
        });
    }

    const disposeData = terminal.onData((data) => {
      if (props.api && props.paneId) void props.api.inputPane(props.paneId, data);
    });
    const resizeObserver = new ResizeObserver(() => {
      if (resizeTimer !== undefined) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        fitTerminal();
        if (terminal.rows > 0 && terminal.cols > 0 && props.api && props.paneId) {
          void props.api.resizePane(props.paneId, terminal.rows, terminal.cols).catch(() => {});
        }
      }, 40);
    });
    resizeObserver.observe(hostRef.current);
    return () => {
      cancelled = true;
      if (resizeTimer !== undefined) window.clearTimeout(resizeTimer);
      if (props.clearRef) props.clearRef.current = null;
      disposeData.dispose();
      resizeObserver.disconnect();
      terminal.dispose();
      terminalRef.current = null;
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
    if (!terminal) return;
    // Cursor by monotonic seq, not array index: the events buffer is trimmed from
    // the front, so an absolute index would stall once the buffer saturates.
    let maxSeq = lastSeqRef.current;
    for (const event of props.events) {
      const seq = event.seq ?? 0;
      if (seq <= lastSeqRef.current) continue;
      if (seq > maxSeq) maxSeq = seq;
      if (event.event !== 'terminalOutput' || event.payload.paneId !== props.paneId) continue;
      const data = event.payload.data;
      if (typeof data === 'string' && data.length > 0) terminal.write(base64ToBytes(data));
    }
    lastSeqRef.current = maxSeq;
  }, [props.events, props.paneId]);

  return (
    <div className="terminal-stage" onClick={() => terminalRef.current?.focus()}>
      <div className="terminal-host" ref={hostRef} />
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
