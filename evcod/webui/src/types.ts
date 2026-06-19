export type CoreConnection = {
  id: string;
  alias: string;
  endpoint: string;
  apiKey: string;
  autoConnect?: boolean;
  defaultProjectPath?: string;
  defaultAgentType?: string;
  defaultOpenCodeModel?: string;
  terminalRows?: number;
  terminalCols?: number;
  notes?: string;
};

export type FrontendUiStyle = 'one-dark' | 'forest' | 'graphite' | 'paper' | 'cyber' | 'ember';

export type FrontendSettings = {
  uiStyle: FrontendUiStyle;
  terminalFontFamily: string;
  terminalFontSize: number;
  terminalLineHeight: number;
  terminalScrollback: number;
  terminalRows: number;
  terminalCols: number;
  showChatControls: boolean;
  defaultAgentType: string;
  defaultOpenCodeModel: string;
};

export type CoreRuntimeSettings = {
  name: string;
  version: string;
  protocolVersion: number;
  platform: string;
  bind: string;
  dbPath: string;
  webUIDir?: string;
  defaultShell: string;
  defaultStatePath: string;
  capabilities: Record<string, boolean>;
  environment: Record<string, boolean>;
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
  protocolVersion?: number;
  op?: 'snapshot' | string;
  seq?: number;
  data: string;
  encoding: 'base64';
  byteLength?: number;
  rows?: number;
  cols?: number;
  timestamp?: string;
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

export type AgentTurn = {
  id: string;
  conversationId: string;
  userMessageId?: string;
  source?: string;
  status: string;
  attemptId?: string;
  consumerId?: string;
  providerSessionId?: string;
  requestedAt: string;
  consumedAt?: string;
  acceptedAt?: string;
  invokedAt?: string;
  completedAt?: string;
  failedAt?: string;
  cancelledAt?: string;
  error?: string;
  payload?: Record<string, unknown>;
};

export type TimelineEvent = {
  seq: number;
  epoch: string;
  conversationId: string;
  turnId?: string;
  kind: string;
  payload?: Record<string, unknown>;
  createdAt: string;
};

export type PermissionRequest = {
  id: string;
  conversationId: string;
  turnId?: string;
  toolName?: string;
  action?: string;
  resources?: string[];
  risk?: string;
  choices?: string[];
  defaultChoice?: string;
  status: string;
  response?: string;
  responder?: string;
  expiresAt?: string;
  createdAt: string;
  respondedAt?: string;
  payload?: Record<string, unknown>;
};

export type QueuedMessage = {
  id: string;
  conversationId: string;
  content: string;
  source: string;
  status: string;
  scheduledAt?: string;
  createdAt: string;
  updatedAt: string;
  consumedAt?: string;
  turnId?: string;
  payload?: Record<string, unknown>;
};

export type AgentSession = {
  id: string;
  conversationId: string;
  paneId?: string;
  agentType: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  fastMode?: boolean;
  planMode?: boolean;
  status: string;
  statusReason?: string;
  providerSessionId?: string;
  lockOwner?: 'web' | 'terminal' | string;
  lockVersion: number;
  turnId?: string;
  createdAt: string;
  updatedAt: string;
};

export type AgentModel = {
  id: string;
  label: string;
  description?: string;
  source?: string;
  isDefault?: boolean;
};

export type AgentCatalogEntry = {
  id: string;
  label: string;
  available: boolean;
  command?: string;
  defaultModel?: string;
  models: AgentModel[];
  sources?: string[];
};

export type AgentCatalog = {
  agents: AgentCatalogEntry[];
};

export type AgentHistoryItem = {
  id: string;
  agentType: string;
  path: string;
  title: string;
  updatedAt: string;
  messageCount?: number;
  projectPath?: string;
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
  previewKind?: 'text' | 'image' | 'unsupported';
  language?: string;
  extension?: string;
  reason?: string;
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

export type HostOverview = {
  hostname: string;
  os: string;
  arch: string;
  platform: string;
  goVersion: string;
  cpuCount: number;
  cwd: string;
  homeDir: string;
  tempDir: string;
  defaultShell: string;
  defaultStatePath: string;
  uptimeSeconds?: number;
};

export type HostResourceUsage = {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
};

export type HostDiskPartition = {
  name: string;
  mountPoint: string;
  fileSystem?: string;
  usage: HostResourceUsage;
};

export type HostDiskIO = {
  readBytesPerSecond: number;
  writeBytesPerSecond: number;
  readBytes?: number;
  writeBytes?: number;
};

export type HostNetworkIO = {
  rxBytesPerSecond: number;
  txBytesPerSecond: number;
  rxBytes?: number;
  txBytes?: number;
};

export type HostPerformance = {
  timestamp: string;
  cpuPercent: number;
  loadAverage?: number;
  memory: HostResourceUsage;
  disk: HostResourceUsage;
  disks: HostDiskPartition[];
  diskIo: HostDiskIO;
  networkIo: HostNetworkIO;
};

export type HostMetricSample = {
  timestamp: string;
  cpuPercent: number;
  memoryUsedPercent: number;
  diskUsedPercent: number;
  diskReadBytesPerSecond?: number;
  diskWriteBytesPerSecond?: number;
  networkRxBytesPerSecond?: number;
  networkTxBytesPerSecond?: number;
  sampleCount?: number;
};

export type HostHistoryBucket = {
  label: string;
  maxAgeSeconds: number;
  intervalSeconds: number;
};

export type HostHistory = {
  retentionDays: number;
  buckets: HostHistoryBucket[];
  samples: HostMetricSample[];
};

export type HostIPInterface = {
  name: string;
  hardwareAddr?: string;
  flags: string[];
  addresses: string[];
};

export type HostProcess = {
  pid: number;
  ppid?: number;
  name: string;
  cpuPercent?: number;
  memoryBytes?: number;
  command?: string;
};

export type HostPort = {
  protocol: string;
  localAddress: string;
  localPort: string;
  remoteAddress?: string;
  remotePort?: string;
  state?: string;
  pid?: number;
  processName?: string;
};

export type HostFileEntry = {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modifiedAt?: string;
};

export type HostFileListing = {
  path: string;
  parent?: string;
  entries: HostFileEntry[];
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

export type GitDiffContent = {
  path: string;
  staged: boolean;
  status: string;
  original: string;
  modified: string;
  originalLabel: string;
  modifiedLabel: string;
  language?: string;
  extension?: string;
  binary: boolean;
  unsupported: boolean;
  reason?: string;
  diff: string;
};

export type GitBranch = {
  name: string;
  current: boolean;
};

export type GitCommit = {
  hash: string;
  shortHash: string;
  parents?: string[];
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
