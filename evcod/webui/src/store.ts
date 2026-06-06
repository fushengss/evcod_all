import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { CoreConnection } from './types';

export type AppMode = 'terminal' | 'conversation';
type RightPanelTab = 'files' | 'git' | 'events';

export type PaneViewState = {
  mode: AppMode;
  conversationId?: string;
};

type AppStore = {
  connections: CoreConnection[];
  activeCoreId?: string;
  activeProjectId?: string;
  activePaneId?: string;
  activeConversationId?: string;
  mode: AppMode;
  paneViews: Record<string, PaneViewState>;
  railExpanded: boolean;
  rightPanel: RightPanelTab;
  rightPanelWidth: number;
  rightPanelCollapsed: boolean;
  addConnection: (connection: Omit<CoreConnection, 'id'>) => void;
  updateConnection: (id: string, patch: Partial<Omit<CoreConnection, 'id'>>) => void;
  removeConnection: (id: string) => void;
  setActiveCore: (id: string) => void;
  setActiveProject: (id?: string) => void;
  setActivePane: (id?: string) => void;
  setActiveConversation: (id?: string) => void;
  setMode: (mode: AppMode) => void;
  setPaneMode: (paneId: string, mode: AppMode) => void;
  setPaneConversation: (paneId: string, conversationId?: string) => void;
  removePaneView: (paneId: string) => void;
  setRailExpanded: (value: boolean) => void;
  setRightPanel: (tab: RightPanelTab) => void;
  setRightPanelWidth: (width: number) => void;
  setRightPanelCollapsed: (value: boolean) => void;
};

const defaultCore: CoreConnection = {
  id: 'local',
  alias: 'Local core',
  endpoint: 'http://127.0.0.1:10065',
  apiKey: '',
};

export const RIGHT_PANEL_MIN = 280;
export const RIGHT_PANEL_MAX = 640;

export const useAppStore = create<AppStore>()(
  persist(
    (set) => ({
      connections: [defaultCore],
      activeCoreId: 'local',
      mode: 'terminal',
      paneViews: {},
      railExpanded: true,
      rightPanel: 'files',
      rightPanelWidth: 348,
      rightPanelCollapsed: false,
      addConnection: (connection) =>
        set((state) => {
          const id = crypto.randomUUID();
          return {
            connections: [...state.connections, { id, ...connection }],
            activeCoreId: id,
          };
        }),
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
          };
        }),
      setActiveCore: (id) => set({ activeCoreId: id, activePaneId: undefined, activeConversationId: undefined }),
      setActiveProject: (id) => set({ activeProjectId: id, activePaneId: undefined }),
      setActivePane: (id) =>
        set((state) => {
          const paneView = id ? state.paneViews[id] : undefined;
          // The active conversation and mode follow the active pane so each pane
          // is an independent unit (terminal or chat) — switching panes never
          // leaks one pane's conversation into another.
          return {
            activePaneId: id,
            activeConversationId: paneView?.conversationId,
            mode: paneView?.mode ?? state.mode,
          };
        }),
      setActiveConversation: (id) =>
        set((state) => {
          if (!state.activePaneId) return { activeConversationId: id };
          return {
            activeConversationId: id,
            paneViews: {
              ...state.paneViews,
              [state.activePaneId]: {
                mode: state.paneViews[state.activePaneId]?.mode ?? state.mode,
                conversationId: id,
              },
            },
          };
        }),
      setMode: (mode) =>
        set((state) => {
          if (!state.activePaneId) return { mode };
          return {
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
        set((state) => ({
          mode: state.activePaneId === paneId ? mode : state.mode,
          paneViews: {
            ...state.paneViews,
            [paneId]: {
              ...state.paneViews[paneId],
              mode,
            },
          },
        })),
      setPaneConversation: (paneId, conversationId) =>
        set((state) => ({
          activeConversationId: state.activePaneId === paneId ? conversationId : state.activeConversationId,
          paneViews: {
            ...state.paneViews,
            [paneId]: {
              mode: state.paneViews[paneId]?.mode ?? state.mode,
              conversationId,
            },
          },
        })),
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
    }),
    { name: 'evcod-webui' },
  ),
);
