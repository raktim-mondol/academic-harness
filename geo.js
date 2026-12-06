/**
 * GEO series metadata from NCBI E-utilities (db=gds) and the accession viewer.
 *
 * A series is a deposited dataset, not a paper. Supplementary files are returned
 * as https links. Expression matrices, SOFT family files, and reads are not downloaded.
 */
import { defineTool } from 'ah-dsh-tools'
import { resolveEnv } from './credential-env.js'
import { fetchJson, fetchText, getLimiter, searchUserAgent } from './search-http.js'

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils'
const GEO = 'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi'
const ACTIONS = ['search', 'series']
const GSE = /^GSE\d+$/
const FIELDS = ['uid', 'accession', 'title', 'summary', 'gdstype', 'taxon', 'n_samples', 'pdat', 'suppfile', 'ftplink', 'bioproject', 'gpl', 'gse', 'pubmedids', 'platformtitle', 'platformtaxa', 'samplestaxa', 'entrytype']
const NOTE = 'This is a deposited GEO series, not a paper. Supplementary files are links. Expression matrices and reads are not downloaded.'
const TERMS = 'https://www.ncbi.nlm.nih.gov/home/about/policies/'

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

function pace(deps, ms) {
  const test = Boolean(deps?.fetchJson)
  return getLimiter(test ? 'geo:test' : 'geo', { minIntervalMs: test ? 0 : ms })
}

function cap(value, fallback, max) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`max_records must be an integer from 1 to ${max}`)
  return n
}

function httpsFtp(url) {
  if (typeof url !== 'string' || !url.startsWith('ftp://ftp.ncbi.nlm.nih.gov/')) return url || null
  return `https://${url.slice('ftp://'.length)}`
}

function accessionsOf(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[,\s]+/)
  const out = [...new Set(list.map((item) => String(item).trim()).filter(Boolean))]
  if (!out.length) bad('accession is required, such as GSE84133')
  if (out.length > 3) bad('at most 3 GEO series accessions')
  for (const acc of out) if (!GSE.test(acc)) bad(`not a GSE accession: ${acc}`)
  return out
}

function stamp(extra) {
  return {
    source: 'geo',
    record_kind: 'dataset',
    note: NOTE,
    terms: TERMS,
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

async function ncbiCommon(deps) {
  if (deps?.fetchJson) return { params: { tool: 'academic-harness' }, email: '', interval: 0 }
  const [apiKey, email] = await Promise.all([
    resolveEnv('NCBI_API_KEY').catch(() => ''),
    resolveEnv('NCBI_EMAIL').catch(() => ''),
  ])
  const params = { tool: 'academic-harness' }
  if (apiKey) params.api_key = apiKey
  if (email) params.email = email
  return { params, email: email || '', interval: apiKey ? 120 : 340 }
}

function warningsOf(result) {
  const warnings = {}
  for (const part of ['errorlist', 'warninglist']) {
    for (const [kind, words] of Object.entries(result?.[part] || {})) {
      const list = (Array.isArray(words) ? words : [words]).filter((word) => word && word !== 'No items found.')
      if (list.length) warnings[kind] = list
    }
  }
  return warnings
}

function trimSummary(doc) {
  const row = {}
  for (const key of FIELDS) if (doc[key] != null) row[key] = doc[key]
  if (row.ftplink) row.ftplink = httpsFtp(row.ftplink)
  if (row.n_samples != null) {
    const n = Number(row.n_samples)
    row.n_samples = Number.isInteger(n) ? n : null
  }
  row.samples = (Array.isArray(doc.samples) ? doc.samples : [])
    .filter((sample) => sample && typeof sample === 'object')
    .map((sample) => ({ accession: sample.accession || null, title: sample.title || null }))
    .sort((a, b) => String(a.accession).localeCompare(String(b.accession)))
  return row
}

function softEntities(text) {
  const entities = []
  let current = null
  for (const line of String(text || '').split(/\r?\n/)) {
    const entity = line.match(/^\^([A-Z]+) = (\S+)\s*$/)
    if (entity) {
      current = {}
      entities.push({ kind: entity[1], accession: entity[2], attrs: current })
      continue
    }
    if (!current) continue
    const attr = line.match(/^!([^=]+)=(.*)$/)
    if (!attr) continue
    const key = attr[1].trimEnd() || attr[1][0]
    current[key] = current[key] || []
    current[key].push(attr[2].trim())
  }
  return entities
}

function first(attrs, key) {
  return attrs[key]?.[0] || null
}

function characteristics(values) {
  return (values || []).map((value) => {
    const split = value.indexOf(': ')
    if (split >= 0) return { tag: value.slice(0, split).trim(), value: value.slice(split + 2).trim() }
    if (value.endsWith(':') && value.indexOf(':') === value.length - 1) return { tag: value.slice(0, -1).trim(), value: '' }
    return { tag: '', value: value.trim() }
  })
}

function seriesHeader(text) {
  const series = softEntities(text).find((entity) => entity.kind === 'SERIES')
  if (!series) bad('no SERIES block in the GEO record')
  const attrs = series.attrs
  const files = (attrs.Series_supplementary_file || []).map(httpsFtp).filter((url) => url && url.toUpperCase() !== 'NONE').sort()
  return {
    accession: first(attrs, 'Series_geo_accession') || series.accession,
    title: first(attrs, 'Series_title'),
    status: first(attrs, 'Series_status'),
    submission_date: first(attrs, 'Series_submission_date'),
    last_update_date: first(attrs, 'Series_last_update_date'),
    summary: (attrs.Series_summary || []).join(' '),
    overall_design: (attrs.Series_overall_design || []).join(' '),
    series_type: attrs.Series_type || [],
    pubmed_ids: attrs.Series_pubmed_id || [],
    platforms: [...(attrs.Series_platform_id || [])].sort(),
    sample_ids: [...(attrs.Series_sample_id || [])].sort(),
    supplementary_files: files,
    relations: attrs.Series_relation || [],
  }
}

function sampleRows(text) {
  const rows = []
  for (const entity of softEntities(text)) {
    if (entity.kind !== 'SAMPLE') continue
    const attrs = entity.attrs
    const organisms = [...new Set([...(attrs.Sample_organism_ch1 || []), ...(attrs.Sample_organism_ch2 || [])])].sort()
    const files = Object.entries(attrs)
      .filter(([key]) => key.startsWith('Sample_supplementary_file'))
      .flatMap(([, values]) => values.map(httpsFtp))
      .filter((url) => url && url.toUpperCase() !== 'NONE')
      .sort()
    rows.push({
      accession: first(attrs, 'Sample_geo_accession') || entity.accession,
      title: first(attrs, 'Sample_title'),
      type: first(attrs, 'Sample_type'),
      source_name: first(attrs, 'Sample_source_name_ch1'),
      organism: organisms,
      characteristics: characteristics([...(attrs.Sample_characteristics_ch1 || []), ...(attrs.Sample_characteristics_ch2 || [])]),
      molecule: first(attrs, 'Sample_molecule_ch1'),
      library_strategy: first(attrs, 'Sample_library_strategy'),
      platform_id: first(attrs, 'Sample_platform_id'),
      supplementary_files: files,
    })
  }
  rows.sort((a, b) => String(a.accession).localeCompare(String(b.accession)))
  return rows
}

async function callJson(deps, exec, url, identity) {
  const result = await pace(deps, identity.interval).run(() => jsonClient(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent(identity.email) },
  }))
  if (!result.ok) remote({ error: `NCBI E-utilities error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  return result.data || {}
}

async function esearch(deps, exec, identity, term, retmax) {
  const params = new URLSearchParams({ db: 'gds', term, retmode: 'json', retmax: String(retmax), ...identity.params })
  const data = await callJson(deps, exec, `${EUTILS}/esearch.fcgi?${params}`, identity)
  const result = data.esearchresult || {}
  if (result.ERROR) remote({ error: `GEO search error: ${String(result.ERROR).slice(0, 300)}` })
  return {
    count: Number(result.count) || 0,
    ids: result.idlist || [],
    query_as_run: result.querytranslation || null,
    search_warnings: warningsOf(result),
  }
}

async function esummary(deps, exec, identity, ids) {
  if (!ids.length) return {}
  const params = new URLSearchParams({ db: 'gds', id: ids.join(','), retmode: 'json', version: '2.0', ...identity.params })
  const data = await callJson(deps, exec, `${EUTILS}/esummary.fcgi?${params}`, identity)
  const result = data.result
  if (!result || typeof result !== 'object') remote({ error: 'GEO summary returned no records' })
  const docs = {}
  for (const uid of result.uids || []) {
    const doc = result[uid]
    if (doc?.accession) docs[doc.accession] = doc
  }
  return docs
}

async function soft(deps, exec, identity, accession, targ) {
  const params = new URLSearchParams({ acc: accession, targ, form: 'text', view: 'brief' })
  const result = await pace(deps, identity.interval).run(() => textClient(deps)(`${GEO}?${params}`, {
    signal: exec?.signal,
    timeoutMs: 60000,
    maxBytes: 1_500_000,
    headers: { Accept: 'text/plain', 'User-Agent': searchUserAgent(identity.email) },
  }))
  if (!result.ok) remote({ error: `GEO record for ${accession} could not be read`, status: result.status, detail: result.detail ?? result.error })
  const text = result.data || ''
  if (!text.includes('^SERIES') && !text.includes('^SAMPLE')) remote({ error: `GEO returned no series record for ${accession}` })
  return text
}

export async function runGeo(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    const identity = await ncbiCommon(deps)
    if (action === 'search') {
      const term = String(args.term || args.query || '').trim()
      if (!term) bad('term is required. Include gse[ETYP] to keep series.')
      const maxRecords = cap(args.max_records, 10, 25)
      const found = await esearch(deps, exec, identity, term, maxRecords)
      const docs = await esummary(deps, exec, identity, found.ids)
      const records = Object.keys(docs).sort().map((acc) => trimSummary(docs[acc]))
      return stamp({
        action,
        term,
        count: found.count,
        query_as_run: found.query_as_run,
        search_warnings: found.search_warnings,
        retrieved: records.length,
        complete: found.count === records.length,
        records,
        warning_note: Object.keys(found.search_warnings).length ? 'count and records describe query_as_run, not the term as written.' : null,
      })
    }
    const accessions = accessionsOf(args.accession || args.accessions)
    const includeSamples = args.include_samples === true || args.include_samples === 'true'
    const term = `(${accessions.map((acc) => `${acc}[ACCN]`).join(' OR ')}) AND gse[ETYP]`
    const found = await esearch(deps, exec, identity, term, Math.max(accessions.length * 2, 6))
    const docs = await esummary(deps, exec, identity, found.ids)
    const missing = accessions.filter((acc) => !docs[acc])
    if (missing.length) return stamp({ action, error: `accessions not found in GEO DataSets: ${missing.join(', ')}`, missing })
    const records = []
    for (const acc of [...accessions].sort()) {
      const header = seriesHeader(await soft(deps, exec, identity, acc, 'self'))
      let samples = []
      let samplesError = null
      if (includeSamples) {
        try {
          samples = sampleRows(await soft(deps, exec, identity, acc, 'gsm'))
        } catch (error) {
          if (error?.code === 'remote') samplesError = error.payload.error
          else throw error
        }
      }
      const shown = samples.slice(0, 30)
      const organisms = [...new Set(samples.flatMap((sample) => sample.organism))]
      const taxon = organisms.length ? organisms : String(docs[acc].taxon || '').split(';').map((item) => item.trim()).filter(Boolean)
      records.push({
        accession: acc,
        title: header.title,
        organism: taxon.sort(),
        series_type: header.series_type,
        status: header.status,
        submission_date: header.submission_date,
        last_update_date: header.last_update_date,
        summary: header.summary,
        overall_design: header.overall_design,
        pubmed_ids: header.pubmed_ids,
        relations: header.relations,
        platforms: header.platforms,
        n_sample_ids: header.sample_ids.length,
        sample_ids: header.sample_ids.slice(0, 40),
        sample_ids_truncated: header.sample_ids.length > 40,
        n_samples: includeSamples && !samplesError ? samples.length : (Number(docs[acc].n_samples) || header.sample_ids.length),
        samples: shown,
        samples_truncated: samples.length > shown.length,
        samples_error: samplesError,
        supplementary_files: {
          series: header.supplementary_files,
          samples: Object.fromEntries(shown.filter((sample) => sample.supplementary_files.length).map((sample) => [sample.accession, sample.supplementary_files])),
          ftp_root: httpsFtp(docs[acc].ftplink),
        },
        esummary: trimSummary(docs[acc]),
      })
    }
    return stamp({
      action,
      n_requested: accessions.length,
      include_samples: includeSamples,
      records,
      superseries_note: records.some((row) => row.relations.some((item) => /super\s*series|sub\s*series/i.test(item))) ? 'A SuperSeries repeats samples from its SubSeries. Count distinct GSM accessions before adding sample totals.' : null,
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'series') {
    const row = value.records?.[0]
    return [{ type: 'text', text: row ? `${row.accession}: ${row.title || 'GEO series'} (${row.n_samples} samples). Dataset record, not a paper.` : 'No GEO series' }]
  }
  return [{ type: 'text', text: `GEO search: ${value.retrieved} of ${value.count}. Dataset records, not papers.` }]
}

export const name = 'academic-harness-geo'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'geo',
    description: [
      'Look up NCBI Gene Expression Omnibus series. action=search runs an E-utilities term on db=gds (include gse[ETYP] for series) and returns at most 25 summary records. action=series reads one to three GSE accessions: the series header, platforms, PubMed ids, and supplementary-file links. include_samples=true adds brief sample headers, capped at 30.',
      'A hit is a deposited dataset, not a paper. Expression matrices and reads are not downloaded. A SuperSeries repeats its SubSeries samples.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default) or series.' },
      term: { type: 'string', description: 'search: an E-utilities term. Add gse[ETYP] to keep series.' },
      query: { type: 'string', description: 'search: alias of term.' },
      accession: { type: 'string', description: 'series: a GSE accession, or up to three separated by commas.' },
      include_samples: { type: 'boolean', description: 'series: also read sample headers. Default false.' },
      max_records: { type: 'number', description: 'search: how many series to return, at most 25.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runGeo(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `GEO ${args.action || 'search'}: ${args.accession || args.term || args.query || ''}`.trim(), kind: 'search' }
    },
  }))
}
