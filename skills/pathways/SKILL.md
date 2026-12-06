---
name: pathways
description: Pathway membership, functional associations, curated interactions, and macromolecular complexes. Use reactome, stringdb, intact, or complexportal. A STRING score is not an IntAct interaction. KEGG is not included.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Pathways

Use the native tools. `literature_search` suggests the service the wording names. This page is the order of calls. KEGG is not included.

| Question | Tool | Call |
|---|---|---|
| Which Reactome pathways match these symbols | `reactome` | `pathways` |
| Does STRING know this symbol | `stringdb` | `map` |
| Functional associations at a score cutoff | `stringdb` | `network` |
| Sequence similarity among a small set | `stringdb` | `homology` |
| Best homologue in another species | `stringdb` | `homologs` |
| How many IntAct evidence rows a protein has | `intact` | `interactor` |
| Curated interaction evidence above a score | `intact` | `interactions` |
| One IntAct experiment | `intact` | `details` |
| Complexes that contain this accession | `complexportal` | `search` |
| One complex and its stoichiometry | `complexportal` | `complex` |
| Papers named by a record | `pubmed_search` | `lookup` |

## What a number is

- A Reactome `entities_pvalue` and `entities_fdr` come from Reactome's Analysis Service. They are not a test run here, and they are not evidence that the genes act together in an experiment. Projection is on, so `entities_found` can count related molecules. The page is the top pathways, not every pathway in the hierarchy. Symbols are matched as written. Human is taxon 9606.
- A STRING `score` is a functional-association score. It is not an IntAct MI score and not proof of a physical interaction. Read `unmapped` first. When one symbol maps, STRING may add partners; those are not its full interaction list. Compare `score` with `required_score / 1000` when the table's maximum is at most 1. An absent homology pair is not a bitscore of zero. The release is 12.0.
- An IntAct row is one piece of evidence. The same pair can appear again for another paper. `negative` true means the paper reports that they do not interact. The species filter can keep a partner from another species. The tool returns one page. It does not expand a partner network. Read `interaction_count` before asking for a hub.
- A Complex Portal record is a complex, not a binary interaction. `predicted_complex` true is not a curated complex. `search` matches participant cross-references unless `participants_only` is false. The result is one page.

Cite the source, the identifier, the release or retrieval date, and, for STRING, the score cutoff.

## What this skill does not do

It does not call KEGG. Load `external-recipes` for why a KEGG dump is not in this package. It does not download a Reactome gene-set file, draw a STRING image, or walk every interaction of a hub protein.
