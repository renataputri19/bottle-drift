import { mkdir, readFile, writeFile } from 'node:fs/promises';

const ERDDAP = 'https://erddap.aoml.noaa.gov/gdp/erddap/tabledap/drifter_6hour_qc.csv0';
const CACHE = new URL('../cache/drifters/', import.meta.url);
const DAY = 86_400_000;
const ATTEMPTS = 5;

/**
 * Daily positions of drifters that have lost their drogue (the underwater sea anchor), from NOAA's
 * Global Drifter Program. Without it they ride at the surface, like a bottle.
 *
 * @returns {Map<string, {day: number, lon: number, lat: number}[]>} tracks by drifter, where day
 *          counts from the start of the data year
 */
export async function undroguedDrifters(start, days) {
    const origin = Date.parse(start);
    const tracks = new Map();
    for (let first = 0; first < days; first += 30) {
        const csv = await month(origin + first * DAY, origin + Math.min(days, first + 30) * DAY);
        for (const line of csv.trim().split('\n')) {
            const [id, time, lat, lon, drogueLost] = line.split(',');
            const at = Date.parse(time);
            if (!(Date.parse(drogueLost) < at)) continue;
            if (!tracks.has(id)) tracks.set(id, []);
            tracks.get(id).push({ day: (at - origin) / DAY, lon: Number(lon), lat: Number(lat) });
        }
    }
    return tracks;
}

async function month(from, to) {
    const [first, last] = [from, to].map((t) => new Date(t).toISOString().slice(0, 10));
    const file = new URL(`${first}.csv`, CACHE);
    try {
        return await readFile(file, 'utf8');
    } catch {
        const query =
            `ID,time,latitude,longitude,drogue_lost_date&time>=${first}T00:00:00Z&time<${last}T00:00:00Z` +
            '&orderByClosest("ID,time/1day")';
        const csv = await download(`${ERDDAP}?${encodeURI(query).replaceAll('>', '%3E').replaceAll('<', '%3C')}`);
        await mkdir(CACHE, { recursive: true });
        await writeFile(file, csv);
        return csv;
    }
}

/** NOAA's server sometimes drops long downloads, so try a few times. */
async function download(url, attempt = 1) {
    try {
        const response = await fetch(url);
        if (response.status === 404) return ''; // ERDDAP's way of saying "no rows"
        if (!response.ok) throw new Error(`NOAA ERDDAP answered ${response.status}`);
        return await response.text();
    } catch (error) {
        if (attempt === ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
        return download(url, attempt + 1);
    }
}
