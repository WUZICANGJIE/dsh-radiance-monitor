# Radiance 监控面板

**简体中文** · [English](https://github.com/WUZICANGJIE/dsh-radiance-monitor/blob/main/docs/README.en.md)

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 侧栏查看 Radiance 的吞吐量、请求队列、KV 缓存和 GPU 使用情况。打开面板不会加载模型。

![Radiance 监控面板，展示吞吐量、队列和 GPU 指标（模拟负载）](https://raw.githubusercontent.com/WUZICANGJIE/dsh-radiance-monitor/main/docs/images/overview.png)

## 安装（DSH Web 0.4）

需要 DSH 所有者权限。**密钥通过 HTTP 明文发送，请只连接可信网络中的服务器。** 如果装过本地版，请先停用。

从 `@wuzicangjie/dsh-radiance-monitor` 迁移时，先记下 IP、端口和同步开关状态，执行 `dsh plugin --profile web remove @wuzicangjie/dsh-radiance-monitor`，再安装下方的新包。不要同时启用两版。安装后重新填写 IP 和端口，核对服务器地址，按需恢复自动同步并保存。DSH 会保留已存密钥和原来的模型路由，无需重填密钥。

```sh
dsh plugin --profile web add dsh-radiance-monitor
```

刷新 DSH 网页。

## 开始使用

1. 打开 **插件 → Radiance 监控面板**，填写服务器的 **IP 地址**（私网 IPv4）和 **端口**，核对后点 **保存**。更改地址后，监控和同步会向新服务器发送现有密钥。
2. 在 **API Key** 中输入新密钥，点 **保存密钥**。留空不修改。也可以在 DSH 主机上设置 `RADIANCE_API_KEY` 环境变量。DSH 保存的密钥优先，不会修改环境变量。
3. 从侧栏打开 **Radiance**，选择模型和时间范围。界面语言跟随 DSH。

监控、同步和 `radiance` 路由共用 `RADIANCE_API_KEY`。保存会影响共用该凭据的其他配置。若旧路由仍指向另一台服务器，请先在模型设置中核对并修正地址，再保存密钥。

## 可选：自定义子智能体并发上限

打开 **自定义子智能体并发上限**，填入每个会话的并发上限并点 **保存**。填 `0` 禁用委派，关闭开关则沿用 DSH 设置。仅在主模型使用 `radiance` 时生效，不要求开启模型同步。DSH 原有的并发和递归深度限制仍然有效，已在运行的任务不会被中断。

## 可选：自动同步模型

只看监控不必开启同步。打开 **自动同步模型** 并点 **保存** 后，DSH 会在启动、连接配置变更或在这里保存密钥时检查模型列表，之后每 30 秒检查一次。关掉面板也会继续同步。

同步时，插件会根据模型类型、能力和名称跳过语音识别、语音合成、向量化、重排和图像生成等专用模型。它们仍会出现在监控总览中。支持图片或音频输入的对话模型仍可选。

**同步会覆盖 `radiance` 下手填的模型和参数。** 服务器下架的模型会从 DSH 移除。关闭同步只能停止后续更新，不会还原原来的配置。

<details>
<summary>同步失败或模型列表为空时会怎样？</summary>

连接失败会保留上次配置。服务器正常返回空列表时，插件会移除这条路由，有可用模型后再重建。如果默认模型或旧会话的模型已经下架，请另选模型。

插件只管理 DSH 原生 pi-ai 配置中的 `radiance`，不接管继承或独立注册的同名路由。同步包含上下文长度、最大输出、图片输入和推理档位，不会调整压缩预设。上下文窗口较小的模型可能因预留空间不足而无法切换。

</details>

---

[npm](https://www.npmjs.com/package/dsh-radiance-monitor) · [MITNC-1.0 (MIT + NO CLAUDE)](https://github.com/WUZICANGJIE/dsh-radiance-monitor/blob/main/LICENSE)