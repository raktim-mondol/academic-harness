/**
 * science_source: one multiplexed tool over scientific-database adapters
 * (science-sources/*.js). Adapters carry the per-database knowledge; this file
 * owns validation, the size/host limits on `fetch`, workspace-confined saves,
 * a retrieval ledger, and the compact renderer. Every record states its source,
 * license, retrieval time, and endpoint. A failure is a named state, never a
 * guessed value.
 */
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { defineTool } from 'ah-dsh-tools'
import { appendJsonl, ensureDir, nowIso } from './ledger-kit.js'
import { fetchText } from './search-http.js'
import { ADAPTERS, getAdapter } from './science-sources/index.js'
import { resolveWorkspacePath } from './workspace-path.js'

const ACTIONS = ['catalog', 'search', 'get', 'coverage', 'fetch', 'resolve']
const PARTS = {
  'rcsb-pdb': ['entry', 'entities', 'ligands'],
  pubchem: ['entry', 'bioassay', 'safety'],
}
const DEFAULT_FETCH_BYTES = 1024 * 1024
const HARD_FETCH_BYTES = 25 * 1024 * 1024
const PREVIEW_CHARS = 8000

function text(value) {
  return String(value ?? '').trim()
}

function workspaceRoot(exec) {
  const cwd = exec?.agent?.session?.header?.cwd
  return typeof cwd === 'string' && cwd.length > 0 ? cwd : process.cwd()
}

function needAdapter(args, capability) {
  const adapter = getAdapter(args.source)
  if (!adapter) throw new Error(`source must be one of ${ADAPTERS.map((a) => a.id).join(', ')}`)
  if (!adapter.capabilities.includes(capability)) {
    return { adapter, refusal: { state: 'not_supported', error: `${adapter.name} does not support ${capability}` } }
  }
  return { adapter }
}

export function catalog() {
  return ADAPTERS.map((a) => ({
    id: a.id,
    name: a.name,
    capabilities: a.capabilities,
    auth: a.auth,
    state: a.auth ? 'key_missing' : 'ready',
    rate_limit: a.rateLimit,
    license: a.license,
    id_help: a.idHelp,
    base_url: a.baseUrl,
  }))
}

function idList(value) {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[,\s]+/)
  const ids = []
  let blank = 0
  let duplicate = 0
  const seen = new Set()
  for (const item of raw) {
    const id = String(item || '').trim()
    if (!id) {
      blank += 1
      continue
    }
    if (seen.has(id)) {
      duplicate += 1
      continue
    }
    seen.add(id)
    ids.push(id)
  }
  return { ids, blank, duplicate }
}

async function fetchTarget(adapter, args, deps) {
  const raw = text(args.url)
  if (raw) return { url: raw }
  const id = text(args.id)
  if (id && typeof adapter.resolveFile === 'function') return adapter.resolveFile(args, deps)
  return { url: '' }
}

async function runFetch(args, exec, deps) {
  const { adapter, refusal } = needAdapter(args, 'fetch')
  if (refusal) return { action: 'fetch', source: adapter.id, ...refusal }
  const located = await fetchTarget(adapter, args, deps)
  if (located.state) return { action: 'fetch', source: adapter.id, ...located }
  const target = located.url
  if (!target) throw new Error('url (or id for rcsb-pdb / alphafold) is required for fetch')
  let parsed
  try {
    parsed = new URL(target)
  } catch {
    throw new Error(`not a URL: ${target}`)
  }
  if (parsed.protocol !== 'https:' || !adapter.hosts.includes(parsed.hostname)) {
    return { action: 'fetch', source: adapter.id, state: 'not_supported', error: `fetch is limited to https URLs on ${adapter.hosts.join(', ')}` }
  }
  const maxBytes = Math.min(Math.max(Number(args.max_bytes) || DEFAULT_FETCH_BYTES, 1), HARD_FETCH_BYTES)
  const res = await (deps.fetchText || fetchText)(target, { signal: deps.signal, maxBytes, headers: { 'user-agent': 'Academic Harness/1.0 (science_source)' } })
  if (!res.ok) {
    const state = res.status === 404 ? 'not_found' : res.error?.startsWith('response exceeds') ? 'size_limit_exceeded' : 'unavailable'
    return { action: 'fetch', source: adapter.id, url: target, state, error: res.error || `HTTP ${res.status}`, limit_bytes: maxBytes }
  }
  const body = String(res.data ?? '')
  const event = {
    kind: 'fetch',
    ts: deps.now,
    source: adapter.id,
    url: target,
    license: adapter.license,
    bytes: Buffer.byteLength(body),
    sha256: `sha256:${createHash('sha256').update(body).digest('hex')}`,
    path: null,
  }
  if (text(args.save_to)) {
    const cwd = workspaceRoot(exec)
    const abs = resolveWorkspacePath(cwd, text(args.save_to), { forWrite: true })
    ensureDir(dirname(abs))
    writeFileSync(abs, body)
    event.path = text(args.save_to)
  }
  appendJsonl(join(workspaceRoot(exec), '.dsh', 'science', 'retrievals.jsonl'), [event])
  const truncated = body.length > PREVIEW_CHARS
  return { action: 'fetch', source: adapter.id, ...event, note: located.note || null, preview: body.slice(0, PREVIEW_CHARS), preview_truncated: truncated }
}

export async function runScienceSource(args, exec, deps = {}) {
  const action = args.action || 'catalog'
  if (!ACTIONS.includes(action)) throw new Error(`action must be one of ${ACTIONS.join(', ')}`)
  const run = { ...deps, now: deps.now || nowIso(), signal: deps.signal || exec?.signal }
  if (action === 'catalog') return { action, sources: catalog() }
  if (action === 'fetch') return runFetch(args, exec, run)
  if (action === 'coverage') {
    const { adapter, refusal } = needAdapter(args, 'coverage')
    if (refusal) return { action, source: adapter.id, ...refusal }
    const listed = idList(args.ids ?? args.id)
    if (!listed.ids.length) throw new Error('ids is required for coverage (UniProt accessions)')
    if (listed.ids.length > 25) throw new Error('coverage accepts at most 25 accessions')
    const out = await adapter.coverage({ ids: listed.ids }, run)
    return out.ok
      ? {
        action,
        source: adapter.id,
        n_requested: listed.ids.length + listed.blank + listed.duplicate,
        n_unique: listed.ids.length,
        n_blank_skipped: listed.blank,
        n_duplicate_skipped: listed.duplicate,
        records: out.records,
        note: 'An AlphaFold model is a prediction, not an experimental structure. global_plddt is the first listed model, which can be an isoform.',
        retrieved_at: run.now,
      }
      : { action, source: adapter.id, state: out.state, error: out.error }
  }

  const { adapter, refusal } = needAdapter(args, action)
  if (refusal) return { action, source: adapter.id, ...refusal }

  if (action === 'search') {
    const query = text(args.query)
    const limit = Math.min(Math.max(Math.trunc(Number(args.limit) || 10), 1), 25)
    const filters = adapter.id === 'rcsb-pdb'
    if (!query && !filters) throw new Error('query is required for search')
    const out = await adapter.search({
      query,
      limit,
      organism: text(args.organism),
      taxonomy_id: args.taxonomy_id,
      uniprot_accession: text(args.uniprot_accession),
      experimental_method: text(args.experimental_method),
      max_resolution: args.max_resolution,
      ligand_comp_id: text(args.ligand_comp_id),
      include_computed_models: args.include_computed_models,
      namespace: text(args.namespace),
      similarity_threshold: args.similarity_threshold,
    }, run)
    return out.ok
      ? { action, source: adapter.id, query, count: out.records.length, total: out.total ?? null, records: out.records, note: out.note ?? (out.records.length ? null : 'no matches (this is not proof the entity does not exist)') }
      : { action, source: adapter.id, query, state: out.state, error: out.error }
  }
  if (action === 'get') {
    const id = text(args.id)
    if (!id) throw new Error(`id is required for get (${adapter.idHelp})`)
    const allowed = PARTS[adapter.id] || ['entry']
    const part = text(args.part) || 'entry'
    if (!allowed.includes(part)) {
      return { action, source: adapter.id, state: 'not_supported', error: `${adapter.name} part must be ${allowed.join(', ')}` }
    }
    const out = await adapter.get({
      id,
      include_sequence: Boolean(args.include_sequence),
      include_synonyms: Boolean(args.include_synonyms),
      part,
      entity_ids: args.entity_ids,
    }, run)
    if (!out.ok) return { action, source: adapter.id, id, state: out.state, error: out.error }
    if (out.part) {
      return { action, source: adapter.id, part: out.part, license: adapter.license, retrieved_at: run.now, ...out.payload }
    }
    return { action, source: adapter.id, record: out.record }
  }
  const id = text(args.id)
  const to = text(args.to).toLowerCase()
  if (!id || !to) throw new Error('id and to are required for resolve')
  if (!adapter.resolve) return { action, source: adapter.id, state: 'not_supported', error: `${adapter.name} has no identifier mappings` }
  const out = await adapter.resolve({ id, to }, run)
  return out.ok
    ? { action, source: adapter.id, from: id, to, ids: out.ids, truncated: Boolean(out.truncated), note: out.note || null, retrieved_at: run.now }
    : { action, source: adapter.id, from: id, to, state: out.state, error: out.error }
}

function fieldText(value) {
  if (value == null || value === '') return null
  if (Array.isArray(value)) {
    if (!value.length || value.some((item) => item != null && typeof item === 'object')) return null
    return value.slice(0, 8).join(', ')
  }
  if (typeof value === 'object') return null
  return String(value)
}

function renderRecord(r) {
  const facts = Object.entries(r.fields).map(([key, value]) => [key, fieldText(value)]).filter(([, value]) => value != null).map(([key, value]) => `${key}=${value}`).join(' · ')
  return [`- ${r.id} — ${r.title || '(untitled)'}`, `  ${facts}`, `  ${r.url}`].join('\n')
}

export function renderValue(value) {
  if (value.error && !value.records && !value.record) {
    return [{ type: 'text', text: `${value.state || 'error'}: ${value.error}` }]
  }
  if (value.action === 'catalog') {
    const lines = value.sources.map((s) => `- ${s.id} (${s.name}) · ${s.capabilities.join('/')} · ${s.state} · ${s.license} · ${s.rate_limit}`)
    return [{ type: 'text', text: ['Science sources:', ...lines].join('\n') }]
  }
  if (value.action === 'search') {
    const head = `${value.source}: ${value.count} record(s) for "${value.query}"${value.total != null ? ` of ${value.total}` : ''}`
    const first = value.records[0]
    const tail = first ? `License: ${first.license} · retrieved ${first.retrieved_at}` : value.note
    return [{ type: 'text', text: [head, ...value.records.map(renderRecord), tail].filter(Boolean).join('\n') }]
  }
  if (value.action === 'get' && value.part === 'entities') {
    return [{ type: 'text', text: `RCSB ${value.pdb_id}: ${value.entities?.length ?? 0} polymer entities. ${value.note || ''}` }]
  }
  if (value.action === 'get' && value.part === 'ligands') {
    return [{ type: 'text', text: `RCSB ${value.pdb_id}: ${value.ligands?.length ?? 0} nonpolymer entities. ${value.note || ''}` }]
  }
  if (value.action === 'get' && value.part === 'bioassay') {
    return [{ type: 'text', text: `PubChem CID ${value.cid}: ${value.n_rows_total ?? 0} bioassay rows. ${value.note || ''}` }]
  }
  if (value.action === 'get' && value.part === 'safety') {
    return [{ type: 'text', text: value.found ? `PubChem CID ${value.cid}: GHS section present.` : `PubChem CID ${value.cid}: no GHS section in this record.` }]
  }
  if (value.action === 'get') {
    const r = value.record
    return [{ type: 'text', text: [renderRecord(r), r.summary ? `  ${r.summary}` : null, `License: ${r.license} · retrieved ${r.retrieved_at}`].filter(Boolean).join('\n') }]
  }
  if (value.action === 'coverage') {
    const found = (value.records || []).filter((row) => row.has_model).length
    return [{ type: 'text', text: `AlphaFold coverage: ${found} of ${value.records?.length ?? 0} accessions have a predicted model. ${value.note || ''}` }]
  }
  if (value.action === 'resolve') {
    return [{ type: 'text', text: `${value.source} ${value.from} → ${value.to}: ${value.ids.length ? value.ids.slice(0, 25).join(', ') : 'no mapping found'}${value.ids.length > 25 ? ` (+${value.ids.length - 25} more in the result)` : ''}${value.truncated ? ' (source list truncated)' : ''}${value.note ? `\n${value.note}` : ''}` }]
  }
  if (value.action === 'fetch') {
    if (value.error) return [{ type: 'text', text: `${value.state}: ${value.error}` }]
    return [{ type: 'text', text: [`Fetched ${value.url} — ${value.bytes} bytes · ${value.sha256}${value.path ? ` · saved to ${value.path}` : ''}`, value.note, `License: ${value.license}`, value.preview_truncated ? `Preview (first ${PREVIEW_CHARS} chars):` : 'Content:', value.preview].filter(Boolean).join('\n') }]
  }
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

export const name = 'academic-harness-science-source'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'science_source',
    description: [
      'Query scientific databases through one interface: UniProt (proteins), RCSB PDB (experimental structures), AlphaFold DB (predicted structures), and PubChem (compounds, including a 2D similarity percentage and a GHS or bioassay view). `catalog` lists sources, capabilities, rate limits, and licenses. `search` and `get` return normalized records, each with source, id, url, retrieved_at, license, and the endpoint called. RCSB search accepts organism, taxonomy_id, uniprot_accession, experimental_method, max_resolution, and ligand_comp_id, combined with AND. RCSB `get` with part entities or ligands reads polymer chains or nonpolymer components. `coverage` says which of up to 25 UniProt accessions have an AlphaFold model. `resolve` maps identifiers where a stable mapping exists (UniProt→PDB, UniProt→AlphaFold, UniProt→Ensembl gene, UniProt→NCBI GeneID, PubChem CID→InChIKey). `fetch` retrieves a raw file from the source\'s own hosts with a size cap, and `save_to` writes it inside the workspace (for structure_toolkit) with a hashed entry in `.dsh/science/retrievals.jsonl`. An AlphaFold id fetches the predicted coordinate file.',
      'Read-only and keyless. A failure is a named state (not_found, bad_request, rate_limited, provider_blocked, unavailable, not_supported, size_limit_exceeded), never a guessed value; an empty search is not proof of absence. An empty RCSB ligand list is not proof that nothing is bound. AlphaFold records and files are predictions, not experiments. Cryo-EM maps are the emdb tool, and the map file is not downloaded. Reported figures belong to the source and its stated license; cite the database and the retrieval date.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'catalog (default), search, get, coverage, fetch, or resolve.' },
      source: { type: 'string', enum: ADAPTERS.map((a) => a.id), description: 'Source id (all actions except catalog).' },
      query: { type: 'string', description: 'search: free text, or a SMILES when namespace is smiles or similarity_threshold is set. Optional for rcsb-pdb when another criterion is set.' },
      namespace: { type: 'string', enum: ['name', 'smiles', 'inchikey', 'cid'], description: 'search (pubchem): what query is. Default name.' },
      similarity_threshold: { type: 'number', description: 'search (pubchem): 2D Tanimoto cutoff as a percentage from 1 to 100. query is a SMILES. Not a fraction and not a chem_toolkit fingerprint.' },
      include_synonyms: { type: 'boolean', description: 'get (pubchem): add up to 12 synonyms. Default false.' },
      id: { type: 'string', description: 'get/resolve/fetch: source identifier (UniProt accession, PDB id, PubChem CID). coverage: one accession.' },
      ids: { type: 'string', description: 'coverage: UniProt accessions, comma-separated, at most 25.' },
      to: { type: 'string', description: 'resolve: target (rcsb-pdb, alphafold, ensembl, entrez, inchikey).' },
      limit: { type: 'number', description: 'search: max records, 1-25 (default 10).' },
      organism: { type: 'string', description: 'search (rcsb-pdb): exact source-organism lineage name, such as Homo sapiens.' },
      taxonomy_id: { type: 'number', description: 'search (rcsb-pdb): NCBI taxonomy id, matched exactly.' },
      uniprot_accession: { type: 'string', description: 'search (rcsb-pdb): entries with a polymer mapped to this UniProt accession.' },
      experimental_method: { type: 'string', description: 'search (rcsb-pdb): a PDB method, such as X-RAY DIFFRACTION, ELECTRON MICROSCOPY, or SOLUTION NMR.' },
      max_resolution: { type: 'number', description: 'search (rcsb-pdb): keep entries at or below this resolution in angstroms.' },
      ligand_comp_id: { type: 'string', description: 'search (rcsb-pdb): a bound chemical component id, such as ATP or HEM.' },
      include_computed_models: { type: 'boolean', description: 'search (rcsb-pdb): include computed models as well as experimental entries. Default false.' },
      part: { type: 'string', enum: ['entry', 'entities', 'ligands', 'bioassay', 'safety'], description: 'get: rcsb-pdb uses entry, entities, or ligands. pubchem uses entry, bioassay, or safety.' },
      entity_ids: { type: 'string', description: 'get (rcsb-pdb) entities or ligands: entity ids to read, comma-separated, at most 25.' },
      include_sequence: { type: 'boolean', description: 'get: UniProt sequence, AlphaFold model sequence, or RCSB polymer sequence. Default false.' },
      model_entity_id: { type: 'string', description: 'fetch (alphafold): one model_entity_id from get. Default is the first listed model.' },
      url: { type: 'string', description: 'fetch: an https URL on the source\'s own hosts.' },
      format: { type: 'string', enum: ['cif', 'pdb', 'assembly'], description: 'fetch with id: cif (default), pdb, or rcsb-pdb assembly (first biological assembly).' },
      max_bytes: { type: 'number', description: 'fetch: size cap in bytes (default 1MB, hard max 25MB).' },
      save_to: { type: 'string', description: 'fetch: workspace-relative path to save the body to.' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => renderValue(value),
    },
    async execute(args, exec) {
      try {
        return await runScienceSource(args, exec)
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) }
      }
    },
    presentCall(args) {
      return { card: 'generic', title: `Science source ${args.action || 'catalog'}: ${args.source || ''} ${args.query || args.id || ''}`.trim(), kind: 'search' }
    },
  }))
}
