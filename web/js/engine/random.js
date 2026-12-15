/** Repeatable random numbers: the same seed always gives the same sequence. */

/** Uniform numbers in [0, 1). FNV-1a hash of the seed feeding the mulberry32 generator. */
export function seededRandom(seed) {
    let state = 0x811c9dc5;
    for (const character of seed) state = Math.imul(state ^ character.codePointAt(0), 0x01000193);
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A normally distributed number with mean 0 and variance 1 (Box-Muller). */
export function gaussian(random) {
    return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}
