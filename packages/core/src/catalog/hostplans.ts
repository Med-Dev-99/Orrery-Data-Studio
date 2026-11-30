/**
 * Server plans for self-hosting: VPS, dedicated and bare-metal offers with their hardware, included traffic and
 * list price. Every plan's monthly price is exported into the price book (`<plan>.month`), so a spec can override
 * it like any other price and the provenance shows in the UI.
 *
 * Providers price in their own currency; EUR prices are converted at EUR_USD below. Hetzner repriced most lines
 * in 2026 (RAM costs); the table holds the list prices read from hetzner.com in November 2026.
 */
import type { Confidence, PriceEntry } from "./prices";

export const EUR_USD = 1.16;

export interface HostPlan {
  /** Price-book key prefix and spec value of the `plan` param, e.g. "hetzner.cx33". */
  id: string;
  /** Product line (preset id) the plan belongs to, e.g. "hetzner.cloud_cx". */
  line: string;
  provider: string;
  title: string;
  vcpu: number;
  memGb: number;
  diskGb: number;
  /** Included outbound traffic, TB per month (Infinity = unmetered). */
  trafficTb: number;
  bandwidthGbps: number;
  /** Dedicated cores (true) or shared vCPUs. */
  dedicated: boolean;
  arch: "x86" | "arm";
  gpuGb?: number;
  usdMonth: number;
  source: string;
  confidence: Confidence;
  asOf: string;
  note?: string;
}

export interface HostLine {
  id: string;
  provider: string;
  title: string;
  /** USD per TB beyond the included traffic. */
  overagePerTb: number;
  /** USD per GB-month of attached block storage (volumes). */
  volumeGbMonth: number;
  /** Provider snapshot backups as a share of the server price (0 = not offered). */
  backupShare: number;
  /** Servers on one private network exchange traffic without counting against the quota. */
  freePrivateTraffic: boolean;
  /** Terraform provider that can create these servers. */
  terraform?: "hcloud" | "digitalocean" | "vultr" | "linode" | "aws";
  /** Location codes, first is the default. */
  locations: string[];
}

const NOV26 = "2026-11";
const eur = (v: number) => Math.round(v * EUR_USD * 100) / 100;

export const HOST_LINES: HostLine[] = [
  { id: "hetzner.cloud_cx", provider: "Hetzner", title: "Hetzner Cloud CX (cost-optimized)", overagePerTb: eur(1), volumeGbMonth: eur(0.044), backupShare: 0.2, freePrivateTraffic: true, terraform: "hcloud", locations: ["nbg1", "fsn1", "hel1"] },
  { id: "hetzner.cloud_cax", provider: "Hetzner", title: "Hetzner Cloud CAX (Arm64)", overagePerTb: eur(1), volumeGbMonth: eur(0.044), backupShare: 0.2, freePrivateTraffic: true, terraform: "hcloud", locations: ["fsn1", "nbg1", "hel1"] },
  { id: "hetzner.cloud_cpx", provider: "Hetzner", title: "Hetzner Cloud CPX (regular performance)", overagePerTb: eur(1), volumeGbMonth: eur(0.044), backupShare: 0.2, freePrivateTraffic: true, terraform: "hcloud", locations: ["nbg1", "fsn1", "hel1", "ash", "hil"] },
  { id: "hetzner.cloud_ccx", provider: "Hetzner", title: "Hetzner Cloud CCX (dedicated vCPU)", overagePerTb: eur(1), volumeGbMonth: eur(0.044), backupShare: 0.2, freePrivateTraffic: true, terraform: "hcloud", locations: ["nbg1", "fsn1", "hel1", "ash", "hil"] },
  { id: "hetzner.dedicated", provider: "Hetzner", title: "Hetzner dedicated root servers (AX/GEX)", overagePerTb: 0, volumeGbMonth: 0, backupShare: 0, freePrivateTraffic: true, locations: ["fsn1", "hel1"] },
  { id: "digitalocean.droplet", provider: "DigitalOcean", title: "DigitalOcean Basic Droplets", overagePerTb: 10, volumeGbMonth: 0.1, backupShare: 0.2, freePrivateTraffic: true, terraform: "digitalocean", locations: ["fra1", "ams3", "nyc3", "sfo3", "sgp1"] },
  { id: "digitalocean.droplet_gp", provider: "DigitalOcean", title: "DigitalOcean General Purpose Droplets", overagePerTb: 10, volumeGbMonth: 0.1, backupShare: 0.2, freePrivateTraffic: true, terraform: "digitalocean", locations: ["fra1", "ams3", "nyc3", "sfo3"] },
  { id: "digitalocean.droplet_cpu", provider: "DigitalOcean", title: "DigitalOcean CPU-Optimized Droplets", overagePerTb: 10, volumeGbMonth: 0.1, backupShare: 0.2, freePrivateTraffic: true, terraform: "digitalocean", locations: ["fra1", "ams3", "nyc3", "sfo3"] },
  { id: "vultr.cloud_compute", provider: "Vultr", title: "Vultr Cloud Compute (regular)", overagePerTb: 10, volumeGbMonth: 0.1, backupShare: 0.2, freePrivateTraffic: true, terraform: "vultr", locations: ["fra", "ams", "ewr", "lax"] },
  { id: "linode.shared", provider: "Akamai", title: "Akamai Cloud (Linode) shared CPU", overagePerTb: 5, volumeGbMonth: 0.1, backupShare: 0.25, freePrivateTraffic: true, terraform: "linode", locations: ["eu-central", "us-east", "us-west"] },
  { id: "ovh.vps", provider: "OVHcloud", title: "OVHcloud VPS", overagePerTb: 0, volumeGbMonth: 0.05, backupShare: 0, freePrivateTraffic: false, locations: ["gra", "sbg", "bhs"] },
  { id: "aws.lightsail", provider: "AWS", title: "Amazon Lightsail", overagePerTb: 90, volumeGbMonth: 0.1, backupShare: 0, freePrivateTraffic: true, locations: ["eu-central-1", "us-east-1"] },
  { id: "aws.ec2_host", provider: "AWS", title: "Amazon EC2 (self-managed host)", overagePerTb: 90, volumeGbMonth: 0.08, backupShare: 0, freePrivateTraffic: false, terraform: "aws", locations: ["us-east-1", "eu-central-1"] },
  { id: "gcp.compute_engine", provider: "Google Cloud", title: "Google Compute Engine", overagePerTb: 120, volumeGbMonth: 0.04, backupShare: 0, freePrivateTraffic: false, locations: ["europe-west1", "us-central1"] },
  { id: "azure.vm", provider: "Microsoft", title: "Azure Virtual Machines", overagePerTb: 87, volumeGbMonth: 0.077, backupShare: 0, freePrivateTraffic: false, locations: ["westeurope", "eastus"] },
  { id: "oracle.always_free", provider: "Oracle", title: "Oracle Cloud Always Free (Ampere A1)", overagePerTb: 8.5, volumeGbMonth: 0.0255, backupShare: 0, freePrivateTraffic: true, locations: ["eu-frankfurt-1", "us-ashburn-1"] },
  { id: "self.bare_metal", provider: "Own hardware", title: "Own hardware (home lab / colocation)", overagePerTb: 0, volumeGbMonth: 0, backupShare: 0, freePrivateTraffic: true, locations: ["onprem"] },
];

const H = (id: string, line: string, title: string, vcpu: number, memGb: number, diskGb: number, trafficTb: number, priceEur: number, o: Partial<HostPlan> = {}): HostPlan => ({
  id,
  line,
  provider: "Hetzner",
  title,
  vcpu,
  memGb,
  diskGb,
  trafficTb,
  bandwidthGbps: 1,
  dedicated: false,
  arch: "x86",
  usdMonth: eur(priceEur),
  source: `Hetzner price list (EUR ${priceEur.toFixed(2)} excl. VAT, DE/FI, converted at ${EUR_USD})`,
  confidence: "medium",
  asOf: NOV26,
  ...o,
});

const D = (id: string, line: string, title: string, vcpu: number, memGb: number, diskGb: number, trafficTb: number, usd: number, o: Partial<HostPlan> = {}): HostPlan => ({
  id,
  line,
  provider: "DigitalOcean",
  title,
  vcpu,
  memGb,
  diskGb,
  trafficTb,
  bandwidthGbps: 2,
  dedicated: false,
  arch: "x86",
  usdMonth: usd,
  source: "digitalocean.com/pricing/droplets",
  confidence: "high",
  asOf: NOV26,
  ...o,
});

const G = (provider: string, line: string, id: string, title: string, vcpu: number, memGb: number, diskGb: number, trafficTb: number, usd: number, source: string, confidence: Confidence, o: Partial<HostPlan> = {}): HostPlan => ({
  id,
  line,
  provider,
  title,
  vcpu,
  memGb,
  diskGb,
  trafficTb,
  bandwidthGbps: 1,
  dedicated: false,
  arch: "x86",
  usdMonth: usd,
  source,
  confidence,
  asOf: NOV26,
  ...o,
});

const EC2 = (id: string, title: string, vcpu: number, memGb: number, hourly: number, o: Partial<HostPlan> = {}): HostPlan =>
  G("AWS", "aws.ec2_host", id, title, vcpu, memGb, 0, 0.1, Math.round(hourly * 730 * 100) / 100, `AWS on-demand ${hourly}/h x 730 h (us-east-1); EBS billed as volumeGb`, "medium", {
    dedicated: true,
    bandwidthGbps: 5,
    arch: id.includes("g.") ? "arm" : "x86",
    ...o,
  });

export const HOST_PLANS: HostPlan[] = [
  // ---- Hetzner Cloud: cost-optimized (shared Intel/AMD)
  H("hetzner.cx23", "hetzner.cloud_cx", "CX23", 2, 4, 40, 20, 5.99),
  H("hetzner.cx33", "hetzner.cloud_cx", "CX33", 4, 8, 80, 20, 8.99),
  H("hetzner.cx43", "hetzner.cloud_cx", "CX43", 8, 16, 160, 20, 16.49),
  H("hetzner.cx53", "hetzner.cloud_cx", "CX53", 16, 32, 320, 20, 29.99),
  // ---- Hetzner Cloud: Arm64 (Ampere)
  H("hetzner.cax11", "hetzner.cloud_cax", "CAX11", 2, 4, 40, 20, 6.49, { arch: "arm" }),
  H("hetzner.cax21", "hetzner.cloud_cax", "CAX21", 4, 8, 80, 20, 10.99, { arch: "arm" }),
  H("hetzner.cax31", "hetzner.cloud_cax", "CAX31", 8, 16, 160, 20, 21.49, { arch: "arm" }),
  H("hetzner.cax41", "hetzner.cloud_cax", "CAX41", 16, 32, 320, 20, 41.49, { arch: "arm" }),
  // ---- Hetzner Cloud: regular performance (shared AMD), Nuremberg prices
  H("hetzner.cpx12", "hetzner.cloud_cpx", "CPX12", 1, 2, 40, 20, 11.99),
  H("hetzner.cpx22", "hetzner.cloud_cpx", "CPX22", 2, 4, 80, 20, 19.99),
  H("hetzner.cpx32", "hetzner.cloud_cpx", "CPX32", 4, 8, 160, 20, 35.99),
  H("hetzner.cpx42", "hetzner.cloud_cpx", "CPX42", 8, 16, 320, 20, 69.99),
  H("hetzner.cpx52", "hetzner.cloud_cpx", "CPX52", 12, 24, 480, 20, 100.99),
  H("hetzner.cpx62", "hetzner.cloud_cpx", "CPX62", 16, 32, 640, 20, 130.49),
  // ---- Hetzner Cloud: general purpose (dedicated vCPU)
  H("hetzner.ccx13", "hetzner.cloud_ccx", "CCX13", 2, 8, 80, 20, 43.49, { dedicated: true }),
  H("hetzner.ccx23", "hetzner.cloud_ccx", "CCX23", 4, 16, 160, 20, 86.49, { dedicated: true }),
  H("hetzner.ccx33", "hetzner.cloud_ccx", "CCX33", 8, 32, 240, 30, 138.99, { dedicated: true }),
  H("hetzner.ccx43", "hetzner.cloud_ccx", "CCX43", 16, 64, 360, 40, 276.49, { dedicated: true }),
  H("hetzner.ccx53", "hetzner.cloud_ccx", "CCX53", 32, 128, 600, 50, 533.99, { dedicated: true }),
  H("hetzner.ccx63", "hetzner.cloud_ccx", "CCX63", 48, 192, 960, 60, 853.99, { dedicated: true }),
  // ---- Hetzner dedicated (RAID1 usable disk, unmetered 1 Gbit/s, setup fee not modelled)
  H("hetzner.ax41", "hetzner.dedicated", "AX41 (Ryzen 5 3600, 6c/12t)", 12, 64, 512, Infinity, 59, { dedicated: true, note: "No setup fee" }),
  H("hetzner.ax42", "hetzner.dedicated", "AX42 (Ryzen 7 PRO 8700GE, 8c/16t)", 16, 64, 512, Infinity, 99, { dedicated: true, note: "EUR 49 setup fee" }),
  H("hetzner.ax102", "hetzner.dedicated", "AX102 (Ryzen 9 7950X3D, 16c/32t)", 32, 128, 1920, Infinity, 259, { dedicated: true, note: "EUR 129 setup fee" }),
  H("hetzner.ax162", "hetzner.dedicated", "AX162 (EPYC 9454P, 48c/96t)", 96, 256, 1920, Infinity, 614, { dedicated: true, note: "EUR 304 setup fee" }),
  H("hetzner.gex44", "hetzner.dedicated", "GEX44 (RTX 4000 SFF Ada 20 GB)", 20, 64, 1920, Infinity, 184, { dedicated: true, gpuGb: 20, confidence: "low", asOf: "2025-H2", source: "Hetzner GPU server list price (EUR 184, 2025; not re-checked after the 2026 repricing)" }),
  // ---- DigitalOcean
  D("do.s-1vcpu-512mb", "digitalocean.droplet", "Basic 1 vCPU / 512 MiB", 1, 0.5, 10, 0.5, 4),
  D("do.s-1vcpu-1gb", "digitalocean.droplet", "Basic 1 vCPU / 1 GiB", 1, 1, 25, 1, 6),
  D("do.s-1vcpu-2gb", "digitalocean.droplet", "Basic 1 vCPU / 2 GiB", 1, 2, 50, 2, 12),
  D("do.s-2vcpu-2gb", "digitalocean.droplet", "Basic 2 vCPU / 2 GiB", 2, 2, 60, 3, 18),
  D("do.s-2vcpu-4gb", "digitalocean.droplet", "Basic 2 vCPU / 4 GiB", 2, 4, 80, 4, 24),
  D("do.s-4vcpu-8gb", "digitalocean.droplet", "Basic 4 vCPU / 8 GiB", 4, 8, 160, 5, 48),
  D("do.s-8vcpu-16gb", "digitalocean.droplet", "Basic 8 vCPU / 16 GiB", 8, 16, 320, 6, 96),
  D("do.g-2vcpu-8gb", "digitalocean.droplet_gp", "General Purpose 2 vCPU / 8 GiB", 2, 8, 25, 4, 63, { dedicated: true }),
  D("do.g-4vcpu-16gb", "digitalocean.droplet_gp", "General Purpose 4 vCPU / 16 GiB", 4, 16, 50, 5, 126, { dedicated: true }),
  D("do.g-8vcpu-32gb", "digitalocean.droplet_gp", "General Purpose 8 vCPU / 32 GiB", 8, 32, 100, 6, 252, { dedicated: true }),
  D("do.c-2", "digitalocean.droplet_cpu", "CPU-Optimized 2 vCPU / 4 GiB", 2, 4, 25, 4, 42, { dedicated: true }),
  D("do.c-4", "digitalocean.droplet_cpu", "CPU-Optimized 4 vCPU / 8 GiB", 4, 8, 50, 5, 84, { dedicated: true }),
  D("do.c-8", "digitalocean.droplet_cpu", "CPU-Optimized 8 vCPU / 16 GiB", 8, 16, 100, 6, 168, { dedicated: true }),
  // ---- Vultr (list prices not re-checked: the pricing page refuses automated reads)
  G("Vultr", "vultr.cloud_compute", "vultr.vc2-1c-1gb", "1 vCPU / 1 GB", 1, 1, 25, 1, 5, "Vultr list price (2025)", "low", { asOf: "2025-H2" }),
  G("Vultr", "vultr.cloud_compute", "vultr.vc2-1c-2gb", "1 vCPU / 2 GB", 1, 2, 55, 2, 10, "Vultr list price (2025)", "low", { asOf: "2025-H2" }),
  G("Vultr", "vultr.cloud_compute", "vultr.vc2-2c-4gb", "2 vCPU / 4 GB", 2, 4, 80, 3, 20, "Vultr list price (2025)", "low", { asOf: "2025-H2" }),
  G("Vultr", "vultr.cloud_compute", "vultr.vc2-4c-8gb", "4 vCPU / 8 GB", 4, 8, 160, 4, 40, "Vultr list price (2025)", "low", { asOf: "2025-H2" }),
  G("Vultr", "vultr.cloud_compute", "vultr.vc2-6c-16gb", "6 vCPU / 16 GB", 6, 16, 320, 5, 80, "Vultr list price (2025)", "low", { asOf: "2025-H2" }),
  // ---- Akamai / Linode
  G("Akamai", "linode.shared", "linode.g6-nanode-1", "Nanode 1 GB", 1, 1, 25, 1, 5, "Linode list price (2025)", "low", { asOf: "2025-H2", bandwidthGbps: 0.04 * 25 }),
  G("Akamai", "linode.shared", "linode.g6-standard-1", "Linode 2 GB", 1, 2, 50, 2, 12, "Linode list price (2025)", "low", { asOf: "2025-H2", bandwidthGbps: 2 }),
  G("Akamai", "linode.shared", "linode.g6-standard-2", "Linode 4 GB", 2, 4, 80, 4, 24, "Linode list price (2025)", "low", { asOf: "2025-H2", bandwidthGbps: 4 }),
  G("Akamai", "linode.shared", "linode.g6-standard-4", "Linode 8 GB", 4, 8, 160, 5, 48, "Linode list price (2025)", "low", { asOf: "2025-H2", bandwidthGbps: 5 }),
  G("Akamai", "linode.shared", "linode.g6-standard-6", "Linode 16 GB", 6, 16, 320, 8, 96, "Linode list price (2025)", "low", { asOf: "2025-H2", bandwidthGbps: 6 }),
  // ---- OVHcloud VPS (unmetered traffic, bandwidth capped per plan; prices may be promotional)
  G("OVHcloud", "ovh.vps", "ovh.vps-1", "VPS-1", 2, 4, 40, Infinity, 4.54, "ovhcloud.com/en/vps (from-price)", "low", { bandwidthGbps: 0.5 }),
  G("OVHcloud", "ovh.vps", "ovh.vps-2", "VPS-2", 4, 8, 75, Infinity, 8.5, "ovhcloud.com/en/vps (from-price)", "low", { bandwidthGbps: 1 }),
  G("OVHcloud", "ovh.vps", "ovh.vps-3", "VPS-3", 6, 12, 100, Infinity, 12.32, "ovhcloud.com/en/vps (from-price)", "low", { bandwidthGbps: 2 }),
  G("OVHcloud", "ovh.vps", "ovh.vps-4", "VPS-4", 8, 24, 200, Infinity, 23.37, "ovhcloud.com/en/vps (from-price)", "low", { bandwidthGbps: 3 }),
  // ---- Amazon Lightsail bundles (IPv4)
  G("AWS", "aws.lightsail", "lightsail.small", "Lightsail 2 GB", 2, 2, 60, 3, 12, "Lightsail bundle list price (2025)", "low", { asOf: "2025-H2" }),
  G("AWS", "aws.lightsail", "lightsail.medium", "Lightsail 4 GB", 2, 4, 80, 4, 24, "Lightsail bundle list price (2025)", "low", { asOf: "2025-H2" }),
  G("AWS", "aws.lightsail", "lightsail.large", "Lightsail 8 GB", 2, 8, 160, 5, 44, "Lightsail bundle list price (2025)", "low", { asOf: "2025-H2" }),
  G("AWS", "aws.lightsail", "lightsail.xlarge", "Lightsail 16 GB", 4, 16, 320, 6, 84, "Lightsail bundle list price (2025)", "low", { asOf: "2025-H2" }),
  G("AWS", "aws.lightsail", "lightsail.2xlarge", "Lightsail 32 GB", 8, 32, 640, 7, 164, "Lightsail bundle list price (2025)", "low", { asOf: "2025-H2" }),
  // ---- EC2 as a host you manage yourself
  EC2("ec2.t4g.medium", "t4g.medium (burstable Arm)", 2, 4, 0.0336, { dedicated: false }),
  EC2("ec2.m7g.large", "m7g.large", 2, 8, 0.0816),
  EC2("ec2.m7g.xlarge", "m7g.xlarge", 4, 16, 0.1632),
  EC2("ec2.m7g.2xlarge", "m7g.2xlarge", 8, 32, 0.3264),
  EC2("ec2.c7g.xlarge", "c7g.xlarge", 4, 8, 0.145),
  EC2("ec2.r7g.large", "r7g.large", 2, 16, 0.1071),
  // ---- Google Compute Engine (on-demand, no sustained-use discount)
  G("Google Cloud", "gcp.compute_engine", "gce.e2-medium", "e2-medium", 2, 4, 0, 0, 24.46, "GCE on-demand list price (us-central1, 2025)", "low", { asOf: "2025-H2" }),
  G("Google Cloud", "gcp.compute_engine", "gce.e2-standard-2", "e2-standard-2", 2, 8, 0, 0, 48.92, "GCE on-demand list price (us-central1, 2025)", "low", { asOf: "2025-H2" }),
  G("Google Cloud", "gcp.compute_engine", "gce.e2-standard-4", "e2-standard-4", 4, 16, 0, 0, 97.83, "GCE on-demand list price (us-central1, 2025)", "low", { asOf: "2025-H2" }),
  G("Google Cloud", "gcp.compute_engine", "gce.n2-standard-4", "n2-standard-4", 4, 16, 0, 0, 141.62, "GCE on-demand list price (us-central1, 2025)", "low", { asOf: "2025-H2", dedicated: true }),
  // ---- Azure VMs (pay-as-you-go, Linux)
  G("Microsoft", "azure.vm", "azure.b2s", "B2s", 2, 4, 0, 0.1, 30.37, "Azure pay-as-you-go list price (East US, 2025)", "low", { asOf: "2025-H2" }),
  G("Microsoft", "azure.vm", "azure.b2ms", "B2ms", 2, 8, 0, 0.1, 60.74, "Azure pay-as-you-go list price (East US, 2025)", "low", { asOf: "2025-H2" }),
  G("Microsoft", "azure.vm", "azure.d2s_v5", "D2s v5", 2, 8, 0, 0.1, 70.08, "Azure pay-as-you-go list price (East US, 2025)", "low", { asOf: "2025-H2", dedicated: true }),
  G("Microsoft", "azure.vm", "azure.d4s_v5", "D4s v5", 4, 16, 0, 0.1, 140.16, "Azure pay-as-you-go list price (East US, 2025)", "low", { asOf: "2025-H2", dedicated: true }),
  // ---- Oracle Cloud Always Free
  G("Oracle", "oracle.always_free", "oracle.a1-flex-free", "VM.Standard.A1.Flex (4 OCPU / 24 GB, free tier)", 4, 24, 200, 10, 0, "Oracle Cloud Free Tier terms", "medium", { arch: "arm", dedicated: true, asOf: "2025-H2", note: "Capacity is often unavailable; idle instances can be reclaimed" }),
  // ---- Own hardware: set vcpu/memoryGb/diskGb/monthlyPrice on the component
  G("Own hardware", "self.bare_metal", "self.mini_pc", "Mini PC (8 threads, 32 GB, 1 TB NVMe)", 8, 32, 1000, Infinity, 25, "Amortised: EUR 600 over 36 months + ~25 W at EUR 0.30/kWh", "low", { dedicated: true, bandwidthGbps: 0.25, note: "Home uplink: set bandwidthGbps to your upload speed" }),
  G("Own hardware", "self.bare_metal", "self.server_1u", "1U server (32 threads, 128 GB, 4 TB NVMe)", 32, 128, 4000, Infinity, 160, "Amortised: EUR 3,500 over 36 months + colocation EUR 60/month", "low", { dedicated: true, bandwidthGbps: 1 }),
];

const BY_ID = new Map(HOST_PLANS.map((p) => [p.id, p]));
const LINE_BY_ID = new Map(HOST_LINES.map((l) => [l.id, l]));
for (const p of HOST_PLANS) if (!LINE_BY_ID.has(p.line)) throw new Error(`Host plan ${p.id} belongs to unknown line ${p.line}`);

export function getHostPlan(id: string): HostPlan | undefined {
  return BY_ID.get(id);
}

export function getHostLine(id: string): HostLine | undefined {
  return LINE_BY_ID.get(id);
}

export function plansOfLine(line: string): HostPlan[] {
  return HOST_PLANS.filter((p) => p.line === line).sort((a, b) => a.usdMonth - b.usdMonth);
}

/** Price-book entries for every plan and line, merged into the main price book. */
export function hostPriceEntries(): PriceEntry[] {
  const out: PriceEntry[] = [];
  for (const p of HOST_PLANS) {
    out.push({
      key: `${p.id}.month`,
      usd: p.usdMonth,
      unit: "server-month",
      description: `${p.provider} ${p.title}: ${p.vcpu} ${p.dedicated ? "dedicated" : "shared"} vCPU, ${p.memGb} GB RAM, ${p.diskGb} GB disk, ${Number.isFinite(p.trafficTb) ? `${p.trafficTb} TB` : "unmetered"} traffic${p.note ? ` (${p.note})` : ""}`,
      source: p.source,
      asOf: p.asOf,
      confidence: p.confidence,
    });
  }
  for (const l of HOST_LINES) {
    const src = l.provider === "Hetzner" ? `Hetzner price list (converted at ${EUR_USD})` : `${l.provider} public pricing`;
    out.push({ key: `${l.id}.overage.tb`, usd: l.overagePerTb, unit: "TB", description: `${l.title}: outbound traffic beyond the included quota`, source: src, asOf: NOV26, confidence: l.provider === "Hetzner" || l.provider === "DigitalOcean" ? "medium" : "low" });
    out.push({ key: `${l.id}.volume.gb_month`, usd: l.volumeGbMonth, unit: "GB-month", description: `${l.title}: attached block storage`, source: src, asOf: NOV26, confidence: "low" });
  }
  return out;
}
