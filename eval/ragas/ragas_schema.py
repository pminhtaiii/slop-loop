"""Strict schema builder, turn extractor, and redaction helpers for Ragas supplemental evaluation."""

from __future__ import annotations

import json
import math
import os
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

LIVE_RAGAS_VERSION = "question-ragas-evaluation/1"
METRIC_KEYS = (
    "contextPrecision",
    "contextRecall",
    "faithfulness",
    "responseRelevancy",
    "factualCorrectness",
)
VALID_SPLITS = {"development", "development-regression", "held-out"}
VALID_SIZE_BANDS = {"small", "medium", "large"}
NON_RETRYABLE_PATTERNS = (
    re.compile(r"\bAIza[0-9A-Za-z_-]{16,}\b"),
    re.compile(r"\bsk-[A-Za-z0-9_-]{12,}\b"),
    re.compile(r"\bBearer\s+[A-Za-z0-9._-]{12,}\b", re.IGNORECASE),
)
MAX_CONTEXT_CHARS = 8000


def redact_secrets(text: str, extra_secrets: tuple[str, ...] = ()) -> str:
    """Strip control characters and mask API keys or bearer tokens."""
    clean = re.sub(r"[\x00-\x1f\x7f]+", " ", text)
    for pattern in NON_RETRYABLE_PATTERNS:
        clean = pattern.sub("[REDACTED_KEY]", clean)
    for secret in extra_secrets:
        if len(secret) >= 6 and secret in clean:
            clean = clean.replace(secret, "[REDACTED]")
    return clean.strip()


def clean_reason(raw: Any, extra_secrets: tuple[str, ...] = (), max_len: int = 256) -> str | None:
    """Return a sanitized short reason string or None when empty."""
    if not isinstance(raw, str):
        return None
    cleaned = redact_secrets(raw, extra_secrets)[:max_len]
    return cleaned or None


def make_cell(
    status: str,
    score: float | None = None,
    reason: str | None = None,
    extra_secrets: tuple[str, ...] = (),
) -> dict[str, Any]:
    """Construct a schema-valid RagasMetricCellV1 dictionary."""
    if status == "evaluated":
        if score is None or not math.isfinite(score):
            return {
                "status": "error",
                "score": None,
                "reason": clean_reason(reason or "non-finite-metric-score", extra_secrets),
            }
        clamped = round(max(0.0, min(1.0, float(score))), 6)
        cell: dict[str, Any] = {"status": "evaluated", "score": clamped}
        cleaned_reason = clean_reason(reason, extra_secrets)
        if cleaned_reason:
            cell["reason"] = cleaned_reason
        return cell
    cell = {"status": status, "score": None}
    cleaned_reason = clean_reason(reason, extra_secrets)
    if cleaned_reason:
        cell["reason"] = cleaned_reason
    return cell


def empty_metrics_map(status: str, reason: str | None = None) -> dict[str, dict[str, Any]]:
    """Build a 5-metric map initialized to a single non-evaluated status."""
    return {key: make_cell(status, None, reason) for key in METRIC_KEYS}


@dataclass(frozen=True)
class ExtractedTurnInput:
    """Normalized turn work item extracted from campaign-report.json."""

    case_id: str
    repetition: int
    turn_index: int
    split: str
    category: str
    size_band: str
    question: str
    user_input: str
    response: str
    reference: str | None
    retrieved_contexts: tuple[str, ...]
    initial_status: str
    skip_reason: str | None


def _format_snippets(snippets: Any) -> list[str]:
    if not isinstance(snippets, list):
        return []
    formatted: list[str] = []
    for item in snippets:
        if not isinstance(item, dict):
            continue
        path = str(item.get("path") or "").strip()
        start_line = item.get("startLine")
        end_line = item.get("endLine")
        excerpt = str(item.get("excerpt") or "").strip()
        if not excerpt:
            continue
        header = f"{path}:{start_line}-{end_line}" if path and start_line is not None else path
        block = f"{header}\n{excerpt}" if header else excerpt
        formatted.append(block[:MAX_CONTEXT_CHARS])
    return formatted


def _build_reference(entry: dict[str, Any]) -> str | None:
    facts = [str(f).strip() for f in (entry.get("expectedFacts") or []) if str(f).strip()]
    if facts:
        return "\n".join(facts)
    return None


def _build_turn_user_input(
    turn_question: str,
    turn_index: int,
    prior_questions: list[str],
) -> str:
    cleaned = turn_question.strip()
    if turn_index <= 0 or not prior_questions:
        return cleaned
    history_lines = [f"Turn {idx + 1} Q: {q.strip()}" for idx, q in enumerate(prior_questions) if q.strip()]
    if not history_lines:
        return cleaned
    return "Previous conversation turns:\n" + "\n".join(history_lines) + "\nCurrent question:\n" + cleaned


def _resolve_turn_skip(
    entry: dict[str, Any],
    outcome: str,
    answer: str,
    reference: str | None,
) -> tuple[str, str | None]:
    expected_outcomes = {str(x) for x in (entry.get("expectedOutcomes") or [])}
    clarification_policy = str(entry.get("clarificationPolicy") or "")
    if outcome == "awaiting-clarification":
        return "not-applicable", "clarification-turn"
    if outcome != "answered":
        if expected_outcomes & {"insufficient-evidence", "not-found"}:
            return "not-applicable", f"unanswerable-turn:{outcome}"
        return "not-applicable", f"non-answer-outcome:{outcome or 'unknown'}"
    if clarification_policy == "required" and reference is None:
        return "not-applicable", "clarification-required-without-facts"
    if not answer.strip():
        return "not-applicable", "empty-answer"
    return "evaluated", None


DEFAULT_RAGAS_BEHAVIOR_SAMPLE_IDS = (
    "exact-01",
    "paraphrase-02",
    "flow-04",
    "architecture-03",
    "session-01",
    "unsupported-02",
)


def select_sampled_case_ids(
    campaign: dict[str, Any],
    *,
    sample_15: bool = False,
    explicit_case_ids: list[str] | None = None,
) -> tuple[set[str] | None, dict[str, Any] | None]:
    """Resolve optional Ragas case subset and transparent sampling metadata."""
    entries = campaign.get("entries") or []
    all_case_ids: list[str] = []
    seen_all: set[str] = set()
    held_out_ids: list[str] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        cid = str(entry.get("caseId") or "").strip()
        if not cid or cid in seen_all:
            continue
        seen_all.add(cid)
        all_case_ids.append(cid)
        if entry.get("split") == "held-out":
            held_out_ids.append(cid)

    if explicit_case_ids:
        chosen_set = {c.strip() for c in explicit_case_ids if c.strip()}
        mode = "custom-subset"
    elif sample_15:
        chosen_set = set(held_out_ids) | set(DEFAULT_RAGAS_BEHAVIOR_SAMPLE_IDS)
        mode = "sample-15"
    else:
        return None, None

    ordered_selected = [cid for cid in all_case_ids if cid in chosen_set]
    missing = sorted(chosen_set - seen_all)
    if missing:
        raise ValueError(f"Requested Ragas sample caseId(s) missing from campaign: {', '.join(missing)}")
    held_count = sum(1 for cid in ordered_selected if cid in set(held_out_ids))
    beh_count = len(ordered_selected) - held_count
    sampling = {
        "mode": mode,
        "selectedCaseIds": ordered_selected,
        "totalCampaignCases": len(all_case_ids),
        "sampledCases": len(ordered_selected),
        "heldOutCount": held_count,
        "behaviorCount": beh_count,
        "excludedCount": max(0, len(all_case_ids) - len(ordered_selected)),
        "note": (
            f"Chi cham Ragas tren {len(ordered_selected)}/{len(all_case_ids)} cases "
            f"({held_count} held-out + {beh_count} behavior dai dien); cac case con lai duoc ghi nhan not-run (outside-ragas-sample)."
        ),
    }
    return chosen_set, sampling


def extract_campaign_turns(
    campaign: dict[str, Any],
    *,
    selected_case_ids: set[str] | None = None,
) -> list[ExtractedTurnInput]:
    """Validate minimal campaign fields and extract turn inputs for Ragas."""
    if not isinstance(campaign, dict):
        raise ValueError("campaign JSON must be an object")
    if campaign.get("schemaVersion") != "question-live-campaign/1":
        raise ValueError(f"Unsupported campaign schemaVersion: {campaign.get('schemaVersion')!r}")
    entries = campaign.get("entries")
    if not isinstance(entries, list):
        raise ValueError("campaign JSON missing entries list")

    extracted: list[ExtractedTurnInput] = []
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("campaign entry must be an object")
        case_id = str(entry.get("caseId") or "").strip()
        repetition = entry.get("repetition")
        split = str(entry.get("split") or "")
        category = str(entry.get("category") or "")
        size_band = str(entry.get("sizeBand") or "")
        if not case_id or not isinstance(repetition, int) or repetition < 1:
            raise ValueError(f"Invalid entry identity for caseId={case_id!r}")
        if split not in VALID_SPLITS or size_band not in VALID_SIZE_BANDS or not category:
            raise ValueError(f"Invalid entry metadata for {case_id}")

        questions = [str(q) for q in (entry.get("questions") or [])]
        primary_question = questions[0].strip() if questions else ""
        if selected_case_ids is not None and case_id not in selected_case_ids:
            extracted.append(
                ExtractedTurnInput(
                    case_id=case_id,
                    repetition=repetition,
                    turn_index=0,
                    split=split,
                    category=category,
                    size_band=size_band,
                    question=primary_question,
                    user_input=primary_question,
                    response="",
                    reference=_build_reference(entry),
                    retrieved_contexts=(),
                    initial_status="not-run",
                    skip_reason="outside-ragas-sample",
                )
            )
            continue
        if entry.get("status") == "not-run":
            reason = clean_reason(entry.get("reasonCode") or "not-run") or "not-run"
            extracted.append(
                ExtractedTurnInput(
                    case_id=case_id,
                    repetition=repetition,
                    turn_index=0,
                    split=split,
                    category=category,
                    size_band=size_band,
                    question=primary_question,
                    user_input=primary_question,
                    response="",
                    reference=_build_reference(entry),
                    retrieved_contexts=(),
                    initial_status="not-run",
                    skip_reason=reason,
                )
            )
            continue

        targets = entry.get("adjudicationTargets") or []
        if not targets:
            outcome = "answered" if entry.get("sanitizedAnswer") else str(entry.get("reasonCode") or "missing")
            targets = [
                {
                    "turnIndex": 0,
                    "outcome": outcome,
                    "question": primary_question,
                    "sanitizedAnswer": entry.get("sanitizedAnswer"),
                    "citedSnippets": entry.get("citedSnippets") or [],
                }
            ]

        reference = _build_reference(entry)
        prior_questions: list[str] = []
        for idx, target in enumerate(targets):
            turn_index = int(target.get("turnIndex", idx))
            fallback_q = questions[turn_index] if turn_index < len(questions) else primary_question
            turn_question = str(target.get("question") or fallback_q or "").strip()
            answer = str(target.get("sanitizedAnswer") or "")
            outcome = str(target.get("outcome") or "")
            contexts = _format_snippets(target.get("suppliedContexts"))
            if not contexts:
                contexts = _format_snippets(target.get("citedSnippets"))
            status, skip_reason = _resolve_turn_skip(entry, outcome, answer, reference)
            extracted.append(
                ExtractedTurnInput(
                    case_id=case_id,
                    repetition=repetition,
                    turn_index=turn_index,
                    split=split,
                    category=category,
                    size_band=size_band,
                    question=turn_question,
                    user_input=_build_turn_user_input(turn_question, turn_index, prior_questions),
                    response=answer.strip(),
                    reference=reference,
                    retrieved_contexts=tuple(contexts),
                    initial_status=status,
                    skip_reason=skip_reason,
                )
            )
            prior_questions.append(turn_question)
    return extracted


def summarize_turns(turns: list[dict[str, Any]]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Compute overall and disaggregated Ragas metric summaries."""

    def build_summary(bucket_turns: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
        summary: dict[str, dict[str, Any]] = {}
        for metric in METRIC_KEYS:
            scores: list[float] = []
            counts = {"evaluated": 0, "not-applicable": 0, "not-run": 0, "error": 0}
            for turn in bucket_turns:
                cell = turn["metrics"][metric]
                cell_status = cell["status"]
                counts[cell_status] = counts.get(cell_status, 0) + 1
                if cell_status == "evaluated" and isinstance(cell["score"], (int, float)):
                    scores.append(float(cell["score"]))
            summary[metric] = {
                "evaluatedCount": counts["evaluated"],
                "notApplicableCount": counts["not-applicable"],
                "notRunCount": counts["not-run"],
                "errorCount": counts["error"],
                "mean": round(sum(scores) / len(scores), 6) if scores else None,
                "min": round(min(scores), 6) if scores else None,
                "max": round(max(scores), 6) if scores else None,
            }
        return summary

    def build_bucket(dimension: str, key: str, bucket_turns: list[dict[str, Any]]) -> dict[str, Any]:
        return {
            "dimension": dimension,
            "key": key,
            "totalTurns": len(bucket_turns),
            "evaluatedTurns": sum(1 for t in bucket_turns if t["status"] == "evaluated"),
            "notApplicableTurns": sum(1 for t in bucket_turns if t["status"] == "not-applicable"),
            "notRunTurns": sum(1 for t in bucket_turns if t["status"] == "not-run"),
            "errorTurns": sum(1 for t in bucket_turns if t["status"] == "error"),
            "metrics": build_summary(bucket_turns),
        }

    overall = build_summary(turns)
    buckets: list[dict[str, Any]] = [build_bucket("overall", "all", turns)]
    for dimension, field in (
        ("split", "split"),
        ("category", "category"),
        ("sizeBand", "sizeBand"),
        ("repetition", "repetition"),
    ):
        grouped: dict[str, list[dict[str, Any]]] = {}
        for turn in turns:
            grouped.setdefault(str(turn[field]), []).append(turn)
        for key in sorted(grouped.keys()):
            buckets.append(build_bucket(dimension, key, grouped[key]))
    return overall, buckets


CHECKPOINT_VERSION = "question-ragas-checkpoint/1"


def metric_checkpoint_key(case_id: str, repetition: int, turn_index: int, metric: str) -> str:
    """Return canonical per-metric checkpoint key."""
    return f"{case_id}#{repetition}#t{turn_index}#{metric}"


def init_or_load_checkpoint(
    path: Path | None,
    *,
    resume: bool,
    experiment_id: str,
    binding_digest: str,
    provider: str,
    model: str,
    embedding_model: str,
    sample_key: str = "all",
) -> dict[str, Any]:
    """Load and verify matching checkpoint on --resume, or initialize a fresh checkpoint."""
    fresh: dict[str, Any] = {
        "schemaVersion": CHECKPOINT_VERSION,
        "experimentId": experiment_id,
        "bindingDigest": binding_digest,
        "provider": provider,
        "model": model,
        "embeddingModel": embedding_model,
        "sampleKey": sample_key,
        "completedMetrics": {},
        "pauseReason": None,
    }
    if not resume or path is None or not path.exists():
        return fresh
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict) or raw.get("schemaVersion") != CHECKPOINT_VERSION:
        raise ValueError(f"Unsupported checkpoint schema at {path}")
    for field_name, expected in (
        ("experimentId", experiment_id),
        ("bindingDigest", binding_digest),
        ("provider", provider),
        ("model", model),
        ("embeddingModel", embedding_model),
        ("sampleKey", sample_key),
    ):
        if raw.get(field_name) != expected:
            raise ValueError(
                f"Checkpoint mismatch on {field_name}: expected {expected!r}, got {raw.get(field_name)!r}"
            )
    completed = raw.get("completedMetrics")
    if not isinstance(completed, dict):
        raise ValueError("Checkpoint missing completedMetrics dict")
    return raw


def build_ragas_report(
    campaign: dict[str, Any],
    turns: list[dict[str, Any]],
    provider: str,
    model: str,
    embedding_model: str,
    ragas_version: str,
    *,
    status: str = "completed",
    pause_reason: str | None = None,
    sampling: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Assemble the canonical question-ragas-evaluation/1 payload."""
    overall, by_dimension = summarize_turns(turns)
    payload: dict[str, Any] = {
        "schemaVersion": LIVE_RAGAS_VERSION,
        "role": "supplemental-advisory",
        "replacesAcceptanceGate": False,
        "status": status,
        "pauseReason": pause_reason,
        "experimentId": str(campaign["experimentId"]),
        "bindingDigest": str(campaign["bindingDigest"]),
        "evaluator": {
            "provider": provider,
            "model": model,
            "embeddingModel": embedding_model,
            "ragasVersion": ragas_version,
        },
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "overall": overall,
        "byDimension": by_dimension,
        "turns": turns,
    }
    if sampling is not None:
        payload["sampling"] = sampling
    return payload


def write_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    """Write formatted JSON atomically using a temporary sibling file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + f".tmp.{os.getpid()}")
    tmp_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp_path, path)
