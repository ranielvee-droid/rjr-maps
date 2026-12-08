// Small self-test of the map tools, with fake inputs made here (no internet).
// Run: node scripts/test.mjs            (the monthly job runs it first, too)
//      node scripts/test.mjs --strict   (also: areas.json is still exactly the
//                                        owner's list of 7 Dec 2026; for the
//                                        developer only, never in the job, so
//                                        the owner can add places by editing
//                                        areas.json alone)

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RANGES, STACKS } from './pack-fonts.mjs';
import { parseHeader, HEADER_BYTES } from './pmtiles-header.mjs';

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
    for (const r of ['0-255', '256-511', '7680-7935', '65280-65535', '2048-2303', '19968-20223']) glyph(primary, s, r);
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
    JSON.stringify(Object.keys(fonts.stacks['Noto Sans Regular'])) === JSON.stringify(['0-255', '256-511', '7680-7935', '65280-65535']),
    JSON.stringify(Object.keys(fonts.stacks['Noto Sans Regular'])));
  check('fonts.json glyphs are base64 of the file',
    Buffer.from(fonts.stacks['Noto Sans Regular']['0-255'], 'base64').toString() === `Noto Sans Regular|0-255|A`);
  check('fonts.json takes a missing stack from the fallback',
    Buffer.from(fonts.stacks['Noto Sans Italic']['8192-8447'], 'base64').toString() === 'Noto Sans Italic|8192-8447|B');
  check('range list is the contract list', RANGES.length === 15 && RANGES[0] === '0-255' && RANGES[7] === '1792-2047' &&
    RANGES[8] === '7680-7935' && RANGES[12] === '8704-8959' && RANGES[13] === '65024-65279' && RANGES[14] === '65280-65535', RANGES.join(' '));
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

  // 5. make-manifest with the owner's list (Bago City only)
  const mm = run('make-manifest.mjs', ['--areas', contractAreas, '--dir', join(tmp, 'out'), '--version', '2026-12-07',
    '--osm-timestamp', '2026-12-06T20:21:02Z', '--generated-at', '2026-12-07T04:40:00.000Z']);
  check('make-manifest runs', mm.code === 0, mm.out);
  const m = JSON.parse(readFileSync(join(tmp, 'out', 'manifest.json'), 'utf8'));
  check('manifest top fields', m.schema === 1 && m.version === '2026-12-07' && m.osmTimestamp === '2026-12-06T20:21:02.000Z' &&
    m.generatedAt === '2026-12-07T04:40:00.000Z' && m.attribution === '© OpenStreetMap contributors', JSON.stringify(m));
  check('manifest keys in contract order', JSON.stringify(Object.keys(m)) ===
    JSON.stringify(['schema', 'version', 'osmTimestamp', 'generatedAt', 'attribution', 'files']));
  check('manifest has two files', m.files.length === 2);
  const [pm, fj] = m.files;
  check('manifest pmtiles entry', JSON.stringify({ ...pm, bytes: 0, sha256: '' }) === JSON.stringify({
    name: 'bago-city.pmtiles', kind: 'pmtiles', area: 'bago-city', title: 'Bago City', main: true,
    bounds: [122.78, 10.4, 123.17, 10.66], minzoom: 0, maxzoom: 14, bytes: 0, sha256: '' }), JSON.stringify(pm));
  check('manifest pmtiles bytes and sha256', pm.bytes === readFileSync(tiles).length && pm.sha256 === sha(tiles));
  check('manifest fonts entry', JSON.stringify(Object.keys(fj)) === JSON.stringify(['name', 'kind', 'bytes', 'sha256']) &&
    fj.name === 'fonts.json' && fj.kind === 'fonts' && fj.bytes === readFileSync(fontsOut).length && fj.sha256 === sha(fontsOut));
  check('manifest file names are safe', m.files.every((f) => /^[a-z0-9-]+\.(pmtiles|json)$/.test(f.name)));

  // Two areas: the main one comes first even if listed second.
  const twoDir = join(tmp, 'two');
  mkdirSync(twoDir);
  fakePmtiles(join(twoDir, 'bago-city.pmtiles'));
  fakePmtiles(join(twoDir, 'pulupandan.pmtiles'), { bounds: second.bounds });
  writeFileSync(join(twoDir, 'fonts.json'), readFileSync(fontsOut));
  const twoAreas = join(tmp, 'areas-main-second.json');
  writeFileSync(twoAreas, JSON.stringify([second, base]));
  const mm2 = run('make-manifest.mjs', ['--areas', twoAreas, '--dir', twoDir, '--version', '2026-12-07', '--osm-timestamp', '2026-12-06T20:21:02Z']);
  const m2 = JSON.parse(readFileSync(join(twoDir, 'manifest.json'), 'utf8'));
  check('two areas: main first, fonts last', mm2.code === 0 &&
    m2.files.map((f) => f.name).join(' ') === 'bago-city.pmtiles pulupandan.pmtiles fonts.json', mm2.out);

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
  const big = run('make-manifest.mjs', ['--areas', contractAreas, '--dir', bigDir, '--version', '2026-12-07', '--osm-timestamp', '2026-12-06T20:21:02Z']);
  check('make-manifest fails on a map file over 300 MB', big.code === 1 && /300 MB/.test(big.out), big.out);
  rmSync(bigDir, { recursive: true, force: true });

  // 6. The workflow uses these tools and pins its actions to a major version.
  const yml = readFileSync(join(repo, '.github', 'workflows', 'build-map.yml'), 'utf8');
  check('workflow has no tab characters', !yml.includes('\t'));
  for (const s of ['scripts/test.mjs', 'scripts/areas.mjs', 'scripts/check-pmtiles.mjs', 'scripts/pack-fonts.mjs', 'scripts/make-manifest.mjs']) {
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
