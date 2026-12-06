---
name: single-cell
description: Cell-type markers from CELLxGENE CellGuide, and bulk tissue expression and eQTLs from the GTEx Portal. scvi-tools is a pointer. A local command is recorded with analysis_run. GTEx TPM is not a single-cell measurement.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Single cell

Use the native tools. `literature_search` suggests `cellguide` or `gtex` when the wording names them. This page is the order of calls.

| Question | Tool | Call |
|---|---|---|
| Which CL id matches this cell-type name | `cellguide` | `search` |
| One cell type, its description, and where it is found | `cellguide` | `cell` |
| Computational or canonical marker genes | `cellguide` | `markers` |
| Human tissues for a cell type | `cellguide` | `tissues` |
| Which CELLxGENE collections support that record | `cellguide` | `sources` |
| Parents or children in the Cell Ontology | `ols` | the CL id |
| Which GTEx release and GENCODE version | `gtex` | `datasets` |
| The tissueSiteDetailId for a tissue | `gtex` | `tissues` |
| A symbol's versioned GENCODE id in gtex_v8 or gtex_v10 | `gtex` | `genes` |
| Median TPM by tissue | `gtex` | `expression` |
| Highest median-TPM genes in one tissue | `gtex` | `top` |
| Precomputed significant eQTLs for one gene | `gtex` | `eqtl` |
| A local scvi-tools command the user runs | `analysis_run` | record the command |

[scvi-tools](https://github.com/scverse/scvi-tools) fits models such as scVI and scANVI to a count matrix. This skill names that repository. It does not install the package, vendor weights, or train a model.

## What a number is

- A CellGuide `marker_score`, `specificity`, `mean_expression`, and `percent_cells` are CellGuide's. They are not a differential-expression test run here. Computational `markers` keeps human rows for all tissues together. `filtered_to_zero` true means the file had rows for other organisms or tissues. A canonical row's source is its `publication`.
- `description_source` `validated` is CellGuide's curated text. `gpt` is machine-generated. Say so, or quote `ontology_description` instead. `matched_from_name` true means a name was resolved to one CL id. Read `other_hits` before treating a partial name as that cell type.
- A GTEx `median` is bulk RNA-seq TPM for `dataset_id`. It is not a single-cell measurement and not a CellGuide marker score. gtex_v8 uses GENCODE v26. gtex_v10 uses GENCODE v39. A bare Ensembl id is resolved to that version. `other_matches` lists other genes that share the symbol.
- An eQTL `p_value` and `nes` are GTEx's precomputed significant associations. `total` 0 means this query returned none. It does not mean an absent variant was tested and found negative. `top` leaves out mitochondrial genes unless `filter_mt_gene` is false. The page is not every gene in the ranking. Read `total_genes_in_ranking`.

Cite CellGuide with the CL id and the snapshot id, and name `description_source`. Cite the GTEx Portal with the dataset id. The portal licence asks for its own attribution statement: [GTEx license](https://gtexportal.org/home/license).

## What this skill does not do

It does not download a count matrix, a h5ad file, or per-sample TPM vectors. It does not calculate an eQTL on demand. It does not install or run scvi-tools. Load `external-recipes` for that trainer. A command the user runs on this machine is recorded with `analysis_run`. A GPU run uses `modal_run`, `runpod_run`, or `vastai_run`.
