/**
 * ZINC22 purchasable-compound lookup through CartBlanche22.
 *
 * A hit says a compound is listed and which catalogs name it. It is not a
 * docking run, and no 3D file is downloaded.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://cartblanche22.docking.org'
const FILES = 'https://files.docking.org/zinc22/'
const ACTIONS = ['smiles', 'id', 'supplier', 'files']
const ZINC_ID = /^ZINC[A-Za-z]?\d+$/
const TRANCHE = /^H(\d{2})([PM])(\d{3})$/
const NOTE = 'A ZINC record says the compound is listed in a ZINC release and names the catalogs on that record. A catalog can be make-on-demand or an annotation set, not stock on a shelf. An empty catalogs field names no seller. dist 0 can still match a stereoisomer. This is not a docking run. The 3D files are not downloaded.'
const TERMS = 'https://zinc.docking.org/'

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
  return getLimiter(deps?.fetchJson ? 'zinc:test' : 'zinc', { minIntervalMs: deps?.fetchJson ? 0 : 400 })
}

function stamp(extra) {
  return { source: 'zinc', note: NOTE, terms: TERMS, retrieved: new Date().toISOString().slice(0, 10), ...extra }
}

function list(value, limit, label, pattern) {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[,\s]+/)
  const out = []
  for (const item of raw) {
    const text = String(item || '').trim()
    if (!text) continue
    if (pattern && !pattern.test(text)) bad(`${label} is not valid: ${text}`)
    if (!out.includes(text)) out.push(text)
  }
  if (!out.length) bad(`${label} is required`)
  if (out.length > limit) bad(`at most ${limit} ${label}s`)
  return out
}

function bound(value, fallback, max, label) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 0 || n > max) bad(`${label} must be an integer from 0 to ${max}`)
  return n
}

function cap(value, fallback, max, label) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`${label} must be an integer from 1 to ${max}`)
  return n
}

function trancheProperties(name) {
  const match = String(name || '').match(TRANCHE)
  if (!match) return null
  const sign = match[2] === 'M' ? -1 : 1
  return { heavy_atoms: Number(match[1]), logp: sign * Number(match[3]) / 100 }
}

function record(row) {
  const catalogs = Array.isArray(row.catalogs) ? row.catalogs : String(row.catalogs || '').split(/[,\s]+/).filter(Boolean)
  const tranche = row.tranche_name || row.tranche || null
  return {
    zinc_id: row.zinc_id || null,
    smiles: row.smiles || null,
    tranche_name: tranche,
    catalogs,
    source: row.source || null,
    supplier_code: row.supplier_code || null,
    tranche_properties: trancheProperties(tranche),
  }
}

async function postForm(deps, exec, path, fields) {
  const result = await pace(deps).run(() => client(deps)(`${API}${path}`, {
    method: 'POST',
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: {
      Accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
      'User-Agent': searchUserAgent(),
    },
    body: new URLSearchParams(fields).toString(),
  }))
  if (!result.ok) remote({ error: `ZINC submit error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  if (!result.data?.task) remote({ error: 'ZINC did not return a task id' })
  return String(result.data.task)
}

async function poll(deps, exec, task) {
  let last = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await pace(deps).run(() => client(deps)(`${API}/search/result/${encodeURIComponent(task)}`, {
      signal: exec?.signal,
      timeoutMs: 60000,
      headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
    }))
    if (!result.ok) {
      if (result.status === 429 || result.status >= 500) {
        last = result
        continue
      }
      remote({ error: `ZINC poll error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
    }
    const status = result.data?.status
    if (status === 'FAILURE') remote({ error: `ZINC task ${task} failed`, task_id: task })
    if (status === 'SUCCESS' || (status == null && result.data && 'result' in result.data)) return result.data
    last = result.data
    if (deps?.fetchJson) break
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  return { pending: true, task_id: task, last }
}

function page(payload, maxResults, query) {
  const result = payload.result
  const grouped = Array.isArray(result) ? { zinc22: result } : (result && typeof result === 'object' ? result : {})
  const sources = ['zinc22', 'zinc20', ...Object.keys(grouped).filter((key) => key !== 'zinc22' && key !== 'zinc20' && key !== 'zinc22_missing' && key !== 'logs')]
  const records = []
  const sourceCounts = {}
  for (const source of sources) {
    const rows = Array.isArray(grouped[source]) ? grouped[source] : []
    if (!rows.length && !(source in grouped)) continue
    sourceCounts[source] = rows.length
    records.push(...rows.filter((row) => row && typeof row === 'object').map((row) => record({ ...row, source })))
  }
  return {
    query,
    total_available: records.length,
    returned_count: Math.min(records.length, maxResults),
    truncated: records.length > maxResults,
    source_counts: sourceCounts,
    records: records.slice(0, maxResults),
    server_missing: grouped.zinc22_missing || null,
  }
}

async function lookup(deps, exec, args, path, fields, query, maxResults) {
  const task = args.task_id ? String(args.task_id).trim() : await postForm(deps, exec, path, fields)
  if (args.task_id && !/^[A-Za-z0-9-]{8,80}$/.test(task)) bad('task_id is not a ZINC task id')
  const payload = await poll(deps, exec, task)
  const action = String(args.action || 'smiles')
  if (payload.pending) {
    return stamp({ action, ...query, state: 'pending', task_id: task, records: [], note: `${NOTE} The search is still running. Call again with this task_id.` })
  }
  return stamp({ action, ...page(payload, maxResults, query), task_id: task })
}

export async function runZinc(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'smiles').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const maxResults = cap(args.max_results || args.limit, 8, 15, 'max_results')
    if (action === 'smiles') {
      const smiles = String(args.smiles || args.query || '').trim()
      if (!smiles) bad('smiles is required')
      const dist = bound(args.dist, 0, 3, 'dist')
      const adist = args.adist == null || args.adist === '' ? dist : bound(args.adist, dist, 3, 'adist')
      return lookup(deps, exec, args, '/smiles.txt', {
        smiles, dist: String(dist), adist: String(adist), output_fields: 'zinc_id,smiles,tranche_name,catalogs',
      }, { smiles, dist, adist }, maxResults)
    }
    if (action === 'supplier') {
      const codes = list(args.supplier_code || args.query, 8, 'supplier code')
      return lookup(deps, exec, args, '/catitems.txt', {
        supplier_codes: codes.join(','), output_fields: 'zinc_id,smiles,supplier_code,catalogs,tranche_name',
      }, { supplier_codes: codes }, maxResults)
    }
    const ids = list(args.zinc_id || args.id || args.query, action === 'files' ? 8 : 8, 'ZINC id', ZINC_ID)
    const found = await lookup(deps, exec, args, '/substances.txt', {
      zinc_ids: ids.join(','), output_fields: 'zinc_id,smiles,tranche_name,catalogs',
    }, { zinc_ids: ids }, maxResults)
    if (action !== 'files' || found.state === 'pending') return found
    const byId = new Map(found.records.map((row) => [row.zinc_id, row]))
    return stamp({
      action,
      query: { zinc_ids: ids },
      task_id: found.task_id,
      structures: ids.map((id) => {
        const row = byId.get(id)
        if (!row) return { zinc_id: id, found: false }
        const props = row.tranche_properties
        const entry = { ...row, found: true }
        if (props && row.tranche_name) {
          entry.download = {
            repository: FILES,
            tranche_path_pattern: `zinc-22*/H${String(props.heavy_atoms).padStart(2, '0')}/${row.tranche_name}/`,
            formats: ['db2.gz', 'mol2.gz', 'sdf.gz', 'smi'],
          }
        }
        return entry
      }),
      repository_note: 'Browse the tranche path under the repository. The files are not downloaded, and this is not a docking run.',
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.state === 'pending') return [{ type: 'text', text: `ZINC task ${value.task_id} is still running.` }]
  if (value.action === 'files') return [{ type: 'text', text: `ZINC file locations for ${value.structures?.length ?? 0} ids. No file was downloaded.` }]
  return [{ type: 'text', text: `ZINC ${value.returned_count ?? 0} records. Not a docking run.` }]
}

export const name = 'academic-harness-zinc'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'zinc',
    description: [
      'Look up purchasable compounds in ZINC22 through CartBlanche. action=smiles searches one SMILES. dist 0 is the structure, and dist may be 1, 2, or 3 for close analogs. action=id looks up ZINC ids. action=supplier looks up vendor catalog codes. action=files says where docking-ready files sit and does not download them. A still-running search returns task_id.',
      'A catalog is not proof of stock. An empty catalogs field names no seller. This is not a docking run. Local chemistry stays on chem_toolkit.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'smiles (default), id, supplier, or files.' },
      smiles: { type: 'string', description: 'smiles: the query structure.' },
      query: { type: 'string', description: 'Alias of smiles, zinc_id, or supplier_code.' },
      zinc_id: { type: 'string', description: 'id or files: one or more ZINC ids, comma-separated, at most eight.' },
      id: { type: 'string', description: 'Alias of zinc_id.' },
      supplier_code: { type: 'string', description: 'supplier: a vendor catalog code.' },
      dist: { type: 'number', description: 'smiles: distance 0 to 3. Default 0.' },
      adist: { type: 'number', description: 'smiles: scaffold distance 0 to 3. Default is dist.' },
      task_id: { type: 'string', description: 'Resume a search that returned state pending.' },
      max_results: { type: 'number', description: 'How many records to return, at most 15.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runZinc(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `ZINC ${args.action || 'smiles'}: ${args.smiles || args.zinc_id || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
