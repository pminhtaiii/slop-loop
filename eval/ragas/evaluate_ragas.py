"""Standalone Ragas supplemental evaluator for UC-02 live campaign artifacts."""

from __future__ import annotations

import argparse
import asyncio
import importlib.metadata
import json
import os
import sys
from pathlib import Path
from typing import Any, Protocol

from ragas_schema import (
    METRIC_KEYS,
    ExtractedTurnInput,
    build_ragas_report,
    clean_reason,
    empty_metrics_map,
    extract_campaign_turns,
    make_cell,
    write_json_atomic,
)

DEFAULT_MODELS = {
    "google": ("gemini-2.5-flash", "gemini-embedding-001"),
    "openai": ("gpt-4o-mini", "text-embedding-3-small"),
}


class MetricScorer(Protocol):
    """Protocol implemented by Ragas metric runners or test doubles."""

    async def score_turn(self, turn: ExtractedTurnInput) -> dict[str, dict[str, Any]]: ...


class RagasCollectionsScorer:
    """Adapts ragas.metrics.collections to per-turn 5-metric async scoring."""

    def __init__(
        self,
        llm: Any,
        embeddings: Any,
        api_key: str,
    ) -> None:
        from ragas.metrics.collections import (
            AnswerRelevancy,
            ContextPrecision,
            ContextRecall,
            FactualCorrectness,
            Faithfulness,
        )

        self._api_key = api_key
        self._context_precision = ContextPrecision(llm=llm)
        self._context_recall = ContextRecall(llm=llm)
        self._faithfulness = Faithfulness(llm=llm)
        self._response_relevancy = AnswerRelevancy(llm=llm, embeddings=embeddings)
        self._factual_correctness = FactualCorrectness(llm=llm)

    async def _run_metric(self, coro: Any) -> dict[str, Any]:
        try:
            result = await coro
            value = getattr(result, "value", result)
            return make_cell("evaluated", float(value), extra_secrets=(self._api_key,))
        except Exception as exc:  # noqa: BLE001 - isolate individual metric failures
            msg = clean_reason(f"{type(exc).__name__}: {exc}", (self._api_key,)) or type(exc).__name__
            return make_cell("error", None, msg, extra_secrets=(self._api_key,))

    async def score_turn(self, turn: ExtractedTurnInput) -> dict[str, dict[str, Any]]:
        """Evaluate all applicable metrics for one answered turn."""
        contexts = list(turn.retrieved_contexts)
        has_contexts = len(contexts) > 0
        has_reference = bool(turn.reference and turn.reference.strip())
        cells: dict[str, dict[str, Any]] = {}
        tasks: dict[str, Any] = {}

        if has_contexts and has_reference:
            tasks["contextPrecision"] = self._run_metric(
                self._context_precision.ascore(
                    user_input=turn.user_input,
                    reference=turn.reference or "",
                    retrieved_contexts=contexts,
                )
            )
            tasks["contextRecall"] = self._run_metric(
                self._context_recall.ascore(
                    user_input=turn.user_input,
                    retrieved_contexts=contexts,
                    reference=turn.reference or "",
                )
            )
        else:
            reason = "no-supplied-contexts" if not has_contexts else "missing-reference"
            cells["contextPrecision"] = make_cell("not-applicable", None, reason)
            cells["contextRecall"] = make_cell("not-applicable", None, reason)

        if has_contexts:
            tasks["faithfulness"] = self._run_metric(
                self._faithfulness.ascore(
                    user_input=turn.user_input,
                    response=turn.response,
                    retrieved_contexts=contexts,
                )
            )
        else:
            cells["faithfulness"] = make_cell("not-applicable", None, "no-supplied-contexts")

        tasks["responseRelevancy"] = self._run_metric(
            self._response_relevancy.ascore(
                user_input=turn.user_input,
                response=turn.response,
            )
        )

        if has_reference:
            tasks["factualCorrectness"] = self._run_metric(
                self._factual_correctness.ascore(
                    response=turn.response,
                    reference=turn.reference or "",
                )
            )
        else:
            cells["factualCorrectness"] = make_cell("not-applicable", None, "missing-reference")

        if tasks:
            resolved = await asyncio.gather(*tasks.values())
            for key, cell in zip(tasks.keys(), resolved):
                cells[key] = cell
        return {key: cells[key] for key in METRIC_KEYS}


def resolve_evaluator_api_key(environ: dict[str, str] | None = None) -> str:
    """Require dedicated RAGAS_EVALUATOR_API_KEY without falling back to target keys."""
    env = os.environ if environ is None else environ
    key = (env.get("RAGAS_EVALUATOR_API_KEY") or "").strip()
    if not key:
        raise RuntimeError(
            "RAGAS_EVALUATOR_API_KEY is required for live Ragas evaluation "
            "(GEMINI_API_KEY and GOOGLE_API_KEY are intentionally ignored)."
        )
    return key


def create_ragas_scorer(
    provider: str,
    model: str,
    embedding_model: str,
    api_key: str,
    base_url: str | None = None,
) -> RagasCollectionsScorer:
    """Construct provider-specific Ragas LLM and embedding clients using only api_key."""
    from ragas.llms import llm_factory

    if provider == "google":
        import google.genai as genai
        from ragas.embeddings.google_provider import GoogleEmbeddings

        client = genai.Client(api_key=api_key)
        llm = llm_factory(model, provider="google", client=client)
        # Instantiate GoogleEmbeddings directly because embedding_factory strips client when REQUIRES_CLIENT is False.
        embeddings = GoogleEmbeddings(client=client, model=embedding_model)
        return RagasCollectionsScorer(llm=llm, embeddings=embeddings, api_key=api_key)

    if provider == "openai":
        import openai
        from ragas.embeddings.base import embedding_factory

        kwargs: dict[str, Any] = {"api_key": api_key}
        if base_url:
            kwargs["base_url"] = base_url
        client = openai.AsyncOpenAI(**kwargs)
        llm = llm_factory(model, provider="openai", client=client)
        embeddings = embedding_factory("openai", model=embedding_model, client=client)
        return RagasCollectionsScorer(llm=llm, embeddings=embeddings, api_key=api_key)

    raise ValueError(f"Unsupported provider: {provider!r}")


def _resolve_turn_status(metrics: dict[str, dict[str, Any]]) -> tuple[str, str | None]:
    statuses = [metrics[key]["status"] for key in METRIC_KEYS]
    if "evaluated" in statuses:
        return "evaluated", None
    if "error" in statuses:
        return "error", "all-metrics-errored"
    if all(s == "not-run" for s in statuses):
        return "not-run", "not-run"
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
) -> dict[str, Any]:
    """Synchronously validate and build a dry-run Ragas report without network or event-loop sockets."""
    turns_out = [_build_dry_run_turn(t) for t in extract_campaign_turns(campaign)]
    version = ragas_version or importlib.metadata.version("ragas")
    return build_ragas_report(
        campaign=campaign,
        turns=turns_out,
        provider=provider,
        model=model,
        embedding_model=embedding_model,
        ragas_version=version,
    )


async def evaluate_campaign_turns(
    campaign: dict[str, Any],
    provider: str,
    model: str,
    embedding_model: str,
    scorer: MetricScorer | None,
    *,
    dry_run: bool = False,
    max_workers: int = 4,
    ragas_version: str | None = None,
) -> dict[str, Any]:
    """Evaluate all extracted turns in campaign-report.json and return Ragas report."""
    if dry_run:
        return evaluate_dry_run_campaign(
            campaign=campaign,
            provider=provider,
            model=model,
            embedding_model=embedding_model,
            ragas_version=ragas_version,
        )
    turns_in = extract_campaign_turns(campaign)
    semaphore = asyncio.Semaphore(max(1, max_workers))

    async def process_one(turn: ExtractedTurnInput) -> dict[str, Any]:
        if turn.initial_status != "evaluated":
            metrics = empty_metrics_map(turn.initial_status, turn.skip_reason)
            return _format_turn_result(turn, turn.initial_status, turn.skip_reason, metrics)
        assert scorer is not None
        async with semaphore:
            metrics = await scorer.score_turn(turn)
        turn_status, turn_reason = _resolve_turn_status(metrics)
        return _format_turn_result(turn, turn_status, turn_reason, metrics)

    turns_out = list(await asyncio.gather(*(process_one(t) for t in turns_in)))
    version = ragas_version or importlib.metadata.version("ragas")
    return build_ragas_report(
        campaign=campaign,
        turns=turns_out,
        provider=provider,
        model=model,
        embedding_model=embedding_model,
        ragas_version=version,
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
    parser.add_argument("--max-workers", type=int, default=4, help="Maximum concurrent Ragas turn evaluations")
    parser.add_argument("--dry-run", action="store_true", help="Validate campaign & schema without API keys or calls")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    """CLI entrypoint returning exit status."""
    args = parse_args(argv)
    default_llm, default_emb = DEFAULT_MODELS[args.provider]
    model = args.model or default_llm
    embedding_model = args.embedding_model or default_emb

    campaign_path = Path(args.campaign)
    campaign = json.loads(campaign_path.read_text(encoding="utf-8"))

    if args.dry_run:
        report = evaluate_dry_run_campaign(
            campaign=campaign,
            provider=args.provider,
            model=model,
            embedding_model=embedding_model,
        )
    else:
        api_key = resolve_evaluator_api_key()
        scorer = create_ragas_scorer(
            provider=args.provider,
            model=model,
            embedding_model=embedding_model,
            api_key=api_key,
            base_url=args.base_url,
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
            )
        )
    write_json_atomic(Path(args.out), report)
    overall = report["overall"]
    summary = ", ".join(
        f"{key}={overall[key]['mean'] if overall[key]['mean'] is not None else 'null'}"
        for key in METRIC_KEYS
    )
    print(f"Ragas supplemental report written to {args.out} (turns={len(report['turns'])}; {summary})")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001 - clean CLI error reporting
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
