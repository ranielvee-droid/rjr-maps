// Checks a map file made by Planetiler before it is published, so the
// store PC never downloads a broken map.
//
//   node scripts/check-pmtiles.mjs <file.pmtiles> --bounds w,s,e,n [--minzoom 0] [--maxzoom 14]
//
// Exit 0 = good, exit 1 = broken or does not cover the area. No npm packages needed.

import { fileURLToPath } from 'node:url';
import { readHeader, TILE_TYPES } from './pmtiles-header.mjs';

// The header stores bounds as whole numbers of 1/10,000,000 degree; allow
// a tiny rounding gap (about 50 m) when comparing with areas.json.
const TOLERANCE = 0.0005;

export function checkPmtiles(path, { bounds, minzoom = 0, maxzoom = 14 } = {}) {
  const h = readHeader(path);
  const problems = [];
  if (h.tileType !== 1) problems.push(`tile type is ${TILE_TYPES[h.tileType] ?? h.tileType}, expected mvt (vector tiles)`);
  if (h.minZoom > h.maxZoom) problems.push(`min zoom ${h.minZoom} is above max zoom ${h.maxZoom}`);
  if (h.minZoom !== minzoom) problems.push(`min zoom is ${h.minZoom}, expected ${minzoom}`);
  if (h.maxZoom !== maxzoom) problems.push(`max zoom is ${h.maxZoom}, expected ${maxzoom}`);
  if (!(h.addressedTiles > 0)) problems.push('the file holds no tiles');
  if (h.rootDirLength <= 0 || h.rootDirOffset + h.rootDirLength > h.fileBytes) problems.push('root directory is outside the file');
  if (h.metadataOffset + h.metadataLength > h.fileBytes) problems.push('metadata is outside the file');
  if (h.leafDirsOffset + h.leafDirsLength > h.fileBytes) problems.push('leaf directories are outside the file');
  if (h.tileDataLength <= 0 || h.tileDataOffset + h.tileDataLength > h.fileBytes) problems.push('tile data is outside the file');
  const [w, s, e, n] = h.bounds;
  if (bounds) {
    const [ew, es, ee, en] = bounds;
    if (w > ew + TOLERANCE || s > es + TOLERANCE || e < ee - TOLERANCE || n < en - TOLERANCE) {
      problems.push(`map bounds ${h.bounds.join(',')} do not cover the expected area ${bounds.join(',')}`);
    }
  }
  return { header: h, problems };
}

function parseBounds(text) {
  const b = String(text ?? '').split(',').map(Number);
  if (b.length !== 4 || !b.every(Number.isFinite)) throw new Error(`--bounds must be w,s,e,n (got "${text}")`);
  return b;
}

// Command line
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const opts = {};
  let file;
  try {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--bounds') opts.bounds = parseBounds(args[++i]);
      else if (a === '--minzoom') opts.minzoom = Number(args[++i]);
      else if (a === '--maxzoom') opts.maxzoom = Number(args[++i]);
      else if (!file) file = a;
      else throw new Error(`unexpected argument "${a}"`);
    }
    if (!file || !opts.bounds) throw new Error('usage: node scripts/check-pmtiles.mjs <file.pmtiles> --bounds w,s,e,n [--minzoom 0] [--maxzoom 14]');
    const { header: h, problems } = checkPmtiles(file, opts);
    console.log(`${file}:`);
    console.log(`  size:            ${h.fileBytes} bytes`);
    console.log(`  tile type:       ${TILE_TYPES[h.tileType] ?? h.tileType}`);
    console.log(`  zoom:            ${h.minZoom} to ${h.maxZoom}`);
    console.log(`  bounds:          ${h.bounds.join(', ')}`);
    console.log(`  addressed tiles: ${h.addressedTiles}`);
    if (problems.length) {
      console.error('NOT OK:\n  - ' + problems.join('\n  - '));
      process.exit(1);
    }
    console.log('  OK');
  } catch (err) {
    console.error(`NOT OK: ${err.message}`);
    process.exit(1);
  }
}
