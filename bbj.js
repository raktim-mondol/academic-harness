/**
 * BioBank Japan PheWeb: phenotype associations for one variant.
 *
 * Keyless JSON at pheweb.jp. A Japanese-biobank association is not a gnomAD
 * frequency and not a FinnGen result. It is not a clinical classification.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://pheweb.jp'
const ACTIONS = ['variant', 'phenotypes']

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
  return getLimiter(test ? 'bbj:test' : 'bbj', { minIntervalMs: test ? 0 : 300 })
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
    remote({ error: `BioBank Japan API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  return { url, data: result.data, missing: false }
}

export async function runBbj(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'variant').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const maxRecords = capInt(args.max_records, 15, 40)
    if (action === 'phenotypes') {
      const query = String(args.query || '').trim()
      if (!query) bad('query is required')
      const page = await get(deps, exec, `${API}/api/autocomplete?query=${encodeURIComponent(query)}`)
      const rows = Array.isArray(page.data) ? page.data : []
      return {
        source: 'bbj', retrieved: new Date().toISOString().slice(0, 10), action, query,
        count: rows.length,
        phenotypes: rows.slice(0, maxRecords).map((row) => ({
          pheno: row.pheno || row.phenocode || null,
          name: row.display || row.phenostring || null,
        })),
        source_url: page.url,
      }
    }
    const variant = String(args.variant || '').trim().replace(/^chr/i, '')
    if (!/^(?:\d+|X|Y|M)-\d+-[ACGT]+-[ACGT]+$/i.test(variant)) bad('variant must look like 10-112998590-C-T')
    const page = await get(deps, exec, `${API}/api/variant/${encodeURIComponent(variant)}`)
    const rows = Array.isArray(page.data) ? page.data : page.data?.phenos || page.data?.assocs || []
    return {
      source: 'bbj', retrieved: new Date().toISOString().slice(0, 10), action, variant,
      found: !page.missing,
      count: rows.length,
      truncated: rows.length > maxRecords,
      associations: rows.slice(0, maxRecords).map((row) => ({
        pheno: row.pheno || row.phenocode || null,
        name: row.phenostring || row.pheno_name || null,
        p_value: row.pval ?? row.p_value ?? null,
        beta: row.beta ?? null,
      })),
      note: 'A BioBank Japan association is not a gnomAD frequency, not a FinnGen result, and not a clinical classification.',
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
  return [{ type: 'text', text: `BioBank Japan ${value.action}: ${value.count ?? 0}` }]
}

export const name = 'academic-harness-bbj'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'bbj',
    description: [
      'Look up BioBank Japan phenotype associations. action=variant takes chrom-pos-ref-alt. action=phenotypes autocompletes a phenotype name.',
      'A result is a Japanese-biobank association. It is not a gnomAD frequency, not a FinnGen result, and not a clinical classification.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'variant (default) or phenotypes.' },
      variant: { type: 'string', description: 'variant: 10-112998590-C-T.' },
      query: { type: 'string', description: 'phenotypes: text to autocomplete.' },
      max_records: { type: 'number', description: 'How many rows to return, at most 40.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runBbj(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `BioBank Japan ${args.action || 'variant'}: ${args.variant || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
