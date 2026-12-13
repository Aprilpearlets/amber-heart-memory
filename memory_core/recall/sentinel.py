"""Prepare a search query from the last two original dialogue turns."""

import asyncio
from datetime import datetime
import json
from pathlib import Path
import re
from time import monotonic
from unicodedata import category
from urllib.parse import urlsplit

import anyio
import httpx

from ..cards.keyword_index import normalize_token
from ..models.http_transport import ModelCallError, is_content_filter


TIMEOUT_SECONDS = 8.0
PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "recall_sentinel.md"
EMOJI = re.compile(
    r"[0-9#*]\ufe0f?\u20e3|[\U0001f000-\U0001faff\u2194-\u21aa\u2300-\u23ff"
    r"\u25aa-\u27bf\u2934\u2935\u2b05-\u2b55\u3030\u303d\u3297\u3299"
    r"\u00a9\u00ae\u203c\u2049\u2122\u2139\u200d\ufe0e\ufe0f\U000e0020-\U000e007f]"
)
FENCED_JSON = re.compile(r"\A```(?:json)?\s*(.*?)\s*```\Z", re.IGNORECASE | re.DOTALL)
KEYWORD_SEPARATOR = re.compile(r"\s+OR\s+", re.IGNORECASE)
SMALL_TALK = {"嗯", "嗯嗯", "晚安", "嗯晚安", "嗯嗯晚安"}


def _words(text):
    return "".join(c for c in EMOJI.sub("", text)
                   if not (c.isspace() or c in "~～" or category(c).startswith("P"))).casefold()


def _address_only(words, terms):
    # User-defined aliases can overlap. Visit each reachable offset once.
    ends = {0}
    for start in range(len(words)):
        if start in ends:
            ends.update(start + len(term) for term in terms if words.startswith(term, start))
    return bool(words) and len(words) in ends


def _skip_reason(query, policy):
    if not query.strip():
        return "empty"
    words = _words(query)
    if not words:
        return "emoji_or_punctuation"
    names = list(policy["ignored_terms"])
    for participant in policy["participants"].values():
        names.extend([participant["name"], *participant["aliases"]])
    terms = {_words(name) for name in names} - {""}
    if words in SMALL_TALK:
        return "small_talk"
    if terms:
        if _address_only(words, terms):
            return "address_only"
        if any(words.startswith(greeting) and _address_only(words[len(greeting):], terms)
               for greeting in ("晚安", "嗯晚安", "嗯嗯晚安")):
            return "small_talk"
    return None


def _reasoning_options(host, model):
    name = model.rsplit("/", 1)[-1].casefold()
    deepseek_pro = name == "deepseek-v4" or name.startswith("deepseek-v4-pro")
    if host == "openrouter.ai":
        if deepseek_pro:
            return {"reasoning": {"effort": "none"}}
        if name.startswith("gemini-"):
            return {"reasoning": {"effort": "low"}}
    if deepseek_pro:
        if host in ("api.siliconflow.cn", "api.siliconflow.com"):
            return {"enable_thinking": False}
        return {"thinking": {"type": "disabled"}}
    return {}


def _provider_error(error):
    markers = ("content_filter", "content filter", "prohibited_content", "unsafe content", "moderation", "safety")
    text = json.dumps(error).casefold()
    return "content_filtered" if is_content_filter(error) or any(marker in text for marker in markers) else "request_error"


async def _request_rewrite(role, prompt, material, transport):
    host = urlsplit(role.base_url).hostname
    request = {
        "model": role.model,
        "max_tokens": 512,
        "response_format": {"type": "json_object"},
        "stream": True,
        "messages": [
            {"role": "system", "content": prompt},
            {"role": "user", "content": json.dumps(material, ensure_ascii=False)},
        ],
        **_reasoning_options(host, role.model),
    }
    chunks = []
    finish = None
    url = role.base_url.rstrip("/") + "/chat/completions"
    async with httpx.AsyncClient(transport=transport, follow_redirects=False, trust_env=False) as client:
        async with client.stream("POST", url, headers={"Authorization": "Bearer " + role.api_key}, json=request) as response:
            if not response.is_success:
                await response.aread()
                try:
                    detail = response.json()
                except ValueError:
                    detail = {}
                error = _provider_error(detail.get("error") if isinstance(detail, dict) else None)
                raise ModelCallError(error)
            async for line in response.aiter_lines():
                if not line.startswith("data:"):
                    continue
                data = line.removeprefix("data:").strip()
                if data == "[DONE]":
                    break
                event = json.loads(data)
                if event.get("error"):
                    raise ModelCallError(_provider_error(event["error"]))
                # Some compatible providers report a resolved version for model aliases.
                if host == "openrouter.ai" and event.get("model") and event["model"] != role.model:
                    raise ModelCallError("model_mismatch")
                for choice in event.get("choices") or []:
                    finish = choice.get("finish_reason") or finish
                    if piece := (choice.get("delta") or {}).get("content"):
                        chunks.append(piece)
    if finish == "content_filter":
        raise ModelCallError("content_filtered")
    if finish != "stop":
        raise ModelCallError("incomplete_response")
    return "".join(chunks)


def _parse_rewrite(raw, original):
    raw = raw.strip()
    if fenced := FENCED_JSON.fullmatch(raw):
        raw = fenced[1]
    try:
        result = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError("invalid_json") from exc
    if not isinstance(result, dict) or type(result.get("changed")) is not bool:
        raise ValueError("invalid_changed_flag")
    changed = result["changed"]
    query = result.get("query")
    if not isinstance(query, str) or not query.strip():
        raise ValueError("invalid_query")
    if not changed and query != original:
        raise ValueError("unchanged_query_mismatch")
    keywords = result.get("keywords")
    if not isinstance(keywords, list):
        raise ValueError("invalid_keywords_type")
    if len(keywords) > 4 or (changed and not keywords):
        raise ValueError("invalid_keyword_count")
    terms = []
    for word in keywords:
        term = word.strip() if isinstance(word, str) else ""
        if not term or term.casefold() == "or" or KEYWORD_SEPARATOR.search(term):
            raise ValueError("invalid_keyword")
        terms.append(term)
    if not changed:
        return ("unchanged" if terms else "unchanged_no_keywords"), original, terms
    return ("same_query" if query == original else "rewritten"), query, terms


def _name_keywords(names, query, keywords):
    texts = [normalize_token(text) for text in (query, *keywords)]
    candidates = []
    for line in names.splitlines():
        pair = re.split(r"[=＝]", line, maxsplit=1)
        if len(pair) != 2:
            continue
        alias = normalize_token(pair[0])
        if not alias or not any(alias in text for text in texts):
            continue
        for name in re.split(r"[、，,]", pair[1]):
            term = normalize_token(name)
            if term and term != "or" and not KEYWORD_SEPARATOR.search(term):
                candidates.append(name.strip())
    return candidates


async def rewrite_for_recall(query, role, store, source, *, deadline, transport=None):
    """Return the actual search text and any independently usable keyword terms."""
    receipt = {"query": query, "reason": "missing_model", "keywords": [], "elapsed_ms": 0}
    if not role or not role.configured:
        return receipt
    policy = source["policy"]
    if reason := _skip_reason(query, policy):
        return {**receipt, "reason": reason}

    started = monotonic()
    expires = min(started + TIMEOUT_SECONDS, deadline)
    stage = "prompt_unavailable"
    try:
        async with asyncio.timeout(expires - started):
            prompt = PROMPT_PATH.read_text(encoding="utf-8")
            stage = "history_error"
            turn = source["turn"]
            today = datetime.fromisoformat(turn["created_at"])
            history = await anyio.to_thread.run_sync(store.sentinel_history, turn, abandon_on_cancel=True)
            material = {
                "日期": today.date().isoformat(),
                "星期": "星期" + "一二三四五六日"[today.weekday()],
                "参与者": {label: {"名字": participant["name"], "别名": participant["aliases"]}
                          for label, participant in (("用户", policy["participants"]["user"]),
                                                     ("AI", policy["participants"]["assistant"]))},
            }
            if names := policy["recall_sentinel_names"]:
                material["叫法对照"] = names
            material.update({"最近两轮原话": history, "用户当前这句话": query})
            stage = "request_error"
            raw = await _request_rewrite(role, prompt, material, transport)
            stage = "invalid_response"
            try:
                reason, rewrite, keywords = _parse_rewrite(raw, query)
            except ValueError as exc:
                receipt.update(reason=stage, validation_error=str(exc))
            else:
                if monotonic() >= expires:
                    raise TimeoutError
                receipt.update(reason=reason, query=rewrite, keywords=keywords)
                if names and (extra_keywords := _name_keywords(names, rewrite, keywords)):
                    receipt["alias_keywords"] = extra_keywords
    except (TimeoutError, httpx.TimeoutException):
        receipt.update(reason="timeout", query=query, keywords=[])
    except ModelCallError as exc:
        receipt["reason"] = exc.code
    except Exception:
        receipt["reason"] = stage
    receipt["elapsed_ms"] = round((monotonic() - started) * 1000)
    return receipt
