"""Unit tests for Ragas per-request SDK rate limiter, scorer edge cases, and Vietnamese translator."""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

RAGAS_DIR = Path(__file__).resolve().parent
if str(RAGAS_DIR) not in sys.path:
    sys.path.insert(0, str(RAGAS_DIR))

from ragas_rate_limiter import BucketLimits, RagasRateLimiter, RagasRateLimitPauseError, wrap_google_client  # noqa: E402
from ragas_schema import ExtractedTurnInput  # noqa: E402
from ragas_scorer import DEFAULT_MODELS, RagasCollectionsScorer  # noqa: E402
from translate_report_vi import main as vi_main, translate_campaign_strings  # noqa: E402


def test_collections_scorer_marks_missing_contexts_and_reference_not_applicable() -> None:
    class FakeMetric:
        def __init__(self, val: float) -> None:
            self.val = val

        async def ascore(self, **_: Any) -> SimpleNamespace:
            return SimpleNamespace(value=self.val)

    scorer = RagasCollectionsScorer.__new__(RagasCollectionsScorer)
    scorer._api_key = "AIzaSyFakeSecret"
    scorer._limiter = None
    scorer._context_precision = FakeMetric(0.5)
    scorer._context_recall = FakeMetric(0.5)
    scorer._faithfulness = FakeMetric(0.5)
    scorer._response_relevancy = FakeMetric(0.88)
    scorer._factual_correctness = FakeMetric(0.5)

    turn = ExtractedTurnInput(
        case_id="x",
        repetition=1,
        turn_index=0,
        split="development",
        category="exact-lookup",
        size_band="small",
        question="q",
        user_input="q",
        response="ans",
        reference=None,
        retrieved_contexts=(),
        initial_status="evaluated",
        skip_reason=None,
    )
    cells = asyncio.run(scorer.score_turn(turn))
    assert cells["contextPrecision"] == {"status": "not-applicable", "score": None, "reason": "no-supplied-contexts"}
    assert cells["contextRecall"] == {"status": "not-applicable", "score": None, "reason": "no-supplied-contexts"}
    assert cells["faithfulness"] == {"status": "not-applicable", "score": None, "reason": "no-supplied-contexts"}
    assert cells["responseRelevancy"] == {"status": "evaluated", "score": 0.88}
    assert cells["factualCorrectness"] == {"status": "not-applicable", "score": None, "reason": "missing-reference"}


def test_google_default_models_and_limiter_separates_llm_and_embedding_buckets() -> None:
    assert DEFAULT_MODELS["google"] == ("gemini-3.5-flash-lite", "gemini-embedding-001")

    with tempfile.TemporaryDirectory(dir=RAGAS_DIR, prefix=".tmp-rl-") as tmp_dir:
        state_path = Path(tmp_dir) / "rate-limit.json"
        clock = [100.0]
        sleeps: list[float] = []

        def fake_sleep(sec: float) -> None:
            sleeps.append(sec)
            clock[0] += sec

        limiter = RagasRateLimiter(
            llm_limits=BucketLimits(max_rpm=2, max_tpm=1000, max_rpd=3),
            embedding_limits=BucketLimits(max_rpm=4, max_tpm=2000, max_rpd=5),
            state_path=state_path,
            now_fn=lambda: clock[0],
            sleep_fn=fake_sleep,
        )
        limiter.acquire_sync("llm", 100)
        limiter.acquire_sync("llm", 100)
        limiter.acquire_sync("embedding", 100)
        snap = limiter.snapshot()
        assert snap["llm"]["callsToday"] == 2
        assert snap["embedding"]["callsToday"] == 1

        limiter.acquire_sync("llm", 100)
        assert len(sleeps) == 1 and sleeps[0] >= 59.9

        reopened = RagasRateLimiter(
            llm_limits=BucketLimits(max_rpm=2, max_tpm=1000, max_rpd=3),
            embedding_limits=BucketLimits(max_rpm=4, max_tpm=2000, max_rpd=5),
            state_path=state_path,
            now_fn=lambda: clock[0],
            sleep_fn=fake_sleep,
        )
        with pytest.raises(RagasRateLimitPauseError) as exc_info:
            reopened.acquire_sync("llm", 10)
        assert exc_info.value.reason == "llm-rpd-exhausted"
        reopened.acquire_sync("embedding", 10)
        assert reopened.snapshot()["embedding"]["callsToday"] == 2


def test_wrap_google_client_routes_buckets_reconciles_tokens_and_halts_on_429() -> None:
    limiter = RagasRateLimiter(
        llm_limits=BucketLimits(max_rpm=12, max_tpm=220_000, max_rpd=480),
        embedding_limits=BucketLimits(max_rpm=80, max_tpm=25_000, max_rpd=900),
    )

    class FakeHttp429(Exception):
        status_code = 429

    calls = {"gen": 0, "emb": 0}

    class FakeModels:
        def generate_content(self, **_: Any) -> Any:
            calls["gen"] += 1
            if calls["gen"] == 2:
                raise FakeHttp429("RESOURCE_EXHAUSTED for AIzaSyHiddenKey1234567")
            return SimpleNamespace(usage_metadata=SimpleNamespace(total_token_count=321), text="{}")

        def embed_content(self, **_: Any) -> Any:
            calls["emb"] += 1
            return SimpleNamespace(usage_metadata=SimpleNamespace(total_token_count=45), embeddings=[])

    fake_client = SimpleNamespace(models=FakeModels(), aio=SimpleNamespace(models=SimpleNamespace()))
    wrap_google_client(fake_client, limiter, api_key="AIzaSyHiddenKey1234567")

    fake_client.models.generate_content(model="gemini-3.5-flash-lite", contents="hello")
    fake_client.models.embed_content(model="gemini-embedding-001", contents="hello")
    snap = limiter.snapshot()
    assert snap["llm"]["tokensLastMinute"] == 321
    assert snap["embedding"]["tokensLastMinute"] == 45

    with pytest.raises(RagasRateLimitPauseError) as err:
        fake_client.models.generate_content(model="gemini-3.5-flash-lite", contents="second")
    assert err.value.reason == "429-rate-limited"
    assert "AIzaSyHiddenKey1234567" not in err.value.detail
    assert calls["gen"] == 2


def test_translate_report_vi_deduplicates_caches_and_supports_dry_run(monkeypatch: pytest.MonkeyPatch) -> None:
    campaign = {
        "schemaVersion": "question-live-campaign/1",
        "experimentId": "exp-vi-01",
        "bindingDigest": "bind-vi-01",
        "entries": [
            {
                "caseId": "exact-01",
                "repetition": 1,
                "questions": ["Where is alpha defined?"],
                "expectedFacts": ["alpha is in src/a.ts."],
                "acceptableUncertainty": [],
                "sanitizedAnswer": "In src/a.ts.",
                "claims": [],
                "adjudicationTargets": [],
            },
            {
                "caseId": "exact-01",
                "repetition": 2,
                "questions": ["Where is alpha defined?"],
                "expectedFacts": ["alpha is in src/a.ts."],
                "acceptableUncertainty": [],
                "sanitizedAnswer": "In src/a.ts.",
                "claims": [],
                "adjudicationTargets": [],
            },
        ],
    }

    batches_seen: list[list[str]] = []

    def fake_translate(batch: list[str]) -> list[str]:
        batches_seen.append(batch)
        return [f"[VI] {x}" for x in batch]

    with tempfile.TemporaryDirectory(dir=RAGAS_DIR, prefix=".tmp-vi-") as tmp_dir:
        tmp_path = Path(tmp_dir)
        cache_path = tmp_path / "vi-cache.json"
        res1 = translate_campaign_strings(campaign, translator_fn=fake_translate, cache_path=cache_path, batch_size=50)
        assert res1["role"] == "display-only"
        assert res1["affectsGrading"] is False
        assert res1["translations"]["Where is alpha defined?"] == "[VI] Where is alpha defined?"
        assert len(batches_seen) == 1

        res2 = translate_campaign_strings(
            campaign,
            translator_fn=lambda _: (_ for _ in ()).throw(AssertionError("Cache miss")),
            cache_path=cache_path,
        )
        assert res2["stats"]["cachedHits"] == res2["stats"]["uniqueStrings"]

        monkeypatch.delenv("RAGAS_EVALUATOR_API_KEY", raising=False)
        camp_file = tmp_path / "campaign.json"
        out_file = tmp_path / "vi.json"
        camp_file.write_text(json.dumps(campaign), encoding="utf-8")
        assert vi_main(["--campaign", str(camp_file), "--out", str(out_file), "--dry-run"]) == 0
        dry_out = json.loads(out_file.read_text(encoding="utf-8"))
        assert dry_out["schemaVersion"] == "question-campaign-display-vi/1"
        assert dry_out["affectsGrading"] is False
