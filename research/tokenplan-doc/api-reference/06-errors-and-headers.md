# 错误对象与公共请求/响应头

TokenPlan API 使用 HTTP 状态码表示请求结果。调用失败时，客户端应同时记录 HTTP 状态码、错误对象和请求追踪 ID。

本页不是独立业务接口，因此没有单独的请求体参数；以下规则适用于 `/v1/models`、`/v1/chat/completions`、`/v1/responses` 和 `/v1/messages`。

## 兼容性说明

| 标记 | 含义 |
|---|---|
| 已支持 | 当前文档已明确支持 |
| 部分支持 | 仅部分接口、取值或子字段支持 |
| 未校验 | TokenPlan 接受该字段但不校验其取值与行为 |

## 公共请求头

### OpenAI 兼容接口

适用于 `/v1/models`、`/v1/chat/completions` 和 `/v1/responses`。

| 请求头 | 必填 | 支持情况 | 说明 |
|---|---:|---|---|
| `Authorization` | 是 | 已支持 | `Bearer <TOKENPLAN_API_KEY>` |
| `Content-Type` | POST 请求是 | 已支持 | `application/json`；`GET /v1/models` 可不传 |
| `Accept` | 否 | 未校验 | TokenPlan 不校验；非流式 `application/json`，流式 `text/event-stream` |
| `OpenAI-Beta` | 否 | 未校验 | TokenPlan 不校验 |
| `X-Client-Request-Id` | 否 | 已支持 | 客户端自定义追踪 ID，TokenPlan 不将其作为响应 `request_id` 回传 |

### Anthropic 兼容接口

适用于 `/v1/messages`。

| 请求头 | 必填 | 支持情况 | 说明 |
|---|---:|---|---|
| `x-api-key` | 是 | 已支持 | TokenPlan API Key |
| `anthropic-version` | 是 | 已支持 | 客户端按模型要求的版本填写（Anthropic 官方常见值为 `2023-06-01`） |
| `Content-Type` | 是 | 已支持 | `application/json` |
| `Accept` | 否 | 未校验 | TokenPlan 不校验 |
| `anthropic-beta` | 否 | 未校验 | Beta 功能列表，TokenPlan 不校验 |
| `anthropic-user-profile-id` | 否 | 未校验 | TokenPlan 不校验 |

## 非流式错误响应

### OpenAI 兼容错误对象

```json
{
  "error": {
    "message": "The model is not available.",
    "type": "model_not_available",
    "param": "model",
    "code": "model_not_available"
  },
  "request_id": "req_xxxxxxxxxxxx"
}
```

| 字段 | 类型 | 必填 | 支持情况 | 说明 |
|---|---|---:|---|---|
| `error` | object | 是 | 已支持 | 错误详情 |
| `error.message` | string | 是 | 已支持 | 面向开发者的错误说明；文本可能变化 |
| `error.type` | string | 是 | 已支持 | 错误大类 |
| `error.param` | string / null | 否 | 已支持 | 引发错误的请求参数 |
| `error.code` | string / null | 否 | 已支持 | 供程序判断的错误码 |
| `request_id` | string | 是 | 已支持 | 本次请求的唯一追踪 ID |

客户端逻辑应优先根据 HTTP 状态码和 `error.code` 判断，不要依赖 `error.message` 的完整文本。

### Anthropic 兼容错误对象

`/v1/messages` 返回 Anthropic 错误结构，不使用 OpenAI 兼容错误对象。错误体不含 `error.code`，客户端需通过 HTTP 状态码和 `error.type` 判断。

```json
{
  "type": "error",
  "error": {
    "type": "invalid_request_error",
    "message": "The model is not available."
  },
  "request_id": "req_xxxxxxxxxxxx"
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `type` | string | 是 | 固定为 `error` |
| `error.type` | string | 是 | Anthropic 风格错误类型，按 HTTP 状态码映射，见下表 |
| `error.message` | string | 是 | 面向开发者的错误说明；文本可能变化 |
| `request_id` | string | 是 | 本次请求的唯一追踪 ID |

`error.type` 按 HTTP 状态码映射：

| HTTP 状态码 | `error.type` |
|---:|---|
| 400 | `invalid_request_error` |
| 401 | `authentication_error` |
| 403 | `permission_error` |
| 404 | `not_found_error` |
| 413 | `request_too_large` |
| 429 | `rate_limit_error` |
| 529 | `overloaded_error` |
| 其他 | `api_error` |

`429` 在 Anthropic 接口下统一映射为 `rate_limit_error`，无法通过 `error.type` 区分限速与积分不足；积分不足时会携带 `Retry-After: 1` 响应头，可据此与限速区分。

## 流式错误响应

流式请求在 HTTP 连接建立后仍可能失败。客户端不能只检查初始 HTTP 状态码，还应处理流中的失败事件。

### Responses API

```text
event: response.failed
data: {"type":"response.failed","response":{"id":"resp_xxx","status":"failed","error":{"code":"server_error","message":"The model failed to generate a response."}}}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `type` | string | `response.failed` |
| `sequence_number` | integer | 事件序号，是否返回取决于模型 |
| `response.id` | string | 响应 ID |
| `response.status` | string | `failed` |
| `response.error.code` | string | 错误码 |
| `response.error.message` | string | 错误说明 |

`response.incomplete` 不是失败事件，但表示输出不完整；客户端应检查 `response.incomplete_details.reason`。

### Anthropic Messages API

```text
event: error
data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `type` | string | 固定为 `error` |
| `error.type` | string | 错误类型 |
| `error.message` | string | 错误说明 |

`/v1/messages` 流式错误沿用上方非流式 Anthropic 错误对象结构（`type: "error"`）。

### Chat Completions API

流式 Chat Completions 的 SSE 事件由模型产生，TokenPlan 不改写流内错误格式，也不主动注入 JSON 错误块或 `data: [DONE]`；是否发送错误块与结束标记取决于模型。客户端应将连接异常、非 JSON 数据和未收到结束标记视为可观测错误。

## HTTP 状态码

| HTTP 状态码 | 说明 | 客户端建议 |
|---:|---|---|
| `400` | 请求体、参数或消息结构错误 | 修正请求，不直接重试 |
| `401` | API Key 缺失、无效或已撤销 | 检查密钥，不重试 |
| `403` | API Key、用户或模型无权限 | 检查权限，不直接重试 |
| `404` | 模型或接口不存在 | 检查 URL 和模型 ID |
| `405` | 请求方法不被支持 | 改用允许的方法 |
| `409` | 模型配置冲突（`model_conflict`） | 根据错误码决定是否重试 |
| `413` | 请求体过大 | 减少输入、图片或文件大小 |
| `429` | 限速（`rate_limit_exceeded`）或积分不足（`quota_exceeded`） | 限速可退避重试；积分不足不重试，先补充积分 |
| `500` | TokenPlan 内部异常 | 退避重试并记录请求 ID |
| `502` | 模型服务异常 | 退避重试 |
| `503` | 服务暂时不可用 | 退避重试 |
| `504` | 模型响应超时（`timeout`） | 退避重试，必要时缩短输入 |

部分场景下（如未知路由、方法不符、请求体超限、过载或内部异常），响应体可能不含标准错误对象与 `request_id`，客户端不应强依赖响应体字段，应以 HTTP 状态码为主判断。

完整错误码和处理建议请查看[错误码](../quick-start/06-error-codes.md)。

## 错误类型与错误码

下表为 OpenAI 兼容接口（`/v1/models`、`/v1/chat/completions`、`/v1/responses`）已落实的 `error.type` 与 `error.code`。Anthropic 兼容接口（`/v1/messages`）不返回 `error.code`，其 `error.type` 见上方 Anthropic 错误对象一节。

| HTTP 状态码 | 场景 | `error.type` | `error.code` |
|---:|---|---|---|
| 400 | 请求参数错误 | `invalid_request_error` | `invalid_request_error` |
| 400 | 媒体输入无效 | `invalid_media` | `invalid_media` |
| 401 | API Key 无效 | `invalid_request_error` | `invalid_api_key` |
| 403 | API Key 已停用 | `invalid_request_error` | `api_key_disabled` |
| 403 | 用户已停用 | `invalid_request_error` | `user_disabled` |
| 403 | 需白名单权限 | `invalid_request_error` | `whitelist_required` |
| 404 | 模型不存在或不可用 | `model_not_available` | `model_not_available` |
| 404 | 接口或资源不存在 | `invalid_request_error` | `not_found` |
| 409 | 模型配置冲突 | `model_conflict` | `model_conflict` |
| 429 | 请求限速 | `rate_limit_exceeded` | `rate_limit_exceeded` |
| 429 | 积分不足 | `quota_exceeded` | `quota_exceeded` |
| 500 | TokenPlan 内部异常 | `internal_error` | `internal_error` |
| 502 | 模型服务异常 | `bad_gateway_error` | `upstream_failure` |
| 502 | 通道不可达 | `channel_unreachable` | `channel_unreachable` |
| 502 | 媒体获取失败 | `media_fetch_failed` | `media_fetch_failed` |
| 503 | 服务暂时不可用 | `service_unavailable` | `service_unavailable` |
| 503 | 鉴权服务不可用 | `service_unavailable` | `auth_service_unavailable` |
| 503 | 配额配置切换中 | `quota_config_changing` | `quota_config_changing` |
| 503 | 配额服务不可用 | `quota_service_unavailable` | `quota_service_unavailable` |
| 503 | 通道凭证不可用 | `channel_credential_unavailable` | `channel_credential_unavailable` |
| 503 | 媒体解析服务不可用 | `media_resolver_unavailable` | `media_resolver_unavailable` |
| 504 | 模型响应超时 | `timeout_error` | `timeout` |

## 公共响应头

### 基础响应头

| 响应头 | 支持情况 | 说明 |
|---|---|---|
| `Content-Type` | 已支持 | 非流式为 `application/json`；流式为 `text/event-stream` |
| `X-Request-Id` | 已支持 | 所有接口均返回，服务端生成的请求追踪 ID；与错误体中 `request_id` 一致 |
| `request-id` | 部分支持 | 仅 `/v1/messages`（Anthropic 兼容接口）返回，值同 `X-Request-Id` |
| `Retry-After` | 部分支持 | 仅积分不足（`429` + `quota_exceeded`）时返回，固定为 `1`（秒）；限速 `429`（`rate_limit_exceeded`）不返回此头，需客户端自行退避 |

响应头名称大小写不敏感。

### 限速响应头

TokenPlan 当前**不返回** `x-ratelimit-*` 系列响应头（`x-ratelimit-limit-requests`、`x-ratelimit-remaining-requests`、`x-ratelimit-reset-requests`、`x-ratelimit-limit-tokens`、`x-ratelimit-remaining-tokens`、`x-ratelimit-reset-tokens`）。客户端应通过 HTTP 状态码 `429`、`error.code`（`rate_limit_exceeded` / `quota_exceeded`）与 `Retry-After` 判断限速状态，不要依赖这些头。

## 重试建议

| 场景 | 是否重试 | 建议 |
|---|---|---|
| `400`、`401`、`403`、`404`、`405`、`409`、`413` | 通常否 | 先修正请求、凭证或权限 |
| `429`（`rate_limit_exceeded`） | 可以 | 降低频率并使用带随机抖动的指数退避 |
| `429`（`quota_exceeded`） | 否 | 先补充积分，重试无意义 |
| `500`、`502`、`503`、`504` | 可以 | 优先遵循 `Retry-After`，否则使用带随机抖动的指数退避 |
| 流式连接中断 | 可以 | 记录已接收内容；是否能无状态续传取决于具体接口 |

联系技术支持时，请提供 HTTP 状态码、完整错误对象、请求时间、模型 ID 和 `request_id`/响应头请求 ID；不要提供完整 API Key。
