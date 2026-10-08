# Anthropic Messages API

使用 Anthropic Messages 兼容格式创建模型消息，支持非流式和流式输出。

```http
POST /v1/messages
```

> 不支持通过请求参数开启、关闭或调整模型思考强度，例如 `thinking`、`thinking.budget_tokens`、`output_config.effort`。请不要传入这类参数。

不同模型的上下文长度和能力可能不同，请先查看[模型限额与计费](../quick-start/04-model-limits-and-pricing.md)。

## 请求

### 请求头

| 请求头 | 必填 | 值 |
|---|---:|---|
| `x-api-key` | 是 | `<TOKENPLAN_API_KEY>` |
| `anthropic-version` | 建议 | `2023-06-01` |
| `Content-Type` | 是 | `application/json` |

### 常用参数

| 参数 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `model` | string | 是 | 支持 Anthropic Messages 的模型 ID |
| `messages` | array | 是 | 对话消息，角色为 `user` 或 `assistant` |
| `max_tokens` | integer | 是 | 最大输出 Token 数，必须大于 `0` |
| `system` | string / array | 否 | 系统提示词，不要放在 `messages` 中 |
| `stream` | boolean | 否 | 是否使用 SSE 流式返回，默认 `false` |
| `temperature` | number | 否 | 采样温度，支持范围以模型为准 |
| `top_p` | number | 否 | 核采样参数 |
| `stop_sequences` | string[] | 否 | 自定义停止序列 |
| `tools` | array | 否 | 客户端工具定义，是否可用取决于模型 |
| `tool_choice` | object | 否 | 控制是否调用工具 |

基础文本消息使用字符串形式即可：

```json
{"role": "user", "content": "你好，请介绍一下自己。"}
```

需要传入图片或工具结果时，`content` 可以使用内容块数组。图片输入支持 URL 和 Base64，示例见下文；请确保所选模型支持图片理解。

## 请求示例

```bash
curl https://discovery-api.intern-ai.org.cn/v1/messages \
  -H "x-api-key: $TOKENPLAN_API_KEY" \
  -H "anthropic-version: 2023-06-01" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "【替换为正式模型 ID】",
    "max_tokens": 1024,
    "system": "你是一名严谨的科研助手。",
    "messages": [
      {"role": "user", "content": "请用一句话解释检索增强生成。"}
    ]
  }'
```

### 多模态：图片 URL

```json
{
  "model": "【替换为正式模型 ID】",
  "max_tokens": 1024,
  "messages": [
    {
      "role": "user",
      "content": [
        {
          "type": "image",
          "source": {
            "type": "url",
            "url": "https://example.com/image.jpg"
          }
        },
        {"type": "text", "text": "请描述这张图片。"}
      ]
    }
  ]
}
```

### 多模态：Base64 图片

Anthropic 格式的 `source.data` 只填写 Base64 数据，不包含 `data:image/...;base64,` 前缀：

```json
{
  "model": "【替换为正式模型 ID】",
  "max_tokens": 1024,
  "messages": [
    {
      "role": "user",
      "content": [
        {
          "type": "image",
          "source": {
            "type": "base64",
            "media_type": "image/jpeg",
            "data": "【图片 Base64 数据】"
          }
        },
        {"type": "text", "text": "请描述这张图片。"}
      ]
    }
  ]
}
```

使用 Anthropic Python SDK：

```python
import os
from anthropic import Anthropic

client = Anthropic(
    api_key=os.environ["TOKENPLAN_API_KEY"],
    base_url="https://discovery-api.intern-ai.org.cn",
)

message = client.messages.create(
    model="【替换为正式模型 ID】",
    max_tokens=1024,
    messages=[
        {"role": "user", "content": "请用一句话解释检索增强生成。"}
    ],
)

print(message.content[0].text)
```

## 非流式响应

```json
{
  "id": "msg_xxxxxxxxxxxx",
  "type": "message",
  "role": "assistant",
  "model": "【模型 ID】",
  "content": [
    {
      "type": "text",
      "text": "检索增强生成会先检索相关资料，再结合资料生成更准确的回答。"
    }
  ],
  "stop_reason": "end_turn",
  "stop_sequence": null,
  "usage": {
    "input_tokens": 24,
    "output_tokens": 32
  }
}
```

调用方通常只需要关注：

- `content`：模型返回的文本或工具调用内容块
- `stop_reason`：结束原因，例如 `end_turn`、`max_tokens`、`tool_use`
- `usage`：本次请求的 Token 用量

## 流式响应

请求中设置 `"stream": true`。文本生成时的典型事件顺序如下：

```text
event: message_start
data: {"type":"message_start","message":{"id":"msg_xxx","role":"assistant","content":[]}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"检索增强生成"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_stop
data: {"type":"message_stop"}
```

建议使用 Anthropic SDK 解析流式事件，并忽略暂不认识的事件类型。

错误格式和状态码请查看[错误对象与公共响应头](./06-errors-and-headers.md)。
