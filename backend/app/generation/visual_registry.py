"""Visual-type registry: the role names each Power BI visual type binds fields under.

`queryState` keys are role names **specific to the visual type**. Putting a projection
under a role the chosen visualType does not use is the single most common cause of a
report that opens but renders empty, and Microsoft publishes no master list — the roles
have to be read off real Desktop-saved reports.

This table is therefore DATA, not logic: one entry per supported visualType, naming its
roles and a sensible default size. `confidence` records where each entry came from, so a
wrong role is a data fix here rather than a code change:

    "verified"  - read from a real Desktop-saved visual.json
    "documented" - stated in Microsoft docs or the project build guide
    "inferred"  - the type's known field wells; NOT yet confirmed against a saved report

Re-harvest by saving one report per visual type from Power BI Desktop and reading the
`visualType` string and `queryState` keys out of each visual.json.
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class VisualType:
    """One supported visual type and how fields bind to it."""

    visual_type: str
    #: Role names in queryState, in the order a spec should fill them.
    roles: tuple[str, ...]
    #: Roles that must have at least one projection for the visual to render.
    required_roles: tuple[str, ...]
    width: int
    height: int
    confidence: str
    #: Roles that take a measure rather than a column, for spec validation.
    measure_roles: tuple[str, ...] = field(default_factory=tuple)


# Category/Series/Y and pieChart's Category/Y are read from real Desktop reports;
# `card` -> Values likewise. `cardVisual` -> Data is from the build guide. Everything
# marked "inferred" still needs a harvested sample before it can be trusted.
_TYPES: tuple[VisualType, ...] = (
    # --- verified against a real Desktop-saved visual.json ---
    VisualType("barChart", ("Category", "Series", "Y"), ("Category", "Y"),
               580, 340, "verified", measure_roles=("Y",)),
    VisualType("pieChart", ("Category", "Y"), ("Category", "Y"),
               420, 340, "verified", measure_roles=("Y",)),
    VisualType("card", ("Values",), ("Values",),
               280, 110, "verified", measure_roles=("Values",)),
    # --- documented (build guide / Microsoft docs) ---
    VisualType("cardVisual", ("Data",), ("Data",),
               280, 110, "documented", measure_roles=("Data",)),
    VisualType("tableEx", ("Values",), ("Values",),
               620, 320, "documented"),
    # --- inferred from the type's field wells; harvest to confirm ---
    VisualType("columnChart", ("Category", "Series", "Y"), ("Category", "Y"),
               580, 340, "inferred", measure_roles=("Y",)),
    VisualType("clusteredColumnChart", ("Category", "Series", "Y"), ("Category", "Y"),
               580, 340, "inferred", measure_roles=("Y",)),
    VisualType("lineChart", ("Category", "Series", "Y"), ("Category", "Y"),
               580, 340, "inferred", measure_roles=("Y",)),
    VisualType("areaChart", ("Category", "Series", "Y"), ("Category", "Y"),
               580, 340, "inferred", measure_roles=("Y",)),
    VisualType("donutChart", ("Category", "Y"), ("Category", "Y"),
               420, 340, "inferred", measure_roles=("Y",)),
    VisualType("multiRowCard", ("Values",), ("Values",),
               340, 200, "inferred"),
    VisualType("slicer", ("Values",), ("Values",),
               280, 200, "inferred"),
    VisualType("scatterChart", ("Category", "X", "Y", "Size"), ("X", "Y"),
               580, 380, "inferred", measure_roles=("X", "Y", "Size")),
    VisualType("pivotTable", ("Rows", "Columns", "Values"), ("Values",),
               620, 360, "inferred", measure_roles=("Values",)),
)

_BY_TYPE: dict[str, VisualType] = {v.visual_type: v for v in _TYPES}


def get(visual_type: str) -> VisualType | None:
    """The registry entry for *visual_type*, or None if unsupported."""
    return _BY_TYPE.get(visual_type)


def supported_types() -> tuple[str, ...]:
    """Every visualType the generator can emit, for prompts and spec validation."""
    return tuple(_BY_TYPE)


def roles_for(visual_type: str) -> tuple[str, ...]:
    """Role names for *visual_type*; empty when the type is unknown."""
    entry = _BY_TYPE.get(visual_type)
    return entry.roles if entry else ()
