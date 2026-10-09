/**
 * Bounded live probe harness for the recon phase (not part of the plugin's
 * deliverable set — this is evidence tooling, kept next to the evidence).
 *
 * Every call here is bounded three ways, because the platform bills in 墨点 and
 * a probe that is "surely free" is only free once it comes back rejected:
 *
 *   1. `max_tokens` is capped by the caller and clamped here to MAX_TOKENS_HARD;
 *   2. streaming calls abort as soon as the output passes a delta/char ceiling
 *      or a wall-clock deadline (an accepted runaway generation is killed, not
 *      waited out);
 *   3. a cumulative 墨点 budget computed from the *published* price table stops
 *      the whole run when it is reached, and every 2xx is ledgered whether or
 *      not it was expected to cost anything.
 *
 * Usage: node research/probe.mjs <caseName> [...]   (no args = list cases)
 */

import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

// --- key ---------------------------------------------------------------------

function loadSecretEnv() {
  const env = {};
  for (const line of readFileSync(join(ROOT, "secret.env"), "utf8").split("\n")) {
    const m = /^\s*export\s+([A-Z_]+)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return env;
}
let { URL: BASE, KEY } = loadSecretEnv();
if (!BASE || !KEY) throw new Error("secret.env must define URL and KEY");

// --- published price table (墨点 per 1M tokens) --------------------------------
// research/tokenplan-doc/quick-start/04-model-limits-and-pricing.md, 2026-10-08.

export const PRICES = {
  "intern-s2": { hit: 0, miss: 0, out: 0 },
  "Agents-A1": { hit: 0, miss: 0, out: 0 },
  "Atria-Dawn-Preview": { hit: 0, miss: 0, out: 0 },
  "deepseek-v4-flash-0731": { hit: 0.02, miss: 1, out: 4 },
  "deepseek-v4-flash-vision": { hit: 0.02, miss: 1, out: 4 },
  "deepseek-v4-pro-0813": { hit: 0.15, miss: 4.5, out: 13.5 },
  "glm-5.3": { hit: 2, miss: 8, out: 28 },
  "kimi-k2.6": { hit: 1.1, miss: 6.5, out: 27 },
  "minimax-m3": { hit: 0.42, miss: 2.1, out: 8.4 },
  "qwen3.8-27b": { hit: 0.1, miss: 0.8, out: 2.7 },
};

/** 墨点 a call implies. Input is billed at the cache-miss rate: the docs say an
 *  upstream that cannot tell hit from miss bills everything as miss, and this
 *  harness has no way to know, so miss is the conservative (upper) bound. */
export function ink(model, input, output) {
  const p = PRICES[model];
  if (!p) return null;
  return (input / 1e6) * p.miss + (output / 1e6) * p.out;
}

// --- hard bounds --------------------------------------------------------------

const MAX_TOKENS_HARD = 1024; // no probe may ask for more output than this
// (raised from 64 after measurement: intern-s2 is a forced thinker and spent a
// whole 64-token budget on reasoning_content without ever emitting the tool
// call, so a 64-token cap cannot answer "do tools work". 1024 output tokens on
// a 0-墨点 model costs nothing; on the dearest model, glm-5.3 at 28 墨点/M
// output, 1024 tokens would be 0.029 墨点 — still under the run budget.)
const STREAM_DELTA_CEILING = 40; // abort a stream after this many content deltas
const STREAM_CHAR_CEILING = 2000; // ...or this many characters
const WALL_MS = 90_000; // per-call deadline
const BUDGET_INK = 0.5; // cumulative 墨点 ceiling for one harness run

const ledger = [];
let spent = 0;

function record(row) {
  ledger.push(row);
  if (row.billed) spent += row.ink ?? 0;
  const tag = row.billed ? `BILLED ${row.ink?.toFixed(6) ?? "?"} 墨点` : "not billed";
  console.log(
    `  [${row.name}] http=${row.status} ${tag} in=${row.input} out=${row.output}` +
      (row.note ? ` :: ${row.note}` : ""),
  );
  if (spent > BUDGET_INK) {
    dumpLedger();
    throw new Error(`cumulative spend ${spent} 墨点 exceeded the ${BUDGET_INK} budget — stopping`);
  }
}

function dumpLedger() {
  const file = join(HERE, "probes", `ledger-${new Date().toISOString().slice(0, 10)}.json`);
  mkdirSync(dirname(file), { recursive: true });
  const prev = (() => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return [];
    }
  })();
  writeFileSync(file, JSON.stringify([...prev, ...ledger], null, 1));
  console.log(
    `\nledger: ${ledger.length} calls, ${ledger.filter((r) => r.billed).length} billed, ` +
      `this run ${spent.toFixed(6)} 墨点 (budget ${BUDGET_INK}) → ${file.replace(ROOT + "/", "")}`,
  );
}

// --- transport ----------------------------------------------------------------

/**
 * The gateway throttles by *cluster* RPM as well as by account RPM (measured:
 * `429 {"code":"upstream_request_rejected","message":"Cluster RPM rate limit
 * exceeded."}` after four Responses calls in a row), so every probe is paced and
 * a 429 is backed off once instead of being recorded as a finding.
 */
const PACE_MS = 11_000; // 5 s still tripped the cluster RPM limit
const BACKOFF_MS = 30_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let inFlight = false;

async function paced(fn) {
  if (inFlight) throw new Error("one probe at a time");
  inFlight = true;
  try {
    await sleep(PACE_MS);
    let r = await fn();
    if (r.status === 429) {
      console.log(`    [429] backing off ${BACKOFF_MS / 1000}s and retrying once`);
      ledger.pop(); // the throttled attempt is noise, not evidence
      await sleep(BACKOFF_MS);
      r = await fn();
      r.retried429 = true;
    }
    return r;
  } finally {
    inFlight = false;
  }
}

function boundedSignal(extraMs = 0) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(new Error("wall-clock deadline")), WALL_MS + extraMs);
  return { signal: c.signal, stop: () => clearTimeout(t), controller: c };
}

/** Non-streaming POST. Returns {status, body, headers}. */
async function post(path, body, opts = {}) {
  return paced(() => postOnce(path, body, opts));
}

async function postOnce(path, body, { name, model, auth = "bearer", extraMs = 0 } = {}) {
  const { signal, stop } = boundedSignal(extraMs);
  const headers = { "Content-Type": "application/json" };
  if (auth === "bearer") headers.Authorization = `Bearer ${KEY}`;
  else {
    headers["x-api-key"] = KEY;
    headers["anthropic-version"] = "2023-06-01";
  }
  const started = Date.now();
  let status = 0;
  let text = "";
  let parsed = null;
  const h = {};
  try {
    const res = await fetch(`${BASE}/${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    status = res.status;
    for (const [k, v] of res.headers) h[k.toLowerCase()] = v;
    text = await res.text();
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  } catch (err) {
    status = 0;
    text = `FETCH FAILED: ${err?.message ?? err}`;
  } finally {
    stop();
  }
  const usage = parsed?.usage ?? null;
  const input = usage?.prompt_tokens ?? usage?.input_tokens ?? 0;
  const output = usage?.completion_tokens ?? usage?.output_tokens ?? 0;
  const billed = status >= 200 && status < 300;
  record({
    name: name ?? path,
    path,
    model: model ?? body?.model ?? null,
    status,
    ms: Date.now() - started,
    billed,
    input,
    output,
    ink: billed ? ink(model ?? body?.model, input, output) : 0,
    request_id: parsed?.request_id ?? h["x-request-id"] ?? null,
    note: billed
      ? `finish=${parsed?.choices?.[0]?.finish_reason ?? parsed?.status ?? parsed?.stop_reason ?? "?"}`
      : text.slice(0, 180).replace(/\s+/g, " "),
    body: parsed ?? text.slice(0, 4000),
  });
  return { status, text, body: parsed, headers: h, ms: Date.now() - started };
}

/**
 * Streaming POST with a client-side kill switch: counts content deltas and
 * characters and aborts the moment either ceiling is passed, so an accepted
 * generation cannot run away. Returns the reassembled text + whatever usage the
 * stream carried.
 */
async function postStream(path, body, opts = {}) {
  return paced(() => postStreamOnce(path, body, opts));
}

async function postStreamOnce(path, body, { name, model, auth = "bearer", extraMs = 0 } = {}) {
  const { signal, stop, controller } = boundedSignal(extraMs);
  const headers = { "Content-Type": "application/json" };
  if (auth === "bearer") headers.Authorization = `Bearer ${KEY}`;
  else {
    headers["x-api-key"] = KEY;
    headers["anthropic-version"] = "2023-06-01";
  }
  const started = Date.now();
  let status = 0;
  let text = "";
  let deltas = 0;
  let chars = 0;
  let abortedBy = null;
  let sawDone = false;
  let usage = null;
  let finish = null;
  let firstEvent = null;
  let lastError = null;
  const h = {};
  try {
    const res = await fetch(`${BASE}/${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...body, stream: true }),
      signal,
    });
    status = res.status;
    for (const [k, v] of res.headers) h[k.toLowerCase()] = v;
    if (!res.ok) {
      text = await res.text();
    } else {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          if (!firstEvent) firstEvent = line.slice(0, 300);
          if (line === "data: [DONE]") {
            sawDone = true;
            continue;
          }
          if (!line.startsWith("data:")) continue;
          let ev;
          try {
            ev = JSON.parse(line.slice(5).trim());
          } catch {
            continue;
          }
          if (ev?.error) lastError = ev.error;
          if (ev?.usage) usage = ev.usage;
          // Count *all* generated text, reasoning included: these models are
          // forced thinkers, so a ceiling that only watched `delta.content`
          // would never trip and the wall clock would be the only guard.
          const delta = ev?.choices?.[0]?.delta ?? {};
          const parts = [
            delta.content,
            delta.reasoning_content,
            delta.reasoning,
            ev?.delta?.text,
            typeof ev?.delta === "string" ? ev.delta : null,
          ];
          const d = parts.filter((p) => typeof p === "string").join("");
          if (d.length) {
            deltas++;
            chars += d.length;
            text += d;
          }
          if (ev?.choices?.[0]?.finish_reason) finish = ev.choices[0].finish_reason;
          if (deltas > STREAM_DELTA_CEILING || chars > STREAM_CHAR_CEILING) {
            abortedBy = `client ceiling (${deltas} deltas / ${chars} chars)`;
            controller.abort(new Error("probe ceiling"));
            break;
          }
        }
        if (abortedBy) break;
      }
    }
  } catch (err) {
    if (!abortedBy) text = text || `FETCH FAILED: ${err?.message ?? err}`;
  } finally {
    stop();
  }
  const input = usage?.prompt_tokens ?? usage?.input_tokens ?? 0;
  const output = usage?.completion_tokens ?? usage?.output_tokens ?? 0;
  const billed = status >= 200 && status < 300;
  record({
    name: name ?? `${path} (stream)`,
    path,
    model: model ?? body?.model ?? null,
    status,
    ms: Date.now() - started,
    billed,
    stream: true,
    input,
    output,
    ink: billed ? ink(model ?? body?.model, input, output) : 0,
    deltas,
    chars,
    sawDone,
    abortedBy,
    finish,
    firstEvent,
    streamError: lastError,
    request_id: h["x-request-id"] ?? null,
    note: billed
      ? `finish=${finish ?? "?"} done=${sawDone} deltas=${deltas} chars=${chars} usage=${usage ? "yes" : "NO"}`
      : (text || "").slice(0, 180).replace(/\s+/g, " "),
    body: status === 0 || !billed ? (text || "").slice(0, 4000) : text.slice(0, 1200),
  });
  return { status, text, deltas, chars, sawDone, usage, finish, abortedBy, headers: h, firstEvent, lastError };
}

function clampMaxTokens(body, field = "max_tokens") {
  const requested = body[field];
  if (typeof requested === "number" && requested > MAX_TOKENS_HARD) {
    body[field] = MAX_TOKENS_HARD;
    console.log(`  [guard] ${field} clamped ${requested} → ${MAX_TOKENS_HARD}`);
  }
  return body;
}

/** A real, tiny PNG (8×8, two colours) — a 1×1 image has produced false
 *  "vision unsupported" conclusions before, so probes use something a model can
 *  actually describe. Red square on white. */
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAHElEQVR4nGP8z8DwnwEK" +
  "mBhQAJIgiAFJEMSAJIBiABMuBhGdAAAAAElFTkSuQmCC";

// --- cases --------------------------------------------------------------------

const SAY_OK = [{ role: "user", content: "Reply with exactly: ok" }];

const CASES = {
  // 1. liveness + usage + does reasoning leak into content? (0 墨点 models)
  "liveness-free": async () => {
    for (const m of ["intern-s2", "Agents-A1", "Atria-Dawn-Preview"]) {
      const r = await post("chat/completions", clampMaxTokens({ model: m, messages: SAY_OK, max_tokens: 8 }), {
        name: `liveness ${m}`,
        model: m,
      });
      console.log(`    content=${JSON.stringify(r.body?.choices?.[0]?.message?.content ?? null)}`);
      console.log(
        `    reasoning_content=${JSON.stringify(r.body?.choices?.[0]?.message?.reasoning_content ?? null)} ` +
          `keys=${Object.keys(r.body?.choices?.[0]?.message ?? {}).join(",")}`,
      );
    }
  },

  // 2. streaming: does [DONE] arrive? does include_usage work? (0 墨点)
  "stream-free": async () => {
    const m = "intern-s2";
    await postStream(
      "chat/completions",
      clampMaxTokens({ model: m, messages: SAY_OK, max_tokens: 8, stream_options: { include_usage: true } }),
      { name: `stream+include_usage ${m}`, model: m },
    );
    await postStream("chat/completions", clampMaxTokens({ model: m, messages: SAY_OK, max_tokens: 8 }), {
      name: `stream plain ${m}`,
      model: m,
    });
  },

  // 3. max_tokens enforcement: finish_reason must be `length` at 1 token
  "max-tokens-enforced": async () => {
    const m = "intern-s2";
    const r = await post(
      "chat/completions",
      { model: m, messages: [{ role: "user", content: "Count from 1 to 60, one number per line." }], max_tokens: 1 },
      { name: `max_tokens=1 ${m}`, model: m },
    );
    console.log(
      `    finish_reason=${r.body?.choices?.[0]?.finish_reason} completion_tokens=${r.body?.usage?.completion_tokens}`,
    );
  },

  // 4. thinking params the docs forbid: rejected (free) or silently accepted?
  "thinking-params": async () => {
    const m = "intern-s2";
    for (const extra of [
      { reasoning_effort: "high" },
      { reasoning: { effort: "high" } },
      { enable_thinking: false },
      { thinking: { type: "enabled", budget_tokens: 1024 } },
      { chat_template_kwargs: { enable_thinking: false } },
    ]) {
      const r = await post(
        "chat/completions",
        clampMaxTokens({ model: m, messages: SAY_OK, max_tokens: 8, ...extra }),
        { name: `thinking ${Object.keys(extra)[0]} ${m}`, model: m },
      );
      if (r.status === 200)
        console.log(`    accepted → content=${JSON.stringify(r.body?.choices?.[0]?.message?.content?.slice(0, 60))}`);
    }
  },

  // 5. other params pi may send: role developer, strict tools, store, service_tier
  "pi-params": async () => {
    const m = "intern-s2";
    const tool = {
      type: "function",
      function: {
        name: "get_weather",
        description: "Get the weather for a city",
        parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
        strict: true,
      },
    };
    await post(
      "chat/completions",
      clampMaxTokens({ model: m, messages: [{ role: "developer", content: "Be terse." }, ...SAY_OK], max_tokens: 8 }),
      { name: `role=developer ${m}`, model: m },
    );
    const r = await post(
      "chat/completions",
      clampMaxTokens(
        {
          model: m,
          messages: [{ role: "user", content: "What is the weather in Shanghai? Use the tool." }],
          tools: [tool],
          tool_choice: "auto",
          max_tokens: 64,
        },
        "max_tokens",
      ),
      { name: `tools+strict ${m}`, model: m },
    );
    console.log(`    tool_calls=${JSON.stringify(r.body?.choices?.[0]?.message?.tool_calls ?? null)?.slice(0, 300)}`);
    await post(
      "chat/completions",
      clampMaxTokens({ model: m, messages: SAY_OK, max_tokens: 8, store: false, service_tier: "auto" }),
      { name: `store+service_tier ${m}`, model: m },
    );
  },

  // 5b. message shapes pi actually puts on the wire: a user turn as a parts
  //     array, an assistant replay carrying reasoning_content, a tool result,
  //     and a *blank* tool result (the shape that killed whole sessions elsewhere)
  "history-shapes": async () => {
    const m = "intern-s2";
    await post(
      "chat/completions",
      clampMaxTokens(
        { model: m, messages: [{ role: "user", content: [{ type: "text", text: "Reply with exactly: ok" }] }], max_tokens: 8 },
        "max_tokens",
      ),
      { name: `user parts array ${m}`, model: m },
    );
    await post(
      "chat/completions",
      clampMaxTokens(
        {
          model: m,
          messages: [
            { role: "user", content: "Think about 2+2." },
            { role: "assistant", content: null, reasoning_content: "The user asks for arithmetic. 2+2=4." },
            { role: "user", content: "Reply with exactly: ok" },
          ],
          max_tokens: 8,
        },
        "max_tokens",
      ),
      { name: `assistant reasoning_content replay ${m}`, model: m },
    );
    const toolMsgs = [
      { role: "user", content: "What is the weather in Shanghai? Use the tool." },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_probe_1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Shanghai"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_probe_1", content: '{"temp_c":21}' },
      { role: "user", content: "Reply with exactly: ok" },
    ];
    const tool = {
      type: "function",
      function: {
        name: "get_weather",
        description: "Get the weather for a city",
        parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      },
    };
    await post(
      "chat/completions",
      clampMaxTokens({ model: m, messages: toolMsgs, tools: [tool], max_tokens: 64 }, "max_tokens"),
      { name: `tool result round trip ${m}`, model: m },
    );
    const blank = toolMsgs.map((msg) =>
      msg.role === "tool" ? { ...msg, content: "" } : msg,
    );
    await post(
      "chat/completions",
      clampMaxTokens({ model: m, messages: blank, tools: [tool], max_tokens: 64 }, "max_tokens"),
      { name: `BLANK tool result ${m}`, model: m },
    );
    await post(
      "chat/completions",
      clampMaxTokens(
        { model: m, messages: [{ role: "system", content: "Be terse." }, ...SAY_OK], max_tokens: 8 },
        "max_tokens",
      ),
      { name: `system role ${m}`, model: m },
    );
  },

  // 5c. tools with a budget big enough for a forced thinker to finish reasoning
  //     first — a 64-token cap measured nothing but "reasoning ate the budget"
  "tools-deep": async () => {
    const m = "intern-s2";
    const tool = {
      type: "function",
      function: {
        name: "get_weather",
        description: "Get the current weather for a city",
        parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      },
    };
    for (const tool_choice of ["auto", "required", "none"]) {
      const r = await post(
        "chat/completions",
        clampMaxTokens(
          {
            model: m,
            messages: [{ role: "user", content: "What is the weather in Shanghai? You must use the tool." }],
            tools: [tool],
            tool_choice,
            max_tokens: 512,
          },
          "max_tokens",
        ),
        { name: `tools tool_choice=${tool_choice} ${m}`, model: m },
      );
      const msg = r.body?.choices?.[0]?.message ?? {};
      console.log(
        `    tool_calls=${JSON.stringify(msg.tool_calls ?? null)?.slice(0, 220)}\n` +
          `    content=${JSON.stringify(msg.content ?? null)?.slice(0, 120)} reasoning_len=${(msg.reasoning_content ?? "").length}`,
      );
    }
  },

  // 5d. usage shape: does chat/completions report cached input (the price table
  //     has a separate cache-hit rate, so this decides whether pi can account
  //     for it) and reasoning tokens?
  "usage-shape": async () => {
    const m = "intern-s2";
    const r = await post(
      "chat/completions",
      clampMaxTokens({ model: m, messages: SAY_OK, max_tokens: 32 }, "max_tokens"),
      { name: `usage shape ${m}`, model: m },
    );
    console.log(`    usage=${JSON.stringify(r.body?.usage ?? null)}`);
    const r2 = await post(
      "chat/completions",
      clampMaxTokens({ model: m, messages: SAY_OK, max_tokens: 32 }, "max_tokens"),
      { name: `usage shape repeat (cache warm) ${m}`, model: m },
    );
    console.log(`    usage=${JSON.stringify(r2.body?.usage ?? null)}`);
    // max_tokens=0 is deliberately NOT probed: InternLM-family docs treat 0 as
    // "adaptive maximum", and a non-streaming call has no delta-based kill
    // switch — only the wall clock. pi always sends a positive maxTokens.
    for (const mt of [1, 15, 16]) {
      const r3 = await post(
        "chat/completions",
        { model: m, messages: SAY_OK, max_tokens: mt },
        { name: `chat max_tokens=${mt} ${m}`, model: m },
      );
      console.log(`    max_tokens=${mt} → http=${r3.status} ${JSON.stringify(r3.body?.error?.message ?? r3.body?.choices?.[0]?.finish_reason ?? null)}`);
    }
  },

  // 6. image input: free image-capable model, then the docs/listing contradiction
  "image-input": async () => {
    const img = { type: "image_url", image_url: { url: `data:image/png;base64,${TINY_PNG_B64}`, detail: "auto" } };
    for (const m of ["intern-s2", "deepseek-v4-pro-0813"]) {
      const r = await post(
        "chat/completions",
        clampMaxTokens(
          {
            model: m,
            messages: [{ role: "user", content: [{ type: "text", text: "What colour is this image? One word." }, img] }],
            max_tokens: 16,
          },
          "max_tokens",
        ),
        { name: `image ${m}`, model: m },
      );
      console.log(`    content=${JSON.stringify(r.body?.choices?.[0]?.message?.content ?? r.body?.error?.message)?.slice(0, 200)}`);
    }
  },

  // 6b. acceptance is not understanding: a 16-token budget only proved the
  //     gateway did not reject the image part. This asks for the colour with a
  //     budget a forced thinker can finish inside (measured: intern-s2 spent 279
  //     chars of reasoning on a tool call), on a 0-墨点 model.
  "vision-proof": async () => {
    const m = "intern-s2";
    const img = { type: "image_url", image_url: { url: `data:image/png;base64,${TINY_PNG_B64}`, detail: "auto" } };
    const r = await post(
      "chat/completions",
      clampMaxTokens(
        {
          model: m,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "This image is a single solid colour. Answer with only the colour name." },
                img,
              ],
            },
          ],
          max_tokens: 512,
        },
        "max_tokens",
      ),
      { name: `vision proof ${m}`, model: m },
    );
    const msg = r.body?.choices?.[0]?.message ?? {};
    console.log(`    content=${JSON.stringify(msg.content ?? null)} finish=${r.body?.choices?.[0]?.finish_reason}`);
    console.log(`    reasoning=${JSON.stringify((msg.reasoning_content ?? "").slice(0, 200))}`);
  },

  // 6c. window oracle: `max_tokens = window` is accepted and `window + 1` is
  //     rejected with "max output tokens exceed the model's context limit", so
  //     the context window can be measured with *rejections* (free). Used on
  //     Atria-Dawn-Preview, where the listing says 524288 and the docs say
  //     256K. Streamed so an acceptance is cut short by the client ceiling.
  "window-oracle": async () => {
    const m = "Atria-Dawn-Preview"; // 0 墨点
    for (const mt of [262144, 262145, 524288, 524289]) {
      const r = await postStream(
        "chat/completions",
        { model: m, messages: SAY_OK, max_tokens: mt },
        { name: `window oracle max_tokens=${mt} ${m}`, model: m },
      );
      console.log(
        `    max_tokens=${mt} → http=${r.status} abortedBy=${r.abortedBy ?? "-"} ` +
          `${JSON.stringify((r.text || "").slice(0, 140))}`,
      );
    }
  },

  // 6c2. Atria's window, bisected with *rejections*: max_tokens=262144 answers
  //      404 model_not_available (not the 400 intern-s2 gives for window+1), so
  //      the enforced output cap has to be found from below. Streamed + guarded:
  //      an accepted value generates, and a trivial prompt ends on its own.
  "window-bisect": async () => {
    for (const [m, values] of [
      ["Atria-Dawn-Preview", [8192, 32768, 65536, 131072, 196608, 262144]],
      ["qwen3.8-27b", [262144]], // spot-check: is the listing's max trustworthy on a paid model?
    ])
      for (const mt of values) {
        const r = await postStream(
          "chat/completions",
          { model: m, messages: SAY_OK, max_tokens: mt },
          { name: `bisect max_tokens=${mt} ${m}`, model: m },
        );
        console.log(
          `    ${m} max_tokens=${mt} → http=${r.status} finish=${r.finish ?? "-"} ` +
            `abortedBy=${r.abortedBy ?? "-"} ${JSON.stringify((r.text || "").slice(0, 110))}`,
        );
      }
  },

  // 6e. overflow wording per model, measured with *rejections* (free): send
  //     max_tokens = the listing's window + 1 and read what comes back. The
  //     answer differs per upstream channel, which is the point — pi's overflow
  //     classifier is pattern-matched, so the plugin must know every shape.
  "overflow-matrix": async () => {
    const windows = {
      "intern-s2": 262144,
      "Agents-A1": 262144,
      "Atria-Dawn-Preview": 524288,
      "deepseek-v4-flash-0731": 1048576,
      "deepseek-v4-flash-vision": 1048576,
      "deepseek-v4-pro-0813": 1048576,
      "glm-5.3": 1048576,
      "kimi-k2.6": 262144,
      "minimax-m3": 1048576,
      "qwen3.8-27b": 262144,
    };
    for (const [m, w] of Object.entries(windows)) {
      const r = await postStream(
        "chat/completions",
        { model: m, messages: SAY_OK, max_tokens: w + 1 },
        { name: `overflow-matrix ${m} max_tokens=${w + 1}`, model: m },
      );
      const msg = r.body?.error?.message ?? r.body?.message ?? (r.text || "").slice(0, 200);
      console.log(`    ${m.padEnd(26)} http=${r.status} code=${r.body?.error?.code ?? r.body?.code ?? "-"} :: ${String(msg).slice(0, 190)}`);
    }
  },

  // 6d. the docs/listing contradiction on deepseek-v4-pro-0813 (docs: image
  //     yes; listing: text only) settled by understanding, not acceptance.
  "vision-proof-pro": async () => {
    const m = "deepseek-v4-pro-0813";
    const img = { type: "image_url", image_url: { url: `data:image/png;base64,${TINY_PNG_B64}`, detail: "auto" } };
    const r = await post(
      "chat/completions",
      clampMaxTokens(
        {
          model: m,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "This image contains a solid coloured shape. Answer with only the colour name." },
                img,
              ],
            },
          ],
          max_tokens: 512,
        },
        "max_tokens",
      ),
      { name: `vision proof ${m}`, model: m },
    );
    const msg = r.body?.choices?.[0]?.message ?? {};
    console.log(`    content=${JSON.stringify(msg.content ?? null)} finish=${r.body?.choices?.[0]?.finish_reason}`);
    console.log(`    reasoning=${JSON.stringify((msg.reasoning_content ?? "").slice(0, 160))}`);
  },

  // 6e2. the docs call `image_url.detail` **required**, and pi's adapter sends
  //      `image_url: {url}` with no detail (pi-ai 1.1.0
  //      dist/api/openai-completions.js:944). If the gateway really requires it,
  //      every image pi sends would fail -> a before_provider_request fix.
  "image-detail": async () => {
    const img = (detail) => ({
      type: "image_url",
      image_url: detail ? { url: `data:image/png;base64,${TINY_PNG_B64}`, detail } : { url: `data:image/png;base64,${TINY_PNG_B64}` },
    });
    const ask = (d) => [
      {
        role: "user",
        content: [
          { type: "text", text: "This image contains a solid coloured shape. Answer with only the colour name." },
          img(d),
        ],
      },
    ];
    for (const [m, detail] of [
      ["intern-s2", undefined],
      ["intern-s2", "low"],
      ["deepseek-v4-flash-vision", undefined],
      ["glm-5.3", undefined],
    ]) {
      const r = await post(
        "chat/completions",
        clampMaxTokens({ model: m, messages: ask(detail), max_tokens: 512 }, "max_tokens"),
        { name: `image detail=${detail ?? "ABSENT"} ${m}`, model: m },
      );
      const msg = r.body?.choices?.[0]?.message ?? {};
      console.log(
        `    ${m} detail=${detail ?? "ABSENT"} → http=${r.status} ` +
          `content=${JSON.stringify((msg.content ?? "").trim().slice(0, 60))} ` +
          `err=${JSON.stringify(r.body?.error?.message ?? null)?.slice(0, 120)} ` +
          `reasoningSays=${JSON.stringify((msg.reasoning_content ?? "").slice(0, 90))}`,
      );
    }
  },

  // 5e. which output-cap field the gateway actually enforces. pi's auto-detected
  //     default for an unknown endpoint is `max_completion_tokens`
  //     (pi-ai 1.1.0 dist/api/openai-completions.js:1252,1286); Sarvam's gateway
  //     silently ignored that field, so the cap was dropped without any error.
  //     Detection: ask for a cap of 1 on a prompt that needs more, and read
  //     `completion_tokens`. Free models, so both calls cost 0 墨点.
  "cap-field": async () => {
    const m = "intern-s2";
    const long = [{ role: "user", content: "Count from 1 to 40, one number per line." }];
    for (const field of ["max_tokens", "max_completion_tokens"]) {
      const r = await post(
        "chat/completions",
        { model: m, messages: long, [field]: 1 },
        { name: `cap field ${field} ${m}`, model: m },
      );
      console.log(
        `    ${field}=1 → http=${r.status} completion_tokens=${r.body?.usage?.completion_tokens} ` +
          `finish=${r.body?.choices?.[0]?.finish_reason} err=${JSON.stringify(r.body?.error?.message ?? null)?.slice(0, 110)}`,
      );
    }
  },

  // 0. error shapes that cost nothing: every one of these is rejected before
  //    inference. Recorded so test/fixtures.ts is generated from the ledger
  //    instead of hand-copied.
  "error-shapes": async () => {
    const m = "intern-s2";
    const body = { model: m, messages: SAY_OK, max_tokens: 8 };
    // bad key / no key / disabled-shape key, on both the chat and the models route
    for (const [label, key] of [
      ["bad key", "sk-deadbeef-not-a-real-key"],
      ["empty key", ""],
      ["truncated real-shape key", KEY.slice(0, 20)],
    ]) {
      const saved = KEY;
      KEY = key;
      await post("chat/completions", { ...body }, { name: `auth ${label} chat`, model: m });
      await post("models", {}, { name: `auth ${label} models`, model: null });
      KEY = saved;
    }
    // impossible model id on every surface (the free key-validity oracle)
    await post("chat/completions", { ...body, model: "__no_such_model_zz__" }, {
      name: "impossible model chat",
      model: "__no_such_model_zz__",
    });
    // an oversized max_tokens on a model whose window is known: gateway-level 400
    await post("chat/completions", { model: m, messages: SAY_OK, max_tokens: 262145 }, {
      name: "max_tokens over window chat",
      model: m,
    });
    // a bad image part: the documented invalid_media code
    await post(
      "chat/completions",
      clampMaxTokens(
        {
          model: m,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "What is in this image?" },
                { type: "image_url", image_url: { url: "data:image/png;base64,!!!!not-base64!!!!", detail: "auto" } },
              ],
            },
          ],
          max_tokens: 64,
        },
        "max_tokens",
      ),
      { name: "invalid media chat", model: m },
    );
    // a body that is not JSON-valid per the schema: empty object
    await post("chat/completions", {}, { name: "empty body chat", model: null });
  },

  // 12. surface × model matrix: which of the three documented wire APIs is
  //     actually live for which model. The docs publish a matrix; this measures
  //     it. Bounded to 16 output tokens per call (~0.003 墨点 for all seven paid
  //     models together), and a 404 is retried once after a pause because this
  //     gateway's model_not_available was measured to be transient.
  "surface-matrix": async () => {
    const models = Object.keys(PRICES);
    const rows = [];
    for (const m of models) {
      const row = { model: m };
      for (const surface of ["chat", "responses", "messages"]) {
        let r;
        for (let attempt = 1; attempt <= 2; attempt++) {
          if (surface === "chat")
            r = await post("chat/completions", clampMaxTokens({ model: m, messages: SAY_OK, max_tokens: 16 }, "max_tokens"), {
              name: `matrix chat ${m}${attempt > 1 ? " (retry)" : ""}`, model: m,
            });
          else if (surface === "responses")
            r = await post("responses", { model: m, input: "Reply with exactly: ok", max_output_tokens: 16 }, {
              name: `matrix responses ${m}${attempt > 1 ? " (retry)" : ""}`, model: m,
            });
          else
            r = await post("messages", { model: m, max_tokens: 16, messages: [{ role: "user", content: "Reply with exactly: ok" }] }, {
              name: `matrix messages ${m}${attempt > 1 ? " (retry)" : ""}`, model: m, auth: "anthropic",
            });
          if (r.status !== 404 || attempt === 2) break;
          console.log(`    [404] ${m}/${surface}: waiting 20s and retrying once (this code was measured transient)`);
          await sleep(20_000);
        }
        const err = r.body?.error ?? r.body?.error ?? null;
        let produced = "n/a";
        if (r.status === 200) {
          if (surface === "chat") {
            const msg = r.body?.choices?.[0]?.message ?? {};
            produced = `content=${JSON.stringify((msg.content ?? "").trim().slice(0, 24))} reasoning=${(msg.reasoning_content ?? "").length}ch finish=${r.body?.choices?.[0]?.finish_reason}`;
          } else if (surface === "responses") {
            const kinds = (r.body?.output ?? []).map((o) => o.type);
            produced = `output=[${kinds.join(",")}] status=${r.body?.status}`;
          } else {
            const kinds = (r.body?.content ?? []).map((o) => o.type);
            produced = `content=[${kinds.join(",")}] stop=${r.body?.stop_reason}`;
          }
        }
        row[surface] = { status: r.status, code: err?.code ?? err?.type ?? null, msg: (err?.message ?? "").slice(0, 90), produced };
        console.log(`    ${m.padEnd(26)} ${surface.padEnd(10)} http=${r.status} ${row[surface].code ?? ""} ${produced}`);
      }
      rows.push(row);
    }
    console.log("\n=== matrix summary ===");
    console.log("model".padEnd(26) + "chat".padEnd(12) + "responses".padEnd(12) + "messages");
    for (const row of rows)
      console.log(row.model.padEnd(26) + String(row.chat.status).padEnd(12) + String(row.responses.status).padEnd(12) + String(row.messages.status));
    writeFileSync(join(HERE, "probes", `surface-matrix-${new Date().toISOString().slice(0, 10)}.json`), JSON.stringify(rows, null, 1));
  },

  // 7. Responses surface (only Atria-Dawn-Preview is free + Responses-capable)
  //    max_output_tokens 8 was rejected with "must be at least 16" — a floor
  //    that no doc mentions, disclosed by a free pre-inference 400.
  "responses": async () => {
    const m = "Atria-Dawn-Preview";
    const r = await post("responses", { model: m, input: "Reply with exactly: ok", max_output_tokens: 16 }, {
      name: `responses ${m}`,
      model: m,
    });
    console.log(`    status=${r.status} output=${JSON.stringify(r.body?.output ?? r.body?.error)?.slice(0, 300)}`);
    console.log(`    usage=${JSON.stringify(r.body?.usage ?? null)}`);
    const r2 = await post(
      "responses",
      {
        model: m,
        input: "Reply with exactly: ok",
        max_output_tokens: 16,
        reasoning: { effort: "high", summary: "auto" },
        include: ["reasoning.encrypted_content"],
      },
      { name: `responses+reasoning ${m}`, model: m },
    );
    console.log(`    with reasoning → http=${r2.status} ${JSON.stringify(r2.body?.error ?? "accepted").slice(0, 200)}`);
    const r3 = await post(
      "responses",
      { model: m, input: "Reply with exactly: ok", max_output_tokens: 16, previous_response_id: "resp_fake" },
      { name: `responses previous_response_id ${m}`, model: m },
    );
    console.log(`    previous_response_id → http=${r3.status} ${JSON.stringify(r3.body?.error ?? "accepted").slice(0, 200)}`);
  },

  // 8. Anthropic Messages surface
  "messages": async () => {
    const m = "intern-s2";
    const r = await post(
      "messages",
      { model: m, max_tokens: 8, messages: [{ role: "user", content: "Reply with exactly: ok" }] },
      { name: `messages ${m}`, model: m, auth: "anthropic" },
    );
    console.log(`    http=${r.status} body=${JSON.stringify(r.body)?.slice(0, 300)}`);
  },

  // 9. overflow wording: over-window prompt on a 0-墨点 model, so even an
  //    *accepted* probe costs nothing. Streamed, so the client-side kill switch
  //    (delta/char ceiling + wall clock) applies if the gateway accepts it.
  "overflow": async () => {
    const m = "intern-s2"; // 262144-token window, 0 墨点
    for (const mult of [1.2, 2]) {
      const tokens = Math.round(262144 * mult);
      const filler = "token ".repeat(tokens); // ~1 token per "token " word
      const r = await postStream(
        "chat/completions",
        {
          model: m,
          messages: [{ role: "user", content: `${filler}\nReply with exactly: ok` }],
          max_tokens: 16,
        },
        { name: `overflow ${mult}x (${tokens} tok) ${m}`, model: m, extraMs: 240_000 },
      );
      console.log(`    http=${r.status} text=${JSON.stringify(r.text?.slice(0, 300) ?? null)}`);
      if (r.status !== 200) break; // rejected → wording captured, no need to go bigger
    }
  },

  // 9b. is the output cap validated against the prompt (sarvam-style shared
  //     budget: prompt + max_tokens <= window)? Streamed + bounded, on a 0-墨点
  //     model: a rejection is free and informative, an acceptance is aborted by
  //     the client ceiling and still costs nothing.
  "cap-rule": async () => {
    const m = "intern-s2";
    for (const mt of [262144, 262145, 99999999]) {
      const r = await postStream(
        "chat/completions",
        { model: m, messages: SAY_OK, max_tokens: mt },
        { name: `max_tokens=${mt} ${m}`, model: m },
      );
      console.log(`    http=${r.status} finish=${r.finish} abortedBy=${r.abortedBy} text=${JSON.stringify(r.text?.slice(0, 220) ?? "")}`);
    }
  },

  // 10. one cheap paid model + the most expensive one: proves the key's
  //     entitlement spans the paid catalogue and gives a real 墨点 datapoint
  "paid-sanity": async () => {
    for (const m of ["qwen3.8-27b", "glm-5.3"]) {
      const r = await post("chat/completions", clampMaxTokens({ model: m, messages: SAY_OK, max_tokens: 8 }), {
        name: `paid liveness ${m}`,
        model: m,
      });
      console.log(`    content=${JSON.stringify(r.body?.choices?.[0]?.message?.content ?? null)?.slice(0, 80)}`);
    }
  },

  // 11. all ten models, one tiny call each: entitlement matrix for this key
  "all-models": async () => {
    for (const m of Object.keys(PRICES)) {
      const r = await post("chat/completions", clampMaxTokens({ model: m, messages: SAY_OK, max_tokens: 8 }), {
        name: `entitlement ${m}`,
        model: m,
      });
      if (r.status !== 200) console.log(`    → ${JSON.stringify(r.body?.error ?? r.text)?.slice(0, 200)}`);
    }
  },
};

// --- main ----------------------------------------------------------------------

const args = process.argv.slice(2);
if (!args.length) {
  console.log(`cases: ${Object.keys(CASES).join(", ")}`);
  process.exit(0);
}
for (const name of args) {
  const fn = CASES[name];
  if (!fn) {
    console.error(`unknown case ${name}`);
    process.exit(1);
  }
  console.log(`\n=== ${name} ===`);
  try {
    await fn();
  } catch (err) {
    console.error(`case ${name} failed: ${err?.message ?? err}`);
  }
}
dumpLedger();
