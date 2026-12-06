/**
 * cBioPortal: public tumor-cohort studies, a gene's mutations and discrete
 * copy-number calls, and the clinical fields a study records.
 *
 * Keyless REST at www.cbioportal.org. Counts cover every row the API returns;
 * the row lists are capped. A missing mutation is not a frequency of zero:
 * a panel may not have sequenced the gene. Clinical attributes are field
 * names, not patient values. Data are ODbL-1.0 except where a study adds terms.
 */
import { defineTool } from 'ah-dsh-tools'
import { cooldownFailure, fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.cbioportal.org'
const ACTIONS = ['studies', 'study', 'mutations', 'frequency', 'cna', 'clinical_attributes']
const CNA_EVENTS = ['ALL', 'AMP', 'DIPLOID', 'GAIN', 'HETLOSS', 'HOMDEL', 'HOMDEL_AND_AMP']
const CNA_LABELS = { '-2': 'deep_deletion', '-1': 'shallow_deletion', 0: 'diploid', 1: 'gain', 2: 'amplification' }
const PAGE_ALL = 10000000
const MAX_STUDIES = 12
const TOP_CHANGES = 25
const DESCRIPTION_MAX = 240
const NONE_FOUND = 'No mutation was found. If this study sequenced the gene in every sample (whole exome, whole genome, or a panel that includes it), report 0 of the sequenced samples. If coverage is uncertain, do not report 0%.'
const NONE_SEQUENCED = 'cBioPortal counts no sequenced samples for this study, so there is no rate.'

const STUDY_FIELDS = [
  ['study_id', 'studyId'], ['name', 'name'], ['description', 'description'],
  ['cancer_type_id', 'cancerTypeId'], ['reference_genome', 'referenceGenome'],
  ['pmid', 'pmid'], ['citation', 'citation'],
  ['sequenced_sample_count', 'sequencedSampleCount'],
  ['cna_sample_count', 'cnaSampleCount'],
  ['structural_variant_count', 'structuralVariantCount'],
]
const DETAIL_FIELDS = [
  ['public', 'publicStudy'], ['groups', 'groups'], ['import_date', 'importDate'],
  ['mrna_rnaseq_v2_sample_count', 'mrnaRnaSeqV2SampleCount'],
  ['methylation_hm27_sample_count', 'methylationHm27SampleCount'],
  ['rppa_sample_count', 'rppaSampleCount'],
  ['mass_spectrometry_sample_count', 'massSpectrometrySampleCount'],
  ['treatment_count', 'treatmentCount'],
]
const PROFILE_FIELDS = [
  ['molecular_profile_id', 'molecularProfileId'],
  ['alteration_type', 'molecularAlterationType'],
  ['datatype', 'datatype'], ['name', 'name'], ['description', 'description'],
]
const MUTATION_FIELDS = [
  ['sample_id', 'sampleId'], ['patient_id', 'patientId'],
  ['protein_change', 'proteinChange'], ['mutation_type', 'mutationType'],
  ['mutation_status', 'mutationStatus'], ['chromosome', 'chr'],
  ['start_position', 'startPosition'], ['end_position', 'endPosition'],
  ['reference_allele', 'referenceAllele'], ['variant_allele', 'variantAllele'],
  ['variant_type', 'variantType'], ['ncbi_build', 'ncbiBuild'],
  ['protein_pos_start', 'proteinPosStart'], ['protein_pos_end', 'proteinPosEnd'],
  ['tumor_alt_count', 'tumorAltCount'], ['tumor_ref_count', 'tumorRefCount'],
  ['refseq_mrna_id', 'refseqMrnaId'],
]
const CNA_FIELDS = [['sample_id', 'sampleId'], ['patient_id', 'patientId'], ['alteration', 'alteration']]
const ATTRIBUTE_FIELDS = [
  ['attribute_id', 'clinicalAttributeId'], ['display_name', 'displayName'],
  ['description', 'description'], ['datatype', 'datatype'],
]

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

function asList(value) {
  if (value == null) return []
  return Array.isArray(value) ? value : [value]
}

function pick(raw, fields) {
  const out = {}
  for (const [key, src] of fields) out[key] = raw?.[src] ?? null
  return out
}

function trim(text, max = DESCRIPTION_MAX) {
  if (text == null || String(text).length <= max) return text ?? null
  return `${String(text).slice(0, max - 1).trimEnd()}…`
}

function cap(value, fallback, max) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`max_records must be a positive integer (got ${value})`)
  if (n > max) bad(`max_records must be at most ${max}`)
  return n
}

function requiredText(value, name) {
  const text = String(value ?? '').trim()
  if (!text) bad(`${name} is required`)
  return text
}

function optionalText(value, name) {
  if (value == null || value === '') return null
  const text = String(value).trim()
  if (!text) bad(`${name} must be non-empty when provided`)
  return text
}

function headerValue(headers, name) {
  if (!headers) return null
  if (typeof headers.get === 'function') return headers.get(name)
  const hit = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())
  return hit ? hit[1] : null
}

function totalCount(result) {
  const raw = headerValue(result.headers, 'total-count')
  return raw != null && /^\d+$/.test(String(raw).trim()) ? Number(String(raw).trim()) : null
}

function client(deps) {
  return deps?.fetchJson || fetchJson
}

function pace(deps) {
  const test = Boolean(deps?.fetchJson)
  return getLimiter(test ? 'cbioportal:test' : 'cbioportal', { minIntervalMs: test ? 0 : 500 })
}

async function cbio(deps, exec, { method = 'GET', path, query, body, timeoutMs = 30000 }) {
  const url = new URL(path, API)
  for (const [key, value] of Object.entries(query || {})) {
    if (value != null && value !== '') url.searchParams.set(key, String(value))
  }
  const result = await pace(deps).run(() => client(deps)(url.toString(), {
    method,
    signal: exec?.signal,
    timeoutMs,
    headers: {
      Accept: 'application/json',
      'User-Agent': searchUserAgent(),
      ...(body != null ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body != null ? JSON.stringify(body) : undefined,
  }))
  if (!result.ok) {
    if (result.status === 404) {
      const message = result.data && typeof result.data === 'object' && result.data.message
        ? result.data.message
        : 'no message in the body'
      remote({ error: `cBioPortal has no such record (404 for ${path}): ${String(message).slice(0, 300)}`, code: 'not_found', status: 404 })
    }
    const paused = cooldownFailure('cBioPortal', result)
    if (paused) remote(paused)
    remote({ error: `cBioPortal API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  return { data: result.data, total: totalCount(result) }
}

function studyRow(raw, { full = false } = {}) {
  const row = pick(raw, STUDY_FIELDS)
  row.description = full ? (raw?.description ?? null) : trim(raw?.description)
  row.cancer_type = raw?.cancerType?.name ?? null
  row.url = row.study_id ? `https://www.cbioportal.org/study/summary?id=${encodeURIComponent(row.study_id)}` : null
  return row
}

async function geneOf(deps, exec, symbol) {
  const name = requiredText(symbol, 'gene').toUpperCase()
  const { data } = await cbio(deps, exec, { path: `/api/genes/${encodeURIComponent(name)}` })
  const raw = data || {}
  if (raw.entrezGeneId == null) bad(`cBioPortal did not resolve gene ${name}`)
  return { symbol: raw.hugoGeneSymbol || name, entrez_gene_id: raw.entrezGeneId }
}

async function profilesOf(deps, exec, studyId) {
  const { data } = await cbio(deps, exec, {
    path: `/api/studies/${encodeURIComponent(studyId)}/molecular-profiles`,
    query: { projection: 'SUMMARY' },
  })
  return asList(data)
}

function profileId(profiles, studyId, alterationType, datatype) {
  const hit = profiles.find((profile) => profile?.molecularAlterationType === alterationType
    && (datatype == null || profile?.datatype === datatype))
  if (hit?.molecularProfileId) return hit.molecularProfileId
  const available = [...new Set(profiles.map((profile) => String(profile?.molecularAlterationType || '').slice(0, 60)).filter(Boolean))].sort().slice(0, 20)
  const kind = datatype ? `${alterationType}/${datatype}` : alterationType
  remote({ error: `study '${studyId}' has no ${kind} molecular profile (available alteration types: ${JSON.stringify(available)})`, code: 'not_found' })
}

async function sampleList(deps, exec, studyId) {
  const listId = `${studyId}_all`
  const { data } = await cbio(deps, exec, {
    method: 'POST',
    path: '/api/sample-lists/fetch',
    query: { projection: 'SUMMARY' },
    body: [listId],
  })
  if (!asList(data).some((entry) => entry?.sampleListId === listId)) {
    remote({ error: `study '${studyId}' has no '${listId}' sample list; cannot scope an all-samples query`, code: 'not_found' })
  }
  return listId
}

async function metaCount(deps, exec, spec) {
  const { total } = await cbio(deps, exec, { ...spec, query: { ...(spec.query || {}), projection: 'META' } })
  if (total == null) remote({ error: `cBioPortal returned no total-count for ${spec.path}` })
  return total
}

async function fetchMutations(deps, exec, profileIdValue, listId, entrezId) {
  const { data } = await cbio(deps, exec, {
    method: 'POST',
    path: `/api/molecular-profiles/${encodeURIComponent(profileIdValue)}/mutations/fetch`,
    query: { projection: 'SUMMARY', pageSize: PAGE_ALL, pageNumber: 0 },
    body: { sampleListId: listId, entrezGeneIds: [entrezId] },
    timeoutMs: 60000,
  })
  return asList(data)
}

function tally(rows, key) {
  const counts = {}
  for (const row of rows) {
    const value = row[key]
    if (value) counts[value] = (counts[value] || 0) + 1
  }
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
}

async function listStudies(args, exec, deps) {
  const keyword = optionalText(args.keyword, 'keyword')
  const cancerTypeId = optionalText(args.cancer_type_id, 'cancer_type_id')
  const maxRecords = cap(args.max_records, 25, 200)
  const apiTotal = await metaCount(deps, exec, {
    path: '/api/studies',
    query: { keyword },
  })
  const { data } = await cbio(deps, exec, {
    path: '/api/studies',
    query: { projection: 'DETAILED', pageSize: PAGE_ALL, pageNumber: 0, keyword },
    timeoutMs: 60000,
  })
  const rows = asList(data)
  if (rows.length !== apiTotal) {
    remote({ error: `retrieval incomplete: ${rows.length} studies vs total-count=${apiTotal}` })
  }
  let studies = rows.map((row) => studyRow(row))
  if (cancerTypeId) {
    const want = cancerTypeId.toLowerCase()
    studies = studies.filter((study) => String(study.cancer_type_id || '').toLowerCase() === want)
  }
  studies.sort((a, b) => String(a.study_id || '').localeCompare(String(b.study_id || '')))
  return {
    action: 'studies',
    keyword,
    cancer_type_id: cancerTypeId,
    api_total_for_keyword: apiTotal,
    count: studies.length,
    truncated: studies.length > maxRecords,
    studies: studies.slice(0, maxRecords),
  }
}

async function getStudy(args, exec, deps) {
  const studyId = requiredText(args.study_id, 'study_id')
  const { data } = await cbio(deps, exec, {
    path: `/api/studies/${encodeURIComponent(studyId)}`,
    query: { projection: 'DETAILED' },
  })
  const sampleCount = await metaCount(deps, exec, { path: `/api/studies/${encodeURIComponent(studyId)}/samples` })
  const patientCount = await metaCount(deps, exec, { path: `/api/studies/${encodeURIComponent(studyId)}/patients` })
  const profiles = await profilesOf(deps, exec, studyId)
  const record = studyRow(data || {}, { full: true })
  Object.assign(record, pick(data || {}, DETAIL_FIELDS))
  record.sample_count = sampleCount
  record.patient_count = patientCount
  record.molecular_profiles = profiles
    .map((profile) => ({ ...pick(profile, PROFILE_FIELDS), description: trim(profile?.description) }))
    .sort((a, b) => String(a.molecular_profile_id || '').localeCompare(String(b.molecular_profile_id || '')))
  return { action: 'study', ...record }
}

async function mutationsInGene(args, exec, deps) {
  const maxRecords = cap(args.max_records, 25, 100)
  const gene = await geneOf(deps, exec, args.gene)
  const studyId = requiredText(args.study_id, 'study_id')
  const profiles = await profilesOf(deps, exec, studyId)
  const molecularProfileId = profileId(profiles, studyId, 'MUTATION_EXTENDED')
  const listId = await sampleList(deps, exec, studyId)
  const body = { sampleListId: listId, entrezGeneIds: [gene.entrez_gene_id] }
  const total = await metaCount(deps, exec, {
    method: 'POST',
    path: `/api/molecular-profiles/${encodeURIComponent(molecularProfileId)}/mutations/fetch`,
    body,
  })
  const raw = await fetchMutations(deps, exec, molecularProfileId, listId, gene.entrez_gene_id)
  if (raw.length !== total) remote({ error: `retrieval incomplete: ${raw.length} mutation rows vs total-count=${total}` })
  const mutations = raw.map((row) => pick(row, MUTATION_FIELDS)).sort((a, b) => (
    (a.start_position || 0) - (b.start_position || 0)
    || String(a.protein_change || '').localeCompare(String(b.protein_change || ''))
    || String(a.sample_id || '').localeCompare(String(b.sample_id || ''))
  ))
  const changes = tally(mutations, 'protein_change')
  const ranked = Object.entries(changes).slice(0, TOP_CHANGES)
  return {
    action: 'mutations',
    gene,
    study_id: studyId,
    molecular_profile_id: molecularProfileId,
    total_mutations: total,
    mutated_sample_count: new Set(mutations.map((row) => row.sample_id).filter(Boolean)).size,
    mutation_type_counts: tally(mutations, 'mutation_type'),
    distinct_protein_changes: Object.keys(changes).length,
    top_protein_changes: Object.fromEntries(ranked),
    truncated: total > maxRecords,
    mutations: mutations.slice(0, maxRecords),
  }
}

function studyIdList(value) {
  const ids = (Array.isArray(value) ? value : String(value || '').split(/[\s,]+/))
    .map((item) => String(item).trim())
    .filter(Boolean)
  if (!ids.length || ids.length > MAX_STUDIES) {
    bad(`study_ids must list 1 to ${MAX_STUDIES} study ids (got ${ids.length}); call again for the rest`)
  }
  return ids
}

function rate(mutated, sequenced) {
  if (!sequenced || !mutated) return null
  const share = mutated / sequenced
  const rounded = Math.round(share * 10000) / 10000
  return rounded === 0 ? share : rounded
}

async function mutationFrequency(args, exec, deps) {
  const ids = studyIdList(args.study_ids || args.study_id)
  const gene = await geneOf(deps, exec, args.gene)
  const { data: studyData } = await cbio(deps, exec, {
    method: 'POST',
    path: '/api/studies/fetch',
    query: { projection: 'DETAILED' },
    body: ids,
  })
  const byId = new Map(asList(studyData).filter((study) => study?.studyId).map((study) => [study.studyId, study]))
  const known = [...byId.keys()].sort()
  const unknown = [...new Set(ids.filter((id) => !byId.has(id)))].sort()
  if (!known.length) {
    return { action: 'frequency', gene, count: 0, frequencies: [], unknown_studies: unknown, no_mutation_data: [] }
  }
  const { data: profileData } = await cbio(deps, exec, {
    method: 'POST',
    path: '/api/molecular-profiles/fetch',
    query: { projection: 'SUMMARY' },
    body: { studyIds: known },
  })
  const mutProfile = new Map()
  for (const profile of asList(profileData)) {
    if (profile?.molecularAlterationType === 'MUTATION_EXTENDED' && profile.studyId) {
      mutProfile.set(profile.studyId, profile.molecularProfileId)
    }
  }
  const { data: listData } = await cbio(deps, exec, {
    method: 'POST',
    path: '/api/sample-lists/fetch',
    query: { projection: 'SUMMARY' },
    body: known.map((id) => `${id}_all`),
  })
  const haveList = new Set(asList(listData).map((entry) => entry?.sampleListId))
  const frequencies = []
  const noMutationData = []
  for (const studyId of known) {
    if (!mutProfile.has(studyId) || !haveList.has(`${studyId}_all`)) {
      noMutationData.push(studyId)
      continue
    }
    const raw = await fetchMutations(deps, exec, mutProfile.get(studyId), `${studyId}_all`, gene.entrez_gene_id)
    const mutated = new Set(raw.map((row) => row?.sampleId).filter(Boolean)).size
    const sequenced = byId.get(studyId)?.sequencedSampleCount || 0
    let frequencyNote = null
    if (!sequenced) frequencyNote = NONE_SEQUENCED
    else if (!mutated) frequencyNote = NONE_FOUND
    frequencies.push({
      study_id: studyId,
      study_name: byId.get(studyId)?.name || null,
      molecular_profile_id: mutProfile.get(studyId),
      mutation_count: raw.length,
      mutated_samples: mutated,
      sequenced_samples: sequenced,
      frequency: rate(mutated, sequenced),
      frequency_note: frequencyNote,
    })
  }
  frequencies.sort((a, b) => (b.frequency || 0) - (a.frequency || 0) || a.study_id.localeCompare(b.study_id))
  return {
    action: 'frequency',
    gene,
    count: frequencies.length,
    frequency_unit: 'fraction of sequenced samples, not patients',
    frequencies,
    unknown_studies: unknown,
    no_mutation_data: noMutationData,
  }
}

async function cnaInGene(args, exec, deps) {
  const maxRecords = cap(args.max_records, 25, 100)
  const eventType = String(args.event_type || 'HOMDEL_AND_AMP').trim().toUpperCase()
  if (!CNA_EVENTS.includes(eventType)) bad(`event_type must be one of ${CNA_EVENTS.join(', ')}`)
  const gene = await geneOf(deps, exec, args.gene)
  const studyId = requiredText(args.study_id, 'study_id')
  const profiles = await profilesOf(deps, exec, studyId)
  const molecularProfileId = profileId(profiles, studyId, 'COPY_NUMBER_ALTERATION', 'DISCRETE')
  const body = { sampleListId: await sampleList(deps, exec, studyId), entrezGeneIds: [gene.entrez_gene_id] }
  const path = `/api/molecular-profiles/${encodeURIComponent(molecularProfileId)}/discrete-copy-number/fetch`
  const total = await metaCount(deps, exec, {
    method: 'POST',
    path,
    query: { discreteCopyNumberEventType: eventType },
    body,
  })
  const { data } = await cbio(deps, exec, {
    method: 'POST',
    path,
    query: { discreteCopyNumberEventType: eventType, projection: 'SUMMARY', pageSize: PAGE_ALL, pageNumber: 0 },
    body,
    timeoutMs: 60000,
  })
  const raw = asList(data)
  if (raw.length !== total) remote({ error: `retrieval incomplete: ${raw.length} CNA rows vs total-count=${total}` })
  const events = raw.map((row) => {
    const shaped = pick(row, CNA_FIELDS)
    shaped.alteration_label = CNA_LABELS[shaped.alteration] || null
    return shaped
  }).sort((a, b) => String(a.sample_id || '').localeCompare(String(b.sample_id || '')))
  const counts = {}
  for (const event of events) {
    const label = event.alteration_label || String(event.alteration)
    counts[label] = (counts[label] || 0) + 1
  }
  return {
    action: 'cna',
    gene,
    study_id: studyId,
    molecular_profile_id: molecularProfileId,
    event_type: eventType,
    total_events: total,
    altered_sample_count: new Set(events.map((event) => event.sample_id).filter(Boolean)).size,
    alteration_counts: Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1])),
    truncated: total > maxRecords,
    events: events.slice(0, maxRecords),
  }
}

async function clinicalAttributes(args, exec, deps) {
  const maxRecords = cap(args.max_records, 50, 200)
  const studyId = requiredText(args.study_id, 'study_id')
  const path = `/api/studies/${encodeURIComponent(studyId)}/clinical-attributes`
  const total = await metaCount(deps, exec, { path })
  const { data } = await cbio(deps, exec, {
    path,
    query: { projection: 'SUMMARY', pageSize: PAGE_ALL, pageNumber: 0 },
  })
  const raw = asList(data)
  if (raw.length !== total) remote({ error: `retrieval incomplete: ${raw.length} attributes vs total-count=${total}` })
  const attributes = raw.map((row) => ({
    ...pick(row, ATTRIBUTE_FIELDS),
    description: trim(row?.description),
    level: row?.patientAttribute ? 'patient' : 'sample',
    priority: row?.priority ?? null,
  })).sort((a, b) => String(a.attribute_id || '').localeCompare(String(b.attribute_id || '')))
  const ids = new Set(attributes.map((row) => row.attribute_id))
  const survival = [...ids].filter((id) => id && /^(OS|DFS|PFS|DSS)_/.test(id)).sort()
  return {
    action: 'clinical_attributes',
    study_id: studyId,
    values_included: false,
    total_attributes: total,
    patient_level_count: attributes.filter((row) => row.level === 'patient').length,
    sample_level_count: attributes.filter((row) => row.level === 'sample').length,
    survival_attributes: survival,
    has_overall_survival: ids.has('OS_STATUS') && ids.has('OS_MONTHS'),
    truncated: total > maxRecords,
    attributes: attributes.slice(0, maxRecords),
  }
}

export async function runCbioportal(args, exec, deps = {}) {
  try {
    const action = String(args.action || '').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const stamp = { source: 'cbioportal', license: 'ODbL-1.0, plus any terms on the study record', retrieved: new Date().toISOString().slice(0, 10) }
    if (action === 'studies') return { ...stamp, ...await listStudies(args, exec, deps) }
    if (action === 'study') return { ...stamp, ...await getStudy(args, exec, deps) }
    if (action === 'mutations') return { ...stamp, ...await mutationsInGene(args, exec, deps) }
    if (action === 'frequency') return { ...stamp, ...await mutationFrequency(args, exec, deps) }
    if (action === 'cna') return { ...stamp, ...await cnaInGene(args, exec, deps) }
    return { ...stamp, ...await clinicalAttributes(args, exec, deps) }
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'studies') {
    const lines = (value.studies || []).slice(0, 8).map((study) => `${study.study_id} · ${study.cancer_type || study.name || ''}`)
    return [{ type: 'text', text: [`cBioPortal studies: ${value.count}${value.truncated ? ' (list truncated)' : ''}`, ...lines].join('\n') }]
  }
  if (value.action === 'frequency') {
    const lines = (value.frequencies || []).map((row) => (
      row.frequency == null
        ? `${row.study_id}: no rate (${row.mutated_samples} mutated / ${row.sequenced_samples} sequenced)`
        : `${row.study_id}: ${row.mutated_samples}/${row.sequenced_samples} (${row.frequency})`
    ))
    return [{ type: 'text', text: [`${value.gene?.symbol || 'gene'} mutation frequency`, ...lines].join('\n') }]
  }
  if (value.action === 'mutations') {
    return [{ type: 'text', text: `${value.gene?.symbol} in ${value.study_id}: ${value.total_mutations} mutations, ${value.mutated_sample_count} samples` }]
  }
  if (value.action === 'cna') {
    return [{ type: 'text', text: `${value.gene?.symbol} ${value.event_type} in ${value.study_id}: ${value.total_events} events` }]
  }
  if (value.action === 'clinical_attributes') {
    return [{ type: 'text', text: `${value.study_id}: ${value.total_attributes} clinical fields, overall survival ${value.has_overall_survival ? 'recorded' : 'not recorded'}. Values are not included.` }]
  }
  return [{ type: 'text', text: `${value.study_id || 'cBioPortal'}: ${value.sample_count ?? ''} samples` }]
}

export const name = 'academic-harness-cbioportal'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'cbioportal',
    description: [
      'Look up public tumor cohorts on cBioPortal: TCGA, MSK-IMPACT, GENIE, and similar studies.',
      'action=studies finds study ids by a short keyword or an exact cancer_type_id such as brca or paad. A long lowercase phrase often matches nothing; use a short stem.',
      'action=study reads one study: sample and patient counts, and which molecular profiles it has.',
      'action=mutations lists one gene in one study and counts every mutation. top_protein_changes covers the full set; the mutation rows are capped.',
      'action=frequency compares one gene across 1 to 12 study_ids. frequency is a fraction of sequenced samples, not patients. null is not 0%: the gene may not have been on the panel. Read frequency_note.',
      'action=cna counts discrete copy number. event_type defaults to HOMDEL_AND_AMP. Use AMP, HOMDEL, GAIN, or HETLOSS for one class. DIPLOID and ALL are large.',
      'action=clinical_attributes names the clinical fields a study records, including survival ids. It does not return patient values.',
      'Cite the study_id, citation, and pmid. Papers that discuss a cohort are pubmed_search. Registered trials are clinicaltrials. Curated therapy evidence for a variant is civic. This is not medical advice.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, required: true, description: 'studies, study, mutations, frequency, cna, or clinical_attributes.' },
      keyword: { type: 'string', description: 'studies: short token matched against study name, description, and cancer type.' },
      cancer_type_id: { type: 'string', description: 'studies: exact cancer type id, such as brca or paad, applied after the keyword match.' },
      study_id: { type: 'string', description: 'One cBioPortal study id from action=studies.' },
      study_ids: { type: 'array', items: { type: 'string' }, description: 'frequency: 1 to 12 study ids.' },
      gene: { type: 'string', description: 'HUGO symbol, or an Entrez id. Example: PIK3CA.' },
      event_type: { type: 'string', enum: CNA_EVENTS, description: 'cna: HOMDEL_AND_AMP (default), HOMDEL, AMP, GAIN, HETLOSS, DIPLOID, or ALL.' },
      max_records: { type: 'number', description: 'Cap on returned rows. Counts still cover the full set. studies up to 200, mutations and cna up to 100, clinical fields up to 200.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runCbioportal(args, exec)
    },
    presentCall(args) {
      const subject = args.gene || args.study_id || args.keyword || args.cancer_type_id || ''
      return { card: 'generic', title: `cBioPortal ${args.action || ''}: ${subject}`.trim(), kind: 'search' }
    },
  }))
}
