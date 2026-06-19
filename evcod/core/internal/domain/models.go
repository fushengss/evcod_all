package domain

type Project struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Path      string `json:"path"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

type Worktree struct {
	ID             string  `json:"id"`
	ProjectID      string  `json:"projectId"`
	Name           string  `json:"name"`
	Path           string  `json:"path"`
	Branch         *string `json:"branch,omitempty"`
	IsPrimary      bool    `json:"isPrimary"`
	CanBeRemoved   bool    `json:"canBeRemoved"`
	ManagedByEvcod bool    `json:"managedByEvcod"`
	CreatedAt      string  `json:"createdAt"`
	UpdatedAt      string  `json:"updatedAt"`
}

type WorkspaceTab struct {
	ID         string  `json:"id"`
	ProjectID  string  `json:"projectId"`
	WorktreeID *string `json:"worktreeId,omitempty"`
	Kind       string  `json:"kind"`
	Title      string  `json:"title"`
	Path       *string `json:"path,omitempty"`
	Active     bool    `json:"active"`
	Pinned     bool    `json:"pinned"`
	Color      *string `json:"color,omitempty"`
	CreatedAt  string  `json:"createdAt"`
	UpdatedAt  string  `json:"updatedAt"`
}

type TerminalPane struct {
	ID        string  `json:"id"`
	ProjectID *string `json:"projectId,omitempty"`
	Title     string  `json:"title"`
	CWD       string  `json:"cwd"`
	Rows      uint16  `json:"rows"`
	Cols      uint16  `json:"cols"`
	CreatedAt string  `json:"createdAt"`
	Status    string  `json:"status"`
}

type Conversation struct {
	ID        string  `json:"id"`
	ProjectID *string `json:"projectId,omitempty"`
	Title     string  `json:"title"`
	CreatedAt string  `json:"createdAt"`
	UpdatedAt string  `json:"updatedAt"`
}

type ChatMessage struct {
	ID             string         `json:"id"`
	ConversationID string         `json:"conversationId"`
	Role           string         `json:"role"`
	Kind           string         `json:"kind"`
	Content        string         `json:"content"`
	CreatedAt      string         `json:"createdAt"`
	Seq            int64          `json:"seq,omitempty"`
	TurnID         string         `json:"turnId,omitempty"`
	Source         string         `json:"source,omitempty"`
	Status         string         `json:"status,omitempty"`
	Payload        map[string]any `json:"payload,omitempty"`
}

type AgentTurn struct {
	ID                string         `json:"id"`
	ConversationID    string         `json:"conversationId"`
	UserMessageID     string         `json:"userMessageId,omitempty"`
	Source            string         `json:"source,omitempty"`
	Status            string         `json:"status"`
	AttemptID         string         `json:"attemptId,omitempty"`
	ConsumerID        string         `json:"consumerId,omitempty"`
	ProviderSessionID string         `json:"providerSessionId,omitempty"`
	RequestedAt       string         `json:"requestedAt"`
	ConsumedAt        string         `json:"consumedAt,omitempty"`
	AcceptedAt        string         `json:"acceptedAt,omitempty"`
	InvokedAt         string         `json:"invokedAt,omitempty"`
	CompletedAt       string         `json:"completedAt,omitempty"`
	FailedAt          string         `json:"failedAt,omitempty"`
	CancelledAt       string         `json:"cancelledAt,omitempty"`
	Error             string         `json:"error,omitempty"`
	Payload           map[string]any `json:"payload,omitempty"`
}

type TimelineEvent struct {
	Seq            int64          `json:"seq"`
	Epoch          string         `json:"epoch"`
	ConversationID string         `json:"conversationId"`
	TurnID         string         `json:"turnId,omitempty"`
	Kind           string         `json:"kind"`
	Payload        map[string]any `json:"payload,omitempty"`
	CreatedAt      string         `json:"createdAt"`
}

type PermissionRequest struct {
	ID             string         `json:"id"`
	ConversationID string         `json:"conversationId"`
	TurnID         string         `json:"turnId,omitempty"`
	ToolName       string         `json:"toolName,omitempty"`
	Action         string         `json:"action,omitempty"`
	Resources      []string       `json:"resources,omitempty"`
	Risk           string         `json:"risk,omitempty"`
	Choices        []string       `json:"choices,omitempty"`
	DefaultChoice  string         `json:"defaultChoice,omitempty"`
	Status         string         `json:"status"`
	Response       string         `json:"response,omitempty"`
	Responder      string         `json:"responder,omitempty"`
	ExpiresAt      string         `json:"expiresAt,omitempty"`
	CreatedAt      string         `json:"createdAt"`
	RespondedAt    string         `json:"respondedAt,omitempty"`
	Payload        map[string]any `json:"payload,omitempty"`
}

type QueuedMessage struct {
	ID             string         `json:"id"`
	ConversationID string         `json:"conversationId"`
	Content        string         `json:"content"`
	Source         string         `json:"source"`
	Status         string         `json:"status"`
	ScheduledAt    string         `json:"scheduledAt,omitempty"`
	CreatedAt      string         `json:"createdAt"`
	UpdatedAt      string         `json:"updatedAt"`
	ConsumedAt     string         `json:"consumedAt,omitempty"`
	TurnID         string         `json:"turnId,omitempty"`
	Payload        map[string]any `json:"payload,omitempty"`
}

type AuditLogEntry struct {
	ID             string         `json:"id"`
	Action         string         `json:"action"`
	Category       string         `json:"category"`
	Resource       string         `json:"resource,omitempty"`
	ProjectID      string         `json:"projectId,omitempty"`
	WorktreeID     string         `json:"worktreeId,omitempty"`
	ConversationID string         `json:"conversationId,omitempty"`
	PaneID         string         `json:"paneId,omitempty"`
	Actor          string         `json:"actor,omitempty"`
	RemoteAddr     string         `json:"remoteAddr,omitempty"`
	UserAgent      string         `json:"userAgent,omitempty"`
	Outcome        string         `json:"outcome"`
	CreatedAt      string         `json:"createdAt"`
	Metadata       map[string]any `json:"metadata,omitempty"`
}

type DeviceToken struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Token       string   `json:"token,omitempty"`
	TokenHash   string   `json:"tokenHash,omitempty"`
	TokenPrefix string   `json:"tokenPrefix,omitempty"`
	Scopes      []string `json:"scopes"`
	Revoked     bool     `json:"revoked"`
	CreatedAt   string   `json:"createdAt"`
	UpdatedAt   string   `json:"updatedAt"`
	LastSeenAt  string   `json:"lastSeenAt,omitempty"`
}

type TokenAuth struct {
	Valid   bool     `json:"valid"`
	TokenID string   `json:"tokenId,omitempty"`
	Name    string   `json:"name,omitempty"`
	Scopes  []string `json:"scopes,omitempty"`
	Legacy  bool     `json:"legacy,omitempty"`
}

type AgentSession struct {
	ID                string  `json:"id"`
	ConversationID    string  `json:"conversationId"`
	PaneID            *string `json:"paneId,omitempty"`
	AgentType         string  `json:"agentType"`
	Model             string  `json:"model,omitempty"`
	PermissionMode    string  `json:"permissionMode,omitempty"`
	Effort            string  `json:"effort,omitempty"`
	FastMode          bool    `json:"fastMode,omitempty"`
	PlanMode          bool    `json:"planMode,omitempty"`
	Status            string  `json:"status"`
	StatusReason      string  `json:"statusReason,omitempty"`
	ProviderSessionID string  `json:"providerSessionId,omitempty"`
	LockOwner         *string `json:"lockOwner,omitempty"`
	LockVersion       int64   `json:"lockVersion"`
	TurnID            *string `json:"turnId,omitempty"`
	CreatedAt         string  `json:"createdAt"`
	UpdatedAt         string  `json:"updatedAt"`
}

type AgentModel struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	Source      string `json:"source,omitempty"`
	IsDefault   bool   `json:"isDefault,omitempty"`
}

type AgentCatalogEntry struct {
	ID           string       `json:"id"`
	Label        string       `json:"label"`
	Available    bool         `json:"available"`
	Command      string       `json:"command,omitempty"`
	DefaultModel string       `json:"defaultModel,omitempty"`
	Models       []AgentModel `json:"models"`
	Sources      []string     `json:"sources,omitempty"`
}

type AgentHistoryItem struct {
	ID           string `json:"id"`
	AgentType    string `json:"agentType"`
	Path         string `json:"path"`
	Title        string `json:"title"`
	UpdatedAt    string `json:"updatedAt"`
	MessageCount int    `json:"messageCount,omitempty"`
	ProjectPath  string `json:"projectPath,omitempty"`
}

type FileEntry struct {
	Name       string  `json:"name"`
	Path       string  `json:"path"`
	IsDir      bool    `json:"isDir"`
	Size       int64   `json:"size"`
	ModifiedAt *string `json:"modifiedAt,omitempty"`
	GitStatus  *string `json:"gitStatus,omitempty"`
}

type DirectoryEntry struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	IsDir bool   `json:"isDir"`
}

type DirectoryListing struct {
	Path    string           `json:"path"`
	Parent  *string          `json:"parent,omitempty"`
	Entries []DirectoryEntry `json:"entries"`
}

type HostOverview struct {
	Hostname         string `json:"hostname"`
	OS               string `json:"os"`
	Arch             string `json:"arch"`
	Platform         string `json:"platform"`
	GoVersion        string `json:"goVersion"`
	CPUCount         int    `json:"cpuCount"`
	CWD              string `json:"cwd"`
	HomeDir          string `json:"homeDir"`
	TempDir          string `json:"tempDir"`
	DefaultShell     string `json:"defaultShell"`
	DefaultStatePath string `json:"defaultStatePath"`
	UptimeSeconds    int64  `json:"uptimeSeconds,omitempty"`
}

type HostResourceUsage struct {
	TotalBytes  int64   `json:"totalBytes"`
	UsedBytes   int64   `json:"usedBytes"`
	FreeBytes   int64   `json:"freeBytes"`
	UsedPercent float64 `json:"usedPercent"`
}

type HostDiskPartition struct {
	Name       string            `json:"name"`
	MountPoint string            `json:"mountPoint"`
	FileSystem string            `json:"fileSystem,omitempty"`
	Usage      HostResourceUsage `json:"usage"`
}

type HostDiskIO struct {
	ReadBytesPerSecond  int64 `json:"readBytesPerSecond"`
	WriteBytesPerSecond int64 `json:"writeBytesPerSecond"`
	ReadBytes           int64 `json:"readBytes,omitempty"`
	WriteBytes          int64 `json:"writeBytes,omitempty"`
}

type HostNetworkIO struct {
	RxBytesPerSecond int64 `json:"rxBytesPerSecond"`
	TxBytesPerSecond int64 `json:"txBytesPerSecond"`
	RxBytes          int64 `json:"rxBytes,omitempty"`
	TxBytes          int64 `json:"txBytes,omitempty"`
}

type HostPerformance struct {
	Timestamp   string              `json:"timestamp"`
	CPUPercent  float64             `json:"cpuPercent"`
	LoadAverage *float64            `json:"loadAverage,omitempty"`
	Memory      HostResourceUsage   `json:"memory"`
	Disk        HostResourceUsage   `json:"disk"`
	Disks       []HostDiskPartition `json:"disks"`
	DiskIO      HostDiskIO          `json:"diskIo"`
	NetworkIO   HostNetworkIO       `json:"networkIo"`
}

type HostMetricSample struct {
	Timestamp               string  `json:"timestamp"`
	CPUPercent              float64 `json:"cpuPercent"`
	MemoryUsedPercent       float64 `json:"memoryUsedPercent"`
	DiskUsedPercent         float64 `json:"diskUsedPercent"`
	DiskReadBytesPerSecond  int64   `json:"diskReadBytesPerSecond,omitempty"`
	DiskWriteBytesPerSecond int64   `json:"diskWriteBytesPerSecond,omitempty"`
	NetworkRxBytesPerSecond int64   `json:"networkRxBytesPerSecond,omitempty"`
	NetworkTxBytesPerSecond int64   `json:"networkTxBytesPerSecond,omitempty"`
	SampleCount             int     `json:"sampleCount,omitempty"`
}

type HostHistoryBucket struct {
	Label           string `json:"label"`
	MaxAgeSeconds   int64  `json:"maxAgeSeconds"`
	IntervalSeconds int64  `json:"intervalSeconds"`
}

type HostHistory struct {
	RetentionDays int                 `json:"retentionDays"`
	Buckets       []HostHistoryBucket `json:"buckets"`
	Samples       []HostMetricSample  `json:"samples"`
}

type HostIPInterface struct {
	Name         string   `json:"name"`
	HardwareAddr string   `json:"hardwareAddr,omitempty"`
	Flags        []string `json:"flags"`
	Addresses    []string `json:"addresses"`
}

type HostProcess struct {
	PID         int     `json:"pid"`
	PPID        int     `json:"ppid,omitempty"`
	Name        string  `json:"name"`
	CPUPercent  float64 `json:"cpuPercent,omitempty"`
	MemoryBytes int64   `json:"memoryBytes,omitempty"`
	Command     string  `json:"command,omitempty"`
}

type HostPort struct {
	Protocol      string `json:"protocol"`
	LocalAddress  string `json:"localAddress"`
	LocalPort     string `json:"localPort"`
	RemoteAddress string `json:"remoteAddress,omitempty"`
	RemotePort    string `json:"remotePort,omitempty"`
	State         string `json:"state,omitempty"`
	PID           int    `json:"pid,omitempty"`
	ProcessName   string `json:"processName,omitempty"`
}

type HostFileEntry struct {
	Name       string  `json:"name"`
	Path       string  `json:"path"`
	IsDir      bool    `json:"isDir"`
	Size       int64   `json:"size"`
	ModifiedAt *string `json:"modifiedAt,omitempty"`
}

type HostFileListing struct {
	Path    string          `json:"path"`
	Parent  *string         `json:"parent,omitempty"`
	Entries []HostFileEntry `json:"entries"`
}

type GitFileStatus struct {
	Path     string `json:"path"`
	Index    string `json:"index"`
	Worktree string `json:"worktree"`
	Status   string `json:"status"`
	Staged   bool   `json:"staged"`
}

type GitStatus struct {
	Branch string          `json:"branch,omitempty"`
	Ahead  int             `json:"ahead"`
	Behind int             `json:"behind"`
	Files  []GitFileStatus `json:"files"`
}

type GitBranch struct {
	Name    string `json:"name"`
	Current bool   `json:"current"`
}

type GitCommit struct {
	Hash         string   `json:"hash"`
	ShortHash    string   `json:"shortHash"`
	Parents      []string `json:"parents"`
	Author       string   `json:"author"`
	Email        string   `json:"email"`
	Date         string   `json:"date"`
	RelativeDate string   `json:"relativeDate"`
	Subject      string   `json:"subject"`
}

type GitStashEntry struct {
	Index     int    `json:"index"`
	Reference string `json:"reference"`
	Message   string `json:"message"`
}

type Event struct {
	Type    string         `json:"type"`
	Event   string         `json:"event"`
	Payload map[string]any `json:"payload"`
}
