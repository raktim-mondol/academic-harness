---
name: small-molecules
description: Compound identity, roles, measured affinities, biochemical reactions, and ZINC listings. Use science_source for PubChem, chebi, bindingdb, rhea, and zinc. A ZINC listing is not a docking run. Local chemistry stays on chem_toolkit.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Small molecules

Use the native tools. `literature_search` suggests `chebi`, `bindingdb`, `rhea`, or `zinc` when the wording names them. PubChem stays on `science_source`. This page is the order of calls. Descriptors, fingerprints, substructure search, and conformers of a structure already in hand stay on `chem_toolkit`.

| Question | Tool | Call |
|---|---|---|
| A name, SMILES, InChIKey, or CID in PubChem | `science_source` | `search`, source `pubchem`, with `namespace` |
| Compounds at a 2D Tanimoto percentage | `science_source` | `search`, source `pubchem`, `similarity_threshold` |
| One CID, its properties, or a few synonyms | `science_source` | `get`, source `pubchem` |
| Bioassay rows or the GHS section | `science_source` | `get`, source `pubchem`, part `bioassay` or `safety` |
| A ChEBI id for a name, formula, or InChIKey | `chebi` | `search` |
| Formula, roles, and cross-references | `chebi` | `entity` |
| Direct ChEBI relations | `chebi` | `ontology` |
| A wider ChEBI class tree | `ols` | the CHEBI id |
| Measured affinities for one UniProt target | `bindingdb` | `ligands` |
| Targets measured for a SMILES and its analogs | `bindingdb` | `targets` |
| Reactions for a ChEBI id, a full EC number, or equation text | `rhea` | `search` |
| One Rhea master reaction | `rhea` | `reaction` |
| Whether ZINC lists a structure, id, or catalog code | `zinc` | `smiles`, `id`, or `supplier` |
| Where a ZINC 3D file sits | `zinc` | `files` |
| A descriptor, fingerprint, or conformer computed here | `chem_toolkit` | on the SMILES or a saved file |

## What a number is

- PubChem `similarity_threshold` is a percentage from 1 to 100. PubChem does not return a score or a total. That search is not a `chem_toolkit` Morgan fingerprint. `xlogp` and `tpsa` are PubChem's computed properties. A bioassay outcome is PubChem's label for that assay. A missing GHS section is not proof of no hazard.
- ChEBI `stars` 3 means ChEBI curated the entry. `ontology` returns direct relations only.
- A BindingDB `affinity` is a string in nM. A leading `>` is above the tested range, not a number to rank as a binder. `n_rows_by_type` and `n_rows_by_target` count the set before the page is cut. `target_name` can be a mutant or a complex. The cutoff is sent to BindingDB, and the matching set is downloaded before the page is cut. The cutoff is at most 10000 nM.
- A Rhea master reaction is undirected. `left_side` and `right_side` follow the written equation. `directional_reactions` names the directed forms. A ChEBI id matches that id only. Rhea often stores the major species at pH 7.3, so a conjugate or tautomer from `chebi` `ontology` may be the id that matches. A partial EC number is refused.
- A ZINC `catalogs` value can be a make-on-demand library or an annotation set, not stock. An empty list names no seller. `dist` 0 can still match a stereoisomer. `files` gives a repository path and does not download it. `state` `pending` means call again with `task_id`.

Cite the database, the identifier, the retrieval date, and the licence on the record. ChEBI and Rhea are CC BY 4.0. BindingDB's curated rows and its ChEMBL-derived rows carry their own attribution terms.

## What this skill does not do

It does not dock a molecule, download a ZINC 3D file, or compute a fingerprint. Those local calculations stay on `chem_toolkit`. A ZINC listing is not a docking run. Load `external-recipes` for a docking program. This skill does not write the docking command.
