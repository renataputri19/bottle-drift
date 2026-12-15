"""Build the web app's data files.

    python -m pipeline.build              real Copernicus Marine data (needs a free account)
    python -m pipeline.build --synthetic  an invented ocean, for development without an account
"""

import argparse
import json
import shutil
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path

import numpy as np

from . import codec, config, geography
from .grid import block_mean, fill_from_nearest, upsample
from .sources import CopernicusSource, NotLoggedIn, OceanSource, SyntheticSource

DOWNLOADS_AT_ONCE = 4


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--synthetic", action="store_true", help="use an invented ocean instead of real data")
    parser.add_argument("--output", type=Path, default=config.OUTPUT_DIR)
    args = parser.parse_args()
    try:
        source = SyntheticSource() if args.synthetic else CopernicusSource()
    except NotLoggedIn:
        sys.exit(
            "Copernicus Marine needs a free account to download data.\n"
            "  1. Register at https://data.marine.copernicus.eu/register\n"
            "  2. Run: copernicusmarine login"
        )
    build(source, args.output)


def build(source: OceanSource, output: Path) -> None:
    print("Drawing coastlines")
    places = geography.load()

    print(f"Reading {config.FRAMES} frames of currents and waves")
    with ThreadPoolExecutor(DOWNLOADS_AT_ONCE) as pool:
        currents = _collect(pool.map(source.currents, range(config.FRAMES)), "currents")
        waves = _collect(pool.map(source.waves, range(config.FRAMES)), "waves")

    covered = _covered(currents)
    currents = _fill(currents, config.CURRENT_FILL_CELLS)
    waves = _fill(waves, config.WAVES.shape[1])

    # Build next to the live folder and swap at the end, so a failed run never breaks the app
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as folder:
        staging = Path(folder) / "data"
        (staging / "tiles").mkdir(parents=True)
        (staging / "flow").mkdir()
        tiles = _write_tiles(staging, currents, waves, covered)
        _write_flow(staging, currents, waves)
        (staging / "coast.bin").write_bytes(codec.pack(codec.delta(places.coast)))
        (staging / "seas.bin").write_bytes(codec.pack(places.seas.astype("<u2")))
        _write_json(staging / "places.json", {"seas": places.sea_names, "towns": places.places})
        _write_json(staging / "manifest.json", _manifest(source, tiles))
        if output.exists():
            shutil.rmtree(output)
        shutil.move(staging, output)

    megabytes = sum(f.stat().st_size for f in output.rglob("*") if f.is_file()) / 1e6
    print(f"Wrote {len(tiles)} tiles and {config.FRAMES} flow maps to {output} ({megabytes:.0f} MB)")


def _collect(frames, name: str) -> np.ndarray:
    collected = []
    for frame in frames:
        collected.append(frame.astype(np.float32))
        if len(collected) % 10 == 0 or len(collected) == config.FRAMES:
            print(f"  {name}: {len(collected)} of {config.FRAMES}", flush=True)
    return np.stack(collected)  # [frame, component, lat, lon]


def _covered(currents: np.ndarray) -> np.ndarray:
    """Cells that have, or are close enough to borrow, a current at some point in the year."""
    ever_seen = np.where(np.isfinite(currents).any(axis=(0, 1)), 1.0, np.nan)
    return np.isfinite(fill_from_nearest(ever_seen, config.CURRENT_FILL_CELLS))


def _fill(frames: np.ndarray, max_cells: float) -> np.ndarray:
    """Extend each field to the coast. Water still missing (seasonal sea ice) stands still."""
    for frame in frames:
        for component in frame:
            component[:] = np.nan_to_num(fill_from_nearest(component, max_cells))
    return frames


def _write_tiles(folder: Path, currents: np.ndarray, waves: np.ndarray, covered: np.ndarray) -> list[int]:
    written = []
    columns = 360 // config.TILE_DEG
    encoded = [codec.encode(f, l.max_speed) for f, l in ((currents, config.CURRENTS), (waves, config.WAVES))]
    for tile in range(columns * 180 // config.TILE_DEG):
        row, col = divmod(tile, columns)
        mask = _cut(covered, config.CURRENTS, row, col)
        if not mask.any():
            continue
        fields = [
            codec.delta(_cut(field, layer, row, col))
            for field, layer in zip(encoded, (config.CURRENTS, config.WAVES), strict=True)
        ]
        (folder / "tiles" / f"{tile}.bin").write_bytes(codec.pack(mask.astype(np.uint8), *fields))
        written.append(tile)
    return written


def _cut(field: np.ndarray, layer: config.Layer, row: int, col: int) -> np.ndarray:
    """One tile plus its padding, wrapping at the dateline and repeating the edge at the poles."""
    size, pad = config.TILE_DEG * layer.cells_per_degree, config.TILE_PAD
    rows = np.clip(np.arange(row * size - pad, (row + 1) * size + pad), 0, layer.shape[0] - 1)
    cols = np.arange(col * size - pad, (col + 1) * size + pad) % layer.shape[1]
    return field[..., rows[:, None], cols]


def _write_flow(folder: Path, currents: np.ndarray, waves: np.ndarray) -> None:
    shrink = config.CURRENTS.cells_per_degree // config.FLOW.cells_per_degree
    grow = config.FLOW.cells_per_degree // config.WAVES.cells_per_degree
    for index, (current, wave) in enumerate(zip(currents, waves, strict=True)):
        wave = wave * config.CALIBRATION.wave_share
        total = np.stack([block_mean(c, shrink) + upsample(w, grow) for c, w in zip(current, wave, strict=True)])
        encoded = codec.delta(codec.encode(total, config.FLOW.max_speed))
        (folder / "flow" / f"{index}.bin").write_bytes(codec.pack(encoded))


def _manifest(source: OceanSource, tiles: list[int]) -> dict:
    def describe(layer: config.Layer) -> dict:
        return {"cellsPerDegree": layer.cells_per_degree, "maxSpeed": layer.max_speed}

    return {
        "build": datetime.now(UTC).strftime("%Y%m%d%H%M%S"),
        "synthetic": source.synthetic,
        "start": config.START.isoformat(),
        "frameDays": config.FRAME_DAYS,
        "frames": config.FRAMES,
        "tileDegrees": config.TILE_DEG,
        "tilePad": config.TILE_PAD,
        "tiles": tiles,
        "currents": describe(config.CURRENTS),
        "waves": describe(config.WAVES),
        "flow": describe(config.FLOW),
        "calibration": {
            "waveShare": config.CALIBRATION.wave_share,
            "eddySpeed": config.CALIBRATION.eddy_speed,
            "eddyMemory": config.CALIBRATION.eddy_memory,
        },
        "coast": {"cellsPerDegree": config.COAST_CELLS_PER_DEGREE, "range": config.COAST_RANGE},
        "sources": [
            {"title": s.title, "dataset": s.dataset_id, "doi": s.doi}
            for s in (config.CURRENTS_SOURCE, config.WAVES_SOURCE)
        ],
    }


def _write_json(path: Path, value) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main()
