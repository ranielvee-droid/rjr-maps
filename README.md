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

Each release is named after the day it was built, for example `map-2026-12-07`.
Only the newest 3 releases are kept. A published map is never changed: if a
map was already published today (GitHub's day starts at 8 in the morning,
Philippine time), the job stops with "Run it again tomorrow" and nothing changes.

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

Full list: [LICENSE-NOTES.md](LICENSE-NOTES.md).
