export function parseJSONC(text, name = 'configuration') {
  let clean = '';
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      clean += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') {
      quoted = true;
      clean += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++;
      if (i < text.length) clean += text[i];
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) throw new Error(`${name}: unterminated JSONC comment.`);
      clean += ' ';
      i = end + 1;
    } else clean += c;
  }
  let json = '';
  quoted = false;
  escaped = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (!quoted && c === ',' && /^\s*[\]}]/.test(clean.slice(i + 1))) continue;
    json += c;
    if (escaped) escaped = false;
    else if (quoted && c === '\\') escaped = true;
    else if (c === '"') quoted = !quoted;
  }
  try {
    return JSON.parse(json.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`${name}: invalid JSONC: ${error.message}`);
  }
}

export function parseConfigObject(text, name) {
  const config = parseJSONC(text, name);
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error(`${name}: devcontainer config must be an object.`);
  }
  return config;
}

export function mergePatch(target, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return structuredClone(patch);
  const result = target && typeof target === 'object' && !Array.isArray(target) ? structuredClone(target) : {};
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error(`Unsafe patch key: ${key}`);
    if (value === null) delete result[key];
    else result[key] = mergePatch(result[key], value);
  }
  return result;
}
