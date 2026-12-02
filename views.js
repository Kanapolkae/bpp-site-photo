// Screen templates. Each returns HTML. Actions are wired in main.js through data-act attributes.
import { icon } from './icons.js';
import { APP_CONFIG, APP_VERSION } from './config.js';
import {
  state, zones, structures, zoneById, structById, structsInZone, zoneNo, isAdmin, folderSegs, pendingFor,
} from './store.js';
import { miniMap } from './map.js';
import { photoBlob } from './store.js';

export const ui = { q: '', zq: '', aq: '', sheet: null, lastTimes: {}, thumbs: new Map(), zedit: null };

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const back = (href = '#/') => `<a class="circ" href="${href}" aria-label="Back">${icon('back', 22, '#fff', 2)}</a>`;
const topbar = (title, sub, right = '', backHref) => `<header class="topbar">${back(backHref)}<div class="t"><div class="title">${esc(title)}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${right}</header>`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function shortTime(t) {
  const d = new Date(t); const hm = d.toTimeString().slice(0, 5);
  return d.toDateString() === new Date().toDateString() ? hm : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' ' + hm;
}
export function ago(t) {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  const hm = d.toTimeString().slice(0, 5);
  const day = 864e5, d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (t >= d0) return 'Today ' + hm;
  if (t >= d0 - day) return 'Yesterday ' + hm;
  const n = Math.ceil((d0 - t) / day);
  return n <= 7 ? `${n} days ago` : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function thumbUrl(item) {
  if (!ui.thumbs.has(item.id)) ui.thumbs.set(item.id, URL.createObjectURL(photoBlob(item)));
  return ui.thumbs.get(item.id);
}

function actions(sid) {
  return `<button class="circ" data-act="pick" data-sid="${sid}" aria-label="Choose photos from library">${icon('gal', 20)}</button>
    <a class="circ primary" href="#/camera/${sid}" aria-label="Take photos">${icon('cam', 20, '#fff', 1.9)}</a>`;
}
function structRow(s, showZone) {
  const n = pendingFor(s.id).length; const t = ui.lastTimes[s.id];
  const z = zoneById(s.zoneId);
  const meta = [showZone && z ? esc(z.name) : '', n ? `<span style="color:#7DD3FC">${plural(n, 'photo')} to sync</span>` : (t ? 'Last photo ' + ago(t) : 'No photos yet')].filter(Boolean).join(' · ');
  return `<div class="row"><div class="main"><div class="name">${esc(s.name)}</div><div class="meta">${meta}</div></div><div class="acts">${actions(s.id)}</div></div>`;
}
const match = (q, ...xs) => { const t = q.trim().toLowerCase(); return !t || t.split(/\s+/).every(w => xs.some(x => (x || '').toLowerCase().includes(w))); };

// ------------------------------------------------------------------ gates
export function vSignIn(notConfigured) {
  return `<section class="screen hero"><div class="grow"></div>
  <div style="padding:0 24px">
    <div class="over">${esc(APP_CONFIG.projectName)}</div>
    <h1 class="big">Site Photos</h1>
    <p class="note" style="font-size:15px;margin:14px 0 0;max-width:320px">Take photos by structure. They sync to the shared OneDrive folder, sorted by date and time.</p>
  </div>
  <div style="padding:36px 16px 8px;display:flex;flex-direction:column;gap:10px">
    ${notConfigured ? `<div class="banner warn">This copy of the app is not set up yet. Fill in <span class="mono">config.js</span> as the guide shows. You can try demo mode now.</div>` :
      `<button class="btn" data-act="signin">${icon('user', 20, '#fff', 2)}Sign in with Microsoft</button>`}
    <button class="btn ghost" data-act="demo">Try demo mode</button>
  </div></section>`;
}

export function vLoading(msg = 'Loading…') {
  return `<section class="screen"><div class="grow center" style="justify-content:center"><div class="spin"></div><div class="note">${esc(msg)}</div></div></section>`;
}

export function vSetup() {
  const st = state.configStatus;
  if (st === 'missing') {
    return `<section class="screen">${topbar('Set up project', esc(state.user ? state.user.email : ''), '', '#/menu')}
    <div style="padding:8px 24px" class="note">
      <p style="font-size:15px;color:#fff">The shared folder has no project data yet.</p>
      <p>Tap below to create it. The app writes <span class="mono">_app/config.json</span> into the OneDrive folder with 12 zones and 105 structures from L3 Schedule Rev I, and the zone boundaries on Plot Plan BPP-YOO-O-IA-0250.</p>
      <p>You become the admin. You can edit zones and structures later.</p>
    </div><div class="grow"></div>
    <div style="padding:0 16px"><button class="btn" data-act="init">Create project data</button></div></section>`;
  }
  const msg = state.configError || 'Unknown error';
  let hint = 'Check your connection and try again.';
  if (/403|denied|access/i.test(msg)) hint = `You do not have access to the shared folder yet. Ask the owner to share "BPP Site Photos" with ${esc(state.user && state.user.email)} as "Can edit".`;
  if (/link is not set/i.test(msg)) hint = 'Paste the OneDrive folder link into config.js (guide step 6).';
  if (/404|not found|itemNotFound/i.test(msg)) hint = 'The folder link did not work. Check the link in config.js, and that the folder is shared with you.';
  return `<section class="screen">${topbar('Cannot open project', '', '', '#/menu')}
    <div style="padding:8px 16px"><div class="banner warn">${esc(msg)}</div><p class="note" style="padding:0 8px">${hint}</p></div>
    <div class="grow"></div><div style="padding:0 16px;display:flex;flex-direction:column;gap:10px"><button class="btn" data-act="reload">Try again</button><a class="btn ghost" href="#/menu">Settings</a></div></section>`;
}

// ------------------------------------------------------------------ home
export function vHome() {
  const q = ui.q; const total = structures().length;
  const pending = state.queue.length; const sy = state.sync;
  const pill = sy.running ? `<a class="pill" href="#/done"><span class="dot busy"></span>Syncing ${sy.done}/${sy.total}</a>`
    : pending ? `<a class="pill" href="#/queue"><span class="dot"></span>${pending} to sync</a>`
      : `<span class="pill" style="opacity:.75">${icon('check', 16, '#fff', 2)}All synced</span>`;
  const lastSid = localStorage.getItem('bpp.lastSid'); const last = lastSid && structById(lastSid);
  let results = '';
  if (q.trim()) {
    const zmap = Object.fromEntries(zones().map(z => [z.id, z.name]));
    const hits = structures().filter(s => match(q, s.name, zmap[s.zoneId])).slice(0, 40);
    results = `<div class="card results">${hits.length ? hits.map(s => structRow(s, true)).join('') : `<div class="empty">No structure matches “${esc(q)}”</div>`}</div>`;
  }
  return `<section class="screen hero">
  <header style="padding:18px 20px 0;display:flex;justify-content:space-between;align-items:center">
    <a class="circ" href="#/menu" aria-label="Menu and settings">${icon('menu', 20, '#fff', 2)}</a>${pill}
  </header>
  ${state.backend.demo ? '<div class="banner" style="margin-top:12px">Demo mode. Photos stay on this phone and are not sent to OneDrive.</div>' : ''}
  ${q.trim() ? '' : `<div style="padding:64px 24px 0"><div class="over">${esc(APP_CONFIG.projectName)}</div><h1 class="big">Where are you<br>shooting today?</h1></div>`}
  <div class="grow"></div>
  ${q.trim() ? `<div class="label" style="padding-top:18px"><span>${plural(structures().filter(s => match(q, s.name, (zoneById(s.zoneId) || {}).name)).length, 'result')}</span></div>${results}` : `
  <div class="tiles">
    <a class="tile" href="#/plan"><span class="ic">${icon('map', 18)}</span><span><span class="tt">Site plan</span><span class="ts">Pick a zone on the map</span></span></a>
    <a class="tile" href="#/plan?list=1"><span class="ic">${icon('list', 18)}</span><span><span class="tt">All zones</span><span class="ts">${zones().length} zones · ${total} structures</span></span></a>
    ${last ? `<a class="tile" href="#/camera/${last.id}"><span class="ic">${icon('clock', 18)}</span><span><span class="tt">${esc(last.name)}</span><span class="ts">Last used · ${esc((zoneById(last.zoneId) || {}).name || '')}</span></span></a>`
      : `<a class="tile" href="#/plan"><span class="ic">${icon('clock', 18)}</span><span><span class="tt">Last used</span><span class="ts">Nothing yet</span></span></a>`}
    <a class="tile" href="#/queue"><span class="ic">${icon('cloud', 18)}</span><span><span class="tt">Sync queue</span><span class="ts">${pending ? plural(pending, 'photo') + ' waiting' : 'Nothing waiting'}</span></span></a>
  </div>`}
  <div class="dock"><label class="searchbar">${icon('search', 20, 'rgba(255,255,255,.44)')}<input id="q" type="text" enterkeyhint="search" autocomplete="off" placeholder="Search ${total} structures" value="${esc(q)}" aria-label="Search structures">
    ${q ? `<button class="clear" data-act="clearq" aria-label="Clear search">${icon('x', 18)}</button>` : ''}</label></div>
  </section>`;
}

// ------------------------------------------------------------------ plan + zones
export function vPlan() {
  const zs = zones();
  const rows = zs.map((z, i) => `<a class="rowlink" href="#/zone/${z.id}"><span class="num">${i + 1}</span><span class="name">${esc(z.name)}</span>
    <span class="cnt">${structsInZone(z.id).length}${(z.polys || []).length ? '' : ' · site-wide'}</span>${icon('chev', 18, 'rgba(255,255,255,.44)')}</a>`).join('');
  return `<section class="screen">${topbar('Select zone', esc((state.config.plan || {}).title || 'Site plan'))}
    <div data-keep="planmap"></div>
    <div class="label"><span>${plural(zs.length, 'zone')}</span><span class="r">Drag · pinch to zoom</span></div>
    <div class="card" id="zonelist">${rows}</div></section>`;
}

export function vZone(zid) {
  const z = zoneById(zid); if (!z) return vMissing();
  const list = structsInZone(zid).filter(s => match(ui.zq, s.name));
  const plan = state.config.plan;
  return `<section class="screen">${topbar(z.name, `Zone ${zoneNo(zid)} · ${plural(structsInZone(zid).length, 'structure')}`, '', '#/plan')}
    ${(z.polys || []).length ? miniMap(state.planUrl, plan.width, plan.height, zones(), zid) : ''}
    <div class="label"><span>Structures</span></div>
    <div class="card">${list.length ? list.map(s => structRow(s)).join('') : '<div class="empty">No structures here</div>'}</div>
    <div class="grow"></div>
    <div class="dock"><label class="searchbar">${icon('search', 20, 'rgba(255,255,255,.44)')}<input id="zq" type="text" autocomplete="off" placeholder="Search this zone" value="${esc(ui.zq)}" aria-label="Search this zone"></label></div>
  </section>`;
}
const vMissing = () => `<section class="screen">${topbar('Not found')}<div class="empty">This item no longer exists. It may have been deleted by an admin.</div></section>`;

// ------------------------------------------------------------------ camera
export function vCamera(sid) {
  const s = structById(sid); if (!s) return vMissing();
  const items = pendingFor(sid); const last = items[items.length - 1];
  return `<section class="screen black">
  <header class="topbar"><a class="circ" href="#/review/${sid}" aria-label="Close camera">${icon('x', 20, '#fff', 2)}</a>
    <div class="t"><div class="title">${esc(s.name)}</div><div class="sub">${esc((zoneById(s.zoneId) || {}).name || '')}</div></div>
    <button class="circ" data-act="nativecam" data-sid="${sid}" aria-label="Use the phone camera app">${icon('phone', 20)}</button></header>
  <div data-keep="cam"></div>
  <div class="shutterbar">
    <a class="lastthumb" href="#/review/${sid}" aria-label="Review photos" style="${last ? `background-image:url(${thumbUrl(last)})` : ''}"></a>
    <button class="shutter" data-act="shoot" data-sid="${sid}" aria-label="Take photo"><span></span></button>
    <a class="btn small" href="#/review/${sid}" style="height:48px;border-radius:24px;padding:0 20px;box-shadow:0 6px 18px rgba(37,99,235,.45)">Done${items.length ? ` (${items.length})` : ''}</a>
  </div></section>`;
}

// ------------------------------------------------------------------ review + sync
export function vReview(sid) {
  const s = structById(sid); if (!s) return vMissing();
  const items = pendingFor(sid); const all = state.queue.length; const others = all - items.length;
  const tiles = items.map(it => `<div class="ph" style="background-image:url(${thumbUrl(it)})">
      <button class="x" data-act="rm" data-id="${it.id}" aria-label="Remove photo">${icon('x', 13, '#fff', 2.2)}</button>
      <span class="t">${shortTime(it.takenAt)}</span>${it.error ? `<span class="err">${it.error === 'unreadable' ? 'Unreadable · delete and re-add' : 'Not uploaded yet'}</span>` : ''}</div>`).join('');
  const segs = folderSegs(s);
  return `<section class="screen">${topbar(s.name, `${esc((zoneById(s.zoneId) || {}).name || '')} · ${plural(items.length, 'photo')}`, '', `#/zone/${s.zoneId}`)}
    <div class="grid3">${tiles}
      <a class="ph add" href="#/camera/${sid}" aria-label="Take more photos">${icon('cam', 22, 'rgba(255,255,255,.64)')}Camera</a>
      <button class="ph add" data-act="pick" data-sid="${sid}" aria-label="Add from library">${icon('gal', 22, 'rgba(255,255,255,.64)')}Library</button>
    </div>
    ${items.length > 1 && !state.sync.running ? `<div style="padding:14px 16px 0;text-align:right"><button class="btn small danger" style="height:38px;padding:0 14px" data-act="clearsid" data-sid="${sid}">Delete all ${items.length}</button></div>` : ''}
    <div class="grow" style="min-height:20px"></div>
    <div class="card"><div style="padding:16px 18px;display:flex;gap:12px;align-items:flex-start">${icon('folder', 20, '#4C8DFF')}
      <div style="flex:1;min-width:0"><div class="note">Saves to OneDrive</div><div style="font-size:15px;font-weight:500;line-height:1.45;margin-top:3px">BPP Site Photos / ${esc(segs[0])} / ${esc(segs[1])}</div></div></div></div>
    <div style="padding:14px 16px 0">
      <button class="btn" data-act="sync" ${all ? '' : 'disabled'}>${icon('sync', 22, '#fff', 2)}Sync ${plural(all, 'photo')}</button>
      <p class="note" style="text-align:center;margin:12px 0 0">${others ? `Includes ${plural(others, 'photo')} from other structures. ` : ''}No signal? Tap anyway. Photos wait on the phone and upload when you are back online.</p>
    </div>${sheetHtml()}</section>`;
}

export function vQueue() {
  const by = {}; state.queue.forEach(q => { (by[q.sid] = by[q.sid] || []).push(q); });
  const rows = Object.entries(by).map(([sid, its]) => {
    const s = structById(sid); const err = its.filter(i => i.error).length;
    return `<a class="rowlink" href="#/review/${sid}"><span class="num">${its.length}</span><span class="name">${esc(s ? s.name : its[0].fallbackSegs[1])}<span style="display:block;font-size:13px;color:${err ? '#FCA5A5' : 'rgba(255,255,255,.64)'};font-weight:400">${err ? plural(err, 'photo') + ' failed last time · ' : ''}${esc(s ? (zoneById(s.zoneId) || {}).name : its[0].fallbackSegs[0])}</span></span>${icon('chev', 18, 'rgba(255,255,255,.44)')}</a>`;
  }).join('');
  const sy = state.sync;
  return `<section class="screen">${topbar('Sync queue', state.queue.length ? plural(state.queue.length, 'photo') + ' on this phone' : 'Nothing waiting',
    state.queue.length && !sy.running ? `<button class="btn small danger" style="height:40px;padding:0 14px" data-act="clearall">Delete all</button>` : '')}
    ${sy.running ? `<div class="banner">Syncing · ${sy.done} of ${sy.total} done${sy.step ? '<br><span style="color:rgba(255,255,255,.64)">' + esc(sy.step) + '</span>' : ''}</div>` : ''}
    ${!sy.running && sy.error ? `<div class="banner warn">${esc(sy.error)}</div>` : ''}
    ${rows ? `<div class="card">${rows}</div>` : `<div class="empty" style="padding-top:60px">${icon('check', 36, '#4C8DFF', 2)}<p>All photos are in OneDrive.</p></div>`}
    <div class="grow"></div>
    ${state.queue.length ? `<div style="padding:16px 16px 0">${sy.running ? `<button class="btn ghost" data-act="stopsync" ${sy.cancel ? 'disabled' : ''}>Stop sync now</button>` : `<button class="btn" data-act="sync">${icon('sync', 22, '#fff', 2)}Sync ${plural(state.queue.length, 'photo')}</button>`}</div>` : ''}
    ${sheetHtml()}
  </section>`;
}

export function vDone() {
  const sy = state.sync;
  if (sy.running) {
    const pct = sy.total ? Math.round(sy.done / sy.total * 100) : 0;
    return `<section class="screen"><div class="grow center" style="justify-content:center;padding:0 32px">
      <div class="spin" style="width:40px;height:40px;border-width:3px"></div>
      <div style="font-size:24px;font-weight:600;letter-spacing:-.4px">${sy.cancel ? 'Stopping…' : `Synced ${sy.done} of ${sy.total}`}</div>
      <div class="bar" style="width:100%"><i style="width:${pct}%"></i></div>
      <p class="note" style="min-height:42px">${esc(sy.step || '')}${sy.failed ? `<br><span style="color:#FCA5A5">${sy.failed} failed · will stay in the queue</span>` : ''}</p>
      <p class="note">You can leave this screen. Keep the app open until it finishes.</p></div>
      <div style="padding:0 16px;display:flex;flex-direction:column;gap:10px"><button class="btn ghost" data-act="stopsync" ${sy.cancel ? 'disabled' : ''}>Stop sync now</button><a class="btn ghost" href="#/">Back to home</a></div></section>`;
  }
  const batch = sy.lastBatch || [];
  const groups = {}; batch.forEach(r => { const k = r.segs.join(' / '); (groups[k] = groups[k] || []).push(r); });
  const list = Object.entries(groups).map(([k, rs]) => `<div class="rowlink" style="align-items:flex-start">${icon('folder', 19, '#4C8DFF')}<span class="name" style="font-size:15px">${esc(k)}
      <span class="mono" style="display:block;font-size:13px;color:rgba(255,255,255,.64);margin-top:4px;line-height:1.6">${rs.map(r => esc(r.name)).join('<br>')}</span></span></div>`).join('');
  const ok = batch.length; const left = state.queue.length;
  return `<section class="screen">
    <div class="center" style="padding:48px 24px 8px">
      ${left && !ok ? `<span class="okmark" style="background:#7f1d1d;box-shadow:none">${icon('x', 30, '#fff', 2.4)}</span>` : `<span class="okmark">${icon('check', 30, '#fff', 2.4)}</span>`}
      <div style="font-size:28px;font-weight:600;letter-spacing:-.6px;margin-top:8px">${ok ? plural(ok, 'photo') + ' synced' : 'Nothing uploaded'}</div>
      <div class="note">${left ? `${plural(left, 'photo')} still waiting. ${esc(sy.error || '')}` : 'Zone folder / structure folder. File names start with the date and time taken, so they sort in order.'}</div>
    </div>
    ${list ? `<div class="label"><span>OneDrive / BPP Site Photos</span></div><div class="card">${list}</div>` : ''}
    <div class="grow"></div>
    <div style="padding:16px 16px 0;display:flex;flex-direction:column;gap:10px">
      ${left ? `<button class="btn" data-act="sync">Try again</button>` : ''}
      ${!state.backend.demo && batch.length ? `<button class="btn ghost" data-act="openfolder" data-path="${esc(batch[0].segs.join('/'))}">${icon('ext', 18)}Open in OneDrive</button>` : ''}
      <a class="btn ghost" href="#/">Back to home</a>
    </div></section>`;
}

// ------------------------------------------------------------------ menu / settings
export function vMenu() {
  const u = state.user || {}; const adm = isAdmin();
  return `<section class="screen">${topbar('Settings', '', '', '#/')}
    <div class="card"><div class="row"><div class="circ" style="background:rgba(255,255,255,.1)">${icon('user', 20)}</div><div class="main"><div class="name">${esc(u.name || '')}</div><div class="meta">${esc(u.email || '')}${state.backend.demo ? ' · demo mode' : ''}</div></div></div></div>
    <div class="label"><span>Photo size</span></div>
    <div style="padding:0 16px"><div class="seg"><button class="${state.settings.size === 'optimized' ? 'on' : ''}" data-act="size" data-v="optimized">Optimized</button><button class="${state.settings.size === 'original' ? 'on' : ''}" data-act="size" data-v="original">Original</button></div>
    <p class="note" style="margin:10px 8px 0">Optimized: long side 2560 px, about 1–1.5 MB per photo. Sharp enough to read rebar tags, and uploads fast on site. Original: full size, about 3–6 MB.</p></div>
    ${adm ? `<div class="label"><span>Admin</span></div><div class="card">
      <a class="rowlink" href="#/admin">${icon('list', 20)}<span class="name">Structures</span><span class="cnt">${structures().length}</span>${icon('chev', 18, 'rgba(255,255,255,.44)')}</a>
      <a class="rowlink" href="#/admin/zones">${icon('poly', 20)}<span class="name">Zone boundaries</span><span class="cnt">${zones().length}</span>${icon('chev', 18, 'rgba(255,255,255,.44)')}</a></div>` : ''}
    <div class="label"><span>OneDrive</span></div><div class="card">
      ${state.backend.demo ? '' : `<button class="rowlink" style="width:100%;background:none;border:0;border-bottom:1px solid var(--line);text-align:left" data-act="openfolder" data-path="">${icon('ext', 20)}<span class="name">Open BPP Site Photos folder</span></button>`}
      <button class="rowlink" style="width:100%;background:none;border:0;text-align:left" data-act="reload">${icon('sync', 20)}<span class="name">Reload zones and structures</span></button></div>
    <div class="grow"></div>
    <div style="padding:20px 16px 0;display:flex;flex-direction:column;gap:10px">
      ${state.backend.demo ? '<button class="btn ghost" data-act="leavedemo">Leave demo mode</button>' : '<button class="btn ghost" data-act="signout">Sign out</button>'}
      <p class="note" style="text-align:center;margin:4px 0 0">BPP Site Photos ${APP_VERSION}${state.config && state.config.updatedAt ? ` · list updated ${new Date(state.config.updatedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}` : ''}</p>
    </div></section>`;
}

// ------------------------------------------------------------------ admin: structures
export function vAdmin() {
  if (!isAdmin()) return `<section class="screen">${topbar('Structures', '', '', '#/menu')}<div class="empty">Only admins can edit the list.</div></section>`;
  const groups = [...zones(), { id: null, name: 'Unassigned' }].map(z => {
    const ss = structures().filter(s => (s.zoneId || null) === z.id && match(ui.aq, s.name, z.name));
    if (!ss.length && (z.id === null || ui.aq)) return '';
    return `<div class="label"><span>${z.id ? zoneNo(z.id) + ' · ' : ''}${esc(z.name)}</span><span class="r">${ss.length}</span></div>
    <div class="card">${ss.map(s => `<div class="row"><div class="main"><div class="name">${esc(s.name)}</div></div>
      <button class="circ" style="background:transparent;border:0" data-act="editstruct" data-sid="${s.id}" aria-label="Edit ${esc(s.name)}">${icon('edit', 18, 'rgba(255,255,255,.64)')}</button></div>`).join('') || '<div class="empty">No structures</div>'}</div>`;
  }).join('');
  const admins = (state.config.admins || []);
  return `<section class="screen">${topbar('Structures', `${plural(structures().length, 'structure')} · ${plural(zones().length, 'zone')}`,
    `<button class="btn small" data-act="addstruct">${icon('plus', 17, '#fff', 2.2)}Add</button>`, '#/menu')}
    <label class="searchbar" style="height:50px;border-radius:16px">${icon('search', 20, 'rgba(255,255,255,.44)')}<input id="aq" type="text" autocomplete="off" placeholder="Find a structure" value="${esc(ui.aq)}" aria-label="Find a structure"></label>
    ${groups}
    ${state.backend.demo ? '' : `<div class="label"><span>Admins</span></div><div class="card">
      ${admins.map(a => `<div class="row"><div class="main"><div class="name" style="font-size:15px">${esc(a)}</div></div>${admins.length > 1 ? `<button class="circ" style="background:transparent;border:0" data-act="rmadmin" data-v="${esc(a)}" aria-label="Remove admin ${esc(a)}">${icon('x', 18, 'rgba(255,255,255,.64)')}</button>` : ''}</div>`).join('')}
      <div class="row"><input class="input" id="newadmin" type="email" placeholder="name@outlook.com" aria-label="New admin email"><button class="btn small" data-act="addadmin">Add</button></div></div>`}
    ${sheetHtml()}</section>`;
}

function sheetHtml() {
  const sh = ui.sheet; if (!sh) return '';
  if (sh.type === 'struct') {
    const s = sh.sid ? structById(sh.sid) : null;
    const opts = zones().map(z => `<option value="${z.id}" ${(s ? s.zoneId : sh.zoneId) === z.id ? 'selected' : ''}>${zoneNo(z.id)} · ${esc(z.name)}</option>`).join('');
    return `<div class="scrim" data-act="closesheet"></div><div class="sheet" role="dialog" aria-label="${s ? 'Edit structure' : 'Add structure'}"><div class="grab"></div>
      <h2>${s ? 'Edit structure' : 'Add structure'}</h2>
      <div class="field"><label for="sname">Structure name</label><input class="input" id="sname" value="${esc(s ? s.name : '')}" placeholder="e.g. Fire Water Pump House" autocomplete="off"></div>
      <div class="field"><label for="szone">Zone</label><select class="input" id="szone">${opts}</select></div>
      <p class="note" style="margin:0">${s ? 'Renaming also renames the OneDrive folder. Deleting only hides the structure. Its photos stay in OneDrive.' : 'A folder is created in OneDrive when the first photo is synced.'}</p>
      ${sh.busy ? '<div class="center"><div class="spin"></div></div>' : `<div class="btns">${s ? '<button class="btn danger" data-act="delstruct">Delete</button>' : ''}<button class="btn" data-act="savestruct">Save</button></div>`}
    </div>`;
  }
  if (sh.type === 'confirm') {
    return `<div class="scrim" data-act="closesheet"></div><div class="sheet" role="alertdialog"><div class="grab"></div><h2>${esc(sh.title)}</h2><p class="note" style="margin:0">${esc(sh.text)}</p>
      <div class="btns"><button class="btn ghost" data-act="closesheet">Cancel</button><button class="btn" style="background:#B91C1C;box-shadow:none" data-act="${sh.act}">${esc(sh.ok)}</button></div></div>`;
  }
  return '';
}

// ------------------------------------------------------------------ admin: zone editor
export function vZoneEdit() {
  if (!isAdmin()) return `<section class="screen">${topbar('Zone boundaries', '', '', '#/menu')}<div class="empty">Only admins can edit zones.</div></section>`;
  const E = ui.zedit; const z = E.zones.find(q => q.id === E.zid);
  const chips = E.zones.map((q, i) => `<button class="chip${q.id === E.zid ? ' on' : ''}" data-act="zsel" data-zid="${q.id}">${i + 1} · ${esc(q.name)}${(q.polys || []).length ? '' : ' ·  no shape'}</button>`).join('');
  let panel;
  if (E.draft) {
    panel = `<p class="note" style="margin:0">Tap the plan to place corners, in order around the area. ${E.draft.length} ${E.draft.length === 1 ? 'corner' : 'corners'} so far.</p>
      <div class="btns"><button class="btn ghost" data-act="zundo" ${E.draft.length ? '' : 'disabled'}>Undo</button><button class="btn ghost" data-act="zcancel">Cancel</button></div>
      <button class="btn" data-act="zfinish" ${E.draft.length >= 3 ? '' : 'disabled'}>Finish shape</button>`;
  } else if (z) {
    panel = `<div class="field"><label for="zname">Zone name</label><input class="input" id="zname" value="${esc(z.name)}" autocomplete="off"></div>
      <p class="note" style="margin:0">Drag a white square to move a corner. Tap a blue dot to add a corner. Tap a corner, then “Delete corner”.</p>
      <div class="btns"><button class="btn ghost" data-act="zaddpart">Add part</button><button class="btn ghost" data-act="zredraw">Redraw</button></div>
      <div class="btns"><button class="btn ghost" data-act="zdelcorner" ${E.sel ? '' : 'disabled'}>Delete corner</button><button class="btn danger" data-act="zdel">Delete zone</button></div>`;
  } else panel = '<p class="note">Pick a zone below, or tap New.</p>';
  return `<section class="screen">${topbar('Zone boundaries', E.dirty ? '<span style="color:#7DD3FC">Unsaved changes</span>' : 'Tap a zone to edit', `<button class="btn small" data-act="znew">${icon('plus', 17, '#fff', 2.2)}New</button>`, '#/menu')}
    <div data-keep="zmap"></div>
    <div class="chips">${chips}</div>
    <div style="padding:16px;display:flex;flex-direction:column;gap:12px">${panel}</div>
    <div class="grow"></div>
    <div style="padding:0 16px">${E.busy ? '<div class="center"><div class="spin"></div></div>' : `<button class="btn" data-act="zsave" ${E.dirty && !E.draft ? '' : 'disabled'}>Save zones</button>`}</div>
    ${sheetHtml()}</section>`;
}
