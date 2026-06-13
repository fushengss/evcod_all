package services

import (
	"encoding/base64"
	"path/filepath"
	"testing"
	"time"

	"evcod/core/internal/domain"
	"evcod/core/internal/events"
	"evcod/core/internal/store"
)

type testRuntime struct{}

func (testRuntime) Name() string                     { return "test" }
func (testRuntime) DefaultShell() string             { return "" }
func (testRuntime) DefaultStatePath() string         { return "" }
func (testRuntime) NormalizePath(path string) string { return path }

func newTestServices(t *testing.T) (*Services, chan domain.Event) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	hub := events.NewHub()
	ch := hub.Subscribe()
	t.Cleanup(func() { hub.Unsubscribe(ch) })
	return New(st, testRuntime{}, hub), ch
}

func TestChatSendPersistsUserOnlyAndRequestsTurn(t *testing.T) {
	svc, ch := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}

	result, err := svc.Chat.Send(conversation.ID, "hello", "web", nil)
	if err != nil {
		t.Fatal(err)
	}
	messages := result["messages"].([]domain.ChatMessage)
	if len(messages) != 1 {
		t.Fatalf("expected one persisted message, got %d", len(messages))
	}
	if messages[0].Role != "user" || messages[0].Source != "web" || messages[0].TurnID == "" || messages[0].Seq == 0 {
		t.Fatalf("unexpected user message: %+v", messages[0])
	}
	if stored := svc.Chat.Messages(conversation.ID); len(stored) != 1 {
		t.Fatalf("expected one stored message, got %d", len(stored))
	}

	seenStream := false
	seenRequested := false
	for !seenStream || !seenRequested {
		event := nextEvent(t, ch)
		switch event.Event {
		case "message.stream":
			seenStream = true
		case "turn.requested":
			seenRequested = true
			if event.Payload["source"] != "web" {
				t.Fatalf("unexpected source in turn.requested: %#v", event.Payload["source"])
			}
		}
	}
}

func TestChatSendPublishesAgentContentFromPayload(t *testing.T) {
	svc, ch := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}

	result, err := svc.Chat.Send(conversation.ID, "visible text", "web", map[string]any{
		"agentContent": "hidden mode prompt",
		"modes":        map[string]any{"fastMode": true, "planMode": true},
	})
	if err != nil {
		t.Fatal(err)
	}
	messages := result["messages"].([]domain.ChatMessage)
	if messages[0].Content != "visible text" || messages[0].Payload["agentContent"] != "hidden mode prompt" {
		t.Fatalf("unexpected persisted message: %+v", messages[0])
	}

	for {
		event := nextEvent(t, ch)
		if event.Event != "turn.requested" {
			continue
		}
		if event.Payload["agentContent"] != "hidden mode prompt" {
			t.Fatalf("expected hidden agent content in event, got %#v", event.Payload)
		}
		return
	}
}

func TestTurnStateAndTimelineRecovery(t *testing.T) {
	svc, _ := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}

	result, err := svc.Chat.Send(conversation.ID, "run tests", "web", nil)
	if err != nil {
		t.Fatal(err)
	}
	messages := result["messages"].([]domain.ChatMessage)
	turnID := messages[0].TurnID
	turns := svc.Chat.Turns(conversation.ID)
	if len(turns) != 1 || turns[0].ID != turnID || turns[0].Status != "requested" || turns[0].RequestedAt == "" {
		t.Fatalf("unexpected requested turn state: %+v", turns)
	}

	session, err := svc.Agent.Bind(conversation.ID, "pane-1", "fake")
	if err != nil {
		t.Fatal(err)
	}
	session, err = svc.Agent.AcquireLock(session.ID, "web", turnID, nil, "provider-session-1")
	if err != nil {
		t.Fatal(err)
	}
	if session.Status != "running" {
		t.Fatalf("expected running session, got %+v", session)
	}
	turns = svc.Chat.Turns(conversation.ID)
	if turns[0].Status != "running" || turns[0].ConsumerID != session.ID || turns[0].ProviderSessionID != "provider-session-1" || turns[0].ConsumedAt == "" || turns[0].AcceptedAt == "" || turns[0].InvokedAt == "" {
		t.Fatalf("expected accepted/running turn, got %+v", turns[0])
	}

	if err := svc.Chat.CompleteTurn(conversation.ID, turnID, "completed"); err != nil {
		t.Fatal(err)
	}
	turns = svc.Chat.Turns(conversation.ID)
	if turns[0].Status != "completed" || turns[0].CompletedAt == "" {
		t.Fatalf("expected completed turn, got %+v", turns[0])
	}

	timeline := svc.Chat.Timeline(conversation.ID, 0, 50)
	assertTimelineKinds(t, timeline, "message.stream", "turn.requested", "agent.session.bound", "turn.accepted", "turn.started", "agent.lock.changed", "turn.completed")
	if len(timeline) < 2 {
		t.Fatalf("expected multiple timeline events, got %+v", timeline)
	}
	afterFirst := svc.Chat.Timeline(conversation.ID, timeline[0].Seq, 50)
	if len(afterFirst) != len(timeline)-1 || afterFirst[0].Seq <= timeline[0].Seq {
		t.Fatalf("timeline cursor did not return catch-up window: first=%+v after=%+v", timeline[0], afterFirst)
	}
}

func TestFailedTurnCanBeRetriedThroughQueue(t *testing.T) {
	svc, _ := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.Chat.Send(conversation.ID, "retry this", "web", map[string]any{"agentContent": "hidden retry prompt"})
	if err != nil {
		t.Fatal(err)
	}
	originalMessage := result["messages"].([]domain.ChatMessage)[0]
	if err := svc.Chat.CompleteTurn(conversation.ID, originalMessage.TurnID, "failed"); err != nil {
		t.Fatal(err)
	}
	turns := svc.Chat.Turns(conversation.ID)
	if turns[0].Status != "failed" || turns[0].FailedAt == "" {
		t.Fatalf("expected failed original turn, got %+v", turns[0])
	}

	retry, err := svc.Chat.RetryTurn(conversation.ID, originalMessage.TurnID, "web")
	if err != nil {
		t.Fatal(err)
	}
	retryMessages := retry["messages"].([]domain.ChatMessage)
	consumed := retry["queuedMessage"].(domain.QueuedMessage)
	sourceTurn := retry["sourceTurn"].(domain.AgentTurn)
	if len(retryMessages) != 1 || retryMessages[0].Content != "retry this" || retryMessages[0].TurnID == originalMessage.TurnID {
		t.Fatalf("unexpected retry messages: %+v", retryMessages)
	}
	if retryMessages[0].Payload["agentContent"] != "hidden retry prompt" || retryMessages[0].Payload["retryOfTurnId"] != originalMessage.TurnID {
		t.Fatalf("retry message did not preserve agent payload/linkage: %+v", retryMessages[0])
	}
	if consumed.Status != "consumed" || consumed.TurnID != retryMessages[0].TurnID || consumed.ConsumedAt == "" {
		t.Fatalf("retry should consume a queued message, got %+v", consumed)
	}
	if sourceTurn.Payload["retryTurnId"] != retryMessages[0].TurnID || sourceTurn.Payload["retriedAt"] == "" {
		t.Fatalf("original turn should record retry linkage, got %+v", sourceTurn)
	}
	if _, err := svc.Chat.RetryTurn(conversation.ID, retryMessages[0].TurnID, "web"); err == nil {
		t.Fatal("requested retry turn should not be retryable before failure")
	}
	assertTimelineKinds(t, svc.Chat.Timeline(conversation.ID, 0, 100), "turn.failed", "queue.created", "message.stream", "turn.requested", "queue.consumed", "turn.retried")
}

func TestRejectedTurnCanBeRetried(t *testing.T) {
	svc, _ := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.Chat.Send(conversation.ID, "retry rejected", "web", nil)
	if err != nil {
		t.Fatal(err)
	}
	message := result["messages"].([]domain.ChatMessage)[0]
	rejected, err := svc.Chat.RejectTurn(conversation.ID, message.TurnID, "bridge-1", "bridge declined")
	if err != nil {
		t.Fatal(err)
	}
	if rejected.Status != "rejected" || rejected.ConsumerID != "bridge-1" || rejected.Error != "bridge declined" || rejected.FailedAt == "" {
		t.Fatalf("unexpected rejected turn: %+v", rejected)
	}
	retry, err := svc.Chat.RetryTurn(conversation.ID, message.TurnID, "web")
	if err != nil {
		t.Fatal(err)
	}
	retryMessages := retry["messages"].([]domain.ChatMessage)
	if len(retryMessages) != 1 || retryMessages[0].Content != "retry rejected" || retryMessages[0].TurnID == message.TurnID {
		t.Fatalf("unexpected rejected retry messages: %+v", retryMessages)
	}
	assertTimelineKinds(t, svc.Chat.Timeline(conversation.ID, 0, 100), "turn.rejected", "turn.retried")
}

func TestNormalizeTerminalInputForWindowsHost(t *testing.T) {
	input := "echo one\nsecond\r\nthird\n"
	got := normalizeTerminalInputForOS(input, "windows")
	want := "echo one\rsecond\r\nthird\r"
	if got != want {
		t.Fatalf("unexpected normalized input: got %q want %q", got, want)
	}
	if linux := normalizeTerminalInputForOS(input, "linux"); linux != input {
		t.Fatalf("non-Windows input should be unchanged: got %q", linux)
	}
}

func TestShellCommandQuotesForHostShells(t *testing.T) {
	args := []string{"evcod-warp", "claude", "--api-key", `tok&en "quoted"`, "--model", "gemini 3.5"}
	windows := shellCommandForOS(args, "windows")
	if windows != `evcod-warp claude --api-key "tok^&en \"quoted\"" --model "gemini 3.5"` {
		t.Fatalf("unexpected Windows command: %q", windows)
	}
	posix := shellCommandForOS(args, "linux")
	if posix != `evcod-warp claude --api-key 'tok&en "quoted"' --model 'gemini 3.5'` {
		t.Fatalf("unexpected POSIX command: %q", posix)
	}
}

func TestTerminalOutputPayloadIsVersionedAndRecoverable(t *testing.T) {
	payload := terminalOutputPayload("pane-1", 7, []byte("hello terminal"))
	if payload["protocolVersion"] != 1 || payload["op"] != "output" || payload["paneId"] != "pane-1" || payload["seq"] != int64(7) {
		t.Fatalf("unexpected terminal output payload metadata: %+v", payload)
	}
	if payload["encoding"] != "base64" || payload["byteLength"] != 14 {
		t.Fatalf("unexpected terminal output payload encoding: %+v", payload)
	}
	decoded, err := base64.StdEncoding.DecodeString(payload["data"].(string))
	if err != nil {
		t.Fatal(err)
	}
	if string(decoded) != "hello terminal" {
		t.Fatalf("unexpected terminal output payload data: %q", decoded)
	}

	snapshot := terminalSnapshotPayload("pane-1", domain.TerminalPane{Rows: 33, Cols: 121}, 9, []byte("screen state"))
	if snapshot["protocolVersion"] != 1 || snapshot["op"] != "snapshot" || snapshot["paneId"] != "pane-1" || snapshot["seq"] != int64(9) {
		t.Fatalf("unexpected terminal snapshot metadata: %+v", snapshot)
	}
	if snapshot["encoding"] != "base64" || snapshot["byteLength"] != 12 || snapshot["rows"] != uint16(33) || snapshot["cols"] != uint16(121) {
		t.Fatalf("unexpected terminal snapshot envelope: %+v", snapshot)
	}
	decodedSnapshot, err := base64.StdEncoding.DecodeString(snapshot["data"].(string))
	if err != nil {
		t.Fatal(err)
	}
	if string(decodedSnapshot) != "screen state" {
		t.Fatalf("unexpected terminal snapshot data: %q", decodedSnapshot)
	}
}

func TestAgentMessageDeltaAndStatus(t *testing.T) {
	svc, _ := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}
	message, err := svc.Chat.AddAgentMessage(conversation.ID, domain.ChatMessage{Kind: "text", Content: "hel", TurnID: "turn-1"})
	if err != nil {
		t.Fatal(err)
	}
	message, err = svc.Chat.AppendMessageDelta(conversation.ID, message.ID, "lo", "streaming", map[string]any{"phase": "draft"})
	if err != nil {
		t.Fatal(err)
	}
	if message.Content != "hello" || message.Payload["phase"] != "draft" {
		t.Fatalf("unexpected delta result: %+v", message)
	}
	message, err = svc.Chat.UpdateMessageStatus(conversation.ID, message.ID, "completed", nil)
	if err != nil {
		t.Fatal(err)
	}
	if message.Status != "completed" {
		t.Fatalf("expected completed status, got %q", message.Status)
	}
}

func TestPermissionRequestResponseClosedLoop(t *testing.T) {
	svc, _ := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}
	message, err := svc.Chat.AddAgentMessage(conversation.ID, domain.ChatMessage{
		Kind:    "permission",
		Content: "Approve shell command",
		TurnID:  "turn-1",
		Payload: map[string]any{
			"permissionId": "perm-1",
			"toolName":     "shell",
			"action":       "npm test",
			"risk":         "moderate",
			"choices":      []any{"allow", "deny"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if message.Kind != "permission" {
		t.Fatalf("unexpected permission message: %+v", message)
	}
	permissions := svc.Chat.Permissions(conversation.ID)
	if len(permissions) != 1 || permissions[0].ID != "perm-1" || permissions[0].Status != "pending" {
		t.Fatalf("expected pending permission, got %+v", permissions)
	}
	permission, err := svc.Chat.RespondPermission(conversation.ID, "perm-1", "allow", "web")
	if err != nil {
		t.Fatal(err)
	}
	if permission.Status != "responded" || permission.Response != "allow" || permission.Responder != "web" || permission.RespondedAt == "" {
		t.Fatalf("unexpected permission response: %+v", permission)
	}
	if _, err := svc.Chat.RespondPermission(conversation.ID, "perm-1", "deny", "web"); err == nil {
		t.Fatal("expected second permission response to fail")
	}
	assertTimelineKinds(t, svc.Chat.Timeline(conversation.ID, 0, 50), "permission.requested", "permission.responded")
}

func TestAskUserAndInputFormPromoteToPermissionRequests(t *testing.T) {
	svc, _ := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.Chat.AddAgentMessage(conversation.ID, domain.ChatMessage{
		Kind:    "ask_user",
		Content: "Pick a deployment target",
		TurnID:  "turn-ask",
		Payload: map[string]any{
			"permissionId": "ask-1",
			"question":     "Which target should be deployed?",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.Chat.AddAgentMessage(conversation.ID, domain.ChatMessage{
		Kind:    "input_form",
		Content: "Deployment settings",
		TurnID:  "turn-form",
		Payload: map[string]any{
			"permissionId": "form-1",
			"fields": []any{
				map[string]any{"name": "target", "label": "Target", "type": "text", "required": true},
				map[string]any{"name": "dryRun", "label": "Dry run", "type": "checkbox"},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	permissions := svc.Chat.Permissions(conversation.ID)
	ask := findPermission(t, permissions, "ask-1")
	if ask.Status != "pending" || ask.ToolName != "ask_user" || ask.Action != "Which target should be deployed?" {
		t.Fatalf("unexpected ask-user permission: %+v", ask)
	}
	if got, want := ask.Payload["interactionType"], "ask_user"; got != want {
		t.Fatalf("unexpected ask-user interaction type: got %v want %v", got, want)
	}
	if len(ask.Choices) != 2 || ask.Choices[0] != "respond" || ask.Choices[1] != "cancel" || ask.DefaultChoice != "cancel" {
		t.Fatalf("unexpected ask-user choices: %+v", ask)
	}
	form := findPermission(t, permissions, "form-1")
	if form.Status != "pending" || form.ToolName != "input_form" || form.Action != "Deployment settings" {
		t.Fatalf("unexpected input-form permission: %+v", form)
	}
	if got, want := form.Payload["interactionType"], "input_form"; got != want {
		t.Fatalf("unexpected input-form interaction type: got %v want %v", got, want)
	}
	if len(form.Choices) != 2 || form.Choices[0] != "submit" || form.Choices[1] != "cancel" || form.DefaultChoice != "cancel" {
		t.Fatalf("unexpected input-form choices: %+v", form)
	}
	if fields, ok := form.Payload["fields"].([]any); !ok || len(fields) != 2 {
		t.Fatalf("expected input-form fields to be preserved, got %+v", form.Payload["fields"])
	}
	assertTimelineKinds(t, svc.Chat.Timeline(conversation.ID, 0, 50), "permission.requested")
}

func TestQueuedMessageLifecycle(t *testing.T) {
	svc, _ := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}
	queued, err := svc.Chat.EnqueueMessage(conversation.ID, "first", "web", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	queued, err = svc.Chat.UpdateQueuedMessage(conversation.ID, queued.ID, "first edited", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if queued.Status != "queued" || queued.Content != "first edited" {
		t.Fatalf("unexpected edited queued message: %+v", queued)
	}
	cancelled, err := svc.Chat.CancelQueuedMessage(conversation.ID, queued.ID)
	if err != nil {
		t.Fatal(err)
	}
	if cancelled.Status != "cancelled" {
		t.Fatalf("expected cancelled queued message, got %+v", cancelled)
	}

	scheduled, err := svc.Chat.EnqueueMessage(conversation.ID, "later", "web", "2099-01-01T00:00:00Z", nil)
	if err != nil {
		t.Fatal(err)
	}
	if scheduled.Status != "scheduled" {
		t.Fatalf("expected scheduled message, got %+v", scheduled)
	}
	result, err := svc.Chat.SendQueuedMessage(conversation.ID, scheduled.ID)
	if err != nil {
		t.Fatal(err)
	}
	messages := result["messages"].([]domain.ChatMessage)
	consumed := result["queuedMessage"].(domain.QueuedMessage)
	if len(messages) != 1 || messages[0].Content != "later" || messages[0].TurnID == "" {
		t.Fatalf("unexpected sent queued result: %+v", result)
	}
	if consumed.Status != "consumed" || consumed.TurnID != messages[0].TurnID || consumed.ConsumedAt == "" {
		t.Fatalf("unexpected consumed queued message: %+v", consumed)
	}
	assertTimelineKinds(t, svc.Chat.Timeline(conversation.ID, 0, 50), "queue.created", "queue.updated", "queue.cancelled", "queue.consumed")
}

func TestScheduledMessagesAreSentWhenDue(t *testing.T) {
	svc, _ := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 6, 11, 12, 0, 0, 0, time.UTC)
	due, err := svc.Chat.EnqueueMessage(conversation.ID, "due scheduled prompt", "web", now.Add(-time.Minute).Format(time.RFC3339), nil)
	if err != nil {
		t.Fatal(err)
	}
	future, err := svc.Chat.EnqueueMessage(conversation.ID, "future scheduled prompt", "web", now.Add(time.Hour).Format(time.RFC3339), nil)
	if err != nil {
		t.Fatal(err)
	}
	sent, err := svc.Chat.SendDueScheduledMessages(now)
	if err != nil {
		t.Fatal(err)
	}
	if len(sent) != 1 || sent[0].ID != due.ID || sent[0].Status != "consumed" || sent[0].TurnID == "" || sent[0].ConsumedAt == "" {
		t.Fatalf("expected only due scheduled message to be consumed, got %+v", sent)
	}
	messages := svc.Chat.Messages(conversation.ID)
	if len(messages) != 1 || messages[0].Content != "due scheduled prompt" || messages[0].TurnID != sent[0].TurnID {
		t.Fatalf("expected due scheduled prompt to create a real user turn, messages=%+v sent=%+v", messages, sent)
	}
	stillFuture, ok := svc.Store.QueuedMessage(conversation.ID, future.ID)
	if !ok || stillFuture.Status != "scheduled" || stillFuture.ConsumedAt != "" || stillFuture.TurnID != "" {
		t.Fatalf("future scheduled message should remain scheduled, got %+v ok=%v", stillFuture, ok)
	}
	assertTimelineKinds(t, svc.Chat.Timeline(conversation.ID, 0, 50), "queue.created", "message.stream", "turn.requested", "queue.consumed")
}

func TestAgentSessionLockConflictAndRelease(t *testing.T) {
	svc, _ := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}
	session, err := svc.Agent.Bind(conversation.ID, "pane-1", "fake")
	if err != nil {
		t.Fatal(err)
	}
	session, err = svc.Agent.AcquireLock(session.ID, "web", "turn-1", nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if session.LockOwner == nil || *session.LockOwner != "web" || session.Status != "running" {
		t.Fatalf("unexpected locked session: %+v", session)
	}
	if _, err := svc.Agent.AcquireLock(session.ID, "terminal", "turn-2", nil, ""); err == nil {
		t.Fatal("expected terminal lock conflict")
	}
	session, err = svc.Agent.ReleaseLock(session.ID, "web", "idle")
	if err != nil {
		t.Fatal(err)
	}
	if session.LockOwner != nil || session.Status != "idle" {
		t.Fatalf("unexpected released session: %+v", session)
	}
}

func TestAgentSessionCancelCanCrossOwner(t *testing.T) {
	svc, _ := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}
	session, err := svc.Agent.Bind(conversation.ID, "pane-1", "fake")
	if err != nil {
		t.Fatal(err)
	}
	session, err = svc.Agent.AcquireLock(session.ID, "terminal", "turn-1", nil, "")
	if err != nil {
		t.Fatal(err)
	}
	session, err = svc.Agent.Cancel(session.ID, "web")
	if err != nil {
		t.Fatal(err)
	}
	if session.LockOwner == nil || *session.LockOwner != "terminal" || session.Status != "cancelling" {
		t.Fatalf("unexpected cancelling session: %+v", session)
	}
}

func TestAgentLifecycleProjectionTracksPendingPermissionAndClosed(t *testing.T) {
	svc, _ := newTestServices(t)
	conversation, err := svc.Chat.CreateConversation("", "test")
	if err != nil {
		t.Fatal(err)
	}
	session, err := svc.Agent.Bind(conversation.ID, "pane-1", "fake")
	if err != nil {
		t.Fatal(err)
	}
	session, err = svc.Agent.Update(session.ID, "", "", "initializing", "launch requested", "")
	if err != nil {
		t.Fatal(err)
	}
	if session.Status != "initializing" || session.StatusReason != "launch requested" {
		t.Fatalf("expected initializing session, got %+v", session)
	}
	result, err := svc.Chat.Send(conversation.ID, "needs approval", "web", nil)
	if err != nil {
		t.Fatal(err)
	}
	turnID := result["messages"].([]domain.ChatMessage)[0].TurnID
	session = svc.Agent.Sessions(conversation.ID)[0]
	if session.Status != "pending_turn" || session.TurnID == nil || *session.TurnID != turnID {
		t.Fatalf("expected pending turn projection, got %+v", session)
	}
	session, err = svc.Agent.AcquireLock(session.ID, "web", turnID, nil, "provider-1")
	if err != nil {
		t.Fatal(err)
	}
	if session.Status != "running" || session.ProviderSessionID != "provider-1" {
		t.Fatalf("expected running provider session, got %+v", session)
	}
	_, err = svc.Chat.RequestPermission(conversation.ID, domain.PermissionRequest{
		ID:      "permission-1",
		TurnID:  turnID,
		Action:  "npm test",
		Status:  "pending",
		Choices: []string{"allow", "deny"},
	})
	if err != nil {
		t.Fatal(err)
	}
	session = svc.Agent.Sessions(conversation.ID)[0]
	if session.Status != "blocked_on_permission" || session.TurnID == nil || *session.TurnID != turnID {
		t.Fatalf("expected blocked session, got %+v", session)
	}
	if _, err := svc.Chat.RespondPermission(conversation.ID, "permission-1", "allow", "web"); err != nil {
		t.Fatal(err)
	}
	session = svc.Agent.Sessions(conversation.ID)[0]
	if session.Status != "running" {
		t.Fatalf("expected running after permission response, got %+v", session)
	}
	session, err = svc.Agent.ReleaseLock(session.ID, "web", "idle")
	if err != nil {
		t.Fatal(err)
	}
	if session.Status != "idle" {
		t.Fatalf("expected idle release, got %+v", session)
	}
	session, err = svc.Agent.Update(session.ID, "", "", "closed", "controller stopped", "")
	if err != nil {
		t.Fatal(err)
	}
	if session.Status != "closed" || session.LockOwner != nil || session.TurnID != nil {
		t.Fatalf("expected closed session cleanup, got %+v", session)
	}
	if _, err := svc.Agent.AcquireLock(session.ID, "web", turnID, nil, ""); err == nil {
		t.Fatal("expected closed session lock to fail")
	}
	assertTimelineKinds(t, svc.Chat.Timeline(conversation.ID, 0, 100), "agent.lifecycle.changed", "permission.requested", "permission.responded")
}

func nextEvent(t *testing.T, ch chan domain.Event) domain.Event {
	t.Helper()
	select {
	case event := <-ch:
		return event
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for event")
		return domain.Event{}
	}
}

func assertTimelineKinds(t *testing.T, timeline []domain.TimelineEvent, kinds ...string) {
	t.Helper()
	seen := map[string]bool{}
	for _, event := range timeline {
		if event.Seq == 0 || event.Epoch == "" || event.CreatedAt == "" {
			t.Fatalf("timeline event missing authority fields: %+v", event)
		}
		seen[event.Kind] = true
	}
	for _, kind := range kinds {
		if !seen[kind] {
			t.Fatalf("timeline missing kind %q in %+v", kind, timeline)
		}
	}
}

func findPermission(t *testing.T, permissions []domain.PermissionRequest, id string) domain.PermissionRequest {
	t.Helper()
	for _, permission := range permissions {
		if permission.ID == id {
			return permission
		}
	}
	t.Fatalf("permission %q missing in %+v", id, permissions)
	return domain.PermissionRequest{}
}
