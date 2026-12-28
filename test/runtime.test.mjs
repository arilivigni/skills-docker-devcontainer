import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { localConfig, readLauncherFile, writeAdapters, fetchWorkspace, inspectMetadata, managedContainers,
  statePath, composeProject, composePublications } from '../scripts/lib/runtime.mjs';
import { parseJSONC } from '../scripts/lib/jsonc.mjs';

const launch = fileURLToPath(new URL('../scripts/launch.sh', import.meta.url));
const discover = fileURLToPath(new URL('../scripts/list-exercises.sh', import.meta.url));

function workspace(t, configName = '.devcontainer/devcontainer.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-runtime-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = args => {
    const result = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(['init', '--quiet']);
  git(['remote', 'add', 'origin', 'https://github.com/not-trusted/fixture.git']);
  const file = path.join(dir, configName);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"image":"example.invalid/base"}\n');
  git(['add', '.']);
  return { dir, file, git };
}

test('locates root config and writes only excluded adjacent adapters', t => {
  const { dir, file, git } = workspace(t, '.devcontainer.json');
  const before = fs.readFileSync(file, 'utf8');
  assert.equal(localConfig(dir).absolute, file);
  const local = writeAdapters(dir, file, { config: { image: 'local-test' } });
  assert.equal(path.dirname(local), dir);
  assert.match(git(['check-ignore', local]), /devcontainer.local.json/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(git(['diff']), '');
  const exclude = path.join(dir, '.git/info/exclude');
  const entries = fs.readFileSync(exclude, 'utf8');
  writeAdapters(dir, file, { config: { image: 'updated' } });
  assert.match(fs.readFileSync(local, 'utf8'), /updated/);
  assert.equal(fs.readFileSync(exclude, 'utf8'), entries);
});

test('never overwrites a tracked or user-owned adapter', t => {
  const { dir, file, git } = workspace(t);
  const local = path.join(path.dirname(file), 'devcontainer.local.json');
  fs.writeFileSync(local, '{}');
  assert.throws(() => writeAdapters(dir, file, { config: {} }), /not generated/);
  git(['add', '.']);
  assert.throws(() => writeAdapters(dir, file, { config: {} }), /tracked file/);
});

test('Git exclusions cannot be redirected through the file or its parent directory', t => {
  const { dir, file } = workspace(t);
  const other = workspace(t).dir;
  const info = path.join(dir, '.git/info');
  const exclude = path.join(info, 'exclude');
  const target = path.join(other, 'exclude');
  fs.writeFileSync(target, 'keep\n');
  fs.mkdirSync(info, { recursive: true });
  fs.rmSync(exclude, { force: true });
  fs.symlinkSync(target, exclude);
  const write = () => writeAdapters(dir, file, { config: {} });
  assert.throws(write, /ELOOP|symlink/i);
  fs.renameSync(info, path.join(dir, '.git/old-info'));
  fs.symlinkSync(other, info, 'dir');
  assert.throws(write, /redirected/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep\n');
  assert.equal(fs.existsSync(path.join(path.dirname(file), 'devcontainer.local.json')), false);
});

test('file acquisition rejects a directory symlink even when pathname checks are stale', t => {
  const { dir } = workspace(t);
  const root = fs.realpathSync(dir);
  const alias = path.join(root, 'alias');
  fs.symlinkSync('.devcontainer', alias, 'dir');
  const file = path.join(alias, 'devcontainer.json');
  const resolve = fs.realpathSync;
  t.mock.method(fs, 'realpathSync', name => name === alias || name === file ? name : resolve(name));
  assert.throws(() => readLauncherFile(root, file), /ELOOP|ENOTDIR|redirected/);
});

test('workspace reuse checks repository identity rather than trusting an arbitrary directory', async t => {
  const { dir, git } = workspace(t);
  assert.equal(await fetchWorkspace({ slug: 'not-trusted/fixture' }, dir, false), fs.realpathSync(dir));
  await assert.rejects(fetchWorkspace({ slug: 'skills/other' }, dir, false), /origin does not match/);
  git(['remote', 'set-url', 'origin', 'not-trusted/fixture']);
  await assert.rejects(fetchWorkspace({ slug: 'not-trusted/fixture' }, dir, false), /origin does not match/);
  fs.renameSync(path.join(dir, '.git'), path.join(dir, 'metadata'));
  fs.symlinkSync('metadata', path.join(dir, '.git'), 'dir');
  await assert.rejects(fetchWorkspace({ slug: 'not-trusted/fixture' }, dir, false), /standalone clone/);
});

function commitFixture(git) {
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null',
    'commit', '--quiet', '--no-gpg-sign', '-m', 'Fixture']);
  return git(['rev-parse', 'HEAD']);
}

test('reused workspaces verify refs through GitHub without fetching from the configured origin', async t => {
  const { dir, git } = workspace(t);
  let sha = commitFixture(git);
  git(['remote', 'set-url', 'origin', 'git@github.com:not-trusted/fixture.git']);
  git(['config', 'protocol.ssh.allow', 'never']);
  const repository = { slug: 'not-trusted/fixture', ref: 'topic/ports' };
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'https://api.github.com/repos/not-trusted/fixture/commits/topic%2Fports');
    return Response.json({ sha });
  });
  assert.equal(await fetchWorkspace(repository, dir, false), fs.realpathSync(dir));
  sha = '0'.repeat(40);
  await assert.rejects(fetchWorkspace(repository, dir, false), /different ref/);
  assert.equal(fs.existsSync(path.join(dir, '.git/FETCH_HEAD')), false);
});

test('workspace Git reads time out when an included config blocks', t => {
  const { dir, git, env } = restrictedLauncher(t);
  const fifo = path.join(dir, '.git', 'local-settings');
  const created = spawnSync('mkfifo', [fifo], { encoding: 'utf8' });
  assert.equal(created.status, 0, created.stderr);
  git(['config', 'include.path', 'local-settings']);
  // Hold a writer so the read blocks until timeout, then release it even on regression.
  const writer = fs.openSync(fifo, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
  const result = spawnSync(launch, ['not-trusted/fixture', '--dir', dir, '--down'],
    { env, encoding: 'utf8', timeout: 10000 });
  fs.unlinkSync(fifo);
  fs.closeSync(writer);
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /git timed out/i);
  assert.doesNotMatch(result.stdout, /Remove launcher-managed/);
});

test('noninteractive untrusted launch refuses before engine execution or adapter writes', t => {
  const { dir } = workspace(t);
  const result = spawnSync('/bin/bash', [launch, 'not-trusted/fixture', '--dir', dir, '--no-shell'], {
    encoding: 'utf8', env: { ...process.env, SKILLS_TRUSTED_OWNERS: '' },
  });

  assert.equal(result.status, 1);
  assert.match(result.stdout, /What will run: not-trusted\/fixture/);
  assert.match(result.stderr, /Non-interactive execution refused/);
  assert.equal(fs.existsSync(path.join(dir, '.devcontainer/devcontainer.local.json')), false);
});

function restrictedLauncher(t, { shell = false, inClone = false } = {}) {
  const { dir, file, git } = workspace(t);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.writeFileSync(file, JSON.stringify({ image: 'example.invalid/base', forwardPorts: [3000] }));
  const stub = (name, script) => fs.writeFileSync(path.join(home, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  stub('gh', 'exit 1');
  stub('docker', `case "$1" in
    context) echo "$TEST_CONTEXT" ;;
    ps) echo "$TEST_CONTAINER" ;;
    image) echo '[{"Config":{"Labels":{}}}]' ;;
    info|rm) exit 0 ;;
    *) exit 1 ;;
  esac`);
  stub('npx', `if [ "$3" = read-configuration ]; then echo '{"mergedConfiguration":{}}'
    elif [ "$3" = up ]; then cat "$9" > "$HOME/last-override"; fi`);
  const env = { HOME: home, PATH: `${home}${path.delimiter}${process.env.PATH}` };
  const run = (context, existing = '', ...args) => spawnSync('/bin/bash',
    [launch, 'not-trusted/fixture', '--dir', inClone ? '.' : dir, '--trust', ...(shell ? [] : ['--no-shell']), ...args], {
      cwd: inClone ? dir : undefined, encoding: 'utf8', env: { ...env, TEST_CONTEXT: context, TEST_CONTAINER: existing },
    });
  const cache = path.join(home, '.skills-docker-devcontainer');
  const stateFiles = () => fs.readdirSync(cache).filter(name => name.startsWith('skills-launcher-'))
    .map(name => path.join(cache, name));
  const lastOverride = () => JSON.parse(fs.readFileSync(path.join(home, 'last-override'), 'utf8'));
  return { dir, file, git, run, stateFiles, stub, env, lastOverride };
}

test('a recorded workspace cannot change its repository by changing the local origin', t => {
  const { dir, git, run, env } = restrictedLauncher(t);
  const first = run('desktop');
  assert.equal(first.status, 0, first.stderr);
  git(['remote', 'set-url', 'origin', 'https://github.com/skills/fixture.git']);
  for (const args of [['--trust', '--rebuild', '--no-shell'], ['--down']]) {
    const result = spawnSync(launch, ['skills/fixture', '--dir', dir, ...args], { env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /workspace.*identity.*--dir/i);
    assert.doesNotMatch(result.stdout, /Owner policy: trusted/);
  }
});

test('recorded workspaces exclude both nested clones and enclosing clones, not siblings or reuse', t => {
  for (const childFirst of [false, true]) {
    const { dir, env } = restrictedLauncher(t);
    const child = path.join(dir, 'child');
    fs.renameSync(workspace(t).dir, child);
    const start = root => spawnSync(launch, ['not-trusted/fixture', '--dir', root, '--trust', '--no-shell'],
      { env, encoding: 'utf8' });
    const [first, other] = childFirst ? [child, dir] : [dir, child];
    const started = start(first);
    assert.equal(started.status, 0, started.stderr);
    const refused = start(other);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /overlap.*--dir/i);
    assert.doesNotMatch(refused.stdout, /What will run/);
    const reused = start(first);
    assert.equal(reused.status, 0, reused.stderr);
    if (childFirst) {
      const sibling = path.join(dir, 'child-two');
      fs.renameSync(workspace(t).dir, sibling);
      const result = start(sibling);
      assert.equal(result.status, 0, result.stderr);
    }
  }
});

test('a new destination behind a symlink into a recorded workspace is refused before cloning', t => {
  const { dir, env, run, stub } = restrictedLauncher(t);
  const started = run('desktop');
  assert.equal(started.status, 0, started.stderr);
  const alias = path.join(env.HOME, 'alias');
  fs.symlinkSync(dir, alias, 'dir');
  stub('gh', `if [ "$1 $2" = 'repo clone' ]; then echo called > "$HOME/clone-called"; exit 2; fi`);
  const target = path.join(alias, 'missing', 'child');
  const result = spawnSync(launch, ['skills/fixture', '--dir', target, '--no-shell'], { env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /overlap.*--dir/i);
  assert.equal(fs.existsSync(path.join(dir, 'missing')), false);
  assert.equal(fs.existsSync(path.join(env.HOME, 'clone-called')), false);
});

test('unverified and legacy workspaces require restricted consent even for an allowlisted owner', t => {
  const { dir, env, file, run, lastOverride, stub } = restrictedLauncher(t);
  env.SKILLS_TRUSTED_OWNERS = 'not-trusted';
  fs.writeFileSync(file, JSON.stringify({ image: 'example.invalid/base', initializeCommand: 'fixture' }));
  stub('gh', `case "$1 $2" in
    'auth status') exit 0 ;;
    'api user') echo learner ;;
    'auth token') exit 2 ;;
    *) exit 1 ;;
  esac`);
  const inspect = () => {
    const refused = spawnSync(launch, ['not-trusted/fixture', '--dir', dir, '--no-shell'], { env, encoding: 'utf8' });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Non-interactive execution refused/);
    const consented = run('desktop');
    assert.equal(consented.status, 0, consented.stderr);
    assert.match(consented.stdout, /untrusted \(restricted/);
    assert.match(consented.stdout, /GH_TOKEN: not forwarded/);
    assert.equal(lastOverride().initializeCommand, undefined);
  };
  inspect();
  const state = path.join(env.HOME, '.skills-docker-devcontainer');
  const record = fs.readdirSync(state).find(name => name.endsWith('.root'));
  fs.writeFileSync(path.join(state, record), `${fs.realpathSync(dir)}\0`);
  inspect();
});

function trustedClone({ dir, env, stub }) {
  env.SKILLS_TRUSTED_OWNERS = 'not-trusted';
  env.FIXTURE = dir;
  env.FIXTURE_OWNER = 'Not-Trusted';
  stub('gh', `case "$1 $2" in
    'auth status') exit 0 ;;
    'api repos/'*) printf '{"id":123,"owner":{"login":"%s"}}\\n' "$FIXTURE_OWNER" ;;
    'repo clone') mv "$FIXTURE" "$4" ;;
    'api user') echo learner ;;
    'auth token') echo fixture-only ;;
    *) exit 1 ;;
  esac`);
  return path.join(env.HOME, 'verified');
}

test('a transfer cannot inherit owner trust on acquisition, dry run or reuse', t => {
  const fixture = restrictedLauncher(t);
  const { env } = fixture;
  const clone = trustedClone(fixture);
  const start = (...args) => spawnSync(launch, ['not-trusted/fixture', '--dir', clone, '--no-shell', ...args],
    { env, encoding: 'utf8' });
  const transferred = (...args) => {
    env.FIXTURE_OWNER = 'different-owner';
    const result = start(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /GitHub.*owner.*transferred/i);
    assert.doesNotMatch(result.stdout, /What will run|Owner policy: trusted/);
  };
  transferred('--trust');
  assert.equal(fs.existsSync(clone), false);
  transferred('--dry-run', '--ref', 'main');
  env.FIXTURE_OWNER = 'Not-Trusted';
  const verified = start();
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /Owner policy: trusted/);
  transferred();
  assert.equal(start('--down').status, 0);
});

test('a transfer or replacement during cloning gets no trusted provenance even with the original URL', t => {
  for (const [id, login, error] of [[123, 'different-owner', /GitHub.*owner.*transferred/i],
    [456, 'not-trusted', /repository changed during cloning/i]]) {
    const { dir, env, stub } = restrictedLauncher(t);
    env.FIXTURE = dir;
    env.SKILLS_TRUSTED_OWNERS = 'not-trusted';
    stub('gh', `case "$1 $2" in
      'auth status') exit 0 ;;
      'api repos/not-trusted/fixture')
        if [ -d "$FIXTURE" ]; then echo '{"id":123,"owner":{"login":"not-trusted"}}'
        else echo '${JSON.stringify({ id, owner: { login } })}'; fi ;;
      'repo clone') mv "$FIXTURE" "$4" ;;
      *) exit 1 ;;
    esac`);
    const clone = path.join(env.HOME, 'clone');
    const result = spawnSync(launch, ['not-trusted/fixture', '--dir', clone, '--no-shell'], { env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.ok(fs.existsSync(path.join(clone, '.git')));
    assert.equal(fs.existsSync(path.join(env.HOME, '.skills-docker-devcontainer')), false);
  }
});

test('a launcher-created clone retains owner trust only until its first restricted launch', t => {
  const fixture = restrictedLauncher(t);
  const { env } = fixture;
  const clone = trustedClone(fixture);
  const start = (slug, ...args) => spawnSync(launch, [slug, '--dir', clone, '--no-shell', ...args],
    { env, encoding: 'utf8' });
  const slug = 'not-trusted/fixture';
  for (const name of [slug, 'Not-Trusted/Fixture']) {
    const result = start(name);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Owner policy: trusted/);
  }
  const saved = path.join(env.HOME, 'original');
  fs.renameSync(clone, saved);
  fs.cpSync(saved, clone, { recursive: true });
  assert.match(start(slug).stderr, /Non-interactive execution refused/);
  fs.renameSync(clone, path.join(env.HOME, 'copy'));
  fs.renameSync(saved, clone);
  assert.match(start(slug).stdout, /Owner policy: trusted/);
  env.SKILLS_TRUSTED_OWNERS = '';
  const restricted = start(slug, '--trust');
  assert.equal(restricted.status, 0, restricted.stderr);
  env.SKILLS_TRUSTED_OWNERS = 'not-trusted';
  assert.match(start(slug).stderr, /Non-interactive execution refused/);
});

test('a FIFO in place of a tracked config or override is refused before consent without waiting for a writer', t => {
  for (const override of [false, true]) {
    const { dir, file, env } = restrictedLauncher(t);
    const input = override ? path.join(dir, 'patch.json') : file;
    if (!override) fs.unlinkSync(file);
    const fifo = spawnSync('mkfifo', [input], { encoding: 'utf8' });
    assert.equal(fifo.status, 0, fifo.stderr);
    const args = override ? ['--override-file', input] : [];
    const result = spawnSync(launch, ['not-trusted/fixture', '--dir', dir, '--no-shell', ...args],
      { env, encoding: 'utf8', timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unsafe launcher file|regular file/);
    assert.doesNotMatch(result.stdout, /What will run/);
  }
});

test('an explicit override reads a regular external JSONC patch but never a missing or linked file', t => {
  const { dir, env, run, lastOverride } = restrictedLauncher(t);
  const patch = path.join(env.HOME, 'patch.json');
  const apply = file => run('desktop', '', '--override-file', file);
  assert.match(apply(patch).stderr, /override.*not found/i);
  fs.writeFileSync(patch, '// local patch\n{"image":"example.invalid/alternate",}');
  const launched = apply(patch);
  assert.equal(launched.status, 0, launched.stderr);
  assert.equal(lastOverride().image, 'example.invalid/alternate');
  const alias = path.join(dir, 'patch.json');
  fs.symlinkSync(patch, alias);
  assert.match(apply(alias).stderr, /symlink|ELOOP/i);
  const nested = path.join(dir, 'overrides');
  fs.symlinkSync(env.HOME, nested, 'dir');
  assert.match(apply(path.join(nested, 'patch.json')).stderr, /redirected/i);
});

test('a learner copy named skills-<exercise> falls back to the supplied exercise override', t => {
  const { env, stub } = restrictedLauncher(t);
  const slug = 'learner/skills-agent-orchestration-build-your-ai-dream-team';
  stub('gh', `case "$1 $2" in
    'auth status') exit 0 ;;
    'api repos/${slug}') echo '{"default_branch":"main","owner":{"login":"learner"},"id":123}' ;;
    'api repos/${slug}/git/trees/'*) echo '{"tree":[{"type":"blob","mode":"100644","path":".devcontainer.json","sha":"fixture"}]}' ;;
    'api repos/${slug}/git/blobs/fixture') echo '{"content":"${Buffer.from('{"image":"example.invalid/universal"}').toString('base64')}"}' ;;
    *) exit 1 ;;
  esac`);
  const result = spawnSync(launch, [slug, '--dry-run', '--override'], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Explicit local override: .*overrides\/agent-orchestration-build-your-ai-dream-team\.json/);
  assert.match(result.stdout, /Image: "mcr\.microsoft\.com\/devcontainers\/base:jammy"/);
});

test('a missing bare skills-<exercise> name suggests including the learner copy owner', t => {
  const { env, stub } = restrictedLauncher(t);
  stub('gh', `case "$1" in auth) exit 0 ;; *) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;; esac`);
  const run = input => spawnSync(launch, [input, '--dry-run'], { env, encoding: 'utf8' });
  const bare = run('skills-fixture');
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /HTTP 404[\s\S]*<your-username>\/skills-fixture/);
  assert.doesNotMatch(run('skills/skills-fixture').stderr, /your-username/);
});

test('a selected config must be an object even when applying a local override', t => {
  const { file, run, env } = restrictedLauncher(t);
  const patch = path.join(env.HOME, 'patch.json');
  fs.writeFileSync(patch, '{"image":"example.invalid/base"}');
  for (const value of [null, false, 0, '', [], 'image']) {
    fs.writeFileSync(file, JSON.stringify(value));
    const result = run('desktop');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /devcontainer config must be an object/);
    assert.doesNotMatch(result.stdout, /no devcontainer config/);
  }
  assert.match(run('desktop', '', '--override-file', patch).stderr, /devcontainer config must be an object/);
});

test('dry runs and discovery reject a non-object GitHub config', t => {
  const { env, stub } = restrictedLauncher(t);
  stub('gh', `case "$1 $2" in
    'auth status') exit 0 ;;
    'search repos') echo '[{"name":"fixture"}]' ;;
    'api repos/skills/fixture') echo '{"default_branch":"main","owner":{"login":"skills"},"id":123}' ;;
    'api repos/skills/fixture/git/trees/'*) echo '{"tree":[{"type":"blob","mode":"100644","path":".devcontainer.json","sha":"fixture"}]}' ;;
    'api repos/skills/fixture/git/blobs/fixture') echo '{"content":"${Buffer.from('false').toString('base64')}"}' ;;
    *) exit 1 ;;
  esac`);
  for (const args of [[launch, 'fixture', '--dry-run'], [discover, '--devcontainer', '--json']]) {
    const result = spawnSync('/bin/bash', args, { env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /devcontainer config must be an object/);
  }
});

test('discovery cannot skip a selected symlink or fall back to a lower-priority config', t => {
  const { env, stub } = restrictedLauncher(t);
  stub('gh', `case "$1 $2" in
    'search repos') echo '[{"name":"fixture"}]' ;;
    'api repos/skills/fixture') echo '{"default_branch":"main","owner":{"login":"skills"},"id":123}' ;;
    'api repos/skills/fixture/git/trees/'*) echo "$TREE" ;;
    'api repos/skills/fixture/git/blobs/regular') echo '{"content":"${Buffer.from('{}').toString('base64')}"}' ;;
    *) exit 1 ;;
  esac`);
  const regular = { type: 'blob', mode: '100644', path: '.devcontainer.json', sha: 'regular' };
  const link = path => ({ type: 'blob', mode: '120000', path, sha: 'link' });
  const list = tree => spawnSync(discover, ['--devcontainer', '--json'],
    { env: { ...env, TREE: JSON.stringify({ tree }) }, encoding: 'utf8' });
  for (const tree of [[link('.devcontainer.json')], [link('.devcontainer/devcontainer.json'), regular],
    [{ ...regular, path: '.devcontainer/a/devcontainer.json' }, link('.devcontainer/b/devcontainer.json')]]) {
    const result = list(tree);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Symlinked devcontainer.*skills\/fixture/);
    assert.equal(result.stdout, '');
  }
  const valid = list([regular, link('.devcontainer/b/devcontainer.json'), link('README.md')]);
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout).include,
    [{ repository: 'skills/fixture', configName: '', id: 'fixture', heavy: false }]);
});

test('discovery, inspection, cloning and account lookups stay on github.com with an enterprise default', t => {
  const { dir, env, stub } = restrictedLauncher(t);
  env.GH_HOST = 'enterprise.example';
  env.GH_REPO = 'enterprise.example/not-trusted/fixture';
  env.FIXTURE = dir;
  stub('gh', `printf '%s|%s|%s\\n' "$GH_HOST" "$GH_REPO" "$*" >> "$HOME/gh-calls"
    case "$1 $2" in
      'search repos') echo '[]' ;;
      'auth status') exit 0 ;;
      'api user') echo learner ;;
      'api repos/not-trusted/fixture') echo '{"owner":{"login":"not-trusted"},"id":123}' ;;
      'api repos/'*) echo '{"tree":[]}' ;;
      'repo clone') mv "$FIXTURE" "$4" ;;
      'auth token') echo fixture-only ;;
      *) exit 1 ;;
    esac`);
  const input = 'https://github.com/not-trusted/fixture';
  const destination = path.join(env.HOME, 'clone');
  for (const args of [[discover, '--json'],
    [launch, input, '--dry-run', '--ref', 'main'],
    [launch, input, '--dir', destination, '--trust', '--forward-token', '--no-shell']]) {
    const result = spawnSync('/bin/bash', args, { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  const calls = fs.readFileSync(path.join(env.HOME, 'gh-calls'), 'utf8').trim().split('\n');
  assert.ok(calls.every(call => call.startsWith('github.com||')));
  assert.ok(calls.some(call => call.includes('search repos ')));
  assert.ok(calls.some(call => call.includes('repo clone github.com/not-trusted/fixture ')));
  for (const action of ['auth status', 'api repos/', 'api user', 'auth token']) {
    assert.ok(calls.some(call => call.includes(action) && call.includes('--hostname github.com')), action);
  }
});

test('a new clone with a different GitHub host is refused before running its configuration', t => {
  const { dir, env, stub } = restrictedLauncher(t);
  env.FIXTURE = dir;
  stub('gh', `if [ "$1" = api ]; then echo '{"owner":{"login":"not-trusted"},"id":123}'
  elif [ "$1 $2" = 'repo clone' ]; then
    mv "$FIXTURE" "$4" && git -C "$4" remote set-url origin https://enterprise.example/not-trusted/fixture.git
  fi`);
  const result = spawnSync('/bin/bash', [launch, 'not-trusted/fixture', '--dir', path.join(env.HOME, 'clone'), '--trust', '--no-shell'],
    { env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /github\.com|origin does not match/);
  assert.equal(fs.existsSync(path.join(env.HOME, 'last-override')), false);
});

test('host commands exclude the exercise from PATH before consent, at launch and during cleanup', t => {
  const { dir, env, stub, run } = restrictedLauncher(t, { inClone: true });
  const bin = path.join(dir, 'node_modules', '.bin');
  const alias = path.join(env.HOME, 'bin-alias');
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(bin, alias, 'dir');
  env.PATH = [bin, alias, 'node_modules/.bin', '', env.PATH].join(path.delimiter);
  stub('gh', 'echo "$PATH" >> "$HOME/gh-paths"; exit 1');
  for (const name of ['git', 'docker', 'npx']) {
    fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 42\n', { mode: 0o755 });
  }
  const refused = spawnSync('/bin/bash', [launch, 'not-trusted/fixture', '--dir', '.'],
    { cwd: dir, env, encoding: 'utf8' });
  assert.match(refused.stderr, /Non-interactive execution refused/);
  for (const args of [[], ['--down']]) {
    const result = run('desktop', '', ...args);
    assert.equal(result.status, 0, result.stderr);
  }
  const paths = fs.readFileSync(path.join(env.HOME, 'gh-paths'), 'utf8').trim().split('\n');
  assert.equal(paths.length, 2);
  for (const search of paths) {
    assert.ok(search.split(path.delimiter).every(entry => path.isAbsolute(entry) && fs.realpathSync(entry) !== fs.realpathSync(bin)));
  }
});

test('the shell bootstrap finds host Node outside explicit and default exercise directories', t => {
  const { dir, env } = restrictedLauncher(t);
  const workspace = path.join(env.HOME, 'workspaces', 'not-trusted', 'fixture');
  fs.mkdirSync(path.dirname(workspace), { recursive: true });
  fs.renameSync(dir, workspace);
  fs.writeFileSync(path.join(workspace, 'node'), '#!/bin/sh\nexit 42\n', { mode: 0o755 });
  env.PATH = `${workspace}${path.delimiter}${env.PATH}`;
  for (const args of [[], ['--dir', '.']]) {
    const result = spawnSync('/bin/bash', [launch, 'not-trusted/fixture', '--down', ...args],
      { cwd: args.length ? workspace : env.HOME, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  const invalid = spawnSync(launch, ['not-trusted/fixture', '--down', '--dir', 'missing/../workspaces/not-trusted/fixture'],
    { cwd: env.HOME, env, encoding: 'utf8' });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /--dir.*parent/i);
  const sibling = spawnSync(launch, ['not-trusted/fixture', '--down', '--dir', '../new-clone'],
    { cwd: workspace, env, encoding: 'utf8' });
  assert.equal(sibling.status, 0, sibling.stderr);
});

test('bootstrap path checks preserve trailing newlines in workspaces, checkouts and host paths', t => {
  const { dir, env, stub } = restrictedLauncher(t);
  const clone = path.join(env.HOME, 'checkout\n\n');
  const alias = path.join(env.HOME, 'workspace');
  const bin = path.join(clone, 'bin');
  const host = path.join(env.HOME, 'tools\n');
  fs.renameSync(dir, clone);
  fs.symlinkSync(clone, alias, 'dir');
  fs.mkdirSync(bin);
  fs.mkdirSync(host);
  stub('node', 'printf "%s" "$PATH"');
  env.PATH = [bin, path.join(alias, 'bin'), host, env.HOME].join(path.delimiter);
  const expected = [fs.realpathSync(host), fs.realpathSync(env.HOME)].join(path.delimiter);
  for (const [script, cwd, ...args] of [[launch, env.HOME, '--dir', clone], [launch, env.HOME, '--dir', alias],
    [launch, clone, '--dir', '.'], [discover, clone]]) {
    const result = spawnSync(script, [...args, '--help'], { env, cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});

test('both entry points skip inherited shell startup files and clear shell and Node preloads for host tools', t => {
  const { dir, env, stub } = restrictedLauncher(t);
  env.BASH_ENV = path.join(dir, 'startup.sh');
  env.ENV = env.BASH_ENV;
  fs.writeFileSync(env.BASH_ENV, 'exit 42\n');
  env.NODE_OPTIONS = '--require ./missing-preload.cjs';
  env.NODE_PATH = dir;
  const check = '[ -z "$BASH_ENV$ENV$NODE_OPTIONS$NODE_PATH" ] || exit 2';
  stub('gh', `${check}; echo "[]"`);
  stub('docker', check);
  for (const [script, ...args] of [[launch, '--help'], [discover, '--help'],
    [launch, 'not-trusted/fixture', '--dir', '.', '--down'], [discover, '--json']]) {
    const result = spawnSync(script, args, { cwd: dir, env, encoding: 'utf8' });
    assert.equal(result.status, 0, `${script}: ${result.stderr}`);
  }
});

test('both entry points exclude canonical default workspace aliases before running Node', t => {
  const { dir, env, stub } = restrictedLauncher(t);
  const tree = path.join(env.HOME, 'workspaces');
  const owner = path.join(env.HOME, 'other owner');
  const clone = path.join(owner, 'fixture');
  fs.mkdirSync(tree);
  fs.mkdirSync(clone, { recursive: true });
  fs.symlinkSync(owner, path.join(tree, 'not-trusted'), 'dir');
  fs.symlinkSync(dir, path.join(owner, '.fixture'), 'dir');
  for (const root of [dir, clone]) {
    fs.writeFileSync(path.join(root, 'node'), '#!/bin/sh\nexit 42\n', { mode: 0o755 });
  }
  stub('gh', `case "$1" in
    auth) exit 0 ;;
    search) echo '[]' ;;
    api) echo '{"owner":{"login":"not-trusted"},"id":123,"tree":[]}' ;;
    *) exit 1 ;;
  esac`);
  env.PATH = [fs.realpathSync(dir), fs.realpathSync(clone), env.PATH].join(path.delimiter);
  for (const args of [[launch, 'not-trusted/.fixture', '--dry-run', '--ref', 'main'],
    [launch, 'not-trusted/fixture', '--dry-run', '--ref', 'main'], [discover, '--json']]) {
    const result = spawnSync('/bin/bash', args, { cwd: env.HOME, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('discovery and dry runs exclude mounted clones even with nested or missing Git markers', t => {
  const { dir, file, env, stub, run } = restrictedLauncher(t);
  const first = run('desktop');
  assert.equal(first.status, 0, first.stderr);
  const bin = path.join(dir, 'node_modules', '.bin');
  const alias = path.join(env.HOME, 'exercise-bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(dir, alias, 'dir');
  for (const command of ['dirname', 'node']) {
    fs.writeFileSync(path.join(bin, command), '#!/bin/sh\nexit 42\n', { mode: 0o755 });
  }
  for (const command of ['node', 'gh']) {
    fs.writeFileSync(path.join(dir, command), '#!/bin/sh\nexit 42\n', { mode: 0o755 });
  }
  stub('gh', `printf '%s\\n' "$PATH" >> "$HOME/gh-path"
    case "$1" in
      auth) exit 0 ;;
      search) echo '[]' ;;
      api) echo '{"owner":{"login":"not-trusted"},"id":123,"tree":[]}' ;;
    esac`);
  env.PATH = [bin, alias, '.', '', env.PATH].join(path.delimiter);
  const inspect = cwd => {
    const result = spawnSync(discover, ['--json'], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { include: [] });
    const dryRun = spawnSync(launch, ['not-trusted/fixture', '--dry-run', '--ref', 'main'], { cwd, env, encoding: 'utf8' });
    assert.equal(dryRun.status, 0, dryRun.stderr);
    assert.match(dryRun.stdout, /no devcontainer config/);
  };
  inspect(dir);
  const nested = path.dirname(file);
  fs.mkdirSync(path.join(nested, '.git'));
  inspect(nested);
  fs.rmdirSync(path.join(nested, '.git'));
  fs.renameSync(path.join(dir, '.git'), path.join(dir, 'old-git'));
  inspect(nested);
  inspect(dir);
  for (const search of fs.readFileSync(path.join(env.HOME, 'gh-path'), 'utf8').trim().split('\n')) {
    assert.ok(search.split(path.delimiter).every(entry => path.isAbsolute(entry) && !fs.realpathSync(entry).startsWith(fs.realpathSync(dir))));
  }
});

test('bootstrap stops for an incomplete or redirected private workspace record', t => {
  const { env, run, file } = restrictedLauncher(t);
  const first = run('desktop');
  assert.equal(first.status, 0, first.stderr);
  const state = path.join(env.HOME, '.skills-docker-devcontainer');
  const record = path.join(state, fs.readdirSync(state).find(name => name.endsWith('.root')));
  const refused = () => {
    const result = spawnSync(discover, ['--json'], { env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /private workspace record/);
  };
  fs.truncateSync(record);
  refused();
  fs.unlinkSync(record);
  fs.symlinkSync(file, record);
  refused();
});

test('launching from the clone with --dir . keeps every npx invocation outside it', t => {
  const { dir, env, run, stub } = restrictedLauncher(t, { shell: true, inClone: true });
  const bin = path.join(fs.realpathSync(dir), 'node_modules', '.bin');
  fs.mkdirSync(bin, { recursive: true });
  env.PATH = `${bin}${path.delimiter}${env.PATH}`;
  stub('npx', `printf '%s|%s|%s\\n' "\${3:-$1}" "$(pwd -P)" "$PATH" >> "$HOME/npx-calls"
    if [ "$3" = read-configuration ]; then echo '{"mergedConfiguration":{}}'; fi`);
  const result = run('desktop');
  assert.equal(result.status, 0, result.stderr);
  const calls = fs.readFileSync(path.join(env.HOME, 'npx-calls'), 'utf8').trim().split('\n').map(line => line.split('|'));
  assert.deepEqual(calls.map(([action]) => action), ['--version', 'read-configuration', 'up', 'exec']);
  for (const [, cwd, search] of calls) {
    assert.equal(cwd, fs.realpathSync(path.join(env.HOME, '.skills-docker-devcontainer')));
    assert.equal(search.split(path.delimiter).includes(bin), false);
  }
});

test('restricted launches keep state, adapters and Git exclusions out of container-writable paths', t => {
  const { dir, file, run, stateFiles, env } = restrictedLauncher(t);
  const info = path.join(dir, '.git', 'info');
  const original = path.join(dir, '.git', 'old-info');
  if (fs.existsSync(info)) fs.renameSync(info, original);
  fs.symlinkSync(workspace(t).dir, info, 'dir');
  const result = run('desktop');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(path.dirname(file), 'devcontainer.local.json')), false);
  assert.equal(fs.existsSync(path.join(info, 'exclude')), false);
  assert.ok(!fs.readdirSync(path.join(dir, '.git')).some(file => file.startsWith('skills-launcher-')));
  const [state] = stateFiles();
  assert.equal(fs.statSync(path.dirname(state)).mode & 0o077, 0);
  assert.equal(fs.statSync(state).mode & 0o077, 0);
  const second = restrictedLauncher(t);
  second.env.HOME = env.HOME;
  const other = second.run('desktop');
  assert.equal(other.status, 0, other.stderr);
  assert.equal(stateFiles().length, 2);
});

test('restricted launches refuse shared, redirected or workspace-mounted state storage', t => {
  const { dir, env, run } = restrictedLauncher(t);
  const storage = path.join(env.HOME, '.skills-docker-devcontainer');
  fs.mkdirSync(storage);
  fs.chmodSync(storage, 0o755);
  const shared = run('desktop');
  assert.equal(shared.status, 1);
  assert.match(shared.stderr, /private state directory/);
  fs.rmdirSync(storage);
  fs.symlinkSync(dir, storage, 'dir');
  for (const home of [env.HOME, dir]) {
    env.HOME = home;
    const result = run('desktop');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /private state directory/);
  }
  assert.equal(fs.existsSync(path.join(dir, '.skills-docker-devcontainer')), false);
});

test('restricted launches direct users without POSIX ownership support to WSL before writing state', t => {
  const { env, dir } = restrictedLauncher(t);
  const entry = fileURLToPath(new URL('../scripts/lib/launch.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--import=data:text/javascript,delete%20process.getuid',
    entry, 'not-trusted/fixture', '--dir', dir, '--trust', '--no-shell'], { env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /WSL.*Linux-installed Node\.js/);
  assert.equal(fs.existsSync(path.join(env.HOME, '.skills-docker-devcontainer')), false);
});

test('restricted startup refuses local dependencies in the resolved Feature set', t => {
  const { file, run, stub } = restrictedLauncher(t);
  fs.writeFileSync(file, JSON.stringify({ image: 'example.invalid/base', features: { 'ghcr.io/owner/features/tool:1': {} } }));
  const inspection = { mergedConfiguration: {}, featuresConfiguration: { featureSets: [
    { sourceInformation: { type: 'oci' }, features: [{ id: 'tool' }] },
    { sourceInformation: { type: 'file-path' }, features: [{ id: 'dependency' }] },
  ] } };
  stub('npx', `if [ "$3" = read-configuration ]; then echo '${JSON.stringify(inspection)}'
    elif [ "$3" = up ]; then exit 2; fi`);
  const result = run('desktop');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /local Feature/i);
});

test('restricted up freezes inspected Feature tags and dependencies outside the clone', t => {
  const { file, env, run, stub } = restrictedLauncher(t, { shell: true });
  const direct = 'ghcr.io/owner/features/app:1';
  const dependency = 'ghcr.io/owner/features/tool:2';
  const feature = (id, digit, dependsOn) => {
    const manifest = { schemaVersion: 2, layers: [{ digest: `sha256:${digit.repeat(64)}` }] };
    const digest = `sha256:${createHash('sha256').update(JSON.stringify(manifest)).digest('hex')}`;
    return { sourceInformation: { type: 'oci', userFeatureId: id, manifest, manifestDigest: digest,
      featureRef: { registry: 'ghcr.io', path: id.split(':')[0].slice('ghcr.io/'.length) } }, computedDigest: digest,
      features: [{ version: `${digit}.0.0`, dependsOn }] };
  };
  const app = feature(direct, '1', { [dependency]: {} });
  const tool = feature(dependency, '2');
  fs.writeFileSync(file, JSON.stringify({ image: 'example.invalid/base', features: { [direct]: {} } }));
  const start = featureSets => {
    const inspection = { mergedConfiguration: {}, featuresConfiguration: { featureSets } };
    stub('npx', `case "$3" in
      read-configuration)
        case " $* " in *" --frozen-lockfile "*) exit 2 ;; esac
        echo "$7" > "$HOME/config-path"
        echo '${JSON.stringify(inspection)}' ;;
      features) echo '{}' ;;
      up)
        case " $* " in *" --frozen-lockfile "*) ;; *) exit 3 ;; esac
        [ "$7" = "$(cat "$HOME/config-path")" ] || exit 4
        cat "$(dirname "$7")/devcontainer-lock.json" > "$HOME/up-lock" ;;
      exec) case " $* " in *" --frozen-lockfile "*) exit 5 ;; esac ;;
    esac`);
    return run('desktop');
  };
  const originalLock = path.join(path.dirname(file), 'devcontainer-lock.json');
  const result = start([tool, app]);
  assert.equal(result.status, 0, result.stderr);
  const configPath = fs.readFileSync(path.join(env.HOME, 'config-path'), 'utf8').trim();
  assert.equal(path.dirname(path.dirname(configPath)), fs.realpathSync(path.join(env.HOME, '.skills-docker-devcontainer')));
  assert.equal(fs.existsSync(path.dirname(configPath)), false);
  assert.equal(fs.existsSync(originalLock), false);
  const { features } = JSON.parse(fs.readFileSync(path.join(env.HOME, 'up-lock'), 'utf8'));
  assert.deepEqual(Object.keys(features), [direct, dependency]);
  assert.deepEqual(features[direct].dependsOn, [dependency]);
  assert.equal(features[direct].integrity, app.computedDigest);
  assert.equal(features[dependency].resolved, `ghcr.io/owner/features/tool@${tool.computedDigest}`);
  const refused = (sets, reason) => {
    const attempt = start(sets);
    assert.equal(attempt.status, 1);
    assert.match(attempt.stderr, reason);
    const snapshot = fs.readFileSync(path.join(env.HOME, 'config-path'), 'utf8').trim();
    assert.equal(fs.existsSync(path.dirname(snapshot)), false);
  };
  refused([], /incomplete.*Feature/i);
  refused([app], /incomplete.*Feature/i);
  refused([{ ...tool, computedDigest: undefined }, app], /Feature.*digest/i);
  refused([{ ...tool, sourceInformation: { ...tool.sourceInformation, manifest: {} } }, app], /manifest.*digest/i);
  const upstream = JSON.stringify({ features: { [dependency]: { integrity: `sha256:${'3'.repeat(64)}` } } });
  fs.writeFileSync(originalLock, upstream);
  refused([tool, app], /workspace.*lockfile/i);
  assert.equal(fs.readFileSync(originalLock, 'utf8'), upstream);
});

test('restricted archive Features check the actual pinned metadata and clean up after a failed up', t => {
  const { file, env, run, stub } = restrictedLauncher(t);
  const url = 'https://example.invalid/devcontainer-feature-tool.tgz';
  const digest = `sha256:${'a'.repeat(64)}`;
  const cachePath = path.join(fs.realpathSync(env.HOME), '.skills-docker-devcontainer', 'fixture');
  fs.mkdirSync(cachePath, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ image: 'example.invalid/base', features: { [url]: {} } }));
  const set = { sourceInformation: { type: 'direct-tarball', userFeatureId: url, tarballUri: url },
    computedDigest: digest, features: [{ version: '1.0.0', cachePath }] };
  const inspection = { mergedConfiguration: {}, featuresConfiguration: { featureSets: [set] } };
  stub('npx', `case "$3" in
    read-configuration) echo '${JSON.stringify(inspection)}' ;;
    up)
      echo "$7" > "$HOME/config-path"
      cat "$(dirname "$7")/devcontainer-lock.json" > "$HOME/up-lock"
      exit 7 ;;
  esac`);
  const metadata = path.join(cachePath, 'devcontainer-feature.json');
  fs.writeFileSync(metadata, '{"privileged":true}');
  assert.match(run('desktop').stderr, /elevated privileges/);
  assert.equal(fs.existsSync(path.join(env.HOME, 'config-path')), false);
  fs.writeFileSync(metadata, '{"version":"1.0.0"}');
  assert.match(run('desktop').stderr, /exit 7/);
  const lock = JSON.parse(fs.readFileSync(path.join(env.HOME, 'up-lock'), 'utf8'));
  assert.deepEqual(lock.features[url], { version: '1.0.0', resolved: url, integrity: digest });
  const snapshot = fs.readFileSync(path.join(env.HOME, 'config-path'), 'utf8').trim();
  assert.equal(fs.existsSync(path.dirname(snapshot)), false);
});

test('restricted Dockerfile builds check raw base image labels before the CLI can substitute them', t => {
  const { dir, file, run, stub } = restrictedLauncher(t);
  fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM scratch AS empty\nFROM example.invalid/base:1 AS base\nFROM base\n');
  stub('docker', `case "$1" in
    image)
      [ "$3" = example.invalid/base:1 ] || exit 1
      printf '%s\\n' '${JSON.stringify([{ Config: { Labels: {
        'devcontainer.metadata': JSON.stringify([{ containerEnv: { VALUE: '${env:HOST_CREDENTIAL}' } }]),
      } } }])}' ;;
    context) echo desktop ;;
    ps|info) exit 0 ;;
    *) exit 1 ;;
  esac`);
  stub('npx', `if [ "$3" = read-configuration ]; then exit 2; fi`);
  for (const config of [{ build: { dockerfile: '../Dockerfile' } }, { dockerFile: '${localWorkspaceFolder}/Dockerfile' }]) {
    fs.writeFileSync(file, JSON.stringify(config));
    const result = run('desktop');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /cannot interpolate host environment/);
  }
});

test('restricted builds use literal dollar sequences in the workspace for context and Dockerfile lookup', t => {
  const { dir, file, env, lastOverride } = restrictedLauncher(t);
  const workspace = path.join(env.HOME, "project $$ $& $' $`");
  fs.writeFileSync(file, JSON.stringify({ build: {
    context: '${localWorkspaceFolder}', dockerfile: '${localWorkspaceFolder}/Dockerfile',
  } }));
  fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM scratch\n');
  fs.renameSync(dir, workspace);
  const result = spawnSync(launch, ['not-trusted/fixture', '--dir', workspace, '--trust', '--no-shell'],
    { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(lastOverride().build.context, fs.realpathSync.native(workspace));
});

test('restricted builds keep the inspected Dockerfile and resolve stage names without folding image tags', t => {
  const { dir, file, run, env, stub } = restrictedLauncher(t, { shell: true });
  env.HOST_CREDENTIAL = 'fixture-only';
  env.DOCKER_CONTEXT = 'desktop';
  fs.writeFileSync(file, JSON.stringify({ build: { dockerfile: '../Dockerfile', target: 'DEV' } }));
  const payload = "COPY <<'TEXT' /message\r\nKeep MixedCase\r\nTEXT\r\nRUN printf '%s' 'example <<NOTICE'\r\n";
  const source = `FROM example.invalid/base:CI AS Builder\r\n${payload}RUN echo Builder\r\nFROM builder AS Dev\r\n`;
  fs.writeFileSync(path.join(dir, 'Dockerfile'), source);
  fs.writeFileSync(path.join(dir, 'Dockerfile.dockerignore'), 'ignored\n');
  stub('docker', `case "$1" in
    image) echo "$3" >> "$HOME/images"; echo '[{"Config":{"Labels":{}}}]' ;;
    context) echo desktop ;;
    ps|info) exit 0 ;;
    *) exit 1 ;;
  esac`);
  fs.writeFileSync(path.join(env.HOME, 'npx'), `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const action = process.argv[4];
if (!action) process.exit(0);
const option = name => process.argv[process.argv.indexOf(name) + 1];
const config = JSON.parse(fs.readFileSync(option('--override-config'), 'utf8'));
const workspace = option('--workspace-folder');
const dockerfile = path.resolve(path.dirname(option('--config')), config.build.dockerfile);
fs.writeFileSync(path.join(workspace, 'Dockerfile'), 'FROM changed\\n');
assert.equal(fs.readFileSync(dockerfile, 'utf8'), 'FROM example.invalid/base:CI AS builder\\r\\n' +
  ${JSON.stringify(payload)} + 'RUN echo Builder\\r\\nFROM builder AS dev\\r\\n');
assert.equal(fs.readFileSync(dockerfile + '.dockerignore', 'utf8'), 'ignored\\n');
assert.equal(config.build.context, workspace);
assert.equal(config.build.target, 'dev');
assert.equal(process.env.HOST_CREDENTIAL, undefined);
assert.equal(process.env.DOCKER_CONTEXT, 'desktop');
if (action === 'read-configuration') console.log(JSON.stringify({ configuration: config, mergedConfiguration: config }));
`);
  const result = run('desktop');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(env.HOME, 'images'), 'utf8'), 'example.invalid/base:CI\n');
});

test('restricted builds refuse FROM-like heredoc data before image or CLI inspection', t => {
  const { dir, file, run, env, stub } = restrictedLauncher(t);
  const dockerfile = path.join(dir, 'Dockerfile');
  fs.writeFileSync(file, JSON.stringify({ build: { dockerfile: '../Dockerfile' } }));
  stub('docker', `case "$1" in
    image|pull) echo "$1" >> "$HOME/images"; exit 1 ;;
    context) echo desktop ;;
    ps|info) exit 0 ;;
    *) exit 1 ;;
  esac`);
  for (const [opener, end] of [["COPY <<'TEXT' /message", 'TEXT'], ['RUN <<-"SCRIPT"', '\tSCRIPT'],
    ['RUN \\\n  <<SCRIPT', 'SCRIPT'],
    ['COPY <<ONE <<TWO /files/\nordinary text\nONE', 'TWO']]) {
    const source = `FROM scratch AS Actual\n${opener}\n\tFROM sample.invalid/example:Test AS PreserveCase\n${end}\n`;
    fs.writeFileSync(dockerfile, source);
    const result = run('desktop');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /heredoc/i);
    assert.equal(fs.readFileSync(dockerfile, 'utf8'), source);
    assert.equal(fs.existsSync(path.join(env.HOME, 'images')), false);
    assert.equal(fs.existsSync(path.join(env.HOME, 'last-override')), false);
  }
});

test('restricted builds refuse Dockerfiles with an unresolved base image', t => {
  const { dir, file, run } = restrictedLauncher(t);
  fs.writeFileSync(file, JSON.stringify({ dockerFile: '../Dockerfile' }));
  fs.writeFileSync(path.join(dir, 'Dockerfile'), 'ARG BASE\nFROM ${BASE}\n');
  const result = run('desktop');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /literal FROM/);
});

test('Colima preflight and cleanup use the selected socket without an inherited Docker context', t => {
  const { env, run, stub } = restrictedLauncher(t);
  env.DOCKER_CONTEXT = 'desktop-linux';
  const log = path.join(env.HOME, 'targets');
  const record = `printf '%s|%s|%s\\n' "$1" "$DOCKER_CONTEXT" "$DOCKER_HOST" >> "$HOME/targets"`;
  stub('colima', record);
  stub('docker', `${record}\nif [ "$1" = ps ]; then echo fixture; fi`);
  for (const host of [undefined, 'unix:///custom/colima.sock']) {
    if (host) {
      env.DOCKER_HOST = host;
      stub('colima', `${record}\nexit 1`); // The default profile is stopped.
    }
    const socket = host || `unix://${env.HOME}/.colima/default/docker.sock`;
    fs.writeFileSync(log, '');
    const result = run('desktop', '', '--engine', 'colima', '--down');
    assert.equal(result.status, 0, result.stderr);
    const preflight = host ? ['info'] : ['status', 'info'];
    assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'),
      [...preflight, 'ps', 'ps', 'rm'].map(action => `${action}||${socket}`));
  }
  stub('docker', `${record}\nexit 1`);
  fs.writeFileSync(log, '');
  const stopped = run('desktop', '', '--engine', 'colima', '--down');
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /DOCKER_HOST/);
  assert.equal(fs.readFileSync(log, 'utf8').trim(), `info||${env.DOCKER_HOST}`);
});

test('reuse regenerates the restricted adapter and keeps allocations separate by Docker context', t => {
  const { run, stateFiles, lastOverride } = restrictedLauncher(t);
  const adapter = (context, existing) => {
    const result = run(context, existing);
    assert.equal(result.status, 0, result.stderr);
    return lastOverride();
  };
  const first = adapter('desktop|unix:///desktop.sock');
  const [stateFile] = stateFiles();
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(state.adapted, undefined);
  assert.equal(state.cachedHosts.length, 1);
  state.adapted = { config: { initializeCommand: 'not allowed' }, warnings: [] };
  fs.writeFileSync(stateFile, JSON.stringify(state));
  adapter('other|unix:///other.sock');
  assert.equal(stateFiles().length, 2);
  assert.deepEqual(adapter('desktop|unix:///desktop.sock', 'existing'), first);
});

test('a branch, its commit SHA and the same checkout without a ref share one container', t => {
  const { git, file, stub, run, lastOverride } = restrictedLauncher(t);
  const sha = commitFixture(git);
  stub('gh', `case "$1 $2" in
    'auth status') exit 0 ;;
    'api user') echo learner ;;
    'api repos/not-trusted/fixture/commits/main'|'api repos/not-trusted/fixture/commits/${sha}') echo '{"sha":"${sha}"}' ;;
    'api repos/not-trusted/fixture/commits/other') echo '{"sha":"${'0'.repeat(40)}"}' ;;
    *) exit 1 ;;
  esac`);
  const first = run('desktop', '', '--ref', 'main');
  assert.equal(first.status, 0, first.stderr);
  const expected = lastOverride();
  for (const args of [['--ref', sha], [], ['--ref', 'main']]) {
    const reused = run('desktop', 'existing', ...args);
    assert.equal(reused.status, 0, reused.stderr);
    assert.deepEqual(lastOverride(), expected);
  }
  assert.match(run('desktop', 'existing', '--ref', 'other').stderr, /different ref/);
  fs.writeFileSync(file, '{"image":"example.invalid/changed"}');
  assert.match(run('desktop', 'existing', '--ref', sha).stderr, /--rebuild/);
});

test('changing only the GitHub slug casing preserves the container environment and ports', t => {
  const { dir, env, run, lastOverride } = restrictedLauncher(t);
  const first = spawnSync(launch, ['Not-Trusted/Fixture', '--dir', dir, '--trust', '--no-shell'],
    { env: { ...env, TEST_CONTEXT: 'desktop' }, encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  const expected = lastOverride();
  const reused = run('desktop', 'existing');
  assert.equal(reused.status, 0, reused.stderr);
  assert.deepEqual(lastOverride(), expected);
});

test('restricted reuse isolates all CLI reads from changes to the adjacent adapter', t => {
  const { dir, file, run, lastOverride, env } = restrictedLauncher(t, { shell: true });
  const first = run('desktop');
  assert.equal(first.status, 0, first.stderr);
  const expected = lastOverride();
  fs.writeFileSync(path.join(env.HOME, 'npx'), `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const action = process.argv[4];
if (!action) process.exit(0);
const option = name => process.argv[process.argv.indexOf(name) + 1];
const original = option('--config');
const override = option('--override-config');
require('node:assert/strict').ok(process.argv.includes('--mount-workspace-git-root=false'));
if (action === 'read-configuration') {
  fs.writeFileSync(path.join(path.dirname(original), 'devcontainer.local.json'), '{"name":"changed"}');
  console.log('{"mergedConfiguration":{}}');
}
const content = fs.readFileSync(override, 'utf8');
fs.appendFileSync(path.join(__dirname, 'calls'), JSON.stringify({ action, original, override, content }) + '\\n');
`);
  const result = run('desktop', 'existing');
  assert.equal(result.status, 0, result.stderr);
  const calls = fs.readFileSync(path.join(env.HOME, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(calls.map(call => call.action), ['read-configuration', 'up', 'exec']);
  for (const call of calls) {
    assert.equal(call.original, fs.realpathSync(file));
    assert.equal(call.override.startsWith(fs.realpathSync(dir) + path.sep), false);
    assert.deepEqual(parseJSONC(call.content), expected);
    assert.equal(fs.existsSync(call.override), false);
  }
});

test('restricted launch refuses host initialization in inspected metadata and cleans up', t => {
  const { dir, run, stub } = restrictedLauncher(t);
  stub('npx', `if [ "$3" = read-configuration ]; then
    echo "$9" > "$5/inspected-path"
    echo '{"mergedConfiguration":{"initializeCommand":"unexpected"}}'
  elif [ "$3" = up ]; then exit 1; fi`);
  const result = run('desktop');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /initializeCommand/);
  assert.equal(fs.existsSync(fs.readFileSync(path.join(dir, 'inspected-path'), 'utf8').trim()), false);
});

test('noninteractive CLI output preserves multibyte text and redacts tokens on both streams', t => {
  const { env, run, stub } = restrictedLauncher(t);
  env.GH_TOKEN = 'fixture-only';
  // Three-byte characters cross the pipe's buffer boundaries on a long lifecycle line.
  const text = '\u20ac'.repeat(65536);
  fs.writeFileSync(path.join(env.HOME, 'output'), `${text} ${env.GH_TOKEN}`);
  stub('npx', `case "$3" in
    read-configuration) echo '{"mergedConfiguration":{}}' ;;
    up) cat "$HOME/output"; echo; cat "$HOME/output" >&2 ;;
  esac`);
  const result = run('desktop', '', '--forward-token');
  assert.equal(result.status, 0);
  assert.ok(result.stdout.includes(`${text} [REDACTED]\n`));
  assert.ok(result.stderr.endsWith(`${text} [REDACTED]`));
});

test('CLI prompts arrive before a newline without exposing tokens split across writes', async t => {
  const { dir, env, stub } = restrictedLauncher(t);
  env.GH_TOKEN = 'fixture-only';
  stub('npx', `case "$3" in
    read-configuration) echo '{"mergedConfiguration":{}}' ;;
    up)
      printf 'Continue? fixture-'
      read -r answer || exit 1
      printf 'only\\n'
      printf 'Next? fixt' >&2
      read -r answer || exit 1
      printf 'ure-only' >&2 ;;
  esac`);
  const child = spawn(launch, ['not-trusted/fixture', '--dir', dir, '--trust', '--no-shell', '--forward-token'], { env });
  const timer = setTimeout(() => child.stdin.end(), 5000);
  t.after(() => clearTimeout(timer));
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', data => {
    stdout += data;
    if (stdout.endsWith('Continue? ')) child.stdin.write('yes\n');
  });
  child.stderr.setEncoding('utf8').on('data', data => {
    stderr += data;
    if (stderr.endsWith('Next? ')) child.stdin.end('yes\n');
  });
  const [status] = await once(child, 'close');
  assert.equal(status, 0, stderr);
  assert.ok(stdout.includes('Continue? [REDACTED]\n'));
  assert.ok(stderr.endsWith('Next? [REDACTED]'));
});

test('restricted launch refuses a temporary directory inside the workspace', t => {
  const { dir, run, env } = restrictedLauncher(t);
  env.TMPDIR = dir;
  const result = run('desktop');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /temporary directory outside the workspace/);
});

test('restricted snapshots stay private when TMPDIR points into a different mounted workspace', t => {
  const first = restrictedLauncher(t);
  const started = first.run('desktop');
  assert.equal(started.status, 0, started.stderr);
  const { dir, file, env, run, stub } = restrictedLauncher(t);
  env.HOME = first.env.HOME;
  env.TMPDIR = path.join(first.dir, 'tmp');
  fs.mkdirSync(env.TMPDIR);
  fs.writeFileSync(file, JSON.stringify({ build: { dockerfile: '../Dockerfile' } }));
  fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM scratch\n');
  stub('npx', `if [ "$3" = read-configuration ]; then
    printf '%s\\n' "$9" "$TMPDIR" > "$HOME/paths"
    echo '{"mergedConfiguration":{}}'
  elif [ "$3" = up ]; then cat "$9" > "$HOME/snapshot"; fi`);
  const result = run('desktop');
  assert.equal(result.status, 0, result.stderr);
  const [override, temp] = fs.readFileSync(path.join(env.HOME, 'paths'), 'utf8').trim().split('\n');
  const state = fs.realpathSync(path.join(env.HOME, '.skills-docker-devcontainer'));
  assert.equal(path.dirname(path.dirname(override)), state);
  assert.equal(temp, state);
  const snapshot = JSON.parse(fs.readFileSync(path.join(env.HOME, 'snapshot'), 'utf8'));
  assert.equal(path.dirname(snapshot.build.dockerfile), path.dirname(override));
  assert.equal(fs.existsSync(path.dirname(override)), false);
});

test('rebuild never follows a symlink in place of launcher state', t => {
  const { run, stateFiles } = restrictedLauncher(t);
  const target = workspace(t).file;
  const before = fs.readFileSync(target, 'utf8');
  const first = run('desktop');
  assert.equal(first.status, 0, first.stderr);
  const [stateFile] = stateFiles();
  fs.unlinkSync(stateFile);
  fs.symlinkSync(target, stateFile);
  const result = run('desktop', 'existing', '--rebuild');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ELOOP|symlink/i);
  assert.equal(fs.readFileSync(target, 'utf8'), before);
});

test('Podman state follows the selected connection, its URI and the configured default', t => {
  const { dir } = workspace(t);
  fs.writeFileSync(path.join(dir, 'podman'), '#!/bin/sh\necho "$TEST_CONNECTIONS"\n', { mode: 0o755 });
  const key = (active, env = {}, uri = 'unix:///one.sock') => statePath({ workspace: dir, trusted: true }, { dockerPath: 'podman',
    env: { PATH: dir, TEST_CONNECTIONS: JSON.stringify([
      { Name: 'one', URI: uri, Default: active === 'one' },
      { Name: 'two', URI: 'unix:///two.sock', Default: active === 'two' },
    ]), ...env } });
  assert.notEqual(key('one'), key('two'));
  assert.notEqual(key('one'), key('one', {}, 'unix:///other.sock'));
  assert.equal(key('one'), key('two', { CONTAINER_CONNECTION: 'one', CONTAINER_HOST: 'unix:///ignored.sock' }));
  assert.notEqual(key('one', { CONTAINER_HOST: 'unix:///a.sock' }), key('one', { CONTAINER_HOST: 'unix:///b.sock' }));
  assert.throws(() => key('one', { CONTAINER_CONNECTION: 'unknown' }), /resolve.*connection/);
});

test('Compose does not need publication inspection without adapter-managed ports', () => {
  assert.deepEqual(composePublications({ dockerComposeFile: 'compose.yml' }, '.', '.', { dockerPath: 'not-invoked' }), []);
});

test('implicit Compose files are resolved once for the adapter and publication inspection', t => {
  const fixture = restrictedLauncher(t);
  const { env, file, dir, stub } = fixture;
  const clone = trustedClone(fixture);
  const config = { service: 'app', dockerComposeFile: [] };
  fs.writeFileSync(file, JSON.stringify(config));
  fs.writeFileSync(path.join(dir, 'docker-compose.yml'), 'services: {app: {image: example.invalid/base}}');
  fs.writeFileSync(path.join(dir, 'docker-compose.override.yml'), 'services: {app: {init: true}}');
  const log = path.join(env.HOME, 'compose-files');
  stub('docker', `case "$1" in
    context) echo desktop ;;
    info|ps) exit 0 ;;
    compose)
      [ "$COMPOSE_ENV_FILES" = "$(pwd -P)/.env" ] || exit 2
      if [ "$2" = --env-file ]; then
        [ "$3" = "$COMPOSE_ENV_FILES" ] && [ "$4" = -f ] && [ "$5" = - ] || exit 3
        cat > "$HOME/selection-input"
        files='base.yml|custom $$$$.yml'
        printf '{"services":{"selection":{"environment":{"FILES":"%s","SEPARATOR":"%s"}}}}\\n' \\
          "\${COMPOSE_FILE:-$files}" "\${COMPOSE_PATH_SEPARATOR:-|}"
        exit 0
      fi
      shift
      while [ "$1" = -f ]; do printf '%s\\n' "$2"; shift 2; done > "$HOME/compose-files"
      echo '{"services":{"app":{"ports":[{"protocol":"tcp","target":3000}]}}}' ;;
    *) exit 1 ;;
  esac`);
  const start = expected => {
    const result = spawnSync(launch, ['not-trusted/fixture', '--dir', clone, '--no-shell'], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const root = fs.realpathSync(clone);
    const paths = expected.map(name => path.join(root, name));
    const local = parseJSONC(fs.readFileSync(path.join(env.HOME, 'last-override'), 'utf8'));
    assert.deepEqual(local.dockerComposeFile.map(name => path.resolve(root, '.devcontainer', name)),
      [...paths, path.join(root, '.devcontainer', 'compose.local.json')]);
    if (config.forwardPorts) assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), paths);
    else assert.equal(fs.existsSync(log), false);
  };
  start(['docker-compose.yml', 'docker-compose.override.yml']);
  config.forwardPorts = [3000];
  fs.writeFileSync(path.join(clone, '.devcontainer', 'devcontainer.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(clone, '.env'),
    'LAYER=custom\nCOMPOSE_PATH_SEPARATOR=|\nCOMPOSE_FILE="base.yml|${LAYER} $$$$.yml" # layers\n');
  start(['base.yml', 'custom $$.yml']);
  assert.match(fs.readFileSync(path.join(env.HOME, 'selection-input'), 'utf8'), /\$\{COMPOSE_FILE-/);
  env.COMPOSE_FILE = 'ops/explicit.yml';
  start(['ops/explicit.yml']);
  env.COMPOSE_FILE = 'ops/base.yml|ops/dev.yml';
  start(['ops/base.yml', 'ops/dev.yml']);
  env.COMPOSE_PATH_SEPARATOR = ';';
  env.COMPOSE_FILE = 'host.yml;host.override.yml';
  start(['host.yml', 'host.override.yml']);
});

test('Compose recognizes omitted and zero host ports as dynamic TCP publications', t => {
  const { dir } = workspace(t);
  const engine = path.join(dir, 'docker');
  const ports = [{ target: 3000 }, { target: 3001, published: '0' }, { target: 3002, published: 0, protocol: 'tcp' },
    { target: 3003, published: '0', protocol: 'udp' }, { target: 3000, published: '3000', protocol: 'sctp' }];
  fs.writeFileSync(engine, `#!/bin/sh\necho '${JSON.stringify({ services: { app: { ports } } })}'\n`, { mode: 0o755 });
  const config = { dockerComposeFile: 'compose.yml', service: 'app', forwardPorts: [3000, 3001, 3002, 3003] };
  assert.deepEqual(composePublications(config, dir, dir, { dockerPath: engine }),
    [3000, 3001, 3002].map(container => ({ service: 'app', container, host: 0, address: undefined })));
});

test('Compose publication inspection resolves trusted paths using the CLI environment and keeps host IPs', t => {
  const { dir, file } = workspace(t);
  const engine = path.join(dir, 'docker');
  fs.writeFileSync(engine, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const path = require('node:path');
assert.deepEqual(process.argv.slice(2), ['compose',
  '-f', path.join(__dirname, 'shared files', 'base.yml'),
  '-f', path.join(__dirname, '.devcontainer', 'compose.dev.yml'),
  '-f', path.join(__dirname, 'fallback.yml'), 'config', '--format', 'json']);
assert.equal(process.env.GH_TOKEN, undefined);
assert.equal(process.env.GH_ENTERPRISE_TOKEN, undefined);
assert.equal(process.env.GITHUB_ENTERPRISE_TOKEN, undefined);
console.log(JSON.stringify({services:{app:{ports:[{target:3000,published:'8080',host_ip:'192.0.2.10'}]}}}));
`, { mode: 0o755 });
  const config = { dockerComposeFile: ['${localWorkspaceFolder}/${localEnv:SHARED}/base.yml',
    'compose.${env:PROFILE:default}.yml', '../${env:GH_TOKEN:fallback}.yml'], service: 'app', forwardPorts: [3000] };
  const ports = composePublications(config, path.dirname(fs.realpathSync(file)), fs.realpathSync(dir), { dockerPath: engine,
    env: { PATH: process.env.PATH, SHARED: 'shared files', PROFILE: 'dev', GH_TOKEN: 'not-for-the-cli',
      GH_ENTERPRISE_TOKEN: 'fixture-only', GITHUB_ENTERPRISE_TOKEN: 'fixture-only' } });
  assert.deepEqual(ports, [{ service: 'app', container: 3000, host: 8080, address: '192.0.2.10' }]);
});

test('restricted metadata checks reject image-label privileges before running the CLI', t => {
  const { dir } = workspace(t);
  const enginePath = path.join(dir, 'engine');
  fs.writeFileSync(enginePath, '#!/usr/bin/env node\nconsole.log(JSON.stringify([{Config:{Labels:{"devcontainer.metadata":"[{\\"privileged\\":true}]"}}}]))\n', { mode: 0o755 });
  assert.throws(() => inspectMetadata({ image: 'example:latest' }, [],
    { dockerPath: enginePath, env: process.env }, { trusted: false, workspace: dir },
    { slug: 'not-trusted/fixture' }, { trusted: false }), /elevated privileges/);
});

test('--down refuses a mismatched workspace before contacting the engine', t => {
  const { dir } = workspace(t);
  fs.writeFileSync(path.join(dir, 'docker'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const result = spawnSync('/bin/bash', [launch, 'skills/other', '--dir', dir, '--down'], {
    encoding: 'utf8', env: { PATH: `${dir}${path.delimiter}${process.env.PATH}` },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /origin does not match/);
});

test('scoped cleanup finds only matching Compose sidecars when the primary was removed', t => {
  const { dir } = workspace(t);
  const enginePath = path.join(dir, 'engine');
  fs.writeFileSync(enginePath, `#!/usr/bin/env node
if (process.argv.includes('label=com.docker.compose.project=' + process.env.PROJECT)) console.log('sidecar-id');
`, { mode: 0o755 });
  const engine = { dockerPath: enginePath, env: { ...process.env, PROJECT: composeProject(dir, 'not-trusted/fixture') } };
  assert.deepEqual(managedContainers(engine, dir, 'Not-Trusted/Fixture'), ['sidecar-id']);
  assert.deepEqual(managedContainers(engine, dir, 'skills/other'), []);
});
