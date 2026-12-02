"""Deterministic translation: typed ReportSpec -> PBIR artifacts.

This is the half of generation the model does NOT do. Given a validated spec it emits
PBIR with the properties Desktop requires: role names taken from the visual registry,
Desktop-style ids, and positions from a layout engine rather than model-chosen pixels.

Everything here is pure and deterministic — the same spec always yields the same bytes,
so regenerating a report produces an empty diff.
"""

from __future__ import annotations

import hashlib

from app.assembler import templates as tpl
from app.generation import visual_registry
from app.schemas.generation import ReportArtifacts
from app.schemas.report_spec import FieldRef, PageSpec, ReportSpec, VisualSpec

# Canvas and layout, in the pixel space page.json declares.
PAGE_WIDTH = 1280
PAGE_HEIGHT = 720
_MARGIN = 20
_GAP = 20


def object_id(label: str, n: int = 20) -> str:
    """Desktop-style id: 20 lowercase hex chars, stable across runs.

    Power BI ignores a page/visual folder whose name breaks its naming convention and
    treats it as a private user file — the visual then goes silently missing.
    """
    return hashlib.sha1(label.encode("utf-8")).hexdigest()[:n]


def _field_object(ref: FieldRef) -> dict:
    """The PBIR field envelope. Column vs Measure must match what the model declares."""
    kind = "Measure" if ref.kind == "measure" else "Column"
    return {
        kind: {
            "Expression": {"SourceRef": {"Entity": ref.table}},
            "Property": ref.name,
        }
    }


def _projection(ref: FieldRef, *, active: bool) -> dict:
    proj = {
        "field": _field_object(ref),
        "queryRef": f"{ref.table}.{ref.name}",
        "nativeQueryRef": ref.name,
    }
    if active:
        proj["active"] = True
    return proj


def _query_state(visual: VisualSpec) -> dict:
    """queryState keyed by the role names this visualType actually uses."""
    state: dict[str, dict] = {}
    for role in visual_registry.roles_for(visual.type):
        refs = visual.fields.get(role) or []
        if not refs:
            continue
        state[role] = {
            "projections": [
                _projection(r, active=i == 0) for i, r in enumerate(refs)
            ]
        }
    return state


def _title_objects(title: str) -> dict:
    """Visual title, in the expression envelope PBIR uses (string literals are
    single-quoted *inside* the JSON string)."""
    escaped = title.replace("'", "''")
    return {
        "title": [
            {"properties": {"text": {"expr": {"Literal": {"Value": f"'{escaped}'"}}}}}
        ]
    }


def _layout(visuals: list[VisualSpec]) -> list[tuple[int, int, int, int]]:
    """Flow visuals left-to-right in rows, wrapping at the canvas edge.

    Returns (x, y, width, height) per visual, using each type's default size. Keeps
    visuals from overlapping or running off the canvas horizontally.
    """
    placed: list[tuple[int, int, int, int]] = []
    x, y, row_height = _MARGIN, _MARGIN, 0
    for v in visuals:
        entry = visual_registry.get(v.type)
        w = entry.width if entry else 400
        h = entry.height if entry else 300
        if x > _MARGIN and x + w > PAGE_WIDTH - _MARGIN:
            x, y = _MARGIN, y + row_height + _GAP
            row_height = 0
        placed.append((x, y, w, h))
        x += w + _GAP
        row_height = max(row_height, h)
    return placed


def _visual_json(visual: VisualSpec, vid: str, box: tuple[int, int, int, int],
                 tab_order: int) -> dict:
    x, y, w, h = box
    body: dict = {
        "visualType": visual.type,
        "query": {"queryState": _query_state(visual)},
        "drillFilterOtherVisuals": True,
    }
    if visual.title.strip():
        body["visualContainerObjects"] = _title_objects(visual.title.strip())
    return {
        "$schema": tpl.VISUAL_CONTAINER_SCHEMA,
        "name": vid,
        "position": {"x": x, "y": y, "z": 0, "width": w, "height": h,
                     "tabOrder": tab_order},
        "visual": body,
    }


def _page(page: PageSpec, index: int) -> dict:
    page_id = object_id(f"page:{index}:{page.name}")
    boxes = _layout(page.visuals)
    visuals = []
    for i, (visual, box) in enumerate(zip(page.visuals, boxes, strict=True)):
        vid = object_id(f"visual:{page_id}:{i}:{visual.type}")
        visuals.append({"visual_id": vid, "visual_json": _visual_json(visual, vid, box, i)})
    return {
        "page_id": page_id,
        "page_json": {
            "$schema": tpl.PAGE_SCHEMA,
            "name": page_id,
            "displayName": page.name,
            "displayOption": "FitToPage",
            "width": PAGE_WIDTH,
            "height": PAGE_HEIGHT,
        },
        "visuals": visuals,
    }


def spec_to_report(spec: ReportSpec) -> ReportArtifacts:
    """Translate a validated spec into PBIR report artifacts."""
    return ReportArtifacts(
        report_json=tpl.finalize_report_json(None),
        pages=[_page(p, i) for i, p in enumerate(spec.pages)],
    )
