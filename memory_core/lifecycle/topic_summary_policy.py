"""Closed-month windows; no clients, private configuration or model calls."""

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime
import os
from zoneinfo import ZoneInfo

TOPIC_KEYS = ('relationship', 'others', 'work', 'interests', 'health')


def next_month(month):
    value = date.fromisoformat(month + '-01')
    return f'{value.year + (value.month == 12):04d}-{value.month % 12 + 1:02d}'


def previous_month(month):
    value = date.fromisoformat(month + '-01')
    return f'{value.year - (value.month == 1):04d}-{12 if value.month == 1 else value.month - 1:02d}'


@dataclass(frozen=True)
class TopicSummarySettings:
    minimum_cards: int = 5
    maximum_cards: int = 30

    def __post_init__(self):
        if (type(self.minimum_cards) is not int or type(self.maximum_cards) is not int
                or self.minimum_cards < 1 or self.maximum_cards < 1):
            raise ValueError('主题总结窗口门槛和每篇上限必须为正整数')

    @classmethod
    def from_env(cls):
        try:
            return cls(int(os.environ.get('MEMORY_TOPIC_SUMMARY_MIN_CARDS', '5')),
                       int(os.environ.get('MEMORY_TOPIC_SUMMARY_MAX_CARDS', cls.maximum_cards)))
        except ValueError:
            raise ValueError('主题总结窗口张数配置无效') from None


def event_date(card, core):
    raw = card['source_date'] or card['created_at']
    try:
        # Imported memories may give only a year or a month: order them by the
        # first day of that period.
        if len(raw) == 4:
            return date(int(raw), 1, 1)
        if len(raw) == 7:
            return date(int(raw[:4]), int(raw[5:]), 1)
        if len(raw) == 10:
            return date.fromisoformat(raw)
        value = datetime.fromisoformat(raw)
        zone = ZoneInfo(core.timezone)
        if value.tzinfo is None:
            value = value.replace(tzinfo=zone)
        return value.astimezone(zone).date()
    except (ValueError, TypeError, OverflowError):
        raise ValueError('topic_summary_invalid_source_date:' + str(card['id'])) from None


def next_run_after(now, core, daily):
    local = now.astimezone(ZoneInfo(core.timezone))
    month = local.strftime('%Y-%m')
    run = daily.scheduled_at(date.fromisoformat(month + '-03'), core)
    if run <= now:
        run = daily.scheduled_at(date.fromisoformat(next_month(month) + '-03'), core)
    return run


def _split_window(rows, policy):
    """Keep dates together where possible, then minimize the size imbalance."""
    total = len(rows)
    limit = policy.maximum_cards
    if total <= limit:
        return [[card for _, card in rows]]
    parts = (total + limit - 1) // limit
    size, extra = divmod(total, parts)
    minimum = min(policy.minimum_cards, size)
    # Each possible cut leaves enough room for the remaining parts. Among
    # feasible cuts, keep whole days without leaving a very short part.
    costs = {0: (0, 0)}
    boundaries = []
    for part in range(1, parts + 1):
        target = size + (part <= extra)
        first = max(part * minimum, total - (parts - part) * limit)
        last = min(part * limit, total - (parts - part) * minimum)
        next_costs, parents = {}, {}
        for end in range(first, last + 1):
            same_day = end < total and rows[end - 1][0] == rows[end][0]
            splits, imbalance, start = min(
                (cost[0] + same_day, cost[1] + (end - start - target) ** 2, start)
                for start, cost in costs.items() if minimum <= end - start <= limit
            )
            next_costs[end] = (splits, imbalance)
            parents[end] = start
        costs = next_costs
        boundaries.append(parents)

    groups, end = [], total
    for parents in reversed(boundaries):
        start = parents[end]
        groups.append([card for _, card in rows[start:end]])
        end = start
    return list(reversed(groups))


def plan_windows(cards, *, cycle_month, core, policy, deferred=None):
    """Accumulate complete months; rejected windows must extend into a later month."""
    deferred = deferred or {}
    buckets = defaultdict(list)
    for card in cards:
        day = event_date(card, core)
        month = day.strftime('%Y-%m')
        if month < cycle_month:
            buckets[month].append((day, card))
    last_closed = previous_month(cycle_month)
    moments = set(buckets) | {month for month in deferred.values() if month <= last_closed}
    windows, accumulated, start = [], [], None
    earliest_end = ''
    for month in sorted(moments):
        rows = sorted(buckets[month], key=lambda pair: (pair[0], pair[1]['id']))
        if start is None and rows:
            start = month
        accumulated.extend(rows)
        earliest_end = max([earliest_end] + [deferred.get(card['id'], '') for _, card in rows])
        if len(accumulated) >= policy.minimum_cards and month >= earliest_end:
            windows.extend(dict(start_month=start, end_month=month, state='ready', cards=group)
                           for group in _split_window(accumulated, policy))
            accumulated, start, earliest_end = [], next_month(month), ''
    if accumulated:
        windows.append(dict(start_month=start, end_month=last_closed, state='waiting',
                            cards=[card for _, card in accumulated]))
    return windows
