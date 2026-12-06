# Discipline databases

## arXiv

- Fielded queries: `ti:`, `au:`, `abs:`, `cat:`, `all:`, combined with AND/OR/ANDNOT.
- One request every 3 seconds; `arxiv_search` serializes calls.
- arXiv HTML (`https://arxiv.org/html/{id}`) is the free section-level tier in `paper_context`.
- arXiv API availability can vary by network; `paper_get` also resolves arXiv IDs through OpenAlex's DataCite DOI (`10.48550/arXiv.*`).
- ar5iv was removed after it repeatedly timed out; do not use it as a fallback.

## PubMed / Europe PMC

- Europe PMC is the default `pubmed_search` source: JSON, no key, MeSH support, OA links.
- A topic search takes two to five content terms. A pasted question or a long AND-list matches nothing. A known paper is its DOI, or first author plus year plus journal.
- `source: "ncbi"` uses E-utilities; `NCBI_API_KEY` raises 3 → 10 RPS, `NCBI_EMAIL` identifies the caller. A zero-hit result includes `query_translation`. Drop a term, or OR two synonyms, and search again.
- `preprints: true` restricts Europe PMC to `SRC:PPR` (bioRxiv, medRxiv, and other preprint servers). That is the topic search for preprints.
- `action: "lookup"` takes up to 25 PMIDs, PMCIDs, or DOIs and returns Europe PMC core records, including abstracts, in one request. Searching the DOI is how a paper that is not in PubMed Central gets a PMID.
- `action: "citations"` lists the papers Europe PMC records as citing one PMID, PMCID, or DOI. A DOI is resolved to a PMID first. That list is metadata; pass the PMIDs to `lookup` for abstracts. A cross-field citation trail stays on `openalex_citations`.
- `paper_context` uses PMC BioC JSON and PubTator3 for structured biomedical sections. `paper_download` fetches an open-access PDF. Prefer PubMed Central or Europe PMC over a preprint server, an author repository, or the publisher. A closed paper is reported as paywalled. Do not use a shadow library.
- Registered trials are `clinicaltrials`, not a literature search.

## bioRxiv / medRxiv

- `domain_search` `source=biorxiv` supports browse (date range and category), one preprint by DOI, and published-version lookup. The bioRxiv API does not search by topic.
- Keyword discovery goes through `pubmed_search` with `preprints: true`, or through `literature_search` when the query asks for preprints on a life-science topic.

## cBioPortal and CIViC

- `cbioportal` is the cohort tool: studies, one gene's mutations, sample frequency, discrete copy number, and clinical field names. A null frequency is not 0%.
- `civic` is the curated-evidence tool: gene, variants, evidence, and assertions. Prefer `status: "ACCEPTED"`.
- Load `cancer-genomics` for the order of those calls. Papers stay on `pubmed_search`. Trials stay on `clinicaltrials`.

## Drugs@FDA and Open Targets

- `drugsfda` is the application tool: search, one NDA/ANDA/BLA, counts, classes, and ingredient-set equivalents. Only submission status `AP` is an approval.
- `openfda` endpoint `drug/label` is the label. `sections` adds the text of a named section. A missing boxed warning on one label is not proof the drug has none.
- `opentargets` is the association tool: search, targets, drugs, one drug's mechanisms, and an evidence sample. A score or a clinical stage is not an FDA approval.
- Load `drug-research` for the order of those calls. Papers stay on `pubmed_search`. Trials stay on `clinicaltrials`.

## Genes and proteins

- A UniProt entry is `science_source`. `resolve` to `ensembl` or `entrez` reads the cross-references on that entry.
- `ensembl` is the gene tool: lookup, cross-references, orthologs, sequence, a region, and one variant consequence. A consequence is not a clinical classification.
- `proteinatlas` is tissue expression. `interpro` is domains. `quickgo` is GO annotations for a UniProt accession. `ols` is an ontology term. `antibodyregistry` is an RRID.
- Load `gene-protein-lookup` for the order of those calls. Papers stay on `pubmed_search`.

## Gene regulation

- `jaspar` is a motif matrix. A versioned id such as `MA0139.1` is required to read one profile. The matrix is not a genomic site.
- `rfam` is one RNA family record. The alignment and covariance model are not downloaded.
- `ucsc` is sequence and tracks. Coordinates use a `chr` prefix and a 0-based half-open interval.
- `unibind` is called ChIP-seq binding sites. There is no hg19 hub. A site is not a clinical classification.
- Load `gene-regulation` for the order of those calls.

## INSPIRE-HEP

- `domain_search` supports record, citations, references, texkey, and BibTeX.
- High-energy physics coverage; no key.

## ADS

- `ADS_API_TOKEN` required; auto-selected for astronomy only when the token exists.
- `domain_search` supports record, citations, references, export, and metrics.
