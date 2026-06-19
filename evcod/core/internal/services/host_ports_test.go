package services

import "testing"

func TestParseLsofPorts(t *testing.T) {
	output := `COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME
rapportd  494   fu    6u  IPv4  0x1      0t0  TCP *:50847 (LISTEN)
evcod    1234   fu   20u  IPv4  0x2      0t0  TCP 127.0.0.1:10065 (LISTEN)
identity  503   fu   10u  IPv4  0x3      0t0  UDP *:*
sharing   517   fu    4u  IPv4  0x4      0t0  UDP *:5353
remote    600   fu    9u  IPv6  0x5      0t0  TCP [fe80::1]:50847->[fe80::2]:52609 (ESTABLISHED)
`
	ports := parseLsofPorts(output, map[int]string{1234: "evcod-core"})
	if len(ports) != 4 {
		t.Fatalf("unexpected port count: got %d %#v", len(ports), ports)
	}
	if ports[0].Protocol != "TCP" || ports[0].LocalAddress != "*" || ports[0].LocalPort != "50847" || ports[0].State != "LISTEN" || ports[0].PID != 494 || ports[0].ProcessName != "rapportd" {
		t.Fatalf("unexpected first port: %#v", ports[0])
	}
	if ports[1].ProcessName != "evcod-core" || ports[1].LocalAddress != "127.0.0.1" || ports[1].LocalPort != "10065" {
		t.Fatalf("unexpected process-name fallback: %#v", ports[1])
	}
	if ports[2].Protocol != "UDP" || ports[2].LocalPort != "5353" {
		t.Fatalf("unexpected udp port: %#v", ports[2])
	}
	if ports[3].State != "ESTABLISHED" || ports[3].LocalAddress != "fe80::1" || ports[3].LocalPort != "50847" {
		t.Fatalf("unexpected established ipv6 port: %#v", ports[3])
	}
}
