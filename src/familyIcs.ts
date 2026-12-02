import { familyCalendarSrc } from './calendarDetect.ts';

export type FamilyOccurrence = {
  uid: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
};

type Ymd = { y: number; m: number; d: number };
type Exdate = { ymd?: string; utc?: number };

export type FamilySeries = {
  uid: string;
  title: string;
  location?: string;
  allDay: boolean;
  /** Calendar date of DTSTART. Weekday math uses this date, not a UTC shift. */
  startYmd: Ymd;
  /** Exclusive end date for all-day events. */
  endYmd: Ymd;
  /** Wall-clock time for timed events, in `zone`. */
  hour: number;
  minute: number;
  second: number;
  zone: string;
  durationMs: number;
  interval: number;
  /** 0 = Sunday … 6 = Saturday. Null means “the weekday of DTSTART”. */
  byDay: number[] | null;
  /** 0 = Sunday … 6 = Saturday. RFC default is Monday. */
  wkst: number;
  untilUtc: number | null;
  count: number | null;
  exdates: Exdate[];
  recurring: boolean;
};

const DAY: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const MAX_OCCURRENCES = 4000;

export function familyIcsUrl(embedOrEmail?: string | null): string | null {
  const id = familyCalendarSrc(embedOrEmail);
  if (!id) return null;
  return `https://calendar.google.com/calendar/ical/${encodeURIComponent(id)}/public/basic.ics`;
}

export async function fetchFamilyCalendar(embedOrEmail: string): Promise<FamilySeries[]> {
  const url = familyIcsUrl(embedOrEmail);
  if (!url) throw new Error('The family calendar address is missing.');
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error('The family calendar could not load. Try again in a moment.');
  return parseFamilyCalendar(await response.text());
}

export function parseFamilyCalendar(ics: string): FamilySeries[] {
  const text = unfoldIcs(ics);
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error('The family calendar feed was not a calendar.');
  const series: FamilySeries[] = [];
  for (const block of text.split('BEGIN:VEVENT').slice(1)) {
    const body = block.split('END:VEVENT')[0] ?? '';
    const parsed = parseEvent(body);
    if (parsed) series.push(parsed);
  }
  return series;
}

/** Occurrences that overlap [range.start, range.end). */
export function occurrencesInRange(series: readonly FamilySeries[], range: { start: Date; end: Date }): FamilyOccurrence[] {
  const out: FamilyOccurrence[] = [];
  for (const item of series) {
    for (const occurrence of expand(item, range.start, range.end)) out.push(occurrence);
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title) || a.uid.localeCompare(b.uid));
}

function unfoldIcs(ics: string): string {
  return ics.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '');
}

function unescapeText(value: string): string {
  return value.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\').trim();
}

function parseEvent(body: string): FamilySeries | null {
  const props = new Map<string, { params: Record<string, string>; value: string }[]>();
  for (const line of body.split('\n')) {
    if (!line || line.startsWith('BEGIN:') || line.startsWith('END:')) continue;
    const split = line.indexOf(':');
    if (split <= 0) continue;
    const left = line.slice(0, split);
    const value = line.slice(split + 1);
    const [rawName, ...rawParams] = left.split(';');
    const name = rawName.toUpperCase();
    const params: Record<string, string> = {};
    for (const param of rawParams) {
      const eq = param.indexOf('=');
      if (eq > 0) params[param.slice(0, eq).toUpperCase()] = param.slice(eq + 1);
    }
    const list = props.get(name) ?? [];
    list.push({ params, value });
    props.set(name, list);
  }
  const startProp = props.get('DTSTART')?.[0];
  const summary = props.get('SUMMARY')?.[0]?.value;
  if (!startProp || summary === undefined) return null;
  const start = parseStamp(startProp.params, startProp.value);
  if (!start) return null;
  const endProp = props.get('DTEND')?.[0];
  const end = endProp ? parseStamp(endProp.params, endProp.value) : null;
  const allDay = start.allDay;
  const durationMs = end && end.utc > start.utc ? end.utc - start.utc : allDay ? 24 * 60 * 60 * 1000 : 60 * 60 * 1000;
  const endYmd = end?.allDay ? end.ymd : addDays(start.ymd, Math.max(1, Math.round(durationMs / (24 * 60 * 60 * 1000))));
  const rule = parseRrule(props.get('RRULE')?.[0]?.value);
  const title = unescapeText(summary) || 'Busy';
  return {
    uid: unescapeText(props.get('UID')?.[0]?.value ?? `${title}:${ymdKey(start.ymd)}`),
    title,
    location: optionalText(props.get('LOCATION')?.[0]?.value),
    allDay,
    startYmd: start.ymd,
    endYmd: allDay ? endYmd : start.ymd,
    hour: start.hour,
    minute: start.minute,
    second: start.second,
    zone: start.zone,
    durationMs,
    interval: rule?.interval ?? 1,
    byDay: rule?.byDay ?? null,
    wkst: rule?.wkst ?? 1,
    untilUtc: rule?.untilUtc ?? null,
    count: rule?.count ?? null,
    exdates: (props.get('EXDATE') ?? []).flatMap(prop => parseExdates(prop.params, prop.value)),
    recurring: !!rule,
  };
}

function optionalText(value?: string): string | undefined {
  if (!value) return undefined;
  const text = unescapeText(value);
  return text || undefined;
}

type Stamp = { allDay: boolean; ymd: Ymd; hour: number; minute: number; second: number; zone: string; utc: number };

function parseStamp(params: Record<string, string>, value: string): Stamp | null {
  const raw = value.trim();
  if (/^\d{8}$/.test(raw)) {
    const ymd = parseYmd(raw);
    if (!ymd) return null;
    return { allDay: true, ymd, hour: 0, minute: 0, second: 0, zone: 'UTC', utc: Date.UTC(ymd.y, ymd.m - 1, ymd.d) };
  }
  const match = raw.match(/^(\d{8})T(\d{6})(Z)?$/);
  if (!match) return null;
  const ymd = parseYmd(match[1]);
  if (!ymd) return null;
  const hour = Number(match[2].slice(0, 2));
  const minute = Number(match[2].slice(2, 4));
  const second = Number(match[2].slice(4, 6));
  if (hour > 23 || minute > 59 || second > 59) return null;
  const zone = match[3] ? 'UTC' : (params.TZID || 'UTC');
  const utc = zone === 'UTC'
    ? Date.UTC(ymd.y, ymd.m - 1, ymd.d, hour, minute, second)
    : zonedWallTimeToUtc(ymd.y, ymd.m - 1, ymd.d, hour, minute, second, zone).getTime();
  if (!Number.isFinite(utc)) return null;
  return { allDay: false, ymd, hour, minute, second, zone, utc };
}

function parseYmd(value: string): Ymd | null {
  const y = Number(value.slice(0, 4));
  const m = Number(value.slice(4, 6));
  const d = Number(value.slice(6, 8));
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

function parseRrule(value?: string): { interval: number; byDay: number[] | null; wkst: number; untilUtc: number | null; count: number | null } | null {
  if (!value) return null;
  const parts = Object.fromEntries(value.split(';').map(part => {
    const eq = part.indexOf('=');
    return eq > 0 ? [part.slice(0, eq).toUpperCase(), part.slice(eq + 1)] : [part.toUpperCase(), ''];
  }));
  if (parts.FREQ !== 'WEEKLY') return null;
  const interval = Math.max(1, Number(parts.INTERVAL) || 1);
  const byDay = parts.BYDAY
    ? parts.BYDAY.split(',').map(day => DAY[day.replace(/^[+-]?\d+/, '').toUpperCase()]).filter(day => day !== undefined)
    : null;
  const wkst = DAY[(parts.WKST || 'MO').toUpperCase()] ?? 1;
  let untilUtc: number | null = null;
  if (parts.UNTIL) {
    const until = parseStamp({}, parts.UNTIL.endsWith('Z') || parts.UNTIL.length === 8 ? parts.UNTIL : `${parts.UNTIL}Z`);
    untilUtc = until ? until.utc : null;
  }
  const count = parts.COUNT ? Math.max(0, Number(parts.COUNT) || 0) : null;
  return { interval, byDay: byDay && byDay.length ? byDay : null, wkst, untilUtc, count };
}

function parseExdates(params: Record<string, string>, value: string): Exdate[] {
  return value.split(',').flatMap(piece => {
    const stamp = parseStamp(params, piece.trim());
    if (!stamp) return [];
    return [{ ymd: ymdKey(stamp.ymd), utc: stamp.allDay ? undefined : stamp.utc }];
  });
}

function expand(series: FamilySeries, rangeStart: Date, rangeEnd: Date): FamilyOccurrence[] {
  const rangeStartMs = rangeStart.getTime();
  const rangeEndMs = rangeEnd.getTime();
  if (!series.recurring) {
    const occurrence = occurrenceAt(series, series.startYmd);
    return overlaps(occurrence, rangeStartMs, rangeEndMs) && !isExcluded(series, occurrence) ? [toOccurrence(series, occurrence)] : [];
  }
  const weekdays = [...(series.byDay ?? [weekday(series.startYmd)])].sort((a, b) => a - b);
  let weekStart = startOfWeek(series.startYmd, series.wkst);
  let produced = 0;
  const found: FamilyOccurrence[] = [];
  for (let week = 0; week < MAX_OCCURRENCES; week += 1) {
    if (week % series.interval === 0) {
      for (const day of weekdays) {
        const ymd = addDays(weekStart, (day - series.wkst + 7) % 7);
        if (compareYmd(ymd, series.startYmd) < 0) continue;
        const occurrence = occurrenceAt(series, ymd);
        if (series.untilUtc !== null && occurrence.startMs > series.untilUtc) return found;
        if (series.count !== null && produced >= series.count) return found;
        produced += 1;
        if (occurrence.startMs >= rangeEndMs && occurrence.startMs - series.durationMs >= rangeEndMs) return found;
        if (!isExcluded(series, occurrence) && overlaps(occurrence, rangeStartMs, rangeEndMs)) found.push(toOccurrence(series, occurrence));
      }
    }
    const next = addDays(weekStart, 7);
    if (compareYmd(next, weekStart) <= 0) return found;
    weekStart = next;
    if (localMidnightMs(weekStart) > rangeEndMs + series.durationMs && produced > 0) {
      const past = localMidnightMs(weekStart) > rangeEndMs + Math.max(series.durationMs, 24 * 60 * 60 * 1000);
      if (past && (series.untilUtc === null || localMidnightMs(weekStart) > series.untilUtc)) return found;
    }
  }
  return found;
}

type Built = { ymd: Ymd; startMs: number; endMs: number; isoStart: string; isoEnd: string };

function occurrenceAt(series: FamilySeries, ymd: Ymd): Built {
  if (series.allDay) {
    const end = addDays(ymd, Math.max(1, Math.round(series.durationMs / (24 * 60 * 60 * 1000))));
    const isoStart = localMidnightIso(ymd);
    const isoEnd = localMidnightIso(end);
    return { ymd, startMs: new Date(isoStart).getTime(), endMs: new Date(isoEnd).getTime(), isoStart, isoEnd };
  }
  const start = zonedWallTimeToUtc(ymd.y, ymd.m - 1, ymd.d, series.hour, series.minute, series.second, series.zone);
  const end = new Date(start.getTime() + series.durationMs);
  return { ymd, startMs: start.getTime(), endMs: end.getTime(), isoStart: start.toISOString(), isoEnd: end.toISOString() };
}

function toOccurrence(series: FamilySeries, built: Built): FamilyOccurrence {
  return {
    uid: series.uid,
    title: series.title,
    start: built.isoStart,
    end: built.isoEnd,
    allDay: series.allDay,
    ...(series.location ? { location: series.location } : {}),
  };
}

function overlaps(occurrence: Built, rangeStartMs: number, rangeEndMs: number): boolean {
  return occurrence.startMs < rangeEndMs && occurrence.endMs > rangeStartMs;
}

function isExcluded(series: FamilySeries, occurrence: Built): boolean {
  const key = ymdKey(occurrence.ymd);
  return series.exdates.some(exdate => exdate.ymd === key || (exdate.utc !== undefined && exdate.utc === occurrence.startMs));
}

function weekday(ymd: Ymd): number {
  return new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d)).getUTCDay();
}

function startOfWeek(ymd: Ymd, wkst: number): Ymd {
  const delta = (weekday(ymd) - wkst + 7) % 7;
  return addDays(ymd, -delta);
}

function addDays(ymd: Ymd, days: number): Ymd {
  const date = new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d + days));
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

function compareYmd(a: Ymd, b: Ymd): number {
  if (a.y !== b.y) return a.y - b.y;
  if (a.m !== b.m) return a.m - b.m;
  return a.d - b.d;
}

function ymdKey(ymd: Ymd): string {
  return `${ymd.y}-${String(ymd.m).padStart(2, '0')}-${String(ymd.d).padStart(2, '0')}`;
}

function localMidnightIso(ymd: Ymd): string {
  return new Date(ymd.y, ymd.m - 1, ymd.d).toISOString();
}

function localMidnightMs(ymd: Ymd): number {
  return new Date(localMidnightIso(ymd)).getTime();
}

/** Convert a wall-clock time in an IANA zone to a UTC instant. */
export function zonedWallTimeToUtc(year: number, monthIndex: number, day: number, hour: number, minute: number, second: number, timeZone: string): Date {
  const desired = Date.UTC(year, monthIndex, day, hour, minute, second);
  let utc = desired;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  for (let pass = 0; pass < 4; pass += 1) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(utc)).map(part => [part.type, part.value]));
    const hourPart = Number(parts.hour);
    const wallAsUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      hourPart === 24 ? 0 : hourPart,
      Number(parts.minute),
      Number(parts.second),
    );
    const diff = desired - wallAsUtc;
    if (diff === 0) break;
    utc += diff;
  }
  return new Date(utc);
}
