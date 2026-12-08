// Reads the fixed 127-byte header at the start of a PMTiles version 3 file.
// Layout from the PMTiles v3 spec (all numbers little-endian).
// No npm packages needed.

import { openSync, readSync, closeSync, fstatSync } from 'node:fs';

export const HEADER_BYTES = 127;
export const TILE_TYPES = { 0: 'unknown', 1: 'mvt', 2: 'png', 3: 'jpeg', 4: 'webp', 5: 'avif' };

/** Parses a header from a Buffer of at least 127 bytes. Throws if it is not PMTiles v3. */
export function parseHeader(buf) {
  if (buf.length < HEADER_BYTES) throw new Error(`file too small for a PMTiles header (${buf.length} bytes)`);
  const magic = buf.toString('latin1', 0, 7);
  if (magic !== 'PMTiles') throw new Error('not a PMTiles file (magic text missing)');
  const version = buf.readUInt8(7);
  if (version !== 3) throw new Error(`PMTiles version ${version}, expected 3`);
  const u64 = (o) => Number(buf.readBigUInt64LE(o));
  const e7 = (o) => buf.readInt32LE(o) / 1e7;
  return {
    version,
    rootDirOffset: u64(8),
    rootDirLength: u64(16),
    metadataOffset: u64(24),
    metadataLength: u64(32),
    leafDirsOffset: u64(40),
    leafDirsLength: u64(48),
    tileDataOffset: u64(56),
    tileDataLength: u64(64),
    addressedTiles: u64(72),
    tileEntries: u64(80),
    tileContents: u64(88),
    clustered: buf.readUInt8(96) === 1,
    internalCompression: buf.readUInt8(97),
    tileCompression: buf.readUInt8(98),
    tileType: buf.readUInt8(99),
    minZoom: buf.readUInt8(100),
    maxZoom: buf.readUInt8(101),
    bounds: [e7(102), e7(106), e7(110), e7(114)], // west, south, east, north
    centerZoom: buf.readUInt8(118),
    center: [e7(119), e7(123)],
  };
}

/** Reads the header of a file on disk; also returns the file size. */
export function readHeader(path) {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(HEADER_BYTES);
    const got = readSync(fd, buf, 0, HEADER_BYTES, 0);
    return { ...parseHeader(buf.subarray(0, got)), fileBytes: size };
  } finally {
    closeSync(fd);
  }
}
