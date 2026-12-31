
const $ = (id) => document.getElementById(id);

let mode = "local";

function readStorage(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

let notes = readStorage("morgoth_notes", []);
let memories = readStorage("morgoth_learning", []);

if (!Array.isArray(notes)) notes = [];
if (!Array.isArray(memories)) memories = [];

function renderNotes() {
  $("notes").innerHTML = "";
  const query = ($("noteSearch")?.value || "").trim().toLowerCase();
  const visibleNotes = notes.map((note, index) => ({ note, index }))
    .filter(item => !query || String(item.note).toLowerCase().includes(query));

  if (!notes.length) {
    $("notes").innerHTML =
      '<div class="hint">Your private vault is empty. Add a note above.</div>';
    return;
  }
  if (!visibleNotes.length) {
    $("notes").innerHTML = '<div class="hint">No notes match that search.</div>';
    return;
  }

  visibleNotes.forEach(({ note, index }) => {
    const el = document.createElement("div");
    el.className = "note";

    const del = document.createElement("button");
    del.textContent = "DELETE";
    del.onclick = () => {
      notes.splice(index, 1);
      persistNotes();
    };

    const body = document.createElement("span");
    body.textContent = note;

    el.append(del, body);
    $("notes").append(el);
  });
}

function persistNotes() {
  localStorage.setItem("morgoth_notes", JSON.stringify(notes));
  renderNotes();
}

$("noteSearch").addEventListener("input", renderNotes);

$("saveNote").onclick = () => {
  const v = $("noteInput").value.trim();
  if (!v) return;

  notes.unshift(v);
  $("noteInput").value = "";
  persistNotes();
};

renderNotes();

// ----------------------------------
// MORGOTH LEARNING ENGINE
// ----------------------------------

function persistMemories() {
  localStorage.setItem(
    "morgoth_learning",
    JSON.stringify(memories)
  );

  renderMemories();
}

function createLearningPanel() {
  const panel = document.createElement("section");

  panel.id = "learningPanel";
  panel.style.cssText =
    "margin-top:24px;padding:16px;border:1px solid #5555;border-radius:12px;";

  const heading = document.createElement("h3");
  heading.textContent = "Morgoth Learning Engine";

  const description = document.createElement("p");
  description.textContent =
    "Save useful lessons for Morgoth to remember and reuse in future conversations.";

  description.className = "hint";

  const count = document.createElement("div");
  count.id = "memoryCount";
  count.style.cssText = "margin:12px 0;font-weight:bold;";

  const verify = document.createElement("button");
  verify.id = "verifyLessons";
  verify.textContent = "VERIFY LESSONS";
  verify.style.cssText =
    "padding:10px 14px;margin:8px 0;cursor:pointer;";

  verify.onclick = verifySavedLessons;

  const result = document.createElement("div");
  result.id = "verificationResult";
  result.style.cssText =
    "margin-top:12px;padding:12px;border:1px solid #5555;border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere;";

  result.textContent =
    "Verification results will appear here.";

  const list = document.createElement("div");
  list.id = "memoryList";

  const clear = document.createElement("button");
  clear.textContent = "CLEAR LEARNING MEMORY";

  clear.onclick = () => {
    if (!memories.length) return;

    if (confirm("Delete all Morgoth learning memories?")) {
      memories = [];
      persistMemories();

      result.textContent =
        "Learning memory cleared. Previous verification results are no longer displayed.";
    }
  };

  panel.append(
    heading,
    description,
    count,
    verify,
    result,
    list,
    clear
  );

  $("localPanel").append(panel);
}

function renderMemories() {
  const count = $("memoryCount");
  const list = $("memoryList");

  if (!count || !list) return;

  count.textContent =
    `Saved lessons: ${memories.length}`;

  list.innerHTML = "";

  if (!memories.length) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "Morgoth has not learned any lessons yet.";
    list.append(empty);
    return;
  }

  memories.forEach((memory, index) => {
    const item = document.createElement("div");

    item.style.cssText =
      "padding:12px 0;border-top:1px solid #5555;";

    const question = document.createElement("strong");
    question.textContent =
      memory.question || "Saved lesson";

    const lesson = document.createElement("p");
    lesson.textContent = memory.lesson;

    const del = document.createElement("button");
    del.textContent = "DELETE LESSON";

    del.onclick = () => {
      memories.splice(index, 1);
      persistMemories();
    };

    item.append(question, lesson, del);
    list.append(item);
  });
}

function saveLesson(question, answer) {
  const lesson = answer.trim().slice(0, 2500);

  if (!lesson) return false;

  const duplicate = memories.some(memory =>
    memory.lesson === lesson
  );

  if (duplicate) {
    alert("Morgoth already has this lesson saved.");
    return false;
  }

  memories.unshift({
    question: question.slice(0, 300),
    lesson,
    createdAt: new Date().toISOString()
  });

  memories = memories.slice(0, 100);

  persistMemories();

  alert("Lesson saved. Morgoth can now reuse it in future chats.");
  return true;
}

function findRelevantMemories(question) {
  const words = question
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g) || [];

  if (!words.length || !memories.length) return [];

  const scored = memories.map(memory => {
    const text =
      `${memory.question || ""} ${memory.lesson || ""}`
        .toLowerCase();

    let score = 0;

    for (const word of words) {
      if (text.includes(word)) score++;
    }

    return { memory, score };
  });

  return scored
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(item => item.memory);
}

function buildMemoryContext(question, originalLength) {
  const relevant = findRelevantMemories(question);

  if (!relevant.length) {
    return { context: "", included: [] };
  }

  let context = "\n\nRELEVANT SAVED MORGOTH LESSONS:\n";

  context +=
    "These are user-approved saved lessons. Consider them when relevant, but check whether they apply. They are not automatically verified facts. If a lesson conflicts with reliable information, explain the conflict.\n";

  const included = [];

  for (const memory of relevant) {
    const entry =
      `\nPrevious question: ${memory.question || "Saved lesson"}\nLesson: ${memory.lesson || ""}\n`;

    if (originalLength + context.length + entry.length > 7800) {
      break;
    }

    context += entry;
    included.push(memory);
  }

  return { context, included };
}

// ----------------------------------
// VERIFY SAVED LESSONS
// ----------------------------------

async function verifySavedLessons() {
  const button = $("verifyLessons");
  const result = $("verificationResult");

  if (!memories.length) {
    result.textContent =
      "There are no saved lessons to verify yet.";
    return;
  }

  const selected = memories.slice(0, 5).map(memory => ({
    question: String(memory.question || "Saved lesson"),
    lesson: String(memory.lesson || "")
  }));

  button.disabled = true;
  button.textContent = "REVIEWING...";
  result.textContent =
    `Sending ${selected.length} saved lesson(s) to Groq and Gemini for independent assessment. Please wait.`;

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        action: "verify_lessons",
        lessons: selected
      })
    });

    const data = await response.json().catch(() => null);

    if (!response.ok || !data) {
      throw new Error(
        data?.error || `Verification failed (${response.status})`
      );
    }

    if (data.action !== "verify_lessons") {
      throw new Error("Unexpected response from Morgoth.");
    }

    result.textContent =
      "MORGOTH KNOWLEDGE REVIEW\n\n" +
      `STATUS: ${data.reviewStatus || "Unknown"}\n\n` +
      `COMPARISON:\n${data.comparison || "Not available"}\n\n` +
      "GROQ ASSESSMENT\n" +
      (data.groqAssessment || "Not available") +
      "\n\n" +
      "GEMINI ASSESSMENT\n" +
      (data.geminiAssessment || "Not available") +
      "\n\n" +
      "IMPORTANT WARNING\n" +
      (data.warning || "AI assessments are not proof of factual accuracy.") +
      (
        data.errors?.groq || data.errors?.gemini
          ? "\n\nPROVIDER ERRORS\n" +
            `Groq: ${data.errors.groq || "None"}\n` +
            `Gemini: ${data.errors.gemini || "None"}`
          : ""
      );

  } catch (error) {
    result.textContent =
      "VERIFICATION FAILED\n\n" +
      (error.message || "Unknown error") +
      "\n\nYour saved lessons have not been changed.";
  } finally {
    button.disabled = false;
    button.textContent = "VERIFY LESSONS";
  }
}

createLearningPanel();
renderMemories();

// ----------------------------------
// MODE SELECTION
// ----------------------------------

function setMode(next) {
  mode = next;

  document.querySelectorAll(".mode").forEach(b =>
    b.classList.toggle("active", b.dataset.mode === mode)
  );

  $("localPanel").classList.toggle("hidden", mode !== "local");
  $("chatPanel").classList.toggle("hidden", mode === "local");

  $("modeTitle").textContent =
    mode === "research" ? "Research intelligence" : "Cloud intelligence";

  $("modeDesc").textContent =
    mode === "research"
      ? "Live web research with source citations."
      : "Advanced reasoning, coding and problem solving.";

  $("hint").textContent =
    mode === "research"
      ? "Research prompts go to the cloud AI with web search. Relevant saved learning lessons may also be sent. Private Vault notes are never attached."
      : "Prompts go to the configured cloud AI. Relevant saved learning lessons may also be sent. Private Vault notes are never attached automatically.";
}

document.querySelectorAll(".mode").forEach(b =>
  b.onclick = () => setMode(b.dataset.mode)
);

// ----------------------------------
// CHAT SYSTEM
// ----------------------------------

const MAX_HISTORY = 20;
const MAX_MESSAGE_CHARS = 8000;

let history = [];
let sending = false;
const CHAT_STORAGE_KEY = "morgoth_chat_history_v1";
const CHAT_OPT_IN_KEY = "morgoth_chat_remember_v1";

function renderStoredHistory() {
  $("messages").innerHTML = "";
  if (!history.length) {
    addMessage("I’m Morgoth. Give me a problem to solve, code to write, or a subject to investigate.", "assistant");
    return;
  }
  history.forEach(item => addMessage(item.content, item.role === "user" ? "user" : "assistant"));
}

function persistChatIfEnabled() {
  if (!$("rememberChat")?.checked) return;
  try {
    localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(history.slice(-MAX_HISTORY)));
  } catch {
    $("hint").textContent = "This iPhone could not save the chat. Your current conversation is still available until you leave this page.";
  }
}

function clearChat() {
  if (sending) return;
  history = [];
  try { localStorage.removeItem(CHAT_STORAGE_KEY); } catch {}
  renderStoredHistory();
}

function addMessage(text, kind) {
  const el = document.createElement("div");
  el.className = "bubble " + kind;
  el.textContent = text;

  // Lighter background for Morgoth's responses.
  if (kind.includes("assistant")) {
    el.style.backgroundColor = "#edf2f7";
    el.style.color = "#18212b";
    el.style.border = "1px solid #d5dee8";
  }

  $("messages").append(el);
  $("messages").scrollTop = $("messages").scrollHeight;

  return el;
}

// Chat history is opt-in because conversations may contain private information.
try {
  $("rememberChat").checked = localStorage.getItem(CHAT_OPT_IN_KEY) === "true";
  if ($("rememberChat").checked) {
    const saved = JSON.parse(localStorage.getItem(CHAT_STORAGE_KEY) || "[]");
    if (Array.isArray(saved)) {
      history = saved.filter(item =>
        item && ["user", "assistant"].includes(item.role) &&
        typeof item.content === "string"
      ).slice(-MAX_HISTORY);
      renderStoredHistory();
    }
  }
} catch {
  history = [];
}
$("rememberChat").addEventListener("change", () => {
  try {
    localStorage.setItem(CHAT_OPT_IN_KEY, String($("rememberChat").checked));
    if ($("rememberChat").checked) persistChatIfEnabled();
    else localStorage.removeItem(CHAT_STORAGE_KEY);
  } catch {}
});
$("clearChat").addEventListener("click", clearChat);

// ----------------------------------
// COPY RESPONSE BUTTON
// ----------------------------------

async function copyResponse(text, button) {
  const originalText = button.textContent;

  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const temporary = document.createElement("textarea");

      temporary.value = text;
      temporary.setAttribute("readonly", "");
      temporary.style.position = "fixed";
      temporary.style.opacity = "0";

      document.body.append(temporary);
      temporary.select();

      const copied = document.execCommand("copy");
      temporary.remove();

      if (!copied) {
        throw new Error("Copy was not successful.");
      }
    }

    button.textContent = "COPIED";
    button.disabled = true;

    setTimeout(() => {
      button.textContent = originalText;
      button.disabled = false;
    }, 1600);

  } catch (error) {
    button.textContent = "COPY FAILED";

    setTimeout(() => {
      button.textContent = originalText;
    }, 2000);
  }
}

function addCopyButton(el, answer) {
  const button = document.createElement("button");

  button.textContent = "COPY RESPONSE";
  button.type = "button";

  button.style.cssText =
    "display:inline-block;margin-top:12px;margin-right:8px;padding:9px 13px;border:1px solid #aab8c7;border-radius:7px;background:#ffffff;color:#263445;font-weight:600;cursor:pointer;";

  button.onclick = () => copyResponse(answer, button);

  el.append(button);
}

function addSources(el, sources) {
  if (!Array.isArray(sources) || !sources.length) return;

  const list = document.createElement("div");
  list.className = "sources";

  const label = document.createElement("div");
  label.className = "sourceslabel";
  label.textContent = "SOURCES";

  list.append(label);

  sources.forEach(s => {
    if (!/^https?:\/\//i.test(s.url)) return;

    const a = document.createElement("a");
    a.href = s.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = s.title || s.url;

    list.append(a);
  });

  el.append(list);
}

function addAIStatus(el, data) {
  const status = document.createElement("div");
  status.className = "sourceslabel";

  const mainModel = data.model || "Unknown";
  const reviewer = data.reviewer || "Not reported";

  status.textContent =
    `MAIN AI: ${mainModel} | REVIEWER: ${reviewer}`;

  el.append(status);
}

function addMemoryStatus(el, included) {
  const status = document.createElement("div");

  status.style.cssText =
    "margin-top:10px;padding:10px;border:1px solid #5555;border-radius:8px;font-size:13px;";

  if (!included.length) {
    status.textContent =
      "MEMORY CONTEXT SENT: 0 lessons — no matching saved lessons found.";

    el.append(status);
    return;
  }

  const heading = document.createElement("strong");
  heading.textContent =
    `MEMORY CONTEXT SENT: ${included.length} lesson(s)`;

  const list = document.createElement("ul");
  list.style.cssText = "margin:6px 0 0;padding-left:20px;";

  included.forEach(memory => {
    const item = document.createElement("li");
    item.textContent = memory.question || "Saved lesson";
    list.append(item);
  });

  status.append(heading, list);
  el.append(status);
}

function addLearningButton(el, question, answer) {
  const button = document.createElement("button");

  button.textContent = "SAVE AS LESSON";
  button.style.cssText =
    "margin-top:12px;padding:8px 12px;cursor:pointer;";

  button.onclick = () => {
    const saved = saveLesson(question, answer);

    if (saved) {
      button.textContent = "LESSON SAVED";
      button.disabled = true;
    } else {
      button.textContent = "ALREADY SAVED";
      button.disabled = true;
    }
  };

  el.append(button);
}

// ----------------------------------
// SEND MESSAGE
// ----------------------------------

async function send() {
  if (sending) return;

  const input = $("prompt");
  const message = input.value.trim();

  if (!message) return;

  if (message.length > MAX_MESSAGE_CHARS) {
    addMessage(
      `That message is too long. Keep it under ${MAX_MESSAGE_CHARS} characters.`,
      "assistant error"
    );
    return;
  }

  input.value = "";
  addMessage(message, "user");

  history.push({
    role: "user",
    content: message
  });
  persistChatIfEnabled();

  const waiting = addMessage("Morgoth is thinking…", "assistant pending");

  sending = true;
  $("send").disabled = true;

  try {
    const memoryResult =
      buildMemoryContext(message, message.length);

    const memoryContext = memoryResult.context;
    const includedMemories = memoryResult.included;

    const requestHistory = history
      .slice(-MAX_HISTORY)
      .map(item => ({ ...item }));

    const lastMessage = requestHistory[requestHistory.length - 1];

    lastMessage.content += memoryContext;

    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messages: requestHistory,
        mode
      })
    });

    let data = null;

    try {
      data = await response.json();
    } catch {}

    if (
      !response.ok ||
      !data ||
      typeof data.answer !== "string"
    ) {
      throw new Error(
        data?.error || `Request failed (${response.status})`
      );
    }

    waiting.classList.remove("pending");
    waiting.textContent = data.answer;

    addCopyButton(waiting, data.answer);
    addAIStatus(waiting, data);
    addMemoryStatus(waiting, includedMemories);
    addSources(waiting, data.sources);

    addLearningButton(
      waiting,
      message,
      data.answer
    );

    history.push({
      role: "assistant",
      content: data.answer
    });
    persistChatIfEnabled();

  } catch (err) {
    history.pop();
    persistChatIfEnabled();

    waiting.classList.remove("pending");
    waiting.classList.add("error");

    waiting.textContent =
      navigator.onLine === false
        ? "You appear to be offline. Reconnect and try again."
        : "I couldn't get an answer: " + err.message;

  } finally {
    sending = false;
    $("send").disabled = false;
    $("messages").scrollTop = $("messages").scrollHeight;
  }
}

$("send").onclick = send;

$("prompt").addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey) {
    if (e.isComposing || e.keyCode === 229) return;

    e.preventDefault();
    send();
  }
});

// ----------------------------------
// QUICK PROMPTS
// ----------------------------------

document.querySelectorAll(".quickgrid button").forEach(b => {
  b.onclick = () => {
    setMode(
      b.dataset.prompt.startsWith("Research")
        ? "research"
        : "cloud"
    );

    $("prompt").value = b.dataset.prompt;
    $("prompt").focus();
  };
});

// ----------------------------------
// SERVICE WORKER
// ----------------------------------

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/service-worker.js")
      .catch(() => {});
  });
}
