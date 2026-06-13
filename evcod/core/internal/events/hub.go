package events

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"sync"

	"evcod/core/internal/domain"
)

var binaryTerminalOutputMagic = []byte("EVCODT1\n")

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

func MarshalBinaryTerminalOutput(event domain.Event) ([]byte, bool, error) {
	if event.Type != "event" || event.Event != "terminalOutput" || event.Payload == nil {
		return nil, false, nil
	}
	data, ok := event.Payload["data"].(string)
	if !ok || data == "" {
		return nil, false, nil
	}
	encoding, _ := event.Payload["encoding"].(string)
	if encoding != "base64" {
		return nil, false, nil
	}
	frame, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return nil, false, err
	}
	payload := make(map[string]any, len(event.Payload))
	for key, value := range event.Payload {
		if key == "data" {
			continue
		}
		payload[key] = value
	}
	payload["encoding"] = "binary"
	payload["byteLength"] = len(frame)
	header, err := json.Marshal(domain.Event{Type: event.Type, Event: event.Event, Payload: payload})
	if err != nil {
		return nil, false, err
	}
	out := make([]byte, 0, len(binaryTerminalOutputMagic)+4+len(header)+len(frame))
	out = append(out, binaryTerminalOutputMagic...)
	var headerLength [4]byte
	binary.BigEndian.PutUint32(headerLength[:], uint32(len(header)))
	out = append(out, headerLength[:]...)
	out = append(out, header...)
	out = append(out, frame...)
	return out, true, nil
}
