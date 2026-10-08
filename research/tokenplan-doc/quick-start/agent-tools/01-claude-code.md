# 接入 Claude Code

Claude Code 通过 TokenPlan 的 Anthropic Messages 兼容接口调用模型。开始前请确认所选模型支持 Anthropic Messages 和 Tool Use。

## 1. 安装 Claude Code

安装 Node.js 18 或更高版本后执行：

```bash
npm install -g @anthropic-ai/claude-code
claude --version
```

## 2. 配置环境变量

macOS 或 Linux：

```bash
export ANTHROPIC_BASE_URL="https://discovery-api.intern-ai.org.cn"
export ANTHROPIC_AUTH_TOKEN="你的_TOKENPLAN_API_KEY"
export ANTHROPIC_MODEL="【替换为模型 ID】"
```

Windows PowerShell：

```powershell
$env:ANTHROPIC_BASE_URL="https://discovery-api.intern-ai.org.cn"
$env:ANTHROPIC_AUTH_TOKEN="你的_TOKENPLAN_API_KEY"
$env:ANTHROPIC_MODEL="【替换为模型 ID】"
```

如需让 Claude Code 的不同模型档位统一使用同一模型，可增加：

```bash
export ANTHROPIC_DEFAULT_OPUS_MODEL="【替换为模型 ID】"
export ANTHROPIC_DEFAULT_SONNET_MODEL="【替换为模型 ID】"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="【替换为模型 ID】"
```

## 3. 启动并验证

```bash
cd /path/to/your/project
claude
```

进入 Claude Code 后先发送一个简单问题，再执行一个需要读取项目文件的任务，验证普通对话和工具调用。普通对话可用但文件操作失败时，请确认模型和接口均支持 Tool Use。

如返回鉴权错误，请检查 Base URL、Key 是否完整，以及 TokenPlan Anthropic 接口是否接受 `ANTHROPIC_AUTH_TOKEN` 使用的鉴权方式。
