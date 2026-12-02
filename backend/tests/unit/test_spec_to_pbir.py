"""Typed spec -> PBIR: registry roles, spec validation, deterministic translation.

Guards the failure modes the build guide calls out: a projection under a role the
visualType does not use (report opens but renders empty), and page/visual folder names
that break Desktop's naming convention (visual silently missing).
"""

from __future__ import annotations

import re

import pytest
from pydantic import ValidationError

from app.generation import visual_registry
from app.generation.spec_to_pbir import object_id, spec_to_report
from app.schemas.report_spec import FieldRef, PageSpec, ReportSpec, VisualSpec

_HEX20 = re.compile(r"^[a-f0-9]{20}$")


# --- registry ---------------------------------------------------------------

def test_registry_role_names_per_visual_type():
    """`card` and `cardVisual` are different types with different roles."""
    assert visual_registry.roles_for("card") == ("Values",)
    assert visual_registry.roles_for("cardVisual") == ("Data",)
    assert visual_registry.roles_for("barChart") == ("Category", "Series", "Y")
    assert visual_registry.roles_for("pieChart") == ("Category", "Y")
    assert visual_registry.roles_for("tableEx") == ("Values",)


def test_registry_unknown_type_has_no_roles():
    assert visual_registry.get("notAVisual") is None
    assert visual_registry.roles_for("notAVisual") == ()


# --- spec validation --------------------------------------------------------

def _measure(name: str = "Total Sales") -> FieldRef:
    return FieldRef(table="Sales", name=name, kind="measure")


def _column(name: str = "Category") -> FieldRef:
    return FieldRef(table="Sales", name=name)


def test_spec_rejects_unsupported_visual_type():
    with pytest.raises(ValidationError, match="unsupported visual type"):
        VisualSpec(type="hologram", fields={"Values": [_measure()]})


def test_spec_rejects_role_the_visual_type_does_not_use():
    """A barChart has no 'Values' role — this is what renders an empty visual."""
    with pytest.raises(ValidationError, match="has no role"):
        VisualSpec(type="barChart", fields={"Values": [_measure()]})


def test_spec_rejects_missing_required_role():
    with pytest.raises(ValidationError, match="requires field"):
        VisualSpec(type="barChart", fields={"Category": [_column()]})  # no Y


def test_spec_requires_at_least_one_page():
    with pytest.raises(ValidationError, match="at least one page"):
        ReportSpec(pages=[])


def test_spec_accepts_a_valid_visual():
    v = VisualSpec(type="barChart", title="Sales by Category",
                   fields={"Category": [_column()], "Y": [_measure()]})
    assert v.type == "barChart"


# --- translation ------------------------------------------------------------

def _spec() -> ReportSpec:
    return ReportSpec(pages=[PageSpec(name="Overview", visuals=[
        VisualSpec(type="card", title="Total Sales", fields={"Values": [_measure()]}),
        VisualSpec(type="barChart", title="Sales by Category",
                   fields={"Category": [_column()], "Y": [_measure()]}),
    ])])


def test_ids_follow_desktop_naming_convention():
    """Page and visual ids must be 20 lowercase hex chars, or Desktop ignores them."""
    report = spec_to_report(_spec())
    page = report.pages[0]
    assert _HEX20.match(page["page_id"])
    assert page["page_json"]["name"] == page["page_id"]  # name must equal folder
    for v in page["visuals"]:
        assert _HEX20.match(v["visual_id"])
        assert v["visual_json"]["name"] == v["visual_id"]


def test_translation_is_deterministic():
    assert spec_to_report(_spec()).model_dump() == spec_to_report(_spec()).model_dump()


def test_query_state_uses_registry_roles():
    report = spec_to_report(_spec())
    card, bar = report.pages[0]["visuals"]
    assert set(card["visual_json"]["visual"]["query"]["queryState"]) == {"Values"}
    assert set(bar["visual_json"]["visual"]["query"]["queryState"]) == {"Category", "Y"}


def test_measure_and_column_use_the_right_envelope():
    report = spec_to_report(_spec())
    bar = report.pages[0]["visuals"][1]["visual_json"]["visual"]["query"]["queryState"]
    cat = bar["Category"]["projections"][0]
    y = bar["Y"]["projections"][0]
    assert "Column" in cat["field"] and "Measure" not in cat["field"]
    assert "Measure" in y["field"] and "Column" not in y["field"]
    assert cat["queryRef"] == "Sales.Category"
    assert y["nativeQueryRef"] == "Total Sales"


def test_layout_keeps_visuals_on_canvas_and_non_overlapping():
    """Positions come from the layout engine, not the model — so no overlap/off-canvas."""
    many = ReportSpec(pages=[PageSpec(name="P", visuals=[
        VisualSpec(type="barChart", fields={"Category": [_column()], "Y": [_measure()]})
        for _ in range(5)
    ])])
    boxes = [v["visual_json"]["position"] for v in spec_to_report(many).pages[0]["visuals"]]
    for b in boxes:
        assert b["x"] >= 0 and b["x"] + b["width"] <= 1280
    for i, a in enumerate(boxes):
        for b in boxes[i + 1:]:
            apart = (a["x"] + a["width"] <= b["x"] or b["x"] + b["width"] <= a["x"]
                     or a["y"] + a["height"] <= b["y"] or b["y"] + b["height"] <= a["y"])
            assert apart, f"visuals overlap: {a} vs {b}"


def test_object_id_is_stable_and_hex():
    assert object_id("page:0:Overview") == object_id("page:0:Overview")
    assert _HEX20.match(object_id("anything"))
