import { ambiguous } from './gemini-stream.ts';
import { materializeEdit, type observedEdit } from './groq-line-edit.ts';
import { GROQ_ENDPOINT, strictGroqCoder, type groqCoderFormat } from './groq.ts';
import { GEMINI_ENDPOINT } from './gemini.ts';
import { phrases, type PreviewRole } from './specialist-preview.ts';

export function previewRoute(endpoint: string, model: string): boolean {
  return (endpoint === GEMINI_ENDPOINT && model === 'gemini-3.5-flash-lite') || (endpoint === GROQ_ENDPOINT && strictGroqCoder(model, 'coder'));
}

// Keep the strict proposal union intact and add one closed, role-specific sibling.
export function withGroqCommentary(format: ReturnType<typeof groqCoderFormat>, role: PreviewRole): void {
  const schema = format.json_schema.schema;
  const allowed = phrases[role];
  const commentary = {
    type: 'object',
    additionalProperties: false,
    required: ['purpose', 'text'],
    properties: {
      purpose: { type: 'string', enum: ['intention'] },
      text: { type: 'string', enum: [...allowed, allowed.join(' ')] },
    },
  };
  schema['properties'] = { commentary, ...(schema['properties'] as Record<string, unknown>) };
  schema['required'] = ['commentary', 'proposal'];
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function unwrapGroq(text: string, fields: Record<string, unknown>, streaming: boolean, edit?: ReturnType<typeof observedEdit>): string | undefined {
  const proposal = fields['proposal'];
  if (!record(proposal)) return;
  if (edit) {
    if (streaming || Object.keys(fields).length !== 1 || ambiguous(text)) return;
    if (edit.source !== undefined) return materializeEdit(edit, proposal);
    if (proposal['kind'] !== 'inspect' || proposal['operation'] !== 'read_file' || !record(proposal['args']) || proposal['args']['path'] !== edit.path) return;
  }
  if (!streaming) return Object.keys(fields).length === 1 ? JSON.stringify(proposal) : undefined;
  if (ambiguous(text) || Object.hasOwn(proposal, 'commentary')) return;
  if (Object.keys(fields).length === 1) return JSON.stringify(proposal);
  const commentary = fields['commentary'];
  if (Object.keys(fields).length !== 2 || !Object.hasOwn(fields, 'commentary')) return;
  // A non-object cannot have opened a draft. Discard it without emitting a retraction.
  if (!record(commentary)) return JSON.stringify(proposal);
  return JSON.stringify({ ...proposal, commentary });
}
