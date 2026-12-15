// Small self-test of the map tools, with fake inputs made here (no internet).
// Run: node scripts/test.mjs            (the monthly job runs it first, too)
//      node scripts/test.mjs --strict   (also: areas.json is still exactly the
//                                        owner's list of 7 Dec 2026; for the
//                                        developer only, never in the job, so
//                                        the owner can add places by editing
//                                        areas.json alone)

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, truncateSync, copyFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RANGES, STACKS } from './pack-fonts.mjs';
import { parseHeader, HEADER_BYTES } from './pmtiles-header.mjs';
import { wayInfo, buildAreaRoads, widen, roadsFileName, ROADS_ATTRIBUTION, ROAD_DETAILS, cleanName, borrowNames, surfaceOf, weightOf, heightOf, speedOf, wayDetails } from './build-roads.mjs';
import { checkRoads } from './check-roads.mjs';
import { simplifyRing, labelPoint, inPolygon, checkBarangays, loadBarangayList, buildAreaBarangays, barangaysFileName,
  BARANGAY_ATTRIBUTION, BARANGAY_LICENSE } from './build-barangays.mjs';
import { readOsmPbfFile, readOsmHeaderFile } from './osm-pbf.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
const tmp = mkdtempSync(join(tmpdir(), 'rjr-maps-test-'));
const strict = process.argv.includes('--strict');
let failures = 0;
let passed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed += 1;
  } else {
    failures += 1;
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
  }
}

function run(script, args) {
  const r = spawnSync(process.execPath, [join(here, script), ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

// A fake PMTiles v3 file: header + a few bytes for the directory, metadata and tiles.
function fakePmtiles(path, { bounds = [122.78, 10.40, 123.17, 10.66], tileType = 1, minZoom = 0, maxZoom = 14,
  magic = 'PMTiles', version = 3, addressed = 42 } = {}) {
  const body = Buffer.alloc(300, 7);
  const buf = Buffer.alloc(HEADER_BYTES);
  buf.write(magic, 0, 'latin1');
  buf.writeUInt8(version, 7);
  const u64 = (o, v) => buf.writeBigUInt64LE(BigInt(v), o);
  u64(8, 127); u64(16, 50); // root directory
  u64(24, 177); u64(32, 50); // metadata
  u64(40, 227); u64(48, 0); // leaf directories
  u64(56, 227); u64(64, 200); // tile data
  u64(72, addressed); u64(80, addressed); u64(88, addressed);
  buf.writeUInt8(1, 96); buf.writeUInt8(2, 97); buf.writeUInt8(2, 98);
  buf.writeUInt8(tileType, 99); buf.writeUInt8(minZoom, 100); buf.writeUInt8(maxZoom, 101);
  const e7 = (o, v) => buf.writeInt32LE(Math.round(v * 1e7), o);
  e7(102, bounds[0]); e7(106, bounds[1]); e7(110, bounds[2]); e7(114, bounds[3]);
  buf.writeUInt8(10, 118); e7(119, (bounds[0] + bounds[2]) / 2); e7(123, (bounds[1] + bounds[3]) / 2);
  writeFileSync(path, Buffer.concat([buf, body]));
}

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

// A tiny OpenStreetMap .osm.pbf writer (protobuf by hand), only for the test:
// a header block, then blocks of dense nodes and ways, each zlib-compressed.
const pb = {
  uv(n) { const out = []; do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; out.push(b); } while (n > 0); return Buffer.from(out); },
  zz: (n) => (n >= 0 ? 2 * n : -2 * n - 1),
  key: (f, w) => pb.uv(f * 8 + w),
  num: (f, n) => Buffer.concat([pb.key(f, 0), pb.uv(n)]),
  bytes: (f, b) => Buffer.concat([pb.key(f, 2), pb.uv(b.length), Buffer.from(b)]),
  packed: (f, arr) => pb.bytes(f, Buffer.concat(arr.map((n) => pb.uv(n)))),
  delta: (arr) => arr.map((v, i) => pb.zz(v - (i ? arr[i - 1] : 0))),
};
function pbfBlob(type, payload) {
  const blob = Buffer.concat([pb.num(2, payload.length), pb.bytes(3, deflateSync(payload))]);
  const head = Buffer.concat([pb.bytes(1, Buffer.from(type)), pb.num(3, blob.length)]);
  const len = Buffer.alloc(4); len.writeUInt32BE(head.length);
  return Buffer.concat([len, head, blob]);
}
/** nodes: [[id, lat, lon], ...]; ways: [[id, { tags }, [refs]], ...]; blocks: list of 'nodes:<from>-<to>' or 'ways'. */
function fakePbf(path, { nodes, ways, timestamp = null, blocks = ['nodes', 'ways'] }) {
  const header = Buffer.concat([pb.bytes(4, Buffer.from('OsmSchema-V0.6')), pb.bytes(4, Buffer.from('DenseNodes')),
    pb.bytes(16, Buffer.from('rjr-test')), ...(timestamp ? [pb.num(32, Math.floor(Date.parse(timestamp) / 1000))] : [])]);
  const parts = [pbfBlob('OSMHeader', header)];
  for (const b of blocks) {
    const strings = [''];
    const sid = (t) => { let i = strings.indexOf(t); if (i < 0) { i = strings.length; strings.push(t); } return i; };
    let group;
    if (b.startsWith('nodes')) {
      const [from, to] = (b.split(':')[1] ?? `0-${nodes.length}`).split('-').map(Number);
      const list = nodes.slice(from, to);
      const dense = Buffer.concat([pb.packed(1, pb.delta(list.map((x) => x[0]))),
        pb.packed(8, pb.delta(list.map((x) => Math.round(x[1] * 1e7)))), pb.packed(9, pb.delta(list.map((x) => Math.round(x[2] * 1e7))))]);
      group = pb.bytes(2, dense);
    } else {
      group = Buffer.concat(ways.map(([id, tags, refs]) => pb.bytes(3, Buffer.concat([pb.num(1, id),
        pb.packed(2, Object.keys(tags).map(sid)), pb.packed(3, Object.values(tags).map(sid)), pb.packed(8, pb.delta(refs))]))));
    }
    const table = Buffer.concat(strings.map((t) => pb.bytes(1, Buffer.from(t))));
    parts.push(pbfBlob('OSMData', Buffer.concat([pb.bytes(1, table), pb.bytes(2, group)])));
  }
  writeFileSync(path, Buffer.concat(parts));
}

// Hand-made roads around Bago City (bounds 122.78, 10.40, 123.17, 10.66).
const ROAD_NODES = [
  [1, 10.50, 122.90], [2, 10.50, 122.91], [3, 10.51, 122.91], [4, 10.52, 122.91], [5, 10.51, 122.92], [6, 10.51, 122.90],
  [7, 10.70, 123.30], [8, 10.71, 123.31], // far outside the area
  [9, 10.67, 123.00], // just outside the area, inside the 2 km margin
  [10, 10.75, 123.00], // outside, but on a road that enters the area
  [11, 10.50, 122.95], [12, 10.50, 122.96],
];
const ROAD_WAYS = [
  [100, { highway: 'residential', name: '  Rizal <  Street\u0007 ', surface: 'concrete', maxspeed: '40' }, [1, 2, 3, 4]], // < and a control character are taken out
  [101, { highway: 'primary', ref: 'N7', oneway: 'yes', width: '7.5 m', bridge: 'yes', maxheight: '4.5 m' }, [6, 3, 5]], // crosses Rizal Street at node 3
  [102, { highway: 'tertiary', oneway: '-1', access: 'yes', motor_vehicle: 'private', ford: 'yes', surface: 'ground' }, [5, 9, 10]],
  [103, { highway: 'trunk', name: 'Far Road' }, [7, 8]], // never inside: dropped
  [104, { highway: 'footway' }, [11, 12]], // not for vehicles: dropped
  [105, { highway: 'service', junction: 'roundabout', maxweight: '5 t' }, [2, 12]],
  [106, { highway: 'residential', access: 'no', motor_vehicle: 'yes', hgv: 'yes', maxweight: '3' }, [4, 5, 99, 6, 1]], // point 99 missing: one piece kept
  [107, { highway: 'construction' }, [1, 6]], // being built: dropped
  [108, { highway: 'residential', junction: 'roundabout', oneway: 'no', width: 'narrow' }, [6, 6, 1]],
];
const ROAD_TS = '2026-12-07T00:19:35.000Z';
const EXPECTED_ROADS = {
  schema: 1, area: 'bago-city', bounds: [122.78, 10.40, 123.17, 10.66], osmTimestamp: ROAD_TS, attribution: '© OpenStreetMap contributors, ODbL 1.0',
  details: ['s', 'br', 'fd', 'mw', 'mh', 'ms'],
  nodes: [10500000, 122900000, 10500000, 122910000, 10510000, 122910000, 10520000, 122910000, 10510000, 122900000,
    10510000, 122920000, 10670000, 123000000, 10750000, 123000000, 10500000, 122960000],
  ways: [
    { id: 100, c: 'residential', n: 'Rizal Street', o: 0, acc: null, hgv: null, w: null, s: 'p', ms: 40, pts: [0, 1, 2, 3] },
    { id: 101, c: 'primary', n: 'N7', o: 1, acc: null, hgv: null, w: 7.5, br: 1, mh: 4.5, pts: [4, 2, 5] },
    { id: 102, c: 'tertiary', n: null, o: -1, acc: 'private', hgv: null, w: null, s: 'u', fd: 1, pts: [5, 6, 7] },
    { id: 105, c: 'service', n: null, o: 1, acc: null, hgv: 'no', w: null, mw: 5, pts: [1, 8] },
    { id: 106, c: 'residential', n: null, o: 0, acc: null, hgv: 'yes', w: null, mw: 3, pts: [3, 5] },
    { id: 108, c: 'residential', n: null, o: 0, acc: null, hgv: null, w: null, pts: [4, 0] },
  ],
};
const CONTRACT_AREAS = [{ area: 'bago-city', title: 'Bago City', file: 'bago-city.pmtiles', bounds: [122.78, 10.40, 123.17, 10.66], main: true }];

try {
  // 1. The repository's own areas.json only has to pass the check: the owner
  //    may add places or widen the corners there. The other checks use a copy
  //    of the owner's list of 7 Dec 2026 (Bago City only).
  const realCheck = run('areas.mjs', [join(repo, 'areas.json')]);
  check('areas.json passes the check', realCheck.code === 0, realCheck.out);
  if (strict) {
    const real = JSON.parse(readFileSync(join(repo, 'areas.json'), 'utf8'));
    check('areas.json is still the owner\'s list of 7 Dec 2026 (--strict)', JSON.stringify(real) === JSON.stringify(CONTRACT_AREAS), JSON.stringify(real));
  }
  const contractAreas = join(tmp, 'areas-contract.json');
  writeFileSync(contractAreas, JSON.stringify(CONTRACT_AREAS));
  check('the owner\'s list passes the check', run('areas.mjs', [contractAreas]).code === 0);
  const list = run('areas.mjs', ['--list', contractAreas]);
  check('areas.mjs --list prints one line per area', list.code === 0 && list.out.trim() === 'bago-city bago-city.pmtiles 122.78,10.4,123.17,10.66', list.out);

  // 2. Bad areas.json files must fail.
  const base = CONTRACT_AREAS[0];
  const second = { area: 'pulupandan', title: 'Pulupandan', file: 'pulupandan.pmtiles', bounds: [122.75, 10.45, 122.85, 10.55], main: false };
  const good2 = join(tmp, 'areas-two.json');
  writeFileSync(good2, JSON.stringify([base, second]));
  check('two areas with one main pass', run('areas.mjs', [good2]).code === 0);
  const edge = join(tmp, 'areas-edge.json');
  writeFileSync(edge, JSON.stringify([{ ...base, area: 'a'.repeat(40), title: 'T'.repeat(60), file: `${'a'.repeat(56)}.pmtiles` },
    ...Array.from({ length: 19 }, (_, i) => ({ ...second, area: `town-${i}`, file: `town-${i}.pmtiles` }))]));
  check('20 areas with the longest names allowed pass', run('areas.mjs', [edge]).code === 0, run('areas.mjs', [edge]).out);
  const wider = join(tmp, 'areas-wider.json');
  writeFileSync(wider, JSON.stringify([{ ...base, bounds: [122.70, 10.35, 123.20, 10.70] }, { ...second, area: 'negros-occidental', title: 'Negros Occidental', file: 'negros-occidental.pmtiles', bounds: [122.3, 9.2, 123.6, 11.05] }]));
  check('wider corners and the whole province pass', run('areas.mjs', [wider]).code === 0);
  const bad = {
    'not a list': { area: 'x' },
    'empty list': [],
    'no main': [{ ...base, main: false }],
    'two mains': [base, { ...second, main: true }],
    'duplicate id': [base, { ...second, area: 'bago-city' }],
    'duplicate file': [base, { ...second, file: 'bago-city.pmtiles' }],
    'unsafe id': [{ ...base, area: 'Bago City' }],
    'id with slash': [{ ...base, area: '../etc' }],
    'unsafe file': [{ ...base, file: '../bago.pmtiles' }],
    'file not pmtiles': [{ ...base, file: 'bago-city.json' }],
    'reserved file name': [{ ...base, file: 'fonts.pmtiles' }, { ...second, file: 'fonts.json' }],
    'empty title': [{ ...base, title: ' ' }],
    'html in title': [{ ...base, title: '<b>Bago</b>' }],
    // The store server refuses these in manifest.json, so they stop here first.
    'ampersand in title': [{ ...base, title: 'Bago & Pulupandan' }],
    'quote in title': [{ ...base, title: 'Bago "City"' }],
    'backtick in title': [{ ...base, title: 'Bago `City`' }],
    'backslash in title': [{ ...base, title: 'Bago\\City' }],
    'title over 60 letters': [{ ...base, title: 'B'.repeat(61) }],
    'id over 40 letters': [{ ...base, area: 'a'.repeat(41) }],
    'file name over 64 letters': [{ ...base, file: `${'a'.repeat(57)}.pmtiles` }],
    'more than 20 areas': Array.from({ length: 21 }, (_, i) => ({ ...second, area: `town-${i}`, file: `town-${i}.pmtiles`, main: i === 0 })),
    'unknown key': [{ ...base, mian: true }],
    'missing bounds': [{ area: 'bago-city', title: 'Bago City', file: 'bago-city.pmtiles', main: true }],
    'bounds outside Negros (east)': [{ ...base, bounds: [123.5, 10.4, 124.0, 10.66] }],
    'bounds outside Negros (south)': [{ ...base, bounds: [122.78, 8.9, 123.17, 10.66] }],
    'bounds upside down': [{ ...base, bounds: [123.17, 10.40, 122.78, 10.66] }],
    'bounds not numbers': [{ ...base, bounds: ['122.78', 10.40, 123.17, 10.66] }],
    'main not boolean': [{ ...base, main: 'yes' }],
  };
  for (const [name, value] of Object.entries(bad)) {
    const p = join(tmp, 'bad-areas.json');
    writeFileSync(p, JSON.stringify(value));
    const r = run('areas.mjs', [p]);
    check(`bad areas.json fails: ${name}`, r.code === 1, r.out);
  }
  writeFileSync(join(tmp, 'broken.json'), '[ { "area": ');
  check('bad areas.json fails: not JSON', run('areas.mjs', [join(tmp, 'broken.json')]).code === 1);

  // 3. pack-fonts: primary root lacks Italic, the fallback has it.
  const primary = join(tmp, 'fonts-a');
  const fallback = join(tmp, 'fonts-b');
  const glyph = (root, stack, range) => {
    mkdirSync(join(root, stack), { recursive: true });
    writeFileSync(join(root, stack, `${range}.pbf`), Buffer.from(`${stack}|${range}|${root.endsWith('a') ? 'A' : 'B'}`));
  };
  for (const s of ['Noto Sans Regular', 'Noto Sans Medium']) {
    for (const r of ['0-255', '256-511', '8448-8703', '7680-7935', '65280-65535', '2048-2303', '19968-20223']) glyph(primary, s, r);
  }
  glyph(fallback, 'Noto Sans Italic', '0-255');
  glyph(fallback, 'Noto Sans Italic', '8192-8447');
  glyph(fallback, 'Noto Sans Regular', '0-255'); // must not be used: primary has it
  const fontsOut = join(tmp, 'out', 'fonts.json');
  mkdirSync(join(tmp, 'out'), { recursive: true });
  const pf = run('pack-fonts.mjs', ['--out', fontsOut, primary, fallback]);
  check('pack-fonts runs', pf.code === 0, pf.out);
  const fonts = JSON.parse(readFileSync(fontsOut, 'utf8'));
  check('fonts.json schema 1', fonts.schema === 1);
  check('fonts.json has the three stacks in order', JSON.stringify(Object.keys(fonts.stacks)) === JSON.stringify(STACKS));
  check('fonts.json keeps only listed ranges that exist',
    JSON.stringify(Object.keys(fonts.stacks['Noto Sans Regular'])) === JSON.stringify(['0-255', '256-511', '8448-8703']),
    JSON.stringify(Object.keys(fonts.stacks['Noto Sans Regular'])));
  check('fonts.json glyphs are base64 of the file',
    Buffer.from(fonts.stacks['Noto Sans Regular']['0-255'], 'base64').toString() === `Noto Sans Regular|0-255|A`);
  check('fonts.json takes a missing stack from the fallback',
    Buffer.from(fonts.stacks['Noto Sans Italic']['8192-8447'], 'base64').toString() === 'Noto Sans Italic|8192-8447|B');
  // 16 Dec 2026: only the letters Bago City and the RJR map style use (smaller pack for the phones).
  check('range list is the contract list', RANGES.join(' ') === '0-255 256-511 512-767 8192-8447 8448-8703', RANGES.join(' '));
  {
    const inPack = (ch) => { const c = ch.codePointAt(0); return RANGES.some((r) => { const [a, z] = r.split('-').map(Number); return c >= a && c <= z; }); };
    const needed = 'AZaz09 ñÑéáíóúü°×·–—‘’“”•›…₱←→↑↓ʼ';
    check('the letters Bago names and the map style use are in the pack', [...needed].every(inPack), [...needed].filter((c) => !inPack(c)).join(''));
  }
  const pfBad = run('pack-fonts.mjs', ['--out', join(tmp, 'fonts-bad.json'), primary]);
  check('pack-fonts fails when a stack has no 0-255.pbf', pfBad.code === 1 && /Noto Sans Italic/.test(pfBad.out), pfBad.out);

  // 4. check-pmtiles
  const tiles = join(tmp, 'out', 'bago-city.pmtiles');
  fakePmtiles(tiles);
  const h = parseHeader(readFileSync(tiles));
  check('header bounds read back from e7', Math.abs(h.bounds[0] - 122.78) < 1e-7 && Math.abs(h.bounds[3] - 10.66) < 1e-7, h.bounds.join(','));
  const bago = '122.78,10.4,123.17,10.66';
  check('check-pmtiles accepts a good file', run('check-pmtiles.mjs', [tiles, '--bounds', bago]).code === 0);
  const variants = {
    'bounds do not cover': [{ bounds: [122.9, 10.4, 123.17, 10.66] }, bago],
    'wrong magic': [{ magic: 'PMTilez' }, bago],
    'version 2': [{ version: 2 }, bago],
    'raster tiles': [{ tileType: 2 }, bago],
    'max zoom 12': [{ maxZoom: 12 }, bago],
    'no tiles': [{ addressed: 0 }, bago],
  };
  for (const [name, [opts, b]] of Object.entries(variants)) {
    const p = join(tmp, 'variant.pmtiles');
    fakePmtiles(p, opts);
    check(`check-pmtiles refuses: ${name}`, run('check-pmtiles.mjs', [p, '--bounds', b]).code === 1);
  }
  writeFileSync(join(tmp, 'short.pmtiles'), Buffer.from('PMTiles'));
  check('check-pmtiles refuses: too short', run('check-pmtiles.mjs', [join(tmp, 'short.pmtiles'), '--bounds', bago]).code === 1);
  check('check-pmtiles needs --bounds', run('check-pmtiles.mjs', [tiles]).code === 1);

  // 4b. Road network files (build-roads, check-roads, the .osm.pbf reader).
  const wi = (tags) => wayInfo(tags);
  check('wayInfo keeps vehicle roads', ['trunk', 'primary_link', 'residential', 'living_street', 'service', 'track', 'road', 'motorway']
    .every((c) => wi({ highway: c })?.c === c));
  check('wayInfo drops footways, paths, steps, cycleways, construction', ['footway', 'path', 'steps', 'cycleway', 'pedestrian',
    'bridleway', 'construction', 'proposed', undefined].every((c) => wi(c === undefined ? {} : { highway: c }) === null));
  check('oneway: yes/true/1 = 1', ['yes', 'true', '1', 'Yes'].every((v) => wi({ highway: 'road', oneway: v }).o === 1));
  check('oneway: -1/reverse = -1', ['-1', 'reverse'].every((v) => wi({ highway: 'road', oneway: v }).o === -1));
  check('oneway: roundabout and circular = 1, unless oneway=no', wi({ highway: 'road', junction: 'roundabout' }).o === 1 &&
    wi({ highway: 'road', junction: 'circular' }).o === 1 && wi({ highway: 'road', junction: 'circular', oneway: 'no' }).o === 0 &&
    wi({ highway: 'road', junction: 'roundabout', oneway: 'no' }).o === 0 && wi({ highway: 'road', oneway: 'alternating' }).o === 0);
  check('access: no/private/destination, the most exact tag wins', wi({ highway: 'road', access: 'private' }).acc === 'private' &&
    wi({ highway: 'road', vehicle: 'destination', access: 'no' }).acc === 'destination' &&
    wi({ highway: 'road', motor_vehicle: 'yes', access: 'no' }).acc === null && wi({ highway: 'road', access: 'permissive' }).acc === null &&
    wi({ highway: 'road', motor_vehicle: 'no' }).acc === 'no');
  check('hgv: tag, or maxweight under 10 t', wi({ highway: 'road', hgv: 'no' }).hgv === 'no' && wi({ highway: 'road', hgv: 'yes', maxweight: '2' }).hgv === 'yes' &&
    wi({ highway: 'road', maxweight: '9.5' }).hgv === 'no' && wi({ highway: 'road', maxweight: '10 t' }).hgv === null &&
    wi({ highway: 'road', maxweight: 'none' }).hgv === null && wi({ highway: 'road', hgv: 'destination' }).hgv === null);
  check('motorcar=no: no trucks, three-wheelers still go', wi({ highway: 'service', motorcar: 'no', motorcycle: 'yes' }).hgv === 'no' &&
    wi({ highway: 'service', motorcar: 'no' }).acc === null && wi({ highway: 'road', motorcar: 'yes' }).hgv === null &&
    wi({ highway: 'road', motorcar: 'no', hgv: 'yes' }).hgv === 'yes');
  check('width in metres', wi({ highway: 'road', width: '3' }).w === 3 && wi({ highway: 'road', width: '2,5 m' }).w === 2.5 &&
    wi({ highway: 'road', width: "10'" }).w === null && wi({ highway: 'road' }).w === null);
  check('name, else ref, else null', wi({ highway: 'road', name: 'A', ref: 'N7' }).n === 'A' && wi({ highway: 'road', ref: 'N7' }).n === 'N7' &&
    wi({ highway: 'road', name: '  ' }).n === null);
  // The store server refuses the whole file for a name with < > or control characters, or over 200 letters.
  const long = wi({ highway: 'road', name: 'Purok '.repeat(50) }).n;
  check('names made plain for the store server', wi({ highway: 'road', name: 'Bago -> Ma-ao Road' }).n === 'Bago - Ma-ao Road' &&
    wi({ highway: 'road', name: 'Purok 1 > Purok 2' }).n === 'Purok 1 Purok 2' && wi({ highway: 'road', name: 'A\u0000\u001fB\u007fC\tD' }).n === 'A B C D' &&
    wi({ highway: 'road', name: '<>', ref: 'N7' }).n === 'N7' && wi({ highway: 'road', name: '<\u0001>' }).n === null &&
    long.length <= 200 && long.length >= 195 && long === long.trim() &&
    wi({ highway: 'road', name: 'a'.repeat(199) + '\u{1F600}' }).n === 'a'.repeat(199), JSON.stringify(long));
  // 16 Dec 2026: the optional road details.
  check('surface: paved / unpaved / not known', surfaceOf({ surface: 'asphalt' }) === 'p' && surfaceOf({ surface: 'Concrete' }) === 'p' &&
    surfaceOf({ surface: 'asphalt;concrete' }) === 'p' && surfaceOf({ surface: 'concrete,_gravel' }) === 'u' && surfaceOf({ surface: 'ground' }) === 'u' &&
    surfaceOf({ surface: 'track' }) === null && surfaceOf({}) === null && surfaceOf({ tracktype: 'grade1' }) === 'p' &&
    surfaceOf({ tracktype: 'grade4' }) === 'u' && surfaceOf({ surface: 'dirt', tracktype: 'grade1' }) === 'u');
  check('maxweight in tonnes', weightOf('20') === 20 && weightOf('4 t') === 4 && weightOf('20 T') === 20 && weightOf('5000 kg') === 5 &&
    weightOf('3,5') === 3.5 && weightOf('2.04') === 2 && weightOf('none') === null && weightOf('150') === null && weightOf('0') === null && weightOf(undefined) === null);
  check('maxheight in metres', heightOf('4') === 4 && heightOf('5.14') === 5.14 && heightOf('2.7 m') === 2.7 && heightOf('none') === null &&
    heightOf("12'6\"") === null && heightOf('25') === null);
  check('maxspeed in km/h', speedOf('40') === 40 && speedOf('60 km/h') === 60 && speedOf('25 mph') === 40 && speedOf('PH:urban') === null &&
    speedOf('none') === null && speedOf('2') === null && speedOf('300') === null);
  check('bridge, ford, low-water crossing', wayDetails({ bridge: 'yes' }).br === 1 && wayDetails({ bridge: 'cantilever' }).br === 1 &&
    wayDetails({ bridge: 'no' }).br === undefined && wayDetails({ ford: 'yes' }).fd === 1 && wayDetails({ ford: 'intermittent' }).fd === 1 &&
    wayDetails({ bridge: 'low_water_crossing' }).fd === 1 && wayDetails({ bridge: 'low_water_crossing' }).br === undefined &&
    JSON.stringify(wayDetails({ highway: 'road' })) === '{}');
  check('road details are the shared list', JSON.stringify(ROAD_DETAILS) === '["s","br","fd","mw","mh","ms"]');
  check('widen adds 0.02 degrees', JSON.stringify(widen([1, 2, 3, 4]).map((v) => Math.round(v * 100) / 100)) === JSON.stringify([0.98, 1.98, 3.02, 4.02]));
  check('roads file name', roadsFileName('bago-city') === 'bago-city-roads.json');

  const coords = new Map(ROAD_NODES.map(([id, la, lo]) => [id, [Math.round(la * 1e6), Math.round(lo * 1e6)]]));
  const direct = buildAreaRoads({ area: 'bago-city', bounds: [122.78, 10.40, 123.17, 10.66], osmTimestamp: ROAD_TS,
    ways: ROAD_WAYS.map(([id, tags, refs]) => ({ id, refs, info: wayInfo(tags) })).filter((w) => w.info),
    coordOf: (id) => coords.get(id) ?? null });
  check('buildAreaRoads makes the shared format (crossings share one point)', JSON.stringify(direct.roads) === JSON.stringify(EXPECTED_ROADS),
    JSON.stringify(direct.roads));
  check('buildAreaRoads counts the missing point and the split road', direct.stats.pointsMissing === 1 && direct.stats.waysSplit === 1 &&
    direct.stats.waysKept === 6 && direct.stats.ways === 6 && direct.stats.nodes === 9, JSON.stringify(direct.stats));
  check('every road id is in the file once', new Set(direct.roads.ways.map((w) => w.id)).size === direct.roads.ways.length);
  check('the roads file carries the OpenStreetMap credit', direct.roads.attribution === ROADS_ATTRIBUTION);
  const longest = buildAreaRoads({ area: 'bago-city', bounds: [122.78, 10.40, 123.17, 10.66], osmTimestamp: ROAD_TS,
    ways: [{ id: 5, refs: [1, 2, 99, 6, 5, 4], info: wayInfo({ highway: 'road' }) }], coordOf: (id) => coords.get(id) ?? null });
  check('a split road keeps its longest piece', longest.roads.ways.length === 1 && longest.roads.ways[0].pts.length === 3 &&
    JSON.stringify(longest.roads.nodes) === JSON.stringify([...coords.get(6), ...coords.get(5), ...coords.get(4)]), JSON.stringify(longest.roads));

  // The same roads through a real (tiny) .osm.pbf file and the command line.
  // The ways block sits between two node blocks: the two passes do not care about order.
  const pbf = join(tmp, 'tiny.osm.pbf');
  fakePbf(pbf, { nodes: ROAD_NODES, ways: ROAD_WAYS, timestamp: ROAD_TS, blocks: ['nodes:0-4', 'ways', 'nodes:4-12'] });
  let seen = { n: 0, w: 0 };
  readOsmPbfFile(pbf, { node: () => { seen.n += 1; }, way: () => { seen.w += 1; } });
  check('osm-pbf reads every node and way', seen.n === 12 && seen.w === 9, JSON.stringify(seen));
  check('osm-pbf reads the header data time', readOsmHeaderFile(pbf).replicationTimestamp === ROAD_TS);
  mkdirSync(join(tmp, 'out'), { recursive: true });
  const br = run('build-roads.mjs', [pbf, contractAreas, join(tmp, 'out')]);
  const roadsPath = join(tmp, 'out', 'bago-city-roads.json');
  check('build-roads runs', br.code === 0, br.out);
  check('build-roads writes the expected file', br.code === 0 && readFileSync(roadsPath, 'utf8') === JSON.stringify(EXPECTED_ROADS), br.out);
  const brTs = run('build-roads.mjs', [pbf, contractAreas, join(tmp, 'roads-ts'), '--osm-timestamp', '2026-12-06T20:21:02Z']);
  check('build-roads --osm-timestamp wins over the header', brTs.code === 0 &&
    JSON.parse(readFileSync(join(tmp, 'roads-ts', 'bago-city-roads.json'), 'utf8')).osmTimestamp === '2026-12-06T20:21:02.000Z', brTs.out);
  const pbfNoTs = join(tmp, 'no-time.osm.pbf');
  fakePbf(pbfNoTs, { nodes: ROAD_NODES, ways: ROAD_WAYS });
  const brNoTs = run('build-roads.mjs', [pbfNoTs, contractAreas, join(tmp, 'roads-no-ts')]);
  check('build-roads stops without a data time', brNoTs.code === 1 && /osm-timestamp/.test(brNoTs.out), brNoTs.out);
  check('build-roads needs three paths', run('build-roads.mjs', [pbf, contractAreas]).code === 2);
  check('build-roads stops on a bad areas.json', run('build-roads.mjs', [pbf, join(tmp, 'broken.json'), join(tmp, 'x')]).code === 1);
  const twoRoadAreas = join(tmp, 'areas-two-roads.json');
  writeFileSync(twoRoadAreas, JSON.stringify([base, { ...second, bounds: [122.85, 10.45, 122.885, 10.485] }]));
  const br2 = run('build-roads.mjs', [pbf, twoRoadAreas, join(tmp, 'roads-two')]);
  const pulu = br2.code === 0 ? JSON.parse(readFileSync(join(tmp, 'roads-two', 'pulupandan-roads.json'), 'utf8')) : null;
  check('build-roads writes one file per area, each with its own roads', br2.code === 0 && pulu.area === 'pulupandan' &&
    pulu.ways.map((w) => w.id).join(' ') === '100 106 108' && JSON.stringify(pulu.ways[1].pts) === '[4,0]', br2.out + JSON.stringify(pulu?.ways.map((w) => w.id)));

  const cr = run('check-roads.mjs', [roadsPath, '--area', 'bago-city', '--bounds', bago]);
  check('check-roads accepts a good file', cr.code === 0 && /6 roads, 9 points, 10 road pieces/.test(cr.out) && /bytes/.test(cr.out), cr.out);
  const good = EXPECTED_ROADS;
  const ways0 = good.ways[0];
  const badRoads = {
    'schema 2': { ...good, schema: 2 },
    'no points': { ...good, nodes: [] },
    'odd number list': { ...good, nodes: good.nodes.slice(1) },
    'point not a whole number': { ...good, nodes: [10.5, ...good.nodes.slice(1)] },
    'point number out of range': { ...good, ways: [...good.ways, { ...ways0, pts: [0, 9] }] },
    'negative point number': { ...good, ways: [{ ...ways0, pts: [-1, 0] }, ...good.ways.slice(1)] },
    'one point only': { ...good, ways: [{ ...ways0, pts: [0] }, ...good.ways.slice(1)] },
    'point repeated': { ...good, ways: [{ ...ways0, pts: [0, 0, 1] }, ...good.ways.slice(1)] },
    'footway kind': { ...good, ways: [{ ...ways0, c: 'footway' }, ...good.ways.slice(1)] },
    'missing hgv': { ...good, ways: [Object.fromEntries(Object.entries(ways0).filter(([k]) => k !== 'hgv')), ...good.ways.slice(1)] },
    'unknown key': { ...good, extra: 1 },
    'oneway 2': { ...good, ways: [{ ...ways0, o: 2 }, ...good.ways.slice(1)] },
    'acc yes': { ...good, ways: [{ ...ways0, acc: 'yes' }, ...good.ways.slice(1)] },
    'no ways': { ...good, ways: [] },
    // The store server's own rules (server/src/maps/roads-file.ts parseRoads).
    'road id twice': { ...good, ways: [...good.ways, { ...good.ways[1], pts: [5, 7] }] },
    'name with >': { ...good, ways: [{ ...ways0, n: 'Purok 1 > Purok 2' }, ...good.ways.slice(1)] },
    'name with <': { ...good, ways: [{ ...ways0, n: 'Bago <- Ma-ao' }, ...good.ways.slice(1)] },
    'name with a control character': { ...good, ways: [{ ...ways0, n: 'Rizal\u0007Street' }, ...good.ways.slice(1)] },
    'name over 200 letters': { ...good, ways: [{ ...ways0, n: 'R'.repeat(201) }, ...good.ways.slice(1)] },
    'width 1000 m': { ...good, ways: [{ ...ways0, w: 1000 }, ...good.ways.slice(1)] },
    'more than 100,000 points on a road': { ...good, ways: [{ ...ways0, pts: Array.from({ length: 100_001 }, (_, i) => i % 2) }, ...good.ways.slice(1)] },
    'only one point in the file': { ...good, nodes: good.nodes.slice(0, 2), ways: [{ ...ways0, pts: [0, 0] }] },
    'no credit': Object.fromEntries(Object.entries(good).filter(([k]) => k !== 'attribution')),
    'bounds past 180': { ...good, bounds: [122.78, 10.40, 181, 10.66] },
    'bad time': { ...good, osmTimestamp: 'last month' },
    // 16 Dec 2026: the optional road details.
    'details list changed': { ...good, details: ['s', 'br'] },
    'details not a list': { ...good, details: 's' },
    'surface x': { ...good, ways: [{ ...ways0, s: 'x' }, ...good.ways.slice(1)] },
    'bridge 2': { ...good, ways: [{ ...ways0, br: 2 }, ...good.ways.slice(1)] },
    'bridge true': { ...good, ways: [{ ...ways0, br: true }, ...good.ways.slice(1)] },
    'bridge and ford': { ...good, ways: [{ ...ways0, br: 1, fd: 1 }, ...good.ways.slice(1)] },
    'weight 0': { ...good, ways: [{ ...ways0, mw: 0 }, ...good.ways.slice(1)] },
    'weight as text': { ...good, ways: [{ ...ways0, mw: '20' }, ...good.ways.slice(1)] },
    'height 30 m': { ...good, ways: [{ ...ways0, mh: 30 }, ...good.ways.slice(1)] },
    'speed 40.5': { ...good, ways: [{ ...ways0, ms: 40.5 }, ...good.ways.slice(1)] },
    'speed 300': { ...good, ways: [{ ...ways0, ms: 300 }, ...good.ways.slice(1)] },
    'details on a road without the list': Object.fromEntries(Object.entries(good).filter(([k]) => k !== 'details')),
    'roads do not join up': { ...good, nodes: [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6],
      ways: [{ ...ways0, pts: [0, 1] }, { ...ways0, id: 2, pts: [2, 3] }, { ...ways0, id: 3, pts: [4, 5] }] },
  };
  for (const [name, value] of Object.entries(badRoads)) {
    const p = join(tmp, 'bad', 'bago-city-roads.json');
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(value));
    const r = run('check-roads.mjs', [p, '--area', 'bago-city']);
    check(`check-roads refuses: ${name}`, r.code === 1, r.out);
  }
  check('check-roads refuses: another area', run('check-roads.mjs', [roadsPath, '--area', 'pulupandan']).code === 1);
  check('check-roads refuses: other bounds', run('check-roads.mjs', [roadsPath, '--bounds', '122.9,10.4,123.17,10.66']).code === 1);
  copyFileSync(roadsPath, join(tmp, 'roads.json'));
  check('check-roads refuses: file name not <area>-roads.json', run('check-roads.mjs', [join(tmp, 'roads.json')]).code === 1);
  writeFileSync(join(tmp, 'bad', 'bago-city-roads.json'), '{ "schema": ');
  check('check-roads refuses: not JSON', run('check-roads.mjs', [join(tmp, 'bad', 'bago-city-roads.json')]).code === 1);
  const nearBago = [10530000, 122830000, 10531000, 122831000, 10532000, 122832000, 10533000, 122833000];
  check('check-roads in code: half joined is enough', checkRoads({ ...good, nodes: nearBago,
    ways: [{ ...ways0, pts: [0, 1] }, { ...ways0, id: 2, pts: [2, 3] }] }).problems.length === 0);
  // 8 Dec 2026: the store server's own rules: a point far outside the area, and invisible letters in a name.
  check('check-roads in code: a road far outside the area is refused', checkRoads({ ...good, nodes: [...nearBago.slice(0, 6), 12530000, 122830000],
    ways: [{ ...ways0, pts: [0, 1, 2] }, { ...ways0, id: 2, pts: [2, 3] }] }).problems.some((m) => /outside the area/.test(m)));
  check('check-roads in code: a zero-width letter in a name is refused', checkRoads({ ...good, nodes: nearBago,
    ways: [{ ...ways0, n: 'Rizal\u200b Street', pts: [0, 1, 2, 3] }] }).problems.some((m) => /plain text/.test(m)));
  {
    // A file made before 16 Dec 2026 (no "details", no detail keys) is still good.
    const old = { ...Object.fromEntries(Object.entries(good).filter(([k]) => k !== 'details')),
      ways: good.ways.map((w) => Object.fromEntries(Object.entries(w).filter(([k]) => !ROAD_DETAILS.includes(k)))) };
    const r = checkRoads(old, { area: 'bago-city' });
    check('check-roads still takes a road file without details (older layout)', r.problems.length === 0, r.problems.join('; '));
    const g = checkRoads(good, { area: 'bago-city' });
    check('check-roads counts the details', g.problems.length === 0 && g.stats.details.s === 2 && g.stats.details.br === 1 && g.stats.details.fd === 1 &&
      g.stats.details.mw === 2 && g.stats.details.mh === 1 && g.stats.details.ms === 1, JSON.stringify(g));
  }
  check('cleanName takes out the letters the store server refuses', cleanName('Rizal\u200b\u202eStreet\u0085\ufeff') === 'Rizal Street');
  {
    const ws = [
      { id: 1, c: 'trunk', n: 'Araneta Street', o: 0, pts: [0, 1] },
      { id: 2, c: 'trunk', n: null, o: 1, pts: [1, 2] },
      { id: 3, c: 'trunk', n: null, o: 1, pts: [2, 3] },
      { id: 4, c: 'residential', n: null, o: 0, pts: [3, 4] },
      { id: 5, c: 'trunk', n: null, o: 0, pts: [7, 8] },
    ];
    const got = borrowNames(ws);
    check('borrowNames: an unnamed highway piece takes the name of the highway it joins (also along a chain)',
      got === 2 && ws[1].n === 'Araneta Street' && ws[2].n === 'Araneta Street' && ws[3].n === null && ws[4].n === null, JSON.stringify(ws));
    const two = [{ id: 1, c: 'primary', n: 'A Street', o: 0, pts: [0, 1] }, { id: 2, c: 'primary', n: null, o: 0, pts: [1, 2] }, { id: 3, c: 'primary', n: 'B Street', o: 0, pts: [2, 3] }];
    check('borrowNames: two different names around it: no name is guessed', borrowNames(two) === 0 && two[1].n === null);
  }

  // 5. make-manifest with the owner's list (Bago City only)
  const mm = run('make-manifest.mjs', ['--areas', contractAreas, '--dir', join(tmp, 'out'), '--version', '2026-12-07',
    '--osm-timestamp', '2026-12-06T20:21:02Z', '--generated-at', '2026-12-07T04:40:00.000Z']);
  check('make-manifest runs', mm.code === 0, mm.out);
  const m = JSON.parse(readFileSync(join(tmp, 'out', 'manifest.json'), 'utf8'));
  check('manifest top fields', m.schema === 1 && m.version === '2026-12-07' && m.osmTimestamp === '2026-12-06T20:21:02.000Z' &&
    m.generatedAt === '2026-12-07T04:40:00.000Z' && m.attribution === '© OpenStreetMap contributors', JSON.stringify(m));
  check('manifest keys in contract order', JSON.stringify(Object.keys(m)) ===
    JSON.stringify(['schema', 'version', 'osmTimestamp', 'generatedAt', 'attribution', 'files', 'roads']));
  check('manifest has two files', m.files.length === 2);
  const [pm, fj] = m.files;
  check('manifest pmtiles entry', JSON.stringify({ ...pm, bytes: 0, sha256: '' }) === JSON.stringify({
    name: 'bago-city.pmtiles', kind: 'pmtiles', area: 'bago-city', title: 'Bago City', main: true,
    bounds: [122.78, 10.4, 123.17, 10.66], minzoom: 0, maxzoom: 14, bytes: 0, sha256: '' }), JSON.stringify(pm));
  check('manifest pmtiles bytes and sha256', pm.bytes === readFileSync(tiles).length && pm.sha256 === sha(tiles));
  check('manifest fonts entry', JSON.stringify(Object.keys(fj)) === JSON.stringify(['name', 'kind', 'bytes', 'sha256']) &&
    fj.name === 'fonts.json' && fj.kind === 'fonts' && fj.bytes === readFileSync(fontsOut).length && fj.sha256 === sha(fontsOut));
  check('manifest file names are safe', [...m.files, ...m.roads].every((f) => /^[a-z0-9-]+\.(pmtiles|json)$/.test(f.name)));
  check('manifest roads entry (with the road details it carries, 16 Dec 2026)', m.roads.length === 1 && JSON.stringify(m.roads[0]) === JSON.stringify({ name: 'bago-city-roads.json',
    area: 'bago-city', format: 1, details: ['s', 'br', 'fd', 'mw', 'mh', 'ms'], bytes: readFileSync(roadsPath).length, sha256: sha(roadsPath) }), JSON.stringify(m.roads));
  check('manifest without --barangays has no "barangays" list', !('barangays' in m));
  check('manifest roads areas are map areas', m.roads.every((r) => m.files.some((f) => f.kind === 'pmtiles' && f.area === r.area)));
  const mmNo = run('make-manifest.mjs', ['--areas', contractAreas, '--dir', join(tmp, 'out'), '--version', '2026-12-07',
    '--osm-timestamp', '2026-12-06T20:21:02Z', '--out', join(tmp, 'manifest-no-roads.json'), '--no-roads']);
  const mNo = JSON.parse(readFileSync(join(tmp, 'manifest-no-roads.json'), 'utf8'));
  check('make-manifest --no-roads leaves "roads" out and "files" as before', mmNo.code === 0 && !('roads' in mNo) &&
    JSON.stringify(mNo.files) === JSON.stringify(m.files), mmNo.out);

  // Two areas: the main one comes first even if listed second.
  const twoDir = join(tmp, 'two');
  mkdirSync(twoDir);
  fakePmtiles(join(twoDir, 'bago-city.pmtiles'));
  fakePmtiles(join(twoDir, 'pulupandan.pmtiles'), { bounds: second.bounds });
  writeFileSync(join(twoDir, 'fonts.json'), readFileSync(fontsOut));
  const twoAreas = join(tmp, 'areas-main-second.json');
  writeFileSync(twoAreas, JSON.stringify([second, base]));
  const mmMissing = run('make-manifest.mjs', ['--areas', twoAreas, '--dir', twoDir, '--version', '2026-12-07', '--osm-timestamp', '2026-12-06T20:21:02Z']);
  check('make-manifest fails when a roads file is missing', mmMissing.code === 1 && /bago-city-roads\.json is missing/.test(mmMissing.out), mmMissing.out);
  copyFileSync(roadsPath, join(twoDir, 'bago-city-roads.json'));
  copyFileSync(join(tmp, 'roads-two', 'pulupandan-roads.json'), join(twoDir, 'pulupandan-roads.json'));
  const mm2 = run('make-manifest.mjs', ['--areas', twoAreas, '--dir', twoDir, '--version', '2026-12-07', '--osm-timestamp', '2026-12-06T20:21:02Z']);
  const m2 = JSON.parse(readFileSync(join(twoDir, 'manifest.json'), 'utf8'));
  check('two areas: main first, fonts last', mm2.code === 0 &&
    m2.files.map((f) => f.name).join(' ') === 'bago-city.pmtiles pulupandan.pmtiles fonts.json', mm2.out);
  check('two areas: roads in the same order', m2.roads.map((r) => `${r.name}/${r.area}`).join(' ') ===
    'bago-city-roads.json/bago-city pulupandan-roads.json/pulupandan', JSON.stringify(m2.roads));

  // Missing file or bad inputs must fail.
  rmSync(join(twoDir, 'pulupandan.pmtiles'));
  check('make-manifest fails when an area file is missing',
    run('make-manifest.mjs', ['--areas', twoAreas, '--dir', twoDir, '--version', '2026-12-07', '--osm-timestamp', '2026-12-06T20:21:02Z']).code === 1);
  check('make-manifest fails on a bad version',
    run('make-manifest.mjs', ['--areas', contractAreas, '--dir', join(tmp, 'out'), '--version', '7 Dec', '--osm-timestamp', '2026-12-06T20:21:02Z']).code === 1);
  check('make-manifest fails on a bad areas.json',
    run('make-manifest.mjs', ['--areas', join(tmp, 'bad-areas.json'), '--dir', join(tmp, 'out'), '--version', '2026-12-07', '--osm-timestamp', '2026-12-06T20:21:02Z']).code === 1);

  // A file the store server would refuse (over 300 MB) stops the job here.
  const bigDir = join(tmp, 'big');
  mkdirSync(bigDir);
  fakePmtiles(join(bigDir, 'bago-city.pmtiles'));
  truncateSync(join(bigDir, 'bago-city.pmtiles'), 300 * 1024 * 1024 + 1); // sparse: no real disk used
  writeFileSync(join(bigDir, 'fonts.json'), readFileSync(fontsOut));
  const big = run('make-manifest.mjs', ['--areas', contractAreas, '--dir', bigDir, '--version', '2026-12-07', '--osm-timestamp', '2026-12-06T20:21:02Z', '--no-roads']);
  check('make-manifest fails on a map file over 300 MB', big.code === 1 && /300 MB/.test(big.out), big.out);
  writeFileSync(join(bigDir, 'bago-city.pmtiles'), readFileSync(tiles));
  writeFileSync(join(bigDir, 'bago-city-roads.json'), '');
  truncateSync(join(bigDir, 'bago-city-roads.json'), 300 * 1024 * 1024 + 1);
  const bigRoads = run('make-manifest.mjs', ['--areas', contractAreas, '--dir', bigDir, '--version', '2026-12-07', '--osm-timestamp', '2026-12-06T20:21:02Z']);
  check('make-manifest fails on a roads file over 300 MB', bigRoads.code === 1 && /300 MB/.test(bigRoads.out), bigRoads.out);
  rmSync(bigDir, { recursive: true, force: true });

  // 5b. Barangay borders (16 Dec 2026): build-barangays and the optional "barangays" list of the manifest.
  {
    const sq = [[0, 0], [0.5, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
    const simple = simplifyRing(sq, 100);
    check('simplifyRing drops a point on a straight line and keeps the ring closed', simple.length === 5 &&
      JSON.stringify(simple[0]) === JSON.stringify(simple[simple.length - 1]), JSON.stringify(simple));
    check('simplifyRing never makes a ring of less than 4 points', simplifyRing([[0, 0], [0.00001, 0], [0.00001, 0.00001], [0, 0]], 1e6).length === 4);
    // A U shape: the middle of its outline lies outside, the label point must not.
    const u = { type: 'Polygon', coordinates: [[[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3], [0, 0]]] };
    const lp = labelPoint(u);
    check('labelPoint is inside a U-shaped barangay', inPolygon(u.coordinates, lp[0], lp[1]), JSON.stringify(lp));
    check('inPolygon leaves out a hole', !inPolygon([[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]], [[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]]], 2, 2) &&
      inPolygon([[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]], [[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]]], 0.5, 0.5));

    // Fake source files like HDX's (one feature per line), Bago City around 122.95, 10.5.
    const box = (x, y, d = 0.01) => ({ type: 'MultiPolygon', coordinates: [[[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]]] });
    const feat = (props, geometry) => JSON.stringify({ type: 'Feature', properties: props, geometry });
    const b4 = (src, name, x, km2 = 1.5) => feat({ adm4_srcid: src, adm4_name: name, adm3_srcid: src.slice(0, 9), adm3_name: 'Bago City', area_sqkm: km2 }, box(x, 10.5));
    const admin4 = join(tmp, 'brgy', 'phl_admin4.geojson');
    const admin3 = join(tmp, 'brgy', 'phl_admin3.geojson');
    mkdirSync(dirname(admin4), { recursive: true });
    writeFileSync(admin4, ['{', '"type": "FeatureCollection",', '"features": [',
      b4('PH0604502002', 'Alianza', 122.96) + ',',
      b4('PH0604502001', '  Abuanan <x> ', 122.95) + ',',
      feat({ adm4_srcid: 'PH0604503001', adm4_name: 'Other Town', adm3_srcid: 'PH0604503', adm3_name: 'Other' }, box(122.99, 10.5)) + ',',
      b4('PH1804502003', 'Atipuluan', 122.97) + ',', // the same city written with the new region code 18
      b4('PH0604502004', 'Bad shape', 122.98).replace('"MultiPolygon"', '"Point"'),
      ']', '}'].join('\n'));
    writeFileSync(admin3, ['{', '"type": "FeatureCollection",', '"features": [',
      feat({ adm3_srcid: 'PH0604502', adm3_name: 'Bago City' }, box(122.95, 10.5, 0.03)), ']', '}'].join('\n'));
    const listPath = join(tmp, 'brgy', 'barangays.json');
    writeFileSync(listPath, JSON.stringify([{ area: 'bago-city', city: 'PH0604502' }]));
    const outB = join(tmp, 'brgy', 'out');
    const bb = run('build-barangays.mjs', ['--admin4', admin4, '--admin3', admin3, '--list', listPath, '--areas', contractAreas, '--out', outB, '--source-date', '2026-12-08']);
    check('build-barangays runs', bb.code === 0 && /3 barangays \+ the city outline/.test(bb.out), bb.out);
    const bf = bb.code === 0 ? JSON.parse(readFileSync(join(outB, 'bago-city-barangays.geojson'), 'utf8')) : null;
    check('barangays file name', barangaysFileName('bago-city') === 'bago-city-barangays.geojson');
    check('barangays file: top fields', bf && JSON.stringify(Object.keys(bf)) === JSON.stringify(['type', 'schema', 'area', 'city', 'cityCode', 'source', 'sourceDate', 'license', 'attribution', 'features']) &&
      bf.type === 'FeatureCollection' && bf.schema === 1 && bf.area === 'bago-city' && bf.city === 'Bago City' && bf.cityCode === 'PH0604502' &&
      bf.sourceDate === '2026-12-08' && bf.license === BARANGAY_LICENSE && bf.attribution === BARANGAY_ATTRIBUTION && /PSA/.test(bf.source), JSON.stringify(bf && { ...bf, features: undefined }));
    check('barangays file: the city first, then the barangays by code, other towns and broken shapes left out', bf &&
      bf.features.map((f) => `${f.properties.kind}:${f.properties.psgc}:${f.properties.name}`).join(' | ') ===
      'city:0604502000:Bago City | barangay:0604502001:Abuanan x | barangay:0604502002:Alianza | barangay:1804502003:Atipuluan',
      JSON.stringify(bf?.features.map((f) => f.properties)));
    const ab = bf?.features[1];
    check('barangays file: label point inside, area, 5 decimals, closed ring', ab && JSON.stringify(Object.keys(ab.properties)) === '["kind","name","psgc","at","km2"]' &&
      ab.properties.km2 === 1.5 && inPolygon(ab.geometry.coordinates, ab.properties.at[0], ab.properties.at[1]) && ab.geometry.type === 'Polygon' &&
      ab.geometry.coordinates[0].every(([x, y]) => Math.round(x * 1e5) / 1e5 === x && Math.round(y * 1e5) / 1e5 === y), JSON.stringify(ab));
    check('barangays file passes its own check', bf && checkBarangays(bf, { area: 'bago-city', bounds: [122.78, 10.40, 123.17, 10.66] }).length === 0);
    // A pretty-printed source (not one feature per line) is read too.
    const pretty = join(tmp, 'brgy', 'pretty.geojson');
    writeFileSync(pretty, JSON.stringify(JSON.parse(readFileSync(admin4, 'utf8')), null, 2));
    const bp = run('build-barangays.mjs', ['--admin4', pretty, '--list', listPath, '--areas', contractAreas, '--out', join(tmp, 'brgy', 'out2'), '--source-date', '2026-12-08']);
    check('build-barangays reads a source that is not one feature per line (no city outline without --admin3)', bp.code === 0 && /3 barangays,/.test(bp.out), bp.out);
    const noCity = join(tmp, 'brgy', 'none.json');
    writeFileSync(noCity, JSON.stringify([{ area: 'bago-city', city: 'PH0609999' }]));
    const bn = run('build-barangays.mjs', ['--admin4', admin4, '--list', noCity, '--areas', contractAreas, '--out', join(tmp, 'brgy', 'x'), '--source-date', '2026-12-08']);
    check('build-barangays stops when the city has no barangay in the source', bn.code === 1 && /no barangay of the city PH0609999/.test(bn.out), bn.out);
    check('build-barangays needs a source date', run('build-barangays.mjs', ['--admin4', admin4, '--list', listPath, '--areas', contractAreas, '--out', join(tmp, 'brgy', 'x')]).code === 1);
    const areasList = [{ area: 'bago-city' }];
    const listBad = (v) => { const pth = join(tmp, 'brgy', 'bad-list.json'); writeFileSync(pth, JSON.stringify(v)); try { loadBarangayList(pth, areasList); return false; } catch { return true; } };
    check('barangays.json: refuses an unknown area, a bad city code, an unknown key, an area twice, not a list',
      listBad([{ area: 'pulupandan', city: 'PH0604502' }]) && listBad([{ area: 'bago-city', city: '0604502' }]) &&
      listBad([{ area: 'bago-city', city: 'PH0604502', extra: 1 }]) && listBad([{ area: 'bago-city', city: 'PH0604502' }, { area: 'bago-city', city: 'PH0604502' }]) &&
      listBad({ area: 'bago-city' }) && !listBad([]));
    const repoList = loadBarangayList(join(repo, 'barangays.json'), JSON.parse(readFileSync(join(repo, 'areas.json'), 'utf8')));
    check('the repository barangays.json is valid', Array.isArray(repoList));
    const cl = run('build-barangays.mjs', ['--check-list', join(repo, 'barangays.json'), join(repo, 'areas.json')]);
    check('build-barangays --check-list accepts the repository list', cl.code === 0 && /bago-city \(PH0604502\)/.test(cl.out), cl.out);
    writeFileSync(join(tmp, 'brgy', 'typo.json'), JSON.stringify([{ area: 'bago-ctiy', city: 'PH0604502' }]));
    check('build-barangays --check-list refuses a typo', run('build-barangays.mjs', ['--check-list', join(tmp, 'brgy', 'typo.json'), contractAreas]).code === 1);
    // checkBarangays refuses what a reader could trip on.
    if (bf) {
      const f1 = bf.features[1];
      const withF = (f) => ({ ...bf, features: [bf.features[0], f, ...bf.features.slice(2)] });
      const badB = {
        'schema 2': { ...bf, schema: 2 },
        'another area': { ...bf, area: 'pulupandan' },
        'no credit': { ...bf, attribution: 'x' },
        'no features': { ...bf, features: [] },
        'only the city': { ...bf, features: [bf.features[0]] },
        'name with <': withF({ ...f1, properties: { ...f1.properties, name: 'A<b' } }),
        'code twice': withF({ ...f1, properties: { ...f1.properties, psgc: bf.features[2].properties.psgc } }),
        'code of 9 digits': withF({ ...f1, properties: { ...f1.properties, psgc: '060450200' } }),
        'kind town': withF({ ...f1, properties: { ...f1.properties, kind: 'town' } }),
        'label far away': withF({ ...f1, properties: { ...f1.properties, at: [125, 10.5] } }),
        'open ring': withF({ ...f1, geometry: { type: 'Polygon', coordinates: [f1.geometry.coordinates[0].slice(0, -1)] } }),
        'point far away': withF({ ...f1, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } }),
        'line shape': withF({ ...f1, geometry: { type: 'LineString', coordinates: [[122.9, 10.5], [122.91, 10.5]] } }),
      };
      for (const [name, v] of Object.entries(badB)) {
        check(`checkBarangays refuses: ${name}`, checkBarangays(v, { area: 'bago-city', bounds: [122.78, 10.40, 123.17, 10.66] }).length > 0);
      }
    }
    // make-manifest with --barangays: the optional list.
    const mbDir = join(tmp, 'brgy-manifest');
    mkdirSync(mbDir);
    for (const n of ['bago-city.pmtiles', 'fonts.json', 'bago-city-roads.json']) copyFileSync(join(tmp, 'out', n), join(mbDir, n));
    const mbArgs = ['--areas', contractAreas, '--dir', mbDir, '--version', '2026-12-16', '--osm-timestamp', '2026-12-06T20:21:02Z',
      '--generated-at', '2026-12-16T04:40:00.000Z', '--barangays', listPath];
    const mbMissing = run('make-manifest.mjs', mbArgs);
    const mMissing = JSON.parse(readFileSync(join(mbDir, 'manifest.json'), 'utf8'));
    check('make-manifest: a missing barangays file only warns; the map is still listed', mbMissing.code === 0 && /warning: bago-city-barangays\.geojson is not in/.test(mbMissing.out) &&
      !('barangays' in mMissing) && mMissing.files.length === 2, mbMissing.out);
    if (bf) copyFileSync(join(outB, 'bago-city-barangays.geojson'), join(mbDir, 'bago-city-barangays.geojson'));
    const mb = run('make-manifest.mjs', mbArgs);
    const mB = JSON.parse(readFileSync(join(mbDir, 'manifest.json'), 'utf8'));
    const bPath = join(mbDir, 'bago-city-barangays.geojson');
    check('manifest keys with barangays', mb.code === 0 && JSON.stringify(Object.keys(mB)) ===
      JSON.stringify(['schema', 'version', 'osmTimestamp', 'generatedAt', 'attribution', 'files', 'roads', 'barangays']), mb.out);
    check('manifest barangays entry', mb.code === 0 && JSON.stringify(mB.barangays) === JSON.stringify([{ name: 'bago-city-barangays.geojson', area: 'bago-city',
      format: 1, count: 3, license: 'CC BY-IGO 3.0', attribution: BARANGAY_ATTRIBUTION, sourceDate: '2026-12-08',
      bytes: readFileSync(bPath).length, sha256: sha(bPath) }]), JSON.stringify(mB.barangays));
    check('manifest "files" unchanged by the barangays (older RJR ERP copies)', JSON.stringify(mB.files) === JSON.stringify(mMissing.files));
    writeFileSync(bPath, JSON.stringify({ ...bf, schema: 2 }));
    check('make-manifest stops on a broken barangays file', run('make-manifest.mjs', mbArgs).code === 1);
    // In code: the two files never share a name with the others.
    const built = buildAreaBarangays({ area: 'bago-city', city: 'PH0604502', barangays: [], sourceDate: '2026-12-08' });
    check('buildAreaBarangays with no source rows makes a file its check refuses', checkBarangays(built.file, { area: 'bago-city' }).length > 0);
  }

  // 6. The workflow uses these tools and pins its actions to a major version.
  const yml = readFileSync(join(repo, '.github', 'workflows', 'build-map.yml'), 'utf8');
  check('workflow has no tab characters', !yml.includes('\t'));
  for (const s of ['scripts/test.mjs', 'scripts/areas.mjs', 'scripts/check-pmtiles.mjs', 'scripts/pack-fonts.mjs', 'scripts/make-manifest.mjs',
    'scripts/build-roads.mjs', 'scripts/check-roads.mjs', 'scripts/build-barangays.mjs']) {
    check(`workflow runs ${s}`, yml.includes(s));
  }
  const uses = [...yml.matchAll(/uses:\s*(\S+)/g)].map((x) => x[1]);
  check('workflow actions pinned to a major version', uses.length > 0 && uses.every((u) => /@v\d+$/.test(u)), uses.join(' '));
  // Write access only in the publish job, which runs no downloaded program.
  const jobs = yml.split(/\n  publish:\n/);
  check('workflow has a build job and a publish job', jobs.length === 2 && /\n  build:\n/.test(jobs[0]));
  const [buildJob, publishJob] = jobs;
  check('workflow gives no permission by default', /\npermissions: \{\}\n/.test(yml));
  check('build job may only read', /\n    permissions:\n      contents: read\n/.test(buildJob) && !/: write/.test(buildJob));
  check('publish job may only write contents', /\n    permissions:\n      contents: write\n/.test(publishJob ?? '') &&
    !/(packages|actions|id-token):\s*write/.test(yml));
  check('publish job runs no repository script or Java', !/node |java |planetiler|actions\/checkout/.test(publishJob ?? ''));
  check('build job keeps no git token', /persist-credentials: false/.test(buildJob));
  check('build job has no job-wide token', !/\n    env:\n(?:      .*\n)*?      GH_TOKEN:/.test(buildJob));
  check('planetiler.jar is checked by sha256', /PLANETILER_SHA256: '[0-9a-f]{64}'/.test(yml) && /sha256sum -c -/.test(buildJob));
  check('no unpinned Planetiler fallback', !/releases\/download\/\$\{PLANETILER_LATEST\}/.test(yml));
  check('no openmaptiles/fonts source (it lacks the Noto Sans stacks)', !/openmaptiles\/fonts/.test(yml));
  check('a published map is never changed', /already published today/.test(buildJob) && /already published today/.test(publishJob ?? '') &&
    !/--clobber|delete-asset/.test(yml));
  check('publish keeps the monthly job on (last-build.txt)', /last-build\.txt/.test(publishJob ?? ''));
  check('publish uploads the road files listed in manifest.json', /\.roads/.test(publishJob ?? ''));
  check('publish uploads the barangay files listed in manifest.json', /\.barangays \/\/ \[\]/.test(publishJob ?? '') && /geojson/.test(publishJob ?? ''));
  check('barangay borders: licence checked before use, optional, listed by make-manifest', /cc-by-igo/.test(buildJob) &&
    /continue-on-error: true/.test(buildJob) && /--barangays barangays\.json/.test(buildJob));
  const at = (t) => buildJob.indexOf(`node scripts/${t}`);
  check('road files are built after the map files, checked, then listed', at('check-pmtiles.mjs') > 0 && at('build-roads.mjs') > at('check-pmtiles.mjs') &&
    at('check-roads.mjs') > at('build-roads.mjs') && at('make-manifest.mjs') > at('check-roads.mjs') &&
    at('build-barangays.mjs --admin4') > at('check-roads.mjs') && at('make-manifest.mjs') > at('build-barangays.mjs --admin4') &&
    at('build-barangays.mjs --check-list') > 0 && at('build-barangays.mjs --check-list') < at('check-pmtiles.mjs'));
} catch (err) {
  failures += 1;
  console.error('FAIL (crashed):', err.stack || err.message);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (failures) {
  console.error(`${failures} check(s) failed, ${passed} passed`);
  process.exit(1);
}
console.log(`All ${passed} checks passed`);
