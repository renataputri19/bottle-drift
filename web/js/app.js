import { Drift, Status } from './engine/drift.js';
import { middle, reach } from './engine/geo.js';
import { Water } from './engine/ocean.js';
import { attachGlobeControls } from './ui/globe-controls.js';
import { LINK_DECIMALS, fromLink, toLink } from './ui/link.js';
import { Panel } from './ui/panel.js';

const SPEEDS = [1, 3, 9];
const DAYS_PER_SECOND = 6; // at 1x
const MAX_FRAME_SECONDS = 0.1; // after a hidden tab or a stall, carry on rather than jump ahead
const PHYSICS_MILLISECONDS = 10; // per frame; a slow device shows fewer days a second, not fewer frames
const SLICE_DAYS = 0.25; // simulated between looks at that limit
const DROP_ZOOM = 2.6;
const WIDEST_VIEW = 1.2; // radians; bottles further apart than this do not fit on one side of the globe
const BOTTLE_REACH = 22; // pixels around a bottle in which a click means that bottle
const RETRY_SECONDS = 3;
const TITLE_CORNER = { x: 320, y: 120 }; // the corner of the title nearest the globe, in pixels

/** Connects the ocean, the globe and the panel, and runs the animation loop. */
export class App {
    #manifest;
    #ocean;
    #coast;
    #scene;
    #panel;
    #colours;
    #calm = window.matchMedia('(prefers-reduced-motion: reduce)');

    #drifts = []; // in the order they were dropped
    #selected = null; // the one the card describes
    #scheduled = []; // drops from a link whose day has not come yet
    #voyage = 0; // counts fresh starts, so a drop still loading from the last one can be ignored
    #clock = 0; // the one date all bottles share, in days of the data year
    #playing = true;
    #speed = SPEEDS[0];
    #watched = []; // the bottles the camera keeps in view; none after the user turns the globe
    #lastFrame = 0;
    #retryAt = 0;

    constructor({ manifest, ocean, coast, gazetteer, scene, root, canvas, colours }) {
        this.#manifest = manifest;
        this.#ocean = ocean;
        this.#coast = coast;
        this.#scene = scene;
        this.#colours = colours;
        this.#panel = new Panel(root, gazetteer, {
            onRandom: () => this.#dropAnywhere(),
            onPlay: () => (this.#playing = !this.#playing),
            onSpeed: () => (this.#speed = SPEEDS[(SPEEDS.indexOf(this.#speed) + 1) % SPEEDS.length]),
            onRecentre: () => this.#select(this.#selected),
            onStartOver: () => this.#startOver(),
            onSelect: (index) => this.#select(this.#drifts[index]),
        });
        attachGlobeControls(canvas, scene.camera, {
            onTurn: () => (this.#watched = []),
            onZoom: () => {
                if (this.#watched.length > 1) this.#watched = []; // keeping several in view would undo the zoom
            },
            onChoose: (x, y) => this.#choose(x, y),
        });
        new ResizeObserver(() => scene.resize()).observe(canvas);
    }

    start() {
        if (this.#manifest.synthetic) this.#panel.showDemoWarning();
        this.#panel.showPrompt();
        this.#replay(fromLink(location.hash));
        window.addEventListener('hashchange', () => {
            const drops = fromLink(location.hash);
            this.#startOver();
            this.#replay(drops);
        });
        requestAnimationFrame((now) => this.#frame(now));
    }

    /**
     * Adds a bottle to the ocean, unless the place is land or has no data.
     * @param day of the data year to drop it on; today's by default
     */
    async drop(lon, lat, day) {
        [lon, lat] = [lon, lat].map((degrees) => Number(degrees.toFixed(LINK_DECIMALS))); // as a link will have it
        if (this.#isFull) {
            this.#panel.notify(`${this.#colours.length} bottles is the most at once. Start over for a fresh ocean.`);
            return false;
        }
        if (this.#coast.isLand(lon, lat)) {
            this.#panel.notify('That is land. Try the water.');
            return false;
        }
        const voyage = this.#voyage;
        if (!this.#ocean.prepare(lon, lat, 0.5)) {
            try {
                await this.#ocean.settled();
            } catch {
                this.#ocean.retry();
                this.#panel.notify('Could not load the ocean there. Check your connection and try again.');
                return false;
            }
        }
        if (voyage !== this.#voyage || this.#isFull) return false; // things changed while it loaded
        if (this.#ocean.sample([], lon, lat, 0) !== Water.OPEN) {
            this.#panel.notify('There is no current data for that water. Try the open ocean.');
            return false;
        }
        this.#launch(lon, lat, day ?? Math.floor(this.#clock));
        return true;
    }

    #launch(lon, lat, startDay) {
        if (this.#isOver) this.#playing = true; // otherwise leave it paused, for placing several on one day
        if (this.#drifts.length === 0) {
            const { camera } = this.#scene;
            camera.moveTo({ zoom: Math.max(DROP_ZOOM, camera.target.zoom) });
        }
        const drift = new Drift(this.#ocean, this.#coast, lon, lat, { ...this.#manifest.calibration, startDay });
        this.#drifts.push(drift);
        this.#selected = drift;
        this.#watched = [...this.#drifts];
        const number = this.#drifts.length;
        this.#panel.addBottle(this.#colours[number - 1]);
        this.#panel.select(number - 1);
        this.#panel.showRoom(!this.#isFull);
        this.#panel.announce(`Bottle ${number} dropped.`);

        const dropped = this.#drifts.map(({ startDay, bottle }) => {
            const [firstLon, firstLat] = bottle.track;
            return { lon: firstLon, lat: firstLat, day: startDay };
        });
        history.replaceState(null, '', toLink([...dropped, ...this.#scheduled]));
    }

    get #isFull() {
        return this.#drifts.length >= this.#colours.length;
    }

    /** Nothing is left to happen. */
    get #isOver() {
        return this.#scheduled.length === 0 && this.#drifts.every((drift) => drift.finished);
    }

    /** A click or tap: on a bottle it selects that bottle, on open water it drops another. */
    #choose(x, y) {
        const { camera } = this.#scene;
        const touched = this.#drifts.find(({ bottle }) => {
            const at = camera.project(bottle.lon, bottle.lat);
            return at.visible && Math.hypot(at.x - x, at.y - y) < BOTTLE_REACH;
        });
        if (touched) {
            this.#select(touched);
            return;
        }
        const place = camera.unproject(x, y);
        if (place) this.drop(...place);
    }

    #select(drift) {
        this.#selected = drift;
        this.#watched = [drift];
        this.#panel.select(this.#drifts.indexOf(drift));
        if (drift.finished) this.#showJourneys([drift]);
    }

    /** A random spot, spread evenly over the ice-free ocean. */
    async #dropAnywhere() {
        for (let attempt = 0; attempt < 50; attempt++) {
            const lon = Math.random() * 360 - 180;
            const lat = (Math.asin(Math.random() * 1.7 - 0.85) * 180) / Math.PI;
            if (!this.#coast.isLand(lon, lat) && (await this.drop(lon, lat))) return;
        }
    }

    /** Repeats the drops from a link, each on its own day. */
    async #replay(drops) {
        const voyage = this.#voyage;
        // Loading every place first keeps the bottles in order, and so in their colours
        for (const { lon, lat } of drops) this.#ocean.prepare(lon, lat, 0.5);
        await this.#ocean.settled().catch(() => {}); // drop() will say what went wrong
        if (voyage !== this.#voyage) return;
        this.#scheduled = drops.slice(0, this.#colours.length);
        this.#dropScheduled();
    }

    #dropScheduled() {
        while (this.#scheduled.length > 0 && this.#scheduled[0].day <= this.#clock) {
            const { lon, lat, day } = this.#scheduled.shift();
            this.drop(lon, lat, day);
        }
    }

    #startOver() {
        this.#voyage++;
        this.#drifts = [];
        this.#selected = null;
        this.#watched = [];
        this.#scheduled = [];
        this.#clock = 0;
        this.#playing = true;
        this.#scene.clearTracks();
        this.#scene.camera.moveTo({ zoom: 1 });
        this.#panel.clearBottles();
        this.#panel.showPrompt();
        if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    }

    #frame(now) {
        const seconds = Math.min(MAX_FRAME_SECONDS, (now - this.#lastFrame) / 1000);
        this.#lastFrame = now;
        const waiting = this.#playing && !this.#isOver && !this.#advance(seconds, now);
        if (this.#selected) this.#describe(waiting);

        const { camera, flowField } = this.#scene;
        camera.target.coveredBelow = this.#panel.height;
        this.#follow();
        camera.update(seconds, this.#calm.matches);
        this.#panel.setBacking(camera.covers(Math.min(TITLE_CORNER.x, camera.width * 0.6), TITLE_CORNER.y));
        flowField.update(this.#clock);
        this.#scene.draw(this.#drifts, this.#calm.matches ? 100 : now / 1000);
        for (const [i, { bottle }] of this.#drifts.entries()) {
            this.#panel.placeMarker(i, camera.project(bottle.lon, bottle.lat), { ashore: bottle.status === Status.ASHORE });
        }
        requestAnimationFrame((next) => this.#frame(next));
    }

    /**
     * Moves the clock and every bottle forward.
     * @returns false while ocean data is still downloading
     */
    #advance(seconds, now) {
        const afloat = this.#drifts.filter((drift) => !drift.finished);
        const goal = this.#clock + seconds * this.#speed * DAYS_PER_SECOND;
        const deadline = performance.now() + PHYSICS_MILLISECONDS;
        let ready = true;
        while (ready && this.#clock < goal && performance.now() < deadline) {
            const next = Math.min(goal, this.#clock + SLICE_DAYS);
            for (const drift of afloat) ready = drift.advanceTo(next - drift.startDay) && ready;
            if (ready) this.#clock = next; // otherwise wait, so that all bottles stay on the same date
        }
        this.#recoverFromFailedDownload(now);
        this.#dropScheduled();
        for (const drift of afloat) if (drift.finished) this.#conclude(drift);
        return ready;
    }

    #conclude(drift) {
        this.#panel.showEnding(this.#drifts.indexOf(drift), drift, { quietly: drift === this.#selected });
        if (this.#watched.includes(drift) && this.#watched.every(({ finished }) => finished)) {
            this.#showJourneys(this.#watched);
        }
    }

    #describe(waiting) {
        this.#panel.update(
            this.#selected,
            { start: this.#manifest.start, period: this.#ocean.period },
            { playing: this.#playing, speed: this.#speed, following: this.#watched.length > 0, over: this.#isOver, waiting },
        );
    }

    #recoverFromFailedDownload(now) {
        if (!this.#ocean.error) {
            this.#retryAt = 0;
        } else if (this.#retryAt === 0) {
            this.#retryAt = now + RETRY_SECONDS * 1000;
            this.#panel.notify('Connection lost. Trying again…');
        } else if (now > this.#retryAt) {
            this.#retryAt = 0;
            this.#ocean.retry();
        }
    }

    /** Keeps the watched bottles that still drift in view, or just the selected one if they are too far apart. */
    #follow() {
        const afloat = this.#watched.filter((drift) => !drift.finished);
        if (afloat.length === 0) return;
        const places = afloat.map(({ bottle }) => [bottle.lon, bottle.lat]);
        const centre = middle(places);
        const extent = reach(centre, places);
        const { camera } = this.#scene;
        if (extent < WIDEST_VIEW) camera.keepInView(...centre, extent);
        else if (!this.#selected.finished) camera.moveTo({ lon: this.#selected.bottle.lon, lat: this.#selected.bottle.lat });
    }

    /** Centres between where journeys started and ended, and zooms until all of them fit. */
    #showJourneys(drifts) {
        const tracks = drifts.map(({ bottle: { track } }) =>
            Array.from({ length: track.length / 2 }, (_, i) => [track[2 * i], track[2 * i + 1]]),
        );
        const centre = middle(tracks.flatMap((track) => [track[0], track.at(-1)]));
        const extent = Math.max(...tracks.map((track) => reach(centre, track)));
        if (extent > WIDEST_VIEW && drifts.length > 1) {
            this.#showJourneys([this.#selected]);
            return;
        }
        const { camera } = this.#scene;
        camera.target.coveredBelow = this.#panel.height;
        camera.frame(...centre, extent);
    }
}
