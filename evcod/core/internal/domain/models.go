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

type AgentSession struct {
	ID             string  `json:"id"`
	ConversationID string  `json:"conversationId"`
	PaneID         *string `json:"paneId,omitempty"`
	AgentType      string  `json:"agentType"`
	Status         string  `json:"status"`
	LockOwner      *string `json:"lockOwner,omitempty"`
	LockVersion    int64   `json:"lockVersion"`
	TurnID         *string `json:"turnId,omitempty"`
	CreatedAt      string  `json:"createdAt"`
	UpdatedAt      string  `json:"updatedAt"`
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
