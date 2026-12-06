/**
 * GTEx Portal bulk RNA-seq expression and precomputed eQTLs.
 *
 * A TPM and an eQTL statistic are GTEx's for the named release. This is not a
 * single-cell measurement. Per-sample vectors and on-demand eQTL calculation
 * are not returned.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://gtexportal.org/api/v2'
const ACTIONS = ['datasets', 'tissues', 'genes', 'expression', 'top', 'eqtl']
const GENCODE = { gtex_v8: 'v26', gtex_v10: 'v39' }
const NOTE = 'GTEx expression is bulk RNA-seq in TPM for the named release, not a single-cell measurement. A median and an eQTL p-value or NES are GTEx\'s. An empty eQTL list means this query returned no significant eQTL. A bare Ensembl id has no version suffix, and GTEx keys genes by a versioned GENCODE id. Per-sample TPM vectors are not returned.'
const TERMS = 'https://gtexportal.org/home/license'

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
  return getLimiter(deps?.fetchJson ? 'gtex:test' : 'gtex', { minIntervalMs: deps?.fetchJson ? 0 : 340 })
}

function stamp(extra) {
  return { source: 'gtex', note: NOTE, terms: TERMS, retrieved: new Date().toISOString().slice(0, 10), ...extra }
}

function datasetId(value) {
  const id = String(value || 'gtex_v8').trim()
  if (!/^[A-Za-z0-9_]{1,40}$/.test(id)) bad(`not a GTEx dataset id: ${value}`)
  return id
}

function tissueId(value, label = 'tissue') {
  const id = String(value || '').trim()
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(id)) bad(`${label} must be a tissueSiteDetailId such as Liver or Whole_Blood`)
  return id
}

function geneToken(value) {
  const id = String(value || '').trim()
  if (!id || /[\\/%?#;\s]/.test(id)) bad(`not a gene symbol or id: ${value}`)
  return id
}

function cap(value, fallback, max, label) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`${label} must be an integer from 1 to ${max}`)
  return n
}

function tokens(value, limit, parse) {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[,\s]+/)
  const out = []
  for (const item of raw) {
    if (!String(item || '').trim()) continue
    const token = parse(item)
    if (!out.includes(token)) out.push(token)
  }
  if (!out.length) bad('at least one gene is required')
  if (out.length > limit) bad(`at most ${limit} genes`)
  return out
}

async function send(deps, exec, path, params) {
  const url = `${API}${path}?${params.toString()}`
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) remote({ error: `GTEx error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  return result.data
}

function rowsOf(payload) {
  if (Array.isArray(payload)) return { rows: payload, total: payload.length }
  const rows = Array.isArray(payload?.data) ? payload.data : []
  const total = Number(payload?.paging_info?.totalNumberOfItems)
  return { rows, total: Number.isInteger(total) ? total : rows.length }
}

function geneRecord(row) {
  return {
    gencode_id: row.gencodeId || null,
    gene_symbol: row.geneSymbol || null,
    gencode_version: row.gencodeVersion || null,
    chromosome: row.chromosome || null,
    gene_type: row.geneType || null,
    genome_build: row.genomeBuild || null,
  }
}

function versioned(id) {
  return /^ENSG\d+\.\d+$/i.test(id)
}

async function referenceGenes(deps, exec, genes) {
  const params = new URLSearchParams({ itemsPerPage: '50', page: '0' })
  for (const gene of genes) params.append('geneId', gene)
  const payload = await send(deps, exec, '/reference/gene', params)
  return rowsOf(payload).rows.filter((row) => row?.gencodeId && !String(row.gencodeId).endsWith('_PAR_Y'))
}

function pickGene(rows, query, dataset) {
  const wanted = GENCODE[dataset] || null
  const exact = rows.filter((row) => {
    const id = String(row.gencodeId || '')
    return String(row.geneSymbolUpper || row.geneSymbol || '').toUpperCase() === query.toUpperCase()
      || id === query
      || id.split('.')[0].toUpperCase() === query.toUpperCase()
  })
  const versionedRows = wanted ? exact.filter((row) => row.gencodeVersion === wanted) : exact
  const chosen = versionedRows[0] || exact[0] || null
  const others = (versionedRows.length ? versionedRows : exact)
    .filter((row) => row !== chosen && row.gencodeId !== chosen?.gencodeId)
    .map((row) => ({ gencode_id: row.gencodeId, gene_type: row.geneType || null, chromosome: row.chromosome || null }))
  return { chosen, others }
}

export async function runGtex(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'expression').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'datasets') {
      const payload = await send(deps, exec, '/metadata/dataset', new URLSearchParams())
      const rows = Array.isArray(payload) ? payload : rowsOf(payload).rows
      return stamp({
        action,
        datasets: rows.map((row) => ({
          dataset_id: row.datasetId || null,
          display_name: row.displayName || null,
          gencode_version: row.gencodeVersion || null,
          genome_build: row.genomeBuild || null,
          tissue_count: row.tissueCount ?? null,
          subject_count: row.subjectCount ?? null,
        })).sort((a, b) => String(a.dataset_id).localeCompare(String(b.dataset_id))),
      })
    }
    const dataset = datasetId(args.dataset_id || args.dataset)
    if (action === 'tissues') {
      const payload = await send(deps, exec, '/dataset/tissueSiteDetail', new URLSearchParams({ datasetId: dataset, itemsPerPage: '100', page: '0' }))
      const { rows, total } = rowsOf(payload)
      return stamp({
        action,
        dataset_id: dataset,
        total,
        tissue_sites: rows.map((row) => ({
          tissue_site_detail_id: row.tissueSiteDetailId || null,
          tissue_site_detail: row.tissueSiteDetail || null,
          ontology_id: row.ontologyId || null,
          egene_count: row.eGeneCount ?? null,
        })).sort((a, b) => String(a.tissue_site_detail_id).localeCompare(String(b.tissue_site_detail_id))),
        truncated: total > rows.length,
      })
    }
    if (action === 'genes') {
      const genes = tokens(args.gene || args.genes || args.query, 8, geneToken)
      const rows = await referenceGenes(deps, exec, genes)
      const wanted = GENCODE[dataset] || null
      const matches = {}
      for (const gene of genes) {
        const picked = rows.filter((row) => {
          const id = String(row.gencodeId)
          const symbol = String(row.geneSymbolUpper || row.geneSymbol || '').toUpperCase()
          const hit = symbol === gene.toUpperCase() || id === gene || id.split('.')[0].toUpperCase() === gene.toUpperCase()
          return hit && (wanted == null || row.gencodeVersion === wanted)
        })
        matches[gene] = picked.map((row) => row.gencodeId)
      }
      return stamp({
        action,
        dataset_id: dataset,
        gencode_version: wanted,
        genes: rows.filter((row) => wanted == null || row.gencodeVersion === wanted).slice(0, 16).map(geneRecord),
        matches,
      })
    }
    if (action === 'top') {
      const tissue = tissueId(args.tissue || args.tissue_site_detail_id)
      const n = cap(args.n || args.limit, 15, 25, 'n')
      const filterMt = args.filter_mt_gene !== false && args.filter_mt_gene !== 'false'
      const params = new URLSearchParams({
        datasetId: dataset,
        tissueSiteDetailId: tissue,
        filterMtGene: filterMt ? 'true' : 'false',
        itemsPerPage: String(n),
        page: '0',
      })
      const { rows, total } = rowsOf(await send(deps, exec, '/expression/topExpressedGene', params))
      return stamp({
        action,
        dataset_id: dataset,
        tissue_site_detail_id: tissue,
        filter_mt_gene: filterMt,
        total_genes_in_ranking: total,
        genes: rows.slice(0, n).map((row) => ({
          gene_symbol: row.geneSymbol || null,
          gencode_id: row.gencodeId || null,
          median: row.median ?? null,
          unit: row.unit || 'TPM',
        })),
      })
    }
    const query = geneToken(args.gene || args.gencode_id || args.query)
    const tissues = args.tissue || args.tissue_site_detail_id
      ? tokens(args.tissue || args.tissue_site_detail_id, 8, (item) => tissueId(item))
      : []
    let gencode = versioned(query) ? query : null
    let gene = null
    let otherMatches = []
    if (!gencode) {
      const picked = pickGene(await referenceGenes(deps, exec, [query]), query, dataset)
      if (!picked.chosen) return stamp({ action, dataset_id: dataset, query, found: false, state: 'not_found' })
      gencode = picked.chosen.gencodeId
      gene = geneRecord(picked.chosen)
      otherMatches = picked.others
    }
    if (action === 'eqtl') {
      const params = new URLSearchParams({ datasetId: dataset, gencodeId: gencode, itemsPerPage: '15', page: '0' })
      if (tissues[0]) params.set('tissueSiteDetailId', tissues[0])
      const { rows, total } = rowsOf(await send(deps, exec, '/association/singleTissueEqtl', params))
      return stamp({
        action,
        dataset_id: dataset,
        gencode_id: gencode,
        tissue_site_detail_id: tissues[0] || null,
        total,
        eqtls: rows.slice(0, 15).map((row) => ({
          gene_symbol: row.geneSymbol || null,
          gencode_id: row.gencodeId || null,
          variant_id: row.variantId || null,
          tissue_site_detail_id: row.tissueSiteDetailId || null,
          p_value: row.pValue ?? null,
          nes: row.nes ?? null,
        })),
        truncated: total > Math.min(rows.length, 15),
        other_matches: otherMatches,
      })
    }
    if (action !== 'expression') bad(`action must be one of ${ACTIONS.join(', ')}`)
    const params = new URLSearchParams({ datasetId: dataset, gencodeId: gencode, itemsPerPage: '100', page: '0' })
    for (const tissue of tissues) params.append('tissueSiteDetailId', tissue)
    const { rows, total } = rowsOf(await send(deps, exec, '/expression/medianGeneExpression', params))
    const ranked = rows
      .map((row) => ({ tissue_site_detail_id: row.tissueSiteDetailId || null, median: row.median ?? null, unit: row.unit || 'TPM' }))
      .sort((a, b) => (Number(b.median) || 0) - (Number(a.median) || 0) || String(a.tissue_site_detail_id).localeCompare(String(b.tissue_site_detail_id)))
    const shown = tissues.length ? ranked : ranked.slice(0, 15)
    return stamp({
      action,
      dataset_id: dataset,
      gene: gene || { gencode_id: gencode },
      unit: 'TPM',
      n_tissues: total,
      tissues_ranked: shown,
      truncated: ranked.length > shown.length || total > rows.length,
      other_matches: otherMatches,
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.found === false) return [{ type: 'text', text: `GTEx has no gene ${value.query} in ${value.dataset_id}.` }]
  if (value.action === 'expression') {
    const top = value.tissues_ranked?.[0]
    return [{ type: 'text', text: `GTEx ${value.dataset_id} ${value.gene?.gene_symbol || value.gene?.gencode_id}: ${value.n_tissues} tissues. Highest ${top?.tissue_site_detail_id || '?'} ${top?.median ?? '?'} TPM.` }]
  }
  if (value.action === 'eqtl') return [{ type: 'text', text: `GTEx ${value.dataset_id} ${value.gencode_id}: ${value.total} significant eQTLs in this query.` }]
  return [{ type: 'text', text: `GTEx ${value.action} ${value.dataset_id || ''}: ${value.datasets?.length || value.tissue_sites?.length || value.genes?.length || 0}.` }]
}

export const name = 'academic-harness-gtex'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'gtex',
    description: [
      'Look up GTEx Portal bulk RNA-seq for one release, gtex_v8 by default. action=datasets lists releases. action=tissues lists tissueSiteDetailId values. action=genes maps up to eight symbols or Ensembl ids to the release\'s versioned GENCODE ids. action=expression ranks median TPM for one gene, or for up to eight named tissues. action=top lists the highest median-TPM genes in one tissue, at most 25, mitochondrial genes left out unless filter_mt_gene is false. action=eqtl reads one page of precomputed significant single-tissue eQTLs for one gene.',
      'GTEx TPM is not a single-cell measurement. An empty eQTL page is not proof a variant was tested and negative. A bare Ensembl id is resolved to the release\'s GENCODE version. Per-sample expression and on-demand eQTL calculation are not returned. Cite the GTEx Portal, the dataset id, and the portal licence.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'expression (default), datasets, tissues, genes, top, or eqtl.' },
      gene: { type: 'string', description: 'genes, expression, or eqtl: a symbol such as APOE, or a versioned GENCODE id.' },
      genes: { type: 'string', description: 'genes: alias of gene. Comma-separated, at most eight.' },
      query: { type: 'string', description: 'Alias of gene.' },
      gencode_id: { type: 'string', description: 'expression or eqtl: a versioned id such as ENSG00000130203.9.' },
      tissue: { type: 'string', description: 'expression: up to eight tissueSiteDetailId values. top and eqtl: one, such as Liver.' },
      tissue_site_detail_id: { type: 'string', description: 'Alias of tissue.' },
      dataset_id: { type: 'string', description: 'Release id. Default gtex_v8. gtex_v10 uses GENCODE v39.' },
      dataset: { type: 'string', description: 'Alias of dataset_id.' },
      n: { type: 'number', description: 'top: how many genes, at most 25. Default 15.' },
      limit: { type: 'number', description: 'top: alias of n.' },
      filter_mt_gene: { type: 'boolean', description: 'top: leave out mitochondrial genes. Default true.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runGtex(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `GTEx ${args.action || 'expression'}: ${args.gene || args.query || args.tissue || ''}`.trim(), kind: 'search' }
    },
  }))
}
