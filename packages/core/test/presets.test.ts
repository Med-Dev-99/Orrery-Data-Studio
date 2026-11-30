import { describe, expect, it } from "vitest";
import {
  analyze,
  CATEGORIES,
  getComponentType,
  listComponentTypes,
  listPresets,
  loadArchitecture,
  priceOf,
  resolveArchitecture,
  review,
  simulate,
  suggestComponentType,
  type ArchitectureSpec,
} from "../src/index";

function arch(spec: Omit<ArchitectureSpec, "name">) {
  return loadArchitecture({ name: "test", ...spec });
}

describe("product presets", () => {
  it("covers every category with hundreds of products", () => {
    const presets = listPresets();
    expect(presets.length).toBeGreaterThanOrEqual(250);
    expect(new Set(presets.map((p) => p.id)).size).toBe(presets.length);
    for (const c of CATEGORIES) expect(presets.some((p) => p.category === c.id), c.id).toBe(true);
    // Every base type is still usable, and every behaviour model has at least one named product.
    for (const t of listComponentTypes()) expect(presets.some((p) => p.type === t.type), t.type).toBe(true);
  });

  it("every preset resolves with valid params and known price keys", () => {
    const components = Object.fromEntries(listPresets().map((p, i) => [`c${i}`, { type: p.id }]));
    const r = resolveArchitecture({ name: "all", components });
    // Wiring checks (a dbt model needs a warehouse reference) are not preset problems.
    const paramIssues = r.issues.filter((i) => /^components\.c\d+\.(type|params)/.test(i.path) && !/reference/.test(i.message));
    expect(paramIssues).toEqual([]);
    for (const p of listPresets()) {
      const t = getComponentType(p.type)!;
      for (const key of Object.keys(p.params ?? {})) expect(t.params.some((d) => d.key === key), `${p.id}.${key}`).toBe(true);
    }
  });

  it("layers preset defaults, vendor prices and user overrides in that order", () => {
    const a = arch({
      settings: { prices: { "confluent.standard.ecku_hour": 1.5 } },
      components: {
        src: { type: "source.events", params: { rate: "5k/s" } },
        cc: { type: "confluent.standard", params: { brokers: 4 } },
        gcs: { type: "gcp.gcs" },
      },
      flows: ["src -> cc -> gcs"],
    });
    const cc = a.byId.get("cc")!;
    expect(cc.typeId).toBe("stream.kafka");
    expect(cc.typeRef).toBe("confluent.standard");
    expect(cc.params.brokers).toBe(4); // user param wins
    expect(cc.params.brokerHourly).toBe(1.5); // preset price ref honours the spec-level override
    expect(cc.params.pricePerGb).toBe(priceOf("confluent.ingress.gb"));
    expect(cc.explicit).toEqual(["brokers"]); // preset defaults stay priors for Monte Carlo
    const gcs = a.byId.get("gcs")!;
    expect(gcs.prices["aws.s3.standard.gb_month"]).toBe(priceOf("gcp.gcs.standard.gb_month"));
    expect(a.byId.get("src")!.prices["aws.s3.standard.gb_month"]).toBeUndefined();
  });

  it("vendor prices change the bill, not the physics", () => {
    const spec = (store: string) =>
      arch({
        components: { src: { type: "source.events", params: { rate: "2k/s", profile: "constant", burstiness: 0 } }, lake: { type: store, params: { initialSize: "10TB" } } },
        flows: ["src -> lake"],
      });
    const s3 = analyze(spec("aws.s3"), { load: "avg" });
    const r2 = analyze(spec("cloudflare.r2"), { load: "avg" });
    expect(r2.byId.get("lake")!.rho).toBeCloseTo(s3.byId.get("lake")!.rho, 9);
    // 10 TB at $0.015 vs $0.023 per GB-month dominates the difference.
    expect(r2.byId.get("lake")!.monthlyCost).toBeLessThan(s3.byId.get("lake")!.monthlyCost * 0.75);
  });

  it("suggests products for typos and names", () => {
    expect(suggestComponentType("aws.msk_serverles")).toBe("aws.msk_serverless");
    expect(suggestComponentType("aws.kinesis_ondemand")).toBe("aws.kinesis_on_demand");
    expect(suggestComponentType("pinecone")).toBe("pinecone");
    expect(resolveArchitecture({ name: "x", components: { a: { type: "confluent.standrad" } } }).issues[0].message).toMatch(/confluent\.standard/);
  });
});

describe("new behaviour models", () => {
  it("throttles hot DynamoDB partitions long before the table quota", () => {
    const a = arch({
      components: {
        src: { type: "source.events", params: { rate: "30k/s", recordSize: "800B", keys: "50k", keySkew: 1.2, profile: "constant" } },
        table: { type: "aws.dynamodb" },
      },
      flows: ["src -> table"],
    });
    const n = analyze(a).byId.get("table")!;
    expect(n.limitedBy).toMatch(/hot key/);
    expect(n.rho).toBeGreaterThan(1);
    expect(review(a).findings.some((f) => f.component === "table")).toBe(true);
  });

  it("prices on-demand writes per 1 KB unit", () => {
    const a = arch({
      components: {
        src: { type: "source.events", params: { rate: "1k/s", recordSize: "2.5KB", profile: "constant", burstiness: 0, keySkew: 0 } },
        table: { type: "aws.dynamodb", params: { storageGb: 0 } },
      },
      flows: ["src -> table"],
    });
    const monthly = analyze(a, { load: "avg" }).byId.get("table")!.monthlyCost;
    // 1,000 writes/s × 3 units (2.5 KB → 3 × 1 KB) × 2.628M s × $0.625 per million units.
    const expected = 1000 * 3 * 2.628e6 * (priceOf("aws.dynamodb.ondemand.wru.per_million") / 1e6);
    expect(monthly).toBeCloseTo(expected, -1);
  });

  it("charges platform fees and per-GB prices identically in both tiers", () => {
    const a = arch({
      components: {
        src: { type: "source.events", params: { rate: "4k/s", profile: "diurnal" } },
        bus: { type: "aws.eventbridge", params: { maxRate: "50k/s" } },
        k: { type: "confluent.standard", params: { brokers: 4, platformFee: 500 } },
        idx: { type: "datadog.logs" },
        vec: { type: "pinecone", params: { maxUpsertRate: "20k/s" } },
        ddb: { type: "aws.dynamodb_provisioned", params: { writeCapacity: "20k/s", partitionLimit: 0 } },
        lake: { type: "gcp.gcs" },
        athena: { type: "aws.athena" },
        bi: { type: "tableau", params: { warehouse: "athena", users: 50 } },
        cat: { type: "atlan", params: { platformFee: 2000 } },
      },
      flows: ["src -> bus -> k", "k -> idx, vec, ddb, lake", "lake -> bi"],
    });
    const an = analyze(a, { load: "avg" });
    const sim = simulate(a, { deterministic: true });
    expect(Math.abs(sim.monthlyCost - an.monthlyCost) / an.monthlyCost).toBeLessThan(0.1);
    expect(an.byId.get("cat")!.monthlyCost).toBeCloseTo(2000 * a.settings.fx, 6);
    // The Tableau licence (50 viewers) is part of the dashboard's cost.
    expect(an.byId.get("bi")!.monthlyCost).toBeGreaterThanOrEqual(50 * priceOf("tableau.viewer.user_month") * a.settings.fx - 1e-6);
  });

  it("delays search visibility by the refresh interval and bills query engines per TiB", () => {
    const a = arch({
      components: {
        src: { type: "source.events", params: { rate: "2k/s", profile: "constant" } },
        os: { type: "aws.opensearch", params: { refreshInterval: "30s" } },
        app: { type: "serving.app" },
      },
      flows: ["src -> os -> app"],
      slos: { visible: { type: "latency", from: "src", to: "app", percentile: "p50", threshold: "5s" } },
    });
    const n = analyze(a).byId.get("os")!;
    expect(n.latencyMean).toBeGreaterThan(10); // half the refresh interval on average
    expect(getComponentType("warehouse.query_engine")!.model.warehouse!.perTiBScanned({ pricing: "per_tib", unitPrice: 0 }, {})).toBe(priceOf("aws.athena.tib"));
  });
});
