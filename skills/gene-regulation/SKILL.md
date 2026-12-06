---
name: gene-regulation
description: Transcription-factor motifs, RNA families, genome tracks, and called binding sites. Use jaspar for a motif matrix, rfam for an RNA family, ucsc for sequence or a track, and unibind for ChIP-seq binding sites.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Gene regulation

Use the native tools. `literature_search` also suggests `jaspar`, `rfam`, `ucsc`, and `unibind` when the wording asks for a motif, an RNA family, a genome-browser track, or transcription-factor binding sites. This page is the order of calls.

| Question | Tool | Call |
|---|---|---|
| Which motif profiles match a factor name | `jaspar` | `search` |
| The profile for one versioned matrix id | `jaspar` | `matrix` |
| What an RNA family is | `rfam` | `family`, an accession such as `RF00001` or a name such as `5S_rRNA` |
| Sequence of a short genomic window | `ucsc` | `sequence` |
| Chromosome sizes | `ucsc` | `chromosomes` |
| The name of a track | `ucsc` | `tracks`, with `filter_text` |
| Items from one track in a window | `ucsc` | `track` |
| Which UniBind datasets exist for a factor | `unibind` | `search` |
| One dataset's cell line and JASPAR matrix | `unibind` | `dataset` |
| Called sites in a window | `unibind` | `region` |
| The gene at those coordinates | `ensembl` | `overlap` or `lookup` |
| Papers | `pubmed_search` | `search` or `lookup` |

## Coordinates

UCSC and UniBind use a `chr` prefix and a 0-based half-open interval. Base 1 of a chromosome is start 0. An Ensembl start is one higher than the UCSC start. The end is the same number. Convert before comparing a site with an Ensembl gene. There is no UniBind hg19 hub. Lift older human coordinates to hg38 before `unibind` `region`.

## What a record is

- A JASPAR matrix is a count profile. `search` with `version: "latest"` leaves out superseded versions. `matrix` needs the version, `MA0139.1`, not `MA0139`. The consensus is the most frequent base in each column. It is not a genomic site. Data are CC BY 4.0.
- An Rfam result is the family record: accession, name, description, clan, and release. The seed alignment and the covariance model are not downloaded. Data are CC0.
- A UCSC track item belongs to that track. Terms differ by track. Cite the genome and the track name. `sequence` is at most 2000 bases. `tracks` needs a filter because the full list is large. A track item is not a paper.
- A UniBind site is one called interval from a ChIP-seq dataset in the Robust or Permissive collection. `region` reads the collection's UCSC hub and can keep one factor with `tf_name`. It is not proof the factor is bound in every cell, and it is not a clinical classification.

Cite the database, the id, and the retrieval date on the result.

## What this skill does not do

It does not run a motif scan across a sequence, download an Infernal model, or report a population allele frequency. A gene id stays on `ensembl`. A protein domain stays on `interpro`.
