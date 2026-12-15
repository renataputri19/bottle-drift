const CLICK_TOLERANCE = 6; // pixels a press may wander and still count as a click
const PAN_STEP = 60; // pixels per arrow key press

/**
 * Mouse, touch and keyboard for the globe: drag to turn, wheel or pinch to zoom, click to choose.
 * @param onChoose (x, y) in CSS pixels
 * @param onTurn   called when the user moves the globe themselves
 * @param onZoom   called when they only zoom
 */
export function attachGlobeControls(canvas, camera, { onChoose, onTurn, onZoom }) {
    const pointers = new Map();
    let wandered = 0;

    const pinch = () => {
        const [a, b] = [...pointers.values()];
        return Math.hypot(a.x - b.x, a.y - b.y);
    };

    canvas.addEventListener('pointerdown', (event) => {
        canvas.setPointerCapture(event.pointerId);
        if (pointers.size === 0) wandered = 0;
        pointers.set(event.pointerId, { x: event.offsetX, y: event.offsetY });
    });

    canvas.addEventListener('pointermove', (event) => {
        const previous = pointers.get(event.pointerId);
        if (!previous) return;
        const current = { x: event.offsetX, y: event.offsetY };
        const spread = pointers.size === 2 ? pinch() : 0;
        pointers.set(event.pointerId, current);
        wandered += Math.hypot(current.x - previous.x, current.y - previous.y);
        if (wandered < CLICK_TOLERANCE) return;
        canvas.classList.add('is-turning');
        if (pointers.size === 2 && spread > 0) camera.zoomBy(pinch() / spread);
        camera.pan((current.x - previous.x) / pointers.size, (current.y - previous.y) / pointers.size);
        onTurn();
    });

    const release = (event) => {
        if (!pointers.delete(event.pointerId) || pointers.size > 0) return;
        canvas.classList.remove('is-turning');
        if (event.type === 'pointerup' && wandered < CLICK_TOLERANCE) onChoose(event.offsetX, event.offsetY);
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);

    canvas.addEventListener(
        'wheel',
        (event) => {
            event.preventDefault();
            const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
            camera.zoomBy(Math.exp(Math.max(-120, Math.min(120, -event.deltaY * lines)) * 0.0025));
            onZoom();
        },
        { passive: false },
    );

    const keys = {
        ArrowLeft: () => camera.pan(PAN_STEP, 0),
        ArrowRight: () => camera.pan(-PAN_STEP, 0),
        ArrowUp: () => camera.pan(0, PAN_STEP),
        ArrowDown: () => camera.pan(0, -PAN_STEP),
    };
    const zooms = { '+': 1.4, '=': 1.4, '-': 1 / 1.4 };
    canvas.addEventListener('keydown', (event) => {
        if (keys[event.key]) {
            keys[event.key]();
            onTurn();
        } else if (zooms[event.key]) {
            camera.zoomBy(zooms[event.key]);
            onZoom();
        } else if (event.key === 'Enter') onChoose(camera.width / 2, camera.height / 2);
        else return;
        event.preventDefault();
    });
}
