import gzip
import json
import sys
from pathlib import Path

import numpy as np
import pytest
import xarray as xr

from pipeline import build, codec, config
from pipeline.grid import block_mean, fill_from_nearest, upsample
from pipeline.sources import CopernicusSource, NotLoggedIn
from workbook import ocean as workbook_ocean

FIXTURES = Path(__file__).parent / "fixtures"


def test_codec_round_trip_is_precise_where_bottles_spend_their_time():
    slow = np.linspace(-0.3, 0.3, 1001)
    assert np.abs(codec.decode(codec.encode(slow, 3.0), 3.0) - slow).max() < 0.008
    assert codec.decode(codec.encode(np.array([0.0, 9.0, -9.0]), 3.0), 3.0).tolist() == [0.0, 3.0, -3.0]


def test_delta_round_trip():
    values = np.random.default_rng(1).integers(-128, 128, (3, 5, 7)).astype(np.int8)
    assert (codec.undelta(codec.delta(values)) == values.astype(np.uint8)).all()


def test_fixture_read_by_the_javascript_tests_is_current():
    """engine.test.js decodes the same file, which keeps both sides of the format honest."""
    expected = json.loads((FIXTURES / "codec.json").read_text())
    encoded = codec.encode(np.linspace(-3.2, 3.2, 60).reshape(6, 10), expected["maxSpeed"])
    packed = codec.pack(codec.delta(encoded))
    assert gzip.decompress((FIXTURES / "codec.bin").read_bytes()) == gzip.decompress(packed)
    assert expected["speeds"] == pytest.approx(codec.decode(encoded, expected["maxSpeed"]).ravel().tolist())


def test_block_mean_ignores_missing_cells():
    field = np.array([[1.0, 3.0, np.nan, np.nan], [np.nan, 2.0, np.nan, np.nan]])
    result = block_mean(field, 2)
    assert result[0, 0] == 2.0
    assert np.isnan(result[0, 1])


def test_fill_reaches_only_so_far_and_crosses_the_dateline():
    field = np.full((3, 12), np.nan)
    field[:, 11] = 5.0
    filled = fill_from_nearest(field, 2)
    assert (filled[:, [0, 1, 9, 10, 11]] == 5.0).all()
    assert np.isnan(filled[:, 2:9]).all()


def test_upsample_preserves_a_smooth_field():
    lon = np.radians(np.arange(36) * 10 + 5)
    fine = upsample(np.tile(np.cos(lon), (18, 1)), 5)
    expected = np.cos(np.radians(np.arange(180) * 2 + 1))
    assert np.abs(fine - expected).max() < 0.02


def test_tiles_overlap_their_neighbours_by_one_cell():
    rows, cols = config.CURRENTS.shape
    field = np.arange(rows * cols).reshape(rows, cols)
    size = config.TILE_DEG * config.CURRENTS.cells_per_degree
    last, first = (build._cut(field, config.CURRENTS, 2, col) for col in (11, 0))
    assert last.shape == (size + 2, size + 2)
    assert (last[:, -2:] == first[:, :2]).all(), "wraps at the dateline"


def test_the_workbook_reads_back_what_the_page_gets(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "FRAMES", 2)
    random = np.random.default_rng(1)
    currents, waves = (
        random.uniform(-layer.max_speed, layer.max_speed, (2, 2, *layer.shape)) for layer in (config.CURRENTS, config.WAVES)
    )
    (tmp_path / "tiles").mkdir()
    tiles = build._write_tiles(tmp_path, currents, waves, np.ones(config.CURRENTS.shape, dtype=bool))
    coast = np.full((1800, 3600), 255, dtype=np.uint8)
    coast[:900] = 0  # the southern half is land
    (tmp_path / "coast.bin").write_bytes(codec.pack(codec.delta(coast)))
    (tmp_path / "seas.bin").write_bytes(codec.pack(np.zeros((180, 360), dtype="<u2")))
    build._write_json(tmp_path / "places.json", {"seas": ["Test Sea"], "towns": []})
    build._write_json(tmp_path / "manifest.json", {"synthetic": False, "tiles": tiles})

    ocean = workbook_ocean.read(tmp_path)
    assert (ocean.currents == codec.encode(currents, config.CURRENTS.max_speed)).all()
    assert (ocean.waves == codec.encode(waves, config.WAVES.max_speed)).all()
    assert ocean.area.sum() == pytest.approx(2 * np.pi * 6371**2), "half of the Earth"
    assert np.isnan(ocean.current_speed[:90]).all() and np.isfinite(ocean.current_speed[90:]).all()
    current, _ = ocean.speeds_at(45.1, -120.1)
    assert current[1] == pytest.approx(np.hypot(*currents[1, :, 540, 239]), abs=0.05)


def test_missing_water_stands_still_and_unreachable_water_is_marked():
    currents = np.full((1, 2, 720, 1440), np.nan)
    currents[..., 360:, :] = 0.5
    covered = build._covered(currents)
    assert covered[360 - config.CURRENT_FILL_CELLS, 0]
    assert not covered[360 - config.CURRENT_FILL_CELLS - 1, 0]
    filled = build._fill(currents, config.CURRENT_FILL_CELLS)
    assert filled[0, 0, 0, 0] == 0
    assert filled[0, 0, 358, 0] == 0.5


class FakeToolbox:
    """Stands in for copernicusmarine, with the grids the two real datasets have."""

    def __init__(self, logged_in=True):
        self.logged_in = logged_in

    def login(self, check_credentials_valid):
        assert check_credentials_valid
        return self.logged_in

    def open_dataset(self, dataset_id, variables, start_datetime, end_datetime, **_):
        waves = dataset_id == config.WAVES_SOURCE.dataset_id
        hours = np.timedelta64(3 if waves else 24, "h")
        times = np.arange(np.datetime64(start_datetime, "ns"), np.datetime64("2024-07-20", "ns"), hours)
        lat = np.linspace(89.8, -89.8, 899) if waves else np.linspace(-89.9375, 89.9375, 1440)
        lon = np.arange(1800) / 5 - 180 if waves else np.arange(2880) / 8 - 179.9375
        days = ((times - times[0]) / np.timedelta64(1, "D")).astype(np.float32)
        dims, coords = ["time", "latitude", "longitude"], {"time": times, "latitude": lat, "longitude": lon}
        field = np.broadcast_to(days[:, None, None], (len(times), len(lat), len(lon))).copy()
        field[:, np.abs(lat) < 10] = np.nan
        data = xr.DataArray(field, coords, dims)
        if not waves:
            data = data.expand_dims(depth=[0.0], axis=1)
        return xr.Dataset({variables[0]: data, variables[1]: data * 0 + data.latitude / 100})


def test_copernicus_source_averages_the_right_days_onto_the_right_grid(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "copernicusmarine", FakeToolbox())
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)
    source = CopernicusSource()

    currents = source.currents(1)  # days 5 to 9
    assert currents.shape == (2, *config.CURRENTS.shape)
    assert currents[0, 0, 0] == 7
    assert currents[1, -1, 0] > 0 > currents[1, 0, 0], "south comes first"
    assert np.isnan(currents[0, 360, 0])

    waves = source.waves(1)  # 00:00 and 12:00 on days 5 to 9
    assert waves.shape == (2, *config.WAVES.shape)
    assert waves[0, 0, 0] == 7.25
    assert waves[1, 30, 0] == pytest.approx(-0.594, abs=0.01)

    monkeypatch.setattr(CopernicusSource, "_mean", None)
    assert (source.currents(1)[0, 0] == 7).all(), "a second run reads the cache"


def test_copernicus_source_asks_for_a_login(monkeypatch):
    monkeypatch.setitem(sys.modules, "copernicusmarine", FakeToolbox(logged_in=False))
    with pytest.raises(NotLoggedIn):
        CopernicusSource()
