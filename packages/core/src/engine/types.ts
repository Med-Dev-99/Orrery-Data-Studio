import type { HistogramJSON } from "./histogram";

export type Health = "healthy" | "warning" | "saturated" | "failed" | "idle";

export interface NodeSeries {
  inRate: number[];
  outRate: number[];
  backlog: number[];
  lag: number[];
  utilization: number[];
  instances: number[];
  costRate: number[];
  health: Health[];
}

export interface SimSeries {
  /** Sample times (seconds from start). */
  t: number[];
  nodes: Record<string, NodeSeries>;
  /** Per latency SLO: the chosen quantile over each sample window (seconds); NaN when no data. */
  slo: Record<string, number[]>;
  /** Per freshness SLO: staleness at each sample (seconds). */
  freshness: Record<string, number[]>;
  /** Total cost rate across components (currency per hour). */
  costRate: number[];
}

export interface BatchRunRecord {
  job: string;
  trigger: number;
  start?: number;
  end?: number;
  status: "succeeded" | "failed" | "running" | "waiting";
  attempts: number;
  records: number;
  bytes: number;
  waitedForSlot: number;
  waitedForWarehouse: number;
  cost: number;
  failure?: string;
}

export interface NodeSummary {
  id: string;
  label: string;
  type: string;
  kind: string;
  family: string;
  inRecords: number;
  outRecords: number;
  peakUtilization: number;
  avgUtilization: number;
  /** Peak of arrivals / capacity (can exceed 1 when overloaded). */
  peakOfferedLoad: number;
  maxBacklog: number;
  maxLagSeconds: number;
  dropped: number;
  lostToRetention: number;
  errorsRouted: number;
  errorsLost: number;
  timeouts: number;
  retryExhausted: number;
  /** Cost over the horizon, in the spec currency. */
  cost: number;
  monthlyCost: number;
  instancesMin: number;
  instancesMax: number;
  limitedBy: string;
  saturatedSeconds: number;
  downSeconds: number;
  health: Health;
  /** BI sinks: p95 query latency on their warehouse (seconds). */
  queryLatencyP95?: number;
  /** Warehouses: seconds awake and max queued jobs. */
  awakeSeconds?: number;
  maxQueued?: number;
  /** Servers: resource peaks, outbound traffic and OOM kills over the horizon. */
  server?: ServerSummary;
}

export interface ServerSummary {
  /** Peak CPU wanted / available (above 1 = residents slowed down). */
  cpuPeak: number;
  /** Lowest capacity multiplier applied to residents. */
  minFactor: number;
  memPeakGb: number;
  memAvailableGb: number;
  diskPeakGb: number;
  diskGb: number;
  /** Public outbound bytes over the horizon and extrapolated to a month. */
  egressBytes: number;
  egressMonthlyBytes: number;
  overageMonthly: number;
  oomKills: number;
}

export interface SloResult {
  name: string;
  type: string;
  description: string;
  value: number;
  threshold: number;
  pass: boolean;
  unit: "seconds" | "time" | "records" | "ratio" | "money";
  detail: string;
}

export interface SimEvent {
  t: number;
  component?: string;
  kind:
    | "incident_start"
    | "incident_end"
    | "saturated"
    | "recovered"
    | "data_loss"
    | "retention_loss"
    | "scaled"
    | "crash"
    | "run_succeeded"
    | "run_failed"
    | "deadline_missed"
    | "retry_storm"
    | "throttled";
  severity: "info" | "warning" | "critical";
  message: string;
}

export interface LossBreakdown {
  total: number;
  producerBuffer: number;
  overflow: number;
  retention: number;
  unroutedErrors: number;
  retryExhausted: number;
  byComponent: Record<string, number>;
}

export interface SimResult {
  architecture: string;
  scenario: string;
  seed: number;
  horizon: number;
  tick: number;
  currency: string;
  horizonCost: number;
  monthlyCost: number;
  costByComponent: Record<string, number>;
  produced: number;
  delivered: number;
  lost: LossBreakdown;
  nodes: NodeSummary[];
  slos: SloResult[];
  latency: Record<string, HistogramJSON>;
  events: SimEvent[];
  series: SimSeries;
  batchRuns: BatchRunRecord[];
  warnings: string[];
  durationMs: number;
}
