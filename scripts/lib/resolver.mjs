import path from 'node:path';

const ownerPattern = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i;
const repoPattern = /^[a-z\d_.-]{1,100}$/i;

export function validOwner(owner) {
  return ownerPattern.test(owner) && !owner.includes('--');
}

export function validateRef(ref) {
  if (typeof ref !== 'string' || !/^[a-z\d_][a-z\d_./-]*$/i.test(ref) ||
      ref.includes('..') || ref.includes('//') || ref.endsWith('.') ||
      ref.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    throw new Error(`Invalid Git ref: ${JSON.stringify(ref)}. Use a branch, tag, or commit SHA.`);
  }
  return ref;
}

export function resolveInput(input, ref) {
  let slug = input;
  let urlRef;
  if (input.startsWith('https://')) {
    const match = /^https:\/\/github\.com\/([^/?#]+)\/([^/?#]+)(?:\/tree\/([^?#]+))?\/?$/.exec(input);
    if (!match) throw new Error('Use a github.com repository URL, optionally /tree/<ref>.');
    slug = `${match[1]}/${match[2]}`;
    urlRef = match[3]?.replace(/\/$/, '');
  } else if (input.startsWith('git@')) {
    const match = /^git@github\.com:([^/]+\/[^/]+)$/.exec(input);
    if (!match) throw new Error('Use git@github.com:owner/repo.git.');
    slug = match[1];
  }
  slug = slug.replace(/\.git$/, '');
  if (!slug.includes('/')) slug = `skills/${slug}`;
  const parts = slug.split('/');
  const [owner, repo] = parts;
  if (parts.length !== 2 || !validOwner(owner) || !repoPattern.test(repo) ||
      repo === '.' || repo === '..' || repo.startsWith('-')) {
    throw new Error(`Invalid GitHub repository: ${JSON.stringify(input)}.`);
  }
  if (urlRef) validateRef(urlRef);
  if (ref) validateRef(ref);
  if (ref && urlRef && ref !== urlRef) throw new Error('--ref conflicts with the URL ref.');
  return { owner, repo, slug: `${owner}/${repo}`, ref: ref || urlRef };
}

export function parseArgs(args) {
  const options = { engine: 'docker' };
  const values = { '--ref': 'ref', '--dir': 'dir', '--engine': 'engine',
    '--config-name': 'configName', '--override-file': 'overrideFile' };
  const flags = { '--trust': 'trust', '--forward-token': 'forwardToken',
    '--dry-run': 'dryRun', '--no-shell': 'noShell', '--rebuild': 'rebuild',
    '--down': 'down', '--override': 'override', '-h': 'help', '--help': 'help' };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (Object.hasOwn(values, arg)) {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`${arg} needs a value.`);
      options[values[arg]] = args[++i];
    } else if (Object.hasOwn(flags, arg)) {
      options[flags[arg]] = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (options.input) {
      throw new Error('Provide exactly one skill repository.');
    } else {
      options.input = arg;
    }
  }
  if (!['docker', 'podman', 'colima'].includes(options.engine)) {
    throw new Error('--engine must be docker, podman, or colima.');
  }
  if (options.configName && (!repoPattern.test(options.configName) ||
      ['.', '..'].includes(options.configName))) throw new Error('Invalid --config-name.');
  if (options.override && options.overrideFile) throw new Error('Choose --override or --override-file, not both.');
  if (options.down && (options.rebuild || options.dryRun)) throw new Error('--down cannot be combined with --rebuild or --dry-run.');
  if (!options.help && !options.input) throw new Error('Provide a skill name, owner/repo, or GitHub URL. See --help.');
  return options;
}

export function selectConfig(files, name) {
  if (name) {
    const selected = `.devcontainer/${name}/devcontainer.json`;
    if (files.includes(selected)) return selected;
    throw new Error(`Config ${JSON.stringify(name)} not found. Available: ${configChoices(files).join(', ') || 'none'}`);
  }
  for (const candidate of ['.devcontainer/devcontainer.json', '.devcontainer.json']) {
    if (files.includes(candidate)) return candidate;
  }
  const choices = configChoices(files);
  if (choices.length > 1) throw new Error(`Several configs found. Select --config-name: ${choices.join(', ')}`);
  return choices.length ? `.devcontainer/${choices[0]}/devcontainer.json` : undefined;
}

export function configChoices(files) {
  return files.map(file => /^\.devcontainer\/([a-z\d_.-]+)\/devcontainer\.json$/i.exec(file)?.[1])
    .filter(Boolean).sort();
}

export function workspacePath(options, repository, cwd = process.cwd()) {
  return path.resolve(cwd, options.dir || path.join('workspaces', repository.owner, repository.repo));
}
