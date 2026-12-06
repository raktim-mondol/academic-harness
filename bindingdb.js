/**
 * BindingDB measured affinities.
 *
 * A Ki, Kd, IC50, or EC50 is a value BindingDB stored, in nM. A leading >
 * is above the tested range, not a point measurement. This is not a docking score.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.bindingdb.org/rest'
const ACTIONS = ['ligands', 'targets']
const TYPES = new Set(['Ki', 'Kd', 'IC50', 'EC50'])
const UNIPROT = /^(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})$/
const NOTE = 'A BindingDB affinity is a measured value the database stored, in nM. A leading > means the measurement was above the tested range, not a number to rank. One target row can be a mutant or a complex; read target_name. This is not a docking score. Local chemistry stays on chem_toolkit.'
const TERMS = 'https://www.bindingdb.org/rwd/bind/info.jsp'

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
  return getLimiter(deps?.fetchJson ? 'bindingdb:test' : 'bindingdb', { minIntervalMs: deps?.fetchJson ? 0 : 400 })
}

function stamp(extra) {
  return { source: 'bindingdb', note: NOTE, terms: TERMS, retrieved: new Date().toISOString().slice(0, 10), ...extra }
}

function cap(value, fallback, max, label) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`${label} must be an integer from 1 to ${max}`)
  return n
}

function text(value) {
  if (value == null || value === '') return null
  return String(value)
}

function affinityKey(value) {
  const raw = String(value || '').trim()
  const above = raw.startsWith('>')
  const n = Number(raw.replace(/^[<>]=?/, ''))
  return [above ? 1 : 0, Number.isFinite(n) ? n : Number.POSITIVE_INFINITY]
}

function unwrap(data) {
  if (!data || typeof data !== 'object') return {}
  if (data.affinities || data['bdb.affinities']) return data
  const inner = Object.values(data).find((value) => value && typeof value === 'object' && !Array.isArray(value))
  return inner || {}
}

async function send(deps, exec, path) {
  const result = await pace(deps).run(() => client(deps)(`${API}${path}`, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) remote({ error: `BindingDB error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  return unwrap(result.data)
}

function counts(rows, key) {
  const out = {}
  for (const row of rows) {
    const name = row[key] || 'unknown'
    out[name] = (out[name] || 0) + 1
  }
  return out
}

export async function runBindingdb(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'ligands').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const maxRows = cap(args.max_rows || args.limit, 10, 15, 'max_rows')
    if (action === 'targets') {
      const smiles = String(args.smiles || args.query || '').trim()
      if (!smiles) bad('smiles is required')
      const similarity = args.similarity == null || args.similarity === '' ? 0.85 : Number(args.similarity)
      if (!Number.isFinite(similarity) || similarity < 0.5 || similarity > 1) bad('similarity must be a Tanimoto fraction from 0.5 to 1')
      const root = await send(deps, exec, `/getTargetByCompound?${new URLSearchParams({ smiles, cutoff: String(similarity), response: 'application/json' })}`)
      const rows = (root['bdb.affinities'] || []).map((raw) => ({
        monomer_id: text(raw['bdb.monomerid']),
        smiles: raw['bdb.smiles'] || null,
        ligand_name: raw['bdb.inhibitor'] || null,
        target_name: raw['bdb.target'] || null,
        species: raw['bdb.species'] || null,
        affinity_type: raw['bdb.affinity_type'] || null,
        affinity: text(raw['bdb.affinity']),
        tanimoto: text(raw['bdb.tanimoto']),
      })).sort((a, b) => {
        const key = affinityKey(a.affinity)[0] - affinityKey(b.affinity)[0] || affinityKey(a.affinity)[1] - affinityKey(b.affinity)[1]
        return key || String(a.target_name).localeCompare(String(b.target_name)) || String(a.affinity_type).localeCompare(String(b.affinity_type))
      })
      const hit = text(root['bdb.hit'])
      return stamp({
        action,
        smiles,
        similarity,
        api_hit_count: hit && /^\d+$/.test(hit) ? Number(hit) : null,
        n_rows_by_target: counts(rows, 'target_name'),
        n_rows_total: rows.length,
        truncated: rows.length > maxRows,
        rows: rows.slice(0, maxRows),
      })
    }
    const uniprot = String(args.uniprot || args.accession || args.query || '').trim().toUpperCase()
    if (!UNIPROT.test(uniprot)) bad('uniprot must be an accession such as P00533, without an isoform suffix')
    const cutoff = cap(args.affinity_cutoff_nm, 1000, 10000, 'affinity_cutoff_nm')
    const affinityType = args.affinity_type ? String(args.affinity_type) : null
    if (affinityType && !TYPES.has(affinityType)) bad('affinity_type must be Ki, Kd, IC50, or EC50')
    const root = await send(deps, exec, `/getLigandsByUniprots?${new URLSearchParams({ uniprot, cutoff: String(cutoff), code: '0', response: 'application/json' })}`)
    let rows = (root.affinities || []).map((raw) => ({
      target_name: raw.query || null,
      monomer_id: text(raw.monomerid),
      smiles: raw.smile || null,
      affinity_type: raw.affinity_type || null,
      affinity: text(raw.affinity),
      pmid: text(raw.pmid),
      doi: raw.doi || null,
    })).sort((a, b) => String(a.affinity_type).localeCompare(String(b.affinity_type))
      || affinityKey(a.affinity)[0] - affinityKey(b.affinity)[0]
      || affinityKey(a.affinity)[1] - affinityKey(b.affinity)[1]
      || String(a.monomer_id).localeCompare(String(b.monomer_id)))
    const byType = counts(rows, 'affinity_type')
    if (affinityType) rows = rows.filter((row) => row.affinity_type === affinityType)
    return stamp({
      action,
      uniprot,
      affinity_cutoff_nm: cutoff,
      affinity_type: affinityType,
      n_rows_by_type: byType,
      n_rows_total: rows.length,
      truncated: rows.length > maxRows,
      rows: rows.slice(0, maxRows),
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'targets') return [{ type: 'text', text: `BindingDB analogs: ${value.n_rows_total} measurements, showing ${value.rows?.length ?? 0}.` }]
  return [{ type: 'text', text: `BindingDB ${value.uniprot}: ${value.n_rows_total} measurements at or below ${value.affinity_cutoff_nm} nM, showing ${value.rows?.length ?? 0}.` }]
}

export const name = 'academic-harness-bindingdb'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'bindingdb',
    description: [
      'Look up measured binding affinities in BindingDB. action=ligands lists ligands for one UniProt accession at or below affinity_cutoff_nm, default 1000 and at most 10000. action=targets lists measurements for a SMILES and its 2D analogs at or above a Tanimoto similarity, default 0.85. Both return at most 15 rows after counting the set BindingDB sent.',
      'Values are nanomolar strings and may start with >. A > value is above the tested range. Read n_rows_by_type or n_rows_by_target before treating a short page as complete. This is not a docking score.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'ligands (default) or targets.' },
      uniprot: { type: 'string', description: 'ligands: a UniProt accession such as P00533.' },
      accession: { type: 'string', description: 'ligands: alias of uniprot.' },
      query: { type: 'string', description: 'ligands: alias of uniprot. targets: alias of smiles.' },
      smiles: { type: 'string', description: 'targets: the query structure.' },
      affinity_cutoff_nm: { type: 'number', description: 'ligands: keep measurements at or below this many nM. Default 1000, maximum 10000.' },
      affinity_type: { type: 'string', enum: ['Ki', 'Kd', 'IC50', 'EC50'], description: 'ligands: keep one measurement type.' },
      similarity: { type: 'number', description: 'targets: minimum Tanimoto similarity from 0.5 to 1. Default 0.85.' },
      max_rows: { type: 'number', description: 'How many rows to return, at most 15.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runBindingdb(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `BindingDB ${args.action || 'ligands'}: ${args.uniprot || args.smiles || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
