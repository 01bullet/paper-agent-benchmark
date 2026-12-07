import { readFileSync } from 'node:fs';

export const name = 'paper-instructions';
export const inject = ['systemPrompt'];

export function apply(ctx) {
  const instructions = readFileSync(new URL('./AGENTS.md', import.meta.url), 'utf8');
  ctx.systemPrompt.section({
    name: 'paper-agent:instructions',
    order: 3300,
    interpolate: false,
    text: instructions,
  });
}
