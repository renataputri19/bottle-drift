import { toVector, wrapLongitude } from '../engine/geo.js';

const DEGREES = 180 / Math.PI;
const MIN_ZOOM = 0.8;
const MAX_ZOOM = 24;
const EASING = 5; // per second; higher is snappier

/**
 * An orthographic view of the globe, north up. Everything moves the target, and the view glides
 * towards it, which is what smooths dragging, zooming, flying and following alike.
 */
export class Camera {
    constructor() {
        this.lon = -30;
        this.lat = 15;
        this.zoom = 1;
        this.coveredBelow = 0; // CSS pixels hidden by the panel; the globe centres in what is left
        this.target = { lon: this.lon, lat: this.lat, zoom: this.zoom, coveredBelow: 0 };
        this.width = 1;
        this.height = 1;
        this.#orient();
    }

    /** Globe radius in CSS pixels. */
    get radius() {
        return this.#baseRadius * this.zoom;
    }

    get #baseRadius() {
        return Math.min(this.width * 0.46, this.height * 0.4);
    }

    /** Where the centre of the globe sits on the screen. */
    get centre() {
        return { x: this.width / 2, y: (this.height - this.coveredBelow) / 2 };
    }

    /** Whether the globe is behind this point of the screen. */
    covers(x, y) {
        return Math.hypot(x - this.centre.x, y - this.centre.y) < this.radius;
    }

    resize(width, height) {
        this.width = Math.max(1, width);
        this.height = Math.max(1, height);
    }

    moveTo({ lon = this.target.lon, lat = this.target.lat, zoom = this.target.zoom }) {
        this.target.lon = wrapLongitude(lon);
        this.target.lat = Math.max(-89, Math.min(89, lat));
        this.target.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
    }

    pan(dx, dy) {
        const perPixel = DEGREES / this.radius;
        const stretch = 1 / Math.max(0.2, Math.cos(this.lat / DEGREES));
        this.moveTo({ lon: this.target.lon - dx * perPixel * stretch, lat: this.target.lat + dy * perPixel });
    }

    zoomBy(factor) {
        this.moveTo({ zoom: this.target.zoom * factor });
    }

    /** Shows everything within `angle` radians of a place, as large as it fits. */
    frame(lon, lat, angle) {
        this.moveTo({ lon, lat, zoom: Math.min(8, this.#closestZoom(angle)) });
    }

    /** Centres on a place and zooms out, but never in, until everything within `angle` radians fits. */
    keepInView(lon, lat, angle) {
        this.moveTo({ lon, lat, zoom: Math.min(this.target.zoom, this.#closestZoom(angle)) });
    }

    /** The zoom at which a circle of `angle` radians fills the part of the screen left uncovered. */
    #closestZoom(angle) {
        const room = Math.min(this.width, this.height - this.target.coveredBelow) / 2;
        const extent = Math.sin(Math.min(Math.PI / 2, Math.max(angle, 0.01)));
        return (0.8 * room) / (this.#baseRadius * extent);
    }

    update(seconds, instant = false) {
        const progress = instant ? 1 : 1 - Math.exp(-EASING * seconds);
        this.lon = wrapLongitude(this.lon + wrapLongitude(this.target.lon - this.lon) * progress);
        this.lat += (this.target.lat - this.lat) * progress;
        this.zoom *= (this.target.zoom / this.zoom) ** progress;
        this.coveredBelow += (this.target.coveredBelow - this.coveredBelow) * progress;
        this.#orient();
    }

    /** World to view rotation, column-major as WebGL expects. */
    get matrix() {
        const { right, up, forward } = this;
        return [0, 1, 2].flatMap((i) => [right[i], up[i], forward[i]]);
    }

    /** Screen position of a place, in CSS pixels, and whether it faces the viewer. */
    project(lon, lat) {
        const point = toVector(lon, lat);
        const along = (axis) => axis[0] * point[0] + axis[1] * point[1] + axis[2] * point[2];
        return {
            x: this.centre.x + along(this.right) * this.radius,
            y: this.centre.y - along(this.up) * this.radius,
            visible: along(this.forward) > 0,
        };
    }

    /** [lon, lat] under a screen position, or null when it misses the globe. */
    unproject(x, y) {
        const across = (x - this.centre.x) / this.radius;
        const upward = (this.centre.y - y) / this.radius;
        const squared = across ** 2 + upward ** 2;
        if (squared > 1) return null;
        const outward = Math.sqrt(1 - squared);
        const [px, py, pz] = [0, 1, 2].map(
            (i) => this.right[i] * across + this.up[i] * upward + this.forward[i] * outward,
        );
        return [Math.atan2(py, px) * DEGREES, Math.asin(Math.max(-1, Math.min(1, pz))) * DEGREES];
    }

    #orient() {
        const lon = this.lon / DEGREES;
        const lat = this.lat / DEGREES;
        this.forward = toVector(this.lon, this.lat);
        this.right = [-Math.sin(lon), Math.cos(lon), 0];
        this.up = [-Math.sin(lat) * Math.cos(lon), -Math.sin(lat) * Math.sin(lon), Math.cos(lat)];
    }
}
