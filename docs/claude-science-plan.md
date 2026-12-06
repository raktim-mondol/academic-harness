# Claude Science folders

Work through `claude-science/*.zip` one folder at a time. Stop and ask before the next folder.

The zips are Anthropic skill packages (`LicenseRef-Anthropic`). Do not copy their `SKILL.md` text, Python clients, or the Claude Science binaries (`cs-bridge`, `cs-compute`, `cs-installer`). Read each zip to see which public services it calls, check those APIs on the web, and implement the missing calls as Academic Harness tools. Write a short skill, in this repo's own words, that only says which tool to call.

## How to add a folder

1. List the zip. Note each service under `skills/*/services/` and the calls in `docs/`.
2. Compare with the tools already registered (`docs/TOOLS.md`, `docs/SCIENCE-DATA.md`). Extend a tool that already covers the service. Add a new tool only for a service that has no tool.
3. One service is one tool (`cbioportal`, `civic`). The zip's display name is the skill (`cancer-genomics`), not a second client.
4. If the new tool is a lookup someone would start from a general question, add a keyword in `suggestByKeywords` in `literature-search.js` so `literature_search` suggests it. Do not leave it reachable only from the new skill. PubMed is already a source of `literature_search`. `cbioportal`, `civic`, `grant_search`, and `clinicaltrials` are already suggestions.
5. Register the tool the same way as `cbioportal.js`: `package.json` `exports` and `files`, `presets/academic-harness/agent.cordis.yml`, and `cordis.patch.yml`.
6. Add a node fixture that mocks `fetchJson`. Do not run Python.
7. Update the README, `docs/README.md`, `docs/TOOLS.md`, and the guide that owns the tool (`docs/SEARCH.md`, `docs/SCIENCE-DATA.md`, or `docs/RESEARCH.md`).
8. A new skill directory changes the catalogue count. Today it is **807**. Bump that number in `README.md`, `docs/README.md`, `docs/SKILLS.md`, `docs/ARCHITECTURE.md`, `docs/AGENTS.md`, `docs/DEVELOPMENT.md`, `docs/legal/skill-licence-brief.md`, `docs/diagrams/capability-map.mmd`, `docs/diagrams/skills-map.mmd`, `docs/assets/diagrams/capability-map.svg`, `docs/assets/diagrams/skills-map.svg`, `scripts/test-phase7.mjs`, and `scripts/test-academic-harness.mjs`. Leave the historical "794" sentence in `docs/CHANGELOG.md`.
9. If the prompt or a core skill says ``load `skill-name` ``, run `node scripts/build-skills-core.mjs` so `skills-core.json` matches.
10. Mark the folder done in the table below before asking to start the next one.

## Done

| Folder | What landed |
|---|---|
| Biomedical literature | `pubmed_search` already searched Europe PMC and NCBI. Added `action: "lookup"` (up to 25 PMIDs, PMCIDs, or DOIs, with abstracts) and `action: "citations"` (Europe PMC's MEDLINE citing list). A zero-hit NCBI search returns `query_translation`. Topic preprints stay `preprints: true`. bioRxiv date or DOI browse stays `domain_search`. |
| Cancer genomics | Tools `cbioportal` (studies, study, mutations, frequency, discrete copy number, clinical field names) and `civic` (gene, variants, evidence, assertions, profiles, diseases, therapies). Skill `cancer-genomics` is the call order. `literature_search` suggests both from the query. ClinicalTrials.gov and PubMed were already tools. |
| Claude Science | Skill `claude-science` routes analysis, literature, citation checks, long PDFs, and funding searches onto tools already here (`analysis_run`, `literature_search`, `citation`, `integrity_check`, `paper_fold`, `pdf_to_markdown`, `grant_search`, `repro_package`). The cell runner and example datasets were not vendored. `grant_search` on Grants.gov now accepts an opportunity number, an Assistance Listing number, agency codes, and status, and returns facet counts plus the HHS non-endorsement notice. |
| Drug research | Tools `drugsfda` (search, one application, counts, classes, ingredient-set equivalents, dataset totals) and `opentargets` (search, disease targets, known drugs, one drug's mechanisms, one gene's diseases, an evidence sample). `openfda` `drug/label` now keeps the warning sections a label has, the application numbers, and optional section text. Skill `drug-research` is the call order, including the indication sequence. `literature_search` suggests `opentargets` and `drugsfda`. ClinicalTrials.gov was already a tool. |
| Gene and protein lookup | `science_source` `resolve` now maps a UniProt accession to an Ensembl gene id and an NCBI GeneID. Europe PMC batch abstracts stayed on `pubmed_search` `lookup`. New tools: `ensembl` (lookup, cross-references, orthologs, sequence, region overlap, one variant consequence), `proteinatlas`, `interpro`, `quickgo`, `ols`, and `antibodyregistry`. MyGene and a bulk BioMart table were not added. Skill `gene-protein-lookup` is the call order. `literature_search` suggests the new tools from the wording. |
| Gene regulation | Tools `jaspar` (motif search and one versioned matrix), `rfam` (one RNA family record; alignment and covariance model not downloaded), `ucsc` (sequence, chromosome sizes, filtered track names, a track slice), and `unibind` (datasets and hub sites in a window). UCSC coordinates are 0-based and half-open. No hg19 UniBind hub. Skill `gene-regulation` is the call order. `literature_search` suggests the four tools from the wording. |
| Human genetics | Tools `gnomad` (variant, rsID search, gene list, constraint), `gwascatalog`, `clingen`, `finngen` (r12), and `bbj`. A gnomAD count is not a clinical classification. Skill `human-genetics` is the call order. `literature_search` suggests `gnomad` for a population allele frequency. |
| Omics datasets | Tools `geo` (series search and one series; files are links), `arrayexpress` (search, experiment, file links, capped sample sheet), `pride` (search, project, partial protein index, PAD proteins), `metabolights` (capped accession list, study, file names), and `mgnify` (one page of studies, one study, one page of analyses). A hit is a dataset record, not a paper. Expression matrices, spectra, and reads are not downloaded. Skill `omics-datasets` is the call order. `literature_search` suggests the named archive, and `geo` for a deposited omics dataset. |
| Pathways | Tools `reactome` (Analysis Service over-representation; p-values are Reactome's), `stringdb` (STRING 12.0 map, network, homology, best homologue), `intact` (interactor counts, one page of evidence, one interaction), and `complexportal` (participant search, complex record). A STRING score is not an IntAct interaction. KEGG is not included. The Reactome gene-set file is not downloaded, and an IntAct hub is not expanded. Skill `pathways` is the call order. |
| Protein design | Skill `protein-design` only. It names [ProteinMPNN](https://github.com/dauparas/ProteinMPNN), [LigandMPNN](https://github.com/dauparas/LigandMPNN), and SolubleMPNN (soluble-trained weights in those projects) and the structure file and chain they take. No tool, no weights, and no design run. A pathogen protein, a toxin, or a biosecurity bypass is out of scope. |
| Protein structure | `science_source` source `rcsb-pdb` now filters a search and reads polymer entities and nonpolymer ligands. Source `alphafold` reads every model, checks coverage for up to 25 accessions, and `fetch` by id saves the predicted coordinate file. An AlphaFold model stays a prediction. New tool `emdb` reads a map search, an entry, one section, and validation averages. The map file is not downloaded. Skill `protein-structure` is the call order. Local geometry stays `structure_toolkit`. |
| Single cell | Tools `cellguide` (search, one cell type, computational or canonical markers, human tissues, source collections) and `gtex` (releases, tissues, versioned GENCODE ids, median TPM, top genes, one page of precomputed eQTLs). A CellGuide score is CellGuide's. A gpt description is machine-generated. GTEx TPM is bulk RNA-seq, not a single-cell measurement. scvi-tools is named and not run. `analysis_run` records a local command. Skill `single-cell` is the call order. |
| Small molecules | `science_source` source `pubchem` now searches by SMILES, InChIKey, or CID, runs a 2D similarity percentage, and reads bioassay rows and the GHS section. New tools: `chebi`, `bindingdb`, `rhea`, and `zinc`. A ZINC listing is not a docking run, and the 3D file is not downloaded. A BindingDB value is a stored measurement in nM. Local chemistry stays `chem_toolkit`. Skill `small-molecules` is the call order. |

## Still to do

None. This was the last folder.

## After the last folder

Say which services became tools, which were only skills, and which were already covered. Do not start a new zip in the same turn.
