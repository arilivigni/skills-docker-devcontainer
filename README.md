# skills-docker-devcontainer

Run a GitHub Skills exercise locally with **Docker or Podman**, using the
exercise's own devcontainer, Features and lifecycle scripts. No exercise files
are vendored here, and the launcher never rewrites upstream files. Codespaces
continues to use the original configuration unchanged.

Use your learner repository when completing exercises and pushing work.
Their Actions workflows still run on GitHub, not inside the local container.

## Your learner copy

Starting an exercise creates your own copy named **`skills-<exercise>`** under
your account. For example, [`skills/agent-orchestration-build-your-ai-dream-team`](https://github.com/skills/agent-orchestration-build-your-ai-dream-team)
becomes `github.com/<your-username>/skills-agent-orchestration-build-your-ai-dream-team`.
Pass that copy with your owner so the container works on the repository you push to.
Bare names such as `agentic-workflows-that-read-the-room` resolve to the upstream
`skills/` template, which is useful for previewing an exercise before you start it.

Your copy belongs to you, not `skills`, so it launches **restricted** by default.
Review it, then add your username to the [owner allowlist](#trust-and-credentials)
when the exercise needs privileged Features such as Docker-in-Docker:

```bash
SKILLS_TRUSTED_OWNERS=skills,your-username scripts/launch.sh your-username/skills-agentic-workflows-that-read-the-room
```

## Quick start

Install Git, Node.js 20+ with `npx`, and Bash (macOS Bash 3.2 is supported).
On Windows, run the launcher in WSL with Linux-installed tools. Workspace
records need POSIX file ownership, which native Windows Node.js lacks.
GitHub CLI is optional for public clones, and required for listing exercises.
Choose one engine; see the full [installation and setup guide](docs/container-engines.md)
for macOS, Windows/WSL and Linux, licensing, resources, sockets and troubleshooting.

| Option A: Docker | Option B: Podman |
| --- | --- |
| [Install Docker Desktop or Linux Engine](docs/container-engines.md#option-a-docker) | [Install Podman, optionally Podman Desktop](docs/container-engines.md#option-b-podman-and-podman-desktop) |
| Start Docker Desktop, or your Linux Docker service | On macOS/Windows, initialize a machine once, then `podman machine start`; native Linux needs no machine |
| `docker info` | `podman info` |
| `scripts/launch.sh your-username/skills-agentic-workflows-that-read-the-room` | `scripts/launch.sh your-username/skills-agentic-workflows-that-read-the-room --engine podman` |

Replace `your-username` with the account that owns your [learner copy](#your-learner-copy).
Podman is a first-class engine selection, **not a claim of verified exercise
compatibility**. Its pilot results are listed separately below.

Inspect before executing:

```bash
scripts/list-exercises.sh
scripts/list-exercises.sh --devcontainer
scripts/launch.sh your-username/skills-agentic-workflows-that-read-the-room --dry-run
scripts/launch.sh your-username/skills-agentic-workflows-that-read-the-room --no-shell
```

## Inputs and options

```bash
scripts/launch.sh your-username/skills-agentic-workflows-that-read-the-room     # your learner copy
scripts/launch.sh https://github.com/your-username/skills-agentic-workflows-that-read-the-room
scripts/launch.sh introduction-to-github                         # upstream template; defaults to skills/
scripts/launch.sh skills/agentic-workflows-that-read-the-room
scripts/launch.sh https://github.com/skills/agentic-workflows-that-read-the-room/tree/main
scripts/launch.sh git@github.com:skills/agentic-workflows-that-read-the-room.git
scripts/launch.sh my-owner/my-exercise.git --ref topic/my-branch
```

Any valid GitHub owner is accepted. Owner/repository/ref input is validated, not
evaluated as shell code. URL refs may contain slashes; URL file browsing,
query strings, percent-encoded refs and non-GitHub hosts are not supported.

| Option | Behavior |
| --- | --- |
| `--ref <branch/tag/SHA>` | Select the ref; conflicts with a different `/tree/<ref>` URL are rejected |
| `--dir <path>` | Override `workspaces/<owner>/<repo>` relative to the current directory |
| `--engine docker\|podman\|colima` | Select the engine; Docker is the default |
| `--config-name <name>` | Select `.devcontainer/<name>/devcontainer.json` |
| `--dry-run` | Inspect through the GitHub API; no clone, generated files, engine, or upstream code execution |
| `--trust` | Consent to restricted execution after review; does not grant owner trust |
| `--forward-token` | Explicitly allow credentials for a restricted launch |
| `--override` | Opt in to `overrides/<exercise>.json`, regardless of owner; learner copies named `skills-<exercise>` use the same file |
| `--override-file <path>` | Opt in to your own local JSONC merge patch |
| `--no-shell` | Start without opening Bash in the container |
| `--rebuild` | Recreate managed containers with `--remove-existing-container --build-no-cache` |
| `--down` | Stop/remove this workspace's managed containers, including Compose sidecars |
| `-h`, `--help` | Show help |

Discovery, API requests, cloning and account lookups target **github.com**,
even when `GH_HOST` points to an enterprise server. Clones are shallow and
use authenticated `gh repo clone` when available, otherwise HTTPS `git clone`.
The launcher checks the github.com origin of both new and reused clones.
New clones check out an explicit ref detached. Existing workspaces are **not
reset or silently updated**. The launcher compares `HEAD` with the requested
ref through the GitHub API instead of fetching via
the workspace's Git settings. Local Git metadata reads time out after five
seconds so a blocked config include cannot stall launch or cleanup. This
limit does not apply to clones or network fetches. Switching between a branch,
tag or SHA that resolves to the same `HEAD`, or omitting `--ref`, does not
require a rebuild. A ref pointing to a different commit needs another `--dir`.
Use a standalone clone with its own `.git` directory, not a linked Git worktree.
Keep exercise workspaces separate. A `--dir` inside a recorded workspace or
containing one is refused, including through symlinks. Use sibling directories
so one container cannot replace another workspace's mount source.

Config discovery follows `.devcontainer/devcontainer.json`, then
`.devcontainer.json`, then `.devcontainer/<name>/devcontainer.json`. Multiple
named configs require `--config-name` and print the choices. If no config file
is tracked, the launcher exits successfully. A selected config must be a regular
file containing a JSONC object; missing tracked files, symlinks, pipes and
scalar values such as `null` are errors. When opening configs and restricted
Dockerfile inputs, the launcher refuses symlinks in every path component
below the workspace root. Linux and WSL require `/proc/self/fd` for these
directory-relative lookups.

`--down` checks the origin and recorded repository of an existing workspace
before removing containers.
Compose projects are scoped to both the workspace path and the repository.
Cleanup keeps your workspace, images, volumes and networks. Remove disposable
workspaces yourself only after saving your work. Do not run a global Docker prune.

## Trust and credentials

Every launch prints the image/build/Compose inputs, Feature registries,
lifecycle commands, mounts, run arguments, ports and privileged requirements.
The execution summary and Feature privilege diagnostics show control
characters as escapes without changing the underlying configuration.
**These are executable programs, not a security sandbox.** Review the repository,
Dockerfiles, images, Features and scripts before consenting.

Only `skills` is on the default owner allowlist, so your learner copy starts
restricted. You can replace the allowlist:

```bash
SKILLS_TRUSTED_OWNERS=skills,your-username scripts/launch.sh your-username/skills-agentic-workflows-that-read-the-room
```

Owner trust applies only to a clone the launcher acquired and can still
identify. A matching Git origin alone isn't proof: the container can edit it,
and Git can keep an old URL after a transfer. The launcher checks the GitHub
API owner and repository ID before and after cloning. It rechecks the owner
before reusing verified provenance and when planning a dry run. For a transfer,
use the current owner/name and a new `--dir`. `--down` needs no GitHub API call.
Manually cloned, unverified and previously restricted workspaces stay
restricted even if you later allowlist the owner. Use a **new `--dir`** for
a fresh clone with owner trust. Changing a recorded workspace's repository
is refused, even with `--trust` or `--rebuild`. `--dry-run` inspects the
remote configuration, not your local clone.

For a restricted launch, review the code and type the owner name at the
interactive prompt or supply `--trust`. Non-interactive execution otherwise
fails closed. Even with `--trust`:

- `initializeCommand` is removed from the local adapter. For trusted launches it
  remains enabled, with a warning that it executes **on the host**.
- Bind mounts may use only the workspace root (`${localWorkspaceFolder}` or
  its exact absolute path). Use subdirectories through that root mount. A
  running container could replace a separate subdirectory source with a
  symlink before another engine mounts it. Workspace paths cannot contain
  double quotes or line breaks. For explicit `workspaceMount`, `mounts` or `--mount`
  fields, choose a `--dir` without commas too: the CLI substitutes the path
  into a comma-separated list without quoting it.
- `-v` and `--volume` require an absolute container path. Optional modes are
  `ro` or `rw` and, for Docker, `consistent`, `cached` or `delegated`. Podman
  overlay options are blocked because they can name other host directories.
- Dockerfile builds must use the workspace root as their context. For example,
  use `"context": ".."` from `.devcontainer/devcontainer.json` or
  `"context": "${localWorkspaceFolder}"`. The launcher substitutes the workspace
  path literally, including `$$` and `$&`, in both context and Dockerfile paths.
  Without an explicit context, the Dockerfile must be at the workspace root.
  The launcher refuses a narrower context rather than silently sending more
  files to the engine.
- Duplicate mount fields, named-volume access, elevated privileges,
  unsafe/unrecognized run arguments and host-environment interpolation
  (`${localEnv:...}` and `${env:...}`) are blocked. Known privileged Features, such as
  Docker-in-Docker, are flagged and rejected.
- Untrusted Compose configs and arbitrary `build.options` are refused because
  their host access cannot be safely established by the static checks.
- Before restricted startup, the launcher checks raw image labels, including
  Dockerfile base images, before the CLI can expand host variables. Use literal
  `FROM image` or `FROM image AS stage` lines; variable bases and other forms
  that cannot be checked are refused. The private copy uses lowercase stage
  names and matching build targets so the CLI resolves them like Docker.
  External image tags retain their case. Use simple literal heredoc delimiters.
  The CLI can mistake lines starting with `FROM` inside a heredoc for stages,
  so restricted builds refuse those files before inspecting any base images.
  The CLI receives only basic runtime and engine settings, not the full host
  environment.
- Use fully qualified OCI Features or direct HTTPS Feature archives. Tags
  work: the launcher checks the resolved metadata and freezes the digest of
  each Feature and its `dependsOn` dependencies for startup. Local Features,
  missing or unverifiable digests, conflicts with an existing workspace
  lockfile and metadata containing `initializeCommand` are refused. This
  still does not make arbitrary build/install code safe.

Install host tools outside the exercise clone. Before running Node or other
host commands, both scripts exclude the destination (including symlinked
owners and repositories under the default `workspaces` directory), enclosing
checkouts, recorded workspaces, relative entries and `node_modules/.bin`
from `PATH`. Directory comparisons preserve the entire resolved name,
including trailing line breaks. Run the scripts directly as shown above or use `bash -p`;
plain `bash scripts/launch.sh` bypasses the shebang and can read `BASH_ENV`
before the script starts. Both scripts clear `BASH_ENV`, `ENV`, `NODE_OPTIONS`
and `NODE_PATH` before starting Node and other host tools. This applies to
`--dry-run` too. Use a normalized `--dir` path: `../new-clone` works, but
`missing/../clone` is refused if `missing` doesn't exist.

Even with `--dir .`, `npx` runs outside the clone so it doesn't use the
exercise's npm configuration or local CLI package. Trusted launches use the
launcher's checkout; restricted launches use the private state directory.

For trusted launches, the launcher passes an existing `GH_TOKEN` or the credential
from `gh auth token --hostname github.com` using the CLI's `--remote-env`.
For restricted launches this happens only with `--forward-token`, separately from
execution consent. No token is written into
the generated config. Lifecycle commands can read and exfiltrate a forwarded
token; use the least-privileged credential possible. During `up`, the launcher
streams prompts and progress without waiting for a newline. It redacts the
literal forwarded token even when split across writes on the same stream.

## What the local adapter changes

The JSONC parser supports comments with LF, CRLF or CR line endings and
trailing commas. For trusted launches,
the launcher writes `devcontainer.local.json` **next to** the selected config
and excludes it through the clone's `.git/info/exclude`. It refuses to overwrite
tracked files or an unrelated user-owned adapter. Adapter, state and Git
exclusion writes reject symlinks and redirected directories.

The initial Mac spike discovered that CLI 0.92 rejects
`--config devcontainer.local.json`. For trusted launches the launcher uses:

```bash
npx --yes @devcontainers/cli up \
  --workspace-folder <clone> \
  --config <clone>/.devcontainer/devcontainer.json \
  --override-config <clone>/.devcontainer/devcontainer.local.json
```

`--override-config` supplies the complete configuration, not a merge. For
restricted launches, the launcher skips adjacent files and Git exclusions.
It writes the checked configuration to a temporary subdirectory of the private
`~/.skills-docker-devcontainer` directory, uses it for `read-configuration`,
`up` and `exec`, then removes it. The restricted CLI also uses this private
state directory for `TMPDIR`, so another exercise's writable mount cannot
become the location for these files.
Without Features, `--config` still points to the original file so relative
paths resolve as before. With Features, the CLI looks for its lockfile next to
`--config`, so the launcher uses the private `devcontainer.json` directly and
runs `up --frozen-lockfile` with a private `devcontainer-lock.json` built from
inspection. It removes both files afterward without writing a workspace lock.
This freezes a single launch, not future launches of a mutable tag.
For restricted builds, the same temporary directory holds the inspected
Dockerfile and its optional `.dockerignore`; the engine receives the absolute
workspace root as the build context.

The adapter publishes numeric `forwardPorts` and `appPort` using loopback-bound
TCP ports. Required local ports and explicit `appPort` mappings fail clearly if
unavailable; optional ports can use another free host port, which is printed.
Optional allocations never take a later required port. For `requireLocalPort`,
a matching `host:port` rule takes precedence over a local port number, which
overrides a range. Use `service:port` for a Compose sidecar.
`otherPortsAttributes` applies only when no matching rule sets attributes.
Distinct host ports can publish the same container port.
Existing TCP publications reserve their host ports on overlapping bind
addresses and are not duplicated, including Docker's `-p=hostPort:containerPort`
shorthand. Explicit IPv4 bindings in `runArgs`, `appPort` (e.g.
`127.0.0.2:8080:80`) or Compose keep their address. The engine checks
availability on other interfaces, not a loopback probe. UDP and SCTP
publications in `runArgs`, single-container `appPort` or Compose `ports`
pass through unchanged and can share a port number with TCP.
A `host:port` entry in **forwardPorts** means a service hostname, not a
host-port mapping:
`localhost:3000` works directly; `db:5432` requires a Compose service named `db`.
In **appPort**, `8080:80` means host port 8080 to container port 80.

Compose uses an additional adjacent, excluded `compose.local.json` to set
static service environment values and publish ports. Values in `containerEnv`
that contain `$` stay in the Dev Containers CLI configuration. This lets the
CLI resolve `${localEnv:NAME}` and workspace references while keeping literal
`$NAME` text out of Compose's host-variable interpolation.
With `"dockerComposeFile": []`, the launcher follows the Dev Containers CLI's
workspace discovery order: `COMPOSE_FILE` in the host environment, then in
the workspace `.env`, then `docker-compose.yml` and an optional
`docker-compose.override.yml`. Compose parses `.env` quotes and variable
references. `COMPOSE_PATH_SEPARATOR` follows host-then-`.env` precedence
independently, so a workspace separator also applies to an exported file list.
The port check and the generated adapter use
the same upstream files in order, before `compose.local.json`.
For trusted launches, the port check expands workspace and
`${localEnv:NAME}` / `${env:NAME:default}` references in Compose file paths.
Upstream Compose mounts and explicit publications remain in effect, including
any non-loopback bindings. When Compose assigns a host port dynamically
(omitted or `0`), the launcher leaves that publication to the engine instead
of adding or caching a second mapping. Check `docker ps` or `podman ps` for
the assigned port. Use a fixed host port for `requireLocalPort` or `appPort`.

On reuse, the launcher regenerates the adapter from the policy-checked config.
It caches only a configuration fingerprint and host port numbers. Each cache
is specific to a workspace and a Docker context/endpoint or Podman connection.
Trusted launches use the clone's Git directory. Restricted launches use
`~/.skills-docker-devcontainer` (private, mode `0700`, outside the clone) so
a running container cannot redirect launcher writes.

Private `workspace-*.root` files there bind each canonical workspace path to
its GitHub repository. A launcher-created clone also has a directory identity
that is cleared before restricted startup. Older path-only records still
protect executable lookup but never grant owner trust. Both scripts use the
records even if the container changes or removes `.git`. Keep them while
the workspaces exist, including after `--down`.

In WSL, keep your home directory on the Linux filesystem. Use `--rebuild` if an
existing container's cache is missing, outdated or incompatible.

Container environment parity adds `GITHUB_REPOSITORY`, `GITHUB_SERVER_URL`,
`RepositoryName`, and `GITHUB_USER` when authenticated `gh` supplies it.
The repository variables and cache use lowercase GitHub names, so changing
only the owner or repository casing for the same workspace reuses the container.
The launcher never sets `CODESPACES` or `CODESPACE_NAME`. Existing guards such as
`if [ -n "${CODESPACE_NAME:-}" ]` therefore keep Codespaces-only commands out of
the local path.

Optional overrides are JSON merge patches: objects merge, arrays replace and
`null` removes a property. Nothing under `overrides/` applies automatically.
Both override options require a regular, single-link file, not a symlink or
pipe. Paths inside the workspace must not traverse symlinked directories.
The supplied orchestration override replaces the very large universal image
with a base image plus Node and GitHub CLI; it is **not** the complete universal
toolchain:

```bash
scripts/launch.sh your-username/skills-agent-orchestration-build-your-ai-dream-team --override
scripts/launch.sh agent-orchestration-build-your-ai-dream-team --override   # upstream template
```

Learner copies named `skills-<exercise>` fall back to `overrides/<exercise>.json`
when no file matches the full repository name.

## Compatibility evidence

Local pilot date: **2026-12-13**; Apple Silicon, Docker Desktop Linux/ARM64,
host Node 24 and Dev Containers CLI 0.92.0. Default and adapted results are
deliberately distinguished. No exercise source changes were needed or retained.

| Exercise | Docker on this Mac | Podman on this Mac | Lifecycle/tools/ports verified |
| --- | --- | --- | --- |
| `agentic-workflows-that-read-the-room` | Default blocked by npm registry TLS; **passed with explicit network-only image overlay** | Not yet verified on this machine | Unchanged postCreate/postStart, Astro build, gh/node/copilot; `127.0.0.1:4321` |
| `build-applications-w-copilot-agent-mode` | Default blocked by npm registry TLS; **passed with explicit network-only image overlay** | Not yet verified on this machine | Unchanged lifecycle, gh/node, nested Docker, MongoDB ping; `5173`, `8000`, `27017` on loopback |
| `customize-your-github-copilot-experience` | **Not verified**: default npm TLS failure; npm overlay then hit `files.pythonhosted.org` TLS failure in Python Feature | Not yet verified on this machine | JSONC inspection passed; container did not start; no lifecycle commands/ports in upstream config |
| `agent-orchestration-build-your-ai-dream-team` | Default `universal:2` has **no ARM64 manifest**; explicit **slim + network overlay passed** | Not yet verified on this machine | Unchanged lifecycle, gh/node/copilot in the alternative image; no upstream ports |

The temporary network image added only
`ENV npm_config_registry=https://registry.npmjs.com` to the same base image;
the host CLI used that registry alias too. This workaround is **not** enabled by
the launcher or committed as an exercise default. It does not fix the separate
Python CDN failure, and does not establish default-image compatibility.
Repair registry connectivity and rerun before claiming a default pass.
Never disable TLS verification to make a pilot pass.

**Restricted launch check (2026-12-26):** With Docker Engine 29.10.2 on Docker
Desktop (Linux/ARM64) and Dev Containers CLI 0.92.0, a local Git fixture used the cached
`mcr.microsoft.com/devcontainers/base:jammy` image. The source config had
`initializeCommand: ["/usr/bin/false"]`. Startup succeeded with the private
override and no adjacent adapter. The container's `postCreateCommand` verified
`${localWorkspaceFolderBasename}` substitution, `GITHUB_REPOSITORY` and the
absence of a host-supplied dummy `GH_TOKEN`. It ran as `vscode`, the user
specified by the image metadata. A second launch reused the same container.
Changing the local origin to an allowlisted repository was refused; after
restoring the origin, `--down` removed the fixture container.

**Restricted Dockerfile and Feature check (2026-12-26):** On the same engine
and CLI, a second fixture built from `base:jammy` with a digest-pinned OCI
Feature served on loopback. The CLI's `read-configuration` result and the
started container agreed on `remoteUser: vscode`, `init: true` and both
`postCreateCommand` entries. Both hooks ran as `vscode` and saw the checked
Dockerfile's environment value even after the original file changed between
inspection and `up`. A separate Feature declaring `initializeCommand` was
rejected before `up`. In a follow-up check the loopback registry stopped
serving both a Feature tag and its dependency's tag after inspection. With
the private frozen lockfile, `up` fetched both manifests by digest, installed
both Features and ran the lifecycle hook as `vscode`. A second launch reused
the same container. No lockfile was written to the clone.
See CLI 0.92.0's [metadata inspection](https://github.com/devcontainers/cli/blob/38106be70f3ae96eb8632ef2f0568e927b454d19/src/spec-node/devContainersSpecCLI.ts#L1189-L1198),
[startup merge](https://github.com/devcontainers/cli/blob/38106be70f3ae96eb8632ef2f0568e927b454d19/src/spec-node/singleContainer.ts#L29-L40),
[frozen lockfile comparison](https://github.com/devcontainers/cli/blob/38106be70f3ae96eb8632ef2f0568e927b454d19/src/spec-configuration/lockfile.ts#L62-L81)
and [OCI digest verification](https://github.com/devcontainers/cli/blob/38106be70f3ae96eb8632ef2f0568e927b454d19/src/spec-configuration/containerCollectionsOCI.ts#L310-L356).

**Restricted mount check (2026-12-27):** On the same Docker and CLI versions,
`docker inspect` showed exactly three binds from the same workspace path with
a space in its name: `/workspace` read-write, `/snapshot` and `/volume`
read-only. The [repeatable mount check](docs/container-engines.md#restricted-mount-check)
passed both on its own and with the two loopback Features above. Each tag was
served just once; startup fetched both manifests by digest. The same fixture
also passed through `--engine colima` with `DOCKER_HOST` pointing to Docker
Desktop. This checks endpoint selection, **not** a Colima VM.

Also verified: non-`skills` API inspection and non-interactive refusal using
`microsoft/vscode-remote-try-node`; Compose environment, sidecar ports, existing
publications, no-cache rebuild and scoped cleanup; macOS Bash 3.2 and Linux Bash
5 unit tests.
All pilot containers and disposable workspaces were cleaned up.
Podman 6.2.1's client was present but had no reachable engine; only its
engine-specific failure guidance was exercised. Colima was not installed.

### Exercise images (verified from these four upstream configs)

| Upstream image | Exercises inspected | Platform caveat |
| --- | --- | --- |
| `mcr.microsoft.com/devcontainers/base:jammy` | read-the-room, build-applications, customize-your-github-copilot-experience | ARM64 base pulled successfully; individual Features still need network access |
| `mcr.microsoft.com/devcontainers/universal:2` | agent-orchestration-build-your-ai-dream-team | Native ARM64 pull failed; no claim of an emulated run |

## Tests and automation

```bash
npm test
# Equivalent, deliberately limited to this repo rather than cloned exercises:
node --test test/*.test.mjs
```

Tests are dependency-free and need no Docker. PR CI runs them on Linux and macOS.
The scheduled workflow discovers `skills-course` repositories with devcontainers
using `scripts/list-exercises.sh --devcontainer --json`, then starts each on an
isolated Docker runner without forwarding a repository token. Like `--dry-run`,
discovery fails on a selected symlinked config rather than omitting it or
falling back to another file. A separate reporting job keeps one regression
issue open until discovery succeeds, all expected results download and no
non-heavy checks fail. Universal-image failures are recorded as best-effort.
Local discovery on 2026-12-27 returned 23 distinct
matrix entries, including two heavy configs, not a fixed catalog. The workflows
passed actionlint, but the scheduled startup and issue-reporting jobs have not
run end to end. Scheduled and manual dispatch require the workflow on the
default branch.

## Limitations

- This runs the environment, not every exercise activity. Codespaces-only steps
  such as `gh cs ...`, editor extensions and automatic terminal tasks may need a
  local equivalent. Launch the app's dev server yourself and bind it to
  `0.0.0.0` inside the container for a published port to reach it.
- No Codespaces prebuilds, hosted secrets, automatic HTTPS tunnels or web editor.
  Publishing MongoDB's port does not change its upstream loopback-only bind.
- Features, tags, remote downloads and exercises can change. Inspect again after
  updating; use a commit ref where reproducibility matters. Existing containers
  require `--rebuild` when the effective configuration or trust policy changes.
- Image architecture, registry access, disk/memory, low ports and rootless UID
  mapping remain engine-specific. Podman and Colima pilot behavior is unverified.
  Compose port ranges and arbitrary remote host forwarding are not supported.
- Use VS Code with the original config if desired; reopening normally selects
  the upstream configuration, not this launcher's local adapter.

## Running the GitHub Copilot app in a VM

For isolating the entire desktop app rather than just an exercise's container,
see the [VM guide](docs/vm.md), supplied by the companion stacked VM change.
