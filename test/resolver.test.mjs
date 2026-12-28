import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, resolveInput, validateRef, selectConfig, workspacePath } from '../scripts/lib/resolver.mjs';

test('all supported repository forms, arbitrary owners and refs', () => {
  for (const input of ['hello', 'hello.git', 'skills/hello', 'skills/hello.git',
    'https://github.com/skills/hello', 'https://github.com/skills/hello.git/',
    'git@github.com:skills/hello.git']) {
    assert.deepEqual(resolveInput(input), { owner: 'skills', repo: 'hello', slug: 'skills/hello', ref: undefined });
  }
  assert.deepEqual(resolveInput('https://github.com/my-owner/re.po/tree/topic/add-docs'),
    { owner: 'my-owner', repo: 're.po', slug: 'my-owner/re.po', ref: 'topic/add-docs' });
  assert.equal(resolveInput('somebody/.github', 'v1.0').ref, 'v1.0');
  assert.equal(workspacePath({}, resolveInput('somebody/hello'), '/tmp'), '/tmp/workspaces/somebody/hello');
  assert.equal(workspacePath({ dir: '/custom' }, resolveInput('hello'), '/tmp'), '/custom');
});

test('rejects path traversal, malformed URLs, flags and shell metacharacters', () => {
  for (const input of ['../x', 'skills/..', 'skills/-x', '-x', 'a--b/repo',
    'a/b/c', 'a;id/b', 'a/b\nx', 'https://evil.test/a/b', 'https://github.com/a/b?x',
    'https://github.com/a/b/tree/a%2Fb', 'git@evil.test:a/b', 'skills/hello/../../x']) {
    assert.throws(() => resolveInput(input), undefined, input);
  }
  for (const ref of ['-x', 'foo..bar', '.hidden', 'a/.hidden', 'a//b', 'a/', 'a.lock', 'a.lock/b', 'x@{1}', 'a b', 'a;id', 'a~1']) {
    assert.throws(() => validateRef(ref), undefined, ref);
  }
  assert.throws(() => resolveInput('https://github.com/a/b/tree/main', 'other'), /conflicts/);
});

test('flags have explicit values and no silently ignored input', () => {
  assert.equal(parseArgs(['foo', '--engine', 'podman', '--trust', '--no-shell']).engine, 'podman');
  assert.equal(parseArgs(['-h']).help, true);
  for (const args of [[], ['foo', '--wat'], ['foo', 'bar'], ['foo', '--dir'],
    ['foo', '--ref', '--trust'], ['foo', '--engine', 'sudo'], ['foo', '--config-name', '../x'],
    ['foo', '--down', '--rebuild'], ['foo', '--override', '--override-file', 'patch.json']]) {
    assert.throws(() => parseArgs(args), undefined, args.join(' '));
  }
});

test('config discovery follows precedence and named-config selection', () => {
  const files = ['.devcontainer/python/devcontainer.json', '.devcontainer/node/devcontainer.json'];
  assert.throws(() => selectConfig(files), /--config-name: node, python/);
  assert.equal(selectConfig(files, 'python'), files[0]);
  assert.equal(selectConfig([files[0]]), files[0]);
  assert.equal(selectConfig([...files, '.devcontainer.json']), '.devcontainer.json');
  assert.equal(selectConfig([...files, '.devcontainer.json', '.devcontainer/devcontainer.json']), '.devcontainer/devcontainer.json');
  assert.throws(() => selectConfig(files, 'missing'), /Available: node, python/);
  assert.equal(selectConfig(['README.md']), undefined);
});
