import assert from 'node:assert/strict';
import { createLangSmithTracer } from '../../../src/runtime/langsmith-tracing.ts';

interface Metadata {
  id: string;
  name: string;
  run_type: string;
  session_name: string;
  start_time: string;
  end_time: string;
  outputs: { outcome: string };
}

export interface Run extends Metadata {
  trace_id: string;
  parent_run_id?: string;
  dotted_order: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function metadata(value: unknown): value is Metadata {
  return (
    record(value) &&
    ['id', 'name', 'run_type', 'session_name', 'start_time', 'end_time'].every(key => typeof value[key] === 'string') &&
    record(value['outputs']) &&
    typeof value['outputs']['outcome'] === 'string'
  );
}

/** Validate without projecting away unexpected fields that exact privacy assertions must see. */
export function parseMetadata(body: string): Metadata {
  const value: unknown = JSON.parse(body);
  assert.ok(metadata(value), 'invalid captured run metadata');
  return value;
}

function hierarchy(value: Metadata): value is Run {
  return (
    'trace_id' in value &&
    typeof value.trace_id === 'string' &&
    'dotted_order' in value &&
    typeof value.dotted_order === 'string' &&
    (!('parent_run_id' in value) || typeof value.parent_run_id === 'string')
  );
}

/** Require hierarchy fields for classified attempts and their descendants. */
export function parseRun(body: string): Run {
  const value = parseMetadata(body);
  assert.ok(hierarchy(value), 'invalid captured run hierarchy');
  return value;
}

export function collector(): { trace: ReturnType<typeof createLangSmithTracer>; runs: () => Promise<Run[]> } {
  const bodies: Promise<string>[] = [];
  const trace = createLangSmithTracer({ EVALUATION_LANGSMITH_TRACING: 'true', EVALUATION_LANGSMITH_API_KEY: 'canary', EVALUATION_LANGSMITH_PROJECT: 'controlled' }, async request => {
    bodies.push(request.text());
    return new Response();
  });
  return {
    trace,
    async runs() {
      const serialized = await Promise.all(bodies);
      assert.doesNotMatch(serialized.join(''), /canary|calculator|stack|proposal|costUsd|req-coder|pytest|stdout|stderr|executionReceipt/);
      return serialized.map(parseRun);
    },
  };
}
