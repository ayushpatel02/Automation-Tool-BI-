"""Typed intermediate report spec: what the LLM emits instead of PBIR JSON.

PBIR schemas are large, version-sensitive, and full of properties whose absence breaks
Power BI Desktop — exactly where a model produces files that look plausible and fail on
open. So the model decides only *what* the report contains (which visuals, which fields,
in which role) and this spec captures that; deterministic code turns it into PBIR.

The spec carries no pixel positions: a layout engine assigns them, which removes
overlapping and off-canvas visuals as a class of bug.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.generation import visual_registry


class FieldRef(BaseModel):
    """One field bound into a visual role."""

    table: str
    name: str
    kind: Literal["column", "measure"] = "column"

    @field_validator("table", "name")
    @classmethod
    def _non_empty(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("table and name must be non-empty")
        return v.strip()


class VisualSpec(BaseModel):
    """One visual: its type, title, and fields grouped by role name."""

    type: str
    title: str = ""
    #: role name -> fields bound under it, e.g. {"Category": [...], "Y": [...]}
    fields: dict[str, list[FieldRef]] = Field(default_factory=dict)

    @field_validator("type")
    @classmethod
    def _known_type(cls, v: str) -> str:
        if visual_registry.get(v) is None:
            raise ValueError(
                f"unsupported visual type {v!r}; supported: "
                f"{', '.join(sorted(visual_registry.supported_types()))}"
            )
        return v

    @model_validator(mode="after")
    def _roles_valid_for_type(self) -> VisualSpec:
        entry = visual_registry.get(self.type)
        if entry is None:  # pragma: no cover - guarded by _known_type
            return self
        unknown = set(self.fields) - set(entry.roles)
        if unknown:
            raise ValueError(
                f"{self.type} has no role(s) {sorted(unknown)}; "
                f"valid roles: {list(entry.roles)}"
            )
        missing = [r for r in entry.required_roles if not self.fields.get(r)]
        if missing:
            raise ValueError(f"{self.type} requires field(s) under role(s) {missing}")
        return self


class PageSpec(BaseModel):
    """One report page."""

    name: str
    visuals: list[VisualSpec] = Field(default_factory=list)

    @field_validator("name")
    @classmethod
    def _non_empty(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("page name must be non-empty")
        return v.strip()


class ReportSpec(BaseModel):
    """The whole report, as the model describes it."""

    pages: list[PageSpec] = Field(default_factory=list)

    @field_validator("pages")
    @classmethod
    def _at_least_one_page(cls, v: list[PageSpec]) -> list[PageSpec]:
        if not v:
            raise ValueError("report must have at least one page")
        return v
