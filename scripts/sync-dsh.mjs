#!/usr/bin/env node
/**
 * Keep the global `dsh` CLI on the newest published release, then align each
 * profile's companion plugins to that same version.
 *
 * npm's `latest` and `next` tags can lag a prerelease. The choice is the
 * greatest version among `latest`, `next`, and `alpha`. A failed registry
 * read leaves an already installed CLI in place.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const TAGS = ['latest', 'next', 'alpha']
const COMPANIONS = [
  '@deepseek-ai/dsh-hook-protocol',
  '@deepseek-ai/dsh-hooks-claude-code',
  '@deepseek-ai/dsh-subagent-claude-code',
  '@deepseek-ai/dsh-tool-subagent',
  '@deepseek-ai/dsh-working-directory',
]

function npm(args) {
  return spawnSync('npm', args, { encoding: 'utf8' })
}

function view(spec) {
  const result = npm(['view', spec, 'version'])
  if (result.status !== 0) return null
  return result.stdout.trim().split('\n').filter(Boolean).pop() || null
}

/** [major, minor, patch, channel, channelNumber]. A release outranks rc, beta, and alpha. */
export function rank(version) {
  const [core, pre = ''] = String(version).split('-')
  const nums = core.split('.').map((part) => Number(part))
  if (nums.length < 3 || nums.some((n) => !Number.isInteger(n))) return null
  const kind = pre === '' ? 3 : pre.startsWith('rc.') ? 2 : pre.startsWith('beta.') ? 1 : pre.startsWith('alpha.') ? 0 : -1
  const n = pre === '' ? 0 : Number(pre.split('.')[1])
  if (kind < 0 || !Number.isInteger(n)) return null
  return [...nums.slice(0, 3), kind, n]
}

/** Positive when `a` is newer than `b`. */
export function newer(a, b) {
  const left = rank(a)
  const right = rank(b)
  if (!left || !right) return 0
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1
  }
  return 0
}

export function newest(versions) {
  return versions.filter(Boolean).reduce((best, version) => (!best || newer(version, best) > 0 ? version : best), null)
}

function installed() {
  const result = spawnSync('dsh', ['--version'], { encoding: 'utf8' })
  if (result.status !== 0) return null
  return result.stdout.trim() || null
}

function installCli(version) {
  const result = npm(['install', '-g', `@deepseek-ai/dsh@${version}`])
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || '')
    return false
  }
  return true
}

function alignProfiles(version) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const root = join(home, 'profiles')
  if (!existsSync(root)) return
  for (const name of readdirSync(root)) {
    const pkgPath = join(root, name, 'package.json')
    if (!existsSync(pkgPath)) continue
    let pkg
    try { pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) } catch { continue }
    const deps = pkg.dependencies || {}
    const stale = COMPANIONS.filter((dep) => Object.hasOwn(deps, dep) && deps[dep] !== version)
    if (stale.length === 0) continue
    process.stderr.write(`dsh-sync: ${name} companion plugins -> ${version}\n`)
    const result = spawnSync('dsh', ['plugin', '--profile', name, 'add', ...stale.map((dep) => `${dep}@${version}`)], { encoding: 'utf8' })
    if (result.status !== 0) process.stderr.write(result.stderr || result.stdout || `dsh plugin add failed for ${name}\n`)
  }
}

export function syncDsh() {
  const want = newest(TAGS.map((tag) => view(`@deepseek-ai/dsh@${tag}`)))
  const have = installed()
  if (!want) {
    process.stderr.write(have
      ? 'dsh-sync: could not read npm dist-tags; keeping the installed CLI\n'
      : 'dsh-sync: could not read npm dist-tags and dsh is not installed\n')
    return have ? 0 : 1
  }
  if (have !== want) {
    process.stderr.write(`dsh-sync: updating dsh ${have || '(not installed)'} -> ${want}\n`)
    if (!installCli(want) && !installed()) return 1
  }
  alignProfiles(installed() || want)
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(syncDsh())
}
