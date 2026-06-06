package events

import (
	"encoding/json"
	"sync"

	"evcod/core/internal/domain"
)

type Hub struct {
	mu          sync.RWMutex
	subscribers map[chan domain.Event]struct{}
}

func NewHub() *Hub {
	return &Hub{subscribers: map[chan domain.Event]struct{}{}}
}

func (h *Hub) Subscribe() chan domain.Event {
	ch := make(chan domain.Event, 64)
	h.mu.Lock()
	h.subscribers[ch] = struct{}{}
	h.mu.Unlock()
	return ch
}

func (h *Hub) Unsubscribe(ch chan domain.Event) {
	h.mu.Lock()
	delete(h.subscribers, ch)
	close(ch)
	h.mu.Unlock()
}

func (h *Hub) Publish(event string, payload map[string]any) {
	item := domain.Event{Type: "event", Event: event, Payload: payload}
	h.mu.RLock()
	defer h.mu.RUnlock()
	for ch := range h.subscribers {
		select {
		case ch <- item:
		default:
		}
	}
}

func Marshal(event domain.Event) ([]byte, error) {
	return json.Marshal(event)
}
