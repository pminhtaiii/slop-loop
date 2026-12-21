import assert from 'node:assert/strict';
import test from 'node:test';
import { groqCoderFormat } from '../../../src/foundation/groq.ts';

test('bounded plans require an observed source and allow only known references', () => {
  const variants = (paths: string[]) => {
    const schema = groqCoderFormat('propose-plan', { paths, refs: ['baseline'] }).json_schema.schema;
    return JSON.parse(JSON.stringify(schema)).properties.proposal.anyOf;
  };
  const before = variants([]);
  assert.deepEqual(
    before.map((v: (typeof before)[number]) => v.properties.kind.enum[0]),
    ['inspect', 'request-info', 'stop'],
  );
  const after = variants(['module.py', 'module.py']);
  assert.deepEqual(after[1].properties.kind.enum, ['propose-plan']);
  assert.deepEqual(after[1].properties.evidenceRefs.items.enum, ['module.py', 'baseline']);
  assert.deepEqual(groqCoderFormat('propose-patch', { paths: [], refs: [] }), groqCoderFormat('propose-patch'));
});
