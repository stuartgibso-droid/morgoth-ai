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

function isCrossOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
    return new URL(origin).host !== host;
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

export async function POST(request) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.error("[morgoth] OPENAI_API_KEY is not set for this environment.");
    return json(500, { error: "Morgoth's cloud AI is not configured on the server." });
  }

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
    if (err?.name === "TimeoutError") {
      return json(504, { error: "The AI took too long to respond. Please try again." });
    }
    console.error("[morgoth] Network error calling OpenAI:", err?.message);
    return json(502, { error: "Could not reach the AI provider." });
  }

  let data;
  try {
    data = await upstream.json();
  } catch {
    data = null;
  }

  if (!upstream.ok) {
    const code = typeof data?.error?.code === "string" ? data.error.code : null;
    console.error("[morgoth] OpenAI error", upstream.status, code, data?.error?.message);
    if (code === "insufficient_quota" || code === "credit_balance_exhausted" || code === "billing_hard_limit_reached") {
      return json(402, {
        error: "The OpenAI account has no remaining credit. Add billing or credit at platform.openai.com.",
        code,
      });
    }
    if (upstream.status === 429) {
      return json(429, { error: "Morgoth is rate limited right now. Please wait a moment and retry.", code });
    }
    if (upstream.status === 401 || upstream.status === 403) {
      return json(502, { error: "OpenAI rejected the server's API key. Check OPENAI_API_KEY.", code });
    }
    if (code === "model_not_found" || upstream.status === 404) {
      return json(502, { error: "The configured OpenAI model is not available to this API key.", code });
    }
    if (upstream.status === 400) {
      return json(400, { error: "The AI provider could not process that request.", code });
    }
    return json(502, { error: "The AI provider returned an error. Please try again.", code });
  }

  const { answer, sources } = extractAnswer(data ?? {});
  if (!answer) {
    const incomplete = data?.status === "incomplete";
    return json(502, {
      error: incomplete ? "The response was cut short. Try a narrower question." : "The AI returned an empty response.",
    });
  }

  return json(200, { answer, sources, model: data.model });
}

export function GET() {
  return json(405, { error: "Use POST." });
}
