import { parseDuration } from "../units";

/** A periodic schedule: runs at offset + k * every (seconds since simulation start, which is midnight). */
export interface Schedule {
  every: number;
  offset: number;
  label: string;
}

/**
 * Parses a deliberately small, predictable subset of schedules:
 *   "@hourly", "@daily", "@weekly", "every 15m", "every 2h at 00:30", "daily 02:00",
 *   cron "M H * * *" (daily), "M * * * *" (hourly), "*\/N * * * *" (every N minutes), "M *\/N * * *" (every N hours).
 * Returns undefined for an empty schedule (= triggered by upstream completion).
 */
export function parseSchedule(input: string | undefined): Schedule | undefined {
  const s = (input ?? "").trim();
  if (!s) return undefined;
  if (s === "@hourly") return { every: 3600, offset: 0, label: s };
  if (s === "@daily" || s === "@midnight") return { every: 86400, offset: 0, label: s };
  if (s === "@weekly") return { every: 7 * 86400, offset: 0, label: s };
  let m = /^every\s+(\S+)(?:\s+at\s+(\d{1,2}):(\d{2}))?$/i.exec(s);
  if (m) {
    const every = parseDuration(m[1]);
    if (every < 60) throw new Error(`Schedule "${s}": interval must be at least 1 minute`);
    const offset = m[2] ? (Number(m[2]) * 3600 + Number(m[3]) * 60) % every : 0;
    return { every, offset, label: s };
  }
  m = /^daily\s+(\d{1,2}):(\d{2})$/i.exec(s);
  if (m) return { every: 86400, offset: Number(m[1]) * 3600 + Number(m[2]) * 60, label: s };
  const fields = s.split(/\s+/);
  if (fields.length === 5) {
    const [min, hour, dom, mon, dow] = fields;
    if (dom !== "*" || mon !== "*" || dow !== "*") throw new Error(`Cron "${s}": only minute and hour fields are supported (day fields must be *)`);
    const stepMin = /^\*\/(\d+)$/.exec(min);
    if (stepMin && hour === "*") return { every: Number(stepMin[1]) * 60, offset: 0, label: s };
    const minute = /^\d+$/.test(min) ? Number(min) : NaN;
    if (Number.isNaN(minute) || minute > 59) throw new Error(`Cron "${s}": unsupported minute field "${min}"`);
    if (hour === "*") return { every: 3600, offset: minute * 60, label: s };
    const stepHour = /^\*\/(\d+)$/.exec(hour);
    if (stepHour) return { every: Number(stepHour[1]) * 3600, offset: minute * 60, label: s };
    if (/^\d+$/.test(hour) && Number(hour) <= 23) return { every: 86400, offset: Number(hour) * 3600 + minute * 60, label: s };
    throw new Error(`Cron "${s}": unsupported hour field "${hour}"`);
  }
  throw new Error(`Unsupported schedule "${s}" (use cron "0 2 * * *", "@hourly", "@daily" or "every 15m")`);
}

/** First run time ≥ t. */
export function nextRun(schedule: Schedule, t: number): number {
  const k = Math.ceil((t - schedule.offset - 1e-9) / schedule.every);
  return schedule.offset + Math.max(0, k) * schedule.every;
}
