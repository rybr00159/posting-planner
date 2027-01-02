import { h, replace, icon, trapFocus } from './dom.js';
import { S, commit, health, dirtyCount, save, load, togglePause, runNow, disconnect, toast as _t, videoById, statusFor } from './data.js';

export function mountFrame() {
  // top bar
  const pill = h('button', { class: 'pill', type: 'button', onclick: () => { S.sheet = 'setup'; commit(); } });
  const unsaved = h('span', { class: 'unsaved', 'aria-live': 'polite' });
  const saveBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => save() }, 'Save');
  const menuBtn = h('button', { class: 'btn iconbtn', type: 'button', 'aria-label': 'Menu', 'aria-haspopup': 'true', 'aria-expanded': 'false', onclick: (e) => { e.stopPropagation(); S.menu = !S.menu; commit({ editor: false }); } }, icon('more'));
  const top = h('div', { class: 'topbar' }, h('h1', null, h('span', { class: 'full' }, 'Posting planner'), h('span', { class: 'short' }, 'Planner')), pill, unsaved, saveBtn, menuBtn);
  const jobbar = h('div', { class: 'jobbar', role: 'status' });
  const tabV = h('button', { class: 'tab', role: 'tab', type: 'button', onclick: () => { S.view = 'videos'; commit({ editor: false }); } }, 'Videos');
  const tabS = h('button', { class: 'tab', role: 'tab', type: 'button', onclick: () => { S.view = 'schedule'; commit({ editor: false }); } }, 'Schedule');
  const tabs = h('div', { class: 'tabs', role: 'tablist' }, tabV, tabS);
  const banners = h('div', { class: 'banners' });
  const menu = h('div', { class: 'menu', role: 'menu' });
  const toastEl = h('div', { class: 'toast hidden', role: 'status' });
  const el = h('div', null, top, jobbar, tabs, banners, menu, toastEl);
  let untrap = null;
  let menuOpen = false;

  const item = (label, fn) => h('button', { role: 'menuitem', type: 'button', onclick: () => { S.menu = false; commit({ editor: false }); fn(); } }, label);
  document.addEventListener('click', (e) => { if (S.menu && !menu.contains(e.target)) { S.menu = false; commit({ editor: false }); } });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && S.menu) { S.menu = false; commit({ editor: false }); menuBtn.focus(); }
  });

  function bannerList() {
    const out = [];
    const mk = (tone, ...kids) => out.push(h('div', { class: `banner ${tone}`, role: tone === 'bad' ? 'alert' : null }, ...kids));
    if (S.loadError) mk('warn', h('strong', null, 'Working offline.'), h('span', null, `${S.loadError} Showing what was loaded earlier.`));
    if (S.saveErrors.length) {
      mk('bad', h('strong', null, 'Fix these before saving'),
        h('ul', null, S.saveErrors.map((e) => {
          const v = e.video && videoById(e.video);
          return h('li', null, v ? h('button', { class: 'linkbtn', type: 'button', onclick: () => { S.editor = e.video; commit(); } }, `${e.platform === 'tiktok' ? 'TikTok' : 'Instagram'} · #${v.number} ${v.title}`) : null, v ? ': ' : '', e.message);
        })),
        h('button', { class: 'linkbtn', type: 'button', onclick: () => { S.saveErrors = []; commit({ editor: false }); } }, 'Dismiss'));
    }
    const st = S.state;
    if (!st) mk('warn', h('strong', null, 'Setup not complete.'), h('span', null, 'The posting job has not run yet, so nothing will post. Open Setup & status for details.'));
    else if (st.setup && st.setup.ok === false) {
      const bad = (st.setup.checks || []).filter((c) => !c.ok);
      mk('warn', h('strong', null, 'Setup not complete'),
        bad.length ? h('ul', null, bad.map((c) => h('li', null, `${c.name}: ${c.detail || 'failed'}`))) : (st.setup.problems || []).length ? h('ul', null, st.setup.problems.map((p) => h('li', null, String(p)))) : null);
    }
    if (S.draft?.paused) mk('muted', h('strong', null, 'Posting is paused.'), h('span', null, 'Nothing is handed to Buffer until you resume.'));
    if (S.phase === 'ready' && !S.catalog) mk('warn', h('strong', null, 'No video catalog yet.'), h('span', null, 'The job builds it on its first successful run. Use Run job now from the menu, or wait for the next hourly run.'));
    return out;
  }

  function update() {
    el.classList.toggle('hidden', S.phase === 'connect');
    if (S.phase === 'connect') return;
    const hl = health();
    pill.className = `pill ${hl.tone}`; pill.textContent = hl.label;
    pill.setAttribute('aria-label', `Status: ${hl.label}. Open details`);
    const n = dirtyCount();
    unsaved.textContent = n ? `${n} unsaved` : '';
    saveBtn.disabled = !n || S.saving;
    saveBtn.textContent = S.saving ? 'Saving...' : n ? `Save (${n})` : 'Save';
    tabV.setAttribute('aria-selected', String(S.view === 'videos')); tabS.setAttribute('aria-selected', String(S.view === 'schedule'));
    jobbar.classList.toggle('hidden', !S.job); jobbar.textContent = S.job ? S.job.text : ''; if (S.job) jobbar.className = `jobbar tone-${S.job.tone}`;
    replace(banners, bannerList()); banners.classList.toggle('hidden', !banners.childNodes.length);
    menu.classList.toggle('hidden', !S.menu);
    menuBtn.setAttribute('aria-expanded', String(S.menu));
    if (S.menu && !menuOpen) {
      menuOpen = true;
      replace(menu,
        item('Refresh', () => load({ keepDraft: true })),
        S.canRun ? item('Run job now', runNow) : null,
        item(S.draft?.paused ? 'Resume posting' : 'Pause posting', togglePause),
        item('Setup & status', () => { S.sheet = 'setup'; commit(); }),
        item('Disconnect', disconnect));
      untrap = trapFocus(menu); menu.querySelector('button')?.focus();
    } else if (!S.menu && menuOpen) { menuOpen = false; if (untrap) { untrap(); untrap = null; } }
    toastEl.classList.toggle('hidden', !S.toast);
    if (S.toast) { toastEl.textContent = S.toast.text; toastEl.className = `toast ${S.toast.kind === 'bad' ? 'bad' : ''}`; }
  }
  return { el, update };
}
