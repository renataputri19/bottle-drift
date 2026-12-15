import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Status } from '../web/js/engine/drift.js';
import { Camera } from '../web/js/render/camera.js';
import { ending, kilometres, outlook, velocity, when } from '../web/js/ui/format.js';
import { fromLink, toLink } from '../web/js/ui/link.js';

test('format: dates are real for the first year, then say the year repeats', () => {
    assert.equal(when(0, 0, '2024-07-01', 365), 'Day 0 · 1 Jul 2024');
    assert.equal(when(364.9, 364.9, '2024-07-01', 365), 'Day 365 · 30 Jun 2025');
    assert.equal(when(400, 400, '2024-07-01', 365), 'Day 400 · August, year 2');
    assert.equal(when(2, 33, '2024-07-01', 365), 'Day 2 · 3 Aug 2024', 'a bottle dropped a month later');
});

test('format: distances and velocities', () => {
    assert.equal(kilometres(1_234_567), '1,235 km');
    const { text, degrees, label } = velocity([0.3, 0.4]);
    assert.equal(text, '0.50 m/s');
    assert.equal(degrees.toFixed(2), '36.87');
    assert.equal(label, '0.50 metres per second towards NE');
});

test('format: every ending has its own sentence', () => {
    const near = { name: 'Davao', country: 'Philippines', metres: 20_000 };
    const far = { ...near, metres: 900_000 };
    assert.equal(ending(Status.ASHORE, 90, near, ''), 'Washed ashore near Davao, Philippines');
    assert.equal(ending(Status.ASHORE, 90, far, ''), 'Washed ashore on a remote coast, 900 km from Davao, Philippines');
    assert.equal(ending(Status.DRIFTING, 1825, near, 'Sargasso Sea'), 'Still at sea after 5 years, in the Sargasso Sea');
    assert.match(ending(Status.OFF_MAP, 10, near, ''), /does not cover/);
});

test('format: the companions are summed up by country', () => {
    const at = (lon, status = Status.ASHORE) => ({ lon, lat: 0, status });
    const country = (lon) => (lon < 0 ? 'Brazil' : 'Gabon');
    const adrift = at(0, Status.DRIFTING);
    assert.match(outlook([adrift, adrift], country), /^Of 2 more .* none had reached land/);
    assert.match(outlook([at(9), at(9), adrift], country), /2 had washed ashore by this day\. Most common landing: Gabon \(2\)\.$/);
    assert.match(outlook([at(9), at(-9), at(-9)], country), /Most common landing: Brazil \(2\)\.$/);
});

test('link: holds every drop, and reads back the same', () => {
    const drops = [{ lon: -79.6, lat: 26, day: 0 }, { lon: 106.123, lat: -6, day: 35 }];
    assert.equal(toLink(drops), '#26.000,-79.600;-6.000,106.123,35');
    assert.deepEqual(fromLink(toLink(drops)), drops);
    assert.deepEqual(fromLink('#26,-79.6'), [drops[0]], 'one drop, as short as it gets');
});

test('link: ignores whatever is not a place on Earth, and sorts by day', () => {
    assert.deepEqual(fromLink(''), []);
    assert.deepEqual(fromLink('#about'), []);
    assert.deepEqual(fromLink('#95,10;10,200;1,2,-3;1,2,0.5;,5;1,2,9;3,4'), [
        { lon: 4, lat: 3, day: 0 },
        { lon: 2, lat: 1, day: 9 },
    ]);
});

test('camera: what is drawn at a point is what a click there selects', () => {
    const camera = new Camera();
    camera.resize(1200, 800);
    camera.moveTo({ lon: 179, lat: -40, zoom: 3 });
    camera.target.coveredBelow = 200;
    camera.update(0, true);
    const { x, y, visible } = camera.project(-176, -35);
    assert.ok(visible);
    const [lon, lat] = camera.unproject(x, y);
    assert.ok(Math.abs(lon + 176) < 1e-6 && Math.abs(lat + 35) < 1e-6);
    assert.equal(camera.unproject(0, 5000), null);
    assert.equal(camera.project(0, 40).visible, false, 'the far side is hidden');
});

test('camera: turns the short way across the dateline', () => {
    const camera = new Camera();
    camera.moveTo({ lon: 175 });
    camera.update(0, true);
    camera.moveTo({ lon: -175 });
    camera.update(0.05);
    assert.ok(camera.lon > 175 || camera.lon < -175);
});

test('camera: keeping bottles in view zooms out when they spread, but never in', () => {
    const camera = new Camera();
    camera.resize(1440, 900);
    camera.moveTo({ zoom: 3 });
    camera.keepInView(10, 20, 0);
    assert.equal(camera.target.zoom, 3);
    camera.keepInView(10, 20, 0.6);
    const wide = camera.target.zoom;
    assert.ok(wide < 3);
    camera.keepInView(10, 20, 0.2);
    assert.equal(camera.target.zoom, wide);
});

test('camera: framing a journey keeps all of it clear of the panel', () => {
    const camera = new Camera();
    camera.resize(1440, 900);
    camera.target.coveredBelow = 340;
    camera.frame(-45, 40, 0.5);
    camera.update(0, true);
    const top = camera.project(-45, 40 + (0.5 * 180) / Math.PI);
    const bottom = camera.project(-45, 40 - (0.5 * 180) / Math.PI);
    assert.ok(top.y > 0 && bottom.y < 900 - 340, `${top.y} to ${bottom.y}`);
    assert.ok(bottom.y - top.y > 400, 'and uses the room there is');
});
