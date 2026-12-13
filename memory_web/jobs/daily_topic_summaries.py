"""Monthly generation only; publication and approval are core transactions."""

import logging

from starlette.concurrency import run_in_threadpool

from memory_core.storage.db import connect
from memory_core.lifecycle.topic_summaries import SummarySourceChanged, TopicSummaryStore
from memory_core.lifecycle.topic_summary_contract import TopicSummaryFormatError, validate_response


LOG = logging.getLogger("memory_web.daily")


class TopicGenerationFailed(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__('主题总结未完成，会保留来源并稍后重试')


class DailyTopicSummaries:
    def __init__(self, settings, models, clock):
        self.settings, self.models, self.clock = settings, models, clock

    async def __call__(self, task, diary_store, tasks, now):
        store = await run_in_threadpool(TopicSummaryStore,self.settings.dsn,task['bot_id'])
        previous = task['result'] or {}
        retry_ids = previous.get('retry_batch_ids', [])
        if retry_ids:
            batches = await run_in_threadpool(store.retry_batches,task['business_date'],retry_ids)
            work = [(dict(topic=dict(id=batch['topic_id'],name=batch['topic_name']),
                start_month=batch['window_start'],end_month=batch['window_end']),batch) for batch in batches]
            waiting = previous.get('waiting_windows',0)
            window_issues = [issue for issue in previous.get('window_issues',[]) if issue.get('batch_id') not in retry_ids]
        else:
            await run_in_threadpool(store.recover,task,now=self.clock())
            plans = await run_in_threadpool(store.plans,task['business_date'],now=self.clock())
            work = [(plan,None) for plan in plans if plan['state']=='ready']
            waiting = sum(plan['state']=='waiting' for plan in plans)
            window_issues = []
        failure_record_lost = False

        async def record_failure(plan, batch_id, exc):
            nonlocal failure_record_lost
            code = getattr(exc,'code',None) or 'topic_summary_generation_failed'
            window_issues.append(dict(topic=plan['topic']['name'], start_month=plan['start_month'],
                end_month=plan['end_month'], kind='failed', code=code, batch_id=batch_id))
            LOG.warning("topic_summary window failed space=%s topic=%s start=%s end=%s code=%s",
                task['bot_id'], plan['topic']['id'], plan['start_month'], plan['end_month'], code)
            if batch_id is not None:
                try:
                    await run_in_threadpool(store.fail,task,batch_id,code,now=self.clock())
                except Exception as error:
                    failure_record_lost = True
                    LOG.warning("topic_summary could not record failure batch=%s error=%s",batch_id,type(error).__name__)

        # Reserve every part before the first model call. An interrupted run can
        # then resume even a small part that would no longer qualify on its own.
        prepared = []
        for plan, batch in work:
            try:
                if batch is not None:
                    if batch['error_code']==SummarySourceChanged.code:
                        raise SummarySourceChanged('来源卡片已改变')
                    plan = await run_in_threadpool(store.retry_plan,batch)
                part = await run_in_threadpool(store.prepare,task,plan,now=self.clock())
            except Exception as exc:
                await record_failure(plan,batch['id'] if batch else None,exc)
                continue
            if part['prompt'] is not None:
                prepared.append((plan,part['batch']['id'],part['prompt']))

        for plan, batch_id, prompt in prepared:
            try:
                def record(event):
                    store.record_usage(task,batch_id,event,now=self.clock())

                for attempt in range(2):
                    raw = await run_in_threadpool(self.models.generate,prompt,record)
                    try:
                        parsed = validate_response(raw,[r['id'] for r in plan['cards']])
                        break
                    except TopicSummaryFormatError:
                        if attempt==1:
                            raise
                await run_in_threadpool(store.publish,task,batch_id,parsed,now=self.clock())
            except Exception as exc:
                await record_failure(plan,batch_id,exc)
        if failure_record_lost:
            # Recover any surviving generating reservations on the same cycle.
            await run_in_threadpool(tasks.progress,task,dict(window_issues=window_issues))
            raise TopicGenerationFailed('topic_summary_failure_record_failed')
        # Re-read all batches from this cycle, including ones finished before a retry.
        def counts():
            with connect(self.settings.dsn) as c:
                result = c.execute('''SELECT count(*) FILTER (WHERE status='pending') AS pending_count,
                    count(*) FILTER (WHERE status='approved') AS approved_count,
                    count(*) FILTER (WHERE status='empty') AS empty_count
                    FROM memory_core.topic_summary_batches WHERE bot_id=%s AND cycle_date=%s''',
                    (task['bot_id'],task['business_date'])).fetchone()
                if retry_ids:
                    result['retry_result'] = c.execute("""SELECT count(*) FILTER (WHERE status IN ('pending','approved','rejected','revoked')) AS written,
                        count(*) FILTER (WHERE status='empty') AS empty
                        FROM memory_core.topic_summary_batches WHERE bot_id=%s AND cycle_date=%s AND id=ANY(%s)""",
                        (task['bot_id'],task['business_date'],retry_ids)).fetchone()
                    result['retry_batch_ids'] = []
                return result
        result = await run_in_threadpool(counts)
        result['waiting_windows'] = waiting
        result['failed_windows'] = len(window_issues)
        result['window_issues'] = window_issues
        await run_in_threadpool(tasks.finish,task,now=self.clock(),result=result)
