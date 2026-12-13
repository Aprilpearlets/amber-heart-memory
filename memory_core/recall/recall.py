"""Synchronous recall service with explicit model roles and no scheduled jobs."""

import argparse
import json
import os
from pathlib import Path

import psycopg
from ..models.http_models import EmbeddingDimensionError

from ..storage.parents import replace_parents
from .recall_config import RecallSettings
from .rerank import order_candidates, select_candidates
from .rerank_context import TailContext
from .rerank_evidence import add_rerank_evidence
from .search import ThreeRouteSearch
from .search_store import SearchStore


def _finalize_slots(selected, ranked, coarse, matched):
    slots = list(selected[:5])
    summaries = set()
    for index, row in enumerate(slots):
        if row['item_kind'] == 'topic_summary':
            if len(summaries) == 2:
                slots[index] = None
            else:
                summaries.add(row['memory_id'])

    slots.extend([None] * (5 - len(slots)))
    used = {row['memory_id'] for row in slots if row is not None}
    # After independently ranked ordinary cards, reuse sources of unselected summaries.
    reserve = {mid for parent, ids in matched.items() if int(parent) not in summaries for mid in ids}
    ordinary = [row for row in ranked if row['item_kind'] == 'atomic']
    ordinary.extend(row for row in coarse if row['memory_id'] in reserve)
    spare = iter(ordinary)
    for index, row in enumerate(slots):
        if row is None:
            replacement = next((card for card in spare if card['memory_id'] not in used), None)
            if replacement is not None:
                used.add(replacement['memory_id'])
                slots[index] = replacement

    sources = {row['memory_id']: row for row in coarse}
    final = []
    for row in slots:
        if row is None:
            continue
        children = [sources[mid] for mid in matched.get(str(row['memory_id']), [])]
        if children:
            children.sort(key=lambda child: child['final_score'], reverse=True)
            row = {**row, 'attached_children': [
                {key: child[key] for key in ('memory_id', 'title', 'source_date', 'experience_mode', 'content', 'item_kind')}
                for child in children[:2]
            ]}
        final.append(row)
    return final


class RecallService:
    def __init__(self, store, settings=None):
        self.store = store
        self.settings = RecallSettings() if settings is None else settings
        self.tail_context = TailContext(store)

    @classmethod
    def from_env(cls, space_id):
        return cls(SearchStore.from_env(space_id), RecallSettings.from_env())

    def recall(self, query, *, embedder, cleaner, reranker, selector, messages=(), rerank=True,
               check_time=None, on_progress=None, sentinel=None):
        if type(rerank) is not bool:
            raise ValueError('精排开关必须为布尔值')
        stats = {}
        result = dict(candidates=[], ordered=[], final=[], retrieval_stats=stats,
                      ordering_stats={}, selection_stats={})

        def checkpoint(rows, *, ranked=None):
            if check_time is not None:
                check_time()
            if on_progress is not None:
                if ranked is not None:
                    rows = _finalize_slots(rows, ranked, coarse, child_map)
                on_progress(rows, result)

        search_query = query
        keyword_terms = None
        alias_keywords = ()
        ranking_query = query
        if sentinel is not None:
            search_query = sentinel['query']
            keyword_terms = sentinel['keywords'] or None
            alias_keywords = sentinel.get('alias_keywords', ())
            if sentinel['reason'] == 'address_only':
                keyword_terms = []
            if search_query != query:
                ranking_query = f'检索句：{search_query}\n用户原话（保留语气和态度）：{query}'
        coarse = ThreeRouteSearch(self.store,self.settings).search(
            search_query, embedder=embedder, cleaner=cleaner, diagnostics=stats,
            check_time=check_time, keyword_terms=keyword_terms, alias_keywords=alias_keywords)
        # A deadline during parent lookup can still use independent cards.
        independent = [row for row in coarse if row['archive_reason'] is None and row['parent_reflection_id'] is None]
        checkpoint(independent[:5])
        policy = self.store.policy()
        if check_time is not None:
            check_time()
        self.store.check_revision(stats['policy_revision'])
        candidates = replace_parents(self.store,coarse,stats,check_time=check_time)
        candidates = add_rerank_evidence(candidates,coarse,stats,self.settings)
        result['candidates'] = candidates
        child_map = stats['gardener']['matched_children']
        checkpoint(candidates, ranked=candidates)
        stats['rerank_context'] = dict(enabled=self.settings.full_list_enabled,tail_used=False,
            reason='not_evaluated' if self.settings.full_list_enabled else 'feature_disabled')
        if not candidates:
            stats['rerank_context']['reason'] = 'no_candidates'
            stats['status'] = 'failed' if stats['errors'] else 'empty'
            self.store.check_revision(policy['revision'])
            return result
        if not rerank:
            final = final_input = candidates
            result['ordering_stats'] = result['selection_stats'] = {'skipped':True,'reason':'disabled'}
            stats['rerank_context']['reason'] = 'rerank_disabled'
        else:
            llm_query = ranking_query
            if sentinel is not None:
                stats['rerank_context'].update(enabled=False, reason='sentinel_enabled')
            elif self.settings.full_list_enabled:
                debug = stats.get('graph_seeds',{})
                keyword_ids = debug.get('keyword_entity_ids_before_filter',debug.get('keyword_entity_ids'))
                llm_query, context = self.tail_context.build(query,messages,policy,self.settings,keyword_ids)
                stats['rerank_context'] = dict(enabled=True,**context)
                if check_time is not None:
                    check_time()
            ordered, order_stats = order_candidates(ranking_query,candidates,reranker,full_list=self.settings.full_list_enabled)
            result['ordering_stats'] = order_stats
            if order_stats.get('error'):
                stats['errors']['document_rerank'] = order_stats['error']
                final_input = candidates if self.settings.full_list_enabled else candidates[:15]
            else:
                result['ordered'] = ordered
                final_input = ordered if self.settings.full_list_enabled else ordered[:10]
            checkpoint(final_input, ranked=[*final_input, *candidates])
            final, selection_stats = select_candidates(llm_query,final_input,selector)
            result['selection_stats'] = selection_stats
            if self.settings.full_list_enabled:
                context = stats['rerank_context']
                context['tail_prepared'] = context['tail_used']
                if selection_stats.get('skipped'):
                    context['tail_used'] = False
                if selection_stats.get('error') or selection_stats.get('valid_selected',5)<min(5,len(final_input)):
                    final = final_input[:5]
                    selection_stats['error'] = selection_stats.get('error') or 'IncompleteRerankOutput'
                    selection_stats['fallback'] = 'document_top5' if result['ordered'] else 'coarse_top5'
            if selection_stats.get('error'):
                stats['errors']['llm_rerank'] = selection_stats['error']
        final = _finalize_slots(final, [*final_input, *candidates], coarse, child_map)
        checkpoint(final)
        reference_ids = {r['memory_id'] for r in final}
        for row in final:
            reference_ids.update(child_map.get(str(row['memory_id']),[]))
        try:
            references = self.store.source_references(sorted(reference_ids))
        except Exception as exc:
            stats['errors']['source_references'] = type(exc).__name__
            references = {}
        for row in final:
            mid = row['memory_id']
            child_ids = child_map.get(str(mid),[])
            source_status = 'unavailable' if 'source_references' in stats['errors'] else 'unmapped'
            citations = [references.get(i,{'memory_id':i,'source_status':source_status}) for i in (child_ids or [mid])]
            # A caller can inject final.content directly: neither tail nor
            # matched-child snippets are mixed into the approved full text.
            card = {key:row.get(key) for key in (
                'memory_id','title','summary','content','source_date','item_kind','source_kind','experience_mode',
                'final_score','route_hits','reasons')} | {'citations':citations,'matched_child_ids':child_ids}
            if row.get('attached_children'):
                card['attached_children'] = row['attached_children']
            result['final'].append(card)
        if check_time is not None:
            check_time()
        self.store.check_revision(policy['revision'])
        if stats['errors']:
            stats['status'] = 'degraded' if result['final'] else 'failed'
        return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--show-defaults',action='store_true')
    parser.add_argument('--space')
    parser.add_argument('--query')
    parser.add_argument('--fixed-responses',type=Path)
    parser.add_argument('--messages',type=Path,help='synthetic previous messages JSON')
    parser.add_argument('--no-rerank',action='store_true')
    args = parser.parse_args(argv)
    if args.show_defaults:
        print(json.dumps(RecallSettings.environment_defaults(),ensure_ascii=False))
        return
    if not args.space or args.query is None:
        parser.error("需要显式 --space 和 --query")
    try:
        service = RecallService.from_env(args.space)
        if args.fixed_responses is not None:
            from ..testing.fixed_models import FixedModels

            models = FixedModels.from_file(args.fixed_responses)
        else:
            from ..models.http_models import HTTPRecallModels
            from ..models.model_config import RecallModelsConfig

            models = HTTPRecallModels(
                RecallModelsConfig.from_env(),
                service.store.settings.dimensions,
                main_url=os.environ.get("MEMORY_UPSTREAM_BASE_URL"),
                main_key=os.environ.get("MEMORY_UPSTREAM_API_KEY"),
            )
            models.verify_dimensions()
        messages = json.loads(args.messages.read_text(encoding='utf-8')) if args.messages else []
        if not isinstance(messages,list) or any(not isinstance(m,dict) for m in messages):
            raise ValueError('invalid messages')
        result = service.recall(args.query,embedder=models,cleaner=models,reranker=models,selector=models,
                                messages=messages,rerank=not args.no_rerank)
    except EmbeddingDimensionError as exc:
        parser.exit(2, f"召回停止：{exc}\n")
    except psycopg.Error as exc:
        parser.exit(2,f'召回停止：数据库校验失败（SQLSTATE {exc.sqlstate or "unknown"}）\n')
    except (ValueError,TypeError,OSError) as exc:
        parser.exit(2,f'召回停止：输入、配置或固定响应无效（{type(exc).__name__}）\n')
    print(json.dumps(result,ensure_ascii=False))


if __name__=='__main__':
    main()
