# 获取模型列表

获取当前 API Key 有权调用的模型。调用该接口不扣减墨点额度。

```http
GET /v1/models
```

## 请求示例

```bash
curl https://discovery-api.intern-ai.org.cn/v1/models \
  -H "Authorization: Bearer $TOKENPLAN_API_KEY"
```

该接口没有请求体。

## 响应示例

```json
{
  "object": "list",
  "data": [
    {
      "id": "【正式模型 ID】",
      "object": "model"
    }
  ]
}
```

## 响应字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `object` | string | 固定为 `list` |
| `data` | array | 当前 API Key 可见的模型列表 |
| `data[].id` | string | API 请求中 `model` 参数的取值 |
| `data[].object` | string | 模型对象类型 |

此接口返回可见模型，不表示每个模型都支持 Chat Completions、Responses 和 Anthropic Messages。选择模型时还应查看[模型限额与计费](../quick-start/04-model-limits-and-pricing.md)。
