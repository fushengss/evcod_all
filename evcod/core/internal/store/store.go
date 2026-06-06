package store

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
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
	APIKeys       []string                  `json:"apiKeys"`
	Projects      []domain.Project          `json:"projects"`
	Worktrees     []domain.Worktree         `json:"worktrees"`
	WorkspaceTabs []domain.WorkspaceTab     `json:"workspaceTabs"`
	Conversations []domain.Conversation     `json:"conversations"`
	Messages      []domain.ChatMessage      `json:"messages"`
	MessageSeq    int64                     `json:"messageSeq,omitempty"`
	AgentSessions []domain.AgentSession     `json:"agentSessions,omitempty"`
	TerminalPanes []domain.TerminalPane     `json:"terminalPanes"`
	Meta          map[string]map[string]any `json:"meta,omitempty"`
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
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.data.APIKeys {
		if item == key && item != "" {
			return true
		}
	}
	return false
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
