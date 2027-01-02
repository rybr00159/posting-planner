// Bulk scheduling: turn "these videos, these platforms, these times" into posts.
// Pure functions: the input document is never touched; a new one is returned.
import { upsertPost, makePost } from './schedule.js';
import { PLATFORMS } from './limits.js';
import {
  addDays, addMinutes, weekday, joinWall, nowWall, wallToUtc, compareWall, diffMinutes,
  isValidWall, datePart, formatDayHeading,
} from './time.js';

const FINISHED = new Set(['posted', 'reminded', 'cancelled']);
const POSTED = new Set(['posted', 'reminded']);
const MAX_ATTEMPTS = 500; // slots tried per video before giving up
const PAST_MARGIN_MINUTES = 15;

/**
 * Wall-time slots walking forward from startDate: on each allowed weekday (counting only every
 * Nth calendar day from startDate) one slot per entry of `times`, until `count` slots exist.
 * Impossible input (no times, no weekdays, count < 1) gives [].
 * @param {{startDate: string, times: string[], weekdays?: number[], count: number, everyNDays?: number}} spec
 * @returns {string[]} wall times 'YYYY-MM-DDTHH:MM'
 */
export function buildSlots({ startDate, times, weekdays = [0, 1, 2, 3, 4, 5, 6], count, everyNDays = 1 }) {
  const clean = [...new Set((times ?? []).filter((t) => typeof t === 'string' && /^\d{2}:\d{2}$/.test(t)))].sort();
  const days = new Set((weekdays ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6));
  const step = Number.isInteger(everyNDays) && everyNDays >= 1 ? everyNDays : 1;
  if (!clean.length || !days.size || !(count >= 1) || !isValidWall(`${startDate}T00:00`)) return [];
  const slots = [];
  // Bounded: with a coarse step and few weekdays a match may never occur (e.g. every 7 days
  // starting on a day that is not allowed), so stop after a generous number of weeks.
  const maxDays = (Math.ceil(count) + 2) * 7 * step + 7;
  for (let i = 0; i < maxDays && slots.length < count; i += step) {
    const date = addDays(startDate, i);
    if (!days.has(weekday(date))) continue;
    for (const time of clean) {
      if (slots.length >= count) break;
      slots.push(joinWall(date, time));
    }
  }
  return slots;
}

/** Small deterministic PRNG (mulberry32), so a preview and the final apply agree. */
function rng(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(list, seed) {
  const out = [...list];
  const rand = rng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Interleave by group so that two videos of the same group are not adjacent when avoidable:
 * repeatedly take the next video of the group with most videos left (other than the previous
 * group), ties going to the group whose next video comes first in the listed order.
 */
function mixed(ids, groupOf) {
  const queues = new Map();
  ids.forEach((id, index) => {
    const g = groupOf(id);
    if (!queues.has(g)) queues.set(g, []);
    queues.get(g).push({ id, index });
  });
  const out = [];
  let prev = null;
  while (out.length < ids.length) {
    const live = [...queues.entries()].filter(([, q]) => q.length);
    const preferred = live.filter(([g]) => g !== prev);
    const pool = preferred.length ? preferred : live;
    pool.sort((a, b) => b[1].length - a[1].length || a[1][0].index - b[1][0].index);
    const [group, queue] = pool[0];
    out.push(queue.shift().id);
    prev = group;
  }
  return out;
}

function orderVideos(videoIds, order, seed, groupOf) {
  const unique = [...new Set(videoIds)];
  if (order === 'shuffle') return shuffled(unique, seed);
  if (order === 'mix') return mixed(unique, groupOf);
  return unique;
}

function chooseOption(video, wanted) {
  const options = (Array.isArray(video?.options) ? video.options : []).filter((o) => typeof o.text === 'string' && o.text.trim());
  return options.find((o) => o.n === wanted) ?? options.find((o) => o.n === 1) ?? options[0] ?? null;
}

/**
 * Plan many videos at once: one video per slot, one post per selected platform at the slot
 * time plus platformOffsets[platform] minutes. The input doc is not modified.
 * order: 'listed' | 'shuffle' (deterministic from seed) | 'mix' (spread catalog groups).
 * A slot is skipped for the whole video when, for any selected platform, it is within 15
 * minutes of now (or past) or within minGapMinutes of another post on that platform.
 * @param {object} opts
 * @param {string[]} opts.videoIds
 * @param {string[]} opts.platforms
 * @param {string} opts.startDate 'YYYY-MM-DD'
 * @param {string[]} opts.times 'HH:MM' values
 * @param {number[]} [opts.weekdays] 0 = Sunday
 * @param {number} [opts.everyNDays]
 * @param {'listed'|'shuffle'|'mix'} [opts.order]
 * @param {number} [opts.seed]
 * @param {number} [opts.captionOption] preferred caption option number
 * @param {Object<string, number>} [opts.platformOffsets] minutes after the slot, per platform
 * @param {string} [opts.mode] 'auto' | 'remind'
 * @param {boolean} [opts.includePosted] also plan videos already posted on the platform
 * @param {object} opts.doc @param {object|null} opts.state @param {object} opts.catalog
 * @param {string} opts.timeZone @param {Date} opts.now @param {number} [opts.minGapMinutes]
 * @returns {{doc: object, added: object[], skipped: Array<{video: string, platform: string|null, reason: string}>}}
 */
export function autofill({
  videoIds, platforms, startDate, times, weekdays, everyNDays = 1, order = 'listed', seed = 1,
  captionOption = 2, platformOffsets = {}, mode = 'auto', includePosted = false,
  doc, state, catalog, timeZone, now, minGapMinutes = 60,
}) {
  const videos = new Map((catalog?.videos ?? []).map((v) => [v.id, v]));
  const chosenPlatforms = PLATFORMS.filter((p) => (platforms ?? []).includes(p));
  const skipped = [];
  const added = [];
  const entryStatus = (id) => state?.posts?.[id]?.status;

  const todo = []; // { id, platforms: [{ platform, option }] }
  const ordered = orderVideos(videoIds ?? [], order, seed, (id) => videos.get(id)?.group || 'other');
  for (const id of ordered) {
    const video = videos.get(id);
    if (!video) { skipped.push({ video: id, platform: null, reason: 'not in the catalog' }); continue; }
    const option = chooseOption(video, captionOption);
    if (!option) { skipped.push({ video: id, platform: null, reason: 'no caption options' }); continue; }
    const usable = [];
    for (const platform of chosenPlatforms) {
      const scheduled = doc.posts.some((p) => p.video === id && p.platform === platform && !FINISHED.has(entryStatus(p.id)));
      const wasPosted = Object.values(state?.posts ?? {}).some((e) => e && e.video === id && e.platform === platform && POSTED.has(e.status));
      if (scheduled) skipped.push({ video: id, platform, reason: 'already scheduled' });
      else if (wasPosted && !includePosted) skipped.push({ video: id, platform, reason: 'already posted' });
      else usable.push({ platform, option });
    }
    if (usable.length) todo.push({ id, platforms: usable });
  }

  // Occupied times per platform: existing posts plus those added so far.
  const taken = Object.fromEntries(PLATFORMS.map((p) => [p, []]));
  for (const p of doc.posts) if (taken[p.platform] && isValidWall(p.at)) taken[p.platform].push(p.at);

  const earliest = new Date(now.getTime() + PAST_MARGIN_MINUTES * 60000);
  const slots = buildSlots({ startDate, times, weekdays, everyNDays, count: todo.length + MAX_ATTEMPTS });
  const isFree = (platform, at) => wallToUtc(at, timeZone) >= earliest
    && taken[platform].every((t) => Math.abs(diffMinutes(t, at)) >= minGapMinutes);

  let working = { ...doc, posts: doc.posts };
  let pointer = 0;
  for (let v = 0; v < todo.length; v++) {
    const item = todo[v];
    let placedAt = null;
    for (let attempts = 0; attempts < MAX_ATTEMPTS && pointer < slots.length; attempts++) {
      const slot = slots[pointer++];
      const planned = item.platforms.map(({ platform }) => [platform, addMinutes(slot, Number(platformOffsets[platform]) || 0)]);
      if (planned.every(([platform, at]) => isFree(platform, at))) { placedAt = planned; break; }
    }
    if (!placedAt) {
      for (const rest of todo.slice(v)) for (const { platform } of rest.platforms) {
        skipped.push({ video: rest.id, platform, reason: 'no free slot' });
      }
      break;
    }
    for (const [platform, at] of placedAt) {
      const { option } = item.platforms.find((x) => x.platform === platform);
      const post = makePost({ video: item.id, platform, at, option: option.n, text: option.text, mode }, working, state);
      working = upsertPost(working, post);
      taken[platform].push(at);
      added.push(post);
    }
  }
  return { doc: upsertAll(doc, working), added, skipped };
}

// `working` already holds clones of the posts; make sure the returned doc shares nothing
// with the (possibly frozen) input beyond primitive values.
function upsertAll(original, working) {
  return JSON.parse(JSON.stringify({ ...original, posts: working.posts }));
}

/**
 * One-line summary for a confirmation step: "12 posts for 6 videos, Mon Dec 7 to Sat Dec 12".
 * @param {object[]} added posts from autofill
 * @param {{timeZone: string, now: Date}} ctx
 * @returns {string}
 */
export function describePlan(added, { timeZone, now }) {
  if (!added.length) return 'Nothing to schedule';
  const videos = new Set(added.map((p) => p.video)).size;
  const sorted = [...added].sort((a, b) => compareWall(a.at, b.at));
  // Plain day names (no "Today ·") read better in a sentence.
  const day = (wall) => formatDayHeading(datePart(wall), { now, timeZone }).replace(/^(Today|Tomorrow) · /, '');
  const first = day(sorted[0].at);
  const last = day(sorted[sorted.length - 1].at);
  const posts = `${added.length} ${added.length === 1 ? 'post' : 'posts'}`;
  const vids = `${videos} ${videos === 1 ? 'video' : 'videos'}`;
  return `${posts} for ${vids}, ${first === last ? first : `${first} to ${last}`}`;
}
