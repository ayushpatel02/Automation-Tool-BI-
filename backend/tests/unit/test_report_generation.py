"""Report generation: the model emits a typed spec, code translates it to PBIR.

Regression guard for:
1. A spec whose role does not belong to the chosen visualType (reports that open but
   render empty) must be rejected and repaired, not translated.
2. _semantic_index/semantic_model_summary failed to parse quoted TMDL table names
   with spaces (e.g. `table 'Stock Data'`), causing "References unknown table" errors.
"""

from __future__ import annotations

import pytest

from app.generation import report as report_gen
from app.llm.router import LLMError
from app.schemas.generation import SemanticModelArtifacts

_VC = (
    "https://developer.microsoft.com/json-schemas/fabric/item/report/"
    "definition/visualContainer/2.13.0/schema.json"
)


class RecordingLLM:
    """Records the kwargs passed to complete_json and returns canned dicts in order."""

    def __init__(self, *responses: dict, supports_structured_output: bool = True):
        self.config = {"supports_structured_output": supports_structured_output}
        self._responses = list(responses)
        self.calls = 0
        self.last_kwargs: dict | None = None

    async def complete_json(self, messages, *, json_schema=None, **kwargs):
        self.last_kwargs = {"json_schema": json_schema, **kwargs}
        self.calls += 1
        return self._responses[min(self.calls - 1, len(self._responses) - 1)]


def _model() -> SemanticModelArtifacts:
    table = (
        "table Sales\n"
        "\tcolumn Region\n\t\tdataType: string\n\t\tsourceColumn: Region\n"
        "\tmeasure 'Total Sales' = SUM(Sales[Amount])\n"
    )
    return SemanticModelArtifacts(model_tmdl="model M\n", tables={"Sales.tmdl": table})


def _spec(role: str = "Y") -> dict:
    """A minimal valid spec; pass a bogus role to make it invalid."""
    return {"pages": [{"name": "Overview", "visuals": [{
        "type": "barChart",
        "title": "Sales by Region",
        "fields": {
            "Category": [{"table": "Sales", "name": "Region", "kind": "column"}],
            role: [{"table": "Sales", "name": "Total Sales", "kind": "measure"}],
        },
    }]}]}


@pytest.mark.asyncio
async def test_generate_report_uses_json_mode_not_structured_output():
    """Structured output returns free-form objects empty, so the spec uses JSON mode."""
    llm = RecordingLLM(_spec(), supports_structured_output=True)
    await report_gen.generate_report(llm, _model(), "a sales report")
    assert llm.last_kwargs is not None
    assert llm.last_kwargs["json_schema"] is None


@pytest.mark.asyncio
async def test_generate_report_translates_spec_to_pbir():
    llm = RecordingLLM(_spec())
    report, raw, _ = await report_gen.generate_report(llm, _model(), "a sales report")
    visual = report.pages[0]["visuals"][0]["visual_json"]
    assert visual["visual"]["visualType"] == "barChart"
    assert set(visual["visual"]["query"]["queryState"]) == {"Category", "Y"}
    assert raw == _spec()  # the raw spec is returned for the repair loop


def test_parse_artifacts_rejects_a_role_the_visual_type_lacks():
    """barChart has no 'Values' role — this must fail loudly, not translate."""
    with pytest.raises(LLMError, match="invalid"):
        report_gen.parse_artifacts(_spec(role="Values"))


@pytest.mark.asyncio
async def test_complete_spec_repairs_an_invalid_spec():
    """An unusable spec is fed back as a repair prompt rather than aborting."""
    llm = RecordingLLM(_spec(role="Values"), _spec())
    report, _ = await report_gen.complete_spec(llm, [{"role": "user", "content": "x"}])
    assert llm.calls == 2
    assert report.pages[0]["visuals"]


@pytest.mark.asyncio
async def test_complete_spec_gives_up_after_max_attempts():
    llm = RecordingLLM(_spec(role="Values"))
    with pytest.raises(LLMError):
        await report_gen.complete_spec(llm, [{"role": "user", "content": "x"}],
                                       max_attempts=2)
    assert llm.calls == 2


def test_visual_type_catalogue_names_roles_for_the_prompt():
    cat = report_gen.visual_type_catalogue()
    assert "barChart" in cat and "Category" in cat
    assert "card" in cat and "Values" in cat


# ── Cross-reference / quoted table name tests ────────────────────────────────

def test_semantic_summary_uses_content_declared_name_for_spaced_table():
    """semantic_model_summary must use the content-declared name, not the filename key.

    When the LLM produces `table 'Stock Data'` inside the TMDL but keys the dict as
    `Stock Data.tmdl`, the summary must emit TABLE Stock Data so the PBIR generator
    uses the right Entity name — matching what the cross-reference validator checks.
    """
    model = SemanticModelArtifacts(
        model_tmdl="model M\n",
        tables={"Stock Data.tmdl": "table 'Stock Data'\n\tcolumn Close\n\t\tdataType: decimal\n"},
    )
    summary = report_gen.semantic_model_summary(model)
    assert "TABLE Stock Data" in summary
    assert "TABLE Stock" not in summary.replace("TABLE Stock Data", "")


def test_cross_ref_passes_for_quoted_table_with_spaces(tmp_path):
    """validate_report must not flag a reference to 'Stock Data' as unknown.

    Regression for the bug where `s.split()[1].strip("'")` only captured 'Stock'
    from `table 'Stock Data'`, so every visual binding to Stock Data was rejected.
    """
    from app.schemas.generation import ReportArtifacts
    from app.validation.pbir_validator import validate_report

    tmdl = (
        "table 'Stock Data'\n"
        "\tcolumn Close\n\t\tdataType: decimal\n\t\tsourceColumn: Close\n"
        "\tmeasure 'Avg Close' = AVERAGE('Stock Data'[Close])\n"
    )
    model = SemanticModelArtifacts(
        model_tmdl="model M\n",
        tables={"Stock Data.tmdl": tmdl},
    )
    report = ReportArtifacts(
        report_json={"$schema": "report"},
        pages=[{"page_id": "P1", "page_json": {"name": "P1"}, "visuals": [{
            "visual_id": "v1",
            "visual_json": {
                "$schema": _VC, "name": "v1",
                "visual": {"visualType": "card", "query": {"queryState": {
                    "Values": {"projections": [{"field": {
                        "Measure": {
                            "Expression": {"SourceRef": {"Entity": "Stock Data"}},
                            "Property": "Avg Close",
                        }
                    }}]}
                }}},
            },
        }]}],
    )
    result = validate_report(report, model)
    assert result.valid, [e.message for e in result.errors]
