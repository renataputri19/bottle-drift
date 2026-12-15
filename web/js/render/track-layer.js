import { toVector } from '../engine/geo.js';
import { GLSL, createProgram } from './gl.js';

const VERTEX = `
    ${GLSL.projection}
    uniform float uWidth; // in globe radii
    layout(location = 0) in vec3 aFrom;
    layout(location = 1) in vec3 aTo;
    out float vFacing;

    void main() {
        vec3 from = uView * aFrom;
        vec3 to = uView * aTo;
        vec2 along = to.xy - from.xy;
        vec2 direction = length(along) > 1e-7 ? normalize(along) : vec2(1.0, 0.0);
        bool atEnd = gl_VertexID / 2 == 1;
        float side = float(gl_VertexID % 2) * 2.0 - 1.0;
        vec3 view = atEnd ? to : from;
        // Overlap the neighbouring segment slightly so corners have no gaps
        view.xy += direction * (atEnd ? 0.3 : -0.3) * uWidth;
        view.xy += vec2(-direction.y, direction.x) * side * uWidth;
        vFacing = view.z;
        gl_Position = toClip(view);
    }
`;

const FRAGMENT = `
    uniform vec4 uColour;
    in float vFacing;
    out vec4 colour;
    void main() {
        float alpha = uColour.a * smoothstep(0.0, 0.12, vFacing);
        colour = vec4(uColour.rgb * alpha, alpha);
    }
`;

const FLOATS_PER_SEGMENT = 6;

/** Lines on the globe that only ever grow, so each frame uploads just the new segments. */
export class TrackLayer {
    #gl;
    #program;
    #buffer;
    #vertexArray;
    #segments = new Float32Array(1024 * FLOATS_PER_SEGMENT);
    #count = 0;
    #uploaded = 0;
    #drawn = new Map(); // track -> numbers already turned into segments

    constructor(gl, { colour, width }) {
        this.#gl = gl;
        this.colour = colour;
        this.width = width;
        this.#program = createProgram(gl, VERTEX, FRAGMENT);
        this.#vertexArray = gl.createVertexArray();
        this.#buffer = gl.createBuffer();
        gl.bindVertexArray(this.#vertexArray);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
        for (const location of [0, 1]) {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, 3, gl.FLOAT, false, FLOATS_PER_SEGMENT * 4, location * 12);
            gl.vertexAttribDivisor(location, 1);
        }
        gl.bindVertexArray(null);
        this.#allocate();
    }

    clear() {
        this.#count = 0;
        this.#uploaded = 0;
        this.#drawn.clear();
    }

    /** Adds whatever is new in a [lon, lat, lon, lat, ...] track since the last call. */
    extend(track) {
        for (let i = this.#drawn.get(track) ?? 2; i < track.length; i += 2) {
            this.#push(toVector(track[i - 2], track[i - 1]), toVector(track[i], track[i + 1]));
            this.#drawn.set(track, i + 2);
        }
    }

    draw({ setCommon, camera }) {
        if (this.#count === 0) return;
        const gl = this.#gl;
        this.#upload();
        const { program, uniforms } = this.#program;
        gl.useProgram(program);
        setCommon(uniforms);
        gl.uniform1f(uniforms.uWidth, this.width / 2 / camera.radius);
        gl.uniform4f(uniforms.uColour, ...this.colour);
        gl.bindVertexArray(this.#vertexArray);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.#count);
        gl.bindVertexArray(null);
    }

    #push(from, to) {
        if ((this.#count + 1) * FLOATS_PER_SEGMENT > this.#segments.length) {
            const larger = new Float32Array(this.#segments.length * 2);
            larger.set(this.#segments);
            this.#segments = larger;
            this.#allocate();
        }
        this.#segments.set(from, this.#count * FLOATS_PER_SEGMENT);
        this.#segments.set(to, this.#count * FLOATS_PER_SEGMENT + 3);
        this.#count++;
    }

    #allocate() {
        const gl = this.#gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.#segments.byteLength, gl.DYNAMIC_DRAW);
        this.#uploaded = 0;
    }

    #upload() {
        if (this.#uploaded === this.#count) return;
        const gl = this.#gl;
        const start = this.#uploaded * FLOATS_PER_SEGMENT;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, start * 4, this.#segments, start, this.#count * FLOATS_PER_SEGMENT - start);
        this.#uploaded = this.#count;
    }
}
