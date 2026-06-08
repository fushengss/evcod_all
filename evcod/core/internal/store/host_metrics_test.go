package store

import (
	"path/filepath"
	"testing"
	"time"

	"evcod/core/internal/domain"
)

func TestAddHostMetricSampleCompactsIOFields(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}

	now := time.Date(2026, 6, 9, 10, 0, 0, 0, time.UTC)
	samples := []domain.HostMetricSample{
		{
			Timestamp:               now.Format(time.RFC3339Nano),
			CPUPercent:              10,
			MemoryUsedPercent:       20,
			DiskUsedPercent:         30,
			DiskReadBytesPerSecond:  100,
			DiskWriteBytesPerSecond: 200,
			NetworkRxBytesPerSecond: 300,
			NetworkTxBytesPerSecond: 400,
		},
		{
			Timestamp:               now.Add(20 * time.Second).Format(time.RFC3339Nano),
			CPUPercent:              30,
			MemoryUsedPercent:       40,
			DiskUsedPercent:         50,
			DiskReadBytesPerSecond:  300,
			DiskWriteBytesPerSecond: 600,
			NetworkRxBytesPerSecond: 900,
			NetworkTxBytesPerSecond: 1200,
		},
	}
	for _, sample := range samples {
		if err := st.AddHostMetricSample(sample, 7*24*time.Hour); err != nil {
			t.Fatal(err)
		}
	}

	got := st.HostMetricSamples()
	if len(got) != 1 {
		t.Fatalf("expected compacted sample, got %d", len(got))
	}
	if got[0].CPUPercent != 20 || got[0].MemoryUsedPercent != 30 || got[0].DiskUsedPercent != 40 {
		t.Fatalf("unexpected percent averages: %+v", got[0])
	}
	if got[0].DiskReadBytesPerSecond != 200 || got[0].DiskWriteBytesPerSecond != 400 {
		t.Fatalf("unexpected disk io averages: %+v", got[0])
	}
	if got[0].NetworkRxBytesPerSecond != 600 || got[0].NetworkTxBytesPerSecond != 800 {
		t.Fatalf("unexpected network io averages: %+v", got[0])
	}
	if got[0].SampleCount != 2 {
		t.Fatalf("expected sample count 2, got %d", got[0].SampleCount)
	}
}
