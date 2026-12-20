# Local AI model and runtime

`@corral/local-intelligence` runs meeting analysis. The app does not bundle the model or the runtime library: `corral local-ai install` (or the settings panel) downloads them into the user's data directory from the URLs pinned in `packages/local-intelligence/src/bundle.json`, and checks each file's size and sha256.

| Item | Pinned version | License | Source |
|---|---|---|---|
| EmbeddingGemma 2 Text 270M for LiteRT-LM | revision `9be6e8b90982095dc05c2bd162e4b954ee4dbac7` | Apache-2.0 (model card), Google | https://huggingface.co/litert-community/embeddinggemma-2-text-270m-litert-lm |
| LiteRT-LM C library from the `litert-lm-api` wheel | 0.19.2 | Apache-2.0 (wheel metadata), Google | https://github.com/google-ai-edge/LiteRT-LM |
| `dxcompiler.dll`, `dxil.dll` (Windows only, same wheel) | as shipped in the 0.19.2 wheel | Microsoft DirectX Shader Compiler; the wheel carries no separate license file for them and their terms were not reviewed separately | https://github.com/microsoft/DirectXShaderCompiler |

The desktop runtime ships the [Rust helper](../packages/local-intelligence/helper) built on the packaging host. It uses libloading (ISC), serde and serde_json (MIT OR Apache-2.0). The [lockfile](../packages/local-intelligence/helper/Cargo.lock) pins the versions. After changing it, run `node tools/local-intelligence/helper-notices.ts` to regenerate the [crate license texts](local-ai-helper-crates.txt).
