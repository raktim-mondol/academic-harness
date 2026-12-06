/**
 * EBI Ontology Lookup Service (OLS4): find a term, then read that term.
 *
 * Keyless JSON at www.ebi.ac.uk/ols4/api. An OLS id uses a colon
 * (MONDO:0005105). Open Targets uses the same id with an underscore.
 * A search hit is a term, not evidence that a gene is associated with it.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/ols4/api'
const ACTIONS = ['search', 'term']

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
  return getLimiter(test ? 'ols:test' : 'ols', { minIntervalMs: test ? 0 : 250 })
}

function capInt(value, name, fallback, max) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`${name} must be a positive integer`)
  if (n > max) bad(`${name} must be at most ${max}`)
  return n
}

function clip(text, max = 240) {
  if (text == null) return null
  const value = Array.isArray(text) ? text[0] : text
  const flat = String(value).replace(/\s+/g, ' ').trim()
  if (!flat) return null
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

async function get(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    if (result.error === 'aborted') remote({ error: 'request cancelled' })
    if (result.status === 404) return { url, data: null, missing: true }
    remote({ error: `OLS API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  return { url, data: result.data, missing: false }
}

function stamp(extra) {
  return {
    source: 'ols',
    license: 'CC BY 4.0',
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

function termOf(row) {
  return {
    label: row.label || null,
    obo_id: row.obo_id || row.oboId || null,
    short_form: row.short_form || row.shortForm || null,
    ontology: row.ontology_name || row.ontologyName || row.ontology_prefix || null,
    description: clip(row.description),
    iri: row.iri || null,
  }
}

export async function runOls(args, exec, deps = {}) {
  try {
    const action = String(args.action || '').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'search') {
      const query = String(args.query || '').trim()
      if (!query) bad('query is required')
      const rows = capInt(args.max_records, 'max_records', 8, 25)
      const ontology = String(args.ontology || '').trim().toLowerCase()
      const exact = args.exact === true ? 'true' : null
      const params = new URLSearchParams({ q: query, rows: String(rows) })
      if (ontology) params.set('ontology', ontology)
      if (exact) params.set('exact', exact)
      const page = await get(deps, exec, `${API}/search?${params}`)
      const hits = page.data?.response?.docs || []
      return stamp({
        action,
        query,
        ontology: ontology || null,
        total: page.data?.response?.numFound ?? hits.length,
        hits: hits.map(termOf),
        note: 'obo_id uses a colon. Open Targets wants the same id with an underscore, such as MONDO_0005105.',
        source_url: page.url,
      })
    }
    const ontology = String(args.ontology || '').trim().toLowerCase()
    if (!/^[a-z0-9]+$/.test(ontology)) bad('ontology is required, such as mondo or efo')
    let obo = String(args.obo_id || '').trim()
    if (!obo) bad('obo_id is required, such as MONDO:0005105')
    if (/^[A-Za-z]+_\d+$/.test(obo)) obo = obo.replace('_', ':')
    if (!/^[A-Za-z]+:\d+$/.test(obo)) bad('obo_id must look like MONDO:0005105')
    const page = await get(deps, exec, `${API}/ontologies/${encodeURIComponent(ontology)}/terms?obo_id=${encodeURIComponent(obo)}`)
    const terms = page.data?._embedded?.terms || page.data?.response?.docs || (page.data?.obo_id ? [page.data] : [])
    const term = terms[0] || null
    return stamp({
      action,
      ontology,
      obo_id: obo,
      found: Boolean(term),
      record: term ? termOf(term) : null,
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
  if (value.action === 'term') return [{ type: 'text', text: value.found ? `${value.record.obo_id}: ${value.record.label}` : `${value.obo_id}: not found` }]
  const lines = (value.hits || []).slice(0, 6).map((hit) => `${hit.obo_id || hit.short_form}: ${hit.label}`)
  return [{ type: 'text', text: [`OLS: ${value.total} term(s)`, ...lines].join('\n') }]
}

export const name = 'academic-harness-ols'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'ols',
    description: [
      'Look up a term in the EBI Ontology Lookup Service.',
      'action=search takes a name and an optional ontology prefix such as mondo, efo, or go.',
      'action=term reads one ontology and one obo id. A colon (MONDO:0005105) and an underscore (MONDO_0005105) are both accepted. The result uses the colon form.',
      'Pass short_form with an underscore to Open Targets. Cite OLS. Data are CC BY 4.0.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, required: true, description: 'search or term.' },
      query: { type: 'string', description: 'search: the term name, such as melanoma.' },
      ontology: { type: 'string', description: 'Ontology prefix, such as mondo, efo, cl, or go. Required for term.' },
      obo_id: { type: 'string', description: 'term: MONDO:0005105 or MONDO_0005105.' },
      exact: { type: 'boolean', description: 'search: require an exact label match.' },
      max_records: { type: 'number', description: 'search: hits to return, at most 25.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runOls(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `OLS ${args.action || ''}: ${args.query || args.obo_id || ''}`.trim(), kind: 'search' }
    },
  }))
}
