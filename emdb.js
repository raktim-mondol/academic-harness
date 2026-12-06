/**
 * EMDB map and entry lookup.
 *
 * Search, one entry, one section of that entry, and validation averages.
 * The map file is not downloaded. A fitted PDB id is read with science_source.
 * Local geometry of a saved model stays on structure_toolkit.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, fetchText, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/emdb/api'
const ACTIONS = ['search', 'entry', 'section', 'validation']
const SECTIONS = ['publications', 'map', 'sample', 'imaging']
const QUERY = /^[A-Za-z0-9][A-Za-z0-9 _.:\"[\]()*,+-]{0,499}$/
const NOTE = 'An EMDB record is a deposited map, not a fitted atomic model. Search includes obsoleted entries; keep current_status REL. num_found_released is the released facet, not the length of this page. The map file is not downloaded. Validation figures are EMDB averages, not a per-residue table. A fitted PDB id is an experimental model on science_source.'
const TERMS = 'https://www.ebi.ac.uk/about/terms-of-use'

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

function textClient(deps) {
  return deps?.fetchText || fetchText
}

function pace(deps) {
  return getLimiter(deps?.fetchJson ? 'emdb:test' : 'emdb', { minIntervalMs: deps?.fetchJson ? 0 : 340 })
}

function stamp(extra) {
  return { source: 'emdb', note: NOTE, terms: TERMS, retrieved: new Date().toISOString().slice(0, 10), ...extra }
}

function valueOf(node) {
  if (node && typeof node === 'object' && 'valueOf_' in node) return node.valueOf_
  return node
}

function listify(node) {
  if (node == null) return []
  return Array.isArray(node) ? node : [node]
}

function day(value) {
  if (!value) return null
  return String(value).slice(0, 10)
}

function numberOrNull(value) {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function unit(node) {
  if (!node || typeof node !== 'object') return null
  return { value: numberOrNull(node.valueOf_), units: node.units || null }
}

function emdbId(value) {
  let text = String(value ?? '').trim().toUpperCase()
  if (text.startsWith('EMD-')) text = text.slice(4)
  if (!/^[0-9]{1,8}$/.test(text)) bad(`not an EMDB accession: ${value}`)
  return `EMD-${text}`
}

function idList(value, limit) {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[,\s]+/)
  const ids = []
  for (const item of raw) {
    if (!String(item || '').trim()) continue
    const id = emdbId(item)
    if (!ids.includes(id)) ids.push(id)
  }
  if (!ids.length) bad('emdb_id is required, such as EMD-11638')
  if (ids.length > limit) bad(`at most ${limit} EMDB accessions`)
  return ids
}

function cap(value, fallback, max) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`max_records must be an integer from 1 to ${max}`)
  return n
}

function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const src = String(text || '').replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i += 1) {
    const char = src[i]
    if (quoted) {
      if (char === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i += 1
        } else quoted = false
      } else cell += char
    } else if (char === '"') quoted = true
    else if (char === ',') {
      row.push(cell)
      cell = ''
    } else if (char === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else if (char !== '\r') cell += char
  }
  if (cell.length || row.length) {
    row.push(cell)
    rows.push(row)
  }
  const filled = rows.filter((item) => item.some((part) => part !== ''))
  if (!filled.length) return []
  const [header, ...body] = filled
  return body.map((item) => Object.fromEntries(header.map((name, index) => [name, item[index] ?? ''])))
}

function sortKey(id) {
  const match = String(id || '').match(/(\d+)$/)
  return match ? Number(match[1]) : 0
}

function refValue(refs, kind) {
  for (const item of listify(refs)) {
    if (!item || typeof item !== 'object') continue
    const type = String(item.type_ || item.type || '').toUpperCase()
    if (type.includes(kind)) return valueOf(item) ?? null
    if (kind === 'DOI' && item.doi) return item.doi
    if (kind === 'PMID' && (item.pmid || item.pubmed)) return item.pmid || item.pubmed
  }
  return null
}

function citation(node) {
  const inner = node?.citation_type
  if (!inner || typeof inner !== 'object') return null
  const authors = listify(inner.author).map((item) => valueOf(item)).filter(Boolean)
  const year = numberOrNull(inner.year)
  return {
    title: valueOf(inner.title) || null,
    journal: inner.journal_abbreviation || inner.journal || null,
    journal_full: inner.journal || null,
    year: Number.isInteger(year) ? year : null,
    published: inner.published || null,
    volume: inner.volume || null,
    first_page: inner.first_page || null,
    last_page: inner.last_page || null,
    country: inner.country || null,
    doi: refValue(inner.external_references, 'DOI'),
    pmid: refValue(inner.external_references, 'PMID'),
    first_author: authors[0] || null,
    author_count: authors.length,
    authors: authors.slice(0, 12).map((name, index) => ({ name, order: index + 1 })),
  }
}

function resolutionOf(entry) {
  const determinations = listify(entry?.structure_determination_list?.structure_determination)
  for (const item of determinations) {
    for (const processing of listify(item?.image_processing)) {
      const resolution = processing?.final_reconstruction?.resolution
      const value = numberOrNull(valueOf(resolution))
      if (value != null) {
        return {
          resolution_angstrom: value,
          resolution_method: processing.final_reconstruction.resolution_method || null,
          method: item.method || null,
          aggregation_state: item.aggregation_state || null,
        }
      }
    }
  }
  const first = determinations[0] || {}
  return {
    resolution_angstrom: null,
    resolution_method: null,
    method: first.method || null,
    aggregation_state: first.aggregation_state || null,
  }
}

function names(list) {
  return listify(list).map((item) => valueOf(item?.name)).filter(Boolean).slice(0, 12)
}

function entryRecord(entry, emdbIdValue) {
  const admin = entry?.admin || {}
  const status = valueOf(admin.current_status?.code) || null
  const experiment = resolutionOf(entry)
  const pdb = listify(entry?.crossreferences?.pdb_list?.pdb_reference).map((item) => String(item.pdb_id || '').toLowerCase()).filter(Boolean)
  const map = entry?.map || {}
  const sample = entry?.sample || {}
  return {
    emdb_id: entry?.emdb_id || emdbIdValue,
    title: valueOf(admin.title) || null,
    status,
    is_obsolete: status === 'OBS',
    deposition_date: day(admin.key_dates?.deposition),
    header_release_date: day(admin.key_dates?.header_release),
    map_release_date: day(admin.key_dates?.map_release),
    update_date: day(admin.key_dates?.update),
    method: experiment.method,
    aggregation_state: experiment.aggregation_state,
    resolution_angstrom: experiment.resolution_angstrom,
    resolution_method: experiment.resolution_method,
    sample_name: valueOf(sample.name) || null,
    macromolecule_names: names(sample.macromolecule_list?.macromolecule),
    supramolecule_names: names(sample.supramolecule_list?.supramolecule),
    fitted_pdb_ids: pdb,
    has_fitted_model: pdb.length > 0,
    citation: citation(entry?.crossreferences?.citation_list?.primary_citation),
    map: {
      file: map.file || null,
      size_kbytes: map.size_kbytes ?? null,
      dimensions: map.dimensions || null,
      voxel_size_angstrom: {
        x: unit(map.pixel_spacing?.x),
        y: unit(map.pixel_spacing?.y),
        z: unit(map.pixel_spacing?.z),
      },
    },
  }
}

function publications(entry, emdbIdValue) {
  const list = entry?.crossreferences?.citation_list || {}
  const secondary = listify(list.secondary_citation).map(citation).filter(Boolean).slice(0, 5)
  return { emdb_id: entry?.emdb_id || emdbIdValue, primary_citation: citation(list.primary_citation), secondary_citations: secondary }
}

function mapSection(entry, emdbIdValue) {
  const map = entry?.map || {}
  const contours = listify(map.contour_list?.contour).slice(0, 5).map((item) => ({
    level: item.level ?? null,
    primary: item.primary ?? null,
    source: item.source || null,
  }))
  return {
    emdb_id: entry?.emdb_id || emdbIdValue,
    file: map.file || null,
    format: map.format || null,
    size_kbytes: map.size_kbytes ?? null,
    data_type: map.data_type || null,
    dimensions: map.dimensions || null,
    origin: map.origin || null,
    spacing: map.spacing || null,
    axis_order: map.axis_order || null,
    pixel_spacing_angstrom: {
      x: unit(map.pixel_spacing?.x),
      y: unit(map.pixel_spacing?.y),
      z: unit(map.pixel_spacing?.z),
    },
    cell: map.cell ? {
      a: unit(map.cell.a), b: unit(map.cell.b), c: unit(map.cell.c),
      alpha: unit(map.cell.alpha), beta: unit(map.cell.beta), gamma: unit(map.cell.gamma),
    } : null,
    statistics: map.statistics || null,
    contour_levels: contours,
    space_group: map.symmetry?.space_group ?? null,
    label: map.label || null,
  }
}

function macromolecule(item) {
  const refs = listify(item?.sequence?.external_references || item?.sequence)
  return {
    id: item.macromolecule_id ?? null,
    name: valueOf(item.name) || null,
    number_of_copies: item.number_of_copies ?? null,
    molecular_weight: item.molecular_weight?.theoretical ? unit(item.molecular_weight.theoretical) : null,
    organism: valueOf(item.natural_source?.organism) || null,
    ncbi_taxid: item.natural_source?.organism?.ncbi ?? null,
    sequence_external_references: refs.filter((ref) => ref && ref.valueOf_).slice(0, 5).map((ref) => ({
      type: ref.type_ || null,
      id: valueOf(ref),
    })),
  }
}

function sampleSection(entry, emdbIdValue) {
  const sample = entry?.sample || {}
  return {
    emdb_id: entry?.emdb_id || emdbIdValue,
    name: valueOf(sample.name) || null,
    macromolecules: listify(sample.macromolecule_list?.macromolecule).slice(0, 15).map(macromolecule),
    supramolecules: listify(sample.supramolecule_list?.supramolecule).slice(0, 8).map((item) => ({
      id: item.supramolecule_id ?? null,
      name: valueOf(item.name) || null,
      parent: item.parent ?? null,
    })),
  }
}

function imagingSection(entry, emdbIdValue) {
  const determination = listify(entry?.structure_determination_list?.structure_determination)[0] || {}
  const microscopy = listify(determination.microscopy_list?.microscopy).slice(0, 3).map((item) => ({
    id: item.microscopy_id ?? null,
    microscope: item.microscope || null,
    electron_source: item.electron_source || null,
    illumination_mode: item.illumination_mode || null,
    imaging_mode: item.imaging_mode || null,
    nominal_magnification: item.nominal_magnification ?? null,
    specimen_holder_model: item.specimen_holder_model || null,
    cooling_holder_cryogen: item.cooling_holder_cryogen || null,
    acceleration_voltage: unit(item.acceleration_voltage),
    nominal_cs: unit(item.nominal_cs),
    nominal_defocus_min: unit(item.nominal_defocus_min),
    nominal_defocus_max: unit(item.nominal_defocus_max),
    image_recordings: listify(item.image_recording_list?.image_recording).slice(0, 2).map((recording) => ({
      id: recording.image_recording_id ?? null,
      detector: valueOf(recording.film_or_detector_model) || null,
      average_electron_dose_per_image: unit(recording.average_electron_dose_per_image),
    })),
  }))
  const preparations = listify(determination.specimen_preparation_list?.specimen_preparation).slice(0, 2).map((item) => ({
    id: item.preparation_id ?? null,
    buffer: item.buffer ? { ph: item.buffer.ph ?? null, details: item.buffer.details || null } : null,
    grid: item.grid ? { material: item.grid.material || null, mesh: item.grid.mesh ?? null, model: item.grid.model || null } : null,
    vitrification: item.vitrification ? {
      cryogen_name: item.vitrification.cryogen_name || null,
      instrument: item.vitrification.instrument || null,
      chamber_humidity: unit(item.vitrification.chamber_humidity),
      chamber_temperature: unit(item.vitrification.chamber_temperature),
    } : null,
  }))
  return { emdb_id: entry?.emdb_id || emdbIdValue, method: determination.method || null, microscopy, specimen_preparations: preparations }
}

const SECTION_READERS = { publications, map: mapSection, sample: sampleSection, imaging: imagingSection }

function validationRecord(payload, emdbIdValue) {
  const numeric = emdbIdValue.replace(/^EMD-/, '')
  const block = payload?.[numeric] || payload?.[emdbIdValue] || null
  if (!block || typeof block !== 'object') return { emdb_id: emdbIdValue, has_validation_analysis: false }
  return {
    emdb_id: emdbIdValue,
    has_validation_analysis: true,
    resolution_angstrom: block.resolution?.value ?? null,
    qscore_average: block.qscore?.allmodels_average_qscore ?? null,
    atom_inclusion_average: block.atom_inclusion_by_level?.average_ai_allmodels ?? null,
    recommended_contour_level: block.recommended_contour_level?.recl ?? null,
    predicated_contour_level: block.predicated_contour_level?.primary?.value ?? null,
    model_map_ratio: block.model_map_ratio || null,
    model_volume: block.model_volume?.volume ?? null,
    mask_volume: block.mask_volume?.volume ?? null,
    surface_ratio: block.surface_ratio || null,
    relion_mask_coverage_average: block.relion_mask_coverage?.average ?? null,
    available_blocks: Object.keys(block).sort(),
  }
}

async function sendJson(deps, exec, url) {
  return pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
}

async function sendText(deps, exec, url) {
  return pace(deps).run(() => textClient(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'text/csv', 'User-Agent': searchUserAgent() },
  }))
}

function failed(result, label) {
  if (result.ok) return null
  if (result.status === 404) return 'not_found'
  remote({ error: `EMDB ${label} error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  return null
}

async function readEntries(deps, exec, ids, reader) {
  const records = []
  for (const id of ids) {
    const result = await sendJson(deps, exec, `${API}/entry/${encodeURIComponent(id)}`)
    const state = failed(result, 'entry')
    if (state === 'not_found' || (result.ok && !result.data)) {
      records.push({ emdb_id: id, error: 'not_found' })
      continue
    }
    records.push(reader(result.data, id))
  }
  return records
}

export async function runEmdb(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'search') {
      const query = String(args.query || '').trim()
      if (!query) bad('query is required')
      if (!QUERY.test(query)) bad('query must be a Solr expression of letters, digits, spaces, and _ . : " [ ] ( ) * , + -')
      const maxRecords = cap(args.max_records, 15, 50)
      const facet = await sendJson(deps, exec, `${API}/facet/${encodeURIComponent(query)}?${new URLSearchParams({ field: 'current_status' })}`)
      const facetState = failed(facet, 'facet')
      if (facetState) remote({ error: 'EMDB facet was not found for this query', status: facet.status })
      const counts = facet.data?.current_status || {}
      const released = Object.entries(counts).reduce((sum, [key, value]) => sum + (String(key).toLowerCase() === 'rel' ? Number(value) || 0 : 0), 0)
      const fields = 'emdb_id,title,resolution,structure_determination_method,fitted_pdbs,current_status,release_date'
      const page = await sendText(deps, exec, `${API}/search/${encodeURIComponent(query)}?${new URLSearchParams({ rows: String(maxRecords), page: '1', fl: fields })}`)
      const pageState = failed(page, 'search')
      if (pageState === 'not_found') {
        return stamp({ action, query, num_found_released: released, rows_retrieved: 0, rows_by_status: {}, released_complete: released === 0, records: [], truncated: false })
      }
      const records = parseCsv(page.data).sort((a, b) => sortKey(a.emdb_id) - sortKey(b.emdb_id))
      const rowsByStatus = {}
      for (const row of records) {
        const status = row.current_status || 'UNKNOWN'
        rowsByStatus[status] = (rowsByStatus[status] || 0) + 1
      }
      return stamp({
        action,
        query,
        num_found_released: released,
        rows_retrieved: records.length,
        rows_by_status: rowsByStatus,
        released_complete: (rowsByStatus.REL || 0) === released,
        records,
        truncated: records.length < released || records.length >= maxRecords,
        max_records: maxRecords,
      })
    }
    const ids = idList(args.emdb_id || args.id, 5)
    if (action === 'entry') {
      return stamp({ action, n_requested: ids.length, records: await readEntries(deps, exec, ids, entryRecord) })
    }
    if (action === 'section') {
      const section = String(args.section || '').trim()
      if (!SECTIONS.includes(section)) bad(`section must be one of ${SECTIONS.join(', ')}`)
      return stamp({ action, section, n_requested: ids.length, records: await readEntries(deps, exec, ids, SECTION_READERS[section]) })
    }
    const records = []
    for (const id of ids) {
      const result = await sendJson(deps, exec, `${API}/analysis/${encodeURIComponent(id)}`)
      const state = failed(result, 'validation')
      if (state === 'not_found' || (result.ok && !result.data)) {
        records.push({ emdb_id: id, has_validation_analysis: false, error: 'not_found' })
        continue
      }
      const record = validationRecord(result.data, id)
      if (!record.has_validation_analysis) records.push({ ...record, error: 'not_found' })
      else records.push(record)
    }
    return stamp({ action, n_requested: ids.length, records })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'search') return [{ type: 'text', text: `EMDB ${value.query}: ${value.rows_retrieved} on this page, ${value.num_found_released} released.` }]
  if (value.action === 'validation') {
    const row = value.records?.[0]
    return [{ type: 'text', text: row?.has_validation_analysis ? `${row.emdb_id}: Q-score ${row.qscore_average}.` : 'EMDB validation not found' }]
  }
  const row = value.records?.[0]
  return [{ type: 'text', text: row && !row.error ? `${row.emdb_id}: ${row.title || value.section || 'record'}.` : 'EMDB entry not found' }]
}

export const name = 'academic-harness-emdb'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'emdb',
    description: [
      'Look up Electron Microscopy Data Bank maps and entries. action=search runs one Solr page (at most 50 rows) and reports the released-entry facet separately. action=entry reads up to five accessions (EMD-11638, emd-11638, or 11638). action=section reads publications, map, sample, or imaging from the same entry. action=validation reads average Q-score, atom inclusion, and contour summaries.',
      'Search includes obsoleted entries. A map file is not downloaded. A fitted PDB id is an experimental model for science_source. Local geometry of a saved coordinate file stays on structure_toolkit. Validation does not return per-residue tables.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default), entry, section, or validation.' },
      query: { type: 'string', description: 'search: a Solr query, such as title:"apoferritin" AND resolution:[0 TO 2].' },
      emdb_id: { type: 'string', description: 'entry, section, or validation: one accession or a comma-separated list of up to five.' },
      id: { type: 'string', description: 'Alias of emdb_id.' },
      section: { type: 'string', enum: SECTIONS, description: 'section: publications, map, sample, or imaging.' },
      max_records: { type: 'number', description: 'search: rows on the one page returned, at most 50. Default 15.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runEmdb(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `EMDB ${args.action || 'search'}: ${args.query || args.emdb_id || args.id || ''}`.trim(), kind: 'search' }
    },
  }))
}
