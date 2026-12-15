/** The statistics behind the calibration. */

import { distance } from '../web/js/engine/geo.js';

const DAY = 86_400;

export function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
}

/**
 * 95% interval for how much `after` lowers the median error compared with `before`. Whole drifters
 * are resampled, because windows from the same drifter are not independent.
 *
 * @param byDrifter [[{ before, after }, ...], ...]
 */
export function medianGainInterval(byDrifter, random, rounds = 1000) {
    const gains = Array.from({ length: rounds }, () => {
        const sample = byDrifter.flatMap(() => byDrifter[Math.floor(random() * byDrifter.length)]);
        return median(sample.map(({ before }) => before)) - median(sample.map(({ after }) => after));
    }).sort((a, b) => a - b);
    return [gains[Math.floor(rounds * 0.025)], gains[Math.floor(rounds * 0.975)]];
}

/** Metres east and north from one place to another nearby. */
export function offset(from, to) {
    const signed = (a, b, metres) => (b >= a ? metres : -metres);
    const lon = from.lon + ((((to.lon - from.lon) % 360) + 540) % 360) - 180;
    return [
        signed(from.lon, lon, distance(from.lon, from.lat, lon, from.lat)),
        signed(from.lat, to.lat, distance(from.lon, from.lat, from.lon, to.lat)),
    ];
}

/**
 * Least-squares share of the wave drift that best explains where drifters ended up, given where
 * the simulation ended with none and with all of it.
 */
export function fitWaveShare(pairs) {
    let explained = 0;
    let possible = 0;
    for (const { drifter, none, full } of pairs) {
        for (const axis of [0, 1]) {
            const wave = full[axis] - none[axis];
            explained += (drifter[axis] - none[axis]) * wave;
            possible += wave * wave;
        }
    }
    return Number((explained / possible).toFixed(2));
}

/**
 * Speed and memory of the missing eddies, from how the typical error grows with time. For a random
 * flight the mean squared distance is 4 s2 m2 (t/m - 1 + exp(-t/m)), from Taylor (1921), and half
 * of a two-dimensional normal cloud lies within sqrt(ln 2) of the root mean square.
 */
export function fitEddies(leads, medianErrors) {
    let best = { misfit: Infinity };
    for (let memory = 0.1; memory <= 15; memory += 0.05) {
        const shape = leads.map((t) => Math.sqrt(Math.LN2 * 4 * (t / memory - 1 + Math.exp(-t / memory))) * memory * DAY);
        // The best speed for this memory is the geometric mean ratio; what is left over is the misfit
        const ratios = shape.map((s, i) => Math.log(medianErrors[i] / s));
        const mean = ratios.reduce((a, b) => a + b) / ratios.length;
        const misfit = ratios.reduce((sum, r) => sum + (r - mean) ** 2, 0);
        if (misfit < best.misfit) best = { misfit, eddySpeed: Math.exp(mean), eddyMemory: memory };
    }
    return { eddySpeed: Number(best.eddySpeed.toFixed(3)), eddyMemory: Number(best.eddyMemory.toFixed(1)) };
}
