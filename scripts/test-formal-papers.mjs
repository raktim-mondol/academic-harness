/**
 * formal_papers fixtures. fetch is injected, so nothing talks to GitHub or Crossref.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ABSENCE_CAVEAT,
  CAVEAT,
  FORMAL_PAPERS_MAX_AGE_DAYS,
  arxivIdsFromCrossref,
  formalPapersCacheDir,
  candidateWorks,
  classifyAxioms,
  extractFormalizationNotes,
  parseArxivRef,
  parseGithubFormalPapersUrl,
  periodForYear,
  readFormalization,
  runFormalPapers,
  workDirFromRepoPath,
  apply,
} from '../formal-papers.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(join(root, path), 'utf8')

const YAML = `version: "v0.4"
project:
  name: arxiv-2401.00022
  license: Apache-2.0
sources:
  - title: "A note on the V-invariant"
    authors: ["Aldo Conca"]
    relationship: formalizes
    license: CC-BY-4.0
    year: 2024
    arxiv: "2401.00022v1"
    doi: "10.1090/proc/16767"
status:
  axioms: ["propext", "Classical.choice", "Quot.sound"]
  sorry_count: 0
  sorry_in_definitions: 0
review:
  status: agent-reviewed
fidelity:
  divergences: "See README.md#formalization-notes"
automation:
  methods:
    - method: autonomous
      models: ["Gemini 4"]
`

const NOTES = `## Source & Attribution\n\nCC BY.\n\n## Formalization Notes\n\nThe informal domain was narrowed.\n\n## License\n\nApache-2.0.\n`

function http(routes) {
  return {
    cache: false,
    fetchText: async (url) => {
      const hit = routes[url]
      if (!hit) return { ok: false, status: 404, error: 'HTTP 404' }
      return hit
    },
    fetchJson: async (url) => {
      const hit = routes[url]
      if (!hit) return { ok: false, status: 404, error: 'HTTP 404' }
      return hit
    },
    resolveEnv: async () => null,
  }
}

const paper = (body = YAML, notes = NOTES) => http({
  'https://raw.githubusercontent.com/google-deepmind/formal-papers-2024/main/arxiv/2401.00022/formalization.yaml': { ok: true, status: 200, data: body },
  'https://raw.githubusercontent.com/google-deepmind/formal-papers-2024/main/arxiv/2401.00022/README.md': { ok: true, status: 200, data: notes },
})

/* ----------------------------------------------------------------- parsing */

assert.deepEqual(parseArxivRef('https://arxiv.org/abs/2401.00022v1'), { id: '2401.00022', version: 'v1', year: 2024 })
assert.deepEqual(parseArxivRef('arxiv:math/0405341v2'), { id: 'math/0405341', version: 'v2', year: 2004 })
assert.deepEqual(parseArxivRef('hep-th/9901001'), { id: 'hep-th/9901001', version: null, year: 1999 })
assert.equal(parseArxivRef('2413.00001'), null)
assert.equal(parseArxivRef('not-a-paper'), null)

assert.deepEqual(periodForYear(2024), { repo: 'formal-papers-2024', yearDir: '' })
assert.deepEqual(periodForYear(1999), { repo: 'formal-papers-1990s', yearDir: '1999' })
assert.equal(periodForYear(1990), null)
assert.deepEqual(candidateWorks(parseArxivRef('math/0405341')), [
  { repo: 'formal-papers-2004', dir: 'arxiv/math/0405341' },
  { repo: 'formal-papers-2004', dir: 'arxiv/0405341' },
])
assert.deepEqual(candidateWorks(parseArxivRef('hep-th/9901001')), [
  { repo: 'formal-papers-1990s', dir: '1999/arxiv/hep-th/9901001' },
  { repo: 'formal-papers-1990s', dir: '1999/arxiv/9901001' },
])

const workUrl = parseGithubFormalPapersUrl('https://github.com/google-deepmind/formal-papers-2024/blob/main/arxiv/2401.00022/Papers/Main.lean')
assert.equal(workDirFromRepoPath(workUrl.path), 'arxiv/2401.00022')
assert.equal(
  workDirFromRepoPath('1999/arxiv/hep-th/9901001/README.md'),
  '1999/arxiv/hep-th/9901001',
)
assert.equal(parseGithubFormalPapersUrl('https://github.com/google-deepmind/formal-papers').kind, 'library')
assert.equal(parseGithubFormalPapersUrl('https://github.com/example/formal-papers-2024'), null)
assert.match(parseGithubFormalPapersUrl('https://github.com/google-deepmind/formal-papers-2024').error, /work directory/)

assert.equal(classifyAxioms(['propext', 'Classical.choice', 'Quot.sound']).standard_axioms_only, true)
assert.equal(classifyAxioms(['propext', 'Classical.choice', 'Quot.sound', 'PaperLib.Foo.megatheoremAx']).depends_on_megatheorem, true)
assert.equal(classifyAxioms(['propext']).standard_axioms_only, false)
assert.equal(classifyAxioms(null).axioms_recorded, false)

const long = `## Formalization Notes\n\n${'x'.repeat(3000)}\n\n## Next\n\nno\n`
const extracted = extractFormalizationNotes(long)
assert.equal(extracted.truncated, true)
assert.ok(extracted.notes.length < 2600)
assert.equal(extractFormalizationNotes(NOTES).notes, 'The informal domain was narrowed.')

const record = readFormalization({
  version: 'v0.4',
  project: { name: 'arxiv-2401.00022', license: 'Apache-2.0' },
  sources: [{ title: 'A note on the V-invariant', relationship: 'formalizes', doi: '10.1090/proc/16767', year: 2024, arxiv: '2401.00022v1' }],
  status: { axioms: ['propext', 'Classical.choice', 'Quot.sound'], sorry_count: 0, sorry_in_definitions: 0 },
  review: { status: 'agent-reviewed' },
  automation: { methods: [{ method: 'autonomous', models: ['Gemini 4'] }] },
})
assert.equal(record.schema_version, 'v0.4')
assert.equal(record.source.doi, '10.1090/proc/16767')
assert.equal(record.sorry_count, 0)
assert.equal(record.review_status, 'agent-reviewed')
assert.equal(record.automation[0].method, 'autonomous')

/* -------------------------------------------------------------- lookup */

const found = await runFormalPapers({ arxiv: '2401.00022v1' }, {}, paper())
assert.equal(found.status, 'formalized')
assert.equal(found.caveat, CAVEAT)
assert.equal(found.schema_version, 'v0.4')
assert.equal(found.version, 'v1')
assert.equal(found.pinned, false)
assert.equal(found.standard_axioms_only, true)
assert.equal(found.formalization_notes, 'The informal domain was narrowed.')
assert.equal(found.url, 'https://github.com/google-deepmind/formal-papers-2024/tree/main/arxiv/2401.00022')
assert.equal(found.id_mismatch, undefined)

const legacyHit = http({
  'https://raw.githubusercontent.com/google-deepmind/formal-papers-2004/main/arxiv/0405341/formalization.yaml': { ok: true, status: 200, data: YAML },
  'https://raw.githubusercontent.com/google-deepmind/formal-papers-2004/main/arxiv/0405341/README.md': { ok: false, status: 404, error: 'HTTP 404' },
})
const legacy = await runFormalPapers({ identifier: 'math/0405341' }, {}, legacyHit)
assert.equal(legacy.status, 'formalized')
assert.equal(legacy.path, 'arxiv/0405341')
assert.equal(legacy.formalization_notes, null)

const missing = await runFormalPapers({ arxiv: '2401.00022' }, {}, http({}))
assert.equal(missing.status, 'not_formalized')
assert.equal(missing.caveat, ABSENCE_CAVEAT)
assert.equal(missing.checked_paths.length, 1)

const down = await runFormalPapers({ arxiv: '2401.00022' }, {}, http({
  'https://raw.githubusercontent.com/google-deepmind/formal-papers-2024/main/arxiv/2401.00022/formalization.yaml': { ok: false, status: 503, error: 'HTTP 503' },
}))
assert.equal(down.status, 'unavailable')
assert.notEqual(down.status, 'not_formalized')

const broken = await runFormalPapers({ arxiv: '2401.00022' }, {}, paper(': [\n'))
assert.equal(broken.status, 'unreadable')

const megaYaml = YAML.replace('["propext", "Classical.choice", "Quot.sound"]', '["propext", "Classical.choice", "Quot.sound", "PaperLib.Bar.megatheoremAx"]')
const mega = await runFormalPapers({ arxiv: '2401.00022' }, {}, paper(megaYaml))
assert.equal(mega.depends_on_megatheorem, true)
assert.equal(mega.standard_axioms_only, false)

const doiRoutes = paper()
doiRoutes.fetchJson = async (url) => {
  assert.match(url, /api\.crossref\.org\/works\/10\.1090%2Fproc%2F16767/)
  return { ok: true, status: 200, data: { message: { abstract: '<p>see arXiv:2306.14243</p>', link: [{ URL: 'https://arxiv.org/abs/2401.00022' }] } } }
}
const byDoi = await runFormalPapers({ doi: 'https://doi.org/10.1090/proc/16767' }, {}, doiRoutes)
assert.equal(byDoi.status, 'formalized')
assert.equal(byDoi.resolved_from, 'crossref')
assert.equal(byDoi.arxiv, '2401.00022')

const noArxiv = await runFormalPapers({ doi: '10.1000/no-arxiv' }, {}, {
  ...http({}),
  fetchJson: async () => ({ ok: true, status: 200, data: { message: { title: ['No preprint'] } } }),
  resolveEnv: async () => null,
})
assert.equal(noArxiv.status, 'not_checked')
assert.match(noArxiv.caveat, /abstract/)

const ambiguous = await runFormalPapers({ doi: '10.1000/two' }, {}, {
  ...http({}),
  fetchJson: async () => ({
    ok: true,
    status: 200,
    data: { message: { link: ['https://arxiv.org/abs/2401.00022', 'https://arxiv.org/pdf/math/0405341'] } },
  }),
  resolveEnv: async () => null,
})
assert.equal(ambiguous.status, 'ambiguous')
assert.deepEqual(ambiguous.candidates, ['2401.00022', 'math/0405341'])

const crossrefDown = await runFormalPapers({ doi: '10.1000/down' }, {}, {
  ...http({}),
  fetchJson: async () => ({ ok: false, status: 500, error: 'HTTP 500' }),
  resolveEnv: async () => null,
})
assert.equal(crossrefDown.status, 'unavailable')

assert.deepEqual(
  arxivIdsFromCrossref({ message: { 'alternative-id': ['2401.00022v1'], abstract: 'see https://arxiv.org/abs/2306.14243' } }),
  ['2401.00022'],
)
let yamlFetches = 0
const citedOnly = await runFormalPapers({ doi: '10.1090/proc/16767' }, {}, {
  fetchText: async () => { yamlFetches += 1; return { ok: false, status: 404, error: 'HTTP 404' } },
  fetchJson: async () => ({ ok: true, status: 200, data: { message: { abstract: 'arXiv:2306.14243' } } }),
  resolveEnv: async () => null,
})
assert.equal(citedOnly.status, 'not_checked')
assert.equal(yamlFetches, 0, 'an arXiv id cited in the abstract must not be queried')

const searched = await runFormalPapers({ doi: '10.1090/proc/16767' }, {}, {
  cache: false,
  fetchText: paper().fetchText,
  fetchJson: async (url, opts) => {
    if (url.includes('api.crossref.org')) return { ok: true, status: 200, data: { message: { title: ['A note'] } } }
    assert.match(url, /search\/code/)
    assert.equal(opts.headers.Authorization, 'Bearer tok')
    return { ok: true, status: 200, data: { items: [{ path: 'arxiv/2401.00022/formalization.yaml', repository: { name: 'formal-papers-2024', full_name: 'google-deepmind/formal-papers-2024' } }] } }
  },
  resolveEnv: async (name) => (name === 'GITHUB_TOKEN' ? 'tok' : null),
})
assert.equal(searched.status, 'formalized')
assert.equal(searched.resolved_from, 'github-code-search')
assert.equal(searched.path, 'arxiv/2401.00022')

const library = await runFormalPapers({ url: 'https://github.com/google-deepmind/formal-papers' }, {}, http({}))
assert.equal(library.status, 'library')
assert.match(library.caveat, /PaperLib/)

const other = await runFormalPapers({ url: 'https://github.com/example/formal-papers-2024/tree/main/arxiv/2401.00022' }, {}, http({}))
assert.match(other.error, /google-deepmind/)

const empty = await runFormalPapers({}, {}, http({}))
assert.match(empty.error, /arXiv id/)

let registered
apply({ tools: { register(definition) { registered = definition } } })
const card = registered.output.render({}, mega)
assert.match(card[0].text, /megatheorem/)
assert.match(card[0].text, /not evidence that the paper is correct/)
assert.match(registered.description, /does not clone PaperLib/i)
assert.equal(registered.name, 'formal_papers')
assert.equal(registered.presentCall({ arxiv: '2401.00022' }).title, 'Formalization: 2401.00022')

/* ----------------------------------------------------------------- cache */

assert.equal(formalPapersCacheDir({ DSH_HOME: '/home/raktim/.dsh' }), '/home/raktim/.dsh/formal-papers')
assert.equal(
  formalPapersCacheDir({ DSH_HOME: '/home/raktim/.dsh', FORMAL_PAPERS_CACHE: '/home/raktim/.cache/formal-papers' }),
  '/home/raktim/.cache/formal-papers',
)
assert.equal(FORMAL_PAPERS_MAX_AGE_DAYS, 30)
assert.doesNotMatch(read('formal-papers.js'), /tmpdir|['"]\/tmp/)

const scratch = process.env.DSH_HOME || join(homedir(), '.cache', 'ah-test-homes')
const cacheDir = mkdtempSync(join(scratch, 'formal-papers-'))
let fetches = 0
const caching = {
  cacheDir,
  now: Date.parse('2026-01-01T00:00:00Z'),
  resolveEnv: async () => null,
  fetchText: async (url) => {
    fetches += 1
    return paper().fetchText(url)
  },
}
const cold = await runFormalPapers({ arxiv: '2401.00022' }, {}, caching)
assert.equal(cold.status, 'formalized')
assert.equal(cold.cache, undefined)
const fetchedOnce = fetches
const warm = await runFormalPapers({ arxiv: '2401.00022' }, {}, caching)
assert.equal(warm.cache.hit, true)
assert.equal(warm.cache.age_days, 0)
assert.equal(fetches, fetchedOnce)
assert.ok(warm.cache.path.startsWith(cacheDir))
const records = readdirSync(join(cacheDir, 'records'))
assert.ok(records.length >= 1)
assert.ok(records.every((name) => name.endsWith('.json')))
assert.equal(records.some((name) => name.endsWith('.lean')), false)
const saved = readFileSync(join(cacheDir, 'records', records[0]), 'utf8')
assert.match(saved, /propext/)
assert.doesNotMatch(saved, /\.lean/)
const refreshed = await runFormalPapers({ arxiv: '2401.00022', refresh: true }, {}, caching)
assert.equal(refreshed.cache, undefined)
assert.ok(fetches > fetchedOnce)
const stale = await runFormalPapers({ arxiv: '2401.00022' }, {}, { ...caching, now: Date.parse('2026-03-01T00:00:00Z') })
assert.equal(stale.cache, undefined)
const failedDir = join(cacheDir, 'failed')
const failed = await runFormalPapers({ arxiv: '2401.99999' }, {}, {
  cacheDir: failedDir,
  resolveEnv: async () => null,
  fetchText: async () => ({ ok: false, status: 503, error: 'HTTP 503' }),
})
assert.equal(failed.status, 'unavailable')
assert.equal(existsSync(join(failedDir, 'records')), false)

/* --------------------------------------------------------------- wiring */

const pkg = JSON.parse(read('package.json'))
assert.equal(pkg.exports['./formal-papers'], './formal-papers.js')
assert.ok(pkg.files.includes('formal-papers.js'))
const preset = read('presets/academic-harness/agent.cordis.yml')
assert.match(preset, /- id: formal-papers\n  name: academic-harness\/formal-papers/)
assert.match(read('cordis.patch.yml'), /name: academic-harness\/formal-papers/)
const prompt = read('prompt.js')
assert.ok(prompt.includes('### Machine-checked formalizations'))
assert.ok(prompt.includes('formal_papers'))
assert.ok(prompt.includes('not claim support'))
assert.match(read('docs/TOOLS.md'), /`formal_papers`/)
assert.match(read('docs/SEARCH.md'), /### Machine-checked formalizations/)
assert.match(read('skills/math-checker/SKILL.md'), /formal_papers/)
assert.doesNotMatch(read('formal-papers.js'), /lake build|search_paper_lib/)
