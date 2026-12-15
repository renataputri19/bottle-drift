import { toVector } from '../engine/geo.js';
import { GLSL, createProgram } from './gl.js';

const VERTEX = `
    ${GLSL.projection}
    uniform float uSize; // device pixels
    layout(location = 0) in vec3 aPosition;
    out float vFacing;
    void main() {
        vec3 view = uView * aPosition;
        vFacing = view.z;
        gl_Position = toClip(view);
        gl_PointSize = uSize;
    }
`;

const FRAGMENT = `
    uniform vec4 uColour;
    uniform float uSize;
    in float vFacing;
    out vec4 colour;
    void main() {
        float inside = clamp((0.5 - length(gl_PointCoord - 0.5)) * uSize, 0.0, 1.0);
        float alpha = uColour.a * inside * smoothstep(0.0, 0.12, vFacing);
        colour = vec4(uColour.rgb * alpha, alpha);
    }
`;

/** Round dots on the globe, all moved every frame. */
export class PointLayer {
    #gl;
    #program;
    #buffer;
    #vertexArray;

    constructor(gl, { size }) {
        this.#gl = gl;
        this.size = size;
        this.#program = createProgram(gl, VERTEX, FRAGMENT);
        this.#vertexArray = gl.createVertexArray();
        this.#buffer = gl.createBuffer();
        gl.bindVertexArray(this.#vertexArray);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
        gl.bindVertexArray(null);
    }

    draw({ setCommon, pixelRatio }, points, colour) {
        if (points.length === 0) return;
        const gl = this.#gl;
        const { program, uniforms } = this.#program;
        gl.useProgram(program);
        setCommon(uniforms);
        gl.uniform1f(uniforms.uSize, this.size * pixelRatio);
        gl.uniform4f(uniforms.uColour, ...colour);
        gl.bindVertexArray(this.#vertexArray);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points.flatMap(({ lon, lat }) => toVector(lon, lat))), gl.STREAM_DRAW);
        gl.drawArrays(gl.POINTS, 0, points.length);
        gl.bindVertexArray(null);
    }
}
