/**
 * gnomAD, GWAS Catalog, ClinGen, FinnGen, and BioBank Japan. No network.
 */
import assert from 'node:assert/strict'
import { runGnomad } from '../gnomad.js'
import { runGwasCatalog } from '../gwascatalog.js'
import { runClingen } from '../clingen.js'
import { runFinngen } from '../finngen.js'
import { runBbj } from '../bbj.js'

function ok(data) {
  return { ok: true, status: 200, data }
}

{
  let body
  const data = await runGnomad({ action: 'search', query: 'rs7903146' }, { signal: null }, {
    fetchJson: async (_url, init) => {
      body = JSON.parse(init.body)
      return ok({ data: { variant_search: [{ variant_id: '10-112998590-C-T' }] } })
    },
  })
  assert.equal(body.variables.dataset, 'gnomad_r4')
  assert.deepEqual(data.variant_ids, ['10-112998590-C-T'])
  assert.match(data.not_clinical, /not a clinical classification/)
}

{
  let called = false
  const data = await runGnomad({ action: 'variant', variant_id: 'rs7903146' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /variant_id/)
  assert.equal(called, false)
}

{
  const data = await runGnomad({ action: 'variant', variant_id: '10-112998590-C-T' }, { signal: null }, {
    fetchJson: async () => ok({ data: { variant: { variant_id: '10-112998590-C-T', chrom: '10', pos: 112998590, ref: 'C', alt: 'T', rsids: ['rs7903146'], exome: { ac: 2, an: 100, af: 0.02 }, genome: null } } }),
  })
  assert.equal(data.record.exome.af, 0.02)
  assert.equal(data.found, true)
}

{
  const data = await runGnomad({ action: 'constraint', symbol: 'TP53' }, { signal: null }, {
    fetchJson: async () => ok({ data: { gene: { symbol: 'TP53', gene_id: 'ENSG00000141510', gnomad_constraint: { pli: 0.99, oe_lof: 0.1 } } } }),
  })
  assert.equal(data.constraint.pli, 0.99)
  assert.match(data.note, /not a clinical classification/)
}

{
  const data = await runGwasCatalog({ action: 'associations', rs_id: 'rs7903146' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /rs_id=rs7903146/)
      return ok({ _embedded: { associations: [{ association_id: 1, p_value: 1e-22, beta: '0.01', accession_id: 'GCST1', efo_traits: [{ efo_id: 'EFO_0004541', efo_trait: 'HbA1c' }], mapped_genes: ['TCF7L2'], pubmed_id: '1' }] } })
    },
  })
  assert.equal(data.associations[0].mapped_genes[0], 'TCF7L2')
  assert.match(data.note, /not a clinical classification/)
}

{
  const data = await runClingen({ action: 'validity', gene: 'TP53' }, { signal: null }, {
    fetchJson: async () => ok({ rows: [{ symbol: 'TP53', disease_name: 'Li-Fraumeni', mondo: 'MONDO:1', classification: 'Definitive', ep: 'Hereditary Cancer' }, { symbol: 'BRCA1', disease_name: 'other' }] }),
  })
  assert.equal(data.count, 1)
  assert.equal(data.records[0].classification, 'Definitive')
  assert.match(data.note, /not a gnomAD frequency/)
}

{
  const data = await runFinngen({ action: 'phenotypes', query: 'diabetes' }, { signal: null }, {
    fetchJson: async () => ok([{ display: 'Type 2 diabetes (T2D)', pheno: 'T2D' }]),
  })
  assert.equal(data.phenotypes[0].pheno, 'T2D')
  assert.equal(data.release, 'r12')
}

{
  const data = await runBbj({ action: 'variant', variant: 'chr10-1-C-T' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(url, /\/variant\/10-1-C-T$/)
      return ok([{ phenocode: 'T2D', pval: 0.01, beta: 0.2 }])
    },
  })
  assert.equal(data.associations[0].p_value, 0.01)
  assert.match(data.note, /not a gnomAD frequency/)
}

console.log('human genetics ok')
