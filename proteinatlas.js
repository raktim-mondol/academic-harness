/**
 * Human Protein Atlas: gene search and a tissue-expression summary.
 *
 * Keyless JSON at www.proteinatlas.org. The gene action returns the summary
 * fields, not every cancer-prognostic column. Expression is what the atlas
 * measured in its samples. It is not a diagnosis.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.proteinatlas.org'
const ACTIONS = ['search', 'gene']
const ENSEMBL = /^ENSG\d+$/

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
  return getLimiter(test ? 'proteinatlas:test' : 'proteinatlas', { minIntervalMs: test ? 0 : 300 })
}

function clipList(value, max = 8) {
  if (value == null) return null
  if (Array.isArray(value)) return value.slice(0, max)
  return value
}

function topNumbers(value, max = 8) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value ?? null
  const entries = Object.entries(value)
  const numeric = entries.length > 0 && entries.every(([, item]) => typeof item === 'number')
  const ordered = numeric ? entries.sort((a, b) => b[1] - a[1]) : entries
  return Object.fromEntries(ordered.slice(0, max))
}

async function get(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    if (result.error === 'aborted') remote({ error: 'request cancelled' })
    if (result.status === 404) return { url, data: null, missing: true }
    remote({ error: `Human Protein Atlas API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  return { url, data: result.data, missing: false }
}

function stamp(extra) {
  return {
    source: 'proteinatlas',
    license: 'CC BY-SA 4.0',
    not_advice: 'Atlas expression is a measurement in the atlas samples. It is not a diagnosis.',
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

function summary(row) {
  return {
    gene: row.Gene || null,
    synonyms: clipList(row['Gene synonym']),
    ensembl_id: row.Ensembl || null,
    uniprot: clipList(row.Uniprot),
    description: row['Gene description'] || null,
    chromosome: row.Chromosome || null,
    position: row.Position || null,
    protein_class: clipList(row['Protein class']),
    rna_tissue_specificity: row['RNA tissue specificity'] || null,
    rna_tissue_specific_ntpm: topNumbers(row['RNA tissue specific nTPM']),
    protein_tissue_specificity: row['Protein tissue specificity'] || null,
    subcellular_main_location: clipList(row['Subcellular main location']),
    antibody_rrid: topNumbers(row['Antibody RRID']),
  }
}

export async function runProteinAtlas(args, exec, deps = {}) {
  try {
    const action = String(args.action || '').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'search') {
      const query = String(args.query || '').trim()
      if (!query) bad('query is required')
      const url = `${API}/api/search_download.php?search=${encodeURIComponent(query)}&format=json&columns=g,gs,eg,up&compress=no`
      const page = await get(deps, exec, url)
      const rows = Array.isArray(page.data) ? page.data : []
      return stamp({
        action,
        query,
        count: rows.length,
        records: rows.slice(0, 15).map((row) => ({
          gene: row.Gene || null,
          synonyms: clipList(row['Gene synonym'], 4),
          ensembl_id: row.Ensembl || null,
          uniprot: clipList(row.Uniprot, 4),
        })),
        source_url: page.url,
      })
    }
    const id = String(args.ensembl_id || '').trim().toUpperCase()
    if (!ENSEMBL.test(id)) bad('ensembl_id must look like ENSG00000141510. Use action search to find one.')
    const page = await get(deps, exec, `${API}/${id}.json`)
    return stamp({
      action,
      ensembl_id: id,
      found: !page.missing && Boolean(page.data?.Gene || page.data?.Ensembl),
      record: page.missing ? null : summary(page.data || {}),
      note: 'Cancer-prognostic columns are not included. rna_tissue_specific_ntpm is at most eight tissues.',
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
  if (value.action === 'gene') {
    return [{ type: 'text', text: value.found ? `${value.record.gene}: ${value.record.rna_tissue_specificity || 'expression not summarized'}` : `${value.ensembl_id}: not found` }]
  }
  const lines = (value.records || []).slice(0, 6).map((row) => `${row.gene} · ${row.ensembl_id || ''}`)
  return [{ type: 'text', text: [`Human Protein Atlas: ${value.count} gene(s)`, ...lines].join('\n') }]
}

export const name = 'academic-harness-proteinatlas'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'proteinatlas',
    description: [
      'Look up a gene in the Human Protein Atlas.',
      'action=search takes a gene symbol or name and returns Ensembl and UniProt ids.',
      'action=gene takes an Ensembl gene id and returns tissue-expression specificity, a short nTPM list, the main subcellular location, and antibody RRIDs.',
      'Cancer-prognostic columns are omitted. Expression here is an atlas measurement, not a diagnosis. Cite proteinatlas.org. License is CC BY-SA 4.0.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, required: true, description: 'search or gene.' },
      query: { type: 'string', description: 'search: a gene symbol or name, such as TP53.' },
      ensembl_id: { type: 'string', description: 'gene: an Ensembl gene id, such as ENSG00000141510.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runProteinAtlas(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `Protein Atlas ${args.action || ''}: ${args.query || args.ensembl_id || ''}`.trim(), kind: 'search' }
    },
  }))
}
