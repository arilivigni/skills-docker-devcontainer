# skills-docker-devcontainer

Run a GitHub Skills exercise in a Codespace-like container without Codespaces.

Each exercise (repos in the [skills org](https://github.com/skills) with the `skills-course` topic) ships its own `.devcontainer/` with a Docker image, optional features and lifecycle scripts (`postCreate`, `postStart`, ...). Instead of duplicating those, `scripts/launch.sh` clones the exercise and starts that exact devcontainer with the open-source [Dev Containers CLI](https://github.com/devcontainers/cli).

The exercise's Actions workflows still run on GitHub, so push your work to your copy of the exercise as usual.

## Install and set up a container engine

Choose **Docker** or **Podman**; you do not need both.

| Option | Install and setup directions | Check the engine is running |
| --- | --- | --- |
| Docker Desktop, or Docker Engine on Linux | [Set up Docker](docs/container-engines.md#option-a-docker) | `docker info` |
| Podman, with optional Podman Desktop GUI | [Set up Podman](docs/container-engines.md#option-b-podman-and-podman-desktop) | `podman info` |

The [container engine guide](docs/container-engines.md) includes macOS, Windows,
and Linux installation links, startup steps, test-container commands, Compose
setup, licensing notes, and troubleshooting. Both routes also need Git, Node.js
with `npx`, and Bash. GitHub CLI (`gh`) is optional for launching public exercises
and required by `scripts/list-exercises.sh`.

The current `launch.sh` uses Docker. For Podman, use the guide's
[explicit Dev Containers CLI commands](docs/container-engines.md#run-an-exercise-with-either-engine).
Podman setup is documented but has not yet been validated against the pilot exercises.

## Usage with the Docker launcher

```bash
scripts/list-exercises.sh                                   # find exercises
scripts/launch.sh build-applications-w-copilot-agent-mode   # skills/<name> template
scripts/launch.sh my-user/my-exercise-copy                  # your copy of an exercise
scripts/launch.sh <exercise> --no-shell                     # start without opening a shell
```
The repo is cloned to `./exercises/<name>` (override with `--dir`). `GH_TOKEN` (or your `gh` login) is forwarded into the container.

With VS Code you can instead open `exercises/<name>` and run **Dev Containers: Reopen in Container**.
For Podman, first configure the extension's Docker Path as described in the
[engine guide](docs/container-engines.md#optional-vs-code-setup).

## Exercise images (as of writing)
| Image | Exercises |
| --- | --- |
| `devcontainers/base:jammy` | build-applications-w-copilot-agent-mode, customize-your-github-copilot-experience, copilot-code-review, reusable-workflows, ... |
| `devcontainers/python:3.13` | getting-started-with-github-copilot, test-with-actions, ... |
| `devcontainers/javascript-node:*` | create-ai-powered-actions, create-applications-with-the-copilot-cli, ... |
| `devcontainers/universal:2` | write-javascript-actions, agent-orchestration-build-your-ai-dream-team (large image) |

Roughly 20 of the ~39 exercises define a devcontainer; the rest are Actions/Markdown-only and need no environment.

## Limitations
- Codespaces-only variables and commands do not exist outside Codespaces (for example `${RepositoryName}` in `introduction-to-git`, or `gh cs ports ...` in `your-first-extension-for-github-copilot`).
- No prebuilds or automatic HTTPS port forwarding; ports listed in `forwardPorts` are not published automatically.
