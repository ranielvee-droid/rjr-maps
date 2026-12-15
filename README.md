# RJR maps

This repository makes **RJR Hardware's own offline map** for the RJR ERP
(the delivery map, routes and zones).

Once a month, GitHub makes fresh map files from free OpenStreetMap data and
puts them on this repository's **Releases** page. The store PC downloads them
from there, keeps them, and shows the map to every screen in the store, even
when the internet is down.

## What is in here

Only public map tools and public map data:

- `areas.json`: which places get a map (today only Bago City).
- `barangays.json`: which map areas also get their barangay borders, and the
  government (PSA) code of the city or town (today Bago City, `PH0604502`).
- `.github/workflows/build-map.yml`: the monthly job that builds the map.
- `scripts/`: small helper programs used by the job, and a self-test.
- `last-build.txt`: written by the job after each new map (see below).

**No RJR business data is ever put here**: no sales, customers, prices,
staff, deliveries or passwords. The map files only show roads, buildings,
rivers and place names that anyone can see on OpenStreetMap.

## It must stay Public

The store PC downloads the map **without a password**. That only works while
this repository is **Public**. Do not make it Private, and do not rename or
move it, or the store PC can no longer find the map.

The store PC looks here for the newest files:

    https://github.com/ranielvee-droid/rjr-maps/releases/latest/download/manifest.json

## What one release holds

- `manifest.json`: the list of files, their size and a fingerprint (sha256),
  so the store PC knows each download is complete.
- `bago-city.pmtiles`: the map of Bago City (one file per area in `areas.json`).
- `fonts.json`: the letters used to write street and place names on the map.
- `bago-city-roads.json`: the road network of Bago City (one per area, see
  below).
- `bago-city-barangays.geojson`: the borders of Bago City's 24 barangays and
  the city outline (optional, since 16 Dec 2026, see below).

Each release is named after the day it was built, for example `map-2026-12-07`.
Only the newest 3 releases are kept. A published map is never changed: if a
map was already published today (GitHub's day starts at 8 in the morning,
Philippine time), the job stops with "Run it again tomorrow" and nothing changes.

## The road network file (for directions)

Owner, 7 Dec 2026: RJR finds the way for a delivery by itself, on the store
PC, without Google and without the internet.

The map pictures (`.pmtiles`) cannot be used to find a way, so each release
also has `<area>-roads.json` (for example `bago-city-roads.json`, about 5 MB).
It lists the roads a vehicle can use, with their name, kind (main road,
street, farm road ...), one way or not, closed to the public or not, no trucks
or not, and width when OpenStreetMap has it. Footpaths, steps and bike paths
are left out. Roads up to about 2 km outside the area are kept, so a way that
leaves town for a moment still works.

Rules the builder follows (8 Dec 2026): roundabouts and circular junctions
are one way; roads closed to cars (`motorcar=no`, often lanes for motorcycles
and tricycles) are marked "no trucks"; road names are made plain (no `<`, `>`
or control characters, at most 200 letters) and each road number appears once
(a road cut by a missing point keeps its longest piece), because the store
server refuses a whole file that breaks these. The file carries the credit
"© OpenStreetMap contributors, ODbL 1.0".

The RJR Server reads this file to suggest routes and arrival times for the
drivers. The Owner's and Manager's own corrections (closed or flooded roads,
no trucks, missing roads) are kept on the store PC, not here, and are applied
on top of it. It is made by `scripts/build-roads.mjs` and checked by
`scripts/check-roads.mjs` before the release is published; `manifest.json`
lists it in a separate `roads` list (older RJR ERP copies simply ignore it).

To try it by hand on a downloaded Negros file:

    node scripts/build-roads.mjs negros.osm.pbf areas.json out
    node scripts/check-roads.mjs out/bago-city-roads.json --area bago-city

## More details for Bago City (16 Dec 2026)

Owner, 16 Dec 2026: "Upgrade the map that's specific in area in Bago City with
more details and features for the map."

**Road details.** Each road in `<area>-roads.json` may now also say, when
OpenStreetMap has it: paved or unpaved (`"s": "p"` or `"u"`), on a bridge
(`"br": 1`), crosses water without a bridge (a ford or a low-water crossing
that floods, `"fd": 1`), the weight limit in tonnes (`"mw"`), the height limit
in metres (`"mh"`) and the speed limit in km/h (`"ms"`). A road without one of
these simply has no such key. The file also lists the keys at the top
(`"details"`), so the RJR ERP can tell an old file from a road with no data.
Older RJR ERP copies read the file exactly as before and ignore the new keys.
In the Bago file of 9 Dec 2026: 1,794 roads with a surface, 361 bridges,
2 fords, 17 weight limits, 1 height limit, 754 speed limits (about 23 KB more).

**Smaller letters file.** `fonts.json` now keeps only the letters a Bago map
uses (Latin letters with ñ and é, punctuation such as • › – …, the peso sign ₱
and arrows), so it is about 1.7 MB instead of 4.5 MB: lighter for the drivers'
phones. Greek, Cyrillic, Arabic and similar letters are left out; a letter
that is not in the file is just not drawn, the map still works.

**Barangay borders.** OpenStreetMap does not have the barangay borders of Bago
City (0 of 24 on 15 Dec 2026). They come from the Philippine government's own
boundaries (PSA and NAMRIA), as published by UN OCHA on the Humanitarian Data
Exchange (HDX). The job downloads them from HDX each month, keeps only the
barangays of each city in `barangays.json`, makes the shapes a little simpler
(points closer than about 2 m are merged; about 0.13 MB for Bago) and writes
`<area>-barangays.geojson`: each barangay with its name, its 10-digit PSGC code,
a point for its name label and its area in km², plus the city outline.
`manifest.json` lists it in a separate `barangays` list. It is **optional**:
if HDX cannot be reached, or if HDX changes the licence, the map is published
without it and the run shows a yellow warning. These borders are for finding
your way and for reports, not for land or legal questions. Do not copy them
into OpenStreetMap (another licence).

## How the store PC uses it

The RJR Server on the store PC checks about once a month (when its map is
older than 30 days). If the internet is on, it downloads the newest release,
checks every file, and switches the screens to the new map. If the internet is
off, nothing breaks: the old map keeps working and it tries again the next day.
The Owner or Manager can also press the update button in Settings.

## Run it by hand

You do not need to do anything; it runs by itself on the 2nd of every month.
To make a new map now (for example after changing `areas.json`):

1. Open this repository on GitHub.
2. Click **Actions**.
3. Click **Build RJR map** on the left.
4. Click **Run workflow**, then the green **Run workflow** button.
5. Wait about 10 to 20 minutes. A green tick means it worked; the new map is on
   the **Releases** page. A red cross means it stopped and nothing was changed;
   the old map stays.

Only one map can be made per day (UTC). After a change to `areas.json` on a
day that already has a map, run it the next day.

## If the monthly job stops by itself

GitHub turns off a monthly job when a public repository has had no new commit
for 60 days. To prevent this, the job writes `last-build.txt` after every new
map (that counts as a commit). If it is ever turned off all the same:
**Actions**, **Build RJR map** on the left, then **Enable workflow**.

## Adding more places later

Owner, 7 Dec 2026: "Bago City only first, soon we will expand it."

To add a town (or the whole province), add a line to `areas.json` with a short
name (small letters, numbers and `-` only), a title, a file name and the map
corners (west, south, east, north). Exactly one area has `"main": true`: that is
the map the screens show first. All places must be on Negros (inside 122.2 to
123.7 east, 9.0 to 11.1 north). The job checks the file and stops with a plain
message if something is wrong. Titles are plain text up to 60 letters, without
the signs < > & " \\ or a backtick; at most 20 areas. Ask the RJR developer to help with the corners.

## Licences and credits

- **Map data © OpenStreetMap contributors**, under the Open Database License
  (ODbL). The credit "© OpenStreetMap contributors" must always be shown on the
  map; the RJR screens do this.
- **Tiles: OpenMapTiles schema (© OpenMapTiles)**. The map layers follow the
  OpenMapTiles layout, made with Planetiler.
- **Fonts: Noto Sans**, under the SIL Open Font License (OFL).
- **Barangay borders: PSA and NAMRIA, via OCHA/HDX, CC BY-IGO 3.0 (simplified
  by RJR)**. This credit must be shown wherever the borders are drawn.

Full list: [LICENSE-NOTES.md](LICENSE-NOTES.md).
