# 接入 QoderWork

本指南仅适用于已经提供 TokenPlan 模型通道的 QoderWork 版本。QoderWork 与 Qoder IDE、Qoder CLI 是不同产品，配置入口不能混用。

## 1. 打开模型设置

```text
QoderWork 设置 → 模型 → 添加模型 → TokenPlan
```

## 2. 配置模型

| 配置项 | 值 |
|---|---|
| API Key | 在 TokenPlan”API Key”页面创建 |
| 模型 | 从客户端展示的 TokenPlan 模型列表中选择 |
| Base URL | 由客户端内置，不要求用户填写 |

填写 API Key 后先验证连接，再选择模型并保存。

## 3. 验证接入

配置完成后先发送一个简单问题验证文本回复，再执行一个需要读取本地文件的任务验证工具调用。如设置中没有 TokenPlan 通道，说明当前 QoderWork 版本尚不能按本指南接入。

参考：[QoderWork 产品文档](https://docs.qoder.com/qoderwork/introduction)。
