import { bearing, compassPoint } from '../engine/geo.js';
import { Status } from '../engine/drift.js';

const DAY = 86_400_000;
const REMOTE = 150_000; // metres from the nearest town before a coast counts as remote
const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const fullDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const monthOnly = new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: 'UTC' });

export function kilometres(metres) {
    return `${number.format(metres / 1000)} km`;
}

/**
 * Days since the drop and the date: the real one while there is data for it, then the month and
 * which repeat of the year this is.
 */
export function when(days, oceanDay, start, period) {
    const date = new Date(Date.parse(start) + (Math.floor(oceanDay) % period) * DAY);
    const year = Math.floor(oceanDay / period) + 1;
    return `Day ${number.format(days)} · ${year === 1 ? fullDate.format(date) : `${monthOnly.format(date)}, year ${year}`}`;
}

export function velocity([east, north]) {
    const speed = Math.hypot(east, north);
    const degrees = bearing(east, north);
    return { text: `${speed.toFixed(2)} m/s`, degrees, label: `${speed.toFixed(2)} metres per second towards ${compassPoint(degrees)}` };
}

/** One line saying how the journey ended. */
export function ending(status, days, town, sea) {
    if (status === Status.OFF_MAP) return 'Drifted into water the data does not cover';
    if (status === Status.DRIFTING) return `Still at sea after ${Math.round(days / 365)} years, in the ${sea}`;
    return town.metres < REMOTE
        ? `Washed ashore near ${town.name}, ${town.country}`
        : `Washed ashore on a remote coast, ${kilometres(town.metres)} from ${town.name}, ${town.country}`;
}

/** What the companions say about how certain that ending was. */
export function outlook(companions, countryOf) {
    const ashore = companions.filter((c) => c.status === Status.ASHORE);
    const opening = `Of ${companions.length} more bottles dropped at the same spot,`;
    if (ashore.length === 0) return `${opening} none had reached land by this day.`;
    const landings = new Map();
    for (const { lon, lat } of ashore) {
        const country = countryOf(lon, lat);
        landings.set(country, (landings.get(country) ?? 0) + 1);
    }
    const [[country, count]] = [...landings].sort((a, b) => b[1] - a[1]);
    return `${opening} ${ashore.length} had washed ashore by this day. Most common landing: ${country} (${count}).`;
}
