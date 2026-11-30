/**
 * Regenerates apps/web/src/brandIcons.ts: an icon for every catalog preset. Sources, in order of preference:
 *   1. SVG Logos (@iconify-json/logos, CC0): full-colour logos, including individual AWS services.
 *   2. Simple Icons (CC0): single-colour brand marks, drawn in the brand colour.
 *   3. theSVG (@iconify-json/thesvg-color, MIT) and selfh.st icons (@iconify-json/selfhst, CC BY 4.0).
 *   4. The vendor's GitHub organisation avatar for vendors no open set carries (trademark images, not openly
 *      licensed; stored in public/brand/, fetched with --fetch). See public/brand/NOTICE.md.
 *   5. A lucide glyph for things that are not brands (custom app, webhooks, own hardware…).
 * Matching: hand-checked OVERRIDES → cloud service id (aws.msk → aws-msk) → product name (sets 1–3) → vendor.
 * Wide wordmarks are skipped: they are unreadable in a 24 px tile. Run: `npm run brand:icons` (add --fetch to
 * download missing avatars, --print to review every match, --missing to list what is left).
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as si from "simple-icons";
import { listPresets } from "@preflight/core";

const require = createRequire(import.meta.url);

type Out =
  | {
      source: "svg-logos" | "simple-icons" | "thesvg" | "selfhst";
      title: string;
      viewBox: string;
      body: string;
      /** Single-colour marks only: the brand colour to fill with. */
      hex?: string;
    }
  | { source: "github-avatar"; title: string; image: string }
  | { source: "glyph"; title: string; glyph: string };

// ------------------------------------------------------------------ sources
const simple = new Map<string, { title: string; hex: string; path: string }>();
for (const v of Object.values(si) as unknown[]) {
  const i = v as { slug?: string; title?: string; hex?: string; path?: string };
  if (i?.slug && i.path) simple.set(i.slug, { title: i.title!, hex: i.hex!, path: i.path });
}

interface IconifySet {
  width?: number;
  height?: number;
  icons: Record<string, { body: string; width?: number; height?: number; left?: number; top?: number }>;
  aliases?: Record<string, { parent: string }>;
}
const logosSet = require("@iconify-json/logos/icons.json") as IconifySet;
const thesvgSet = require("@iconify-json/thesvg-color/icons.json") as IconifySet;
const selfhstSet = require("@iconify-json/selfhst/icons.json") as IconifySet;

function fromSet(set: IconifySet, source: "svg-logos" | "thesvg" | "selfhst", name: string): Out | undefined {
  const alias = set.aliases?.[name]?.parent;
  const i = set.icons[name] ?? (alias ? set.icons[alias] : undefined);
  if (!i) return undefined;
  const w = i.width ?? set.width ?? 16;
  const h = i.height ?? set.height ?? 16;
  if (w / h > 1.85 || h / w > 1.85) return undefined; // wordmark, not a mark
  // Iconify ids inside a body ("SVGabc") must stay unique once many logos share a page.
  const body = i.body.replace(/\bSVG([A-Za-z0-9]+)/g, `SVG${source}${name.replace(/[^a-z0-9]/gi, "")}$1`);
  return { source, title: name, viewBox: `${i.left ?? 0} ${i.top ?? 0} ${w} ${h}`, body };
}
const logo = (name: string) => fromSet(logosSet, "svg-logos", name);
const thesvg = (name: string) => fromSet(thesvgSet, "thesvg", name);
const selfhst = (name: string) => fromSet(selfhstSet, "selfhst", name);
function mark(slug: string): Out | undefined {
  const i = simple.get(slug);
  return i ? { source: "simple-icons", title: i.title, viewBox: "0 0 24 24", body: `<path d="${i.path}"/>`, hex: i.hex } : undefined;
}
/** "logos:kafka-icon", "si:apachekafka", "thesvg:fivetran", "selfhst:crowdsec", "gh:redpanda-data", "glyph:webhook". */
function byRef(ref: string): Out | undefined {
  const [src, name] = ref.split(":");
  if (src === "logos") return logo(name);
  if (src === "thesvg") return thesvg(name);
  if (src === "selfhst") return selfhst(name);
  if (src === "gh") return { source: "github-avatar", title: name, image: `brand/${name.toLowerCase()}.png` };
  if (src === "glyph") return { source: "glyph", title: name, glyph: name };
  return mark(name);
}

/**
 * Vendors no open icon set carries: their GitHub organisation avatar (the company's own logo). Hand-checked org
 * names; the images are reviewed by eye after --fetch.
 */
const GITHUB: Record<string, string> = {
  snowplow: "snowplow",
  "snowplow.collector": "snowplow",
  meltano: "meltano",
  estuary: "estuary",
  "confluent.connectors": "confluentinc",
  "confluent.standard": "confluentinc",
  "confluent.enterprise": "confluentinc",
  "confluent.dedicated": "confluentinc",
  "confluent.flink": "confluentinc",
  "confluent.schema_registry": "confluentinc",
  "redpanda.cloud": "redpanda-data",
  "redpanda.self_hosted": "redpanda-data",
  "redpanda.connect": "redpanda-data",
  warpstream: "warpstreamlabs",
  "aiven.kafka": "aiven",
  materialize: "MaterializeInc",
  ververica: "ververica",
  sqlmesh: "TobikoData",
  coalesce: "coalesceio",
  delta_lake: "delta-io",
  dragonfly: "dragonflydb",
  imply: "implydata",
  startree: "startreedata",
  tinybird: "tinybirdco",
  turbopuffer: "turbopuffer",
  firebolt: "firebolt-db",
  starburst: "starburstdata",
  dremio: "dremio",
  motherduck: "motherduckdb",
  astronomer: "astronomer",
  mage: "mage-ai",
  lightdash: "lightdash",
  hex: "hex-inc",
  thoughtspot: "thoughtspot",
  hightouch: "hightouchio",
  census: "sutrolabs",
  great_expectations: "great-expectations",
  soda: "sodadata",
  elementary: "elementary-data",
  protegrity: "Protegrity",
  skyflow: "skyflowapi",
  datahub: "datahub-project",
  openmetadata: "open-metadata",
  atlan: "atlanhq",
  collibra: "collibra",
  alation: "Alation",
  montecarlo: "monte-carlo-data",
  onetrust: "onetrust-oss",
  didomi: "didomi",
  immuta: "immuta",
  fail2ban: "fail2ban",
  restic: "restic",
  pgbackrest: "pgbackrest",
  walg: "wal-g",
};

/** Not brands: a lucide glyph (names must exist in BRAND_GLYPHS, apps/web/src/brandGlyphs.ts). */
const GLYPH: Record<string, string> = {
  "app.clickstream": "mouse-pointer-click",
  sftp: "folder-input",
  webhooks: "webhook",
  feature_api: "braces",
  ml_model: "brain-circuit",
  data_product: "package",
  "self.homelab": "house",
  "self.colocation": "building-2",
};

// ------------------------------------------------------------------ hand-checked matches
/** Preset id → "logos:<name>" | "si:<slug>" | null (keep the monogram). */
const OVERRIDES: Record<string, string | null> = {
  "azure.synapse_serverless": "logos:azure-icon", // selfh.st "synapse" is the Matrix server
  "aws.sagemaker_endpoint": "logos:aws", // selfh.st "amazon" is the retail smile
  "app.node": "logos:nodejs-icon",
  timescale: "thesvg:timescale", // vendor renamed to Tiger Data; the product keeps the Timescale mark
  "timescaledb.self_hosted": "thesvg:timescale",
  "ovh.vps": "thesvg:ovh",
  "bunny.cdn": "thesvg:bunnydotnet",
  delta_lake: "gh:delta-io", // "delta" in every icon set is Delta Air Lines
  elementary: "gh:elementary-data", // "elementary" in the icon sets is elementary OS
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
  if (GLYPH[id]) return { icon: byRef(`glyph:${GLYPH[id]}`)!, how: "glyph" };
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
  // theSVG and selfh.st by product name, before falling back to the parent company's logo.
  for (let n = Math.min(4, words.length); n >= 1; n--) {
    const dashed = words.slice(0, n).join("-");
    for (const get of [thesvg, selfhst]) for (const name of [`${dashed}-icon`, dashed]) {
      if (name === "google" || name === "google-icon") continue;
      const icon = get(name);
      if (icon) return { icon, how: "product3" };
    }
  }
  // The product's own avatar beats the parent company (SQLMesh and Census are Fivetran products now).
  if (GITHUB[id]) return { icon: byRef(`gh:${GITHUB[id]}`)!, how: "github" };
  if (cloud === "azure") return { icon: logo("azure-icon")!, how: "vendor" };
  const v = VENDOR[vendor];
  if (v && byRef(v)) return { icon: byRef(v)!, how: "vendor" };
  const vn = norm(vendor);
  for (const name of [`${vn.join("-")}-icon`, vn.join("-")]) if (logo(name)) return { icon: logo(name)!, how: "vendor" };
  if (mark(vn.join(""))) return { icon: mark(vn.join(""))!, how: "vendor" };
  for (const name of [`${vn.join("-")}-icon`, vn.join("-")]) for (const get of [thesvg, selfhst]) if (get(name)) return { icon: get(name)!, how: "vendor" };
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
  log.push(`${m.how.padEnd(8)} ${p.id.padEnd(34)} ${p.title.padEnd(44)} → ${m.icon.source}:${m.icon.title}`);
}
if (process.argv.includes("--print")) console.log(log.join("\n"));
if (process.argv.includes("--missing")) console.log("No logo:", missing.join(", "));

const here = dirname(fileURLToPath(import.meta.url));
const file = join(here, "../src/brandIcons.ts");

if (process.argv.includes("--fetch")) {
  const dir = join(here, "../public/brand");
  mkdirSync(dir, { recursive: true });
  for (const org of new Set(Object.values(out).flatMap((o) => (o.source === "github-avatar" ? [o.title] : [])))) {
    const target = join(dir, `${org.toLowerCase()}.png`);
    if (existsSync(target)) continue;
    const res = await fetch(`https://github.com/${org}.png?size=96`);
    if (!res.ok) throw new Error(`avatar ${org}: HTTP ${res.status}`);
    writeFileSync(target, Buffer.from(await res.arrayBuffer()));
    // GitHub serves some avatars as JPEG; store every file as a real PNG so the extension tells the truth.
    execFileSync("magick", [target, `png:${target}`]);
    console.log(`fetched ${org}`);
  }
}
const rows = Object.entries(out).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
writeFileSync(
  file,
  `// Generated by apps/web/scripts/brand-icons.ts from SVG Logos and Simple Icons (CC0), theSVG (MIT), selfh.st icons
// (CC BY 4.0) and vendor GitHub avatars (public/brand/). All logos remain trademarks of their owners and are used only
// to identify the products. Do not edit: run \`npm run brand:icons\`.

export type BrandIcon =
  | {
      source: "svg-logos" | "simple-icons" | "thesvg" | "selfhst";
      title: string;
      viewBox: string;
      /** SVG markup inside <svg viewBox>. */
      body: string;
      /** Single-colour marks only: fill colour (hex without #). Full-colour logos carry their own fills. */
      hex?: string;
    }
  /** Vendor avatar image under public/ (served at /brand/…). */
  | { source: "github-avatar"; title: string; image: string }
  /** Not a brand: a lucide glyph name (see brandGlyphs.ts). */
  | { source: "glyph"; title: string; glyph: string };

export const BRAND_ICONS: Record<string, BrandIcon> = {
${rows.join("\n")}
};
`,
);
console.log(`brand icons: ${Object.keys(out).length} of ${Object.keys(out).length + missing.length} products (${missing.length} keep a monogram) → ${file}`);
