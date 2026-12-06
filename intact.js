/**
 * IntAct curated molecular interactions.
 *
 * A row is one piece of evidence, not one unique pair. negative true means the
 * paper reports that the two do not interact. This tool reads one page. It
 * does not expand a partner network.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/intact/ws'
const ACTIONS = ['interactor', 'interactions', 'details']
const NOTE = 'An IntAct row is one piece of evidence for one pair. The same pair can recur. negative true means the paper reports no interaction. A species filter can keep a partner from another species. This result is one page, not every interaction of a hub, and it does not expand partners. A score here is an MI score from 0 to 1, not a STRING score.'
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
  return getLimiter(deps?.fetchJson ? 'intact:test' : 'intact', { minIntervalMs: deps?.fetchJson ? 0 : 360 })
}

function cap(value, fallback, max) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`max_records must be an integer from 1 to ${max}`)
  return n
}

function scoreBound(value, name, fallback) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isFinite(n) || n < 0 || n > 1) bad(`${name} must be from 0 to 1`)
  return n
}

function pathId(value, label) {
  const text = String(value || '').trim()
  if (!text) bad(`${label} is required`)
  if (/[\\/%?#;]/.test(text)) bad(`${label} cannot contain a slash or a reserved character`)
  return text
}

function stripDb(value) {
  if (value == null) return null
  return String(value).split(' (', 1)[0].trim()
}

function dbOf(value) {
  if (!value || !String(value).includes(' (')) return null
  return String(value).split(' (', 2)[1].replace(/\)$/, '')
}

function cv(node) {
  if (!node || typeof node !== 'object') return null
  return { name: node.shortName || null, mi: node.identifier || null }
}

function slim(raw) {
  return {
    interaction_ac: raw.ac || null,
    binary_interaction_id: raw.binaryInteractionId ?? null,
    id_a: stripDb(raw.idA),
    id_b: stripDb(raw.idB),
    id_a_database: dbOf(raw.idA),
    id_b_database: dbOf(raw.idB),
    molecule_a: raw.moleculeA || null,
    molecule_b: raw.moleculeB || null,
    species_a: raw.speciesA || null,
    species_b: raw.speciesB || null,
    taxid_a: raw.taxIdA ?? null,
    taxid_b: raw.taxIdB ?? null,
    interaction_type: raw.type || null,
    detection_method: raw.detectionMethod || null,
    mi_score: raw.intactMiscore ?? null,
    negative: raw.negative ?? null,
    pubmed_id: raw.publicationPubmedIdentifier || null,
    first_author: raw.firstAuthor || null,
    expansion_method: raw.expansionMethod || null,
  }
}

function stamp(extra) {
  return { source: 'intact', note: NOTE, terms: TERMS, retrieved: new Date().toISOString().slice(0, 10), ...extra }
}

async function send(deps, exec, url, method = 'GET') {
  return pace(deps).run(() => client(deps)(url, {
    method,
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
}

export async function runIntact(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'interactions').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'interactor') {
      const query = pathId(args.query || args.accession, 'query')
      const maxRecords = cap(args.max_records, 15, 25)
      const result = await send(deps, exec, `${API}/interactor/findInteractor/${encodeURIComponent(query)}?${new URLSearchParams({ page: '0', pageSize: String(maxRecords) })}`)
      if (!result.ok) remote({ error: `IntAct error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
      const content = result.data?.content || []
      const interactors = content.map((raw) => ({
        interactor_ac: raw.interactorAc || null,
        preferred_identifier: stripDb(raw.interactorPreferredIdentifier),
        name: raw.interactorName || null,
        species: raw.interactorSpecies || null,
        taxid: raw.interactorTaxId ?? null,
        interactor_type: raw.interactorType || null,
        interaction_count: raw.interactionCount ?? null,
      })).sort((a, b) => String(a.interactor_ac).localeCompare(String(b.interactor_ac)))
      return stamp({
        action, query, interactors,
        truncated: result.data?.last === false,
        count_note: 'interaction_count is a count of evidence rows. Read it before asking for the interaction page.',
      })
    }
    if (action === 'details') {
      const ac = pathId(args.interaction_ac || args.accession, 'interaction_ac')
      const result = await send(deps, exec, `${API}/graph/interaction/details/${encodeURIComponent(ac)}`)
      if (result.status === 404 || (result.ok && !result.data)) return stamp({ action, interaction_ac: ac, error: 'not_found' })
      if (!result.ok) remote({ error: `IntAct error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
      const raw = result.data
      const publication = raw.publication ? { pubmed_id: raw.publication.pubmedId || null, title: raw.publication.title || null, year: raw.publication.year ?? null } : null
      let participants = []
      let participantsTruncated = false
      if (args.include_participants !== false && args.include_participants !== 'false') {
        const page = await send(deps, exec, `${API}/graph/participants/details/${encodeURIComponent(ac)}?page=0&pageSize=25`)
        if (!page.ok) remote({ error: `IntAct error ${page.status || ''}`.trim(), status: page.status, detail: page.detail ?? page.error })
        participants = (page.data?.content || []).map((item) => ({
          participant_ac: item.participantAc || null,
          identifier: item.participantId?.identifier || null,
          identifier_database: item.participantId?.database?.shortName || null,
          type: cv(item.type),
          species: item.species?.scientificName || null,
          taxid: item.species?.taxId ?? null,
          biological_role: cv(item.biologicalRole),
          experimental_role: cv(item.experimentalRole),
        }))
        participantsTruncated = page.data?.last === false
      }
      return stamp({
        action,
        interaction_ac: raw.interactionAc || ac,
        type: cv(raw.type),
        detection_method: cv(raw.detectionMethod),
        negative: raw.negative ?? null,
        publication,
        participants,
        n_participants: participants.length,
        participants_truncated: participantsTruncated,
      })
    }
    const query = String(args.query || args.accession || '').trim()
    if (!query) bad('query is required, such as P04637')
    const minScore = scoreBound(args.min_mi_score, 'min_mi_score', 0.45)
    const maxScore = scoreBound(args.max_mi_score, 'max_mi_score', 1)
    if (minScore > maxScore) bad('min_mi_score cannot exceed max_mi_score')
    const maxRecords = cap(args.max_records, 15, 25)
    const params = new URLSearchParams({ query, minMIScore: String(minScore), maxMIScore: String(maxScore), page: '0', pageSize: String(maxRecords) })
    const species = String(args.species || '').trim()
    if (species) params.append('interactorSpeciesFilter', species)
    const result = await send(deps, exec, `${API}/interaction/findInteractionWithFacet?${params}`, 'POST')
    if (!result.ok) remote({ error: `IntAct error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
    const data = result.data?.data || result.data || {}
    const total = Number(data.totalElements)
    const records = (data.content || []).map(slim).sort((a, b) => (b.mi_score ?? -1) - (a.mi_score ?? -1))
    return stamp({
      action, query, min_mi_score: minScore,
      total_elements: Number.isFinite(total) ? total : null,
      records,
      records_truncated: Number.isFinite(total) ? total > records.length : data.last === false,
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error && value.error !== 'not_found') return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.error === 'not_found') return [{ type: 'text', text: `${value.interaction_ac}: not in IntAct` }]
  if (value.action === 'interactor') return [{ type: 'text', text: `IntAct ${value.query}: ${value.interactors?.length ?? 0} interactors. Counts are evidence rows.` }]
  if (value.action === 'details') return [{ type: 'text', text: `${value.interaction_ac}: ${value.detection_method?.name || 'interaction'}. negative ${value.negative}.` }]
  return [{ type: 'text', text: `IntAct ${value.query}: ${value.records?.length ?? 0} of ${value.total_elements ?? '?'}. One page of evidence, not a partner network.` }]
}

export const name = 'academic-harness-intact'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'intact',
    description: [
      'Look up IntAct curated interactions. action=interactor returns matches and interaction counts for one identifier. action=interactions returns one page of evidence at or above min_mi_score, default 0.45, at most 25 rows. action=details reads one interaction accession and one page of participants.',
      'A row is evidence, not a unique pair. negative true is a reported non-interaction. This does not download every interaction of a hub and does not expand partners. An MI score is not a STRING score.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'interactions (default), interactor, or details.' },
      query: { type: 'string', description: 'interactor or interactions: a UniProt accession, gene symbol, or interactor id.' },
      accession: { type: 'string', description: 'Alias of query, or the interaction accession for details.' },
      interaction_ac: { type: 'string', description: 'details: an IntAct interaction accession such as EBI-15635490.' },
      min_mi_score: { type: 'number', description: 'interactions: lowest MI score, 0 to 1. Default 0.45.' },
      max_mi_score: { type: 'number', description: 'interactions: highest MI score. Default 1.' },
      species: { type: 'string', description: 'interactions: one species name or taxon id. A partner of another species can still be kept.' },
      include_participants: { type: 'boolean', description: 'details: also read one page of participants. Default true.' },
      max_records: { type: 'number', description: 'How many rows to return, at most 25.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runIntact(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `IntAct ${args.action || 'interactions'}: ${args.interaction_ac || args.query || args.accession || ''}`.trim(), kind: 'search' }
    },
  }))
}
