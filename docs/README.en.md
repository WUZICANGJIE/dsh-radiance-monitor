# Radiance Monitor

[简体中文](../README.md) · **English**

Check Radiance throughput, queued requests, KV cache and GPU usage in the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sidebar. Opening the dashboard never loads a model.

![Radiance dashboard showing throughput, requests and GPU metrics under simulated load](images/overview.en.png)

## Install

You need a DSH owner session. Set `RADIANCE_API_KEY` on the DSH host. **The key travels over unencrypted HTTP to the address you specify. Use a trusted network only.** If you have a local copy installed, disable it first and enter the address again after installation.

```sh
dsh plugin --profile web add @wuzicangjie/dsh-radiance-monitor
```

Restart DSH and reload the page.

## Get started

1. Open **Plugins → Radiance monitor**, fill in **IP address** (private IPv4) and **Port**, then click **Save**.
2. Open **Radiance** in the sidebar and select a model and time range. Both settings and the dashboard follow the DSH interface language (Simplified Chinese or English).

## Optional model sync

Leave sync off if you only want to monitor the server. If you enable **Auto Sync Models** and click **Save**, DSH checks the catalog at startup, when the connection changes and every 30 seconds thereafter, even with the dashboard closed.

Sync uses model types, capabilities and names to skip dedicated models such as speech recognizers, speech synthesizers, embedding models, rerankers and image generators. They still appear on the dashboard. Chat models that accept images or audio remain selectable.

**Sync replaces manual models and settings under `radiance`.** Models the server stops listing disappear from DSH. Turning sync off stops future updates without undoing previous changes.

<details>
<summary>What if the server is unreachable or returns an empty list?</summary>

A failed connection leaves the last configuration intact. A valid empty catalog removes the route until models return. If the default model or one used by an older chat disappears, select another model.

The plugin manages only the native `radiance` entry in DSH’s pi-ai configuration. It leaves inherited and separately registered routes alone. It syncs context length, output limits, image support and reasoning levels, but not compaction presets. Small context windows may not leave enough room to switch models.

</details>

---

[npm](https://www.npmjs.com/package/@wuzicangjie/dsh-radiance-monitor) · [MITNC-1.0 (MIT + NO CLAUDE)](https://github.com/WUZICANGJIE/dsh-radiance-monitor/blob/main/LICENSE)
