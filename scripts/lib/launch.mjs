import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { createHash } from 'node:crypto';
import { parseArgs, resolveInput, workspacePath } from './resolver.mjs';
import { parseConfigObject, mergePatch } from './jsonc.mjs';
import { trustedOwners, trustDecision, applyPolicy, summary } from './policy.mjs';
import { adaptConfig } from './adapter.mjs';
import { command, hostPath, githubCLI, authenticatedGh, remoteConfig, fetchWorkspace, verifyWorkspaceOrigin,
  checkWorkspaceIdentity, localConfig,
  readLauncherFile, writeLauncherFile, engineSettings, cliSettings, managedContainers, writeAdapters, withCLIOverride, runCLI,
  statePath, composeProject, resolveComposeConfig, composePublications, inspectMetadata } from './runtime.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const help = `Usage: scripts/launch.sh <skill|owner/repo|GitHub URL> [flags]
Bare names use owner "skills" (the upstream template); HTTPS /tree/<ref> and
SSH clone URLs work. Your learner copy is <your-username>/skills-<exercise>.

  --ref <branch|tag|SHA>   Select a ref (existing workspaces are never reset)
  --dir <path>             Workspace (default: workspaces/<owner>/<repo>)
  --engine docker|podman|colima
  --config-name <name>     Choose .devcontainer/<name>/devcontainer.json
  --trust                 Consent to restricted execution of a reviewed workspace
  --forward-token         Explicitly allow GH_TOKEN for a restricted launch
  --dry-run               GitHub API inspection only: no clone or execution
  --override              Apply optional overrides/<exercise>.json merge patch
  --override-file <path>  Apply an explicit local JSONC merge patch
  --no-shell              Start the container without attaching a shell
  --rebuild               Recreate with a no-cache build
  --down                  Remove this workspace's launcher-managed container(s)
  -h, --help              Show help

SKILLS_TRUSTED_OWNERS=skills,<your-username> replaces the default owner allowlist.
Only launcher-verified clones can use owner trust. Review code before using
--trust; it never enables host initialization, privileges or automatic token
forwarding. Restricted launches require published Features, workspace-root
binds and build contexts. On Windows, use Linux tools in WSL.
Setup and engine differences: docs/container-engines.md`;

let notFoundHint = '';

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) { console.log(help); return; }
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Node.js 20+ is required.');
  const repository = resolveInput(options.input, options.ref);
  if (!options.input.includes('/') && /^skills-/i.test(repository.repo)) {
    notFoundHint = `\nBare names use owner "skills". For your learner copy, include your owner: <your-username>/${repository.repo}`;
  }
  const destination = workspacePath(options, repository);
  const existingWorkspace = fs.existsSync(destination);
  let workspace = existingWorkspace ? fs.realpathSync.native(destination) : destination;
  // All host tools, including Git and gh before consent, inherit this search path.
  process.env.PATH = hostPath(workspace);
  if (options.down) {
    if (existingWorkspace) {
      verifyWorkspaceOrigin(workspace, repository.slug);
      checkWorkspaceIdentity(workspace, repository.slug);
    }
    const engine = engineSettings(options.engine);
    const ids = managedContainers(engine, workspace, repository.slug);
    console.log(`Remove launcher-managed containers for ${repository.slug} in ${workspace}: ${ids.length}. Workspace and volumes are kept.`);
    if (ids.length) command(engine.dockerPath, ['rm', '-f', ...ids], engine);
    return;
  }
  const useGh = authenticatedGh();
  let source;
  let verified;
  if (options.dryRun) source = await remoteConfig(repository, options.configName, useGh);
  else {
    command('git', ['--version']);
    workspace = await fetchWorkspace(repository, workspace, useGh);
    verified = checkWorkspaceIdentity(workspace, repository.slug);
    source = localConfig(workspace, options.configName);
  }
  if (source.relative === undefined) { console.log(`${repository.slug}: no devcontainer config; this exercise needs no local environment.`); return; }
  let config = source.config;
  if (options.override || options.overrideFile) {
    // Learner copies are named skills-<exercise>; supplied overrides use the upstream <exercise> name.
    const names = [...new Set([repository.repo, repository.repo.replace(/^skills-/i, '')])];
    const candidates = options.overrideFile ? [path.resolve(options.overrideFile)]
      : names.map(name => path.join(root, 'overrides', `${name}.json`));
    let file;
    let patch;
    for (file of candidates) {
      // Guard nested paths under either spelling of the workspace, not just the patch's final component.
      const base = options.overrideFile
        ? [destination, workspace].find(dir => file.startsWith(dir + path.sep)) ?? path.dirname(file)
        : root;
      patch = readLauncherFile(base, file);
      if (patch !== undefined) break;
    }
    if (patch === undefined) throw new Error(`Override file not found: ${candidates.join(' or ')}`);
    config = mergePatch(config, parseConfigObject(patch, file));
    console.log(`Explicit local override: ${file}`);
  }
  const owners = trustedOwners(process.env.SKILLS_TRUSTED_OWNERS);
  if (!options.dryRun && !verified && owners.includes(repository.owner.toLowerCase())) {
    console.warn('WARNING: This clone is unverified or was opened under restrictions. Review it before consenting or use a new --dir for a fresh clone.');
  }
  let policy = trustDecision(repository.owner, { owners: options.dryRun || verified ? owners : [],
    consent: options.trust, forwardToken: options.forwardToken });
  console.log(`Config: ${source.relative}\n${summary(config, repository, policy)}`);
  let checked;
  const policyContext = { trusted: policy.trusted, workspace, configDir: path.resolve(workspace, path.dirname(source.relative)) };
  try { checked = applyPolicy(config, policyContext); }
  catch (error) {
    if (!options.dryRun) throw error;
    console.log(`Launch would be BLOCKED: ${error.message}`);
    return;
  }
  for (const warning of checked.warnings) console.warn(`WARNING: ${warning}`);
  if (options.dryRun) {
    let examplePort = 49152;
    const adapted = await adaptConfig(checked.config, { repository, allocate: async port => port || examplePort++ });
    console.log(`Planned publications (availability checked at launch): ${JSON.stringify(adapted.ports)}`);
    console.log('Dry run only: no files cloned or written, no engine or lifecycle commands executed.');
    return;
  }
  if (!policy.allowed) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error(`This workspace for ${repository.slug} is not trusted. Non-interactive execution refused; obtain consent then use --trust.`);
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await prompt.question(`Run code from ${repository.owner} under the restrictions above? Type "${repository.owner}" to consent: `);
      if (answer !== repository.owner) throw new Error('Trust was not granted; nothing executed.');
      policy = { ...policy, allowed: true };
    } finally { prompt.close(); }
  }
  const engine = engineSettings(options.engine);
  engine.env.COMPOSE_PROJECT_NAME = composeProject(workspace, repository.slug);
  const launchConfig = resolveComposeConfig(checked.config, workspace, engine);
  const stateFile = statePath({ ...policyContext, slug: repository.slug }, engine);
  const stateRoot = policy.trusted ? workspace : path.dirname(stateFile);
  const cli = cliSettings(engine, policyContext, policy.trusted ? root : stateRoot);
  command('npx', ['--version'], cli);
  const existing = managedContainers(engine, workspace, repository.slug);
  if (existing.length && options.rebuild) {
    // Free our own published ports before availability checks. Never touch other containers.
    command(engine.dockerPath, ['rm', '-f', ...existing], engine);
  }
  const user = useGh ? githubCLI(['api', 'user', '--jq', '.login']) : undefined;
  const composePorts = composePublications(launchConfig, policyContext.configDir, workspace, engine);
  // Match the container labels, not the casing or ref spelling used to select this checkout.
  const slug = repository.slug.toLowerCase();
  const [owner, repo] = slug.split('/');
  const identity = { owner, repo, slug };
  const fingerprint = createHash('sha256').update(JSON.stringify({
    config: launchConfig, source: source.relative, repository: identity, user, composePorts,
    trusted: policy.trusted, forwardToken: policy.forwardToken,
  })).digest('hex');
  let cachedHosts;
  if (existing.length && !options.rebuild) {
    const text = readLauncherFile(stateRoot, stateFile);
    const previous = text === undefined ? undefined : JSON.parse(text);
    if (previous?.fingerprint !== fingerprint || !Array.isArray(previous.cachedHosts)) {
      throw new Error('Configuration, trust policy or cached ports changed for an existing container. Use --rebuild to apply it.');
    }
    cachedHosts = previous.cachedHosts;
  }
  // Never load executable configuration from cached state.
  const adapted = await adaptConfig(launchConfig, { repository: identity, user, composePorts, cachedHosts });
  for (const warning of adapted.warnings) console.warn(`WARNING: ${warning}`);
  const local = policy.trusted ? writeAdapters(workspace, source.absolute, adapted) : undefined;
  const state = { fingerprint, cachedHosts: adapted.ports.map(port => port.host) };
  writeLauncherFile(stateRoot, stateFile, JSON.stringify(state, null, 2) + '\n');
  let token;
  if (policy.forwardToken) token = process.env.GH_TOKEN || (useGh ? githubCLI(['auth', 'token']) : undefined);
  if (policy.forwardToken && !token) console.warn('WARNING: no GH_TOKEN/gh credential available; token will not be forwarded.');
  await withCLIOverride({ ...policyContext, stateRoot }, local, adapted.config, async (override, context) => {
    // The CLI locates its lockfile beside --config, not --override-config.
    const configArgs = context.featureLock ? ['--config', override] : ['--config', source.absolute, '--override-config', override];
    const common = ['--workspace-folder', workspace, ...configArgs,
      '--docker-path', engine.dockerPath, '--id-label', `skills.launcher.workspace=${workspace}`,
      '--id-label', `skills.launcher.repository=${slug}`];
    if (!policy.trusted) {
      common.push('--mount-workspace-git-root=false');
      inspectMetadata(adapted.config, common, cli, context, repository, policy);
    }
    if (token) common.push('--remote-env', `GH_TOKEN=${token}`);
    console.log(`Local publications: ${JSON.stringify(adapted.ports)}`);
    if (existing.length && !options.rebuild) console.warn('WARNING: reusing an existing container; use --rebuild to apply image, environment or port changes.');
    const up = ['up', ...common];
    if (context.featureLock) up.push('--frozen-lockfile');
    if (options.rebuild) up.push('--remove-existing-container', '--build-no-cache');
    await runCLI(up, { ...cli, token });
    console.log(`Exercise ready in ${workspace}`);
    if (!options.noShell) await runCLI(['exec', ...common, 'bash'], { ...cli, token, interactive: true });
  });
}

main().catch(error => {
  console.error(`Error: ${error.message}${/\b(?:HTTP|GitHub API)\s+404\b/i.test(error.message) ? notFoundHint : ''}`);
  process.exitCode = 1;
});
