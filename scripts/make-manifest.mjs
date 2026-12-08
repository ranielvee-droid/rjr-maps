// Writes manifest.json, the list the store server reads first: which map
// files the release has, their size and fingerprint (sha256), so the store
// PC can check each download is complete and unchanged.
//
//   node scripts/make-manifest.mjs --areas areas.json --dir out --version YYYY-MM-DD \
//        --osm-timestamp <ISO time> [--generated-at <ISO time>] [--out out/manifest.json]
//
// Areas, titles, the main flag and bounds come from areas.json (nothing is
// written here by hand). No npm packages needed.

import { createHash } from 'node:crypto';
import { createReadStream, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAreas } from './areas.mjs';
import { readHeader } from './pmtiles-header.mjs';

const NAME_RE = /^[a-z0-9-]+\.(pmtiles|json)$/;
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

export async function makeManifest({ areasPath, dir, version, osmTimestamp, generatedAt }) {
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
  for (const f of files) {
    if (!NAME_RE.test(f.name)) throw new Error(`file name "${f.name}" is not allowed`);
  }
  return {
    schema: 1,
    version,
    osmTimestamp: new Date(osmTimestamp).toISOString(),
    generatedAt: generatedAt ?? new Date().toISOString(),
    attribution: '© OpenStreetMap contributors',
    files,
  };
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
    });
    writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
    for (const f of manifest.files) console.log(`${f.name}: ${f.bytes} bytes, sha256 ${f.sha256}`);
    console.log(`wrote ${out}`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
