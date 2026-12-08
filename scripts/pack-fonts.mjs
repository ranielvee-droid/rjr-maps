// Packs the map letter shapes (glyph PBF files) into ONE fonts.json, so the
// store server downloads a single file and serves the letters itself.
//
//   node scripts/pack-fonts.mjs --out fonts.json <fonts root> [<fallback root> ...]
//
// Each root holds one folder per font stack, e.g. "<root>/Noto Sans Regular/0-255.pbf".
// For each stack the first root that has its 0-255.pbf is used. Only the
// ranges below are packed (Latin, Greek/Cyrillic, punctuation, symbols; the
// rest is not needed for Philippine place names). No npm packages needed.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STACKS = ['Noto Sans Regular', 'Noto Sans Medium', 'Noto Sans Italic'];

function span(fromStart, toStart) {
  const out = [];
  for (let n = fromStart; n <= toStart; n += 256) out.push(`${n}-${n + 255}`);
  return out;
}
// 0-255 .. 1792-2047, 7680-7935 .. 8704-8959, 65024-65279, 65280-65535
export const RANGES = [...span(0, 1792), ...span(7680, 8704), ...span(65024, 65280)];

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
