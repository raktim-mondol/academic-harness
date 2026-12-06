/**
 * MetaboLights public studies.
 *
 * There is no keyword search. A study is a deposited metabolomics dataset, not
 * a paper. File names are returned. Raw files are not downloaded.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/metabolights/ws'
const ACTIONS = ['list', 'study', 'files']
const ACCESSION = /^MTBLS\d+$/
const NOTE = 'This is a deposited MetaboLights study, not a paper. The archive list is accessions only; there is no keyword search. Raw files are not downloaded. A file count is not a count of analytical runs when a run is a folder.'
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
  return getLimiter(test ? 'metabolights:test' : 'metabolights', { minIntervalMs: test ? 0 : 340 })
}

function cap(value, fallback, max, name = 'max_records') {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`${name} must be an integer from 1 to ${max}`)
  return n
}

function textOf(value) {
  if (value == null) return null
  const text = String(value).trim()
  return text || null
}

function accessionsOf(value, max = 3) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[,\s]+/)
  const out = [...new Set(list.map((item) => String(item).trim().toUpperCase()).filter(Boolean))]
  if (!out.length) bad('accession is required, such as MTBLS1')
  if (out.length > max) bad(`at most ${max} MetaboLights accessions`)
  for (const acc of out) if (!ACCESSION.test(acc)) bad(`not a MetaboLights accession: ${acc}`)
  return out.sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)))
}

function stamp(extra) {
  return {
    source: 'metabolights',
    record_kind: 'dataset',
    note: NOTE,
    terms: TERMS,
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

async function send(deps, exec, url) {
  return pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
}

function studyRecord(payload) {
  const content = payload?.content
  if (!content || typeof content !== 'object' || Array.isArray(content)) bad('not a public MetaboLights study')
  const organisms = (content.organism || []).filter((item) => item && typeof item === 'object').map((item) => ({
    organism: textOf(item.organismName),
    organism_part: textOf(item.organismPart),
  })).filter((item) => item.organism || item.organism_part)
  const assays = (content.assays || []).filter((item) => item && typeof item === 'object').map((item) => ({
    assay_number: item.assayNumber ?? null,
    measurement: textOf(item.measurement),
    technology: textOf(item.technology),
    platform: textOf(item.platform),
  }))
  const sampleRows = content.sampleTable?.data || []
  return {
    accession: textOf(content.studyIdentifier),
    title: textOf(content.title),
    description: textOf(content.studyDescription) || textOf(content.description),
    study_status: textOf(content.studyStatus),
    release_year: content.derivedData?.releaseYear ?? null,
    organisms,
    assays,
    assay_count: assays.length,
    technologies: [...new Set(assays.map((item) => item.technology).filter(Boolean))].sort(),
    factors: [...new Set((content.factors || []).map((item) => textOf(item?.name)).filter(Boolean))].sort(),
    sample_count: Array.isArray(sampleRows) ? sampleRows.length : null,
    sample_table: content.sampleTable || null,
  }
}

function sampleTable(table, maxRows) {
  const fields = Object.values(table?.fields || {}).filter((field) => field && typeof field === 'object' && field.index != null)
  fields.sort((a, b) => a.index - b.index)
  const headers = fields.map((field) => String(field.header || `column_${field.index}`))
  const data = table?.data || []
  const rows = data.slice(0, maxRows).map((row) => {
    const record = {}
    headers.forEach((header, index) => { record[header] = row?.[index] ?? '' })
    return record
  })
  return { headers, rows, n_rows_total: data.length, rows_truncated: data.length > rows.length }
}

function globToRegExp(pattern) {
  const body = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${body}$`)
}

export async function runMetabolights(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'list').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'list') {
      const result = await send(deps, exec, `${API}/studies`)
      if (!result.ok) remote({ error: `MetaboLights error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
      const accessions = [...new Set((result.data?.content || []).map((item) => String(item?.accession || item || '').trim().toUpperCase()).filter((item) => ACCESSION.test(item)))]
      accessions.sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)))
      const maxRecords = cap(args.max_records, 25, 100)
      return stamp({
        action,
        count: accessions.length,
        reported_count: result.data?.studies ?? null,
        accessions: accessions.slice(0, maxRecords),
        truncated: accessions.length > maxRecords,
        list_note: 'The public list is accessions only. Read a title with action=study.',
      })
    }
    const accessions = accessionsOf(args.accession, action === 'files' ? 1 : 3)
    if (action === 'study') {
      const includeSamples = args.include_samples === true || args.include_samples === 'true'
      const maxRows = cap(args.max_records, 40, 80)
      const records = []
      const notFound = []
      for (const acc of accessions) {
        const result = await send(deps, exec, `${API}/studies/public/study/${encodeURIComponent(acc)}`)
        if ([401, 403, 404].includes(result.status) || (result.ok && !result.data)) {
          notFound.push(acc)
          continue
        }
        if (!result.ok) remote({ error: `MetaboLights error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
        const record = studyRecord(result.data)
        if (includeSamples) record.sample_table = sampleTable(record.sample_table, maxRows)
        else delete record.sample_table
        records.push(record)
      }
      return stamp({ action, n_requested: accessions.length, records, not_found: notFound })
    }
    const acc = accessions[0]
    const pattern = String(args.pattern || '').trim() || null
    if (pattern && !/^[A-Za-z0-9_. *?[\]!-]{1,100}$/.test(pattern)) bad('pattern must be a short filename glob, such as *.mzML')
    const folder = await send(deps, exec, `${API}/studies/${encodeURIComponent(acc)}/files?include_raw_data=true`)
    if ([401, 403, 404].includes(folder.status)) return stamp({ action, accession: acc, error: 'not_found' })
    if (!folder.ok) remote({ error: `MetaboLights error ${folder.status || ''}`.trim(), status: folder.status, detail: folder.detail ?? folder.error })
    const params = new URLSearchParams({ file_match: 'true', folder_match: 'false' })
    if (pattern) params.set('search_pattern', pattern)
    const data = await send(deps, exec, `${API}/studies/${encodeURIComponent(acc)}/public-data-files?${params}`)
    if (!data.ok) remote({ error: `MetaboLights error ${data.status || ''}`.trim(), status: data.status, detail: data.detail ?? data.error })
    const names = (data.data?.files || []).map((file) => file?.name).filter(Boolean).sort()
    if (pattern) {
      const matcher = globToRegExp(pattern)
      const badNames = names.filter((name) => !matcher.test(name.split('/').pop()))
      if (badNames.length) remote({ error: `MetaboLights returned names that do not match ${pattern}. Call again without pattern.` })
    }
    const shown = names.slice(0, 80)
    const entries = (folder.data?.study || []).filter((item) => item && typeof item === 'object').map((item) => ({
      file: item.file || null,
      type: item.type || null,
      directory: Boolean(item.directory),
    }))
    return stamp({
      action,
      accession: acc,
      pattern,
      n_study_folder_entries: entries.length,
      study_folder: entries.slice(0, 40),
      metadata_files: entries.filter((item) => String(item.type || '').startsWith('metadata') && item.file).map((item) => item.file).sort(),
      n_data_files: names.length,
      data_files: shown,
      data_files_truncated: names.length > shown.length,
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error && !value.accession) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'study') return [{ type: 'text', text: value.records?.[0] ? `${value.records[0].accession}: ${value.records[0].title || 'MetaboLights study'}. Dataset record, not a paper.` : 'MetaboLights study not found' }]
  if (value.action === 'files') return [{ type: 'text', text: `${value.accession}: ${value.n_data_files ?? 0} data file names, none downloaded` }]
  return [{ type: 'text', text: `MetaboLights: ${value.count} public accessions. Titles need action=study.` }]
}

export const name = 'academic-harness-metabolights'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'metabolights',
    description: [
      'Look up public MetaboLights studies. action=list returns a capped page of MTBLS accessions and the full count. There is no keyword search. action=study reads up to three accessions, with an optional capped sample table. action=files lists metadata names and raw-data file names for one accession. pattern is a filename glob such as *.mzML.',
      'A hit is a deposited dataset, not a paper. Raw files are not downloaded. A file count is not a count of runs when a run is a folder.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'list (default), study, or files.' },
      accession: { type: 'string', description: 'study or files: an MTBLS accession. study accepts up to three, comma-separated.' },
      include_samples: { type: 'boolean', description: 'study: include a capped sample table. Default false.' },
      pattern: { type: 'string', description: 'files: a filename glob, such as *.mzML.' },
      max_records: { type: 'number', description: 'list: at most 100 accessions. study: at most 80 sample rows.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runMetabolights(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `MetaboLights ${args.action || 'list'}: ${args.accession || ''}`.trim(), kind: 'search' }
    },
  }))
}
