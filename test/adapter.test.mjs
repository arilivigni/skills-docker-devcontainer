import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { parseJSONC, mergePatch } from '../scripts/lib/jsonc.mjs';
import { adaptConfig, requestedPorts, availablePort } from '../scripts/lib/adapter.mjs';

const repository = { slug: 'someone/example', repo: 'example' };
const context = { repository, user: 'learner', allocate: async port => port || 49152 };
const fixture = name => parseJSONC(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

test('JSONC handles comments and trailing commas without touching string contents', async () => {
  const original = fixture('commented.jsonc');
  const { config } = await adaptConfig(original, context);
  assert.equal(config.build.dockerfile, '../Dockerfile');
  assert.equal(config.postCreateCommand, "echo 'https://example.org/a//b /* literal */ ,}'");
  assert.deepEqual(config.runArgs, ['-p', '127.0.0.1:3000:3000', '-p', '127.0.0.1:8080:8080']);
  assert.equal(config.customizations.vscode.settings.example, true);
  assert.equal(original.runArgs, undefined);
  assert.throws(() => parseJSONC('{"a": /* nope'), /unterminated/);
  assert.throws(() => parseJSONC('{"a": ,}'), /invalid JSONC/);
});

test('JSONC line comments stop at CR, LF or CRLF and may end at EOF', () => {
  for (const end of ['\r', '\n', '\r\n']) {
    const text = ['{ // first', '"value": "// literal", // second', '"enabled": true,', '} // end'].join(end);
    assert.deepEqual(parseJSONC(text), { value: '// literal', enabled: true });
  }
});

test('local env parity preserves upstream env without pretending to be Codespaces', async () => {
  const { config } = await adaptConfig({ containerEnv: { EXISTING: 'yes', CODESPACES: 'true', CODESPACE_NAME: 'x' },
    remoteEnv: { CODESPACES: 'true', KEEP: 'yes' } }, context);
  assert.deepEqual(config.containerEnv, { EXISTING: 'yes', GITHUB_REPOSITORY: 'someone/example',
    GITHUB_USER: 'learner', GITHUB_SERVER_URL: 'https://github.com', RepositoryName: 'example' });
  assert.deepEqual(config.remoteEnv, { KEEP: 'yes' });
});

test('Compose preserves relative paths and uses an additional service environment/port file', async () => {
  const original = fixture('compose.json');
  const { config, compose } = await adaptConfig(original, context);
  assert.deepEqual(config.dockerComposeFile, ['../compose.yml', 'compose.dev.yml', 'compose.local.json']);
  assert.deepEqual(config.postCreateCommand, ['sh', './setup.sh']);
  assert.equal(config.runArgs, undefined);
  assert.equal(config.containerEnv, undefined);
  assert.equal(compose.services.app.environment.GITHUB_REPOSITORY, repository.slug);
  assert.equal(compose.services.db.ports[0].target, 5432);
  assert.equal(compose.services.app.ports[0].host_ip, '127.0.0.1');
  assert.deepEqual(original.dockerComposeFile, ['../compose.yml', 'compose.dev.yml']);
});

test('Compose leaves dollar signs and Dev Container substitutions for the CLI', async () => {
  const original = fixture('compose.json');
  const values = { LITERAL: '$EXAMPLE ${EXAMPLE} $$', HOST: '${localEnv:EXAMPLE:default}',
    WORKSPACE: '${localWorkspaceFolderBasename}' };
  Object.assign(original.containerEnv, values);
  const { config, compose } = await adaptConfig(original, context);
  assert.deepEqual(config.containerEnv, values);
  assert.equal(compose.services.app.environment.EXAMPLE, 'unchanged');
  for (const key of Object.keys(values)) assert.equal(Object.hasOwn(compose.services.app.environment, key), false);
});

test('Compose publications already present upstream are not duplicated', async () => {
  const result = await adaptConfig(fixture('compose.json'), { ...context,
    composePorts: [{ service: 'app', container: 3000, host: 3100 }, { service: 'db', container: 5432, host: 5432 }] });
  assert.equal(result.ports[0].host, 3100);
  assert.equal(result.compose.services.app.ports, undefined);
  assert.equal(result.compose.services.db, undefined);
});

test('dynamic Compose publications stay engine-managed and never consume a cached port', async () => {
  const config = fixture('compose.json');
  const composePorts = [{ service: 'app', container: 3000, host: 0 }, { service: 'db', container: 5432, host: 0 },
    { service: 'db', container: 5432, host: 5444 }];
  const first = await adaptConfig(config, { ...context, composePorts });
  const cachedHosts = first.ports.map(port => port.host);
  assert.deepEqual(cachedHosts, [5444]);
  assert.equal(first.compose.services.app.ports, undefined);
  assert.match(first.warnings[0], /dynamic.*app:3000/);
  const reused = await adaptConfig(config, { ...context, composePorts, cachedHosts,
    allocate: () => assert.fail('reuse must not allocate additional ports') });
  assert.deepEqual(reused, first);
  await assert.rejects(adaptConfig({ ...config, appPort: 3000 }, { ...context, composePorts }), /Required local port 3000.*dynamic/);
});

test('Compose serializes sidecar names that are also object properties', async () => {
  const { compose } = await adaptConfig({ dockerComposeFile: 'compose.yml', service: 'app',
    forwardPorts: ['constructor:3001', '__proto__:3002'] }, context);
  const { services } = JSON.parse(JSON.stringify(compose));
  assert.equal(services.constructor.ports[0].target, 3001);
  assert.equal(services.__proto__.ports[0].target, 3002);
  assert.equal(Object.prototype.ports, undefined);
});

test('requireLocalPort is strict, while optional ports fall back and stay distinct', async () => {
  const config = { forwardPorts: [3000], portsAttributes: { 3000: { requireLocalPort: true } } };
  await assert.rejects(adaptConfig(config, { ...context, allocate: async () => undefined }), /Required local port 3000/);
  const adapted = await adaptConfig({ forwardPorts: [3000] }, { ...context, allocate: async port => port ? undefined : 49152 });
  assert.deepEqual(adapted.config.runArgs, ['-p', '127.0.0.1:49152:3000']);
  assert.match(adapted.warnings[0], /49152/);
  await assert.rejects(adaptConfig({ forwardPorts: [3000], portsAttributes: { '3000-3010': { requireLocalPort: true } } },
    { ...context, allocate: async () => undefined }), /Required/);
});

test('exact port and service rules take precedence over broader port defaults', async () => {
  const portsAttributes = { 3000: { requireLocalPort: true }, '3000-3010': { requireLocalPort: false },
    4000: { requireLocalPort: false }, '4000-4010': { requireLocalPort: true }, 5000: { label: 'app' }, 5001: {} };
  const ports = requestedPorts({ forwardPorts: [3000, 3001, 4000, 4001, 5000, 5001, 6000], portsAttributes,
    otherPortsAttributes: { requireLocalPort: true } });
  assert.deepEqual(ports.map(port => port.required), [true, false, false, true, false, true, true]);
  const compose = { ...fixture('compose.json'), portsAttributes: { 'db:5432': { requireLocalPort: true } } };
  await assert.rejects(adaptConfig(compose, { ...context,
    composePorts: [{ service: 'db', container: 5432, host: 5544 }] }), /Required local port 5432/);
});

test('an explicit endpoint overrides local port numbers and ranges regardless of rule order', async () => {
  const portsAttributes = { '2000-4000': { requireLocalPort: false }, 'localhost:3000': { requireLocalPort: true },
    3001: { requireLocalPort: false }, '127.0.0.1:3001': { requireLocalPort: true } };
  for (const endpoint of ['localhost:3000', '127.0.0.1:3001']) {
    await assert.rejects(adaptConfig({ forwardPorts: [endpoint], portsAttributes },
      { ...context, allocate: async port => port ? undefined : 49152 }), /Required local port/);
  }
  const optional = { 'localhost:3000': { requireLocalPort: false }, '3000-3010': { requireLocalPort: true } };
  assert.equal(requestedPorts({ forwardPorts: ['localhost:3000'], portsAttributes: optional })[0].required, false);
});

test('an optional fallback cannot take a later required port', async () => {
  let next = 49152;
  const result = await adaptConfig({ forwardPorts: [3000, 49152], portsAttributes: { 49152: { requireLocalPort: true } } },
    { ...context, allocate: async port => port === 3000 ? undefined : port || next++ });
  assert.deepEqual(result.ports.map(port => port.host), [49153, 49152]);
});

test('appPort supports numbers and host:container strings and deduplicates forwardPorts', async () => {
  const adapted = await adaptConfig({ appPort: [8080, '9000:3000'], forwardPorts: [3000], runArgs: ['--init'] }, context);
  assert.deepEqual(adapted.config.runArgs, ['--init', '-p', '127.0.0.1:8080:8080', '-p', '127.0.0.1:9000:3000']);
  assert.equal(adapted.config.appPort, undefined);
  for (const config of [{ appPort: '../x' }, { forwardPorts: [0] }, { forwardPorts: [65536] },
    { forwardPorts: ['db:5432'] }, { forwardPorts: ['8080:3000'] }]) assert.throws(() => requestedPorts(config));
});

test('different explicit host ports may publish the same container port', async () => {
  const config = { appPort: ['8080:80', '8081:80', '8081:80', 80], forwardPorts: [80],
    portsAttributes: { 80: { requireLocalPort: true } }, runArgs: ['-p', '127.0.0.1:8081:80'] };
  const result = await adaptConfig(config, context);
  assert.deepEqual(result.config.runArgs, [...config.runArgs, '-p', '127.0.0.1:8080:80', '-p', '127.0.0.1:80:80']);
  assert.deepEqual(result.ports.map(port => port.host), [8080, 8081, 80]);
  assert.deepEqual(await adaptConfig(config, { ...context, cachedHosts: [8080, 8081, 80] }), result);
  for (const [existing, added] of [[80, 8080], [8080, 80]]) {
    const split = await adaptConfig({ ...config, appPort: '8080:80', runArgs: ['-p', `${existing}:80`] }, context);
    assert.deepEqual(split.config.runArgs, ['-p', `${existing}:80`, '-p', `127.0.0.1:${added}:80`]);
  }
  const wildcard = await adaptConfig({ appPort: ['127.0.0.1:8080:80', '127.0.0.2:8080:80'],
    runArgs: ['-p', '8080:80'] }, context);
  assert.deepEqual(wildcard.config.runArgs, ['-p', '8080:80']);
  assert.deepEqual(wildcard.ports.map(port => port.host), [8080]);
});

test('merge patches replace arrays and remove null properties, without prototype pollution', () => {
  const original = { image: 'old', features: { node: {} }, runArgs: ['--init'] };
  assert.deepEqual(mergePatch(original, { image: 'new', features: null, runArgs: [] }), { image: 'new', runArgs: [] });
  assert.equal(original.image, 'old');
  assert.throws(() => mergePatch({}, JSON.parse('{"__proto__":{"polluted":true}}')), /Unsafe/);
  assert.equal({}.polluted, undefined);
});

test('explicit publications are not duplicated and cannot undermine requireLocalPort', async () => {
  for (const arg of ['--publish=127.0.0.1:8080:3000', '-p=127.0.0.1:8080:3000/tcp', '-p8080:3000']) {
    const result = await adaptConfig({ runArgs: [arg], forwardPorts: [3000] }, context);
    assert.deepEqual(result.config.runArgs, [arg]);
    assert.equal(result.ports[0].host, 8080);
  }
  await assert.rejects(adaptConfig({ runArgs: ['-p', '8080:3000'], forwardPorts: [3000],
    portsAttributes: { 3000: { requireLocalPort: true } } }, context), /conflicts with runArgs/);
});

test('explicit IPv4 binds are preserved and only overlapping addresses compete for a TCP port', async () => {
  const runArgs = ['--publish=192.0.2.10:8080:3000/tcp'];
  const result = await adaptConfig({ runArgs, forwardPorts: [3000, 8080],
    appPort: ['127.0.0.2:8080:4000', '127.0.0.3:8080:4000'] }, context);
  assert.deepEqual(result.config.runArgs, [...runArgs, '-p', '127.0.0.2:8080:4000',
    '-p', '127.0.0.3:8080:4000', '-p', '127.0.0.1:8080:8080']);
  const compose = await adaptConfig({ service: 'app', dockerComposeFile: 'compose.yml', appPort: '127.0.0.2:8080:4000' },
    { ...context, composePorts: [{ service: 'other', address: '192.0.2.10', host: 8080, container: 3000 }] });
  assert.equal(compose.compose.services.app.ports[0].host_ip, '127.0.0.2');
  await assert.rejects(adaptConfig({ runArgs: ['-p', '0.0.0.0:8080:3000'], appPort: '127.0.0.2:8080:4000' }, context),
    /Required local port 8080/);
  await assert.rejects(adaptConfig({ runArgs: ['-p', '192.0.2.999:8080:3000'], forwardPorts: [3000] }, context), /Cannot reconcile/);
  assert.throws(() => requestedPorts({ appPort: 'localhost:8080:3000' }), /Unsupported appPort/);
});

test('UDP and SCTP publications pass through without claiming TCP ports', async () => {
  const runArgs = ['-p', '8125:8125/udp', '--publish=127.0.0.1:9000:8126/udp', '-p=8125:8125/sctp'];
  assert.deepEqual((await adaptConfig({ runArgs }, context)).config.runArgs, runArgs);
  const result = await adaptConfig({ runArgs, forwardPorts: [8125] }, context);
  assert.deepEqual(result.config.runArgs, [...runArgs, '-p', '127.0.0.1:8125:8125']);
  const nonTCP = ['127.0.0.1:3000:3000/sctp', '127.0.0.1:3000:3000/udp'];
  const mixed = await adaptConfig({ appPort: [3000, ...nonTCP] }, context);
  assert.deepEqual(mixed.config.appPort, nonTCP);
  assert.deepEqual(mixed.config.runArgs, ['-p', '127.0.0.1:3000:3000']);
  assert.deepEqual(mixed.ports.map(port => port.host), [3000]);
});

test('unmanaged publications do not require a fixed TCP host port', async () => {
  const runArgs = ['--publish=80', '-p', '3000-3004:9000-9004'];
  const result = await adaptConfig({ runArgs, forwardPorts: [] }, context);
  assert.deepEqual(result.config.runArgs, runArgs);
  assert.deepEqual(result.ports, []);
  await assert.rejects(adaptConfig({ runArgs, forwardPorts: [80] }, context), /Cannot reconcile/);
});

test('existing publications take priority over preferred and fallback host ports', async () => {
  const runArgs = ['-p', '127.0.0.1:3000:8080', '--publish=49152:9000'];
  let next = 49152;
  const result = await adaptConfig({ runArgs, forwardPorts: [3000, 8080] },
    { ...context, allocate: async port => port || next++ });
  assert.deepEqual(result.config.runArgs, [...runArgs, '-p', '127.0.0.1:49153:3000']);
  assert.deepEqual(result.ports.map(port => port.host), [49153, 3000]);
  await assert.rejects(adaptConfig({ runArgs, appPort: 3000 }, context), /Required local port 3000/);

  const { compose } = await adaptConfig(fixture('compose.json'), { ...context,
    composePorts: [{ service: 'other', container: 9000, host: 3000 }] });
  assert.equal(compose.services.app.ports[0].published, '49152');
});

test('cached hosts must be valid, distinct and compatible with current publications', async () => {
  const config = { forwardPorts: [3000, 8080], runArgs: ['-p', '3100:8080'] };
  const reuse = cachedHosts => adaptConfig(config, { ...context, cachedHosts,
    allocate: () => assert.fail('existing ports must not be probed') });
  assert.deepEqual((await reuse([49152, 3100])).config.runArgs, ['-p', '3100:8080', '-p', '127.0.0.1:49152:3000']);
  for (const hosts of [[], [0, 3100], [65536, 3100], ['3000', 3100], [3100, 3100], [3000, 8080]]) {
    await assert.rejects(reuse(hosts), /--rebuild/);
  }
});

test('port availability checks a real loopback socket', async t => {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  assert.equal(await availablePort(server.address().port), undefined);
  assert.ok(await availablePort(0));
});

test('repeated ephemeral allocations fail explicitly rather than hanging', async () => {
  await assert.rejects(adaptConfig({ dockerComposeFile: 'compose.yml', service: 'app',
    forwardPorts: ['one:3000', 'two:3000', 'three:3000'] }, { ...context, allocate: async port => port || 49152 }),
  /No available distinct local port/);
});
