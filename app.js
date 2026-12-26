// Entry point: builds the page skeleton, wires views to the state store, starts loading.
import { h } from './js/dom.js';
import { S, subscribe, boot, commit, dirtyCount, videos, toPlanIds } from './js/data.js';
import { mountConnect } from './js/ui-connect.js';
import { mountFrame } from './js/ui-frame.js';
import { mountVideos } from './js/ui-videos.js';
import { mountSchedule } from './js/ui-schedule.js';
import { mountEditor, stepVideo } from './js/ui-editor.js';
import { mountSheets, openAuto } from './js/ui-sheets.js';

const root = document.getElementById('app');
const connect = mountConnect();
const frame = mountFrame();
const videosView = mountVideos(openAuto);
const scheduleView = mountSchedule(openAuto);
const editor = mountEditor();
const sheets = mountSheets();
const loading = h('div', { class: 'loading', role: 'status' }, 'Loading your schedule...');
const main = h('main', null, videosView.el, scheduleView.el);
root.append(connect.el, frame.el, loading, main, editor.el, sheets.el);

const parts = [connect, frame, videosView, scheduleView, sheets];
subscribe((flags) => {
  document.body.classList.toggle('has-editor', S.phase === 'ready' && !!S.editor);
  loading.classList.toggle('hidden', S.phase !== 'loading');
  main.classList.toggle('hidden', S.phase !== 'ready');
  for (const p of parts) p.update();
  if (flags.editor) editor.update();
});

window.addEventListener('beforeunload', (e) => { if (dirtyCount()) { e.preventDefault(); e.returnValue = ''; } });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !S.menu && !S.sheet && S.editor && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) { S.editor = null; commit(); return; }
  if (!S.editor || S.sheet || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return;
  if (e.key === 'ArrowLeft') stepVideo(-1); else if (e.key === 'ArrowRight') stepVideo(1);
});
boot();
