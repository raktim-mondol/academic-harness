# Host compatibility

Academic Harness is a plugin for the DeepSeek Harness (DSH). This page says which host builds it is developed and tested against, and what each check proves.

## Supported combination

| Piece | Version | Where it comes from |
|---|---|---|
| Plugin-pinned tool packages | `ah-dsh-tools` and `ah-dsh-mcp-client` at **0.2.1-rc.5**; `@deepseek-ai/dsh-tool-subagent` is resolved from the host at runtime | `package.json`, `subagent-models.js` |
| Host CLI used in `verify.yml` | **0.2.3-alpha.4** (pinned on purpose; an unpinned CLI once sent npm into a peer-resolution loop) | `.github/workflows/verify.yml` |
| Node used with that CLI | **24.23.0** (DSH requires `^24.22.3` or `>=26.13.1`) | `.github/workflows/verify.yml` |
| Host used day to day by the maintainer | **0.2.3-alpha.4** | local install |
| Host builds booted daily | the `latest`, `next`, and `alpha` npm channels, with npm and pnpm | `.github/workflows/dsh-compat.yml` |

The plugin is expected to work on 0.2.1-rc.5 through 0.2.3-alpha.4. `engines.dsh` stays `>=0.2.1-rc.5 <0.3.0`; the host compares that range with prereleases included, so `0.2.3-alpha.4` is inside it. Companion profile plugins (`dsh-hook-protocol`, `dsh-hooks-claude-code`, `dsh-subagent-claude-code`, `dsh-tool-subagent`, `dsh-working-directory`) must be the same version as the CLI. `scripts/dsh-launch` installs the newest of `latest`, `next`, and `alpha` and updates those five packages to match. The plugin's own `ah-dsh-tools` and `ah-dsh-mcp-client` stay aliased at 0.2.1-rc.5: `defineTool` still returns `{ name, description, parameters, output }`, which 0.2.3-alpha.4 accepts, and installing those libraries under `@deepseek-ai/*` names makes the host disable them.

## What each check proves

- **`npm test`** drives the plugin's listeners and tools with a fake host (`scripts/helpers/fake-host.mjs`). It proves the plugin answers correctly. It does not prove a real host routes the answer.
- **`scripts/check-host-contract.mjs <dir>`** reads the installed host's own type declarations and pipeline and fails when a seam the plugin depends on moves: `tools/pre-execute` may return `{kind: 'ask'}`, the `approval` service is read with `ctx.get('approval')`, and `request()` resolves to `allowed-once | rejected | cancelled | unavailable`. It runs in `verify.yml` against the pinned host and in `dsh-compat.yml` against `latest`, `next`, and `alpha`. It passed locally on the 0.2.1-rc.5 packages in `node_modules` and on a global 0.2.3-alpha.4 install.
- **`dsh-compat.yml`** installs the plugin into a throwaway profile, boots the host against a stub provider and creates a preset session. It proves the plugin loads and a session starts.

## Not covered by CI

These need a real host and a browser, and are run by hand in an isolated DSH home (never the maintainer's daily instance):

- the approval prompt as a person sees it (reject, allow, cancel);
- delegated sub-agent sessions end to end;
- whether a registered MCP entry mounts on session start for a given host build and on restored sessions. The plugin now mounts only approved entries, so an unapproved entry never starts either way.
