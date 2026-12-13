import asyncio
from hashlib import sha256
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from psycopg import sql
from psycopg.errors import InsufficientPrivilege

from memory_core.models.model_config import ModelRole
from memory_core.storage.config import Settings
from memory_core.storage.db import connect
from memory_core.storage.install import install
from memory_core.testing.provider_server import ProviderServer
from memory_core.tests.support import DatabaseTestCase
from memory_web.admin.password import write_password
from memory_web.app import create_app
from memory_web.install import MIGRATION, MIGRATION_2, MIGRATION_3, fingerprint, install_web
from memory_web.models.role_config import BACKUP_ROLES, ROLE_LABELS, removable_model_env
from memory_web.testing.fake_upstream import FakeUpstream


ORIGIN = "https://models.example.test"
PASSWORD = "synthetic admin"
MAIN_KEY = "synthetic-main-credential"
PLATFORMS = "/api/model-platforms"
ROLES = "/api/model-roles"


class ModelConfigurationTests(DatabaseTestCase):
    def setUp(self):
        super().setUp()
        self.addCleanup(super().tearDown)
        directory = self.enterContext(TemporaryDirectory())
        password = Path(directory) / "password.hash"
        write_password(password, PASSWORD)
        self.master = Fernet.generate_key().decode()
        self.env = dict(MEMORY_DSN=self.app, MEMORY_CONFIG_DSN=self.owner,
            MEMORY_WEB_ORIGIN=ORIGIN, MEMORY_WEB_PASSWORD_FILE=str(password),
            MEMORY_ACCESS_KEY_MASTER_KEY=self.master, MEMORY_UPDATE_CHECK="false")
        self.origin = {"Origin": ORIGIN}
        install(self.owner, Settings(3))

    def tearDown(self):
        pass

    def build(self, **env):
        with patch.dict(os.environ, self.env | env, clear=True):
            app = create_app()
        client = TestClient(app, base_url=ORIGIN)
        self.addCleanup(client.close)
        return app, client

    def login(self, client):
        response = client.post("/api/login", headers=self.origin, json={"password": PASSWORD})
        self.assertEqual(response.status_code, 200, response.text)
        return self.origin | {"X-CSRF-Token": response.json()["csrf"]}

    def install_v3(self):
        migrations = (MIGRATION, MIGRATION_2, MIGRATION_3)
        with connect(self.owner) as connection:
            for migration in migrations:
                connection.execute(migration.read_text())
            connection.execute("GRANT USAGE ON SCHEMA memory_web TO memory_app")
            connection.execute("""GRANT SELECT,INSERT,UPDATE,DELETE ON
                memory_web.admin_sessions,memory_web.admin_login_attempts TO memory_app""")
            connection.execute("GRANT SELECT ON memory_web.space_access_keys TO memory_app")
            record = dict(version=3, catalog=fingerprint(connection), application_role="memory_app",
                migration=sha256(MIGRATION.read_bytes()).hexdigest(),
                migration_2=sha256(MIGRATION_2.read_bytes()).hexdigest(),
                migration_3=sha256(MIGRATION_3.read_bytes()).hexdigest())
            connection.execute(sql.SQL("COMMENT ON SCHEMA memory_web IS {}").format(sql.Literal(json.dumps(record))))

    def test_upgrade_and_migrate_all_roles_from_main_upstream_once(self):
        self.install_v3()
        self.assertTrue(install_web(self.owner))
        self.assertFalse(install_web(self.owner))
        with connect(self.app) as connection:
            with self.assertRaises(InsufficientPrivilege), connection.transaction():
                connection.execute("DELETE FROM memory_web.model_platforms")
        main = "https://openrouter.ai/api/v1"
        env = {f"MEMORY_{name.upper()}_MODEL": f"primary/{name}" for name in ROLE_LABELS}
        env.update({f"MEMORY_{name.upper()}_BACKUP_MODEL": f"backup/{name}" for name in BACKUP_ROLES})
        app, client = self.build(**env, MEMORY_UPSTREAM_BASE_URL=main, MEMORY_UPSTREAM_API_KEY=MAIN_KEY)
        self.login(client)
        response = client.get(PLATFORMS)
        platform, = response.json()
        self.assertEqual((platform["name"], platform["is_default"], platform["key_last4"]),
            ("OpenRouter", True, MAIN_KEY[-4:]))
        self.assertNotIn(MAIN_KEY, response.text)
        roles = client.get(ROLES).json()
        self.assertIsNone(roles["sentinel"]["platform_id"])
        self.assertEqual(app.state.model_config.models_for("sentinel"), (ModelRole(), ModelRole()))
        for name in ROLE_LABELS.keys() - {"sentinel"}:
            self.assertEqual(roles[name]["platform_id"], platform["id"])
            primary, backup = app.state.model_config.models_for(name)
            self.assertEqual(primary, ModelRole(f"primary/{name}", main, MAIN_KEY))
            expected = ModelRole(f"backup/{name}", main, MAIN_KEY) if name in BACKUP_ROLES else ModelRole()
            self.assertEqual(backup, expected)
        with connect(self.app) as connection:
            ciphertext = connection.execute("SELECT ciphertext FROM memory_web.model_platforms").fetchone()["ciphertext"]
        self.assertNotIn(MAIN_KEY, ciphertext)
        self.assertEqual(Fernet(self.master.encode()).decrypt(ciphertext.encode()).decode(), MAIN_KEY)

        # Bad stale role values would previously fail validation during startup.
        restarted, _ = self.build(MEMORY_KEYWORD_BASE_URL="stale-bad-url", MEMORY_DIARY_MODEL="changed")
        self.assertEqual(restarted.state.model_config.models_for("diary"), app.state.model_config.models_for("diary"))
        self.assertEqual(restarted.state.model_config.models_for("keyword"), app.state.model_config.models_for("keyword"))

    def test_fresh_install_deduplicates_dedicated_platforms_by_address_and_key(self):
        self.assertTrue(install_web(self.owner))
        other = "https://api.deepseek.com/v1"
        env = dict(MEMORY_UPSTREAM_BASE_URL="https://main.example.test/v1", MEMORY_UPSTREAM_API_KEY=MAIN_KEY,
            MEMORY_DIARY_MODEL="diary", MEMORY_DIARY_BACKUP_MODEL="spare", MEMORY_DIARY_BASE_URL=other,
            MEMORY_DIARY_API_KEY="synthetic-other-key", MEMORY_KEYWORD_MODEL="keyword",
            MEMORY_KEYWORD_BASE_URL=other, MEMORY_KEYWORD_API_KEY="synthetic-other-key",
            MEMORY_FINAL_RERANK_MODEL="rerank", MEMORY_FINAL_RERANK_BASE_URL=other,
            MEMORY_FINAL_RERANK_API_KEY="synthetic-different-key")
        app, client = self.build(**env)
        self.login(client)
        self.assertEqual({row["name"] for row in client.get(PLATFORMS).json()},
            {"main.example.test", "DeepSeek", "DeepSeek-2"})
        roles = client.get(ROLES).json()
        diary, keyword, rerank = (roles[name]["platform_id"] for name in ("diary", "keyword", "final_rerank"))
        self.assertEqual(diary, keyword)
        self.assertNotEqual(diary, rerank)
        self.assertEqual(roles["diary"]["backup_platform_id"], diary)
        self.assertEqual(app.state.model_config.models_for("diary"), (
            ModelRole("diary", other, "synthetic-other-key"), ModelRole("spare", other, "synthetic-other-key"),
        ))
        self.assertEqual(app.state.model_config.models_for("final_rerank")[0],
            ModelRole("rerank", other, "synthetic-different-key"))

    def test_authenticated_api_updates_the_next_call_and_blocks_referenced_deletes(self):
        install_web(self.owner)
        with ProviderServer() as primary, ProviderServer() as secondary:
            app, client = self.build(MEMORY_UPSTREAM_BASE_URL=primary.url, MEMORY_UPSTREAM_API_KEY=MAIN_KEY,
                MEMORY_KEYWORD_MODEL="before", MEMORY_SUMMARY_MODEL="summary")
            self.assertEqual(client.get(PLATFORMS).status_code, 401)
            headers = self.login(client)
            self.assertEqual(client.post(PLATFORMS, json={}, headers=self.origin).status_code, 403)
            data = dict(name="bad/platform", base_url=secondary.url, api_key="secondary-key-secret")
            self.assertEqual(client.post(PLATFORMS, json=data, headers=headers).status_code, 400)
            response = client.post(PLATFORMS, json=data | {"name": "Secondary"}, headers=headers)
            self.assertEqual(response.status_code, 201, response.text)
            self.assertNotIn(data["api_key"], response.text)
            secondary_id = response.json()["id"]
            path = f"{PLATFORMS}/{secondary_id}"
            providers = app.state.proxy.context.models
            providers.clean_query("合成输入", prompt="合成提示")
            self.assertEqual(primary.requests[-1]["body"]["model"], "before")
            self.assertEqual(primary.requests[-1]["authorization"], f"Bearer {MAIN_KEY}")
            response = client.put(ROLES + "/keyword", headers=headers,
                json=dict(platform_id=secondary_id, model="after"))
            self.assertEqual(response.status_code, 200, response.text)
            response = client.put(path + "/key", headers=headers, json=dict(api_key="updated-key-secret"))
            self.assertEqual(response.status_code, 200, response.text)
            self.assertNotIn("updated-key-secret", response.text)
            with patch("memory_web.admin.model_configuration.connect", side_effect=AssertionError("unexpected DB read")):
                providers.clean_query("合成输入", prompt="合成提示")
            self.assertEqual(secondary.requests[-1]["body"]["model"], "after")
            self.assertEqual(secondary.requests[-1]["authorization"], "Bearer updated-key-secret")

            summary = client.get(ROLES).json()["summary"]
            response = client.put(ROLES + "/summary", headers=headers,
                json=dict(platform_id=summary["platform_id"], model=summary["model"],
                    backup_platform_id=secondary_id, backup_model=summary["model"]))
            self.assertEqual(response.status_code, 200, response.text)
            primary.hook = lambda path, body: (503, {"error": {"message": MAIN_KEY}})
            result = asyncio.run(app.state.proxy.summaries.model.summarize("合成提示", "合成材料"))
            self.assertEqual(result["model"], "summary")
            self.assertEqual([call["body"]["model"] for call in primary.requests[-2:]], ["summary", "summary"])
            self.assertEqual(secondary.requests[-1]["authorization"], "Bearer updated-key-secret")
            response = client.request("DELETE", path, headers=headers, json={})
            self.assertEqual(response.status_code, 409, response.text)
            self.assertEqual(set(response.json()["roles"]), {"summary", "keyword"})
            self.assertIn("摘要", response.json()["detail"])

    def test_test_and_refresh_models_hide_provider_errors_and_keep_manual_selection(self):
        install_web(self.owner)
        provider = FakeUpstream()
        self.addCleanup(provider.close)
        _, client = self.build(MEMORY_UPSTREAM_BASE_URL=provider.url, MEMORY_UPSTREAM_API_KEY=MAIN_KEY)
        headers = self.login(client)
        response = client.post(PLATFORMS + "/test", headers=headers,
            json=dict(base_url=provider.url, api_key=MAIN_KEY))
        self.assertEqual(response.json(), {"ok": True, "method": "models"})
        self.assertNotIn(MAIN_KEY, response.text)
        path = PLATFORMS + "/" + client.get(PLATFORMS).json()[0]["id"]
        response = client.put(path + "/chat-models", headers=headers, json={"models": ["manual/id"]})
        self.assertEqual(response.json()["chat_models"], ["manual/id"])
        response = client.post(path + "/models/refresh", headers=headers, json={})
        self.assertEqual(response.json()["available_models"], ["synthetic-model"])
        self.assertEqual(response.json()["chat_models"], ["manual/id"])
        response = client.post(path + "/test", headers=headers, json={})
        self.assertEqual(response.json(), {"ok": True, "method": "models"})
        provider.models_error = MAIN_KEY
        response = client.post(path + "/test", headers=headers, json={"model": "fallback"})
        self.assertEqual(response.json(), {"ok": True, "method": "chat_completions"})
        self.assertEqual([call["path"] for call in provider.requests[-2:]], ["/v1/models", "/v1/chat/completions"])
        self.assertEqual(provider.requests[-1]["body"]["model"], "fallback")
        response = client.post(path + "/test", headers=headers, json={"model": "synthetic-error"})
        self.assertEqual(response.json(), {"ok": False, "code": "platform_test_http_429"})
        self.assertNotIn(MAIN_KEY, response.text)
        response = client.post(path + "/models/refresh", headers=headers, json={})
        self.assertEqual(response.status_code, 422)
        self.assertNotIn(MAIN_KEY, response.text)
        self.assertEqual(client.get(PLATFORMS).json()[0]["available_models"], ["synthetic-model"])
        response = client.post(PLATFORMS, headers=headers,
            json=dict(name="Spare", base_url=provider.url, api_key="synthetic-spare-key"))
        self.assertEqual(response.status_code, 201, response.text)
        spare = response.json()
        response = client.request("DELETE", path, headers=headers, json={})
        self.assertEqual(response.status_code, 200, response.text)
        remaining, = client.get(PLATFORMS).json()
        self.assertEqual(remaining["id"], spare["id"])
        self.assertFalse(remaining["is_default"])
        response = client.request("DELETE", PLATFORMS + "/" + spare["id"], headers=headers, json={})
        self.assertEqual(response.status_code, 200, response.text)
        _, restarted = self.build(MEMORY_UPSTREAM_BASE_URL=provider.url, MEMORY_UPSTREAM_API_KEY=MAIN_KEY)
        self.login(restarted)
        self.assertEqual(restarted.get(PLATFORMS).json(), [])

    def test_removable_env_depends_on_embedding_and_keeps_policies(self):
        fallback = removable_model_env(ModelRole("embedding"))
        standalone = removable_model_env(ModelRole("embedding", "https://embed.example.test/v1", "key"))
        self.assertEqual(set(standalone) - set(fallback), {"MEMORY_UPSTREAM_BASE_URL", "MEMORY_UPSTREAM_API_KEY"})
        self.assertIn("MEMORY_SUMMARY_BACKUP_MODEL", fallback)
        self.assertIn("MEMORY_FINAL_RERANK_MODEL", fallback)
        self.assertNotIn("MEMORY_DOCUMENT_RERANK_MODEL", standalone)
        self.assertNotIn("MEMORY_SUMMARY_TRIGGER_MESSAGES", standalone)

    def test_status_exposes_only_installed_model_names_to_admin(self):
        install_web(self.owner)
        path = "/api/model-configuration/status"
        env = dict(
            MEMORY_EMBEDDING_MODEL="synthetic-embedding",
            MEMORY_DOCUMENT_RERANK_MODEL="synthetic-rerank",
            MEMORY_UPSTREAM_BASE_URL="https://initial.example.test/v1",
            MEMORY_UPSTREAM_API_KEY=MAIN_KEY,
            MEMORY_DIARY_MODEL="synthetic-diary",
        )
        _, client = self.build(**env)
        self.assertEqual(client.get(path).status_code, 401)
        self.login(client)
        self.assertEqual(client.get(path).json(), {
            "embedding_model": "synthetic-embedding",
            "document_rerank_model": "synthetic-rerank",
        })
