---
name: run-skills-exercise
description: Inspect and launch a GitHub Skills repository locally with Docker or Podman, respecting owner trust and upstream configurations.
---

1. Accept a skill name, `owner/repo`, or GitHub URL. Starting an exercise creates the
   learner copy `<owner>/skills-<exercise>`; prefer it for exercise work, because bare
   names resolve to the upstream `skills/<exercise>` template. Read `README.md` and use
   `scripts/launch.sh <input> --dry-run` first. Inspect the printed image/build,
   Feature registries, host initializer, lifecycle commands, mounts, ports and privileges.
2. Confirm the requested engine is installed and running. Follow
   `docs/container-engines.md`; do not install software or change engine privileges
   without consent. Docker is the default; use `--engine podman` for Podman.
3. **Never pass `--trust`, add an owner to `SKILLS_TRUSTED_OWNERS`, or grant
   `--forward-token` without the user's explicit consent for that owner/action.**
   `--trust` permits restricted execution, not host initialization or elevated
   privileges. Explain that Features and lifecycle scripts execute code.
4. Run `scripts/launch.sh <input> --no-shell` with the approved engine/ref/config
   selection. Do not edit the upstream devcontainer or scripts. Overrides are
   local and opt-in; explain any `--override`/`--override-file` before using it.
5. Interpret nonzero exits as failures. Separate engine, registry/network,
   architecture, build, policy, port-conflict and lifecycle failures. A repository
   without a devcontainer is a successful no-environment result, not a failed launch.
   Never report a container as verified from a dry run alone.
6. Use `--rebuild` only when recreating the environment is intended. Use `--down`
   to remove only this launcher's containers; leave workspaces and volumes intact.
