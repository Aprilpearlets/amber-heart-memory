"""The managed roles and their legacy environment mappings."""

from functools import partial

from memory_core.models.model_config import ModelRole


ROLE_LABELS = {
    "summary": "摘要",
    "diary": "日记",
    "extraction": "抽卡",
    "keyword": "关键词",
    "final_rerank": "第二级精排",
    "receipt_judge": "回执补判",
    "topic_summary": "主题总结",
    "recent_notes_tidy": "书签整理",
    "image_description": "图片描述",
    "sentinel": "哨兵模型",
}
BACKUP_ROLES = {"summary", "diary", "image_description"}
WEB_ONLY_ROLES = {"sentinel"}
EMPTY_ROLE = ModelRole()
MAX_CHAT_MODEL_ID_LENGTH = 256


def legacy_role_models(settings, name):
    if name in WEB_ONLY_ROLES:
        return EMPTY_ROLE, EMPTY_ROLE
    if name == "keyword":
        primary = settings.recall_models.cleaner
    elif name == "final_rerank":
        primary = settings.recall_models.selector
    else:
        primary = ModelRole(*(getattr(settings, name + suffix) for suffix in ("_model", "_base_url", "_api_key")))
    primary = primary.resolve(settings.upstream_base_url, settings.upstream_api_key)
    backup = EMPTY_ROLE
    if name in BACKUP_ROLES:
        backup_name = getattr(settings, name + "_backup_model")
        if backup_name:
            backup = ModelRole(backup_name, primary.base_url, primary.api_key)
    return primary, backup


def role_reader(settings, name, model_config):
    if model_config is not None:
        return partial(model_config.models_for, name)
    models = legacy_role_models(settings, name)
    return lambda: models


def embedding_borrows_upstream(embedding):
    return bool(embedding.model and not embedding.base_url)


def removable_model_env(embedding):
    """Use the unresolved embedding role after the initial database import."""
    suffixes = ("MODEL", "BASE_URL", "API_KEY")
    names = [f"MEMORY_{name.upper()}_{suffix}" for name in ROLE_LABELS if name not in WEB_ONLY_ROLES for suffix in suffixes]
    names.extend(f"MEMORY_{name.upper()}_BACKUP_MODEL" for name in ROLE_LABELS if name in BACKUP_ROLES)
    if not embedding_borrows_upstream(embedding):
        names.extend(("MEMORY_UPSTREAM_BASE_URL", "MEMORY_UPSTREAM_API_KEY"))
    return names
