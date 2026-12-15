import { GLSL, createProgram } from './gl.js';

const MAX_PARTICLES = 7500; // per level of detail
const PIXELS_PER_PARTICLE = 170; // of screen area, so small screens are not crowded
const SEGMENTS = 12;

const VERTEX = (maps) => `
    ${GLSL.projection}
    ${maps}
    uniform vec2 uCamera;    // in map units (0 to 1)
    uniform vec2 uPatch;     // size of the repeating particle patch, in map units
    uniform float uTime;     // lifetimes since the page opened
    uniform float uReach;    // radians travelled per lifetime by a 1 m/s current
    uniform float uWidth;    // line width in globe radii
    uniform float uStrength;
    uniform uint uSeed;
    out float vAlpha;
    out float vAcross;

    const int STEPS = 10;
    const float TAIL = 0.45; // of a lifetime

    vec3 random(uvec3 v) { // PCG3D, Jarzynski & Olano 2020
        v = v * 1664525u + 1013904223u;
        v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
        v ^= v >> 16u;
        v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
        return vec3(v) / 4294967296.0;
    }

    vec3 onSphere(vec2 map) {
        float lon = (map.x - 0.5) * 2.0 * PI;
        float lat = (map.y - 0.5) * PI;
        return vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat));
    }

    void main() {
        uint id = uint(gl_InstanceID);
        float life = uTime + random(uvec3(id, uSeed, 7u)).x;
        vec3 chance = random(uvec3(id, uSeed, uint(life) + 11u));
        float age = fract(life);

        // Anchor the patch to the map, then repeat it around the camera
        vec2 start = uCamera + (fract(chance.xy - uCamera / uPatch + 0.5) - 0.5) * uPatch;
        float cosLat = cos((start.y - 0.5) * PI);
        bool hidden = start.y < 0.01 || start.y > 0.99 || chance.z > cosLat;

        // Follow the flow from the start to this vertex's place along the tail
        float along = float(gl_VertexID / 2) / float(${SEGMENTS});
        float travel = max(0.0, age - along * TAIL) * uReach / float(STEPS);
        vec2 here = start;
        vec2 heading = vec2(1.0, 0.0);
        for (int i = 0; i < STEPS && !hidden; i++) {
            vec2 flow = flowAt(here);
            float speed = length(flow);
            heading = flow;
            // Slow water is exaggerated a little, or most of the ocean would look still
            vec2 angle = flow * pow(max(speed, 1e-4), -0.4) * travel;
            here += angle / vec2(2.0 * PI * max(0.05, cos((here.y - 0.5) * PI)), PI);
        }

        vec3 view = uView * onSphere(here);
        vec2 east = (uView * vec3(-sin((here.x - 0.5) * 2.0 * PI), cos((here.x - 0.5) * 2.0 * PI), 0.0)).xy;
        vec2 north = (uView * (onSphere(here + vec2(0.0, 0.0005)) - onSphere(here))).xy / (0.0005 * PI);
        vec2 direction = normalize(east * heading.x + north * heading.y + 1e-6);

        vAcross = float(gl_VertexID % 2) * 2.0 - 1.0;
        view.xy += vec2(-direction.y, direction.x) * vAcross * uWidth;
        vAlpha = uStrength * (1.0 - along)
            * smoothstep(0.0, 0.15, age) * smoothstep(1.0, 0.75, age)
            * smoothstep(0.05, 0.35, view.z)
            * smoothstep(0.0, 1.5, coastDistance(here, 0.0))
            * smoothstep(0.0, 0.12, length(heading));
        // Only ever hide whole streaks: moving single vertices away would stretch the rest
        gl_Position = hidden ? vec4(2.0, 2.0, 2.0, 1.0) : toClip(view);
    }
`;

const FRAGMENT = `
    in float vAlpha;
    in float vAcross;
    out vec4 colour;
    void main() {
        float alpha = vAlpha * (1.0 - vAcross * vAcross * 0.6);
        colour = vec4(vec3(0.86, 0.97, 0.98) * alpha, alpha);
    }
`;

const LIFETIME = 3.2; // seconds
const PIXELS_PER_SECOND = 42; // for a 1 m/s current
const LINE_WIDTH = 1.5; // CSS pixels
const MAX_REACH = 0.35; // radians; longer streaks would step over eddies and turn into zigzags

/**
 * Short streaks that follow the flow. There is no state: every streak is recomputed on the GPU
 * from its number and the time, so nothing can drift out of step with the map underneath.
 */
export class FlowLayer {
    #gl;
    #program;
    #particles = 0;

    constructor(gl, maps) {
        this.#gl = gl;
        this.#program = createProgram(gl, VERTEX(maps), FRAGMENT);
    }

    draw({ setCommon, camera, seconds }) {
        const gl = this.#gl;
        const { program, uniforms } = this.#program;
        gl.useProgram(program);
        setCommon(uniforms);
        gl.uniform2f(uniforms.uCamera, camera.lon / 360 + 0.5, camera.lat / 180 + 0.5);
        gl.uniform1f(uniforms.uTime, seconds / LIFETIME);
        gl.uniform1f(uniforms.uReach, Math.min(MAX_REACH, (PIXELS_PER_SECOND * LIFETIME) / camera.radius));
        this.#particles = Math.min(MAX_PARTICLES, Math.round((camera.width * camera.height) / PIXELS_PER_PARTICLE));
        gl.uniform1f(uniforms.uWidth, LINE_WIDTH / 2 / camera.radius);

        // Particles fill a patch just larger than the view. Two patch sizes cross-fade while
        // zooming, so the density stays even and never jumps.
        const halfDiagonal = Math.hypot(camera.width, camera.height) / 2;
        const view = Math.asin(Math.min(1, halfDiagonal / camera.radius)) / Math.PI; // in half turns
        const level = Math.max(1, Math.log2(2 / Math.max(view * 2, 1e-3)));
        const fade = level % 1;
        const lonLevels = Math.floor(Math.log2(1 / Math.max(0.05, Math.cos((camera.lat * Math.PI) / 180))) + 0.999);
        this.#drawLevel(Math.floor(level), lonLevels, fade === 0 ? 1 : fade);
        if (fade > 0 && level > 1) this.#drawLevel(Math.floor(level) - 1, lonLevels, 1 - fade);
    }

    #drawLevel(level, lonLevels, strength) {
        const gl = this.#gl;
        const { uniforms } = this.#program;
        const degrees = 360 / 2 ** level;
        const lonDegrees = Math.min(360, degrees * 2 ** lonLevels);
        gl.uniform2f(uniforms.uPatch, lonDegrees / 360, degrees / 180);
        gl.uniform1f(uniforms.uStrength, 0.85 * strength);
        gl.uniform1ui(uniforms.uSeed, level + 1);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (SEGMENTS + 1) * 2, this.#particles);
    }
}
