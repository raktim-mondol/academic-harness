/**
 * SSH transport for a machine the user already administers.
 *
 * Runpod and Vast.ai use ssh-client.js: an ephemeral key, a per-run known_hosts
 * file, and accept-new, because those hosts did not exist before the call.
 * This module never takes a key path. It runs the user's ssh, so ~/.ssh/config,
 * the agent, and known_hosts decide identity and host keys. A password or MFA
 * prompt, when the server offers one, is shown on the controlling terminal.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

const MAX_CAPTURE_BYTES = 256 * 1024
const USER_RE = /^[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,63})$/
const HOST_RE = /^(?:[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,253})|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:.]+\])$/

export class SshUserError extends Error {
  constructor(message, kind, extra = {}) {
    super(message)
    this.name = 'SshUserError'
    this.kind = kind
    Object.assign(this, extra)
  }
}

function appendCapped(buffer, chunk) {
  const next = buffer + chunk
  return next.length > MAX_CAPTURE_BYTES ? next.slice(-MAX_CAPTURE_BYTES) : next
}

export function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`
}

/** Accept a config alias or user@host. Refuse options, wildcards, and shell metacharacters. */
export function parseSshDestination(raw) {
  if (typeof raw !== 'string') throw new SshUserError('host must be a string', 'invalid_host')
  const dest = raw.trim()
  if (!dest || dest.length > 253) throw new SshUserError('host is empty or too long', 'invalid_host')
  if (dest.startsWith('-') || /[\s\u0000'"\\$`;&|<>*?(){}!]/.test(dest)) {
    throw new SshUserError(`refusing SSH destination ${JSON.stringify(raw)}`, 'invalid_host')
  }
  const at = dest.lastIndexOf('@')
  const user = at === -1 ? null : dest.slice(0, at)
  const host = at === -1 ? dest : dest.slice(at + 1)
  if (user != null && !USER_RE.test(user)) throw new SshUserError(`refusing SSH user in ${JSON.stringify(dest)}`, 'invalid_host')
  if (!HOST_RE.test(host)) throw new SshUserError(`refusing SSH host ${JSON.stringify(dest)}`, 'invalid_host')
  return dest
}

export function classifySshFailure(stderr = '') {
  const text = String(stderr)
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(text)) return { kind: 'host_key_changed', canPrompt: false }
  if (/no matching host key type|Unable to negotiate|no matching key exchange method|no matching MAC|Their offer:/i.test(text)) {
    return { kind: 'ssh_compat', canPrompt: false }
  }
  if (/authenticity of host|Host key verification failed|host key is known for/i.test(text)) {
    return { kind: 'host_key_unknown', canPrompt: true }
  }
  const methods = text.match(/Permission denied \(([^)]+)\)/i)
  if (methods) {
    const offered = methods[1].toLowerCase()
    return { kind: 'auth', canPrompt: /password|keyboard-interactive|challenge/.test(offered) }
  }
  if (/Too many authentication failures|Authentication failed/i.test(text)) return { kind: 'auth', canPrompt: true }
  if (/Permission denied/i.test(text)) return { kind: 'auth', canPrompt: false }
  if (/Connection refused|Connection timed out|Connection reset|No route to host|Could not resolve|Name or service not known|Network is unreachable|Operation timed out/i.test(text)) {
    return { kind: 'connect', canPrompt: false }
  }
  return { kind: 'failure', canPrompt: false }
}

export function isMuxFailure(stderr = '') {
  return /mux_client|muxserver|ControlSocket|Control socket|administratively prohibited|Session open refused by peer/i.test(String(stderr))
}

function configHost(dest) {
  const at = dest.lastIndexOf('@')
  return at === -1 ? dest : dest.slice(at + 1)
}

export function hostKeyChangedAdvice(dest, detail) {
  return `${detail}\nThe host key for ${dest} does not match known_hosts. Shared login names such as UNSW Katana, NCI Gadi, and Pawsey Setonix point at several machines, so a later connection can see a different key. Confirm the fingerprint with that cluster's own instructions, update ~/.ssh/known_hosts for this host, and retry. This run will not replace a changed key.`
}

export function sshCompatAdvice(dest, detail) {
  const host = configHost(dest)
  return `${detail}\n${dest} offered an SSH algorithm this client refused. Old login nodes, including University of Sydney Artemis at hpc.sydney.edu.au, often still offer ssh-rsa. Add this for that host only in ~/.ssh/config, then retry:\n\nHost ${host}\n  HostKeyAlgorithms +ssh-rsa\n  PubkeyAcceptedAlgorithms +ssh-rsa\n\nLeave every other host unchanged.`
}

export function reachAdvice(dest, detail) {
  return `${detail}\nCould not reach ${dest}. If this is a campus cluster, connect its VPN first. UNSW Katana (katana.restech.unsw.edu.au) and University of Sydney Artemis (hpc.sydney.edu.au) accept SSH from the campus network or VPN. NCI Gadi (gadi.nci.org.au) is on the public internet. University of Sydney Apollo is the web console at https://gpu.sydney.edu.au/ and has no SSH destination.`
}

export function masterArgs(dest, controlPath, batch, { hold = false } = {}) {
  const args = [
    '-o', `ControlPath=${controlPath}`,
    '-o', 'ControlMaster=yes',
    '-o', 'ControlPersist=600',
    '-o', `BatchMode=${batch ? 'yes' : 'no'}`,
    '-o', 'ConnectTimeout=20',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
    '-f',
  ]
  if (!hold) args.push('-N')
  args.push(dest)
  if (hold) args.push('sleep', '600')
  return args
}

export function sessionArgs(controlPath) {
  return [
    '-o', `ControlPath=${controlPath}`,
    '-o', 'ControlMaster=no',
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=20',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
  ]
}

export function directArgs() {
  return [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=20',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
  ]
}

function sshPrefix(session) {
  return session.controlPath ? sessionArgs(session.controlPath) : directArgs()
}

export function newRunId() {
  return `ah-${randomBytes(4).toString('hex')}`
}

const RUN_ID_RE = /^ah-[a-f0-9]{8}$/
const REMOTE_CHARS = /^[A-Za-z0-9._/-]+$/

function assertRunId(runId) {
  if (!RUN_ID_RE.test(runId)) throw new SshUserError('refusing to touch an unexpected remote path', 'invalid_path')
}

/** A scratch or project parent. Null means the remote home directory. */
export function parseRemoteRoot(raw) {
  if (raw == null || raw === '') return null
  if (typeof raw !== 'string') throw new SshUserError('remote_root must be a string', 'invalid_path')
  const text = raw.trim().replace(/\/+$/, '')
  if (!text || text.length > 256 || text.includes('..') || /[\s\u0000'"\\$`;&|<>*?(){}!]/.test(text)) {
    throw new SshUserError(`refusing remote_root ${JSON.stringify(raw)}`, 'invalid_path')
  }
  if (text === '~' || text.startsWith('~/')) {
    const rest = text === '~' ? '' : text.slice(2)
    if (rest && !REMOTE_CHARS.test(rest)) throw new SshUserError(`refusing remote_root ${JSON.stringify(raw)}`, 'invalid_path')
    return { kind: 'home', rest }
  }
  if (!text.startsWith('/') || !REMOTE_CHARS.test(text.slice(1))) {
    throw new SshUserError(`refusing remote_root ${JSON.stringify(raw)}`, 'invalid_path')
  }
  return { kind: 'abs', path: text }
}

/** Logical remote directory for one run. Home-relative paths have no leading slash. */
export function remoteRunLogical(runId, root = null) {
  assertRunId(runId)
  if (!root) return `.academic-harness/runs/${runId}`
  if (root.kind === 'home') return `${root.rest ? `${root.rest}/` : ''}academic-harness/${runId}`
  return `${root.path}/academic-harness/${runId}`
}

/** Home-relative directory for one run. The id is checked so cleanup cannot escape it. */
export function remoteRunRelative(runId) {
  return remoteRunLogical(runId, null)
}

function assertLogical(logical) {
  if (typeof logical !== 'string' || !logical || logical.includes('..') || logical.includes('//') || logical.endsWith('/')) {
    throw new SshUserError('refusing remote path', 'invalid_path')
  }
  const body = logical.startsWith('/') ? logical.slice(1) : logical
  if (!body || !REMOTE_CHARS.test(body)) throw new SshUserError('refusing remote path', 'invalid_path')
}

/** A shell word for a logical path. Home-relative paths expand $HOME on the remote. */
export function shellPath(logical) {
  assertLogical(logical)
  if (logical.startsWith('/')) return shellQuote(logical)
  return `"$HOME/${logical}"`
}

export function displayRemote(logical) {
  return logical.startsWith('/') ? logical : `~/${logical}`
}

function openControllingTty() {
  try {
    return fs.openSync('/dev/tty', 'r+')
  } catch {
    return null
  }
}

function runSsh(args, opts) {
  return new Promise((resolve, reject) => {
    let settled = false
    let child = null
    let stdout = ''
    let stderr = ''
    let ttyClosed = false
    let timer = null
    const ttyFd = opts.ttyFd ?? null
    const closeTty = () => {
      if (ttyFd == null || ttyClosed) return
      ttyClosed = true
      try { fs.closeSync(ttyFd) } catch { /* already closed */ }
    }
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      closeTty()
      fn(value)
    }
    const onAbort = () => {
      child?.kill('SIGTERM')
      finish(reject, new SshUserError('Aborted', 'aborted'))
    }
    if (opts.signal?.aborted) {
      finish(reject, new SshUserError('Aborted', 'aborted'))
      return
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      child?.kill('SIGTERM')
      finish(reject, new SshUserError(`SSH timed out after ${opts.timeoutMs}ms`, 'timeout'))
    }, opts.timeoutMs)

    if (ttyFd != null && opts.banner) {
      try { fs.writeSync(ttyFd, opts.banner) } catch { /* the server prompt still appears */ }
    }
    child = spawn('ssh', args, ttyFd != null
      ? { stdio: [ttyFd, ttyFd, ttyFd] }
      : { stdio: ['ignore', 'pipe', 'pipe'] })
    child.on('spawn', closeTty)
    if (ttyFd == null) {
      child.stdout?.on('data', (c) => { stdout = appendCapped(stdout, c.toString('utf8')) })
      child.stderr?.on('data', (c) => { stderr = appendCapped(stderr, c.toString('utf8')) })
    }
    child.on('error', (err) => {
      if (err?.code === 'ENOENT') finish(reject, new SshUserError('ssh was not found on PATH. Install OpenSSH client tools and retry.', 'missing_binary'))
      else finish(reject, err)
    })
    child.on('close', (code) => {
      if (opts.allowRemoteStatus && code !== 255 && code !== null) {
        finish(resolve, { exitCode: code ?? 1, stdout, stderr })
        return
      }
      if (code === 0) {
        finish(resolve, { exitCode: 0, stdout, stderr })
        return
      }
      const failure = classifySshFailure(stderr)
      if (opts.allowRemoteStatus && code === 255 && failure.kind === 'failure') {
        finish(resolve, { exitCode: 255, stdout, stderr })
        return
      }
      const message = (stderr || stdout || `ssh exited ${code ?? 'unknown'}`).trim()
      finish(reject, new SshUserError(message, failure.kind, { canPrompt: failure.canPrompt, exitCode: code, stdout, stderr }))
    })
  })
}

function waitForSocket(controlPath, signal, timeoutMs = 5000) {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (signal?.aborted) {
        reject(new SshUserError('Aborted', 'aborted'))
        return
      }
      try {
        if (fs.statSync(controlPath).isSocket()) {
          resolve()
          return
        }
      } catch { /* not there yet */ }
      if (Date.now() - start >= timeoutMs) {
        reject(new SshUserError('SSH control socket did not appear', 'failure'))
        return
      }
      setTimeout(tick, 50)
    }
    tick()
  })
}

async function dropConnection(controlPath, dest, dir) {
  try {
    await runSsh([...sessionArgs(controlPath), '-O', 'exit', dest], { timeoutMs: 5_000 })
  } catch { /* no master, or it already exited */ }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
}

function noTerminalAdvice(dest, kind) {
  if (kind === 'host_key_unknown') {
    return `${dest} is not in known_hosts yet, and this session has no terminal to show the fingerprint. Run ssh ${dest} in your terminal, confirm the fingerprint, then retry.`
  }
  return `${dest} asked for a password or MFA, and this session has no terminal. Run ssh ${dest} in your terminal, then retry.`
}

async function tryMaster(parsed, controlPath, { signal, batch, tty = null, banner = null, hold = false }) {
  try { fs.rmSync(controlPath, { force: true }) } catch { /* no leftover socket */ }
  await runSsh(masterArgs(parsed, controlPath, batch, { hold }), {
    signal,
    timeoutMs: batch ? 25_000 : 180_000,
    ttyFd: tty,
    banner,
  })
  await waitForSocket(controlPath, signal)
}

function muxError(error) {
  return isMuxFailure(error?.message) || isMuxFailure(error?.stderr)
}

/** Open one connection. Keys first. A new host fingerprint, password, or MFA uses the terminal. */
export async function connectUserHost(dest, { signal } = {}) {
  const parsed = parseSshDestination(dest)
  const dir = fs.mkdtempSync(path.join('/tmp', 'ah-ssh-'))
  fs.chmodSync(dir, 0o700)
  const controlPath = path.join(dir, 'cm')
  const ready = (auth) => ({ dest: parsed, controlPath, dir, auth, direct: false })

  let firstError
  try {
    await tryMaster(parsed, controlPath, { signal, batch: true })
    return ready('key')
  } catch (error) {
    firstError = error
  }

  if (firstError?.kind === 'host_key_changed') {
    await dropConnection(controlPath, parsed, dir)
    throw new SshUserError(hostKeyChangedAdvice(parsed, firstError.message), 'host_key_changed')
  }
  if (firstError?.kind === 'ssh_compat') {
    await dropConnection(controlPath, parsed, dir)
    throw new SshUserError(sshCompatAdvice(parsed, firstError.message), 'ssh_compat')
  }

  const askPerson = (firstError?.kind === 'auth' && firstError.canPrompt) || firstError?.kind === 'host_key_unknown'
  if (askPerson) {
    const tty = openControllingTty()
    if (tty == null) {
      await dropConnection(controlPath, parsed, dir)
      throw new SshUserError(noTerminalAdvice(parsed, firstError.kind), firstError.kind === 'host_key_unknown' ? 'host_key_unknown' : 'auth')
    }
    const banner = firstError.kind === 'host_key_unknown'
      ? `academic-harness: ${parsed} is a new host. Confirm its fingerprint in this terminal, then finish any password or MFA prompt.\n`
      : `academic-harness: ${parsed} is asking for a password or MFA. Finish it in this terminal.\n`
    try {
      await tryMaster(parsed, controlPath, { signal, batch: false, tty, banner })
      return ready('terminal')
    } catch (interactiveError) {
      if (interactiveError?.kind === 'aborted' || interactiveError?.kind === 'timeout') {
        await dropConnection(controlPath, parsed, dir)
        throw interactiveError
      }
      if (interactiveError?.kind === 'host_key_changed') {
        await dropConnection(controlPath, parsed, dir)
        throw new SshUserError(hostKeyChangedAdvice(parsed, interactiveError.message), 'host_key_changed')
      }
      if (interactiveError?.kind === 'ssh_compat') {
        await dropConnection(controlPath, parsed, dir)
        throw new SshUserError(sshCompatAdvice(parsed, interactiveError.message), 'ssh_compat')
      }
      if (!muxError(interactiveError)) {
        await dropConnection(controlPath, parsed, dir)
        throw new SshUserError(`Signing in to ${parsed} from your terminal did not succeed.`, 'auth')
      }
      const tty2 = openControllingTty()
      if (tty2 == null) {
        await dropConnection(controlPath, parsed, dir)
        throw new SshUserError(noTerminalAdvice(parsed, 'auth'), 'auth')
      }
      try {
        await tryMaster(parsed, controlPath, {
          signal,
          batch: false,
          tty: tty2,
          hold: true,
          banner: `academic-harness: ${parsed} needs another sign-in prompt. Finish it in this terminal.\n`,
        })
        return ready('terminal')
      } catch (holdError) {
        await dropConnection(controlPath, parsed, dir)
        if (holdError?.kind === 'aborted' || holdError?.kind === 'timeout') throw holdError
        throw new SshUserError(`Signing in to ${parsed} from your terminal did not succeed.`, 'auth')
      }
    }
  }

  if (muxError(firstError)) {
    try {
      await tryMaster(parsed, controlPath, { signal, batch: true, hold: true })
      return ready('key')
    } catch (holdError) {
      if (muxError(holdError) && !['auth', 'host_key_changed', 'ssh_compat', 'connect', 'timeout', 'aborted'].includes(holdError?.kind)) {
        try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
        return { dest: parsed, controlPath: null, dir: null, auth: 'key', direct: true }
      }
      await dropConnection(controlPath, parsed, dir)
      if (holdError?.kind === 'connect' || holdError?.kind === 'timeout') {
        throw new SshUserError(reachAdvice(parsed, holdError.message), holdError.kind)
      }
      throw holdError
    }
  }

  await dropConnection(controlPath, parsed, dir)
  if (firstError?.kind === 'auth') {
    throw new SshUserError(
      `${firstError.message}\n${parsed} rejected key login and did not offer a password or MFA prompt. Check ~/.ssh/config and that ssh-agent has the key.`,
      'auth',
    )
  }
  if (firstError?.kind === 'connect' || firstError?.kind === 'timeout') {
    throw new SshUserError(reachAdvice(parsed, firstError.message), firstError.kind)
  }
  throw firstError
}

export async function closeUserHost(session) {
  if (!session) return
  if (session.controlPath) {
    try {
      await runSsh([...sessionArgs(session.controlPath), '-O', 'exit', session.dest], { timeoutMs: 10_000 })
    } catch { /* the master may already be gone */ }
  }
  if (session.dir) {
    try { fs.rmSync(session.dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
}

export function execRemote(session, command, { signal, timeoutMs = 600_000 } = {}) {
  return runSsh([...sshPrefix(session), session.dest, command], { signal, timeoutMs, allowRemoteStatus: true })
}

function logicalDirname(logical) {
  const slash = logical.lastIndexOf('/')
  if (slash <= 0) return logical.startsWith('/') ? '/' : '.'
  return logical.slice(0, slash)
}

function pipeTar(session, direction, localPath, remoteLogical, signal, timeoutMs) {
  const parent = path.dirname(localPath)
  const base = path.basename(localPath)
  const remoteParent = logicalDirname(remoteLogical)
  const remoteBase = path.posix.basename(remoteLogical)
  const parentExpr = remoteParent === '/' ? "'/'" : remoteParent === '.' ? '"$HOME"' : shellPath(remoteParent)
  const quotedBase = shellQuote(remoteBase)
  return new Promise((resolve, reject) => {
    const sshArgs = [...sshPrefix(session), session.dest]
    const upload = direction === 'upload'
    const local = upload
      ? spawn('tar', ['czf', '-', '-C', parent, base], { stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn('tar', ['xzf', '-', '-C', parent], { stdio: ['pipe', 'pipe', 'pipe'] })
    const remoteCmd = upload
      ? `mkdir -p ${parentExpr} && tar xzf - -C ${parentExpr}`
      : `tar czf - -C ${parentExpr} ${quotedBase}`
    const remote = spawn('ssh', [...sshArgs, remoteCmd], {
      stdio: upload ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
    })
    if (upload) local.stdout.pipe(remote.stdin)
    else remote.stdout.pipe(local.stdin)
    let err = ''
    let localCode = null
    let remoteCode = null
    let settled = false
    const kill = () => {
      local.kill('SIGTERM')
      remote.kill('SIGTERM')
    }
    const timer = setTimeout(() => finish(new SshUserError(`transfer timed out after ${timeoutMs}ms`, 'timeout')), timeoutMs)
    const onAbort = () => finish(new SshUserError('Aborted', 'aborted'))
    function finish(error) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (error) {
        kill()
        reject(error)
        return
      }
      if (localCode === 0 && remoteCode === 0) resolve()
      else reject(new SshUserError(`transfer failed (tar ${localCode}, ssh ${remoteCode}): ${err.trim()}`, 'failure'))
    }
    local.stderr?.on('data', (c) => { err = appendCapped(err, c.toString('utf8')) })
    remote.stderr?.on('data', (c) => { err = appendCapped(err, c.toString('utf8')) })
    signal?.addEventListener('abort', onAbort, { once: true })
    local.on('close', (code) => { localCode = code; if (remoteCode !== null) finish() })
    remote.on('close', (code) => { remoteCode = code; if (localCode !== null) finish() })
    local.on('error', (e) => finish(e))
    remote.on('error', (e) => finish(e.code === 'ENOENT'
      ? new SshUserError('tar or ssh was not found on PATH. Install tar and OpenSSH client tools and retry.', 'missing_binary')
      : e))
  })
}

export function tarUpload(session, localPath, remotePath, signal, timeoutMs = 30 * 60 * 1000) {
  return pipeTar(session, 'upload', localPath, remotePath, signal, timeoutMs)
}

/**
 * Replace localPath only after both tar processes exit 0.
 * A failed transfer leaves the previous local file in place.
 */
export async function tarDownload(session, remotePath, localPath, signal, timeoutMs = 30 * 60 * 1000) {
  const localParent = path.dirname(localPath)
  fs.mkdirSync(localParent, { recursive: true })
  const tmp = fs.mkdtempSync(path.join('/tmp', 'ah-ssh-tar-'))
  const base = path.posix.basename(remotePath)
  try {
    await pipeTar(session, 'download', path.join(tmp, base), remotePath, signal, timeoutMs)
    fs.rmSync(localPath, { recursive: true, force: true })
    fs.renameSync(path.join(tmp, base), localPath)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
