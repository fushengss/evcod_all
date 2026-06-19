package api

import (
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/gorilla/websocket"

	"evcod/core/internal/config"
	"evcod/core/internal/domain"
	"evcod/core/internal/events"
	"evcod/core/internal/services"
)

type Router struct {
	services *services.Services
	cfg      config.Config
	mux      *http.ServeMux
	upgrader websocket.Upgrader
}

func NewRouter(services *services.Services, cfg config.Config) http.Handler {
	r := &Router{
		services: services,
		cfg:      cfg,
		mux:      http.NewServeMux(),
		upgrader: websocket.Upgrader{CheckOrigin: func(req *http.Request) bool { return allowedWebsocketOrigin(req) }},
	}
	r.routes()
	return r
}

func (r *Router) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	enableCORS(w)
	if req.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.serveWebUI(w, req) {
		return
	}
	auth := r.authenticate(req)
	if !auth.Valid {
		writeError(w, http.StatusUnauthorized, "unauthorized", "missing or invalid API key")
		return
	}
	if !hasRequiredScope(req, auth) {
		writeError(w, http.StatusForbidden, "forbidden", "token scope does not allow this operation")
		return
	}
	r.mux.ServeHTTP(w, req)
}

func (r *Router) routes() {
	r.mux.HandleFunc("/api/system", r.system)
	r.mux.HandleFunc("/api/settings/runtime", r.runtimeSettings)
	r.mux.HandleFunc("/api/host/overview", r.hostOverview)
	r.mux.HandleFunc("/api/host/performance", r.hostPerformance)
	r.mux.HandleFunc("/api/host/history", r.hostHistory)
	r.mux.HandleFunc("/api/host/interfaces", r.hostInterfaces)
	r.mux.HandleFunc("/api/host/processes", r.hostProcesses)
	r.mux.HandleFunc("/api/host/ports", r.hostPorts)
	r.mux.HandleFunc("/api/host/files/list", r.hostFilesList)
	r.mux.HandleFunc("/api/audit/logs", r.auditLogs)
	r.mux.HandleFunc("/api/tokens", r.tokens)
	r.mux.HandleFunc("/api/tokens/", r.tokenByID)
	r.mux.HandleFunc("/api/projects", r.projects)
	r.mux.HandleFunc("/api/projects/", r.projectByID)
	r.mux.HandleFunc("/api/worktrees", r.worktrees)
	r.mux.HandleFunc("/api/worktrees/refresh", r.refreshWorktrees)
	r.mux.HandleFunc("/api/worktrees/", r.worktreeByID)
	r.mux.HandleFunc("/api/workspace/tabs", r.workspaceTabs)
	r.mux.HandleFunc("/api/workspace/tabs/", r.workspaceTabByID)
	r.mux.HandleFunc("/api/files/list", r.filesList)
	r.mux.HandleFunc("/api/files/read", r.fileRead)
	r.mux.HandleFunc("/api/files/write", r.fileWrite)
	r.mux.HandleFunc("/api/files/search", r.fileSearch)
	r.mux.HandleFunc("/api/files/browse-directories", r.browseDirectories)
	r.mux.HandleFunc("/api/files/create", r.fileCreate)
	r.mux.HandleFunc("/api/files/mkdir", r.fileMkdir)
	r.mux.HandleFunc("/api/files/rename", r.fileRename)
	r.mux.HandleFunc("/api/files/delete", r.fileDelete)
	r.mux.HandleFunc("/api/git/status", r.gitStatus)
	r.mux.HandleFunc("/api/git/diff", r.gitDiff)
	r.mux.HandleFunc("/api/git/diff-content", r.gitDiffContent)
	r.mux.HandleFunc("/api/git/log", r.gitLog)
	r.mux.HandleFunc("/api/git/branches", r.gitBranches)
	r.mux.HandleFunc("/api/git/checkout", r.gitCheckout)
	r.mux.HandleFunc("/api/git/branch", r.gitBranch)
	r.mux.HandleFunc("/api/git/stage", r.gitStage)
	r.mux.HandleFunc("/api/git/unstage", r.gitUnstage)
	r.mux.HandleFunc("/api/git/discard", r.gitDiscard)
	r.mux.HandleFunc("/api/git/commit", r.gitCommit)
	r.mux.HandleFunc("/api/git/pull", r.gitPull)
	r.mux.HandleFunc("/api/git/push", r.gitPush)
	r.mux.HandleFunc("/api/git/stash", r.gitStash)
	r.mux.HandleFunc("/api/git/stash/apply", r.gitStashApply)
	r.mux.HandleFunc("/api/terminal/panes", r.terminalPanes)
	r.mux.HandleFunc("/api/terminal/panes/", r.terminalPaneByID)
	r.mux.HandleFunc("/api/agent/catalog", r.agentCatalog)
	r.mux.HandleFunc("/api/agent/history", r.agentHistory)
	r.mux.HandleFunc("/api/agent/history/import", r.agentHistoryImport)
	r.mux.HandleFunc("/api/agent/launch", r.agentLaunch)
	r.mux.HandleFunc("/api/agent/sessions", r.agentSessions)
	r.mux.HandleFunc("/api/agent/sessions/", r.agentSessionByID)
	r.mux.HandleFunc("/api/conversations", r.conversations)
	r.mux.HandleFunc("/api/conversations/", r.conversationByID)
	r.mux.HandleFunc("/ws/rpc", r.websocket)
	r.mux.HandleFunc("/ws/relay", r.relayWebsocket)
}

func (r *Router) serveWebUI(w http.ResponseWriter, req *http.Request) bool {
	webUIDir := strings.TrimSpace(r.cfg.WebUIDir)
	if webUIDir == "" || (req.Method != http.MethodGet && req.Method != http.MethodHead) {
		return false
	}
	path := req.URL.Path
	if path == "/api" || strings.HasPrefix(path, "/api/") || path == "/ws" || strings.HasPrefix(path, "/ws/") {
		return false
	}
	root, err := filepath.Abs(webUIDir)
	if err != nil {
		return false
	}
	clean := filepath.Clean(strings.TrimPrefix(path, "/"))
	if clean == "." || clean == string(filepath.Separator) {
		clean = "index.html"
	}
	target := filepath.Join(root, clean)
	targetAbs, err := filepath.Abs(target)
	if err != nil || !isInsidePath(root, targetAbs) {
		http.NotFound(w, req)
		return true
	}
	info, err := os.Stat(targetAbs)
	if err != nil || info.IsDir() {
		targetAbs = filepath.Join(root, "index.html")
	}
	http.ServeFile(w, req, targetAbs)
	return true
}

func isInsidePath(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

func (r *Router) authorized(req *http.Request) bool {
	return r.authenticate(req).Valid
}

func (r *Router) authenticate(req *http.Request) domain.TokenAuth {
	return r.services.Keys.Authenticate(requestToken(req))
}

func bearerToken(req *http.Request) string {
	return strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")
}

func requestToken(req *http.Request) string {
	token := bearerToken(req)
	if token == "" {
		token = websocketSubprotocolToken(req)
	}
	if token == "" {
		token = req.URL.Query().Get("token")
	}
	return token
}

func websocketSubprotocolToken(req *http.Request) string {
	for _, item := range websocketSubprotocols(req) {
		if token, ok := strings.CutPrefix(item, "paseo.bearer."); ok {
			return token
		}
	}
	return ""
}

func websocketSubprotocols(req *http.Request) []string {
	var out []string
	for _, header := range req.Header.Values("Sec-WebSocket-Protocol") {
		for _, item := range strings.Split(header, ",") {
			item = strings.TrimSpace(item)
			if item != "" {
				out = append(out, item)
			}
		}
	}
	return out
}

func websocketResponseHeader(req *http.Request) http.Header {
	for _, item := range websocketSubprotocols(req) {
		if strings.HasPrefix(item, "paseo.bearer.") {
			header := http.Header{}
			header.Set("Sec-WebSocket-Protocol", item)
			return header
		}
	}
	return nil
}

func allowedWebsocketOrigin(req *http.Request) bool {
	origin := strings.TrimSpace(req.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	originURL, err := url.Parse(origin)
	if err != nil || originURL.Host == "" {
		return false
	}
	originHost := hostnameOnly(originURL.Host)
	requestHost := hostnameOnly(req.Host)
	if originHost == "" || requestHost == "" {
		return false
	}
	if strings.EqualFold(originHost, requestHost) {
		return true
	}
	return isLoopbackHost(originHost) && isLoopbackHost(requestHost)
}

func hostnameOnly(value string) string {
	host, _, err := net.SplitHostPort(value)
	if err == nil {
		return strings.Trim(host, "[]")
	}
	return strings.Trim(value, "[]")
}

func isLoopbackHost(host string) bool {
	host = strings.ToLower(strings.Trim(host, "[]"))
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func hasRequiredScope(req *http.Request, auth domain.TokenAuth) bool {
	scope := requiredScope(req)
	if scope == "" {
		return true
	}
	return tokenHasScope(auth, scope)
}

func requiredScope(req *http.Request) string {
	path := req.URL.Path
	if req.Method == http.MethodGet {
		if path == "/api/audit/logs" || strings.HasPrefix(path, "/api/tokens") {
			return "admin"
		}
		return "read-only"
	}
	switch {
	case strings.HasPrefix(path, "/api/tokens"):
		return "admin"
	case strings.HasPrefix(path, "/api/files/write"),
		strings.HasPrefix(path, "/api/files/create"),
		strings.HasPrefix(path, "/api/files/mkdir"),
		strings.HasPrefix(path, "/api/files/rename"),
		strings.HasPrefix(path, "/api/files/delete"):
		return "files:write"
	case strings.HasPrefix(path, "/api/git/"):
		return "git:write"
	case strings.HasPrefix(path, "/api/terminal/panes"):
		return "terminal"
	case strings.HasPrefix(path, "/api/agent/"):
		return "agent:run"
	case strings.Contains(path, "/permissions/") && strings.HasSuffix(path, "/respond"):
		return "permission:approve"
	case strings.Contains(path, "/queue") || strings.HasSuffix(path, "/messages"):
		return "chat:send"
	case strings.HasPrefix(path, "/api/projects"),
		strings.HasPrefix(path, "/api/worktrees"),
		strings.HasPrefix(path, "/api/workspace/tabs"):
		return "admin"
	default:
		return "admin"
	}
}

func tokenHasScope(auth domain.TokenAuth, required string) bool {
	for _, scope := range auth.Scopes {
		if scope == "admin" || scope == required {
			return true
		}
		if required == "read-only" && scope != "" {
			return true
		}
	}
	return false
}

func localCoreURL(bind string) string {
	host, port, err := net.SplitHostPort(bind)
	if err != nil {
		return "http://" + bind
	}
	host = strings.Trim(host, "[]")
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return "http://" + host + ":" + port
}

func (r *Router) capabilities() map[string]bool {
	return map[string]bool{
		"terminal": true, "files": true, "fileManagement": true, "filePreview": true,
		"projects": true, "worktrees": true, "workspaceTabs": true, "git": true,
		"gitHistory": true, "gitBranching": true, "gitStash": true, "conversations": true,
		"websocketRpc": true, "websocketRelay": true, "agentCatalog": true,
		"hostMonitoring": true, "hostHistory": true, "hostFiles": true,
		"hostProcesses": true, "hostPorts": true, "auditLog": true, "tokenScopes": true, "portForwarding": false,
	}
}

func (r *Router) system(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	writeJSON(w, map[string]any{
		"name":            "evcod-core-go",
		"version":         "0.1.0",
		"protocolVersion": 1,
		"platform":        r.services.Runtime.Name(),
		"defaultBind":     "127.0.0.1:4865",
		"capabilities":    r.capabilities(),
	})
}

func (r *Router) runtimeSettings(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	writeJSON(w, map[string]any{
		"name":             "evcod-core-go",
		"version":          "0.1.0",
		"protocolVersion":  1,
		"platform":         r.services.Runtime.Name(),
		"bind":             r.cfg.Bind,
		"dbPath":           r.cfg.DBPath,
		"webUIDir":         r.cfg.WebUIDir,
		"defaultShell":     r.services.Runtime.DefaultShell(),
		"defaultStatePath": r.services.Runtime.DefaultStatePath(),
		"capabilities":     r.capabilities(),
		"environment": map[string]bool{
			"EVCOD_BIND":      envPresent("EVCOD_BIND"),
			"EVCOD_DB":        envPresent("EVCOD_DB"),
			"EVCOD_WEBUI_DIR": envPresent("EVCOD_WEBUI_DIR"),
			"EVCOD_CORE_URL":  envPresent("EVCOD_CORE_URL"),
			"EVCOD_API_KEY":   envPresent("EVCOD_API_KEY"),
		},
	})
}

func (r *Router) hostOverview(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	writeJSON(w, r.services.Host.Overview())
}

func (r *Router) hostPerformance(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	result, err := r.services.Host.Performance()
	writeResult(w, result, err)
}

func (r *Router) hostHistory(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
	writeJSON(w, r.services.Host.History(limit))
}

func (r *Router) hostInterfaces(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	result, err := r.services.Host.Interfaces()
	writeResult(w, result, err)
}

func (r *Router) hostProcesses(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	result, err := r.services.Host.Processes()
	writeResult(w, result, err)
}

func (r *Router) hostPorts(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	result, err := r.services.Host.Ports()
	writeResult(w, result, err)
}

func (r *Router) hostFilesList(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	result, err := r.services.Host.ListFiles(req.URL.Query().Get("path"))
	writeResult(w, result, err)
}

func (r *Router) auditLogs(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
	writeJSON(w, r.services.Store.AuditLogs(limit))
}

func (r *Router) tokens(w http.ResponseWriter, req *http.Request) {
	switch req.Method {
	case http.MethodGet:
		writeJSON(w, r.services.Keys.DeviceTokens())
	case http.MethodPost:
		var body struct {
			Name   string   `json:"name"`
			Scopes []string `json:"scopes"`
		}
		if !decode(w, req, &body) {
			return
		}
		token, err := r.services.Keys.CreateDeviceToken(body.Name, body.Scopes)
		if err == nil {
			r.recordAudit(req, domain.AuditLogEntry{
				Action:   "token.create",
				Category: "security",
				Resource: token.ID,
				Metadata: map[string]any{
					"name":   token.Name,
					"scopes": token.Scopes,
				},
			})
		}
		writeResult(w, token, err)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) tokenByID(w http.ResponseWriter, req *http.Request) {
	rest := strings.TrimPrefix(req.URL.Path, "/api/tokens/")
	parts := strings.Split(strings.Trim(rest, "/"), "/")
	if len(parts) < 2 || parts[0] == "" || parts[1] != "revoke" || req.Method != http.MethodPost {
		methodNotAllowed(w)
		return
	}
	token, err := r.services.Keys.RevokeDeviceToken(parts[0])
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{
			Action:   "token.revoke",
			Category: "security",
			Resource: token.ID,
			Metadata: map[string]any{
				"name":   token.Name,
				"scopes": token.Scopes,
			},
		})
	}
	writeResult(w, token, err)
}

func (r *Router) agentCatalog(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	writeJSON(w, map[string]any{"agents": r.services.Agent.Catalog()})
}

func (r *Router) agentHistory(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	writeJSON(w, map[string]any{"items": r.services.Agent.History(req.URL.Query().Get("projectId"))})
}

func (r *Router) agentHistoryImport(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		methodNotAllowed(w)
		return
	}
	var body struct {
		ProjectID string `json:"projectId"`
		Path      string `json:"path"`
		AgentType string `json:"agentType"`
	}
	if !decode(w, req, &body) {
		return
	}
	messages, item, err := r.services.Agent.ImportHistory(body.Path, body.AgentType)
	if err != nil {
		writeResult(w, nil, err)
		return
	}
	conversation, saved, err := r.services.Chat.ImportConversation(body.ProjectID, "Imported "+item.AgentType+" history", messages)
	if err != nil {
		writeResult(w, nil, err)
		return
	}
	writeJSON(w, map[string]any{"conversation": conversation, "messages": saved, "history": item})
}

func (r *Router) projects(w http.ResponseWriter, req *http.Request) {
	switch req.Method {
	case http.MethodGet:
		writeJSON(w, r.services.Projects.List())
	case http.MethodPost:
		var body struct{ Name, Path string }
		if !decode(w, req, &body) {
			return
		}
		project, err := r.services.Projects.Add(body.Name, body.Path)
		writeResult(w, project, err)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) projectByID(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodDelete {
		methodNotAllowed(w)
		return
	}
	id := strings.TrimPrefix(req.URL.Path, "/api/projects/")
	if err := r.services.Projects.Delete(id); err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r *Router) worktrees(w http.ResponseWriter, req *http.Request) {
	switch req.Method {
	case http.MethodGet:
		writeJSON(w, r.services.Workspace.Worktrees(req.URL.Query().Get("projectId")))
	case http.MethodPost:
		var body struct {
			ProjectID, Name, Path, Branch, BaseBranch string
			CreateBranch                              bool
		}
		if !decode(w, req, &body) {
			return
		}
		tree, err := r.services.Workspace.CreateWorktree(body.ProjectID, body.Name, body.Path, body.Branch, body.BaseBranch, body.CreateBranch)
		writeResult(w, tree, err)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) refreshWorktrees(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		methodNotAllowed(w)
		return
	}
	var body struct{ ProjectID string }
	if !decode(w, req, &body) {
		return
	}
	writeJSON(w, r.services.Workspace.Refresh(body.ProjectID))
}

func (r *Router) worktreeByID(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodDelete {
		methodNotAllowed(w)
		return
	}
	err := r.services.Workspace.DeleteWorktree(strings.TrimPrefix(req.URL.Path, "/api/worktrees/"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (r *Router) workspaceTabs(w http.ResponseWriter, req *http.Request) {
	switch req.Method {
	case http.MethodGet:
		q := req.URL.Query()
		writeJSON(w, r.services.Workspace.ListTabs(q.Get("projectId"), q.Get("worktreeId")))
	case http.MethodPost:
		var body struct{ ProjectID, WorktreeID, Kind, Title, Path string }
		if !decode(w, req, &body) {
			return
		}
		tab, err := r.services.Workspace.CreateTab(body.ProjectID, body.WorktreeID, body.Kind, body.Title, body.Path)
		writeResult(w, tab, err)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) workspaceTabByID(w http.ResponseWriter, req *http.Request) {
	id := strings.TrimPrefix(req.URL.Path, "/api/workspace/tabs/")
	switch req.Method {
	case http.MethodPut:
		var body map[string]any
		if !decode(w, req, &body) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, r.services.Workspace.UpdateTab(id, body))
	case http.MethodDelete:
		if err := r.services.Workspace.DeleteTab(id); err != nil {
			writeError(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) filesList(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	result, err := r.services.Files.List(q.Get("projectId"), q.Get("worktreeId"), q.Get("path"))
	writeResult(w, result, err)
}

func (r *Router) browseDirectories(w http.ResponseWriter, req *http.Request) {
	result, err := r.services.Files.Browse(req.URL.Query().Get("path"))
	writeResult(w, result, err)
}

func (r *Router) fileRead(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	result, err := r.services.Files.Read(q.Get("projectId"), q.Get("worktreeId"), q.Get("path"))
	writeResult(w, result, err)
}

func (r *Router) fileWrite(w http.ResponseWriter, req *http.Request) {
	var body struct{ ProjectID, WorktreeID, Path, Content string }
	if !decode(w, req, &body) {
		return
	}
	err := r.services.Files.Write(body.ProjectID, body.WorktreeID, body.Path, body.Content)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{
			Action:     "file.write",
			Category:   "files",
			Resource:   body.Path,
			ProjectID:  body.ProjectID,
			WorktreeID: body.WorktreeID,
			Metadata:   map[string]any{"bytes": len(body.Content)},
		})
	}
	writeResult(w, map[string]bool{"ok": true}, err)
}

func (r *Router) fileCreate(w http.ResponseWriter, req *http.Request) {
	var body struct{ ProjectID, WorktreeID, Path, Content string }
	if !decode(w, req, &body) {
		return
	}
	err := r.services.Files.Create(body.ProjectID, body.WorktreeID, body.Path, body.Content)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{
			Action:     "file.create",
			Category:   "files",
			Resource:   body.Path,
			ProjectID:  body.ProjectID,
			WorktreeID: body.WorktreeID,
			Metadata:   map[string]any{"bytes": len(body.Content)},
		})
	}
	writeResult(w, map[string]bool{"ok": true}, err)
}

func (r *Router) fileMkdir(w http.ResponseWriter, req *http.Request) {
	var body struct{ ProjectID, WorktreeID, Path string }
	if !decode(w, req, &body) {
		return
	}
	err := r.services.Files.Mkdir(body.ProjectID, body.WorktreeID, body.Path)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{Action: "file.mkdir", Category: "files", Resource: body.Path, ProjectID: body.ProjectID, WorktreeID: body.WorktreeID})
	}
	writeResult(w, map[string]bool{"ok": true}, err)
}

func (r *Router) fileRename(w http.ResponseWriter, req *http.Request) {
	var body struct{ ProjectID, WorktreeID, From, To string }
	if !decode(w, req, &body) {
		return
	}
	err := r.services.Files.Rename(body.ProjectID, body.WorktreeID, body.From, body.To)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{
			Action:     "file.rename",
			Category:   "files",
			Resource:   body.From,
			ProjectID:  body.ProjectID,
			WorktreeID: body.WorktreeID,
			Metadata:   map[string]any{"to": body.To},
		})
	}
	writeResult(w, map[string]bool{"ok": true}, err)
}

func (r *Router) fileDelete(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	projectID := q.Get("projectId")
	worktreeID := q.Get("worktreeId")
	path := q.Get("path")
	err := r.services.Files.Delete(projectID, worktreeID, path)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{Action: "file.delete", Category: "files", Resource: path, ProjectID: projectID, WorktreeID: worktreeID})
	}
	writeResult(w, map[string]bool{"ok": true}, err)
}

func (r *Router) fileSearch(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	hits, err := r.services.Files.Search(q.Get("projectId"), q.Get("worktreeId"), q.Get("path"), q.Get("q"))
	writeResult(w, map[string]any{"hits": hits}, err)
}

func (r *Router) gitStatus(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	result, err := r.services.Git.Status(q.Get("projectId"), q.Get("worktreeId"))
	writeResult(w, result, err)
}

func (r *Router) gitDiff(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	staged := q.Get("staged") == "true"
	diff, err := r.services.Git.Diff(q.Get("projectId"), q.Get("worktreeId"), q.Get("path"), staged)
	writeResult(w, map[string]any{"path": q.Get("path"), "staged": staged, "diff": diff}, err)
}

func (r *Router) gitDiffContent(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	staged := q.Get("staged") == "true"
	result, err := r.services.Git.DiffContent(q.Get("projectId"), q.Get("worktreeId"), q.Get("path"), staged)
	writeResult(w, result, err)
}

func (r *Router) gitBranches(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	result, err := r.services.Git.Branches(q.Get("projectId"), q.Get("worktreeId"))
	writeResult(w, result, err)
}

func (r *Router) gitLog(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	result, err := r.services.Git.Log(q.Get("projectId"), q.Get("worktreeId"), limit)
	writeResult(w, result, err)
}

func (r *Router) gitCheckout(w http.ResponseWriter, req *http.Request) {
	var body struct {
		ProjectID, WorktreeID, Branch string
		Create                        bool
	}
	if !decode(w, req, &body) {
		return
	}
	args := []string{"checkout"}
	if body.Create {
		args = append(args, "-b")
	}
	args = append(args, body.Branch)
	out, err := r.services.Git.Run(body.ProjectID, body.WorktreeID, args...)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{
			Action:     "git.checkout",
			Category:   "git",
			Resource:   body.Branch,
			ProjectID:  body.ProjectID,
			WorktreeID: body.WorktreeID,
			Metadata:   map[string]any{"create": body.Create},
		})
	}
	writeResult(w, map[string]any{"ok": true, "output": out}, err)
}

func (r *Router) gitBranch(w http.ResponseWriter, req *http.Request) {
	var body struct {
		ProjectID, WorktreeID, Name, BaseBranch string
		Checkout                                bool
	}
	if !decode(w, req, &body) {
		return
	}
	args := []string{"checkout", "-b", body.Name}
	if body.BaseBranch != "" {
		args = append(args, body.BaseBranch)
	}
	if !body.Checkout {
		args = []string{"branch", body.Name}
	}
	out, err := r.services.Git.Run(body.ProjectID, body.WorktreeID, args...)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{
			Action:     "git.branch",
			Category:   "git",
			Resource:   body.Name,
			ProjectID:  body.ProjectID,
			WorktreeID: body.WorktreeID,
			Metadata:   map[string]any{"baseBranch": body.BaseBranch, "checkout": body.Checkout},
		})
	}
	writeResult(w, map[string]any{"ok": true, "output": out}, err)
}

func (r *Router) gitStage(w http.ResponseWriter, req *http.Request) {
	var body struct {
		ProjectID, WorktreeID string
		Paths                 []string
	}
	if !decode(w, req, &body) {
		return
	}
	args := append([]string{"add", "--"}, body.Paths...)
	out, err := r.services.Git.Run(body.ProjectID, body.WorktreeID, args...)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{Action: "git.stage", Category: "git", ProjectID: body.ProjectID, WorktreeID: body.WorktreeID, Metadata: map[string]any{"paths": body.Paths}})
	}
	writeResult(w, map[string]any{"ok": true, "output": out}, err)
}

func (r *Router) gitUnstage(w http.ResponseWriter, req *http.Request) {
	var body struct {
		ProjectID, WorktreeID string
		Paths                 []string
	}
	if !decode(w, req, &body) {
		return
	}
	args := append([]string{"restore", "--staged", "--"}, body.Paths...)
	out, err := r.services.Git.Run(body.ProjectID, body.WorktreeID, args...)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{Action: "git.unstage", Category: "git", ProjectID: body.ProjectID, WorktreeID: body.WorktreeID, Metadata: map[string]any{"paths": body.Paths}})
	}
	writeResult(w, map[string]any{"ok": true, "output": out}, err)
}

func (r *Router) gitDiscard(w http.ResponseWriter, req *http.Request) {
	var body struct {
		ProjectID, WorktreeID string
		Paths                 []string
	}
	if !decode(w, req, &body) {
		return
	}
	args := append([]string{"checkout", "--"}, body.Paths...)
	out, err := r.services.Git.Run(body.ProjectID, body.WorktreeID, args...)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{Action: "git.discard", Category: "git", ProjectID: body.ProjectID, WorktreeID: body.WorktreeID, Metadata: map[string]any{"paths": body.Paths}})
	}
	writeResult(w, map[string]any{"ok": true, "output": out}, err)
}

func (r *Router) gitCommit(w http.ResponseWriter, req *http.Request) {
	var body struct {
		ProjectID, WorktreeID, Message string
		StageAll                       bool
	}
	if !decode(w, req, &body) {
		return
	}
	if body.StageAll {
		_, _ = r.services.Git.Run(body.ProjectID, body.WorktreeID, "add", "-A")
	}
	out, err := r.services.Git.Run(body.ProjectID, body.WorktreeID, "commit", "-m", body.Message)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{
			Action:     "git.commit",
			Category:   "git",
			ProjectID:  body.ProjectID,
			WorktreeID: body.WorktreeID,
			Metadata:   map[string]any{"message": body.Message, "stageAll": body.StageAll},
		})
	}
	writeResult(w, map[string]any{"ok": true, "output": out}, err)
}

func (r *Router) gitPull(w http.ResponseWriter, req *http.Request) {
	r.gitSimpleBody(w, req, "pull")
}

func (r *Router) gitPush(w http.ResponseWriter, req *http.Request) {
	r.gitSimpleBody(w, req, "push")
}

func (r *Router) gitStash(w http.ResponseWriter, req *http.Request) {
	switch req.Method {
	case http.MethodGet:
		q := req.URL.Query()
		result, err := r.services.Git.Stashes(q.Get("projectId"), q.Get("worktreeId"))
		writeResult(w, result, err)
	case http.MethodPost:
		var body struct{ ProjectID, WorktreeID, Message string }
		if !decode(w, req, &body) {
			return
		}
		args := []string{"stash", "push", "-u"}
		if body.Message != "" {
			args = append(args, "-m", body.Message)
		}
		out, err := r.services.Git.Run(body.ProjectID, body.WorktreeID, args...)
		if err == nil {
			r.recordAudit(req, domain.AuditLogEntry{
				Action:     "git.stash",
				Category:   "git",
				ProjectID:  body.ProjectID,
				WorktreeID: body.WorktreeID,
				Metadata:   map[string]any{"message": body.Message},
			})
		}
		writeResult(w, map[string]any{"ok": true, "output": out}, err)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) gitStashApply(w http.ResponseWriter, req *http.Request) {
	var body struct {
		ProjectID, WorktreeID, Reference string
		Drop                             bool
	}
	if !decode(w, req, &body) {
		return
	}
	action := "apply"
	if body.Drop {
		action = "pop"
	}
	args := []string{"stash", action}
	if body.Reference != "" {
		args = append(args, body.Reference)
	}
	out, err := r.services.Git.Run(body.ProjectID, body.WorktreeID, args...)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{
			Action:     "git.stash." + action,
			Category:   "git",
			Resource:   body.Reference,
			ProjectID:  body.ProjectID,
			WorktreeID: body.WorktreeID,
			Metadata:   map[string]any{"drop": body.Drop},
		})
	}
	writeResult(w, map[string]any{"ok": true, "output": out}, err)
}

func (r *Router) gitSimpleBody(w http.ResponseWriter, req *http.Request, command string) {
	var body struct{ ProjectID, WorktreeID string }
	if !decode(w, req, &body) {
		return
	}
	out, err := r.services.Git.Run(body.ProjectID, body.WorktreeID, command)
	if err == nil {
		r.recordAudit(req, domain.AuditLogEntry{Action: "git." + command, Category: "git", ProjectID: body.ProjectID, WorktreeID: body.WorktreeID})
	}
	writeResult(w, map[string]any{"ok": true, "output": out}, err)
}

func (r *Router) terminalPanes(w http.ResponseWriter, req *http.Request) {
	switch req.Method {
	case http.MethodGet:
		writeJSON(w, r.services.Terminal.List())
	case http.MethodPost:
		var body struct {
			ProjectID string
			Rows      uint16
			Cols      uint16
		}
		if !decode(w, req, &body) {
			return
		}
		if body.Rows == 0 {
			body.Rows = 30
		}
		if body.Cols == 0 {
			body.Cols = 100
		}
		pane, err := r.services.Terminal.Create(body.ProjectID, body.Rows, body.Cols)
		if err == nil {
			r.recordAudit(req, domain.AuditLogEntry{
				Action:    "terminal.create",
				Category:  "terminal",
				ProjectID: body.ProjectID,
				PaneID:    pane.ID,
				Metadata:  map[string]any{"rows": body.Rows, "cols": body.Cols},
			})
		}
		writeResult(w, pane, err)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) terminalPaneByID(w http.ResponseWriter, req *http.Request) {
	path := strings.TrimPrefix(req.URL.Path, "/api/terminal/panes/")
	parts := strings.Split(path, "/")
	id := parts[0]
	action := ""
	if len(parts) > 1 {
		action = parts[1]
	}
	switch {
	case req.Method == http.MethodGet && action == "snapshot":
		result, err := r.services.Terminal.Snapshot(id)
		writeResult(w, result, err)
	case req.Method == http.MethodPost && action == "input":
		var body struct{ Data, Encoding string }
		if !decode(w, req, &body) {
			return
		}
		err := r.services.Terminal.Input(id, body.Data)
		if err == nil {
			r.recordAudit(req, domain.AuditLogEntry{
				Action:   "terminal.input",
				Category: "terminal",
				PaneID:   id,
				Metadata: map[string]any{"bytes": len(body.Data), "encoding": body.Encoding},
			})
		}
		writeResult(w, map[string]bool{"ok": true}, err)
	case req.Method == http.MethodPost && action == "resize":
		var body struct{ Rows, Cols uint16 }
		if !decode(w, req, &body) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, r.services.Terminal.Resize(id, body.Rows, body.Cols))
	case req.Method == http.MethodDelete:
		if err := r.services.Terminal.Close(id); err != nil {
			writeError(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		r.recordAudit(req, domain.AuditLogEntry{Action: "terminal.close", Category: "terminal", PaneID: id})
		w.WriteHeader(http.StatusNoContent)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) conversations(w http.ResponseWriter, req *http.Request) {
	switch req.Method {
	case http.MethodGet:
		writeJSON(w, r.services.Chat.ListConversations())
	case http.MethodPost:
		var body struct{ ProjectID, Title string }
		if !decode(w, req, &body) {
			return
		}
		conversation, err := r.services.Chat.CreateConversation(body.ProjectID, body.Title)
		writeResult(w, conversation, err)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) conversationByID(w http.ResponseWriter, req *http.Request) {
	rest := strings.TrimPrefix(req.URL.Path, "/api/conversations/")
	parts := strings.Split(strings.Trim(rest, "/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "conversation id is required")
		return
	}
	id := parts[0]
	action := ""
	if len(parts) > 1 {
		action = parts[1]
	}
	switch {
	case req.Method == http.MethodGet && action == "messages":
		writeJSON(w, r.services.Chat.Messages(id))
	case req.Method == http.MethodGet && action == "turns":
		writeJSON(w, r.services.Chat.Turns(id))
	case req.Method == http.MethodGet && action == "timeline":
		afterSeq, _ := strconv.ParseInt(req.URL.Query().Get("afterSeq"), 10, 64)
		limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
		writeJSON(w, r.services.Chat.Timeline(id, afterSeq, limit))
	case req.Method == http.MethodGet && action == "permissions":
		writeJSON(w, r.services.Chat.Permissions(id))
	case req.Method == http.MethodPost && action == "permissions" && len(parts) == 2:
		var body struct {
			ID            string         `json:"id"`
			TurnID        string         `json:"turnId"`
			ToolName      string         `json:"toolName"`
			Action        string         `json:"action"`
			Resources     []string       `json:"resources"`
			Risk          string         `json:"risk"`
			Choices       []string       `json:"choices"`
			DefaultChoice string         `json:"defaultChoice"`
			ExpiresAt     string         `json:"expiresAt"`
			Payload       map[string]any `json:"payload"`
		}
		if !decode(w, req, &body) {
			return
		}
		permission, err := r.services.Chat.RequestPermission(id, domain.PermissionRequest{
			ID:            body.ID,
			TurnID:        body.TurnID,
			ToolName:      body.ToolName,
			Action:        body.Action,
			Resources:     body.Resources,
			Risk:          body.Risk,
			Choices:       body.Choices,
			DefaultChoice: body.DefaultChoice,
			ExpiresAt:     body.ExpiresAt,
			Payload:       body.Payload,
		})
		writeResult(w, permission, err)
	case req.Method == http.MethodPost && action == "permissions" && len(parts) == 4 && parts[3] == "respond":
		var body struct {
			Response  string `json:"response"`
			Responder string `json:"responder"`
		}
		if !decode(w, req, &body) {
			return
		}
		permission, err := r.services.Chat.RespondPermission(id, parts[2], body.Response, body.Responder)
		writeResult(w, permission, err)
	case req.Method == http.MethodGet && action == "queue":
		writeJSON(w, r.services.Chat.Queue(id))
	case req.Method == http.MethodPost && action == "queue" && len(parts) == 2:
		var body struct {
			Content     string         `json:"content"`
			Source      string         `json:"source"`
			ScheduledAt string         `json:"scheduledAt"`
			Payload     map[string]any `json:"payload"`
		}
		if !decode(w, req, &body) {
			return
		}
		message, err := r.services.Chat.EnqueueMessage(id, body.Content, body.Source, body.ScheduledAt, body.Payload)
		writeResult(w, message, err)
	case (req.Method == http.MethodPatch || req.Method == http.MethodPut) && action == "queue" && len(parts) == 3:
		var body struct {
			Content     string         `json:"content"`
			ScheduledAt string         `json:"scheduledAt"`
			Payload     map[string]any `json:"payload"`
		}
		if !decode(w, req, &body) {
			return
		}
		message, err := r.services.Chat.UpdateQueuedMessage(id, parts[2], body.Content, body.ScheduledAt, body.Payload)
		writeResult(w, message, err)
	case req.Method == http.MethodPost && action == "queue" && len(parts) == 4 && parts[3] == "cancel":
		message, err := r.services.Chat.CancelQueuedMessage(id, parts[2])
		writeResult(w, message, err)
	case req.Method == http.MethodPost && action == "queue" && len(parts) == 4 && parts[3] == "send":
		result, err := r.services.Chat.SendQueuedMessage(id, parts[2])
		writeResult(w, result, err)
	case req.Method == http.MethodPost && action == "messages":
		var body struct {
			Content string         `json:"content"`
			Source  string         `json:"source"`
			Payload map[string]any `json:"payload"`
		}
		if !decode(w, req, &body) {
			return
		}
		result, err := r.services.Chat.Send(id, body.Content, body.Source, body.Payload)
		writeResult(w, result, err)
	case req.Method == http.MethodPost && action == "agent" && len(parts) == 3 && parts[2] == "messages":
		var body struct {
			ID      string         `json:"id"`
			Role    string         `json:"role"`
			Kind    string         `json:"kind"`
			Content string         `json:"content"`
			TurnID  string         `json:"turnId"`
			Source  string         `json:"source"`
			Status  string         `json:"status"`
			Payload map[string]any `json:"payload"`
		}
		if !decode(w, req, &body) {
			return
		}
		message, err := r.services.Chat.AddAgentMessage(id, domain.ChatMessage{
			ID:      body.ID,
			Role:    body.Role,
			Kind:    body.Kind,
			Content: body.Content,
			TurnID:  body.TurnID,
			Source:  body.Source,
			Status:  body.Status,
			Payload: body.Payload,
		})
		writeResult(w, message, err)
	case req.Method == http.MethodPatch && action == "agent" && len(parts) == 4 && parts[2] == "messages":
		var body struct {
			Delta   string         `json:"delta"`
			Status  string         `json:"status"`
			Payload map[string]any `json:"payload"`
		}
		if !decode(w, req, &body) {
			return
		}
		message, err := r.services.Chat.AppendMessageDelta(id, parts[3], body.Delta, body.Status, body.Payload)
		writeResult(w, message, err)
	case req.Method == http.MethodPut && action == "agent" && len(parts) == 4 && parts[2] == "messages":
		var body struct {
			Status  string         `json:"status"`
			Payload map[string]any `json:"payload"`
		}
		if !decode(w, req, &body) {
			return
		}
		message, err := r.services.Chat.UpdateMessageStatus(id, parts[3], body.Status, body.Payload)
		writeResult(w, message, err)
	case req.Method == http.MethodPost && action == "turns" && len(parts) == 4 && parts[3] == "complete":
		var body struct{ Status string }
		if !decode(w, req, &body) {
			return
		}
		writeResult(w, map[string]bool{"ok": true}, r.services.Chat.CompleteTurn(id, parts[2], body.Status))
	case req.Method == http.MethodPost && action == "turns" && len(parts) == 4 && parts[3] == "reject":
		var body struct {
			ConsumerID string `json:"consumerId"`
			Reason     string `json:"reason"`
		}
		if !decode(w, req, &body) {
			return
		}
		turn, err := r.services.Chat.RejectTurn(id, parts[2], body.ConsumerID, body.Reason)
		writeResult(w, turn, err)
	case req.Method == http.MethodPost && action == "turns" && len(parts) == 4 && parts[3] == "retry":
		var body struct {
			Source string `json:"source"`
		}
		if !decode(w, req, &body) {
			return
		}
		result, err := r.services.Chat.RetryTurn(id, parts[2], body.Source)
		writeResult(w, result, err)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) agentSessions(w http.ResponseWriter, req *http.Request) {
	switch req.Method {
	case http.MethodGet:
		writeJSON(w, r.services.Agent.Sessions(req.URL.Query().Get("conversationId")))
	case http.MethodPost:
		var body struct {
			ConversationID string `json:"conversationId"`
			PaneID         string `json:"paneId"`
			AgentType      string `json:"agentType"`
		}
		if !decode(w, req, &body) {
			return
		}
		session, err := r.services.Agent.Bind(body.ConversationID, body.PaneID, body.AgentType)
		writeResult(w, session, err)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) agentLaunch(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		methodNotAllowed(w)
		return
	}
	var body struct {
		ConversationID string `json:"conversationId"`
		PaneID         string `json:"paneId"`
		AgentType      string `json:"agentType"`
		Model          string `json:"model"`
		PermissionMode string `json:"permissionMode"`
		Effort         string `json:"effort"`
		FastMode       *bool  `json:"fastMode"`
		PlanMode       *bool  `json:"planMode"`
	}
	if !decode(w, req, &body) {
		return
	}
	if strings.TrimSpace(body.PaneID) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "paneId is required")
		return
	}
	session, err := r.services.Agent.Bind(body.ConversationID, body.PaneID, body.AgentType)
	if err != nil {
		writeResult(w, nil, err)
		return
	}
	session, err = r.services.Agent.Update(session.ID, "", "", "initializing", "launch requested", "")
	if err != nil {
		writeResult(w, nil, err)
		return
	}
	// Persist the chosen model/permission mode on the session (without firing a
	// model-change inject — the agent picks these up via its launch args).
	if strings.TrimSpace(body.Model) != "" || strings.TrimSpace(body.PermissionMode) != "" || strings.TrimSpace(body.Effort) != "" || body.FastMode != nil || body.PlanMode != nil {
		if updated, cfgErr := r.services.Agent.SetConfig(session.ID, body.Model, body.PermissionMode, body.Effort, body.FastMode, body.PlanMode, "launch"); cfgErr == nil {
			session = updated
		}
	}
	args := []string{
		"evcod-warp",
		session.AgentType,
		"--core",
		localCoreURL(r.cfg.Bind),
		"--api-key",
		requestToken(req),
		"--conversation",
		session.ConversationID,
		"--terminal",
	}
	if body.PaneID != "" {
		args = append(args, "--pane", body.PaneID)
	}
	if strings.TrimSpace(body.Model) != "" {
		args = append(args, "--model", strings.TrimSpace(body.Model))
	}
	if strings.TrimSpace(body.PermissionMode) != "" {
		args = append(args, "--permission-mode", strings.TrimSpace(body.PermissionMode))
	}
	command := r.services.Terminal.ShellCommand(args)
	if err := r.services.Terminal.Input(body.PaneID, command+"\r"); err != nil {
		_, _ = r.services.Agent.Update(session.ID, "", "", "error", err.Error(), "")
		writeResult(w, nil, err)
		return
	}
	r.recordAudit(req, domain.AuditLogEntry{
		Action:         "agent.launch",
		Category:       "agent",
		ConversationID: session.ConversationID,
		PaneID:         body.PaneID,
		Metadata: map[string]any{
			"agentType":      session.AgentType,
			"model":          strings.TrimSpace(body.Model),
			"permissionMode": strings.TrimSpace(body.PermissionMode),
		},
	})
	writeJSON(w, map[string]any{"session": session, "command": command})
}

func (r *Router) agentSessionByID(w http.ResponseWriter, req *http.Request) {
	rest := strings.TrimPrefix(req.URL.Path, "/api/agent/sessions/")
	parts := strings.Split(strings.Trim(rest, "/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "agent session id is required")
		return
	}
	id := parts[0]
	action := ""
	if len(parts) > 1 {
		action = parts[1]
	}
	switch {
	case req.Method == http.MethodPut && action == "":
		var body struct {
			PaneID            string `json:"paneId"`
			AgentType         string `json:"agentType"`
			Status            string `json:"status"`
			StatusReason      string `json:"statusReason"`
			ProviderSessionID string `json:"providerSessionId"`
			Model             string `json:"model"`
			PermissionMode    string `json:"permissionMode"`
			Effort            string `json:"effort"`
			FastMode          *bool  `json:"fastMode"`
			PlanMode          *bool  `json:"planMode"`
			ConfigSource      string `json:"configSource"`
		}
		if !decode(w, req, &body) {
			return
		}
		session, err := r.services.Agent.Update(id, body.PaneID, body.AgentType, body.Status, body.StatusReason, body.ProviderSessionID)
		if err == nil && (strings.TrimSpace(body.Model) != "" || strings.TrimSpace(body.PermissionMode) != "" || strings.TrimSpace(body.Effort) != "" || body.FastMode != nil || body.PlanMode != nil) {
			session, err = r.services.Agent.SetConfig(id, body.Model, body.PermissionMode, body.Effort, body.FastMode, body.PlanMode, body.ConfigSource)
		}
		writeResult(w, session, err)
	case req.Method == http.MethodPost && action == "lock":
		var body struct {
			Owner             string `json:"owner"`
			TurnID            string `json:"turnId"`
			ExpectedVersion   *int64 `json:"expectedVersion"`
			ProviderSessionID string `json:"providerSessionId"`
		}
		if !decode(w, req, &body) {
			return
		}
		session, err := r.services.Agent.AcquireLock(id, body.Owner, body.TurnID, body.ExpectedVersion, body.ProviderSessionID)
		writeResult(w, session, err)
	case req.Method == http.MethodPost && action == "release":
		var body struct {
			Owner  string `json:"owner"`
			Status string `json:"status"`
		}
		if !decode(w, req, &body) {
			return
		}
		session, err := r.services.Agent.ReleaseLock(id, body.Owner, body.Status)
		writeResult(w, session, err)
	case req.Method == http.MethodPost && action == "cancel":
		var body struct{ Owner string }
		if !decode(w, req, &body) {
			return
		}
		session, err := r.services.Agent.Cancel(id, body.Owner)
		if err == nil {
			r.recordAudit(req, domain.AuditLogEntry{
				Action:         "agent.cancel",
				Category:       "agent",
				ConversationID: session.ConversationID,
				PaneID:         valueOrEmpty(session.PaneID),
				Metadata:       map[string]any{"owner": body.Owner, "sessionId": id},
			})
		}
		writeResult(w, session, err)
	default:
		methodNotAllowed(w)
	}
}

func (r *Router) websocket(w http.ResponseWriter, req *http.Request) {
	conn, err := r.upgrader.Upgrade(w, req, websocketResponseHeader(req))
	if err != nil {
		return
	}
	defer conn.Close()
	binaryTerminalFrames := req.URL.Query().Get("terminalFrames") == "binary"
	ch := r.services.Events.Subscribe()
	defer r.services.Events.Unsubscribe(ch)
	for event := range ch {
		if err := writeWebsocketEvent(conn, event, binaryTerminalFrames); err != nil {
			return
		}
	}
}

func (r *Router) relayWebsocket(w http.ResponseWriter, req *http.Request) {
	conn, err := r.upgrader.Upgrade(w, req, websocketResponseHeader(req))
	if err != nil {
		return
	}
	defer conn.Close()
	binaryTerminalFrames := req.URL.Query().Get("terminalFrames") == "binary"
	ch := r.services.Events.Subscribe()
	defer r.services.Events.Unsubscribe(ch)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			_, bytes, err := conn.ReadMessage()
			if err != nil {
				return
			}
			var event domain.Event
			if err := json.Unmarshal(bytes, &event); err != nil || event.Event == "" {
				continue
			}
			if event.Payload == nil {
				event.Payload = map[string]any{}
			}
			r.services.Events.Publish(event.Event, event.Payload)
		}
	}()
	for {
		select {
		case <-done:
			return
		case event := <-ch:
			if err := writeWebsocketEvent(conn, event, binaryTerminalFrames); err != nil {
				return
			}
		}
	}
}

func writeWebsocketEvent(conn *websocket.Conn, event domain.Event, binaryTerminalFrames bool) error {
	if binaryTerminalFrames {
		if bytes, ok, err := events.MarshalBinaryTerminalOutput(event); err == nil && ok {
			return conn.WriteMessage(websocket.BinaryMessage, bytes)
		}
	}
	bytes, err := events.Marshal(event)
	if err != nil {
		return nil
	}
	return conn.WriteMessage(websocket.TextMessage, bytes)
}

func (r *Router) recordAudit(req *http.Request, entry domain.AuditLogEntry) {
	if entry.Action == "" {
		return
	}
	if entry.Actor == "" {
		entry.Actor = "api"
	}
	if entry.Outcome == "" {
		entry.Outcome = "success"
	}
	if entry.RemoteAddr == "" {
		entry.RemoteAddr = clientAddress(req.RemoteAddr)
	}
	if entry.UserAgent == "" {
		entry.UserAgent = req.UserAgent()
	}
	if entry.Metadata == nil {
		entry.Metadata = map[string]any{}
	}
	entry.Metadata["method"] = req.Method
	entry.Metadata["path"] = req.URL.Path
	_, _ = r.services.Store.AddAuditLog(entry)
}

func clientAddress(value string) string {
	host, _, err := net.SplitHostPort(value)
	if err == nil {
		return host
	}
	return value
}

func valueOrEmpty(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func decode(w http.ResponseWriter, req *http.Request, target any) bool {
	if err := json.NewDecoder(req.Body).Decode(target); err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", err.Error())
		return false
	}
	return true
}

func writeResult(w http.ResponseWriter, value any, err error) {
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, errNotFound) {
			status = http.StatusNotFound
		}
		writeError(w, status, "bad_request", err.Error())
		return
	}
	writeJSON(w, value)
}

var errNotFound = errors.New("not found")

func writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(value); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"code": code, "message": message})
}

func methodNotAllowed(w http.ResponseWriter) {
	writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed")
}

func enableCORS(w http.ResponseWriter) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Headers", "authorization, content-type")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
}

func envPresent(key string) bool {
	return strings.TrimSpace(os.Getenv(key)) != ""
}
