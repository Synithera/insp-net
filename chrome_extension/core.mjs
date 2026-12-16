import { OPERATIONS, TEMPLATES } from "./templates.mjs";

export const GRAPHQL_URL = "https://www.facebook.com/api/graphql/";
export const MAX_AGE_MS = 10 * 60 * 1000;
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const SESSION_FIELDS = new Set([
  "av", "__user", "fb_dtsg", "jazoest", "lsd", "__a", "__aaid", "__req",
  "__hs", "dpr", "__ccg", "__rev", "__s", "__hsi", "__dyn", "__csr",
  "__comet_req", "__spin_r", "__spin_b", "__spin_t", "__hsdp", "__hblp",
  "__sjsp", "__crn",
]);

export function isFacebookUrl(value) {
  try {
    return new URL(value).origin === "https://www.facebook.com";
  } catch {
    return false;
  }
}

export function isId(value) {
  return typeof value === "string" && /^[1-9][0-9]{0,29}$/.test(value);
}

function safeText(value, limit = 65536) {
  return typeof value === "string" && value.length <= limit
    && !/[\u0000-\u001f\u007f]/.test(value);
}

export function decodeRequestBody(body) {
  if (!body || body.error) return null;
  if (body.formData) {
    const fields = Object.create(null);
    let total = 0;
    for (const [name, values] of Object.entries(body.formData)) {
      if (!Array.isArray(values) || values.length !== 1 || !safeText(values[0], MAX_BODY_BYTES)) {
        return null;
      }
      total += name.length + values[0].length;
      if (total > MAX_BODY_BYTES) return null;
      fields[name] = values[0];
    }
    return fields;
  }
  if (!Array.isArray(body.raw) || !body.raw.length) return null;
  const chunks = [];
  let length = 0;
  for (const part of body.raw) {
    if (!part.bytes || part.file) return null;
    const chunk = new Uint8Array(part.bytes);
    length += chunk.length;
    if (length > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (/%(?![0-9a-f]{2})/i.test(text)) return null;
    const fields = Object.create(null);
    for (const [name, value] of new URLSearchParams(text)) {
      if (Object.hasOwn(fields, name) || !safeText(value, MAX_BODY_BYTES)) return null;
      fields[name] = value;
    }
    return fields;
  } catch {
    return null;
  }
}

export function extractSession(fields) {
  if (!fields || !isId(fields.av) || fields.av !== fields.__user) return null;
  for (const key of ["fb_dtsg", "jazoest", "lsd"]) {
    if (!safeText(fields[key]) || !fields[key]) return null;
  }
  const session = Object.create(null);
  for (const key of SESSION_FIELDS) {
    if (safeText(fields[key])) session[key] = fields[key];
  }
  return session;
}

export function extractTemplate(fields) {
  const kind = Object.keys(OPERATIONS).find(
    (key) => OPERATIONS[key] === fields.fb_api_req_friendly_name,
  );
  if (!kind || !/^\d{1,40}$/.test(fields.doc_id || "")) return null;
  try {
    const captured = JSON.parse(fields.variables);
    const input = captured?.input;
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    const template = structuredClone(TEMPLATES[kind]);
    template.fields.doc_id = fields.doc_id;
    if (safeText(fields.__crn, 300) && fields.__crn) template.fields.__crn = fields.__crn;
    if (kind === "create") {
      if (!Array.isArray(input.categories) || !input.categories.length
          || input.categories.length > 10 || !input.categories.every(isId)
          || typeof input.name !== "string" || !isId(input.actor_id)) return null;
      template.variables.input.categories = [...input.categories];
      for (const key of ["creation_source", "page_referrer"]) {
        if (safeText(input[key], 100) && input[key]) template.variables.input[key] = input[key];
      }
    } else {
      if (!isId(input.additional_profile_id) || !isId(input.admin_id)
          || !isId(input.actor_id) || typeof input.grant_full_control !== "boolean") return null;
      if (typeof captured.scale === "number" && Number.isFinite(captured.scale)
          && captured.scale > 0 && captured.scale <= 10) template.variables.scale = captured.scale;
    }
    return { kind, template };
  } catch {
    return null;
  }
}

export function contextReady(context, now = Date.now()) {
  return Boolean(context?.session && context.documentId && context.contextId
    && extractSession(context.session) && now >= context.capturedAt
    && now - context.capturedAt <= MAX_AGE_MS);
}

export function buildRequest(context, command, now = Date.now()) {
  if (!contextReady(context, now)) throw new Error("Capture expired. Navigate within Facebook for a fresh request.");
  if (context.pending) throw new Error("Request already pending. Check Facebook before any retry.");
  if (command.contextId !== context.contextId || command.documentId !== context.documentId
      || command.actorId !== context.session.av) {
    throw new Error("Browser context changed. Wait for a fresh capture and try again.");
  }
  if (command.confirmed !== true) throw new Error("Explicit confirmation required.");
  const kind = command.kind;
  if (!Object.hasOwn(OPERATIONS, kind)) throw new Error("Unknown action.");
  const template = context.templates?.[kind] || TEMPLATES[kind];
  const variables = structuredClone(template.variables);
  const actorId = context.session.av;
  const input = variables.input;
  input.actor_id = actorId;
  input.client_mutation_id = String(now);
  if (kind === "create") {
    if (typeof command.pageName !== "string" || !command.pageName.trim()
        || command.pageName.trim().length > 100 || !safeText(command.pageName, 200)) {
      throw new Error("Enter a Page name of 1-100 characters without control characters.");
    }
    input.name = command.pageName.trim();
  } else {
    if (!isId(command.pageId) || command.pageId !== actorId) {
      throw new Error("Page ID must match the current captured actor. Switch into that Page first.");
    }
    if (!isId(command.recipientId) || command.recipientId === actorId) {
      throw new Error("Enter another account's numeric Facebook web user ID.");
    }
    input.additional_profile_id = command.pageId;
    input.admin_id = command.recipientId;
    input.grant_full_control = true;
  }
  const fields = { ...context.session, ...template.fields, variables: JSON.stringify(variables) };
  fields.av = actorId;
  fields.__user = actorId;
  return {
    body: new URLSearchParams(fields).toString(),
    lsd: context.session.lsd,
    operation: OPERATIONS[kind],
  };
}

function parseDocuments(text) {
  const clean = text.trim().replace(/^(?:for\s*\(;;\);|\)\]\}',?)\s*/, "");
  try {
    return [JSON.parse(clean)];
  } catch {
    return clean.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line));
  }
}

function unknown(message, extra = {}) {
  return { status: "unknown", message: `${message} Check Facebook before retrying.`, ...extra };
}

function firstGraphqlError(value) {
  const remaining = [value];
  while (remaining.length) {
    const item = remaining.pop();
    if (!item || typeof item !== "object") continue;
    if (item.error) return item.error;
    if (Array.isArray(item.errors) && item.errors.length) return item.errors[0];
    for (const entry of Object.values(item)) {
      if (entry && typeof entry === "object") remaining.push(entry);
    }
  }
  return null;
}

function errorDetails(error) {
  const value = error && typeof error === "object" ? error : { message: error };
  const parts = [];
  for (const key of ["code", "api_error_code", "error_subcode"]) {
    const code = value[key];
    if ((typeof code === "number" && Number.isSafeInteger(code))
        || (typeof code === "string" && /^\d{1,12}$/.test(code))) {
      parts.push(`${key}: ${code}`);
    }
  }
  const summary = [value.summary, value.description, value.message]
    .find((entry) => typeof entry === "string" && entry.trim());
  if (summary) parts.push(summary.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 240));
  return parts.join("; ").slice(0, 320);
}

export function interpretResponse(response, kind, actorId) {
  if (!response || response.transport !== "received") {
    return unknown("No conclusive response; the request may already have been processed.");
  }
  if (response.httpStatus < 200 || response.httpStatus >= 300) {
    return unknown(`Facebook returned HTTP ${response.httpStatus}.`, { httpStatus: response.httpStatus });
  }
  let documents;
  try {
    if (typeof response.text !== "string" || response.text.length > MAX_BODY_BYTES) throw new Error();
    documents = parseDocuments(response.text);
    if (!documents.length || documents.some((entry) => !entry || typeof entry !== "object" || Array.isArray(entry))) {
      throw new Error();
    }
  } catch {
    return unknown("Response was not recognized as Facebook GraphQL JSON.");
  }
  const graphqlError = documents.map(firstGraphqlError).find(Boolean);
  if (graphqlError) {
    return {
      status: "error",
      message: "Facebook returned GraphQL errors. Check Facebook for security/password prompts and verify the outcome before retrying.",
      errorDetails: errorDetails(graphqlError),
    };
  }
  const roots = kind === "create"
    ? ["additional_profile_plus_create", "additional_profile_plus_creation", "additional_profile_plus_create_page"]
    : ["profile_plus_core_app_admin_invite", "profile_plus_core_app_admin_invite_mutation"];
  for (const document of documents) {
    for (const root of roots) {
      const result = document.data?.[root];
      if (!result || typeof result !== "object") continue;
      if (result.success === false || result.invitation_sent === false || result.is_invite_sent === false) {
        return { status: "error", message: "Facebook reported an unsuccessful operation. Verify Page access/settings before retrying." };
      }
    }
  }
  for (const document of documents) {
    for (const root of roots) {
      const result = document.data?.[root];
      if (!result || typeof result !== "object") continue;
      if (kind === "create") {
        const ids = [result.additional_profile?.id, result.page?.id, result.profile?.id];
        const pageId = ids.find((value) => isId(value) && value !== actorId);
        if (pageId) return { status: "success", message: "Facebook returned a created Page. Switch into it manually, then wait for a fresh capture.", pageId };
        if (result.success === true) {
          return { status: "success", message: "Facebook reported creation success, without a recognized Page ID. Find and switch into the Page manually." };
        }
      } else if (result.success === true || result.invitation_sent === true || result.is_invite_sent === true) {
        return { status: "success", message: "Facebook reported invitation success. Verify the pending invitation in Page access; recipient acceptance is separate." };
      }
    }
  }
  const responseKeys = [...new Set(documents.flatMap((entry) => Object.keys(entry.data || {})))]
    .filter((key) => /^[a-zA-Z_][a-zA-Z0-9_]{0,79}$/.test(key)).slice(0, 10);
  return unknown("HTTP succeeded, but operation success was not established.", { responseKeys });
}

export function publicState(context, now = Date.now()) {
  if (!context) return { ready: false };
  return {
    ready: contextReady(context, now) && !context.pending,
    actorId: context.session?.av || null,
    documentId: context.documentId,
    contextId: context.contextId,
    capturedAt: context.capturedAt,
    pending: Boolean(context.pending),
    canReset: !context.pending || now - context.pending.startedAt >= 90000,
    templates: {
      create: context.templates?.create ? "live capture" : "bundled (experimental)",
      invite: context.templates?.invite ? "live capture" : "bundled (experimental)",
    },
    lastResult: context.lastResult || null,
  };
}
