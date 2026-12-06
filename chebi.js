/**
 * ChEBI entities, roles, and direct ontology relations.
 *
 * Stars 3 means ChEBI curated the entry. A relation is a direct link, not the
 * whole class tree. Wider hierarchy stays on ols. Reactions stay on rhea.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/chebi/backend/api/public'
const ACTIONS = ['search', 'entity', 'ontology']
const NOTE = 'A ChEBI record is a curated chemical entity. stars 3 means ChEBI curated it. Ontology rows are direct relations only. A wider class tree stays on ols. Reactions that use the entity stay on rhea. Computed descriptors stay on chem_toolkit.'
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

function pace(deps) {
  return getLimiter(deps?.fetchJson ? 'chebi:test' : 'chebi', { minIntervalMs: deps?.fetchJson ? 0 : 340 })
}

function stamp(extra) {
  return { source: 'chebi', license: 'CC-BY-4.0', note: NOTE, terms: TERMS, retrieved: new Date().toISOString().slice(0, 10), ...extra }
}

function clip(value, chars = 400) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return null
  return text.length > chars ? `${text.slice(0, chars).trimEnd()}…` : text
}

function cap(value, fallback, max, label) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`${label} must be an integer from 1 to ${max}`)
  return n
}

function chebiId(value) {
  const match = String(value ?? '').trim().match(/^(?:CHEBI:)?(\d+)$/i)
  if (!match) bad(`not a ChEBI id: ${value}`)
  return match[1]
}

function chebiAccession(value) {
  if (value == null || value === '') return null
  const match = String(value).match(/(\d+)$/)
  return match ? `CHEBI:${match[1]}` : String(value)
}

async function send(deps, exec, path) {
  const result = await pace(deps).run(() => client(deps)(`${API}${path}`, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (result.status === 404) return null
  if (!result.ok) remote({ error: `ChEBI error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  return result.data
}

function entityFields(src, score = null) {
  return {
    chebi_accession: src.chebi_accession || null,
    name: src.name || null,
    definition: clip(src.definition),
    stars: src.stars ?? null,
    formula: src.formula || null,
    charge: src.charge ?? null,
    mass: src.mass ?? null,
    monoisotopic_mass: src.monoisotopic_mass ?? src.monoisotopicmass ?? null,
    smiles: src.smiles || null,
    inchikey: src.inchikey || null,
    score,
  }
}

function relation(raw) {
  return {
    relation_type: raw.relation_type || null,
    init_chebi_id: chebiAccession(raw.init_id),
    init_name: raw.init_name || null,
    final_chebi_id: chebiAccession(raw.final_id),
    final_name: raw.final_name || null,
  }
}

export async function runChebi(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'search') {
      const term = String(args.term || args.query || '').trim()
      if (!term) bad('term is required')
      const size = cap(args.max_results || args.limit, 8, 15, 'max_results')
      const page = cap(args.page, 1, 20, 'page')
      const data = await send(deps, exec, `/es_search/?${new URLSearchParams({ term, size: String(size), page: String(page) })}`)
      const total = Number(data?.total)
      const results = (data?.results || []).map((hit) => entityFields(hit._source || {}, hit._score ?? null))
      return stamp({
        action,
        term,
        page,
        api_total: Number.isInteger(total) ? total : null,
        number_pages: data?.number_pages ?? null,
        results,
        truncated: Number.isInteger(total) ? total > page * size : results.length >= size,
      })
    }
    const id = chebiId(args.chebi_id || args.id || args.query)
    const raw = await send(deps, exec, `/compound/${id}/`)
    if (!raw) return stamp({ action, chebi_id: `CHEBI:${id}`, found: false, state: 'not_found' })
    const chem = raw.chemical_data || {}
    const structure = raw.default_structure || {}
    const names = raw.names || {}
    if (action === 'ontology') {
      const filter = String(args.relation_type || '').trim()
      const limit = cap(args.max_relations || args.limit, 15, 25, 'max_relations')
      const keep = (row) => !filter || row.relation_type === filter
      const outgoing = (raw.ontology_relations?.outgoing_relations || []).map(relation).filter(keep)
      const incoming = (raw.ontology_relations?.incoming_relations || []).map(relation).filter(keep)
      return stamp({
        action,
        chebi_accession: raw.chebi_accession || `CHEBI:${id}`,
        name: raw.name || null,
        relation_type_filter: filter || null,
        n_outgoing_total: outgoing.length,
        outgoing_relations: outgoing.slice(0, limit),
        outgoing_truncated: outgoing.length > limit,
        n_incoming_total: incoming.length,
        incoming_relations: incoming.slice(0, limit),
        incoming_truncated: incoming.length > limit,
      })
    }
    const synonyms = (names.SYNONYM || []).map((item) => item.name).filter(Boolean)
    const xrefs = []
    for (const [type, entries] of Object.entries(raw.database_accessions || {})) {
      for (const entry of entries || []) {
        xrefs.push({ type, accession: entry.accession_number || null, source: entry.source_name || null, url: entry.url || null })
      }
    }
    xrefs.sort((a, b) => String(a.type).localeCompare(String(b.type)) || String(a.accession).localeCompare(String(b.accession)))
    return stamp({
      action,
      ...entityFields({
        chebi_accession: raw.chebi_accession,
        name: raw.name,
        definition: raw.definition,
        stars: raw.stars,
        formula: chem.formula,
        charge: chem.charge,
        mass: chem.mass,
        monoisotopic_mass: chem.monoisotopic_mass,
        smiles: structure.smiles,
        inchikey: structure.standard_inchi_key,
      }),
      inchi: structure.standard_inchi || null,
      iupac_names: (names['IUPAC NAME'] || []).map((item) => item.name).filter(Boolean).slice(0, 4),
      synonyms: synonyms.slice(0, 12),
      n_synonyms_total: synonyms.length,
      secondary_ids: (raw.secondary_ids || []).slice(0, 8),
      xrefs: xrefs.slice(0, 12),
      n_xrefs_total: xrefs.length,
      roles: (raw.roles_classification || []).slice(0, 12).map((role) => ({
        chebi_accession: role.chebi_accession || chebiAccession(role.chebi_id || role.id),
        name: role.name || null,
        definition: clip(role.definition, 200),
      })),
      modified_on: raw.modified_on || null,
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.found === false) return [{ type: 'text', text: `ChEBI has no entity ${value.chebi_id}.` }]
  if (value.action === 'search') return [{ type: 'text', text: `ChEBI ${value.term}: ${value.results?.length ?? 0} of ${value.api_total ?? '?'}.` }]
  return [{ type: 'text', text: `${value.chebi_accession}: ${value.name}. Stars ${value.stars}.` }]
}

export const name = 'academic-harness-chebi'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'chebi',
    description: [
      'Look up ChEBI chemical entities. action=search finds a name, synonym, formula, or InChIKey and returns one page of at most 15. action=entity reads one CHEBI id, including formula, SMILES, roles, and a short cross-reference list. action=ontology reads direct relations in both directions. relation_type filters them, for example "is a" or "has role".',
      'stars 3 means ChEBI curated the entry. These rows are direct relations, not the whole ontology. A wider tree stays on ols. Reactions stay on rhea. Local descriptors stay on chem_toolkit.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default), entity, or ontology.' },
      term: { type: 'string', description: 'search: caffeine, a formula, or an InChIKey.' },
      query: { type: 'string', description: 'search: alias of term. entity: alias of chebi_id.' },
      chebi_id: { type: 'string', description: 'entity or ontology: CHEBI:27732 or 27732.' },
      id: { type: 'string', description: 'Alias of chebi_id.' },
      relation_type: { type: 'string', description: 'ontology: exact relation type, such as is a or has role.' },
      max_results: { type: 'number', description: 'search: page size, at most 15.' },
      page: { type: 'number', description: 'search: page number starting at 1.' },
      max_relations: { type: 'number', description: 'ontology: rows in each direction, at most 25.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runChebi(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `ChEBI ${args.action || 'search'}: ${args.term || args.chebi_id || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
