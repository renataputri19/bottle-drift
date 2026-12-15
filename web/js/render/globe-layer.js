import { createProgram } from './gl.js';

const VERTEX = `
    out vec2 vPosition; // in globe radii from the centre
    uniform vec2 uScale;
    uniform vec2 uCentre;

    void main() {
        vec2 corner = vec2(gl_VertexID % 2, gl_VertexID / 2) * 4.0 - 1.0; // one triangle covers the screen
        vPosition = (corner - uCentre) / uScale;
        gl_Position = vec4(corner, 0.0, 1.0);
    }
`;

const FRAGMENT = (maps) => `
    ${maps}
    uniform mat3 uView;
    uniform float uRadius;   // device pixels
    uniform float uCoastLod;
    in vec2 vPosition;
    out vec4 colour;

    const vec3 DEEP = vec3(0.030, 0.165, 0.265);
    const vec3 OPEN = vec3(0.060, 0.300, 0.420);
    const vec3 SWIFT = vec3(0.260, 0.720, 0.740);
    const vec3 LAND = vec3(0.957, 0.941, 0.906);
    const vec3 SHORE = vec3(0.780, 0.745, 0.670);

    void main() {
        float fromCentre = length(vPosition);
        float edge = clamp((1.0 - fromCentre) * uRadius + 0.5, 0.0, 1.0);
        if (edge <= 0.0) {
            // A soft shadow lifts the globe off the page
            float shadow = 0.20 * exp(-9.0 * (length(vPosition + vec2(0.0, 0.045)) - 0.97));
            colour = vec4(vec3(0.05, 0.2, 0.28) * shadow, shadow) * step(fromCentre, 1.6);
            return;
        }
        vec3 view = vec3(vPosition, sqrt(max(0.0, 1.0 - fromCentre * fromCentre)));
        vec3 world = transpose(uView) * view;
        vec2 map = vec2(atan(world.y, world.x) / (2.0 * PI), asin(clamp(world.z, -1.0, 1.0)) / PI) + 0.5;

        float speed = length(flowAt(map));
        float shore = coastDistance(map, uCoastLod);
        vec3 ocean = mix(DEEP, OPEN, smoothstep(0.0, 0.25, speed));
        ocean = mix(ocean, SWIFT, smoothstep(0.2, 1.3, speed) * 0.85);
        ocean += vec3(0.05, 0.10, 0.10) * exp(-max(shore, 0.0) * 0.35);

        // Land is paper: a thin shoreline, then flat
        float cellsPerPixel = COAST_WIDTH / (2.0 * PI * uRadius) / max(0.15, view.z);
        float pixels = shore / cellsPerPixel;
        vec3 land = mix(SHORE, LAND, smoothstep(0.0, 2.5, -pixels));
        vec3 surface = mix(land, ocean, smoothstep(-0.75, 0.75, pixels));

        float light = dot(view, normalize(vec3(-0.35, 0.45, 0.82)));
        surface *= mix(0.66, 1.04, smoothstep(-0.2, 0.9, light));
        colour = vec4(surface * edge, edge);
    }
`;

/** The sphere itself: ocean tinted by current speed, land, shading and shadow. */
export class GlobeLayer {
    #gl;
    #program;
    #coastWidth;

    constructor(gl, coast, maps) {
        this.#gl = gl;
        this.#coastWidth = coast.width;
        this.#program = createProgram(gl, VERTEX, FRAGMENT(maps).replaceAll('COAST_WIDTH', coast.width.toFixed(1)));
    }

    draw({ setCommon, deviceRadius }) {
        const gl = this.#gl;
        const { program, uniforms } = this.#program;
        gl.useProgram(program);
        setCommon(uniforms);
        gl.uniform1f(uniforms.uRadius, deviceRadius);
        gl.uniform1f(uniforms.uCoastLod, Math.max(0, Math.log2(this.#coastWidth / (2 * Math.PI * deviceRadius))));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
}

