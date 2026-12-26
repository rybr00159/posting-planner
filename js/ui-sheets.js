// Modal sheets: Auto-schedule and Setup & status.
import { h, replace, icon, link, trapFocus } from './dom.js';
import {
  S, commit, now, tz, videoById, toPlanIds, setDraft, defaultTime, rememberTime, defaultDate, toast,
} from './data.js';
import { autofill, describePlan } from './autofill.js';
import { addDays, datePart, nowWall, formatWall, formatTime, zoneLabel, formatDate } from './time.js';
import { PLATFORM_NAME } from './ui-videos.js';

export function openAuto(ids) { S.autoIds = ids; S.sheet = 'auto'; commit(); }
const close = () => { S.sheet = null; commit(); };
const DAYS = [['Mon', 1], ['Tue', 2], ['Wed', 3], ['Thu', 4], ['Fri', 5], ['Sat', 6], ['Sun', 0]];

function shell(title, body, footer) {
  const closeBtn = h('button', { class: 'btn ghost iconbtn', type: 'button', 'aria-label': 'Close', onclick: close }, icon('close'));
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header', null, h('h2', null, title), closeBtn), h('div', { class: 'sb' }, body), footer ? h('footer', null, footer) : null);
  return h('div', { class: 'scrim', onclick: (e) => { if (e.target === e.currentTarget) close(); } }, sheet);
}

function autoSheet() {
  const today = datePart(nowWall(tz(), now()));
  const o = { platforms: { tiktok: true, instagram: true }, start: addDays(today, 1), times: [defaultTime()], weekdays: [0, 1, 2, 3, 4, 5, 6],
    pace: 1, ig: 'same', caption: 2, order: 'listed', mode: 'auto', seed: Math.floor(Math.random() * 1e6) + 1 };
  const numOf = (id) => videoById(id)?.number ?? 1e9;
  const ids = [...(S.autoIds && S.autoIds.length ? S.autoIds : toPlanIds())].sort((a, b) => numOf(a) - numOf(b));
  let result = null;
  const preview = h('div', { class: 'plan' }); const summary = h('p', { class: 'whenfmt', 'aria-live': 'polite' }); const skipped = h('div', { class: 'hint' });
  const addBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => {
    if (!result?.added.length) return;
    setDraft(result.doc); S.view = 'schedule'; S.sheet = null; S.selecting = false; S.selected.clear();
    toast(`Added ${result.added.length} posts to the schedule. Press Save to keep them.`, 'good');
  } }, 'Add to schedule');

  function recompute() {
    const plats = ['tiktok', 'instagram'].filter((p) => o.platforms[p]);
    const both = plats.length === 2;
    result = autofill({ videoIds: ids, platforms: plats, startDate: o.start, times: o.times, weekdays: o.weekdays, everyNDays: o.pace, order: o.order, seed: o.seed,
      captionOption: o.caption, platformOffsets: both ? { instagram: { same: 0, '2h': 120, next: 1440 }[o.ig] } : {}, mode: o.mode,
      doc: S.draft, state: S.state, catalog: S.catalog, timeZone: tz(), now: now() });
    const c = { now: now(), timeZone: tz() };
    const byVideo = new Map();
    for (const p of result.added) { const k = `${p.video}|${p.at}`; if (!byVideo.has(k)) byVideo.set(k, []); byVideo.get(k).push(p); }
    const rows = [...result.added].sort((a, b) => a.at.localeCompare(b.at));
    replace(preview, rows.map((p) => { const v = videoById(p.video); return h('div', null, h('span', null, `${formatWall(p.at, c)}`), h('span', null, `#${v?.number ?? ''} ${v?.title ?? p.video} · ${PLATFORM_NAME[p.platform]}`)); }));
    preview.classList.toggle('hidden', !rows.length);
    summary.textContent = describePlan(result.added, c);
    replace(skipped, result.skipped.length ? [h('strong', null, `Skipped (${result.skipped.length}):`), ...result.skipped.slice(0, 30).map((s) => h('div', null, `${videoById(s.video)?.title ?? s.video}${s.platform ? ` (${PLATFORM_NAME[s.platform]})` : ''}: ${s.reason}`))] : []);
    addBtn.disabled = !result.added.length;
  }
  const upd = (fn) => (e) => { fn(e); recompute(); };

  const platBoxes = ['tiktok', 'instagram'].map((p) => { const i = h('input', { type: 'checkbox', checked: o.platforms[p], onchange: upd(() => { o.platforms[p] = i.checked; igSel.disabled = !(o.platforms.tiktok && o.platforms.instagram); }) }); return h('label', { class: 'check' }, i, PLATFORM_NAME[p]); });
  const start = h('input', { type: 'date', value: o.start, 'aria-label': 'Start date', onchange: upd(() => { if (start.value) o.start = start.value; }) });
  const timesBox = h('div', { class: 'pillrow' }); const newTime = h('input', { type: 'time', value: defaultTime(), 'aria-label': 'New post time' });
  function drawTimes() {
    replace(timesBox, o.times.map((t) => h('span', { class: 'tchip' }, h('span', null, formatTime(t)), h('button', { type: 'button', 'aria-label': `Remove ${formatTime(t)}`, onclick: () => { o.times = o.times.filter((x) => x !== t); drawTimes(); recompute(); } }, icon('close', 16)))));
  }
  const addTime = h('button', { class: 'btn', type: 'button', onclick: () => { if (newTime.value && !o.times.includes(newTime.value)) { o.times = [...o.times, newTime.value].sort(); rememberTime(newTime.value); drawTimes(); recompute(); } } }, 'Add time');
  const days = DAYS.map(([l, n]) => { const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'true', onclick: () => { o.weekdays = o.weekdays.includes(n) ? o.weekdays.filter((x) => x !== n) : [...o.weekdays, n]; b.setAttribute('aria-pressed', String(o.weekdays.includes(n))); recompute(); } }, l); return b; });
  const sel = (label, opts, key, parse = (x) => x) => { const s = h('select', { 'aria-label': label, onchange: upd(() => { o[key] = parse(s.value); }) }, opts.map(([v, l]) => h('option', { value: v, selected: String(o[key]) === String(v) }, l))); return h('label', { class: 'field' }, label, s); };
  const igSel = h('select', { 'aria-label': 'Instagram timing', onchange: upd(() => { o.ig = igSel.value; }) }, [['same', 'Same time as TikTok'], ['2h', '2 hours later'], ['next', 'Next day']].map(([v, l]) => h('option', { value: v }, l)));
  const capSel = sel('Caption', [1, 2, 3, 4, 5].map((n) => [n, n === 1 ? 'Option 1 (very short)' : `Option ${n}`]), 'caption', Number);
  const body = [
    h('p', { class: 'muted' }, `${ids.length} video${ids.length === 1 ? '' : 's'} will be planned.`),
    h('fieldset', null, h('legend', null, 'Platforms'), platBoxes),
    h('label', { class: 'field' }, 'Start date', start),
    h('fieldset', null, h('legend', null, 'Post times'), timesBox, h('div', { class: 'inline' }, newTime, addTime)),
    h('fieldset', null, h('legend', null, 'Days of the week'), h('div', { class: 'pillrow' }, days)),
    sel('Pace', [[1, 'Every day'], [2, 'Every 2 days'], [3, 'Every 3 days'], [7, 'Weekly']], 'pace', Number),
    h('label', { class: 'field' }, 'Instagram timing', igSel),
    capSel,
    sel('Order', [['listed', 'By number'], ['mix', 'Mix types'], ['shuffle', 'Shuffle']], 'order'),
    sel('Mode', [['auto', 'Publish automatically'], ['remind', 'Remind me']], 'mode'),
    h('h3', null, 'Preview'), summary, preview, skipped,
  ];
  drawTimes(); recompute();
  return shell('Auto-schedule', body, [h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), addBtn]);
}

function setupSheet() {
  const st = S.state; const c = { now: now(), timeZone: tz() };
  const checks = st?.setup?.checks || [];
  const ch = st?.buffer?.channels || {};
  const q = st?.buffer?.quota;
  const run = S.lastRun;
  const repoUrl = `https://github.com/${S.owner}/${S.repo}`;
  const body = [
    !st ? h('p', null, 'The posting job has not run yet. It runs every hour once it is set up; if you just finished setting up, run it from the menu (Run job now) or from the Actions page.') : null,
    checks.length ? h('div', { class: 'checks' }, checks.map((k) => h('div', { class: 'c' }, h('span', { class: k.ok ? 'tone-good' : 'tone-bad', 'aria-label': k.ok ? 'passed' : 'failed' }, icon(k.ok ? 'check' : 'cross', 18)), h('span', null, h('strong', null, k.name), k.detail ? ` ${k.detail}` : '')))) : null,
    h('dl', { class: 'kv' },
      h('dt', null, 'Buffer channels'), h('dd', null, Object.keys(ch).length ? Object.entries(ch).map(([k, x]) => `${PLATFORM_NAME[k] || k}: ${x.name || x.id}`).join(', ') : 'none found'),
      q ? [h('dt', null, 'API quota'), h('dd', null, [q.day ? `${q.day.remaining} of ${q.day.limit} left today` : null, q.month ? `${q.month.remaining} of ${q.month.limit} this month` : null].filter(Boolean).join(', '))] : null,
      h('dt', null, 'Catalog'), h('dd', null, S.catalogMeta?.generated_at ? `built ${S.catalogMeta.generated_at}${S.catalogMeta.commit ? ` from ${String(S.catalogMeta.commit).slice(0, 7)}` : ''}` : 'not available'),
      h('dt', null, 'Last job run'), h('dd', null, run ? `${run.status}${run.conclusion ? ` (${run.conclusion})` : ''}, ${run.updatedAt}` : 'unknown'),
      h('dt', null, 'Time zone'), h('dd', null, `${tz()} (${zoneLabel(tz(), now())})`),
      st?.updated_at ? [h('dt', null, 'State updated'), h('dd', null, st.updated_at)] : null),
    h('div', { class: 'pillrow' },
      link(repoUrl, 'Repository'), link(`${repoUrl}/actions`, 'Actions'), link('https://buffer.com', 'buffer.com')),
    h('button', { class: 'btn', type: 'button', onclick: async () => { const { disconnect } = await import('./data.js'); S.sheet = null; disconnect(); } }, 'Disconnect (forget the token on this device)'),
  ];
  return shell('Setup & status', body, null);
}

export function mountSheets() {
  const el = h('div');
  let shown = null; let untrap = null; let opener = null;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.sheet) { e.stopPropagation(); close(); } }, true);
  function update() {
    if (S.sheet === shown && (S.sheet !== 'setup')) return;
    if (S.sheet === 'setup' && shown === 'setup') { replace(el, setupSheet()); return; }
    if (untrap) { untrap(); untrap = null; }
    if (!S.sheet) { replace(el); shown = null; opener?.focus?.(); opener = null; return; }
    if (!shown) opener = document.activeElement;
    shown = S.sheet;
    replace(el, S.sheet === 'auto' ? autoSheet() : setupSheet());
    untrap = trapFocus(el);
    (el.querySelector('.sheet header button'))?.focus();
  }
  return { el, update };
}
