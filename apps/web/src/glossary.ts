/**
 * Plain-language definitions for every term the studio shows. Used by <InfoTip term="…">, the Help → Glossary
 * dialog and the onboarding tour, so a word means the same thing everywhere.
 */
export interface Term {
  title: string;
  /** One or two sentences, no jargon in the definition itself. */
  text: string;
  group: "Reading the canvas" | "Running it" | "Results" | "Servers" | "Data";
}

export const GLOSSARY: Record<string, Term> = {
  component: {
    title: "Component",
    group: "Reading the canvas",
    text: "One box on the canvas: a product or service in your platform (an app sending events, Kafka, Postgres, a dbt model, a dashboard). Each one knows how fast it can go and what it costs.",
  },
  flow: {
    title: "Flow (connection)",
    group: "Reading the canvas",
    text: "An arrow from one component to the next: data moving downstream. Drag from the dot on the right of a box to the dot on the left of another. Dashed red arrows carry failed records, dashed amber ones late data.",
  },
  "behaves-like": {
    title: "Behaves like",
    group: "Reading the canvas",
    text: "Every product is simulated with a behaviour model (a stream log, a server with a queue, a batch job, a warehouse…). Amazon MSK and Redpanda both behave like Kafka, with different defaults and prices.",
  },
  generic: {
    title: "Generic building block",
    group: "Reading the canvas",
    text: "A component that isn't a specific vendor product: use it when you haven't picked a product yet, or yours isn't in the library.",
  },
  throughput: {
    title: "Throughput",
    group: "Reading the canvas",
    text: "How many records per second pass through a component or along an arrow (k = thousand, M = million).",
  },
  load: {
    title: "Utilization",
    group: "Reading the canvas",
    text: "Share of a component's capacity in use: arrival rate ÷ capacity (ρ). Under the headroom target (80% by default) is comfortable; at 100% or more arrivals exceed capacity and a backlog builds.",
  },
  capacity: {
    title: "Capacity",
    group: "Reading the canvas",
    text: "The most records per second a component can handle with its current size and settings.",
  },
  p99: {
    title: "p99 latency",
    group: "Reading the canvas",
    text: "How long a record takes to get through, for the slowest 1 in 100 records. If p99 is 900 ms, 99% of records are faster than that.",
  },
  lag: {
    title: "Lag",
    group: "Reading the canvas",
    text: "How far behind a component is: the age of the oldest record still waiting. Growing lag means it can't keep up.",
  },
  health: {
    title: "Health colours",
    group: "Reading the canvas",
    text: "Green: comfortable. Amber: near capacity (above the headroom target). Red: saturated, so work is piling up. Dark red: down (an incident in the scenario). Grey: idle.",
  },
  scenario: {
    title: "Scenario",
    group: "Running it",
    text: "The conditions to test: baseline traffic, a peak (Black Friday, a launch), or an incident (a degraded broker, a server down, malformed events). The design stays the same; the load and failures change.",
  },
  simulation: {
    title: "Simulation",
    group: "Running it",
    text: "Plays the scenario minute by minute: bursty traffic, autoscaling delays, queues filling up, retries, batch jobs and outages. Afterwards you can replay it on the canvas with the timeline.",
  },
  uncertainty: {
    title: "Monte Carlo",
    group: "Running it",
    text: "Repeats the simulation (30 runs by default) with uncertain inputs sampled from their priors: service times, burstiness, prices. Reports SLO pass probability, P10–P90 cost and the probability of data loss.",
  },
  headroom: {
    title: "Headroom target",
    group: "Running it",
    text: "How full you are willing to run things, 80% by default. Components above it are flagged amber so you keep room for spikes.",
  },
  goals: {
    title: "SLO",
    group: "Results",
    text: "A service-level objective the design must meet: p99 latency on a path, freshness of a table, a batch deadline, zero data loss, or a cost budget. Each one passes or fails in every run.",
  },
  cost: {
    title: "Monthly cost",
    group: "Results",
    text: "What the design costs per month at the scenario's traffic, from a price book with sources and confidence for every price. Servers you add are priced by their plan; optional ops labour if you set an hourly rate.",
  },
  score: {
    title: "Review score",
    group: "Results",
    text: "A review out of 100 from over 50 rules about reliability, performance, cost, privacy and operations. Each finding explains the risk, and many have a one-click fix.",
  },
  bottleneck: {
    title: "Bottleneck",
    group: "Results",
    text: "The busiest component: the first thing that breaks when traffic grows.",
  },
  finding: {
    title: "Finding",
    group: "Results",
    text: "A problem the design review spotted, with how serious it is (critical, high, medium, low), why it matters, and what to change.",
  },
  "blast-radius": {
    title: "Blast radius",
    group: "Results",
    text: "What else is affected if this component goes down: who stops receiving data, which goals fail, how much piles up.",
  },
  runway: {
    title: "Capacity runway",
    group: "Results",
    text: "Grows traffic month by month and shows when each component runs out of room and what the cost will be by then.",
  },
  backpressure: {
    title: "Backpressure",
    group: "Results",
    text: "When a component is full it slows down whoever is sending to it, so the slowdown travels upstream instead of losing data.",
  },
  dlq: {
    title: "Dead-letter queue",
    group: "Results",
    text: "A side queue where records that fail processing are parked, instead of blocking everything or being lost.",
  },
  server: {
    title: "Server",
    group: "Servers",
    text: "A machine you rent (a VPS or dedicated server at Hetzner, OVH, DigitalOcean…). Drop self-hosted products into it: they share its CPU, memory, disk and traffic allowance.",
  },
  contention: {
    title: "CPU contention",
    group: "Servers",
    text: "When the programs on a server want more CPU than it has, they all slow down. Preflight models that slow-down.",
  },
  oom: {
    title: "Out of memory (OOM)",
    group: "Servers",
    text: "When programs on a server need more memory than it has, the system kills one. That is an outage, so plans that overcommit memory are flagged.",
  },
  rpo: {
    title: "RPO / RTO",
    group: "Servers",
    text: "Recovery point: how much data you could lose (time since the last backup). Recovery time: how long it takes to be back up after a failure.",
  },
  traffic: {
    title: "Traffic allowance",
    group: "Servers",
    text: "Many server plans include a few terabytes of outbound traffic a month; above it you pay per terabyte.",
  },
  classification: {
    title: "Data classification",
    group: "Data",
    text: "How sensitive the data is: public, internal, confidential, personal (PII) or sensitive. It drives the privacy checks.",
  },
  residency: {
    title: "Data residency",
    group: "Data",
    text: "Where data is allowed to live, such as \"eu\". The review flags components that would move it outside that region.",
  },
  freshness: {
    title: "Freshness",
    group: "Data",
    text: "How old the newest data in a table or dashboard is. A freshness goal says how stale it is allowed to get.",
  },
};

export function explain(term: string): string | undefined {
  return GLOSSARY[term]?.text;
}

export const GLOSSARY_GROUPS: Term["group"][] = ["Reading the canvas", "Running it", "Results", "Servers", "Data"];

/** "black_friday" → "Black friday", "data_server_down" → "Data server down". */
export function humanize(id: string): string {
  if (id === "baseline") return "Baseline";
  const s = id.replace(/[_-]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
