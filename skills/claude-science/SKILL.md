---
name: claude-science
description: Checked analysis, literature, citations, Grants.gov, and long PDFs, using the tools already here. Use when a number must come from a run, a paper must be verified, or a funding call or a long PDF is the job.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Claude Science

This skill is the order of work. Academic Harness does not run a separate cell sandbox. A number comes from a recorded run. A paper comes from a registry. A funding call comes from Grants.gov's search API.

| Job | Use |
|---|---|
| A number, fit, or table from the user's data | `analysis_run`. Quote only values that run printed. Do not invent a statistic. |
| Papers on a question, in any field | `literature_search`. It adds PubMed for biomedical queries. When the wording asks for a tumor cohort, curated variant evidence, a funding opportunity, a trial registration, a drug target, or an FDA application, `suggested_tools` names `cbioportal`, `civic`, `grant_search`, `clinicaltrials`, `opentargets`, or `drugsfda` even if no other skill is open. Call that tool. |
| One known paper | `paper_get`, then `paper_download` or `paper_context`. A long local PDF is `paper_fold`, then `pdf_to_markdown` for the pages you need. |
| Whether a citation is real, and whether the paper was retracted or corrected | `citation` with `action: "audit"`, and `integrity_check` for the notice. Do not repair a DOI by editing digits. If the identifier names a different paper, say so. |
| A paper you cite from an abstract or a snippet | Write "(not read in full)" after the citation until methods and results have been read. Do not use a shadow library. |
| Many abstracts to screen or label | `review` |
| A US federal funding opportunity, opportunity number, or deadline | `grant_search` with `funder: "grantsgov"`. NIH and NSF awards are the same tool with `funder` `nih` or `nsf`. Repeat the notice the result carries. |
| A scientific figure from computed data | the scientific-figure-making skill |
| A tumor cohort or a cancer variant's clinical evidence | `cbioportal` and `civic`, also when `literature_search` suggests them. The cancer-genomics skill is the order of those two calls. |
| An FDA approval, a label, a drug target, or the drugs known for a disease | `drugsfda`, `openfda`, `clinicaltrials`, and `opentargets`. Load `drug-research` for the order of calls. |
| A gene id, tissue expression, a domain, a GO annotation, an ontology term, or an antibody | `ensembl`, `proteinatlas`, `interpro`, `quickgo`, `ols`, and `antibodyregistry`. A UniProt entry stays on `science_source`. Load `gene-protein-lookup` for the order of calls. |
| A motif, an RNA family, a genome track, or called binding sites | `jaspar`, `rfam`, `ucsc`, and `unibind`. Load `gene-regulation` for the order of calls. |

## What a result may claim

- A count, p-value, or fitted value is one that `analysis_run` printed, or that the user pasted and you label as theirs.
- A paper's title, year, and first author are the registry record, not memory.
- A Grants.gov hit is an opportunity, not an award, until `funder` is `nih` or `nsf`.
- A closed opportunity still matches an opportunity-number search. Read `status` before calling it open.
- Cohort frequency from `cbioportal` is a fraction of sequenced samples. Null is not 0%.
- CIViC evidence is not medical advice. Prefer `status: "ACCEPTED"`.
- An Open Targets stage is not an FDA approval. Only a Drugs@FDA submission with status `AP` is an approval. A missing boxed warning on one label is not proof the drug has none.

The Claude Science cell runner, its report exporter, and its example datasets are not part of this plugin. `repro_package` is the bundle another person can rerun.
