"""Array helpers. Grids are [lat, lon], south to north and 180W to 180E."""

import numpy as np
from scipy.ndimage import distance_transform_edt


def block_mean(field: np.ndarray, size: int) -> np.ndarray:
    """Average size x size blocks, ignoring NaN. A block with no data stays NaN."""
    rows, cols = field.shape
    blocks = field.reshape(rows // size, size, cols // size, size)
    valid = np.isfinite(blocks)
    count = valid.sum(axis=(1, 3))
    total = np.where(valid, blocks, 0).sum(axis=(1, 3))
    return np.divide(total, count, out=np.full(count.shape, np.nan), where=count > 0)


def fill_from_nearest(field: np.ndarray, max_cells: float) -> np.ndarray:
    """Copy the nearest valid value into NaN cells up to max_cells away, across the dateline."""
    if np.isfinite(field).all() or not np.isfinite(field).any():
        return field
    pad = min(int(np.ceil(max_cells)), field.shape[1])
    wrapped = np.pad(field, ((0, 0), (pad, pad)), mode="wrap")
    distance, (rows, cols) = distance_transform_edt(np.isnan(wrapped), return_indices=True)
    filled = np.where(distance <= max_cells, wrapped[rows, cols], np.nan)
    return filled[:, pad:-pad]


def upsample(field: np.ndarray, factor: int) -> np.ndarray:
    """Bilinear interpolation onto a grid `factor` times finer, across the dateline."""
    rows, cols = field.shape
    y = np.clip((np.arange(rows * factor) + 0.5) / factor - 0.5, 0, rows - 1)
    x = (np.arange(cols * factor) + 0.5) / factor - 0.5
    y0, x0 = np.floor(y).astype(int), np.floor(x).astype(int)
    fy, fx = (y - y0)[:, None], (x - x0)[None, :]
    y1, x1 = np.minimum(y0 + 1, rows - 1), (x0 + 1) % cols
    x0 %= cols
    south = field[np.ix_(y0, x0)] * (1 - fx) + field[np.ix_(y0, x1)] * fx
    north = field[np.ix_(y1, x0)] * (1 - fx) + field[np.ix_(y1, x1)] * fx
    return south * (1 - fy) + north * fy
