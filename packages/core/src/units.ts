/**
 * Human-friendly units used throughout specs: "250ms", "5m", "1.2KB", "50k/s", "3M/h", "20%", "06:00".
 * Everything is normalised to SI base units internally: seconds, bytes, per-second rates, plain ratios.
 */

const DURATION_UNITS: Record<string, number> = {
  us: 1e-6,
  ms: 1e-3,
  s: 1,
  sec: 1,
  m: 60,
  min: 60,
  h: 3600,
  hr: 3600,
  d: 86400,
  day: 86400,
  w: 604800,
};

const SIZE_UNITS: Record<string, number> = {
  b: 1,
  kb: 1e3,
  mb: 1e6,
  gb: 1e9,
  tb: 1e12,
  pb: 1e15,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
  tib: 1024 ** 4,
};

const MAGNITUDE: Record<string, number> = { k: 1e3, K: 1e3, M: 1e6, B: 1e9, G: 1e9, T: 1e12 };

export class UnitError extends Error {}

/** Parses "12", "12.5", "50k", "3M", "20%" → number. Percent becomes a ratio (20% → 0.2). */
export function parseNumber(value: unknown, what = "number"): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new UnitError(`Invalid ${what}: ${value}`);
    return value;
  }
  if (typeof value !== "string") throw new UnitError(`Invalid ${what}: ${JSON.stringify(value)}`);
  const s = value.trim().replace(/_/g, "").replace(/,/g, "");
  const pct = /^(-?\d*\.?\d+(?:e[+-]?\d+)?)\s*%$/i.exec(s);
  if (pct) return Number(pct[1]) / 100;
  const m = /^(-?\d*\.?\d+(?:e[+-]?\d+)?)\s*([kKMBGT]?)$/.exec(s);
  if (!m) throw new UnitError(`Invalid ${what}: "${value}"`);
  return Number(m[1]) * (m[2] ? MAGNITUDE[m[2]] : 1);
}

/** Parses durations such as "250ms", "2s", "5m", "1h30m", "3d" or a bare number of seconds. */
export function parseDuration(value: unknown, what = "duration"): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) throw new UnitError(`Invalid ${what}: ${value}`);
    return value;
  }
  if (typeof value !== "string") throw new UnitError(`Invalid ${what}: ${JSON.stringify(value)}`);
  const s = value.trim().toLowerCase();
  if (/^\d*\.?\d+$/.test(s)) return Number(s);
  const re = /(\d*\.?\d+)\s*(us|ms|sec|min|hr|day|s|m|h|d|w)/g;
  let total = 0;
  let consumed = "";
  let match: RegExpExecArray | null;
  while ((match = re.exec(s)) !== null) {
    total += Number(match[1]) * DURATION_UNITS[match[2]];
    consumed += match[0];
  }
  if (consumed.replace(/\s/g, "") !== s.replace(/\s/g, "")) {
    throw new UnitError(`Invalid ${what}: "${value}" (use e.g. 250ms, 30s, 5m, 2h, 1d)`);
  }
  return total;
}

/** Parses sizes such as "1.2KB", "500MB", "2GiB" or a bare number of bytes. */
export function parseSize(value: unknown, what = "size"): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) throw new UnitError(`Invalid ${what}: ${value}`);
    return value;
  }
  if (typeof value !== "string") throw new UnitError(`Invalid ${what}: ${JSON.stringify(value)}`);
  const m = /^(\d*\.?\d+)\s*([a-z]*)$/i.exec(value.trim());
  if (!m) throw new UnitError(`Invalid ${what}: "${value}"`);
  const unit = (m[2] || "b").toLowerCase();
  const mult = SIZE_UNITS[unit];
  if (mult === undefined) throw new UnitError(`Invalid ${what} unit in "${value}" (use B, KB, MB, GB, TB, KiB, MiB, GiB)`);
  return Number(m[1]) * mult;
}

/**
 * Parses rates into "per second": "50k/s", "3M/h", "1200/min", "2.5k rps", "100MB/s" (bytes per second
 * when a size unit is present - use parseByteRate for that), or a bare number (already per second).
 */
export function parseRate(value: unknown, what = "rate"): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) throw new UnitError(`Invalid ${what}: ${value}`);
    return value;
  }
  if (typeof value !== "string") throw new UnitError(`Invalid ${what}: ${JSON.stringify(value)}`);
  const s = value.trim().replace(/\s*(rps|qps|eps|msg\/s|req\/s|records\/s|rec\/s)$/i, "/s");
  const m = /^([^/]+)\/\s*(\w+)$/.exec(s);
  if (!m) return parseNumber(s, what);
  const amount = parseNumber(m[1].trim(), what);
  const per = DURATION_UNITS[m[2].toLowerCase()];
  if (per === undefined) throw new UnitError(`Invalid ${what} period in "${value}" (use /s, /min, /h, /d)`);
  return amount / per;
}

/** Parses byte rates: "100MB/s", "2GB/h", or a bare number of bytes per second. */
export function parseByteRate(value: unknown, what = "byte rate"): number {
  if (typeof value === "number") return parseRate(value, what);
  if (typeof value !== "string") throw new UnitError(`Invalid ${what}: ${JSON.stringify(value)}`);
  const m = /^([^/]+)\/\s*(\w+)$/.exec(value.trim());
  if (!m) return parseSize(value, what);
  const per = DURATION_UNITS[m[2].toLowerCase()];
  if (per === undefined) throw new UnitError(`Invalid ${what} period in "${value}"`);
  return parseSize(m[1].trim(), what) / per;
}

/** "06:00" → seconds after midnight. */
export function parseTimeOfDay(value: unknown, what = "time of day"): number {
  if (typeof value === "number") return value;
  if (typeof value !== "string") throw new UnitError(`Invalid ${what}: ${JSON.stringify(value)}`);
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) throw new UnitError(`Invalid ${what}: "${value}" (use HH:MM)`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3] ?? 0);
  if (h > 23 || min > 59 || sec > 59) throw new UnitError(`Invalid ${what}: "${value}"`);
  return h * 3600 + min * 60 + sec;
}

/** Ratio: "20%" → 0.2, 0.2 → 0.2. */
export function parseRatio(value: unknown, what = "ratio"): number {
  return parseNumber(value, what);
}

// ---------------------------------------------------------------- formatting

export function formatNumber(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return n > 0 ? "∞" : n < 0 ? "-∞" : "n/a";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${trim(n / 1e9, digits)}B`;
  if (abs >= 1e6) return `${trim(n / 1e6, digits)}M`;
  if (abs >= 1e4) return `${trim(n / 1e3, digits)}k`;
  if (abs >= 100) return `${Math.round(n)}`;
  return trim(n, digits);
}

function trim(n: number, digits: number): string {
  return Number(n.toFixed(digits)).toString();
}

export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec)) return "∞";
  if (sec < 0) return `-${formatDuration(-sec)}`;
  if (sec === 0) return "0s";
  if (sec < 1e-3) return `${trim(sec * 1e6, 0)}µs`;
  if (sec < 1) return `${trim(sec * 1e3, sec < 0.01 ? 2 : 0)}ms`;
  if (sec < 60) return `${trim(sec, sec < 10 ? 2 : 1)}s`;
  if (sec < 3600) {
    let m = Math.floor(sec / 60);
    let s = Math.round(sec - m * 60);
    if (s === 60) {
      m += 1;
      s = 0;
    }
    if (m === 60) return "1h";
    return s ? `${m}m${s}s` : `${m}m`;
  }
  if (sec < 86400) {
    let h = Math.floor(sec / 3600);
    let m = Math.round((sec - h * 3600) / 60);
    if (m === 60) {
      h += 1;
      m = 0;
    }
    if (h === 24) return "1d";
    return m ? `${h}h${m}m` : `${h}h`;
  }
  let d = Math.floor(sec / 86400);
  let h = Math.round((sec - d * 86400) / 3600);
  if (h === 24) {
    d += 1;
    h = 0;
  }
  return h ? `${d}d${h}h` : `${d}d`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "∞";
  const abs = Math.abs(bytes);
  if (abs >= 1e15) return `${trim(bytes / 1e15, 2)}PB`;
  if (abs >= 1e12) return `${trim(bytes / 1e12, 2)}TB`;
  if (abs >= 1e9) return `${trim(bytes / 1e9, 2)}GB`;
  if (abs >= 1e6) return `${trim(bytes / 1e6, 1)}MB`;
  if (abs >= 1e3) return `${trim(bytes / 1e3, 1)}KB`;
  return `${Math.round(bytes)}B`;
}

export function formatRate(perSec: number, unit = "/s"): string {
  if (!Number.isFinite(perSec)) return "∞";
  if (perSec > 0 && perSec < 0.1) return `${formatNumber(perSec * 3600)}/h`;
  return `${formatNumber(perSec)}${unit}`;
}

export function formatByteRate(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`;
}

const CURRENCY_SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", CHF: "CHF ", JPY: "¥", CAD: "CA$", AUD: "A$", INR: "₹" };

export function formatMoney(amount: number, currency = "USD"): string {
  const sym = CURRENCY_SYMBOL[currency] ?? `${currency} `;
  if (!Number.isFinite(amount)) return `${sym}∞`;
  const abs = Math.abs(amount);
  const sign = amount < 0 ? "-" : "";
  if (abs >= 1e6) return `${sign}${sym}${trim(abs / 1e6, 2)}M`;
  if (abs >= 1e4) return `${sign}${sym}${trim(abs / 1e3, 1)}k`;
  if (abs >= 100) return `${sign}${sym}${Math.round(abs).toLocaleString("en-US")}`;
  return `${sign}${sym}${abs.toFixed(2)}`;
}

export function formatPct(ratio: number, digits = 0): string {
  if (!Number.isFinite(ratio)) return "∞";
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function formatTimeOfDay(secondsSinceMidnight: number): string {
  const s = ((secondsSinceMidnight % 86400) + 86400) % 86400;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s - h * 3600) / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Simulation-clock formatter: "d1 20:15" style for multi-day horizons. */
export function formatSimClock(t: number): string {
  const day = Math.floor(t / 86400);
  return `${day > 0 ? `d${day + 1} ` : ""}${formatTimeOfDay(t)}`;
}
