# Remote compute

`ssh_run` runs a command on a machine you already reach with ssh. `runpod_run`, `modal_run`, and `vastai_run` rent a remote CPU/GPU instance, upload inputs, run, download outputs, and always terminate when done.

![Remote compute flow](assets/diagrams/compute-flow.svg)

| Tool | Where it runs | Default | Persistent storage | Credentials |
|---|---|---|---|---|
| `ssh_run` | A host you already SSH to | the `host` you pass | none; the run directory is removed after outputs are copied back | your ssh config, keys, and agent |
| `runpod_run` | Runpod on-demand Pods (REST v2) | `rtx4090` | `volume_name` (network volume) | `RUNPOD_API_KEY` |
| `modal_run` | Modal Sandboxes | `cpu` | `volume_name` (Modal Volume) | `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` |
| `vastai_run` | Vast.ai marketplace | `rtx4090` | `volume_id` (pre-created volume) | `VAST_API_KEY` |

Pick by job shape: your own SSH host when you name one (a university server, NCI Gadi, or any other destination). Runpod for a predictable pod and a curated GPU list; Modal for Python-friendly sandboxes and Modal Volumes; Vast.ai when cost matters — it searches live offers and rents the cheapest verified machine, with spot bidding and offer pinning.

## Your own SSH

`ssh_run` runs `ssh` on this computer. Pass `host` as you would type it: a `~/.ssh/config` alias such as `gadi`, or `user@gadi.nci.org.au`. The tool reads no private key. Your config, agent, and `known_hosts` decide how to log in. A host key your ssh client does not already accept stops the run; check it yourself with `ssh <host>`, then retry.

The first attempt is non-interactive. If the server offers a password or MFA and key login did not succeed, the prompt is written to your terminal and the run waits. A session with no terminal stops and tells you to run `ssh <host>` yourself.

The command runs in that SSH session through `bash -lc`. On a cluster login node, put `qsub` or `sbatch` in the command when the site requires a batch job. The host needs `bash` and `tar`.

Each call creates `~/.academic-harness/runs/ah-<id>` on the remote account, uploads `files_in`, runs the command there, copies `files_out` back, and removes that directory. Pass `remote_root` when home is too small (`/srv/scratch/<zid>` on Katana, `/scratch/<project>` or `/g/data/<project>` on Gadi, or `~/scratch`). The directory under that parent is still removed after the outputs are copied. If an output fails to copy, the directory is left in place and the result names it. The machine stays up. There is no API key and no entry in the spend ledger.

The first connection sticks to one login node for the rest of the call, which matters when a hostname such as Katana or Gadi rotates across several machines. If that shared connection is refused, the next attempt holds the session with a remote `sleep`, and if that is refused too, each command opens its own SSH connection. A changed host key is never replaced automatically. An old server that only offers `ssh-rsa` (University of Sydney Artemis) is not given that algorithm for every host: the error shows the `~/.ssh/config` lines for that host alone.

### University logins

These are the SSH shapes behind the clusters checked for this tool. The tool does not special-case their hostnames. Put the destination in `host`, or as an alias in `~/.ssh/config`, and put heavy work in the command.

| Cluster | How you log in | What the command should do | Where files go |
|---|---|---|---|
| UNSW Katana | `zID@katana.restech.unsw.edu.au` with your zPass. Off campus, connect the UNSW VPN first. The name reaches `katana1`, `katana2`, or `katana3`. Large copies use `kdm.restech.unsw.edu.au`. | Login nodes are for preparing jobs. Submit with PBS `qsub`. | Home is 10 GB. Scratch is `/srv/scratch/<zid>`. |
| NCI Gadi | `user@gadi.nci.org.au` with your NCI password. Ten login nodes share that name. Public internet; no campus VPN. Large copies use `gadi-dm.nci.org.au`. | PBS `qsub`. Gadi also wants a `#PBS -l storage=` line and a project code. | Home is 10 GB. Use `/scratch/<project>` or `/g/data/<project>`. |
| University of Sydney Artemis | `unikey@hpc.sydney.edu.au` with your UniKey password. Off campus, use the Sydney VPN or the jump host `jump.research.sydney.edu.au`. Artemis was scheduled to shut down on 29 August 2025; treat it as a legacy login. Newer SSH clients need `HostKeyAlgorithms +ssh-rsa` for this host only. | PBS `qsub`. | Ask the project for its scratch path and pass it as `remote_root`. |
| University of Sydney Apollo | Web console at <https://gpu.sydney.edu.au/>, UniKey SSO, on the campus network or VPN. | Not an SSH destination. `ssh_run` cannot open it. | Scratch is allocated per project inside that console. |
| Anywhere else | The string you would pass to `ssh`, including a `ProxyJump` that already lives in your config. | `qsub` on PBS, `sbatch` on Slurm. The flags belong in your command because each site's are different. | Default is home. Pass `remote_root` when the site's home quota is small. |

## Credentials

| Tool | Key (Settings or env) | Get credentials |
|---|---|---|
| `runpod_run` | `RUNPOD_API_KEY` | <https://console.runpod.io/user/settings> |
| `modal_run` | `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` | <https://modal.com/settings> |
| `vastai_run` | `VAST_API_KEY` | <https://cloud.vast.ai/manage-keys/> |

`runpod_run` and `vastai_run` also need `ssh`, `scp`, and `ssh-keygen` on `PATH` (OpenSSH client tools).

`modal_run` also needs the Modal SDK, but no manual step is required: on first use it loads the SDK from the profile if present, otherwise installs a pinned copy into `$DSH_HOME/modal-sdk` (with pnpm's build-script policy pre-configured) and uses it immediately — no DSH restart. The first call therefore takes a few extra seconds while npm/pnpm fetches it.

Set `ACADEMIC_HARNESS_MODAL_SKIP_INSTALL=1` to disable that managed install. If the SDK is unavailable, `modal_run` returns an `sdk_missing`/`sdk_install_failed` message with the manual command (`dsh plugin --profile <profile> add modal`, then restart); `ssh_run`, `runpod_run`, and `vastai_run` remain available. Academic Harness also writes `allowBuilds: {cbor-extract: false, protobufjs: false}` into each profile that depends on it, so a manual profile install exits 0 under pnpm 11 instead of failing with `ERR_PNPM_IGNORED_BUILDS`.

Vast.ai requires an SSH key on the account **before** an instance exists. `vastai_run` handles that itself: it registers a temporary per-call key and removes it during teardown. Pass `ssh_key_path` to use an already-registered key instead.

### Base URL overrides

Both HTTP clients accept a base-URL override for proxies or a future API version:

| Variable | Default |
|---|---|
| `RUNPOD_API_BASE_URL` | `https://api.runpod.io/v2` (`RUNPOD_REST_API_URL` is still honored) |
| `VAST_API_BASE_URL` | `https://console.vast.ai/api/v0` |

## Instance catalogs

Each tool takes an `instance` id. Defaults are shown in the table above; an unknown id fails loudly with the full valid list instead of silently falling back.

- **Runpod** — `cpu`, `rtx4090`, `l4`, `a40`, `a6000`, `a100-80gb`, `h100`. CPU pods use the `cpu5c` flavor with 2 vCPUs; GPU images are official Runpod PyTorch builds.
- **Modal** — `cpu`, `t4`, `l4`, `a10g`, `l40s`, `a100-40gb`, `a100-80gb`, `h100`, `h200`, `b200`. CPU instances default to a slim Python image; GPU instances default to a CUDA/PyTorch image, so the GPU is usable without `image_base`.
- **Vast.ai** — `rtx3090`, `rtx4090`, `l4`, `a40`, `a6000`, `a100-80gb`, `h100`, `h200`. These are GPU *classes*; the tool searches offers and rents the cheapest verified one. Prices are per-offer (`dph_total`), not fixed.

## Persistent storage

By default every call is a brand-new disposable instance — `/workspace` is gone once it terminates, so only what's named in `files_out` comes back. Each provider has a different persistent-storage path:

- **Runpod** — `volume_name` mounts a [network volume](https://docs.runpod.io/pods/storage/create-network-volumes) at `/workspace`. Reusing the same name reattaches the same data. The first use must pass `data_center_id`; the pod is then placed in that volume's data center automatically. `volume_size_gb` (default 20) applies only when creating.
- **Modal** — `volume_name` mounts a [Modal Volume](https://modal.com/docs/guide/volumes) at `/workspace`, created if missing.
- **Vast.ai** — `volume_id` attaches an existing volume, always at `/workspace`. Volumes must be created first with the CLI or API; the tool does not create them.

Compute is always torn down after the call; named volumes are not, and keep costing storage until deleted. Each tool deliberately has no delete-volume path, so it cannot silently remove a dataset.

## Uploads and downloads

`files_in` and `files_out` accept workspace-relative paths, files or directories. Directories are streamed as tar archives on every backend, so a large tree is transferred in one pass and a failed transfer never leaves a half-written local directory. Paths are resolved through symlinks and confined to the workspace; `..`, symlink escapes, and the workspace root itself are rejected.

Output is truncated from the front (last 16,000 characters per stream, with only the tail kept in memory), so a long training log keeps its tail. Outputs that fail to transfer are reported under `files_out_failed`, separately from files that genuinely do not exist (`files_out_missing`). Each result reports `exit_code`, `duration_ms`, an estimated `cost_usd`, and the resource id (`pod_id`, `sandbox_id`, or `instance_id`).

On Vast.ai never copy to `/` or `/root` — it breaks SSH key permissions. The tool always works under `/workspace`.

## Approval

`ssh_run` asks on **every** call. The prompt names the host, the command time limit, and a preview of the command. It has no dollar figure.

`modal_run`, `runpod_run` and `vastai_run` ask for approval on **every** call, because rented hardware bills by the hour. The prompt names the provider, the instance, the maximum command time, a cost ceiling taken from the instance catalog (`$/h` times the clamped timeout, not counting provisioning) and a preview of the command. Vast.ai is a marketplace, so its ceiling is known only when `max_price_dph` or `bid_price` is set; a pinned `offer_id` skips the price check, and the prompt says so. If the host has no approval channel, the call is denied.

## Spend cap and ledger

`ssh_run` is outside this ledger.

Every paid call is checked against a per-session cap, `COMPUTE_SESSION_CAP_USD` (default USD 10; see [Configuration](CONFIGURATION.md)), and written to one ledger shared by Modal, Runpod and Vast.ai, `$DSH_HOME/compute-ledger/spend.jsonl`. The ledger is append-only. A run writes an **intent** with its estimated ceiling before anything is rented, under a lock, so two sub-agents cannot both pass a cap that only one fits under; when the run ends, whatever happened, it writes a **settlement** with the actual cost. A session's spend is the settled costs plus the ceiling of any run that never settled, so a crash keeps counting.

- The estimate is the instance's hourly price times (`timeout_sec` + 10 minutes for provisioning, transfers and teardown), rounded up to the cent. The approval prompt shows it with what the session has spent so far; a run that cannot fit under the cap is denied there, before you are asked.
- Every result carries a `spend` block: `estimated_max_usd`, `session_spent_usd` before the run, `session_cap_usd`, `actual_usd`, and the ledger path.
- A run that fails after it started is charged for the time it ran, capped at its estimate. A run that never rented anything (no credentials, a bad argument) costs nothing.
- A Vast.ai run with no `max_price_dph`, or a pinned `offer_id`, has no price up front. It is recorded as unpriced, cannot be refused in advance, and is counted at its actual cost when it ends. Set `max_price_dph` to have the cap check it first.
- Per-provider price caps for Modal and Runpod, and a price check on a pinned Vast.ai offer, are not part of this; the session cap is the only limit.

## Teardown and failures

Every call tears down its compute in a `finally` block, including aborts and command failures. Deletes are retried with a shared linear backoff; if the final delete still fails, the tool returns `runpod_teardown_failed`, `modal_teardown_failed`, or `vastai_teardown_failed` with the resource id and the console command to remove it (the original run result is preserved alongside the error). If Vast.ai's temporary SSH key cannot be removed after its instance is gone, the call reports `vastai_ssh_key_cleanup_failed`. Modal sandboxes also self-destruct at their timeout.

Failures are classified so the model can tell "retry" from "fix the setup". The shared classifier in `search-http.js` (`isTransientNetworkError` / `isTransientStatus` / `isTransientError`) treats connection-level errors (DNS failures, resets, `fetch failed`, `socket hang up`) and HTTP 408/429/5xx — except 501 — as transient:

- `runpod_transient` / `vastai_transient` / `modal_transient` — a network or provider-side blip; the same call can be retried.
- `runpod_auth` / `vastai_auth` / `modal_auth` — HTTP 401/403 (for Modal, gRPC `PERMISSION_DENIED`/`UNAUTHENTICATED`) against the API key; retrying cannot help, check `RUNPOD_API_KEY` / `VAST_API_KEY` / `MODAL_TOKEN_ID`.
- `runpod_failure` / `vastai_failure` / `modal_failure` — everything else (out of stock, timeout, terminal instance state), with the provider-specific advice as before.

Provisioning polls (`waitForPodSsh`, `waitForInstanceSsh`) and orphan sweeps survive transient blips: a failed status read is retried on the next tick within the existing deadline instead of aborting a paid run, while permanent errors (401/404, terminal pod status) still fail fast. Modal filesystem copies and directory creation are retried twice on transient gRPC `UNAVAILABLE`/`DEADLINE_EXCEEDED`; the user's own command is never auto-retried on any provider, because it may have already written files or started training.

Vast.ai placement is marketplace-driven: a host can be unreachable or disappear. The tool polls `actual_status`, fails fast on `exited`/`unknown`/`offline`, and its error suggests retrying or raising `max_price_dph`. Offers are matched on the exact GPU count, and volumes are always mounted at `/workspace`.

## Runpod API version

`runpod_run`/`runpod-client.js` target **REST API v2** (`https://api.runpod.io/v2`). REST v1 (`https://rest.runpod.io/v1`) retires on **2026-11-15**; there is no v1 code path left. v2 wraps list responses, nests the GPU/CPU request, uses `PATCH` for updates and `POST /v2/pods/{id}/action` for state changes, and returns RFC 9457 errors.

## Beyond the tools

`ssh_run` is the path for a host you already have. For anything beyond what the three rented-compute tools cover — Serverless endpoints, Hub templates, direct volume/secret management, deployed apps, GPU availability, changing a bid — the agent loads the matching `runpod`/`modal`/`vastai` skill (`skills/runpod`, `skills/modal`, `skills/vastai`) and drives the provider CLIs directly via `bash`.

None of the CLIs ships inside this plugin's package, but the agent installs whichever it needs itself, user-locally and without root, per the steps baked into each skill:

- `runpodctl` as a plain release binary into `~/.local/bin`,
- `modal` via `uvx modal ...` (no persistent install needed) or `uv tool install modal` for a longer session,
- `vastai` via `uv tool install vastai` or `pip install --user vastai`.

The agent does this rather than asking you to set it up first.

## Related

- [Agents](AGENTS.md) — when to delegate work instead of running it locally.
- [Configuration](CONFIGURATION.md) — keys and restart behavior.
- [Skills](SKILLS.md) — the `runpod`, `modal`, and `vastai` skills.
