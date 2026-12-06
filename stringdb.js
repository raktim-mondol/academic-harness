/**
 * STRING 12.0 functional associations.
 *
 * A score is STRING's combined association score, not a curated physical
 * interaction. An unmapped symbol is absent from the network. A missing
 * homology pair is not a bitscore of zero.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, fetchText, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://version-12-0.string-db.org'
const ACTIONS = ['map', 'network', 'homology', 'homologs']
const CHANNELS = ['nscore', 'fscore', 'pscore', 'ascore', 'escore', 'dscore', 'tscore']
const NOTE = 'A STRING score is a functional-association score on the table\'s scale, not an IntAct MI score and not proof of a physical interaction. Read unmapped before the edges. When only one symbol maps, STRING may add its partners; those added proteins are not the full interaction list. A homology pair that is absent has no recorded bitscore, which is not zero.'
const TERMS = 'https://string-db.org/cgi/access?footer_active_subpage=licensing'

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
  return getLimiter(deps?.fetchJson ? 'stringdb:test' : 'stringdb', { minIntervalMs: deps?.fetchJson ? 0 : 340 })
}

function symbolsOf(value, max) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[,\n]+/)
  const symbols = []
  for (const item of list) {
    const symbol = String(item).trim()
    if (!symbol) bad('symbols must not contain a blank entry')
    if (!symbols.includes(symbol)) symbols.push(symbol)
  }
  if (!symbols.length) bad('symbols is required, such as TP53, BRCA1')
  if (symbols.length > max) bad(`at most ${max} symbols`)
  return symbols
}

function taxonOf(value, name, fallback) {
  if ((value == null || value === '') && fallback != null) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) bad(`${name} must be an NCBI taxon id`)
  return n
}

function scoreOf(value) {
  const n = value == null || value === '' ? 700 : Number(value)
  if (!Number.isInteger(n) || n < 0 || n > 1000) bad('required_score must be an integer from 0 to 1000. 700 is high confidence.')
  return n
}

function stamp(extra) {
  return {
    source: 'string',
    string_release: '12.0',
    note: NOTE,
    terms: TERMS,
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

async function postJson(deps, exec, path, fields) {
  const body = new URLSearchParams({ ...fields, caller_identity: 'academic-harness' })
  const result = await pace(deps).run(() => jsonClient(deps)(`${API}${path}`, {
    method: 'POST',
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': searchUserAgent() },
    body: body.toString(),
  }))
  if (!result.ok) remote({ error: `STRING error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  if (!Array.isArray(result.data)) remote({ error: 'STRING returned an unexpected response' })
  return result.data
}

async function versionOf(deps, exec) {
  const rows = await postJson(deps, exec, '/api/json/version', {})
  const row = rows[0] || {}
  return { string_version: row.string_version || '12.0', stable_address: row.stable_address || API }
}

async function mapIds(deps, exec, symbols, species) {
  const rows = await postJson(deps, exec, '/api/json/get_string_ids', {
    identifiers: symbols.join('\r'),
    species,
    limit: 1,
    echo_query: 1,
  })
  const byIndex = new Map(rows.map((row) => [Number(row.queryIndex), row]))
  const mapped = []
  const unmapped = []
  symbols.forEach((symbol, index) => {
    const row = byIndex.get(index)
    if (!row) unmapped.push(symbol)
    else mapped.push({ query: symbol, string_id: row.stringId, preferred_name: row.preferredName, ncbi_taxon_id: Number(row.ncbiTaxonId) })
  })
  return { mapped, unmapped }
}

function round3(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null
}

function parseNetwork(text) {
  const lines = String(text || '').split(/\r?\n/).filter((line) => line.trim())
  if (!lines.length) return []
  const header = lines[0].split('\t')
  const missing = ['stringId_A', 'stringId_B', 'preferredName_A', 'preferredName_B', 'score', ...CHANNELS].filter((name) => !header.includes(name))
  if (missing.length) remote({ error: `STRING network table is missing columns: ${missing.join(', ')}` })
  return lines.slice(1).map((line) => {
    const cells = line.split('\t')
    const row = {}
    header.forEach((name, index) => { row[name] = cells[index] })
    return row
  })
}

function edgesOf(rows) {
  const dedup = new Map()
  for (const row of rows) {
    let a = [row.preferredName_A, row.stringId_A]
    let b = [row.preferredName_B, row.stringId_B]
    if (String(b[0]) < String(a[0]) || (b[0] === a[0] && String(b[1]) < String(a[1]))) [a, b] = [b, a]
    const evidence = {}
    for (const channel of CHANNELS) {
      const value = round3(row[channel])
      if (value > 0) evidence[channel] = value
    }
    const edge = { a: a[0], b: b[0], score: round3(row.score), evidence }
    const key = [a[1], b[1]].sort().join('|')
    const existing = dedup.get(key)
    if (!existing || edge.score > existing.score) dedup.set(key, edge)
  }
  return [...dedup.values()].sort((left, right) => String(left.a).localeCompare(String(right.a)) || String(left.b).localeCompare(String(right.b)))
}

export async function runStringdb(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'network').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const species = taxonOf(args.species, 'species', 9606)
    const maxSymbols = action === 'homology' || action === 'homologs' ? 8 : 15
    const symbols = symbolsOf(args.symbols || args.symbol || args.query, maxSymbols)
    const version = await versionOf(deps, exec)
    const { mapped, unmapped } = await mapIds(deps, exec, symbols, species)
    if (action === 'map') return stamp({ action, string_version: version, species, mapped, unmapped })
    if (!mapped.length) return stamp({ action, string_version: version, species, mapped, unmapped, edges: [], hits: [], pairs: [] })
    const ids = mapped.map((row) => row.string_id).join('\r')
    if (action === 'network') {
      const requiredScore = scoreOf(args.required_score)
      const table = await pace(deps).run(() => textClient(deps)(`${API}/api/tsv/network`, {
        method: 'POST',
        signal: exec?.signal,
        timeoutMs: 60000,
        headers: { Accept: 'text/plain', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': searchUserAgent() },
        body: new URLSearchParams({ identifiers: ids, species: String(species), required_score: String(requiredScore), caller_identity: 'academic-harness' }).toString(),
      }))
      if (!table.ok) remote({ error: `STRING error ${table.status || ''}`.trim(), status: table.status, detail: table.detail ?? table.error })
      const edges = edgesOf(parseNetwork(table.data))
      const names = new Set(mapped.map((row) => row.preferred_name))
      const degree = Object.fromEntries(mapped.map((row) => [row.preferred_name, 0]))
      for (const edge of edges) {
        for (const name of [edge.a, edge.b]) degree[name] = (degree[name] || 0) + 1
      }
      const shown = edges.slice(0, 40)
      const scores = edges.map((edge) => edge.score).filter((score) => score != null)
      return stamp({
        action,
        string_version: version,
        species,
        required_score: requiredScore,
        mapped,
        unmapped,
        added: [...new Set(edges.flatMap((edge) => [edge.a, edge.b]))].filter((name) => !names.has(name)).sort(),
        nodes: mapped.map((row) => ({ query: row.query, name: row.preferred_name, string_id: row.string_id, degree: degree[row.preferred_name] || 0 })).sort((a, b) => a.name.localeCompare(b.name)),
        n_edges: edges.length,
        edges: shown,
        edges_truncated: edges.length > shown.length,
        max_score: scores.length ? Math.max(...scores) : null,
        score_note: 'Compare score with required_score / 1000 when the table\'s maximum is at most 1. A maximum above 1 means the table used the 0 to 1000 scale.',
      })
    }
    if (action === 'homology') {
      const rows = await postJson(deps, exec, '/api/json/homology', { identifiers: ids, species })
      const names = Object.fromEntries(mapped.map((row) => [row.string_id, row.preferred_name]))
      const pairs = []
      const seen = new Map()
      for (const row of rows) {
        let idA = row.stringId_A
        let idB = row.stringId_B
        let taxA = Number(row.ncbiTaxonId_A)
        let taxB = Number(row.ncbiTaxonId_B)
        const bitscore = round3(row.bitscore)
        if (String(idB) < String(idA)) [idA, idB, taxA, taxB] = [idB, idA, taxB, taxA]
        const key = `${idA}|${idB}`
        const prev = seen.get(key)
        if (prev && prev.bitscore !== bitscore) remote({ error: `STRING homology bitscores disagree for ${idA} and ${idB}` })
        if (!prev) {
          const pair = { id_a: idA, id_b: idB, taxon_a: taxA, taxon_b: taxB, bitscore, self: idA === idB, name_a: names[idA] || null, name_b: names[idB] || null }
          seen.set(key, pair)
          pairs.push(pair)
        }
      }
      pairs.sort((a, b) => a.id_a.localeCompare(b.id_a) || a.id_b.localeCompare(b.id_b))
      return stamp({ action, species, mapped, unmapped, n_pairs: pairs.length, pairs: pairs.slice(0, 40), pairs_truncated: pairs.length > 40 })
    }
    const target = args.target_species == null || args.target_species === '' ? null : taxonOf(args.target_species, 'target_species')
    const fields = { identifiers: ids, species }
    if (target != null) fields.species_b = target
    const rows = await postJson(deps, exec, '/api/json/homology_best', fields)
    const names = Object.fromEntries(mapped.map((row) => [row.string_id, row.preferred_name]))
    const hits = rows.map((row) => ({
      query_id: row.stringId_A,
      query_name: names[row.stringId_A] || null,
      query_taxon: Number(row.ncbiTaxonId_A),
      hit_id: row.stringId_B,
      hit_taxon: Number(row.ncbiTaxonId_B),
      bitscore: round3(row.bitscore),
    })).sort((a, b) => String(a.query_id).localeCompare(String(b.query_id)) || String(a.hit_id).localeCompare(String(b.hit_id)))
    return stamp({ action, species, target_species: target, mapped, unmapped, n_hits: hits.length, hits: hits.slice(0, 20), hits_truncated: hits.length > 20 })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.unmapped?.length) return [{ type: 'text', text: `STRING ${value.string_release}: ${value.unmapped.length} unmapped (${value.unmapped.join(', ')}).` }]
  if (value.action === 'network') return [{ type: 'text', text: `STRING ${value.string_release}: ${value.n_edges} edges at required_score ${value.required_score}. Association scores, not physical proof.` }]
  return [{ type: 'text', text: `STRING ${value.string_release} ${value.action}: ${value.mapped?.length ?? value.n_hits ?? value.n_pairs ?? 0}` }]
}

export const name = 'academic-harness-stringdb'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'stringdb',
    description: [
      'Look up STRING 12.0 functional associations. action=map checks which symbols STRING knows in a species. action=network returns edges at or above required_score, default 700 on the 0 to 1000 scale. action=homology returns bitscores among the mapped proteins. action=homologs returns each protein\'s best hit in target_species.',
      'Read unmapped first. A score is not an IntAct interaction and not proof of binding. An absent homology pair is not a bitscore of zero. Network images are not downloaded.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'network (default), map, homology, or homologs.' },
      symbols: { type: 'string', description: 'Gene symbols, comma-separated. At most 15 for a network and 8 for homology.' },
      symbol: { type: 'string', description: 'Alias of symbols.' },
      query: { type: 'string', description: 'Alias of symbols.' },
      species: { type: 'number', description: 'NCBI taxon id. Default 9606.' },
      required_score: { type: 'number', description: 'network: minimum combined score, 0 to 1000. Default 700.' },
      target_species: { type: 'number', description: 'homologs: taxon to search. Omit for the best hit in any species.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runStringdb(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `STRING ${args.action || 'network'}: ${args.symbols || args.symbol || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
