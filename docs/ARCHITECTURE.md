# Architecture

Academic Harness is one plugin with two planes: a **bundle** that is mounted for every DSH preset, and an **Academic Harness preset** that mounts once per running `dsh` process and carries the research-specific identity, tools, and connectors.

![Architecture overview](assets/diagrams/architecture.svg)

## The three layers

| Layer | Mounted | What it owns |
|---|---|---|
| **DSH host** | Always | Web UI / TUI, agent session, model route, tool registry, sandbox and approval stack, persistence |
| **Academic Harness bundle** | Every preset | General-purpose tools (`notebook`, `fold_text`, `scientific_result`, `image_generate`, `sci_inspect`, `latex_compile`, `pdf_to_markdown`, `mermaid_render`, `ssh_run`, `modal_run`, `runpod_run`, `vastai_run`, `research_template`) and the **Settings → Academic Harness API keys** page |
| **Academic Harness preset** | Once per `dsh` process; every session that joins it shares the mount | Persona and research prompt, academic search and evidence tools, PaperMemory, zvec-grep, `paper_fold`, citation and manuscript tools, review and hypothesis ledgers, clinical/regulatory and policy tools, subagent routing, and local RSI |

The split matters when something is missing. A general-purpose tool is present in every session. Everything academic is only present on a session whose preset selector reads **Academic Harness**; on Standard/PTC the same call fails with `tools[name] is not a function`. See [Install → Confirm the preset](INSTALL.md#4-confirm-the-preset).

The preset is a **standing composition**: it mounts once as a shared composition for the life of the running `dsh` process. A new chat session on the same process is not a remount. That is why MCP connectors, subagent model ids, and the zvec embedding model need a full `dsh` restart, while per-call REST tools pick up a Settings change immediately. The full restart matrix is in [Configuration](CONFIGURATION.md#when-a-change-takes-effect).

## Capability map

![Capability map](assets/diagrams/capability-map.svg)

The map covers the implemented phase 1–5 capabilities of the [human-directed research cycle](HUMAN-DIRECTED-RESEARCH-CYCLE-PLAN.md): scoped experiment comparisons, repeated-seed summaries, read-only branch views, the guided `research-cycle` template, and prior-art and figure-to-result handoffs. Under reviews it shows the clinical lookups: `clinicaltrials`, `openfda`, `drugsfda`, `opentargets`, `cbioportal`, and `civic`. Life science is one branch, not a separate branch per database: genes and proteins (`ensembl`, `proteinatlas`, `interpro`, `quickgo`, `ols`, `antibodyregistry`), regulation (`jaspar`, `rfam`, `ucsc`, `unibind`), genetics (`gnomad`, `gwascatalog`, `clingen`, `finngen`, `bbj`), deposited omics (`geo`, `arrayexpress`, `pride`, `metabolights`, `mgnify`), pathways (`reactome`, `stringdb`, `intact`, `complexportal`), structure (`science_source`, `emdb`), sequence design (ProteinMPNN, LigandMPNN, and SolubleMPNN), single cell (`cellguide`, `gtex`), and small molecules (`chebi`, `bindingdb`, `rhea`, `zinc`, with PubChem still on `science_source`). A gnomAD count is not a clinical classification. An omics hit is a dataset record, not a paper. A STRING score is not an IntAct interaction. KEGG is not included. An AlphaFold model is a prediction. Local geometry stays `structure_toolkit`. Protein-design weights are not vendored and the models are not run. GTEx expression is bulk RNA-seq, not a single-cell measurement. scvi-tools is named by the `single-cell` skill and is not run here. A ZINC listing is not a docking run. Local chemistry stays `chem_toolkit`. `external-recipes` names MyGene, a bulk BioMart table, a KEGG dump, an EMDB map file, a docking program, and an scvi-tools training run, and keeps them outside the package. The [tool index](TOOLS.md) lists every registered tool, its scope, and the page that documents it.

## A request through the system

![Request lifecycle](assets/diagrams/request-lifecycle.svg)

1. The user asks a question in the DSH web UI.
2. The agent runs on the Academic Harness preset, so the persona, research prompt, and preset-scoped tools are available.
3. Discovery tools call their providers: native REST tools (`journal_search`, `openalex_search`, `openalex_citations`, `s2_search`, `pubmed_search`, `arxiv_search`, `crossref_lookup`, `domain_search`, `database_catalog`, `consensus_search`, `parallel_search`) or MCP connectors (`mcp__firecrawl__*`, `mcp__scite__*`). `literature_search` also routes bioRxiv/medRxiv, INSPIRE, DOAJ, publisher Crossref deposits, ADS, Scopus, and Web of Science through their source adapters.
4. Records are normalized to a common shape; `paper_resolve` collapses DOI / PMID / PMCID / arXiv / OpenAlex / Semantic Scholar identifiers onto one paper, `paper_get` merges metadata and canonical BibTeX, and `integrity_check` reports retraction or correction status. `paper_context` retrieves focus-ranked sections/snippets when the question needs a specific method, number, or claim.
5. `paper_download` resolves an open-access PDF; a successful download is ingested into PaperMemory as content-addressed markdown.
6. Quotes and claims are checked against stored text (`quote_check`, `trace`) before the agent treats them as evidence.
7. `notebook` records the running work; `scientific_result` records a terminal finding.

Discovery, orientation, and evidence are deliberately separate:

| Layer | Tool | What it answers | What it does **not** prove |
|---|---|---|---|
| Discovery | `literature_search`, `journal_search`, `domain_search`, `openalex_search`, `openalex_citations`, `s2_search`, `pubmed_search`, `arxiv_search`, `crossref_lookup`, `database_catalog`, Consensus, Parallel, Firecrawl, Scite | What exists, and where to look | That a paper supports a sentence |
| Orientation | `paper_fold`, `paper_context` | What the paper is about, section by section; focused remote passages | A quotation or a number; `paper_context` output must still be verified |
| Evidence | PaperMemory `get`, `quote_check`, `trace`, `cite` | What the stored paper actually says | That the paper is correct or current |
| Status | `integrity_check` | Retracted, expression of concern, corrected, clean, unknown, not found | Claim support |
| Formalization | `formal_papers` | Whether a DeepMind formal-papers work exists for this arXiv id, and what its `formalization.yaml` records | That the formal statement matches the paper, or that no other library has a proof |

## Runtime installs

The first Academic Harness start prepares optional runtimes in the background, so plugin installation and the web UI are not blocked. A tool that needs a runtime before preparation finishes waits for it.

| Runtime | Installed to | Trigger | Failure behavior | Overrides |
|---|---|---|---|---|
| **zvec-grep (`zg`)** | `~/.dsh/zvec-grep`; daemon state `~/.zvec-grep/daemon/`; model cache `~/.zvec-grep/models`; index `<cwd>/.zvec-grep/` | First Academic Harness preset mount | **Fail-soft.** The rest of the preset loads; semantic search is absent and a warning is logged. | `ZVEC_GREP_CLI`, `ZVEC_GREP_EMBEDDING` |
| **PaperMemory** | venv `~/.dsh/papermemory`; SQLite store `~/.local/share/papermemory/papermemory.db` | First Academic Harness preset mount; a sufficiently recent `PATH` CLI is a fallback if the managed install fails | **Fail-loud.** A broken memory server and any drift from the expected 14-tool MCP surface are surfaced. | `PAPERMEMORY_CLI`, `PAPERMEMORY_DB`, `PAPERMEMORY_DATA_DIR`, `PAPERMEMORY_SKIP_INSTALL` |
| **TextFold** | `$DSH_HOME/textfold/venv`; documents in `$DSH_HOME/textfold/data` | First Academic Harness preset start | The first `paper_fold` call waits for install and reports a failure if it cannot complete. | `TEXTFOLD_SKIP_INSTALL`, `TEXTFOLD_PYTHON`, `TEXTFOLD_CLI`, `TEXTFOLD_DATA` |
| **Writing engine venv** | `vendor/academic-harness/.venv` | First plugin mount, in the background | An early `ah_*` call or interceptor waits for preparation and reports failure. | `ACADEMIC_HARNESS_CLI`, `AH_CMD`, `ACADEMIC_HARNESS_SKIP_INSTALL` |
| **Python helpers** (for `sci_inspect`, `power_analysis`, the `rob-figure` export, and budget XLSX) | `python-helpers/.venv` | You run `cd python-helpers && uv sync` once | The tool reports the missing helper environment; `rob-figure` names matplotlib, and `grant_budget` can still export CSV/JSON without openpyxl. | `ACADEMIC_HARNESS_HELPERS_DIR`, `ACADEMIC_HARNESS_PYTHON` |

PaperMemory and zvec-grep are separate on purpose: zg is **fail-soft** and PaperMemory is **fail-loud**. Never read a missing zg tool as missing memory. Paper markdown in the workspace is indexed by zg for *discovery*; evidence for claims, numbers, and quotations always comes from PaperMemory.

## Local state

| Path | Owner | Contents |
|---|---|---|
| `<cwd>/.dsh/notebook/<sessionId>.jsonl` | `notebook` | Running lab-notebook entries, shared across a delegation tree |
| `<cwd>/.dsh/review/<slug>/` | `review` | Write-once `protocol.json`, `extraction_template.json`, and `grade.json`; append-only screening, evidence, extraction, appraisal, and GRADE logs; frozen `instruments.json`; exports |
| `<cwd>/.dsh/meta/<slug>/` | `meta_analysis` | Write-once `protocol.json`; append-only studies and analyses; forest/funnel/SROC plots; exports |
| `<cwd>/.dsh/analysis/<slug>/` | `analysis_run` | Append-only plan versions and run manifests; per-run logs, artifacts, environment captures, `repro_check.json`, and `compliance.json`; expectation, verification, and compliance ledgers |
| `<cwd>/.dsh/experiments/<slug>/` | `experiment_log` | Write-once experiment definition; append-only runs and links; verdicts; exports |
| `<cwd>/.dsh/ablation/<slug>/` | `ablation` | Write-once method spec and frozen plan; records linked to experiment/analysis runs, verdicts, pruning events; exports |
| `<cwd>/.dsh/prior-art/<slug>/` | `prior_art` | Saved triage report snapshots, written only with `write: true`; candidate text is not stored |
| `<cwd>/.dsh/data/<slug>/` + `data/<slug>/` | `dataset_get` | Download manifest with licenses and checksums; downloaded files under the workspace `data/` tree |
| `<cwd>/.dsh/repro/<slug>/` + `package/<slug>/` | `repro_package` | Frozen inventory; built package with manifest, environment, Dockerfile, citation metadata, and checksums |
| `<cwd>/.dsh/watch/<slug>/` | `literature_watch` | Append-only saved-search ledger and seen-record state; digests |
| `<cwd>/.dsh/network/<slug>/` | `citation_network` | Frozen OpenAlex sample with source, retrieval time, and hash; analyses and exports |
| `<cwd>/.dsh/science/` | `science_source`, `chem_toolkit`, `seq_toolkit`, `structure_toolkit` | Fetched records with provenance and `runs.jsonl` (tool, action, input hashes, versions) |
| `<cwd>/.dsh/provenance/<audit>/` | `provenance_audit` | The **only** thing the audit writes: `index.json` (a rebuilt cache of the joined graph) and `exports/` views. Source ledgers are read, never written; `arms` rebuilds the index and returns a readiness reading without a second cache |
| `<cwd>/.dsh/preregister/<slug>/` | `preregister` | Editable draft, write-once hashed versions, and draft/freeze events; exports |
| `<cwd>/.dsh/causal/<slug>/` | `causal_dag` | Append-only DAG versions, stored analyses, E-value calculations, and graph exports |
| `<cwd>/.dsh/design/<slug>/` | `design` | Append-only seeded randomization and DOE schedules; exports |
| `<cwd>/.dsh/ethics/<slug>/` | `ethics_protocol` | Append-only protocol events, consent drafts, and exports |
| `<cwd>/.dsh/deidentify/<slug>/` | `deidentify` | Masked scan reports, redaction records with residual reports, and exports; the workspace-local `.dsh/deidentify/.term-key` keys custom-term hashes |
| `<cwd>/.dsh/dmp/<slug>/` | `dmp` | Append-only plan inputs and sections; exports |
| `<cwd>/.dsh/budget/<slug>/` | `grant_budget` | Append-only budget inputs and stored computations; exports |
| `<cwd>/.dsh/deep-review/<key>/` | `deep_review` | `review.json`, `review.md`, parsed `paper.md`, `pdf-meta.json`, `citations.json`, `estimate.json`, `extra_checks.json` (the `validity` checks), `score.json` (the advisory dimension score), `meta.json`, `rounds/<run_id>.json` and `rounds/<run_id>.md` for every kept round, append-only `runs.jsonl` |
| `<cwd>/.dsh/coscientist/<slug>/` | `coscientist` | Write-once protocol, append-only `events.jsonl` / `matches.jsonl`; limitation, selection, and grounded-novelty records also live in `events.jsonl` (no second ledger), and `.dsh/experiments` is read-only input to `trace` |
| `<cwd>/.dsh/rebuttal/<slug>/` | `rebuttal` | Write-once `rebuttal.json` round definition; append-only imported points, capped task stubs, digest-pinned run links, author answers, recorded declines, and per-import provenance envelopes; `exports/` reports |
| `<cwd>/.dsh/paper-mcps.json` | `paper_mcp` | Registered Paper2MCP stdio servers (interpreter, script, env **names**, never secrets). An entry mounts only after the user approves it; approvals live in `$DSH_HOME/paper-mcp/approvals.json`, not in the workspace |
| `$DSH_HOME/formal-papers/records/` | `formal_papers` | Cached formalization pattern (identifiers, axioms, `sorry` counts, notes) for 30 days. Lean sources are not stored. `FORMAL_PAPERS_CACHE` moves the directory |
| `<cwd>/.zvec-grep/` | zvec-grep | Workspace index |
| `~/.local/share/papermemory/papermemory.db` | PaperMemory | Shared SQLite store (Academic Harness, standalone `papermemory`, Grok) |
| `~/.zvec-grep/` | zvec-grep | Daemon state and token (`daemon/`), model cache (`models/`) |
| `$DSH_HOME/zvec-grep/` | plugin | `zg` npm install |
| `$DSH_HOME/textfold/` | plugin | Pinned TextFold runtime and document store |
| `$DSH_HOME/ah-rsi/` | RSI | Local lesson store (`AH_RSI_STORE` overrides) |
| `vendor/academic-harness/.venv` | plugin | Writing-engine Python environment (gitignored) |

The SQLite store is PaperMemory's default. A standalone `papermemory` CLI, Grok, and Academic Harness share that same database.

## Component map

| Area | Main files |
|---|---|
| Bundle apply, settings, seeding | `index.js`, `settings-keys.js`, `seed.js`, `credential-env.js` |
| Preset prompt and persona | `prompt.js`, `prompt-section.js`, `presets/academic-harness/agent.cordis.yml`, `cordis.patch.yml` |
| MCP connectors | `mcp-connectors.js` |
| Search providers | `literature-search.js`, `openalex-search.js`, `openalex-cite.js`, `semantic-scholar-search.js`, `crossref-lookup.js`, `arxiv-search.js`, `pubmed-search.js`, `consensus-search.js`, `parallel-search.js`, `parallel-extract.js`, `brave-search.js`, `tavily-search.js`, `exa-search.js`, `perplexity-search.js`, `jina-reader.js`, `core-search.js`, `elicit-search.js`, `futurehouse-agent.js`, `search-normalize.js`, `search-http.js`, `academic-databases.js`, `journal-search.js`, `domain-search.js`, `acl-lookup.js`, `ads-search.js`, `biorxiv-search.js`, `inspire-search.js`, `scopus-search.js`, `wos-search.js`, `wikidata-lookup.js`, `publisher-members.js`, `publisher-search.js`, `publisher-tdm.js`, `bibtex-resolve.js`, `html-sections.js` |
| Papers and memory | `paper-resolve.js`, `paper-download.js`, `paper-fold.js`, `textfold-runtime.js`, `pdf-to-markdown.js`, `papermemory.js`, `paper-mcp.js`, `paper-get.js`, `paper-context.js`, `papermemory-cli.js`, `papermemory-library.js`, `reference-library.js`, `paper-recommend.js`, `paper-artifacts.js`, `pdf-references.js`, `formal-papers.js` |
| Citation and writing | `citation.js`, `citation-format.js`, `manuscript-citations.js`, `integrity-check.js`, `academic-harness.js`, `academic-harness-hooks.js`, `academic-harness-cli.js`, `vendor/academic-harness/`, `citation-audit.js`, `citation-network.js`, `citation-graph-algos.js`, `literature-watch.js`, `literature-watch-store.js` |
| Submission and communication | `submission-pack.js`, `submission-store.js`, `manuscript-diff.js`, `numbers-audit.js`, `rebuttal.js`, `rebuttal-store.js`, `presentation-build.js`, `authorship.js`, `authorship-store.js`, `python-helpers/stat_audit.py`, `python-helpers/presentation_helper.py` |
| Reviews and hypotheses | `review.js`, `review-store.js`, `grade-store.js`, `meta-analysis.js`, `meta-analysis-store.js`, `deep-review.js`, `vendor/open-deepreview/`, `agreement.js`, `appraisal.js`, `appraisal/`, `papermemory-mcp.js`, `coscientist.js`, `coscientist-rank.js`, `coscientist-store.js`, `coscientist-models.js`, `coscientist-verify.js`, `coscientist-embed.js`, `coscientist-trace.js`, `store-lock.js`, `ledger-kit.js`, `provenance.js`, `reporting-check.js`, `reporting-store.js`, `deep-research.js`, `deep-research-steps.js`, `deep-research-store.js`, `deep-research-effort.js`, `independence-cluster.js`, `untrusted-fence.js`, `author-lookup.js`, `openreview.js` |
| Reproducible analysis and data | `analysis-run.js`, `analysis-store.js`, `experiment-log.js`, `experiment-store.js`, `dataset-get.js`, `data-profile.js`, `repro-package.js`, `repro-package-store.js`, `python-helpers/data_profile.py` |
| Cross-ledger provenance | `provenance-audit.js`, `provenance-store.js` (read-only; joins the ledgers above and the AH claim sidecars) |
| Study conduct, ethics, and grants | `preregister.js`, `preregister-store.js`, `causal-dag.js`, `causal-dag-store.js`, `causal-graph.js`, `design.js`, `design-store.js`, `ethics-protocol.js`, `ethics-protocol-store.js`, `deidentify.js`, `deidentify-store.js`, `dmp.js`, `dmp-store.js`, `grant-budget.js`, `grant-budget-store.js`, `python-helpers/grant_budget.py` |
| Clinical, datasets, policy, audits | `clinicaltrials.js`, `openfda.js`, `drugsfda.js`, `opentargets.js`, `ensembl.js`, `proteinatlas.js`, `interpro.js`, `quickgo.js`, `ols.js`, `antibodyregistry.js`, `jaspar.js`, `rfam.js`, `ucsc.js`, `unibind.js`, `gnomad.js`, `gwascatalog.js`, `clingen.js`, `finngen.js`, `bbj.js`, `geo.js`, `arrayexpress.js`, `pride.js`, `metabolights.js`, `mgnify.js`, `reactome.js`, `stringdb.js`, `intact.js`, `complexportal.js`, `emdb.js`, `cellguide.js`, `gtex.js`, `chebi.js`, `bindingdb.js`, `rhea.js`, `zinc.js`, `cbioportal.js`, `civic.js`, `dataset-search.js`, `journal-policy.js`, `funder-policy.js`, `grant-search.js`, `patent-search.js`, `power-analysis.js`, `stat-audit.js`, `figure-audit.js`, `figure-handoff.js`, `prior-art.js`, `repo-audit.js` |
| Scientific data and toolkits | `science-source.js`, `science-sources/`, `science-toolkit-kit.js`, `chem-toolkit.js`, `seq-toolkit.js`, `structure-toolkit.js`, `python-helpers/` |
| Workspace and notebook | `notebook.js`, `notebook-export.js`, `notebook-zip.js`, `zvec-grep.js`, `zvec-index.js`, `zvec-index-engine.js`, `fold-core.js`, `fold-text.js`, `scientific-result.js`, `zvec-grep-cli.js`, `zg-excludes.js` |
| Shared helpers | `workflows.js` + `workflows.json` (research templates), `python-runtime.js`, `preset-ids.js`, `image-gen-config.js`, `rsi-bus.js` |
| Figures and file formats | `image-generate.js`, `image-gen-client.js`, `mermaid-render.js`, `sci-inspect.js`, `latex-compile.js`, `python-helpers/` |
| Remote compute | `modal-run.js`, `modal-runtime.js`, `modal-instances.js`, `runpod-run.js`, `runpod-client.js`, `runpod-instances.js`, `vastai-run.js`, `vastai-client.js`, `vastai-instances.js`, `ssh-client.js`, `workspace-path.js`, `pnpm-workspace.js` |
| Subagents | `subagent-models.js` + the preset's delegation rows |
| RSI | `rsi.js`, `rsi-hooks.js`, `rsi-store.js`, `rsi-core.js`, `rsi-benchmark.js`, `academic-harness-rsi-cli.js`, [RSI.md](RSI.md) |
| Web UI | `client/`, built to `lib/client.js` |
| Skills | `skills/` (807 skills); see [Skills](SKILLS.md) |

Every server-side file is plain ESM JS — no build step. Only the Settings page (`client/`) is a browser bundle; see [Development](DEVELOPMENT.md).

## Design notes

- [Academic Harness engine](ACADEMIC-HARNESS-ENGINE.md) — why the writing oracle is vendored and the open decision about its long-term home.
- [RSI](RSI.md) — the local self-improvement loop, its store, and its autonomy boundary.
