import {coreMemoryPage, memosPage} from "./memos.js?v=41";
import {importsPage} from "./imports.js?v=81";
import {readPersonaFile} from "./persona-file.js?v=1";
import {MANUAL} from "./manual.js?v=10";
import {MODEL_ROLES_PATH, modelSettingsPage} from "./model-settings.js?v=17";

const basePath = new URL(import.meta.url).pathname.replace(
  /\/static\/app\.js$/,
  "",
);
const appPath = (path) => basePath + path;
const pagePath = () => location.pathname.slice(basePath.length) || "/";
const root = document.querySelector("#app");
// Phones: hide the fixed bottom nav while the keyboard is up. Otherwise it stays
// pinned to the page frame and floats over the content (iOS) or leaves a gap (Android).
const TYPING_FIELD = 'input:not([type="checkbox"]):not([type="radio"]):not([type="date"]):not([type="file"]):not([type="hidden"]):not([readonly]), textarea:not([readonly])';
const isTypingField = (el) => !!el?.matches?.(TYPING_FIELD);
document.addEventListener("focusin", (event) => {
  if (isTypingField(event.target)) document.documentElement.classList.add("typing");
});
document.addEventListener("focusout", () => {
  // Moving straight to the next field keeps the nav hidden.
  setTimeout(() => {
    if (!isTypingField(document.activeElement)) document.documentElement.classList.remove("typing");
  }, 0);
});
// Android's back key closes the keyboard but leaves the field focused; watch the
// visible area so the nav returns when the keyboard goes, and hides if it comes back.
let keyboardSeen = false;
window.visualViewport?.addEventListener("resize", () => {
  const open = window.innerHeight - window.visualViewport.height > 120;
  if (open) {
    keyboardSeen = true;
    if (isTypingField(document.activeElement)) document.documentElement.classList.add("typing");
  } else if (keyboardSeen) {
    keyboardSeen = false;
    document.documentElement.classList.remove("typing");
  }
});
const labels = {
  external: "现实经历",
  shared: "共同赛博经历",
  dream: "睡梦",
  imagined: "想象 / 故事",
  stable: "稳定",
  disputed: "存疑",
  tier_0_exempt: "豁免层",
  tier_1_rule: "规则",
  tier_2_reflection: "反思",
  tier_3_semantic: "长期认识",
  tier_4_episode: "具体经历",
  tier_5_emotional: "情绪",
  pending: "待审核",
  structure_pending: "整理中",
  structure_failed: "整理失败",
  approved: "已收录",
  rejected: "已拒绝",
  atomic: "记忆卡片",
  topic_summary: "主题总结",
};
let state = {
  space: "",
  spaces: [],
  contract: null,
  csrf: "",
  page: "overview",
  pending: 0,
  memoryTopic: null,
  dirty: false,
  busy: false,
  epoch: 0,
  filter: "pending",
  fixed: false,
};
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const $ = (selector, parent = document) => parent.querySelector(selector);
const $$ = (selector, parent = document) => [
  ...parent.querySelectorAll(selector),
];
function uuidV4() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // Version 4.
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 9562 variant.
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
async function copyText(text, container = document.body) {
  try {
    if (typeof navigator.clipboard?.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch { /* Fall back when the browser denies clipboard access. */ }
  const previousFocus = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.readOnly = true;
  textarea.tabIndex = -1;
  textarea.style.cssText = "position: fixed; top: 0; left: 0; width: 1px; height: 1px; opacity: 0; pointer-events: none; font-size: 16px;";
  // A modal makes everything outside it inert, including a textarea in the body.
  container.append(textarea);
  try {
    textarea.focus({preventScroll: true});
    textarea.select();
    if (!document.execCommand("copy")) throw new Error("复制失败");
  } finally {
    textarea.remove();
    previousFocus?.focus({preventScroll: true});
  }
}
const encodedSpace = () => encodeURIComponent(state.space);
const url = (suffix) => `/api/spaces/${encodedSpace()}${suffix}`;
const NAV_PAGES = ["overview", "review", "memories", "conversations", "settings"];
const OVERVIEW_PAGES = ["diaries", "summaries", "core-memory", "bookmarks"];
const RETENTION_LABELS = {
  conversation_retention_days: "聊天原话",
  summary_retention_days: "及时摘要",
  diary_retention_days: "日记",
};
const SETTINGS_GROUPS = [
  ["连接", {
    "set-models": ["模型配置", "MODEL SETTINGS"],
    "set-key": ["访问钥匙", "ACCESS KEY"],
    "set-mcp": ["MCP 连接", "MCP CONNECTION"],
  }],
  ["TA 与你", {
    "set-persona": ["人设", "PERSONA"],
    "set-people": ["参与者", "PARTICIPANTS"],
    "set-together": ["相识日", "ANNIVERSARY"],
  }],
  ["记忆", {
    "set-import": ["导入", "BRING YOUR MEMORIES"],
    "set-retention": ["保留时间", "RETENTION"],
    "set-features": ["可选功能", "OPTIONAL FEATURES"],
    "set-export": ["导出记忆", "EXPORT"],
    "set-manual": ["记忆说明书", "MEMORY GUIDE"],
  }],
];
// Pages opened from inside another settings page; they are not listed on the settings home.
const SETTINGS_SUBPAGES = {"set-sentinel": ["叫法对照", "NICKNAMES", "set-features"]};
const SETTINGS_PAGES = Object.assign({}, ...SETTINGS_GROUPS.map(([, pages]) => pages), SETTINGS_SUBPAGES);
const PAGES = [...NAV_PAGES, ...OVERVIEW_PAGES, "imports"];
// Pages reached from the overview get a back arrow and keep the overview tab lit.
const FROM_OVERVIEW = OVERVIEW_PAGES;
const FROM_SETTINGS = [...Object.keys(SETTINGS_PAGES), "imports"];
const pageCache = new Map();
let pageDataRevision = 0;
const configurationViews = ["settings", "set-together", "set-people", "set-persona", "set-retention", "set-features", "set-sentinel", "core-memory"];
const configurationPages = [...configurationViews, "overview", "memories", "review", "imports"];
const reviewPages = ["review", "overview", "memories"];
const affectedPages = {
  configuration: configurationPages,
  participants: configurationPages,
  persona: configurationPages,
  retention: [...configurationPages, "summaries", "diaries", "conversations"],
  "auto-approval": configurationPages,
  "period-notes": [...configurationPages, "bookmarks"],
  sentinel: configurationPages,
  "core-memory": configurationPages,
  drafts: reviewPages,
  "topic-summaries": reviewPages,
  cards: reviewPages,
  diaries: ["diaries", "overview"],
  summaries: ["summaries"],
  conversations: ["conversations", "summaries", "overview", ...reviewPages],
  "recent-notes": ["bookmarks", "overview"],
  bookmarks: ["bookmarks", "overview"],
  imports: ["imports", ...reviewPages],
};
function clearPageCache() {
  pageCache.clear();
  pageDataRevision++;
}
function invalidatePageData(path, updated) {
  if (!state.space || !path.startsWith(url("/"))) return;
  const resource = path.slice(url("/").length).split(/[/?]/, 1)[0];
  const pages = affectedPages[resource];
  if (!pages) return;
  pageDataRevision++;
  for (const [key, entry] of pageCache) {
    if (pages.includes(entry.page)) pageCache.delete(key);
  }
  // Configuration writes return the same full document as the page read.
  if (updated && pages === configurationPages) {
    const data = new Map([[url("/configuration"), JSON.stringify(updated)]]);
    for (const page of configurationViews) pageCache.set(page, {page, variant: null, data});
  }
}
const LEGACY = {
  drafts: "review",
  cards: "memories",
  memos: "bookmarks",
  participants: "settings",
  topics: "settings",
};
const title = (page) =>
  ({
    overview: "概览",
    review: "待审核",
    memories: "记忆",
    conversations: "记录",
    imports: "导入",
    settings: "设置",
  })[page];
function pageFromPath() {
  const page = pagePath().slice(1).split("/")[0];
  if (page === "settings") {
    const section = "set-" + new URLSearchParams(location.search).get("section");
    if (Object.hasOwn(SETTINGS_PAGES, section)) return section;
    // These switches moved into “可选功能” in v0.8.0; keep old links working.
    if (section === "set-review" || section === "set-bookmarks") return "set-features";
  }
  if (page === "memories") {
    const tab = new URLSearchParams(location.search).get("tab");
    if (tab === "diaries" || tab === "conversations") return tab;
  }
  return LEGACY[page] || (PAGES.includes(page) ? page : "overview");
}
function pageURL(page, chapter) {
  if (Object.hasOwn(SETTINGS_PAGES, page)) {
    const section = "/settings?section=" + page.slice(4);
    return appPath((page === "set-manual" || page === "set-models") && chapter ? `${section}&chapter=${encodeURIComponent(chapter)}` : section);
  }
  return appPath("/" + page);
}
function message(text) {
  $("#notice").textContent = text;
  clearTimeout(message.timer);
  message.timer = setTimeout(() => ($("#notice").textContent = ""), 4500);
}
async function api(path, { method = "GET", body, file, notifyAuth = () => true } = {}) {
  if (method !== "GET") invalidatePageData(path);
  let response;
  try {
    response = await fetch(appPath(path), {
      method,
      credentials: "same-origin",
      headers:
        body === undefined && file === undefined
          ? {}
          : { "Content-Type": file ? "application/octet-stream" : "application/json", "X-CSRF-Token": state.csrf },
      body: file || (body === undefined ? undefined : JSON.stringify(body)),
    });
  } catch {
    const error = new Error("网络连接中断。编辑内容仍保留，请稍后重试。");
    error.network = true;
    throw error;
  }
  let data;
  try {
    data = await response.json();
  } catch {
    // The reply was cut off in transit, or a proxy answered with a non-JSON page.
    const error = new Error(
      response.ok
        ? "网络连接中断。编辑内容仍保留，请稍后重试。"
        : `服务器暂时没有正常响应（${response.status}），请稍后重试。`,
    );
    error.network = true;
    error.status = response.status;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(data.detail || "请求未完成");
    error.status = response.status;
    if (response.status === 401 && path !== "/api/login" && notifyAuth()) {
      clearPageCache();
      message("登录已失效，编辑内容暂留在当前页。重新登录后再操作。");
      showRelogin();
    }
    throw error;
  }
  if (method !== "GET") invalidatePageData(path, data);
  return data;
}
function showRelogin() {
  if ($("#relogin")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "relogin";
  dialog.innerHTML =
    '<form><h2>重新登录</h2><p class="muted">登录后继续当前编辑。</p><label>管理员密码<input name="password" type="password" autocomplete="current-password" required></label><p class="error" role="alert"></p><button class="primary">登录</button><button type="button" class="cancel">稍后</button></form>';
  root.append(dialog);
  dialog.showModal();
  $(".cancel", dialog).onclick = () => dialog.remove();
  $("form", dialog).onsubmit = async (event) => {
    event.preventDefault();
    const button = $(".primary", dialog);
    button.disabled = true;
    try {
      const session = await api("/api/login", {
        method: "POST",
        body: { password: $("input", dialog).value, remember: false },
      });
      state.csrf = session.csrf;
      dialog.remove();
      message("已登录，可以继续操作");
    } catch (error) {
      $(".error", dialog).textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}
const pendingSaves = new Set();
const saveStatusHTML = () => `<div class="autosave-status"><span class="meta" role="status"></span><button type="button" class="quiet retry-save" hidden>重试</button></div>`;

function autoSave(status, read, save, {fadeSaved = false} = {}) {
  let saved = JSON.stringify(read());
  let timer, running, failure;
  let paused = false;
  let composing = false, disposed = false;
  const label = $("[role=status]", status);
  const retry = $(".retry-save", status);
  const needsSave = () => !!failure || JSON.stringify(read()) !== saved;
  const show = (text, error = false, success = false) => {
    label.textContent = text;
    label.classList.toggle("error", error);
    if (fadeSaved) label.classList.toggle("fade-saved", success);
    retry.hidden = !error;
  };
  if (fadeSaved) label.addEventListener("animationend", () => {
    if (label.classList.contains("fade-saved")) show("");
  });
  const saver = {
    changed(immediate = false, inComposition = false) {
      if (disposed) return;
      composing = inComposition;
      clearTimeout(timer);
      if (!running && !needsSave()) {
        if (pendingSaves.delete(saver)) show("");
        return;
      }
      pendingSaves.add(saver);
      if (composing) return;
      paused = false;
      show("保存中…");
      if (immediate) saver.flush();
      else if (!running) timer = setTimeout(saver.flush, 1000);
    },
    flush(force = false) {
      clearTimeout(timer);
      if (disposed) return Promise.resolve(true);
      composing = false;
      if (running) return running;
      if (paused) return Promise.resolve(false);
      if (!force && !needsSave()) return Promise.resolve(true);
      pendingSaves.add(saver);
      show("保存中…");
      // Each response acknowledges only the values sent with that request.
      running = Promise.resolve().then(async () => {
        while (!disposed) {
          const payload = read();
          const sent = JSON.stringify(payload);
          try {
            await save(payload);
            saved = sent;
            failure = null;
          } catch (error) {
            failure = error;
            // A newer value typed during this request stays queued until the next edit or retry.
            paused = true;
            break;
          }
          if (composing || sent === JSON.stringify(read())) break;
        }
        return !failure;
      }).finally(() => {
        running = null;
        if (disposed || (composing && !failure)) return;
        if (failure) {
          const reason = failure.status === 409
            ? `${failure.message}。当前编辑已保留，请核对最新版本。`
            : failure.message;
          show(`保存失败（${reason}）`, true);
        } else if (needsSave()) {
          saver.changed();
        } else {
          pendingSaves.delete(saver);
          show("已保存", false, true);
        }
      });
      return running;
    },
    reset() {
      clearTimeout(timer);
      pendingSaves.delete(saver);
      saved = JSON.stringify(read());
      failure = null;
      paused = false;
      composing = false;
      show("");
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      pendingSaves.delete(saver);
    },
  };
  retry.onclick = () => {
    paused = false;
    saver.flush();
  };
  return saver;
}

function wireAutoSave(form, saver) {
  form.addEventListener("input", (event) => {
    if (isTypingField(event.target)) saver.changed(false, event.isComposing);
  });
  form.addEventListener("compositionend", () => saver.changed());
  form.addEventListener("change", (event) => {
    if (!isTypingField(event.target)) saver.changed(true);
  });
  form.addEventListener("focusout", (event) => {
    if (isTypingField(event.target)) saver.flush();
  });
}

let leaving = false;
async function allowLeave() {
  if (leaving) return false;
  if (state.busy) {
    message("当前操作还未完成，请稍候");
    return false;
  }
  if (pendingSaves.size) {
    const epoch = state.epoch;
    leaving = true;
    try {
      while (pendingSaves.size) {
        const results = await Promise.all([...pendingSaves].map(saver => saver.flush()));
        if (results.includes(false)) break;
      }
      if (state.busy || epoch !== state.epoch) return false;
    } finally {
      leaving = false;
    }
  }
  return (
    (!state.dirty && !pendingSaves.size) || window.confirm("有尚未保存的修改。离开此页并丢弃修改？")
  );
}
window.addEventListener("beforeunload", (event) => {
  if (state.dirty || pendingSaves.size || state.busy) {
    pendingSaves.forEach(saver => saver.flush());
    event.preventDefault();
    event.returnValue = "";
  }
});
function options(values, value, blank = false) {
  return (
    (blank ? '<option value="">未设置</option>' : "") +
    values
      .map(
        (item) =>
          `<option value="${esc(item)}" ${item === value ? "selected" : ""}>${esc(labels[item] || item)}</option>`,
      )
      .join("")
  );
}
function field(label, name, value, type = "text", attributes = "") {
  return `<label>${esc(label)}<input name="${name}" type="${type}" value="${esc(value)}" ${attributes}></label>`;
}
// Native date inputs show the phone's own format (e.g. 2026/11/5) in grey; we hide that
// text and overlay a formal Chinese date in the normal ink color instead.
const chineseDate = (value) => {
  const [year, month, day] = value.split("-").map(Number);
  return `${year}年${month}月${day}日`;
};
function dateField(label, name, value, hint) {
  return `<label class="date-field"><span class="date-control ${value ? "has-value" : ""}"><input name="${name}" type="date" value="${esc(value)}" aria-label="${esc(label)}"><span class="date-display" aria-hidden="true" data-hint="${esc(hint)}">${esc(value ? chineseDate(value) : hint)}</span></span></label>`;
}
function fitTextarea(textarea) {
  // Measuring at auto height can temporarily shorten the page and clamp its scroll position.
  const scrollY = window.scrollY;
  textarea.style.height = "auto";
  const borders = textarea.offsetHeight - textarea.clientHeight;
  textarea.style.height = textarea.scrollHeight + borders + "px";
  window.scrollTo({top: scrollY, behavior: "instant"});
}
// Reflow editable text when the viewport changes (rotation or a narrower window).
window.addEventListener("resize", () => {
  cancelAnimationFrame(fitTextarea.frame);
  fitTextarea.frame = requestAnimationFrame(() => {
    $$(".readfield textarea, .topic-edit textarea, .memo-line-editor textarea, #core-memory").forEach(fitTextarea);
  });
});
function wireDates(parent) {
  $$(".date-control input", parent).forEach((input) => {
    const sync = () => {
      const display = input.nextElementSibling;
      input.parentElement.classList.toggle("has-value", !!input.value);
      display.textContent = input.value ? chineseDate(input.value) : display.dataset.hint;
    };
    input.addEventListener("input", sync);
    input.addEventListener("change", sync);
  });
}
function errorAt(element, error) {
  element.textContent =
    error.message +
    (error.status === 409 ? "。当前编辑已保留；请核对最新版本后再保存。" : "");
}
function track(form) {
  form.addEventListener("input", () => {
    state.dirty = true;
  });
  form.addEventListener("change", () => {
    state.dirty = true;
  });
}
const disabledButtons = new WeakMap();
function busy(form, value, trackPage = true) {
  if (trackPage) state.busy = value;
  form.setAttribute("aria-busy", String(value));
  // Inert prevents edits during a pending save without excluding controls from
  // FormData. A late response must never mark newer, unsaved typing as saved.
  form.inert = value;
  $$("button", form).forEach((button) => {
    if (value) {
      disabledButtons.set(button, button.disabled);
      button.disabled = true;
    } else {
      button.disabled = disabledButtons.get(button) ?? button.disabled;
      disabledButtons.delete(button);
    }
  });
}
// Small local SVGs share one stroke and need no image or font requests.
function icon(name) {
  const paths = {
    overview: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
    review: '<rect x="5" y="3" width="14" height="18" rx="3"/><path d="m9 12 2 2 4-4M9 7h6M9 18h6"/>',
    memories: '<rect x="5" y="6" width="14" height="15" rx="3"/><path d="M8 3h8M9 11h6M9 15h4"/>',
    conversations: '<path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="M7 9h10M7 13h6"/>',
    settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
    logout: '<path d="M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5M13 8l4 4-4 4M8 12h12"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
    filter: '<path d="M4 7h16M7 12h10M10 17h4"/>',
  };
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.memories}</svg>`;
}
function navLabel(page) {
  return `${icon(page)}<span>${esc(title(page))}</span>${page === "review" ? badgeHTML() : ""}`;
}
function badgeHTML() {
  if (!state.pending) return "";
  return `<span class="badge" role="img" aria-label="${state.pending} 张待审核" title="${state.pending} 张待审核"></span>`;
}
function renderNavigation() {
  const nav = $(".topbar nav");
  if (!nav) return;
  const page = !state.space || FROM_SETTINGS.includes(state.page) ? "settings"
    : FROM_OVERVIEW.includes(state.page) ? "overview" : state.page;
  nav.innerHTML = NAV_PAGES.map(item => `<a href="${appPath("/" + item)}" data-page="${item}" class="${page === item ? "active" : ""}"${page === item ? ' aria-current="page"' : ""}>${navLabel(item)}</a>`).join("");
  $$("[data-page]", nav).forEach(a => a.onclick = async event => {
    event.preventDefault();
    if (await allowLeave()) navigate(a.dataset.page);
  });
}
let badgeRevision = 0;
function updateBadge(count) {
  badgeRevision++;
  const pending = Number(count) || 0;
  if (pending === state.pending) return;
  state.pending = pending;
  const link = $('.topbar nav [data-page="review"]');
  if (!link) return;
  $(".badge", link)?.remove();
  link.insertAdjacentHTML("beforeend", badgeHTML());
}
async function refreshBadge(shellElement) {
  const revision = badgeRevision;
  const dataRevision = pageDataRevision;
  try {
    const data = await api(url("/drafts?status=pending&size=1"), {notifyAuth: () => false});
    if (shellElement.isConnected && revision === badgeRevision && dataRevision === pageDataRevision) {
      updateBadge(data.total);
    }
  } catch {
    // Pages remain readable when this supplementary refresh fails.
  }
}
const PAGE_INFO = {
  overview: ["概览", "OUR LITTLE MOMENTS"],
  review: ["记忆审核", "A LITTLE SPACE FOR MEMORIES"],
  memories: ["记忆", "COLLECTION"],
  imports: ["导入", "BRING YOUR MEMORIES"],
  conversations: ["聊天记录", "CHAT HISTORY"],
  diaries: ["日记", "DIARY"],
  summaries: ["及时摘要", "SUMMARIES"],
  "core-memory": ["核心记忆", "CORE MEMORY"],
  bookmarks: ["记忆书签", "BOOKMARKS"],
  settings: ["设置", "MAKE IT YOURS"],
  ...SETTINGS_PAGES,
};
function brandHTML() {
  return '<span class="brand-mark"><svg viewBox="0 0 40 40" fill="none" aria-hidden="true"><path d="M20 2.4C30.6 2.4 36.6 11 36.6 23.6v8.2q0 5.8-6.6 5.8H16.2C6.6 37.6 2.4 32.6 2.4 23 2.4 12.2 8.4 2.4 20 2.4Z" fill="var(--card)" stroke="var(--muted)" stroke-width=".6"/><path d="M11.5 27.4q8.4-1 14.6-12.4" stroke="#b07a7f" stroke-width=".7" stroke-linecap="round"/><path d="M15 23.4q-2.6-6.4-5-7.8M17.2 21.2q-6.6-1.8-7.2-5.2" stroke="#b07a7f" stroke-width=".55" stroke-linecap="round"/><path d="M12.6 19.6q-2.6-.6-3.2-3.2q2.6.4 3.2 3.2Z" fill="#dcaeb0"/><path d="M13.4 18.3q-.4-2.4 1.2-4q.8 2.4-1.2 4Z" fill="#e6c4c5"/><path d="M14 26.6q-1.8 1.8-4.2 1.4q1.6-2 4.2-1.4Z" fill="#e6c4c5"/><circle cx="9.7" cy="15.4" r="1.15" fill="#d99ea3"/><path d="M24 24C17.5 20 15.8 15.6 18.2 13c2.1-2.2 4.8-1.2 5.8 1 1-2.2 3.7-3.2 5.8-1 2.4 2.6.7 7-5.8 11Z" fill="var(--pink)"/><path d="M24 24c4-2.6 7-5.6 6.6-8.8-1.8 3.2-4.2 5.4-6.6 6.6Z" fill="#a9636b"/><path d="M19 14.6q.6-1.6 2.2-1.6" stroke="#fff" stroke-opacity=".75" stroke-width=".6" stroke-linecap="round"/></svg></span><span class="brand-text"><span class="brand-name">Amber Heart</span><span class="brand-sub">琥珀之心 · 记忆管理</span></span>';
}
function shell() {
  const page = state.space ? state.page : "settings";
  const [heading, eyebrow] = PAGE_INFO[page];
  document.title = `${heading} · Amber Heart`;
  const parent = SETTINGS_SUBPAGES[page]?.[2] || (FROM_OVERVIEW.includes(page) ? "overview" : FROM_SETTINGS.includes(page) ? "settings" : null);
  const back = parent
    ? `<a class="back-arrow" href="${pageURL(parent)}" data-go="${parent}" aria-label="返回${title(parent) || PAGE_INFO[parent][0]}">‹</a>`
    : "";
  const action = page === "conversations"
    ? '<div class="conversation-actions"><label class="icon-button conversation-date" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg><input type="date" aria-label="跳到日期"></label><div class="conversation-menu-wrap" hidden><button type="button" class="icon-button conversation-menu-button" aria-label="更多操作" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18.5" cy="12" r="1.2"/></svg></button><div class="conversation-menu" hidden><button type="button" class="quiet conversation-supplement-toggle" hidden>补记</button><button type="button" class="danger conversation-delete-toggle" hidden>删除</button></div></div></div>' : "";
  const jumpBar = page === "conversations"
    ? '<div class="conversation-jump-bar" hidden><p class="meta conversation-jump-status" role="status"></p></div>' : "";
  root.innerHTML = `<div class="shell" data-current-page="${page}"><header class="topbar"><a class="brand" href="${appPath("/overview")}">${brandHTML()}</a><nav aria-label="功能页"></nav></header><header class="pagehead"><p class="eyebrow">${esc(eyebrow)}</p><div class="heading-row">${back}<h1 id="page-title">${esc(heading)}</h1>${action}</div>${jumpBar}</header><main id="main" aria-labelledby="page-title"></main><footer>Amber Heart · 琥珀之心${state.fixed ? " · 当前使用固定假响应，仅供合成材料验收" : ""}</footer></div>`;
  renderNavigation();
  wireGo($(".pagehead"));
  $(".brand").onclick = async (event) => {
    event.preventDefault();
    if (await allowLeave()) navigate("overview");
  };
}

function logoutHTML() {
  return `<div class="settings-session"><button type="button" id="logout" class="quiet">${icon("logout")}退出登录</button></div>`;
}
function wireLogout() {
  $("#logout").onclick = async () => {
    if (!await allowLeave()) return;
    try {
      await api("/api/logout", { method: "POST", body: {} });
      clearPageCache();
      state.dirty = false;
      pendingSaves.forEach(saver => saver.dispose());
      location.assign(appPath("/login"));
    } catch (error) {
      message(error.message);
    }
  };
}
function wireSpaceSelector() {
  const control = $("#space");
  if (!control) return;
  control.onchange = async (event) => {
    const space = event.target.value;
    if (!await allowLeave()) {
      event.target.value = state.space;
      return;
    }
    clearPageCache();
    updateBadge(0);
    state.space = space;
    sessionStorage.setItem("memory-space", state.space);
    state.filter = "pending";
    await navigate(state.page);
  };
}
async function navigate(page, push = true, chapter) {
  pendingSaves.forEach(saver => saver.dispose());
  state.page = page;
  state.dirty = false;
  state.epoch++;
  const epoch = state.epoch;
  if (push) history.pushState({}, "", pageURL(page, chapter));
  shell();
  if (push && (page === "settings" || FROM_SETTINGS.includes(page))) window.scrollTo(0, 0);
  let main = $("#main");
  if (state.space && page !== "overview") void refreshBadge(main.parentElement);
  const view = {filter: state.filter, topic: state.memoryTopic, supplement: state.openSupplement};
  state.memoryTopic = null;
  state.openSupplement = false;
  const variant = page === "review" ? view.filter : page === "memories" ? view.topic : null;
  const key = page === "review" ? `${page}:${variant}` : variant ? "memories:topic" : page;
  const entry = pageCache.get(key);
  const snapshot = entry?.variant === variant ? entry.data : null;
  if (!snapshot) main.innerHTML = '<p class="loading" role="status">正在读取…</p>';
  let interacted = false;
  const keepView = () => { interacted = true; };
  if (snapshot) {
    for (const event of ["pointerdown", "click", "keydown", "input", "change", "submit"]) {
      main.addEventListener(event, keepView, {capture: true, once: true});
    }
  }
  const revision = pageDataRevision;
  const current = () => epoch === state.epoch && revision === pageDataRevision;
  const results = new Map(), requests = new Map();
  // Keep serialized copies so a form can update its working data without changing the cache.
  const fresh = (path) => {
    if (!requests.has(path)) {
      requests.set(path, api(path, {notifyAuth: current}).then(data => {
        const value = JSON.stringify(data);
        results.set(path, value);
        return value;
      }));
    }
    return requests.get(path);
  };
  const from = (data) => async (path) => JSON.parse(data?.get(path) ?? await fresh(path));
  let renderEpoch = epoch;
  try {
    if (!state.space) {
      await settingsPage(main, true, epoch);
      return;
    }
    const refresh = snapshot && refreshPageData(page, view, snapshot, fresh, results, current).catch(() => false);
    await renderPage(main, page, epoch, view, from(snapshot), !snapshot, keepView);
    if (snapshot && !await refresh) return;
    if (!current()) return;
    if (results.size) pageCache.set(key, {page, variant, data: results});
    if (!snapshot || (snapshot.size === results.size && [...results].every(([path, value]) => snapshot.get(path) === value))) return;
    if (interacted || leaving || state.busy || state.dirty || pendingSaves.size || main.contains(document.activeElement)) return;
    const scroll = window.scrollY;
    const replacement = main.cloneNode(false);
    main.replaceWith(replacement);
    main = replacement;
    renderEpoch = ++state.epoch;
    await renderPage(main, page, renderEpoch, view, from(results), true);
    if (renderEpoch === state.epoch) window.scrollTo(0, scroll);
  } catch (error) {
    if (renderEpoch === state.epoch) {
      main.innerHTML = `<p class="error empty" role="alert">${esc(error.message)}</p><button id="retry">重新读取</button>`;
      $("#retry").onclick = () => navigate(page, false);
    }
  }
}
async function refreshPageData(page, view, snapshot, fresh, results, current) {
  if (page !== "review") {
    await Promise.all([...snapshot.keys()].map(fresh));
    return true;
  }
  const list = JSON.parse(await fresh(reviewPath(view.filter)));
  // The refreshed list determines which detail requests are still relevant.
  for (let start = 0; start < list.items.length; start += 4) {
    if (!current()) return false;
    await Promise.all(list.items.slice(start, start + 4).map(async item => {
      const path = reviewDetailPath(item);
      try { await fresh(path); }
      catch { if (snapshot.has(path)) results.set(path, snapshot.get(path)); }
    }));
  }
  return true;
}
function renderPage(main, page, epoch, view, read, fresh, keepView = () => {}) {
  const deps = {api, read, keepView, url, esc, state, epoch, message, busy, fitTextarea, autoSave, wireAutoSave, saveStatusHTML};
  switch (page) {
    case "overview": return overviewPage(main, epoch, read, fresh);
    case "review": return draftsPage(main, epoch, view.filter, read, fresh);
    case "memories": return memoryCardsPage(main, epoch, view, read, fresh);
    case "conversations": return conversationsPage(main, epoch, read, keepView, view.supplement);
    case "diaries": return diariesPage(main, epoch, read);
    case "summaries": return summariesPage(main, epoch, read);
    case "imports": return importsPage(main, {...deps, recallReason, recallAdvice, popupDialog});
    case "bookmarks": return memosPage(main, deps);
    case "core-memory": return coreMemoryPage(main, deps);
    case "settings": return settingsPage(main, false, epoch, read);
    case "set-models": return modelSettingsPage(main, {...deps, allowLeave, popupDialog, recallReason, healthPath: url("/recall-health")});
    case "set-manual": return manualPage(main);
    default: return settingPage(main, page, epoch, read);
  }
}
window.addEventListener("popstate", async () => {
  const page = pageFromPath();
  if (await allowLeave()) {
    navigate(page, false);
  } else if (!leaving) {
    history.pushState({}, "", pageURL(state.page));
  }
});
function pager(data, change) {
  return `<div class="pagination"><button class="previous" ${data.page <= 1 ? "disabled" : ""}>上一页</button><span class="meta">${data.total} 条 · ${data.page} / ${Math.max(1, Math.ceil(data.total / data.size))}</span><button class="next" ${data.page * data.size >= data.total ? "disabled" : ""}>下一页</button></div>`;
}
function wirePager(parent, data, change) {
  $(".previous", parent).onclick = () => change(data.page - 1);
  $(".next", parent).onclick = () => change(data.page + 1);
}
function wireGo(parent) {
  $$("[data-go]", parent).forEach(
    (element) =>
      (element.onclick = async (event) => {
        event.preventDefault();
        if (!(await allowLeave())) return;
        navigate(element.dataset.go, true, element.dataset.chapter);
      }),
  );
}
async function overviewPage(main, epoch, read, fresh) {
  const data = await read(url("/overview"));
  if (epoch !== state.epoch) return;
  if (fresh) updateBadge(data.pending);
  const pair = `${esc(data.user)}和${esc(data.assistant)}`;
  const intro = data.days_together
    ? `${pair}，已经相伴`
    : `${pair}，记忆已经收藏了`;
  const days = data.days_together || data.days_collected;
  const sub = data.days_together
    ? ""
    : data.acquaintance_date
      ? `相识日是 ${esc(data.acquaintance_date)}，到那天开始计算相伴天数。`
      : `从 ${esc(data.created_date)} 开始收藏。<a href="${pageURL("set-together")}" data-go="set-together">填写相识日</a>，这里会改为显示你们相伴的天数。`;
  const used = data.topics.filter((topic) => topic.cards > 0);
  const largest = Math.max(1, ...used.map((topic) => topic.cards));
  const idle = data.topics.length - used.length;
  const status = data.overview_entries || {};
  const entryStatus = {
    diaries: status.diary_date && `最新一篇 ${status.diary_date}`,
    summaries: status.summary_date && `最新一份 ${status.summary_date}`,
    "core-memory": status.core_chars == null ? "" : `${status.core_chars} 字`,
    bookmarks: status.new_bookmarks == null ? "" : `今天新记 ${status.new_bookmarks} 条`,
  };
  const entries = OVERVIEW_PAGES.map(page => `<a class="card overview-entry" href="${pageURL(page)}" data-go="${page}"><strong>${PAGE_INFO[page][0]}</strong>${entryStatus[page] ? `<span class="meta">${esc(entryStatus[page])}</span>` : ""}</a>`).join("");
  main.innerHTML = `<section class="hero card"><div class="hero-days"><p class="hero-intro">${intro}</p><h2 class="headline"><strong>${days}</strong><span>天</span></h2></div>${sub ? `<p class="muted">${sub}</p>` : ""}<div class="stats"><span>记忆总数 <strong>${data.cards}</strong></span><span>本月新增 <strong>${data.cards_this_month}</strong></span><span>涉及主题 <strong>${used.length}</strong></span></div></section>${
    `<section class="panel today-panel" aria-label="待办"><div class="today card">${data.pending
      ? `<div class="callout"><span>有 <strong>${data.pending}</strong> 张新记忆等你审核</span><button type="button" class="primary" data-go="review">去审核 →</button></div>`
      : '<p class="callout calm">暂时没有要做的事。每天整理出的新记忆，会在这里提醒你审核。</p>'
    }<details class="today-status"><summary>后台整理状态</summary></details></div></section>`
  }<nav class="overview-entries" aria-label="日记、摘要与记忆">${entries}</nav><section class="panel" aria-labelledby="topic-panel"><div class="panelhead"><h2 id="topic-panel">主题分布</h2><span class="meta">点一下，看这个主题的记忆</span></div><div class="card bars-card">${
    used.length
      ? `<ul class="bars">${used.map((topic) => `<li><button type="button" class="barrow" data-topic="${topic.id}" data-ratio="${topic.cards / largest}"><span class="barname">${esc(topic.name)}</span><span class="bartrack" aria-hidden="true"><span class="barfill"></span></span><span class="barcount">${topic.cards}</span></button></li>`).join("")}</ul>`
      : '<p class="empty">还没有收录的记忆。审核通过的草稿会出现在这里。</p>'
  }${idle && used.length ? `<p class="meta idle">另有 ${idle} 个主题暂时没有记忆</p>` : ""}</div></section>`;
  const update = data.update;
  const topbar = $(".topbar");
  if (update && topbar && !$(".update-chip", topbar)) {
    topbar.insertAdjacentHTML("beforeend", '<button type="button" class="update-chip"><span class="update-dot" aria-hidden="true"></span>有新版本</button>');
    $(".update-chip", topbar).onclick = () => openUpdate(update);
  }
  autoPopup(update);
  const summaries = data.topic_summaries;
  const summaryIssues = summaries?.window_issues || [];
  const sourceChanged = "topic_summary_source_changed";
  const needsSummaryAction = summaryIssues.some((issue) => issue.code !== sourceChanged);
  // A recall step that keeps failing for a reason the user can fix (B, 2026-11-29).
  if (!data.has_persona || data.recall_problems?.length || needsSummaryAction) $(".callout.calm", main)?.remove();
  if (!data.has_persona) {
    $(".today-status", main).insertAdjacentHTML("beforebegin", `<p class="today-alert persona-alert">还没填写 TA 的人设。<a href="${pageURL("set-persona")}" data-go="set-persona">去填写</a></p>`);
  }
  for (const problem of data.recall_problems || []) {
    const text = `${RECALL_STEPS[problem.step] || "检索"}的模型最近一直失败：${recallReason(problem.code, problem.step)}`;
    $(".today-status", main).insertAdjacentHTML("beforebegin", `<p class="today-alert recall-alert">${esc(text)}${recallAdvice(problem.step)}</p>`);
  }
  const approval = data.auto_approval;
  if (data.pending && approval) {
    let schedule = "";
    if (!approval.enabled) schedule = "当前仅手动收录。";
    else if (approval.last_error_code) schedule = "自动入库暂未完成，会重试；草稿仍可手动审核。";
    else if (!approval.ready_count) schedule = approval.manual_count ? "" : "草稿还在整理，完整进入待审核后开始计时。";
    else if (approval.overdue) schedule = "有草稿已到期，等待每日整理收录。";
    else if (approval.next_run_at) schedule = `下一批预计 <time datetime="${esc(approval.next_run_at)}">${esc(approval.next_run_at.slice(5,16).replace("T"," "))}</time> 自动入库。`;
    if (approval.enabled && approval.manual_count) schedule += `${schedule ? " " : ""}有 ${approval.manual_count} 张生成后设置或原对话有改动，需要你手动确认。`;
    $(".callout", main).insertAdjacentHTML("afterend", `<p class="approval-schedule muted">${schedule}</p>`);
  }
  const extraction = data.daily_extraction;
  if (extraction) {
    const status = {unconfigured: "未配置", waiting: "等待每日整理", running: "正在整理", failed: "整理暂未完成，会自动重试", skipped: "当天没有可整理的对话", done: "已整理"}[extraction.status] || "等待每日整理";
    const added = extraction.added_count ? `，最近一次新增 <strong>${extraction.added_count}</strong> 张卡片` : "";
    const pending = extraction.pending_count ? `，${extraction.pending_count} 张待审核` : "";
    const schedule = extraction.run_time ? `每天 ${esc(extraction.run_time)} 整理前一天的聊天。` : "";
    const line = `<p class="daily-extraction muted" data-status="${esc(extraction.status)}">每日抽卡：${esc(status)}${added}${pending}。${schedule}${extraction.added_count ? `<a href="${appPath("/memories")}" data-go="memories">查看记忆</a>` : ""}</p>`;
    // A failure is something to know today; normal states stay in the folded status.
    if (extraction.status === "failed") $(".today-status", main).insertAdjacentHTML("beforebegin", line.replace('class="daily-extraction muted"', 'class="daily-extraction today-alert"'));
    else $(".today-status", main).insertAdjacentHTML("beforeend", line);
  }
  if (summaries) {
    const panel = $(".today-status", main);
    const retry = summaries.retry;
    const monthLabel = (month) => month.replace(/^(\d{4})-0?(\d+)$/, "$1年$2月");
    for (const issue of summaryIssues) {
      const start = monthLabel(issue.start_month);
      const months = issue.start_month === issue.end_month ? start : `${start}至${monthLabel(issue.end_month)}`;
      const label = esc(`${issue.topic} · ${months}的主题总结没写成`);
      const autoRetry = issue.code === sourceChanged;
      let message;
      if (autoRetry) {
        message = `${label}：整理时相关记忆或设置刚好有变动，下个月 3 号会自动再试，不用处理。`;
      } else {
        const reason = {topic_summary_format_invalid: "模型没有按要求写总结", invalid_topic_summary_response: "模型没有按要求写总结", incomplete_topic_summary_response: "模型的回复没有写完"}[issue.code] || recallReason(issue.code);
        const detail = reason === "出错" ? "整理时遇到了问题" : reason;
        message = `${label}：${esc(detail)}。请到「<a href="${pageURL("set-models", "work")}" data-go="set-models" data-chapter="work">模型配置</a>」检查「记忆卡」用的模型和密钥。相关记忆都还在。`;
      }
      panel.insertAdjacentHTML(autoRetry ? "beforeend" : "beforebegin",
        `<p class="topic-summary-alert${autoRetry ? " auto-retry" : ""}">${message}</p>`);
    }
    if (retry?.available || retry?.running) {
      const hint = retry.running ? "你可以先离开，回来再看结果。" : "改好后可以再试一次，不点的话下个月 3 号也会自动再试。";
      panel.insertAdjacentHTML("beforebegin", `<p class="topic-summary-retry muted"><span role="status">${hint}</span><button type="button" ${retry.running ? "disabled" : ""}>${retry.running ? "正在整理…" : "重新整理 ›"}</button></p>`);
      const button = $(".topic-summary-retry button", main);
      const current = () => epoch === state.epoch;
      const path = url("/topic-summaries/retry");
      async function pollRetry() {
        if (!current()) return;
        try {
          const latest = await api(path, {notifyAuth: current});
          if (!current()) return;
          if (!latest.retry?.running) {
            invalidatePageData(path);
            await navigate("overview", false);
            return;
          }
        } catch {
          // The server keeps the retry even if a status read fails.
        }
        if (current()) setTimeout(pollRetry, 3000);
      }
      if (retry.running) setTimeout(pollRetry, 3000);
      else button.onclick = async () => {
        if (button.disabled) return;
        button.disabled = true;
        button.textContent = "正在整理…";
        try {
          await api(path, {method: "POST", body: {cycle_date: retry.cycle_date, attempts: retry.attempts}, notifyAuth: current});
          if (current()) $(".topic-summary-retry span", main).textContent = "你可以先离开，回来再看结果。";
        } catch (error) {
          if (current()) message(error.message);
        }
        if (current()) void pollRetry();
      };
    }
    if (retry?.result?.written || retry?.result?.empty) {
      const result = retry.result.written ? `${retry.result.written} 篇主题总结写好了。` : "这次没有要新增的总结。";
      panel.insertAdjacentHTML("beforebegin", `<p class="muted topic-summary-retry-result" role="status">重新整理完成，${esc(result)}</p>`);
    }
    const status = {unconfigured:"还没选模型",waiting:"每月 3 号自动整理",running:"正在写",failed:"这次没写完，会自动再试",done:"已写好"}[summaries.status] || "等着整理";
    if (summaries.status !== "done" || !summaryIssues.length) {
      const style = summaries.status === "failed" ? "topic-summary-alert auto-retry" : "muted";
      panel.insertAdjacentHTML("beforeend", `<p class="monthly-summaries ${style}" data-status="${esc(summaries.status)}">主题总结：${esc(status)}。</p>`);
    }
  }
  // CSP forbids inline style attributes; CSSOM assignments are allowed.
  $$(".barrow", main).forEach((row) => {
    $(".barfill", row).style.width =
      Math.max(4, Math.round(Number(row.dataset.ratio) * 100)) + "%";
    row.onclick = () => {
      state.memoryTopic = Number(row.dataset.topic);
      navigate("memories");
    };
  });
  wireGo(main);
  void onboardingCard(main, epoch, data.has_persona);
}
async function onboardingCard(main, epoch, hasPersona) {
  const storageKey = `amber-onboarding-done:${state.space}`;
  const saved = stored(storageKey);
  // Older versions marked completion before checking persona.
  if (saved === "dismissed" || (saved === "1" && hasPersona)) return;
  let key, conversations;
  try {
    const notifyAuth = () => epoch === state.epoch;
    [key, conversations] = await Promise.all([
      api(url("/access-key"), {notifyAuth}), api(url("/conversations?size=1"), {notifyAuth}),
    ]);
  } catch {
    return;
  }
  if (epoch !== state.epoch || !main.isConnected) return;
  const hasKey = !!key.key;
  const connected = conversations.total > 0;
  if (hasKey && connected && hasPersona) {
    store(storageKey, "1");
    return;
  }
  const go = (page, text) => `<a href="${pageURL(page)}" data-go="${page}">${text}</a>`;
  $(".overview-entries", main).insertAdjacentHTML("afterend", `<section class="onboarding card" aria-labelledby="onboarding-title"><div class="onboarding-head"><h2 id="onboarding-title">开始使用</h2><button type="button" class="quiet" id="dismiss-onboarding">我知道了</button></div><ol class="onboarding-steps"><li class="done">填写你和 TA 的名字</li><li class="${hasPersona ? "done" : ""}">填写 TA 的人设${hasPersona ? "" : " · " + go("set-persona", "去填写")}</li><li class="${hasKey ? "done" : ""}">生成访问钥匙${hasKey ? "" : " · " + go("set-key", "去设置")}</li><li class="${connected ? "done" : ""}">在聊天应用里连上记忆库${connected ? "" : `<span class="meta">照接入指南设置好，发一条消息就算完成。</span><a href="#" class="open-connect">看接入指南</a>`}</li></ol><p class="onboarding-optional meta">可选：${go("set-models", "换模型")} · ${go("set-import", "导入以前的记忆")} · ${go("set-manual", "记忆说明书")}</p></section>`);
  const card = $(".onboarding", main);
  wireGo(card);
  const connect = $(".open-connect", card);
  if (connect) connect.onclick = (event) => { event.preventDefault(); openConnectGuide(); };
  $("#dismiss-onboarding", card).onclick = () => {
    store(storageKey, "dismissed");
    card.remove();
  };
}
function stored(key) {
  try { return localStorage.getItem(key); } catch { return "unavailable"; }
}
function store(key, value) {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}
function popupDialog(id, onClose) {
  const dialog = document.createElement("dialog");
  dialog.id = id;
  dialog.className = "popup";
  // Focus the card itself, not its first button, so no focus ring shows on "跳过" when it opens.
  dialog.autofocus = true;
  const close = () => {
    onClose();
    dialog.close();
    dialog.remove();
  };
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
  root.append(dialog);
  return [dialog, close];
}
// Step-by-step connection guide for the two recommended chat apps, with this
// installation's own address and key filled in. Icons are drawn to match the apps.
const APP_ICON = {
  tune: '<svg class="app-icon" viewBox="0 0 24 24" aria-label="调节图标"><path fill="currentColor" d="M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z"/></svg>',
  menu: '<svg class="app-icon" viewBox="0 0 24 24" aria-label="菜单图标"><path fill="currentColor" d="M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z"/></svg>',
  toolbox: '<svg class="app-icon" viewBox="0 0 24 24" aria-label="工具箱图标" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 12v4M8 12v4M2 14h20"/><path d="M16 6a2 2 0 0 1 1.4.6l4 4A2 2 0 0 1 22 12v7a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 .6-1.4l4-4A2 2 0 0 1 8 6z"/><path d="M16 6V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/></svg>',
};
function connectSteps(app, v) {
  const keyNote = "填琥珀之心的访问钥匙。模型平台的 API Key 填在琥珀之心的“设置 → 模型配置”里。";
  const modelsNote = "在琥珀之心的“模型配置”里勾选的模型显示为「平台名/模型名」。都没勾选时，会看到默认平台的全部模型。";
  if (app === "kelivo") return [
    ["一、添加供应商", [
      "打开 设置 → 供应商，点右上角添加供应商，类型选 OpenAI",
      "名称：琥珀之心（也可以自己起）",
      `API Key：${v.key}<br>${keyNote}`,
      `API 地址：${v.proxy}<br>API 路径保持默认的 /chat/completions，Response API 保持关闭。`,
      `保存后获取模型列表，把要用的聊天模型添加进来。${modelsNote}`,
    ]],
    ["二、新建助手", [
      "新建一个助手，进入助手页",
      "基础设置：上下文消息数量设为 4（不要关闭，关闭就是无限制，聊久了请求会越来越大，可能报错）",
      "提示词：请在琥珀之心的“设置 → 人设”填写。“追加当前时间”不用开，琥珀之心每轮会自己带上当前时间。",
      "记忆：“使用长期记忆”和“允许回忆过去对话”都关掉。关掉以后，Kelivo 自己的记忆和对话摘要都不会运行，设置里的“记忆”和默认模型里的“摘要模型”就不用管了。",
      "聊天时点顶部标题下面的模型名，选琥珀之心下面的模型",
    ], "其他设置保持默认就行。"],
    ["三、接上 MCP（让 TA 能自己查记忆、记书签）", [
      "打开 设置 → MCP，点右上角的 +",
      "是否启用：打开；名称：琥珀之心；传输类型：HTTP",
      `服务器地址：${v.mcp}`,
      `自定义请求头：点“添加请求头”<br>请求头名称：${v.copy("Authorization")}<br>请求头值：${v.bearer}`,
      "点保存，Kelivo 会自动连接",
      `回到聊天界面，点输入框下面左数第四个图标 ${APP_ICON.toolbox}，在“工具”里打开琥珀之心`,
    ]],
    ["四、小功能（设置 → 默认模型）", [
      "聊天建议模型：保持未启用。开了的话，生成建议的请求会被当成聊天记进记忆。",
      "翻译模型：不要选琥珀之心下面的模型。没单独设置的话，翻译会用当前聊天的模型，也就是走琥珀之心，翻译的内容会被当成聊天记下来。",
    ]],
  ];
  return [
    ["一、配置模型", [
      "打开 设置 → 模型与参数配置（第一次打开 Operit 时，首屏点“配置其他模型”也会进到这里），保持“默认配置”",
      "API提供商：选“OpenAI通用”（在“通用兼容”分组里）",
      `API端点：${v.proxy}`,
      `API密钥：${v.key}<br>${keyNote}`,
      `模型名称：点右边的列表图标获取模型列表，选要用的聊天模型。${modelsNote}`,
      "模型支持识图：你选的模型能看图就打开；模型支持ToolCall：保持打开",
      "往下翻到“总结设置”，关掉“启用对话总结”。上下文设置保持默认，对话总结关了它就不会再压缩上下文。",
    ], "其他设置保持默认就行。"],
    ["二、关掉 Operit 自带的记忆", [
      `回到聊天界面，点输入框下面、加号左边的 ${APP_ICON.tune}，展开“记忆”，关掉“自动保存记忆”。开着的话，Operit 每聊一轮都会再调一次模型整理它自己的记忆，这些请求会被当成聊天记进琥珀之心。同一栏里再打开“禁用 user.md”，不然 Operit 会把它自己的用户资料塞进提示词，和琥珀之心的记忆重复，关掉自动保存后这份资料也不会再更新。`,
      "同一个面板里展开“工具”，点“工具管理”，关掉 query_memory 和 get_memory_by_title。这两个是 Operit 自带记忆的工具，关掉后 TA 想查记忆就会用琥珀之心。",
    ]],
    ["三、接上 MCP（让 TA 能自己查记忆、记书签）", [
      `点左上角的 ${APP_ICON.menu} → 包管理，顶部切到 MCP，点右下角的 +`,
      "在弹窗里左滑，选“远程”",
      `主机地址：${v.mcp}`,
      "连接类型：保持 httpStream",
      `Bearer Token：${v.key}<br>只填钥匙本身，不用写 Bearer，Operit 会自己加。`,
      `插件名称：${v.copy("amber_heart")}`,
      "点连接。之后 TA 需要时会自己激活琥珀之心，聊天界面里不用另外打开。",
      "打开 设置 → 工具权限设置，点“允许”右边的 +，勾上“琥珀之心:memory”和“琥珀之心:mark_moment”，点完成。这样 TA 查记忆、记书签不用每次等你批准。",
    ]],
    ["四、小功能", [
      "Operit 的翻译默认用“默认配置”，也就是走琥珀之心，翻译的内容会被当成聊天记下来。要用翻译的话，在 设置 → 功能模型配置 里给翻译换一个配置。",
    ]],
  ];
}
function connectNotes(app) {
  const name = app === "kelivo" ? "Kelivo" : "Operit";
  const own = app === "kelivo" ? "Kelivo 自带的记忆、对话摘要" : "Operit 自带的记忆、对话总结";
  const personaNote = app === "kelivo"
    ? "它会替换 Kelivo 发来的系统提示词，包括角色卡里随提示词发送的内容。请关闭 Kelivo 的世界书。放在本轮消息前的条目不会作为聊天上下文使用，“指定深度”设为 0 的条目则可能被当成本轮消息。"
    : "它会替换 Operit 发来的系统提示词，包括合并在其中的角色卡提示词。";
  return `<h3>注意</h3><ul>
<li>${name} 里填琥珀之心的访问钥匙。模型平台的 API Key 在琥珀之心的“设置 → 模型配置”里管理。</li>
<li>${own}都要关掉，记忆交给琥珀之心。</li>
<li>请务必在琥珀之心的“设置 → 人设”填写 TA 的人设。每晚整理记忆卡和写日记也会参考它。${personaNote}</li>
<li>在 ${name} 里开新对话，琥珀之心记下的聊天不会清空，TA 仍记得最近聊过的内容。想让 TA 忘掉某几轮，到“记录”页点右上角的“删除”，勾选后删掉。</li></ul>
<h3>连不上怎么办</h3><ul>
<li>提示 401：访问钥匙没复制全，或者已经作废，回这里重新复制。</li>
<li>提示 404：接口地址填错了，照上面复制的地址重新填。</li>
<li>拉不到模型：先用浏览器打开琥珀之心的地址，看能不能出现登录页。</li>
<li>能聊天，但“记录”页没有记录：这个对话用的多半不是琥珀之心下面的模型。</li></ul>`;
}
async function openConnectGuide() {
  if ($("#connect-dialog")) return;
  let key = "";
  try { key = (await api(url("/access-key"))).key || ""; } catch { /* shown as missing below */ }
  const values = [];
  const copy = (text, shown = text) => {
    values.push(text);
    return `<span class="copy-value"><code>${esc(shown)}</code><button type="button" class="quiet" data-copy="${values.length - 1}">复制</button></span>`;
  };
  const proxy = (state.mcpUrl || "").replace(/\/mcp\/?$/, "/v1");
  const masked = key ? "••••" + key.slice(-4) : "";
  const missing = '<span class="copy-missing">还没有钥匙，先在“设置 → 访问钥匙”里生成</span>';
  const v = { copy };
  const [dialog, close] = popupDialog("connect-dialog", () => {});
  dialog.classList.add("connect-guide");
  const render = (app) => {
    values.length = 0;
    v.proxy = copy(proxy);
    v.mcp = copy(state.mcpUrl || "");
    v.key = key ? copy(key, masked) : missing;
    v.bearer = key ? copy("Bearer " + key, "Bearer " + masked) : missing;
    const sections = connectSteps(app, v).map(([title, steps, after]) => `<h3>${title}</h3><ol>${steps.map((step) => `<li>${step}</li>`).join("")}</ol>${after ? `<p class="meta">${after}</p>` : ""}`).join("");
    dialog.innerHTML = `<div class="popup-top"><span class="eyebrow">接入指南</span><button type="button" class="quiet popup-skip">关闭</button></div><h2>接入聊天应用</h2><div class="connect-tabs" role="tablist">${["kelivo", "operit"].map((name) => `<button type="button" role="tab" data-app="${name}" aria-selected="${name === app}">${name === "kelivo" ? "Kelivo" : "Operit"}</button>`).join("")}</div><div class="connect-body">${sections}${connectNotes(app)}</div>`;
    $(".popup-skip", dialog).onclick = close;
    $$("[data-app]", dialog).forEach((tab) => (tab.onclick = () => render(tab.dataset.app)));
    $$("[data-copy]", dialog).forEach((button) => (button.onclick = async () => {
      // A toast would sit behind the modal card, so the button itself answers.
      let ok = true;
      try { await copyText(values[Number(button.dataset.copy)], dialog); } catch { ok = false; }
      button.textContent = ok ? "已复制" : "复制失败";
      setTimeout(() => { if (button.isConnected) button.textContent = "复制"; }, 1500);
    }));
  };
  render("kelivo");
  dialog.showModal();
}
// Release notes and the user guide use only paragraphs, bullets, bold and code.
function notesHTML(text) {
  const inline = (value) => esc(value).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
  let html = "";
  let list = false;
  let fold = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    // "+++ 标题" opens a collapsed appendix; a bare "+++" closes it.
    if (line.startsWith("+++")) {
      if (list) html += "</ul>";
      list = false;
      const title = line.slice(3).trim();
      if (fold) html += "</details>";
      fold = Boolean(title);
      if (title) html += `<details class="notes-fold"><summary>${inline(title)}</summary>`;
      continue;
    }
    const item = /^[-*]\s+(.*)$/.exec(line);
    if (item) {
      if (!list) html += "<ul>";
      list = true;
      html += `<li>${inline(item[1])}</li>`;
      continue;
    }
    if (list) html += "</ul>";
    list = false;
    if (line) html += `<p>${inline(line.replace(/^#+\s*/, ""))}</p>`;
  }
  return html + (list ? "</ul>" : "") + (fold ? "</details>" : "");
}
function openUpdate(update) {
  if ($("#update-dialog")) return;
  const [dialog, close] = popupDialog("update-dialog", () => store("amber-update-seen", update.latest));
  dialog.innerHTML = `<div class="popup-top"><span class="eyebrow">新版本</span></div><h2>有新版本 v${esc(update.latest)}</h2>${update.notes ? `<div class="update-notes">${notesHTML(update.notes)}</div>` : ""}<div class="guide-fact"><span>怎么升级</span><p>在服务器上 Amber Heart 的目录里运行 <code>git pull</code>，再运行 <code>./install.sh</code>。配置和数据都会保留。</p></div><p class="meta">当前版本 v${esc(update.current)} · <a href="${esc(update.changelog)}" target="_blank" rel="noopener">完整更新日志</a></p><div class="dialog-actions"><button type="button" class="primary">我知道了</button></div>`;
  $(".dialog-actions .primary", dialog).onclick = close;
  dialog.showModal();
}
function autoPopup(update) {
  if (update && !$("dialog[open]") && !["unavailable", update.latest].includes(stored("amber-update-seen"))) openUpdate(update);
}
const reviewPath = (filter) => url(`/drafts?status=${filter}&all_items=true`);
const reviewDetailPath = (item) => url(item.item_kind === "topic_summary" ? `/topic-summaries/${item.id}` : `/drafts/${item.id}`);
async function draftsPage(main, epoch, filter, read, fresh) {
  const rejected = filter === "rejected";
  const data = await read(reviewPath(filter));
  if (epoch !== state.epoch) return;
  if (!rejected && fresh) updateBadge(data.total);
  const empty = rejected
    ? '<p class="empty">没有被拒绝的草稿。</p>'
    : '<p class="empty">草稿都审完了。<br>新的草稿会在这里等你。</p>';
  const supplement = !rejected && state.contract.conversation_supplements
    ? `<p class="meta review-supplement">有想记住却没整理到的？<a href="${pageURL("conversations")}?supplement=1">去记录页补记</a></p>` : "";
  main.innerHTML = `${rejected ? '<div class="subhead"><h2>已拒绝的草稿</h2><button type="button" class="quiet" id="back-pending">← 回到待审核</button></div>' : ""}<div class="review-stack"><section class="reader" aria-label="草稿列表"></section>${rejected ? "" : '<button type="button" class="quiet rejected-link" id="show-rejected">查看已拒绝的草稿</button>'}${supplement}</div>`;
  const switchTo = async (filter) => {
    if (!await allowLeave()) return;
    state.filter = filter;
    navigate("review", false);
  };
  $("#show-rejected")?.addEventListener("click", () => switchTo("rejected"));
  $("#back-pending")?.addEventListener("click", () => switchTo("pending"));
  $(".review-supplement a", main)?.addEventListener("click", async (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (!await allowLeave()) return;
    state.openSupplement = true;
    navigate("conversations");
  });
  const reader = $(".reader", main);
  if (!data.items.length) { reader.innerHTML = empty; return; }
  const loads = data.items.map(item => {
    const slot = document.createElement("div");
    slot.className = "review-card-slot";
    slot.innerHTML = '<p class="loading">正在读取草稿…</p>';
    reader.append(slot);
    const done = (handled = true) => {
      if (!slot.isConnected) return;
      slot.remove();
      if (!rejected && (handled || fresh)) updateBadge(Math.max(0, state.pending - 1));
      if (!reader.children.length) reader.innerHTML = empty;
    };
    return () => item.item_kind === "topic_summary"
      ? openSummary(slot, item.id, epoch, done, read) : openDraft(slot, item.id, epoch, done, null, read);
  });
  window.scrollTo(0, 0);
  for (let start = 0; start < loads.length && epoch === state.epoch; start += 4) {
    await Promise.all(loads.slice(start, start + 4).map(load => load()));
  }
}

async function openDraft(reader, id, epoch, done, data = null, read = api) {
  try {
    data ||= await read(url(`/drafts/${id}`));
    if (epoch !== state.epoch || !reader.isConnected) return;
    if (state.filter === "pending" && !REVIEWABLE.includes(data.draft.status)) {
      done(false);
      return;
    }
    renderDraft(reader, data, () => openDraft(reader, id, epoch, done), done,
      latest => openDraft(reader, id, epoch, done, latest));
  } catch (error) {
    if (epoch === state.epoch && reader.isConnected) {
      reader.innerHTML = `<p class="error">${esc(error.message)}</p><button class="reload-detail">重试</button>`;
      $(".reload-detail", reader).onclick = () => openDraft(reader, id, epoch, done);
    }
  }
}
function summarySourcesHTML(sources) {
  const group = (kind, title) => {
    const items = sources.filter(source => source.disposition === kind);
    return `<details class="summary-sources"><summary>${title} · ${items.length} 张</summary>${items.map(source => `<article><h3>${esc(source.title || "来源卡片已删除")}</h3>${source.content ? `<p class="card-content">${esc(source.content)}</p>` : ""}</article>`).join("")}</details>`;
  };
  return group("written", "写进总结的卡片") + group("skipped", "未写入，仍正常保留的卡片");
}
async function openSummary(reader, id, epoch, removeCard, read = api) {
  try {
    const data = await read(url(`/topic-summaries/${id}`));
    if (epoch !== state.epoch || !reader.isConnected) return;
    const batch = data.batch;
    if (state.filter === "pending" && batch.status !== "pending") {
      removeCard(false);
      return;
    }
    const pending = batch.status === "pending";
    reader.innerHTML = `<article class="draft-card summary-draft" data-summary-id="${id}"><header class="draft-head"><span class="meta">主题总结</span><span class="meta">${esc(data.topic.name)} · ${esc(batch.window_start)} 至 ${esc(batch.window_end)}</span></header><h2>${esc(batch.title || "已撤销的总结")}</h2><p class="card-content">${esc(batch.content)}</p><p class="muted">${pending ? "正文和吸收清单只读。确认后，只有写进总结的卡片会被吸收；未写入的继续正常保留。" : "这篇总结已处理。"}</p>${summarySourcesHTML(data.sources)}<p class="error" role="alert"></p><div class="actions">${pending ? '<button class="danger reject-summary" type="button">驳回</button><button class="primary approve-summary" type="button">确认生效</button>' : ""}</div></article>`;
    const storageKey = `memory-summary-review:${state.space}:${id}`;
    const send = async (action) => {
      if (state.busy) return;
      if (action === "reject" && !window.confirm("驳回这篇总结？来源卡片继续保留，下次按更长的窗口重新整理。")) return;
      const payload = {expected_version: batch.version};
      if (action === "approve") {
        let key = sessionStorage.getItem(storageKey);
        if (!key) {key = uuidV4(); sessionStorage.setItem(storageKey,key);}
        payload.expected_policy_revision = data.policy_revision;
        payload.request_key = key;
      }
      busy(reader,true);
      let done = false;
      try {
        await api(url(`/topic-summaries/${id}/${action}`),{method:"POST",body:payload});
        sessionStorage.removeItem(storageKey);
        done = true;
        message(action === "approve" ? "总结已生效" : "总结已驳回，来源卡片继续保留");
      } catch (error) {
        $(".error",reader).textContent = error.network ? "未能确认处理结果，请重试或刷新核对。" : error.message;
        if (error.status === 409) {
          const reload = document.createElement("button");
          reload.textContent = "刷新总结";
          reload.onclick = () => openSummary(reader,id,epoch,removeCard);
          $(".error",reader).append(reload);
        }
      } finally {busy(reader,false);}
      if (done) removeCard();
    };
    $(".approve-summary",reader)?.addEventListener("click",() => send("approve"));
    $(".reject-summary",reader)?.addEventListener("click",() => send("reject"));
  } catch (error) {
    if (epoch === state.epoch && reader.isConnected) {
      reader.innerHTML = `<p class="error">${esc(error.message)}</p><button class="reload-detail">重试</button>`;
      $(".reload-detail",reader).onclick = () => openSummary(reader,id,epoch,removeCard);
    }
  }
}
const REVIEWABLE = ["pending", "structure_pending", "structure_failed"];
function draftStatus(draft) {
  if (draft.status === "approved") return "已收录到记忆里";
  if (draft.duplicate_memory_id) return "和已有的记忆重复，没有新增";
  if (draft.status === "rejected") return "已拒绝";
  return "";
}
function topicPicker(picks, configuration, initial, writable = true) {
  let topicOrder = [...(initial || [])];
  const maximum = state.contract.max_topics;
  const renderTopics = () => {
    const slots = topicOrder.length ? topicOrder : [null];
    const chosen = topicOrder.filter(Boolean);
    picks.innerHTML =
      slots
        .map(
          (id, index) =>
            `<span class="topic-pick${id ? "" : " empty"}"><span class="topic-name">${esc(configuration.topics.find((topic) => topic.id === id)?.name || "选择主题")}</span>${index === 0 && slots.length > 1 ? '<small class="topic-primary">主</small>' : ""}<select class="topic-select" data-index="${index}" aria-label="${index === 0 ? "主要主题" : `第 ${index + 1} 个主题`}" ${writable ? "" : "disabled"}>${id ? "" : '<option value="">选择主题</option>'}${configuration.topics.map((topic) => `<option value="${topic.id}" ${topic.id === id ? "selected" : ""} ${topic.id !== id && chosen.includes(topic.id) ? "disabled" : ""}>${esc(topic.name)}</option>`).join("")}</select>${index > 0 && writable ? `<button type="button" class="quiet remove-topic" data-index="${index}" aria-label="去掉第 ${index + 1} 个主题">×</button>` : ""}</span>`,
        )
        .join("") +
      (writable && chosen.length && slots.length < maximum
        ? '<button type="button" class="quiet add-topic">+ 主题</button>'
        : "");
    $$(".topic-select", picks).forEach(
      (control) =>
        (control.onchange = () => {
          const index = Number(control.dataset.index);
          const value = control.value ? Number(control.value) : null;
          if (!topicOrder.length) topicOrder = [value];
          else topicOrder[index] = value;
          renderTopics();
          picks.dispatchEvent(new Event("change", {bubbles: true}));
        }),
    );
    $$(".remove-topic", picks).forEach(
      (button) =>
        (button.onclick = () => {
          topicOrder.splice(Number(button.dataset.index), 1);
          renderTopics();
          picks.dispatchEvent(new Event("change", {bubbles: true}));
        }),
    );
    const add = $(".add-topic", picks);
    if (add)
      add.onclick = () => {
        topicOrder.push(null);
        renderTopics();
        const last = $$(".topic-select", picks).at(-1);
        last.focus();
        try { last.showPicker?.(); } catch { /* the chip stays tappable */ }
      };
  };
  renderTopics();
  return () => topicOrder.filter(Boolean);
}

function structureFailure(code) {
  return ({
    "structure:timeout": "整理时模型超时了",
    "structure:TimeoutError": "整理时模型超时了",
    "structure:rate_limited": "整理时模型服务限流了",
    "structure:provider": "模型服务未能完成整理",
    "structure:ModelCallError": "模型服务未能完成整理",
    "structure:format": "模型返回的内容格式不符合要求",
    "structure:ContractError": "模型返回的内容格式不符合要求",
    "structure:credentials": "整理结果包含不能保存的凭证信息",
    "structure:CredentialContent": "整理结果包含不能保存的凭证信息",
    "structure:configuration_changed": "重新整理时设置有变化",
    "structure:material_expired": "重新整理时原文已过期",
  })[code] || "整理未完成，暂时无法确定原因";
}
function importOriginalHTML(original) {
  if (!original) return "";
  return `<details class="import-original"><summary>导入原文</summary>${original.deleted_at ? '<p class="muted">原文已过保留期限或已删除。</p>' : `<p class="card-content">${esc(original.text)}</p>`}</details>`;
}

function renderDraft(reader, data, reloadCard, removeCard, replaceCard) {
  const { draft, source, configuration } = data;
  // Reviewers only judge whether the card reads true. Model-filled structure
  // (importance, emotion, layers, entities, relations, evidence) is carried
  // through unchanged instead of being shown as decisions.
  const p = draft.payload || draft.narrative;
  let draftVersion = draft;
  const writable = REVIEWABLE.includes(draft.status) && !source.deleted_at;
  const complete = !!draft.payload;
  const policyChanged = data.configuration_changes.length > 0;
  const date = p.source_date || draft.business_date || "";
  const status = draftStatus(draft);
  const unfinished = {
    structure_pending:
      "这张草稿还在整理中，还没分好主题。可以等整理完再审，也可以现在选好主题直接收录。",
    structure_failed: structureFailure(draft.error_code) + "。可以重新整理，也可以选好主题后直接收录。",
  };
  reader.innerHTML = `<article class="draft-card" data-draft-id="${draft.id}"><header class="draft-head"><span class="meta">${esc(date)}${status ? " · " + esc(status) : ""}${source.supplement ? '<span class="tag">补记</span>' : ""}</span>${writable && !source.deleted_at ? '<span class="edit-hint">点击空白处可编辑</span>' : ""}</header>${policyChanged && writable ? `<aside class="configuration-warning" role="alert"><h3>生成这张草稿后，设置有改动</h3><ul>${data.configuration_changes.map((change) => `<li>${esc(change)}</li>`).join("")}</ul><p>看一眼正文中的名字和人物指代是否准确，再确认收录。</p></aside>` : ""}${data.manual_review && writable ? '<p class="hint">这张到了自动收录的时间，但生成后设置或原对话有改动，所以没有自动收录。看一眼没问题，点收录就行。</p>' : ""}${!complete && writable ? `<p class="hint">${unfinished[draft.status] || unfinished.structure_failed}</p>` : ""}${source.deleted_at ? '<p class="hint">原对话已删除，这张草稿不能再修改或收录。</p>' : ""}${source.material_kind === "memory" ? importOriginalHTML({text: source.segments?.[0]?.text, deleted_at: source.deleted_at}) : ""}${draft.error_code === "import_approval_failed" && writable ? '<p class="hint">导入时收录未完成，可以核对后手动收录。</p>' : ""}<form class="draft-form"><div class="readfield title"><label class="fieldcaption" for="draft-title-${draft.id}">标题</label><textarea id="draft-title-${draft.id}" name="title" rows="1" required>${esc(p.title)}</textarea></div><div class="readfield body"><label class="fieldcaption" for="draft-content-${draft.id}"><span>正文</span><span class="wordcount">${p.content.length} 字</span></label><textarea id="draft-content-${draft.id}" name="content" rows="1" required>${esc(p.content)}</textarea></div><div class="readfield summary"><label class="fieldcaption" for="draft-summary-${draft.id}">摘要</label><textarea id="draft-summary-${draft.id}" name="summary" rows="1" required>${esc(p.summary)}</textarea></div><div class="draft-props"><div class="prop"><div class="prop-head"><span class="prop-label" id="topic-label-${draft.id}">主题</span><label class="check milestone"><input type="checkbox" name="is_milestone" ${p.is_milestone ? "checked" : ""}>里程碑</label></div><div class="topic-picks" role="group" aria-labelledby="topic-label-${draft.id}"></div></div></div>${writable ? saveStatusHTML() : ""}<p class="error draft-error" role="alert"></p><button type="button" class="quiet reload-draft" hidden>读取最新版本</button><p class="draft-result" role="status"></p><div class="actions">${draft.status === "structure_failed" && writable ? '<button type="button" class="quiet restructure-draft">重新整理</button>' : ""}<button type="button" class="danger reject-draft">拒绝</button><span class="approval-area">${policyChanged && writable ? '<span class="approval-note">将按新设置收录</span>' : ""}<span class="approval-buttons"><button type="submit" class="primary approve-draft">确认收录</button></span></span></div></form></article>`;
  const form = $(".draft-form", reader);
  const reload = $(".reload-draft", form);
  const rejectable = REVIEWABLE.includes(draft.status);
  if (!writable) {
    $$("input,textarea,select,button", form).forEach(
      (element) => (element.disabled = true),
    );
    $(".approve-draft", form).hidden = true;
  }
  reload.disabled = false;
  $(".reject-draft", form).disabled = !rejectable;
  $(".reject-draft", form).hidden = !rejectable;
  $$(".readfield textarea", form).forEach((textarea) => {
    fitTextarea(textarea);
    for (const event of ["input", "focus", "blur"]) {
      textarea.addEventListener(event, () => fitTextarea(textarea));
    }
  });
  $('[name="content"]', form).oninput = (event) => {
    $(".wordcount", form).textContent = event.target.value.length + " 字";
  };
  // Topics: the first dropdown is the primary topic; up to max_topics in all.
  const picks = $(".topic-picks", form);
  const chosenTopics = topicPicker(picks, configuration, p.topic_ids, writable);
  const maximum = state.contract.max_topics;
  const collect = () => {
    const values = Object.fromEntries(new FormData(form));
    return {
      title: values.title,
      content: values.content,
      summary: values.summary,
      importance: p.importance,
      evidence: p.evidence,
      experience_mode: p.experience_mode || "external",
      cognitive_status: p.cognitive_status || "stable",
      decay_layer: p.decay_layer || "tier_4_episode",
      // A business day can differ from the calendar day and is not the date
      // of an event recalled in the conversation. Unknown event dates stay null.
      source_date: p.source_date ?? null,
      is_milestone: !!values.is_milestone,
      valence: p.valence ?? null,
      arousal: p.arousal ?? null,
      topic_ids: chosenTopics(),
      entities: p.entities || [],
      relations: p.relations || [],
    };
  };
  const reviewStorage = `memory-review:${state.space}:${draft.id}`;
  let uncertain = sessionStorage.getItem(reviewStorage);
  const result = $(".draft-result", form);
  const error = $(".draft-error", form);
  const showError = (exc) => {
    errorAt(error, exc);
    if (exc.status === 409) reload.hidden = false;
  };
  const saveStatus = $(".autosave-status", form);
  const saver = writable ? autoSave(saveStatus, collect, async (payload) => {
    if (!payload.topic_ids.length) throw new Error("请先选一个主题");
    try {
      const actual = await api(url(`/drafts/${draft.id}`), {
        method: "PUT",
        body: {
          payload,
          expected_version: draftVersion.version,
          expected_policy_revision: configuration.revision,
        },
      });
      if (form.isConnected) draftVersion = actual;
      reload.hidden = true;
    } catch (exc) {
      if (exc.status === 409) reload.hidden = false;
      throw exc;
    }
  }) : null;
  if (saver) wireAutoSave(form, saver);
  reload.onclick = async () => {
    if (state.busy) return;
    if (saver && !await saver.flush() && !window.confirm("读取最新版本会丢弃这张草稿尚未保存的修改。继续？")) return;
    saver?.dispose();
    await reloadCard();
  };
  $(".reject-draft", form).onclick = async () => {
    if (state.busy || !window.confirm("拒绝这张草稿？"))
      return;
    busy(form, true);
    try {
      await saver?.flush();
      await api(url(`/drafts/${draft.id}/reject`), {
        method: "POST",
        body: { expected_version: draftVersion.version },
      });
      sessionStorage.removeItem(reviewStorage);
      message("草稿已拒绝");
      saver?.dispose();
      removeCard();
    } catch (exc) {
      showError(exc);
    } finally {
      state.busy = false;
      if (form.isConnected) busy(form, false);
    }
  };
  const finish = async (actual) => {
    if (!["approved", "rejected"].includes(actual.status)) return false;
    if (actual.review_key !== uncertain) {
      sessionStorage.removeItem(reviewStorage);
      uncertain = null;
      message("这张草稿已经在别处处理过了");
      saver?.dispose();
      removeCard();
      return true;
    }
    sessionStorage.removeItem(reviewStorage);
    uncertain = null;
    message(
      actual.status === "approved" ? "已收录" : "和已有的记忆重复，没有新增",
    );
    saver?.dispose();
    removeCard();
    return true;
  };
  async function checkResult() {
    const current = await api(url(`/drafts/${draft.id}`));
    return finish(current.draft);
  }
  if (uncertain && writable) {
    result.innerHTML =
      '上次收录结果待核对。<button type="button" class="check-result">核对收录结果</button>';
    $(".check-result", form).onclick = async () => {
      try {
        if (!(await checkResult()))
          message("尚未查到已提交结果，可以使用原请求再次确认收录");
      } catch (exc) {
        showError(exc);
      }
    };
  }
  const restructure = $(".restructure-draft", form);
  if (restructure) restructure.onclick = async () => {
    if (state.busy || form.inert) return;
    const saved = await saver.flush();
    if (!saved && !window.confirm("重新整理会丢弃这张草稿尚未保存的修改。继续？")) return;
    if (!form.isConnected || form.inert) return;
    if (draftVersion.status !== "structure_failed") {
      saver.dispose();
      await reloadCard();
      return;
    }
    busy(form, true, false);
    error.textContent = "";
    result.textContent = "正在重新整理…";
    try {
      const queued = await api(url(`/drafts/${draft.id}/restructure`), {
        method: "POST", body: {expected_version: draftVersion.version},
      });
      const deadline = Date.now() + queued.wait_seconds * 1000;
      while (form.isConnected && Date.now() < deadline) {
        const latest = await api(url(`/drafts/${draft.id}`));
        if (latest.draft.version !== queued.version) {
          saver.dispose();
          await replaceCard(latest);
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
      if (form.isConnected) {
        result.textContent = "整理结果尚未确认，可以读取最新版本。";
        reload.hidden = false;
      }
    } catch (exc) {
      showError(exc);
      result.textContent = "";
      if (exc.network) reload.hidden = false;
    } finally {
      if (form.isConnected) busy(form, false, false);
    }
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (state.busy || !writable) return;
    error.textContent = "";
    const chosen = chosenTopics();
    if (chosen.length < 1 || chosen.length > maximum) {
      error.textContent = "请先选一个主题";
      $(".topic-select", picks)?.focus();
      return;
    }
    busy(form, true);
    result.textContent = "正在收录…";
    try {
      // Read form values even while buttons are disabled; controls remain readable.
      if (uncertain && (await checkResult())) return;
      // Finishing an incomplete draft or accepting new settings also requires a save.
      const mustSave = !draftVersion.payload || draftVersion.policy_revision !== configuration.revision;
      if (!await saver.flush(mustSave)) {
        result.textContent = "草稿保存成功后才能收录";
        return;
      }
      uncertain = uncertain || uuidV4();
      sessionStorage.setItem(reviewStorage, uncertain);
      const actual = await api(url(`/drafts/${draft.id}/approve`), {
        method: "POST",
        body: {
          expected_version: draftVersion.version,
          expected_policy_revision: configuration.revision,
          request_key: uncertain,
        },
      });
      await finish(actual);
    } catch (exc) {
      if (exc.network) {
        try {
          if (await checkResult()) return;
        } catch {}
        result.textContent =
          "收录结果尚未确认。再次点击确认会先核对原请求，不会根据列表变化猜测成功。";
      } else {
        result.textContent = "收录未完成，草稿和编辑内容保留";
        if (exc.status !== 503) {
          sessionStorage.removeItem(reviewStorage);
          uncertain = null;
        }
      }
      showError(exc);
    } finally {
      state.busy = false;
      if (form.isConnected) busy(form, false);
    }
  };
}
function aliasList(value) {
  // Aliases are typed on one line; accept 顿号, commas, semicolons or line breaks.
  return [...new Set(value.split(/[\n、，,；;]/).map((item) => item.trim()).filter(Boolean))];
}
function lines(value) {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
function participantsForm(config, initialize) {
  return `<form id="participants-form"><div class="people">${["user", "assistant"].map((role) => `<section class="person"><h3>${role === "user" ? "你" : "TA"}</h3>${field("名字", role + "_name", config?.participants[role].name || "", "text", `required maxlength="200" placeholder="${role === "user" ? "例：林小满" : "例：顾言"}"`)}<label>又名（如小名）<input name="${role}_aliases" type="text" maxlength="1000" placeholder="${role === "user" ? "例：满满、小满" : "例：阿言、言言"}" value="${esc(config?.participants[role].aliases.join("、") || "")}"></label></section>`).join("")}</div><p class="muted">又名可以空着，也可以填多个，用顿号隔开。聊天里出现这些名字时，记忆系统会知道说的是同一个人。想让 TA 怎么称呼你，请写在人设或核心记忆里。</p>${initialize ? `<label>记忆主题模板（创建后固定）<select name="topic_template"><option value="lover">恋人（默认）</option><option value="general">通用</option></select></label><p class="muted" id="template-preview"></p>` : ""}<p class="error" role="alert"></p><div class="actions"><button class="primary">${initialize ? "创建空间" : "保存参与者"}</button></div></form>`;
}
function wireParticipants(form, config, initialize) {
  track(form);
  const submit = $(".actions button", form);
  if (!initialize) {
    submit.setAttribute("aria-live", "polite");
    const reset = () => { submit.textContent = "保存参与者"; };
    form.addEventListener("input", reset);
    form.addEventListener("change", reset);
  }
  if (initialize) {
    const preview = () =>
      ($("#template-preview").textContent = "记忆会按这些主题归类：" + state.contract.topic_presets[
        form.elements.topic_template.value
      ]
        .map((topic) => topic.name + (topic.is_fallback ? "（兜底）" : ""))
        .join(" · "));
    form.elements.topic_template.onchange = preview;
    preview();
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (state.busy) return;
    const values = Object.fromEntries(new FormData(form));
    const errorBox = $(".error", form);
    errorBox.textContent = "";
    busy(form, true);
    try {
      // 首发一个安装只对应一位 AI，空间编号固定，不让用户填写。
      const space = initialize ? "default" : state.space;
      const latest = await api(
        `/api/spaces/${encodeURIComponent(space)}/participants`,
        {
          method: "PUT",
          body: {
            expected_revision: config?.revision || 0,
            user: { name: values.user_name, aliases: aliasList(values.user_aliases) },
            assistant: {
              name: values.assistant_name,
              aliases: aliasList(values.assistant_aliases),
            },
            ...(initialize ? { topic_template: values.topic_template } : {}),
          },
        },
      );
      state.dirty = false;
      if (!initialize) {
        Object.assign(config, latest);
        submit.textContent = "已保存 ✓";
      }
      state.spaces = await api("/api/spaces");
      if (initialize) {
        await finishInitialize();
        return;
      }
      state.space = space;
      sessionStorage.setItem("memory-space", space);
    } catch (error) {
      // The space may have been created even though the reply never arrived;
      // a retry would then only hit "template already chosen". Check first.
      if (initialize) {
        try {
          state.spaces = await api("/api/spaces");
        } catch {
          // Keep the original error below.
        }
        if (state.spaces.some((s) => s.id === "default")) {
          await finishInitialize();
          return;
        }
      }
      if (error.message === "两个参与者的名字/别名不能重叠，纯称呼词不能作为参与者别名") {
        errorBox.textContent = "两个人的名字或又名有重复，或者填了宝宝、老婆这类两个人都可能用的爱称。爱称不用填在这里，想让 TA 这么叫你，写在人设或核心记忆里。";
      } else {
        errorAt(errorBox, error);
      }
    } finally {
      state.busy = false;
      if (form.isConnected) busy(form, false);
    }
  };
}
async function finishInitialize() {
  // 首发一个安装只对应一位 AI，空间编号固定为 default。
  clearPageCache();
  state.space = "default";
  sessionStorage.setItem("memory-space", state.space);
  // 重装后空间编号仍是 default，清掉旧空间留下的"开始使用"已完成标记。
  try { localStorage.removeItem(`amber-onboarding-done:${state.space}`); } catch { /* ignore */ }
  state.dirty = false;
  message("空间已创建，可以开始使用");
  await navigate("overview", false);
}
// Only a card TA actually used gets a mark; unused or unreported cards stay unmarked.
function usedByAssistant(receipt, memoryId) {
  return ["reported", "judged"].includes(receipt.status) && (receipt.reported_ids || []).includes(memoryId);
}
// Blank lines between paragraphs become a half-line gap instead of a full empty line.
const paragraphsHTML = (text) => esc(text).split(/\n[ \t]*\n+/).map((part) => `<span class="para">${part}</span>`).join("");
const bodyText = (parts) => (parts || []).map((part) => part.type === "text" ? part.text : "[曾发送图片，图片内容未保留]").join("");
const shortTime = (value) => value ? value.slice(5, 16).replace("T", " ") : "";
// The space list carries the assistant's configured name.
const assistantName = () => state.spaces.find((space) => space.id === state.space)?.name || "";
function retentionLabel(days) {
  if (days == null) return "永久";
  return days === 365 ? "1 年" : `${days} 天`;
}
// One fold per day, newest open: today is what matters; older days stay a tap away.
async function summariesPage(main, epoch, read) {
  let closeEditor;
  let serial = 0;
  async function load(page, fetchPage = api) {
    const request = ++serial;
    const data = await fetchPage(url(page === 1 ? "/summaries?size=100" : `/summaries?size=100&page=${page}`));
    if (epoch !== state.epoch || request !== serial) return;
    const days = new Map();
    for (const item of data.items) {
      if (!days.has(item.business_date)) days.set(item.business_date, []);
      days.get(item.business_date).push(item);
    }
    const time = (item) => `${(item.start_at || "").slice(11, 16)}–${(item.end_at || "").slice(11, 16)}`;
    const history = [...days].map(([day, items], index) =>
      `<details class="summary-day" ${index === 0 ? "open" : ""}><summary><span>${diaryDate(day)}</span></summary>${items.map((item) =>
        `<article class="summary-entry card" data-summary="${esc(item.id)}"><h2 class="summary-when">${esc(time(item))}</h2><div class="summary-reader"></div></article>`).join("")}</details>`).join("");
    const retention = data.summary_retention_days;
    const scope = retention == null ? "及时摘要永久保留。" : `及时摘要保留最近 ${retentionLabel(retention)}。`;
    const paginated = data.total > data.size || data.page > 1;
    const empty = page === 1 ? "还没有及时摘要。对话达到条件后会自动生成。" : "这一页没有及时摘要。";
    main.innerHTML = `<section id="summary-library" aria-label="及时摘要记录">${history || `<p class="empty">${empty}</p>`}${paginated ? pager(data) : ""}<p class="muted summary-retention">${esc(scope)}</p></section>`;
    for (const item of data.items) {
      show($(`[data-summary="${item.id}"] .summary-reader`, main), item);
    }
    if (paginated) wirePager(main, data, async (next) => {
      if (!await allowLeave() || epoch !== state.epoch) return;
      closeEditor?.();
      try {
        await load(next);
        if (epoch === state.epoch) window.scrollTo(0, 0);
      } catch (error) {
        if (epoch === state.epoch) message(error.message);
      }
    });
  }
  function show(target, saved) {
    const editButton = saved.revision
      ? '<div class="summary-actions"><button type="button" class="quiet edit-summary">编辑</button></div>'
      : "";
    target.innerHTML = `<p class="summary-text">${esc(saved.content || "")}</p>${editButton}`;
    const button = $(".edit-summary", target);
    if (!button) return;
    button.onclick = async () => {
      if (!await allowLeave() || !target.isConnected) return;
      closeEditor?.();
      closeEditor = editRevisionedText(target, {
        kind: "summary",
        label: "摘要正文",
        path: url(`/summaries/${saved.id}`),
        saved,
        onClose: (updated) => {
          closeEditor = null;
          show(target, updated);
        },
      });
    };
  }
  await load(1, read);
}
const RECALL_STEPS = {cleaning: "整理关键词", keyword: "关键词搜索", embedding: "理解这句话", vector: "按意思搜索", graph_seeds: "按人和事搜索", graph: "按人和事搜索", keyword_entity_filter: "按人和事搜索", hydrate: "读取记忆", document_rerank: "第一道排序", llm_rerank: "挑选记忆", source_references: "读取来源"};
function recallReason(code, step) {
  const text = String(code || "");
  if (step === "document_rerank" && [
    "document_rerank_http_400", "invalid_document_rerank_response", "document_rerank_format_mismatch",
  ].includes(text)) return "请确认填的是排序模型（rerank），不是聊天模型，并检查 FORMAT 是否对应";
  if (text.endsWith("_model_unconfigured")) return "没有配置模型";
  if (/_http_40[13]$/.test(text)) return "密钥不对或没有权限";
  if (/_http_402$/.test(text)) return "余额不足";
  if (/_http_429$/.test(text)) return "请求太频繁，被模型平台限流";
  if (/_http_404$/.test(text)) return "模型名或地址不对";
  if (/_http_5\d\d$/.test(text)) return "模型平台临时出错";
  if (/timeout/i.test(text)) return "超时";
  if (text.endsWith("_content_filter")) return "被模型的内容审核拦下";
  return "出错";
}
function recallAdvice(step) {
  if (["embedding", "document_rerank"].includes(step)) {
    return "。这一步是安装时设定的，要改 .env 后重新运行 ./install.sh";
  }
  return ` <a href="${pageURL("set-models", "work")}" data-go="set-models" data-chapter="work">去模型配置</a>`;
}
function sentinelDetail(sentinel) {
  if (!sentinel) return "";
  const reasons = {
    missing_model: "未配置哨兵模型，使用原话",
    timeout: "哨兵超时，使用原话",
    prompt_unavailable: "哨兵提示词读取失败，使用原话",
    history_error: "最近两轮原话读取失败，使用原话",
    request_error: "哨兵请求失败，使用原话",
    content_filtered: "哨兵模型拦截了内容，使用原话",
    model_mismatch: "哨兵实际返回的模型和配置不符，使用原话",
    incomplete_response: "哨兵回复不完整，使用原话",
    invalid_response: "哨兵回复格式不合格，使用原话",
  };
  const searchText = sentinel.reason === "rewritten" && sentinel.query ? sentinel.query : "使用原话";
  const reason = reasons[sentinel.reason];
  return `<p class="meta recall-search-text">本轮检索句：${esc(searchText)}</p>${reason ? `<p class="meta">${esc(reason)}</p>` : ""}`;
}

function recallProblems(errors) {
  return Object.entries(errors || {}).map(([step, code]) => {
    const text = `${RECALL_STEPS[step] || "检索"}失败：${recallReason(code, step)}`;
    return `<span>${esc(text)}${recallAdvice(step)}</span>`;
  }).join("；");
}
async function conversationsPage(main, epoch, read, keepView, openSupplement) {
  const status = {failed: "上游失败 · 未获回应", incomplete: "未完成", generating: "正在回复", waiting_tools: "等待工具"};
  const recallStatus = {ok: "", empty: "未召回卡片", failed: "召回失败，本轮未注入记忆", timeout: "召回超时，本轮未注入记忆", degraded: "部分检索没完成，已用找到的记忆", skipped_image: "纯图片消息，跳过召回", expired: "原文已删除", not_run: "未记录召回"};
  const toggle = $(".conversation-delete-toggle");
  const supplementToggle = $(".conversation-supplement-toggle");
  const dateAction = $(".conversation-date");
  const dateInput = $("input", dateAction);
  // On iPhone each tap updates the value. Dismissing the native calendar blurs the field.
  const commitDateOnBlur = /iPhone|iPod/.test(navigator.userAgent);
  const jumpBar = $(".conversation-jump-bar");
  // Keep the same text node in the sticky header across date jumps.
  const jumpText = document.createTextNode("");
  $(".conversation-jump-status", jumpBar).replaceChildren(jumpText);
  const actionMenu = $(".conversation-menu-wrap");
  const menuButton = $(".conversation-menu-button", actionMenu);
  const menu = $(".conversation-menu", actionMenu);
  // Close the 补记/删除 menu on any tap outside it; the listener only lives while the menu is open.
  const closeOnOutside = (event) => { if (!actionMenu.contains(event.target)) closeMenu(); };
  function closeMenu() {
    menu.hidden = true;
    menuButton.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", closeOnOutside);
  }
  menuButton.onclick = () => {
    if (!menu.hidden) return closeMenu();
    menu.hidden = false;
    menuButton.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", closeOnOutside);
  };
  actionMenu.onkeydown = (event) => {
    if (event.key !== "Escape" || menu.hidden) return;
    event.preventDefault();
    closeMenu();
    menuButton.focus();
  };
  actionMenu.hidden = true;
  toggle.hidden = true;
  supplementToggle.hidden = true;
  dateAction.hidden = true;
  jumpBar.hidden = true;
  function tokenUsageHTML(requests) {
    const isCount = value => Number.isSafeInteger(value) && value >= 0;
    const usage = requests.map(request => request.usage);
    const fields = [
      ["输入", item => item?.prompt_tokens],
      ["输出", item => item?.completion_tokens],
      ["缓存", item => [item?.prompt_cache_hit_tokens, item?.prompt_tokens_details?.cached_tokens].find(isCount)],
    ];
    const parts = fields.flatMap(([label, count]) => {
      const values = usage.map(count).filter(isCount);
      if (!values.length) return [];
      const sum = values.reduce((total, value) => total + value, 0);
      if (!isCount(sum)) return [];
      return [`${label} ${sum}${values.length < usage.length ? "（部分）" : ""}`];
    });
    return parts.length ? `<span class="conversation-usage" title="本轮 token 用量">${parts.join(" · ")}</span>` : "";
  }
  function summaryHTML(progress, attemptId = null) {
    if (!progress) return "";
    const count = `摘要：${esc(progress.cycle_count)}/${esc(progress.trigger_count)} 条`;
    const states = {
      generating: '<span class="conversation-summary-generating">生成中</span>',
      success: '<span class="conversation-summary-success" role="img" aria-label="摘要已生成">✓</span>',
      failed: attemptId ? `<button type="button" class="conversation-summary-failed" data-summary-retry="${esc(attemptId)}" title="摘要生成失败，点击重试" aria-label="重试生成及时摘要">!</button>` : "",
    };
    const indicator = progress.status === "success" || attemptId ? states[progress.status] : "";
    return `${count} ${indicator || ""}`;
  }
  function turnHTML(turn) {
    const assistant = turn.messages.filter(m =>
      m.role === "assistant" && (m.display_text ?? bodyText(m.content_parts)).trim()
    ).pop();
    const sentinelMessage = turn.has_sentinel && (assistant || turn.messages.find(m => m.role === "user"));
    const incomplete = turn.generation_state === "incomplete" || turn.messages.some(m => m.content_state === "incomplete");
    const incompleteMessage = incomplete ? assistant || turn.messages.find(m => m.role === "user") : null;
    const usage = assistant ? tokenUsageHTML(turn.requests || []) : "";
    const events = turn.messages.map((m, index) => {
      const ai = m.role === "assistant";
      const body = turn.content_deleted_at ? "原文已删除" : (m.display_text ?? bodyText(m.content_parts));
      const recall = (ai && turn.recall_count > 0) || m === sentinelMessage
        ? `<details class="conversation-recall" data-turn="${turn.id}" data-request="${m.request_id}"><summary>${turn.recall_count ? `本轮召回 ${turn.recall_count} 张记忆` : "本轮召回信息"}</summary><div class="recall-detail"></div></details>`
        : "";
      const progress = turn.summary_progress;
      const meta = m === assistant
        ? `<div class="conversation-reply-meta">${usage}<span class="conversation-summary" aria-live="polite"${progress ? "" : " hidden"}>${summaryHTML(progress)}</span></div>`
        : "";
      const html = ai && !body.trim() ? "" : `<section class="conversation-message ${ai ? "assistant" : "user"}"><div class="conversation-heading"><span>${ai ? esc(assistantName()) : "你"}</span>${m === incompleteMessage ? '<span class="conversation-state">未完成</span>' : ""}<time datetime="${esc(m.occurred_at)}">${esc(m.occurred_at?.slice(11, 16))}</time></div><p class="conversation-body">${paragraphsHTML(body)}</p>${recall}${meta}</section>`;
      return {index: m.event_index ?? index, html};
    });
    for (const tool of turn.tool_calls || []) {
      events.push({index: tool.event_index, html: `<p class="conversation-tool">${esc(tool.label)} · ${esc(tool.outcome)}</p>`});
    }
    events.sort((a, b) => a.index - b.index);
    const active = ["pending", "generating"].includes(turn.generation_state);
    const select = `<button type="button" class="conversation-select" data-position="${turn.position_id}" data-turn-id="${turn.id}" data-can-delete="${!active}" data-can-supplement="${Boolean(turn.supplementable)}" aria-label="选择聊天轮次 ${turn.position_id}" aria-pressed="false"${active ? " disabled" : ""}></button>`;
    const turnStatus = turn.generation_state === "incomplete" && incompleteMessage ? "" : status[turn.generation_state];
    return `<article class="conversation-turn" data-turn="${turn.id}" data-position="${turn.position_id}" data-business-day="${esc(turn.business_date)}" data-summarized="${Boolean(turn.summarized)}">${select}${turn.history_omitted?.turns ? `<p class="conversation-state history-omitted">原话太长，这轮最早的 ${turn.history_omitted.turns} 轮没发给 TA（已提醒 TA 前面有省略）。写好摘要后会接上。</p>` : ""}${events.map(event => event.html).join("")}${turnStatus ? `<p class="conversation-state">${turnStatus}</p>` : ""}</article>`;
  }
  function daysHTML(items) {
    const days = new Map();
    for (const turn of items) {
      const day = turn.created_at.slice(0, 10);
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(turn);
    }
    return [...days.keys()].sort().map(day => {
      const date = new Date(`${day}T00:00:00Z`);
      const weekday = "日一二三四五六"[date.getUTCDay()];
      const heading = `${date.getUTCMonth() + 1}月${date.getUTCDate()}日 周${weekday}`;
      return `<section class="conversation-day" aria-label="${heading}"><h2><time datetime="${esc(day)}">${heading}</time></h2>${days.get(day).map(turnHTML).join("")}</section>`;
    }).join("");
  }
  function wireRecall(root) {
    $$(".conversation-recall", root).forEach((detail) => detail.addEventListener("toggle", async () => {
      if (!detail.open || detail.dataset.loaded) return;
      const target = $(".recall-detail", detail);
      target.textContent = "正在读取本轮记忆…";
      try {
        const result = await api(url(`/conversations/${detail.dataset.turn}/recall`));
        if (!detail.isConnected) return;
        const snapshot = result.recall_snapshot || {};
        const receipt = result.requests.find((r) => String(r.id) === detail.dataset.request)?.usage_receipt || {};
        const problems = recallProblems(snapshot.errors);
        const status = snapshot.status === "timeout" && snapshot.cards?.length
          ? "召回超时，已用来得及找到的记忆"
          : recallStatus[snapshot.status] ?? "未记录召回";
        const cards = (snapshot.cards || []).map((card) => {
          const sources = (card.attached_children || []).map((child) => {
            const label = `附带来源 M-${child.memory_id} · ${child.title || "未命名卡片"}`;
            const date = child.source_date ? `<time datetime="${esc(child.source_date)}">${esc(child.source_date)}</time>` : "";
            return `<details class="recalled-source"><summary>${esc(label)}${date}</summary><p>${esc(child.content)}</p></details>`;
          }).join("");
          return `<div class="recalled-card"><h3>${esc(card.title || "未命名卡片")}${usedByAssistant(receipt, card.memory_id) ? '<span class="receipt-label used">TA 用了</span>' : ""}</h3><p>${esc(card.content)}</p>${sources}</div>`;
        }).join("");
        target.innerHTML = `${status ? `<p class="meta">${esc(status)}</p>` : ""}${problems ? `<p class="meta recall-problems">${problems}</p>` : ""}${cards || '<p class="muted">本轮没有注入卡片。</p>'}`;
        target.insertAdjacentHTML("afterbegin", sentinelDetail(snapshot.sentinel));
        wireGo(target);
        detail.dataset.loaded = "1";
      } catch (error) {
        target.innerHTML = `<p class="error">${esc(error.message)}；收起后重新展开可重试。</p>`;
      }
    }));
  }
  const historyPath = (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return url(query ? `/conversations?${query}` : "/conversations");
  };
  const initialPosition = new URLSearchParams(location.search).get("at");
  let data;
  try {
    data = await read(historyPath(initialPosition ? {at: initialPosition} : {}));
  } catch (error) {
    if (!initialPosition || error.status !== 404 || epoch !== state.epoch) throw error;
    history.replaceState({}, "", pageURL("conversations"));
    message(error.message);
    data = await read(historyPath());
  }
  if (epoch !== state.epoch) return;
  main.innerHTML = `
    <p class="conversation-more conversation-page-marker meta" role="status"></p><div class="conversation-list"></div><p class="conversation-newer conversation-page-marker meta" role="status"></p>
    <button type="button" class="icon-button conversation-latest" aria-label="回到最新" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v15m-6-6 6 6 6-6"/></svg></button>
    <div class="conversation-delete-bar" role="group" aria-label="所选聊天轮次" hidden><span class="conversation-supplement-status meta" role="status" hidden></span><button type="button" class="conversation-delete-confirm is-delete" disabled>删除 0 轮</button><a class="conversation-supplement-review" href="${pageURL("review")}" hidden>去待审核</a><button type="button" class="quiet conversation-delete-cancel">取消</button></div>`;
  const list = $(".conversation-list", main);
  const latest = $(".conversation-latest", main);
  const markers = {before: $(".conversation-more", main), after: $(".conversation-newer", main)};
  const pageHead = jumpBar.parentElement;
  function updateSummaryBoundaries() {
    $$(".conversation-summary-boundary", list).forEach(marker => marker.remove());
    let previous;
    for (const turn of $$(".conversation-turn", list)) {
      if (previous?.dataset.businessDay === turn.dataset.businessDay
          && previous.dataset.summarized === "true" && turn.dataset.summarized === "false") {
        turn.insertAdjacentHTML("beforebegin", '<p class="conversation-summary-boundary">以上已压成摘要</p>');
      }
      previous = turn;
    }
  }
  let summaryState, summaryPoll, displayedAttempt, queuedRetryUntil = 0;
  const currentPage = () => epoch === state.epoch && list.isConnected;
  const distanceFromBottom = () => document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
  function renderSummaryState({keepBottom = false} = {}) {
    const atBottom = keepBottom && !anchor && distanceFromBottom() <= 2;
    const attempt = summaryState?.attempt;
    const field = turnId => $(`.conversation-turn[data-turn="${turnId}"] .conversation-summary`, list);
    if (displayedAttempt?.turn_id && displayedAttempt.turn_id !== attempt?.turn_id) {
      const previousField = field(displayedAttempt.turn_id);
      if (previousField?.querySelector("[data-summary-retry], .conversation-summary-generating")) {
        previousField.innerHTML = summaryHTML({...displayedAttempt, status: null});
      }
    }
    displayedAttempt = attempt;
    const target = attempt && field(attempt.turn_id);
    if (target) {
      const html = summaryHTML({...attempt, status: summaryState.status}, attempt.id);
      if (target.innerHTML !== html) target.innerHTML = html;
      target.hidden = false;
    }
    if (attempt && summaryState.status === "success") {
      const covered = new Set(summaryState.covered_turn_ids.map(String));
      for (const turn of $$(".conversation-turn", list)) {
        if (turn.dataset.businessDay === attempt.business_date) {
          turn.dataset.summarized = String(covered.has(turn.dataset.turn));
        }
      }
    }
    updateSummaryBoundaries();
    if (atBottom) window.scrollTo(0, document.documentElement.scrollHeight);
  }
  async function refreshSummaryStatus() {
    if (!currentPage()) return;
    try {
      const received = await api(url("/summaries/status"), {notifyAuth: currentPage});
      const retryStillQueued = Date.now() < queuedRetryUntil && received.status === "failed"
        && received.attempt?.id === summaryState?.attempt?.id;
      if (!retryStillQueued) {
        queuedRetryUntil = 0;
        summaryState = received;
        if (currentPage()) renderSummaryState({keepBottom: true});
      }
    } catch {
      // The timeline remains available if the status read fails.
    }
    if (currentPage() && summaryState?.status === "generating") {
      summaryPoll = setTimeout(refreshSummaryStatus, 1500);
    }
  }
  list.addEventListener("click", async event => {
    const button = event.target.closest("[data-summary-retry]");
    if (!button || button.disabled) return;
    keepView();
    button.disabled = true;
    clearTimeout(summaryPoll);
    try {
      summaryState = await api(url("/summaries/retry"), {
        method: "POST", body: {attempt_id: button.dataset.summaryRetry}, notifyAuth: currentPage,
      });
      if (!currentPage()) return;
      renderSummaryState({keepBottom: true});
      if (summaryState.status === "generating") {
        queuedRetryUntil = Date.now() + 6000;
        summaryPoll = setTimeout(refreshSummaryStatus, 1500);
      }
    } catch (error) {
      if (currentPage()) message(error.message);
    } finally {
      button.disabled = false;
    }
  });
  const bar = $(".conversation-delete-bar", main);
  const remove = $(".conversation-delete-confirm", bar);
  const cancel = $(".conversation-delete-cancel", bar);
  const supplementStatus = $(".conversation-supplement-status", bar);
  const review = $(".conversation-supplement-review", bar);
  const selected = new Set();
  const supplementPath = url("/conversations/supplements");
  const supplementStorage = `amber-supplement:${state.space}`;
  let mode, batch, outcome, anchor;
  const buttonId = button => Number(mode === "supplement" ? button.dataset.turnId : button.dataset.position);
  function saveBatch() {
    try {
      if (batch) sessionStorage.setItem(supplementStorage, JSON.stringify(batch));
      else sessionStorage.removeItem(supplementStorage);
    } catch { /* The active page can still track the request. */ }
  }
  function updateChecks() {
    $$(".conversation-select", list).forEach(button => {
      button.disabled = mode === "supplement"
        ? button.dataset.canSupplement !== "true" || !!outcome
        : button.dataset.canDelete !== "true";
      button.setAttribute("aria-pressed", String(selected.has(buttonId(button))));
    });
  }
  const updateCount = () => {
    const status = outcome?.status;
    const completed = outcome?.has_cards ? "已加入待审核" : "所选轮次没有整理成记忆卡";
    const skippedReasons = outcome?.skipped_reasons?.join("；");
    const statusText = {
      running: "正在补记…", failed: outcome?.reason, complete: completed,
    };
    remove.textContent = status === "failed" ? "重试" : `${mode === "supplement" ? "补记" : "删除"} ${selected.size} 轮`;
    remove.disabled = !selected.size;
    remove.hidden = status === "running" || status === "complete";
    cancel.hidden = status === "running";
    cancel.textContent = status === "complete" ? "关闭" : "取消";
    supplementStatus.hidden = !status;
    supplementStatus.textContent = [statusText[status], skippedReasons].filter(Boolean).join("。");
    supplementStatus.classList.toggle("error", status === "failed");
    review.hidden = status !== "complete" || !outcome.has_cards;
  };
  function showOutcome(next) {
    if (!currentPage()) return;
    outcome = next;
    if (outcome.batch_id && batch.batch_id !== outcome.batch_id) {
      batch.batch_id = outcome.batch_id;
      saveBatch();
    }
    if (outcome.status === "complete") {
      batch = null;
      saveBatch();
      invalidatePageData(supplementPath);
      void refreshBadge(main.parentElement);
    }
    updateCount();
    updateChecks();
    if (outcome.status === "running") setTimeout(pollSupplement, 1500);
  }
  async function pollSupplement() {
    if (!currentPage() || !batch) return;
    try {
      showOutcome(await api(`${supplementPath}/${batch.batch_id}`, {notifyAuth: currentPage}));
    } catch (error) {
      showOutcome({status: "failed", reason: error.message});
    }
  }
  async function submitSupplement() {
    if (outcome?.status === "running") return;
    batch ||= {batch_id: uuidV4().replaceAll("-", ""), turn_ids: [...selected]};
    saveBatch();
    outcome = {status: "running"};
    updateCount();
    updateChecks();
    try {
      showOutcome(await api(supplementPath, {method: "POST", body: batch, notifyAuth: currentPage}));
    } catch (error) {
      showOutcome({status: "failed", reason: error.message});
    }
  }
  review.onclick = async event => {
    event.preventDefault();
    if (!await allowLeave()) return;
    state.filter = "pending";
    navigate("review");
  };
  const canSupplement = state.contract.conversation_supplements;
  function updateActions() {
    const hasTurns = Boolean($(".conversation-turn", list));
    toggle.hidden = dateAction.hidden = Boolean(mode) || !hasTurns;
    supplementToggle.hidden = toggle.hidden || !canSupplement;
    actionMenu.hidden = toggle.hidden;
    if (actionMenu.hidden) closeMenu();
    jumpBar.hidden = Boolean(mode) || !anchor;
  }
  function firstVisibleTurn() {
    const headerBottom = pageHead.getBoundingClientRect().bottom;
    return $$(".conversation-turn", list).find(item => {
      const {top, bottom} = item.getBoundingClientRect();
      return bottom > headerBottom + 1 && top < window.innerHeight;
    });
  }
  function preserveSelectionScroll(changeMode) {
    const atLatestBottom = cursors.after == null && distanceFromBottom() <= 2;
    const turn = atLatestBottom ? null : firstVisibleTurn();
    const offset = turn ? turn.getBoundingClientRect().top - pageHead.getBoundingClientRect().bottom : 0;
    changeMode();
    if (atLatestBottom) {
      window.scrollTo(0, document.documentElement.scrollHeight);
    } else if (turn) {
      const bounds = turn.getBoundingClientRect();
      // Keep the turn visible even if wider text in the normal view makes it shorter.
      const targetOffset = Math.max(offset, Math.min(0, 20 - bounds.height));
      const shift = bounds.top - pageHead.getBoundingClientRect().bottom - targetOffset;
      if (shift) window.scrollBy(0, shift);
    }
    updateLatest();
  }
  function enterMode(nextMode) {
    closeMenu();
    keepView();
    preserveSelectionScroll(() => {
      mode = nextMode;
      main.classList.add("conversation-selecting");
      remove.classList.toggle("is-delete", mode === "delete");
      bar.hidden = false;
      updateCount();
      updateChecks();
      updateActions();
    });
  }
  toggle.onclick = () => enterMode("delete");
  supplementToggle.onclick = () => enterMode("supplement");
  function leaveMode({focus = true} = {}) {
    const previous = mode;
    preserveSelectionScroll(() => {
      mode = null;
      batch = null;
      outcome = null;
      saveBatch();
      selected.clear();
      updateChecks();
      updateCount();
      bar.hidden = true;
      main.classList.remove("conversation-selecting");
      updateActions();
    });
    if (focus && previous) menuButton.focus({preventScroll: true});
  }
  cancel.onclick = () => leaveMode();
  list.addEventListener("click", (event) => {
    if (bar.hidden) return;
    // While selecting, tapping anywhere on a round toggles it, except its own links and expanders.
    const turn = event.target.closest(".conversation-turn");
    if (!turn) return;
    if (!event.target.closest(".conversation-select") && event.target.closest("a, summary, details, button, input, textarea")) return;
    const button = $(".conversation-select", turn);
    if (!button || button.disabled) return;
    const position = buttonId(button);
    if (selected.has(position)) selected.delete(position);
    else selected.add(position);
    button.setAttribute("aria-pressed", String(selected.has(position)));
    updateCount();
  });
  remove.onclick = () => {
    if (mode === "supplement") {
      void submitSupplement();
      return;
    }
    if ($("#delete-conversations-dialog")) return;
    const positions = [...selected];
    const [dialog, close] = popupDialog("delete-conversations-dialog", () => {});
    dialog.setAttribute("aria-labelledby", "delete-conversations-warning");
    dialog.innerHTML = `<form><p id="delete-conversations-warning">删除这 ${positions.length} 轮聊天？TA 不会再看到它们，相关的及时摘要会重新写。已经整理成记忆卡片或写进日记的内容不会跟着删，请到待审核或记忆里检查。</p><p class="error" role="alert"></p><div class="actions"><button class="primary" type="submit">删除 ${positions.length} 轮</button><button class="quiet" type="button">取消</button></div></form>`;
    $("button[type=button]", dialog).onclick = close;
    const form = $("form", dialog);
    form.onsubmit = async (event) => {
      event.preventDefault();
      const confirm = $("button[type=submit]", form);
      if (confirm.disabled) return;
      confirm.disabled = true;
      try {
        const result = await api(url("/conversations/delete"), {method: "POST", body: {position_ids: positions}});
        if (dialog.isConnected) close();
        if (epoch !== state.epoch || !main.isConnected) return;
        if (anchor) {
          const visible = firstVisibleTurn();
          const day = visible ? $("h2 time", visible.closest(".conversation-day")).dateTime : anchor.date;
          leaveMode({focus: false});
          await moveTimeline({date: day}, {fallbackLatest: true});
        } else {
          await navigate("conversations", false);
        }
        message(`已删除 ${result.deleted} 轮聊天`);
      } catch (error) {
        if (dialog.isConnected) $(".error", dialog).textContent = error.message;
      } finally {
        confirm.disabled = false;
      }
    };
    dialog.showModal();
  };
  const cursors = {before: null, after: null};
  function updateLatest() {
    if (!currentPage()) return;
    latest.hidden = Boolean(mode) || !$(".conversation-turn", list)
      || (cursors.after == null && distanceFromBottom() <= 80);
  }
  // A resize also covers content changes, such as opening a recall or loading more turns.
  const timelineResize = new ResizeObserver(() => {
    if (currentPage()) return updateLatest();
    timelineResize.disconnect();
    window.removeEventListener("scroll", updateLatest);
    window.removeEventListener("resize", updateLatest);
  });
  timelineResize.observe(main);
  timelineResize.observe(main.parentElement);
  window.addEventListener("scroll", updateLatest, {passive: true});
  window.addEventListener("resize", updateLatest);

  const paging = new Set();
  let timelineRevision = 0, moving = false;
  const observer = new IntersectionObserver((entries) => {
    if (!currentPage()) return observer.disconnect();
    for (const entry of entries) {
      if (entry.isIntersecting) void pageIn(entry.target === markers.before ? "before" : "after");
    }
  }, {rootMargin: "420px 0px"});

  function setCursor(direction, value) {
    const marker = markers[direction];
    observer.unobserve(marker);
    cursors[direction] = value;
    marker.textContent = "";
    if (value == null) {
      marker.remove();
    } else {
      if (!marker.isConnected) list[direction](marker);
      observer.observe(marker);
    }
  }

  function attachPage(items, direction) {
    const older = direction === "before";
    const batch = document.createElement("template");
    batch.innerHTML = daysHTML(items);
    wireRecall(batch.content);
    const incoming = older ? batch.content.lastElementChild : batch.content.firstElementChild;
    const neighbor = older ? list.firstElementChild : list.lastElementChild;
    if (incoming && neighbor && $("h2 time", incoming).dateTime === $("h2 time", neighbor).dateTime) {
      const turns = [...incoming.children].slice(1);
      if (older) $("h2", neighbor).after(...turns);
      else neighbor.append(...turns);
      incoming.remove();
    }
    if (older) list.prepend(batch.content);
    else list.append(batch.content);
    if (mode) updateChecks();
    renderSummaryState();
  }

  function preserveScroll(update) {
    // Measure immediately around the DOM change, even if the reader scrolled during the request.
    const held = firstVisibleTurn();
    const top = held?.getBoundingClientRect().top;
    update();
    if (!held) return;
    const shift = held.getBoundingClientRect().top - top;
    if (shift) window.scrollBy(0, shift);
  }

  async function pageIn(direction) {
    const cursor = cursors[direction];
    if (moving || cursor == null || paging.has(direction)) return;
    const revision = timelineRevision;
    const current = () => currentPage() && revision === timelineRevision;
    const marker = markers[direction];
    paging.add(direction);
    observer.unobserve(marker);
    preserveScroll(() => {
      marker.textContent = direction === "before" ? "正在读取更早的对话…" : "正在读取更新的对话…";
    });
    try {
      const page = await api(historyPath({[direction]: cursor}), {notifyAuth: current});
      if (!current()) return;
      const next = direction === "before" ? page.has_more && page.next_before : page.has_newer && page.next_after;
      preserveScroll(() => {
        attachPage(page.items, direction);
        setCursor(direction, next || null);
      });
      updateLatest();
    } catch (error) {
      if (!current()) return;
      preserveScroll(() => {
        marker.innerHTML = `<span class="error">${esc(error.message)}</span> <button type="button" class="quiet">重试</button>`;
      });
      $("button", marker).onclick = () => pageIn(direction);
    } finally {
      if (revision === timelineRevision) paging.delete(direction);
    }
  }

  function renderTimeline(page, chosenDate) {
    anchor = page.anchor;
    list.innerHTML = page.items.length ? daysHTML(page.items)
      : '<p class="empty">还没有对话。连接聊天应用后，经过代理的对话会留在这里。</p>';
    wireRecall(list);
    if (mode) updateChecks();
    renderSummaryState();
    if (anchor) {
      const actualDate = chineseDate(anchor.date);
      const label = chosenDate && anchor.date !== chosenDate
        ? `这天没有聊天，已跳到 ${actualDate}。` : actualDate;
      if (jumpText.data !== label) jumpText.data = label;
    }
    updateActions();
    setCursor("before", page.has_more ? page.next_before : null);
    setCursor("after", page.has_newer ? page.next_after : null);
    if (anchor) {
      const turn = $(`.conversation-turn[data-position="${anchor.position_id}"]`, list);
      if (turn) {
        const target = chosenDate ? turn.closest(".conversation-day") : turn;
        const stickyBottom = pageHead.offsetHeight + parseFloat(getComputedStyle(pageHead).top);
        // A short final day cannot reach the header. Aim directly at the reachable bottom.
        const top = window.scrollY + target.getBoundingClientRect().top - stickyBottom;
        const bottom = document.documentElement.scrollHeight - window.innerHeight;
        window.scrollTo(0, Math.max(0, Math.min(top, bottom)));
      }
    } else {
      window.scrollTo(0, document.documentElement.scrollHeight);
    }
    updateLatest();
  }

  // Date lookup and an exact position use the same window and anchor rendering.
  async function moveTimeline(params = {}, {fallbackLatest = false} = {}) {
    if (!currentPage()) return;
    keepView();
    const revision = ++timelineRevision;
    const current = () => currentPage() && revision === timelineRevision;
    moving = true;
    observer.disconnect();
    paging.clear();
    toggle.disabled = supplementToggle.disabled = latest.disabled = true;
    try {
      let page = await api(historyPath(params), {notifyAuth: current});
      if (!current()) return;
      if (params.date && !page.anchor) {
        if (!fallbackLatest) {
          message("这一天及之后没有聊天记录。");
          return;
        }
        page = await api(historyPath(), {notifyAuth: current});
        if (!current()) return;
      }
      // A date window starts at its anchor, so the top marker would immediately load
      // the previous page. Include it before the first paint and position only once.
      if (params.date && page.anchor && page.has_more) {
        // If preloading fails, the original marker can retry the older page.
        const older = await api(historyPath({before: page.next_before}), {notifyAuth: current}).catch(() => null);
        if (!current()) return;
        if (older) {
          page = {
            ...page,
            items: [...older.items, ...page.items],
            has_more: older.has_more,
            next_before: older.next_before,
          };
        }
      }
      // The user may already have reopened the picker while this request was in flight.
      if (commitDateOnBlur && document.activeElement === dateInput) return;
      renderTimeline(page, params.date);
      const target = page.anchor ? `?at=${page.anchor.position_id}` : "";
      history.replaceState({}, "", pageURL("conversations") + target);
    } catch (error) {
      if (current()) message(error.message);
    } finally {
      if (current()) {
        moving = false;
        toggle.disabled = supplementToggle.disabled = latest.disabled = false;
        for (const direction of Object.keys(markers)) setCursor(direction, cursors[direction]);
      }
    }
  }

  dateAction.onpointerdown = dateInput.onfocus = keepView;
  function commitDate() {
    const date = dateInput.value;
    dateInput.value = "";
    if (date && !mode) void moveTimeline({date});
  }
  if (commitDateOnBlur) dateInput.onblur = commitDate;
  else dateInput.onchange = commitDate;
  latest.onclick = () => {
    if (!currentPage() || mode || moving) return;
    if (cursors.after != null) return moveTimeline();
    keepView();
    anchor = null;
    jumpBar.hidden = true;
    history.replaceState({}, "", pageURL("conversations"));
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({top: document.documentElement.scrollHeight, behavior: reducedMotion ? "instant" : "smooth"});
    updateLatest();
  };
  renderTimeline(data);
  void refreshSummaryStatus();
  if (canSupplement) {
    try { batch = JSON.parse(sessionStorage.getItem(supplementStorage)); } catch { /* No previous request. */ }
    if (batch) {
      batch.turn_ids.forEach(id => selected.add(id));
      outcome = {status: "running"};
      enterMode("supplement");
      void pollSupplement();
    } else if (openSupplement) {
      enterMode("supplement");
    }
  }
}

async function settingsPage(main, initialize, epoch, read) {
  if (initialize) {
    main.innerHTML = `<section class="settings-section"><h2>初始化记忆空间</h2><p class="muted">这一套记忆库，留给你和 TA 共同经历的记忆。</p>${participantsForm(null, true)}</section>${logoutHTML()}`;
    wireParticipants($("#participants-form"), null, true);
    wireLogout();
    return;
  }
  const config = await read(url("/configuration"));
  if (epoch !== state.epoch) return;
  const spaceSection = state.spaces.length > 1
    ? `<label class="space-settings"><span>记忆空间</span><select id="space">${state.spaces.map((space) => `<option value="${esc(space.id)}" ${space.id === state.space ? "selected" : ""}>${esc(space.name)}</option>`).join("")}</select></label>`
    : "";
  const groups = SETTINGS_GROUPS.map(([title, pages]) => `<section class="settings-group"><h2>${title}</h2>${Object.entries(pages).map(([page, [label]]) =>
    `<a class="setting-row" href="${pageURL(page)}" data-go="${page}"><span>${label}</span><span class="setting-chevron" aria-hidden="true">›</span></a>`).join("")}</section>`).join("");
  main.innerHTML = `${spaceSection}<nav class="settings-groups" aria-label="设置项目">${groups}</nav>${logoutHTML()}${config.version ? `<p class="meta app-version">当前版本 v${esc(config.version)}</p>` : ""}`;
  wireGo(main);
  wireSpaceSelector();
  wireLogout();
}

function settingContent(page, config) {
  switch (page) {
    case "set-export": {
      const exportURL = appPath(url("/memory-export"));
      const row = (href, label, note) => `<div class="setting-row export-row"><span class="export-label"><span>${label}</span><span class="meta">${note}</span></span><a class="export-download" href="${href}" download aria-label="下载${label.replace("导出为 ", "")}">下载</a></div>`;
      return `<p class="muted">把这个记忆空间的内容下载到手机或电脑上，自己留一份。</p>
      <div class="export-options">${row(exportURL, "导出为 Markdown", "人设、核心记忆、记忆卡、日记和聊天原话，可以再导回琥珀之心")}${row(`${exportURL}?format=json`, "导出为 JSON", "结构化格式，方便程序或 AI 处理")}</div>`;
    }
    case "set-together":
      return `<p class="muted">填写后，概览会显示“已经相伴 N 天”，相识那天算第 1 天。可以不填。</p>
      <form id="together-form" class="together">
      <div class="together-row">${dateField("相识日", "acquaintance_date", config.acquaintance_date || "", "选择日期")}<button type="button" class="quiet" id="clear-date" ${config.acquaintance_date ? "" : "hidden"}>清除</button></div>${saveStatusHTML()}</form>`;
    case "set-people":
      return `<p class="muted">整理和搜索记忆时，靠这些名字认出谁是谁。搜索会用新名字识别人，已有正文不会自动改写。</p>${participantsForm(config, false)}`;
    case "set-key":
      return `<p class="muted">在聊天应用里新增一个 OpenAI 兼容的服务：接口地址填下面这个地址，API Key 填这把钥匙。钥匙只能访问当前空间；重新生成后，所有设备上的旧钥匙立即失效。</p>
      <div class="mcp-field">
      <label for="proxy-address">接口地址<input id="proxy-address" type="text" readonly autocomplete="off"></label>
      <button type="button" id="copy-proxy">复制</button></div>
      <div id="key-content">
      <p class="loading">正在读取…</p></div>
      <button type="button" class="guide-entry connect-entry"><span><strong>接入指南</strong><span class="meta">Kelivo、Operit 一步步怎么设置</span></span><span class="guide-entry-arrow" aria-hidden="true">›</span></button>`;
    case "set-mcp":
      return `<p class="muted">让 TA 主动查记忆、记书签。这里使用的就是“访问钥匙”一栏里的同一把钥匙。</p>
      <div id="mcp-content"></div>`;
    case "set-persona":
      return `<p class="muted">修改从下一轮对话生效。</p>
      <form id="persona-form">
      <div class="persona-import">
      <button type="button" class="quiet" id="import-persona" aria-describedby="persona-formats">从文件导入</button><span class="muted" id="persona-formats">支持 .txt、.md、.docx</span>
      <input type="file" id="persona-file" hidden></div>
      <p class="hint" id="persona-active" ${(config.persona || "").trim() ? "" : "hidden"}>聊天时会用这里的人设替换聊天 App 发来的系统提示词，以这里为准。每晚整理记忆卡和写日记也会参考这里。</p>
      <label for="persona-text"><textarea id="persona-text" aria-label="人设（系统提示词）" name="persona" rows="7" maxlength="100000" placeholder="这里的人设会替换聊天 App 发来的系统提示词，以这里为准。每晚整理记忆卡和写日记也会参考这里，请务必填写。">${esc(config.persona || "")}</textarea></label>
      <p class="error" id="persona-import-error" role="alert"></p>${saveStatusHTML()}</form>`;
    case "set-import":
      return `<p class="muted">把以前的聊天记录或你自己整理的记忆搬过来，整理成卡片。不导入也可以，从零开始。</p>
      <button type="button" class="primary" data-go="imports">去导入</button>`;
    case "set-retention": {
      const options = config.retention_options;
      const rows = Object.entries(RETENTION_LABELS).map(([key, label]) => {
        const days = config[key];
        const custom = options.includes(days) ? "" : `<option value="${esc(days)}" selected hidden>${esc(retentionLabel(days))}</option>`;
        const choices = options.map((option) => `<option value="${esc(option ?? "forever")}" ${days === option ? "selected" : ""}>${esc(retentionLabel(option))}</option>`).join("");
        return `<label class="retention-row"><span>${label}</span><span class="setting-end"><span class="setting-current">${esc(retentionLabel(days))}</span><span class="setting-chevron model-role-caret" aria-hidden="true">›</span></span><select class="retention-select" name="${key}" aria-label="${label}保留时间">${custom}${choices}</select></label>`;
      }).join("");
      return `<p class="muted" id="retention-help">到期自动清理；记忆卡一直保留，不想要的可以在记忆页删除。选“永久”会一直存在你的服务器硬盘上：都是纯文字，每天聊几十轮一年也就几十到一百 MB，一般服务器都放得下；硬盘紧张可以改短。</p>
      <form id="retention-form" aria-describedby="retention-help"><div class="retention-options">${rows}</div>${saveStatusHTML()}</form>`;
    }
    case "set-features":
      return `<div class="feature-list">
      <form id="auto-approval-form" class="feature-row">
        <div class="feature-text">
          <label class="feature-name" for="auto-approval">自动入库</label>
          <p class="muted">未审核的卡片 ${config.auto_approve_delay_hours} 小时后，在之后的每日整理中自动收录；修改并保存草稿会重新计时。关闭后只能手动收录。</p>
          ${saveStatusHTML()}
        </div>
        <input id="auto-approval" class="switch" type="checkbox" role="switch" name="auto_approve_enabled" ${config.auto_approve_enabled ? "checked" : ""}>
      </form>
      <form id="sentinel-form" class="feature-row">
        <div class="feature-text">
          <label class="feature-name" for="sentinel-enabled">召回哨兵</label>
          <p class="muted">找记忆前，先把话里省略的意思补完整，找得更准。每轮会多调用一次哨兵模型。<a href="${pageURL("set-manual", "哨兵")}" data-go="set-manual" data-chapter="哨兵">怎么用、选哪个模型 ›</a></p>
          <p id="sentinel-model-warning" role="status" hidden>还没选哨兵模型，<a href="${pageURL("set-models", "work")}" data-go="set-models" data-chapter="work">去模型配置</a></p>
          <a class="feature-more" href="${pageURL("set-sentinel")}" data-go="set-sentinel">叫法对照（选填）›</a>
          ${saveStatusHTML()}
        </div>
        <input id="sentinel-enabled" class="switch" type="checkbox" role="switch" name="enabled" ${config.sentinel.enabled ? "checked" : ""}>
      </form>
      <form id="period-notes-form" class="feature-row">
        <div class="feature-text">
          <label class="feature-name" for="period-notes">记录月经周期</label>
          <p class="muted">在记忆书签里单独记一个分区。关闭后，这个分区不再显示，TA 也不会再往里记；已记下的内容会保留。</p>
          ${saveStatusHTML()}
        </div>
        <input id="period-notes" class="switch" type="checkbox" role="switch" name="period_notes_enabled" ${config.period_notes_enabled ? "checked" : ""}>
      </form>
      </div>`;
    case "set-sentinel":
      return `<form id="sentinel-names-form">
        <p class="muted" id="sentinel-names-help">召回哨兵开着时才用得上。填常说的外号、简称：左边写叫法，右边写对应的人或东西，可以写几个，用顿号隔开。提到左边的叫法时，也会顺带搜右边的名字，再由排序挑出真正相关的。不填也能用。</p>
        <textarea id="sentinel-names" name="names" rows="5" aria-label="叫法对照" aria-describedby="sentinel-names-help" placeholder="闺蜜 = 小鹿、阿梨&#10;糯米 = 家里那只橘猫&#10;阿财 = 阳台上那盆发财树&#10;老地方 = 公司楼下的咖啡店&#10;小白 = 我那辆白色电动车">${esc(config.sentinel.names)}</textarea>
        ${saveStatusHTML()}
      </form>`;
  }
}

async function settingPage(main, page, epoch, read) {
  const [config, roles] = await Promise.all([
    configurationViews.includes(page) ? read(url("/configuration")) : null,
    page === "set-features" ? api(MODEL_ROLES_PATH, {notifyAuth: () => epoch === state.epoch}) : null,
  ]);
  if (epoch !== state.epoch) return;
  main.innerHTML = `<section class="settings-section" id="${page}" aria-labelledby="page-title">${settingContent(page, config)}</section>`;

  // Several switches share one revision, so their saves run one after another.
  let saving = Promise.resolve();
  const autosaveSetting = (form, path, key, readValue) => {
    const save = autoSave($(".autosave-status", form), readValue, (value) => {
      saving = saving.catch(() => {}).then(async () => {
        const latest = await api(url(path), {
          method: "PATCH",
          body: { expected_revision: config.revision, [key]: value },
        });
        Object.assign(config, latest);
      });
      return saving;
    });
    wireAutoSave(form, save);
    form.onsubmit = (event) => event.preventDefault();
    return save;
  };

  switch (page) {
    case "set-together": {
      const form = $("#together-form", main);
      const date = form.elements.acquaintance_date;
      const clear = $("#clear-date", form);
      wireDates(form);
      const save = autosaveSetting(form, "/configuration", "acquaintance_date", () => date.value || null);
      const updateClear = () => { clear.hidden = !date.value; };
      date.addEventListener("input", updateClear);
      date.addEventListener("change", updateClear);
      clear.onclick = () => {
        date.value = "";
        date.dispatchEvent(new Event("input"));
        save.changed(true);
      };
      break;
    }
    case "set-people":
      wireParticipants($("#participants-form", main), config, false);
      break;
    case "set-key":
      $(".connect-entry", main).onclick = openConnectGuide;
      wireProxyAddress(main);
      void accessKeySection(epoch);
      break;
    case "set-mcp":
      void mcpConnectionPage($("#mcp-content", main), epoch);
      break;
    case "set-persona": {
      const form = $("#persona-form", main);
      const textarea = form.elements.persona;
      autosaveSetting(form, "/persona", "persona", () => textarea.value);
      textarea.addEventListener("input", () => {
        $("#persona-active", main).hidden = !textarea.value.trim();
      });
      wirePersonaImport(form);
      break;
    }
    case "set-import":
      wireGo(main);
      break;
    case "set-retention": {
      const form = $("#retention-form", main);
      form.querySelectorAll(".retention-select").forEach((select) => select.addEventListener("change", () => {
        select.closest(".retention-row").querySelector(".setting-current").textContent = select.selectedOptions[0]?.textContent || "";
      }));
      autosaveSetting(form, "/retention", "retention", () => Object.fromEntries(Object.keys(RETENTION_LABELS).map((key) => {
        const value = form.elements[key].value;
        return [key, value === "forever" ? null : Number(value)];
      })));
      break;
    }
    case "set-features": {
      const auto = $("#auto-approval-form", main);
      autosaveSetting(auto, "/auto-approval", "auto_approve_enabled", () => auto.elements.auto_approve_enabled.checked);
      const period = $("#period-notes-form", main);
      autosaveSetting(period, "/period-notes", "period_notes_enabled", () => period.elements.period_notes_enabled.checked);
      const sentinel = $("#sentinel-form", main);
      const warning = $("#sentinel-model-warning", sentinel);
      const hasModel = Boolean(roles.sentinel?.platform_id && roles.sentinel.model);
      const showMissingModel = () => { warning.hidden = !sentinel.elements.enabled.checked || hasModel; };
      showMissingModel();
      sentinel.elements.enabled.addEventListener("change", showMissingModel);
      // The names are edited on their own page; send the saved ones back unchanged.
      autosaveSetting(sentinel, "/sentinel", "sentinel", () => ({
        enabled: sentinel.elements.enabled.checked, names: config.sentinel.names,
      }));
      wireGo(main);
      break;
    }
    case "set-sentinel": {
      const form = $("#sentinel-names-form", main);
      autosaveSetting(form, "/sentinel", "sentinel", () => ({
        enabled: config.sentinel.enabled, names: form.elements.names.value.trim(),
      }));
      break;
    }
  }
}

function wireProxyAddress(main) {
  const proxyAddress = $("#proxy-address", main);
  proxyAddress.value = (state.mcpUrl || "").replace(/\/mcp\/?$/, "/v1");
  $("#copy-proxy", main).onclick = async () => {
    try {
      await copyText(proxyAddress.value);
      message("接口地址已复制");
    } catch {
      proxyAddress.focus();
      proxyAddress.select();
    }
  };
}

function manualPage(main) {
  const chapters = MANUAL.split(/^## /m).slice(1).map((chapter) => {
    const end = chapter.indexOf("\n");
    return {heading: chapter.slice(0, end), body: chapter.slice(end + 1)};
  });
  main.innerHTML = `<div class="manual-layout"><div class="manual-nav-frame"><nav class="manual-nav" aria-label="记忆说明书目录">${chapters.map(({heading}) => `<button type="button" aria-controls="manual-content">${esc(heading)}</button>`).join("")}</nav></div><article class="manual-content" id="manual-content" aria-labelledby="manual-heading"></article></div>`;
  const frame = $(".manual-nav-frame", main);
  const nav = $(".manual-nav", frame);
  const buttons = $$("button", nav);
  const content = $("#manual-content", main);
  const mobile = matchMedia("(max-width: 700px)");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const updateEdges = () => {
    frame.classList.toggle("has-more-left", nav.scrollLeft > 1);
    frame.classList.toggle("has-more-right", nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1);
  };
  const resize = new ResizeObserver(() => {
    if (nav.isConnected) updateEdges();
    else resize.disconnect();
  });
  resize.observe(nav);
  nav.addEventListener("scroll", updateEdges, {passive: true});
  updateEdges();

  const show = (index) => {
    buttons.forEach((button, item) => {
      if (item === index) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    });
    const {heading, body} = chapters[index];
    const next = chapters[index + 1];
    const article = notesHTML(body).replace("设置 → 模型配置", `<a href="${pageURL("set-models")}" data-go="set-models">设置 → 模型配置</a>`);
    content.innerHTML = `<h2 id="manual-heading" tabindex="-1">${esc(heading)}</h2>${article}${next ? `<button type="button" class="manual-next" aria-controls="manual-content">下一篇：${esc(next.heading)} →</button>` : ""}`;
    wireGo(content);
    if (next) $(".manual-next", content).onclick = () => {
      go(index + 1);
      $("#manual-heading", content).focus({preventScroll: true});
    };
  };
  const go = (index) => {
    history.replaceState(history.state, "", pageURL("set-manual", index ? chapters[index].heading : null));
    show(index);
    window.scrollTo(0, 0);
    if (mobile.matches) {
      const button = buttons[index].getBoundingClientRect();
      const offset = button.left - nav.getBoundingClientRect().left;
      const left = nav.scrollLeft + offset - (nav.clientWidth - button.width) / 2;
      nav.scrollTo({left, behavior: reduceMotion.matches ? "auto" : "smooth"});
    }
  };
  buttons.forEach((button, index) => button.onclick = () => {
    go(index);
    if (!mobile.matches) button.scrollIntoView({block: "nearest", inline: "nearest"});
  });
  const chapter = new URLSearchParams(location.search).get("chapter");
  const initial = chapters.findIndex(({heading}) => heading === chapter);
  if (initial > 0) go(initial);
  else show(0);
}

function wirePersonaImport(form) {
  const button = $("#import-persona", form);
  const picker = $("#persona-file", form);
  const error = $("#persona-import-error", form);
  const textarea = form.elements.persona;
  button.onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    picker.value = "";
    error.textContent = "";
    button.disabled = true;
    try {
      const text = await readPersonaFile(file, textarea.maxLength);
      if (!form.isConnected) return;
      if (textarea.value && !window.confirm("会替换当前人设，继续吗？")) return;
      textarea.value = text;
      textarea.dispatchEvent(new Event("input", {bubbles: true}));
    } catch (exc) {
      error.textContent = exc.message;
    } finally {
      button.disabled = false;
    }
  };
}

async function accessKeySection(epoch) {
  const target = $("#key-content");
  if (!target) return;
  async function load() {
    try {
      const data = await api(url("/access-key"), {notifyAuth: () => epoch === state.epoch});
      if (epoch !== state.epoch || !target.isConnected) return;
      if (!data.configured) {
        target.innerHTML = '<p class="muted">管理员需要先在服务器配置访问钥匙主密钥。</p>';
        return;
      }
      target.innerHTML = `${data.key ? '<label>当前钥匙<input id="space-key" type="password" readonly autocomplete="off" aria-label="当前访问钥匙"></label><div class="key-actions"><button type="button" id="show-key">显示全文</button><button type="button" id="copy-key">复制</button></div>' : '<p class="muted">还没有有效的访问钥匙。</p>'}<div class="key-actions"><button type="button" class="primary" id="generate-key">${data.key ? '重新生成' : '生成钥匙'}</button>${data.key ? '<button type="button" class="quiet" id="revoke-key">作废钥匙</button>' : ''}</div><p class="error" role="alert"></p>`;
      if (data.key) {
        const input = $("#space-key", target);
        input.value = data.key;
        $("#show-key", target).onclick = (event) => {
          const hidden = input.type === "password";
          input.type = hidden ? "text" : "password";
          event.target.textContent = hidden ? "收起全文" : "显示全文";
        };
        $("#copy-key", target).onclick = async () => {
          try {
            await copyText(input.value);
            message("钥匙已复制");
          } catch {
            input.type = "text";
            input.select();
            $(".error", target).textContent = "无法自动复制，请选中钥匙手动复制。";
          }
        };
      }
      async function change(method) {
        if (state.busy) return;
        if (data.key && !confirm(method === "DELETE" ? "作废后，所有设备都无法继续使用这把钥匙。确定作废？" : "重新生成后，所有设备都需要填写新钥匙。确定继续？")) return;
        busy(target, true);
        try {
          await api(url("/access-key"), { method, body: {} });
          await load();
          message(method === "DELETE" ? "钥匙已作废" : "新钥匙已生成");
        } catch (error) {
          errorAt($(".error", target), error);
        } finally {
          state.busy = false;
          if (target.isConnected) busy(target, false);
        }
      }
      $("#generate-key", target).onclick = () => change("POST");
      const revoke = $("#revoke-key", target);
      if (revoke) revoke.onclick = () => change("DELETE");
    } catch (error) {
      if (epoch !== state.epoch || !target.isConnected) return;
      target.innerHTML = '<p class="error" role="alert"></p><button type="button">重新读取钥匙</button>';
      errorAt($(".error", target), error);
      $("button", target).onclick = load;
    }
  }
  await load();
}

async function mcpConnectionPage(target, epoch) {
  renderMcpConnection(target, "");
  try {
    const data = await api(url("/access-key"), {notifyAuth: () => epoch === state.epoch});
    if (epoch === state.epoch && target.isConnected) renderMcpConnection(target, data.key || "");
  } catch (error) {
    if (epoch !== state.epoch || !target.isConnected) return;
    errorAt($(".error", target), error);
    target.insertAdjacentHTML("beforeend", '<button type="button" class="quiet mcp-retry">重新读取钥匙</button>');
    $(".mcp-retry", target).onclick = () => mcpConnectionPage(target, epoch);
  }
}

function renderMcpConnection(target, key) {
  const fields = [
    ["mcp-address", "服务器地址", state.mcpUrl, false],
    ["mcp-transport", "传输方式", "Streamable HTTP", false],
    ["mcp-header-name", "请求头名称", "Authorization", false],
    ["mcp-header-value", "请求头值", key ? "Bearer " + key : "", true],
  ];
  target.innerHTML = fields.map(([id, label, value, secret]) => `<div class="mcp-field"><label for="${id}">${label}<input id="${id}" type="${secret ? 'password' : 'text'}" readonly autocomplete="off"></label><button type="button" data-copy-mcp="${id}" ${value ? '' : 'disabled'} aria-label="复制${label}">复制</button></div>`).join("") + `<p class="muted">${key ? '复制请求头值时会包含 Bearer 和空格。钥匙重新生成后，请在客户端同步替换。' : '请先在“访问钥匙”中生成钥匙，再复制请求头值。'}</p><div class="mcp-instructions"><h3>在客户端中填写</h3><p>在客户端的设置里找到 MCP（也可能叫“MCP 服务器”“工具”），新增一个，名称随意，比如“amber-heart”。传输方式选 <strong>Streamable HTTP</strong>（有的客户端叫 HTTP），服务器地址填上面的地址。</p><p>在自定义请求头（Headers）里新增一条：名称填 Authorization，值粘贴上面完整的请求头值，然后保存并启用。</p><p>客户端需要同时支持 Streamable HTTP 和自定义请求头；只支持 OAuth 登录的客户端暂时接不上。</p></div><p class="error" role="alert"></p>`;
  fields.forEach(([id, , value]) => $("#" + id, target).value = value || "");
  $$("[data-copy-mcp]", target).forEach(button => button.onclick = async () => {
    const input = $("#" + button.dataset.copyMcp, target);
    try {
      await copyText(input.value);
      message("已复制");
    } catch {
      if (input.type === "password") input.type = "text";
      input.focus(); input.select();
      $(".error", target).textContent = "无法自动复制，已选中内容，请手动复制。";
    }
  });
}

function cardDateHTML(value) {
  if (!value) return '<span class="carddate">无内容日期</span>';
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!parts) return `<span class="carddate">${esc(value)}</span>`;
  const [, year, month, day] = parts;
  const date = `${Number(month)}月${Number(day)}日`;
  const full = `${year}年${date}`;
  const shown = Number(year) === new Date().getFullYear() ? date : full;
  return `<time class="carddate" datetime="${esc(value)}" aria-label="${full}" title="${full}">${shown}</time>`;
}
// "11月14日 · 周六"; another year keeps its year.
function diaryDate(value) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  if (!parts) return esc(value || "");
  const [, year, month, day] = parts.map(Number);
  const weekday = "日一二三四五六"[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  const shown = `${year === new Date().getFullYear() ? "" : year + "年"}${month}月${day}日 · 周${weekday}`;
  return `<time datetime="${esc(value)}">${shown}</time>`;
}
// The model opens a diary with a title line such as "顾言的日记"; the date already says that.
const DIARY_TITLE = /^(#\s.*|#?\s*\S{1,12}的日记[。.]?)$/;
function diaryBodyText(content) {
  const lines = String(content || "").split("\n");
  if (lines.length > 1 && DIARY_TITLE.test(lines[0].trim()) && lines.slice(1).join("").trim()) lines.shift();
  return lines.join("\n").trim();
}
function diaryExcerpt(content) {
  const text = diaryBodyText(content).replace(/\s+/g, " ").trim();
  return text.length > 120 ? text.slice(0, 120) + "…" : text;
}
function editRevisionedText(target, {kind, label, path, saved, onSaved, onClose}) {
  const id = `${kind}-content`;
  target.innerHTML = `<form class="${kind}-form"><div class="readfield"><label for="${id}">${label}</label><textarea id="${id}" name="content" rows="6" maxlength="100000" required>${esc(saved.content)}</textarea></div>${saveStatusHTML()}<div class="${kind}-actions"><button type="button" class="quiet close-${kind}">完成编辑</button></div></form>`;
  const form = $("form", target);
  const input = $("textarea", form);
  const saver = autoSave($(".autosave-status", form), () => input.value, async (content) => {
    if (!content.trim()) throw new Error(`${label}不能为空`);
    saved = await api(path, {
      method: "PATCH",
      body: {content, expected_revision: saved.revision},
    });
    onSaved?.(saved);
  });
  input.addEventListener("input", () => fitTextarea(input));
  wireAutoSave(form, saver);
  form.onsubmit = (event) => event.preventDefault();
  const close = () => {
    saver.dispose();
    onClose(saved);
  };
  $(`.close-${kind}`, form).onclick = async () => {
    if (await allowLeave() && form.isConnected) close();
  };
  fitTextarea(input);
  input.focus();
  return close;
}
async function diariesPage(main, epoch, read) {
  let serial = 0;
  let closeEditor;
  // Opened diaries are kept for this visit, so reopening one is instant.
  const details = new Map();
  const timeout = (promise) => Promise.race([promise, new Promise((_, reject) =>
    setTimeout(() => reject(new Error("这篇日记没能打开，请重试。")), 15000))]);
  async function load(page, fetchPage = api) {
    const request = ++serial;
    if (!$(".diary-list", main)) main.innerHTML = '<p class="loading">正在读取日记…</p>';
    const data = await fetchPage(url(`/diaries?page=${page}`));
    if (epoch !== state.epoch || request !== serial) return;
    main.innerHTML = `<div class="diary-list">${data.items.map((item) => `<article class="diary-row" data-diary="${item.id}"><button type="button" class="diary-summary" aria-expanded="false"><span class="diary-date">${diaryDate(item.business_date)}<span class="diary-edited">${item.user_edited ? " · 已修改" : ""}</span></span>${item.excerpt ? `<span class="diary-excerpt">${esc(item.excerpt)}</span>` : ""}</button><div class="diary-reader"></div></article>`).join("") || '<p class="empty">还没有日记。有对话的日子结束后，会在这里留下记录。</p>'}</div>${data.total > data.size ? pager(data) : ""}`;
    $$(".diary-row", main).forEach((row) => $(".diary-summary", row).onclick = () => toggle(row));
    if (data.total > data.size) wirePager(main, data, async (page) => {
      if (!await allowLeave()) return;
      closeEditor?.();
      load(page).catch((error) => {
        if (epoch !== state.epoch) return;
        main.innerHTML = `<p class="error">${esc(error.message)}</p><button type="button">重试</button>`;
        $("button", main).onclick = () => load(page);
      });
    });
  }
  function close(row) {
    row.classList.remove("open");
    row.ticket = null;
    $(".diary-summary", row).setAttribute("aria-expanded", "false");
    $(".diary-reader", row).innerHTML = "";
  }
  // Opens in place: only this diary is fetched, with visible progress and a retry on failure.
  async function toggle(row) {
    if (!await allowLeave()) return;
    closeEditor?.();
    const wasOpen = row.classList.contains("open");
    $$(".diary-row.open", main).forEach(close);
    if (wasOpen) return;
    const ticket = row.ticket = {};
    row.classList.add("open");
    $(".diary-summary", row).setAttribute("aria-expanded", "true");
    const target = $(".diary-reader", row);
    const id = Number(row.dataset.diary);
    if (!details.has(id)) target.innerHTML = '<p class="loading">正在打开…</p>';
    try {
      const diary = details.get(id) || await timeout(api(url(`/diaries/${id}`)));
      details.set(id, diary);
      if (row.ticket === ticket && row.isConnected) show(row, diary);
    } catch (error) {
      if (row.ticket !== ticket || !row.isConnected) return;
      target.innerHTML = `<p class="error">${esc(error.message)}</p><button type="button" class="quiet">重试</button>`;
      $("button", target).onclick = () => { close(row); toggle(row); };
    }
  }
  function show(row, saved) {
    const target = $(".diary-reader", row);
    target.innerHTML = `<p class="diary-body">${esc(diaryBodyText(saved.content))}</p><div class="diary-actions"><button type="button" class="quiet edit-diary">编辑</button></div>`;
    $(".edit-diary", target).onclick = () => edit(row, saved);
  }
  function edit(row, saved) {
    closeEditor = editRevisionedText($(".diary-reader", row), {
      kind: "diary",
      label: "日记正文",
      path: url(`/diaries/${saved.id}`),
      saved,
      onSaved: (updated) => {
        details.set(updated.id, updated);
        $(".diary-edited", row).textContent = " · 已修改";
        const excerpt = $(".diary-excerpt", row);
        if (excerpt) excerpt.textContent = diaryExcerpt(updated.content);
      },
      onClose: (updated) => {
        closeEditor = null;
        show(row, updated);
      },
    });
  }
  await load(1, read);
}

async function memoryCardsPage(main, epoch, view, read, fresh) {
  const initialTopic = view.topic ? String(view.topic) : "";
  let openCard = null;
  const initialFilters = new URLSearchParams({kind: "all", archive: "active", page: "1"});
  if (initialTopic) initialFilters.set("topic", initialTopic);
  const [overview, months, initialCards] = await Promise.all([
    read(url("/overview")), read(url("/archive-months")), read(url("/cards?" + initialFilters)),
  ]);
  if (epoch !== state.epoch) return;
  if (fresh) updateBadge(overview.pending);
  const topics = [...overview.topics].sort((a, b) => a.id - b.id);
  main.innerHTML = `<form id="card-filters"><div class="topic-strip" role="group" aria-label="按主题查看"><button type="button" class="topic-pill" data-topic="">全部<span>${overview.cards}</span></button>${topics.filter((topic) => topic.cards > 0 || String(topic.id) === initialTopic).map((topic) => `<button type="button" class="topic-pill" data-topic="${topic.id}">${esc(topic.name)}<span>${topic.cards}</span></button>`).join("")}</div><input type="hidden" name="topic" value="${initialTopic}"><div class="card-search"><div class="search-input">${icon("search")}<input name="q" aria-label="关键词" type="search" placeholder="搜索记忆…" maxlength="500"></div><button type="button" id="toggle-filters" aria-label="筛选" title="筛选" aria-expanded="false" aria-controls="filter-panel">${icon("filter")}</button></div><div id="filter-panel" class="filter-panel" hidden><label>种类<select name="kind"><option value="all">全部种类</option><option value="atomic">记忆卡片</option><option value="topic_summary">主题总结</option></select></label><label>状态<select name="archive"><option value="active">当前记忆</option><option value="archived">已归档</option><option value="all">全部状态</option></select></label><label id="archive-month-filter" hidden>归档月份<select name="archive_month"><option value="">全部月份</option>${months.map(item => `<option value="${esc(item.month)}">${esc(item.month.replace("-", "年"))}月</option>`).join("")}</select></label>${dateField("从哪天", "since", "", "选择开始日期")}${dateField("到哪天", "until", "", "选择结束日期")}</div><div id="filter-chips" class="filter-chips" aria-label="已选筛选条件"></div></form><div id="cards-result"></div>`;
  const filterForm = $("#card-filters");
  let editing = null;
  wireDates(filterForm);
  const markTopic = () => {
    $$(".topic-pill", filterForm).forEach((pill) => {
      const active = pill.dataset.topic === filterForm.elements.topic.value;
      pill.classList.toggle("active", active);
      pill.setAttribute("aria-pressed", String(active));
    });
  };
  $$(".topic-pill", filterForm).forEach(
    (pill) =>
      (pill.onclick = () => {
        filterForm.elements.topic.value = pill.dataset.topic;
        markTopic();
        load();
      }),
  );
  markTopic();
  $(".topic-pill.active", filterForm)?.scrollIntoView({ block: "nearest", inline: "center" });
  $("#toggle-filters").onclick = () => {
    const panel = $("#filter-panel");
    panel.hidden = !panel.hidden;
    $("#toggle-filters").setAttribute("aria-expanded", String(!panel.hidden));
  };
  function renderChips() {
    const archived = filterForm.elements.archive.value === "archived";
    $("#archive-month-filter", filterForm).hidden = !archived;
    if (!archived) filterForm.elements.archive_month.value = "";
    const names = {
      kind: (value) => labels[value],
      archive: (value) => value === "archived" ? "已归档" : "全部状态",
      archive_month: (value) => "归档于 " + value,
      since: (value) => "从 " + value,
      until: (value) => "到 " + value,
    };
    $("#filter-chips").innerHTML = Object.entries(names)
      .filter(
        ([key]) =>
          filterForm.elements[key].value &&
          (key === "archive" ? filterForm.elements[key].value !== "active" : filterForm.elements[key].value !== "all"),
      )
      .map(
        ([key, format]) =>
          `<button type="button" class="filter-chip" data-filter-key="${key}" aria-label="取消${esc(format(filterForm.elements[key].value))}">${esc(format(filterForm.elements[key].value))}<span aria-hidden="true">×</span></button>`,
      )
      .join("");
    $$(".filter-chip", filterForm).forEach(
      (button) =>
        (button.onclick = () => {
          const input = filterForm.elements[button.dataset.filterKey];
          input.value = input.name === "kind" ? "all" : input.name === "archive" ? "active" : "";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          renderChips();
          load();
        }),
    );
  }
  let querySerial = 0;
  async function load(page = 1, force = false, initialData = null) {
    if (!force && (state.busy || editing && !await allowLeave())) return;
    if (epoch !== state.epoch) return;
    editing?.saver.dispose();
    editing = null;
    const serial = ++querySerial;
    const target = $("#cards-result");
    target.innerHTML = '<p class="loading">正在查找…</p>';
    const filters = new URLSearchParams(new FormData($("#card-filters")));
    for (const [key, value] of [...filters]) if (!value) filters.delete(key);
    filters.set("page", page);
    try {
      const data = initialData ?? await api(url("/cards?" + filters));
      if (epoch !== state.epoch || serial !== querySerial) return;
      if (!data.items.length && page > 1) { await load(page - 1, true); return; }
      target.innerHTML =
        data.items
          .map(
            (card) =>
              `<details class="cardrow" data-card="${card.id}"><summary><div class="cardheading"><h2>${esc(card.title || "未命名卡片")}${card.item_kind === "topic_summary" ? '<span class="tag">主题总结</span>' : ""}</h2>${cardDateHTML(card.source_date)}</div><p class="muted">${esc(card.summary || "")}</p></summary><div class="cardbody"></div></details>`,
          )
          .join("") ||
        (overview.cards
          ? '<p class="empty">没有找到卡片，试试调整关键词或筛选条件。</p>'
          : `<p class="empty">还没有记忆。以前的聊天记录或整理好的记忆，可以<a href="${pageURL("set-import")}" data-go="set-import">去设置里导入</a>。</p>`);
      if (!overview.cards) wireGo(target);
      if (data.total > data.size) {
        target.insertAdjacentHTML("beforeend", pager(data));
        wirePager(target, data, load);
      }
      $$(".cardrow", target).forEach((row) =>
        row.addEventListener("toggle", async () => {
          if (!row.open && editing?.row === row) {
            const current = editing;
            if (!await allowLeave()) { row.open = true; return; }
            if (row.open || editing !== current) return;
            closeCardEditor();
          }
          if (!row.open || row.dataset.loaded) return;
          const body = $(".cardbody", row);
          body.textContent = "正在读取全文…";
          try {
            const card = await api(url("/cards/" + row.dataset.card));
            row.dataset.loaded = "1";
            if (!row.isConnected || epoch !== state.epoch) return;
            renderCard(row, card, page);
          } catch (error) {
            body.innerHTML = `<p class="error">${esc(error.message)}；收起后重新展开可重试。</p>`;
          }
        }),
      );
      if (openCard) {
        const wanted = $(`.cardrow[data-card="${openCard}"]`, target);
        openCard = null;
        if (wanted) {
          wanted.open = true;
          wanted.scrollIntoView({ block: "start" });
        }
      }
    } catch (error) {
      if (epoch === state.epoch && serial === querySerial) {
        target.innerHTML = `<p class="error">${esc(error.message)}</p><button id="retry-cards">重试</button>`;
        $("#retry-cards").onclick = () => load(page);
      }
    }
  }
  function closeCardEditor() {
    if (!editing) return;
    const {row, card, page, saver} = editing;
    editing = null;
    saver.dispose();
    renderCard(row, card, page);
  }
  function renderCard(row, card, page) {
    const body = $(".cardbody", row);
    const orderedTopics = [...card.topics].sort((a, b) => (b.id === card.primary_topic_id) - (a.id === card.primary_topic_id));
    const facts = [orderedTopics.map(t => t.name).join("、"), card.is_milestone ? "里程碑" : "", card.archive_reason ? "已归档" : ""].filter(Boolean);
    body.innerHTML = `<p class="card-content">${esc(card.content)}</p>${importOriginalHTML(card.import_original)}${facts.length ? `<p class="meta">${esc(facts.join(" · "))}</p>` : ""}<div class="card-actions">${card.archive_reason ? '<button type="button" class="restore-card quiet">恢复</button>' : ""}${card.item_kind === "atomic" ? '<button type="button" class="edit-card quiet">修改</button><button type="button" class="delete-card danger">删除</button>' : card.topic_summary ? '<button type="button" class="summary-detail quiet">查看吸收清单</button><button type="button" class="revoke-summary danger">整篇撤销</button>' : ""}</div><p class="card-error error" role="alert"></p>${card.item_kind !== "atomic" ? `<p class="muted">${card.topic_summary ? "主题总结只读，可整篇撤销。" : "这篇旧总结没有审核记录，只读。"}</p><div class="summary-detail-body"></div>` : ""}`;
    const restore = $(".restore-card", body);
    if (restore) restore.onclick = async () => {
      if (!await allowLeave()) return;
      closeCardEditor();
      busy(body, true);
      let restored = false;
      try {
        await api(url(`/cards/${card.id}/restore`), {method: "POST", body: {expected_archived_at: card.archived_at}});
        restored = true;
        message("卡片已恢复，从现在重新计时");
      } catch (error) {
        $(".card-error", body).textContent = error.network ? "未能确认恢复结果，请重试或刷新列表核对。" : error.message;
      } finally { busy(body, false); }
      if (restored) await load(page, true);
    };
    if (card.item_kind !== "atomic") {
      $(".summary-detail",body)?.addEventListener("click",async () => {
        try {
          const data = await api(url(`/topic-summaries/${card.topic_summary.id}`));
          $(".summary-detail-body",body).innerHTML = summarySourcesHTML(data.sources);
        } catch (error) {errorAt($(".card-error",body),error);}
      });
      $(".revoke-summary",body)?.addEventListener("click",async () => {
        if (!await allowLeave() || !window.confirm("整篇撤销这篇总结？总结会删除，仍存在的子卡恢复在场，下次按更长的窗口重新整理。")) return;
        closeCardEditor();
        busy(body,true);
        let done = false;
        try {
          await api(url(`/topic-summaries/${card.topic_summary.id}/revoke`),{method:"POST",body:{expected_version:card.topic_summary.version}});
          done = true;
          message("总结已撤销，仍存在的子卡已恢复");
        } catch (error) {$(".card-error",body).textContent = error.network ? "未能确认撤销结果，请重试或刷新核对。" : error.message;}
        finally {busy(body,false);}
        if (done) await load(page,true);
      });
      return;
    }
    $(".edit-card", body).onclick = async () => {
      if (!await allowLeave()) return;
      closeCardEditor();
      try {
        const configuration = await api(url("/configuration"));
        if (!row.isConnected || !row.open || epoch !== state.epoch) return;
        // A second click can have opened another editor while configuration loaded.
        if (editing) return;
        const form = document.createElement("form");
        form.className = "card-editor";
        form.innerHTML = `<div class="readfield title"><label class="fieldcaption" for="card-title-${card.id}">标题</label><textarea id="card-title-${card.id}" name="title" rows="1" maxlength="300" required>${esc(card.title || "")}</textarea></div><div class="draft-props"><div class="prop"><div class="prop-head"><span class="prop-label">主题</span><label class="check milestone"><input type="checkbox" name="is_milestone" ${card.is_milestone ? "checked" : ""}>里程碑</label></div><div class="topic-picks" role="group" aria-label="卡片主题"></div></div></div><p class="muted card-edit-note">正文只读。内容有误时，可以删除这张卡片。</p>${saveStatusHTML()}<div class="card-actions"><button type="button" class="close-card quiet">完成编辑</button></div>`;
        $(".card-actions", body).hidden = true;
        $(".card-error", body).textContent = "";
        body.append(form);
        const chosenTopics = topicPicker($(".topic-picks", form), configuration, orderedTopics.map(t => t.id));
        const titleInput = $("textarea", form);
        fitTextarea(titleInput);
        titleInput.oninput = () => fitTextarea(titleInput);
        const collect = () => ({
          title: titleInput.value,
          topic_ids: chosenTopics(),
          is_milestone: form.elements.is_milestone.checked,
        });
        let savedChanges = false;
        const saver = autoSave($(".autosave-status", form), collect, async (payload) => {
          if (!payload.title.trim()) throw new Error("卡片标题不能为空");
          await api(url(`/cards/${card.id}`), {method: "PATCH", body: payload});
          savedChanges = true;
          card.title = payload.title.trim();
          card.primary_topic_id = payload.topic_ids[0];
          card.topics = configuration.topics.filter(topic => payload.topic_ids.includes(topic.id));
          card.is_milestone = payload.is_milestone;
          $("summary h2", row).textContent = card.title;
        });
        editing = {row, card, page, saver};
        wireAutoSave(form, saver);
        form.onsubmit = (event) => event.preventDefault();
        $(".close-card", form).onclick = async () => {
          if (!await allowLeave() || editing?.saver !== saver) return;
          if (savedChanges) {
            openCard = card.id;
            await load(page, true);
          } else {
            closeCardEditor();
          }
        };
        titleInput.focus();
      } catch (error) { errorAt($(".card-error", body), error); }
    };
    $(".delete-card", body).onclick = async () => {
      if (!await allowLeave() || !window.confirm(`彻底删除《${card.title || "未命名卡片"}》？删除后无法恢复。重复抽卡或导入时，这张卡片仍可能再次出现。`)) return;
      closeCardEditor();
      busy(body, true);
      let deleted = false;
      try {
        await api(url(`/cards/${card.id}`), {method: "DELETE", body: {}});
        deleted = true;
        message("卡片已彻底删除");
      } catch (error) {
        $(".card-error", body).textContent = error.network ? "未能确认删除结果，请稍后刷新列表核对。" : `${error.message}。删除未完成，可稍后重试。`;
      } finally { busy(body, false); }
      if (deleted) await load(page, true);
    };
  }
  filterForm.onsubmit = (event) => {
    event.preventDefault();
    renderChips();
    load();
  };
  filterForm.addEventListener("change", () => {
    renderChips();
    load();
  });
  filterForm.elements.q.addEventListener("search", () => load());
  filterForm.elements.q.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      // Close the phone keyboard so the results and bottom nav come back.
      event.target.blur();
      renderChips();
      load();
    }
  });
  renderChips();
  await load(1, false, initialCards);
}
function loginPage() {
  document.title = "登录 · Amber Heart";
  root.innerHTML =
    '<main class="login"><div class="brand">' + brandHTML() + '</div><h1>回到你的记忆库</h1><p>使用管理员密码，管理这个实例的全部空间。</p><form><label>管理员密码<input type="password" name="password" autocomplete="current-password" required autofocus maxlength="256"></label><label class="check"><input type="checkbox" name="remember">记住这台设备 · 30 天</label><p class="error" role="alert"></p><button class="primary">登录</button><p class="muted">未勾选时，会话最长保留 12 小时。</p></form></main>';
  const form = $("form");
  form.onsubmit = async (event) => {
    event.preventDefault();
    busy(form, true);
    $(".error", form).textContent = "";
    try {
      await api("/api/login", {
        method: "POST",
        body: {
          password: form.elements.password.value,
          remember: form.elements.remember.checked,
        },
      });
      // Logged in: nothing to keep, so leaving must not trigger the browser's
      // "unsaved changes" prompt that busy() would otherwise cause.
      state.busy = false;
      location.replace(appPath("/overview"));
    } catch (error) {
      errorAt($(".error", form), error);
    } finally {
      busy(form, false);
    }
  };
}
async function start() {
  if (pagePath() === "/login") {
    loginPage();
    return;
  }
  try {
    const session = await api("/api/session");
    state.csrf = session.csrf;
    state.fixed = session.fixed_models;
    state.mcpUrl = session.mcp_url;
    [state.spaces, state.contract] = await Promise.all([
      api("/api/spaces"),
      api("/api/contract"),
    ]);
    const saved = sessionStorage.getItem("memory-space");
    state.space =
      state.spaces.find((s) => s.id === saved)?.id || state.spaces[0]?.id || "";
    const page = pageFromPath();
    const params = new URLSearchParams(location.search);
    state.openSupplement = page === "conversations" && params.get("supplement") === "1";
    const currentURL = location.pathname + (pagePath() === "/settings" ? location.search : "");
    const canonicalURL = pageURL(page, params.get("chapter"));
    if (currentURL !== canonicalURL) history.replaceState({}, "", canonicalURL);
    await navigate(page, false);
  } catch (error) {
    if (error.status === 401) {
      location.replace(appPath("/login"));
      return;
    }
    root.innerHTML = `<p class="empty error">${esc(error.message)}</p><button id="retry-start">重新连接</button>`;
    $("#retry-start").onclick = start;
  }
}
start();
