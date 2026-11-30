// Bridge to the Android shell (NovaActivity / NovaBridge.java).
// The Java side is exposed as window.NovaAndroid and answers async calls
// through window.__nova.* callbacks.

const NativeApi = window.NovaAndroid;
export const isAndroid = Boolean(NativeApi);

let nextRequest = 1;
const pendingHttp = new Map();
const playerListeners = new Set();

window.__nova = window.__nova || {};
window.__nova.httpDone = (id, result) => {
  const done = pendingHttp.get(id);
  if (!done) return;
  pendingHttp.delete(id);
  done(typeof result === 'string' ? JSON.parse(result) : result);
};
window.__nova.playerEvent = event => {
  const value = typeof event === 'string' ? JSON.parse(event) : event;
  for (const listener of playerListeners) {
    try { listener(value); } catch (error) { console.error('NOVA player event', error); }
  }
};

export function onPlayerEvent(listener) {
  playerListeners.add(listener);
  return () => playerListeners.delete(listener);
}

class NativeResponse {
  constructor(result) {
    this.status = result.status || 0;
    this.ok = this.status >= 200 && this.status < 300;
    this.url = result.url || '';
    this._body = result.body || '';
    this._base64 = result.base64 === true;
    this.body = { cancel: async () => {} };
  }
  async text() {
    if (!this._base64) return this._body;
    return new TextDecoder().decode(await this.arrayBuffer());
  }
  async json() { return JSON.parse(await this.text()); }
  async arrayBuffer() {
    if (!this._base64) return new TextEncoder().encode(this._body).buffer;
    const binary = atob(this._body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  }
}

function headerObject(headers) {
  if (!headers) return {};
  if (headers instanceof Headers) return Object.fromEntries(headers.entries());
  if (Array.isArray(headers)) return Object.fromEntries(headers);
  return { ...headers };
}

/** fetch()-like request through the Java network stack (no CORS limits). */
export function nativeFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : input.url;
  if (!NativeApi) return fetch(input, init);
  const id = String(nextRequest++);
  const binary = init.binary === true;
  const request = {
    url,
    method: init.method || 'GET',
    headers: headerObject(init.headers),
    body: typeof init.body === 'string' ? init.body : undefined,
    timeout: init.timeout || 25000,
    binary,
  };
  return new Promise((resolve, reject) => {
    const signal = init.signal;
    const abort = () => {
      pendingHttp.delete(id);
      const error = new Error('The operation was aborted');
      error.name = signal?.reason?.name === 'TimeoutError' ? 'TimeoutError' : 'AbortError';
      reject(error);
    };
    if (signal?.aborted) return abort();
    signal?.addEventListener?.('abort', abort, { once: true });
    pendingHttp.set(id, result => {
      signal?.removeEventListener?.('abort', abort);
      if (result.error) reject(new Error(result.error));
      else resolve(new NativeResponse(result));
    });
    NativeApi.http(id, JSON.stringify(request));
  });
}

const memoryFiles = new Map();
export function readFile(name) {
  if (!NativeApi) { try { return localStorage.getItem('nova:' + name); } catch { return memoryFiles.get(name) ?? null; } }
  const value = NativeApi.readFile(name);
  return value === null || value === undefined ? null : String(value);
}
export function writeFile(name, content) {
  if (!NativeApi) { try { localStorage.setItem('nova:' + name, content); } catch { memoryFiles.set(name, content); } return true; }
  return NativeApi.writeFile(name, content);
}

/** Commands for the native player/site views. */
export function player(command) {
  if (!NativeApi) return null;
  const result = NativeApi.player(JSON.stringify(command));
  return result ? JSON.parse(result) : null;
}

export function exitApp() { NativeApi?.exitApp?.(); }
export function openExternal(url) { NativeApi?.openExternal?.(url); }
export function systemLanguages() { return navigator.languages?.length ? [...navigator.languages] : [navigator.language || 'ru']; }
