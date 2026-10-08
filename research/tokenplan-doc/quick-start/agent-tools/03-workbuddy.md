# 接入 WorkBuddy

WorkBuddy 可通过自定义 API 接入 TokenPlan 的 OpenAI Chat Completions 兼容接口。

## 1. 打开模型设置

进入：

```text
头像 → 设置 → 模型 → 自定义模型 → 添加模型 → 提供商
```

如果客户端出现同名 TokenPlan 预设入口，请先确认其 Base URL 与本文档一致；不一致时提供商应选择“自定义 / Custom”。

## 2. 填写模型信息

| 配置项 | 值 |
|---|---|
| 接口地址 | TokenPlan URL |
| API Key | 你的 TokenPlan API Key |
| 模型名称 | 从 TokenPlan“模型列表”复制 |
| 工具调用 | 仅在模型已支持 Tool Call 时启用 |

TokenPlan URL 的填写方式取决于客户端界面：

- 标准模式会自动补全 `/chat/completions` 时，填写 Base URL：`https://discovery-api.intern-ai.org.cn/v1`。
- 已开启“自定义协议”或界面要求完整接口地址时，填写：`https://discovery-api.intern-ai.org.cn/v1/chat/completions`。

## 3. 保存并验证

保存后在模型选择器中选择该模型，先发送一个简单问题验证鉴权和文本回复，再发起一个需要读取本地文件的任务验证工具调用。如连接失败，请重新检查 URL、API Key 和模型 ID。

参考：[WorkBuddy 模型配置](https://cloud.tencent.com/document/product/1831/134445)。
