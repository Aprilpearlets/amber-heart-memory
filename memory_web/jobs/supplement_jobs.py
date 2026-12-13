"""Start an explicit supplement immediately and reuse saved work on retry."""

import asyncio
import logging

from starlette.concurrency import run_in_threadpool

from memory_core.cards.drafts import MaterialExpired, StructureInProgress
from memory_core.cards.review import ReviewStore
from memory_core.cards.supplement_cards import SupplementCardStore
from memory_core.storage.space import RevisionConflict


LOG = logging.getLogger('memory_web.supplements')
REASONS = {
    'expired': '原文已删除或过期',
    'configuration': '整理期间设置有改动',
    'format': '模型返回的卡片或证据格式不正确',
    'credentials': '模型结果包含无法收录的凭证内容',
    'timeout': '记忆卡模型没有及时返回',
    'rate_limited': '记忆卡模型暂时限流',
    'provider': '记忆卡模型调用失败',
    'unknown': '补记暂未完成',
    'busy': '有草稿仍在整理，稍后可以重试',
}


def result(batch_id, rows):
    skipped_reasons = [row['skipped_reason'] for row in rows if row['status'] == 'complete' and row['skipped_reason']]
    reasons = list(dict.fromkeys(skipped_reasons))
    if all(row['status'] == 'complete' for row in rows):
        return dict(batch_id=batch_id, status='complete', has_cards=len(skipped_reasons) < len(rows),
                    skipped_reasons=reasons)
    unfinished = next(row for row in rows if row['status'] != 'complete')
    code = ('expired' if unfinished['deleted_at'] else
            (unfinished['error_code'] or unfinished['structure_error'] or '').rsplit(':', 1)[-1])
    return dict(batch_id=batch_id, status='failed', reason=REASONS.get(code, '补记中断，可以重试'),
                skipped_reasons=reasons)


class SupplementJobs:
    def __init__(self, settings, model, clock):
        self.settings, self.model, self.clock = settings, model, clock
        self.tasks = {}
        self.starting = asyncio.Lock()

    async def start(self, space, batch_id, turn_ids):
        chosen = frozenset(turn_ids)
        async with self.starting:
            for (active_space, active_id), (active_turns, _) in self.tasks.items():
                if active_space != space:
                    continue
                if active_turns == chosen:
                    return dict(batch_id=active_id, status='running')
                if active_id == batch_id:
                    raise RevisionConflict('这次补记对应的轮次已改变，请重新勾选')
            store = await run_in_threadpool(SupplementCardStore, self.settings.dsn, space)
            rows = await run_in_threadpool(store.prepare, batch_id, chosen, now=self.clock())
            if all(row['status'] == 'complete' for row in rows):
                return result(batch_id, rows)
            key = (space, batch_id)
            self.tasks[key] = (chosen, asyncio.create_task(self._run(key, store, rows)))
        return dict(batch_id=batch_id, status='running')

    async def status(self, space, batch_id):
        if (space, batch_id) in self.tasks:
            return dict(batch_id=batch_id, status='running')
        store = await run_in_threadpool(SupplementCardStore, self.settings.dsn, space)
        rows = await run_in_threadpool(store.batch, batch_id)
        return result(batch_id, rows) if rows else None

    async def _run(self, key, store, rows):
        space, batch_id = key
        try:
            workflow = await run_in_threadpool(ReviewStore, self.settings.dsn, space)
            for row in rows:
                if row['status'] == 'complete':
                    continue
                extraction_id = row['id']

                def record(event):
                    if event['state'] == 'failed':
                        LOG.warning('supplement_model_failed space=%s batch=%s extraction=%s stage=%s code=%s',
                                    space, batch_id, extraction_id, event['stage'], event['code'])

                try:
                    await run_in_threadpool(
                        workflow.extract, extraction_id, selector=self.model.stage('selection', record),
                        structurer=self.model.stage('structure', record), clock=self.clock,
                        model_timeout=self.settings.extraction_timeout_seconds,
                    )
                except (MaterialExpired, StructureInProgress, RevisionConflict) as exc:
                    code = ('expired' if isinstance(exc, MaterialExpired) else
                            'busy' if isinstance(exc, StructureInProgress) else 'configuration')
                    await run_in_threadpool(store.record_failure, extraction_id, code)
                except Exception:
                    LOG.error('supplement_failed space=%s batch=%s extraction=%s', space, batch_id, extraction_id)
                    await run_in_threadpool(store.record_failure, extraction_id, 'unknown')
        except Exception as exc:
            LOG.error('supplement_job_failed space=%s batch=%s type=%s', space, batch_id, type(exc).__name__)
        finally:
            self.tasks.pop(key, None)

    async def stop(self):
        await asyncio.gather(*(task for _, task in self.tasks.values()))
