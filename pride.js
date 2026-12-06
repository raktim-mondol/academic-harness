/**
 * PRIDE Archive projects: mass spectrometry (PXD) and affinity proteomics (PAD).
 *
 * A hit is a deposited proteomics project, not a paper. Spectra are not
 * downloaded. The protein-to-project index covers only part of the archive.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/pride/ws/archive/v2'
const ACTIONS = ['search', 'project', 'protein', 'proteins']
const ACCESSION = /^(PXD|PAD)\d+$/i
const PROTEIN = /^[A-Z][A-Z0-9]{4,9}$/
const NOTE = 'This is a deposited PRIDE project, not a paper. Spectra are not downloaded. A protein search counts projects in PRIDE\'s identification index, which does not cover the whole archive.'
const TERMS = 'https://www.ebi.ac.uk/pride/markdownpage/datapolicy'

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
  return getLimiter(test ? 'pride:test' : 'pride', { minIntervalMs: test ? 0 : 360 })
}

function cap(value, fallback, max) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`max_records must be an integer from 1 to ${max}`)
  return n
}

function header(result, name) {
  const headers = result?.headers
  if (!headers) return null
  if (typeof headers.get === 'function') return headers.get(name)
  return headers[name] ?? headers[name.toLowerCase()] ?? null
}

function names(values) {
  const out = new Set()
  for (const value of values || []) {
    const name = value && typeof value === 'object' ? String(value.name || '').trim() : String(value ?? '').trim()
    if (name) out.add(name)
  }
  return [...out].sort()
}

function people(values) {
  const out = new Set()
  for (const value of values || []) {
    if (!value || typeof value !== 'object') {
      const text = String(value ?? '').trim()
      if (text) out.add(text)
      continue
    }
    const name = String(value.name || '').trim() || [value.firstName, value.lastName].filter(Boolean).join(' ').trim()
    if (name) out.add(name)
  }
  return [...out].sort()
}

function dateOf(value) {
  if (!value) return null
  return String(value).slice(0, 10)
}

function projectRecord(raw, source) {
  const parts = raw.organismsPart || raw.organismParts || []
  return {
    accession: raw.accession || null,
    title: String(raw.title || '').trim(),
    organisms: names(raw.organisms),
    organism_parts: names(parts),
    diseases: names(raw.diseases),
    instruments: names(raw.instruments),
    experiment_types: names(raw.experimentTypes),
    keywords: names(raw.keywords),
    submission_date: dateOf(raw.submissionDate),
    publication_date: dateOf(raw.publicationDate),
    submitters: people(raw.submitters),
    references: (raw.references || []).map((ref) => ({
      pubmed_id: ref?.pubmedID ?? ref?.pubmedId ?? null,
      doi: ref?.doi ? String(ref.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').toLowerCase() : null,
    })),
    source,
  }
}

function stamp(extra) {
  return {
    source: 'pride',
    record_kind: 'dataset',
    note: NOTE,
    license: 'CC0',
    terms: TERMS,
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

async function send(deps, exec, url) {
  return pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 30000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
}

function rowsOf(data) {
  if (Array.isArray(data)) return data
  if (Array.isArray(data?.list)) return data.list
  return []
}

function accessionsOf(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[,\s]+/)
  const out = [...new Set(list.map((item) => String(item).trim().toUpperCase()).filter(Boolean))]
  if (!out.length) bad('accession is required, such as PXD010154')
  if (out.length > 5) bad('at most 5 PRIDE accessions')
  for (const acc of out) if (!ACCESSION.test(acc)) bad(`not a PRIDE accession: ${acc}`)
  return out
}

export async function runPride(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'search') {
      const keyword = String(args.keyword || args.query || '').trim()
      const organism = String(args.organism || '').trim()
      const instrument = String(args.instrument || '').trim()
      const disease = String(args.disease || '').trim()
      const extra = String(args.extra_filter || '').trim()
      if (!keyword && !organism && !instrument && !disease && !extra) bad('keyword, organism, instrument, disease, or extra_filter is required')
      const filters = []
      if (organism) filters.push(`organisms==${organism}`)
      if (instrument) filters.push(`instruments==${instrument}`)
      if (disease) filters.push(`diseases==${disease}`)
      if (extra) {
        if (!/^[A-Za-z0-9_.]+==.+$/.test(extra)) bad('extra_filter must look like experimentTypes==Shotgun proteomics')
        filters.push(extra)
      }
      const maxRecords = cap(args.max_records, 10, 25)
      const params = new URLSearchParams({ pageSize: String(maxRecords), page: '0', sortFields: 'accession', sortDirection: 'ASC' })
      if (keyword) params.set('keyword', keyword)
      if (filters.length) params.set('filter', filters.join(','))
      const result = await send(deps, exec, `${API}/search/projects?${params}`)
      if (!result.ok) remote({ error: `PRIDE error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
      const totalHeader = header(result, 'total_records')
      const apiTotal = totalHeader == null || totalHeader === '' ? null : Number(totalHeader)
      if (apiTotal != null && !Number.isInteger(apiTotal)) remote({ error: 'PRIDE total_records was not a number' })
      const records = rowsOf(result.data).slice(0, maxRecords).map((row) => projectRecord(row, 'search'))
      return stamp({
        action,
        filter: filters.join(',') || null,
        api_total: apiTotal,
        records,
        records_truncated: apiTotal != null ? apiTotal > records.length : records.length >= maxRecords,
      })
    }
    if (action === 'protein') {
      const protein = String(args.protein_accession || args.accession || '').trim().toUpperCase()
      if (!PROTEIN.test(protein) || protein.includes('-')) bad('protein_accession must be a UniProt accession without an isoform suffix, such as P04637')
      const result = await send(deps, exec, `${API}/proteins/search?${new URLSearchParams({ accession: protein })}`)
      if (!result.ok) remote({ error: `PRIDE error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
      const records = rowsOf(result.data).map((row) => {
        const projects = (row.projects || []).map((item) => (typeof item === 'string' ? item : item?.accession)).filter(Boolean).sort()
        return { protein_accession: row.proteinAccession || protein, n_projects: projects.length, projects: projects.slice(0, 40), projects_truncated: projects.length > 40 }
      })
      return stamp({
        action,
        query_accession: protein,
        n_records: records.length,
        records,
        index_note: 'n_projects counts projects in the identification index. A project absent from this list may still have identified the protein.',
      })
    }
    if (action === 'proteins') {
      const accessions = accessionsOf(args.accession)
      if (accessions.length !== 1) bad('proteins reads one PAD accession')
      const accession = accessions[0]
      if (!accession.startsWith('PAD')) bad('proteins lists an affinity-proteomics PAD project. A PXD project returns no protein rows here.')
      const keyword = String(args.keyword || '').trim()
      const maxRecords = cap(args.max_records, 25, 50)
      const params = new URLSearchParams({ projectAccession: accession, pageSize: String(maxRecords), page: '0' })
      if (keyword) params.set('keyword', keyword)
      const result = await send(deps, exec, `${API}/pride-ap/search/proteins?${params}`)
      if (!result.ok) remote({ error: `PRIDE error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
      const proteins = rowsOf(result.data).slice(0, maxRecords).map((row) => ({
        protein_accession: row.proteinAccession || null,
        protein_name: row.proteinName || null,
        gene: row.gene || null,
        project_count: row.projectCount ?? null,
      })).sort((a, b) => String(a.protein_accession).localeCompare(String(b.protein_accession)))
      return stamp({ action, project_accession: accession, n_proteins: proteins.length, proteins, proteins_truncated: proteins.length >= maxRecords })
    }
    const accessions = accessionsOf(args.accession)
    const records = []
    const notFound = []
    for (const acc of accessions) {
      const result = await send(deps, exec, `${API}/projects/${encodeURIComponent(acc)}`)
      if (result.status === 404) {
        notFound.push(acc)
        continue
      }
      if (!result.ok) remote({ error: `PRIDE error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
      if (!result.data) notFound.push(acc)
      else records.push(projectRecord(result.data, 'detail'))
    }
    return stamp({ action, n_requested: accessions.length, records, not_found: notFound })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'protein') return [{ type: 'text', text: `${value.query_accession}: ${value.records?.[0]?.n_projects ?? 0} indexed projects. The index is partial.` }]
  if (value.action === 'project') return [{ type: 'text', text: value.records?.[0] ? `${value.records[0].accession}: ${value.records[0].title}. Dataset record, not a paper.` : 'PRIDE project not found' }]
  return [{ type: 'text', text: `PRIDE ${value.action}: ${value.records?.length ?? value.n_proteins ?? 0}. Dataset records, not papers.` }]
}

export const name = 'academic-harness-pride'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'pride',
    description: [
      'Look up PRIDE proteomics projects. action=search filters by keyword, organism, instrument, or disease, using PRIDE\'s exact facet wording, and returns at most 25 projects. action=project reads up to five PXD or PAD accessions. action=protein lists mass-spectrometry projects in the identification index for one UniProt accession. action=proteins lists proteins for one PAD project.',
      'A hit is a deposited dataset, not a paper. Spectra are not downloaded. The protein index does not cover every project, so a count from action=protein can be low.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default), project, protein, or proteins.' },
      keyword: { type: 'string', description: 'search or proteins: free text.' },
      query: { type: 'string', description: 'search: alias of keyword.' },
      organism: { type: 'string', description: 'search: a PRIDE organism facet, such as Homo sapiens (human).' },
      instrument: { type: 'string', description: 'search: a PRIDE instrument facet.' },
      disease: { type: 'string', description: 'search: a PRIDE disease facet.' },
      extra_filter: { type: 'string', description: 'search: one extra facet, such as experimentTypes==Shotgun proteomics.' },
      accession: { type: 'string', description: 'project or proteins: PXD or PAD accession.' },
      protein_accession: { type: 'string', description: 'protein: a UniProt accession such as P04637, without an isoform suffix.' },
      max_records: { type: 'number', description: 'search: at most 25. proteins: at most 50.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runPride(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `PRIDE ${args.action || 'search'}: ${args.accession || args.protein_accession || args.keyword || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
