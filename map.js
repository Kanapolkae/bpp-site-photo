// Interactive plot plan: pan, pinch-zoom, tap a zone, and (for admins) edit zone polygons.
const NS = 'http://www.w3.org/2000/svg';

export class PlanMap {
  constructor(el, o) {
    this.el = el; this.o = o; this.W = o.W; this.H = o.H;
    this.edit = o.edit || null; // { zid, draft: null | [[x,y]...], sel: null | {p,i} }
    el.classList.add('map');
    el.innerHTML = `<svg preserveAspectRatio="xMidYMid meet" role="img" aria-label="Site plan"><image x="0" y="0" width="${this.W}" height="${this.H}"></image><g class="zones"></g><g class="handles"></g></svg><div class="lbls"></div>
      <div class="zoom"><button type="button" data-z="in" aria-label="Zoom in">+</button><button type="button" data-z="out" aria-label="Zoom out">−</button></div>`;
    this.svg = el.querySelector('svg'); this.img = el.querySelector('image');
    this.gZ = el.querySelector('.zones'); this.gH = el.querySelector('.handles'); this.lbls = el.querySelector('.lbls');
    this.img.setAttribute('href', o.planUrl);
    this.view = o.view ? Object.assign({}, o.view) : this.fitView();
    this.ptrs = new Map();
    this.bind();
    this.applyView(); this.render();
    this.ro = new ResizeObserver(() => this.placeLabels()); this.ro.observe(el);
  }
  fitView() { return { x: 0, y: 0, w: this.W, h: this.H }; }
  setPlan(url) { this.img.setAttribute('href', url); }
  applyView() {
    const v = this.view;
    this.svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
    this.placeLabels();
  }
  unitsPerPx() { const r = this.svg.getBoundingClientRect(); return Math.max(this.view.w / r.width, this.view.h / r.height) || 1; }
  toSvg(cx, cy) { const p = this.svg.createSVGPoint(); p.x = cx; p.y = cy; return p.matrixTransform(this.svg.getScreenCTM().inverse()); }
  zoomAt(k, cx, cy) {
    const v = this.view; const minW = this.W / 10, maxW = this.W * 1.15;
    const nw = Math.min(maxW, Math.max(minW, v.w * k)); const kk = nw / v.w;
    const fx = cx === undefined ? v.x + v.w / 2 : cx, fy = cy === undefined ? v.y + v.h / 2 : cy;
    this.view = { x: fx - (fx - v.x) * kk, y: fy - (fy - v.y) * kk, w: nw, h: v.h * kk };
    this.clamp(); this.applyView(); this.renderHandles();
  }
  clamp() {
    const v = this.view; const mx = this.W * 0.1, my = this.H * 0.1;
    v.x = Math.min(Math.max(v.x, -mx - Math.max(0, v.w - this.W) / 2), this.W + mx - v.w + Math.max(0, v.w - this.W) / 2);
    v.y = Math.min(Math.max(v.y, -my - Math.max(0, v.h - this.H) / 2), this.H + my - v.h + Math.max(0, v.h - this.H) / 2);
  }

  bind() {
    this.el.querySelector('.zoom').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      this.zoomAt(b.dataset.z === 'in' ? 0.6 : 1 / 0.6);
    });
    this.svg.addEventListener('wheel', e => { e.preventDefault(); const p = this.toSvg(e.clientX, e.clientY); this.zoomAt(e.deltaY > 0 ? 1.15 : 0.87, p.x, p.y); }, { passive: false });
    this.svg.addEventListener('pointerdown', e => this.down(e));
    this.svg.addEventListener('pointermove', e => this.move(e));
    this.svg.addEventListener('pointerup', e => this.up(e));
    this.svg.addEventListener('pointercancel', e => this.up(e, true));
  }
  down(e) {
    this.svg.setPointerCapture(e.pointerId);
    this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const inv = this.svg.getScreenCTM().inverse();
    if (this.ptrs.size === 1) {
      const h = e.target.closest('[data-h]');
      this.g = { sx: e.clientX, sy: e.clientY, t: Date.now(), inv, view: Object.assign({}, this.view), target: e.target, moved: false, drag: null };
      if (h && this.edit && h.dataset.h === 'v') this.g.drag = { p: +h.dataset.p, i: +h.dataset.i };
    } else if (this.ptrs.size === 2) {
      const [a, b] = [...this.ptrs.values()];
      const mid = this.toSvg((a.x + b.x) / 2, (a.y + b.y) / 2);
      this.pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), view: Object.assign({}, this.view), mid };
      if (this.g) this.g.moved = true;
    }
  }
  move(e) {
    if (!this.ptrs.has(e.pointerId)) return;
    this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.ptrs.size >= 2 && this.pinch) {
      const [a, b] = [...this.ptrs.values()];
      const d1 = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const v0 = this.pinch.view; const k = Math.min(1.15 * this.W / v0.w, Math.max((this.W / 10) / v0.w, this.pinch.d0 / d1));
      const m = this.pinch.mid;
      this.view = { x: m.x - (m.x - v0.x) * k, y: m.y - (m.y - v0.y) * k, w: v0.w * k, h: v0.h * k };
      this.clamp(); this.applyView(); this.renderHandles();
      return;
    }
    const g = this.g; if (!g) return;
    if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 6) g.moved = true;
    if (!g.moved) return;
    if (g.drag) {
      const p = this.toSvg(e.clientX, e.clientY);
      const z = this.o.getZone(this.edit.zid);
      z.polys[g.drag.p][g.drag.i] = [Math.round(p.x), Math.round(p.y)];
      this.render();
      return;
    }
    const k = g.inv.a; // svg units per css px
    this.view = { x: g.view.x - (e.clientX - g.sx) * k, y: g.view.y - (e.clientY - g.sy) * k, w: g.view.w, h: g.view.h };
    this.clamp(); this.applyView();
  }
  up(e, cancel) {
    this.ptrs.delete(e.pointerId);
    if (this.ptrs.size < 2) this.pinch = null;
    const g = this.g;
    if (this.ptrs.size === 0) this.g = null;
    if (!g || cancel) return;
    if (g.drag && g.moved) { this.o.onEdit && this.o.onEdit('moved'); return; }
    if (g.moved || Date.now() - g.t > 600) return;
    this.tap(e, g.target);
  }
  tap(e, target) {
    const h = target.closest('[data-h]');
    if (this.edit) {
      if (h && h.dataset.h === 'v') { this.edit.sel = { p: +h.dataset.p, i: +h.dataset.i }; this.render(); this.o.onEdit && this.o.onEdit('select'); return; }
      if (h && h.dataset.h === 'm') {
        const z = this.o.getZone(this.edit.zid); const poly = z.polys[+h.dataset.p]; const i = +h.dataset.i;
        const a = poly[i], b = poly[(i + 1) % poly.length];
        poly.splice(i + 1, 0, [Math.round((a[0] + b[0]) / 2), Math.round((a[1] + b[1]) / 2)]);
        this.edit.sel = { p: +h.dataset.p, i: i + 1 }; this.render(); this.o.onEdit && this.o.onEdit('added'); return;
      }
      if (this.edit.draft) {
        const p = this.toSvg(e.clientX, e.clientY);
        this.edit.draft.push([Math.round(p.x), Math.round(p.y)]); this.render(); this.o.onEdit && this.o.onEdit('draft'); return;
      }
    }
    const zEl = target.closest('[data-zid]');
    if (zEl && this.o.onTap) this.o.onTap(zEl.dataset.zid);
  }

  render() {
    const zs = this.o.getZones();
    const sel = this.edit ? this.edit.zid : this.o.selected;
    let s = '';
    for (const z of zs) for (const p of z.polys || []) {
      if (p.length < 3) continue;
      s += `<polygon data-zid="${z.id}" class="zp${z.id === sel ? ' on' : ''}" points="${p.map(q => q.join(',')).join(' ')}"></polygon>`;
    }
    if (this.edit && this.edit.draft && this.edit.draft.length) {
      const d = this.edit.draft;
      s += d.length >= 3 ? `<polygon class="zp draft" points="${d.map(q => q.join(',')).join(' ')}"></polygon>`
        : `<polyline class="zp draft" fill="none" points="${d.map(q => q.join(',')).join(' ')}"></polyline>`;
    }
    this.gZ.innerHTML = s;
    this.renderHandles();
    this.placeLabels();
  }
  renderHandles() {
    if (!this.edit) { this.gH.innerHTML = ''; return; }
    const u = this.unitsPerPx(); const r = 7 * u; let s = '';
    const z = this.o.getZone(this.edit.zid);
    if (z && !this.edit.draft) (z.polys || []).forEach((poly, p) => {
      poly.forEach((a, i) => {
        const b = poly[(i + 1) % poly.length];
        s += `<circle data-h="m" data-p="${p}" data-i="${i}" class="h-m" cx="${(a[0] + b[0]) / 2}" cy="${(a[1] + b[1]) / 2}" r="${5 * u}"></circle>`;
      });
      poly.forEach((a, i) => {
        const on = this.edit.sel && this.edit.sel.p === p && this.edit.sel.i === i;
        s += `<rect data-h="v" data-p="${p}" data-i="${i}" class="h-v${on ? ' sel' : ''}" x="${a[0] - r}" y="${a[1] - r}" width="${2 * r}" height="${2 * r}" rx="${2 * u}"></rect>`;
        s += `<circle data-h="v" data-p="${p}" data-i="${i}" cx="${a[0]}" cy="${a[1]}" r="${16 * u}" fill="transparent"></circle>`;
      });
    });
    if (this.edit.draft) this.edit.draft.forEach(a => { s += `<circle class="h-m" cx="${a[0]}" cy="${a[1]}" r="${5 * u}"></circle>`; });
    this.gH.innerHTML = s;
  }
  placeLabels() {
    if (this.o.labels === false || !this.svg.getScreenCTM()) { this.lbls.innerHTML = ''; return; }
    const m = this.svg.getScreenCTM(); const r = this.el.getBoundingClientRect();
    const sel = this.edit ? this.edit.zid : this.o.selected;
    let s = '';
    this.o.getZones().forEach(z => {
      const p = (z.polys || []).find(q => q.length >= 3); if (!p) return;
      const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const X = m.a * cx + m.e - r.left, Y = m.d * cy + m.f - r.top;
      if (X < 8 || Y < 8 || X > r.width - 8 || Y > r.height - 8) return;
      s += `<span class="lbl${z.id === sel ? ' on' : ''}" style="left:${X}px;top:${Y}px">${this.o.labelFor(z)}</span>`;
    });
    this.lbls.innerHTML = s;
  }
  focusZone(zid, pad = 0.25) {
    const z = this.o.getZone(zid); const pts = (z && z.polys || []).flat(); if (!pts.length) return;
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    let w = (Math.max(...xs) - Math.min(...xs)) * (1 + pad * 2), h = (Math.max(...ys) - Math.min(...ys)) * (1 + pad * 2);
    const r = this.el.getBoundingClientRect(); const ar = r.width / r.height || 1.4;
    if (w / h < ar) w = h * ar; else h = w / ar;
    w = Math.max(w, this.W / 10); h = w / ar;
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    this.view = { x: cx - w / 2, y: cy - h / 2, w, h }; this.applyView(); this.renderHandles();
  }
  destroy() { this.ro && this.ro.disconnect(); }
}

// Small static map that shows one zone.
export function miniMap(planUrl, W, H, zones, zid) {
  const z = zones.find(q => q.id === zid); const pts = (z && z.polys || []).flat();
  let vb = `0 0 ${W} ${H}`;
  if (pts.length) {
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    let w = (Math.max(...xs) - Math.min(...xs)) * 1.6, h = (Math.max(...ys) - Math.min(...ys)) * 1.6;
    const ar = 358 / 128; if (w / h < ar) w = h * ar; else h = w / ar;
    vb = `${cx - w / 2} ${cy - h / 2} ${w} ${h}`;
  }
  const polys = zones.map(q => (q.polys || []).filter(p => p.length >= 3).map(p => `<polygon class="zp${q.id === zid ? ' on' : ''}" points="${p.map(a => a.join(',')).join(' ')}"></polygon>`).join('')).join('');
  return `<div class="minimap"><svg viewBox="${vb}" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><image href="${planUrl}" x="0" y="0" width="${W}" height="${H}"></image>${polys}</svg></div>`;
}
