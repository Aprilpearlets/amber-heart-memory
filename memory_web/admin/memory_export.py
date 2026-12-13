"""Read the current space as a human-readable Markdown download."""

from html import escape
import re
from urllib.parse import quote
from zoneinfo import ZoneInfo

import anyio
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from memory_core.imports.import_formats import MEMORY_EXPORT_MARKERS, UNDATED_MEMORY
from memory_core.storage.db import connect
from memory_core.storage.schema import CONVERSATION_VERSION, DIARY_VERSION
from memory_core.storage.space import read_policy


def rows(connection, name, query, params):
    with connection.cursor(name=name) as cursor:
        cursor.itersize = 64
        cursor.execute(query, params)
        yield from cursor


def inline(text):
    return escape(" ".join(text.split()))


def quoted(text):
    # Quoting keeps embedded headings, code fences and marker comments in the body.
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    return "\n".join(f"> {line}" if line else ">" for line in text.split("\n"))


def markdown(dsn, space, version, policy, now, zone):
    people = {role: inline(person["name"]) for role, person in policy["participants"].items()}
    day = now.astimezone(zone).date()
    yield f"# {people['assistant']}的记忆 · {day}\n\n"
    yield (
        "用于导入另一个琥珀之心时，直接上传整个文件，选择「自己整理的记忆」，"
        "会自动只读取记忆卡部分。确认导入后会重新抽卡并产生模型费用，"
        "结果不会和原来一模一样。\n\n"
    )
    for title, key in (("人设", "persona"), ("核心记忆", "core_memory")):
        value = policy.get(key, "")
        yield f"# {title}\n\n{quoted(value) if value.strip() else '暂无'}\n\n"

    with connect(dsn) as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        start, end = MEMORY_EXPORT_MARKERS
        yield f"# 记忆卡\n\n{start}\n"
        has_cards = False
        for card in rows(connection, "export_cards",
                """SELECT title, content, source_date, archived_at FROM memory_core.memory_items
                WHERE bot_id=%s ORDER BY NULLIF(source_date, '') NULLS LAST, id""", (space,)):
            has_cards = True
            yield f"\n## {card['source_date'] or UNDATED_MEMORY}\n\n"
            if title := inline(card["title"] or ""):
                yield f"### {title}\n\n"
            if card["archived_at"]:
                yield "**已归档**\n\n"
            body = card["content"]
            yield f"{quoted(body) if body.strip() else '暂无'}\n\n"
        yield f"{end}\n\n"
        if not has_cards:
            yield "暂无\n\n"

        yield "# 日记\n\n"
        has_diaries = False
        if version >= DIARY_VERSION:
            for diary in rows(connection, "export_diaries",
                    """SELECT business_date, content FROM memory_core.conversation_diaries
                    WHERE bot_id=%s ORDER BY business_date""", (space,)):
                has_diaries = True
                yield f"## {diary['business_date']}\n\n{quoted(diary['content'])}\n\n"
        if not has_diaries:
            yield "暂无\n\n"

        retention = policy.get("conversation_retention_days", 30)
        scope = f"只包含最近 {retention} 天" if retention is not None else "全部保留记录"
        yield f"# 聊天原话（{scope}）\n\n"
        last_day = None
        if version >= CONVERSATION_VERSION:
            for message in rows(connection, "export_messages",
                    """SELECT m.role, m.content_parts, m.occurred_at::timestamptz AS occurred_at
                    FROM memory_core.conversation_turns t
                    JOIN memory_core.conversation_messages m ON m.bot_id=t.bot_id AND m.turn_id=t.id
                    WHERE t.bot_id=%s AND t.history_state='current' AND t.content_deleted_at IS NULL
                    AND m.content_deleted_at IS NULL
                    AND t.created_at::timestamptz > COALESCE(
                        %s::timestamptz - make_interval(days=>%s), '-infinity'::timestamptz)
                    ORDER BY occurred_at, t.position_id, m.event_index""", (space, now, retention)):
                body = "".join(part["text"] for part in message["content_parts"] if part["type"] == "text")
                if not body.strip():
                    continue
                local = message["occurred_at"].astimezone(zone)
                if local.date() != last_day:
                    last_day = local.date()
                    yield f"## {last_day}\n\n"
                yield f"**{local:%H:%M:%S} · {people[message['role']]}**\n\n{quoted(body)}\n\n"
        if last_day is None:
            yield "暂无\n"


class MarkdownDownload(StreamingResponse):
    def __init__(self, chunks, filename, day):
        self.chunks = chunks
        super().__init__(chunks, media_type="text/markdown", headers={
            "Content-Disposition": f'attachment; filename="amber-heart-{day}.md"; filename*=UTF-8\'\'{quote(filename, safe="")}',
            "Cache-Control": "no-store",
        })

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            # Release the read transaction and database slot even on disconnect.
            with anyio.CancelScope(shield=True):
                await run_in_threadpool(self.chunks.close)


def download_memory(dsn, space, version, now, timezone_name):
    with connect(dsn) as connection:
        policy = read_policy(connection, space)
    zone = ZoneInfo(timezone_name)
    day = now.astimezone(zone).date()
    name = policy["participants"]["assistant"]["name"]
    name = re.sub(r'[\x00-\x1f\x7f<>:"/\\|?*]', "_", name)[:50].strip(" .") or "记忆空间"
    return MarkdownDownload(markdown(dsn, space, version, policy, now, zone), f"琥珀之心-{name}-{day}.md", day)
