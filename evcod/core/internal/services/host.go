package services

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"evcod/core/internal/domain"
	"evcod/core/internal/events"
	"evcod/core/internal/platform"
	"evcod/core/internal/store"
)

const (
	hostHistoryRetention  = 7 * 24 * time.Hour
	hostCollectInterval   = 30 * time.Second
	hostPersistInterval   = time.Minute
	hostPerformanceTTL    = 3 * time.Second
	powerShellUTF8Prelude = `[Console]::InputEncoding=[System.Text.Encoding]::UTF8; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; `
)

type HostService struct {
	store             *store.Store
	runtime           platform.Runtime
	events            *events.Hub
	mu                sync.Mutex
	started           bool
	lastCPU           hostCPUTimes
	hasCPU            bool
	lastPerformance   domain.HostPerformance
	lastPerformanceAt time.Time
	hasPerformance    bool
	lastDiskIO        hostIOCounters
	lastNetworkIO     hostIOCounters
	lastPersist       time.Time
}

type hostCPUTimes struct {
	total uint64
	idle  uint64
}

type hostIOCounters struct {
	readOrRx  int64
	writeOrTx int64
	timestamp time.Time
	ready     bool
}

func NewHostService(st *store.Store, runtime platform.Runtime, hub *events.Hub) *HostService {
	return &HostService{store: st, runtime: runtime, events: hub}
}

func (s *HostService) Start(ctx context.Context) {
	s.mu.Lock()
	if s.started {
		s.mu.Unlock()
		return
	}
	s.started = true
	s.mu.Unlock()

	go func() {
		_ = s.collectAndPersist()
		ticker := time.NewTicker(hostCollectInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_ = s.collectAndPersist()
			}
		}
	}()
}

func (s *HostService) Overview() domain.HostOverview {
	hostname, _ := os.Hostname()
	cwd, _ := os.Getwd()
	home, _ := os.UserHomeDir()
	return domain.HostOverview{
		Hostname:         hostname,
		OS:               goruntime.GOOS,
		Arch:             goruntime.GOARCH,
		Platform:         s.runtime.Name(),
		GoVersion:        goruntime.Version(),
		CPUCount:         goruntime.NumCPU(),
		CWD:              cwd,
		HomeDir:          home,
		TempDir:          os.TempDir(),
		DefaultShell:     s.runtime.DefaultShell(),
		DefaultStatePath: s.runtime.DefaultStatePath(),
		UptimeSeconds:    hostUptimeSeconds(),
	}
}

func (s *HostService) Performance() (domain.HostPerformance, error) {
	now := time.Now().UTC()
	s.mu.Lock()
	if s.hasPerformance && now.Sub(s.lastPerformanceAt) < hostPerformanceTTL {
		perf := s.lastPerformance
		s.mu.Unlock()
		return perf, nil
	}
	s.mu.Unlock()
	return s.collectPerformance()
}

func (s *HostService) collectPerformance() (domain.HostPerformance, error) {
	cpu := s.cpuPercent()
	memory := hostMemoryUsage()
	disks := hostDiskUsage()
	disk := aggregateDiskUsage(disks)
	load := hostLoadAverage()
	diskIO := s.diskIO()
	networkIO := s.networkIO()
	perf := domain.HostPerformance{
		Timestamp:   store.Now(),
		CPUPercent:  hostRound(cpu),
		LoadAverage: load,
		Memory:      memory,
		Disk:        disk,
		Disks:       disks,
		DiskIO:      diskIO,
		NetworkIO:   networkIO,
	}
	s.cachePerformance(perf)
	return perf, nil
}

func (s *HostService) cachePerformance(perf domain.HostPerformance) {
	s.mu.Lock()
	s.lastPerformance = perf
	s.lastPerformanceAt = time.Now().UTC()
	s.hasPerformance = true
	s.mu.Unlock()
}

func (s *HostService) History(limit int) domain.HostHistory {
	if limit > 2000 {
		limit = 2000
	}
	samples := s.store.HostMetricSamples()
	if len(samples) == 0 {
		_ = s.collectAndPersist()
		samples = s.store.HostMetricSamples()
	}
	if limit > 0 && len(samples) > limit {
		samples = samples[len(samples)-limit:]
	}
	return domain.HostHistory{
		RetentionDays: 7,
		Buckets: []domain.HostHistoryBucket{
			{Label: "0-6h", MaxAgeSeconds: int64((6 * time.Hour).Seconds()), IntervalSeconds: int64(time.Minute.Seconds())},
			{Label: "6-24h", MaxAgeSeconds: int64((24 * time.Hour).Seconds()), IntervalSeconds: int64((5 * time.Minute).Seconds())},
			{Label: "1-7d", MaxAgeSeconds: int64(hostHistoryRetention.Seconds()), IntervalSeconds: int64((30 * time.Minute).Seconds())},
		},
		Samples: samples,
	}
}

func (s *HostService) Interfaces() ([]domain.HostIPInterface, error) {
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil, err
	}
	out := make([]domain.HostIPInterface, 0, len(interfaces))
	for _, item := range interfaces {
		addrs, _ := item.Addrs()
		addresses := make([]string, 0, len(addrs))
		for _, addr := range addrs {
			addresses = append(addresses, addr.String())
		}
		flags := []string{}
		for _, flag := range strings.Split(item.Flags.String(), "|") {
			if strings.TrimSpace(flag) != "" {
				flags = append(flags, flag)
			}
		}
		out = append(out, domain.HostIPInterface{
			Name:         item.Name,
			HardwareAddr: item.HardwareAddr.String(),
			Flags:        flags,
			Addresses:    addresses,
		})
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out, nil
}

func (s *HostService) Processes() ([]domain.HostProcess, error) {
	if goruntime.GOOS == "windows" {
		return windowsProcesses()
	}
	return unixProcesses()
}

func (s *HostService) Ports() ([]domain.HostPort, error) {
	processes, _ := s.Processes()
	processNames := map[int]string{}
	for _, process := range processes {
		processNames[process.PID] = process.Name
	}
	var ports []domain.HostPort
	var err error
	if goruntime.GOOS == "windows" {
		ports, err = windowsPorts(processNames)
	} else {
		ports, err = unixPorts(processNames)
	}
	sort.Slice(ports, func(i, j int) bool {
		left, _ := strconv.Atoi(ports[i].LocalPort)
		right, _ := strconv.Atoi(ports[j].LocalPort)
		if left != right {
			return left < right
		}
		if ports[i].Protocol != ports[j].Protocol {
			return ports[i].Protocol < ports[j].Protocol
		}
		return ports[i].LocalAddress < ports[j].LocalAddress
	})
	return ports, err
}

func (s *HostService) ListFiles(path string) (domain.HostFileListing, error) {
	if strings.TrimSpace(path) == "" {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			path = home
		} else if cwd, err := os.Getwd(); err == nil {
			path = cwd
		}
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return domain.HostFileListing{}, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return domain.HostFileListing{}, err
	}
	if !info.IsDir() {
		abs = filepath.Dir(abs)
	}
	entries, err := os.ReadDir(abs)
	if err != nil {
		return domain.HostFileListing{}, err
	}
	out := make([]domain.HostFileEntry, 0, len(entries))
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil {
			continue
		}
		modified := info.ModTime().UTC().Format(time.RFC3339Nano)
		out = append(out, domain.HostFileEntry{
			Name:       entry.Name(),
			Path:       filepath.Join(abs, entry.Name()),
			IsDir:      entry.IsDir(),
			Size:       info.Size(),
			ModifiedAt: &modified,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].IsDir != out[j].IsDir {
			return out[i].IsDir
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	parent := filepath.Dir(abs)
	var parentPtr *string
	if parent != abs {
		parentPtr = &parent
	}
	return domain.HostFileListing{Path: abs, Parent: parentPtr, Entries: out}, nil
}

func (s *HostService) collectAndPersist() error {
	perf, err := s.collectPerformance()
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	shouldPersist := s.shouldPersist(now)
	if !shouldPersist {
		if s.events != nil {
			s.events.Publish("host.metrics.sampled", map[string]any{"sample": perf, "timestamp": store.Now()})
		}
		return nil
	}
	sample := domain.HostMetricSample{
		Timestamp:               perf.Timestamp,
		CPUPercent:              perf.CPUPercent,
		MemoryUsedPercent:       perf.Memory.UsedPercent,
		DiskUsedPercent:         perf.Disk.UsedPercent,
		DiskReadBytesPerSecond:  perf.DiskIO.ReadBytesPerSecond,
		DiskWriteBytesPerSecond: perf.DiskIO.WriteBytesPerSecond,
		NetworkRxBytesPerSecond: perf.NetworkIO.RxBytesPerSecond,
		NetworkTxBytesPerSecond: perf.NetworkIO.TxBytesPerSecond,
		SampleCount:             1,
	}
	if err := s.store.AddHostMetricSample(sample, hostHistoryRetention); err != nil {
		return err
	}
	if s.events != nil {
		s.events.Publish("host.metrics.sampled", map[string]any{"sample": sample, "timestamp": store.Now()})
	}
	return nil
}

func (s *HostService) shouldPersist(now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.lastPersist.IsZero() || now.Sub(s.lastPersist) >= hostPersistInterval {
		s.lastPersist = now
		return true
	}
	return false
}

func (s *HostService) cpuPercent() float64 {
	switch goruntime.GOOS {
	case "linux":
		current, ok := readLinuxCPUTimes()
		if !ok {
			return 0
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if !s.hasCPU {
			s.lastCPU = current
			s.hasCPU = true
			return 0
		}
		totalDelta := current.total - s.lastCPU.total
		idleDelta := current.idle - s.lastCPU.idle
		s.lastCPU = current
		if totalDelta == 0 || idleDelta > totalDelta {
			return 0
		}
		return (1 - float64(idleDelta)/float64(totalDelta)) * 100
	case "windows":
		out, err := runPowerShell(2500*time.Millisecond, "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average")
		if err != nil {
			return 0
		}
		value, _ := strconv.ParseFloat(strings.TrimSpace(out), 64)
		return value
	case "darwin":
		out, err := runHostCommand(2500*time.Millisecond, "sh", "-c", "top -l 1 -n 0 | grep 'CPU usage'")
		if err != nil {
			return 0
		}
		lower := strings.ToLower(out)
		idx := strings.Index(lower, "idle")
		if idx < 0 {
			return 0
		}
		before := strings.TrimSpace(lower[:idx])
		fields := strings.Fields(before)
		if len(fields) == 0 {
			return 0
		}
		idleText := strings.TrimSuffix(fields[len(fields)-1], "%")
		idle, _ := strconv.ParseFloat(idleText, 64)
		return 100 - idle
	default:
		return 0
	}
}

func readLinuxCPUTimes() (hostCPUTimes, bool) {
	file, err := os.Open("/proc/stat")
	if err != nil {
		return hostCPUTimes{}, false
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	if !scanner.Scan() {
		return hostCPUTimes{}, false
	}
	fields := strings.Fields(scanner.Text())
	if len(fields) < 5 || fields[0] != "cpu" {
		return hostCPUTimes{}, false
	}
	var values []uint64
	for _, field := range fields[1:] {
		value, _ := strconv.ParseUint(field, 10, 64)
		values = append(values, value)
	}
	var total uint64
	for _, value := range values {
		total += value
	}
	idle := values[3]
	if len(values) > 4 {
		idle += values[4]
	}
	return hostCPUTimes{total: total, idle: idle}, true
}

func hostMemoryUsage() domain.HostResourceUsage {
	switch goruntime.GOOS {
	case "linux":
		if usage, ok := linuxMemoryUsage(); ok {
			return usage
		}
	case "windows":
		if usage, ok := windowsMemoryUsage(); ok {
			return usage
		}
	case "darwin":
		if usage, ok := darwinMemoryUsage(); ok {
			return usage
		}
	}
	return domain.HostResourceUsage{}
}

func linuxMemoryUsage() (domain.HostResourceUsage, bool) {
	file, err := os.Open("/proc/meminfo")
	if err != nil {
		return domain.HostResourceUsage{}, false
	}
	defer file.Close()
	values := map[string]int64{}
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 2 {
			continue
		}
		key := strings.TrimSuffix(fields[0], ":")
		value, _ := strconv.ParseInt(fields[1], 10, 64)
		values[key] = value * 1024
	}
	total := values["MemTotal"]
	free := values["MemAvailable"]
	if free == 0 {
		free = values["MemFree"] + values["Buffers"] + values["Cached"]
	}
	return resourceUsage(total, free), total > 0
}

func windowsMemoryUsage() (domain.HostResourceUsage, bool) {
	script := `$os=Get-CimInstance Win32_OperatingSystem; [pscustomobject]@{total=([int64]$os.TotalVisibleMemorySize)*1024; free=([int64]$os.FreePhysicalMemory)*1024} | ConvertTo-Json -Compress`
	out, err := runPowerShell(2500*time.Millisecond, script)
	if err != nil {
		return domain.HostResourceUsage{}, false
	}
	var payload struct {
		Total int64 `json:"total"`
		Free  int64 `json:"free"`
	}
	if err := json.Unmarshal([]byte(out), &payload); err != nil {
		return domain.HostResourceUsage{}, false
	}
	return resourceUsage(payload.Total, payload.Free), payload.Total > 0
}

func darwinMemoryUsage() (domain.HostResourceUsage, bool) {
	totalOut, err := runHostCommand(1500*time.Millisecond, "sysctl", "-n", "hw.memsize")
	if err != nil {
		return domain.HostResourceUsage{}, false
	}
	total, _ := strconv.ParseInt(strings.TrimSpace(totalOut), 10, 64)
	out, err := runHostCommand(1500*time.Millisecond, "vm_stat")
	if err != nil {
		return domain.HostResourceUsage{}, false
	}
	pageSize := int64(4096)
	freePages := int64(0)
	for _, line := range strings.Split(out, "\n") {
		if strings.Contains(line, "page size of") {
			fields := strings.Fields(line)
			for i, field := range fields {
				if field == "of" && i+1 < len(fields) {
					pageSize, _ = strconv.ParseInt(fields[i+1], 10, 64)
				}
			}
		}
		if strings.HasPrefix(line, "Pages free:") || strings.HasPrefix(line, "Pages inactive:") || strings.HasPrefix(line, "Pages speculative:") {
			fields := strings.Fields(strings.ReplaceAll(line, ".", ""))
			value, _ := strconv.ParseInt(fields[len(fields)-1], 10, 64)
			freePages += value
		}
	}
	return resourceUsage(total, freePages*pageSize), total > 0
}

func hostDiskUsage() []domain.HostDiskPartition {
	if goruntime.GOOS == "windows" {
		if usage, ok := windowsDiskUsage(); ok {
			return usage
		}
	}
	if usage, ok := unixDiskUsage(); ok {
		return usage
	}
	return nil
}

func windowsDiskUsage() ([]domain.HostDiskPartition, bool) {
	script := `$json=Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID,VolumeName,FileSystem,Size,FreeSpace | ConvertTo-Json -Compress; [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]$json))`
	out, err := runPowerShell(2500*time.Millisecond, script)
	if err != nil {
		return nil, false
	}
	payload, err := base64.StdEncoding.DecodeString(strings.TrimSpace(out))
	if err != nil {
		return nil, false
	}
	var rows []struct {
		DeviceID   string `json:"DeviceID"`
		VolumeName string `json:"VolumeName"`
		FileSystem string `json:"FileSystem"`
		Size       int64  `json:"Size"`
		FreeSpace  int64  `json:"FreeSpace"`
	}
	if err := decodeJSONList(payload, &rows); err != nil {
		return nil, false
	}
	partitions := make([]domain.HostDiskPartition, 0, len(rows))
	for _, row := range rows {
		if row.Size <= 0 {
			continue
		}
		name := row.DeviceID
		if row.VolumeName != "" {
			name = row.DeviceID + " " + row.VolumeName
		}
		partitions = append(partitions, domain.HostDiskPartition{
			Name:       name,
			MountPoint: row.DeviceID + string(filepath.Separator),
			FileSystem: row.FileSystem,
			Usage:      resourceUsage(row.Size, row.FreeSpace),
		})
	}
	return partitions, len(partitions) > 0
}

func unixDiskUsage() ([]domain.HostDiskPartition, bool) {
	args := []string{"-kP", "-T"}
	if goruntime.GOOS == "darwin" {
		args = []string{"-kP"}
	}
	out, err := runHostCommand(1500*time.Millisecond, "df", args...)
	if err != nil {
		return nil, false
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) < 2 {
		return nil, false
	}
	partitions := make([]domain.HostDiskPartition, 0, len(lines)-1)
	for _, line := range lines[1:] {
		fields := strings.Fields(line)
		if goruntime.GOOS == "darwin" {
			if len(fields) < 6 {
				continue
			}
			total, _ := strconv.ParseInt(fields[1], 10, 64)
			used, _ := strconv.ParseInt(fields[2], 10, 64)
			free, _ := strconv.ParseInt(fields[3], 10, 64)
			if total <= 0 {
				continue
			}
			partitions = append(partitions, domain.HostDiskPartition{
				Name:       fields[0],
				MountPoint: strings.Join(fields[5:], " "),
				Usage:      domain.HostResourceUsage{TotalBytes: total * 1024, UsedBytes: used * 1024, FreeBytes: free * 1024, UsedPercent: percent(used, total)},
			})
			continue
		}
		if len(fields) < 7 {
			continue
		}
		total, _ := strconv.ParseInt(fields[2], 10, 64)
		used, _ := strconv.ParseInt(fields[3], 10, 64)
		free, _ := strconv.ParseInt(fields[4], 10, 64)
		if total <= 0 {
			continue
		}
		partitions = append(partitions, domain.HostDiskPartition{
			Name:       fields[0],
			FileSystem: fields[1],
			MountPoint: strings.Join(fields[6:], " "),
			Usage:      domain.HostResourceUsage{TotalBytes: total * 1024, UsedBytes: used * 1024, FreeBytes: free * 1024, UsedPercent: percent(used, total)},
		})
	}
	return partitions, len(partitions) > 0
}

func aggregateDiskUsage(disks []domain.HostDiskPartition) domain.HostResourceUsage {
	var total, used, free int64
	for _, disk := range disks {
		total += disk.Usage.TotalBytes
		used += disk.Usage.UsedBytes
		free += disk.Usage.FreeBytes
	}
	if total <= 0 {
		return domain.HostResourceUsage{}
	}
	return domain.HostResourceUsage{TotalBytes: total, UsedBytes: used, FreeBytes: free, UsedPercent: percent(used, total)}
}

func (s *HostService) diskIO() domain.HostDiskIO {
	if goruntime.GOOS == "windows" {
		return windowsDiskIO()
	}
	readBytes, writeBytes, ok := diskIOCumulative()
	if !ok {
		return domain.HostDiskIO{}
	}
	rate := s.rateFromCounters(&s.lastDiskIO, readBytes, writeBytes)
	return domain.HostDiskIO{
		ReadBytesPerSecond:  rate.readOrRx,
		WriteBytesPerSecond: rate.writeOrTx,
		ReadBytes:           readBytes,
		WriteBytes:          writeBytes,
	}
}

func (s *HostService) networkIO() domain.HostNetworkIO {
	if goruntime.GOOS == "windows" {
		return windowsNetworkIO()
	}
	rxBytes, txBytes, ok := networkIOCumulative()
	if !ok {
		return domain.HostNetworkIO{}
	}
	rate := s.rateFromCounters(&s.lastNetworkIO, rxBytes, txBytes)
	return domain.HostNetworkIO{
		RxBytesPerSecond: rate.readOrRx,
		TxBytesPerSecond: rate.writeOrTx,
		RxBytes:          rxBytes,
		TxBytes:          txBytes,
	}
}

func (s *HostService) rateFromCounters(previous *hostIOCounters, readOrRx, writeOrTx int64) hostIOCounters {
	now := time.Now().UTC()
	s.mu.Lock()
	defer s.mu.Unlock()
	rate := hostIOCounters{timestamp: now, ready: true}
	if previous.ready {
		elapsed := now.Sub(previous.timestamp).Seconds()
		if elapsed > 0 {
			if readOrRx >= previous.readOrRx {
				rate.readOrRx = int64(float64(readOrRx-previous.readOrRx) / elapsed)
			}
			if writeOrTx >= previous.writeOrTx {
				rate.writeOrTx = int64(float64(writeOrTx-previous.writeOrTx) / elapsed)
			}
		}
	}
	*previous = hostIOCounters{readOrRx: readOrRx, writeOrTx: writeOrTx, timestamp: now, ready: true}
	return rate
}

func windowsDiskIO() domain.HostDiskIO {
	script := `Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'" | Select-Object DiskReadBytesPersec,DiskWriteBytesPersec | ConvertTo-Json -Compress`
	out, err := runPowerShell(2500*time.Millisecond, script)
	if err != nil {
		return domain.HostDiskIO{}
	}
	var payload struct {
		Read  int64 `json:"DiskReadBytesPersec"`
		Write int64 `json:"DiskWriteBytesPersec"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &payload); err != nil {
		return domain.HostDiskIO{}
	}
	return domain.HostDiskIO{ReadBytesPerSecond: payload.Read, WriteBytesPerSecond: payload.Write}
}

func windowsNetworkIO() domain.HostNetworkIO {
	script := `$items=Get-CimInstance Win32_PerfFormattedData_Tcpip_NetworkInterface; $rx=($items | Measure-Object -Property BytesReceivedPersec -Sum).Sum; $tx=($items | Measure-Object -Property BytesSentPersec -Sum).Sum; [pscustomobject]@{rx=[int64]$rx;tx=[int64]$tx} | ConvertTo-Json -Compress`
	out, err := runPowerShell(2500*time.Millisecond, script)
	if err != nil {
		return domain.HostNetworkIO{}
	}
	var payload struct {
		Rx int64 `json:"rx"`
		Tx int64 `json:"tx"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &payload); err != nil {
		return domain.HostNetworkIO{}
	}
	return domain.HostNetworkIO{RxBytesPerSecond: payload.Rx, TxBytesPerSecond: payload.Tx}
}

func diskIOCumulative() (int64, int64, bool) {
	if goruntime.GOOS != "linux" {
		return 0, 0, false
	}
	file, err := os.Open("/proc/diskstats")
	if err != nil {
		return 0, 0, false
	}
	defer file.Close()
	var readBytes, writeBytes int64
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 10 || !isPhysicalDisk(fields[2]) {
			continue
		}
		readSectors, _ := strconv.ParseInt(fields[5], 10, 64)
		writeSectors, _ := strconv.ParseInt(fields[9], 10, 64)
		readBytes += readSectors * 512
		writeBytes += writeSectors * 512
	}
	return readBytes, writeBytes, readBytes > 0 || writeBytes > 0
}

func isPhysicalDisk(name string) bool {
	if strings.HasPrefix(name, "loop") || strings.HasPrefix(name, "ram") || strings.HasPrefix(name, "fd") || strings.HasPrefix(name, "sr") {
		return false
	}
	if strings.HasPrefix(name, "nvme") {
		return strings.Count(name, "p") == 0
	}
	if len(name) > 0 {
		last := name[len(name)-1]
		if last >= '0' && last <= '9' {
			return false
		}
	}
	return true
}

func networkIOCumulative() (int64, int64, bool) {
	switch goruntime.GOOS {
	case "linux":
		return linuxNetworkIOCumulative()
	case "darwin":
		return darwinNetworkIOCumulative()
	default:
		return 0, 0, false
	}
}

func linuxNetworkIOCumulative() (int64, int64, bool) {
	file, err := os.Open("/proc/net/dev")
	if err != nil {
		return 0, 0, false
	}
	defer file.Close()
	var rxBytes, txBytes int64
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := scanner.Text()
		idx := strings.Index(line, ":")
		if idx < 0 {
			continue
		}
		name := strings.TrimSpace(line[:idx])
		if name == "lo" {
			continue
		}
		fields := strings.Fields(line[idx+1:])
		if len(fields) < 16 {
			continue
		}
		rx, _ := strconv.ParseInt(fields[0], 10, 64)
		tx, _ := strconv.ParseInt(fields[8], 10, 64)
		rxBytes += rx
		txBytes += tx
	}
	return rxBytes, txBytes, rxBytes > 0 || txBytes > 0
}

func darwinNetworkIOCumulative() (int64, int64, bool) {
	out, err := runHostCommand(1500*time.Millisecond, "netstat", "-ibn")
	if err != nil {
		return 0, 0, false
	}
	var rxBytes, txBytes int64
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 10 || fields[0] == "Name" || fields[0] == "lo0" || !strings.HasPrefix(fields[2], "<Link#") {
			continue
		}
		rx, _ := strconv.ParseInt(fields[6], 10, 64)
		tx, _ := strconv.ParseInt(fields[9], 10, 64)
		rxBytes += rx
		txBytes += tx
	}
	return rxBytes, txBytes, rxBytes > 0 || txBytes > 0
}

func hostLoadAverage() *float64 {
	switch goruntime.GOOS {
	case "linux":
		bytes, err := os.ReadFile("/proc/loadavg")
		if err != nil {
			return nil
		}
		fields := strings.Fields(string(bytes))
		if len(fields) == 0 {
			return nil
		}
		value, err := strconv.ParseFloat(fields[0], 64)
		if err != nil {
			return nil
		}
		return &value
	case "darwin":
		out, err := runHostCommand(1500*time.Millisecond, "sysctl", "-n", "vm.loadavg")
		if err != nil {
			return nil
		}
		cleaned := strings.NewReplacer("{", "", "}", "").Replace(out)
		fields := strings.Fields(cleaned)
		if len(fields) == 0 {
			return nil
		}
		value, err := strconv.ParseFloat(fields[0], 64)
		if err != nil {
			return nil
		}
		return &value
	default:
		return nil
	}
}

func hostUptimeSeconds() int64 {
	switch goruntime.GOOS {
	case "linux":
		bytes, err := os.ReadFile("/proc/uptime")
		if err != nil {
			return 0
		}
		fields := strings.Fields(string(bytes))
		if len(fields) == 0 {
			return 0
		}
		value, _ := strconv.ParseFloat(fields[0], 64)
		return int64(value)
	case "windows":
		out, err := runPowerShell(1500*time.Millisecond, `[int]((Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime).TotalSeconds`)
		if err != nil {
			return 0
		}
		value, _ := strconv.ParseInt(strings.TrimSpace(out), 10, 64)
		return value
	case "darwin":
		out, err := runHostCommand(1500*time.Millisecond, "sysctl", "-n", "kern.boottime")
		if err != nil {
			return 0
		}
		start := strings.Index(out, "sec = ")
		if start < 0 {
			return 0
		}
		part := out[start+len("sec = "):]
		end := strings.Index(part, ",")
		if end >= 0 {
			part = part[:end]
		}
		boot, _ := strconv.ParseInt(strings.TrimSpace(part), 10, 64)
		if boot == 0 {
			return 0
		}
		return time.Now().Unix() - boot
	default:
		return 0
	}
}

func windowsProcesses() ([]domain.HostProcess, error) {
	script := `Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize | ConvertTo-Json -Compress -Depth 2`
	out, err := runPowerShell(4500*time.Millisecond, script)
	if err != nil {
		return nil, err
	}
	type winProcess struct {
		ProcessID       int    `json:"ProcessId"`
		ParentProcessID int    `json:"ParentProcessId"`
		Name            string `json:"Name"`
		CommandLine     string `json:"CommandLine"`
		WorkingSetSize  int64  `json:"WorkingSetSize"`
	}
	var rows []winProcess
	if err := decodeJSONList([]byte(out), &rows); err != nil {
		return nil, err
	}
	processes := make([]domain.HostProcess, 0, len(rows))
	for _, row := range rows {
		processes = append(processes, domain.HostProcess{
			PID:         row.ProcessID,
			PPID:        row.ParentProcessID,
			Name:        row.Name,
			MemoryBytes: row.WorkingSetSize,
			Command:     row.CommandLine,
		})
	}
	return sortedLimitedProcesses(processes), nil
}

func unixProcesses() ([]domain.HostProcess, error) {
	out, err := runHostCommand(3500*time.Millisecond, "ps", "-eo", "pid=,ppid=,pcpu=,rss=,comm=,args=")
	if err != nil {
		return nil, err
	}
	processes := []domain.HostProcess{}
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 {
			continue
		}
		pid, _ := strconv.Atoi(fields[0])
		ppid, _ := strconv.Atoi(fields[1])
		cpu, _ := strconv.ParseFloat(fields[2], 64)
		rssKB, _ := strconv.ParseInt(fields[3], 10, 64)
		command := ""
		if len(fields) > 5 {
			command = strings.Join(fields[5:], " ")
		}
		processes = append(processes, domain.HostProcess{
			PID:         pid,
			PPID:        ppid,
			CPUPercent:  cpu,
			MemoryBytes: rssKB * 1024,
			Name:        fields[4],
			Command:     command,
		})
	}
	return sortedLimitedProcesses(processes), nil
}

func sortedLimitedProcesses(processes []domain.HostProcess) []domain.HostProcess {
	sort.Slice(processes, func(i, j int) bool {
		if processes[i].MemoryBytes != processes[j].MemoryBytes {
			return processes[i].MemoryBytes > processes[j].MemoryBytes
		}
		return processes[i].PID < processes[j].PID
	})
	if len(processes) > 500 {
		return processes[:500]
	}
	return processes
}

func windowsPorts(processNames map[int]string) ([]domain.HostPort, error) {
	outTCP, errTCP := runHostCommand(3500*time.Millisecond, "netstat", "-ano", "-p", "tcp")
	outUDP, errUDP := runHostCommand(3500*time.Millisecond, "netstat", "-ano", "-p", "udp")
	if errTCP != nil && errUDP != nil {
		return nil, errTCP
	}
	ports := append(parseWindowsNetstat(outTCP, "tcp", processNames), parseWindowsNetstat(outUDP, "udp", processNames)...)
	return ports, nil
}

func parseWindowsNetstat(output, protocol string, processNames map[int]string) []domain.HostPort {
	ports := []domain.HostPort{}
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 4 || !strings.EqualFold(fields[0], protocol) {
			continue
		}
		localAddress, localPort := splitAddressPort(fields[1])
		port := domain.HostPort{
			Protocol:     strings.ToUpper(protocol),
			LocalAddress: localAddress,
			LocalPort:    localPort,
		}
		if strings.EqualFold(protocol, "tcp") && len(fields) >= 5 {
			port.RemoteAddress, port.RemotePort = splitAddressPort(fields[2])
			port.State = fields[3]
			port.PID, _ = strconv.Atoi(fields[4])
		} else {
			port.RemoteAddress, port.RemotePort = splitAddressPort(fields[2])
			port.PID, _ = strconv.Atoi(fields[len(fields)-1])
		}
		port.ProcessName = processNames[port.PID]
		ports = append(ports, port)
	}
	return ports
}

func unixPorts(processNames map[int]string) ([]domain.HostPort, error) {
	if goruntime.GOOS == "darwin" {
		ports, err := lsofPorts(processNames)
		if err != nil {
			return []domain.HostPort{}, nil
		}
		return ports, nil
	}
	ports, err := ssPorts(processNames)
	if err == nil {
		return ports, nil
	}
	ports, err = lsofPorts(processNames)
	if err != nil {
		return []domain.HostPort{}, nil
	}
	return ports, nil
}

func ssPorts(processNames map[int]string) ([]domain.HostPort, error) {
	out, err := runHostCommand(3500*time.Millisecond, "ss", "-tunlp")
	if err != nil {
		return nil, err
	}
	ports := []domain.HostPort{}
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 || (fields[0] != "tcp" && fields[0] != "udp") {
			continue
		}
		localAddress, localPort := splitAddressPort(fields[4])
		pid := 0
		name := ""
		if len(fields) >= 7 {
			pid, name = parseSSProcess(fields[len(fields)-1])
			if name == "" {
				name = processNames[pid]
			}
		}
		ports = append(ports, domain.HostPort{
			Protocol:     strings.ToUpper(fields[0]),
			LocalAddress: localAddress,
			LocalPort:    localPort,
			State:        fields[1],
			PID:          pid,
			ProcessName:  name,
		})
	}
	return ports, nil
}

func lsofPorts(processNames map[int]string) ([]domain.HostPort, error) {
	out, err := runHostCommand(3500*time.Millisecond, "lsof", "-nP", "-iTCP", "-iUDP")
	if err != nil {
		return nil, err
	}
	return parseLsofPorts(out, processNames), nil
}

func parseLsofPorts(output string, processNames map[int]string) []domain.HostPort {
	ports := []domain.HostPort{}
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 9 || fields[0] == "COMMAND" {
			continue
		}
		protocol := strings.ToUpper(fields[7])
		if protocol != "TCP" && protocol != "UDP" {
			continue
		}
		nameField := strings.Join(fields[8:], " ")
		state := ""
		if idx := strings.LastIndex(nameField, " ("); idx >= 0 && strings.HasSuffix(nameField, ")") {
			state = strings.TrimSuffix(strings.TrimPrefix(nameField[idx+1:], "("), ")")
			nameField = strings.TrimSpace(nameField[:idx])
		}
		local := strings.TrimSpace(strings.SplitN(nameField, "->", 2)[0])
		localAddress, localPort := splitAddressPort(local)
		if localPort == "" || localPort == "*" {
			continue
		}
		pid, _ := strconv.Atoi(fields[1])
		processName := processNames[pid]
		if processName == "" {
			processName = fields[0]
		}
		ports = append(ports, domain.HostPort{
			Protocol:     protocol,
			LocalAddress: localAddress,
			LocalPort:    localPort,
			State:        state,
			PID:          pid,
			ProcessName:  processName,
		})
	}
	return ports
}

func parseSSProcess(value string) (int, string) {
	name := ""
	pid := 0
	if start := strings.Index(value, "(("); start >= 0 {
		value = value[start+2:]
	}
	if strings.HasPrefix(value, "\"") {
		end := strings.Index(value[1:], "\"")
		if end >= 0 {
			name = value[1 : end+1]
		}
	}
	if idx := strings.Index(value, "pid="); idx >= 0 {
		rest := value[idx+len("pid="):]
		end := strings.IndexAny(rest, ",)")
		if end >= 0 {
			rest = rest[:end]
		}
		pid, _ = strconv.Atoi(rest)
	}
	return pid, name
}

func splitAddressPort(value string) (string, string) {
	value = strings.TrimSpace(value)
	if value == "" || value == "*:*" {
		return value, ""
	}
	value = strings.Trim(value, "[]")
	idx := strings.LastIndex(value, ":")
	if idx < 0 {
		return value, ""
	}
	return strings.Trim(value[:idx], "[]"), value[idx+1:]
}

func decodeJSONList[T any](data []byte, out *[]T) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" {
		*out = []T{}
		return nil
	}
	if strings.HasPrefix(trimmed, "[") {
		return json.Unmarshal([]byte(trimmed), out)
	}
	var single T
	if err := json.Unmarshal([]byte(trimmed), &single); err != nil {
		return err
	}
	*out = []T{single}
	return nil
}

func resourceUsage(total, free int64) domain.HostResourceUsage {
	used := total - free
	if used < 0 {
		used = 0
	}
	return domain.HostResourceUsage{
		TotalBytes:  total,
		UsedBytes:   used,
		FreeBytes:   free,
		UsedPercent: percent(used, total),
	}
}

func percent(used, total int64) float64 {
	if total <= 0 {
		return 0
	}
	return hostRound(float64(used) / float64(total) * 100)
}

func hostRound(value float64) float64 {
	if value < 0 {
		return 0
	}
	return float64(int(value*100+0.5)) / 100
}

func runPowerShell(timeout time.Duration, script string) (string, error) {
	script = powerShellUTF8Prelude + script
	if out, err := runHostCommand(timeout, "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script); err == nil {
		return out, nil
	}
	return runHostCommand(timeout, "pwsh", "-NoProfile", "-Command", script)
}

func runHostCommand(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	output, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		return string(output), ctx.Err()
	}
	if err != nil {
		return string(output), fmt.Errorf("%s", strings.TrimSpace(string(output)))
	}
	return string(output), nil
}
