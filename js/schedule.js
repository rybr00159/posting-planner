// Pure functions over schedule.json documents. Nothing here mutates its arguments; every
// function returns new objects. See docs/how-it-works.md for the file formats.
import {
  PLATFORMS, CAPTION_LIMITS, HASHTAG_SOFT_LIMIT,
  captionProblem, firstCommentProblem, hashtags,
} from './limits.js';
import {
  wallToUtc, utcToWall, isValidWall, datePart, compareWall, diffMinutes,
  formatWall, formatDate,
} from './time.js';

const FINISHED = new Set(['posted', 'reminded', 'cancelled']);
const HISTORY = new Set(['posted', 'reminded', 'failed', 'missed', 'cancelled']);
const MODES = ['auto', 'remind'];
const MIN = 60000;

// ---------------------------------------------------------------- small helpers

function isObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

/** Deep copy of plain JSON-like data (works on frozen inputs). */
function clone(x) {
  if (Array.isArray(x)) return x.map(clone);
  if (isObject(x)) {
    const out = {};
    for (const k of Object.keys(x)) if (x[k] !== undefined) out[k] = clone(x[k]);
    return out;
  }
  return x;
}

/** Structural equality; a key holding undefined counts as absent. */
function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

function normText(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').trim();
}

function safeLink(url) {
  // Links come from state.json (written by a job, but still data): only plain web links.
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;
}

function stateEntryFor(state, id) {
  const entry = state && isObject(state.posts) ? state.posts[id] : undefined;
  return isObject(entry) ? entry : undefined;
}

function catalogVideoMap(catalog) {
  const map = new Map();
  const videos = catalog && Array.isArray(catalog.videos) ? catalog.videos : [];
  for (const v of videos) if (v && typeof v.id === 'string') map.set(v.id, v);
  return map;
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ---------------------------------------------------------------- document shape

/**
 * A new, empty schedule document.
 * @param {string} timeZone
 * @returns {{version: number, timezone: string, paused: boolean, posts: object[]}}
 */
export function emptySchedule(timeZone) {
  return { version: 1, timezone: timeZone, paused: false, posts: [] };
}

/**
 * Fill in defaults, keeping unknown top-level and per-post fields. Returns a copy.
 * @param {*} doc parsed schedule.json
 * @param {string} [defaultTimeZone] used when the file has no timezone
 * @returns {object}
 * @throws {Error} when doc is not an object or posts is not an array
 */
export function normalize(doc, defaultTimeZone) {
  if (!isObject(doc)) throw new Error('The schedule file must contain a JSON object.');
  if (doc.posts !== undefined && !Array.isArray(doc.posts)) {
    throw new Error('The schedule file is malformed: "posts" must be a list.');
  }
  const out = clone(doc);
  out.version = typeof out.version === 'number' ? out.version : 1;
  out.timezone = typeof out.timezone === 'string' && out.timezone ? out.timezone : defaultTimeZone;
  out.paused = out.paused === true;
  out.posts = out.posts ?? [];
  out.posts.forEach((p, i) => {
    if (!isObject(p)) throw new Error(`The schedule file is malformed: post number ${i + 1} is not an object.`);
  });
  return out;
}

function orderedCaption(c) {
  if (!isObject(c)) return c;
  const out = {};
  if ('option' in c) out.option = c.option;
  if ('text' in c) out.text = c.text;
  if (c.based_on !== undefined && c.based_on !== null) out.based_on = c.based_on;
  for (const k of Object.keys(c)) if (!(k in out) && c[k] !== undefined) out[k] = c[k];
  return out;
}

const POST_DEFAULTS = { ai_label: false, share_to_feed: true, first_comment: '' };

function orderedPost(post) {
  const out = {};
  for (const k of ['id', 'video', 'platform', 'at']) if (post[k] !== undefined) out[k] = post[k];
  if (post.caption !== undefined) out.caption = orderedCaption(post.caption);
  if (post.mode !== undefined) out.mode = post.mode;
  for (const k of Object.keys(post)) {
    if (k in out || post[k] === undefined) continue;
    if (k === 'cover_at' && post[k] === null) continue;
    if (k in POST_DEFAULTS && post[k] === POST_DEFAULTS[k]) continue;
    out[k] = clone(post[k]);
  }
  return out;
}

/**
 * The text to write to schedule.json: 2-space JSON, trailing newline, stable key order, and
 * optional post fields that hold their default omitted (so files stay small, diffs clean).
 * @param {object} doc
 * @returns {string}
 */
export function serialize(doc) {
  const out = {};
  for (const k of ['version', 'timezone', 'paused']) if (doc[k] !== undefined) out[k] = doc[k];
  out.posts = (doc.posts ?? []).map(orderedPost);
  for (const k of Object.keys(doc)) if (!(k in out) && doc[k] !== undefined) out[k] = clone(doc[k]);
  return JSON.stringify(out, null, 2) + '\n';
}

// ---------------------------------------------------------------- ids and posts

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Next unused id '<video>.<platform>.<n>': n is 1 + the highest used for that video+platform
 * in the schedule or in state (state keeps ids of removed posts; ids are never reused).
 * @param {string} video
 * @param {string} platform
 * @param {object} doc schedule document
 * @param {object|null} [state] state document
 * @returns {string}
 */
export function newPostId(video, platform, doc, state) {
  const re = new RegExp(`^${escapeRegExp(`${video}.${platform}.`)}(\\d+)$`);
  const ids = [
    ...(doc?.posts ?? []).map((p) => p.id),
    ...(state && isObject(state.posts) ? Object.keys(state.posts) : []),
  ];
  let highest = 0;
  for (const id of ids) {
    const m = typeof id === 'string' ? re.exec(id) : null;
    if (m) highest = Math.max(highest, Number(m[1]));
  }
  return `${video}.${platform}.${highest + 1}`;
}

/**
 * Build a well-formed post with a fresh id. A numeric `option` follows that caption option;
 * otherwise the caption is custom text (optionally remembering which option it was based on).
 * @param {{video: string, platform: string, at: string, option?: number|null, text: string, basedOn?: number, mode?: string}} spec
 * @param {object} doc
 * @param {object|null} [state]
 * @returns {object}
 */
export function makePost({ video, platform, at, option, text, basedOn, mode = 'auto' }, doc, state) {
  const caption = typeof option === 'number'
    ? { option, text }
    : { option: null, text, ...(basedOn !== undefined && basedOn !== null ? { based_on: basedOn } : {}) };
  return { id: newPostId(video, platform, doc, state), video, platform, at, caption, mode };
}

/**
 * Replace the post with the same id, or append it.
 * @param {object} doc @param {object} post
 * @returns {object} new doc
 */
export function upsertPost(doc, post) {
  const posts = doc.posts.map(clone);
  const i = posts.findIndex((p) => p.id === post.id);
  if (i >= 0) posts[i] = clone(post); else posts.push(clone(post));
  return { ...clone({ ...doc, posts: [] }), posts };
}

/**
 * Remove the post with this id (no-op when absent).
 * @param {object} doc @param {string} id
 * @returns {object} new doc
 */
export function removePost(doc, id) {
  return { ...clone({ ...doc, posts: [] }), posts: doc.posts.filter((p) => p.id !== id).map(clone) };
}

/** @param {object} doc @param {string} id @returns {object|undefined} */
export function getPost(doc, id) {
  return doc.posts.find((p) => p.id === id);
}

/**
 * Posts of one video, earliest first (posts without a valid time go last).
 * @param {object} doc @param {string} videoId
 * @returns {object[]}
 */
export function postsForVideo(doc, videoId) {
  return doc.posts.filter((p) => p.video === videoId).sort((a, b) => {
    const va = isValidWall(a.at); const vb = isValidWall(b.at);
    if (va && vb) return compareWall(a.at, b.at);
    return va === vb ? 0 : va ? -1 : 1;
  });
}

// ---------------------------------------------------------------- captions

function optionOf(catalogVideo, n) {
  const options = catalogVideo && Array.isArray(catalogVideo.options) ? catalogVideo.options : [];
  return options.find((o) => o.n === n);
}

/**
 * Change a post's caption.
 * - option N, no text: follow option N (stores its current text as the snapshot).
 * - text equal to some option's text (trimmed, newlines normalised): snap to that option.
 * - other text: custom caption, remembering the option it was based on.
 * @param {object} post
 * @param {{option?: number|null, text?: string, catalogVideo?: object}} change
 * @returns {object} new post
 */
export function setCaption(post, { option, text, catalogVideo } = {}) {
  const out = clone(post);
  const hasText = typeof text === 'string';
  if (!hasText) {
    if (typeof option === 'number') {
      const opt = optionOf(catalogVideo, option);
      out.caption = { option, text: opt ? opt.text : (post.caption?.text ?? '') };
    }
    return out;
  }
  const wanted = normText(text);
  const options = catalogVideo && Array.isArray(catalogVideo.options) ? catalogVideo.options : [];
  const match = (typeof option === 'number' ? optionOf(catalogVideo, option) : null)
    && normText(optionOf(catalogVideo, option).text) === wanted
    ? optionOf(catalogVideo, option)
    : options.find((o) => normText(o.text) === wanted);
  if (match) {
    out.caption = { option: match.n, text: match.text };
    return out;
  }
  const basedOn = typeof option === 'number' ? option
    : typeof post.caption?.option === 'number' ? post.caption.option
      : post.caption?.based_on;
  out.caption = { option: null, text: text.replace(/\r\n?/g, '\n') };
  if (typeof basedOn === 'number') out.caption.based_on = basedOn;
  return out;
}

/**
 * How a post's caption relates to the catalog.
 * - 'option': follows option N and the catalog text still matches the saved snapshot (or the
 *   catalog is unavailable).
 * - 'stale-option': follows option N but the catalog text now differs from the snapshot (the
 *   job will post repoText), or the option no longer exists (repoText null; saved text is used).
 * - 'custom': verbatim text.
 * `text` is what will be posted as far as the planner can tell.
 * @param {object} post
 * @param {object} [catalogVideo]
 * @returns {{kind: string, option: number|null, basedOn: number|null, text: string, repoText: string|null}}
 */
export function captionState(post, catalogVideo) {
  const c = isObject(post?.caption) ? post.caption : {};
  const saved = typeof c.text === 'string' ? c.text : '';
  if (typeof c.option !== 'number') {
    return { kind: 'custom', option: null, basedOn: typeof c.based_on === 'number' ? c.based_on : null, text: saved, repoText: null };
  }
  const base = { option: c.option, basedOn: null };
  if (!catalogVideo) return { kind: 'option', ...base, text: saved, repoText: null };
  const opt = optionOf(catalogVideo, c.option);
  if (!opt) return { kind: 'stale-option', ...base, text: saved, repoText: null };
  if (normText(opt.text) === normText(saved)) return { kind: 'option', ...base, text: opt.text, repoText: opt.text };
  return { kind: 'stale-option', ...base, text: opt.text, repoText: opt.text };
}

// ---------------------------------------------------------------- status

function validAt(post) {
  return isValidWall(post?.at);
}

function dueOf(post, timeZone) {
  return validAt(post) ? wallToUtc(post.at, timeZone) : null;
}

/** True when the post was edited after a failed/missed/cancelled attempt, so the job re-plans it. */
function isReplanned(post, entry, now, timeZone) {
  const due = dueOf(post, timeZone);
  if (!due || due <= now) return false; // the job only re-plans posts that are still in the future
  if (entry.due_at) {
    const old = new Date(entry.due_at);
    return !Number.isNaN(old.getTime()) && Math.abs(due - old) >= MIN;
  }
  return true;
}

function joinDetail(...parts) {
  return parts.filter((p) => typeof p === 'string' && p.trim()).join(' ');
}

function notesOf(entry) {
  return Array.isArray(entry.notes) ? entry.notes.filter((n) => typeof n === 'string').join(' ') : '';
}

/**
 * Everything the UI needs to show a post's progress, from the schedule entry plus the job's
 * state entry (undefined when the job has not seen the post yet).
 * @param {object} post
 * @param {object|undefined} stateEntry state.posts[post.id]
 * @param {{now: Date, timeZone: string, leadHours?: number}} ctx
 * @returns {{status: string, label: string, tone: string, detail: string, editable: boolean, link: string|null}}
 */
export function statusOf(post, stateEntry, { now, timeZone, leadHours = 24 }) {
  const fmt = (wall) => (isValidWall(wall) ? formatWall(wall, { now, timeZone }) : 'No time set');
  const when = fmt(post?.at);
  const entry = isObject(stateEntry) ? stateEntry : null;
  const notes = entry ? notesOf(entry) : '';
  const out = (status, label, tone, detail = '', extra = {}) => (
    { status, label, tone, detail, editable: true, link: null, ...extra });

  if (!entry) {
    return out('new', when, 'neutral',
      'Saved. The posting job has not picked it up yet; it checks every hour.');
  }
  switch (entry.status) {
    case 'planned':
      return out('planned', when, 'neutral',
        joinDetail(`It goes to Buffer up to ${leadHours} hours before its time.`, notes));
    case 'pending':
      return out('pending', 'Waiting to retry', 'warn',
        joinDetail(entry.last_error, notes, 'The job will try again on its next run.'));
    case 'queued': {
      const due = dueOf(post, timeZone);
      const old = entry.due_at ? new Date(entry.due_at) : null;
      const moved = due && old && !Number.isNaN(old.getTime()) && Math.abs(due - old) >= MIN;
      return out('queued', `In Buffer · ${when}`, 'info',
        joinDetail('Waiting in Buffer.', moved ? 'The time was changed; the job will update Buffer on its next run.' : '', notes));
    }
    case 'posted': {
      const sent = entry.sent_at ? new Date(entry.sent_at) : null;
      const label = sent && !Number.isNaN(sent.getTime())
        ? `Posted ${posted(sent, now, timeZone)}` : 'Posted';
      return out('posted', label, 'good', notes, { editable: false, link: safeLink(entry.link) });
    }
    case 'reminded':
      return out('reminded', 'Reminder sent', 'good',
        joinDetail('Buffer sent your phone reminder; finish the post in the app.', notes), { editable: false });
    case 'failed':
    case 'missed':
    case 'cancelled': {
      if (isReplanned(post, entry, now, timeZone)) {
        return out('planned', `Rescheduled · ${when}`, 'info',
          joinDetail('Edited since the last attempt, so the job will plan it again.',
            entry.error ? `Last attempt: ${entry.error}` : ''));
      }
      const label = { failed: 'Failed', missed: 'Missed', cancelled: 'Cancelled' }[entry.status];
      const tone = entry.status === 'cancelled' ? 'warn' : 'bad';
      return out(entry.status, label, tone, joinDetail(entry.error, entry.last_error, notes));
    }
    default:
      return out('new', when, 'neutral', joinDetail(notes));
  }
}

function posted(sent, now, timeZone) {
  const date = datePart(utcToWall(sent, timeZone));
  return date === datePart(utcToWall(now, timeZone)) ? 'today' : formatDate(date, { now, timeZone });
}

// ---------------------------------------------------------------- validation

/**
 * Problems with one post. `state` is the whole state document (or null); a bare state entry
 * is also accepted.
 * @param {object} post
 * @param {{now: Date, timeZone: string, catalogVideo?: object, state?: object|null}} ctx
 * @returns {Array<{level: 'error'|'warn', code: string, message: string}>}
 */
export function validatePost(post, { now, timeZone, catalogVideo, state } = {}) {
  const issues = [];
  const error = (code, message) => issues.push({ level: 'error', code, message });
  const warn = (code, message) => issues.push({ level: 'warn', code, message });

  const entry = state && isObject(state.posts) ? state.posts[post.id]
    : (state && typeof state.status === 'string' ? state : undefined);
  const status = statusOf(post, entry, { now, timeZone }).status;

  if (!PLATFORMS.includes(post.platform)) error('platform', 'Pick TikTok or Instagram.');
  if (!isValidWall(post.at)) {
    error('time', 'Pick a date and time.');
  } else {
    const due = wallToUtc(post.at, timeZone);
    if (['planned', 'new', 'pending'].includes(status) && due <= now) {
      error('past', 'This time has already passed. Pick a later time.');
    }
    if (status === 'queued' && due - now < 10 * MIN) {
      warn('frozen', 'This post is already in Buffer and is less than 10 minutes away, too late to change.');
    }
  }
  if (post.mode !== undefined && !MODES.includes(post.mode)) error('mode', 'Mode must be auto or remind.');

  const cs = captionState(post, catalogVideo);
  if (PLATFORMS.includes(post.platform)) {
    const problem = captionProblem(cs.text, post.platform);
    if (problem) error(cs.text.trim() ? 'caption-length' : 'caption-empty', capitalize(problem) + '.');
  } else if (!cs.text.trim()) {
    error('caption-empty', 'The caption is empty.');
  }
  const fc = firstCommentProblem(post.first_comment);
  if (fc) error('first-comment', capitalize(fc) + '.');

  if (!catalogVideo) warn('video-unknown', 'This video is not in the catalog (yet).');
  const tags = hashtags(cs.text).length;
  if (tags > HASHTAG_SOFT_LIMIT) {
    warn('hashtags', `This caption has ${tags} hashtags; more than ${HASHTAG_SOFT_LIMIT} can look spammy.`);
  }
  if (cs.kind === 'stale-option') {
    warn('stale-option', cs.repoText === null
      ? `Caption option ${cs.option} no longer exists for this video; the saved text will be posted.`
      : `The text of caption option ${cs.option} changed since you picked it; the new text will be posted.`);
  }
  if (post.mode === 'remind') {
    warn('remind', 'You will get a phone reminder and finish the post in the app.');
  }
  const note = catalogVideo && typeof catalogVideo.note === 'string' ? catalogVideo.note : '';
  if (/check before posting|heads-up/i.test(note)) warn('note', note);
  return issues;
}

function wallMinutes(a, b) {
  return diffMinutes(a, b);
}

/**
 * Validate every post plus cross-post problems.
 * `byPost` has an entry (possibly empty) for every post id; `general` holds duplicate ids,
 * same-video-same-minute and crowded (same platform less than 60 minutes apart) issues.
 * @param {object} doc
 * @param {{now: Date, timeZone: string, catalog?: object, state?: object|null}} ctx
 * @returns {{errors: number, warnings: number, byPost: Map<string, object[]>, general: object[]}}
 */
export function validateDoc(doc, { now, timeZone, catalog, state } = {}) {
  const videos = catalogVideoMap(catalog);
  const byPost = new Map();
  const general = [];
  const seen = new Set();
  const reported = new Set();
  for (const post of doc.posts) {
    if (seen.has(post.id)) {
      if (!reported.has(post.id)) {
        reported.add(post.id);
        general.push({ level: 'error', code: 'duplicate-id', message: `Two posts share the id ${post.id}.` });
      }
    }
    seen.add(post.id);
    const issues = validatePost(post, { now, timeZone, catalogVideo: videos.get(post.video), state });
    byPost.set(post.id, [...(byPost.get(post.id) ?? []), ...issues]);
  }

  const live = doc.posts.filter((p) => isValidWall(p.at) && PLATFORMS.includes(p.platform)
    && !['posted', 'reminded', 'cancelled', 'failed', 'missed']
      .includes(statusOf(p, stateEntryFor(state, p.id), { now, timeZone }).status));
  for (const platform of PLATFORMS) {
    const list = live.filter((p) => p.platform === platform).sort((a, b) => compareWall(a.at, b.at));
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1]; const b = list[i];
      const gap = wallMinutes(a.at, b.at);
      if (gap === 0 && a.video === b.video) {
        general.push({ level: 'warn', code: 'same-minute',
          message: `${a.video} is scheduled twice on ${platform} at the same minute.` });
      } else if (gap < 60) {
        general.push({ level: 'warn', code: 'crowded',
          message: `Two ${platform} posts are only ${gap} minutes apart (${a.id} and ${b.id}).` });
      }
    }
  }
  let errors = 0; let warnings = 0;
  for (const issue of [...general, ...[...byPost.values()].flat()]) {
    if (issue.level === 'error') errors++; else warnings++;
  }
  return { errors, warnings, byPost, general };
}

// ---------------------------------------------------------------- saving

function mergeValue(b, l, r) {
  // Returns { take: 'local'|'remote', conflict }
  if (deepEqual(l, b)) return { take: 'remote', conflict: false };
  if (deepEqual(r, b)) return { take: 'local', conflict: false };
  if (deepEqual(l, r)) return { take: 'local', conflict: false };
  return { take: 'local', conflict: true };
}

/**
 * Three-way merge for saving when schedule.json changed remotely since it was loaded.
 * Per post id: unchanged locally -> remote; changed only locally -> local; changed on both
 * sides differently -> local, and the id is listed in conflicts. Top-level fields merge the
 * same way, field by field; their conflicts are listed as 'field:<name>' (never a valid id).
 * Post order: remote order for surviving remote posts, then local-only additions.
 * @param {object|null} base the document as loaded
 * @param {object} local the document being saved
 * @param {object} remote the document now in the repo
 * @returns {{doc: object, conflicts: string[]}}
 */
export function merge3(base, local, remote) {
  const b = base ?? { posts: [] };
  const byId = (d) => new Map((d.posts ?? []).map((p) => [p.id, p]));
  const bm = byId(b); const lm = byId(local); const rm = byId(remote);
  const conflicts = [];

  const resolved = new Map();
  for (const id of new Set([...bm.keys(), ...lm.keys(), ...rm.keys()])) {
    const { take, conflict } = mergeValue(bm.get(id), lm.get(id), rm.get(id));
    if (conflict) conflicts.push(id);
    const value = take === 'local' ? lm.get(id) : rm.get(id);
    if (value !== undefined) resolved.set(id, value);
  }
  const posts = [];
  const placed = new Set();
  for (const p of remote.posts ?? []) {
    if (resolved.has(p.id) && !placed.has(p.id)) { posts.push(clone(resolved.get(p.id))); placed.add(p.id); }
  }
  for (const p of local.posts ?? []) {
    if (resolved.has(p.id) && !placed.has(p.id)) { posts.push(clone(resolved.get(p.id))); placed.add(p.id); }
  }

  const doc = {};
  const keys = new Set([...Object.keys(remote), ...Object.keys(local), ...Object.keys(b)]);
  keys.delete('posts');
  for (const key of keys) {
    const { take, conflict } = mergeValue(b[key], local[key], remote[key]);
    if (conflict) conflicts.push(`field:${key}`);
    const value = take === 'local' ? local[key] : remote[key];
    if (value !== undefined) doc[key] = clone(value);
  }
  doc.posts = posts;
  return { doc, conflicts };
}

/**
 * Commit message for a schedule save; counts only, no captions or other personal data.
 * @param {object|null} base
 * @param {object} next
 * @returns {{added: number, changed: number, removed: number, message: string}}
 */
export function diffSummary(base, next) {
  const bm = new Map((base?.posts ?? []).map((p) => [p.id, p]));
  const nm = new Map((next.posts ?? []).map((p) => [p.id, p]));
  let added = 0; let changed = 0; let removed = 0;
  for (const [id, p] of nm) {
    if (!bm.has(id)) added++; else if (!deepEqual(bm.get(id), p)) changed++;
  }
  for (const id of bm.keys()) if (!nm.has(id)) removed++;
  const parts = [];
  if (added) parts.push(`${added} added`);
  if (changed) parts.push(`${changed} changed`);
  if (removed) parts.push(`${removed} removed`);
  if ((base?.paused === true) !== (next.paused === true)) parts.push(next.paused ? 'paused' : 'resumed');
  const strip = (d) => { const c = { ...(d ?? {}) }; delete c.posts; delete c.paused; return c; };
  if (!deepEqual(strip(base), strip(next)) && base) parts.push('settings changed');
  return { added, changed, removed, message: `schedule: ${parts.length ? parts.join(', ') : 'no changes'} (planner)` };
}

/**
 * Drop posts that are finished according to state (posted, reminded, cancelled); their
 * history lives in state.json. Everything else is kept.
 * @param {object} doc @param {object|null} state
 * @returns {object} new doc
 */
export function pruneFinished(doc, state) {
  const posts = doc.posts.filter((p) => !FINISHED.has(stateEntryFor(state, p.id)?.status)).map(clone);
  return { ...clone({ ...doc, posts: [] }), posts };
}

/**
 * Finished posts of a video from state.posts, newest first.
 * @param {object|null} state @param {string} videoId
 * @returns {Array<{id: string, platform: string, status: string, at: Date|null, link: string|null, captionText: string}>}
 */
export function historyForVideo(state, videoId) {
  const entries = state && isObject(state.posts) ? Object.entries(state.posts) : [];
  const toDate = (s) => {
    const d = typeof s === 'string' ? new Date(s) : null;
    return d && !Number.isNaN(d.getTime()) ? d : null;
  };
  return entries
    .filter(([, e]) => isObject(e) && e.video === videoId && HISTORY.has(e.status))
    .map(([id, e]) => ({
      id, platform: e.platform, status: e.status,
      at: toDate(e.sent_at) ?? toDate(e.due_at),
      link: safeLink(e.link),
      captionText: typeof e.caption_text === 'string' ? e.caption_text : '',
    }))
    .sort((a, b) => (b.at?.getTime() ?? -Infinity) - (a.at?.getTime() ?? -Infinity) || (a.id < b.id ? -1 : 1));
}
