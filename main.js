import { APP_CONFIG } from './config.js';
import { initAuth, signIn, signOut } from './auth.js';
import { GraphBackend, DemoBackend } from './backend.js';
import {
  state, onChange, emit, loadConfig, initProject, editConfig, refreshQueue, addPhoto, removePhoto, requestSync, runSync,
  zones, structById, zoneById, isAdmin, folderSegs, saveSettings, lastPhotoTimes, zoneNo, photoBlob, stopSync, clearQueue,
} from './store.js';
import { readExifDate, shrink, safeName } from './image.js';
import { PlanMap } from './map.js';
import * as V from './views.js';
const { ui } = V;

const app = document.getElementById('app');
const kept = new Map();       // elements that survive re-renders (map, camera)
let route = { name: '', arg: '', qs: {} };
let cam = null;               // { stream, video, track, imageCapture }
let busy = false;

// ---------------------------------------------------------------- toast
let tt;
export function toast(msg, ms = 2600) {
  const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), ms);
}

// ---------------------------------------------------------------- routing
function parse() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, query] = h.split('?');
  const parts = path.split('/');
  const qs = Object.fromEntries(new URLSearchParams(query || ''));
  if (parts[0] === 'admin' && parts[1] === 'zones') return { name: 'zedit', arg: '', qs };
  return { name: parts[0] || 'home', arg: parts[1] || '', qs };
}
window.addEventListener('hashchange', () => {
  const prev = route; route = parse();
  if (prev.name !== route.name || prev.arg !== route.arg) { leave(prev, route); app.innerHTML = ''; }
  render();
});
function leave(prev) {
  if (prev.name === 'camera') stopCamera();
  if (prev.name === 'zone') ui.zq = '';
  ui.sheet = null;
  for (const [k, el] of kept) { if (el._map) el._map.destroy(); }
  kept.clear();
  window.scrollTo(0, 0);
}
const go = h => { location.hash = h; };

// ---------------------------------------------------------------- render
function viewHtml() {
  if (state.gate) return state.gate;
  if (!state.config) return state.configStatus === 'loading' ? V.vLoading('Loading project…') : V.vSetup();
  switch (route.name) {
    case 'plan': return V.vPlan();
    case 'zone': return V.vZone(route.arg);
    case 'camera': return V.vCamera(route.arg);
    case 'review': return V.vReview(route.arg);
    case 'queue': return V.vQueue();
    case 'done': return V.vDone();
    case 'menu': return V.vMenu();
    case 'admin': return V.vAdmin();
    case 'zedit': if (!ui.zedit) startZoneEdit(); return V.vZoneEdit();
    case 'setup': return V.vSetup();
    default: return V.vHome();
  }
}

function render() {
  // keep typed text and focus across re-renders
  const vals = {}; app.querySelectorAll('input[id],select[id],textarea[id]').forEach(i => { vals[i.id] = i.value; });
  const ae = document.activeElement; const fid = ae && ae.id && app.contains(ae) ? ae.id : null;
  const sel = fid && ae.selectionStart != null ? [ae.selectionStart, ae.selectionEnd] : null;
  app.querySelectorAll('[data-keep]').forEach(p => { const el = p.firstElementChild; if (el) kept.set(p.dataset.keep, el); });

  app.innerHTML = viewHtml();

  app.querySelectorAll('input[id],select[id],textarea[id]').forEach(i => { if (i.id in vals && i.type !== 'file') i.value = vals[i.id]; });
  app.querySelectorAll('[data-keep]').forEach(p => {
    const k = p.dataset.keep;
    if (kept.has(k)) p.appendChild(kept.get(k)); else mountKeep(k, p);
  });
  if (fid) { const el = document.getElementById(fid); if (el) { el.focus({ preventScroll: true }); if (sel && el.setSelectionRange) try { el.setSelectionRange(...sel); } catch (e) { /* */ } } }
  if (route.name === 'plan' && route.qs.list && !ui._scrolled) { ui._scrolled = true; const zl = document.getElementById('zonelist'); zl && zl.scrollIntoView(); }
}

function mountKeep(k, p) {
  const plan = state.config && state.config.plan;
  if (k === 'planmap') {
    const el = document.createElement('div'); p.appendChild(el);
    el._map = new PlanMap(el, {
      W: plan.width, H: plan.height, planUrl: state.planUrl, labels: true,
      getZones: () => zones(), getZone: id => zoneById(id), labelFor: z => zoneNo(z.id),
      onTap: zid => go('#/zone/' + zid),
    });
    kept.set(k, el);
  } else if (k === 'zmap') {
    const el = document.createElement('div'); el.classList.add('tall'); p.appendChild(el);
    const E = ui.zedit;
    el._map = new PlanMap(el, {
      W: plan.width, H: plan.height, planUrl: state.planUrl, labels: true, edit: E,
      getZones: () => E.zones, getZone: id => E.zones.find(z => z.id === id), labelFor: z => E.zones.indexOf(z) + 1,
      onTap: zid => { E.zid = zid; E.sel = null; render(); el._map.render(); },
      onEdit: kind => { if (kind !== 'select' && kind !== 'draft') E.dirty = true; render(); },
    });
    kept.set(k, el);
  } else if (k === 'cam') {
    const el = document.createElement('div'); el.className = 'cam';
    el.innerHTML = `<div class="badge" hidden></div><div class="flash"></div><div class="camfallback" style="padding:24px"><div class="spin" style="margin:0 auto"></div></div>`;
    p.style.display = 'contents'; p.appendChild(el); kept.set(k, el);
    startCamera(el);
  }
}

onChange(() => {
  if (route.name === 'camera') { // only update the counter, never touch the video
    const n = state.queue.filter(q => q.sid === route.arg).length;
    const b = app.querySelector('.cam .badge'); if (b) { b.hidden = !n; b.textContent = `${n} photo${n === 1 ? '' : 's'}`; }
    const done = app.querySelector('.shutterbar .btn'); if (done) done.textContent = n ? `Done (${n})` : 'Done';
    const last = state.queue.filter(q => q.sid === route.arg).pop();
    const th = app.querySelector('.lastthumb');
    if (th && last) { if (!ui.thumbs.has(last.id)) ui.thumbs.set(last.id, URL.createObjectURL(photoBlob(last))); th.style.backgroundImage = `url(${ui.thumbs.get(last.id)})`; }
    return;
  }
  render();
});

// ---------------------------------------------------------------- camera
async function startCamera(el) {
  const fb = el.querySelector('.camfallback');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return camFallback(fb, 'This browser cannot open the camera inside the app.');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 4032 }, height: { ideal: 3024 } } });
    if (route.name !== 'camera') { stream.getTracks().forEach(t => t.stop()); return; }
    const video = document.createElement('video'); video.playsInline = true; video.muted = true; video.autoplay = true; video.srcObject = stream;
    el.prepend(video); fb.remove();
    await video.play().catch(() => {});
    const track = stream.getVideoTracks()[0];
    cam = { stream, video, track, ic: ('ImageCapture' in window) ? new window.ImageCapture(track) : null };
    emit();
  } catch (e) {
    camFallback(fb, e.name === 'NotAllowedError' ? 'Camera permission is off. Allow camera access for this app in the phone settings, or use the phone camera app.' : 'Could not open the camera.');
  }
}
function camFallback(fb, msg) {
  fb.innerHTML = `<p style="font-size:15px;color:rgba(255,255,255,.8);margin:0 0 16px">${msg}</p><button class="btn" data-act="nativecam" data-sid="${route.arg}">Use phone camera app</button>`;
}
function stopCamera() { if (cam) { cam.stream.getTracks().forEach(t => t.stop()); cam = null; } }

async function shoot(sid) {
  if (!cam || busy) return;
  busy = true;
  const fl = app.querySelector('.cam .flash'); if (fl) { fl.classList.add('on'); requestAnimationFrame(() => requestAnimationFrame(() => fl.classList.remove('on'))); }
  try {
    const when = new Date();
    let blob = null;
    if (cam.ic) { try { blob = await cam.ic.takePhoto(); } catch (e) { blob = null; } }
    if (!blob) {
      const v = cam.video; const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
      c.getContext('2d').drawImage(v, 0, 0); blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
    }
    if (state.settings.size === 'optimized') blob = await shrink(blob);
    await addPhoto(sid, blob, when, 'camera');
    if (navigator.vibrate) navigator.vibrate(15);
  } catch (e) { toast('Could not save the photo: ' + e.message); }
  busy = false;
}

// ---------------------------------------------------------------- file pickers
const pickLib = document.getElementById('pickLibrary');
const pickCam = document.getElementById('pickCamera');
let pickSid = null;
async function onPicked(input, source) {
  const files = [...input.files]; input.value = '';
  if (!files.length || !pickSid) return;
  const sid = pickSid;
  toast(`Adding ${files.length} photo${files.length === 1 ? '' : 's'}…`, 6000);
  let n = 0;
  for (const f of files) {
    try {
      const when = (await readExifDate(f)) || new Date(f.lastModified || Date.now());
      let blob = f;
      if (state.settings.size === 'optimized' || !/jpe?g/i.test(f.type)) blob = await shrink(f, state.settings.size === 'optimized' ? 2560 : 8000, state.settings.size === 'optimized' ? 0.85 : 0.92);
      await addPhoto(sid, blob, when, source); n++;
    } catch (e) { console.warn(e); }
  }
  toast(n === files.length ? `Added ${n} photo${n === 1 ? '' : 's'}` : `Added ${n} of ${files.length}. Some files could not be read.`);
  if (route.name !== 'review' || route.arg !== sid) go('#/review/' + sid);
}
pickLib.addEventListener('change', () => onPicked(pickLib, 'library'));
pickCam.addEventListener('change', () => onPicked(pickCam, 'camera'));

// ---------------------------------------------------------------- actions
const A = {
  signin: () => signIn(),
  signout: () => { localStorage.removeItem('bpp.root'); localStorage.removeItem('bpp.folders'); signOut(); },
  demo: () => { localStorage.setItem('bpp.demo', '1'); location.hash = ''; location.reload(); },
  leavedemo: () => { localStorage.removeItem('bpp.demo'); ['bpp.config', 'bpp.etag', 'bpp.lastSid'].forEach(k => localStorage.removeItem(k)); location.hash = ''; location.reload(); },
  reload: async () => { state.configStatus = state.config ? 'ok' : 'loading'; emit(); if (state.backend.resolveRoot) { try { await state.backend.resolveRoot(true); } catch (e) { /* shown below */ } } await loadConfig(); toast('Reloaded'); },
  init: async (d, btn) => {
    btn.disabled = true; btn.innerHTML = '<div class="spin"></div>';
    try { await initProject(); toast('Project created'); go('#/'); } catch (e) { toast('Could not create: ' + e.message, 5000); render(); }
  },
  clearq: () => { ui.q = ''; render(); const q = document.getElementById('q'); q && q.focus(); },
  pick: d => { pickSid = d.sid; pickLib.click(); },
  nativecam: d => { pickSid = d.sid; pickCam.click(); },
  shoot: d => shoot(d.sid),
  rm: async d => { const u = ui.thumbs.get(d.id); if (u) URL.revokeObjectURL(u); ui.thumbs.delete(d.id); await removePhoto(d.id); },
  sync: () => { go('#/done'); requestSync(); },
  stopsync: () => stopSync(),
  clearall: () => { ui.sheet = { type: 'confirm', title: `Delete all ${state.queue.length} photos?`, text: 'They are removed from this phone and will not be uploaded. Photos already in OneDrive are not affected. Photos you picked from the phone library are still in the library.', ok: 'Delete all', act: 'clearallok' }; render(); },
  clearallok: async () => { ui.sheet = null; await clearQueue(); toast('Queue cleared'); },
  clearsid: d => { const n = state.queue.filter(q => q.sid === d.sid).length; ui.sheet = { type: 'confirm', sid: d.sid, title: `Delete these ${n} photos?`, text: 'They are removed from this phone and will not be uploaded.', ok: 'Delete', act: 'clearsidok' }; render(); },
  clearsidok: async () => { const sid = ui.sheet.sid; ui.sheet = null; await clearQueue(sid); toast('Deleted'); },
  size: d => { state.settings.size = d.v; saveSettings(); },
  openfolder: async d => {
    try { const url = await state.backend.folderUrl(d.path ? d.path.split('/') : []); if (url) window.open(url, '_blank'); }
    catch (e) { toast('Could not open OneDrive: ' + e.message); }
  },
  closesheet: () => { ui.sheet = null; render(); },

  // admin: structures
  addstruct: () => { ui.sheet = { type: 'struct', sid: null, zoneId: (zones()[0] || {}).id }; render(); setTimeout(() => { const i = document.getElementById('sname'); i && i.focus(); }, 50); },
  editstruct: d => { ui.sheet = { type: 'struct', sid: d.sid }; render(); },
  savestruct: async () => {
    const name = document.getElementById('sname').value.trim(); const zoneId = document.getElementById('szone').value;
    if (!name) return toast('Type a structure name');
    const sid = ui.sheet.sid;
    const dup = state.config.structures.find(s => !s.archived && s.id !== sid && s.zoneId === zoneId && safeName(s.name).toLowerCase() === safeName(name).toLowerCase());
    if (dup) return toast('That zone already has a structure with this name');
    ui.sheet.busy = true; render();
    try {
      await editConfig(cfg => {
        if (!sid) { cfg.structures.push({ id: 's' + Date.now().toString(36), name, zoneId, archived: false }); return []; }
        const s = cfg.structures.find(x => x.id === sid);
        const from = folderSegs(s); s.name = name; s.zoneId = zoneId;
        const z = cfg.zones.find(x => x.id === zoneId); const to = [safeName(z ? z.name : 'Unassigned'), safeName(name)];
        return from.join('/') === to.join('/') ? [] : [[from, to]];
      });
      ui.sheet = null; toast('Saved');
    } catch (e) { ui.sheet.busy = false; toast(e.message, 5000); }
    render();
  },
  delstruct: () => {
    const s = structById(ui.sheet.sid);
    ui.sheet = { type: 'confirm', sid: s.id, title: `Delete “${s.name}”?`, text: 'It disappears from the list on every phone. Photos already in OneDrive stay where they are.', ok: 'Delete', act: 'delstructok' };
    render();
  },
  delstructok: async () => {
    const sid = ui.sheet.sid; ui.sheet = null;
    try { await editConfig(cfg => { cfg.structures.find(x => x.id === sid).archived = true; return []; }); toast('Deleted'); } catch (e) { toast(e.message, 5000); }
  },
  addadmin: async () => {
    const v = document.getElementById('newadmin').value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return toast('Type a valid email');
    try { await editConfig(cfg => { cfg.admins = [...new Set([...(cfg.admins || []), v])]; return []; }); document.getElementById('newadmin').value = ''; toast('Admin added'); } catch (e) { toast(e.message, 5000); }
  },
  rmadmin: async d => { try { await editConfig(cfg => { cfg.admins = (cfg.admins || []).filter(a => a !== d.v); return []; }); } catch (e) { toast(e.message, 5000); } },

  // admin: zones
  zsel: d => { const E = ui.zedit; if (E.draft) return; E.zid = d.zid; E.sel = null; render(); const m = mapOf('zmap'); if (m) { m.render(); if ((E.zones.find(z => z.id === d.zid).polys || []).length) m.focusZone(d.zid); } },
  znew: () => {
    const E = ui.zedit; const id = 'z' + Date.now().toString(36);
    E.zones.push({ id, name: 'New zone', polys: [], archived: false }); E.zid = id; E.draft = []; E.draftMode = 'add'; E.dirty = true; E.sel = null;
    render(); mapOf('zmap').render();
  },
  zaddpart: () => { const E = ui.zedit; E.draft = []; E.draftMode = 'add'; E.sel = null; render(); mapOf('zmap').render(); },
  zredraw: () => { const E = ui.zedit; E.draft = []; E.draftMode = 'replace'; E.sel = null; render(); mapOf('zmap').render(); },
  zundo: () => { const E = ui.zedit; E.draft.pop(); render(); mapOf('zmap').render(); },
  zcancel: () => { const E = ui.zedit; E.draft = null; render(); mapOf('zmap').render(); },
  zfinish: () => {
    const E = ui.zedit; const z = E.zones.find(q => q.id === E.zid);
    if (E.draftMode === 'replace') z.polys = [E.draft]; else z.polys = [...(z.polys || []), E.draft];
    E.draft = null; E.dirty = true; render(); mapOf('zmap').render();
  },
  zdelcorner: () => {
    const E = ui.zedit; if (!E.sel) return; const z = E.zones.find(q => q.id === E.zid); const poly = z.polys[E.sel.p];
    if (poly.length <= 3) { z.polys.splice(E.sel.p, 1); toast('Shape removed (a shape needs 3 corners)'); } else poly.splice(E.sel.i, 1);
    E.sel = null; E.dirty = true; render(); mapOf('zmap').render();
  },
  zdel: () => {
    const E = ui.zedit; const z = E.zones.find(q => q.id === E.zid); const n = state.config.structures.filter(s => !s.archived && s.zoneId === z.id).length;
    ui.sheet = { type: 'confirm', title: `Delete zone “${z.name}”?`, text: n ? `Its ${n} structures move to “Unassigned”, and their OneDrive folders move too. You can give them a new zone in Structures.` : 'This zone has no structures.', ok: 'Delete zone', act: 'zdelok' };
    render();
  },
  zdelok: () => { const E = ui.zedit; E.zones = E.zones.filter(q => q.id !== E.zid); E.deleted = [...(E.deleted || []), E.zid]; E.zid = null; E.dirty = true; ui.sheet = null; render(); mapOf('zmap').render(); },
  zsave: async () => {
    const E = ui.zedit; const nameEl = document.getElementById('zname');
    if (nameEl && E.zid) E.zones.find(q => q.id === E.zid).name = nameEl.value.trim() || 'Unnamed zone';
    E.busy = true; render();
    try {
      await editConfig(cfg => {
        const moves = [];
        const oldZ = Object.fromEntries(cfg.zones.map(z => [z.id, z]));
        for (const z of E.zones) {
          const o = oldZ[z.id];
          if (o && o.name !== z.name && safeName(o.name) !== safeName(z.name)) moves.push([[o.name], [z.name]]);
        }
        for (const zid of E.deleted || []) {
          const o = oldZ[zid]; if (!o) continue;
          cfg.structures.filter(s => s.zoneId === zid && !s.archived).forEach(s => { moves.push([[o.name, s.name], ['Unassigned', s.name]]); s.zoneId = null; });
        }
        cfg.zones = E.zones.map(z => ({ id: z.id, name: z.name, polys: z.polys || [], archived: false }));
        return moves;
      });
      E.dirty = false; E.deleted = []; toast('Zones saved');
    } catch (e) { toast(e.message, 5000); }
    E.busy = false; render();
  },
};
function mapOf(k) { const el = kept.get(k) || (app.querySelector(`[data-keep="${k}"]`) || {}).firstElementChild; return el && el._map; }
function startZoneEdit() {
  ui.zedit = { zones: JSON.parse(JSON.stringify(zones())), zid: null, draft: null, sel: null, dirty: false, deleted: [] };
}

app.addEventListener('click', e => {
  const t = e.target.closest('[data-act]'); if (!t || !app.contains(t)) return;
  const fn = A[t.dataset.act]; if (!fn) return;
  e.preventDefault(); fn(t.dataset, t);
});
app.addEventListener('input', e => {
  const id = e.target.id;
  if (id === 'q') { ui.q = e.target.value; render(); }
  if (id === 'zq') { ui.zq = e.target.value; render(); }
  if (id === 'aq') { ui.aq = e.target.value; render(); }
  if (id === 'zname' && ui.zedit) { const z = ui.zedit.zones.find(q => q.id === ui.zedit.zid); if (z) { z.name = e.target.value; ui.zedit.dirty = true; } }
});
window.addEventListener('beforeunload', e => { if (ui.zedit && ui.zedit.dirty) { e.preventDefault(); e.returnValue = ''; } });

// ---------------------------------------------------------------- boot
async function boot() {
  route = parse();
  const params = new URLSearchParams(location.search);
  if (params.get('demo') === '1') localStorage.setItem('bpp.demo', '1');
  const notConfigured = !APP_CONFIG.clientId || APP_CONFIG.clientId.startsWith('PASTE');
  const demo = localStorage.getItem('bpp.demo') === '1';

  if (demo) {
    state.backend = new DemoBackend();
  } else if (notConfigured) {
    state.gate = V.vSignIn(true); render(); return;
  } else {
    app.innerHTML = V.vLoading('Signing in…');
    let acct = null;
    try { acct = await initAuth(); } catch (e) { console.error(e); }
    if (!acct) { state.gate = V.vSignIn(false); render(); return; }
    state.backend = new GraphBackend(APP_CONFIG.shareUrl);
  }
  state.user = state.backend.user();
  await refreshQueue();
  ui.lastTimes = await lastPhotoTimes();
  render();
  if (demo && !localStorage.getItem('bpp.demo.config')) await initProject().catch(() => {});
  await loadConfig();
  ui.lastTimes = await lastPhotoTimes(); render();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (localStorage.getItem('bpp.syncRequested') && state.queue.length && navigator.onLine) runSync();
}
window.addEventListener('online', () => { if (localStorage.getItem('bpp.syncRequested') && state.backend && !state.sync.running) runSync(); });
onChange(() => { if (!state.sync.running) lastPhotoTimes().then(m => { ui.lastTimes = m; }); });

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').then(reg => {
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw && nw.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) toast('App updated. Close and reopen to use the new version.', 6000); });
    });
  }).catch(() => {});
}
boot();
