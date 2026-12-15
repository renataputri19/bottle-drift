# Bottle Drift

Drop plastic bottles anywhere in the ocean and follow where currents and waves carry them, using open data from the
[Copernicus Marine Service](https://marine.copernicus.eu).

**Try it: [renatahenessa.com/data/bottle-drift](https://renatahenessa.com/data/bottle-drift)**

[![Five bottles dropped off Florida, 300 days later, spread across the North Atlantic](docs/five-bottles.png)](https://renatahenessa.com/data/bottle-drift#26,-79.7;28,-79.8;25.5,-79.8;30,-79.5;32,-78)

*Five bottles dropped along the same stretch of coast off Florida, 300 days later.*

## Using it

- **Click the ocean** to drop a bottle, and again to add more, up to five. Drag to turn the globe, scroll or pinch to zoom.
- **The thick line** is the bottle. **The faint lines and dots** are 100 more bottles dropped at the same spot, which
  show how certain that path is.
- **The address bar** updates with each drop, so a copied link replays the same journeys:
  - [Five bottles off Florida](https://renatahenessa.com/data/bottle-drift#26,-79.7;28,-79.8;25.5,-79.8;30,-79.5;32,-78): two reach England,
    one the Canary Islands, one the Bahamas, and one is still at sea after five years.
  - [One bottle from Bali](https://renatahenessa.com/data/bottle-drift#-9,115): it reaches Madagascar in 250 days.

**To look at the data itself, open [bottle-drift-data.xlsx](bottle-drift-data.xlsx).** It has maps of the currents and
waves, eight places through the year, every large sea ranked by speed, the Bali journey day by day, and all 8,583 tests
against real buoys. The summaries are live formulas.

## How a bottle moves

Each simulated hour, a bottle moves with

> surface current + 40% of the wave drift

The 40% was measured, not assumed: see [below](#does-it-match-reality).

| | Copernicus Marine product | Used for |
|---|---|---|
| Current | [Global Total Surface Currents](https://doi.org/10.48670/mds-00327), daily, 0.125°, reprocessed | `uo`, `vo`: geostrophic + Ekman + tidal current at the surface, derived from satellite altimetry and wind |
| Waves | [Global Ocean Waves Reanalysis](https://doi.org/10.48670/moi-00022), 3-hourly, 0.2° | `VSDX`, `VSDY`: Stokes drift, the net push of passing waves |

**Why Stokes drift and not the wave direction itself?** A wave direction says where the waves are heading but not how
far they carry something. Stokes drift is the wave model's answer to both, as a velocity. It usually points the way the
waves are heading: on four dates through the year, 81% of the drift was within 45° of the published mean wave direction
(`VMDR`, checked by `validation/wave_direction.py`). The rest differs because swell from distant storms turns the mean
direction, while short local waves do most of the pushing.

The path is integrated with fourth-order Runge-Kutta on a sphere, with velocities interpolated linearly in space and
time. A bottle stops when it meets the coastline that is drawn on the globe. All bottles share one ocean and one date.

**Uncertainty.** Eddies smaller than the grid are invisible in the data, yet they move bottles. Each of the 100
companions also gets a random eddy that slowly changes direction (a "random flight"). Its typical speed, 0.11 m/s, and
its memory, 1.3 days, were fitted to how the error against real buoys grows with time.

## Does it match reality?

`validation/validate.js` releases simulated bottles where real floating objects were: NOAA
[Global Drifter Program](https://www.aoml.noaa.gov/global-drifter-program/) buoys that have lost their sea anchor and so
ride at the surface. It uses the same code and data files as the page. Buoys are split at random in two halves. One half
is used to fit the model, the other only to test it: 548 buoys, 8,583 separate ten-day drifts, July 2024 to June 2025.

Median distance in km between the simulated bottle and the real buoy:

| After | The buoy moved | Error, currents only | Error, currents + all waves | Error, currents + 40% waves |
|---|---|---|---|---|
| 1 day | 17 | 11 | 11 | **11** |
| 3 days | 44 | 25 | 25 | **24** |
| 5 days | 68 | 36 | 36 | **34** |
| 10 days | 119 | 62 | 62 | **59** |

- **After five to ten days, the error is half** what you get by assuming the buoy stays where it was.
- **Adding all of the wave drift does not help; adding 40% does.** The gain is small but not luck: 1.4 to 4.6 km after
  ten days (95% interval, bootstrap over buoys). A likely reason is that the method behind the wind-driven part of the
  current product was fitted to drifting instruments
  ([Rio et al. 2014](https://data-ww3.ifremer.fr/BIB/Rio_etal_GRL2014.pdf)), which feel waves too, so part of the wave
  push may already be in it. This test cannot prove that.
- **The spread of the companions is about right.** A real buoy should end up among the nearest half of them 50% of the
  time. It did so 49% to 60% of the time, so the spread is slightly cautious.

Two cautions. Because of that link to earlier drifter data, this is not a fully independent test.
And a drifter buoy is not a bottle: one that rides higher in the water would feel more wind.

## Design decisions

- **The ocean is cut into 30° tiles that each hold a full year.** A bottle only needs the water around it, so a visit
  downloads a few tiles instead of the whole ocean. The page needs no server-side code or database.
- **One byte per velocity component, on a square-root scale.** Slow water keeps fine precision and the Gulf Stream
  still fits. `tests/` checks that Python and JavaScript read the format identically.
- **Positions are rounded to 0.1 m every hour, so every browser shows the same journey.** Browsers differ in the last
  digit of a sine, and the ocean amplifies any difference. It is that sensitive: the rounding alone sent one test bottle
  from Florida to the Bahamas instead of Ireland. That is also why each bottle has 100 companions.
- **A slow device shows fewer days per second, not fewer frames.** The physics has a time limit in every frame.
- **The physics does not know about the page.** `engine/` runs unchanged in the browser, the tests and the validation.
- **No framework or build step.** The browser runs the files in `web/js/` as they are written here, with plain WebGL2
  for the globe.

## Limits

- Wind pushing directly on the exposed part of the bottle is not modelled. An empty bottle riding high would drift
  faster downwind than shown.
- Currents are stored as 5-day averages at 0.25° (about 28 km), half the detail of the source, to keep downloads small.
  Tides average out and narrow straits and bays are approximate.
  Within 1° of the shore, missing currents are copied from the nearest cell that has one.
- Accuracy was measured up to ten days. Beyond that, read a path as one plausible journey, not a forecast.
- The data covers July 2024 to June 2025. Longer drifts repeat that year, up to five years.
- A bottle that lands stays there. In reality some wash out again, and many sink.

## Where things are

```
bottle-drift-data.xlsx   the data, for reading
web/                     the page: everything a visitor downloads
  js/engine/             ocean data, physics, place names
  js/render/             the WebGL globe
  js/ui/                 controls and text
  data/                  output of the pipeline
pipeline/                downloads Copernicus data and writes web/data/
validation/              compares the simulator with NOAA drifters
workbook/                writes the Excel file
tests/                   Python and JavaScript tests
```

## Running it on your own computer

The data is included, so the page only needs a local web server. With Python:

```sh
python -m http.server 8000 --directory web
```

Then open http://localhost:8000.

## Rebuilding everything

Needs Python 3.12+, Node 20+ and a [free Copernicus Marine account](https://data.marine.copernicus.eu/register).

```sh
python -m venv .venv && . .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt

copernicusmarine login
python -m pipeline.build          # downloads a year of data; safe to stop and restart
node validation/validate.js       # downloads the buoys, fits and tests
node workbook/journey.js && python -m workbook.build

pytest
node --test tests/
```

`python -m pipeline.build --synthetic` builds an invented ocean that needs no account. The page labels it as a demo.

## Credits

Built by [Renata Putri Henessa](https://renatahenessa.com).

Generated using E.U. Copernicus Marine Service Information; https://doi.org/10.48670/mds-00327,
https://doi.org/10.48670/moi-00022. Coastlines, sea names and towns: Natural Earth (public domain). Drifters: NOAA
Global Drifter Program (CC BY 4.0).
