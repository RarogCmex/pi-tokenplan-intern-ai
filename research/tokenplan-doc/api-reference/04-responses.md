# Responses API

使用 OpenAI Responses 兼容格式创建模型响应。Codex 等 Agent 工具通过该接口接入 TokenPlan。

```http
POST /v1/responses
```

> Responses API 当前是无状态接口：不支持 `previous_response_id`。请求中传入该参数会明确返回 HTTP `404`，不会恢复历史响应。多轮对话时，请由客户端保存并重新传入所需上下文。

> 不支持通过请求参数开启、关闭或调整模型思考强度，例如 `reasoning`、`reasoning.effort`。请不要传入这类参数。

并非所有模型都支持 Responses API，请先查看[模型限额与计费](../quick-start/04-model-limits-and-pricing.md)。

## 请求

### 请求头

| 请求头 | 必填 | 值 |
|---|---:|---|
| `Authorization` | 是 | `Bearer <TOKENPLAN_API_KEY>` |
| `Content-Type` | 是 | `application/json` |

### 常用参数

| 参数 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `model` | string | 是 | 支持 Responses API 的模型 ID |
| `input` | string / array | 是 | 输入文本，或消息、工具结果等输入项 |
| `instructions` | string | 否 | 本次请求的系统级指令 |
| `stream` | boolean | 否 | 是否使用 SSE 流式返回，默认 `false` |
| `max_output_tokens` | integer | 否 | 最大输出 Token 数 |
| `tools` | array | 否 | Function 工具定义，是否可用取决于模型 |
| `tool_choice` | string / object | 否 | 控制是否调用工具 |
| `parallel_tool_calls` | boolean | 否 | 是否允许并行工具调用 |

最简单的 `input` 可以直接使用字符串。需要传入多轮消息时，使用输入项数组：

```json
[
  {"role": "user", "content": "上海今天的天气怎么样？"},
  {"role": "assistant", "content": "我需要先查询天气信息。"},
  {"role": "user", "content": "请继续。"}
]
```

图片输入支持 URL 和 Base64 Data URL，`input_image.detail` 为必填参数，可使用 `auto`、`low` 或 `high`。请确保所选模型支持图片理解；其他多模态内容和工具调用能力以具体模型为准。

## 请求示例

```bash
curl https://discovery-api.intern-ai.org.cn/v1/responses \
  -H "Authorization: Bearer $TOKENPLAN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "【替换为正式模型 ID】",
    "input": "请用三句话解释什么是检索增强生成。"
  }'
```

### 多模态：图片 URL

```json
{
  "model": "【替换为正式模型 ID】",
  "input": [
    {
      "role": "user",
      "content": [
        {"type": "input_text", "text": "请描述这张图片。"},
        {
          "type": "input_image",
          "image_url": "https://example.com/image.jpg",
          "detail": "auto"
        }
      ]
    }
  ]
}
```

### 多模态：Base64 图片

将图片编码为 Base64，并使用完整的 Data URL：

```json
{
  "model": "【替换为正式模型 ID】",
  "input": [
    {
      "role": "user",
      "content": [
        {"type": "input_text", "text": "请描述这张图片。"},
        {
          "type": "input_image",
          "image_url": "data:image/jpeg;base64,【图片 Base64 数据】",
          "detail": "auto"
        }
      ]
    }
  ]
}
```

使用 OpenAI Python SDK：

```python
import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["TOKENPLAN_API_KEY"],
    base_url="https://discovery-api.intern-ai.org.cn/v1",
)

response = client.responses.create(
    model="【替换为正式模型 ID】",
    input="请用三句话解释什么是检索增强生成。",
)

print(response.output_text)
```

## 非流式响应

```json
{
  "id": "resp_xxxxxxxxxxxx",
  "object": "response",
  "created_at": 1720000000,
  "status": "completed",
  "model": "【模型 ID】",
  "output": [
    {
      "type": "message",
      "id": "msg_xxxxxxxxxxxx",
      "status": "completed",
      "role": "assistant",
      "content": [
        {
          "type": "output_text",
          "text": "检索增强生成会先检索相关资料，再将资料与问题一起交给模型生成回答。",
          "annotations": []
        }
      ]
    }
  ],
  "usage": {
    "input_tokens": 24,
    "output_tokens": 36,
    "total_tokens": 60
  }
}
```

调用方通常只需要关注：

- `status`：响应是否完成
- `output`：模型返回的消息或函数调用
- SDK 的 `response.output_text`：聚合后的回复文本
- `usage`：本次请求的 Token 用量

`output` 可能包含消息、函数调用等不同类型的项目，客户端不应假定 `output[0]` 一定是文本。

## 流式响应

请求中设置 `"stream": true`。文本生成时最常见的事件为：

```text
event: response.created
data: {"type":"response.created","response":{"id":"resp_xxx","status":"in_progress"}}

event: response.output_text.delta
data: {"type":"response.output_text.delta","delta":"检索增强生成"}

event: response.completed
data: {"type":"response.completed","response":{"id":"resp_xxx","status":"completed"}}
```

流式事件会随输出类型不同而变化，建议使用 OpenAI SDK 解析，并忽略暂不认识的事件类型。

## 多轮对话

TokenPlan 不保存上一轮 Responses 状态。进行多轮对话时，请将需要的历史消息重新放入下一次 `input`，不要传 `previous_response_id`：

```json
{
  "model": "【模型 ID】",
  "input": [
    {"role": "user", "content": "记住代号是 Aurora。"},
    {"role": "assistant", "content": "好的，代号是 Aurora。"},
    {"role": "user", "content": "代号是什么？"}
  ]
}
```

错误格式和状态码请查看[错误对象与公共响应头](./06-errors-and-headers.md)。
