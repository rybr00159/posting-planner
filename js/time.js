// Wall-clock helpers. A "wall time" is 'YYYY-MM-DDTHH:MM': a clock reading in the schedule's
// time zone (never the device's). Formatting is hand-written so it cannot depend on the
// machine's locale or zone; Intl is used only to learn a zone's UTC offset.

const WALL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN = 60000;
const DAY = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Parse 'YYYY-MM-DDTHH:MM' into numbers; throws on bad input. */
function parseWall(wall) {
  const m = WALL_RE.exec(String(wall));
  if (!m) throw new Error(`not a wall time: ${String(wall).slice(0, 40)}`);
  return m.slice(1).map(Number);
}

function parseDate(date) {
  const m = DATE_RE.exec(String(date));
  if (!m) throw new Error(`not a date: ${String(date).slice(0, 40)}`);
  return m.slice(1).map(Number);
}

/** The wall reading as if it were UTC (ms). Calendar arithmetic is done in this space. */
function wallToNaiveMs(wall) {
  const [y, mo, d, h, mi] = parseWall(wall);
  return Date.UTC(y, mo - 1, d, h, mi);
}

function naiveMsToWall(ms) {
  const dt = new Date(ms);
  return `${pad(dt.getUTCFullYear(), 4)}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}T${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}`;
}

const formatterCache = new Map();
function partsFormatter(timeZone) {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatterCache.set(timeZone, f);
  }
  return f;
}

/** Wall reading of an instant, as naive ms (seconds dropped to the minute). */
function instantToNaiveMs(ms, timeZone) {
  const p = {};
  for (const part of partsFormatter(timeZone).formatToParts(new Date(ms))) p[part.type] = part.value;
  const hour = Number(p.hour) % 24; // some engines report midnight as 24
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), hour, Number(p.minute));
}

/** Zone offset (ms, local minus UTC) at an instant, to the minute. */
function offsetAt(ms, timeZone) {
  const floored = Math.floor(ms / MIN) * MIN;
  return instantToNaiveMs(floored, timeZone) - floored;
}

/**
 * The instant a wall time means in `timeZone`. Same rules as poster/schedule.py: a time that
 * occurs twice means the first occurrence; a time that does not exist (clocks jump forward)
 * is shifted forward by the gap (02:30 becomes the instant that reads 03:30).
 * @param {string} wall 'YYYY-MM-DDTHH:MM'
 * @param {string} timeZone IANA zone
 * @returns {Date}
 */
export function wallToUtc(wall, timeZone) {
  const naive = wallToNaiveMs(wall);
  // Offsets a day either side bracket any transition affecting this reading.
  const before = offsetAt(naive - DAY, timeZone);
  const after = offsetAt(naive + DAY, timeZone);
  const valid = [before, after]
    .map((o) => naive - o)
    .filter((t) => offsetAt(t, timeZone) === naive - t)
    .sort((a, b) => a - b);
  // Valid: first occurrence. None: inside a gap, apply the pre-gap offset (shifts forward).
  return new Date(valid.length ? valid[0] : naive - before);
}

/**
 * The wall time a UTC instant reads as in `timeZone`.
 * @param {Date} date
 * @param {string} timeZone
 * @returns {string}
 */
export function utcToWall(date, timeZone) {
  return naiveMsToWall(instantToNaiveMs(date.getTime(), timeZone));
}

/**
 * The current wall time in `timeZone`.
 * @param {string} timeZone
 * @param {Date} [now]
 * @returns {string}
 */
export function nowWall(timeZone, now = new Date()) {
  return utcToWall(now, timeZone);
}

/**
 * True for a strictly formatted 'YYYY-MM-DDTHH:MM' that is a real calendar date and time.
 * @param {*} text
 * @returns {boolean}
 */
export function isValidWall(text) {
  if (typeof text !== 'string') return false;
  const m = WALL_RE.exec(text);
  if (!m) return false;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (h > 23 || mi > 59) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** @param {string} wall @returns {string} 'YYYY-MM-DD' */
export function datePart(wall) {
  parseWall(wall);
  return wall.slice(0, 10);
}

/** @param {string} wall @returns {string} 'HH:MM' */
export function timePart(wall) {
  parseWall(wall);
  return wall.slice(11, 16);
}

/** @param {string} date 'YYYY-MM-DD' @param {string} time 'HH:MM' @returns {string} wall */
export function joinWall(date, time) {
  return `${date}T${time}`;
}

/**
 * Pure calendar arithmetic on a date.
 * @param {string} date 'YYYY-MM-DD'
 * @param {number} n days (may be negative)
 * @returns {string}
 */
export function addDays(date, n) {
  const [y, m, d] = parseDate(date);
  return naiveMsToWall(Date.UTC(y, m - 1, d + n)).slice(0, 10);
}

/**
 * Add minutes to a clock reading (no zone involved, so DST is ignored).
 * @param {string} wall
 * @param {number} n
 * @returns {string}
 */
export function addMinutes(wall, n) {
  return naiveMsToWall(wallToNaiveMs(wall) + n * MIN);
}

/** @param {string} date 'YYYY-MM-DD' @returns {number} 0 = Sunday */
export function weekday(date) {
  const [y, m, d] = parseDate(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * Order two wall times (string order is chronological for this format).
 * @param {string} a @param {string} b
 * @returns {number} negative, 0 or positive
 */
export function compareWall(a, b) {
  return wallToNaiveMs(a) - wallToNaiveMs(b);
}

/**
 * '19:00' -> '7:00 pm'.
 * @param {string} time 'HH:MM'
 * @returns {string}
 */
export function formatTime(time) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(time));
  if (!m) throw new Error(`not a time: ${String(time).slice(0, 20)}`);
  const h = Number(m[1]);
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? 'am' : 'pm'}`;
}

function formatDate_(date, withDay, withYear) {
  const [y, m, d] = parseDate(date);
  const core = `${MONTHS[m - 1]} ${d}`;
  const day = withDay ? `${DAYS[weekday(date)]} ` : '';
  return `${day}${core}${withYear ? `, ${y}` : ''}`;
}

function todayContext(now, timeZone) {
  if (!now || !timeZone) return null;
  const today = datePart(nowWall(timeZone, now));
  return { today, tomorrow: addDays(today, 1), year: today.slice(0, 4) };
}

/**
 * Friendly wall time: "Sat Dec 5, 7:00 pm"; with now+timeZone, "Today, 7:00 pm" /
 * "Tomorrow, 7:00 pm", and the year only when it differs from now's year.
 * withDay=false drops the weekday name ("Dec 5, 7:00 pm").
 * @param {string} wall
 * @param {{now?: Date, timeZone?: string, withDay?: boolean}} [opts]
 * @returns {string}
 */
export function formatWall(wall, { now, timeZone, withDay = true } = {}) {
  const date = datePart(wall);
  const time = formatTime(timePart(wall));
  const ctx = todayContext(now, timeZone);
  if (ctx && date === ctx.today) return `Today, ${time}`;
  if (ctx && date === ctx.tomorrow) return `Tomorrow, ${time}`;
  const withYear = ctx ? date.slice(0, 4) !== ctx.year : false;
  return `${formatDate_(date, withDay, withYear)}, ${time}`;
}

/**
 * Heading for a day group: "Today · Fri Dec 4", "Tomorrow · Sat Dec 5", "Mon Dec 7".
 * @param {string} date 'YYYY-MM-DD'
 * @param {{now?: Date, timeZone?: string}} [opts]
 * @returns {string}
 */
export function formatDayHeading(date, { now, timeZone } = {}) {
  const ctx = todayContext(now, timeZone);
  const text = formatDate_(date, true, ctx ? date.slice(0, 4) !== ctx.year : false);
  if (ctx && date === ctx.today) return `Today · ${text}`;
  if (ctx && date === ctx.tomorrow) return `Tomorrow · ${text}`;
  return text;
}

/**
 * Coarse, friendly distance between two instants: "in 3 h", "in 2 days", "5 min ago".
 * @param {Date} fromDate the reference ("now")
 * @param {Date} toDate the instant described
 * @returns {string}
 */
export function relative(fromDate, toDate) {
  const diff = toDate.getTime() - fromDate.getTime();
  const abs = Math.abs(diff);
  if (abs < MIN) return 'now';
  const minutes = Math.round(abs / MIN);
  let text;
  if (minutes < 60) text = `${minutes} min`;
  else if (abs < DAY) text = `${Math.round(abs / 3600000)} h`;
  else {
    const days = Math.round(abs / DAY);
    text = `${days} ${days === 1 ? 'day' : 'days'}`;
  }
  return diff > 0 ? `in ${text}` : `${text} ago`;
}

/**
 * "Atlantic time (AST)" for a zone, derived via Intl; falls back to the zone id.
 * @param {string} timeZone
 * @param {Date} [at]
 * @returns {string}
 */
export function zoneLabel(timeZone, at = new Date()) {
  try {
    const name = (style) => new Intl.DateTimeFormat('en-CA', { timeZone, timeZoneName: style })
      .formatToParts(at).find((p) => p.type === 'timeZoneName')?.value;
    const long = name('long');
    const short = name('short');
    if (!long) return timeZone;
    const generic = long.replace(/\s+(Standard|Daylight|Summer)?\s*Time$/i, ' time');
    return short && short !== long ? `${generic} (${short})` : generic;
  } catch {
    return timeZone;
  }
}

/**
 * Minutes from wall time `a` to wall time `b` as clock readings (no zone involved).
 * @param {string} a @param {string} b
 * @returns {number} positive when b is later
 */
export function diffMinutes(a, b) {
  return Math.round((wallToNaiveMs(b) - wallToNaiveMs(a)) / MIN);
}

/**
 * Short date without weekday or "Today": "Dec 3"; the year is added only when it differs
 * from now's year (needs now + timeZone).
 * @param {string} date 'YYYY-MM-DD'
 * @param {{now?: Date, timeZone?: string}} [opts]
 * @returns {string}
 */
export function formatDate(date, { now, timeZone } = {}) {
  const ctx = todayContext(now, timeZone);
  return formatDate_(date, false, ctx ? date.slice(0, 4) !== ctx.year : false);
}
