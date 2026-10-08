# Chat Completions API

使用 OpenAI Chat Completions 兼容格式生成模型回复，支持非流式和流式输出。

```http
POST /v1/chat/completions
```

不同模型的上下文长度和能力可能不同，请先查看[模型限额与计费](../quick-start/04-model-limits-and-pricing.md)。

## 请求

### 请求头

| 请求头 | 必填 | 值 |
|---|---:|---|
| `Authorization` | 是 | `Bearer <TOKENPLAN_API_KEY>` |
| `Content-Type` | 是 | `application/json` |

### 常用参数

| 参数 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `model` | string | 是 | 模型 ID，可通过[模型列表接口](./02-list-models.md)获取 |
| `messages` | array | 是 | 对话消息，按对话顺序传入 |
| `stream` | boolean | 否 | 是否使用 SSE 流式返回，默认 `false` |
| `max_tokens` | integer | 否 | 最大输出 Token 数 |
| `temperature` | number | 否 | 采样温度，支持范围以模型为准 |
| `top_p` | number | 否 | 核采样参数，通常不建议与 `temperature` 同时调整 |
| `stop` | string / array | 否 | 遇到指定内容时停止生成 |
| `tools` | array | 否 | Function 工具定义，是否可用取决于模型 |
| `tool_choice` | string / object | 否 | 控制是否调用工具 |

`messages` 中最常用的角色：

| `role` | 说明 |
|---|---|
| `system` | 系统指令 |
| `user` | 用户输入 |
| `assistant` | 历史模型回复 |
| `tool` | 工具执行结果，需同时提供 `tool_call_id` |

基础文本消息使用字符串形式即可：

```json
{"role": "user", "content": "你好，请介绍一下自己。"}
```

图片输入支持 URL 和 Base64 Data URL，`image_url.detail` 为必填参数，可使用 `auto`、`low` 或 `high`。请确保所选模型支持图片理解；其他多模态内容和工具调用能力以具体模型为准。

## 请求示例

```bash
curl https://discovery-api.intern-ai.org.cn/v1/chat/completions \
  -H "Authorization: Bearer $TOKENPLAN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "【替换为正式模型 ID】",
    "messages": [
      {"role": "system", "content": "你是一名严谨的科研助手。"},
      {"role": "user", "content": "请用一句话解释梯度下降。"}
    ],
    "max_tokens": 1024
  }'
```

### 多模态：图片 URL

```json
{
  "model": "【替换为正式模型 ID】",
  "messages": [
    {
      "role": "user",
      "content": [
        {"type": "text", "text": "请描述这张图片。"},
        {
          "type": "image_url",
          "image_url": {
            "url": "https://example.com/image.jpg",
            "detail": "auto"
          }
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
  "messages": [
    {
      "role": "user",
      "content": [
        {"type": "text", "text": "请描述这张图片。"},
        {
          "type": "image_url",
          "image_url": {
            "url": "data:image/jpeg;base64,【图片 Base64 数据】",
            "detail": "auto"
          }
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

response = client.chat.completions.create(
    model="【替换为正式模型 ID】",
    messages=[{"role": "user", "content": "你好，请介绍一下自己。"}],
)

print(response.choices[0].message.content)
```

## 非流式响应

```json
{
  "id": "chatcmpl_xxxxxxxxxxxx",
  "object": "chat.completion",
  "created": 1720000000,
  "model": "【模型 ID】",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "梯度下降是一种沿损失函数下降最快方向逐步更新参数的优化方法。"
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 20,
    "completion_tokens": 24,
    "total_tokens": 44
  }
}
```

调用方通常只需要关注：

- `choices[].message.content`：模型回复文本
- `choices[].message.tool_calls`：模型发起的工具调用（如有）
- `choices[].finish_reason`：结束原因
- `usage`：本次请求的 Token 用量

## 流式响应

请求中设置 `"stream": true`。接口通过 SSE 返回增量内容，最后发送 `[DONE]`：

```text
data: {"choices":[{"delta":{"role":"assistant","content":"梯度"},"index":0}]}

data: {"choices":[{"delta":{"content":"下降"},"index":0}]}

data: [DONE]
```

建议使用 OpenAI SDK 处理流式事件：

```python
stream = client.chat.completions.create(
    model="【替换为正式模型 ID】",
    messages=[{"role": "user", "content": "你好"}],
    stream=True,
)

for chunk in stream:
    if chunk.choices and chunk.choices[0].delta.content:
        print(chunk.choices[0].delta.content, end="", flush=True)
```

错误格式和状态码请查看[错误对象与公共响应头](./06-errors-and-headers.md)。
