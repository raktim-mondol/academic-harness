/**
 * Drugs@FDA and Open Targets tools. No network.
 */
import assert from 'node:assert/strict'
import { runDrugsFda } from '../drugsfda.js'
import { runOpenTargets } from '../opentargets.js'

function ok(data) {
  return { ok: true, status: 200, data }
}

const application = {
  application_number: 'NDA020702',
  sponsor_name: 'ABBVIE',
  products: [{
    product_number: '001',
    brand_name: 'ZEMPLAR',
    dosage_form: 'CAPSULE',
    route: 'ORAL',
    marketing_status: 'Prescription',
    te_code: 'AB',
    active_ingredients: [{ name: 'PARICALCITOL', strength: '1MG' }],
  }],
  submissions: [
    { submission_type: 'ORIG', submission_number: '1', submission_status: 'AP', submission_status_date: '19980417', submission_class_code: 'TYPE 1', review_priority: 'STANDARD' },
    { submission_type: 'SUPPL', submission_number: '2', submission_status: 'AP', submission_status_date: '20010601', submission_class_code: 'EFFICACY' },
  ],
  openfda: { generic_name: ['PARICALCITOL'], brand_name: ['ZEMPLAR'], pharm_class_epc: ['Vitamin D Analog [EPC]'] },
}

{
  let url = ''
  const data = await runDrugsFda({
    action: 'search',
    brand: 'ZEMPLAR',
    marketing_status: 'Prescription',
    submission_date_from: '1998-01-01',
  }, { signal: null }, {
    resolveEnv: async () => 'SECRET',
    fetchJson: async (requested) => {
      url = requested
      return ok({ meta: { last_updated: '2026-12-04', results: { total: 4, skip: 0, limit: 10 } }, results: [application] })
    },
  })
  const decoded = decodeURIComponent(url).replace(/\+/g, ' ')
  assert.match(decoded, /products\.brand_name:"ZEMPLAR"/)
  assert.match(decoded, /products\.marketing_status:"Prescription"/)
  assert.match(decoded, /submissions\.submission_status_date:\[19980101 TO 30000101\]/)
  assert.match(url, /api_key=SECRET/)
  assert.ok(!data.source_url.includes('SECRET'))
  assert.equal(data.total, 4)
  assert.equal(data.truncated, true)
  assert.equal(data.records[0].original_approval, '1998-04-17')
  assert.equal(data.records[0].efficacy_supplement_count, 1)
  assert.deepEqual(data.records[0].openfda_pharm_class_epc, ['Vitamin D Analog [EPC]'])
  assert.equal(data.records[0].openfda_unii, null)
  assert.match(data.not_advice, /not medical advice/)
}

{
  let url = ''
  const data = await runDrugsFda({ action: 'search', raw_search: 'products.brand_name:"ZEMPLAR" AND products.route:"ORAL"' }, { signal: null }, {
    resolveEnv: async () => null,
    fetchJson: async (requested) => {
      url = requested
      return ok({ meta: { results: { total: 0 } }, results: [] })
    },
  })
  assert.match(decodeURIComponent(url).replace(/\+/g, ' '), /products\.brand_name:"ZEMPLAR" AND products\.route:"ORAL"/)
  assert.equal(data.total, 0)
  assert.equal(data.error, undefined)
}

{
  let called = false
  const data = await runDrugsFda({ action: 'application', application_number: 'nda' }, { signal: null }, {
    resolveEnv: async () => null,
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /application_number/)
  assert.equal(called, false)
}

{
  const data = await runDrugsFda({ action: 'application', application_number: 'NDA020702' }, { signal: null }, {
    resolveEnv: async () => null,
    fetchJson: async () => ({ ok: false, status: 404, data: { error: { code: 'NOT_FOUND' } } }),
  })
  assert.equal(data.found, false)
  assert.equal(data.record, null)
  assert.equal(data.error, undefined)
}

{
  let url = ''
  const data = await runDrugsFda({ action: 'count', count_field: 'sponsor_name', max_buckets: 2 }, { signal: null }, {
    resolveEnv: async () => null,
    fetchJson: async (requested) => {
      url = requested
      return ok({ results: [{ term: 'WATSON LABS', count: 10 }, { term: 'HIKMA', count: 4 }] })
    },
  })
  assert.match(decodeURIComponent(url), /count=sponsor_name/)
  assert.equal(data.n_buckets, 2)
  assert.equal(data.may_be_truncated, true)
  assert.equal(data.bucket_sum, 14)
}

{
  const data = await runDrugsFda({ action: 'classes', class_type: 'moa', max_buckets: 10 }, { signal: null }, {
    resolveEnv: async () => null,
    fetchJson: async (url) => {
      assert.match(decodeURIComponent(url), /openfda\.pharm_class_moa\.exact/)
      return ok({ results: [{ term: 'Kinase Inhibitors [MoA]', count: 3 }] })
    },
  })
  assert.equal(data.classes[0].term, 'Kinase Inhibitors [MoA]')
  assert.equal(data.may_be_truncated, false)
}

{
  const calls = []
  const generic = {
    application_number: 'ANDA076543',
    sponsor_name: 'HIKMA',
    products: [{
      product_number: '001',
      brand_name: 'PARICALCITOL',
      marketing_status: 'Prescription',
      active_ingredients: [{ name: 'PARICALCITOL', strength: '2MG' }],
    }],
    submissions: [{ submission_type: 'ORIG', submission_number: '1', submission_status: 'AP', submission_status_date: '20100101' }],
  }
  const combo = {
    application_number: 'NDA099999',
    sponsor_name: 'OTHER',
    products: [{
      product_number: '001',
      brand_name: 'ZEMPLAR HCT',
      marketing_status: 'Prescription',
      active_ingredients: [{ name: 'PARICALCITOL', strength: '1MG' }, { name: 'HCTZ', strength: '12.5MG' }],
    }],
    submissions: [],
  }
  const tentative = {
    application_number: 'ANDA000111',
    sponsor_name: 'TENT',
    products: [{
      product_number: '001',
      brand_name: 'PARICALCITOL',
      marketing_status: 'None (Tentative Approval)',
      active_ingredients: [{ name: 'PARICALCITOL', strength: '1MG' }],
    }],
    submissions: [{ submission_type: 'ORIG', submission_number: '1', submission_status: 'TA', submission_status_date: '20200101' }],
  }
  const data = await runDrugsFda({ action: 'equivalents', brand: 'ZEMPLAR' }, { signal: null }, {
    resolveEnv: async () => null,
    fetchJson: async (url) => {
      const decoded = decodeURIComponent(url).replace(/\+/g, ' ')
      calls.push(decoded)
      if (decoded.includes('brand_name')) {
        return ok({
          meta: { results: { total: 1 } },
          results: [{
            ...application,
            products: [
              application.products[0],
              { product_number: '002', brand_name: 'ZEMPLAR HCT', marketing_status: 'Prescription', active_ingredients: [{ name: 'PARICALCITOL' }, { name: 'HCTZ' }] },
            ],
          }],
        })
      }
      return ok({ meta: { results: { total: 3 } }, results: [application, generic, combo, tentative] })
    },
  })
  assert.equal(calls.length, 2)
  assert.deepEqual(data.active_ingredient_sets, [['PARICALCITOL']])
  assert.deepEqual(data.brand_names_left_out, ['ZEMPLAR HCT'])
  const numbers = data.equivalents.map((record) => record.application_number).sort()
  assert.deepEqual(numbers, ['ANDA000111', 'ANDA076543', 'NDA020702'])
  assert.deepEqual(data.tentative_applications, ['ANDA000111'])
  assert.equal(data.equivalents.find((record) => record.application_number === 'NDA020702').is_reference, true)
}

{
  const data = await runDrugsFda({ action: 'statistics' }, { signal: null }, {
    resolveEnv: async () => null,
    fetchJson: async (url) => {
      const decoded = decodeURIComponent(url).replace(/\+/g, ' ')
      if (decoded.includes('_exists_')) return ok({ meta: { last_updated: '2026-12-04', results: { total: 30 } }, results: [] })
      if (decoded.includes('marketing_status')) return ok({ results: [{ term: 'Prescription', count: 10 }] })
      if (decoded.includes('dosage_form')) return ok({ results: [{ term: 'TABLET', count: 9 }] })
      if (decoded.includes('route')) return ok({ results: [{ term: 'ORAL', count: 8 }] })
      return ok({ results: [{ term: 'HIKMA', count: 7 }] })
    },
  })
  assert.equal(data.total_applications, 30)
  assert.equal(data.dosage_form_top[0].term, 'TABLET')
  assert.equal(data.sponsor_top[0].count, 7)
  assert.equal(data.last_updated, '2026-12-04')
}

{
  let body
  const data = await runOpenTargets({ action: 'search', query: 'lung carcinoma', entity: 'disease', size: 2 }, { signal: null }, {
    fetchJson: async (_url, init) => {
      body = JSON.parse(init.body)
      return ok({ data: { search: { total: 3, hits: [{ id: 'MONDO_0005138', name: 'lung carcinoma', entity: 'disease', description: 'A carcinoma' }] } } })
    },
  })
  assert.equal(body.variables.q, 'lung carcinoma')
  assert.deepEqual(body.variables.entities, ['disease'])
  assert.equal(data.hits[0].id, 'MONDO_0005138')
  assert.equal(data.license, 'CC0-1.0')
}

{
  let called = false
  const data = await runOpenTargets({ action: 'targets', efo_id: 'EFO:0000768' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /underscore/)
  assert.equal(called, false)
}

{
  const data = await runOpenTargets({ action: 'targets', efo_id: 'MONDO_0005138', size: 1 }, { signal: null }, {
    fetchJson: async () => ok({
      data: {
        disease: {
          id: 'MONDO_0005138',
          name: 'lung carcinoma',
          associatedTargets: {
            count: 2,
            rows: [{ score: 0.89, datatypeScores: [{ id: 'somatic_mutation', score: 0.94 }], target: { id: 'ENSG00000146648', approvedSymbol: 'EGFR' } }],
          },
        },
      },
    }),
  })
  assert.equal(data.found, true)
  assert.equal(data.truncated, true)
  assert.equal(data.rows[0].symbol, 'EGFR')
  assert.equal(data.rows[0].datatype_scores[0].id, 'somatic_mutation')
}

{
  const data = await runOpenTargets({ action: 'drugs', efo_id: 'MONDO_0005138', size: 1 }, { signal: null }, {
    fetchJson: async () => ok({
      data: {
        disease: {
          id: 'MONDO_0005138',
          name: 'lung carcinoma',
          drugAndClinicalCandidates: {
            count: 2,
            rows: [
              { maxClinicalStage: 'PHASE_2', drug: { id: 'CHEMBL217092', name: 'SARACATINIB', drugType: 'Small molecule' } },
              { maxClinicalStage: 'PHASE_4', drug: { id: 'CHEMBL1', name: 'OTHER', drugType: 'Antibody' } },
            ],
          },
        },
      },
    }),
  })
  assert.equal(data.rows.length, 1)
  assert.equal(data.stage_counts.PHASE_4, 1)
  assert.equal(data.stage_counts_cover, 'all_rows')
  assert.match(data.note, /not an FDA approval/)
}

{
  const data = await runOpenTargets({ action: 'drug', chembl_id: 'chembl217092' }, { signal: null }, {
    fetchJson: async (_url, init) => {
      assert.equal(JSON.parse(init.body).variables.id, 'CHEMBL217092')
      return ok({ data: { drug: { id: 'CHEMBL217092', name: 'SARACATINIB', drugType: 'Small molecule', maximumClinicalStage: 'PHASE_2', mechanismsOfAction: { rows: [{ mechanismOfAction: 'SRC inhibitor', actionType: 'INHIBITOR', targets: [{ id: 'ENSG00000197122', approvedSymbol: 'SRC' }] }] } } } })
    },
  })
  assert.equal(data.found, true)
  assert.equal(data.record.mechanisms[0].targets[0].symbol, 'SRC')
}

{
  const calls = []
  const data = await runOpenTargets({ action: 'target', ensembl_id: 'ENSG00000146648' }, { signal: null }, {
    fetchJson: async () => {
      calls.push(1)
      if (calls.length === 1) return ok({ errors: [{ message: 'Internal server error' }], data: null })
      return ok({ data: { target: { id: 'ENSG00000146648', approvedSymbol: 'EGFR', approvedName: 'epidermal growth factor receptor', associatedDiseases: { count: 2, rows: [{ score: 0.8, disease: { id: 'MONDO_0005233', name: 'non-small cell lung carcinoma' } }] } } } })
    },
  })
  assert.equal(calls.length, 2)
  assert.equal(data.symbol, 'EGFR')
  assert.equal(data.rows[0].disease_id, 'MONDO_0005233')
}

{
  const data = await runOpenTargets({ action: 'evidence', efo_id: 'MONDO_0005138', ensembl_id: 'ENSG00000146648', size: 1 }, { signal: null }, {
    fetchJson: async () => ok({ data: { disease: { id: 'MONDO_0005138', evidences: { count: 40, rows: [{ datasourceId: 'europepmc', datatypeId: 'literature', score: 1 }] } } } }),
  })
  assert.equal(data.count, 40)
  assert.equal(data.truncated, true)
  assert.equal(data.rows[0].datasource, 'europepmc')
  assert.match(data.note, /not a clinical classification/)
}

{
  const data = await runOpenTargets({ action: 'targets', efo_id: 'EFO_0000000' }, { signal: null }, {
    fetchJson: async () => ok({ data: { disease: null }, errors: [{ message: 'disease not found' }] }),
  })
  assert.equal(data.found, false)
  assert.deepEqual(data.errors, ['disease not found'])
}

console.log('drug sources ok')
