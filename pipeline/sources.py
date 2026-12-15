"""Where the ocean velocities come from: Copernicus Marine, or a made-up ocean for development.

Each source yields, for every 5-day frame, the mean current on the CURRENTS grid and the mean
wave (Stokes) drift on the WAVES grid, as [2, lat, lon] arrays in m/s with NaN where there is no data.
"""

import warnings
from datetime import datetime, time, timedelta
from typing import Protocol

import numpy as np

from . import config
from .grid import block_mean


class OceanSource(Protocol):
    synthetic: bool

    def currents(self, frame: int) -> np.ndarray: ...

    def waves(self, frame: int) -> np.ndarray: ...


class NotLoggedIn(RuntimeError):
    pass


class CopernicusSource:
    """Reads Copernicus Marine through its official toolbox, caching each averaged frame on disk."""

    synthetic = False

    def __init__(self):
        import copernicusmarine

        if not copernicusmarine.login(check_credentials_valid=True):
            raise NotLoggedIn
        self._currents = self._open(copernicusmarine, config.CURRENTS_SOURCE, minimum_depth=0, maximum_depth=0)
        self._waves = self._open(copernicusmarine, config.WAVES_SOURCE)

    def currents(self, frame: int) -> np.ndarray:
        def build() -> np.ndarray:
            mean = self._mean(self._currents, frame, samples_per_day=1)
            return np.stack([block_mean(component, 2) for component in mean])  # 0.125 to 0.25 degrees

        return self._cached("currents", frame, build)

    def waves(self, frame: int) -> np.ndarray:
        def build() -> np.ndarray:
            mean = self._mean(self._waves, frame, config.WAVE_SAMPLES_PER_DAY)
            # 0.2 degree points to 1 degree cells. The source stops at 89.8N/S, hence the padding
            # (899 rows to 900), which leaves the waves 0.1 degrees off-centre: negligible here.
            mean = np.pad(mean, ((0, 0), (0, 900 - mean.shape[1]), (0, 0)), constant_values=np.nan)
            return np.stack([block_mean(component, 5) for component in mean])

        return self._cached("waves", frame, build)

    @staticmethod
    def _open(copernicusmarine, source: config.Source, **selection):
        dataset = copernicusmarine.open_dataset(
            dataset_id=source.dataset_id,
            dataset_version=source.version,
            variables=list(source.variables),
            service="arco-geo-series",
            start_datetime=config.START.isoformat(),
            end_datetime=(config.START + timedelta(days=config.FRAMES * config.FRAME_DAYS)).isoformat(),
            chunk_size_limit=0,  # fetch only the days asked for, not 20-day blocks: 10 times faster
            **selection,
        )
        dataset = dataset.isel(depth=0) if "depth" in dataset.dims else dataset
        dataset = dataset.sortby("latitude")
        assert float(dataset.longitude[0]) < -179.5, "expected longitudes to start at 180W"
        return dataset[list(source.variables)]

    @staticmethod
    def _mean(dataset, frame: int, samples_per_day: int) -> np.ndarray:
        first = datetime.combine(config.START, time()) + timedelta(days=frame * config.FRAME_DAYS)
        step = timedelta(days=1) / samples_per_day
        times = [first + i * step for i in range(config.FRAME_DAYS * samples_per_day)]
        values = dataset.sel(time=times).to_dataarray().transpose("variable", "time", "latitude", "longitude")
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)  # all-NaN cells are land
            return np.nanmean(values.values, axis=1)

    @staticmethod
    def _cached(name: str, frame: int, build) -> np.ndarray:
        path = config.CACHE_DIR / "frames" / f"{config.START}-{name}-{frame:02d}.npy"
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            partial = path.with_suffix(".partial.npy")
            np.save(partial, build().astype(np.float32))
            partial.replace(path)  # so an interrupted download never leaves half a file
        return np.load(path)


class SyntheticSource:
    """Plausible-looking but invented gyres and eddies. The app labels anything built from this."""

    synthetic = True

    def currents(self, frame: int) -> np.ndarray:
        lat, lon = self._grid(config.CURRENTS)
        phase = 2 * np.pi * frame / config.FRAMES
        u = 0.45 * np.cos(np.radians(lat) * 6) * -np.cos(np.radians(lat))
        v = 0.12 * np.sin(np.radians(lon * 3)) * np.cos(np.radians(lat))
        for wave, strength in ((9, 0.10), (17, 0.12), (31, 0.10)):
            x, y = np.radians(lon * wave) + phase * 3, np.radians(lat * wave)
            u += strength * np.sin(x) * np.cos(y + wave) * np.cos(np.radians(lat))
            v -= strength * np.cos(x) * np.sin(y + wave) * np.cos(np.radians(lat))
        return np.stack([u, v])

    def waves(self, frame: int) -> np.ndarray:
        lat, lon = self._grid(config.WAVES)
        u = -0.06 * np.cos(np.radians(lat) * 6) * np.cos(np.radians(lat))
        v = 0.02 * np.sin(np.radians(lon * 2) + 2 * np.pi * frame / config.FRAMES)
        return np.stack([u, v])

    @staticmethod
    def _grid(layer: config.Layer) -> np.ndarray:
        rows, cols = layer.shape
        return np.meshgrid(
            (np.arange(rows) + 0.5) / layer.cells_per_degree - 90,
            (np.arange(cols) + 0.5) / layer.cells_per_degree - 180,
            indexing="ij",
        )
