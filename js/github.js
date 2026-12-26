// Browser GitHub REST client. Talks only to the GitHub API with a
// fine-grained token. No DOM access; fetch is injected for tests.

/** Error raised for every failed GitHub call. Never contains the token. */
export class GitHubError extends Error {
  /**
   * @param {string} message short human-readable text
   * @param {number} status HTTP status, 0 for network failures
   * @param {'auth'|'not_found'|'conflict'|'rate_limit'|'network'|'other'} code
   */
  constructor(message, status, code) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
    this.code = code;
  }
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CHUNK = 0x8000;

/** UTF-8 safe base64 without line breaks. @param {string} text @returns {string} */
export function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(String(text));
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** Decode base64 (tolerating whitespace/newlines) to a UTF-8 string. @param {string} b64 @returns {string} */
export function decodeBase64Utf8(b64) {
  const bin = atob(String(b64).replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const encPath = (p) => String(p).split('/').map(encodeURIComponent).join('/');

/** Client for one repository. */
export class GitHubRepo {
  /**
   * @param {{owner:string, repo:string, token:string, fetch?:Function, apiBase?:string, timeoutMs?:number, retryDelayMs?:number}} opts
   */
  constructor({ owner, repo, token, fetch = globalThis.fetch?.bind(globalThis), apiBase = 'https://api.github.com', timeoutMs = 30000, retryDelayMs = 1000 }) {
    if (!NAME_RE.test(owner || '')) throw new Error('Invalid repository owner name');
    if (!NAME_RE.test(repo || '')) throw new Error('Invalid repository name');
    this.owner = owner;
    this.repo = repo;
    this._token = token;
    this._fetch = fetch;
    this._base = apiBase.replace(/\/+$/, '');
    this._timeoutMs = timeoutMs;
    this._retryDelayMs = retryDelayMs;
    // Keep the token out of console.log / JSON.stringify of the client.
    Object.defineProperty(this, '_token', { enumerable: false, value: token });
  }

  _url(suffix, query) {
    let u = `${this._base}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${suffix}`;
    if (query) {
      const qs = Object.entries(query)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
      if (qs) u += `?${qs}`;
    }
    return u;
  }

  /** One HTTP exchange; maps fetch failures to 'network'. Returns the Response. */
  async _send(url, { method = 'GET', accept = 'application/vnd.github+json', body, headers = {} } = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this._timeoutMs);
    const h = {
      Authorization: `Bearer ${this._token}`,
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
      ...headers,
    };
    const init = { method, headers: h, cache: 'no-store', signal: ctl.signal };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      h['Content-Type'] = 'application/json';
    }
    try {
      return await this._fetch(url, init);
    } catch (e) {
      const why = ctl.signal.aborted ? 'timed out' : 'could not reach GitHub (offline?)';
      throw new GitHubError(`Network error: request ${why}`, 0, 'network');
    } finally {
      clearTimeout(timer);
    }
  }

  /** _send with one retry after a delay for GET network failures and 5xx. */
  async _request(url, opts = {}) {
    const isGet = (opts.method || 'GET') === 'GET';
    let res;
    try {
      res = await this._send(url, opts);
    } catch (e) {
      if (!isGet || e.code !== 'network') throw e;
      await sleep(this._retryDelayMs);
      return this._send(url, opts);
    }
    if (isGet && res.status >= 500) {
      await sleep(this._retryDelayMs);
      return this._send(url, opts);
    }
    return res;
  }

  async _errorFrom(res) {
    let msg = '';
    try {
      const j = await res.json();
      if (j && typeof j.message === 'string') msg = j.message;
    } catch { /* body not JSON */ }
    const s = res.status;
    const h = (n) => res.headers.get(n);
    const limited = (s === 403 || s === 429) && (h('x-ratelimit-remaining') === '0' || h('retry-after') !== null);
    let code = 'other';
    if (limited) code = 'rate_limit';
    else if (s === 401 || s === 403) code = 'auth';
    else if (s === 404) code = 'not_found';
    else if (s === 409 || (s === 422 && /sha/i.test(msg) && /(match|stale|does not)/i.test(msg))) code = 'conflict';
    const label = { auth: 'Not authorized', not_found: 'Not found', conflict: 'Conflict', rate_limit: 'Rate limited', other: 'GitHub error' }[code];
    return new GitHubError(`${label} (HTTP ${s})${msg ? `: ${msg}` : ''}`, s, code);
  }

  async _json(res) {
    if (!res.ok) throw await this._errorFrom(res);
    try {
      return await res.json();
    } catch {
      throw new GitHubError('GitHub returned an unreadable response', res.status, 'other');
    }
  }

  /** @returns {Promise<{private:boolean, defaultBranch:string, canPush:boolean}>} */
  async getRepo() {
    const j = await this._json(await this._request(this._url('')));
    return { private: !!j.private, defaultBranch: j.default_branch, canPush: !!(j.permissions && j.permissions.push) };
  }

  /**
   * Read a text file. Null if missing.
   * @param {string} path @param {string} [ref] branch/commit
   * @returns {Promise<{text:string, sha:string}|null>}
   */
  async getFile(path, ref) {
    const res = await this._request(this._url(`/contents/${encPath(path)}`, { ref }));
    if (res.status === 404) return null;
    const j = await this._json(res);
    if (Array.isArray(j) || j.type === 'dir') {
      throw new GitHubError(`${path} is a directory, not a file`, res.status, 'other');
    }
    if (j.encoding === 'none' || (!j.content && j.size > 0)) {
      // Files over 1 MB: the JSON omits content, so fetch the raw bytes.
      const raw = await this.getRaw(path, ref);
      if (!raw || raw.notModified) return null;
      return { text: new TextDecoder().decode(raw.bytes), sha: j.sha };
    }
    return { text: decodeBase64Utf8(j.content || ''), sha: j.sha };
  }

  /** @returns {Promise<{data:any, sha:string}|null>} */
  async getJson(path, ref) {
    const f = await this.getFile(path, ref);
    if (!f) return null;
    try {
      return { data: JSON.parse(f.text), sha: f.sha };
    } catch {
      throw new GitHubError(`${path} is not valid JSON`, 200, 'other');
    }
  }

  /**
   * Raw bytes, with optional ETag revalidation.
   * @returns {Promise<{bytes:ArrayBuffer, etag:string|null}|{notModified:true}|null>}
   */
  async getRaw(path, ref, { etag } = {}) {
    const headers = etag ? { 'If-None-Match': etag } : {};
    const res = await this._request(this._url(`/contents/${encPath(path)}`, { ref }), { accept: 'application/vnd.github.raw+json', headers });
    if (res.status === 304) return { notModified: true };
    if (res.status === 404) return null;
    if (!res.ok) throw await this._errorFrom(res);
    return { bytes: await res.arrayBuffer(), etag: res.headers.get('etag') };
  }

  /**
   * Create or update a file. Pass sha=null to create.
   * @returns {Promise<{sha:string, commitSha:string}>}
   */
  async putFile(path, branch, text, message, sha) {
    const body = { message, content: encodeBase64Utf8(text), branch };
    if (sha) body.sha = sha;
    const j = await this._json(await this._request(this._url(`/contents/${encPath(path)}`), { method: 'PUT', body }));
    return { sha: j.content && j.content.sha, commitSha: j.commit && j.commit.sha };
  }

  /**
   * Latest workflow run, or null (none, or no Actions permission: optional feature).
   * @returns {Promise<{status:string, conclusion:string|null, createdAt:string, updatedAt:string, url:string, event:string}|null>}
   */
  async latestRun(workflowFile, branch) {
    const res = await this._request(this._url(`/actions/workflows/${encodeURIComponent(workflowFile)}/runs`, { branch, per_page: 1 }));
    if (res.status === 403 || res.status === 404) {
      const e = await this._errorFrom(res);
      if (e.code === 'rate_limit') throw e;
      return null;
    }
    const j = await this._json(res);
    const r = j.workflow_runs && j.workflow_runs[0];
    if (!r) return null;
    return { status: r.status, conclusion: r.conclusion ?? null, createdAt: r.created_at, updatedAt: r.updated_at, url: r.html_url, event: r.event };
  }

  /** Trigger a workflow_dispatch run. @returns {Promise<void>} */
  async dispatch(workflowFile, ref, inputs = {}) {
    const res = await this._request(this._url(`/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`), { method: 'POST', body: { ref, inputs } });
    if (res.ok) return;
    if (res.status === 403 || res.status === 404) {
      const e = await this._errorFrom(res);
      if (e.code === 'rate_limit') throw e;
      throw new GitHubError('The token needs the "Actions: Read and write" permission to run the job', res.status, 'auth');
    }
    throw await this._errorFrom(res);
  }
}
