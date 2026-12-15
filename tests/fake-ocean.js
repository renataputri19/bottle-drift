import { Coast } from '../web/js/engine/coast.js';
import { undelta } from '../web/js/engine/codec.js';
import { Ocean } from '../web/js/engine/ocean.js';

const MANIFEST = {
    frames: 4,
    frameDays: 5,
    tileDegrees: 30,
    tilePad: 1,
    tiles: Array.from({ length: 72 }, (_, i) => i),
    currents: { cellsPerDegree: 4, maxSpeed: 3 },
    waves: { cellsPerDegree: 1, maxSpeed: 0.6 },
};

const still = () => [0, 0];

/** An ocean whose currents and waves are functions of (lon, lat, frame) returning [east, north]. */
export function fakeOcean({ currents = still, waves = still, covered = () => true, tiles, onFetch } = {}) {
    const manifest = { ...MANIFEST, tiles: tiles ?? MANIFEST.tiles };
    return new Ocean(manifest, async (path) => {
        onFetch?.(path);
        return buildTile(manifest, Number(path.match(/(\d+)\.bin$/)[1]), { currents, waves, covered });
    });
}

/** A coastline where isLand(lon, lat) decides every 1 degree cell. */
export function fakeCoast(isLand = () => false) {
    const bytes = Uint8Array.from({ length: 360 * 180 }, (_, i) =>
        isLand((i % 360) - 179.5, Math.floor(i / 360) - 89.5) ? 0 : 255,
    );
    return new Coast(bytes, 1);
}

function buildTile(manifest, index, { currents, waves, covered }) {
    const origin = {
        lon: (index % 12) * manifest.tileDegrees - 180,
        lat: Math.floor(index / 12) * manifest.tileDegrees - 90,
    };
    const centres = ({ cellsPerDegree }) => {
        const width = manifest.tileDegrees * cellsPerDegree + 2 * manifest.tilePad;
        const at = (i) => (i - manifest.tilePad + 0.5) / cellsPerDegree;
        const points = [];
        for (let row = 0; row < width; row++) {
            for (let column = 0; column < width; column++) {
                const lon = ((origin.lon + at(column) + 540) % 360) - 180;
                points.push([lon, Math.max(-90, Math.min(90, origin.lat + at(row)))]);
            }
        }
        return { width, points };
    };
    const encode = (layer, field) => {
        const { width, points } = centres(layer);
        const bytes = [];
        for (let frame = 0; frame < manifest.frames; frame++) {
            for (const component of [0, 1]) {
                for (const [lon, lat] of points) {
                    const speed = field(lon, lat, frame)[component];
                    bytes.push(Math.round(Math.sign(speed) * Math.sqrt(Math.abs(speed) / layer.maxSpeed) * 127));
                }
            }
        }
        return delta(Uint8Array.from(bytes), width);
    };
    const mask = Uint8Array.from(centres(manifest.currents).points, ([lon, lat]) => (covered(lon, lat) ? 1 : 0));
    const parts = [mask, encode(manifest.currents, currents), encode(manifest.waves, waves)];
    return new Blob(parts).arrayBuffer();
}

function delta(bytes, rowLength) {
    const coded = bytes.map((byte, i) => (i % rowLength === 0 ? byte : byte - bytes[i - 1]));
    if (undelta(coded.slice(), rowLength).some((byte, i) => byte !== bytes[i])) throw new Error('bad fixture');
    return coded;
}
