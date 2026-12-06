/**
 * Reactome pathway over-representation from the Analysis Service.
 *
 * The p-values are Reactome's. This tool does not download the gene-set file
 * or compute a local test. KEGG is not included.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, fetchText, getLimiter, searchUserAgent } from './search-http.js'

const ANALYSIS = 'https://reactome.org/AnalysisService/identifiers/projection'
const VERSION = 'https://reactome.org/ContentService/data/database/version'
const ACTIONS = ['pathways']
const NOTE = 'entities_pvalue and entities_fdr are Reactome\'s over-representation statistics for this submitted list. They are not a local test and not evidence that the genes act together in an experiment. Projection is on, so entities_found can count related molecules and is not the number of submitted symbols. The page is the top pathways by entity p-value, not every pathway in the hierarchy. KEGG is not included.'
const TERMS = 'https://reactome.org/license/'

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

function jsonClient(deps) {
  return deps?.fetchJson || fetchJson
}

function textClient(deps) {
  return deps?.fetchText || fetchText
}

function pace(deps) {
  const test = Boolean(deps?.fetchJson)
  return getLimiter(test ? 'reactome:test' : 'reactome', { minIntervalMs: test ? 0 : 340 })
}

function symbolsOf(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[,\s]+/)
  const symbols = []
  for (const item of list) {
    const symbol = String(item).trim()
    if (!symbol) continue
    if (symbols.includes(symbol)) bad(`duplicate symbol: ${symbol}`)
    symbols.push(symbol)
  }
  if (!symbols.length) bad('symbols is required, such as TP53, BRCA1')
  if (symbols.length > 30) bad('at most 30 gene symbols')
  return symbols
}

function cap(value) {
  const n = value == null || value === '' ? 15 : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > 25) bad('max_records must be an integer from 1 to 25')
  return n
}

function taxonOf(value) {
  if (value == null || value === '') return 9606
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad('species must be an NCBI taxon id. Human is 9606.')
  return n
}

function stamp(extra) {
  return {
    source: 'reactome',
    note: NOTE,
    terms: TERMS,
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

export async function runReactome(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'pathways').toLowerCase()
    if (!ACTIONS.includes(action)) bad('action must be pathways')
    const symbols = symbolsOf(args.symbols || args.symbol || args.query)
    const species = taxonOf(args.species)
    const maxRecords = cap(args.max_records)
    const version = await pace(deps).run(() => textClient(deps)(VERSION, {
      signal: exec?.signal,
      timeoutMs: 30000,
      headers: { Accept: 'text/plain', 'User-Agent': searchUserAgent() },
    }))
    if (!version.ok) remote({ error: `Reactome version error ${version.status || ''}`.trim(), status: version.status, detail: version.detail ?? version.error })
    const params = new URLSearchParams({
      pageSize: String(maxRecords),
      page: '1',
      sortBy: 'ENTITIES_PVALUE',
      order: 'ASC',
      species: String(species),
      includeDisease: 'true',
    })
    const analysis = await pace(deps).run(() => jsonClient(deps)(`${ANALYSIS}?${params}`, {
      method: 'POST',
      signal: exec?.signal,
      timeoutMs: 60000,
      headers: { Accept: 'application/json', 'Content-Type': 'text/plain', 'User-Agent': searchUserAgent() },
      body: symbols.join('\n'),
    }))
    if (!analysis.ok) remote({ error: `Reactome analysis error ${analysis.status || ''}`.trim(), status: analysis.status, detail: analysis.detail ?? analysis.error })
    const data = analysis.data || {}
    const pathways = (data.pathways || []).slice(0, maxRecords).map((row) => ({
      stId: row.stId || null,
      name: row.name || null,
      species: row.species?.name || null,
      in_disease: row.inDisease ?? null,
      entities_found: row.entities?.found ?? null,
      entities_total: row.entities?.total ?? null,
      entities_ratio: row.entities?.ratio ?? null,
      entities_pvalue: row.entities?.pValue ?? null,
      entities_fdr: row.entities?.fdr ?? null,
    }))
    const found = Number(data.pathwaysFound)
    return stamp({
      action,
      reactome_version: String(version.data || '').trim() || null,
      species,
      symbols,
      n_input: symbols.length,
      identifiers_not_found: data.identifiersNotFound ?? null,
      pathways_found: Number.isFinite(found) ? found : null,
      truncated: Number.isFinite(found) ? found > pathways.length : pathways.length >= maxRecords,
      pathways,
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  const top = value.pathways?.[0]
  return [{ type: 'text', text: top ? `Reactome ${value.reactome_version}: ${top.stId} ${top.name}. ${value.pathways_found ?? value.pathways.length} pathways. Reactome's own statistics.` : 'No Reactome pathways' }]
}

export const name = 'academic-harness-reactome'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'reactome',
    description: [
      'Map human gene symbols to Reactome pathways with the Analysis Service. action=pathways submits up to 30 symbols and returns at most 25 pathways, ranked by Reactome\'s entity p-value. species defaults to 9606.',
      'The p-value and FDR are Reactome\'s over-representation statistics, not a local test. Projection is on, so entities_found is not a count of the submitted symbols. The page is not every pathway in the hierarchy. KEGG is not included.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'pathways.' },
      symbols: { type: 'string', description: 'Gene symbols, comma-separated, such as TP53, BRCA1. Matched as written.' },
      symbol: { type: 'string', description: 'Alias of symbols.' },
      query: { type: 'string', description: 'Alias of symbols.' },
      species: { type: 'number', description: 'NCBI taxon id. Default 9606, human.' },
      max_records: { type: 'number', description: 'How many pathways to return, at most 25.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runReactome(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `Reactome: ${args.symbols || args.symbol || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
