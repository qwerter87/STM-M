// Access the Millennium API directly from the WebKit preload global.
const pluginConfig = (window as any).MILLENNIUM_API.pluginConfig;

const PLUGIN_ID = "com.stm.millennium";
const BUTTON_ID = "stm-m-store-entry";
const MODAL_ID = "stm-m-store-modal";
const STYLE_ID = "stm-m-store-style";

const cfg = {
  get: (key: string) => pluginConfig.get(PLUGIN_ID, key) as string,
  set: (key: string, value: string) => pluginConfig.set(PLUGIN_ID, key, value),
};

const sleep = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));
const appId = () => window.location.pathname.match(/^\/app\/(\d+)/)?.[1] ?? null;

function parseVersion(output: string): string | null {
  const match = output.match(/\bv?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)\b/);
  return match ? `v${match[1]}` : null;
}

function compareVersions(first: string, second: string): number {
  const normalize = (version: string) => version.replace(/^v/i, "").split("+")[0];
  const parse = (version: string) => {
    const [main, prerelease] = version.split("-", 2);
    return { numbers: main.split(".").map(Number), prerelease: prerelease ?? null };
  };
  const a = parse(normalize(first));
  const b = parse(normalize(second));
  const length = Math.max(a.numbers.length, b.numbers.length);
  for (let i = 0; i < length; i++) {
    const na = a.numbers[i] ?? 0;
    const nb = b.numbers[i] ?? 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  if (a.prerelease && !b.prerelease) return -1;
  if (!a.prerelease && b.prerelease) return 1;
  if (a.prerelease && b.prerelease) return a.prerelease.localeCompare(b.prerelease, undefined, { numeric: true });
  return 0;
}

function gameTitle(): string {
  return document.querySelector<HTMLElement>("#appHubAppName")?.textContent?.trim()
    || document.querySelector<HTMLElement>(".apphub_AppName")?.textContent?.trim()
    || document.querySelector<HTMLElement>(".page_title")?.textContent?.trim()
    || "Steam Store";
}

function styles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
  #${BUTTON_ID}{display:inline-flex;align-items:center;gap:7px;margin-left:6px;padding:0 12px;min-height:30px;border:1px solid #47708a;border-radius:2px;background:linear-gradient(90deg,#315d7b,#24445f);color:#e4f2fa;font:600 12px Arial,sans-serif;cursor:pointer;vertical-align:middle;text-shadow:1px 1px 2px #000}
  #${BUTTON_ID}:hover{background:linear-gradient(90deg,#41799e,#315d7b);color:#fff}
  #${BUTTON_ID} .stm-mark{display:grid;place-items:center;width:19px;height:19px;border-radius:3px;background:#67a8c7;color:#102536;font-size:9px;font-weight:900;text-shadow:none}
  #${MODAL_ID}{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.78);backdrop-filter:blur(3px);font-family:Arial,Helvetica,sans-serif;color:#dfe3e6}
  #${MODAL_ID} *{box-sizing:border-box}
  #${MODAL_ID} .shell{width:min(900px,96vw);max-height:92vh;display:flex;flex-direction:column;overflow:hidden;border:1px solid #34495c;border-radius:4px;background:linear-gradient(135deg,#1b2838,#101923);box-shadow:0 18px 70px #000b}
  #${MODAL_ID} .head{display:flex;align-items:center;justify-content:space-between;padding:18px 22px;background:#0003;border-bottom:1px solid #34495c}
  #${MODAL_ID} .brand{display:flex;align-items:center;gap:12px}
  #${MODAL_ID} .logo{display:grid;place-items:center;width:38px;height:38px;border-radius:4px;background:linear-gradient(135deg,#75b9d8,#32617e);color:#102536;font-weight:900;font-size:12px}
  #${MODAL_ID} .title{font-size:19px;font-weight:600;color:#f5f5f5}
  #${MODAL_ID} .subtitle{margin-top:3px;color:#8f98a0;font-size:12px}
  #${MODAL_ID} .close{border:0;background:transparent;color:#9da7b0;font-size:25px;cursor:pointer;padding:4px 8px}
  #${MODAL_ID} .tabs{display:flex;flex-wrap:wrap;align-items:stretch;gap:3px;padding:10px 18px 0;border-bottom:1px solid #34495c;background:#0002;overflow:visible;min-height:49px}
  #${MODAL_ID} .tab{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;min-height:38px;line-height:18px;padding:9px 13px 11px;border:0;border-bottom:2px solid transparent;color:#aab4bd;background:transparent;cursor:pointer;font-size:13px;white-space:nowrap}
  #${MODAL_ID} .tab.active{color:#fff;border-bottom-color:#66c0f4}
  #${MODAL_ID} .content{padding:22px;overflow:auto;min-height:280px}
  #${MODAL_ID} h2{margin:0 0 6px;font-size:18px;color:#f5f5f5}
  #${MODAL_ID} h3{margin:22px 0 10px;font-size:14px;color:#dce7ef}
  #${MODAL_ID} .muted{color:#8f98a0;font-size:13px;line-height:1.5}
  #${MODAL_ID} .grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:18px 0}
  #${MODAL_ID} .card{min-width:0;padding:15px;background:#0003;border:1px solid #2b4052;border-radius:3px}
  #${MODAL_ID} .label{color:#8f98a0;font-size:11px;text-transform:uppercase;letter-spacing:.7px}
  #${MODAL_ID} .value{margin-top:8px;color:#e5e9ec;font-size:14px;line-height:1.45;overflow-wrap:anywhere}
  #${MODAL_ID} .value.version-newer{color:#8bdc9b;font-weight:700}
  #${MODAL_ID} .value.version-outdated{color:#e9b65c;font-weight:700}
  #${MODAL_ID} .actions{display:flex;flex-wrap:wrap;gap:9px;margin-top:18px}
  #${MODAL_ID} .action{min-height:36px;padding:0 16px;border:1px solid #456780;border-radius:2px;background:linear-gradient(90deg,#3b7193,#28506c);color:#fff;cursor:pointer;font-weight:600;font-size:13px}
  #${MODAL_ID} .action.secondary{background:#0003;border-color:#45515d;color:#c7d0d8}
  #${MODAL_ID} .action.danger{background:#542d32;border-color:#8b4b52;color:#ffe5e5}
  #${MODAL_ID} .action:disabled{opacity:.55;cursor:default}
  #${MODAL_ID} .output{margin-top:14px;padding:14px;background:#0b1118;border:1px solid #263747;color:#c8d1d9;font:12px/1.55 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow:auto;max-height:330px;min-height:70px}
  #${MODAL_ID} .foot{padding:11px 22px;border-top:1px solid #34495c;color:#77838e;font-size:11px;display:flex;justify-content:space-between}
  #${MODAL_ID} .setting-row{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:13px 0;border-bottom:1px solid #2b4052}
  #${MODAL_ID} .setting-heading{display:flex;align-items:center;gap:10px;min-width:0}
  #${MODAL_ID} .setting-name{color:#e5e9ec;font-size:13px;font-weight:600;flex:1;min-width:0}
  #${MODAL_ID} .setting-meta{flex:0 0 auto;color:#aab4bd;font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap}
  #${MODAL_ID} .setting-meta.usage{color:#8fbdcf}
  #${MODAL_ID} .setting-meta.expiry{color:#e5b35e}
  #${MODAL_ID} .setting-meta.expiry.expired{color:#e36b6b;font-weight:700}
  #${MODAL_ID} .hubcap-key-link{flex:0 0 auto;min-height:27px;padding:0 8px;border:1px solid #405568;border-radius:3px;background:#182635;color:#b9c9d6;cursor:pointer;font-size:11px}
  #${MODAL_ID} .hubcap-key-link:hover{border-color:#66c0f4;color:#fff}
  #${MODAL_ID} .setting-indicator{width:9px;height:9px;flex:0 0 9px;border-radius:2px;background:#d45a5a;box-shadow:0 0 7px currentColor}
  #${MODAL_ID} .setting-indicator.good{background:#65c982;color:#65c982}
  #${MODAL_ID} .setting-indicator.missing{background:#d45a5a;color:#d45a5a}
  #${MODAL_ID} .setting-indicator.unknown{background:#e5a84b;color:#e5a84b}
  #${MODAL_ID} .edit-setting{display:grid;place-items:center;width:30px;height:28px;flex:0 0 30px;border:1px solid #405568;border-radius:3px;background:#182635;color:#b9c9d6;cursor:pointer;font-size:16px;line-height:1}
  #${MODAL_ID} .edit-setting:hover{border-color:#66c0f4;color:#fff}
  #${MODAL_ID} .setting-editor{display:none;min-width:0;padding:4px 0 2px 19px}
  #${MODAL_ID} .setting-editor.open{display:block}
  #${MODAL_ID} .setting-help{margin-top:4px;color:#8f98a0;font-size:11px;line-height:1.4}
  #${MODAL_ID} .setting-controls{display:flex;gap:7px;align-items:center;min-width:0}
  #${MODAL_ID} input,#${MODAL_ID} select{width:100%;min-width:0;height:35px;padding:0 10px;border:1px solid #405568;border-radius:2px;background:#0c151e;color:#e5e9ec;font-size:13px;outline:none}
  #${MODAL_ID} input:focus,#${MODAL_ID} select:focus{border-color:#66c0f4}
  #${MODAL_ID} .setting-controls .action{flex-shrink:0;min-height:35px;padding:0 11px}
  #${MODAL_ID} .status-pill{display:inline-block;padding:4px 8px;border:1px solid #3c596b;border-radius:3px;color:#a9d8ef;font-size:11px}
  #${MODAL_ID} .notice{margin-top:12px;color:#aab4bd;font-size:12px;line-height:1.5}
  @media(max-width:640px){#${MODAL_ID}{padding:8px}#${MODAL_ID} .grid{grid-template-columns:1fr}#${MODAL_ID} .content{padding:16px}#${MODAL_ID} .tabs{padding-left:10px;padding-right:10px}#${MODAL_ID} .tab{padding-left:9px;padding-right:9px;font-size:12px}#${MODAL_ID} .setting-controls{flex-wrap:wrap}}
  `;
  document.head.appendChild(style);
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text) item.textContent = text;
  return item;
}

async function runRequest(requestKey: string, outputKey: string, resultKey: string, button: HTMLButtonElement, label: string) {
  button.disabled = true;
  button.textContent = "Working…";
  await cfg.set(outputKey, "");
  await cfg.set(resultKey, "running");
  await cfg.set(requestKey, String(Date.now()));
  const started = Date.now();
  let output = "";
  let result = "";
  do {
    await sleep(350);
    [output, result] = await Promise.all([cfg.get(outputKey), cfg.get(resultKey)]) as [string, string];
    if (result && result !== "running") break;
  } while (Date.now() - started < 120000);
  button.disabled = false;
  button.textContent = label;
  return output || (Date.now() - started >= 120000 ? "Request timed out. Check Millennium logs." : "Command completed without output.");
}

async function waitForResult(outputKey: string, resultKey: string, timeout = 30000): Promise<{ output: string; result: string }> {
  const started = Date.now();
  let output = "";
  let result = "";
  do {
    await sleep(250);
    [output, result] = await Promise.all([cfg.get(outputKey), cfg.get(resultKey)]) as [string, string];
    if (result && result !== "running") return { output: output || "", result };
  } while (Date.now() - started < timeout);
  return { output: output || "", result: "timeout" };
}

function closeModal(): void {
  document.getElementById(MODAL_ID)?.remove();
  document.removeEventListener("keydown", escapeClose, true);
}
function escapeClose(event: KeyboardEvent): void { if (event.key === "Escape") closeModal(); }

function openModal(): void {
  if (document.getElementById(MODAL_ID)) return;
  styles();
  const overlay = node("div");
  overlay.id = MODAL_ID;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  const shell = node("div", "shell");
  const head = node("header", "head");
  const brand = node("div", "brand");
  brand.append(node("div", "logo", "STM"));
  const titleBlock = node("div");
  titleBlock.append(node("div", "title", "STM · Control Panel"), node("div", "subtitle", gameTitle()));
  brand.append(titleBlock);
  const close = node("button", "close", "×");
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  close.onclick = closeModal;
  head.append(brand, close);
  const tabs = node("nav", "tabs");
  const content = node("main", "content");
  const foot = node("footer", "foot");
  foot.append(node("span", "", "STM-M · Millennium integration"), node("span", "", "Store interface"));

  const pages = ["Overview", "Update", "Diagnostics", "Logs", "Support", "Settings"];
  const tabButtons = new Map<string, HTMLButtonElement>();

  function renderOutputPage(title: string, description: string, req: string, out: string, result: string, action: string) {
    content.replaceChildren(node("h2", "", title), node("p", "muted", description));
    const button = node("button", "action", action);
    button.type = "button";
    const pre = node("pre", "output", "Ready.");
    button.onclick = async () => { pre.textContent = "Working…"; pre.textContent = await runRequest(req, out, result, button, action); };
    content.append(button, pre);
  }

  async function renderOverview() {
    content.replaceChildren(node("h2", "", "STM overview"), node("p", "muted", "Manage STM and inspect your installation without leaving the Steam Store."));
    const grid = node("div", "grid");
    const cards = ["Installed version", "Latest version", "Background checker"].map(label => {
      const card = node("div", "card");
      card.append(node("div", "label", label), node("div", "value", "Loading…"));
      grid.appendChild(card);
      return card;
    });
    content.appendChild(grid);
    const actions = node("div", "actions");
    const refresh = node("button", "action secondary", "Refresh versions");
    refresh.type = "button";
    refresh.onclick = async () => { refresh.disabled = true; await refreshVersions(); refresh.disabled = false; };
    const diag = node("button", "action", "Run diagnostics");
    diag.type = "button"; diag.onclick = () => activate("Diagnostics");
    const update = node("button", "action", "Update STM");
    update.type = "button"; update.onclick = () => activate("Update");
    actions.append(refresh, diag, update);
    content.appendChild(actions);

    async function refreshVersions() {
      const installedElement = cards[0].querySelector<HTMLElement>(".value")!;
      const latestElement = cards[1].querySelector<HTMLElement>(".value")!;
      const checkerElement = cards[2].querySelector<HTMLElement>(".value")!;
      installedElement.textContent = "Loading…";
      latestElement.textContent = "Checking…";
      installedElement.classList.remove("version-outdated", "version-newer");
      latestElement.classList.remove("version-outdated", "version-newer");
      await cfg.set("stm_latest_version_request", String(Date.now()));
      await sleep(500);
      const [installedOutput, latestOutput] = await Promise.all([cfg.get("stm_version_output"), cfg.get("stm_latest_version_output")]) as [string, string];
      const installedVersion = parseVersion(installedOutput || "");
      const latestVersion = parseVersion(latestOutput || "");
      installedElement.textContent = installedVersion || "Unknown";
      latestElement.textContent = latestVersion || "Unknown";
      if (installedVersion && latestVersion && compareVersions(latestVersion, installedVersion) > 0) {
        installedElement.classList.add("version-outdated");
        latestElement.classList.add("version-newer");
      }
      checkerElement.textContent = "Active · checks every 5 minutes";
    }
    void refreshVersions();
  }

  function addSettingRow(parent: HTMLElement, label: string, help: string, control: HTMLElement, credential = false) {
    const row = node("div", "setting-row");
    const heading = node("div", "setting-heading");
    const indicator = node("span", credential ? "setting-indicator unknown" : "");
    if (credential) {
      indicator.setAttribute("aria-hidden", "true");
      heading.appendChild(indicator);
    }
    const name = node("div", "setting-name", label);
    heading.appendChild(name);
    const editor = node("div", credential ? "setting-editor" : "setting-editor open");
    if (help) editor.appendChild(node("div", "setting-help", help));
    editor.appendChild(control);
    let edit: HTMLButtonElement | null = null;
    if (credential) {
      edit = node("button", "edit-setting", "✎");
      edit.type = "button";
      edit.title = `Edit ${label}`;
      edit.setAttribute("aria-label", `Edit ${label}`);
      edit.onclick = () => {
        const open = editor.classList.toggle("open");
        edit!.textContent = open ? "×" : "✎";
        edit!.title = open ? `Close ${label} editor` : `Edit ${label}`;
        if (open) editor.querySelector<HTMLInputElement>("input")?.focus();
      };
      heading.appendChild(edit);
    }
    row.append(heading, editor);
    parent.appendChild(row);
    return { indicator, editor, edit, heading, name };
  }

  async function renderSettings() {
    content.replaceChildren(node("h2", "", "STM settings"), node("p", "muted", "Configure STM integrations and metadata behavior. Changes are saved through STM's own configuration commands."));
    const message = node("div", "notice", "Credentials stay hidden until you select the pencil icon. Hubcap expiry and daily usage are fetched from Hubcap; the stats key is cached locally with restricted file permissions.");
    const refresh = node("button", "action secondary", "Refresh status");
    refresh.type = "button";
    const formArea = node("div");
    const feedback = node("div", "notice", "");
    const credentialRows = new Map<string, { indicator: HTMLElement; editor: HTMLElement; edit: HTMLButtonElement | null; heading: HTMLElement; name: HTMLElement }>();
    let hubcapExpiry: HTMLElement | null = null;
    let hubcapUsage: HTMLElement | null = null;
    let hubcapStatsFeedback = "";
    let luaToolsAuthIndicator: HTMLElement | null = null;
    let luaToolsAuthStatus: HTMLElement | null = null;
    let luaToolsBudgetStatus: HTMLElement | null = null;
    let luaToolsOperationState = "";

    const priority = node("select");
    for (const [value, label] of [["hubcap", "Hubcap"], ["luatools", "lua.tools"], ["ryuu", "Ryuu"]]) {
      const option = node("option", "", label); option.value = value; priority.appendChild(option);
    }
    const budget = node("select");
    for (const [value, label] of [["local", "Local"], ["hybrid", "Hybrid"], ["server", "Server"]]) {
      const option = node("option", "", label); option.value = value; budget.appendChild(option);
    }
    const fixes = node("select");
    for (const [value, label] of [["on", "Enabled"], ["off", "Disabled"]]) {
      const option = node("option", "", label); option.value = value; fixes.appendChild(option);
    }

    async function refreshHubcapStats() {
      await cfg.set("stm_hubcap_stats_result", "running");
      await cfg.set("stm_hubcap_stats_request", String(Date.now()));
      const response = await waitForResult("stm_hubcap_stats_output", "stm_hubcap_stats_result", 25000);
      if (response.result !== "success") {
        hubcapStatsFeedback = response.output || "Hubcap stats are unavailable. Save a valid key to enable them.";
        if (hubcapExpiry) hubcapExpiry.textContent = "Expiry unavailable";
        if (hubcapUsage) hubcapUsage.textContent = "Usage —";
        return;
      }
      try {
        const stats = JSON.parse(response.output || "{}");
        const expiry = Date.parse(stats.api_key_expires_at);
        if (hubcapExpiry) {
          if (Number.isNaN(expiry)) {
            hubcapExpiry.textContent = "Expiry unknown";
            hubcapExpiry.classList.remove("expired");
          } else {
            const remaining = expiry - Date.now();
            const days = Math.ceil(remaining / 86400000);
            hubcapExpiry.textContent = remaining <= 0 ? "Expired" : `${days} day${days === 1 ? "" : "s"} left`;
            hubcapExpiry.classList.toggle("expired", remaining <= 0);
          }
        }
        if (hubcapUsage) {
          const used = stats.daily_usage == null ? Number.NaN : Number(stats.daily_usage);
          const limit = stats.daily_limit == null ? Number.NaN : Number(stats.daily_limit);
          hubcapUsage.textContent = Number.isFinite(used) && Number.isFinite(limit) ? `${used}/${limit}` : "Usage —";
          hubcapUsage.title = "Hubcap daily API usage / daily limit";
        }
        const stale = (await cfg.get("stm_hubcap_stats_stale")) === "true";
        hubcapStatsFeedback = stale ? "Showing the last successful Hubcap stats response; the latest refresh failed. The saved key may have expired." : "";
      } catch {
        hubcapStatsFeedback = "Hubcap returned stats in an unrecognized format.";
      }
    }

    async function refreshLuaToolsStatus() {
      if (!luaToolsAuthStatus || !luaToolsBudgetStatus) return;
      await cfg.set("stm_luatools_status_result", "running");
      await cfg.set("stm_luatools_status_request", String(Date.now()));
      const response = await waitForResult("stm_luatools_status_output", "stm_luatools_status_result", 15000);
      if (response.result !== "success") {
        if (luaToolsAuthIndicator) luaToolsAuthIndicator.className = "setting-indicator unknown";
        luaToolsAuthStatus.textContent = response.output || "Could not read lua.tools account status.";
        luaToolsBudgetStatus.textContent = "Daily API usage unavailable.";
        return;
      }
      try {
        const status = JSON.parse(response.output || "{}");
        const state = String(status.auth_state || "unknown");
        const operation = String(status.operation || "");
        luaToolsOperationState = operation;
        const messageText = String(status.message || "");
        if (luaToolsAuthIndicator) {
          luaToolsAuthIndicator.className = `setting-indicator ${state === "connected" || state === "refreshable" ? "good" : state === "expired" || state === "unknown" ? "unknown" : "missing"}`;
        }
        if (state === "connected") {
          const expiry = Number(status.expires_at || 0);
          const expiryText = expiry > 0 ? ` · expires ${new Date(expiry * 1000).toLocaleString()}` : "";
          const refreshText = status.refresh_available === false ? " · legacy session; reconnect to enable refresh" : "";
          luaToolsAuthStatus.textContent = `Connected${expiryText}${refreshText}`;
        } else if (state === "refreshable") {
          luaToolsAuthStatus.textContent = "Access token expired; STM can refresh it automatically using the saved refresh token.";
        } else if (state === "expired") {
          luaToolsAuthStatus.textContent = "Session expired without a refresh token. Sign in again.";
        } else {
          luaToolsAuthStatus.textContent = operation === "waiting" || operation === "exchanging"
            ? messageText || "Sign-in in progress…"
            : operation === "error" ? `Sign-in error: ${messageText || "Authentication failed."}` : "Not connected.";
        }
        const budgets = status.budget || {};
        const formatBudget = (key: string, label: string) => {
          const item = budgets[key] || {};
          const used = Number(item.used ?? 0);
          const limit = Number(item.limit ?? 0);
          return `${label} ${Number.isFinite(used) ? used : "—"}/${Number.isFinite(limit) ? limit : "—"}`;
        };
        luaToolsBudgetStatus.textContent = `Daily STM budget · ${formatBudget("hubcap", "Hubcap")} · ${formatBudget("luatools", "lua.tools")} · ${formatBudget("ryuu", "Ryuu")}`;
      } catch {
        if (luaToolsAuthIndicator) luaToolsAuthIndicator.className = "setting-indicator unknown";
        luaToolsAuthStatus.textContent = "STM-M received an invalid lua.tools status response.";
        luaToolsBudgetStatus.textContent = "Daily API usage unavailable.";
      }
    }

    async function startLuaToolsDiscordLogin(button: HTMLButtonElement) {
      button.disabled = true;
      button.textContent = "Opening Discord…";
      feedback.textContent = "Starting lua.tools sign-in…";
      await cfg.set("stm_luatools_login_result", "running");
      await cfg.set("stm_luatools_login_request", String(Date.now()));
      const started = await waitForResult("stm_luatools_login_output", "stm_luatools_login_result", 15000);
      if (started.result !== "success") {
        feedback.textContent = started.output || "Could not start Discord sign-in.";
        button.disabled = false;
        button.textContent = "Sign in with Discord";
        await refreshLuaToolsStatus();
        return;
      }
      feedback.textContent = started.output || "Complete sign-in in your browser. Waiting for lua.tools…";
      button.textContent = "Waiting for Discord…";
      const startedAt = Date.now();
      while (Date.now() - startedAt < 300000) {
        await sleep(1500);
        await refreshLuaToolsStatus();
        const state = luaToolsAuthStatus?.textContent || "";
        if (luaToolsOperationState === "error") {
          feedback.textContent = state;
          break;
        }
        if (state.startsWith("Connected")) {
          feedback.textContent = "lua.tools account connected successfully.";
          break;
        }
        if (state.includes("Sign-in error") || state.includes("timed out") || state.includes("Could not")) {
          feedback.textContent = state;
          break;
        }
      }
      button.disabled = false;
      button.textContent = "Sign in with Discord";
    }

    async function submitLuaToolsCode(input: HTMLInputElement, button: HTMLButtonElement) {
      const code = input.value.trim().toUpperCase();
      if (!/^[A-Z0-9]{6}$/.test(code)) {
        feedback.textContent = "Enter the six-character lua.tools connect code.";
        return;
      }
      input.value = "";
      button.disabled = true;
      button.textContent = "Connecting…";
      feedback.textContent = "Redeeming lua.tools connect code…";
      await cfg.set("stm_luatools_code_result", "running");
      await cfg.set("stm_luatools_code_request", code);
      const response = await waitForResult("stm_luatools_code_output", "stm_luatools_code_result", 15000);
      if (response.result !== "success") {
        feedback.textContent = response.output || "Could not start connect-code authentication.";
      } else {
        feedback.textContent = response.output || "Waiting for lua.tools…";
        const startedAt = Date.now();
        while (Date.now() - startedAt < 45000) {
          await sleep(1200);
          await refreshLuaToolsStatus();
          const state = luaToolsAuthStatus?.textContent || "";
          if (luaToolsOperationState === "error") {
            feedback.textContent = state;
            break;
          }
          if (state.startsWith("Connected")) {
            feedback.textContent = "lua.tools account connected successfully.";
            break;
          }
          if (state.includes("Sign-in error") || state.includes("Could not")) {
            feedback.textContent = state;
            break;
          }
        }
      }
      button.disabled = false;
      button.textContent = "Connect";
      await refreshLuaToolsStatus();
    }

    async function disconnectLuaTools(button: HTMLButtonElement) {
      if (!window.confirm("Disconnect lua.tools and remove its saved session from STM?")) return;
      button.disabled = true;
      feedback.textContent = "Disconnecting lua.tools…";
      await cfg.set("stm_luatools_logout_result", "running");
      await cfg.set("stm_luatools_logout_request", String(Date.now()));
      const response = await waitForResult("stm_luatools_logout_output", "stm_luatools_logout_result", 15000);
      feedback.textContent = response.output || "Could not disconnect lua.tools.";
      button.disabled = false;
      await refreshLuaToolsStatus();
    }

    async function refreshStatus() {
      feedback.textContent = "";
      await cfg.set("stm_settings_refresh_result", "running");
      await cfg.set("stm_settings_refresh_request", String(Date.now()));
      const response = await waitForResult("stm_settings_status_output", "stm_settings_refresh_result");
      if (response.result !== "success") {
        feedback.textContent = "Could not read STM configuration. Check that STM is installed and accessible.";
        return;
      }
      const valueFor = (label: string) => {
        const line = (response.output || "").split("\n").find(item => item.toLowerCase().includes(label.toLowerCase()));
        if (!line) return "";
        return line.slice(line.toLowerCase().indexOf(label.toLowerCase()) + label.length).replace(/^\s*[:=]?\s*/, "").trim();
      };
      const isConfigured = (value: string) => !!value && !/(not configured|not set|unset|none|\(empty\))/i.test(value);
      for (const [key, label] of [["hubcap_key", "Hubcap API Key"], ["ryuu_key", "Ryuu Auth Key"]]) {
        const configured = isConfigured(valueFor(label));
        const indicator = credentialRows.get(key)?.indicator;
        if (indicator) indicator.className = `setting-indicator ${configured ? "good" : "missing"}`;
      }
      // STM deliberately does not expose this key in `stm config get`.
      // The persisted marker only tracks keys saved through this plugin.
      const steamConfigured = (await cfg.get("stm_settings_steam_key_configured")) === "true";
      const steamIndicator = credentialRows.get("steam_api_key")?.indicator;
      if (steamIndicator) steamIndicator.className = `setting-indicator ${steamConfigured ? "good" : "unknown"}`;

      const currentPriority = valueFor("Metadata Priority").toLowerCase();
      const currentBudget = valueFor("Hubcap Budget Mode").toLowerCase();
      const currentFixes = valueFor("Fixes Catalog").toLowerCase();
      if (["hubcap", "luatools", "ryuu"].includes(currentPriority)) priority.value = currentPriority;
      if (["local", "hybrid", "server"].includes(currentBudget)) budget.value = currentBudget;
      if (currentFixes.startsWith("enabled")) fixes.value = "on";
      else if (currentFixes.startsWith("disabled")) fixes.value = "off";
      await Promise.all([refreshHubcapStats(), refreshLuaToolsStatus()]);
      if (hubcapStatsFeedback) feedback.textContent = hubcapStatsFeedback;
    }

    async function submitSetting(key: string, value: string, secretInput?: HTMLInputElement) {
      feedback.textContent = "Saving…";
      await cfg.set("stm_settings_save_result", "running");
      await cfg.set("stm_settings_save_request", `${key}\n${value}`);
      if (secretInput) secretInput.value = "";
      const response = await waitForResult("stm_settings_save_output", "stm_settings_save_result");
      feedback.textContent = response.output || (response.result === "success" ? "Saved." : "Could not save setting.");
      if (response.result === "success") {
        if (key === "steam_api_key") await cfg.set("stm_settings_steam_key_configured", "true");
        await refreshStatus();
      }
    }

    async function unsetCredential(key: string) {
      if (key === "steam_api_key") return;
      if (!window.confirm("Remove this credential from STM? Environment variables or the legacy SLSsteam .env file may still provide it.")) return;
      feedback.textContent = "Removing credential…";
      await cfg.set("stm_settings_unset_result", "running");
      await cfg.set("stm_settings_unset_request", key);
      const response = await waitForResult("stm_settings_unset_output", "stm_settings_unset_result");
      feedback.textContent = response.output || (response.result === "success" ? "Credential removed." : "Could not remove credential.");
      if (response.result === "success") await refreshStatus();
    }

    formArea.appendChild(node("h3", "", "API integrations"));
    const secrets = [
      { key: "steam_api_key", label: "Steam Web API Key", help: "Used by Steam achievement-related features. STM does not expose its saved value; the green indicator means it was saved through STM-M on this installation.", removable: false },
      { key: "hubcap_key", label: "Hubcap API Key", help: "Hubcap manifest API credential.", removable: true },
      { key: "ryuu_key", label: "Ryuu Auth Key", help: "Ryuu manifest service credential.", removable: true },
    ];
    for (const item of secrets) {
      const controls = node("div", "setting-controls");
      const input = node("input");
      input.type = "password";
      input.autocomplete = "new-password";
      input.placeholder = "Enter a new credential…";
      input.setAttribute("aria-label", `New ${item.label}`);
      const reveal = node("button", "action secondary", "Show");
      reveal.type = "button";
      reveal.onclick = () => { input.type = input.type === "password" ? "text" : "password"; reveal.textContent = input.type === "password" ? "Show" : "Hide"; };
      const save = node("button", "action", "Save");
      save.type = "button";
      save.onclick = async () => {
        if (!input.value.trim()) { feedback.textContent = "Enter a credential first."; return; }
        save.disabled = true;
        await submitSetting(item.key, input.value, input);
        save.disabled = false;
      };
      controls.append(input, reveal, save);
      if (item.removable) {
        const remove = node("button", "action danger", "Remove");
        remove.type = "button";
        remove.onclick = () => void unsetCredential(item.key);
        controls.appendChild(remove);
      }
      const row = addSettingRow(formArea, item.label, item.help, controls, true);
      credentialRows.set(item.key, row);
      if (item.key === "hubcap_key") {
        hubcapUsage = node("span", "setting-meta usage", "Usage —");
        hubcapExpiry = node("span", "setting-meta expiry", "Expiry —");
        const keyPage = node("button", "hubcap-key-link", "New key ↗");
        keyPage.type = "button";
        keyPage.title = "Open Hubcap API key management";
        keyPage.onclick = () => { window.open("https://hubcapmanifest.com/api-keys/stats", "_blank", "noopener,noreferrer"); };
        row.heading.insertBefore(hubcapUsage, row.edit);
        row.heading.insertBefore(hubcapExpiry, row.edit);
        row.heading.insertBefore(keyPage, row.edit);
      }
    }

    formArea.appendChild(node("h3", "", "lua.tools account"));
    const luaToolsControls = node("div", "setting-controls");
    const discordLogin = node("button", "action", "Sign in with Discord");
    discordLogin.type = "button";
    discordLogin.onclick = () => void startLuaToolsDiscordLogin(discordLogin);
    const codeInput = node("input");
    codeInput.type = "text";
    codeInput.maxLength = 6;
    codeInput.autocomplete = "one-time-code";
    codeInput.placeholder = "6-character connect code";
    codeInput.setAttribute("aria-label", "lua.tools connect code");
    codeInput.style.maxWidth = "220px";
    const codeConnect = node("button", "action secondary", "Connect");
    codeConnect.type = "button";
    codeConnect.onclick = () => void submitLuaToolsCode(codeInput, codeConnect);
    codeInput.addEventListener("keydown", event => {
      if (event.key === "Enter") void submitLuaToolsCode(codeInput, codeConnect);
    });
    const disconnect = node("button", "action danger", "Disconnect");
    disconnect.type = "button";
    disconnect.onclick = () => void disconnectLuaTools(disconnect);
    luaToolsControls.append(discordLogin, codeInput, codeConnect, disconnect);
    const luaToolsRow = addSettingRow(formArea, "lua.tools Session", "Authenticate with Discord or redeem the six-character code generated by the lua.tools Discord bot. STM-M stores the refreshable session directly in STM's state file.", luaToolsControls);
    luaToolsAuthStatus = node("div", "setting-help", "Checking lua.tools session…");
    luaToolsBudgetStatus = node("div", "setting-help", "Reading daily provider budgets…");
    luaToolsRow.editor.append(luaToolsAuthStatus, luaToolsBudgetStatus);
    luaToolsAuthIndicator = node("span", "setting-indicator unknown");
    luaToolsRow.heading.insertBefore(luaToolsAuthIndicator, luaToolsRow.name);

    formArea.appendChild(node("h3", "", "Metadata"));
    const prioritySave = node("button", "action", "Save"); prioritySave.type = "button";
    prioritySave.onclick = () => void submitSetting("metadata_priority", priority.value);
    const priorityControls = node("div", "setting-controls"); priorityControls.append(priority, prioritySave);
    addSettingRow(formArea, "Metadata Priority", "Preferred metadata provider. Other providers may be used as fallbacks.", priorityControls);

    const budgetSave = node("button", "action", "Save"); budgetSave.type = "button";
    budgetSave.onclick = () => void submitSetting("hubcap_budget_mode", budget.value);
    const budgetControls = node("div", "setting-controls"); budgetControls.append(budget, budgetSave);
    addSettingRow(formArea, "Hubcap Budget Mode", "Choose how Hubcap metadata request budgets are handled.", budgetControls);

    formArea.appendChild(node("h3", "", "Other"));
    const fixesSave = node("button", "action", "Save"); fixesSave.type = "button";
    fixesSave.onclick = () => void submitSetting("fixes_enabled", fixes.value);
    const fixesControls = node("div", "setting-controls"); fixesControls.append(fixes, fixesSave);
    addSettingRow(formArea, "Fixes Catalog", "Allow STM's third-party fixes catalog (including third-party ZIPs).", fixesControls);

    refresh.onclick = () => void refreshStatus();
    const actions = node("div", "actions"); actions.append(refresh);
    content.append(formArea, actions, message, feedback);
    await refreshStatus();
  }

  function activate(page: string) {
    for (const [name, button] of tabButtons) button.classList.toggle("active", name === page);
    switch (page) {
      case "Update":
        renderOutputPage("Update STM", "Run the STM updater. Keep Steam open while the update is running.", "stm_update_request", "stm_update_output", "stm_update_result", "Run STM update");
        break;
      case "Diagnostics":
        renderOutputPage("System diagnostics", "Inspect architecture, snapshots, wrapper status and other STM diagnostics.", "stm_status_request", "stm_status_output", "stm_status_result", "Run diagnostics");
        break;
      case "Logs":
        renderOutputPage("Recent logs", "Retrieve the latest sanitized STM log output.", "stm_logs_request", "stm_logs_output", "stm_logs_result", "Load logs");
        break;
      case "Support":
        renderOutputPage("Support report", "Generate an STM support report using the existing diagnostic command.", "stm_report_request", "stm_report_output", "stm_report_result", "Generate report");
        break;
      case "Settings":
        void renderSettings();
        break;
      default:
        void renderOverview();
        break;
    }
  }

  for (const page of pages) {
    const button = node("button", "tab", page);
    button.type = "button";
    button.setAttribute("role", "tab");
    button.onclick = () => activate(page);
    tabButtons.set(page, button);
    tabs.appendChild(button);
  }

  shell.append(head, tabs, content, foot);
  overlay.appendChild(shell);
  overlay.addEventListener("click", event => { if (event.target === overlay) closeModal(); });
  document.body.appendChild(overlay);
  document.addEventListener("keydown", escapeClose, true);
  activate("Overview");
}

function actionBar(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".queue_actions_ctn, #queue_actions_ctn, .game_area_purchase_game .queue_actions_ctn");
}

function injectButton(): void {
  if (!appId() || document.getElementById(BUTTON_ID)) return;
  const bar = actionBar();
  if (!bar) return;
  styles();
  const button = node("button");
  button.id = BUTTON_ID;
  button.type = "button";
  button.title = "Open STM-M control panel";
  button.className = "btnv6_blue_hoverfade btn_medium";
  button.style.cssText = "display:inline-flex!important;align-items:center;gap:7px;margin:0 6px 0 0;vertical-align:middle;";
  button.append(node("span", "stm-mark", "STM"), node("span", "", "Tool Manager"));
  button.addEventListener("click", openModal);
  const share = Array.from(bar.querySelectorAll<HTMLElement>("a, button, .btnv6_blue_hoverfade")).find(el => /^share$/i.test((el.innerText || el.textContent || "").trim()));
  if (share) share.insertAdjacentElement("afterend", button); else bar.appendChild(button);
}

function start(): void {
  injectButton();
  const observer = new MutationObserver(injectButton);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  let path = window.location.pathname;
  window.setInterval(() => {
    if (path !== window.location.pathname) {
      path = window.location.pathname;
      document.getElementById(BUTTON_ID)?.remove();
      closeModal();
    }
    injectButton();
  }, 1000);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
else start();
