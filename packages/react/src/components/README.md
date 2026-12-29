# Kit origin

The owner supplied the local `design_kit` project and authorized copying it into Corral on 2026-10-23.
The kit travels with Corral. A build requires no access to the original project.
Review any future imports against the [public entry](index.ts), [design contract](../../../../DESIGN.md)
and the dependency versions in [package.json](../../package.json).
Keep the original license information with any additional sources.

## Source fingerprints

The table records the original project paths and SHA-256 digests at import time.
Local paths are relative to [packages/react/src](..). The digests identify the supplied sources even where
Corral extracted a component or later adapted the file. For example, the workspace header and its tile share a source.
The page chrome came from the sample screens. The color picker accepts opaque hex colors and the chat message uses text only.

The source of [tokens.css](../tokens.css) was `design_kit/styles/tokens.css` (SHA-256
`c227a3aad1d7e861ea6993e4f39d8acfcb10cde3a15bd710fda840fa68febcfd`).
Keep React Flow's own light and dark classes from changing the workspace theme when refreshing those tokens.

## Changes to carry over

A refresh from the original must keep these changes:

- `tokens.css` holds Corral's values directly. The Markdown styles moved to [typeset.css](../typeset.css) and the
  keyframes to [effects.css](../effects.css). Each color has one name, so `primary`, `popover`, `sidebar`, `ring`,
  `input` and the extra `-foreground` colors are gone.
- [shape.ts](../lib/shape.ts) replaces `shape-context.tsx`. The pill mode is gone and small fixtures use 4px corners.
- Badge offers six colors, read from the `--hue-*` tokens.
- Classes name type, motion and color tokens instead of spelling out their variables or values.

| Original kit file | Local file | Source SHA-256 |
| --- | --- | --- |
| `components/agent/agent-lanes.tsx` | `components/agent/agent-lanes.tsx` | `0f256ec0fb2d352280178e083a2e2166c51ec728b81b83ee7a39424498f03268` |
| `components/agent/plan-vs-actual.tsx` | `components/agent/plan-vs-actual.tsx` | `f28381dbb228320d029e19d838d034982f92a69d9f92767d7f452efebfdc9be7` |
| `components/agent/agent-primitives.tsx` | `components/agent/agent-primitives.tsx` | `2ac474190585bb5e2ca71fe510113d52ad0fea86c54f1790dbfe3764ebe480cd` |
| `components/agent/agent-tree.tsx` | `components/agent/agent-tree.tsx` | `1cab378179899798795418d337f374c0b03932159dbc312b6849819e9aeb63d7` |
| `components/sidebar-app/search-field.tsx` | `components/sidebar-app/search-field.tsx` | `c261fce992cfc8641ca28f5397c9ab63e3f28322d52c01c3bf2559fb6fff9f29` |
| `components/sidebar-app/workspace-header.tsx` | `components/sidebar-app/workspace-tile.tsx` | `e7c3c4577040cdc64e918c44501aa6580020ef793fc5f022c4f17c63bd48091b` |
| `components/ui/accordion.tsx` | `components/ui/accordion.tsx` | `28690991b74c84976a1201faada86cc5fa0d9c995d91cee5a2ddcb91589fd427` |
| `components/ui/badge.tsx` | `components/ui/badge.tsx` | `8109fc79fa47e1f66f6987a739d6de2ed5d16b0161a2ee7614e8b2f1ece14b70` |
| `components/ui/banner.tsx` | `components/ui/banner.tsx` | `8a995885f7b1fd5f15dbb32e73b10f5a4961fa7dbe8b6a7c24eec867713c23ae` |
| `components/ui/button.tsx` | `components/ui/button.tsx` | `d09e67f41be651a64a86178223607ecdb9cb7ad61ea295f650b64e1c18e5fb33` |
| `components/ui/card.tsx` | `components/ui/card.tsx` | `7aa2702e060abd9982428bc0f1e419682721ee61985ed4cb1380bd6bbee66001` |
| `components/ui/chat-message.tsx` | `components/ui/chat-message.tsx` | `f1e3db162d72a50fb810a5945d12d61e940437274c3c22e3377002a95cc9e6f5` |
| `components/ui/checkbox-group.tsx` | `components/ui/checkbox-group.tsx` | `9e78ce7f55a689da31403ddd3dee0ef097a891a378db6c1e4482e7f7b95d1ba3` |
| `components/ui/dialog.tsx` | `components/ui/dialog.tsx` | `48e3c42bd3814c9be06d28d338512af0cf7f70bbfbb841ce1df046f77fac16c9` |
| `components/ui/dropdown-search.tsx` | `components/ui/dropdown-search.tsx` | `e84b0aa1573284376c4b00b9670dc548271be9261bfd4862d049e15ee491cbc8` |
| `components/ui/dropdown-sub.tsx` | `components/ui/dropdown-sub.tsx` | `ac4ec9c8ab047dbc4c8b4d9acd749027704b5493bff8a381cbba0fdb3e0719b5` |
| `components/ui/dropdown.tsx` | `components/ui/dropdown.tsx` | `d26c8e87075305483d06436d69e753c818a49e7c4666f254a41f9c55dd3fcce4` |
| `components/ui/fluid-hover-highlight.tsx` | `components/ui/fluid-hover-highlight.tsx` | `e92be34e383a5487d86c0b967060008fe5284c1ca709da60f51b47db4512b94d` |
| `components/ui/input-group.tsx` | `components/ui/input-group.tsx` | `bad1b6da764ece21ac63543f777b06d50f3bf94eb17398414561393f14aaf855` |
| `components/ui/menu-item.tsx` | `components/ui/menu-item.tsx` | `5a337943930b35162d398f5cc96b41c46ec6c97e40b96bcaf50c38f1c2f841f4` |
| `components/ui/radio-group.tsx` | `components/ui/radio-group.tsx` | `f297a47b6112eb2fca0262ef6e693789726ac143384239413cf0192c7129ef0d` |
| `components/ui/scroll-area.tsx` | `components/ui/scroll-area.tsx` | `e70d864c77e91e885c546cd9c56f5566f3058f701b4f1f730e5c5ed2c004e9cd` |
| `components/ui/select.tsx` | `components/ui/select.tsx` | `55dc23ed45a321fe958bb7e27544484c50ab3381e9662d25778d2ac2d29cca10` |
| `components/ui/sidebar-core.tsx` | `components/ui/sidebar-core.tsx` | `ba1f2c38e2322ff5cef679e3984e57182298978c85bd98554e9b41fbce5eff38` |
| `components/ui/sidebar-menu.tsx` | `components/ui/sidebar-menu.tsx` | `1bd627a1d98d6506eded990d973a60f4864d3b4a2dc970886a891dedea13204b` |
| `components/ui/sidebar.tsx` | `components/ui/sidebar.tsx` | `77e0d9e8c40d9bab7522924c2ea8ae9e58393e9e655eb216777b1428be047af0` |
| `components/ui/slider.tsx` | `components/ui/slider.tsx` | `02aeebcf96caef2d9cb07647bf410d7b7d8de84a53b173d2f511fd5c85352a23` |
| `components/ui/switch.tsx` | `components/ui/switch.tsx` | `68a0fe3e5dd5b30cf21633df824577794ccec67f14f38b8da8b307371b77ebb6` |
| `components/ui/table.tsx` | `components/ui/table.tsx` | `0d9426933db7f73c5e7e6579532f1abe1668430892f5b604a24dd34c7b254c51` |
| `components/ui/tabs.tsx` | `components/ui/tabs.tsx` | `9e08d603706011f6bdd3a3b90db68307566b02bc8076397339a70cb76bd28031` |
| `components/ui/tabs-subtle.tsx` | `components/ui/tabs-subtle.tsx` | `33b690831bb70016cffa08dcd413b1437904e7653e414490563955b0b13a1811` |
| `components/ui/command-menu.tsx` | `components/ui/command-menu.tsx` | `f005cbc158b0cc6a78f64c0a17b5dbee60dc01a54147fc68797865c27aceee3f` |
| `components/ui/thinking-steps.tsx` | `components/ui/thinking-steps.tsx` | `8ffe24780dcbfdfa2aa408fb93f50393ff90300f84ec4c4fdac2f53d6f2dfc8d` |
| `components/ui/tooltip.tsx` | `components/ui/tooltip.tsx` | `ea1e26286b1230db898fef838ef14b8fd4572f84ef50e97bdd481000d57eb21e` |
| `lib/agent-format.ts` | `lib/agent-format.ts` | `87c560a22ee5e18c201eecdc7c7b423f77b38e7d0fb36cd052551e7e9a6f7824` |
| `lib/agent-logos.tsx` | `lib/agent-logos.tsx` | `a2e567430ca9e37a9207293b513925d1bc8e6c842d9a552e93232d82c7935031` |
| `lib/elevated.tsx` | `lib/elevated.tsx` | `04a8060e7c81f2db701f0e3aa1c092740677c7c966da4978ecbb6ecfad831aaa` |
| `lib/focus.ts` | `lib/focus.ts` | `0f371db5adeee47d4ce63db46ede9738c4658f6cf8d5218bf746decf238fbfa5` |
| `lib/font-weight.ts` | `lib/font-weight.ts` | `b9ed69148ccb3fa30e559418ea9ee1c1e0037389ee177aaacd9d17db0b3d0c46` |
| `lib/icon-context.tsx` | `lib/icon-context.tsx` | `d51404ffdfd175a0504bd55a948eb8508bb1526b1420a2aee50b37c9b4169d0c` |
| `lib/omit.ts` | `lib/omit.ts` | `f79dd83821abfbaff48594c13028acb4831526a960293625908cc96e6d4e0195` |
| `lib/popup.ts` | `lib/popup.ts` | `a7f2d12608fe32444f5eadb5fa787c90f4ebb3946e5687f1cad1c1e7ad9a183c` |
| `lib/shape-context.tsx` | `lib/shape-context.tsx` | `ab5ff71f50965f56013640c067cf7a56d6ee6e117a091a38b49206d50ff1c632` |
| `lib/size-context.tsx` | `lib/size-context.tsx` | `171715c3314189738f5dadc780821bf33d88269dce27d41862c101e532add6a8` |
| `lib/springs.ts` | `lib/springs.ts` | `63950cb7e1f9b02eddd2a2afc03c7112e34a874865b8992f640417e9401a5145` |
| `lib/surface-classes.ts` | `lib/surface-classes.ts` | `9fb593b880876fd3fb32f660902a25fa32bbdba935e394ed64e276cff17cb64a` |
| `lib/surface-context.tsx` | `lib/surface-context.tsx` | `1b907ce4803cfdabedeb03d55cf0d68e89f0af01c60d71dd307f39dda6ca4111` |
| `lib/type-scale.ts` | `lib/type-scale.ts` | `6859ef24794d647aca3b52f0b364e0e276dec4b0b626b1170e734450a14bc4e9` |
| `lib/ui-provider.tsx` | `lib/ui-provider.tsx` | `67cee54246ce25787342815fded88e9a4c43491ecb807d74be31a07314fbcdcb` |
| `lib/utils.ts` | `lib/utils.ts` | `9c3f7486a138ebe0304b8c5bc0faab86857e1d633a8d0ab494065ada700ba1b1` |
| `hooks/use-fluid-hover.ts` | `hooks/use-fluid-hover.ts` | `733a91d9d2fe955b02d7d0f09ea5eaa0ce4d3df2898e84b00b0f69d4fc8f79c1` |
| `hooks/use-keyboard-nav-gate.ts` | `hooks/use-keyboard-nav-gate.ts` | `cb9eb2aee06f158d4504589e17e2a3970b6b9c13dbc3b576e264c9e80cce8416` |
| `hooks/use-merge-split.tsx` | `hooks/use-merge-split.tsx` | `8682fb689788cd01694d1470c18a3397589e12d1916c73d8d87365883cf23e7b` |
| `hooks/use-touch-primary.tsx` | `hooks/use-touch-primary.tsx` | `b8083bab321fa67a285d35a6ed5f0e5cb68eef706c7d33f0c992dad5e3945e4e` |
| `hooks/use-now.ts` | `hooks/use-now.ts` | `90d99f3382c55ba79277be776e3cb55a37d745e7daf699f663fb5fb4f40737c6` |
| `components/agent/agent-checkpoints.tsx` | `components/agent/agent-checkpoints.tsx` | `87cd5ace9b53dcf4f6db8cdb6220880d144901317ba768558d030e7e71a88ccd` |
| `components/agent/diff-review.tsx` | `components/agent/diff-review.tsx` | `6af455a2fa4b6af53b66e2c5236107f4274e7ba085381c1eeadf76ac57d62474` |
| `components/agent/agent-findings.tsx` | `components/agent/agent-findings.tsx` | `28a88a110d45974a2a8439e0900e8923f228c79fdd2c496eed6dfab06e016ac1` |
| `components/queued-stack.tsx` | `components/blocks/queued-stack.tsx` | `e76b718c2c262c06cf08d2c5ccf6570c926e005f4f9a4a1e98c6dd107d6dbe29` |
| `components/screens/chrome.tsx` (page chrome extraction) | `components/blocks/page-chrome.tsx` | `8935dc87a817fd8197330ae899ca2d1218e39867b12ab81877c900a2fb020a0c` |
| `components/sidebar-app/workspace-header.tsx` | `components/sidebar-app/workspace-header.tsx` | `e7c3c4577040cdc64e918c44501aa6580020ef793fc5f022c4f17c63bd48091b` |
| `components/ui/input-copy.tsx` | `components/ui/input-copy.tsx` | `8392eda98dd24b34469b6ab254fc028a79945c57895dbd0bc100416cd777eb8f` |
| `components/ui/thinking-indicator.tsx` | `components/ui/thinking-indicator.tsx` | `c07a1d11ac35e02d22c5a50ebb6f1382d563167a667cd921da22c552e1176701` |
| `lib/sidebar-menu-grid.ts` | `lib/sidebar-menu-grid.ts` | `06954f59a2708059e2e45fdf48e3b7739b5ba61b2bd2009a55a234f37f399d78` |
| `hooks/use-controllable.ts` | `hooks/use-controllable.ts` | `f39cd165459feac94727a6cd2cb94f39fa3e23f68f3b01e306f0e5f5b2087137` |
| `components/agent/agent-steering.tsx` | `components/agent/agent-steering.tsx` | `1165b5bc851c52339289d38c217394be65a50169d1b151755b74d5304b96e60c` |
| `components/agent/decision-inbox.tsx` | `components/agent/decision-inbox.tsx` | `a33debeab7a4bf19c97c03f05e84960a8ee8f7313b402e3879300d261864203c` |
| `components/agent/decision-tree.tsx` | `components/agent/decision-tree.tsx` | `84e3db63cf9e0cae2f60bdb0ae8d5ee1fc6e2ec474100b5a30eeeeb0c126bf12` |
| `components/agent/model-picker.tsx` | `components/agent/model-picker.tsx` | `900d1a0c043838c3da8f96de73e1ecccd871fbf96f4b1b0b7d981582e355d1de` |
| `components/agent/mcp-servers.tsx` | `components/agent/connections.tsx` | `1d142385db6a6dc826b6251a1ace0000926ca303cf900cbd6f496b3ed062e8ef` |
| `components/agent/tool-call-card.tsx` | `components/agent/tool-call-card.tsx` | `4b9be6cdd990ed12d285e87979c11b247b40957d84ec3b80e662226483f60a19` |
| `components/ui/input-message.tsx` | `components/ui/input-message.tsx` | `a3d34f34dd98919b828244324e53167978bd63f3aad727e1eb2f85f01a59d15b` |
| `components/ui/file-thumbnail.tsx` | `components/ui/file-thumbnail.tsx` | `6c59cb759becc33e6f318cc31e3c533fb02b96ab79fc3bbc035e4f35c1a2be74` |
| `components/ui/color-picker.tsx` | `components/ui/color-picker.tsx` | `e6e334a5d917264c9dbf701281a6bf8b4ce4cca8ec290d6fc1f96726d4df8873` |
| `components/agent/agent-graph.tsx` (node extraction) | `components/agent/agent-graph.tsx` | `53d908b6317854e5df3bd8f1b49f3f7539167b95a6247f25d4bf7368dc2004b6` |
