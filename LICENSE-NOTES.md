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
| Barangay and city borders (Philippines, administrative levels 3 and 4) | Humanitarian Data Exchange, dataset `cod-ab-phl` (data.humdata.org), prepared by UN OCHA from the Philippine Statistics Authority (PSA) and the National Mapping and Resource Information Authority (NAMRIA) | Creative Commons Attribution for Intergovernmental Organisations 3.0 (CC BY-IGO 3.0), http://creativecommons.org/licenses/by/3.0/igo/legalcode | "Barangay borders: PSA and NAMRIA, via OCHA/HDX, CC BY-IGO 3.0 (simplified by RJR)" |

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
- The barangay borders (`*-barangays.geojson`, since 16 Dec 2026) are NOT
  OpenStreetMap data: OpenStreetMap had none of Bago City's barangay borders.
  They are made by our own script (`scripts/build-barangays.mjs`) from the HDX
  file above. What CC BY-IGO 3.0 allows and asks (checked 15 Dec 2026):
  - Allowed: copying, sharing and changing the data, for any purpose,
    **also by a business** and inside a private, closed business program such
    as the RJR ERP. It is not "share-alike": the RJR ERP code does not have to
    be made public.
  - Asked: the credit above wherever the borders are shown (the licensor, a
    link to or the name of the licence, and that the data was changed: here
    simplified); no hint that PSA, NAMRIA, OCHA or the UN back RJR; no extra
    locks on the data. The file carries the credit itself ("attribution",
    "license", "source", "sourceDate"), and so does `manifest.json`.
  - Particular to the IGO version: a dispute about the licence goes to
    mediation or arbitration, not to a court, and the UN keeps its privileges
    and immunities. Nothing for RJR to do.
  - HDX's own note: the borders and names do not imply official endorsement or
    acceptance by the United Nations. They are not survey lines; use them for
    maps and reports, not for land or legal questions.
  - Do not copy them into OpenStreetMap (its licence, the ODbL, is a
    different one).
  The monthly job uses the file only while HDX still lists it as `cc-by-igo`;
  if that changes, the borders are left out and the run shows a warning.
- `fonts.json` keeps only the letter ranges 0-767 and 8192-8703 since
  16 Dec 2026 (Latin, punctuation, the peso sign, arrows); same licence.
