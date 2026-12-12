import { h, icon } from './dom.js';
import { S, commit, filteredVideos, filterCounts, statusFor, activePost, finishedPost, historyOf, isDirtyPost, wasPosted, toPlanIds, now, tz } from './data.js';
import { PLATFORMS } from './limits.js';
import { formatDate, utcToWall, datePart } from './time.js';

export const PLATFORM_NAME = { tiktok: 'TikTok', instagram: 'Instagram' };
const FILTERS = [['all', 'All'], ['plan', 'To plan'], ['scheduled', 'Scheduled'], ['posted', 'Posted'], ['attention', 'Needs attention']];
const GROUPS = [['all', 'All types'], ['reading', 'Reading'], ['writing', 'Writing'], ['book', 'Book'], ['author', 'Author'], ['other', 'Other']];

export function fmtDur(s) { if (!(s >= 0)) return ''; const m = Math.floor(s / 60); const r = Math.round(s % 60); return `${m}:${String(r).padStart(2, '0')}`; }

/** One compact line per platform for a video: {text, tone, dirty}. */
export function platformLine(v, pl) {
  const post = activePost(v.id, pl);
  if (post) { const st = statusFor(post); return { text: st.label, tone: st.tone, dirty: isDirtyPost(post) }; }
  const last = historyOf(v.id).find((x) => x.platform === pl && (x.status === 'posted' || x.status === 'reminded'));
  if (last) {
    const d = last.at ? formatDate(datePart(utcToWall(last.at, tz())), { now: now(), timeZone: tz() }) : '';
    return { text: `${last.status === 'posted' ? 'Posted' : 'Reminded'} ${d}`.trim(), tone: 'good', dirty: false };
  }
  return { text: 'not planned', tone: 'muted', dirty: false };
}

export function mountVideos(openAuto) {
  const chipEls = new Map();
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Filter videos' });
  for (const [k, label] of FILTERS) {
    const n = h('span', { class: 'n' });
    const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false', onclick: () => { S.filter = k; commit({ editor: false }); } }, label, n);
    chipEls.set(k, { b, n }); chips.append(b);
  }
  const group = h('select', { 'aria-label': 'Type', onchange: () => { S.group = group.value; commit({ editor: false }); } }, GROUPS.map(([k, l]) => h('option', { value: k }, l)));
  const search = h('input', { type: 'search', 'aria-label': 'Search by number or title', placeholder: 'Number or title', autocomplete: 'off', oninput: () => { S.q = search.value; commit({ editor: false }); } });
  const selBtn = h('button', { class: 'btn', type: 'button', 'aria-pressed': 'false', onclick: () => { S.selecting = !S.selecting; if (!S.selecting) S.selected.clear(); commit({ editor: false }); } }, 'Select');
  const grid = h('div', { class: 'grid' });
  const empty = h('div', { class: 'empty hidden' });
  const count = h('span', { class: 'count' });
  const allBtn = h('button', { class: 'btn', type: 'button', onclick: () => { for (const v of filteredVideos()) S.selected.add(v.id); commit({ editor: false }); } }, 'Select all shown');
  const autoBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => openAuto(S.selected.size ? [...S.selected] : null) }, 'Auto-schedule');
  const clearBtn = h('button', { class: 'btn', type: 'button', onclick: () => { S.selected.clear(); commit({ editor: false }); } }, 'Clear');
  const selbar = h('div', { class: 'selbar hidden' }, count, allBtn, autoBtn, clearBtn);
  const el = h('div', null, h('div', { class: 'toolbar' }, chips, h('div', { class: 'toolrow' }, group, search, selBtn)), grid, empty, selbar);

  const cards = new Map();
  function card(v) {
    let c = cards.get(v.id);
    if (c) return c;
    const lines = PLATFORMS.map(() => ({ dot: h('span', { class: 'dirty-dot hidden', title: 'Unsaved change' }), t: h('span', { class: 'pt' }) }));
    const box = h('span', { class: 'selbox hidden' }, icon('check', 16));
    const thumb = h('span', { class: 'thumb' }, S.thumbs[v.id] ? h('img', { src: S.thumbs[v.id], alt: '', loading: 'lazy', decoding: 'async' }) : null,
      h('span', { class: 'badge num' }, `#${v.number}`), v.duration ? h('span', { class: 'badge dur' }, fmtDur(v.duration)) : null);
    const sub = [v.duration ? fmtDur(v.duration) : null, v.group ? v.group[0].toUpperCase() + v.group.slice(1) : null].filter(Boolean).join(' \u00b7 ');
    const meta = h('span', { class: 'meta' }, h('span', { class: 'title' }, v.title), sub ? h('span', { class: 'sub' }, sub) : null,
      PLATFORMS.map((pl, i) => h('span', { class: 'pline' }, h('span', { class: 'pl' }, PLATFORM_NAME[pl]), lines[i].t, lines[i].dot)));
    const b = h('button', { class: 'card', type: 'button', onclick: () => {
      if (S.selecting) { if (S.selected.has(v.id)) S.selected.delete(v.id); else S.selected.add(v.id); commit({ editor: false }); }
      else { S.editor = v.id; commit(); }
    } }, thumb, meta, box);
    c = { b, lines, box };
    cards.set(v.id, c);
    return c;
  }

  function update() {
    el.classList.toggle('hidden', S.view !== 'videos');
    if (S.view !== 'videos') return;
    const counts = filterCounts();
    for (const [k, { b, n }] of chipEls) { b.setAttribute('aria-pressed', String(S.filter === k)); n.textContent = counts[k]; }
    if (group.value !== S.group) group.value = S.group;
    if (search.value !== S.q) search.value = S.q;
    selBtn.setAttribute('aria-pressed', String(S.selecting)); selBtn.textContent = S.selecting ? 'Done' : 'Select';
    const list = filteredVideos();
    const keep = new Set(list.map((v) => v.id));
    for (const [id, c] of cards) if (!keep.has(id) && c.b.parentNode === grid) c.b.remove();
    list.forEach((v, i) => {
      const c = card(v);
      PLATFORMS.forEach((pl, k) => {
        const ln = platformLine(v, pl);
        const l = c.lines[k];
        if (l.t.textContent !== ln.text) l.t.textContent = ln.text;
        l.t.className = `pt tone-${ln.tone}`;
        l.dot.classList.toggle('hidden', !ln.dirty);
      });
      const sel = S.selected.has(v.id);
      c.b.classList.toggle('sel', sel); c.b.classList.toggle('active', S.editor === v.id);
      c.box.classList.toggle('hidden', !S.selecting);
      c.box.firstChild.style.visibility = sel ? 'visible' : 'hidden';
      c.b.setAttribute('aria-label', `#${v.number} ${v.title}${S.selecting ? (sel ? ', selected' : ', not selected') : ''}`);
      if (grid.children[i] !== c.b) grid.insertBefore(c.b, grid.children[i] || null);
    });
    empty.classList.toggle('hidden', list.length > 0);
    if (!list.length) {
      const kids = [h('p', null, S.catalog ? 'No videos match these filters.' : 'The video catalog is not available yet.')];
      if (S.catalog && (S.filter !== 'all' || S.q || S.group !== 'all')) kids.push(h('button', { class: 'btn', type: 'button', onclick: () => { S.filter = 'all'; S.q = ''; S.group = 'all'; commit({ editor: false }); } }, 'Clear filters'));
      empty.replaceChildren(...kids);
    }
    grid.classList.toggle('selecting', S.selecting);
    selbar.classList.toggle('hidden', !S.selecting);
    count.textContent = `${S.selected.size} selected`;
    autoBtn.textContent = S.selected.size ? `Auto-schedule ${S.selected.size}` : 'Auto-schedule'; autoBtn.disabled = !S.selected.size;
  }
  return { el, update };
}
