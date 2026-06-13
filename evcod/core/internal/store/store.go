package store

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"evcod/core/internal/domain"
)

type Store struct {
	mu   sync.RWMutex
	path string
	data state
}

type state struct {
	APIKeys        []string                   `json:"apiKeys"`
	Projects       []domain.Project           `json:"projects"`
	Worktrees      []domain.Worktree          `json:"worktrees"`
	WorkspaceTabs  []domain.WorkspaceTab      `json:"workspaceTabs"`
	Conversations  []domain.Conversation      `json:"conversations"`
	Messages       []domain.ChatMessage       `json:"messages"`
	MessageSeq     int64                      `json:"messageSeq,omitempty"`
	AgentSessions  []domain.AgentSession      `json:"agentSessions,omitempty"`
	AgentTurns     []domain.AgentTurn         `json:"agentTurns,omitempty"`
	TimelineEvents []domain.TimelineEvent     `json:"timelineEvents,omitempty"`
	TimelineSeq    int64                      `json:"timelineSeq,omitempty"`
	TimelineEpoch  string                     `json:"timelineEpoch,omitempty"`
	Permissions    []domain.PermissionRequest `json:"permissions,omitempty"`
	QueuedMessages []domain.QueuedMessage     `json:"queuedMessages,omitempty"`
	AuditLogs      []domain.AuditLogEntry     `json:"auditLogs,omitempty"`
	DeviceTokens   []domain.DeviceToken       `json:"deviceTokens,omitempty"`
	TerminalPanes  []domain.TerminalPane      `json:"terminalPanes"`
	HostMetrics    []domain.HostMetricSample  `json:"hostMetrics,omitempty"`
	Meta           map[string]map[string]any  `json:"meta,omitempty"`
}

func Open(path string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil && filepath.Dir(path) != "." {
		return nil, err
	}
	s := &Store{path: path, data: state{Meta: map[string]map[string]any{}}}
	if bytes, err := os.ReadFile(path); err == nil && len(bytes) > 0 {
		if err := json.Unmarshal(bytes, &s.data); err != nil {
			return nil, err
		}
	}
	if s.data.Meta == nil {
		s.data.Meta = map[string]map[string]any{}
	}
	if s.data.TimelineEpoch == "" {
		s.data.TimelineEpoch = ID()
	}
	return s, nil
}

func (s *Store) EnsureAPIKey() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.data.APIKeys) > 0 {
		return s.data.APIKeys[0], nil
	}
	key, err := newKey()
	if err != nil {
		return "", err
	}
	s.data.APIKeys = []string{key}
	return key, s.saveLocked()
}

func (s *Store) RotateAPIKey() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key, err := newKey()
	if err != nil {
		return "", err
	}
	s.data.APIKeys = []string{key}
	return key, s.saveLocked()
}

func (s *Store) CheckAPIKey(key string) bool {
	return s.AuthenticateToken(key).Valid
}

func (s *Store) AuthenticateToken(key string) domain.TokenAuth {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.data.APIKeys {
		if item == key && item != "" {
			return domain.TokenAuth{Valid: true, TokenID: "legacy-api-key", Name: "Legacy API key", Scopes: []string{"admin"}, Legacy: true}
		}
	}
	hash := tokenHash(key)
	for _, item := range s.data.DeviceTokens {
		if !item.Revoked && item.TokenHash == hash && item.TokenHash != "" {
			return domain.TokenAuth{Valid: true, TokenID: item.ID, Name: item.Name, Scopes: clone(item.Scopes)}
		}
	}
	return domain.TokenAuth{}
}

func (s *Store) DeviceTokens() []domain.DeviceToken {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := clone(s.data.DeviceTokens)
	for i := range out {
		out[i].Token = ""
		out[i].TokenHash = ""
	}
	return out
}

func (s *Store) CreateDeviceToken(name string, scopes []string) (domain.DeviceToken, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	token, err := newDeviceToken()
	if err != nil {
		return domain.DeviceToken{}, err
	}
	now := Now()
	item := domain.DeviceToken{
		ID:          ID(),
		Name:        name,
		Token:       token,
		TokenHash:   tokenHash(token),
		TokenPrefix: tokenPrefix(token),
		Scopes:      scopes,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	s.data.DeviceTokens = append(s.data.DeviceTokens, item)
	if err := s.saveLocked(); err != nil {
		return domain.DeviceToken{}, err
	}
	item.TokenHash = ""
	return item, nil
}

func (s *Store) RevokeDeviceToken(id string) (domain.DeviceToken, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.DeviceTokens {
		if s.data.DeviceTokens[i].ID == id {
			s.data.DeviceTokens[i].Revoked = true
			s.data.DeviceTokens[i].UpdatedAt = Now()
			item := s.data.DeviceTokens[i]
			item.Token = ""
			item.TokenHash = ""
			return item, s.saveLocked()
		}
	}
	return domain.DeviceToken{}, errors.New("device token not found")
}

func (s *Store) Projects() []domain.Project {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return clone(s.data.Projects)
}

func (s *Store) Project(id string) (domain.Project, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, project := range s.data.Projects {
		if project.ID == id {
			return project, true
		}
	}
	return domain.Project{}, false
}

func (s *Store) UpsertProject(project domain.Project) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.data.Projects {
		if item.ID == project.ID {
			s.data.Projects[i] = project
			return s.saveLocked()
		}
	}
	s.data.Projects = append(s.data.Projects, project)
	return s.saveLocked()
}

func (s *Store) DeleteProject(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.Projects = filter(s.data.Projects, func(item domain.Project) bool { return item.ID != id })
	s.data.Worktrees = filter(s.data.Worktrees, func(item domain.Worktree) bool { return item.ProjectID != id })
	s.data.WorkspaceTabs = filter(s.data.WorkspaceTabs, func(item domain.WorkspaceTab) bool { return item.ProjectID != id })
	s.data.Conversations = filter(s.data.Conversations, func(item domain.Conversation) bool {
		return item.ProjectID == nil || *item.ProjectID != id
	})
	return s.saveLocked()
}

func (s *Store) Worktrees(projectID string) []domain.Worktree {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]domain.Worktree, 0)
	for _, item := range s.data.Worktrees {
		if item.ProjectID == projectID {
			out = append(out, item)
		}
	}
	return out
}

func (s *Store) Worktree(id string) (domain.Worktree, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.data.Worktrees {
		if item.ID == id {
			return item, true
		}
	}
	return domain.Worktree{}, false
}

func (s *Store) UpsertWorktree(worktree domain.Worktree) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.data.Worktrees {
		if item.ID == worktree.ID {
			s.data.Worktrees[i] = worktree
			return s.saveLocked()
		}
	}
	s.data.Worktrees = append(s.data.Worktrees, worktree)
	return s.saveLocked()
}

func (s *Store) DeleteWorktree(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.Worktrees = filter(s.data.Worktrees, func(item domain.Worktree) bool { return item.ID != id })
	s.data.WorkspaceTabs = filter(s.data.WorkspaceTabs, func(item domain.WorkspaceTab) bool {
		return item.WorktreeID == nil || *item.WorktreeID != id
	})
	return s.saveLocked()
}

func (s *Store) WorkspaceTabs(projectID string, worktreeID *string) []domain.WorkspaceTab {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]domain.WorkspaceTab, 0)
	for _, item := range s.data.WorkspaceTabs {
		if item.ProjectID != projectID {
			continue
		}
		if worktreeID != nil && (item.WorktreeID == nil || *item.WorktreeID != *worktreeID) {
			continue
		}
		out = append(out, item)
	}
	return out
}

func (s *Store) UpsertWorkspaceTab(tab domain.WorkspaceTab) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if tab.Active {
		for i := range s.data.WorkspaceTabs {
			if s.data.WorkspaceTabs[i].ProjectID == tab.ProjectID {
				s.data.WorkspaceTabs[i].Active = false
			}
		}
	}
	for i, item := range s.data.WorkspaceTabs {
		if item.ID == tab.ID {
			s.data.WorkspaceTabs[i] = tab
			return s.saveLocked()
		}
	}
	s.data.WorkspaceTabs = append(s.data.WorkspaceTabs, tab)
	return s.saveLocked()
}

func (s *Store) WorkspaceTab(id string) (domain.WorkspaceTab, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.data.WorkspaceTabs {
		if item.ID == id {
			return item, true
		}
	}
	return domain.WorkspaceTab{}, false
}

func (s *Store) DeleteWorkspaceTab(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.WorkspaceTabs = filter(s.data.WorkspaceTabs, func(item domain.WorkspaceTab) bool { return item.ID != id })
	return s.saveLocked()
}

func (s *Store) Conversations() []domain.Conversation {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return clone(s.data.Conversations)
}

func (s *Store) Conversation(id string) (domain.Conversation, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.data.Conversations {
		if item.ID == id {
			return item, true
		}
	}
	return domain.Conversation{}, false
}

func (s *Store) UpsertConversation(conversation domain.Conversation) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.data.Conversations {
		if item.ID == conversation.ID {
			s.data.Conversations[i] = conversation
			return s.saveLocked()
		}
	}
	s.data.Conversations = append(s.data.Conversations, conversation)
	return s.saveLocked()
}

func (s *Store) Messages(conversationID string) []domain.ChatMessage {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]domain.ChatMessage, 0)
	for _, item := range s.data.Messages {
		if item.ConversationID == conversationID {
			out = append(out, item)
		}
	}
	return out
}

func (s *Store) Message(conversationID, messageID string) (domain.ChatMessage, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.data.Messages {
		if item.ConversationID == conversationID && item.ID == messageID {
			return item, true
		}
	}
	return domain.ChatMessage{}, false
}

func (s *Store) AddMessages(messages ...domain.ChatMessage) ([]domain.ChatMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range messages {
		if messages[i].Seq == 0 {
			s.data.MessageSeq++
			messages[i].Seq = s.data.MessageSeq
		} else if messages[i].Seq > s.data.MessageSeq {
			s.data.MessageSeq = messages[i].Seq
		}
	}
	s.data.Messages = append(s.data.Messages, messages...)
	return messages, s.saveLocked()
}

func (s *Store) UpdateMessage(conversationID, messageID string, update func(*domain.ChatMessage) error) (domain.ChatMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.Messages {
		if s.data.Messages[i].ConversationID == conversationID && s.data.Messages[i].ID == messageID {
			if err := update(&s.data.Messages[i]); err != nil {
				return domain.ChatMessage{}, err
			}
			return s.data.Messages[i], s.saveLocked()
		}
	}
	return domain.ChatMessage{}, errors.New("message not found")
}

func (s *Store) UpsertAgentTurn(turn domain.AgentTurn) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.data.AgentTurns {
		if item.ID == turn.ID && item.ConversationID == turn.ConversationID {
			s.data.AgentTurns[i] = turn
			return s.saveLocked()
		}
	}
	s.data.AgentTurns = append(s.data.AgentTurns, turn)
	return s.saveLocked()
}

func (s *Store) AgentTurns(conversationID string) []domain.AgentTurn {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]domain.AgentTurn, 0)
	for _, item := range s.data.AgentTurns {
		if conversationID == "" || item.ConversationID == conversationID {
			out = append(out, item)
		}
	}
	return out
}

func (s *Store) AgentTurn(conversationID, turnID string) (domain.AgentTurn, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.data.AgentTurns {
		if item.ConversationID == conversationID && item.ID == turnID {
			return item, true
		}
	}
	return domain.AgentTurn{}, false
}

func (s *Store) UpdateAgentTurn(conversationID, turnID string, update func(*domain.AgentTurn) error) (domain.AgentTurn, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.AgentTurns {
		if s.data.AgentTurns[i].ConversationID == conversationID && s.data.AgentTurns[i].ID == turnID {
			if err := update(&s.data.AgentTurns[i]); err != nil {
				return domain.AgentTurn{}, err
			}
			return s.data.AgentTurns[i], s.saveLocked()
		}
	}
	return domain.AgentTurn{}, errors.New("agent turn not found")
}

func (s *Store) AddTimelineEvent(event domain.TimelineEvent) (domain.TimelineEvent, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if event.Epoch == "" {
		if s.data.TimelineEpoch == "" {
			s.data.TimelineEpoch = ID()
		}
		event.Epoch = s.data.TimelineEpoch
	}
	if event.Seq == 0 {
		s.data.TimelineSeq++
		event.Seq = s.data.TimelineSeq
	} else if event.Seq > s.data.TimelineSeq {
		s.data.TimelineSeq = event.Seq
	}
	if event.CreatedAt == "" {
		event.CreatedAt = Now()
	}
	s.data.TimelineEvents = append(s.data.TimelineEvents, event)
	return event, s.saveLocked()
}

func (s *Store) Timeline(conversationID string, afterSeq int64, limit int) []domain.TimelineEvent {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	out := make([]domain.TimelineEvent, 0)
	for _, item := range s.data.TimelineEvents {
		if conversationID != "" && item.ConversationID != conversationID {
			continue
		}
		if item.Seq <= afterSeq {
			continue
		}
		out = append(out, item)
		if len(out) >= limit {
			break
		}
	}
	return out
}

func (s *Store) UpsertPermission(request domain.PermissionRequest) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.data.Permissions {
		if item.ID == request.ID && item.ConversationID == request.ConversationID {
			s.data.Permissions[i] = request
			return s.saveLocked()
		}
	}
	s.data.Permissions = append(s.data.Permissions, request)
	return s.saveLocked()
}

func (s *Store) Permissions(conversationID string) []domain.PermissionRequest {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]domain.PermissionRequest, 0)
	for _, item := range s.data.Permissions {
		if conversationID == "" || item.ConversationID == conversationID {
			out = append(out, item)
		}
	}
	return out
}

func (s *Store) UpdatePermission(conversationID, permissionID string, update func(*domain.PermissionRequest) error) (domain.PermissionRequest, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.Permissions {
		if s.data.Permissions[i].ConversationID == conversationID && s.data.Permissions[i].ID == permissionID {
			if err := update(&s.data.Permissions[i]); err != nil {
				return domain.PermissionRequest{}, err
			}
			return s.data.Permissions[i], s.saveLocked()
		}
	}
	return domain.PermissionRequest{}, errors.New("permission request not found")
}

func (s *Store) UpsertQueuedMessage(message domain.QueuedMessage) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.data.QueuedMessages {
		if item.ID == message.ID && item.ConversationID == message.ConversationID {
			s.data.QueuedMessages[i] = message
			return s.saveLocked()
		}
	}
	s.data.QueuedMessages = append(s.data.QueuedMessages, message)
	return s.saveLocked()
}

func (s *Store) QueuedMessages(conversationID string) []domain.QueuedMessage {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]domain.QueuedMessage, 0)
	for _, item := range s.data.QueuedMessages {
		if conversationID == "" || item.ConversationID == conversationID {
			out = append(out, item)
		}
	}
	return out
}

func (s *Store) QueuedMessage(conversationID, messageID string) (domain.QueuedMessage, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.data.QueuedMessages {
		if item.ConversationID == conversationID && item.ID == messageID {
			return item, true
		}
	}
	return domain.QueuedMessage{}, false
}

func (s *Store) UpdateQueuedMessage(conversationID, messageID string, update func(*domain.QueuedMessage) error) (domain.QueuedMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.QueuedMessages {
		if s.data.QueuedMessages[i].ConversationID == conversationID && s.data.QueuedMessages[i].ID == messageID {
			if err := update(&s.data.QueuedMessages[i]); err != nil {
				return domain.QueuedMessage{}, err
			}
			return s.data.QueuedMessages[i], s.saveLocked()
		}
	}
	return domain.QueuedMessage{}, errors.New("queued message not found")
}

func (s *Store) AddAuditLog(entry domain.AuditLogEntry) (domain.AuditLogEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if entry.ID == "" {
		entry.ID = ID()
	}
	if entry.CreatedAt == "" {
		entry.CreatedAt = Now()
	}
	if entry.Outcome == "" {
		entry.Outcome = "success"
	}
	s.data.AuditLogs = append(s.data.AuditLogs, entry)
	if len(s.data.AuditLogs) > 5000 {
		s.data.AuditLogs = append([]domain.AuditLogEntry(nil), s.data.AuditLogs[len(s.data.AuditLogs)-5000:]...)
	}
	return entry, s.saveLocked()
}

func (s *Store) AuditLogs(limit int) []domain.AuditLogEntry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if limit <= 0 || limit > 1000 {
		limit = 200
	}
	total := len(s.data.AuditLogs)
	if limit > total {
		limit = total
	}
	out := make([]domain.AuditLogEntry, 0, limit)
	for i := total - 1; i >= 0 && len(out) < limit; i-- {
		out = append(out, s.data.AuditLogs[i])
	}
	return out
}

func (s *Store) AgentSessions(conversationID string) []domain.AgentSession {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]domain.AgentSession, 0)
	for _, item := range s.data.AgentSessions {
		if conversationID == "" || item.ConversationID == conversationID {
			out = append(out, item)
		}
	}
	return out
}

func (s *Store) AgentSession(id string) (domain.AgentSession, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.data.AgentSessions {
		if item.ID == id {
			return item, true
		}
	}
	return domain.AgentSession{}, false
}

func (s *Store) AgentSessionByConversation(conversationID string) (domain.AgentSession, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.data.AgentSessions {
		if item.ConversationID == conversationID {
			return item, true
		}
	}
	return domain.AgentSession{}, false
}

func (s *Store) UpsertAgentSession(session domain.AgentSession) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.data.AgentSessions {
		if item.ID == session.ID {
			s.data.AgentSessions[i] = session
			return s.saveLocked()
		}
	}
	s.data.AgentSessions = append(s.data.AgentSessions, session)
	return s.saveLocked()
}

func (s *Store) UpdateAgentSession(id string, update func(*domain.AgentSession) error) (domain.AgentSession, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.AgentSessions {
		if s.data.AgentSessions[i].ID == id {
			if err := update(&s.data.AgentSessions[i]); err != nil {
				return domain.AgentSession{}, err
			}
			return s.data.AgentSessions[i], s.saveLocked()
		}
	}
	return domain.AgentSession{}, errors.New("agent session not found")
}

func (s *Store) TerminalPanes() []domain.TerminalPane {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return clone(s.data.TerminalPanes)
}

func (s *Store) UpsertTerminalPane(pane domain.TerminalPane) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.data.TerminalPanes {
		if item.ID == pane.ID {
			s.data.TerminalPanes[i] = pane
			return s.saveLocked()
		}
	}
	s.data.TerminalPanes = append(s.data.TerminalPanes, pane)
	return s.saveLocked()
}

func (s *Store) DeleteTerminalPane(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.TerminalPanes = filter(s.data.TerminalPanes, func(item domain.TerminalPane) bool { return item.ID != id })
	return s.saveLocked()
}

func (s *Store) HostMetricSamples() []domain.HostMetricSample {
	s.mu.RLock()
	defer s.mu.RUnlock()
	items := clone(s.data.HostMetrics)
	sortHostMetricSamples(items)
	return items
}

func (s *Store) AddHostMetricSample(sample domain.HostMetricSample, retention time.Duration) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if sample.SampleCount <= 0 {
		sample.SampleCount = 1
	}
	if sample.Timestamp == "" {
		sample.Timestamp = Now()
	}
	now, err := time.Parse(time.RFC3339Nano, sample.Timestamp)
	if err != nil {
		now = time.Now().UTC()
		sample.Timestamp = now.Format(time.RFC3339Nano)
	}
	cutoff := now.Add(-retention)
	items := append(s.data.HostMetrics, sample)
	kept := make([]domain.HostMetricSample, 0, len(items))
	for _, item := range items {
		t, err := time.Parse(time.RFC3339Nano, item.Timestamp)
		if err != nil || t.Before(cutoff) {
			continue
		}
		if item.SampleCount <= 0 {
			item.SampleCount = 1
		}
		kept = append(kept, item)
	}
	s.data.HostMetrics = compactHostMetricSamples(kept, now)
	return s.saveLocked()
}

func (s *Store) saveLocked() error {
	if s.path == "" {
		return errors.New("store path is empty")
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil && filepath.Dir(s.path) != "." {
		return err
	}
	bytes, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.path, bytes, 0o600)
}

func newKey() (string, error) {
	var bytes [24]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "", err
	}
	return "evcod_" + hex.EncodeToString(bytes[:]), nil
}

func newDeviceToken() (string, error) {
	key, err := newKey()
	if err != nil {
		return "", err
	}
	return "evcod_dev_" + strings.TrimPrefix(key, "evcod_"), nil
}

func tokenHash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func tokenPrefix(value string) string {
	if len(value) <= 14 {
		return value
	}
	return value[:10] + "..." + value[len(value)-4:]
}

func ID() string {
	var bytes [16]byte
	_, _ = rand.Read(bytes[:])
	return hex.EncodeToString(bytes[:])
}

func Now() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}

func Ptr[T any](value T) *T {
	return &value
}

func clone[T any](items []T) []T {
	out := make([]T, len(items))
	copy(out, items)
	return out
}

func filter[T any](items []T, keep func(T) bool) []T {
	out := items[:0]
	for _, item := range items {
		if keep(item) {
			out = append(out, item)
		}
	}
	return out
}

func compactHostMetricSamples(items []domain.HostMetricSample, now time.Time) []domain.HostMetricSample {
	type bucket struct {
		timestamp time.Time
		cpu       float64
		memory    float64
		disk      float64
		diskRead  float64
		diskWrite float64
		netRx     float64
		netTx     float64
		count     int
	}
	buckets := map[int64]*bucket{}
	for _, item := range items {
		t, err := time.Parse(time.RFC3339Nano, item.Timestamp)
		if err != nil {
			continue
		}
		age := now.Sub(t)
		interval := hostMetricInterval(age)
		startUnix := (t.Unix() / int64(interval.Seconds())) * int64(interval.Seconds())
		start := time.Unix(startUnix, 0).UTC()
		count := item.SampleCount
		if count <= 0 {
			count = 1
		}
		entry := buckets[startUnix]
		if entry == nil {
			entry = &bucket{timestamp: start}
			buckets[startUnix] = entry
		}
		entry.cpu += item.CPUPercent * float64(count)
		entry.memory += item.MemoryUsedPercent * float64(count)
		entry.disk += item.DiskUsedPercent * float64(count)
		entry.diskRead += float64(item.DiskReadBytesPerSecond) * float64(count)
		entry.diskWrite += float64(item.DiskWriteBytesPerSecond) * float64(count)
		entry.netRx += float64(item.NetworkRxBytesPerSecond) * float64(count)
		entry.netTx += float64(item.NetworkTxBytesPerSecond) * float64(count)
		entry.count += count
	}
	out := make([]domain.HostMetricSample, 0, len(buckets))
	for _, entry := range buckets {
		if entry.count == 0 {
			continue
		}
		out = append(out, domain.HostMetricSample{
			Timestamp:               entry.timestamp.Format(time.RFC3339Nano),
			CPUPercent:              round2(entry.cpu / float64(entry.count)),
			MemoryUsedPercent:       round2(entry.memory / float64(entry.count)),
			DiskUsedPercent:         round2(entry.disk / float64(entry.count)),
			DiskReadBytesPerSecond:  int64(entry.diskRead / float64(entry.count)),
			DiskWriteBytesPerSecond: int64(entry.diskWrite / float64(entry.count)),
			NetworkRxBytesPerSecond: int64(entry.netRx / float64(entry.count)),
			NetworkTxBytesPerSecond: int64(entry.netTx / float64(entry.count)),
			SampleCount:             entry.count,
		})
	}
	sortHostMetricSamples(out)
	return out
}

func hostMetricInterval(age time.Duration) time.Duration {
	switch {
	case age <= 6*time.Hour:
		return time.Minute
	case age <= 24*time.Hour:
		return 5 * time.Minute
	default:
		return 30 * time.Minute
	}
}

func sortHostMetricSamples(items []domain.HostMetricSample) {
	sort.Slice(items, func(i, j int) bool { return items[i].Timestamp < items[j].Timestamp })
}

func round2(value float64) float64 {
	return float64(int(value*100+0.5)) / 100
}
