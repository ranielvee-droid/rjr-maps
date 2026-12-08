// Reads an OpenStreetMap ".osm.pbf" file (the free map data of the area).
// Our own small reader, plain JavaScript, no npm packages (only node:zlib).
// Ported from the tested reader of the RJR ERP (.dev/maps/proto/pbf-read.ts),
// owner's date 8 Dec 2026. It understands what the files from the
// OpenStreetMap mirrors contain: blocks of nodes (also "dense" nodes), ways
// and relations, each with their tags.
// Format: https://wiki.openstreetmap.org/wiki/PBF_Format (a series of blobs;
// each blob is zlib-compressed protobuf).
//
//   readOsmPbf(bytes, { node, way, relation })     whole file already in memory
//   readOsmPbfFile(path, { node, way, relation })  reads one blob at a time (light on memory)
//   readOsmHeaderFile(path)                        the file's header (data time, programs)
//
// A handler that is not given is skipped quickly (for example: no "node"
// handler means the node blocks are not decoded at all).
//   node(n)     n = { id, lat, lon, tags: {..} | null }
//   way(w)      w = { id, refs: [nodeId, ...], tags: {..} }
//   relation(r) r = { id, members: [{ type: 'node'|'way'|'relation', ref, role }], tags: {..} }

import { inflateSync } from 'node:zlib';
import { openSync, readSync, closeSync, fstatSync } from 'node:fs';

/** A tiny protobuf reader (only what the OSM format uses). */
class Pb {
  constructor(buf, end = buf.length) {
    this.buf = buf;
    this.end = end;
    this.pos = 0;
  }
  varint() {
    let r = 0, s = 0, b;
    do {
      b = this.buf[this.pos++];
      if (s < 28) r |= (b & 0x7f) << s; else r += (b & 0x7f) * 2 ** s;
      s += 7;
    } while (b & 0x80);
    return s <= 28 ? r >>> 0 : r;
  }
  /** Signed varint (zigzag). Values in OSM files fit in 53 bits. */
  svarint() { const v = this.varint64(); return v % 2 === 0 ? v / 2 : -(v + 1) / 2; }
  varint64() {
    let r = 0, m = 1, b;
    do { b = this.buf[this.pos++]; r += (b & 0x7f) * m; m *= 128; } while (b & 0x80);
    return r;
  }
  bytes() { const n = this.varint(); const v = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return v; }
  skip(wire) {
    if (wire === 0) this.varint64();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) { const n = this.varint(); this.pos += n; }
    else if (wire === 5) this.pos += 4;
    else throw new Error(`map file: unknown field type ${wire}`);
  }
  /** Packed repeated varints. */
  packed(signed) {
    const n = this.varint(); const end = this.pos + n; const out = [];
    while (this.pos < end) out.push(signed ? this.svarint() : this.varint64());
    return out;
  }
}
const td = new TextDecoder();
const MEMBER_TYPES = ['node', 'way', 'relation'];

function blob(raw) {
  const p = new Pb(raw);
  let data = null, zlib = null;
  while (p.pos < p.end) {
    const k = p.varint(); const f = k >>> 3, w = k & 7;
    if (f === 1 && w === 2) data = p.bytes();
    else if (f === 3 && w === 2) zlib = p.bytes();
    else p.skip(w);
  }
  if (zlib) return inflateSync(zlib);
  if (data) return data;
  throw new Error('map file: a part is compressed in a way this reader does not know (only zlib).');
}

function block(buf, h) {
  const p = new Pb(buf);
  let strings = [];
  const groups = [];
  let gran = 100, latOff = 0, lonOff = 0;
  while (p.pos < p.end) {
    const k = p.varint(); const f = k >>> 3, w = k & 7;
    if (f === 1 && w === 2) {
      const st = new Pb(p.bytes()); strings = [];
      while (st.pos < st.end) { const kk = st.varint(); if (kk >>> 3 === 1) strings.push(td.decode(st.bytes())); else st.skip(kk & 7); }
    } else if (f === 2 && w === 2) groups.push(p.bytes());
    else if (f === 17) gran = p.varint();
    else if (f === 19) latOff = p.varint64();
    else if (f === 20) lonOff = p.varint64();
    else p.skip(w);
  }
  const coord = (off, v) => (off + gran * v) * 1e-9;
  const tagsOf = (keys, vals) => {
    if (!keys.length) return null;
    const t = {};
    for (let i = 0; i < keys.length; i++) t[strings[keys[i]]] = strings[vals[i]];
    return t;
  };
  for (const g of groups) {
    const gp = new Pb(g);
    while (gp.pos < gp.end) {
      const k = gp.varint(); const f = k >>> 3, w = k & 7;
      if (f === 2 && w === 2 && h.node) { // dense nodes
        const d = new Pb(gp.bytes());
        let ids = [], lats = [], lons = [], kv = [];
        while (d.pos < d.end) {
          const kk = d.varint(); const ff = kk >>> 3;
          if (ff === 1) ids = d.packed(true); else if (ff === 8) lats = d.packed(true); else if (ff === 9) lons = d.packed(true);
          else if (ff === 10) kv = d.packed(false); else d.skip(kk & 7);
        }
        let id = 0, lat = 0, lon = 0, j = 0;
        for (let i = 0; i < ids.length; i++) {
          id += ids[i]; lat += lats[i]; lon += lons[i];
          let tags = null;
          if (kv.length) {
            while (j < kv.length && kv[j] !== 0) { (tags ??= {})[strings[kv[j]]] = strings[kv[j + 1]]; j += 2; }
            j++;
          }
          h.node({ id, lat: coord(latOff, lat), lon: coord(lonOff, lon), tags });
        }
      } else if (f === 1 && w === 2 && h.node) { // plain node
        const d = new Pb(gp.bytes());
        let id = 0, lat = 0, lon = 0, keys = [], vals = [];
        while (d.pos < d.end) {
          const kk = d.varint(); const ff = kk >>> 3;
          if (ff === 1) id = d.svarint(); else if (ff === 2) keys = d.packed(false); else if (ff === 3) vals = d.packed(false);
          else if (ff === 8) lat = d.svarint(); else if (ff === 9) lon = d.svarint(); else d.skip(kk & 7);
        }
        h.node({ id, lat: coord(latOff, lat), lon: coord(lonOff, lon), tags: tagsOf(keys, vals) });
      } else if (f === 3 && w === 2 && h.way) {
        const d = new Pb(gp.bytes());
        let id = 0, keys = [], vals = [], refs = [];
        while (d.pos < d.end) {
          const kk = d.varint(); const ff = kk >>> 3;
          if (ff === 1) id = d.varint64(); else if (ff === 2) keys = d.packed(false); else if (ff === 3) vals = d.packed(false);
          else if (ff === 8) refs = d.packed(true); else d.skip(kk & 7);
        }
        let r = 0; const abs = refs.map((x) => (r += x));
        h.way({ id, refs: abs, tags: tagsOf(keys, vals) ?? {} });
      } else if (f === 4 && w === 2 && h.relation) {
        const d = new Pb(gp.bytes());
        let id = 0, keys = [], vals = [], roles = [], mids = [], types = [];
        while (d.pos < d.end) {
          const kk = d.varint(); const ff = kk >>> 3;
          if (ff === 1) id = d.varint64(); else if (ff === 2) keys = d.packed(false); else if (ff === 3) vals = d.packed(false);
          else if (ff === 8) roles = d.packed(false); else if (ff === 9) mids = d.packed(true); else if (ff === 10) types = d.packed(false); else d.skip(kk & 7);
        }
        let m = 0;
        const members = mids.map((x, i) => ({ type: MEMBER_TYPES[types[i] ?? 0], ref: (m += x), role: strings[roles[i]] ?? '' }));
        h.relation({ id, members, tags: tagsOf(keys, vals) ?? {} });
      } else gp.skip(w);
    }
  }
}

/** Reads a BlobHeader: { type, size }. */
function blobHeader(buf) {
  const hp = new Pb(buf);
  let type = '', size = 0;
  while (hp.pos < hp.end) { const k = hp.varint(); const f = k >>> 3; if (f === 1) type = td.decode(hp.bytes()); else if (f === 3) size = hp.varint(); else hp.skip(k & 7); }
  return { type, size };
}

/** Reads the OSMHeader block: the data time (osmosis replication timestamp), programs and needed features. */
function headerBlock(buf) {
  const p = new Pb(buf);
  const out = { required: [], optional: [], writingProgram: null, source: null, replicationTimestamp: null, bbox: null };
  while (p.pos < p.end) {
    const k = p.varint(); const f = k >>> 3, w = k & 7;
    if (f === 1 && w === 2) {
      const b = new Pb(p.bytes()); const v = {};
      while (b.pos < b.end) {
        const kk = b.varint(); const ff = kk >>> 3;
        if (ff >= 1 && ff <= 4) v[['left', 'right', 'top', 'bottom'][ff - 1]] = b.svarint() * 1e-9; else b.skip(kk & 7);
      }
      out.bbox = v;
    } else if (f === 4 && w === 2) out.required.push(td.decode(p.bytes()));
    else if (f === 5 && w === 2) out.optional.push(td.decode(p.bytes()));
    else if (f === 16 && w === 2) out.writingProgram = td.decode(p.bytes());
    else if (f === 17 && w === 2) out.source = td.decode(p.bytes());
    else if (f === 32 && w === 0) out.replicationTimestamp = new Date(p.varint64() * 1000).toISOString();
    else p.skip(w);
  }
  return out;
}

// Only these features are understood; a file that needs anything else is refused.
const KNOWN_FEATURES = new Set(['OsmSchema-V0.6', 'DenseNodes', 'HistoricalInformation']);
function checkFeatures(header) {
  for (const f of header.required) {
    if (!KNOWN_FEATURES.has(f)) throw new Error(`map file needs "${f}", which this reader does not know`);
  }
}

/** Goes through the whole file once (already in memory) and hands every node, way and relation to the handlers. */
export function readOsmPbf(file, h) {
  let pos = 0;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  while (pos < file.length) {
    const hl = view.getUint32(pos); pos += 4;
    const { type, size } = blobHeader(file.subarray(pos, pos + hl)); pos += hl;
    const raw = file.subarray(pos, pos + size); pos += size;
    if (type === 'OSMData') block(blob(raw), h);
    else if (type === 'OSMHeader') checkFeatures(headerBlock(blob(raw)));
  }
}

/** Calls fn(type, rawBlob) for each blob of the file, reading one blob at a time. */
function eachBlob(path, fn) {
  const fd = openSync(path, 'r');
  try {
    const total = fstatSync(fd).size;
    const len = Buffer.alloc(4);
    let pos = 0;
    const readExact = (buf, at) => {
      let got = 0;
      while (got < buf.length) {
        const n = readSync(fd, buf, got, buf.length - got, at + got);
        if (n === 0) throw new Error('map file ends in the middle of a part (download not complete?)');
        got += n;
      }
    };
    while (pos < total) {
      readExact(len, pos); pos += 4;
      const hl = len.readUInt32BE(0);
      if (hl === 0 || hl > 64 * 1024) throw new Error('map file: a part header is damaged');
      const hb = Buffer.alloc(hl); readExact(hb, pos); pos += hl;
      const { type, size } = blobHeader(hb);
      if (size > 32 * 1024 * 1024) throw new Error('map file: a part is too big (damaged file?)');
      const raw = Buffer.alloc(size); readExact(raw, pos); pos += size;
      if (fn(type, raw) === false) return;
    }
  } finally {
    closeSync(fd);
  }
}

/** Like readOsmPbf, but reads the file from disk one blob at a time (the file is never all in memory). */
export function readOsmPbfFile(path, h) {
  eachBlob(path, (type, raw) => {
    if (type === 'OSMData') block(blob(raw), h);
    else if (type === 'OSMHeader') checkFeatures(headerBlock(blob(raw)));
  });
}

/** The header of the file: { replicationTimestamp: ISO | null, writingProgram, source, required, optional, bbox }. */
export function readOsmHeaderFile(path) {
  let header = null;
  eachBlob(path, (type, raw) => {
    if (type === 'OSMHeader') { header = headerBlock(blob(raw)); return false; }
    return undefined;
  });
  if (!header) throw new Error('map file has no header (is it an .osm.pbf file?)');
  return header;
}
