/**
 * GWAS Catalog: associations, one study, and one variant.
 *
 * Keyless JSON at www.ebi.ac.uk/gwas. An association is a published
 * statistical result. It is not a causal proof and not a clinical
 * classification. Summary statistics files are not downloaded.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/gwas/rest/api/v2'
const ACTIONS = ['associations', 'study', 'variant', 'traits']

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
  return getLimiter(test ? 'gwascatalog:test' : 'gwascatalog', { minIntervalMs: test ? 0 : 250 })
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
    remote({ error: `GWAS Catalog API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  return { url, data: result.data, missing: false }
}

function genes(value) {
  if (!Array.isArray(value)) return []
  return value.slice(0, 8).map((item) => (typeof item === 'string' ? item : item.gene_name || item.geneName || null)).filter(Boolean)
}

function association(row) {
  return {
    association_id: row.association_id ?? null,
    accession_id: row.accession_id || null,
    p_value: row.p_value ?? null,
    beta: row.beta || null,
    reported_trait: row.reported_trait || null,
    efo_traits: (row.efo_traits || []).slice(0, 4).map((trait) => ({ id: trait.efo_id || null, trait: trait.efo_trait || null })),
    mapped_genes: genes(row.mapped_genes),
    pubmed_id: row.pubmed_id || null,
    first_author: row.first_author || null,
  }
}

export async function runGwasCatalog(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'associations').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'study') {
      const accession = String(args.accession || '').trim()
      if (!/^GCST\d+$/i.test(accession)) bad('accession must look like GCST000001')
      const page = await get(deps, exec, `${API}/studies/${accession.toUpperCase()}`)
      const row = page.data
      return {
        source: 'gwascatalog', retrieved: new Date().toISOString().slice(0, 10), action, accession,
        found: !page.missing && Boolean(row?.accession_id || row?.accessionId),
        record: row ? {
          accession_id: row.accession_id || row.accessionId || null,
          pubmed_id: row.pubmed_id || row.publication_info?.pubmed_id || null,
          first_author: row.first_author || row.publication_info?.first_author || null,
          reported_trait: row.reported_trait || row.disease_trait || null,
          full_summary_stats_available: row.full_summary_stats_available ?? null,
        } : null,
        note: 'full_summary_stats_available says whether the catalog hosts the file. This tool does not download it.',
        source_url: page.url,
      }
    }
    if (action === 'variant') {
      const rsId = String(args.rs_id || '').trim()
      if (!/^rs\d+$/i.test(rsId)) bad('rs_id must look like rs7903146')
      const page = await get(deps, exec, `${API}/single-nucleotide-polymorphisms/${rsId}`)
      return {
        source: 'gwascatalog', retrieved: new Date().toISOString().slice(0, 10), action, rs_id: rsId,
        found: !page.missing && Boolean(page.data?.rs_id || page.data?.rsId),
        record: page.data ? { rs_id: page.data.rs_id || page.data.rsId || rsId, merged: page.data.merged ?? null } : null,
        source_url: page.url,
      }
    }
    if (action === 'traits') {
      const query = String(args.query || '').trim()
      if (!query) bad('query is required')
      const page = await get(deps, exec, `${API}/efo-traits?${new URLSearchParams({ 'whole-query': query })}`)
      const rows = page.data?._embedded?.efoTraits || page.data?._embedded?.['efo-traits'] || []
      return {
        source: 'gwascatalog', retrieved: new Date().toISOString().slice(0, 10), action, query,
        count: rows.length,
        traits: rows.slice(0, 15).map((row) => ({ id: row.efo_id || row.shortForm || null, trait: row.trait || row.efo_trait || null })),
        source_url: page.url,
      }
    }
    const rsId = String(args.rs_id || '').trim()
    const gene = String(args.gene || '').trim()
    const trait = String(args.trait || '').trim()
    if (!rsId && !gene && !trait) bad('associations needs an rs_id, a gene, or a trait')
    const size = capInt(args.max_records, 10, 25)
    const params = new URLSearchParams({ size: String(size), page: '0' })
    if (rsId) params.set('rs_id', rsId)
    if (gene) params.set('mapped_gene', gene)
    if (trait) params.set('efo_trait', trait)
    const page = await get(deps, exec, `${API}/associations?${params}`)
    const rows = page.data?._embedded?.associations || []
    return {
      source: 'gwascatalog',
      retrieved: new Date().toISOString().slice(0, 10),
      action,
      count: rows.length,
      associations: rows.map(association),
      note: 'An association is a reported statistical result. It is not proof the variant causes the trait, and it is not a clinical classification.',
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
  if (value.action === 'associations') return [{ type: 'text', text: `GWAS Catalog: ${value.count} association(s)` }]
  return [{ type: 'text', text: value.found === false ? 'GWAS Catalog: not found' : `GWAS Catalog ${value.action}` }]
}

export const name = 'academic-harness-gwascatalog'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'gwascatalog',
    description: [
      'Look up the GWAS Catalog. action=associations needs an rs_id, a mapped gene, or an EFO trait label. action=study reads one GCST accession. action=variant reads one rsID. action=traits searches trait names.',
      'An association is a published statistic, not a causal proof and not a clinical classification. Summary-statistics files are not downloaded.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'associations (default), study, variant, or traits.' },
      rs_id: { type: 'string', description: 'associations or variant: an rsID, such as rs7903146.' },
      gene: { type: 'string', description: 'associations: a mapped gene symbol.' },
      trait: { type: 'string', description: 'associations: an EFO trait label.' },
      accession: { type: 'string', description: 'study: a GCST accession.' },
      query: { type: 'string', description: 'traits: a trait name.' },
      max_records: { type: 'number', description: 'associations: page size, at most 25.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runGwasCatalog(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `GWAS Catalog ${args.action || 'associations'}: ${args.rs_id || args.gene || args.trait || args.accession || ''}`.trim(), kind: 'search' }
    },
  }))
}
