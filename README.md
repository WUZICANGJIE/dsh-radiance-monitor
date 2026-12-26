# DSH Radiance Monitor

[English](#english)

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的侧栏查看 Radiance 的模型吞吐量、请求队列、KV 缓存和 GPU 使用情况。面板只读，不会加载模型。监控界面使用英文。

仅限 DSH 所有者使用。先在 DSH 宿主上配置 `RADIANCE_API_KEY`。插件通过 HTTP 将密钥发往你指定的私网 IPv4 地址，只在可信网络中使用。

```sh
dsh plugin --profile web add @wuzicangjie/dsh-radiance-monitor
```

重启 DSH 并刷新网页。在 **插件 → Radiance** 中填写 IP 和端口，点击 **Save**，再从侧栏打开 **Radiance**。如果原来用的是本地版，请先停用它，安装后重新填写地址。后续在插件页更新。

### 自动同步模型（可选）

在 **插件 → Radiance** 打开 **Auto Sync Models** 并保存。默认关闭。启用后，DSH 启动时、保存新连接时和之后每 30 秒从 Radiance 获取对话模型，不必打开面板。聊天仍由 DSH 原生 pi-ai 直连 Radiance。

**只接管 `radiance` 路由。** 同步会覆盖手填的模型列表和参数，包括上下文、输出预算、图片输入和推理档位。服务器不再列出的模型会立即移除；有效的空目录会移除该路由，有模型后自动重建。连接失败时保留现状。关闭同步不会撤销上次更改。若默认模型或旧会话中的模型已下架，请另选模型。

仅管理原生 pi-ai 字典中的 `radiance`，不覆盖继承或独立注册的同名路由。同步不会调整 DSH 的压缩预设，小窗口模型可能因预留空间不足而无法切换。

## English

Check Radiance throughput, queued requests, KV cache and GPU usage in the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sidebar. The monitor is read-only and never loads a model.

Only the DSH owner can use it. Configure `RADIANCE_API_KEY` on the DSH host first. The host sends the key over HTTP to the private IPv4 address you specify. Use this only on a trusted network.

```sh
dsh plugin --profile web add @wuzicangjie/dsh-radiance-monitor
```

Restart DSH and refresh the page. Under **Plugins → Radiance**, enter the IP address and port, then click **Save**. Open **Radiance** in the sidebar. If you're switching from a local copy, disable it first and re-enter the address after installation. Get future updates from the Plugins page.

### Optional model sync

Turn on **Auto Sync Models** under **Plugins → Radiance** and save. It is off by default. While enabled, the DSH host checks the chat catalog at startup, on connection changes and every 30 seconds, even with the panel closed. DSH still sends requests directly to Radiance through its own pi-ai adapter.

**This takes over the `radiance` route only.** Sync replaces manual model entries and settings, including the context window, output budget, image input and reasoning levels. Missing models are removed immediately. A valid empty catalog removes the route until models return. Connection failures leave the last configuration intact. Turning sync off stops future updates without undoing previous changes. If a default or session model disappears, select another model.

Only the native pi-ai dictionary is supported. Inherited or independently registered routes are not managed. Sync leaves DSH compaction presets untouched; small windows may lack the headroom required to switch models.

## License

[MIT + NO CLAUDE (MITNC-1.0)](LICENSE)
