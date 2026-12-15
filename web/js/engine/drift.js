import { distance, move } from './geo.js';
import { gaussian, seededRandom } from './random.js';
import { Water } from './ocean.js';

export const Status = Object.freeze({
    DRIFTING: 'drifting',
    ASHORE: 'ashore',
    OFF_MAP: 'off-map', // reached water the currents dataset does not cover
});

export const DEFAULTS = Object.freeze({
    startDay: 0,
    maxDays: 5 * 365,
    companions: 100,
    // The page and the validation pass the values fitted to real drifters, from the manifest
    waveShare: 1, // how much of the published wave drift to add to the current
    eddySpeed: 0, // m/s; typical speed of the small eddies the data cannot show
    eddyMemory: 1, // days before those eddies forget their direction
});

const STEP_DAYS = 1 / 24;
const STEP_SECONDS = 3600;
const CHECK_EVERY = 6; // steps between checks that the ocean data around each bottle has arrived
const REACH = 1; // degrees; further than anything drifts between checks
const LOOKAHEAD = 3; // degrees; fetch tiles before they are needed
/** Fourth-order Runge-Kutta: when in the step to look at the water, and how much each look counts. */
const RUNGE_KUTTA = [
    { at: 0, weight: 1 / 6 },
    { at: 0.5, weight: 2 / 6 },
    { at: 0.5, weight: 2 / 6 },
    { at: 1, weight: 1 / 6 },
];
const TRACK_EVERY = { bottle: 6, companion: 24 }; // steps
/**
 * Browsers disagree on the last digit of a sine, and the ocean amplifies any difference until, a year
 * later, the bottle lands elsewhere. Rounding to 0.1 m at every step gives them all the same journey.
 */
const PLACES_PER_DEGREE = 1e6;

/** One floating object and the path it has taken. */
class Floater {
    constructor(lon, lat, trackEvery, eddy = null) {
        this.lon = lon;
        this.lat = lat;
        this.trackEvery = trackEvery;
        this.eddy = eddy; // [east, north] in m/s, or null to follow the mean flow exactly
        this.status = Status.DRIFTING;
        this.travelled = 0; // metres
        this.days = 0;
        this.track = [lon, lat]; // lon, lat, lon, lat, ...
    }

    get drifting() {
        return this.status === Status.DRIFTING;
    }
}

/**
 * A bottle dropped in the ocean, plus companions dropped at the same spot that are also pushed by
 * random small eddies. The bottle shows the mean path; the companions show how certain it is.
 *
 * An eddy keeps some of its direction from hour to hour (a first-order autoregressive process, the
 * usual "random flight" model for drifters), so companions wander smoothly instead of jittering.
 */
export class Drift {
    #ocean;
    #coast;
    #options;
    #random;
    #eddyPersistence;
    #steps = 0;
    #velocity = new Float64Array(4);
    #point = new Float64Array(2);
    #shift = new Float64Array(2);

    constructor(ocean, coast, lon, lat, options = {}) {
        this.#ocean = ocean;
        this.#coast = coast;
        this.#options = { ...DEFAULTS, ...options };
        // Seeded by the position, so the same drop always gives the same result
        this.#random = seededRandom(`${lon.toFixed(3)},${lat.toFixed(3)}`);
        const { companions, eddySpeed, eddyMemory } = this.#options;
        this.#eddyPersistence = Math.exp(-STEP_DAYS / eddyMemory);
        this.bottle = new Floater(lon, lat, TRACK_EVERY.bottle);
        this.companions = Array.from({ length: companions }, () => {
            const eddy = [eddySpeed * gaussian(this.#random), eddySpeed * gaussian(this.#random)];
            return new Floater(lon, lat, TRACK_EVERY.companion, eddy);
        });
    }

    /** Days since the drop. */
    get days() {
        return this.#steps * STEP_DAYS;
    }

    /** Day of the data year on which it was dropped. */
    get startDay() {
        return this.#options.startDay;
    }

    /** Day of the data year, for looking up the ocean. */
    get oceanDay() {
        return this.startDay + this.days;
    }

    get finished() {
        return !this.bottle.drifting || this.days >= this.#options.maxDays;
    }

    /**
     * Runs the simulation up to `days` after the drop.
     * @returns false if it stopped early because ocean data is still downloading.
     */
    advanceTo(days) {
        while (!this.finished && this.days + STEP_DAYS <= days) {
            if (this.#steps % CHECK_EVERY === 0 && !this.#isReady()) return false;
            this.#step(this.bottle);
            for (const companion of this.companions) this.#step(companion);
            this.#steps++;
        }
        return true;
    }

    /** Velocity the current and the waves give the bottle, or null if unknown. */
    forces() {
        const status = this.#ocean.sample(this.#velocity, this.bottle.lon, this.bottle.lat, this.oceanDay);
        if (status !== Water.OPEN) return null;
        const [currentEast, currentNorth, waveEast, waveNorth] = this.#velocity;
        const { waveShare } = this.#options;
        return { current: [currentEast, currentNorth], waves: [waveEast * waveShare, waveNorth * waveShare] };
    }

    #isReady() {
        let ready = true;
        for (const floater of [this.bottle, ...this.companions]) {
            if (!floater.drifting) continue;
            this.#ocean.prepare(floater.lon, floater.lat, LOOKAHEAD);
            ready = this.#ocean.prepare(floater.lon, floater.lat, REACH) && ready;
        }
        return ready;
    }

    #step(floater) {
        if (!floater.drifting) return;
        const { lon, lat } = floater;
        if (!this.#findShift(lon, lat)) {
            this.#stop(floater, Status.OFF_MAP);
            return;
        }
        let east = this.#shift[0];
        let north = this.#shift[1];
        if (floater.eddy) {
            this.#evolve(floater.eddy);
            east += floater.eddy[0] * STEP_SECONDS;
            north += floater.eddy[1] * STEP_SECONDS;
        }
        move(this.#point, lon, lat, east, north);
        floater.lon = Math.round(this.#point[0] * PLACES_PER_DEGREE) / PLACES_PER_DEGREE;
        floater.lat = Math.round(this.#point[1] * PLACES_PER_DEGREE) / PLACES_PER_DEGREE;
        floater.travelled += distance(lon, lat, floater.lon, floater.lat);
        floater.days = this.days + STEP_DAYS;

        if (this.#coast.isLand(floater.lon, floater.lat)) this.#stop(floater, Status.ASHORE);
        else if ((this.#steps + 1) % floater.trackEvery === 0) floater.track.push(floater.lon, floater.lat);
    }

    /** Keeps most of the eddy's velocity and replaces the rest at random, so its strength is steady. */
    #evolve(eddy) {
        const fresh = this.#options.eddySpeed * Math.sqrt(1 - this.#eddyPersistence ** 2);
        eddy[0] = eddy[0] * this.#eddyPersistence + fresh * gaussian(this.#random);
        eddy[1] = eddy[1] * this.#eddyPersistence + fresh * gaussian(this.#random);
    }

    #stop(floater, status) {
        floater.status = status;
        floater.track.push(floater.lon, floater.lat);
    }

    /**
     * Works out how far the water carries something in one step, in metres east and north, and
     * leaves it in this.#shift. Runs hundreds of thousands of times a second, so it creates nothing.
     * @returns false outside the data
     */
    #findShift(lon, lat) {
        const { waveShare } = this.#options;
        const velocity = this.#velocity;
        const point = this.#point;
        const day = this.oceanDay;
        let east = 0;
        let north = 0;
        this.#shift.fill(0);
        for (const { at, weight } of RUNGE_KUTTA) {
            // Look where the previous look's velocity would have taken it by then
            const seconds = at * STEP_SECONDS;
            move(point, lon, lat, east * seconds, north * seconds);
            if (this.#ocean.sample(velocity, point[0], point[1], day + at * STEP_DAYS) !== Water.OPEN) return false;
            east = velocity[0] + waveShare * velocity[2];
            north = velocity[1] + waveShare * velocity[3];
            this.#shift[0] += weight * east * STEP_SECONDS;
            this.#shift[1] += weight * north * STEP_SECONDS;
        }
        return true;
    }
}
