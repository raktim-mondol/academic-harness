# Databases

Academic Harness already logs retrievals for four scientific databases and for the literature indexes below. The [science-skills](https://github.com/google-deepmind/science-skills) collection (Google DeepMind, v1.4.0, commit `370f8f33`, Apache-2.0 for the code and CC BY 4.0 for the other material) also ships clients for a wider set. Those clients are not bundled. A second client would skip `.dsh/science/retrievals.jsonl` and would duplicate a tool this plugin already calls.

Use the native tool. For a database in the unconnected list, say it is not connected and stop. Do not invent the record, and do not quote a value from memory.

| Need | Use |
|---|---|
| UniProt, RCSB PDB, AlphaFold DB, PubChem | `science_source` |
| Cryo-EM map or EMDB entry | `emdb` |
| Local chemistry, sequence, or structure arithmetic | `chem_toolkit`, `seq_toolkit`, `structure_toolkit` |
| Find papers | `literature_search`, then `paper_get` |
| Open-access PDF | `paper_download` |
| PubMed, Europe PMC, arXiv, bioRxiv, OpenAlex, Crossref, Semantic Scholar | the search tools in `academic-search` |
| ClinicalTrials.gov | `clinicaltrials` |
| openFDA | `openfda` |
| Tumor cohort mutations, copy number, and clinical field names | `cbioportal` |
| Curated cancer-variant evidence and assertions | `civic` |

Not connected, so not a source you may cite from memory: AlphaGenome, ChEMBL, ClinVar, dbSNP, EMBL-EBI OLS, ENCODE cCREs, Ensembl, Foldseek, gnomAD, GTEx, Human Protein Atlas, InterPro, JASPAR, NCBI sequence fetch, Open Targets, Predicting the Past, a remote protein MSA or similarity search, PyMOL rendering, QuickGO, Reactome, STRING, UCSC conservation, UniBind.

`structure_toolkit` reads a structure file already in the workspace. It does not render a PyMOL session. AlphaFold records and fetched coordinate files from `science_source` are predictions. An EMDB map file is not downloaded. Load `protein-structure` for the order of those calls.
