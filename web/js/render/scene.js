import { Camera } from './camera.js';
import { FlowField } from './flow-field.js';
import { FlowLayer } from './flow-layer.js';
import { GLSL, bindTexture, createContext, createMapTexture } from './gl.js';
import { GlobeLayer } from './globe-layer.js';
import { PointLayer } from './point-layer.js';
import { TrackLayer } from './track-layer.js';

/** Everything drawn on the canvas, back to front. */
export class Scene {
    #canvas;
    #gl;
    #coastTexture;
    #globe;
    #flow;
    #bottles;
    #companions;
    #pixelRatio = 1;

    /** @param colours one per bottle that can be drawn, as #rrggbb */
    constructor(canvas, manifest, coast, fetchBytes, colours) {
        const gl = createContext(canvas);
        this.#canvas = canvas;
        this.#gl = gl;
        this.camera = new Camera();
        this.flowField = new FlowField(gl, manifest, fetchBytes);
        this.#coastTexture = createMapTexture(gl, { mipmaps: true });
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, coast.width, coast.height, 0, gl.RED, gl.UNSIGNED_BYTE, coast.bytes);
        gl.generateMipmap(gl.TEXTURE_2D);

        const maps = GLSL.maps.replace('COAST_SCALE', (manifest.coast.range / 127).toFixed(6));
        this.#globe = new GlobeLayer(gl, coast, maps);
        this.#flow = new FlowLayer(gl, maps);
        this.#bottles = colours.map((colour) => {
            const shade = shades(colour);
            return {
                shade,
                track: new TrackLayer(gl, { colour: shade.track, width: 2.75 }),
                companionTracks: new TrackLayer(gl, { colour: shade.companionTrack, width: 1 }),
            };
        });
        this.#companions = new PointLayer(gl, { size: 4 });
        this.resize();
    }

    resize() {
        const { clientWidth, clientHeight } = this.#canvas;
        this.#pixelRatio = Math.min(2, window.devicePixelRatio || 1);
        this.#canvas.width = Math.max(1, Math.round(clientWidth * this.#pixelRatio));
        this.#canvas.height = Math.max(1, Math.round(clientHeight * this.#pixelRatio));
        this.camera.resize(clientWidth, clientHeight);
    }

    clearTracks() {
        for (const { track, companionTracks } of this.#bottles) {
            track.clear();
            companionTracks.clear();
        }
    }

    /**
     * @param drifts  in the order they were dropped, which decides their colours
     * @param seconds animation clock for the flow streaks
     */
    draw(drifts, seconds) {
        const gl = this.#gl;
        const { camera, flowField } = this;
        gl.viewport(0, 0, this.#canvas.width, this.#canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        const frame = {
            camera,
            seconds,
            pixelRatio: this.#pixelRatio,
            deviceRadius: camera.radius * this.#pixelRatio,
            setCommon: (uniforms) => this.#setCommon(uniforms),
        };
        this.#globe.draw(frame);
        if (flowField.ready) this.#flow.draw(frame);

        // Every faint line first, so none of them crosses over a bottle's own
        for (const [i, { companions }] of drifts.entries()) {
            const { companionTracks } = this.#bottles[i];
            for (const companion of companions) companionTracks.extend(companion.track);
            companionTracks.draw(frame);
        }
        for (const [i, { bottle }] of drifts.entries()) {
            this.#bottles[i].track.extend(bottle.track);
            this.#bottles[i].track.draw(frame);
        }
        for (const [i, { companions }] of drifts.entries()) {
            const { afloat, ashore } = this.#bottles[i].shade;
            this.#companions.draw(frame, companions.filter((c) => c.drifting), afloat);
            this.#companions.draw(frame, companions.filter((c) => !c.drifting), ashore);
        }
    }

    /** Uniforms shared between layers; a layer that does not use one simply lacks it. */
    #setCommon(uniforms) {
        const gl = this.#gl;
        const { camera, flowField } = this;
        gl.uniformMatrix3fv(uniforms.uView, false, camera.matrix);
        gl.uniform2f(uniforms.uScale, (2 * camera.radius) / camera.width, (2 * camera.radius) / camera.height);
        gl.uniform2f(uniforms.uCentre, 0, 1 - (2 * camera.centre.y) / camera.height);
        if (!uniforms.uCoast) return;
        bindTexture(gl, 0, this.#coastTexture, uniforms.uCoast);
        bindTexture(gl, 1, flowField.textures[0], uniforms.uFlowBefore);
        bindTexture(gl, 2, flowField.textures[1], uniforms.uFlowAfter);
        gl.uniform1f(uniforms.uFlowMix, flowField.mix);
    }
}

/** What a bottle's colour becomes for its line, its companions' lines, and their dots at sea and on land. */
function shades(hex) {
    const colour = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const towards = (target, amount) => colour.map((channel) => channel + (target - channel) * amount);
    return {
        track: [...colour, 1],
        companionTrack: [...towards(1, 0.45), 0.16],
        afloat: [...towards(1, 0.6), 0.95],
        ashore: [...towards(0, 0.2), 0.85],
    };
}
