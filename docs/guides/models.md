# Model connections

Connect model providers on the **Connections** tab of the **Models** settings. To open the built screens from a source checkout, run `pnpm serve` or `pnpm corral dev`; to use them while editing the screens, run `pnpm dev --live`. `pnpm dev --live` does not build Studio; open the `http://localhost:5173/#bootstrap=…` link it prints in the terminal. **Add connection** lists every provider Pi supports. Models of a connected provider appear in the model picker without a profile ([spec](../specs/features/model-connections.md)). Credentials are stored only in `credentials.json` (mode 0600) in the user configuration folder outside the workspace: `$XDG_CONFIG_HOME/corral` or `~/.config/corral`, and `%APPDATA%\corral` on Windows. They never appear in Corral definitions, SQLite, events, exports or the screens.

A Korean version of this guide is in [models.ko.md](models.ko.md).

## Connection methods

| Method | Used for | Notes |
|---|---|---|
| Subscription sign-in | OpenAI (ChatGPT), Anthropic (Claude), GitHub Copilot and the other providers whose subscription sign-in Pi supports | Sign in on the provider's page. The server refreshes the token. Only the models that subscription can call appear |
| Codex CLI sign-in | `openai-codex` | Used read-only when there is no Corral sign-in and `~/.codex/auth.json` (or `$CODEX_HOME`) exists. Corral never refreshes or edits it, so run `codex` again when it expires |
| API key | Providers that take an API key (OpenAI, Anthropic and others) and custom endpoints | Entered in the Models settings. It is never shown again |
| Environment variable | The same | For example `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. An entered key takes precedence |

You choose between subscription sign-in and an API key. Whether a subscription may be used from another app is up to the provider's terms.

## Profiles

A profile is a name given to a model (`model-a`, `model-b` and so on). Default teams refer to models by these names, and each profile can set its own context and compaction values. Other models of a connected provider can be picked without a profile, so make a profile only when you need the name or per-model settings. There is no limit on the number of profiles. Pick them on the **Profiles** tab of the Models settings, or edit the workspace's `.corral/config.json` directly. Saving from the screen changes only two keys (`modelProfiles`, `modelProviders`), and the next run uses them without restarting the server.

```json
{
  "schemaVersion": "0.1",
  "modelProfiles": [
    { "id": "model-a", "provider": "anthropic", "model": "claude-sonnet-5-5" },
    { "id": "model-b", "provider": "ollama", "model": "llama3.2" }
  ]
}
```

Without profiles, Corral uses two OpenAI profiles. If there is no Corral sign-in but there is a Codex sign-in, the same models are used through `openai-codex`.

## OpenAI-compatible endpoints (Ollama, LM Studio, OpenRouter)

Declare the endpoint in `modelProviders`, or add it with **Add connection → OpenAI-compatible address**. With only the address and the access method, the server reads the model list from the address's `/models` and fills limits and capabilities from that response and the models.dev catalog. Entries in `models` are added to the fetched list, and for the same ID the written value wins. The fetched list is not written to the settings file. When you need a name or per-model settings, use that ID in a profile.

```json
{
  "schemaVersion": "0.1",
  "modelProviders": [
    {
      "id": "ollama",
      "name": "Ollama",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "access": "none",
      "models": [{ "id": "llama3.2", "contextWindow": 128000, "maxOutput": 4096 }]
    },
    {
      "id": "router",
      "name": "OpenRouter",
      "baseUrl": "https://openrouter.ai/api/v1",
      "access": "api_key",
      "models": [{ "id": "deepseek/deepseek-chat" }]
    }
  ],
  "modelProfiles": [
    { "id": "model-a", "provider": "ollama", "model": "llama3.2" },
    { "id": "model-b", "provider": "router", "model": "deepseek/deepseek-chat" }
  ]
}
```

- `baseUrl` rules:
  - Only `https:` is allowed, except that `http:` is allowed for `localhost`, `127.0.0.1` and `[::1]`.
  - The address cannot contain user information, a query or a fragment.
- `access`:
  - `"none"`: for local servers without a key. Corral sends only the fixed placeholder `no-key` and never a stored key.
  - `"api_key"`: uses the key entered in the Models settings.
- A key is bound to the address (origin) it was entered for. If the origin of `baseUrl` in the settings changes, that key is not used, and the screen asks you to enter the key again.
- The ID cannot match a built-in pi-ai provider name (`openai`, `anthropic` and so on).
- The settings file cannot hold keys. If a field looks like a key, the server refuses to start.
- A model with no limits in the settings, the `/models` response or models.dev uses a context of 32,000 and an output of 4,096 tokens.
- For a model that supports reasoning, `low`, `medium` and `high` are sent as OpenAI-style `reasoning_effort`. For a server that does not accept that format, write `"reasoning": false` on that model.

## DeepSeek V4.1 Flash on Hive

Add the endpoint and a profile. This connection uses a Hive service API key, not the DeepSeek API directly.

| Field | Value |
|---|---|
| Endpoint ID / name | `hive` / `Hive` |
| API address | `https://api-cdn.thehive.ai/api/v3` |
| Access | API key |
| Model ID | `deepseek-ai/deepseek-v4.1-flash-1017` |
| New profile ID / provider | `deepseek-hive` / `hive` |

Choosing API key access shows a key field. Saving stores the settings first and keeps the key in the separate credential store. If only the key fails to save, the input stays so you can save again. A blank key keeps the existing key, and a stored key is never loaded back into the field.

`hive` is the connection ID that profiles refer to, and `Hive` is an optional display name; the display name may be left blank. Keep the existing OpenAI profiles and add the new one. Never put the key in a chat or in `.corral/config.json`. VA1 accounts use `https://api-va1.thehive.ai/api/v3`; when the origin changes, enter the key for that address again.

These are the entries to add to each array of the existing settings. Do not overwrite the existing arrays.

```json
{
  "modelProviders": [{
    "id": "hive",
    "name": "Hive",
    "baseUrl": "https://api-cdn.thehive.ai/api/v3",
    "access": "api_key",
    "models": [{ "id": "deepseek-ai/deepseek-v4.1-flash-1017" }]
  }],
  "modelProfiles": [{
    "id": "deepseek-hive",
    "provider": "hive",
    "model": "deepseek-ai/deepseek-v4.1-flash-1017"
  }]
}
```

For the two official addresses and this exact model ID, Corral registers a context of 1,000,000, image input and `off/low/high/max` reasoning. The default output cap stays at 4,096, and model limits or capabilities written in the settings take precedence. Through Pi 1.3.0's `thinkingLevelMap` and OpenAI completions compatibility, `off` is sent as `none` and `max` as `max`. The provider default omits the effort. These values are not applied to another gateway, even with the same model ID.

Sources: [Hive model API](https://docs.thehive.ai/docs/deepseek-v41-flash), [connection, authentication and tool-call documentation](https://docs.thehive.ai/docs/chat-completions-openai-compatible-llms). Hive requests use `max_completion_tokens` and SSE. A separate opt-in test with the real Hive model confirmed two `high` requests, an artifact written and submitted, and a usage response. That test says nothing about model quality or what maximum reasoning actually bills. A custom endpoint without cost information is not treated as free.

## GLM 5.3 Flash on Hive

Add a profile with the model ID `zai-org/glm-5.3-flash` on the same Hive endpoint. It uses the key and address of the Hive connection above.

For the two official addresses and this exact model ID, Corral registers `low/high/max` reasoning. This model cannot turn reasoning off, so there is no `off`, and the provider default omits the effort (Hive's default is `max`). Like DeepSeek, requests use `max_completion_tokens` and SSE and do not send the `developer` role. No context or output limits are registered; they follow the settings, the `/models` response and the defaults, in that order. These values are not applied to another gateway, even with the same model ID.

Source: [Hive model API](https://docs.thehive.ai/docs/glm-53-flash). The documented `reasoning_effort` values are `low`, `high` and `max`, with `max` as the default. `none` and `medium` are not documented, so they are not registered.

## Reasoning judgment: install and undo

This setting lets one judgment engine pick the level of each request whose reasoning is set to automatic. The [reasoning judgment spec](../specs/features/effort-routing.md) defines the behavior and supported environments. The default is **Off**; when it is off, nothing is judged, downloaded or sent out.

To turn on the Local judge model, open the **Local AI & judgment** tab of the Models settings:

1. Under **Reasoning judgment**, choose **Manual** and the **Local judge model** engine.
2. Choose the device: **CPU**, **Vulkan** or **CUDA**. Outside Linux x64 there is only CPU. Vulkan and CUDA show **Not verified on this computer**; saving alone does not make that setup verified.
3. Choose **Install**. The size downloaded for that device appears next to the button. CPU is about 1.1 GB for the model and runtime together. If the model is already there, Vulkan downloads about 36 MB and CUDA 12.8 about 188 MB; without the model, Vulkan is about 1.1 GB and CUDA about 1.3 GB. Runtimes for other devices are not downloaded. **Cancel install** stops a download in progress. The same size still shows after a failed install. Saving alone downloads nothing. Vulkan needs `libvulkan.so.1`. CUDA 12.8 needs an NVIDIA driver (570.26 or later on Linux) and `libcuda.so.1`, `libcudart.so.12` and `libcublas.so.12`. Corral does not download the CUDA library archives.
4. Choose **Save**. The installed engine starts in the background and its state becomes **Ready**. If it does not start on the GPU, the state shows an error and that request goes out at the level set for when no judgment applies. Corral does not switch to CPU.
5. Set the reasoning of roles, nodes or the message box to automatic. Fixed levels and the provider default are not judged.

Each model request in a conversation shows a judgment line when expanded, and the device on that line is the one actually used (CPU, or a name the runtime reported, such as `VULKAN0`). Selecting it opens the distribution, device and timing. The usage tab of the run info counts the judged requests and the fallbacks by reason.

To undo, choose **Off** and save. The judgment process Corral started ends, and automatic requests go out at the provider default. The installed files stay, so turning it on again downloads nothing.

To delete it from disk, choose **Remove** on the same screen. The confirmation shows the combined size of the installed model and device runtimes, and only then is the judge model folder deleted. With only CPU installed this is about 1.1 GB. The meeting analysis model is not removed; remove it separately in the Local AI panel. Removal is refused while installing or judging. After removal the Manual mode and Local judge model settings stay, and the screen shows the model as not installed. Automatic requests are not judged, because the engine is not installed, and go out at the level set under **When no judgment applies** (provider default unless changed).

**Prepare now** only starts the model already installed for that device; it downloads nothing. Only **Install** downloads, and after a failed install the device's size still shows next to that button.

| Screen | What to do |
|---|---|
| Installed · stopped with an error | The judgment process ended unexpectedly. It is not restarted automatically, so choose **Prepare again** |
| A run record shows a timeout that fell back to the provider default | That request went out without waiting. If you see this often, raise **Longest wait (ms)** under **Advanced** |
| Busy, Not ready | Only one judgment runs at a time, and the first request while starting or after stopping does not wait. Judgment resumes from the next request |
| Not available on this computer | The Corral server is not a supported Local environment. You can choose **Decision API** instead |

## Ultra (removed)

Multi-model Ultra and candidate comparison and competition have been removed. They cannot be started from the message box, `/ultra`, HTTP, the CLI (`--ultra`, `--ultra-models`, `--ultra-verifier`) or a meeting hand-off. Earlier Ultra runs no longer open. The conversation shows that Ultra was removed and the run cannot be opened, and an unfinished run is stopped on restart like any other run. A meeting hand-off saved as Ultra cannot be started. The highest-reasoning-level metadata of model profiles and per-request reasoning stay, separately from Ultra.

## No usage limits

Neither ordinary runs nor meetings have a default usage budget. Only a budget you set applies, and the output of each call follows the model's limit and the remaining context space. No progress is a warning based on observed changes in evidence; a run with the default no-limit setting is never ended by a count alone. A run that does not finish keeps going, and keeps costing money, **until you cancel it**. The provider's own usage limits and billing still apply. Instead of limits, the usage screen shows confirmed output, the number of calls, calls in progress and calls with unconfirmed usage, and it never counts unconfirmed usage as zero. Model request concurrency defaults to 6 and resident executions to 12; these are set separately from usage budgets.

## Profile context and compaction

On the **Profiles** tab, each profile can set its own **Context window**, **Summary reserve** and **Recent history** token values. A blank field inherits; `0` is an explicit value. The context accepts 1 to 10,000,000, and the compaction values accept safe integers from 0.

```json
{
  "id": "deepseek-hive",
  "provider": "hive",
  "model": "deepseek-ai/deepseek-v4.1-flash-1017",
  "contextWindow": 120000,
  "compaction": { "reserveTokens": 16384, "keepRecentTokens": 20000 }
}
```

The context is taken in this order: the profile's explicit value → a per-model value written for that provider and model → the explicit value of that connection's model → the catalog for the same provider/model → the connection default. Write a per-model value on the model's line under Settings → Models → Connections, or with `/autocompaction 200k` in the message box; it also applies to models picked without a profile ([Model connections spec](../specs/features/model-connections.md#모델-단위-컨텍스트-창)). The compaction defaults are the policy ported from PI-Desktop, proportional to the model's window and output limit. A new explicit policy must satisfy `reserve < context` and `keep < context - reserve`. A new setting with invalid relations is refused, and past snapshots are read with the policy of their time. Clearing every field returns to the default path.

Besides the entered values, the screen shows the effective values, their sources, the estimated compaction threshold and the settings version. Automatic compaction happens when the measured input is **greater than** `floor((context - reserve) × 0.9)`. An actual provider overflow separately triggers one compaction recovery attempt. `reserve=0` does not turn compaction off, and `keep=0` does not guarantee that all original text is removed. The reserve is not a general response-length setting. The final output cap of the summary request follows Corral's existing permit.

Core and the SDK use the same compaction engine. It uses the SDK's public request-preparation hook and session compaction entries, and it never runs alongside the SDK's internal automatic compaction or retry. This setting does not raise the provider's actual context limit.

The values are fixed for a run before its first automatic-choice call. If the settings change during a run, later roles, sub-agents and resumed support keep the original values. The new values apply from the next run and from queued requests that actually start. A run whose past policy was not recorded is not assumed to have the current settings.

If another setting, such as reasoning judgment, is saved while you edit, saving the earlier draft is refused as a conflict. The input stays, but cancel and reopen to edit from the latest settings. A failed save never changes the policy of a run already in progress.
