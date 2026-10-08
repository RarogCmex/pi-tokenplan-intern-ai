# 接入 Hermes

Hermes 可通过自定义供应商接入 TokenPlan 的 OpenAI Chat Completions 兼容接口。

## 方式一：交互式配置

```bash
hermes model
```

依次选择或填写：

```text
Custom endpoint (enter URL manually)
API base URL: https://discovery-api.intern-ai.org.cn/v1
API key: 你的_TokenPlan_API_Key
Choice: 1. Auto-detect [current]
Select model or type name: 【替换为模型 ID】
```

## 方式二：编辑配置文件

编辑配置文件 `~/.hermes/config.yaml`：

```yaml
model:
  default: 【替换为模型 ID】
  provider: custom
  base_url: https://discovery-api.intern-ai.org.cn/v1
  api_key: 你的_TOKENPLAN_API_KEY
```

Hermes 使用 `config.yaml` 作为模型配置来源，不要使用已废弃的 `OPENAI_BASE_URL` 或 `LLM_MODEL` 环境变量。

## 验证接入

配置完成后启动 Hermes，先发送一个简单问题验证鉴权和文本回复，再执行一个需要调用本地工具的任务验证工具调用。

如返回 `429`，请检查用户 RPM、TPM 和积分使用情况。

参考：[Hermes 模型供应商](https://github.com/hermes-agent-org/hermes/blob/main/website/docs/integrations/providers.md)。
