import { costUsd, modelById, MODELS, overloadPolicy, PROVIDERS, type ProviderId } from "../shared/models.ts";
import { generateOutline } from "../shared/outline.ts";
import type { PageData, Topic } from "../shared/types.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const runButton = $<HTMLButtonElement>("run");
const modelSelect = $<HTMLSelectElement>("model");
const list = $<HTMLOListElement>("topics");
const RUN_LABEL = "Map this page";
const PROVIDER_IDS: ProviderId[] = ["gemini", "anthropic"];
const keyInputs: Record<ProviderId, HTMLInputElement> = { gemini: $("key-gemini"), anthropic: $("key-anthropic") };

interface Row { blockId: string; quote: string; label: string; note?: string; kind?: string; importance?: number; indent?: number }

let tabId: number | null = null;
let page: PageData | null = null;
let rows: Row[] = [];
let filter: string | null = null;
let running: AbortController | null = null;
let loadCount = 0;

const pretty = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
const topicRow = (t: Topic): Row => ({
  blockId: t.block_id, quote: t.anchor_quote, label: t.label, note: t.short_note, kind: t.section_type, importance: t.importance,
});

function setStatus(text: string, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

function showErrors(errors: string[]) {
  $("errors").hidden = errors.length === 0;
  $("errors").querySelector("ul")!.replaceChildren(...errors.map((e) => {
    const li = document.createElement("li");
    li.textContent = e;
    return li;
  }));
}

function render() {
  const kinds = [...new Set(rows.flatMap((r) => r.kind ?? []))];
  if (filter && !kinds.includes(filter)) filter = null;
  $("chips").replaceChildren(...(kinds.length < 2 ? [] : [null, ...kinds]).map((kind) => {
    const b = document.createElement("button");
    b.textContent = kind ? pretty(kind) : "All";
    b.setAttribute("aria-pressed", String(filter === kind));
    b.onclick = () => { filter = kind; render(); };
    return b;
  }));
  list.replaceChildren(...rows.filter((r) => !filter || r.kind === filter).map(renderRow));
}

// Page and model text is only ever written with textContent, never as HTML.
function renderRow(row: Row): HTMLLIElement {
  const li = document.createElement("li");
  const b = document.createElement("button");
  if (row.importance === 3) b.className = "key";
  if (row.indent) b.style.paddingLeft = `${14 + row.indent * 12}px`;
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = row.label;
  b.append(label);
  if (row.kind) {
    const meta = document.createElement("span");
    meta.className = "meta";
    const kind = document.createElement("span");
    kind.className = "kind";
    kind.textContent = pretty(row.kind);
    meta.append(kind, ` · ${row.note ?? ""}`);
    b.append(meta);
  }
  b.onclick = () => void jumpTo(row, b);
  li.append(b);
  return li;
}

async function jumpTo(row: Row, button: HTMLButtonElement) {
  const res = await send({ type: "jump", blockId: row.blockId, quote: row.quote });
  if (!res?.ok) {
    button.classList.add("missing");
    setStatus("That passage is no longer on the page. Map the page again to refresh.", true);
    return;
  }
  list.querySelector("[aria-current]")?.removeAttribute("aria-current");
  button.setAttribute("aria-current", "true");
  $("return").hidden = false;
}

async function send(message: object): Promise<{ ok: boolean } | null> {
  if (tabId === null) return null;
  return chrome.tabs.sendMessage(tabId, message).catch(() => null);
}

/** Single-page sites report "complete" without loading a new page; keep the topics when nothing changed. */
async function reloadIfChanged(id: number) {
  const address = (url: string) => url.split("#")[0];
  const now = page && await chrome.tabs.sendMessage(id, { type: "address" }).catch(() => null) as string | null;
  if (page && now && address(now) === address(page.url)) return;
  await loadPage(id);
}

async function loadPage(id: number) {
  const mine = ++loadCount;
  running?.abort();
  tabId = id;
  page = null;
  rows = [];
  $("page-title").textContent = "";
  $("return").hidden = true;
  $("stats").textContent = "";
  $("badge").textContent = "Local headings";
  showErrors([]);
  setStatus("Reading the page…");
  runButton.disabled = true;
  runButton.textContent = RUN_LABEL;
  $("open-file").hidden = true;
  render();
  // A page that was read before, or TopicJump's own PDF reader, answers straight away.
  let loaded = await chrome.tabs.sendMessage(id, { type: "extract" }).catch(() => null) as PageData | null;
  if (!loaded) try {
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ["content.js"] });
    await chrome.scripting.insertCSS({ target: { tabId: id }, css: "::highlight(topicjump){background-color:#ffe066;color:#111}" });
    loaded = await chrome.tabs.sendMessage(id, { type: "extract" });
  } catch { /* no access to this page yet, or a browser page */ }
  if (mine !== loadCount) return;
  if (!loaded) {
    setStatus("Click the TopicJump icon in the toolbar to use it on this page. It can't read the browser's own pages.");
    $("open-file").hidden = false;
    return;
  }
  page = loaded;
  $("page-title").textContent = page.title || page.url;
  if (page.isPdf) {
    runButton.disabled = false;
    runButton.textContent = "Open in PDF reader";
    setStatus("This is a PDF, and the browser's viewer can't be read. Open it in TopicJump's PDF reader to map it.");
    return;
  }
  if (!page.blocks.length) { setStatus("No readable text was found on this page."); return; }
  runButton.disabled = false;
  showHeadings();
}

function showHeadings() {
  if (!page) return;
  const top = Math.min(...page.headings.map((h) => h.level));
  rows = page.headings.map((h) => ({ blockId: h.blockId, quote: h.text, label: h.text, indent: h.level - top }));
  $("badge").textContent = "Local headings";
  setStatus(rows.length ? "These are the page's own headings." : "This page has no headings. Map it to find its topics.");
  render();
}

async function openReader(query = "") {
  const index = tabId === null ? undefined : (await chrome.tabs.get(tabId)).index + 1;
  await chrome.tabs.create({ url: chrome.runtime.getURL(`reader.html${query}`), index });
}

async function mapPage() {
  if (running) { running.abort(); return; }
  if (!page) return;
  if (page.isPdf) { await openReader(`?tab=${tabId}`); return; }
  if (PROVIDER_IDS.some((id) => keyInputs[id].value.trim())) await saveKeys(); // typed but not saved yet
  const model = MODELS.find((m) => m.id === modelSelect.value)!;
  const apiKey = (await loadKeys())[model.provider];
  if (!apiKey) {
    toggleSettings(true);
    keyInputs[model.provider].focus();
    setStatus(`Add your ${model.provider === "gemini" ? "Gemini" : "Anthropic"} API key to map this page.`, true);
    return;
  }

  const controller = (running = new AbortController());
  const target = page;
  const order = new Map(target.blocks.map((b, i) => [b.id, i]));
  runButton.textContent = "Stop";
  $("badge").textContent = `Your key · ${model.name}`;
  $("stats").textContent = "";
  showErrors([]);
  rows = [];
  render();
  setStatus("Reading the page…");
  try {
    const out = await generateOutline({
      provider: PROVIDERS[model.provider], onOverload: overloadPolicy(setStatus),
      model: model.id, apiKey, page: target, signal: controller.signal,
      forceFailure: $<HTMLInputElement>("force-failure").checked,
      onTopic: (t) => {
        if (controller.signal.aborted) return;
        rows.push(topicRow(t));
        rows.sort((a, b) => order.get(a.blockId)! - order.get(b.blockId)!);
        setStatus(`Finding topics… ${rows.length} so far`);
        render();
      },
      onRetry: (errors) => {
        showErrors(errors);
        setStatus("The reply failed validation. Retrying once with the errors…");
      },
    });
    if (controller.signal.aborted) return;
    if (out.topics.length) {
      rows = out.topics.map(topicRow);
      render();
      const notes = [`${rows.length} topics, each checked against the page.`];
      if (out.attempts.length > 1) notes.push(out.ok ? "The retry passed validation." : "Topics that still failed after the retry were left out.");
      if (target.truncated) notes.push("This page is very long, so its end was not included.");
      setStatus(notes.join(" "));
    } else {
      showHeadings();
      setStatus("The model's replies could not be verified, so only the page's own headings are shown.", true);
    }
    const total = out.attempts.reduce((n, a) => n + a.result.totalMs, 0);
    const cost = out.attempts.reduce((n, a) => n + costUsd(modelById(a.model), a.result.usage), 0);
    $("badge").textContent = `Your key · ${modelById(out.attempts.at(-1)!.model).name}`;
    $("stats").textContent = `First text ${(out.attempts[0]!.result.ttftMs / 1000).toFixed(1)}s · total ${(total / 1000).toFixed(1)}s · ` +
      `${out.usage.inputTokens + out.usage.cachedTokens} in, ${out.usage.outputTokens} out · $${cost.toFixed(5)}`;
  } catch (e) {
    if (page !== target) return; // the reader moved to another page
    if (controller.signal.aborted) setStatus(rows.length ? "Stopped. These topics were found first." : "Stopped.");
    else {
      if (!rows.length) showHeadings();
      setStatus((e as Error).message || "Something went wrong.", true);
    }
  } finally {
    if (running === controller) running = null;
    if (page === target) runButton.textContent = RUN_LABEL;
  }
}

async function loadKeys(): Promise<Partial<Record<ProviderId, string>>> {
  return ((await chrome.storage.local.get("keys")).keys ?? {}) as Partial<Record<ProviderId, string>>;
}

function toggleSettings(open: boolean) {
  $("settings").hidden = !open;
  $("settings-toggle").setAttribute("aria-expanded", String(open));
}

async function saveKeys() {
  const keys = await loadKeys();
  for (const id of PROVIDER_IDS) if (keyInputs[id].value.trim()) keys[id] = keyInputs[id].value.trim();
  await chrome.storage.local.set({ keys });
  await refreshKeyHints();
}

async function refreshKeyHints() {
  const keys = await loadKeys();
  for (const id of PROVIDER_IDS) {
    keyInputs[id].value = "";
    keyInputs[id].placeholder = keys[id] ? "Saved" : "Not set";
  }
}

async function init() {
  // Content scripts can read extension storage by default; keep API keys away from them.
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  for (const m of MODELS) modelSelect.add(new Option(m.name, m.id));
  const saved = (await chrome.storage.local.get("model")).model as string | undefined;
  if (saved && MODELS.some((m) => m.id === saved)) modelSelect.value = saved;
  modelSelect.onchange = () => void chrome.storage.local.set({ model: modelSelect.value });
  runButton.onclick = () => void mapPage();
  $("settings-toggle").onclick = () => toggleSettings($("settings").hidden === true);
  $("save-keys").onclick = async () => {
    await saveKeys();
    setStatus(page ? "Keys saved." : "Keys saved. Now click the TopicJump icon in the toolbar to use it on this page.");
  };
  $("delete-keys").onclick = async () => {
    await chrome.storage.local.remove("keys");
    await refreshKeyHints();
    setStatus("Keys deleted.");
  };
  $("open-file").onclick = () => void openReader();
  $("return").onclick = async () => {
    await send({ type: "return" });
    $("return").hidden = true;
    list.querySelector("[aria-current]")?.removeAttribute("aria-current");
  };
  await refreshKeyHints();

  const windowId = (await chrome.windows.getCurrent()).id;
  chrome.runtime.onMessage.addListener((msg) => {
    // Ignore a repeat click on a page that is already loaded, so its topics stay.
    if (msg.type === "reader-ready" && msg.tabId === tabId) void loadPage(msg.tabId);
    if (msg.type === "activated" && !(msg.tabId === tabId && page)) void loadPage(msg.tabId);
  });
  chrome.tabs.onActivated.addListener((info) => { if (info.windowId === windowId) void loadPage(info.tabId); });
  chrome.tabs.onUpdated.addListener((id, change) => { if (id === tabId && change.status === "complete") void reloadIfChanged(id); });
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id !== undefined) await loadPage(tab.id);
}

void init();
