/** The few WebGL2 chores every layer needs. */

export function createContext(canvas) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true });
    if (!gl) throw new Error('This page needs WebGL2, which this browser or device does not offer.');
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // colours are premultiplied
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    return gl;
}

/** Compiles a program and returns it with its uniform locations by name. */
export function createProgram(gl, vertexSource, fragmentSource) {
    const program = gl.createProgram();
    const header = '#version 300 es\nprecision highp float;\nprecision highp int;\n';
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, header + source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
            throw new Error(`Shader: ${gl.getShaderInfoLog(shader)}`);
        }
        gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
        throw new Error(`Program: ${gl.getProgramInfoLog(program)}`);
    }
    const uniforms = {};
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
        const { name } = gl.getActiveUniform(program, i);
        uniforms[name] = gl.getUniformLocation(program, name);
    }
    return { program, uniforms };
}

/** A longitude/latitude map: wraps east-west, clamps at the poles. */
export function createMapTexture(gl, { mipmaps = false } = {}) {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    return texture;
}

export function bindTexture(gl, unit, texture, uniform) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(uniform, unit);
}

/** GLSL shared by the layers. Positions are unit vectors, as in engine/geo.js toVector(). */
export const GLSL = {
    projection: `
        uniform mat3 uView;   // world to view: x right, y up, z towards the viewer
        uniform vec2 uScale;  // globe radius in clip space
        uniform vec2 uCentre; // of the globe, in clip space

        vec4 toClip(vec3 view) { return vec4(view.xy * uScale + uCentre, 0.0, 1.0); }
    `,
    maps: `
        const float PI = 3.14159265;
        uniform sampler2D uCoast;
        uniform sampler2D uFlowBefore;
        uniform sampler2D uFlowAfter;
        uniform float uFlowMix;

        // Distance to the coast in map cells, positive over water
        float coastDistance(vec2 map, float lod) { return (textureLod(uCoast, map, lod).r * 255.0 - 128.0) * COAST_SCALE; }

        // Metres per second, east and north
        vec2 flowAt(vec2 map) {
            return mix(textureLod(uFlowBefore, map, 0.0).rg, textureLod(uFlowAfter, map, 0.0).rg, uFlowMix);
        }
    `,
};
