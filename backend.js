// Storage backends.
//  GraphBackend — the real one: OneDrive through Microsoft Graph.
//  DemoBackend  — keeps everything on this phone, for trying the app before setup.
import { getToken, getAccount } from './auth.js';
import { db } from './db.js';
import { safeName } from './image.js';

const G = 'https://graph.microsoft.com/v1.0';
const APP_DIR = '_app';
const CONFIG_FILE = 'config.json';
const SIMPLE_MAX = 4 * 1024 * 1024 - 1024;
const CHUNK = 320 * 1024 * 16; // 5 MiB, a multiple of 320 KiB as Graph requires

export class ConflictError extends Error {}
export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

const sleep = ms => new Promise(r => setTimeout(r, ms));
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

  async req(path, opts = {}, tries = 0) {
    const token = await getToken();
    const url = path.startsWith('http') ? path : G + path;
    const headers = Object.assign({ Authorization: 'Bearer ' + token }, opts.headers || {});
    let res;
    try { res = await fetch(url, Object.assign({}, opts, { headers })); }
    catch (e) { throw new HttpError(0, 'No connection'); }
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
    if (!this.shareUrl || this.shareUrl.startsWith('PASTE')) throw new Error('The OneDrive folder link is not set in js/config.js');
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
      let item = await this.getByPath(sofar);
      if (!item) {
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
  async upload(segs, name, blob, takenAt, uncertain) {
    const folderId = await this.ensureFolder(segs);
    if (uncertain) {
      const existing = await this.getByPath([...segs, name]);
      if (existing && existing.size === blob.size) return existing;
    }
    const when = new Date(takenAt).toISOString();
    const base = `/drives/${this.root.driveId}/items/${folderId}:/${encodeURIComponent(name)}:`;
    let item;
    if (blob.size <= SIMPLE_MAX) {
      item = await this.json(`${base}/content?@microsoft.graph.conflictBehavior=rename`, {
        method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob,
      });
    } else {
      const s = await this.json(`${base}/createUploadSession`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'rename' } }),
      });
      for (let start = 0; start < blob.size; start += CHUNK) {
        const end = Math.min(start + CHUNK, blob.size);
        const r = await fetch(s.uploadUrl, { method: 'PUT', headers: { 'Content-Range': `bytes ${start}-${end - 1}/${blob.size}` }, body: blob.slice(start, end) });
        if (!r.ok && r.status !== 202) throw new HttpError(r.status, 'Upload failed');
        if (r.status === 200 || r.status === 201) item = await r.json();
      }
    }
    try { // keep the real time the photo was taken
      await this.json(`/drives/${this.root.driveId}/items/${item.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileSystemInfo: { createdDateTime: when, lastModifiedDateTime: when } }),
      });
    } catch (e) { /* not critical */ }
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
  async upload(segs, name, blob) {
    await sleep(350 + Math.random() * 400);
    const rec = { id: crypto.randomUUID(), path: [...segs, name].join(' / '), size: blob.size };
    await db.put('kv', rec, 'demo-last-upload');
    return rec;
  }
  async moveFolder() { return true; }
  async folderUrl() { return null; }
  forgetFolders() {}
}
