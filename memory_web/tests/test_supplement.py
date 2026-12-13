"""Selected turns to reviewable drafts through the admin API and isolation database."""

from datetime import datetime, timedelta
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic, sleep
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from fastapi.testclient import TestClient

from memory_core.cards.review import ReviewStore
from memory_core.conversations.conversations import ConversationStore
from memory_core.models.http_transport import ModelCallError
from memory_core.storage.config import Settings
from memory_core.storage.db import connect
from memory_core.storage.install import install
from memory_core.storage.space import Participant, SpaceConfiguration
from memory_core.tests.support import DatabaseTestCase
from memory_web.admin.password import write_password
from memory_web.admin.update_check import UpdateChecker
from memory_web.app import create_app
from memory_web.config import WebSettings
from memory_web.install import install_web
from memory_web.jobs.daily_jobs import DailyJobs
from memory_web.jobs.import_jobs import ImportJobs


ORIGIN = 'https://memory.example.test'
NOW = datetime.fromisoformat('2026-12-09T04:00:00+08:00')
SUPPLEMENTS = '/api/spaces/one/conversations/supplements'


class SyntheticCards:
    configured = True

    def __init__(self, topic_id):
        self.topic_id = topic_id
        self.selections = []
        self.entered = Event()
        self.release = Event()
        self.block = False
        self.fail_day = None
        self.skip_reasons = {}

    def stage(self, name, record):
        return SimpleNamespace(extract=self.select if name == 'selection' else self.structure)

    def select(self, prompt):
        material = json.loads(prompt.rstrip().splitlines()[-1])
        selected = material.get('selected_segment_ids')
        if selected is not None:
            self.selections.append(material)
            if self.block:
                self.entered.set()
                assert self.release.wait(10), 'selection was not released'
            if material['business_date'] == self.fail_day:
                raise ModelCallError('extraction_selection_http_503')
            if reason := self.skip_reasons.get(material['business_date']):
                return json.dumps(dict(memories=[], skipped_reason=reason))
        grouped = {}
        for segment in material['segments']:
            if selected is None or segment['segment_id'] in selected:
                text = segment['text'].split('] ', 1)[-1]
                grouped.setdefault(text.split('：', 1)[0], []).append(segment)
        return json.dumps(dict(memories=[dict(
            title=name, summary=f'{name}的摘要', content=f'{name}的合成正文',
            importance=1 if selected is not None else 10,
            evidence=[dict(segment_id=item['segment_id'], quote=item['text']) for item in items],
        ) for name, items in grouped.items()], skipped_reason=None))

    def structure(self, prompt):
        card = json.loads(prompt.rstrip().splitlines()[-1])
        return json.dumps(dict(summary=card['summary'], experience_mode='external',
            cognitive_status='stable', decay_layer='tier_3_semantic', source_date=card['business_date'],
            is_milestone=False, valence=0, arousal=0, entities=[], relations=[], topic_ids=[self.topic_id]))


class SupplementTests(DatabaseTestCase):
    def setUp(self):
        super().setUp()
        self.addCleanup(super().tearDown)
        install(self.owner, Settings(3))
        install_web(self.owner)
        SpaceConfiguration(self.owner).configure('one', Participant('小满'), Participant('林舟'))
        with connect(self.owner) as connection:
            connection.execute("UPDATE memory_core.space_policies SET daily_limit=1 WHERE bot_id='one'")
            topic = connection.execute("SELECT id FROM memory_core.topics WHERE bot_id='one' ORDER BY id LIMIT 1").fetchone()
        self.model = SyntheticCards(topic['id'])
        self.turns = ConversationStore(self.app, 'one')
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        password = Path(temp.name) / 'password.hash'
        write_password(password, 'synthetic supplement password')
        settings = WebSettings(self.app, self.owner, ORIGIN, password)
        for job_type in (DailyJobs, ImportJobs):
            mock = patch.object(job_type, 'start', new=AsyncMock())
            mock.start()
            self.addCleanup(mock.stop)
        app = create_app(settings, extraction_models=self.model, daily_clock=lambda: NOW,
                         update_checker=UpdateChecker(enabled=False))
        self.http = TestClient(app, base_url=ORIGIN)
        self.http.__enter__()
        self.addCleanup(self.http.__exit__, None, None, None)
        self.addCleanup(self.model.release.set)
        login = self.http.post('/api/login', headers={'Origin': ORIGIN}, json={'password': 'synthetic supplement password'})
        self.headers = {'Origin': ORIGIN, 'X-CSRF-Token': login.json()['csrf']}

    def tearDown(self):
        pass

    def seed(self, name, instant):
        body = dict(model='synthetic-chat', messages=[dict(role='user', content=f'{name}：这是用户原话')])
        turn = self.turns.begin(body, {'operation': 'new'}, now=instant)
        self.turns.finish(turn, content=f'{name}：这是助手回复', finish_reason='stop', now=instant)
        return turn['turn_id']

    def start(self, ids, batch_id=None):
        return self.http.post(SUPPLEMENTS, headers=self.headers,
            json=dict(batch_id=batch_id or uuid4().hex, turn_ids=ids))

    def settled(self, batch_id):
        until = monotonic() + 8
        while monotonic() < until:
            response = self.http.get(f'{SUPPLEMENTS}/{batch_id}')
            self.assertEqual(response.status_code, 200, response.text)
            if response.json()['status'] != 'running':
                return response.json()
            sleep(0.03)
        self.fail('补记任务没有结束')

    def ordinary_card(self, day):
        workflow = ReviewStore(self.app, 'one')
        extraction = workflow.submit(f'test:{day}', f'request:{day}', [dict(segment_id='raw-1', speaker='user',
            text='平常整理：这是一条原文', timestamp=f'{day}T15:00:00+08:00')])
        return workflow.extract(extraction, selector=self.model.stage('selection', None),
            structurer=self.model.stage('structure', None), clock=lambda: NOW)

    def test_single_merge_and_split_by_business_day_without_spending_quota(self):
        previous, current = '2026-12-08', '2026-12-09'
        self.assertEqual(self.ordinary_card(previous)['status'], 'complete')
        self.seed('日常闲聊', NOW - timedelta(hours=3))
        first = self.seed('留灯约定', NOW - timedelta(hours=2))
        repeated = self.seed('留灯约定', NOW - timedelta(minutes=90))
        other = self.seed('陶艺课', NOW - timedelta(minutes=75))
        single = self.seed('散步', NOW - timedelta(minutes=20))
        response = self.start([repeated, single, first, other])
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(self.settled(response.json()['batch_id'])['has_cards'])
        old, new = self.model.selections
        self.assertEqual([old['business_date'], new['business_date']], [previous, current])
        self.assertEqual([len(old['selected_segment_ids']), len(new['selected_segment_ids'])], [6, 2])
        self.assertEqual(len(old['segments']), 8)
        self.assertTrue(any(s['text'].startswith('日常闲聊') for s in old['segments']))
        pending = self.http.get('/api/spaces/one/drafts?all_items=true').json()['items']
        cards = {}
        for item in pending:
            data = self.http.get(f"/api/spaces/one/drafts/{item['id']}").json()
            if data['source']['supplement']:
                card = data['draft']
                self.assertEqual(card['status'], 'pending')
                self.assertTrue(card['review_ready_at'])
                self.assertEqual(card['payload']['importance'], 1)
                cards[card['payload']['title']] = len(card['payload']['evidence'])
        self.assertEqual(cards, {'留灯约定': 4, '陶艺课': 2, '散步': 2})
        workflow = ReviewStore(self.app, 'one')
        with connect(self.app) as connection:
            self.assertEqual(workflow.daily_candidate_counts(connection, [previous, current]), {previous: 1})
        self.assertEqual(len(self.ordinary_card(current)['drafts']), 1)

    def test_expired_turn_is_ineligible_even_before_cleanup(self):
        SpaceConfiguration(self.owner).set_retention('one', expected_revision=1, conversation_retention_days=30)
        expired = self.seed('过期', NOW - timedelta(days=31))
        newer = self.seed('有效', NOW - timedelta(hours=2))
        data = self.http.get('/api/spaces/one/conversations').json()
        eligibility = {item['id']: item['supplementable'] for item in data['items']}
        self.assertEqual(eligibility, {expired: False, newer: True})
        response = self.start([newer, expired])
        self.assertEqual(response.status_code, 409, response.text)
        self.assertIn('过期', response.json()['detail'])
        self.assertEqual(self.model.selections, [])

    def test_empty_selection_reason_survives_all_empty_and_partially_completed_batches(self):
        protected = self.seed('仅凭证的合成段落', NOW - timedelta(hours=2))
        ordinary = self.seed('散步', NOW - timedelta(minutes=20))
        reason = '所选内容全是不能记录的凭证信息'
        self.model.skip_reasons['2026-12-08'] = reason

        empty_id = self.start([protected]).json()['batch_id']
        empty = self.settled(empty_id)
        self.assertEqual(empty, dict(batch_id=empty_id, status='complete', has_cards=False,
                                     skipped_reasons=[reason]))
        self.assertEqual(self.http.get('/api/spaces/one/drafts').json()['total'], 0)

        self.model.fail_day = '2026-12-09'
        mixed_id = self.start([ordinary, protected]).json()['batch_id']
        failed = self.settled(mixed_id)
        self.assertEqual(failed['status'], 'failed')
        self.assertEqual(failed['skipped_reasons'], [reason])

        self.model.fail_day = None
        self.start([protected, ordinary], mixed_id)
        mixed = self.settled(mixed_id)
        self.assertEqual(mixed, dict(batch_id=mixed_id, status='complete', has_cards=True,
                                     skipped_reasons=[reason]))
        self.assertEqual(self.http.get('/api/spaces/one/drafts').json()['total'], 1)

    def test_duplicate_running_request_and_retry_after_one_day_fails(self):
        previous = self.seed('前一天', NOW - timedelta(hours=2))
        current = self.seed('当天', NOW - timedelta(minutes=20))
        self.model.block = True
        self.model.fail_day = '2026-12-09'
        response = self.start([previous, current])
        self.assertEqual(response.status_code, 200, response.text)
        batch_id = response.json()['batch_id']
        self.assertTrue(self.model.entered.wait(5))
        self.assertEqual(self.start([current, previous]).json(), response.json())
        self.model.release.set()
        self.assertEqual(self.settled(batch_id)['reason'], '记忆卡模型调用失败')
        self.model.fail_day = None
        self.assertEqual(self.start([current, previous], batch_id).json()['status'], 'running')
        self.assertEqual(self.settled(batch_id)['status'], 'complete')
        self.assertEqual([m['business_date'] for m in self.model.selections],
                         ['2026-12-08', '2026-12-09', '2026-12-09'])
        self.assertEqual(self.http.get('/api/spaces/one/drafts').json()['total'], 2)
