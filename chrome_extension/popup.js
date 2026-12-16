import { isId } from "./core.mjs";

const elements = Object.fromEntries([...document.querySelectorAll("[id]")].map((element) => [element.id, element]));
let tabId;
let state = { ready: false };
let review = null;
let sending = false;
let preparingCreate = false;
let refreshing = false;
let activeKind = "create";
let displayedResult = null;
let nameLoading = false;

async function generateRandomName() {
  if (nameLoading || sending || state.pending) return;
  cancelReview();
  nameLoading = true;
  elements["name-status"].textContent = "Loading random name...";
  render();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  const previousName = elements["page-name"].value;
  try {
    const response = await fetch("https://randomuser.me/api/?inc=name", { signal: controller.signal });
    if (!response.ok) throw new Error("Name request failed.");
    const { results } = await response.json();
    const name = results?.[0]?.name;
    const first = name?.first?.trim();
    const last = name?.last?.trim();
    const pageName = `${first} ${last}`;
    if (!first || !last || pageName.length > 100 || /[\u0000-\u001f\u007f]/.test(pageName)) {
      throw new Error("Invalid name response.");
    }
    if (elements["page-name"].value === previousName) elements["page-name"].value = pageName;
    elements["name-status"].textContent = "Name from randomuser.me";
  } catch {
    elements["name-status"].textContent = "Could not load a name. Try again.";
  } finally {
    clearTimeout(timeout);
    nameLoading = false;
    render();
  }
}

async function message(action, extra = {}) {
  const response = await chrome.runtime.sendMessage({ action, tabId, ...extra });
  if (!response?.ok) throw new Error(response?.error || "Extension unavailable. Reload the extension, then refresh Facebook.");
  return response.value;
}

function cancelReview() {
  review = null;
  elements.confirmation.hidden = true;
}

function showResult(result) {
  elements.result.hidden = false;
  elements.result.dataset.status = result.status;
  elements["result-title"].textContent = {
    success: "Reported success", error: "Action needs attention", unknown: "Outcome unknown",
    pending: "Request in progress",
  }[result.status] || "Action result";
  elements["result-message"].textContent = result.message;
  elements["result-details"].textContent = result.errorDetails
    || (result.responseKeys?.length
      ? `Unrecognized response fields: ${result.responseKeys.join(", ")}`
      : result.pageId ? `Returned Page ID: ${result.pageId}` : "");
  const link = elements["page-link"];
  link.hidden = !isId(result.pageId);
  if (!link.hidden) link.href = `https://www.facebook.com/profile.php?id=${result.pageId}`;
  else link.removeAttribute("href");
  elements["create-response"].hidden = typeof result.responseText !== "string";
  elements["create-response-text"].textContent = result.responseText || "";
}

function render() {
  elements.actor.textContent = state.actorId || "not captured";
  const pending = sending || state.pending;
  elements["capture-status"].textContent = pending ? "Request pending"
    : state.supported === false ? "Open Facebook first"
      : state.ready ? "Facebook session ready" : "Facebook session unavailable";
  elements["capture-hint"].textContent = pending
    ? "Do not send again. Closing this popup does not cancel the request."
    : state.ready
      ? "Actor ID is observed, not a verified account type. Check your active profile in Facebook."
      : "Open or reload Facebook. Create Page remains available; missing session fields show an error after you click.";
  elements["template-status"].textContent = state.templates
    ? `Templates: create ${state.templates.create}; invite ${state.templates.invite}.` : "";
  const capture = state.capture;
  elements["start-capture"].disabled = state.supported !== true || Boolean(capture?.active);
  elements["stop-capture"].disabled = !capture?.active;
  elements["show-capture"].disabled = !capture?.count;
  elements["network-capture-status"].textContent = capture?.active
    ? `Recording ${capture.count} Facebook requests. Send the invite in Facebook, then return and stop capture.`
    : capture?.count
      ? `${capture.count} Facebook requests captured${capture.truncated ? " (limit reached)" : ""}.`
      : "";
  elements["create-page"].disabled = pending || preparingCreate;
  elements["randomize-name"].disabled = Boolean(pending || preparingCreate || nameLoading);
  elements["review-invite"].disabled = !state.ready || pending || preparingCreate;
  elements.reset.disabled = sending || preparingCreate || state.supported === false || state.canReset === false;
  elements.send.disabled = !review || !state.ready || pending || preparingCreate;
  elements.cancel.disabled = sending;
  for (const input of document.querySelectorAll("input")) input.disabled = Boolean(pending || preparingCreate);
  if (review && (!state.ready || review.contextId !== state.contextId || review.documentId !== state.documentId
      || review.actorId !== state.actorId)) cancelReview();
}

async function refresh() {
  if (!Number.isInteger(tabId) || refreshing) return;
  refreshing = true;
  try {
    state = await message("state");
    const pageIdInput = elements["page-id"];
    if (!pageIdInput.value && state.actorId) pageIdInput.value = state.actorId;
    if (state.lastResult && state.lastResult.finishedAt !== displayedResult) {
      displayedResult = state.lastResult.finishedAt;
      showResult(state.lastResult);
    }
  } catch (error) {
    state = { ready: false };
    showResult({ status: "error", message: error.message });
  } finally {
    refreshing = false;
    render();
  }
}

function selectTab(kind) {
  activeKind = kind;
  cancelReview();
  elements["create-form"].hidden = kind !== "create";
  elements["invite-form"].hidden = kind !== "invite";
  elements["tab-create"].setAttribute("aria-pressed", String(kind === "create"));
  elements["tab-invite"].setAttribute("aria-pressed", String(kind === "invite"));
  render();
}

async function executeCommand(command) {
  if (sending || state.pending) return;
  sending = true;
  cancelReview();
  render();
  showResult({ status: "pending", message: "Request sent for browser execution. Do not repeat it; wait for the result." });
  try {
    showResult(await message("execute", { command }));
  } catch (error) {
    showResult({ status: "unknown", message: `${error.message} Check Facebook before retrying.` });
  } finally {
    sending = false;
    await refresh();
  }
}

async function createPage(event) {
  event.preventDefault();
  if (preparingCreate || sending || state.pending || activeKind !== "create") return;
  preparingCreate = true;
  render();
  try {
    await refresh();
    const pageName = elements["page-name"].value.trim();
    if (sending || state.pending || activeKind !== "create" || !pageName) return;
    await executeCommand({
      kind: "create", contextId: state.contextId, documentId: state.documentId,
      actorId: state.actorId, confirmed: true, pageName,
    });
  } finally {
    preparingCreate = false;
    render();
  }
}

async function prepareInvite(event) {
  event.preventDefault();
  cancelReview();
  await refresh();
  if (!state.ready || sending || state.pending || activeKind !== "invite") return;
  const command = {
    kind: "invite", contextId: state.contextId, documentId: state.documentId,
    actorId: state.actorId, confirmed: true,
  };
  command.pageId = elements["page-id"].value.trim();
  command.recipientId = elements["recipient-id"].value.trim();
  if (!isId(command.pageId) || command.pageId !== state.actorId) {
    showResult({ status: "error", message: "Page ID must match the observed actor. Switch into the intended Page and capture a fresh request." });
    return;
  }
  if (!isId(command.recipientId) || command.recipientId === command.pageId) {
    showResult({ status: "error", message: "Enter another account's numeric Facebook web user ID." });
    return;
  }
  elements["confirmation-title"].textContent = "Invite with full control?";
  elements["confirmation-details"].textContent = `Page ID: ${command.pageId}. Recipient web user ID: ${command.recipientId}. Access: FULL CONTROL.`;
  elements["confirmation-warning"].textContent = "This attempts to grant full control, including Page access and settings management. Confirm the recipient's identity and intended Page. The recipient must accept separately.";
  review = Object.freeze(command);
  elements.confirmation.hidden = false;
  render();
  elements.confirmation.scrollIntoView({ block: "nearest" });
  elements.send.focus();
}

elements["tab-create"].addEventListener("click", () => selectTab("create"));
elements["tab-invite"].addEventListener("click", () => selectTab("invite"));
elements["randomize-name"].addEventListener("click", () => { void generateRandomName(); });
elements["start-capture"].addEventListener("click", async () => {
  try {
    state.capture = await message("startCapture");
    elements["network-capture-output"].hidden = true;
    elements["network-capture-output"].value = "";
    render();
  } catch (error) {
    showResult({ status: "error", message: error.message });
  }
});
elements["stop-capture"].addEventListener("click", async () => {
  try {
    state.capture = await message("stopCapture");
    render();
  } catch (error) {
    showResult({ status: "error", message: error.message });
  }
});
elements["show-capture"].addEventListener("click", async () => {
  try {
    const report = await message("getCapture");
    elements["network-capture-output"].value = JSON.stringify(report, null, 2);
    elements["network-capture-output"].hidden = false;
  } catch (error) {
    showResult({ status: "error", message: error.message });
  }
});
elements["create-form"].addEventListener("submit", (event) => { void createPage(event); });
elements["invite-form"].addEventListener("submit", (event) => { void prepareInvite(event); });
elements.cancel.addEventListener("click", () => { cancelReview(); render(); });
for (const input of document.querySelectorAll("input")) {
  input.addEventListener("input", () => { cancelReview(); render(); });
}

elements.send.addEventListener("click", () => {
  if (!review || sending) return;
  void executeCommand(review);
});

elements.reset.addEventListener("click", async () => {
  if (!window.confirm("Clear captured session fields and results? Reset cannot cancel a submitted request. Check Facebook before sending again.")) return;
  cancelReview();
  try {
    state = await message("reset");
    displayedResult = null;
    elements.result.hidden = true;
    elements["page-id"].value = "";
    elements["recipient-id"].value = "";
  } catch (error) {
    showResult({ status: "error", message: error.message });
  }
  render();
});

async function initialize() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!Number.isInteger(tab?.id)) throw new Error("No active browser tab found.");
    tabId = tab.id;
    await refresh();
    void generateRandomName();
    setInterval(() => { void refresh(); }, 1500);
  } catch (error) {
    showResult({ status: "error", message: error.message });
  }
}

void initialize();
