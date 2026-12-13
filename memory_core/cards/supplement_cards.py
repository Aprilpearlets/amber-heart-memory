"""Prepare one normal draft extraction per business day selected in the records page."""

from collections import defaultdict
from datetime import datetime, timedelta

from ..conversations.conversation_material import extraction_segments, segment_id
from ..conversations.conversations import ConversationConflict, ConversationStore
from ..storage.db import connect
from ..storage.space import RevisionConflict, read_policy
from .review import ReviewStore


def supplement_cutoff(now, retention_days):
    return now - timedelta(days=retention_days) if retention_days is not None else None


def supplementable(turn, cutoff):
    return (
        turn['content_deleted_at'] is None
        and turn['generation_state'] in ('complete', 'failed', 'incomplete')
        and (cutoff is None or datetime.fromisoformat(turn['created_at']) > cutoff)
    )


class SupplementCardStore(ConversationStore):
    def _batch(self, connection, batch_id):
        return connection.execute(
            """SELECT e.id,e.status,e.error_code,e.skipped_reason,s.deleted_at,s.supplement,
                     (SELECT p.error_code FROM memory_core.pending_memories p
                      WHERE p.bot_id=e.bot_id AND p.extraction_id=e.id AND p.status='structure_failed'
                      ORDER BY p.id LIMIT 1) AS structure_error
            FROM memory_core.source_materials s
            JOIN memory_core.material_extractions e ON e.material_id=s.id AND e.bot_id=s.bot_id
            WHERE s.bot_id=%s AND s.supplement IS NOT NULL AND s.supplement->>'batch_id'=%s
            ORDER BY s.business_date""", (self.space_id, batch_id),
        ).fetchall()

    def batch(self, batch_id):
        with connect(self.dsn) as connection:
            return self._batch(connection, batch_id)

    def record_failure(self, extraction_id, code):
        with connect(self.dsn) as connection:
            connection.execute(
                """UPDATE memory_core.material_extractions SET error_code=%s
                WHERE bot_id=%s AND id=%s AND status<>'complete'""",
                (code, self.space_id, extraction_id),
            )

    def prepare(self, batch_id, turn_ids, *, now):
        workflow = ReviewStore(self.dsn, self.space_id)
        with connect(self.dsn) as connection:
            policy = read_policy(connection, self.space_id)
            self._lock(connection)
            previous = self._batch(connection, batch_id)
            checked_ids = set(turn_ids)
            if previous:
                saved = {i for row in previous for i in row['supplement']['turn_ids']}
                if saved != checked_ids:
                    raise RevisionConflict('这次补记对应的轮次已改变，请重新勾选')
                checked_ids = {i for row in previous if row['status'] != 'complete' for i in row['supplement']['turn_ids']}
                if not checked_ids:
                    return previous

            chosen = connection.execute(
                """SELECT id,business_date,created_at,generation_state,content_deleted_at
                FROM memory_core.conversation_turns
                WHERE bot_id=%s AND id=ANY(%s) AND history_state='current'""",
                (self.space_id, list(checked_ids)),
            ).fetchall()
            cutoff = supplement_cutoff(now, policy['conversation_retention_days'])
            if len(chosen) != len(checked_ids) or any(not supplementable(turn, cutoff) for turn in chosen):
                raise ConversationConflict('所选轮次的原文已删除、已过期、已被替换或仍在生成，请重新勾选',
                                           'supplement_turn_unavailable')
            if previous:
                connection.execute(
                    """UPDATE memory_core.material_extractions SET error_code=NULL
                    WHERE bot_id=%s AND id=ANY(%s) AND status<>'complete'""",
                    (self.space_id, [row['id'] for row in previous]),
                )
                return previous

            chosen_by_day = defaultdict(set)
            for turn in chosen:
                chosen_by_day[turn['business_date']].add(turn['id'])
            message_ids = connection.execute(
                """SELECT id,turn_id FROM memory_core.conversation_messages
                WHERE bot_id=%s AND turn_id=ANY(%s) AND content_deleted_at IS NULL""",
                (self.space_id, list(turn_ids)),
            ).fetchall()
            picked = {segment_id(row['id']): row['turn_id'] for row in message_ids}
            opaque_id = ':'.join(batch_id[i:i + 8] for i in range(0, len(batch_id), 8))
            for day, chosen_ids in sorted(chosen_by_day.items()):
                turns = connection.execute(
                    """SELECT * FROM memory_core.conversation_turns
                    WHERE bot_id=%s AND business_date=%s AND history_state='current'
                    AND content_deleted_at IS NULL ORDER BY position_id""",
                    (self.space_id, day),
                ).fetchall()
                turns = [turn for turn in turns if supplementable(turn, cutoff)]
                segments, days, _ = extraction_segments(connection, self.space_id, turns, self.settings)
                ids = [s['segment_id'] for s in segments if picked.get(s['segment_id']) in chosen_ids]
                if {picked[sid] for sid in ids} != chosen_ids:
                    raise ConversationConflict('所选轮次没有可供整理的原文，请重新勾选', 'supplement_turn_unavailable')
                source_key = f'supplement:{opaque_id}:{day}'
                workflow.submit(
                    source_key, f'request:{source_key}', segments,
                    business_date=day, message_business_dates=days, connection=connection,
                    supplement=dict(batch_id=batch_id, turn_ids=sorted(chosen_ids), segment_ids=ids),
                )
            return self._batch(connection, batch_id)
