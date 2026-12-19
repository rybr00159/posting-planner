// Caption rules, as Buffer enforces them. Must agree with poster/limits.py
// (tests/planner/limits.test.mjs checks every vector in tests/fixtures/limits_vectors.json).

/** Platforms the planner can schedule for. */
export const PLATFORMS = ['tiktok', 'instagram'];

/** Caption limits in Buffer's units (see captionUnits). */
export const CAPTION_LIMITS = { tiktok: 2200, instagram: 2196 };

/** Instagram first-comment limit (UTF-16 code units). */
export const FIRST_COMMENT_LIMIT = 2200;

/** More hashtags than this triggers a warning, not an error. */
export const HASHTAG_SOFT_LIMIT = 5;

// Same rule as Python's (?<![\w&])#(\w+) with Unicode \w (letters, digits, underscore).
const HASHTAG = /(?<![\p{L}\p{N}_&])#([\p{L}\p{N}_]+)/gu;

function normalizeNewlines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

function titleCase(word) {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/**
 * Length of `text` the way Buffer counts it: UTF-16 code units after CRLF/CR become LF;
 * Instagram counts every line break twice.
 * @param {string} text
 * @param {string} platform 'tiktok' | 'instagram'
 * @returns {number}
 */
export function captionUnits(text, platform) {
  const t = normalizeNewlines(text);
  let units = t.length; // JS length is already UTF-16 code units
  if (platform === 'instagram') units += (t.match(/\n/g) || []).length;
  return units;
}

/**
 * A human-readable reason the caption cannot be posted, or null when it is fine.
 * Wording is identical to poster/limits.py.
 * @param {string} text
 * @param {string} platform
 * @returns {string|null}
 */
export function captionProblem(text, platform) {
  if (!normalizeNewlines(text).trim()) return 'the caption is empty';
  const limit = CAPTION_LIMITS[platform];
  if (limit === undefined) return `unknown platform ${platform}`;
  const units = captionUnits(text, platform);
  if (units > limit) {
    return `the caption is ${units} characters by ${titleCase(platform)}'s count; the limit is ${limit}`;
  }
  return null;
}

/**
 * A reason the first comment is too long, or null. Empty is fine.
 * @param {string} text
 * @returns {string|null}
 */
export function firstCommentProblem(text) {
  const t = String(text ?? '');
  if (t && t.length > FIRST_COMMENT_LIMIT) {
    return `the first comment is ${t.length} characters; the limit is ${FIRST_COMMENT_LIMIT}`;
  }
  return null;
}

/**
 * Hashtags in the text, each with its leading '#', in order of appearance.
 * @param {string} text
 * @returns {string[]}
 */
export function hashtags(text) {
  return Array.from(String(text ?? '').matchAll(HASHTAG), (m) => '#' + m[1]);
}
