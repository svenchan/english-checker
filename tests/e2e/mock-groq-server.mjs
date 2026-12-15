// A tiny OpenAI-compatible mock for the Groq endpoint. The app points here
// through GROQ_BASE_URL so end-to-end tests never reach the real Groq API or
// depend on a live model. It returns deterministic feedback from the student
// text, so a test can assert a stable score and mistake list.

import { createServer } from "node:http";

const DEFAULT_PORT = 9333;

function readPort(args) {
  const flag = args.indexOf("--port");
  if (flag !== -1 && args[flag + 1]) return Number(args[flag + 1]);
  const env = process.env.MOCK_GROQ_PORT;
  if (env && /^\d+$/.test(env)) return Number(env);
  return DEFAULT_PORT;
}

const MODEL = "openai/gpt-oss-20b";

/**
 * Deterministic grammar mistake: a bare "like" used where third-person
 * singular "likes" is needed. Tests submit text containing that word.
 */
function grammarMistakes(text) {
  const match = /\blike\b/.exec(text);
  if (!match) return [];
  return [
    {
      original: match[0],
      corrected: "likes",
      explanation: "主語が三人称単数のとき、動詞には s をつけて likes にするよ。",
      type: "grammar"
    }
  ];
}

function extractStudentText(body) {
  const raw = typeof body === "string" ? body : JSON.stringify(body ?? {});
  const match = /<student_text>\n?([\s\S]*?)\n?<\/student_text>/.exec(raw);
  if (!match) return "";
  return match[1].trim();
}

function chatCompletion(body) {
  const text = extractStudentText(body);
  const mistakes = grammarMistakes(text);
  const content = JSON.stringify({ mistakes });
  return {
    model: MODEL,
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 12, completion_tokens: 24, total_tokens: 36 }
  };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method === "GET" && url.pathname === "/health") {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "POST" && url.pathname.endsWith("/chat/completions")) {
    const raw = await readBody(req);
    let parsed = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = {};
    }
    sendJson(res, 200, chatCompletion(parsed));
    return;
  }

  sendJson(res, 404, { error: { message: "not found" } });
});

const port = readPort(process.argv.slice(2));
server.listen(port, () => {
  console.log(`mock-groq-server listening on http://127.0.0.1:${port}`);
});
