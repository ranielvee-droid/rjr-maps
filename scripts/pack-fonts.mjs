// Packs the map letter shapes (glyph PBF files) into ONE fonts.json, so the
// store server downloads a single file and serves the letters itself.
//
//   node scripts/pack-fonts.mjs --out fonts.json <fonts root> [<fallback root> ...]
//
// Each root holds one folder per font stack, e.g. "<root>/Noto Sans Regular/0-255.pbf".
// For each stack the first root that has its 0-255.pbf is used. Only the
// ranges below are packed. No npm packages needed.
//
// 16 Dec 2026 (owner: a smaller map pack for the drivers' phones): only the
// letters Bago City's names and the RJR map style use are kept:
//   0-255      Basic Latin and Latin-1 (A-Z, ñ, é, °, ×, ·)
//   256-511    Latin Extended-A and part of Extended-B
//   512-767    the rest of Latin Extended-B, IPA, spacing marks (ʼ ˚)
//   8192-8447  General Punctuation (– — ' ' " " • › …) and currency (₱ U+20B1)
//   8448-8703  letter-like signs, number forms and arrows (№ ← → ↑ ↓)
// Greek, Cyrillic, Arabic, Hebrew, Vietnamese letters and the rest were in the
// file before (4.5 MB) but never appear on a Bago map; it is now about 1.7 MB.
// A letter outside these ranges is simply not drawn (MapLibre asks the store
// server for its range, gets an empty answer and goes on); it never breaks
// the map. Used by RJR ERP 1.1.10 and later unchanged (same fonts.json layout).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STACKS = ['Noto Sans Regular', 'Noto Sans Medium', 'Noto Sans Italic'];

function span(fromStart, toStart) {
  const out = [];
  for (let n = fromStart; n <= toStart; n += 256) out.push(`${n}-${n + 255}`);
  return out;
}
// 0-255, 256-511, 512-767, 8192-8447, 8448-8703 (see the list above)
export const RANGES = [...span(0, 512), ...span(8192, 8448)];

export function packFonts(roots) {
  const stacks = {};
  for (const stack of STACKS) {
    const root = roots.find((r) => existsSync(join(r, stack, '0-255.pbf')));
    if (!root) throw new Error(`font stack "${stack}" has no 0-255.pbf in: ${roots.join(', ')}`);
    const ranges = {};
    for (const range of RANGES) {
      const p = join(root, stack, `${range}.pbf`);
      if (existsSync(p)) ranges[range] = readFileSync(p).toString('base64');
    }
    stacks[stack] = ranges;
  }
  return { schema: 1, stacks };
}

// Command line
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const outAt = args.indexOf('--out');
  const out = outAt >= 0 ? args[outAt + 1] : null;
  const roots = args.filter((_, i) => i !== outAt && i !== outAt + 1);
  if (!out || roots.length === 0) {
    console.error('usage: node scripts/pack-fonts.mjs --out fonts.json <fonts root> [<fallback root> ...]');
    process.exit(2);
  }
  try {
    const pack = packFonts(roots);
    writeFileSync(out, JSON.stringify(pack));
    for (const [stack, ranges] of Object.entries(pack.stacks)) {
      console.log(`${stack}: ${Object.keys(ranges).length} of ${RANGES.length} ranges`);
    }
    console.log(`wrote ${out}`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
