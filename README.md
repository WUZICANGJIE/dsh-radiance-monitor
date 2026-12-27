# Radiance Monitor

**简体中文** · [English](https://github.com/WUZICANGJIE/dsh-radiance-monitor/blob/main/docs/README.en.md)

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 侧栏查看 Radiance 的吞吐量、请求队列、KV 缓存和 GPU 使用情况。打开面板不会加载模型。

![Radiance 监控面板，展示吞吐量、队列和 GPU 指标（模拟负载）](https://raw.githubusercontent.com/WUZICANGJIE/dsh-radiance-monitor/main/docs/images/overview.png)

## 安装

需要 DSH 所有者权限。先在运行 DSH 的电脑上设置 `RADIANCE_API_KEY`。**密钥会通过 HTTP 明文发往指定地址，只在可信网络使用。** 如果装过本地版，请先停用，安装后重新填写地址。

```sh
dsh plugin --profile web add @wuzicangjie/dsh-radiance-monitor
```

重启 DSH，刷新网页。

## 开始使用

1. 打开 **插件 → Radiance 原生监控面板**，填写服务器的 **IP 地址**（私网 IPv4）和 **端口**，点 **保存**。
2. 从侧栏打开 **Radiance**，选择要查看的模型和时间范围。设置页和监控面板会随 DSH 切换简体中文和英文。

## 可选：自动同步模型

只看监控不必开启同步。打开 **自动同步模型** 并点 **保存** 后，DSH 会在启动、连接配置变更时以及之后每 30 秒检查一次模型列表。关掉面板也会继续同步。

同步时，插件会根据模型类型、能力和名称跳过语音识别、语音合成、向量化、重排和图像生成等专用模型。它们仍会出现在监控总览中。支持图片或音频输入的对话模型仍可选。

**同步会覆盖 `radiance` 下手填的模型和参数。** 服务器下架的模型会从 DSH 移除。关闭同步只能停止后续更新，不会还原原来的配置。

<details>
<summary>同步失败或模型列表为空时会怎样？</summary>

连接失败会保留上次配置。服务器正常返回空列表时，插件会移除这条路由，有可用模型后再重建。如果默认模型或旧会话的模型已经下架，请另选模型。

插件只管理 DSH 原生 pi-ai 配置中的 `radiance`，不接管继承或独立注册的同名路由。同步包含上下文长度、最大输出、图片输入和推理档位，不会调整压缩预设。上下文窗口较小的模型可能因预留空间不足而无法切换。

</details>

---

[npm](https://www.npmjs.com/package/@wuzicangjie/dsh-radiance-monitor) · [MITNC-1.0 (MIT + NO CLAUDE)](https://github.com/WUZICANGJIE/dsh-radiance-monitor/blob/main/LICENSE)
