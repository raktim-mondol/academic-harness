---
name: gene-protein-lookup
description: Gene and protein identifiers, expression, domains, and ontology terms. Use science_source for a UniProt entry, ensembl for a gene id or region, proteinatlas for tissue expression, interpro for domains, quickgo for GO annotations, ols for a term id, and antibodyregistry for an RRID.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Gene and protein lookup

Use the native tools. `literature_search` also suggests `ensembl`, `proteinatlas`, `interpro`, `quickgo`, `ols`, and `antibodyregistry` when the wording asks for an id, expression, a domain, a term, or an antibody rather than papers. This page is the order of calls.

| Question | Tool | Action |
|---|---|---|
| A protein's name, function, length, or sequence | `science_source` | `source: "uniprot"`, `search` or `get` |
| The Ensembl gene id on a UniProt accession | `science_source` | `resolve`, `to: "ensembl"` |
| The NCBI GeneID on a UniProt accession | `science_source` | `resolve`, `to: "entrez"` |
| A symbol, coordinates, or stable id | `ensembl` | `lookup` |
| External ids for that gene | `ensembl` | `xrefs` |
| An ortholog in another species | `ensembl` | `homology` |
| Sequence for an id or a region | `ensembl` | `sequence` |
| Genes inside a genomic interval | `ensembl` | `overlap` |
| A predicted consequence for one variant | `ensembl` | `vep` |
| Which gene a name points at in the atlas | `proteinatlas` | `search` |
| Tissue expression for an Ensembl gene | `proteinatlas` | `gene` |
| Domains on a UniProt protein | `interpro` | `protein` |
| What one InterPro entry is | `interpro` | `entry` |
| GO annotations for a UniProt protein | `quickgo` | pass the accession |
| An ontology id from a disease or cell name | `ols` | `search`, then `term` |
| One antibody, or its RRID | `antibodyregistry` | `search` or `get` |
| Abstracts for the papers those records cite | `pubmed_search` | `lookup` |

## Identifiers

1. Start from the id you have. A protein accession is `science_source` with `source: "uniprot"`. A gene symbol is `ensembl` `lookup` with `species` set. Human is the default.
2. `resolve` with `to: "ensembl"` returns the gene id stored on the UniProt entry, with the version suffix removed. `to: "entrez"` returns the NCBI GeneID. Neither call invents an id the entry does not list.
3. `ensembl` `xrefs` is the other direction: from a symbol or an Ensembl id to external databases. `db_counts` covers every link Ensembl returned. The record list is capped.
4. `ols` `obo_id` uses a colon, `MONDO:0005105`. Open Targets wants the underscore form, `MONDO_0005105`. `short_form` is that underscore form.

## What a record is

- An Ensembl coordinate is for the assembly named on the lookup. A region drops a leading `chr`.
- `vep` is a predicted consequence on the reference assembly. It is not a clinical classification and not a population frequency.
- `proteinatlas` expression is a measurement in the atlas samples. The gene action keeps tissue specificity and a short nTPM list. It does not return the cancer-prognostic columns. The license is CC BY-SA 4.0.
- An InterPro row is a signature match, with start and end on the protein. It does not by itself prove the function named on the entry.
- `quickgo` `count` is the total number of annotations. The records are one page. Evidence `IEA` is electronic. A gene symbol is refused. Pass the UniProt accession.
- An antibody `RRID` identifies a catalog item. It does not show that the antibody worked in an experiment.

Cite the database, the id, and the retrieval date on the result.

## What this skill does not do

Europe PMC abstracts for a list of PMIDs, PMCIDs, or DOIs are `pubmed_search` `lookup`. MyGene is not a separate tool: Ensembl cross-references and UniProt `resolve` answer the same id mapping. A bulk BioMart table is not a tool. Load `external-recipes` for where those large lookups would live. Germline population frequencies are not here. Papers stay on `pubmed_search`.
