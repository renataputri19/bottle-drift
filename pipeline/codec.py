"""The binary format shared with the browser (web/js/engine/codec.js).

A speed becomes one signed byte on a square-root scale: slow water, where a bottle spends most
of its life, keeps millimetre-per-second precision while the Gulf Stream still fits. Each row is
then stored as differences between neighbouring cells, which makes smooth fields gzip well.
"""

import gzip

import numpy as np


def encode(velocity: np.ndarray, max_speed: float) -> np.ndarray:
    scaled = np.sqrt(np.minimum(np.abs(velocity) / max_speed, 1))
    return np.rint(np.copysign(scaled * 127, velocity)).astype(np.int8)


def decode(encoded: np.ndarray, max_speed: float) -> np.ndarray:
    scaled = encoded.astype(np.float64) / 127
    return np.copysign(scaled**2 * max_speed, encoded)


def delta(values: np.ndarray) -> np.ndarray:
    """Difference along the last axis, wrapping like the browser's 8-bit integers do."""
    values = values.astype(np.uint8)
    return np.diff(values, axis=-1, prepend=np.zeros_like(values[..., :1]))


def undelta(values: np.ndarray) -> np.ndarray:
    return np.cumsum(values, axis=-1, dtype=np.uint8)


def pack(*arrays: np.ndarray) -> bytes:
    raw = b"".join(np.ascontiguousarray(a).tobytes() for a in arrays)
    return gzip.compress(raw, compresslevel=9, mtime=0)
