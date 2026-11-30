/**
 * Regenerates apps/web/src/brandIcons.ts: a real logo for every catalog preset that has one. Two CC0 sources:
 *   1. SVG Logos (@iconify-json/logos): full-colour logos, including individual AWS services.
 *   2. Simple Icons: single-colour brand marks (drawn in the brand colour).
 * Matching order: hand-checked OVERRIDES → cloud service id (aws.msk → aws-msk) → product name in SVG Logos →
 * product name in Simple Icons → vendor logo. Wide wordmarks are skipped: they are unreadable in a 24 px tile.
 * Only the matched SVG bodies are written, so the app never bundles a whole icon set. Run: `npm run brand:icons`.
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as si from "simple-icons";
import { listPresets } from "@preflight/core";

const require = createRequire(import.meta.url);

interface Out {
  source: "svg-logos" | "simple-icons";
  title: string;
  viewBox: string;
  body: string;
  /** Single-colour marks only: the brand colour to fill with. */
  hex?: string;
}

// ------------------------------------------------------------------ sources
const simple = new Map<string, { title: string; hex: string; path: string }>();
for (const v of Object.values(si) as unknown[]) {
  const i = v as { slug?: string; title?: string; hex?: string; path?: string };
  if (i?.slug && i.path) simple.set(i.slug, { title: i.title!, hex: i.hex!, path: i.path });
}

const logosSet = require("@iconify-json/logos/icons.json") as {
  width?: number;
  height?: number;
  icons: Record<string, { body: string; width?: number; height?: number; left?: number; top?: number }>;
  aliases?: Record<string, { parent: string }>;
};
function logo(name: string): Out | undefined {
  const alias = logosSet.aliases?.[name]?.parent;
  const i = logosSet.icons[name] ?? (alias ? logosSet.icons[alias] : undefined);
  if (!i) return undefined;
  const w = i.width ?? logosSet.width ?? 256;
  const h = i.height ?? logosSet.height ?? 256;
  if (w / h > 1.85 || h / w > 1.85) return undefined; // wordmark, not a mark
  return { source: "svg-logos", title: name, viewBox: `${i.left ?? 0} ${i.top ?? 0} ${w} ${h}`, body: i.body };
}
function mark(slug: string): Out | undefined {
  const i = simple.get(slug);
  return i ? { source: "simple-icons", title: i.title, viewBox: "0 0 24 24", body: `<path d="${i.path}"/>`, hex: i.hex } : undefined;
}
/** "logos:kafka-icon" or "si:apachekafka". */
function byRef(ref: string): Out | undefined {
  const [src, name] = ref.split(":");
  return src === "logos" ? logo(name) : mark(name);
}

// ------------------------------------------------------------------ hand-checked matches
/** Preset id → "logos:<name>" | "si:<slug>" | null (keep the monogram). */
const OVERRIDES: Record<string, string | null> = {
  "self.homelab": null, // "Home lab" is not Google Home
  delta_lake: null, // "delta" is Delta Air Lines
  elementary: null, // "elementary" is elementary OS
  unity_catalog: "si:databricks", // "unity" is the game engine
  "gcp.composer": "si:googlecloudcomposer", // "composer" is PHP Composer
  "gcp.gcs": "si:googlecloudstorage",
  "gcp.compute_engine": "logos:google-cloud",
  "gcp.managed_kafka": "logos:google-cloud",
  "gcp.dataproc_serverless": "logos:google-cloud",
  "app.nextjs": "si:nextdotjs",
  segment: "logos:segment-icon", // the product, not its parent company
  power_bi: "logos:microsoft-power-bi",
  "sqlserver.cdc": "logos:microsoft-icon", // no SQL Server logo in either set
  vector: "logos:vector-timber", // "vector" in SVG Logos is a different project
  // AWS services whose id does not match the logo name.
  "aws.firehose": "logos:aws-kinesis",
  "dynamodb.streams": "logos:aws-dynamodb",
  "s3.landing": "logos:aws-s3",
  "aws.s3_express": "logos:aws-s3",
  "aws.s3_tables": "logos:aws-s3",
  "aws.rds_postgres": "logos:aws-rds",
  "aws.rds_mysql": "logos:aws-rds",
  "aws.aurora_postgres": "logos:aws-aurora",
  "aws.memorydb": "logos:aws-elasticache",
  "aws.opensearch": "logos:aws-open-search",
  "aws.opensearch_serverless": "logos:aws-open-search",
  "aws.cloudwatch_logs": "logos:aws-cloudwatch",
  "aws.redshift_serverless": "logos:aws-redshift",
  "aws.redshift_ra3": "logos:aws-redshift",
  "aws.redshift_tables": "logos:aws-redshift",
  "aws.mwaa": "si:apacheairflow", // managed Airflow
  "aws.emr": "si:apachespark",
  "aws.emr_serverless": "si:apachespark",
  "aws.emr_streaming": "si:apachespark",
  "aws.managed_flink": "si:apacheflink",
  "aws.sns_push": "logos:aws-sns",
  "aws.glue_schema_registry": "logos:aws-glue",
  "aws.glue_catalog": "logos:aws-glue",
  "aws.glue_streaming": "logos:aws-glue",
  "aws.ec2_host": "logos:aws-ec2",
  "aws.alb": "logos:aws-elb",
  "aws.ecs_fargate": "logos:aws-fargate",
  "aws.bedrock_claude": "si:claude", // the product is the model
  "azure.foundry_claude": "si:claude",
  "gcp.vertex_claude": "si:claude",
};

/** Vendor marks used when a product has no logo of its own. */
const VENDOR: Record<string, string> = {
  AWS: "logos:aws",
  "AWS Labs": "logos:aws",
  Microsoft: "logos:microsoft-azure",
  "Google Cloud": "logos:google-cloud",
  Google: "logos:google-icon",
  Oracle: "logos:oracle",
  IBM: "logos:ibm",
  Salesforce: "logos:salesforce",
  Apache: "si:apache",
  "Grafana Labs": "si:grafana",
  "Linux Foundation": "si:linuxfoundation",
  CNCF: "si:cncf",
  "Traefik Labs": "si:traefikproxy",
  "Red Hat": "si:redhat",
  "Cockroach Labs": "si:cockroachlabs",
  InfluxData: "si:influxdb",
  Canonical: "si:ubuntu",
  SUSE: "si:suse",
  PSF: "si:python",
  Go: "si:go",
  PHP: "si:php",
  Rails: "si:rubyonrails",
  OpenJS: "si:nodedotjs",
  "MariaDB Foundation": "si:mariadb",
  "Trino Software Foundation": "si:trino",
  "Dagster Labs": "si:dagster",
  "dbt Labs": "logos:dbt-icon",
  Qlik: "si:qlik",
  Broadcom: "si:broadcom",
  VMware: "si:vmware",
  Atlassian: "logos:atlassian",
  Cisco: "si:cisco",
  F5: "si:f5",
};

// ------------------------------------------------------------------ matching
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/\b(self-managed|self-hosted|managed|serverless|cloud|standard|enterprise|edition|on-demand|job|table|tables|model|service|server)\b/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

function match(id: string, title: string, vendor: string): { icon: Out; how: string } | undefined {
  if (id in OVERRIDES) {
    const ref = OVERRIDES[id];
    if (!ref) return undefined;
    const icon = byRef(ref);
    if (!icon) throw new Error(`brand icons: override ${id} → ${ref} does not exist`);
    return { icon, how: "override" };
  }
  // Cloud services: aws.kinesis_on_demand → aws-kinesis-on-demand, aws-kinesis-on, aws-kinesis.
  const [cloud, rest] = id.split(".");
  if ((cloud === "aws" || cloud === "gcp" || cloud === "azure") && rest) {
    const prefix = cloud === "gcp" ? "google-cloud" : cloud;
    const parts = rest.split("_");
    for (let n = parts.length; n >= 1; n--) {
      const icon = logo(`${prefix}-${parts.slice(0, n).join("-")}`);
      if (icon) return { icon, how: "service" };
    }
  }
  const words = norm(title);
  for (let n = Math.min(4, words.length); n >= 1; n--) {
    const run = words.slice(0, n);
    const dashed = run.join("-");
    const stripped = run[0] === "apache" ? run.slice(1).join("-") : "";
    for (const name of [`${dashed}-icon`, dashed, stripped && `${stripped}-icon`, stripped].filter(Boolean)) {
      if (name === "google" || name === "google-icon") continue; // a prefix of Google Cloud products, not their logo
      const icon = logo(name);
      if (icon) return { icon, how: "logo" };
    }
    const slug = run.join("");
    if (slug !== "google" && slug.length >= 3) {
      for (const s of [slug, `apache${slug}`, `google${slug}`, `googlecloud${slug}`]) {
        const icon = mark(s);
        if (icon) return { icon, how: "mark" };
      }
    }
  }
  if (cloud === "azure") return { icon: logo("azure-icon")!, how: "vendor" };
  const v = VENDOR[vendor];
  if (v && byRef(v)) return { icon: byRef(v)!, how: "vendor" };
  const vn = norm(vendor);
  for (const name of [`${vn.join("-")}-icon`, vn.join("-")]) if (logo(name)) return { icon: logo(name)!, how: "vendor" };
  if (mark(vn.join(""))) return { icon: mark(vn.join(""))!, how: "vendor" };
  return undefined;
}

const out: Record<string, Out> = {};
const log: string[] = [];
const missing: string[] = [];
for (const p of listPresets()) {
  const m = match(p.id, p.title, p.vendor);
  if (!m) {
    missing.push(`${p.id} (${p.vendor})`);
    continue;
  }
  out[p.id] = m.icon;
  log.push(`${m.how.padEnd(8)} ${p.id.padEnd(34)} ${p.title.padEnd(44)} → ${m.icon.source === "svg-logos" ? "logos:" : "si:"}${m.icon.title}`);
}
if (process.argv.includes("--print")) console.log(log.join("\n"));
if (process.argv.includes("--missing")) console.log("No logo:", missing.join(", "));

const here = dirname(fileURLToPath(import.meta.url));
const file = join(here, "../src/brandIcons.ts");
const rows = Object.entries(out).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
writeFileSync(
  file,
  `// Generated by apps/web/scripts/brand-icons.ts from SVG Logos and Simple Icons (both CC0 icon data; the logos remain
// trademarks of their owners and are used only to identify the products). Do not edit: run \`npm run brand:icons\`.

export interface BrandIcon {
  source: "svg-logos" | "simple-icons";
  title: string;
  viewBox: string;
  /** SVG markup inside <svg viewBox>. */
  body: string;
  /** Single-colour marks only: fill colour (hex without #). Full-colour logos carry their own fills. */
  hex?: string;
}

export const BRAND_ICONS: Record<string, BrandIcon> = {
${rows.join("\n")}
};
`,
);
console.log(`brand icons: ${Object.keys(out).length} of ${Object.keys(out).length + missing.length} products (${missing.length} keep a monogram) → ${file}`);
