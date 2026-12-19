
const $ = (id) => document.getElementById(id);

let mode = "local";
let notes = JSON.parse(localStorage.getItem("morgoth_notes") || "[]");

function renderNotes() {
  $("notes").innerHTML = "";

  if (!notes.length) {
    $("notes").innerHTML =
      '<div class="hint">Your private vault is empty. Add a note above.</div>';
    return;
  }

  notes.forEach((note, index) => {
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

$("saveNote").onclick = () => {
  const v = $("noteInput").value.trim();
  if (!v) return;

  notes.unshift(v);
  $("noteInput").value = "";
  persistNotes();
};

renderNotes();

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
      ? "Your prompt is sent to the cloud AI with web search enabled. Private Vault notes are never attached."
      : "Your prompt is sent to the configured cloud AI. Private Vault notes are never attached automatically.";
}

document.querySelectorAll(".mode").forEach(b =>
  b.onclick = () => setMode(b.dataset.mode)
);

const MAX_HISTORY = 20;
const MAX_MESSAGE_CHARS = 8000;

let history = [];
let sending = false;

function addMessage(text, kind) {
  const el = document.createElement("div");
  el.className = "bubble " + kind;
  el.textContent = text;

  $("messages").append(el);
  $("messages").scrollTop = $("messages").scrollHeight;

  return el;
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

  const waiting = addMessage("Morgoth is thinking…", "assistant pending");

  sending = true;
  $("send").disabled = true;

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messages: history.slice(-MAX_HISTORY),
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

    addAIStatus(waiting, data);
    addSources(waiting, data.sources);

    history.push({
      role: "assistant",
      content: data.answer
    });

  } catch (err) {
    history.pop();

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

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/service-worker.js")
      .catch(() => {});
  });
}
