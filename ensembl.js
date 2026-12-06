/**
 * Ensembl REST: gene lookup, cross-references, orthologs, sequence, region
 * overlap, and a short variant consequence.
 *
 * Keyless JSON at rest.ensembl.org. A symbol lookup is for one species
 * (human unless you say otherwise). Sequence and overlap lists are capped.
 * This is not a BioMart table and not a population frequency.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://rest.ensembl.org'
const ACTIONS = ['lookup', 'xrefs', 'homology', 'sequence', 'overlap', 'vep']
const SPECIES = { human: 'homo_sapiens', mouse: 'mus_musculus', rat: 'rattus_norvegicus', zebrafish: 'danio_rerio' }
const HOMOLOGY = ['orthologues', 'paralogues', 'projections']
const SEQ_TYPES = ['genomic', 'cdna', 'cds', 'protein']
const FEATURES = ['gene', 'transcript', 'exon', 'cds', 'regulatory']
const SEQ_CAP = 1500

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
  return getLimiter(test ? 'ensembl:test' : 'ensembl', { minIntervalMs: test ? 0 : 200 })
}

function required(value, name) {
  const text = String(value ?? '').trim()
  if (!text) bad(`${name} is required`)
  return text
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

function speciesOf(value) {
  const text = String(value || 'homo_sapiens').trim().toLowerCase().replace(/\s+/g, '_')
  const species = SPECIES[text] || text
  if (!/^[a-z0-9_]+$/.test(species)) bad('species must look like homo_sapiens, or human, mouse, rat, or zebrafish')
  return species
}

function regionOf(value) {
  const text = required(value, 'region').replace(/^chr/i, '')
  if (!/^(?:\d+|X|Y|MT):\d+-\d+$/.test(text)) bad('region must look like 17:7661779-7687550')
  return text
}

function enumOf(value, name, allowed, fallback) {
  const text = optional(value) || fallback
  if (!allowed.includes(text)) bad(`${name} must be one of ${allowed.join(', ')}`)
  return text
}

async function get(deps, exec, path) {
  const url = `${API}${path}`
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': searchUserAgent(),
    },
  }))
  if (!result.ok) {
    if (result.error === 'aborted') remote({ error: 'request cancelled' })
    if (result.status === 404) return { url, data: null, missing: true }
    if (result.status === 400) remote({ error: `Ensembl rejected the request${result.detail ? `: ${result.detail}` : ''}` })
    remote({ error: `Ensembl API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  }
  return { url, data: result.data, missing: false }
}

function stamp(extra) {
  return {
    source: 'ensembl',
    license: 'Ensembl annotation is free to use. Cite Ensembl and the species assembly on the record.',
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

function geneRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  return {
    id: raw.id || null,
    display_name: raw.display_name || null,
    description: raw.description || null,
    biotype: raw.biotype || null,
    species: raw.species || null,
    assembly: raw.assembly_name || null,
    seq_region: raw.seq_region_name || null,
    start: raw.start ?? null,
    end: raw.end ?? null,
    strand: raw.strand ?? null,
    object_type: raw.object_type || null,
  }
}

function queryOf(params) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== '') search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

async function lookup(args, exec, deps) {
  const id = optional(args.id)
  const symbol = optional(args.symbol)
  if (!id && !symbol) bad('lookup needs an id or a symbol')
  const species = speciesOf(args.species)
  const path = id
    ? `/lookup/id/${encodeURIComponent(id)}`
    : `/lookup/symbol/${species}/${encodeURIComponent(symbol)}`
  const page = await get(deps, exec, path)
  return stamp({
    action: 'lookup',
    species,
    found: !page.missing && Boolean(page.data?.id),
    record: page.missing ? null : geneRecord(page.data),
    source_url: page.url,
  })
}

async function xrefs(args, exec, deps) {
  const id = optional(args.id)
  const symbol = optional(args.symbol)
  if (!id && !symbol) bad('xrefs needs an id or a symbol')
  const species = speciesOf(args.species)
  const external = optional(args.external_db)
  const maxRecords = capInt(args.max_records, 'max_records', 25, 80)
  const path = id
    ? `/xrefs/id/${encodeURIComponent(id)}${queryOf({ external_db: external })}`
    : `/xrefs/symbol/${species}/${encodeURIComponent(symbol)}${queryOf({ external_db: external })}`
  const page = await get(deps, exec, path)
  const rows = Array.isArray(page.data) ? page.data : []
  const counts = {}
  for (const row of rows) {
    const name = row.dbname || 'unknown'
    counts[name] = (counts[name] || 0) + 1
  }
  const records = rows.slice(0, maxRecords).map((row) => ({
    db: row.dbname || null,
    primary_id: row.primary_id || null,
    display_id: row.display_id || null,
    description: row.description || null,
  }))
  return stamp({
    action: 'xrefs',
    found: !page.missing,
    count: rows.length,
    db_counts: counts,
    truncated: rows.length > records.length,
    records,
    source_url: page.url,
    note: 'These are identifier links, not proof that two records describe the same molecule in every field.',
  })
}

async function homology(args, exec, deps) {
  const id = optional(args.id)
  const symbol = optional(args.symbol)
  if (!id && !symbol) bad('homology needs an id or a symbol')
  const species = speciesOf(args.species)
  const type = enumOf(args.homology_type, 'homology_type', HOMOLOGY, 'orthologues')
  const target = optional(args.target_species)
  const maxRecords = capInt(args.max_records, 'max_records', 15, 50)
  const path = id
    ? `/homology/id/${species}/${encodeURIComponent(id)}`
    : `/homology/symbol/${species}/${encodeURIComponent(symbol)}`
  const page = await get(deps, exec, `${path}${queryOf({ type, format: 'condensed', target_species: target ? speciesOf(target) : null })}`)
  const rows = page.data?.data?.[0]?.homologies || []
  const records = rows.slice(0, maxRecords).map((row) => ({
    type: row.type || null,
    species: row.species || null,
    gene_id: row.id || null,
    protein_id: row.protein_id || null,
    method: row.method_link_type || null,
  }))
  return stamp({
    action: 'homology',
    homology_type: type,
    count: rows.length,
    truncated: rows.length > records.length,
    records,
    source_url: page.url,
  })
}

async function sequence(args, exec, deps) {
  const id = optional(args.id)
  const region = optional(args.region)
  if (!id && !region) bad('sequence needs an id or a region')
  const species = speciesOf(args.species)
  const seqType = enumOf(args.seq_type, 'seq_type', SEQ_TYPES, 'genomic')
  const path = id
    ? `/sequence/id/${encodeURIComponent(id)}${queryOf({ type: seqType })}`
    : `/sequence/region/${species}/${regionOf(region)}`
  const page = await get(deps, exec, path)
  const seq = page.data?.seq || null
  return stamp({
    action: 'sequence',
    found: Boolean(seq),
    id: page.data?.id || id || null,
    molecule: page.data?.molecule || seqType,
    length: seq ? seq.length : null,
    truncated: Boolean(seq && seq.length > SEQ_CAP),
    sequence: seq ? seq.slice(0, SEQ_CAP) : null,
    source_url: page.url,
  })
}

async function overlap(args, exec, deps) {
  const region = regionOf(args.region)
  const species = speciesOf(args.species)
  const feature = enumOf(args.feature, 'feature', FEATURES, 'gene')
  const maxRecords = capInt(args.max_records, 'max_records', 25, 80)
  const page = await get(deps, exec, `/overlap/region/${species}/${region}${queryOf({ feature })}`)
  const rows = Array.isArray(page.data) ? page.data : []
  const records = rows.slice(0, maxRecords).map((row) => ({
    id: row.id || row.gene_id || null,
    name: row.external_name || row.id || null,
    feature: row.feature_type || feature,
    biotype: row.biotype || null,
    start: row.start ?? null,
    end: row.end ?? null,
    strand: row.strand ?? null,
  }))
  return stamp({
    action: 'overlap',
    region,
    feature,
    count: rows.length,
    truncated: rows.length > records.length,
    records,
    source_url: page.url,
  })
}

async function vep(args, exec, deps) {
  const species = speciesOf(args.species)
  const variant = optional(args.variant_id)
  const region = optional(args.region)
  const allele = optional(args.allele)
  let path
  if (variant) path = `/vep/${species}/id/${encodeURIComponent(variant)}`
  else if (region && allele) path = `/vep/${species}/region/${regionOf(region)}/${encodeURIComponent(allele)}`
  else bad('vep needs a variant_id, or a region and an allele')
  const maxRecords = capInt(args.max_records, 'max_records', 10, 25)
  const page = await get(deps, exec, path)
  const hit = Array.isArray(page.data) ? page.data[0] : null
  const transcripts = (hit?.transcript_consequences || []).slice(0, maxRecords).map((row) => ({
    transcript_id: row.transcript_id || null,
    gene_symbol: row.gene_symbol || null,
    impact: row.impact || null,
    consequences: row.consequence_terms || [],
    hgvsp: row.hgvsp || null,
  }))
  return stamp({
    action: 'vep',
    found: Boolean(hit),
    most_severe_consequence: hit?.most_severe_consequence || null,
    transcript_count: hit?.transcript_consequences?.length ?? transcripts.length,
    truncated: (hit?.transcript_consequences?.length || 0) > transcripts.length,
    transcripts,
    source_url: page.url,
    note: 'A consequence is a prediction for the reference assembly. It is not a clinical classification and not a population frequency.',
  })
}

export async function runEnsembl(args, exec, deps = {}) {
  try {
    const action = String(args.action || '').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'lookup') return await lookup(args, exec, deps)
    if (action === 'xrefs') return await xrefs(args, exec, deps)
    if (action === 'homology') return await homology(args, exec, deps)
    if (action === 'sequence') return await sequence(args, exec, deps)
    if (action === 'overlap') return await overlap(args, exec, deps)
    return await vep(args, exec, deps)
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'lookup') {
    const record = value.record
    return [{ type: 'text', text: value.found ? `${record.display_name || record.id} · ${record.id} · ${record.seq_region}:${record.start}-${record.end}` : 'Ensembl lookup: not found' }]
  }
  if (value.action === 'vep') return [{ type: 'text', text: value.found ? `Most severe consequence: ${value.most_severe_consequence}` : 'VEP: not found' }]
  const count = value.count ?? value.records?.length ?? value.length ?? 0
  return [{ type: 'text', text: `Ensembl ${value.action}: ${count}` }]
}

export const name = 'academic-harness-ensembl'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'ensembl',
    description: [
      'Look up genes on Ensembl: symbol or stable id, cross-references, orthologs, sequence, features in a region, and a short variant consequence.',
      'action=lookup takes a symbol or an id. species defaults to homo_sapiens. human, mouse, rat, and zebrafish are accepted names.',
      'action=xrefs lists external ids for a symbol or an Ensembl id. db_counts covers every returned link. The record list is capped.',
      'action=homology lists orthologues by default. Pass target_species to keep one species. action=sequence returns a capped sequence for an id or a region such as 17:7661779-7687550.',
      'action=overlap lists genes in a region. action=vep reads one variant id, or a region plus an allele. The consequence is a prediction, not a clinical classification.',
      'A UniProt accession maps to an Ensembl gene with science_source resolve to ensembl. Papers are pubmed_search. This is not a BioMart export.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, required: true, description: 'lookup, xrefs, homology, sequence, overlap, or vep.' },
      symbol: { type: 'string', description: 'Gene symbol, such as TP53. Used by lookup, xrefs, and homology.' },
      id: { type: 'string', description: 'Ensembl stable id. Used by lookup, xrefs, homology, and sequence.' },
      species: { type: 'string', description: 'Species. Default homo_sapiens. Also human, mouse, rat, zebrafish.' },
      external_db: { type: 'string', description: 'xrefs: limit links to one external database name.' },
      homology_type: { type: 'string', enum: HOMOLOGY, description: 'homology: orthologues (default), paralogues, or projections.' },
      target_species: { type: 'string', description: 'homology: keep orthologs in this species only.' },
      region: { type: 'string', description: 'Genomic region, such as 17:7661779-7687550. A leading chr is removed.' },
      seq_type: { type: 'string', enum: SEQ_TYPES, description: 'sequence by id: genomic (default), cdna, cds, or protein.' },
      feature: { type: 'string', enum: FEATURES, description: 'overlap: gene (default), transcript, exon, cds, or regulatory.' },
      variant_id: { type: 'string', description: 'vep: a variant id such as rs1042522.' },
      allele: { type: 'string', description: 'vep with a region: the alternate allele.' },
      max_records: { type: 'number', description: 'Cap on returned rows. Counts still cover the full response when Ensembl sent it.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runEnsembl(args, exec)
    },
    presentCall(args) {
      const subject = args.symbol || args.id || args.variant_id || args.region || ''
      return { card: 'generic', title: `Ensembl ${args.action || ''}: ${subject}`.trim(), kind: 'search' }
    },
  }))
}
