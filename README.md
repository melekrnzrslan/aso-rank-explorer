# ASO Rank Explorer

A local tool I built to track App Store keyword rankings for my own apps across 47–115 storefronts, and to join them with App Store Connect traffic (impressions, product page views, downloads, conversion per country). I use it weekly to decide which keywords and locales to work on.

- Node 22, no dependencies; small web UI with rank-history charts, movers and CSV export
- Three ranking sources (App Store search service, iTunes Search API, apps.apple.com) plus real positions read from an iPhone (`phone-probe/`)
- App Store Connect Analytics Reports API for traffic and conversion

> Public copy: my collected ranking and traffic data is not included.

---


Local App Store keyword rank explorer. Add an app, add keywords, and see where the app ranks in every storefront.
Everything runs on your Mac: the server listens on `127.0.0.1` only, and the only outside traffic is the search
requests sent to Apple's public endpoints and the App Store Connect API calls for the Trafik view.

## Run

```bash
cd ~/Developer/aso-rank-explorer
node server.js
```

Open http://127.0.0.1:8787/ (Node 22 or newer, no packages to install). Stop it with Ctrl+C.

## Views

- **Kelimeler**: OpenASO-style view. A rank-history chart (7/30/90 days or all), cards (best rank, median,
  movers, distribution, movement), and a table with last measurement, country, rank, trend sparkline, the apps
  ranking around you, a note and a "Grafik" box that puts the keyword on the chart (up to 8). Pick
  "🌐 Tüm ülkeler" to list every country at once.
- **Tüm ülkeler**: every keyword against 47 main storefronts (tick the box for all 115).
- **Bulunanlar**: only the keyword and country pairs where the app ranks, best first. CSV export in the toolbar.
- **Trafik**: App Store Connect impressions, product page views, first-time downloads and conversion per country,
  with the change against the previous period of the same length and a daily chart. Data comes from the App
  Store Connect Analytics Reports API with the aso-mcp key (`~/.aso-mcp/connect-config.json`); Apple publishes
  each day one or two days late.

## Sources

| Source | What it is | Depth |
| --- | --- | --- |
| App Store arama servisi | The search service the App Store app used (MZStore) | about 200-250 |
| iTunes Search API | Apple's public search API | about 200 |
| Apple web (iPhone) | The apps.apple.com iPhone search page | first page, about 12 |

None of them equals what a phone shows (personalisation, ads, daily changes); the "Telefon (gerçek cihaz)"
source below does. Positions deeper than 200 show as "—".

## Real positions from the iPhone

`phone-probe/` is a small UI test that opens the App Store on your iPhone, searches each keyword and reads where
the app is, with and without the ads above it. This is the only source that matches what the phone shows. It
measures the storefront of the iPhone's App Store account only (Canada for the current phone).

```bash
cd ~/Developer/aso-rank-explorer
node phone-probe/run.mjs --country ca --from us,ca,gb,au
```

- The iPhone must be unlocked, near the Mac (same Wi-Fi) or on the cable, with Developer Mode and
  Settings → Developer → Enable UI Automation turned on.
- About 35-40 seconds per keyword. Results go to the site as the source "Telefon (gerçek cihaz)".
- `--keywords "a|b"` reads only those; `--depth 30` is how many results it reads before giving up.

## Traffic from App Store Connect

```bash
node traffic.mjs            # every app on the site
node traffic.mjs --app 6673918941
```

It needs an analytics report request for the app (one ONGOING request is enough; Apple then adds a report file
every day). New files are merged into `data/traffic.json`; `data/traffic-seen.json` remembers which files were read.
The "App Store Connect'ten güncelle" button on the Trafik view does the same.

## Every day

`daily.sh` downloads the App Store Connect traffic, refreshes the iTunes positions for every country, then reads
the real positions on the iPhone.
To run it every morning at 10:00 and keep the site running in the background, create the two launchd jobs
described in the Turkish setup notes the assistant gave you (they are not installed automatically).

## Data

`data/state.json` (apps, keywords, notes), `data/cache.json` (search results, 12 hours), `data/history.json`
(every measurement, newest last), `data/traffic.json` (App Store Connect traffic per day and country). Delete a file to reset it.

`ASO_GAP_MS` (default 600) is the pause between requests to Apple. Raise it if Apple starts refusing requests.
