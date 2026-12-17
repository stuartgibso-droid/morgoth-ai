import OpenAI, { APIError, APIConnectionError, APIConnectionTimeoutError } from "openai";

const DEFAULT_MODEL = "gpt-6.1-terra";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 8000;
const MAX_TOTAL_CHARS = 40000;
const UPSTREAM_TIMEOUT_MS = 55000;
const MODES = new Set(["cloud", "research"]);
const ROLES = new Set(["user", "assistant"]);

const INSTRUCTIONS = {
  cloud:
    "You are Morgoth, a sharp, candid personal intelligence assistant. Give clear, well-structured answers. Prefer practical solutions, working code, and step-by-step reasoning when helpful. Use plain text formatting suitable for a chat bubble.",
  research:
    "You are Morgoth in research mode. Search the web for current, reliable information, synthesise it into a clear answer, and cite your sources inline. Be explicit about uncertainty or conflicting sources. Use plain text formatting suitable for a chat bubble.",
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function trustedHosts(request) {
  const hosts = [
    request.headers.get("host"),
    ...(request.headers.get("x-forwarded-host") || "").split(","),
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
  ];
  return new Set(hosts.map((h) => h?.trim().toLowerCase()).filter(Boolean));
}

function isCrossOrigin(request) {
  // Browsers set Sec-Fetch-Site themselves and proxies don't rewrite it, unlike Host.
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) return fetchSite !== "same-origin" && fetchSite !== "none";

  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return !trustedHosts(request).has(new URL(origin).host.toLowerCase());
  } catch {
    return true;
  }
}

function validate(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { error: "Request body must be a JSON object." };
  }
  const mode = payload.mode ?? "cloud";
  if (!MODES.has(mode)) return { error: "mode must be 'cloud' or 'research'." };

  const { messages } = payload;
  if (!Array.isArray(messages) || messages.length === 0) {
    return { error: "messages must be a non-empty array." };
  }
  if (messages.length > MAX_MESSAGES) {
    return { error: `Send at most ${MAX_MESSAGES} messages.` };
  }

  let total = 0;
  const clean = [];
  for (const m of messages) {
    if (!m || typeof m !== "object" || !ROLES.has(m.role) || typeof m.content !== "string") {
      return { error: "Each message needs a role of 'user' or 'assistant' and string content." };
    }
    const content = m.content.trim();
    if (!content) return { error: "Messages cannot be empty." };
    if (content.length > MAX_MESSAGE_CHARS) {
      return { error: `Each message must be under ${MAX_MESSAGE_CHARS} characters.` };
    }
    total += content.length;
    clean.push({ role: m.role, content });
  }
  if (total > MAX_TOTAL_CHARS) return { error: "Conversation is too long. Start a new chat." };
  if (clean[clean.length - 1].role !== "user") {
    return { error: "The last message must be from the user." };
  }
  return { mode, messages: clean };
}

function extractAnswer(data) {
  const parts = [];
  const sources = new Map();
  for (const item of data.output ?? []) {
    if (item.type !== "message") continue;
    for (const c of item.content ?? []) {
      if (c.type === "output_text" && typeof c.text === "string") parts.push(c.text);
      if (c.type === "refusal" && typeof c.refusal === "string") parts.push(c.refusal);
      for (const a of c.annotations ?? []) {
        if (a.type === "url_citation" && /^https?:\/\//i.test(a.url ?? "") && !sources.has(a.url)) {
          sources.set(a.url, { url: a.url, title: String(a.title || a.url).slice(0, 200) });
        }
      }
    }
  }
  return { answer: parts.join("\n\n").trim(), sources: [...sources.values()].slice(0, 10) };
}

class ProviderError extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const BILLING_CODES = new Set(["insufficient_quota", "credit_balance_exhausted", "billing_hard_limit_reached"]);

let client;
function getClient() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  client ??= new OpenAI({ apiKey, timeout: UPSTREAM_TIMEOUT_MS, maxRetries: 1 });
  return client;
}

function toProviderError(err) {
  if (err instanceof APIConnectionTimeoutError) {
    return new ProviderError(504, "OpenAI took too long to respond. Please try again.", "timeout");
  }
  if (err instanceof APIConnectionError) {
    console.error("[morgoth] Network error calling OpenAI:", err.message);
    return new ProviderError(502, "Could not reach OpenAI. Please try again.", "connection_error");
  }
  if (err instanceof APIError) {
    const code = err.code || err.type || null;
    console.error("[morgoth] OpenAI error", err.status, code, err.message);
    if (BILLING_CODES.has(code)) {
      return new ProviderError(
        402,
        "The OpenAI account linked to OPENAI_API_KEY has no remaining credit. Add credit at platform.openai.com > Settings > Billing.",
        code,
      );
    }
    if (err.status === 401) return new ProviderError(502, "OpenAI rejected OPENAI_API_KEY. Check that the key is valid.", code);
    if (err.status === 403) return new ProviderError(502, "This OpenAI key is not allowed to use that model or region.", code);
    if (err.status === 404 || code === "model_not_found") {
      return new ProviderError(502, "The configured OpenAI model is not available to this API key.", code);
    }
    if (err.status === 429) return new ProviderError(429, "OpenAI is rate limiting Morgoth. Wait a moment and retry.", code);
    if (err.status === 400) return new ProviderError(400, "OpenAI could not process that request.", code);
    return new ProviderError(502, "OpenAI returned an error. Please try again.", code);
  }
  console.error("[morgoth] Unexpected OpenAI client error:", err?.message);
  return new ProviderError(500, "Morgoth hit an unexpected server error.");
}

async function generateAnswer(input) {
  const openai = getClient();
  if (!openai) {
    console.error("[morgoth] OPENAI_API_KEY is not available in this environment.");
    throw new ProviderError(
      500,
      "OPENAI_API_KEY is not available in this environment. It is set for Production and Preview deployments on Vercel.",
      "missing_api_key",
    );
  }

  let response;
  try {
    response = await openai.responses.create({
      model: process.env.OPENAI_MODEL || DEFAULT_MODEL,
      instructions: INSTRUCTIONS[input.mode],
      input: input.messages,
      max_output_tokens: 4000,
      store: false,
      ...(input.mode === "research" ? { tools: [{ type: "web_search" }] } : {}),
    });
  } catch (err) {
    throw toProviderError(err);
  }

  const { answer, sources } = extractAnswer(response);
  if (!answer) {
    throw new ProviderError(
      502,
      response.status === "incomplete" ? "The response was cut short. Try a narrower question." : "OpenAI returned an empty response.",
    );
  }
  return { answer, sources, model: response.model };
}

export async function POST(request) {
  if (isCrossOrigin(request)) return json(403, { error: "Cross-origin requests are not allowed." });
  if (!(request.headers.get("content-type") || "").includes("application/json")) {
    return json(415, { error: "Content-Type must be application/json." });
  }

  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
    return json(413, { error: "Request is too large." });
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return json(400, { error: "Request body is not valid JSON." });
  }

  const input = validate(payload);
  if (input.error) return json(400, { error: input.error });

  try {
    return json(200, await generateAnswer(input));
  } catch (err) {
    if (err instanceof ProviderError) {
      return json(err.status, { error: err.message, code: err.code });
    }
    console.error("[morgoth] Unexpected error:", err?.message);
    return json(500, { error: "Morgoth hit an unexpected server error." });
  }
}

export function GET() {
  return json(405, { error: "Use POST." });
}
