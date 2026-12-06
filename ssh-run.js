import { existsSync } from 'node:fs'
import { posix } from 'node:path'
import { defineTool } from 'ah-dsh-tools'
import { resolveWorkspacePath } from './workspace-path.js'
import {
  SshUserError,
  closeUserHost,
  connectUserHost,
  displayRemote,
  execRemote,
  newRunId,
  parseRemoteRoot,
  parseSshDestination,
  remoteRunLogical,
  shellPath,
  shellQuote,
  tarDownload,
  tarUpload,
} from './ssh-user.js'

const DEFAULT_TIMEOUT_S = 600
const MAX_TIMEOUT_S = 3600
const MAX_OUTPUT_CHARS = 16000
const COMMAND_PREVIEW_CHARS = 300

export function clampSshTimeout(value) {
  const n = Number(value ?? DEFAULT_TIMEOUT_S)
  const secs = Number.isFinite(n) ? Math.floor(n) : DEFAULT_TIMEOUT_S
  return Math.min(Math.max(secs, 1), MAX_TIMEOUT_S)
}

/** Approval text for ssh_run. No price: the machine is the user's. */
export function sshApprovalReason(args = {}) {
  const host = typeof args.host === 'string' && args.host.trim() ? args.host.trim() : '(no host given)'
  const timeoutS = clampSshTimeout(args.timeout_sec)
  const root = typeof args.remote_root === 'string' && args.remote_root.trim() ? args.remote_root.trim() : null
  const parts = [
    `SSH will run on your computer, connecting to "${host}" with your own ssh config and keys.`,
    root
      ? `The remote machine stays up. The run uses a new directory under ${root} and removes it after outputs are copied back.`
      : 'The remote machine stays up. The run uses a new directory under ~/.academic-harness/runs and removes it after outputs are copied back.',
    `Command time limit: ${timeoutS}s.`,
  ]
  const command = typeof args.command === 'string' ? args.command.trim() : ''
  if (command) {
    const preview = command.length > COMMAND_PREVIEW_CHARS ? `${command.slice(0, COMMAND_PREVIEW_CHARS)}…` : command
    parts.push(`Command: ${preview}`)
  }
  parts.push('If the server asks for a password or MFA, that prompt appears in your terminal.')
  parts.push('Confirm to start the run.')
  return parts.join(' ')
}

function workspaceRoot(exec) {
  const cwd = exec.agent?.session?.header?.cwd
  if (typeof cwd === 'string' && cwd.length > 0) return cwd
  return process.cwd()
}

function truncate(s) {
  if (!s || s.length <= MAX_OUTPUT_CHARS) return s || ''
  return `…(${s.length - MAX_OUTPUT_CHARS} earlier chars truncated)\n${s.slice(-MAX_OUTPUT_CHARS)}`
}

function remoteChild(runLogical, rel) {
  const normalized = posix.normalize(String(rel).replace(/\\/g, '/')).replace(/^(\.\/)+/, '')
  if (!normalized || normalized === '.' || normalized.startsWith('..') || normalized.startsWith('/') || normalized.includes('\0')) {
    throw new Error(`refusing remote path: ${rel}`)
  }
  return posix.join(runLogical, normalized)
}

function isNotFound(error) {
  const msg = error instanceof Error ? error.message : String(error)
  return /No such file|not found|does not exist|Cannot stat/i.test(msg)
}

function fail(error, host) {
  const msg = error instanceof Error ? error.message : String(error)
  const kind = error?.kind
  if (kind === 'invalid_host') return { error: 'invalid_host', text: msg }
  if (kind === 'aborted') return { error: 'aborted', host, text: 'SSH run was cancelled.' }
  if (kind === 'missing_binary') return { error: 'ssh_missing', host, text: msg }
  if (kind === 'host_key' || kind === 'host_key_changed' || kind === 'host_key_unknown') return { error: 'ssh_host_key', host, text: msg }
  if (kind === 'ssh_compat') return { error: 'ssh_compat', host, text: msg }
  if (kind === 'invalid_path') return { error: 'invalid_path', host, text: msg }
  if (kind === 'auth') return { error: 'ssh_auth', host, text: msg }
  return { error: 'ssh_failure', host, text: `SSH run on "${host}" failed: ${msg}` }
}

/** Register ssh_run. Rented providers stay on their own tools and are not wrapped here. */
export function applySshRun(ctx) {
  ctx.tools.register(defineTool({
    name: 'ssh_run',
    description: [
      'Run a command on a machine the user already reaches with ssh, then copy outputs back.',
      'Use when the user names their own host: UNSW Katana, NCI Gadi, University of Sydney Artemis, or any other ssh destination. University of Sydney Apollo is a web console, not an SSH host.',
      'Pass host exactly as they would type it to ssh: a ~/.ssh/config alias such as katana or gadi, or user@hostname such as z1234567@katana.restech.unsw.edu.au or user@gadi.nci.org.au. ProxyJump, keys, and ports come from their ssh config.',
      'The tool runs the ssh client on this computer. Authentication is the user\'s config, keys, and agent. A first-time host fingerprint, password, or MFA prompt is shown in their terminal. Campus clusters may need the university VPN before SSH will connect.',
      'The command runs on the login node (bash -lc, or sh -c when bash is absent). On Katana, Gadi, and Artemis, heavy work belongs in the command as qsub. On a Slurm cluster, put sbatch in the command. Resource flags differ by site, so do not invent a scheduler wrapper.',
      'files_in and files_out are workspace-relative files or directories. Each call uses a new directory under ~/.academic-harness/runs and removes it after files_out are copied back. Pass remote_root when home is too small: /srv/scratch/<zid> on Katana, or /scratch/<project> or /g/data/<project> on Gadi. The machine stays up.',
      'For a rented GPU, use runpod_run, modal_run, or vastai_run instead.',
    ].join(' '),
    parameters: {
      host: { type: 'string', required: true, description: 'SSH destination: a config alias, or user@hostname. The same string the user would pass to ssh.' },
      command: { type: 'string', required: true, description: 'Shell command to run on the remote host (via bash -lc) inside the run directory.' },
      files_in: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative paths (files or directories) to upload into the remote run directory before running.' },
      files_out: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative paths (files or directories) to download back after the command finishes.' },
      timeout_sec: { type: 'integer', description: `Max seconds for the remote command (default ${DEFAULT_TIMEOUT_S}, max ${MAX_TIMEOUT_S}).` },
      remote_root: { type: 'string', description: 'Parent directory on the remote account for this run. Default is the home directory. Use an absolute path such as /srv/scratch/z1234567 or /scratch/ab12, or a home path such as ~/scratch. The run directory under it is removed after outputs are copied back.' },
    },
    output: {
      schema: { type: 'json' },
      render(_args, value) {
        return [{ type: 'text', text: value.text }]
      },
    },
    async execute(args, exec) {
      const signal = exec.signal
      if (signal?.aborted) return { error: 'aborted', text: 'SSH run was cancelled before it started.' }

      let host
      try {
        host = parseSshDestination(args.host)
      } catch (error) {
        return fail(error, typeof args.host === 'string' ? args.host.trim() : '')
      }
      if (typeof args.command !== 'string' || !args.command.trim()) {
        return { error: 'invalid_command', host, text: 'command is required.' }
      }

      const root = workspaceRoot(exec)
      const timeoutSec = clampSshTimeout(args.timeout_sec)
      let inFiles
      let outFiles
      try {
        inFiles = (args.files_in ?? []).map((rel) => ({ rel, local: resolveWorkspacePath(root, rel) }))
        outFiles = (args.files_out ?? []).map((rel) => ({ rel, local: resolveWorkspacePath(root, rel, { forWrite: true }) }))
      } catch (error) {
        return { error: 'invalid_path', host, text: error instanceof Error ? error.message : String(error) }
      }

      let remoteRoot
      try {
        remoteRoot = parseRemoteRoot(args.remote_root)
      } catch (error) {
        return fail(error, host)
      }

      const runId = newRunId()
      const runLogical = remoteRunLogical(runId, remoteRoot)
      const runShown = displayRemote(runLogical)
      const startedAt = Date.now()
      let session = null
      let keepRemote = false
      let cleanupError = null

      const runExpr = shellPath(runLogical)
      const removeRun = async () => {
        if (!session) return
        const removed = await execRemote(session, `rm -rf ${runExpr}`, { timeoutMs: 60_000 })
        if (removed.exitCode !== 0) {
          throw new SshUserError((removed.stderr || removed.stdout || 'could not remove the remote run directory').trim(), 'cleanup')
        }
      }

      try {
        session = await connectUserHost(host, { signal })
        const made = await execRemote(session, `mkdir -p ${runExpr}`, { signal, timeoutMs: 60_000 })
        if (made.exitCode !== 0) throw new SshUserError((made.stderr || made.stdout || 'could not create the remote run directory').trim(), 'failure')

        const bash = await execRemote(session, 'bash -lc "echo HAVE_BASH"', { signal, timeoutMs: 30_000 })
        const shell = bash.exitCode === 0 && bash.stdout.includes('HAVE_BASH') ? 'bash' : 'sh'
        if (shell === 'sh') {
          const sh = await execRemote(session, 'sh -c "echo HAVE_SH"', { signal, timeoutMs: 30_000 })
          if (sh.exitCode !== 0 || !sh.stdout.includes('HAVE_SH')) {
            throw new SshUserError(`${host} needs bash or sh before a run can start.`, 'failure')
          }
        }
        const tar = await execRemote(session, `${shell} -c "command -v tar >/dev/null 2>&1 && echo HAVE_TAR || echo MISSING_TAR"`, { signal, timeoutMs: 30_000 })
        if (tar.stdout.includes('MISSING_TAR') || (tar.exitCode !== 0 && !tar.stdout.includes('HAVE_TAR'))) {
          throw new SshUserError(`${host} needs tar before a run can copy files.`, 'failure')
        }

        const stagedIn = []
        const missingIn = []
        for (const { rel, local } of inFiles) {
          if (!existsSync(local)) { missingIn.push(rel); continue }
          const remote = remoteChild(runLogical, rel)
          await tarUpload(session, local, remote, signal)
          stagedIn.push(rel)
        }

        const remoteCmd = `cd ${runExpr} && ${shell === 'bash' ? 'bash -lc' : 'sh -c'} ${shellQuote(args.command)}`
        const result = await execRemote(session, remoteCmd, { signal, timeoutMs: timeoutSec * 1000 })

        const collectedOut = []
        const missingOut = []
        const failedOut = []
        for (const { rel, local } of outFiles) {
          const remote = remoteChild(runLogical, rel)
          const quoted = shellPath(remote)
          try {
            const probe = await execRemote(
              session,
              `if test -d ${quoted}; then echo dir; elif test -e ${quoted}; then echo file; else echo missing; fi`,
              { signal, timeoutMs: 30_000 },
            )
            const state = probe.stdout.trim().split('\n').pop()
            if (state === 'missing') { missingOut.push(rel); continue }
            if (state !== 'dir' && state !== 'file') {
              throw new SshUserError(probe.stderr || `could not stat ${rel}`, 'failure')
            }
            await tarDownload(session, remote, local, signal)
            collectedOut.push(rel)
          } catch (error) {
            if (signal?.aborted) throw error
            if (isNotFound(error)) missingOut.push(rel)
            else failedOut.push(`${rel}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        keepRemote = failedOut.length > 0
        if (!keepRemote) {
          try {
            await removeRun()
          } catch (error) {
            cleanupError = error
            keepRemote = true
          }
        }

        const summary = {
          provider: 'ssh',
          host,
          auth: session.auth,
          run_id: runId,
          exit_code: result.exitCode,
          duration_ms: Date.now() - startedAt,
          remote_removed: !keepRemote,
          ...(keepRemote ? { remote_dir: runShown } : {}),
          ...(stagedIn.length ? { files_in: stagedIn } : {}),
          ...(missingIn.length ? { files_in_missing: missingIn } : {}),
          files_out: collectedOut,
          ...(missingOut.length ? { files_out_missing: missingOut } : {}),
          ...(failedOut.length ? { files_out_failed: failedOut } : {}),
        }
        const kept = failedOut.length
          ? `\n\nThe remote directory ${runShown} was left in place because an output failed to copy.`
          : ''
        const cleanupNote = cleanupError
          ? `\n\nThe remote directory ${runShown} could not be removed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
          : ''
        const text = `${JSON.stringify(summary, null, 2)}\n\n--- stdout ---\n${truncate(result.stdout) || '(empty)'}\n\n--- stderr ---\n${truncate(result.stderr) || '(empty)'}${kept}${cleanupNote}\n\nThe SSH host was left running.`
        if (cleanupError) return { ...summary, error: 'ssh_cleanup_failed', text }
        return { ...summary, text }
      } catch (error) {
        if (session && !keepRemote) {
          try { await removeRun() } catch (cleanup) { cleanupError = cleanup }
        }
        const outcome = fail(error, host)
        if (!cleanupError) return { ...outcome, run_id: runId }
        const msg = cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
        return {
          ...outcome,
          error: 'ssh_cleanup_failed',
          run_id: runId,
          remote_dir: runShown,
          text: `${outcome.text}\n\nThe remote directory ${runShown} could not be removed: ${msg}\nThe SSH host was left running.`,
        }
      } finally {
        await closeUserHost(session)
      }
    },
    presentCall() {
      return { card: 'generic', title: 'SSH compute', kind: 'other' }
    },
  }))
}
