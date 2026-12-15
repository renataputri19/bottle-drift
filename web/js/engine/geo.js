/** Movement and distance on a spherical Earth. Positions are degrees, distances are metres. */

export const EARTH_RADIUS = 6_371_000;
const RADIANS = Math.PI / 180;
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** Longitude in [-180, 180). */
export function wrapLongitude(lon) {
    return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** Travel along a great circle, so it behaves at the dateline and near the poles. Writes [lon, lat]. */
export function move(out, lon, lat, east, north) {
    const angle = Math.hypot(east, north) / EARTH_RADIUS;
    if (angle === 0) {
        out[0] = lon;
        out[1] = lat;
        return out;
    }
    const heading = Math.atan2(east, north);
    const sinLat = Math.sin(lat * RADIANS);
    const cosLat = Math.cos(lat * RADIANS);
    const sinNewLat = sinLat * Math.cos(angle) + cosLat * Math.sin(angle) * Math.cos(heading);
    const turn = Math.atan2(
        Math.sin(heading) * Math.sin(angle) * cosLat,
        Math.cos(angle) - sinLat * sinNewLat,
    );
    out[0] = wrapLongitude(lon + turn / RADIANS);
    out[1] = Math.asin(Math.max(-1, Math.min(1, sinNewLat))) / RADIANS;
    return out;
}

export function distance(lonA, latA, lonB, latB) {
    const sinLat = Math.sin(((latB - latA) * RADIANS) / 2);
    const sinLon = Math.sin(((lonB - lonA) * RADIANS) / 2);
    const h = sinLat ** 2 + Math.cos(latA * RADIANS) * Math.cos(latB * RADIANS) * sinLon ** 2;
    return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Direction of travel in degrees clockwise from north. */
export function bearing(east, north) {
    return (Math.atan2(east, north) / RADIANS + 360) % 360;
}

export function compassPoint(degrees) {
    return COMPASS[Math.round(degrees / 45) % 8];
}

/** The place in the middle of some [lon, lat] places. */
export function middle(places) {
    const [x, y, z] = places
        .map(([lon, lat]) => toVector(lon, lat))
        .reduce((sum, vector) => sum.map((value, i) => value + vector[i]), [0, 0, 0]);
    return [Math.atan2(y, x) / RADIANS, Math.atan2(z, Math.hypot(x, y)) / RADIANS];
}

/** The angle, in radians, from one place to the furthest of some others. */
export function reach([lon, lat], places) {
    return Math.max(...places.map((place) => distance(lon, lat, ...place))) / EARTH_RADIUS;
}

/** Point on the unit sphere: x towards 0N 0E, y towards 0N 90E, z towards the North Pole. */
export function toVector(lon, lat) {
    const cosLat = Math.cos(lat * RADIANS);
    return [cosLat * Math.cos(lon * RADIANS), cosLat * Math.sin(lon * RADIANS), Math.sin(lat * RADIANS)];
}
