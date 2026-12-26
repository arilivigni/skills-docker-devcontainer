import { spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { resolveInput, selectConfig } from './resolver.mjs';
import { parseJSONC } from './jsonc.mjs';
import { applyPolicy, summary } from './policy.mjs';

export function command(executable, args, { env = process.env, optional = false } = {}) {
  const result = spawnSync(executable, args, { encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 });
  if (result.error?.code === 'ENOENT') {
    if (optional) return undefined;
    throw new Error(`Missing required tool: ${executable}. See docs/container-engines.md.`);
  }
  if (result.error || result.status !== 0) {
    if (optional) return undefined;
    throw new Error(`${executable} failed: ${result.error?.message || result.stderr?.trim() || `exit ${result.status}`}`);
  }
  return result.stdout.trim();
}

export function authenticatedGh() {
  return command('gh', ['auth', 'status'], { optional: true }) !== undefined;
}

export async function github(endpoint, useGh) {
  if (useGh) return JSON.parse(command('gh', ['api', endpoint]));
  const response = await fetch(`https://api.github.com/${endpoint}`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'skills-docker-devcontainer' },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`GitHub API ${response.status} for ${endpoint}. Authenticate gh for private repositories or higher rate limits.`);
  return response.json();
}

export async function remoteTree(repository, useGh) {
  let ref = repository.ref;
  if (!ref) ref = (await github(`repos/${repository.slug}`, useGh)).default_branch;
  const tree = await github(`repos/${repository.slug}/git/trees/${encodeURIComponent(ref)}?recursive=1`, useGh);
  if (tree.truncated) throw new Error('GitHub returned a truncated repository tree; cannot safely locate every config.');
  return tree.tree;
}

export async function remoteConfig(repository, configName, useGh) {
  const tree = await remoteTree(repository, useGh);
  const selected = selectConfig(tree.filter(entry => entry.type === 'blob').map(entry => entry.path), configName);
  if (!selected) return {};
  const entry = tree.find(item => item.path === selected);
  if (entry.mode === '120000') throw new Error('Symlinked devcontainer configs are not supported.');
  const blob = await github(`repos/${repository.slug}/git/blobs/${entry.sha}`, useGh);
  return { relative: selected, config: parseJSONC(Buffer.from(blob.content, 'base64').toString('utf8'), selected) };
}

export function fetchWorkspace(repository, workspace, useGh) {
  if (!fs.existsSync(workspace)) {
    fs.mkdirSync(path.dirname(workspace), { recursive: true });
    if (useGh) command('gh', ['repo', 'clone', repository.slug, workspace, '--', '--depth', '1']);
    else command('git', ['clone', '--depth', '1', `https://github.com/${repository.slug}.git`, workspace]);
    if (repository.ref) {
      command('git', ['-C', workspace, 'fetch', '--depth', '1', 'origin', repository.ref]);
      command('git', ['-C', workspace, 'checkout', '--detach', 'FETCH_HEAD']);
    }
  } else {
    if (!fs.existsSync(path.join(workspace, '.git'))) throw new Error(`Refusing to reuse a non-repository directory: ${workspace}`);
    const origin = command('git', ['-C', workspace, 'remote', 'get-url', 'origin']);
    if (resolveInput(origin).slug.toLowerCase() !== repository.slug.toLowerCase()) {
      throw new Error('Workspace origin does not match the requested repository. Choose a different --dir.');
    }
    if (repository.ref) {
      command('git', ['-C', workspace, 'fetch', '--depth', '1', 'origin', repository.ref]);
      const head = command('git', ['-C', workspace, 'rev-parse', 'HEAD']);
      const requested = command('git', ['-C', workspace, 'rev-parse', 'FETCH_HEAD']);
      if (head !== requested) throw new Error('Existing workspace is at a different ref; use a new --dir. No files were changed.');
    }
  }
  return fs.realpathSync(workspace);
}

export function localConfig(workspace, configName) {
  const files = command('git', ['-C', workspace, 'ls-files', '-z']).split('\0');
  const relative = selectConfig(files, configName);
  if (!relative) return {};
  const absolute = path.join(workspace, relative);
  const resolved = fs.realpathSync(absolute);
  const rel = path.relative(fs.realpathSync(workspace), resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel) || fs.lstatSync(absolute).isSymbolicLink()) {
    throw new Error('Config must be a regular file inside the workspace.');
  }
  return { relative, absolute, config: parseJSONC(fs.readFileSync(absolute, 'utf8'), relative) };
}

export function engineSettings(engine, env = process.env) {
  const dockerPath = engine === 'podman' ? 'podman' : 'docker';
  const childEnv = { ...env };
  try {
    if (engine === 'colima') {
      command('colima', ['status']);
      if (!childEnv.DOCKER_HOST) childEnv.DOCKER_HOST = `unix://${path.join(os.homedir(), '.colima/default/docker.sock')}`;
    }
    command(dockerPath, ['info'], { env: childEnv });
  } catch (error) {
    const hint = engine === 'podman'
      ? 'On macOS/Windows run `podman machine start` (initialize once with `podman machine init` if needed); on Linux check `podman info`.'
      : engine === 'colima' ? 'Run `colima start` and check DOCKER_HOST.'
        : 'Open Docker Desktop (`open -a Docker` on macOS), or start Docker Engine on Linux.';
    throw new Error(`${error.message}\n${hint}\nSetup: docs/container-engines.md`);
  }
  return { dockerPath, env: childEnv };
}

export function managedContainers(engine, workspace, slug) {
  const ids = command(engine.dockerPath, ['ps', '-aq',
    '--filter', `label=skills.launcher.workspace=${workspace}`,
    '--filter', `label=skills.launcher.repository=${slug.toLowerCase()}`], engine);
  const compose = command(engine.dockerPath, ['ps', '-aq',
    '--filter', `label=com.docker.compose.project=${composeProject(workspace)}`], engine);
  return [...new Set([ids, compose].join(' ').split(/\s+/).filter(Boolean))];
}

export function composeProject(workspace) {
  return `skills-${createHash('sha256').update(workspace).digest('hex').slice(0, 16)}`;
}

export function statePath(workspace, engine) {
  const target = engine.dockerPath === 'docker'
    ? command('docker', ['context', 'inspect', '--format', '{{.Name}}|{{.Endpoints.docker.Host}}'], engine)
    : engine.env.DOCKER_HOST || engine.env.DOCKER_CONTEXT || 'default';
  const id = createHash('sha256').update(`${engine.dockerPath}|${target}`).digest('hex').slice(0, 16);
  return path.join(command('git', ['-C', workspace, 'rev-parse', '--absolute-git-dir']), `skills-launcher-${id}.json`);
}

export function composePublications(config, configDir, workspace, engine) {
  if (!config.dockerComposeFile) return [];
  const files = Array.isArray(config.dockerComposeFile) ? config.dockerComposeFile : [config.dockerComposeFile];
  const args = files.flatMap(file => ['-f', path.resolve(configDir, file.replaceAll('${localWorkspaceFolder}', workspace))]);
  const merged = JSON.parse(command(engine.dockerPath, ['compose', ...args, 'config', '--format', 'json'], engine));
  return Object.entries(merged.services).flatMap(([service, definition]) =>
    (definition.ports || []).filter(port => port.published && port.protocol !== 'udp').map(port => {
      if (!/^\d+$/.test(String(port.published))) throw new Error('Compose port ranges require an explicit local override.');
      return { service, container: +port.target, host: +port.published };
    }));
}

export function inspectMetadata(config, common, engine, context, repository, policy) {
  const env = { ...engine.env, npm_config_loglevel: 'error' };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  if (config.image) {
    if (typeof config.image !== 'string' || !/^[a-z\d][a-z\d._:/@-]*$/i.test(config.image)) {
      throw new Error('Invalid image reference.');
    }
    if (command(engine.dockerPath, ['image', 'inspect', config.image], { env, optional: true }) === undefined) {
      console.log(`Inspecting image metadata before restricted execution: ${config.image}`);
      command(engine.dockerPath, ['pull', config.image], { env });
    }
    const images = JSON.parse(command(engine.dockerPath, ['image', 'inspect', config.image], { env }));
    const metadata = JSON.parse(images[0].Config.Labels?.['devcontainer.metadata'] || '[]');
    for (const entry of Array.isArray(metadata) ? metadata : [metadata]) applyPolicy(entry, context);
  }
  const inspection = JSON.parse(command('npx', ['--yes', '@devcontainers/cli', 'read-configuration',
    ...common, '--include-merged-configuration', '--include-features-configuration'], { env }));
  if (!inspection.mergedConfiguration) throw new Error('CLI did not return merged metadata; restricted execution refused.');
  for (const set of inspection.featuresConfiguration?.featureSets || []) {
    for (const feature of set.features || []) applyPolicy(feature, context);
  }
  applyPolicy(inspection.mergedConfiguration, context);
  console.log('Resolved image/Feature policy:\n' + summary(inspection.mergedConfiguration, repository, policy));
}

const marker = '// Generated by skills-docker-devcontainer; local only.\n';
export function writeAdapters(workspace, configPath, adapted) {
  const outputs = [[path.join(path.dirname(configPath), 'devcontainer.local.json'), marker + JSON.stringify(adapted.config, null, 2) + '\n']];
  if (adapted.compose) outputs.push([path.join(path.dirname(configPath), 'compose.local.json'),
    JSON.stringify({ 'x-skills-launcher': true, ...adapted.compose }, null, 2) + '\n']);
  for (const [file] of outputs) {
    if (command('git', ['-C', workspace, 'ls-files', '--', path.relative(workspace, file)])) {
      throw new Error(`Refusing to overwrite a tracked file: ${file}`);
    }
    if (fs.existsSync(file)) {
      if (fs.lstatSync(file).isSymbolicLink()) throw new Error(`Refusing to overwrite symlink: ${file}`);
      const text = fs.readFileSync(file, 'utf8');
      const ours = file.endsWith('compose.local.json') ? parseJSONC(text)['x-skills-launcher'] === true : text.startsWith(marker);
      if (!ours) throw new Error(`Local adapter already exists and was not generated by this launcher: ${file}`);
    }
  }
  const gitDir = command('git', ['-C', workspace, 'rev-parse', '--absolute-git-dir']);
  const exclude = path.join(gitDir, 'info', 'exclude');
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  const previous = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
  const entries = outputs.map(([file]) => '/' + path.relative(workspace, file).split(path.sep).join('/'));
  fs.appendFileSync(exclude, '\n' + entries.filter(entry => !previous.split('\n').includes(entry)).join('\n') + '\n');
  for (const [file, content] of outputs) fs.writeFileSync(file, content, { mode: 0o600 });
  return outputs[0][0];
}

export async function runCLI(args, { env, token, interactive = false }) {
  const safeEnv = { ...env, npm_config_loglevel: 'error' };
  delete safeEnv.GH_TOKEN;
  delete safeEnv.GITHUB_TOKEN;
  // Tokens reach only explicit --remote-env, never the host initializer's environment.
  const child = spawn('npx', ['--yes', '@devcontainers/cli', ...args], {
    env: safeEnv, stdio: interactive ? 'inherit' : ['inherit', 'pipe', 'pipe'],
  });
  if (!interactive) {
    for (const [stream, target] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      let pending = '';
      const redact = text => token ? text.split(token).join('[REDACTED]') : text;
      stream.on('data', data => {
        pending += data.toString();
        const end = pending.lastIndexOf('\n');
        if (end >= 0) {
          target.write(redact(pending.slice(0, end + 1)));
          pending = pending.slice(end + 1);
        }
      });
      stream.on('end', () => { if (pending) target.write(redact(pending)); });
    }
  }
  const status = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => signal ? reject(new Error(`Dev Containers CLI interrupted by ${signal}.`)) : resolve(code));
  });
  if (status !== 0) throw new Error(`Dev Containers CLI failed (exit ${status}). Review the lifecycle/build output above; upstream files were not rewritten.`);
}
