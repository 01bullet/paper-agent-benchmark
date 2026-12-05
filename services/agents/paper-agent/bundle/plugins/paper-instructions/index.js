import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'paper-instructions';
export const inject = ['systemPrompt'];

export function apply(ctx) {
  const directory = fileURLToPath(new URL('.', import.meta.url));
  const instructions = readFileSync(join(directory, 'AGENTS.md'), 'utf8');
  const skills = join(directory, 'skills');
  const entries = readdirSync(skills, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const rules = entries.map((entry) => readFileSync(join(skills, entry, 'SKILL.md'), 'utf8'));
  ctx.systemPrompt.section({
    name: 'paper-agent:instructions',
    order: 3300,
    interpolate: false,
    text: [instructions, ...rules].join('\n\n'),
  });
}
