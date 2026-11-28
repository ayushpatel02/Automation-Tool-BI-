# CLAUDE.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

Source: https://github.com/multica-ai/andrej-karpathy-skills

---

# Project-Specific Guidelines

## Verification commands

Run these from `backend/` before claiming work is done:

```bash
python -m pytest tests/unit tests/golden -q    # unit + golden tests
ruff check app tests                           # lint (what CI runs)
```

CI lints `backend/app` and `backend/tests` only. The frontend is not in CI scope,
but keep touched frontend files passing `ruff check` and `python -m py_compile`.

Some test modules need optional deps (`pandas`, `sqlalchemy`, `cryptography`). If they
fail to import, that's an environment gap — say so, don't report it as a code failure.

## Verifying a generated .pbip

A generated `.pbip` is only "working" if Power BI Desktop opens it with visuals rendered.
That cannot be checked from here, so **do not claim a PBIP fix works because tests pass** —
tests cover structure, not Power BI's renderer.

Per principle 4, prefer a success criterion that can be checked without a human:
compare the generated file tree against a known-good, real Desktop-saved report
(field-by-field: `definition.pbir`, `version.json`, `report.json`, `pages.json`,
`page.json`, `visual.json` — schema versions and base-theme name included). When a
Power BI error is the only evidence, state plainly that the next step needs the user to
open the file, rather than looping on guesses.

## Scope

Changes to generation/assembly must be traceable to a real Power BI requirement
(a documented PBIR rule or an observed error), not to a hunch about the format.
