import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { CoreConnection, FrontendSettings, FrontendUiStyle } from './types';

export type AppMode = 'terminal' | 'conversation';
export type WorkspaceMode = AppMode | 'editor';
export type AppView = 'workspace' | 'settings';
export type WorkspaceScope = 'host' | 'project';
type RightPanelTab = 'files' | 'git' | 'events';

export type PaneViewState = {
  mode: AppMode;
  conversationId?: string;
};

type AppStore = {
  connections: CoreConnection[];
  activeCoreId?: string;
  activeView: AppView;
  workspaceScope: WorkspaceScope;
  activeProjectId?: string;
  activePaneId?: string;
  activeConversationId?: string;
  mode: WorkspaceMode;
  paneViews: Record<string, PaneViewState>;
  frontendSettings: FrontendSettings;
  railExpanded: boolean;
  rightPanel: RightPanelTab;
  rightPanelWidth: number;
  rightPanelCollapsed: boolean;
  addConnection: (connection: Omit<CoreConnection, 'id'>) => string;
  updateConnection: (id: string, patch: Partial<Omit<CoreConnection, 'id'>>) => void;
  removeConnection: (id: string) => void;
  setActiveCore: (id: string) => void;
  setActiveView: (view: AppView) => void;
  setWorkspaceScope: (scope: WorkspaceScope) => void;
  setActiveProject: (id?: string) => void;
  setActivePane: (id?: string) => void;
  setActiveConversation: (id?: string) => void;
  setMode: (mode: WorkspaceMode) => void;
  setPaneMode: (paneId: string, mode: AppMode) => void;
  setPaneConversation: (paneId: string, conversationId?: string) => void;
  removePaneView: (paneId: string) => void;
  setRailExpanded: (value: boolean) => void;
  setRightPanel: (tab: RightPanelTab) => void;
  setRightPanelWidth: (width: number) => void;
  setRightPanelCollapsed: (value: boolean) => void;
  updateFrontendSettings: (patch: Partial<FrontendSettings>) => void;
  resetFrontendSettings: () => void;
};

const defaultCore: CoreConnection = {
  id: 'local',
  alias: 'Local core',
  endpoint: 'http://127.0.0.1:10065',
  apiKey: '',
  autoConnect: true,
};

export const DEFAULT_FRONTEND_SETTINGS: FrontendSettings = {
  uiStyle: 'one-dark',
  terminalFontFamily: 'Maple Mono NF CN, Hack Nerd Font Mono, Cascadia Code, Cascadia Mono, Consolas, monospace',
  terminalFontSize: 13,
  terminalLineHeight: 1.2,
  terminalScrollback: 5000,
  terminalRows: 30,
  terminalCols: 100,
  showChatControls: true,
  defaultAgentType: 'claude',
  defaultOpenCodeModel: 'opencode/big-pickle',
};

export const RIGHT_PANEL_MIN = 280;
export const RIGHT_PANEL_MAX = 640;

export const useAppStore = create<AppStore>()(
  persist(
    (set) => ({
      connections: [defaultCore],
      activeCoreId: 'local',
      activeView: 'workspace',
      workspaceScope: 'host',
      mode: 'terminal',
      paneViews: {},
      frontendSettings: DEFAULT_FRONTEND_SETTINGS,
      railExpanded: true,
      rightPanel: 'files',
      rightPanelWidth: 348,
      rightPanelCollapsed: false,
      addConnection: (connection) => {
        const id = crypto.randomUUID();
        set((state) => {
          return {
            connections: [...state.connections, { id, ...connection }],
            activeCoreId: id,
          };
        });
        return id;
      },
      updateConnection: (id, patch) =>
        set((state) => ({
          connections: state.connections.map((core) => (core.id === id ? { ...core, ...patch } : core)),
        })),
      removeConnection: (id) =>
        set((state) => {
          const connections = state.connections.filter((core) => core.id !== id);
          return {
            connections,
            activeCoreId: state.activeCoreId === id ? connections[0]?.id : state.activeCoreId,
            activeProjectId: state.activeCoreId === id ? undefined : state.activeProjectId,
            workspaceScope: state.activeCoreId === id ? 'host' : state.workspaceScope,
          };
        }),
      setActiveCore: (id) =>
        set({ activeCoreId: id, activeProjectId: undefined, activePaneId: undefined, activeConversationId: undefined, workspaceScope: 'host' }),
      setActiveView: (view) => set({ activeView: view }),
      setWorkspaceScope: (scope) => set({ workspaceScope: scope }),
      setActiveProject: (id) =>
        set((state) => {
          const workspaceScope = id ? 'project' : 'host';
          if (state.activeProjectId === id && state.activePaneId === undefined && state.workspaceScope === workspaceScope) return state;
          return { activeProjectId: id, activePaneId: undefined, workspaceScope };
        }),
      setActivePane: (id) =>
        set((state) => {
          const paneView = id ? state.paneViews[id] : undefined;
          const fallbackMode: AppMode = state.mode === 'editor' ? 'terminal' : state.mode;
          const nextConversationId = paneView?.conversationId;
          const nextMode = paneView?.mode ?? fallbackMode;
          if (state.activePaneId === id && state.activeConversationId === nextConversationId && state.mode === nextMode) return state;
          // The active conversation and mode follow the active pane so each pane
          // is an independent unit (terminal or chat) — switching panes never
          // leaks one pane's conversation into another.
          return {
            activePaneId: id,
            activeConversationId: nextConversationId,
            mode: nextMode,
          };
        }),
      setActiveConversation: (id) =>
        set((state) => {
          if (!state.activePaneId) return state.activeConversationId === id ? state : { activeConversationId: id };
          const fallbackMode: AppMode = state.mode === 'editor' ? 'terminal' : state.mode;
          const current = state.paneViews[state.activePaneId];
          if (state.activeConversationId === id && current?.conversationId === id && (current?.mode ?? fallbackMode) === fallbackMode) return state;
          return {
            activeConversationId: id,
            paneViews: {
              ...state.paneViews,
              [state.activePaneId]: {
                mode: state.paneViews[state.activePaneId]?.mode ?? fallbackMode,
                conversationId: id,
              },
            },
          };
        }),
      setMode: (mode) =>
        set((state) => {
          if (mode === 'editor') return state.activeView === 'workspace' && state.mode === mode ? state : { activeView: 'workspace', mode };
          if (!state.activePaneId) return state.activeView === 'workspace' && state.mode === mode ? state : { activeView: 'workspace', mode };
          if (state.activeView === 'workspace' && state.mode === mode && state.paneViews[state.activePaneId]?.mode === mode) return state;
          return {
            activeView: 'workspace',
            mode,
            paneViews: {
              ...state.paneViews,
              [state.activePaneId]: {
                ...state.paneViews[state.activePaneId],
                mode,
              },
            },
          };
        }),
      setPaneMode: (paneId, mode) =>
        set((state) => {
          const nextMode = state.activePaneId === paneId ? mode : state.mode;
          if (state.activeView === 'workspace' && state.mode === nextMode && state.paneViews[paneId]?.mode === mode) return state;
          return {
            activeView: 'workspace',
            mode: nextMode,
            paneViews: {
              ...state.paneViews,
              [paneId]: {
                ...state.paneViews[paneId],
                mode,
              },
            },
          };
        }),
      setPaneConversation: (paneId, conversationId) =>
        set((state) => {
          const nextActiveConversationId = state.activePaneId === paneId ? conversationId : state.activeConversationId;
          const nextMode = state.paneViews[paneId]?.mode ?? state.mode;
          if (
            state.activeConversationId === nextActiveConversationId &&
            state.paneViews[paneId]?.conversationId === conversationId &&
            state.paneViews[paneId]?.mode === nextMode
          ) {
            return state;
          }
          return {
            activeConversationId: nextActiveConversationId,
            paneViews: {
              ...state.paneViews,
              [paneId]: {
                mode: nextMode,
                conversationId,
              },
            },
          };
        }),
      removePaneView: (paneId) =>
        set((state) => {
          const { [paneId]: _removed, ...paneViews } = state.paneViews;
          return { paneViews };
        }),
      setRailExpanded: (value) => set({ railExpanded: value }),
      setRightPanel: (tab) => set({ rightPanel: tab }),
      setRightPanelWidth: (width) =>
        set({ rightPanelWidth: Math.min(RIGHT_PANEL_MAX, Math.max(RIGHT_PANEL_MIN, Math.round(width))) }),
      setRightPanelCollapsed: (value) => set({ rightPanelCollapsed: value }),
      updateFrontendSettings: (patch) =>
        set((state) => ({
          frontendSettings: { ...state.frontendSettings, ...sanitizeFrontendSettings(patch) },
        })),
      resetFrontendSettings: () => set({ frontendSettings: DEFAULT_FRONTEND_SETTINGS }),
    }),
    {
      name: 'evcod-webui',
      merge: (persisted, current) => {
        const state = typeof persisted === 'object' && persisted !== null ? (persisted as Partial<AppStore>) : {};
        return {
          ...current,
          ...state,
          activeView: state.activeView ?? current.activeView,
          workspaceScope: state.workspaceScope ?? current.workspaceScope,
          frontendSettings: { ...current.frontendSettings, ...(state.frontendSettings ?? {}) },
        };
      },
    },
  ),
);

function sanitizeFrontendSettings(patch: Partial<FrontendSettings>): Partial<FrontendSettings> {
  return {
    ...patch,
    ...(patch.uiStyle !== undefined ? { uiStyle: sanitizeUiStyle(patch.uiStyle) } : {}),
    ...(patch.terminalFontSize !== undefined ? { terminalFontSize: clampNumber(patch.terminalFontSize, 10, 24) } : {}),
    ...(patch.terminalLineHeight !== undefined ? { terminalLineHeight: clampNumber(patch.terminalLineHeight, 1, 1.8) } : {}),
    ...(patch.terminalScrollback !== undefined ? { terminalScrollback: clampNumber(patch.terminalScrollback, 500, 50000) } : {}),
    ...(patch.terminalRows !== undefined ? { terminalRows: clampNumber(patch.terminalRows, 10, 80) } : {}),
    ...(patch.terminalCols !== undefined ? { terminalCols: clampNumber(patch.terminalCols, 40, 240) } : {}),
  };
}

function sanitizeUiStyle(value: FrontendUiStyle): FrontendUiStyle {
  return ['one-dark', 'forest', 'graphite', 'paper', 'cyber', 'ember'].includes(value) ? value : 'one-dark';
}

function clampNumber(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value * 100) / 100));
}
