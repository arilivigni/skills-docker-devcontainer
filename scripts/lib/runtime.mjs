import { spawnSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { resolveInput, selectConfig } from './resolver.mjs';
import { parseJSONC, parseConfigObject } from './jsonc.mjs';
import { applyPolicy, summary } from './policy.mjs';
import { requestedPorts } from './adapter.mjs';

export function command(executable, args, { env = process.env, cwd, input, timeout, optional = false } = {}) {
  const result = spawnSync(executable, args, {
    encoding: 'utf8', env, cwd, input, timeout, killSignal: timeout ? 'SIGKILL' : undefined, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error?.code === 'ENOENT') {
    if (optional) return undefined;
    throw new Error(`Missing required tool: ${executable}. See docs/container-engines.md.`);
  }
  if (result.error || result.status !== 0) {
    if (optional) return undefined;
    if (result.error?.code === 'ETIMEDOUT') throw new Error(`${executable} timed out after ${timeout} ms.`);
    throw new Error(`${executable} failed: ${result.error?.message || result.stderr?.trim() || `exit ${result.status}`}`);
  }
  return result.stdout.trim();
}

export function githubCLI(args, { optional = false } = {}) {
  // Search uses GH_HOST, while auth status checks every host unless explicitly scoped.
  const env = { ...process.env, GH_HOST: 'github.com' };
  delete env.GH_REPO;
  const host = args[0] === 'api' || args[0] === 'auth' ? ['--hostname', env.GH_HOST] : [];
  return command('gh', [...args, ...host], { env, optional });
}

export function authenticatedGh() {
  return githubCLI(['auth', 'status'], { optional: true }) !== undefined;
}

export async function github(endpoint, useGh) {
  if (useGh) return JSON.parse(githubCLI(['api', endpoint]));
  const response = await fetch(`https://api.github.com/${endpoint}`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'skills-docker-devcontainer' },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`GitHub API ${response.status} for ${endpoint}. Authenticate gh for private repositories or higher rate limits.`);
  return response.json();
}

async function repositoryInfo(slug, useGh) {
  // Git can retain the requested origin even when GitHub serves a transferred repository.
  const info = await github(`repos/${slug}`, useGh);
  const owner = info?.owner?.login;
  if (typeof owner !== 'string' || owner.toLowerCase() !== slug.split('/')[0].toLowerCase()) {
    throw new Error('GitHub did not confirm the requested owner. For a transferred repository, use its current owner/name and a new --dir.');
  }
  if (!Number.isSafeInteger(info.id) || info.id < 1) throw new Error('GitHub did not return a valid repository ID.');
  return info;
}

export async function remoteTree(repository, useGh) {
  const info = await repositoryInfo(repository.slug, useGh);
  const ref = repository.ref || info.default_branch;
  const tree = await github(`repos/${repository.slug}/git/trees/${encodeURIComponent(ref)}?recursive=1`, useGh);
  if (tree.truncated) throw new Error('GitHub returned a truncated repository tree; cannot safely locate every config.');
  return tree.tree;
}

export async function remoteConfig(repository, configName, useGh) {
  const tree = await remoteTree(repository, useGh);
  const relative = selectConfig(tree.filter(entry => entry.type === 'blob').map(entry => entry.path), configName);
  if (!relative) return {};
  return { relative, config: await readConfigBlob(repository, tree, relative, useGh) };
}

export async function readConfigBlob(repository, tree, relative, useGh) {
  const entry = tree.find(item => item.path === relative);
  if (entry.mode === '120000') {
    throw new Error(`Symlinked devcontainer configs are not supported: ${repository.slug}/${relative}`);
  }
  const blob = await github(`repos/${repository.slug}/git/blobs/${entry.sha}`, useGh);
  return parseConfigObject(Buffer.from(blob.content, 'base64').toString('utf8'), relative);
}

function gitDirectory(workspace) {
  const dir = path.join(workspace, '.git');
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Expected a standalone clone with a .git directory inside ${workspace}. Choose a different --dir.`);
  }
  return dir;
}

function readWorkspaceGit(workspace, args) {
  // Even a local config include can block on a pipe in the mounted checkout.
  return command('git', ['--no-optional-locks', '-C', workspace, '-c', 'core.hooksPath=/dev/null',
    '-c', 'core.fsmonitor=false', ...args], {
    env: { ...process.env, GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' }, timeout: 5000,
  });
}

export function verifyWorkspaceOrigin(workspace, slug) {
  gitDirectory(workspace);
  const origin = readWorkspaceGit(workspace, ['remote', 'get-url', 'origin']);
  if ((!origin.startsWith('https://') && !origin.startsWith('git@')) ||
      resolveInput(origin).slug.toLowerCase() !== slug.toLowerCase()) {
    throw new Error('Workspace origin does not match the requested github.com repository. Choose a different --dir.');
  }
}

export async function fetchWorkspace(repository, workspace, useGh) {
  // Resolve an existing ancestor before creating directories for a new clone.
  let ancestor = workspace;
  while (!fs.lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = path.dirname(ancestor);
  workspace = path.resolve(fs.realpathSync.native(ancestor), path.relative(ancestor, workspace));
  assertSeparateWorkspace(workspace);
  const existing = fs.existsSync(workspace);
  let initial;
  if (!existing) {
    initial = await repositoryInfo(repository.slug, useGh);
    fs.mkdirSync(path.dirname(workspace), { recursive: true });
    if (useGh) githubCLI(['repo', 'clone', `github.com/${repository.slug}`, workspace, '--', '--depth', '1']);
    else command('git', ['clone', '--depth', '1', `https://github.com/${repository.slug}.git`, workspace]);
  }
  verifyWorkspaceOrigin(workspace, repository.slug);
  if (repository.ref) {
    if (!existing) {
      command('git', ['-C', workspace, 'fetch', '--depth', '1', 'origin', repository.ref]);
      command('git', ['-C', workspace, 'checkout', '--detach', 'FETCH_HEAD']);
    } else {
      const head = readWorkspaceGit(workspace, ['rev-parse', '--verify', 'HEAD']);
      const requested = await github(`repos/${repository.slug}/commits/${encodeURIComponent(repository.ref)}`, useGh);
      if (head !== requested.sha) throw new Error('Existing workspace is at a different ref; use a new --dir. No files were changed.');
    }
  }
  workspace = fs.realpathSync.native(workspace);
  if (!existing || checkWorkspaceIdentity(workspace, repository.slug)) {
    const current = await repositoryInfo(repository.slug, useGh);
    if (initial && current.id !== initial.id) throw new Error('GitHub repository changed during cloning. Choose a new --dir.');
  }
  if (!existing) {
    // Only a clone we actually acquired can establish provenance. Never promote a reused checkout.
    const { dir, record, previous, clone } = workspaceRecord(workspace, repository.slug, true);
    if (previous === undefined) {
      withLauncherFile(dir, record, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
        fd => fs.writeFileSync(fd, clone));
    }
  }
  return workspace;
}

export function localConfig(workspace, configName) {
  const files = readWorkspaceGit(workspace, ['ls-files', '-z']).split('\0');
  const relative = selectConfig(files, configName);
  if (!relative) return {};
  const absolute = path.join(workspace, relative);
  const text = readLauncherFile(workspace, absolute);
  if (text === undefined) throw new Error(`Tracked devcontainer config not found: ${relative}`);
  return { relative, absolute, config: parseConfigObject(text, relative) };
}

export function engineSettings(engine, env = process.env) {
  const dockerPath = engine === 'podman' ? 'podman' : 'docker';
  const childEnv = { ...env };
  try {
    if (engine === 'colima') {
      delete childEnv.DOCKER_CONTEXT;
      if (!childEnv.DOCKER_HOST) {
        childEnv.DOCKER_HOST = `unix://${path.join(os.homedir(), '.colima/default/docker.sock')}`;
        command('colima', ['status'], { env: childEnv });
      }
    }
    command(dockerPath, ['info'], { env: childEnv });
  } catch (error) {
    const hint = engine === 'podman'
      ? 'On macOS/Windows run `podman machine start` (initialize once with `podman machine init` if needed); on Linux check `podman info`.'
      : engine === 'colima' ? 'Start the selected Colima profile (`colima start` for the default) and check DOCKER_HOST.'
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
    '--filter', `label=com.docker.compose.project=${composeProject(workspace, slug)}`], engine);
  return [...new Set([ids, compose].join(' ').split(/\s+/).filter(Boolean))];
}

export function composeProject(workspace, slug) {
  const identity = JSON.stringify([workspace, slug.toLowerCase()]);
  return `skills-${createHash('sha256').update(identity).digest('hex').slice(0, 16)}`;
}

function podmanTarget(engine) {
  const { CONTAINER_CONNECTION: name, CONTAINER_HOST: host } = engine.env;
  if (!name && host) return host;
  const connections = JSON.parse(command('podman', ['system', 'connection', 'list', '--format', 'json'], engine));
  const selected = connections.find(connection => name ? connection.Name === name : connection.Default);
  if (!name && !selected) return 'local';
  if (!selected?.URI) throw new Error('Cannot resolve the selected Podman connection. Check `podman system connection list`.');
  return `${selected.Name}|${selected.URI}`;
}

function outsideWorkspace(workspace, directory) {
  const relative = path.relative(workspace, directory);
  return path.isAbsolute(relative) || relative.split(path.sep)[0] === '..';
}

export function hostPath(workspace) {
  const dirs = (process.env.PATH ?? '').split(path.delimiter)
    .filter(dir => path.isAbsolute(dir) && fs.existsSync(dir))
    .map(dir => fs.realpathSync(dir))
    .filter(dir => !dir.includes(path.delimiter) && outsideWorkspace(workspace, dir));
  // An empty PATH can cause executable lookup to fall back to the current directory.
  if (!dirs.length) throw new Error('PATH must include host tool directories outside the exercise workspace.');
  return dirs.join(path.delimiter);
}

function privateStateDirectory(workspace, create = false) {
  if (typeof process.getuid !== 'function') {
    throw new Error('Workspace provenance requires POSIX file ownership. On Windows, use WSL with Linux-installed Node.js, npx, Git and Bash.');
  }
  const dir = path.join(fs.realpathSync.native(os.homedir()), '.skills-docker-devcontainer');
  if (!outsideWorkspace(workspace, dir)) {
    throw new Error('Workspace records require a private state directory outside the workspace.');
  }
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700)) {
    throw new Error(`Expected a private state directory owned by the current user (mode 0700): ${dir}`);
  }
  return dir;
}

function assertSeparateWorkspace(workspace, dir = privateStateDirectory(workspace)) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith('workspace-') || !name.endsWith('.root')) continue;
    const record = readLauncherFile(dir, path.join(dir, name));
    const end = record?.indexOf('\0') ?? -1;
    if (end < 1 || !path.isAbsolute(record.slice(0, end))) throw new Error(`Invalid private workspace record: ${name}`);
    const root = record.slice(0, end);
    if (workspace !== root && (!outsideWorkspace(root, workspace) || !outsideWorkspace(workspace, root))) {
      throw new Error('Workspace overlaps another recorded workspace. Choose a separate --dir, not a parent or child.');
    }
  }
}

function workspaceRecord(workspace, slug, create = false) {
  const dir = privateStateDirectory(workspace, create);
  // Bash reads only the first NUL-terminated field. Legacy path-only records are never proof of origin.
  const id = createHash('sha256').update(workspace).digest('hex');
  const record = path.join(dir, `workspace-${id}.root`);
  const root = `${workspace}\0`;
  const identity = `${root}${slug.toLowerCase()}\0`;
  const previous = readLauncherFile(dir, record);
  if (create && previous === undefined) assertSeparateWorkspace(workspace, dir);
  if (previous !== undefined && previous !== root && !previous.startsWith(identity)) {
    throw new Error('Recorded workspace identity does not match the requested repository. Choose a different --dir.');
  }
  const { dev, ino, birthtimeNs } = fs.statSync(workspace, { bigint: true });
  return { dir, record, previous, clone: `${identity}${dev}:${ino}:${birthtimeNs}`, restricted: `${identity}restricted` };
}

export function checkWorkspaceIdentity(workspace, slug) {
  const { previous, clone } = workspaceRecord(workspace, slug);
  return previous === clone;
}

export function statePath({ workspace, trusted, slug }, engine) {
  const target = engine.dockerPath === 'docker'
    ? command('docker', ['context', 'inspect', '--format', '{{.Name}}|{{.Endpoints.docker.Host}}'], engine)
    : podmanTarget(engine);
  const key = `${engine.dockerPath}|${target}`;
  const id = createHash('sha256').update(trusted ? key : JSON.stringify([workspace, key])).digest('hex').slice(0, 16);
  let dir;
  if (trusted) dir = gitDirectory(workspace);
  else {
    // Once mounted under restricted policy, even a verified clone must not regain trust on reuse.
    const state = workspaceRecord(workspace, slug, true);
    if (state.previous !== state.restricted) writeLauncherFile(state.dir, state.record, state.restricted);
    dir = state.dir;
  }
  // A concurrent launch could have registered another root during acquisition or consent.
  assertSeparateWorkspace(workspace);
  return path.join(dir, `skills-launcher-${id}.json`);
}

function composeFileSelection(engine, workspace, dotenv) {
  // Let Compose parse dotenv syntax without loading any project files or dumping the host environment.
  const environment = { FILES: '${COMPOSE_FILE-}', SEPARATOR: '${COMPOSE_PATH_SEPARATOR-}' };
  const input = JSON.stringify({ services: { selection: { image: 'scratch', environment } } });
  const output = command(engine.dockerPath, ['compose', '--env-file', dotenv, '-f', '-', 'config', '--format', 'json'],
    { cwd: workspace, env: cliEnvironment(engine.env, true), input });
  const values = JSON.parse(output).services?.selection?.environment;
  if (typeof values?.FILES !== 'string' || typeof values.SEPARATOR !== 'string') {
    throw new Error('Compose did not resolve the workspace .env file selection. Specify dockerComposeFile explicitly.');
  }
  // Compose escapes literal dollars when serializing its model.
  return { files: values.FILES.replaceAll('$$', '$'), separator: values.SEPARATOR.replaceAll('$$', '$') };
}

export function resolveComposeConfig(config, workspace, engine) {
  if (!Array.isArray(config.dockerComposeFile) || config.dockerComposeFile.length) return config;
  // The CLI discovers files relative to the workspace only while dockerComposeFile is empty.
  const dotenv = path.join(workspace, '.env');
  let selection = engine.env.COMPOSE_FILE;
  let separator = engine.env.COMPOSE_PATH_SEPARATOR;
  if (fs.statSync(dotenv, { throwIfNoEntry: false })?.isFile()) {
    // The CLI stops passing --env-file once we append the explicit local override.
    engine.env.COMPOSE_ENV_FILES = dotenv;
    if (!selection || !separator) {
      const resolved = composeFileSelection(engine, workspace, dotenv);
      selection ||= resolved.files;
      separator ||= resolved.separator;
    }
  }
  const files = selection ? selection.split(separator || path.delimiter) : ['docker-compose.yml'];
  if (!selection && fs.statSync(path.join(workspace, 'docker-compose.override.yml'), { throwIfNoEntry: false })?.isFile()) {
    files.push('docker-compose.override.yml');
  }
  return { ...config, dockerComposeFile: files.map(file => path.resolve(workspace, file)) };
}

export function composePublications(config, configDir, workspace, engine) {
  if (!config.dockerComposeFile || !requestedPorts(config).length) return [];
  const files = Array.isArray(config.dockerComposeFile) ? config.dockerComposeFile : [config.dockerComposeFile];
  // Compose is trusted-only. Expand paths once, using the same environment the CLI will see.
  const env = cliEnvironment(engine.env ?? process.env, true);
  const args = files.flatMap(file => {
    const expanded = file.replace(/\$\{([^}]*)\}/g, (token, expression) => {
      const [kind, name, fallback = ''] = expression.split(':');
      if (kind === 'localWorkspaceFolder') return workspace;
      if (kind === 'localWorkspaceFolderBasename') return path.basename(workspace);
      if (kind !== 'localEnv' && kind !== 'env') return token;
      if (name === undefined) throw new Error(`Missing environment variable name in ${token}.`);
      return Object.hasOwn(env, name) ? env[name] : fallback;
    });
    return ['-f', path.resolve(configDir, expanded)];
  });
  const merged = JSON.parse(command(engine.dockerPath, ['compose', ...args, 'config', '--format', 'json'], { env, cwd: workspace }));
  return Object.entries(merged.services).flatMap(([service, definition]) =>
    (definition.ports || []).filter(port => (port.protocol ?? 'tcp').toLowerCase() === 'tcp').map(port => {
      // Both an omitted host port and "0" tell Compose to let the engine choose.
      const published = port.published ?? 0;
      if (!/^\d+$/.test(String(published))) throw new Error('Compose port ranges require an explicit local override.');
      return { service, container: +port.target, host: +published, address: port.host_ip };
    }));
}

function cliEnvironment(env, trusted) {
  // The CLI expands host variables in image metadata before returning it for inspection.
  const safe = trusted ? { ...env } : {};
  if (!trusted) {
    for (const key of ['PATH', 'HOME', 'USER', 'LANG', 'TERM', 'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME',
      'XDG_DATA_HOME', 'SSH_AUTH_SOCK', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH',
      'DOCKER_TLS', 'DOCKER_TLS_VERIFY', 'DOCKER_DEFAULT_PLATFORM', 'CONTAINER_HOST', 'CONTAINER_CONNECTION',
      'CONTAINER_SSHKEY', 'PODMAN_CONNECTIONS_CONF', 'CONTAINERS_CONF', 'CONTAINERS_STORAGE_CONF', 'REGISTRY_AUTH_FILE']) {
      if (env[key] !== undefined) safe[key] = env[key];
    }
  }
  delete safe.GH_TOKEN;
  delete safe.GITHUB_TOKEN;
  delete safe.GH_ENTERPRISE_TOKEN;
  delete safe.GITHUB_ENTERPRISE_TOKEN;
  safe.npm_config_loglevel = 'error';
  return safe;
}

export function cliSettings(engine, { workspace, trusted }, directory) {
  // npx searches its working directory for project configuration and locally installed packages.
  const cwd = fs.realpathSync(directory);
  if (!outsideWorkspace(workspace, cwd)) throw new Error('Run the launcher from a separate checkout outside the exercise workspace.');
  const env = cliEnvironment(engine.env, trusted);
  if (!trusted) {
    if (!outsideWorkspace(workspace, fs.realpathSync(os.tmpdir()))) {
      throw new Error('Restricted launches require a temporary directory outside the workspace. Set TMPDIR.');
    }
    // Even an external TMPDIR can be mounted into a different exercise.
    env.TMPDIR = cwd;
  }
  return { cwd, env, dockerPath: engine.dockerPath };
}

const imageReference = /^[a-z\d][a-z\d._:/@-]*$/i;

function checkHeredocStages(text) {
  const pending = [];
  let continued = '';
  let escape = '\\';
  let preamble = true;
  for (const line of text.split(/\r?\n/)) {
    if (pending.length) {
      // The CLI also scans physical lines for stages, so skipping data only in our parser isn't safe.
      if (/^\s*FROM/im.test(line)) throw new Error('Restricted Dockerfiles cannot contain FROM-like lines in heredoc data.');
      const { name, stripTabs } = pending[0];
      if ((stripTabs ? line.replace(/^\t+/, '') : line) === name) pending.shift();
      continue;
    }
    if (/^\s*#/.test(line)) {
      if (preamble) escape = /^\s*#\s*escape\s*=\s*([\\`])\s*$/i.exec(line)?.[1] ?? escape;
      continue;
    }
    if (!line.trim()) continue;
    preamble = false;
    const part = line.trimEnd();
    if (part.endsWith(escape) && !part.endsWith(escape + escape)) {
      continued += part.slice(0, -1);
      continue;
    }
    const instruction = continued + line;
    continued = '';
    if (!instruction.includes('<<') || !/^\s*(?:ONBUILD\s+)?(?:ADD|COPY|RUN)\s/i.test(instruction)) continue;
    // Only a whole word can open a heredoc, not text inside a quoted shell argument.
    for (const [word] of instruction.matchAll(/(?:[^\s'"\\]|\\.|'[^']*'|"(?:[^"\\]|\\.)*")+/g)) {
      if (!/^\d*<<./.test(word)) continue;
      const marker = /^\d*<<(-?)(['"]?)([\w.-]+)\2$/.exec(word);
      if (!marker) throw new Error('Restricted Dockerfiles require simple literal heredoc delimiters.');
      pending.push({ name: marker[3], stripTabs: marker[1] === '-' });
    }
  }
  if (pending.length) throw new Error('Unterminated heredoc in restricted Dockerfile.');
}

function prepareDockerfile(text, build) {
  checkHeredocStages(text);
  const stages = new Set();
  const images = new Set();
  // Inspect every external stage rather than guessing which build target or ARG will win.
  const error = 'Restricted Dockerfiles require literal FROM image references, optionally followed by AS stage.';
  const content = text.replace(/^[^\S\r\n]*FROM[^\r\n]*/gim, line => {
    const from = /^(\s*FROM\s+)(\S+)(?:(\s+AS\s+)([a-z\d_.-]+))?(\s*)$/i.exec(line);
    if (!from || !imageReference.test(from[2])) throw new Error(error);
    const [, prefix, image, as, alias, trailing] = from;
    // Docker folds stage names; the CLI's metadata lookup is case-sensitive. Never fold an image tag.
    const internal = stages.has(image.toLowerCase());
    if (!internal) images.add(image);
    if (alias) stages.add(alias.toLowerCase());
    return prefix + (internal ? image.toLowerCase() : image) + (alias ? as + alias.toLowerCase() : '') + trailing;
  });
  if (!images.size) throw new Error(error);
  images.delete('scratch'); // Docker's empty base has no registry image or labels.
  if (typeof build.target === 'string' && stages.has(build.target.toLowerCase())) build.target = build.target.toLowerCase();
  return { content, images };
}

function pinnedFeatureSource(source, integrity, cli) {
  const id = source.userFeatureId;
  if (source.type === 'direct-tarball' && id.startsWith('https://') && source.tarballUri === id) return id;
  const ref = source.featureRef;
  if (source.type !== 'oci' || !ref?.registry || !ref.path || !id.includes('/') ||
      source.manifestDigest !== integrity || !source.manifest || (ref.digest && ref.digest !== integrity)) {
    throw new Error('Restricted launches require a verifiable published Feature source and digest.');
  }
  const resolved = `${ref.registry}/${ref.path}@${integrity}`;
  // For tags the CLI can take the digest from a registry header. Verify it against the inspected manifest.
  const manifest = JSON.stringify(source.manifest);
  if (id !== resolved && `sha256:${createHash('sha256').update(manifest).digest('hex')}` !== integrity) {
    // The original bytes may use different whitespace. A digest lookup verifies the bytes before parsing.
    const verified = JSON.parse(command('npx', ['--yes', '@devcontainers/cli', 'features', 'info', 'manifest',
      resolved, '--output-format', 'json'], cli));
    if (verified.canonicalId !== resolved || JSON.stringify(verified.manifest) !== manifest) {
      throw new Error('Inspected Feature manifest does not match its digest.');
    }
  }
  return resolved;
}

function freezeFeatures(config, sets, { workspace, configDir, featureLock }, cli) {
  const required = new Set(Object.keys(config.features));
  const entries = new Map();
  const name = configDir === workspace ? '.devcontainer-lock.json' : 'devcontainer-lock.json';
  const existing = readLauncherFile(workspace, path.join(configDir, name));
  const pins = existing?.trim() ? JSON.parse(existing)?.features : {};
  if (!pins || typeof pins !== 'object' || Array.isArray(pins)) throw new Error('Invalid workspace Feature lockfile.');
  for (const set of sets) {
    const { sourceInformation: source, computedDigest: integrity } = set;
    const id = source?.userFeatureId;
    const feature = set.features?.[0];
    if (!id || typeof id !== 'string' || set.features?.length !== 1 || !feature?.version ||
        typeof feature.version !== 'string' || typeof integrity !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(integrity) ||
        (entries.has(id) && entries.get(id).integrity !== integrity)) {
      throw new Error('Restricted launches require an unambiguous Feature version and digest for every dependency.');
    }
    if (Object.hasOwn(pins, id) && pins[id]?.integrity !== integrity) {
      throw new Error('Inspected Feature digest conflicts with the workspace lockfile. Review the pinned versions before launching.');
    }
    const resolved = pinnedFeatureSource(source, integrity, cli);
    const dependsOn = Object.keys(feature.dependsOn || {});
    for (const dependency of dependsOn) required.add(dependency);
    entries.set(id, { version: feature.version, resolved, integrity, dependsOn: dependsOn.length ? dependsOn : undefined });
  }
  if ([...required].some(id => !entries.has(id))) throw new Error('Incomplete Feature dependency graph from the CLI.');
  // The CLI compares the entire generated lockfile, including key order, before building.
  const features = Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(featureLock, JSON.stringify({ features }), { flag: 'wx', mode: 0o600 });
}

export function inspectMetadata(config, common, cli, context, repository, policy) {
  function check(entry) {
    // Unlike the source config, resolved metadata cannot be rewritten before the CLI uses it.
    if (Object.hasOwn(entry, 'initializeCommand')) throw new Error('Restricted metadata cannot contain initializeCommand.');
    return applyPolicy(entry, context).config;
  }
  const references = context.dockerfileImages ?? [config.image];
  for (const image of references) {
    if (typeof image !== 'string' || !imageReference.test(image)) throw new Error('Invalid image reference.');
    let raw = command(cli.dockerPath, ['image', 'inspect', image], { ...cli, optional: true });
    if (raw === undefined) {
      console.log(`Inspecting image metadata before restricted execution: ${image}`);
      command(cli.dockerPath, ['pull', image], cli);
      raw = command(cli.dockerPath, ['image', 'inspect', image], cli);
    }
    const [details] = JSON.parse(raw);
    const metadata = JSON.parse(details.Config.Labels?.['devcontainer.metadata'] || '[]');
    for (const entry of Array.isArray(metadata) ? metadata : [metadata]) check(entry);
  }
  const inspection = JSON.parse(command('npx', ['--yes', '@devcontainers/cli', 'read-configuration',
    ...common, '--include-merged-configuration', '--include-features-configuration'], cli));
  if (!inspection.mergedConfiguration) throw new Error('CLI did not return merged metadata; restricted execution refused.');
  if (inspection.configuration) check(inspection.configuration);
  const sets = inspection.featuresConfiguration?.featureSets ?? [];
  for (const set of sets) {
    if (set.sourceInformation?.type === 'file-path') throw new Error('Restricted launches cannot use local Feature dependencies.');
    for (const feature of set.features || []) {
      check(feature);
      if (set.sourceInformation?.type === 'direct-tarball') {
        // The CLI merges an earlier metadata fetch over the archive whose digest it reports.
        const file = path.join(feature.cachePath, 'devcontainer-feature.json');
        const raw = readLauncherFile(context.stateRoot, file);
        if (raw === undefined) throw new Error('Missing metadata for the inspected Feature archive.');
        check(parseConfigObject(raw, file));
      }
    }
  }
  const merged = check(inspection.mergedConfiguration);
  if (context.featureLock) freezeFeatures(config, sets, context, cli);
  console.log('Resolved image/Feature policy:\n' + summary(merged, repository, policy));
}

function openLauncherFile(root, relative, flags) {
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  if (process.platform === 'darwin') {
    // Darwin's O_NOFOLLOW_ANY covers every component and cannot be combined with O_NOFOLLOW.
    const O_NOFOLLOW_ANY = 0x20000000;
    return fs.openSync(path.join(root, relative), flags | O_NONBLOCK | O_NOFOLLOW_ANY, 0o600);
  }
  if (process.platform !== 'linux') throw new Error('Safe launcher file access requires macOS, Linux or WSL.');
  // Anchor each lookup to the open parent so no mutable component is followed twice.
  const parts = relative.split(path.sep);
  const name = parts.pop();
  const directoryFlags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW;
  let parent = fs.openSync(root, directoryFlags);
  try {
    for (const part of parts) {
      const next = fs.openSync(`/proc/self/fd/${parent}/${part}`, directoryFlags);
      fs.closeSync(parent);
      parent = next;
    }
    return fs.openSync(`/proc/self/fd/${parent}/${name}`, flags | O_NONBLOCK | O_NOFOLLOW, 0o600);
  } finally {
    fs.closeSync(parent);
  }
}

function withLauncherFile(root, file, flags, use) {
  const relative = path.relative(root, file);
  const canonical = fs.realpathSync(root);
  const expected = path.resolve(canonical, relative);
  if (relative.startsWith('..') || path.isAbsolute(relative) || fs.realpathSync(path.dirname(file)) !== path.dirname(expected)) {
    throw new Error(`Refusing to use a redirected launcher directory: ${path.dirname(file)}`);
  }
  // Open without truncating, then check the actual descriptor before reading or writing.
  const fd = openLauncherFile(canonical, relative, flags);
  try {
    const opened = fs.fstatSync(fd);
    const current = fs.lstatSync(file);
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== current.dev || opened.ino !== current.ino ||
        fs.realpathSync(file) !== expected) {
      throw new Error(`Refusing to use an unsafe launcher file: ${file}`);
    }
    return use(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function readLauncherFile(root, file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return undefined;
  return withLauncherFile(root, file, fs.constants.O_RDONLY, fd => fs.readFileSync(fd, 'utf8'));
}

export function writeLauncherFile(root, file, content) {
  withLauncherFile(root, file, fs.constants.O_CREAT | fs.constants.O_WRONLY, fd => {
    fs.ftruncateSync(fd, 0);
    fs.writeFileSync(fd, content);
  });
}

const marker = '// Generated by skills-docker-devcontainer; local only.\n';
export function writeAdapters(workspace, configPath, adapted) {
  const outputs = [[path.join(path.dirname(configPath), 'devcontainer.local.json'), marker + JSON.stringify(adapted.config, null, 2) + '\n']];
  if (adapted.compose) outputs.push([path.join(path.dirname(configPath), 'compose.local.json'),
    JSON.stringify({ 'x-skills-launcher': true, ...adapted.compose }, null, 2) + '\n']);
  for (const [file] of outputs) {
    if (readWorkspaceGit(workspace, ['ls-files', '--', path.relative(workspace, file)])) {
      throw new Error(`Refusing to overwrite a tracked file: ${file}`);
    }
    const text = readLauncherFile(workspace, file);
    if (text !== undefined) {
      const ours = file.endsWith('compose.local.json') ? parseJSONC(text)['x-skills-launcher'] === true : text.startsWith(marker);
      if (!ours) throw new Error(`Local adapter already exists and was not generated by this launcher: ${file}`);
    }
  }
  const info = path.join(gitDirectory(workspace), 'info');
  if (!fs.lstatSync(info, { throwIfNoEntry: false })) fs.mkdirSync(info);
  const flags = fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_APPEND;
  withLauncherFile(workspace, path.join(info, 'exclude'), flags, fd => {
    const previous = new Set(fs.readFileSync(fd, 'utf8').split('\n'));
    const entries = outputs.map(([file]) => '/' + path.relative(workspace, file).split(path.sep).join('/'));
    const missing = entries.filter(entry => !previous.has(entry));
    if (missing.length) fs.writeFileSync(fd, '\n' + missing.join('\n') + '\n');
  });
  for (const [file, content] of outputs) writeLauncherFile(workspace, file, content);
  return outputs[0][0];
}

export async function withCLIOverride(context, local, config, use) {
  if (context.trusted) return use(local, context);
  const { workspace, configDir, stateRoot } = context;
  const dir = fs.mkdtempSync(path.join(stateRoot, 'override-'));
  const override = path.join(dir, 'devcontainer.json');
  const featureLock = path.join(dir, 'devcontainer-lock.json');
  const dockerfile = path.join(dir, 'Dockerfile');
  const options = { flag: 'wx', mode: 0o600 };
  try {
    const snapshot = structuredClone(config);
    const legacy = Object.hasOwn(snapshot, 'dockerFile');
    const build = legacy ? snapshot : snapshot.build;
    const key = legacy ? 'dockerFile' : 'dockerfile';
    if (build && Object.hasOwn(build, key)) {
      // Keep the CLI on the exact FROM statements we inspect, without moving the build context.
      const original = path.resolve(configDir, build[key].replaceAll('${localWorkspaceFolder}', () => workspace));
      const text = readLauncherFile(workspace, original);
      if (text === undefined) throw new Error(`Dockerfile not found: ${original}`);
      const { content, images } = prepareDockerfile(text, build);
      fs.writeFileSync(dockerfile, content, options);
      const ignore = readLauncherFile(workspace, `${original}.dockerignore`);
      if (ignore !== undefined) fs.writeFileSync(`${dockerfile}.dockerignore`, ignore, options);
      build[key] = dockerfile;
      context = { ...context, privateDockerfile: dockerfile, dockerfileImages: images };
    }
    if (Object.keys(snapshot.features || {}).length) context = { ...context, featureLock };
    fs.writeFileSync(override, JSON.stringify(snapshot), options);
    return await use(override, context);
  } finally {
    for (const file of [override, featureLock, dockerfile, `${dockerfile}.dockerignore`]) fs.rmSync(file, { force: true });
    fs.rmdirSync(dir);
  }
}

async function forwardOutput(stream, target, token) {
  let pending = '';
  for await (let text of stream.setEncoding('utf8')) {
    if (token) {
      const parts = (pending + text).split(token);
      const tail = parts.pop();
      // Hold only a possible token prefix; prompts and progress need not end in a newline.
      let end = Math.max(0, tail.length - token.length + 1);
      while (end < tail.length && !token.startsWith(tail.slice(end))) end++;
      pending = tail.slice(end);
      parts.push(tail.slice(0, end));
      text = parts.join('[REDACTED]');
    }
    if (text && !target.write(text)) await once(target, 'drain');
  }
  if (pending) target.write(pending);
}

export async function runCLI(args, { env, cwd, token, interactive = false }) {
  // Tokens reach only explicit --remote-env, never the host initializer's environment.
  const child = spawn('npx', ['--yes', '@devcontainers/cli', ...args], {
    cwd, env, stdio: interactive ? 'inherit' : ['inherit', 'pipe', 'pipe'],
  });
  const outputs = interactive ? [] : [
    forwardOutput(child.stdout, process.stdout, token),
    forwardOutput(child.stderr, process.stderr, token),
  ];
  const [[status, signal]] = await Promise.all([once(child, 'close'), ...outputs]);
  if (signal) throw new Error(`Dev Containers CLI interrupted by ${signal}.`);
  if (status !== 0) throw new Error(`Dev Containers CLI failed (exit ${status}). Review the lifecycle/build output above; upstream files were not rewritten.`);
}
