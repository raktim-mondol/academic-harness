/**
 * Complex Portal macromolecular complexes.
 *
 * A complex record includes stoichiometry and whether the complex is predicted.
 * Search by participant returns one page.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://www.ebi.ac.uk/intact/complex-ws'
const ACTIONS = ['search', 'complex']
const CPX = /^CPX-\d+$/i
const NOTE = 'A Complex Portal record is a macromolecular complex, not an IntAct binary interaction. predicted_complex true is not a curated complex. Stoichiometry is the text Complex Portal stores. This search is one page.'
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
  return getLimiter(deps?.fetchJson ? 'complexportal:test' : 'complexportal', { minIntervalMs: deps?.fetchJson ? 0 : 340 })
}

function cap(value) {
  const n = value == null || value === '' ? 15 : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > 25) bad('max_records must be an integer from 1 to 25')
  return n
}

function safeId(value, label) {
  const text = String(value || '').trim()
  if (!text) bad(`${label} is required`)
  if (/[\\/%?#;]/.test(text)) bad(`${label} cannot contain a slash or a reserved character`)
  return text
}

function splitSpecies(raw) {
  if (!raw) return { species_name: null, taxid: null }
  if (!String(raw).includes(';')) return { species_name: String(raw).trim(), taxid: null }
  const [name, tax] = String(raw).split(';').map((part) => part.trim())
  const taxid = Number(tax)
  return { species_name: name, taxid: Number.isInteger(taxid) ? taxid : null }
}

function stoichiometry(raw) {
  const match = String(raw || '').match(/minValue:\s*(\d+)\s*,\s*maxValue:\s*(\d+)/)
  return match ? { stoichiometry_min: Number(match[1]), stoichiometry_max: Number(match[2]) } : { stoichiometry_min: null, stoichiometry_max: null }
}

function complexRecord(raw) {
  const species = splitSpecies(raw.species)
  const participants = (raw.participants || []).map((item) => ({
    identifier: item.identifier || null,
    name: item.name || null,
    interactor_type: item.interactorType || null,
    biological_role: item.bioRole || null,
    ...stoichiometry(item.stochiometry),
    stoichiometry_raw: item.stochiometry || null,
  })).sort((a, b) => String(a.interactor_type).localeCompare(String(b.interactor_type)) || String(a.identifier).localeCompare(String(b.identifier)))
  const evidence = raw.evidenceType || {}
  return {
    complex_ac: raw.complexAc || null,
    intact_ac: raw.ac || null,
    name: raw.name || null,
    species_name: species.species_name,
    taxid: species.taxid,
    predicted_complex: raw.predictedComplex ?? null,
    evidence: { eco_code: evidence.identifier || null, description: evidence.description || null },
    participants,
  }
}

function searchElement(raw) {
  const species = splitSpecies(raw.organismName)
  return {
    complex_ac: raw.complexAC || null,
    name: raw.complexName || null,
    species_name: species.species_name,
    taxid: species.taxid,
    predicted_complex: raw.predictedComplex ?? null,
    interactors: (raw.interactors || []).map((item) => ({
      identifier: item.identifier || null,
      name: item.name || null,
      interactor_type: item.interactorType || null,
      stoichiometry_raw: item.stochiometry || null,
    })),
  }
}

function stamp(extra) {
  return { source: 'complexportal', note: NOTE, terms: TERMS, retrieved: new Date().toISOString().slice(0, 10), ...extra }
}

async function send(deps, exec, url) {
  const result = await pace(deps).run(() => client(deps)(url, {
    signal: exec?.signal,
    timeoutMs: 60000,
    headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
  }))
  return result
}

export async function runComplexportal(args, exec, deps = {}) {
  try {
    const action = String(args.action || 'search').toLowerCase()
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(', ')}`)
    if (action === 'complex') {
      const list = Array.isArray(args.accession) ? args.accession : String(args.accession || args.complex_ac || '').split(/[,\s]+/)
      const accessions = [...new Set(list.map((item) => String(item).trim().toUpperCase()).filter(Boolean))]
      if (!accessions.length) bad('accession is required, such as CPX-2158')
      if (accessions.length > 3) bad('at most 3 CPX accessions')
      for (const acc of accessions) if (!CPX.test(acc)) bad(`not a CPX accession: ${acc}`)
      const records = []
      const notFound = []
      for (const acc of accessions) {
        const result = await send(deps, exec, `${API}/complex/${encodeURIComponent(acc)}`)
        if (result.status === 404 || (result.ok && !result.data)) {
          notFound.push(acc)
          continue
        }
        if (!result.ok) remote({ error: `Complex Portal error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
        records.push(complexRecord(result.data))
      }
      return stamp({ action, n_requested: accessions.length, records, not_found: notFound })
    }
    const accession = safeId(args.accession || args.query, 'accession')
    const participantsOnly = args.participants_only !== false && args.participants_only !== 'false'
    const query = participantsOnly ? `pxref:"${accession}"` : accession
    const maxRecords = cap(args.max_records)
    const url = `${API}/search/${encodeURIComponent(query)}?${new URLSearchParams({ format: 'json', first: '0', number: String(maxRecords) })}`
    const result = await send(deps, exec, url)
    if (!result.ok) remote({ error: `Complex Portal error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
    const total = Number(result.data?.totalNumberOfResults)
    const complexes = (result.data?.elements || []).map(searchElement)
    return stamp({
      action,
      query_accession: accession,
      participants_only: participantsOnly,
      total_reported: Number.isInteger(total) ? total : null,
      complexes,
      truncated: Number.isInteger(total) ? total > complexes.length : complexes.length >= maxRecords,
    })
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (value.action === 'complex') {
    const row = value.records?.[0]
    return [{ type: 'text', text: row ? `${row.complex_ac}: ${row.name}. Predicted ${row.predicted_complex}.` : 'Complex Portal complex not found' }]
  }
  return [{ type: 'text', text: `Complex Portal ${value.query_accession}: ${value.complexes?.length ?? 0} of ${value.total_reported ?? '?'}.` }]
}

export const name = 'academic-harness-complexportal'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'complexportal',
    description: [
      'Look up Complex Portal macromolecular complexes. action=search lists complexes for one UniProt, ChEBI, or RNAcentral accession and returns at most 25. participants_only defaults to true, which matches participant cross-references rather than free text. action=complex reads up to three CPX accessions, including stoichiometry and predicted_complex.',
      'A complex is not an IntAct binary interaction. A predicted complex is not a curated one. The search is one page.',
    ].join(' '),
    parameters: {
      action: { type: 'string', enum: ACTIONS, description: 'search (default) or complex.' },
      accession: { type: 'string', description: 'search: a participant accession such as P24941. complex: a CPX accession such as CPX-2158.' },
      query: { type: 'string', description: 'search: alias of accession.' },
      complex_ac: { type: 'string', description: 'complex: alias of accession.' },
      participants_only: { type: 'boolean', description: 'search: match participant cross-references only. Default true.' },
      max_records: { type: 'number', description: 'search: how many complexes to return, at most 25.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runComplexportal(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `Complex Portal ${args.action || 'search'}: ${args.accession || args.query || args.complex_ac || ''}`.trim(), kind: 'search' }
    },
  }))
}
