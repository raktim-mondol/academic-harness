/**
 * ArrayExpress experiments from the BioStudies API.
 *
 * A hit is a deposited functional-genomics experiment, not a paper. File links
 * are returned. Expression matrices and reads are not downloaded. A sample-sheet
 * row is a file or a channel, not a donor.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, fetchText, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/biostudies'
const ACTIONS = ['search', 'experiment', 'files', 'samples']
const ACCESSION = /^E-[A-Z]{4}-\d{1,9}$/
const NOTE = 'This is a deposited ArrayExpress experiment, not a paper. A facet value must match ArrayExpress\'s own term or the search returns nothing. A sample-sheet row is a file or a channel, not a donor. Matrices and reads are not downloaded.'
const TERMS = 'https://www.ebi.ac.uk/about/terms-of-use'
const SDRF_CAP = 1_000_000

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
  const test = Boolean(deps?.fetchJson)
  return getLimiter(test ? 'arrayexpress:test' : 'arrayexpress', { minIntervalMs: test ? 0 : 340 })
}

function cap(value, fallback, max) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) bad(`max_records must be an integer from 1 to ${max}`)
  return n
}

function accessionOf(value) {
  const acc = String(value || '').trim()
  if (!ACCESSION.test(acc)) bad('accession must look like E-MTAB-5061')
  return acc
}

function httpsFtp(url) {
  if (typeof url !== 'string' || !url.startsWith('ftp://ftp.ebi.ac.uk/')) return url || null
  return `https://${url.slice('ftp://'.length)}`
}

function stamp(extra) {
  return {
    source: 'arrayexpress',
    record_kind: 'dataset',
    note: NOTE,
    terms: TERMS,
    retrieved: new Date().toISOString().slice(0, 10),
    ...extra,
  }
}

async function getJson(deps, exec, url) {
  const result = await pace(deps).run(() => jsonClient(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  if (!result.ok) remote({ error: `ArrayExpress error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
  return result.data
}

function* sections(node) {
  if (Array.isArray(node)) {
    for (const item of node) yield* sections(item)
    return
  }
  if (!node || typeof node !== 'object') return
  yield node
  for (const sub of node.subsections || []) yield* sections(sub)
}

function attrValues(node, name) {
  return (node?.attributes || []).filter((attr) => attr?.name === name && attr.value != null).map((attr) => attr.value)
}

function attr(node, name) {
  const values = attrValues(node, name)
  return values.length ? values[0] : null
}

function ofType(root, type) {
  return [...sections(root)].filter((section) => section.type === type)
}

function* entries(node, key) {
  for (const section of sections(node)) {
    for (const entry of section[key] || []) {
      const list = Array.isArray(entry) ? entry : [entry]
      for (const item of list) if (item && typeof item === 'object') yield item
    }
  }
}

function asInt(value) {
  const n = Number(value)
  return Number.isInteger(n) ? n : null
}

function fileRecord(file) {
  const attrs = Object.fromEntries((file.attributes || []).filter((attr) => attr?.name).map((item) => [item.name, item.value]))
  return { path: file.path || null, size_bytes: file.size ?? null, type: attrs.Type || null, format: attrs.Format || null, description: attrs.Description || null }
}

function fileAddress(accession, path) {
  if (!path || /[\\#%?;]/.test(path)) return null
  const encoded = path.split('/').map((part) => encodeURIComponent(part)).join('/')
  return `${API}/files/${encodeURIComponent(accession)}/${encoded}`
}

function flattenStudy(study) {
  const top = Object.fromEntries((study.attributes || []).filter((attr) => attr?.name).map((attr) => [attr.name, attr.value]))
  const section = study.section || {}
  let sampleCount = null
  const designs = []
  const factors = []
  for (const samples of ofType(section, 'Samples')) {
    if (sampleCount == null) sampleCount = asInt(attr(samples, 'Sample count'))
    designs.push(...attrValues(samples, 'Experimental Designs'))
    factors.push(...attrValues(samples, 'Experimental Factors'))
  }
  let assayCount = null
  let technology = null
  let assayByMolecule = null
  for (const assays of ofType(section, 'Assays and Data')) {
    if (assayCount == null) assayCount = asInt(attr(assays, 'Assay count'))
    technology = technology || attr(assays, 'Technology')
    assayByMolecule = assayByMolecule || attr(assays, 'Assay by Molecule')
  }
  const orgNames = {}
  for (const org of [...ofType(section, 'Organization'), ...ofType(section, 'Organisation')]) {
    const name = attr(org, 'Name')
    if (name) orgNames[org.accno || ''] = name
  }
  const authors = ofType(section, 'Author').map((author) => ({
    name: attr(author, 'Name'),
    role: attr(author, 'Role'),
    affiliations: attrValues(author, 'affiliation').map((ref) => orgNames[ref] || ref),
  }))
  const publications = ofType(section, 'Publication').map((paper) => ({
    title: attr(paper, 'Title'),
    doi: attr(paper, 'DOI'),
    pubmed_id: paper.accno || null,
  })).sort((a, b) => String(a.doi || a.title).localeCompare(String(b.doi || b.title)))
  const protocols = ofType(section, 'Protocols')
  const filesByType = {}
  let fileCount = 0
  let totalBytes = 0
  for (const file of entries(section, 'files')) {
    fileCount += 1
    const type = attr(file, 'Type') || attr(file, 'Description') || 'unspecified'
    filesByType[type] = (filesByType[type] || 0) + 1
    if (typeof file.size === 'number') totalBytes += file.size
  }
  const links = []
  const seen = new Set()
  for (const link of entries(section, 'links')) {
    const target = link.url || ''
    const type = attr(link, 'Type') || ''
    const key = `${target}|${type}`
    if (!target || seen.has(key)) continue
    seen.add(key)
    links.push({ target, type })
  }
  return {
    accession: study.accno || null,
    title: attr(section, 'Title') || top.Title || null,
    release_date: top.ReleaseDate || null,
    study_type: attr(section, 'Study type'),
    organisms: [...new Set(attrValues(section, 'Organism'))].sort(),
    description: attr(section, 'Description'),
    assay_count: assayCount,
    sample_count: sampleCount,
    technology,
    assay_by_molecule: assayByMolecule,
    experimental_designs: [...new Set(designs)].sort(),
    experimental_factors: [...new Set(factors)].sort(),
    authors,
    publications,
    protocol_count: protocols.length,
    file_count: fileCount,
    files_by_type: filesByType,
    total_file_bytes: totalBytes,
    links,
  }
}

function dedupeHeaders(headers) {
  const seen = {}
  return headers.map((header) => {
    const name = header.trim()
    seen[name] = (seen[name] || 0) + 1
    return seen[name] === 1 ? name : `${name}#${seen[name]}`
  })
}

function parseSdrf(text, maxRows) {
  const lines = String(text || '').split(/\r?\n/).filter((line) => line.split('\t').some((cell) => cell.trim()))
  if (!lines.length) return { headers: [], rows: [], n_samples: null, n_rows: 0, rows_truncated: false }
  const headers = dedupeHeaders(lines[0].split('\t'))
  const records = []
  for (let i = 1; i < lines.length; i += 1) {
    const cells = lines[i].split('\t')
    if (cells.length > headers.length) bad(`SDRF line ${i + 1} has ${cells.length} fields but the header has ${headers.length}`)
    const row = {}
    headers.forEach((header, index) => { row[header] = cells[index] ?? '' })
    records.push(row)
  }
  const source = headers.find((header) => header.replace(/\s+/g, '').toLowerCase() === 'sourcename')
  const names = new Set(records.map((row) => (source ? row[source].trim() : '')).filter(Boolean))
  const shown = records.slice(0, maxRows)
  return {
    headers,
    rows: shown,
    n_samples: names.size || null,
    n_rows: records.length,
    n_rows_returned: shown.length,
    rows_truncated: records.length > shown.length,
  }
}

function searchParams(args) {
  const clauses = []
  const query = String(args.query || '').trim()
  if (query) clauses.push(query)
  const after = String(args.released_after || '').trim()
  const before = String(args.released_before || '').trim()
  if (after || before) {
    if ((after && !/^\d{4}-\d{2}-\d{2}$/.test(after)) || (before && !/^\d{4}-\d{2}-\d{2}$/.test(before))) bad('released_after and released_before must be YYYY-MM-DD')
    clauses.push(`release_date:[${after || '*'} TO ${before || '*'}]`)
  }
  const params = new URLSearchParams()
  if (clauses.length) params.set('query', clauses.map((clause) => (/\bAND\b|\bOR\b/.test(clause) ? `(${clause})` : clause)).join(' AND '))
  for (const [key, facet] of [['organism', 'facet.organism'], ['study_type', 'facet.study_type'], ['technology', 'facet.technology']]) {
    const value = String(args[key] || '').trim()
    if (value) params.set(facet, value.toLowerCase())
  }
  params.set('sortBy', 'release_date')
  params.set('sortOrder', 'descending')
  return params
}

export async function runArrayexpress(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'search') {
      const params = searchParams(args)
      if (![...params.keys()].some((key) => key !== 'sortBy' && key !== 'sortOrder')) bad('query, organism, study_type, technology, or a release date is required')
      const maxRecords = cap(args.max_records, 10, 25)
      params.set('pageSize', String(maxRecords))
      params.set('page', '1')
      const data = await getJson(deps, exec, `${API}/api/v1/arrayexpress/search?${params}`) || {}
      const total = Number(data.totalHits) || 0
      const records = (data.hits || []).slice(0, maxRecords).map((hit) => ({
        accession: hit.accession || null,
        title: hit.title || null,
        release_date: hit.release_date || null,
        is_public: hit.isPublic ?? null,
      }))
      return stamp({
        action,
        total_hits: total,
        is_total_exact: Boolean(data.isTotalHitsExact),
        truncated: total > records.length,
        records,
      })
    }
    const accession = accessionOf(args.accession)
    const study = await getJson(deps, exec, `${API}/api/v1/studies/${encodeURIComponent(accession)}`)
    if (!study || typeof study !== 'object') remote({ error: `ArrayExpress returned no experiment for ${accession}` })
    if (action === 'experiment') return stamp({ action, record: flattenStudy(study) })
    if (action === 'files') {
      const info = await getJson(deps, exec, `${API}/api/v1/studies/${encodeURIComponent(accession)}/info`) || {}
      const files = [...entries(study.section || {}, 'files')].map(fileRecord).sort((a, b) => String(a.path).localeCompare(String(b.path)))
      for (const file of files) file.download_url = fileAddress(accession, file.path)
      return stamp({
        action,
        accession: study.accno || accession,
        n_files: files.length,
        files: files.slice(0, 40),
        files_truncated: files.length > 40,
        http_link: info.httpLink || null,
        ftp_link: httpsFtp(info.ftpLink),
      })
    }
    const sdrfs = [...entries(study.section || {}, 'files')].map(fileRecord).filter((file) => file.type === 'SDRF File')
    if (!sdrfs.length) {
      return stamp({ action, accession: study.accno || accession, error: 'no_sdrf', n_samples: null, n_rows: 0, samples: [] })
    }
    const maxRows = cap(args.max_records, 40, 80)
    const sdrf = [...sdrfs].sort((a, b) => String(a.path).localeCompare(String(b.path)))[0]
    if (typeof sdrf.size_bytes === 'number' && sdrf.size_bytes > SDRF_CAP) {
      return stamp({ action, accession, error: 'sdrf_too_large', sdrf_file: sdrf.path, sdrf_size_bytes: sdrf.size_bytes, sample_count: flattenStudy(study).sample_count })
    }
    const url = fileAddress(accession, sdrf.path)
    if (!url) return stamp({ action, accession, error: 'sdrf_path_not_addressable', sdrf_file: sdrf.path })
    const text = await pace(deps).run(() => textClient(deps)(url, {
      signal: exec?.signal,
      timeoutMs: 60000,
      maxBytes: SDRF_CAP,
      headers: { Accept: 'text/plain', 'User-Agent': searchUserAgent() },
    }))
    if (!text.ok) remote({ error: `ArrayExpress sample sheet for ${accession} could not be read`, status: text.status, detail: text.detail ?? text.error })
    const parsed = parseSdrf(text.data, maxRows)
    return stamp({ action, accession: study.accno || accession, sdrf_file: sdrf.path, sdrf_size_bytes: sdrf.size_bytes, ...parsed, samples: parsed.rows })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error && !value.accession) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'experiment') return [{ type: 'text', text: `${value.record?.accession}: ${value.record?.title || 'ArrayExpress experiment'}. Dataset record, not a paper.` }]
  if (value.action === 'samples') return [{ type: 'text', text: value.error === 'no_sdrf' ? `${value.accession}: no sample sheet` : `${value.accession}: ${value.n_samples ?? 0} sources, ${value.n_rows ?? 0} rows` }]
  if (value.action === 'files') return [{ type: 'text', text: `${value.accession}: ${value.n_files} files linked, none downloaded` }]
  return [{ type: 'text', text: `ArrayExpress: ${value.records?.length ?? 0} of ${value.total_hits}. Dataset records, not papers.` }]
}

export const name = 'academic-harness-arrayexpress'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'arrayexpress',
    description: [
      'Look up ArrayExpress experiments in BioStudies. action=search filters by query, organism, study_type, technology, or release dates and returns at most 25 accessions. Facet values must match ArrayExpress\'s own wording. action=experiment reads one E-MTAB-style accession. action=files lists file links. action=samples reads a sample sheet under 1 MB, capped at 80 rows.',
      'A hit is a deposited dataset, not a paper. A sample-sheet row is a file or a channel, not a donor. Matrices and reads are not downloaded.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default), experiment, files, or samples.' },
      query: { type: 'string', description: 'search: free text.' },
      organism: { type: 'string', description: 'search: an ArrayExpress organism facet, such as Homo sapiens.' },
      study_type: { type: 'string', description: 'search: an ArrayExpress study-type facet.' },
      technology: { type: 'string', description: 'search: sequencing assay or array assay.' },
      released_after: { type: 'string', description: 'search: inclusive YYYY-MM-DD.' },
      released_before: { type: 'string', description: 'search: inclusive YYYY-MM-DD.' },
      accession: { type: 'string', description: 'experiment, files, or samples: an accession such as E-MTAB-5061.' },
      max_records: { type: 'number', description: 'search: at most 25. samples: at most 80 rows.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runArrayexpress(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `ArrayExpress ${args.action || 'search'}: ${args.accession || args.query || args.organism || ''}`.trim(), kind: 'search' }
    },
  }))
}
