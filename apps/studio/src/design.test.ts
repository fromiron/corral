import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { cn } from '@corral/react/components';
import { describe, expect, it } from 'vitest';

// Workbench polish guard: one type scale,
// no references to tokens nobody defines, and one control vocabulary on the workbench.

const root = join(import.meta.dirname, '..', '..', '..');
const sources = [join(root, 'apps/studio/src'), join(root, 'packages/react/src')];

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : files(path, ext);
    return ext.test(entry.name) && !/\.(test|stories)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const code = sources.flatMap((dir) => files(dir, /\.(tsx?|css)$/));
const text = new Map(code.map((path) => [path, readFileSync(path, 'utf8')]));
const where = (path: string) => relative(root, path).split(sep).join('/');
/** Code that came from the design kit; rules for Corral's own call sites leave it as it is. */
const kitPath = (path: string) =>
  /^packages\/react\/src\/(components\/(ui|agent|blocks|sidebar-app)\/|lib\/|hooks\/|icons\.ts$|tokens\.css$|components\/index\.ts$)/.test(
    path,
  );

function unnamedTypeSizes(path: string, source: string): string[] {
  // The copied kit's editable-field role prevents iOS focus zoom on touch screens.
  // Only this exact shared declaration is exempt; local pixel sizes still fail.
  const body =
    where(path) === 'packages/react/src/lib/type-scale.ts'
      ? source.replace(/^const fieldTouchClass = 'pointer-coarse:text-\[16px\]';$/m, '')
      : source;
  return [...body.matchAll(/\btext-\[[0-9.]+(?:px|rem)\]/g)].map((match) => match[0]);
}

function themeColorTokens(
  entry: string,
  readSource: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): Set<string> {
  const visited = new Set<string>();
  const tokens = new Set<string>();
  const visit = (path: string) => {
    const absolute = resolve(path);
    if (visited.has(absolute)) return;
    visited.add(absolute);
    const css = readSource(absolute).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of css.matchAll(/--color-([a-z0-9-]+)\s*:/g)) tokens.add(match[1] as string);
    for (const match of css.matchAll(/@import\s+(?:url\(\s*)?(['"])([^'"]+)\1\s*\)?/g)) {
      const specifier = match[2] as string;
      // Follow the theme's local imports, not unrelated CSS files in the source tree.
      if (specifier.startsWith('.')) visit(resolve(dirname(absolute), specifier));
    }
  };
  visit(entry);
  return tokens;
}

/** CSS variables that base-ui, Tailwind, @pierre/diffs or a caller's style set at run time. */
const runtime =
  /^--(diffs-|label$|anchor-|popup-|available-|transform-origin|nested-dialogs|scroll-area-|positioner-|collapsible-|accordion-|tw-|spacing|radius-|color-(black|white)|tab-|active-tab-|indicator-|text-|font-|shadow-|default-|z-)/;

describe('design guard (Workbench polish P0)', () => {
  it('uses the named type scale apart from the shared touch-field role', () => {
    const found = [...text].flatMap(([path, body]) =>
      unnamedTypeSizes(path, body).map((size) => `${where(path)}: ${size}`),
    );
    expect(found).toEqual([]);
  });

  // DESIGN.md: controls 8px, panels and popup containers 12px, compact badges 4px, through the
  // kit's radius classes. Only the kit itself sets a radius in pixels (its shape map's
  // concentric focus rings and chips).
  it('rounds corners with the kit radii, never an arbitrary pixel radius outside the kit', () => {
    const found = [...text]
      .filter(([path]) => !kitPath(where(path)))
      .flatMap(([path, body]) =>
        [...body.matchAll(/\brounded(?:-[a-z]{1,2})?-\[[0-9.]+px\]/g)].map(
          (match) => `${where(path)}: ${match[0]}`,
        ),
      );
    expect(found).toEqual([]);
  });

  // DESIGN.md: a group fill is a panel at 12px; a code block or a row on one takes the 8px item
  // radius, `rounded-lg`. Any other radius class would quietly override the panel's 12px.
  it('leaves a group fill its panel radius or gives it the item radius, nothing smaller', () => {
    const found = [...text]
      .filter(([path]) => /\.tsx?$/.test(path))
      .flatMap(([path, body]) =>
        [...body.matchAll(/[^'"`]*(?<![\w-])fill-group(?![\w-])[^'"`]*/g)].flatMap((classes) =>
          [
            ...classes[0].matchAll(/(?<![\w-])rounded(?:-(?:xs|sm|md|xl|2xl|3xl|none))?(?![\w-])/g),
          ].map((radius) => `${where(path)}: ${radius[0]}`),
        ),
      );
    expect(found).toEqual([]);
  });

  // DESIGN.md: radii are Tailwind's default scale, one value per name. Corral draws sm, lg and xl
  // (3xl is the kit's pill shape); md (6px), 2xl (16px) and the bare `rounded` stay out of its code.
  it('names radii by the Tailwind steps Corral draws, never md, 2xl or the bare alias', () => {
    const side = '(?:-(?:t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?';
    const unused = new RegExp(`(?<![\\w-])rounded${side}(?:-(?:md|2xl))?(?![\\w(-])`, 'g');
    const found = [...text]
      .filter(([path]) => /\.tsx?$/.test(path))
      .filter(([path]) => !kitPath(where(path)))
      .flatMap(([path, body]) =>
        [
          ...body
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\/\/.*$/gm, '')
            .matchAll(unused),
        ].map((match) => `${where(path)}: ${match[0]}`),
      );
    expect(found).toEqual([]);
  });

  it('does not extend the touch-field exception to local or other pixel sizes', () => {
    const shared = join(root, 'packages/react/src/lib/type-scale.ts');
    const touchRole = "const fieldTouchClass = 'pointer-coarse:text-[16px]';";
    expect(unnamedTypeSizes(shared, touchRole)).toEqual([]);
    expect(unnamedTypeSizes(join(root, 'apps/studio/src/Local.tsx'), touchRole)).toEqual([
      'text-[16px]',
    ]);
    expect(
      unnamedTypeSizes(shared, `${touchRole}\nconst local = 'text-[16px] text-[1rem]';`),
    ).toEqual(['text-[16px]', 'text-[1rem]']);
    expect(unnamedTypeSizes(shared, touchRole.replace('16px', '15px'))).toEqual(['text-[15px]']);
    expect(unnamedTypeSizes(shared, touchRole.replace('pointer-coarse:', ''))).toEqual([
      'text-[16px]',
    ]);
  });

  it('defines every CSS variable it reads', () => {
    const defined = new Set<string>();
    for (const body of text.values())
      for (const m of body.matchAll(/(?:^|[\s[{;'"(])(--[a-z0-9-]+)\s*[:'"]/g))
        defined.add(m[1] as string);
    const missing = [...text].flatMap(([path, body]) =>
      // A reference with a fallback (`var(--x,y)`) is defined by its fallback.
      [...body.matchAll(/var\((--[a-z0-9-]+)\)/g)]
        .map((m) => m[1] as string)
        .filter((name) => !defined.has(name) && !runtime.test(name))
        .map((name) => `${where(path)}: ${name}`),
    );
    expect([...new Set(missing)]).toEqual([]);
  });

  it('has a color token for every semantic color utility', () => {
    const tokens = themeColorTokens(join(root, 'packages/react/src/theme.css'));
    const missing = [...text].flatMap(([path, body]) =>
      [
        ...body.matchAll(
          /\b(?:bg|text|border)-((?:warning|destructive|success|danger|subtle)-[a-z]+)\b/g,
        ),
      ]
        .map((m) => m[1] as string)
        .filter((name) => !tokens.has(name))
        .map((name) => `${where(path)}: ${name}`),
    );
    expect([...new Set(missing)]).toEqual([]);
  });

  it('counts only color declarations reachable through the theme import graph', () => {
    const fixture = join(root, 'theme-fixture');
    const sources = new Map([
      [
        join(fixture, 'theme.css'),
        '@import "./kit/tokens.css"; @theme { --color-warning-surface: gold; }',
      ],
      [
        join(fixture, 'kit/tokens.css'),
        '@import url("../shared.css"); @theme { --color-destructive-light: pink; }',
      ],
      [
        join(fixture, 'shared.css'),
        '@import "./theme.css"; /* @import "./unused.css"; --color-danger-fake: red; */',
      ],
      [join(fixture, 'unused.css'), '@theme { --color-danger-missing: red; }'],
    ]);
    const tokens = themeColorTokens(join(fixture, 'theme.css'), (path) => {
      const source = sources.get(path);
      if (source === undefined) throw new Error(`Unexpected CSS import: ${path}`);
      return source;
    });
    expect([...tokens].sort()).toEqual(['destructive-light', 'warning-surface']);
    expect(tokens.has('danger-missing')).toBe(false);
    expect(tokens.has('danger-fake')).toBe(false);
  });

  it('keeps the brand accent off neutral hover and highlight states in shared controls', () => {
    const ui = files(join(root, 'packages/react/src/components/ui'), /\.tsx$/);
    const found = ui.flatMap((path) =>
      [
        ...readFileSync(path, 'utf8').matchAll(
          /(?:hover|highlighted|pressed)[^\s'"]*:bg-accent\b|text-accent-foreground/g,
        ),
      ].map((m) => `${where(path)}: ${m[0]}`),
    );
    expect(found).toEqual([]);
  });

  it('marks keyboard focus with the focus ring color, never the field border color', () => {
    const found = [...text].flatMap(([path, source]) =>
      [...source.matchAll(/focus(?:-visible)?:ring-(?:ring|input)\b/g)].map(
        (m) => `${where(path)}: ${m[0]}`,
      ),
    );
    expect(found).toEqual([]);
  });

  it('uses one select on the workbench screens, never a native one', () => {
    const workbench = [
      ...files(join(root, 'apps/studio/src/workbench'), /\.tsx$/),
      join(root, 'apps/studio/src/pages/session/SessionPage.tsx'),
      join(root, 'apps/studio/src/pages/shell/RootLayout.tsx'),
      join(root, 'apps/studio/src/pages/Workbench.tsx'),
    ];
    const found = workbench.flatMap((path) =>
      (readFileSync(path, 'utf8').match(/<select\b/g) ?? []).map(() => where(path)),
    );
    expect(found).toEqual([]);
  });

  it('builds text fields and toggles from the kit, never a native input with local styling', () => {
    // The request composer and the command palette own their editing surface and caret behavior;
    // schema question choices keep native fieldset, name/value and option descriptions (DESIGN.md).
    const own = /(ComposerInput|CommandPalette|InteractionPanel)\.tsx$/;
    const found = [...text].flatMap(([path, body]) =>
      own.test(path) || kitPath(where(path))
        ? []
        : [...body.matchAll(/<(input|textarea)\b((?:[^>{]|\{[^}]*\})*)>/g)]
            .filter((m) => !/type="(?:radio|file|hidden)"/.test(m[2] as string))
            .map((m) => `${where(path)}: <${m[1]}>`),
    );
    expect(found).toEqual([]);
    const local = [...text].flatMap(([path, body]) =>
      /\bsettings-field\b/.test(body) ? [where(path)] : [],
    );
    expect(local).toEqual([]);
  });

  it("gives a menu row's icon to the kit's icon column, never as the first child of its label", () => {
    const found = [...text].flatMap(([path, body]) =>
      kitPath(where(path))
        ? []
        : [
            ...body.matchAll(
              /<Menu(?:Item|CheckboxItem|RadioItem|SubTrigger)\b(?:[^>{]|\{[^}]*\})*>\s*<([A-Z][A-Za-z0-9]*)\b[^<>]*\/>/g,
            ),
          ].map((m) => `${where(path)}: <${m[1]} />`),
    );
    expect(found).toEqual([]);
  });

  it('shows status messages with the kit Banner, never a hand-tinted warning box', () => {
    const found = [...text].flatMap(([path, body]) =>
      kitPath(where(path))
        ? []
        : // The banner tint; approval cards and graph nodes keep their own (DESIGN.md exceptions).
          [...body.matchAll(/\bbg-warning\/10\b/g)].map((m) => `${where(path)}: ${m[0]}`),
    );
    expect(found).toEqual([]);
  });

  it('merges the extra type steps as font sizes, not colors', () => {
    expect(cn('text-ui text-muted')).toBe('text-ui text-muted');
    expect(cn('text-xs text-ui')).toBe('text-ui');
    expect(cn('text-xs text-chat')).toBe('text-chat');
  });

  it("sets running text in a named reading role, never a heading step's size or leading", () => {
    const found = [...text]
      .filter(([path]) => !kitPath(where(path)))
      .flatMap(([path, body]) =>
        [
          ...body.matchAll(
            /\[--typeset-body(?:-leading)?:(?!var\(--text-(?:reader|chat)(?:--line-height)?\)\])[^\]]*\]/g,
          ),
        ].map((match) => `${where(path)}: ${match[0]}`),
      );
    expect(found).toEqual([]);
  });

  it('hangs every bulleted list: a wrapped item continues under its text, not its bullet', () => {
    // An inside marker sits in the text's line, so a second line starts under the bullet.
    const found = [...text].flatMap(([path, body]) =>
      [...body.matchAll(/\blist-inside\b/g)].map((m) => `${where(path)}: ${m[0]}`),
    );
    expect(found).toEqual([]);
  });

  it('fades the cut edge of every tab list that scrolls, so a narrow strip shows there is more', () => {
    const found = [...text].flatMap(([path, body]) =>
      [...body.matchAll(/<TabsList\b((?:[^>{]|\{[^}]*\})*)>/g)]
        .filter((m) => /\boverflow-x-auto\b/.test(m[1] as string))
        .filter((m) => !/\bscroll-fade-x\b/.test(m[1] as string))
        .map(() => where(path)),
    );
    expect(found).toEqual([]);
  });

  // DESIGN.md Colors: theme values live in the theme module only, and components keep reading
  // tokens. The copied kit and the Corral token file hold the default palette.
  it('keeps color literals in the theme module and the token files, never in a component', () => {
    const found = [...text].flatMap(([path, body]) =>
      themeColorLiterals(where(path), body).map((hex) => `${where(path)}: ${hex}`),
    );
    // Known: the team editor's container tint predates themes and has no token yet, so it stays
    // teal under every theme. Only these two literals in that file are tolerated.
    const known = [
      'packages/react/src/team-editor/TeamGraphCanvas.tsx: #3b82f6',
      'packages/react/src/team-editor/TeamGraphCanvas.tsx: #14b8a6',
    ];
    expect(found.filter((each) => !known.includes(each))).toEqual([]);
  });

  it('finds a color literal in a component but not in the theme module or the token files', () => {
    const line = "const accent = '#66d9ef';";
    expect(themeColorLiterals('apps/studio/src/workbench/Panel.tsx', line)).toEqual(['#66d9ef']);
    expect(themeColorLiterals('packages/react/src/components/Card.tsx', "fill='#FFF'")).toEqual([
      '#FFF',
    ]);
    expect(themeColorLiterals('apps/studio/src/index.css', 'color: #00000080;')).toEqual([
      '#00000080',
    ]);
    expect(themeColorLiterals('apps/studio/src/workbench/themes/builtin.ts', line)).toEqual([]);
    expect(themeColorLiterals('packages/react/src/theme.css', line)).toEqual([]);
    expect(themeColorLiterals('packages/react/src/tokens.css', line)).toEqual([]);
    // Not colors: issue numbers, element ids, fragments.
    expect(
      themeColorLiterals('apps/studio/src/a.ts', "'PR #479 open' '#root' '#bootstrap='"),
    ).toEqual([]);
  });
});

/** Colors written as hex outside the files that own palettes. */
function themeColorLiterals(path: string, source: string): string[] {
  if (
    path.startsWith('apps/studio/src/workbench/themes/') ||
    kitPath(path) ||
    path === 'packages/react/src/theme.css'
  )
    return [];
  return [...source.matchAll(/(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})(?![\w-])/gi)]
    .map((match) => match[0])
    .filter((hex) => !/^#\d{3}$/.test(hex));
}

// The kit's six type roles and its variable-font weights replace Tailwind's default steps, and
// transitions use the kit's motion tokens (DESIGN.md Typography, Motion and Accessibility).
// The vendored kit, tests, stories and message catalogs are not product call sites.
const callSites = [...text].filter(([path]) => /\.tsx?$/.test(path) && !kitPath(where(path)));

// Highlighted code is set in the monospace family, which has no variable weight axis, and a
// keyword's weight is its only highlight. Only this exact declaration is exempt.
const codeKeyword = (path: string, line: string) =>
  path === 'packages/react/src/components/CodeBlock.tsx' &&
  line.trim().endsWith("color = 'font-semibold text-syntax-keyword';");

/** `path:line: class` for each class `find` reports on a line of a call site. */
function report(find: (line: string) => string[]): string[] {
  return callSites.flatMap(([path, body]) =>
    body
      .split('\n')
      .flatMap((line, index) =>
        codeKeyword(where(path), line)
          ? []
          : find(line).map((name) => `${where(path)}:${index + 1}: ${name}`),
      ),
  );
}

/** Tailwind's default font-size and font-weight utilities, with any variant or modifier. */
function defaultTypeClasses(source: string): string[] {
  return [
    ...source.matchAll(
      /(?<![\w-])(text-(?:xs|sm|base|lg|[2-9]?xl)|font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black))(?![\w-])/g,
    ),
  ].map((match) => match[1] as string);
}

const kitTokens = readFileSync(join(root, 'packages/react/src/tokens.css'), 'utf8');
const kitMotion = new Set(
  [...kitTokens.matchAll(/^\s*(--(?:duration|ease)-[a-z-]+)\s*:/gm)].map((m) => m[1] as string),
);

/** Transition durations and easings that do not name one of the kit's motion tokens. */
function handWrittenMotion(source: string): string[] {
  return [
    ...source.matchAll(
      /(?<![\w-])((?:duration|ease)-(?:\d+|\[[^\]\s]*\]|\(([^)\s]*)\)|in|out|in-out))(?![\w-])/g,
    ),
  ]
    .filter((match) => match[1] !== 'duration-0' && !kitMotion.has(match[2] ?? ''))
    .map((match) => match[1] as string);
}

describe('design guard (kit type roles and motion)', () => {
  it('sets type with the kit roles and weights, never Tailwind default sizes or weights', () => {
    expect(report(defaultTypeClasses)).toEqual([]);
  });

  it('times transitions with the kit motion tokens, never hand-written durations or easings', () => {
    expect(report(handWrittenMotion)).toEqual([]);
  });

  it('recognizes default type classes behind variants and modifiers, and spares the kit roles', () => {
    expect(
      defaultTypeClasses(
        "cn('sm:text-sm !text-xs text-lg/6 [&_p]:font-medium group-hover:font-semibold', `text-2xl`)",
      ),
    ).toEqual(['text-sm', 'text-xs', 'text-lg', 'font-medium', 'font-semibold', 'text-2xl']);
    expect(
      defaultTypeClasses(
        'text-body text-caption text-subtitle text-2xs text-ui font-mono font-sans text-sm-wide --text-sm',
      ),
    ).toEqual([]);
  });

  it("exempts only the code highlighter's keyword weight", () => {
    const line = "      if (KEYWORDS.has(word)) color = 'font-semibold text-syntax-keyword';";
    expect(codeKeyword('packages/react/src/components/CodeBlock.tsx', line)).toBe(true);
    expect(codeKeyword('packages/react/src/components/Other.tsx', line)).toBe(false);
    expect(
      codeKeyword('packages/react/src/components/CodeBlock.tsx', "color = 'font-medium';"),
    ).toBe(false);
  });

  it('accepts only the kit motion tokens by name', () => {
    expect([...kitMotion].sort()).toEqual([
      '--duration-fast',
      '--duration-moderate',
      '--duration-slow',
      '--ease-out-soft',
    ]);
    expect(
      handWrittenMotion(
        'duration-(--duration-fast) md:duration-(--duration-slow) ease-(--ease-out-soft) motion-reduce:duration-0',
      ),
    ).toEqual([]);
    expect(
      handWrittenMotion(
        'duration-80 duration-[240ms] ease-[var(--ease-out-soft)] ease-out duration-(--duration-quick) ease-(--ease-snappy)',
      ),
    ).toEqual([
      'duration-80',
      'duration-[240ms]',
      'ease-[var(--ease-out-soft)]',
      'ease-out',
      'duration-(--duration-quick)',
      'ease-(--ease-snappy)',
    ]);
  });
});

// DESIGN.md: new UI uses the canonical roles, compatibility aliases go once their callers are
// migrated, and the Corral theme holds no value nothing reads.
const themeCss = readFileSync(join(root, 'packages/react/src/theme.css'), 'utf8');
const corralCss = [
  join(root, 'packages/react/src/theme.css'),
  join(root, 'apps/studio/src/index.css'),
].map((path) => [where(path), readFileSync(path, 'utf8')] as const);

/** The custom properties the Corral theme declares, without Tailwind's `--x--y` sub-keys. */
function themeDeclarations(css: string): string[] {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [
    ...new Set(
      [...body.matchAll(/^\s*--([a-z0-9-]+)\s*:/gm)]
        .map((match) => match[1] as string)
        .filter((name) => !name.includes('--')),
    ),
  ];
}

const utilityPrefix: [RegExp, (rest: string) => RegExp][] = [
  [/^color-(.+)$/, (rest) => new RegExp(`(?<![\\w-])[a-z][a-z-]*-${rest}(?![\\w-])`)],
  [/^text-(.+)$/, (rest) => new RegExp(`(?<![\\w-])text-${rest}(?![\\w-])`)],
  [/^radius-(.+)$/, (rest) => new RegExp(`(?<![\\w-])rounded(?:-[a-z]{1,2})?-${rest}(?![\\w-])`)],
  [/^shadow-(.+)$/, (rest) => new RegExp(`(?<![\\w-])shadow-${rest}(?![\\w-])`)],
  [/^font-(.+)$/, (rest) => new RegExp(`(?<![\\w-])font-${rest}(?![\\w-])`)],
];

/** Whether a declared custom property is read by a variable reference or its utility. */
function tokenRead(name: string, sourcesByPath: Iterable<[string, string]>): boolean {
  const reference = new RegExp(`--${name}(?![\\w-])`);
  const utility = utilityPrefix
    .map(([prefix, pattern]) => {
      const match = prefix.exec(name);
      return match ? pattern(match[1] as string) : null;
    })
    .find(Boolean);
  for (const [path, source] of sourcesByPath) {
    const body =
      where(path) === 'packages/react/src/theme.css'
        ? source.replace(new RegExp(`^\\s*--${name}\\s*:.*$`, 'gm'), '')
        : source;
    if (reference.test(body) || utility?.test(body)) return true;
  }
  return false;
}

/** The kit's former names that DESIGN.md calls compatibility aliases. */
const aliasNames = ['surface', 'raised', 'line', 'text', 'on-accent'];
const aliasUse = new RegExp(
  `(?<![\\w-])(?:[a-z-]+:)*(?:border(?:-[trblxyse])?|divide|outline|ring|bg|text|fill|stroke|decoration|from|via|to)-(${aliasNames.join('|')})(?![\\w-])|var\\(--(${aliasNames.join('|')})\\)`,
  'g',
);

describe('design guard (token cleanup)', () => {
  it('declares no token in the Corral theme that nothing reads', () => {
    // A named theme's syntax colors are read through `var(--syntax-${role})`; the theme function
    // computes the text color for a filled error surface, which DESIGN.md keeps as a role.
    const readElsewhere = (name: string) =>
      name.startsWith('syntax-') ||
      name === 'destructive-contrast' ||
      name === 'color-destructive-contrast';
    const unread = themeDeclarations(themeCss).filter(
      (name) => !readElsewhere(name) && !tokenRead(name, text),
    );
    expect(unread).toEqual([]);
  });

  it('finds a token read through its utility, its variable or not at all', () => {
    const sample: [string, string][] = [
      [join(root, 'packages/react/src/theme.css'), '  --color-calm: red;\n  --gap-wide: 2px;'],
      [join(root, 'apps/studio/src/a.tsx'), "cn('hover:bg-calm/50', 'w-(--gap-tight)')"],
    ];
    expect(tokenRead('color-calm', sample)).toBe(true);
    expect(tokenRead('gap-wide', sample)).toBe(false);
    expect(tokenRead('gap-tight', sample)).toBe(true);
  });

  it('keeps the compatibility color aliases out of the theme and its callers', () => {
    const declared = themeDeclarations(themeCss).filter((name) =>
      aliasNames.some((alias) => name === alias || name === `color-${alias}`),
    );
    expect(declared).toEqual([]);
    const used = [...text].flatMap(([path, source]) =>
      [...source.matchAll(aliasUse)].map((match) => `${where(path)}: ${match[0]}`),
    );
    expect(used).toEqual([]);
  });

  it('tells an alias from a kit step or another word that ends the same way', () => {
    const found = (source: string) => [...source.matchAll(aliasUse)].map((match) => match[0]);
    expect(
      found(
        "cn('border-line/60 hover:text-text bg-surface', 'background: var(--raised);', 'divide-line')",
      ),
    ).toEqual(['border-line', 'hover:text-text', 'bg-surface', 'var(--raised)', 'divide-line']);
    expect(
      found(
        "cn('bg-surface-2 shadow-surface-3 fill-surface-1 line-clamp-2 underline decoration-line-through text-text-muted')",
      ),
    ).toEqual([]);
  });

  it("dims behind dialogs and drawers with the kit's scrim: black at 40%, and 80% in dark", () => {
    const scrims = [...text].flatMap(([path, source]) =>
      [...source.matchAll(/(?<![\w-])bg-black\/\d+(?: dark:bg-black\/\d+)?/g)]
        .filter((match) => match[0] !== 'bg-black/40 dark:bg-black/80')
        .map((match) => `${where(path)}: ${match[0]}`),
    );
    expect(scrims).toEqual([]);
  });

  it('times the Corral CSS transitions with the kit motion tokens', () => {
    const literal = corralCss.flatMap(([path, css]) =>
      [...css.matchAll(/^\s*transition[^:]*:[^;]*?(?<![\d.])(\d+(?:\.\d+)?m?s)\b[^;]*;/gm)]
        .filter((match) => match[1] !== '0.01ms')
        .map((match) => `${path}: ${match[0].trim()}`),
    );
    expect(literal).toEqual([]);
  });
});
