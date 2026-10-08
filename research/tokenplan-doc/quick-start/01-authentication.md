# 鉴权：创建 API Key

TokenPlan 使用 API Key 鉴权。创建 Key 后，请将其放入请求头或 SDK 配置中。

## 创建 API Key

进入：

```text
个人中心 → TokenPlan → API Key
```

点击“创建 API Key”，填写便于识别的名称并立即复制完整 Key。完整 Key 仅展示一次，关闭页面后无法再次查看。

使用规则：

- 单用户最多创建 10 个 API Key。
- 全部 API Key 共享用户墨点账户。
- 全部 API Key 合并计算用户 RPM 和 TPM 限额。
- Key 删除或停用后将无法继续调用 API。

## 设置环境变量

macOS 或 Linux：

```bash
export TOKENPLAN_API_KEY="你的_TOKENPLAN_API_KEY"
```

Windows PowerShell：

```powershell
$env:TOKENPLAN_API_KEY="你的_TOKENPLAN_API_KEY"
```

## 请求鉴权

OpenAI 兼容接口：

```http
Authorization: Bearer <TOKENPLAN_API_KEY>
Content-Type: application/json
```

Anthropic 兼容接口：

```http
x-api-key: <TOKENPLAN_API_KEY>
anthropic-version: 1.0
Content-Type: application/json
```

不要将 API Key 写入代码、提交到代码仓库或粘贴到公开的截图和日志中。怀疑 Key 泄露时，请立即停用或删除并创建新 Key。

下一步：[获取并选择模型](./02-get-and-select-model.md)。
