---
name: human-genetics
description: Germline allele frequency, GWAS associations, and ClinGen curations. Use gnomad for a population count, gwascatalog for a published association, clingen for a curated classification, and finngen or bbj for a biobank association. A gnomAD count is not a clinical classification.
license: MIT
metadata:
  version: "1.0"
  skill-author: Academic Harness
---

# Human genetics

Use the native tools. `literature_search` suggests `gnomad` when the wording asks for a population allele frequency. This page is the order of calls. These are germline and population records. A tumor-cohort count stays on `cbioportal`.

| Question | Tool | Call |
|---|---|---|
| How common is this variant in gnomAD | `gnomad` | `variant`, or `search` for an rsID |
| Which variants in this gene are the most frequent | `gnomad` | `gene` |
| Is the gene constrained for loss of function | `gnomad` | `constraint` |
| Which published associations name this variant, gene, or trait | `gwascatalog` | `associations` |
| One GWAS study accession | `gwascatalog` | `study` |
| ClinGen gene-disease validity | `clingen` | `validity` |
| Haploinsufficiency or triplosensitivity | `clingen` | `dosage` |
| A curated variant classification | `clingen` | `variants` |
| FinnGen associations | `finngen` | `variant` or `gene` |
| BioBank Japan associations | `bbj` | `variant` |
| Papers | `pubmed_search` | `lookup` |

## What a number is

- A gnomAD `af` is allele count divided by allele number in the named dataset. Default dataset is `gnomad_r4`. It is not a clinical classification, not an ancestry-specific frequency unless the dataset name says so, and not zero when the variant is absent. `constraint` pLI is not a diagnosis.
- A GWAS Catalog row is a reported statistic. It does not prove the variant causes the trait. Summary-statistics files are not downloaded.
- ClinGen validity, dosage, actionability, and variant classifications are curated statements. Do not replace one with a gnomAD count, or a gnomAD count with one of these.
- FinnGen is release 12. BioBank Japan is a separate biobank. Do not report one cohort's beta as the other's.

Cite the source, the dataset or release, the variant id, and the retrieval date.

## What this skill does not do

It does not lift coordinates between genome builds, call a variant from a sequencing file, or read a tumor cohort. Somatic mutation frequency stays on `cbioportal`.
