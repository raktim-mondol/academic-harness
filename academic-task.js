/** Preset-scoped composer tasks. Admission is a command; execution uses tool policy and owned jobs. */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { randomUUID } from 'node:crypto'
import { bindParentJob } from './job-runner.js'
import { resolveEffort } from './deep-research-effort.js'
import { artifactPath } from './deep-research-store.js'
import { sha256 } from './ledger-kit.js'
import { writeJsonAtomic } from './store-lock.js'
import { resolveWorkspacePath } from './workspace-path.js'
import { AUDIT_LIMITS, HYPOTHESIS_LIMITS, PAPER_LIMITS, REVIEW_TOPOLOGY, REVISION_COMPILE, TASK_COMMAND, validateTaskRequest } from './task-modes.js'

export const name = 'academic-harness-task'
export const inject = ['commands', 'tools', 'jobs', 'planMode']

const REVIEW_FOCUS_LIMIT = 4000
const REVIEW_FILE_LIMIT = 50 * 1024 * 1024
const REVIEW_EXT = new Set(['pdf', 'tex', 'md', 'markdown', 'txt', 'text'])
const REVIEW_SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'coverage', '__pycache__', 'skills', '.github'])
const REVIEW_SCAN_LIMIT = 8000
const REVIEW_PAPER_STEMS = new Set(['main', 'paper', 'manuscript', 'camera-ready', 'submission'])
const REVIEW_NOISE_STEMS = new Set(['readme', 'changelog', 'license', 'licence', 'contributing', 'notice', 'agents', 'skill', 'code_of_conduct'])
const REVIEW_STOPWORDS = new Set(['review', 'this', 'that', 'with', 'from', 'into', 'your', 'file', 'please', 'save', 'report', 'markdown', 'mardown', 'address', 'later', 'them', 'they', 'and', 'the', 'for', 'can', 'you', 'are', 'was', 'have', 'not', 'but', 'its', 'will', 'when', 'then', 'than', 'also', 'just', 'only', 'about', 'after', 'before', 'write', 'notes', 'focus', 'line', 'first', 'path', 'deep'])

const TASK_LABELS = Object.freeze({
  deep_research: 'Deep Research',
  deep_review: 'Deep Review',
  find_papers: 'Find Papers',
  check_references: 'Check References',
  write_revise: 'Write / Revise',
  analyze_data: 'Analyze Data',
  generate_hypotheses: 'Generate Hypotheses',
})
const TASK_TOOLS = Object.freeze({
  deep_research: 'deep_research',
  deep_review: 'deep_review',
  find_papers: 'literature_search',
  check_references: 'citation',
  write_revise: 'manuscript_diff',
  analyze_data: 'analysis_run',
  generate_hypotheses: 'coscientist',
})
const TASK_FROM_TOOL = Object.freeze({
  deep_review: 'deep_review',
  literature_search: 'find_papers',
  citation: 'check_references',
  manuscript_diff: 'write_revise',
  analysis_run: 'analyze_data',
  coscientist: 'generate_hypotheses',
})
const PAPER_QUERY_LIMIT = 2000

function taskLabel(task) {
  return TASK_LABELS[task] || 'Deep Research'
}

function assertExecutionMode(ctx, agent, task = 'deep_research') {
  const mode = ctx.planMode.get(agent)
  if (mode.active || mode.pending) throw new Error(`${taskLabel(task)} cannot run in Plan mode. Switch to execution mode first.`)
}

/** First line is the workspace path; later lines are optional reviewer focus. The stored prompt stays verbatim. */
export function reviewPromptParts(prompt) {
  const text = String(prompt ?? '')
  const breakAt = text.indexOf('\n')
  const path = (breakAt === -1 ? text : text.slice(0, breakAt)).trim()
  const focus = breakAt === -1 ? '' : text.slice(breakAt + 1).trim()
  if (!path) throw new Error('enter a manuscript path first')
  if (focus.length > REVIEW_FOCUS_LIMIT) throw new Error(`focus is limited to ${REVIEW_FOCUS_LIMIT} characters`)
  return { path, focus }
}

function reviewExtension(path) {
  const base = String(path).split('/').pop()
  return base.includes('.') ? base.slice(base.lastIndexOf('.') + 1).toLowerCase() : ''
}

/** A manuscript path is one token with a reviewable extension. A sentence is not a path. */
export function looksLikeReviewPath(line) {
  const value = String(line ?? '').trim()
  if (!value || /\s/u.test(value)) return false
  return REVIEW_EXT.has(reviewExtension(value))
}

function reviewStem(path) {
  const base = String(path).split('/').pop().toLowerCase()
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

/** Workspace files, skipping hidden and vendored directories. `visit` returning false stops the walk. */
function walkWorkspaceFiles(cwd, visit) {
  const queue = [cwd]
  let seen = 0
  while (queue.length && seen < REVIEW_SCAN_LIMIT) {
    const dir = queue.shift()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    const nested = []
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (REVIEW_SKIP_DIRS.has(entry.name)) continue
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        nested.push(abs)
        continue
      }
      if (!entry.isFile()) continue
      seen += 1
      const rel = relative(cwd, abs)
      if (visit(rel, abs) === false) return
      if (seen >= REVIEW_SCAN_LIMIT) break
    }
    queue.push(...nested)
  }
}

function promptTokens(text) {
  return [...new Set(String(text ?? '').toLowerCase().match(/[a-z0-9]{4,}/gu) ?? [])].filter((word) => !REVIEW_STOPWORDS.has(word))
}

function paperCandidate(rel, tokens) {
  const ext = reviewExtension(rel)
  if (!REVIEW_EXT.has(ext)) return false
  const stem = reviewStem(rel)
  if (REVIEW_NOISE_STEMS.has(stem)) return false
  if (ext === 'pdf' || ext === 'tex') return true
  if (REVIEW_PAPER_STEMS.has(stem)) return true
  const hay = rel.toLowerCase()
  return tokens.some((token) => token.length >= 6 && hay.includes(token))
}

function manuscriptScore(rel, tokens) {
  const ext = reviewExtension(rel)
  const weights = { pdf: 220, tex: 200, md: 40, markdown: 40, txt: 20, text: 20 }
  let score = weights[ext] ?? 0
  if (REVIEW_PAPER_STEMS.has(reviewStem(rel))) score += 60
  const hay = rel.toLowerCase()
  for (const token of tokens) {
    if (hay.includes(token)) score += token.length >= 6 ? 90 : 25
  }
  if (rel.split('/').length <= 2) score += 10
  return score
}

const NO_MANUSCRIPT = 'Deep Review did not find a manuscript in this workspace. It looks for a .pdf or .tex paper, or a file named main, paper, or manuscript.'
const FORMAT_ORDER = ['pdf', 'tex', 'md', 'txt']
const FORMAT_LABEL = { pdf: 'PDF', tex: 'TeX', md: 'Markdown', txt: 'Text' }

function formatFamily(ext) {
  if (ext === 'markdown') return 'md'
  if (ext === 'text') return 'txt'
  return ext
}

function mentionedFormats(text) {
  const value = String(text ?? '').toLowerCase()
  const found = []
  if (/\bpdf\b/u.test(value)) found.push('pdf')
  if (/\b(?:tex|latex)\b/u.test(value)) found.push('tex')
  if (/\b(?:markdown|\.md|md)\b/u.test(value)) found.push('md')
  if (/\b(?:txt|text)\b/u.test(value)) found.push('txt')
  return found
}

/** Papers in the workspace, one best file per format. README and notes are left out. */
export function listReviewGroups(cwd, hint = '') {
  const tokens = promptTokens(hint)
  const files = []
  const queue = [cwd]
  let seen = 0
  while (queue.length && files.length < 300 && seen < REVIEW_SCAN_LIMIT) {
    const dir = queue.shift()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    const nested = []
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (REVIEW_SKIP_DIRS.has(entry.name)) continue
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        nested.push(abs)
        continue
      }
      if (!entry.isFile()) continue
      seen += 1
      const rel = relative(cwd, abs)
      if (!paperCandidate(rel, tokens)) continue
      const family = formatFamily(reviewExtension(rel))
      const score = manuscriptScore(rel, tokens)
      const key = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : reviewStem(rel)
      const existing = files.find((file) => file.key === key && file.family === family)
      if (!existing || score > existing.score) {
        if (existing) files.splice(files.indexOf(existing), 1)
        files.push({ key, family, path: rel, score })
      }
      if (seen >= REVIEW_SCAN_LIMIT) break
    }
    queue.push(...nested)
  }
  const groups = new Map()
  for (const file of files) {
    if (!groups.has(file.key)) groups.set(file.key, { key: file.key, formats: new Map() })
    groups.get(file.key).formats.set(file.family, file.path)
  }
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key))
}

function groupMatch(group, tokens) {
  const hay = `${group.key} ${[...group.formats.values()].join(' ')}`.toLowerCase()
  return tokens.reduce((count, token) => count + (hay.includes(token) ? 1 : 0), 0)
}

function formatLines(group) {
  return FORMAT_ORDER.filter((family) => group.formats.has(family))
    .map((family) => `${FORMAT_LABEL[family]}  ${group.formats.get(family)}`)
}

function askReviewChoice(groups) {
  const lines = ['Which manuscript should Deep Review read, and in which format?']
  lines.push('Reply with a number and a format, for example "1 pdf". Nothing has run.')
  lines.push('')
  groups.forEach((group, index) => {
    lines.push(`${index + 1}. ${group.key}`)
    lines.push(...formatLines(group).map((line) => `   ${line}`))
  })
  return lines.join('\n')
}

function askReviewFormat(group) {
  const available = FORMAT_ORDER.filter((family) => group.formats.has(family))
  return [
    `Deep Review will read ${group.key}. Which format should it use?`,
    `Reply with ${available.join(' or ')}. Nothing has run.`,
    '',
    ...formatLines(group),
  ].join('\n')
}

/** A short reply such as "1 pdf" or "conference tex", not the original request. */
function isChoiceReply(text) {
  const line = String(text ?? '').trim().split('\n')[0].trim()
  if (!line || line.length > 80 || /\breview\b/iu.test(line)) return false
  if (/^\d+\b/u.test(line)) return true
  if (mentionedFormats(line).length > 0 && line.split(/\s+/u).length <= 4) return true
  return line.split(/\s+/u).length <= 3
}

/**
 * A prose request asks when more than one paper or format is present.
 * A reply such as "1 pdf" or "conference tex" selects the file.
 */
function hasPaperStem(group) {
  return [...group.formats.values()].some((path) => REVIEW_PAPER_STEMS.has(reviewStem(path)))
}

/** Paper files named main, paper, or manuscript. A named figure stays in the list. */
function manuscriptGroups(cwd, prompt) {
  const groups = listReviewGroups(cwd, prompt)
  const papers = groups.filter(hasPaperStem)
  if (!papers.length) return groups
  const tokens = promptTokens(String(prompt ?? '').split('\n')[0])
  const named = groups.some((group) => !hasPaperStem(group) && groupMatch(group, tokens) > 0)
  return named ? groups : papers
}

export function decideReviewTarget(cwd, prompt) {
  const groups = manuscriptGroups(cwd, prompt)
  if (!groups.length) return { ask: NO_MANUSCRIPT }
  const choices = []
  for (const group of groups) {
    for (const family of FORMAT_ORDER) {
      const path = group.formats.get(family)
      if (path) choices.push({ label: path, description: FORMAT_LABEL[family] })
    }
  }
  const withChoices = (text) => choices.length ? { ask: text, choices } : { ask: text }
  const only = groups.length === 1 && groups[0].formats.size === 1
    ? [...groups[0].formats.values()][0]
    : null
  if (only && !isChoiceReply(prompt)) return { path: only }
  const line = String(prompt ?? '').trim().split('\n')[0].trim()
  const formats = mentionedFormats(line)
  const number = /^(\d+)\b/u.exec(line)
  let group = null
  if (number) {
    group = groups[Number(number[1]) - 1]
    if (!group) return withChoices(`${askReviewChoice(groups)}\n\nThere is no manuscript ${number[1]}.`)
  } else if (isChoiceReply(prompt) || groups.length === 1) {
    const tokens = promptTokens(line).filter((token) => !['pdf', 'tex', 'latex', 'markdown'].includes(token))
    const ranked = groups.map((item) => ({ item, match: groupMatch(item, tokens) }))
    const best = Math.max(...ranked.map((item) => item.match))
    const winners = best > 0 ? ranked.filter((item) => item.match === best) : []
    if (winners.length === 1) group = winners[0].item
    else if (groups.length === 1) group = groups[0]
  }
  if (!group) return withChoices(askReviewChoice(groups))
  const available = FORMAT_ORDER.filter((family) => group.formats.has(family))
  const wanted = formats.filter((family) => group.formats.has(family))
  if (formats.length === 1 && wanted.length === 0) {
    return withChoices(`${group.key} has no ${FORMAT_LABEL[formats[0]]} file.\n\n${askReviewFormat(group)}`)
  }
  if (wanted.length === 1) return { path: group.formats.get(wanted[0]) }
  if (formats.length === 0 && available.length === 1) return { path: group.formats.get(available[0]) }
  return withChoices(askReviewFormat(group))
}

class ChoiceNeeded extends Error {
  constructor(message, questions, apply) {
    super(message)
    this.name = 'ChoiceNeeded'
    this.questions = questions
    this.apply = apply
  }
}

function selectedLabel(answer, id) {
  const item = Array.isArray(answer?.answers) ? answer.answers.find((entry) => entry?.id === id) : null
  const custom = typeof item?.custom === 'string' ? item.custom.trim() : ''
  if (custom) return custom
  const selected = Array.isArray(item?.selected) ? item.selected.map((value) => String(value).trim()).filter(Boolean) : []
  if (selected.length !== 1) throw new Error('Choose one of the listed files. Nothing has run.')
  return selected[0]
}

function questionService(ctx) {
  try {
    const service = ctx.reflect?.get?.('userQuestions') ?? ctx.get?.('userQuestions')
    return typeof service?.ask === 'function' ? service : null
  } catch {
    return null
  }
}

function reviewChoice(decision, focus) {
  if (!decision.choices?.length) throw new Error(decision.ask)
  throw new ChoiceNeeded(decision.ask, [{
    id: 'manuscript',
    header: 'Deep Review',
    question: 'Which manuscript should Deep Review read?',
    options: decision.choices,
  }], (answer) => ({ review: { path: selectedLabel(answer, 'manuscript'), focus } }))
}

/** A token with a slash or an extension is a path. Confinement decides whether it is allowed. */
function looksLikeTypedPath(line) {
  const value = String(line ?? '').trim()
  if (!value || /\s/u.test(value)) return false
  return value.includes('/') || value.includes('\\') || reviewExtension(value) !== ''
}

/** The tool path is a file. A sentence on action=review asks which manuscript and format to read. */
export function resolveReviewToolPath(cwd, action, path) {
  if (action !== 'review' || looksLikeReviewPath(path) || looksLikeTypedPath(path)) return path
  const decision = decideReviewTarget(cwd, path)
  if (decision.ask) throw new Error(decision.ask)
  return decision.path
}

/**
 * A path on the first line is that manuscript. A sentence asks which paper
 * and which format when more than one is present, and keeps the request as focus.
 */
export function resolveReviewPrompt(cwd, prompt) {
  const text = String(prompt ?? '')
  const breakAt = text.indexOf('\n')
  const first = (breakAt === -1 ? text : text.slice(0, breakAt)).trim()
  if (!first) {
    const decision = decideReviewTarget(cwd, '')
    if (decision.ask) reviewChoice(decision, '')
    return { path: decision.path, focus: '' }
  }
  const parts = reviewPromptParts(prompt)
  if (looksLikeReviewPath(parts.path)) return parts
  const decision = decideReviewTarget(cwd, prompt)
  const focus = isChoiceReply(parts.path) ? parts.focus : String(prompt ?? '').trim()
  if (focus.length > REVIEW_FOCUS_LIMIT) throw new Error(`focus is limited to ${REVIEW_FOCUS_LIMIT} characters`)
  if (decision.ask) reviewChoice(decision, focus)
  return { path: decision.path, focus }
}

const MANUSCRIPT_EXT = new Set(['tex', 'md', 'markdown', 'qmd', 'rmd'])

/** First line is the bibliography. The second line is an optional manuscript. The stored prompt stays verbatim. */
export function referencePromptParts(prompt) {
  const lines = String(prompt ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
  if (!lines.length) throw new Error('enter a bibliography path first')
  if (lines.length > 2) throw new Error('Check References takes a bibliography path and an optional manuscript path')
  const path = lines[0]
  const manuscript = lines[1] || ''
  const ext = path.includes('.') ? path.slice(path.lastIndexOf('.') + 1).toLowerCase() : ''
  if (!manuscript && MANUSCRIPT_EXT.has(ext)) throw new Error('put the bibliography path on the first line; a manuscript path is optional on the second line')
  return { path, manuscript }
}

const BIB_JSON_NAME = /(?:^|\/)(?:references|bibliography|refs|citations)(?:\.csl)?\.json$/iu
const NO_BIBLIOGRAPHY = 'Check References did not find a bibliography in this workspace. It looks for a .bib or .ris file, or a references.json file.'

function looksLikeBibliographyPath(line) {
  const value = String(line ?? '').trim()
  if (!value || /\s/u.test(value)) return false
  const ext = reviewExtension(value)
  if (ext === 'bib' || ext === 'ris') return true
  return ext === 'json' && BIB_JSON_NAME.test(value)
}

/** .bib, .ris, and a references.json in the workspace. A bibliography named by a .tex file is listed first. */
export function listBibliographies(cwd) {
  const files = []
  const linked = new Set()
  walkWorkspaceFiles(cwd, (rel, abs) => {
    const ext = reviewExtension(rel)
    if (ext === 'bib' || ext === 'ris' || (ext === 'json' && BIB_JSON_NAME.test(rel))) files.push(rel)
    if (ext !== 'tex') return
    let source = ''
    try { source = readFileSync(abs, 'utf8') } catch { return }
    const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''
    const cleaned = source.replace(/\\%/g, '').replace(/(^|\n)[^\n]*%[^\n]*/g, '$1')
    const add = (name) => {
      const bib = name.endsWith('.bib') || name.endsWith('.ris') ? name : `${name}.bib`
      linked.add(dir ? `${dir}/${bib}` : bib)
    }
    for (const match of cleaned.matchAll(/\\bibliography\{([^}]*)\}/g)) {
      for (const part of match[1].split(',')) {
        const name = part.trim()
        if (name) add(name)
      }
    }
    for (const match of cleaned.matchAll(/\\addbibresource(?:\[[^\]]*\])?\{([^}]*)\}/g)) {
      const name = match[1].trim()
      if (name) add(name)
    }
  })
  return [...new Set(files)].sort((a, b) => {
    const rank = (file) => linked.has(file) ? 0 : 1
    return rank(a) - rank(b) || a.localeCompare(b)
  })
}

function askBibliographyChoice(files) {
  return [
    'Which bibliography should Check References audit?',
    'Reply with a number, for example "1". Nothing has run.',
    'A manuscript path can go on the second line.',
    '',
    ...files.map((file, index) => `${index + 1}. ${file}`),
  ].join('\n')
}

function decideBibliography(cwd, prompt) {
  const files = listBibliographies(cwd)
  if (!files.length) return { ask: NO_BIBLIOGRAPHY }
  const line = String(prompt ?? '').trim().split('\n')[0].trim()
  const number = /^(\d+)$/u.exec(line)
  if (number) {
    const file = files[Number(number[1]) - 1]
    if (!file) return { ask: `${askBibliographyChoice(files)}\n\nThere is no bibliography ${number[1]}.`, choices: files }
    return { path: file }
  }
  if (files.length === 1) return { path: files[0] }
  const tokens = promptTokens(line)
  if (tokens.length) {
    const ranked = files.map((file) => ({ file, match: tokens.filter((token) => file.toLowerCase().includes(token)).length }))
    const best = Math.max(...ranked.map((item) => item.match))
    const winners = best > 0 ? ranked.filter((item) => item.match === best) : []
    if (winners.length === 1) return { path: winners[0].file }
  }
  return { ask: askBibliographyChoice(files), choices: files }
}

function bibliographyChoice(decision, manuscript) {
  if (!decision.choices?.length) throw new Error(decision.ask)
  throw new ChoiceNeeded(decision.ask, [{
    id: 'bibliography',
    header: 'Check References',
    question: 'Which bibliography should Check References audit?',
    options: decision.choices.map((file) => ({ label: file })),
  }], (answer) => ({ review: { path: selectedLabel(answer, 'bibliography'), manuscript } }))
}

/**
 * An explicit .bib, .ris, or references.json path is that file.
 * An empty draft uses the bibliography in the workspace and asks when more than one is present.
 * A manuscript path on its own is paired with that bibliography.
 */
export function resolveReferencePrompt(cwd, prompt) {
  const lines = String(prompt ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
  if (lines.length > 2) throw new Error('Check References takes a bibliography path and an optional manuscript path')
  const head = lines[0] || ''
  const second = lines[1] || ''
  if (looksLikeBibliographyPath(head)) return { path: head, manuscript: second }
  const barePath = Boolean(head) && !/\s/u.test(head)
  if (barePath && !second && MANUSCRIPT_EXT.has(reviewExtension(head))) {
    const decision = decideBibliography(cwd, '')
    if (decision.ask) bibliographyChoice(decision, head)
    return { path: decision.path, manuscript: head }
  }
  if (second) throw new Error('put the bibliography path on the first line; a manuscript path is optional on the second line')
  if (barePath && reviewExtension(head)) return { path: head, manuscript: '' }
  const decision = decideBibliography(cwd, head)
  if (decision.ask) bibliographyChoice(decision, '')
  return { path: decision.path, manuscript: '' }
}

function listRevisionFiles(cwd) {
  const files = []
  walkWorkspaceFiles(cwd, (rel) => {
    if (!REVISION_EXT.has(reviewExtension(rel))) return
    if (REVIEW_NOISE_STEMS.has(reviewStem(rel))) return
    files.push(rel)
  })
  const sorted = files.sort((a, b) => a.localeCompare(b))
  const papers = sorted.filter((file) => REVIEW_PAPER_STEMS.has(reviewStem(file)))
  if (papers.length >= 2) return papers
  const prose = sorted.filter((file) => {
    if (REVIEW_PAPER_STEMS.has(reviewStem(file))) return true
    if (reviewExtension(file) !== 'tex') return false
    return !/(?:^|\/)(?:figures?|results)(?:\/|$)/u.test(file)
  })
  return prose.length >= 2 ? prose : sorted
}

function askRevisionChoice(files) {
  return [
    'Which manuscript is the earlier version, and which is the revised one?',
    'Reply with two numbers, earlier then revised, for example "1 2". Nothing has run.',
    '',
    ...files.map((file, index) => `${index + 1}. ${file}`),
  ].join('\n')
}

/** Two explicit paths compare those files. An empty draft lists the manuscripts and asks which two. */
export function resolveRevisionPrompt(cwd, prompt) {
  const lines = String(prompt ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
  const explicit = lines.length === 2 && lines.every((line) => REVISION_EXT.has(reviewExtension(line)) && !/\s/u.test(line))
  if (explicit) return revisionPaths(lines.join('\n'))
  const files = listRevisionFiles(cwd)
  const choice = lines.length === 1 ? /^(\d+)\s+(\d+)$/u.exec(lines[0]) : null
  if (choice) {
    const old = files[Number(choice[1]) - 1]
    const next = files[Number(choice[2]) - 1]
    if (!old || !next) throw revisionChoice(files, `${askRevisionChoice(files)}\n\nThose numbers are not both in the list.`)
    if (old === next) throw new Error('the two manuscript paths must differ')
    return { old, next }
  }
  if (lines.length === 0) {
    if (files.length < 2) {
      throw new Error(files.length === 0
        ? 'Write / Revise did not find two manuscript versions in this workspace. It looks for .tex, .md, or .txt files.'
        : `Write / Revise needs two versions. Only one manuscript was found: ${files[0]}`)
    }
    throw revisionChoice(files, askRevisionChoice(files))
  }
  return revisionPaths(prompt)
}

function texTitle(text) {
  const match = /\\title\s*\{/u.exec(text)
  if (!match) return ''
  let i = match.index + match[0].length
  let depth = 1
  let out = ''
  while (i < text.length && depth > 0 && out.length < 400) {
    if (text[i] === '%') {
      const nl = text.indexOf('\n', i)
      i = nl === -1 ? text.length : nl + 1
      continue
    }
    if (text[i] === '\\') {
      const cmd = /^\\([a-zA-Z]+)\*?/u.exec(text.slice(i))
      if (cmd) {
        i += cmd[0].length
        if (cmd[1] === 'thanks' || cmd[1] === 'footnote') {
          let nested = 0
          if (text[i] === '{') {
            do {
              if (text[i] === '{') nested += 1
              else if (text[i] === '}') nested -= 1
              i += 1
            } while (i < text.length && nested > 0)
          }
        }
        continue
      }
      if (text[i + 1] === '\\') { out += ' '; i += 2; continue }
      i += 1
      continue
    }
    if (text[i] === '{') { depth += 1; i += 1; continue }
    if (text[i] === '}') {
      depth -= 1
      i += 1
      if (depth === 0) break
      continue
    }
    if (depth >= 1) out += text[i]
    i += 1
  }
  return out.replace(/\s+/g, ' ').trim()
}

function titleFromManuscript(abs) {
  let text = ''
  try { text = readFileSync(abs, 'utf8').slice(0, 12000) } catch { return '' }
  const tex = texTitle(text)
  if (tex) return tex
  const heading = /^#\s+(.{1,300})$/mu.exec(text)
  return heading ? heading[1].replace(/\s+/g, ' ').trim() : ''
}

function titleOfGroup(cwd, group) {
  for (const family of ['tex', 'md', 'txt']) {
    const rel = group.formats.get(family)
    if (!rel) continue
    const title = titleFromManuscript(join(cwd, rel))
    if (title) return title
  }
  return ''
}

function revisionChoice(files, message) {
  throw new ChoiceNeeded(message, [
    {
      id: 'earlier',
      header: 'Write / Revise',
      question: 'Which manuscript is the earlier version?',
      options: files.map((file) => ({ label: file })),
    },
    {
      id: 'revised',
      header: 'Write / Revise',
      question: 'Which manuscript is the revised version?',
      options: files.map((file) => ({ label: file })),
    },
  ], (answer) => {
    const old = selectedLabel(answer, 'earlier')
    const next = selectedLabel(answer, 'revised')
    if (old === next) throw new Error('the two manuscript paths must differ')
    return { revision: { old, next } }
  })
}

function projectChoice(cwd, groups, noun, message, empty) {
  const options = groups.map((group) => {
    const label = FORMAT_ORDER.map((family) => group.formats.get(family)).find(Boolean) || group.key
    const title = titleOfGroup(cwd, group)
    return { label, ...(title ? { description: title } : {}), group }
  })
  throw new ChoiceNeeded(message, [{
    id: 'manuscript',
    header: noun,
    question: `Which manuscript should ${noun} use?`,
    options: options.map(({ label, description }) => ({ label, ...(description ? { description } : {}) })),
  }], (answer) => {
    const path = selectedLabel(answer, 'manuscript')
    const option = options.find((item) => item.label === path)
    if (!option) throw new Error('Choose a manuscript from the list. Nothing has run.')
    const title = titleOfGroup(cwd, option.group)
    if (!title) throw new Error(empty)
    return { question: title }
  })
}

function askProjectChoice(groups, noun) {
  const lines = [`Which manuscript should ${noun} use?`, 'Reply with a number, for example "1". Nothing has run.', '']
  groups.forEach((group, index) => {
    const path = FORMAT_ORDER.map((family) => group.formats.get(family)).find(Boolean)
    lines.push(`${index + 1}. ${path || group.key}`)
  })
  return lines.join('\n')
}

/**
 * An empty draft uses the title of the one manuscript in the workspace.
 * Several manuscripts ask which one. A typed question is left unchanged.
 * Returns the discovered question, or null when the typed prompt should be used.
 */
export function resolveWorkspaceQuestion(cwd, prompt, { empty, noun }) {
  const text = String(prompt ?? '').trim()
  const groups = manuscriptGroups(cwd, text)
  const number = /^(\d+)$/u.exec(text)
  if (text && !(number && groups.length > 1)) return null
  if (!groups.length) throw new Error(empty)
  if (!text && groups.length > 1) throw projectChoice(cwd, groups, noun, askProjectChoice(groups, noun), empty)
  const group = text ? groups[Number(number[1]) - 1] : groups[0]
  if (!group) throw projectChoice(cwd, groups, noun, `${askProjectChoice(groups, noun)}\n\nThere is no manuscript ${number[1]}.`, empty)
  const title = titleOfGroup(cwd, group)
  if (!title) throw new Error(empty)
  return title
}

const REVISION_EXT = new Set(['tex', 'md', 'txt', 'markdown'])
const SLUG_LINE = /^[a-z0-9][a-z0-9-]{0,40}$/u
const TASK_BODY_LIMIT = 8000

/** Two workspace paths: the earlier manuscript, then the revised one. */
export function revisionPaths(prompt) {
  const lines = String(prompt ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
  if (lines.length !== 2) throw new Error('Write / Revise compares two manuscript versions. Put the earlier file on the first line and the revised file on the second.')
  if (lines[0] === lines[1]) throw new Error('the two manuscript paths must differ')
  for (const path of lines) {
    const ext = path.includes('.') ? path.slice(path.lastIndexOf('.') + 1).toLowerCase() : ''
    if (!REVISION_EXT.has(ext)) throw new Error('Write / Revise compares .tex, .md, or .txt versions')
  }
  return { old: lines[0], next: lines[1] }
}

/** An optional slug on the first line, then the question or goal. Otherwise the slug is derived. */
export function slugAndBody(prompt, { empty, prefix }) {
  const text = String(prompt ?? '')
  const breakAt = text.indexOf('\n')
  const first = (breakAt === -1 ? text : text.slice(0, breakAt)).trim()
  const rest = breakAt === -1 ? '' : text.slice(breakAt + 1).trim()
  const body = rest && SLUG_LINE.test(first) ? rest : text.trim()
  if (!body) throw new Error(empty)
  if (body.length > TASK_BODY_LIMIT) throw new Error(`this task is limited to ${TASK_BODY_LIMIT} characters`)
  const slug = rest && SLUG_LINE.test(first) ? first : `${prefix}-${sha256(body).slice(0, 12)}`
  return { slug, body }
}

function assertWorkspaceFile(cwd, path) {
  let abs
  try {
    abs = resolveWorkspacePath(cwd, path)
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error))
  }
  let stat
  try {
    stat = statSync(abs)
  } catch {
    throw new Error(`file not found: ${path}`)
  }
  if (!stat.isFile()) throw new Error(`not a file: ${path}`)
  if (stat.size > REVIEW_FILE_LIMIT) throw new Error(`file is larger than 50 MB: ${path}`)
}

function taskFile(agent, id) {
  const cwd = agent.session.header.cwd
  if (typeof cwd !== 'string' || !cwd) throw new Error('task requires a workspace')
  return resolveWorkspacePath(cwd, `.dsh/tasks/${sha256(agent.id).slice(0, 24)}/${id}.json`, { forWrite: true })
}

/** Execute through the published policy pipeline on DSH 0.2.1 and 0.2.2. Never call a tool body directly. */
export async function executeTaskTool(ctx, agent, signal, toolName, args, task, hostJob) {
  const resolved = task || TASK_FROM_TOOL[toolName] || 'deep_research'
  assertExecutionMode(ctx, agent, resolved)
  signal.throwIfAborted()
  const callId = `task-${randomUUID()}`
  // The composer task already has a row. A nested engine job would show a second one.
  const releaseParent = bindParentJob(callId, hostJob)
  const label = taskLabel(resolved)
  try {
    // 0.2.2 split the batch executor from the registry and added step admission.
    const result = typeof ctx.tools.resolve === 'function'
      ? (await ctx.tools.execute({ agent, signal, calls: [{ type: 'tool-call', id: callId, name: toolName, arguments: JSON.stringify(args) }] })).results[0]?.result
      : await ctx.tools.execute({ agent, signal, callId, name: toolName, arguments: args })
    if (!result || result.isError) throw new Error(result?.error?.message || `${label} was refused by tool policy`)
    const value = result.value
    if (!value || typeof value !== 'object') throw new Error(`${label} returned no structured result`)
    if (value.error) throw new Error(String(value.error))
    return value
  } finally {
    releaseParent()
  }
}

function accepted(record, file, cwd) {
  const task = record.request?.task
  const title = taskLabel(task)
  const discovered = [
    task === 'check_references' && record.bibliography ? `Bibliography: ${record.bibliography}` : '',
    task === 'deep_review' && record.manuscript ? `Manuscript: ${record.manuscript}` : '',
    task === 'write_revise' && record.versions ? `Versions: ${record.versions}` : '',
    record.question ? `Question: ${record.question}` : '',
  ].filter(Boolean)
  const run = task === 'deep_review'
    ? (record.review_key ? `\nReview: ${record.review_key}` : '')
    : task === 'find_papers'
      ? (record.paper_count != null ? `\nPapers: ${record.paper_count}` : '')
      : task === 'check_references'
        ? (record.reference_count != null ? `\nReferences: ${record.reference_count}` : '')
        : task === 'write_revise'
          ? (record.diff_path ? `\nDiff: ${record.diff_path}` : '')
          : task === 'analyze_data'
            ? (record.analysis_slug ? `\nAnalysis: ${record.analysis_slug}` : '')
            : task === 'generate_hypotheses'
              ? (record.tournament_slug ? `\nTournament: ${record.tournament_slug}` : '')
              : (record.run_id ? `\nResearch run: ${record.run_id}` : '')
  const resume = task === 'deep_review'
    ? 'inspect the stored deep review before explicitly running it again.'
    : task === 'find_papers'
      ? 'inspect the background job for the paper list before running it again.'
      : task === 'check_references'
        ? 'inspect the background job for the reference findings before running it again.'
        : task === 'write_revise'
          ? 'inspect the diff artifact before running it again. Neither manuscript is edited.'
          : task === 'analyze_data'
            ? 'inspect the frozen analysis plan before running it again. No command has run.'
            : task === 'generate_hypotheses'
              ? 'inspect the tournament before running it again. No hypothesis text has been written.'
              : 'inspect the stored research run before explicitly resuming.'
  return {
    kind: 'success',
    text: `${title} — recorded task status: ${record.status}.\nJob: ${record.job_id || 'registration failed or pending'}\nTask: ${relative(cwd, file)}${discovered.length ? `\n${discovered.join('\n')}` : ''}${run}\nFollow progress and stop live work in Background jobs. An already accepted request is never started again automatically; after a host restart, ${resume}`,
  }
}

/** Validate and accept one idempotent task. Request ids are scoped to the receiving session. */
export function submitAcademicTask(ctx, invocation) {
  const { agent, signal } = invocation
  try {
    signal.throwIfAborted()
    if (invocation.rawInput.length > 400_000) throw new Error('task request is too large')
    const request = validateTaskRequest(JSON.parse(invocation.rawInput))
    const label = taskLabel(request.task)
    assertExecutionMode(ctx, agent, request.task)
    if (invocation.attachments?.length) {
      const attachment = request.task === 'deep_review'
        ? 'Deep Review takes a manuscript path. Remove attachments before sending.'
        : request.task === 'find_papers'
          ? 'Find Papers takes a search query. Remove attachments before sending.'
          : request.task === 'check_references'
            ? 'Check References takes a bibliography path. Remove attachments before sending.'
            : request.task === 'write_revise'
              ? 'Write / Revise takes two manuscript paths. Remove attachments before sending.'
              : request.task === 'analyze_data'
                ? 'Analyze Data takes an analysis question. Remove attachments before sending.'
                : request.task === 'generate_hypotheses'
                  ? 'Generate Hypotheses takes a research goal. Remove attachments before sending.'
                  : 'Deep Research takes a text question. Remove attachments before sending.'
      throw new Error(attachment)
    }
    const toolName = TASK_TOOLS[request.task] || 'deep_research'
    if (!ctx.tools.get(toolName, agent)) throw new Error(`${label} is not available on this preset`)
    const file = taskFile(agent, request.request_id)
    const fingerprint = sha256(request)
    let previous
    try { previous = JSON.parse(readFileSync(file, 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error('request_id already belongs to a different task')
      // Even after a host restart, an accepted id never starts a second costly run.
      return accepted(previous, file, agent.session.header.cwd)
    }
    const effort = request.options.effort
    const cwd = agent.session.header.cwd
    let review = null
    let revision = null
    let analysis = null
    let tournament = null
    let discoveredQuestion = null
    let paperQuery = null
    let researchQuery = null
    const applyQuestion = (question) => {
      discoveredQuestion = question
      if (request.task === 'analyze_data') {
        analysis = slugAndBody(question, { empty: 'enter an analysis question first', prefix: 'analysis' })
      } else if (request.task === 'generate_hypotheses') {
        tournament = slugAndBody(question, { empty: 'enter a research goal first', prefix: 'hypotheses' })
      } else if (request.task === 'find_papers') {
        paperQuery = question.trim()
        if (!paperQuery) throw new Error('enter a search query first')
        if (paperQuery.length > PAPER_QUERY_LIMIT) throw new Error(`search query exceeds ${PAPER_QUERY_LIMIT} characters`)
      } else {
        researchQuery = question
        const level = resolveEffort({ query: researchQuery, effort: effort === 'auto' ? null : effort })
        if (level.conflict && effort === 'auto') return { kind: 'error', text: `${level.ask_user}\nChoose Low, Medium, or High in the effort selector, then send the same question again. Nothing has run.` }
      }
      return null
    }
    const checkResolvedFiles = () => {
      if (request.task === 'deep_review') assertWorkspaceFile(cwd, review.path)
      if (request.task === 'check_references') {
        assertWorkspaceFile(cwd, review.path)
        if (review.manuscript) assertWorkspaceFile(cwd, review.manuscript)
      }
      if (request.task === 'write_revise') {
        assertWorkspaceFile(cwd, revision.old)
        assertWorkspaceFile(cwd, revision.next)
      }
    }
    try {
      if (request.task === 'deep_review') {
        review = resolveReviewPrompt(cwd, request.prompt)
      } else if (request.task === 'check_references') {
        review = resolveReferencePrompt(cwd, request.prompt)
      } else if (request.task === 'write_revise') {
        revision = resolveRevisionPrompt(cwd, request.prompt)
      } else if (request.task === 'analyze_data') {
        discoveredQuestion = resolveWorkspaceQuestion(cwd, request.prompt, { empty: 'enter an analysis question first', noun: 'Analyze Data' })
        analysis = slugAndBody(discoveredQuestion ?? request.prompt, { empty: 'enter an analysis question first', prefix: 'analysis' })
      } else if (request.task === 'generate_hypotheses') {
        discoveredQuestion = resolveWorkspaceQuestion(cwd, request.prompt, { empty: 'enter a research goal first', noun: 'Generate Hypotheses' })
        tournament = slugAndBody(discoveredQuestion ?? request.prompt, { empty: 'enter a research goal first', prefix: 'hypotheses' })
      } else if (request.task === 'find_papers') {
        discoveredQuestion = resolveWorkspaceQuestion(cwd, request.prompt, { empty: 'enter a search query first', noun: 'Find Papers' })
        paperQuery = (discoveredQuestion ?? request.prompt).trim()
        if (!paperQuery) throw new Error('enter a search query first')
        if (paperQuery.length > PAPER_QUERY_LIMIT) throw new Error(`search query exceeds ${PAPER_QUERY_LIMIT} characters`)
      } else {
        discoveredQuestion = resolveWorkspaceQuestion(cwd, request.prompt, { empty: 'enter a research question first', noun: 'Deep Research' })
        researchQuery = discoveredQuestion ?? request.prompt
        const level = resolveEffort({ query: researchQuery, effort: effort === 'auto' ? null : effort })
        if (level.conflict && effort === 'auto') return { kind: 'error', text: `${level.ask_user}\nChoose Low, Medium, or High in the effort selector, then send the same question again. Nothing has run.` }
      }
      checkResolvedFiles()
    } catch (error) {
      const service = error instanceof ChoiceNeeded ? questionService(ctx) : null
      if (!service) throw error
      const choice = error
      return service.ask({ questions: choice.questions, agent, signal }).then((answer) => {
        try {
          const patch = choice.apply(answer)
          if (patch.review) review = patch.review
          if (patch.revision) revision = patch.revision
          const paused = patch.question ? applyQuestion(patch.question) : null
          if (paused) return paused
          checkResolvedFiles()
          return startTask()
        } catch (applyError) {
          return { kind: 'error', text: applyError instanceof Error ? applyError.message : String(applyError) }
        }
      }, (askError) => {
        if (askError?.code === 'NO_PROVIDER') return { kind: 'error', text: choice.message }
        const askMessage = askError instanceof Error ? askError.message : String(askError ?? '')
        if (askError?.code === 'ASK_ABORTED' || askError?.code === 'ASK_CANCELLED' || signal.aborted || /cancelled ask_user_question/u.test(askMessage)) return { kind: 'error', text: 'Nothing has run.' }
        return { kind: 'error', text: askError instanceof Error ? askError.message : String(askError) }
      })
    }
    return startTask()
    function startTask() {
    const record = {
      version: 1, request, fingerprint, session_id: agent.id,
      status: 'accepted', created_at: new Date().toISOString(), job_id: null, run_id: null,
      ...(request.task === 'deep_review' && review?.path ? { manuscript: review.path } : {}),
      ...(request.task === 'check_references' && review?.path ? { bibliography: review.path, ...(review.manuscript ? { manuscript: review.manuscript } : {}) } : {}),
      ...(revision ? { versions: `${revision.old} → ${revision.next}` } : {}),
      ...(discoveredQuestion ? { question: discoveredQuestion } : {}),
    }
    mkdirSync(dirname(file), { recursive: true })
    // Exclusive reservation survives lost acknowledgments, concurrent clients, and restarts.
    try { writeFileSync(file, JSON.stringify(record, null, 2), { flag: 'wx' }) } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const existing = JSON.parse(readFileSync(file, 'utf8'))
      if (existing.fingerprint !== fingerprint) throw new Error('request_id already belongs to a different task')
      return accepted(existing, file, agent.session.header.cwd)
    }
    const save = (patch) => {
      Object.assign(record, patch, { updated_at: new Date().toISOString() })
      writeJsonAtomic(file, record)
    }
    const controller = new AbortController()
    try {
      const papersLimit = PAPER_LIMITS[effort]
      const auditLimit = AUDIT_LIMITS[effort]
      const hypothesisLimit = HYPOTHESIS_LIMITS[effort]
      const compile = Object.hasOwn(REVISION_COMPILE, effort) ? REVISION_COMPILE[effort] : undefined
      const jobId = ctx.jobs.start(request.task === 'write_revise'
        ? {
          kind: 'manuscript-diff', owner: agent.id, label: `Write / Revise: ${revision.next.slice(0, 80)}`,
          run(job) {
            const done = Promise.resolve().then(async () => {
              try {
                save({ status: 'running' })
                job.updateProgress(`Comparing ${revision.old} with ${revision.next}`)
                const result = await executeTaskTool(ctx, agent, controller.signal, 'manuscript_diff', {
                  action: 'diff', old: revision.old, new: revision.next,
                  ...(compile === undefined ? {} : { compile }),
                }, 'write_revise', job)
                const status = controller.signal.aborted ? 'cancelled' : 'complete'
                save({ status, diff_path: result.out ?? null, finished_at: new Date().toISOString() })
                const detail = `Write / Revise ${status}: diff ${result.out || `${revision.old} → ${revision.next}`}. Neither manuscript was edited.`
                job.append(`${detail}\n`)
                return { status: status === 'cancelled' ? 'killed' : 'completed', detail, result: JSON.stringify({ out: result.out ?? null, task_path: relative(cwd, file) }) }
              } catch (error) {
                const status = controller.signal.aborted ? 'cancelled' : 'failed'
                const message = error instanceof Error ? error.message : String(error)
                save({ status, error: message, finished_at: new Date().toISOString() })
                job.append(`${status}: ${message}\n`)
                return { status: status === 'cancelled' ? 'killed' : 'failed', detail: message }
              }
            })
            return { done, cancel: (reason) => controller.abort(reason || 'cancelled') }
          },
        }
        : request.task === 'analyze_data'
        ? {
          kind: 'analysis-plan', owner: agent.id, label: `Analyze Data: ${analysis.slug}`,
          run(job) {
            const done = Promise.resolve().then(async () => {
              try {
                save({ status: 'running' })
                job.updateProgress(`Freezing analysis plan ${analysis.slug}`)
                const result = await executeTaskTool(ctx, agent, controller.signal, 'analysis_run', {
                  action: 'plan', slug: analysis.slug, plan: { question: analysis.body },
                }, 'analyze_data', job)
                const status = controller.signal.aborted ? 'cancelled' : 'complete'
                save({ status, analysis_slug: result.slug || analysis.slug, plan_version: result.version ?? null, finished_at: new Date().toISOString() })
                const detail = `Analyze Data ${status}: plan ${result.slug || analysis.slug}${result.version != null ? ` v${result.version}` : ''}. No command ran.`
                job.append(`${detail}\n`)
                return { status: status === 'cancelled' ? 'killed' : 'completed', detail, result: JSON.stringify({ slug: result.slug || analysis.slug, version: result.version ?? null, task_path: relative(cwd, file) }) }
              } catch (error) {
                const status = controller.signal.aborted ? 'cancelled' : 'failed'
                const message = error instanceof Error ? error.message : String(error)
                save({ status, error: message, finished_at: new Date().toISOString() })
                job.append(`${status}: ${message}\n`)
                return { status: status === 'cancelled' ? 'killed' : 'failed', detail: message }
              }
            })
            return { done, cancel: (reason) => controller.abort(reason || 'cancelled') }
          },
        }
        : request.task === 'generate_hypotheses'
        ? {
          kind: 'hypothesis-tournament', owner: agent.id, label: `Generate Hypotheses: ${tournament.slug}`,
          run(job) {
            const done = Promise.resolve().then(async () => {
              try {
                save({ status: 'running' })
                job.updateProgress(`Opening tournament ${tournament.slug}`)
                const result = await executeTaskTool(ctx, agent, controller.signal, 'coscientist', {
                  action: 'start', slug: tournament.slug, goal: tournament.body,
                  ...(hypothesisLimit ? { max_hypotheses: hypothesisLimit } : {}),
                }, 'generate_hypotheses', job)
                const status = controller.signal.aborted ? 'cancelled' : 'complete'
                const slug = result.slug || tournament.slug
                save({ status, tournament_slug: slug, finished_at: new Date().toISOString() })
                const detail = `Generate Hypotheses ${status}: tournament ${slug}. The ledger is open; no hypothesis text was written.`
                job.append(`${detail}\n`)
                return { status: status === 'cancelled' ? 'killed' : 'completed', detail, result: JSON.stringify({ slug, task_path: relative(cwd, file) }) }
              } catch (error) {
                const status = controller.signal.aborted ? 'cancelled' : 'failed'
                const message = error instanceof Error ? error.message : String(error)
                save({ status, error: message, finished_at: new Date().toISOString() })
                job.append(`${status}: ${message}\n`)
                return { status: status === 'cancelled' ? 'killed' : 'failed', detail: message }
              }
            })
            return { done, cancel: (reason) => controller.abort(reason || 'cancelled') }
          },
        }
        : request.task === 'check_references'
        ? {
          kind: 'citation-audit', owner: agent.id, label: `Check References: ${review.path.slice(0, 100)}`,
          run(job) {
            const done = Promise.resolve().then(async () => {
              try {
                save({ status: 'running' })
                job.updateProgress(`Auditing ${review.path}${auditLimit ? ` (${auditLimit} online)` : ''}`)
                const result = await executeTaskTool(ctx, agent, controller.signal, 'citation', {
                  action: 'audit', path: review.path,
                  ...(review.manuscript ? { manuscript: review.manuscript } : {}),
                  ...(auditLimit ? { max_audit: auditLimit } : {}),
                }, 'check_references', job)
                const counts = result.counts && typeof result.counts === 'object' ? result.counts : {}
                const status = controller.signal.aborted ? 'cancelled' : 'complete'
                save({
                  status, reference_count: result.count ?? null, finding_counts: counts,
                  finished_at: new Date().toISOString(),
                })
                const flagged = (Array.isArray(result.references) ? result.references : [])
                  .filter((item) => item.status === 'problem' || item.status === 'review')
                  .slice(0, 8)
                  .map((item) => `- ${item.status} ${item.key || 'entry'}`)
                const detail = `Check References ${status}: ${result.count ?? 0} reference(s). ${counts.problem ?? 0} problem, ${counts.review ?? 0} review, ${counts.unverified ?? 0} unverified, ${counts.no_issues_found ?? 0} no issues found.`
                job.append(`${detail}\n${flagged.join('\n')}${flagged.length ? '\n' : ''}`)
                return { status: status === 'cancelled' ? 'killed' : 'completed', detail, result: JSON.stringify({ count: result.count ?? null, counts, task_path: relative(cwd, file) }) }
              } catch (error) {
                const status = controller.signal.aborted ? 'cancelled' : 'failed'
                const message = error instanceof Error ? error.message : String(error)
                save({ status, error: message, finished_at: new Date().toISOString() })
                job.append(`${status}: ${message}\n`)
                return { status: status === 'cancelled' ? 'killed' : 'failed', detail: message }
              }
            })
            return { done, cancel: (reason) => controller.abort(reason || 'cancelled') }
          },
        }
        : request.task === 'find_papers'
        ? {
          kind: 'literature-search', owner: agent.id, label: `Find Papers: ${paperQuery.slice(0, 100)}`,
          run(job) {
            const done = Promise.resolve().then(async () => {
              try {
                save({ status: 'running' })
                const query = paperQuery
                job.updateProgress(`Searching for “${query.slice(0, 80)}”${papersLimit ? ` (${papersLimit})` : ''}`)
                const result = await executeTaskTool(ctx, agent, controller.signal, 'literature_search', {
                  query,
                  ...(papersLimit ? { max_results: papersLimit } : {}),
                }, 'find_papers', job)
                const papers = Array.isArray(result.papers) ? result.papers : []
                const status = controller.signal.aborted ? 'cancelled' : 'complete'
                save({
                  status, paper_count: papers.length, total_unique: result.total_unique ?? null,
                  sources: result.sources ?? null, finished_at: new Date().toISOString(),
                })
                const lines = papers.slice(0, 8).map((paper) => `- ${String(paper.title || 'Untitled').slice(0, 180)}${paper.year ? ` (${paper.year})` : ''}`)
                const detail = `Find Papers ${status}: ${papers.length} paper(s).${result.total_unique != null ? ` ${result.total_unique} unique before the cap.` : ''}`
                job.append(`${detail}\n${lines.join('\n')}${lines.length ? '\n' : ''}`)
                return { status: status === 'cancelled' ? 'killed' : 'completed', detail, result: JSON.stringify({ query, total_unique: result.total_unique ?? null, sources: result.sources ?? null, paper_count: papers.length, task_path: relative(cwd, file) }) }
              } catch (error) {
                const status = controller.signal.aborted ? 'cancelled' : 'failed'
                const message = error instanceof Error ? error.message : String(error)
                save({ status, error: message, finished_at: new Date().toISOString() })
                job.append(`${status}: ${message}\n`)
                return { status: status === 'cancelled' ? 'killed' : 'failed', detail: message }
              }
            })
            return { done, cancel: (reason) => controller.abort(reason || 'cancelled') }
          },
        }
        : request.task === 'deep_review'
        ? {
          kind: 'deep-review', owner: agent.id, label: `Deep Review: ${review.path.slice(0, 100)}`,
          run(job) {
            const done = Promise.resolve().then(async () => {
              try {
                save({ status: 'running' })
                const topology = REVIEW_TOPOLOGY[effort]
                job.updateProgress(`Reviewing ${review.path}${topology ? ` at ${topology}` : ''}`)
                const result = await executeTaskTool(ctx, agent, controller.signal, 'deep_review', {
                  action: 'review', path: review.path,
                  ...(review.focus ? { focus: review.focus } : {}),
                  ...(topology ? { topology } : {}),
                }, 'deep_review', job)
                const status = controller.signal.aborted ? 'cancelled' : 'complete'
                save({
                  status, review_key: result.key ?? null, review_dir: result.dir ?? null,
                  round: result.round ?? null, engine_job_id: result.job_id ?? null,
                  finished_at: new Date().toISOString(),
                })
                const report = result.dir ? `${String(result.dir).replace(/\/$/u, '')}/review.md` : null
                const detail = `Deep Review ${status}: ${result.dir || review.path}.${result.round ? ` Round ${result.round}.` : ''}${report ? ` Markdown report: ${report}.` : ''} Inspect deep_review status for the stored review.`
                job.append(`${detail}\n`)
                return { status: status === 'cancelled' ? 'killed' : 'completed', detail, result: JSON.stringify({ ...result, task_path: relative(cwd, file) }) }
              } catch (error) {
                const status = controller.signal.aborted ? 'cancelled' : 'failed'
                const message = error instanceof Error ? error.message : String(error)
                save({ status, error: message, finished_at: new Date().toISOString() })
                job.append(`${status}: ${message}${record.review_key ? `\nStored review: ${record.review_key}` : ''}\n`)
                return { status: status === 'cancelled' ? 'killed' : 'failed', detail: message }
              }
            })
            return { done, cancel: (reason) => controller.abort(reason || 'cancelled') }
          },
        }
        : {
          kind: 'deep-research', owner: agent.id, label: `Deep Research: ${String(researchQuery ?? '').trim().slice(0, 100)}`,
          run(job) {
            // Defer work until registration and the task/job link have committed.
            const done = Promise.resolve().then(async () => {
              try {
                save({ status: 'running' })
                job.updateProgress('Framing research questions')
                const start = await executeTaskTool(ctx, agent, controller.signal, 'deep_research', {
                  action: 'start', query: researchQuery, run: false,
                  ...(effort === 'auto' ? {} : { effort }),
                }, 'deep_research', job)
                if (start.status === 'needs_input') throw new Error(start.ask_user)
                if (!start.run_id) throw new Error('Deep Research did not return a run id')
                save({ run_id: start.run_id, effort: start.effort })
                job.append(`Research run: ${start.run_id}\nEffort: ${start.effort}\n${start.expectation || ''}\n`)
                job.updateProgress(`Running ${start.run_id}`)
                const result = await executeTaskTool(ctx, agent, controller.signal, 'deep_research', { action: 'run', run_id: start.run_id }, 'deep_research', job)
                const status = controller.signal.aborted ? 'cancelled' : (result.status || 'failed')
                save({ status, engine_job_id: result.job_id ?? null, finished_at: new Date().toISOString() })
                const report = relative(cwd, artifactPath(cwd, start.run_id, 'final_report'))
                const audit = result.citation_note ? ` Citation audit: ${result.citation_note}.` : ''
                const access = result.access_path ? ` Source access: ${result.access_path}.` : ''
                const detail = `Deep Research ${status}: ${start.run_id}. ${status === 'complete' ? `Report: ${report}.${audit}${access}` : `The stored run is ${status}; inspect deep_research status before resuming.`}`
                job.append(`${detail}\n`)
                return { status: status === 'cancelled' ? 'killed' : status === 'complete' ? 'completed' : 'failed', detail, result: JSON.stringify({ ...result, task_path: relative(cwd, file) }) }
              } catch (error) {
                const status = controller.signal.aborted ? 'cancelled' : 'failed'
                const message = error instanceof Error ? error.message : String(error)
                save({ status, error: message, finished_at: new Date().toISOString() })
                job.append(`${status}: ${message}${record.run_id ? `\nStored research run: ${record.run_id}` : ''}\n`)
                return { status: status === 'cancelled' ? 'killed' : 'failed', detail: message }
              }
            })
            return { done, cancel: (reason) => controller.abort(reason || 'cancelled') }
          },
        })
      save({ job_id: jobId })
    } catch (error) {
      controller.abort('task registration failed')
      save({ status: 'failed', error: error instanceof Error ? error.message : String(error) })
      throw error
    }
    return accepted(record, file, agent.session.header.cwd)
    }
  } catch (error) {
    return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.commands.register({
    name: TASK_COMMAND,
    description: 'Submit an explicitly selected Academic Harness task.',
    input: { hint: 'Structured task request from the chatbox task selector' },
    handler: (invocation) => submitAcademicTask(ctx, invocation),
  }), 'academic-harness: composer tasks')
}
