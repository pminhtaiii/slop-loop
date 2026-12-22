"""Per-actual-API-request rate limiter, PT-day persistence, and SDK wrappers for Ragas."""

from __future__ import annotations

import asyncio
import json
import math
import os
import re
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

try:
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
except ImportError:  # pragma: no cover
    ZoneInfo = None  # type: ignore[assignment]
    ZoneInfoNotFoundError = Exception  # type: ignore[assignment,misc]

WINDOW_SECONDS = 60.0
SECRET_PATTERNS = (
    re.compile(r"\bAIza[0-9A-Za-z_-]{16,}\b"),
    re.compile(r"\bsk-[A-Za-z0-9_-]{12,}\b"),
    re.compile(r"\bBearer\s+[A-Za-z0-9._-]{12,}\b", re.IGNORECASE),
)


def redact_text(text: str, api_key: str = "") -> str:
    """Redact control characters and known API key patterns."""
    clean = re.sub(r"[\x00-\x1f\x7f]+", " ", text)
    for pat in SECRET_PATTERNS:
        clean = pat.sub("[REDACTED_KEY]", clean)
    if len(api_key) >= 6 and api_key in clean:
        clean = clean.replace(api_key, "[REDACTED_KEY]")
    return clean.strip()


def _nth_sunday(year: int, month: int, nth: int) -> int:
    first = datetime(year, month, 1, tzinfo=timezone.utc)
    offset = (6 - first.weekday()) % 7
    return 1 + offset + (nth - 1) * 7


def pacific_day_key(epoch_seconds: float | None = None) -> str:
    """Return YYYY-MM-DD in America/Los_Angeles (matches Node pacificDayKey)."""
    ts = time.time() if epoch_seconds is None else epoch_seconds
    dt_utc = datetime.fromtimestamp(ts, tz=timezone.utc)
    if ZoneInfo is not None:
        try:
            return dt_utc.astimezone(ZoneInfo("America/Los_Angeles")).strftime("%Y-%m-%d")
        except Exception:
            pass
    # Deterministic US Pacific DST fallback (2nd Sunday Mar 10:00 UTC -> 1st Sunday Nov 09:00 UTC)
    year = dt_utc.year
    dst_start = datetime(year, 3, _nth_sunday(year, 3, 2), 10, 0, tzinfo=timezone.utc)
    dst_end = datetime(year, 11, _nth_sunday(year, 11, 1), 9, 0, tzinfo=timezone.utc)
    offset = timedelta(hours=-7) if dst_start <= dt_utc < dst_end else timedelta(hours=-8)
    return (dt_utc + offset).strftime("%Y-%m-%d")


class RagasRateLimitPauseError(RuntimeError):
    """Raised immediately (zero retries) when rate limit or RPD quota requires pause/resume."""

    def __init__(self, reason: str, detail: str) -> None:
        super().__init__(detail)
        self.reason = reason
        self.detail = detail


def unwrap_exception_chain(exc: BaseException) -> list[BaseException]:
    """Return outermost-to-innermost exception chain including tenacity RetryError."""
    chain: list[BaseException] = []
    seen: set[int] = set()
    cur: BaseException | None = exc
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        chain.append(cur)
        last_attempt = getattr(cur, "last_attempt", None)
        if last_attempt is not None and hasattr(last_attempt, "exception"):
            try:
                inner = last_attempt.exception()
                if isinstance(inner, BaseException) and id(inner) not in seen:
                    cur = inner
                    continue
            except Exception:
                pass
        nxt = cur.__cause__ or cur.__context__
        if nxt is None and getattr(cur, "errors", None):
            errs = getattr(cur, "errors")
            if isinstance(errs, (list, tuple)) and errs and isinstance(errs[0], BaseException):
                nxt = errs[0]
        cur = nxt
    return chain


def extract_rate_limit_pause(exc: BaseException) -> RagasRateLimitPauseError | None:
    """Detect RagasRateLimitPauseError or HTTP 429 anywhere in the exception chain."""
    for item in unwrap_exception_chain(exc):
        if isinstance(item, RagasRateLimitPauseError):
            return item
    for item in unwrap_exception_chain(exc):
        code = getattr(item, "status_code", None) or getattr(item, "code", None)
        text = str(item)
        upper = text.upper()
        if code == 429 or "429" in text or "RESOURCE_EXHAUSTED" in upper or "TOO MANY REQUESTS" in upper or "RATELIMIT" in type(item).__name__.upper():
            return RagasRateLimitPauseError("429-rate-limited", redact_text(f"{type(item).__name__}: {text}")[:256])
    return None


def format_clear_error(exc: BaseException, api_key: str = "", max_len: int = 256) -> str:
    """Format a concise, actionable, secret-redacted diagnostic message from any SDK exception."""
    pause = extract_rate_limit_pause(exc)
    if pause is not None:
        return f"{pause.reason}: {redact_text(pause.detail, api_key)}"[:max_len]
    chain = unwrap_exception_chain(exc)
    leaf = chain[-1] if chain else exc
    status_code = getattr(leaf, "status_code", None) or getattr(leaf, "code", None)
    status_name = getattr(leaf, "status", None)
    prefix = type(leaf).__name__
    if status_code is not None:
        prefix = f"HTTP {status_code} ({prefix})"
    elif status_name:
        prefix = f"{status_name} ({prefix})"
    msg = redact_text(str(leaf), api_key)
    combined = f"{prefix}: {msg}" if msg else prefix
    return combined[:max_len]


def _flatten_payload_bytes(value: Any, depth: int = 0) -> int:
    if depth > 6 or value is None:
        return 0
    if isinstance(value, str):
        return len(value.encode("utf-8"))
    if isinstance(value, (bytes, bytearray)):
        return len(value)
    if isinstance(value, (int, float, bool)):
        return len(str(value))
    if isinstance(value, dict):
        return sum(_flatten_payload_bytes(k, depth + 1) + _flatten_payload_bytes(v, depth + 1) for k, v in value.items())
    if isinstance(value, (list, tuple, set)):
        return sum(_flatten_payload_bytes(item, depth + 1) for item in value)
    for attr in ("text", "contents", "parts", "content"):
        if hasattr(value, attr):
            return _flatten_payload_bytes(getattr(value, attr), depth + 1)
    if hasattr(value, "model_dump"):
        try:
            return _flatten_payload_bytes(value.model_dump(), depth + 1)
        except Exception:
            pass
    return len(str(value).encode("utf-8"))


def estimate_tokens(args: tuple[Any, ...], kwargs: dict[str, Any], *, is_embedding: bool = False) -> int:
    """Conservative UTF-8-byte/3 token estimate plus structured-output overhead for LLM."""
    total_bytes = _flatten_payload_bytes(args) + _flatten_payload_bytes(kwargs)
    base = max(1, math.ceil(total_bytes / 3))
    return base if is_embedding else base + 128


def extract_actual_tokens(response: Any) -> int | None:
    """Read total tokens from Google or OpenAI SDK responses when present."""
    usage_meta = getattr(response, "usage_metadata", None)
    if usage_meta is not None:
        total = getattr(usage_meta, "total_token_count", None)
        if isinstance(total, int) and total >= 0:
            return total
    usage = getattr(response, "usage", None)
    if usage is not None:
        total = getattr(usage, "total_tokens", None)
        if isinstance(total, int) and total >= 0:
            return total
    if isinstance(response, dict):
        meta = response.get("usage_metadata") or response.get("usage")
        if isinstance(meta, dict):
            total = meta.get("total_token_count") or meta.get("total_tokens")
            if isinstance(total, int) and total >= 0:
                return total
    return None


@dataclass(frozen=True)
class BucketLimits:
    max_rpm: int
    max_tpm: int
    max_rpd: int
    min_interval_seconds: float = 0.0

    def __post_init__(self) -> None:
        if self.max_rpm < 1 or self.max_tpm < 1 or self.max_rpd < 1:
            raise ValueError("Rate limits must be positive integers")
        if self.min_interval_seconds < 0:
            raise ValueError("min_interval_seconds must be non-negative")


@dataclass
class _BucketState:
    calls: deque[float] = field(default_factory=deque)
    tokens: deque[list[Any]] = field(default_factory=deque)  # [ts, token_count]
    rpd_count: int = 0


class RagasRateLimiter:
    """Pre-dispatch RPM/TPM/PT-RPD limiter separating LLM and embedding quotas."""

    def __init__(
        self,
        *,
        llm_limits: BucketLimits | None = None,
        embedding_limits: BucketLimits | None = None,
        state_path: Path | None = None,
        now_fn: Callable[[], float] | None = None,
        sleep_fn: Callable[[float], None] | None = None,
        on_wait: Callable[[str, float], None] | None = None,
    ) -> None:
        self.llm_limits = llm_limits or BucketLimits(max_rpm=12, max_tpm=220_000, max_rpd=480, min_interval_seconds=5.0)
        self.embedding_limits = embedding_limits or BucketLimits(max_rpm=80, max_tpm=25_000, max_rpd=900, min_interval_seconds=0.0)
        self._state_path = state_path
        self._now = now_fn or time.monotonic
        self._wall_now = time.time
        self._sleep = sleep_fn or time.sleep
        self._on_wait = on_wait
        self._lock = threading.Lock()
        self._day_key = pacific_day_key(self._wall_now())
        self._buckets: dict[str, _BucketState] = {"llm": _BucketState(), "embedding": _BucketState()}
        self.last_pause_error: RagasRateLimitPauseError | None = None
        self._load_rpd_state()

    def _limits_for(self, bucket: str) -> BucketLimits:
        if bucket == "llm":
            return self.llm_limits
        if bucket == "embedding":
            return self.embedding_limits
        raise ValueError(f"Unknown quota bucket: {bucket!r}")

    def _roll_day_if_needed(self) -> None:
        current_day = pacific_day_key(self._wall_now())
        if current_day != self._day_key:
            self._day_key = current_day
            self._buckets["llm"].rpd_count = 0
            self._buckets["embedding"].rpd_count = 0

    def _load_rpd_state(self) -> None:
        if self._state_path is None or not self._state_path.exists():
            return
        try:
            raw = json.loads(self._state_path.read_text(encoding="utf-8"))
        except Exception:
            return
        if not isinstance(raw, dict) or raw.get("dayKey") != self._day_key:
            return
        llm_n = raw.get("llmCount")
        emb_n = raw.get("embeddingCount")
        if isinstance(llm_n, int) and llm_n >= 0:
            self._buckets["llm"].rpd_count = llm_n
        if isinstance(emb_n, int) and emb_n >= 0:
            self._buckets["embedding"].rpd_count = emb_n

    def _save_rpd_state(self) -> None:
        if self._state_path is None:
            return
        self._state_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._state_path.with_suffix(self._state_path.suffix + f".tmp.{os.getpid()}")
        payload = {
            "dayKey": self._day_key,
            "llmCount": self._buckets["llm"].rpd_count,
            "embeddingCount": self._buckets["embedding"].rpd_count,
        }
        tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, self._state_path)

    def _prune(self, st: _BucketState, now_s: float) -> None:
        cutoff = now_s - WINDOW_SECONDS
        while st.calls and st.calls[0] <= cutoff:
            st.calls.popleft()
        while st.tokens and st.tokens[0][0] <= cutoff:
            st.tokens.popleft()

    def _compute_wait_and_reserve(self, bucket: str, est_tokens: int) -> tuple[float, list[Any] | None]:
        limits = self._limits_for(bucket)
        if est_tokens > limits.max_tpm:
            err = RagasRateLimitPauseError(
                f"{bucket}-tpm-limit",
                f"Estimated {est_tokens} tokens exceeds single-minute ceiling {limits.max_tpm} for {bucket}.",
            )
            self.last_pause_error = err
            raise err

        with self._lock:
            self._roll_day_if_needed()
            st = self._buckets[bucket]
            now_s = self._now()
            self._prune(st, now_s)

            if st.rpd_count >= limits.max_rpd:
                err = RagasRateLimitPauseError(
                    f"{bucket}-rpd-exhausted",
                    f"Daily quota reached ({st.rpd_count}/{limits.max_rpd} RPD for {bucket}, PT day {self._day_key}).",
                )
                self.last_pause_error = err
                raise err

            wait_rpm = 0.0
            if len(st.calls) >= limits.max_rpm:
                wait_rpm = max(0.0, st.calls[0] + WINDOW_SECONDS - now_s)

            wait_tpm = 0.0
            used_tokens = sum(int(item[1]) for item in st.tokens)
            if used_tokens + est_tokens > limits.max_tpm:
                excess = used_tokens + est_tokens - limits.max_tpm
                freed = 0
                for ts, tok in st.tokens:
                    freed += int(tok)
                    if freed >= excess:
                        wait_tpm = max(0.0, float(ts) + WINDOW_SECONDS - now_s)
                        break

            wait_interval = 0.0
            if limits.min_interval_seconds > 0.0 and st.calls:
                wait_interval = max(0.0, st.calls[-1] + limits.min_interval_seconds - now_s)

            wait_s = max(wait_rpm, wait_tpm, wait_interval)
            if wait_s > 0.0:
                return wait_s, None

            st.calls.append(now_s)
            tok_entry: list[Any] = [now_s, est_tokens]
            st.tokens.append(tok_entry)
            st.rpd_count += 1
            self._save_rpd_state()
            return 0.0, tok_entry

    def acquire_sync(self, bucket: str, est_tokens: int) -> list[Any]:
        """Wait until bucket allows dispatch, then record reservation atomically."""
        while True:
            wait_s, tok_entry = self._compute_wait_and_reserve(bucket, est_tokens)
            if tok_entry is not None:
                return tok_entry
            if self._on_wait:
                self._on_wait(bucket, wait_s)
            self._sleep(max(0.01, wait_s))

    async def acquire_async(self, bucket: str, est_tokens: int) -> list[Any]:
        """Async equivalent of acquire_sync that yields cleanly via asyncio.sleep."""
        while True:
            wait_s, tok_entry = self._compute_wait_and_reserve(bucket, est_tokens)
            if tok_entry is not None:
                return tok_entry
            if self._on_wait:
                self._on_wait(bucket, wait_s)
            await asyncio.sleep(max(0.01, wait_s))

    def reconcile_tokens(self, tok_entry: list[Any], actual_tokens: int | None) -> None:
        """Replace initial estimate with actual usage tokens returned by provider."""
        if actual_tokens is None or actual_tokens < 0:
            return
        with self._lock:
            tok_entry[1] = actual_tokens

    def snapshot(self) -> dict[str, Any]:
        """Return non-mutating snapshot of current RPM, TPM, and PT-RPD counters."""
        with self._lock:
            self._roll_day_if_needed()
            now_s = self._now()
            llm = self._buckets["llm"]
            emb = self._buckets["embedding"]
            self._prune(llm, now_s)
            self._prune(emb, now_s)
            return {
                "dayKey": self._day_key,
                "llm": {
                    "callsLastMinute": len(llm.calls),
                    "tokensLastMinute": sum(int(x[1]) for x in llm.tokens),
                    "callsToday": llm.rpd_count,
                },
                "embedding": {
                    "callsLastMinute": len(emb.calls),
                    "tokensLastMinute": sum(int(x[1]) for x in emb.tokens),
                    "callsToday": emb.rpd_count,
                },
            }


def wrap_google_client(client: Any, limiter: RagasRateLimiter, api_key: str = "") -> Any:
    """Wrap google.genai.Client sync & async generate_content / embed_content with limiter."""
    if getattr(client, "_ragas_rate_limited", False):
        return client

    def wrap_sync(orig_fn: Any, bucket: str, is_embedding: bool) -> Any:
        def wrapped(*args: Any, **kwargs: Any) -> Any:
            est = estimate_tokens(args, kwargs, is_embedding=is_embedding)
            tok_entry = limiter.acquire_sync(bucket, est)
            try:
                resp = orig_fn(*args, **kwargs)
            except BaseException as exc:
                pause = extract_rate_limit_pause(exc)
                if pause is not None:
                    err = RagasRateLimitPauseError(pause.reason, redact_text(pause.detail, api_key))
                    limiter.last_pause_error = err
                    raise err from exc
                raise
            limiter.reconcile_tokens(tok_entry, extract_actual_tokens(resp))
            return resp

        return wrapped

    def wrap_async(orig_fn: Any, bucket: str, is_embedding: bool) -> Any:
        async def wrapped(*args: Any, **kwargs: Any) -> Any:
            est = estimate_tokens(args, kwargs, is_embedding=is_embedding)
            tok_entry = await limiter.acquire_async(bucket, est)
            try:
                resp = await orig_fn(*args, **kwargs)
            except BaseException as exc:
                pause = extract_rate_limit_pause(exc)
                if pause is not None:
                    err = RagasRateLimitPauseError(pause.reason, redact_text(pause.detail, api_key))
                    limiter.last_pause_error = err
                    raise err from exc
                raise
            limiter.reconcile_tokens(tok_entry, extract_actual_tokens(resp))
            return resp

        return wrapped

    models = getattr(client, "models", None)
    if models is not None:
        if hasattr(models, "generate_content"):
            models.generate_content = wrap_sync(models.generate_content, "llm", False)
        if hasattr(models, "embed_content"):
            models.embed_content = wrap_sync(models.embed_content, "embedding", True)

    aio = getattr(client, "aio", None)
    aio_models = getattr(aio, "models", None) if aio is not None else None
    if aio_models is not None:
        if hasattr(aio_models, "generate_content"):
            aio_models.generate_content = wrap_async(aio_models.generate_content, "llm", False)
        if hasattr(aio_models, "embed_content"):
            aio_models.embed_content = wrap_async(aio_models.embed_content, "embedding", True)

    setattr(client, "_ragas_rate_limited", True)
    return client


def wrap_openai_client(client: Any, limiter: RagasRateLimiter, api_key: str = "") -> Any:
    """Wrap AsyncOpenAI chat.completions.create and embeddings.create with limiter."""
    if getattr(client, "_ragas_rate_limited", False):
        return client

    def wrap_async(orig_fn: Any, bucket: str, is_embedding: bool) -> Any:
        async def wrapped(*args: Any, **kwargs: Any) -> Any:
            est = estimate_tokens(args, kwargs, is_embedding=is_embedding)
            tok_entry = await limiter.acquire_async(bucket, est)
            try:
                resp = await orig_fn(*args, **kwargs)
            except BaseException as exc:
                pause = extract_rate_limit_pause(exc)
                if pause is not None:
                    err = RagasRateLimitPauseError(pause.reason, redact_text(pause.detail, api_key))
                    limiter.last_pause_error = err
                    raise err from exc
                raise
            limiter.reconcile_tokens(tok_entry, extract_actual_tokens(resp))
            return resp

        return wrapped

    chat = getattr(client, "chat", None)
    completions = getattr(chat, "completions", None) if chat is not None else None
    if completions is not None and hasattr(completions, "create"):
        completions.create = wrap_async(completions.create, "llm", False)

    embeddings = getattr(client, "embeddings", None)
    if embeddings is not None and hasattr(embeddings, "create"):
        embeddings.create = wrap_async(embeddings.create, "embedding", True)

    setattr(client, "_ragas_rate_limited", True)
    return client
