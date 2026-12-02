// App state: project config (zones + structures), the offline photo queue, and the sync engine.
import { db } from './db.js';
import { ConflictError } from './backend.js';
import { fileNameFor, safeName, thumb } from './image.js';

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
// The queue list holds only small records (name, time, a ~30 KB preview). Full-size photo bytes live in a
// separate store and are read one photo at a time during sync, so a long queue does not fill the phone's memory.
let migrated = false;
async function migrateOld() {
  if (migrated) return; migrated = true;
  for (const it of await db.all('queue')) {
    if (!it.data && !it.blob) continue;
    try {
      const bytes = it.data || await it.blob.arrayBuffer();
      await db.put('bytes', bytes, it.id);
      if (!it.thumb) { try { it.thumb = await (await thumb(new Blob([bytes], { type: 'image/jpeg' }))).arrayBuffer(); } catch (e) { /* no preview */ } }
      it.size = bytes.byteLength;
    } catch (e) { it.error = 'unreadable'; }
    delete it.data; delete it.blob;
    await db.put('queue', it);
  }
}
export async function refreshQueue() {
  await migrateOld();
  const all = await db.all('queue');
  state.queue = all.sort((a, b) => a.takenAt - b.takenAt);
  emit();
}
export const pendingFor = sid => state.queue.filter(q => q.sid === sid);

// Preview image for the screens (small). Full bytes are only read for upload.
export const photoBlob = it => it.thumb ? new Blob([it.thumb], { type: 'image/jpeg' }) : (it.blob || new Blob([it.data || new ArrayBuffer(0)], { type: 'image/jpeg' }));

export async function addPhoto(sid, blob, takenAt, source) {
  const s = structById(sid);
  const id = crypto.randomUUID();
  const data = await blob.arrayBuffer();
  let tb = null; try { tb = await (await thumb(blob)).arrayBuffer(); } catch (e) { /* no preview */ }
  await db.put('bytes', data, id);
  const item = {
    id, sid, thumb: tb, size: data.byteLength, takenAt: +takenAt, source, addedAt: Date.now(),
    name: fileNameFor(takenAt), fallbackSegs: s ? folderSegs(s) : ['Unassigned', 'Unknown'], attempts: 0, error: null,
  };
  await db.put('queue', item);
  localStorage.setItem('bpp.lastSid', sid);
  await refreshQueue();
  return item;
}
export async function removePhoto(id) { await db.del('queue', id); await db.del('bytes', id); await refreshQueue(); }
export async function clearQueue(sid) {
  for (const it of state.queue.filter(q => !sid || q.sid === sid)) { await db.del('queue', it.id); await db.del('bytes', it.id); }
  if (!sid) localStorage.removeItem('bpp.syncRequested');
  await refreshQueue();
  if (!state.queue.length) state.sync.error = null;
}

// ---------- sync ----------
export async function requestSync() {
  localStorage.setItem('bpp.syncRequested', '1');
  return runSync();
}
export function stopSync() {
  if (!state.sync.running) return;
  state.sync.cancel = true; state.sync.step = 'Stopping…';
  if (state.sync.ctl) state.sync.ctl.abort();
  emit();
}
const WORKERS = 2;
export async function runSync() {
  if (state.sync.running) return;
  await refreshQueue();
  const items = state.queue.filter(q => q.error !== 'unreadable');
  if (!items.length) { if (!state.queue.length) localStorage.removeItem('bpp.syncRequested'); return; }
  if (!navigator.onLine && !state.backend.demo) { state.sync.error = 'No signal. Photos will upload when you are back online.'; emit(); return; }
  const ctl = new AbortController();
  state.sync = { running: true, done: 0, failed: 0, total: items.length, error: null, lastBatch: [], step: 'Starting…', cancel: false, ctl };
  state.backend.onStep = msg => { if (!state.sync.cancel) { state.sync.step = msg; emit(); } };
  state.backend.signal = ctl.signal;
  emit();
  let next = 0; let netFails = 0;
  const one = async it => {
    const s = structById(it.sid);
    const segs = s && !s.archived ? folderSegs(s) : it.fallbackSegs;
    const rec0 = await db.get('queue', it.id); if (!rec0) return;
    try {
      const bytes = await db.get('bytes', it.id);
      if (!bytes) { rec0.error = 'unreadable'; await db.put('queue', rec0); return; }
      const uncertain = rec0.attempts > 0;
      rec0.attempts += 1; rec0.error = null; await db.put('queue', rec0);
      await state.backend.upload(segs, rec0.name, bytes, rec0.takenAt, uncertain);
      await db.del('queue', it.id); await db.del('bytes', it.id);
      const rec = { id: it.id, sid: it.sid, segs, name: rec0.name, takenAt: rec0.takenAt, doneAt: Date.now() };
      await db.put('history', rec);
      state.sync.lastBatch.push(rec); state.sync.done += 1; netFails = 0;
    } catch (e) {
      if (state.sync.cancel) return;
      rec0.error = e.message; await db.put('queue', rec0);
      state.sync.failed += 1;
      state.sync.error = (e.status === 0 ? 'Connection problem: ' : 'Upload failed: ') + e.message;
      console.error('Sync failed', e);
      if (e.status === 0) netFails += 1;
      if (e.status === 401 || e.status === 403 || e.status === 404 || netFails >= 3) state.sync.cancel = true; // no point going on
    }
    emit();
  };
  const worker = async () => { while (!state.sync.cancel && next < items.length) await one(items[next++]); };
  await Promise.all(Array.from({ length: WORKERS }, worker));
  if (state.sync.cancel && !state.sync.error) state.sync.error = 'Sync stopped. The rest of the photos are still on this phone.';
  state.sync.running = false; state.sync.step = ''; state.sync.ctl = null;
  state.backend.onStep = null; state.backend.signal = null;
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
