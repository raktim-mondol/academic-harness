/**
 * CZ CELLxGENE CellGuide cell types, markers, tissues, and source collections.
 *
 * A computational marker score is CellGuide's. A description_source of gpt is
 * machine-generated text. Parents and children in the Cell Ontology stay on ols.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, fetchText, getLimiter, searchUserAgent } from './search-http.js'

const BASE = 'https://cellguide.cellxgene.cziscience.com'
const ACTIONS = ['search', 'cell', 'markers', 'tissues', 'sources']
const NOTE = 'A CellGuide record is a cell-type summary from the CELLxGENE Census, not a differential-expression test run here. description_source gpt is machine-generated text. A computational marker_score is CellGuide\'s. Canonical markers cite the publication on the row. Cell Ontology parents and children stay on ols.'
const TERMS = 'https://cellxgene.cziscience.com/terms-of-service'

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
  return getLimiter(deps?.fetchJson ? 'cellguide:test' : 'cellguide', { minIntervalMs: deps?.fetchJson ? 0 : 340 })
}

function stamp(extra) {
  return { source: 'cellguide', license: 'CC-BY-4.0', note: NOTE, terms: TERMS, retrieved: new Date().toISOString().slice(0, 10), ...extra }
}

function cap(value, fallback, max, label) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`${label} must be an integer from 1 to ${max}`)
  return n
}

function clip(value, chars) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return null
  return text.length > chars ? `${text.slice(0, chars).trimEnd()}…` : text
}

function numberOf(value) {
  if (value == null || typeof value === 'boolean') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function clId(value) {
  const match = String(value || '').trim().match(/^(?:CL[:_])?(\d{7})$/i)
  return match ? `CL:${match[1]}` : null
}

function listify(value) {
  if (value == null || value === '') return []
  return Array.isArray(value) ? value : [value]
}

async function sendJson(deps, exec, url) {
  return pace(deps).run(() => jsonClient(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
}

async function sendText(deps, exec, url) {
  return pace(deps).run(() => textClient(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 30000,
    headers: { Accept: 'text/plain', 'User-Agent': searchUserAgent() },
  }))
}

function missing(result) {
  return !result.ok && (result.status === 403 || result.status === 404)
}

async function snapshot(deps, exec) {
  const result = await sendText(deps, exec, `${BASE}/latest_snapshot_identifier`)
  if (!result.ok) remote({ error: `CellGuide snapshot error ${result.status || ''}`.trim(), status: result.status, detail: result.error })
  const id = String(result.data || '').trim()
  if (!/^[0-9]{1,20}$/.test(id)) remote({ error: 'CellGuide returned no snapshot id' })
  return id
}

async function index(deps, exec, snap, name) {
  const path = name === 'cells'
    ? `${snap}/celltype_metadata.json`
    : name === 'tissues'
      ? `${snap}/tissue_metadata.json`
      : `${snap}/ontology_tree/NCBITaxon_9606/celltype_to_tissue_mapping.json`
  const result = await sendJson(deps, exec, `${BASE}/${path}`)
  if (!result.ok) remote({ error: `CellGuide index error ${result.status || ''}`.trim(), status: result.status, detail: result.error })
  if (!result.data || typeof result.data !== 'object' || Array.isArray(result.data)) remote({ error: `CellGuide ${name} index was not an object` })
  return result.data
}

function rank(index, query, limit) {
  const wanted = query.toLowerCase()
  const scored = []
  for (const info of Object.values(index)) {
    if (!info || typeof info !== 'object') continue
    const name = String(info.name || '').toLowerCase()
    if (name.includes(wanted)) {
      const score = name === wanted ? 100 : name.startsWith(wanted) ? 90 : 50
      scored.push({ score, info })
      continue
    }
    for (const synonym of info.synonyms || []) {
      const text = String(synonym).toLowerCase()
      if (!text.includes(wanted)) continue
      const score = text === wanted ? 80 : text.startsWith(wanted) ? 70 : 40
      scored.push({ score, info })
      break
    }
  }
  scored.sort((a, b) => b.score - a.score || String(a.info.name).localeCompare(String(b.info.name)))
  return scored.slice(0, limit)
}

function hit(info) {
  return {
    id: info.id || null,
    name: info.name || null,
    synonyms: (info.synonyms || []).slice(0, 8),
    ontology_description: clip(info.clDescription, 280),
  }
}

async function resolve(deps, exec, snap, cellType) {
  const cells = await index(deps, exec, snap, 'cells')
  const direct = clId(cellType)
  if (direct) {
    const info = cells[direct]
    if (!info) return { found: false, id: direct, cells }
    return { found: true, id: direct, info, from_name: false, cells }
  }
  const matches = rank(cells, String(cellType).trim(), 4)
  if (!matches.length) return { found: false, id: null, cells }
  const chosen = matches[0].info
  return {
    found: true,
    id: chosen.id,
    info: chosen,
    from_name: true,
    other_hits: matches.slice(1).map((item) => hit(item.info)),
    cells,
  }
}

function markerRow(raw, canonical) {
  const row = { symbol: raw.symbol || null, name: raw.name || null }
  const score = numberOf(raw.marker_score)
  const specificity = numberOf(raw.specificity)
  const mean = numberOf(raw.me)
  const percent = numberOf(raw.pc)
  if (score != null) row.marker_score = Math.round(score * 1000) / 1000
  if (specificity != null) row.specificity = Math.round(specificity * 1000) / 1000
  if (mean != null) row.mean_expression = Math.round(mean * 1000) / 1000
  if (percent != null) row.percent_cells = Math.round(percent * 1000) / 10
  const dims = raw.groupby_dims
  if (dims && typeof dims === 'object') {
    row.organism = dims.organism_ontology_term_label || ''
    row.tissue_context = dims.tissue_ontology_term_label || ''
  }
  if (canonical) {
    if (raw.tissue) row.tissue = raw.tissue
    if (raw.publication) row.publication = raw.publication
    if (raw.publication_titles) row.publication_titles = raw.publication_titles
  }
  return row
}

async function markerFile(deps, exec, snap, id, kind) {
  const cell = id.replace(':', '_')
  const result = await sendJson(deps, exec, `${BASE}/${snap}/${kind}_marker_genes/${cell}.json`)
  if (missing(result) || (result.ok && !result.data)) return []
  if (!result.ok) remote({ error: `CellGuide markers error ${result.status || ''}`.trim(), status: result.status, detail: result.error })
  return Array.isArray(result.data) ? result.data.filter((item) => item && typeof item === 'object') : []
}

function sortMarkers(rows) {
  return [...rows].sort((a, b) => (numberOf(b.marker_score) || 0) - (numberOf(a.marker_score) || 0))
}

export async function runCellguide(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const snap = await snapshot(deps, exec)
    if (action === 'search') {
      const query = String(args.query || '').trim()
      if (!query) bad('query is required')
      const limit = cap(args.limit, 8, 15, 'limit')
      const cells = await index(deps, exec, snap, 'cells')
      const matches = rank(cells, query, limit).map((item) => hit(item.info))
      return stamp({ action, snapshot_id: snap, query, cell_types: matches })
    }
    const query = String(args.cell_type || args.query || args.id || '').trim()
    if (!query) bad('cell_type is required, such as CL:0000622')
    const resolved = await resolve(deps, exec, snap, query)
    if (!resolved.found) return stamp({ action, snapshot_id: snap, query, found: false, state: 'not_found' })
    const identity = { cell_type_id: resolved.id, cell_type_name: resolved.info.name || null, matched_from_name: resolved.from_name, other_hits: resolved.other_hits || [] }
    if (action === 'markers') {
      const markerType = String(args.marker_type || 'computational').toLowerCase()
      if (markerType !== 'computational' && markerType !== 'canonical') bad('marker_type must be computational or canonical')
      const limit = cap(args.limit, 15, 25, 'limit')
      const rows = sortMarkers(await markerFile(deps, exec, snap, resolved.id, markerType)).map((item) => markerRow(item, markerType === 'canonical'))
      const filtered = markerType === 'computational'
        ? rows.filter((row) => row.organism === 'Homo sapiens' && (row.tissue_context === '' || row.tissue_context === 'All Tissues' || row.tissue_context == null))
        : rows
      return stamp({
        action,
        snapshot_id: snap,
        ...identity,
        marker_type: markerType,
        genes_in_file: rows.length,
        marker_genes: filtered.slice(0, limit),
        filtered_to_zero: markerType === 'computational' && rows.length > 0 && filtered.length === 0,
      })
    }
    if (action === 'tissues') {
      const mapping = await index(deps, exec, snap, 'mapping')
      const tissues = await index(deps, exec, snap, 'tissues')
      const ids = Array.isArray(mapping[resolved.id]) ? mapping[resolved.id] : []
      const records = ids.slice(0, 25).map((id) => {
        const meta = tissues[id]
        return meta && typeof meta === 'object'
          ? { id, name: meta.name || id, description: clip(meta.uberonDescription, 200) }
          : { id, name: id, description: null }
      })
      return stamp({ action, snapshot_id: snap, ...identity, num_tissues: ids.length, tissues: records, truncated: ids.length > records.length })
    }
    if (action === 'sources') {
      const cell = resolved.id.replace(':', '_')
      const result = await sendJson(deps, exec, `${BASE}/${snap}/source_collections/${cell}.json`)
      if (missing(result) || (result.ok && !result.data)) return stamp({ action, snapshot_id: snap, ...identity, num_collections: 0, source_collections: [] })
      if (!result.ok) remote({ error: `CellGuide sources error ${result.status || ''}`.trim(), status: result.status, detail: result.error })
      const rows = Array.isArray(result.data) ? result.data : []
      return stamp({
        action,
        snapshot_id: snap,
        ...identity,
        num_collections: rows.length,
        source_collections: rows.slice(0, 8).map((item) => ({
          collection_name: item.collection_name || null,
          collection_url: item.collection_url || null,
          publication_title: item.publication_title || null,
          publication_url: item.publication_url || null,
          tissues: listify(item.tissue).slice(0, 8),
          diseases: listify(item.disease).slice(0, 8),
          organisms: listify(item.organism).slice(0, 4),
        })),
        truncated: rows.length > 8,
      })
    }
    const computational = sortMarkers(await markerFile(deps, exec, snap, resolved.id, 'computational')).map((item) => markerRow(item, false))
    const human = computational.filter((row) => row.organism === 'Homo sapiens' && (row.tissue_context === '' || row.tissue_context === 'All Tissues' || row.tissue_context == null))
    const top = []
    const seen = new Set()
    for (const row of human.length ? human : computational) {
      if (!row.symbol || seen.has(row.symbol)) continue
      seen.add(row.symbol)
      top.push({ symbol: row.symbol, name: row.name, organism: row.organism || null, tissue_context: row.tissue_context ?? null })
      if (top.length === 5) break
    }
    const mapping = await index(deps, exec, snap, 'mapping')
    const tissueIndex = await index(deps, exec, snap, 'tissues')
    const tissueIds = Array.isArray(mapping[resolved.id]) ? mapping[resolved.id] : []
    const foundIn = tissueIds.slice(0, 10).map((id) => tissueIndex[id]?.name || id)
    const cell = resolved.id.replace(':', '_')
    let description = null
    let descriptionSource = 'none'
    let references = []
    const validated = await sendJson(deps, exec, `${BASE}/validated_descriptions/${cell}.json`)
    if (validated.ok && validated.data?.description) {
      description = clip(validated.data.description, 800)
      descriptionSource = 'validated'
      references = listify(validated.data.references).slice(0, 8)
    } else if (!validated.ok && !missing(validated)) {
      remote({ error: `CellGuide description error ${validated.status || ''}`.trim(), status: validated.status, detail: validated.error })
    } else {
      const gpt = await sendJson(deps, exec, `${BASE}/gpt_descriptions/${cell}.json`)
      if (gpt.ok && gpt.data?.description) {
        description = clip(gpt.data.description, 800)
        descriptionSource = 'gpt'
      } else if (!gpt.ok && !missing(gpt)) {
        remote({ error: `CellGuide description error ${gpt.status || ''}`.trim(), status: gpt.status, detail: gpt.error })
      }
    }
    return stamp({
      action,
      snapshot_id: snap,
      ...identity,
      synonyms: (resolved.info.synonyms || []).slice(0, 8),
      ontology_description: clip(resolved.info.clDescription, 400),
      description,
      description_source: descriptionSource,
      references,
      top_marker_genes: top,
      found_in_tissues: foundIn,
      num_tissues: tissueIds.length,
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.found === false) return [{ type: 'text', text: `CellGuide has no cell type for ${value.query}.` }]
  if (value.action === 'search') return [{ type: 'text', text: `CellGuide ${value.query}: ${value.cell_types?.length ?? 0} cell types. Snapshot ${value.snapshot_id}.` }]
  if (value.action === 'markers') return [{ type: 'text', text: `${value.cell_type_id}: ${value.marker_genes?.length ?? 0} ${value.marker_type} markers.` }]
  const label = value.description_source === 'gpt' ? ' GPT description.' : ''
  return [{ type: 'text', text: `${value.cell_type_id || ''} ${value.cell_type_name || value.query || ''}.${label}`.trim() }]
}

export const name = 'academic-harness-cellguide'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'cellguide',
    description: [
      'Look up CZ CELLxGENE CellGuide cell types. action=search matches a name or synonym against the current snapshot and returns CL ids. action=cell reads one cell type: ontology text, a validated or gpt description, five computational marker symbols, and up to ten human tissues. action=markers reads computational or canonical marker rows, at most 25. Computational rows default to human and all tissues together. action=tissues lists human UBERON tissues. action=sources names the CELLxGENE collections behind the record, at most eight.',
      'A marker_score is CellGuide\'s, not a test run here. description_source gpt is machine-generated. Pass a CL id when you have one. Cell Ontology parents and children stay on ols.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default), cell, markers, tissues, or sources.' },
      query: { type: 'string', description: 'search: a name or synonym, such as acinar. Also accepted as cell_type.' },
      cell_type: { type: 'string', description: 'cell, markers, tissues, sources: a CL id such as CL:0000622, or a name.' },
      id: { type: 'string', description: 'Alias of cell_type.' },
      marker_type: { type: 'string', enum: ['computational', 'canonical'], description: 'markers: computational (default) or canonical.' },
      limit: { type: 'number', description: 'search: at most 15. markers: at most 25.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runCellguide(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `CellGuide ${args.action || 'search'}: ${args.query || args.cell_type || args.id || ''}`.trim(), kind: 'search' }
    },
  }))
}
