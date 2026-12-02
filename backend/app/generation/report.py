"""Stage 2: generate the report from the validated semantic model + user request.

The model does not write PBIR. It emits a typed :class:`ReportSpec` — which pages, which
visuals, which field in which role — and :mod:`app.generation.spec_to_pbir` translates
that deterministically into PBIR. PBIR schemas are large, version-sensitive and full of
properties whose absence breaks Power BI Desktop, which is exactly where a model produces
files that look plausible and fail on open.
"""

from __future__ import annotations

import json
from pathlib import Path

from app.generation import visual_registry
from app.generation.spec_to_pbir import spec_to_report
from app.llm.router import LLMError, LLMRouter
from app.schemas.generation import ReportArtifacts, SemanticModelArtifacts
from app.schemas.report_spec import ReportSpec

_PROMPTS = Path(__file__).parent / "prompts"


def _load(name: str) -> str:
    return (_PROMPTS / name).read_text(encoding="utf-8")


def _tmdl_identifier(rest: str) -> str:
    """Parse a TMDL name that may be single-quoted (e.g. 'Stock Data' or Sales)."""
    rest = rest.strip()
    if rest.startswith("'"):
        end = rest.find("'", 1)
        return rest[1:end] if end > 0 else rest.strip("'")
    return rest.split()[0] if rest else rest


def semantic_model_summary(model: SemanticModelArtifacts) -> str:
    """A condensed listing of tables + measures the model may reference in visuals.

    Uses content-declared names (same as the cross-reference validator) so the names
    we give the report generator exactly match what validation will check against.
    """
    parts: list[str] = []
    for fname, content in model.tables.items():
        table = fname.replace(".tmdl", "")
        cols: list[str] = []
        measures: list[str] = []
        for line in content.splitlines():
            s = line.strip()
            if s.startswith("table "):
                table = _tmdl_identifier(s[len("table "):])
            elif s.startswith("column "):
                cols.append(_tmdl_identifier(s[len("column "):]))
            elif s.startswith("measure "):
                m = s[len("measure "):].split("=")[0].strip().strip("'")
                measures.append(m)
        parts.append(f"TABLE {table}")
        if cols:
            parts.append("  columns: " + ", ".join(cols))
        if measures:
            parts.append("  measures: " + ", ".join(measures))
    return "\n".join(parts)


def visual_type_catalogue() -> str:
    """Render the registry for the prompt, so the roles offered never drift from code."""
    lines: list[str] = []
    for vtype in visual_registry.supported_types():
        entry = visual_registry.get(vtype)
        if entry is None:  # pragma: no cover - supported_types() comes from the registry
            continue
        detail = f"roles: {', '.join(entry.roles)}"
        detail += f" | required: {', '.join(entry.required_roles)}"
        if entry.measure_roles:
            detail += f" | measure roles: {', '.join(entry.measure_roles)}"
        lines.append(f"- {vtype} — {detail}")
    return "\n".join(lines)


def build_messages(model: SemanticModelArtifacts, user_request: str) -> list[dict]:
    system = (
        _load("report_spec_system.txt")
        .replace("{semantic_model_summary}", semantic_model_summary(model))
        .replace("{visual_types}", visual_type_catalogue())
    )
    user = f"REPORT REQUEST:\n{user_request}\n\nDescribe the report now."
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": user},
    ]


def build_repair_messages(
    base_messages: list[dict], current: dict, errors: list[str]
) -> list[dict]:
    repair = _load("report_spec_repair.txt").format(
        error_list="\n".join(f"- {e}" for e in errors),
        current_content=json.dumps(current, indent=2),
    )
    return base_messages + [{"role": "user", "content": repair}]


def build_feedback_messages(base_messages: list[dict], errors: list[str]) -> list[dict]:
    """Ask for a corrected spec from errors alone, when no current spec is available.

    The self-test holds translated artifacts rather than the spec that produced them, so
    it cannot show a "current spec" to repair; it states the problems instead.
    """
    feedback = (
        "The report produced from your previous spec had these problems:\n"
        + "\n".join(f"- {e}" for e in errors)
        + "\n\nProduce a corrected spec that resolves them, in the same JSON shape."
    )
    return base_messages + [{"role": "user", "content": feedback}]


def parse_artifacts(raw: dict) -> ReportArtifacts:
    """Validate the model's spec and translate it into PBIR artifacts.

    Raises :class:`LLMError` with the validation detail when the spec is unusable, so the
    retry loop can feed the specific problem back as a repair prompt.
    """
    try:
        spec = ReportSpec(**raw)
    except Exception as exc:  # noqa: BLE001 - pydantic errors become repair feedback
        raise LLMError(f"Report spec is invalid: {exc}") from exc
    return spec_to_report(spec)


async def complete_spec(
    llm: LLMRouter, messages: list[dict], *, max_attempts: int = 3
) -> tuple[ReportArtifacts, dict]:
    """Ask for a spec and translate it, repairing spec-validation errors in place.

    A spec that does not validate cannot be translated at all, so there are no artifacts
    for the caller's own validate-and-retry loop to work on. Feed the validation detail
    straight back instead; the caller's loop then only handles cross-reference errors.
    """
    last_error: LLMError | None = None
    raw: dict = {}
    for _ in range(max_attempts):
        # JSON mode, not structured output: the spec is small but nested, and Gemini's
        # responseSchema returns free-form objects empty.
        raw = await llm.complete_json(messages)
        try:
            return parse_artifacts(raw), raw
        except LLMError as exc:
            last_error = exc
            messages = build_repair_messages(messages, raw, [str(exc)])
    raise last_error if last_error else LLMError("Report spec could not be generated")


async def generate_report(
    llm: LLMRouter, model: SemanticModelArtifacts, user_request: str
) -> tuple[ReportArtifacts, dict, list[dict]]:
    messages = build_messages(model, user_request)
    artifacts, raw = await complete_spec(llm, messages)
    return artifacts, raw, messages
