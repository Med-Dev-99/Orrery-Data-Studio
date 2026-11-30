/**
 * Canvas scenes for the landing page. Each factory returns a draw function with its own state; <Scene> calls it
 * every frame. Everything is illustrative motion; the numbers the page states as facts come from facts.json.
 */
import { rgba, rng, roundRect, text, type Draw, type Tokens } from "./anim";

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const ease = (k: number) => 1 - Math.pow(1 - clamp(k, 0, 1), 3);

function bezier(p0: number, p1: number, p2: number, p3: number, k: number) {
  const u = 1 - k;
  return u * u * u * p0 + 3 * u * u * k * p1 + 3 * u * k * k * p2 + k * k * k * p3;
}

function healthColor(c: Tokens, load: number) {
  return load >= 1 ? c.bad : load >= 0.8 ? c.warn : c.edgeFlow;
}

// ------------------------------------------------------------------ hero: an event stream with a bottleneck
/**
 * Partition lanes full of records flowing left to right. A consumer line near the right edge can only take so many
 * records per second per lane: during traffic bursts queues form in front of it (backpressure), then drain.
 */
export interface StreamInput {
  x: number;
  y: number;
  inside: boolean;
  moved: number;
  /** Click positions waiting to become traffic spikes. */
  spikes: Array<{ x: number; y: number }>;
}

export function makeStreamField(input?: { current: StreamInput }): Draw {
  const r = rng(11);
  const rings: Array<{ x: number; y: number; born: number }> = [];
  let injectAcc = 0;
  interface Rec {
    x: number;
    v: number;
    burst: boolean;
    state: "in" | "queued" | "out";
  }
  interface Lane {
    y: number;
    v: number;
    rate: number;
    acc: number;
    recs: Rec[];
    queue: Rec[];
    nextFree: number;
    cap: number;
  }
  let lanes: Lane[] = [];
  let size = "";
  return (ctx, { t, dt, w, h, c }) => {
    const key = `${Math.round(w)}x${Math.round(h)}`;
    if (key !== size) {
      size = key;
      const gap = 28;
      const n = Math.max(6, Math.floor((h - 30) / gap));
      lanes = Array.from({ length: n }, (_, i) => {
        const rate = 0.5 + r() * 1.1;
        // Comfortable on average, overwhelmed during bursts: queues form, then drain.
        return { y: 22 + i * gap, v: 60 + r() * 70, rate, acc: r(), recs: [], queue: [], nextFree: 0, cap: rate * 1.5 + 0.5 };
      });
    }
    const lineX = w * 0.78;
    // The visitor's cursor is a producer: moving it adds traffic to the nearest lanes, a click adds a spike.
    const inp = input?.current;
    if (inp && lanes.length) {
      const nearest = (y: number) => lanes.reduce((best, L, k) => (Math.abs(L.y - y) < Math.abs(lanes[best].y - y) ? k : best), 0);
      if (inp.inside && inp.x < lineX - 20) {
        injectAcc += Math.min(40, inp.moved * 0.12) * dt;
        inp.moved *= Math.max(0, 1 - dt * 6);
        while (injectAcc >= 1) {
          injectAcc -= 1;
          const k = clamp(nearest(inp.y) + Math.round((r() - 0.5) * 2), 0, lanes.length - 1);
          lanes[k].recs.push({ x: inp.x + (r() - 0.5) * 14, v: lanes[k].v * 1.1, burst: true, state: "in" });
        }
      }
      for (const sp of inp.spikes.splice(0)) {
        rings.push({ x: sp.x, y: sp.y, born: t });
        const k0 = nearest(sp.y);
        for (let k = Math.max(0, k0 - 3); k <= Math.min(lanes.length - 1, k0 + 3); k++) for (let j = 0; j < 6; j++) lanes[k].recs.push({ x: Math.min(lineX - 30, sp.x) - j * 11 - r() * 6, v: lanes[k].v * 1.15, burst: true, state: "in" });
      }
    }
    const phase = t % 10;
    const burst = phase > 5 && phase < 7;
    const mult = (burst ? 3.2 : 1) * (0.85 + 0.2 * Math.sin(t * 0.45));
    let maxQueue = 0;
    for (const L of lanes) {
      ctx.strokeStyle = rgba(c.borderStrong, c.dark ? 0.45 : 0.55);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, L.y);
      ctx.lineTo(w, L.y);
      ctx.stroke();
      L.acc += L.rate * mult * dt;
      while (L.acc >= 1) {
        L.acc -= 1;
        L.recs.push({ x: -12 - r() * 30, v: L.v * (0.9 + r() * 0.2), burst, state: "in" });
      }
      // The consumer takes one record every 1/cap seconds per lane.
      if (L.queue.length && t >= L.nextFree) {
        const head = L.queue.shift()!;
        head.state = "out";
        L.nextFree = t + 1 / L.cap;
      }
      for (const rec of L.recs) {
        if (rec.state === "in") {
          rec.x += rec.v * dt;
          const tail = lineX - 9 - L.queue.length * 10;
          if (rec.x >= tail) {
            if (L.queue.length === 0 && t >= L.nextFree) {
              rec.state = "out";
              L.nextFree = t + 1 / L.cap;
            } else {
              rec.state = "queued";
              L.queue.push(rec);
            }
          }
        } else if (rec.state === "out") rec.x += rec.v * 1.25 * dt;
      }
      L.queue.forEach((q, i) => (q.x = lerp(q.x, lineX - 9 - i * 10, Math.min(1, dt * 10))));
      L.recs = L.recs.filter((x) => x.x < w + 20);
      maxQueue = Math.max(maxQueue, L.queue.length);
      const qn = L.queue.length;
      for (const rec of L.recs) {
        const col =
          rec.state === "queued" ? (qn > 6 ? c.bad : qn > 3 ? c.warn : c.edgeFlow) : rec.state === "out" ? rgba(c.fg, c.dark ? 0.45 : 0.38) : rec.burst ? rgba(c.accent, 0.9) : rgba(c.edgeFlow, c.dark ? 0.7 : 0.6);
        ctx.fillStyle = col;
        roundRect(ctx, rec.x - 4, L.y - 1.75, 8, 3.5, 1.75);
        ctx.fill();
      }
    }
    // Spike ripples and the cursor's producer ring.
    for (let k = rings.length - 1; k >= 0; k--) {
      const age = t - rings[k].born;
      if (age > 0.9) {
        rings.splice(k, 1);
        continue;
      }
      ctx.strokeStyle = rgba(c.accent, 0.8 * (1 - age / 0.9));
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(rings[k].x, rings[k].y, 8 + age * 90, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (inp?.inside && inp.x < lineX - 20) {
      ctx.strokeStyle = rgba(c.accent, 0.85);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(inp.x, inp.y, 9 + Math.sin(t * 6) * 1.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = c.accent;
      ctx.beginPath();
      ctx.arc(inp.x, inp.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    // The consumer line.
    ctx.setLineDash([3, 5]);
    ctx.strokeStyle = rgba(c.fg, 0.3);
    ctx.beginPath();
    ctx.moveTo(lineX, 6);
    ctx.lineTo(lineX, h - 6);
    ctx.stroke();
    ctx.setLineDash([]);
    text(ctx, "CONSUMER", lineX + 8, 12, { size: 9.5, color: rgba(c.fg, 0.45), spacing: 1 });
    if (maxQueue > 3) text(ctx, "← BACKPRESSURE", lineX - 10, h - 12, { size: 9.5, color: maxQueue > 6 ? c.bad : c.warn, align: "right", spacing: 1 });
  };
}

// ------------------------------------------------------------------ 1 · produce
export function makeProduce(): Draw {
  const r = rng(3);
  const sources = [
    { label: "Mobile app", sub: "bursts on releases", y: 92, color: "#2f7fc1" },
    { label: "IoT sensors", sub: "report every 10 s", y: 200, color: "#23917f" },
    { label: "Orders DB (CDC)", sub: "one row per change", y: 308, color: "#b7862a" },
  ];
  interface P {
    s: number;
    k: number;
    v: number;
  }
  let ps: P[] = [];
  const arrivals: number[] = [];
  let appAcc = 0;
  let nextWave = 0.4;
  let txAcc = 0;
  const ex = 432;
  const ey = 200;
  return (ctx, { t, dt, c }) => {
    // Mobile: a base rate with a release burst every 6 s.
    const appBurst = t % 6 > 4.2 && t % 6 < 5;
    appAcc += (appBurst ? 42 : 6) * dt;
    while (appAcc >= 1) {
      appAcc -= 1;
      ps.push({ s: 0, k: 0, v: 0.5 + r() * 0.15 });
    }
    // IoT: synchronised waves.
    if (t >= nextWave) {
      for (let i = 0; i < 9; i++) ps.push({ s: 1, k: -i * 0.012, v: 0.55 });
      nextWave = t + 1.6;
    }
    // CDC: transactions arrive as small clusters.
    txAcc += 2.2 * dt;
    if (txAcc >= 1 && r() < 0.6) {
      txAcc = 0;
      const n = 2 + Math.floor(r() * 4);
      for (let i = 0; i < n; i++) ps.push({ s: 2, k: -i * 0.02, v: 0.48 });
    }
    for (const p of ps) p.k += p.v * dt;
    for (const p of ps) if (p.k >= 1) arrivals.push(t);
    ps = ps.filter((p) => p.k < 1);
    while (arrivals.length && arrivals[0] < t - 6) arrivals.shift();

    for (const s of sources) {
      ctx.strokeStyle = c.edge;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(172, s.y);
      ctx.bezierCurveTo(296, s.y, 326, ey, ex, ey);
      ctx.stroke();
    }
    for (const s of sources) {
      roundRect(ctx, 18, s.y - 27, 154, 54, 8);
      ctx.fillStyle = c.surface;
      ctx.fill();
      ctx.strokeStyle = c.borderStrong;
      ctx.lineWidth = 1;
      ctx.stroke();
      roundRect(ctx, 30, s.y - 9, 18, 18, 4);
      ctx.fillStyle = s.color;
      ctx.fill();
      text(ctx, s.label, 56, s.y - 7, { size: 12, color: c.fg, font: "sans", weight: 600 });
      text(ctx, s.sub, 56, s.y + 9, { size: 9.5, color: c.subtle });
    }
    for (const p of ps) {
      if (p.k < 0) continue;
      const s = sources[p.s];
      const x = bezier(172, 296, 326, ex, p.k);
      const y = bezier(s.y, s.y, ey, ey, p.k);
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(x, y, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
    // Ingest endpoint.
    roundRect(ctx, ex, 150, 12, 100, 4);
    ctx.fillStyle = c.fg;
    ctx.fill();
    text(ctx, "INGEST", ex + 6, 138, { size: 9.5, color: c.subtle, align: "center", spacing: 1 });
    // Arrivals per second, last 6 s, in 0.25 s buckets.
    const bx = 462;
    const bw = 86;
    const by = 300;
    const bh = 70;
    const buckets = new Array(24).fill(0);
    for (const a of arrivals) buckets[clamp(Math.floor((t - a) / 0.25), 0, 23)]++;
    const max = Math.max(8, ...buckets);
    text(ctx, "ARRIVALS / S", bx, by - bh - 14, { size: 9, color: c.subtle, spacing: 1 });
    buckets.forEach((n, i) => {
      const hh = (n / max) * bh;
      ctx.fillStyle = i === 0 ? c.accent : rgba(c.fg, 0.35);
      ctx.fillRect(bx + bw - (i + 1) * (bw / 24), by - hh, bw / 24 - 1, hh);
    });
    text(ctx, String(buckets[0] * 4), bx, by + 14, { size: 15, color: c.fg, weight: 500 });
  };
}

// ------------------------------------------------------------------ 2 · log (Kafka partitions, consumer lag, hot key)
export function makeLog(): Draw {
  const weights = [1, 2.4, 0.85, 1.05];
  const sumW = weights.reduce((a, b) => a + b, 0);
  const lanes = weights.map((wgt, i) => ({ wgt, produced: 40 + i * 7, consumed: 40 + i * 7, base: [18204, 21977, 16630, 19410][i] }));
  const head = 446;
  const x0 = 64;
  const stride = 14;
  // Each partition's consumer: comfortable on average (the hot one averages ~87%), so lag builds at peaks and drains.
  const mu = 21;
  /** Consumers fetch in batches, so they always trail the head by a few records. */
  const fetchDelay = 0.3;
  return (ctx, { t, dt, c }) => {
    const spike = t % 9 > 5 && t % 9 < 6.6 ? 36 : 0;
    const total = 34 * (1 + 0.4 * Math.sin(t * 0.8)) + spike;
    text(ctx, "TOPIC payments · 4 PARTITIONS", x0, 56, { size: 9.5, color: c.subtle, spacing: 1 });
    text(ctx, "CONSUMER GROUP fraud_scoring", 540, 56, { size: 9.5, color: c.subtle, align: "right", spacing: 1 });
    let lagSum = 0;
    lanes.forEach((L, i) => {
      const rate = (total * L.wgt) / sumW;
      L.produced += rate * dt;
      L.consumed = Math.min(L.produced - rate * fetchDelay, L.consumed + mu * dt);
      const lag = L.produced - L.consumed;
      lagSum += lag;
      const y = 110 + i * 64;
      text(ctx, `p${i}`, 30, y, { size: 11, color: c.muted, weight: 500 });
      ctx.strokeStyle = c.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, y + 16);
      ctx.lineTo(head + 10, y + 16);
      ctx.stroke();
      const newest = Math.floor(L.produced);
      for (let m = newest; m > newest - 30; m--) {
        const x = head - (L.produced - m) * stride;
        if (x < x0) break;
        const fresh = clamp(L.produced - m, 0, 1);
        const unconsumed = m >= L.consumed;
        ctx.globalAlpha = fresh;
        roundRect(ctx, x, y - 12, stride - 3, 24, 3);
        if (unconsumed) {
          ctx.fillStyle = lag > 16 ? c.bad : lag > 8 ? c.warn : c.accent;
          ctx.fill();
        } else {
          ctx.fillStyle = c.surface2;
          ctx.fill();
          ctx.strokeStyle = c.borderStrong;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
      // Consumer position.
      const cx = Math.max(x0 - 8, head - lag * stride - 1.5);
      ctx.fillStyle = c.fg;
      ctx.fillRect(cx, y - 19, 2, 38);
      ctx.beginPath();
      ctx.moveTo(cx - 4, y - 23);
      ctx.lineTo(cx + 6, y - 23);
      ctx.lineTo(cx + 1, y - 17);
      ctx.fill();
      text(ctx, `offset ${(L.base + newest).toLocaleString("en-US")}`, 540, y - 6, { size: 9.5, color: c.subtle, align: "right" });
      text(ctx, `lag ${Math.round(lag)}`, 540, y + 8, { size: 10.5, color: lag > 16 ? c.bad : lag > 8 ? c.warn : c.muted, align: "right", weight: 500 });
      if (i === 1 && lag > 8) text(ctx, "hot key", x0, y - 24, { size: 9.5, color: c.warn });
    });
    const lagSeconds = lagSum / (mu * lanes.length);
    text(ctx, "CONSUMER LAG", x0, 372, { size: 9.5, color: c.subtle, spacing: 1 });
    text(ctx, `${lagSeconds.toFixed(1)} s`, x0 + 96, 372, { size: 14, color: lagSeconds > 0.6 ? c.warn : c.fg, weight: 500 });
    text(ctx, "■ waiting   □ read", 540, 372, { size: 9.5, color: c.subtle, align: "right" });
  };
}

// ------------------------------------------------------------------ 3 · process (event-time windows, watermark, late data)
export function makeProcess(): Draw {
  const r = rng(5);
  const nowX = 412;
  const px = 46;
  const win = 2;
  const lateness = 1.4;
  const axisY = 232;
  const outY = 116;
  const lateY = 336;
  interface Ev {
    et: number;
    arrive: number;
    late: boolean;
    merged?: number;
  }
  interface Agg {
    w: number;
    n: number;
    born: number;
  }
  let evs: Ev[] = [];
  let aggs: Agg[] = [];
  const closed = new Set<number>();
  let acc = 0;
  return (ctx, { t, dt, c }) => {
    acc += 8 * dt;
    while (acc >= 1) {
      acc -= 1;
      const isLate = r() < 0.09;
      const delay = isLate ? 2.0 + r() * 1.6 : 0.1 + r() * 0.8;
      evs.push({ et: t - delay, arrive: t, late: false });
    }
    // Close windows that the watermark (now − allowed lateness) has passed.
    const wm = t - lateness;
    for (let k = Math.floor((t - 12) / win); k <= Math.floor(t / win); k++) {
      if (!closed.has(k) && (k + 1) * win <= wm) {
        closed.add(k);
        const members = evs.filter((e) => Math.floor(e.et / win) === k && !e.late && t - e.arrive > 0.45);
        members.forEach((e) => (e.merged = t));
        if (members.length) aggs.push({ w: k, n: members.length, born: t });
      }
    }
    const xOf = (et: number) => nowX - (t - et) * px;
    // Labels and guides.
    text(ctx, "AGGREGATES → risk_db", 24, outY - 34, { size: 9.5, color: c.subtle, spacing: 1 });
    ctx.strokeStyle = c.border;
    ctx.beginPath();
    ctx.moveTo(20, outY);
    ctx.lineTo(540, outY);
    ctx.stroke();
    // Windows.
    for (let k = Math.floor((t - 12) / win); k <= Math.floor(t / win) + 1; k++) {
      const xs = xOf(k * win);
      const xe = xOf((k + 1) * win);
      if (xe < 10 || xs > 545) continue;
      const isClosed = closed.has(k);
      roundRect(ctx, xs + 2, axisY - 34, xe - xs - 4, 68, 6);
      ctx.fillStyle = isClosed ? "transparent" : rgba(c.fg, 0.04);
      ctx.fill();
      ctx.setLineDash(isClosed ? [3, 4] : []);
      ctx.strokeStyle = isClosed ? c.border : c.borderStrong;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // Event-time axis.
    ctx.strokeStyle = c.borderStrong;
    ctx.beginPath();
    ctx.moveTo(20, axisY + 46);
    ctx.lineTo(540, axisY + 46);
    ctx.stroke();
    for (let s = Math.ceil(t - 10); s <= t + 3; s++) {
      const x = xOf(s);
      if (x < 20 || x > 540) continue;
      ctx.fillStyle = c.borderStrong;
      ctx.fillRect(x, axisY + 43, 1, 6);
    }
    text(ctx, "EVENT TIME", 24, axisY + 62, { size: 9.5, color: c.subtle, spacing: 1 });
    text(ctx, "2 s TUMBLING WINDOWS", 540, axisY + 62, { size: 9.5, color: c.subtle, align: "right", spacing: 1 });
    // Now and watermark.
    ctx.strokeStyle = rgba(c.fg, 0.55);
    ctx.beginPath();
    ctx.moveTo(nowX, 60);
    ctx.lineTo(nowX, axisY + 46);
    ctx.stroke();
    text(ctx, "NOW", nowX + 5, 66, { size: 9.5, color: c.muted, spacing: 1 });
    const wmX = xOf(wm);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = c.accent;
    ctx.beginPath();
    ctx.moveTo(wmX, 60);
    ctx.lineTo(wmX, axisY + 46);
    ctx.stroke();
    ctx.setLineDash([]);
    text(ctx, "WATERMARK", wmX - 5, 66, { size: 9.5, color: c.accent, align: "right", spacing: 1 });
    // Late lane.
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = c.warn;
    ctx.beginPath();
    ctx.moveTo(20, lateY);
    ctx.lineTo(540, lateY);
    ctx.stroke();
    ctx.setLineDash([]);
    text(ctx, "LATE DATA → side output", 24, lateY + 16, { size: 9.5, color: c.warn, spacing: 0.5 });
    // Events.
    for (const e of evs) {
      const fall = ease((t - e.arrive) / 0.45);
      const winClosedOnArrival = closed.has(Math.floor(e.et / win));
      if (fall >= 1 && winClosedOnArrival && e.merged === undefined) e.late = true;
      let x = xOf(e.et);
      let y = lerp(48, axisY, fall);
      let alpha = 1;
      if (e.late) {
        y = lerp(axisY, lateY, ease((t - e.arrive - 0.45) / 0.5));
      } else if (e.merged !== undefined) {
        const k = ease((t - e.merged) / 0.5);
        const cx = xOf((Math.floor(e.et / win) + 0.5) * win);
        x = lerp(x, cx, k);
        alpha = 1 - k;
      }
      ctx.globalAlpha = alpha;
      ctx.fillStyle = e.late ? c.warn : c.fg;
      ctx.beginPath();
      ctx.arc(x, y + (e.late ? 0 : (Math.floor(e.et * 7) % 5) * 9 - 18) * fall, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    // Aggregates rise to the output lane and travel with their window.
    for (const a of aggs) {
      const k = ease((t - a.born - 0.4) / 0.6);
      if (t - a.born < 0.4) continue;
      const x = xOf((a.w + 0.5) * win);
      const y = lerp(axisY, outY, k);
      roundRect(ctx, x - 18, y - 11, 36, 22, 5);
      ctx.fillStyle = c.accent;
      ctx.fill();
      text(ctx, `n=${a.n}`, x, y, { size: 10, color: c.accentFg, align: "center", weight: 500 });
    }
    evs = evs.filter((e) => xOf(e.et) > -10);
    aggs = aggs.filter((a) => xOf((a.w + 0.5) * win) > -30);
    for (const k of closed) if (xOf((k + 1) * win) < -50) closed.delete(k);
  };
}

// ------------------------------------------------------------------ 4 · store (small files, compaction)
export function makeStore(): Draw {
  interface Folder {
    hour: number;
    small: number;
    compacting: number | null;
    compacted: boolean;
  }
  const folders: Folder[] = [
    { hour: 17, small: 0, compacting: null, compacted: true },
    { hour: 18, small: 0, compacting: null, compacted: true },
    { hour: 19, small: 0, compacting: null, compacted: false },
  ];
  let active = 2;
  let nextCommit = 0.3;
  let flying: { born: number; folder: number; slot: number } | null = null;
  let snapshots = 1287;
  let files = 9;
  return (ctx, { t, c }) => {
    const F = folders[active];
    if (!flying && F.compacting === null && t >= nextCommit) {
      flying = { born: t, folder: active, slot: F.small };
    }
    if (flying && t - flying.born >= 0.5) {
      folders[flying.folder].small++;
      snapshots++;
      files++;
      flying = null;
      nextCommit = t + 0.35;
      if (folders[active].small >= 8) folders[active].compacting = t + 0.5;
    }
    if (F.compacting !== null && t >= F.compacting + 1.2) {
      F.compacting = null;
      F.compacted = true;
      files -= F.small - 1;
      snapshots++;
      F.small = 0;
      // Next hour: the oldest folder is reused.
      active = (active + 1) % 3;
      const N = folders[active];
      N.hour = (Math.max(...folders.map((f) => f.hour)) + 1) % 24;
      N.small = 0;
      N.compacted = false;
      nextCommit = t + 0.6;
    }
    text(ctx, "ICEBERG TABLE payments_hourly", 24, 52, { size: 9.5, color: c.subtle, spacing: 1 });
    text(ctx, `snapshot ${snapshots.toLocaleString("en-US")}`, 540, 52, { size: 9.5, color: c.subtle, align: "right" });
    const fx = (i: number) => 40 + i * 168;
    // Oldest hour on the left, the folder being written on the right.
    const order = [(active + 1) % 3, (active + 2) % 3, active];
    folders.forEach((f, i) => {
      const x = fx(order.indexOf(i));
      const isActive = i === active;
      roundRect(ctx, x, 92, 148, 238, 10);
      ctx.fillStyle = isActive ? rgba(c.fg, 0.035) : "transparent";
      ctx.fill();
      ctx.strokeStyle = isActive ? c.borderStrong : c.border;
      ctx.lineWidth = 1;
      ctx.stroke();
      text(ctx, `hour=${String(f.hour).padStart(2, "0")}/`, x + 12, 110, { size: 10, color: isActive ? c.fg : c.muted, weight: 500 });
      if (f.compacted && f.small === 0 && f.compacting === null) {
        roundRect(ctx, x + 10, 266, 128, 50, 6);
        ctx.fillStyle = rgba(c.ok, 0.16);
        ctx.fill();
        ctx.strokeStyle = c.ok;
        ctx.stroke();
        text(ctx, "part-0.parquet", x + 20, 284, { size: 9.5, color: c.fg });
        text(ctx, "128 MB compacted", x + 20, 300, { size: 9.5, color: c.ok });
        return;
      }
      const k = f.compacting !== null ? ease((t - f.compacting) / 1.0) : 0;
      for (let s = 0; s < f.small; s++) {
        const sy = 304 - s * 21;
        const y = lerp(sy, 283, k);
        ctx.globalAlpha = 1 - k * 0.6;
        roundRect(ctx, x + 14, y, 120, 15, 3);
        ctx.fillStyle = c.surface;
        ctx.fill();
        ctx.strokeStyle = f.compacting !== null ? c.accent : c.borderStrong;
        ctx.stroke();
        text(ctx, `part-${String(s + 1).padStart(2, "0")} · 2 MB`, x + 22, y + 7.5, { size: 9, color: c.muted });
        ctx.globalAlpha = 1;
      }
      if (f.compacting !== null && t >= f.compacting) text(ctx, "COMPACTING…", x + 74, 128, { size: 9.5, color: c.accent, align: "center", spacing: 1 });
      else if (isActive) text(ctx, `${f.small} small file${f.small === 1 ? "" : "s"}`, x + 74, 128, { size: 9.5, color: f.small >= 6 ? c.warn : c.subtle, align: "center" });
    });
    if (flying) {
      const k = ease((t - flying.born) / 0.5);
      const tx = fx(order.indexOf(flying.folder)) + 14;
      const ty = 304 - flying.slot * 21;
      const x = lerp(270, tx, k);
      const y = lerp(66, ty, k);
      roundRect(ctx, x, y, 120, 15, 3);
      ctx.fillStyle = c.accent;
      ctx.fill();
      text(ctx, "commit", x + 8, y + 7.5, { size: 9, color: c.accentFg });
    }
    const amp = 1 + folders[active].small * 0.4;
    text(ctx, "FILES", 24, 366, { size: 9.5, color: c.subtle, spacing: 1 });
    text(ctx, String(files), 70, 366, { size: 13, color: c.fg, weight: 500 });
    text(ctx, "READ COST", 300, 366, { size: 9.5, color: c.subtle, spacing: 1 });
    text(ctx, `×${amp.toFixed(1)}`, 372, 366, { size: 13, color: amp > 3 ? c.warn : c.fg, weight: 500 });
  };
}

// ------------------------------------------------------------------ 5 · orchestrate (DAG run against a deadline)
export function makeOrchestrate(): Draw {
  const r = rng(9);
  const tasks = [
    { id: "raw.payments", x: 16, y: 64, deps: [] as number[], base: 14 },
    { id: "raw.customers", x: 16, y: 118, deps: [], base: 9 },
    { id: "stg_payments", x: 122, y: 64, deps: [0], base: 22 },
    { id: "stg_customers", x: 122, y: 118, deps: [1], base: 12 },
    { id: "int_features", x: 228, y: 91, deps: [2, 3], base: 46 },
    { id: "fct_fraud", x: 334, y: 91, deps: [4], base: 38 },
    { id: "exec_dashboard", x: 440, y: 91, deps: [5], base: 11 },
  ];
  const W = 96;
  const H = 26;
  const start = 120; // minutes after midnight for 02:00 is 120
  const deadline = 300; // 05:00
  const x0 = 116;
  const x1 = 540;
  const tx = (m: number) => x0 + ((m - start) / (360 - start)) * (x1 - x0);
  let plan: Array<{ s: number; e: number }> = [];
  let runStart = 0;
  let slow = 1;
  const replan = (t: number) => {
    runStart = t;
    slow = r() < 0.4 ? 1.45 + r() * 0.25 : 0.9 + r() * 0.2; // some nights the warehouse queues
    plan = [];
    tasks.forEach((task, i) => {
      const s = Math.max(start, ...task.deps.map((d) => plan[d].e));
      plan[i] = { s, e: s + task.base * slow * (0.9 + r() * 0.2) };
    });
  };
  replan(0);
  return (ctx, { t, c }) => {
    const end = Math.max(...plan.map((p) => p.e));
    const clock = start + (t - runStart) * 42; // 42 minutes per second
    if (clock > end + 100) replan(t);
    const now = Math.min(clock, end);
    // DAG edges.
    tasks.forEach((task) =>
      task.deps.forEach((d) => {
        const a = tasks[d];
        const done = now >= plan[d].e;
        ctx.strokeStyle = done ? c.fg : c.borderStrong;
        ctx.lineWidth = done ? 1.4 : 1;
        ctx.beginPath();
        ctx.moveTo(a.x + W, a.y + H / 2);
        ctx.bezierCurveTo(a.x + W + 12, a.y + H / 2, task.x - 12, task.y + H / 2, task.x, task.y + H / 2);
        ctx.stroke();
      }),
    );
    // DAG nodes.
    tasks.forEach((task, i) => {
      const p = plan[i];
      const state = now >= p.e ? "done" : now >= p.s ? "running" : "queued";
      roundRect(ctx, task.x, task.y, W, H, 6);
      ctx.fillStyle = state === "done" ? rgba(c.ok, 0.14) : c.surface;
      ctx.fill();
      ctx.lineWidth = state === "running" ? 1.8 : 1;
      ctx.strokeStyle = state === "done" ? c.ok : state === "running" ? rgba(c.accent, 0.6 + 0.4 * Math.sin(t * 8)) : c.borderStrong;
      ctx.stroke();
      text(ctx, task.id, task.x + 8, task.y + H / 2, { size: 9.5, color: state === "queued" ? c.subtle : c.fg, weight: 500 });
    });
    // Gantt.
    const gy = 182;
    text(ctx, "TONIGHT'S RUN", 22, gy - 12, { size: 9.5, color: c.subtle, spacing: 1 });
    for (let h = 2; h <= 6; h++) {
      const x = tx(h * 60);
      ctx.fillStyle = c.border;
      ctx.fillRect(x, gy, 1, 7 * 20 + 6);
      text(ctx, `0${h}:00`, x, gy + 7 * 20 + 18, { size: 9, color: c.subtle, align: "center" });
    }
    const late = end > deadline;
    tasks.forEach((task, i) => {
      const p = plan[i];
      const y = gy + 6 + i * 20;
      text(ctx, task.id, 22, y + 6, { size: 9, color: c.muted });
      if (now <= p.s) return;
      const xe = tx(Math.min(now, p.e));
      roundRect(ctx, tx(p.s), y, Math.max(2, xe - tx(p.s)), 12, 3);
      ctx.fillStyle = now >= p.e ? (p.e > deadline ? c.bad : rgba(c.fg, 0.7)) : c.accent;
      ctx.fill();
    });
    const dx = tx(deadline);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = c.bad;
    ctx.beginPath();
    ctx.moveTo(dx, gy - 4);
    ctx.lineTo(dx, gy + 7 * 20 + 6);
    ctx.stroke();
    ctx.setLineDash([]);
    text(ctx, "DEADLINE 05:00", dx + 5, gy - 12, { size: 9.5, color: c.bad, spacing: 0.5 });
    const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(Math.floor(m % 60)).padStart(2, "0")}`;
    text(ctx, hhmm(now), 540, 40, { size: 14, color: c.fg, align: "right", weight: 500 });
    if (clock >= end) text(ctx, late ? `MISSED · ready ${hhmm(end)}` : `READY ${hhmm(end)} ✓`, 410, 40, { size: 9.5, color: late ? c.bad : c.ok, align: "right", spacing: 0.5 });
    else text(ctx, slow > 1.3 ? "warehouse queueing…" : "running", 410, 40, { size: 9.5, color: slow > 1.3 ? c.warn : c.subtle, align: "right" });
  };
}

// ------------------------------------------------------------------ backpressure toy
export interface ToyParams {
  traffic: number;
  capacity: number;
  /** Bumped to empty the buffer and the history. */
  reset: number;
}

export interface ToyStats {
  lambda: number;
  mu: number;
  backlog: number;
  lag: number;
  lost: number;
  full: boolean;
}

/**
 * One producer, one buffer, one consumer, as a fluid model: backlog' = λ − μ while there is room; once the buffer is
 * full everything above μ is dropped. Lag = backlog ÷ μ. One real second is one simulated minute.
 */
export const TOY = { baseRate: 10_000, capacity: 15_000, buffer: 30_000_000, minutesPerSecond: 1 };

export function makeBackpressure(params: () => ToyParams, report: (s: ToyStats) => void): Draw {
  const r = rng(21);
  let backlog = 0;
  let lost = 0;
  const hist: number[] = [];
  let histAcc = 0;
  interface P {
    x: number;
    y: number;
    vy: number;
    stage: "in" | "out" | "drop";
  }
  let ps: P[] = [];
  let inAcc = 0;
  let outAcc = 0;
  const tank = { x: 262, y: 54, w: 116, h: 132 };
  let resetSeen = 0;
  return (ctx, { dt, c }) => {
    const p = params();
    if (p.reset !== resetSeen) {
      resetSeen = p.reset;
      backlog = 0;
      lost = 0;
      hist.length = 0;
      ps = [];
    }
    const lambda = TOY.baseRate * p.traffic;
    const mu = TOY.capacity * p.capacity;
    const simDt = dt * 60 * TOY.minutesPerSecond;
    const net = (lambda - mu) * simDt;
    let dropping = false;
    backlog += net;
    if (backlog > TOY.buffer) {
      lost += backlog - TOY.buffer;
      backlog = TOY.buffer;
      dropping = lambda > mu;
    }
    if (backlog < 0) backlog = 0;
    const lag = backlog / mu;
    histAcc += dt;
    if (histAcc > 0.2) {
      histAcc = 0;
      hist.push(lag);
      if (hist.length > 110) hist.shift();
    }
    report({ lambda, mu, backlog, lag, lost, full: backlog >= TOY.buffer * 0.999 });
    // Particles: one dot per 400 records/s in, out at the rate the consumer actually takes.
    inAcc += (lambda / 400) * dt;
    while (inAcc >= 1) {
      inAcc -= 1;
      ps.push({ x: 104, y: 120 + (r() - 0.5) * 16, vy: 0, stage: "in" });
    }
    const outRate = backlog > 0 ? mu : Math.min(lambda, mu);
    outAcc += (outRate / 400) * dt;
    while (outAcc >= 1) {
      outAcc -= 1;
      ps.push({ x: tank.x + tank.w, y: 120 + (r() - 0.5) * 16, vy: 0, stage: "out" });
    }
    for (const q of ps) {
      if (q.stage === "in") {
        q.x += 150 * dt;
        if (q.x >= tank.x) {
          if (dropping && r() < (lambda - mu) / lambda) {
            q.stage = "drop";
            q.vy = 40;
          } else q.x = 9999;
        }
      } else if (q.stage === "out") q.x += 150 * dt;
      else {
        q.vy += 380 * dt;
        q.y += q.vy * dt;
        q.x += 20 * dt;
      }
    }
    ps = ps.filter((q) => (q.stage === "out" ? q.x < 534 : q.x < 600) && q.y < 250);
    // Producer and consumer.
    const box = (x: number, label: string, sub: string) => {
      roundRect(ctx, x, 90, 92, 60, 8);
      ctx.fillStyle = c.surface;
      ctx.fill();
      ctx.strokeStyle = c.borderStrong;
      ctx.lineWidth = 1;
      ctx.stroke();
      text(ctx, label, x + 46, 112, { size: 11.5, color: c.fg, align: "center", font: "sans", weight: 600 });
      text(ctx, sub, x + 46, 130, { size: 9.5, color: c.subtle, align: "center" });
    };
    box(12, "Producers", `${Math.round(lambda / 1000)}k rec/s`);
    box(536, "Consumer", `max ${Math.round(mu / 1000)}k/s`);
    ctx.strokeStyle = c.border;
    ctx.beginPath();
    ctx.moveTo(104, 120);
    ctx.lineTo(tank.x, 120);
    ctx.moveTo(tank.x + tank.w, 120);
    ctx.lineTo(536, 120);
    ctx.stroke();
    // Buffer tank.
    const fill = backlog / TOY.buffer;
    const load = lambda / mu;
    roundRect(ctx, tank.x, tank.y, tank.w, tank.h, 8);
    ctx.fillStyle = c.surface;
    ctx.fill();
    ctx.save();
    roundRect(ctx, tank.x, tank.y, tank.w, tank.h, 8);
    ctx.clip();
    const fh = fill * tank.h;
    ctx.fillStyle = rgba(fill > 0.85 ? c.bad : fill > 0.3 ? c.warn : c.accent, 0.75);
    ctx.fillRect(tank.x, tank.y + tank.h - fh, tank.w, fh);
    ctx.restore();
    roundRect(ctx, tank.x, tank.y, tank.w, tank.h, 8);
    ctx.strokeStyle = fill > 0.85 ? c.bad : c.borderStrong;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    text(ctx, "BUFFER", tank.x + tank.w / 2, tank.y - 12, { size: 9.5, color: c.subtle, align: "center", spacing: 1 });
    text(ctx, fill >= 0.999 ? "FULL" : `${Math.round(fill * 100)}%`, tank.x + tank.w / 2, tank.y + tank.h / 2, { size: 13, color: fill > 0.5 ? (c.dark ? c.fg : "#ffffff") : c.muted, align: "center", weight: 500 });
    for (const q of ps) {
      ctx.fillStyle = q.stage === "drop" ? c.bad : q.stage === "out" ? healthColor(c, 0) : load >= 1 ? c.accent : c.edgeFlow;
      ctx.beginPath();
      ctx.arc(q.x, q.y, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    if (dropping) text(ctx, "DROPPED", tank.x + 36, 222, { size: 9.5, color: c.bad, spacing: 1 });
    // Lag sparkline.
    const sx = 12;
    const sy = 226;
    const sw = 210;
    const sh = 40;
    const maxLag = Math.max(60, ...hist);
    text(ctx, "LAG, LAST 20 s", sx, sy - sh - 10, { size: 9, color: c.subtle, spacing: 1 });
    ctx.strokeStyle = c.border;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + sw, sy);
    ctx.stroke();
    ctx.strokeStyle = lag > 0 ? c.accent : c.edgeFlow;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    hist.forEach((v, i) => {
      const x = sx + (i / 109) * sw;
      const y = sy - (v / maxLag) * sh;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.lineWidth = 1;
  };
}
