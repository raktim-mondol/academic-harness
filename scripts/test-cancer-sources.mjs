/**
 * cBioPortal and CIViC tools. No network.
 */
import assert from 'node:assert/strict'
import { runCbioportal } from '../cbioportal.js'
import { runCivic } from '../civic.js'

function headers(map = {}) {
  return {
    get(name) {
      const hit = Object.entries(map).find(([key]) => key.toLowerCase() === String(name).toLowerCase())
      return hit ? hit[1] : null
    },
  }
}

function ok(data, extra = {}) {
  return { ok: true, status: 200, data, headers: headers(extra) }
}

{
  const data = await runCbioportal({ action: 'studies', keyword: 'paad', cancer_type_id: 'paad' }, { signal: null }, {
    fetchJson: async (url) => {
      if (url.includes('projection=META')) return ok(null, { 'total-count': '2' })
      return ok([
        { studyId: 'paad_tcga', name: 'PAAD', description: 'pancreas', cancerTypeId: 'paad', cancerType: { name: 'Pancreatic' }, sequencedSampleCount: 10, citation: 'Author 2018', pmid: '1' },
        { studyId: 'brca_tcga', name: 'BRCA', description: 'breast', cancerTypeId: 'brca', cancerType: { name: 'Breast' }, sequencedSampleCount: 20 },
      ])
    },
  })
  assert.equal(data.count, 1)
  assert.equal(data.studies[0].study_id, 'paad_tcga')
  assert.equal(data.studies[0].cancer_type, 'Pancreatic')
  assert.equal(data.studies[0].pmid, '1')
  assert.equal(data.license, 'ODbL-1.0, plus any terms on the study record')
}

{
  const calls = []
  const data = await runCbioportal({ action: 'mutations', gene: 'pik3ca', study_id: 'brca', max_records: 1 }, { signal: null }, {
    fetchJson: async (url, init) => {
      calls.push(`${init?.method || 'GET'} ${url}`)
      if (url.includes('/genes/')) return ok({ hugoGeneSymbol: 'PIK3CA', entrezGeneId: 5290 })
      if (url.includes('/studies/') && url.includes('/molecular-profiles')) return ok([{ molecularProfileId: 'brca_mutations', molecularAlterationType: 'MUTATION_EXTENDED' }])
      if (url.includes('sample-lists')) return ok([{ sampleListId: 'brca_all' }])
      if (url.includes('projection=META')) return ok(null, { 'total-count': '2' })
      return ok([
        { sampleId: 's2', proteinChange: 'H1047R', mutationType: 'Missense_Mutation', startPosition: 20 },
        { sampleId: 's1', proteinChange: 'E545K', mutationType: 'Missense_Mutation', startPosition: 10 },
      ])
    },
  })
  assert.equal(data.gene.symbol, 'PIK3CA')
  assert.equal(data.total_mutations, 2)
  assert.equal(data.mutated_sample_count, 2)
  assert.equal(data.top_protein_changes.H1047R, 1)
  assert.equal(data.truncated, true)
  assert.equal(data.mutations.length, 1)
  assert.equal(data.mutations[0].protein_change, 'E545K')
  assert.ok(calls.some((url) => url.includes('/genes/PIK3CA')))
}

{
  const data = await runCbioportal({ action: 'frequency', gene: 'KRAS', study_ids: ['paad_tcga', 'missing'] }, { signal: null }, {
    fetchJson: async (url) => {
      if (url.includes('/genes/')) return ok({ hugoGeneSymbol: 'KRAS', entrezGeneId: 3845 })
      if (url.includes('/studies/fetch')) return ok([{ studyId: 'paad_tcga', name: 'PAAD', sequencedSampleCount: 10 }])
      if (url.includes('/molecular-profiles/fetch')) return ok([{ studyId: 'paad_tcga', molecularProfileId: 'paad_mutations', molecularAlterationType: 'MUTATION_EXTENDED' }])
      if (url.includes('sample-lists')) return ok([{ sampleListId: 'paad_tcga_all' }])
      return ok([])
    },
  })
  assert.deepEqual(data.unknown_studies, ['missing'])
  assert.equal(data.frequencies[0].frequency, null)
  assert.match(data.frequencies[0].frequency_note, /do not report 0%/)
  assert.equal(data.frequencies[0].sequenced_samples, 10)
}

{
  let called = false
  const data = await runCbioportal({ action: 'cna', gene: 'ERBB2', study_id: 'brca', event_type: 'NOPE' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok([]) },
  })
  assert.match(data.error, /event_type/)
  assert.equal(called, false)
}

{
  const data = await runCbioportal({ action: 'clinical_attributes', study_id: 'brca' }, { signal: null }, {
    fetchJson: async (url) => {
      if (url.includes('projection=META')) return ok(null, { 'total-count': '2' })
      return ok([
        { clinicalAttributeId: 'OS_MONTHS', displayName: 'OS months', datatype: 'NUMBER', patientAttribute: true },
        { clinicalAttributeId: 'OS_STATUS', displayName: 'OS status', datatype: 'STRING', patientAttribute: true },
      ])
    },
  })
  assert.equal(data.values_included, false)
  assert.equal(data.has_overall_survival, true)
  assert.deepEqual(data.survival_attributes, ['OS_MONTHS', 'OS_STATUS'])
}

{
  const data = await runCbioportal({ action: 'mutations', gene: 'NOGENE', study_id: 'brca' }, { signal: null }, {
    fetchJson: async () => ({ ok: false, status: 404, data: { message: 'gene not found' }, headers: headers() }),
  })
  assert.equal(data.code, 'not_found')
  assert.match(data.error, /gene not found/)
}

{
  let body
  const data = await runCivic({ action: 'gene', gene: 'BRAF' }, { signal: null }, {
    fetchJson: async (_url, init) => {
      body = JSON.parse(init.body)
      return ok({ data: { conn: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: 19, name: 'BRAF', link: '/genes/19', description: 'kinase' }] } } })
    },
  })
  assert.match(body.query, /entrezSymbols/)
  assert.deepEqual(body.variables.sym, ['BRAF'])
  assert.equal(data.records[0].id, 19)
  assert.equal(data.records[0].link, 'https://civicdb.org/genes/19')
  assert.equal(data.license, 'CC0-1.0')
}

{
  let called = false
  const data = await runCivic({ action: 'evidence' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /at least one filter/)
  assert.equal(called, false)
}

{
  let body
  const data = await runCivic({ action: 'evidence', evidence_id: 4471 }, { signal: null }, {
    fetchJson: async (_url, init) => {
      body = JSON.parse(init.body)
      return ok({ data: { node: { id: 4471, name: 'EID4471', link: '/evidence/4471', evidenceDirection: 'SUPPORTS', significance: 'SENSITIVITYRESPONSE', status: 'ACCEPTED' } } })
    },
  })
  assert.match(body.query, /evidenceItem/)
  assert.equal(body.variables.id, 4471)
  assert.equal(data.found, true)
  assert.equal(data.record.link, 'https://civicdb.org/evidence/4471')
  assert.match(data.not_advice, /not medical advice/)
}

{
  const data = await runCivic({ action: 'assertion', assertion_id: 13 }, { signal: null }, {
    fetchJson: async () => ok({ errors: [{ message: 'bad enum' }] }),
  })
  assert.match(data.error, /GraphQL error/)
  assert.match(data.error, /bad enum/)
}

console.log('cancer sources OK')
