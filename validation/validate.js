/**
 * How far does a simulated bottle end up from a real floating object?
 *
 *     node validation/validate.js
 *
 * Simulated bottles are released where NOAA surface drifters were, with the same engine and data
 * files the web page uses, and compared with where the drifters went. Drifters are split in two:
 * one half fits the calibration in pipeline/config.py, the other half measures how good it is.
 */

import { readFile, writeFile } from 'node:fs/promises';

import { Coast } from '../web/js/engine/coast.js';
import { Drift } from '../web/js/engine/drift.js';
import { distance } from '../web/js/engine/geo.js';
import { Ocean } from '../web/js/engine/ocean.js';
import { seededRandom } from '../web/js/engine/random.js';
import { undroguedDrifters } from './drifters.js';
import { fitEddies, fitWaveShare, median, medianGainInterval, offset } from './fit.js';

const DATA = new URL('../web/data/', import.meta.url);
const RESULTS = new URL('./results.json', import.meta.url);
const EVERY_TEST = new URL('./tests.csv', import.meta.url);
const WINDOW = 10; // days; windows never overlap, so each is a separate test
const LEADS = [1, 3, 5, 10];
const CLOUD_EVERY = 5; // the slow check with companions uses every fifth window
const DAY = 86_400_000;

const fetchBytes = async (path) => {
    const file = await readFile(new URL(path, DATA));
    return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
};

const manifest = JSON.parse(await readFile(new URL('manifest.json', DATA), 'utf8'));
if (manifest.synthetic) {
    console.error('The data files hold an invented ocean. Run `python -m pipeline.build` first.');
    process.exit(1);
}
const ocean = new Ocean(manifest, fetchBytes);
const coast = await Coast.load(manifest.coast, fetchBytes);
const { calibration } = manifest;

const windows = cutWindows(await undroguedDrifters(manifest.start, ocean.period));
// Split by drifter, not by window, so no drifter is in both halves
const isTuning = ({ id }) => seededRandom(id)() < 0.5;
const tuning = windows.filter(isTuning);
const testing = windows.filter((window) => !isTuning(window));

const suggested = await calibrate(tuning);
console.log('In use:   ', calibration);
console.log('Suggested:', suggested);

const { leads, drifters, scored, waveGainKm, table } = await score(testing);
const results = {
    period: { start: manifest.start, days: ocean.period },
    calibration,
    suggested,
    tested: { drifters, windows: testing.length, scored },
    leads,
    waveGainKm, // 95% interval at the longest lead
};
await writeFile(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
await writeFile(EVERY_TEST, `${table.map((row) => row.join(',')).join('\n')}\n`);
console.log(results.tested);
console.table(leads);
console.log(`Adding the calibrated waves lowers the error after ${WINDOW} days by ${waveGainKm.join(' to ')} km (95% interval)`);

/** Stretches of WINDOW consecutive daily positions. */
function cutWindows(tracks) {
    const windows = [];
    for (const [id, track] of tracks) {
        for (let i = 0; i + WINDOW < track.length; ) {
            const positions = track.slice(i, i + WINDOW + 1);
            const gap = positions.findIndex((p, j) => Math.abs(p.day - positions[0].day - j) > 0.01);
            if (gap === -1) windows.push({ id, positions });
            i += gap === -1 ? WINDOW : gap;
        }
    }
    return windows;
}

async function calibrate(windows) {
    const pairs = [];
    for (const { positions } of windows) {
        const [none, full] = [await simulate(positions, { waveShare: 0 }), await simulate(positions, { waveShare: 1 })];
        if (none && full) {
            const [start, end] = [positions[0], positions.at(-1)];
            pairs.push({ drifter: offset(start, end), none: offset(start, none.at(-1)), full: offset(start, full.at(-1)) });
        }
    }
    const waveShare = fitWaveShare(pairs);

    const errors = LEADS.map(() => []);
    for (const { positions } of windows) {
        const path = await simulate(positions, { waveShare });
        path?.forEach((place, i) => errors[i].push(apart(place, positions[LEADS[i]])));
    }
    return { waveShare, ...fitEddies(LEADS, errors.map(median)) };
}

async function score(windows) {
    const models = {
        currentsOnly: { waveShare: 0 },
        allWaves: { waveShare: 1 },
        calibrated: { waveShare: calibration.waveShare },
    };
    const rows = LEADS.map(() => ({ stayPut: [], currentsOnly: [], allWaves: [], calibrated: [], insideCloud: [] }));
    const byDrifter = new Map();
    const columns = ['moved', 'error_currents_only', 'error_all_waves', 'error_calibrated'];
    const table = [['buoy', 'date', 'lat', 'lon', ...LEADS.flatMap((lead) => columns.map((name) => `${name}_${lead}d_km`))]];
    for (const [index, { id, positions }] of windows.entries()) {
        const paths = {};
        for (const [name, options] of Object.entries(models)) paths[name] = await simulate(positions, options);
        if (Object.values(paths).includes(null)) continue; // only compare windows every model finished
        for (const [i, lead] of LEADS.entries()) {
            rows[i].stayPut.push(apart(positions[0], positions[lead]));
            for (const name of Object.keys(models)) rows[i][name].push(apart(paths[name][i], positions[lead]));
        }
        const [{ day, lat, lon }] = positions;
        const date = new Date(Date.parse(manifest.start) + day * DAY).toISOString().slice(0, 10);
        const distances = rows.flatMap((row) => ['stayPut', ...Object.keys(models)].map((name) => row[name].at(-1)));
        table.push([id, date, lat, lon, ...distances.map((metres) => (metres / 1000).toFixed(3))]);

        const pair = { before: rows.at(-1).currentsOnly.at(-1), after: rows.at(-1).calibrated.at(-1) };
        byDrifter.set(id, [...(byDrifter.get(id) ?? []), pair]);
        if (index % CLOUD_EVERY === 0) {
            const inside = await insideCloud(positions);
            inside?.forEach((value, i) => rows[i].insideCloud.push(value));
        }
    }
    const km = (metres) => Math.round(median(metres) / 1000);
    const interval = medianGainInterval([...byDrifter.values()], seededRandom('bootstrap'));
    return {
        table,
        drifters: byDrifter.size,
        scored: rows[0].calibrated.length,
        waveGainKm: interval.map((metres) => Number((metres / 1000).toFixed(1))),
        leads: rows.map((row, i) => ({
            days: LEADS[i],
            drifterMovedKm: km(row.stayPut),
            errorCurrentsOnlyKm: km(row.currentsOnly),
            errorAllWavesKm: km(row.allWaves),
            errorCalibratedKm: km(row.calibrated),
            insideHalfOfCompanions: `${Math.round((100 * row.insideCloud.filter(Boolean).length) / row.insideCloud.length)}%`,
        })),
    };
}

/** The bottle's place at each lead time, or null if it landed or left the data on the way. */
async function simulate(positions, options) {
    const drift = release(positions, { ...options, companions: 0 });
    const places = [];
    for (const lead of LEADS) {
        await advance(drift, lead);
        if (!drift.bottle.drifting) return null;
        places.push({ lon: drift.bottle.lon, lat: drift.bottle.lat });
    }
    return places;
}

/**
 * Whether the drifter was closer to the bottle than half of the companions were. If the companions
 * show the uncertainty honestly, that is true half of the time.
 */
async function insideCloud(positions) {
    const drift = release(positions, { ...calibration, companions: 50 });
    const inside = [];
    for (const lead of LEADS) {
        await advance(drift, lead);
        if (!drift.bottle.drifting) return null;
        inside.push(apart(drift.bottle, positions[lead]) < median(drift.companions.map((c) => apart(drift.bottle, c))));
    }
    return inside;
}

function release([{ lon, lat, day }], options) {
    return new Drift(ocean, coast, lon, lat, { ...options, startDay: day });
}

async function advance(drift, days) {
    while (!drift.advanceTo(days + 1e-6)) await ocean.settled();
}

function apart(a, b) {
    return distance(a.lon, a.lat, b.lon, b.lat);
}
