/**
 * Wire-format tests — for **both** surfaces this provider serves.
 *
 * These drive pi's real adapters (`openAICompletionsApi()` and
 * `openAIResponsesApi()`, the same two `index.ts` registers) and capture the
 * request body through `onPayload`. Nothing touches the network: the injected
 * `fetch` records the URL and throws.
 *
 * This is the test that matters most for this gateway, because its documentation
 * forbids a whole family of request fields ("不支持通过请求参数开启、关闭或调整模型思考强度
 * … 请不要传入这类参数") and measurement showed the gateway **accepts and ignores**
 * every one of them rather than rejecting them. A forbidden field therefore
 * produces no error, no log line and no visible symptom — only the outgoing bytes
 * can prove it is absent.
 *
 * Seven of the ten models are pinned to `/v1/responses` and three to
 * `/v1/chat/completions` (measured 2026-10-09), so most assertions run per surface:
 * the two adapters build different bodies (`messages` vs `input`, `max_tokens` vs
 * `max_output_tokens`), read different `compat` shapes, and have different fields
 * that pi emits unconditionally.
 */

import assert from "node:assert/strict";
import test, { describe, afterEach } from "node:test";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import {
  normalizeContext,
  type AssistantMessage,
  type Context,
  type Model,
  type ProviderStreams,
  type ThinkingLevel,
  type Tool,
  type ToolResultMessage,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
// pi 1.5.0: pi-ai no longer re-exports TypeBox; the builder comes from the
// host's bundled `typebox` directly (see scripts/link-pi.mjs).
import { Type } from "typebox";
import { CATALOG, CATALOG_BY_ID, RESPONSES_MIN_OUTPUT_TOKENS } from "../catalog.ts";
import { buildModels, DEFAULT_BASE_URL, PROVIDER_ID } from "../models.ts";

const APIS: Record<string, ProviderStreams> = {
  "openai-completions": openAICompletionsApi(),
  "openai-responses": openAIResponsesApi(),
};

const ALL_MODELS = buildModels(DEFAULT_BASE_URL);
const RESPONSES_MODELS = ALL_MODELS.filter((m) => m.api === "openai-responses");
const CHAT_MODELS = ALL_MODELS.filter((m) => m.api === "openai-completions");

/** Every thinking state pi can be in. `undefined` is the "off" case and has to be
 *  spelled that way: pi 1.1.0's `ThinkingLevel` is the six named levels only
 *  ("off" lives in `ModelThinkingLevel`), so `ApiStreamOptions.reasoning` cannot
 *  carry it. */
const THINKING_LEVELS: (ThinkingLevel | undefined)[] = [
  undefined,
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/** Fields the platform's docs forbid or never mention, on **both** surfaces. */
const FORBIDDEN_BOTH = [
  // thinking, in every spelling pi-ai knows (openai, openrouter, deepseek,
  // together, baseten, zai, qwen, chat-template, string-thinking, ant-ling)
  "reasoning",
  "reasoning_effort",
  "thinking",
  "enable_thinking",
  "preserve_thinking",
  "chat_template_kwargs",
  "chat_template_args",
  "thinking_budget",
  "thinking_token_budget",
  "thinking_budget_tokens",
  // Responses-only, listed for both because a mixed catalog is exactly where a
  // stray field shows up: the gateway 404s `previous_response_id` by design
  "previous_response_id",
  "include",
  // undocumented / ignored
  "prompt_cache_retention",
  "prompt_cache_options",
  "service_tier",
  "priority",
] as const;

/** Additionally forbidden on the chat surface. */
const FORBIDDEN_CHAT = ["max_completion_tokens", "store", "prompt_cache_key"] as const;

/** Additionally forbidden on the Responses surface. */
const FORBIDDEN_RESPONSES = ["max_tokens", "messages"] as const;

const weatherTool: Tool = {
  name: "get_weather",
  description: "Look up the weather for a city.",
  parameters: Type.Object({ city: Type.String({ description: "City name" }) }),
};

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function model(id: string): Model<"openai-completions" | "openai-responses"> {
  const found = ALL_MODELS.find((m) => m.id === id);
  assert.ok(found, `${id} missing from buildModels()`);
  return found as Model<"openai-completions" | "openai-responses">;
}

function simpleContext(overrides: Partial<Context> = {}): TranscriptContext {
  return normalizeContext({
    systemPrompt: "You are pi, a coding agent.",
    messages: [{ role: "user", content: "Say hi.", timestamp: Date.now() }],
    ...overrides,
  });
}

/** A transcript shaped like a real agent turn ending in a tool result: the only
 *  way to see the bytes pi sends for `tool` and replayed-assistant messages. */
function toolTranscript(target: Model<string>, options: {
  toolResultText?: string;
  assistantThinking?: string;
  tools?: Tool[];
} = {}): TranscriptContext {
  const content: AssistantMessage["content"] = [];
  if (options.assistantThinking) {
    content.push({
      type: "thinking",
      thinking: options.assistantThinking,
      thinkingSignature: target.api === "openai-responses" ? "reasoning.encrypted" : "reasoning_content",
    } as never);
  }
  content.push({
    type: "toolCall",
    id: "call_1",
    name: "get_weather",
    arguments: { city: "Paris" },
  } as never);
  const assistant = {
    role: "assistant",
    content,
    api: target.api,
    provider: PROVIDER_ID,
    model: target.id,
    usage: ZERO_USAGE,
    stopReason: "toolUse",
    timestamp: Date.now(),
  } as AssistantMessage;
  const toolResult: ToolResultMessage = {
    role: "toolResult",
    toolCallId: "call_1",
    toolName: "get_weather",
    content: [{ type: "text", text: options.toolResultText ?? '{"temp_c":21}' }],
    isError: false,
    timestamp: Date.now(),
  };
  return normalizeContext({
    systemPrompt: "You are pi, a coding agent.",
    tools: options.tools ?? [weatherTool],
    messages: [
      { role: "user", content: "Weather in Paris?", timestamp: Date.now() },
      assistant,
      toolResult,
      { role: "user", content: "Continue.", timestamp: Date.now() },
    ],
  });
}

let requestedUrl: string | undefined;

afterEach(() => {
  requestedUrl = undefined;
});

/** Run a stream to its (expected) blocked-fetch failure and return the body pi
 *  built, via the adapter that model is actually pinned to. JSON round-tripped on
 *  purpose: pi assigns several fields the literal value `undefined`, so a
 *  `key in body` check would lie about the wire bytes. */
async function capture(
  target: Model<string>,
  options: {
    reasoning?: ThinkingLevel;
    maxTokens?: number;
    tools?: Tool[];
    userContent?: unknown;
    transcript?: TranscriptContext;
    cacheRetention?: "none" | "short" | "long";
    sessionId?: string;
  } = {},
): Promise<Record<string, any>> {
  let payload: Record<string, any> | undefined;
  const blocked = new Error("network blocked by test");
  const ctx =
    options.transcript ??
    (options.userContent
      ? normalizeContext({
          systemPrompt: "You are pi, a coding agent.",
          messages: [{ role: "user", content: options.userContent as never, timestamp: Date.now() }],
          tools: options.tools,
        })
      : simpleContext({ tools: options.tools }));

  const api = APIS[target.api];
  assert.ok(api, `no adapter registered for ${target.api}`);
  const stream = api.streamSimple(target as never, ctx, {
    apiKey: "sk_test",
    reasoning: options.reasoning,
    maxTokens: options.maxTokens ?? 16_384,
    cacheRetention: options.cacheRetention,
    sessionId: options.sessionId,
    onPayload: (body: unknown) => {
      payload = JSON.parse(JSON.stringify(body)) as Record<string, any>;
      return undefined;
    },
    fetch: ((url: unknown) => {
      requestedUrl = String(url);
      throw blocked;
    }) as unknown as typeof fetch,
  } as never);

  for await (const event of stream) {
    if (event.type === "error" || event.type === "done") break;
  }

  assert.ok(payload, "adapter never built a request payload");
  return payload as Record<string, any>;
}

function assertNoForbidden(body: Record<string, any>, surface: string, label: string): void {
  const forbidden = surface === "openai-responses" ? [...FORBIDDEN_BOTH, ...FORBIDDEN_RESPONSES] : [...FORBIDDEN_BOTH, ...FORBIDDEN_CHAT];
  for (const field of forbidden) {
    assert.equal(field in body, false, `${label}: ${field} must not reach the wire`);
  }
}

describe("surface routing", () => {
  test("seven models on Responses, three on Chat Completions, matching the measured matrix", () => {
    assert.equal(RESPONSES_MODELS.length, 7);
    assert.equal(CHAT_MODELS.length, 3);
    assert.deepEqual(
      CHAT_MODELS.map((m) => m.id).sort(),
      ["Agents-A1", "intern-s2", "qwen3.8-27b"],
    );
    for (const m of ALL_MODELS) {
      assert.equal(
        m.api,
        CATALOG_BY_ID.get(m.id)!.surfaces.responses ? "openai-responses" : "openai-completions",
        m.id,
      );
    }
  });
});

describe("chat surface: request shape", () => {
  const target = model("intern-s2");

  test("posts to <base>/chat/completions", async () => {
    await capture(target);
    assert.equal(requestedUrl, `${DEFAULT_BASE_URL}/chat/completions`);
  });

  test("streams, asks for usage in the stream, and caps with max_tokens", async () => {
    const body = await capture(target, { maxTokens: 4096 });
    assert.equal(body.stream, true);
    assert.deepEqual(body.stream_options, { include_usage: true });
    assert.equal(body.max_tokens, 4096);
    assert.equal("max_completion_tokens" in body, false);
  });

  test("sends no forbidden field, even with a session id and a long cache retention", async () => {
    const body = await capture(target, { sessionId: "session-123", cacheRetention: "long" });
    assertNoForbidden(body, target.api, "chat + session + long retention");
  });

  test("uses the system role, never developer", async () => {
    const body = await capture(target);
    assert.equal(body.messages[0].role, "system");
    assert.equal(body.messages[0].content, "You are pi, a coding agent.");
    assert.equal(
      body.messages.some((m: any) => m.role === "developer"),
      false,
    );
  });

  test("sends plain function tools with no strict flag", async () => {
    const body = await capture(target, { tools: [weatherTool] });
    assert.equal(body.tools.length, 1);
    assert.equal(body.tools[0].type, "function");
    assert.equal(body.tools[0].function.name, "get_weather");
    assert.deepEqual(body.tools[0].function.parameters.properties.city, {
      type: "string",
      description: "City name",
    });
    assert.equal("strict" in body.tools[0].function, false);
  });

  test("a tool result becomes role=tool with tool_call_id and a string content", async () => {
    const body = await capture(target, { transcript: toolTranscript(target) });
    const tool = body.messages.find((m: any) => m.role === "tool");
    assert.ok(tool, "no tool message on the wire");
    assert.equal(tool.tool_call_id, "call_1");
    assert.equal(tool.content, '{"temp_c":21}');
  });

  test("a blank tool result never reaches the wire empty — pi substitutes a placeholder", async () => {
    // Two other gateways in this family reject `content: ""` on a tool message and
    // one then poisoned every later request in the session. Here the trap cannot
    // fire, for two independent reasons, and both are worth pinning: pi-ai itself
    // replaces an empty tool result with "(no tool output)" before the request is
    // built, and the gateway accepted a genuinely blank one when it was sent by
    // raw HTTP (2026-10-08, HTTP 200, finish_reason stop).
    const body = await capture(target, { transcript: toolTranscript(target, { toolResultText: "" }) });
    const tool = body.messages.find((m: any) => m.role === "tool");
    assert.equal(tool.content, "(no tool output)");
  });

  test("a replayed assistant turn keeps its tool call and its reasoning field", async () => {
    const body = await capture(target, {
      transcript: toolTranscript(target, { assistantThinking: "The user asked about Paris." }),
    });
    const assistant = body.messages.find((m: any) => m.role === "assistant");
    assert.equal(assistant.tool_calls[0].id, "call_1");
    assert.equal(assistant.tool_calls[0].function.name, "get_weather");
    assert.equal(assistant.tool_calls[0].function.arguments, '{"city":"Paris"}');
    assert.equal(assistant.reasoning_content, "The user asked about Paris.");
    assert.equal("reasoning" in assistant, false);
  });

  test("a user turn arrives as a parts array and passes through untouched", async () => {
    // pi sends `content: [{type:"text",…}]` for agent turns. Sarvam's gateway 400s
    // on that shape and needs a payload hook; this one was measured accepting it
    // (HTTP 200, same token count as the string form), which is why index.ts
    // registers no before_provider_request hook at all.
    const body = await capture(target, { userContent: [{ type: "text", text: "Say hi." }] });
    const user = body.messages.find((m: any) => m.role === "user");
    assert.deepEqual(user.content, [{ type: "text", text: "Say hi." }]);
  });
});

describe("responses surface: request shape", () => {
  const target = model("Atria-Dawn-Preview");

  test("posts to <base>/responses", async () => {
    await capture(target);
    assert.equal(requestedUrl, `${DEFAULT_BASE_URL}/responses`);
  });

  test("uses input, not messages, and max_output_tokens, not max_tokens", async () => {
    const body = await capture(target, { maxTokens: 4096 });
    assert.ok(Array.isArray(body.input), "Responses takes `input`");
    assert.equal("messages" in body, false);
    assert.equal(body.max_output_tokens, 4096);
    assert.equal("max_tokens" in body, false);
    assert.equal(body.stream, true);
  });

  test("never sends previous_response_id — this gateway 404s it by design", async () => {
    // The route is documented stateless: passing `previous_response_id` returns
    // HTTP 404 rather than resuming. pi-ai's Responses adapter does not emit it at
    // all, which is what makes a stateless gateway usable without a payload hook.
    const body = await capture(target, { sessionId: "session-123", cacheRetention: "long" });
    assert.equal("previous_response_id" in body, false);
    assertNoForbidden(body, target.api, "responses + session + long retention");
  });

  test("clamps max_output_tokens to the route's measured floor of 16", async () => {
    // Measured 2026-10-08: `max_output_tokens: 8` → 400 "field `max_output_tokens`
    // must be at least 16". pi clamps to the same 16 itself
    // (OPENAI_RESPONSES_MIN_OUTPUT_TOKENS), so a small request cannot trip it — the
    // chat route has no such floor, which is the asymmetry worth pinning.
    const body = await capture(target, { maxTokens: 1 });
    assert.equal(body.max_output_tokens, RESPONSES_MIN_OUTPUT_TOKENS);
    assert.equal(RESPONSES_MIN_OUTPUT_TOKENS, 16);
  });

  test("carries the two fields pi emits unconditionally, both measured accepted", async () => {
    // `store: false` is not suppressible by any compat flag
    // (pi-ai 1.1.0 openai-responses.js:242), and `prompt_cache_key` is sent
    // whenever a session id exists and cache retention is not "none". Neither is
    // documented by this platform, so both were sent to the live route on a 0-墨点
    // model on 2026-10-09: HTTP 200 each, `status: completed`. That is why they are
    // asserted present rather than stripped by a hook.
    const withSession = await capture(target, { sessionId: "session-123" });
    assert.equal(withSession.store, false);
    assert.equal(withSession.prompt_cache_key, "session-123");
    const plain = await capture(target);
    assert.equal(plain.store, false);
    assert.equal("prompt_cache_key" in plain, false, "no session id, so no cache key");
  });

  test("puts the system prompt in a system-role input item and text in input_text parts", async () => {
    const body = await capture(target);
    assert.equal(body.input[0].role, "system");
    assert.equal(body.input[0].content, "You are pi, a coding agent.");
    const user = body.input.find((m: any) => m.role === "user");
    assert.deepEqual(user.content, [{ type: "input_text", text: "Say hi." }]);
  });

  test("sends Responses-shaped function tools with no strict flag", async () => {
    const body = await capture(target, { tools: [weatherTool] });
    const tool = body.tools[0];
    assert.equal(tool.type, "function");
    assert.equal(tool.name, "get_weather", "Responses tools are flat, not nested under `function`");
    assert.equal("function" in tool, false);
    assert.equal("strict" in tool, false);
  });

  test("a tool result becomes a function_call_output item", async () => {
    const body = await capture(target, { transcript: toolTranscript(target) });
    const kinds = body.input.flatMap((item: any) => (Array.isArray(item) ? item : [item])).map((i: any) => i?.type ?? i?.role);
    assert.ok(kinds.includes("function_call_output"), `no function_call_output in ${JSON.stringify(kinds)}`);
    assert.equal(kinds.includes("tool"), false, "chat-shaped tool messages must not leak onto this surface");
  });
});

describe("the whole catalog × every thinking level emits no thinking parameter", () => {
  for (const entry of CATALOG) {
    test(`${entry.id} (${entry.surfaces.responses ? "responses" : "chat"}): identical, thinking-free bytes at all seven levels`, async () => {
      const target = model(entry.id);
      const bodies: string[] = [];
      for (const level of THINKING_LEVELS) {
        const body = await capture(target, { reasoning: level, maxTokens: 2048 });
        for (const field of FORBIDDEN_BOTH) {
          assert.equal(field in body, false, `${entry.id} @ ${level ?? "off"}: ${field} on the wire`);
        }
        assert.equal(body.model, entry.id);
        bodies.push(JSON.stringify(body));
      }
      // No thinking control means no thinking *effect*: every level must produce
      // the same request. If one level ever differs, something started honouring
      // the picker and the catalog's `reasoning: false` is being bypassed.
      assert.equal(new Set(bodies).size, 1, `${entry.id}: request varied by thinking level`);
    });
  }
});

describe("images", () => {
  const png = { type: "image", mimeType: "image/png", data: "aGVsbG8=" };

  test("chat surface: an image-capable model gets image_url with no detail field", async () => {
    // The docs call `image_url.detail` required (必填); measurement says it is not —
    // a detail-less image part was accepted *and seen* on intern-s2 and
    // deepseek-v4-flash-vision (both answered "red" for the test PNG). pi's adapter
    // does not emit `detail`, so the honest fix would have been a payload hook; the
    // measurement made it unnecessary.
    const body = await capture(model("intern-s2"), {
      userContent: [{ type: "text", text: "What colour?" }, png],
    });
    const user = body.messages.find((m: any) => m.role === "user");
    const image = user.content.find((p: any) => p.type === "image_url");
    assert.ok(image, "no image part on the wire");
    assert.equal(image.image_url.url, "data:image/png;base64,aGVsbG8=");
    assert.equal("detail" in image.image_url, false);
  });

  test("responses surface: an image-capable model gets an input_image part", async () => {
    const body = await capture(model("deepseek-v4-flash-vision"), {
      userContent: [{ type: "text", text: "What colour?" }, png],
    });
    const user = body.input.find((m: any) => m.role === "user");
    const image = user.content.find((p: any) => p.type === "input_image");
    assert.ok(image, `no input_image in ${JSON.stringify(user.content)}`);
    assert.equal(image.image_url, "data:image/png;base64,aGVsbG8=");
  });

  test("a text-only model never gets an image part on either surface", async () => {
    // glm-5.3 was measured politely refusing an image sent by raw HTTP ("I'm unable
    // to see the image—this model doesn't accept multim…"). Through pi it cannot
    // even happen: the adapter rewrites the image to text for a model whose catalog
    // entry has no image input. glm-5.3 is on Responses and minimax-m3 is too, so
    // the chat side is covered by deepseek-v4-flash-0731's sibling… which is also
    // Responses; the chat-side check uses qwen3.8-27b, which *is* image-capable, so
    // the negative case is asserted on the Responses surface and the catalog is
    // asserted for both.
    for (const id of ["glm-5.3", "minimax-m3", "Atria-Dawn-Preview", "deepseek-v4-flash-0731", "deepseek-v4-pro-0813"]) {
      const target = model(id);
      const body = await capture(target, { userContent: [{ type: "text", text: "What colour?" }, png] });
      const serialized = JSON.stringify(body);
      assert.equal(serialized.includes("image_url"), false, `${id}: image part on the wire`);
      assert.equal(serialized.includes("input_image"), false, `${id}: image part on the wire`);
      assert.equal(CATALOG_BY_ID.get(id)!.input.includes("image"), false, id);
    }
  });

  test("every model the catalog calls image-capable keeps the part, and no other does", async () => {
    for (const entry of CATALOG) {
      const target = model(entry.id);
      const body = await capture(target, { userContent: [{ type: "text", text: "What colour?" }, png] });
      const serialized = JSON.stringify(body);
      const hasImage = serialized.includes("image_url") || serialized.includes("input_image");
      assert.equal(hasImage, entry.input.includes("image"), `${entry.id}: image part presence`);
    }
  });
});
