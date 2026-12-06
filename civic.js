/**
 * CIViC: curated clinical evidence and assertions for cancer variants.
 *
 * Keyless GraphQL at civicdb.org. A gene id leads to variants; a variant's
 * singleVariantMolecularProfileId leads to evidence and assertions. Submitted
 * records are not accepted evidence. Direction and significance are read
 * together. Records are CC0 and are not medical advice.
 */
import { defineTool } from 'ah-dsh-tools'
import { cooldownFailure, fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://civicdb.org/api/graphql'
const ACTIONS = ['gene', 'variants', 'variant', 'evidence', 'assertion', 'molecular_profile', 'disease', 'therapy']
const PAGE_SIZE = 100
const DEFAULT_PAGES = 2
const MAX_PAGES = 10
const TEXT_MAX = 1200

const GENE_FIELDS = 'id name entrezId fullName featureAliases description link'
const VARIANT_FIELDS = `id name link variantAliases variantTypes { id name soid }
  feature { id name } singleVariantMolecularProfileId
  ... on GeneVariant { alleleRegistryId clinvarIds hgvsDescriptions
    coordinates { chromosome start stop referenceBases variantBases referenceBuild ensemblVersion representativeTranscript } }`
const EVIDENCE_FIELDS = `id name status evidenceLevel evidenceType evidenceDirection significance evidenceRating
  variantOrigin therapyInteractionType description link
  disease { id name doid displayName } therapies { id name ncitId }
  molecularProfile { id name } source { id sourceType citationId citation }
  phenotypes { id hpoId name }`
const ASSERTION_FIELDS = `id name status assertionType assertionDirection significance ampLevel summary description link
  variantOrigin therapyInteractionType regulatoryApproval fdaCompanionTest
  nccnGuideline { id name } nccnGuidelineVersion acmgCodes { id code } clingenCodes { id code }
  disease { id name doid displayName } therapies { id name ncitId }
  molecularProfile { id name } phenotypes { id hpoId name } evidenceItemsCount`
const PROFILE_FIELDS = `id name rawName link description molecularProfileScore isComplex isMultiVariant
  molecularProfileAliases variants { id name feature { id name } }
  evidenceCountsByStatus { acceptedCount submittedCount rejectedCount }`
const DISEASE_FIELDS = 'id name displayName doid diseaseUrl diseaseAliases link'
const THERAPY_FIELDS = 'id name ncitId therapyUrl therapyAliases link'

const EVIDENCE_FILTERS = {
  disease_name: ['diseaseName', 'String'],
  therapy_name: ['therapyName', 'String'],
  evidence_level: ['evidenceLevel', 'EvidenceLevel'],
  evidence_type: ['evidenceType', 'EvidenceType'],
  evidence_direction: ['evidenceDirection', 'EvidenceDirection'],
  significance: ['significance', 'EvidenceSignificance'],
  variant_origin: ['variantOrigin', 'VariantOrigin'],
  evidence_rating: ['evidenceRating', 'Int'],
  status: ['status', 'EvidenceStatusFilter'],
  molecular_profile_name: ['molecularProfileName', 'String'],
  molecular_profile_id: ['molecularProfileId', 'Int'],
  variant_id: ['variantId', 'Int'],
  disease_id: ['diseaseId', 'Int'],
  therapy_id: ['therapyId', 'Int'],
  phenotype_id: ['phenotypeId', 'Int'],
  source_id: ['sourceId', 'Int'],
  assertion_id: ['assertionId', 'Int'],
}
const ASSERTION_FILTERS = {
  disease_name: ['diseaseName', 'String'],
  therapy_name: ['therapyName', 'String'],
  assertion_type: ['assertionType', 'EvidenceType'],
  assertion_direction: ['assertionDirection', 'EvidenceDirection'],
  significance: ['significance', 'AssertionSignificance'],
  amp_level: ['ampLevel', 'AmpLevel'],
  status: ['status', 'EvidenceStatusFilter'],
  molecular_profile_name: ['molecularProfileName', 'String'],
  molecular_profile_id: ['molecularProfileId', 'Int'],
  variant_id: ['variantId', 'Int'],
  variant_name: ['variantName', 'String'],
  disease_id: ['diseaseId', 'Int'],
  therapy_id: ['therapyId', 'Int'],
  phenotype_id: ['phenotypeId', 'Int'],
  evidence_id: ['evidenceId', 'Int'],
  summary: ['summary', 'String'],
}
const ENUM_FILTERS = new Set([
  'evidence_level', 'evidence_type', 'evidence_direction', 'significance', 'variant_origin', 'status',
  'assertion_type', 'assertion_direction', 'amp_level',
])
const INT_FILTERS = new Set([
  'evidence_rating', 'molecular_profile_id', 'variant_id', 'disease_id', 'therapy_id',
  'phenotype_id', 'source_id', 'assertion_id', 'evidence_id',
])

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
  return getLimiter(test ? 'civic:test' : 'civic', { minIntervalMs: test ? 0 : 500 })
}

function civicLink(value) {
  if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')) return `https://civicdb.org${value}`
  return value
}

function clipText(value) {
  if (typeof value !== 'string' || value.length <= TEXT_MAX) return value
  return `${value.slice(0, TEXT_MAX - 1).trimEnd()}…`
}

function walk(value) {
  if (Array.isArray(value)) return value.map(walk)
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const [key, item] of Object.entries(value)) {
    if (key === 'link') out[key] = civicLink(item)
    else if (key === 'description' || key === 'summary') out[key] = clipText(item)
    else out[key] = walk(item)
  }
  return out
}

function positiveInt(value, name) {
  if (value == null || value === '') return null
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`${name} must be a positive integer`)
  return n
}

function pageCap(value) {
  if (value == null || value === '') return DEFAULT_PAGES
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad('max_pages must be a positive integer')
  if (n > MAX_PAGES) bad(`max_pages must be at most ${MAX_PAGES}`)
  return n
}

async function execute(deps, exec, query, variables) {
  const result = await pace(deps).run(() => client(deps)(API, {
    method: 'POST',
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': searchUserAgent(),
    },
    body: JSON.stringify({ query, variables: variables || {} }),
  }))
  if (!result.ok) {
    const paused = cooldownFailure('CIViC', result)
    if (paused) remote(paused)
    remote({ error: `CIViC API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  const payload = result.data
  if (!payload || typeof payload !== 'object') remote({ error: 'CIViC returned a non-JSON body' })
  if (payload.errors) remote({ error: `CIViC GraphQL error: ${JSON.stringify(payload.errors).slice(0, 300)}` })
  return payload.data || {}
}

async function paged(deps, exec, { field, decls, refs, variables, fields, maxPages, sort = false }) {
  const query = `query Paged($first: Int, $after: String${decls}) {
    conn: ${field}(first: $first, after: $after${refs}) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { ${fields} }
    }
  }`
  const records = []
  let after = null
  let total = null
  let pages = 0
  let truncated = false
  while (pages < maxPages) {
    const data = await execute(deps, exec, query, { ...variables, first: PAGE_SIZE, after })
    const conn = data.conn
    if (!conn || typeof conn.totalCount !== 'number' || !Array.isArray(conn.nodes)) {
      remote({ error: `CIViC ${field} returned no connection` })
    }
    total = conn.totalCount
    records.push(...conn.nodes.map(walk))
    pages += 1
    if (!conn.pageInfo?.hasNextPage) break
    if (pages >= maxPages) {
      truncated = true
      break
    }
    after = conn.pageInfo.endCursor
  }
  if (!truncated && records.length !== total) {
    remote({ error: `${field}: retrieved ${records.length} nodes but totalCount=${total}` })
  }
  if (sort) records.sort((a, b) => (a.id || 0) - (b.id || 0))
  return { total_count: total, pages_fetched: pages, truncated, records }
}

async function single(deps, exec, field, id, fields) {
  const query = `query Single($id: Int!) { node: ${field}(id: $id) { ${fields} } }`
  const data = await execute(deps, exec, query, { id })
  const record = data.node == null ? null : walk(data.node)
  return { query: { mode: field, id }, found: record != null, record }
}

function filterValue(key, value) {
  if (value == null || value === '') return undefined
  if (typeof value === 'string' && !value.trim()) bad(`${key} must be non-empty when provided`)
  if (INT_FILTERS.has(key)) return positiveInt(value, key)
  if (ENUM_FILTERS.has(key)) return String(value).trim().toUpperCase()
  return typeof value === 'string' ? value.trim() : value
}

function filtersFrom(args, allowed) {
  const filters = {}
  for (const key of Object.keys(allowed)) {
    const value = filterValue(key, args[key])
    if (value !== undefined && value !== null) filters[key] = value
  }
  return filters
}

async function filtered(deps, exec, { field, filters, allowed, fields, sortType, mode, maxPages }) {
  if (!Object.keys(filters).length) bad(`${mode} needs at least one filter; an empty search would walk the whole CIViC corpus`)
  const decls = []
  const refs = []
  const variables = {}
  for (const [key, value] of Object.entries(filters)) {
    const spec = allowed[key]
    if (!spec) bad(`unsupported filter ${key}`)
    const [gql, type] = spec
    const name = `f_${gql}`
    decls.push(`, $${name}: ${type}`)
    refs.push(`, ${gql}: $${name}`)
    variables[name] = value
  }
  decls.push(`, $sb: ${sortType}`)
  refs.push(', sortBy: $sb')
  variables.sb = { column: 'ID', direction: 'ASC' }
  const out = await paged(deps, exec, { field, decls: decls.join(''), refs: refs.join(''), variables, fields, maxPages })
  out.query = { mode, filters }
  return out
}

async function searchGenes(args, exec, deps) {
  const symbol = String(args.gene || '').trim()
  if (!symbol) bad('gene is required')
  const out = await paged(deps, exec, {
    field: 'genes',
    decls: ', $sym: [String!]',
    refs: ', entrezSymbols: $sym',
    variables: { sym: [symbol] },
    fields: GENE_FIELDS,
    maxPages: 1,
  })
  out.query = { mode: 'gene', entrez_symbol: symbol }
  return out
}

async function geneVariants(args, exec, deps) {
  const geneId = positiveInt(args.gene_id, 'gene_id')
  if (!geneId) bad('gene_id is required')
  const out = await paged(deps, exec, {
    field: 'variants',
    decls: ', $gid: Int',
    refs: ', geneId: $gid',
    variables: { gid: geneId },
    fields: VARIANT_FIELDS,
    maxPages: pageCap(args.max_pages),
    sort: true,
  })
  out.query = { mode: 'variants', gene_id: geneId }
  return out
}

async function searchVariants(args, exec, deps) {
  const variantId = positiveInt(args.variant_id, 'variant_id')
  if (variantId) return single(deps, exec, 'variant', variantId, VARIANT_FIELDS)
  const name = String(args.name || '').trim()
  if (!name) bad('variant needs a variant_id or a name')
  const geneId = positiveInt(args.gene_id, 'gene_id')
  let decls = ', $name: String'
  let refs = ', name: $name'
  const variables = { name }
  if (geneId) {
    decls += ', $gid: Int'
    refs += ', geneId: $gid'
    variables.gid = geneId
  }
  const out = await paged(deps, exec, {
    field: 'variants', decls, refs, variables, fields: VARIANT_FIELDS, maxPages: pageCap(args.max_pages), sort: true,
  })
  out.query = { mode: 'variant', name, gene_id: geneId }
  return out
}

function advise(result) {
  return {
    ...result,
    not_advice: 'CIViC records are not medical advice. Read significance together with evidenceDirection or assertionDirection. A SUBMITTED record is not accepted evidence.',
  }
}

export async function runCivic(args, exec, deps = {}) {
  try {
    const action = String(args.action || '').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const maxPages = pageCap(args.max_pages)
    const stamp = { source: 'civic', license: 'CC0-1.0', retrieved: new Date().toISOString().slice(0, 10) }
    if (action === 'gene') return { ...stamp, action, ...await searchGenes(args, exec, deps) }
    if (action === 'variants') return { ...stamp, action, ...await geneVariants(args, exec, deps) }
    if (action === 'variant') return { ...stamp, action, ...await searchVariants(args, exec, deps) }
    if (action === 'evidence') {
      const evidenceId = positiveInt(args.evidence_id, 'evidence_id')
      if (evidenceId) return { ...stamp, action, ...advise(await single(deps, exec, 'evidenceItem', evidenceId, EVIDENCE_FIELDS)) }
      const filters = filtersFrom(args, EVIDENCE_FILTERS)
      return { ...stamp, action, ...advise(await filtered(deps, exec, {
        field: 'evidenceItems', filters, allowed: EVIDENCE_FILTERS, fields: EVIDENCE_FIELDS,
        sortType: 'EvidenceSort', mode: 'evidence', maxPages,
      })) }
    }
    if (action === 'assertion') {
      const assertionId = positiveInt(args.assertion_id, 'assertion_id')
      if (assertionId) return { ...stamp, action, ...advise(await single(deps, exec, 'assertion', assertionId, ASSERTION_FIELDS)) }
      const filters = filtersFrom(args, ASSERTION_FILTERS)
      return { ...stamp, action, ...advise(await filtered(deps, exec, {
        field: 'assertions', filters, allowed: ASSERTION_FILTERS, fields: ASSERTION_FIELDS,
        sortType: 'AssertionSort', mode: 'assertion', maxPages,
      })) }
    }
    if (action === 'molecular_profile') {
      const id = positiveInt(args.molecular_profile_id, 'molecular_profile_id')
      if (id) return { ...stamp, action, ...await single(deps, exec, 'molecularProfile', id, PROFILE_FIELDS) }
      const name = String(args.name || '').trim()
      if (!name) bad('molecular_profile needs a molecular_profile_id or a name')
      const out = await paged(deps, exec, {
        field: 'molecularProfiles', decls: ', $name: String', refs: ', name: $name',
        variables: { name }, fields: PROFILE_FIELDS, maxPages, sort: true,
      })
      out.query = { mode: 'molecular_profile', name }
      return { ...stamp, action, ...out }
    }
    if (action === 'disease' || action === 'therapy') {
      const name = String(args.name || '').trim()
      if (!name) bad('name is required')
      const field = action === 'disease' ? 'diseases' : 'therapies'
      const out = await paged(deps, exec, {
        field, decls: ', $name: String', refs: ', name: $name', variables: { name },
        fields: action === 'disease' ? DISEASE_FIELDS : THERAPY_FIELDS, maxPages, sort: true,
      })
      out.query = { mode: action, name }
      return { ...stamp, action, ...out }
    }
    bad(`action must be one of ${ACTIONS.join(', ')}`)
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
  return { error: 'unhandled civic action' }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.found != null) {
    const label = value.record?.name || value.query?.id
    return [{ type: 'text', text: value.found ? `CIViC ${value.action}: ${label}` : `CIViC has no ${value.action} ${value.query?.id}` }]
  }
  const names = (value.records || []).slice(0, 6).map((row) => row.name || row.id).filter(Boolean)
  const more = value.truncated ? `; showing ${value.records.length} of ${value.total_count}` : ''
  return [{ type: 'text', text: `CIViC ${value.action}: ${value.total_count ?? 0}${more}${names.length ? ` (${names.join(', ')})` : ''}` }]
}

export const name = 'academic-harness-civic'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'civic',
    description: [
      'Look up curated cancer-variant evidence in CIViC (CC0). Not medical advice, and not germline or ClinGen classifications.',
      'action=gene takes a HUGO symbol and returns the CIViC gene id. action=variants lists every variant for that gene_id. A variant record includes singleVariantMolecularProfileId.',
      'action=variant fetches one variant_id, or searches name (optionally within gene_id).',
      'action=evidence searches evidence items. Pass at least one filter, usually molecular_profile_id or disease_name or therapy_name, and status=ACCEPTED unless you mean to see submitted records. evidence_id fetches one EID. Read evidenceDirection with significance.',
      'action=assertion is the same shape for AMP-tier assertions. assertion_id fetches one AID. SUBMITTED is not accepted evidence.',
      'action=molecular_profile, disease, and therapy turn a name into an id, or fetch a molecular_profile_id.',
      'An empty evidence or assertion search is refused. max_pages defaults to 2 and stops at 10; total_count says when more pages exist. Cohort frequency for the same variant is cbioportal. Papers are pubmed_search. Trials are clinicaltrials.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, required: true, description: 'gene, variants, variant, evidence, assertion, molecular_profile, disease, or therapy.' },
      gene: { type: 'string', description: 'gene: exact HUGO symbol, such as BRAF or EGFR.' },
      gene_id: { type: 'number', description: 'variants: CIViC gene id. variant: optional limit for a name search.' },
      name: { type: 'string', description: 'variant, molecular_profile, disease, or therapy: name or substring.' },
      variant_id: { type: 'number', description: 'variant: one CIViC variant id. Also an evidence or assertion filter.' },
      evidence_id: { type: 'number', description: 'evidence: one evidence item id (the number in EID4471). Also an assertion filter.' },
      assertion_id: { type: 'number', description: 'assertion: one assertion id (the number in AID13). Also an evidence filter.' },
      molecular_profile_id: { type: 'number', description: 'molecular_profile lookup, or an evidence/assertion filter. Use the variant singleVariantMolecularProfileId.' },
      disease_name: { type: 'string', description: 'evidence/assertion filter: disease name substring.' },
      therapy_name: { type: 'string', description: 'evidence/assertion filter: therapy name substring.' },
      disease_id: { type: 'number', description: 'evidence/assertion filter.' },
      therapy_id: { type: 'number', description: 'evidence/assertion filter.' },
      molecular_profile_name: { type: 'string', description: 'evidence/assertion filter.' },
      variant_name: { type: 'string', description: 'assertion filter.' },
      evidence_type: { type: 'string', description: 'PREDICTIVE, PROGNOSTIC, DIAGNOSTIC, PREDISPOSING, ONCOGENIC, or FUNCTIONAL.' },
      assertion_type: { type: 'string', description: 'PREDICTIVE, PROGNOSTIC, DIAGNOSTIC, PREDISPOSING, or ONCOGENIC.' },
      evidence_direction: { type: 'string', description: 'SUPPORTS or DOES_NOT_SUPPORT.' },
      assertion_direction: { type: 'string', description: 'SUPPORTS or DOES_NOT_SUPPORT.' },
      significance: { type: 'string', description: 'CIViC significance, such as SENSITIVITYRESPONSE or RESISTANCE.' },
      evidence_level: { type: 'string', description: 'A, B, C, D, or E.' },
      evidence_rating: { type: 'number', description: 'evidence filter.' },
      variant_origin: { type: 'string', description: 'Such as SOMATIC or RARE_GERMLINE.' },
      amp_level: { type: 'string', description: 'assertion filter, such as TIER_I_LEVEL_A.' },
      status: { type: 'string', description: 'ACCEPTED, SUBMITTED, REJECTED, or ALL. Prefer ACCEPTED.' },
      phenotype_id: { type: 'number', description: 'evidence/assertion filter.' },
      source_id: { type: 'number', description: 'evidence filter.' },
      summary: { type: 'string', description: 'assertion filter: summary substring.' },
      max_pages: { type: 'number', description: 'Pages of 100 records. Default 2, maximum 10. total_count and truncated say when more exist.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runCivic(args, exec)
    },
    presentCall(args) {
      const subject = args.gene || args.name || args.evidence_id || args.assertion_id || args.variant_id || args.molecular_profile_id || ''
      return { card: 'generic', title: `CIViC ${args.action || ''}: ${subject}`.trim(), kind: 'search' }
    },
  }))
}
