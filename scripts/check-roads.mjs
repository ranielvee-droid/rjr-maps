// Checks a road network file made by build-roads.mjs before it is published,
// so the store PC never gets a broken one (owner's date 8 Dec 2026).
//
//   node scripts/check-roads.mjs <area>-roads.json [--area <id>] [--bounds w,s,e,n]
//
// Checks: the shared format (schema 1, every field), the area name (and the
// file name "<area>-roads.json"), at least two road points, every point number
// of every road in range, and that the roads join up: one connected group must
// hold at least half of all road pieces. Prints the counts and the size.
// Since 16 Dec 2026 also the optional road details ("details" at the top,
// then s, br, fd, mw, mh, ms on a road; see build-roads.mjs).
// It is never weaker than the store server's own check (server/src/maps/
// roads-file.ts parseRoads in RJR ERP): a file the store PC would refuse makes
// it refuse the whole monthly release, map included, so it stops here instead.
// Exit 0 = good, 1 = bad. No npm packages needed.

import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEPT_CLASSES, MAX_NAME, NOT_PLAIN_RE, ROADS_ATTRIBUTION, ROAD_DETAILS, roadsFileName } from './build-roads.mjs';

const AREA_RE = /^[a-z0-9-]{1,40}$/;
const TOP_KEYS = ['schema', 'area', 'bounds', 'osmTimestamp', 'attribution', 'nodes', 'ways'];
/** Optional top-level keys (16 Dec 2026): "details" = the optional road keys this file may carry. */
const TOP_OPTIONAL = ['details'];
/** The store server's rules (roads-file.ts): plain names, width under 1000 m, at most 100,000 points per road. */
// 8 Dec 2026: the same letters the store server refuses (server/src/maps/roads-file.ts NOT_PLAIN).
const PLAIN_NAME_RE = NOT_PLAIN_RE;
/** A road with a point further than this outside the area's edges is left out by the store server (degrees). */
const FAR_DEG = 1;
const MAX_WIDTH = 1000;
const MAX_PTS = 100_000;
const WAY_KEYS = ['id', 'c', 'n', 'o', 'acc', 'hgv', 'w', 'pts'];
/** Optional road details (16 Dec 2026, build-roads.mjs ROAD_DETAILS): written only when OpenStreetMap has them. */
const DETAIL_RULES = {
  s: (v) => v === 'p' || v === 'u',
  br: (v) => v === 1,
  fd: (v) => v === 1,
  mw: (v) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 100,
  mh: (v) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 20,
  ms: (v) => Number.isInteger(v) && v >= 5 && v <= 150,
};
const DETAIL_WORDS = { s: '"p" or "u"', br: '1', fd: '1', mw: 'tonnes (over 0, at most 100)', mh: 'metres (over 0, at most 20)', ms: 'whole km/h (5 to 150)' };
const ACC = new Set(['no', 'private', 'destination']);
const HGV = new Set(['no', 'yes']);
const MAX_PROBLEMS = 20;

/** Checks the parsed file. Returns { problems: [...], stats }. */
export function checkRoads(roads, { area, bounds, fileName } = {}) {
  const problems = [];
  const bad = (m) => { if (problems.length < MAX_PROBLEMS) problems.push(m); else if (problems.length === MAX_PROBLEMS) problems.push('(more problems not shown)'); };
  if (roads === null || typeof roads !== 'object' || Array.isArray(roads)) return { problems: ['the file is not a JSON object'], stats: null };
  for (const k of Object.keys(roads)) if (!TOP_KEYS.includes(k) && !TOP_OPTIONAL.includes(k)) bad(`unknown key "${k}"`);
  const details = roads.details;
  if (details !== undefined && (!Array.isArray(details) || details.length !== ROAD_DETAILS.length || details.some((k, i) => k !== ROAD_DETAILS[i]))) {
    bad(`"details" must be ${JSON.stringify(ROAD_DETAILS)}`);
  }
  // Road details may only appear in a file that lists them (a reader trusts "details" to know what a missing key means).
  const detailKeys = details === undefined ? [] : ROAD_DETAILS;
  for (const k of TOP_KEYS) if (!(k in roads)) bad(`missing "${k}"`);
  if (roads.schema !== 1) bad(`"schema" must be 1 (got ${JSON.stringify(roads.schema)})`);
  if (typeof roads.area !== 'string' || !AREA_RE.test(roads.area)) bad(`"area" must use only a-z, 0-9 and - (got ${JSON.stringify(roads.area)})`);
  else {
    if (area !== undefined && roads.area !== area) bad(`"area" is "${roads.area}", expected "${area}"`);
    if (fileName !== undefined && fileName !== roadsFileName(roads.area)) bad(`file name must be "${roadsFileName(roads.area)}" (got "${fileName}")`);
  }
  const b = roads.bounds;
  if (!Array.isArray(b) || b.length !== 4 || !b.every((v) => typeof v === 'number' && Number.isFinite(v)) || !(b[0] < b[2] && b[1] < b[3]) ||
    !(b[0] >= -180 && b[2] <= 180 && b[1] >= -90 && b[3] <= 90)) {
    bad('"bounds" must be [west, south, east, north] numbers');
  } else if (bounds !== undefined && b.some((v, i) => Math.abs(v - bounds[i]) > 1e-9)) {
    bad(`"bounds" ${b.join(',')} differ from the area's ${bounds.join(',')}`);
  }
  if (typeof roads.osmTimestamp !== 'string' || roads.osmTimestamp.length > 40 || Number.isNaN(Date.parse(roads.osmTimestamp))) bad('"osmTimestamp" must be an ISO time');
  if (roads.attribution !== ROADS_ATTRIBUTION) bad(`"attribution" must be "${ROADS_ATTRIBUTION}"`);

  const nodes = roads.nodes;
  let nodeCount = 0;
  if (!Array.isArray(nodes) || nodes.length < 4 || nodes.length % 2 !== 0) {
    bad('"nodes" must be a list of at least two lat, lng pairs');
  } else {
    nodeCount = nodes.length / 2;
    for (let i = 0; i < nodes.length; i += 2) {
      const la = nodes[i], ln = nodes[i + 1];
      if (!Number.isInteger(la) || !Number.isInteger(ln) || Math.abs(la) > 90e6 || Math.abs(ln) > 180e6) {
        bad(`point ${i / 2} is not a valid lat, lng × 1e6 pair (${la}, ${ln})`);
      }
    }
  }

  const ways = roads.ways;
  const classes = {};
  let edges = 0;
  const parent = new Int32Array(nodeCount).map((_, i) => i);
  const root = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const used = new Uint8Array(nodeCount);
  const ids = new Set();
  if (!Array.isArray(ways) || ways.length === 0) {
    bad('"ways" must be a non-empty list');
  } else {
    ways.forEach((wy, i) => {
      const where = `road #${i + 1}${wy && typeof wy === 'object' && 'id' in wy ? ` (id ${wy.id})` : ''}`;
      if (wy === null || typeof wy !== 'object' || Array.isArray(wy)) { bad(`${where}: must be an object`); return; }
      for (const k of Object.keys(wy)) {
        if (detailKeys.includes(k)) { if (!DETAIL_RULES[k](wy[k])) bad(`${where}: "${k}" must be ${DETAIL_WORDS[k]} (got ${JSON.stringify(wy[k])})`); }
        else if (!WAY_KEYS.includes(k)) bad(`${where}: unknown key "${k}"`);
      }
      if (wy.br === 1 && wy.fd === 1) bad(`${where}: a road is on a bridge ("br") or crosses water without one ("fd"), not both`);
      for (const k of WAY_KEYS) if (!(k in wy)) bad(`${where}: missing "${k}"`);
      if (!Number.isSafeInteger(wy.id) || wy.id <= 0) bad(`${where}: "id" must be a positive whole number`);
      else if (ids.has(wy.id)) bad(`${where}: the road id ${wy.id} is in the file twice (the store server refuses that)`);
      else ids.add(wy.id);
      if (!KEPT_CLASSES.has(wy.c)) bad(`${where}: road kind "${wy.c}" is not allowed`);
      else classes[wy.c] = (classes[wy.c] ?? 0) + 1;
      if (wy.n !== null && (typeof wy.n !== 'string' || wy.n.trim() === '')) bad(`${where}: "n" must be a name or null`);
      else if (wy.n !== null && (wy.n.length > MAX_NAME || PLAIN_NAME_RE.test(wy.n))) bad(`${where}: the name must be plain text (no < > or control characters) of at most ${MAX_NAME} letters`);
      if (wy.o !== 1 && wy.o !== -1 && wy.o !== 0) bad(`${where}: "o" must be 1, -1 or 0`);
      if (wy.acc !== null && !ACC.has(wy.acc)) bad(`${where}: "acc" must be no, private, destination or null`);
      if (wy.hgv !== null && !HGV.has(wy.hgv)) bad(`${where}: "hgv" must be no, yes or null`);
      if (wy.w !== null && !(typeof wy.w === 'number' && Number.isFinite(wy.w) && wy.w > 0 && wy.w < MAX_WIDTH)) bad(`${where}: "w" must be metres (under ${MAX_WIDTH}) or null`);
      const pts = wy.pts;
      if (!Array.isArray(pts) || pts.length < 2 || pts.length > MAX_PTS) { bad(`${where}: "pts" must list 2 to ${MAX_PTS} points`); return; }
      for (let j = 0; j < pts.length; j++) {
        const p = pts[j];
        if (!Number.isInteger(p) || p < 0 || p >= nodeCount) { bad(`${where}: point number ${p} is out of range (0 to ${nodeCount - 1})`); return; }
        if (j > 0 && p === pts[j - 1]) { bad(`${where}: point ${p} repeats right after itself`); return; }
      }
      // 8 Dec 2026: the store server leaves out a road with a point more than 1° outside the area: refused here.
      if (Array.isArray(b) && b.length === 4 && Array.isArray(nodes) && pts.some((p) => {
        const la = nodes[2 * p] / 1e6, ln = nodes[2 * p + 1] / 1e6;
        return la < b[1] - FAR_DEG || la > b[3] + FAR_DEG || ln < b[0] - FAR_DEG || ln > b[2] + FAR_DEG;
      })) { bad(`${where}: a point lies more than ${FAR_DEG}° outside the area (the store server would leave this road out)`); return; }
      for (let j = 0; j < pts.length; j++) {
        used[pts[j]] = 1;
        if (j > 0) {
          edges += 1;
          const a = root(pts[j - 1]), c = root(pts[j]);
          if (a !== c) parent[a] = c;
        }
      }
    });
  }

  // How the roads join up: road pieces per connected group.
  let largest = 0, groups = 0, unused = 0;
  if (!problems.length && edges > 0) {
    const perGroup = new Map();
    for (const wy of ways) {
      for (let j = 1; j < wy.pts.length; j++) {
        const r = root(wy.pts[j]);
        perGroup.set(r, (perGroup.get(r) ?? 0) + 1);
      }
    }
    groups = perGroup.size;
    for (const v of perGroup.values()) largest = Math.max(largest, v);
    for (let i = 0; i < nodeCount; i++) if (!used[i]) unused += 1;
    if (largest < edges * 0.5) {
      bad(`the roads do not join up: the biggest connected group has ${largest} of ${edges} road pieces (needs at least half)`);
    }
  }
  const detailCounts = {};
  if (Array.isArray(ways)) for (const wy of ways) if (wy && typeof wy === 'object') for (const k of detailKeys) if (k in wy) detailCounts[k] = (detailCounts[k] ?? 0) + 1;
  return {
    problems,
    stats: { ways: Array.isArray(ways) ? ways.length : 0, nodes: nodeCount, edges, groups, largest, unused, classes, details: detailCounts },
  };
}

// Command line
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const path = args[0];
  if (!path || path.startsWith('--')) {
    console.error('usage: node scripts/check-roads.mjs <area>-roads.json [--area <id>] [--bounds w,s,e,n]');
    process.exit(1);
  }
  let bounds;
  const bs = opt('--bounds');
  if (bs !== undefined) {
    bounds = bs.split(',').map(Number);
    if (bounds.length !== 4 || !bounds.every(Number.isFinite)) {
      console.error(`--bounds must be w,s,e,n (got "${bs}")`);
      process.exit(1);
    }
  }
  let roads;
  try {
    roads = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    console.error(`${path}: cannot read it as JSON (${err.message})`);
    process.exit(1);
  }
  const { problems, stats } = checkRoads(roads, { area: opt('--area'), bounds, fileName: basename(path) });
  if (problems.length) {
    console.error(`${path} is NOT good:\n  - ${problems.join('\n  - ')}`);
    process.exit(1);
  }
  const bytes = statSync(path).size;
  const share = Math.round((stats.largest / stats.edges) * 1000) / 10;
  console.log(`${basename(path)}: OK`);
  console.log(`  area ${roads.area}, data time ${roads.osmTimestamp}`);
  console.log(`  ${stats.ways} roads, ${stats.nodes} points, ${stats.edges} road pieces`);
  console.log(`  ${stats.groups} connected group(s); the biggest has ${stats.largest} pieces (${share}%)`);
  console.log(`  kinds: ${Object.entries(stats.classes).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  if (roads.details) console.log(`  details: ${ROAD_DETAILS.map((k) => `${k} ${stats.details[k] ?? 0}`).join(', ')}`);
  if (stats.unused) console.log(`  ${stats.unused} point(s) not used by any road`);
  console.log(`  size ${bytes} bytes (${(bytes / 1048576).toFixed(1)} MB)`);
}
