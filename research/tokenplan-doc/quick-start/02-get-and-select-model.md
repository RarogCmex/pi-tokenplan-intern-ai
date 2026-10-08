# 获取并选择模型

调用 API 时，需要将模型 ID 填入请求的 `model` 参数。你可以从 TokenPlan“模型列表”页面复制模型 ID，也可以通过 API 获取当前 Key 可调用的模型。

## 获取模型列表

```bash
curl https://discovery-api.intern-ai.org.cn/v1/models \
  -H "Authorization: Bearer $TOKENPLAN_API_KEY"
```

响应中的 `data[].id` 即模型 ID：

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

获取模型列表不会扣减墨点。完整字段说明请查看[获取模型列表 API](../api-reference/02-list-models.md)。

## 选择模型

选择模型时依次确认：

1. 模型支持准备调用的接口：Chat Completions、Responses 或 Anthropic Messages。
2. 模型支持任务需要的能力，例如 Tool Call、流式输出或多模态输入。
3. 模型的上下文长度、最大输出 Token 和墨点价格符合需求。

`GET /v1/models` 返回可见模型，但不代表每个模型都支持全部接口。具体能力以[模型限额与计费](./04-model-limits-and-pricing.md)中的清单为准。

下一步：[完成首次调用](./03-first-api-call.md)。
