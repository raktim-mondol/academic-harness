/**
 * FinnGen r12: phenotype associations for one variant or one gene.
 *
 * Keyless JSON at r12.finngen.fi. A beta and a p-value are a FinnGen
 * association. They are not a gnomAD frequency and not a clinical
 * classification.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://r12.finngen.fi/api'
const ACTIONS = ['variant', 'gene', 'phenotypes']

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
  return getLimiter(test ? 'finngen:test' : 'finngen', { minIntervalMs: test ? 0 : 300 })
}

function capInt(value, fallback, max) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`max_records must be from 1 to ${max}`)
  return n
}

async function get(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    if (result.status === 404) return { url, data: null, missing: true }
    remote({ error: `FinnGen API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  return { url, data: result.data, missing: false }
}

function phenoRows(data) {
  const rows = Array.isArray(data) ? data : data?.phenos || data?.results || data?.assocs || []
  return rows.map((row) => ({
    pheno: row.pheno || row.phenocode || null,
    name: row.phenostring || row.pheno_name || row.display || null,
    p_value: row.pval ?? row.p_value ?? null,
    beta: row.beta ?? null,
    category: row.category || null,
  }))
}

export async function runFinngen(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'variant').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const maxRecords = capInt(args.max_records, 15, 40)
    if (action === 'phenotypes') {
      const query = String(args.query || '').trim()
      if (!query) bad('query is required')
      const page = await get(deps, exec, `${API}/autocomplete?query=${encodeURIComponent(query)}`)
      const rows = Array.isArray(page.data) ? page.data : []
      return {
        source: 'finngen', release: 'r12', retrieved: new Date().toISOString().slice(0, 10), action, query,
        count: rows.length,
        phenotypes: rows.slice(0, maxRecords).map((row) => ({ pheno: row.pheno || null, name: row.display || null })),
        source_url: page.url,
      }
    }
    if (action === 'gene') {
      const gene = String(args.gene || '').trim()
      if (!/^[A-Za-z0-9-]{2,20}$/.test(gene)) bad('gene must be a gene symbol')
      const page = await get(deps, exec, `${API}/gene_phenos/${encodeURIComponent(gene)}`)
      const rows = phenoRows(page.data)
      return {
        source: 'finngen', release: 'r12', retrieved: new Date().toISOString().slice(0, 10), action, gene,
        found: !page.missing,
        count: rows.length,
        truncated: rows.length > maxRecords,
        associations: rows.slice(0, maxRecords),
        note: 'A FinnGen association is not a gnomAD allele frequency and not a clinical classification.',
        source_url: page.url,
      }
    }
    const variant = String(args.variant || '').trim()
    if (!/^(?:chr)?(?:\d+|X|Y|M)-\d+-[ACGT]+-[ACGT]+$/i.test(variant)) bad('variant must look like 10-112998590-C-T')
    const page = await get(deps, exec, `${API}/variant/${encodeURIComponent(variant.replace(/^chr/i, ''))}`)
    const rows = phenoRows(page.data)
    return {
      source: 'finngen', release: 'r12', retrieved: new Date().toISOString().slice(0, 10), action, variant,
      found: !page.missing,
      count: rows.length,
      truncated: rows.length > maxRecords,
      associations: rows.slice(0, maxRecords),
      note: 'A FinnGen association is not a gnomAD allele frequency and not a clinical classification.',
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
  return [{ type: 'text', text: `FinnGen r12 ${value.action}: ${value.count ?? 0}` }]
}

export const name = 'academic-harness-finngen'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'finngen',
    description: [
      'Look up FinnGen release 12 associations. action=variant takes chrom-pos-ref-alt. action=gene takes a symbol. action=phenotypes autocompletes a phenotype name.',
      'A beta and a p-value are a FinnGen association. They are not a gnomAD frequency and not a clinical classification.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'variant (default), gene, or phenotypes.' },
      variant: { type: 'string', description: 'variant: 10-112998590-C-T.' },
      gene: { type: 'string', description: 'gene: a gene symbol.' },
      query: { type: 'string', description: 'phenotypes: text to autocomplete.' },
      max_records: { type: 'number', description: 'How many rows to return, at most 40.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runFinngen(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `FinnGen ${args.action || 'variant'}: ${args.variant || args.gene || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
