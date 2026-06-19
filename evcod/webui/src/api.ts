import type {
  AgentCatalog,
  AgentHistoryItem,
  AgentSession,
  AgentTurn,
  ChatMessage,
  CoreConnection,
  CoreRuntimeSettings,
  Conversation,
  DirectoryListing,
  FileEntry,
  FileReadResult,
  FileSearchHit,
  GitBranch,
  GitCommit,
  GitDiffContent,
  GitStashEntry,
  GitStatus,
  Project,
  HostFileListing,
  HostHistory,
  HostIPInterface,
  HostOverview,
  HostPerformance,
  HostPort,
  HostProcess,
  PermissionRequest,
  QueuedMessage,
  TerminalPane,
  TerminalSnapshot,
  TimelineEvent,
  Worktree,
  WorkspaceTab,
} from './types';

export class CoreApi {
  constructor(private readonly core: CoreConnection) {}

  private url(path: string): string {
    return `${this.core.endpoint.replace(/\/$/, '')}${path}`;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(this.url(path), {
      ...init,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.core.apiKey}`,
        ...(init.headers ?? {}),
      },
    });

    if (!response.ok) {
      const body = await response.json().catch(() => ({ message: response.statusText }));
      throw new Error(body.message ?? response.statusText);
    }

    if (response.status === 204) {
      return undefined as T;
    }
    return response.json() as Promise<T>;
  }

  system() {
    return this.request<Record<string, unknown>>('/api/system');
  }

  runtimeSettings() {
    return this.request<CoreRuntimeSettings>('/api/settings/runtime');
  }

  hostOverview() {
    return this.request<HostOverview>('/api/host/overview');
  }

  hostPerformance() {
    return this.request<HostPerformance>('/api/host/performance');
  }

  hostHistory(limit = 360) {
    const params = new URLSearchParams();
    if (limit > 0) params.set('limit', String(limit));
    const query = params.toString();
    return this.request<HostHistory>(`/api/host/history${query ? `?${query}` : ''}`);
  }

  hostInterfaces() {
    return this.request<HostIPInterface[]>('/api/host/interfaces');
  }

  hostProcesses() {
    return this.request<HostProcess[]>('/api/host/processes');
  }

  hostPorts() {
    return this.request<HostPort[]>('/api/host/ports');
  }

  hostFiles(path = '') {
    const params = new URLSearchParams();
    if (path) params.set('path', path);
    const query = params.toString();
    return this.request<HostFileListing>(`/api/host/files/list${query ? `?${query}` : ''}`);
  }

  listProjects() {
    return this.request<Project[]>('/api/projects');
  }

  addProject(name: string, path: string) {
    return this.request<Project>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name, path }),
    });
  }

  deleteProject(id: string) {
    return this.request<void>(`/api/projects/${id}`, { method: 'DELETE' });
  }

  listWorktrees(projectId: string) {
    return this.request<Worktree[]>(`/api/worktrees?${new URLSearchParams({ projectId })}`);
  }

  refreshWorktrees(projectId: string) {
    return this.request<Worktree[]>('/api/worktrees/refresh', {
      method: 'POST',
      body: JSON.stringify({ projectId }),
    });
  }

  createWorktree(input: {
    projectId: string;
    name: string;
    path: string;
    branch: string;
    createBranch?: boolean;
    baseBranch?: string;
  }) {
    return this.request<Worktree>('/api/worktrees', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  removeWorktree(id: string) {
    return this.request<void>(`/api/worktrees/${id}`, { method: 'DELETE' });
  }

  listWorkspaceTabs(projectId: string, worktreeId?: string) {
    const params = new URLSearchParams({ projectId });
    if (worktreeId) params.set('worktreeId', worktreeId);
    return this.request<WorkspaceTab[]>(`/api/workspace/tabs?${params}`);
  }

  createWorkspaceTab(projectId: string, kind: string, title: string, path?: string, worktreeId?: string) {
    return this.request<WorkspaceTab>('/api/workspace/tabs', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, kind, title, path }),
    });
  }

  updateWorkspaceTab(id: string, patch: Partial<Pick<WorkspaceTab, 'title' | 'active' | 'pinned' | 'color'>>) {
    return this.request<{ ok: true }>(`/api/workspace/tabs/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  deleteWorkspaceTab(id: string) {
    return this.request<void>(`/api/workspace/tabs/${id}`, { method: 'DELETE' });
  }

  listFiles(projectId: string, path = '', worktreeId?: string) {
    const params = new URLSearchParams({ projectId, path });
    if (worktreeId) params.set('worktreeId', worktreeId);
    return this.request<FileEntry[]>(`/api/files/list?${params}`);
  }

  browseDirectories(path?: string) {
    const params = new URLSearchParams();
    if (path) params.set('path', path);
    return this.request<DirectoryListing>(`/api/files/browse-directories?${params}`);
  }

  readFile(projectId: string, path: string, worktreeId?: string) {
    const params = new URLSearchParams({ projectId, path });
    if (worktreeId) params.set('worktreeId', worktreeId);
    return this.request<FileReadResult>(`/api/files/read?${params}`);
  }

  searchFiles(projectId: string, q: string, worktreeId?: string, path?: string) {
    const params = new URLSearchParams({ projectId, q });
    if (worktreeId) params.set('worktreeId', worktreeId);
    if (path) params.set('path', path);
    return this.request<{ hits: FileSearchHit[] }>(`/api/files/search?${params}`);
  }

  writeFile(projectId: string, path: string, content: string, worktreeId?: string) {
    return this.request<{ ok: true }>('/api/files/write', {
      method: 'PUT',
      body: JSON.stringify({ projectId, worktreeId, path, content }),
    });
  }

  createFile(projectId: string, path: string, content = '', worktreeId?: string) {
    return this.request<{ ok: true }>('/api/files/create', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, path, content }),
    });
  }

  createDirectory(projectId: string, path: string, worktreeId?: string) {
    return this.request<{ ok: true }>('/api/files/mkdir', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, path }),
    });
  }

  renameFile(projectId: string, from: string, to: string, worktreeId?: string) {
    return this.request<{ ok: true }>('/api/files/rename', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, from, to }),
    });
  }

  deleteFile(projectId: string, path: string, worktreeId?: string) {
    const params = new URLSearchParams({ projectId, path });
    if (worktreeId) params.set('worktreeId', worktreeId);
    return this.request<{ ok: true }>(`/api/files/delete?${params}`, { method: 'DELETE' });
  }

  gitStatus(projectId: string, worktreeId?: string) {
    const params = new URLSearchParams({ projectId });
    if (worktreeId) params.set('worktreeId', worktreeId);
    return this.request<GitStatus>(`/api/git/status?${params}`);
  }

  gitDiff(projectId: string, path?: string, staged = false, worktreeId?: string) {
    const params = new URLSearchParams({ projectId, staged: String(staged) });
    if (path) params.set('path', path);
    if (worktreeId) params.set('worktreeId', worktreeId);
    return this.request<{ path?: string; staged: boolean; diff: string }>(`/api/git/diff?${params}`);
  }

  gitDiffContent(projectId: string, path: string, staged = false, worktreeId?: string) {
    const params = new URLSearchParams({ projectId, path, staged: String(staged) });
    if (worktreeId) params.set('worktreeId', worktreeId);
    return this.request<GitDiffContent>(`/api/git/diff-content?${params}`);
  }

  gitBranches(projectId: string, worktreeId?: string) {
    const params = new URLSearchParams({ projectId });
    if (worktreeId) params.set('worktreeId', worktreeId);
    return this.request<GitBranch[]>(`/api/git/branches?${params}`);
  }

  gitLog(projectId: string, worktreeId?: string, limit = 60) {
    const params = new URLSearchParams({ projectId, limit: String(limit) });
    if (worktreeId) params.set('worktreeId', worktreeId);
    return this.request<GitCommit[]>(`/api/git/log?${params}`);
  }

  gitCheckout(projectId: string, branch: string, create = false, worktreeId?: string) {
    return this.request<{ ok: true; output: string }>('/api/git/checkout', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, branch, create }),
    });
  }

  gitCreateBranch(projectId: string, name: string, baseBranch?: string, worktreeId?: string) {
    return this.request<{ ok: true }>('/api/git/branch', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, name, baseBranch, checkout: true }),
    });
  }

  gitStage(projectId: string, paths: string[], worktreeId?: string) {
    return this.request<{ ok: true }>('/api/git/stage', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, paths }),
    });
  }

  gitUnstage(projectId: string, paths: string[], worktreeId?: string) {
    return this.request<{ ok: true }>('/api/git/unstage', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, paths }),
    });
  }

  gitDiscard(projectId: string, paths: string[], worktreeId?: string) {
    return this.request<{ ok: true }>('/api/git/discard', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, paths }),
    });
  }

  gitCommit(projectId: string, message: string, stageAll = false, worktreeId?: string) {
    return this.request<{ ok: true; output: string }>('/api/git/commit', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, message, stageAll }),
    });
  }

  gitPull(projectId: string, worktreeId?: string) {
    return this.request<{ ok: true; output: string }>('/api/git/pull', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId }),
    });
  }

  gitPush(projectId: string, worktreeId?: string) {
    return this.request<{ ok: true; output: string }>('/api/git/push', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId }),
    });
  }

  gitStashList(projectId: string, worktreeId?: string) {
    const params = new URLSearchParams({ projectId });
    if (worktreeId) params.set('worktreeId', worktreeId);
    return this.request<GitStashEntry[]>(`/api/git/stash?${params}`);
  }

  gitStashPush(projectId: string, message?: string, worktreeId?: string) {
    return this.request<{ ok: true; output: string }>('/api/git/stash', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, message, includeUntracked: true }),
    });
  }

  gitStashApply(projectId: string, reference?: string, drop = true, worktreeId?: string) {
    return this.request<{ ok: true; output: string }>('/api/git/stash/apply', {
      method: 'POST',
      body: JSON.stringify({ projectId, worktreeId, reference, drop }),
    });
  }

  listPanes() {
    return this.request<TerminalPane[]>('/api/terminal/panes');
  }

  createPane(projectId?: string, rows?: number, cols?: number) {
    return this.request<TerminalPane>('/api/terminal/panes', {
      method: 'POST',
      body: JSON.stringify({ projectId, rows, cols }),
    });
  }

  snapshotPane(paneId: string) {
    return this.request<TerminalSnapshot>(`/api/terminal/panes/${paneId}/snapshot`);
  }

  inputPane(paneId: string, data: string) {
    return this.request<{ ok: true }>(`/api/terminal/panes/${paneId}/input`, {
      method: 'POST',
      body: JSON.stringify({ data, encoding: 'utf8' }),
    });
  }

  resizePane(paneId: string, rows: number, cols: number) {
    return this.request<{ ok: true }>(`/api/terminal/panes/${paneId}/resize`, {
      method: 'POST',
      body: JSON.stringify({ rows, cols }),
    });
  }

  closePane(paneId: string) {
    return this.request<void>(`/api/terminal/panes/${paneId}`, { method: 'DELETE' });
  }

  listConversations() {
    return this.request<Conversation[]>('/api/conversations');
  }

  createConversation(projectId?: string, title = 'New conversation') {
    return this.request<Conversation>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({ projectId, title }),
    });
  }

  listMessages(conversationId: string) {
    return this.request<ChatMessage[]>(`/api/conversations/${conversationId}/messages`);
  }

  listTurns(conversationId: string) {
    return this.request<AgentTurn[]>(`/api/conversations/${conversationId}/turns`);
  }

  retryTurn(conversationId: string, turnId: string, source = 'web') {
    return this.request<{ messages: ChatMessage[]; queuedMessage: QueuedMessage; sourceTurn: AgentTurn }>(`/api/conversations/${conversationId}/turns/${turnId}/retry`, {
      method: 'POST',
      body: JSON.stringify({ source }),
    });
  }

  rejectTurn(conversationId: string, turnId: string, input: { consumerId?: string; reason?: string } = {}) {
    return this.request<AgentTurn>(`/api/conversations/${conversationId}/turns/${turnId}/reject`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  listTimeline(conversationId: string, options: { afterSeq?: number; limit?: number } = {}) {
    const params = new URLSearchParams();
    if (options.afterSeq) params.set('afterSeq', String(options.afterSeq));
    if (options.limit) params.set('limit', String(options.limit));
    const query = params.toString();
    return this.request<TimelineEvent[]>(`/api/conversations/${conversationId}/timeline${query ? `?${query}` : ''}`);
  }

  sendMessage(conversationId: string, content: string, options: { source?: string; payload?: Record<string, unknown> } = {}) {
    return this.request<{ messages: ChatMessage[] }>(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content, source: options.source, payload: options.payload }),
    });
  }

  createAgentMessage(conversationId: string, message: Partial<Pick<ChatMessage, 'id' | 'role' | 'kind' | 'content' | 'turnId' | 'source' | 'status' | 'payload'>>) {
    return this.request<ChatMessage>(`/api/conversations/${conversationId}/agent/messages`, {
      method: 'POST',
      body: JSON.stringify(message),
    });
  }

  listPermissions(conversationId: string) {
    return this.request<PermissionRequest[]>(`/api/conversations/${conversationId}/permissions`);
  }

  createPermission(conversationId: string, input: Partial<PermissionRequest>) {
    return this.request<PermissionRequest>(`/api/conversations/${conversationId}/permissions`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  respondPermission(conversationId: string, permissionId: string, response: string, responder = 'web') {
    return this.request<PermissionRequest>(`/api/conversations/${conversationId}/permissions/${permissionId}/respond`, {
      method: 'POST',
      body: JSON.stringify({ response, responder }),
    });
  }

  listQueue(conversationId: string) {
    return this.request<QueuedMessage[]>(`/api/conversations/${conversationId}/queue`);
  }

  enqueueMessage(conversationId: string, input: { content: string; source?: string; scheduledAt?: string; payload?: Record<string, unknown> }) {
    return this.request<QueuedMessage>(`/api/conversations/${conversationId}/queue`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  updateQueuedMessage(conversationId: string, queuedMessageId: string, input: { content?: string; scheduledAt?: string; payload?: Record<string, unknown> }) {
    return this.request<QueuedMessage>(`/api/conversations/${conversationId}/queue/${queuedMessageId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  }

  sendQueuedMessage(conversationId: string, queuedMessageId: string) {
    return this.request<{ messages: ChatMessage[]; queuedMessage: QueuedMessage }>(`/api/conversations/${conversationId}/queue/${queuedMessageId}/send`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  cancelQueuedMessage(conversationId: string, queuedMessageId: string) {
    return this.request<QueuedMessage>(`/api/conversations/${conversationId}/queue/${queuedMessageId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  listAgentSessions(conversationId?: string) {
    const params = new URLSearchParams();
    if (conversationId) params.set('conversationId', conversationId);
    const query = params.toString();
    return this.request<AgentSession[]>(`/api/agent/sessions${query ? `?${query}` : ''}`);
  }

  agentCatalog() {
    return this.request<AgentCatalog>('/api/agent/catalog');
  }

  agentHistory(projectId?: string) {
    const params = new URLSearchParams();
    if (projectId) params.set('projectId', projectId);
    const query = params.toString();
    return this.request<{ items: AgentHistoryItem[] }>(`/api/agent/history${query ? `?${query}` : ''}`);
  }

  importAgentHistory(input: { projectId?: string; path: string; agentType: string }) {
    return this.request<{ conversation: Conversation; messages: ChatMessage[]; history: AgentHistoryItem }>('/api/agent/history/import', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  bindAgentSession(input: { conversationId: string; paneId?: string; agentType: string }) {
    return this.request<AgentSession>('/api/agent/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  launchAgent(input: { conversationId: string; paneId: string; agentType: string; model?: string; permissionMode?: string; effort?: string; fastMode?: boolean; planMode?: boolean }) {
    return this.request<{ session: AgentSession; command: string }>('/api/agent/launch', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  updateAgentSession(
    id: string,
    patch: Partial<Pick<AgentSession, 'paneId' | 'agentType' | 'status' | 'statusReason' | 'providerSessionId' | 'model' | 'permissionMode' | 'effort' | 'fastMode' | 'planMode'>> & {
      configSource?: 'web' | 'terminal' | 'launch';
    },
  ) {
    return this.request<AgentSession>(`/api/agent/sessions/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  cancelAgentSession(id: string, owner = 'web') {
    return this.request<AgentSession>(`/api/agent/sessions/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ owner }),
    });
  }

  wsUrl(options: { terminalFrames?: 'binary'; tokenQuery?: boolean } = {}) {
    const endpoint = this.core.endpoint.replace(/^http/, 'ws').replace(/\/$/, '');
    const params = new URLSearchParams();
    if (options.tokenQuery) params.set('token', this.core.apiKey);
    if (options.terminalFrames) params.set('terminalFrames', options.terminalFrames);
    const query = params.toString();
    return `${endpoint}/ws/rpc${query ? `?${query}` : ''}`;
  }

  wsProtocols() {
    return [`paseo.bearer.${this.core.apiKey}`];
  }
}
