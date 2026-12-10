"""Standalone Ragas supplemental evaluator with per-request rate limiting & per-metric resume."""

from __future__ import annotations

import argparse
import asyncio
import importlib.metadata
import json
import os
import sys
from pathlib import Path
from typing import Any, Callable

from ragas_rate_limiter import (
    BucketLimits,
    RagasRateLimiter,
    RagasRateLimitPauseError,
    format_clear_error,
)
from ragas_schema import (
    METRIC_KEYS,
    ExtractedTurnInput,
    build_ragas_report,
    empty_metrics_map,
    extract_campaign_turns,
    init_or_load_checkpoint,
    make_cell,
    metric_checkpoint_key,
    select_sampled_case_ids,
    write_json_atomic,
)
from ragas_scorer import (
    DEFAULT_MODELS,
    MetricScorer,
    RagasCollectionsScorer,
    create_ragas_scorer,
    resolve_evaluator_api_key,
)

__all__ = [
    "DEFAULT_MODELS",
    "MetricScorer",
    "RagasCollectionsScorer",
    "create_ragas_scorer",
    "evaluate_campaign_turns",
    "evaluate_dry_run_campaign",
    "main",
    "parse_args",
    "resolve_evaluator_api_key",
]


def _is_metric_reusable(cell: Any) -> bool:
    return isinstance(cell, dict) and cell.get("status") in ("evaluated", "not-applicable")


def _resolve_turn_status(metrics: dict[str, dict[str, Any]], pause_reason: str | None = None) -> tuple[str, str | None]:
    statuses = [metrics[key]["status"] for key in METRIC_KEYS]
    if "evaluated" in statuses:
        return "evaluated", pause_reason
    if "error" in statuses:
        return "error", "all-metrics-errored"
    if all(s == "not-run" for s in statuses):
        return "not-run", pause_reason or "not-run"
    if "not-run" in statuses:
        return "not-run", pause_reason or "paused"
    return "not-applicable", "no-applicable-metrics"


def _format_turn_result(
    turn: ExtractedTurnInput,
    status: str,
    reason: str | None,
    metrics: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    out: dict[str, Any] = {
        "caseId": turn.case_id,
        "repetition": turn.repetition,
        "turnIndex": turn.turn_index,
        "split": turn.split,
        "category": turn.category,
        "sizeBand": turn.size_band,
        "status": status,
        "question": turn.question,
        "contextCount": len(turn.retrieved_contexts),
        "metrics": metrics,
    }
    if reason:
        out["reason"] = reason
    return out


def _build_dry_run_turn(turn: ExtractedTurnInput) -> dict[str, Any]:
    if turn.initial_status != "evaluated":
        metrics = empty_metrics_map(turn.initial_status, turn.skip_reason)
        return _format_turn_result(turn, turn.initial_status, turn.skip_reason, metrics)
    metrics = empty_metrics_map("not-run", "dry-run-no-api-call")
    return _format_turn_result(turn, "not-run", "dry-run-no-api-call", metrics)


def evaluate_dry_run_campaign(
    campaign: dict[str, Any],
    provider: str,
    model: str,
    embedding_model: str,
    *,
    ragas_version: str | None = None,
    selected_case_ids: set[str] | None = None,
    sampling: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Synchronously validate and build a dry-run Ragas report without network or event-loop sockets."""
    turns_out = [_build_dry_run_turn(t) for t in extract_campaign_turns(campaign, selected_case_ids=selected_case_ids)]
    version = ragas_version or importlib.metadata.version("ragas")
    return build_ragas_report(
        campaign=campaign,
        turns=turns_out,
        provider=provider,
        model=model,
        embedding_model=embedding_model,
        ragas_version=version,
        sampling=sampling,
    )


async def evaluate_campaign_turns(
    campaign: dict[str, Any],
    provider: str,
    model: str,
    embedding_model: str,
    scorer: MetricScorer | None,
    *,
    dry_run: bool = False,
    max_workers: int = 1,
    ragas_version: str | None = None,
    checkpoint_path: Path | None = None,
    resume: bool = False,
    selected_case_ids: set[str] | None = None,
    sampling: dict[str, Any] | None = None,
    progress_cb: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Evaluate campaign turns metric-by-metric with checkpoint/resume and safe pause on 429/RPD."""
    if dry_run:
        return evaluate_dry_run_campaign(
            campaign=campaign,
            provider=provider,
            model=model,
            embedding_model=embedding_model,
            ragas_version=ragas_version,
            selected_case_ids=selected_case_ids,
            sampling=sampling,
        )

    turns_in = extract_campaign_turns(campaign, selected_case_ids=selected_case_ids)
    sample_key = ",".join(sorted(selected_case_ids)) if selected_case_ids is not None else "all"
    checkpoint = init_or_load_checkpoint(
        checkpoint_path,
        resume=resume,
        experiment_id=str(campaign["experimentId"]),
        binding_digest=str(campaign["bindingDigest"]),
        provider=provider,
        model=model,
        embedding_model=embedding_model,
        sample_key=sample_key,
    )
    completed_metrics: dict[str, dict[str, Any]] = checkpoint["completedMetrics"]
    pause_reason: str | None = None
    total_turns = len(turns_in)
    per_metric_mode = scorer is not None and hasattr(scorer, "score_metric")
    semaphore = asyncio.Semaphore(max(1, max_workers))
    turns_out: list[dict[str, Any]] = []

    def persist_checkpoint(reason: str | None) -> None:
        if checkpoint_path is not None:
            checkpoint["pauseReason"] = reason
            write_json_atomic(checkpoint_path, checkpoint)

    for idx, turn in enumerate(turns_in, start=1):
        label = f"[{idx}/{total_turns}] {turn.case_id} (rep {turn.repetition}, turn {turn.turn_index})"
        if turn.initial_status != "evaluated":
            metrics = empty_metrics_map(turn.initial_status, turn.skip_reason)
            if progress_cb:
                progress_cb(f"{label} -> {turn.initial_status} ({turn.skip_reason})")
            turns_out.append(_format_turn_result(turn, turn.initial_status, turn.skip_reason, metrics))
            continue

        if pause_reason is not None:
            pause_tag = f"paused:{pause_reason}"
            metrics = {
                key: (
                    completed_metrics[metric_checkpoint_key(turn.case_id, turn.repetition, turn.turn_index, key)]
                    if _is_metric_reusable(
                        completed_metrics.get(metric_checkpoint_key(turn.case_id, turn.repetition, turn.turn_index, key))
                    )
                    else make_cell("not-run", None, pause_tag)
                )
                for key in METRIC_KEYS
            }
            turn_status, turn_reason = _resolve_turn_status(metrics, pause_tag)
            turns_out.append(_format_turn_result(turn, turn_status, turn_reason, metrics))
            continue

        assert scorer is not None
        if not per_metric_mode:
            if progress_cb:
                progress_cb(f"{label} -> dang cham...")
            async with semaphore:
                metrics = await scorer.score_turn(turn)
            for key in METRIC_KEYS:
                if _is_metric_reusable(metrics[key]):
                    completed_metrics[metric_checkpoint_key(turn.case_id, turn.repetition, turn.turn_index, key)] = metrics[key]
            persist_checkpoint(None)
            turn_status, turn_reason = _resolve_turn_status(metrics)
            turns_out.append(_format_turn_result(turn, turn_status, turn_reason, metrics))
            continue

        cells: dict[str, dict[str, Any]] = {}
        cached_count = 0
        for key in METRIC_KEYS:
            ckey = metric_checkpoint_key(turn.case_id, turn.repetition, turn.turn_index, key)
            cached = completed_metrics.get(ckey) if resume else None
            if _is_metric_reusable(cached):
                assert cached is not None
                cells[key] = cached
                cached_count += 1
                continue
            if pause_reason is not None:
                cells[key] = make_cell("not-run", None, f"paused:{pause_reason}")
                continue
            try:
                async with semaphore:
                    cell = await getattr(scorer, "score_metric")(turn, key)
                cells[key] = cell
                if _is_metric_reusable(cell):
                    completed_metrics[ckey] = cell
                    persist_checkpoint(None)
                elif cell.get("status") == "error" and progress_cb:
                    progress_cb(f"  {label} [{key}] LOI: {cell.get('reason', 'unknown')}")
            except RagasRateLimitPauseError as pause_exc:
                pause_reason = pause_exc.reason
                persist_checkpoint(pause_reason)
                cells[key] = make_cell("not-run", None, f"paused:{pause_reason}")
                if progress_cb:
                    progress_cb(f"{label} -> TAM DUNG ({pause_reason}): {pause_exc.detail}")

        if progress_cb and pause_reason is None:
            scores_str = ", ".join(
                f"{k}={(cells[k]['score'] if cells[k]['score'] is not None else cells[k]['status'])}"
                for k in METRIC_KEYS
            )
            prefix_note = f" (resume={cached_count}/5)" if cached_count else ""
            progress_cb(f"{label}{prefix_note}: {scores_str}")

        turn_status, turn_reason = _resolve_turn_status(cells, f"paused:{pause_reason}" if pause_reason else None)
        turns_out.append(_format_turn_result(turn, turn_status, turn_reason, cells))

    version = ragas_version or importlib.metadata.version("ragas")
    return build_ragas_report(
        campaign=campaign,
        turns=turns_out,
        provider=provider,
        model=model,
        embedding_model=embedding_model,
        ragas_version=version,
        status="paused" if pause_reason else "completed",
        pause_reason=pause_reason,
        sampling=sampling,
    )


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """Parse CLI arguments for standalone Ragas evaluation."""
    parser = argparse.ArgumentParser(description="Run standalone supplemental Ragas evaluation on UC-02 campaign output.")
    parser.add_argument("--campaign", required=True, help="Path to campaign-report.json")
    parser.add_argument("--out", required=True, help="Output path for ragas-report.json")
    parser.add_argument("--provider", choices=("google", "openai"), default="google", help="Judge provider")
    parser.add_argument("--model", default=None, help="Judge LLM model name (defaults by provider)")
    parser.add_argument("--embedding-model", default=None, help="Judge embedding model name (defaults by provider)")
    parser.add_argument("--base-url", default=None, help="Optional OpenAI-compatible base URL")
    parser.add_argument("--max-workers", type=int, default=1, help="Max concurrent Ragas calls (default: 1)")
    parser.add_argument("--sample-15", action="store_true", help="Evaluate 9 held-out + 6 representative behavior cases only")
    parser.add_argument("--case-ids", default=None, help="Comma-separated explicit case IDs to evaluate")
    parser.add_argument("--checkpoint", default=None, help="Per-metric checkpoint file path")
    parser.add_argument("--resume", action="store_true", help="Resume from checkpoint skipping evaluated/NA metrics")
    parser.add_argument("--rate-limit-state", default=None, help="Persistent PT-day RPD state JSON path")
    parser.add_argument("--llm-max-rpm", type=int, default=12, help="LLM max requests/min (default: 12)")
    parser.add_argument("--llm-max-tpm", type=int, default=220_000, help="LLM max tokens/min (default: 220000)")
    parser.add_argument("--llm-max-rpd", type=int, default=480, help="LLM max requests/PT-day (default: 480)")
    parser.add_argument("--llm-min-interval", type=float, default=5.0, help="Minimum seconds between LLM requests (default: 5.0)")
    parser.add_argument("--embed-max-rpm", type=int, default=80, help="Embedding max requests/min (default: 80)")
    parser.add_argument("--embed-max-tpm", type=int, default=25_000, help="Embedding max tokens/min (default: 25000)")
    parser.add_argument("--embed-max-rpd", type=int, default=900, help="Embedding max requests/PT-day (default: 900)")
    parser.add_argument("--dry-run", action="store_true", help="Validate campaign & schema without API keys or calls")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    """CLI entrypoint returning 0 (completed), 2 (paused on rate limit/RPD), or 1 (fatal)."""
    args = parse_args(argv)
    default_llm, default_emb = DEFAULT_MODELS[args.provider]
    model = args.model or default_llm
    embedding_model = args.embedding_model or default_emb

    campaign_path = Path(args.campaign)
    campaign = json.loads(campaign_path.read_text(encoding="utf-8"))
    out_path = Path(args.out)
    explicit_ids = [s.strip() for s in args.case_ids.split(",") if s.strip()] if args.case_ids else None
    selected_case_ids, sampling = select_sampled_case_ids(campaign, sample_15=args.sample_15, explicit_case_ids=explicit_ids)
    if sampling is not None:
        print(f"[sampling] {sampling['note']}", flush=True)

    if args.dry_run:
        report = evaluate_dry_run_campaign(
            campaign=campaign,
            provider=args.provider,
            model=model,
            embedding_model=embedding_model,
            selected_case_ids=selected_case_ids,
            sampling=sampling,
        )
        write_json_atomic(out_path, report)
        print(f"Ragas dry-run report written to {args.out} (turns={len(report['turns'])})")
        return 0

    api_key = resolve_evaluator_api_key()
    checkpoint_path = Path(args.checkpoint) if args.checkpoint else out_path.with_suffix(".checkpoint.json")
    rate_state_path = Path(args.rate_limit_state) if args.rate_limit_state else out_path.with_suffix(".rate-limit.json")

    def on_wait(bucket: str, wait_s: float) -> None:
        print(f"[rate-limiter] {bucket}: cho {wait_s:.1f}s...", flush=True)

    limiter = RagasRateLimiter(
        llm_limits=BucketLimits(args.llm_max_rpm, args.llm_max_tpm, args.llm_max_rpd, min_interval_seconds=args.llm_min_interval),
        embedding_limits=BucketLimits(args.embed_max_rpm, args.embed_max_tpm, args.embed_max_rpd),
        state_path=rate_state_path,
        on_wait=on_wait,
    )
    scorer = create_ragas_scorer(
        provider=args.provider,
        model=model,
        embedding_model=embedding_model,
        api_key=api_key,
        base_url=args.base_url,
        limiter=limiter,
    )
    report = asyncio.run(
        evaluate_campaign_turns(
            campaign=campaign,
            provider=args.provider,
            model=model,
            embedding_model=embedding_model,
            scorer=scorer,
            dry_run=False,
            max_workers=args.max_workers,
            checkpoint_path=checkpoint_path,
            resume=args.resume,
            selected_case_ids=selected_case_ids,
            sampling=sampling,
            progress_cb=lambda msg: print(msg, flush=True),
        )
    )
    write_json_atomic(out_path, report)
    overall = report["overall"]
    summary = ", ".join(
        f"{key}={overall[key]['mean'] if overall[key]['mean'] is not None else 'null'}"
        for key in METRIC_KEYS
    )
    snap = limiter.snapshot()
    print(
        f"Ragas {report['status']} -> {args.out} (turns={len(report['turns'])}; {summary}; "
        f"llmRpd={snap['llm']['callsToday']}, embedRpd={snap['embedding']['callsToday']})",
        flush=True,
    )
    if report.get("status") == "paused":
        print(
            f"TAM DUNG DO RATE LIMIT ({report.get('pauseReason')}). "
            f"Chay lai voi `--resume --checkpoint \"{checkpoint_path}\" --rate-limit-state \"{rate_state_path}\"` "
            f"de cham tiep cac metric con thieu.",
            file=sys.stderr,
        )
        return 2
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001 - clean CLI error reporting
        api_key = os.environ.get("RAGAS_EVALUATOR_API_KEY", "")
        print(f"ERROR: {format_clear_error(exc, api_key)}", file=sys.stderr)
        raise SystemExit(1)
