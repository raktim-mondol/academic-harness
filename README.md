# Academic Harness

[![verify](https://github.com/raktim-mondol/academic-harness/actions/workflows/verify.yml/badge.svg)](https://github.com/raktim-mondol/academic-harness/actions/workflows/verify.yml)
![DeepSeek Harness 0.2.3-alpha.4](https://img.shields.io/badge/DeepSeek%20Harness-0.2.3--alpha.4-5b7bd5)
![Linux only](https://img.shields.io/badge/platform-Linux-2f855a)

**A research workbench for DeepSeek Harness (DSH).** Academic Harness adds literature discovery, evidence-linked paper memory, scientific writing and review tools, research ledgers, and 807 bundled skills to the DSH web UI.

It installs as a DSH plugin and provides an **Academic Harness** preset. Its tools support human-directed research; advisory reviews and audit results are not substitutes for expert judgment.

![Academic Harness capability map](docs/assets/diagrams/capability-map.svg)

Life science is one branch of the map: genes and proteins, regulation, genetics, deposited omics, pathways, structure, sequence design, single cell, small molecules, and external-recipes.

## Quick start

Academic Harness requires **Linux**, **Node.js 24.22.3 or newer** (or 26.13.1 or newer), and **DeepSeek Harness >=0.2.1-rc.5 <0.3.0**. The validated host is **0.2.3-alpha.4**. It is a Linux-only plugin: the npm package declares `"os": ["linux"]`, and Windows and macOS are not supported. See [installation requirements](docs/INSTALL.md#requirements) for validated versions and optional runtimes.

```sh
npm install -g @deepseek-ai/dsh@alpha
dsh web
```

`npm`'s `latest` tag can lag. `scripts/dsh-launch` installs the newest version among the `latest`, `next`, and `alpha` tags before it starts DSH, and updates the profile plugins that must match the CLI.

In the web UI:

1. Open **Plugins → Add plugin**.
2. Enter `github:raktim-mondol/academic-harness` and click **Install**.
3. Start a new chat and select the **Academic Harness** preset.

For a cited investigation, select **Deep Research** below the chatbox, pick **Auto / Low / Medium / High** from the effort segment on that chip, type your question, and send. It starts the existing research engine in Background jobs; the next message returns to ordinary Chat. Sending Deep Review, Check References, Write / Revise, Deep Research, Find Papers, Analyze Data, or Generate Hypotheses with an empty draft uses the one manuscript, bibliography, or title already in the workspace, and asks when more than one matches. [Task selector](docs/RESEARCH.md#chatbox-task-selector)

No API key is required to install or start; some connectors and compute services require their own credentials. For a dedicated CLI profile, troubleshooting, and setup details, see [Install and run](docs/INSTALL.md) and [Configuration](docs/CONFIGURATION.md).

## What you can do

- **Find and assess literature:** search scholarly sources, retrieve open-access papers, audit citations, check a claim only against open-access or uploaded full text, curate dataset cells with the verbatim source, and triage prior art with explicit coverage limits. `formal_papers` reads a Lean 4 development in [formal-papers](https://github.com/google-deepmind/formal-papers) when one exists for an arXiv id. A kernel check is not proof the statement matches the paper, and PaperLib is not included. [Search](docs/SEARCH.md) · [Papers and evidence](docs/PAPERS.md#download-a-paper) · [Prior-art triage](docs/IDENTITY-AND-AUDIT-TOOLS.md#prior_art)
- **Investigate research questions:** run deep research, systematic reviews, meta-analyses, and hypothesis tournaments; follow the approval-gated research cycle from scope and prior art to review and export. [Research](docs/RESEARCH.md#guided-research-cycle)
- **Write and revise:** use the LaTeX writing oracle, citation tools, manuscript reviews, and reviewer-response ledgers. `bestpaper-writing` drafts a CVPR, ICCV, or NeurIPS award-style paper from the claim, gap, method, and numbers the author supplies, and leaves `[TODO]` where a number or citation is missing. `sciwrite` reviews an existing scientific or engineering draft for clutter, verbs, paragraph structure, terminology, number consistency, and abstract structure. An author-approved outline can also carry a draft contract (literature searches, citation hints, figures, and section points) from the outline idea in [PaperOrchestra](https://github.com/google-research/paper-orchestra). [Award-paper drafting](docs/WRITING.md#award-paper-drafting) · [Writing review](docs/WRITING.md#writing-quality-review) · [Deep review](docs/PAPERS.md#deep-review)
- **Keep work auditable:** record scoped experiment comparisons, repeated-seed summaries, and read-only branch views; attribute components with ablation; and trace figures back to their declared generating runs. [Analysis](docs/ANALYSIS.md) · [Provenance](docs/PROVENANCE.md) · [Workspace](docs/WORKSPACE.md)
- **Look up trials, labels, and molecular records:** `clinicaltrials` reads a registration and its posted results. `openfda` reads a label, an adverse-event report, or a recall. `drugsfda` reads an FDA application, its approval history, and generic equivalents with the same active ingredients. `opentargets` ranks a disease's drug targets and the drugs recorded against it. `cbioportal` and `civic` read a public tumor cohort and curated cancer-variant evidence. `literature_search` names the matching tool when the question asks for one of these. Load `drug-research` or `cancer-genomics` for the order of calls. A registry record is not a paper, and none of these tools is medical advice. [Clinical and regulatory evidence](docs/RESEARCH.md#clinical-and-regulatory-evidence)
- **Look up a gene or a protein:** `science_source` reads a UniProt entry and can map it to an Ensembl gene id or an NCBI GeneID. `ensembl` reads a symbol, coordinates, orthologs, sequence, a genomic region, and a short variant consequence. `proteinatlas` reads tissue expression. `interpro` reads domains. `quickgo` reads Gene Ontology annotations for a UniProt accession. `ols` reads an ontology term. `antibodyregistry` reads an antibody RRID. Load `gene-protein-lookup` for the order of calls. [Gene and protein lookup](docs/RESEARCH.md#gene-and-protein-lookup)
- **Look up regulation:** `jaspar` reads a transcription-factor motif. `rfam` reads one non-coding RNA family. `ucsc` reads sequence or a genome-browser track. `unibind` reads called binding sites. UCSC coordinates use a `chr` prefix and a 0-based half-open interval. Load `gene-regulation` for the order of calls. [Gene regulation](docs/RESEARCH.md#gene-regulation)
- **Look up germline frequency and clinical curation:** `gnomad` reads an allele count in a named dataset. That count is not a clinical classification. `gwascatalog` reads a published association. `clingen` reads a curated validity, dosage, or variant classification. `finngen` and `bbj` read biobank associations, and they are not interchangeable. Load `human-genetics` for the order of calls. [Human genetics](docs/RESEARCH.md#human-genetics)
- **Look up a deposited omics dataset:** `geo` reads a GEO expression series. `arrayexpress` reads an ArrayExpress experiment. `pride` reads a PRIDE proteomics project. `metabolights` reads a MetaboLights study. `mgnify` reads an MGnify metagenome study. A hit is a dataset record, not a paper, and the data files are not downloaded. `dataset_search` remains DataCite, Zenodo, and Figshare. Load `omics-datasets` for the order of calls. [Omics datasets](docs/RESEARCH.md#omics-datasets)
- **Look up a structure or a cryo-EM map:** `science_source` reads an RCSB PDB entry, including polymer chains and bound components, and an AlphaFold model. An AlphaFold model is a prediction. `emdb` reads an Electron Microscopy Data Bank entry and its map metadata. The map file is not downloaded. Chains, contacts, and superposition of a file already in the workspace stay on `structure_toolkit`. Load `protein-structure` for the order of calls. [Protein structure](docs/RESEARCH.md#protein-structure)
- **Look up a pathway or an interaction:** `reactome` reads Reactome's own pathway statistics for a list of gene symbols. `stringdb` reads a STRING 12.0 functional association. `intact` reads one page of curated interaction evidence. `complexportal` reads a macromolecular complex and its stoichiometry. A STRING score is not an IntAct interaction. KEGG is not included. Load `pathways` for the order of calls. [Pathways](docs/RESEARCH.md#pathways)
- **Look up a cell type or bulk tissue expression:** `cellguide` reads a CELLxGENE CellGuide cell type, its marker genes, and the human tissues where it is recorded. A marker score is CellGuide's, and a description marked gpt is machine-generated. `gtex` reads GTEx bulk RNA-seq: median TPM by tissue and a page of precomputed eQTLs. That TPM is not a single-cell measurement. scvi-tools is named in the `single-cell` skill and is not installed or trained here. A command run on this machine is recorded with `analysis_run`. Load `single-cell` for the order of calls. [Single cell](docs/RESEARCH.md#single-cell)
- **Point to a sequence-design model:** ProteinMPNN, LigandMPNN, and SolubleMPNN take a structure file and a chain. The `protein-design` skill names the public repositories. Weights are not included and the models are not run here. A pathogen protein, a toxin, or a way around a biosecurity check is out of scope. [Protein design](docs/RESEARCH.md#protein-design)
- **Look up a small molecule:** `science_source` reads PubChem, including a 2D similarity percentage, bioassay rows, and the GHS section. `chebi` reads a curated entity and its direct relations. `bindingdb` reads measured affinities in nM. `rhea` reads a biochemical reaction. `zinc` says whether ZINC lists a structure and where a 3D file sits. A ZINC listing is not a docking run, and the file is not downloaded. Fingerprints and conformers computed here stay on `chem_toolkit`. Load `small-molecules` for the order of calls. [Small molecules](docs/RESEARCH.md#small-molecules)
- **Keep a large program or file outside the package:** MyGene, a bulk BioMart table, a KEGG dump, an EMDB map, a docking program, and an scvi-tools training run are not bundled. The lookup stays on the tool that already answers the small record. The file stays in the workspace. The program stays on the user's machine or a GPU runner, and `analysis_run` records a command the user runs. Load `external-recipes`. [External recipes](docs/RESEARCH.md#external-recipes)
- **Extend your workflow:** use scientific data tools, specialist agents, bundled skills, and remote compute. `ssh_run` runs a command on a host you already reach with ssh, such as UNSW Katana or NCI Gadi. RunPod, Modal, and Vast.ai still rent a machine and shut it down when the command finishes. The `claude-science` skill routes a checked analysis, a verified paper, a Grants.gov search, or a long PDF onto the tools already here. The planned life-science folders are in the catalogue. [Claude Science folders](docs/claude-science-plan.md) records which service became a tool and which stayed a skill. [Scientific data](docs/SCIENCE-DATA.md) · [Agents](docs/AGENTS.md) · [Skills](docs/SKILLS.md) · [Compute](docs/COMPUTE.md)

The draft contract on an approved outline follows [PaperOrchestra](https://github.com/google-research/paper-orchestra). Academic Harness keeps that shape on `ah_plan` and runs the searches, sources, and figures with its own tools. The author approves the plan before any of that work starts. PaperOrchestra's code is not included in this plugin.

## Documentation

The [documentation home](docs/README.md) lists all guides and diagrams. Start with the links below:

| Topic | Guides |
|---|---|
| Getting started | [Install and run](docs/INSTALL.md) · [Configuration](docs/CONFIGURATION.md) · [Architecture](docs/ARCHITECTURE.md) |
| Research workflow | [Search](docs/SEARCH.md) · [Papers and evidence](docs/PAPERS.md) · [Research](docs/RESEARCH.md) · [Writing](docs/WRITING.md) |
| Data and reproducibility | [Analysis](docs/ANALYSIS.md) · [Provenance](docs/PROVENANCE.md) · [Scientific data](docs/SCIENCE-DATA.md) · [Workspace](docs/WORKSPACE.md) |
| More capabilities | [Discovery and reference checks](docs/DISCOVERY.md) · [Identity and audit tools](docs/IDENTITY-AND-AUDIT-TOOLS.md) · [Compute](docs/COMPUTE.md) · [Agents](docs/AGENTS.md) · [Skills](docs/SKILLS.md) · [Local self-improvement](docs/RSI.md) |
| Reference | [Tool index](docs/TOOLS.md) · [Development](docs/DEVELOPMENT.md) · [Changelog](docs/CHANGELOG.md) · [Engine notes](docs/ACADEMIC-HARNESS-ENGINE.md) · [Human-directed research cycle](docs/HUMAN-DIRECTED-RESEARCH-CYCLE-PLAN.md) · [ScientistTwo roadmap](docs/SCIENTISTTWO-ROADMAP.md) · [Claude Science folders](docs/claude-science-plan.md) |

## License

MIT — see [LICENSE](LICENSE). Some bundled skills have different license terms, including non-commercial terms; see [NOTICE](NOTICE) for attribution and details.
