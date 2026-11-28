/* Steel Sizer drawings: plan and elevations of the scanned members with sizes and dimension strings
   between framing members, written as an 11 x 17 PDF sheet, a 2D DXF drawing (true size, feet) and
   a 3D DXF model in the scan's own coordinates (to lay over the scan in Navisworks or AutoCAD).

   Views are built once as primitives in view units (feet): lines, text (height in paper inches),
   scan points. Each writer places them: the PDF at a standard architectural scale, the 2D DXF at
   true size with text scaled to that same plotting scale.
   Dimensions are drawn as lines, ticks and text (exploded), not associative DIMENSION entities. */
(function () {
  const S = () => window.Sizer;
  const COL = { matched: [0.10, 0.50, 0.22], set: [0.07, 0.25, 0.88], lightest: [0.72, 0.43, 0.0], none: [0.78, 0.16, 0.16] };
  const ACI = { matched: 3, set: 5, lightest: 30, none: 1 };
  const STATUS = { matched: 'Matched', set: 'Set after field check', lightest: 'Smaller used - VERIFY', none: 'Not identified' };
  const SCALES = [[1 / 0.333333, '3" = 1\'-0"'], [1 / 0.666667, '1 1/2" = 1\'-0"'], [1, '1" = 1\'-0"'], [4 / 3, '3/4" = 1\'-0"'], [2, '1/2" = 1\'-0"'],
    [8 / 3, '3/8" = 1\'-0"'], [4, '1/4" = 1\'-0"'], [16 / 3, '3/16" = 1\'-0"'], [8, '1/8" = 1\'-0"'], [32 / 3, '3/32" = 1\'-0"'], [16, '1/16" = 1\'-0"'], [32, '1/32" = 1\'-0"'], [64, '1/64" = 1\'-0"']]
    .map(([ftPerIn, label]) => ({ s: ftPerIn, label })).sort((a, b) => a.s - b.s);

  // feet to feet-inches, to the nearest 1/16 in: 15'-3 1/8"
  function ftin(ft) {
    const neg = ft < 0; let t = Math.round(Math.abs(ft) * 192); const f = Math.floor(t / 192); t -= f * 192;
    const i = Math.floor(t / 16); let n = t % 16, dn = 16; while (n && n % 2 === 0) { n /= 2; dn /= 2; }
    return (neg ? '-' : '') + f + "'-" + i + (n ? ' ' + n + '/' + dn : '') + '"';
  }
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k], cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];

  // ------------------------------------------------------------------ members as 3D geometry (feet)
  function members() {
    return S().P().members.map(m => {
      const mt = S().match(m), sh = mt.shape;
      const L = Math.hypot(...sub(m.b, m.a)); if (L < 0.01) return null;
      const e = mul(sub(m.b, m.a), 1 / L), w = S().webDir(m), f = cross(e, w);
      const d = sh ? sh.d : +m.d || 12, bf = sh ? sh.bf : +m.bf || 6, tf = sh ? sh.tf : +m.tf || 0.5, tw = sh ? sh.tw : +m.tw || 0.3;
      const h = d / 24, b = bf / 24, t = tf / 12, u = tw / 24;
      const prof = [[-b, h], [b, h], [b, h - t], [u, h - t], [u, -h + t], [b, -h + t], [b, -h], [-b, -h], [-b, -h + t], [-u, -h + t], [-u, h - t], [-b, h - t]];
      const at = (s, q) => add(add(m.a, mul(e, s * L)), add(mul(f, q[0]), mul(w, q[1])));
      const segs = [];                                         // wireframe: end outlines and flange-tip edges
      [0, 1].forEach(s => prof.forEach((q, j) => segs.push([at(s, q), at(s, prof[(j + 1) % prof.length])])));
      [[-b, h], [b, h], [-b, -h], [b, -h]].forEach(q => segs.push([at(0, q), at(1, q)]));
      const kind = Math.abs(e[2]) > 0.95 ? 'col' : Math.abs(e[2]) < 0.1 ? 'beam' : 'brace';
      // top of steel for a level member: centerline plus the section's half-height in z
      const dz = +m.d > 0 ? +m.d / 24 : h, bz = +m.bf > 0 ? +m.bf / 24 : b;           // scan readings where taken
      const halfZ = Math.abs(w[2]) * dz + Math.abs(f[2]) * bz;
      return { m, mt, sh, size: sh ? sh.label : '?', status: mt.status, e, w, f, L, segs, kind, halfZ,
        mid: mul(add(m.a, m.b), 0.5), zlo: Math.min(m.a[2], m.b[2]), zhi: Math.max(m.a[2], m.b[2]) };
    }).filter(Boolean);
  }

  // ------------------------------------------------------------------ views
  // A view projects (x, y, z) to (u, v). prims: {t:'line', a, b, kind}, {t:'text', p, s, h, rot, al, kind}
  const VIEWS = {
    plan: { title: 'PLAN', note: 'looking down', P: p => [p[0], p[1]], depth: p => p[2], acrossU: 0, acrossV: 1 },
    front: { title: 'FRONT ELEVATION', note: 'looking north (+y), all members projected', P: p => [p[0], p[2]], depth: p => p[1], acrossU: 0 },
    side: { title: 'SIDE ELEVATION', note: 'looking west (-x), all members projected', P: p => [p[1], p[2]], depth: p => -p[0], acrossU: 1 }
  };
  const coincide = (p, q) => {                                         // same projected line, overlapping
    const d = [p.b[0] - p.a[0], p.b[1] - p.a[1]], L = Math.hypot(...d), n = [-d[1] / L, d[0] / L];
    const off = r => Math.abs((r[0] - p.a[0]) * n[0] + (r[1] - p.a[1]) * n[1]), along = r => ((r[0] - p.a[0]) * d[0] + (r[1] - p.a[1]) * d[1]) / L;
    if (off(q.a) > 0.1 || off(q.b) > 0.1) return false;
    const lo = Math.min(along(q.a), along(q.b)), hi = Math.max(along(q.a), along(q.b));
    return Math.min(hi, L) - Math.max(lo, 0) > 0.5 * Math.min(L, hi - lo);
  };
  // Place tags at scale s (ft per paper inch): along the member, sliding along it and then to the
  // other side when a tag would overlap one already placed. Columns in plan get their tag beside them.
  function placeTags(view, s, H = 0.09) {
    const done = [], out = [];
    const rectOf = (c, rot, w, h) => { const ux = [Math.cos(rot), Math.sin(rot)], uy = [-Math.sin(rot), Math.cos(rot)], pts = [];
      [[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]].forEach(([x, y]) => pts.push([c[0] / s + x * ux[0] + y * uy[0], c[1] / s + x * ux[1] + y * uy[1]]));
      return { x0: Math.min(...pts.map(p => p[0])), x1: Math.max(...pts.map(p => p[0])), y0: Math.min(...pts.map(p => p[1])), y1: Math.max(...pts.map(p => p[1])) }; };
    const hit = r => done.some(q => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0);
    view.tags.slice().sort((p, q) => q.len - p.len).forEach(t => {
      const w = tw(t.s, H);
      if (t.len <= 1) {                                                    // beside a column section in plan
        const tries = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
        for (let k = 0; k < tries.length; k++) {
          const [sx, sy] = tries[k], c = [t.a[0] + sx * (t.half + 0.06 * s + w * s / 2), t.a[1] + sy * (t.half + 0.03 * s) - (sy < 0 ? H * s : 0)];
          const r = rectOf(c, 0, w, H);
          if (!hit(r) || k === tries.length - 1) { done.push(r); out.push({ p: c, rot: 0, al: 'cb', s: t.s, h: H, status: t.status }); return; }
        }
      }
      let rot = Math.atan2(t.b[1] - t.a[1], t.b[0] - t.a[0]); if (rot > Math.PI / 2 + 1e-6) rot -= Math.PI; if (rot <= -Math.PI / 2 + 1e-6) rot += Math.PI;
      const nrm = [-Math.sin(rot), Math.cos(rot)], tries = [];
      [0.5, 0.3, 0.7, 0.2, 0.8].forEach(f => [1, -1].forEach(side => tries.push([f, side])));
      for (let k = 0; k < tries.length; k++) {
        const [f, side] = tries[k], m = [t.a[0] + (t.b[0] - t.a[0]) * f, t.a[1] + (t.b[1] - t.a[1]) * f];
        const lift = t.half + 0.05 * s + (side < 0 ? H * s : 0), c = [m[0] + nrm[0] * lift * side, m[1] + nrm[1] * lift * side];
        const r = rectOf(c, rot, w, H);
        if (!hit(r) || k === tries.length - 1) { done.push(r); out.push({ p: c, rot, al: 'cb', s: t.s, h: H, status: t.status }); return; }
      }
    });
    return out;
  }
  const cluster = (vals, tol = 0.05) => { const s = vals.slice().sort((a, b) => a - b), out = []; s.forEach(v => { if (!out.length || v - out[out.length - 1] > tol) out.push(v); }); return out; };

  function buildView(key, M, origin) {
    const V = VIEWS[key], prims = [], P = V.P, labels = [];
    const box = { u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity };
    const grow = q => { box.u0 = Math.min(box.u0, q[0]); box.u1 = Math.max(box.u1, q[0]); box.v0 = Math.min(box.v0, q[1]); box.v1 = Math.max(box.v1, q[1]); };
    M.forEach(g => {
      g.segs.forEach(([a, b]) => { const p = P(a), q = P(b); if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-4) return; prims.push({ t: 'line', a: p, b: q, kind: 'steel', status: g.status }); grow(p); grow(q); });
      const a = P(g.m.a), b = P(g.m.b), len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len > 0.05) prims.push({ t: 'line', a, b, kind: 'cl', status: g.status });
      labels.push({ g, a, b, len });
    });
    if (!isFinite(box.u0)) return null;
    const dims = [];                                                   // {dir:'h'|'v', at:[...positions], side}
    if (key === 'plan') {
      const xs = cluster(M.filter(g => g.kind === 'col' || (g.kind === 'beam' && Math.abs(g.e[1]) > 0.9)).flatMap(g => g.kind === 'col' ? [g.m.a[0]] : [g.m.a[0], g.m.b[0]]));
      const ys = cluster(M.filter(g => g.kind === 'col' || (g.kind === 'beam' && Math.abs(g.e[0]) > 0.9)).flatMap(g => g.kind === 'col' ? [g.m.a[1]] : [g.m.a[1], g.m.b[1]]));
      if (xs.length > 1) dims.push({ dir: 'h', at: xs, side: 'below' });
      if (ys.length > 1) dims.push({ dir: 'v', at: ys, side: 'left' });
    } else {
      const k = V.acrossU, other = 1 - k;                                // members that run into the page sit at a u position
      const us = cluster(M.filter(g => g.kind === 'col' || (g.kind === 'beam' && Math.abs(g.e[other]) > 0.9)).flatMap(g => [g.m.a[k]]));
      if (us.length > 1) dims.push({ dir: 'h', at: us, side: 'below' });
      const lv = [];
      M.forEach(g => { if (g.kind === 'col') lv.push({ z: g.zlo, what: 'B.O. COL' }, { z: g.zhi, what: 'T.O. COL' }); if (g.kind === 'beam') lv.push({ z: g.mid[2] + g.halfZ, what: 'T.O.S.' }); });
      const zs = cluster(lv.map(l => l.z), 0.03).map(z => { const c = lv.filter(l => Math.abs(l.z - z) <= 0.03); return c.reduce((a, l) => a + l.z, 0) / c.length; });
      if (zs.length > 1) dims.push({ dir: 'v', at: zs, side: 'right', levels: zs.map(z => { const w = lv.filter(l => Math.abs(l.z - z) <= 0.04).map(l => l.what); const name = w.includes('T.O.S.') ? 'T.O.S.' : w[0]; return name + ' EL ' + ftin(z + origin[2]); }) });
    }
    // One label per line on the drawing: members that fall on the same projected line share it.
    // Members that run into the page in an elevation show as sections only; the plan labels them.
    const groups = [];
    labels.forEach(l => {
      if (l.len <= 1 && key !== 'plan') return;
      const same = groups.find(gr => gr.len > 1 && l.len > 1 ? coincide(gr, l) : gr.len <= 1 && l.len <= 1 && Math.hypot(gr.a[0] - l.a[0], gr.a[1] - l.a[1]) < 0.1);
      if (same) same.items.push(l.g); else groups.push({ a: l.a, b: l.b, len: l.len, items: [l.g] });
    });
    const RANK = { matched: 0, set: 1, lightest: 2, none: 3 };
    const tags = [];                                                   // one tag per size on each line
    groups.forEach(gr => {
      const bySize = {}; gr.items.forEach(g => (bySize[g.size] = bySize[g.size] || []).push(g));
      const half = Math.max(...gr.items.map(g => Math.max(g.sh ? g.sh.d : 10, g.sh ? g.sh.bf : 8) / 24));
      Object.keys(bySize).forEach(z => {
        const it = bySize[z], st = it.reduce((w, g) => RANK[g.status] > RANK[w] ? g.status : w, 'matched');
        tags.push({ a: gr.a, b: gr.b, len: gr.len, half, status: st, s: it.map(g => g.m.tag).join(', ') + '  ' + z + (st === 'lightest' || st === 'none' ? ' (VERIFY)' : '') });
      });
    });
    return { key, title: V.title, note: V.note, prims, tags, box, dims, P, depth: V.depth };
  }

  // Lay the view out at scale s (ft per paper inch): returns the dimension and title primitives in view units.
  function annotate(view, s) {
    const out = [], H = 0.09, gap = 0.06 * s, step = 0.42 * s, B = view.box, tick = 0.05 * s;
    const line = (a, b) => out.push({ t: 'line', a, b, kind: 'dim' });
    const text = (p, str, rot, al, h = H, kind = 'dimtext') => out.push({ t: 'text', p, s: str, rot, al, h, kind });
    view.dims.forEach(d => {
      const strings = d.at.length > 2 ? [d.at, [d.at[0], d.at[d.at.length - 1]]] : [d.at];
      strings.forEach((at, i) => {
        if (d.dir === 'h') {
          const y = d.side === 'below' ? B.v0 - step * (i + 1) : B.v1 + step * (i + 1), y0 = d.side === 'below' ? B.v0 - gap : B.v1 + gap;
          at.forEach(x => line([x, y0], [x, y + (d.side === 'below' ? -tick : tick)]));
          line([at[0] - tick, y], [at[at.length - 1] + tick, y]);
          at.forEach(x => line([x - tick, y - tick], [x + tick, y + tick]));
          for (let j = 0; j < at.length - 1; j++) text([(at[j] + at[j + 1]) / 2, y + 0.04 * s], ftin(at[j + 1] - at[j]), 0, 'cb');
        } else {
          const right = d.side === 'right', x = right ? B.u1 + step * (i + 1) : B.u0 - step * (i + 1), x0 = right ? B.u1 + gap : B.u0 - gap;
          at.forEach(v => line([x0, v], [x + (right ? tick : -tick), v]));
          line([x, at[0] - tick], [x, at[at.length - 1] + tick]);
          at.forEach(v => line([x - tick, v - tick], [x + tick, v + tick]));
          for (let j = 0; j < at.length - 1; j++) text([x - 0.04 * s, (at[j] + at[j + 1]) / 2], ftin(at[j + 1] - at[j]), Math.PI / 2, 'cb');
          if (d.levels && i === strings.length - 1) d.levels.forEach((lab, j) => text([x + 0.12 * s, at[j]], lab, 0, 'lm', 0.08, 'level'));
        }
      });
    });
    return out;
  }
  // extents of a view in paper inches at scale s, including dimension strings and level labels
  function paperSize(view, s) {
    const B = view.box, nH = Math.max(0, ...view.dims.filter(d => d.dir === 'h').map(d => d.at.length > 2 ? 2 : 1));
    const nV = view.dims.filter(d => d.dir === 'v'), vRight = nV.filter(d => d.side === 'right'), vLeft = nV.filter(d => d.side === 'left');
    const cnt = a => Math.max(0, ...a.map(d => d.at.length > 2 ? 2 : 1));
    const lev = vRight.some(d => d.levels) ? 1.3 : 0;
    const tag = view.key === 'plan' ? 1.4 : 0.2;                      // room for tags beside column sections
    return { w: (B.u1 - B.u0) / s + 0.42 * (cnt(vRight) + cnt(vLeft)) + lev + tag + 0.3, h: (B.v1 - B.v0) / s + 0.42 * nH + 0.5,
      padL: 0.42 * cnt(vLeft) + 0.15, padB: 0.42 * nH + 0.15 };
  }
  function pickScale(view, W, H) {
    for (const sc of SCALES) { const p = paperSize(view, sc.s); if (p.w <= W && p.h <= H) return sc; }
    return SCALES[SCALES.length - 1];
  }

  function schedule(M) {
    return M.map(g => {
      const m = g.m, thk = (m.tf != null && m.tf !== '' ? 'tf ' + (+m.tf).toFixed(3) : '') + (m.tw != null && m.tw !== '' ? (m.tf ? ', ' : '') + 'tw ' + (+m.tw).toFixed(3) : '');
      return [m.tag, g.size, STATUS[g.status], m.d ? (+m.d).toFixed(2) + ' x ' + (+m.bf).toFixed(2) : '-', thk ? thk + (m.tsrc === 'gauge' ? ' (gauge)' : ' (scan)') : '-',
        m.beta != null && m.beta !== '' ? String(+m.beta) : '-', ftin(g.L), g.status];
    });
  }
  const SCHED_HEAD = ['Mark', 'Size', 'Status', 'Scan d x bf, in', 'tf / tw, in', 'Beta', 'Length'];

  function scanPoints(view, maxN) {
    const c = S().cloud; if (!c) return [];
    const B = view.box, mg = Math.max(B.u1 - B.u0, B.v1 - B.v0) * 0.08 + 1, step = Math.max(1, Math.ceil(c.n / maxN)), out = [];
    for (let i = 0; i < c.n; i += step) { const q = view.P([c.x[i], c.y[i], c.z[i]]); if (q[0] >= B.u0 - mg && q[0] <= B.u1 + mg && q[1] >= B.v0 - mg && q[1] <= B.v1 + mg) out.push(q); }
    return out;
  }

  function build() {
    const M = members(); if (!M.length) throw new Error('No members yet: add members on the scan or import a member list.');
    const origin = S().P().origin || [0, 0, 0];
    const views = ['plan', 'front', 'side'].map(k => buildView(k, M, origin)).filter(Boolean);
    return { M, views, origin, project: S().P().name || 'Project', scan: S().P().scanName || (S().cloud && S().cloud.name) || '', sched: schedule(M) };
  }

  // ------------------------------------------------------------------ PDF (11 x 17, vector, Helvetica)
  const HW = { ' ': 278, '!': 278, '"': 355, '#': 556, '%': 889, '&': 667, "'": 191, '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278, ':': 278, ';': 278, '=': 584, '?': 556,
    I: 278, J: 500, M: 833, W: 944, m: 833, w: 722, i: 222, j: 222, l: 222, f: 278, t: 278, r: 333 };
  const tw = (s, h) => [...s].reduce((a, ch) => a + (HW[ch] || (/[0-9]/.test(ch) ? 556 : /[A-Z]/.test(ch) ? 667 : 520)), 0) / 1000 * h;
  const pstr = s => '(' + s.replace(/[\\()]/g, c => '\\' + c).replace(/×/g, '\\327').replace(/°/g, '\\260').replace(/[^\x20-\x7e\\]/g, '?') + ')';

  function pdf(D) {
    const PW = 17, PH = 11, pages = [];
    let o = [];
    const n = v => (Math.round(v * 72 * 100) / 100).toString();
    const rgb = (c, f) => o.push(c.map(x => x.toFixed(3)).join(' ') + (f ? ' rg' : ' RG'));
    const lw = w => o.push(w + ' w');
    const L = (a, b) => o.push(`${n(a[0])} ${n(a[1])} m ${n(b[0])} ${n(b[1])} l S`);
    const R = (x, y, w, h) => o.push(`${n(x)} ${n(y)} ${n(w)} ${n(h)} re S`);
    const T = (p, s, h, rot = 0, al = 'lb', bold = false) => {
      const w = tw(s, h), c = Math.cos(rot), si = Math.sin(rot);
      const dx = al[0] === 'c' ? -w / 2 : al[0] === 'r' ? -w : 0, dy = al[1] === 'm' ? -h * 0.35 : al[1] === 't' ? -h * 0.75 : 0;
      const x = p[0] + dx * c - dy * si, y = p[1] + dx * si + dy * c;
      o.push(`BT /${bold ? 'F2' : 'F1'} ${(h * 72).toFixed(2)} Tf ${c.toFixed(4)} ${si.toFixed(4)} ${(-si).toFixed(4)} ${c.toFixed(4)} ${n(x)} ${n(y)} Tm ${pstr(s)} Tj ET`);
    };
    // sheet frame and title block
    const frame = (sheet) => {
      rgb([0, 0, 0]); lw(1.2); R(0.4, 0.4, PW - 0.8, PH - 0.8);
      const tbx = PW - 0.4 - 3.4; lw(0.8); L([tbx, 0.4], [tbx, PH - 0.4]);
      o.push('0 0 0 rg');
      const rows = [['PROJECT', D.project], ['DRAWING', 'STEEL SIZE SURVEY FROM LASER SCAN'], ['SCAN', D.scan || '-'], ['DATE', new Date().toISOString().slice(0, 10)], ['SHEET', sheet]];
      let y = 0.4 + 0.42 * rows.length; lw(0.5);
      rows.forEach(([k, v]) => { L([tbx, y], [PW - 0.4, y]); T([tbx + 0.08, y - 0.14], k, 0.07); T([tbx + 0.08, y - 0.32], v.length > 44 ? v.slice(0, 43) + '...' : v, 0.1, 0, 'lb', true); y -= 0.42; });
      const ny = 0.4 + 0.42 * rows.length + 0.15;
      const notes = ['NOTES', '1. Sizes are from a laser scan checked against the shape tables:', '   d and bf from the scan; tf and tw by UT gauge / caliper where noted.',
        '2. Members marked VERIFY: readings fit more than one shape or fall', '   between shapes; the smaller, lighter shape is shown. Field verify.',
        '3. Dimensions are to member centerlines (T.O.S. = top of steel),', '   measured on the scan. Elevations are in the scan\'s coordinates.',
        '4. For review by the engineer of record; not for fabrication.'];
      notes.forEach((t, i) => T([tbx + 0.08, ny + 0.17 * (notes.length - i)], t, i ? 0.075 : 0.09, 0, 'lb', !i));
      return { tbx, top: ny + 0.17 * (notes.length + 1) + 0.1 };
    };
    // page 1: views and the start of the schedule
    const f1 = frame('S-1');
    const left = 0.6, right = f1.tbx - 0.2, top = PH - 0.6, bottom = 0.6, midY = 5.55;
    const boxes = { plan: [left, midY, right - left, top - midY], front: [left, bottom, (right - left) * 0.55, midY - bottom - 0.2], side: [left + (right - left) * 0.56, bottom, (right - left) * 0.44, midY - bottom - 0.2] };
    D.views.forEach(v => {
      const [bx, by, bw, bh] = boxes[v.key], sc = pickScale(v, bw, bh - 0.45), s = sc.s, ps = paperSize(v, s);
      const ox = bx + (bw - ps.w) / 2 + ps.padL - v.box.u0 / s, oy = by + 0.45 + (bh - 0.45 - ps.h) / 2 + ps.padB - v.box.v0 / s;
      const X = q => [ox + q[0] / s, oy + q[1] / s];
      // scan points, light grey
      const pts = scanPoints(v, 30000); o.push('0.78 0.80 0.86 rg'); let run = [];
      pts.forEach(q => { const p = X(q); run.push(`${n(p[0] - 0.004)} ${n(p[1] - 0.004)} 0.6 0.6 re`); if (run.length > 500) { o.push(run.join(' ') + ' f'); run = []; } });
      if (run.length) o.push(run.join(' ') + ' f');
      // steel, then centerlines (dash-dot), then labels
      v.prims.filter(p => p.t === 'line' && p.kind === 'steel').forEach(p => { rgb(COL[p.status]); lw(0.7); L(X(p.a), X(p.b)); });
      o.push('[6 2 1 2] 0 d'); v.prims.filter(p => p.t === 'line' && p.kind === 'cl').forEach(p => { rgb(COL[p.status]); lw(0.35); L(X(p.a), X(p.b)); }); o.push('[] 0 d');
      placeTags(v, s).forEach(p => { rgb(COL[p.status], true); T(X(p.p), p.s, p.h, p.rot, p.al, true); });
      // dimensions
      o.push('0 0 0 rg'); rgb([0, 0, 0]); lw(0.35);
      annotate(v, s).forEach(p => { if (p.t === 'line') L(X(p.a), X(p.b)); else T(X(p.p), p.s, p.h, p.rot, p.al); });
      // view title
      T([bx + 0.05, by + 0.22], v.title, 0.13, 0, 'lb', true); lw(0.8); L([bx + 0.05, by + 0.18], [bx + 0.05 + tw(v.title, 0.13), by + 0.18]);
      T([bx + 0.05, by + 0.04], 'SCALE: ' + sc.label + '   (' + v.note + ')', 0.075);
    });
    // schedule in the right column, above the notes; continued on page 2 when long
    const colW = [0.45, 1.05, 1.0, 0.0], rowH = 0.17;
    const sched = (rowsIn, x, yTop, yMin, small) => {
      const h = small ? 0.07 : 0.085; let y = yTop; T([x, y], 'MEMBER SCHEDULE', 0.11, 0, 'lb', true); y -= 0.22;
      const cols = small ? [[0, 'Mark'], [0.42, 'Size'], [1.25, 'Scan d x bf'], [2.2, 'Status']] : SCHED_HEAD.map((t, i) => [[0, 0.7, 2.0, 3.8, 5.3, 7.2, 7.8][i], t]);
      cols.forEach(([dx, t]) => T([x + dx, y], t, h, 0, 'lb', true)); lw(0.5); rgb([0, 0, 0]); L([x, y - 0.05], [x + (small ? 3.2 : 8.8), y - 0.05]); y -= rowH + 0.02;
      let i = 0;
      for (; i < rowsIn.length && y > yMin; i++, y -= rowH) {
        const r = rowsIn[i];
        const short = { matched: 'Matched', set: 'Set (field)', lightest: 'VERIFY', none: 'Not identified' }[r[7]];
        (small ? [r[0], r[1], r[3], short] : r.slice(0, 7)).forEach((v, j) => { o.push(j === 1 || (small ? j === 3 : j === 2) ? COL[r[7]].map(c => c.toFixed(3)).join(' ') + ' rg' : '0 0 0 rg'); T([x + cols[j][0], y], v, h, 0, 'lb', j === 1); });
      }
      o.push('0 0 0 rg'); return i;
    };
    const shown = sched(D.sched, f1.tbx + 0.08, PH - 0.65, f1.top + 0.1, true);
    if (shown < D.sched.length) T([f1.tbx + 0.08, f1.top], `Continued on S-2 (${D.sched.length - shown} more)`, 0.075);
    pages.push(o.join('\n')); o = [];
    if (shown >= D.sched.length) return pdfFile(pages, PW * 72, PH * 72);
    // page 2: the full schedule
    const f2 = frame('S-2'); let start = 0;
    while (start < D.sched.length) { const k = sched(D.sched.slice(start), 0.8, PH - 0.8, 0.7, false); start += k; if (start < D.sched.length) { pages.push(o.join('\n')); o = []; frame('S-' + (pages.length + 1)); } }
    pages.push(o.join('\n'));
    return pdfFile(pages, PW * 72, PH * 72);
  }
  function pdfFile(pages, W, H) {
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', null,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
      '<< /Producer (Steel Sizer) /Title (Steel size survey from laser scan) >>'];
    const kids = [];
    pages.forEach(c => {
      objs.push(`<< /Length ${c.length} >>\nstream\n${c}\nendstream`);
      objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${objs.length} 0 R >>`);
      kids.push(objs.length + ' 0 R');
    });
    objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
    let out = '%PDF-1.4\n', offs = [];
    objs.forEach((b, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${b}\nendobj\n`; });
    const x = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(v => String(v).padStart(10, '0') + ' 00000 n \n').join('');
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${x}\n%%EOF\n`;
    return out;
  }

  // ------------------------------------------------------------------ DXF (R12, ASCII; AutoCAD saves it as DWG)
  const lname = s => String(s).toUpperCase().replace(/[^A-Z0-9_$-]/g, '_');
  const num = v => String(Math.round(v * 10000) / 10000);
  function dxfDoc(layers, ents, insunits) {
    const L = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '9', '$INSUNITS', '70', String(insunits), '0', 'ENDSEC',
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'LTYPE', '70', '3',
      '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0',
      '0', 'LTYPE', '2', 'CENTER', '70', '0', '3', 'Center ____ _ ____ _', '72', '65', '73', '4', '40', '2.0', '49', '1.25', '49', '-0.25', '49', '0.25', '49', '-0.25',
      '0', 'LTYPE', '2', 'DASHED', '70', '0', '3', 'Dashed __ __ __', '72', '65', '73', '2', '40', '0.75', '49', '0.5', '49', '-0.25',
      '0', 'ENDTAB', '0', 'TABLE', '2', 'LAYER', '70', String(Object.keys(layers).length)];
    Object.keys(layers).forEach(k => L.push('0', 'LAYER', '2', k, '70', '0', '62', String(layers[k].c), '6', layers[k].lt || 'CONTINUOUS'));
    L.push('0', 'ENDTAB', '0', 'TABLE', '2', 'STYLE', '70', '1', '0', 'STYLE', '2', 'STANDARD', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', '0.2', '3', 'txt', '4', '', '0', 'ENDTAB',
      '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES');
    return L.concat(ents, ['0', 'ENDSEC', '0', 'EOF']).join('\r\n') + '\r\n';
  }
  const eLine = (lay, a, b) => ['0', 'LINE', '8', lay, '10', num(a[0]), '20', num(a[1]), '30', num(a[2] || 0), '11', num(b[0]), '21', num(b[1]), '31', num(b[2] || 0)];
  const ePoint = (lay, p) => ['0', 'POINT', '8', lay, '10', num(p[0]), '20', num(p[1]), '30', num(p[2] || 0)];
  function eText(lay, p, h, s, rot = 0, al = 'lb') {
    const ha = { l: 0, c: 1, r: 2 }[al[0]], va = { b: 1, m: 2, t: 3 }[al[1]];
    const t = ['0', 'TEXT', '8', lay, '10', num(p[0]), '20', num(p[1]), '30', num(p[2] || 0), '40', num(h), '1', s.replace(/×/g, 'x'), '50', num(rot * 180 / Math.PI)];
    if (ha || va !== 1) t.push('72', String(ha), '73', String(va), '11', num(p[0]), '21', num(p[1]), '31', num(p[2] || 0));
    return t;
  }

  // 2D drawing at true size (feet); text heights for plotting at each view's scale
  function dxf2d(D) {
    const layers = { 'S-SCAN': { c: 9 }, 'S-ANNO-DIMS': { c: 2 }, 'S-ANNO-LEVEL': { c: 2 }, 'S-ANNO-TITLE': { c: 7 }, 'S-ANNO-SCHED': { c: 7 }, 'S-ANNO-TAG': { c: 7 } };
    Object.keys(ACI).forEach(st => { layers['S-STEEL-' + lname(st === 'lightest' ? 'verify' : st)] = { c: ACI[st] }; layers['S-CL-' + lname(st === 'lightest' ? 'verify' : st)] = { c: ACI[st], lt: 'CENTER' }; });
    const lay = (kind, st) => (kind === 'cl' ? 'S-CL-' : 'S-STEEL-') + lname(st === 'lightest' ? 'verify' : st);
    const ents = []; let ox = 0, oy = 0, rowH = 0;
    const order = ['plan', 'front', 'side'], placed = {};
    order.forEach((k, i) => {
      const v = D.views.find(x => x.key === k); if (!v) return;
      const sc = pickScale(v, 12.5, 4.6), s = sc.s, ps = paperSize(v, s);
      if (k === 'front') { ox = 0; oy -= rowH + 2 * s; rowH = 0; }
      const shift = [ox + ps.padL * s - v.box.u0, oy + ps.padB * s - v.box.v0 - ps.h * s];
      const X = q => [q[0] + shift[0], q[1] + shift[1]];
      scanPoints(v, 15000).forEach(q => ents.push(...ePoint('S-SCAN', X(q))));
      v.prims.forEach(p => { if (p.t === 'line') ents.push(...eLine(lay(p.kind, p.status), X(p.a), X(p.b))); });
      placeTags(v, s).forEach(p => ents.push(...eText('S-ANNO-TAG', X(p.p), p.h * s, p.s, p.rot, p.al)));
      annotate(v, s).forEach(p => p.t === 'line' ? ents.push(...eLine('S-ANNO-DIMS', X(p.a), X(p.b))) : ents.push(...eText(p.kind === 'level' ? 'S-ANNO-LEVEL' : 'S-ANNO-DIMS', X(p.p), p.h * s, p.s, p.rot, p.al)));
      const ty = oy - ps.h * s - 0.25 * s;
      ents.push(...eText('S-ANNO-TITLE', [ox, ty], 0.13 * s, v.title, 0, 'lt'), ...eText('S-ANNO-TITLE', [ox, ty - 0.22 * s], 0.075 * s, 'PLOT AT ' + sc.label + '   (' + v.note + ')', 0, 'lt'));
      placed[k] = { s, w: ps.w * s, h: ps.h * s + 0.6 * s };
      ox += ps.w * s + 1.5 * s; rowH = Math.max(rowH, ps.h * s + 0.6 * s);
    });
    // schedule below the elevations, text sized for the plan's plotting scale
    const s = (placed.plan || placed.front || { s: 4 }).s; let y = oy - rowH - 1.2 * s;
    ents.push(...eText('S-ANNO-SCHED', [0, y], 0.12 * s, 'MEMBER SCHEDULE - ' + D.project, 0, 'lb')); y -= 0.3 * s;
    const cx = [0, 0.7, 2.0, 3.8, 5.3, 7.2, 7.8].map(v => v * s);
    SCHED_HEAD.forEach((t, j) => ents.push(...eText('S-ANNO-SCHED', [cx[j], y], 0.085 * s, t, 0, 'lb'))); y -= 0.22 * s;
    D.sched.forEach(r => { r.slice(0, 7).forEach((t, j) => ents.push(...eText('S-ANNO-SCHED', [cx[j], y], 0.08 * s, t, 0, 'lb'))); y -= 0.17 * s; });
    return dxfDoc(layers, ents, 2);
  }

  // 3D model in the scan's coordinates (feet, Z up), so it lands on the scan when both are loaded
  function dxf3d(D, withScan) {
    const o = D.origin, layers = { 'S-SCAN': { c: 9 }, 'S-CL': { c: 4, lt: 'CENTER' }, 'S-TAG': { c: 7 } }, ents = [];
    const W = p => [p[0] + o[0], p[1] + o[1], p[2] + o[2]];
    D.M.forEach(g => {
      const lay = 'STEEL-' + lname(g.size) + (g.status === 'lightest' || g.status === 'none' ? '-VERIFY' : '');
      layers[lay] = { c: ACI[g.status] };
      g.segs.forEach(([a, b]) => ents.push(...eLine(lay, W(a), W(b))));
      ents.push(...eLine('S-CL', W(g.m.a), W(g.m.b)));
      const top = add(g.mid, [0, 0, (g.kind === 'col' ? 0 : g.halfZ) + 0.4]);
      ents.push(...eText('S-TAG', W(top), 0.35, g.m.tag + ' ' + g.size + (g.status === 'lightest' || g.status === 'none' ? ' VERIFY' : ''), 0, 'cb'));
    });
    const c = S().cloud;
    if (withScan && c) { const step = Math.max(1, Math.ceil(c.n / 60000)); for (let i = 0; i < c.n; i += step) ents.push(...ePoint('S-SCAN', W([c.x[i], c.y[i], c.z[i]]))); }
    return dxfDoc(layers, ents, 2);
  }

  // ------------------------------------------------------------------ buttons
  function save(text, name, type) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  function wire() {
    const el = id => document.getElementById(id), msg = t => { if (el('drMsg')) el('drMsg').textContent = t; };
    const base = () => (S().P().name || 'scan').replace(/[^\w -]/g, '');
    const run = (fn, name, type, done) => () => { try { const t = fn(); save(t, base() + name, type); msg(done); } catch (e) { msg(e.message); } };
    if (el('drPdf')) el('drPdf').onclick = run(() => pdf(build()), ' steel survey.pdf', 'application/pdf', 'PDF sheet saved: plan, front and side elevations with dimensions between members, member schedule.');
    if (el('drDxf')) el('drDxf').onclick = run(() => dxf2d(build()), ' steel survey 2D.dxf', 'application/dxf', '2D DXF saved, true size in feet. In AutoCAD, SAVEAS gives a DWG.');
    if (el('dr3d')) el('dr3d').onclick = run(() => dxf3d(build(), el('drPts') && el('drPts').checked), ' steel model 3D.dxf', 'application/dxf',
      '3D DXF saved in the scan\'s coordinates (feet). Navisworks: Append it with the ReCap .rcp. AutoCAD: POINTCLOUDATTACH the .rcp at 0,0,0, then INSERT or XREF this file at 0,0,0.');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();

  window.Drawings = { build, pdf: () => pdf(build()), dxf2d: () => dxf2d(build()), dxf3d: withScan => dxf3d(build(), withScan), ftin, _views: () => build().views };
})();
