"""Low-resource Vietnamese display translator for UC-02 campaign JSON + HTML reports."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any, Callable

from ragas_rate_limiter import (
    BucketLimits,
    RagasRateLimiter,
    RagasRateLimitPauseError,
    extract_rate_limit_pause,
    format_clear_error,
    redact_text,
    wrap_google_client,
)
from ragas_schema import write_json_atomic

DISPLAY_VI_VERSION = "question-campaign-display-vi/1"
TRANSLATION_CACHE_VERSION = "question-vi-cache/1"
DEFAULT_TRANSLATE_MODEL = "gemini-3.5-flash-lite"


def _text_digest(text: str) -> str:
    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


def collect_translatable_strings(campaign: dict[str, Any]) -> list[str]:
    """Collect deduplicated non-empty display strings without touching grading data."""
    if (
        not isinstance(campaign, dict)
        or campaign.get("schemaVersion") != "question-live-campaign/1"
    ):
        raise ValueError(
            f"Unsupported campaign schemaVersion: {campaign.get('schemaVersion')!r}"
        )
    seen: set[str] = set()
    ordered: list[str] = []

    def add(raw: Any) -> None:
        if not isinstance(raw, str):
            return
        val = raw.strip()
        if not val or val in seen:
            return
        seen.add(val)
        ordered.append(val)

    for entry in campaign.get("entries") or []:
        if not isinstance(entry, dict):
            continue
        for q in entry.get("questions") or []:
            add(q)
        for fact in entry.get("expectedFacts") or []:
            add(fact)
        for unc in entry.get("acceptableUncertainty") or []:
            add(unc)
        add(entry.get("sanitizedAnswer"))
        for claim in entry.get("claims") or []:
            if isinstance(claim, dict):
                add(claim.get("text"))
        for target in entry.get("adjudicationTargets") or []:
            if not isinstance(target, dict):
                continue
            add(target.get("question"))
            add(target.get("sanitizedAnswer"))
            for claim in target.get("claims") or []:
                if isinstance(claim, dict):
                    add(claim.get("text"))
    return ordered


def load_translation_cache(cache_path: Path | None) -> dict[str, str]:
    """Load persisted SHA-256 -> Vietnamese translation map."""
    if cache_path is None or not cache_path.exists():
        return {}
    raw = json.loads(cache_path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        return {}
    items = raw.get("items")
    if isinstance(items, dict):
        return {
            str(k): str(v)
            for k, v in items.items()
            if isinstance(k, str) and isinstance(v, str) and v.strip()
        }
    return {}


def save_translation_cache(cache_path: Path | None, cache: dict[str, str]) -> None:
    if cache_path is None:
        return
    write_json_atomic(
        cache_path, {"schemaVersion": TRANSLATION_CACHE_VERSION, "items": cache}
    )


def resolve_translator_api_key(environ: dict[str, str] | None = None) -> str:
    env = os.environ if environ is None else environ
    key = (env.get("RAGAS_EVALUATOR_API_KEY") or "").strip()
    if not key:
        raise RuntimeError(
            "RAGAS_EVALUATOR_API_KEY is required for Vietnamese report translation "
            "(GEMINI_API_KEY and GOOGLE_API_KEY are intentionally ignored)."
        )
    return key


def create_gemini_batch_translator(
    api_key: str,
    model: str,
    limiter: RagasRateLimiter,
) -> Callable[[list[str]], list[str]]:
    """Build a rate-limited JSON-mode Gemini translator for batches of UI texts."""
    import google.genai as genai
    from google.genai import types

    client = wrap_google_client(genai.Client(api_key=api_key), limiter, api_key)

    def translate_batch(batch: list[str]) -> list[str]:
        prompt = (
            "Dich chinh xac sang tieng Viet tu nhien cac chuoi van ban danh gia ma nguon sau. "
            "Giu nguyen ten ham, ten bien, ten lop, duong dan tap tin, so dong va thuat ngu ky thuat trong backtick. "
            "Tra ve JSON object voi dung mot khoa `translations` la mang chuoi co cung do dai va thu tu dau vao.\n\n"
            + json.dumps({"texts": batch}, ensure_ascii=False)
        )
        cfg = types.GenerateContentConfig(
            temperature=0.0,
            response_mime_type="application/json",
            thinking_config=types.ThinkingConfig(thinking_level="MINIMAL"),
        )
        try:
            resp = client.models.generate_content(
                model=model, contents=prompt, config=cfg
            )
        except BaseException as exc:
            pause = extract_rate_limit_pause(exc) or limiter.last_pause_error
            if pause is not None:
                raise pause from exc
            raise
        raw_text = getattr(resp, "text", None) or ""
        parsed = json.loads(raw_text)
        items = parsed.get("translations") if isinstance(parsed, dict) else None
        if not isinstance(items, list) or len(items) != len(batch):
            raise ValueError(
                f"Translator returned invalid batch length: expected {len(batch)}"
            )
        return [
            redact_text(str(item), api_key) or orig for orig, item in zip(batch, items)
        ]

    return translate_batch


def translate_campaign_strings(
    campaign: dict[str, Any],
    *,
    translator_fn: Callable[[list[str]], list[str]] | None,
    cache_path: Path | None = None,
    batch_size: int = 20,
    model: str = DEFAULT_TRANSLATE_MODEL,
    dry_run: bool = False,
    progress_cb: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Translate deduplicated display strings with disk cache & safe pause on 429/RPD."""
    unique_texts = collect_translatable_strings(campaign)
    cache = load_translation_cache(cache_path)
    translations: dict[str, str] = {}
    pending: list[str] = []

    for text in unique_texts:
        digest = _text_digest(text)
        cached = cache.get(digest)
        if cached:
            translations[text] = cached
        else:
            pending.append(text)

    if progress_cb:
        progress_cb(
            f"[translate-vi] Tong={len(unique_texts)} chuoi duy nhat; cache={len(translations)}; can dich={len(pending)}"
        )

    pause_reason: str | None = None
    if dry_run:
        # Offline check: retain cached translations and preserve identity text only in dry-run check mode
        pass
    elif pending:
        assert translator_fn is not None
        step = max(1, min(30, batch_size))
        total_batches = (len(pending) + step - 1) // step
        for idx in range(total_batches):
            chunk = pending[idx * step : (idx + 1) * step]
            try:
                translated_chunk = translator_fn(chunk)
                for orig, vi_text in zip(chunk, translated_chunk):
                    cleaned = redact_text(vi_text) or orig
                    cache[_text_digest(orig)] = cleaned
                    translations[orig] = cleaned
                save_translation_cache(cache_path, cache)
                if progress_cb:
                    progress_cb(
                        f"[translate-vi] Batch {idx + 1}/{total_batches}: +{len(chunk)} chuoi"
                    )
            except RagasRateLimitPauseError as pause_exc:
                pause_reason = pause_exc.reason
                save_translation_cache(cache_path, cache)
                if progress_cb:
                    progress_cb(
                        f"[translate-vi] TAM DUNG ({pause_reason}): {pause_exc.detail}"
                    )
                break

    return {
        "schemaVersion": DISPLAY_VI_VERSION,
        "role": "display-only",
        "affectsGrading": False,
        "status": "paused" if pause_reason else "completed",
        "pauseReason": pause_reason,
        "experimentId": str(campaign["experimentId"]),
        "bindingDigest": str(campaign["bindingDigest"]),
        "translator": {
            "provider": "google",
            "model": model if not dry_run else "dry-run",
        },
        "stats": {
            "uniqueStrings": len(unique_texts),
            "translatedCount": len(translations),
            "cachedHits": len(unique_texts) - len(pending),
            "remainingCount": (
                max(0, len(unique_texts) - len(translations))
                if not dry_run
                else len(pending)
            ),
        },
        "translations": translations,
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Translate UC-02 campaign display texts to Vietnamese cleanly."
    )
    parser.add_argument(
        "--campaign", required=True, help="Path to campaign-report.json"
    )
    parser.add_argument(
        "--out", required=True, help="Output path for campaign-display-vi.json"
    )
    parser.add_argument(
        "--cache", default=None, help="Persistent SHA-256 translation cache path"
    )
    parser.add_argument(
        "--rate-limit-state", default=None, help="Persistent PT-day RPD state path"
    )
    parser.add_argument(
        "--model", default=DEFAULT_TRANSLATE_MODEL, help="Gemini translation model"
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=20,
        help="Unique strings per API call (default: 20)",
    )
    parser.add_argument("--llm-max-rpm", type=int, default=12)
    parser.add_argument("--llm-max-tpm", type=int, default=220_000)
    parser.add_argument("--llm-max-rpd", type=int, default=480)
    parser.add_argument("--llm-min-interval", type=float, default=5.0)
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Count unique/cached strings without API calls",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    campaign = json.loads(Path(args.campaign).read_text(encoding="utf-8"))
    out_path = Path(args.out)
    cache_path = Path(args.cache) if args.cache else out_path.with_suffix(".cache.json")

    if args.dry_run:
        payload = translate_campaign_strings(
            campaign,
            translator_fn=None,
            cache_path=cache_path,
            batch_size=args.batch_size,
            model=args.model,
            dry_run=True,
            progress_cb=lambda m: print(m, flush=True),
        )
        write_json_atomic(out_path, payload)
        return 0

    api_key = resolve_translator_api_key()
    rate_state_path = (
        Path(args.rate_limit_state)
        if args.rate_limit_state
        else out_path.with_suffix(".rate-limit.json")
    )
    limiter = RagasRateLimiter(
        llm_limits=BucketLimits(
            args.llm_max_rpm,
            args.llm_max_tpm,
            args.llm_max_rpd,
            min_interval_seconds=args.llm_min_interval,
        ),
        state_path=rate_state_path,
        on_wait=lambda b, w: print(f"[rate-limiter] {b}: cho {w:.1f}s...", flush=True),
    )
    translator_fn = create_gemini_batch_translator(api_key, args.model, limiter)
    payload = translate_campaign_strings(
        campaign,
        translator_fn=translator_fn,
        cache_path=cache_path,
        batch_size=args.batch_size,
        model=args.model,
        dry_run=False,
        progress_cb=lambda m: print(m, flush=True),
    )
    write_json_atomic(out_path, payload)
    if payload.get("status") == "paused":
        print(
            f"TAM DUNG DICH TIENG VIET ({payload.get('pauseReason')}). Chay lai voi cung `--cache \"{cache_path}\"` de dich tiep.",
            file=sys.stderr,
        )
        return 2
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001
        api_key = os.environ.get("RAGAS_EVALUATOR_API_KEY", "")
        print(f"ERROR: {format_clear_error(exc, api_key)}", file=sys.stderr)
        raise SystemExit(1)
