import { expect, it } from 'vitest';
import { toolReading, withheldArguments } from '../src/run/tool-result.ts';

const read = (name: string, body: unknown) => toolReading(name, JSON.stringify(body));
const image = `/api/v1/sessions/session_one/preview-evidence/${'a'.repeat(64)}`;

it('reads the words of a result and leaves out the report that carries them', () => {
  expect(
    read('run_command', { exitCode: 0, output: { text: '\n12 passed\n', hash: 'f' } }),
  ).toEqual({ text: '12 passed', images: [], raw: false });
  expect(read('list_files', { files: [{ path: 'a.ts' }, { path: 'b.ts' }] }).text).toBe(
    'a.ts\nb.ts',
  );
  expect(toolReading('ci_logs', 'plain words').text).toBe('plain words');
});

it('says nothing for a result that only acknowledges, and keeps an unknown shape as recorded', () => {
  const done = { result: { content: [{ type: 'text', text: '### Result\nDone' }] } };
  expect(read('preview_action', done)).toEqual({ text: null, images: [], raw: false });
  expect(read('run_command', { output: { text: '' } }).text).toBeNull();
  expect(read('write_file', { path: 'a.ts', sha256: 'f', bytes: 1, created: true })).toEqual({
    text: null,
    images: [],
    raw: false,
  });
  expect(
    read('edit_hashline', { applied: false, message: 'Nothing was changed.', text: '1|a' }).text,
  ).toBe('Nothing was changed.\n1|a');
  expect(read('mystery', { one: 1 })).toMatchObject({ raw: true, text: '{\n  "one": 1\n}' });
});

it('shows only images this server keeps as preview evidence', () => {
  const content = (url: string) => ({ result: { content: [{ type: 'image', url }] } });
  expect(read('preview_action', content(image)).images).toEqual([image]);
  expect(read('preview_action', content('https://example.com/a.png')).images).toEqual([]);
  expect(read('preview_action', content(`${image}/../../secret`)).images).toEqual([]);
});

it('knows arguments recorded only as a hash and a size', () => {
  expect(withheldArguments({ hash: 'a', bytes: 1 })).toBe(true);
  expect(withheldArguments({})).toBe(true);
  expect(withheldArguments({ path: 'a.ts' })).toBe(false);
});
