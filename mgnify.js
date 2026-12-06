/**
 * MGnify metagenomics studies.
 *
 * A hit is a deposited study, not a paper. Analyses are pipeline runs.
 * Reads and analysis results are not downloaded.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/metagenomics/api/v1'
const ACTIONS = ['search', 'study', 'analyses']
const ACCESSION = /^MGYS\d+$/i
const NOTE = 'This is a deposited MGnify study, not a paper. An analysis is one pipeline run. Reads and analysis results are not downloaded.'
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
  const test = Boolean(deps?.fetchJson)
  return getLimiter(test ? 'mgnify:test' : 'mgnify', { minIntervalMs: test ? 0 : 340 })
}

function stamp(extra) {
  return {
    source: 'mgnify',
    record_kind: 'dataset',
    note: NOTE,
    terms: TERMS,
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

function relIds(obj, name) {
  const data = obj?.relationships?.[name]?.data
  if (!data) return []
  const list = Array.isArray(data) ? data : [data]
  return list.map((item) => item?.id).filter(Boolean).sort()
}

function studyOf(obj) {
  const attrs = obj?.attributes || {}
  return {
    accession: obj?.id || attrs.accession || null,
    secondary_accession: attrs['secondary-accession'] || null,
    bioproject: attrs.bioproject || null,
    study_name: attrs['study-name'] || null,
    biome_lineages: relIds(obj, 'biomes'),
    samples_count: attrs['samples-count'] ?? null,
    centre_name: attrs['centre-name'] || null,
    is_private: attrs['is-private'] ?? null,
    last_update: attrs['last-update'] || null,
  }
}

function analysisOf(obj, studyAccession) {
  const attrs = obj?.attributes || {}
  return {
    analysis_accession: obj?.id || attrs.accession || null,
    study_accession: studyAccession || relIds(obj, 'study')[0] || null,
    pipeline_version: attrs['pipeline-version'] == null ? null : String(attrs['pipeline-version']),
    experiment_type: attrs['experiment-type'] || null,
    analysis_status: attrs['analysis-status'] || null,
    run_accession: relIds(obj, 'run')[0] || null,
    sample_accession: relIds(obj, 'sample')[0] || null,
    instrument_platform: attrs['instrument-platform'] || null,
  }
}

function pageCount(data, fallback) {
  const count = Number(data?.meta?.pagination?.count)
  return Number.isFinite(count) ? count : fallback
}

async function send(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  return result
}

function accessionsOf(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[,\s]+/)
  const out = [...new Set(list.map((item) => String(item).trim().toUpperCase()).filter(Boolean))]
  if (!out.length) bad('accession is required, such as MGYS00002008')
  if (out.length > 3) bad('at most 3 MGnify accessions')
  for (const acc of out) if (!ACCESSION.test(acc)) bad(`not an MGnify accession: ${acc}`)
  return out.sort()
}

export async function runMgnify(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'search') {
      const query = String(args.query || '').trim()
      const lineage = String(args.biome_lineage || '').trim()
      if (Boolean(query) === Boolean(lineage)) bad('provide exactly one of query or biome_lineage')
      if (lineage && /[\\/%?#;()]/.test(lineage)) bad('biome_lineage must be a colon-separated lineage such as root:Host-associated:Human:Digestive system')
      const params = new URLSearchParams({ page_size: '25' })
      const url = query
        ? `${API}/studies?${new URLSearchParams({ search: query, page_size: '25' })}`
        : `${API}/biomes/${encodeURI(lineage)}/studies?${params}`
      const result = await send(deps, exec, url)
      if (!result.ok) remote({ error: `MGnify error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
      const rows = (result.data?.data || []).map(studyOf).sort((a, b) => String(a.accession).localeCompare(String(b.accession)))
      const count = pageCount(result.data, rows.length)
      return stamp({
        action,
        spec: query ? { type: 'search', query } : { type: 'biome', lineage },
        count,
        records: rows,
        truncated: count > rows.length,
      })
    }
    if (action === 'analyses') {
      const accessions = accessionsOf(args.accession)
      if (accessions.length !== 1) bad('analyses reads one MGYS accession')
      const accession = accessions[0]
      const result = await send(deps, exec, `${API}/studies/${encodeURIComponent(accession)}/analyses?page_size=25`)
      if (result.status === 404) remote({ error: `MGnify has no study ${accession}`, status: 404 })
      if (!result.ok) remote({ error: `MGnify error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
      const analyses = (result.data?.data || []).map((row) => analysisOf(row, accession)).sort((a, b) => String(a.analysis_accession).localeCompare(String(b.analysis_accession)))
      const count = pageCount(result.data, analyses.length)
      return stamp({ action, study_accession: accession, analyses_count: count, analyses, truncated: count > analyses.length })
    }
    const accessions = accessionsOf(args.accession)
    const includeAnalyses = args.include_analyses === true || args.include_analyses === 'true'
    const studies = []
    const missing = []
    const analyses = {}
    for (const acc of accessions) {
      const result = await send(deps, exec, `${API}/studies/${encodeURIComponent(acc)}`)
      if (result.status === 404 || !result.data?.data) {
        missing.push(acc)
        continue
      }
      if (!result.ok) remote({ error: `MGnify error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
      const record = studyOf(result.data.data)
      if (includeAnalyses) {
        const page = await send(deps, exec, `${API}/studies/${encodeURIComponent(acc)}/analyses?page_size=25`)
        if (!page.ok) remote({ error: `MGnify error ${page.status || ''}`.trim(), status: page.status, detail: page.detail ?? page.error })
        const rows = (page.data?.data || []).map((row) => analysisOf(row, acc))
        record.analyses_total = pageCount(page.data, rows.length)
        record.analyses_page = rows.length
        analyses[acc] = rows
      }
      studies.push(record)
    }
    return stamp({ action, studies, missing, ...(includeAnalyses ? { analyses } : {}) })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'study') return [{ type: 'text', text: value.studies?.[0] ? `${value.studies[0].accession}: ${value.studies[0].study_name || 'MGnify study'}. Dataset record, not a paper.` : 'MGnify study not found' }]
  if (value.action === 'analyses') return [{ type: 'text', text: `${value.study_accession}: ${value.analyses?.length ?? 0} of ${value.analyses_count} analyses. Pipeline runs, not reads.` }]
  return [{ type: 'text', text: `MGnify: ${value.records?.length ?? 0} of ${value.count}. Dataset records, not papers.` }]
}

export const name = 'academic-harness-mgnify'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'mgnify',
    description: [
      'Look up MGnify metagenomics studies. action=search takes exactly one of query or biome_lineage and returns one page of at most 25 studies. A lineage looks like root:Host-associated:Human:Digestive system. action=study reads up to three MGYS accessions. action=analyses reads one page of pipeline runs for one study.',
      'A hit is a deposited dataset, not a paper. Reads and analysis results are not downloaded. include_analyses on a study is one page, not the full analysis list.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default), study, or analyses.' },
      query: { type: 'string', description: 'search: free text. Do not also pass biome_lineage.' },
      biome_lineage: { type: 'string', description: 'search: a colon-separated biome lineage, instead of query.' },
      accession: { type: 'string', description: 'study or analyses: an MGYS accession. study accepts up to three.' },
      include_analyses: { type: 'boolean', description: 'study: also read one page of analyses. Default false.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runMgnify(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `MGnify ${args.action || 'search'}: ${args.accession || args.query || args.biome_lineage || ''}`.trim(), kind: 'search' }
    },
  }))
}
