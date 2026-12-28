import { githubCLI, remoteTree, readConfigBlob } from './runtime.mjs';
import { resolveInput, selectConfig, configChoices } from './resolver.mjs';

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => !['--devcontainer', '--json', '-h', '--help'].includes(arg))) {
    throw new Error('Usage: scripts/list-exercises.sh [--devcontainer] [--json]');
  }
  if (args.includes('-h') || args.includes('--help')) {
    console.log('Usage: scripts/list-exercises.sh [--devcontainer] [--json]\n--devcontainer inspects GitHub configs; --json emits a CI matrix.');
    return;
  }
  const repos = JSON.parse(githubCLI(['search', 'repos', '--topic', 'skills-course', '--owner', 'skills',
    '--limit', '1000', '--json', 'name,description'])).sort((a, b) => a.name.localeCompare(b.name));
  const entries = [];
  for (const repo of repos) {
    const repository = resolveInput(repo.name);
    if (!args.includes('--devcontainer')) {
      entries.push({ repository: repository.slug, configName: '', heavy: false, description: repo.description });
      continue;
    }
    const tree = await remoteTree(repository, true);
    const files = tree.filter(entry => entry.type === 'blob').map(entry => entry.path);
    const hasDefault = files.includes('.devcontainer/devcontainer.json') || files.includes('.devcontainer.json');
    const choices = hasDefault ? [''] : configChoices(files);
    for (const configName of choices) {
      const relative = selectConfig(files, configName || undefined);
      const config = await readConfigBlob(repository, tree, relative, true);
      entries.push({ repository: repository.slug, configName,
        id: `${repository.repo}${configName ? `-${configName}` : ''}`,
        heavy: /\/universal:/.test(config.image || '') });
    }
  }
  if (args.includes('--json')) console.log(JSON.stringify({ include: entries }));
  else for (const entry of entries) console.log(`${entry.repository}${entry.configName ? ` --config-name ${entry.configName}` : ''}\t${entry.description || ''}`);
}

main().catch(error => { console.error(`Error: ${error.message}`); process.exitCode = 1; });
