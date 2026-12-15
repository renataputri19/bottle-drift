/**
 * Writes one bottle's journey, day by day, for the Excel workbook.
 *
 *     node workbook/journey.js
 *
 * It uses the engine and data files of the web page, so it is the journey the page shows for the
 * link #-9,115: dropped south of Bali, it crosses the Indian Ocean to Madagascar.
 */

import { readFile, writeFile } from 'node:fs/promises';

import { Coast } from '../web/js/engine/coast.js';
import { Drift } from '../web/js/engine/drift.js';
import { Ocean } from '../web/js/engine/ocean.js';

const DROP = { lat: -9, lon: 115 };
const DATA = new URL('../web/data/', import.meta.url);
const OUTPUT = new URL('./journey.csv', import.meta.url);

const fetchBytes = async (path) => {
    const file = await readFile(new URL(path, DATA));
    return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
};

const manifest = JSON.parse(await readFile(new URL('manifest.json', DATA), 'utf8'));
const ocean = new Ocean(manifest, fetchBytes);
const coast = await Coast.load(manifest.coast, fetchBytes);
const { waveShare } = manifest.calibration;
const drift = new Drift(ocean, coast, DROP.lon, DROP.lat, { waveShare, companions: 0 });

ocean.prepare(DROP.lon, DROP.lat, 1);
await ocean.settled();

const rows = [['day', 'lat', 'lon', 'travelled_km', 'current_east', 'current_north', 'wave_east', 'wave_north']];
for (let day = 0; ; day++) {
    while (!drift.advanceTo(day + 1e-6)) await ocean.settled();
    const { bottle } = drift;
    const water = [];
    ocean.sample(water, bottle.lon, bottle.lat, drift.oceanDay); // the whole wave drift, before taking a share
    rows.push([
        drift.days.toFixed(2),
        bottle.lat.toFixed(3),
        bottle.lon.toFixed(3),
        (bottle.travelled / 1000).toFixed(1),
        ...water.map((speed) => speed.toFixed(3)),
    ]);
    if (drift.finished) break;
}
await writeFile(OUTPUT, `${rows.map((row) => row.join(',')).join('\n')}\n`);
console.log(`${rows.length - 1} rows, ${drift.bottle.status} at ${drift.bottle.lat.toFixed(2)}, ${drift.bottle.lon.toFixed(2)}`);
