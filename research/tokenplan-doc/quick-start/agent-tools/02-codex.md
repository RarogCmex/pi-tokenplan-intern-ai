# 接入 Codex

Codex 通过 TokenPlan 的 OpenAI Responses 兼容接口调用模型。开始前请确认所选模型支持 Responses 和 Tool Call。

## 1. 设置 API Key

macOS 或 Linux：

```bash
export TOKENPLAN_API_KEY="你的_TOKENPLAN_API_KEY"
```

Windows PowerShell：

```powershell
$env:TOKENPLAN_API_KEY="你的_TOKENPLAN_API_KEY"
```

## 2. 配置模型供应商

编辑用户配置文件 `~/.codex/config.toml`：

```toml
model = "【替换为模型 ID】"
model_provider = "tokenplan"

[model_providers.tokenplan]
name = "TokenPlan"
base_url = "https://discovery-api.intern-ai.org.cn/v1"
env_key = "TOKENPLAN_API_KEY"
wire_api = "responses"
```

模型供应商必须配置在用户级 `~/.codex/config.toml`，不能只写入项目级 `.codex/config.toml`。

## 3. 启动并验证

```bash
cd /path/to/your/project
codex
```

进入 Codex 后先发送一个简单问题，再执行一个需要读取和修改项目文件的任务，验证普通响应、流式事件和工具调用。

如返回 `404`，请检查 Base URL 是否包含 `/v1`，并确认模型支持 [Responses API](../../api-reference/04-responses.md)。模型可见不代表一定支持 Responses。当前接口不支持 `previous_response_id`，客户端携带该参数时也会返回 `404`。

参考：[Codex 配置参考](https://learn.chatgpt.com/docs/config-file/config-reference)。
