/**
 * InterPro: domains and families on a UniProt protein, and one InterPro entry.
 *
 * Keyless JSON at www.ebi.ac.uk/interpro/api. A domain hit is a signature
 * match on that protein. It is not a structure and not a function proof.
 * Data are CC BY 4.0.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/interpro/api'
const ACTIONS = ['protein', 'entry', 'search']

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
  return getLimiter(test ? 'interpro:test' : 'interpro', { minIntervalMs: test ? 0 : 300 })
}

function capInt(value, name, fallback, max) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`${name} must be a positive integer`)
  if (n > max) bad(`${name} must be at most ${max}`)
  return n
}

function fragments(locations) {
  const out = []
  for (const block of locations || []) {
    for (const fragment of block.fragments || []) {
      if (fragment.start == null) continue
      out.push({ start: fragment.start, end: fragment.end ?? null })
    }
  }
  return out.slice(0, 8)
}

async function get(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    if (result.error === 'aborted') remote({ error: 'request cancelled' })
    if (result.status === 404) return { url, data: null, missing: true }
    if (result.status === 400) remote({ error: `InterPro rejected the request${result.detail ? `: ${result.detail}` : ''}` })
    remote({ error: `InterPro API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  return { url, data: result.data, missing: false }
}

function stamp(extra) {
  return {
    source: 'interpro',
    license: 'CC BY 4.0',
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

function entryOf(metadata) {
  if (!metadata) return null
  return {
    accession: metadata.accession || null,
    name: metadata.name || null,
    type: metadata.type || null,
    source_database: metadata.source_database || null,
    go_terms: (metadata.go_terms || []).slice(0, 8).map((term) => ({
      id: term.identifier || null,
      name: term.name || null,
    })),
  }
}

export async function runInterPro(args, exec, deps = {}) {
  try {
    const action = String(args.action || '').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'protein') {
      const accession = String(args.accession || '').trim().toUpperCase()
      if (!/^[A-Z0-9]{6,10}(?:-\d+)?$/.test(accession)) bad('accession must be a UniProt accession, such as P04637')
      const size = capInt(args.max_records, 'max_records', 15, 40)
      const page = await get(deps, exec, `${API}/entry/interpro/protein/uniprot/${encodeURIComponent(accession)}/?page_size=${size}`)
      const rows = page.data?.results || []
      return stamp({
        action,
        accession,
        count: page.data?.count ?? rows.length,
        truncated: (page.data?.count ?? rows.length) > rows.length || Boolean(page.data?.next),
        records: rows.map((row) => ({
          ...entryOf(row.metadata),
          protein_length: row.proteins?.[0]?.protein_length ?? null,
          locations: fragments(row.proteins?.[0]?.entry_protein_locations),
        })),
        note: 'A match is a signature on this protein. It does not by itself prove the function named on the entry.',
        source_url: page.url,
      })
    }
    if (action === 'entry') {
      const accession = String(args.accession || '').trim().toUpperCase()
      if (!/^IPR\d{6}$/.test(accession)) bad('accession must be an InterPro id, such as IPR002117')
      const page = await get(deps, exec, `${API}/entry/interpro/${accession}/`)
      const metadata = page.data?.metadata || page.data
      return stamp({
        action,
        accession,
        found: !page.missing && Boolean(metadata?.accession),
        record: page.missing ? null : entryOf(metadata),
        source_url: page.url,
      })
    }
    const query = String(args.query || '').trim()
    if (!query) bad('query is required')
    const size = capInt(args.max_records, 'max_records', 10, 25)
    const page = await get(deps, exec, `${API}/entry/interpro/?search=${encodeURIComponent(query)}&page_size=${size}`)
    const rows = page.data?.results || []
    return stamp({
      action,
      query,
      count: page.data?.count ?? rows.length,
      truncated: Boolean(page.data?.next) || (page.data?.count ?? rows.length) > rows.length,
      records: rows.map((row) => entryOf(row.metadata || row)),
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
  if (value.action === 'entry') return [{ type: 'text', text: value.found ? `${value.record.accession}: ${value.record.name}` : `${value.accession}: not found` }]
  const lines = (value.records || []).slice(0, 6).map((row) => `${row.accession || ''} ${row.name || ''}`.trim())
  return [{ type: 'text', text: [`InterPro ${value.action}: ${value.count ?? lines.length}`, ...lines].join('\n') }]
}

export const name = 'academic-harness-interpro'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'interpro',
    description: [
      'Look up InterPro domains and families.',
      'action=protein takes a UniProt accession and lists the InterPro entries that match it, with start and end on the protein.',
      'action=entry reads one IPR accession. action=search finds entries by name.',
      'A match is a signature, not a structure and not proof of the function named on the entry. Cite InterPro. Data are CC BY 4.0.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, required: true, description: 'protein, entry, or search.' },
      accession: { type: 'string', description: 'protein: a UniProt accession. entry: an IPR id.' },
      query: { type: 'string', description: 'search: an entry name, such as kinase.' },
      max_records: { type: 'number', description: 'How many entries to return. protein up to 40, search up to 25.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runInterPro(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `InterPro ${args.action || ''}: ${args.accession || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
