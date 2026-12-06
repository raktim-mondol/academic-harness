---
name: cancer-genomics
description: Tumor cohorts and clinical variant evidence. Use cbioportal for mutation frequency, hotspots, and copy number in TCGA, MSK-IMPACT, or GENIE, and civic for CIViC evidence on therapy, resistance, diagnosis, or prognosis. Not germline.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Cancer genomics

Use the native tools. `literature_search` also suggests `cbioportal` and `civic` when the wording asks for a cohort or for curated variant evidence, so those calls are not limited to this skill. This page is the order of calls.

| Question | Tool | Action |
|---|---|---|
| Which cohorts exist for a cancer type | `cbioportal` | `studies` |
| How big is a study, and which profiles it has | `cbioportal` | `study` |
| Hotspots and mutation counts for one gene in one study | `cbioportal` | `mutations` |
| How often a gene is mutated across cohorts | `cbioportal` | `frequency` |
| Amplification or deep deletion | `cbioportal` | `cna` |
| Whether a study records stage, subtype, or survival fields | `cbioportal` | `clinical_attributes` |
| CIViC's id for a gene | `civic` | `gene` |
| Variants CIViC curates for that gene | `civic` | `variants` |
| One variant, or a name such as V600E | `civic` | `variant` |
| Drug response, resistance, diagnosis, or prognosis | `civic` | `evidence`, then `assertion` |
| Turn a disease, drug, or profile name into an id | `civic` | `disease`, `therapy`, `molecular_profile` |
| Papers behind a cohort or an evidence item | `pubmed_search` | `search`, `lookup`, or `citations` |
| Registered trials for the therapy or disease | `clinicaltrials` | `search` |

## Cohort first

1. `cbioportal` `studies` with a short keyword or an exact `cancer_type_id` (`brca`, `paad`). A long lowercase phrase often matches nothing. `glioma` can hit oligodendroglioma studies when `oligodendroglioma` hits none.
2. `study` on the id you will use. Read `molecular_profiles` before asking for mutations or copy number. `sample_count` is the study size; `sequenced_sample_count` on a study list is not.
3. `mutations` or `cna` for one gene in one study. The counts (`total_mutations`, `top_protein_changes`, `alteration_counts`) cover every row. The row list is capped; `truncated` means the list was cut, not the count.
4. `frequency` for up to 12 studies. Report `mutated_samples` of `sequenced_samples`. That is samples, not patients.

`frequency: null` is not 0%. A panel that left the gene out looks the same as a gene that was sequenced and never mutated. Report 0% only when the study is whole-exome, whole-genome, or a panel you know includes the gene. Otherwise say no mutation was found and the gene may not have been sequenced. The same caution applies when `total_mutations` or `total_events` is 0.

`clinical_attributes` names fields. It does not return stage, survival, or treatment values. `has_overall_survival` means both `OS_STATUS` and `OS_MONTHS` exist.

Cite cBioPortal, the `study_id`, and the study's `citation` and `pmid`. The license on the result is ODbL-1.0 unless that study's record adds terms.

## Evidence second

Take a protein change that was recurrent in the cohort, or a variant the user named.

1. `civic` `gene` with the HUGO symbol. Use `records[0].id` as `gene_id`.
2. `variants` with that `gene_id`, or `variant` with `name` and `gene_id`.
3. Evidence and assertions take the variant's `singleVariantMolecularProfileId` as `molecular_profile_id`.
4. Pass `status: "ACCEPTED"`. A `SUBMITTED` record is not accepted evidence. Say so if one is in the result.
5. Read `significance` only together with `evidenceDirection` or `assertionDirection`. `DOES_NOT_SUPPORT` does not by itself say what the study found; read that item's `description`.
6. Name CIViC, the EID or AID (`name` on the record), and the `link`. The source `citation` is the paper. Data are CC0.

These records are not medical advice. Say that when the answer bears on a person's care.

An evidence or assertion search with no filter is refused. `max_pages` defaults to 2. When `truncated` is true, `total_count` is larger than the records you have; raise `max_pages` (maximum 10) or narrow the filter rather than treating the page as the whole set.

`disease`, `therapy`, and `molecular_profile` resolve a name to an id when you do not yet have one.

## What this skill does not do

Germline frequencies, gnomAD, and ClinGen classifications are not here. Cell-line dependencies and Sanger Cell Model Passports are not here. COSMIC and OncoKB are not connected; do not invent their tiers. A cBioPortal count is not functional proof that a mutation is a driver.
