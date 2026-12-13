# skills-docker-devcontainer

Run a GitHub Skills exercise in a Codespace-like container without Codespaces.

Each exercise (repos in the [skills org](https://github.com/skills) with the `skills-course` topic) ships its own `.devcontainer/` with a Docker image, optional features and lifecycle scripts (`postCreate`, `postStart`, ...). Instead of duplicating those, `scripts/launch.sh` clones the exercise and starts that exact devcontainer with the open-source [Dev Containers CLI](https://github.com/devcontainers/cli).

The exercise's Actions workflows still run on GitHub, so push your work to your copy of the exercise as usual.

## Usage
Requires Docker, git and Node.js (`npx`). `gh` is optional.

```bash
scripts/list-exercises.sh                                   # find exercises
scripts/launch.sh build-applications-w-copilot-agent-mode   # skills/<name> template
scripts/launch.sh my-user/my-exercise-copy                  # your copy of an exercise
scripts/launch.sh <exercise> --no-shell                     # start without opening a shell
```
The repo is cloned to `./exercises/<name>` (override with `--dir`). `GH_TOKEN` (or your `gh` login) is forwarded into the container.

With VS Code you can instead open `exercises/<name>` and run **Dev Containers: Reopen in Container**.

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
