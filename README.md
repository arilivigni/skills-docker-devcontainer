# skills-docker-devcontainer

Template showing how to run a GitHub Skills exercise environment without Codespaces.
The Actions workflows that drive the exercise run on GitHub, so only the editing environment changes.

## Option 1: VS Code Dev Containers (closest to Codespaces)
1. Install Docker and the "Dev Containers" extension.
2. Clone your exercise repo (it contains `.devcontainer/`).
3. Run **Dev Containers: Reopen in Container**.

## Option 2: Dev Containers CLI
```bash
npm i -g @devcontainers/cli
devcontainer up --workspace-folder .
devcontainer exec --workspace-folder . bash
```

## Option 3: Plain Docker
```bash
export GH_TOKEN=...   # optional, for gh/git push
./run.sh
```
Ports 3000, 5173 and 8080 are published to the host.

## Notes
- Base image `mcr.microsoft.com/devcontainers/base:jammy` (same as skills/customize-your-github-copilot-experience), with Node LTS and Python via devcontainer features (installed in the Dockerfile for plain Docker).
- `.devcontainer/setup.sh` mirrors `postCreateCommand`.
- Not provided: prebuilds, automatic HTTPS port forwarding, Codespaces secrets. Publish the image to a registry (e.g. GHCR) for faster starts.
- Copy `.devcontainer/` and `run.sh` into an exercise repo to use them.
