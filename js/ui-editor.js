// The video editor: a full-screen panel on phones, a side panel on wide screens.
import { h, replace, icon, link, copyNow } from './dom.js';
import { settings } from './store.js';
import {
  S, commit, now, tz, videoById, videos, filteredVideos, activePost, statusFor, entryOf, historyOf,
  editPost, isDirtyPost, isFinished, wasPosted, addPlatform, dropPlatform, setCaption, rememberTime, toast, previewUrl, explain,
} from './data.js';
import { ASK_MAX, askPrompt, askUrl, momentText, parseChat } from './ask.js';
import { PLATFORMS, CAPTION_LIMITS, captionUnits, hashtags } from './limits.js';
import { validatePost, captionState } from './schedule.js';
import { datePart, timePart, joinWall, formatWall, relative, wallToUtc, isValidWall, formatDate, utcToWall, zoneLabel } from './time.js';
import { PLATFORM_NAME, fmtDur } from './ui-videos.js';

const players = new Map();
let current = null; // {id, sections, scroll}

export function stepVideo(dir) {
  let list = filteredVideos();
  let i = list.findIndex((v) => v.id === S.editor);
  if (i < 0) { list = videos(); i = list.findIndex((v) => v.id === S.editor); }
  const next = list[i + dir];
  if (next) { S.editor = next.id; commit(); }
}

function player(v) {
  let p = players.get(v.id);
  if (p) return p;
  const poster = S.thumbs[v.id];
  const img = poster ? h('img', { src: poster, alt: `Thumbnail of ${v.title}` }) : null;
  const msg = h('span', { class: 'lowres' }, 'low-res preview');
  const btn = h('button', { class: 'playbtn', type: 'button', 'aria-label': 'Play preview' }, icon('play', 26));
  const box = h('div', { class: 'player' }, img, msg, btn);
  p = { box, video: null, onmove: null };
  btn.addEventListener('click', async () => {
    if (!v.preview) { toast('This video has no preview clip.', 'warn'); return; }
    btn.disabled = true;
    try {
      const url = await previewUrl(v.preview);
      const vid = h('video', { src: url, controls: true, playsinline: true, loop: true, poster: poster || null, preload: 'auto', 'aria-label': `Preview of ${v.title}` });
      for (const ev of ['play', 'pause', 'seeked']) vid.addEventListener(ev, () => p.onmove?.());
      p.video = vid; img?.remove(); btn.remove(); box.prepend(vid);
      vid.play().catch(() => {});
    } catch (e) { btn.disabled = false; toast(`Could not load the preview: ${explain(e)}`, 'bad'); }
  });
  players.set(v.id, p);
  return p;
}

/** Seconds into the video when the preview is paused somewhere past the start, else null. */
function pausedAt(videoId) {
  const vid = players.get(videoId)?.video;
  return vid && vid.paused && vid.currentTime > 0.05 ? vid.currentTime : null;
}

const askBoxes = new Map();
/** "Ask Claude to change this video". Kept per video so typed text survives re-renders. */
function askBox(v) {
  const known = askBoxes.get(v.id);
  if (known) { known.patch(); return known.el; }

  // What is really going to be posted: the saved schedule, not unsaved edits.
  const saved = () => (S.base?.posts ?? []).filter((p) => p.video === v.id && !isFinished(p) && isValidWall(p.at) && wallToUtc(p.at, tz()) > now());
  const videoRepo = () => S.config?.source?.repo || S.catalog?.source?.repo || '';
  const prompt = () => askPrompt({
    video: v, request: ta.value, moment: pausedAt(v.id),
    scheduled: saved().map((p) => `${PLATFORM_NAME[p.platform]}, ${formatWall(p.at)}`),
    posted: PLATFORMS.filter((pl) => wasPosted(v.id, pl)).map((pl) => PLATFORM_NAME[pl]),
    ref: S.config?.source?.ref, videosDir: S.config?.source?.videos_dir,
    zone: zoneLabel(tz(), now()),
  });
  const ready = (e) => {
    if (ta.value.trim()) return true;
    e.preventDefault(); toast('Type what Claude should change first.', 'warn'); ta.focus();
    return false;
  };

  const ta = h('textarea', { rows: 1, maxlength: ASK_MAX, 'aria-label': 'What should Claude change in this video?', placeholder: 'Ask Claude to change this video\u2026', oninput: () => patch() });
  ta.dataset.fk = 'ask-text';
  const chat = () => parseChat(settings.load().claudeChat);     // one chat to reuse, if the author set one
  const tab = { target: '_blank', rel: 'noopener noreferrer' };  // real links: popup blockers leave them alone
  const go = h('a', { class: 'btn primary', ...tab, onclick: (e) => {
    if (!ready(e)) return;
    patch();
    // An existing chat can't be given a prompt through its address, so it goes by the clipboard.
    if (chat()) {
      if (copyNow(prompt())) toast('Request copied. Paste it into your chat and send.', 'good');
      else { e.preventDefault(); toast('This browser did not allow copying. Use New chat instead.', 'bad'); }
    }
  } });
  const fresh = h('a', { class: 'btn', ...tab, onclick: (e) => { if (ready(e)) patch(); } }, 'New chat');
  const copy = h('button', { class: 'btn', type: 'button', onclick: (e) => {
    if (!ready(e)) return;
    if (copyNow(prompt())) toast('Prompt copied. Paste it into a Claude Code session.', 'good');
    else toast('This browser did not allow copying.', 'bad');
  } }, 'Copy prompt');
  const pick = h('button', { class: 'linkbtn', type: 'button', 'aria-expanded': 'false', onclick: () => {
    chatIn.value = chat() || ''; const open = field.classList.toggle('hidden') === false;
    pick.setAttribute('aria-expanded', String(open)); if (open) chatIn.focus();
  } });
  const chatIn = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'https://claude.ai/code/session_\u2026', 'aria-label': 'Address of the chat to reuse' });
  const save = () => {
    const typed = chatIn.value.trim(); const url = parseChat(typed);
    if (typed && !url) { toast('That is not the address of a Claude Code chat. Open the chat on claude.ai and copy its address.', 'warn', 9000); chatIn.focus(); return; }
    settings.save({ claudeChat: url || '' });
    field.classList.add('hidden'); pick.setAttribute('aria-expanded', 'false'); patch(); ta.focus();
    toast(url ? 'Requests will go to that chat.' : 'Requests will open a new chat.', 'good');
  };
  chatIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
  const field = h('div', { class: 'ask-chat hidden' }, chatIn, h('button', { class: 'btn', type: 'button', onclick: save }, 'Save'),
    h('p', { class: 'hint' }, 'Open the chat on claude.ai and paste its address here. It already has the videos, so it starts faster. Leave this empty to open a new chat each time.'));
  const about = h('p', { class: 'hint' });
  const soon = h('p', { class: 'hint tone-warn' });
  const el = h('section', { class: 'ask', 'aria-label': 'Ask Claude' }, ta, h('div', { class: 'ask-more' }, h('div', { class: 'pillrow' }, go, fresh, copy), about, soon, h('div', null, pick), field));

  function patch() {
    el.classList.toggle('open', !!ta.value.trim());
    const mine = chat(); const newChat = askUrl(prompt(), [videoRepo()]);
    go.textContent = mine ? 'Copy and open my chat' : 'Open in Claude';
    go.href = mine || newChat; fresh.href = newChat;
    fresh.classList.toggle('hidden', !mine); copy.classList.toggle('hidden', !!mine);
    pick.textContent = mine ? 'Change or stop using this chat' : 'Reuse one chat instead';
    const after = 'Once your changes are merged, use Run job now to bring them in here and into scheduled posts.';
    const at = pausedAt(v.id); const what = `this video${at === null ? '' : `, paused at ${momentText(at)},`}`;
    about.textContent = mine ? `Copies your request with ${what} and opens your chat. Paste it there and send. ${after}`
      : `Opens Claude in a new tab with ${what} filled in. Press send there to start. ${after}`;
    const next = saved().map((p) => wallToUtc(p.at, tz())).sort((a, b) => a - b)[0];
    const close = next && next - now() < 2 * 3600e3;
    soon.textContent = close ? `This video goes out ${relative(now(), next)}. A change may not be ready in time: move the post later first if it matters.` : '';
    soon.classList.toggle('hidden', !close);
  }
  player(v).onmove = patch;
  askBoxes.set(v.id, { el, patch });
  patch();
  return el;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function toggleTag(text, tag) {
  const re = new RegExp(`(^|\\s)${esc(tag)}(?![\\p{L}\\p{N}_])`, 'giu');
  if (re.test(text)) return text.replace(re, '$1').replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+/gm, '').trim();
  const t = text.replace(/\s+$/, '');
  if (!t) return tag;
  const last = t.split('\n').pop().trim();
  return last && last.split(/\s+/).every((w) => w.startsWith('#')) ? `${t} ${tag}` : `${t}\n${tag}`;
}

function whenText(post) {
  if (!isValidWall(post.at)) return '';
  const c = { now: now(), timeZone: tz() };
  return `${formatWall(post.at, c)} · ${relative(c.now, wallToUtc(post.at, tz()))}`;
}

function platformSection(v, pl) {
  const name = PLATFORM_NAME[pl];
  const fk = (el, k) => { el.dataset.fk = `${pl}-${k}`; return el; };
  const post = () => activePost(v.id, pl);
  const edit = (fn, opts) => editPost(v.id, pl, fn, opts);
  const mirrored = () => pl === 'instagram' && S.mirror.get(v.id) && !!activePost(v.id, 'tiktok');
  const p0 = post();
  const root = h('section', { class: 'section', 'aria-label': name });
  const patches = [];

  const sw = fk(h('input', { type: 'checkbox', role: 'switch', checked: !!p0, onchange: () => {
    if (sw.checked) {
      // Most videos go to both platforms, so switching one on switches the other on too
      // (unless it is already planned or was already posted there). Switching one off only
      // affects that one.
      const other = pl === 'tiktok' ? 'instagram' : 'tiktok';
      const both = !activePost(v.id, other) && !wasPosted(v.id, other);
      if (both && pl === 'instagram') addPlatform(v.id, 'tiktok');
      addPlatform(v.id, pl);
      if (both && pl === 'tiktok') addPlatform(v.id, 'instagram');
      const tt = activePost(v.id, 'tiktok');
      if (tt && (pl === 'instagram' || both)) {
        S.mirror.set(v.id, true);
        editPost(v.id, 'instagram', (p) => ({ ...p, at: tt.at, caption: { ...tt.caption }, mode: tt.mode }));
      }
    } else { dropPlatform(v.id, pl); if (pl === 'tiktok') S.mirror.set(v.id, false); }
  } }), 'switch');
  root.append(h('header', null, h('h3', null, name), h('label', { class: 'switch' }, sw, h('span', { class: 'track' }), h('span', null, `Post to ${name}`))));
  if (!p0) {
    const last = historyOf(v.id).find((x) => x.platform === pl);
    root.append(h('p', { class: 'hint' }, last ? `Posted before. Switch on to post it again.` : `Not planned for ${name}.`));
    return { el: root, patch() {} };
  }
  const st0 = statusFor(p0);
  const ro = !st0.editable;
  const statusEl = h('p', { class: 'status' });
  const hintEl = h('p', { class: 'hint' });
  const issuesEl = h('ul', { class: 'issues' });

  // mirror checkbox (Instagram)
  let mirrorBox = null;
  if (pl === 'instagram' && activePost(v.id, 'tiktok')) {
    mirrorBox = fk(h('input', { type: 'checkbox', checked: !!S.mirror.get(v.id), onchange: () => {
      S.mirror.set(v.id, mirrorBox.checked);
      const tt = activePost(v.id, 'tiktok');
      if (mirrorBox.checked && tt) edit((p) => ({ ...p, at: tt.at, caption: { ...tt.caption }, mode: tt.mode }));
      else commit();
    } }), 'mirror');
    root.append(h('label', { class: 'check' }, mirrorBox, 'Same time and caption as TikTok'));
  }
  const mirrorSummary = h('p', { class: 'hint' });
  const detail = h('div', { class: 'stack' });

  // when
  const date = fk(h('input', { type: 'date', 'aria-label': `${name} date`, value: datePart(p0.at) || '', disabled: ro, onchange: () => {
    if (!date.value) return; edit((p) => ({ ...p, at: joinWall(date.value, timePart(p.at) || '19:00') })); } }), 'date');
  const time = fk(h('input', { type: 'time', 'aria-label': `${name} time`, value: timePart(p0.at) || '', disabled: ro, onchange: () => {
    if (!time.value) return; rememberTime(time.value); edit((p) => ({ ...p, at: joinWall(datePart(p.at) || datePart(new Date().toISOString()), time.value) })); } }), 'time');
  const fmt = h('p', { class: 'whenfmt' });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'How to post' },
    ...[['auto', 'Publish automatically'], ['remind', 'Remind me']].map(([m, l]) => fk(h('button', { type: 'button', disabled: ro, 'data-m': m, onclick: () => edit((p) => ({ ...p, mode: m })) }, l), `mode-${m}`)));

  // caption
  const cards = (v.options || []).map((o) => {
    const b = fk(h('button', { class: 'opt', type: 'button', disabled: ro, onclick: () => edit((p) => setCaption(p, { option: o.n, catalogVideo: v })) },
      h('span', { class: 'oh' }, `Option ${o.n}${o.label ? ` · ${o.label}` : ''}`), h('span', { class: 'ot' }, o.text)), `opt-${o.n}`);
    b.dataset.n = o.n; return b;
  });
  const ta = fk(h('textarea', { 'aria-label': `${name} caption`, rows: 6, disabled: ro, value: captionState(p0, v).text,
    oninput: () => { edit((p) => setCaption(p, { text: ta.value, catalogVideo: v }), { editor: false }); patchAll(); } }), 'caption');
  const counter = h('span', null); const tagCount = h('span', null);
  const capState = h('span', null); const reset = h('button', { class: 'linkbtn', type: 'button', onclick: () => { const cs = captionState(post(), v); if (cs.basedOn) { edit((p) => setCaption(p, { option: cs.basedOn, catalogVideo: v })); ta.value = captionState(post(), v).text; } } });
  const allTags = [];
  const addTags = (t) => { for (const x of hashtags(t)) if (!allTags.some((y) => y.toLowerCase() === x.toLowerCase())) allTags.push(x); };
  (v.options || []).forEach((o) => addTags(o.text)); addTags(p0.caption?.text);
  const tagBtns = allTags.map((t) => fk(h('button', { class: 'tag', type: 'button', disabled: ro, onclick: () => { edit((p) => setCaption(p, { text: toggleTag(captionState(p, v).text, t), catalogVideo: v }), { editor: false }); ta.value = captionState(post(), v).text; patchAll(); } }, t), `tag-${t}`));

  // more options
  const cover = fk(h('input', { type: 'number', min: 0, step: 0.1, 'aria-label': 'Cover frame in seconds', value: p0.cover_at ?? '', disabled: ro, onchange: () => edit((p) => ({ ...p, cover_at: cover.value === '' ? null : Math.max(0, Number(cover.value)) })) }), 'cover');
  const useFrame = h('button', { class: 'btn', type: 'button', disabled: ro, onclick: () => {
    const pv = players.get(v.id)?.video;
    if (!pv || !(pv.currentTime > 0)) { toast('Play the preview and pause on the frame you want first.', 'info'); return; }
    edit((p) => ({ ...p, cover_at: Math.round(pv.currentTime * 10) / 10 }));
  } }, 'Use the current preview frame');
  const ai = fk(h('input', { type: 'checkbox', checked: !!p0.ai_label, disabled: ro, onchange: () => edit((p) => ({ ...p, ai_label: ai.checked })) }), 'ai');
  const more = h('details', { class: 'more', open: S.moreOpen ? true : null, ontoggle: (e) => { S.moreOpen = e.target.open; } }, h('summary', null, 'More options'),
    h('div', null,
      h('p', { class: 'hint' }, 'Cover frame and first comment may need a paid Buffer plan.'),
      h('div', { class: 'stack' }, h('label', { class: 'field' }, 'Cover frame (seconds)', cover), useFrame),
      h('label', { class: 'check' }, ai, 'Label as AI-generated'),
      pl === 'instagram' ? [
        (() => { const f = fk(h('input', { type: 'checkbox', checked: p0.share_to_feed !== false, disabled: ro, onchange: () => edit((p) => ({ ...p, share_to_feed: f.checked })) }), 'feed'); return h('label', { class: 'check' }, f, 'Also share to the main feed'); })(),
        (() => { const f = fk(h('input', { type: 'text', value: p0.first_comment || '', disabled: ro, onchange: () => edit((p) => ({ ...p, first_comment: f.value })) }), 'fc'); return h('label', { class: 'field' }, 'First comment', f); })(),
      ] : null));

  detail.append(h('div', { class: 'whenrow' }, h('label', { class: 'field' }, 'Date', date), h('label', { class: 'field' }, 'Time', time)), fmt, seg,
    h('div', { class: 'opts', role: 'group', 'aria-label': 'Caption options' }, cards),
    h('label', { class: 'field' }, 'Caption that will be posted', ta),
    h('div', { class: 'capmeta' }, h('span', null, capState, ' ', reset), h('span', null, counter, ' · ', tagCount)),
    allTags.length ? h('div', { class: 'tags', role: 'group', 'aria-label': 'Hashtags' }, tagBtns) : null, more);
  root.append(statusEl, hintEl, mirrorSummary, detail, issuesEl);

  function patch() {
    const p = post();
    if (!p) return;
    const st = statusFor(p); const cs = captionState(p, v); const mir = mirrored();
    detail.classList.toggle('hidden', mir);
    mirrorSummary.classList.toggle('hidden', !mir);
    if (mir) mirrorSummary.textContent = `${whenText(p)}, same caption as TikTok.`;
    if (date.value !== datePart(p.at) && document.activeElement !== date) date.value = datePart(p.at) || '';
    if (time.value !== timePart(p.at) && document.activeElement !== time) time.value = timePart(p.at) || '';
    fmt.textContent = whenText(p);
    seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === (p.mode || 'auto'))));
    cards.forEach((b) => b.setAttribute('aria-pressed', String(cs.option === Number(b.dataset.n))));
    if (ta.value !== cs.text && document.activeElement !== ta) ta.value = cs.text;
    const limit = CAPTION_LIMITS[pl]; const units = captionUnits(cs.text, pl);
    counter.textContent = `${units.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')}`; counter.className = units > limit ? 'over' : '';
    const tags = hashtags(cs.text);
    tagCount.textContent = `${tags.length} hashtag${tags.length === 1 ? '' : 's'}`;
    capState.textContent = cs.kind === 'custom' ? (cs.basedOn ? `Edited (from option ${cs.basedOn})` : 'Custom caption') : cs.kind === 'stale-option' ? `Option ${cs.option} (changed since)` : `Option ${cs.option}`;
    reset.textContent = cs.kind === 'custom' && cs.basedOn ? `Reset to option ${cs.basedOn}` : ''; reset.classList.toggle('hidden', !reset.textContent);
    const lower = new Set(tags.map((t) => t.toLowerCase()));
    tagBtns.forEach((b) => b.setAttribute('aria-pressed', String(lower.has(b.textContent.toLowerCase()))));
    statusEl.className = `status tone-${st.tone}`;
    const dtext = st.status === 'new' && isDirtyPost(p) ? 'Not saved yet. Press Save to keep it.' : st.detail;
    statusEl.textContent = `${st.label}${dtext ? ` · ${dtext}` : ''}`;
    hintEl.textContent = st.status === 'queued' ? 'Already in Buffer: changes are applied at the next check (within the hour, or use Run job now).' : '';
    hintEl.classList.toggle('hidden', !hintEl.textContent);
    const issues = validatePost(p, { now: now(), timeZone: tz(), catalogVideo: v, state: S.state }).filter((i) => i.code !== 'note');
    replace(issuesEl, issues.map((i) => h('li', { class: `issue ${i.level}` }, i.message)));
  }
  return { el: root, patch, pl };
}

function noteIsWarning(v) {
  return /check before posting|heads-up/i.test(v.note || '');
}

function patchAll() { current?.sections.forEach((s) => s.patch()); }

function buildBody(v) {
  // initial mirror state
  if (!S.mirror.has(v.id)) {
    const a = activePost(v.id, 'tiktok'); const b = activePost(v.id, 'instagram');
    S.mirror.set(v.id, !!(a && b && a.at === b.at && a.mode === b.mode && (a.caption?.text || '') === (b.caption?.text || '')));
  }
  const sections = PLATFORMS.map((pl) => platformSection(v, pl));
  const hist = historyOf(v.id);
  const histEl = hist.length ? h('section', { class: 'section' }, h('h3', null, 'Posted before'),
    h('div', { class: 'hist' }, hist.map((x) => h('div', { class: 'hr' },
      h('span', null, `${x.at ? formatDate(datePart(utcToWall(x.at, tz())), { now: now(), timeZone: tz() }) : 'Unknown date'} · ${PLATFORM_NAME[x.platform] || x.platform} · ${x.status}`),
      x.link ? link(x.link, 'Open post') : null))),
    h('div', { class: 'pillrow' }, PLATFORMS.filter((pl) => !activePost(v.id, pl) && hist.some((x) => x.platform === pl && x.status !== 'failed' && x.status !== 'missed'))
      .map((pl) => h('button', { class: 'btn', type: 'button', onclick: () => addPlatform(v.id, pl) }, `Post again to ${PLATFORM_NAME[pl]}`)))) : null;
  const warn = noteIsWarning(v);
  const body = [
    player(v).box,
    askBox(v),
    h('p', { class: 'muted small' }, [v.kind || v.category, v.duration ? fmtDur(v.duration) : null].filter(Boolean).join(' · ')),
    v.note ? h('div', { class: `callout ${warn ? 'warn' : ''}`, role: warn ? 'note' : null }, v.note) : null,
    ...sections.map((s) => s.el), histEl,
  ];
  current = { id: v.id, sections };
  return body;
}

export function mountEditor() {
  const title = h('div', { class: 'tt' });
  const prev = h('button', { class: 'btn ghost iconbtn', type: 'button', 'aria-label': 'Previous video', onclick: () => stepVideo(-1) }, icon('prev'));
  const next = h('button', { class: 'btn ghost iconbtn', type: 'button', 'aria-label': 'Next video', onclick: () => stepVideo(1) }, icon('next'));
  const closeBtn = h('button', { class: 'btn ghost iconbtn', type: 'button', 'aria-label': 'Close editor', onclick: () => { S.editor = null; commit(); } }, icon('close'));
  const body = h('div', { class: 'ed-body' });
  const el = h('aside', { class: 'editor hidden', 'aria-label': 'Video editor' }, h('div', { class: 'ed-head' }, closeBtn, title, prev, next), body);
  let shownId = null;

  function update() {
    const v = S.phase === 'ready' && S.editor ? videoById(S.editor) : null;
    el.classList.toggle('hidden', !v);
    if (!v) {
      if (shownId) { players.get(shownId)?.video?.pause(); shownId = null; }
      return;
    }
    const sameVideo = shownId === v.id;
    const scroll = sameVideo ? body.scrollTop : 0;
    const ak = sameVideo ? document.activeElement?.dataset?.fk : null;
    if (!sameVideo && shownId) players.get(shownId)?.video?.pause();
    title.textContent = `#${v.number} ${v.title}`;
    let list = filteredVideos(); let i = list.findIndex((x) => x.id === v.id);
    if (i < 0) { list = videos(); i = list.findIndex((x) => x.id === v.id); }
    prev.disabled = i <= 0; next.disabled = i < 0 || i >= list.length - 1;
    replace(body, buildBody(v));
    patchAll();
    body.scrollTop = scroll;
    if (!sameVideo) { shownId = v.id; closeBtn.focus({ preventScroll: true }); }
    else if (ak) body.querySelector(`[data-fk="${CSS.escape(ak)}"]`)?.focus({ preventScroll: true });
  }
  return { el, update };
}
