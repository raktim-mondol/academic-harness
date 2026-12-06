/**
 * JASPAR: transcription-factor binding profiles as position frequency matrices.
 *
 * Keyless JSON at jaspar.elixir.no. A matrix is a count profile, not evidence
 * that the factor binds a particular genomic site. Data are CC BY 4.0.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://jaspar.elixir.no/api/v1'
const ACTIONS = ['search', 'matrix']
const MATRIX_ID = /^[A-Z]{2}\d+\.\d+$/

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
  return getLimiter(test ? 'jaspar:test' : 'jaspar', { minIntervalMs: test ? 0 : 250 })
}

function optional(value) {
  if (value == null || value === '') return null
  const text = String(value).trim()
  return text || null
}

function capInt(value, name, fallback, max) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`${name} must be a positive integer`)
  if (n > max) bad(`${name} must be at most ${max}`)
  return n
}

function consensus(pfm) {
  const letters = ['A', 'C', 'G', 'T']
  const length = pfm?.A?.length || 0
  let text = ''
  for (let i = 0; i < Math.min(length, 40); i += 1) {
    let best = 'N'
    let score = -1
    for (const letter of letters) {
      const value = Number(pfm[letter]?.[i] ?? 0)
      if (value > score) {
        score = value
        best = letter
      }
    }
    text += best
  }
  return { consensus: text || null, length, truncated: length > 40 }
}

async function get(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    if (result.error === 'aborted') remote({ error: 'request cancelled' })
    if (result.status === 404) return { url, data: null, missing: true }
    remote({ error: `JASPAR API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  return { url, data: result.data, missing: false }
}

function stamp(extra) {
  return {
    source: 'jaspar',
    license: 'CC BY 4.0',
    retrieved: new Date().toISOString().slice(0, 10),
    note: 'A matrix is a count profile. It does not by itself show that the factor binds a genomic site.',
    ...extra,
  }
}

function summary(row) {
  return {
    matrix_id: row.matrix_id || null,
    base_id: row.base_id || null,
    version: row.version ?? null,
    name: row.name || null,
    collection: row.collection || null,
  }
}

export async function runJaspar(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'matrix') {
      const matrixId = String(args.matrix_id || '').trim().toUpperCase()
      if (!MATRIX_ID.test(matrixId)) bad('matrix_id must be a versioned id, such as MA0139.1. A base id such as MA0139 is not enough.')
      const page = await get(deps, exec, `${API}/matrix/${matrixId}/`)
      const row = page.data
      const profile = consensus(row?.pfm)
      return stamp({
        action,
        matrix_id: matrixId,
        found: !page.missing && Boolean(row?.matrix_id),
        record: row?.matrix_id ? {
          ...summary(row),
          tax_group: row.tax_group || null,
          species: (row.species || []).slice(0, 8).map((item) => ({ tax_id: item.tax_id ?? null, name: item.name || null })),
          class: Array.isArray(row.class) ? row.class[0] : row.class || null,
          family: Array.isArray(row.family) ? row.family[0] : row.family || null,
          uniprot_ids: (row.uniprot_ids || []).slice(0, 8),
          pubmed_ids: (row.pubmed_ids || []).slice(0, 8),
          ...profile,
        } : null,
        source_url: page.url,
      })
    }
    const name = optional(args.name)
    const search = optional(args.query)
    const collection = optional(args.collection)
    const taxGroup = optional(args.tax_group)
    const taxId = args.tax_id == null || args.tax_id === '' ? null : capInt(args.tax_id, 'tax_id', 9606, 10000000)
    if (!name && !search && !collection && !taxGroup && taxId == null) bad('search needs a name, query, collection, tax_group, or tax_id')
    const size = capInt(args.max_records, 'max_records', 10, 25)
    const params = new URLSearchParams({ page_size: String(size), version: optional(args.version) || 'latest' })
    if (name) params.set('name', name)
    if (search) params.set('search', search)
    if (collection) params.set('collection', collection)
    if (taxGroup) params.set('tax_group', taxGroup)
    if (taxId != null) params.set('tax_id', String(taxId))
    const page = await get(deps, exec, `${API}/matrix/?${params}`)
    const rows = page.data?.results || []
    return stamp({
      action,
      count: page.data?.count ?? rows.length,
      truncated: (page.data?.count ?? rows.length) > rows.length || Boolean(page.data?.next),
      records: rows.map(summary),
      source_url: page.url,
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'matrix') {
    return [{ type: 'text', text: value.found ? `${value.record.matrix_id} ${value.record.name}: ${value.record.consensus || 'no consensus'}` : `${value.matrix_id}: not found` }]
  }
  const lines = (value.records || []).slice(0, 6).map((row) => `${row.matrix_id} ${row.name}`)
  return [{ type: 'text', text: [`JASPAR: ${value.count} matrix(es)`, ...lines].join('\n') }]
}

export const name = 'academic-harness-jaspar'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'jaspar',
    description: [
      'Look up JASPAR transcription-factor binding profiles.',
      'action=search filters by name, query, collection (CORE is the curated set), tax_group such as vertebrates, or an NCBI tax_id. version defaults to latest.',
      'action=matrix reads one versioned id such as MA0139.1 and returns a consensus built from the position frequency matrix. A base id without a version is refused.',
      'A matrix is not a genomic binding site. Sites are unibind. Cite JASPAR. Data are CC BY 4.0.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default) or matrix.' },
      name: { type: 'string', description: 'search: exact factor name, such as CTCF.' },
      query: { type: 'string', description: 'search: free text, such as Hox.' },
      collection: { type: 'string', description: 'search: collection, such as CORE.' },
      tax_group: { type: 'string', description: 'search: taxonomic group, such as vertebrates.' },
      tax_id: { type: 'number', description: 'search: NCBI taxon id, such as 9606 for human.' },
      version: { type: 'string', description: 'search: latest (default) or another release label.' },
      matrix_id: { type: 'string', description: 'matrix: a versioned id, such as MA0139.1.' },
      max_records: { type: 'number', description: 'search: rows to return, at most 25.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runJaspar(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `JASPAR ${args.action || 'search'}: ${args.matrix_id || args.name || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
