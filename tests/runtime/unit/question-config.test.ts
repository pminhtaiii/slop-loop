import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectQuestionProductProfile } from '../../../src/questions/config.ts';
import { QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';

test('product admission selects existing large limits and keeps explicit alternatives independent of evaluator metadata', () => {
  const selection = selectQuestionProductProfile();
  assert.equal(selection.ok, true);
  if (!selection.ok) return;
  assert.equal(selection.value.profileId, 'large');
  assert.deepEqual(selection.value.profile, QUESTION_FIXTURE_PROFILES.find(row => row.profileId === 'large')?.profile);
  assert.match(selection.value.configDigest, /^sha256:[a-f0-9]{64}$/u);
  assert.ok(Object.isFrozen(selection.value.profile.runtime));
  for (const id of ['small', 'medium', 'large']) {
    const explicit = selectQuestionProductProfile(id);
    assert.ok(explicit.ok);
    assert.deepEqual(explicit.value.profile, QUESTION_FIXTURE_PROFILES.find(row => row.profileId === id)?.profile);
  }
  for (const invalid of [null, '', 'unknown', { maxModelCalls: 999 }, 'LARGE']) assert.equal(selectQuestionProductProfile(invalid).ok, false);
});
