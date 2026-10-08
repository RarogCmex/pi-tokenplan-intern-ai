# 错误码

调用失败时，请根据 HTTP 状态码和错误码处理，并保存完整 `request_id` 以便排查。

| HTTP 状态码 | 错误码 | 含义 | 是否建议重试 | 处理方式 |
|---:|---|---|---:|---|
| 400 | `invalid_request_error` | 请求格式或参数错误 | 否 | 根据错误信息修改请求 |
| 401 | `invalid_api_key` | API Key 缺失或无效 | 否 | 检查或重新创建 API Key |
| 403 | `api_key_disabled` | API Key 已停用 | 否 | 检查 TokenPlan 权限状态 |
| 403 | `user_disabled` | 用户已停用 | 否 | 联系管理员确认账号状态 |
| 403 | `whitelist_required` | 未在调用白名单内 | 否 | 申请白名单权限 |
| 404 | `model_not_available` | 模型不存在或无调用权限 | 否 | 重新获取并复制有效模型 ID |
| 404 | `not_found` | 接口或资源不存在 | 否 | 检查请求 URL |
| 409 | `model_conflict` | 模型配置冲突 | 否 | 稍后重试或联系支持 |
| 429 | `rate_limit_exceeded` | 超过 RPM 或 TPM | 是 | 退避后重试并降低调用频率 |
| 429 | `quota_exceeded` | 可用墨点额度不足 | 否 | 补充墨点后再重试 |
| 500 | `internal_error` | TokenPlan 内部异常 | 是 | 稍后重试，持续失败时联系支持 |
| 502 | `upstream_failure` | 上游模型服务异常 | 是 | 稍后重试 |
| 503 | `service_unavailable` | 服务暂时不可用 | 是 | 稍后重试 |
| 504 | `timeout` | 模型响应超时 | 是 | 稍后重试或减少请求规模 |

同一 HTTP 状态码下可能返回语义更细的错误码（例如 502 还可能返回 `channel_unreachable`、`media_fetch_failed`，503 还可能返回 `auth_service_unavailable`、`quota_config_changing`、`quota_service_unavailable`、`channel_credential_unavailable`、`media_resolver_unavailable`），这些细码均按其所属状态码的重试建议处理。

`429` 必须按 `error.code` 区分：`rate_limit_exceeded` 表示限速，可退避重试；`quota_exceeded` 表示墨点额度不足，不应自动重试，需先补充墨点。注意 Anthropic 兼容接口（`/v1/messages`）的错误体不含 `error.code`，墨点额度不足与限速均返回 `error.type: rate_limit_error`，此时应依据 `Retry-After` 响应头和 `error.message` 判断。

对于 `500`、`502`、`503`、`504` 和未开始输出时的 `rate_limit_exceeded`，建议使用有限次数的指数退避重试。参数错误、鉴权失败和墨点额度不足（`quota_exceeded`）不应自动重试。

上表仅列 TokenPlan 返回的错误码（响应体含 `error` 对象和 `request_id`）。部分场景下（如未知路由 `404`、方法不符 `405`、请求体超限 `413`、服务过载 `503`）响应体可能不含错误对象与 `request_id`，客户端应以 HTTP 状态码为主判断，详见[错误对象与公共响应头](../api-reference/06-errors-and-headers.md)。

反馈问题时请提供：

- 完整 `request_id`
- 调用时间
- 模型 ID
- API Key 名称（不要提供完整 Key）
- 问题现象

错误响应格式和字段定义请查看[错误对象与公共响应头](../api-reference/06-errors-and-headers.md)。
