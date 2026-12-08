# Third-party sources and licences

The monthly job downloads these and builds the map files from them. None of
them is stored in this repository; they only appear in the published releases
(map files, road network files and fonts).

| What | Where it comes from | Licence | Credit to show |
|---|---|---|---|
| OpenStreetMap data (Negros Island Region extract) | download.openstreetmap.fr (extracts/asia/philippines) | Open Database License (ODbL) 1.0 | "© OpenStreetMap contributors" |
| Map layer layout (vector tile schema) | OpenMapTiles (openmaptiles.org) | Schema: CC-BY 4.0; code BSD-3-Clause | "© OpenMapTiles" |
| Planetiler (the program that builds the tiles) | github.com/onthegomap/planetiler | Apache License 2.0 | none needed in the map |
| Natural Earth (coastlines, country outlines at low zoom) | naturalearthdata.com | Public domain | none needed |
| Water polygons (sea and coastline) | osmdata.openstreetmap.de | ODbL (made from OpenStreetMap data) | "© OpenStreetMap contributors" |
| Lake centerlines (lake labels) | github.com/acalcutt/osm-lakelines (via Planetiler) | ODbL (made from OpenStreetMap data) | "© OpenStreetMap contributors" |
| Fonts: Noto Sans Regular, Medium, Italic (glyph files) | github.com/protomaps/basemaps-assets (fallback: the same files on protomaps.github.io) | SIL Open Font License 1.1 | none needed in the map |

Notes:

- The map files (`*.pmtiles`) are a "produced work" of OpenStreetMap data under
  the ODbL. Anyone using the map must see "© OpenStreetMap contributors". The
  RJR ERP screens always show it.
- The road network files (`*-roads.json`, since 8 Dec 2026) are made from the
  same OpenStreetMap data by our own script (`scripts/build-roads.mjs`), so
  they are under the ODbL too, with the same credit. Each road file carries
  it itself in its "attribution" field ("© OpenStreetMap contributors, ODbL 1.0"),
  because the file is also kept and used on its own.
- The tools in `scripts/` and the workflow are written for RJR and use no
  third-party code packages.
