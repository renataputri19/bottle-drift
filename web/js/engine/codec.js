/** Reads the binary files written by bottle-drift/pipeline/codec.py. */

/** Gunzips the buffer, unless the web server or browser already did. */
export async function unpack(buffer) {
    const bytes = new Uint8Array(buffer);
    const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
    if (!isGzip) return bytes;
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Undoes the row-by-row difference coding, in place. */
export function undelta(bytes, rowLength) {
    for (let i = 0; i < bytes.length; i++) {
        if (i % rowLength !== 0) bytes[i] += bytes[i - 1];
    }
    return bytes;
}

/** Speed in m/s for each of the 256 possible bytes (signed, square-root scale). */
export function speedTable(maxSpeed) {
    return Float32Array.from({ length: 256 }, (_, byte) => {
        const value = byte < 128 ? byte : byte - 256;
        return Math.sign(value) * (value / 127) ** 2 * maxSpeed;
    });
}
