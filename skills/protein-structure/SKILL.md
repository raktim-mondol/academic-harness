---
name: protein-structure
description: Experimental structures, predicted models, and cryo-EM maps. Use science_source for RCSB PDB and AlphaFold DB, and emdb for a map or entry. An AlphaFold model stays a prediction. Local geometry stays on structure_toolkit.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Protein structure

Use the native tools. `literature_search` suggests `emdb` when the wording names EMDB or an EMD accession. This page is the order of calls. Chains, ligands, contacts, and superposition of a file already in the workspace stay on `structure_toolkit`.

| Question | Tool | Call |
|---|---|---|
| Experimental entries by text, organism, taxonomy, UniProt accession, method, resolution, or ligand id | `science_source` | `search`, source `rcsb-pdb` |
| One PDB entry, its citation, and its entity ids | `science_source` | `get`, source `rcsb-pdb` |
| Polymer chains and UniProt coverage | `science_source` | `get`, source `rcsb-pdb`, part `entities` |
| Nonpolymer components, SMILES, and InChIKey | `science_source` | `get`, source `rcsb-pdb`, part `ligands` |
| Save a deposited coordinate file or the first biological assembly | `science_source` | `fetch`, source `rcsb-pdb`, format `cif`, `pdb`, or `assembly` |
| Which accessions have a predicted model | `science_source` | `coverage`, source `alphafold` |
| One predicted model, its pLDDT, and its file links | `science_source` | `get`, source `alphafold` |
| Save that predicted coordinate file | `science_source` | `fetch`, source `alphafold` |
| A cryo-EM map or EMDB entry | `emdb` | `search`, then `entry` |
| Map, sample, imaging, or citation detail | `emdb` | `section` |
| Average Q-score and atom inclusion | `emdb` | `validation` |
| Chains, contacts, or superposition of a saved file | `structure_toolkit` | on the workspace path |

## What a number is

- An RCSB resolution is the smallest value RCSB stores in `resolution_combined`. NMR entries often have none. `ligand_comp_ids` lists components linked covalently or through a metal. An empty ligand list is not proof that nothing is bound. Ions, buffers, and cryoprotectants are nonpolymer entities. A sugar chain is a branched entity. A short peptide is a polymer entity.
- Polymer coverage counts the deposited sample, including residues with no coordinates. `structure_toolkit` on the saved mmCIF is how you see which residues are present.
- An AlphaFold model is a prediction. `global_plddt` and `fraction_plddt` are confidence, not an experiment. The bands are very low below 50, low from 50 to 70, confident from 70 to 90, and very high above 90. One accession can have several models. `coverage` reports the first listed model, which can be an isoform. `fetch` by id saves that predicted coordinate file.
- An EMDB hit can be obsoleted. Keep `current_status` `REL`, or put that status in the query. `num_found_released` is the released facet, not the length of the page. The map file is not downloaded. A fitted PDB id is an experimental model for `science_source`. A Q-score is EMDB's average. The tool does not return a per-residue table.

Cite the database, the identifier, the retrieval date, and the license on the record. RCSB metadata is CC0. AlphaFold DB is CC BY 4.0.

## What this skill does not do

It does not download an EMDB map, run a reconstruction, or dock a ligand. Load `external-recipes` for a map file or a docking program. The map stays in the workspace, and the program stays on the user's machine. It does not treat an AlphaFold model as an experiment. It does not compute chains, contacts, or RMSD. That is `structure_toolkit` on a file already in the workspace.
