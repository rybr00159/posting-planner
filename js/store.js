// On-device persistence: settings in localStorage, a cache in IndexedDB.
// Everything degrades to memory; nothing here throws to the caller.

const SETTINGS_KEY = 'posting-planner.settings';

function makeSettings() {
  let memory = {};
  const storage = () => {
    try { return globalThis.localStorage || null; } catch { return null; }
  };
  const settings = {
    /**
     * Fields the UI uses: { owner, repo, token, defaultTime: 'HH:MM', claudeChat: 'https://claude.ai/code/session_...',
     * lastPlatforms: ['tiktok','instagram'], view: 'videos'|'schedule', filter }.
     * @returns {object}
     */
    load() {
      try {
        const s = storage();
        const raw = s && s.getItem(SETTINGS_KEY);
        if (raw) {
          const v = JSON.parse(raw);
          if (v && typeof v === 'object' && !Array.isArray(v)) return { ...v };
        }
      } catch { /* fall through to memory */ }
      return { ...memory };
    },
    /** Merge a patch and persist. @param {object} patch @returns {object} */
    save(patch) {
      const merged = { ...settings.load(), ...patch };
      memory = merged;
      try {
        const s = storage();
        if (s) s.setItem(SETTINGS_KEY, JSON.stringify(merged));
      } catch { /* in-memory copy still holds it */ }
      return { ...merged };
    },
    /** Forget everything. @returns {void} */
    clear() {
      memory = {};
      try {
        const s = storage();
        if (s) s.removeItem(SETTINGS_KEY);
      } catch { /* ignore */ }
    },
  };
  return settings;
}

/** Persisted user settings (see load() for fields). */
export const settings = makeSettings();

const STORE = 'kv';

/** Key/value cache on IndexedDB with an in-memory fallback. */
export class Cache {
  /** @param {string} [name] database name */
  constructor(name = 'posting-planner-cache') {
    this.name = name;
    this._mem = new Map();
    this._dbPromise = null;
    this._useMem = false;
  }

  _db() {
    if (this._useMem) return Promise.resolve(null);
    if (!this._dbPromise) {
      this._dbPromise = new Promise((resolve) => {
        try {
          const idb = globalThis.indexedDB;
          if (!idb) return resolve(null);
          const req = idb.open(this.name, 1);
          req.onupgradeneeded = () => req.result.createObjectStore(STORE);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
          req.onblocked = () => resolve(null);
        } catch { resolve(null); }
      });
    }
    return this._dbPromise;
  }

  /** Run one request against the store; resolve {ok,value} and never reject. */
  async _op(mode, fn) {
    const db = await this._db();
    if (!db) return { ok: false };
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        let value;
        if (req) req.onsuccess = () => { value = req.result; };
        tx.oncomplete = () => resolve({ ok: true, value });
        tx.onerror = tx.onabort = () => resolve({ ok: false });
      } catch { resolve({ ok: false }); }
    });
  }

  /** @param {string} key @returns {Promise<any|undefined>} */
  async get(key) {
    const r = await this._op('readonly', (s) => s.get(key));
    if (r.ok && r.value !== undefined) return r.value;
    return this._mem.get(key);
  }

  /** @param {string} key @param {any} value strings, objects, ArrayBuffers, Blobs @returns {Promise<void>} */
  async set(key, value) {
    const r = await this._op('readwrite', (s) => s.put(value, key));
    if (!r.ok) this._mem.set(key, value);
  }

  /** @param {string} key @returns {Promise<void>} */
  async delete(key) {
    this._mem.delete(key);
    await this._op('readwrite', (s) => s.delete(key));
  }

  /** @returns {Promise<void>} */
  async clear() {
    this._mem.clear();
    await this._op('readwrite', (s) => s.clear());
  }
}

/**
 * Get-or-load. A loader failure propagates and nothing is cached.
 * @param {Cache} cache @param {string} key @param {() => Promise<any>} loader
 * @returns {Promise<any>}
 */
export async function cached(cache, key, loader) {
  const hit = await cache.get(key);
  if (hit !== undefined) return hit;
  const value = await loader();
  await cache.set(key, value);
  return value;
}
