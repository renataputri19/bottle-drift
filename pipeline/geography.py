"""Coastlines, sea names and coastal towns, from Natural Earth (public domain)."""

import json
import urllib.request
from dataclasses import dataclass

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt, gaussian_filter

from . import config

NATURAL_EARTH = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson"

SHORTER_NAMES = {"United States of America": "United States"}


@dataclass(frozen=True)
class Geography:
    coast: np.ndarray  # uint8 distance to the coast: 0 = far inland, 255 = far offshore
    seas: np.ndarray  # uint16 index into sea_names, 1 degree grid
    sea_names: list[str]
    places: list[list]  # [name, country, lat, lon]


def load() -> Geography:
    land = _rasterise([f["geometry"] for f in _features("ne_10m_land")], config.MASK_CELLS_PER_DEGREE)
    coast_distance = _distance_to_coast(land)
    seas, sea_names = _seas()
    return Geography(
        coast=_encode_distance(coast_distance),
        seas=seas,
        sea_names=sea_names,
        places=_coastal_places(coast_distance),
    )


def _features(name: str) -> list[dict]:
    path = config.CACHE_DIR / "natural-earth" / f"{name}.geojson"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(f"{NATURAL_EARTH}/{name}.geojson", timeout=120) as response:
            path.write_bytes(response.read())
    return json.loads(path.read_text(encoding="utf-8"))["features"]


def _polygons(geometry: dict) -> list:
    return geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]


def _rasterise(geometries: list[dict], cells_per_degree: int) -> np.ndarray:
    image = Image.new("1", (360 * cells_per_degree, 180 * cells_per_degree))
    draw = ImageDraw.Draw(image)
    for geometry in geometries:
        for outline, *holes in _polygons(geometry):
            for ring, value in [(outline, 1), *((hole, 0) for hole in holes)]:
                # The image is filled south-up, so row 0 is already the South Pole
                draw.polygon(
                    [((x + 180) * cells_per_degree, (y + 90) * cells_per_degree) for x, y, *_ in ring],
                    fill=value,
                )
    return np.asarray(image)


def _distance_to_coast(land: np.ndarray) -> np.ndarray:
    """Distance in COAST grid cells: positive over water, negative over land."""
    size = config.MASK_CELLS_PER_DEGREE // config.COAST_CELLS_PER_DEGREE
    pad = config.COAST_RANGE * size
    wrapped = np.pad(land, ((0, 0), (pad, pad)), mode="wrap")
    signed = distance_transform_edt(~wrapped) - distance_transform_edt(wrapped)
    signed = gaussian_filter(signed, 1.5)  # rounds off the stair steps of the pixel grid
    rows, cols = land.shape
    blocks = signed[:, pad:-pad].reshape(rows // size, size, cols // size, size)
    return blocks.mean(axis=(1, 3)) / size


def _encode_distance(distance: np.ndarray) -> np.ndarray:
    return np.clip(np.rint(128 + distance / config.COAST_RANGE * 127), 0, 255).astype(np.uint8)


def _seas() -> tuple[np.ndarray, list[str]]:
    """Name every 1 degree cell after the smallest named sea that covers it."""
    features = [f for f in _features("ne_10m_geography_marine_polys") if f["properties"]["name"]]
    masks = [(_rasterise([f["geometry"]], 1), f["properties"]["name"]) for f in features]
    masks.sort(key=lambda item: item[0].sum(), reverse=True)
    names = ["open ocean"]
    seas = np.zeros((180, 360), dtype=np.uint16)
    for mask, name in masks:
        if mask.any():
            names.append(name.title() if name.isupper() else name)
            seas[mask] = len(names) - 1
    return seas, names


def _coastal_places(coast_distance: np.ndarray) -> list[list]:
    cells = config.COAST_CELLS_PER_DEGREE
    places = []
    for feature in _features("ne_10m_populated_places_simple"):
        town = feature["properties"]
        lat, lon = town["latitude"], town["longitude"]
        row = min(int((lat + 90) * cells), 180 * cells - 1)
        distance = coast_distance[row, int((lon + 180) * cells) % (360 * cells)]
        if distance > -config.COASTAL_TOWN_CELLS:
            country = SHORTER_NAMES.get(town["adm0name"], town["adm0name"])
            places.append([town["name"], country, round(lat, 2), round(lon, 2)])
    return sorted(places)
