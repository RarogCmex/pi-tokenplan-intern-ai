/**
 * Wire-format tests.
 *
 * These drive pi's real `openai-completions` adapter — the same
 * `openAICompletionsApi()` `index.ts` registers — and capture the request body
 * through `onPayload`. Nothing touches the network: the injected `fetch` records
 * the URL and throws.
 *
 * This is the test that matters most for this gateway, because its documentation
 * forbids a whole family of request fields ("不支持通过请求参数开启、关闭或调整模型思考强度
 * … 请不要传入这类参数") and measurement showed the gateway **accepts and ignores**
 * every one of them rather than rejecting them. A forbidden field therefore
 * produces no error, no log line and no visible symptom — it just silently does
 * nothing while pi believes it set a thinking level. Only the outgoing bytes can
 * prove it is absent, so the bytes are what this file asserts.
 */

import assert from "node:assert/strict";
import test, { describe, afterEach } from "node:test";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {
  normalizeContext,
  Type,
  type AssistantMessage,
  type Context,
  type Model,
  type ThinkingLevel,
  type Tool,
  type ToolResultMessage,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
import { CATALOG, CATALOG_BY_ID } from "../catalog.ts";
import { buildModels, DEFAULT_BASE_URL, PROVIDER_ID } from "../models.ts";

const api = openAICompletionsApi();
const ALL_MODELS = buildModels(DEFAULT_BASE_URL);

/** Every thinking state pi can be in. This gateway has no thinking control, so
 *  all seven must produce byte-identical (thinking-free) requests.
 *
 * `undefined` is the "off" case, and it has to be spelled that way: pi 1.1.0's
 * `ThinkingLevel` is the six named levels only ("off" lives in the separate
 * `ModelThinkingLevel`), so `ApiStreamOptions.reasoning` cannot carry it. */
const THINKING_LEVELS: (ThinkingLevel | undefined)[] = [
  undefined,
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/** Fields the platform's docs forbid or never mention, and that measurement
 *  showed are accepted-and-ignored. If any of these reaches the wire, a user's
 *  `--thinking` setting or pi's cache machinery is doing something the gateway
 *  will silently drop. */
const FORBIDDEN_FIELDS = [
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
  // Responses-only fields, listed because a future build might register that
  // surface and the docs reject `previous_response_id` with a 404
  "previous_response_id",
  "include",
  // undocumented / ignored, suppressed via compat flags
  "store",
  "prompt_cache_key",
  "prompt_cache_retention",
  "service_tier",
  "priority",
  // the auto-detected default cap field; the docs specify max_tokens
  "max_completion_tokens",
] as const;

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

function model(id: string): Model<"openai-completions"> {
  const found = ALL_MODELS.find((m) => m.id === id);
  assert.ok(found, `${id} missing from buildModels()`);
  return found as Model<"openai-completions">;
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
function toolTranscript(options: {
  toolResultText?: string;
  assistantThinking?: string;
  tools?: Tool[];
} = {}): TranscriptContext {
  const content: AssistantMessage["content"] = [];
  if (options.assistantThinking) {
    content.push({
      type: "thinking",
      thinking: options.assistantThinking,
      // The signature pi-ai records when it parsed `reasoning_content` off the
      // wire; it is what makes pi replay the reasoning under the same field.
      thinkingSignature: "reasoning_content",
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
    api: "openai-completions",
    provider: PROVIDER_ID,
    model: "intern-s2",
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
 *  built. JSON round-tripped on purpose: pi assigns several fields the literal
 *  value `undefined`, so a `key in body` check would lie about the wire bytes. */
async function capture(
  target: Model<"openai-completions">,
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

  const stream = api.streamSimple(target, ctx, {
    apiKey: "sk_test",
    reasoning: options.reasoning,
    maxTokens: options.maxTokens ?? 16_384,
    cacheRetention: options.cacheRetention,
    sessionId: options.sessionId,
    onPayload: (body: unknown) => {
      payload = body as Record<string, any>;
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
  return JSON.parse(JSON.stringify(payload));
}

describe("request shape common to every model", () => {
  test("posts to <base>/chat/completions", async () => {
    await capture(model("intern-s2"));
    assert.equal(requestedUrl, `${DEFAULT_BASE_URL}/chat/completions`);
  });

  test("streams, and asks for usage in the stream", async () => {
    const body = await capture(model("intern-s2"));
    assert.equal(body.stream, true);
    assert.deepEqual(body.stream_options, { include_usage: true });
  });

  test("uses max_tokens, not the auto-detected max_completion_tokens", async () => {
    const body = await capture(model("intern-s2"), { maxTokens: 4096 });
    assert.equal(body.max_tokens, 4096);
    assert.equal("max_completion_tokens" in body, false);
  });

  test("sends no forbidden field on a plain turn", async () => {
    const body = await capture(model("intern-s2"));
    for (const field of FORBIDDEN_FIELDS) {
      assert.equal(field in body, false, `${field} must not reach the wire`);
    }
  });

  test("sends no forbidden field even with a session id and a long cache retention", async () => {
    // The two options that make pi emit prompt_cache_key / prompt_cache_retention
    // on other providers.
    const body = await capture(model("intern-s2"), {
      sessionId: "session-123",
      cacheRetention: "long",
    });
    for (const field of FORBIDDEN_FIELDS) {
      assert.equal(field in body, false, `${field} must not reach the wire`);
    }
  });

  test("uses the system role, never developer", async () => {
    const body = await capture(model("intern-s2"));
    assert.equal(body.messages[0].role, "system");
    assert.equal(body.messages[0].content, "You are pi, a coding agent.");
    assert.equal(
      body.messages.some((m: any) => m.role === "developer"),
      false,
    );
  });

  test("sends plain function tools with no strict flag", async () => {
    const body = await capture(model("intern-s2"), { tools: [weatherTool] });
    assert.equal(body.tools.length, 1);
    const fn = body.tools[0].function;
    assert.equal(body.tools[0].type, "function");
    assert.equal(fn.name, "get_weather");
    assert.deepEqual(fn.parameters.properties.city, { type: "string", description: "City name" });
    assert.equal("strict" in fn, false, "strict JSON-schema tools are not documented here");
  });
});

describe("the whole catalog × every thinking level emits no thinking parameter", () => {
  for (const entry of CATALOG) {
    test(`${entry.id}: identical, thinking-free bytes at all seven levels`, async () => {
      const bodies: string[] = [];
      for (const level of THINKING_LEVELS) {
        const body = await capture(model(entry.id), { reasoning: level, maxTokens: 2048 });
        for (const field of FORBIDDEN_FIELDS) {
          assert.equal(field in body, false, `${entry.id} @ ${level ?? "off"}: ${field} on the wire`);
        }
        assert.equal(body.model, entry.id);
        assert.equal(body.max_tokens, 2048);
        bodies.push(JSON.stringify(body));
      }
      // No thinking control means no thinking *effect*: every level must produce
      // the same request. If one level ever differs, something started honouring
      // the picker and the catalog's `reasoning: false` is being bypassed.
      assert.equal(new Set(bodies).size, 1, `${entry.id}: request varied by thinking level`);
    });
  }
});

describe("messages pi produces for a real agent turn", () => {
  test("a tool result becomes role=tool with tool_call_id and a string content", async () => {
    const body = await capture(model("intern-s2"), { transcript: toolTranscript() });
    const tool = body.messages.find((m: any) => m.role === "tool");
    assert.ok(tool, "no tool message on the wire");
    assert.equal(tool.tool_call_id, "call_1");
    assert.equal(tool.content, '{"temp_c":21}');
  });

  test("a blank tool result never reaches the wire empty — pi substitutes a placeholder", async () => {
    // Two other gateways in this family reject `content: ""` on a tool message,
    // and one of them then poisoned every later request in the session. Here the
    // trap cannot fire, for two independent reasons, and both are worth pinning:
    //   1. pi-ai itself replaces an empty tool result with "(no tool output)"
    //      before the request is built (this assertion);
    //   2. the gateway accepted a genuinely blank `content: ""` when it was sent
    //      by raw HTTP on 2026-10-08 (HTTP 200, finish_reason stop).
    // So there is nothing for a payload hook to fix, and this test is what stops a
    // future edit from inventing one.
    const body = await capture(model("intern-s2"), { transcript: toolTranscript({ toolResultText: "" }) });
    const tool = body.messages.find((m: any) => m.role === "tool");
    assert.equal(tool.content, "(no tool output)");
    assert.notEqual(tool.content, "");
  });

  test("a replayed assistant turn keeps its tool call and reasoning field", async () => {
    const body = await capture(
      model("intern-s2"),
      { transcript: toolTranscript({ assistantThinking: "The user asked about Paris." }) },
    );
    const assistant = body.messages.find((m: any) => m.role === "assistant");
    assert.equal(assistant.tool_calls[0].id, "call_1");
    assert.equal(assistant.tool_calls[0].function.name, "get_weather");
    assert.equal(assistant.tool_calls[0].function.arguments, '{"city":"Paris"}');
    // pi replays thinking under the field it parsed. That was measured accepted
    // (HTTP 200), and it is a message field, not one of the forbidden request
    // parameters.
    assert.equal(assistant.reasoning_content, "The user asked about Paris.");
    assert.equal("reasoning" in assistant, false);
  });

  test("a user turn arrives as a parts array and is accepted as-is", async () => {
    // pi sends `content: [{type:"text",…}]` for agent turns. Sarvam's gateway
    // 400s on that shape and needs a payload hook; this one was measured
    // accepting it (HTTP 200, same token count as the string form), which is why
    // index.ts registers no before_provider_request hook at all.
    const body = await capture(model("intern-s2"), { userContent: [{ type: "text", text: "Say hi." }] });
    const user = body.messages.find((m: any) => m.role === "user");
    assert.ok(Array.isArray(user.content), "pi's parts array is expected to pass through untouched");
    assert.deepEqual(user.content, [{ type: "text", text: "Say hi." }]);
  });
});

describe("images", () => {
  const png = { type: "image", mimeType: "image/png", data: "aGVsbG8=" };

  test("an image-capable model gets image_url with no detail field", async () => {
    // The docs call `image_url.detail` required (必填); measurement says it is
    // not — a detail-less image part was accepted *and seen* on intern-s2 and
    // deepseek-v4-flash-vision (both answered "red" for the test PNG). pi's
    // adapter does not emit `detail`, so the honest fix would have been a payload
    // hook; the measurement made it unnecessary.
    const body = await capture(model("intern-s2"), {
      userContent: [{ type: "text", text: "What colour?" }, png],
    });
    const user = body.messages.find((m: any) => m.role === "user");
    const image = user.content.find((p: any) => p.type === "image_url");
    assert.ok(image, "no image part on the wire");
    assert.equal(image.image_url.url, "data:image/png;base64,aGVsbG8=");
    assert.equal("detail" in image.image_url, false);
  });

  test("a text-only model never gets an image part (pi replaces it with a placeholder)", async () => {
    // glm-5.3 was measured politely refusing an image it was sent by raw HTTP
    // ("I'm unable to see the image—this model doesn't accept multim…"). Through
    // pi it cannot even happen: the adapter rewrites the image to text for a
    // model whose catalog entry has no image input.
    const body = await capture(model("glm-5.3"), {
      userContent: [{ type: "text", text: "What colour?" }, png],
    });
    const user = body.messages.find((m: any) => m.role === "user");
    const serialized = JSON.stringify(user.content);
    assert.equal(serialized.includes("image_url"), false);
    assert.equal(CATALOG_BY_ID.get("glm-5.3")!.input.includes("image"), false);
  });

  test("every model the catalog calls image-capable keeps the part, and no other does", async () => {
    for (const entry of CATALOG) {
      const body = await capture(model(entry.id), {
        userContent: [{ type: "text", text: "What colour?" }, png],
      });
      const user = body.messages.find((m: any) => m.role === "user");
      const hasImage = JSON.stringify(user.content).includes("image_url");
      assert.equal(hasImage, entry.input.includes("image"), `${entry.id}: image part presence`);
    }
  });
});
