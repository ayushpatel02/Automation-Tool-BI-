# Cached PBIR JSON schemas

PBIR validation is network-free at runtime: it validates each generated file against a
locally cached copy of Microsoft's published JSON schema, matched by the file's `$schema`
URL.

Schema URL pattern:

```
https://developer.microsoft.com/json-schemas/fabric/item/report/definition/{fileType}/{version}/schema.json
```

Cached files are named `{fileType}-{version}.json`, e.g. `visualContainer-2.0.0.json`.

## Refreshing the cache

Run the fetch script to (re)download the current schemas:

```bash
python -m app.validation.fetch_schemas
```

The list of schemas it fetches is derived from the `$schema` URLs the assembler emits
(`app/assembler/templates.py`), so the cache cannot drift from the output it validates.

It needs network access to `developer.microsoft.com`. The cloud **Default** environment
does not allow that host; the personal **Automation-Tool-BI** environment does, so run
this from a session started on that environment.

If a schema is not present, validation for that file type is skipped (structural and
cross-reference checks still run) — so an empty cache means PBIR schema validation is a
no-op, not that it passed.

Re-run this after changing an emitted `$schema` version, and re-pin the versions in
`templates.py` from a report saved by the Power BI Desktop build you target.
