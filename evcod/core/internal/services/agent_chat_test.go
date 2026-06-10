package services

import (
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
	session, err = svc.Agent.AcquireLock(session.ID, "web", "turn-1", nil)
	if err != nil {
		t.Fatal(err)
	}
	if session.LockOwner == nil || *session.LockOwner != "web" || session.Status != "running" {
		t.Fatalf("unexpected locked session: %+v", session)
	}
	if _, err := svc.Agent.AcquireLock(session.ID, "terminal", "turn-2", nil); err == nil {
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
	session, err = svc.Agent.AcquireLock(session.ID, "terminal", "turn-1", nil)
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
