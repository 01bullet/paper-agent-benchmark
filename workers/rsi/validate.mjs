import { cp, mkdir, mkdtemp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { paperBenchmarkDefinition } from './extension/index.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const upstream = resolve(root, '.upstream/arsi-source/dist/src');
const { createRuntime, Recipe, agentbenchContract } = await import(
  new URL('./.upstream/arsi-source/dist/src/index.js', import.meta.url)
);
const requireFromArsi = createRequire(resolve(upstream, 'index.js'));
const { createBundleSdk } = await import(requireFromArsi.resolve('agent-bundle-core'));

const source = resolve(root, '../../services/agents/paper-agent');
const work = resolve(root, '.work');
await mkdir(work, { recursive: true });
const workspace = await mkdtemp(resolve(work, 'validate-'));
const baseline = resolve(workspace, 'paper-agent-bundle');
const plugin = resolve(baseline, 'plugins/paper-instructions');
const recipePath = resolve(workspace, 'recipe.yaml');

await cp(resolve(root, 'recipe.yaml'), recipePath);
await cp(resolve(root, 'target.yaml'), resolve(workspace, 'target.yaml'));
await cp(resolve(source, 'bundle'), baseline, { recursive: true });
await cp(resolve(source, 'AGENTS.md'), resolve(plugin, 'AGENTS.md'));
await cp(resolve(source, '.dsh/skills'), resolve(plugin, 'skills'), { recursive: true });

const verified = await createBundleSdk().verify(baseline);
const runtime = await createRuntime({
  rootDirectory: workspace,
  homeDirectory: false,
});
try {
  runtime.registry.registerOperation(paperBenchmarkDefinition(agentbenchContract));
  const recipe = await Recipe.load(recipePath, runtime.registry);
  console.log(JSON.stringify({
    recipe: recipe.id,
    bundle: verified.manifest.name,
    bundleDigest: verified.digest,
    harness: verified.manifest.harnessVersion,
    workspace,
  }, null, 2));
} finally {
  await runtime.dispose();
}
