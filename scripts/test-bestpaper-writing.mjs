#!/usr/bin/env node
/**
 * bestpaper-writing, vendored from gulucaptain/Best-Paper-Writing-Skill.
 *
 * The skill is in the core catalogue. Its stdlib checkers reject a boilerplate
 * abstract, accept a synthetic CVPR draft, and that draft compiles with the
 * shipped CVPR 2027 author kit. The draft is a fixture, not a real result.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ACADEMIC_HARNESS_PROMPT } from '../prompt.js'
import { resetSkillIndexForTests, searchSkills } from '../skill-index.js'
import { coreSkillNames } from '../skill-index.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SKILL = join(ROOT, 'skills', 'bestpaper-writing')
const scratch = mkdtempSync(join(process.env.AH_TEST_TMP || tmpdir(), 'ah-bestpaper-'))
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }))

let passed = 0
function check(label, fn) {
  try {
    fn()
    passed += 1
  } catch (error) {
    console.error(`FAIL  ${label}\n${error.stack || error.message}`)
    process.exitCode = 1
  }
}

function run(cmd, args, cwd) {
  const out = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 120_000 })
  return { status: out.status, stdout: out.stdout || '', stderr: out.stderr || '', error: out.error }
}

function python(args, cwd = scratch) {
  const out = run('python3', args, cwd)
  assert.equal(out.error, undefined, out.error && out.error.message)
  return out
}

const ABSTRACT = `\\begin{abstract}
Video tokenizers turn each frame into a grid of discrete codes so that a later model can predict the next frame from those codes alone. A full-frame encoder still pays for every tile, including tiles whose pixels match the previous frame exactly, because the encoder forgets the codes it already emitted for those tiles. We keep the previous codes in a tile cache and run the encoder only on tiles whose pixels differ from the cached frame, which leaves static regions on the codes they already have. On a synthetic mix of camera pans and static shots, the cache removes 41 percent of the encoded tokens, holds reconstruction PSNR within 0.3 dB of full encoding, and outperforms a motion-vector skip that copies a tile without reading its pixels.
\\end{abstract}
`

const INTRO = `\\section{Introduction}
\\label{sec:intro}

A video model that predicts the next frame from discrete codes needs a tokenizer that turns pixels into those codes before any prediction begins. The same tokenizer runs again at every frame, and the bill is the number of tiles it chooses to encode. In a static shot, or in a pan where large regions simply slide, most tiles are copies of tiles the encoder has already seen one frame earlier.

Frame-wise tokenizers such as a full-frame encoder still visit every tile on the grid. They produce a fresh code even when the pixels under that tile match the previous frame in every channel. The waste is easy to miss in a single-image benchmark, because every tile is new when the input is one photograph. On video the same encoder repeats work it finished one frame earlier, since nothing in its input tells it which codes are still valid for the next frame.

The encoder has no memory of the codes it wrote on the previous frame. A tile that is unchanged therefore looks like a tile that has never been seen, and the only available action is to encode it again from scratch. Motion vectors leave this gap open. A skip that copies the tile named by a vector can move a code onto the wrong pixels when the vector is off by a small shift, and the copy never checks the pixels it claims to reuse.

We store the previous frame's codes in a tile cache keyed by tile position in the frame. For the next frame we compare each tile with the cached frame and encode it only when the pixels differ from that cache. Tiles that match keep the cached code, so the tokenizer spends its compute on the tiles that actually changed between the two frames. Figure~\\ref{fig:cache} shows the cache sitting in front of the encoder, with the pixel test as the only gate. The rule is local to each tile, which means a pan can refresh the tiles that entered the frame and leave the rest on their cached codes.

The closest skip copies a tile along a motion vector and skips any pixel read after that copy. The cache differs in the test it applies, since a tile is reused only when its pixels match the cached frame, so a bad vector cannot silently move a code onto new content. The vector method is the natural way to avoid another encode, and it fails in the open when the vector and the pixels disagree with each other.

On a synthetic mix of camera pans and static shots, the cache removes 41 percent of the encoded tokens and holds reconstruction PSNR within 0.3 dB of encoding every tile on the grid. The same run outperforms the motion-vector skip on that mix by keeping the 41 percent reduction, because the pixel test refuses copies the vector would have accepted. The result is a smaller token grid for the predictor, with reconstruction that stays close to the full encoder on this mix.

\\begin{figure}[t]
\\centering
\\fbox{\\parbox{0.92\\linewidth}{\\centering Previous codes stay in the cache. The encoder runs only when a tile's pixels differ from the cached frame.}}
\\caption{Unchanged tiles keep the code that the cache stored for that tile on the previous frame. The cache sits in front of the encoder and admits a tile only when its pixels differ from the stored frame.}
\\label{fig:cache}
\\end{figure}
`

const METHOD = `\\section{Tile cache}
\\label{sec:method}

The cache stores one code per tile from the previous frame. At the next frame, each tile is compared with the stored frame. A tile whose pixels differ is passed to the encoder, and a tile whose pixels match keeps the stored code. The comparison itself is a per-tile equality test on the pixels. The loss that would train the encoder jointly with the cache is \\TODO{loss}.
`

const EXPERIMENTS = `\\section{Experiments}
\\label{sec:exp}

We measure encoded tokens and reconstruction PSNR on a synthetic mix of camera pans and static shots. The full encoder is the baseline that tokenizes every tile. The motion-vector skip is the second baseline.

\\begin{table}[t]
\\centering
\\caption{Encoded tokens and reconstruction PSNR on the synthetic mix of pans and static shots.}
\\label{tab:tokens}
\\begin{tabular}{lcc}
\\toprule
Method & Tokens & PSNR \\\\
\\midrule
Full encoder & 100 & 32.0 \\\\
Motion-vector skip & \\TODO{number} & \\TODO{number} \\\\
Tile cache & 59 & 31.7 \\\\
\\bottomrule
\\end{tabular}
\\end{table}

Table~\\ref{tab:tokens} records the token count for the tile cache. The cache uses 59 tokens where the full encoder uses 100, which matches the 41 percent reduction in the introduction.
`

check('the skill is bundled, licensed, and named in the system prompt', () => {
  const skill = readFileSync(join(SKILL, 'SKILL.md'), 'utf8')
  assert.match(skill, /^name:\s*bestpaper-writing$/m)
  assert.match(skill, /^license:\s*CC-BY-4\.0$/m)
  assert.match(skill, /Routing in Academic Harness/)
  assert.match(readFileSync(join(SKILL, 'LICENSE'), 'utf8'), /CC BY 4\.0/)
  assert.ok(coreSkillNames().has('bestpaper-writing'))
  assert.match(ACADEMIC_HARNESS_PROMPT, /load `bestpaper-writing`/)
  for (const name of ['paper-writer', 'intro-drafter', 'figure-designer', 'academic-harness', 'ah-write-unit']) {
    assert.match(readFileSync(join(ROOT, 'skills', name, 'SKILL.md'), 'utf8'), /bestpaper-writing/)
  }
  resetSkillIndexForTests()
  const found = searchSkills('CVPR award paper abstract introduction', { limit: 5 })
  assert.equal(found.results[0]?.name, 'bestpaper-writing')
  assert.equal(found.results[0].in_catalog, true)
})

check('intake brief fails closed, then lists the author fields', () => {
  const script = join(SKILL, 'scripts', 'intake_to_brief.py')
  const missing = join(scratch, 'missing.json')
  writeFileSync(missing, JSON.stringify({ schema: 'bestpaper-intake/v1', meta: {}, required: {} }))
  const denied = python([script, missing])
  assert.equal(denied.status, 2, denied.stdout + denied.stderr)
  const intake = {
    schema: 'bestpaper-intake/v1',
    meta: {
      working_name: 'Tile Cache',
      venue: 'CVPR 2027',
      one_line: 'A cache of the previous frame tokens lets a video tokenizer skip unchanged tiles.',
      sections: ['Title', 'Abstract', 'Introduction', 'Method', 'Experiments'],
    },
    required: {
      task: 'Tokenize a video so a later model can predict frames from discrete codes.',
      failure: 'Full-frame tokenizers re-encode tiles whose pixels match the previous frame.',
      failure_reason: 'The encoder has no memory of the codes it already emitted.',
      prior_best: 'A full-frame tokenizer encodes every tile of every frame.',
      insight: 'An unchanged tile already has a correct code in the previous frame.',
      method: [{ name: 'Tile cache', mechanism: 'Store the last frame codes and encode a tile only when its pixels differ.' }],
      closest: [{ name: 'Motion-vector skip', difference: 'It copies a tile from a motion vector and does not read the pixels.', diff_type: 'mechanism' }],
      results: [{ benchmark: 'synthetic pan and static mix', metric: 'encoded tokens', dir: 'down', baseline: 'full encoding', ours: '41 percent fewer tokens', where: 'PSNR within 0.3 dB' }],
    },
  }
  const file = join(scratch, 'intake.json')
  const brief = join(scratch, 'brief.md')
  writeFileSync(file, JSON.stringify(intake))
  const ok = python([script, file, '--out', brief])
  assert.equal(ok.status, 0, ok.stdout + ok.stderr)
  const text = readFileSync(brief, 'utf8')
  assert.match(text, /Tile Cache/)
  assert.match(text, /41 percent fewer tokens/)
  assert.match(text, /Motion-vector skip/)
})

check('the draft checker flags boilerplate and accepts the fixture', () => {
  const script = join(SKILL, 'scripts', 'check_draft.py')
  const bad = join(scratch, 'bad.md')
  writeFileSync(bad, '# Abstract\n\nExtensive experiments demonstrate the effectiveness of our method on ImageNet.\n')
  const flagged = python([script, bad])
  assert.equal(flagged.status, 1, flagged.stdout)
  assert.match(flagged.stdout, /ERROR/)
  assert.match(flagged.stdout, /boilerplate claim/)
  const paper = join(scratch, 'fixture')
  writeFileSync(join(scratch, 'abs.tex'), ABSTRACT)
  writeFileSync(join(scratch, 'intro.tex'), INTRO)
  const good = python([script, join(scratch, 'abs.tex'), join(scratch, 'intro.tex'), '--max-words', '60'])
  assert.equal(good.status, 0, good.stdout)
  assert.match(good.stdout, /0 error\(s\), 0 warning\(s\)/)
  const metrics = python([join(SKILL, 'scripts', 'style_metrics.py'), join(scratch, 'abs.tex')])
  assert.equal(metrics.status, 0, metrics.stdout + metrics.stderr)
  assert.match(metrics.stdout, /corpus p10/)
  const exemplars = python([join(SKILL, 'scripts', 'find_exemplars.py'), '--para', 'list'])
  assert.equal(exemplars.status, 0, exemplars.stderr)
  assert.match(exemplars.stdout, /\w/)
  void paper
})

check('a copied CVPR kit compiles the fixture with zero figure errors', () => {
  const paper = join(scratch, 'paper')
  cpSync(join(SKILL, 'template', 'CVPR2027'), paper, { recursive: true })
  const shipped = readFileSync(join(SKILL, 'template', 'CVPR2027', 'main.tex'), 'utf8')
  assert.match(shipped, /Author Guidelines/)
  writeFileSync(join(paper, 'sec', '0_abstract.tex'), ABSTRACT)
  writeFileSync(join(paper, 'sec', '1_intro.tex'), INTRO)
  writeFileSync(join(paper, 'sec', '3_method.tex'), METHOD)
  writeFileSync(join(paper, 'sec', '4_experiments.tex'), EXPERIMENTS)
  const mainPath = join(paper, 'main.tex')
  let main = readFileSync(mainPath, 'utf8')
  main = main.replace('\\title{\\LaTeX\\ Author Guidelines for \\confName~Proceedings}', '\\title{Tile Cache: Encode Only the Tiles That Moved}')
  main = main.replace('\\input{fig/teaser}\n', '')
  main = main.replace('\\input{sec/2_formatting}\n', '')
  main = main.replace('\\input{sec/3_finalcopy}\n', '\\input{sec/3_method}\n\\input{sec/4_experiments}\n')
  writeFileSync(mainPath, main)
  assert.match(readFileSync(join(SKILL, 'template', 'CVPR2027', 'main.tex'), 'utf8'), /2_formatting/, 'the shipped kit stays untouched')
  const draft = python([join(SKILL, 'scripts', 'check_draft.py'), join(paper, 'sec', '0_abstract.tex'), join(paper, 'sec', '1_intro.tex'), join(paper, 'sec', '3_method.tex'), join(paper, 'sec', '4_experiments.tex')])
  assert.equal(draft.status, 0, draft.stdout)
  assert.match(draft.stdout, /0 error\(s\)/)
  assert.match(draft.stdout, /TODO placeholder/)
  const figures = python([join(SKILL, 'scripts', 'check_figures.py'), mainPath])
  assert.equal(figures.status, 0, figures.stdout)
  assert.match(figures.stdout, /0 error\(s\), 0 warning\(s\)/)
  const report = [
    '# Author report',
    '',
    '- Claim: a tile cache skips unchanged tiles and removes 41 percent of encoded tokens on the synthetic mix.',
    '- Tension: obvious-fix-too-costly. A motion vector is the obvious skip, and it can move a code onto the wrong pixels.',
    '- Insight: an unchanged tile already has a correct code in the previous frame.',
    '- Handle: tile cache.',
    '- Closest work: motion-vector skip, which copies a tile and does not read its pixels.',
    '- Route: method improvement. Abstract arc is setting, gap, method, result.',
    '- Checker: abstract and introduction have 0 errors and 0 warnings. The abstract mean sentence is heavier than 75 percent of award papers because the result sentence carries the number and the comparison together. The introduction uses fewer logical connectors than 90 percent of award papers. Both notes are kept so the short result sentence and the cause sentence stay intact.',
    '- TODO: the joint training loss, and the motion-vector skip cells in the token table.',
    '- Limitations notes: the mix is synthetic, and a real codec trace is not in this fixture.',
    '- Figure plan: Figure 1 is the cache gate. The box is a schematic of the stated mechanism, not a result plot.',
    '',
  ].join('\n')
  writeFileSync(join(paper, 'report.md'), report)
  assert.match(readFileSync(join(paper, 'report.md'), 'utf8'), /TODO: the joint training loss/)
  const first = run('pdflatex', ['-interaction=nonstopmode', '-halt-on-error', 'main.tex'], paper)
  assert.equal(first.status, 0, (first.error && first.error.message) || first.stdout.slice(-2000))
  const second = run('pdflatex', ['-interaction=nonstopmode', '-halt-on-error', 'main.tex'], paper)
  assert.equal(second.status, 0, (second.error && second.error.message) || second.stdout.slice(-2000))
  const info = run('pdfinfo', [join(paper, 'main.pdf')])
  assert.equal(info.status, 0, info.stderr)
  assert.match(info.stdout, /Pages:\s+[1-9]/)
})

if (process.exitCode) console.error('bestpaper-writing: FAILED')
else console.log(`bestpaper-writing: ${passed} checks passed`)
