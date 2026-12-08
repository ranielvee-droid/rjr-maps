// Writes the road network file of each area in areas.json: "<area>-roads.json".
// Owner, 7 Dec 2026: RJR's own directions on the store PC (no Google, no
// OSRM program, works offline). The store server reads this file to find
// the way for a delivery truck or three-wheeler. Shared format (8 Dec 2026):
//
//   { "schema": 1, "area": "bago-city", "bounds": [w,s,e,n], "osmTimestamp": ISO,
//     "attribution": "© OpenStreetMap contributors, ODbL 1.0",
//     "nodes": [lat1e6, lng1e6, ...],      // each road point ONCE, so crossings connect
//     "ways": [ { "id", "c", "n", "o", "acc", "hgv", "w", "pts": [nodeIndex, ...] } ] }
//
//   node scripts/build-roads.mjs <osm.pbf> <areas.json> <outdir> [--osm-timestamp <ISO>]
//
// Reads the OpenStreetMap file twice, one part at a time (light on memory):
// first the roads, then only the points those roads use. A road is kept when
// any of its points lies inside the area widened by 0.02 degrees (about 2 km);
// the whole road is kept. The data time comes from the file's own header
// unless --osm-timestamp is given. No npm packages needed.

import { writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAreas } from './areas.mjs';
import { readOsmPbfFile, readOsmHeaderFile } from './osm-pbf.mjs';

export const ROADS_SCHEMA = 1;
/** About 2 km around the area, so roads just outside still join. */
export const WIDEN_DEG = 0.02;

/** Road kinds a vehicle can use. Footways, paths, steps, cycleways and roads being built are never kept. */
export const KEPT_CLASSES = new Set([
  'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link',
  'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'unclassified',
  'residential', 'living_street', 'service', 'track', 'road',
]);

/** The credit the ODbL asks for; the road file travels on its own, so it carries it too. */
export const ROADS_ATTRIBUTION = '© OpenStreetMap contributors, ODbL 1.0';
/** Longest road name the store server takes (server/src/maps/roads-file.ts). */
export const MAX_NAME = 200;

/** The file name of an area's road network. */
export const roadsFileName = (area) => `${area}-roads.json`;

const low = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : undefined);

/** A plain number in metres or tonnes ("3", "3.5", "3,5", "3.5 m", "5 t"), else null. */
function amount(v, unit) {
  const s = low(v);
  if (!s) return null;
  const m = new RegExp(`^(\\d+(?:[.,]\\d+)?)\\s*(?:${unit})?$`).exec(s);
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * A road name the store server takes: no < > or control characters, spaces tidied,
 * at most 200 letters; null when nothing is left. Anyone can edit OpenStreetMap, and
 * one bad name would make every store PC refuse the whole monthly map (8 Dec 2026).
 */
/** Letters the store server refuses in a name (server/src/maps/roads-file.ts NOT_PLAIN, 8 Dec 2026): < >, control
 *  letters (also \u0080-\u009f), invisible zero-width and direction letters, and the byte-order mark. */
export const NOT_PLAIN_RE = /[<>\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
const NOT_PLAIN_ALL = new RegExp(NOT_PLAIN_RE.source, 'g');

export function cleanName(v) {
  if (typeof v !== 'string') return null;
  let s = v.replace(NOT_PLAIN_ALL, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > MAX_NAME) {
    s = s.slice(0, MAX_NAME);
    if (/[\ud800-\udbff]$/.test(s)) s = s.slice(0, -1); // never cut a letter in half
    s = s.trim();
  }
  return s || null;
}

/** The road facts the route finder needs, from the OpenStreetMap tags; null when the road is not kept. */
export function wayInfo(tags) {
  const c = low(tags.highway);
  if (!c || !KEPT_CLASSES.has(c)) return null;

  // Name, else the official name, else the road number (e.g. "N7"), made plain (cleanName).
  const name = cleanName(tags.name) ?? cleanName(tags.official_name) ?? cleanName(tags.ref);

  // One way: 1 = only along the drawing, -1 = only against it, 0 = both ways.
  const ow = low(tags.oneway);
  let o = 0;
  if (ow === 'yes' || ow === 'true' || ow === '1') o = 1;
  else if (ow === '-1' || ow === 'reverse') o = -1;
  else if (ow === 'no' || ow === 'false' || ow === '0') o = 0;
  else if (low(tags.junction) === 'roundabout' || low(tags.junction) === 'circular') o = 1; // both mean one way in OSM

  // Access for motor vehicles: the most exact tag wins (motor_vehicle, then vehicle, then access).
  const accTag = [tags.motor_vehicle, tags.vehicle, tags.access].map(low).find((v) => v !== undefined && v !== '');
  const acc = accTag === 'no' || accTag === 'private' || accTag === 'destination' ? accTag : null;

  // Trucks: hgv=no/yes, or a weight limit under 10 tonnes means no trucks.
  const hgvTag = low(tags.hgv);
  let hgv = hgvTag === 'no' || hgvTag === 'yes' ? hgvTag : null;
  // Closed to cars (motorcar=no, often lanes only for motorcycles and tricycles):
  // no trucks either, three-wheelers still go (8 Dec 2026).
  if (hgv === null && low(tags.motorcar) === 'no') hgv = 'no';
  if (hgv === null) {
    const t = amount(tags.maxweight, 't');
    if (t !== null && t < 10) hgv = 'no';
  }

  // Width in metres when the map has it.
  const width = amount(tags.width, 'm');

  return { c, n: name, o, acc, hgv, w: width !== null && width < 100 ? width : null };
}

/** Area bounds [w,s,e,n] widened by d degrees. */
export function widen(bounds, d = WIDEN_DEG) {
  return [bounds[0] - d, bounds[1] - d, bounds[2] + d, bounds[3] + d];
}

/**
 * Makes one area's road network file content.
 *   ways:    [{ id, refs: [osmNodeId, ...], info: wayInfo(...) }] (any order; written in id order)
 *   coordOf: osmNodeId -> [lat1e6, lng1e6] or null when the file does not have that point
 * Returns { roads, stats }.
 */
export function buildAreaRoads({ area, bounds, osmTimestamp, ways, coordOf }) {
  const [w, s, e, n] = widen(bounds).map((v) => Math.round(v * 1e6));
  const inside = (c) => c !== null && c[0] >= s && c[0] <= n && c[1] >= w && c[1] <= e;
  const nodes = [];
  const index = new Map(); // OSM node id -> index in "nodes"
  const out = [];
  const stats = { waysKept: 0, waysSplit: 0, pointsMissing: 0 };
  const sorted = [...ways].sort((a, b) => a.id - b.id);
  for (const way of sorted) {
    const coords = Array.from(way.refs, (ref) => coordOf(ref));
    if (!coords.some(inside)) continue;
    // A point the file lacks (cut at the edge of the source file) splits the road
    // into pieces. Only one piece is kept, so each road id is in the file once (the
    // store server refuses a repeated id): the longest piece that touches the area.
    const runs = [];
    let run = [];
    way.refs.forEach((ref, i) => {
      if (coords[i] === null) {
        stats.pointsMissing += 1;
        if (run.length) runs.push(run);
        run = [];
      } else if (run[run.length - 1] !== ref) { // the same point twice in a row is dropped
        run.push(ref);
      }
    });
    if (run.length) runs.push(run);
    const pieces = runs.filter((r) => r.length >= 2);
    if (pieces.length > 1) stats.waysSplit += 1;
    let best = null;
    for (const r of pieces) if (r.some((ref) => inside(coordOf(ref))) && (best === null || r.length > best.length)) best = r;
    for (const piece of best ? [best] : []) {
      const pts = piece.map((ref) => {
        let k = index.get(ref);
        if (k === undefined) {
          k = nodes.length / 2;
          index.set(ref, k);
          const c = coordOf(ref);
          nodes.push(c[0], c[1]);
        }
        return k;
      });
      const { c, n: name, o, acc, hgv, w: width } = way.info;
      out.push({ id: way.id, c, n: name, o, acc, hgv, w: width, pts });
    }
    if (best) stats.waysKept += 1;
  }
  stats.namesBorrowed = borrowNames(out);
  return {
    roads: { schema: ROADS_SCHEMA, area, bounds, osmTimestamp, attribution: ROADS_ATTRIBUTION, nodes, ways: out },
    stats: { ...stats, ways: out.length, nodes: nodes.length / 2 },
  };
}

/** Main road kinds whose unnamed pieces may borrow a name (one side of a divided highway is often drawn without one). */
const BORROW_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
/**
 * 8 Dec 2026: an unnamed piece of a main road (e.g. one carriageway of the national highway in Bago City) takes the
 * name of the same kind of road it joins at its ends, when all those named roads agree on one name. Repeated so a
 * chain of unnamed pieces gets the name too. Changes `ways` in place; returns how many got a name.
 */
export function borrowNames(ways) {
  const atEnd = new Map(); // point index -> ways that start or end there
  for (const wy of ways) {
    if (!BORROW_CLASSES.has(wy.c)) continue;
    for (const p of [wy.pts[0], wy.pts[wy.pts.length - 1]]) {
      const l = atEnd.get(p);
      if (l) l.push(wy); else atEnd.set(p, [wy]);
    }
  }
  let count = 0;
  for (let pass = 0; pass < 20; pass++) {
    const found = [];
    for (const wy of ways) {
      if (wy.n !== null || !BORROW_CLASSES.has(wy.c)) continue;
      const names = new Set();
      for (const p of [wy.pts[0], wy.pts[wy.pts.length - 1]]) {
        for (const x of atEnd.get(p) ?? []) if (x !== wy && x.c === wy.c && x.n !== null) names.add(x.n);
      }
      if (names.size === 1) found.push([wy, [...names][0]]);
    }
    if (!found.length) break;
    for (const [wy, n] of found) { wy.n = n; count += 1; }
  }
  return count;
}

/** Index of x in the sorted array a, or -1. */
function find(a, x) {
  let lo = 0, hi = a.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = a[mid];
    if (v === x) return mid;
    if (v < x) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}

/** Reads the OpenStreetMap file (two passes) and writes one roads file per area. Returns what was written. */
export function buildRoads({ pbfPath, areasPath, outDir, osmTimestamp, log = () => {} }) {
  const areas = loadAreas(areasPath);
  let ts = osmTimestamp;
  if (ts === undefined) ts = readOsmHeaderFile(pbfPath).replicationTimestamp ?? undefined;
  if (!ts || Number.isNaN(Date.parse(ts))) {
    throw new Error('no data time: the map file header has none, so give --osm-timestamp <ISO time>');
  }
  ts = new Date(ts).toISOString();

  // Pass 1: the roads (points are not decoded).
  const ways = [];
  let refCount = 0;
  readOsmPbfFile(pbfPath, {
    way(wy) {
      const info = wayInfo(wy.tags);
      if (!info || wy.refs.length < 2) return;
      ways.push({ id: wy.id, refs: Float64Array.from(wy.refs), info });
      refCount += wy.refs.length;
    },
  });
  // Every point any road uses, sorted, once.
  const all = new Float64Array(refCount);
  let k = 0;
  for (const wy of ways) { all.set(wy.refs, k); k += wy.refs.length; }
  all.sort();
  let u = 0;
  for (let i = 0; i < all.length; i++) if (i === 0 || all[i] !== all[i - 1]) all[u++] = all[i];
  const ids = all.subarray(0, u);
  log(`pass 1: ${ways.length} roads use ${ids.length} points`);

  // Pass 2: only the points those roads use.
  const lat = new Int32Array(ids.length);
  const lng = new Int32Array(ids.length);
  const have = new Uint8Array(ids.length);
  readOsmPbfFile(pbfPath, {
    node(nd) {
      const i = find(ids, nd.id);
      if (i < 0) return;
      lat[i] = Math.round(nd.lat * 1e6);
      lng[i] = Math.round(nd.lon * 1e6);
      have[i] = 1;
    },
  });
  const coordOf = (id) => {
    const i = find(ids, id);
    return i >= 0 && have[i] ? [lat[i], lng[i]] : null;
  };

  mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const a of areas) {
    const { roads, stats } = buildAreaRoads({ area: a.area, bounds: a.bounds, osmTimestamp: ts, ways, coordOf });
    const path = join(outDir, roadsFileName(a.area));
    writeFileSync(path, JSON.stringify(roads));
    const bytes = statSync(path).size;
    log(`${roadsFileName(a.area)}: ${stats.ways} roads, ${stats.nodes} points, ` +
      `${bytes} bytes${stats.namesBorrowed ? `, ${stats.namesBorrowed} unnamed main-road pieces named after the road they join` : ''}${stats.pointsMissing ? `, ${stats.pointsMissing} points missing in the source (${stats.waysSplit} roads cut short)` : ''}`);
    written.push({ area: a.area, path, bytes, ...stats });
  }
  return written;
}

// Command line
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--osm-timestamp');
  const osmTimestamp = i >= 0 ? args[i + 1] : undefined;
  const pos = args.filter((_, j) => i < 0 || (j !== i && j !== i + 1));
  if (pos.length !== 3 || (i >= 0 && !osmTimestamp)) {
    console.error('usage: node scripts/build-roads.mjs <osm.pbf> <areas.json> <outdir> [--osm-timestamp <ISO time>]');
    process.exit(2);
  }
  const t0 = Date.now();
  try {
    buildRoads({ pbfPath: pos[0], areasPath: pos[1], outDir: pos[2], osmTimestamp, log: (m) => console.log(m) });
    const mem = Math.round(process.memoryUsage().rss / 1048576);
    console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s (memory ${mem} MB)`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
