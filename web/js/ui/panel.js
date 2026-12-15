import { ending, kilometres, outlook, velocity, when } from './format.js';

const NOTICE_SECONDS = 4;

/** All text, buttons and bottles over the globe. Knows how to show a drift, not how one works. */
export class Panel {
    #elements;
    #gazetteer;
    #noticeTimer;
    #root;
    #height = 0;
    #shown = {};
    #bottles = []; // { marker, chip } for each, in the order they were dropped
    #endings = new WeakMap(); // drift -> the sentences about how it ended
    #onSelect;

    constructor(root, gazetteer, actions) {
        this.#elements = Object.fromEntries([...root.querySelectorAll('[data-ui]')].map((el) => [el.dataset.ui, el]));
        this.#gazetteer = gazetteer;
        this.#root = root;
        this.#onSelect = actions.onSelect;
        const { random, play, speed, recentre, startOver, about, aboutDialog, journey } = this.#elements;
        random.addEventListener('click', actions.onRandom);
        play.addEventListener('click', actions.onPlay);
        speed.addEventListener('click', actions.onSpeed);
        recentre.addEventListener('click', actions.onRecentre);
        startOver.addEventListener('click', actions.onStartOver);
        about.addEventListener('click', () => aboutDialog.showModal());
        new ResizeObserver(() => {
            this.#height = journey.hidden ? 0 : window.innerHeight - journey.getBoundingClientRect().top;
        }).observe(journey);
        aboutDialog.addEventListener('click', (event) => {
            if (event.target === aboutDialog) aboutDialog.close(); // a click on the backdrop
        });
    }

    /** Screen height the journey card takes up, including the gap below it. */
    get height() {
        return this.#height;
    }

    showDemoWarning() {
        this.#elements.demo.hidden = false;
    }

    /** Puts a card behind the corner texts once the ocean reaches them. */
    setBacking(needed) {
        this.#root.classList.toggle('has-backing', needed);
    }

    /** Waiting for a click. */
    showPrompt() {
        const { hint, journey, random } = this.#elements;
        journey.hidden = true;
        hint.hidden = false;
        random.disabled = false;
        this.#text('hintText', `${this.#verb} the ocean to drop a bottle`);
    }

    addBottle(colour) {
        const { hint, journey, chips, markers, markerTemplate } = this.#elements;
        const index = this.#bottles.length;
        const marker = markerTemplate.content.firstElementChild.cloneNode(true);
        marker.querySelector('.marker-number').textContent = index + 1;
        markers.append(marker);

        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'chip';
        chip.textContent = index + 1;
        chip.addEventListener('click', () => this.#onSelect(index));
        chips.append(chip);

        for (const element of [marker, chip]) element.style.setProperty('--bottle', colour);
        this.#bottles.push({ marker, chip });
        this.#root.classList.toggle('has-several', this.#bottles.length > 1);
        hint.hidden = true;
        journey.hidden = false;
    }

    clearBottles() {
        for (const { marker, chip } of this.#bottles.splice(0)) {
            marker.remove();
            chip.remove();
        }
        this.#root.classList.remove('has-several');
    }

    /** Marks which bottle the card is about. */
    select(index) {
        for (const [i, { chip }] of this.#bottles.entries()) chip.setAttribute('aria-pressed', i === index);
    }

    /** Says whether another bottle may be added. */
    showRoom(isRoom) {
        this.#text('addMore', isRoom ? `${this.#verb} the ocean to add a bottle` : 'All bottles dropped');
    }

    /** Called every frame, so it only touches the page when a value changes. */
    update(drift, { start, period }, { playing, speed, following, over, waiting }) {
        const { bottle, finished } = drift;
        const { journey, recentre, play } = this.#elements;
        journey.classList.toggle('is-waiting', waiting);
        journey.classList.toggle('is-finished', finished);
        journey.classList.toggle('is-over', over);
        recentre.hidden = following;
        this.#text('when', when(drift.days, drift.oceanDay, start, period));
        this.#text('travelled', kilometres(bottle.travelled));
        play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
        play.classList.toggle('is-playing', playing);
        this.#text('speed', `${speed}×`);
        if (finished) {
            const { headline, outcome } = this.#endingOf(drift);
            this.#text('where', headline);
            this.#text('outlook', outcome);
            return;
        }
        this.#text('where', this.#gazetteer.seaAt(bottle.lon, bottle.lat));
        const forces = drift.forces();
        if (forces) {
            this.#arrow('current', velocity(forces.current));
            this.#arrow('waves', velocity(forces.waves));
        }
    }

    /** @param quietly when the card already shows this bottle, so a message would only repeat it */
    showEnding(index, drift, { quietly }) {
        const { headline } = this.#endingOf(drift);
        const name = `Bottle ${index + 1}`;
        this.#bottles[index].chip.classList.add('is-finished');
        if (!quietly) this.notify(`${name}: ${headline}`);
        this.announce(`${name}: ${headline}, after ${Math.round(drift.days)} days and ${kilometres(drift.bottle.travelled)}.`);
    }

    /** A short message that goes away by itself. */
    notify(message) {
        const { notice } = this.#elements;
        notice.textContent = message;
        notice.classList.add('is-visible');
        clearTimeout(this.#noticeTimer);
        this.#noticeTimer = setTimeout(() => notice.classList.remove('is-visible'), NOTICE_SECONDS * 1000);
    }

    /** For screen readers only; the running numbers would be far too chatty. */
    announce(message) {
        this.#elements.announcer.textContent = message;
    }

    placeMarker(index, { x, y, visible }, { ashore }) {
        const { marker } = this.#bottles[index];
        marker.hidden = !visible;
        marker.classList.toggle('is-ashore', ashore);
        marker.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    }

    get #verb() {
        return window.matchMedia('(hover: none)').matches ? 'Tap' : 'Click';
    }

    /** Looks up the towns only once; the ending no longer changes. */
    #endingOf(drift) {
        if (!this.#endings.has(drift)) {
            const { bottle, companions, days } = drift;
            const town = this.#gazetteer.nearestTown(bottle.lon, bottle.lat);
            this.#endings.set(drift, {
                headline: ending(bottle.status, days, town, this.#gazetteer.seaAt(bottle.lon, bottle.lat)),
                outcome: outlook(companions, (lon, lat) => this.#gazetteer.nearestTown(lon, lat).country),
            });
        }
        return this.#endings.get(drift);
    }

    #arrow(name, { text, degrees, label }) {
        this.#text(name, text);
        this.#elements[name].setAttribute('aria-label', label);
        this.#elements[`${name}Arrow`].style.transform = `rotate(${degrees.toFixed(0)}deg)`;
    }

    #text(name, value) {
        if (this.#shown[name] === value) return;
        this.#shown[name] = value;
        this.#elements[name].textContent = value;
    }
}
