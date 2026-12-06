/**
 * Rfam: one non-coding RNA family by accession or name.
 *
 * Keyless JSON at rfam.org. The family record is the description, not the
 * seed alignment or the covariance model. Those files are large and are not
 * downloaded. Data are CC0.
 */
import { defineTool } from 'ah-dsh-tools'
import { fetchJson, getLimiter, searchUserAgent } from './search-http.js'

const API = 'https://rfam.org/family'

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
  return getLimiter(test ? 'rfam:test' : 'rfam', { minIntervalMs: test ? 0 : 300 })
}

function clip(text, max = 400) {
  if (text == null) return null
  const value = String(text).replace(/\s+/g, ' ').trim()
  if (!value) return null
  return value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value
}

export async function runRfam(args, exec, deps = {}) {
  try {
    const family = String(args.family || '').trim()
    if (!family) bad('family is required, such as RF00001 or 5S_rRNA')
    if (!/^[A-Za-z0-9_.-]{2,40}$/.test(family)) bad('family must be an Rfam accession or family id')
    const http = client(deps)
    const url = `${API}/${encodeURIComponent(family)}`
    const result = await pace(deps).run(() => http(url, {
      signal: exec?.signal,
      headers: { Accept: 'application/json', 'User-Agent': searchUserAgent() },
    }))
    if (!result.ok) {
      if (result.error === 'aborted') remote({ error: 'request cancelled' })
      if (result.status === 404) {
        return {
          source: 'rfam', license: 'CC0', retrieved: new Date().toISOString().slice(0, 10),
          family, found: false, record: null, source_url: url,
        }
      }
      remote({ error: `Rfam API error ${result.status || ''}`.trim(), status: result.status, detail: result.detail ?? result.error })
    }
    const row = result.data?.rfam
    if (!row) remote({ error: 'Rfam did not return a family record' })
    const clan = typeof row.clan === 'string' ? row.clan : row.clan?.id || row.clan?.clan_acc || null
    return {
      source: 'rfam',
      license: 'CC0',
      retrieved: new Date().toISOString().slice(0, 10),
      family,
      found: true,
      record: {
        accession: row.acc || null,
        id: row.id || null,
        description: clip(row.description, 200),
        comment: clip(row.comment),
        clan,
        release: row.release || null,
      },
      note: 'The seed alignment and covariance model are not downloaded. This is the family record only.',
      source_url: url,
    }
  } catch (error) {
    if (error?.code === 'validation') return { error: error.message }
    if (error?.code === 'remote') return error.payload
    throw error
  }
}

function render(value) {
  if (value.error) return [{ type: 'text', text: `Error: ${value.error}` }]
  if (!value.found) return [{ type: 'text', text: `${value.family}: not in Rfam` }]
  return [{ type: 'text', text: `${value.record.accession} ${value.record.id}: ${value.record.description || ''}` }]
}

export const name = 'academic-harness-rfam'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'rfam',
    description: [
      'Look up one Rfam non-coding RNA family by accession or name, such as RF00001 or 5S_rRNA.',
      'Returns the accession, id, description, clan, and release. The seed alignment and covariance model are not downloaded.',
      'Cite Rfam. Data are CC0.',
    ].join(' '),
    parameters: {
      family: { type: 'string', required: true, description: 'Rfam accession or family id, such as RF00001 or 5S_rRNA.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => render(value) },
    async execute(args, exec) {
      return runRfam(args, exec)
    },
    presentCall(args) {
      return { card: 'generic', title: `Rfam: ${args.family || ''}`.trim(), kind: 'search' }
    },
  }))
}
