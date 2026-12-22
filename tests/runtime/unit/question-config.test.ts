import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectQuestionProductProfile } from '../../../src/questions/config.ts';
import { QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';
import { createLiveLargeEvaluationProfile } from '../../../eval/questions/live-campaign-state.ts';

test('product large and live evaluation use extended deadlines while controlled fixtures remain unchanged', () => {
  const selection = selectQuestionProductProfile();
  assert.ok(selection.ok);

  const fixtureLarge = QUESTION_FIXTURE_PROFILES.find(row => row.profileId === 'large');
  assert.ok(fixtureLarge);

  const expectedLarge = {
    ...fixtureLarge.profile,
    runtime: {
      ...fixtureLarge.profile.runtime,
      maxElapsedMsTask: 1500000,
    },
    retrieval: {
      ...fixtureLarge.profile.retrieval,
      maxIndexDeadlineMs: 1200000,
    },
  };

  assert.equal(selection.value.profileId, 'large');
  assert.deepEqual(selection.value.profile, expectedLarge);
  assert.deepEqual(createLiveLargeEvaluationProfile().profile, expectedLarge);

  assert.equal(fixtureLarge.profile.runtime.maxElapsedMsTask, 300000);
  assert.equal(fixtureLarge.profile.retrieval.maxIndexDeadlineMs, 120000);

  assert.match(selection.value.configDigest, /^sha256:[a-f0-9]{64}$/u);
  assert.ok(Object.isFrozen(selection.value.profile.runtime));

  for (const id of ['small', 'medium', 'large']) {
    const explicit = selectQuestionProductProfile(id);
    assert.ok(explicit.ok);

    assert.deepEqual(explicit.value.profile, id === 'large' ? expectedLarge : QUESTION_FIXTURE_PROFILES.find(row => row.profileId === id)?.profile);
  }

  for (const invalid of [null, '', 'unknown', { maxModelCalls: 999 }, 'LARGE']) {
    assert.equal(selectQuestionProductProfile(invalid).ok, false);
  }
});
