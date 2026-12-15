"""How closely does the wave drift point the way the waves are heading?

python -m validation.wave_direction
"""

import copernicusmarine
import numpy as np

from pipeline import config

DATES = ["2024-07-15T12:00", "2024-10-15T12:00", "2025-01-15T12:00", "2025-04-15T12:00"]
CLOSE = 45  # degrees


def main() -> None:
    source = config.WAVES_SOURCE
    waves = copernicusmarine.open_dataset(
        dataset_id=source.dataset_id,
        dataset_version=source.version,
        variables=["VMDR", *source.variables],
        service="arco-geo-series",
        start_datetime=DATES[0],
        end_datetime=DATES[-1],
        chunk_size_limit=0,
    )
    close = total = 0.0
    for date in DATES:
        snapshot = waves.sel(time=date).squeeze().load()
        east, north = (snapshot[name] for name in source.variables)
        heading = snapshot.VMDR + 180  # VMDR is where the waves come from
        drift = np.degrees(np.arctan2(east, north))
        angle = abs((drift - heading + 180) % 360 - 180)
        # Weight each cell by its area and by how much drift there is
        weight = np.hypot(east, north) * np.cos(np.radians(snapshot.latitude))
        close += float(weight.where(angle < CLOSE).sum())
        total += float(weight.where(angle.notnull()).sum())
    print(f"{close / total:.0%} of the wave drift is within {CLOSE} degrees of the mean wave direction")


if __name__ == "__main__":
    main()
