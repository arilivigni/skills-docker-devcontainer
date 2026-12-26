import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { localConfig, writeAdapters, fetchWorkspace, inspectMetadata, managedContainers } from '../scripts/lib/runtime.mjs';
import { parseJSONC } from '../scripts/lib/jsonc.mjs';

const launch = fileURLToPath(new URL('../scripts/launch.sh', import.meta.url));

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
  writeAdapters(dir, file, { config: { image: 'updated' } });
  assert.match(fs.readFileSync(local, 'utf8'), /updated/);
});

test('never overwrites a tracked or user-owned adapter', t => {
  const { dir, file, git } = workspace(t);
  const local = path.join(path.dirname(file), 'devcontainer.local.json');
  fs.writeFileSync(local, '{}');
  assert.throws(() => writeAdapters(dir, file, { config: {} }), /not generated/);
  git(['add', '.']);
  assert.throws(() => writeAdapters(dir, file, { config: {} }), /tracked file/);
});

test('workspace reuse checks repository identity rather than trusting an arbitrary directory', t => {
  const { dir } = workspace(t);
  assert.equal(fetchWorkspace({ slug: 'not-trusted/fixture' }, dir, false), fs.realpathSync(dir));
  assert.throws(() => fetchWorkspace({ slug: 'skills/other' }, dir, false), /origin does not match/);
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

test('reuse regenerates the restricted adapter and keeps allocations separate by Docker context', t => {
  const { dir, file } = workspace(t);
  fs.writeFileSync(file, JSON.stringify({ build: { dockerfile: 'Dockerfile' }, forwardPorts: [3000] }));
  const stub = (name, script) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  stub('gh', 'exit 1');
  stub('docker', `case "$1" in
    context) echo "$TEST_CONTEXT" ;;
    ps) echo "$TEST_CONTAINER" ;;
    info) exit 0 ;;
    *) exit 1 ;;
  esac`);
  stub('npx', `if [ "$3" = read-configuration ]; then echo '{"mergedConfiguration":{}}'; fi`);
  const run = (context, existing = '') => {
    const result = spawnSync('/bin/bash', [launch, 'not-trusted/fixture', '--dir', dir, '--trust', '--no-shell'], {
      encoding: 'utf8', env: { PATH: `${dir}${path.delimiter}${process.env.PATH}`, TEST_CONTEXT: context, TEST_CONTAINER: existing },
    });
    assert.equal(result.status, 0, result.stderr);
    return parseJSONC(fs.readFileSync(path.join(path.dirname(file), 'devcontainer.local.json'), 'utf8'));
  };
  const stateFiles = () => fs.readdirSync(path.join(dir, '.git')).filter(name => name.startsWith('skills-launcher-'));
  const first = run('desktop|unix:///desktop.sock');
  const stateFile = path.join(dir, '.git', stateFiles()[0]);
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(state.adapted, undefined);
  assert.equal(state.cachedHosts.length, 1);
  state.adapted = { config: { initializeCommand: 'not allowed' }, warnings: [] };
  fs.writeFileSync(stateFile, JSON.stringify(state));
  run('other|unix:///other.sock');
  assert.equal(stateFiles().length, 2);
  assert.deepEqual(run('desktop|unix:///desktop.sock', 'existing'), first);
});

test('restricted metadata checks reject image-label privileges before running the CLI', t => {
  const { dir } = workspace(t);
  const enginePath = path.join(dir, 'engine');
  fs.writeFileSync(enginePath, '#!/usr/bin/env node\nconsole.log(JSON.stringify([{Config:{Labels:{"devcontainer.metadata":"[{\\"privileged\\":true}]"}}}]))\n', { mode: 0o755 });
  assert.throws(() => inspectMetadata({ image: 'example:latest' }, [],
    { dockerPath: enginePath, env: process.env }, { trusted: false, workspace: dir },
    { slug: 'not-trusted/fixture' }, { trusted: false }), /elevated privileges/);
});

test('scoped cleanup includes Compose sidecars even when the primary was removed', t => {
  const { dir } = workspace(t);
  const enginePath = path.join(dir, 'engine');
  fs.writeFileSync(enginePath, '#!/usr/bin/env node\nif(process.argv.some(a=>a.includes("com.docker.compose.project="))) console.log("sidecar-id");\n', { mode: 0o755 });
  assert.deepEqual(managedContainers({ dockerPath: enginePath, env: process.env }, dir, 'not-trusted/fixture'), ['sidecar-id']);
});
