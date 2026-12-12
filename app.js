import { marked } from "https://cdn.jsdelivr.net/npm/marked@18.4.1/lib/marked.esm.js";
import DOMPurify from "https://cdn.jsdelivr.net/npm/dompurify@3.5.1/dist/purify.es.mjs";

const WEBLLM_URL = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.89/+esm";
const PDFJS_URL = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.min.mjs";
const PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.worker.min.mjs";

/* ================= models ================= */

// The best on-device models. Sizes are roughly what gets downloaded once.
const LOCAL_PICKS = [
  { id: "Qwen3.5-2B-q4f16_1-MLC", name: "Qwen 3.5 2B", mb: 2245, note: "Good first pick" },
  { id: "Qwen3.5-4B-q4f16_1-MLC", name: "Qwen 3.5 4B", mb: 3868 },
  { id: "Qwen3.5-9B-q4f16_1-MLC", name: "Qwen 3.5 9B", mb: 6433, note: "Smartest, needs a strong computer" },
  { id: "Qwen3-4B-q4f16_1-MLC", name: "Qwen 3 4B", mb: 3432, note: "Effort setting works" },
  { id: "gemma-4-E2B-it-q4f16_1-MLC", name: "Gemma 4 E2B", mb: 3387 },
  { id: "Llama-3.2-3B-Instruct-q4f16_1-MLC", name: "Llama 3.2 3B", mb: 2264 },
  { id: "Llama-3.2-1B-Instruct-q4f16_1-MLC", name: "Llama 3.2 1B", mb: 879, note: "Fastest, for weaker devices" },
  { id: "Phi-3.5-vision-instruct-q4f16_1-MLC", name: "Phi 3.5 Vision", mb: 4522, vision: true, note: "Can see pictures" },
];

const GEMINI_FALLBACK = [
  { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
  { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite" },
  { id: "gemini-3.1-pro-preview", name: "Gemini 3.1 Pro Preview" },
  { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
];

const CLAUDE_FALLBACK = [
  { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
  { id: "claude-fable-5-2", name: "Claude Fable 5.2" },
];

const PROVIDERS = {
  local: { name: "On this device", short: "This device" },
  gemini: { name: "Gemini", short: "Gemini" },
  claude: { name: "Claude", short: "Claude" },
};

/* ================= small helpers ================= */

const $ = (s) => document.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const gb = (mb) => (mb >= 1000 ? `~${(mb / 1000).toFixed(1)} GB` : `~${Math.round(mb)} MB`);
const store = {
  get(k, d) { try { const v = localStorage.getItem("lumen." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("lumen." + k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
};

let toastTimer;
function toast(text) {
  const t = $("#toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

class UserError extends Error {
  constructor(message, action) { super(message); this.action = action; }
}

/* ================= saved chats (IndexedDB) ================= */

const db = {
  _p: null,
  open() {
    return (this._p ??= new Promise((resolve, reject) => {
      const r = indexedDB.open("lumen", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("chats", { keyPath: "id" });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }));
  },
  async run(mode, fn) {
    const d = await this.open();
    return new Promise((resolve, reject) => {
      const t = d.transaction("chats", mode);
      const req = fn(t.objectStore("chats"));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  },
  all() { return this.run("readonly", (s) => s.getAll()); },
  put(chat) { return this.run("readwrite", (s) => s.put(chat)); },
  del(id) { return this.run("readwrite", (s) => s.delete(id)); },
  clear() { return this.run("readwrite", (s) => s.clear()); },
};

/* ================= state ================= */

const state = {
  settings: Object.assign(
    { geminiKey: "", claudeKey: "", system: "", showAllLocal: false, model: "", effort: "auto" },
    store.get("settings", {}),
  ),
  chats: [],
  current: null,
  pending: [],
  busy: false,
  abort: null,
  gpu: { ok: false, checked: false, f16: true, why: "" },
  geminiModels: store.get("geminiModels", null),
  claudeModels: store.get("claudeModels", null),
  downloaded: new Set(store.get("downloaded", [])),
  allLocal: null,
};

function saveSettings() { store.set("settings", state.settings); }

/* ================= model selection ================= */

function localName(id) {
  const pick = LOCAL_PICKS.find((m) => m.id === id);
  if (pick) return pick.name;
  return id.replace(/-MLC.*$/, "").replace(/-q\d\w*$/, "").replace(/-/g, " ");
}

function modelFromKey(key) {
  const i = key.indexOf(":");
  const provider = key.slice(0, i);
  const id = key.slice(i + 1);
  if (provider === "local") {
    const pick = LOCAL_PICKS.find((m) => m.id === id);
    return { key, provider, id, name: localName(id), vision: !!pick?.vision || /vision/i.test(id) };
  }
  const list = provider === "gemini" ? geminiList() : claudeList();
  const found = list.find((m) => m.id === id);
  return { key, provider, id, name: found?.name || id, info: found };
}

function geminiList() { return state.geminiModels?.length ? state.geminiModels : GEMINI_FALLBACK; }
function claudeList() { return state.claudeModels?.length ? state.claudeModels : CLAUDE_FALLBACK; }

function defaultModelKey(provider) {
  if (provider === "local") return "local:" + LOCAL_PICKS[0].id;
  if (provider === "gemini") {
    const list = geminiList();
    const flash = list.find((m) => /flash/.test(m.id) && !/lite/.test(m.id)) || list[0];
    return "gemini:" + flash.id;
  }
  const list = claudeList();
  const sonnet = list.find((m) => /sonnet/.test(m.id)) || list[0];
  return "claude:" + sonnet.id;
}

function currentModel() {
  if (!state.settings.model) {
    state.settings.model = state.settings.geminiKey ? defaultModelKey("gemini")
      : state.gpu.ok ? defaultModelKey("local") : defaultModelKey("gemini");
  }
  return modelFromKey(state.settings.model);
}

function chooseModel(key) {
  state.settings.model = key;
  saveSettings();
  paintPicker();
  paintEffort();
  paintComposerNote();
  if (!state.current?.messages.length) renderThread();
}

// Local models that use half-precision need a GPU feature some computers lack.
function resolveLocalId(id) {
  if (state.gpu.f16 === false && id.includes("q4f16_1")) return id.replace("q4f16_1", "q4f32_1");
  return id;
}

/* ================= model lists from the providers ================= */

async function refreshGemini() {
  const key = state.settings.geminiKey;
  if (!key) return;
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", {
      headers: { "x-goog-api-key": key },
    });
    if (!res.ok) return;
    const data = await res.json();
    const skip = /(embed|image|tts|audio|live|robotics|computer-use|aqa|imagen|veo|lyria|native|learnlm|latest|gemma|-exp|nano)/i;
    const list = (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => ({ id: m.name.replace(/^models\//, ""), name: m.displayName || m.name }))
      .filter((m) => /^gemini-/.test(m.id) && !skip.test(m.id) && !/^gemini-(1|2\.0)/.test(m.id));
    const ver = (id) => parseFloat((id.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);
    const rank = (id) => (/pro/.test(id) ? 0 : /lite/.test(id) ? 2 : 1);
    list.sort((a, b) => ver(b.id) - ver(a.id) || rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
    if (list.length) {
      state.geminiModels = list;
      store.set("geminiModels", list);
      paintPicker();
    }
  } catch { /* offline: keep the saved list */ }
}

async function refreshClaude() {
  const key = state.settings.claudeKey;
  if (!key) return;
  try {
    const res = await fetch("https://api.anthropic.com/v1/models?limit=100", { headers: claudeHeaders(key) });
    if (!res.ok) return;
    const data = await res.json();
    const list = (data.data || [])
      .filter((m) => !m.lifecycle || m.lifecycle === "active")
      .map((m) => ({ id: m.id, name: m.display_name || m.id, max_tokens: m.max_tokens || null, capabilities: m.capabilities || null }));
    if (list.length) {
      state.claudeModels = list;
      store.set("claudeModels", list);
      paintPicker();
    }
  } catch { /* offline: keep the saved list */ }
}

function claudeHeaders(key) {
  return {
    "x-api-key": key,
    "anthropic-version": "2023-06-01",
    "anthropic-dangerous-direct-browser-access": "true",
    "content-type": "application/json",
  };
}

/* ================= WebGPU check ================= */

async function checkGPU() {
  try {
    if (!navigator.gpu) throw new Error("This browser has no WebGPU.");
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error("No graphics card is available to this browser.");
    state.gpu = { ok: true, checked: true, f16: adapter.features.has("shader-f16"), why: "" };
  } catch (e) {
    state.gpu = { ok: false, checked: true, f16: false, why: e.message };
  }
  const el = $("#gpuStatus");
  el.textContent = state.gpu.ok
    ? "This browser can run AI on your device. Each model downloads once, then works offline."
    : "This browser can't run AI on your device. Use Chrome or Edge on a computer with a graphics card.";
}

/* ================= on-device AI (WebLLM) ================= */

const local = { webllm: null, engine: null, worker: null, loaded: null };

async function getWebLLM() {
  return (local.webllm ??= await import(WEBLLM_URL));
}

async function resetLocalEngine() {
  try { await local.engine?.unload?.(); } catch { /* ignore */ }
  local.worker?.terminate();
  local.engine = null;
  local.worker = null;
  local.loaded = null;
}

async function ensureLocalModel(id, onProgress) {
  if (local.loaded === id && local.engine) return local.engine;
  const webllm = await getWebLLM();
  try { await navigator.storage?.persist?.(); } catch { /* not allowed */ }
  try {
    if (!local.engine) {
      local.worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
      local.engine = await webllm.CreateWebWorkerMLCEngine(local.worker, id, { initProgressCallback: onProgress });
    } else {
      local.engine.setInitProgressCallback(onProgress);
      await local.engine.reload(id);
    }
  } catch (e) {
    await resetLocalEngine();
    throw e;
  }
  local.loaded = id;
  state.downloaded.add(id);
  store.set("downloaded", [...state.downloaded]);
  return local.engine;
}

async function pdfText(att) {
  if (typeof att.text === "string") return att.text;
  const pdfjs = await import(PDFJS_URL);
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  const bytes = Uint8Array.from(atob(att.data), (c) => c.charCodeAt(0));
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  let out = "";
  for (let i = 1; i <= doc.numPages && out.length < 60000; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    out += tc.items.map((it) => (it.str || "") + (it.hasEOL ? "\n" : " ")).join("").replace(/[ \t]+\n/g, "\n") + "\n\n";
  }
  att.text = out.replace(/\n{3,}/g, "\n\n").trim();
  return att.text;
}

async function localMessages(history, model) {
  const PDF_CHARS = 6000;
  const BUDGET = 9000;
  const lastUser = history.map((m) => m.role).lastIndexOf("user");
  const out = [];
  let used = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    let text = m.text || "";
    const images = [];
    if (m.role === "user") {
      const notes = [];
      for (const a of m.attachments || []) {
        if (a.kind === "pdf") {
          let t = "";
          try { t = await pdfText(a); } catch { t = ""; }
          if (!t) notes.push(`[PDF "${a.name}" — no text could be read from it.]`);
          else notes.push(`[PDF "${a.name}"]\n${t.slice(0, PDF_CHARS)}${t.length > PDF_CHARS ? "\n[The rest of this PDF was cut so it fits.]" : ""}`);
        } else if (model.vision && i === lastUser) {
          images.push(a);
        } else {
          notes.push(`[The user attached a picture, "${a.name}", that you cannot see.]`);
        }
      }
      if (notes.length) text = notes.join("\n\n") + (text ? "\n\n" + text : "");
    }
    if (!text && !images.length) continue;
    if (used + text.length > BUDGET && out.length) break;
    if (text.length > BUDGET) text = text.slice(0, BUDGET);
    used += text.length;
    let content = text;
    if (images.length) {
      content = [{ type: "text", text: text || "Describe the picture." },
        ...images.map((a) => ({ type: "image_url", image_url: { url: `data:${a.mime};base64,${a.data}` } }))];
    }
    out.unshift({ role: m.role, content });
  }
  // Models expect the chat to start with the user.
  while (out.length && out[0].role !== "user") out.shift();
  if (state.settings.system) out.unshift({ role: "system", content: state.settings.system });
  return out;
}

async function* localStream(model, history, effort, signal, setStatus) {
  if (!state.gpu.ok) throw new UserError("This browser can't run AI on your device. Use Chrome or Edge on a computer, or pick Gemini.", "picker");
  const id = resolveLocalId(model.id);
  const firstTime = !state.downloaded.has(id);
  setStatus({ text: firstTime ? `Getting ${model.name} ready…` : `Loading ${model.name}…`, progress: 0 });
  const mb = LOCAL_PICKS.find((m) => m.id === model.id)?.mb || state.allLocal?.find((m) => m.id === model.id)?.mb;
  const size = mb ? ` (${gb(mb)})` : "";
  const engine = await ensureLocalModel(id, (r) => {
    const pct = Math.round((r.progress || 0) * 100);
    const fromCache = /cache/i.test(r.text || "") && !/fetch/i.test(r.text || "");
    setStatus({
      text: firstTime && !fromCache ? `Downloading ${model.name}${size}: ${pct}%. This happens only once.` : `Loading ${model.name}: ${pct}%`,
      progress: r.progress || 0,
    });
  });
  setStatus(null);
  if (signal.aborted) return;
  const messages = await localMessages(history, model);
  const req = { messages, stream: true };
  if (/^(Qwen3-|MiniCPM5)/.test(model.id) && effort === "low") req.extra_body = { enable_thinking: false };
  const stop = () => engine.interruptGenerate();
  signal.addEventListener("abort", stop);
  try {
    const chunks = await engine.chat.completions.create(req);
    for await (const c of chunks) {
      const d = c.choices?.[0]?.delta?.content;
      if (d) yield { type: "raw", delta: d };
    }
  } catch (e) {
    // A crashed engine can't be reused, so start fresh next time.
    if (!signal.aborted) await resetLocalEngine();
    throw e;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/* ================= streaming helper ================= */

async function* readSSE(res) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let raw = "";
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    raw += done ? dec.decode() : dec.decode(value, { stream: true });
    const cut = !done && raw.endsWith("\r") ? raw.length - 1 : raw.length;
    buf += raw.slice(0, cut).replace(/\r\n?/g, "\n");
    raw = raw.slice(cut);
    let i;
    while ((i = buf.indexOf("\n\n")) !== -1) {
      const ev = parseEvent(buf.slice(0, i));
      buf = buf.slice(i + 2);
      if (ev) yield ev;
    }
    if (done) {
      const ev = parseEvent(buf);
      if (ev) yield ev;
      return;
    }
  }
}

function parseEvent(block) {
  let event = "message";
  const data = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    else if (line.startsWith("event:")) event = line.slice(6).trim();
  }
  return data.length ? { event, data: data.join("\n") } : null;
}

async function errorText(res) {
  const t = await res.text().catch(() => "");
  try {
    const j = JSON.parse(t);
    const e = Array.isArray(j) ? j[0]?.error : j.error;
    return e?.message || t;
  } catch { return t || res.statusText; }
}

function friendly(provider, status, msg) {
  const name = PROVIDERS[provider].short;
  if (provider === "gemini") {
    if (/api key not valid|API_KEY_INVALID|invalid api key/i.test(msg) || status === 403) return new UserError("Your Gemini key doesn't work. Check it in Settings.", "settings");
    if (status === 429) return new UserError("You've used up Gemini's free limit for now. Wait a little, or pick a different Gemini model.", "picker");
    if (status === 404) return new UserError("This Gemini model isn't available to your key. Pick another one.", "picker");
  }
  if (provider === "claude") {
    if (status === 401) return new UserError("Your Claude key doesn't work. Check it in Settings.", "settings");
    if (/credit balance/i.test(msg)) return new UserError("Your Claude account has no credit left. Add credit in the Claude Console.", "settings");
    if (status === 429) return new UserError("Claude says you're sending too fast. Wait a moment and try again.");
    if (status === 404) return new UserError("This Claude model isn't available to your key. Pick another one.", "picker");
    if (status === 529) return new UserError("Claude is very busy right now. Try again in a minute.");
  }
  return new UserError(`${name} said: ${msg || "error " + status}`);
}

function mergeTurns(turns, key) {
  const out = [];
  for (const t of turns) {
    const prev = out[out.length - 1];
    if (prev && prev.role === t.role) prev[key] = prev[key].concat(t[key]);
    else out.push(t);
  }
  return out;
}

/* ================= Gemini ================= */

function geminiThinking(id, effort) {
  const older = /gemini-(1|2)\./.test(id);
  if (effort === "auto") return { includeThoughts: true };
  if (!older) return { includeThoughts: true, thinkingLevel: { low: "LOW", medium: "MEDIUM", high: "HIGH", max: "HIGH" }[effort] };
  return { includeThoughts: true, thinkingBudget: { low: 1024, medium: 8192, high: 24576, max: 24576 }[effort] };
}

async function* geminiStream(model, history, effort, signal) {
  const key = state.settings.geminiKey;
  if (!key) throw new UserError("Add your free Gemini key in Settings first.", "settings");
  const contents = mergeTurns(history.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [
      ...(m.role === "user" ? (m.attachments || []).map((a) => ({ inlineData: { mimeType: a.mime, data: a.data } })) : []),
      ...(m.text ? [{ text: m.text }] : []),
    ],
  })).filter((t) => t.parts.length), "parts");
  const body = { contents, generationConfig: { thinkingConfig: geminiThinking(model.id, effort) } };
  if (state.settings.system) body.systemInstruction = { parts: [{ text: state.settings.system }] };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model.id}:streamGenerateContent?alt=sse`;
  const post = () => fetch(url, {
    method: "POST", signal,
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
  });
  let res = await post();
  if (res.status === 400) {
    const msg = await errorText(res);
    if (!/think/i.test(msg)) throw friendly("gemini", 400, msg);
    delete body.generationConfig.thinkingConfig;
    res = await post();
  }
  if (!res.ok) throw friendly("gemini", res.status, await errorText(res));
  for await (const ev of readSSE(res)) {
    let d;
    try { d = JSON.parse(ev.data); } catch { continue; }
    if (d.error) throw friendly("gemini", d.error.code || 500, d.error.message);
    if (d.promptFeedback?.blockReason) throw new UserError("Gemini refused to answer this message.");
    const cand = d.candidates?.[0];
    for (const p of cand?.content?.parts || []) {
      if (typeof p.text !== "string") continue;
      yield { type: p.thought ? "thinking" : "text", delta: p.text };
    }
    if (cand?.finishReason && /SAFETY|PROHIBITED|BLOCKLIST|RECITATION/.test(cand.finishReason)) {
      yield { type: "note", delta: "Gemini stopped this answer early." };
    }
  }
}

/* ================= Claude ================= */

function pickEffort(info, effort) {
  const caps = info?.capabilities?.effort;
  if (!caps) return effort;
  if (caps.supported === false) return null;
  const order = ["low", "medium", "high", "xhigh", "max"];
  for (let i = order.indexOf(effort); i >= 0; i--) {
    if (caps[order[i]]?.supported !== false) return order[i];
  }
  return null;
}

async function* claudeStream(model, history, effort, signal) {
  const key = state.settings.claudeKey;
  if (!key) throw new UserError("Add a Claude API key in Settings first. It costs money per message.", "settings");
  const info = model.info;
  const messages = mergeTurns(history.map((m) => ({
    role: m.role,
    content: [
      ...(m.role === "user" ? (m.attachments || []).map((a) => a.kind === "pdf"
        ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: a.data } }
        : { type: "image", source: { type: "base64", media_type: a.mime, data: a.data } }) : []),
      ...(m.text ? [{ type: "text", text: m.text }] : []),
    ],
  })).filter((t) => t.content.length), "content");
  while (messages.length && messages[0].role !== "user") messages.shift();
  const body = { model: model.id, max_tokens: Math.min(info?.max_tokens || 32000, 32000), stream: true, messages };
  if (state.settings.system) body.system = state.settings.system;
  if (info?.capabilities?.thinking?.supported !== false) body.thinking = { type: "adaptive", display: "summarized" };
  if (effort !== "auto") {
    const e = pickEffort(info, effort);
    if (e) body.output_config = { effort: e };
  }
  const post = () => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", signal, headers: claudeHeaders(key), body: JSON.stringify(body),
  });
  let res = await post();
  if (res.status === 400 && (body.thinking || body.output_config)) {
    const msg = await errorText(res);
    if (!/think|effort|output_config|display/i.test(msg)) throw friendly("claude", 400, msg);
    delete body.thinking;
    delete body.output_config;
    res = await post();
  }
  if (!res.ok) throw friendly("claude", res.status, await errorText(res));
  for await (const ev of readSSE(res)) {
    let d;
    try { d = JSON.parse(ev.data); } catch { continue; }
    if (d.type === "content_block_delta") {
      if (d.delta?.type === "text_delta") yield { type: "text", delta: d.delta.text };
      else if (d.delta?.type === "thinking_delta") yield { type: "thinking", delta: d.delta.thinking };
    } else if (d.type === "error") {
      throw friendly("claude", d.error?.type === "overloaded_error" ? 529 : 500, d.error?.message);
    } else if (d.type === "message_delta" && d.delta?.stop_reason === "max_tokens") {
      yield { type: "note", delta: "The answer hit its length limit." };
    }
  }
}

/* ================= chats ================= */

function makeTitle(msg) {
  const line = (msg.text || "").trim().split("\n")[0];
  if (line) return line.length > 52 ? line.slice(0, 50).trimEnd() + "…" : line;
  return msg.attachments?.[0]?.name || "New chat";
}

function cleanForSave(chat) {
  return {
    ...chat,
    messages: chat.messages.map((m) => {
      const { status, live, ...rest } = m;
      return rest;
    }),
  };
}

async function saveChat(chat) {
  chat.updated = Date.now();
  try { await db.put(cleanForSave(chat)); } catch (e) { toast("Couldn't save this chat: " + e.message); }
  renderHistory();
}

function openChat(id) {
  if (state.busy) state.abort?.abort();
  state.current = state.chats.find((c) => c.id === id) || null;
  store.set("current", state.current?.id || null);
  renderHistory();
  renderThread(true);
  closeNav();
  $("#input").focus({ preventScroll: true });
}

function newChat() {
  if (state.busy) state.abort?.abort();
  state.current = null;
  store.set("current", null);
  state.pending = [];
  renderPending();
  renderHistory();
  renderThread();
  closeNav();
  $("#input").focus({ preventScroll: true });
}

async function deleteChat(id) {
  const chat = state.chats.find((c) => c.id === id);
  if (!chat || !confirm(`Delete "${chat.title}"?`)) return;
  state.chats = state.chats.filter((c) => c.id !== id);
  await db.del(id).catch(() => {});
  if (state.current?.id === id) newChat();
  else renderHistory();
}

/* ================= sending ================= */

async function send() {
  if (state.busy) { state.abort?.abort(); return; }
  const input = $("#input");
  const text = input.value.trim();
  if (!text && !state.pending.length) return;
  if (!state.current) {
    state.current = { id: uid(), title: "", created: Date.now(), updated: Date.now(), messages: [] };
    state.chats.unshift(state.current);
    store.set("current", state.current.id);
  }
  const chat = state.current;
  const msg = { role: "user", text, attachments: state.pending, time: Date.now() };
  state.pending = [];
  renderPending();
  input.value = "";
  autosize();
  chat.messages.push(msg);
  if (!chat.title) chat.title = makeTitle(msg);
  await saveChat(chat);
  renderThread(true);
  await generate(chat);
}

async function retry() {
  const chat = state.current;
  if (!chat || state.busy) return;
  const last = chat.messages[chat.messages.length - 1];
  if (last?.role === "assistant") chat.messages.pop();
  renderThread();
  await generate(chat);
}

let liveEl = null;
let paintQueued = false;

async function generate(chat) {
  const model = currentModel();
  const effort = state.settings.effort;
  const history = chat.messages.filter((m) => m.role === "user" || m.text);
  const ai = { role: "assistant", text: "", thinking: "", raw: "", model: model.key, modelName: model.name, provider: model.provider, time: Date.now(), live: true };
  chat.messages.push(ai);
  const controller = new AbortController();
  state.abort = controller;
  setBusy(true);
  renderThread(true);
  liveEl = document.querySelector(`[data-live="1"]`);

  const repaint = () => {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => {
      paintQueued = false;
      if (liveEl && state.current === chat) { paintAi(liveEl, ai, true); stickToBottom(); }
    });
  };
  const setStatus = (s) => { ai.status = s; repaint(); };

  try {
    const stream = model.provider === "local" ? localStream(model, history, effort, controller.signal, setStatus)
      : model.provider === "gemini" ? geminiStream(model, history, effort, controller.signal)
      : claudeStream(model, history, effort, controller.signal);
    for await (const ev of stream) {
      if (ev.type === "text") ai.text += ev.delta;
      else if (ev.type === "thinking") ai.thinking += ev.delta;
      else if (ev.type === "note") ai.note = ev.delta;
      else if (ev.type === "raw") {
        ai.raw += ev.delta;
        const split = splitThink(ai.raw);
        ai.thinking = split.thinking;
        ai.text = split.text;
      }
      repaint();
    }
  } catch (e) {
    if (controller.signal.aborted) ai.stopped = true;
    else {
      console.error(e);
      const text = String(e?.message || e);
      const gpuGone = /device (was )?lost|instance|mapAsync|out of memory|OOM/i.test(text);
      ai.error = e instanceof UserError ? e.message
        : e instanceof TypeError && /fetch/i.test(text) ? `Couldn't reach ${PROVIDERS[model.provider].short}. Check your internet connection.`
        : model.provider === "local" && gpuGone ? "Your device ran out of graphics memory. Pick a smaller model, like Llama 3.2 1B, or close other tabs and try again."
        : model.provider === "local" ? `The on-device AI stopped: ${text}. A smaller model may work better on this device.`
        : text;
      ai.errorAction = e instanceof UserError ? e.action : model.provider === "local" ? "picker" : undefined;
    }
  } finally {
    if (controller.signal.aborted) ai.stopped = true;
    delete ai.live;
    delete ai.status;
    delete ai.raw;
    if (!ai.text && !ai.error && ai.stopped) ai.note = "Stopped.";
    state.abort = null;
    setBusy(false);
    if (state.current === chat && liveEl) paintAi(liveEl, ai, false, true);
    liveEl?.removeAttribute("data-live");
    liveEl = null;
    await saveChat(chat);
  }
}

function splitThink(raw) {
  const m = raw.match(/^\s*<think>([\s\S]*?)(<\/think>|$)/);
  if (!m) return { thinking: "", text: raw };
  return { thinking: m[1].trim(), text: m[2] ? raw.slice(m[0].length).trimStart() : "" };
}

function setBusy(b) {
  state.busy = b;
  const btn = $("#sendBtn");
  btn.classList.toggle("busy", b);
  btn.setAttribute("aria-label", b ? "Stop" : "Send");
  updateSendState();
}

function updateSendState() {
  $("#sendBtn").disabled = !state.busy && !$("#input").value.trim() && !state.pending.length;
}

/* ================= rendering ================= */

marked.setOptions({ gfm: true, breaks: true });
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") { node.setAttribute("target", "_blank"); node.setAttribute("rel", "noopener noreferrer"); }
});

function md(text) {
  return DOMPurify.sanitize(marked.parse(text || ""));
}

const ICON = {
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  retry: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  pdf: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
};

function renderThread(scrollEnd) {
  const inner = $("#threadInner");
  const chat = state.current;
  if (!chat || !chat.messages.length) {
    inner.innerHTML = welcomeHTML();
    return;
  }
  inner.innerHTML = "";
  const lastIdx = chat.messages.length - 1;
  chat.messages.forEach((m, i) => {
    if (m.role === "user") inner.appendChild(userEl(m));
    else {
      const el = aiEl();
      if (m.live) el.dataset.live = "1";
      paintAi(el, m, !!m.live, i === lastIdx);
      inner.appendChild(el);
    }
  });
  if (scrollEnd) requestAnimationFrame(() => { const t = $("#thread"); t.scrollTop = t.scrollHeight; stick = true; });
}

function userEl(m) {
  const el = document.createElement("div");
  el.className = "msg msg-user";
  let atts = "";
  if (m.attachments?.length) {
    atts = '<div class="atts">' + m.attachments.map((a) => a.kind === "pdf"
      ? `<div class="att-pdf">${ICON.pdf}<span>${esc(a.name)}</span></div>`
      : `<img class="att-img" alt="${esc(a.name)}" src="data:${esc(a.mime)};base64,${a.data}">`).join("") + "</div>";
  }
  el.innerHTML = `${atts}${m.text ? `<div class="bubble">${esc(m.text)}</div>` : ""}
    ${m.text ? `<div class="msg-actions"><button type="button" data-copy>${ICON.copy}Copy</button></div>` : ""}`;
  el.querySelector("[data-copy]")?.addEventListener("click", () => copyText(m.text));
  return el;
}

function aiEl() {
  const el = document.createElement("div");
  el.className = "msg msg-ai";
  el.innerHTML = `<div class="who"><span class="dot"></span><span class="who-name"></span></div>
    <details class="thinking" hidden><summary><span></span></summary><div class="think-text"></div></details>
    <div class="status" hidden><span class="status-text"></span><div class="progress"><span></span></div></div>
    <div class="body"></div>
    <div class="err" hidden></div>
    <div class="msg-actions" hidden></div>`;
  return el;
}

function paintAi(el, m, live, isLast) {
  el.querySelector(".dot").dataset.p = m.provider;
  el.querySelector(".who-name").textContent = m.modelName || "";

  const th = el.querySelector(".thinking");
  th.hidden = !m.thinking;
  if (m.thinking) {
    const thinkingNow = live && !m.text;
    th.classList.toggle("live", thinkingNow);
    th.querySelector("summary span").textContent = thinkingNow ? "Thinking…" : "Thought process";
    const tt = th.querySelector(".think-text");
    if (th.open || !live) tt.textContent = m.thinking;
  }

  const st = el.querySelector(".status");
  st.hidden = !m.status;
  if (m.status) {
    st.querySelector(".status-text").textContent = m.status.text;
    const bar = st.querySelector(".progress");
    bar.hidden = !m.status.progress && m.status.progress !== 0;
    bar.querySelector("span").style.width = Math.round((m.status.progress || 0) * 100) + "%";
  }

  const body = el.querySelector(".body");
  let html = md(m.text);
  if (live && !m.status && !(m.thinking && !m.text)) {
    const caret = '<span class="caret" aria-hidden="true"></span>';
    html = /<\/p>\s*$/.test(html) ? html.replace(/<\/p>\s*$/, caret + "</p>") : html + caret;
  }
  if (!live && m.note) html += `<p class="status">${esc(m.note)}</p>`;
  body.innerHTML = html;
  if (!live) addCodeButtons(body);

  const err = el.querySelector(".err");
  err.hidden = !m.error;
  if (m.error) {
    err.innerHTML = esc(m.error);
    const action = m.errorAction === "settings" ? "Open settings" : m.errorAction === "picker" ? "Choose another model" : null;
    if (action) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "ghost"; b.textContent = action;
      b.style.display = "block";
      b.addEventListener("click", () => (m.errorAction === "settings" ? openSettings() : openPicker()));
      err.appendChild(b);
    }
  }

  const actions = el.querySelector(".msg-actions");
  actions.hidden = live;
  if (!live) {
    actions.innerHTML = "";
    if (m.text) {
      const c = document.createElement("button");
      c.type = "button"; c.innerHTML = ICON.copy + "Copy";
      c.addEventListener("click", () => copyText(m.text));
      actions.appendChild(c);
    }
    const lastNow = isLast ?? (state.current?.messages.at(-1) === m);
    if (lastNow) {
      const r = document.createElement("button");
      r.type = "button"; r.innerHTML = ICON.retry + "Try again";
      r.title = "Answer again with the model that's selected now";
      r.addEventListener("click", retry);
      actions.appendChild(r);
    }
    actions.hidden = !actions.children.length;
  }
}

function addCodeButtons(root) {
  root.querySelectorAll("pre").forEach((pre) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "copy-code"; b.textContent = "Copy";
    b.addEventListener("click", () => copyText(pre.querySelector("code")?.innerText ?? pre.innerText));
    pre.appendChild(b);
  });
}

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast("Copied"); }
  catch { toast("Couldn't copy. Select the text and copy it by hand."); }
}

function welcomeHTML() {
  const cur = state.settings.model.split(":")[0];
  const stop = (p, title, text, facts, btn) => `
    <div class="stop${cur === p ? " chosen" : ""}" data-p="${p}">
      <h2>${title}</h2>
      <p>${text}</p>
      <p class="facts">${facts}</p>
      <button type="button" data-use="${p}">${cur === p ? "Selected" : btn}</button>
    </div>`;
  const localFacts = state.gpu.checked && !state.gpu.ok ? "Not available in this browser" : "Free. No limits. Private.";
  return `<div class="welcome">
    <h1>Where should the thinking happen?</h1>
    <p>Pick where your messages go. You can switch any time from the model menu at the top.</p>
    <div class="track-ends" aria-hidden="true"><span>Private and free</span><span>Smarter, in the cloud</span></div>
    <div class="track">
      ${stop("local", "On this device", "The AI runs inside this browser tab. It downloads once and then works even offline. It is less smart than the others.", localFacts, "Use this device")}
      ${stop("gemini", "Gemini", "Google's AI. Much smarter, reads pictures and PDFs well. Needs a free key.", "Free with daily limits", state.settings.geminiKey ? "Use Gemini" : "Add a free key")}
      ${stop("claude", "Claude", "Anthropic's AI. The strongest choice for writing, code and hard questions.", "Paid per message, needs an API key", state.settings.claudeKey ? "Use Claude" : "Add a key")}
    </div>
  </div>`;
}

function renderHistory() {
  const nav = $("#history");
  const chats = [...state.chats].sort((a, b) => b.updated - a.updated);
  if (!chats.length) { nav.innerHTML = '<p class="history-empty">Your chats will show up here.</p>'; return; }
  const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
  const t0 = startToday.getTime();
  const group = (c) => (c.updated >= t0 ? "Today" : c.updated >= t0 - 6 * 864e5 ? "This week" : "Older");
  let last = "";
  nav.innerHTML = "";
  for (const c of chats) {
    const g = group(c);
    if (g !== last) {
      const h = document.createElement("p");
      h.className = "history-day"; h.textContent = g;
      nav.appendChild(h);
      last = g;
    }
    const row = document.createElement("div");
    row.className = "chat-link" + (state.current?.id === c.id ? " active" : "");
    row.innerHTML = `<button type="button" class="open" title="${esc(c.title)}">${esc(c.title || "New chat")}</button>
      <button type="button" class="del" aria-label="Delete ${esc(c.title)}">${ICON.trash}</button>`;
    row.querySelector(".open").addEventListener("click", () => openChat(c.id));
    row.querySelector(".del").addEventListener("click", () => deleteChat(c.id));
    nav.appendChild(row);
  }
}

/* ================= model picker ================= */

function paintPicker() {
  const m = currentModel();
  $("#pickerDot").dataset.p = m.provider;
  $("#pickerLabel").textContent = m.name;
  if (!$("#pickerPop").hidden) buildPickerList();
}

function buildPickerList() {
  const pop = $("#pickerPop");
  const sel = state.settings.model;
  const item = (key, name, meta, sub) => `<button type="button" class="pop-item" role="option" data-key="${esc(key)}" aria-selected="${key === sel}">
      <span>${esc(name)}${sub ? `<em>${esc(sub)}</em>` : ""}</span>${meta ? `<small>${esc(meta)}</small>` : ""}</button>`;

  let localItems;
  if (!state.gpu.ok && state.gpu.checked) {
    localItems = `<p class="pop-note">This browser can't run AI on your device. Use Chrome or Edge on a computer with a graphics card.</p>`;
  } else if (state.settings.showAllLocal) {
    if (!state.allLocal) {
      localItems = `<p class="pop-note">Loading the full list…</p>`;
      getWebLLM().then((w) => {
        state.allLocal = w.prebuiltAppConfig.model_list
          .filter((x) => x.model_type !== 1 && !/q4f32_1|q0f32/.test(x.model_id))
          .map((x) => ({ id: x.model_id, mb: x.vram_required_MB }));
        if (!pop.hidden) buildPickerList();
      }).catch(() => { state.allLocal = []; });
    } else {
      const list = state.allLocal.length ? state.allLocal : LOCAL_PICKS;
      localItems = list.map((x) => item("local:" + x.id, localName(x.id), state.downloaded.has(resolveLocalId(x.id)) ? "Downloaded" : gb(x.mb))).join("");
    }
  } else {
    localItems = LOCAL_PICKS.map((x) => item("local:" + x.id, x.name,
      state.downloaded.has(resolveLocalId(x.id)) ? "Downloaded" : gb(x.mb), x.note)).join("");
  }

  const keyBtn = (p, label) => `<button type="button" class="pop-action" data-settings="${p}">${label}</button>`;
  pop.innerHTML = `
    <div class="pop-group">
      <div class="pop-head"><span class="dot" data-p="local"></span>On this device</div>
      <p class="pop-sub">Free, private, no limits. Downloads once. Less smart.</p>
      ${localItems}
    </div>
    <div class="pop-group">
      <div class="pop-head"><span class="dot" data-p="gemini"></span>Gemini</div>
      <p class="pop-sub">Free with daily limits. Smart, sees pictures and PDFs.</p>
      ${state.settings.geminiKey ? "" : keyBtn("gemini", "Add a free Gemini key")}
      ${geminiList().map((x) => item("gemini:" + x.id, x.name)).join("")}
    </div>
    <div class="pop-group">
      <div class="pop-head"><span class="dot" data-p="claude"></span>Claude</div>
      <p class="pop-sub">The strongest. Paid per message with an API key.</p>
      ${state.settings.claudeKey ? "" : keyBtn("claude", "Add a Claude key")}
      ${claudeList().map((x) => item("claude:" + x.id, x.name)).join("")}
    </div>`;
  pop.querySelectorAll(".pop-item").forEach((b) => b.addEventListener("click", () => { chooseModel(b.dataset.key); closePicker(); }));
  pop.querySelectorAll("[data-settings]").forEach((b) => b.addEventListener("click", () => { closePicker(); openSettings(b.dataset.settings); }));
}

function openPicker() {
  const pop = $("#pickerPop");
  buildPickerList();
  pop.hidden = false;
  $("#pickerBtn").setAttribute("aria-expanded", "true");
  (pop.querySelector('[aria-selected="true"]') || pop.querySelector("button"))?.focus({ preventScroll: true });
  pop.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function closePicker() {
  $("#pickerPop").hidden = true;
  $("#pickerBtn").setAttribute("aria-expanded", "false");
}

function paintEffort() {
  const m = currentModel();
  const sel = $("#effort");
  sel.value = state.settings.effort;
  const localNoEffort = m.provider === "local" && !/^(Qwen3-|MiniCPM5)/.test(m.id);
  sel.disabled = localNoEffort;
  sel.parentElement.title = localNoEffort
    ? "This on-device model has no effort setting. Qwen 3 4B does."
    : "How hard the AI thinks before it answers. Higher is slower but smarter.";
}

/* ================= attachments ================= */

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

async function prepImage(file) {
  const MAX = 1568;
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { bmp = null; }
  const big = bmp && Math.max(bmp.width, bmp.height) > MAX;
  if (!bmp || (!big && file.size < 3.5e6)) return { mime: file.type, data: await fileToBase64(file) };
  const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return { mime: "image/jpeg", data: c.toDataURL("image/jpeg", 0.88).split(",")[1] };
}

async function addFiles(files) {
  for (const f of files) {
    if (state.pending.length >= 10) { toast("You can add up to 10 files to one message."); break; }
    try {
      if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) {
        if (f.size > 20 * 1024 * 1024) { toast(`"${f.name}" is too big. PDFs must be under 20 MB.`); continue; }
        state.pending.push({ kind: "pdf", name: f.name, mime: "application/pdf", data: await fileToBase64(f) });
      } else if (/^image\/(png|jpeg|webp|gif)$/.test(f.type)) {
        const img = await prepImage(f);
        state.pending.push({ kind: "image", name: f.name || "picture", ...img });
      } else {
        toast(`"${f.name}" can't be added. Use PNG, JPG, WebP or GIF pictures, or PDFs.`);
      }
    } catch (e) {
      toast(`Couldn't read "${f.name}".`);
    }
  }
  renderPending();
}

// Takes one picture of a tab the user picks. Nothing is recorded after that.
async function shareTab() {
  if (!navigator.mediaDevices?.getDisplayMedia) { toast("This browser can't share tabs. Use Chrome or Edge on a computer."); return; }
  if (state.pending.length >= 10) { toast("You can add up to 10 files to one message."); return; }
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: "browser" }, audio: false,
      selfBrowserSurface: "exclude", surfaceSwitching: "exclude", preferCurrentTab: false,
    });
  } catch (e) {
    if (e.name !== "NotAllowedError" && e.name !== "AbortError") toast("Couldn't share the tab: " + e.message);
    return;
  }
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    await new Promise((r) => (video.requestVideoFrameCallback ? video.requestVideoFrameCallback(() => r()) : setTimeout(r, 300)));
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) throw new Error("the picture was empty");
    const scale = Math.min(1, 1568 / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.round(w * scale);
    c.height = Math.round(h * scale);
    c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
    state.pending.push({ kind: "image", name: "Tab picture", mime: "image/jpeg", data: c.toDataURL("image/jpeg", 0.85).split(",")[1] });
    renderPending();
    toast("Tab picture added. Ask your question and send.");
    $("#input").focus();
  } catch (e) {
    toast("Couldn't take a picture of the tab: " + e.message);
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}

function renderPending() {
  const box = $("#pending");
  box.hidden = !state.pending.length;
  box.innerHTML = "";
  state.pending.forEach((a, i) => {
    const chip = document.createElement("div");
    chip.className = "chip";
    chip.innerHTML = (a.kind === "pdf" ? `<span class="pdf-ico">${ICON.pdf}</span>` : `<img alt="" src="data:${esc(a.mime)};base64,${a.data}">`)
      + `<span>${esc(a.name)}</span><button type="button" aria-label="Remove ${esc(a.name)}">${ICON.x}</button>`;
    chip.querySelector("button").addEventListener("click", () => { state.pending.splice(i, 1); renderPending(); });
    box.appendChild(chip);
  });
  paintComposerNote();
  updateSendState();
}

function paintComposerNote() {
  const note = $("#composerNote");
  const m = currentModel();
  let text = "";
  if (m.provider === "local") {
    const hasImg = state.pending.some((a) => a.kind === "image");
    const hasPdf = state.pending.some((a) => a.kind === "pdf");
    if (hasImg && !m.vision) text = "This on-device model can't see pictures. Pick Phi 3.5 Vision, Gemini or Claude.";
    else if (hasPdf) text = "On this device, only the text of the PDF is read, and long PDFs get cut short.";
  }
  note.textContent = text;
  note.hidden = !text;
}

/* ================= settings dialog ================= */

function openSettings(focus) {
  const d = $("#settings");
  $("#geminiKey").value = state.settings.geminiKey;
  $("#claudeKey").value = state.settings.claudeKey;
  $("#systemPrompt").value = state.settings.system;
  $("#showAllLocal").checked = state.settings.showAllLocal;
  closeNav();
  d.showModal();
  if (focus === "gemini") $("#geminiKey").focus();
  if (focus === "claude") $("#claudeKey").focus();
}

function saveSettingsFromDialog() {
  const before = { g: state.settings.geminiKey, c: state.settings.claudeKey };
  state.settings.geminiKey = $("#geminiKey").value.trim();
  state.settings.claudeKey = $("#claudeKey").value.trim();
  state.settings.system = $("#systemPrompt").value.trim();
  state.settings.showAllLocal = $("#showAllLocal").checked;
  if (!before.g && state.settings.geminiKey && !state.settings.model.startsWith("gemini") && !state.current?.messages.length && !state.gpu.ok) {
    state.settings.model = defaultModelKey("gemini");
  }
  saveSettings();
  if (state.settings.geminiKey && state.settings.geminiKey !== before.g) refreshGemini();
  if (state.settings.claudeKey && state.settings.claudeKey !== before.c) refreshClaude();
  paintPicker();
  paintEffort();
  if (!state.current?.messages.length) renderThread();
  toast("Settings saved");
}

async function clearDownloadedModels() {
  if (!confirm("Delete every downloaded on-device model? They will download again next time you use them.")) return;
  await resetLocalEngine();
  let n = 0;
  try {
    for (const k of await caches.keys()) {
      if (/webllm|mlc/i.test(k)) { await caches.delete(k); n++; }
    }
  } catch { /* Cache API blocked */ }
  state.downloaded.clear();
  store.set("downloaded", []);
  toast(n ? "Downloaded models deleted" : "There were no downloaded models");
}

async function deleteAllChats() {
  if (!confirm("Delete all chats? This can't be undone.")) return;
  if (state.busy) state.abort?.abort();
  await db.clear().catch(() => {});
  state.chats = [];
  $("#settings").close();
  newChat();
  toast("All chats deleted");
}

/* ================= composer, layout ================= */

function autosize() {
  const t = $("#input");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, 220) + "px";
}

let stick = true;
function stickToBottom() {
  if (!stick) return;
  const t = $("#thread");
  t.scrollTop = t.scrollHeight;
}

function openNav() { $("#app").classList.add("nav-open"); $("#scrim").hidden = false; $("#menuBtn").setAttribute("aria-expanded", "true"); }
function closeNav() { $("#app").classList.remove("nav-open"); $("#scrim").hidden = true; $("#menuBtn").setAttribute("aria-expanded", "false"); }

function wire() {
  $("#composer").addEventListener("submit", (e) => { e.preventDefault(); send(); });
  const input = $("#input");
  const touch = matchMedia("(pointer: coarse)").matches;
  input.addEventListener("input", () => { autosize(); updateSendState(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !touch) { e.preventDefault(); send(); }
  });
  input.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  $("#fileInput").addEventListener("change", (e) => { addFiles([...e.target.files]); e.target.value = ""; });
  if (navigator.mediaDevices?.getDisplayMedia && !touch) $("#shareTab").hidden = false;
  $("#shareTab").addEventListener("click", shareTab);

  const zone = $("#dropZone");
  const main = document.querySelector(".main");
  main.addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); zone.classList.add("drag"); } });
  main.addEventListener("dragleave", (e) => { if (!main.contains(e.relatedTarget)) zone.classList.remove("drag"); });
  main.addEventListener("drop", (e) => { e.preventDefault(); zone.classList.remove("drag"); addFiles([...e.dataTransfer.files]); });

  $("#thread").addEventListener("scroll", () => {
    const t = $("#thread");
    stick = t.scrollHeight - t.scrollTop - t.clientHeight < 90;
  });

  $("#threadInner").addEventListener("click", (e) => {
    const use = e.target.closest("[data-use]");
    if (!use) return;
    const p = use.dataset.use;
    if (p === "gemini" && !state.settings.geminiKey) { chooseModel(defaultModelKey("gemini")); openSettings("gemini"); return; }
    if (p === "claude" && !state.settings.claudeKey) { chooseModel(defaultModelKey("claude")); openSettings("claude"); return; }
    if (p === "local" && state.gpu.checked && !state.gpu.ok) { toast("This browser can't run AI on your device."); return; }
    chooseModel(state.settings.model.startsWith(p + ":") ? state.settings.model : defaultModelKey(p));
    input.focus();
  });
  $("#threadInner").addEventListener("toggle", (e) => {
    const d = e.target;
    if (d.classList?.contains("thinking") && d.open) {
      const msgEl = d.closest(".msg-ai");
      const idx = [...$("#threadInner").children].indexOf(msgEl);
      const m = state.current?.messages[idx];
      if (m) d.querySelector(".think-text").textContent = m.thinking;
    }
  }, true);

  $("#pickerBtn").addEventListener("click", () => ($("#pickerPop").hidden ? openPicker() : closePicker()));
  document.addEventListener("click", (e) => { if (!e.target.closest("#picker")) closePicker(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#pickerPop").hidden) { closePicker(); $("#pickerBtn").focus(); }
  });
  $("#effort").addEventListener("change", (e) => { state.settings.effort = e.target.value; saveSettings(); });

  $("#newChat").addEventListener("click", newChat);
  $("#menuBtn").addEventListener("click", () => ($("#app").classList.contains("nav-open") ? closeNav() : openNav()));
  $("#scrim").addEventListener("click", closeNav);

  $("#openSettings").addEventListener("click", () => openSettings());
  $("#closeSettings").addEventListener("click", () => $("#settings").close());
  $("#settingsForm").addEventListener("submit", (e) => {
    if (e.submitter?.value === "save") saveSettingsFromDialog();
  });
  document.querySelectorAll(".show-key").forEach((b) => b.addEventListener("click", () => {
    const inp = document.getElementById(b.dataset.for);
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    b.textContent = show ? "Hide" : "Show";
  }));
  $("#clearModels").addEventListener("click", clearDownloadedModels);
  $("#deleteAll").addEventListener("click", deleteAllChats);
}

/* ================= password lock ================= */

// Only a fingerprint (SHA-256 hash) of the password is stored here, so the
// password itself can't be read from this public code.
const LOCK_SALT = "lumen-lock:";
const LOCK_HASH = "318205ba7a7d195519cf4cd36c575dc2934fe6d0d606383dfdcd991cc8a2b8b5";

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function unlock() {
  return new Promise((resolve) => {
    let saved = null;
    try { saved = sessionStorage.getItem("lumen.unlocked"); } catch { /* blocked */ }
    if (saved === LOCK_HASH) { document.body.classList.remove("locked"); resolve(); return; }
    const form = $("#lockForm");
    const input = $("#lockInput");
    const error = $("#lockError");
    input.focus();
    input.addEventListener("input", () => { error.textContent = ""; input.classList.remove("wrong"); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const hash = await sha256(LOCK_SALT + input.value);
      if (hash === LOCK_HASH) {
        try { sessionStorage.setItem("lumen.unlocked", LOCK_HASH); } catch { /* blocked */ }
        document.body.classList.remove("locked");
        input.value = "";
        resolve();
      } else {
        error.textContent = "Wrong password. Try again.";
        input.classList.remove("wrong");
        void input.offsetWidth; // restart the shake
        input.classList.add("wrong");
        input.select();
      }
    });
  });
}

/* ================= start ================= */

async function start() {
  await unlock();
  wire();
  await checkGPU();
  try {
    state.chats = (await db.all()) || [];
  } catch {
    state.chats = [];
    toast("This browser is blocking storage, so chats won't be saved.");
  }
  // A chat that was cut off by closing the page.
  for (const c of state.chats) {
    const last = c.messages.at(-1);
    if (last?.live) { delete last.live; last.stopped = true; if (!last.text) last.note = "Stopped."; }
  }
  const cur = store.get("current", null);
  state.current = state.chats.find((c) => c.id === cur) || null;
  paintPicker();
  paintEffort();
  renderHistory();
  renderThread(true);
  updateSendState();
  refreshGemini();
  refreshClaude();
}

start();
