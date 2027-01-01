# Radiance Monitor

[简体中文](../README.md) · **English**

Check Radiance throughput, queued requests, KV cache and GPU usage in the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sidebar. Opening the dashboard never loads a model.

![Radiance dashboard showing throughput, requests and GPU metrics under simulated load](images/overview.en.png)

## Install (DSH Web 0.4)

You need a DSH owner session. **The key travels over unencrypted HTTP to the address you specify. Use a trusted network only.** Disable any local copy first.

Moving from `@wuzicangjie/dsh-radiance-monitor`? Note the IP address, port and sync setting. Run `dsh plugin --profile web remove @wuzicangjie/dsh-radiance-monitor` before installing the new package below. Do not enable both at once. After installation, re-enter the IP address and port, verify the server address, restore your sync preference and click **Save**. DSH keeps the existing model route and any saved API key. Leave the key field blank.

```sh
dsh plugin --profile web add dsh-radiance-monitor
```

Reload DSH Web.

## Get started

1. Open **Plugins → Radiance monitor**, enter the **IP address** (private IPv4) and **Port**, check the target and click **Save**. After an address change, monitoring and sync send the current key to the new server.
2. Enter a new **API Key** and click **Save key**. Leave the field blank to keep the current key. You can also set `RADIANCE_API_KEY` on the DSH host. A key saved in DSH takes precedence without changing the environment variable.
3. Open **Radiance** in the sidebar and select a model and time range. The interface follows the DSH language.

Monitoring, sync and the `radiance` provider share `RADIANCE_API_KEY`. Replacing it affects other configurations using that reference. If an old route still points to another server, check and correct its address in model settings before saving the key.

## Optional subagent limit

Turn on **Custom subagent concurrency limit**, enter a per-session limit and click **Save**. Enter `0` to disable delegation, or switch the limit off to follow DSH settings. This applies only when the main model uses `radiance` and works without model sync. DSH’s own concurrency and depth limits still apply. Running tasks are not interrupted.

## Optional model sync

Leave sync off if you only want to monitor the server. If you enable **Auto Sync Models** and click **Save**, DSH checks the catalog at startup, after connection changes or a key save here, and every 30 seconds thereafter, even with the dashboard closed.

Sync uses model types, capabilities and names to skip dedicated models such as speech recognizers, speech synthesizers, embedding models, rerankers and image generators. They still appear on the dashboard. Chat models that accept images or audio remain selectable.

**Sync replaces manual models and settings under `radiance`.** Models the server stops listing disappear from DSH. Turning sync off stops future updates without undoing previous changes.

<details>
<summary>What if the server is unreachable or returns an empty list?</summary>

A failed connection leaves the last configuration intact. A valid empty catalog removes the route until models return. If the default model or one used by an older chat disappears, select another model.

The plugin manages only the native `radiance` entry in DSH’s pi-ai configuration. It leaves inherited and separately registered routes alone. It syncs context length, output limits, image support and reasoning levels, but not compaction presets. Small context windows may not leave enough room to switch models.

</details>

---

[npm](https://www.npmjs.com/package/dsh-radiance-monitor) · [MITNC-1.0 (MIT + NO CLAUDE)](https://github.com/WUZICANGJIE/dsh-radiance-monitor/blob/main/LICENSE)