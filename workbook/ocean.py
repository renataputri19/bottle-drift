"""Reads the web page's data files back into world grids, so the workbook shows what the page uses."""

import gzip
import json
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

import numpy as np

from pipeline import codec, config
from pipeline.grid import block_mean

EARTH_RADIUS_KM = 6371
CELLS = config.CURRENTS.cells_per_degree  # current cells along one degree


@dataclass(frozen=True)
class Ocean:
    """One year of water. Fields are [five-day period, east or north, lat, lon], still encoded as bytes."""

    currents: np.ndarray
    waves: np.ndarray
    water: np.ndarray  # on the grid of the currents: is there water here, with data?
    seas: np.ndarray  # name of the sea in every 1 degree cell

    @cached_property
    def area(self) -> np.ndarray:
        """Square kilometres of water in every 1 degree cell."""
        edges = np.sin(np.radians(np.linspace(-90, 90, config.CURRENTS.shape[0] + 1)))
        cell = EARTH_RADIUS_KM**2 * np.radians(1 / CELLS) * np.diff(edges)
        return _blocks(self.water * cell[:, None]).sum(axis=(1, 3))

    @cached_property
    def current_speed(self) -> np.ndarray:
        """Average speed over the year in every 1 degree cell; NaN without water."""
        return self._to_degrees(_mean_speed(self.currents, config.CURRENTS))

    @cached_property
    def current_net(self) -> np.ndarray:
        """Average velocity [east, north]: what is left once back and forth cancel out."""
        return np.stack([self._to_degrees(part) for part in _mean_velocity(self.currents, config.CURRENTS)])

    @cached_property
    def wave_speed(self) -> np.ndarray:
        return np.where(self.area > 0, _mean_speed(self.waves, config.WAVES), np.nan)

    @cached_property
    def wave_net(self) -> np.ndarray:
        return np.where(self.area > 0, _mean_velocity(self.waves, config.WAVES), np.nan)

    def speeds_at(self, lat: float, lon: float) -> tuple[np.ndarray, np.ndarray]:
        """Current and wave drift speed at one place, in every five-day period."""
        speeds = []
        for field, layer in ((self.currents, config.CURRENTS), (self.waves, config.WAVES)):
            row, col = (int((x + half) * layer.cells_per_degree) for x, half in ((lat, 90), (lon, 180)))
            speeds.append(np.hypot(*codec.decode(field[:, :, row, col], layer.max_speed).T))
        return speeds[0], speeds[1]

    def _to_degrees(self, field: np.ndarray) -> np.ndarray:
        return block_mean(np.where(self.water, field, np.nan), CELLS)


def read(folder: Path) -> Ocean:
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    if manifest["synthetic"]:
        raise SystemExit("The data files hold an invented ocean. Run `python -m pipeline.build` first.")
    layers = (config.CURRENTS, config.WAVES)
    covered = np.zeros(config.CURRENTS.shape, dtype=bool)
    fields = [np.zeros((config.FRAMES, 2, *layer.shape), dtype=np.int8) for layer in layers]
    for tile in manifest["tiles"]:
        row, col = divmod(tile, 360 // config.TILE_DEG)
        mask, *parts = _read_tile(folder / "tiles" / f"{tile}.bin")
        covered[_place(config.CURRENTS, row, col)] = mask
        for field, layer, part in zip(fields, layers, parts, strict=True):
            field[:, :, *_place(layer, row, col)] = part

    places = json.loads((folder / "places.json").read_text(encoding="utf-8"))
    seas = np.frombuffer(_unpack(folder / "seas.bin"), dtype="<u2").reshape(180, 360)
    return Ocean(*fields, water=covered & _is_water(folder), seas=np.array(places["seas"])[seas])


def _read_tile(path: Path) -> list[np.ndarray]:
    """The mask, currents and waves of one tile, without the padding it shares with its neighbours."""
    raw = _unpack(path)
    inside = slice(config.TILE_PAD, -config.TILE_PAD)
    parts, start = [], 0
    for layer, leading in ((config.CURRENTS, ()), (config.CURRENTS, (config.FRAMES, 2)), (config.WAVES, (config.FRAMES, 2))):
        width = config.TILE_DEG * layer.cells_per_degree + 2 * config.TILE_PAD
        shape = (*leading, width, width)
        part = np.frombuffer(raw, np.uint8, count=int(np.prod(shape)), offset=start).reshape(shape)
        start += part.size
        if leading:
            part = codec.undelta(part).view(np.int8)
        parts.append(part[..., inside, inside])
    return parts


def _place(layer: config.Layer, row: int, col: int) -> tuple[slice, slice]:
    size = config.TILE_DEG * layer.cells_per_degree
    return slice(row * size, (row + 1) * size), slice(col * size, (col + 1) * size)


def _is_water(folder: Path) -> np.ndarray:
    """Whether the middle of each current cell lies in the sea, by the coastline the globe draws."""
    per_degree = config.COAST_CELLS_PER_DEGREE
    raw = np.frombuffer(_unpack(folder / "coast.bin"), np.uint8).reshape(180 * per_degree, 360 * per_degree)
    rows, cols = (((np.arange(n) + 0.5) / CELLS * per_degree).astype(int) for n in config.CURRENTS.shape)
    return codec.undelta(raw)[np.ix_(rows, cols)] > 128


def _mean_speed(field: np.ndarray, layer: config.Layer) -> np.ndarray:
    return sum(np.hypot(*codec.decode(frame, layer.max_speed)) for frame in field) / len(field)


def _mean_velocity(field: np.ndarray, layer: config.Layer) -> np.ndarray:
    return sum(codec.decode(frame, layer.max_speed) for frame in field) / len(field)


def _blocks(field: np.ndarray) -> np.ndarray:
    rows, cols = field.shape
    return field.reshape(rows // CELLS, CELLS, cols // CELLS, CELLS)


def _unpack(path: Path) -> bytes:
    return gzip.decompress(path.read_bytes())
