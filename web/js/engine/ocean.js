import { speedTable, undelta, unpack } from './codec.js';
import { wrapLongitude } from './geo.js';

export const Water = Object.freeze({ OPEN: 'open', NO_DATA: 'no-data', LOADING: 'loading' });

const RADIANS = Math.PI / 180;

/**
 * Currents and wave drift for any place and day, interpolated from tiles that are downloaded
 * the first time something drifts near them.
 */
export class Ocean {
    #manifest;
    #fetchBytes;
    #available;
    #tiles = new Map();
    #pending = new Map();
    #currents;
    #waves;

    /**
     * @param manifest   parsed data/manifest.json
     * @param fetchBytes (path) => Promise<ArrayBuffer>, so the engine also runs outside a browser
     */
    constructor(manifest, fetchBytes) {
        this.#manifest = manifest;
        this.#fetchBytes = fetchBytes;
        this.#available = new Set(manifest.tiles);
        this.#currents = new TileLayer(manifest, manifest.currents);
        this.#waves = new TileLayer(manifest, manifest.waves);
        this.error = null;
    }

    /** Days covered by the data before it repeats. */
    get period() {
        return this.#manifest.frames * this.#manifest.frameDays;
    }

    /**
     * Starts downloading every tile within `margin` degrees.
     * @returns true once all of them are ready.
     */
    prepare(lon, lat, margin) {
        // Meridians converge, so the same distance spans more longitude near the poles
        const lonMargin = Math.min(180, margin / Math.max(0.01, Math.cos(lat * RADIANS)));
        const step = this.#manifest.tileDegrees;
        let ready = true;
        for (let dLat = -margin; ; dLat = Math.min(margin, dLat + step)) {
            for (let dLon = -lonMargin; ; dLon = Math.min(lonMargin, dLon + step)) {
                const tile = this.#tileIndex(lon + dLon, lat + dLat);
                if (this.#available.has(tile) && !this.#tiles.has(tile)) {
                    this.#load(tile);
                    ready = false;
                }
                if (dLon >= lonMargin) break;
            }
            if (dLat >= margin) break;
        }
        return ready;
    }

    /** Resolves when everything `prepare` asked for has arrived; rejects if a download failed. */
    async settled() {
        while (this.#pending.size > 0) await Promise.all(this.#pending.values());
        if (this.error) throw this.error;
    }

    /** Lets failed downloads be attempted again. */
    retry() {
        this.error = null;
    }

    /**
     * Writes [current east, current north, wave east, wave north] in m/s.
     * @returns one of Water
     */
    sample(out, lon, lat, day) {
        const index = this.#tileIndex(lon, lat);
        const tile = this.#tiles.get(index);
        if (!tile) return this.#available.has(index) ? Water.LOADING : Water.NO_DATA;

        const { frames, frameDays, tileDegrees } = this.#manifest;
        const columns = 360 / tileDegrees;
        const x = wrapLongitude(lon) + 180 - (index % columns) * tileDegrees;
        const y = lat + 90 - Math.floor(index / columns) * tileDegrees;
        if (!this.#currents.isCovered(tile.mask, x, y)) return Water.NO_DATA;

        // Each frame is a mean, so it is exact at its midpoint. The year wraps around.
        const time = (((day / frameDays - 0.5) % frames) + frames) % frames;
        this.#currents.sample(out, 0, tile.currents, x, y, time);
        this.#waves.sample(out, 2, tile.waves, x, y, time);
        return Water.OPEN;
    }

    #tileIndex(lon, lat) {
        const size = this.#manifest.tileDegrees;
        const row = Math.floor((Math.max(-90, Math.min(89.999, lat)) + 90) / size);
        return row * (360 / size) + Math.floor((wrapLongitude(lon) + 180) / size);
    }

    #load(index) {
        if (this.#pending.has(index) || this.error) return;
        const download = this.#fetchBytes(`tiles/${index}.bin`)
            .then(unpack)
            .then((bytes) => this.#tiles.set(index, this.#parse(bytes)))
            .catch((error) => {
                this.error = error;
            })
            .finally(() => this.#pending.delete(index));
        this.#pending.set(index, download);
    }

    #parse(bytes) {
        const maskEnd = this.#currents.width ** 2;
        const currentsEnd = maskEnd + this.#currents.byteLength;
        const wavesEnd = currentsEnd + this.#waves.byteLength;
        if (bytes.length !== wavesEnd) throw new Error('An ocean data file has an unexpected size');
        return {
            mask: bytes.subarray(0, maskEnd),
            currents: undelta(bytes.subarray(maskEnd, currentsEnd), this.#currents.width),
            waves: undelta(bytes.subarray(currentsEnd, wavesEnd), this.#waves.width),
        };
    }
}

/** Bilinear-in-space, linear-in-time lookup in one tile's [frame, component, row, column] bytes. */
class TileLayer {
    #cellsPerDegree;
    #pad;
    #frames;
    #speeds;

    constructor({ tileDegrees, tilePad, frames }, { cellsPerDegree, maxSpeed }) {
        this.#cellsPerDegree = cellsPerDegree;
        this.#pad = tilePad;
        this.#frames = frames;
        this.#speeds = speedTable(maxSpeed);
        this.width = tileDegrees * cellsPerDegree + 2 * tilePad;
        this.byteLength = frames * 2 * this.width ** 2;
    }

    /** x and y are degrees from the tile's south-west corner. */
    isCovered(mask, x, y) {
        const column = Math.floor(x * this.#cellsPerDegree) + this.#pad;
        const row = Math.floor(y * this.#cellsPerDegree) + this.#pad;
        return mask[row * this.width + column] === 1;
    }

    sample(out, offset, bytes, x, y, time) {
        const column = x * this.#cellsPerDegree - 0.5 + this.#pad;
        const row = y * this.#cellsPerDegree - 0.5 + this.#pad;
        const left = Math.floor(column);
        const bottom = Math.floor(row);
        const fx = column - left;
        const fy = row - bottom;

        const before = Math.floor(time);
        const after = (before + 1) % this.#frames;
        const ft = time - before;

        const area = this.width * this.width;
        const cell = bottom * this.width + left;
        for (let component = 0; component < 2; component++) {
            const a = this.#bilinear(bytes, (before * 2 + component) * area + cell, fx, fy);
            const b = this.#bilinear(bytes, (after * 2 + component) * area + cell, fx, fy);
            out[offset + component] = a + (b - a) * ft;
        }
    }

    #bilinear(bytes, cell, fx, fy) {
        const speeds = this.#speeds;
        const above = cell + this.width;
        const south = speeds[bytes[cell]] * (1 - fx) + speeds[bytes[cell + 1]] * fx;
        const north = speeds[bytes[above]] * (1 - fx) + speeds[bytes[above + 1]] * fx;
        return south * (1 - fy) + north * fy;
    }
}
