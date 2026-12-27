import fs from 'node:fs';
import path from 'node:path';
import { validOwner } from './resolver.mjs';

export const lifecycleKeys = ['initializeCommand', 'onCreateCommand', 'updateContentCommand',
  'postCreateCommand', 'postStartCommand', 'postAttachCommand'];

function terminalJSON(value) {
  // JSON escapes ASCII controls, but not C1 controls, Unicode line breaks or bidi controls.
  return JSON.stringify(value)?.replace(/[\x7f-\x9f\u2028\u2029\p{Bidi_Control}]/gu,
    char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function trustedOwners(value = 'skills') {
  const owners = value.split(/[,\s]+/).filter(Boolean);
  if (owners.some(owner => !validOwner(owner))) throw new Error('SKILLS_TRUSTED_OWNERS must contain comma-separated GitHub owners.');
  return owners.map(owner => owner.toLowerCase());
}

export function trustDecision(owner, { owners = ['skills'], consent = false, forwardToken = false } = {}) {
  const trusted = owners.includes(owner.toLowerCase());
  return { trusted, allowed: trusted || consent, forwardToken: trusted || forwardToken };
}

export function withinWorkspace(source, workspace) {
  if (source.includes('${') && !source.startsWith('${localWorkspaceFolder}')) return false;
  const expanded = source.replace('${localWorkspaceFolder}', () => workspace);
  if (expanded.includes('${') || !path.isAbsolute(expanded)) return false;
  const relative = path.relative(workspace, path.resolve(expanded));
  if (relative.startsWith('..') || path.isAbsolute(relative)) return false;
  // Resolve existing ancestors too: a not-yet-created path can hide behind a symlink.
  let ancestor = path.resolve(expanded);
  while (!fs.existsSync(ancestor) && ancestor !== path.dirname(ancestor)) ancestor = path.dirname(ancestor);
  if (fs.existsSync(workspace)) {
    const realRelative = path.relative(fs.realpathSync(workspace), fs.realpathSync(ancestor));
    if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) return false;
  }
  return true;
}

function checkWorkspaceBind({ type, source }, workspace) {
  // A container on another engine can replace any descendant between validation and mounting.
  if (type !== 'bind' || typeof source !== 'string' || (source !== workspace && source !== '${localWorkspaceFolder}')) {
    throw new Error('Untrusted configs may bind-mount only the workspace root, not subdirectories or external paths.');
  }
}

function checkedMount(mount, workspace) {
  // Every permitted source expands to this exact path. Explicit mounts are passed as unquoted CSV.
  if (workspace.includes(',')) throw new Error('Restricted explicit mounts require a workspace without commas. Choose another --dir.');
  const asString = typeof mount === 'string';
  if (!asString && (!mount || typeof mount !== 'object' || Array.isArray(mount))) throw new Error('Invalid mount.');
  const entries = asString ? mount.split(',').map(field => {
    const equal = field.indexOf('=');
    return equal < 0 ? [field, true] : [field.slice(0, equal), field.slice(equal + 1)];
  }) : Object.entries(mount);
  const fields = {};
  for (const [name, value] of entries) {
    let key = name.trim().toLowerCase();
    if (key === 'src') key = 'source';
    if (key === 'dst' || key === 'destination') key = 'target';
    // Do not let Docker's CSV parser reinterpret a field after validation.
    if (!/^[a-z][a-z0-9-]*$/.test(key) || !['string', 'boolean'].includes(typeof value) || /[",\r\n]/.test(value)) {
      throw new Error('Invalid or ambiguous mount field.');
    }
    if (Object.hasOwn(fields, key)) throw new Error(`Duplicate mount field: ${key}.`);
    fields[key] = key === 'type' && typeof value === 'string' ? value.toLowerCase() : value;
  }
  checkWorkspaceBind(fields, workspace);
  return asString ? Object.entries(fields).map(([key, value]) => value === true ? key : `${key}=${value}`).join(',') : fields;
}

function checkVolume(value, workspace) {
  const [source, target, mode, ...extra] = value.split(':');
  checkWorkspaceBind({ type: 'bind', source }, workspace);
  // Substitution must not introduce a new source, destination or option field.
  const destination = target?.replaceAll('${localWorkspaceFolder}', () => workspace)
    .replaceAll('${localWorkspaceFolderBasename}', () => path.basename(workspace));
  if (workspace.includes(':') || extra.length || !destination?.startsWith('/') || /[:\0\r\n]|\$\{/.test(destination)) {
    throw new Error('Restricted volume mounts require a workspace source and an unambiguous absolute container path.');
  }
  // Podman overlay options can name additional host directories outside the bind source.
  const options = mode?.split(',') ?? [];
  const access = options.filter(option => option === 'ro' || option === 'rw');
  const consistency = options.filter(option => ['consistent', 'cached', 'delegated'].includes(option));
  if (access.length > 1 || consistency.length > 1 || access.length + consistency.length !== options.length) {
    throw new Error('Restricted volume options allow only ro or rw and one of consistent, cached or delegated.');
  }
}

function checkRunArgs(args, workspace) {
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new Error('runArgs must be a string array.');
  const values = new Set(['-p', '--publish', '--name', '--hostname', '--shm-size', '--memory', '--cpus']);
  for (let i = 0; i < args.length; i++) {
    const [flag, inline] = args[i].split(/=(.*)/s);
    if (flag === '--init' || flag === '--rm') continue;
    if (flag === '--mount') {
      const value = inline ?? args[++i];
      if (!value) throw new Error('--mount needs a value.');
      const mount = checkedMount(value, workspace);
      args[i] = inline === undefined ? mount : `--mount=${mount}`;
    } else if (flag === '-v' || flag === '--volume') {
      const value = inline ?? args[++i];
      if (!value) throw new Error(`${flag} needs a value.`);
      checkVolume(value, workspace);
    } else if (values.has(flag)) {
      if (!(inline ?? args[++i])) throw new Error(`${flag} needs a value.`);
    } else {
      throw new Error(`Unsafe or unreviewed runArg for an untrusted owner: ${terminalJSON(args[i])}.`);
    }
  }
}

export function applyPolicy(config, { trusted, workspace, configDir = workspace, privateDockerfile }) {
  const result = structuredClone(config);
  const warnings = [];
  const privilegedFeatures = Object.keys(config.features || {}).filter(feature =>
    /(?:docker-in-docker|docker-outside-of-docker|podman-in-podman)(?::|\/|$)/i.test(feature)).map(terminalJSON);
  if (privilegedFeatures.length) warnings.push(`Privileged/socket-access Features: ${privilegedFeatures.join(', ')}`);
  if (Object.hasOwn(result, 'initializeCommand')) {
    if (trusted) warnings.push('initializeCommand runs ON THE HOST with your user privileges.');
    else {
      delete result.initializeCommand;
      warnings.push('Removed initializeCommand: untrusted owners cannot run host initialization.');
    }
  }
  if (!trusted) {
    // The CLI quotes comma-containing paths for its implicit bind, but does not escape embedded quotes or line breaks.
    if (/["\r\n]/.test(workspace)) {
      throw new Error('Restricted mounts require a workspace without double quotes or line breaks. Choose another --dir.');
    }
    if (/\$\{(?:localEnv|env):/.test(JSON.stringify(result))) {
      throw new Error('Untrusted configs cannot interpolate host environment variables (${localEnv:...} or ${env:...}).');
    }
    if (result.dockerComposeFile) throw new Error('Untrusted Compose configs are blocked: includes, host mounts and privileges cannot be safely validated by this launcher. Review the owner before adding it to SKILLS_TRUSTED_OWNERS.');
    if (result.build?.options?.length) throw new Error('Untrusted build.options are blocked (they can expose host paths, secrets or networks).');
    const resolve = value => typeof value === 'string' && value.length > 0 &&
      path.resolve(configDir, value.replaceAll('${localWorkspaceFolder}', () => workspace));
    for (const [build, source] of [[result.build, result.build?.dockerfile], [result, result.dockerFile]]) {
      if (source === undefined && build?.context === undefined) continue;
      const dockerfile = resolve(source);
      if (source !== undefined && source !== privateDockerfile && (!dockerfile || !withinWorkspace(dockerfile, workspace))) {
        throw new Error('Untrusted Dockerfiles must remain inside the workspace.');
      }
      // Docker resolves the context again at build time. Never pass it a replaceable descendant.
      const context = (build.context === undefined || build.context === '') && dockerfile
        ? path.dirname(dockerfile) : resolve(build.context);
      if (context !== workspace) throw new Error('Untrusted builds must use the workspace root as their build context.');
      build.context = workspace;
    }
    for (const feature of Object.keys(result.features || {})) {
      if (feature.startsWith('.') || feature.startsWith('/') || feature.startsWith('${localWorkspaceFolder}')) {
        throw new Error('Local Features can change after inspection. Untrusted owners must use published Features.');
      }
    }
    if (result.privileged || result.capAdd?.length || result.securityOpt?.length || privilegedFeatures.length) {
      throw new Error(`Untrusted config requests elevated privileges${privilegedFeatures.length ? ` (${privilegedFeatures.join(', ')})` : ''}.`);
    }
    if (result.mounts) result.mounts = result.mounts.map(mount => checkedMount(mount, workspace));
    if (result.workspaceMount) result.workspaceMount = checkedMount(result.workspaceMount, workspace);
    checkRunArgs(result.runArgs || [], workspace);
  }
  return { config: result, warnings };
}

export function summary(config, repository, policy) {
  const lines = [
    `What will run: ${repository.slug}${repository.ref ? ` @ ${repository.ref}` : ''}`,
    `Owner policy: ${policy.trusted ? 'trusted' : 'untrusted (restricted, explicit consent required)'}`,
    `GH_TOKEN: ${policy.forwardToken ? 'forward only if available' : 'not forwarded'}`,
    `Image: ${terminalJSON(config.image || null)}`,
    `Dockerfile/build: ${terminalJSON(config.build || config.dockerFile || null)}`,
    `Compose: ${terminalJSON(config.dockerComposeFile || null)}; service: ${terminalJSON(config.service || null)}`,
    `Mounts: ${terminalJSON(config.mounts || [])}`,
    `Workspace mount: ${terminalJSON(config.workspaceMount || 'workspace only (CLI default)')}`,
    `runArgs: ${terminalJSON(config.runArgs || [])}`,
    `Ports: forwardPorts=${terminalJSON(config.forwardPorts || [])}, appPort=${terminalJSON(config.appPort || [])}`,
    `Privileges: privileged=${Boolean(config.privileged)}, capAdd=${terminalJSON(config.capAdd || [])}, securityOpt=${terminalJSON(config.securityOpt || [])}`,
    'Features (install scripts execute during the build):',
  ];
  for (const [feature, options] of Object.entries(config.features || {})) {
    const registry = feature.startsWith('./') ? 'local workspace' : feature.split('/')[0];
    lines.push(`  ${terminalJSON(feature)} [registry: ${terminalJSON(registry)}] ${terminalJSON(options)}`);
  }
  for (const key of lifecycleKeys) if (config[key] !== undefined || config[`${key}s`] !== undefined) {
    lines.push(`${key}${key === 'initializeCommand' ? ' [HOST]' : ''}: ${terminalJSON(config[key] ?? config[`${key}s`])}`);
  }
  lines.push('Images, Dockerfiles, Features and lifecycle scripts are executable code, not a sandbox.');
  return lines.join('\n');
}
