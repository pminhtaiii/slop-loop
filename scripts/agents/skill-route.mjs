// Advisory routing for the documented contributor prompts. Never launches a skill.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const routes = [
  ['grill-with-docs', /grill.*(?:adr|glossary|document)/i],
  ['grill-me', /^grill-me$/i],
  ['grilling', /grill|stress.test.*plan/i],
  ['build-spec', /implement.*\b00[1-9]\b|implement.*spec kit/i],
  ['implement-spec', /implement.*(?:ticket|approved spec)/i],
  ['pr-feedback-loop', /publish.*pr|watch.*pr|fix.*ci|coderabbit/i],
  ['pr', /(?:draft|write).*pr (?:body|description)/i],
  ['verify-task', /verify.*(?:acceptance|criteria|handoff)/i],
  ['code-review', /review.*(?:branch|diff|since|changes)/i],
  ['writing-skills', /(?:test|create|edit|write).*skill\b/i],
  ['writing-for-agents', /agents\.md|write.*agent instructions/i],
  ['retro', /retrospective|analy[sz]e.*previous sessions/i],
  ['handoff', /handoff|hand off|summari[sz]e.*next session/i],
];

export function discover(root, name) {
  if (!routes.some(([id]) => id === name)) return;
  const path = resolve(root, '.agents/skills', name, 'SKILL.md');
  if (!existsSync(path)) return;
  const header = readFileSync(path, 'utf8').split(/^---\s*$/m)[1];
  const description = header?.match(/^description: (.+)$/m)?.[1];
  if (description && header.match(/^name: (.+)$/m)?.[1] === name)
    return { name, description, explicitOnly: /^disable-model-invocation: true\s*$/m.test(header) };
}

export function recommend(prompt, root = '.') {
  const explicit = prompt.match(/(?:^|\s)[/$]([\w-]+)\b/)?.[1];
  const name = explicit ?? routes.find(([, pattern]) => pattern.test(prompt))?.[0];
  if (!name) return { action: 'none' };
  const skill = discover(root, name);
  if (!skill) return { action: 'unsupported' };
  return { name, action: explicit ? 'explicit' : skill.explicitOnly ? 'suggest' : 'route' };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(recommend(process.argv.slice(2).join(' '))));
