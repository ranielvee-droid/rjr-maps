// Writes manifest.json, the list the store server reads first: which map
// files the release has, their size and fingerprint (sha256), so the store
// PC can check each download is complete and unchanged.
//
//   node scripts/make-manifest.mjs --areas areas.json --dir out --version YYYY-MM-DD \
//        --osm-timestamp <ISO time> [--generated-at <ISO time>] [--out out/manifest.json] [--no-roads]
//        [--barangays barangays.json]
//
// Areas, titles, the main flag and bounds come from areas.json (nothing is
// written here by hand). No npm packages needed.
//
// Since 8 Dec 2026 a release also has one road network file per area
// ("<area>-roads.json", made by build-roads.mjs) for the store PC's own route
// finder. They are listed in an extra top-level "roads" list; the "files"
// list stays as before, so older RJR ERP copies (1.1.10, 1.1.11) simply
// ignore the road files. --no-roads leaves the "roads" list out.
//
// Since 16 Dec 2026 a release may also have the barangay borders of an area
// ("<area>-barangays.geojson", made by build-barangays.mjs from the PSA/NAMRIA
// boundaries, licence CC BY-IGO 3.0). They are OPTIONAL: listed in another
// extra top-level list "barangays" only when the file is there and passes its
// check (with --barangays <list>); a missing file only gives a warning, so the
// map and the roads are still published. Older RJR ERP copies ignore the list.

import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAreas } from './areas.mjs';
import { readHeader } from './pmtiles-header.mjs';
import { roadsFileName } from './build-roads.mjs';
import { BARANGAY_ATTRIBUTION, BARANGAY_LICENSE, barangaysFileName, checkBarangays, loadBarangayList } from './build-barangays.mjs';

const NAME_RE = /^[a-z0-9-]+\.(pmtiles|json)$/;
/** Barangay border files end with .geojson (16 Dec 2026). */
const EXTRA_NAME_RE = /^[a-z0-9-]+\.geojson$/;
// The store server refuses a file bigger than this (server/src/maps/packages.ts,
// MAP.fileMax), so the job stops here instead of publishing it.
export const FILE_MAX_BYTES = 300 * 1024 * 1024;

function sizeOk(path, name) {
  const bytes = statSync(path).size;
  if (bytes > FILE_MAX_BYTES) {
    throw new Error(`${name} is ${Math.round(bytes / 1048576)} MB; the store PC takes 300 MB at most per file (make the area smaller or split it)`);
  }
  return bytes;
}

export function sha256File(path) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

export async function makeManifest({ areasPath, dir, version, osmTimestamp, generatedAt, roads = true, barangaysPath, warn = () => {} }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(version ?? '')) throw new Error(`--version must be YYYY-MM-DD (got "${version}")`);
  if (!osmTimestamp || Number.isNaN(Date.parse(osmTimestamp))) throw new Error(`--osm-timestamp must be an ISO time (got "${osmTimestamp}")`);
  const areas = loadAreas(areasPath);
  // The main map first, the others in areas.json order.
  const ordered = [...areas.filter((a) => a.main), ...areas.filter((a) => !a.main)];
  const files = [];
  for (const a of ordered) {
    const path = join(dir, a.file);
    const h = readHeader(path);
    const bytes = sizeOk(path, a.file);
    files.push({
      name: a.file,
      kind: 'pmtiles',
      area: a.area,
      title: a.title,
      main: a.main,
      bounds: a.bounds,
      minzoom: h.minZoom,
      maxzoom: h.maxZoom,
      bytes,
      sha256: await sha256File(path),
    });
  }
  const fontsPath = join(dir, 'fonts.json');
  files.push({ name: 'fonts.json', kind: 'fonts', bytes: sizeOk(fontsPath, 'fonts.json'), sha256: await sha256File(fontsPath) });
  // One road network file per map area, in the same order (format 1 = the 8 Dec 2026 layout).
  const roadFiles = [];
  if (roads) {
    for (const a of ordered) {
      const name = roadsFileName(a.area);
      const path = join(dir, name);
      if (!existsSync(path)) throw new Error(`${name} is missing in ${dir} (make it with build-roads.mjs, or use --no-roads)`);
      const entry = { name, area: a.area, format: 1 };
      // 16 Dec 2026: the optional road keys the file carries (build-roads.mjs ROAD_DETAILS), when it lists them.
      let details;
      try { details = JSON.parse(readFileSync(path, 'utf8')).details; } catch { details = undefined; }
      if (Array.isArray(details) && details.every((k) => typeof k === 'string')) entry.details = details;
      roadFiles.push({ ...entry, bytes: sizeOk(path, name), sha256: await sha256File(path) });
    }
  }
  for (const f of [...files, ...roadFiles]) {
    if (!NAME_RE.test(f.name)) throw new Error(`file name "${f.name}" is not allowed`);
  }
  // The barangay borders (optional), in the order of the map areas.
  const borderFiles = [];
  if (barangaysPath) {
    const list = loadBarangayList(barangaysPath, areas);
    for (const a of ordered) {
      if (!list.some((x) => x.area === a.area)) continue;
      const name = barangaysFileName(a.area);
      const path = join(dir, name);
      if (!EXTRA_NAME_RE.test(name)) throw new Error(`file name "${name}" is not allowed`);
      if (!existsSync(path)) { warn(`${name} is not in ${dir}: published without the barangay borders of ${a.title}`); continue; }
      let parsed;
      try { parsed = JSON.parse(readFileSync(path, 'utf8')); } catch (err) { throw new Error(`${name}: cannot read it as JSON (${err.message})`); }
      const problems = checkBarangays(parsed, { area: a.area, bounds: a.bounds });
      if (problems.length) throw new Error(`${name} is NOT good:\n  - ${problems.join('\n  - ')}`);
      borderFiles.push({
        name, area: a.area, format: 1,
        count: parsed.features.filter((f) => f.properties.kind === 'barangay').length,
        license: BARANGAY_LICENSE, attribution: BARANGAY_ATTRIBUTION, sourceDate: parsed.sourceDate,
        bytes: sizeOk(path, name), sha256: await sha256File(path),
      });
    }
  }
  const manifest = {
    schema: 1,
    version,
    osmTimestamp: new Date(osmTimestamp).toISOString(),
    generatedAt: generatedAt ?? new Date().toISOString(),
    attribution: '© OpenStreetMap contributors',
    files,
  };
  if (roads) manifest.roads = roadFiles;
  if (borderFiles.length) manifest.barangays = borderFiles;
  return manifest;
}

// Command line
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const dir = opt('--dir') ?? '.';
  const out = opt('--out') ?? join(dir, 'manifest.json');
  try {
    const manifest = await makeManifest({
      areasPath: opt('--areas') ?? 'areas.json',
      dir,
      version: opt('--version'),
      osmTimestamp: opt('--osm-timestamp'),
      generatedAt: opt('--generated-at'),
      roads: !args.includes('--no-roads'),
      barangaysPath: opt('--barangays'),
      warn: (m) => console.log(process.env.GITHUB_ACTIONS ? `::warning::${m}` : `warning: ${m}`),
    });
    writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
    for (const f of [...manifest.files, ...(manifest.roads ?? []), ...(manifest.barangays ?? [])]) console.log(`${f.name}: ${f.bytes} bytes, sha256 ${f.sha256}`);
    console.log(`wrote ${out}`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
