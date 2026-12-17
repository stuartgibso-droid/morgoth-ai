
const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 8000;
const MAX_TOTAL_CHARS = 40000;

const INSTRUCTIONS = {
  cloud: "You are Morgoth, an advanced personal AI assistant. Help with research, coding, problem solving and practical tasks. Give clear, accurate, well-structured answers. Never pretend to have searched the live web if you have not.",
  research: "You are Morgoth in research mode. Analyse questions carefully, explain your reasoning and distinguish verified facts from uncertainty. Do not invent sources or claim to have performed live web searches."
};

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

    if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES) {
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
      return res.status(400).json({ error: "Last message must be from the user." });
    }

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
          max_completion_tokens: 4000,
          temperature: 0.6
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
          : "Groq could not process the request. Check the server configuration."
      });
    }

    const answer = data.choices?.[0]?.message?.content;

    if (!answer) {
      return res.status(502).json({ error: "Groq returned an empty response." });
    }

    return res.status(200).json({
      answer,
      sources: [],
      model: data.model
    });

  } catch (error) {
    console.error("Morgoth server error:", error);
    return res.status(500).json({
      error: "Morgoth could not connect to its AI provider. Please try again."
    });
  }
}
