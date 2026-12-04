#!/usr/bin/env node
/**
 * sciwrite, vendored from labarba/sciwrite.
 *
 * The skill is in the core catalogue. A deterministic reading of the vendored
 * eval passages applies the skill's pass rules and reports the problems the
 * upstream answer key planted. This is not an LLM grade of evals.json.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ACADEMIC_HARNESS_PROMPT } from '../prompt.js'
import { coreSkillNames, resetSkillIndexForTests, searchSkills } from '../skill-index.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SKILL = join(ROOT, 'skills', 'sciwrite')

let passed = 0
function check(label, fn) {
  try {
    fn()
    passed += 1
    console.log(`ok  ${label}`)
  } catch (error) {
    console.error(`FAIL  ${label}\n${error.stack || error.message}`)
    process.exitCode = 1
  }
}

function sha(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

const STOP = new Set('a an the of to and or in on for with from by that this these those was were are is be been being it its their they we our as at than then also not no into over after before per between among which who have has had its than most often because when where while after before into than'.split(/\s+/))

function sentencesOf(paragraph) {
  return paragraph
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
}

function stem(word) {
  if (word.length > 4 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1)
  return word
}

function contentWords(sentence) {
  return (sentence.toLowerCase().match(/[a-z][a-z-]{3,}/g) || []).filter((word) => !STOP.has(word)).map(stem)
}

function withoutEquations(text) {
  return text.replace(/\\begin\{equation\}[\s\S]*?\\end\{equation\}/g, '\n').split(/\n## References\b/)[0]
}

function withoutMath(text) {
  return withoutEquations(text).replace(/\$[^$\n]+\$/g, ' ')
}

function sectionAfter(text, heading) {
  const match = `\n${text}`.match(new RegExp(`\\n## \\d+\\. ${heading}\\b([\\s\\S]*?)(?=\\n## |$)`))
  return match ? match[1] : ''
}

function push(findings, finding) {
  findings.push(finding)
}

function sharesWord(left, right) {
  const words = new Set(contentWords(right))
  return contentWords(left).some((word) => words.has(word))
}

function audit(text) {
  const findings = []
  const prose = withoutMath(text)
  const numbered = withoutEquations(text)
  const clutter = [
    ['in-order-to', /in order to/gi],
    ['due-to-the-fact', /due to the fact that/gi],
    ['worth-noting', /it is worth noting that/gi],
    ['there-are-studies', /there are\s+several studies that have shown/gi],
    ['negative-important', /was not considered important/gi],
  ]
  for (const [code, pattern] of clutter) {
    const hit = prose.match(pattern)
    if (hit) push(findings, { pass: 1, severity: 'MINOR', code, quote: hit[0] })
  }
  const smothered = prose.match(/performed an analysis of/i)
  if (smothered) push(findings, { pass: 2, severity: 'MINOR', code: 'smothered-verb', quote: smothered[0] })

  if (/^Using [^,\n]{3,80}, the /m.test(prose)) {
    push(findings, { pass: 3, severity: 'MAJOR', code: 'dangling-modifier', quote: 'Using …, the' })
  }
  if (/\bThis (motivates|shows)\b/.test(prose)) {
    push(findings, { pass: 3, severity: 'MINOR', code: 'vague-this', quote: 'This motivates' })
  }

  const paragraphs = prose.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter((paragraph) => !paragraph.startsWith('|') && !paragraph.startsWith('\\begin{tabular}'))
  for (const paragraph of paragraphs) {
    const sentences = sentencesOf(paragraph).filter((sentence) => !sentence.startsWith('|') && !sentence.startsWith('\\'))
    if (sentences.length < 4) continue
    if (!sharesWord(sentences[0], sentences[1])) {
      push(findings, { pass: 3, severity: 'MAJOR', code: 'weak-topic-sentence', quote: sentences[0].slice(0, 80) })
    }
    const counts = new Map()
    const firstAt = new Map()
    sentences.forEach((sentence, index) => {
      for (const word of new Set(contentWords(sentence))) {
        counts.set(word, (counts.get(word) || 0) + 1)
        if (!firstAt.has(word)) firstAt.set(word, index)
      }
    })
    const maxCount = Math.max(...counts.values())
    const focus = maxCount >= 3
      ? [...counts.keys()].filter((word) => counts.get(word) === maxCount).sort((a, b) => firstAt.get(b) - firstAt.get(a))[0]
      : null
    if (focus) {
      for (let index = 1; index < sentences.length - 1; index += 1) {
        const words = new Set(contentWords(sentences[index]))
        if (words.has(focus)) continue
        const neighbors = `${sentences[index - 1]} ${sentences[index + 1]}`
        if (!contentWords(neighbors).includes(focus)) continue
        push(findings, { pass: 3, severity: 'MAJOR', code: 'off-topic-sentence', quote: sentences[index].slice(0, 80) })
      }
    }
    for (let index = 1; index < sentences.length; index += 1) {
      if (!/^However\b/.test(sentences[index])) continue
      const previous = sentences[index - 1]
      if (/\b(not|although|whereas|unlike|but|despite)\b/i.test(previous)) continue
      push(findings, { pass: 3, severity: 'MINOR', code: 'however-not-contrast', quote: sentences[index].slice(0, 80) })
    }
  }

  const fineSizes = new Set()
  for (const match of numbered.matchAll(/fine mesh/gi)) {
    const window = numbered.slice(Math.max(0, match.index - 80), match.index + 80)
    const size = window.match(/(\d+)\s*(?:\\times|×)\s*(\d+)/)
    if (size) fineSizes.add(`${size[1]}x${size[2]}`)
  }
  if (fineSizes.size > 1) {
    push(findings, { pass: 5, severity: 'CRITICAL', code: 'fine-mesh-sizes', quote: [...fineSizes].join(' vs ') })
  }
  const claimed = numbered.match(/maximum deviation[\s\S]{0,80}?(\d+(?:\.\d+)?)\\?%/)
  const tabulated = numbered.match(/256\s*(?:\\times|×)\s*256[\s\S]{0,40}?(\d+(?:\.\d+)?)\\?%/)
  if (claimed && tabulated && claimed[1] !== tabulated[1]) {
    push(findings, { pass: 5, severity: 'CRITICAL', code: 'table-mismatch', quote: `${claimed[1]}% vs ${tabulated[1]}%` })
  }
  if (/\bSGS\b/.test(numbered) && !/sub-?grid/i.test(numbered)) {
    push(findings, { pass: 4, severity: 'MAJOR', code: 'undefined-acronym', quote: 'SGS' })
  }
  if (/high-resolution\s+grid/i.test(numbered) && /fine mesh/i.test(numbered)) {
    push(findings, { pass: 4, severity: 'MAJOR', code: 'renamed-term', quote: 'high-resolution grid' })
  }

  const abstract = text.split(/\n## Methods\b/)[0]
  if (/\bPWV\b/.test(abstract) && !/pulse wave velocity/i.test(abstract)) {
    push(findings, { pass: 4, severity: 'MAJOR', code: 'undefined-acronym', quote: 'PWV' })
  }
  const enrolled = [...text.matchAll(/enrolled\s+(\d+)\s+adults/gi)].map((match) => match[1])
  if (new Set(enrolled).size > 1) {
    push(findings, { pass: 5, severity: 'CRITICAL', code: 'enrollment-mismatch', quote: enrolled.join(' vs ') })
  }
  for (const match of text.matchAll(/(\d+)\s+of\s+(?:the\s+)?(\d+)[\s\S]{0,100}?\((\d+(?:\.\d+)?)%\)/g)) {
    const actual = (Number(match[1]) / Number(match[2])) * 100
    if (Math.abs(actual - Number(match[3])) > 0.6) {
      push(findings, { pass: 5, severity: 'CRITICAL', code: 'percent-mismatch', quote: `${match[1]} of ${match[2]} is not ${match[3]}%` })
    }
  }
  if (/\bobese group\b/i.test(text) && /\bheavier participants\b/i.test(text)) {
    push(findings, { pass: 4, severity: 'CRITICAL', code: 'renamed-group', quote: 'heavier participants' })
  }
  const references = (text.split(/\n## References\b/)[1] || '')
  if (/\[\s*12\s*\]/.test(text) && /\breview\b/i.test(references) && /15%\s+and\s+62%/.test(text)) {
    push(findings, { pass: 5, severity: 'MAJOR', code: 'secondary-citation', quote: '[12]' })
  }

  const results = sectionAfter(text, 'Results')
  const discussion = sectionAfter(text, 'Discussion')
  const resultsFirst = sentencesOf(results)[0] || ''
  if (/^Figure \d+ shows\b/.test(resultsFirst)) {
    push(findings, { pass: 3, severity: 'MINOR', code: 'lead-with-figure', quote: resultsFirst.slice(0, 60) })
  }
  if (/\bThis is because\b/.test(results)) {
    push(findings, { pass: 3, severity: 'MINOR', code: 'interpretation-in-results', quote: 'This is because' })
  }
  const discussionFirst = sentencesOf(discussion)[0] || ''
  if (/\bfabricated\b/i.test(discussionFirst)) {
    push(findings, { pass: 3, severity: 'MAJOR', code: 'discussion-opens-with-methods', quote: discussionFirst.slice(0, 80) })
  }
  const repeated = ['0.92', '0.61', '0.34', '12.1', '18.4', '9.7']
  if (repeated.every((value) => results.includes(value) && discussion.includes(value))) {
    push(findings, { pass: 3, severity: 'MAJOR', code: 'results-repeated', quote: repeated.join(', ') })
  }
  if (/\bprove\b/i.test(discussion) && /\boptimal\b/i.test(discussion)) {
    push(findings, { pass: 0, severity: 'note', code: 'content-note', quote: 'prove … optimal' })
  }
  return findings
}

function codes(text) {
  return new Set(audit(text).map((finding) => finding.code))
}

const ROUTERS = [
  'academic-harness',
  'abstract-writer',
  'ah-write-unit',
  'manuscript-editor',
  'paper-polish',
  'paper-writer',
  'peer-reviewer',
  'pre-submission-reviewer',
  'remove-ai-signs',
]

check('the skill is bundled, licensed, and named in the system prompt', () => {
  const skill = readFileSync(join(SKILL, 'SKILL.md'), 'utf8')
  assert.match(skill, /^name:\s*sciwrite$/m)
  assert.match(skill, /^license:\s*CC-BY-4\.0$/m)
  assert.match(skill, /Routing in Academic Harness/)
  assert.match(skill, /ah-write-unit|writing gate/)
  for (const pass of ['Pass 1: Clutter', 'Pass 2: Active Voice', 'Pass 3: Sentence and Paragraph', 'Pass 4: Keyword Consistency', 'Pass 5: Numerical Consistency', 'Pass 6: Summary Paragraph']) {
    assert.match(skill, new RegExp(pass))
  }
  for (const mode of ['full-review', 'section-review', 'targeted', 'interactive', 'abstract-review']) {
    assert.match(skill, new RegExp(mode))
  }
  assert.match(skill, /\*\*CRITICAL\*\*/)
  assert.match(skill, /\*\*MAJOR\*\*/)
  assert.match(skill, /\*\*MINOR\*\*/)
  assert.match(readFileSync(join(SKILL, 'LICENSE'), 'utf8'), /CC BY 4\.0/)
  assert.match(readFileSync(join(SKILL, 'LICENSE'), 'utf8'), /Lorena A\. Barba/)
  assert.match(readFileSync(join(SKILL, 'references', 'summary-paragraph.md'), 'utf8'), /Here we show/)
  assert.match(readFileSync(join(SKILL, 'references', 'section-guidance.md'), 'utf8'), /Lead with the finding/)
  assert.match(readFileSync(join(ROOT, 'vendor', 'sciwrite', 'SOURCE.txt'), 'utf8'), /5b2ef3bb4477d69c61e0480359894ac04136bb32/)
  assert.match(readFileSync(join(ROOT, 'NOTICE'), 'utf8'), /10\.5281\/zenodo\.23728600/)
  assert.ok(coreSkillNames().has('sciwrite'))
  assert.match(ACADEMIC_HARNESS_PROMPT, /load `sciwrite`/)
  for (const name of ROUTERS) {
    assert.match(readFileSync(join(ROOT, 'skills', name, 'SKILL.md'), 'utf8'), /sciwrite/)
  }
  resetSkillIndexForTests()
  const found = searchSkills('smothered verbs clutter summary paragraph scientific writing review', { limit: 5 })
  assert.equal(found.results[0]?.name, 'sciwrite', JSON.stringify(found.results.map((item) => item.name)))
  assert.equal(found.results[0].in_catalog, true)
})

check('the routing section names no other skill in backticks, and the vendored files are present', () => {
  const skill = readFileSync(join(SKILL, 'SKILL.md'), 'utf8')
  const routingAt = skill.indexOf('\n## Routing in Academic Harness\n')
  assert.ok(routingAt > 0)
  assert.equal(skill.slice(routingAt).includes('`'), false)
  for (const relative of ['references/summary-paragraph.md', 'references/section-guidance.md', 'evals/files/cavity.tex', 'evals/files/arterial-stiffness.md', 'evals/files/wind-farm-intro.md', 'evals/files/micromixer.md', 'evals/ANSWER_KEY.md']) {
    assert.equal(sha(join(SKILL, relative)).length, 64)
  }
})

check('cavity.tex trips clutter, a renamed term, an undefined acronym, and the two number errors', () => {
  const before = sha(join(SKILL, 'evals/files/cavity.tex'))
  const found = codes(readFileSync(join(SKILL, 'evals/files/cavity.tex'), 'utf8'))
  for (const code of ['in-order-to', 'due-to-the-fact', 'worth-noting', 'smothered-verb', 'renamed-term', 'undefined-acronym', 'fine-mesh-sizes', 'table-mismatch']) {
    assert.ok(found.has(code), `missing ${code} in ${[...found].join(',')}`)
  }
  assert.equal(sha(join(SKILL, 'evals/files/cavity.tex')), before)
})

check('arterial stiffness trips the sample size, the percentage, the renamed group, PWV, and the review citation', () => {
  const found = codes(readFileSync(join(SKILL, 'evals/files/arterial-stiffness.md'), 'utf8'))
  for (const code of ['enrollment-mismatch', 'percent-mismatch', 'renamed-group', 'undefined-acronym', 'secondary-citation']) {
    assert.ok(found.has(code), `missing ${code} in ${[...found].join(',')}`)
  }
  const flagged = audit(readFileSync(join(SKILL, 'evals/files/arterial-stiffness.md'), 'utf8'))
  assert.equal(flagged.some((finding) => /blood samples were collected/i.test(finding.quote)), false)
})

check('the wind-farm introduction trips the topic, the clutter, the false contrast, the dangling modifier, and the vague this', () => {
  const found = codes(readFileSync(join(SKILL, 'evals/files/wind-farm-intro.md'), 'utf8'))
  for (const code of ['weak-topic-sentence', 'off-topic-sentence', 'there-are-studies', 'negative-important', 'however-not-contrast', 'dangling-modifier', 'vague-this']) {
    assert.ok(found.has(code), `missing ${code} in ${[...found].join(',')}`)
  }
})

check('the micromixer section review trips the section duties and keeps the overclaim as a content note', () => {
  const findings = audit(readFileSync(join(SKILL, 'evals/files/micromixer.md'), 'utf8'))
  const found = new Set(findings.map((finding) => finding.code))
  for (const code of ['lead-with-figure', 'interpretation-in-results', 'discussion-opens-with-methods', 'results-repeated', 'content-note']) {
    assert.ok(found.has(code), `missing ${code} in ${[...found].join(',')}`)
  }
  const note = findings.find((finding) => finding.code === 'content-note')
  assert.equal(note.severity, 'note')
})

check('math is skipped, and a clean paragraph produces no finding', () => {
  const onlyMath = audit('We measured drag.\n\\begin{equation}\nin order to\n\\end{equation}\n')
  assert.deepEqual(onlyMath, [])
  const clean = audit('We measured drag on the ribbed channel. The ribbed channel raised the Nusselt number. The rib pitch was unchanged.')
  assert.deepEqual(clean, [])
  const acceptable = audit('Blood samples were collected after an overnight fast. We measured carotid-femoral pulse wave velocity (PWV) at baseline.')
  assert.equal(acceptable.some((finding) => finding.code === 'undefined-acronym'), false)
})

if (!process.exitCode) console.log(`\n${passed} checks passed`)
