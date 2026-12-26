# DSH Radiance Monitor

[English](#english)

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的侧栏查看 Radiance 的模型吞吐量、请求队列、KV 缓存和 GPU 使用情况。面板只读，不会加载模型。监控界面使用英文。

仅限 DSH 所有者使用。先在 DSH 宿主上配置 `RADIANCE_API_KEY`。插件通过 HTTP 将密钥发往你指定的私网 IPv4 地址，只在可信网络中使用。

```sh
dsh plugin --profile web add @wuzicangjie/dsh-radiance-monitor
```

重启 DSH 并刷新网页。在 **插件 → Radiance** 中填写 IP 和端口，点击 **Save**，再从侧栏打开 **Radiance**。如果原来用的是本地版，请先停用它，安装后重新填写地址。后续在插件页更新。

## English

Check Radiance throughput, queued requests, KV cache and GPU usage in the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sidebar. The monitor is read-only and never loads a model.

Only the DSH owner can use it. Configure `RADIANCE_API_KEY` on the DSH host first. The host sends the key over HTTP to the private IPv4 address you specify. Use this only on a trusted network.

```sh
dsh plugin --profile web add @wuzicangjie/dsh-radiance-monitor
```

Restart DSH and refresh the page. Under **Plugins → Radiance**, enter the IP address and port, then click **Save**. Open **Radiance** in the sidebar. If you're switching from a local copy, disable it first and re-enter the address after installation. Get future updates from the Plugins page.

## License

[MIT + NO CLAUDE (MITNC-1.0)](LICENSE)
