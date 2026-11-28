/* ASTM E57 point cloud reader (browser).
   Reads the paged file (1024-byte pages: 1020 data + 4 checksum), the XML section, and each
   data3D scan's CompressedVector of points: cartesian X/Y/Z or spherical range/azimuth/elevation,
   stored as Float (single or double) or bit-packed ScaledInteger / Integer. Applies each scan's
   pose (rotation quaternion + translation). Coordinates are metres, per the E57 standard.
   Large files are read in chunks; every k-th point is kept so the total stays under maxPts. */
(function () {
  var PAGE = 1024, DATA = 1020;
  function physToLog(p) { return Math.floor(p / PAGE) * DATA + (p % PAGE); }
  function logToPhys(l) { return Math.floor(l / DATA) * PAGE + (l % DATA); }

  // Read `len` logical bytes starting at logical offset `lo`.
  async function readLogical(file, lo, len) {
    var out = new Uint8Array(len), p0 = logToPhys(lo), p1 = logToPhys(lo + len - 1) + 1;
    var buf = new Uint8Array(await file.slice(p0, p1).arrayBuffer()), o = 0, p = p0;
    while (o < len) {
      var inPage = p % PAGE, take = Math.min(DATA - inPage, len - o);
      out.set(buf.subarray(p - p0, p - p0 + take), o); o += take; p += take + (PAGE - DATA);
    }
    return out;
  }
  // Sequential logical reader with a chunked buffer.
  function Stream(file, lo, end) { this.f = file; this.pos = lo; this.end = end; this.buf = new Uint8Array(0); this.at = 0; }
  Stream.prototype.need = async function (n) {
    if (this.buf.length - this.at >= n) return;
    var want = Math.min(Math.max(n, 8 << 20), this.end - this.pos);
    var rest = this.buf.subarray(this.at), add = want > 0 ? await readLogical(this.f, this.pos, want) : new Uint8Array(0);
    this.pos += add.length; var b = new Uint8Array(rest.length + add.length); b.set(rest); b.set(add, rest.length); this.buf = b; this.at = 0;
    if (this.buf.length < n) throw new Error('E57 data ends early');
  };
  Stream.prototype.take = async function (n) { await this.need(n); var s = this.buf.subarray(this.at, this.at + n); this.at += n; return s; };

  function u64(dv, o) { return dv.getUint32(o, true) + dv.getUint32(o + 4, true) * 4294967296; }

  var POW2 = []; for (var p2 = 0; p2 <= 60; p2++) POW2.push(Math.pow(2, p2));

  // Decoder for one prototype field; accepts byte buffers packet by packet, yields numbers.
  // Integer and ScaledInteger values are bit-packed, least significant bit first, (raw - minimum)
  // in ceil(log2(max - min + 1)) bits, and a value may run on into the next packet's buffer.
  // A field with minimum = maximum takes no bits: it is a constant and has no buffer data.
  function Decoder(fd) {
    this.fd = fd; this.vals = []; this.carry = new Uint8Array(0); this.bit = 0;
    if (fd.type === 'Float') this.size = fd.precision === 'single' ? 4 : 8;
    else {
      var range = fd.max - fd.min; this.w = range > 0 ? Math.ceil(Math.log2(range + 1)) : 0;
      if (this.w > 64) throw new Error('E57 integer field ' + fd.name + ' is wider than 64 bits');
      this.constant = this.w === 0 ? val(fd, fd.min) : null;
    }
  }
  Decoder.prototype.avail = function () { return this.w === 0 ? Infinity : this.vals.length; };
  Decoder.prototype.get = function (r) { return this.w === 0 ? this.constant : this.vals[r]; };
  Decoder.prototype.drop = function (n) { if (this.w !== 0) this.vals = this.vals.slice(n); };
  Decoder.prototype.push = function (bytes) {
    if (this.w === 0) return;
    var b = this.carry.length ? concat(this.carry, bytes) : bytes, fd = this.fd, out = this.vals;
    if (fd.type === 'Float') {
      var dv = new DataView(b.buffer, b.byteOffset, b.byteLength), n = Math.floor(b.length / this.size), i;
      if (this.size === 4) for (i = 0; i < n; i++) out.push(dv.getFloat32(i * 4, true));
      else for (i = 0; i < n; i++) out.push(dv.getFloat64(i * 8, true));
      this.carry = b.slice(n * this.size); return;
    }
    var w = this.w, bp = this.bit, end = b.length * 8, scaled = fd.type === 'ScaledInteger';
    while (end - bp >= w) {
      var v = (w <= 40 ? bits(b, bp, w) : bits(b, bp, 24) + bits(b, bp + 24, w - 24) * POW2[24]) + fd.min;
      out.push(scaled ? v * fd.scale + fd.offset : v);
      bp += w;
    }
    this.carry = b.slice(bp >>> 3); this.bit = bp & 7;
  };
  // n (<= 40) bits starting at bit position bp, least significant first; exact in a double.
  function bits(b, bp, n) {
    var at = bp >>> 3, sh = bp & 7, v = b[at] >> sh, got = 8 - sh, k = at + 1;
    while (got < n) { v += b[k++] * POW2[got]; got += 8; }
    return v % POW2[n];
  }
  function val(fd, raw) { return fd.type === 'ScaledInteger' ? raw * fd.scale + fd.offset : raw; }
  function concat(a, b) { var c = new Uint8Array(a.length + b.length); c.set(a); c.set(b, a.length); return c; }

  function parseXML(text) {
    var doc = new DOMParser().parseFromString(text, 'application/xml'), root = doc.documentElement, scans = [];
    var kids = function (el) { return el ? Array.prototype.filter.call(el.childNodes, function (n) { return n.nodeType === 1; }) : []; };
    var child = function (el, name) { return kids(el).find(function (n) { return n.localName === name; }); };
    var num = function (el, name, def) { var c = child(el, name); return c ? parseFloat(c.textContent) : def; };
    var d3 = child(root, 'data3D');
    kids(d3).forEach(function (scan) {
      var pts = child(scan, 'points'); if (!pts) return;
      var fields = kids(child(pts, 'prototype')).map(function (f) {
        var t = f.getAttribute('type');
        return { name: f.localName, type: t, precision: f.getAttribute('precision') || 'double',
          min: parseFloat(f.getAttribute('minimum') || '0'), max: parseFloat(f.getAttribute('maximum') || '0'),
          scale: parseFloat(f.getAttribute('scale') || '1'), offset: parseFloat(f.getAttribute('offset') || '0') };
      });
      var pose = child(scan, 'pose'), rot = child(pose, 'rotation'), tr = child(pose, 'translation');
      scans.push({ name: (child(scan, 'name') || {}).textContent || 'scan ' + (scans.length + 1),
        offset: parseFloat(pts.getAttribute('fileOffset')), count: parseFloat(pts.getAttribute('recordCount')), fields: fields,
        q: rot ? [num(rot, 'w', 1), num(rot, 'x', 0), num(rot, 'y', 0), num(rot, 'z', 0)] : [1, 0, 0, 0],
        t: tr ? [num(tr, 'x', 0), num(tr, 'y', 0), num(tr, 'z', 0)] : [0, 0, 0] });
    });
    return scans;
  }

  // opts.visit(x, y, z): called with every valid point (metres, world) instead of keeping a thinned copy
  async function read(file, maxPts, progress, opts) {
    var visit = opts && opts.visit;
    var head = new DataView(await file.slice(0, 48).arrayBuffer());
    var sig = String.fromCharCode.apply(null, new Uint8Array(head.buffer, 0, 8));
    if (sig !== 'ASTM-E57') throw new Error('not an E57 file');
    var xmlPhys = u64(head, 24), xmlLen = u64(head, 32), pageSize = u64(head, 40);
    if (pageSize !== PAGE) throw new Error('unsupported E57 page size ' + pageSize);
    var xml = new TextDecoder().decode(await readLogical(file, physToLog(xmlPhys), xmlLen));
    var scans = parseXML(xml); if (!scans.length) throw new Error('no scans (data3D) in this E57 file');
    var total = scans.reduce(function (s, x) { return s + x.count; }, 0), step = Math.max(1, Math.ceil(total / maxPts));
    var cap = Math.ceil(total / step) + scans.length, X = new Float32Array(cap), Y = new Float32Array(cap), Z = new Float32Array(cap), n = 0, seen = 0, kinds = [];
    // Site (survey) coordinates are too large for single precision: 0.1 in steps at 500 km.
    // When the first point is more than 1 km out, subtract a local origin (rounded to 100 m).
    var origin = null;
    for (var si = 0; si < scans.length; si++) {
      var sc = scans[si], names = sc.fields.map(function (f) { return f.name; });
      var cart = names.indexOf('cartesianX') >= 0, sph = names.indexOf('sphericalRange') >= 0;
      if (!cart && !sph) continue;
      kinds.push(cart ? 'cartesian' : 'spherical');
      var secLo = physToLog(sc.offset), sh = new DataView((await readLogical(file, secLo, 32)).buffer);
      var secLen = u64(sh, 8), dataLo = physToLog(u64(sh, 16));
      var st = new Stream(file, dataLo, secLo + secLen), dec = sc.fields.map(function (f) { return new Decoder(f); });
      var ix = names.indexOf(cart ? 'cartesianX' : 'sphericalRange'), iy = names.indexOf(cart ? 'cartesianY' : 'sphericalAzimuth'), iz = names.indexOf(cart ? 'cartesianZ' : 'sphericalElevation');
      var inv = names.indexOf(cart ? 'cartesianInvalidState' : 'sphericalInvalidState');
      var q = sc.q, w = q[0], qx = q[1], qy = q[2], qz = q[3], done = 0;
      // rotation matrix from the unit quaternion
      var R = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - w * qz), 2 * (qx * qz + w * qy),
        2 * (qx * qy + w * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - w * qx),
        2 * (qx * qz - w * qy), 2 * (qy * qz + w * qx), 1 - 2 * (qx * qx + qy * qy)];
      if (dec.length > 65535) throw new Error('too many E57 fields');
      while (done < sc.count) {
        if (st.end - st.pos + st.buf.length - st.at < 4) throw new Error('E57 scan "' + sc.name + '" ends after ' + done + ' of ' + sc.count + ' points');
        // Every packet starts: type (1 byte), flags/reserved (1), length - 1 (2). Empty packets are 4 bytes.
        var hdr = await st.take(4), hv = new DataView(hdr.buffer, hdr.byteOffset, 4), type = hv.getUint8(0), plen = hv.getUint16(2, true) + 1;
        if (type !== 1) { if (plen > 4) await st.take(plen - 4); continue; }   // index (0) or empty (2) packet
        var cb = await st.take(2), cnt = cb[0] | (cb[1] << 8);
        if (cnt !== dec.length) throw new Error('E57 packet has ' + cnt + ' bytestreams, expected ' + dec.length);
        var lens = await st.take(cnt * 2), lv = new DataView(lens.buffer, lens.byteOffset, cnt * 2), Ls = [], used = 6 + cnt * 2;
        for (var b = 0; b < cnt; b++) Ls.push(lv.getUint16(b * 2, true));
        for (b = 0; b < cnt; b++) { dec[b].push((await st.take(Ls[b])).slice()); used += Ls[b]; }
        if (plen > used) await st.take(plen - used);                    // padding to the packet length
        var ready = Math.min(sc.count - done, Math.min.apply(null, dec.map(function (d) { return d.avail(); })));
        for (var r = 0; r < ready; r++, seen++) {
          if (!visit && (seen % step || n >= cap)) continue;
          if (inv >= 0 && dec[inv].get(r) !== 0) continue;
          var a = dec[ix].get(r), bb = dec[iy].get(r), c = dec[iz].get(r), x, y, z;
          if (cart) { x = a; y = bb; z = c; } else { var ce = Math.cos(c); x = a * ce * Math.cos(bb); y = a * ce * Math.sin(bb); z = a * Math.sin(c); }
          var wx = R[0] * x + R[1] * y + R[2] * z + sc.t[0], wy = R[3] * x + R[4] * y + R[5] * z + sc.t[1], wz = R[6] * x + R[7] * y + R[8] * z + sc.t[2];
          if (!isFinite(wx) || !isFinite(wy) || !isFinite(wz)) continue;
          if (visit) { visit(wx, wy, wz); continue; }
          if (!origin) origin = Math.max(Math.abs(wx), Math.abs(wy), Math.abs(wz)) > 1000
            ? [wx, wy, wz].map(function (v) { return Math.round(v / 100) * 100; }) : [0, 0, 0];
          X[n] = wx - origin[0]; Y[n] = wy - origin[1]; Z[n] = wz - origin[2]; n++;
        }
        dec.forEach(function (d) { d.drop(ready); });
        done += ready;
        if (progress) progress(seen / total);
      }
    }
    if (!kinds.length) throw new Error('no scan in this E57 file has x y z or range / azimuth / elevation');
    return { x: X.subarray(0, n), y: Y.subarray(0, n), z: Z.subarray(0, n), n: n, scans: scans.length, total: total, kinds: kinds, origin: origin || [0, 0, 0] };
  }
  window.E57 = { read: read };
})();
