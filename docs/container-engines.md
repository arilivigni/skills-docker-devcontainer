# Install and set up Docker or Podman

Choose one engine. Docker Desktop is a packaged Docker environment; Podman is
an alternative engine, and Podman Desktop is its optional graphical manager.
Installing a desktop application alone does not mean its engine is running.
Neither option requires changing a GitHub Skills exercise's Codespaces setup.

## Shared prerequisites

Install [Git](https://git-scm.com/downloads), a current
[Node.js LTS release](https://nodejs.org/en/download) with npm and `npx`, and
Bash. [GitHub CLI](https://cli.github.com/) is optional for cloning public
repositories and required for this project's exercise-listing script.

Check these in the same terminal you will use to launch exercises:

```bash
git --version
node --version
npx --version
bash --version
```

On Windows, run these scripts in **WSL** with Linux-installed Git, Node.js,
`npx` and Bash. Workspace records require POSIX file ownership and a private
state directory under your Linux home directory. Git Bash with native Windows
Node.js cannot provide these checks, even with `--trust`. Verify the tools
and engine connection inside the WSL distribution you will use.

Allow room for image downloads and builds. Images such as
`mcr.microsoft.com/devcontainers/universal:2` need substantially more resources
than a small base image. An allocation of 4 CPUs, 8 GB RAM, and 40 GB of guest
disk is a starting point for a sufficiently provisioned machine, not a guarantee
that every exercise will fit. Keep resources available for the host OS.

## Option A: Docker

### Install

| Platform | Installation path |
| --- | --- |
| macOS | Follow [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/). Choose Apple silicon or Intel as appropriate, open the `.dmg`, drag Docker into Applications, and launch Docker. |
| Windows | Follow [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/). Complete the WSL 2 or Hyper-V prerequisites and restart if prompted. Use Linux containers for these exercises. |
| Linux with a GUI | Follow [Docker Desktop for Linux](https://docs.docker.com/desktop/setup/install/linux/), including its virtualization prerequisites. |
| Linux without Desktop, including a Linux VM | Follow the [Docker Engine instructions for your distribution](https://docs.docker.com/engine/install/). Install the Compose plugin too if an exercise uses Compose. Docker Desktop is not required. |

Docker Desktop is free for personal use, education, non-commercial open source,
and small businesses with **fewer than 250 employees AND less than $10 million
in annual revenue**. Other professional use and government use can require a
subscription. Consult the [current Docker Desktop license terms](https://docs.docker.com/subscription-billing/desktop-license/);
do not assume that a workshop or employer qualifies. These Desktop terms do
not change the licensing of the open-source Docker Engine.

### Start and verify

Open Docker Desktop and wait until its engine is running. On Linux with a
systemd-managed Docker Engine, start the service if necessary:

```bash
sudo systemctl start docker
```

Configure access for your normal development user using Docker's
[Linux post-installation guide](https://docs.docker.com/engine/install/linux-postinstall/)
or [rootless mode](https://docs.docker.com/engine/security/rootless/). Membership
in the `docker` group grants root-level privileges; do not add users blindly.
Do not run the entire project launcher with `sudo` to work around permissions.

Then, in your development terminal:

```bash
docker version
docker info
docker run --rm docker.io/library/hello-world
```

`docker version` should report a reachable server as well as a client.
The test container downloads an image, prints a confirmation, and is removed
when it exits. This verifies engine access, not a complete Skills exercise.

For a Compose-based exercise, also check:

```bash
docker compose version
```

## Option B: Podman and Podman Desktop

Podman and Podman Desktop are free, Apache-2.0-licensed open source
([Podman license](https://github.com/containers/podman/blob/main/LICENSE),
[Desktop license](https://github.com/podman-desktop/podman-desktop/blob/main/LICENSE)).
Use Podman 5 or newer for
the Dev Containers route described by
[Microsoft's alternate-engine guidance](https://code.visualstudio.com/remote/advancedcontainers/docker-options#_podman).
It describes Podman as mostly Docker-CLI-compatible, not identical.

### Install on macOS

1. Follow the [Podman Desktop macOS installer guide](https://podman-desktop.io/docs/installation/macos-install).
   The project recommends its `.dmg` installer. Drag Podman Desktop into
   Applications and open it.
2. Complete onboarding to install the **Podman engine and CLI**, then create
   and start a Podman machine. If you skipped onboarding, use
   **Settings > Resources > Podman**.
3. Open a new terminal and check `podman --version`.

Homebrew is an alternative, but upstream currently recommends the installer
instead. If you choose Homebrew, follow the linked guide and keep to that
distribution; do not mix Homebrew Podman with the installer-managed engine.
Installing only a `docker` CLI alias is not a substitute for installing Podman.

For the Homebrew alternative (not alongside an installer-managed engine):

```bash
brew install podman
brew install --cask podman-desktop
```

Installers for all platforms are available from
[Podman installation](https://podman.io/docs/installation) and
[Podman Desktop downloads](https://podman-desktop.io/downloads).

### Install on Windows

1. Follow the [Podman Desktop Windows installation guide](https://podman-desktop.io/docs/installation/windows-install).
   Install the Windows application and complete its Podman engine onboarding.
2. Enable the chosen machine provider, WSL 2 or Hyper-V, following that guide.
   Enabling Windows features can need administrator approval and a restart.
3. Create and start the Podman machine, then open a new terminal and check
   `podman --version`. Configure and verify Podman access separately inside
   the WSL distribution where you run the launcher.

### Install on Linux

Install the engine using the [Podman instructions for your distribution](https://podman.io/docs/installation).
For example, on Ubuntu or Debian:

```bash
sudo apt-get update
sudo apt-get install podman
```

Check `podman --version`; older distributions may package a version below 5.
Use upstream's supported distribution guidance rather than silently relying
on an old package. Podman normally runs natively on Linux without a Podman VM.

For an optional GUI, follow the [Podman Desktop Linux guide](https://podman-desktop.io/docs/installation/linux-install).
After setting up Flatpak, its documented installation route is:

```bash
flatpak remote-add --if-not-exists --user flathub https://flathub.org/repo/flathub.flatpakrepo
flatpak install --user flathub io.podman_desktop.PodmanDesktop
flatpak run io.podman_desktop.PodmanDesktop
```

The Linux Desktop application does not replace the separately installed engine.

### Start and verify

On **macOS and Windows**, inspect the machines first:

```bash
podman machine list
```

If onboarding has not created a machine, create the default machine once:

```bash
podman machine init
```

For a new, sufficiently provisioned machine intended for large images, you can
instead choose resources at initialization:

```bash
podman machine init --cpus 4 --memory 8192 --disk-size 40
```

Memory is in MiB and disk size in GiB. These are starting values, not a guarantee
that `universal:2` will fit or support your CPU architecture. The current macOS
provider default is **libkrun**; **applehv** is an alternative. See the
[provider table](https://docs.podman.io/en/latest/markdown/podman-machine.1.html)
and [initialization options](https://docs.podman.io/en/latest/markdown/podman-machine-init.1.html);
do not replace an existing machine merely to change providers.

If that machine is stopped, start it:

```bash
podman machine start
```

For a named existing machine, pass its name to `podman machine start`.
Do not reinitialize or delete an existing machine as a routine startup step.
Resource allocation is configurable in
[Podman Desktop's machine settings](https://podman-desktop.io/docs/podman/creating-a-podman-machine).
On **native Linux**, skip the machine commands.

On all platforms, verify from your development terminal:

```bash
podman --version
podman info
podman run --rm docker.io/library/hello-world
```

The fully qualified image name avoids an interactive short-name registry choice.
Successful output verifies the engine and registry access, not full devcontainer
compatibility.

### Compose and Docker-compatible tools

`podman compose` needs an external Compose provider. If your exercise uses
`dockerComposeFile`, follow [Setting up Compose](https://podman-desktop.io/docs/compose/setting-up-compose)
in Podman Desktop (**Settings > Resources > Compose > Setup**), then check:

```bash
podman compose version
```

Passing `--docker-path podman` makes the Dev Containers CLI invoke Podman
directly; it does not require a global Docker alias. Tools that specifically
use the Docker API instead may need Podman's compatibility socket configured
for that platform. Follow the [Podman installation guidance](https://podman.io/docs/installation)
and the tool's connection instructions. Do not copy a socket path from another
OS or overwrite your Docker Desktop context globally.

On macOS, `podman machine start` prints the API-forwarding socket and an
`export DOCKER_HOST=unix://...` command for that machine. Use that actual path
for Docker-API clients in the current shell, not a copied example path.
See [the documented socket example](https://docs.podman.io/en/latest/markdown/podman-machine-start.1.html#examples).
Native rootless Linux commonly uses the user service:

```bash
systemctl --user enable --now podman.socket
export DOCKER_HOST="unix://${XDG_RUNTIME_DIR}/podman/podman.sock"
```

This is for clients needing the Docker API; `--engine podman` uses the Podman
CLI directly and does not need a global Docker alias. Unset `DOCKER_HOST` in
that shell before returning to Docker Desktop if it still points at Podman.

Rootless differences are exercise-specific:

- Bind-mount UID/GID mappings may need an explicit local override containing
  `{"runArgs": ["--userns=keep-id"]}`. Review its interaction with `remoteUser`;
  do not inject it automatically or change upstream files. This argument needs
  a reviewed/trusted owner under the launcher's conservative run-argument policy.
- Host ports below 1024 may require privileges or a higher host-port mapping.
- `podman compose` needs a provider such as `docker-compose` or `podman-compose`.
- Docker-in-Docker may require a **rootful** machine, and is not guaranteed to
  work even then. If you deliberately choose that privilege change, stop the
  machine and use `podman machine set --rootful`, then start it again. This can
  change the visible container storage; it is never a launcher default.

See [Podman's run reference](https://docs.podman.io/en/latest/markdown/podman-run.1.html)
for user namespaces, mounts and port restrictions.

## Run an exercise with either engine

Only run devcontainer configurations from repositories you trust: lifecycle
commands and Features execute code, and `initializeCommand` runs on the host.
Use your own learner copy, `<your-username>/skills-<exercise>`, when completing
an exercise and pushing work.

With this project's launcher, choose either:

```bash
scripts/launch.sh your-username/skills-agentic-workflows-that-read-the-room --no-shell
scripts/launch.sh your-username/skills-agentic-workflows-that-read-the-room --engine podman --no-shell
```

`--engine podman` maps to `--docker-path podman`. The launcher checks the engine
first and supplies local port/environment adaptation without editing upstream
files. Your learner copy isn't on the default owner allowlist; consult the
[trust model](../README.md#trust-and-credentials) before launching it or
another owner's repository.

From the root of an already-cloned exercise, the reference Dev Containers CLI
can select the engine explicitly. Choose **one** pair of commands:

| Engine | Start the devcontainer | Open its shell |
| --- | --- | --- |
| Docker | `npx --yes @devcontainers/cli up --docker-path docker --workspace-folder .` | `npx --yes @devcontainers/cli exec --docker-path docker --workspace-folder . bash` |
| Podman | `npx --yes @devcontainers/cli up --docker-path podman --workspace-folder .` | `npx --yes @devcontainers/cli exec --docker-path podman --workspace-folder . bash` |

These are direct CLI commands, not the project's launcher. They download the
CLI if necessary, use the exercise's configuration unchanged, do not perform
the launcher's local adaptations, and do not automatically forward your host's
GitHub credentials. `forwardPorts` alone does not publish ports through this
headless CLI path. See the [README](../README.md) for the project launcher.

### Optional VS Code setup

Install the Dev Containers extension. For Podman, set the **user setting**
`dev.containers.dockerPath` to `podman`, then use **Dev Containers: Reopen in
Container** on the exercise folder. Set it back to `docker` when using Docker.
This is a local editor preference, not a change to the exercise repository.
See [Microsoft's setup instructions](https://code.visualstudio.com/remote/advancedcontainers/docker-options#_podman).

## Other Docker-compatible engines

These alternatives were **not run on the validation Mac**:

| Engine | Setup and launcher connection |
| --- | --- |
| [Colima](https://github.com/abiosoft/colima#installation) | Install Colima and the Docker CLI; `colima start`, then `scripts/launch.sh <skill> --engine colima`. With no existing `DOCKER_HOST`, the launcher uses the default `~/.colima/default/docker.sock`. For another profile, set its actual `DOCKER_HOST` explicitly. |
| [Rancher Desktop](https://docs.rancherdesktop.io/getting-started/installation/) | Select the **Moby/dockerd** engine, not containerd-only mode; verify the selected Docker context with `docker info`, then use `--engine docker`. |
| [OrbStack](https://docs.orbstack.dev/install) | Verify its Docker context with `docker info`, then use `--engine docker`. [Free use is personal and non-commercial only](https://orbstack.dev/pricing); business/commercial use requires a paid license. |

`--engine docker` honors the Docker CLI's normal host and context selection.
`--engine colima` clears `DOCKER_CONTEXT` in child processes so only the
selected socket is passed to preflight, launch, rebuild and cleanup commands.
With an explicit `DOCKER_HOST`, it checks `docker info` on that endpoint
instead of requiring `colima status` to succeed for the default profile.
Neither mode changes your global context. Colima and Rancher Desktop are open-source
alternatives; Docker Desktop and OrbStack have the separate licensing conditions
described above.

## Per-engine verification checklist

Run these separately for each engine, using a separate `--dir` if comparing them:

1. Confirm the engine responds to `docker info` or `podman info` and run its
   disposable `hello-world` smoke test.
2. Run `scripts/launch.sh <skill> --dry-run`, review the execution summary, then
   launch with `--engine docker` or `--engine podman` and `--no-shell`.
3. Confirm lifecycle exit status, expected tools, and published ports using
   that engine's `ps`, `exec`, and `port` commands. A published port is not proof
   an application is listening; verify the actual service when relevant.
4. Run `scripts/launch.sh <skill> --engine <engine> --down`. Check its containers
   are gone, while your workspace remains. Record the ref, architecture, engine,
   overrides and any failures instead of transferring a Docker result to Podman.

### Restricted mount check

To check a real engine without running an upstream exercise, review the
[local fixture](../test/fixtures/restricted-mounts.json), then run this in
Bash from the launcher checkout. The origin is a label for a disposable Git
repository; nothing is cloned. Consent at the prompt only after reviewing
the summary. Leave token forwarding off.

```bash
(
set -eu
trial=$(mktemp -d "$HOME/skills-check.XXXXXXXX")
echo "Disposable directory: $trial"
dir="$(cd "$trial" && pwd -P)/mount fixture"
git init -q "$dir"
git -C "$dir" remote add origin https://github.com/not-trusted/fixture.git
cp test/fixtures/restricted-mounts.json "$dir/.devcontainer.json"
git -C "$dir" add .devcontainer.json
args=(not-trusted/fixture --dir "$dir" --engine docker)
trap 'scripts/launch.sh "${args[@]}" --down' EXIT
scripts/launch.sh "${args[@]}" --no-shell
id=$(docker ps -q --filter "label=skills.launcher.workspace=$dir")
docker inspect --format '{{json .Mounts}}' "$id"
)
```

The initializer would fail if run on the host. The container hook checks the
image's `vscode` user, workspace name substitution, absence of `GH_TOKEN` and
identical content at all three paths. Check that the engine reports only
the workspace as a bind source, with `/workspace` writable and `/snapshot`
and `/volume` read-only. Remove the disposable directory after inspection.
For Podman, replace `docker` in all three commands with `podman`. For Colima,
select `--engine colima` and run `docker ps` and `docker inspect` against
that same profile's socket, not a different Docker context.

## Troubleshooting and verification boundaries

| Symptom | Next step |
| --- | --- |
| Engine command not found | Finish installation, open a new terminal, and check the CLI is on that shell's `PATH`. |
| Docker cannot connect | Open Docker Desktop or start the Linux service. Inspect `docker context ls` and any existing `DOCKER_HOST` override before changing connections. |
| Podman cannot connect on macOS/Windows | Check `podman machine list`, start the intended machine, and inspect `podman system connection list`. |
| Compose provider missing | Complete that engine's Compose setup above; installing an engine alone may not install a provider. |
| Workspace permission errors with rootless Podman | Review the mount and UID/GID mappings. Do not use `chmod -R 777` or switch to rootful mode as a blanket fix. |
| Docker-in-Docker or privileged Feature fails with Podman | Treat this as an exercise-specific compatibility check. Rootful mode can change privileges and visible container storage; do not enable it automatically or promise it fixes the Feature. |
| A browser cannot reach the exercise | Check `docker ps` or `podman ps` for published ports. Prefer a loopback-bound high host port; avoid exposing unauthenticated services to the network. |
| No matching image architecture or a slow build | Check arm64 versus amd64 support. Prefer a native-architecture image rather than assuming emulation works. |

Podman setup is documented from upstream sources but has **not yet been
validated against this project's pilot exercises**. An engine smoke check is
not a claim that every exercise, Compose file, or privileged Feature works.
Record Docker and Podman exercise results separately.

Podman Desktop manages containers; its machine is not a ready-to-use guest
desktop for the GitHub Copilot app. Run Copilot natively on the host, or use a
separate desktop VM if you need to isolate the entire app.
