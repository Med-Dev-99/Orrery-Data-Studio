import type { ComponentType, ParamValue, Params, Preset, PriceOverrides, SelfHostProfile } from "../catalog";

// ------------------------------------------------------------------ raw spec (what users write in YAML)

export type RawScalar = number | string | boolean;

export interface UncertainParam {
  value?: number | string;
  /** Relative uncertainty (coefficient of variation): 0.3 or "30%". */
  uncertainty?: number | string;
  low?: number | string;
  mode?: number | string;
  high?: number | string;
  /** Marks a value measured in production: Monte Carlo uses it as-is. */
  calibrated?: boolean;
}

export type RawParamValue = RawScalar | UncertainParam;

export type DataClass = "public" | "internal" | "confidential" | "pii" | "sensitive";

export interface DataSpec {
  classification?: DataClass;
  /** Where the data subjects / data must stay: "eu", "us", ... */
  residency?: string;
  /** Max retention allowed by policy for this data (e.g. "30d"). */
  retention?: string | number;
  contains?: string[];
}

export interface ComponentSpec {
  type: string;
  label?: string;
  params?: Record<string, RawParamValue>;
  data?: DataSpec;
  region?: string;
  az?: string;
  azs?: number;
  /** Server (hosting.server component) this component runs on. Same as params.host. */
  host?: string;
  resourceIds?: string[];
  tags?: Record<string, string>;
  notes?: string;
}

export interface FlowObject {
  from: string;
  to: string;
  fraction?: number | string;
  weight?: number;
  latency?: number | string;
  label?: string;
  crossAz?: boolean;
  crossRegion?: boolean;
}

export type FlowSpec = string | FlowObject;

export type SloType = "latency" | "freshness" | "deadline" | "data_loss" | "cost" | "availability" | "query_latency";

export interface SloSpec {
  type: SloType;
  from?: string;
  to?: string;
  target?: string;
  percentile?: string;
  threshold?: number | string;
  max?: number | string;
  by?: string;
  budget?: number | string;
  min?: number | string;
  description?: string;
}

export type TrafficProfile = "constant" | "diurnal" | "business_hours" | "weekly" | "ramp" | "replay";

export interface SpikeSpec {
  at: number | string;
  duration: number | string;
  factor: number;
  ramp?: number | string;
}

export interface TrafficSpec {
  profile?: TrafficProfile;
  multiplier?: number | string;
  peakToAvg?: number;
  peakHour?: number;
  rampTo?: number;
  burstiness?: number | string;
  spikes?: SpikeSpec[];
  /** Replay: [time, multiplier] points, time as seconds or duration strings. */
  series?: Array<[number | string, number]>;
}

export type IncidentType =
  | "outage"
  | "degradation"
  | "capacity_cut"
  | "az_outage"
  | "upstream_delay"
  | "poison_messages"
  | "schema_drift"
  | "rate_limit_cut"
  | "hot_key";

export interface IncidentSpec {
  type: IncidentType;
  target?: string;
  az?: string;
  at: number | string;
  duration?: number | string;
  factor?: number | string;
  fraction?: number | string;
  keyShare?: number | string;
  description?: string;
}

export interface ScenarioSpec {
  description?: string;
  horizon?: number | string;
  tick?: number | string;
  seed?: number;
  traffic?: TrafficSpec;
  sources?: Record<string, TrafficSpec>;
  incidents?: IncidentSpec[];
  /** Monthly traffic growth, e.g. "8%" (used by capacity runway). */
  growth?: number | string;
  months?: number;
}

export interface SettingsSpec {
  currency?: string;
  /** USD → currency conversion rate (prices are USD list prices). */
  fx?: number;
  region?: string;
  horizon?: number | string;
  tick?: number | string;
  seed?: number;
  /** Target max utilisation at peak (default 0.8). */
  headroom?: number | string;
  /** USD per hour of hands-on ops work, so TCO includes the time self-hosting costs (default 0: not counted). */
  labourRate?: number;
  /** Business volumes per month for unit economics, e.g. { customers: 12000, orders: "3M" }. */
  units?: Record<string, number | string>;
  prices?: PriceOverrides;
}

export interface ArchitectureSpec {
  version?: number;
  name: string;
  description?: string;
  owner?: string;
  settings?: SettingsSpec;
  components: Record<string, ComponentSpec>;
  flows?: FlowSpec[];
  slos?: Record<string, SloSpec>;
  scenarios?: Record<string, ScenarioSpec>;
  layout?: Record<string, { x: number; y: number }>;
  /** Whiteboard notes on the canvas. Purely visual: the engine ignores them. */
  notes?: Record<string, NoteSpec>;
}

export type NoteColor = "yellow" | "blue" | "green" | "pink" | "gray";

/** A sticky note on the canvas (position in canvas coordinates, size in pixels). */
export interface NoteSpec {
  text: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  color?: NoteColor;
}

// ------------------------------------------------------------------ resolved model (what the engine uses)

export type Distribution =
  | { kind: "lognormal"; median: number; cv: number }
  | { kind: "triangular"; low: number; mode: number; high: number };

export interface ResolvedData {
  classification: DataClass;
  residency?: string;
  retention?: number;
  contains: string[];
}

export interface ResolvedComponent {
  id: string;
  label: string;
  /** Base behaviour type ("stream.kafka"). */
  typeId: string;
  type: ComponentType;
  /** The type reference as written in the spec: a base type or a product preset id ("aws.msk"). */
  typeRef: string;
  /** Product preset, when the spec references one. */
  preset?: Preset;
  /** Price table for this component: settings.prices plus the preset's vendor remaps. */
  prices: PriceOverrides;
  params: Params;
  /** Params the user set explicitly (others come from catalog defaults). */
  explicit: string[];
  /** Uncertain params sampled by Monte Carlo. */
  distributions: Record<string, Distribution>;
  data: ResolvedData;
  region: string;
  az?: string;
  azs: number;
  /** Server this component runs on (resolved from `host:` or params.host). */
  host?: string;
  /** How it runs on a server, when it can be self-hosted. */
  profile?: SelfHostProfile;
  resourceIds: string[];
  tags: Record<string, string>;
  notes?: string;
}

export interface ResolvedFlow {
  id: string;
  from: string;
  port: string;
  to: string;
  fraction: number;
  weight: number;
  latency: number;
  crossAz: boolean;
  crossRegion: boolean;
  label?: string;
}

export interface ResolvedSlo {
  name: string;
  type: SloType;
  from?: string;
  to?: string;
  target?: string;
  /** Quantile for latency SLOs (0.99 = p99). */
  quantile: number;
  /** Seconds (latency, freshness), seconds after midnight (deadline), records or ratio (data_loss), USD/month (cost), ratio (availability). */
  threshold: number;
  /** data_loss: whether threshold is a ratio of produced records. */
  ratio?: boolean;
  description?: string;
}

export interface ResolvedSpike {
  at: number;
  duration: number;
  factor: number;
  ramp: number;
}

export interface ResolvedTraffic {
  profile?: TrafficProfile;
  multiplier: number;
  peakToAvg?: number;
  peakHour?: number;
  rampTo?: number;
  burstiness?: number;
  spikes: ResolvedSpike[];
  series?: Array<[number, number]>;
}

export interface ResolvedIncident {
  type: IncidentType;
  target?: string;
  az?: string;
  at: number;
  duration: number;
  factor: number;
  fraction: number;
  keyShare: number;
  description?: string;
}

export interface ResolvedScenario {
  name: string;
  description?: string;
  horizon: number;
  /** Seconds, or 0 for automatic. */
  tick: number;
  seed: number;
  traffic: ResolvedTraffic;
  sourceTraffic: Record<string, ResolvedTraffic>;
  incidents: ResolvedIncident[];
  growth: number;
  months: number;
}

export interface ResolvedSettings {
  currency: string;
  fx: number;
  region: string;
  horizon: number;
  tick: number;
  seed: number;
  headroom: number;
  /** USD per hour of ops work (0 = labour not counted). */
  labourRate: number;
  /** Business volumes per month (unit economics). */
  units: Record<string, number>;
  prices: PriceOverrides;
}

export interface Issue {
  severity: "error" | "warning" | "info";
  path: string;
  message: string;
}

export interface ResolvedArchitecture {
  name: string;
  description?: string;
  settings: ResolvedSettings;
  components: ResolvedComponent[];
  byId: Map<string, ResolvedComponent>;
  flows: ResolvedFlow[];
  slos: ResolvedSlo[];
  scenarios: Map<string, ResolvedScenario>;
  spec: ArchitectureSpec;
  issues: Issue[];
}

export type { ParamValue, Params };
