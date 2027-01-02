// "Ask Claude to change this video": builds the prompt and the link that opens a new Claude
// Code session with it filled in. Pure functions; nothing is sent from here. The author sees
// the whole prompt in Claude and presses send there.

export const ASK_MAX = 2000;
export const CLAUDE_CODE_URL = 'https://claude.ai/code';

/** Half an emoji (possible when text is cut at the length limit) would break encodeURIComponent. */
const wellFormed = (s) => String(s).replace(/\p{Surrogate}/gu, '');

/** 3.42 -> "0:03.4" */
export function momentText(seconds) {
  const tenths = Math.round(seconds * 10);
  const m = Math.floor(tenths / 600);
  return `${m}:${((tenths - m * 600) / 10).toFixed(1).padStart(4, '0')}`;
}

/**
 * The prompt for one video.
 * @param {object} o
 * @param {{id: string, number: number, title: string}} o.video
 * @param {string} o.request what the author typed
 * @param {number|null} [o.moment] seconds into the video where the preview is paused
 * @param {string[]} [o.scheduled] e.g. "TikTok, Sun Dec 28, 7:03 pm": saved posts still to go out
 * @param {string[]} [o.posted] platforms it already went out on
 * @param {string} [o.ref] branch the posting job reads videos from
 * @param {string} [o.videosDir]
 * @param {string} [o.zone] name of the time zone the times are in
 */
export function askPrompt({ video, request, moment = null, scheduled = [], posted = [], ref = 'main',
  videosDir = 'videos', zone = '' }) {
  const head = [`Change video #${video.number}, "${video.title}" (${videosDir}/${video.id}/):`, '', request.trim()];
  if (moment !== null) head.push('', `(I had the preview paused at ${momentText(moment)} when I wrote this.)`);
  const notes = [
    `Start from the latest ${ref} branch. Change this existing video: keep its folder, file name and caption option numbers, because the posting schedule refers to them.`,
    `Re-render it, check the result, then commit and merge to ${ref}.`,
  ];
  if (scheduled.length) notes.push(`It is scheduled to be posted: ${scheduled.join('; ')}${zone ? ` (${zone})` : ''}. The new version has to be on ${ref} before then.`);
  if (posted.length) notes.push(`It has already been posted to ${posted.join(' and ')}; that post stays as it is.`);
  return wellFormed([...head, '', 'Notes:', ...notes.map((n) => `- ${n}`)].join('\n'));
}

/** Link that opens a new Claude Code session with the prompt and repositories filled in. */
export function askUrl(prompt, repos = []) {
  const list = [...new Set(repos.filter(Boolean))];
  return `${CLAUDE_CODE_URL}?prompt=${encodeURIComponent(wellFormed(prompt))}`
    + (list.length ? `&repositories=${list.map((r) => r.split('/').map(encodeURIComponent).join('/')).join(',')}` : '');
}

/**
 * A chat the author wants to reuse, from whatever they pasted (its address, or just the id).
 * Returns the clean https://claude.ai/code/session_... address, or null if it isn't one.
 */
export function parseChat(text) {
  const m = /^(?:https:\/\/claude\.ai\/code\/)?(session_[A-Za-z0-9]{8,64})\/?(?:[?#].*)?$/.exec(String(text ?? '').trim());
  return m ? `${CLAUDE_CODE_URL}/${m[1]}` : null;
}
