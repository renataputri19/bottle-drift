import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { speedTable, undelta, unpack } from '../web/js/engine/codec.js';
import { Drift, Status } from '../web/js/engine/drift.js';
import { bearing, compassPoint, distance, middle, move, reach, wrapLongitude } from '../web/js/engine/geo.js';
import { Water } from '../web/js/engine/ocean.js';
import { gaussian, seededRandom } from '../web/js/engine/random.js';
import { fakeCoast, fakeOcean } from './fake-ocean.js';

const KM = 1000;
const near = (actual, expected, tolerance, message) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ''} expected ${expected} ± ${tolerance}, got ${actual}`);

/** Advances as the page does: run, wait for tiles, continue. */
async function run(drift, ocean, days) {
    while (!drift.advanceTo(days)) await ocean.settled();
    return drift;
}

async function sampled(ocean, lon, lat, day) {
    const out = [];
    ocean.prepare(lon, lat, 0.5);
    await ocean.settled();
    return { status: ocean.sample(out, lon, lat, day), velocity: out };
}

test('geography: movement is correct at the equator, the dateline and the pole', () => {
    const [lon, lat] = move([], 0, 0, 111_195, 0);
    near(lon, 1, 1e-4);
    near(lat, 0, 1e-9);

    near(move([], 179.9, 10, 50 * KM, 0)[0], -179.64, 0.01, 'crosses the dateline');

    const overPole = move([], 0, 89.9, 0, 30 * KM);
    near(Math.abs(overPole[0]), 180, 1e-6, 'comes down the far side');
    near(overPole[1], 89.83, 0.01);

    near(distance(0, 0, 0, 90), 10_007.5 * KM, KM);
    assert.equal(wrapLongitude(540), -180);
    assert.equal(compassPoint(bearing(-1, -1)), 'SW');
    assert.equal(compassPoint(bearing(-0.01, 1)), 'N');
});

test('geography: the middle of a group of places, across the dateline too', () => {
    const places = [[170, 0], [-170, 0]];
    const [lon, lat] = middle(places);
    near(Math.abs(lon), 180, 1e-9);
    near(lat, 0, 1e-9);
    near(reach([lon, lat], places), (10 * Math.PI) / 180, 1e-9);
    assert.equal(reach([5, 5], [[5, 5]]), 0);
});

test('random numbers repeat for the same seed and are normally distributed', () => {
    const sequence = (seed) => Array.from({ length: 5 }, seededRandom(seed));
    assert.deepEqual(sequence('a'), sequence('a'));
    assert.notDeepEqual(sequence('a'), sequence('b'));

    const random = seededRandom('normal');
    const values = Array.from({ length: 20_000 }, () => gaussian(random));
    near(values.reduce((a, b) => a + b) / values.length, 0, 0.03, 'mean');
    near(values.reduce((a, b) => a + b * b, 0) / values.length, 1, 0.04, 'variance');
});

test('codec: the browser reads exactly what the Python pipeline writes', async () => {
    const folder = new URL('./fixtures/', import.meta.url);
    const { rowLength, maxSpeed, speeds } = JSON.parse(await readFile(new URL('codec.json', folder)));
    const file = await readFile(new URL('codec.bin', folder));
    const bytes = undelta(await unpack(file), rowLength);
    const table = speedTable(maxSpeed);
    assert.equal(bytes.length, speeds.length);
    bytes.forEach((byte, i) => near(table[byte], speeds[i], 1e-6));
});

test('codec: data already decompressed by the server is accepted as is', async () => {
    assert.deepEqual([...(await unpack(Uint8Array.of(1, 2, 3).buffer))], [1, 2, 3]);
});

test('ocean: keeps currents and waves apart and interpolates between cells', async () => {
    const ocean = fakeOcean({ currents: (lon) => [lon / 100, 0.5], waves: () => [0.1, -0.2] });
    const { status, velocity } = await sampled(ocean, 12.3, 45.6, 3);
    assert.equal(status, Water.OPEN);
    near(velocity[0], 0.123, 0.004);
    near(velocity[1], 0.5, 0.01);
    near(velocity[2], 0.1, 0.002);
    near(velocity[3], -0.2, 0.003);
});

test('ocean: has no seams between tiles or at the dateline', async () => {
    const ocean = fakeOcean({ currents: (lon, lat) => [Math.cos((lon * Math.PI) / 180), lat / 90] });
    for (const [a, b, lat] of [[29.999, 30.001, 12], [179.999, -179.999, 30.001], [60, 60, 29.999]]) {
        const left = await sampled(ocean, a, lat, 7);
        const right = await sampled(ocean, b, lat, 7);
        near(left.velocity[0], right.velocity[0], 1e-3);
        near(left.velocity[1], right.velocity[1], 1e-3);
    }
});

test('ocean: blends 5-day means around their midpoints and repeats the year', async () => {
    const ocean = fakeOcean({ currents: (_lon, _lat, frame) => [frame === 1 ? 1 : 0, 0] });
    const eastward = async (day) => (await sampled(ocean, 0.5, 0.5, day)).velocity[0];
    near(await eastward(7.5), 1, 0.02, 'middle of frame 1');
    near(await eastward(5), 0.5, 0.01, 'halfway between frames 0 and 1');
    near(await eastward(7.5 + ocean.period), 1, 0.02, 'one period later');
    near(await eastward(0), 0, 1e-6, 'between the last and first frames');
});

test('ocean: each tile is fetched once, and a failed download can be retried', async () => {
    const paths = [];
    let online = true;
    const ocean = fakeOcean({
        onFetch: (path) => {
            paths.push(path);
            if (!online) throw new Error('offline');
        },
    });
    ocean.prepare(15, 15, 1);
    ocean.prepare(15, 15, 1);
    await ocean.settled();
    assert.deepEqual(paths, ['tiles/42.bin']);

    online = false;
    ocean.prepare(45, 15, 1);
    await assert.rejects(ocean.settled(), /offline/);
    online = true;
    ocean.retry();
    ocean.prepare(45, 15, 1);
    await ocean.settled();
    assert.ok(ocean.prepare(45, 15, 1));
});

test('drift: a steady current carries the bottle the right distance', async () => {
    const ocean = fakeOcean({ currents: () => [0.5, 0] });
    const drift = await run(new Drift(ocean, fakeCoast(), 175, 0, { companions: 0 }), ocean, 30);
    const expected = 0.5 * 30 * 86_400;
    near(drift.bottle.travelled, expected, expected * 0.01);
    near(drift.bottle.lon, wrapLongitude(175 + expected / 111_195), 0.15);
});

test('drift: an eddy brings the bottle back to where it started', async () => {
    // Solid rotation about 0N 0E with a 20-day period. Euler steps would spiral outwards.
    const spin = (2 * Math.PI * 111_195) / (20 * 86_400);
    const ocean = fakeOcean({ currents: (lon, lat) => [-lat * spin, lon * spin] });
    const drift = await run(new Drift(ocean, fakeCoast(), 2, 0, { companions: 0 }), ocean, 20);
    near(distance(drift.bottle.lon, drift.bottle.lat, 2, 0), 0, 10 * KM);
    near(drift.bottle.travelled, 2 * Math.PI * 2 * 111.195 * KM, 20 * KM);
});

test('drift: the chosen share of the wave drift is added to the current', async () => {
    const ocean = fakeOcean({ currents: () => [0.2, 0], waves: () => [0, 0.1] });
    for (const waveShare of [0, 0.5, 1]) {
        const drift = await run(new Drift(ocean, fakeCoast(), 0, 0, { companions: 0, waveShare }), ocean, 10);
        near(drift.bottle.lat, (waveShare * 0.1 * 864_000) / 111_195, 0.02);
        near(drift.forces().waves[1], waveShare * 0.1, 0.002);
    }
});

test('drift: the bottle stops when it reaches land', async () => {
    const ocean = fakeOcean({ currents: () => [1, 0] });
    const coast = fakeCoast((lon) => lon > 5 && lon < 20);
    const { bottle, finished } = await run(new Drift(ocean, coast, 3, 0, { companions: 5 }), ocean, 60);
    assert.ok(finished);
    assert.equal(bottle.status, Status.ASHORE);
    near(bottle.lon, 5, 0.2);
    near(bottle.days, (2 * 111_195) / 86_400, 0.3);
    assert.deepEqual(bottle.track.slice(-2), [bottle.lon, bottle.lat]);
});

test('drift: the bottle stops where the dataset ends', async () => {
    const ocean = fakeOcean({ currents: () => [1, 0], covered: (lon) => lon < 5 });
    const { bottle } = await run(new Drift(ocean, fakeCoast(), 3, 0, { companions: 0 }), ocean, 60);
    assert.equal(bottle.status, Status.OFF_MAP);
});

test('drift: companions spread at the rate random-flight theory predicts', async () => {
    const ocean = fakeOcean();
    const [eddySpeed, eddyMemory] = [0.1, 2];
    const drift = new Drift(ocean, fakeCoast(), 0, 0, { companions: 500, eddySpeed, eddyMemory });
    for (const day of [0.5, 4, 30]) {
        await run(drift, ocean, day + 1e-6);
        const squares = drift.companions.map((c) => distance(0, 0, c.lon, c.lat) ** 2);
        const spread = Math.sqrt(squares.reduce((a, b) => a + b) / squares.length);
        // Taylor (1921): nearly straight lines at first, ordinary diffusion in the end
        const age = day / eddyMemory;
        const theory = 2 * eddySpeed * eddyMemory * 86_400 * Math.sqrt(age - 1 + Math.exp(-age));
        near(spread, theory, theory * 0.08, `day ${day}`);
    }
    assert.equal(drift.bottle.travelled, 0, 'the bottle itself follows the mean flow');
});

test('drift: the same drop always gives the same result, in any number of steps', async () => {
    const drop = async (stops) => {
        const ocean = fakeOcean({ currents: (lon, lat) => [0.3 * Math.sin(lat), 0.3 * Math.cos(lon)] });
        const drift = new Drift(ocean, fakeCoast(), 10, 10, { companions: 10, eddySpeed: 0.1 });
        for (const day of stops) await run(drift, ocean, day);
        return [drift.bottle, ...drift.companions].map(({ lon, lat }) => [lon, lat]);
    };
    assert.deepEqual(await drop([20]), await drop([0.5, 3, 7.7, 20]));
});

test('drift: the last digit of a calculation, where browsers differ, does not change the journey', async () => {
    const journey = async (error) => {
        const ocean = fakeOcean({ currents: (lon, lat) => [0.5 * Math.sin(lat), 0.5 * Math.cos(lon)] });
        const drift = new Drift(ocean, fakeCoast(), 10 + error, 10 - error, { companions: 3, eddySpeed: 0.1 });
        await run(drift, ocean, 60);
        return [drift.bottle, ...drift.companions].map(({ lon, lat }) => [lon, lat]);
    };
    assert.deepEqual(await journey(1e-12), await journey(0));
});

test('drift: a bottle dropped later feels the ocean of that later day', async () => {
    const ocean = fakeOcean({ currents: (_lon, _lat, frame) => [frame === 2 ? 0.5 : 0, 0] });
    const [early, late] = [0, 11].map((startDay) => new Drift(ocean, fakeCoast(), 0, 0, { companions: 0, startDay }));
    await run(early, ocean, 3);
    await run(late, ocean, 3);
    assert.equal(early.bottle.travelled, 0, 'the current has not started yet');
    assert.ok(late.bottle.travelled > 100 * KM, 'the current is at its strongest');
    assert.equal(late.oceanDay, 14);
});

test('drift: survives a trip over the North Pole', async () => {
    const ocean = fakeOcean({ currents: () => [0, 0.5] });
    const drift = await run(new Drift(ocean, fakeCoast(), 40, 89, { companions: 3, eddySpeed: 0.1 }), ocean, 10);
    assert.ok([drift.bottle, ...drift.companions].every((f) => Number.isFinite(f.lon) && Math.abs(f.lat) <= 90));
});
