/**
 * Rhea biochemical reactions.
 *
 * Search returns master reactions. left_side and right_side follow the written
 * equation. They do not say which way the reaction runs in a cell.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://sparql.rhea-db.org/sparql'
const ACTIONS = ['search', 'reaction']
const PREFIXES = `PREFIX rh: <http://rdf.rhea-db.org/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
`
const CHEBI = /^(?:CHEBI:)?(\d+)$/i
const RHEA = /^(?:RHEA:)?(\d+)$/i
const EC = /^\d+\.\d+\.\d+\.(?:n?\d+)$/
const PARTIAL_EC = /^\d+\.(?:\d+|-)(?:\.(?:\d+|-)){0,2}$/
const NOTE = 'A Rhea master reaction is undirected. left_side and right_side follow the written equation and do not say which way it runs in a cell. directional_reactions names the directed forms. A ChEBI id matches that id only. Rhea often uses the major species at pH 7.3, so a conjugate or tautomer may be the id that matches. Status Obsolete is not a current reaction.'
const TERMS = 'https://www.rhea-db.org/help/license'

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
  return getLimiter(deps?.fetchJson ? 'rhea:test' : 'rhea', { minIntervalMs: deps?.fetchJson ? 0 : 340 })
}

function stamp(extra) {
  return { source: 'rhea', license: 'CC-BY-4.0', note: NOTE, terms: TERMS, retrieved: new Date().toISOString().slice(0, 10), ...extra }
}

function escapeSparql(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '').replace(/\t/g, '\\t')
}

function localName(uri) {
  if (!uri) return null
  const text = String(uri).replace(/\/$/, '')
  return text.slice(Math.max(text.lastIndexOf('/'), text.lastIndexOf('#')) + 1)
}

function coefficient(uri) {
  const name = localName(uri) || ''
  if (!name.startsWith('contains')) return '1'
  return name.slice('contains'.length) || '1'
}

function rheaId(value) {
  const match = String(value ?? '').trim().match(RHEA)
  if (!match) bad(`not a Rhea id: ${value}`)
  return `RHEA:${match[1]}`
}

function cap(value, fallback, max, label) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`${label} must be an integer from 1 to ${max}`)
  return n
}

async function select(deps, exec, query) {
  const result = await pace(deps).run(() => client(deps)(API, {
    method: 'POST',
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: {
      Accept: 'application/sparql-results+json',
      'content-type': 'application/x-www-form-urlencoded',
      'User-Agent': searchUserAgent(),
    },
    body: new URLSearchParams({ query: PREFIXES + query }).toString(),
  }))
  if (!result.ok) remote({ error: `Rhea error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  return (result.data?.results?.bindings || []).map((binding) => Object.fromEntries(Object.entries(binding).map(([key, cell]) => [key, cell.value])))
}

function reactionRow(row) {
  return { rhea_id: row.accession || null, equation: row.equation || null, status: localName(row.status) }
}

async function searchWhere(deps, exec, where, limit, distinct = false) {
  const keyword = distinct ? 'DISTINCT ' : ''
  const rows = await select(deps, exec, `SELECT ${keyword}?accession ?equation ?status WHERE {\n${where}\n} ORDER BY ?accession LIMIT ${limit}`)
  const count = await select(deps, exec, `SELECT (COUNT(DISTINCT ?accession) AS ?n) WHERE {\n${where}\n}`)
  const total = count[0]?.n != null ? Number(count[0].n) : 0
  const reactions = rows.map(reactionRow)
  return { api_total: Number.isFinite(total) ? total : null, n_returned: reactions.length, truncated: Number.isFinite(total) && total > reactions.length, reactions }
}

export async function runRhea(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'reaction') {
      const id = rheaId(args.rhea_id || args.id || args.query)
      const facts = await select(deps, exec, `SELECT ?p ?o WHERE { ?r rh:accession "${id}" . ?r ?p ?o . }`)
      if (!facts.length) return stamp({ action, rhea_id: id, found: false, state: 'not_found' })
      const values = {}
      for (const row of facts) {
        const key = localName(row.p)
        values[key] = values[key] || []
        values[key].push(row.o)
      }
      const first = (key) => values[key]?.[0] || null
      const participants = await select(deps, exec, `SELECT ?side ?coefProp ?cacc ?cname WHERE {
        ?r rh:accession "${id}" ; rh:side ?side .
        ?side ?coefProp ?part . ?coefProp rdfs:subPropertyOf rh:contains .
        ?part rh:compound ?c . ?c rh:accession ?cacc .
        OPTIONAL { ?c rh:name ?cname }
      }`)
      const sideRows = (suffix) => participants.filter((row) => String(row.side || '').endsWith(suffix)).map((row) => ({
        compound_accession: row.cacc || null,
        name: row.cname || null,
        coefficient: coefficient(row.coefProp),
      })).sort((a, b) => String(a.compound_accession).localeCompare(String(b.compound_accession)))
      const flag = (key) => {
        const value = first(key)
        if (value == null) return null
        return String(value) === 'true'
      }
      const rheaFrom = (item) => {
        if (!item) return null
        if (String(item).startsWith('RHEA:')) return item
        const name = localName(item)
        return name ? `RHEA:${name}` : null
      }
      return stamp({
        action,
        found: true,
        rhea_id: id,
        equation: first('equation'),
        status: localName(first('status')),
        is_transport: flag('isTransport'),
        is_chemically_balanced: flag('isChemicallyBalanced'),
        ec_numbers: (values.ec || []).map((item) => String(item).split('/').pop()).filter(Boolean).sort(),
        pubmed_ids: (values.citation || []).map((item) => String(item).split('/').pop()).filter(Boolean).sort(),
        directional_reactions: (values.directionalReaction || []).map(rheaFrom).filter(Boolean).sort(),
        bidirectional_reaction: rheaFrom((values.bidirectionalReaction || [])[0]),
        left_side: sideRows('_L'),
        right_side: sideRows('_R'),
      })
    }
    const query = String(args.query || args.term || '').trim()
    if (!query) bad('query is required')
    const limit = cap(args.limit, 8, 15, 'limit')
    let where
    let queryType
    if (CHEBI.test(query)) {
      const digits = query.match(CHEBI)[1]
      const uri = `<http://purl.obolibrary.org/obo/CHEBI_${digits}>`
      where = `?r rdfs:subClassOf rh:Reaction ; rh:accession ?accession ; rh:equation ?equation ; rh:status ?status ; rh:side/rh:contains/rh:compound ?c .
        { ?c rh:chebi ${uri} } UNION { ?c rh:reactivePart/rh:chebi ${uri} } UNION { ?c rh:underlyingChebi ${uri} }`
      queryType = 'chebi'
    } else if (EC.test(query) || PARTIAL_EC.test(query)) {
      if (!EC.test(query)) bad(`not a full EC number: ${query}`)
      where = `?r rdfs:subClassOf rh:Reaction ; rh:accession ?accession ; rh:equation ?equation ; rh:status ?status ; rh:ec <http://purl.uniprot.org/enzyme/${query}> .`
      queryType = 'ec'
    } else {
      where = `?r rdfs:subClassOf rh:Reaction ; rh:accession ?accession ; rh:equation ?equation ; rh:status ?status .
        FILTER(CONTAINS(LCASE(STR(?equation)), "${escapeSparql(query.toLowerCase())}"))`
      queryType = 'text'
    }
    const found = await searchWhere(deps, exec, where, limit, queryType === 'chebi')
    return stamp({ action, query, query_type: queryType, ...found })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.found === false) return [{ type: 'text', text: `Rhea has no reaction ${value.rhea_id}.` }]
  if (value.action === 'reaction') return [{ type: 'text', text: `${value.rhea_id}: ${value.equation || ''}` }]
  return [{ type: 'text', text: `Rhea ${value.query_type} ${value.query}: ${value.n_returned} of ${value.api_total ?? '?'}.` }]
}

export const name = 'academic-harness-rhea'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'rhea',
    description: [
      'Look up Rhea biochemical reactions. action=search reads the query form: a ChEBI id such as CHEBI:27732 finds participant reactions, a full EC number such as 2.1.1.160 finds enzyme-linked reactions, and other text matches the equation. A partial EC number is refused. action=reaction reads one master id such as RHEA:10280, including participants, EC numbers, and the directed-form ids.',
      'A master reaction is undirected. The two sides follow the written equation. A ChEBI id matches that id only. Rhea often stores the major species at pH 7.3. Results are capped at 15.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default) or reaction.' },
      query: { type: 'string', description: 'search: a ChEBI id, a full EC number, or equation text. reaction: alias of rhea_id.' },
      term: { type: 'string', description: 'search: alias of query.' },
      rhea_id: { type: 'string', description: 'reaction: RHEA:10280 or 10280.' },
      id: { type: 'string', description: 'reaction: alias of rhea_id.' },
      limit: { type: 'number', description: 'search: how many reactions, at most 15.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runRhea(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `Rhea ${args.action || 'search'}: ${args.query || args.rhea_id || args.id || ''}`.trim(), kind: 'search' }
    },
  }))
}
