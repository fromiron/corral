import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_SKILLS } from '@corral/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUILTIN_MODULE,
  BUILTIN_ROOT,
  readBuiltin,
  skillFormatProblems,
  staleBuiltin,
  UPSTREAM_EXCEPTIONS,
} from '../../../tools/builtin/builtin.ts';

// docs/specs/features/builtin-skills.md, "생성과 검사". Counterexamples edit a copy of the tree.
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function copyTree() {
  const base = mkdtempSync(join(tmpdir(), 'corral-builtin-skills-'));
  roots.push(base);
  const root = join(base, 'builtin');
  const module = join(base, 'builtin-skills.ts');
  cpSync(BUILTIN_ROOT, root, { recursive: true });
  cpSync(BUILTIN_MODULE, module);
  return { root, module };
}
function edit(path: string, change: (text: string) => string) {
  const before = readFileSync(path, 'utf8');
  const after = change(before);
  expect(after).not.toBe(before);
  writeFileSync(path, after);
}
const names = new Set(BUILTIN_SKILLS.map((skill) => skill.name));
describe('generated built-in files', () => {
  it('match the canonical files', () => {
    expect(staleBuiltin()).toEqual([]);
  });

  it('go stale when a skill file changes and nothing is generated again', () => {
    const tree = copyTree();
    expect(staleBuiltin(tree)).toEqual([]);
    edit(
      join(tree.root, 'coding/skills/root-cause/SKILL.md'),
      (text) => `${text}\nOne more line.\n`,
    );
    expect(staleBuiltin(tree)).toEqual([
      expect.stringMatching(/stale: .*builtin\/manifest\.json$/),
      expect.stringMatching(/stale: .*builtin-skills\.ts$/),
    ]);
  });
});

describe('built-in skills', () => {
  it('gives a plan without inventing execution graphs or assigning models', () => {
    const plan = readFileSync(
      join(BUILTIN_ROOT, 'core/skills/corral-interactive-plan/SKILL.md'),
      'utf8',
    );
    expect(plan).not.toMatch(/savedCorral|TeamPlan|breakpoints|write_review|modelProfile/);
  });
  it('follow the skill format, with the design pack’s upstream exceptions named', () => {
    expect(skillFormatProblems()).toEqual([]);
    // Every named exception is one the upstream content needs.
    const unexcused = skillFormatProblems(BUILTIN_ROOT, { exceptions: false });
    for (const [skill, rules] of Object.entries(UPSTREAM_EXCEPTIONS.design ?? {}))
      for (const rule of rules ?? [])
        expect(
          unexcused.some(
            (problem) =>
              problem.startsWith(`design/${skill}: `) &&
              (rule === 'scripts' ? /script/.test(problem) : /\.\.\//.test(problem)),
          ),
          `${skill} ${rule}`,
        ).toBe(true);
  });

  it('pin the design pack to one upstream commit and version wherever it is named', () => {
    const commit = 'fd65e5152afc69e160806590b29e9483774eea45';
    const version = '0.12.0';
    const design = join(BUILTIN_ROOT, 'design');
    const notice = readFileSync(join(design, 'NOTICE.md'), 'utf8');
    expect(notice).toContain(`Pinned commit: ${commit}\n`);
    expect(notice).toContain(`Version: ${version}\n`);
    expect(JSON.parse(readFileSync(join(design, 'package.json'), 'utf8')).version).toBe(version);
    const manifest = JSON.parse(readFileSync(join(BUILTIN_ROOT, 'manifest.json'), 'utf8'));
    expect(manifest.design.source).toBe(`leeskills@${commit}`);
    const skills = BUILTIN_SKILLS.filter((skill) => skill.pack === 'design');
    expect(skills.map((skill) => skill.name)).toContain('map-flows');
    expect(manifest.design.skills).toBe(skills.length);
    const label = (language: string) =>
      JSON.parse(
        readFileSync(
          join(BUILTIN_ROOT, '../../../../packages/react/src/messages', `${language}.json`),
          'utf8',
        ),
      );
    const find = (messages: unknown): string | undefined => {
      if (!messages || typeof messages !== 'object') return undefined;
      const packs = (messages as Record<string, unknown>).builtinPacks as
        | Record<string, string>
        | undefined;
      if (packs?.design) return packs.design;
      for (const value of Object.values(messages)) {
        const found = find(value);
        if (found) return found;
      }
      return undefined;
    };
    expect(find(label('en'))).toBe(
      `leeskills · ${skills.length} design skills (pinned ${version})`,
    );
    expect(find(label('ko'))).toBe(`디자인 검토 · 스킬 ${skills.length}개 (고정 버전 ${version})`);
  });

  it('name each skill that breaks the format, and why', () => {
    const tree = copyTree();
    const skill = (path: string) => join(tree.root, path, 'SKILL.md');
    edit(skill('coding/skills/root-cause'), (text) =>
      text.replace('name: root-cause', 'name: root-causes'),
    );
    edit(skill('core/skills/corral-review'), (text) =>
      text.replace('license: MIT', 'license: MIT\ndisable-model-invocation: true'),
    );
    edit(skill('coding/skills/prove-it'), (text) => `${text}\nSee ../break-it/SKILL.md.\n`);
    edit(skill('coding/skills/shape-first'), (text) => `${text}${'line\n'.repeat(500)}`);
    edit(skill('coding/skills/plain-prose'), (text) => text.replace(/ Use when drafting[^"]*/, ''));
    edit(skill('coding/skills/doc-writing'), (text) =>
      text.replace('license: MIT', `license: MIT\nallowed-tools: Bash`),
    );
    edit(skill('core/skills/corral-handoff'), (text) =>
      text.replace('compatibility: "Designed for Corral."\n', ''),
    );
    // Over the 1,000 characters Corral stores, under the 1,024 Agent Skills allows.
    const original =
      BUILTIN_SKILLS.find((item) => item.name === 'measure-first')?.description ?? '';
    const measured = 1010;
    edit(skill('coding/skills/measure-first'), (text) =>
      text.replace(original, `${'x'.repeat(measured - original.length - 1)} ${original}`),
    );
    mkdirSync(join(tree.root, 'coding/skills/break-it/scripts'));
    writeFileSync(join(tree.root, 'coding/skills/break-it/scripts/run.md'), 'run\n');
    writeFileSync(join(tree.root, 'coding/skills/break-it/check.py'), 'print(1)\n');
    writeFileSync(join(tree.root, 'coding/skills/change-impact/tool'), 'binary\n');
    chmodSync(join(tree.root, 'coding/skills/change-impact/tool'), 0o755);
    // The design exceptions are per rule: a design skill still fails every other rule.
    edit(skill('design/skills/audit-design'), (text) =>
      text.replace('name: audit-design', 'name: audit'),
    );
    expect(skillFormatProblems(tree.root).sort()).toEqual(
      [
        'coding/break-it: check.py is a script or an executable',
        'coding/break-it: scripts/run.md is a script or an executable',
        'coding/change-impact: tool is a script or an executable',
        'coding/doc-writing: field allowed-tools is not allowed',
        `coding/measure-first: description has ${measured} characters; Corral stores 1,000`,
        'coding/plain-prose: description does not say when to use it',
        'coding/prove-it: SKILL.md uses a ../ path',
        'coding/root-cause: name root-causes is not the folder name',
        'coding/shape-first: body is longer than 500 lines',
        'core/corral-handoff: a corral- skill must name Corral in compatibility',
        'core/corral-review: disable-model-invocation is not allowed in a built-in skill',
        'design/audit-design: name audit is not the folder name',
      ].sort(),
    );
  });

  it('have names unique across the bundled packs and descriptions Corral can store', () => {
    expect(BUILTIN_SKILLS).toHaveLength(names.size);
    for (const skill of BUILTIN_SKILLS) expect(skill.description.length).toBeLessThanOrEqual(1000);
    const tree = copyTree();
    cpSync(join(tree.root, 'coding/skills/root-cause'), join(tree.root, 'core/skills/root-cause'), {
      recursive: true,
    });
    expect(readBuiltin(tree.root).problems).toEqual([
      'coding/root-cause: skill name root-cause is also in core',
    ]);
  });

  it('list every skill of every pack once, with its pack, hash and entry', () => {
    const { packs } = readBuiltin();
    expect(BUILTIN_SKILLS.map((skill) => `${skill.pack}/${skill.name}`)).toEqual(
      packs.flatMap((pack) => pack.skills.map((skill) => `${pack.id}/${skill.folder}`)),
    );
    for (const skill of BUILTIN_SKILLS) {
      expect(skill.resourceHash).toBe(packs.find((pack) => pack.id === skill.pack)?.hash);
      expect(skill.entry).toBe(`skills/${skill.name}/SKILL.md`);
    }
  });
});
