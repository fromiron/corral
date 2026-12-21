import { TEXT_ATTACHMENT_MAX_BYTES } from '@corral/contracts';
import {
  type ArtifactVersionView,
  createTextAttachment,
  type RunSummary,
  type WorkSession,
} from '@corral/core';
import { expect, it, vi } from 'vitest';
import { captureMeetingResult, evidenceRuns, resultPreview } from './meetingEvidence.ts';

const body = '<script>not executable</script>\nA result.';
const digest = createTextAttachment('source.txt', 'text/plain', body);
const artifact = {
  artifactVersionId: 'artifact_1',
  name: 'Answer',
  byteLength: digest.bytes,
  contentHash: digest.sha256,
} as ArtifactVersionView;

it('explicitly captures one result version with its immutable source and plain text', async () => {
  const transport = { getArtifactText: vi.fn(async () => body) };
  const captured = await captureMeetingResult(transport, 'run_1', artifact);
  expect(transport.getArtifactText).toHaveBeenCalledExactlyOnceWith('run_1', 'artifact_1');
  expect(captured.mime).toBe('text/plain');
  expect(captured.text).toContain('run_1');
  expect(captured.text).toContain('artifact_1');
  expect(captured.text).toContain(body);
});

it('refuses oversized or binary results before reading their bodies', async () => {
  const transport = { getArtifactText: vi.fn(async () => body) };
  await expect(
    captureMeetingResult(transport, 'run_1', {
      ...artifact,
      byteLength: TEXT_ATTACHMENT_MAX_BYTES + 1,
    }),
  ).rejects.toThrow();
  await expect(
    captureMeetingResult(transport, 'run_1', {
      ...artifact,
      media: { mime: 'image/png' },
    } as ArtifactVersionView),
  ).rejects.toThrow();
  expect(transport.getArtifactText).not.toHaveBeenCalled();
});

it('refuses missing and changed result bodies instead of silently capturing them', async () => {
  const getArtifactText = vi.fn(async (): Promise<string | null> => null);
  await expect(captureMeetingResult({ getArtifactText }, 'run_1', artifact)).rejects.toThrow();
  getArtifactText.mockResolvedValue('replacement');
  await expect(captureMeetingResult({ getArtifactText }, 'run_1', artifact)).rejects.toThrow();
});

it('lists the project work runs newest first by title and request, leaving meeting answers out', () => {
  const run = (runId: string, sessionId: string | null, startedAt: string, projectId = 'p') =>
    ({
      runId,
      sessionId,
      startedAt,
      projectId,
      status: 'succeeded',
      requestId: runId,
      round: 1,
    }) as RunSummary;
  const session = (sessionId: string, extra: Partial<WorkSession> = {}) =>
    ({
      sessionId,
      title: 'Login fix',
      objective: 'Make sign-in work',
      entries: [],
      ...extra,
    }) as WorkSession;
  const rows = evidenceRuns(
    [
      run('older', 'work', '2026-12-01T00:00:00Z'),
      run('newer', 'work', '2026-12-02T00:00:00Z'),
      run('answer', 'meeting', '2026-12-03T00:00:00Z'),
      run('elsewhere', 'other_session', '2026-12-04T00:00:00Z'),
      run('loose', null, '2026-11-30T00:00:00Z'),
      run('loose_other', null, '2026-11-30T00:00:00Z', 'other'),
    ],
    [
      session('work', {
        entries: [{ runId: 'newer', text: '  Fix the redirect\n' }] as WorkSession['entries'],
      }),
      session('meeting', { meeting: {} as WorkSession['meeting'] }),
    ],
    'p',
  );
  expect(rows).toEqual([
    expect.objectContaining({ runId: 'newer', title: 'Login fix', request: 'Fix the redirect' }),
    expect.objectContaining({ runId: 'older', title: 'Login fix', request: 'Make sign-in work' }),
    expect.objectContaining({ runId: 'loose', title: null, request: null }),
  ]);
});

it('previews a result on one line within its length, whole characters only', () => {
  expect(resultPreview('  First line\n\n  second\tline ')).toBe('First line second line');
  expect(resultPreview('😀'.repeat(5), 3)).toBe('😀😀😀…');
});
