"""Explicit topic-summary role; no model is selected automatically."""

from memory_core.models.completion_model import CompletionModel, CompletionModelError
from .extraction_model import safe_usage
from .role_config import role_reader


class TopicSummaryModel:
    def __init__(self, settings, *, transport=None, fixed_models=None, model_config=None):
        self.read_roles = role_reader(settings, "topic_summary", model_config)
        self.transport, self.fixed_models = transport, fixed_models
        self.timeout = settings.topic_summary_timeout_seconds

    @property
    def role(self):
        role, _ = self.read_roles()
        return role

    @property
    def configured(self):
        role = self.role
        return bool(role.model and (self.fixed_models or role.configured))

    def generate(self, prompt, record):
        role = self.role
        try:
            if self.fixed_models is not None:
                result = dict(content=self.fixed_models.extract(prompt),model=role.model,usage=None)
            else:
                result = CompletionModel(endpoint=role.base_url,key=role.api_key,model=role.model,
                    role='topic_summary',transport=self.transport,timeout=self.timeout,
                    request_options=dict(temperature=0,max_tokens=32000)).complete_sync(prompt)
        except Exception as exc:
            record(dict(stage='topic_summary',model=role.model,state='failed',
                usage=safe_usage(getattr(exc,'usage',None)),
                code=exc.code if isinstance(exc,CompletionModelError) else 'topic_summary_call_failed'))
            raise
        record(dict(stage='topic_summary',model=result['model'],state='succeeded',usage=safe_usage(result['usage'])))
        return result['content']
