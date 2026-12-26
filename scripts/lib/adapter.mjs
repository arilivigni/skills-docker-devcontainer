import net from 'node:net';

function validPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function portNumber(value) {
  if (!/^\d+$/.test(String(value)) || !validPort(+value)) throw new Error(`Invalid port: ${JSON.stringify(value)}`);
  return +value;
}

function nonTcpPublication(value) {
  return typeof value === 'string' && /\/(?:udp|sctp)$/i.test(value);
}

function tcpMapping(value) {
  const match = /^(?:([^:]+):)?(\d+):(\d+)(?:\/tcp)?$/i.exec(value);
  if (!match || (match[1] && !net.isIPv4(match[1]))) return undefined;
  return { address: match[1], host: portNumber(match[2]), container: portNumber(match[3]) };
}

function overlaps(a, b) {
  return !a || !b || a === '0.0.0.0' || b === '0.0.0.0' || a === b;
}

const localHosts = new Set(['localhost', '127.0.0.1']);

function requiresLocalPort(config, port, host) {
  const local = localHosts.has(host);
  const matches = [];
  for (const [key, value] of Object.entries(config.portsAttributes || {})) {
    const range = /^(\d+)-(\d+)$/.exec(key);
    const endpoint = /^([^:]+):(\d+)$/.exec(key);
    let order;
    if (endpoint && endpoint[1] === host && +endpoint[2] === port) order = -2;
    else if (local && /^\d+$/.test(key) && +key === port) order = -1;
    else if (local && range && port >= +range[1] && port <= +range[2]) order = +range[1];
    else continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid portsAttributes rule: ${key}`);
    if (Object.keys(value).length) matches.push({ order, value });
  }
  if (!matches.length) return config.otherPortsAttributes?.requireLocalPort === true;
  // Prefer the endpoint, then the port number, then ranges in start-port order.
  matches.sort((a, b) => a.order - b.order);
  return matches.find(match => match.value.requireLocalPort !== undefined)?.value.requireLocalPort === true;
}

export function requestedPorts(config) {
  const ports = [];
  const add = (service, container, host, required, address) => {
    const duplicate = ports.find(port => port.service === service && port.container === container &&
      (!required || port.host === host) && (!address || port.address === address));
    if (duplicate) duplicate.required ||= required;
    else ports.push({ service, container, host, required, address });
  };
  for (const value of Array.isArray(config.appPort) ? config.appPort : config.appPort === undefined ? [] : [config.appPort]) {
    if (!config.dockerComposeFile && nonTcpPublication(value)) continue;
    if (/^\d+$/.test(String(value))) {
      const port = portNumber(value);
      add(config.service, port, port, true, '127.0.0.1');
    } else {
      const mapping = tcpMapping(value);
      if (!mapping) throw new Error(`Unsupported appPort: ${JSON.stringify(value)}. Use a number or [IPv4:]hostPort:containerPort.`);
      add(config.service, mapping.container, mapping.host, true, mapping.address || '127.0.0.1');
    }
  }
  for (const value of config.forwardPorts || []) {
    const match = /^(?:([a-z\d_.-]+):)?(\d+)$/i.exec(String(value));
    if (!match) throw new Error(`Unsupported forwardPorts entry: ${JSON.stringify(value)}`);
    const host = match[1] || 'localhost';
    const container = portNumber(match[2]);
    let service = config.service;
    if (!localHosts.has(host)) {
      if (!config.dockerComposeFile) throw new Error(`Cannot publish ${value}: forwarding another host requires a Compose service.`);
      service = host;
    }
    add(service, container, container, requiresLocalPort(config, container, host));
  }
  return ports;
}

function explicitPublications(args = []) {
  const publications = [];
  for (let i = 0; i < args.length; i++) {
    let value;
    if (args[i] === '-p' || args[i] === '--publish') value = args[++i];
    else if (args[i].startsWith('--publish=')) value = args[i].slice(10);
    else if (args[i].startsWith('-p')) value = args[i].replace(/^-p=?/, '');
    if (value !== undefined) {
      if (nonTcpPublication(value)) continue;
      const mapping = tcpMapping(value);
      if (!mapping) throw new Error(`Cannot reconcile runArgs publication ${JSON.stringify(value)} with forwardPorts/appPort. Use explicit TCP host:container ports.`);
      publications.push(mapping);
    }
  }
  return publications;
}

export async function availablePort(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', error => {
      if (['EADDRINUSE', 'EACCES'].includes(error.code)) resolve(undefined);
      else reject(error);
    });
    server.listen(port, '127.0.0.1', () => {
      const assigned = server.address().port;
      server.close(error => error ? reject(error) : resolve(assigned));
    });
  });
}

export async function adaptConfig(config, { repository, user, allocate = availablePort, cachedHosts, composePorts = [] }) {
  const local = structuredClone(config);
  const warnings = [];
  const requested = requestedPorts(config);
  const existing = requested.length ? (config.dockerComposeFile ? composePorts : explicitPublications(config.runArgs)) : [];
  const usedPublications = new Set();
  const ports = [];
  for (const port of requested) {
    const publications = existing.filter(item => item.container === port.container && item.service === port.service &&
      (!port.address || !item.address || item.address === '0.0.0.0' || item.address === port.address));
    // An upstream binding already used by appPort isn't an alternative for a separate forward.
    const publication = publications.find(item => item.host === port.host) ||
      (!port.address && publications.find(item => item.host !== 0 && !usedPublications.has(item)));
    if (publication) {
      if (port.required && port.host !== publication.host) {
        throw new Error(`Required local port ${port.host} conflicts with ${config.dockerComposeFile ? 'Compose' : 'runArgs'} publication ${publication.host}.`);
      }
      // One wildcard publication may satisfy several address-specific requests.
      if (usedPublications.has(publication)) continue;
      usedPublications.add(publication);
      port.host = portNumber(publication.host);
      port.address = publication.address || '0.0.0.0';
      port.required = true;
      port.explicit = true;
    } else if (publications.some(item => item.host === 0)) {
      if (port.required) throw new Error(`Required local port ${port.host} cannot be guaranteed by a dynamic Compose publication. Specify a fixed host port.`);
      warnings.push(`Compose assigns a dynamic host port for ${port.service}:${port.container}. Check the engine's port listing after startup.`);
      continue;
    }
    ports.push(port);
  }
  const allocated = [];
  const required = ports.filter(port => port.required);
  if (cachedHosts && cachedHosts.length !== ports.length) throw new Error('Cached port count changed. Use --rebuild.');
  for (const [index, port] of ports.entries()) {
    const address = port.address || '127.0.0.1';
    const conflicts = host => {
      const bound = other => other.host === host && overlaps(address, other.address);
      return allocated.some(bound) || (!port.explicit && existing.some(bound)) || (!port.required && required.some(bound));
    };
    const preferred = port.host;
    if (cachedHosts) {
      const host = cachedHosts[index];
      if (!validPort(host) || conflicts(host) || (port.required && host !== preferred)) {
        throw new Error(`Invalid cached allocation for port ${port.container}. Use --rebuild.`);
      }
      port.host = host;
    } else if (conflicts(port.host) || (overlaps(address, '127.0.0.1') && !(await allocate(port.host)))) {
      if (port.required) throw new Error(`Required local port ${port.host} is unavailable (requireLocalPort/appPort). Stop its owner or choose an explicit local override.`);
      let attempts = 0;
      do { port.host = await allocate(0); } while (port.host && conflicts(port.host) && ++attempts < 20);
      if (!port.host || conflicts(port.host)) throw new Error('No available distinct local port.');
    }
    if (port.host !== preferred) warnings.push(`Port ${port.container} will use local port ${port.host}.`);
    allocated.push({ host: port.host, address });
  }
  const environment = { ...local.containerEnv, GITHUB_REPOSITORY: repository.slug,
    GITHUB_SERVER_URL: 'https://github.com', RepositoryName: repository.repo };
  if (user) environment.GITHUB_USER = user;
  delete environment.CODESPACES;
  delete environment.CODESPACE_NAME;
  if (local.remoteEnv) {
    delete local.remoteEnv.CODESPACES;
    delete local.remoteEnv.CODESPACE_NAME;
  }
  // The single-container CLI publishes string appPort entries verbatim.
  if (Array.isArray(local.appPort)) {
    local.appPort = local.appPort.filter(nonTcpPublication);
    if (!local.appPort.length) delete local.appPort;
  } else if (!nonTcpPublication(local.appPort)) delete local.appPort;
  let compose;
  if (local.dockerComposeFile) {
    if (typeof local.service !== 'string' || !/^[a-z\d][a-z\d_.-]*$/i.test(local.service)) throw new Error('Compose config requires a valid service.');
    // The CLI resolves Dev Container variables and escapes literal dollars for Compose.
    const cliValues = Object.entries(environment).filter(([, value]) => typeof value === 'string' && value.includes('$'));
    if (cliValues.length) {
      local.containerEnv = Object.fromEntries(cliValues);
      for (const [key] of cliValues) delete environment[key];
    } else delete local.containerEnv;
    compose = { services: Object.create(null) };
    compose.services[local.service] = { environment };
    for (const port of ports) {
      if (port.explicit) continue;
      const service = compose.services[port.service] ||= {};
      (service.ports ||= []).push({ target: port.container, published: String(port.host), host_ip: port.address || '127.0.0.1', protocol: 'tcp' });
    }
    const files = Array.isArray(local.dockerComposeFile) ? local.dockerComposeFile : [local.dockerComposeFile];
    // A remote-only dry run leaves default-file discovery unresolved.
    if (files.length) local.dockerComposeFile = [...files, 'compose.local.json'];
    warnings.push('Compose uses compose.local.json for environment and ports; upstream Compose ports/mounts remain in effect.');
  } else {
    local.containerEnv = environment;
    local.runArgs = [...(local.runArgs || []), ...ports.filter(port => !port.explicit).flatMap(port =>
      ['-p', `${port.address || '127.0.0.1'}:${port.host}:${port.container}`])];
  }
  return { config: local, compose, ports, warnings };
}
