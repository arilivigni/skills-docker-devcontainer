import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { trustedOwners, trustDecision, applyPolicy, summary } from '../scripts/lib/policy.mjs';

const context = { trusted: false, workspace: '/tmp/skill-workspace' };
test('consent and credential forwarding remain separate from owner trust', () => {
  assert.deepEqual(trustDecision('SKILLS'), { trusted: true, allowed: true, forwardToken: true });
  assert.deepEqual(trustDecision('other'), { trusted: false, allowed: false, forwardToken: false });
  assert.deepEqual(trustDecision('other', { consent: true }), { trusted: false, allowed: true, forwardToken: false });
  assert.equal(trustDecision('other', { forwardToken: true }).allowed, false);
  assert.equal(trustDecision('other', { forwardToken: true }).forwardToken, true);
  assert.equal(trustDecision('arilivigni', { owners: trustedOwners('skills, arilivigni') }).trusted, true);
  assert.deepEqual(trustedOwners(''), []);
  assert.throws(() => trustedOwners('skills,../x'), /SKILLS_TRUSTED_OWNERS/);
});

test('host initializer is stripped only for untrusted owners; source is unchanged', () => {
  const config = { initializeCommand: 'echo host', postCreateCommand: 'echo container' };
  const restricted = applyPolicy(config, context);
  assert.equal(restricted.config.initializeCommand, undefined);
  assert.equal(config.initializeCommand, 'echo host');
  assert.equal(restricted.config.postCreateCommand, config.postCreateCommand);
  assert.match(restricted.warnings[0], /Removed/);
  assert.match(applyPolicy(config, { ...context, trusted: true }).warnings[0], /ON THE HOST/);
});

test('untrusted privileged options, opaque Compose, host interpolation and features fail closed', () => {
  for (const runArgs of [['--privileged'], ['--cap-add', 'SYS_ADMIN'], ['--device=/dev/kvm'],
    ['--pid=host'], ['--network', 'host'], ['--security-opt=seccomp=unconfined'],
    ['--volumes-from=another'], ['--env-file', '/etc/secrets'], ['-v', '/etc:/etc']]) {
    assert.throws(() => applyPolicy({ runArgs }, context));
  }
  for (const config of [{ privileged: true }, { capAdd: ['SYS_ADMIN'] }, { securityOpt: ['unconfined'] },
    { features: { 'ghcr.io/devcontainers/features/docker-in-docker:2': {} } },
    { dockerComposeFile: 'compose.yml' }, { containerEnv: { PASSWORD: '${localEnv:PASSWORD}' } },
    { containerEnv: { EXAMPLE: '${env:EXAMPLE}' } }, { remoteEnv: { VALUE: '${env:VALUE:default}' } },
    { workspaceMount: 'type=bind,source=/home,target=/home' },
    { mounts: ['type=volume,source=private-data,target=/data'] }]) {
    assert.throws(() => applyPolicy(config, context));
    assert.doesNotThrow(() => applyPolicy(config, { ...context, trusted: true }));
  }
});

test('restricted mounts use a single canonical source across aliases and casing', () => {
  const mount = 'Type=Bind,SRC=${localWorkspaceFolder},dst=/work,readonly';
  const canonical = 'type=bind,source=${localWorkspaceFolder},target=/work,readonly';
  const original = { workspaceMount: mount, mounts: [{ type: 'bind', src: context.workspace, destination: '/src' }],
    runArgs: ['--mount', mount, `--mount=${mount}`] };
  const { config } = applyPolicy(original, context);
  assert.equal(config.workspaceMount, canonical);
  assert.deepEqual(config.mounts, [{ type: 'bind', source: context.workspace, target: '/src' }]);
  assert.deepEqual(config.runArgs, ['--mount', canonical, `--mount=${canonical}`]);
  assert.equal(original.runArgs[1], mount);

  const base = 'type=bind,source=${localWorkspaceFolder},target=/work';
  for (const input of [
    { runArgs: ['--mount', `${base},src=/outside`] },
    { runArgs: [`--mount=${base},SOURCE=/outside`] },
    { workspaceMount: `${base},source=/outside` },
    { mounts: [`${base},"src=/outside"`] },
    { mounts: [{ type: 'bind', SRC: '/outside', source: context.workspace, target: '/src' }] },
  ]) assert.throws(() => applyPolicy(input, context), /mount/i);
});

test('workspace substitution cannot introduce CSV fields into restricted mounts', () => {
  const source = '${localWorkspaceFolder}';
  const target = '/work/${localWorkspaceFolderBasename}';
  const mount = `type=bind,source=${source},target=${target}`;
  for (const separator of [',', '"', '\r', '\n']) {
    const workspace = `/tmp/one${separator}two/checkout`;
    for (const config of [{ runArgs: ['--mount', mount] }, { runArgs: [`--mount=${mount}`] },
      { workspaceMount: mount }, { mounts: [mount] }, { mounts: [{ type: 'bind', source, target }] }]) {
      assert.throws(() => applyPolicy(config, { ...context, workspace }), /mount.*--dir/i);
      assert.deepEqual(applyPolicy(config, { trusted: true, workspace }).config, config);
    }
  }
  const implicit = { image: 'example.invalid/base' };
  const comma = { ...context, workspace: '/tmp/one,two' };
  assert.doesNotThrow(() => applyPolicy(implicit, comma));
  assert.doesNotThrow(() => applyPolicy({ runArgs: ['-v', `${source}:/work`] }, comma));
  assert.throws(() => applyPolicy(implicit, { ...context, workspace: '/tmp/one",two' }), /mount.*--dir/i);
  assert.doesNotThrow(() => applyPolicy({ workspaceMount: mount }, { ...context, workspace: '/tmp/one two' }));
});

test('restricted volumes check the destination and all options in split and inline arguments', () => {
  const bind = '${localWorkspaceFolder}:/data';
  for (const flag of ['-v', '--volume']) {
    const forms = value => [[flag, value], [`${flag}=${value}`]];
    for (const value of [bind, `${bind}:ro`, `${bind}:rw,cached`, `${context.workspace}:/work:delegated`,
      '${localWorkspaceFolder}:/work/${localWorkspaceFolderBasename}:consistent,ro']) {
      for (const runArgs of forms(value)) assert.deepEqual(applyPolicy({ runArgs }, context).config.runArgs, runArgs);
    }
    for (const value of ['${localWorkspaceFolder}', `${bind}:O`, `${bind}:O,upperdir=other,workdir=work`,
      `${bind}:ro,unknown`, `${bind}:ro,rw`, `${bind}:ro:extra`, `${bind}/\${containerWorkspaceFolder}`]) {
      for (const runArgs of forms(value)) {
        assert.throws(() => applyPolicy({ runArgs }, context), /volume/i);
        assert.deepEqual(applyPolicy({ runArgs }, { ...context, trusted: true }).config.runArgs, runArgs);
      }
    }
  }
  assert.throws(() => applyPolicy({ runArgs: ['-v', bind] }, { ...context, workspace: '/work:space' }), /volume/i);
});

test('restricted bind sources must be the workspace root, not a replaceable descendant', t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-policy-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  fs.mkdirSync(path.join(workspace, 'src'));
  fs.symlinkSync(os.tmpdir(), path.join(workspace, 'escape'));
  const options = { trusted: false, workspace };
  assert.doesNotThrow(() => applyPolicy({ mounts: ['type=bind,source=${localWorkspaceFolder},target=/src'],
    runArgs: ['--init', '--publish=127.0.0.1:3000:3000', '--mount', 'type=bind,source=${localWorkspaceFolder},target=/workspace',
      '-v', `${workspace}:/copy:ro`] }, options));
  for (const source of [`${workspace}/src`, '${localWorkspaceFolder}/src', `${workspace}/src/..`, `${workspace}/missing`,
    `${workspace}/../secret`, `${workspace}/escape/missing`, '${localWorkspaceFolder}/../secret']) {
    const bind = `type=bind,src=${source},target=/src`;
    for (const config of [{ mounts: [{ type: 'bind', source, target: '/src' }] }, { workspaceMount: bind },
      { runArgs: ['--mount', bind] }, { runArgs: [`--mount=${bind}`] },
      { runArgs: ['-v', `${source}:/src:ro`] }, { runArgs: [`--volume=${source}:/src`] }]) {
      assert.throws(() => applyPolicy(config, options), /workspace root/);
      assert.doesNotThrow(() => applyPolicy(config, { ...options, trusted: true }));
    }
  }
  assert.throws(() => applyPolicy({ build: { context: 'escape/missing' } }, options), /workspace root/);
});

test('summary includes every execution surface and escapes control characters', () => {
  const output = summary({ image: 'image', dockerComposeFile: 'compose.yml', build: { dockerfile: 'Dockerfile' },
    features: { 'ghcr.io/devcontainers/features/node:1': {} }, initializeCommand: '\u001b[2J',
    postStartCommand: ['echo', 'start'], mounts: ['/workspace'], runArgs: ['--privileged'] },
  { slug: 'someone/repo' }, trustDecision('someone'));
  for (const word of ['Dockerfile', 'Compose', 'Mounts', 'runArgs', 'Privileges', 'ghcr.io', 'initializeCommand [HOST]', 'postStartCommand']) assert.ok(output.includes(word));
  assert.ok(!output.includes('\u001b'));
});

test('Feature IDs are quoted in the summary, privilege warning and refusal before consent', () => {
  const id = 'example\u009b.test/features/docker-in-docker:1\n\u001b\u202e';
  const config = { features: { [id]: {} } };
  const trusted = applyPolicy(config, { ...context, trusted: true });
  assert.deepEqual(trusted.config, config);
  const check = text => {
    assert.ok(text.includes('"example\\u009b.test/features/docker-in-docker:1\\n\\u001b\\u202e"'));
    assert.doesNotMatch(text, /[\u001b\u009b\u202e]/u);
  };
  check(trusted.warnings[0]);
  check(summary(config, { slug: 'other/fixture' }, trustDecision('other')));
  assert.throws(() => applyPolicy(config, context), error => {
    check(error.message);
    return true;
  });
});

test('untrusted build contexts, Dockerfiles and local Features cannot escape the workspace', () => {
  const options = { ...context, configDir: `${context.workspace}/.devcontainer` };
  assert.doesNotThrow(() => applyPolicy({ build: { dockerfile: 'Dockerfile', context: '..' } }, options));
  assert.doesNotThrow(() => applyPolicy({ build: { context: '${localWorkspaceFolder}' } }, options));
  for (const config of [{ build: { context: '../..' } }, { dockerFile: '/etc/passwd' },
    { build: { options: ['--secret=id=key,src=/etc/key'] } }, { features: { '../../outside': {} } }]) {
    assert.throws(() => applyPolicy(config, options));
  }
});

test('explicit and implicit restricted build contexts must resolve to the workspace root', () => {
  const options = { ...context, configDir: `${context.workspace}/.devcontainer` };
  for (const config of [{ build: { dockerfile: 'Dockerfile' } }, { dockerFile: 'Dockerfile' },
    { build: { dockerfile: 'Dockerfile', context: '' } },
    { build: { dockerfile: '../Dockerfile', context: '../src' } }, { dockerFile: '../Dockerfile', context: '.' }]) {
    assert.throws(() => applyPolicy(config, options), /workspace root/);
    assert.deepEqual(applyPolicy(config, { ...options, trusted: true }).config, config);
  }
  const modern = applyPolicy({ build: { dockerfile: 'Dockerfile', context: '..' } }, options).config;
  const legacy = applyPolicy({ dockerFile: '../Dockerfile' }, options).config;
  assert.equal(modern.build.context, context.workspace);
  assert.equal(legacy.context, context.workspace);
});

test('restricted launches reject even workspace-local Features without affecting published or trusted Features', () => {
  const options = { ...context, configDir: `${context.workspace}/.devcontainer/named` };
  for (const source of ['./example', '../features/example', `${context.workspace}/.devcontainer/features/example`,
    '${localWorkspaceFolder}/.devcontainer/features/example']) {
    const config = { features: { [source]: {} } };
    assert.throws(() => applyPolicy(config, options), /local Features/i);
    assert.deepEqual(applyPolicy(config, { ...options, trusted: true }).config, config);
  }
  const published = { features: { 'ghcr.io/devcontainers/features/node:1': { version: 'lts' } } };
  assert.deepEqual(applyPolicy(published, options).config, published);
});
