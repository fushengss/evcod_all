package services

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	pty "github.com/aymanbagabas/go-pty"

	"evcod/core/internal/domain"
	"evcod/core/internal/events"
	"evcod/core/internal/platform"
	"evcod/core/internal/store"
)

type Services struct {
	Store     *store.Store
	Runtime   platform.Runtime
	Events    *events.Hub
	Projects  *ProjectService
	Files     *FileService
	Git       *GitService
	Terminal  *TerminalService
	Chat      *ChatService
	Agent     *AgentService
	Workspace *WorkspaceService
	Host      *HostService
	Keys      *KeyService
}

func New(st *store.Store, runtime platform.Runtime, hub *events.Hub) *Services {
	s := &Services{Store: st, Runtime: runtime, Events: hub}
	s.Keys = &KeyService{store: st}
	s.Projects = &ProjectService{store: st}
	s.Files = &FileService{store: st}
	s.Git = &GitService{store: st}
	s.Terminal = NewTerminalService(st, runtime, hub)
	s.Chat = &ChatService{store: st, events: hub}
	s.Agent = &AgentService{store: st, events: hub}
	s.Workspace = &WorkspaceService{store: st}
	s.Host = NewHostService(st, runtime, hub)
	return s
}

type KeyService struct {
	store *store.Store
}

func (s *KeyService) EnsureAPIKey() (string, error) { return s.store.EnsureAPIKey() }
func (s *KeyService) RotateAPIKey() (string, error) { return s.store.RotateAPIKey() }
func (s *KeyService) CheckAPIKey(key string) bool   { return s.store.CheckAPIKey(key) }
func (s *KeyService) Authenticate(key string) domain.TokenAuth {
	return s.store.AuthenticateToken(key)
}
func (s *KeyService) DeviceTokens() []domain.DeviceToken { return s.store.DeviceTokens() }
func (s *KeyService) CreateDeviceToken(name string, scopes []string) (domain.DeviceToken, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Device token"
	}
	scopes = normalizeScopes(scopes)
	return s.store.CreateDeviceToken(name, scopes)
}
func (s *KeyService) RevokeDeviceToken(id string) (domain.DeviceToken, error) {
	return s.store.RevokeDeviceToken(id)
}

func normalizeScopes(scopes []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(scopes))
	for _, scope := range scopes {
		scope = strings.TrimSpace(scope)
		if scope == "" || seen[scope] {
			continue
		}
		seen[scope] = true
		out = append(out, scope)
	}
	if len(out) == 0 {
		out = []string{"read-only"}
	}
	return out
}

type ProjectService struct {
	store *store.Store
}

func (s *ProjectService) List() []domain.Project {
	return s.store.Projects()
}

func (s *ProjectService) Add(name, rawPath string) (domain.Project, error) {
	if strings.TrimSpace(name) == "" || strings.TrimSpace(rawPath) == "" {
		return domain.Project{}, errors.New("name and path are required")
	}
	abs, err := filepath.Abs(rawPath)
	if err != nil {
		return domain.Project{}, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return domain.Project{}, err
	}
	if !info.IsDir() {
		return domain.Project{}, errors.New("project path must be a directory")
	}
	now := store.Now()
	project := domain.Project{ID: store.ID(), Name: name, Path: abs, CreatedAt: now, UpdatedAt: now}
	if err := s.store.UpsertProject(project); err != nil {
		return domain.Project{}, err
	}
	branch := gitBranch(abs)
	primary := domain.Worktree{
		ID:             store.ID(),
		ProjectID:      project.ID,
		Name:           filepath.Base(abs),
		Path:           abs,
		Branch:         branch,
		IsPrimary:      true,
		CanBeRemoved:   false,
		ManagedByEvcod: false,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	_ = s.store.UpsertWorktree(primary)
	return project, nil
}

func (s *ProjectService) Delete(id string) error {
	return s.store.DeleteProject(id)
}

func (s *ProjectService) Root(projectID, worktreeID string) (string, error) {
	if worktreeID != "" {
		tree, ok := s.store.Worktree(worktreeID)
		if !ok {
			return "", errors.New("worktree not found")
		}
		return tree.Path, nil
	}
	project, ok := s.store.Project(projectID)
	if !ok {
		return "", errors.New("project not found")
	}
	return project.Path, nil
}

type WorkspaceService struct {
	store *store.Store
}

func (s *WorkspaceService) Worktrees(projectID string) []domain.Worktree {
	items := s.store.Worktrees(projectID)
	if len(items) == 0 {
		if project, ok := s.store.Project(projectID); ok {
			now := store.Now()
			tree := domain.Worktree{
				ID:             store.ID(),
				ProjectID:      project.ID,
				Name:           filepath.Base(project.Path),
				Path:           project.Path,
				Branch:         gitBranch(project.Path),
				IsPrimary:      true,
				CanBeRemoved:   false,
				ManagedByEvcod: false,
				CreatedAt:      now,
				UpdatedAt:      now,
			}
			_ = s.store.UpsertWorktree(tree)
			items = []domain.Worktree{tree}
		}
	}
	return items
}

func (s *WorkspaceService) Refresh(projectID string) []domain.Worktree {
	_ = s.syncGitWorktrees(projectID)
	return s.Worktrees(projectID)
}

func (s *WorkspaceService) CreateWorktree(projectID, name, path, branch, baseBranch string, createBranch bool) (domain.Worktree, error) {
	project, ok := s.store.Project(projectID)
	if !ok {
		return domain.Worktree{}, errors.New("project not found")
	}
	if path == "" {
		return domain.Worktree{}, errors.New("path is required")
	}
	if strings.TrimSpace(branch) == "" {
		return domain.Worktree{}, errors.New("branch is required")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return domain.Worktree{}, err
	}
	args := []string{"worktree", "add"}
	if createBranch {
		args = append(args, "-b", branch, abs)
		if baseBranch != "" {
			args = append(args, baseBranch)
		}
	} else {
		args = append(args, abs, branch)
	}
	if _, err := runGit(project.Path, args...); err != nil {
		return domain.Worktree{}, err
	}
	now := store.Now()
	actualBranch := optional(branch)
	if detected := gitBranch(abs); detected != nil {
		actualBranch = detected
	}
	tree := domain.Worktree{
		ID:             store.ID(),
		ProjectID:      projectID,
		Name:           firstNonEmpty(name, filepath.Base(abs)),
		Path:           abs,
		Branch:         actualBranch,
		IsPrimary:      false,
		CanBeRemoved:   true,
		ManagedByEvcod: true,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	return tree, s.store.UpsertWorktree(tree)
}

func (s *WorkspaceService) DeleteWorktree(id string) error {
	tree, ok := s.store.Worktree(id)
	if !ok {
		return errors.New("worktree not found")
	}
	if tree.IsPrimary {
		return errors.New("primary worktree cannot be removed")
	}
	if tree.ManagedByEvcod {
		if project, ok := s.store.Project(tree.ProjectID); ok {
			if _, err := os.Stat(tree.Path); err == nil {
				if _, err := runGit(project.Path, "worktree", "remove", "--force", tree.Path); err != nil {
					return err
				}
			}
			_, _ = runGit(project.Path, "worktree", "prune")
		}
	}
	return s.store.DeleteWorktree(id)
}

func (s *WorkspaceService) syncGitWorktrees(projectID string) error {
	project, ok := s.store.Project(projectID)
	if !ok {
		return errors.New("project not found")
	}
	output, err := runGit(project.Path, "worktree", "list", "--porcelain")
	if err != nil {
		return err
	}
	existing := s.store.Worktrees(projectID)
	byPath := map[string]domain.Worktree{}
	for _, tree := range existing {
		byPath[filepath.Clean(tree.Path)] = tree
	}
	now := store.Now()
	seen := map[string]bool{}
	for _, item := range parseGitWorktreeList(output) {
		cleanPath := filepath.Clean(item.path)
		seen[cleanPath] = true
		tree, ok := byPath[cleanPath]
		if !ok {
			tree = domain.Worktree{
				ID:             store.ID(),
				ProjectID:      projectID,
				Name:           filepath.Base(cleanPath),
				Path:           cleanPath,
				IsPrimary:      samePath(cleanPath, project.Path),
				CanBeRemoved:   !samePath(cleanPath, project.Path),
				ManagedByEvcod: false,
				CreatedAt:      now,
			}
		}
		tree.Path = cleanPath
		tree.Branch = optional(item.branch)
		tree.UpdatedAt = now
		if tree.IsPrimary {
			tree.CanBeRemoved = false
		}
		_ = s.store.UpsertWorktree(tree)
	}
	for _, tree := range existing {
		cleanPath := filepath.Clean(tree.Path)
		if tree.IsPrimary || seen[cleanPath] {
			continue
		}
		if tree.ManagedByEvcod {
			_ = s.store.DeleteWorktree(tree.ID)
			continue
		}
		if _, err := os.Stat(cleanPath); os.IsNotExist(err) {
			_ = s.store.DeleteWorktree(tree.ID)
		}
	}
	return nil
}

func (s *WorkspaceService) ListTabs(projectID, worktreeID string) []domain.WorkspaceTab {
	return s.store.WorkspaceTabs(projectID, optional(worktreeID))
}

func (s *WorkspaceService) CreateTab(projectID, worktreeID, kind, title, path string) (domain.WorkspaceTab, error) {
	if _, ok := s.store.Project(projectID); !ok {
		return domain.WorkspaceTab{}, errors.New("project not found")
	}
	now := store.Now()
	tab := domain.WorkspaceTab{
		ID:         store.ID(),
		ProjectID:  projectID,
		WorktreeID: optional(worktreeID),
		Kind:       firstNonEmpty(kind, "terminal"),
		Title:      firstNonEmpty(title, "Untitled"),
		Path:       optional(path),
		Active:     true,
		Pinned:     false,
		CreatedAt:  now,
		UpdatedAt:  now,
	}
	return tab, s.store.UpsertWorkspaceTab(tab)
}

func (s *WorkspaceService) UpdateTab(id string, patch map[string]any) error {
	tab, ok := s.store.WorkspaceTab(id)
	if !ok {
		return errors.New("workspace tab not found")
	}
	if value, ok := patch["title"].(string); ok {
		tab.Title = value
	}
	if value, ok := patch["active"].(bool); ok {
		tab.Active = value
	}
	if value, ok := patch["pinned"].(bool); ok {
		tab.Pinned = value
	}
	if value, ok := patch["color"].(string); ok {
		tab.Color = &value
	}
	tab.UpdatedAt = store.Now()
	return s.store.UpsertWorkspaceTab(tab)
}

func (s *WorkspaceService) DeleteTab(id string) error {
	return s.store.DeleteWorkspaceTab(id)
}

type FileService struct {
	store *store.Store
}

const (
	textPreviewLimit     int64 = 2 * 1024 * 1024
	imagePreviewLimit    int64 = 8 * 1024 * 1024
	diffContentTextLimit int64 = 2 * 1024 * 1024
	unifiedDiffSoftLimit       = 1024 * 1024
)

var supportedTextExt = map[string]string{
	".txt": "plaintext", ".md": "markdown", ".json": "json", ".js": "javascript", ".jsx": "javascript",
	".ts": "typescript", ".tsx": "typescript", ".css": "css", ".scss": "scss", ".html": "html",
	".xml": "xml", ".yml": "yaml", ".yaml": "yaml", ".toml": "ini", ".ini": "ini", ".csv": "csv",
	".log": "plaintext", ".go": "go", ".rs": "rust", ".py": "python", ".java": "java",
	".c": "c", ".cpp": "cpp", ".h": "c", ".hpp": "cpp", ".cs": "csharp", ".sh": "shell",
	".bat": "bat", ".ps1": "powershell", ".sql": "sql", ".mjs": "javascript", ".cjs": "javascript",
	".mts": "typescript", ".cts": "typescript", ".vue": "html", ".svelte": "html", ".astro": "html",
	".less": "less", ".styl": "css", ".php": "php", ".rb": "ruby", ".swift": "swift", ".kt": "kotlin",
	".kts": "kotlin", ".dart": "dart", ".r": "r", ".lua": "lua", ".pl": "perl", ".ex": "elixir",
	".exs": "elixir", ".erl": "erlang", ".hrl": "erlang", ".fs": "fsharp", ".fsx": "fsharp",
	".clj": "clojure", ".scala": "scala", ".gradle": "groovy",
}

var supportedTextNames = map[string]string{
	".gitignore": "ignore", "dockerfile": "dockerfile", "makefile": "makefile", "license": "plaintext", "readme": "markdown",
	".dockerignore": "ignore", ".env": "plaintext", ".npmrc": "ini", ".prettierrc": "json", ".eslintrc": "json",
}

var supportedImageExt = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
	".webp": "image/webp", ".bmp": "image/bmp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
	".avif": "image/avif",
}

func (s *FileService) List(projectID, worktreeID, rel string) ([]domain.FileEntry, error) {
	root, target, err := s.paths(projectID, worktreeID, rel)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(target)
	if err != nil {
		return nil, err
	}
	gitMap := gitStatusMap(root)
	out := make([]domain.FileEntry, 0, len(entries))
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil {
			return nil, err
		}
		full := filepath.Join(target, entry.Name())
		relative := slash(relativePath(root, full))
		mod := info.ModTime().UTC().Format(time.RFC3339Nano)
		item := domain.FileEntry{
			Name:       entry.Name(),
			Path:       relative,
			IsDir:      entry.IsDir(),
			Size:       info.Size(),
			ModifiedAt: &mod,
		}
		if status := gitMap[relative]; status != "" {
			item.GitStatus = &status
		}
		out = append(out, item)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].IsDir != out[j].IsDir {
			return out[i].IsDir
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out, nil
}

func (s *FileService) Browse(path string) (domain.DirectoryListing, error) {
	if path == "" {
		home, _ := os.UserHomeDir()
		entries := []domain.DirectoryEntry{}
		for _, candidate := range []string{home, filepath.VolumeName(home) + string(filepath.Separator), "/"} {
			if candidate == "" {
				continue
			}
			if info, err := os.Stat(candidate); err == nil && info.IsDir() {
				entries = append(entries, domain.DirectoryEntry{Name: displayName(candidate), Path: candidate, IsDir: true})
			}
		}
		return domain.DirectoryListing{Path: "", Entries: entries}, nil
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return domain.DirectoryListing{}, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return domain.DirectoryListing{}, err
	}
	if !info.IsDir() {
		return domain.DirectoryListing{}, errors.New("path must be a directory")
	}
	entries, err := os.ReadDir(abs)
	if err != nil {
		return domain.DirectoryListing{}, err
	}
	out := make([]domain.DirectoryEntry, 0)
	for _, entry := range entries {
		if entry.IsDir() {
			out = append(out, domain.DirectoryEntry{Name: entry.Name(), Path: filepath.Join(abs, entry.Name()), IsDir: true})
		}
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	parent := filepath.Dir(abs)
	if parent == abs {
		return domain.DirectoryListing{Path: abs, Entries: out}, nil
	}
	return domain.DirectoryListing{Path: abs, Parent: &parent, Entries: out}, nil
}

func (s *FileService) Read(projectID, worktreeID, rel string) (map[string]any, error) {
	_, target, err := s.paths(projectID, worktreeID, rel)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(target)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, errors.New("path is a directory")
	}
	kind, language, extension := previewInfoForPath(rel)
	result := map[string]any{
		"path": rel, "content": "", "encoding": "none", "size": info.Size(), "previewKind": kind,
		"language": language, "extension": extension, "binary": false, "image": false, "tooLarge": false,
	}
	switch kind {
	case "image":
		mimeType := imageMimeForPath(rel)
		result["binary"] = true
		result["image"] = true
		result["mime"] = mimeType
		if info.Size() > imagePreviewLimit {
			result["tooLarge"] = true
			result["reason"] = "image-too-large"
			return result, nil
		}
		data, err := os.ReadFile(target)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"path": rel, "content": base64.StdEncoding.EncodeToString(data), "encoding": "base64",
			"size": info.Size(), "binary": true, "image": true, "mime": mimeType, "tooLarge": false,
			"previewKind": "image", "language": language, "extension": extension,
		}, nil
	case "text":
		data, tooLarge, err := readPrefix(target, textPreviewLimit)
		if err != nil {
			return nil, err
		}
		if bytes.Contains(data, []byte{0}) || (!tooLarge && !utf8.Valid(data)) {
			result["previewKind"] = "unsupported"
			result["binary"] = true
			result["reason"] = "binary"
			return result, nil
		}
		if !utf8.Valid(data) {
			data = trimValidUTF8(data)
		}
		result["content"] = string(data)
		result["encoding"] = "utf8"
		result["tooLarge"] = tooLarge
		return result, nil
	default:
		result["reason"] = "unsupported-file-type"
		return result, nil
	}
}

func (s *FileService) Write(projectID, worktreeID, rel, content string) error {
	_, target, err := s.paths(projectID, worktreeID, rel)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	return os.WriteFile(target, []byte(content), 0o644)
}

func (s *FileService) Create(projectID, worktreeID, rel, content string) error {
	_, target, err := s.paths(projectID, worktreeID, rel)
	if err != nil {
		return err
	}
	if _, err := os.Stat(target); err == nil {
		return errors.New("file already exists")
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	return os.WriteFile(target, []byte(content), 0o644)
}

func (s *FileService) Mkdir(projectID, worktreeID, rel string) error {
	_, target, err := s.paths(projectID, worktreeID, rel)
	if err != nil {
		return err
	}
	return os.MkdirAll(target, 0o755)
}

func (s *FileService) Rename(projectID, worktreeID, from, to string) error {
	_, source, err := s.paths(projectID, worktreeID, from)
	if err != nil {
		return err
	}
	_, target, err := s.paths(projectID, worktreeID, to)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	return retryFileOperation(func() error {
		return os.Rename(source, target)
	})
}

func (s *FileService) Delete(projectID, worktreeID, rel string) error {
	_, target, err := s.paths(projectID, worktreeID, rel)
	if err != nil {
		return err
	}
	return os.RemoveAll(target)
}

func (s *FileService) Search(projectID, worktreeID, rel, query string) ([]map[string]any, error) {
	root, target, err := s.paths(projectID, worktreeID, rel)
	if err != nil {
		return nil, err
	}
	query = strings.ToLower(query)
	hits := []map[string]any{}
	err = filepath.WalkDir(target, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil || entry.IsDir() || len(hits) >= 200 {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil || !utf8.Valid(data) || bytes.Contains(data, []byte{0}) {
			return nil
		}
		for index, line := range strings.Split(string(data), "\n") {
			if strings.Contains(strings.ToLower(line), query) {
				hits = append(hits, map[string]any{"path": slash(relativePath(root, path)), "line": index + 1, "preview": strings.TrimSpace(line)})
				break
			}
		}
		return nil
	})
	return hits, err
}

func (s *FileService) paths(projectID, worktreeID, rel string) (string, string, error) {
	root, err := projectRoot(s.store, projectID, worktreeID)
	if err != nil {
		return "", "", err
	}
	target, err := safeJoin(root, rel)
	return root, target, err
}

type GitService struct {
	store *store.Store
}

func (s *GitService) Status(projectID, worktreeID string) (domain.GitStatus, error) {
	root, err := projectRoot(s.store, projectID, worktreeID)
	if err != nil {
		return domain.GitStatus{}, err
	}
	branch := ""
	if value := gitBranch(root); value != nil {
		branch = *value
	}
	output, _ := runGit(root, "status", "--porcelain=v1", "--branch", "--untracked-files=all")
	status := domain.GitStatus{Branch: branch, Files: []domain.GitFileStatus{}}
	for _, line := range strings.Split(output, "\n") {
		if strings.HasPrefix(line, "## ") {
			status.Branch, status.Ahead, status.Behind = parseBranchLine(line)
			continue
		}
		if len(line) < 4 {
			continue
		}
		idx, wt := string(line[0]), string(line[1])
		path := strings.TrimSpace(line[3:])
		if strings.Contains(path, " -> ") {
			parts := strings.Split(path, " -> ")
			path = parts[len(parts)-1]
		}
		if idx != " " && idx != "?" {
			status.Files = append(status.Files, domain.GitFileStatus{Path: path, Index: idx, Worktree: " ", Status: statusLabel(idx, " "), Staged: true})
		}
		if wt != " " || idx == "?" {
			status.Files = append(status.Files, domain.GitFileStatus{Path: path, Index: idx, Worktree: wt, Status: statusLabel(" ", wt), Staged: false})
		}
	}
	return status, nil
}

func (s *GitService) Diff(projectID, worktreeID, path string, staged bool) (string, error) {
	root, err := projectRoot(s.store, projectID, worktreeID)
	if err != nil {
		return "", err
	}
	args := []string{"diff"}
	if staged {
		args = append(args, "--cached")
	}
	if path != "" {
		args = append(args, "--", path)
	}
	return runGit(root, args...)
}

func (s *GitService) DiffContent(projectID, worktreeID, path string, staged bool) (map[string]any, error) {
	root, err := projectRoot(s.store, projectID, worktreeID)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("path is required")
	}
	if _, err := safeJoin(root, path); err != nil {
		return nil, err
	}
	diff, _ := s.Diff(projectID, worktreeID, path, staged)
	if len(diff) > unifiedDiffSoftLimit {
		diff = diff[:unifiedDiffSoftLimit] + "\n... diff truncated ..."
	}
	status := gitStatusForPath(root, path)
	kind, language, extension := previewInfoForPath(path)
	result := map[string]any{
		"path": path, "staged": staged, "status": status.status, "original": "", "modified": "",
		"originalLabel": diffOriginalLabel(path, staged), "modifiedLabel": diffModifiedLabel(path, staged),
		"language": language, "extension": extension, "binary": false, "unsupported": false, "diff": diff,
	}
	if kind != "text" {
		result["unsupported"] = true
		result["binary"] = kind == "image"
		result["reason"] = "unsupported-file-type"
		return result, nil
	}
	original, originalReason, err := gitDiffSideText(root, path, staged, true, status)
	if err != nil {
		return nil, err
	}
	modified, modifiedReason, err := gitDiffSideText(root, path, staged, false, status)
	if err != nil {
		return nil, err
	}
	reason := firstNonEmpty(originalReason, modifiedReason)
	if reason != "" {
		result["unsupported"] = true
		result["binary"] = reason == "binary"
		result["reason"] = reason
		return result, nil
	}
	result["original"] = original
	result["modified"] = modified
	return result, nil
}

func (s *GitService) Branches(projectID, worktreeID string) ([]domain.GitBranch, error) {
	root, err := projectRoot(s.store, projectID, worktreeID)
	if err != nil {
		return nil, err
	}
	output, _ := runGit(root, "branch", "--list")
	branches := []domain.GitBranch{}
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		current := strings.HasPrefix(line, "*")
		name := strings.TrimSpace(strings.TrimPrefix(line, "*"))
		branches = append(branches, domain.GitBranch{Name: name, Current: current})
	}
	return branches, nil
}

func (s *GitService) Log(projectID, worktreeID string, limit int) ([]domain.GitCommit, error) {
	root, err := projectRoot(s.store, projectID, worktreeID)
	if err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 500 {
		limit = 60
	}
	format := "%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%cI%x1f%cr%x1f%s%x1e"
	output, err := runGit(root, "log", "-n"+strconv.Itoa(limit), "--pretty=format:"+format)
	if err != nil {
		return []domain.GitCommit{}, nil
	}
	commits := []domain.GitCommit{}
	for _, record := range strings.Split(output, "\x1e") {
		fields := strings.Split(strings.TrimSpace(record), "\x1f")
		if len(fields) < 8 {
			continue
		}
		parents := []string{}
		if trimmed := strings.TrimSpace(fields[2]); trimmed != "" {
			parents = strings.Fields(trimmed)
		}
		commits = append(commits, domain.GitCommit{
			Hash: fields[0], ShortHash: fields[1], Parents: parents,
			Author: fields[3], Email: fields[4], Date: fields[5], RelativeDate: fields[6], Subject: fields[7],
		})
	}
	return commits, nil
}

func (s *GitService) Run(projectID, worktreeID string, args ...string) (string, error) {
	root, err := projectRoot(s.store, projectID, worktreeID)
	if err != nil {
		return "", err
	}
	return runGit(root, args...)
}

func (s *GitService) Stashes(projectID, worktreeID string) ([]domain.GitStashEntry, error) {
	root, err := projectRoot(s.store, projectID, worktreeID)
	if err != nil {
		return nil, err
	}
	output, _ := runGit(root, "stash", "list")
	stashes := []domain.GitStashEntry{}
	for _, line := range strings.Split(output, "\n") {
		if !strings.HasPrefix(line, "stash@{") {
			continue
		}
		end := strings.Index(line, "}")
		idx, _ := strconv.Atoi(line[len("stash@{"):end])
		stashes = append(stashes, domain.GitStashEntry{Index: idx, Reference: line[:end+1], Message: strings.TrimSpace(strings.TrimPrefix(line[end+2:], ":"))})
	}
	return stashes, nil
}

type TerminalService struct {
	store   *store.Store
	runtime platform.Runtime
	events  *events.Hub
	mu      sync.RWMutex
	panes   map[string]*terminalPane
}

const (
	terminalOutputFlushDelay = 25 * time.Millisecond
	terminalOutputFlushBytes = 16 * 1024
	terminalOutputRingBytes  = 256 * 1024
)

type terminalPane struct {
	dto           domain.TerminalPane
	output        bytes.Buffer
	outputSeq     int64
	pendingOutput bytes.Buffer
	pendingTimer  *time.Timer
	pty           pty.Pty
	cmd           *pty.Cmd
}

func NewTerminalService(st *store.Store, runtime platform.Runtime, hub *events.Hub) *TerminalService {
	service := &TerminalService{store: st, runtime: runtime, events: hub, panes: map[string]*terminalPane{}}
	// Persisted panes survive a restart as records, but their shell processes do
	// not. Mark them exited and leave pty nil; they are revived on demand the
	// first time the UI attaches (snapshot) or sends input.
	for _, pane := range st.TerminalPanes() {
		pane.Status = "exited"
		service.panes[pane.ID] = &terminalPane{dto: pane}
		_ = st.UpsertTerminalPane(pane)
	}
	return service
}

func (s *TerminalService) List() []domain.TerminalPane {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]domain.TerminalPane, 0, len(s.panes))
	for _, pane := range s.panes {
		out = append(out, pane.dto)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt < out[j].CreatedAt })
	return out
}

func (s *TerminalService) Create(projectID string, rows, cols uint16) (domain.TerminalPane, error) {
	cwd, err := projectRoot(s.store, projectID, "")
	if err != nil {
		if projectID != "" {
			return domain.TerminalPane{}, err
		}
		cwd, _ = os.Getwd()
	}
	now := store.Now()
	title := filepath.Base(cwd)
	pane := domain.TerminalPane{ID: store.ID(), ProjectID: optional(projectID), Title: firstNonEmpty(title, "Terminal"), CWD: cwd, Rows: rows, Cols: cols, CreatedAt: now, Status: "running"}
	instance := &terminalPane{dto: pane}
	session, err := s.startTerminal(cwd, rows, cols, pane.ID)
	if err != nil {
		return domain.TerminalPane{}, err
	}
	instance.pty = session.pty
	instance.cmd = session.cmd
	s.mu.Lock()
	s.panes[pane.ID] = instance
	s.mu.Unlock()
	_ = s.store.UpsertTerminalPane(pane)
	s.events.Publish("paneOwnershipChanged", map[string]any{"pane": pane, "status": "created"})
	// A ready sentinel that the shell's own screen-clear wipes visually but which
	// remains in the snapshot buffer so callers can detect an attached terminal.
	_ = s.emitTerminalOutput(pane.ID, []byte("evcod Go terminal\r\n"))
	go s.streamTerminal(pane.ID, session.pty)
	go s.waitTerminal(pane.ID, session.cmd)
	return pane, nil
}

// ensureAlive lazily (re)spawns a shell for a pane whose process is gone — e.g.
// a pane restored after a core restart, or one whose shell exited. It is safe to
// call repeatedly; it is a no-op when the pane already has a live pty.
func (s *TerminalService) ensureAlive(id string) error {
	s.mu.Lock()
	pane, ok := s.panes[id]
	if !ok {
		s.mu.Unlock()
		return errors.New("terminal pane not found")
	}
	if pane.pty != nil {
		s.mu.Unlock()
		return nil
	}
	cwd, rows, cols := pane.dto.CWD, pane.dto.Rows, pane.dto.Cols
	if rows == 0 {
		rows = 30
	}
	if cols == 0 {
		cols = 100
	}
	s.mu.Unlock()

	session, err := s.startTerminal(cwd, rows, cols, id)
	if err != nil {
		return err
	}
	s.mu.Lock()
	pane, ok = s.panes[id]
	if !ok || pane.pty != nil {
		// The pane vanished or another caller revived it first; discard ours.
		s.mu.Unlock()
		_ = session.pty.Close()
		if session.cmd != nil && session.cmd.Process != nil {
			_ = session.cmd.Process.Kill()
		}
		if !ok {
			return errors.New("terminal pane not found")
		}
		return nil
	}
	pane.pty = session.pty
	pane.cmd = session.cmd
	pane.dto.Status = "running"
	pane.dto.Rows = rows
	pane.dto.Cols = cols
	pane.output.Reset()
	pane.outputSeq = 0
	pane.pendingOutput.Reset()
	if pane.pendingTimer != nil {
		pane.pendingTimer.Stop()
		pane.pendingTimer = nil
	}
	dto := pane.dto
	_ = s.store.UpsertTerminalPane(dto)
	s.mu.Unlock()
	s.events.Publish("paneOwnershipChanged", map[string]any{"pane": dto, "status": "revived"})
	_ = s.emitTerminalOutput(id, []byte("evcod Go terminal\r\n"))
	go s.streamTerminal(id, session.pty)
	go s.waitTerminal(id, session.cmd)
	return nil
}

func (s *TerminalService) Input(id, data string) error {
	if data == "" {
		return nil
	}
	if err := s.ensureAlive(id); err != nil {
		return err
	}
	s.mu.RLock()
	pane, ok := s.panes[id]
	s.mu.RUnlock()
	if !ok {
		return errors.New("terminal pane not found")
	}
	if pane.pty == nil {
		return errors.New("terminal input is not available")
	}
	if _, err := pane.pty.Write([]byte(normalizeTerminalInputForHost(data))); err != nil {
		return err
	}
	return nil
}

func (s *TerminalService) ShellCommand(args []string) string {
	return shellCommandForOS(args, runtime.GOOS)
}

func normalizeTerminalInputForHost(data string) string {
	return normalizeTerminalInputForOS(data, runtime.GOOS)
}

func normalizeTerminalInputForOS(data, goos string) string {
	if goos != "windows" {
		return data
	}
	var builder strings.Builder
	builder.Grow(len(data))
	for index, char := range data {
		if char == '\n' && (index == 0 || data[index-1] != '\r') {
			builder.WriteByte('\r')
			continue
		}
		builder.WriteRune(char)
	}
	return builder.String()
}

func shellCommandForOS(args []string, goos string) string {
	quoted := make([]string, 0, len(args))
	for _, arg := range args {
		if goos == "windows" {
			quoted = append(quoted, quoteCmdArg(arg))
		} else {
			quoted = append(quoted, quoteShArg(arg))
		}
	}
	return strings.Join(quoted, " ")
}

func quoteCmdArg(value string) string {
	if value == "" {
		return `""`
	}
	if !strings.ContainsAny(value, " \t\n\r\"&|<>^()%!") {
		return value
	}
	var builder strings.Builder
	builder.WriteByte('"')
	backslashes := 0
	for _, char := range value {
		switch char {
		case '\\':
			backslashes++
		case '"':
			builder.WriteString(strings.Repeat(`\`, backslashes*2+1))
			builder.WriteRune(char)
			backslashes = 0
		default:
			if backslashes > 0 {
				builder.WriteString(strings.Repeat(`\`, backslashes))
				backslashes = 0
			}
			if strings.ContainsRune("&|<>^%!", char) {
				builder.WriteByte('^')
			}
			builder.WriteRune(char)
		}
	}
	if backslashes > 0 {
		builder.WriteString(strings.Repeat(`\`, backslashes*2))
	}
	builder.WriteByte('"')
	return builder.String()
}

func quoteShArg(value string) string {
	if value == "" {
		return "''"
	}
	if strings.IndexFunc(value, func(r rune) bool {
		return !(r >= 'A' && r <= 'Z') &&
			!(r >= 'a' && r <= 'z') &&
			!(r >= '0' && r <= '9') &&
			!strings.ContainsRune("_./:=@+-", r)
	}) < 0 {
		return value
	}
	return "'" + strings.ReplaceAll(value, "'", `'\''`) + "'"
}

func (s *TerminalService) emitTerminalOutput(id string, frame []byte) error {
	s.mu.Lock()
	pane, ok := s.panes[id]
	if !ok {
		s.mu.Unlock()
		return errors.New("terminal pane not found")
	}
	pane.output.Write(frame)
	if pane.output.Len() > terminalOutputRingBytes {
		bytes := pane.output.Bytes()
		pane.output.Reset()
		pane.output.Write(bytes[len(bytes)-terminalOutputRingBytes:])
	}
	pane.pendingOutput.Write(frame)
	var payload map[string]any
	if pane.pendingOutput.Len() >= terminalOutputFlushBytes {
		payload = s.drainTerminalOutputLocked(id, pane)
	} else if pane.pendingTimer == nil {
		pane.pendingTimer = time.AfterFunc(terminalOutputFlushDelay, func() {
			s.flushTerminalOutput(id)
		})
	}
	s.mu.Unlock()
	if payload != nil {
		s.events.Publish("terminalOutput", payload)
	}
	return nil
}

func (s *TerminalService) flushTerminalOutput(id string) {
	s.mu.Lock()
	pane, ok := s.panes[id]
	if !ok {
		s.mu.Unlock()
		return
	}
	payload := s.drainTerminalOutputLocked(id, pane)
	s.mu.Unlock()
	if payload != nil {
		s.events.Publish("terminalOutput", payload)
	}
}

func (s *TerminalService) drainTerminalOutputLocked(id string, pane *terminalPane) map[string]any {
	if pane.pendingTimer != nil {
		pane.pendingTimer.Stop()
		pane.pendingTimer = nil
	}
	if pane.pendingOutput.Len() == 0 {
		return nil
	}
	frame := append([]byte(nil), pane.pendingOutput.Bytes()...)
	pane.pendingOutput.Reset()
	pane.outputSeq++
	return terminalOutputPayload(id, pane.outputSeq, frame)
}

func terminalOutputPayload(id string, seq int64, frame []byte) map[string]any {
	return map[string]any{
		"paneId":          id,
		"protocolVersion": 1,
		"op":              "output",
		"seq":             seq,
		"data":            base64.StdEncoding.EncodeToString(frame),
		"encoding":        "base64",
		"byteLength":      len(frame),
		"timestamp":       store.Now(),
	}
}

type terminalSession struct {
	pty pty.Pty
	cmd *pty.Cmd
}

// startTerminal spawns an interactive shell attached to a real pseudo-terminal.
// go-pty uses a ConPTY on Windows and a unix PTY elsewhere, so the shell echoes
// keystrokes and renders TUIs correctly on every platform — unlike a raw pipe,
// which gives no echo and line-buffers input.
func (s *TerminalService) startTerminal(cwd string, rows, cols uint16, paneID string) (terminalSession, error) {
	if rows == 0 {
		rows = 30
	}
	if cols == 0 {
		cols = 100
	}
	ptmx, err := pty.New()
	if err != nil {
		return terminalSession{}, err
	}
	shell := s.runtime.DefaultShell()
	cmd := ptmx.Command(shell, shellArgs(shell)...)
	cmd.Dir = cwd
	cmd.Env = terminalEnv(paneID)
	// Size the console before the child starts so its first paint matches the UI.
	_ = ptmx.Resize(int(cols), int(rows))
	if err := cmd.Start(); err != nil {
		_ = ptmx.Close()
		return terminalSession{}, err
	}
	return terminalSession{pty: ptmx, cmd: cmd}, nil
}

func (s *TerminalService) streamTerminal(id string, reader io.Reader) {
	buffer := make([]byte, 4096)
	for {
		n, err := reader.Read(buffer)
		if n > 0 {
			_ = s.emitTerminalOutput(id, buffer[:n])
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				_ = s.emitTerminalOutput(id, []byte(fmt.Sprintf("\r\nterminal closed: %v\r\n", err)))
			}
			return
		}
	}
}

func (s *TerminalService) waitTerminal(id string, cmd *pty.Cmd) {
	if cmd == nil {
		return
	}
	waitErr := cmd.Wait()
	s.mu.Lock()
	pane, ok := s.panes[id]
	if ok {
		pane.dto.Status = "exited"
		if pane.pty != nil {
			_ = pane.pty.Close()
			pane.pty = nil
		}
		pane.cmd = nil
		_ = s.store.UpsertTerminalPane(pane.dto)
	}
	s.mu.Unlock()
	if !ok {
		return
	}
	if waitErr != nil {
		_ = s.emitTerminalOutput(id, []byte(fmt.Sprintf("\r\n[process exited: %v]\r\n", waitErr)))
	} else {
		_ = s.emitTerminalOutput(id, []byte("\r\n[process exited]\r\n"))
	}
	s.events.Publish("paneOwnershipChanged", map[string]any{"paneId": id, "status": "exited", "timestamp": store.Now()})
}

func (s *TerminalService) Snapshot(id string) (map[string]any, error) {
	if err := s.ensureAlive(id); err != nil {
		return nil, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	pane, ok := s.panes[id]
	if !ok {
		return nil, errors.New("terminal pane not found")
	}
	return terminalSnapshotPayload(id, pane.dto, pane.outputSeq, pane.output.Bytes()), nil
}

func terminalSnapshotPayload(id string, pane domain.TerminalPane, seq int64, data []byte) map[string]any {
	frame := append([]byte(nil), data...)
	return map[string]any{
		"paneId":          id,
		"protocolVersion": 1,
		"op":              "snapshot",
		"seq":             seq,
		"data":            base64.StdEncoding.EncodeToString(frame),
		"encoding":        "base64",
		"byteLength":      len(frame),
		"rows":            pane.Rows,
		"cols":            pane.Cols,
		"timestamp":       store.Now(),
	}
}

func (s *TerminalService) Resize(id string, rows, cols uint16) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	pane, ok := s.panes[id]
	if !ok {
		return errors.New("terminal pane not found")
	}
	pane.dto.Rows = rows
	pane.dto.Cols = cols
	if pane.pty != nil {
		_ = pane.pty.Resize(int(cols), int(rows))
	}
	return s.store.UpsertTerminalPane(pane.dto)
}

func (s *TerminalService) Close(id string) error {
	s.mu.Lock()
	pane, ok := s.panes[id]
	if !ok {
		s.mu.Unlock()
		return errors.New("terminal pane not found")
	}
	if pane.cmd != nil && pane.cmd.Process != nil {
		_ = pane.cmd.Process.Kill()
	}
	if pane.pty != nil {
		_ = pane.pty.Close()
	}
	payload := s.drainTerminalOutputLocked(id, pane)
	delete(s.panes, id)
	s.mu.Unlock()
	if payload != nil {
		s.events.Publish("terminalOutput", payload)
	}
	_ = s.store.DeleteTerminalPane(id)
	s.events.Publish("paneOwnershipChanged", map[string]any{"paneId": id, "status": "closed", "timestamp": store.Now()})
	return nil
}

type ChatService struct {
	store  *store.Store
	events *events.Hub
}

func (s *ChatService) StartScheduledQueue(ctx context.Context) {
	go func() {
		_, _ = s.SendDueScheduledMessages(time.Now())
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				_, _ = s.SendDueScheduledMessages(now)
			}
		}
	}()
}

func (s *ChatService) SendDueScheduledMessages(now time.Time) ([]domain.QueuedMessage, error) {
	items := s.Queue("")
	sent := make([]domain.QueuedMessage, 0)
	var firstErr error
	for _, item := range items {
		if item.Status != "scheduled" || !scheduledMessageDue(item.ScheduledAt, now) {
			continue
		}
		result, err := s.SendQueuedMessage(item.ConversationID, item.ID)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		if queued, ok := result["queuedMessage"].(domain.QueuedMessage); ok {
			sent = append(sent, queued)
		}
	}
	return sent, firstErr
}

func (s *ChatService) ListConversations() []domain.Conversation {
	return s.store.Conversations()
}

func (s *ChatService) CreateConversation(projectID, title string) (domain.Conversation, error) {
	now := store.Now()
	conversation := domain.Conversation{ID: store.ID(), ProjectID: optional(projectID), Title: firstNonEmpty(title, "New conversation"), CreatedAt: now, UpdatedAt: now}
	return conversation, s.store.UpsertConversation(conversation)
}

func (s *ChatService) Messages(conversationID string) []domain.ChatMessage {
	return s.store.Messages(conversationID)
}

func (s *ChatService) Turns(conversationID string) []domain.AgentTurn {
	return s.store.AgentTurns(conversationID)
}

func (s *ChatService) Timeline(conversationID string, afterSeq int64, limit int) []domain.TimelineEvent {
	return s.store.Timeline(conversationID, afterSeq, limit)
}

func (s *ChatService) Permissions(conversationID string) []domain.PermissionRequest {
	return s.store.Permissions(conversationID)
}

func (s *ChatService) Queue(conversationID string) []domain.QueuedMessage {
	return s.store.QueuedMessages(conversationID)
}

func (s *ChatService) ImportConversation(projectID, title string, messages []domain.ChatMessage) (domain.Conversation, []domain.ChatMessage, error) {
	conversation, err := s.CreateConversation(projectID, title)
	if err != nil {
		return domain.Conversation{}, nil, err
	}
	now := store.Now()
	for i := range messages {
		if messages[i].ID == "" {
			messages[i].ID = store.ID()
		}
		messages[i].ConversationID = conversation.ID
		if messages[i].CreatedAt == "" {
			messages[i].CreatedAt = now
		}
		if messages[i].Kind == "" {
			messages[i].Kind = "text"
		}
		if messages[i].Status == "" {
			messages[i].Status = "completed"
		}
		if messages[i].Source == "" {
			messages[i].Source = "terminal"
		}
	}
	saved, err := s.store.AddMessages(messages...)
	if err != nil {
		return domain.Conversation{}, nil, err
	}
	for _, message := range saved {
		payload := map[string]any{"conversationId": conversation.ID, "message": message, "timestamp": store.Now()}
		s.appendTimeline("message.stream", conversation.ID, message.TurnID, payload)
		s.events.Publish("message.stream", payload)
	}
	return conversation, saved, nil
}

func (s *ChatService) Send(conversationID, content, source string, payload map[string]any) (map[string]any, error) {
	if _, ok := s.store.Conversation(conversationID); !ok {
		return nil, errors.New("conversation not found")
	}
	source = firstNonEmpty(source, "web")
	agentContent := ""
	if payload != nil {
		if value, ok := payload["agentContent"].(string); ok && strings.TrimSpace(value) != "" {
			agentContent = value
		}
	}
	now := store.Now()
	turnID := store.ID()
	user := domain.ChatMessage{
		ID:             store.ID(),
		ConversationID: conversationID,
		Role:           "user",
		Kind:           "text",
		Content:        content,
		CreatedAt:      now,
		TurnID:         turnID,
		Source:         source,
		Status:         "completed",
		Payload:        payload,
	}
	messages, err := s.store.AddMessages(user)
	if err != nil {
		return nil, err
	}
	user = messages[0]
	if err := s.store.UpsertAgentTurn(domain.AgentTurn{
		ID:             turnID,
		ConversationID: conversationID,
		UserMessageID:  user.ID,
		Source:         source,
		Status:         "requested",
		RequestedAt:    now,
		Payload:        payload,
	}); err != nil {
		return nil, err
	}
	messagePayload := map[string]any{"conversationId": conversationID, "message": user, "timestamp": store.Now()}
	s.appendTimeline("message.stream", conversationID, turnID, messagePayload)
	s.events.Publish("message.stream", messagePayload)
	eventPayload := map[string]any{"conversationId": conversationID, "turnId": turnID, "message": user, "source": source, "timestamp": store.Now()}
	if agentContent != "" {
		eventPayload["agentContent"] = agentContent
	}
	s.appendTimeline("turn.requested", conversationID, turnID, eventPayload)
	s.events.Publish("turn.requested", eventPayload)
	s.markAgentPendingTurn(conversationID, turnID)
	return map[string]any{"messages": messages}, nil
}

func (s *ChatService) AddAgentMessage(conversationID string, message domain.ChatMessage) (domain.ChatMessage, error) {
	if _, ok := s.store.Conversation(conversationID); !ok {
		return domain.ChatMessage{}, errors.New("conversation not found")
	}
	if strings.TrimSpace(message.Role) == "" {
		message.Role = "assistant"
	}
	if strings.TrimSpace(message.Kind) == "" {
		message.Kind = "text"
	}
	if strings.TrimSpace(message.Source) == "" {
		message.Source = "agent"
	}
	if strings.TrimSpace(message.Status) == "" {
		message.Status = "streaming"
	}
	if message.ID == "" {
		message.ID = store.ID()
	}
	if message.CreatedAt == "" {
		message.CreatedAt = store.Now()
	}
	message.ConversationID = conversationID
	messages, err := s.store.AddMessages(message)
	if err != nil {
		return domain.ChatMessage{}, err
	}
	message = messages[0]
	payload := map[string]any{"conversationId": conversationID, "message": message, "timestamp": store.Now()}
	s.appendTimeline("message.stream", conversationID, message.TurnID, payload)
	s.events.Publish("message.stream", payload)
	if isInteractiveRequestKind(message.Kind) {
		_, _ = s.RequestPermission(conversationID, permissionRequestFromMessage(message))
	}
	return message, nil
}

func (s *ChatService) AppendMessageDelta(conversationID, messageID, delta, status string, payload map[string]any) (domain.ChatMessage, error) {
	message, err := s.store.UpdateMessage(conversationID, messageID, func(message *domain.ChatMessage) error {
		message.Content += delta
		if status != "" {
			message.Status = status
		}
		if payload != nil {
			if message.Payload == nil {
				message.Payload = map[string]any{}
			}
			for key, value := range payload {
				message.Payload[key] = value
			}
		}
		return nil
	})
	if err != nil {
		return domain.ChatMessage{}, err
	}
	eventPayload := map[string]any{"conversationId": conversationID, "messageId": messageID, "delta": delta, "status": message.Status, "message": message, "timestamp": store.Now()}
	s.appendTimeline("message.delta", conversationID, message.TurnID, eventPayload)
	s.events.Publish("message.delta", eventPayload)
	return message, nil
}

func (s *ChatService) UpdateMessageStatus(conversationID, messageID, status string, payload map[string]any) (domain.ChatMessage, error) {
	message, err := s.store.UpdateMessage(conversationID, messageID, func(message *domain.ChatMessage) error {
		if status != "" {
			message.Status = status
		}
		if payload != nil {
			if message.Payload == nil {
				message.Payload = map[string]any{}
			}
			for key, value := range payload {
				message.Payload[key] = value
			}
		}
		return nil
	})
	if err != nil {
		return domain.ChatMessage{}, err
	}
	eventPayload := map[string]any{"conversationId": conversationID, "messageId": messageID, "status": message.Status, "message": message, "timestamp": store.Now()}
	s.appendTimeline("message.status", conversationID, message.TurnID, eventPayload)
	s.events.Publish("message.status", eventPayload)
	return message, nil
}

func (s *ChatService) CompleteTurn(conversationID, turnID, status string) error {
	if _, ok := s.store.Conversation(conversationID); !ok {
		return errors.New("conversation not found")
	}
	if status == "" {
		status = "completed"
	}
	now := store.Now()
	var updated domain.AgentTurn
	turn, err := s.store.UpdateAgentTurn(conversationID, turnID, func(turn *domain.AgentTurn) error {
		turn.Status = status
		switch status {
		case "failed", "error":
			turn.FailedAt = now
			if turn.Status == "error" {
				turn.Status = "failed"
			}
		case "cancelled", "canceled":
			turn.CancelledAt = now
			if turn.Status == "canceled" {
				turn.Status = "cancelled"
			}
		default:
			turn.CompletedAt = now
			turn.Status = "completed"
		}
		return nil
	})
	if err != nil {
		return err
	}
	updated = turn
	eventKind := "turn.completed"
	switch updated.Status {
	case "failed":
		eventKind = "turn.failed"
	case "cancelled":
		eventKind = "turn.cancelled"
	}
	payload := map[string]any{"conversationId": conversationID, "turnId": turnID, "status": updated.Status, "turn": updated, "timestamp": now}
	s.appendTimeline(eventKind, conversationID, turnID, payload)
	s.events.Publish(eventKind, payload)
	return nil
}

func (s *ChatService) RetryTurn(conversationID, turnID, source string) (map[string]any, error) {
	turn, ok := s.store.AgentTurn(conversationID, turnID)
	if !ok {
		return nil, errors.New("agent turn not found")
	}
	if !isRetryableTurnStatus(turn.Status) {
		return nil, errors.New("agent turn is not retryable")
	}
	user, ok := s.store.Message(conversationID, turn.UserMessageID)
	if !ok {
		for _, message := range s.store.Messages(conversationID) {
			if message.TurnID == turnID && message.Role == "user" {
				user = message
				ok = true
				break
			}
		}
	}
	if !ok {
		return nil, errors.New("original user message not found")
	}
	now := store.Now()
	payload := copyMap(user.Payload)
	if payload == nil {
		payload = map[string]any{}
	}
	payload["retryOfTurnId"] = turnID
	payload["retryRequestedAt"] = now
	if source = strings.TrimSpace(source); source == "" {
		source = firstNonEmpty(user.Source, turn.Source, "web")
	}
	queued, err := s.EnqueueMessage(conversationID, user.Content, source, "", payload)
	if err != nil {
		return nil, err
	}
	result, err := s.SendQueuedMessage(conversationID, queued.ID)
	if err != nil {
		return nil, err
	}
	messages, _ := result["messages"].([]domain.ChatMessage)
	retryTurnID := ""
	if len(messages) > 0 {
		retryTurnID = messages[0].TurnID
	}
	updated, err := s.store.UpdateAgentTurn(conversationID, turnID, func(turn *domain.AgentTurn) error {
		if turn.Payload == nil {
			turn.Payload = map[string]any{}
		}
		turn.Payload["retriedAt"] = now
		if retryTurnID != "" {
			turn.Payload["retryTurnId"] = retryTurnID
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	retryPayload := map[string]any{"conversationId": conversationID, "turnId": turnID, "retryTurnId": retryTurnID, "turn": updated, "timestamp": now}
	s.appendTimeline("turn.retried", conversationID, turnID, retryPayload)
	s.events.Publish("turn.retried", retryPayload)
	result["sourceTurn"] = updated
	return result, nil
}

func (s *ChatService) RejectTurn(conversationID, turnID, consumerID, reason string) (domain.AgentTurn, error) {
	if _, ok := s.store.Conversation(conversationID); !ok {
		return domain.AgentTurn{}, errors.New("conversation not found")
	}
	now := store.Now()
	turn, err := s.store.UpdateAgentTurn(conversationID, turnID, func(turn *domain.AgentTurn) error {
		turn.Status = "rejected"
		if strings.TrimSpace(consumerID) != "" {
			turn.ConsumerID = consumerID
		}
		turn.FailedAt = now
		turn.Error = strings.TrimSpace(reason)
		return nil
	})
	if err != nil {
		return domain.AgentTurn{}, err
	}
	payload := map[string]any{"conversationId": conversationID, "turnId": turnID, "turn": turn, "consumerId": consumerID, "reason": reason, "timestamp": now}
	s.appendTimeline("turn.rejected", conversationID, turnID, payload)
	s.events.Publish("turn.rejected", payload)
	return turn, nil
}

func (s *ChatService) RequestPermission(conversationID string, request domain.PermissionRequest) (domain.PermissionRequest, error) {
	if _, ok := s.store.Conversation(conversationID); !ok {
		return domain.PermissionRequest{}, errors.New("conversation not found")
	}
	now := store.Now()
	if request.ID == "" {
		request.ID = store.ID()
	}
	request.ConversationID = conversationID
	if request.Status == "" {
		request.Status = "pending"
	}
	if request.CreatedAt == "" {
		request.CreatedAt = now
	}
	if len(request.Choices) == 0 {
		request.Choices = []string{"allow", "deny"}
	}
	if request.DefaultChoice == "" {
		request.DefaultChoice = request.Choices[len(request.Choices)-1]
	}
	if err := s.store.UpsertPermission(request); err != nil {
		return domain.PermissionRequest{}, err
	}
	payload := map[string]any{"conversationId": conversationID, "permission": request, "timestamp": now}
	s.appendTimeline("permission.requested", conversationID, request.TurnID, payload)
	s.events.Publish("permission.requested", payload)
	s.markAgentBlockedOnPermission(conversationID, request.TurnID, request.ID)
	return request, nil
}

func (s *ChatService) RespondPermission(conversationID, permissionID, response, responder string) (domain.PermissionRequest, error) {
	now := store.Now()
	request, err := s.store.UpdatePermission(conversationID, permissionID, func(request *domain.PermissionRequest) error {
		if request.Status != "pending" {
			return errors.New("permission request is not pending")
		}
		if strings.TrimSpace(response) == "" {
			return errors.New("permission response is required")
		}
		request.Response = response
		request.Responder = firstNonEmpty(responder, "web")
		request.Status = "responded"
		request.RespondedAt = now
		return nil
	})
	if err != nil {
		return domain.PermissionRequest{}, err
	}
	payload := map[string]any{"conversationId": conversationID, "permission": request, "timestamp": now}
	s.appendTimeline("permission.responded", conversationID, request.TurnID, payload)
	s.events.Publish("permission.responded", payload)
	s.markAgentPermissionResolved(conversationID, request.TurnID, request.ID)
	return request, nil
}

func (s *ChatService) markAgentPendingTurn(conversationID, turnID string) {
	session, ok := s.store.AgentSessionByConversation(conversationID)
	if !ok {
		return
	}
	current := normalizeAgentLifecycleStatusValue(session.Status)
	if session.LockOwner != nil || current == agentStatusRunning || current == agentStatusBlockedOnPermission || current == agentStatusCancelling || current == agentStatusClosed {
		return
	}
	_, _, _ = updateAgentLifecycleStatus(s.store, s.events, session.ID, agentStatusPendingTurn, "turn requested", func(session *domain.AgentSession) {
		if turnID != "" {
			session.TurnID = &turnID
		}
	})
}

func (s *ChatService) markAgentBlockedOnPermission(conversationID, turnID, permissionID string) {
	session, ok := s.store.AgentSessionByConversation(conversationID)
	if !ok {
		return
	}
	current := normalizeAgentLifecycleStatusValue(session.Status)
	if current == agentStatusClosed || current == agentStatusError {
		return
	}
	_, _, _ = updateAgentLifecycleStatus(s.store, s.events, session.ID, agentStatusBlockedOnPermission, "permission requested", func(session *domain.AgentSession) {
		if turnID != "" {
			session.TurnID = &turnID
		}
		if session.StatusReason == "" && permissionID != "" {
			session.StatusReason = permissionID
		}
	})
}

func (s *ChatService) markAgentPermissionResolved(conversationID, turnID, permissionID string) {
	session, ok := s.store.AgentSessionByConversation(conversationID)
	if !ok || normalizeAgentLifecycleStatusValue(session.Status) != agentStatusBlockedOnPermission {
		return
	}
	for _, item := range s.store.Permissions(conversationID) {
		if item.ID == permissionID {
			continue
		}
		if item.Status == "pending" && (turnID == "" || item.TurnID == "" || item.TurnID == turnID) {
			return
		}
	}
	nextStatus := agentStatusIdle
	if session.LockOwner != nil {
		nextStatus = agentStatusRunning
	}
	_, _, _ = updateAgentLifecycleStatus(s.store, s.events, session.ID, nextStatus, "permission resolved", nil)
}

func (s *ChatService) EnqueueMessage(conversationID, content, source, scheduledAt string, payload map[string]any) (domain.QueuedMessage, error) {
	if _, ok := s.store.Conversation(conversationID); !ok {
		return domain.QueuedMessage{}, errors.New("conversation not found")
	}
	now := store.Now()
	status := "queued"
	if strings.TrimSpace(scheduledAt) != "" {
		status = "scheduled"
	}
	message := domain.QueuedMessage{
		ID:             store.ID(),
		ConversationID: conversationID,
		Content:        content,
		Source:         firstNonEmpty(source, "web"),
		Status:         status,
		ScheduledAt:    scheduledAt,
		CreatedAt:      now,
		UpdatedAt:      now,
		Payload:        payload,
	}
	if err := s.store.UpsertQueuedMessage(message); err != nil {
		return domain.QueuedMessage{}, err
	}
	payloadEvent := map[string]any{"conversationId": conversationID, "queuedMessage": message, "timestamp": now}
	s.appendTimeline("queue.created", conversationID, "", payloadEvent)
	s.events.Publish("queue.created", payloadEvent)
	return message, nil
}

func (s *ChatService) UpdateQueuedMessage(conversationID, messageID, content, scheduledAt string, payload map[string]any) (domain.QueuedMessage, error) {
	now := store.Now()
	message, err := s.store.UpdateQueuedMessage(conversationID, messageID, func(message *domain.QueuedMessage) error {
		if message.Status != "queued" && message.Status != "scheduled" {
			return errors.New("queued message can no longer be edited")
		}
		if content != "" {
			message.Content = content
		}
		message.ScheduledAt = scheduledAt
		if scheduledAt != "" {
			message.Status = "scheduled"
		} else {
			message.Status = "queued"
		}
		if payload != nil {
			message.Payload = payload
		}
		message.UpdatedAt = now
		return nil
	})
	if err != nil {
		return domain.QueuedMessage{}, err
	}
	payloadEvent := map[string]any{"conversationId": conversationID, "queuedMessage": message, "timestamp": now}
	s.appendTimeline("queue.updated", conversationID, message.TurnID, payloadEvent)
	s.events.Publish("queue.updated", payloadEvent)
	return message, nil
}

func (s *ChatService) CancelQueuedMessage(conversationID, messageID string) (domain.QueuedMessage, error) {
	now := store.Now()
	message, err := s.store.UpdateQueuedMessage(conversationID, messageID, func(message *domain.QueuedMessage) error {
		if message.Status == "consumed" {
			return errors.New("queued message was already consumed")
		}
		message.Status = "cancelled"
		message.UpdatedAt = now
		return nil
	})
	if err != nil {
		return domain.QueuedMessage{}, err
	}
	payload := map[string]any{"conversationId": conversationID, "queuedMessage": message, "timestamp": now}
	s.appendTimeline("queue.cancelled", conversationID, message.TurnID, payload)
	s.events.Publish("queue.cancelled", payload)
	return message, nil
}

func (s *ChatService) SendQueuedMessage(conversationID, messageID string) (map[string]any, error) {
	queued, ok := s.store.QueuedMessage(conversationID, messageID)
	if !ok {
		return nil, errors.New("queued message not found")
	}
	if queued.Status != "queued" && queued.Status != "scheduled" {
		return nil, errors.New("queued message can no longer be sent")
	}
	result, err := s.Send(conversationID, queued.Content, queued.Source, queued.Payload)
	if err != nil {
		return nil, err
	}
	messages := result["messages"].([]domain.ChatMessage)
	turnID := ""
	if len(messages) > 0 {
		turnID = messages[0].TurnID
	}
	now := store.Now()
	updated, err := s.store.UpdateQueuedMessage(conversationID, messageID, func(message *domain.QueuedMessage) error {
		message.Status = "consumed"
		message.ConsumedAt = now
		message.UpdatedAt = now
		message.TurnID = turnID
		return nil
	})
	if err != nil {
		return nil, err
	}
	payload := map[string]any{"conversationId": conversationID, "queuedMessage": updated, "turnId": turnID, "timestamp": now}
	s.appendTimeline("queue.consumed", conversationID, turnID, payload)
	s.events.Publish("queue.consumed", payload)
	result["queuedMessage"] = updated
	return result, nil
}

func scheduledMessageDue(value string, now time.Time) bool {
	dueAt, ok := parseScheduledAt(value, now.Location())
	return ok && !dueAt.After(now)
}

func parseScheduledAt(value string, location *time.Location) (time.Time, bool) {
	value = strings.TrimSpace(value)
	if value == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed, true
		}
	}
	if location == nil {
		location = time.Local
	}
	for _, layout := range []string{"2006-01-02T15:04", "2006-01-02 15:04"} {
		if parsed, err := time.ParseInLocation(layout, value, location); err == nil {
			return parsed, true
		}
	}
	return time.Time{}, false
}

func (s *ChatService) appendTimeline(kind, conversationID, turnID string, payload map[string]any) {
	_, _ = s.store.AddTimelineEvent(domain.TimelineEvent{
		ConversationID: conversationID,
		TurnID:         turnID,
		Kind:           kind,
		Payload:        payload,
		CreatedAt:      store.Now(),
	})
}

func permissionRequestFromMessage(message domain.ChatMessage) domain.PermissionRequest {
	payload := copyMap(message.Payload)
	if payload == nil {
		payload = map[string]any{}
	}
	interactionType := interactiveRequestType(message.Kind, payload)
	if interactionType != "" {
		if strings.TrimSpace(stringFromAny(payload["interactionType"])) == "" {
			payload["interactionType"] = interactionType
		}
		if strings.TrimSpace(stringFromAny(payload["timelineType"])) == "" {
			payload["timelineType"] = "interactive_request"
		}
	}
	id := stringFromAny(firstAny(payload["permissionId"], payload["permission_id"], payload["id"]))
	if id == "" {
		id = message.ID
	}
	action := stringFromAny(firstAny(payload["action"], payload["question"], payload["prompt"], payload["title"], payload["message"], message.Content))
	choices := stringSliceFromAny(firstAny(payload["choices"], payload["actions"]))
	defaultChoice := stringFromAny(firstAny(payload["defaultChoice"], payload["default_choice"]))
	if len(choices) == 0 {
		switch interactionType {
		case "ask_user":
			choices = []string{"respond", "cancel"}
		case "input_form":
			choices = []string{"submit", "cancel"}
		}
	}
	if defaultChoice == "" && len(choices) > 0 {
		defaultChoice = choices[len(choices)-1]
	}
	return domain.PermissionRequest{
		ID:            id,
		TurnID:        message.TurnID,
		ToolName:      stringFromAny(firstAny(payload["toolName"], payload["tool_name"], payload["name"], interactionType)),
		Action:        action,
		Resources:     stringSliceFromAny(firstAny(payload["resources"], payload["resource"])),
		Risk:          stringFromAny(payload["risk"]),
		Choices:       choices,
		DefaultChoice: defaultChoice,
		ExpiresAt:     stringFromAny(firstAny(payload["expiresAt"], payload["expires_at"])),
		Payload:       payload,
	}
}

func isInteractiveRequestKind(kind string) bool {
	switch normalizeInteractionKind(kind) {
	case "permission", "permissions", "permission_request", "permission_requested", "approval", "approval_request", "approval_requested", "tool_permission", "tool_permission_request", "ask_user", "askuser", "user_question", "question", "input_form", "inputform", "form_request", "input_requested":
		return true
	default:
		return false
	}
}

func interactiveRequestType(kind string, payload map[string]any) string {
	if payload != nil {
		if value := normalizeInteractionKind(stringFromAny(firstAny(payload["interactionType"], payload["interaction_type"], payload["requestType"], payload["request_type"]))); value != "" {
			switch value {
			case "ask_user", "askuser", "user_question", "question":
				return "ask_user"
			case "input_form", "inputform", "form_request", "input_requested":
				return "input_form"
			case "permission", "permissions", "permission_request", "permission_requested", "approval", "approval_request", "approval_requested", "tool_permission", "tool_permission_request":
				return "permission"
			}
		}
	}
	switch normalizeInteractionKind(kind) {
	case "ask_user", "askuser", "user_question", "question":
		return "ask_user"
	case "input_form", "inputform", "form_request", "input_requested":
		return "input_form"
	case "permission", "permissions", "permission_request", "permission_requested", "approval", "approval_request", "approval_requested", "tool_permission", "tool_permission_request":
		return "permission"
	default:
		return ""
	}
}

func normalizeInteractionKind(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	value = strings.NewReplacer(".", "_", "-", "_", " ", "_", "/", "_").Replace(value)
	return value
}

func stringFromAny(value any) string {
	switch v := value.(type) {
	case string:
		return strings.TrimSpace(v)
	case fmt.Stringer:
		return strings.TrimSpace(v.String())
	default:
		if value == nil {
			return ""
		}
		return strings.TrimSpace(fmt.Sprint(value))
	}
}

func stringSliceFromAny(value any) []string {
	switch v := value.(type) {
	case []string:
		out := make([]string, 0, len(v))
		for _, item := range v {
			if trimmed := strings.TrimSpace(item); trimmed != "" {
				out = append(out, trimmed)
			}
		}
		return out
	case []any:
		out := make([]string, 0, len(v))
		for _, item := range v {
			if trimmed := stringFromAny(item); trimmed != "" {
				out = append(out, trimmed)
			}
		}
		return out
	case string:
		if strings.TrimSpace(v) == "" {
			return nil
		}
		return []string{strings.TrimSpace(v)}
	default:
		return nil
	}
}

type AgentService struct {
	store  *store.Store
	events *events.Hub
}

const (
	agentStatusUnbound             = "unbound"
	agentStatusInitializing        = "initializing"
	agentStatusIdle                = "idle"
	agentStatusPendingTurn         = "pending_turn"
	agentStatusRunning             = "running"
	agentStatusBlockedOnPermission = "blocked_on_permission"
	agentStatusCancelling          = "cancelling"
	agentStatusError               = "error"
	agentStatusClosed              = "closed"
)

func (s *AgentService) History(projectID string) []domain.AgentHistoryItem {
	projectPath := ""
	if projectID != "" {
		if project, ok := s.store.Project(projectID); ok {
			projectPath = project.Path
		}
	}
	items := scanAgentHistory(projectPath)
	sort.Slice(items, func(i, j int) bool { return items[i].UpdatedAt > items[j].UpdatedAt })
	if len(items) > 100 {
		return items[:100]
	}
	return items
}

func (s *AgentService) ImportHistory(path, agentType string) ([]domain.ChatMessage, domain.AgentHistoryItem, error) {
	item, ok := agentHistoryItemForPath(path, agentType)
	if !ok {
		return nil, domain.AgentHistoryItem{}, errors.New("agent history path is not allowed")
	}
	messages, err := parseAgentHistoryMessages(item.AgentType, item.Path)
	if err != nil {
		return nil, domain.AgentHistoryItem{}, err
	}
	if len(messages) == 0 {
		return nil, domain.AgentHistoryItem{}, errors.New("no importable messages found")
	}
	item.MessageCount = len(messages)
	return messages, item, nil
}

func (s *AgentService) Sessions(conversationID string) []domain.AgentSession {
	return s.store.AgentSessions(conversationID)
}

func (s *AgentService) Bind(conversationID, paneID, agentType string) (domain.AgentSession, error) {
	if _, ok := s.store.Conversation(conversationID); !ok {
		return domain.AgentSession{}, errors.New("conversation not found")
	}
	if strings.TrimSpace(agentType) == "" {
		agentType = "fake"
	}
	now := store.Now()
	if existing, ok := s.store.AgentSessionByConversation(conversationID); ok {
		existing.PaneID = optional(paneID)
		existing.AgentType = agentType
		existing.Status = normalizeAgentLifecycleStatusValue(existing.Status)
		if existing.Status == "" || existing.Status == agentStatusUnbound || existing.Status == agentStatusClosed {
			existing.Status = agentStatusIdle
			existing.StatusReason = ""
		}
		existing.UpdatedAt = now
		if err := s.store.UpsertAgentSession(existing); err != nil {
			return domain.AgentSession{}, err
		}
		s.publishSession("agent.session.updated", existing)
		return existing, nil
	}
	session := domain.AgentSession{
		ID:             store.ID(),
		ConversationID: conversationID,
		PaneID:         optional(paneID),
		AgentType:      agentType,
		Status:         agentStatusIdle,
		LockVersion:    0,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	if err := s.store.UpsertAgentSession(session); err != nil {
		return domain.AgentSession{}, err
	}
	s.publishSession("agent.session.bound", session)
	return session, nil
}

func (s *AgentService) Update(id, paneID, agentType, status, statusReason, providerSessionID string) (domain.AgentSession, error) {
	normalizedStatus := ""
	var statusErr error
	if strings.TrimSpace(status) != "" {
		normalizedStatus, statusErr = normalizeAgentLifecycleStatus(status)
		if statusErr != nil {
			return domain.AgentSession{}, statusErr
		}
	}
	previousStatus := ""
	statusChanged := false
	session, err := s.store.UpdateAgentSession(id, func(session *domain.AgentSession) error {
		if paneID != "" {
			session.PaneID = optional(paneID)
		}
		if agentType != "" {
			session.AgentType = agentType
		}
		if normalizedStatus != "" {
			previousStatus = normalizeAgentLifecycleStatusValue(session.Status)
			session.Status = normalizedStatus
			session.StatusReason = strings.TrimSpace(statusReason)
			statusChanged = previousStatus != normalizedStatus
			if normalizedStatus == agentStatusClosed {
				session.LockOwner = nil
				session.TurnID = nil
			}
		} else if strings.TrimSpace(statusReason) != "" {
			session.StatusReason = strings.TrimSpace(statusReason)
		}
		if strings.TrimSpace(providerSessionID) != "" {
			session.ProviderSessionID = strings.TrimSpace(providerSessionID)
		}
		session.UpdatedAt = store.Now()
		return nil
	})
	if err != nil {
		return domain.AgentSession{}, err
	}
	s.publishSession("agent.session.updated", session)
	if statusChanged {
		publishAgentLifecycleChange(s.store, s.events, session, previousStatus, session.StatusReason)
	}
	return session, nil
}

// SetConfig persists the selected model and turn controls on a session and
// announces the change so the running agent (warp) can sync it into the native
// CLI. Empty string values and nil booleans leave the corresponding field
// untouched. `source` records where the change came from ("web" or "terminal")
// so consumers can avoid echo loops.
func (s *AgentService) SetConfig(id, model, permissionMode, effort string, fastMode, planMode *bool, source string) (domain.AgentSession, error) {
	model = strings.TrimSpace(model)
	permissionMode = strings.TrimSpace(permissionMode)
	effort = strings.TrimSpace(effort)
	if source == "" {
		source = "web"
	}
	modelChanged := false
	configChanged := false
	session, err := s.store.UpdateAgentSession(id, func(session *domain.AgentSession) error {
		if model != "" && model != session.Model {
			session.Model = model
			modelChanged = true
			configChanged = true
		}
		if permissionMode != "" && permissionMode != session.PermissionMode {
			session.PermissionMode = permissionMode
			configChanged = true
		}
		if effort != "" && effort != session.Effort {
			session.Effort = effort
			configChanged = true
		}
		if fastMode != nil && *fastMode != session.FastMode {
			session.FastMode = *fastMode
			configChanged = true
		}
		if planMode != nil && *planMode != session.PlanMode {
			session.PlanMode = *planMode
			configChanged = true
		}
		session.UpdatedAt = store.Now()
		return nil
	})
	if err != nil {
		return domain.AgentSession{}, err
	}
	s.publishSession("agent.session.updated", session)
	if configChanged || modelChanged {
		paneID := ""
		if session.PaneID != nil {
			paneID = *session.PaneID
		}
		payload := map[string]any{
			"sessionId":      session.ID,
			"conversationId": session.ConversationID,
			"paneId":         paneID,
			"agentType":      session.AgentType,
			"model":          session.Model,
			"permissionMode": session.PermissionMode,
			"effort":         session.Effort,
			"fastMode":       session.FastMode,
			"planMode":       session.PlanMode,
			"source":         source,
			"timestamp":      store.Now(),
		}
		s.events.Publish("agent.config.changed", payload)
	}
	if modelChanged {
		paneID := ""
		if session.PaneID != nil {
			paneID = *session.PaneID
		}
		s.events.Publish("agent.model.changed", map[string]any{
			"sessionId":      session.ID,
			"conversationId": session.ConversationID,
			"paneId":         paneID,
			"agentType":      session.AgentType,
			"model":          session.Model,
			"source":         source,
			"timestamp":      store.Now(),
		})
	}
	return session, nil
}

func (s *AgentService) AcquireLock(id, owner, turnID string, expectedVersion *int64, providerSessionID string) (domain.AgentSession, error) {
	if strings.TrimSpace(owner) == "" {
		return domain.AgentSession{}, errors.New("lock owner is required")
	}
	now := store.Now()
	previousStatus := ""
	statusChanged := false
	providerSessionID = strings.TrimSpace(providerSessionID)
	session, err := s.store.UpdateAgentSession(id, func(session *domain.AgentSession) error {
		if expectedVersion != nil && session.LockVersion != *expectedVersion {
			return errors.New("lock version mismatch")
		}
		if session.LockOwner != nil && *session.LockOwner != owner {
			return errors.New("agent session is locked")
		}
		previousStatus = normalizeAgentLifecycleStatusValue(session.Status)
		if previousStatus == agentStatusClosed {
			return errors.New("agent session is closed")
		}
		session.LockOwner = &owner
		if turnID != "" {
			session.TurnID = &turnID
		}
		if providerSessionID != "" {
			session.ProviderSessionID = providerSessionID
		}
		session.Status = agentStatusRunning
		session.StatusReason = ""
		statusChanged = previousStatus != session.Status
		session.LockVersion++
		session.UpdatedAt = now
		return nil
	})
	if err != nil {
		return domain.AgentSession{}, err
	}
	if turnID != "" {
		turn, turnErr := s.store.UpdateAgentTurn(session.ConversationID, turnID, func(turn *domain.AgentTurn) error {
			turn.Status = "running"
			turn.ConsumerID = id
			if turn.AttemptID == "" {
				turn.AttemptID = store.ID()
			}
			if turn.ConsumedAt == "" {
				turn.ConsumedAt = now
			}
			if turn.AcceptedAt == "" {
				turn.AcceptedAt = now
			}
			if turn.InvokedAt == "" {
				turn.InvokedAt = now
			}
			if strings.TrimSpace(providerSessionID) != "" {
				turn.ProviderSessionID = providerSessionID
			}
			return nil
		})
		if turnErr == nil {
			payload := map[string]any{"conversationId": session.ConversationID, "turnId": turnID, "turn": turn, "session": session, "timestamp": now}
			appendTimelineForStore(s.store, "turn.accepted", session.ConversationID, turnID, payload)
			s.events.Publish("turn.accepted", payload)
			appendTimelineForStore(s.store, "turn.started", session.ConversationID, turnID, payload)
			s.events.Publish("turn.started", payload)
		}
	}
	s.publishSession("agent.lock.changed", session)
	if statusChanged {
		publishAgentLifecycleChange(s.store, s.events, session, previousStatus, "lock acquired")
	}
	return session, nil
}

func (s *AgentService) ReleaseLock(id, owner, status string) (domain.AgentSession, error) {
	normalizedStatus := agentStatusIdle
	var statusErr error
	if strings.TrimSpace(status) != "" {
		normalizedStatus, statusErr = normalizeAgentLifecycleStatus(status)
		if statusErr != nil {
			return domain.AgentSession{}, statusErr
		}
	}
	previousStatus := ""
	statusChanged := false
	session, err := s.store.UpdateAgentSession(id, func(session *domain.AgentSession) error {
		if owner != "" && session.LockOwner != nil && *session.LockOwner != owner {
			return errors.New("agent session is locked by another owner")
		}
		previousStatus = normalizeAgentLifecycleStatusValue(session.Status)
		session.LockOwner = nil
		session.TurnID = nil
		session.Status = normalizedStatus
		session.StatusReason = ""
		statusChanged = previousStatus != session.Status
		session.LockVersion++
		session.UpdatedAt = store.Now()
		return nil
	})
	if err != nil {
		return domain.AgentSession{}, err
	}
	s.publishSession("agent.lock.changed", session)
	if statusChanged {
		publishAgentLifecycleChange(s.store, s.events, session, previousStatus, "lock released")
	}
	return session, nil
}

func (s *AgentService) Cancel(id, owner string) (domain.AgentSession, error) {
	now := store.Now()
	previousStatus := ""
	statusChanged := false
	session, err := s.store.UpdateAgentSession(id, func(session *domain.AgentSession) error {
		previousStatus = normalizeAgentLifecycleStatusValue(session.Status)
		session.Status = agentStatusCancelling
		session.StatusReason = firstNonEmpty(strings.TrimSpace(owner), "cancel requested")
		statusChanged = previousStatus != session.Status
		session.LockVersion++
		session.UpdatedAt = now
		return nil
	})
	if err != nil {
		return domain.AgentSession{}, err
	}
	if session.TurnID != nil {
		turnID := *session.TurnID
		turn, turnErr := s.store.UpdateAgentTurn(session.ConversationID, turnID, func(turn *domain.AgentTurn) error {
			turn.Status = "cancelling"
			return nil
		})
		if turnErr == nil {
			payload := map[string]any{"conversationId": session.ConversationID, "turnId": turnID, "turn": turn, "session": session, "requestedBy": owner, "timestamp": now}
			appendTimelineForStore(s.store, "turn.cancelling", session.ConversationID, turnID, payload)
			s.events.Publish("turn.cancelling", payload)
		}
	}
	s.publishSession("agent.cancel.requested", session)
	if statusChanged {
		publishAgentLifecycleChange(s.store, s.events, session, previousStatus, "cancel requested")
	}
	return session, nil
}

func (s *AgentService) publishSession(event string, session domain.AgentSession) {
	payload := map[string]any{"conversationId": session.ConversationID, "session": session, "timestamp": store.Now()}
	turnID := ""
	if session.TurnID != nil {
		turnID = *session.TurnID
	}
	appendTimelineForStore(s.store, event, session.ConversationID, turnID, payload)
	s.events.Publish(event, payload)
}

func updateAgentLifecycleStatus(st *store.Store, hub *events.Hub, id, status, reason string, mutate func(*domain.AgentSession)) (domain.AgentSession, bool, error) {
	normalizedStatus, err := normalizeAgentLifecycleStatus(status)
	if err != nil {
		return domain.AgentSession{}, false, err
	}
	previousStatus := ""
	statusChanged := false
	session, err := st.UpdateAgentSession(id, func(session *domain.AgentSession) error {
		previousStatus = normalizeAgentLifecycleStatusValue(session.Status)
		if mutate != nil {
			mutate(session)
		}
		session.Status = normalizedStatus
		session.StatusReason = strings.TrimSpace(reason)
		if normalizedStatus == agentStatusClosed {
			session.LockOwner = nil
			session.TurnID = nil
		}
		statusChanged = previousStatus != normalizedStatus
		session.UpdatedAt = store.Now()
		return nil
	})
	if err != nil {
		return domain.AgentSession{}, false, err
	}
	payload := map[string]any{"conversationId": session.ConversationID, "session": session, "timestamp": store.Now()}
	turnID := ""
	if session.TurnID != nil {
		turnID = *session.TurnID
	}
	appendTimelineForStore(st, "agent.session.updated", session.ConversationID, turnID, payload)
	hub.Publish("agent.session.updated", payload)
	if statusChanged {
		publishAgentLifecycleChange(st, hub, session, previousStatus, reason)
	}
	return session, statusChanged, nil
}

func publishAgentLifecycleChange(st *store.Store, hub *events.Hub, session domain.AgentSession, previousStatus, reason string) {
	payload := map[string]any{
		"conversationId": session.ConversationID,
		"session":        session,
		"previousStatus": previousStatus,
		"status":         session.Status,
		"statusReason":   strings.TrimSpace(reason),
		"timestamp":      store.Now(),
	}
	if session.ProviderSessionID != "" {
		payload["providerSessionId"] = session.ProviderSessionID
	}
	turnID := ""
	if session.TurnID != nil {
		turnID = *session.TurnID
	}
	appendTimelineForStore(st, "agent.lifecycle.changed", session.ConversationID, turnID, payload)
	hub.Publish("agent.lifecycle.changed", payload)
}

func normalizeAgentLifecycleStatus(status string) (string, error) {
	normalized := normalizeAgentLifecycleStatusValue(status)
	switch normalized {
	case agentStatusUnbound, agentStatusInitializing, agentStatusIdle, agentStatusPendingTurn, agentStatusRunning, agentStatusBlockedOnPermission, agentStatusCancelling, agentStatusError, agentStatusClosed:
		return normalized, nil
	default:
		return "", fmt.Errorf("unsupported agent lifecycle status %q", status)
	}
}

func normalizeAgentLifecycleStatusValue(status string) string {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "", "ready":
		return agentStatusIdle
	case "pending", "queued":
		return agentStatusPendingTurn
	case "blocked", "permission", "waiting_permission", "waiting_for_permission":
		return agentStatusBlockedOnPermission
	case "canceled", "cancelled":
		return agentStatusCancelling
	case "failed":
		return agentStatusError
	default:
		return strings.ToLower(strings.TrimSpace(status))
	}
}

func appendTimelineForStore(st *store.Store, kind, conversationID, turnID string, payload map[string]any) {
	_, _ = st.AddTimelineEvent(domain.TimelineEvent{
		ConversationID: conversationID,
		TurnID:         turnID,
		Kind:           kind,
		Payload:        payload,
		CreatedAt:      store.Now(),
	})
}

func scanAgentHistory(projectPath string) []domain.AgentHistoryItem {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return nil
	}
	projectPath = cleanOptionalPath(projectPath)
	items := []domain.AgentHistoryItem{}
	if projectPath != "" {
		encoded := encodeAgentProjectPath(projectPath)
		items = append(items, scanAgentHistoryDir("claude", filepath.Join(home, ".claude", "projects", encoded), []string{".jsonl"}, projectPath)...)
		items = append(items, scanAgentHistoryDir("qwen", filepath.Join(home, ".qwen", "projects", encoded, "chats"), []string{".jsonl"}, projectPath)...)
		if slug := geminiProjectSlugForPath(home, projectPath); slug != "" {
			items = append(items, scanAgentHistoryDir("gemini", filepath.Join(home, ".gemini", "tmp", slug, "chats"), []string{".json"}, projectPath)...)
		}
	} else {
		items = append(items, scanAgentHistoryDir("claude", filepath.Join(home, ".claude", "projects"), []string{".jsonl"}, "")...)
		items = append(items, scanAgentHistoryDir("qwen", filepath.Join(home, ".qwen", "projects"), []string{".jsonl"}, "")...)
		items = append(items, scanAgentHistoryDir("gemini", filepath.Join(home, ".gemini", "tmp"), []string{".json"}, "")...)
	}
	items = append(items, scanCodexHistory(filepath.Join(home, ".codex", "sessions"), projectPath)...)
	return items
}

func scanAgentHistoryDir(agentType, root string, extensions []string, projectPath string) []domain.AgentHistoryItem {
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return nil
	}
	allowed := map[string]bool{}
	for _, ext := range extensions {
		allowed[strings.ToLower(ext)] = true
	}
	items := []domain.AgentHistoryItem{}
	_ = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !allowed[strings.ToLower(filepath.Ext(path))] {
			return nil
		}
		if item, ok := agentHistoryItem(agentType, path, projectPath); ok {
			items = append(items, item)
		}
		return nil
	})
	return items
}

func scanCodexHistory(root, projectPath string) []domain.AgentHistoryItem {
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return nil
	}
	items := []domain.AgentHistoryItem{}
	_ = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || strings.ToLower(filepath.Ext(path)) != ".jsonl" {
			return nil
		}
		cwd := codexHistoryCWD(path)
		if projectPath != "" && cwd != "" && !samePath(cwd, projectPath) {
			return nil
		}
		if projectPath != "" && cwd == "" {
			return nil
		}
		if item, ok := agentHistoryItem("codex", path, cwd); ok {
			items = append(items, item)
		}
		return nil
	})
	return items
}

func agentHistoryItemForPath(path, agentType string) (domain.AgentHistoryItem, bool) {
	abs, err := filepath.Abs(path)
	if err != nil || !isAllowedAgentHistoryPath(abs) {
		return domain.AgentHistoryItem{}, false
	}
	return agentHistoryItem(firstNonEmpty(agentType, inferAgentTypeFromHistoryPath(abs)), abs, "")
}

func agentHistoryItem(agentType, path, projectPath string) (domain.AgentHistoryItem, bool) {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return domain.AgentHistoryItem{}, false
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return domain.AgentHistoryItem{}, false
	}
	updatedAt := info.ModTime().UTC().Format(time.RFC3339Nano)
	return domain.AgentHistoryItem{
		ID:           base64.RawURLEncoding.EncodeToString([]byte(agentType + "\x00" + abs)),
		AgentType:    agentType,
		Path:         abs,
		Title:        strings.TrimSuffix(filepath.Base(abs), filepath.Ext(abs)),
		UpdatedAt:    updatedAt,
		MessageCount: countHistoryMessages(abs),
		ProjectPath:  projectPath,
	}, true
}

func isAllowedAgentHistoryPath(path string) bool {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return false
	}
	roots := []string{
		filepath.Join(home, ".claude", "projects"),
		filepath.Join(home, ".codex", "sessions"),
		filepath.Join(home, ".qwen", "projects"),
		filepath.Join(home, ".gemini", "tmp"),
	}
	for _, root := range roots {
		if pathWithin(path, root) {
			return true
		}
	}
	return false
}

func parseAgentHistoryMessages(agentType, path string) ([]domain.ChatMessage, error) {
	if strings.EqualFold(filepath.Ext(path), ".json") {
		return parseJsonAgentHistory(agentType, path)
	}
	return parseJsonlAgentHistory(agentType, path)
}

func parseJsonlAgentHistory(agentType, path string) ([]domain.ChatMessage, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	out := []domain.ChatMessage{}
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64*1024), 2*1024*1024)
	for scanner.Scan() {
		var record map[string]any
		if err := json.Unmarshal(scanner.Bytes(), &record); err != nil {
			continue
		}
		out = append(out, messagesFromHistoryRecord(agentType, record)...)
		if len(out) >= 500 {
			break
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func parseJsonAgentHistory(agentType, path string) ([]domain.ChatMessage, error) {
	bytes, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var parsed any
	if err := json.Unmarshal(bytes, &parsed); err != nil {
		return nil, err
	}
	records, ok := parsed.([]any)
	if !ok {
		if obj, ok := parsed.(map[string]any); ok {
			records, _ = obj["messages"].([]any)
		}
	}
	out := []domain.ChatMessage{}
	for _, item := range records {
		if record, ok := item.(map[string]any); ok {
			out = append(out, messagesFromHistoryRecord(agentType, record)...)
		}
		if len(out) >= 500 {
			break
		}
	}
	return out, nil
}

func messagesFromHistoryRecord(agentType string, record map[string]any) []domain.ChatMessage {
	switch agentType {
	case "claude":
		return claudeHistoryMessages(record)
	case "codex":
		return codexHistoryMessages(record)
	case "qwen":
		return qwenHistoryMessages(record)
	case "gemini":
		return geminiHistoryMessages(record)
	default:
		return genericHistoryMessages(record)
	}
}

func claudeHistoryMessages(record map[string]any) []domain.ChatMessage {
	msg, _ := record["message"].(map[string]any)
	content := msg["content"]
	switch record["type"] {
	case "user":
		if text := historyText(content); text != "" {
			return []domain.ChatMessage{{Role: "user", Content: text}}
		}
	case "assistant":
		if text := historyText(content); text != "" {
			return []domain.ChatMessage{{Role: "assistant", Content: text, Source: "agent"}}
		}
	}
	return nil
}

func codexHistoryMessages(record map[string]any) []domain.ChatMessage {
	payload, _ := record["payload"].(map[string]any)
	if record["type"] == "event_msg" {
		switch payload["type"] {
		case "user_message":
			if text := historyText(firstAny(payload["message"], payload["text"], payload["content"])); text != "" {
				return []domain.ChatMessage{{Role: "user", Content: text}}
			}
		case "agent_message", "agent_message_delta", "assistant_message", "assistant_message_delta":
			if text := historyText(firstAny(payload["message"], payload["text"], payload["content"], payload["delta"])); text != "" {
				return []domain.ChatMessage{{Role: "assistant", Content: text, Source: "agent"}}
			}
		}
	}
	if record["type"] == "response_item" && payload["type"] == "message" {
		role := fmt.Sprint(payload["role"])
		if role == "developer" {
			return nil
		}
		if text := historyText(payload["content"]); text != "" {
			if role != "user" {
				role = "assistant"
			}
			source := "terminal"
			if role == "assistant" {
				source = "agent"
			}
			return []domain.ChatMessage{{Role: role, Content: text, Source: source}}
		}
	}
	return nil
}

func qwenHistoryMessages(record map[string]any) []domain.ChatMessage {
	msg, _ := record["message"].(map[string]any)
	role := fmt.Sprint(firstAny(record["type"], msg["role"]))
	text := historyText(msg["parts"])
	if text == "" {
		return nil
	}
	if role == "user" {
		return []domain.ChatMessage{{Role: "user", Content: text}}
	}
	return []domain.ChatMessage{{Role: "assistant", Content: text, Source: "agent"}}
}

func geminiHistoryMessages(record map[string]any) []domain.ChatMessage {
	role := fmt.Sprint(firstAny(record["type"], record["role"]))
	text := historyText(record["content"])
	if text == "" {
		return nil
	}
	if role == "user" {
		return []domain.ChatMessage{{Role: "user", Content: text}}
	}
	return []domain.ChatMessage{{Role: "assistant", Content: text, Source: "agent"}}
}

func genericHistoryMessages(record map[string]any) []domain.ChatMessage {
	if text := historyText(firstAny(record["content"], record["message"], record["text"])); text != "" {
		return []domain.ChatMessage{{Role: "assistant", Content: text, Source: "agent"}}
	}
	return nil
}

func historyText(value any) string {
	switch v := value.(type) {
	case string:
		return strings.TrimSpace(v)
	case []any:
		parts := []string{}
		for _, item := range v {
			if text := historyText(item); text != "" {
				parts = append(parts, text)
			}
		}
		return strings.Join(parts, "\n")
	case map[string]any:
		return historyText(firstAny(v["text"], v["message"], v["delta"], v["content"], v["thinking"]))
	default:
		return ""
	}
}

func countHistoryMessages(path string) int {
	messages, err := parseAgentHistoryMessages(inferAgentTypeFromHistoryPath(path), path)
	if err != nil {
		return 0
	}
	return len(messages)
}

func codexHistoryCWD(path string) string {
	file, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64*1024), 512*1024)
	for scanner.Scan() {
		var record map[string]any
		if err := json.Unmarshal(scanner.Bytes(), &record); err != nil {
			continue
		}
		if record["type"] == "session_meta" {
			return cleanOptionalPath(fmt.Sprint(record["cwd"]))
		}
	}
	return ""
}

func geminiProjectSlugForPath(home, projectPath string) string {
	bytes, err := os.ReadFile(filepath.Join(home, ".gemini", "projects.json"))
	if err != nil {
		return ""
	}
	var parsed struct {
		Projects map[string]string `json:"projects"`
	}
	if err := json.Unmarshal(bytes, &parsed); err != nil {
		return ""
	}
	for path, slug := range parsed.Projects {
		if samePath(path, projectPath) {
			return slug
		}
	}
	return ""
}

func inferAgentTypeFromHistoryPath(path string) string {
	normalized := strings.ToLower(filepath.ToSlash(path))
	switch {
	case strings.Contains(normalized, "/.claude/"):
		return "claude"
	case strings.Contains(normalized, "/.codex/"):
		return "codex"
	case strings.Contains(normalized, "/.qwen/"):
		return "qwen"
	case strings.Contains(normalized, "/.gemini/"):
		return "gemini"
	default:
		return "agent"
	}
}

func encodeAgentProjectPath(path string) string {
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = path
	}
	var builder strings.Builder
	for _, char := range abs {
		if (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || (char >= '0' && char <= '9') {
			builder.WriteRune(char)
		} else {
			builder.WriteByte('-')
		}
	}
	return builder.String()
}

func cleanOptionalPath(path string) string {
	if path == "" || path == "<nil>" {
		return ""
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return path
	}
	return abs
}

func pathWithin(path, root string) bool {
	absPath, err := filepath.Abs(path)
	if err != nil {
		return false
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return false
	}
	if samePath(absPath, absRoot) {
		return true
	}
	rel, err := filepath.Rel(absRoot, absPath)
	return err == nil && rel != "." && !strings.HasPrefix(rel, "..") && !filepath.IsAbs(rel)
}

func firstAny(values ...any) any {
	for _, value := range values {
		if value == nil {
			continue
		}
		if text, ok := value.(string); ok && text == "" {
			continue
		}
		return value
	}
	return nil
}

func projectRoot(st *store.Store, projectID, worktreeID string) (string, error) {
	if worktreeID != "" {
		tree, ok := st.Worktree(worktreeID)
		if !ok {
			return "", errors.New("worktree not found")
		}
		return tree.Path, nil
	}
	project, ok := st.Project(projectID)
	if !ok {
		return "", errors.New("project not found")
	}
	return project.Path, nil
}

func safeJoin(root, rel string) (string, error) {
	if filepath.IsAbs(rel) || strings.Contains(rel, "\x00") {
		return "", errors.New("invalid relative path")
	}
	clean := filepath.Clean(rel)
	if clean == "." {
		clean = ""
	}
	target := filepath.Join(root, clean)
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	absTarget, err := filepath.Abs(target)
	if err != nil {
		return "", err
	}
	if absTarget != absRoot && !strings.HasPrefix(absTarget, absRoot+string(filepath.Separator)) {
		return "", errors.New("path escapes project root")
	}
	return absTarget, nil
}

func runShell(ctx context.Context, shell, cwd, command string) (string, error) {
	args := []string{"-lc", command}
	if strings.HasSuffix(strings.ToLower(shell), "cmd.exe") {
		args = []string{"/C", command}
	}
	cmd := exec.CommandContext(ctx, shell, args...)
	cmd.Dir = cwd
	output, err := cmd.CombinedOutput()
	return string(output), err
}

func shellArgs(shell string) []string {
	if strings.HasSuffix(strings.ToLower(shell), "cmd.exe") {
		return nil
	}
	return []string{"-l"}
}

func terminalEnv(paneID string) []string {
	env := os.Environ()
	path := os.Getenv("PATH")
	for _, extra := range []string{
		filepath.Join(os.Getenv("HOME"), ".opencode", "bin"),
		filepath.Join(os.Getenv("HOME"), ".local", "bin"),
		"/opt/homebrew/bin",
		"/usr/local/bin",
	} {
		if extra != "" && !strings.Contains(path, extra) {
			path = extra + string(os.PathListSeparator) + path
		}
	}
	wrapperDir, err := ensureTerminalWrappers()
	if err == nil && wrapperDir != "" {
		path = wrapperDir + string(os.PathListSeparator) + path
	}
	env = upsertEnv(env, "PATH", path)
	env = upsertEnv(env, "TERM", "xterm-256color")
	env = upsertEnv(env, "COLORTERM", "truecolor")
	env = upsertEnv(env, "EVCOD_TERMINAL", "1")
	if paneID != "" {
		env = upsertEnv(env, "EVCOD_PANE_ID", paneID)
	}
	env = upsertEnv(env, "EVCOD_CORE_URL", firstNonEmpty(os.Getenv("EVCOD_CORE_URL"), "http://127.0.0.1:4865"))
	if key := os.Getenv("EVCOD_API_KEY"); key != "" {
		env = upsertEnv(env, "EVCOD_API_KEY", key)
	}
	return env
}

func ensureTerminalWrappers() (string, error) {
	dir := filepath.Join(os.TempDir(), "evcod-terminal-bin")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	opencode, err := exec.LookPath("opencode")
	if err != nil {
		opencode = filepath.Join(os.Getenv("HOME"), ".opencode", "bin", "opencode")
	}
	wrapper := fmt.Sprintf("#!/usr/bin/env sh\nexec %q \"$@\"\n", opencode)
	if err := os.WriteFile(filepath.Join(dir, "openccode"), []byte(wrapper), 0o755); err != nil {
		return "", err
	}
	if err := writeEvcodWarpWrapper(dir); err != nil {
		return "", err
	}
	return dir, nil
}

func writeEvcodWarpWrapper(dir string) error {
	if existing, err := exec.LookPath("evcod-warp"); err == nil {
		if runtime.GOOS == "windows" {
			wrapper := fmt.Sprintf("@echo off\r\n%q %%*\r\n", existing)
			return os.WriteFile(filepath.Join(dir, "evcod-warp.cmd"), []byte(wrapper), 0o755)
		}
		wrapper := fmt.Sprintf("#!/usr/bin/env sh\nexec %q \"$@\"\n", existing)
		return os.WriteFile(filepath.Join(dir, "evcod-warp"), []byte(wrapper), 0o755)
	}
	candidate := findWarpScript()
	if candidate == "" {
		return nil
	}
	if runtime.GOOS == "windows" {
		wrapper := fmt.Sprintf("@echo off\r\nnode %q %%*\r\n", candidate)
		return os.WriteFile(filepath.Join(dir, "evcod-warp.cmd"), []byte(wrapper), 0o755)
	}
	wrapper := fmt.Sprintf("#!/usr/bin/env sh\nexec node %q \"$@\"\n", candidate)
	return os.WriteFile(filepath.Join(dir, "evcod-warp"), []byte(wrapper), 0o755)
}

// findWarpScript locates evcod_warp/bin/evcod-warp.js by walking up from both the
// working directory and the executable's directory, so the agent wrapper resolves
// no matter where the core was launched from.
func findWarpScript() string {
	starts := []string{}
	if cwd, err := os.Getwd(); err == nil {
		starts = append(starts, cwd)
	}
	if exe, err := os.Executable(); err == nil {
		starts = append(starts, filepath.Dir(exe))
	}
	for _, start := range starts {
		dir := start
		for i := 0; i < 6; i++ {
			candidate := filepath.Join(dir, "evcod_warp", "bin", "evcod-warp.js")
			if _, err := os.Stat(candidate); err == nil {
				return candidate
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
			dir = parent
		}
	}
	return ""
}

func upsertEnv(env []string, key, value string) []string {
	prefix := key + "="
	for i, item := range env {
		if strings.HasPrefix(item, prefix) {
			env[i] = prefix + value
			return env
		}
	}
	return append(env, prefix+value)
}

func runGit(cwd string, args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = cwd
	output, err := cmd.CombinedOutput()
	if err != nil {
		return string(output), fmt.Errorf("%s", strings.TrimSpace(string(output)))
	}
	return string(output), nil
}

func gitBranch(cwd string) *string {
	output, err := runGit(cwd, "branch", "--show-current")
	if err != nil {
		return nil
	}
	value := strings.TrimSpace(output)
	if value == "" {
		return nil
	}
	return &value
}

func gitStatusMap(root string) map[string]string {
	output, err := runGit(root, "status", "--porcelain=v1", "--untracked-files=all")
	if err != nil {
		return map[string]string{}
	}
	out := map[string]string{}
	for _, line := range strings.Split(output, "\n") {
		if len(line) >= 4 {
			out[line[3:]] = statusLabel(string(line[0]), string(line[1]))
		}
	}
	return out
}

type gitPathStatus struct {
	index    string
	worktree string
	status   string
}

func gitStatusForPath(root, path string) gitPathStatus {
	output, err := runGit(root, "status", "--porcelain=v1", "--untracked-files=all", "--", path)
	if err != nil {
		return gitPathStatus{index: " ", worktree: " ", status: "modified"}
	}
	for _, line := range strings.Split(output, "\n") {
		if len(line) < 4 || strings.HasPrefix(line, "## ") {
			continue
		}
		idx, wt := string(line[0]), string(line[1])
		itemPath := strings.TrimSpace(line[3:])
		if strings.Contains(itemPath, " -> ") {
			parts := strings.Split(itemPath, " -> ")
			itemPath = parts[len(parts)-1]
		}
		if itemPath == path {
			return gitPathStatus{index: idx, worktree: wt, status: statusLabel(idx, wt)}
		}
	}
	return gitPathStatus{index: " ", worktree: " ", status: "modified"}
}

func previewInfoForPath(path string) (kind, language, extension string) {
	extension = strings.ToLower(filepath.Ext(path))
	name := strings.ToLower(filepath.Base(path))
	if _, ok := supportedImageExt[extension]; ok {
		return "image", "", extension
	}
	if language, ok := supportedTextNames[name]; ok {
		return "text", language, extension
	}
	if language, ok := supportedTextExt[extension]; ok {
		return "text", language, extension
	}
	return "unsupported", "", extension
}

func imageMimeForPath(path string) string {
	ext := strings.ToLower(filepath.Ext(path))
	if value := supportedImageExt[ext]; value != "" {
		return value
	}
	if value := mime.TypeByExtension(ext); value != "" {
		return value
	}
	return "application/octet-stream"
}

func readPrefix(path string, limit int64) ([]byte, bool, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, false, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, false, err
	}
	tooLarge := int64(len(data)) > limit
	if tooLarge {
		data = data[:limit]
	}
	return data, tooLarge, nil
}

func trimValidUTF8(data []byte) []byte {
	for len(data) > 0 && !utf8.Valid(data) {
		data = data[:len(data)-1]
	}
	return data
}

func gitDiffSideText(root, path string, staged, original bool, status gitPathStatus) (string, string, error) {
	if staged {
		if original {
			if status.index == "A" || status.index == "?" {
				return "", "", nil
			}
			return gitBlobText(root, "HEAD:"+path)
		}
		if status.index == "D" {
			return "", "", nil
		}
		return gitBlobText(root, ":"+path)
	}
	if original {
		if status.index == "?" {
			return "", "", nil
		}
		return gitBlobText(root, ":"+path)
	}
	if status.worktree == "D" {
		return "", "", nil
	}
	return worktreeText(root, path)
}

func gitBlobText(root, spec string) (string, string, error) {
	output, err := runGit(root, "show", spec)
	if err != nil {
		return "", "", err
	}
	return textFromBytes([]byte(output), diffContentTextLimit)
}

func worktreeText(root, path string) (string, string, error) {
	target, err := safeJoin(root, path)
	if err != nil {
		return "", "", err
	}
	info, err := os.Stat(target)
	if err != nil {
		if os.IsNotExist(err) {
			return "", "", nil
		}
		return "", "", err
	}
	if info.Size() > diffContentTextLimit {
		return "", "too-large", nil
	}
	data, err := os.ReadFile(target)
	if err != nil {
		return "", "", err
	}
	return textFromBytes(data, diffContentTextLimit)
}

func textFromBytes(data []byte, limit int64) (string, string, error) {
	if int64(len(data)) > limit {
		return "", "too-large", nil
	}
	if bytes.Contains(data, []byte{0}) || !utf8.Valid(data) {
		return "", "binary", nil
	}
	return string(data), "", nil
}

func diffOriginalLabel(path string, staged bool) string {
	if staged {
		return "HEAD/" + path
	}
	return "Index/" + path
}

func diffModifiedLabel(path string, staged bool) string {
	if staged {
		return "Index/" + path
	}
	return "Working Tree/" + path
}

func parseBranchLine(line string) (string, int, int) {
	value := strings.TrimPrefix(line, "## ")
	branch := strings.Split(value, "...")[0]
	ahead, behind := 0, 0
	if start := strings.Index(value, "["); start >= 0 {
		meta := strings.Trim(value[start:], "[]")
		for _, part := range strings.Split(meta, ",") {
			part = strings.TrimSpace(part)
			if strings.HasPrefix(part, "ahead ") {
				ahead, _ = strconv.Atoi(strings.TrimPrefix(part, "ahead "))
			}
			if strings.HasPrefix(part, "behind ") {
				behind, _ = strconv.Atoi(strings.TrimPrefix(part, "behind "))
			}
		}
	}
	return branch, ahead, behind
}

func statusLabel(index, worktree string) string {
	switch {
	case index == "?" || worktree == "?":
		return "untracked"
	case index == "A" || worktree == "A":
		return "added"
	case index == "D" || worktree == "D":
		return "deleted"
	case index == "R" || worktree == "R":
		return "renamed"
	default:
		return "modified"
	}
}

func optional(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func isRetryableTurnStatus(status string) bool {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "failed", "error", "cancelled", "canceled", "rejected":
		return true
	default:
		return false
	}
}

func copyMap(value map[string]any) map[string]any {
	if value == nil {
		return nil
	}
	out := make(map[string]any, len(value))
	for key, item := range value {
		out[key] = item
	}
	return out
}

func slash(path string) string {
	return filepath.ToSlash(path)
}

func relativePath(root, path string) string {
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return filepath.Base(path)
	}
	return rel
}

func displayName(path string) string {
	if path == "" || path == string(filepath.Separator) {
		return path
	}
	return filepath.Base(path)
}

func retryFileOperation(operation func() error) error {
	var err error
	for attempt := 0; attempt < 5; attempt++ {
		err = operation()
		if err == nil {
			return nil
		}
		if !isTransientFileError(err) {
			return err
		}
		time.Sleep(time.Duration(25*(attempt+1)) * time.Millisecond)
	}
	return err
}

func isTransientFileError(err error) bool {
	if err == nil || runtime.GOOS != "windows" {
		return false
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "being used by another process") ||
		strings.Contains(message, "access is denied") ||
		strings.Contains(message, "sharing violation")
}

type parsedGitWorktree struct {
	path   string
	branch string
}

func parseGitWorktreeList(output string) []parsedGitWorktree {
	items := []parsedGitWorktree{}
	current := parsedGitWorktree{}
	flush := func() {
		if current.path != "" {
			items = append(items, current)
			current = parsedGitWorktree{}
		}
	}
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			flush()
			continue
		}
		if strings.HasPrefix(line, "worktree ") {
			flush()
			current.path = strings.TrimSpace(strings.TrimPrefix(line, "worktree "))
			continue
		}
		if strings.HasPrefix(line, "branch ") {
			ref := strings.TrimSpace(strings.TrimPrefix(line, "branch "))
			current.branch = strings.TrimPrefix(ref, "refs/heads/")
		}
	}
	flush()
	return items
}

func samePath(a, b string) bool {
	left, err := filepath.Abs(a)
	if err == nil {
		a = left
	}
	right, err := filepath.Abs(b)
	if err == nil {
		b = right
	}
	if runtime.GOOS == "windows" {
		return strings.EqualFold(filepath.Clean(a), filepath.Clean(b))
	}
	return filepath.Clean(a) == filepath.Clean(b)
}
