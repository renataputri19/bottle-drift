"""Puts the simulator's data into an Excel workbook that people can read, filter and check.

    node validation/validate.js      writes validation/tests.csv
    node workbook/journey.js         writes workbook/journey.csv
    python -m workbook.build         writes bottle-drift-data.xlsx

Summaries are live formulas over the data sheets. Their results are also worked out here and stored
next to them, so programs that cannot calculate (previews, for example) still show the numbers.
"""

import csv
from datetime import date, datetime, timedelta
from pathlib import Path

import numpy as np
import xlsxwriter
from xlsxwriter.utility import xl_rowcol_to_cell

from pipeline import config
from workbook import ocean as reader
from workbook.ocean import Ocean

OUTPUT = config.ROOT / "bottle-drift-data.xlsx"
TESTS = config.ROOT / "validation" / "tests.csv"
JOURNEY = config.ROOT / "workbook" / "journey.csv"

KM_PER_DAY = 86.4  # 1 m/s for a whole day, in km
SMALLEST_SEA = 300_000  # km2; smaller seas are in "Ocean data" but not summarised

INK, MUTED, RULE = "#10262F", "#55676D", "#D5DADB"
HEADER, LAND, INPUT = "#E4EEF1", "#E9E4D8", "#FFF6D6"
SEA_RAMP = ("#EAF4F8", "#4F9FC4", "#08304F")  # slow, middling, fast: one hue, light to dark
BLUE, ORANGE, AQUA, YELLOW = "#257DE0", "#F47230", "#00B894", "#F2A600"

PLACES = [  # name, lat, lon, what to look for, colour in the chart or None
    ("Gulf Stream, Florida", 27.1, -79.6, "Fast all year", BLUE),
    ("Somali coast", 9.0, 52.0, "Races in the summer monsoon, much slower the rest of the year", ORANGE),
    ("Java Sea", -5.4, 110.0, "Fastest during the wet monsoon, November to April", AQUA),
    ("North Pacific garbage patch", 32.0, -145.0, "Slow all year; floating plastic collects here", YELLOW),
    ("Agulhas, South Africa", -34.0, 27.0, "One of the strongest currents on Earth", None),
    ("Kuroshio, Japan", 34.5, 140.0, "The Pacific's version of the Gulf Stream", None),
    ("South of Bali", -9.4, 115.0, "Changes from month to month", None),
    ("Southern Ocean", -50.0, 60.0, "The strongest waves in this list", None),
]


class Book:
    """The workbook with its house style: one font, and formats by name."""

    STYLES = {
        "text": {},
        "note": {"indent": 1},
        "muted": {"font_color": MUTED},
        "muted_right": {"font_color": MUTED, "align": "right"},
        "title": {"bold": True, "font_size": 18},
        "heading": {"bold": True, "font_size": 12},
        "header": {"bold": True, "bg_color": HEADER, "bottom": 1, "bottom_color": INK, "text_wrap": True, "valign": "vcenter"},
        "header_right": {"align": "right"},  # over numbers
        "header_note": {"indent": 1},
        "link": {"font_color": "#1F5FA8", "underline": 1, "valign": "top"},
        "whole": {"num_format": "#,##0"},
        "one": {"num_format": "#,##0.0"},
        "two": {"num_format": "0.00"},
        "three": {"num_format": "0.000"},
        "percent": {"num_format": "0%"},
        "date": {"num_format": "d mmm yyyy", "align": "right"},
        "date_left": {"num_format": "d mmm yyyy", "align": "left"},
        "identifier": {"num_format": "0", "align": "left"},
        "input": {"num_format": "0%", "bg_color": INPUT, "font_color": "#0000FF", "border": 1, "border_color": RULE},
        "bold_whole": {"num_format": "#,##0", "bold": True},
        "degree": {"font_size": 8, "font_color": MUTED, "align": "left", "valign": "vcenter"},
        "cell": {"num_format": ";;;"},  # the colour speaks; click the cell to read the number
        "land": {"bg_color": LAND},
    }

    def __init__(self, path: Path):
        self.file = xlsxwriter.Workbook(path)
        self.file.set_properties({"title": "Bottle Drift: the data", "created": datetime(*config.START.timetuple()[:3])})
        base = {"font_name": "Arial", "font_size": 10, "font_color": INK}
        self.file.formats[0].set_font_name("Arial")
        self.file.formats[0].set_font_size(10)
        self.styles = {}
        for name, extra in self.STYLES.items():
            parent = self.STYLES["header"] if name.startswith("header") else {}
            self.styles[name] = self.file.add_format(base | parent | extra)

    def __getitem__(self, style: str):
        return self.styles[style]

    def sheet(self, name: str, title: str, *notes: str, tab: str = INK):
        """A sheet with its title in A1 and one line of explanation per row below it."""
        sheet = self.file.add_worksheet(name)
        sheet.hide_gridlines(2)
        sheet.set_tab_color(tab)
        sheet.set_landscape()
        sheet.fit_to_pages(1, 0)
        sheet.set_row(0, 28)
        sheet.write(0, 0, title, self["title"])
        for row, note in enumerate(notes, start=1):
            sheet.write(row, 0, note, self["muted"])
        return sheet

    def headers(self, sheet, row: int, names, text_columns: int = 1) -> None:
        """Column names, right-aligned over numbers; the first `text_columns` hold text."""
        for col, name in enumerate(names):
            sheet.write(row, col, name, self["header" if col < text_columns else "header_right"])

    def chart(self, kind: dict, title: str, x: dict, y: dict, size: tuple[int, int]):
        font = {"name": "Arial", "size": 9, "color": MUTED, "bold": False}
        axis = {"num_font": font, "name_font": font, "line": {"color": RULE}, "major_tick_mark": "none"}
        chart = self.file.add_chart(kind)
        chart.set_title({"name": title, "name_font": {"name": "Arial", "size": 12, "color": INK}, "overlay": False})
        chart.set_x_axis(axis | {"major_gridlines": {"visible": False}} | x)
        chart.set_y_axis(axis | {"major_gridlines": {"visible": True, "line": {"color": "#ECEFF0"}}} | y)
        chart.set_legend({"position": "bottom", "font": font | {"color": INK}})
        chart.set_chartarea({"border": {"color": RULE}})
        chart.set_size({"width": size[0], "height": size[1]})
        return chart


def main() -> None:
    print("Reading the ocean")
    ocean = reader.read(config.OUTPUT_DIR)
    tests, journey = _read_csv(TESTS), _read_csv(JOURNEY)

    book = Book(OUTPUT)
    start = book.sheet("Start here", "Bottle Drift: the data")
    _map(book, "Current map", "How fast the surface current flows", ocean.current_speed, (0, 0.25, 0.8), ocean.area)
    _map(book, "Wave map", "How fast the waves push things along", ocean.wave_speed, (0, 0.07, 0.15), ocean.area)
    _places(book, ocean)
    _seas(book, ocean)
    _journey(book, journey)
    accuracy = _accuracy(book, tests)
    _ocean_data(book, ocean)
    _tests(book, tests)
    _start(book, start, ocean, accuracy)
    book.file.close()
    print(f"Wrote {OUTPUT} ({OUTPUT.stat().st_size / 1e6:.1f} MB)")


# --- Sheets -----------------------------------------------------------------


def _start(book: Book, sheet, ocean: Ocean, accuracy: dict) -> None:
    sheet.set_column(0, 0, 34)
    sheet.set_column(1, 1, 16)
    sheet.set_column(2, 2, 132)
    sheet.write(1, 0, "What the simulator knows about the ocean, from July 2024 to June 2025, and how well it does.", book["muted"])

    row = _heading(book, sheet, 3, "The sheets", "", "What you see")
    guide = {
        "Current map": "The whole ocean, coloured by the average speed of the surface current.",
        "Wave map": "The same for the slow push of the waves.",
        "Places over time": "Eight places through the year: which stay fast, which change with the monsoon, which hardly move.",
        "By sea": "Every large sea, from the fastest to the slowest water.",
        "One bottle": "A bottle dropped south of Bali, day by day, until it reaches Madagascar. Shows the sum that moves it.",
        "Accuracy": "How far the simulator was from real ocean buoys. Every number is worked out from the last sheet.",
        "Ocean data": "The numbers behind the maps: one row for every square degree of ocean. Use the filter buttons.",
        "Buoy tests": "All the tests against real buoys, one row each.",
    }
    for name, text in guide.items():
        sheet.write_url(row, 0, f"internal:'{name}'!A1", book["link"], name)
        sheet.write(row, 2, text, book["note"])
        row += 1

    area = ocean.area
    current = np.nansum(ocean.current_speed * area) / area.sum()
    wave = np.nansum(ocean.wave_speed * area) / area.sum()
    row = _heading(book, sheet, row + 1, "Key numbers", "", "Meaning")
    speed_row = row + 1
    facts = [
        ("Ocean covered, million km²", "=SUM(grid_area)/1000000", area.sum() / 1e6, "whole", "Nearly all of it. Very narrow bays and water without data are left out."),
        ("Average current, m/s", "=SUMPRODUCT(grid_area,grid_current)/SUM(grid_area)", current, "two", "Averaged over the year and the whole ocean, counting large cells for more than small ones."),
        ("Average current, km per day", f"=B{speed_row + 1}*{KM_PER_DAY}", current * KM_PER_DAY, "whole", "How far that would carry a bottle in one day, if it kept the same direction."),
        ("Average wave push, m/s", "=SUMPRODUCT(grid_area,grid_wave)/SUM(grid_area)", wave, "two", "Known as Stokes drift. The bottle feels 40% of it, because that matched real buoys best."),
        ("Real buoys tested", "=SUMPRODUCT(--(FREQUENCY(test_buoy,test_buoy)>0))", accuracy["buoys"], "whole", "None of these were used to tune the simulator."),
        ("Buoy moved in 10 days, km", "=Accuracy!B9", accuracy["moved"], "whole", "The middle value: half of the buoys moved less, half moved more."),
        ("Simulator was off by, km", "=Accuracy!E9", accuracy["error"], "whole", "Also the middle value, after 10 days."),
    ]
    for label, formula, value, style, meaning in facts:
        sheet.write(row, 0, label, book["text"])
        sheet.write_formula(row, 1, formula, book[style], value)
        sheet.write(row, 2, meaning, book["note"])
        row += 1

    row = _heading(book, sheet, row + 1, "Words", "", "Meaning")
    for word, meaning in {
        "Current": "The flow of the water at the surface, from satellites and wind.",
        "Wave push": "Every passing wave moves floating things forward a little. Scientists call this Stokes drift.",
        "m/s": "Metres per second. 0.1 m/s is about 9 km in a day; 1 m/s is walking pace, about 86 km in a day.",
        "East and north": "Direction is stored as two speeds. East +0.3 means moving east; −0.3 means moving west. North works the same way.",
        "Net flow": "What is left after a year of back and forth. A fast current that keeps turning round has a small net flow.",
    }.items():
        sheet.write(row, 0, word, book["text"])
        sheet.write(row, 2, meaning, book["note"])
        row += 1

    row = _heading(book, sheet, row + 1, "Where it comes from", "", "")
    for label, text in (
        ("Currents", f"Copernicus Marine, {config.CURRENTS_SOURCE.title}. https://doi.org/{config.CURRENTS_SOURCE.doi}"),
        ("Waves", f"Copernicus Marine, {config.WAVES_SOURCE.title}. https://doi.org/{config.WAVES_SOURCE.doi}"),
        ("Buoys", "NOAA Global Drifter Program, buoys that have lost their sea anchor (CC BY 4.0)."),
        ("Sea names and coastline", "Natural Earth (public domain)."),
        ("Why it is summarised", "One day of the original currents is 4 million points. An Excel sheet has 1 million rows."),
        ("What was done", "The page uses 5-day averages on a grid of 0.25° (currents) and 1° (waves). This file averages those to 1°."),
        ("Under sea ice", "Water under seasonal ice has no current in the source and counts as still, so polar seas look slower."),
        ("Required credit", "Generated using E.U. Copernicus Marine Service Information."),
    ):
        sheet.write(row, 0, label, book["text"])
        sheet.write_string(row, 2, text, book["note"])
        row += 1
    sheet.activate()


def _map(book: Book, name: str, title: str, speed: np.ndarray, scale: tuple, area: np.ndarray) -> None:
    """The world with one small coloured cell for every square degree, north at the top."""
    sheet = book.sheet(
        name, title, "Average over July 2024 to June 2025, in metres per second. Click any cell to read its speed in the formula bar. "
        "Beige is land, or water without data.",
        tab=SEA_RAMP[1],
    )
    top, left = 7, 1
    sheet.set_column_pixels(0, 0, 46)
    sheet.set_column_pixels(left, left + 359, 4)

    sheet.write(3, 0, "Slow", book["degree"])
    steps = 8
    for i in range(steps):
        value = scale[2] * i / (steps - 1)
        fill = book.file.add_format({"bg_color": _ramp(value, scale)})
        label = f"{value:.2f}" + (" or more" if i == steps - 1 else "")
        sheet.merge_range(3, left + 12 * i, 3, left + 12 * i + 11, "", fill)
        sheet.merge_range(4, left + 12 * i, 4, left + 12 * i + 11 + (12 if i == steps - 1 else 0), label, book["degree"])

    for lon in range(-180, 180, 30):
        label = "0°" if lon == 0 else f"{abs(lon)}° {'W' if lon < 0 else 'E'}"
        column = left + lon + 180
        sheet.merge_range(top - 1, column, top - 1, column + 29, label, book["degree"])
    for row in range(180):
        sheet.set_row_pixels(top + row, 4)
        for col in range(360):
            value = speed[179 - row, col]
            if np.isfinite(value) and area[179 - row, col] > 0:
                sheet.write_number(top + row, left + col, round(float(value), 3), book["cell"])
            else:
                sheet.write_blank(top + row, left + col, None, book["land"])
    for lat in range(90, -90, -30):
        label = "Equator" if lat == 0 else f"{abs(lat)}° {'N' if lat > 0 else 'S'}"
        sheet.merge_range(top + 90 - lat, 0, top + 90 - lat + 5, 0, label, book["degree"])
    sheet.conditional_format(top, left, top + 179, left + 359, {
        "type": "3_color_scale",
        "min_type": "num", "mid_type": "num", "max_type": "num",
        "min_value": scale[0], "mid_value": scale[1], "max_value": scale[2],
        "min_color": SEA_RAMP[0], "mid_color": SEA_RAMP[1], "max_color": SEA_RAMP[2],
    })


def _places(book: Book, ocean: Ocean) -> None:
    sheet = book.sheet(
        "Places over time", "Eight places through the year",
        "Speed in metres per second. Every row is the average of five days, which is also what the simulator uses.", tab=AQUA,
    )
    count = len(PLACES)
    first = 33  # row of the first date
    dates = [config.START + timedelta(days=config.FRAME_DAYS * i) for i in range(config.FRAMES)]
    last = first + len(dates) - 1
    sheet.set_column(0, 0, 13)
    sheet.set_column(1, count, 13.5)
    sheet.set_column(count + 1, count + 1, 3)
    sheet.set_column(count + 2, 2 * count + 1, 13.5)

    series = [ocean.speeds_at(lat, lon) for _, lat, lon, *_ in PLACES]
    for block, heading in enumerate(("Surface current", "Wave push")):
        offset = 1 + block * (count + 1)
        sheet.write(25, offset, heading, book["heading"])
        for i, (name, lat, lon, note, _) in enumerate(PLACES):
            col = offset + i
            speeds = series[i][block]
            column = xl_rowcol_to_cell(first, col) + ":" + xl_rowcol_to_cell(last, col)
            sheet.write(26, col, name, book["header_right"])
            sheet.write(27, col, _position(lat, lon), book["muted_right"])
            sheet.write_formula(28, col, f"=AVERAGE({column})", book["two"], _rounded(speeds, 3).mean())
            sheet.write_formula(29, col, f"=MIN({column})", book["two"], _rounded(speeds, 3).min())
            sheet.write_formula(30, col, f"=MAX({column})", book["two"], _rounded(speeds, 3).max())
            sheet.write_column(first, col, _rounded(speeds, 3), book["two"])
    for row, label in ((26, "Place"), (27, "Position"), (28, "Average"), (29, "Slowest"), (30, "Fastest")):
        sheet.write(row, 0, label, book["header" if row == 26 else "text"])
    sheet.set_row(26, 40)
    sheet.write(first - 1, 0, "Five days from", book["heading"])
    for row, day in enumerate(dates, start=first):
        sheet.write_datetime(row, 0, day, book["date_left"])

    chart = book.chart(
        {"type": "line"}, "Surface current, m/s",
        x={"date_axis": True, "num_format": "mmm yy", "major_unit": 1, "major_unit_type": "months"},
        y={"min": 0, "num_format": "0.0"}, size=(860, 400),
    )
    for i, (name, *_, colour) in enumerate(PLACES):
        if colour:
            chart.add_series({
                "name": name, "line": {"color": colour, "width": 2},
                "categories": ["Places over time", first, 0, last, 0], "values": ["Places over time", first, i + 1, last, i + 1],
            })
    sheet.insert_chart(3, 0, chart, {"description": "Surface current through the year at four places"})

    sheet.write(3, 9, "What to look for", book["heading"])
    for row, (name, _, _, note, _) in enumerate(PLACES, start=4):
        sheet.write(row, 9, f"{name}: {note[0].lower()}{note[1:]}.", book["text"])


def _seas(book: Book, ocean: Ocean) -> None:
    sheet = book.sheet(
        "By sea", "Which seas move the fastest",
        f"Seas larger than {SMALLEST_SEA:,} km². Worked out from the sheet \"Ocean data\"; averages count large cells for more.", tab=AQUA,
    )
    sheet.set_column(0, 0, 26)
    sheet.set_column(1, 4, 15)
    sheet.set_row(3, 42)
    book.headers(sheet, 3, ("Sea", "Area, million km²", "Average current, m/s", "That is, km per day", "Average wave push, m/s"))

    rows = []
    for name in np.unique(ocean.seas):
        inside = ocean.seas == name
        area = ocean.area[inside].sum()
        if area >= SMALLEST_SEA and name != "open ocean":  # "open ocean" is everything Natural Earth does not name
            averages = [np.nansum((field * ocean.area)[inside]) / area for field in (ocean.current_speed, ocean.wave_speed)]
            rows.append((str(name), area, *averages))
    rows.sort(key=lambda row: -row[2])
    for row, (name, area, current, wave) in enumerate(rows, start=4):
        here = f"A{row + 1}"
        sheet.write(row, 0, name, book["text"])
        sheet.write_formula(row, 1, f"=SUMIFS(grid_area,grid_sea,{here})/1000000", book["two"], area / 1e6)
        sheet.write_formula(row, 2, f"=SUMPRODUCT((grid_sea={here})*grid_area*grid_current)/SUMIFS(grid_area,grid_sea,{here})", book["two"], current)
        sheet.write_formula(row, 3, f"=C{row + 1}*{KM_PER_DAY}", book["whole"], current * KM_PER_DAY)
        sheet.write_formula(row, 4, f"=SUMPRODUCT((grid_sea={here})*grid_area*grid_wave)/SUMIFS(grid_area,grid_sea,{here})", book["two"], wave)
    sheet.freeze_panes(4, 1)

    last = 3 + len(rows)
    chart = book.chart(
        {"type": "bar"}, "Average surface current, m/s",
        x={"min": 0, "major_unit": 0.1, "num_format": "0.0", "major_gridlines": {"visible": True, "line": {"color": "#ECEFF0"}}},
        y={"reverse": True, "major_gridlines": {"visible": False}}, size=(620, 20 * len(rows) + 90),
    )
    chart.add_series({
        "name": "Average current", "fill": {"color": BLUE}, "gap": 45,
        "categories": ["By sea", 4, 0, last, 0], "values": ["By sea", 4, 2, last, 2],
    })
    chart.set_legend({"none": True})
    sheet.insert_chart(3, 6, chart, {"description": "Average surface current of every large sea, fastest first"})


def _journey(book: Book, journey: dict) -> None:
    days = len(journey["day"])
    sheet = book.sheet(
        "One bottle", "One bottle, from Bali to Madagascar",
        f"Dropped at {_position(journey['lat'][0], journey['lon'][0])} on {config.START.day} {config.START:%B %Y}. "
        f"It washed ashore after {journey['day'][-1]:.0f} days and {journey['travelled_km'][-1]:,.0f} km.",
        "Bottle's speed = current + a share of the wave push. The page does this sum for every hour; here you see it once a day.",
        tab=ORANGE,
    )
    sheet.write(4, 0, "Share of the wave push", book["text"])
    sheet.write_number(4, 3, config.CALIBRATION.wave_share, book["input"])
    sheet.write(4, 4, "Fitted to real buoys. Change it to see the bottle's speed change; the path itself comes from the page.", book["muted"])
    sheet.set_column(0, 0, 9)
    sheet.set_column(1, 1, 13)
    sheet.set_column(2, 12, 11)

    head, first = 6, 7
    last = first + days - 1
    sheet.set_row(head, 56)
    names = (
        "Day", "Date", "Latitude", "Longitude", "Travelled so far, km", "Current east, m/s", "Current north, m/s",
        "Wave push east, m/s", "Wave push north, m/s", "Bottle east, m/s", "Bottle north, m/s", "Bottle speed, m/s", "That is, km per day",
    )
    book.headers(sheet, head, names, text_columns=0)
    share = config.CALIBRATION.wave_share
    for i in range(days):
        row, r = first + i, first + i + 1
        values = {name: column[i] for name, column in journey.items()}
        east = values["current_east"] + share * values["wave_east"]
        north = values["current_north"] + share * values["wave_north"]
        speed = float(np.hypot(east, north))
        sheet.write_number(row, 0, values["day"], book["one" if i == days - 1 else "whole"])
        sheet.write_datetime(row, 1, config.START + timedelta(days=int(values["day"])), book["date"])
        for col, name, style in (
            (2, "lat", "two"), (3, "lon", "two"), (4, "travelled_km", "whole"),
            (5, "current_east", "three"), (6, "current_north", "three"), (7, "wave_east", "three"), (8, "wave_north", "three"),
        ):
            sheet.write_number(row, col, values[name], book[style])
        sheet.write_formula(row, 9, f"=F{r}+$D$5*H{r}", book["three"], east)
        sheet.write_formula(row, 10, f"=G{r}+$D$5*I{r}", book["three"], north)
        sheet.write_formula(row, 11, f"=SQRT(J{r}^2+K{r}^2)", book["three"], speed)
        sheet.write_formula(row, 12, f"=L{r}*{KM_PER_DAY}", book["whole"], speed * KM_PER_DAY)
    sheet.freeze_panes(first, 2)

    path = book.chart(
        {"type": "scatter", "subtype": "straight"}, "The path: longitude across, latitude up",
        x={"name": "Longitude, ° east", "min": 40, "max": 120, "major_unit": 20, "num_format": "0", "label_position": "low"},
        y={"name": "Latitude, °", "min": -25, "max": 0, "major_unit": 5, "num_format": "0", "crossing": -25}, size=(760, 330),
    )
    path.add_series({
        "name": "Bottle", "line": {"color": ORANGE, "width": 2},
        "categories": ["One bottle", first, 3, last, 3], "values": ["One bottle", first, 2, last, 2],
    })
    path.set_legend({"none": True})
    sheet.insert_chart(head, 14, path, {"description": "Path of the bottle from Bali to Madagascar"})

    speed = book.chart(
        {"type": "line"}, "Bottle speed, km per day",
        x={"date_axis": True, "num_format": "mmm yy", "major_unit": 1, "major_unit_type": "months"},
        y={"min": 0, "num_format": "0"}, size=(760, 280),
    )
    speed.add_series({
        "name": "Bottle", "line": {"color": ORANGE, "width": 2},
        "categories": ["One bottle", first, 1, last, 1], "values": ["One bottle", first, 12, last, 12],
    })
    speed.set_legend({"none": True})
    sheet.insert_chart(head + 16, 14, speed, {"description": "Speed of the bottle on every day"})


def _accuracy(book: Book, tests: dict) -> dict:
    sheet = book.sheet(
        "Accuracy", "How close is the simulator to real buoys?",
        "Simulated bottles were released where real buoys were. This is how far apart the two ended up.",
        "All numbers are medians (the middle value) in km, worked out from the sheet \"Buoy tests\".", tab=BLUE,
    )
    leads = (1, 3, 5, 10)
    columns = ("moved", "error_currents_only", "error_all_waves", "error_calibrated")
    sheet.set_column(0, 0, 24)
    sheet.set_column(1, 5, 17)
    sheet.set_row(4, 56)
    book.headers(sheet, 4, (
        "Days after release", "The buoy moved", "Error using currents only", "Error adding all of the wave push",
        "Error adding 40% of it (what the page uses)", "Error as a share of the distance moved",
    ), text_columns=0)
    medians = {}
    for row, lead in enumerate(leads, start=5):
        sheet.write_number(row, 0, lead, book["whole"])
        for col, name in enumerate(columns, start=1):
            medians[name, lead] = float(np.median(tests[f"{name}_{lead}d_km"]))
            style = "bold_whole" if name == "error_calibrated" else "whole"
            sheet.write_formula(row, col, f"=MEDIAN(test_{name}_{lead}d)", book[style], medians[name, lead])
        share = medians["error_calibrated", lead] / medians["moved", lead]
        sheet.write_formula(row, 5, f"=E{row + 1}/B{row + 1}", book["percent"], share)

    chart = book.chart(
        {"type": "scatter", "subtype": "straight_with_markers"}, "Distance after release, km (median)",
        x={"name": "Days after release", "min": 0, "max": 10, "major_unit": 1, "num_format": "0"},
        y={"min": 0, "num_format": "0"}, size=(640, 340),
    )
    for col, name, colour in ((1, "How far the buoy moved", ORANGE), (4, "How far off the simulator was", BLUE)):
        chart.add_series({
            "name": name, "line": {"color": colour, "width": 2},
            "marker": {"type": "circle", "size": 8, "fill": {"color": colour}, "border": {"color": "#FFFFFF"}},
            "categories": ["Accuracy", 5, 0, 8, 0], "values": ["Accuracy", 5, col, 8, col],
        })
    sheet.insert_chart(10, 0, chart, {"description": "Buoy movement and simulator error after 1, 3, 5 and 10 days"})

    top = 29
    sheet.write(top, 0, "How often was it close, 10 days after release?", book["heading"])
    book.headers(sheet, top + 1, ("Off by", "Tests", "Share of tests"))
    errors = tests["error_calibrated_10d_km"]
    bins = [(0, 25), (25, 50), (50, 100), (100, 200), (200, None)]
    total = f"SUM($B${top + 3}:$B${top + 2 + len(bins)})"
    for row, (low, high) in enumerate(bins, start=top + 2):
        formula, inside = f'=COUNTIFS(test_error_calibrated_10d,">={low}"', errors >= low
        if high:
            formula, inside = f'{formula},test_error_calibrated_10d,"<{high}"', inside & (errors < high)
        sheet.write(row, 0, f"{low} to {high} km" if high else f"{low} km or more", book["text"])
        sheet.write_formula(row, 1, f"{formula})", book["whole"], int(inside.sum()))
        sheet.write_formula(row, 2, f"=B{row + 1}/{total}", book["percent"], float(inside.mean()))
    return {"buoys": len(np.unique(tests["buoy"])), "moved": medians["moved", 10], "error": medians["error_calibrated", 10]}


def _ocean_data(book: Book, ocean: Ocean) -> None:
    sheet = book.sheet(
        "Ocean data", "The ocean, one square degree per row",
        "Averages over July 2024 to June 2025. Latitude and longitude are the middle of the cell; south and west are negative. Speeds in m/s.",
        tab=MUTED,
    )
    names = (
        "Latitude", "Longitude", "Sea", "Water, km²", "Current speed", "Current net east", "Current net north", "Current net direction",
        "Wave push speed", "Wave push net east", "Wave push net north", "Wave push net direction",
    )
    rows, cols = np.nonzero(ocean.area > 0)
    order = np.lexsort((cols, -rows))  # north first, then west, as on the map
    rows, cols = rows[order], cols[order]
    numbers = {
        3: (ocean.area, "whole", 0), 4: (ocean.current_speed, "three", 3),
        5: (ocean.current_net[0], "three", 3), 6: (ocean.current_net[1], "three", 3),
        8: (ocean.wave_speed, "three", 3), 9: (ocean.wave_net[0], "three", 3), 10: (ocean.wave_net[1], "three", 3),
    }
    head, first, last = 3, 4, 3 + len(rows)
    sheet.set_row(head, 30)
    for col, name in enumerate(names):
        sheet.write(head, col, name, book["header_note" if col in (2, 7, 11) else "header_right"])
    sheet.write_column(first, 0, rows - 89.5, book["one"])
    sheet.write_column(first, 1, cols - 179.5, book["one"])
    sheet.write_column(first, 2, ocean.seas[rows, cols].tolist(), book["note"])
    for col, (field, style, decimals) in numbers.items():
        # Unrounded where a summary depends on it, so the summaries agree with the simulator
        sheet.write_column(first, col, np.round(field[rows, cols].astype(float), decimals + 3), book[style])
    for col, net in ((7, ocean.current_net), (11, ocean.wave_net)):
        sheet.write_column(first, col, [_compass(e, n) for e, n in net[:, rows, cols].T], book["note"])

    sheet.set_column(0, 1, 11)
    sheet.set_column(2, 2, 26)
    sheet.set_column(3, 11, 12)
    sheet.freeze_panes(first, 3)
    sheet.autofilter(head, 0, last, len(names) - 1)
    for name, column in {"sea": "C", "area": "D", "current": "E", "wave": "I"}.items():
        book.file.define_name(f"grid_{name}", f"='Ocean data'!${column}${first + 1}:${column}${last + 1}")


def _tests(book: Book, tests: dict) -> None:
    sheet = book.sheet(
        "Buoy tests", "Every test against a real buoy",
        "Each row is ten days of one buoy. \"Moved\" is how far it went; each \"error\" is how far a simulated bottle was from it. All in km.",
        tab=MUTED,
    )
    words = {
        "moved": "moved", "error_currents_only": "error, currents only",
        "error_all_waves": "error, all of the wave push", "error_calibrated": "error, 40% of the wave push",
    }
    head, first, last = 3, 4, 3 + len(tests["buoy"])
    sheet.set_row(head, 56)
    for col, (name, values) in enumerate(tests.items()):
        column = xl_rowcol_to_cell(first, col, row_abs=True, col_abs=True) + ":" + xl_rowcol_to_cell(last, col, row_abs=True, col_abs=True)
        if name.endswith("_km"):
            kind, lead = name.removesuffix("d_km").rsplit("_", 1)
            title, style = f"After {lead} day{'s' if lead != '1' else ''}: {words[kind]}", "one"
            book.file.define_name(f"test_{kind}_{lead}d", f"='Buoy tests'!{column}")
        else:
            title, style = {"buoy": "Buoy (NOAA number)", "date": "Released", "lat": "Latitude", "lon": "Longitude"}[name], "two"
        sheet.write(head, col, title, book["header" if name == "buoy" else "header_right"])
        if name == "date":
            for row, day in enumerate(values, start=first):
                sheet.write_datetime(row, col, date.fromisoformat(day), book["date"])
        elif name == "buoy":
            book.file.define_name("test_buoy", f"='Buoy tests'!{column}")
            sheet.write_column(first, col, values, book["identifier"])
        else:
            sheet.write_column(first, col, values, book[style])
    sheet.set_column(0, 0, 18)
    sheet.set_column(1, len(tests) - 1, 13)
    sheet.freeze_panes(first, 2)
    sheet.autofilter(head, 0, last, len(tests) - 1)


# --- Helpers ----------------------------------------------------------------


def _heading(book: Book, sheet, row: int, *names: str) -> int:
    for col, name in enumerate(names):
        sheet.write(row, col, name, book["header_note" if col == 2 else "header"])
    return row + 1


def _read_csv(path: Path) -> dict:
    """Columns by name: numbers as arrays, dates as text."""
    with path.open(encoding="utf-8") as file:
        header, *rows = csv.reader(file)
    columns = zip(*rows, strict=True)
    return {name: list(values) if name == "date" else np.array(values, dtype=float) for name, values in zip(header, columns, strict=True)}


def _rounded(values: np.ndarray, decimals: int) -> np.ndarray:
    return np.round(values.astype(float), decimals)


def _position(lat: float, lon: float) -> str:
    return f"{abs(lat):g}°{'N' if lat >= 0 else 'S'} {abs(lon):g}°{'E' if lon >= 0 else 'W'}"


def _compass(east: float, north: float) -> str:
    return ("N", "NE", "E", "SE", "S", "SW", "W", "NW")[round(np.degrees(np.arctan2(east, north)) / 45) % 8]


def _ramp(value: float, scale: tuple) -> str:
    """The colour Excel gives a value in the map, for the legend."""
    colours = [[int(c[i : i + 2], 16) for i in (1, 3, 5)] for c in SEA_RAMP]
    return "#" + "".join(f"{round(np.interp(value, scale, channel)):02X}" for channel in zip(*colours, strict=True))


if __name__ == "__main__":
    main()
