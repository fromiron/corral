# Model connections

[한국어](models.ko.md)

In an empty project, choose **Connect a model** beside your first draft. If Corral finds `agy`, `codex-acp` or `claude-agent-acp` on PATH, you can review the command and choose **Add and use**. Detection checks for the executable without running it. An external agent runs under your host account and may access files beyond the worktree. [External agent limits](../specs/llm-runtime.md) still apply.

Open **Settings → Models → Connections → Add provider**. Choose a provider, an OpenAI-compatible address or an external ACP agent. After connecting, pick a model in the composer.

From a [source checkout](../../README.md#build-from-source), use `pnpm serve` for a fresh build or `pnpm corral dev` to reuse a built Studio. For hot reload, run `pnpm dev --live` and open the terminal’s `http://localhost:5173/#bootstrap=…` link. Keep that link private. Plain `pnpm dev` uses simulated responses.

## Favorites and model availability

Click the star beside any model in the chat picker or under **Connections**. Click it again to remove the favorite. The current model, reasoning effort and draft stay unchanged. The picker remembers favorites in this browser and opens on **Favorites** when you have a usable favorite. Choose **All models** to browse the full list. With the picker open, press Ctrl+1 through Ctrl+9 to select a favorite.

Check **OpenAI API key**, **ChatGPT subscription** or **Codex CLI** beside the model name to see which connection it uses. The full list groups models by provider. Importing models adds the selected models to your favorites and keeps disabled models off.

Expand a connection to switch individual models on or off. For a long list, search first to change just the matches. Turning a model off hides it from pickers and blocks new requests for that provider and model in this workspace. Existing conversations keep their selection. Turn the model back on or select another one to continue. Favorites and credentials stay saved. For an ACP agent, the switch applies to an explicit model ID. The agent controls its own internal default.

## Advisor reasoning

In **Settings → Models → Where each model is used**, turn on **Advisor**, open **Advisor model** and choose a model and reasoning effort. This browser remembers the setting for new project conversations. To change it for a single conversation, open **Advisor** in the composer. The main model keeps its own effort. If the advisor no longer supports a saved level, choose another level or turn the advisor off. Your draft stays in place.

## Connection methods

| Method | How to connect |
| --- | --- |
| Subscription | Choose a supported sign-in, such as ChatGPT, Claude or GitHub Copilot. Sign in on the provider’s page. Check the provider’s terms and available models. Corral can refresh its own sign-in. |
| Codex CLI | Corral can read `$CODEX_HOME/auth.json` or `~/.codex/auth.json` for `openai-codex`. It never writes or refreshes that file. Sign in through Codex again when it expires. |
| API key | Enter it in the connection form. For built-in providers with standard key authentication, a saved key takes priority over a server environment variable such as `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. The model picker marks a provider that uses the environment with **Environment credential**. |

Corral stores its own credentials in `credentials.json` with mode `0600`. Set `CORRAL_CONFIG_DIR` to a directory outside the workspace to override the default. On Unix, the default is `$XDG_CONFIG_HOME/corral/playbook-profile` or `~/.config/corral/playbook-profile`. On Windows it uses `%APPDATA%\corral\playbook-profile` when available. Disconnecting a provider leaves environment variables and external sign-ins in place.

## Meeting judge

Go to **Settings → Models → Meeting judge**, choose a method and click **Save meeting default**. Studio uses this choice for new meetings with at least two participants. Override it when creating a meeting or open **Participants** to change just that meeting.

Choose **Add decision provider** and search for a provider or model, such as **TypeSafe** or **Jev**. Select the provider, enter its API key and click **Save key**. Repeat for other providers. You can keep one dedicated key per provider. Choose **Dedicated decision model**, pick the model and save the meeting default. Adding a key leaves chat sign-ins and models unchanged.

The directory lists providers with a supported decision API, including TypeSafe, OpenAI, Google, OpenRouter, Baseten, Cloudflare Workers AI, GitHub Copilot, OpenCode Zen, OpenCode Go, Radius and Vercel AI Gateway. Cloudflare also needs the account ID, either in the form or in the server’s `CLOUDFLARE_ACCOUNT_ID`. For providers listed in **Connections**, you can also choose **Decisions only** when adding an API key.

If you already saved a regular key in Corral, choose **Move to Decisions only** and confirm. Chat loses access to that key. Environment keys and external sign-ins remain available. A dedicated key takes priority for Decisions, and a failed request never retries with a different key. If you remove the dedicated key, a connected regular API key can be billed for subsequent decisions.

| Method | How to choose |
| --- | --- |
| Local · EmbeddingGemma 2 | The initial default. Install Local AI for on-device judging. Without it, Corral uses recent turns and rotation to pick a speaker and the secretary reviews replies directly. |
| Connected chat model | Browse recent models first or choose **Lowest input price** to compare costs. Check the provider and subscription label when names match. For Luna on your Codex subscription, select **OpenAI Codex · Subscription**. |
| Dedicated decision model | Select a model such as TypeSafe Jev, GPT-6 Luna or Gemini Decision 2. Check the provider beside the model name. |

In Korean and English meetings, the local judge uses recent turns and participant roles to tell whether you want the last speaker to continue or someone else to weigh in. For live notes it checks who spoke and compares the replies with the board. Both checks run on your device.

An external judge receives the message, recent turns, candidate names and roles to pick a speaker. With **Live notes** on, it separately reviews excerpts from questions, replies and the board after replies finish to decide what to record now. It labels speakers across turns and highlights quantities missing from the board. When a reply repeats a number, the judge may also receive the surrounding phrases to check whether the subject or outcome changed. Each check can incur usage charges. **Take notes now** asks the secretary directly.

## Existing model IDs and the CLI

The picker lists older named models under their provider. Existing conversations and CLI commands keep their saved IDs. Use the star to save a frequent choice.

Older workspaces can have named profiles in `.corral-state/config.json`. An explicit `modelProfiles` array wins, even `[]`. If the field is absent, Corral uses the following defaults.

| Available credentials | Default profiles |
| --- | --- |
| OpenAI credentials saved by Corral | `model-a` and `model-b` on `openai` |
| Only a Codex CLI sign-in for these providers | The same two profiles on `openai-codex` |
| Neither, including an environment key alone | No default profiles. You can use a connected model directly. |

Unless you supply `--model-profile`, `corral exec` and `corral run` first use the model saved in the specified conversation, then the workspace default for new conversations. If neither is set, they use the configured `model-a` profile or, when that profile is absent, the only ready model. If several models qualify, copy one of the printed `--model-profile` options. The flag accepts both named profile IDs and connected model IDs.

Use [`--model-profile` or `--effort`](../../packages/cli/README.md#select-a-model) to override the model or reasoning level for one request. If a choice becomes unavailable, reconnect or choose a supported option. Corral never switches models or lowers the reasoning level automatically.

## OpenAI-compatible endpoints (Ollama, LM Studio, OpenRouter)

1. Choose **Add provider → OpenAI-compatible address**. Enter the API base URL, such as `http://127.0.0.1:11434/v1`. Studio generates the connection ID. If you leave the name blank, it uses the host as the label.
2. Use HTTPS. HTTP is allowed only for `localhost`, `127.0.0.1` and `[::1]`. Omit credentials, query strings and fragments.
3. Choose **API key** or **No key**, then **Connect** for a new address or **Save** for an edit. With `access: "none"`, Corral sends only the placeholder `no-key`. With `api_key`, the saved key is bound to the origin. Re-enter it after changing the scheme, host or port.
4. Check the list returned by `/models`. Corral saves the address, then the key, then fetches the list. With **API key**, leave the field blank only to keep a saved key for the same origin. After an error, retry in the dialog and re-enter the key if required. An API error clears the typed key. A network failure before saving can leave it in place.

For manual configuration, merge the entries you need into the existing arrays. Use unique IDs that do not shadow built-in providers. Add at most 10 endpoints and 50 explicit models per endpoint. **Never put a key in this file or a chat.** Save keys through Connections. The example limits are illustrative.

```json
{
  "schemaVersion": "0.1",
  "modelProviders": [
    {
      "id": "local-ollama",
      "name": "Ollama",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "access": "none",
      "models": [{ "id": "llama3.2", "contextWindow": 128000, "maxOutput": 4096 }]
    },
    {
      "id": "hive",
      "name": "Hive",
      "baseUrl": "https://api-cdn.thehive.ai/api/v3",
      "access": "api_key",
      "models": [{ "id": "deepseek-ai/deepseek-v4.1-flash-1017" }]
    }
  ],
  "modelProfiles": [
    { "id": "local-chat", "provider": "local-ollama", "model": "llama3.2" },
    {
      "id": "deepseek-hive",
      "provider": "hive",
      "model": "deepseek-ai/deepseek-v4.1-flash-1017",
      "contextWindow": 120000,
      "compaction": { "reserveTokens": 16384, "keepRecentTokens": 20000 }
    }
  ]
}
```

For each limit or capability Corral takes the first available value from the model entry, a known address/model pair, the `/models` response, the models.dev catalog and finally the defaults. Those defaults are 32,000 context tokens, 4,096 output tokens, text input and no reasoning. Fetched entries stay out of the settings file.

For a reasoning model on an unrecognized host, Corral sends `low`, `medium` or `high` as `reasoning_effort`. Set `"reasoning": false` if the server rejects that format. Recognized hosts follow Pi’s mapping. Some offer only the provider default. See the [model runtime contract](../specs/llm-runtime.md).

## DeepSeek V4.1 Flash on Hive

Use a Hive API key with `https://api-cdn.thehive.ai/api/v3` or, for VA1, `https://api-va1.thehive.ai/api/v3`. The special settings apply only to these two addresses and the exact model IDs below.

For [DeepSeek V4.1 Flash](https://docs.thehive.ai/docs/deepseek-v41-flash), select `deepseek-ai/deepseek-v4.1-flash-1017`. Corral registers a 1,000,000-token window, 4,096 output tokens and image input. The example profile above narrows its window to 120,000. Reasoning levels are `off` (sent as `none`), `low`, `high` and `max`.

## GLM 5.3 Flash on Hive

Select `zai-org/glm-5.3-flash` on the same connection. [GLM 5.3 Flash](https://docs.thehive.ai/docs/glm-53-flash) offers `low`, `high` and `max`. It has no `off` setting. Its limits come from explicit model settings, `/models`, the catalog and defaults, in that order.

For both models, the provider default omits the reasoning level. Corral uses [Hive chat completions](https://docs.thehive.ai/docs/chat-completions-openai-compatible-llms) with SSE, `max_completion_tokens` and no `developer` role.

## Usage and costs

Runs and meetings have no default usage budget. A lack-of-progress warning alone does not stop spending. Monitor live work and cancel it when needed. Provider limits and charges still apply. Missing usage or pricing data does not mean zero cost. The defaults of 6 concurrent model requests and 12 resident executions limit concurrency only.

## Model context and compaction

Expand a provider in **Connections** and edit the model’s **Context window**. Enter 1–10,000,000 tokens or clear the field to inherit. Saved summary reserve and recent history values can be zero.

- Context priority is the profile override, then the provider/model override, then the model’s own limit. In **Connections** or with `/autocompaction 200k`, an existing explicit profile override is edited first. Otherwise the setting applies to the provider/model pair, including unprofiled selections.
- Default compaction values adapt to the window and output limit. Keep `reserve < context` and `keep < context - reserve`. Run details show the effective policy and its sources when recorded. Increasing the window here cannot increase a provider’s actual limit.
- The normal input threshold is `max(1, floor((context - reserve) × 0.9))`. Measured input above it can trigger compaction. History management and provider overflow can trigger it separately. A zero reserve keeps compaction enabled, and zero recent tokens does not guarantee removal of every original message. Reserve does not set reply length.
- A run keeps the policy it started with, including parallel work. New settings apply to later runs, including queued requests when they start.
