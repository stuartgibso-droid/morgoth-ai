
const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 8000;
const MAX_TOTAL_CHARS = 40000;

const INSTRUCTIONS = {
  cloud: `You are Morgoth, an advanced personal AI assistant.
You specialise in reasoning, coding, technical problem solving,
planning, calculations, analysis, cybersecurity and cryptography.

Understand the user's goal. Check assumptions. Compare solutions.
Verify calculations. Admit uncertainty. Never invent facts.
Support authorised security research.
Protect privacy and never request passwords or API keys.`,

  research: `You are Morgoth in advanced research mode.
Investigate carefully. Separate facts from assumptions.
Identify uncertainty and conflicting information.
Never invent sources or quotations.
Support legitimate technical and cybersecurity research.
Produce structured reports with clear conclusions.`
};

function safeError(error) {
  let message = String(error?.message || error || "Unknown error");

  message = message
    .replace(/Bearer\s+\S+/gi, "Bearer [hidden]")
    .replace(/sk-[A-Za-z0-9_-]+/g, "[hidden key]")
    .replace(/AIza[A-Za-z0-9_-]+/g, "[hidden key]");

  return message.slice(0, 300);
}

async function fetchJSON(url, options, timeout = 35000) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeout)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      data?.error?.message ||
      data?.error ||
      `HTTP ${response.status}`
    );

    error.status = response.status;
    throw error;
  }

  return data;
}

function extractOpenAIText(data) {
  if (typeof data?.output_text === "string") {
    return data.output_text.trim();
  }

  return (data?.output || [])
    .filter(item => item.type === "message")
    .flatMap(item => item.content || [])
    .filter(item => item.type === "output_text")
    .map(item => item.text)
    .filter(Boolean)
    .join("\n")
    .trim();
}

function extractGeminiText(data) {
  if (typeof data?.output_text === "string") {
    return data.output_text.trim();
  }

  return (data?.steps || [])
    .filter(step => step.type === "model_output")
    .flatMap(step => step.content || [])
    .filter(item => item.type === "text")
    .map(item => item.text)
    .filter(Boolean)
    .join("\n")
    .trim();
}

function extractSources(message) {
  const sources = [];
  const seen = new Set();

  for (const tool of message?.executed_tools || []) {
    for (const page of tool.browser_results || []) {
      try {
        const url = new URL(page.url);

        if (!["https:", "http:"].includes(url.protocol)) continue;
        if (seen.has(url.href)) continue;

        seen.add(url.href);

        sources.push({
          title: page.title || url.hostname,
          url: url.href
        });
      } catch {}
    }
  }

  return sources;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Use POST." });
  }

  try {
    const { messages, mode = "cloud" } = req.body || {};

    if (!["cloud", "research"].includes(mode)) {
      return res.status(400).json({ error: "Invalid mode." });
    }

    if (
      !Array.isArray(messages) ||
      !messages.length ||
      messages.length > MAX_MESSAGES
    ) {
      return res.status(400).json({
        error: "Invalid message history."
      });
    }

    let total = 0;

    for (const message of messages) {
      if (
        !message ||
        !["user", "assistant"].includes(message.role) ||
        typeof message.content !== "string" ||
        !message.content.trim() ||
        message.content.length > MAX_MESSAGE_CHARS
      ) {
        return res.status(400).json({
          error: "Invalid message."
        });
      }

      total += message.content.length;
    }

    if (total > MAX_TOTAL_CHARS) {
      return res.status(400).json({
        error: "Conversation is too long."
      });
    }

    if (messages[messages.length - 1].role !== "user") {
      return res.status(400).json({
        error: "Last message must be from the user."
      });
    }

    const groqKey = process.env.GROQ_API_KEY;
    const openaiKey = process.env.OPENAI_API_KEY;
    const geminiKey = process.env.GEMINI_API_KEY;

    if (!groqKey && !openaiKey) {
      return res.status(500).json({
        error: "No main AI provider configured."
      });
    }

    const conversation = messages
      .map(m => `${m.role.toUpperCase()}:\n${m.content}`)
      .join("\n\n");

    const systemPrompt = INSTRUCTIONS[mode];

    // GROQ: FIRST INDEPENDENT AI

    async function runGroq() {
      if (!groqKey) throw new Error("Groq key missing.");

      const data = await fetchJSON(
        "https://api.groq.com/openai/v1/chat/completions",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${groqKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: process.env.GROQ_MODEL ||
              "openai/gpt-oss-20b",
            messages: [
              { role: "system", content: systemPrompt },
              ...messages
            ],
            reasoning_effort: "low",
            include_reasoning: false,
            max_completion_tokens: 6000,
            temperature: 0.6,
            tool_choice: mode === "research" ? "required" : "auto",
            tools: [{ type: "browser_search" }]
          })
        }
      );

      const message = data.choices?.[0]?.message;
      const answer = message?.content;

      if (!answer) throw new Error("Groq returned no answer.");

      return {
        answer,
        model: data.model || "Groq",
        sources: extractSources(message)
      };
    }

    // OPENAI: SECOND INDEPENDENT AI

    async function runOpenAI() {
      if (!openaiKey) throw new Error("OPENAI_API_KEY is missing.");

      const model = process.env.OPENAI_MODEL || "gpt-6.3-astra";

      const data = await fetchJSON(
        "https://api.openai.com/v1/responses",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${openaiKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model,
            instructions:
              systemPrompt +
              "\nSolve independently. Do not assume another AI is correct.",
            input: conversation,
            max_output_tokens: 6000,
            store: false
          })
        }
      );

      const answer = extractOpenAIText(data);

      if (!answer) throw new Error("OpenAI returned no answer.");

      return {
        answer,
        model: data.model || model
      };
    }

    // RUN BOTH INDEPENDENTLY

    const [groqResult, openaiResult] = await Promise.allSettled([
      runGroq(),
      runOpenAI()
    ]);

    const groq = groqResult.status === "fulfilled"
      ? groqResult.value : null;

    const openai = openaiResult.status === "fulfilled"
      ? openaiResult.value : null;

    const openaiError = openai
      ? null
      : safeError(openaiResult.reason);

    if (!groq && !openai) {
      return res.status(502).json({
        error: "Both main AI providers failed.",
        diagnostics: {
          groq: safeError(groqResult.reason),
          openai: openaiError
        }
      });
    }

    let finalAnswer = groq?.answer || openai.answer;
    let synthesisStatus = "Single model";

    const sources = groq?.sources || [];

    const models = [];

    if (groq) models.push(`Groq: ${groq.model}`);
    if (openai) models.push(`OpenAI: ${openai.model}`);

    if (!openai) {
      models.push(`OpenAI FAILED: ${openaiError}`);
    }

    // OPENAI: COMPARE BOTH ANSWERS

    if (groq && openai) {
      try {
        const synthesis = await fetchJSON(
          "https://api.openai.com/v1/responses",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${openaiKey}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              model: process.env.OPENAI_MODEL || "gpt-6.3-astra",
              instructions: `You are Morgoth's independent synthesis engine.
Compare both answers. Identify agreements, disagreements,
errors, unsupported claims and missing information.
Do not blindly trust either model.
Produce one accurate and complete answer.
Never invent evidence or sources.`,
              input: `ORIGINAL QUESTION:
${conversation}

GROQ ANSWER:
${groq.answer}

OPENAI ANSWER:
${openai.answer}

Produce the best combined answer.`,
              max_output_tokens: 6000,
              store: false
            })
          }
        );

        const combined = extractOpenAIText(synthesis);

        if (combined) {
          finalAnswer = combined;
          synthesisStatus = "OpenAI compared both answers";
        }
      } catch (error) {
        synthesisStatus = "Synthesis failed: " + safeError(error);
      }
    }

    // GEMINI: INDEPENDENT FINAL REVIEW

    let reviewerStatus = "Not configured";

    if (geminiKey) {
      try {
        const reviewPrompt = `You are Morgoth's independent AI reviewer.

Challenge the answer. Look for factual mistakes,
incorrect calculations, weak assumptions and missing information.
Correct mistakes where possible.
Never invent facts or sources.
Return the improved answer directly.

ORIGINAL QUESTION:
${conversation}

COMBINED ANSWER:
${finalAnswer}`;

        const reviewData = await fetchJSON(
          "https://generativelanguage.googleapis.com/v1beta/interactions",
          {
            method: "POST",
            headers: {
              "x-goog-api-key": geminiKey,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              model: process.env.GEMINI_MODEL || "gemini-helium",
              input: reviewPrompt,
              store: false
            })
          },
          25000
        );

        const reviewed = extractGeminiText(reviewData);

        if (reviewed) {
          finalAnswer = reviewed;
          reviewerStatus = "Gemini successful";
          models.push("Gemini reviewer");
        } else {
          reviewerStatus = "Gemini returned no answer";
        }
      } catch (error) {
        reviewerStatus = "Gemini failed: " + safeError(error);
      }
    }

    return res.status(200).json({
      answer: finalAnswer,
      sources,
      model: models.join(" + "),
      reviewer: reviewerStatus,
      synthesis: synthesisStatus,
      diagnostics: {
        groq: groq ? "Successful" : safeError(groqResult.reason),
        openai: openai ? "Successful" : openaiError,
        gemini: reviewerStatus
      }
    });

  } catch (error) {
    console.error("Morgoth server error:", error);

    return res.status(500).json({
      error: "Morgoth encountered a server error."
    });
  }
}
