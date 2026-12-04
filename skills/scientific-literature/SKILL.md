---
name: scientific-literature
description: Schema-first dataset curation with verbatim provenance, two-tier citation checks, and open-access paper fetch. Use to curate measurements from papers, verify citations, or find an OA PDF. Never logs into a paywall.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Scientific literature

Curate measurements from papers, check citations, and fetch open-access full text. The behavior follows the public description of the Scientific Literature plugin in Google Antigravity (DeepMind blog, 1 December 2026). This skill is original. It calls the tools already in Academic Harness. It does not ship Google's plugin, and it does not log into a publisher.

A manuscript critique stays on `deep-review`. A PRISMA screening funnel stays on the systematic-review ledger. A protein, structure, or compound record stays on `science_source`. The database map is `references/databases.md`.

Run the helpers with `uv run python` from this skill folder. They are stdlib only.

## Find the paper first

Run `scripts/plan_fetch.py` on the identifier or title before any web search.

| Plan action | What to do |
|---|---|
| `paper_download` | Call `paper_download` with the printed arguments and a workspace `path`. PMID and PMCID are resolved inside that tool, then the open-access cascade runs. |
| `search` | The input is a title, not an identifier. Use `literature_search` or `paper_get`, then plan again with the DOI. Do not download by title. |
| `refuse` | The input is a landing page or a login URL. Tell the user. Do not open it, and do not try a publisher login. Ask for a DOI or an uploaded file. |

`paper_download` tries Unpaywall, OpenAlex, Europe PMC, CORE, and arXiv, and only saves bytes that are a PDF. A result with `paywalled: true` means no open-access PDF was found. Report that, and stop. The user may upload the PDF or the supplement. A direct `url` must be the file itself, not an HTML article page.

Do not stop at the abstract when a full text was downloaded. Supplements (`.xlsx`, `.cif`, extra workbook tabs) count only when the user uploaded them or the plan's URL is an open file. Export every sheet you were asked for before the curation check. A missing secondary tab is a failed curation, not an empty column.

## Check citations in two tiers

1. **Existence.** Run `citation` with `action=audit`. Read each reference's `tier`:
   - `major` — the work is missing, the DOI is not registered, the title or first author is a different paper, or the paper is retracted.
   - `minor` — the same work, with a venue, year, version, or correction difference. A minor tier is not claim support.
   - `unverified` — a check did not run. It is not a pass.
   - `no_issue` — these existence checks found nothing. It is still not claim support.
2. **Entailment.** Add `full_text` on each reference (`oa`, `uploaded`, `abstract`, `paywalled`, or `none`), then run `scripts/classify_citation.py` on that JSON. It repeats the tier and says whether the claim may be read.
   - `allowed` only when `full_text` is `oa` or `uploaded` and the tier is not `major`. Then the citation-checker specialist reads the full text and decides supported, partially supported, unsupported, or unverifiable.
   - `inconclusive` when the text is paywalled, abstract-only, or missing, or the existence tier is `major`. Leave the claim for the human. Do not guess from the abstract, and do not fetch the closed paper.

An inconclusive claim stays inconclusive. This check does not replace the reader's judgment.

## Curate a dataset

Agree the JSON schema with the user before extraction: fields, units, and what counts as one row. Then, for every cell, record the normalized `value`, the `verbatim` string copied from the source, the `source` id, and a `locator` (page and table or figure, or a spreadsheet cell such as `Sheet2!C14`).

Write one curation file:

```json
{
  "schema_agreed": true,
  "sheets_required": ["measurements", "supplement"],
  "sheets_exported": ["measurements", "supplement"],
  "sources": [
    {"id": "paper", "path": "sources/paper.txt", "role": "fulltext", "paper": "paper"}
  ],
  "rows": [
    {
      "field": "mass_mg",
      "value": "12.4",
      "verbatim": "the dry mass was 12.4 mg",
      "source": "paper",
      "locator": "Table 2, p. 4"
    }
  ]
}
```

Paths are relative to the curation file. `role` is `fulltext`, `abstract`, or `supplement`. Run:

```text
uv run python scripts/check_curation.py curation.json
```

The script exits 1 when any row's verbatim is absent from the assigned source, a number in `value` is absent from the verbatim, the locator is missing, the schema was not agreed, a required sheet was not exported, or a row cites the abstract while a full text for the same `paper` is in the file. Whitespace across a page break still matches. A passing check shows the value was copied from that source. It does not show the value is scientifically correct.

Do not fill a cell the source does not state. Do not drop a row because a table crossed a page. Do not curate from the abstract when the full text is one of the sources.

## Routing in Academic Harness

- Known paper, open-access file: `paper_download`, after `scripts/plan_fetch.py`.
- Existence and retraction: `citation` `action=audit`, then `scripts/classify_citation.py`.
- Claim reading, only when entailment is `allowed`: the citation-checker specialist, against the downloaded or uploaded full text. PaperMemory `quote_check` when the paper is ingested.
- Whole-manuscript critique: `deep-review`. Do not start a second review pass here.
- Screening funnel and study-level extraction: the systematic-review ledger. Use this skill when the deliverable is a measurement table with per-cell verbatim provenance.
- UniProt, RCSB PDB, AlphaFold DB, PubChem: `science_source`. Other databases in `references/databases.md` are not connected. Do not invent their records.
