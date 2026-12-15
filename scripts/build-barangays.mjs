// Writes the barangay borders of each area listed in barangays.json:
// "<area>-barangays.geojson" (owner, 16 Dec 2026: "Upgrade the map that's
// specific in area in Bago City with more details and features").
//
//   node scripts/build-barangays.mjs --admin4 phl_admin4.geojson [--admin3 phl_admin3.geojson] \
//        --list barangays.json --areas areas.json --out <dir> [--source-date YYYY-MM-DD] [--tolerance-m 2]
//   node scripts/build-barangays.mjs --check-list barangays.json areas.json     (only checks the list)
//
// Why not OpenStreetMap: on 15 Dec 2026 OpenStreetMap had 0 of Bago City's 24
// barangay borders (admin_level 10), so the borders come from the Philippine
// government's own boundaries (PSA and NAMRIA), as published by UN OCHA on the
// Humanitarian Data Exchange (HDX, dataset "cod-ab-phl"), under the licence
// CC BY-IGO 3.0 (use allowed, also by a business, with the credit below and a
// note that RJR simplified the shapes). See LICENSE-NOTES.md.
//
// The file (GeoJSON, longitude first, 5 decimals = about 1 m):
//   { "type": "FeatureCollection", "schema": 1, "area": "bago-city", "city": "Bago City",
//     "cityCode": "PH0604502", "source": ..., "sourceDate": "YYYY-MM-DD", "license": "CC BY-IGO 3.0",
//     "attribution": BARANGAY_ATTRIBUTION,
//     "features": [
//       { "type": "Feature", "properties": { "kind": "city", "name": "Bago City", "psgc": "0604502000" }, "geometry": MultiPolygon },
//       { "type": "Feature", "properties": { "kind": "barangay", "name": "Abuanan", "psgc": "0604502001",
//                                            "at": [lng, lat], "km2": 18.31 }, "geometry": Polygon | MultiPolygon }, ... ] }
//   "psgc" is the 10-digit code as the source gives it (region 06; since the
//   Negros Island Region of 2024 the PSA writes the same place with region 18,
//   e.g. 1804502001; the last 8 digits never change). "at" is a point inside
//   the barangay for its name label; "km2" its land area from the source.
//
// The source files are big (the whole country, ~200 MB), so they are read one
// line at a time and only Bago's lines are decoded. No npm packages needed.

import { createReadStream, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAreas } from './areas.mjs';
import { NOT_PLAIN_RE, cleanName } from './build-roads.mjs';

export const BARANGAYS_SCHEMA = 1;
export const BARANGAY_LICENSE = 'CC BY-IGO 3.0';
export const BARANGAY_SOURCE = 'Philippine Statistics Authority (PSA) and National Mapping and Resource Information Authority (NAMRIA), via UN OCHA, Humanitarian Data Exchange (cod-ab-phl)';
/** The credit to show wherever the borders are drawn (the licence asks for it, and for the note that they were changed). */
export const BARANGAY_ATTRIBUTION = 'Barangay borders: PSA and NAMRIA, via OCHA/HDX, CC BY-IGO 3.0 (simplified by RJR)';
/** The store PC never needs more than this for one area's borders. */
export const BARANGAY_FILE_MAX = 5 * 1024 * 1024;
const MAX_FEATURES = 300;
const MAX_POINTS = 200_000;
const CITY_RE = /^PH\d{7}$/;

export const barangaysFileName = (area) => `${area}-barangays.geojson`;

/** The PSA city code without its 2-digit region ("PH0604502" -> "04502"): stays the same when a region is renamed. */
const cityKey = (code) => code.slice(4);

/** Reads and checks barangays.json: [{ "area": "<an area of areas.json>", "city": "PH0604502" }]. */
export function loadBarangayList(path, areas) {
  let list;
  try { list = JSON.parse(readFileSync(path, 'utf8')); } catch (err) { throw new Error(`cannot read ${path}: ${err.message}`); }
  const problems = [];
  if (!Array.isArray(list)) throw new Error(`${path} must be a list`);
  const seen = new Set();
  list.forEach((x, i) => {
    const where = `${path} #${i + 1}`;
    if (!x || typeof x !== 'object' || Array.isArray(x)) { problems.push(`${where}: must be an object`); return; }
    for (const k of Object.keys(x)) if (k !== 'area' && k !== 'city') problems.push(`${where}: unknown key "${k}" (allowed: area, city)`);
    if (!areas.some((a) => a.area === x.area)) problems.push(`${where}: "area" must be an area of areas.json (got ${JSON.stringify(x.area)})`);
    else if (seen.has(x.area)) problems.push(`${where}: area "${x.area}" appears twice`);
    else seen.add(x.area);
    if (typeof x.city !== 'string' || !CITY_RE.test(x.city)) problems.push(`${where}: "city" must be the PSA code of a city or town like "PH0604502" (got ${JSON.stringify(x.city)})`);
  });
  if (problems.length) throw new Error('barangays.json is not valid:\n  - ' + problems.join('\n  - '));
  return list;
}

// ---------------------------------------------------------------- shapes
const R = 6371008.8;
const toRad = Math.PI / 180;

/** Douglas-Peucker on one closed ring, in metres around its own latitude. Keeps first = last. */
export function simplifyRing(ring, toleranceM) {
  if (ring.length <= 4 || !(toleranceM > 0)) return ring;
  const lat0 = ring[0][1] * toRad;
  const xy = ring.map(([lo, la]) => [lo * toRad * R * Math.cos(lat0), la * toRad * R]);
  const keep = new Uint8Array(ring.length);
  keep[0] = 1; keep[ring.length - 1] = 1;
  // Split the ring at its far point first, so a closed ring never collapses to a line.
  let far = 1, best = -1;
  for (let i = 1; i < ring.length - 1; i++) {
    const d = (xy[i][0] - xy[0][0]) ** 2 + (xy[i][1] - xy[0][1]) ** 2;
    if (d > best) { best = d; far = i; }
  }
  keep[far] = 1;
  const stack = [[0, far], [far, ring.length - 1]];
  const t2 = toleranceM * toleranceM;
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const [ax, ay] = xy[a], [bx, by] = xy[b];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let idx = -1, max = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = xy[i];
      let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      if (d > max) { max = d; idx = i; }
    }
    if (max > t2) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : ring;
}

const r5 = (v) => Math.round(v * 1e5) / 1e5;
/** 5 decimals, no point twice in a row, closed, at least 4 points; null when nothing is left. */
function tidyRing(ring) {
  const out = [];
  for (const [lo, la] of ring) {
    const p = [r5(lo), r5(la)];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  if (out.length && (out[0][0] !== out[out.length - 1][0] || out[0][1] !== out[out.length - 1][1])) out.push([...out[0]]);
  return out.length >= 4 ? out : null;
}

/** Polygons of a Polygon or MultiPolygon, simplified and tidied. Returns a GeoJSON geometry or null. */
export function simplifyGeometry(geometry, toleranceM) {
  if (!geometry || (geometry.type !== 'Polygon' && geometry.type !== 'MultiPolygon')) return null;
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const out = [];
  for (const poly of polys) {
    const rings = [];
    poly.forEach((ring, i) => {
      const t = tidyRing(simplifyRing(ring, toleranceM));
      if (t) rings.push(t); else if (i === 0) rings.push(null);
    });
    if (rings[0]) out.push(rings.filter(Boolean));
  }
  if (!out.length) return null;
  return out.length === 1 ? { type: 'Polygon', coordinates: out[0] } : { type: 'MultiPolygon', coordinates: out };
}

const ringArea = (r) => { let a = 0; for (let i = 1; i < r.length; i++) a += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1]; return Math.abs(a) / 2; };

/** Inside one polygon (outer ring, minus holes)? */
export function inPolygon(poly, x, y) {
  const inRing = (r) => {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  return inRing(poly[0]) && !poly.slice(1).some(inRing);
}

/** A point well inside the biggest part (for the name label): the middle of the widest crossing of 19 east-west lines. */
export function labelPoint(geometry) {
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const poly = polys.reduce((a, b) => (ringArea(b[0]) > ringArea(a[0]) ? b : a));
  let s = Infinity, n = -Infinity;
  for (const [, la] of poly[0]) { s = Math.min(s, la); n = Math.max(n, la); }
  let best = null, width = -1;
  for (let k = 1; k < 20; k++) {
    const y = s + ((n - s) * k) / 20;
    const xs = [];
    for (const r of poly) {
      for (let i = 1; i < r.length; i++) {
        const [x1, y1] = r[i - 1], [x2, y2] = r[i];
        if ((y1 > y) !== (y2 > y)) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > width) { width = xs[i + 1] - xs[i]; best = [(xs[i] + xs[i + 1]) / 2, y]; }
    }
  }
  const p = best ?? poly[0][0];
  return [r5(p[0]), r5(p[1])];
}

// ---------------------------------------------------------------- reading the source
/**
 * The features of a big GeoJSON file for which keep(properties) is true. Fast path: the
 * HDX files have one feature per line, and only lines that contain `hint` are decoded.
 * When no line looks like a feature, the whole file is read at once (smaller files only).
 */
export async function readFeatures(path, keep, hint = '') {
  const found = [];
  let featureLines = 0;
  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const raw of rl) {
    const line = raw.trim();
    if (!line.startsWith('{') || !/"type"\s*:\s*"Feature"/.test(line.slice(0, 40))) continue;
    featureLines += 1;
    if (hint && !line.includes(hint)) continue;
    const f = JSON.parse(line.replace(/,\s*$/, ''));
    if (f && f.properties && keep(f.properties)) found.push(f);
  }
  if (featureLines === 0) {
    if (statSync(path).size > 400 * 1024 * 1024) throw new Error(`${path}: not one feature per line, and too big to read at once`);
    const j = JSON.parse(readFileSync(path, 'utf8'));
    for (const f of j.features ?? []) if (f && f.properties && keep(f.properties)) found.push(f);
  }
  return found;
}

const psgcOf = (srcid) => (typeof srcid === 'string' && /^PH\d{10}$/.test(srcid) ? srcid.slice(2) : null);
const plain = (v, max) => typeof v === 'string' && v.trim().length >= 1 && v.length <= max && !NOT_PLAIN_RE.test(v);

/** Makes one area's file content from the source features. Returns { file, stats }. */
export function buildAreaBarangays({ area, city, barangays, cityFeature = null, sourceDate, toleranceM = 2 }) {
  const features = [];
  let pointsIn = 0, pointsOut = 0;
  const count = (g) => { let n = 0; for (const p of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) for (const r of p) n += r.length; return n; };
  let cityName = null;
  if (cityFeature) {
    const g = simplifyGeometry(cityFeature.geometry, toleranceM);
    cityName = cleanName(cityFeature.properties.adm3_name);
    if (g && cityName) {
      pointsIn += count(cityFeature.geometry); pointsOut += count(g);
      features.push({ type: 'Feature', properties: { kind: 'city', name: cityName, psgc: city.slice(2) + '000' }, geometry: g });
    }
  }
  const rows = [];
  for (const f of barangays) {
    const p = f.properties;
    const name = cleanName(p.adm4_name);
    const psgc = psgcOf(p.adm4_srcid);
    const g = simplifyGeometry(f.geometry, toleranceM);
    if (!name || !psgc || !g) continue;
    cityName ??= cleanName(p.adm3_name);
    pointsIn += count(f.geometry); pointsOut += count(g);
    const km2 = Number(p.area_sqkm);
    const props = { kind: 'barangay', name: name.slice(0, 100), psgc, at: labelPoint(g) };
    if (Number.isFinite(km2) && km2 > 0) props.km2 = Math.round(km2 * 100) / 100;
    rows.push({ type: 'Feature', properties: props, geometry: g });
  }
  rows.sort((a, b) => (a.properties.psgc < b.properties.psgc ? -1 : 1));
  features.push(...rows);
  const file = {
    type: 'FeatureCollection', schema: BARANGAYS_SCHEMA, area, city: cityName ?? area, cityCode: city,
    source: BARANGAY_SOURCE, sourceDate, license: BARANGAY_LICENSE, attribution: BARANGAY_ATTRIBUTION, features,
  };
  return { file, stats: { barangays: rows.length, city: features.length > rows.length, pointsIn, pointsOut } };
}

/** Checks a barangays file (parsed). Returns a list of problems (empty = good). Never weaker than what a reader may assume. */
export function checkBarangays(file, { area, bounds } = {}) {
  const problems = [];
  const bad = (m) => { if (problems.length < 20) problems.push(m); };
  if (!file || typeof file !== 'object' || Array.isArray(file)) return ['the file is not a JSON object'];
  if (file.type !== 'FeatureCollection') bad('"type" must be FeatureCollection');
  if (file.schema !== BARANGAYS_SCHEMA) bad(`"schema" must be ${BARANGAYS_SCHEMA}`);
  if (typeof file.area !== 'string' || !/^[a-z0-9-]{1,40}$/.test(file.area)) bad('"area" is not a valid area name');
  else if (area !== undefined && file.area !== area) bad(`"area" is "${file.area}", expected "${area}"`);
  if (!plain(file.city, 80)) bad('"city" must be plain text');
  if (typeof file.cityCode !== 'string' || !CITY_RE.test(file.cityCode)) bad('"cityCode" must look like PH0604502');
  if (file.attribution !== BARANGAY_ATTRIBUTION) bad(`"attribution" must be "${BARANGAY_ATTRIBUTION}"`);
  if (file.license !== BARANGAY_LICENSE) bad(`"license" must be "${BARANGAY_LICENSE}"`);
  if (typeof file.sourceDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(file.sourceDate)) bad('"sourceDate" must be YYYY-MM-DD');
  const f = file.features;
  if (!Array.isArray(f) || !f.length || f.length > MAX_FEATURES) { bad(`"features" must list 1 to ${MAX_FEATURES} places`); return problems; }
  const [w, s, e, n] = Array.isArray(bounds) ? [bounds[0] - 0.5, bounds[1] - 0.5, bounds[2] + 0.5, bounds[3] + 0.5] : [-180, -90, 180, 90];
  const codes = new Set();
  let points = 0, brgy = 0, cities = 0;
  f.forEach((x, i) => {
    const where = `place #${i + 1}`;
    if (!x || x.type !== 'Feature' || !x.properties || !x.geometry) { bad(`${where}: not a GeoJSON feature`); return; }
    const p = x.properties;
    if (p.kind === 'barangay') brgy += 1; else if (p.kind === 'city') cities += 1; else bad(`${where}: "kind" must be barangay or city`);
    if (!plain(p.name, 100)) bad(`${where}: the name must be plain text (no < > or control letters), at most 100 letters`);
    if (typeof p.psgc !== 'string' || !/^\d{10}$/.test(p.psgc)) bad(`${where}: "psgc" must be 10 digits`);
    else if (codes.has(p.psgc)) bad(`${where}: the code ${p.psgc} is there twice`);
    else codes.add(p.psgc);
    if (p.kind === 'barangay') {
      if (!Array.isArray(p.at) || p.at.length !== 2 || !p.at.every(Number.isFinite) || p.at[0] < w || p.at[0] > e || p.at[1] < s || p.at[1] > n) bad(`${where}: "at" must be a [lng, lat] point in the area`);
      if (p.km2 !== undefined && !(typeof p.km2 === 'number' && p.km2 > 0 && p.km2 < 10000)) bad(`${where}: "km2" must be a positive number`);
    }
    const g = x.geometry;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : null;
    if (!Array.isArray(polys) || !polys.length) { bad(`${where}: the shape must be a Polygon or MultiPolygon`); return; }
    for (const poly of polys) {
      if (!Array.isArray(poly) || !poly.length) { bad(`${where}: an empty polygon`); return; }
      for (const r of poly) {
        if (!Array.isArray(r) || r.length < 4) { bad(`${where}: a ring needs at least 4 points`); return; }
        for (const c of r) {
          if (!Array.isArray(c) || c.length !== 2 || !Number.isFinite(c[0]) || !Number.isFinite(c[1]) || c[0] < w || c[0] > e || c[1] < s || c[1] > n) {
            bad(`${where}: a point is not a [lng, lat] inside the area`); return;
          }
        }
        if (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1]) { bad(`${where}: a ring is not closed`); return; }
        points += r.length;
      }
    }
  });
  if (!brgy) bad('no barangay in the file');
  if (cities > 1) bad('more than one city outline');
  if (points > MAX_POINTS) bad(`${points} points; at most ${MAX_POINTS}`);
  return problems;
}

/** Builds every listed area's file. Returns what was written. */
export async function buildBarangays({ admin4, admin3, listPath, areasPath, outDir, sourceDate, toleranceM = 2, log = () => {} }) {
  const areas = loadAreas(areasPath);
  const list = loadBarangayList(listPath, areas);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sourceDate ?? '')) throw new Error(`--source-date must be YYYY-MM-DD (got "${sourceDate}")`);
  mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const { area, city } of list) {
    const a = areas.find((x) => x.area === area);
    const key = cityKey(city);
    const sameCity = (code) => typeof code === 'string' && code.length === 9 && code.slice(4) === key;
    const barangays = await readFeatures(admin4, (p) => sameCity(p.adm3_srcid), key);
    const cityFeature = admin3 ? (await readFeatures(admin3, (p) => sameCity(p.adm3_srcid), key))[0] ?? null : null;
    if (!barangays.length) throw new Error(`${area}: the source has no barangay of the city ${city} (has the PSA code changed?)`);
    const { file, stats } = buildAreaBarangays({ area, city, barangays, cityFeature, sourceDate, toleranceM });
    const problems = checkBarangays(file, { area, bounds: a.bounds });
    if (problems.length) throw new Error(`${barangaysFileName(area)} is NOT good:\n  - ${problems.join('\n  - ')}`);
    const path = join(outDir, barangaysFileName(area));
    const text = JSON.stringify(file);
    if (Buffer.byteLength(text) > BARANGAY_FILE_MAX) throw new Error(`${barangaysFileName(area)} would be over ${BARANGAY_FILE_MAX} bytes`);
    writeFileSync(path, text);
    const bytes = statSync(path).size;
    log(`${barangaysFileName(area)}: ${stats.barangays} barangays${stats.city ? ' + the city outline' : ''}, ` +
      `${stats.pointsOut} of ${stats.pointsIn} points kept, ${bytes} bytes`);
    written.push({ area, path, bytes, ...stats });
  }
  return written;
}

// Command line
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  // --check-list barangays.json areas.json: only checks the list (the job does this first, so a typo stops it early).
  if (args[0] === '--check-list') {
    try {
      const list = loadBarangayList(args[1] ?? 'barangays.json', loadAreas(args[2] ?? 'areas.json'));
      console.log(`OK ${list.length} area(s) with barangay borders: ${list.map((x) => `${x.area} (${x.city})`).join(', ') || 'none'}`);
      process.exit(0);
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
  }
  const admin4 = opt('--admin4'), out = opt('--out');
  if (!admin4 || !out) {
    console.error('usage: node scripts/build-barangays.mjs --admin4 <file> [--admin3 <file>] [--list barangays.json] [--areas areas.json] --out <dir> --source-date YYYY-MM-DD [--tolerance-m 2]');
    process.exit(2);
  }
  try {
    await buildBarangays({
      admin4, admin3: opt('--admin3'), listPath: opt('--list') ?? 'barangays.json', areasPath: opt('--areas') ?? 'areas.json', outDir: out,
      sourceDate: opt('--source-date'), toleranceM: opt('--tolerance-m') !== undefined ? Number(opt('--tolerance-m')) : 2,
      log: (m) => console.log(m),
    });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
