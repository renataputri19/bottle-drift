/** The address bar holds every drop as "lat,lon" or "lat,lon,day", so a copied link replays them all. */

export const LINK_DECIMALS = 3; // about 100 m

export function toLink(drops) {
    const drop = ({ lon, lat, day }) => [lat.toFixed(LINK_DECIMALS), lon.toFixed(LINK_DECIMALS), ...(day > 0 ? [day] : [])].join(',');
    return `#${drops.map(drop).join(';')}`;
}

/** @returns {{lon: number, lat: number, day: number}[]} the valid drops, earliest first */
export function fromLink(hash) {
    return decodeURIComponent(hash.slice(1))
        .split(';')
        .map((text) => {
            const [lat, lon, day = 0] = text.split(',').map((part) => (part.trim() === '' ? NaN : Number(part)));
            return { lon, lat, day };
        })
        .filter(({ lon, lat, day }) => Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && Number.isInteger(day) && day >= 0)
        .sort((a, b) => a.day - b.day);
}
