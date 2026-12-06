---
name: drug-research
description: FDA applications, drug labels, trials, and Open Targets associations. Use drugsfda for an approval or a generic, openfda for a label or a safety report, clinicaltrials for a registration, and opentargets for a disease's targets and known drugs.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Drug research

Use the native tools. `literature_search` also suggests `opentargets` and `drugsfda` when the wording asks for a drug target or an FDA application, so those calls are not limited to this skill. This page is the order of calls.

| Question | Tool | Action |
|---|---|---|
| Which application, sponsor, and original approval | `drugsfda` | `search` or `application` |
| How applications split by sponsor, status, form, or class | `drugsfda` | `count` or `classes` |
| Products with the same active ingredients as a brand | `drugsfda` | `equivalents` |
| Dataset-wide application counts | `drugsfda` | `statistics` |
| Indication, boxed warning, or another label section | `openfda` | endpoint `drug/label`. Pass `sections` for the text of a named section |
| Adverse-event reports or a recall | `openfda` | `drug/event` or `drug/enforcement` |
| A registered trial, its phase, or its posted results | `clinicaltrials` | `search`, then `get` with `include_results: true` |
| The id for a disease, gene, or drug name | `opentargets` | `search` |
| Targets associated with a disease | `opentargets` | `targets` |
| Diseases associated with a gene | `opentargets` | `target` |
| Drugs and clinical candidates for a disease | `opentargets` | `drugs` |
| One drug's mechanisms | `opentargets` | `drug` |
| A sample of evidence for one target in one disease | `opentargets` | `evidence` |
| Papers behind any of these records | `pubmed_search` | `search`, `lookup`, or `citations` |

## Approvals and labels

1. `drugsfda` `search` with one specific filter. An application number is `NDA`, `ANDA`, or `BLA` plus six digits. `application` reads that one record.
2. The original approval is the `ORIG` submission whose status is `AP`. Only `AP` is an approval. `efficacy_supplement_count` counts approved efficacy supplements. It is not a list of indications.
3. `Discontinued` means that product's marketing status, not that the application was never approved. `None (Tentative Approval)`, with no approved original submission, is not a US marketing approval.
4. `generic` and `pharm_class` only see applications that carry a harmonized block. Treat that `total` as a lower bound. `active_ingredient` matches inside a longer name, so compare the ingredient strings before you count.
5. One company is often stored under several sponsor names. A `count` on `sponsor_name` shows the common ones. Report one name as that name's count.
6. `equivalents` keeps products whose active-ingredient names are the same set. Strength, form, and route are ignored. A biosimilar whose ingredient adds a four-letter suffix is a different string and will not appear. Read `te_code` on the product before calling two products substitutable. Names in `brand_names_left_out` are other products of the same applications.

`openfda` endpoint `drug/label` is the prescribing information. The record names the brand, generic, substance, route, and application numbers it has, and lists which warning sections are present. `has_boxed_warning: false` means that label has no boxed warning section. It does not mean the drug has none. Pass `sections`, for example `dosage_and_administration` or `warnings_and_cautions`, when you need the text. Many labels have no harmonized names, so a name filter can miss them. Say that when `total` is 0.

Cite openFDA, the dataset (Drugs@FDA or drug labeling), the application number or the label `set_id` and `effective_time`, and `last_updated` when the result has it. The data are CC0. Do not rely on openFDA for a decision about a person's care.

## Targets

1. `opentargets` `search` to get an id. A disease id uses an underscore, `MONDO_0005138`, not a colon.
2. `targets` for a disease, or `target` for an Ensembl gene id. Report the score with the symbol and the id. `datatype_scores` say which evidence types contributed. A score is not proof the gene drives the disease.
3. `drugs` for what Open Targets records against that disease. `stage_counts` summarize the rows that were fetched. `max_clinical_stage` can be a past or withdrawn program, and an approval can be any country's. Do not call a drug FDA-approved from this field. Confirm with `drugsfda`.
4. `drug` with the row's `chembl_id` for mechanisms. `evidence` returns a sample; `count` is the total, and a row is not a clinical classification.
5. When `truncated` is true, or `count` is larger than the rows you have, say the list was cut.

Cite the Open Targets Platform and the ids. The data are CC0.

## One indication

When the question is one patient population, collect in this order and cite each source. Do not fill a gap with a guess.

1. Who the patients are: the definition, the aliases, and how they are identified. A biological state that is not a diagnosis should be named as one.
2. Epidemiology from papers: `pubmed_search` for prevalence, incidence, and who is affected.
3. Biology and current treatment: papers for mechanism and biomarkers, `drugsfda` and `openfda` for approved products and label text, `opentargets` for ranked targets and known drugs.
4. Trials: `clinicaltrials` for the registration, the phase, the status, and any posted results. A registry record is not a published result.

Write from those records. This skill does not draft a second report format.

## What this skill does not do

It does not score adverse-event disproportionality. A `drug/event` row is a report, not a patient, and a drug on the report may not have been the suspected drug. It does not run a docking screen. Open Targets does not replace Drugs@FDA, and Drugs@FDA does not include every CBER-regulated biologic.
