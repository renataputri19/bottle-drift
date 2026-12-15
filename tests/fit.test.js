import assert from 'node:assert/strict';
import { test } from 'node:test';

import { seededRandom } from '../web/js/engine/random.js';
import { fitEddies, fitWaveShare, median, medianGainInterval, offset } from '../validation/fit.js';

test('fit: recovers the wave share that made the data', () => {
    const pairs = [[3, 4], [-2, 1], [0, -5]].map(([east, north]) => ({
        none: [10, 20],
        full: [10 + east, 20 + north],
        drifter: [10 + 0.4 * east, 20 + 0.4 * north],
    }));
    assert.equal(fitWaveShare(pairs), 0.4);
});

test('fit: recovers the eddies that made the errors', () => {
    const [speed, memory] = [0.15, 2];
    const leads = [1, 3, 5, 10];
    const errors = leads.map((t) => {
        const age = t / memory;
        return Math.sqrt(Math.LN2) * 2 * speed * memory * 86_400 * Math.sqrt(age - 1 + Math.exp(-age));
    });
    assert.deepEqual(fitEddies(leads, errors), { eddySpeed: 0.15, eddyMemory: 2 });
});

test('fit: offsets are signed and cross the dateline', () => {
    const [east, north] = offset({ lon: 179.5, lat: 0 }, { lon: -179.5, lat: -1 });
    assert.ok(Math.abs(east - 111_195) < 10 && Math.abs(north + 111_195) < 10);
    assert.equal(median([5, 1, 3]), 3);
});

test('fit: the interval contains a real gain and excludes zero, and straddles zero for noise', () => {
    const random = seededRandom('gain');
    const drifters = (gain) =>
        Array.from({ length: 200 }, () =>
            Array.from({ length: 10 }, () => ({ before: 60 + 20 * random(), after: 60 - gain + 20 * random() })),
        );
    const [low, high] = medianGainInterval(drifters(5), seededRandom('a'));
    assert.ok(low > 0 && low < 5 && high > 5 && high < 10);
    const [none, some] = medianGainInterval(drifters(0), seededRandom('b'));
    assert.ok(none < 0.5 && some > -0.5 && some - none < 3);
});
