/**
 * Biomedical literature: Europe PMC by default, NCBI E-utilities on request.
 *
 * search — topic or known-paper query. Europe PMC returns JSON, needs no key,
 * supports MeSH, and includes open-access links. NCBI is esearch then esummary
 * and honors NCBI_API_KEY (10 RPS vs 3 RPS). A zero-hit NCBI result includes
 * query_translation so the next query can drop a term.
 * lookup — abstracts for up to 25 PMIDs, PMCIDs, or DOIs in one Europe PMC
 * core request.
 * citations — Europe PMC's list of papers that cite one PMID, PMCID, or DOI.
 * A DOI is resolved to a PMID first. This is the MEDLINE citing set, not a
 * cross-field trail (that is openalex_citations).
 */
import { defineTool } from 'ah-dsh-tools'
import { resolveEnv } from './credential-env.js'
import { cooldownFailure, fetchJson, getLimiter, searchUserAgent } from './search-http.js'
import {
  fromEuropePmcResult,
  fromNcbiSummary,
  renderPapers,
} from './search-normalize.js'

const EUROPE_PMC_ROOT = 'https://www.ebi.ac.uk/europepmc/webservices/rest'
const EUROPE_PMC = `${EUROPE_PMC_ROOT}/search`
const NCBI = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils'
const SOURCES = ['europepmc', 'ncbi']
const RESULT_TYPES = ['lite', 'core']
const ACTIONS = ['search', 'lookup', 'citations']
const MAX_LOOKUP_IDS = 25

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'citations') {
    const cited = value.cited ? `${value.cited.source}:${value.cited.id}` : 'record'
    const header = `Europe PMC citations · ${cited} · ${value.hit_count ?? value.results.length} citing`
    return [{ type: 'text', text: `${header}\n\n${renderPapers(value.results || [])}` }]
  }
  const header = [
    value.action === 'lookup' ? 'Europe PMC lookup' : (value.source === 'ncbi' ? 'PubMed (NCBI)' : 'Europe PMC'),
    `${value.hit_count ?? value.results.length} total`,
    value.unrecognized?.length ? `${value.unrecognized.length} unrecognized id(s)` : null,
    value.next_cursor_mark ? 'more results available via cursor_mark' : null,
  ].filter(Boolean).join(' · ')
  const hint = value.hit_count === 0 && value.query_translation
    ? `\n\nNCBI translated the query to: ${value.query_translation}. Drop a term or OR two synonyms and search again.`
    : ''
  return [{ type: 'text', text: `${header}\n\n${renderPapers(value.results || [])}${hint}` }]
}

/** Add Europe PMC's SRC:PPR restriction unless the query already scopes by SRC. */
export function buildEuropePmcQuery(query, preprints) {
  const raw = String(query || '').trim()
  return preprints && !/\bSRC:/.test(raw) ? `(${raw}) AND SRC:PPR` : raw
}

export function parseIdList(value) {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[\s,]+/)
  return raw.map((item) => String(item).trim()).filter(Boolean)
}

function cleanPmid(value) {
  const raw = String(value || '').trim().replace(/^pmid:\s*/i, '')
  return /^\d{1,9}$/.test(raw) ? raw : null
}

function cleanPmcid(value) {
  const raw = String(value || '').trim().replace(/^pmcid:\s*/i, '')
  const match = raw.match(/^PMC(\d+)$/i)
  return match ? `PMC${match[1]}` : null
}

function cleanDoi(value) {
  const raw = String(value || '').trim().replace(/^doi:\s*/i, '')
  return /^10\.\d{4,9}\/\S+$/i.test(raw) ? raw : null
}

/** Europe PMC query for a batch of PMIDs, PMCIDs, and DOIs. */
export function buildEuropePmcIdQuery(ids) {
  const clauses = []
  const unrecognized = []
  const seen = new Set()
  for (const token of ids) {
    const pmcid = cleanPmcid(token)
    const pmid = cleanPmid(token)
    const doi = cleanDoi(token)
    const clause = pmcid
      ? `PMCID:${pmcid}`
      : pmid
        ? `(EXT_ID:${pmid} AND SRC:MED)`
        : doi
          ? `DOI:"${doi}"`
          : null
    if (!clause) {
      unrecognized.push(token)
      continue
    }
    if (seen.has(clause)) continue
    seen.add(clause)
    clauses.push(clause)
  }
  return { query: clauses.join(' OR '), unrecognized, count: clauses.length }
}

function asList(value) {
  if (!value) return []
  return Array.isArray(value) ? value : [value]
}

function fromCitation(entry) {
  if (!entry || typeof entry !== 'object') return null
  return fromEuropePmcResult({
    ...entry,
    pmid: entry.pmid || (entry.source === 'MED' && /^\d+$/.test(String(entry.id || '')) ? entry.id : null),
    pmcid: entry.pmcid || (entry.source === 'PMC' ? entry.id : null),
    journalTitle: entry.journalTitle || entry.journalAbbreviation || null,
  })
}

function httpClient(deps) {
  return deps?.fetchJson || fetchJson
}

async function envValue(deps, name) {
  if (deps?.resolveEnv) return deps.resolveEnv(name)
  return resolveEnv(name)
}

async function searchEuropePmc(args, exec, fetchImpl) {
  const query = buildEuropePmcQuery(args.query, args.preprints)
  const params = new URLSearchParams({
    query,
    format: 'json',
    resultType: RESULT_TYPES.includes(args.result_type) ? args.result_type : 'lite',
    pageSize: String(Math.min(Math.max(Number(args.max_results) || 25, 1), 100)),
  })
  if (args.cursor_mark) params.set('cursorMark', String(args.cursor_mark))
  if (args.sort) params.set('sort', String(args.sort).trim())

  const limiter = getLimiter('europepmc', { minIntervalMs: 200 })
  const result = await limiter.run(() => fetchImpl(`${EUROPE_PMC}?${params}`, {
    signal: exec.signal,
    headers: { 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    const paused = cooldownFailure('Europe PMC', result)
    if (paused) return paused
    return { error: `Europe PMC API error ${result.status}`, status: result.status, detail: result.detail ?? result.error }
  }
  const data = result.data || {}
  const results = asList(data.resultList?.result).map(fromEuropePmcResult).filter(Boolean)
  return {
    source: 'europepmc',
    hit_count: data.hitCount ?? results.length,
    next_cursor_mark: data.nextCursorMark || null,
    results,
  }
}

async function searchNcbi(args, exec, fetchImpl, deps) {
  const [apiKey, email] = await Promise.all([
    envValue(deps, 'NCBI_API_KEY'),
    envValue(deps, 'NCBI_EMAIL').then((value) => value || envValue(deps, 'UNPAYWALL_EMAIL')),
  ])
  const common = { tool: 'academic-harness' }
  if (apiKey) common.api_key = apiKey
  if (email) common.email = email
  const userAgent = { 'User-Agent': searchUserAgent(email) }
  const limiter = getLimiter('ncbi', { minIntervalMs: apiKey ? 100 : 334 })

  const esearchParams = new URLSearchParams({
    db: 'pubmed',
    retmode: 'json',
    term: String(args.query).trim(),
    retmax: String(Math.min(Math.max(Number(args.max_results) || 25, 1), 100)),
    sort: args.sort === 'pub_date' ? 'pub_date' : 'relevance',
    ...common,
  })
  const search = await limiter.run(() => fetchImpl(`${NCBI}/esearch.fcgi?${esearchParams}`, {
    signal: exec.signal,
    headers: userAgent,
  }))
  if (!search.ok) {
    return { error: `NCBI E-utilities error ${search.status}`, status: search.status, detail: search.detail ?? search.error }
  }
  const searchData = search.data?.esearchresult || {}
  if (searchData.ERROR) return { error: `NCBI E-utilities: ${searchData.ERROR}` }
  const queryTranslation = searchData.querytranslation || null
  const ids = searchData.idlist || []
  if (!ids.length) return { source: 'ncbi', hit_count: 0, query_translation: queryTranslation, results: [] }

  const summaryParams = new URLSearchParams({
    db: 'pubmed',
    retmode: 'json',
    id: ids.join(','),
    ...common,
  })
  const summary = await limiter.run(() => fetchImpl(`${NCBI}/esummary.fcgi?${summaryParams}`, {
    signal: exec.signal,
    headers: userAgent,
  }))
  if (!summary.ok) {
    return { error: `NCBI E-utilities error ${summary.status}`, status: summary.status, detail: summary.detail ?? summary.error }
  }
  const summaryData = summary.data?.result || {}
  const results = (summaryData.uids || ids)
    .map((uid) => fromNcbiSummary(summaryData[uid]))
    .filter(Boolean)
  return {
    source: 'ncbi',
    hit_count: Number(searchData.count) || results.length,
    query_translation: queryTranslation,
    results,
  }
}

async function lookupEuropePmc(args, exec, fetchImpl) {
  const ids = parseIdList(args.ids)
  if (!ids.length) return { error: 'lookup needs ids: PMIDs, PMCIDs, or DOIs (max 25)' }
  if (ids.length > MAX_LOOKUP_IDS) {
    return { error: `lookup accepts at most ${MAX_LOOKUP_IDS} ids; split the list and call again` }
  }
  if (args.source === 'ncbi') {
    return { error: 'lookup is Europe PMC only; NCBI esummary does not return abstracts' }
  }
  const built = buildEuropePmcIdQuery(ids)
  if (!built.count) return { error: 'none of the ids are a PMID, PMCID, or DOI', unrecognized: built.unrecognized }
  const found = await searchEuropePmc({
    query: built.query,
    max_results: built.count,
    result_type: 'core',
  }, exec, fetchImpl)
  if (found.error) return found
  return { action: 'lookup', ...found, unrecognized: built.unrecognized }
}

async function citationsEuropePmc(args, exec, fetchImpl) {
  const page = Math.max(1, Number(args.page) || 1)
  const pageSize = Math.min(Math.max(Number(args.page_size || args.max_results) || 25, 1), 100)
  let target = null
  const pmid = cleanPmid(args.pmid)
  const pmcid = cleanPmcid(args.pmcid)
  const doi = cleanDoi(args.doi)
  if (pmid) target = { source: 'MED', id: pmid }
  else if (pmcid) target = { source: 'PMC', id: pmcid }
  else if (doi) {
    const found = await searchEuropePmc({
      query: `DOI:"${doi}"`,
      max_results: 1,
      result_type: 'lite',
    }, exec, fetchImpl)
    if (found.error) return found
    const paper = found.results?.[0]
    if (!paper) return { action: 'citations', error: `No Europe PMC record for DOI ${doi}` }
    if (paper.pmid) target = { source: 'MED', id: paper.pmid }
    else if (paper.pmcid) target = { source: 'PMC', id: paper.pmcid }
    else return { action: 'citations', error: `Europe PMC has no PMID or PMCID for DOI ${doi}, so it has no citation list`, doi }
  } else {
    return { error: 'citations needs a pmid, pmcid, or doi' }
  }

  const params = new URLSearchParams({
    format: 'json',
    page: String(page),
    pageSize: String(pageSize),
  })
  const url = `${EUROPE_PMC_ROOT}/${target.source}/${encodeURIComponent(target.id)}/citations?${params}`
  const limiter = getLimiter('europepmc', { minIntervalMs: 200 })
  const result = await limiter.run(() => fetchImpl(url, {
    signal: exec.signal,
    headers: { 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) {
    const paused = cooldownFailure('Europe PMC', result)
    if (paused) return paused
    return { error: `Europe PMC API error ${result.status}`, status: result.status, detail: result.detail ?? result.error }
  }
  const data = result.data || {}
  const results = asList(data.citationList?.citation).map(fromCitation).filter(Boolean)
  return {
    action: 'citations',
    source: 'europepmc',
    cited: target,
    page,
    page_size: pageSize,
    hit_count: data.hitCount ?? results.length,
    results,
  }
}

export async function runPubMedSearch(args, exec, deps = {}) {
  const fetchImpl = httpClient(deps)
  const action = String(args.action || 'search').toLowerCase()
  if (!ACTIONS.includes(action)) return { error: `action must be one of ${ACTIONS.join(', ')}` }
  if (action === 'lookup') return lookupEuropePmc(args, exec, fetchImpl)
  if (action === 'citations') return citationsEuropePmc(args, exec, fetchImpl)
  if (!String(args.query || '').trim()) return { error: 'query is required' }
  const source = SOURCES.includes(args.source) ? args.source : 'europepmc'
  if (args.source && !SOURCES.includes(args.source)) {
    return { error: `source must be one of ${SOURCES.join(', ')}` }
  }
  if (args.preprints && source === 'ncbi') {
    return { error: 'preprints: true is Europe PMC only; use source="europepmc" (Europe PMC indexes bioRxiv/medRxiv)' }
  }
  return source === 'ncbi' ? searchNcbi(args, exec, fetchImpl, deps) : searchEuropePmc(args, exec, fetchImpl)
}

export const name = 'academic-harness-pubmed-search'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'pubmed_search',
    description: [
      'Search biomedical literature, fetch abstracts for known ids, or list the papers that cite one record.',
      'action=search (default): Europe PMC, or source=ncbi. Use two to five content terms; a pasted question or a long AND-list matches nothing. A known paper is its DOI, or first author plus year plus journal. preprints:true limits Europe PMC to SRC:PPR (bioRxiv, medRxiv, and others). A zero-hit NCBI result includes query_translation: drop a term or OR two synonyms. NCBI_API_KEY raises E-utilities from 3 to 10 RPS.',
      'action=lookup: ids of PMIDs, PMCIDs, or DOIs, at most 25. One Europe PMC core request, with abstracts. A DOI search is how a non-PMC paper gets a PMID.',
      'action=citations: pmid, pmcid, or doi. Europe PMC\'s MEDLINE citing list (page, page_size). A DOI is resolved to a PMID first. Abstracts are not in that list; pass the returned PMIDs to lookup. For a cross-field trail use openalex_citations. bioRxiv date or single-DOI browse is domain_search source=biorxiv; it is not a topic search. Full text is paper_context or paper_download, PubMed Central and Europe PMC before the publisher.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default), lookup (ids → abstracts), or citations (papers that cite one record).' },
      query: { type: 'string', description: 'search: Europe PMC or PubMed query, including MeSH terms. Two to five content terms.' },
      ids: { type: 'array', items: { type: 'string' }, description: 'lookup: PMIDs, PMCIDs, or DOIs. Max 25.' },
      pmid: { type: 'string', description: 'citations: PubMed ID of the cited paper.' },
      pmcid: { type: 'string', description: 'citations: PMCID of the cited paper, when it has no PMID.' },
      doi: { type: 'string', description: 'citations: DOI. Resolved to a PMID or PMCID before the citation list is fetched.' },
      page: { type: 'number', description: 'citations: 1-based page. Default 1.' },
      page_size: { type: 'number', description: 'citations: page size, 1-100. Default 25.' },
      source: { type: 'string', enum: SOURCES, description: 'search only: europepmc (default, no key) or ncbi (PubMed E-utilities).' },
      preprints: { type: 'boolean', description: 'search, Europe PMC only: restrict to preprints via SRC:PPR (bioRxiv/medRxiv and others).' },
      result_type: { type: 'string', enum: RESULT_TYPES, description: 'search, Europe PMC: lite (default) or core (includes abstracts).' },
      max_results: { type: 'number', description: 'search: max results, 1-100. Default 25. Also accepted as citations page_size.' },
      cursor_mark: { type: 'string', description: 'search, Europe PMC: cursorMark from a previous response, for paging.' },
      sort: { type: 'string', description: 'search: Europe PMC sort (e.g. "CITED desc") or NCBI sort ("relevance" or "pub_date").' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => render(value),
    },
    async execute(args, exec) {
      return runPubMedSearch(args, exec)
    },
    presentCall(args) {
      const action = args.action || 'search'
      if (action === 'citations') {
        return { card: 'generic', title: `PubMed citations: ${args.pmid || args.pmcid || args.doi || ''}`, kind: 'search' }
      }
      if (action === 'lookup') return { card: 'generic', title: 'PubMed lookup', kind: 'search' }
      return { card: 'generic', title: `PubMed (${args.source || 'europepmc'}): ${args.query || ''}`, kind: 'search' }
    },
  }))
}
