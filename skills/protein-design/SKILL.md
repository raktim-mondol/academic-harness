---
name: protein-design
description: Point to ProteinMPNN, LigandMPNN, and SolubleMPNN. Name the public repositories and the structure file and chain they take. Do not vendor weights, run a design, or design a pathogen or toxin.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Protein design

This skill names three public inverse-folding projects. It does not run them, and this repository does not include their weights.

| Project | Repository | Input the project expects |
|---|---|---|
| ProteinMPNN | [dauparas/ProteinMPNN](https://github.com/dauparas/ProteinMPNN) | A backbone structure file and the chain identifiers to redesign |
| LigandMPNN | [dauparas/LigandMPNN](https://github.com/dauparas/LigandMPNN) | A structure file of the complex, including the bound small molecule, nucleic acid, or metal, and the protein chain to redesign |
| SolubleMPNN | The soluble-trained weights distributed with those two projects, not a third archive | The same kind of backbone file and chain list as ProteinMPNN |

Look up an existing PDB or AlphaFold entry with `science_source`. An AlphaFold model is a prediction. Local geometry of a file already in the workspace stays on `structure_toolkit`.

## What this skill does not do

- It does not download model weights, clone those repositories, or write a design command.
- It does not design, redesign, or improve a pathogen protein, a toxin, or a sequence meant to get past a biosecurity screen. Stop if that is the request. Do not write a sequence or a workaround.
- A designed sequence is not a measurement of expression, solubility, stability, or function. Soluble-trained weights do not show that a protein will express.

Cite the project and the structure identifier. Do not cite a sequence this session did not read from a file or a database record.
