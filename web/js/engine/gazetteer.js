import { unpack } from './codec.js';
import { distance, wrapLongitude } from './geo.js';

/** Puts names to positions: the sea a bottle is in and the town it is closest to. */
export class Gazetteer {
    #seas;
    #seaNames;
    #towns;

    static async load(fetchBytes) {
        const [places, seas] = await Promise.all([fetchBytes('places.json'), fetchBytes('seas.bin')]);
        const bytes = await unpack(seas);
        return new Gazetteer(
            JSON.parse(new TextDecoder().decode(places)),
            Uint16Array.from({ length: bytes.length / 2 }, (_, i) => bytes[2 * i] | (bytes[2 * i + 1] << 8)),
        );
    }

    constructor({ seas, towns }, seaGrid) {
        this.#seaNames = seas;
        this.#seas = seaGrid;
        this.#towns = towns.map(([name, country, lat, lon]) => ({ name, country, lat, lon }));
    }

    seaAt(lon, lat) {
        const row = Math.min(179, Math.floor(lat + 90));
        return this.#seaNames[this.#seas[row * 360 + Math.floor(wrapLongitude(lon) + 180)]];
    }

    nearestTown(lon, lat) {
        let nearest = null;
        let metres = Infinity;
        for (const town of this.#towns) {
            const away = distance(lon, lat, town.lon, town.lat);
            if (away < metres) [nearest, metres] = [town, away];
        }
        return { ...nearest, metres };
    }
}
