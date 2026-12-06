/**
 * UniBind: transcription-factor binding datasets, and sites in a genomic
 * window from the UniBind UCSC hub.
 *
 * Keyless JSON. A site is a called ChIP-seq interval in one collection
 * (Robust or Permissive). It is not proof the factor is bound in every cell,
 * and it is not a clinical classification. Region coordinates are UCSC's:
 * chr prefix, 0-based start, end excluded.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://unibind.uio.no/api/v1/datasets'
const HUBS = {
  Robust: 'https://unibind.uio.no/static/data/latest/UniBind_hubs_Robust/UCSC/hub.txt',
  Permissive: 'https://unibind.uio.no/static/data/latest/UniBind_hubs_Permissive/UCSC/hub.txt',
}
const GENOMES = ['hg38', 'mm10', 'rn6', 'danRer11', 'dm6', 'ce11', 'sacCer3', 'araTha1', 'spo2']
const ACTIONS = ['search', 'dataset', 'region']
const MAX_SPAN = 200000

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
  return getLimiter(test ? 'unibind:test' : 'unibind', { minIntervalMs: test ? 0 : 300 })
}

function optional(value) {
  if (value == null || value === '') return null
  const text = String(value).trim()
  return text || null
}

function capInt(value, name, fallback, max) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`${name} must be a positive integer`)
  if (n > max) bad(`${name} must be at most ${max}`)
  return n
}

function collectionOf(value) {
  const text = String(value || 'Robust').trim().toLowerCase()
  if (text === 'robust') return 'Robust'
  if (text === 'permissive') return 'Permissive'
  bad('collection must be Robust or Permissive')
  return 'Robust'
}

function datasetId(url) {
  const match = String(url || '').match(/datasets\/([^/]+)\/?$/)
  return match ? decodeURIComponent(match[1]) : null
}

async function get(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    if (result.error === 'aborted') remote({ error: 'request cancelled' })
    if (result.status === 404) return { url, data: null, missing: true }
    remote({ error: `UniBind API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  if (result.data?.error) remote({ error: `UniBind rejected the request: ${result.data.error}` })
  return { url, data: result.data, missing: false }
}

function stamp(extra) {
  return {
    source: 'unibind',
    retrieved: new Date().toISOString().slice(0, 10),
    note: 'A UniBind site is a called interval from a ChIP-seq dataset. It is not proof of binding in every cell, and it is not a clinical classification.',
    ...extra,
  }
}

function modelsOf(tfbs) {
  const out = []
  for (const [method, rows] of Object.entries(tfbs || {})) {
    for (const row of rows || []) {
      out.push({
        method,
        jaspar_id: row.jaspar_id ? `${row.jaspar_id}${row.jaspar_version ? `.${row.jaspar_version}` : ''}` : null,
        total_tfbs: row.total_tfbs ?? null,
        score_threshold: row.score_threshold ?? null,
      })
    }
  }
  return out.slice(0, 6)
}

function siteOf(row) {
  const name = row.name || ''
  const matrix = name.match(/(MA\d+\.\d+)$/i)?.[1] || null
  const head = matrix ? name.slice(0, -(matrix.length + 1)) : name
  const tf = head ? head.split('_').pop() : null
  return {
    chrom: row.chrom || null,
    start: row.chromStart ?? null,
    end: row.chromEnd ?? null,
    strand: row.strand || null,
    name,
    tf,
    jaspar_id: matrix,
  }
}

export async function runUnibind(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'dataset') {
      const tfId = String(args.tf_id || '').trim()
      if (!tfId) bad('tf_id is required')
      const page = await get(deps, exec, `${API}/${encodeURIComponent(tfId)}/`)
      const row = page.data
      return stamp({
        action,
        tf_id: tfId,
        found: !page.missing && Boolean(row?.tf_name || row?.tf_id),
        record: row?.tf_name ? {
          tf_id: row.tf_id || tfId,
          tf_name: row.tf_name,
          cell_line: row.cell_line || [],
          jaspar_id: row.jaspar_id || [],
          identifiers: row.identifier || [],
          models: modelsOf(row.tfbs),
        } : null,
        source_url: page.url,
      })
    }
    if (action === 'region') {
      const genome = String(args.genome || 'hg38').trim()
      const collection = collectionOf(args.collection)
      if (!GENOMES.includes(genome) || (genome === 'spo2' && collection !== 'Permissive')) {
        bad(`genome must be one of ${GENOMES.filter((name) => name !== 'spo2').join(', ')}. spo2 is only in the Permissive collection. There is no hg19 hub.`)
      }
      const chrom = String(args.chrom || '').trim()
      if (!/^chr[A-Za-z0-9_]+$/.test(chrom)) bad('chrom must look like chr17')
      const start = Number(args.start)
      const end = Number(args.end)
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) bad('start and end must be integers, with end greater than start')
      if (end - start > MAX_SPAN) bad(`region window must be at most ${MAX_SPAN} bases`)
      const maxRecords = capInt(args.max_records, 'max_records', 20, 50)
      const params = new URLSearchParams({
        genome, track: 'UniBind', chrom, start: String(start), end: String(end),
        maxItemsOutput: String(maxRecords), hubUrl: HUBS[collection],
      })
      const page = await get(deps, exec, `https://api.genome.ucsc.edu/getData/track?${params}`)
      let sites = (page.data?.UniBind || []).map(siteOf)
      const tf = optional(args.tf_name)
      if (tf) sites = sites.filter((site) => site.tf?.toLowerCase() === tf.toLowerCase() || site.name.toLowerCase().includes(`_${tf.toLowerCase()}_`))
      return stamp({
        action, genome, chrom, start, end, collection,
        count: page.data?.itemsReturned ?? sites.length,
        truncated: page.data?.maxItemsLimit === true || sites.length > maxRecords,
        coordinates: 'UCSC coordinates: chr prefix, 0-based start, end excluded. An Ensembl start is one higher.',
        sites: sites.slice(0, maxRecords),
        source_url: page.url,
      })
    }
    const tfName = optional(args.tf_name)
    const species = optional(args.species)
    const cell = optional(args.cell_line)
    const jaspar = optional(args.jaspar_id)
    const search = optional(args.query)
    const collection = args.collection == null || args.collection === '' ? null : collectionOf(args.collection)
    if (!tfName && !species && !cell && !jaspar && !search && !collection) bad('search needs a tf_name, species, cell_line, jaspar_id, query, or collection')
    const size = capInt(args.max_records, 'max_records', 10, 25)
    const params = new URLSearchParams({ page_size: String(size) })
    if (tfName) params.set('tf_name', tfName)
    if (species) params.set('species', species)
    if (cell) params.set('cell_line', cell)
    if (jaspar) params.set('jaspar_id', jaspar)
    if (search) params.set('search', search)
    if (collection) params.set('collection', collection)
    const page = await get(deps, exec, `${API}/?${params}`)
    const rows = page.data?.results || []
    return stamp({
      action,
      count: page.data?.count ?? rows.length,
      truncated: (page.data?.count ?? rows.length) > rows.length || Boolean(page.data?.next),
      records: rows.map((row) => ({
        tf_name: row.tf_name || null,
        tf_id: datasetId(row.url),
        total_peaks: row.total_peaks ?? null,
        url: row.url || null,
      })),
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
  if (value.action === 'dataset') return [{ type: 'text', text: value.found ? `${value.record.tf_name} · ${value.record.tf_id}` : `${value.tf_id}: not found` }]
  if (value.action === 'region') return [{ type: 'text', text: `UniBind ${value.collection}: ${value.sites?.length || 0} site(s) in the window` }]
  return [{ type: 'text', text: `UniBind: ${value.count} dataset(s)` }]
}

export const name = 'academic-harness-unibind'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'unibind',
    description: [
      'Look up UniBind transcription-factor binding datasets and sites.',
      'action=search filters by tf_name, species (a binomial such as Homo sapiens), cell_line, collection (Robust or Permissive), jaspar_id, or query. The tf_id on a row is the dataset id.',
      'action=dataset reads one tf_id. action=region reads sites from the UniBind UCSC hub for hg38, mm10, and the other hub assemblies. There is no hg19 hub. Coordinates use a chr prefix and a 0-based half-open interval. tf_name keeps sites whose name names that factor.',
      'A site is one called ChIP-seq interval. It is not a clinical classification. The motif matrix is jaspar.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default), dataset, or region.' },
      tf_name: { type: 'string', description: 'Factor name, such as CTCF. search filter, or region filter.' },
      species: { type: 'string', description: 'search: binomial, such as Homo sapiens.' },
      cell_line: { type: 'string', description: 'search: cell-line text.' },
      collection: { type: 'string', description: 'Robust (default for region) or Permissive.' },
      jaspar_id: { type: 'string', description: 'search: a JASPAR matrix id.' },
      query: { type: 'string', description: 'search: free text.' },
      tf_id: { type: 'string', description: 'dataset: the id from a search row.' },
      genome: { type: 'string', description: 'region: hg38 by default. Also mm10, rn6, danRer11, dm6, ce11, sacCer3, araTha1. spo2 is Permissive only.' },
      chrom: { type: 'string', description: 'region: chromosome, such as chr17.' },
      start: { type: 'number', description: 'region: 0-based start.' },
      end: { type: 'number', description: 'region: end, excluded.' },
      max_records: { type: 'number', description: 'Cap on datasets or sites.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runUnibind(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `UniBind ${args.action || 'search'}: ${args.tf_name || args.tf_id || args.chrom || ''}`.trim(), kind: 'search' }
    },
  }))
}
