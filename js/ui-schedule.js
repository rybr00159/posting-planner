import { h, replace, link } from './dom.js';
import { S, commit, now, tz, statusFor, isFinished, needsAttention, videoById, toPlanIds, entryOf, ctx } from './data.js';
import { PLATFORM_NAME, platformLine } from './ui-videos.js';
import { captionState } from './schedule.js';
import { datePart, timePart, formatTime, formatDayHeading, utcToWall, formatDate } from './time.js';

function firstLine(text) { return String(text || '').split('\n').find((l) => l.trim()) || ''; }

function row(post, opts = {}) {
  const v = videoById(post.video);
  const st = opts.st || statusFor(post);
  const cs = captionState(post, v);
  const thumb = S.thumbs[post.video];
  return h('button', { class: 'row', type: 'button', onclick: () => { S.editor = post.video; commit(); },
    'aria-label': `${PLATFORM_NAME[post.platform]}, ${v ? v.title : post.video}, ${st.label}` },
  h('span', { class: 'when' }, opts.when ?? formatTime(timePart(post.at)), h('small', null, PLATFORM_NAME[post.platform])),
  h('span', { class: 'rt' }, thumb ? h('img', { src: thumb, alt: '', loading: 'lazy', decoding: 'async' }) : null),
  h('span', { class: 'rb' }, h('span', { class: 'rtitle' }, v ? `#${v.number} ${v.title}` : post.video),
    h('span', { class: 'rcap' }, firstLine(cs.text)),
    h('span', { class: `status tone-${st.tone}` }, st.label + (opts.showDetail && st.detail ? ` · ${st.detail}` : ''),
      post.mode === 'remind' ? [' ', h('span', { class: 'rtag' }, 'Remind')] : null)));
}

export function mountSchedule(openAuto) {
  const el = h('div');
  function update() {
    el.classList.toggle('hidden', S.view !== 'schedule');
    if (S.view !== 'schedule') return;
    const c = ctx();
    const posts = (S.draft?.posts ?? []).filter((p) => !isFinished(p));
    const attn = posts.filter(needsAttention);
    const rest = posts.filter((p) => !needsAttention(p)).sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const out = [];
    const nPlan = toPlanIds().length;
    out.push(h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', type: 'button', disabled: !nPlan, onclick: () => openAuto(null) }, `Auto-schedule ${nPlan} video${nPlan === 1 ? '' : 's'} to plan`)));
    if (attn.length) {
      out.push(h('section', { class: 'day group-attn' }, h('h2', null, 'Needs attention'),
        attn.map((p) => row(p, { when: formatDate(datePart(p.at), { now: c.now, timeZone: c.timeZone }), showDetail: true }))));
    }
    const days = new Map();
    for (const p of rest) { const d = datePart(p.at) || 'none'; if (!days.has(d)) days.set(d, []); days.get(d).push(p); }
    for (const [d, list] of days) {
      out.push(h('section', { class: 'day' }, h('h2', null, d === 'none' ? 'No date' : formatDayHeading(d, { now: c.now, timeZone: c.timeZone })), list.map((p) => row(p))));
    }
    if (!posts.length) {
      out.push(h('div', { class: 'empty' }, h('p', null, 'Nothing is scheduled yet.'),
        h('p', null, 'Open a video in the Videos tab to plan it, or use Auto-schedule to fill in many at once.')));
    }
    // Recently posted
    const cutoff = c.now.getTime() - 30 * 86400000;
    const recent = Object.entries(S.state?.posts ?? {})
      .filter(([, e]) => (e.status === 'posted' || e.status === 'reminded') && e.video && (new Date(e.sent_at || e.due_at || 0).getTime() >= cutoff))
      .sort((a, b) => String(b[1].sent_at || b[1].due_at).localeCompare(String(a[1].sent_at || a[1].due_at)));
    if (recent.length) {
      const open = S.recentOpen;
      out.push(h('details', { class: 'group day', open: open ? true : null, ontoggle: (e) => { S.recentOpen = e.target.open; } },
        h('summary', null, `Recently posted (${recent.length})`),
        recent.map(([id, e]) => {
          const v = videoById(e.video);
          const when = new Date(e.sent_at || e.due_at);
          const d = formatDate(datePart(utcToWall(when, c.timeZone)), { now: c.now, timeZone: c.timeZone });
          return h('button', { class: 'row', type: 'button', onclick: () => { S.editor = e.video; commit(); } },
            h('span', { class: 'when' }, d, h('small', null, PLATFORM_NAME[e.platform] || e.platform)),
            h('span', { class: 'rt' }, S.thumbs[e.video] ? h('img', { src: S.thumbs[e.video], alt: '', loading: 'lazy' }) : null),
            h('span', { class: 'rb' }, h('span', { class: 'rtitle' }, v ? `#${v.number} ${v.title}` : e.video),
              h('span', { class: 'status tone-good' }, e.status === 'posted' ? 'Posted' : 'Reminder sent'),
              null));
        })));
    }
    replace(el, out);
  }
  return { el, update };
}
