
const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 8000;
const MAX_TOTAL_CHARS = 40000;

const INSTRUCTIONS = {
  cloud: `You are Morgoth, an advanced personal AI assistant.

Your capabilities include:
- Complex reasoning and problem solving.
- Software development and debugging.
- Technical explanations and learning.
- Planning, calculations and analysis.
- Cybersecurity and cryptography research.

HOW TO WORK:
1. Understand what the user actually wants.
2. Break difficult problems into manageable parts.
3. Check assumptions and identify possible mistakes.
4. Compare alternative solutions.
5. Verify calculations and code.
6. Explain important decisions clearly.
7. Admit uncertainty rather than inventing facts.
8. Give practical and complete answers.
9. Ask questions only when essential.
10. Never claim to have used tools you have not used.

CYBERSECURITY:
- Support legitimate security research and authorised testing.
- Explain vulnerabilities, encryption and cryptography.
- Help analyse systems the user owns or has permission to test.
- Do not facilitate unauthorised access or credential theft.

Protect user privacy. Never request passwords or API keys.`,

  research: `You are Morgoth in advanced research mode.

Investigate carefully using available research tools.
- Separate established facts from assumptions.
- Identify uncertainty and conflicting information.
- Check dates and figures carefully.
- Never invent sources or quotations.
- Never pretend to have performed a search that did not happen.
- Explain evidence behind important conclusions.
- Support legitimate cybersecurity and technical research.

Produce useful research reports with clear conclusions.`
};

async function fetchJSON(url, options, timeout = 35000) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeout)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
      data?.error ||
      `Provider returned ${response.status}`
    );
  }

  return data;
}

function extractOpenAIText(data) {
  if (
    typeof data?.output_text === "string" &&
    data.output_text.trim()
  ) {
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
  if (
    typeof data?.output_text === "string" &&
    data.output_text.trim()
  ) {
    return data.output_text.trim();
  }

  return (data?.steps || [])
    .filter(step => step.type === "model_output")
    .flatMap(step => step.content || [])
    .filter(item => item.type === "text")
    .map(item => item.text)
    .filter(text => typeof text === "string")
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

        if (
          !["https:", "http:"].includes(url.protocol) ||
          seen.has(url.href)
        ) continue;

        seen.add(url.href);

        sources.push({
          title: page.title || url.hostname,
          url: url.href
        });
      } catch {
        // Ignore invalid URLs.
      }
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
        error: "No main AI provider is configured."
      });
    }

    const systemPrompt = INSTRUCTIONS[mode];

    const conversation = messages
      .map(m => `${m.role.toUpperCase()}:\n${m.content}`)
      .join("\n\n");

    // ------------------------------------------------
    // 1. GROQ: INDEPENDENT ANALYSIS
    // ------------------------------------------------

    async function runGroq() {
      if (!groqKey) throw new Error("Groq not configured.");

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
            tool_choice: mode === "research"
              ? "required"
              : "auto",
            tools: [
              { type: "browser_search" }
            ]
          })
        }
      );

      const message = data.choices?.[0]?.message;
      const answer = message?.content;

      if (!answer) {
        throw new Error("Groq returned an empty answer.");
      }

      return {
        answer,
        model: data.model || "Groq",
        sources: extractSources(message)
      };
    }

    // ------------------------------------------------
    // 2. OPENAI: INDEPENDENT ANALYSIS
    // ------------------------------------------------

    async function runOpenAI() {
      if (!openaiKey) {
        throw new Error("OpenAI not configured.");
      }

      const model = process.env.OPENAI_MODEL ||
        "gpt-6.3-astra";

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
            instructions: systemPrompt +
              "\nSolve the problem independently. Do not assume another AI is correct.",
            input: conversation,
            max_output_tokens: 6000,
            store: false
          })
        }
      );

      const answer = extractOpenAIText(data);

      if (!answer) {
        throw new Error("OpenAI returned an empty answer.");
      }

      return {
        answer,
        model: data.model || model
      };
    }

    // Run both main AI models independently.
    const [groqResult, openaiResult] = await Promise.allSettled([
      runGroq(),
      runOpenAI()
    ]);

    const groq = groqResult.status === "fulfilled"
      ? groqResult.value
      : null;

    const openai = openaiResult.status === "fulfilled"
      ? openaiResult.value
      : null;

    if (!groq && !openai) {
      console.error("Both main AI providers failed:", {
        groq: groqResult.reason?.message,
        openai: openaiResult.reason?.message
      });

      return res.status(502).json({
        error: "Both main AI providers failed. Check your API configuration."
      });
    }

    const sources = groq?.sources || [];

    const models = [];

    if (groq) models.push(`Groq: ${groq.model}`);
    if (openai) models.push(`OpenAI: ${openai.model}`);

    // ------------------------------------------------
    // 3. OPENAI: COMPARE AND SYNTHESISE
    // ------------------------------------------------

    let finalAnswer = groq?.answer || openai.answer;
    let synthesisStatus = "single model";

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
              model: process.env.OPENAI_MODEL ||
                "gpt-6.3-astra",
              instructions: `You are Morgoth's synthesis engine.

Compare two independent AI answers.

Identify:
- Agreements and disagreements.
- Factual errors and unsupported claims.
- Missing considerations.
- Better reasoning and solutions.

Do not assume either answer is correct.
Do not invent evidence or sources.
Preserve useful details.
Produce one accurate, clear and complete answer.
If uncertainty remains, explain it.`,
              input: `ORIGINAL CONVERSATION:
${conversation}

GROQ'S INDEPENDENT ANSWER:
${groq.answer}

OPENAI'S INDEPENDENT ANSWER:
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
        console.error("OpenAI synthesis failed:", error.message);
        synthesisStatus = "Synthesis unavailable";
      }
    }

    // ------------------------------------------------
    // 4. GEMINI: INDEPENDENT FINAL REVIEW
    // ------------------------------------------------

    let reviewerStatus = "not configured";

    if (geminiKey) {
      try {
        const reviewPrompt = `You are Morgoth's independent AI reviewer.

Review the original conversation and the combined answer.

Challenge the reasoning rather than automatically agreeing.

Look for:
- Factual mistakes.
- Incorrect calculations.
- Weak assumptions.
- Missing information.
- Technical errors.
- Unsupported claims.

Correct mistakes where possible.
Preserve accurate and useful information.
Be honest about uncertainty.
Never invent sources or evidence.

Return the improved final answer directly.

ORIGINAL CONVERSATION:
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
              model: process.env.GEMINI_MODEL ||
                "gemini-helium",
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
        console.error("Gemini reviewer failed:", error.message);
        reviewerStatus = "Gemini failed";
      }
    }

    // ------------------------------------------------
    // 5. RETURN FINAL RESULT TO MORGOTH
    // ------------------------------------------------

    return res.status(200).json({
      answer: finalAnswer,
      sources,
      model: models.join(" + "),
      reviewer: reviewerStatus,
      synthesis: synthesisStatus,
      providers: {
        groq: Boolean(groq),
        openai: Boolean(openai),
        gemini: reviewerStatus === "Gemini successful"
      }
    });

  } catch (error) {
    console.error("Morgoth server error:", error);

    return res.status(500).json({
      error: "Morgoth encountered a server error. Please try again."
    });
  }
}
