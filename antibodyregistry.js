/**
 * Antibody Registry: search antibodies and read one RRID record.
 *
 * Keyless JSON at www.antibodyregistry.org. An RRID identifies a catalog
 * antibody. It does not show that the antibody worked in an experiment.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.antibodyregistry.org/api'
const ACTIONS = ['search', 'get']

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
  return getLimiter(test ? 'antibodyregistry:test' : 'antibodyregistry', { minIntervalMs: test ? 0 : 300 })
}

function capInt(value, name, fallback, max) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`${name} must be a positive integer`)
  if (n > max) bad(`${name} must be at most ${max}`)
  return n
}

function clip(text, max = 300) {
  if (text == null) return null
  const value = String(text).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  if (!value) return null
  return value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value
}

async function getJson(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    if (result.error === 'aborted') remote({ error: 'request cancelled' })
    if (result.status === 404) return { url, data: null, missing: true }
    remote({ error: `Antibody Registry API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  return { url, data: result.data, missing: false }
}

function recordOf(row) {
  return {
    ab_id: row.abId || null,
    rrid: row.abId ? `RRID:${row.abId}` : null,
    name: row.abName || null,
    target: row.abTarget || null,
    catalog_number: row.catalogNum || null,
    vendor: row.vendorName || null,
    clonality: row.clonality || null,
    uniprot_id: row.uniprotId || row.abTargetUniprotId || null,
    url: row.url || null,
    status: row.status || null,
    comments: clip(row.comments),
  }
}

function stamp(extra) {
  return {
    source: 'antibodyregistry',
    license: 'Antibody Registry records. Cite the RRID.',
    retrieved: new Date().toISOString().slice(0, 10),
    note: 'An RRID identifies a catalog antibody. It does not show that the antibody worked in a particular experiment.',
    ...extra,
  }
}

export async function runAntibodyRegistry(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'get') {
      let id = String(args.ab_id || '').trim()
      id = id.replace(/^RRID:/i, '')
      if (!/^AB_\d+$/i.test(id)) bad('ab_id must look like AB_123456 or RRID:AB_123456')
      id = `AB_${id.split('_')[1]}`
      const page = await getJson(deps, exec, `${API}/antibodies/${encodeURIComponent(id)}`)
      const row = page.data?.abId ? page.data : page.data?.item || page.data
      return stamp({
        action,
        ab_id: id,
        found: !page.missing && Boolean(row?.abId),
        record: row?.abId ? recordOf(row) : null,
        source_url: page.url,
      })
    }
    const query = String(args.query || '').trim()
    if (!query) bad('query is required')
    const size = capInt(args.max_records, 'max_records', 10, 25)
    const pageNo = capInt(args.page, 'page', 1, 100)
    const vendor = String(args.vendor || '').trim().toLowerCase()
    const url = `${API}/fts-antibodies?q=${encodeURIComponent(query)}&page=${pageNo}&size=${size}`
    const page = await getJson(deps, exec, url)
    let items = page.data?.items || []
    if (vendor) items = items.filter((row) => String(row.vendorName || '').toLowerCase().includes(vendor))
    return stamp({
      action,
      query,
      page: page.data?.page ?? pageNo,
      total: page.data?.totalElements ?? items.length,
      records: items.map(recordOf),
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
  if (value.action === 'get') return [{ type: 'text', text: value.found ? `${value.record.rrid}: ${value.record.name || value.record.target || ''}` : `${value.ab_id}: not found` }]
  return [{ type: 'text', text: `Antibody Registry: ${value.total} record(s), showing ${value.records?.length || 0}` }]
}

export const name = 'academic-harness-antibodyregistry'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'antibodyregistry',
    description: [
      'Look up an antibody in the Antibody Registry.',
      'action=search takes a target, catalog number, or name. page starts at 1. vendor filters the returned page.',
      'action=get reads one id, AB_123456 or RRID:AB_123456.',
      'Cite the RRID. The record identifies a catalog item. It does not show that the antibody worked in an experiment.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default) or get.' },
      query: { type: 'string', description: 'search: a target, catalog number, or antibody name.' },
      vendor: { type: 'string', description: 'search: keep rows whose vendor name contains this text.' },
      page: { type: 'number', description: 'search: page number. The first page is 1.' },
      max_records: { type: 'number', description: 'search: page size, at most 25.' },
      ab_id: { type: 'string', description: 'get: AB_123456 or RRID:AB_123456.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runAntibodyRegistry(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `Antibody Registry ${args.action || 'search'}: ${args.ab_id || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
