import { reportAiCall } from "./usage.js";
// backend/src/services/ai/groq.service.js
//
// Groq provider (OpenAI-compatible REST, no SDK dependency). Used by the AI
// layer in anthropic.service.js according to which provider keys are set.
// Configure with GROQ_API_KEY (+ optional GROQ_MODEL) in backend/.env.
//
// MODEL NAMES GO STALE. Groq retires hosted models on a rolling basis — the
// earlier defaults (`llama-3.3-70b-versatile`, then
// `meta-llama/llama-4-maverick-17b-128e-instruct` in Nov 2026) were
// decommissioned and 404'd every call, which silently fell through to the rate-limited Gemini key
// (see the fallthrough in anthropic.service.js). If AI calls start failing
// with a 404 / "model does not exist", set GROQ_MODEL in backend/.env to a
// current one from https://console.groq.com/docs/models.
export const GROQ_DEFAULT_MODEL = "openai/gpt-oss-120b";
const GROQ_MODEL = () => process.env.GROQ_MODEL || GROQ_DEFAULT_MODEL;
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
// Per-request deadline. Must stay well under the frontend's upload timeout so a
// stalled provider surfaces as a fast, clear failure instead of a hung request.
const REQUEST_TIMEOUT_MS = Number(process.env.GROQ_TIMEOUT_MS || 25000);

export function groqAvailable() {
  return Boolean(process.env.GROQ_API_KEY);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Text completion via Groq chat completions. Mirrors completeText's contract
 * (prompt + optional system + max tokens -> trimmed text).
 *
 * opts.json: force valid JSON output (response_format json_object) — REQUIRED
 * by callers that parse the reply; open models drift into markdown otherwise.
 * Retries 429/503 with backoff like the other providers.
 */
export async function groqCompleteText(prompt, system, maxTokens = 3000, opts = {}) {
  if (!groqAvailable()) throw new Error("GROQ_API_KEY not set");

  // Groq's json_object mode REJECTS the request (400) unless the word "json"
  // literally appears somewhere in the messages. Guarantee it regardless of
  // how the caller's prompt is worded.
  let sys = system;
  if (opts.json && !/json/i.test(`${system || ""} ${prompt}`)) {
    sys = `${system ? system + "\n\n" : ""}Respond with valid JSON only.`;
  }

  const body = {
    model: GROQ_MODEL(),
    max_tokens: maxTokens,
    messages: [
      ...(sys ? [{ role: "system", content: sys }] : []),
      { role: "user", content: prompt },
    ],
    ...(opts.json ? { response_format: { type: "json_object" } } : {}),
    // gpt-oss models reason before answering, and that reasoning counts
    // against max_tokens. "low" keeps it short so the answer isn't cut off.
    ...(/^openai\/gpt-oss/.test(GROQ_MODEL()) ? { reasoning_effort: "low" } : {}),
  };

  const MAX_ATTEMPTS = 3;
  let lastErr;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    // HARD TIMEOUT. Without this a stalled Groq connection hangs forever and
    // takes the whole caller with it — a resume upload sat open past 100s with
    // no response and no error until the browser gave up ("The server took too
    // long to respond"). Never issue a provider request without a deadline.
    let res;
    try {
      res = await fetch(GROQ_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      // Timeout / network error — retry, then give up so the caller can fall
      // through to the next provider instead of blocking.
      lastErr = new Error(
        e.name === "TimeoutError" || e.name === "AbortError"
          ? `Groq request timed out after ${REQUEST_TIMEOUT_MS}ms`
          : `Groq request failed: ${e.message}`,
      );
      if (attempt < MAX_ATTEMPTS - 1) {
        await sleep(2000);
        continue;
      }
      throw lastErr;
    }

    if (res.status === 429 || res.status === 503) {
      // Groq sends retry-after on rate limits; honor it, else back off. Cap the
      // wait so a long retry-after can't stall the request past the caller's
      // own timeout.
      const retryAfter = Number(res.headers.get("retry-after")) || 0;
      lastErr = new Error(`Groq ${res.status}`);
      if (attempt === MAX_ATTEMPTS - 1) break;
      await sleep(Math.min(retryAfter || 3 * 2 ** attempt, 10) * 1000);
      continue;
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`Groq ${res.status}: ${detail.slice(0, 200)}`);
    }

    const data = await res.json();
    const text = (data.choices?.[0]?.message?.content || "").trim();
    if (!text) throw new Error("Groq returned an empty response");
    // Reported here rather than in the caller: only this scope knows which
    // model the request actually used.
    await reportAiCall({
      provider: "groq",
      model: data.model || GROQ_MODEL(),
      inputTokens: data.usage?.prompt_tokens,
      outputTokens: data.usage?.completion_tokens,
    });
    return text;
  }
  throw lastErr;
}
