"""Unit and offline integration tests for eval/ragas/evaluate_ragas.py."""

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

from evaluate_ragas import evaluate_campaign_turns, main, resolve_evaluator_api_key  # noqa: E402
from ragas_schema import METRIC_KEYS, ExtractedTurnInput, extract_campaign_turns, make_cell  # noqa: E402


def _make_campaign_fixture() -> dict[str, Any]:
    return {
        "schemaVersion": "question-live-campaign/1",
        "experimentId": "exp-ragas-unit-01",
        "mode": "cases",
        "status": "completed",
        "pauseReason": None,
        "bindingDigest": "bind-digest-01",
        "modelId": "gemini-3.5-flash-lite",
        "profileId": "large",
        "profileDigest": "profile-digest-01",
        "heldOutBinding": None,
        "controlledLimitsEvidence": {
            "sourceDigest": "ctrl-digest",
            "caseIds": ["limits-01", "limits-02", "limits-03"],
            "disposition": "pass",
            "note": "controlled",
        },
        "repetitions": [1],
        "entries": [
            {
                "caseId": "exact-01",
                "split": "development",
                "category": "exact-lookup",
                "sizeBand": "small",
                "required": True,
                "repetition": 1,
                "status": "observed",
                "reasonCode": "ok",
                "questions": ["Where is alpha defined?"],
                "expectedFacts": ["alpha is defined in src/a.ts lines 1-5."],
                "expectedOutcomes": ["answered"],
                "clarificationPolicy": "unnecessary",
                "sanitizedAnswer": "alpha is defined in src/a.ts.",
                "claims": [],
                "citedSnippets": [
                    {"evidenceId": "ev-c1", "path": "src/c.ts", "startLine": 1, "endLine": 2, "excerpt": "fallback"},
                ],
                "adjudicationTargets": [
                    {
                        "turnIndex": 0,
                        "outcome": "answered",
                        "question": "Where is alpha defined?",
                        "sanitizedAnswer": "alpha is defined in src/a.ts.",
                        "claims": [],
                        "citedSnippets": [],
                        "suppliedContexts": [
                            {"evidenceId": "ev-a1", "path": "src/a.ts", "startLine": 1, "endLine": 5, "excerpt": "export const alpha = 1;"},
                        ],
                        "reportDigest": "r1",
                        "caseDigest": "c1",
                        "observationDigest": "o1",
                        "rubricDigest": "u1",
                    }
                ],
            },
            {
                "caseId": "session-01",
                "split": "development",
                "category": "multi-turn",
                "sizeBand": "medium",
                "required": True,
                "repetition": 1,
                "status": "observed",
                "reasonCode": "ok",
                "questions": ["What does loader() return?", "And where is it cached?"],
                "expectedFacts": ["loader() returns parsed config and caches in memoryCache."],
                "expectedOutcomes": ["answered"],
                "clarificationPolicy": "allowed",
                "sanitizedAnswer": "It caches parsed config in memoryCache.",
                "claims": [],
                "citedSnippets": [],
                "adjudicationTargets": [
                    {
                        "turnIndex": 0,
                        "outcome": "answered",
                        "question": "What does loader() return?",
                        "sanitizedAnswer": "loader() returns parsed config.",
                        "claims": [],
                        "citedSnippets": [],
                        "suppliedContexts": [
                            {"evidenceId": "ev-s0", "path": "src/loader.ts", "startLine": 1, "endLine": 4, "excerpt": "return parseConfig();"},
                        ],
                        "reportDigest": "r2",
                        "caseDigest": "c2",
                        "observationDigest": "o2",
                        "rubricDigest": "u2",
                    },
                    {
                        "turnIndex": 1,
                        "outcome": "answered",
                        "question": "And where is it cached?",
                        "sanitizedAnswer": "It is cached in memoryCache.",
                        "claims": [],
                        "citedSnippets": [
                            {"evidenceId": "ev-s1", "path": "src/cache.ts", "startLine": 10, "endLine": 12, "excerpt": "const memoryCache = new Map();"},
                        ],
                        "reportDigest": "r3",
                        "caseDigest": "c2",
                        "observationDigest": "o3",
                        "rubricDigest": "u2",
                    },
                ],
            },
            {
                "caseId": "clarification-01",
                "split": "development",
                "category": "clarification",
                "sizeBand": "small",
                "required": True,
                "repetition": 1,
                "status": "observed",
                "reasonCode": "awaiting-clarification",
                "questions": ["How does mode work?"],
                "expectedFacts": [],
                "expectedOutcomes": ["awaiting-clarification"],
                "clarificationPolicy": "required",
                "sanitizedAnswer": "Which mode do you mean?",
                "claims": [],
                "citedSnippets": [],
                "adjudicationTargets": [
                    {
                        "turnIndex": 0,
                        "outcome": "awaiting-clarification",
                        "question": "How does mode work?",
                        "sanitizedAnswer": "Which mode do you mean?",
                        "claims": [],
                        "citedSnippets": [],
                        "reportDigest": "r4",
                        "caseDigest": "c4",
                        "observationDigest": "o4",
                        "rubricDigest": "u4",
                    }
                ],
            },
            {
                "caseId": "unsupported-01",
                "split": "development",
                "category": "unanswerable",
                "sizeBand": "large",
                "required": True,
                "repetition": 1,
                "status": "observed",
                "reasonCode": "insufficient-evidence",
                "questions": ["Does repo configure Redis TLS?"],
                "expectedFacts": [],
                "expectedOutcomes": ["insufficient-evidence"],
                "clarificationPolicy": "unnecessary",
                "sanitizedAnswer": "Insufficient evidence in repository.",
                "claims": [],
                "citedSnippets": [],
                "adjudicationTargets": [
                    {
                        "turnIndex": 0,
                        "outcome": "insufficient-evidence",
                        "question": "Does repo configure Redis TLS?",
                        "sanitizedAnswer": "Insufficient evidence in repository.",
                        "claims": [],
                        "citedSnippets": [],
                        "reportDigest": "r5",
                        "caseDigest": "c5",
                        "observationDigest": "o5",
                        "rubricDigest": "u5",
                    }
                ],
            },
            {
                "caseId": "limits-01",
                "split": "development",
                "category": "budget-exhaustion",
                "sizeBand": "small",
                "required": False,
                "repetition": 1,
                "status": "not-run",
                "reasonCode": "budget-exhaustion-controlled-only",
                "questions": ["Limit case"],
                "expectedFacts": [],
                "expectedOutcomes": ["blocked"],
                "sanitizedAnswer": None,
                "claims": [],
                "citedSnippets": [],
                "adjudicationTargets": [],
            },
        ],
    }


class StubScorer:
    """Deterministic stub scoring answered turns with configurable fault injection."""

    def __init__(self, secret: str) -> None:
        self.secret = secret
        self.calls: list[ExtractedTurnInput] = []

    async def score_turn(self, turn: ExtractedTurnInput) -> dict[str, dict[str, Any]]:
        self.calls.append(turn)
        if turn.case_id == "session-01" and turn.turn_index == 1:
            return {
                "contextPrecision": make_cell("evaluated", 0.75),
                "contextRecall": make_cell("error", None, f"Upstream failed key={self.secret}", extra_secrets=(self.secret,)),
                "faithfulness": make_cell("evaluated", float("nan")),
                "responseRelevancy": make_cell("evaluated", 1.0002),  # float rounding clamp test
                "factualCorrectness": make_cell("evaluated", 0.5),
            }
        return {
            "contextPrecision": make_cell("evaluated", 1.0),
            "contextRecall": make_cell("evaluated", 0.8),
            "faithfulness": make_cell("evaluated", 0.9),
            "responseRelevancy": make_cell("evaluated", 0.85),
            "factualCorrectness": make_cell("evaluated", 0.7),
        }


def test_extract_campaign_turns_handles_multiturn_clarification_unanswerable_and_not_run() -> None:
    turns = extract_campaign_turns(_make_campaign_fixture())
    assert [(t.case_id, t.turn_index, t.initial_status) for t in turns] == [
        ("exact-01", 0, "evaluated"),
        ("session-01", 0, "evaluated"),
        ("session-01", 1, "evaluated"),
        ("clarification-01", 0, "not-applicable"),
        ("unsupported-01", 0, "not-applicable"),
        ("limits-01", 0, "not-run"),
    ]
    assert "src/a.ts:1-5\nexport const alpha = 1;" == turns[0].retrieved_contexts[0]
    assert "Previous conversation turns:\nTurn 1 Q: What does loader() return?\nCurrent question:\nAnd where is it cached?" == turns[2].user_input
    assert "src/cache.ts:10-12\nconst memoryCache = new Map();" == turns[2].retrieved_contexts[0]
    assert turns[3].skip_reason == "clarification-turn"
    assert turns[4].skip_reason == "unanswerable-turn:insufficient-evidence"
    assert turns[5].skip_reason == "budget-exhaustion-controlled-only"


def test_require_dedicated_evaluator_key_ignores_target_keys() -> None:
    with pytest.raises(RuntimeError, match="RAGAS_EVALUATOR_API_KEY"):
        resolve_evaluator_api_key({"GEMINI_API_KEY": "AIzaSyTargetOnlyKey123456", "GOOGLE_API_KEY": "AIzaSyGoogleFallback123"})
    assert resolve_evaluator_api_key({"RAGAS_EVALUATOR_API_KEY": "  AIzaSyDedicatedJudge123456  "}) == "AIzaSyDedicatedJudge123456"


def test_evaluate_campaign_aggregates_redacts_and_preserves_advisory_flags() -> None:
    secret = "AIzaSySecretJudgeToken99999"
    scorer = StubScorer(secret=secret)
    report = asyncio.run(
        evaluate_campaign_turns(
            campaign=_make_campaign_fixture(),
            provider="google",
            model="gemini-2.5-flash",
            embedding_model="gemini-embedding-001",
            scorer=scorer,
            ragas_version="0.4.4",
        )
    )
    assert report["schemaVersion"] == "question-ragas-evaluation/1"
    assert report["role"] == "supplemental-advisory"
    assert report["replacesAcceptanceGate"] is False
    assert [c.case_id for c in scorer.calls] == ["exact-01", "session-01", "session-01"]

    serialized = json.dumps(report)
    assert secret not in serialized
    assert "Upstream failed key=[REDACTED_KEY]" in serialized

    session_t1 = report["turns"][2]["metrics"]
    assert session_t1["contextRecall"]["status"] == "error"
    assert session_t1["contextRecall"]["score"] is None
    assert session_t1["faithfulness"]["status"] == "error"
    assert session_t1["faithfulness"]["score"] is None
    assert session_t1["responseRelevancy"]["score"] == 1.0

    overall = report["overall"]
    assert overall["contextPrecision"]["evaluatedCount"] == 3
    assert overall["contextPrecision"]["notApplicableCount"] == 2
    assert overall["contextPrecision"]["notRunCount"] == 1
    assert overall["contextPrecision"]["errorCount"] == 0
    assert overall["contextPrecision"]["mean"] == round((1.0 + 1.0 + 0.75) / 3, 6)
    assert overall["contextRecall"]["evaluatedCount"] == 2
    assert overall["contextRecall"]["errorCount"] == 1
    assert overall["contextRecall"]["mean"] == 0.8

    for key in METRIC_KEYS:
        assert key in overall


def test_cli_dry_run_writes_valid_schema_without_api_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("RAGAS_EVALUATOR_API_KEY", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSyTargetShouldBeIgnored12345")
    with tempfile.TemporaryDirectory(dir=RAGAS_DIR, prefix=".tmp-test-") as tmp_dir:
        tmp_path = Path(tmp_dir)
        campaign_path = tmp_path / "campaign-report.json"
        out_path = tmp_path / "ragas-report.json"
        campaign_path.write_text(json.dumps(_make_campaign_fixture()), encoding="utf-8")

        rc = main(["--campaign", str(campaign_path), "--out", str(out_path), "--dry-run"])
        assert rc == 0
        out = json.loads(out_path.read_text(encoding="utf-8"))
        assert out["schemaVersion"] == "question-ragas-evaluation/1"
        assert out["replacesAcceptanceGate"] is False
        assert out["turns"][0]["status"] == "not-run"
        assert out["turns"][0]["reason"] == "dry-run-no-api-call"
        assert out["turns"][3]["status"] == "not-applicable"
        assert out["turns"][5]["reason"] == "budget-exhaustion-controlled-only"
        assert out["overall"]["faithfulness"]["evaluatedCount"] == 0


def test_per_metric_checkpoint_pause_and_resume_skips_completed_metrics() -> None:
    from ragas_rate_limiter import RagasRateLimitPauseError

    class ResumeScorer:
        def __init__(self, fail_on_call: int | None) -> None:
            self.fail_on_call = fail_on_call
            self.calls: list[tuple[str, str]] = []

        async def score_metric(self, turn: ExtractedTurnInput, metric_key: str) -> dict[str, Any]:
            self.calls.append((turn.case_id + f"#t{turn.turn_index}", metric_key))
            if self.fail_on_call is not None and len(self.calls) == self.fail_on_call:
                raise RagasRateLimitPauseError("429-rate-limited", "HTTP 429 quota")
            return make_cell("evaluated", 0.9)

        async def score_turn(self, turn: ExtractedTurnInput) -> dict[str, dict[str, Any]]:
            raise AssertionError("Should execute per-metric score_metric")

    campaign = _make_campaign_fixture()
    with tempfile.TemporaryDirectory(dir=RAGAS_DIR, prefix=".tmp-ckpt-") as tmp_dir:
        ckpt = Path(tmp_dir) / "ragas.checkpoint.json"
        scorer1 = ResumeScorer(fail_on_call=3)
        r1 = asyncio.run(
            evaluate_campaign_turns(
                campaign=campaign,
                provider="google",
                model="gemini-3.5-flash-lite",
                embedding_model="gemini-embedding-001",
                scorer=scorer1,
                ragas_version="0.4.4",
                checkpoint_path=ckpt,
                resume=False,
            )
        )
        assert r1["status"] == "paused"
        assert r1["pauseReason"] == "429-rate-limited"
        assert len(scorer1.calls) == 3
        assert r1["turns"][0]["metrics"]["contextPrecision"]["status"] == "evaluated"
        assert r1["turns"][0]["metrics"]["contextRecall"]["status"] == "evaluated"
        assert r1["turns"][0]["metrics"]["faithfulness"]["status"] == "not-run"
        assert r1["turns"][1]["status"] == "not-run"

        scorer2 = ResumeScorer(fail_on_call=None)
        r2 = asyncio.run(
            evaluate_campaign_turns(
                campaign=campaign,
                provider="google",
                model="gemini-3.5-flash-lite",
                embedding_model="gemini-embedding-001",
                scorer=scorer2,
                ragas_version="0.4.4",
                checkpoint_path=ckpt,
                resume=True,
            )
        )
        assert r2["status"] == "completed"
        assert r2["pauseReason"] is None
        assert len(scorer2.calls) == 13
        assert r2["overall"]["faithfulness"]["evaluatedCount"] == 3
