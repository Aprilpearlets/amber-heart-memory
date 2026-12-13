"""The sole defaults for public recall, matching the approved live behavior."""

from dataclasses import asdict, dataclass, field, fields
import os


_ENTITY_SEED_THRESHOLDS = {
    "gemini-embedding-2": 0.6119,
    "bge-m3": 0.4467,
}


@dataclass(frozen=True)
class RecallSettings:
    full_list_enabled: bool = field(default=True, metadata={"env": "MEMORY_RERANK_FULL_LIST_ENABLED"})
    tail_gate_enabled: bool = field(default=True, metadata={"env": "MEMORY_RERANK_TAIL_GATE_ENABLED"})
    exact_entity_gate_enabled: bool = field(default=False, metadata={"env": "MEMORY_RERANK_EXACT_ENTITY_GATE_ENABLED"})
    graph_entity_name_only_enabled: bool = field(default=False, metadata={"env": "MEMORY_GRAPH_ENTITY_NAME_ONLY_ENABLED"})
    evidence_enabled: bool = field(default=True, metadata={"env": "MEMORY_RERANK_EVIDENCE_ENABLED"})
    evidence_max_children: int = field(default=3, metadata={"env": "MEMORY_RERANK_EVIDENCE_MAX_CHILDREN"})
    evidence_max_title_chars: int = field(default=60, metadata={"env": "MEMORY_RERANK_EVIDENCE_MAX_TITLE_CHARS"})
    evidence_max_summary_chars: int = field(default=120, metadata={"env": "MEMORY_RERANK_EVIDENCE_MAX_SUMMARY_CHARS"})
    evidence_max_total_chars: int = field(default=480, metadata={"env": "MEMORY_RERANK_EVIDENCE_MAX_TOTAL_CHARS"})
    graph_enabled: bool = field(default=True, metadata={"env": "MEMORY_GRAPH_ENABLED"})
    graph_entity_seed_min_similarity: float = field(
        default=0.30, metadata={"env": "MEMORY_GRAPH_ENTITY_SEED_MIN_SIMILARITY"}
    )

    def __post_init__(self):
        for item in fields(self):
            value = getattr(self, item.name)
            if item.type is bool and type(value) is not bool:
                raise ValueError("召回开关必须是布尔值")
            if item.type is int and (type(value) is not int or value < 0):
                raise ValueError("命中依据上限必须是非负整数")
            if item.type is float and (type(value) not in (int, float) or not -1 <= value <= 1):
                raise ValueError(f"{item.metadata['env']} 必须是 -1 到 1 之间的数字")

    @classmethod
    def from_env(cls, environ=None, *, embedding_model=None):
        environ = os.environ if environ is None else environ
        if embedding_model is None:
            embedding_model = environ.get("MEMORY_EMBEDDING_MODEL", "")
        model_name = embedding_model.strip().casefold().rsplit("/", 1)[-1]
        values = {
            "graph_entity_seed_min_similarity": _ENTITY_SEED_THRESHOLDS.get(
                model_name, cls.graph_entity_seed_min_similarity
            )
        }
        for item in fields(cls):
            raw = environ.get(item.metadata["env"])
            if raw is None:
                continue
            if item.type is bool:
                values[item.name] = raw.strip().lower() in {"1", "true", "yes", "on"}
            elif item.type is float:
                if raw.strip():
                    try:
                        values[item.name] = float(raw)
                    except ValueError:
                        raise ValueError(f"{item.metadata['env']} 必须是 -1 到 1 之间的数字") from None
            else:
                try:
                    values[item.name] = max(0, int(raw))
                except ValueError:
                    pass
        return cls(**values)

    def as_dict(self):
        return asdict(self)

    @classmethod
    def environment_defaults(cls):
        defaults = cls()
        return {item.metadata["env"]: getattr(defaults, item.name) for item in fields(cls)}
