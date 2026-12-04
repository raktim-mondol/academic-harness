#!/usr/bin/env node
/**
 * scientific-literature: open-access fetch plan, citation tier, curation provenance.
 * The checkers are stdlib. Nothing is downloaded and no paper text is copied from a publisher.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { citationTier } from '../citation-audit.js'
import { identifierToResolve } from '../paper-download.js'
import { ACADEMIC_HARNESS_PROMPT } from '../prompt.js'
import { coreSkillNames, resetSkillIndexForTests, searchSkills } from '../skill-index.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SKILL = join(ROOT, 'skills', 'scientific-literature')
const scratch = mkdtempSync(join(process.env.AH_TEST_TMP || tmpdir(), 'ah-sci-lit-'))
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }))

let passed = 0
function check(label, fn) {
  try {
    const value = fn()
    if (value && typeof value.then === 'function') {
      throw new Error('check() does not take a promise')
    }
    passed += 1
  } catch (error) {
    console.error(`FAIL  ${label}\n${error.stack || error.message}`)
    process.exitCode = 1
  }
}

function python(args) {
  const out = spawnSync('python3', args, { cwd: scratch, encoding: 'utf8', timeout: 30_000 })
  return { status: out.status, stdout: out.stdout || '', stderr: out.stderr || '' }
}

function plan(input) {
  return python([join(SKILL, 'scripts', 'plan_fetch.py'), input])
}

const ROUTES = [
  'academic-search',
  'citation-checker',
  'deep-review',
  'literature-researcher',
  'paper-lookup',
  'reference-audit',
  'science-data',
  'systematic-review-ledger',
]

check('skill is bundled and routed', () => {
  const skill = readFileSync(join(SKILL, 'SKILL.md'), 'utf8')
  assert.match(skill, /^name:\s*scientific-literature$/m)
  assert.match(skill, /^license:\s*MIT$/m)
  assert.match(skill, /Routing in Academic Harness/)
  assert.match(skill, /paywalled/)
  assert.ok(coreSkillNames().has('scientific-literature'))
  assert.match(ACADEMIC_HARNESS_PROMPT, /load `scientific-literature`/)
  for (const name of ROUTES) {
    assert.match(readFileSync(join(ROOT, 'skills', name, 'SKILL.md'), 'utf8'), /scientific-literature/)
  }
  resetSkillIndexForTests()
  const found = searchSkills('schema-first dataset curation verbatim provenance')
  assert.equal(found.results[0]?.name, 'scientific-literature')
  assert.equal(found.results[0]?.in_catalog, true)
})

check('fetch plan refuses a landing page and accepts an identifier', () => {
  const doi = plan('10.1038/s41598-018-21510-x')
  assert.equal(doi.status, 0)
  const doiPlan = JSON.parse(doi.stdout)
  assert.equal(doiPlan.action, 'paper_download')
  assert.equal(doiPlan.args.doi, '10.1038/s41598-018-21510-x')

  const pmc = JSON.parse(plan('PMC5814411').stdout)
  assert.equal(pmc.action, 'paper_download')
  assert.equal(pmc.args.pmcid, 'PMC5814411')

  const pmid = JSON.parse(plan('pmid:29491400').stdout)
  assert.equal(pmid.args.pmid, '29491400')

  const title = plan('Thinning effects on biomass and carbon stock')
  assert.equal(title.status, 0)
  assert.equal(JSON.parse(title.stdout).action, 'search')

  const landing = plan('https://www.nature.com/articles/s41598-018-21510-x')
  assert.equal(landing.status, 2)
  assert.equal(JSON.parse(landing.stdout).action, 'refuse')

  const login = plan('https://publisher.example/login?next=/pdf')
  assert.equal(login.status, 2)

  const pdf = JSON.parse(plan('https://arxiv.org/pdf/1801.01234.pdf').stdout)
  assert.equal(pdf.action, 'paper_download')
  assert.equal(pdf.args.arxiv_id, '1801.01234')
})

check('PMID and PMCID are download identifiers', () => {
  assert.deepEqual(identifierToResolve({ pmid: '29491400' }), { kind: 'pmid', id: 'pmid:29491400' })
  assert.deepEqual(identifierToResolve({ pmcid: '5814411' }), { kind: 'pmcid', id: 'PMC5814411' })
  assert.equal(identifierToResolve({ doi: '10.1038/s41598-018-21510-x', pmid: '29491400' }), null)
  assert.equal(identifierToResolve({ url: 'https://example.org/a.pdf', pmcid: 'PMC1' }), null)
})

check('citation tier matches the audit helper', () => {
  const references = [
    { key: 'wrong', findings: [{ code: 'title_mismatch' }], full_text: 'oa' },
    { key: 'venue', findings: [{ code: 'venue_mismatch' }], full_text: 'oa' },
    { key: 'retracted', findings: [{ code: 'retracted' }], full_text: 'uploaded' },
    { key: 'clean', findings: [], full_text: 'paywalled' },
    { key: 'abstract', findings: [], full_text: 'abstract' },
    { key: 'uploaded', findings: [{ code: 'year_mismatch' }], full_text: 'uploaded' },
    { key: 'unknown', findings: [{ code: 'no_doi' }], full_text: 'none' },
  ]
  for (const ref of references) assert.equal(citationTier(ref.findings), {
    wrong: 'major',
    venue: 'minor',
    retracted: 'major',
    clean: 'no_issue',
    abstract: 'no_issue',
    uploaded: 'minor',
    unknown: 'unverified',
  }[ref.key])
  const path = join(scratch, 'findings.json')
  writeFileSync(path, JSON.stringify({ references }))
  const out = python([join(SKILL, 'scripts', 'classify_citation.py'), path])
  assert.equal(out.status, 0, out.stderr)
  const lines = Object.fromEntries(out.stdout.trim().split('\n').map((line) => {
    const [key, tier, entailment] = line.split('\t')
    return [key, { tier, entailment }]
  }))
  assert.equal(lines.wrong.tier, 'major')
  assert.equal(lines.wrong.entailment, 'inconclusive')
  assert.equal(lines.venue.entailment, 'allowed')
  assert.equal(lines.clean.entailment, 'inconclusive')
  assert.equal(lines.abstract.entailment, 'inconclusive')
  assert.equal(lines.uploaded.entailment, 'allowed')
  assert.equal(lines.unknown.tier, 'unverified')
  assert.equal(lines.unknown.entailment, 'inconclusive')
  assert.match(out.stdout, /paywalled/)
  assert.match(out.stdout, /abstract is not full text/)
})

check('curation provenance accepts a grounded row and rejects a loose one', () => {
  const full = [
    'Young stands were measured after thinning.',
    'The dry mass was',
    '12.4 mg in the thinned plot.',
    'Supplemental sheet lists the same plot.',
  ].join('\n')
  const abstract = 'The abstract says the dry mass was 12.4 mg without the table.'
  writeFileSync(join(scratch, 'full.txt'), full)
  writeFileSync(join(scratch, 'abstract.txt'), abstract)
  const good = {
    schema_agreed: true,
    sheets_required: ['measurements', 'supplement'],
    sheets_exported: ['measurements', 'supplement'],
    sources: [{ id: 'paper', path: 'full.txt', role: 'fulltext', paper: 'paper' }],
    rows: [{
      field: 'mass_mg',
      value: '12.4',
      verbatim: 'The dry mass was 12.4 mg in the thinned plot.',
      source: 'paper',
      locator: 'Table 2, p. 4',
    }],
  }
  const goodPath = join(scratch, 'good.json')
  writeFileSync(goodPath, JSON.stringify(good))
  const ok = python([join(SKILL, 'scripts', 'check_curation.py'), goodPath])
  assert.equal(ok.status, 0, ok.stdout + ok.stderr)
  assert.match(ok.stdout, /0 error\(s\), 0 warning\(s\)/)

  const invented = structuredClone(good)
  invented.rows[0].value = '99.9'
  invented.rows[0].verbatim = 'The dry mass was 99.9 mg in the thinned plot.'
  const inventedPath = join(scratch, 'invented.json')
  writeFileSync(inventedPath, JSON.stringify(invented))
  const bad = python([join(SKILL, 'scripts', 'check_curation.py'), inventedPath])
  assert.equal(bad.status, 1)
  assert.match(bad.stdout, /verbatim is not in source/)

  const fromAbstract = structuredClone(good)
  fromAbstract.sources.push({ id: 'abs', path: 'abstract.txt', role: 'abstract', paper: 'paper' })
  fromAbstract.rows[0].source = 'abs'
  fromAbstract.rows[0].verbatim = 'the dry mass was 12.4 mg'
  const absPath = join(scratch, 'abstract.json')
  writeFileSync(absPath, JSON.stringify(fromAbstract))
  const abs = python([join(SKILL, 'scripts', 'check_curation.py'), absPath])
  assert.equal(abs.status, 1)
  assert.match(abs.stdout, /cites the abstract/)

  const sheets = structuredClone(good)
  sheets.sheets_exported = ['measurements']
  const sheetPath = join(scratch, 'sheets.json')
  writeFileSync(sheetPath, JSON.stringify(sheets))
  const missingSheet = python([join(SKILL, 'scripts', 'check_curation.py'), sheetPath])
  assert.equal(missingSheet.status, 1)
  assert.match(missingSheet.stdout, /supplement/)

  const unagreed = structuredClone(good)
  unagreed.schema_agreed = false
  const unagreedPath = join(scratch, 'unagreed.json')
  writeFileSync(unagreedPath, JSON.stringify(unagreed))
  assert.equal(python([join(SKILL, 'scripts', 'check_curation.py'), unagreedPath]).status, 1)
})

if (process.exitCode) console.error('scientific-literature: FAILED')
else console.log(`scientific-literature: ${passed} checks passed`)
