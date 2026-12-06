---
name: omics-datasets
description: Deposited omics datasets. Use geo, arrayexpress, pride, metabolights, or mgnify for the archive named in the question. A hit is a dataset record, not a paper. Data files are not downloaded.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Omics datasets

Use the native tools. `literature_search` suggests the archive the wording names, and `geo` when it asks for a deposited omics dataset. `dataset_search` is DataCite, Zenodo, and Figshare. It does not search these archives. This page is the order of calls.

| Question | Tool | Call |
|---|---|---|
| Expression series by words or date | `geo` | `search`, with `gse[ETYP]` in the term |
| One GEO series | `geo` | `series` |
| Sample headers for that series | `geo` | `series` with `include_samples: true` |
| Functional-genomics experiment by words | `arrayexpress` | `search` |
| One ArrayExpress experiment | `arrayexpress` | `experiment` |
| Its file links or sample sheet | `arrayexpress` | `files` or `samples` |
| Proteomics project by words or facet | `pride` | `search` |
| One PXD or PAD project | `pride` | `project` |
| Which indexed projects name this protein | `pride` | `protein` |
| Proteins on an affinity project | `pride` | `proteins`, PAD only |
| Public metabolomics accessions | `metabolights` | `list` |
| One metabolomics study | `metabolights` | `study` |
| Its file names | `metabolights` | `files` |
| Metagenome studies by words or biome | `mgnify` | `search`, exactly one of `query` or `biome_lineage` |
| One metagenome study or its pipeline runs | `mgnify` | `study` or `analyses` |
| Papers about the dataset | `pubmed_search` | `lookup` on the PubMed ids the record already has |

## What a record is

- Every hit is a deposited dataset. Do not cite it as a paper. When the record has a PubMed id or DOI, that publication is a separate lookup.
- Nothing here downloads an expression matrix, a spectrum, a raw file, or sequencing reads. The tools return accessions and links.
- A GEO SuperSeries repeats the samples of its SubSeries. Count distinct GSM accessions before adding sample totals.
- An ArrayExpress facet has to be the archive's own term. A miss returns no rows and no error. A sample-sheet row is a file or a channel, not a donor.
- A PRIDE protein count is the identification index, not every project that identified the protein. `proteins` is for PAD projects. A PXD project is not a failure when that list is empty.
- MetaboLights has no keyword search. `list` is accessions. Read the title with `study`. A data-file count is not a count of runs when a run is a folder.
- An MGnify analysis is one pipeline run. Pass `query` or `biome_lineage`, not both. One page is not the whole study list.

Cite the archive, the accession, and the retrieval date.

## What this skill does not do

It does not search DataCite, and it does not run a local expression, proteomics, or metagenome analysis. A local command stays on `analysis_run`.
