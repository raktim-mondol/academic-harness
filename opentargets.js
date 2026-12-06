/**
 * Open Targets Platform: disease and target search, association scores,
 * known drugs, one drug's mechanisms, and a short evidence sample.
 *
 * Keyless GraphQL at api.platform.opentargets.org/api/v4/graphql. A disease id
 * uses an underscore (MONDO_0005138), not a colon. An association score is not
 * an approval, and maxClinicalStage can be a withdrawn product or any country.
 * Data are CC0. This is not medical advice.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://api.platform.opentargets.org/api/v4/graphql'
const ACTIONS = ['search', 'targets', 'drugs', 'drug', 'target', 'evidence']
const DISEASE_ID = /^[A-Za-z][A-Za-z0-9]{0,19}_[A-Za-z0-9]{1,20}$/
const CHEMBL_ID = /^CHEMBL\d{1,10}$/
const ENSEMBL_ID = /^ENSG\d+$/
const ENTITIES = ['disease', 'target', 'drug']
const NOT_ADVICE = 'Open Targets scores and clinical stages are not an FDA approval and not medical advice. A stage can belong to a withdrawn product or to an approval in any country.'

const SEARCH_QUERY = `query($q: String!, $size: Int!, $entities: [String!]) {
  search(queryString: $q, entityNames: $entities, page: { index: 0, size: $size }) {
    total
    hits { id name entity description }
  }
}`
const TARGETS_QUERY = `query($id: String!, $size: Int!) {
  disease(efoId: $id) {
    id
    name
    associatedTargets(page: { size: $size, index: 0 }) {
      count
      rows { score datatypeScores { id score } target { id approvedSymbol } }
    }
  }
}`
const DRUGS_QUERY = `query($id: String!) {
  disease(efoId: $id) {
    id
    name
    drugAndClinicalCandidates {
      count
      rows { maxClinicalStage drug { id name drugType } }
    }
  }
}`
const DRUG_QUERY = `query($id: String!) {
  drug(chemblId: $id) {
    id
    name
    drugType
    maximumClinicalStage
    mechanismsOfAction {
      rows { mechanismOfAction actionType targets { id approvedSymbol } }
    }
  }
}`
const TARGET_QUERY = `query($id: String!, $size: Int!) {
  target(ensemblId: $id) {
    id
    approvedSymbol
    approvedName
    associatedDiseases(page: { size: $size, index: 0 }) {
      count
      rows { score disease { id name } }
    }
  }
}`
const EVIDENCE_QUERY = `query($efo: String!, $ensg: String!, $size: Int!) {
  disease(efoId: $efo) {
    id
    evidences(ensemblIds: [$ensg], size: $size) {
      count
      rows { datasourceId datatypeId score }
    }
  }
}`

function bad(message) {
  const error = new Error(message)
  error.code = 'validation'
  throw error
}

function remote(payload) {
  const error = new Error(payload.error)
  error.code = 'remote'
  error.payload = payload
  throw error
}

function client(deps) {
  return deps?.fetchJson || fetchJson
}

function pace(deps) {
  const test = Boolean(deps?.fetchJson)
  return getLimiter(test ? 'opentargets:test' : 'opentargets', { minIntervalMs: test ? 0 : 300 })
}

function requiredText(value, name) {
  const text = String(value ?? '').trim()
  if (!text) bad(`${name} is required`)
  return text
}

function capInt(value, name, fallback, max) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`${name} must be a positive integer`)
  if (n > max) bad(`${name} must be at most ${max}`)
  return n
}

function diseaseId(value, name) {
  const text = requiredText(value, name)
  if (text.includes(':')) bad(`${name} must use an underscore, such as MONDO_0005138, not a colon`)
  if (!DISEASE_ID.test(text)) bad(`${name} must look like MONDO_0005138 or EFO_0000768. Use action search to find one.`)
  return text
}

function clip(text, max = 240) {
  if (text == null) return null
  const value = String(text).replace(/\s+/g, ' ').trim()
  if (value.length <= max) return value
  return `${value.slice(0, max - 1).trimEnd()}…`
}

function messages(errors) {
  if (!Array.isArray(errors)) return []
  return errors.map((item) => item?.message).filter(Boolean)
}

function internalError(payload) {
  return messages(payload?.errors).some((item) => /internal server error/i.test(item))
}

async function graphql(deps, exec, query, variables) {
  const send = () => pace(deps).run(() => client(deps)(API, {
    method: 'POST',
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': searchUserAgent(),
    },
    body: JSON.stringify({ query, variables }),
  }))
  let result = await send()
  if (result.ok && internalError(result.data)) result = await send()
  if (!result.ok) {
    if (result.error === 'aborted') remote({ error: 'request cancelled' })
    remote({ error: `Open Targets API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  if (!result.data || typeof result.data !== 'object') remote({ error: 'Open Targets returned a non-JSON body' })
  return result.data
}

function stamp(extra) {
  return {
    source: 'opentargets',
    license: 'CC0-1.0',
    not_advice: NOT_ADVICE,
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

function tally(rows, key) {
  const counts = {}
  for (const row of rows) {
    const name = row[key] || 'unknown'
    counts[name] = (counts[name] || 0) + 1
  }
  return counts
}

async function searchEntities(args, exec, deps) {
  const query = requiredText(args.query, 'query')
  const size = capInt(args.size, 'size', 8, 25)
  const entity = args.entity == null || args.entity === '' ? null : String(args.entity).trim().toLowerCase()
  if (entity && !ENTITIES.includes(entity)) bad(`entity must be one of ${ENTITIES.join(', ')}`)
  const payload = await graphql(deps, exec, SEARCH_QUERY, { q: query, size, entities: entity ? [entity] : ENTITIES })
  const search = payload.data?.search
  const hits = (search?.hits || []).map((hit) => ({
    id: hit.id || null,
    name: hit.name || null,
    entity: hit.entity || null,
    description: clip(hit.description),
  }))
  return stamp({
    action: 'search',
    query,
    entity: entity || null,
    total: search?.total ?? hits.length,
    hits,
    errors: messages(payload.errors),
  })
}

async function diseaseTargets(args, exec, deps) {
  const id = diseaseId(args.efo_id, 'efo_id')
  const size = capInt(args.size, 'size', 10, 50)
  const payload = await graphql(deps, exec, TARGETS_QUERY, { id, size })
  const disease = payload.data?.disease
  const block = disease?.associatedTargets
  const rows = (block?.rows || []).map((row) => ({
    score: row.score ?? null,
    datatype_scores: (row.datatypeScores || []).map((item) => ({ id: item.id || null, score: item.score ?? null })),
    target_id: row.target?.id || null,
    symbol: row.target?.approvedSymbol || null,
  }))
  return stamp({
    action: 'targets',
    efo_id: id,
    found: Boolean(disease),
    disease_id: disease?.id || null,
    disease_name: disease?.name || null,
    count: block?.count ?? null,
    truncated: (block?.count ?? rows.length) > rows.length,
    rows,
    errors: messages(payload.errors),
    note: 'Rows are the highest overall association scores. datatype_scores say which evidence types contributed. A score is not genetic proof and not a drug approval.',
  })
}

async function diseaseDrugs(args, exec, deps) {
  const id = diseaseId(args.efo_id, 'efo_id')
  const size = capInt(args.size, 'size', 25, 100)
  const payload = await graphql(deps, exec, DRUGS_QUERY, { id })
  const disease = payload.data?.disease
  const block = disease?.drugAndClinicalCandidates
  const all = (block?.rows || []).map((row) => ({
    max_clinical_stage: row.maxClinicalStage || null,
    chembl_id: row.drug?.id || null,
    name: row.drug?.name || null,
    drug_type: row.drug?.drugType || null,
  }))
  return stamp({
    action: 'drugs',
    efo_id: id,
    found: Boolean(disease),
    disease_id: disease?.id || null,
    disease_name: disease?.name || null,
    count: block?.count ?? null,
    stage_counts: tally(all, 'max_clinical_stage'),
    stage_counts_cover: (block?.count ?? all.length) > all.length ? 'returned_rows' : 'all_rows',
    truncated: (block?.count ?? all.length) > Math.min(all.length, size),
    rows: all.slice(0, size),
    errors: messages(payload.errors),
    note: 'max_clinical_stage is the highest stage recorded for this disease. It is not an FDA approval.',
  })
}

async function oneDrug(args, exec, deps) {
  const id = requiredText(args.chembl_id, 'chembl_id').toUpperCase()
  if (!CHEMBL_ID.test(id)) bad('chembl_id must look like CHEMBL1201583')
  const payload = await graphql(deps, exec, DRUG_QUERY, { id })
  const drug = payload.data?.drug
  const mechanisms = (drug?.mechanismsOfAction?.rows || []).slice(0, 30).map((row) => ({
    mechanism: row.mechanismOfAction || null,
    action_type: row.actionType || null,
    targets: (row.targets || []).map((target) => ({ id: target.id || null, symbol: target.approvedSymbol || null })),
  }))
  return stamp({
    action: 'drug',
    chembl_id: id,
    found: Boolean(drug),
    record: drug ? {
      id: drug.id || null,
      name: drug.name || null,
      drug_type: drug.drugType || null,
      maximum_clinical_stage: drug.maximumClinicalStage || null,
      mechanisms,
    } : null,
    errors: messages(payload.errors),
  })
}

async function oneTarget(args, exec, deps) {
  const id = requiredText(args.ensembl_id, 'ensembl_id').toUpperCase()
  if (!ENSEMBL_ID.test(id)) bad('ensembl_id must look like ENSG00000146648. Use action search to find one.')
  const size = capInt(args.size, 'size', 10, 25)
  const payload = await graphql(deps, exec, TARGET_QUERY, { id, size })
  const target = payload.data?.target
  const block = target?.associatedDiseases
  const rows = (block?.rows || []).map((row) => ({
    score: row.score ?? null,
    disease_id: row.disease?.id || null,
    disease_name: row.disease?.name || null,
  }))
  return stamp({
    action: 'target',
    ensembl_id: id,
    found: Boolean(target),
    symbol: target?.approvedSymbol || null,
    name: target?.approvedName || null,
    count: block?.count ?? null,
    truncated: (block?.count ?? rows.length) > rows.length,
    rows,
    errors: messages(payload.errors),
  })
}

async function evidenceRows(args, exec, deps) {
  const efoId = diseaseId(args.efo_id, 'efo_id')
  const ensemblId = requiredText(args.ensembl_id, 'ensembl_id').toUpperCase()
  if (!ENSEMBL_ID.test(ensemblId)) bad('ensembl_id must look like ENSG00000146648')
  const size = capInt(args.size, 'size', 10, 25)
  const payload = await graphql(deps, exec, EVIDENCE_QUERY, { efo: efoId, ensg: ensemblId, size })
  const disease = payload.data?.disease
  const block = disease?.evidences
  const rows = (block?.rows || []).map((row) => ({
    datasource: row.datasourceId || null,
    datatype: row.datatypeId || null,
    score: row.score ?? null,
  }))
  return stamp({
    action: 'evidence',
    efo_id: efoId,
    ensembl_id: ensemblId,
    found: Boolean(disease),
    count: block?.count ?? null,
    truncated: (block?.count ?? rows.length) > rows.length,
    rows,
    errors: messages(payload.errors),
    note: 'These rows are a sample of the evidence objects Open Targets stores. count is the total. A row is not a clinical classification.',
  })
}

export async function runOpenTargets(args, exec, deps = {}) {
  try {
    const action = String(args.action || '').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'search') return await searchEntities(args, exec, deps)
    if (action === 'targets') return await diseaseTargets(args, exec, deps)
    if (action === 'drugs') return await diseaseDrugs(args, exec, deps)
    if (action === 'drug') return await oneDrug(args, exec, deps)
    if (action === 'target') return await oneTarget(args, exec, deps)
    return await evidenceRows(args, exec, deps)
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'search') {
    const lines = (value.hits || []).slice(0, 8).map((hit) => `${hit.entity || 'record'}: ${hit.name || hit.id}`)
    return [{ type: 'text', text: [`Open Targets search: ${value.total} hit(s)`, ...lines].join('\n') }]
  }
  if (value.action === 'targets') {
    const lines = (value.rows || []).slice(0, 8).map((row) => `${row.symbol || row.target_id}: ${row.score}`)
    return [{ type: 'text', text: [`${value.disease_name || value.efo_id}: ${value.count ?? 0} associated targets`, ...lines].join('\n') }]
  }
  if (value.action === 'drugs') {
    return [{ type: 'text', text: `${value.disease_name || value.efo_id}: ${value.count ?? 0} drugs. Stages cover ${value.stage_counts_cover}.` }]
  }
  if (value.action === 'drug') {
    return [{ type: 'text', text: value.found ? `${value.record.name}: ${value.record.mechanisms?.length || 0} mechanisms` : `${value.chembl_id}: not found` }]
  }
  if (value.action === 'target') {
    return [{ type: 'text', text: value.found ? `${value.symbol}: ${value.count} associated diseases` : `${value.ensembl_id}: not found` }]
  }
  return [{ type: 'text', text: `Evidence rows: ${value.rows?.length || 0} of ${value.count ?? 0}` }]
}

export const name = 'academic-harness-opentargets'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'opentargets',
    description: [
      'Look up target–disease associations, known drugs, and evidence on the Open Targets Platform.',
      'action=search turns a disease, gene, or drug name into an id. Disease ids use an underscore (MONDO_0005138), not a colon.',
      'action=targets ranks a disease\'s associated targets and includes datatype_scores. action=target ranks diseases for one Ensembl gene id.',
      'action=drugs lists drugs and clinical candidates for a disease, with max_clinical_stage. That stage is not an FDA approval. action=drug reads one ChEMBL id\'s mechanisms and targets.',
      'action=evidence returns a short sample of evidence rows for one disease id and one Ensembl id. count is the total, and the rows are not a clinical classification.',
      'Cite the Open Targets Platform and the ids you queried. Confirm an FDA approval with drugsfda. Papers are pubmed_search. This is not medical advice.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, required: true, description: 'search, targets, drugs, drug, target, or evidence.' },
      query: { type: 'string', description: 'search: a disease, gene, or drug name.' },
      entity: { type: 'string', enum: ENTITIES, description: 'search: limit hits to disease, target, or drug.' },
      efo_id: { type: 'string', description: 'Disease id with an underscore, such as MONDO_0005138. Used by targets, drugs, and evidence.' },
      ensembl_id: { type: 'string', description: 'Ensembl gene id, such as ENSG00000146648. Used by target and evidence.' },
      chembl_id: { type: 'string', description: 'drug: a ChEMBL id, such as CHEMBL1201583.' },
      size: { type: 'number', description: 'How many rows to return. search up to 25, targets up to 50, drugs up to 100, target and evidence up to 25.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runOpenTargets(args, exec)
    },
    presentCall(args) {
      const subject = args.query || args.efo_id || args.chembl_id || args.ensembl_id || ''
      return { card: 'generic', title: `Open Targets ${args.action || ''}: ${subject}`.trim(), kind: 'search' }
    },
  }))
}
