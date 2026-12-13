import asyncio
from dataclasses import replace
from datetime import timedelta
import json
import os
from pathlib import Path
import re
import tempfile
from threading import Event
from unittest.mock import patch

import httpx
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from memory_core.storage.config import Settings
from memory_core.daily.daily_policy import DailySettings
from memory_core.daily.daily_tasks import DailyTasks
from memory_core.storage.db import connect
from memory_core.storage.install import install
from memory_core.models.model_config import ModelRole, RecallModelsConfig
from memory_core.models.http_transport import ModelCallError
from memory_core.storage.postgres import PostgresStore
from memory_core.storage.space import Participant, SpaceConfiguration
from memory_core.testing.provider_server import ProviderServer
from memory_core.tests.support import DatabaseTestCase
from memory_core.tests.test_topic_summaries import NOW, Embeddings, response
from memory_core.lifecycle.topic_summaries import SummarySourceChanged, TopicSummaryStore
from memory_core.lifecycle.topic_summary_policy import TopicSummarySettings
from memory_web.app import create_app
from memory_web.config import WebSettings
from memory_web.jobs.daily_jobs import DailyJobs
from memory_web.install import install_web
from memory_web.admin.password import write_password
from memory_web.testing.diary_model import SyntheticDiaryModel
from memory_web.models.topic_summary_model import TopicSummaryModel

ORIGIN='https://memory.example.test'


class FakeTopics:
    configured=True
    def __init__(self):
        self.calls=[]
        self.bad_window=None
        self.empty=False
    def generate(self,prompt,record):
        self.calls.append(prompt)
        record(dict(stage='topic_summary',model='synthetic-summary',state='succeeded',usage=dict(total_tokens=20)))
        if self.bad_window and f'本次材料的时间窗口：{self.bad_window}' in prompt:
            return '{invalid}'
        ids=[int(mid) for mid in re.findall(r'^\[(\d+)\]',prompt,re.M)]
        return json.dumps(response([dict(id=mid) for mid in ids],[] if self.empty else None),ensure_ascii=False)


class TopicWebTests(DatabaseTestCase):
    def setUp(self):
        super().setUp();self.addCleanup(super().tearDown)
        self.now=NOW
        self.core=Settings(3)
        install(self.owner,self.core);install_web(self.owner)
        self.config=SpaceConfiguration(self.owner)
        for space in ('one','two'):self.config.configure(space,Participant('合成读者'),Participant('合成助手'))
        folder=tempfile.TemporaryDirectory();self.addCleanup(folder.cleanup)
        password=Path(folder.name)/'password.hash';write_password(password,'synthetic password')
        fixed=Path(folder.name)/'fixed.json';fixed.write_text(json.dumps(dict(embed={'合成读者在十月学习植物，并和合成助手一起整理观察笔记。':[1,0,0]})))
        self.settings=WebSettings(self.app,self.owner,ORIGIN,password,fixed_models_file=fixed)
        self.model=FakeTopics();self.embedder=Embeddings()
        self.store=TopicSummaryStore(self.app,'one')
        self.topic=next(t['id'] for t in self.store.topics() if t['preset_key']=='interests')
    def tearDown(self):pass
    def seed(self,dates=('2026-10-01',)*5,*,topic_id=None):
        topic_id = self.topic if topic_id is None else topic_id
        cards = PostgresStore(self.app,'one')
        ids=[]
        for day in dates:
            mid=cards.write_card('合成读者记录了植物学习的过程。',[1,0,0],title='合成植物笔记',source_date=day)
            with connect(self.app) as c:
                c.execute('UPDATE memory_core.memory_items SET primary_topic_id=%s,created_at=%s WHERE id=%s',(topic_id,NOW.isoformat(),mid))
                c.execute("INSERT INTO memory_core.memory_topics(bot_id,memory_id,topic_id) VALUES ('one',%s,%s)",(mid,topic_id))
            ids.append(mid)
        return ids
    def jobs(self,model=None,settings=None):
        return DailyJobs(settings or self.settings,self.core,model=SyntheticDiaryModel(),topic_summary_models=model or self.model,
            clock=lambda:self.now,embedder=self.embedder)
    def tick(self,jobs):
        async def run():await jobs.tick();await jobs.drain()
        asyncio.run(run())
    def batch(self):
        with connect(self.app) as c:return c.execute("SELECT * FROM memory_core.topic_summary_batches WHERE bot_id='one' ORDER BY id DESC LIMIT 1").fetchone()
    def client(self):
        application=create_app(self.settings,diary_models=SyntheticDiaryModel(),topic_summary_models=self.model,daily_clock=lambda:self.now)
        http=TestClient(application,base_url=ORIGIN);self.addCleanup(http.close)
        login=http.post('/api/login',headers={'Origin':ORIGIN},json={'password':'synthetic password'})
        return http,{'Origin':ORIGIN,'X-CSRF-Token':login.json()['csrf']}
    def test_monthly_closed_windows_and_default_path_unconfigured(self):
        self.seed();unconfigured=DailyJobs(self.settings,self.core,clock=lambda:self.now)
        self.assertFalse(unconfigured.topic_summary_models.configured)
        self.assertNotIn(('topic_summaries','2026-11-03'),unconfigured.work('one',self.now))
        jobs=self.jobs();self.tick(jobs);self.tick(jobs)
        self.assertEqual(len(self.model.calls),1)
        self.assertEqual(self.batch()['status'],'pending')
        with connect(self.app) as c:
            task=c.execute("SELECT * FROM memory_core.daily_tasks WHERE bot_id='one' AND task_kind='topic_summaries'").fetchone()
        self.assertEqual(task['state'],'done');self.assertEqual(len(task['model_usage']),1)
        http,_=self.client();overview=http.get('/api/spaces/one/overview').json()
        self.assertEqual(overview['pending'],1);self.assertEqual(overview['auto_approval']['ready_count'],1)
        self.assertEqual(overview['topic_summaries']['status'],'done')
        self.assertEqual(overview['topic_summaries']['window_issues'], [])
        self.assertIn('2026-10',self.model.calls[0]);self.assertNotIn('主题总结未配置',self.model.calls[0])

    def test_legacy_overflow_task_retries_and_publishes_balanced_parts_without_migration(self):
        topics = {topic['preset_key']: topic for topic in self.store.topics()}
        work = topics['work']['id']
        cards = self.seed(('2026-09-01',)*31)
        self.seed(topic_id=work)

        tasks = DailyTasks(self.app, 'one')
        with tasks.run_lock() as acquired:
            self.assertTrue(acquired)
            task = tasks.claim('topic_summaries', '2026-11-03', now=self.now)
            tasks.fail(task, 'topic_summary_window_overflow', now=self.now)
        http, _ = self.client()
        self.assertEqual(http.get('/api/spaces/one/overview').json()['topic_summaries']['status'], 'waiting')
        with patch.dict(os.environ):
            os.environ.pop('MEMORY_TOPIC_SUMMARY_MAX_CARDS', None)
            os.environ.pop('MEMORY_TOPIC_SUMMARY_MIN_CARDS', None)
            jobs = self.jobs()
            self.tick(jobs)
            self.assertEqual(self.model.calls, [])
            self.assertIsNone(self.batch())
            self.now = NOW + timedelta(days=1)
            self.tick(jobs)
            self.tick(jobs)

        self.assertEqual(len(self.model.calls), 3)
        with connect(self.app) as c:
            batches = c.execute("""SELECT b.topic_id,b.window_start,b.status,array_agg(s.memory_id ORDER BY s.ordinal) AS sources
                FROM memory_core.topic_summary_batches b JOIN memory_core.topic_summary_sources s ON s.batch_id=b.id
                WHERE b.bot_id='one' GROUP BY b.id ORDER BY b.id""").fetchall()
            resumed = c.execute("SELECT state,attempts,last_error_code FROM memory_core.daily_tasks WHERE task_kind='topic_summaries' AND bot_id='one'").fetchone()
        self.assertEqual([(row['window_start'],row['sources']) for row in batches if row['topic_id']==self.topic],
                         [('2026-09',cards[:16]),('2026-09',cards[16:])])
        self.assertEqual([len(row['sources']) for row in batches if row['topic_id']==work], [5])
        self.assertTrue(all(row['status']=='pending' for row in batches))
        self.assertEqual(resumed, dict(state='done', attempts=2, last_error_code=None))
        overview = http.get('/api/spaces/one/overview').json()['topic_summaries']
        self.assertEqual(overview['status'], 'done')
        self.assertEqual(overview['window_issues'], [])
        self.assertEqual(http.get('/api/spaces/two/overview').json()['topic_summaries']['window_issues'], [])

        self.now = NOW + timedelta(days=3)
        self.tick(jobs)
        with connect(self.app) as c:
            saved = c.execute("SELECT status,summary_card_id FROM memory_core.topic_summary_batches WHERE bot_id='one'").fetchall()
        self.assertTrue(all(batch['status']=='approved' and batch['summary_card_id'] for batch in saved))
        self.assertEqual(len({batch['summary_card_id'] for batch in saved}),3)

    def test_bad_window_retries_format_once_then_other_windows_continue(self):
        self.seed(('2026-09-01',)*5 + ('2026-10-01',)*5)
        self.model.bad_window='2026-09'
        self.tick(self.jobs())
        self.assertEqual(len(self.model.calls),3)
        with connect(self.app) as c:
            batches = c.execute("SELECT id,window_start,status,error_code FROM memory_core.topic_summary_batches ORDER BY window_start").fetchall()
            task = c.execute("SELECT state,result FROM memory_core.daily_tasks WHERE task_kind='topic_summaries'").fetchone()
        self.assertEqual([(b['window_start'],b['status']) for b in batches],[('2026-09','failed'),('2026-10','pending')])
        self.assertTrue(batches[0]['error_code'])
        self.assertEqual(task['state'],'done')
        self.assertEqual(task['result']['failed_windows'],1)
        topic = next(row['name'] for row in self.store.topics() if row['id'] == self.topic)
        http, _ = self.client()
        self.assertEqual(http.get('/api/spaces/one/overview').json()['topic_summaries']['window_issues'], [
            dict(kind='failed', topic=topic, start_month='2026-09', end_month='2026-09', code='topic_summary_format_invalid', batch_id=batches[0]['id'])
        ])
        self.now=NOW+timedelta(days=1)
        self.tick(self.jobs())
        self.assertEqual(len(self.model.calls),3)

    @patch.dict(os.environ, {'MEMORY_TOPIC_SUMMARY_MIN_CARDS':'5', 'MEMORY_TOPIC_SUMMARY_MAX_CARDS':'5'})
    def test_manual_retry_is_nonblocking_and_only_retries_actionable_parts(self):
        passive_ids = self.seed(('2026-09-01',)*5)
        split_ids = self.seed(('2026-10-01',)*13)
        initial_generate = self.model.generate

        def source_ids(prompt):
            return [int(mid) for mid in re.findall(r'^\[(\d+)\]',prompt,re.M)]

        failed = [split_ids[:5],split_ids[9:]]
        def initial(prompt, record):
            ids = source_ids(prompt)
            if ids == passive_ids:
                raise SummarySourceChanged('synthetic change')
            if ids in failed:
                raise ModelCallError('topic_summary_http_401')
            return initial_generate(prompt,record)

        with patch.object(self.model,'generate',side_effect=initial):
            self.tick(self.jobs())
        self.seed(('2026-10-15',)*5)  # New work must wait for the next scheduled run.
        with connect(self.app) as c:
            rows = c.execute("SELECT id,status,error_code FROM memory_core.topic_summary_batches ORDER BY id").fetchall()
        passive, first, untouched, last = rows
        self.assertEqual(untouched['status'],'pending')

        entered, release = Event(), Event()
        calls = []
        def retry(prompt, record):
            ids = source_ids(prompt)
            calls.append(ids)
            if ids == failed[0]:
                entered.set()
                if not release.wait(10):
                    raise RuntimeError('test did not release topic model')
                raise ModelCallError('topic_summary_http_429')
            return initial_generate(prompt,record)

        http, headers = self.client()
        another, other_headers = self.client()
        path = '/api/spaces/one/topic-summaries/retry'
        self.now += timedelta(days=1)
        with http, patch.object(self.model,'generate',side_effect=retry):
            state = http.get(path).json()['retry']
            self.assertTrue(state['available'])
            body = {key: state[key] for key in ('cycle_date','attempts')}
            self.assertEqual(http.post(path,headers={'Origin':ORIGIN},json=body).status_code,403)
            self.assertEqual(http.post(path.replace('/one/','/two/'),headers=headers,json=body).status_code,409)
            try:
                self.assertEqual(http.post(path,headers=headers,json=body).status_code,202)
                self.assertTrue(entered.wait(6))
                self.assertTrue(another.get(path).json()['retry']['running'])
                self.assertEqual(another.post(path,headers=other_headers,json=body).status_code,409)
            finally:
                release.set()
            http.portal.call(http.app.state.daily.drain)
            state = another.get('/api/spaces/one/overview').json()['topic_summaries']
            self.assertFalse(state['retry']['running'])
            self.assertEqual(state['retry']['result'],dict(written=1,empty=0))
            self.assertTrue(state['retry']['available'])
            self.assertEqual({(i['batch_id'],i['code']) for i in state['window_issues']}, {
                (passive['id'],'topic_summary_source_changed'),(first['id'],'topic_summary_http_429'),
            })
            self.assertEqual(another.post(path,headers=other_headers,json=body).status_code,409)
        self.assertEqual(calls,failed)
        with connect(self.app) as c:
            final = c.execute("SELECT id,status FROM memory_core.topic_summary_batches ORDER BY id").fetchall()
        self.assertEqual(final,[dict(id=passive['id'],status='failed'),dict(id=first['id'],status='failed'),
                                dict(id=untouched['id'],status='pending'),dict(id=last['id'],status='pending')])

    def test_queued_retry_is_picked_up_on_a_later_worker_tick(self):
        self.seed()
        self.model.bad_window = '2026-10'
        self.tick(self.jobs())
        batch = self.batch()
        self.assertEqual(batch['status'],'failed')
        with connect(self.app) as c:
            # Older installs recorded the failure without its batch ID.
            c.execute("""UPDATE memory_core.daily_tasks SET result=result #- '{window_issues,0,batch_id}'
                WHERE bot_id='one' AND task_kind='topic_summaries'""")
        self.now += timedelta(days=1)
        self.store.queue_retry('2026-11-03',1,now=self.now)
        self.model.bad_window = None
        self.tick(self.jobs())
        self.assertEqual(self.batch()['id'],batch['id'])
        self.assertEqual(self.batch()['status'],'pending')
    def test_shared_48_hour_rule_automatic_apply_and_no_duplicate(self):
        ids=self.seed();self.tick(self.jobs());batch=self.batch()
        self.now=NOW+timedelta(days=1);self.tick(self.jobs());self.assertEqual(self.batch()['status'],'pending')
        # Counted in business days: made on day D, applied in the run for D + 2.
        self.now=NOW+timedelta(days=2);self.tick(self.jobs());self.assertEqual(self.batch()['status'],'approved')
        parent=self.batch()['summary_card_id'];self.tick(self.jobs())
        self.assertEqual(self.batch()['summary_card_id'],parent);self.assertEqual(len(self.embedder.calls),1)
        with connect(self.app) as c:
            rows=c.execute('SELECT parent_reflection_id FROM memory_core.memory_items WHERE id=ANY(%s) ORDER BY id',(ids,)).fetchall()
        self.assertEqual([r['parent_reflection_id'] for r in rows],[parent,None,None,None,None])
    def test_switch_off_prevents_summary_auto_approval(self):
        self.seed();self.tick(self.jobs());self.config.set_auto_approval('one',expected_revision=1,enabled=False)
        self.now=NOW+timedelta(days=3);self.tick(self.jobs());self.assertEqual(self.batch()['status'],'pending');self.assertEqual(self.embedder.calls,[])
    def test_api_readonly_auth_csrf_cross_space_approve_revoke(self):
        self.seed();self.tick(self.jobs());batch=self.batch();http,headers=self.client();base=f"/api/spaces/one/topic-summaries/{batch['id']}"
        listing=http.get('/api/spaces/one/drafts').json();self.assertEqual(listing['items'][0]['item_kind'],'topic_summary')
        detail=http.get(base).json();self.assertEqual(len(detail['sources']),5)
        self.assertEqual(http.put(base,headers=headers,json={}).status_code,405)
        self.assertEqual(http.get(base.replace('/one/','/two/')).status_code,400)
        payload=dict(expected_version=batch['version'],expected_policy_revision=1,request_key='synthetic-approve')
        self.assertEqual(http.post(base+'/approve',headers={'Origin':ORIGIN},json=payload).status_code,403)
        stale=http.post(base+'/approve',headers=headers,json=payload|dict(expected_version=999));self.assertEqual(stale.status_code,409)
        result=http.post(base+'/approve',headers=headers,json=payload);self.assertEqual(result.status_code,200,result.text)
        parent=result.json()['summary_card_id'];self.assertEqual(http.post(base+'/approve',headers=headers,json=payload).json()['summary_card_id'],parent)
        card=http.get(f'/api/spaces/one/cards/{parent}').json();self.assertEqual(card['topic_summary']['id'],batch['id'])
        rejected_edit=http.patch(f'/api/spaces/one/cards/{parent}',headers=headers,json=dict(title='不应改动',topic_ids=[self.topic],is_milestone=False))
        self.assertEqual(rejected_edit.status_code,400)
        result=http.post(base+'/revoke',headers=headers,json=dict(expected_version=result.json()['version']));self.assertEqual(result.status_code,200,result.text)
        self.assertEqual(http.get(f'/api/spaces/one/cards/{parent}').status_code,400)
        http.cookies.clear();self.assertEqual(http.get(base).status_code,401)
    def test_reject_delays_until_next_larger_window(self):
        self.seed();self.tick(self.jobs());batch=self.batch();http,headers=self.client()
        result=http.post(f"/api/spaces/one/topic-summaries/{batch['id']}/reject",headers=headers,json=dict(expected_version=batch['version']))
        self.assertEqual(result.status_code,200,result.text)
        self.now=NOW+timedelta(days=1);self.tick(self.jobs());self.assertEqual(len(self.model.calls),1)
        self.now=NOW.replace(month=12);self.tick(self.jobs());self.assertEqual(len(self.model.calls),2)
        self.assertEqual(self.batch()['window_end'],'2026-11')

    @patch.dict(os.environ, {'MEMORY_TOPIC_SUMMARY_MIN_CARDS':'5', 'MEMORY_TOPIC_SUMMARY_MAX_CARDS':'5'})
    def test_rejected_and_revoked_parts_defer_only_their_sources(self):
        self.config.set_auto_approval('one', expected_revision=1, enabled=False)
        ids = self.seed(('2026-10-01',)*16)
        jobs = self.jobs()
        self.tick(jobs)
        with connect(self.app) as c:
            batches = c.execute("SELECT * FROM memory_core.topic_summary_batches WHERE bot_id='one' ORDER BY id").fetchall()
        rejected, revoked, approved, pending = batches

        def approve(batch):
            return self.store.approve(batch['id'], expected_version=batch['version'],
                expected_policy_revision=batch['policy_revision'], request_key=f"split-{batch['id']}",
                embedder=self.embedder, now=self.now)

        self.store.reject(rejected['id'],expected_version=rejected['version'],now=self.now,daily=DailySettings())
        first_approved = approve(revoked)
        self.store.revoke(revoked['id'],expected_version=first_approved['version'],now=self.now,daily=DailySettings())
        keep = approve(approved)
        next_month_ids = self.seed(('2026-11-01',)*4)
        self.now = NOW + timedelta(days=1)
        self.tick(jobs)
        self.assertEqual(len(self.model.calls),4)

        self.now = NOW.replace(month=12)
        self.tick(jobs)
        with connect(self.app) as c:
            current = c.execute("""SELECT b.window_start,b.window_end,array_agg(s.memory_id ORDER BY s.ordinal) AS sources
                FROM memory_core.topic_summary_batches b JOIN memory_core.topic_summary_sources s ON (s.batch_id,s.bot_id)=(b.id,b.bot_id)
                WHERE b.cycle_date='2026-12-03' AND b.bot_id='one' AND b.status='pending' GROUP BY b.id ORDER BY b.id""").fetchall()
        self.assertEqual([mid for row in current for mid in row['sources']],ids[:8]+next_month_ids)
        self.assertEqual(len(current),3)
        self.assertEqual({(row['window_start'],row['window_end']) for row in current},{('2026-10','2026-11')})
        self.assertEqual(self.store.detail(pending['id'])['batch']['status'],'pending')
        self.assertEqual(self.store.detail(approved['id'])['batch']['summary_card_id'],keep['summary_card_id'])

    @patch.dict(os.environ, {'MEMORY_TOPIC_SUMMARY_MIN_CARDS':'5', 'MEMORY_TOPIC_SUMMARY_MAX_CARDS':'5'})
    def test_interruption_resumes_reserved_part_below_monthly_minimum(self):
        ids = self.seed(('2026-10-01',)*6)
        jobs = self.jobs()
        tasks = DailyTasks(self.app,'one')
        generate = self.model.generate

        class Interrupted(BaseException):
            pass

        def stop_before_second_part(prompt, record):
            if self.model.calls:
                raise Interrupted()
            with connect(self.app) as c:
                count = c.execute("SELECT count(*) AS n FROM memory_core.topic_summary_batches WHERE status='generating'").fetchone()
            self.assertEqual(count['n'], 2)
            return generate(prompt,record)

        with tasks.run_lock() as acquired:
            self.assertTrue(acquired)
            task = tasks.claim('topic_summaries','2026-11-03',now=self.now)
            with patch.object(self.model,'generate',side_effect=stop_before_second_part), self.assertRaises(Interrupted):
                asyncio.run(jobs.handlers['topic_summaries'](task,None,tasks,self.now))
        second = self.batch()
        self.assertEqual(second['status'],'generating')

        self.tick(jobs)
        self.assertEqual(self.batch()['id'],second['id'])
        self.assertEqual(self.batch()['status'],'pending')
        self.assertEqual(len(self.model.calls),2)
        self.assertEqual([int(mid) for mid in re.findall(r'^\[(\d+)\]',self.model.calls[-1],re.M)],ids[3:])

    def test_concurrent_daily_workers_and_existing_failed_retry_use_one_batch(self):
        self.seed()
        async def run():
            first,second=self.jobs(),self.jobs()
            await asyncio.gather(first.tick(),second.tick());await asyncio.gather(first.drain(),second.drain())
        asyncio.run(run());self.assertEqual(len(self.model.calls),1)
    def test_skipped_all_and_small_month_do_not_create_empty_review(self):
        self.seed(('2026-09-01',)*2);self.tick(self.jobs());self.assertIsNone(self.batch())
        self.seed(('2026-10-01',)*3);self.model.empty=True
        # A completed monthly sweep is not rerun until next month.
        self.now=NOW.replace(month=12);self.tick(self.jobs());self.assertEqual(self.batch()['status'],'empty')
    def test_default_real_adapter_targets_only_fake_http_provider(self):
        ids=self.seed()
        previous=PostgresStore(self.app,'one').write_card('上月已写过植物课程的起因。',[1,0,0],
            title='上月已生效的合成总结',item_kind='topic_summary')
        with connect(self.app) as c:
            c.execute('UPDATE memory_core.memory_items SET primary_topic_id=%s WHERE id=%s',(self.topic,previous))
        with ProviderServer() as server:
            server.replies['synthetic-topic-role']=json.dumps(response([dict(id=i) for i in ids]))
            settings=replace(self.settings,topic_summary_model='synthetic-topic-role',topic_summary_base_url=server.url,topic_summary_api_key='synthetic-topic-key')
            jobs=DailyJobs(settings,self.core,model=SyntheticDiaryModel(),clock=lambda:self.now,embedder=self.embedder)
            self.tick(jobs)
            calls=[r for r in server.requests if r['body'].get('model')=='synthetic-topic-role']
        self.assertEqual(len(calls),1);self.assertEqual(calls[0]['authorization'],'Bearer synthetic-topic-key')
        self.assertEqual((calls[0]['body']['temperature'], calls[0]['body']['max_tokens']), (0, 32000))
        prompt=calls[0]['body']['messages'][0]['content']
        self.assertIn('80–350 字，这是硬限制', prompt)
        self.assertIn('该主题已有的总结（仅作避免重复的背景，不是本窗口来源）',prompt)
        self.assertIn('上月已生效的合成总结：上月已写过植物课程的起因。',prompt)
        with connect(self.app) as c:
            sources=c.execute('SELECT memory_id FROM memory_core.topic_summary_sources WHERE batch_id=%s ORDER BY ordinal',(self.batch()['id'],)).fetchall()
        self.assertEqual([r['memory_id'] for r in sources],ids)
        self.assertEqual(self.batch()['status'],'pending');self.assertNotIn('synthetic-topic-key',str(self.batch()))
    def test_model_role_validation_and_fake_transport_usage_redaction(self):
        settings=replace(self.settings,topic_summary_model='synthetic-role',topic_summary_base_url='https://model.example.test/v1',topic_summary_api_key='synthetic-secret')
        self.assertNotIn('synthetic-secret',repr(settings))
        with self.assertRaises(ValueError):replace(settings,topic_summary_base_url=None)
        records=[]
        def handler(request):
            self.assertEqual(json.loads(request.content)['model'],'synthetic-role')
            return httpx.Response(200,json=dict(choices=[dict(message=dict(content='{}'),finish_reason='stop')],usage=dict(total_tokens=8,body='DO_NOT_SAVE')))
        model=TopicSummaryModel(settings,transport=httpx.MockTransport(handler))
        self.assertEqual(model.generate('合成提示词',records.append),'{}')
        self.assertEqual(records[0]['usage'],dict(total_tokens=8));self.assertNotIn('DO_NOT_SAVE',str(records))
        inherited=replace(self.settings,topic_summary_model='explicit-role',upstream_base_url='https://main.example.test/v1',upstream_api_key='synthetic-key',access_key_master=Fernet.generate_key().decode())
        self.assertEqual(TopicSummaryModel(inherited).role.base_url,inherited.upstream_base_url)
