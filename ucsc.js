/**
 * UCSC Genome Browser API: sequence, chromosome sizes, track names, and a
 * short slice of one track.
 *
 * Keyless JSON at api.genome.ucsc.edu. Coordinates are the UCSC convention:
 * a chr prefix, and a 0-based half-open interval. An Ensembl start is one
 * base higher. Track licenses differ. Cite the genome and the track.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://api.genome.ucsc.edu'
const ACTIONS = ['sequence', 'chromosomes', 'tracks', 'track']
const MAX_SEQUENCE = 2000
const MAX_SPAN = 2000000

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
  return getLimiter(test ? 'ucsc:test' : 'ucsc', { minIntervalMs: test ? 0 : 300 })
}

function genomeOf(value) {
  const text = String(value || 'hg38').trim()
  if (!/^[A-Za-z0-9._-]{2,30}$/.test(text)) bad('genome must look like hg38')
  return text
}

function chromOf(value) {
  const text = String(value || '').trim()
  if (!text) bad('chrom is required')
  const chrom = text.toLowerCase().startsWith('chr') ? text : `chr${text}`
  if (!/^chr[A-Za-z0-9_]+$/.test(chrom)) bad('chrom must look like chr17')
  return chrom
}

function coord(value, name) {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0) bad(`${name} must be a non-negative integer`)
  return n
}

function capInt(value, name, fallback, max) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`${name} must be a positive integer`)
  if (n > max) bad(`${name} must be at most ${max}`)
  return n
}

function windowOf(args) {
  const start = coord(args.start, 'start')
  const end = coord(args.end, 'end')
  if (end <= start) bad('end must be greater than start')
  return { start, end, span: end - start }
}

async function get(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    if (result.error === 'aborted') remote({ error: 'request cancelled' })
    remote({ error: `UCSC API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.data?.error ?? result.error })
  }
  if (result.data?.error) remote({ error: `UCSC rejected the request: ${result.data.error}` })
  return { url, data: result.data }
}

function stamp(extra) {
  return {
    source: 'ucsc',
    retrieved: new Date().toISOString().slice(0, 10),
    coordinates: 'UCSC coordinates: chromosome names use a chr prefix, and start is 0-based while end is excluded. An Ensembl start is one higher.',
    ...extra,
  }
}

function leaves(node, prefix, out) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return
  const label = node.shortLabel || node.longLabel
  if (label && (node.type || node.bigDataUrl || node.visibility)) {
    out.push({
      track: prefix,
      short_label: node.shortLabel || null,
      long_label: node.longLabel || null,
      type: node.type || null,
    })
  }
  for (const [key, value] of Object.entries(node)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && key !== 'superTrack') {
      if (value.shortLabel || value.longLabel || value.type) leaves(value, key, out)
    }
  }
}

function itemOf(row) {
  return {
    chrom: row.chrom || null,
    start: row.chromStart ?? row.start ?? null,
    end: row.chromEnd ?? row.end ?? null,
    name: row.name || row.name2 || null,
    strand: row.strand || null,
    score: row.score ?? null,
  }
}

export async function runUcsc(args, exec, deps = {}) {
  try {
    const action = String(args.action || '').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const genome = genomeOf(args.genome)
    if (action === 'sequence') {
      const chrom = chromOf(args.chrom)
      const { start, end, span } = windowOf(args)
      if (span > MAX_SEQUENCE) bad(`sequence window must be at most ${MAX_SEQUENCE} bases`)
      const page = await get(deps, exec, `${API}/getData/sequence?genome=${genome}&chrom=${chrom}&start=${start}&end=${end}`)
      return stamp({
        action, genome, chrom, start, end,
        length: page.data?.dna?.length ?? null,
        sequence: page.data?.dna || null,
        license_note: 'Sequence comes from the assembly named by genome. Cite UCSC and that assembly.',
        source_url: page.url,
      })
    }
    if (action === 'chromosomes') {
      const filter = String(args.filter_text || '').trim().toLowerCase()
      const maxRecords = capInt(args.max_records, 'max_records', 30, 80)
      const page = await get(deps, exec, `${API}/list/chromosomes?genome=${genome}`)
      const chroms = page.data?.chromosomes || page.data?.chroms || {}
      let rows = Object.entries(chroms).map(([name, size]) => ({ chrom: name, size }))
      if (filter) rows = rows.filter((row) => row.chrom.toLowerCase().includes(filter))
      else rows = rows.filter((row) => /^chr(\d+|X|Y|M)$/.test(row.chrom))
      return stamp({
        action, genome,
        count: rows.length,
        truncated: rows.length > maxRecords,
        chromosomes: rows.slice(0, maxRecords),
        note: filter ? null : 'Without filter_text only chr1–chr22, chrX, chrY, and chrM are returned. Alt and random contigs are omitted.',
        source_url: page.url,
      })
    }
    if (action === 'tracks') {
      const filter = String(args.filter_text || '').trim().toLowerCase()
      if (!filter) bad('tracks needs filter_text, such as knownGene, ClinVar, or phyloP. The full track list is too large to return.')
      const maxRecords = capInt(args.max_records, 'max_records', 15, 40)
      const page = await get(deps, exec, `${API}/list/tracks?genome=${encodeURIComponent(genome)}&trackLeavesOnly=1`)
      const found = []
      leaves(page.data?.tracks || page.data, '', found)
      const matched = found.filter((row) => `${row.track} ${row.short_label || ''} ${row.long_label || ''}`.toLowerCase().includes(filter))
      return stamp({
        action, genome, filter_text: filter,
        count: matched.length,
        truncated: matched.length > maxRecords,
        tracks: matched.slice(0, maxRecords),
        source_url: page.url,
      })
    }
    const track = String(args.track || '').trim()
    if (!track) bad('track is required')
    const chrom = chromOf(args.chrom)
    const { start, end, span } = windowOf(args)
    if (span > MAX_SPAN) bad(`track window must be at most ${MAX_SPAN} bases`)
    const maxRecords = capInt(args.max_records, 'max_records', 15, 40)
    const page = await get(deps, exec, `${API}/getData/track?genome=${genome}&track=${encodeURIComponent(track)}&chrom=${chrom}&start=${start}&end=${end}&maxItemsOutput=${maxRecords}`)
    const rows = Array.isArray(page.data?.[track]) ? page.data[track] : []
    return stamp({
      action, genome, track, chrom, start, end,
      count: page.data?.itemsReturned ?? rows.length,
      truncated: page.data?.maxItemsLimit === true || (page.data?.itemsReturned ?? rows.length) > rows.length,
      items: rows.slice(0, maxRecords).map(itemOf),
      license_note: 'A track can have its own terms. Cite UCSC, the genome, and the track name. Do not treat a track item as a paper.',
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
  if (value.action === 'sequence') return [{ type: 'text', text: `${value.genome} ${value.chrom}:${value.start}-${value.end} · ${value.length} bases` }]
  if (value.action === 'track') return [{ type: 'text', text: `${value.track}: ${value.items?.length || 0} item(s)` }]
  return [{ type: 'text', text: `UCSC ${value.action}: ${value.count ?? 0}` }]
}

export const name = 'academic-harness-ucsc'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'ucsc',
    description: [
      'Read the UCSC Genome Browser API for one assembly. genome defaults to hg38.',
      'Coordinates use a chr prefix and a 0-based half-open interval. An Ensembl start is one base higher.',
      'action=sequence returns at most 2000 bases. action=chromosomes lists primary chromosome sizes unless filter_text is set. action=tracks needs filter_text, such as knownGene or phyloP, because the full list is large. action=track returns a capped slice of one track in a window of at most 2 million bases.',
      'Cite UCSC, the genome, and the track. Track terms differ. A track item is not a paper.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, required: true, description: 'sequence, chromosomes, tracks, or track.' },
      genome: { type: 'string', description: 'UCSC assembly database, such as hg38. Default hg38.' },
      chrom: { type: 'string', description: 'Chromosome, such as chr17. A missing chr prefix is added.' },
      start: { type: 'number', description: '0-based start. Used by sequence and track.' },
      end: { type: 'number', description: 'End, excluded. Used by sequence and track.' },
      track: { type: 'string', description: 'track: a track name from action=tracks, such as knownGene.' },
      filter_text: { type: 'string', description: 'chromosomes or tracks: case-insensitive substring. Required for tracks.' },
      max_records: { type: 'number', description: 'Cap on returned chromosomes, tracks, or track items.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runUcsc(args, exec)
    },
    presentCall(args) {
      const subject = args.track || args.chrom || args.filter_text || args.genome || ''
      return { card: 'generic', title: `UCSC ${args.action || ''}: ${subject}`.trim(), kind: 'search' }
    },
  }))
}
