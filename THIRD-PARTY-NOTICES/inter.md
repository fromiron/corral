# Inter

- Bundled so the kit's `"Inter", system-ui, sans-serif` family and its `font-variation-settings` weights (`wght` 550/700 with `opsz`) render the same on every machine instead of falling back to a static system face. The only direct dependency is `@fontsource-variable/inter` in `@corral/react`. It has no dependencies, no install scripts and no peer or engine requirements.
- The font files are licensed under the SIL Open Font License 1.1, copyright 2016 The Inter Project Authors (https://github.com/rsms/inter). The unmodified license text from the installed package is in `inter-LICENSE`. The font is bundled with the application, not sold by itself, and keeps its reserved name; Corral only declares it under the family name "Inter".
- Fontsource distributes Inter v21 from Google Fonts. See the [dependency record](../docs/dependency-lock.json) for the package version and integrity.
- `packages/react/src/fonts.css` declares the `standard` (wght and opsz axes) normal-style woff2 files for the latin, latin-ext, cyrillic, cyrillic-ext, greek, greek-ext and vietnamese subsets with their unicode ranges, so a subset downloads only when its characters appear. Italic and other files in the package are not referenced. Vite copies the referenced files into the Studio build, which the local server and the desktop app serve from the Studio origin under `font-src 'self'`; there is no remote font request. Hangul comes from the bundled Pretendard Variable face ([pretendard.md](pretendard.md)).
- The referenced latin subset is 72,920 bytes and latin-ext 133,336 bytes; these are package-file measurements, not the application's startup cost.

Official sources:

- [Fontsource registry metadata](https://registry.npmjs.org/@fontsource-variable/inter)
- [Fontsource Inter](https://fontsource.org/fonts/inter)
- [Inter project](https://github.com/rsms/inter)
- [SIL Open Font License 1.1](https://openfontlicense.org)
