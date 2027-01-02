// The planner's model: one plain state object, loading, drafting, saving. No DOM here.
import { GitHubRepo, GitHubError } from './github.js';
import { settings, Cache } from './store.js';
import { PLATFORMS } from './limits.js';
import {
  emptySchedule, normalize, serialize, makePost, upsertPost, removePost, statusOf,
  validateDoc, merge3, diffSummary, pruneFinished, historyForVideo, setCaption,
} from './schedule.js';
import { nowWall, addDays, datePart, joinWall } from './time.js';

export const WORKFLOW = 'pipeline.yml';
export const FINISHED = new Set(['posted', 'reminded', 'cancelled']);
const DRAFT_KEY = 'posting-planner.draft.v1';
const FALLBACK_TZ = 'America/Moncton';

// Test hooks: only on localhost.
const LOCAL = ['127.0.0.1', 'localhost'].includes(location.hostname);
const QUERY = new URLSearchParams(location.search);
const FIXED_NOW = LOCAL && QUERY.get('now') ? new Date(QUERY.get('now')) : null;
const T0 = Date.now();
export const API_BASE = LOCAL && QUERY.get('api') ? QUERY.get('api') : 'https://api.github.com';
export function now() {
  if (FIXED_NOW && !Number.isNaN(FIXED_NOW.getTime())) return new Date(FIXED_NOW.getTime() + (Date.now() - T0));
  return new Date();
}

export const cache = new Cache();

export const S = {
  phase: 'connect', // connect | loading | ready
  connectError: '',
  owner: '', repo: '',
  client: null,
  canRun: false,
  config: null, state: null, catalog: null, thumbs: {}, catalogMeta: null,
  base: null, baseSha: null, draft: null,
  loadError: '', offline: false,
  view: 'videos', filter: 'all', group: 'all', q: '',
  selecting: false, selected: new Set(),
  editor: null, // video id
  menu: false, sheet: null, // 'auto' | 'setup'
  mirror: new Map(), // video id -> instagram mirrors tiktok
  saving: false, saveErrors: [], toast: null, job: null, lastRun: null,
  token: '',
};

const subs = new Set();
let scheduled = false;
let flags = {};
export function subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }
/** Ask views to re-render (coalesced). opts.editor === false leaves the editor untouched. */
export function commit(opts = {}) {
  if (opts.editor !== false) flags.editor = true;
  flags.any = true;
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    const f = flags; flags = {};
    for (const fn of subs) { try { fn(f); } catch (e) { console.error(e); } }
  });
}

// ---------------------------------------------------------------- selectors

export const tz = () => S.draft?.timezone || S.config?.timezone || FALLBACK_TZ;
export const videos = () => (S.catalog?.videos ?? []).slice().sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
export const videoById = (id) => (S.catalog?.videos ?? []).find((v) => v.id === id);
export const entryOf = (id) => S.state?.posts?.[id];
export const ctx = () => ({ now: now(), timeZone: tz(), leadHours: S.config?.lead_hours ?? 24 });
export const statusFor = (post) => statusOf(post, entryOf(post.id), ctx());
export const isFinished = (post) => FINISHED.has(entryOf(post.id)?.status);

/** The unfinished post for a video+platform in the draft (earliest first). */
export function activePost(videoId, platform) {
  return (S.draft?.posts ?? []).filter((p) => p.video === videoId && p.platform === platform && !isFinished(p))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)))[0];
}
/** Finished post still sitting in the draft (not pruned yet), if any and none is active. */
export function finishedPost(videoId, platform) {
  return (S.draft?.posts ?? []).filter((p) => p.video === videoId && p.platform === platform && isFinished(p)).pop();
}
export function historyOf(videoId) { return historyForVideo(S.state, videoId); }
export function wasPosted(videoId, platform) {
  return historyOf(videoId).some((h) => h.platform === platform && (h.status === 'posted' || h.status === 'reminded'));
}
const BAD = new Set(['failed', 'missed']);
export function needsAttention(post) {
  const st = statusFor(post);
  return BAD.has(st.status) || (st.status === 'pending' && !!(entryOf(post.id)?.last_error || entryOf(post.id)?.error));
}

/** Flags for the filter chips. */
export function videoFlags(v) {
  let toPlan = false; let scheduled = false; let posted = false; let attention = false;
  for (const pl of PLATFORMS) {
    const act = activePost(v.id, pl);
    if (act) { scheduled = true; if (needsAttention(act)) attention = true; }
    const pst = wasPosted(v.id, pl);
    if (pst) posted = true;
    if (!act && !pst) toPlan = true;
  }
  return { toPlan, scheduled, posted, attention };
}

export function filteredVideos(skipFilter = false) {
  const q = S.q.trim().toLowerCase();
  const typed = videos().filter((v) => (S.group === 'all' || (v.group || 'other') === S.group
    || (S.group === 'other' && !['reading', 'writing', 'book', 'author'].includes(v.group)))
    && (!q || String(v.number) === q.replace(/^#/, '') || String(v.title).toLowerCase().includes(q)));
  if (skipFilter) return typed;
  const newestFirst = (a, b) => (b.number ?? 0) - (a.number ?? 0);
  if (S.filter === 'all') return typed.sort(newestFirst);
  const key = { plan: 'toPlan', scheduled: 'scheduled', posted: 'posted', attention: 'attention' }[S.filter];
  const list = typed.filter((v) => videoFlags(v)[key]);
  if (S.filter === 'scheduled') {
    // Soonest release first: a video sorts by its earliest post that has not gone out yet.
    const next = new Map(list.map((v) => [v.id, PLATFORMS.map((pl) => activePost(v.id, pl)?.at).filter(Boolean).sort()[0] || '9999']));
    return list.sort((a, b) => next.get(a.id).localeCompare(next.get(b.id)) || newestFirst(a, b));
  }
  if (S.filter === 'posted') {
    // Most recently posted first.
    const last = new Map(list.map((v) => [v.id, Math.max(0, ...historyOf(v.id)
      .filter((x) => x.status === 'posted' || x.status === 'reminded').map((x) => (x.at ? +new Date(x.at) : 0)))]));
    return list.sort((a, b) => last.get(b.id) - last.get(a.id) || newestFirst(a, b));
  }
  return list.sort(newestFirst);
}
export function filterCounts() {
  const typed = filteredVideos(true);
  const c = { all: typed.length, plan: 0, scheduled: 0, posted: 0, attention: 0 };
  for (const v of typed) {
    const f = videoFlags(v);
    if (f.toPlan) c.plan++; if (f.scheduled) c.scheduled++; if (f.posted) c.posted++; if (f.attention) c.attention++;
  }
  return c;
}
export function toPlanIds() { return videos().filter((v) => videoFlags(v).toPlan).map((v) => v.id); }

export function dirtyCount() {
  if (!S.draft || !S.base) return 0;
  const d = diffSummary(S.base, S.draft);
  return d.added + d.changed + d.removed + (d.message.includes('paused') || d.message.includes('resumed') || d.message.includes('settings') ? 1 : 0);
}
export function isDirtyPost(post) {
  const b = (S.base?.posts ?? []).find((p) => p.id === post.id);
  return !b || JSON.stringify(b) !== JSON.stringify(post);
}

/** Overall health for the status pill. */
export function health() {
  if (S.draft?.paused) return { tone: 'muted', label: 'Paused' };
  const st = S.state;
  if (!st || (st.setup && st.setup.ok === false)) return { tone: 'warn', label: 'Setup needed' };
  const alerts = st.alerts && typeof st.alerts === 'object' ? Object.keys(st.alerts).length : 0;
  const bad = (S.draft?.posts ?? []).some(needsAttention);
  if (alerts || bad) return { tone: 'bad', label: 'Needs attention' };
  return { tone: 'good', label: 'All good' };
}

export function defaultTime() { return settings.load().defaultTime || '19:00'; }
/** The last-used hour with a random minute, so posts left on the default land around the
 * same time of day without all going out on the same minute. */
export function naturalTime() {
  const minute = Math.floor(Math.random() * 60);
  return `${defaultTime().slice(0, 2)}:${String(minute).padStart(2, '0')}`;
}
export function rememberTime(t) { if (/^\d{2}:\d{2}$/.test(t)) settings.save({ defaultTime: t }); }

export function toast(text, kind = 'info', ms = 6000) {
  S.toast = { text, kind, id: Math.random() };
  const id = S.toast.id;
  commit({ editor: false });
  if (ms) setTimeout(() => { if (S.toast?.id === id) { S.toast = null; commit({ editor: false }); } }, ms);
}

// ---------------------------------------------------------------- errors

export function explain(err) {
  if (err instanceof GitHubError) {
    if (err.code === 'auth') return 'GitHub did not accept the token. It may be wrong, expired, or missing the Contents permission.';
    if (err.code === 'not_found') return 'That repository was not found, or the token cannot see it. Check the name and that the token is limited to this repository.';
    if (err.code === 'network') return 'Could not reach GitHub. Check your internet connection and try again.';
    if (err.code === 'rate_limit') return 'GitHub is limiting requests right now. Wait a few minutes and try again.';
    if (err.code === 'conflict') return 'The schedule changed somewhere else while saving.';
    return `GitHub said: ${err.message}`;
  }
  return err?.message || String(err);
}

// ---------------------------------------------------------------- loading

function makeClient(owner, repo, token) {
  return new GitHubRepo({ owner, repo, token, apiBase: API_BASE });
}

export function parseRepo(text) {
  const m = /^\s*(?:https:\/\/github\.com\/)?([A-Za-z0-9][A-Za-z0-9._-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*?)(?:\.git)?\/?\s*$/.exec(text || '');
  return m ? { owner: m[1], repo: m[2] } : null;
}
export function hashRepo() {
  const m = /[#&]repo=([^&]+)/.exec(location.hash);
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return ''; }
}

/** Try to connect with the given values. Resolves true when it worked. */
export async function connect(repoText, token) {
  S.connectError = '';
  const parsed = parseRepo(repoText);
  if (!parsed) { S.connectError = 'Enter the repository as owner/name, for example your-name/posting-data.'; return false; }
  if (!token || !token.trim()) { S.connectError = 'Paste your access token.'; return false; }
  const client = makeClient(parsed.owner, parsed.repo, token.trim());
  try {
    const info = await client.getRepo();
    if (info.canPush === false) {
      S.connectError = 'This token can read the repository but not write to it. Give it the Contents "Read and write" permission.';
      return false;
    }
  } catch (e) { S.connectError = explain(e); return false; }
  settings.save({ owner: parsed.owner, repo: parsed.repo, token: token.trim() });
  Object.assign(S, { owner: parsed.owner, repo: parsed.repo, client, token: token.trim() });
  return true;
}

async function tryJson(client, path, ref) {
  const r = await client.getJson(path, ref);
  return r;
}

async function fetchRemote() {
  const c = S.client;
  const [sched, state, config, cat, thumbs] = await Promise.all([
    tryJson(c, 'schedule.json', 'main'),
    tryJson(c, 'state.json', 'main'),
    tryJson(c, 'config.json', 'main'),
    tryJson(c, 'catalog.json', 'catalog'),
    tryJson(c, 'thumbs.json', 'catalog'),
  ]);
  return { sched, state, config, cat, thumbs };
}

function readDraftStore() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch { return null; }
}
export function persistDraft() {
  try {
    if (!S.draft || !S.base || dirtyCount() === 0) localStorage.removeItem(DRAFT_KEY);
    else localStorage.setItem(DRAFT_KEY, JSON.stringify({ repo: `${S.owner}/${S.repo}`, base: S.base, sha: S.baseSha, draft: S.draft }));
  } catch { /* storage unavailable */ }
}

function safeNormalize(data, zone) {
  try { return normalize(data, zone); } catch { return null; }
}

/** Load everything; keeps unsaved edits (merging them with newer remote data). */
export async function load({ keepDraft = false } = {}) {
  S.loadError = '';
  const first = S.phase !== 'ready';
  if (first) S.phase = 'loading';
  commit();
  // Show cached catalog straight away.
  if (!S.catalog) {
    const cc = await cache.get(`catalog:${S.owner}/${S.repo}`);
    if (cc?.catalog) { S.catalog = cc.catalog; S.thumbs = cc.thumbs || {}; S.catalogMeta = cc.meta || null; }
  }
  let r;
  try { r = await fetchRemote(); } catch (e) {
    if (S.catalog) {
      S.offline = true; S.loadError = explain(e);
      if (!S.draft) { S.base = emptySchedule(FALLBACK_TZ); S.draft = S.base; }
      S.phase = 'ready'; commit(); return;
    }
    if (e instanceof GitHubError && e.code === 'auth') {
      S.phase = 'connect'; S.connectError = explain(e); commit(); return;
    }
    S.phase = 'connect'; S.connectError = explain(e); commit(); return;
  }
  S.offline = false;
  S.config = r.config?.data ?? null;
  S.state = r.state?.data ?? null;
  const zone = S.config?.timezone || FALLBACK_TZ;
  if (r.cat?.data) {
    S.catalog = r.cat.data; S.thumbs = r.thumbs?.data ?? {};
    S.catalogMeta = { generated_at: r.cat.data.generated_at, commit: r.cat.data.source?.commit };
    cache.set(`catalog:${S.owner}/${S.repo}`, { catalog: S.catalog, thumbs: S.thumbs, meta: S.catalogMeta });
  } else { S.catalog = null; S.thumbs = {}; S.catalogMeta = null; }

  const remoteDoc = r.sched ? (safeNormalize(r.sched.data, zone) ?? emptySchedule(zone)) : emptySchedule(zone);
  const remoteSha = r.sched?.sha ?? null;
  const saved = readDraftStore();
  const mine = saved && saved.repo === `${S.owner}/${S.repo}` ? saved : null;
  if ((first || keepDraft) && mine) {
    if (mine.sha === remoteSha) { S.base = remoteDoc; S.draft = mine.draft; }
    else {
      const { doc, conflicts } = merge3(mine.base, mine.draft, remoteDoc);
      S.base = remoteDoc; S.draft = doc;
      toast(conflicts.length
        ? `The schedule was changed elsewhere. Your edits were kept; ${conflicts.length} post(s) were changed in both places.`
        : 'The schedule was changed elsewhere; your unsaved edits were merged with it.', 'warn', 10000);
    }
    S.baseSha = remoteSha;
  } else if (keepDraft && S.draft && dirtyCount()) {
    const { doc } = merge3(S.base, S.draft, remoteDoc);
    S.base = remoteDoc; S.baseSha = remoteSha; S.draft = doc;
  } else {
    S.base = remoteDoc; S.baseSha = remoteSha; S.draft = remoteDoc;
  }
  persistDraft();
  S.phase = 'ready';
  commit();
  checkRuns();
}

export async function checkRuns() {
  try { S.lastRun = await S.client.latestRun(WORKFLOW, 'main'); S.canRun = !!S.lastRun; } catch { /* ignore */ }
  commit({ editor: false });
}

export async function boot() {
  const s = settings.load();
  if (s.owner && s.repo && s.token) {
    Object.assign(S, { owner: s.owner, repo: s.repo, token: s.token, client: makeClient(s.owner, s.repo, s.token) });
    await load();
  } else { S.phase = 'connect'; commit(); }
}

export function disconnect() {
  settings.save({ token: '' });
  const keep = `${S.owner}/${S.repo}`;
  Object.assign(S, { phase: 'connect', client: null, token: '', menu: false, sheet: null, editor: null, state: null, catalog: null, draft: null, base: null });
  S.connectError = ''; S.prefill = keep;
  cache.clear();
  commit();
}

// ---------------------------------------------------------------- drafting

export function setDraft(doc, opts) { S.draft = doc; persistDraft(); commit(opts); }

/** Apply fn(post) to the unfinished post; mirrors TikTok to Instagram when linked. */
export function editPost(videoId, platform, fn, opts) {
  const post = activePost(videoId, platform);
  if (!post) return;
  let doc = upsertPost(S.draft, fn(post));
  if (platform === 'tiktok' && S.mirror.get(videoId)) {
    const ig = activePost(videoId, 'instagram');
    const tt = activePost(videoId, 'tiktok') && doc.posts.find((p) => p.id === post.id);
    if (ig && tt && statusFor(ig).editable) doc = upsertPost(doc, { ...ig, at: tt.at, caption: { ...tt.caption }, mode: tt.mode });
  }
  setDraft(doc, opts);
}

/** Earliest day from tomorrow without a post on that platform. */
export function defaultDate(platform) {
  const today = datePart(nowWall(tz(), now()));
  const used = new Set((S.draft?.posts ?? []).filter((p) => p.platform === platform && !isFinished(p)).map((p) => datePart(p.at)));
  let d = addDays(today, 1);
  for (let i = 0; i < 400 && used.has(d); i++) d = addDays(d, 1);
  return d;
}

export function addPlatform(videoId, platform, at) {
  const v = videoById(videoId);
  const opts = v?.options ?? [];
  const opt = opts.find((o) => o.n === 2) || opts[0];
  const when = at || joinWall(defaultDate(platform), naturalTime());
  const post = makePost({ video: videoId, platform, at: when, option: opt?.n ?? null, text: opt?.text ?? '', mode: 'auto' }, S.draft, S.state);
  setDraft(upsertPost(S.draft, post));
  return post;
}
export function dropPlatform(videoId, platform) {
  const post = activePost(videoId, platform);
  if (post) setDraft(removePost(S.draft, post.id));
}
export { setCaption };

export function togglePause() {
  setDraft({ ...S.draft, paused: !S.draft.paused }, { editor: false });
  toast(S.draft.paused ? 'Posting paused. Press Save to apply.' : 'Posting resumed. Press Save to apply.', 'info');
}

// ---------------------------------------------------------------- saving

function collectErrors(v) {
  const out = [];
  for (const [id, issues] of v.byPost) {
    for (const i of issues) if (i.level === 'error') out.push({ id, message: i.message, video: S.draft.posts.find((p) => p.id === id)?.video, platform: S.draft.posts.find((p) => p.id === id)?.platform });
  }
  for (const g of v.general) if (g.level === 'error') out.push({ id: null, message: g.message });
  return out;
}

export function validateAll() {
  return validateDoc(S.draft, { now: now(), timeZone: tz(), catalog: S.catalog, state: S.state });
}

export async function save() {
  if (S.saving || !dirtyCount()) return;
  const v = validateAll();
  S.saveErrors = [];
  if (v.errors) { S.saveErrors = collectErrors(v); commit(); return; }
  S.saving = true; commit({ editor: false });
  const client = S.client;
  const put = async (doc, sha) => {
    const pruned = pruneFinished(doc, S.state);
    const text = serialize(pruned);
    const res = await client.putFile('schedule.json', 'main', text, diffSummary(S.base, doc).message, sha);
    return { res, pruned, text };
  };
  try {
    let out;
    let note = '';
    try { out = await put(S.draft, S.baseSha); } catch (e) {
      if (!(e instanceof GitHubError) || e.code !== 'conflict') throw e;
      const remote = await client.getJson('schedule.json', 'main');
      const remoteDoc = remote ? normalize(remote.data, tz()) : emptySchedule(tz());
      const { doc, conflicts } = merge3(S.base, S.draft, remoteDoc);
      if (conflicts.length) note = ` ${conflicts.length} post(s) were changed in both places; your version was kept.`;
      S.base = remoteDoc; S.draft = doc;
      out = await put(doc, remote?.sha ?? null);
    }
    S.base = normalize(JSON.parse(out.text), tz()); S.baseSha = out.res.sha; S.draft = S.base;
    persistDraft();
    S.saving = false;
    toast('Saved. The job picks this up within a couple of minutes.' + note, note ? 'warn' : 'good', 9000);
    pollRun(Date.now());
  } catch (e) {
    S.saving = false;
    S.saveErrors = [{ id: null, message: `Could not save: ${explain(e)} Your changes are kept here.` }];
    commit();
  }
}

let pollToken = 0;
export async function pollRun(since) {
  const my = ++pollToken;
  S.job = { text: 'Waiting for the job to start...', tone: 'info' }; commit({ editor: false });
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 15000));
    if (my !== pollToken) return;
    let run = null;
    try { run = await S.client.latestRun(WORKFLOW, 'main'); } catch { /* keep trying */ }
    if (!run) { if (i === 0) { S.job = null; commit({ editor: false }); return; } continue; }
    if (new Date(run.createdAt).getTime() < since - 90000) continue;
    if (run.status !== 'completed') S.job = { text: 'Job running', tone: 'info' };
    else {
      S.job = run.conclusion === 'success' ? { text: 'Job finished', tone: 'good' } : { text: 'Job failed: see Setup & status', tone: 'bad' };
      S.lastRun = run; commit({ editor: false });
      if (run.conclusion === 'success') refreshState();
      setTimeout(() => { if (my === pollToken) { S.job = null; commit({ editor: false }); } }, 20000);
      return;
    }
    commit({ editor: false });
  }
  S.job = null; commit({ editor: false });
}

async function refreshState() {
  try { const st = await S.client.getJson('state.json', 'main'); if (st) { S.state = st.data; commit(); } } catch { /* ignore */ }
}

export async function runNow() {
  try {
    await S.client.dispatch(WORKFLOW, 'main');
    toast('Job started. Results appear here in a minute or two.', 'good');
    pollRun(Date.now());
  } catch (e) { toast(explain(e), 'bad', 9000); }
}

// ---------------------------------------------------------------- previews

const urls = new Map();
/** Blob URL of a preview clip (cached in IndexedDB with its etag). */
export async function previewUrl(path) {
  if (urls.has(path)) return urls.get(path);
  const key = `prev:${S.owner}/${S.repo}:${path}`;
  const hit = await cache.get(key);
  let bytes = hit?.bytes;
  try {
    const r = await S.client.getRaw(path, 'catalog', { etag: hit?.etag });
    if (r && !r.notModified) { bytes = r.bytes; cache.set(key, { bytes: r.bytes, etag: r.etag }); }
    if (r === null && !bytes) throw new Error('The preview clip was not found.');
  } catch (e) { if (!bytes) throw e; }
  const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
  urls.set(path, url);
  return url;
}
