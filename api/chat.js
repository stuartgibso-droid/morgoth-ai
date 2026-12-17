const OPENAI_URL = "https://api.openai.com/v1/responses";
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
  constructor(status, message, { code = null, canFallback = false } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.canFallback = canFallback;
  }
}

const BILLING_CODES = new Set(["insufficient_quota", "credit_balance_exhausted", "billing_hard_limit_reached"]);

async function callOpenAI(input, apiKey) {
  const body = {
    model: process.env.OPENAI_MODEL || DEFAULT_MODEL,
    instructions: INSTRUCTIONS[input.mode],
    input: input.messages,
    max_output_tokens: 4000,
    store: false,
  };
  if (input.mode === "research") body.tools = [{ type: "web_search" }];

  let upstream;
  try {
    upstream = await fetch(OPENAI_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (err) {
    if (err?.name === "TimeoutError") throw new ProviderError(504, "OpenAI took too long to respond. Please try again.");
    console.error("[morgoth] Network error calling OpenAI:", err?.message);
    throw new ProviderError(502, "Could not reach OpenAI.", { canFallback: true });
  }

  let data = null;
  try {
    data = await upstream.json();
  } catch {}

  if (!upstream.ok) {
    const code = typeof data?.error?.code === "string" ? data.error.code : null;
    console.error("[morgoth] OpenAI error", upstream.status, code, data?.error?.message);
    if (BILLING_CODES.has(code)) {
      throw new ProviderError(402, "The OpenAI account has no remaining credit.", { code, canFallback: true });
    }
    if (upstream.status === 401 || upstream.status === 403) {
      throw new ProviderError(502, "OpenAI rejected the server's API key.", { code, canFallback: true });
    }
    if (code === "model_not_found" || upstream.status === 404) {
      throw new ProviderError(502, "The configured OpenAI model is not available to this API key.", { code, canFallback: true });
    }
    if (upstream.status === 429) throw new ProviderError(429, "OpenAI is rate limiting Morgoth. Wait a moment and retry.", { code });
    if (upstream.status === 400) throw new ProviderError(400, "OpenAI could not process that request.", { code });
    throw new ProviderError(502, "OpenAI returned an error. Please try again.", { code, canFallback: upstream.status >= 500 });
  }

  const { answer, sources } = extractAnswer(data ?? {});
  if (!answer) {
    throw new ProviderError(
      502,
      data?.status === "incomplete" ? "The response was cut short. Try a narrower question." : "OpenAI returned an empty response.",
    );
  }
  return { answer, sources, model: data.model, provider: "openai" };
}

function collectGatewaySources(result) {
  const sources = new Map();
  const add = (url, title) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url) && !sources.has(url)) {
      sources.set(url, { url, title: String(title || url).slice(0, 200) });
    }
  };
  for (const s of result.sources ?? []) add(s.url, s.title);
  for (const step of result.steps ?? []) {
    for (const part of step.content ?? []) {
      if (part.type !== "tool-result") continue;
      const results = part.output?.results ?? part.output?.value?.results ?? [];
      if (Array.isArray(results)) for (const r of results) add(r?.url, r?.title);
    }
  }
  return [...sources.values()].slice(0, 10);
}

async function callGateway(input) {
  const { generateText, gateway, stepCountIs } = await import("ai");
  const model = process.env.MORGOTH_GATEWAY_MODEL || `openai/${DEFAULT_MODEL}`;
  try {
    const result = await generateText({
      model,
      instructions: INSTRUCTIONS[input.mode],
      messages: input.messages,
      maxOutputTokens: 4000,
      abortSignal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      ...(input.mode === "research"
        ? { tools: { web_search: gateway.tools.perplexitySearch({ maxResults: 6 }) }, stopWhen: stepCountIs(4) }
        : {}),
    });
    const answer = result.text?.trim();
    if (!answer) throw new ProviderError(502, "The AI returned an empty response.");
    return { answer, sources: collectGatewaySources(result), model, provider: "gateway" };
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      throw new ProviderError(504, "The AI took too long to respond. Please try again.");
    }
    console.error("[morgoth] AI Gateway error:", err?.name, err?.statusCode, err?.message);
    const detail = `${err?.message ?? ""} ${err?.cause?.responseBody ?? ""}`;
    if (detail.includes("customer_verification_required") || /add a credit card/i.test(detail)) {
      throw new ProviderError(
        402,
        "Vercel AI Gateway needs a credit card on the Vercel team to unlock its free credit (Vercel dashboard > AI Gateway).",
        { code: "gateway_verification_required" },
      );
    }
    if (detail.includes("insufficient_funds")) {
      throw new ProviderError(402, "Vercel AI Gateway has no remaining credit on this team.", { code: "gateway_insufficient_funds" });
    }
    if (err?.name === "GatewayAuthenticationError") {
      throw new ProviderError(502, "Vercel AI Gateway is not authorised for this deployment.", { code: "gateway_auth" });
    }
    if (err?.statusCode === 429 || err?.name === "GatewayRateLimitError") {
      throw new ProviderError(429, "The AI is rate limited right now. Wait a moment and retry.", { code: "gateway_rate_limit" });
    }
    throw new ProviderError(502, "The AI Gateway returned an error. Please try again.", { code: "gateway_error" });
  }
}

async function generateAnswer(input) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.warn("[morgoth] OPENAI_API_KEY is unavailable here; using Vercel AI Gateway.");
    return callGateway(input);
  }
  try {
    return await callOpenAI(input, apiKey);
  } catch (err) {
    if (!(err instanceof ProviderError) || !err.canFallback) throw err;
    console.warn("[morgoth] OpenAI unavailable (", err.code || err.message, "); falling back to Vercel AI Gateway.");
    try {
      return await callGateway(input);
    } catch (fallbackErr) {
      if (fallbackErr instanceof ProviderError) {
        fallbackErr.message = `${err.message} Fallback also failed: ${fallbackErr.message}`;
        fallbackErr.code = err.code || fallbackErr.code;
      }
      throw fallbackErr;
    }
  }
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
