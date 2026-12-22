"""Rate-limited Ragas metric scorer adapters for Google GenAI and OpenAI providers."""

from __future__ import annotations

import os
from typing import Any, Protocol

from ragas_rate_limiter import (
    RagasRateLimiter,
    extract_rate_limit_pause,
    format_clear_error,
    wrap_google_client,
    wrap_openai_client,
)
from ragas_schema import METRIC_KEYS, ExtractedTurnInput, clean_reason, make_cell

DEFAULT_MODELS = {
    "google": ("gemini-3.5-flash-lite", "gemini-embedding-001"),
    "openai": ("gpt-4o-mini", "text-embedding-3-small"),
}


class MetricScorer(Protocol):
    """Protocol implemented by Ragas metric runners or test doubles."""

    async def score_turn(self, turn: ExtractedTurnInput) -> dict[str, dict[str, Any]]: ...


class RagasCollectionsScorer:
    """Adapts ragas.metrics.collections to per-metric async scoring with 429 fail-fast."""

    def __init__(
        self,
        llm: Any,
        embeddings: Any,
        api_key: str,
        limiter: RagasRateLimiter | None = None,
    ) -> None:
        from ragas.metrics.collections import (
            AnswerRelevancy,
            ContextPrecision,
            ContextRecall,
            FactualCorrectness,
            Faithfulness,
        )

        self._api_key = api_key
        self._limiter = limiter
        self._context_precision = ContextPrecision(llm=llm)
        self._context_recall = ContextRecall(llm=llm)
        self._faithfulness = Faithfulness(llm=llm)
        self._response_relevancy = AnswerRelevancy(llm=llm, embeddings=embeddings)
        self._factual_correctness = FactualCorrectness(llm=llm)

    def _build_metric_coro(self, turn: ExtractedTurnInput, metric_key: str) -> tuple[Any | None, str | None]:
        contexts = list(turn.retrieved_contexts)
        has_contexts = len(contexts) > 0
        has_reference = bool(turn.reference and turn.reference.strip())

        if metric_key == "contextPrecision":
            if not has_contexts:
                return None, "no-supplied-contexts"
            if not has_reference:
                return None, "missing-reference"
            return (
                self._context_precision.ascore(
                    user_input=turn.user_input,
                    reference=turn.reference or "",
                    retrieved_contexts=contexts,
                ),
                None,
            )
        if metric_key == "contextRecall":
            if not has_contexts:
                return None, "no-supplied-contexts"
            if not has_reference:
                return None, "missing-reference"
            return (
                self._context_recall.ascore(
                    user_input=turn.user_input,
                    retrieved_contexts=contexts,
                    reference=turn.reference or "",
                ),
                None,
            )
        if metric_key == "faithfulness":
            if not has_contexts:
                return None, "no-supplied-contexts"
            return (
                self._faithfulness.ascore(
                    user_input=turn.user_input,
                    response=turn.response,
                    retrieved_contexts=contexts,
                ),
                None,
            )
        if metric_key == "responseRelevancy":
            return (
                self._response_relevancy.ascore(
                    user_input=turn.user_input,
                    response=turn.response,
                ),
                None,
            )
        if metric_key == "factualCorrectness":
            if not has_reference:
                return None, "missing-reference"
            return (
                self._factual_correctness.ascore(
                    response=turn.response,
                    reference=turn.reference or "",
                ),
                None,
            )
        raise ValueError(f"Unknown Ragas metric key: {metric_key!r}")

    async def score_metric(self, turn: ExtractedTurnInput, metric_key: str) -> dict[str, Any]:
        """Score a single metric cell; immediately propagate rate-limit pauses."""
        coro, skip_reason = self._build_metric_coro(turn, metric_key)
        if coro is None:
            return make_cell("not-applicable", None, skip_reason)
        try:
            result = await coro
            value = getattr(result, "value", result)
            return make_cell("evaluated", float(value), extra_secrets=(self._api_key,))
        except BaseException as exc:  # noqa: BLE001 - isolate non-rate-limit errors
            pause = extract_rate_limit_pause(exc) or (self._limiter.last_pause_error if self._limiter else None)
            if pause is not None:
                raise pause from exc
            msg = clean_reason(format_clear_error(exc, self._api_key), (self._api_key,)) or type(exc).__name__
            return make_cell("error", None, msg, extra_secrets=(self._api_key,))

    async def score_turn(self, turn: ExtractedTurnInput) -> dict[str, dict[str, Any]]:
        """Score all 5 metrics sequentially so a pause halts remaining metrics immediately."""
        cells: dict[str, dict[str, Any]] = {}
        for key in METRIC_KEYS:
            cells[key] = await self.score_metric(turn, key)
        return cells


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
    limiter: RagasRateLimiter | None = None,
) -> RagasCollectionsScorer:
    """Construct provider-specific rate-limited Ragas LLM and embedding clients."""
    from ragas.llms import llm_factory

    if provider == "google":
        import google.genai as genai
        from ragas.embeddings.google_provider import GoogleEmbeddings

        client = genai.Client(api_key=api_key)
        if limiter is not None:
            wrap_google_client(client, limiter, api_key)
        llm = llm_factory(model, provider="google", client=client)
        # Instantiate GoogleEmbeddings directly because embedding_factory drops client when REQUIRES_CLIENT is False.
        embeddings = GoogleEmbeddings(client=client, model=embedding_model)
        return RagasCollectionsScorer(llm=llm, embeddings=embeddings, api_key=api_key, limiter=limiter)

    if provider == "openai":
        import openai
        from ragas.embeddings.base import embedding_factory

        kwargs: dict[str, Any] = {"api_key": api_key}
        if base_url:
            kwargs["base_url"] = base_url
        client = openai.AsyncOpenAI(**kwargs)
        if limiter is not None:
            wrap_openai_client(client, limiter, api_key)
        llm = llm_factory(model, provider="openai", client=client)
        embeddings = embedding_factory("openai", model=embedding_model, client=client)
        return RagasCollectionsScorer(llm=llm, embeddings=embeddings, api_key=api_key, limiter=limiter)

    raise ValueError(f"Unsupported provider: {provider!r}")
