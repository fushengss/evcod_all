package events

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"testing"

	"evcod/core/internal/domain"
)

func TestMarshalBinaryTerminalOutput(t *testing.T) {
	frame := []byte{0, 1, 'h', 'i', 255}
	encoded, ok, err := MarshalBinaryTerminalOutput(domain.Event{
		Type:  "event",
		Event: "terminalOutput",
		Payload: map[string]any{
			"paneId":          "pane-1",
			"protocolVersion": float64(1),
			"op":              "output",
			"seq":             float64(3),
			"data":            base64.StdEncoding.EncodeToString(frame),
			"encoding":        "base64",
			"byteLength":      len(frame),
			"timestamp":       "2026-06-11T00:00:00Z",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !ok {
		t.Fatal("expected terminal output to be encoded as a binary frame")
	}
	if !bytes.HasPrefix(encoded, binaryTerminalOutputMagic) {
		t.Fatalf("missing binary terminal frame magic: %q", encoded[:len(binaryTerminalOutputMagic)])
	}
	offset := len(binaryTerminalOutputMagic)
	headerLength := int(binary.BigEndian.Uint32(encoded[offset : offset+4]))
	offset += 4
	var header domain.Event
	if err := json.Unmarshal(encoded[offset:offset+headerLength], &header); err != nil {
		t.Fatal(err)
	}
	if header.Event != "terminalOutput" || header.Payload["encoding"] != "binary" || header.Payload["data"] != nil {
		t.Fatalf("unexpected binary terminal header: %+v", header)
	}
	if !bytes.Equal(encoded[offset+headerLength:], frame) {
		t.Fatalf("unexpected binary frame bytes: %v", encoded[offset+headerLength:])
	}
}

func TestMarshalBinaryTerminalOutputSkipsOtherEvents(t *testing.T) {
	_, ok, err := MarshalBinaryTerminalOutput(domain.Event{Type: "event", Event: "message.stream"})
	if err != nil {
		t.Fatal(err)
	}
	if ok {
		t.Fatal("non-terminal event should not use binary terminal frame encoding")
	}
}
