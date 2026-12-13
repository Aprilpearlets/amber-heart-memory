const PLATFORMS = "/api/model-platforms";
export const MODEL_ROLES_PATH = "/api/model-roles";
const TABS = [["platforms", "平台"], ["chat", "聊天模型"], ["work", "后台工作模型"]];
const ROLE_GROUPS = [
  ["整理记忆", ["summary", "diary", "extraction", "recent_notes_tidy", "receipt_judge", "image_description"]],
  ["找记忆", ["sentinel", "keyword", "final_rerank"]],
];
// One plain line under each role, so people know what the model is used for.
// Rows that set more than one role at once: card extraction and topic summaries share one model.
const LINKED_ROLES = {extraction: ["topic_summary"]};
const ROLE_LABELS = {extraction: "记忆卡"};
const ROLE_NOTES = {
  summary: "聊天多了，把前面的对话压成摘要",
  diary: "每天生成一篇日记",
  extraction: "生成待审核的记忆",
  recent_notes_tidy: "整理记忆书签",
  receipt_judge: "每晚补判 TA 用到了哪些记忆",
  image_description: "把图片转成文字记下，要选能识图的模型",
  sentinel: "把你没说全的话补完整再找记忆",
  keyword: "从你的话里找出搜记忆用的词；开了哨兵时由哨兵代劳",
  final_rerank: "从搜到的记忆里挑出这一轮要用的",
};
const $ = (selector, parent) => parent.querySelector(selector);
const $$ = (selector, parent) => [...parent.querySelectorAll(selector)];
const platformPath = (platform) => `${PLATFORMS}/${encodeURIComponent(platform.id)}`;
const matches = (model, search) => model.toLowerCase().includes(search.trim().toLowerCase());
const modelInput = 'maxlength="256" autocomplete="off" autocapitalize="off" spellcheck="false"';
const keyInput = '<label>API Key<input name="api_key" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" required></label>';
const feedback = '<p class="model-feedback meta" role="status"></p>';

export async function modelSettingsPage(main, deps) {
  const {api, esc, state, epoch, message, busy, allowLeave, popupDialog, recallReason, healthPath} = deps;
  const current = () => state.epoch === epoch;
  const [platforms, roles, settings, health] = await Promise.all([
    ...[PLATFORMS, MODEL_ROLES_PATH, "/api/model-configuration/status"].map((path) => api(path, {notifyAuth: current})),
    healthPath ? api(healthPath, {notifyAuth: current}).catch(() => ({problems: []})) : {problems: []},
  ]);
  // Recall steps that keep failing, keyed by the row that can fix them.
  const failing = {};
  for (const problem of health.problems || []) {
    const key = {cleaning: "keyword", llm_rerank: "final_rerank", embedding: "嵌入", document_rerank: "第一级精排"}[problem.step];
    if (key) failing[key] = recallReason(problem.code);
  }
  if (!current()) return;

  main.innerHTML = `<div class="model-settings"><div class="model-tabs" role="tablist" aria-label="模型配置">${TABS.map(([id, label]) =>
    `<button type="button" id="model-tab-${id}" role="tab" aria-controls="model-panel-${id}">${label}</button>`).join("")}</div>${TABS.map(([id]) =>
    `<div class="model-panel" id="model-panel-${id}" role="tabpanel" aria-labelledby="model-tab-${id}" hidden></div>`).join("")}</div>`;
  const tabs = $$("[role=tab]", main);
  let tab, panel;

  function notify(note, text, error = false, ok = false) {
    note.textContent = text;
    note.classList.toggle("error", error);
    note.classList.toggle("ok", ok);
  }

  async function run(container, note, progress, work) {
    if (state.busy) return false;
    busy(container, true);
    notify(note, progress);
    try {
      await work();
      return true;
    } catch (error) {
      notify(note, error.message, true);
      return false;
    } finally {
      busy(container, false);
    }
  }

  function modelDialog(title) {
    const [dialog, close] = popupDialog("model-settings-dialog", () => {});
    dialog.classList.add("model-dialog");
    dialog.setAttribute("aria-labelledby", "model-dialog-title");
    dialog.innerHTML = `<h2 id="model-dialog-title">${esc(title)}</h2>`;
    return [dialog, close];
  }

  function editCredentials(platform) {
    const [dialog, close] = modelDialog(platform ? `更换 ${platform.name} 的 key` : "添加平台");
    dialog.insertAdjacentHTML("beforeend", `<form>${platform ? "" : `
      <label>名称<input name="name" required aria-describedby="model-platform-name-hint"></label>
      <p class="meta model-name-hint" id="model-platform-name-hint">名称不能含 /，创建后不能改名。</p>
      <label>接口地址<input name="base_url" type="url" required placeholder="https://example.com/v1" autocapitalize="off" spellcheck="false"></label>`}
      ${keyInput}${feedback}<div class="model-actions model-actions-end"><button type="button" data-cancel>取消</button><button class="primary" type="submit">保存</button></div></form>`);
    const form = $("form", dialog), note = $(".model-feedback", form);
    $("[data-cancel]", form).onclick = close;
    form.onsubmit = async (event) => {
      event.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      if (!await run(form, note, "保存中…", async () => {
        const result = await api(platform ? `${platformPath(platform)}/key` : PLATFORMS,
          {method: platform ? "PUT" : "POST", body});
        if (platform) Object.assign(platform, result);
        else platforms.push(result);
      })) return;
      close();
      renderPlatforms();
      message(platform ? "key 已更新" : "平台已添加");
    };
    dialog.showModal();
  }

  function renderPlatforms() {
    panel.innerHTML = `<div class="settings-groups">${platforms.map((platform) => `
      <section class="settings-group model-platform-card" data-platform="${esc(platform.id)}">
        <div class="model-chat-head"><h2>${esc(platform.name)}${platform.is_default ? '<span class="model-default">默认</span>' : ""}</h2>
        ${platform.is_default ? "" : '<button type="button" class="model-link" data-default>设为默认</button>'}</div>
        <div class="setting-row"><span>接口地址</span><span class="setting-current">${esc(platform.base_url)}</span></div>
        <div class="setting-row"><span>API Key</span><span class="setting-current">••••${esc(platform.key_last4)}</span></div>
        <div class="model-detail-buttons">
          <button type="button" data-test>测试连接</button>
          <button type="button" data-key>改 key</button>
          <button type="button" class="model-danger" data-delete>删除平台</button>
        </div>
        ${feedback}<form class="model-inline-form model-test-form" hidden>
        <input name="model" aria-label="测试模型名" placeholder="填一个模型名" ${modelInput} required>
        <button type="submit">再试一次</button></form></section>`).join("")}</div>
      <button type="button" class="model-link model-add-platform-link" data-add>＋ 添加平台</button>`;
    $("[data-add]", panel).onclick = () => editCredentials();
    $$("[data-platform]", panel).forEach((card, index) => {
      const platform = platforms[index];
      const path = platformPath(platform);
      const note = $(".model-feedback", card), testForm = $(".model-test-form", card);
      const test = (model) => run(card, note, "正在测试…", async () => {
        const result = await api(`${path}/test`, {method: "POST", body: model ? {model} : {}});
        if (result.ok) {
          testForm.hidden = true;
          notify(note, "✓ 连接正常", false, true);
        } else if (result.code === "model_list_unavailable") {
          testForm.hidden = false;
          notify(note, "! 拉不到模型列表，可以填一个模型名再试。", true);
        } else {
          notify(note, `! 连接失败（${recallReason(result.code)}）`, true);
        }
      });
      $("[data-test]", card).onclick = () => test();
      testForm.onsubmit = (event) => {
        event.preventDefault();
        const model = testForm.elements.model.value.trim();
        if (model) test(model);
      };
      $("[data-key]", card).onclick = () => editCredentials(platform);
      const setDefault = $("[data-default]", card);
      if (setDefault) setDefault.onclick = async () => {
        if (await run(card, note, "保存中…", async () => {
          const selected = await api(`${path}/default`, {method: "PUT", body: {}});
          platforms.forEach((item) => { item.is_default = item.id === selected.id; });
        })) {
          renderPlatforms();
          message("已设为默认平台");
        }
      };
      $("[data-delete]", card).onclick = async () => {
        if (!window.confirm(`删除「${platform.name}」？`)) return;
        if (await run(card, note, "正在删除…", async () => {
          await api(path, {method: "DELETE", body: {}});
          platforms.splice(platforms.indexOf(platform), 1);
        })) {
          renderPlatforms();
          message("平台已删除");
        }
      };
    });
  }

  function renderChat() {
    if (!platforms.length) {
      panel.innerHTML = '<p class="empty">先添加一个模型平台。</p>';
      return;
    }
    panel.innerHTML = `<p class="model-chat-hint muted" role="status"></p><div class="settings-groups">${platforms.map((platform) => `
      <section class="settings-group model-chat-group" data-chat="${esc(platform.id)}">
        <div class="model-chat-head"><h2>${esc(platform.name)}</h2>
        <button type="button" class="model-link" aria-expanded="false" aria-controls="chat-edit-${esc(platform.id)}" data-edit>编辑</button></div>
        <div class="model-chat-selected" data-selection></div>
        <div id="chat-edit-${esc(platform.id)}" class="model-chat-editor" hidden>
        <input type="search" class="model-chat-search" aria-label="搜索或手填模型名" placeholder="搜索，或输入模型名加入" ${modelInput}>
        ${feedback}<div class="model-options" role="group" aria-label="模型列表"></div>
        <div class="model-chat-foot"><button type="button" class="model-link" data-refresh>重新获取</button>
        <button type="button" class="primary" data-save disabled>保存</button></div>
        </div></section>`).join("")}</div>`;
    const dirty = new Set();
    const hint = $(".model-chat-hint", panel);
    const syncHint = () => {
      const empty = platforms.every((item) => item.chat_models.length === 0);
      hint.hidden = !empty;
      hint.textContent = !empty ? "" : platforms.some((item) => item.is_default)
        ? "所有平台都没勾选模型时，聊天应用会获取默认平台的全部模型。"
        : "还没有勾选模型。设定默认平台后，聊天应用会获取该平台的全部模型。";
    };
    syncHint();
    $$("[data-chat]", panel).forEach((card, index) => {
      const platform = platforms[index];
      const checked = new Set(platform.chat_models);
      const manual = new Set();
      const selected = $("[data-selection]", card), note = $(".model-feedback", card);
      const edit = $("[data-edit]", card), editor = $(".model-chat-editor", card);
      const search = $(".model-chat-search", editor), list = $(".model-options", editor);
      const save = $("[data-save]", editor), refresh = $("[data-refresh]", editor);
      const known = () => [...new Set([...platform.available_models, ...platform.chat_models, ...manual])];
      const showSaved = () => {
        selected.innerHTML = platform.chat_models.length
          ? platform.chat_models.map((model) => `<div class="setting-row">${esc(model)}</div>`).join("")
          : '<p class="meta model-chat-none">未勾选模型</p>';
      };
      const draw = () => {
        const typed = search.value.trim();
        const filtered = known().filter((model) => matches(model, typed));
        const addRow = typed && !known().includes(typed)
          ? `<button type="button" class="model-add-manual" data-manual>加入「${esc(typed)}」</button>` : "";
        list.innerHTML = addRow + (filtered.length
          ? filtered.map((model) => `<label class="check"><input type="checkbox" value="${esc(model)}" ${checked.has(model) ? "checked" : ""}><span>${esc(model)}</span></label>`).join("")
          : addRow ? "" : '<p class="meta">还没有模型。可以重新获取，或输入模型名加入。</p>');
      };
      const markDirty = () => {
        const changed = checked.size !== platform.chat_models.length || platform.chat_models.some((model) => !checked.has(model));
        if (changed) dirty.add(platform.id);
        else dirty.delete(platform.id);
        state.dirty = dirty.size > 0;
        save.disabled = !changed;
      };
      const addManual = () => {
        const model = search.value.trim();
        if (!model) return;
        if (!known().includes(model)) manual.add(model);
        checked.add(model);
        search.value = "";
        draw();
        markDirty();
      };
      const fetchModels = async () => {
        if (await run(editor, note, "正在获取模型…", async () => {
          Object.assign(platform, await api(`${platformPath(platform)}/models/refresh`, {method: "POST", body: {}}));
        })) {
          draw();
          notify(note, "");
        }
      };
      const setOpen = (open) => {
        editor.hidden = !open;
        selected.hidden = open;
        edit.textContent = open ? "收起" : "编辑";
        edit.setAttribute("aria-expanded", String(open));
        if (open && !platform.available_models.length) fetchModels();
      };
      showSaved();
      draw();
      edit.onclick = () => setOpen(editor.hidden);
      search.oninput = draw;
      search.onkeydown = (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (search.value.trim() && !known().includes(search.value.trim())) addManual();
      };
      list.onclick = (event) => { if (event.target.closest("[data-manual]")) addManual(); };
      list.onchange = (event) => {
        const box = event.target;
        if (box.checked) checked.add(box.value);
        else checked.delete(box.value);
        markDirty();
      };
      refresh.onclick = fetchModels;
      save.onclick = async () => {
        if (!await run(editor, note, "保存中…", async () => {
          Object.assign(platform, await api(`${platformPath(platform)}/chat-models`, {
            method: "PUT", body: {models: [...checked]},
          }));
        })) return;
        showSaved();
        syncHint();
        markDirty();
        setOpen(false);
        message("已保存");
        edit.focus();
      };
    });
  }

  function chooseModel(platform, choose) {
    const [dialog, close] = modelDialog(`选择 ${platform.name} 的模型`);
    dialog.insertAdjacentHTML("beforeend", `<form><label>搜索或手填模型名
      <input type="search" name="model" ${modelInput}></label><div class="model-options" role="group" aria-label="模型列表"></div>
      ${feedback}<div class="model-actions"><button type="button" data-refresh>获取模型</button>
      <button type="button" class="quiet model-picker-cancel" data-cancel>取消</button>
      <button class="primary" type="submit" disabled>使用手填模型</button></div></form>`);
    const form = $("form", dialog), search = form.elements.model;
    const list = $(".model-options", form), save = $("[type=submit]", form), note = $(".model-feedback", form);
    const finish = (model) => { close(); choose(model); };
    const draw = () => {
      const models = [...new Set([...platform.available_models, ...platform.chat_models])].filter((model) => matches(model, search.value));
      list.innerHTML = models.length ? models.map((model) => `<button type="button" data-name="${esc(model)}">${esc(model)}</button>`).join("")
        : `<p class="meta">${search.value ? "没有匹配的模型" : "还没有模型，可以获取或手填。"}</p>`;
      save.disabled = !search.value.trim();
    };
    search.oninput = draw;
    list.onclick = (event) => { if (event.target.dataset.name) finish(event.target.dataset.name); };
    form.onsubmit = (event) => {
      event.preventDefault();
      if (search.value.trim()) finish(search.value.trim());
    };
    $("[data-cancel]", form).onclick = close;
    $("[data-refresh]", form).onclick = async () => {
      if (await run(form, note, "正在获取…", async () => {
        Object.assign(platform, await api(`${platformPath(platform)}/models/refresh`, {method: "POST", body: {}}));
      })) {
        draw();
        notify(note, "");
      }
    };
    draw();
    dialog.showModal();
    if (!platform.available_models.length) $("[data-refresh]", form).click();
  }

  function renderWork() {
    const MORE = "__more__:";
    // One native picker per row, laid invisibly over the row: tapping opens the
    // phone's own list, the row keeps showing model + platform in two lines.
    const optionsFor = (current) => {
      const choices = [];
      const groups = platforms.map((platform, index) => {
        const all = [...new Set([...platform.available_models, ...platform.chat_models])];
        const shown = all.length > 40 ? [...new Set(platform.chat_models)] : all;
        if (current && current.platform_id === platform.id && current.model && !shown.includes(current.model)) shown.unshift(current.model);
        const options = shown.map((model) => {
          choices.push([platform.id, model]);
          return `<option value="${choices.length - 1}">${esc(model)}</option>`;
        }).join("");
        return `<optgroup label="${esc(platform.name)}">${options}<option value="${MORE}${index}">搜索或手填…</option></optgroup>`;
      }).join("");
      return [choices, groups];
    };
    const display = (platformId, model, empty) => {
      const platform = platforms.find((item) => item.id === platformId);
      return platform && model
        ? `<span class="model-current"><span class="model-current-name">${esc(model)}</span><span class="model-current-platform">${esc(platform.name)}</span></span>`
        : `<span class="setting-current">${empty}</span>`;
    };
    const row = (name, backup) => {
      const role = roles[name];
      const platformId = backup ? role.backup_platform_id : role.platform_id;
      const model = backup ? role.backup_model : role.model;
      const pickerName = role.label.endsWith("模型") ? role.label : `${role.label}模型`;
      const alert = !backup && failing[name];
      const note = backup ? "" : alert
        ? `<span class="model-role-note model-alert-note">最近一直失败：${esc(alert)}</span>`
        : `<span class="model-role-note">${ROLE_NOTES[name] || ""}</span>`;
      return `<div class="setting-row model-role-row" data-role="${name}" data-backup="${backup ? 1 : 0}">
        <span class="model-role-label"><span${alert ? ' class="model-alert-dot"' : ""}>${esc(ROLE_LABELS[name] || role.label)}</span>${note}</span><span class="setting-end">${display(platformId, model, backup ? "不用" : "未设置")}
        <span class="setting-chevron model-role-caret" aria-hidden="true">›</span></span>
        <select class="model-role-select" aria-label="${esc(backup ? `${role.label}备用模型` : pickerName)}"></select></div>`;
    };
    const installed = [["嵌入", settings.embedding_model], ["第一级精排", settings.document_rerank_model]];
    const backups = Object.keys(roles).filter((name) => roles[name].supports_backup);
    panel.innerHTML = `<div class="settings-groups">${ROLE_GROUPS.map(([title, names]) => `<section class="settings-group">
      <h2>${title}</h2>${names.map((name) => row(name, false)).join("")}</section>`).join("")}
      <section class="settings-group"><h2>备用模型<span class="model-group-note">主模型调用失败时，换它再试一次</span></h2>${backups.map((name) => row(name, true)).join("")}</section>
      <section class="settings-group"><h2>安装时设定</h2>${installed.map(([label, model]) => `<div class="setting-row model-installed">
        <span class="model-role-label"><span${failing[label] ? ' class="model-alert-dot"' : ""}>${label}</span>${failing[label]
          ? `<span class="model-role-note model-alert-note">最近一直失败：${esc(failing[label])}。要改 .env 后重新运行 ./install.sh</span>` : ""}</span>
        <span class="setting-current">${esc(model || "未设置")}</span></div>`).join("")}</section></div>`;

    const save = async (name, change) => {
      const role = roles[name];
      let body = {platform_id: role.platform_id, model: role.model,
        backup_platform_id: role.backup_platform_id, backup_model: role.backup_model, ...change};
      if (!body.platform_id) body = {platform_id: null, model: null, backup_platform_id: null, backup_model: null};
      try {
        Object.assign(roles[name], await api(`${MODEL_ROLES_PATH}/${name}`, {method: "PUT", body}));
        for (const linked of LINKED_ROLES[name] || []) {
          Object.assign(roles[linked], await api(`${MODEL_ROLES_PATH}/${linked}`, {method: "PUT",
            body: {platform_id: body.platform_id, model: body.model, backup_platform_id: null, backup_model: null}}));
        }
        message("已保存");
      } catch (error) {
        message(error.message);
      }
      const scroll = window.scrollY;
      renderWork();
      window.scrollTo(0, scroll);
    };
    $$(".model-role-row", panel).forEach((item) => {
      const name = item.dataset.role, backup = item.dataset.backup === "1";
      const role = roles[name], select = $("select", item);
      const current = backup ? {platform_id: role.backup_platform_id, model: role.backup_model} : {platform_id: role.platform_id, model: role.model};
      const [choices, groups] = optionsFor(current);
      select.innerHTML = `<option value="">${backup ? "不用备用模型" : "未设置"}</option>${groups}`;
      const selectedIndex = choices.findIndex(([id, model]) => id === current.platform_id && model === current.model);
      select.value = selectedIndex >= 0 ? String(selectedIndex) : "";
      if (backup && !role.platform_id) select.disabled = true;
      const apply = (platformId, model) => save(name, backup
        ? {backup_platform_id: platformId, backup_model: model}
        : {platform_id: platformId, model});
      select.onchange = () => {
        const value = select.value;
        if (value.startsWith(MORE)) {
          select.value = selectedIndex >= 0 ? String(selectedIndex) : "";
          const platform = platforms[Number(value.slice(MORE.length))];
          chooseModel(platform, (model) => apply(platform.id, model));
          return;
        }
        if (!value) apply(null, null);
        else apply(...choices[Number(value)]);
      };
    });
  }

  async function selectTab(id, focus = false) {
    if (id === tab) return;
    if (tab && !await allowLeave()) return;
    if (panel) {
      panel.hidden = true;
      panel.replaceChildren();
    }
    state.dirty = false;
    tab = id;
    tabs.forEach((button) => {
      const selected = button.id === `model-tab-${id}`;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
      if (selected && focus) button.focus();
    });
    panel = $(`#model-panel-${id}`, main);
    ({platforms: renderPlatforms, chat: renderChat, work: renderWork})[id]();
    panel.hidden = false;
    window.scrollTo(0, 0);
  }

  tabs.forEach((button, index) => {
    button.onclick = () => selectTab(TABS[index][0]);
    button.onkeydown = (event) => {
      const next = {ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
        Home: 0, End: tabs.length - 1}[event.key];
      if (next === undefined) return;
      event.preventDefault();
      selectTab(TABS[next][0], true);
    };
  });
  const requested = new URLSearchParams(location.search).get("chapter");
  await selectTab(TABS.some(([id]) => id === requested) ? requested : "platforms");
}
