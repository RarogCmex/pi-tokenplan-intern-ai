# 接入 OpenClaw

OpenClaw 可通过自定义模型供应商接入 TokenPlan 的 OpenAI Chat Completions 兼容接口。

部分 OpenClaw 版本可能内置其他同名 TokenPlan 提供商。为避免端点和 Key 混用，以下配置使用独立供应商 ID `tokenplan-intern`。

## 1. 设置 API Key

```bash
export TOKENPLAN_API_KEY="你的_TOKENPLAN_API_KEY"
```

如果 OpenClaw Gateway 作为后台服务运行，请确保其运行环境也能读取该变量；仅在当前终端导出变量可能不会对后台服务生效。

## 2. 添加模型供应商

编辑配置文件 `~/.openclaw/openclaw.json`，加入以下内容：

```json5
{
  agents: {
    defaults: {
      model: { primary: "tokenplan-intern/【替换为模型 ID】" }
    }
  },
  models: {
    mode: "merge",
    providers: {
      "tokenplan-intern": {
        baseUrl: "https://discovery-api.intern-ai.org.cn/v1",
        apiKey: "${TOKENPLAN_API_KEY}",
        api: "openai-completions",
        models: [
          {
            id: "【替换为模型 ID】",
            name: "【替换为模型名称】"
          }
        ]
      }
    }
  }
}
```

也可在 OpenClaw Control UI 的 `Settings → Model Providers` 中添加自定义供应商，并使用 `Test connection` 验证连接。

## 3. 选择模型

```bash
openclaw models set tokenplan-intern/【替换为模型 ID】
openclaw models list
```

## 4. 验证接入

启动会话后，先发送一个简单问题验证鉴权和文本回复，再执行一个需要读取本地文件的任务验证工具调用。

参考：[OpenClaw 模型提供商](https://docs.openclaw.ai/zh-CN/concepts/model-providers)。
