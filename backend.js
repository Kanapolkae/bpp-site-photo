// Storage backends.
//  GraphBackend — the real one: OneDrive through Microsoft Graph.
//  DemoBackend  — keeps everything on this phone, for trying the app before setup.
import { getToken, getAccount } from './auth.js';
import { db } from './db.js';
import { safeName } from './image.js';

const G = 'https://graph.microsoft.com/v1.0';
const APP_DIR = '_app';
const CONFIG_FILE = 'config.json';
const CHUNK = 320 * 1024 * 16; // 5 MiB, a multiple of 320 KiB as Graph requires

export class ConflictError extends Error {}
export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Every network call gets a time limit, so a stalled request shows an error instead of hanging forever.
async function timedFetch(url, opts, ms, ext) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  const onStop = () => ctl.abort(); if (ext) { if (ext.aborted) ctl.abort(); else ext.addEventListener('abort', onStop); }
  try { return await fetch(url, Object.assign({}, opts, { signal: ctl.signal })); }
  catch (e) {
    if (ext && ext.aborted) throw new HttpError(-1, 'Stopped');
    throw new HttpError(0, e.name === 'AbortError' ? `No answer from OneDrive after ${Math.round(ms / 1000)} s` : `No connection (${e.name}: ${e.message})`);
  }
  finally { clearTimeout(t); if (ext) ext.removeEventListener('abort', onStop); }
}
function withTimeout(p, ms, msg) {
  let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new HttpError(0, msg)), ms); })]).finally(() => clearTimeout(t));
}
const encPath = segs => segs.map(s => encodeURIComponent(s)).join('/');

function shareId(url) {
  const b64 = btoa(unescape(encodeURIComponent(url.trim()))).replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-');
  return 'u!' + b64;
}

export class GraphBackend {
  constructor(shareUrl) {
    this.shareUrl = shareUrl;
    this.root = JSON.parse(localStorage.getItem('bpp.root') || 'null');
    this.folderIds = new Map(Object.entries(JSON.parse(localStorage.getItem('bpp.folders') || '{}')));
    this.demo = false;
  }

  user() {
    const a = getAccount();
    return a ? { name: a.name || a.username, email: (a.username || '').toLowerCase() } : null;
  }

  step(msg) { if (this.onStep) this.onStep(msg); }

  async req(path, opts = {}, tries = 0) {
    const token = await withTimeout(getToken(), 30000, 'Sign-in token took too long. Close and reopen the app.');
    const url = path.startsWith('http') ? path : G + path;
    const headers = Object.assign({ Authorization: 'Bearer ' + token }, opts.headers || {});
    const res = await timedFetch(url, Object.assign({}, opts, { headers }), opts.timeout || 30000, this.signal);
    if ((res.status === 429 || res.status >= 500) && tries < 4) {
      const wait = (+res.headers.get('Retry-After') || 2 ** tries) * 1000;
      await sleep(Math.min(wait, 30000));
      return this.req(path, opts, tries + 1);
    }
    if (res.status === 412) throw new ConflictError('Changed by someone else');
    if (!res.ok) {
      let msg = res.statusText;
      try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (e) { /* no body */ }
      throw new HttpError(res.status, msg);
    }
    return res;
  }
  async json(path, opts) { const r = await this.req(path, opts); return r.status === 204 ? null : r.json(); }

  // Finds the shared "BPP Site Photos" folder from the share link.
  async resolveRoot(force = false) {
    if (this.root && !force) return this.root;
    this.step('Finding the shared OneDrive folder…');
    if (!this.shareUrl || this.shareUrl.startsWith('PASTE')) throw new Error('The OneDrive folder link is not set in config.js');
    const it = await this.json(`/shares/${shareId(this.shareUrl)}/driveItem?$select=id,name,webUrl,parentReference,remoteItem`);
    const ref = it.remoteItem || it;
    const driveId = (ref.parentReference && ref.parentReference.driveId) || (it.parentReference && it.parentReference.driveId);
    this.root = { driveId, id: ref.id || it.id, name: it.name, webUrl: it.webUrl };
    localStorage.setItem('bpp.root', JSON.stringify(this.root));
    return this.root;
  }
  itemPath(segs) { return `/drives/${this.root.driveId}/items/${this.root.id}:/${encPath(segs)}`; }

  async getByPath(segs) {
    try { return await this.json(this.itemPath(segs)); }
    catch (e) { if (e.status === 404) return null; throw e; }
  }

  // Makes sure each folder in the path exists. Returns the id of the last one.
  async ensureFolder(segs) {
    await this.resolveRoot();
    let parent = this.root.id; const sofar = [];
    for (const seg of segs) {
      sofar.push(seg);
      const key = sofar.join('/');
      if (this.folderIds.has(key)) { parent = this.folderIds.get(key); continue; }
      this.step(`Checking folder ${sofar.join(' / ')}…`);
      let item = await this.getByPath(sofar);
      if (!item) {
        this.step(`Creating folder ${sofar.join(' / ')}…`);
        try {
          item = await this.json(`/drives/${this.root.driveId}/items/${parent}/children`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: seg, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }),
          });
        } catch (e) {
          if (e.status !== 409) throw e;
          item = await this.getByPath(sofar);
        }
      }
      parent = item.id; this.folderIds.set(key, parent);
    }
    localStorage.setItem('bpp.folders', JSON.stringify(Object.fromEntries(this.folderIds)));
    return parent;
  }
  forgetFolders() { this.folderIds.clear(); localStorage.removeItem('bpp.folders'); }

  async readConfig() {
    await this.resolveRoot();
    const item = await this.getByPath([APP_DIR, CONFIG_FILE]);
    if (!item) return null;
    const r = await this.download(item);
    return { config: await r.json(), etag: item.eTag };
  }

  // Use the pre-signed download URL. Following the /content redirect with an auth header fails CORS in some browsers.
  async download(item) {
    const url = item['@microsoft.graph.downloadUrl'];
    if (!url) return this.req(`/drives/${this.root.driveId}/items/${item.id}/content`);
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new HttpError(r.status, 'Download failed');
    return r;
  }

  async writeConfig(cfg, etag) {
    const folderId = await this.ensureFolder([APP_DIR]);
    const headers = { 'Content-Type': 'application/json' };
    if (etag) headers['If-Match'] = etag;
    const it = await this.json(`/drives/${this.root.driveId}/items/${folderId}:/${CONFIG_FILE}:/content`, {
      method: 'PUT', headers, body: JSON.stringify(cfg, null, 1),
    });
    return it.eTag;
  }

  async readPlan(file) {
    await this.resolveRoot();
    const item = await this.getByPath([APP_DIR, file]);
    if (!item) return null;
    const r = await this.download(item);
    return await r.blob();
  }
  async writePlan(file, blob) {
    const folderId = await this.ensureFolder([APP_DIR]);
    await this.req(`/drives/${this.root.driveId}/items/${folderId}:/${encodeURIComponent(file)}:/content`, {
      method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob,
    });
  }

  // Uploads one photo. "uncertain" = a previous try may have finished; check first to avoid a duplicate.
  // Uploads one photo (bytes = ArrayBuffer). "uncertain" = a previous try may have finished; check first to avoid a duplicate.
  // Always uses an upload session: the session URL needs no auth header, which is the CORS-safe way to send
  // file bytes from a browser to OneDrive (personal accounts included).
  async upload(segs, name, bytes, takenAt, uncertain) {
    const folderId = await this.ensureFolder(segs);
    const size = bytes.byteLength; const mb = (size / 1048576).toFixed(1);
    if (uncertain) {
      this.step(`Checking if ${name} is already in OneDrive…`);
      const existing = await this.getByPath([...segs, name]);
      if (existing && existing.size === size) return existing;
    }
    const when = new Date(takenAt).toISOString();
    this.step(`Starting upload of ${name}…`);
    const s = await this.json(`/drives/${this.root.driveId}/items/${folderId}:/${encodeURIComponent(name)}:/createUploadSession`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'rename', fileSystemInfo: { createdDateTime: when, lastModifiedDateTime: when } } }),
    });
    let item = null;
    for (let start = 0; start < size; start += CHUNK) {
      const end = Math.min(start + CHUNK, size);
      this.step(size > CHUNK ? `Uploading ${name} (${(end / 1048576).toFixed(1)} of ${mb} MB)…` : `Uploading ${name} (${mb} MB)…`);
      const r = await timedFetch(s.uploadUrl, { method: 'PUT', headers: { 'Content-Range': `bytes ${start}-${end - 1}/${size}` }, body: bytes.slice(start, end) }, 180000, this.signal);
      if (!r.ok) {
        let msg = 'HTTP ' + r.status; try { const j = await r.json(); msg += ' ' + ((j.error && j.error.message) || ''); } catch (e) { /* */ }
        throw new HttpError(r.status, 'Upload failed: ' + msg);
      }
      if (r.status === 200 || r.status === 201) item = await r.json();
    }
    return item;
  }

  // Rename or move a zone/structure folder after an admin edit. Skips quietly if the folder does not exist yet.
  async moveFolder(oldSegs, newSegs) {
    await this.resolveRoot();
    const item = await this.getByPath(oldSegs.map(safeName));
    if (!item) return false;
    const body = { name: safeName(newSegs[newSegs.length - 1]) };
    const oldParent = oldSegs.slice(0, -1).join('/'), newParent = newSegs.slice(0, -1).join('/');
    if (oldParent !== newParent) body.parentReference = { id: await this.ensureFolder(newSegs.slice(0, -1).map(safeName)) };
    await this.json(`/drives/${this.root.driveId}/items/${item.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    this.forgetFolders();
    return true;
  }

  async folderUrl(segs) {
    await this.resolveRoot();
    if (!segs || !segs.length) return this.root.webUrl;
    const it = await this.getByPath(segs);
    return it ? it.webUrl : this.root.webUrl;
  }
}

// ---------------------------------------------------------------------------
export class DemoBackend {
  constructor() { this.demo = true; this.root = { webUrl: null }; }
  user() { return { name: 'Demo user', email: 'demo@example.com' }; }
  async resolveRoot() { return this.root; }
  async readConfig() {
    const c = localStorage.getItem('bpp.demo.config');
    return c ? { config: JSON.parse(c), etag: localStorage.getItem('bpp.demo.etag') } : null;
  }
  async writeConfig(cfg) {
    localStorage.setItem('bpp.demo.config', JSON.stringify(cfg));
    const e = String(Date.now()); localStorage.setItem('bpp.demo.etag', e); return e;
  }
  async readPlan() { return null; }
  async writePlan() {}
  async upload(segs, name, bytes) {
    await sleep(350 + Math.random() * 400);
    if (this.signal && this.signal.aborted) throw new HttpError(-1, 'Stopped');
    const rec = { id: crypto.randomUUID(), path: [...segs, name].join(' / '), size: bytes.byteLength };
    await db.put('kv', rec, 'demo-last-upload');
    return rec;
  }
  async moveFolder() { return true; }
  async folderUrl() { return null; }
  forgetFolders() {}
}
