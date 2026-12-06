---
name: external-recipes
description: Where MyGene, a bulk BioMart table, KEGG, an EMDB map, a docking program, and an scvi-tools training run live. The plugin keeps the lookup and the ledger. The table, the map, the program, and the trainer stay outside the package.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# External recipes

Use the tools already in the plugin for the record. Use this page when the user wants the large object that those tools do not carry. The npm package does not contain that object.

| Need | Record already here | Large object | Where the large object goes |
|---|---|---|---|
| A gene id across databases | `ensembl` `xrefs`, `science_source` `resolve` | [MyGene](https://mygene.info) | Not connected. Do not invent a MyGene record. A future tool would be one JSON call, not a database file. |
| One gene's attributes | `ensembl` | A bulk [Ensembl BioMart](https://www.ensembl.org/biomart/martview) table | Not stored here. A full export the user asks for is a workspace file, with a row cap, recorded if they run a command. It is not a file in this package. |
| One pathway | `reactome`, `stringdb`, `intact`, `complexportal` | [KEGG](https://www.kegg.jp) | Not included. KEGG's licence does not allow this package to redistribute the pathway set. Do not download a KEGG dump or ship KGML. |
| A cryo-EM entry | `emdb` | The map file named on that entry | The workspace, only after the user asks for the file and the entry's size is stated. `dataset_get` does not fetch EMDB maps. The map is not part of the plugin. |
| A listed compound and a receptor file | `science_source`, `zinc`, `chem_toolkit` | A docking program such as [AutoDock Vina](https://github.com/ccsb-scripps/AutoDock-Vina) | The user's machine or a GPU runner. This skill does not write the docking command and does not dock. |
| A cell type and a count matrix the user already has | `cellguide` | [scvi-tools](https://github.com/scverse/scvi-tools) | The user's machine or a GPU runner. This skill does not install it or train a model. |

## How a run is recorded

A command the user runs on this machine is recorded with `analysis_run`. A GPU run uses `modal_run`, `runpod_run`, or `vastai_run`. The ledger stores the command, the input hashes, and the numbers the program printed. It does not store the program.

Quote a score, a loss, or a map path only from that run or from a file already in the workspace. Name the program and the version the run printed.

## What this skill does not do

It does not add MyGene, BioMart, or KEGG as tools. It does not clone a repository, pip-install a trainer, download an EMDB map into the package, or write a docking or training command. A pathogen, a toxin, or a request to get past a biosecurity check stops here.
