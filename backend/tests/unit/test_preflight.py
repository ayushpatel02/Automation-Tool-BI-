"""Deterministic pre-flight linter: catches Power-BI-open-time errors statically."""

from __future__ import annotations

from app.assembler import assemble_pbip
from app.schemas.generation import ReportArtifacts, SemanticModelArtifacts
from app.validation.preflight import lint_model, lint_report, lint_tree, preflight


def _categories(findings) -> set[str]:
    return {f.category for f in findings}


def test_lint_model_clean_passes(sample_model):
    findings = lint_model(sample_model)
    assert not [f for f in findings if f.severity == "error"], [
        f.message for f in findings
    ]


def test_lint_model_flags_space_indentation_and_yaml_bool_and_mode():
    bad_table = (
        "table Sales\n"
        "    column Amount\n"          # space indentation
        "        dataType: decimal\n"
        "    partition Sales = m\n"
        "        mode: Import\n"        # wrong casing
        "        source = let x = 1 in x\n"
    )
    model = SemanticModelArtifacts(
        model_tmdl="model M\n\tlegacyRedirects: off\n",  # YAML boolean
        tables={"Sales.tmdl": bad_table},
    )
    cats = _categories(lint_model(model))
    assert "tmdl.indentation" in cats
    assert "tmdl.boolean" in cats
    assert "tmdl.mode" in cats


def test_lint_model_flags_numeric_datasource_version():
    """defaultPowerBIDataSourceVersion: 3.0 must be flagged as an auto-fixable error."""
    model = SemanticModelArtifacts(
        model_tmdl="model Model\n\tdefaultPowerBIDataSourceVersion: 3.0\n",
        tables={"Sales.tmdl": "table Sales\n\tpartition Sales = m\n\t\tsource = let x = 1 in x\n"},
    )
    findings = lint_model(model)
    dsv = [f for f in findings if f.category == "tmdl.datasource_version"]
    assert dsv, _categories(findings)
    assert dsv[0].fix == "auto"


def test_lint_model_flags_invalid_m_type_and_datatype():
    table = (
        "table T\n"
        "\tcolumn C\n"
        "\t\tdataType: notatype\n"          # invalid TMDL data type
        "\tpartition T = m\n"
        "\t\tmode: import\n"
        '\t\tsource = let t = Table.TransformColumnTypes(s, {{"C", type int64}}) in t\n'
    )
    model = SemanticModelArtifacts(model_tmdl="model M\n", tables={"T.tmdl": table})
    cats = _categories(lint_model(model))
    assert "tmdl.m_type" in cats
    assert "tmdl.datatype" in cats


def test_lint_model_flags_and_sanitizer_strips_tmdl_comments():
    """// lines must be detected by the linter and stripped by the sanitizer.

    Regression: LLMs generate `// No shared expressions defined for this model.` in
    expressions.tmdl; Power BI Desktop rejects this with
    "Unexpected line type: Other! ... Line - '// No shared expressions defined'".
    """
    from app.generation.semantic_model import _strip_tmdl_comments, sanitize_model

    expressions_with_comment = "// No shared expressions defined for this model.\n"
    model = SemanticModelArtifacts(
        model_tmdl="model M\n",
        tables={"T.tmdl": "table T\n\tpartition T = m\n\t\tsource = let x = 1 in x\n"},
        expressions_tmdl=expressions_with_comment,
    )
    # Linter detects the comment line.
    cats = _categories(lint_model(model))
    assert "tmdl.comment" in cats

    # Comment is auto-fixable.
    comment_findings = [f for f in lint_model(model) if f.category == "tmdl.comment"]
    assert comment_findings[0].fix == "auto"

    # Sanitizer strips it.
    stripped = _strip_tmdl_comments(expressions_with_comment)
    assert "//" not in stripped

    # After sanitize_model, expressions_tmdl is effectively empty so the assembler
    # will not write the file.
    clean = sanitize_model(model)
    assert not clean.expressions_tmdl.strip()


def test_lint_model_comment_not_flagged_inside_m_block():
    """// inside a fenced M source block is valid Power Query and must not be flagged."""
    table = (
        "table T\n"
        "\tcolumn C\n"
        "\t\tdataType: int64\n"
        "\tpartition T = m\n"
        "\t\tmode: import\n"
        "\t\tsource = ```\n"
        "\t\t\tlet\n"
        "\t\t\t\t// This is a valid M comment inside the M block\n"
        "\t\t\t\tSource = 1\n"
        "\t\t\tin\n"
        "\t\t\t\tSource\n"
        "\t\t\t```\n"
    )
    model = SemanticModelArtifacts(model_tmdl="model M\n", tables={"T.tmdl": table})
    assert "tmdl.comment" not in _categories(lint_model(model))


def test_lint_model_flags_missing_table_decl_and_partition():
    model = SemanticModelArtifacts(
        model_tmdl="model M\n",
        tables={"Broken.tmdl": "\tcolumn C\n\t\tdataType: int64\n"},
    )
    findings = lint_model(model)
    cats = _categories(findings)
    assert "tmdl.structure" in cats  # missing 'table <Name>'
    assert any(f.category == "tmdl.partition" and f.severity == "warning" for f in findings)


def test_lint_model_skips_m_block_spaces(sample_model):
    """Spaces inside a multi-line M source block must NOT be flagged as bad indentation."""
    table = (
        "table T\n"
        "\tcolumn C\n"
        "\t\tdataType: int64\n"
        "\tpartition T = m\n"
        "\t\tmode: import\n"
        "\t\tsource = ```\n"
        "                let\n"            # spaces here are legitimate M
        "                    Source = 1\n"
        "                in\n"
        "                    Source\n"
        "                ```\n"
    )
    model = SemanticModelArtifacts(model_tmdl="model M\n", tables={"T.tmdl": table})
    assert "tmdl.indentation" not in _categories(lint_model(model))


def test_lint_report_flags_unknown_reference(sample_model, invalid_report):
    cats = _categories(lint_report(invalid_report, sample_model))
    assert "pbir.cross_ref" in cats


def test_lint_report_flags_missing_visual_type(sample_model):
    report = ReportArtifacts(
        report_json={},
        pages=[{
            "page_id": "P1",
            "page_json": {"name": "P1"},
            "visuals": [{"visual_id": "v1", "visual_json": {"visual": {}}}],
        }],
    )
    findings = lint_report(report, sample_model)
    assert "pbir.visual" in _categories(findings)
    assert "pbir.schema" in _categories(findings)  # missing $schema -> warning


def test_lint_report_clean_passes(sample_model, valid_report):
    # valid_report omits $schema on its visual, so expect at most schema warnings.
    errors = [f for f in lint_report(valid_report, sample_model) if f.severity == "error"]
    assert not errors, [f.message for f in errors]


def test_lint_tree_passes_on_assembled_project(tmp_path, sample_model, valid_report):
    root = assemble_pbip("MyReport", sample_model, valid_report, tmp_path)
    errors = [f for f in lint_tree(root) if f.severity == "error"]
    assert not errors, [f.message for f in errors]


def test_lint_tree_flags_missing_pbism(tmp_path, sample_model, valid_report):
    root = assemble_pbip("MyReport", sample_model, valid_report, tmp_path)
    (root / "MyReport.SemanticModel" / "definition.pbism").unlink()
    findings = lint_tree(root)
    assert any(
        f.category == "structure.missing_file" and "definition.pbism" in f.file
        for f in findings
    )


def test_preflight_combines_all_layers(tmp_path, sample_model, valid_report):
    root = assemble_pbip("MyReport", sample_model, valid_report, tmp_path)
    findings = preflight(sample_model, valid_report, root)
    # Clean artifacts -> no hard errors across model + report + tree.
    assert not [f for f in findings if f.severity == "error"], [
        f.message for f in findings
    ]


# ── Model-wide TMDL rules (hard failures Power BI reports on load) ────────────

def _table(name: str, measures: list[str]) -> str:
    lines = [f"table {name}", "\tcolumn Amount", "\t\tdataType: decimal",
             "\t\tsourceColumn: Amount"]
    for m in measures:
        lines.append(f"\tmeasure '{m}' = SUM({name}[Amount])")
    lines += ["\tpartition p = m", "\t\tmode: import",
              "\t\tsource = let x = 1 in x"]
    return "\n".join(lines) + "\n"


def test_lint_flags_measure_name_duplicated_across_tables():
    """Measure names are unique per MODEL, not per table — duplicates fail the load."""
    model = SemanticModelArtifacts(
        model_tmdl="model M\n",
        tables={"A.tmdl": _table("A", ["Total Margin"]),
                "B.tmdl": _table("B", ["Total Margin"])},
    )
    findings = lint_model(model)
    dupes = [f for f in findings if f.category == "tmdl.measure_duplicate"]
    assert dupes, _categories(findings)
    assert "Total Margin" in dupes[0].message


def test_lint_allows_the_same_measure_name_once():
    model = SemanticModelArtifacts(
        model_tmdl="model M\n",
        tables={"A.tmdl": _table("A", ["Total Margin"]),
                "B.tmdl": _table("B", ["Total Cost"])},
    )
    assert "tmdl.measure_duplicate" not in _categories(lint_model(model))


def _rel(name: str, frm: str, to: str, active: bool = True) -> str:
    body = [f"relationship {name}", f"\tfromColumn: {frm}", f"\ttoColumn: {to}"]
    if not active:
        body.append("\tisActive: false")
    return "\n".join(body) + "\n"


def test_lint_flags_a_second_active_path_between_tables():
    """Two active paths A-B-C-A is the 'ambiguous paths between tables' failure."""
    model = SemanticModelArtifacts(
        model_tmdl="model M\n",
        tables={"A.tmdl": _table("A", []), "B.tmdl": _table("B", []),
                "C.tmdl": _table("C", [])},
        relationships_tmdl=(_rel("r1", "A.Amount", "B.Amount")
                            + _rel("r2", "B.Amount", "C.Amount")
                            + _rel("r3", "C.Amount", "A.Amount")),
    )
    findings = lint_model(model)
    amb = [f for f in findings if f.category == "tmdl.relationship_ambiguous"]
    assert amb, _categories(findings)
    assert "r3" in amb[0].message


def test_lint_accepts_a_forest_and_inactive_redundant_paths():
    """A tree is fine, and a redundant edge marked isActive: false is fine."""
    model = SemanticModelArtifacts(
        model_tmdl="model M\n",
        tables={"A.tmdl": _table("A", []), "B.tmdl": _table("B", []),
                "C.tmdl": _table("C", [])},
        relationships_tmdl=(_rel("r1", "A.Amount", "B.Amount")
                            + _rel("r2", "B.Amount", "C.Amount")
                            + _rel("r3", "C.Amount", "A.Amount", active=False)),
    )
    assert "tmdl.relationship_ambiguous" not in _categories(lint_model(model))
