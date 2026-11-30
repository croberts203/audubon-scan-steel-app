/* Audubon Scan Steel App (Steel Sizer) — size steel members from a laser scan and export the frame to STAAD and RISA.
   Coordinates in ft (z up). Section dimensions in inches. Shapes: AISC v14.1, EN 10365, UB/UC.
   Point clouds: E57 (js/e57.js) / PTS / XYZ / TXT / CSV / LAS exported from ReCap, Navisworks or the scanner software. */
{
const $ = id => document.getElementById(id);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (x, d = 2) => isFinite(x) ? Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—';
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} } };
const LIBS = [
  { id: 'aisc', label: 'AISC v14.1', file: 'data/aisc-v14.1.json', staad: true },
  { id: 'en', label: 'European EN 10365', file: 'data/en-10365.json' },
  { id: 'uk', label: 'British UB / UC', file: 'data/uk-ub-uc.json' },
  { id: 'v16', label: 'AISC v16.0' }, { id: 'hist', label: 'AISC Historic v16.0H' }];
const LIBNAME = { aisc: 'AISC v14.1', en: 'EN 10365', uk: 'UB/UC' };
// Mill rolling tolerances on d and bf, [over, under] in inches, by the standard each table is rolled to.
//  ASTM A6 (AISC Manual Tables 1-22 and 1-23): W and HP, d +1/8 −1/8, bf +1/4 −3/16;
//    S and M by nominal depth: 3–7 in d +3/32 −1/16, bf ±1/8; over 7–14 d +1/8 −3/32, bf ±5/32;
//    over 14–24 d +3/16 −1/8, bf ±3/16.
//  EN 10034 Table 1 (European and British I/H sections), mm: h ≤ 180 +3 −2; ≤ 400 +4 −2; ≤ 700 +5 −3;
//    over 700 ±5. b ≤ 110 +4 −1; ≤ 210 +4 −2; ≤ 325 ±4; over 325 +6 −5.
const MM = 1 / 25.4;
const tolRow = (x, rows) => (rows.find(r => x <= r[0] + 1e-9) || rows[rows.length - 1]).slice(1);
function millTol(s) {
  if (s.lib === 'en' || s.lib === 'uk') {
    const h = s.d / MM, b = s.bf / MM;
    return { std: 'EN 10034', d: tolRow(h, [[180, 3, 2], [400, 4, 2], [700, 5, 3], [1e9, 5, 5]]).map(v => v * MM),
      bf: tolRow(b, [[110, 4, 1], [210, 4, 2], [325, 4, 4], [1e9, 6, 5]]).map(v => v * MM) };
  }
  if (/^[SM]/.test(s.type || s.label)) {
    const r = tolRow(s.d, [[7, 3 / 32, 1 / 16, 1 / 8, 1 / 8], [14, 1 / 8, 3 / 32, 5 / 32, 5 / 32], [1e9, 3 / 16, 1 / 8, 3 / 16, 3 / 16]]);
    return { std: 'ASTM A6', d: [r[0], r[1]], bf: [r[2], r[3]] };
  }
  return { std: 'ASTM A6', d: [0.125, 0.125], bf: [0.25, 0.1875] };
}
const UNIT = { ft: 1, m: 3.28084, mm: 0.00328084, in: 1 / 12 };
let MAXPTS = 400000;                                    // display copy; members are read from the file at full resolution
const COL = { matched: '#1a7f37', set: '#1240e0', lightest: '#b86e00', none: '#c62828' };
let SHAPES = [], cloud = null, sel = -1, mode = 'select', picks = [];
const cam = { yaw: -0.7, pitch: 0.55, zoom: 1, px: 0, py: 0 };

// ---------------------------------------------------------------- projects
let projects = store.get('sizer.projects') || [], cur = store.get('sizer.current');
if (!projects.length) { projects = [{ id: 'p' + Date.now(), name: 'First project', libs: ['aisc'], members: [] }]; cur = projects[0].id; }
const P = () => projects.find(p => p.id === cur) || projects[0];
const saveAll = () => { store.set('sizer.projects', projects); store.set('sizer.current', cur); };
function renderProjects() {
  $('proj').innerHTML = projects.map(p => `<option value="${esc(p.id)}"${p.id === P().id ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
  $('pname').value = P().name;
  if ($('reg')) $('reg').value = regErr();
  $('libs').innerHTML = LIBS.map(l => l.file
    ? `<label class="chk"><input type="checkbox" data-lib="${l.id}"${P().libs.includes(l.id) ? ' checked' : ''}> ${esc(l.label)}</label>`
    : `<label class="chk na"><input type="checkbox" disabled> ${esc(l.label)} (not loaded yet)</label>`).join('');
}

// ---------------------------------------------------------------- matching
const shapesOn = () => SHAPES.filter(s => P().libs.includes(s.lib));
// Thickness tolerance: the scan tolerance when tf/tw were read off the scan; a gauge tolerance
// when they were measured with a UT thickness gauge (tw) or a caliper at the flange tip (tf).
// Thicknesses read from the scan also carry the registration error between scanner setups: a
// flange's outer face and inner face are usually seen from different setups, so any offset between
// those setups is added straight onto tf or tw. Enter it from the registration report (ReCap,
// Cyclone, SCENE); 1/8 in (3 mm) by default, 0 for a single setup.
const regErr = () => { const v = P().regErr; return v == null || v === '' || isNaN(+v) ? 0.125 : Math.max(0, +v); };
const thkTol = m => m.tsrc === 'gauge' ? (+m.gtol || 0.02) : (m.ttol != null && m.ttol !== '' ? +m.ttol + regErr() : (+m.tol || 0.125) + regErr());
function dimRows(m, s) {
  const t = +m.tol || 0.125, tt = thkTol(m), rows = [];
  const add = (k, meas, tab, plus, minus) => {
    if (meas == null || meas === '' || tab == null) return rows.push({ k, meas, tab, st: 'not measured', plus, minus });
    const d = meas - tab; rows.push({ k, meas: +meas, tab, diff: d, plus, minus, st: d <= plus + 1e-9 && d >= -minus - 1e-9 ? 'pass' : 'flag' });
  };
  const mt = millTol(s);
  // a scan can miss up to one point spacing at a flange edge or face, so d and bf read from the scan
  // may be short (never long) by the point spacing near the member
  const sp = m.dsrc === 'scan' && +m.sp > 0 ? +m.sp : 0;
  add('d', m.d, s.d, mt.d[0] + t, mt.d[1] + t + sp); add('bf', m.bf, s.bf, mt.bf[0] + t, mt.bf[1] + t + sp);
  add('tf', m.tf, s.tf, tt, tt); add('tw', m.tw, s.tw, tt, tt); add('k', m.k, s.kdes, t, t);
  return rows;
}
// tf and tw decide the weight within a depth group (d and bf barely change between weights).
// Selection, with any discrepancy resolved to the smaller, lighter shape:
//  1. shapes that fit d and bf (mill tolerance + scan tolerance) are the candidates;
//  2. tf/tw not measured  -> the lightest candidate;
//  3. tf/tw measured and one or more candidates fit them within tolerance -> the lightest of those;
//  4. tf/tw measured but no candidate fits them (readings fall between shapes, or tf points to one
//     shape and tw to another) -> the heaviest candidate that is not thicker than measured, i.e. the
//     smaller of the shapes the readings sit between; if every candidate is thicker, the lightest.
const has = v => v != null && v !== '' && isFinite(+v);
const fitsRows = (m, s, keys) => dimRows(m, s).filter(r => keys.includes(r.k)).every(r => r.st !== 'flag');
function match(m) {
  if (!(+m.d > 0 && +m.bf > 0)) return { status: 'none', cands: [], tag: 'no dimensions yet' };
  const fresh = m.fits && m.fitsFor && +m.d === m.fitsFor[0] && +m.bf === m.fitsFor[1];
  const dims = ['d', 'bf', 'k'].filter(k => !(fresh && ((k === 'd' && m.dFit) || (k === 'bf' && m.bfFit))));   // a size the scan did not see does not filter
  let base = shapesOn().filter(s => fitsRows(m, s, dims)).sort((a, b) => a.W - b.W);
  // when d and bf came from the scan fit, keep only the shapes whose outline fits the scan points
  if (fresh) {
    const inFit = base.filter(s => m.fits.includes(s.label));
    base = inFit.length ? inFit : shapesOn().filter(s => m.fits.includes(s.label)).sort((a, b) => a.W - b.W);
  }
  if (m.shape) { const o = SHAPES.find(s => s.id === m.shape); if (o) return { status: 'set', basis: 'set by user', shape: o, cands: base, tag: o.label + ' · ' + LIBNAME[o.lib] + ' (set)' }; }
  if (!base.length) return { status: 'none', cands: base, tag: 'not identified — field verify' };
  const lib = s => ' · ' + LIBNAME[s.lib];
  const meas = ['tf', 'tw'].filter(k => has(m[k])), miss = ['tf', 'tw'].filter(k => !has(m[k]));
  if (!meas.length) {
    const one = base.length === 1;
    return { status: one ? 'matched' : 'lightest', basis: one ? 'only shape that fits' : 'lightest that fits d and bf', shape: base[0], cands: base,
      tag: base[0].label + lib(base[0]) + (one ? ' (measure tf, tw to confirm)' : ' (lightest of ' + base.length + '; measure tf, tw)') };
  }
  const thk = base.filter(s => fitsRows(m, s, meas));
  // tf and tw read off the scan (no gauge) can confirm the lightest candidate but never move the pick
  // to a heavier shape: scan thicknesses are the least reliable reading (one face of each pair is often
  // from another setup, partly hidden, or a fillet), so a heavier answer from them is a discrepancy
  if (m.tsrc !== 'gauge' && (!thk.length || thk[0] !== base[0])) {
    const one = base.length === 1;
    return { status: one ? 'matched' : 'lightest', basis: 'lightest that fits d and bf; scan tf/tw ' + (thk.length ? 'point to ' + thk[0].label : 'match no candidate') + ', smaller used', shape: base[0], cands: base, thk,
      tag: base[0].label + lib(base[0]) + (one ? ' (measure tf, tw to confirm)' : ' (scan tf/tw ' + (thk.length ? 'suggest ' + thk[0].label : 'do not match') + '; smaller used; verify with a gauge)') };
  }
  if (thk.length) {
    const one = thk.length === 1 && !miss.length;
    return { status: one ? 'matched' : 'lightest', basis: one ? 'tf and tw match' : thk.length > 1 ? 'lightest of ' + thk.length + ' that match the measured thickness' : 'matches ' + meas.join(' and '),
      shape: thk[0], cands: base, thk, tag: thk[0].label + lib(thk[0]) + (one ? '' : thk.length > 1 ? ' (' + thk.length + ' fit, smaller used; verify)' : ' (measure ' + miss.join(', ') + ')') };
  }
  const tt = thkTol(m), notThicker = base.filter(s => meas.every(k => s[k] <= +m[k] + tt));
  const pick = notThicker.length ? notThicker[notThicker.length - 1] : base[0];
  return { status: 'lightest', basis: 'discrepancy: readings do not match one shape, smaller used', shape: pick, cands: base, thk: [],
    tag: pick.label + lib(pick) + ' (discrepancy, smaller used; verify)' };
}

// ---------------------------------------------------------------- point cloud
// Site (survey) coordinates are too large for single precision (about 0.1 in steps at 1,600,000 ft).
// When the first point is more than 3,000 ft out, a local origin (rounded to 100 ft) is subtracted.
function originFor(x, y, z) { return Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) > 3000 ? [x, y, z].map(v => Math.round(v / 100) * 100) : [0, 0, 0]; }
// Point clouds are read in chunks (File.slice), so files of many GB never sit in memory whole.
// visit(x, y, z) gets every point in feet, before any origin shift; every > 1 keeps every k-th point.
async function streamLAS(f, u, visit, progress, every = 1) {
  const v = new DataView(await f.slice(0, 375).arrayBuffer());
  if (String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)) !== 'LASF') throw new Error('not a LAS file');
  const off = v.getUint32(96, true), len = v.getUint16(105, true);
  let cnt = v.getUint32(107, true); if (!cnt && v.getUint8(25) >= 4) cnt = Number(v.getBigUint64(247, true));
  const sc = [131, 139, 147].map(o => v.getFloat64(o, true)), of = [155, 163, 171].map(q => v.getFloat64(q, true));
  const per = Math.max(1, Math.floor((8 << 20) / len));
  for (let i0 = 0; i0 < cnt; i0 += per) {
    const n = Math.min(per, cnt - i0), d = new DataView(await f.slice(off + i0 * len, off + (i0 + n) * len).arrayBuffer());
    for (let k = 0; k < n; k++) {
      if ((i0 + k) % every) continue; const b = k * len; if (b + 12 > d.byteLength) break;
      visit((d.getInt32(b, true) * sc[0] + of[0]) * u, (d.getInt32(b + 4, true) * sc[1] + of[1]) * u, (d.getInt32(b + 8, true) * sc[2] + of[2]) * u);
    }
    if (progress) progress(Math.min(1, (i0 + n) / cnt));
  }
  return cnt;
}
async function streamText(f, u, visit, progress, every = 1) {
  const CH = 16 << 20, dec = new TextDecoder(); let rest = '', line = 0;
  const one = l => { if (line++ % every) return; const p = l.trim().split(/[\s,;]+/); if (p.length < 3) return;
    const x = +p[0] * u, y = +p[1] * u, z = +p[2] * u; if (isFinite(x) && isFinite(y) && isFinite(z)) visit(x, y, z); };
  for (let p = 0; p < f.size; p += CH) {
    const last = p + CH >= f.size, t = rest + dec.decode(await f.slice(p, p + CH).arrayBuffer(), { stream: !last }), L = t.split(/\r?\n/);
    rest = last ? '' : L.pop(); L.forEach(one);
    if (progress) progress(Math.min(1, (p + CH) / f.size));
  }
  if (rest) one(rest);
  return line;
}
// Site (survey) coordinates are too large for single precision (about 0.1 in steps at 1,600,000 ft).
// When the first point is more than 3,000 ft out, a local origin (rounded to 100 ft) is subtracted.
function originFor(x, y, z) { return Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) > 3000 ? [x, y, z].map(v => Math.round(v / 100) * 100) : [0, 0, 0]; }
// growable point store (feet, after the origin shift)
function pointStore() {
  let cap = 1 << 16, X = new Float32Array(cap), Y = new Float32Array(cap), Z = new Float32Array(cap), n = 0;
  return { add(x, y, z) { if (n === cap) { cap *= 2; [X, Y, Z] = [X, Y, Z].map(a => { const b = new Float32Array(cap); b.set(a); return b; }); } X[n] = x; Y[n] = y; Z[n] = z; n++; },
    get n() { return n; }, done() { return { x: X.subarray(0, n), y: Y.subarray(0, n), z: Z.subarray(0, n), n }; } };
}
// display copy of a LAS or text cloud: about MAXPTS points spread over the file
async function readThinned(f, kind, u, progress) {
  let every = 1;
  if (kind === 'las') { const v = new DataView(await f.slice(0, 375).arrayBuffer()); let cnt = v.getUint32(107, true); if (!cnt && v.getUint8(25) >= 4) cnt = Number(v.getBigUint64(247, true)); every = Math.max(1, Math.ceil(cnt / MAXPTS)); }
  else { const head = new TextDecoder().decode(await f.slice(0, 1 << 20).arrayBuffer()), lines = Math.max(1, head.split(/\n/).length - 1); every = Math.max(1, Math.ceil(f.size / (head.length / lines) / MAXPTS)); }
  const st = pointStore(); let o = null, total = 0;
  const visit = (x, y, z) => { if (!o) o = originFor(x, y, z); st.add(x - o[0], y - o[1], z - o[2]); };
  total = kind === 'las' ? await streamLAS(f, u, visit, progress, every) : await streamText(f, u, visit, progress, every);
  return { ...st.done(), origin: o || [0, 0, 0], total, thinned: every > 1 };
}
function setCloud(c, name) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity], A = [c.x, c.y, c.z];
  for (let i = 0; i < c.n; i++) for (let k = 0; k < 3; k++) { const v = A[k][i]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
  Object.assign(c, { min: mn, max: mx, name }); cloud = c; Object.assign(cam, { px: 0, py: 0, zoom: 1 });
  const o = c.origin || [0, 0, 0], old = P().origin || [0, 0, 0];
  if (P().members.length && old.some((v, k) => Math.abs(v - o[k]) > 1e-6)) P().members.forEach(m => [m.a, m.b].forEach(p => { for (let k = 0; k < 3; k++) p[k] += old[k] - o[k]; }));
  P().origin = o; P().scanName = name; saveAll();
  $('info').textContent = `${name}: ${c.n.toLocaleString('en-US')} points shown${c.thinned || c.n >= MAXPTS - 1 ? ' (thinned for display; members are read at full resolution)' : ''} · ${fmt(mx[0] - mn[0], 1)} × ${fmt(mx[1] - mn[1], 1)} × ${fmt(mx[2] - mn[2], 1)} ft`
    + (c.origin && c.origin.some(v => v) ? ` · site coordinates shifted by ${c.origin.map(v => fmt(v, 1)).join(', ')} ft so the scan keeps its precision; member ends are in the shifted coordinates` : '');
  draw();
}
let cloudFile = null, cloudKind = null, cloudU = 1;
function readCloud(f) {
  const u = UNIT[$('unit').value] || 1, n = f.name;
  if (/\.(rcp|rcs)$/i.test(n)) return $('info').textContent = 'ReCap project files (.rcp/.rcs) can\'t be read directly. The ReCap format is not published. In ReCap Pro, export the project as E57 (structured: every setup with its registration), or PTS, and open that here.';
  if (/\.e57$/i.test(n)) return readE57(f);
  if (/\.laz$/i.test(n)) return $('info').textContent = 'LAZ (compressed LAS) isn\'t read yet. Export uncompressed LAS or E57.';
  const kind = /\.las$/i.test(n) ? 'las' : 'text';
  $('info').textContent = 'Reading ' + n + '…';
  return readThinned(f, kind, u, p => $('info').textContent = `Reading ${n}… ${Math.round(p * 100)}%`).then(c => {
    if (!c.n) return $('info').textContent = 'No x y z points found in ' + n + '.';
    cloudFile = f; cloudKind = kind; cloudU = u; setCloud(c, n);
  }, e => { $('info').textContent = 'Could not read ' + n + ': ' + e.message; });
}
// E57 is always metres (the units setting is not used). Read in chunks, so large files are fine.
function readE57(f) {
  const n = f.name, M2FT = 3.28084;
  if (!window.E57) return $('info').textContent = 'The E57 reader did not load. Reload the page.';
  $('info').textContent = 'Reading ' + n + '…';
  return E57.read(f, MAXPTS, p => $('info').textContent = `Reading ${n}… ${Math.round(p * 100)}%`).then(c => {
    for (const a of [c.x, c.y, c.z]) for (let i = 0; i < c.n; i++) a[i] *= M2FT;
    if (!c.n) return $('info').textContent = 'No valid points found in ' + n + '.';
    c.origin = c.origin.map(v => v * M2FT); c.thinned = c.n < c.total;
    cloudFile = f; cloudKind = 'e57'; cloudU = M2FT;
    setCloud(c, n);
    $('info').textContent += ` · ${c.scans} scan${c.scans > 1 ? 's' : ''} (${[...new Set(c.kinds)].join(', ')}), ${c.total.toLocaleString('en-US')} points in the file, read in metres.`;
  }, e => { $('info').textContent = 'Could not read ' + n + ': ' + e.message; });
}
function readMembers(txt) {
  let n = 0; const num = x => x === '' || x == null ? null : +x;
  txt.split(/\r?\n/).forEach(l => {
    const p = l.split(/[,;\t]/).map(x => x.trim()); if (p.length < 9 || !isFinite(+p[1])) return;
    const o = P().origin || [0, 0, 0], site = Math.max(...p.slice(1, 7).map(v => Math.abs(+v))) > 3000;   // scan (site) coordinates: shift like the scan
    const sh = (x, k) => site ? +x - o[k] : +x;
    P().members.push({ tag: p[0], a: [sh(p[1], 0), sh(p[2], 1), sh(p[3], 2)], b: [sh(p[4], 0), sh(p[5], 1), sh(p[6], 2)], d: num(p[7]), bf: num(p[8]), tf: num(p[9]), tw: num(p[10]), k: num(p[11]), tol: num(p[12]) || 0.125, tsrc: /gauge|ut|cal/i.test(p[13] || '') ? 'gauge' : 'scan', gtol: num(p[14]) || 0.02 }); n++;
  });
  saveAll(); refresh(); return n;
}
function sample() {
  const get = n => SHAPES.find(s => s.label === n && s.lib === 'aisc'), col = get('W14X48'), bm = get('W18X35'); if (!col || !bm) return;
  const X = [], Y = [], Z = [], nz = () => (Math.random() - 0.5) * 0.12 / 12;
  const sweep = (s, a, b, up) => {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), ax = [0, 1, 2].map(k => (b[k] - a[k]) / L);
    const w = [ax[1] * up[2] - ax[2] * up[1], ax[2] * up[0] - ax[0] * up[2], ax[0] * up[1] - ax[1] * up[0]];
    const d = s.d / 12, bf = s.bf / 12, tf = s.tf / 12, tw = s.tw / 12, prof = [];
    // a full survey: outer and inner flange faces, flange tips and both web faces; points fall between
    // edges as a scanner's do, not on them
    for (let i = 0; i < 16; i++) { const t = -bf / 2 + bf * (i + 0.5) / 16; prof.push([t, d / 2], [t, -d / 2]); if (Math.abs(t) > tw / 2) prof.push([t, d / 2 - tf], [t, -d / 2 + tf]); }
    for (let j = 0; j < 3; j++) { const q = tf * (j + 0.5) / 3; [-1, 1].forEach(sx => prof.push([sx * bf / 2, d / 2 - q], [sx * bf / 2, -d / 2 + q])); }
    for (let j = 0; j <= 20; j++) { const h = -d / 2 + tf + (d - 2 * tf) * j / 20; prof.push([tw / 2, h], [-tw / 2, h]); }
    for (let q = 0; q <= L; q += 0.12) prof.forEach(pp => { for (let k = 0; k < 3; k++) [X, Y, Z][k].push(a[k] + ax[k] * q + w[k] * pp[0] + up[k] * pp[1] + nz()); });
  };
  const zb = 16 - bm.d / 24;
  sweep(col, [0, 0, 0], [0, 0, 16], [1, 0, 0]); sweep(col, [24, 0, 0], [24, 0, 16], [1, 0, 0]); sweep(bm, [0, 0, zb], [24, 0, zb], [0, 0, 1]);
  for (let gx = -6; gx <= 30; gx += 0.6) for (let gy = -6; gy <= 6; gy += 0.6) { X.push(gx); Y.push(gy); Z.push(nz()); }
  setCloud({ x: Float32Array.from(X), y: Float32Array.from(Y), z: Float32Array.from(Z), n: X.length }, 'Sample frame (made up, for trying the app)');
  const r = (v, p) => Math.round(v * p) / p;
  P().members = [
    { tag: 'C1', a: [0, 0, 0], b: [0, 0, 16], d: r(col.d + 0.04, 100), bf: r(col.bf - 0.03, 100), tol: 0.125 },
    { tag: 'C2', a: [24, 0, 0], b: [24, 0, 16], d: r(col.d - 0.02, 100), bf: r(col.bf + 0.05, 100), tf: r(col.tf + 0.005, 1000), tw: r(col.tw - 0.004, 1000), tsrc: 'gauge', gtol: 0.02, tol: 0.125 },
    { tag: 'B1', a: [0, 0, zb], b: [24, 0, zb], d: r(bm.d + 0.06, 100), bf: r(bm.bf, 100), tf: r(bm.tf, 1000), tw: r(bm.tw, 1000), tol: 0.125 }];
  sel = -1; saveAll(); refresh();
}

// ---------------------------------------------------------------- read the section from the scan
// 1. Slices: up to 7 thin slices along the member's clear length (15–85 %, moved off any place where
//    another member comes within the slice radius). In each slice only the cluster of points around
//    the picked axis is kept, so a pipe or handrail nearby is left out.
// 2. Axis: the member ends are picked on the steel, not on its centerline, so the axis is
//    straightened from the slices (a line through their centres) and the points re-centred on it.
// 3. Fit: the outline of each shape that could match is fitted to the points (position and turn free,
//    robust to stray points). A face the scanner did not see costs nothing; points where the shape has
//    no steel cost a lot. Shapes that fit within the scan noise of the best one are the ones the scan
//    cannot tell apart ("fits").
// 4. Measure: with the best fit placed, each face's points give its position. d, bf, tf and tw are
//    measured face to face only where both faces are in the scan; otherwise they come from the fit
//    and are marked as such. Uncertainty comes from the measured scanner noise.
// Closest approach of segment AB to segment CD: distance, and where it is along AB (0..1).
function closest(A, B, C, D) {
  const u = [0, 1, 2].map(k => B[k] - A[k]), v = [0, 1, 2].map(k => D[k] - C[k]), w = [0, 1, 2].map(k => A[k] - C[k]);
  const dt = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2], a = dt(u, u), b = dt(u, v), c = dt(v, v), d = dt(u, w), e = dt(v, w), den = a * c - b * b;
  let s = den > 1e-9 ? (b * e - c * d) / den : 0; s = Math.max(0, Math.min(1, s));
  let t = c > 1e-9 ? (b * s + e) / c : 0; t = Math.max(0, Math.min(1, t));
  s = a > 1e-9 ? Math.max(0, Math.min(1, (b * t - d) / a)) : 0;
  const q = [0, 1, 2].map(k => A[k] + u[k] * s - C[k] - v[k] * t);
  return { dist: Math.hypot(...q), t: s };
}
const FIT = { slices: 7, half: 0.1, radius: 2.5, cell: 0.06, maxPts: 3000, trunc: 3, accept: 0.12, floor: 0.0002, faceMin: 12, tipMin: 6 };
// I-section outline in its own frame (x across the flanges, y along the depth), feet
function outline(s) {
  const h = s.d / 24, b = s.bf / 24, t = s.tf / 12, u = s.tw / 24;
  return [[-b, -h], [b, -h], [b, -h + t], [u, -h + t], [u, h - t], [b, h - t], [b, h], [-b, h], [-b, h - t], [-u, h - t], [-u, -h + t], [-b, -h + t]];
}
// nearest point on the outline to q: [distance, foot x, foot y, edge index]
function nearOutline(poly, qx, qy) {
  let best = Infinity, fx = 0, fy = 0, ei = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    let t = ((qx - a[0]) * dx + (qy - a[1]) * dy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = a[0] + t * dx, py = a[1] + t * dy, d2 = (qx - px) * (qx - px) + (qy - py) * (qy - py);
    if (d2 < best) { best = d2; fx = px; fy = py; ei = i; }
  }
  return [Math.sqrt(best), fx, fy, ei];
}
// Fit one shape's outline to 2D points: pose (cx, cy, th) by robust Gauss–Newton. Cost = mean of the
// squared distances, each capped at (trunc·sigma)², so stray points count only up to the cap.
function fitShape(s, pts, init, sigma, iters = 14) {
  const poly = outline(s);
  let [cx, cy, th] = init, cap = FIT.trunc * sigma, cost = Infinity;
  for (let it = 0; it < iters; it++) {
    const c = Math.cos(th), sn = Math.sin(th);
    let H00 = 0, H01 = 0, H02 = 0, H11 = 0, H12 = 0, H22 = 0, g0 = 0, g1 = 0, g2 = 0, sum = 0;
    for (const p of pts) {
      const rx = p[0] - cx, ry = p[1] - cy, qx = c * rx + sn * ry, qy = -sn * rx + c * ry;
      const [dist, fx, fy] = nearOutline(poly, qx, qy);
      sum += Math.min(dist * dist, cap * cap);
      if (dist > cap || dist < 1e-12) continue;
      // normal in the world frame, and the foot point in the world frame relative to the centre
      const nx0 = (qx - fx) / dist, ny0 = (qy - fy) / dist, nx = c * nx0 - sn * ny0, ny = sn * nx0 + c * ny0;
      const wx = c * fx - sn * fy, wy = sn * fx + c * fy;
      const J0 = -nx, J1 = -ny, J2 = -(nx * -wy + ny * wx), r = dist;
      H00 += J0 * J0; H01 += J0 * J1; H02 += J0 * J2; H11 += J1 * J1; H12 += J1 * J2; H22 += J2 * J2; g0 += J0 * r; g1 += J1 * r; g2 += J2 * r;
    }
    cost = sum / pts.length;
    const lam = 1e-9 + 1e-3 * (H00 + H11 + H22) / 3;
    const M = [[H00 + lam, H01, H02], [H01, H11 + lam, H12], [H02, H12, H22 + lam]], v = [-g0, -g1, -g2];
    const det = M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
    if (Math.abs(det) < 1e-30) break;
    const sol = [0, 1, 2].map(k => { const Mk = M.map((row, i) => row.map((x, j) => j === k ? v[i] : x)); return (Mk[0][0] * (Mk[1][1] * Mk[2][2] - Mk[1][2] * Mk[2][1]) - Mk[0][1] * (Mk[1][0] * Mk[2][2] - Mk[1][2] * Mk[2][0]) + Mk[0][2] * (Mk[1][0] * Mk[2][1] - Mk[1][1] * Mk[2][0])) / det; });
    cx += sol[0]; cy += sol[1]; th += Math.max(-0.1, Math.min(0.1, sol[2]));
    if (Math.abs(sol[0]) + Math.abs(sol[1]) < 1e-6 && Math.abs(sol[2]) < 1e-6) break;
  }
  const cov = coverage({ s, cx, cy, th }, pts, sigma);
  return { s, cx, cy, th, cost: cost + cov.pen, fitCost: cost, cov };
}
// Faces on the outside of the shape (flange outer faces, flange tips) are seen whole or not at all:
// no part of the shape can hide part of them. So when such a face has points, they should run to its
// ends. A shape whose face runs well past the points (a flange wider than the scanned one) is penalised
// as if those points sat off by the overrun.
function coverage(f, pts, sigma) {
  const s = f.s, h = s.d / 24, b = s.bf / 24, t = s.tf / 12, c = Math.cos(f.th), sn = Math.sin(f.th), tol = Math.max(3 * sigma, 0.1 / 12);
  const F = { top: [], bot: [], right: [], left: [] };
  for (const p of pts) {
    const rx = p[0] - f.cx, ry = p[1] - f.cy, x = c * rx + sn * ry, y = -sn * rx + c * ry;
    if (Math.abs(y - h) < tol && Math.abs(x) < b + tol) F.top.push(x); else if (Math.abs(y + h) < tol && Math.abs(x) < b + tol) F.bot.push(x);
    else if (Math.abs(x - b) < tol && y > h - t - tol && y < h + tol) F.right.push(y); else if (Math.abs(x + b) < tol && y > h - t - tol && y < h + tol) F.left.push(y);
    else if (Math.abs(x - b) < tol && y < -h + t + tol && y > -h - tol) F.right.push(y); else if (Math.abs(x + b) < tol && y < -h + t + tol && y > -h - tol) F.left.push(y);
  }
  let pen = 0; const N = pts.length, gaps = {};
  [['top', -b, b], ['bot', -b, b]].forEach(([k, lo, hi]) => {
    const a = F[k]; if (a.length < 12) return;
    const q0 = pctl(a, 0.01), q1 = pctl(a, 0.99), srt = Float64Array.from(a).sort(), gaps = [];
    for (let i = 1; i < srt.length; i++) if (srt[i] - srt[i - 1] > 1e-4) gaps.push(srt[i] - srt[i - 1]);
    const spacing = gaps.length ? Math.min(1.5 / 12, median(gaps)) : 0.5 / 12;          // point spacing across the face
    const allow = Math.max(0.3 / 12, spacing) + 2 * sigma;
    const over = Math.max(0, q0 - lo - allow) + Math.max(0, hi - q1 - allow);
    gaps[k] = [q0, q1, allow, spacing]; pen += over * over * Math.max(0.25, a.length / N);
  });
  return { pen, gaps };
}
const pctl = (arr, q) => { const a = Float64Array.from(arr).sort(); return a[Math.min(a.length - 1, Math.max(0, Math.round(q * (a.length - 1))))]; };
const median = arr => pctl(arr, 0.5);

function readSection(m, opt = {}) {
  const CL = opt.cloud || cloud;
  if (!CL) return { ok: false, note: 'Open a scan first.' };
  const A = m.a, B = m.b, L = Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]);
  if (L < 0.5) return { ok: false, note: 'Member is too short to slice.' };
  const e = [0, 1, 2].map(k => (B[k] - A[k]) / L);
  const vert = Math.abs(e[2]) > 0.9, ref = vert ? [1, 0, 0] : [0, 0, 1];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  let v = ref.map((r, k) => r - dot(ref, e) * e[k]); const vn = Math.hypot(...v); v = v.map(x => x / vn);
  const u = [e[1] * v[2] - e[2] * v[1], e[2] * v[0] - e[0] * v[2], e[0] * v[1] - e[1] * v[0]];
  const R = opt.radius || FIT.radius, half = opt.half || FIT.half;
  // 1. stations clear of other members
  const busy = [];
  P().members.forEach(o => { if (o === m || !o.a || !o.b) return; const c = closest(A, B, o.a, o.b); if (c.dist < R + 0.5) busy.push(c.t * L); });
  const clear = s => busy.every(b => Math.abs(s - b) > R * 0.6 + half);
  const cand = []; for (let t = 0.15; t <= 0.851; t += 0.01) if (clear(t * L)) cand.push(t);
  if (!cand.length) return { ok: false, note: 'Other members frame in all along this one, so no clear place to slice it. Measure d and bf by hand.' };
  const ts = [];
  for (let k = 0; k < FIT.slices; k++) { const want = 0.15 + 0.7 * (k + 0.5) / FIT.slices, pick = cand.filter(t => ts.every(q => Math.abs(q - t) * L > 2 * half + 0.05)).sort((p, q) => Math.abs(p - want) - Math.abs(q - want))[0]; if (pick != null && Math.abs(pick - want) < 0.35 / FIT.slices + 0.05) ts.push(pick); }
  ts.sort((a, b) => a - b);
  const sl = ts.map(() => []);
  for (let i = 0; i < CL.n; i++) {
    const r = [CL.x[i] - A[0], CL.y[i] - A[1], CL.z[i] - A[2]], s = dot(r, e);
    let k = -1; for (let j = 0; j < ts.length; j++) if (Math.abs(s - ts[j] * L) <= half) { k = j; break; }
    if (k < 0) continue;
    const pu = dot(r, u), pv = dot(r, v); if (pu * pu + pv * pv > R * R) continue;
    sl[k].push([pu, pv, s]);
  }
  // Clusters of points in each slice (cells of 0.72 in, gaps up to 2 cells bridged). The biggest
  // cluster within 2 ft of the axis is the member for a start; the others stay in until the fit shows
  // whether the steel explains them (an occluded flange) or not (a pipe alongside).
  const C = FIT.cell; let cid = 0;
  const keep = arr => {
    if (arr.length < 10) return arr.map(p => [p[0], p[1], p[2], -1, 1]);
    const key = p => Math.floor(p[0] / C) + ',' + Math.floor(p[1] / C), cells = new Map();
    arr.forEach(p => { const k = key(p); (cells.get(k) || cells.set(k, []).get(k)).push(p); });
    const done = new Set(), groups = [];
    cells.forEach((ps, k0) => {
      if (done.has(k0)) return;
      const grp = [k0], q = [k0]; done.add(k0); let n = 0, dmin = Infinity;
      while (q.length) { const k = q.pop(), [a, b] = k.split(',').map(Number); n += cells.get(k).length; dmin = Math.min(dmin, Math.hypot((a + 0.5) * C, (b + 0.5) * C));
        for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const kk = (a + i) + ',' + (b + j); if (cells.has(kk) && !done.has(kk)) { done.add(kk); grp.push(kk); q.push(kk); } } }
      groups.push({ grp, n, dmin, id: cid++ });
    });
    // the ends are picked on the steel, so the member's cluster is the one nearest the picked line
    // (among clusters holding at least 5 % of the slice; stray edge points make tiny ones)
    const big = groups.filter(g => g.n >= Math.max(8, 0.05 * arr.length) && g.dmin <= 2);
    const anchor = big.sort((a, b) => a.dmin - b.dmin || b.n - a.n)[0];
    const out = []; groups.forEach(g => g.grp.forEach(k => cells.get(k).forEach(p => out.push([p[0], p[1], p[2], g.id, g === anchor ? 1 : 0]))));
    return out;
  };
  const kept = sl.map(keep);
  const n0 = kept.reduce((a, s) => a + s.length, 0);
  if (n0 < 40) return { ok: false, note: `Only ${n0} scan points around this member; check its end points sit on the steel.` };
  // 2. straighten the axis: centre of each slice (middle of its 2–98 % box), a line through them by s
  const cen = kept.map(s => s.filter(p => p[4])).filter(s => s.length >= 15).map(s => ({ s: median(s.map(p => p[2])), cu: (pctl(s.map(p => p[0]), 0.02) + pctl(s.map(p => p[0]), 0.98)) / 2, cv: (pctl(s.map(p => p[1]), 0.02) + pctl(s.map(p => p[1]), 0.98)) / 2 }));
  let fu = s => 0, fv = s => 0;
  if (cen.length >= 2) {
    const ms = cen.reduce((a, c) => a + c.s, 0) / cen.length, Sss = cen.reduce((a, c) => a + (c.s - ms) ** 2, 0);
    const fit1 = k => { const mk = cen.reduce((a, c) => a + c[k], 0) / cen.length, b = Sss > 1e-9 ? cen.reduce((a, c) => a + (c.s - ms) * (c[k] - mk), 0) / Sss : 0; return s => mk + b * (s - ms); };
    fu = fit1('cu'); fv = fit1('cv');
  } else if (cen.length === 1) { fu = () => cen[0].cu; fv = () => cen[0].cv; }
  let pts = [];
  kept.forEach(s => s.forEach(p => pts.push([p[0] - fu(p[2]), p[1] - fv(p[2]), p[3], p[4]])));
  // pipes alongside or on the member: round runs of points (circles of 0.75–15 in radius over more than
  // 60° of arc, that are not straight) are taken out before fitting
  const pipes = removePipes(pts);
  if (pipes.removed) pts = pts.filter((p, i) => !pipes.out.has(i));
  const all = pts.length;
  if (pts.length > FIT.maxPts) { const st = pts.length / FIT.maxPts, sub = []; for (let i = 0; i < pts.length; i += st) sub.push(pts[Math.floor(i)]); pts = sub; }
  // coarse orientation: smallest 2–98 % box
  const anc = pts.filter(p => p[3]).length >= 30 ? pts.filter(p => p[3]) : pts;
  const box = th => { const c = Math.cos(th), s = Math.sin(th), a = anc.map(p => p[0] * c + p[1] * s), b = anc.map(p => -p[0] * s + p[1] * c);
    return { a, b, ea: pctl(a, 0.98) - pctl(a, 0.02), eb: pctl(b, 0.98) - pctl(b, 0.02) }; };
  // orientation: flanges and web are flat, so the directions of short runs of points cluster at the
  // section's two axes; the strongest direction (mod 90°) turns the section square
  const th0 = surfaceAngle(pts);
  let best = null;
  const tryTh = th => { const x = box(th), area = x.ea * x.eb; if (!best || area < best.area) best = { th, area, ...x }; };
  if (th0 != null) [th0, th0 + Math.PI / 2].forEach(tryTh); else for (let deg = 0; deg < 90; deg += 2) tryTh(deg * Math.PI / 180);
  // 3. fit candidate shapes; both ways round when depth and width are close
  const ea = best.ea * 12, eb = best.eb * 12, big = Math.max(ea, eb), small = Math.min(ea, eb);
  const lib = opt.shapes || shapesOn().filter(s => !s.type || /^(W|M|S|HP)$/.test(s.type) || s.lib !== 'aisc');
  // every shape in the tables is screened, except ones far bigger than anything near the axis
  const span = 12 * Math.max(pctl(pts.map(p => p[0]), 0.99) - pctl(pts.map(p => p[0]), 0.01), pctl(pts.map(p => p[1]), 0.99) - pctl(pts.map(p => p[1]), 0.01));
  const near = lib.filter(s => s.d <= 1.6 * span + 6 && s.bf <= 1.6 * span + 6);
  if (!near.length) return { ok: false, note: `No shape in the selected tables is near ${fmt(big, 1)} × ${fmt(small, 1)} in. Check the end points and the tables.` };
  const sig0 = 0.08 / 12;
  const c0 = [(pctl(anc.map(p => p[0]), 0.02) + pctl(anc.map(p => p[0]), 0.98)) / 2, (pctl(anc.map(p => p[1]), 0.02) + pctl(anc.map(p => p[1]), 0.98)) / 2];
  // Starting places for each shape, from features the scan shows (in the section's own axes):
  // a flange's outer face on the lowest or highest line of points, or centred; a flange tip on the
  // left or right edge of the points, centred, or a web face on the strongest web line.
  const few = pts.length > 400 ? pts.filter((p, i) => i % Math.ceil(pts.length / 400) === 0) : pts;
  const tiny = few.length > 120 ? few.filter((p, i) => i % Math.ceil(few.length / 120) === 0) : few;
  const frameOf = th => {
    const c = Math.cos(th), sn = Math.sin(th), X = anc.map(p => c * p[0] + sn * p[1]), Y = anc.map(p => -sn * p[0] + c * p[1]);
    const x0 = pctl(X, 0.01), x1 = pctl(X, 0.99), y0 = pctl(Y, 0.01), y1 = pctl(Y, 0.99);
    const bins = new Map(); X.forEach((x, i) => { if (Y[i] > y0 + 0.25 * (y1 - y0) && Y[i] < y1 - 0.25 * (y1 - y0)) { const k = Math.round(x * 120); bins.set(k, (bins.get(k) || 0) + 1); } });
    const webs = [...bins.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(e => e[0] / 120);
    return { c, sn, x0, x1, y0, y1, webs };
  };
  const frames = [frameOf(best.th), frameOf(best.th + Math.PI / 2)].map((f, k) => ({ ...f, th: best.th + k * Math.PI / 2 }));
  const rawCost = (sh, th, cx, cy, P) => { const poly = outline(sh), c = Math.cos(th), sn = Math.sin(th), cap = (FIT.trunc * sig0) ** 2; let sum = 0;
    for (const p of P) { const rx = p[0] - cx, ry = p[1] - cy, d = nearOutline(poly, c * rx + sn * ry, -sn * rx + c * ry)[0]; sum += Math.min(d * d, cap); } return sum / P.length; };
  const screen = near.map(sh => {
    const h = sh.d / 24, b = sh.bf / 24, u = sh.tw / 24, starts = [];
    frames.forEach(F => {
      const ys = [F.y0 + h, F.y1 - h, (F.y0 + F.y1) / 2], xs = [F.x0 + b, F.x1 - b, (F.x0 + F.x1) / 2, ...F.webs.flatMap(w => [w - u, w + u])];
      ys.forEach(Y => xs.forEach(X => { const cx = F.c * X - F.sn * Y, cy = F.sn * X + F.c * Y; starts.push({ th: F.th, cx, cy, r: rawCost(sh, F.th, cx, cy, tiny) }); }));
    });
    starts.sort((p, q) => p.r - q.r);
    return starts.slice(0, 2).map(st => fitShape(sh, few, [st.cx, st.cy, st.th], sig0, 6)).sort((p, q) => p.cost - q.cost)[0];
  }).sort((p, q) => p.cost - q.cost);
  // refine the leaders on all the points, then with the noise measured from the best of them
  const fits = screen.slice(0, 24).map(f => fitShape(f.s, pts, [f.cx, f.cy, f.th], sig0)).sort((p, q) => p.cost - q.cost);
  // noise from the best fit: the 30th percentile of the distances (0.385 sigma for pure noise) is
  // still sound when a pipe or stray points make up much of the slice
  let res0 = residuals(fits[0], pts), sigma = Math.min(0.3 / 12, Math.max(0.01 / 12, pctl(res0, 0.3) / 0.385));
  // drop clusters the best shape does not explain (median distance over 4 sigma), then measure again
  const byC = new Map(); pts.forEach((p, i) => { if (p[2] < 0) return; (byC.get(p[2]) || byC.set(p[2], []).get(p[2])).push(res0[i]); });
  const drop = new Set(); byC.forEach((r, id) => { if (median(r) > Math.max(4 * sigma, 0.25 / 12) && r.length < 0.5 * pts.length) drop.add(id); });
  if (drop.size) { pts = pts.filter(p => !drop.has(p[2])); res0 = residuals(fits[0], pts); sigma = Math.min(0.3 / 12, Math.max(0.01 / 12, pctl(res0, 0.3) / 0.385)); }
  const lead = fits.map(f => fitShape(f.s, pts, [f.cx, f.cy, f.th], sigma)).sort((p, q) => p.cost - q.cost);
  const dropped = drop.size;
  const top = lead[0];
  // reliability: share of points the best shape explains (within 1/4 in)
  const rTop = residuals(top, pts), explained = rTop.filter(r => r <= 0.25 / 12).length / rTop.length;
  if (explained < 0.45 || sigma > 0.2 / 12)
    return { ok: false, note: `The scan around this member is not explained by any one shape (best ${top.s.label} explains ${Math.round(explained * 100)} % of ${all.toLocaleString('en-US')} points; noise ${fmt(sigma * 12, 2)} in). There may be clutter, a connection or a coating; measure d and bf by hand.` };
  const okCost = lead.filter(f => f.cost <= top.cost * (1 + FIT.accept) + FIT.floor * (sigma * 12) ** 2 / 0.0036);
  // 4. faces of the best fit: each point goes to the nearest face within 3 sigma
  const meas = faces(top, pts, sigma);
  const s = top.s, inch = x => Math.round(x * 12 * 1000) / 1000;
  const unc = (a, b) => 12 * Math.sqrt(a.sd * a.sd / a.n + b.sd * b.sd / b.n) + 0.01;
  const have = k => meas[k] && meas[k].n >= (k === 'right' || k === 'left' ? FIT.tipMin : FIT.faceMin);
  // An outer flange face runs unbroken across the web; an inner one is cut by the web. And no steel lies
  // beyond a real outer face or flange edge. Faces that fail these checks are not taken as measured.
  const cF = Math.cos(top.th), sF = Math.sin(top.th), hh = top.s.d / 24, bb = top.s.bf / 24, uu = top.s.tw / 24, band = Math.max(3 * sigma, 0.1 / 12), past = Math.max(3 * sigma, 0.25 / 12);
  let topWeb = 0, botWeb = 0, topN = 0, botN = 0, beyondD = 0, beyondB = 0;
  pts.forEach(p => { const rx = p[0] - top.cx, ry = p[1] - top.cy, x = cF * rx + sF * ry, y = -sF * rx + cF * ry, ax = Math.abs(x);
    if (Math.abs(y - hh) < band && ax < bb) { topN++; if (ax < uu + 0.15 / 12) topWeb++; }
    if (Math.abs(y + hh) < band && ax < bb) { botN++; if (ax < uu + 0.15 / 12) botWeb++; }
    if (Math.abs(y) > hh + past && ax < bb) beyondD++;
    if (ax > bb + past && Math.abs(y) > hh - top.s.tf / 12 - band && Math.abs(y) < hh + band) beyondB++; });
  const overWebOK = (n, w) => n >= 12 && w >= Math.max(2, 0.3 * n * (2 * uu + 0.3 / 12) / (2 * bb));
  const out = { d: null, bf: null, tf: null, tw: null, dSeen: false, bfSeen: false };
  if (have('top') && have('bot') && overWebOK(topN, topWeb) && overWebOK(botN, botWeb) && beyondD <= Math.max(5, 0.01 * pts.length)) { out.d = inch(meas.top.y - meas.bot.y); out.dSeen = true; out.ud = unc(meas.top, meas.bot); }
  if (have('right') && have('left') && beyondB <= Math.max(5, 0.01 * pts.length)) { out.bf = inch(meas.right.x - meas.left.x); out.bfSeen = true; out.ubf = unc(meas.right, meas.left); }
  const tfs = [];
  if (have('top') && have('topIn') && overWebOK(topN, topWeb)) tfs.push([meas.top.y - meas.topIn.y, unc(meas.top, meas.topIn)]);
  if (have('bot') && have('botIn') && overWebOK(botN, botWeb)) tfs.push([meas.botIn.y - meas.bot.y, unc(meas.bot, meas.botIn)]);
  if (tfs.length) { out.tf = inch(tfs.reduce((a, t) => a + t[0], 0) / tfs.length); out.utf = Math.min(...tfs.map(t => t[1])); }
  if (have('webR') && have('webL')) { out.tw = inch(meas.webR.x - meas.webL.x); out.utw = unc(meas.webR, meas.webL); }
  const notes = [];
  if (!out.dSeen && !out.bfSeen && !out.bfFace)
    return { ok: false, partial: true, best: s.label, note: `Not enough of the section is in the scan to size it: neither both flanges' outer faces nor both flange edges were scanned (the best guess, ${s.label}, is not reliable). Measure d and bf by hand, or add a scan from another side.` };
  if (!out.dSeen) { out.d = s.d; notes.push(`the outer face of ${have('top') || have('bot') ? 'one flange is' : 'both flanges are'} not in the scan, so d is from the fit (${s.label})`); }
  if (!out.bfSeen && top.cov && (top.cov.gaps.top || top.cov.gaps.bot)) {
    // no tips: the width of the flange's outer face, from its points, plus about one point spacing
    // the last point at each edge falls on average half a spacing short of it
    const g = top.cov.gaps.bot || top.cov.gaps.top; out.bf = inch(g[1] - g[0] + g[3]); out.bfFace = true; out.ubf = g[3] * 12;
    notes.push('no flange edge is in the scan, so bf is the width of the flange face\'s points (about one point spacing either way)');
  }
  if (!out.bfSeen && !out.bfFace) { out.bf = s.bf; notes.push(`no flange edge is in the scan, so bf is from the fit (${s.label})`); }
  // depth direction in 3D: the shape's y axis turned by th (world = R(-th) shape)
  const wdir = [-Math.sin(top.th), Math.cos(top.th)], web = [0, 1, 2].map(k => u[k] * wdir[0] + v[k] * wdir[1]);
  if (!vert && Math.abs(dot(web, [0, 0, 1])) < 0.5) notes.push('the depth reads horizontal: check whether this member is a beam on its side');
  // Shapes the scan cannot tell from the best fit also fit: every size it saw is within the larger of
  // 1/8 in and three times the noise (sizes it did not see within 3/4 in, from the fit), and any tf or
  // tw it read is within its tolerance.
  const dl = Math.max(0.125, 3 * sigma * 12), tt = Math.max(0.1, 2.5 * Math.max(out.utf || 0, out.utw || 0));
  // point spacing near the member (in): the slices hold this many points on about half the outline.
  // A face or flange edge can fall up to one spacing short, so a measured size may be short by that
  // much (never long): shapes up to one spacing larger also fit.
  const spIn = Math.min(1, Math.sqrt(FIT.slices * 2 * FIT.half * 0.5 * ((2 * s.d + 4 * s.bf - 2 * s.tw) / 12) / Math.max(1, all)) * 12);
  const near1 = (x, k, v, tol) => { const dv = x[k] - v; return dv <= tol + spIn && dv >= -tol; };
  const same = near.filter(x => (out.dSeen ? near1(x, 'd', out.d, dl) : Math.abs(x.d - s.d) <= 0.75) && (out.bfSeen ? near1(x, 'bf', out.bf, dl) : Math.abs(x.bf - s.bf) <= 0.75)
    && (out.tf == null || Math.abs(x.tf - out.tf) <= tt) && (out.tw == null || Math.abs(x.tw - out.tw) <= tt));
  // Candidates from evidence: every shape that agrees with each size the scan measured (mill tolerance
  // plus three times its uncertainty) and is not smaller than the points show where a size was not seen
  const cT = Math.cos(top.th), sT = Math.sin(top.th);
  // spread of the points the fitted steel explains (pipes and other clutter left out)
  const onSteel = pts.filter((p, i) => rTop[i] <= Math.max(3 * sigma, 0.25 / 12));
  const PX = onSteel.map(p => (cT * (p[0] - top.cx) + sT * (p[1] - top.cy)) * 12), PY = onSteel.map(p => (-sT * (p[0] - top.cx) + cT * (p[1] - top.cy)) * 12);
  const spanD = pctl(PY, 0.99) - pctl(PY, 0.01), spanB = pctl(PX, 0.99) - pctl(PX, 0.01), slack = 3 * sigma * 12 + 0.5;
  const within = (x, k, v, u) => { const mt = millTol(x), lim = (k === 'd' ? mt.d : mt.bf), dv = x[k] - v, e = Math.max(1 / 16, 3 * (u || 0));
    return dv <= lim[0] + e + spIn && dv >= -lim[1] - e; };
  const evid = near.filter(x =>
    (out.dSeen ? within(x, 'd', out.d, out.ud) : x.d >= spanD - slack) &&
    (out.bfSeen ? within(x, 'bf', out.bf, out.ubf) : out.bfFace ? (x.bf >= out.bf - 2 * (out.ubf || 0.5) - slack && x.bf <= out.bf + 2 * (out.ubf || 0.5) + slack) : x.bf >= Math.min(spanB, spanD) - slack) &&
    (!(out.dSeen && out.bfSeen) || ((out.tf == null || Math.abs(x.tf - out.tf) <= tt) && (out.tw == null || Math.abs(x.tw - out.tw) <= tt))));
  // Hard limits on every candidate, however it was found: a shape cannot be shallower or narrower than
  // the points it would have to hold (a 4 in flange cannot carry points spread over 10 in)
  const possible = x => x.d >= spanD - slack && x.bf >= spanB - slack && (!out.dSeen || within(x, 'd', out.d, out.ud)) && (!out.bfSeen || within(x, 'bf', out.bf, out.ubf));
  let fitsL = [...new Set([...okCost.map(f => f.s.label), ...same.map(x => x.label), ...evid.map(x => x.label)])].filter(l => { const x = near.find(y => y.label === l); return x && possible(x); });
  if (!fitsL.length) fitsL = near.filter(possible).sort((a, b) => a.W - b.W).slice(0, 12).map(x => x.label);
  // the section's points in the fitted shape's own axes (x across the flanges, y along the depth), inches, for the report
  const sp = [], stp = Math.max(1, Math.ceil(pts.length / 1500));
  for (let i = 0; i < pts.length; i += stp) { const p = pts[i], rx = p[0] - top.cx, ry = p[1] - top.cy; sp.push([Math.round((cT * rx + sT * ry) * 12 * 1000) / 1000, Math.round((-sT * rx + cT * ry) * 12 * 1000) / 1000]); }
  return { ok: true, sectionPts: sp, d: Math.round(out.d * 1000) / 1000, bf: Math.round(out.bf * 1000) / 1000, tf: out.tf, tw: out.tw, dSeen: !!out.dSeen, bfSeen: !!out.bfSeen,
    ud: out.ud, ubf: out.ubf, utf: out.utf, utw: out.utw, noise: Math.round(sigma * 12 * 1000) / 1000, cost: top.cost * 144, best: s.label, fits: fitsL, n: all, web, beta: betaFor(m.a, m.b, web),
    note: `${all.toLocaleString('en-US')} scan points in ${ts.length} slices; noise ${fmt(sigma * 12, 3)} in. Best fit ${s.label}` + (fitsL.length > 1 ? ` (also fit: ${fitsL.slice(1, 6).join(', ')}${fitsL.length > 6 ? ', …' : ''})` : '') +
      `; d ${fmt(out.d, 3)}${out.dSeen ? '' : ' (fit)'}, bf ${fmt(out.bf, 3)}${out.bfSeen ? '' : ' (fit)'}` + (out.tf != null ? `, tf ${fmt(out.tf, 3)}` : '') + (out.tw != null ? `, tw ${fmt(out.tw, 3)}` : '') + ' in' +
      (notes.length ? '. Note: ' + notes.join('; ') + '.' : '.'), warn: notes.length > 0 };
}
function removePipes(pts) {
  const out = new Set(); let removed = 0;
  if (pts.length < 60) return { out, removed };
  let rest = pts.map((p, i) => i), seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let pipe = 0; pipe < 3; pipe++) {
    let best = null;
    for (let it = 0; it < 300; it++) {
      const [a, b, c] = [0, 1, 2].map(() => pts[rest[Math.floor(rnd() * rest.length)]]);
      const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1])); if (Math.abs(d) < 1e-9) continue;
      const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
      const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d, r = Math.hypot(a[0] - ux, a[1] - uy);
      if (r < 0.75 / 12 || r > 15 / 12) continue;
      const tol = 0.12 / 12, inl = rest.filter(i => Math.abs(Math.hypot(pts[i][0] - ux, pts[i][1] - uy) - r) < tol);
      if (!best || inl.length > best.inl.length) best = { ux, uy, r, inl };
    }
    if (!best || best.inl.length < Math.max(25, 0.05 * pts.length)) break;
    // arc over 60° and not a straight run
    const ang = best.inl.map(i => Math.atan2(pts[i][1] - best.uy, pts[i][0] - best.ux)).sort((p, q) => p - q);
    let gap = 0; for (let k = 1; k < ang.length; k++) gap = Math.max(gap, ang[k] - ang[k - 1]); gap = Math.max(gap, ang[0] + 2 * Math.PI - ang[ang.length - 1]);
    const arc = 2 * Math.PI - gap;
    const xs = best.inl.map(i => pts[i][0]), ys = best.inl.map(i => pts[i][1]), mx = xs.reduce((a, v) => a + v, 0) / xs.length, my = ys.reduce((a, v) => a + v, 0) / ys.length;
    let cxx = 0, cyy = 0, cxy = 0; xs.forEach((x, k) => { cxx += (x - mx) ** 2; cyy += (ys[k] - my) ** 2; cxy += (x - mx) * (ys[k] - my); });
    const tr = cxx + cyy, dt = Math.sqrt(Math.max(0, (cxx - cyy) ** 2 / 4 + cxy * cxy)), straight = (tr / 2 - dt) / Math.max(1e-12, tr / 2 + dt) < 0.02;
    // a pipe gives a continuous arc: most 6° steps along it hold points (an I-section's corner does not)
    const bins = new Set(ang.map(a => Math.floor((a + Math.PI) / (Math.PI / 30))));
    let start = ang[0]; for (let k = 1; k < ang.length; k++) if (ang[k] - ang[k - 1] === gap) start = ang[k];
    const fill = bins.size / Math.max(1, Math.ceil(arc / (Math.PI / 30)));
    if (arc < Math.PI / 3 || straight || fill < 0.7) break;
    best.inl.forEach(i => out.add(i)); removed++;
    const inSet = new Set(best.inl); rest = rest.filter(i => !inSet.has(i));
  }
  return { out, removed };
}
function surfaceAngle(pts) {
  const r = 0.06, cells = new Map(), key = (a, b) => a + ',' + b;
  pts.forEach(p => { const k = key(Math.floor(p[0] / r), Math.floor(p[1] / r)); (cells.get(k) || cells.set(k, []).get(k)).push(p); });
  const hist = new Float64Array(90), step = Math.max(1, Math.floor(pts.length / 800));
  for (let i = 0; i < pts.length; i += step) {
    const p = pts[i], a = Math.floor(p[0] / r), b = Math.floor(p[1] / r); let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, n = 0;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) (cells.get(key(a + di, b + dj)) || []).forEach(q => {
      if ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 > r * r) return; sx += q[0]; sy += q[1]; sxx += q[0] * q[0]; syy += q[1] * q[1]; sxy += q[0] * q[1]; n++; });
    if (n < 6) continue;
    const cxx = sxx / n - (sx / n) ** 2, cyy = syy / n - (sy / n) ** 2, cxy = sxy / n - (sx / n) * (sy / n);
    const tr = cxx + cyy, dt = Math.sqrt(Math.max(0, (cxx - cyy) ** 2 / 4 + cxy * cxy)), l1 = tr / 2 + dt, l2 = tr / 2 - dt;
    if (l1 <= 0 || l2 / l1 > 0.1) continue;                     // keep only straight runs
    const ang = 0.5 * Math.atan2(2 * cxy, cxx - cyy), deg = ((ang * 180 / Math.PI) % 90 + 90) % 90;
    hist[Math.floor(deg) % 90] += 1;
  }
  let bestK = -1, bestV = 0;
  for (let k = 0; k < 90; k++) { const v = hist[(k + 89) % 90] * 0.5 + hist[k] + hist[(k + 1) % 90] * 0.5; if (v > bestV) { bestV = v; bestK = k; } }
  if (bestV < 10) return null;
  const k = bestK, w0 = hist[(k + 89) % 90], w1 = hist[k], w2 = hist[(k + 1) % 90], off = (w2 - w0) / (2 * Math.max(1e-9, w0 + w1 + w2));
  return (k + 0.5 + off) * Math.PI / 180;
}
function residuals(f, pts) {
  const poly = outline(f.s), c = Math.cos(f.th), s = Math.sin(f.th);
  return pts.map(p => { const rx = p[0] - f.cx, ry = p[1] - f.cy; return nearOutline(poly, c * rx + s * ry, -s * rx + c * ry)[0]; });
}
// Positions of the faces of a fitted shape, from the points within 3 sigma of each (shape frame, ft)
function faces(f, pts, sigma) {
  const s = f.s, h = s.d / 24, b = s.bf / 24, t = s.tf / 12, u = s.tw / 24, c = Math.cos(f.th), sn = Math.sin(f.th), tol = 3 * sigma, edge = 0.25 / 12;
  const F = { top: [], bot: [], topIn: [], botIn: [], right: [], left: [], webR: [], webL: [] };
  pts.forEach(p => {
    const rx = p[0] - f.cx, ry = p[1] - f.cy, x = c * rx + sn * ry, y = -sn * rx + c * ry, ax = Math.abs(x);
    const cand = [];
    if (ax <= b - edge) { cand.push(['top', Math.abs(y - h), y], ['bot', Math.abs(y + h), y]); }
    if (ax >= u + edge && ax <= b - edge) { cand.push(['topIn', Math.abs(y - (h - t)), y], ['botIn', Math.abs(y + (h - t)), y]); }
    if (Math.abs(y) >= h - t + Math.min(edge / 2, t / 6) && Math.abs(y) <= h - Math.min(edge / 2, t / 6)) { cand.push(['right', Math.abs(x - b), x], ['left', Math.abs(x + b), x]); }
    if (Math.abs(y) <= h - t - edge) { cand.push(['webR', Math.abs(x - u), x], ['webL', Math.abs(x + u), x]); }
    let bestC = null; cand.forEach(q => { if (q[1] < tol && (!bestC || q[1] < bestC[1])) bestC = q; });
    if (bestC) F[bestC[0]].push(bestC[2]);
  });
  const out = {};
  Object.keys(F).forEach(k => { const a = F[k]; if (!a.length) return; const md = median(a), sd = Math.max(sigma * 0.5, 1.4826 * median(a.map(x => Math.abs(x - md)))); out[k] = { n: a.length, sd, [k === 'right' || k === 'left' || k === 'webR' || k === 'webL' ? 'x' : 'y']: md }; });
  return out;
}
// STAAD BETA (degrees) that turns the member's default local y axis onto the section's depth direction.
// STAAD axes (Y up) are the app's (x, z, -y). Default local axes: x along the member; for a member that
// is not vertical, z = x × global Y (horizontal) and y = z × x, so a beam with a vertical web is BETA 0;
// for a vertical member, z = global Z and y = z × x (−X for a member pointing up).
// An I-shape is the same turned 180°, so BETA is given from 0 up to 180, snapped within 2° of 0 or 90.
function betaFor(a, b, webApp) {
  const S = p => [p[0], p[2], -p[1]], cr = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const dt = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2], nz = p => { const l = Math.hypot(...p); return p.map(x => x / l); };
  const A = S(a), B = S(b), x = nz([0, 1, 2].map(k => B[k] - A[k])), w = S(webApp);
  const z0 = Math.abs(x[1]) > 0.999 ? [0, 0, 1] : nz(cr(x, [0, 1, 0])), y0 = cr(z0, x);
  let deg = Math.atan2(dt(cr(y0, w), x), dt(y0, w)) * 180 / Math.PI;
  deg = ((deg % 180) + 180) % 180;
  for (const snap of [0, 90, 180]) if (Math.abs(deg - snap) <= 2) deg = snap % 180;
  return Math.round(deg * 10) / 10;
}
// The member's web (depth) direction in app coordinates, from its β (or STAAD's default when β is blank).
function webDir(m) {
  const S = p => [p[0], p[2], -p[1]], cr = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const nz = p => { const l = Math.hypot(...p); return p.map(x => x / l); }, A = S(m.a), B = S(m.b);
  const x = nz([0, 1, 2].map(k => B[k] - A[k])), z0 = Math.abs(x[1]) > 0.999 ? [0, 0, 1] : nz(cr(x, [0, 1, 0])), y0 = cr(z0, x);
  const b = (has(m.beta) ? +m.beta : 0) * Math.PI / 180, w = [0, 1, 2].map(k => y0[k] * Math.cos(b) + z0[k] * Math.sin(b));
  return [w[0], -w[2], w[1]];
}
// Every point of the opened file within the slice radius of each member, at full resolution (feet,
// shifted like the display cloud). One pass through the file serves all the members; points kept
// per member are capped at 600,000 by keeping every other one when the cap is reached.
async function gatherDetail(list, progress) {
  const o = cloud.origin || [0, 0, 0], R = FIT.radius, CAP = 600000;
  const regs = list.map(m => {
    const A = m.a, B = m.b, L = Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]) || 1, e = [0, 1, 2].map(k => (B[k] - A[k]) / L);
    return { m, A, e, L, lo: [0, 1, 2].map(k => Math.min(A[k], B[k]) - R), hi: [0, 1, 2].map(k => Math.max(A[k], B[k]) + R), st: pointStore(), seen: 0, every: 1 };
  });
  const visit = (x, y, z) => {
    x -= o[0]; y -= o[1]; z -= o[2];
    for (const g of regs) {
      if (x < g.lo[0] || x > g.hi[0] || y < g.lo[1] || y > g.hi[1] || z < g.lo[2] || z > g.hi[2]) continue;
      const rx = x - g.A[0], ry = y - g.A[1], rz = z - g.A[2], s = rx * g.e[0] + ry * g.e[1] + rz * g.e[2];
      if (s < 0.1 * g.L || s > 0.9 * g.L || rx * rx + ry * ry + rz * rz - s * s > R * R) continue;
      if (g.seen++ % g.every) continue;
      if (g.st.n >= CAP) { const c = g.st.done(), st = pointStore(); for (let i = 0; i < c.n; i += 2) st.add(c.x[i], c.y[i], c.z[i]); g.st = st; g.every *= 2; }
      g.st.add(x, y, z);
    }
  };
  if (cloudKind === 'e57') await E57.read(cloudFile, Infinity, progress, { visit: (x, y, z) => visit(x * cloudU, y * cloudU, z * cloudU) });
  else if (cloudKind === 'las') await streamLAS(cloudFile, cloudU, visit, progress);
  else await streamText(cloudFile, cloudU, visit, progress);
  return new Map(regs.map(g => [g.m, g.st.done()]));
}
// Read members: from the file at full resolution when the display copy is thinned, else from it.
async function readMembersFromScan(list) {
  if (!cloud) return { ok: 0, note: 'Open a scan first.' };
  let detail = null;
  if (cloud.thinned && cloudFile) {
    detail = await gatherDetail(list, p => $('info').textContent = `Reading every point near ${list.length} member${list.length > 1 ? 's' : ''} from ${cloud.name}… ${Math.round(p * 100)} %`);
  }
  let ok = 0;
  list.forEach(m => { const d = detail && detail.get(m), r = readMember(m, d ? { cloud: d } : {}); if (d) m.readNote = (m.readNote || '') + ` Read at full resolution (${d.n.toLocaleString('en-US')} points near the member).`; if (r.ok) ok++; });
  return { ok, full: !!detail };
}
// last scan reading of each member's section (points kept in memory only, for the report)
const sectionCache = new WeakMap();
function readMember(m, opt = {}) {
  const r = readSection(m, opt); m.readNote = r.note; m.readWarn = !r.ok || r.warn;
  if (r.ok) {
    sectionCache.set(m, { pts: r.sectionPts, best: r.best, noise: r.noise, n: r.n });
    // point spacing near the member (in): the slices hold n points on about half the outline
    const bs = SHAPES.find(x => x.label === r.best) || null, per = bs ? (2 * bs.d + 4 * bs.bf - 2 * bs.tw) / 12 : 3;
    m.sp = r.n > 0 ? Math.round(Math.min(1, Math.sqrt(FIT.slices * 2 * FIT.half * 0.5 * per / r.n) * 12) * 100) / 100 : null;
    m.d = r.d; m.bf = r.bf; m.dsrc = 'scan'; m.fits = r.fits; m.fitsFor = [r.d, r.bf]; m.noise = r.noise; m.best = r.best; m.dFit = !r.dSeen; m.bfFit = !r.bfSeen;
    if (!m.betaSet) m.beta = r.beta;
    // thicknesses: the scan's readings unless a gauge reading was entered
    if (m.tsrc !== 'gauge') {
      m.tsrc = 'scan';
      m.tf = r.tf != null ? r.tf : null; m.tw = r.tw != null ? r.tw : null;
      const us = [r.utf, r.utw].filter(x => x != null);
      // the scan's own reading tolerance, at least ±0.10 in; the registration error between setups
      // is added on top when sizes are matched (thkTol)
      m.ttol = us.length ? Math.round(Math.max(0.1, 2.5 * Math.max(...us)) * 1000) / 1000 : null;
    }
  }
  return r;
}

// ---------------------------------------------------------------- 3D view
const cv = $('cv'), ctx = cv.getContext('2d', { willReadFrequently: true });
let W = 0, H = 0, view = null;
function extent() {
  if (cloud) return [0, 1, 2].map(k => (cloud.min[k] + cloud.max[k]) / 2).concat(Math.max(1, ...[0, 1, 2].map(k => cloud.max[k] - cloud.min[k])));
  const M = P().members; if (!M.length) return [0, 0, 0, 20];
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  M.forEach(m => [m.a, m.b].forEach(p => { for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], p[k]); mx[k] = Math.max(mx[k], p[k]); } }));
  return [0, 1, 2].map(k => (mn[k] + mx[k]) / 2).concat(Math.max(1, ...[0, 1, 2].map(k => mx[k] - mn[k])));
}
function projector() {
  const c = extent(), s = Math.min(W, H) * 0.8 / c[3] * cam.zoom, cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  return (x, y, z) => { x -= c[0]; y -= c[1]; z -= c[2]; const X = x * cy - y * sy, D = x * sy + y * cy; return [W / 2 + cam.px + X * s, H / 2 + cam.py - (z * cp - D * sp) * s, D * cp + z * sp]; };
}
const dark = () => document.documentElement.dataset.theme === 'dark' || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
function draw() {
  const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  W = Math.max(200, Math.round(r.width)); H = Math.max(200, Math.round(r.height));
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const Pj = projector(), dk = dark(); view = Pj;
  ctx.fillStyle = dk ? '#0b0f1a' : '#eef2ff'; ctx.fillRect(0, 0, W, H);
  if (cloud) {
    const Wd = cv.width, Hd = cv.height, img = ctx.getImageData(0, 0, Wd, Hd), d = img.data, zr = Math.max(1e-6, cloud.max[2] - cloud.min[2]);
    for (let i = 0; i < cloud.n; i++) {
      const q = Pj(cloud.x[i], cloud.y[i], cloud.z[i]), px = (q[0] * dpr) | 0, py = (q[1] * dpr) | 0;
      if (px < 0 || py < 0 || px >= Wd || py >= Hd) continue;
      const t = (cloud.z[i] - cloud.min[2]) / zr, o = (py * Wd + px) * 4;
      d[o] = 60 + 150 * t; d[o + 1] = 90 + 70 * (1 - Math.abs(t - 0.5) * 2); d[o + 2] = 210 - 140 * t; d[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  const halo = dk ? 'rgba(11,15,26,.9)' : 'rgba(255,255,255,.95)';
  P().members.forEach((m, i) => {
    const a = Pj(...m.a), b = Pj(...m.b), mt = match(m), col = COL[mt.status];
    // the section as a wireframe: its outline at both ends and mid-length, and the four flange-tip edges
    const sd = mt.shape ? mt.shape : (+m.d > 0 && +m.bf > 0 ? { d: +m.d, bf: +m.bf, tf: +m.tf || 0.5, tw: +m.tw || 0.3 } : null);
    if (sd) {
      const L = Math.hypot(...[0, 1, 2].map(k => m.b[k] - m.a[k])), e = [0, 1, 2].map(k => (m.b[k] - m.a[k]) / L), w = webDir(m);
      const f = [e[1] * w[2] - e[2] * w[1], e[2] * w[0] - e[0] * w[2], e[0] * w[1] - e[1] * w[0]];
      const h = sd.d / 24, bb = sd.bf / 24, t = sd.tf / 12, tw = sd.tw / 24;
      const prof = [[-bb, h], [bb, h], [bb, h - t], [tw, h - t], [tw, -h + t], [bb, -h + t], [bb, -h], [-bb, -h], [-bb, -h + t], [-tw, -h + t], [-tw, h - t], [-bb, h - t]];
      const at = (s, q) => Pj(...[0, 1, 2].map(k => m.a[k] + e[k] * s * L + f[k] * q[0] + w[k] * q[1]));
      const path = () => { [0, 0.5, 1].forEach(s => { prof.forEach((q, j) => { const r = at(s, q); j ? ctx.lineTo(r[0], r[1]) : ctx.moveTo(r[0], r[1]); }); ctx.closePath(); });
        [[-bb, h], [bb, h], [-bb, -h], [bb, -h]].forEach(q => { const r0 = at(0, q), r1 = at(1, q); ctx.moveTo(r0[0], r0[1]); ctx.lineTo(r1[0], r1[1]); }); };
      ctx.lineJoin = 'round'; ctx.beginPath(); path(); ctx.strokeStyle = halo; ctx.lineWidth = 3.5; ctx.stroke();
      ctx.beginPath(); path(); ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.stroke();
    }
    ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
    ctx.strokeStyle = halo; ctx.lineWidth = i === sel ? 11 : 8; ctx.stroke();
    ctx.strokeStyle = col; ctx.lineWidth = i === sel ? 7 : 4; ctx.stroke();
    const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2, txt = m.tag + '  ' + (mt.shape ? mt.shape.label : '?');
    ctx.font = '600 12px Inter, sans-serif'; const tw = ctx.measureText(txt).width;
    ctx.fillStyle = dk ? 'rgba(11,15,26,.88)' : 'rgba(255,255,255,.92)'; ctx.fillRect(x + 7, y - 10, tw + 10, 20);
    ctx.fillStyle = COL[mt.status]; ctx.fillText(txt, x + 12, y + 4);
  });
  picks.forEach((p, i) => { const q = Pj(...p); ctx.fillStyle = '#e8251a'; ctx.beginPath(); ctx.arc(q[0], q[1], 5, 0, 7); ctx.fill();
    if (i) { const q0 = Pj(...picks[0]); ctx.strokeStyle = '#e8251a'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(q0[0], q0[1]); ctx.lineTo(q[0], q[1]); ctx.stroke(); } });
  if (!cloud && !P().members.length) { ctx.fillStyle = dk ? '#9aa6c2' : '#4a5470'; ctx.font = '15px Inter, sans-serif'; ctx.textAlign = 'center'; ctx.fillText('Open a scan, or load the sample frame', W / 2, H / 2); ctx.textAlign = 'start'; }
}
function nearestMember(x, y) {
  let best = -1, bd = 12;
  P().members.forEach((m, i) => {
    const a = view(...m.a), b = view(...m.b), dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2)), d = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}
function nearestPoint(x, y) {
  if (!cloud) return null; let best = null, bd = 8, bz = -Infinity;
  for (let i = 0; i < cloud.n; i++) { const q = view(cloud.x[i], cloud.y[i], cloud.z[i]), d = Math.hypot(q[0] - x, q[1] - y); if (d < 8 && (d < bd - 1 || (Math.abs(d - bd) <= 1 && q[2] > bz))) { bd = d; bz = q[2]; best = [cloud.x[i], cloud.y[i], cloud.z[i]]; } }
  return best;
}
const ftin = ft => { const t = Math.abs(ft) * 12, f = Math.floor(t / 12); return (ft < 0 ? '-' : '') + f + "'-" + fmt(t - f * 12, 2) + '"'; };
function click(x, y) {
  if (mode === 'measure') {
    const p = nearestPoint(x, y); if (!p) return $('meas').textContent = 'No scan point under the cursor. Zoom in and click on a point.';
    picks = picks.length >= 2 ? [p] : picks.concat([p]);
    if (picks.length === 2) {
      const dd = Math.hypot(...[0, 1, 2].map(k => picks[1][k] - picks[0][k]));
      $('meas').innerHTML = `Distance ${esc(ftin(dd))} = ${fmt(dd * 12, 3)} in · ΔZ ${fmt((picks[1][2] - picks[0][2]) * 12, 3)} in <button class="btn" id="asMem">Add as member ends</button>`;
      $('asMem').onclick = () => { P().members.push({ tag: 'M' + (P().members.length + 1), a: picks[0].map(v => Math.round(v * 1000) / 1000), b: picks[1].map(v => Math.round(v * 1000) / 1000), tol: 0.125 }); picks = []; sel = P().members.length - 1; saveAll(); refresh(); };
    } else $('meas').textContent = 'Point 1 at (' + picks[0].map(v => fmt(v, 3)).join(', ') + ') ft. Click the second point.';
    return draw();
  }
  sel = nearestMember(x, y); refresh();
}
{
  let drag = null; const pts = {};
  cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); pts[e.pointerId] = [e.clientX, e.clientY]; drag = { x: e.clientX, y: e.clientY, moved: false, pan: e.shiftKey || e.button === 2 }; });
  cv.addEventListener('pointermove', e => {
    if (!drag || !pts[e.pointerId]) return; const ids = Object.keys(pts);
    if (ids.length === 2) { let [o, p] = ids.map(i => pts[i]); const d0 = Math.hypot(o[0] - p[0], o[1] - p[1]); pts[e.pointerId] = [e.clientX, e.clientY]; [o, p] = ids.map(i => pts[i]); const d1 = Math.hypot(o[0] - p[0], o[1] - p[1]); if (d0 > 0) cam.zoom *= d1 / d0; drag.moved = true; return draw(); }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.pan) { cam.px += dx; cam.py += dy; } else { cam.yaw += dx * 0.01; cam.pitch = Math.max(-1.55, Math.min(1.55, cam.pitch + dy * 0.01)); }
    drag.x = e.clientX; drag.y = e.clientY; pts[e.pointerId] = [e.clientX, e.clientY]; draw();
  });
  cv.addEventListener('pointerup', e => { delete pts[e.pointerId]; const r = cv.getBoundingClientRect(); if (drag && !drag.moved && !Object.keys(pts).length) click(e.clientX - r.left, e.clientY - r.top); if (!Object.keys(pts).length) drag = null; });
  cv.addEventListener('wheel', e => { e.preventDefault(); cam.zoom *= e.deltaY < 0 ? 1.15 : 1 / 1.15; draw(); }, { passive: false });
  cv.addEventListener('contextmenu', e => e.preventDefault());
  const ro = new ResizeObserver(draw); ro.observe(cv);
}

// ---------------------------------------------------------------- lists and detail
function list() {
  const M = P().members;
  $('list').innerHTML = M.length ? '<table><thead><tr><th>Member</th><th>Scan d × bf, in</th><th>Size</th></tr></thead><tbody>' +
    M.map((m, i) => { const mt = match(m); return `<tr data-i="${i}"${i === sel ? ' class="on"' : ''}><td>${esc(m.tag)}</td><td class="n">${m.d ? fmt(+m.d) + ' × ' + fmt(+m.bf) : '—'}</td><td style="color:${COL[mt.status]}">${esc(mt.tag)}</td></tr>`; }).join('') + '</tbody></table>'
    : '<p class="small">No members yet. Switch to Measure, click the two ends of a member on the scan and add it, or import a member list.</p>';
}
function dimTable(m, s) {
  return '<div class="scroll"><table><thead><tr><th>Dim.</th><th>Scan</th><th>Steel Manual</th><th>Diff.</th><th>Allowed</th><th>Result</th></tr></thead><tbody>' +
    dimRows(m, s).map(r => `<tr${r.k === 'tf' || r.k === 'tw' ? ' class="keyrow"' : ''}><td>${r.k}${r.k === 'tf' || r.k === 'tw' ? ' ★' : ''}</td><td class="n">${r.meas == null || r.meas === '' ? '—' : fmt(+r.meas, 3)}</td><td class="n">${r.tab == null ? '—' : fmt(r.tab, 3)}</td><td class="n">${r.diff == null ? '—' : (r.diff >= 0 ? '+' : '') + fmt(r.diff, 3)}</td><td class="n">+${fmt(r.plus, 3)} / −${fmt(r.minus, 3)}</td><td class="st ${r.st.replace(' ', '')}">${r.st}</td></tr>`).join('') + '</tbody></table></div>';
}
function detail() {
  const box = $('detail'), m = P().members[sel];
  if (!m) return box.innerHTML = '<p class="small">Click a member on the scan or in the list to see its scan dimensions beside the Steel Manual values.</p>';
  const mt = match(m), L = Math.hypot(...[0, 1, 2].map(k => m.b[k] - m.a[k]));
  const inp = (k, lab, unit = 'in') => `<label>${lab} <span class="u">${unit}</span><input type="number" step="any" inputmode="decimal" data-k="${k}" value="${m[k] == null ? '' : esc(m[k])}"></label>`;
  const opts = mt.cands.concat(mt.status === 'set' && !mt.cands.includes(mt.shape) ? [mt.shape] : []);
  box.innerHTML = `<h2 style="color:${COL[mt.status]}">${esc(m.tag)}: ${esc(mt.tag)}</h2>
    <p class="small">Length ${esc(ftin(L))} · from (${m.a.map(v => fmt(v)).join(', ')}) to (${m.b.map(v => fmt(v)).join(', ')}) ft</p>
    <div class="grid"><label>Tag<input data-k="tag" value="${esc(m.tag)}"></label>${inp('d', 'd')}${inp('bf', 'bf')}${inp('k', 'k')}${inp('tol', 'Scan tol.')}${inp('beta', 'Web β, STAAD', '°')}</div>
    <div class="acts"><button class="btn" id="readOne"${cloud ? '' : ' disabled title="Open a scan first"'}>Read d and bf from the scan</button></div>
    ${m.readNote ? `<p class="small${m.readWarn ? ' warn' : ''}">${esc(m.readNote)}</p>` : ''}
    <p class="small">Web β is the STAAD BETA angle: the turn of the web about the member axis from STAAD's default (0 = web vertical for a beam). Reading the scan fills it in; type a value to set it yourself, or clear it to let the scan set it.</p>
    <div class="thk"><p class="lead">tf and tw decide the size: within a depth group, d and bf barely change from one weight to the next.</p>
    <div class="grid">${inp('tf', 'tf, flange')}${inp('tw', 'tw, web')}<label>Measured with<select data-k="tsrc"><option value="scan"${m.tsrc !== 'gauge' ? ' selected' : ''}>Scan</option><option value="gauge"${m.tsrc === 'gauge' ? ' selected' : ''}>UT gauge / caliper</option></select></label>${m.tsrc === 'gauge' ? inp('gtol', 'Gauge tol.') : ''}</div>
    <p class="small">For tf use a caliper at the flange tip; for tw an ultrasonic thickness gauge through the web. Remove paint, rust and fireproofing at the reading, or deduct the coating thickness the gauge reports.</p></div>
    ${mt.shape ? `<h3>Scan vs Steel Manual: ${esc(mt.shape.label)} (${esc(LIBNAME[mt.shape.lib])}, ${fmt(mt.shape.W, 1)} lb/ft)</h3>${dimTable(m, mt.shape)}
      <p class="small">Allowed: d and bf = the ${millTol(mt.shape).std} rolling tolerance for this shape plus the scan tolerance; tf and tw = the ${m.tsrc === 'gauge' ? 'gauge' : 'scan'} tolerance; k = the scan tolerance.</p>`
      : '<p class="warn">No shape in this project\'s databases fits d and bf. Check the measurements, or turn on more databases.</p>'}
    ${mt.cands.length > 1 ? `<h3>Shapes that fit d and bf (${mt.cands.length}), lighter first</h3><p class="small">Chosen: ${esc(mt.shape ? mt.shape.label : '—')} — ${esc(mt.basis || '')}.</p><div class="scroll"><table><thead><tr><th>Shape</th><th>lb/ft</th><th>tf</th><th>Δtf</th><th>tw</th><th>Δtw</th></tr></thead><tbody>${mt.cands.slice(0, 12).map(s => `<tr${s === mt.shape ? ' class="on"' : ''}><td>${esc(s.label)}</td><td class="n">${fmt(s.W, 1)}</td><td class="n">${fmt(s.tf, 3)}</td><td class="n">${has(m.tf) ? (m.tf - s.tf >= 0 ? '+' : '') + fmt(m.tf - s.tf, 3) : '—'}</td><td class="n">${fmt(s.tw, 3)}</td><td class="n">${has(m.tw) ? (m.tw - s.tw >= 0 ? '+' : '') + fmt(m.tw - s.tw, 3) : '—'}</td></tr>`).join('')}</tbody></table></div>` : ''}
    <label class="wide">Size after field verification<select id="setSize"><option value="">Lightest that fits (automatic)</option>${opts.map(s => `<option value="${esc(s.id)}"${m.shape === s.id ? ' selected' : ''}>${esc(s.label)} · ${esc(LIBNAME[s.lib])}</option>`).join('')}</select></label>
    <div class="acts"><button class="btn" id="delMem">Delete member</button></div>`;
  box.querySelectorAll('input[data-k],select[data-k]').forEach(el => el.addEventListener('change', () => { const k = el.dataset.k; m[k] = k === 'tag' || k === 'tsrc' ? el.value : el.value === '' ? null : +el.value; if (k === 'beta') m.betaSet = el.value !== ''; saveAll(); refresh(); }));
  $('setSize').onchange = e => { m.shape = e.target.value || undefined; saveAll(); refresh(); };
  $('delMem').onclick = () => { P().members.splice(sel, 1); sel = -1; saveAll(); refresh(); };
  $('readOne').onclick = () => readMembersFromScan([m]).then(() => { saveAll(); refresh(); });
}
function refresh() { list(); detail(); draw(); }

// ---------------------------------------------------------------- export: STAAD (.std, also imports into RISA-3D) and 3D DXF
const g = x => String(Number((+x || 0).toPrecision(6)));
function staad() {
  const tol = 0.05, J = [], notes = [];
  const jid = p => { const q = [p[0], p[2], -p[1]]; for (let i = 0; i < J.length; i++) if (Math.hypot(J[i][0] - q[0], J[i][1] - q[1], J[i][2] - q[2]) <= tol) return i + 1; J.push(q); return J.length; };
  const inc = [], props = {}, betas = {}, M = P().members;
  M.forEach(m => { jid(m.a); jid(m.b); });                   // every member end is a joint
  let n = 0;
  M.forEach(m => {
    const mt = match(m), s = mt.shape; let line;
    if (!s) { line = 'TABLE ST W8X10'; notes.push(`${m.tag}: not identified, W8X10 used as a placeholder`); }
    else if (s.lib === 'aisc') line = 'TABLE ST ' + s.label;
    else { line = `PRIS AX ${g(s.A)} IX ${g(s.J)} IY ${g(s.Iy)} IZ ${g(s.Ix)} YD ${g(s.d)} ZD ${g(s.bf)}`; notes.push(`${m.tag}: ${s.label} written as PRISMATIC`); }
    if (mt.status === 'lightest') notes.push(`${m.tag}: ${s.label} is the lightest that fits; verify in the field`);
    // split the member at any joint that lies on it (another member framing in partway along)
    const A = [m.a[0], m.a[2], -m.a[1]], B = [m.b[0], m.b[2], -m.b[1]], D = [0, 1, 2].map(k => B[k] - A[k]), L2 = D[0] * D[0] + D[1] * D[1] + D[2] * D[2];
    const on = J.map((q, i) => { const t = ((q[0] - A[0]) * D[0] + (q[1] - A[1]) * D[1] + (q[2] - A[2]) * D[2]) / L2, off = Math.hypot(...[0, 1, 2].map(k => q[k] - A[k] - t * D[k])); return { i: i + 1, t, off }; })
      .filter(o => o.t > 1e-6 && o.t < 1 - 1e-6 && o.off <= tol * 2).sort((x, y) => x.t - y.t).map(o => o.i);
    const chain = [jid(m.a), ...on, jid(m.b)], ids = [];
    for (let k = 0; k < chain.length - 1; k++) { n++; inc.push(`${n} ${chain[k]} ${chain[k + 1]};`); ids.push(n); }
    if (on.length) notes.push(`${m.tag}: split at joint${on.length > 1 ? 's' : ''} ${on.join(', ')} where other members frame in (STAAD members ${ids.join(', ')})`);
    else notes.push(`${m.tag}: STAAD member ${ids[0]}`);
    (props[line] = props[line] || []).push(...ids);
    const beta = has(m.beta) ? +m.beta : null;
    if (beta) (betas[beta] = betas[beta] || []).push(...ids);
    if (beta == null) notes.push(`${m.tag}: web direction not known (read d and bf from the scan, or enter β); STAAD's default orientation used`);
  });
  const minY = Math.min(...J.map(j => j[1])), base = J.map((j, i) => Math.abs(j[1] - minY) <= tol ? i + 1 : 0).filter(Boolean);
  const t = ['STAAD SPACE', `* ${P().name} — frame from laser-scan members (Steel Sizer)`, '* Y is vertical. Sizes tagged verify must be field-confirmed. Supports, releases and loads need the engineer\'s review.',
    'UNIT FEET KIP', 'JOINT COORDINATES', ...J.map((j, i) => `${i + 1} ${g(j[0])} ${g(j[1])} ${g(j[2])};`), 'MEMBER INCIDENCES', ...inc,
    'UNIT INCHES KIP', 'MEMBER PROPERTY AMERICAN', ...Object.keys(props).map(l => props[l].join(' ') + ' ' + l),
    'CONSTANTS', 'E 29000 ALL', 'POISSON 0.3 ALL', 'DENSITY 0.000283 ALL',
    ...Object.keys(betas).map(b => `BETA ${b} MEMB ${betas[b].join(' ')}`), 'SUPPORTS', base.join(' ') + ' PINNED', 'FINISH'];
  return { text: t.join('\n') + '\n', notes };
}
function dxf() {
  const L = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '2', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  P().members.forEach(m => {
    const mt = match(m), layer = (mt.shape ? mt.shape.label : 'UNIDENTIFIED').replace(/[^A-Za-z0-9_.-]/g, '_');
    L.push('0', 'LINE', '8', layer, '10', g(m.a[0]), '20', g(m.a[1]), '30', g(m.a[2]), '11', g(m.b[0]), '21', g(m.b[1]), '31', g(m.b[2]));
  });
  L.push('0', 'ENDSEC', '0', 'EOF'); return L.join('\r\n') + '\r\n';
}
function showExport(kind) {
  if (!P().members.length) return $('out').innerHTML = '<p class="small">Add members first.</p>';
  const r = kind === 'dxf' ? { text: dxf(), notes: ['Member centerlines in feet, Z up, one layer per size. In STAAD use File > Import > DXF with Z up; in RISA-3D use File > Import > DXF.'] } : staad();
  const fn = (P().name || 'scan').replace(/[^\w -]/g, '') + (kind === 'dxf' ? ' centerlines.dxf' : ' frame.std');
  $('out').innerHTML = `<p class="small">${kind === 'dxf' ? '' : 'Open in STAAD.Pro, or in RISA-3D with File > Import > STAAD.'}</p><textarea id="txt" rows="9" readonly>${esc(r.text)}</textarea>
    ${r.notes.length ? '<ul class="notes">' + r.notes.map(n => '<li>' + esc(n) + '</li>').join('') + '</ul>' : ''}
    <div class="acts"><button class="btn" id="cp">Copy</button><button class="btn" id="dl">Download ${esc(fn)}</button></div><p class="small" id="msg"></p>`;
  $('cp').onclick = () => navigator.clipboard.writeText(r.text).then(() => $('msg').textContent = 'Copied. Paste into a new ' + (kind === 'dxf' ? '.dxf' : '.std') + ' file.', () => { $('txt').select(); $('msg').textContent = 'Select all and copy.'; });
  $('dl').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.text], { type: 'text/plain' })); a.download = fn; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); $('msg').textContent = 'If nothing downloads here, use Copy.'; };
}

// ---------------------------------------------------------------- wiring
$('proj').onchange = e => { cur = e.target.value; sel = -1; saveAll(); renderProjects(); refresh(); };
if ($('reg')) $('reg').onchange = e => { const v = parseFloat(e.target.value); P().regErr = isNaN(v) ? 0.125 : Math.max(0, v); e.target.value = P().regErr; saveAll(); refresh(); };
$('pname').oninput = e => { P().name = e.target.value; saveAll(); $('proj').selectedOptions[0].textContent = e.target.value || 'Untitled'; };
$('newp').onclick = () => { const p = { id: 'p' + Date.now(), name: 'Project ' + (projects.length + 1), libs: P().libs.slice(), members: [] }; projects.push(p); cur = p.id; sel = -1; saveAll(); renderProjects(); refresh(); $('pname').focus(); };
$('libs').onchange = () => { const on = [...document.querySelectorAll('#libs input[data-lib]:checked')].map(i => i.dataset.lib); if (!on.length) return renderProjects(); P().libs = on; saveAll(); refresh(); };
$('file').onchange = e => e.target.files[0] && readCloud(e.target.files[0]);
// installed app: a scan file opened from the desktop (Open with…) comes in through the launch queue
if ('launchQueue' in window) window.launchQueue.setConsumer(async p => { if (p.files && p.files.length) readCloud(await p.files[0].getFile()); });
$('csv').onchange = e => { const f = e.target.files[0]; if (!f) return; const r = new FileReader(); r.onload = () => $('info').textContent = readMembers(r.result) + ' members imported.'; r.readAsText(f); };
$('sample').onclick = sample;
$('readAll').onclick = () => { if (!cloud) return $('info').textContent = 'Open a scan first.';
  const t0 = Date.now();
  readMembersFromScan(P().members).then(r => { saveAll(); refresh(); $('info').textContent = `Read ${r.ok} of ${P().members.length} members from the scan${r.full ? ' at full resolution' : ''} (${((Date.now() - t0) / 1000).toFixed(1)} s).`; },
    e => { $('info').textContent = 'Could not read the members: ' + e.message; }); };
$('clear').onclick = () => { cloud = null; $('info').textContent = 'Scan cleared. Members are kept.'; draw(); };
$('mSel').onclick = () => { mode = 'select'; picks = []; $('mSel').setAttribute('aria-pressed', 'true'); $('mMeas').setAttribute('aria-pressed', 'false'); $('meas').textContent = 'Click a member for its scan dimensions.'; draw(); };
$('mMeas').onclick = () => { mode = 'measure'; picks = []; $('mMeas').setAttribute('aria-pressed', 'true'); $('mSel').setAttribute('aria-pressed', 'false'); $('meas').textContent = 'Measure: click two scan points.'; };
document.querySelectorAll('[data-v]').forEach(b => b.onclick = () => { const v = { iso: [-0.7, 0.55], plan: [0, 1.5707], front: [0, 0], side: [-1.5708, 0] }[b.dataset.v]; Object.assign(cam, { yaw: v[0], pitch: v[1], px: 0, py: 0, zoom: 1 }); draw(); });
$('list').onclick = e => { const tr = e.target.closest('tr[data-i]'); if (tr) { sel = +tr.dataset.i; refresh(); } };
$('exStd').onclick = () => showExport('std');
$('exDxf').onclick = () => showExport('dxf');
renderProjects();
// Shape tables: plain JSON in a development copy; encrypted in the public app, opened with the key that
// only approved users receive (js/auth.js)
const getTable = l => window.Auth && Auth.locked
  ? Auth.unlock().then(key => fetch(l.file.replace(/\.json$/, '.enc')).then(r => r.arrayBuffer()).then(b => Auth.decrypt(key, b)))
  : fetch(l.file).then(r => r.json());
Promise.all(LIBS.filter(l => l.file).map(l => getTable(l).then(a => a.map((s, i) => Object.assign(s, { lib: l.id, id: l.id + ':' + s.label })))))
  .then(parts => { SHAPES = parts.flat(); $('info').textContent = SHAPES.length + ' shapes loaded. Open a scan, or load the sample frame.'; refresh(); })
  .catch(() => $('info').textContent = 'The shape tables could not be loaded. Reload the page to try again.');
window.Sizer = { thkTol, regErr, sectionPts: m => sectionCache.get(m) || null, config: { set maxPts(v) { MAXPTS = v; }, get maxPts() { return MAXPTS; } }, readMembersFromScan, setCloud, match, dimRows, millTol, betaFor, webDir, readMembers, staad, dxf, P, readSection, readMember, get cloud() { return cloud; }, get shapes() { return SHAPES; }, sample };
}
