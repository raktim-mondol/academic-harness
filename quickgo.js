/**
 * QuickGO: Gene Ontology annotations for one UniProt protein.
 *
 * Keyless JSON at www.ebi.ac.uk/QuickGO. A page of annotations is a sample.
 * numberOfHits is the total. An annotation is a curated or electronic GO
 * statement, not a new experimental result. Data are CC BY 4.0.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/QuickGO/services'
const ASPECTS = {
  biological_process: 'biological_process',
  molecular_function: 'molecular_function',
  cellular_component: 'cellular_component',
  p: 'biological_process',
  f: 'molecular_function',
  c: 'cellular_component',
}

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
  return getLimiter(test ? 'quickgo:test' : 'quickgo', { minIntervalMs: test ? 0 : 250 })
}

function capInt(value, name, fallback, max) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`${name} must be a positive integer`)
  if (n > max) bad(`${name} must be at most ${max}`)
  return n
}

async function get(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    if (result.error === 'aborted') remote({ error: 'request cancelled' })
    if (result.status === 404) return { url, data: null, missing: true }
    remote({ error: `QuickGO API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  return { url, data: result.data, missing: false }
}

export async function runQuickGo(args, exec, deps = {}) {
  try {
    const raw = String(args.accession || '').trim()
    if (!raw) bad('accession is required')
    const accession = raw.replace(/^UniProtKB:/i, '').toUpperCase()
    if (!/^[A-Z0-9]{6,10}(?:-\d+)?$/.test(accession)) bad('accession must be a UniProt accession, such as P04637. A gene symbol is not an accession.')
    const aspectKey = String(args.aspect || '').trim().toLowerCase()
    const aspect = aspectKey ? ASPECTS[aspectKey] : null
    if (aspectKey && !aspect) bad('aspect must be biological_process, molecular_function, cellular_component, or P, F, C')
    const limit = capInt(args.max_records, 'max_records', 10, 25)
    const params = new URLSearchParams({ geneProductId: `UniProtKB:${accession}`, limit: String(limit) })
    if (aspect) params.set('aspect', aspect)
    const page = await get(deps, exec, `${API}/annotation/search?${params}`)
    const rows = page.data?.results || []
    const ids = [...new Set(rows.map((row) => row.goId).filter(Boolean))]
    let names = {}
    if (ids.length) {
      const terms = await get(deps, exec, `${API}/ontology/go/terms/${ids.map(encodeURIComponent).join(',')}`)
      const list = terms.data?.results || terms.data || []
      if (Array.isArray(list)) {
        names = Object.fromEntries(list.map((term) => [term.id || term.goId, term.name]))
      }
    }
    return {
      source: 'quickgo',
      license: 'CC BY 4.0',
      retrieved: new Date().toISOString().slice(0, 10),
      accession,
      aspect: aspect || null,
      count: page.data?.numberOfHits ?? rows.length,
      truncated: (page.data?.numberOfHits ?? rows.length) > rows.length,
      records: rows.map((row) => ({
        go_id: row.goId || null,
        go_name: row.goName || names[row.goId] || null,
        aspect: row.goAspect || null,
        evidence: row.goEvidence || row.evidenceCode || null,
        qualifier: row.qualifier || null,
        symbol: row.symbol || null,
        reference: row.reference || null,
      })),
      note: 'This page is not the full annotation set when truncated is true. An IEA evidence code is electronic, not a direct experiment. An annotation is not medical advice.',
      source_url: page.url,
    }
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  return [{ type: 'text', text: `QuickGO ${value.accession}: ${value.records?.length || 0} of ${value.count ?? 0} annotations` }]
}

export const name = 'academic-harness-quickgo'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'quickgo',
    description: [
      'Read Gene Ontology annotations for one UniProt protein from QuickGO.',
      'Pass a UniProt accession. A gene symbol is refused. aspect may be biological_process, molecular_function, cellular_component, or P, F, C.',
      'count is the total. The records are one page. IEA evidence is electronic. Cite QuickGO. Data are CC BY 4.0.',
    ].join(' '),
    parameters: {
      accession: { type: 'string', required: true, description: 'UniProt accession, such as P04637.' },
      aspect: { type: 'string', description: 'Optional GO aspect: biological_process, molecular_function, cellular_component, P, F, or C.' },
      max_records: { type: 'number', description: 'Annotations to return, at most 25. Default 10.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runQuickGo(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `QuickGO: ${args.accession || ''}`.trim(), kind: 'search' }
    },
  }))
}
