import { speedTable, undelta, unpack } from '../engine/codec.js';
import { createMapTexture } from './gl.js';

const KEEP = 8; // decoded maps held in memory

/**
 * The two global flow maps either side of the current day, as textures. Purely decorative: if a
 * map is late, the previous one stays up and the bottle is unaffected.
 */
export class FlowField {
    #gl;
    #manifest;
    #fetchBytes;
    #speeds;
    #maps = new Map(); // frame -> Float32Array, or null while downloading
    #shown = [null, null];

    constructor(gl, manifest, fetchBytes) {
        this.#gl = gl;
        this.#manifest = manifest;
        this.#fetchBytes = fetchBytes;
        this.#speeds = speedTable(manifest.flow.maxSpeed);
        this.textures = [createMapTexture(gl), createMapTexture(gl)];
        this.mix = 0;
    }

    get ready() {
        return this.#shown[0] !== null;
    }

    async load(day) {
        const { before, after } = this.#framesAt(day);
        await Promise.all([this.#request(before), this.#request(after)]);
        this.update(day);
    }

    update(day) {
        const { before, after, mix } = this.#framesAt(day);
        for (let ahead = 0; ahead < 3; ahead++) this.#request((before + ahead) % this.#manifest.frames);
        if (!this.#maps.get(before) || !this.#maps.get(after)) return;
        this.#show(before, after);
        this.mix = mix;
    }

    #framesAt(day) {
        const { frames, frameDays } = this.#manifest;
        const time = (((day / frameDays - 0.5) % frames) + frames) % frames;
        const before = Math.floor(time);
        return { before, after: (before + 1) % frames, mix: time - before };
    }

    #show(before, after) {
        if (before === this.#shown[1]) {
            // Time moved on by one frame: "after" becomes "before" without another upload
            this.textures.reverse();
            this.#shown.reverse();
        }
        for (const [slot, frame] of [before, after].entries()) {
            if (this.#shown[slot] === frame) continue;
            this.#upload(this.textures[slot], this.#maps.get(frame));
            this.#shown[slot] = frame;
        }
    }

    #upload(texture, map) {
        const gl = this.#gl;
        const { cellsPerDegree } = this.#manifest.flow;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, 360 * cellsPerDegree, 180 * cellsPerDegree, 0, gl.RG, gl.FLOAT, map);
    }

    async #request(frame) {
        if (this.#maps.has(frame)) return;
        this.#maps.set(frame, null);
        try {
            this.#maps.set(frame, this.#decode(await unpack(await this.#fetchBytes(`flow/${frame}.bin`))));
            this.#forgetOldest();
        } catch {
            this.#maps.delete(frame); // asked for again on the next update
        }
    }

    #decode(bytes) {
        const width = 360 * this.#manifest.flow.cellsPerDegree;
        undelta(bytes, width);
        const cells = bytes.length / 2;
        const map = new Float32Array(bytes.length);
        for (let i = 0; i < cells; i++) {
            map[2 * i] = this.#speeds[bytes[i]];
            map[2 * i + 1] = this.#speeds[bytes[cells + i]];
        }
        return map;
    }

    #forgetOldest() {
        for (const frame of this.#maps.keys()) {
            if (this.#maps.size <= KEEP) return;
            if (!this.#shown.includes(frame) && this.#maps.get(frame)) this.#maps.delete(frame);
        }
    }
}
