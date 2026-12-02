// Photo helpers: read the date a photo was taken (EXIF), resize, and build file names.

// Returns a Date from EXIF DateTimeOriginal (or DateTime), or null.
export async function readExifDate(file) {
  try {
    const buf = await file.slice(0, 256 * 1024).arrayBuffer();
    const v = new DataView(buf);
    if (v.getUint16(0) !== 0xFFD8) return null;
    let off = 2;
    while (off + 4 < v.byteLength) {
      const marker = v.getUint16(off);
      const len = v.getUint16(off + 2);
      if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) { // "Exif"
        return parseTiff(v, off + 10);
      }
      if ((marker & 0xFF00) !== 0xFF00) break;
      off += 2 + len;
    }
  } catch (e) { /* ignore unreadable EXIF */ }
  return null;
}

function parseTiff(v, start) {
  const le = v.getUint16(start) === 0x4949;
  const u16 = o => v.getUint16(start + o, le);
  const u32 = o => v.getUint32(start + o, le);
  const readAscii = (o, n) => { let s = ''; for (let i = 0; i < n; i++) { const c = v.getUint8(start + o + i); if (!c) break; s += String.fromCharCode(c); } return s; };
  const scan = (ifd, want) => {
    const n = u16(ifd); const out = {};
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12; const tag = u16(e);
      if (want.includes(tag)) {
        const type = u16(e + 2), cnt = u32(e + 4);
        out[tag] = type === 2 ? readAscii(cnt > 4 ? u32(e + 8) : e + 8, cnt) : u32(e + 8);
      }
    }
    return out;
  };
  const ifd0 = scan(u32(4), [0x0132, 0x8769]);
  let s = null;
  if (ifd0[0x8769]) s = scan(ifd0[0x8769], [0x9003])[0x9003];
  s = s || ifd0[0x0132];
  if (!s) return null;
  const m = s.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return isNaN(d) ? null : d;
}

async function loadBitmap(blob) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { /* fall back */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image(); img.decoding = 'async'; img.src = url; await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

// Resize so the long side is at most maxSide. Returns a JPEG blob.
export async function shrink(blob, maxSide = 2560, quality = 0.85) {
  const bmp = await loadBitmap(blob);
  const w = bmp.width, h = bmp.height;
  const k = Math.min(1, maxSide / Math.max(w, h));
  if (k === 1 && blob.type === 'image/jpeg' && blob.size < 3.5 * 1024 * 1024) return blob;
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  return await new Promise(r => c.toBlob(r, 'image/jpeg', quality));
}

// Small preview for the review grid (keeps memory low on phones).
export async function thumb(blob, side = 360) { return shrink(blob, side, 0.7); }

const p2 = n => String(n).padStart(2, '0');
export function fileNameFor(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.jpg`;
}

// OneDrive does not allow some characters in names.
export function safeName(s) {
  return String(s).replace(/[\\/:*?"<>|#%]/g, '-').replace(/\s+/g, ' ').replace(/[ .]+$/, '').trim() || 'Untitled';
}
