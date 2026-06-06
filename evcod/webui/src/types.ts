export type CoreConnection = {
  id: string;
  alias: string;
  endpoint: string;
  apiKey: string;
};

export type Project = {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  updatedAt: string;
};

export type TerminalPane = {
  id: string;
  projectId?: string;
  title: string;
  cwd: string;
  rows: number;
  cols: number;
  createdAt: string;
  status: string;
};

export type TerminalSnapshot = {
  paneId: string;
  data: string;
  encoding: 'base64';
};

export type Conversation = {
  id: string;
  projectId?: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};

export type ChatMessage = {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system';
  kind: string;
  content: string;
  createdAt: string;
  seq?: number;
  turnId?: string;
  source?: 'web' | 'terminal' | 'agent' | string;
  status?: 'streaming' | 'completed' | 'failed' | string;
  payload?: Record<string, unknown>;
};

export type AgentSession = {
  id: string;
  conversationId: string;
  paneId?: string;
  agentType: string;
  status: string;
  lockOwner?: 'web' | 'terminal' | string;
  lockVersion: number;
  turnId?: string;
  createdAt: string;
  updatedAt: string;
};

export type FileEntry = {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modifiedAt?: string;
  gitStatus?: string;
};

export type FileReadResult = {
  path: string;
  content: string;
  encoding?: 'utf8' | 'base64' | 'none';
  size?: number;
  binary?: boolean;
  image?: boolean;
  mime?: string;
  tooLarge?: boolean;
};

export type FileSearchHit = {
  path: string;
  line: number;
  preview: string;
};

export type DirectoryEntry = {
  name: string;
  path: string;
  isDir: boolean;
};

export type DirectoryListing = {
  path: string;
  parent?: string;
  entries: DirectoryEntry[];
};

export type Worktree = {
  id: string;
  projectId: string;
  name: string;
  path: string;
  branch?: string;
  isPrimary: boolean;
  canBeRemoved: boolean;
  managedByEvcod: boolean;
  createdAt: string;
  updatedAt: string;
};

export type WorkspaceTab = {
  id: string;
  projectId: string;
  worktreeId?: string;
  kind: 'terminal' | 'vcs' | 'editor' | 'diffViewer' | string;
  title: string;
  path?: string;
  active: boolean;
  pinned: boolean;
  color?: string;
  createdAt: string;
  updatedAt: string;
};

export type GitFileStatus = {
  path: string;
  index: string;
  worktree: string;
  status: string;
  staged: boolean;
};

export type GitStatus = {
  branch?: string;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
};

export type GitBranch = {
  name: string;
  current: boolean;
};

export type GitCommit = {
  hash: string;
  shortHash: string;
  author: string;
  email: string;
  date: string;
  relativeDate: string;
  subject: string;
};

export type GitStashEntry = {
  index: number;
  reference: string;
  message: string;
};

export type RpcEvent = {
  type: 'event';
  event: string;
  payload: Record<string, unknown>;
  /** Monotonic client-side sequence stamped on arrival; stable under buffer trimming. */
  seq?: number;
};
