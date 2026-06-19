import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Cpu,
  Database,
  FileText,
  Folder,
  HardDrive,
  Info,
  ListTree,
  Network,
  PlugZap,
  RefreshCw,
  Router,
  Search,
  Server,
} from 'lucide-react';
import { CoreApi } from '../api';
import { cx, formatBytes, formatDateTime } from '../lib';
import { toastError } from '../feedback';
import type {
  CoreConnection,
  HostFileEntry,
  HostFileListing,
  HostHistory,
  HostIPInterface,
  HostOverview,
  HostPerformance,
  HostPort,
  HostProcess,
} from '../types';

type HostTab = 'performance' | 'ip' | 'files' | 'processes' | 'ports' | 'forwarding' | 'info';
type RefreshBaseOptions = { quiet?: boolean; forceHistory?: boolean; includeHistory?: boolean };

const HOST_HISTORY_LIMIT = 360;
const HOST_ACTIVE_REFRESH_MS = 3000;
const HOST_BACKGROUND_REFRESH_MS = 30000;
const HOST_HISTORY_REFRESH_MS = 30000;

const HOST_TABS: Array<{ id: HostTab; label: string; icon: typeof Activity }> = [
  { id: 'performance', label: '性能', icon: Activity },
  { id: 'ip', label: 'IP', icon: Network },
  { id: 'files', label: '文件', icon: Folder },
  { id: 'processes', label: '进程', icon: ListTree },
  { id: 'ports', label: '端口', icon: Router },
  { id: 'forwarding', label: '转发', icon: PlugZap },
  { id: 'info', label: '信息', icon: Info },
];

export function HostWorkspace(props: { api?: CoreApi; core?: CoreConnection; status: string }) {
  const [tab, setTab] = useState<HostTab>('performance');
  const [overview, setOverview] = useState<HostOverview>();
  const [performance, setPerformance] = useState<HostPerformance>();
  const [history, setHistory] = useState<HostHistory>();
  const [interfaces, setInterfaces] = useState<HostIPInterface[]>([]);
  const [processes, setProcesses] = useState<HostProcess[]>([]);
  const [ports, setPorts] = useState<HostPort[]>([]);
  const [loading, setLoading] = useState(false);
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible');
  const refreshingBaseRef = useRef(false);
  const lastHistoryRefreshRef = useRef(0);

  const refreshBase = useCallback(async (options: RefreshBaseOptions = {}) => {
    if (!props.api) return;
    if (refreshingBaseRef.current) return;
    refreshingBaseRef.current = true;
    if (!options.quiet) setLoading(true);
    try {
      const now = Date.now();
      const includeHistory =
        options.forceHistory ||
        (options.includeHistory !== false && now - lastHistoryRefreshRef.current >= HOST_HISTORY_REFRESH_MS);
      const [nextOverview, nextPerformance, nextHistory, nextInterfaces] = await Promise.all([
        props.api.hostOverview(),
        props.api.hostPerformance(),
        includeHistory ? props.api.hostHistory(HOST_HISTORY_LIMIT) : Promise.resolve(undefined),
        props.api.hostInterfaces(),
      ]);
      setOverview(nextOverview);
      setPerformance(nextPerformance);
      if (nextHistory) {
        setHistory(nextHistory);
        lastHistoryRefreshRef.current = now;
      }
      setInterfaces(nextInterfaces);
    } catch (error) {
      toastError(error, 'Could not refresh host');
    } finally {
      refreshingBaseRef.current = false;
      if (!options.quiet) setLoading(false);
    }
  }, [props.api]);

  const refreshPerformance = useCallback(async (options: RefreshBaseOptions = {}) => {
    if (!props.api) return;
    if (refreshingBaseRef.current) return;
    refreshingBaseRef.current = true;
    if (!options.quiet) setLoading(true);
    try {
      const now = Date.now();
      const includeHistory =
        options.forceHistory ||
        (options.includeHistory !== false && now - lastHistoryRefreshRef.current >= HOST_HISTORY_REFRESH_MS);
      const [nextPerformance, nextHistory] = await Promise.all([
        props.api.hostPerformance(),
        includeHistory ? props.api.hostHistory(HOST_HISTORY_LIMIT) : Promise.resolve(undefined),
      ]);
      setPerformance(nextPerformance);
      if (nextHistory) {
        setHistory(nextHistory);
        lastHistoryRefreshRef.current = now;
      }
    } catch (error) {
      toastError(error, 'Could not refresh host performance');
    } finally {
      refreshingBaseRef.current = false;
      if (!options.quiet) setLoading(false);
    }
  }, [props.api]);

  async function refreshProcesses() {
    if (!props.api) return;
    setLoading(true);
    try {
      setProcesses(await props.api.hostProcesses());
    } catch (error) {
      toastError(error, 'Could not refresh processes');
    } finally {
      setLoading(false);
    }
  }

  async function refreshPorts() {
    if (!props.api) return;
    setLoading(true);
    try {
      setPorts(await props.api.hostPorts());
    } catch (error) {
      toastError(error, 'Could not refresh ports');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const onVisibilityChange = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  useEffect(() => {
    void refreshBase({ forceHistory: true });
  }, [refreshBase]);

  useEffect(() => {
    const interval = tab === 'performance' && pageVisible ? HOST_ACTIVE_REFRESH_MS : HOST_BACKGROUND_REFRESH_MS;
    const timer = window.setInterval(() => {
      if (tab === 'performance' && pageVisible) {
        void refreshPerformance({ quiet: true });
      } else {
        void refreshBase({ quiet: true, includeHistory: false });
      }
    }, interval);
    return () => window.clearInterval(timer);
  }, [pageVisible, refreshBase, refreshPerformance, tab]);

  useEffect(() => {
    if (tab === 'performance' && pageVisible) void refreshPerformance({ quiet: true });
  }, [pageVisible, refreshPerformance, tab]);

  useEffect(() => {
    if (tab === 'processes' && processes.length === 0) void refreshProcesses();
    if (tab === 'ports' && ports.length === 0) void refreshPorts();
  }, [tab]);

  const activeTab = HOST_TABS.find((item) => item.id === tab) ?? HOST_TABS[0];

  if (!props.api) {
    return (
      <section className="host-workspace">
        <div className="empty-state">
          <Server size={28} />
          <span>主机未连接，先在左侧主机配置中保存 API key。</span>
        </div>
      </section>
    );
  }

  return (
    <section className="host-workspace" aria-label="Host workspace">
      <div className="host-tab-strip">
        {HOST_TABS.map((item) => {
          const Icon = item.icon;
          return (
            <button className={cx(tab === item.id && 'selected')} key={item.id} onClick={() => setTab(item.id)}>
              <Icon size={14} />
              <span>{item.label}</span>
            </button>
          );
        })}
        <button className="host-refresh" onClick={() => void refreshCurrent(tab, () => refreshBase({ forceHistory: true }), refreshProcesses, refreshPorts)} title="Refresh">
          <RefreshCw size={14} className={cx(loading && 'spin')} />
        </button>
      </div>
      <div className="host-panel-head">
        <div>
          <span className="eyebrow">Host</span>
          <h1>{overview?.hostname || props.core?.alias || '主机'}</h1>
        </div>
        <div className="host-head-meta">
          <span>{props.core?.endpoint.replace(/^https?:\/\//, '')}</span>
          <span>{props.status}</span>
        </div>
      </div>
      <div className="host-tab-body">
        {activeTab.id === 'performance' ? <PerformanceTab performance={performance} history={history} /> : null}
        {activeTab.id === 'ip' ? <IPTab interfaces={interfaces} /> : null}
        {activeTab.id === 'files' ? <HostFilesTab api={props.api} homeDir={overview?.homeDir} /> : null}
        {activeTab.id === 'processes' ? <ProcessesTab processes={processes} onRefresh={refreshProcesses} /> : null}
        {activeTab.id === 'ports' ? <PortsTab ports={ports} onRefresh={refreshPorts} /> : null}
        {activeTab.id === 'forwarding' ? <ForwardingTab /> : null}
        {activeTab.id === 'info' ? <InfoTab overview={overview} performance={performance} history={history} /> : null}
      </div>
    </section>
  );
}

function refreshCurrent(tab: HostTab, refreshBase: () => Promise<void>, refreshProcesses: () => Promise<void>, refreshPorts: () => Promise<void>) {
  if (tab === 'processes') return refreshProcesses();
  if (tab === 'ports') return refreshPorts();
  return refreshBase();
}

function PerformanceTab(props: { performance?: HostPerformance; history?: HostHistory }) {
  const samples = props.history?.samples ?? [];
  const disks = props.performance?.disks ?? [];
  return (
    <div className="host-grid">
      <MetricCard icon={Cpu} label="CPU" value={`${Math.round(props.performance?.cpuPercent ?? 0)}%`} percent={props.performance?.cpuPercent ?? 0} />
      <MetricCard
        icon={Database}
        label="内存"
        value={`${Math.round(props.performance?.memory.usedPercent ?? 0)}%`}
        sub={usageLabel(props.performance?.memory)}
        percent={props.performance?.memory.usedPercent ?? 0}
      />
      <MetricCard
        icon={HardDrive}
        label="磁盘"
        value={`${Math.round(props.performance?.disk.usedPercent ?? 0)}%`}
        sub={usageLabel(props.performance?.disk)}
        percent={props.performance?.disk.usedPercent ?? 0}
      />
      <ThroughputCard
        icon={Activity}
        label="硬盘读写"
        leftLabel="读"
        leftValue={formatBytesPerSecond(props.performance?.diskIo?.readBytesPerSecond)}
        rightLabel="写"
        rightValue={formatBytesPerSecond(props.performance?.diskIo?.writeBytesPerSecond)}
      />
      <ThroughputCard
        icon={Network}
        label="网络吞吐"
        leftLabel="下行"
        leftValue={formatBytesPerSecond(props.performance?.networkIo?.rxBytesPerSecond)}
        rightLabel="上行"
        rightValue={formatBytesPerSecond(props.performance?.networkIo?.txBytesPerSecond)}
      />
      <section className="host-card disk-partition-card">
        <div className="host-card-title">
          <HardDrive size={15} /> 分区占用
        </div>
        <div className="disk-partition-table">
          {disks.length === 0 ? <div className="partition-empty">暂无分区数据</div> : null}
          {disks.map((disk) => (
            <div className="partition-row" key={`${disk.name}-${disk.mountPoint}`}>
              <div className="partition-main">
                <strong title={disk.name}>{disk.name}</strong>
                <small title={disk.mountPoint}>{disk.mountPoint}{disk.fileSystem ? ` · ${disk.fileSystem}` : ''}</small>
              </div>
              <span className="partition-usage">{Math.round(disk.usage.usedPercent)}%</span>
              <span className="partition-size">{usageLabel(disk.usage)}</span>
              <div className="metric-bar">
                <span style={{ width: `${Math.min(100, Math.max(0, disk.usage.usedPercent))}%` }} />
              </div>
            </div>
          ))}
        </div>
      </section>
      <section className="host-card host-history-card">
        <div className="host-card-title">
          <Activity size={15} /> 7 天历史
        </div>
        <HistoryChart samples={samples} />
        <div className="history-buckets">
          {(props.history?.buckets ?? []).map((bucket) => (
            <span key={bucket.label}>
              {bucket.label} / {formatInterval(bucket.intervalSeconds)}
            </span>
          ))}
        </div>
      </section>
    </div>
  );
}

function ThroughputCard(props: { icon: typeof Cpu; label: string; leftLabel: string; leftValue: string; rightLabel: string; rightValue: string }) {
  const Icon = props.icon;
  return (
    <section className="host-card throughput-card">
      <div className="host-card-title">
        <Icon size={15} /> {props.label}
      </div>
      <div className="throughput-grid">
        <div>
          <span>{props.leftLabel}</span>
          <strong>{props.leftValue}</strong>
        </div>
        <div>
          <span>{props.rightLabel}</span>
          <strong>{props.rightValue}</strong>
        </div>
      </div>
    </section>
  );
}

function MetricCard(props: { icon: typeof Cpu; label: string; value: string; sub?: string; percent: number }) {
  const Icon = props.icon;
  return (
    <section className="host-card metric-card">
      <div className="host-card-title">
        <Icon size={15} /> {props.label}
      </div>
      <strong>{props.value}</strong>
      {props.sub ? <small>{props.sub}</small> : null}
      <div className="metric-bar">
        <span style={{ width: `${Math.min(100, Math.max(0, props.percent))}%` }} />
      </div>
    </section>
  );
}

function HistoryChart(props: { samples: HostHistory['samples'] }) {
  const points = useMemo(() => chartPoints(props.samples), [props.samples]);
  if (props.samples.length === 0) {
    return <div className="history-empty">等待采样</div>;
  }
  return (
    <svg className="history-chart" viewBox="0 0 600 160" role="img" aria-label="Host metric history">
      <path d={points.cpu} className="history-line cpu" />
      <path d={points.memory} className="history-line memory" />
      <path d={points.disk} className="history-line disk" />
      <g className="history-legend">
        <text x="12" y="18">CPU</text>
        <text x="64" y="18">MEM</text>
        <text x="124" y="18">DISK</text>
      </g>
    </svg>
  );
}

function IPTab(props: { interfaces: HostIPInterface[] }) {
  return (
    <div className="host-list-grid">
      {props.interfaces.map((item) => (
        <section className="host-card interface-card" key={item.name}>
          <div className="host-card-title">
            <Network size={15} /> {item.name}
          </div>
          <div className="chip-row">
            {item.flags.map((flag) => (
              <span className="host-chip" key={flag}>{flag}</span>
            ))}
          </div>
          {item.hardwareAddr ? <code>{item.hardwareAddr}</code> : null}
          <div className="address-list">
            {item.addresses.length === 0 ? <span className="muted tiny">No addresses</span> : null}
            {item.addresses.map((addr) => (
              <button key={addr} title={addr}>{addr}</button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function HostFilesTab(props: { api: CoreApi; homeDir?: string }) {
  const [listing, setListing] = useState<HostFileListing>();
  const [path, setPath] = useState(props.homeDir ?? '');
  const [loading, setLoading] = useState(false);

  async function load(nextPath = path) {
    setLoading(true);
    try {
      const next = await props.api.hostFiles(nextPath);
      setListing(next);
      setPath(next.path);
    } catch (error) {
      toastError(error, 'Could not list host files');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(props.homeDir ?? '');
  }, [props.api, props.homeDir]);

  return (
    <section className="host-card host-files">
      <div className="host-file-toolbar">
        <input value={path} onChange={(event) => setPath(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void load()} />
        <button className="icon-btn" onClick={() => void load()} title="Open path">
          <RefreshCw size={14} className={cx(loading && 'spin')} />
        </button>
      </div>
      <div className="host-file-table">
        {listing?.parent ? (
          <button className="host-file-row parent" onClick={() => void load(listing.parent)}>
            <Folder size={14} />
            <span>..</span>
            <small>{listing.parent}</small>
          </button>
        ) : null}
        {(listing?.entries ?? []).map((entry, index) => (
          <HostFileRow entry={entry} key={`${entry.path}:${entry.name}:${index}`} onOpen={() => entry.isDir && void load(entry.path)} />
        ))}
      </div>
    </section>
  );
}

function HostFileRow(props: { entry: HostFileEntry; onOpen: () => void }) {
  return (
    <button className="host-file-row" onClick={props.onOpen} disabled={!props.entry.isDir} title={props.entry.path}>
      {props.entry.isDir ? <Folder size={14} /> : <FileText size={14} />}
      <span>{props.entry.name}</span>
      <small>{props.entry.isDir ? 'Folder' : formatBytes(props.entry.size)}</small>
      <time>{formatDateTime(props.entry.modifiedAt)}</time>
    </button>
  );
}

function ProcessesTab(props: { processes: HostProcess[]; onRefresh: () => Promise<void> }) {
  const [filter, setFilter] = useState('');
  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle
      ? props.processes.filter((item) => `${item.pid} ${item.name} ${item.command ?? ''}`.toLowerCase().includes(needle))
      : props.processes;
  }, [filter, props.processes]);
  return (
    <section className="host-card host-table-card">
      <div className="host-table-toolbar">
        <Search size={14} />
        <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter process" />
        <button className="icon-btn" onClick={() => void props.onRefresh()} title="Refresh processes">
          <RefreshCw size={14} />
        </button>
      </div>
      <div className="host-data-table processes">
        <div className="host-data-head"><span>PID</span><span>Name</span><span>CPU</span><span>Memory</span><span>Command</span></div>
        {rows.map((item) => (
          <div className="host-data-row" key={`${item.pid}-${item.name}`}>
            <code>{item.pid}</code>
            <span>{item.name}</span>
            <span>{item.cpuPercent ? `${item.cpuPercent.toFixed(1)}%` : '-'}</span>
            <span>{formatBytes(item.memoryBytes)}</span>
            <small title={item.command}>{item.command || '-'}</small>
          </div>
        ))}
      </div>
    </section>
  );
}

function PortsTab(props: { ports: HostPort[]; onRefresh: () => Promise<void> }) {
  const [filter, setFilter] = useState('');
  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle
      ? props.ports.filter((item) => JSON.stringify(item).toLowerCase().includes(needle))
      : props.ports;
  }, [filter, props.ports]);
  return (
    <section className="host-card host-table-card">
      <div className="host-table-toolbar">
        <Search size={14} />
        <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter port" />
        <button className="icon-btn" onClick={() => void props.onRefresh()} title="Refresh ports">
          <RefreshCw size={14} />
        </button>
      </div>
      <div className="host-data-table ports">
        <div className="host-data-head"><span>Proto</span><span>Local</span><span>State</span><span>PID</span><span>Process</span></div>
        {rows.map((item, index) => (
          <div className="host-data-row" key={`${item.protocol}-${item.localAddress}-${item.localPort}-${item.pid}-${index}`}>
            <code>{item.protocol}</code>
            <span>{item.localAddress}:{item.localPort}</span>
            <span>{item.state || '-'}</span>
            <code>{item.pid || '-'}</code>
            <small>{item.processName || '-'}</small>
          </div>
        ))}
      </div>
    </section>
  );
}

function ForwardingTab() {
  return (
    <section className="host-card forwarding-card">
      <div className="host-card-title">
        <PlugZap size={15} /> 端口转发
      </div>
      <div className="forward-grid">
        <input placeholder="Local port" disabled />
        <input placeholder="Target host" disabled />
        <input placeholder="Target port" disabled />
        <button className="primary-action" disabled>预留</button>
      </div>
      <p className="muted tiny">后端能力位已预留，当前版本不创建转发规则。</p>
    </section>
  );
}

function InfoTab(props: { overview?: HostOverview; performance?: HostPerformance; history?: HostHistory }) {
  const rows = [
    ['Hostname', props.overview?.hostname],
    ['OS', props.overview ? `${props.overview.os}/${props.overview.arch}` : undefined],
    ['Platform', props.overview?.platform],
    ['Go', props.overview?.goVersion],
    ['CPU', props.overview?.cpuCount ? `${props.overview.cpuCount} cores` : undefined],
    ['Shell', props.overview?.defaultShell],
    ['CWD', props.overview?.cwd],
    ['Home', props.overview?.homeDir],
    ['State', props.overview?.defaultStatePath],
    ['Uptime', props.overview?.uptimeSeconds ? formatUptime(props.overview.uptimeSeconds) : undefined],
    ['Last sample', props.performance?.timestamp ? formatDateTime(props.performance.timestamp) : undefined],
    ['History', props.history ? `${props.history.retentionDays} days / ${props.history.samples.length} samples` : undefined],
    ['Partitions', props.performance?.disks?.length ? `${props.performance.disks.length}` : undefined],
    ['Disk IO', props.performance ? `${formatBytesPerSecond(props.performance.diskIo?.readBytesPerSecond)} read / ${formatBytesPerSecond(props.performance.diskIo?.writeBytesPerSecond)} write` : undefined],
    ['Network IO', props.performance ? `${formatBytesPerSecond(props.performance.networkIo?.rxBytesPerSecond)} rx / ${formatBytesPerSecond(props.performance.networkIo?.txBytesPerSecond)} tx` : undefined],
  ];
  return (
    <section className="host-card info-card">
      {rows.map(([label, value]) => (
        <div className="info-row" key={label}>
          <span>{label}</span>
          <code>{value || '-'}</code>
        </div>
      ))}
    </section>
  );
}

function chartPoints(samples: HostHistory['samples']) {
  const max = Math.max(1, samples.length - 1);
  const path = (selector: (sample: HostHistory['samples'][number]) => number) =>
    samples
      .map((sample, index) => {
        const x = (index / max) * 584 + 8;
        const y = 150 - (Math.min(100, Math.max(0, selector(sample))) / 100) * 132;
        return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');
  return {
    cpu: path((sample) => sample.cpuPercent),
    memory: path((sample) => sample.memoryUsedPercent),
    disk: path((sample) => sample.diskUsedPercent),
  };
}

function usageLabel(value?: { usedBytes: number; totalBytes: number }) {
  if (!value?.totalBytes) return '';
  return `${formatBytes(value.usedBytes)} / ${formatBytes(value.totalBytes)}`;
}

function formatBytesPerSecond(value?: number) {
  return value && value > 0 ? `${formatBytes(value)}/s` : '0 B/s';
}

function formatInterval(seconds: number) {
  if (seconds >= 3600) return `${Math.round(seconds / 3600)}h`;
  if (seconds >= 60) return `${Math.round(seconds / 60)}m`;
  return `${seconds}s`;
}

function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}
