/**
 * ClinGen: gene-validity and dosage rows, actionability summaries, and
 * variant classifications from the evidence repository.
 *
 * These are curated classifications, not gnomAD counts. A gnomAD frequency
 * is not a ClinGen classification. Cite ClinGen and the record id.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const ACTIONS = ['validity', 'dosage', 'actionability', 'variants']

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
  return getLimiter(test ? 'clingen:test' : 'clingen', { minIntervalMs: test ? 0 : 400 })
}

async function get(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) remote({ error: `ClinGen API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  return { url, data: result.data }
}

function rowsOf(data) {
  if (Array.isArray(data)) return data
  if (Array.isArray(data?.rows)) return data.rows
  if (Array.isArray(data?.data)) return data.data
  return []
}

function matches(row, gene) {
  const symbol = String(row.symbol || row.gene || row.gene_symbol || '').toUpperCase()
  return symbol === gene.toUpperCase()
}

export async function runClingen(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'validity').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const gene = String(args.gene || '').trim()
    if (action === 'variants') {
      const caid = String(args.caid || '').trim()
      const hgvs = String(args.hgvs || '').trim()
      if (!gene && !caid && !hgvs) bad('variants needs a gene, a caid, or an hgvs expression')
      const params = new URLSearchParams({ matchMode: 'exact', matchLimit: '10' })
      if (gene) params.set('gene', gene)
      if (caid) params.set('caid', caid)
      if (hgvs) params.set('hgvs', hgvs)
      const page = await get(deps, exec, `https://erepo.genome.network/evrepo/api/classifications?${params}`)
      const rows = rowsOf(page.data).slice(0, 10)
      return {
        source: 'clingen', retrieved: new Date().toISOString().slice(0, 10), action,
        count: rows.length,
        records: rows.map((row) => ({
          gene: row.gene || row.geneSymbol || null,
          caid: row.caid || row.variationId || null,
          hgvs: row.hgvs || row.hgvsExpression || null,
          classification: row.classification || row.clinicalSignificance || null,
          date: row.date || row.submitterDate || null,
        })),
        note: 'These are curated classifications from the ClinGen evidence repository. A gnomAD count is not one of them.',
        source_url: page.url,
      }
    }
    if (!gene) bad('gene is required')
    if (action === 'actionability') {
      const contexts = String(args.context || 'both').toLowerCase() === 'pediatric' ? ['Pediatric'] : String(args.context || 'both').toLowerCase() === 'adult' ? ['Adult'] : ['Adult', 'Pediatric']
      const records = []
      for (const context of contexts) {
        const page = await get(deps, exec, `https://actionability.clinicalgenome.org/ac/${context}/api/summ?flavor=json`)
        for (const row of rowsOf(page.data).filter((item) => matches(item, gene)).slice(0, 8)) {
          records.push({
            context,
            gene: row.gene || row.symbol || gene,
            disease: row.disease || row.disease_name || null,
            report: row.report || row.status || null,
          })
        }
      }
      return {
        source: 'clingen', retrieved: new Date().toISOString().slice(0, 10), action, gene,
        count: records.length, records,
        note: 'Actionability is a ClinGen summary for a clinical context. It is not a treatment recommendation.',
      }
    }
    const path = action === 'dosage' ? 'dosage' : 'validity'
    const page = await get(deps, exec, `https://search.clinicalgenome.org/api/${path}`)
    const matched = rowsOf(page.data).filter((row) => matches(row, gene))
    return {
      source: 'clingen', retrieved: new Date().toISOString().slice(0, 10), action, gene,
      count: matched.length,
      truncated: matched.length > 15,
      records: matched.slice(0, 15).map((row) => ({
        symbol: row.symbol || row.gene || null,
        hgnc_id: row.hgnc_id || null,
        disease: row.disease_name || row.disease || null,
        mondo: row.mondo || null,
        classification: row.classification || row.validity || row.triplosensitivity || row.haploinsufficiency || null,
        expert_panel: row.ep || row.expert_panel || null,
      })),
      note: action === 'validity'
        ? 'Gene validity is a curated strength of evidence that the gene causes the disease. It is not a variant classification and not a gnomAD frequency.'
        : 'Dosage sensitivity is a curated haploinsufficiency or triplosensitivity call. It is not a copy-number count from a tumor cohort.',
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
  return [{ type: 'text', text: `ClinGen ${value.action}: ${value.count} record(s) for ${value.gene || 'the query'}` }]
}

export const name = 'academic-harness-clingen'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'clingen',
    description: [
      'Look up ClinGen curations. action=validity and action=dosage filter the public tables by gene symbol. action=actionability reads Adult, Pediatric, or both summaries. action=variants reads the evidence repository by gene, caid, or hgvs.',
      'These are curated classifications. A gnomAD allele count is not a ClinGen classification. Validity is not a variant call, and dosage sensitivity is not a tumor copy-number count.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'validity (default), dosage, actionability, or variants.' },
      gene: { type: 'string', description: 'Gene symbol, such as TP53.' },
      context: { type: 'string', description: 'actionability: adult, pediatric, or both (default).' },
      caid: { type: 'string', description: 'variants: a ClinGen allele id.' },
      hgvs: { type: 'string', description: 'variants: an HGVS expression.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runClingen(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `ClinGen ${args.action || 'validity'}: ${args.gene || args.caid || ''}`.trim(), kind: 'search' }
    },
  }))
}
