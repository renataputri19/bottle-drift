import { App } from './app.js';
import { BOTTLE_COLOURS } from './colours.js';
import { Coast } from './engine/coast.js';
import { Gazetteer } from './engine/gazetteer.js';
import { Ocean } from './engine/ocean.js';
import { Scene } from './render/scene.js';

const DATA = new URL('../data/', import.meta.url);
const ATTEMPTS = 3;
const ANSWER_WITHIN = 8000; // milliseconds

/** Downloads a data file, trying again if the server fails or does not answer. */
async function fetchBytes(path, options = {}, attempt = 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ANSWER_WITHIN);
    try {
        const response = await fetch(new URL(path, DATA), { ...options, signal: controller.signal });
        clearTimeout(timer); // it answered; a large file may now take as long as it needs
        if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
        return await response.arrayBuffer();
    } catch (error) {
        clearTimeout(timer);
        if (attempt === ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt));
        return fetchBytes(path, options, attempt + 1);
    }
}

async function main() {
    const root = document.body;
    const canvas = document.getElementById('globe');
    if (!('DecompressionStream' in window)) throw new Error('This page needs a newer browser.');

    const manifest = JSON.parse(new TextDecoder().decode(await fetchBytes('manifest.json', { cache: 'no-cache' })));
    // Data files never change within a build, so the build number makes them safe to cache forever
    const fetchData = (path) => fetchBytes(`${path}?v=${manifest.build}`);

    const [coast, gazetteer] = await Promise.all([Coast.load(manifest.coast, fetchData), Gazetteer.load(fetchData)]);
    const ocean = new Ocean(manifest, fetchData);
    const scene = new Scene(canvas, manifest, coast, fetchData, BOTTLE_COLOURS);
    canvas.addEventListener('webglcontextlost', () => location.reload());
    await scene.flowField.load(0);

    new App({ manifest, ocean, coast, gazetteer, scene, root, canvas, colours: BOTTLE_COLOURS }).start();
    root.classList.add('is-ready');
}

main().catch((error) => {
    console.error(error);
    const reason = error instanceof TypeError || error.name === 'AbortError' ? 'Please reload the page.' : error.message;
    document.querySelector('[data-ui="hintText"]').textContent = `Sorry, this did not load. ${reason}`;
});
