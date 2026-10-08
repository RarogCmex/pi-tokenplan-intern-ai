# 接入 Agent 工具

TokenPlan 可作为 Agent 工具的模型服务。不同客户端使用的接口协议和配置方式不同，请选择对应指南。

## 接入前准备

1. [创建 API Key](./01-authentication.md)。
2. [获取模型 ID](./02-get-and-select-model.md)。
3. 确认模型支持接口协议。
4. 确认墨点、RPM 和 TPM 额度充足。

## 通用接入信息

| 配置项 | 值 |
|---|---|
| OpenAI Base URL | `https://discovery-api.intern-ai.org.cn/v1` |
| OpenAI Chat Completions URL | `https://discovery-api.intern-ai.org.cn/v1/chat/completions` |
| OpenAI Responses URL | `https://discovery-api.intern-ai.org.cn/v1/responses` |
| Anthropic Base URL | `https://discovery-api.intern-ai.org.cn` |
| API Key | 在 TokenPlan“API Key”页面创建 |
| 模型 ID | 从 TokenPlan“模型列表”复制 |

## 配置指南

| Agent 工具 | 使用接口 | 指南 |
|---|---|---|
| Claude Code | Anthropic Messages | [查看指南](./agent-tools/01-claude-code.md) |
| Codex | OpenAI Responses | [查看指南](./agent-tools/02-codex.md) |
| WorkBuddy | OpenAI Chat Completions | [查看指南](./agent-tools/03-workbuddy.md) |
| QoderWork | 客户端模型通道 | [查看指南](./agent-tools/04-qoderwork.md) |
| OpenClaw | OpenAI Chat Completions | [查看指南](./agent-tools/05-openclaw.md) |
| Hermes | OpenAI Chat Completions | [查看指南](./agent-tools/06-hermes.md) |

模型能够完成普通对话，不代表 Agent 工具调用一定可用。完整 Agent 工作流需要模型、TokenPlan 接口和客户端同时支持 Tool Call。

本文中的 Base URL 与 API Key 仅适用于本 TokenPlan 服务。不要与其他同名产品的地址、Key 或客户端内置通道混用。
