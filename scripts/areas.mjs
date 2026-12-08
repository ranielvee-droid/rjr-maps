// areas.json is the ONE place that says which map areas are built.
// Owner, 7 Dec 2026: "Bago City only first, soon we will expand it."
// To add a town or the whole province, edit areas.json only; this file
// checks it so a typo stops the monthly job before anything is published.
//
// Use from the command line:
//   node scripts/areas.mjs areas.json          -> checks it, prints "OK ..."
//   node scripts/areas.mjs --list areas.json   -> one line per area: "<area> <file> <w,s,e,n>"
// No npm packages needed.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// What the source file (Negros Island Region extract) covers. An area
// outside this box would come out as an empty map.
export const COVERAGE = { west: 122.2, south: 9.0, east: 123.7, north: 11.1 };

// The limits below are the same as (or stricter than) the store server's own
// check of manifest.json (server/src/maps/packages.ts), so a list that passes
// here is never refused by the store PC after it is published.
const AREA_RE = /^[a-z0-9-]{1,40}$/;
const FILE_RE = /^[a-z0-9-]+\.pmtiles$/;
const FILE_MAX = 64;
const TITLE_MAX = 60;
// Plain text only: no markup and none of these characters.
const TITLE_BAD = /[<>&"`\\\u0000-\u001f\u007f]/;
export const MAX_AREAS = 20;
const KEYS = ['area', 'title', 'file', 'bounds', 'main'];
// These names belong to the other files of a release.
const RESERVED = new Set(['manifest.json', 'fonts.json']);

/** Checks the parsed areas.json. Returns the list, or throws with a plain message. */
export function validateAreas(list) {
  const problems = [];
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('areas.json must be a list with at least one area');
  }
  if (list.length > MAX_AREAS) {
    throw new Error(`areas.json has ${list.length} areas; the store PC takes ${MAX_AREAS} at most`);
  }
  const ids = new Set();
  const files = new Set();
  let mains = 0;
  list.forEach((a, i) => {
    const where = `area #${i + 1}`;
    if (a === null || typeof a !== 'object' || Array.isArray(a)) {
      problems.push(`${where}: must be an object`);
      return;
    }
    // Unknown keys are refused so a typo like "mian" does not go unnoticed.
    for (const k of Object.keys(a)) {
      if (!KEYS.includes(k)) problems.push(`${where}: unknown key "${k}" (allowed: ${KEYS.join(', ')})`);
    }
    for (const k of KEYS) {
      if (!(k in a)) problems.push(`${where}: missing "${k}"`);
    }
    if (typeof a.area !== 'string' || !AREA_RE.test(a.area)) {
      problems.push(`${where}: "area" must use only a-z, 0-9 and -, 40 characters at most (got ${JSON.stringify(a.area)})`);
    } else if (ids.has(a.area)) {
      problems.push(`${where}: area "${a.area}" appears twice`);
    } else {
      ids.add(a.area);
    }
    if (typeof a.file !== 'string' || !FILE_RE.test(a.file) || a.file.length > FILE_MAX) {
      problems.push(`${where}: "file" must look like name.pmtiles with only a-z, 0-9 and -, ${FILE_MAX} characters at most (got ${JSON.stringify(a.file)})`);
    } else if (RESERVED.has(a.file) || files.has(a.file)) {
      problems.push(`${where}: file name "${a.file}" is already used`);
    } else {
      files.add(a.file);
    }
    // The title is shown to the owner as plain text.
    if (typeof a.title !== 'string' || a.title.trim() === '' || a.title.length > TITLE_MAX || TITLE_BAD.test(a.title)) {
      problems.push(`${where}: "title" must be plain text, ${TITLE_MAX} characters at most, without < > & " \` or \\ (got ${JSON.stringify(a.title)})`);
    }
    if (typeof a.main !== 'boolean') {
      problems.push(`${where}: "main" must be true or false`);
    } else if (a.main) {
      mains += 1;
    }
    const b = a.bounds;
    if (!Array.isArray(b) || b.length !== 4 || !b.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      problems.push(`${where}: "bounds" must be [west, south, east, north] numbers`);
    } else {
      const [w, s, e, n] = b;
      if (!(w < e) || !(s < n)) problems.push(`${where}: "bounds" west must be less than east and south less than north`);
      if (w < COVERAGE.west || e > COVERAGE.east || s < COVERAGE.south || n > COVERAGE.north) {
        problems.push(`${where}: "bounds" must stay inside the Negros source file ` +
          `(${COVERAGE.west} to ${COVERAGE.east} E, ${COVERAGE.south} to ${COVERAGE.north} N)`);
      }
    }
  });
  if (mains !== 1) problems.push(`exactly one area must have "main": true (found ${mains})`);
  if (problems.length) throw new Error('areas.json is not valid:\n  - ' + problems.join('\n  - '));
  return list;
}

/** Reads and checks an areas.json file. */
export function loadAreas(path) {
  let list;
  try {
    list = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read ${path}: ${err.message}`);
  }
  return validateAreas(list);
}

// Command line
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const list = args[0] === '--list';
  const path = list ? args[1] : args[0];
  if (!path) {
    console.error('usage: node scripts/areas.mjs [--list] areas.json');
    process.exit(2);
  }
  try {
    const areas = loadAreas(path);
    if (list) {
      for (const a of areas) console.log(`${a.area} ${a.file} ${a.bounds.join(',')}`);
    } else {
      console.log(`OK ${areas.length} area(s): ${areas.map((a) => a.area + (a.main ? ' (main)' : '')).join(', ')}`);
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
