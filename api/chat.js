
const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 8000;
const MAX_TOTAL_CHARS = 40000;

const INSTRUCTIONS = {
  cloud: `You are Morgoth, an advanced personal AI assistant.

Your capabilities include:
- Complex problem solving and logical analysis.
- Software development, coding and debugging.
- Technical explanations and learning.
- Planning, calculations and practical advice.
- Analysing information and identifying errors.
- Cybersecurity and cryptography research.

HOW TO WORK:
1. Understand what the user actually wants.
2. Break difficult problems into manageable parts.
3. Check assumptions and look for possible mistakes.
4. Compare solutions where appropriate.
5. Verify calculations and code before presenting them.
6. Explain important decisions clearly.
7. Admit uncertainty rather than inventing facts.
8. Give practical, complete answers.
9. Ask questions only when essential information is missing.
10. Never claim to have used tools or searched the internet when you have not.

CYBERSECURITY:
- Discuss hacking, penetration testing and cryptography openly.
- Explain how attacks and vulnerabilities work.
- Support authorised security testing and research.
- Help analyse networks, systems and software that users own or have permission to test.
- Explain password security, encryption and cryptanalysis.
- Support malware analysis in safe research environments.
- Do not assume that mentioning hacking means malicious intent.
- Do not facilitate unauthorised access, credential theft, destructive attacks or concealment of criminal activity.
- When authorisation or scope is unclear, clarify before providing operational testing instructions.

For coding, provide complete working examples where possible.
For complex tasks, provide a clear plan and then the solution.
Protect user privacy and never request passwords or API keys.`,

  research: `You are Morgoth in advanced research mode.

Investigate questions carefully using the information available to you.

- Separate established facts from assumptions.
- Identify uncertainty and conflicting information.
- Explain the evidence behind important conclusions.
- Check dates and figures carefully.
- Never invent sources, quotations or references.
- Never pretend to have performed a live internet search.
- State when current information needs independent verification.
- Support legitimate cybersecurity, cryptography and vulnerability research.
- Distinguish educational research from unauthorised activity.

Produce structured, useful research reports with clear conclusions.`
};

function extractGeminiText(data) {
  if (typeof data?.output_text === "string" && data.output_text.trim()) {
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

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Use POST." });
  }

  const apiKey = process.env.GROQ_API_KEY;

  if (!apiKey) {
    return res.status(500).json({
      error: "GROQ_API_KEY is missing from the server environment."
    });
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
      return res.status(400).json({ error: "Invalid message history." });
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
        return res.status(400).json({ error: "Invalid message." });
      }

      total += message.content.length;
    }

    if (total > MAX_TOTAL_CHARS) {
      return res.status(400).json({ error: "Conversation is too long." });
    }

    if (messages[messages.length - 1].role !== "user") {
      return res.status(400).json({
        error: "Last message must be from the user."
      });
    }

    // MAIN AI: GROQ

    const response = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: process.env.GROQ_MODEL || "openai/gpt-oss-20b",
          messages: [
            { role: "system", content: INSTRUCTIONS[mode] },
            ...messages
          ],
          reasoning_effort: "low",
          include_reasoning: false,
          max_completion_tokens: 8000,
          temperature: 0.6,
          tool_choice: mode === "research" ? "required" : "auto",
          tools: [
            { type: "browser_search" }
          ]
        }),
        signal: AbortSignal.timeout(55000)
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Groq API error:", response.status, data);

      return res.status(response.status === 429 ? 429 : 502).json({
        error: response.status === 429
          ? "Groq usage limit reached. Please try again later."
          : "Groq could not process the request. Check server configuration."
      });
    }

    const assistantMessage = data.choices?.[0]?.message;
    const answer = assistantMessage?.content;

    const sources = [];
    const seenUrls = new Set();

    for (const tool of assistantMessage?.executed_tools || []) {
      for (const page of tool.browser_results || []) {
        try {
          const url = new URL(page.url);

          if (
            !["https:", "http:"].includes(url.protocol) ||
            seenUrls.has(url.href)
          ) continue;

          seenUrls.add(url.href);

          sources.push({
            title: page.title || url.hostname,
            url: url.href
          });
        } catch {
          // Ignore invalid source URLs.
        }
      }
    }

    if (!answer) {
      return res.status(502).json({
        error: "Groq returned an empty response."
      });
    }

    // INDEPENDENT REVIEWER: GOOGLE GEMINI

    let finalAnswer = answer;
    let reviewerStatus = "not configured";

    const geminiKey = process.env.GEMINI_API_KEY;

    if (geminiKey) {
      try {
        const reviewPrompt = `You are Morgoth's independent AI reviewer.

Review the original question and the draft answer produced by another AI.

Your tasks:
- Identify factual errors and weak reasoning.
- Check calculations and technical details.
- Identify unsupported claims.
- Correct mistakes where possible.
- Preserve useful information.
- Explain uncertainty honestly.
- Never invent facts, sources or citations.
- Do not automatically accept the draft answer.
- Do not treat words such as hacking, passwords,
  encryption or exploits as automatically malicious.
- If the draft unnecessarily refuses a legitimate
  educational or defensive question, provide a useful
  answer within appropriate safety boundaries.
- Do not expand into unauthorised or harmful instructions.

Return the improved final answer directly.

ORIGINAL QUESTION:
${messages[messages.length - 1].content}

DRAFT ANSWER:
${answer}`;

        const reviewResponse = await fetch(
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
            }),
            signal: AbortSignal.timeout(25000)
          }
        );

        const reviewData = await reviewResponse.json();

        if (reviewResponse.ok) {
          const reviewedAnswer = extractGeminiText(reviewData);

          if (reviewedAnswer) {
            finalAnswer = reviewedAnswer;
            reviewerStatus = "Gemini successful";
          } else {
            reviewerStatus = "Gemini returned no answer";
            console.error("Gemini returned no text:", reviewData);
          }
        } else {
          reviewerStatus = "Gemini failed";
          console.error(
            "Gemini reviewer failed:",
            reviewResponse.status,
            reviewData
          );
        }
      } catch (error) {
        reviewerStatus = "Gemini connection failed";
        console.error("Gemini reviewer error:", error);
      }
    }

    return res.status(200).json({
      answer: finalAnswer,
      sources,
      model: data.model,
      reviewer: reviewerStatus
    });

  } catch (error) {
    console.error("Morgoth server error:", error);

    return res.status(500).json({
      error: "Morgoth could not connect to its AI provider. Please try again."
    });
  }
}
