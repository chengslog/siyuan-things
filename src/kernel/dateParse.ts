/**
 * Date parsing and formatting helpers for external AI agents (Goja-safe, local timezone).
 */

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function startOfLocalDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function endOfLocalDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

export function formatLocalDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatDateForAgent(ts?: number): string | undefined {
  if (ts === undefined || ts === null || !Number.isFinite(ts)) return undefined;
  const d = new Date(ts);
  const datePart = formatLocalDate(ts);
  if (d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0) {
    return datePart;
  }
  return `${datePart} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function localTimezoneOffset(now = Date.now()): string {
  const offsetMinutes = -new Date(now).getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

/**
 * Parses flexible date inputs from AI agents into millisecond timestamps:
 * - ms timestamp number
 * - 'today' | 'tomorrow' | 'yesterday' (case-insensitive)
 * - 'YYYY-MM-DD' (local 00:00:00.000)
 * - 'YYYY-MM-DD HH:mm' or 'YYYY-MM-DDTHH:mm' (local time)
 * - full ISO 8601 string with timezone (e.g. '2026-12-17T15:00:00+08:00')
 */
const MAX_VALID_TIMESTAMP = 8_640_000_000_000_000;

function assertValidTimestamp(ts: number, fieldName: string): number {
  if (!Number.isSafeInteger(ts) || Math.abs(ts) > MAX_VALID_TIMESTAMP) {
    throw new Error(`无效的 ${fieldName} 时间戳（超出允许范围）`);
  }
  return ts;
}

export function parseAgentDateInput(value: unknown, fieldName: string, now = Date.now()): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`无效的 ${fieldName} 时间戳`);
    return assertValidTimestamp(Math.trunc(value), fieldName);
  }
  if (typeof value !== 'string') {
    throw new Error(`无效的 ${fieldName} 格式，请使用 YYYY-MM-DD、YYYY-MM-DD HH:mm 或毫秒时间戳`);
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower === 'today' || trimmed === '今天') return startOfLocalDay(now);
  if (lower === 'tomorrow' || trimmed === '明天') {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  if (lower === 'yesterday' || trimmed === '昨天') {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  const dateOnly = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (dateOnly) {
    const y = Number(dateOnly[1]), m = Number(dateOnly[2]), day = Number(dateOnly[3]);
    const d = new Date(y, m - 1, day, 0, 0, 0, 0);
    if (d.getFullYear() !== y || d.getMonth() !== m - 1 || d.getDate() !== day) {
      throw new Error(`无效的 ${fieldName} 日期：${trimmed}`);
    }
    return d.getTime();
  }

  const dateTime = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (dateTime) {
    const y = Number(dateTime[1]), m = Number(dateTime[2]), day = Number(dateTime[3]);
    const h = Number(dateTime[4]), min = Number(dateTime[5]), sec = dateTime[6] ? Number(dateTime[6]) : 0;
    const d = new Date(y, m - 1, day, h, min, sec, 0);
    if (d.getFullYear() !== y || d.getMonth() !== m - 1 || d.getDate() !== day || d.getHours() !== h || d.getMinutes() !== min || d.getSeconds() !== sec) {
      throw new Error(`无效的 ${fieldName} 日期时间：${trimmed}`);
    }
    return assertValidTimestamp(d.getTime(), fieldName);
  }

  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    throw new Error(`无法解析 ${fieldName}：${trimmed}，请使用 YYYY-MM-DD 或 YYYY-MM-DD HH:mm`);
  }
  return assertValidTimestamp(parsed, fieldName);
}
