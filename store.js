// App state: project config (zones + structures), the offline photo queue, and the sync engine.
import { db } from './db.js';
import { ConflictError } from './backend.js';
import { fileNameFor, safeName } from './image.js';

const listeners = new Set();
export const state = {
  backend: null,
  user: null,
  config: null,
  etag: null,
  configStatus: 'loading', // loading | ok | missing | offline | error
  configError: null,
  queue: [],           // pending photos (without blobs loaded in views)
  sync: { running: false, done: 0, total: 0, error: null, lastBatch: [], step: '', cancel: false },
  planUrl: 'plotplan-dark.jpg',
  settings: Object.assign({ size: 'optimized' }, JSON.parse(localStorage.getItem('bpp.settings') || '{}')),
};
export const onChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const emit = () => listeners.forEach(fn => fn());
export function saveSettings() { localStorage.setItem('bpp.settings', JSON.stringify(state.settings)); emit(); }

// ---------- config ----------
export const zones = () => (state.config ? state.config.zones.filter(z => !z.archived) : []);
export const structures = () => (state.config ? state.config.structures.filter(s => !s.archived) : []);
export const zoneById = id => state.config && state.config.zones.find(z => z.id === id);
export const structById = id => state.config && state.config.structures.find(s => s.id === id);
export const structsInZone = zid => structures().filter(s => s.zoneId === zid);
export const zoneNo = zid => zones().findIndex(z => z.id === zid) + 1;
export const isAdmin = () => {
  if (!state.config || !state.user) return false;
  if (state.backend.demo) return true;
  const a = (state.config.admins || []).map(x => x.toLowerCase());
  return a.length === 0 || a.includes(state.user.email);
};
export function folderSegs(s) {
  const z = zoneById(s.zoneId);
  return [safeName(z ? z.name : 'Unassigned'), safeName(s.name)];
}

export async function loadConfig() {
  const cached = localStorage.getItem('bpp.config');
  if (cached && !state.config) {
    state.config = JSON.parse(cached); state.etag = localStorage.getItem('bpp.etag'); state.configStatus = 'ok'; emit();
  }
  try {
    const r = await state.backend.readConfig();
    if (r) setConfig(r.config, r.etag);
    else state.configStatus = state.config ? 'ok' : 'missing';
    state.configError = null;
  } catch (e) {
    state.configError = e.message;
    state.configStatus = state.config ? 'ok' : (e.status === 0 ? 'offline' : 'error');
  }
  emit();
  loadPlanImage();
}

function setConfig(cfg, etag) {
  state.config = cfg; state.etag = etag; state.configStatus = 'ok';
  localStorage.setItem('bpp.config', JSON.stringify(cfg));
  if (etag) localStorage.setItem('bpp.etag', etag);
}

async function loadPlanImage() {
  if (!state.config || state.backend.demo) return;
  const file = state.config.plan && state.config.plan.file;
  if (!file || file === 'plotplan-dark.jpg') return; // bundled image
  try {
    const cachedUrl = await db.get('kv', 'plan:' + file);
    if (cachedUrl) { state.planUrl = URL.createObjectURL(cachedUrl); emit(); }
    const blob = await state.backend.readPlan(file);
    if (blob) { await db.put('kv', blob, 'plan:' + file); state.planUrl = URL.createObjectURL(blob); emit(); }
  } catch (e) { /* keep bundled image */ }
}

// First run: upload the starting list (from L3 Rev I) to OneDrive.
export async function initProject() {
  const seed = await (await fetch('seed-config.json')).json();
  seed.admins = state.user && !state.backend.demo ? [state.user.email] : [];
  seed.updatedAt = new Date().toISOString(); seed.updatedBy = state.user ? state.user.email : null;
  const etag = await state.backend.writeConfig(seed, null);
  setConfig(seed, etag); emit();
}

// Admin edits: mutate a fresh copy, save with If-Match so two admins cannot overwrite each other.
export async function editConfig(mutator) {
  const draft = JSON.parse(JSON.stringify(state.config));
  const folderMoves = mutator(draft) || [];
  draft.updatedAt = new Date().toISOString(); draft.updatedBy = state.user && state.user.email;
  let etag;
  try { etag = await state.backend.writeConfig(draft, state.etag); }
  catch (e) {
    if (e instanceof ConflictError) { await loadConfig(); throw new Error('Someone else changed the list just now. It has been reloaded. Please make your change again.'); }
    throw e;
  }
  setConfig(draft, etag); emit();
  for (const [from, to] of folderMoves) {
    try { await state.backend.moveFolder(from, to); } catch (e) { console.warn('Folder move failed', e); }
  }
}

// ---------- queue ----------
export async function refreshQueue() {
  const all = await db.all('queue');
  state.queue = all.sort((a, b) => a.takenAt - b.takenAt);
  emit();
}
export const pendingFor = sid => state.queue.filter(q => q.sid === sid);

// iPhone: Blobs kept in IndexedDB can become unreadable after the app restarts (WebKit bug),
// so photos are stored as plain bytes (ArrayBuffer) and turned back into a Blob when needed.
export const photoBlob = it => it.blob || new Blob([it.data], { type: it.type || 'image/jpeg' });

export async function addPhoto(sid, blob, takenAt, source) {
  const s = structById(sid);
  const data = await blob.arrayBuffer();
  const item = {
    id: crypto.randomUUID(), sid, data, type: blob.type || 'image/jpeg', size: data.byteLength, takenAt: +takenAt, source, addedAt: Date.now(),
    name: fileNameFor(takenAt), fallbackSegs: s ? folderSegs(s) : ['Unassigned', 'Unknown'], attempts: 0, error: null,
  };
  await db.put('queue', item);
  localStorage.setItem('bpp.lastSid', sid);
  await refreshQueue();
  return item;
}
export async function removePhoto(id) { await db.del('queue', id); await refreshQueue(); }

// ---------- sync ----------
export async function requestSync() {
  localStorage.setItem('bpp.syncRequested', '1');
  return runSync();
}
export async function runSync() {
  if (state.sync.running) return;
  await refreshQueue();
  const items = state.queue.slice();
  if (!items.length) { localStorage.removeItem('bpp.syncRequested'); return; }
  if (!navigator.onLine && !state.backend.demo) { state.sync.error = 'No signal. Photos will upload when you are back online.'; emit(); return; }
  state.sync = { running: true, done: 0, total: items.length, error: null, lastBatch: [], step: 'Starting…', cancel: false };
  state.backend.onStep = msg => { state.sync.step = msg; emit(); };
  emit();
  for (const it of items) {
    if (state.sync.cancel) { state.sync.error = 'Sync stopped. Photos are still on this phone.'; break; }
    const s = structById(it.sid);
    const segs = s && !s.archived ? folderSegs(s) : it.fallbackSegs;
    try {
      const full = await db.get('queue', it.id);
      if (!full) continue;
      let bytes;
      try { bytes = full.data || await full.blob.arrayBuffer(); }
      catch (e) {
        full.error = 'unreadable'; await db.put('queue', full);
        state.sync.error = 'Some photos taken with the old app version cannot be read on this phone (iPhone storage bug). Delete them and add them again.';
        continue;
      }
      const uncertain = full.attempts > 0;
      full.attempts += 1; await db.put('queue', full);
      await state.backend.upload(segs, full.name, bytes, full.takenAt, uncertain);
      await db.del('queue', it.id);
      const rec = { id: it.id, sid: it.sid, segs, name: full.name, takenAt: full.takenAt, doneAt: Date.now() };
      await db.put('history', rec);
      state.sync.lastBatch.push(rec);
      state.sync.done += 1;
    } catch (e) {
      const full = await db.get('queue', it.id);
      if (full) { full.error = e.message; await db.put('queue', full); }
      const where = state.sync.step ? ` (while: ${state.sync.step})` : '';
      state.sync.error = (e.status === 0 ? 'Connection problem: ' : 'Upload failed: ') + e.message + where;
      console.error('Sync failed', e);
      if (e.status === 0 || e.status === 401 || e.status === 403 || e.status === 404) break;
    }
    emit();
  }
  state.sync.running = false; state.sync.step = '';
  state.backend.onStep = null;
  await refreshQueue();
  if (!state.queue.length) localStorage.removeItem('bpp.syncRequested');
  pruneHistory();
  emit();
}
async function pruneHistory() {
  const h = await db.all('history');
  const cut = Date.now() - 30 * 864e5;
  for (const r of h) if (r.doneAt < cut) await db.del('history', r.id);
}
export async function lastPhotoTimes() {
  const h = await db.all('history');
  const m = {};
  for (const r of h) m[r.sid] = Math.max(m[r.sid] || 0, r.takenAt);
  for (const q of state.queue) m[q.sid] = Math.max(m[q.sid] || 0, q.takenAt);
  return m;
}
