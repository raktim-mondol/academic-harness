/**
 * formal_papers: read-only lookup of a machine-checked Lean 4 development in
 * google-deepmind/formal-papers.
 *
 * PaperLib (the formal-papers repository itself) is a shared library of tens of
 * thousands of Lean modules. Formalized works live one per directory in the
 * period repositories formal-papers-<year> and formal-papers-<decade>. This
 * tool reads a work's formalization.yaml, and the Formalization Notes section
 * of its README, from the default branch. It does not clone PaperLib, build
 * Lean, or search Mathlib. A formalized record is cached under
 * $DSH_HOME/formal-papers (FORMAL_PAPERS_CACHE overrides that directory).
 * The cache holds the pattern — identifiers, axioms, sorry counts, notes —
 * and never the Lean sources. It is not inside this plugin, and it is not
 * on the temporary filesystem.
 *
 * A kernel-checked development is not evidence that the formal statement
 * matches the paper. Megatheorems are unproved axioms. A missing path is not
 * a search of every proof library, and a failed request is never reported as
 * absence.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import YAML from 'yaml'
import { defineTool } from 'ah-dsh-tools'
import { resolveEnv } from './credential-env.js'
import { fetchJson, fetchText, searchUserAgent } from './search-http.js'
import { canonicalDoi } from './search-normalize.js'

const ORG = 'google-deepmind'
const RAW = `https://raw.githubusercontent.com/${ORG}`
const STANDARD_AXIOMS = ['propext', 'Classical.choice', 'Quot.sound']
const STANDARD = new Set(STANDARD_AXIOMS)
const NOTES_CAP = 2500
const YAML_MAX_BYTES = 256 * 1024
const README_MAX_BYTES = 200 * 1024
export const FORMAL_PAPERS_MAX_AGE_DAYS = 30
const DAY_MS = 86_400_000

export const CAVEAT = 'This is a machine-checked Lean 4 development from google-deepmind/formal-papers. The kernel checks the proofs it was given. It does not check that definitions and theorem statements match the paper. A megatheorem is an unproved axiom. The project describes these formalizations as AI-generated and expects mistakes. formalized is not evidence that the paper is correct, and it is not claim support.'

export const ABSENCE_CAVEAT = 'No formalization.yaml was found at the DeepMind formal-papers path for this arXiv id. Journal, book, and other works use a slug directory this lookup does not guess. This is not a search of Mathlib, the Archive of Formal Proofs, or PaperLib declarations. Absence here is not evidence the result is unformalized.'

const LIBRARY_CAVEAT = 'That URL is PaperLib, the shared Lean library in google-deepmind/formal-papers, not a formalized paper. Papers live in the period repositories (formal-papers-<year> and formal-papers-<decade>). Pass an arXiv id, a DOI, or a work directory URL. This tool does not clone or search PaperLib.'

function numberOrNull(value) {
  return Number.isInteger(value) ? value : null
}

function clean(value, max) {
  if (value == null) return null
  const text = String(value).replace(/\s+/g, ' ').trim()
  if (!text) return null
  return text.length > max ? text.slice(0, max) : text
}

/** arXiv id without a version, plus the version token and the publication year. */
export function parseArxivRef(value) {
  if (value == null) return null
  let text = String(value).trim()
  if (!text) return null
  text = text.replace(/^arxiv:\s*/i, '')
  text = text.replace(/^https?:\/\/(?:ar5iv\.labs\.)?arxiv\.org\/(?:abs|pdf|html)\//i, '')
  text = text.replace(/\.pdf$/i, '').split(/[?#]/)[0].replace(/\/$/, '')
  const legacy = text.match(/^([a-z-]+(?:\.[a-z-]+)?)\/(\d{7})(v\d+)?$/i)
  if (legacy) {
    const id = `${legacy[1].toLowerCase()}/${legacy[2]}`
    const year = yearOf(id)
    return year ? { id, version: legacy[3] ? legacy[3].toLowerCase() : null, year } : null
  }
  const modern = text.match(/^(\d{4}\.\d{4,5})(v\d+)?$/i)
  if (!modern) return null
  const id = modern[1]
  const year = yearOf(id)
  return year ? { id, version: modern[2] ? modern[2].toLowerCase() : null, year } : null
}

function yearOf(id) {
  const modern = id.match(/^(\d{2})(\d{2})\.\d{4,5}$/)
  if (modern) {
    const month = Number(modern[2])
    if (month < 1 || month > 12) return null
    return 2000 + Number(modern[1])
  }
  const legacy = id.match(/^[a-z-]+(?:\.[a-z-]+)?\/(\d{2})(\d{2})\d{3}$/i)
  if (!legacy) return null
  const month = Number(legacy[2])
  if (month < 1 || month > 12) return null
  const yy = Number(legacy[1])
  return yy >= 91 ? 1900 + yy : 2000 + yy
}

/** Period repository and, before 2000, the year directory. arXiv starts in 1991. */
export function periodForYear(year) {
  if (!Number.isInteger(year) || year < 1991 || year > 2099) return null
  if (year >= 2000) return { repo: `formal-papers-${year}`, yearDir: '' }
  return { repo: 'formal-papers-1990s', yearDir: String(year) }
}

/** Work directories to try, subject path first for an old arXiv id. */
export function candidateWorks(ref) {
  const period = periodForYear(ref?.year)
  if (!period || !ref?.id) return []
  const prefix = period.yearDir ? `${period.yearDir}/` : ''
  const dirs = ref.id.includes('/')
    ? [`${prefix}arxiv/${ref.id}`, `${prefix}arxiv/${ref.id.split('/').pop()}`]
    : [`${prefix}arxiv/${ref.id}`]
  return dirs.map((dir) => ({ repo: period.repo, dir }))
}

export function parseGithubFormalPapersUrl(value) {
  let url
  try {
    url = new URL(String(value || '').trim())
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0]?.toLowerCase() !== ORG) return null
  const repo = parts[1]
  if (!repo || !/^formal-papers(?:-[a-z0-9]+)?$/i.test(repo)) return null
  let rest
  if (host === 'github.com') {
    if (parts.length <= 2) rest = []
    else if ((parts[2] === 'tree' || parts[2] === 'blob') && parts.length >= 4) rest = parts.slice(4)
    else return { error: 'pass a tree or blob URL, an arXiv id, or a DOI' }
  } else if (host === 'raw.githubusercontent.com') {
    if (parts.length < 4) return { error: 'pass a tree or blob URL, an arXiv id, or a DOI' }
    rest = parts.slice(3)
  } else {
    return null
  }
  if (rest.some((part) => part === '..' || part === '.')) return { error: 'that URL leaves the repository path' }
  const path = rest.join('/')
  if (repo.toLowerCase() === 'formal-papers') return { kind: 'library', repo, path }
  if (!path) return { error: `${repo} is a period repository. Pass an arXiv id or a work directory, not the repository root.` }
  return { kind: 'work', repo, path }
}

/** Directory that contains formalization.yaml, from a file or a nested Lean path. */
export function workDirFromRepoPath(path) {
  const parts = String(path || '').split('/').filter(Boolean)
  if (parts.at(-1) === 'formalization.yaml' || /^readme\.md$/i.test(parts.at(-1) || '')) parts.pop()
  const kinds = new Set(['arxiv', 'journals', 'books', 'other'])
  const kindAt = parts.findIndex((part) => kinds.has(part))
  if (kindAt < 0 || kindAt + 1 >= parts.length) return null
  let end = kindAt + 2
  const head = parts[kindAt + 1]
  const tail = parts[kindAt + 2]
  if (tail && /^[a-z-]+(?:\.[a-z-]+)?$/i.test(head) && /^\d{7}$/.test(tail)) end = kindAt + 3
  return parts.slice(0, end).join('/')
}

export function classifyAxioms(axioms) {
  if (!Array.isArray(axioms)) {
    return { axioms_recorded: false, standard_axioms_only: false, extra_axioms: [], depends_on_megatheorem: false }
  }
  const extra = axioms.filter((axiom) => !STANDARD.has(axiom))
  return {
    axioms_recorded: true,
    standard_axioms_only: extra.length === 0 && STANDARD_AXIOMS.every((axiom) => axioms.includes(axiom)),
    extra_axioms: extra,
    depends_on_megatheorem: extra.some((axiom) => /megatheorem/i.test(axiom)),
  }
}

export function extractFormalizationNotes(markdown) {
  if (!markdown) return { notes: null, truncated: false }
  const match = String(markdown).match(/^##[^\S\n]+Formalization Notes[^\S\n]*$/im)
  if (!match) return { notes: null, truncated: false }
  const rest = String(markdown).slice(match.index + match[0].length)
  const next = rest.search(/^##[^\S\n]+\S/m)
  const body = (next === -1 ? rest : rest.slice(0, next)).trim()
  if (!body) return { notes: null, truncated: false }
  if (body.length <= NOTES_CAP) return { notes: body, truncated: false }
  return { notes: `${body.slice(0, NOTES_CAP)}\n…`, truncated: true }
}

function axiomList(value) {
  if (!Array.isArray(value)) return null
  return value.map((axiom) => String(axiom).trim().replace(/^`+|`+$/g, '')).filter(Boolean)
}

/** Fields a caller can repeat without treating the file as a proof. */
export function readFormalization(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { error: 'formalization.yaml is not a mapping' }
  const sources = Array.isArray(doc.sources) ? doc.sources : (doc.sources ? [doc.sources] : [])
  const source = sources.find((entry) => entry && entry.relationship === 'formalizes') || sources[0] || null
  const axioms = axiomList(doc.status?.axioms)
  const methods = Array.isArray(doc.automation?.methods)
    ? doc.automation.methods.slice(0, 6).map((method) => ({
      method: method?.method == null ? null : String(method.method).slice(0, 40),
      models: Array.isArray(method?.models) ? method.models.map((model) => String(model).slice(0, 80)).slice(0, 8) : [],
    }))
    : []
  const results = Array.isArray(doc.status?.main_results)
    ? doc.status.main_results.slice(0, 12).map((result) => ({
      declaration: clean(result?.declaration, 200),
      file: clean(result?.file, 200),
      sorry_count: numberOrNull(result?.sorry_count),
      axioms: axiomList(result?.axioms)?.slice(0, 12) ?? [],
    }))
    : []
  return {
    schema_version: doc.version == null ? null : String(doc.version).slice(0, 20),
    project: {
      name: clean(doc.project?.name, 200),
      description: clean(doc.project?.description, 500),
      license: clean(doc.project?.license, 40),
    },
    source: source ? {
      title: clean(source.title, 300),
      authors: Array.isArray(source.authors) ? source.authors.map((author) => String(author).slice(0, 120)).slice(0, 12) : [],
      year: numberOrNull(source.year) ?? (source.year == null ? null : String(source.year).slice(0, 20)),
      arxiv: source.arxiv == null ? null : String(source.arxiv).slice(0, 40),
      doi: source.doi == null ? null : (canonicalDoi(source.doi) || String(source.doi).slice(0, 80)),
      url: clean(source.url, 300),
      license: clean(source.license, 40),
      relationship: clean(source.relationship, 40),
    } : null,
    axioms,
    ...classifyAxioms(axioms),
    sorry_count: numberOrNull(doc.status?.sorry_count),
    sorry_in_definitions: numberOrNull(doc.status?.sorry_in_definitions),
    scope: clean(doc.status?.scope, 500),
    main_results: results,
    fidelity: clean(doc.fidelity?.divergences, 500),
    review_status: clean(doc.review?.status, 80),
    automation: methods,
  }
}

function rememberArxiv(ids, value) {
  const parsed = parseArxivRef(value)
  if (!parsed) return
  const raw = String(value).trim()
  const isUrl = /arxiv\.org\/(?:abs|pdf|html)\//i.test(raw)
  const bare = raw.replace(/^arxiv:\s*/i, '').toLowerCase()
  if (isUrl || bare === parsed.id || bare === `${parsed.id}${parsed.version || ''}`) ids.add(parsed.id)
}

/** arXiv ids Crossref links to the work. An id that only appears in the abstract or a reference is ignored. */
export function arxivIdsFromCrossref(data) {
  const message = data?.message && typeof data.message === 'object' ? data.message : data
  if (!message || typeof message !== 'object') return []
  const ids = new Set()
  const urls = []
  if (message.resource?.primary?.URL) urls.push(message.resource.primary.URL)
  for (const link of message.link || []) {
    if (typeof link === 'string') urls.push(link)
    else if (link?.URL) urls.push(link.URL)
  }
  for (const entries of Object.values(message.relation || {})) {
    for (const entry of Array.isArray(entries) ? entries : [entries]) {
      if (typeof entry === 'string') urls.push(entry)
      else if (entry?.id) urls.push(entry.id)
      else if (entry?.URL) urls.push(entry.URL)
    }
  }
  for (const url of urls) rememberArxiv(ids, url)
  for (const alt of message['alternative-id'] || []) rememberArxiv(ids, alt)
  return [...ids]
}

function yamlUrl(repo, dir) {
  return `${RAW}/${repo}/main/${dir}/formalization.yaml`
}

function readmeUrl(repo, dir) {
  return `${RAW}/${repo}/main/${dir}/README.md`
}

function treeUrl(repo, dir) {
  return `https://github.com/${ORG}/${repo}/tree/main/${dir}`
}

function baseResult(extra) {
  return {
    collection: `${ORG}/formal-papers`,
    paperlib_url: `https://github.com/${ORG}/formal-papers`,
    ref: 'main',
    pinned: false,
    checked_at: new Date().toISOString(),
    ...extra,
  }
}

async function fetchDocument(url, { fetchImpl, signal, maxBytes }) {
  return fetchImpl(url, {
    signal,
    maxBytes,
    timeoutMs: 20_000,
    retries: 1,
    headers: { 'User-Agent': searchUserAgent(), Accept: 'text/plain, application/yaml, text/markdown;q=0.9' },
  })
}

function unavailable(reason, extra = {}) {
  return baseResult({
    status: 'unavailable',
    caveat: 'The formal-papers lookup did not finish. unavailable is not not_formalized.',
    reason,
    ...extra,
  })
}

async function readWork(repo, dir, http) {
  const yaml = await fetchDocument(yamlUrl(repo, dir), { fetchImpl: http.fetchText, signal: http.signal, maxBytes: YAML_MAX_BYTES })
  if (!yaml.ok) {
    if (yaml.status === 404) return { miss: true, url: yamlUrl(repo, dir) }
    return { failure: unavailable(yaml.error || `HTTP ${yaml.status}`, { yaml_url: yamlUrl(repo, dir), repo, path: dir }) }
  }
  let doc
  try {
    doc = YAML.parse(String(yaml.data ?? ''), { maxAliasCount: 50 })
  } catch (error) {
    return {
      failure: baseResult({
        status: 'unreadable',
        caveat: 'A formalization.yaml was found and could not be parsed. Unreadable is not not_formalized, and it is not a kernel check.',
        reason: error instanceof Error ? error.message.split('\n')[0].slice(0, 300) : 'YAML parse failed',
        url: treeUrl(repo, dir),
        yaml_url: yamlUrl(repo, dir),
        repo,
        path: dir,
      }),
    }
  }
  const record = readFormalization(doc)
  if (record.error) {
    return {
      failure: baseResult({
        status: 'unreadable',
        caveat: 'A formalization.yaml was found and is not a mapping. Unreadable is not not_formalized.',
        reason: record.error,
        url: treeUrl(repo, dir),
        yaml_url: yamlUrl(repo, dir),
        repo,
        path: dir,
      }),
    }
  }
  const readme = await fetchDocument(readmeUrl(repo, dir), { fetchImpl: http.fetchText, signal: http.signal, maxBytes: README_MAX_BYTES })
  let notes = { notes: null, truncated: false }
  let notesUnavailable = null
  if (readme.ok) notes = extractFormalizationNotes(readme.data)
  else if (readme.status !== 404) notesUnavailable = readme.error || `HTTP ${readme.status}`
  return {
    hit: baseResult({
      status: 'formalized',
      caveat: CAVEAT,
      repo: `${ORG}/${repo}`,
      path: dir,
      url: treeUrl(repo, dir),
      yaml_url: yamlUrl(repo, dir),
      readme_url: readmeUrl(repo, dir),
      ...record,
      formalization_notes: notes.notes,
      notes_truncated: notes.truncated,
      ...(notesUnavailable ? { notes_unavailable: notesUnavailable } : {}),
    }),
  }
}

async function lookupArxiv(ref, http) {
  const works = candidateWorks(ref)
  if (!works.length) {
    return baseResult({
      status: 'not_checked',
      caveat: 'That arXiv id does not fall in a formal-papers period this lookup knows (1991–2099).',
      arxiv: ref.id,
    })
  }
  const checked = []
  for (const work of works) {
    const outcome = await readWork(work.repo, work.dir, http)
    if (outcome.failure) return { ...outcome.failure, arxiv: ref.id, version: ref.version, checked_paths: checked }
    if (outcome.hit) {
      const recorded = outcome.hit.source?.arxiv ? parseArxivRef(outcome.hit.source.arxiv) : null
      return {
        ...outcome.hit,
        arxiv: ref.id,
        version: ref.version,
        ...(recorded && recorded.id !== ref.id ? { id_mismatch: { requested: ref.id, recorded: recorded.id } } : {}),
      }
    }
    checked.push(outcome.url)
  }
  return baseResult({
    status: 'not_formalized',
    caveat: ABSENCE_CAVEAT,
    arxiv: ref.id,
    version: ref.version,
    checked_paths: checked,
  })
}

const DOI_UNLINKED = 'Crossref does not link this DOI to an arXiv id. An arXiv id that appears only in the abstract or a reference is not used. Pass the arXiv id or the formal-papers work URL. With GITHUB_TOKEN or GH_TOKEN set, GitHub code search can match the DOI inside a formalization.yaml; a miss there is still not_checked, because the index can lag. not_checked is not not_formalized.'

async function searchFormalizationByDoi(doi, http, token) {
  const q = `${doi} filename:formalization.yaml org:${ORG}`
  const result = await http.fetchJson(`https://api.github.com/search/code?q=${encodeURIComponent(q)}&per_page=10`, {
    signal: http.signal,
    timeoutMs: 20_000,
    retries: 0,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': searchUserAgent(),
    },
  })
  if (!result.ok) {
    return { failure: result.status === 401 || result.status === 403 ? 'unauthorized' : (result.error || `HTTP ${result.status}`) }
  }
  const works = []
  const seen = new Set()
  for (const item of result.data?.items || []) {
    const repo = item?.repository?.name || ''
    const full = item?.repository?.full_name || ''
    const path = String(item?.path || '')
    if (!full.startsWith(`${ORG}/`)) continue
    if (!/^formal-papers-[a-z0-9]+$/i.test(repo)) continue
    if (!path.endsWith('/formalization.yaml') || path.includes('..')) continue
    const dir = path.slice(0, -'/formalization.yaml'.length)
    const key = `${repo}/${dir}`
    if (!dir || seen.has(key)) continue
    seen.add(key)
    works.push({ repo, dir })
  }
  return { works }
}

async function lookupDoi(doi, http, resolve) {
  const mailto = await resolve('CROSSREF_MAILTO') || await resolve('UNPAYWALL_EMAIL')
  const token = await resolve('GITHUB_TOKEN') || await resolve('GH_TOKEN')
  const params = new URLSearchParams()
  if (mailto) params.set('mailto', mailto)
  const query = params.size ? `?${params}` : ''
  const result = await http.fetchJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}${query}`, {
    signal: http.signal,
    timeoutMs: 20_000,
    retries: 1,
    headers: { 'User-Agent': searchUserAgent(mailto) },
  })
  if (!result.ok) {
    if (result.status === 404) {
      return baseResult({
        status: 'not_checked',
        caveat: 'Crossref has no work for that DOI, so no formal-papers path was queried. not_checked is not not_formalized.',
        doi,
        reason: 'Crossref has no work for that DOI',
      })
    }
    return unavailable(result.error || `Crossref HTTP ${result.status}`, { doi })
  }
  const ids = arxivIdsFromCrossref(result.data)
  if (ids.length > 1) {
    return baseResult({
      status: 'ambiguous',
      caveat: 'Crossref links more than one arXiv id. Pass the id you mean. Nothing was selected.',
      doi,
      candidates: ids,
    })
  }
  let crossrefMiss = null
  if (ids.length === 1) {
    const found = await lookupArxiv(parseArxivRef(ids[0]), http)
    if (found.status !== 'not_formalized') return { ...found, doi, resolved_from: 'crossref' }
    crossrefMiss = { ...found, doi, resolved_from: 'crossref' }
    if (!token) return crossrefMiss
  }
  if (!token) {
    return baseResult({ status: 'not_checked', caveat: DOI_UNLINKED, doi })
  }
  const search = await searchFormalizationByDoi(doi, http, token)
  if (search.failure) {
    if (crossrefMiss) return { ...crossrefMiss, code_search: search.failure }
    if (search.failure === 'unauthorized') {
      return baseResult({
        status: 'not_checked',
        caveat: 'GITHUB_TOKEN was rejected by GitHub code search. Pass the arXiv id or the work URL. not_checked is not not_formalized.',
        doi,
        reason: 'GitHub code search rejected the token',
      })
    }
    return unavailable(`GitHub code search ${search.failure}`, { doi })
  }
  if (search.works.length > 1) {
    return baseResult({
      status: 'ambiguous',
      caveat: 'More than one formalization.yaml names that DOI. Pass the work URL. Nothing was selected.',
      doi,
      candidates: search.works.map((work) => treeUrl(work.repo, work.dir)),
    })
  }
  if (search.works.length === 0) {
    if (crossrefMiss) return { ...crossrefMiss, code_search: 'no_match' }
    return baseResult({
      status: 'not_checked',
      caveat: 'GitHub code search did not find that DOI in a formalization.yaml. The index can lag. Pass the arXiv id or the work URL. not_checked is not not_formalized.',
      doi,
    })
  }
  const work = search.works[0]
  const outcome = await readWork(work.repo, work.dir, http)
  if (outcome.failure) return { ...outcome.failure, doi, resolved_from: 'github-code-search' }
  if (outcome.hit) {
    return {
      ...outcome.hit,
      doi,
      resolved_from: 'github-code-search',
      ...(ids.length === 1 ? { crossref_arxiv: ids[0] } : {}),
    }
  }
  return baseResult({
    status: 'not_formalized',
    caveat: ABSENCE_CAVEAT,
    doi,
    repo: `${ORG}/${work.repo}`,
    path: work.dir,
    checked_paths: [outcome.url],
    resolved_from: 'github-code-search',
  })
}

function requestedInput(args) {
  const url = String(args.url || '').trim()
  const arxiv = String(args.arxiv || '').trim()
  const doi = String(args.doi || '').trim()
  const identifier = String(args.identifier || '').trim()
  if (url) return { kind: 'url', value: url }
  if (arxiv) return { kind: 'arxiv', value: arxiv }
  if (doi) return { kind: 'doi', value: doi }
  if (!identifier) return { error: 'pass an arXiv id, a DOI, or a formal-papers work URL' }
  if (/github\.com|raw\.githubusercontent\.com/i.test(identifier)) return { kind: 'url', value: identifier }
  if (canonicalDoi(identifier)) return { kind: 'doi', value: identifier }
  if (parseArxivRef(identifier)) return { kind: 'arxiv', value: identifier }
  return { error: 'pass an arXiv id, a DOI, or a google-deepmind formal-papers work URL' }
}

/** Record directory. Override with FORMAL_PAPERS_CACHE. Default is $DSH_HOME/formal-papers, which is ~/.dsh/formal-papers. */
export function formalPapersCacheDir(env = process.env) {
  const override = env.FORMAL_PAPERS_CACHE?.trim()
  if (override) return override
  const dsh = env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(dsh, 'formal-papers')
}

function encodeCacheKey(key) {
  return key.replace(/\.\./g, '_').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 180)
}

function requestCacheKey(input) {
  if (input.kind === 'arxiv') {
    const ref = parseArxivRef(input.value)
    return ref ? `arxiv:${ref.id}` : null
  }
  if (input.kind === 'doi') {
    const doi = canonicalDoi(input.value)
    return doi ? `doi:${doi}` : null
  }
  if (input.kind === 'url') {
    const parsed = parseGithubFormalPapersUrl(input.value)
    if (!parsed || parsed.error || parsed.kind !== 'work') return null
    const dir = workDirFromRepoPath(parsed.path)
    return dir ? `work:${parsed.repo}/${dir}` : null
  }
  return null
}

function resultCacheKeys(result) {
  const keys = []
  if (result?.status !== 'formalized') return keys
  if (result.arxiv) keys.push(`arxiv:${result.arxiv}`)
  if (result.repo && result.path) {
    const repo = String(result.repo).replace(/^google-deepmind\//, '')
    keys.push(`work:${repo}/${result.path}`)
  }
  const doi = result.doi || result.source?.doi
  const canonical = canonicalDoi(doi)
  if (canonical) keys.push(`doi:${canonical}`)
  return keys
}

function readCachedRecord(dir, key, now) {
  const path = join(dir, 'records', `${encodeCacheKey(key)}.json`)
  let parsed
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
  if (parsed?.result?.status !== 'formalized' || typeof parsed.cached_at !== 'string') return null
  const cachedAt = Date.parse(parsed.cached_at)
  if (!Number.isFinite(cachedAt)) return null
  const ageMs = now - cachedAt
  if (ageMs < 0 || ageMs > FORMAL_PAPERS_MAX_AGE_DAYS * DAY_MS) return null
  return {
    ...parsed.result,
    cache: {
      hit: true,
      path,
      cached_at: parsed.cached_at,
      age_days: Math.floor(ageMs / DAY_MS),
    },
  }
}

function writeCachedRecord(dir, key, result, now) {
  const folder = join(dir, 'records')
  mkdirSync(folder, { recursive: true })
  const path = join(folder, `${encodeCacheKey(key)}.json`)
  const stored = { ...result }
  delete stored.cache
  const body = `${JSON.stringify({ key, cached_at: new Date(now).toISOString(), result: stored }, null, 2)}\n`
  const writing = `${path}.${process.pid}.writing`
  writeFileSync(writing, body)
  renameSync(writing, path)
}

function openCache(args, deps) {
  if (deps.cache === false || args.cache === false) return null
  const dir = deps.cacheDir || formalPapersCacheDir(deps.env)
  const now = deps.now instanceof Date ? deps.now.getTime() : (deps.now ?? Date.now())
  return {
    read(key) {
      if (!key || args.refresh === true) return null
      return readCachedRecord(dir, key, now)
    },
    write(keys, result) {
      if (result?.status !== 'formalized') return
      const unique = [...new Set(keys.filter(Boolean))]
      for (const key of unique) writeCachedRecord(dir, key, result, now)
    },
  }
}

async function dispatchFormalPapers(input, http, resolve) {
  if (input.kind === 'url') {
    const parsed = parseGithubFormalPapersUrl(input.value)
    if (!parsed) return { error: 'that URL is not a google-deepmind formal-papers repository' }
    if (parsed.error) return { error: parsed.error }
    if (parsed.kind === 'library') return baseResult({ status: 'library', caveat: LIBRARY_CAVEAT, repo: `${ORG}/${parsed.repo}`, path: parsed.path || null })
    const dir = workDirFromRepoPath(parsed.path)
    if (!dir) return { error: 'that URL has no arxiv, journals, books, or other work directory' }
    const outcome = await readWork(parsed.repo, dir, http)
    if (outcome.failure) return outcome.failure
    if (outcome.hit) return outcome.hit
    return baseResult({
      status: 'not_formalized',
      caveat: ABSENCE_CAVEAT,
      repo: `${ORG}/${parsed.repo}`,
      path: dir,
      checked_paths: [outcome.url],
    })
  }
  if (input.kind === 'arxiv') {
    const ref = parseArxivRef(input.value)
    if (!ref) return { error: 'that arXiv id is not a new-style YYMM.number or an old-style archive/YYMMNNN id' }
    return lookupArxiv(ref, http)
  }
  const doi = canonicalDoi(input.value)
  if (!doi) return { error: 'that DOI is not a 10.xxxx/… identifier' }
  return lookupDoi(doi, http, resolve)
}

export async function runFormalPapers(args = {}, exec, deps = {}) {
  const input = requestedInput(args)
  if (input.error) return { error: input.error }
  const http = {
    fetchText: deps.fetchText || fetchText,
    fetchJson: deps.fetchJson || fetchJson,
    signal: exec?.signal,
  }
  const resolve = deps.resolveEnv || resolveEnv
  const store = openCache(args, deps)
  const requestKey = requestCacheKey(input)
  const cached = store?.read(requestKey)
  if (cached) return cached
  const result = await dispatchFormalPapers(input, http, resolve)
  store?.write([requestKey, ...resultCacheKeys(result)], result)
  return result
}

function render(value) {
  if (!value || value.error) return [{ type: 'text', text: `Error: ${value?.error || 'formalization lookup failed'}` }]
  const lines = [`Status: ${value.status}`, value.caveat]
  if (value.arxiv) lines.push(`arXiv: ${value.arxiv}${value.version || ''}`)
  if (value.doi) lines.push(`DOI: ${value.doi}`)
  if (value.url) lines.push(value.url)
  if (value.source?.title) lines.push(`Source: ${value.source.title}${value.source.license ? ` (${value.source.license})` : ''}`)
  if (value.axioms_recorded) {
    lines.push(`Axioms: ${value.axioms.length ? value.axioms.join(', ') : '(empty list)'}`)
    if (value.standard_axioms_only) lines.push('Axioms recorded: standard Lean axioms only (propext, Classical.choice, Quot.sound).')
    if (value.extra_axioms?.length) lines.push(`Extra axioms: ${value.extra_axioms.join(', ')}`)
    if (value.depends_on_megatheorem) lines.push('Depends on a megatheorem axiom. That statement is assumed, not proved.')
  } else if (value.status === 'formalized') {
    lines.push('Axioms: not recorded in formalization.yaml.')
  }
  if (value.sorry_count != null || value.sorry_in_definitions != null) {
    lines.push(`sorry: ${value.sorry_count ?? 'not recorded'} in proofs, ${value.sorry_in_definitions ?? 'not recorded'} in definitions`)
  }
  if (value.review_status) lines.push(`Review recorded as: ${value.review_status}`)
  if (value.fidelity) lines.push(`Fidelity note: ${value.fidelity}`)
  if (value.formalization_notes) lines.push('', 'Formalization notes:', value.formalization_notes)
  if (value.notes_truncated) lines.push('(Formalization notes truncated; the README has the rest.)')
  if (value.candidates) lines.push(`Candidates: ${value.candidates.join(', ')}`)
  if (value.checked_paths?.length) lines.push(`Checked: ${value.checked_paths.join(', ')}`)
  if (value.pinned === false && value.status === 'formalized') lines.push('Read from the default branch. This is not a pinned commit.')
  if (value.cache?.hit) lines.push(`Cached pattern: ${value.cache.path} (${value.cache.age_days} days old). Lean sources are not stored.`)
  return [{ type: 'text', text: lines.filter((line) => line != null).join('\n') }]
}

export const name = 'academic-harness-formal-papers'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'formal_papers',
    description: [
      'Look up a machine-checked Lean 4 formalization in google-deepmind/formal-papers.',
      'Pass an arXiv id (`arxiv` or `identifier`), a DOI, or a work URL in a formal-papers-<period> repository.',
      'Reads that work\'s formalization.yaml and the Formalization Notes section of its README from the default branch.',
      'Does not clone PaperLib, build Lean, search declarations, or search Mathlib, and does not copy a paper into this plugin.',
      'A formalized record (the yaml pattern, not the Lean sources) is kept under $DSH_HOME/formal-papers. FORMAL_PAPERS_CACHE chooses another directory. refresh: true reads upstream again.',
      'formalized means the recorded development is sorry-free only to the extent the yaml says so. The kernel does not check that statements match the paper. A megatheorem is an unproved axiom. AI-generated formalizations are expected to contain mistakes.',
      'not_formalized means that arXiv path has no formalization.yaml. It is not a global absence. A DOI uses Crossref links only, not an arXiv id mentioned in the abstract. No link is not_checked unless GITHUB_TOKEN or GH_TOKEN can search formalization.yaml. A failed request is unavailable, never not_formalized.',
    ].join(' '),
    parameters: {
      identifier: { type: 'string', description: 'An arXiv id, a DOI, or a google-deepmind formal-papers work URL. Ignored when arxiv, doi, or url is set.' },
      arxiv: { type: 'string', description: 'arXiv id or arxiv.org abs/pdf URL. New style YYMM.number, or old style archive/YYMMNNN. A version suffix is kept on the result and stripped from the path.' },
      doi: { type: 'string', description: 'DOI. Crossref links, relation ids, and alternative ids are read for an arXiv id. An id that appears only in the abstract is ignored. No link returns not_checked. GITHUB_TOKEN or GH_TOKEN also searches formalization.yaml for the DOI; a miss stays not_checked.' },
      url: { type: 'string', description: 'https://github.com/google-deepmind/formal-papers-<period>/tree/main/<work>. The hub repository formal-papers is PaperLib and returns library.' },
      refresh: { type: 'boolean', description: 'Ignore a cached formalized record and read formalization.yaml again. Absence and failures are never cached.' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => render(value),
    },
    async execute(args, exec) {
      return runFormalPapers(args, exec)
    },
    presentCall(args) {
      const label = args.arxiv || args.doi || args.url || args.identifier || ''
      return { card: 'generic', title: `Formalization: ${label}`.slice(0, 120), kind: 'search' }
    },
  }))
}
