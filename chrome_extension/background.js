import {
  GRAPHQL_URL, MAX_BODY_BYTES, buildRequest, contextReady, decodeRequestBody, extractSession,
  extractTemplate, interpretResponse, isFacebookUrl, publicState,
} from "./core.mjs";

const queues = new Map();
const storageReady = chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
const CAPTURE_LIMIT = 200;
const CAPTURE_AGE_MS = 10 * 60 * 1000;

function stateKey(tabId) {
  return `tab:${tabId}`;
}

function captureKey(tabId) {
  return `capture:${tabId}`;
}

async function load(tabId) {
  await storageReady;
  return (await chrome.storage.session.get(stateKey(tabId)))[stateKey(tabId)] || null;
}

async function save(tabId, state) {
  await storageReady;
  await chrome.storage.session.set({ [stateKey(tabId)]: state });
}

async function loadCapture(tabId) {
  await storageReady;
  return (await chrome.storage.session.get(captureKey(tabId)))[captureKey(tabId)] || null;
}

async function saveCapture(tabId, capture) {
  await storageReady;
  await chrome.storage.session.set({ [captureKey(tabId)]: capture });
}

function captureSummary(capture) {
  return {
    active: Boolean(capture?.active && Date.now() - capture.startedAt < CAPTURE_AGE_MS),
    count: capture?.entries.length || 0,
    truncated: Boolean(capture?.truncated),
  };
}

function safeLabel(value, limit = 120) {
  return typeof value === "string" && value.length <= limit
    && /^[a-zA-Z0-9_.]+$/.test(value) ? value : null;
}

function safePath(pathname) {
  return pathname.split("/").slice(0, 12).map((segment) => {
    if (/^\d+$/.test(segment)) return "<id>";
    return /^[a-zA-Z0-9_.-]{0,80}$/.test(segment) ? segment : "<segment>";
  }).join("/");
}

function variableShape(value, depth = 0) {
  if (depth >= 8) return "<nested>";
  if (Array.isArray(value)) return value.slice(0, 20).map((entry) => variableShape(entry, depth + 1));
  if (value && typeof value === "object") {
    const result = Object.create(null);
    for (const [key, entry] of Object.entries(value).slice(0, 40)) {
      if (/^[a-zA-Z_][a-zA-Z0-9_]{0,79}$/.test(key)) result[key] = variableShape(entry, depth + 1);
    }
    return result;
  }
  if (typeof value === "string") return "<string>";
  if (typeof value === "number") return Number.isSafeInteger(value) && Math.abs(value) < 10000 ? value : "<number>";
  return typeof value === "boolean" || value === null ? value : "<unknown>";
}

function captureRequest(details, url, fields) {
  void enqueue(details.tabId, async () => {
    const capture = await loadCapture(details.tabId);
    if (!capture?.active) return;
    if (details.timeStamp - capture.startedAt >= CAPTURE_AGE_MS || capture.entries.length >= CAPTURE_LIMIT) {
      capture.active = false;
      capture.truncated = capture.entries.length >= CAPTURE_LIMIT;
      await saveCapture(details.tabId, capture);
      return;
    }
    let variables = null;
    try {
      variables = variableShape(JSON.parse(fields?.variables || "null"));
      if (JSON.stringify(variables).length > 12000) variables = "<large>";
    } catch {
      variables = "<unparsed>";
    }
    capture.entries.push({
      requestId: details.requestId,
      atMs: Math.max(0, Math.round(details.timeStamp - capture.startedAt)),
      method: details.method,
      path: safePath(url.pathname),
      operation: safeLabel(fields?.fb_api_req_friendly_name),
      docId: typeof fields?.doc_id === "string" && /^\d{1,40}$/.test(fields.doc_id) ? fields.doc_id : null,
      route: safeLabel(fields?.__crn, 200),
      formFields: fields ? Object.keys(fields).filter((key) => safeLabel(key, 80)).slice(0, 100) : [],
      variables,
      httpStatus: null,
    });
    await saveCapture(details.tabId, capture);
  }).catch(() => {});
}

function finishCapturedRequest(details) {
  void enqueue(details.tabId, async () => {
    const capture = await loadCapture(details.tabId);
    const entry = capture?.entries.find((item) => item.requestId === details.requestId);
    if (!entry) return;
    entry.httpStatus = details.statusCode;
    await saveCapture(details.tabId, capture);
  }).catch(() => {});
}

function enqueue(tabId, task) {
  const previous = queues.get(tabId) || Promise.resolve();
  const result = previous.catch(() => {}).then(task);
  const tail = result.catch(() => {});
  queues.set(tabId, tail);
  void tail.then(() => {
    if (queues.get(tabId) === tail) queues.delete(tabId);
  });
  return result;
}

function emptyContext(previous, documentId, invalidatedAt = Date.now()) {
  return {
    documentId,
    contextId: crypto.randomUUID(),
    capturedAt: 0,
    invalidatedAt,
    session: null,
    templates: {},
    pending: previous?.pending || null,
    lastResult: previous?.lastResult || null,
  };
}

async function currentFrame(tabId) {
  return chrome.webNavigation.getFrame({ tabId, frameId: 0 });
}

chrome.webRequest.onBeforeRequest.addListener((details) => {
  if (details.tabId < 0 || details.frameId !== 0
      || details.initiator !== "https://www.facebook.com") return;
  let url;
  try {
    url = new URL(details.url);
  } catch {
    return;
  }
  if (url.origin !== "https://www.facebook.com") return;
  const fields = decodeRequestBody(details.requestBody);
  captureRequest(details, url, fields);
  if (details.method !== "POST" || url.pathname !== "/api/graphql/"
      || !fields || !details.documentId) return;
  const session = extractSession(fields);
  if (!session && !fields.av && !fields.__user) return;
  const operation = session ? extractTemplate(fields) : null;
  void enqueue(details.tabId, async () => {
    const frame = await currentFrame(details.tabId);
    if (frame?.documentId !== details.documentId || !isFacebookUrl(frame.url)) return;
    let state = await load(details.tabId);
    if (state && details.timeStamp <= state.invalidatedAt) return;
    if (!state || state.documentId !== details.documentId) {
      state = emptyContext(state, details.documentId, 0);
    }
    if (!session) {
      await save(details.tabId, emptyContext(state, details.documentId, details.timeStamp));
      return;
    }
    if (state.session && state.session.av !== session.av) {
      state = emptyContext(state, details.documentId, 0);
    }
    if (details.timeStamp < state.capturedAt) return;
    state.session = session;
    state.capturedAt = details.timeStamp;
    if (operation) state.templates[operation.kind] = operation.template;
    await save(details.tabId, state);
  }).catch(() => {});
}, { urls: ["https://www.facebook.com/*"], types: ["xmlhttprequest"] }, ["requestBody"]);

chrome.webRequest.onCompleted.addListener((details) => {
  if (details.tabId < 0 || details.frameId !== 0) return;
  finishCapturedRequest(details);
}, { urls: ["https://www.facebook.com/*"], types: ["xmlhttprequest"] });

function invalidateNavigation(details) {
  if (details.frameId !== 0) return;
  void enqueue(details.tabId, async () => {
    const frame = await currentFrame(details.tabId);
    if (!frame || frame.documentId !== details.documentId) return;
    const previous = await load(details.tabId);
    await save(details.tabId, emptyContext(previous, frame.documentId, details.timeStamp));
  }).catch(() => {});
}

chrome.webNavigation.onCommitted.addListener(invalidateNavigation);
chrome.webNavigation.onHistoryStateUpdated.addListener(invalidateNavigation);
chrome.tabs.onRemoved.addListener((tabId) => {
  void enqueue(tabId, async () => {
    await storageReady;
    await chrome.storage.session.remove([stateKey(tabId), captureKey(tabId)]);
  }).catch(() => {});
});

async function startCapture(tabId) {
  return enqueue(tabId, async () => {
    const frame = await currentFrame(tabId);
    if (!frame || !isFacebookUrl(frame.url)) throw new Error("Open https://www.facebook.com/ first.");
    const capture = { startedAt: Date.now(), active: true, truncated: false, entries: [] };
    await saveCapture(tabId, capture);
    return captureSummary(capture);
  });
}

async function stopCapture(tabId) {
  return enqueue(tabId, async () => {
    const capture = await loadCapture(tabId);
    if (!capture) return captureSummary(null);
    capture.active = false;
    await saveCapture(tabId, capture);
    return captureSummary(capture);
  });
}

async function getCapture(tabId) {
  return enqueue(tabId, async () => {
    const capture = await loadCapture(tabId);
    if (!capture) return null;
    return {
      startedAt: new Date(capture.startedAt).toISOString(),
      ...captureSummary(capture),
      entries: capture.entries.map(({ requestId, ...entry }) => entry),
    };
  });
}

async function sendInPage(request, limit, endpoint) {
  if (location.origin !== "https://www.facebook.com") return { transport: "not_sent" };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-fb-friendly-name": request.operation,
        "x-fb-lsd": request.lsd,
      },
      body: request.body,
    });
    if (!response.body) return { transport: "unknown" };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let size = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return { transport: "unknown" };
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return { transport: "received", httpStatus: response.status, text };
  } catch {
    return { transport: "unknown" };
  } finally {
    clearTimeout(timeout);
  }
}

function readSessionInPage() {
  if (location.origin !== "https://www.facebook.com") return null;
  function module(name) {
    try { return window.require?.(name); } catch { return null; }
  }
  function input(name) {
    return document.querySelector(`input[name="${name}"]`)?.value || "";
  }
  const currentUser = module("CurrentUser");
  const initialUser = module("CurrentUserInitialData");
  const actor = currentUser?.getID?.() || initialUser?.USER_ID || input("av");
  const dtsg = module("DTSGInitialData")?.token || module("DTSG")?.getToken?.() || input("fb_dtsg");
  const lsd = module("LSD")?.token || module("LSD")?.getToken?.() || input("lsd");
  const jazoest = input("jazoest") || (dtsg ? `2${[...dtsg].reduce((sum, char) => sum + char.charCodeAt(0), 0)}` : "");
  return { av: String(actor || ""), __user: String(actor || ""), fb_dtsg: dtsg, jazoest, lsd, __a: "1" };
}

async function refreshPageSession(tabId, frame, state) {
  if (state?.pending || contextReady(state)) return state;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, documentIds: [frame.documentId] },
      world: "MAIN",
      func: readSessionInPage,
    });
    const session = extractSession(results.find((entry) => entry.documentId === frame.documentId)?.result);
    if (!session) return state;
    if (state?.session?.av && state.session.av !== session.av) state = emptyContext(state, frame.documentId, 0);
    state ||= emptyContext(null, frame.documentId, 0);
    state.session = session;
    state.capturedAt = Date.now();
    await save(tabId, state);
  } catch {
    // Facebook may not expose its session modules in this document.
  }
  return state;
}

async function getState(tabId) {
  return enqueue(tabId, async () => {
    const frame = await currentFrame(tabId);
    const capture = captureSummary(await loadCapture(tabId));
    if (!frame || !isFacebookUrl(frame.url)) return { supported: false, ready: false, capture };
    let state = await load(tabId);
    if (state && state.documentId !== frame.documentId) {
      const empty = emptyContext(state, frame.documentId);
      await save(tabId, empty);
      return { supported: true, ...publicState(await refreshPageSession(tabId, frame, empty)), capture };
    }
    state = await refreshPageSession(tabId, frame, state);
    return { supported: true, ...publicState(state), capture };
  });
}

async function reset(tabId) {
  return enqueue(tabId, async () => {
    const frame = await currentFrame(tabId);
    if (!frame || !isFacebookUrl(frame.url)) throw new Error("Open https://www.facebook.com/ first.");
    const previous = await load(tabId);
    if (previous?.pending && Date.now() - previous.pending.startedAt < 90000) {
      throw new Error("Request still pending. Wait at least 90 seconds before resetting; reset cannot cancel it.");
    }
    const empty = emptyContext(null, frame.documentId);
    await save(tabId, empty);
    return { supported: true, ...publicState(empty) };
  });
}

async function execute(tabId, command) {
  const prepared = await enqueue(tabId, async () => {
    const frame = await currentFrame(tabId);
    if (!frame || !isFacebookUrl(frame.url)) throw new Error("Open https://www.facebook.com/ first.");
    const state = await load(tabId);
    if (!state || frame.documentId !== state.documentId) throw new Error("Facebook session unavailable. Reload Facebook and try again.");
    const request = buildRequest(state, command);
    const requestId = crypto.randomUUID();
    state.pending = { requestId, startedAt: Date.now() };
    state.lastResult = null;
    await save(tabId, state);
    return { requestId, request, documentId: state.documentId, actorId: state.session.av };
  });
  let response;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, documentIds: [prepared.documentId] },
      world: "MAIN",
      func: sendInPage,
      args: [prepared.request, MAX_BODY_BYTES, GRAPHQL_URL],
    });
    response = results.find((entry) => entry.documentId === prepared.documentId)?.result;
  } catch {
    response = { transport: "unknown" };
  }
  const result = {
    ...interpretResponse(response, command.kind, prepared.actorId),
    kind: command.kind,
    actorId: prepared.actorId,
    finishedAt: Date.now(),
  };
  if (command.kind === "create" && response?.transport === "received"
      && response.httpStatus >= 200 && response.httpStatus < 300) {
    result.responseText = response.text;
  }
  await enqueue(tabId, async () => {
    const state = await load(tabId);
    if (!state || state.pending?.requestId !== prepared.requestId) return;
    state.pending = null;
    state.lastResult = result;
    if (command.kind === "create") {
      state.session = null;
      state.capturedAt = 0;
      state.contextId = crypto.randomUUID();
      state.invalidatedAt = Date.now();
    }
    await save(tabId, state);
  });
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html")) return false;
  if (!message || !Number.isInteger(message.tabId) || message.tabId < 0) {
    sendResponse({ ok: false, error: "Invalid browser tab." });
    return false;
  }
  const action = message.action;
  let task;
  if (action === "state") task = getState(message.tabId);
  else if (action === "reset") task = reset(message.tabId);
  else if (action === "startCapture") task = startCapture(message.tabId);
  else if (action === "stopCapture") task = stopCapture(message.tabId);
  else if (action === "getCapture") task = getCapture(message.tabId);
  else if (action === "execute" && message.command && typeof message.command === "object") {
    task = execute(message.tabId, message.command);
  } else {
    sendResponse({ ok: false, error: "Unknown extension action." });
    return false;
  }
  void task.then((value) => sendResponse({ ok: true, value })).catch((error) => {
    const safeErrors = /^(Capture expired\.|Request already pending\.|Browser context changed\.|Explicit confirmation required\.|Unknown action\.|Enter a Page name\b|Page ID must match\b|Enter another account's\b|Open https:\/\/www\.facebook\.com\/ first\.|Facebook session unavailable\.|Request still pending\.|Document changed\.)/;
    const text = error instanceof Error && safeErrors.test(error.message)
      ? error.message : "Extension could not complete this step. If a request was pending, check Facebook before retrying.";
    sendResponse({ ok: false, error: text });
  });
  return true;
});
