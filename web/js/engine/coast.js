import { undelta, unpack } from './codec.js';
import { wrapLongitude } from './geo.js';

/** The coastline, stored as a grid of distances to the shore. The globe draws the same grid. */
export class Coast {
    static async load({ cellsPerDegree }, fetchBytes) {
        const width = 360 * cellsPerDegree;
        return new Coast(undelta(await unpack(await fetchBytes('coast.bin')), width), cellsPerDegree);
    }

    constructor(bytes, cellsPerDegree) {
        this.bytes = bytes;
        this.cellsPerDegree = cellsPerDegree;
        this.width = 360 * cellsPerDegree;
        this.height = 180 * cellsPerDegree;
    }

    isLand(lon, lat) {
        const x = (wrapLongitude(lon) + 180) * this.cellsPerDegree - 0.5;
        const y = Math.max(0, Math.min(this.height - 1.001, (lat + 90) * this.cellsPerDegree - 0.5));
        const left = Math.floor(x);
        const bottom = Math.floor(y);
        const fx = x - left;
        const fy = y - bottom;
        const south = this.#at(left, bottom) * (1 - fx) + this.#at(left + 1, bottom) * fx;
        const north = this.#at(left, bottom + 1) * (1 - fx) + this.#at(left + 1, bottom + 1) * fx;
        return south * (1 - fy) + north * fy < 128;
    }

    #at(column, row) {
        return this.bytes[row * this.width + ((column + this.width) % this.width)];
    }
}
