"""Every number the pipeline depends on, in one place."""

from dataclasses import dataclass
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CACHE_DIR = ROOT / "cache"
OUTPUT_DIR = ROOT / "web" / "data"

# --- Period -----------------------------------------------------------------
# One full year, so the app can repeat it for longer drifts. This year overlaps NOAA's
# quality-controlled drifter archive, which is what the simulator is validated against.
START = date(2024, 7, 1)
FRAME_DAYS = 5
FRAMES = 73  # 73 x 5 days = 365 days

# --- Tiles ------------------------------------------------------------------
# A bottle only needs the water around it, so the ocean is cut into 30 degree tiles and each
# tile holds the whole year. Tiles overlap by one cell so interpolation never needs a neighbour.
TILE_DEG = 30
TILE_PAD = 1


@dataclass(frozen=True)
class Layer:
    """A velocity field on a regular global grid, stored as one signed byte per component."""

    name: str
    cells_per_degree: int
    max_speed: float  # m/s represented by the largest byte value

    @property
    def shape(self) -> tuple[int, int]:
        return 180 * self.cells_per_degree, 360 * self.cells_per_degree


CURRENTS = Layer("currents", cells_per_degree=4, max_speed=3.0)
WAVES = Layer("waves", cells_per_degree=1, max_speed=0.6)
FLOW = Layer("flow", cells_per_degree=2, max_speed=3.0)  # currents + waves, only for drawing


@dataclass(frozen=True)
class Source:
    """A Copernicus Marine dataset and the citation its licence requires."""

    title: str
    dataset_id: str
    version: str
    variables: tuple[str, str]
    doi: str


CURRENTS_SOURCE = Source(
    title="Global Total (COPERNICUS-GLOBCURRENT), Ekman and Geostrophic currents at the Surface and 15m",
    dataset_id="cmems_obs-mob_glo_phy-cur_my_0.125deg_P1D-m",
    version="202611",
    variables=("uo", "vo"),
    doi="10.48670/mds-00327",
)
WAVES_SOURCE = Source(
    title="Global Ocean Waves Reanalysis",
    dataset_id="cmems_mod_glo_wav_my_0.2deg_PT3H-i",
    version="202411",
    variables=("VSDX", "VSDY"),
    doi="10.48670/moi-00022",
)
WAVE_SAMPLES_PER_DAY = 2  # of the 8 available; plenty for a 5-day mean

# --- Calibration ------------------------------------------------------------
# Fitted to real drifters by validation/validate.js, which prints the values to put here.


@dataclass(frozen=True)
class Calibration:
    wave_share: float  # how much of the published wave drift to add to the current
    eddy_speed: float  # m/s, typical speed of the motion the data is too coarse to show
    eddy_memory: float  # days before that motion forgets its direction


CALIBRATION = Calibration(wave_share=0.40, eddy_speed=0.114, eddy_memory=1.3)

# --- Coastline --------------------------------------------------------------
# The land mask is drawn at 0.05 degrees, then stored at 0.1 degrees as a distance to the
# coast, which stays sharp when the globe is zoomed in.
MASK_CELLS_PER_DEGREE = 20
COAST_CELLS_PER_DEGREE = 10
COAST_RANGE = 32  # distance, in 0.1 degree cells, represented by the full byte range
CURRENT_FILL_CELLS = 4  # extend currents this far into cells the satellites cannot resolve
COASTAL_TOWN_CELLS = 10  # a town this close to the coast can be named when a bottle lands
