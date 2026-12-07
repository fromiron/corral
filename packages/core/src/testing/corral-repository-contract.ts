import { CorralDefinition, type SharedOutrider } from '@corral/contracts';
import { describe, expect, it } from 'vitest';
import researchTeam from '../../../../examples/research-team.corral.json' with { type: 'json' };
import { createTextAttachment } from '../attachments.ts';
import { definitionHash } from '../definition-hash.ts';
import { type CorralRepository, DEFAULT_PROJECT_ID } from '../repository/index.ts';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const team = () => CorralDefinition.parse(researchTeam);

/**
 * Behaviour every CorralRepository must share: the browser store and the
 * server's SQLite store. Imported definitions and duplicates receive new `corral_…` ids.
 */
export function describeCorralRepositoryContract(
  name: string,
  makeRepository: () => CorralRepository,
) {
  describe(`CorralRepository contract: ${name}`, () => {
    it.each<SharedOutrider['targets']>([{ kind: 'all' }, { kind: 'selected', nodeIds: ['write'] }])(
      'preserves shared Outrider scope, bindings, and grants across reads and copies',
      async (targets) => {
        const repo = makeRepository();
        const definition: CorralDefinition = {
          ...team(),
          sharedOutrider: {
            modelProfile: 'model-a',
            principles: 'Check assumptions.',
            targets,
          },
        };
        const created = await repo.save({ definition, expectedDefinitionRevision: null });
        if (!created.ok) throw new Error(created.message);
        const { corralId, definitionRevision } = created.record;
        const expected = { ...definition, id: corralId };
        expect((await repo.get(corralId))?.definition).toEqual(expected);
        expect(await repo.getRevision(corralId, definitionRevision)).toEqual(expected);
        const duplicate = await repo.duplicate(corralId, 'Research copy');
        if (!duplicate.ok) throw new Error(duplicate.message);
        expect((await repo.get(duplicate.record.corralId))?.definition).toEqual({
          ...definition,
          id: duplicate.record.corralId,
          name: 'Research copy',
        });
      },
    );
    it('saving an unchanged definition keeps its revision; a change makes a new one', async () => {
      const repo = makeRepository();
      const created = await repo.save({
        definition: team(),
        expectedDefinitionRevision: null,
      });
      if (!created.ok) throw new Error(created.message);
      expect(created.record).toMatchObject({ definitionRevision: 1 });
      expect(created.record.corralId).toMatch(/^corral_/);
      expect(created.record.definition.id).toBe('corral_0001');
      expect(created.record.definitionHash).toBe(definitionHash(created.record.definition));

      const saved = created.record.definition;
      const again = await repo.save({ definition: clone(saved), expectedDefinitionRevision: 1 });
      if (!again.ok) throw new Error(again.message);
      expect(again.record).toMatchObject({ definitionRevision: 1 });
      expect(again.changed).toEqual({ definition: false });

      const edited = clone(saved);
      (edited.roles[0] as { prompt: string }).prompt += ' Use primary sources only.';
      const afterEdit = await repo.save({
        definition: edited,
        expectedDefinitionRevision: 1,
      });
      if (!afterEdit.ok) throw new Error(afterEdit.message);
      expect(afterEdit.record).toMatchObject({ definitionRevision: 2 });
      expect(afterEdit.changed).toEqual({ definition: true });
    });

    it('refuses a save based on an older definition revision (two tabs)', async () => {
      const repo = makeRepository();
      const created = await repo.save({
        definition: team(),
        expectedDefinitionRevision: null,
      });
      if (!created.ok) throw new Error('create failed');
      const edited = { ...created.record.definition, name: 'Edited in tab A' };
      await repo.save({
        definition: edited,
        expectedDefinitionRevision: 1,
      });
      const stale = await repo.save({
        definition: created.record.definition,
        expectedDefinitionRevision: 1,
      });
      expect(stale).toMatchObject({ ok: false, error: 'revision_conflict' });
    });

    it('reads each saved definition revision, and nothing for one never saved', async () => {
      const repo = makeRepository();
      const created = await repo.save({
        definition: team(),
        expectedDefinitionRevision: null,
      });
      if (!created.ok) throw new Error(created.message);
      const { corralId } = created.record;
      const edited = { ...created.record.definition, name: 'Second revision' };
      const second = await repo.save({
        definition: edited,
        expectedDefinitionRevision: 1,
      });
      if (!second.ok) throw new Error(second.message);
      expect((await repo.getRevision(corralId, 1))?.name).toBe(team().name);
      expect((await repo.getRevision(corralId, 2))?.name).toBe('Second revision');
      expect(await repo.getRevision(corralId, 3)).toBeNull();
      expect(await repo.getRevision('corral_missing', 1)).toBeNull();
    });

    it('lists, reads, duplicates under a new id, and removes', async () => {
      const repo = makeRepository();
      const created = await repo.save({
        definition: team(),
        expectedDefinitionRevision: null,
      });
      if (!created.ok) throw new Error('create failed');
      const copy = await repo.duplicate(created.record.corralId, 'Research copy');
      if (!copy.ok) throw new Error(copy.message);
      expect(copy.record.corralId).not.toBe(created.record.corralId);
      expect(copy.record.definition.id).toBe(copy.record.corralId);
      expect(copy.record).toMatchObject({ name: 'Research copy', definitionRevision: 1 });

      expect((await repo.list()).map((c) => c.name).sort()).toEqual(
        ['Research copy', team().name].sort(),
      );
      await repo.remove(created.record.corralId);
      expect(await repo.get(created.record.corralId)).toBeNull();
      expect(await repo.list()).toHaveLength(1);
    });

    it('saves work in progress that is not runnable yet', async () => {
      const repo = makeRepository();
      const empty = {
        ...team(),
        entryNodeId: '',
        roles: [],
        nodes: [],
        controlEdges: [],
        capabilityLinks: [],
      };
      const result = await repo.save({
        definition: empty,
        expectedDefinitionRevision: null,
      });
      expect(result.ok).toBe(true);
    });

    describe('stable creation', () => {
      it('saves the requested id once, while a normal import still gets a fresh id', async () => {
        const repo = makeRepository();
        const project = await repo.createProject({ name: 'Drafts' });
        if (!project.ok) throw new Error(project.message);
        const definition = { ...team(), id: 'corral_editor-draft' };
        const request = {
          definition,
          createId: definition.id,
          projectId: project.project.projectId,
          expectedDefinitionRevision: null,
        };
        const first = await repo.save(request);
        if (!first.ok) throw new Error(first.message);
        expect(first.record).toMatchObject({
          corralId: definition.id,
          projectId: request.projectId,
          definitionRevision: 1,
          definition,
        });
        expect(await repo.save(request)).toEqual({ ...first, changed: { definition: false } });
        const imported = await repo.save({ definition, expectedDefinitionRevision: null });
        if (!imported.ok) throw new Error(imported.message);
        expect(imported.record.corralId).not.toBe(definition.id);
        expect(await repo.list()).toHaveLength(2);
      });

      it('compares the unfinished first revision, not the current or runnable definition', async () => {
        const repo = makeRepository();
        const first = await repo.save({
          definition: { ...team(), entryNodeId: '', nodes: [], roles: [], controlEdges: [] },
          expectedDefinitionRevision: null,
        });
        if (!first.ok) throw new Error(first.message);
        const { corralId, definition } = first.record;
        expect(await repo.getRevision(corralId, 1)).toBeNull();
        const second = await repo.save({
          definition: { ...team(), id: corralId },
          expectedDefinitionRevision: 1,
        });
        if (!second.ok) throw new Error(second.message);
        const request = { createId: corralId, definition, expectedDefinitionRevision: null };
        expect(await repo.save(request)).toEqual({ ...second, changed: { definition: false } });
        expect(await repo.save({ ...request, definition: second.record.definition })).toMatchObject(
          {
            ok: false,
            error: 'revision_conflict',
          },
        );
        expect(await repo.get(corralId)).toEqual(second.record);
        expect(await repo.getRevision(corralId, 3)).toBeNull();
        expect(await repo.list()).toHaveLength(1);
      });

      it('refuses to claim the same id in another project without creating or moving it', async () => {
        const repo = makeRepository();
        const first = await repo.save({ definition: team(), expectedDefinitionRevision: null });
        const project = await repo.createProject({ name: 'Elsewhere' });
        if (!first.ok || !project.ok) throw new Error('setup failed');
        expect(
          await repo.save({
            createId: first.record.corralId,
            definition: first.record.definition,
            expectedDefinitionRevision: null,
            projectId: project.project.projectId,
          }),
        ).toMatchObject({ ok: false, error: 'revision_conflict' });
        expect(await repo.get(first.record.corralId)).toEqual(first.record);
        expect(await repo.list()).toHaveLength(1);
      });
    });

    describe('projects', () => {
      const create = (repo: CorralRepository, projectId?: string) =>
        repo.save({
          definition: team(),
          expectedDefinitionRevision: null,
          ...(projectId ? { projectId } : {}),
        });

      it('starts with the default project, and new Corrals belong to it', async () => {
        const repo = makeRepository();
        const projects = await repo.listProjects();
        expect(projects.map((p) => [p.projectId, p.name, p.archivedAt])).toEqual([
          [DEFAULT_PROJECT_ID, '', null],
        ]);
        const created = await create(repo);
        if (!created.ok) throw new Error(created.message);
        expect(created.record.projectId).toBe(DEFAULT_PROJECT_ID);
        expect((await repo.list())[0]?.projectId).toBe(DEFAULT_PROJECT_ID);
      });

      it('creates projects without a folder, told apart by id even with one name', async () => {
        const repo = makeRepository();
        const a = await repo.createProject({ name: '  Docs  ', description: 'Writing' });
        const b = await repo.createProject({ name: 'Docs' });
        if (!a.ok || !b.ok) throw new Error('create failed');
        expect(a.project).toMatchObject({ name: 'Docs', description: 'Writing', revision: 1 });
        expect(a.project.projectId).toMatch(/^project_/);
        expect(b.project.projectId).not.toBe(a.project.projectId);
        const ids = (await repo.listProjects()).map((p) => p.projectId);
        expect(ids[0]).toBe(DEFAULT_PROJECT_ID);
        expect(ids.slice(1).sort()).toEqual([a.project.projectId, b.project.projectId].sort());
        expect(await repo.createProject({ name: '   ' })).toMatchObject({
          ok: false,
          error: 'invalid',
        });
      });

      it('creates a Corral in the project asked for, and its copy stays there', async () => {
        const repo = makeRepository();
        const project = await repo.createProject({ name: 'Research' });
        if (!project.ok) throw new Error(project.message);
        const created = await create(repo, project.project.projectId);
        if (!created.ok) throw new Error(created.message);
        expect(created.record.projectId).toBe(project.project.projectId);
        const copy = await repo.duplicate(created.record.corralId, 'Copy');
        if (!copy.ok) throw new Error(copy.message);
        expect(copy.record.projectId).toBe(project.project.projectId);
        // A later save keeps the project.
        const saved = await repo.save({
          definition: { ...created.record.definition, name: 'Renamed' },
          expectedDefinitionRevision: 1,
        });
        expect(saved.ok && saved.record.projectId).toBe(project.project.projectId);
        expect(await create(repo, 'project_missing')).toMatchObject({
          ok: false,
          error: 'not_found',
        });
      });

      it('renames and archives with a revision, and never archives the default', async () => {
        const repo = makeRepository();
        const created = await repo.createProject({ name: 'Old' });
        if (!created.ok) throw new Error(created.message);
        const id = created.project.projectId;
        const renamed = await repo.updateProject(id, { name: 'New', expectedRevision: 1 });
        expect(renamed).toMatchObject({ ok: true, project: { name: 'New', revision: 2 } });
        expect(await repo.updateProject(id, { name: 'Stale', expectedRevision: 1 })).toMatchObject({
          ok: false,
          error: 'revision_conflict',
        });
        const archived = await repo.updateProject(id, { archived: true, expectedRevision: 2 });
        expect(archived.ok && archived.project.archivedAt).toBeTruthy();
        // Archived is hidden, not deleted: it is still listed, and Corrals cannot be made there.
        expect((await repo.listProjects()).some((p) => p.projectId === id)).toBe(true);
        expect(await create(repo, id)).toMatchObject({ ok: false, error: 'not_found' });
        const restored = await repo.updateProject(id, { archived: false, expectedRevision: 3 });
        expect(restored.ok && restored.project.archivedAt).toBeNull();
        expect(
          await repo.updateProject(DEFAULT_PROJECT_ID, { archived: true, expectedRevision: 1 }),
        ).toMatchObject({ ok: false, error: 'invalid' });
        expect(
          await repo.updateProject('project_missing', { name: 'x', expectedRevision: 1 }),
        ).toMatchObject({ ok: false, error: 'not_found' });
      });

      it('moves a Corral to another project, but not to a missing or archived one', async () => {
        const repo = makeRepository();
        const created = await create(repo);
        const target = await repo.createProject({ name: 'Target' });
        const archived = await repo.createProject({ name: 'Archived' });
        if (!created.ok || !target.ok || !archived.ok) throw new Error('setup failed');
        await repo.updateProject(archived.project.projectId, {
          archived: true,
          expectedRevision: 1,
        });
        const corralId = created.record.corralId;
        const moved = await repo.moveCorral(corralId, target.project.projectId);
        expect(moved.ok && moved.record.projectId).toBe(target.project.projectId);
        expect(moved.ok && moved.record.definitionRevision).toBe(1);
        expect((await repo.get(corralId))?.projectId).toBe(target.project.projectId);
        expect(await repo.moveCorral(corralId, archived.project.projectId)).toMatchObject({
          ok: false,
          error: 'not_found',
        });
        expect(await repo.moveCorral(corralId, 'project_missing')).toMatchObject({
          ok: false,
          error: 'not_found',
        });
        expect(await repo.moveCorral('corral_missing', DEFAULT_PROJECT_ID)).toMatchObject({
          ok: false,
          error: 'not_found',
        });
      });
    });
    describe('work sessions', () => {
      it('an opted-in title is finalized once with the first request and persists', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({
          projectId: 'default',
          title: 'New session',
          autoTitle: true,
        });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        expect((await repo.getSession(id))?.autoTitle).toBe(true);
        const request = {
          intent: 'next' as const,
          text: '  Compare the storage options\nKeep the sources.  ',
          state: 'started' as const,
          commandId: 'title_first',
          runId: 'run_first',
        };
        const first = await repo.addSessionEntry(id, request);
        if (!first.ok) throw new Error(first.message);
        expect(first.session).toMatchObject({
          title: 'Compare the storage options',
          autoTitle: false,
          revision: 2,
        });
        const duplicate = await repo.addSessionEntry(id, request);
        expect(duplicate).toEqual(first);
        await repo.addSessionEntry(id, {
          intent: 'next',
          text: 'A different follow-up',
          state: 'refused',
        });
        await repo.updateSessionEntry(id, first.session.entries[0]?.entryId ?? '', {
          state: 'undelivered',
        });
        expect((await repo.getSession(id))?.title).toBe('Compare the storage options');
        expect((await repo.listSessions('default'))[0]?.title).toBe('Compare the storage options');
        expect(await repo.updateSession(id, { title: 'Stale', expectedRevision: 1 })).toMatchObject(
          { ok: false, error: 'revision_conflict' },
        );
      });

      it('explicit, renamed and legacy titles survive later requests even when named New session', async () => {
        const repo = makeRepository();
        for (const autoTitle of [false, true]) {
          const made = await repo.createSession({
            projectId: 'default',
            title: 'New session',
            ...(autoTitle ? { autoTitle: true } : {}),
          });
          if (!made.ok) throw new Error(made.message);
          if (autoTitle) {
            const renamed = await repo.updateSession(made.session.sessionId, {
              title: 'New session',
              expectedRevision: 1,
            });
            expect(renamed.ok && renamed.session.autoTitle).toBe(false);
          }
          await repo.addSessionEntry(made.session.sessionId, {
            intent: 'next',
            text: 'Do not overwrite my name',
            state: 'started',
          });
          expect((await repo.getSession(made.session.sessionId))?.title).toBe('New session');
        }
      });

      it('invalid requests do not consume automatic naming; queued Unicode text is bounded without splitting characters', async () => {
        const repo = makeRepository();
        const made = await repo.createSession({
          projectId: 'default',
          title: '새 세션',
          autoTitle: true,
        });
        if (!made.ok) throw new Error(made.message);
        const id = made.session.sessionId;
        expect(
          await repo.addSessionEntry(id, { intent: 'next', text: ' ', state: 'started' }),
        ).toMatchObject({ ok: false, error: 'invalid' });
        expect((await repo.getSession(id))?.autoTitle).toBe(true);
        const result = await repo.addSessionEntry(id, {
          intent: 'queue',
          text: '🙂'.repeat(80),
          state: 'queued',
          commandId: 'unicode_title',
        });
        expect(result.ok && result.session.title).toBe('🙂'.repeat(60));
        expect(
          await repo.addSessionEntry(id, {
            intent: 'queue',
            text: 'changed',
            state: 'queued',
            commandId: 'unicode_title',
          }),
        ).toMatchObject({ ok: false, error: 'invalid' });
        expect((await repo.getSession(id))?.title).toBe('🙂'.repeat(60));
      });

      it('creates sessions from a purpose alone, pins, archives, and keeps entries', async () => {
        const repo = makeRepository();
        const project = await repo.createProject({ name: 'P' });
        if (!project.ok) throw new Error(project.message);
        const projectId = project.project.projectId;
        const a = await repo.createSession({
          projectId,
          title: '',
          objective: 'Compare two DBs\nmore',
        });
        const b = await repo.createSession({ projectId, title: 'Second' });
        if (!a.ok || !b.ok) throw new Error('create failed');
        expect(a.session).toMatchObject({ title: 'Compare two DBs', pinned: false, revision: 1 });
        expect(await repo.createSession({ projectId, title: ' ' })).toMatchObject({
          ok: false,
          error: 'invalid',
        });
        expect(
          await repo.createSession({ projectId: 'project_missing', title: 'x' }),
        ).toMatchObject({
          ok: false,
          error: 'not_found',
        });

        const pinned = await repo.updateSession(a.session.sessionId, {
          pinned: true,
          expectedRevision: 1,
        });
        expect(pinned.ok && pinned.session.pinned).toBe(true);
        expect((await repo.listSessions(projectId)).map((x) => x.sessionId)[0]).toBe(
          a.session.sessionId,
        );
        expect(await repo.listSessionTitles(projectId)).toEqual(
          (await repo.listSessions(projectId)).map((x) => ({
            sessionId: x.sessionId,
            title: x.title,
            archivedAt: x.archivedAt,
            meeting: Boolean(x.meeting),
          })),
        );
        expect(
          await repo.updateSession(a.session.sessionId, { title: 'x', expectedRevision: 1 }),
        ).toMatchObject({ ok: false, error: 'revision_conflict' });
        expect(await repo.listSessions('default')).toEqual([]);

        const added = await repo.addSessionEntry(b.session.sessionId, {
          intent: 'queue',
          text: 'Then summarise it',
          state: 'queued',
        });
        if (!added.ok) throw new Error(added.message);
        const entry = added.session.entries[0];
        expect(entry).toMatchObject({
          intent: 'queue',
          text: 'Then summarise it',
          state: 'queued',
        });
        const started = await repo.updateSessionEntry(b.session.sessionId, entry?.entryId ?? '', {
          state: 'started',
          runId: 'run_1',
        });
        expect(started.ok && started.session.entries[0]).toMatchObject({
          text: 'Then summarise it',
          state: 'started',
          runId: 'run_1',
        });
        const reread = await repo.getSession(b.session.sessionId);
        expect(reread?.entries).toHaveLength(1);
        const archived = await repo.updateSession(b.session.sessionId, {
          archived: true,
          expectedRevision: reread?.revision ?? 0,
        });
        expect(archived.ok && archived.session.archivedAt).toBeTruthy();
        expect((await repo.getSession(b.session.sessionId))?.entries).toHaveLength(1);
      });

      it('does not replace a settled queued entry with a late conflicting outcome', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({ projectId: 'default', title: 'Queue' });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        const saved = await repo.addSessionEntry(id, {
          intent: 'queue',
          text: 'Once',
          state: 'queued',
        });
        if (!saved.ok) throw new Error(saved.message);
        const entryId = saved.session.entries[0]?.entryId ?? '';
        const outcome = { state: 'started' as const, runId: 'winner', detail: null, refusal: null };
        const started = await repo.updateSessionEntry(id, entryId, outcome);
        expect(started.ok).toBe(true);
        expect(await repo.updateSessionEntry(id, entryId, outcome)).toEqual(started);
        for (const change of [
          { state: 'refused' as const, runId: null, detail: 'Other tab lost' },
          { state: 'started' as const, runId: 'different' },
          { state: 'dismissed' as const },
        ])
          expect(await repo.updateSessionEntry(id, entryId, change)).toMatchObject({
            ok: false,
            error: 'revision_conflict',
          });
        expect((await repo.getSession(id))?.entries[0]).toMatchObject(outcome);
      });

      it('retains a confirmed first run when its start receipt arrives after a non-start outcome', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({ projectId: 'default', title: 'Queue race' });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        for (const state of ['refused', 'dismissed'] as const) {
          const saved = await repo.addSessionEntry(id, {
            intent: 'queue',
            text: state,
            state: 'queued',
          });
          if (!saved.ok) throw new Error(saved.message);
          const entryId = saved.session.entries.at(-1)?.entryId ?? '';
          expect((await repo.updateSessionEntry(id, entryId, { state })).ok).toBe(true);
          const started = await repo.updateSessionEntry(id, entryId, {
            state: 'started',
            runId: `run_${state}`,
          });
          expect(started.ok && started.session.entries.at(-1)).toMatchObject({
            state: 'started',
            runId: `run_${state}`,
          });
        }
      });

      it('new sessions are auto; the auto model and reasoning save with a revision; a team keeps its team', async () => {
        const repo = makeRepository();
        const auto = await repo.createSession({ projectId: 'default', title: 'Quick question' });
        if (!auto.ok) throw new Error(auto.message);
        expect(auto.session).toMatchObject({ corralId: null, auto: null });
        const chosen = await repo.updateSession(auto.session.sessionId, {
          auto: { modelProfile: 'model-b', reasoning: { mode: 'fixed', level: 'high' } },
          expectedRevision: 1,
        });
        expect(chosen.ok && chosen.session.auto).toEqual({
          modelProfile: 'model-b',
          reasoning: { mode: 'fixed', level: 'high' },
        });
        expect((await repo.getSession(auto.session.sessionId))?.auto).toEqual({
          modelProfile: 'model-b',
          reasoning: { mode: 'fixed', level: 'high' },
        });
        const entry = await repo.addSessionEntry(auto.session.sessionId, {
          intent: 'next',
          text: 'What is a run?',
          state: 'started',
          runId: 'run_1',
          auto: { template: 'single', source: 'model' },
        });
        expect(entry.ok && entry.session.entries[0]?.auto).toEqual({
          template: 'single',
          source: 'model',
        });
        const team = await repo.createSession({
          projectId: 'default',
          title: 'With a team',
          corralId: 'corral_x',
        });
        expect(team.ok && team.session).toMatchObject({ corralId: 'corral_x', auto: null });
      });

      it('a meeting keeps its participants and rounds; a work session never becomes one', async () => {
        const repo = makeRepository();
        const config = {
          version: 1 as const,
          participants: [
            { participantId: 'a', name: 'A', prompt: 'One view.', modelProfile: 'model-a' },
            { participantId: 'b', name: 'B', prompt: 'Another view.', modelProfile: 'model-b' },
          ],
          secretary: { modelProfile: 'model-a' },
        };
        const made = await repo.createSession({
          projectId: 'default',
          title: 'Meet',
          meeting: config,
        });
        if (!made.ok) throw new Error(made.message);
        expect(made.session.meeting).toEqual({ config, rounds: [], queued: null });
        const round = {
          roundId: 'round_1',
          commandId: 'c1',
          kind: 'all' as const,
          message: 'Hello',
          basedOnRoundId: null,
          rebuttalNo: null,
          participantIds: ['a', 'b'],
          answers: [
            { participantId: 'a', runId: 'run_1', state: 'started' as const, detail: null },
            { participantId: 'b', runId: null, state: 'refused' as const, detail: 'no model' },
          ],
          createdAt: '2026-10-23T00:00:00.000Z',
          stoppedAt: null,
        };
        const meeting = { config, rounds: [round], queued: null };
        const saved = await repo.updateSession(made.session.sessionId, {
          meeting,
          expectedRevision: 1,
        });
        expect(saved.ok).toBe(true);
        expect((await repo.getSession(made.session.sessionId))?.meeting).toEqual(meeting);
        expect(
          await repo.updateSession(made.session.sessionId, { meeting, expectedRevision: 1 }),
        ).toMatchObject({ ok: false, error: 'revision_conflict' });
        expect(
          await repo.addSessionEntry(made.session.sessionId, {
            intent: 'next',
            text: 'x',
            state: 'started',
          }),
        ).toMatchObject({ ok: false, error: 'invalid' });
        const work = await repo.createSession({ projectId: 'default', title: 'Work' });
        if (!work.ok) throw new Error(work.message);
        expect(work.session.meeting).toBeUndefined();
        expect(
          await repo.updateSession(work.session.sessionId, { meeting, expectedRevision: 1 }),
        ).toMatchObject({ ok: false, error: 'invalid' });
        expect(
          await repo.createSession({
            projectId: 'default',
            title: 'Bad',
            meeting: { ...config, participants: [config.participants[0]!] },
          }),
        ).toMatchObject({ ok: false, error: 'invalid' });
      });

      it('a stale revision or a malformed auto choice saves nothing', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({ projectId: 'default', title: 'S' });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        await repo.updateSession(id, { auto: { modelProfile: 'model-a' }, expectedRevision: 1 });
        expect(
          await repo.updateSession(id, { auto: { modelProfile: 'model-b' }, expectedRevision: 1 }),
        ).toMatchObject({ ok: false, error: 'revision_conflict' });
        for (const bad of [
          { modelProfile: '' },
          { modelProfile: 'model-a', reasoning: { mode: 'fixed', level: 'huge' } },
          { modelProfile: 'model-a', tools: ['shell'] },
        ]) {
          expect(
            await repo.updateSession(id, { auto: bad as never, expectedRevision: 2 }),
          ).toMatchObject({ ok: false, error: 'invalid' });
        }
        expect((await repo.getSession(id))?.auto).toEqual({ modelProfile: 'model-a' });
      });

      it('a work session keeps trimmed completion criteria under its revision', async () => {
        const repo = makeRepository();
        const plain = await repo.createSession({ projectId: 'default', title: 'Plain' });
        if (!plain.ok) throw new Error(plain.message);
        expect(plain.session.criteria).toEqual([]);
        const created = await repo.createSession({
          projectId: 'default',
          title: 'Report',
          criteria: ['  The report names its sources ', 'Tables have units'],
        });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        expect(created.session.criteria).toEqual([
          'The report names its sources',
          'Tables have units',
        ]);
        expect((await repo.getSession(id))?.criteria).toEqual([
          'The report names its sources',
          'Tables have units',
        ]);
        const changed = await repo.updateSession(id, {
          criteria: ['Only one line'],
          expectedRevision: 1,
        });
        expect(changed).toMatchObject({ ok: true, session: { revision: 2 } });
        expect(
          await repo.updateSession(id, { criteria: ['Stale'], expectedRevision: 1 }),
        ).toMatchObject({ ok: false, error: 'revision_conflict' });
        expect((await repo.getSession(id))?.criteria).toEqual(['Only one line']);
        const cleared = await repo.updateSession(id, { criteria: [], expectedRevision: 2 });
        expect(cleared.ok && cleared.session.criteria).toEqual([]);
        const renamed = await repo.updateSession(id, { title: 'Renamed', expectedRevision: 3 });
        expect(renamed.ok && renamed.session.criteria).toEqual([]);
      });

      it('criteria outside 0 to 20 lines of 1 to 200 characters save nothing', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({
          projectId: 'default',
          title: 'S',
          criteria: ['Keep me'],
        });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        const bad = [
          Array.from({ length: 21 }, (_, i) => `Line ${i + 1}`),
          ['First', ''],
          ['First', '   '],
          ['x'.repeat(201)],
        ];
        for (const criteria of bad) {
          expect(await repo.updateSession(id, { criteria, expectedRevision: 1 })).toMatchObject({
            ok: false,
            error: 'invalid',
          });
          expect(
            await repo.createSession({ projectId: 'default', title: 'Bad', criteria }),
          ).toMatchObject({ ok: false, error: 'invalid' });
        }
        expect(await repo.getSession(id)).toMatchObject({ revision: 1, criteria: ['Keep me'] });
        const edge = await repo.updateSession(id, {
          criteria: [...Array.from({ length: 19 }, (_, i) => `Line ${i + 1}`), 'y'.repeat(200)],
          expectedRevision: 1,
        });
        expect(edge.ok && edge.session.criteria).toHaveLength(20);
      });

      it('a meeting has no completion criteria', async () => {
        const repo = makeRepository();
        const meeting = {
          version: 1 as const,
          participants: [
            { participantId: 'a', name: 'A', prompt: 'One view.', modelProfile: 'model-a' },
            { participantId: 'b', name: 'B', prompt: 'Another view.', modelProfile: 'model-b' },
          ],
          secretary: { modelProfile: 'model-a' },
        };
        expect(
          await repo.createSession({
            projectId: 'default',
            title: 'Meet',
            meeting,
            criteria: ['Agree on scope'],
          }),
        ).toMatchObject({ ok: false, error: 'invalid' });
        const made = await repo.createSession({ projectId: 'default', title: 'Meet', meeting });
        if (!made.ok) throw new Error(made.message);
        expect(
          await repo.updateSession(made.session.sessionId, {
            criteria: ['Agree on scope'],
            expectedRevision: 1,
          }),
        ).toMatchObject({ ok: false, error: 'invalid' });
        expect(await repo.getSession(made.session.sessionId)).toMatchObject({
          revision: 1,
          criteria: [],
        });
      });

      it('an auto session saves provider default and retains the actual reasoning of completed entries', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({ projectId: 'default', title: 'S' });
        if (!created.ok) throw new Error(created.message);
        const saved = await repo.updateSession(created.session.sessionId, {
          auto: { modelProfile: 'model-a', reasoning: { mode: 'provider_default' } },
          expectedRevision: 1,
        });
        expect(saved.ok && saved.session.auto).toEqual({
          modelProfile: 'model-a',
          reasoning: { mode: 'provider_default' },
        });
        const request = {
          commandId: 'cmd_record_once',
          taskScope: 'review_only' as const,
          attachments: [createTextAttachment('notes.txt', 'text/plain', 'Private source')],
          intent: 'next' as const,
          text: 'Hi',
          state: 'started' as const,
          auto: {
            template: 'single' as const,
            source: 'model' as const,
            reasoning: 'low' as const,
          },
        };
        const entry = await repo.addSessionEntry(created.session.sessionId, request);
        const duplicate = await repo.addSessionEntry(created.session.sessionId, request);
        expect(duplicate.ok && duplicate.session.entries).toHaveLength(1);
        expect(duplicate.ok && duplicate.session.entries[0]?.attachments).toEqual(
          request.attachments,
        );
        expect(
          await repo.addSessionEntry(created.session.sessionId, { ...request, text: 'Changed' }),
        ).toMatchObject({ ok: false });
        expect(entry.ok && entry.session.entries[0]?.auto).toEqual({
          template: 'single',
          source: 'model',
          reasoning: 'low',
        });
      });

      it('a queued text snapshot keeps its source through duplicate acceptance and start', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({
          projectId: 'default',
          title: 'Captured context',
        });
        if (!created.ok) throw new Error(created.message);
        const attachment = {
          ...createTextAttachment('check.txt', 'text/plain', 'fixture check output'),
          provenance: {
            kind: 'check' as const,
            hostId: 'host',
            projectId: 'default',
            sessionId: created.session.sessionId,
            verificationId: 'verify_fixture',
            commandId: 'check_fixture',
            tree: 'a'.repeat(40),
          },
        };
        const request = {
          commandId: 'cmd_queue_snapshot',
          intent: 'queue' as const,
          text: 'Use this captured output',
          state: 'queued' as const,
          attachments: [attachment],
        };
        const saved = await repo.addSessionEntry(created.session.sessionId, request);
        expect(saved.ok).toBe(true);
        if (!saved.ok) throw new Error(saved.message);
        const entry = saved.session.entries[0];
        if (!entry) throw new Error('queued entry missing');
        expect(entry.attachments).toEqual([attachment]);
        expect((await repo.addSessionEntry(created.session.sessionId, request)).ok).toBe(true);
        expect((await repo.getSession(created.session.sessionId))?.entries).toHaveLength(1);
        const next = await repo.updateSessionEntry(created.session.sessionId, entry.entryId, {
          state: 'started',
          runId: 'run_fixture',
        });
        expect(next.ok && next.session.entries[0]?.attachments).toEqual([attachment]);
        expect(
          await repo.addSessionEntry(created.session.sessionId, {
            ...request,
            attachments: [
              { ...attachment, provenance: { ...attachment.provenance, tree: 'b'.repeat(40) } },
            ],
          }),
        ).toMatchObject({ ok: false });
        for (const intent of ['steer', 'explain'] as const)
          expect(
            await repo.addSessionEntry(created.session.sessionId, {
              ...request,
              commandId: `cmd_${intent}`,
              intent,
            }),
          ).toMatchObject({ ok: false });
      });

      it('a queued request keeps its images and references; a join, an interrupt or a question cannot', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({ projectId: 'default', title: 'Queued images' });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        const image = {
          kind: 'image_attachment' as const,
          imageId: 'image_fixture',
          name: 'image.png',
          mime: 'image/png' as const,
          bytes: 1,
          sha256: 'a'.repeat(64),
          width: 1,
          height: 1,
        };
        const references = [
          { kind: 'file' as const, path: 'src/a.ts', lines: { start: 2, end: 4 } },
          { kind: 'role' as const, roleId: 'writer' },
        ];
        const request = {
          commandId: 'cmd_queue_image',
          intent: 'queue' as const,
          text: 'Look at this @src/a.ts:L2-L4',
          state: 'queued' as const,
          images: [image],
          references,
        };
        const saved = await repo.addSessionEntry(id, request);
        if (!saved.ok) throw new Error(saved.message);
        expect(saved.session.entries[0]).toMatchObject({ images: [image], references });
        expect((await repo.getSession(id))?.entries[0]).toMatchObject({
          images: [image],
          references,
        });
        // The same command with other images or references is another request.
        expect(await repo.addSessionEntry(id, request)).toMatchObject({ ok: true });
        expect(
          await repo.addSessionEntry(id, { ...request, references: references.slice(0, 1) }),
        ).toMatchObject({ ok: false, error: 'invalid' });
        expect(await repo.addSessionEntry(id, { ...request, images: [] })).toMatchObject({
          ok: false,
          error: 'invalid',
        });
        // A new request keeps its references too.
        const next = await repo.addSessionEntry(id, {
          ...request,
          commandId: 'cmd_next_image',
          intent: 'next',
          state: 'started',
          runId: 'run_fixture',
        });
        expect(next.ok && next.session.entries[1]).toMatchObject({ images: [image], references });
        for (const intent of ['steer', 'explain'] as const) {
          expect(
            await repo.addSessionEntry(id, {
              commandId: `cmd_${intent}_image`,
              intent,
              text: 'Look',
              state: 'sent',
              images: [image],
            }),
          ).toMatchObject({ ok: false, error: 'invalid' });
          expect(
            await repo.addSessionEntry(id, {
              commandId: `cmd_${intent}_reference`,
              intent,
              text: 'Look',
              state: 'sent',
              references,
            }),
          ).toMatchObject({ ok: false, error: 'invalid' });
        }
        const refused = [
          { images: [{ ...image, sha256: 'not a hash' }] },
          { images: [image, image] },
          { references: [{ kind: 'file', path: '../outside' }] },
          { references: [{ kind: 'nothing', path: 'x' }] },
          // Attachments ride in their own fields, never as references, even when the start
          // list they would make is valid.
          { references: [image] },
          { images: undefined, references: [image] },
          {
            images: undefined,
            references: [createTextAttachment('notes.txt', 'text/plain', 'a note')],
          },
          // A start takes 20 references in all, attachments and images included.
          {
            references: Array.from({ length: 20 }, (_, n) => ({
              kind: 'file' as const,
              path: `f${n}.ts`,
            })),
            images: [image],
          },
        ];
        for (const [n, change] of refused.entries())
          expect(
            await repo.addSessionEntry(id, {
              ...request,
              commandId: `cmd_bad_${n}`,
              ...(change as object),
            }),
          ).toMatchObject({ ok: false, error: 'invalid' });
        expect((await repo.getSession(id))?.entries).toHaveLength(2);
      });

      it('a queued auto request keeps its routing explanation and reasoning when started', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({ projectId: 'default', title: 'Auto queue' });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        const queued = await repo.addSessionEntry(id, {
          commandId: 'queue_with_work_style',
          harness: { profileId: 'trusted_tools', revision: 3 },
          intent: 'queue',
          text: 'Write a reply',
          state: 'queued',
        });
        if (!queued.ok) throw new Error(queued.message);
        expect((await repo.getSession(id))?.entries[0]?.harness).toEqual({
          profileId: 'trusted_tools',
          revision: 3,
        });
        expect(
          await repo.addSessionEntry(id, {
            commandId: 'queue_with_work_style',
            intent: 'queue',
            text: 'Write a reply',
            state: 'queued',
            harness: { profileId: 'trusted_tools', revision: 4 },
          }),
        ).toMatchObject({ ok: false, error: 'invalid' });
        const auto = {
          harness: { profileId: 'trusted_tools', revision: 3 },
          template: 'single' as const,
          source: 'model' as const,
          reason: 'A short question',
          modelProfile: 'model-a',
          requestedReasoning: { mode: 'route' as const },
          reasoning: 'medium' as const,
          reasoningSource: 'fallback' as const,
        };
        const updated = await repo.updateSessionEntry(
          id,
          queued.session.entries[0]?.entryId ?? '',
          {
            state: 'started',
            runId: 'run_auto_queue',
            auto,
          },
        );
        expect(updated.ok && updated.session.entries[0]?.auto).toEqual(auto);
        expect((await repo.getSession(id))?.entries[0]?.auto).toEqual(auto);
      });

      it('saves the session advisor, off by default, and refuses a malformed one', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({ projectId: 'default', title: 'Watched chat' });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        expect(created.session.advisor).toBeNull();
        expect((await repo.getSession(id))?.advisor).toBeNull();
        const on = await repo.updateSession(id, {
          advisor: { modelProfile: 'model-b' },
          expectedRevision: 1,
        });
        expect(on).toMatchObject({ ok: true, session: { advisor: { modelProfile: 'model-b' } } });
        expect((await repo.getSession(id))?.advisor).toEqual({ modelProfile: 'model-b' });
        // Another change leaves it as it is.
        await repo.updateSession(id, { title: 'Renamed', expectedRevision: 2 });
        expect((await repo.getSession(id))?.advisor).toEqual({ modelProfile: 'model-b' });
        expect(await repo.updateSession(id, { advisor: null, expectedRevision: 2 })).toMatchObject({
          ok: false,
          error: 'revision_conflict',
        });
        for (const advisor of [
          { modelProfile: '' },
          { modelProfile: 'model-b', interval: 2 },
          { model: 'model-b' },
          'model-b',
        ])
          expect(
            await repo.updateSession(id, {
              advisor: advisor as unknown as { modelProfile: string },
              expectedRevision: 3,
            }),
          ).toMatchObject({ ok: false, error: 'invalid' });
        expect((await repo.getSession(id))?.advisor).toEqual({ modelProfile: 'model-b' });
        const off = await repo.updateSession(id, { advisor: null, expectedRevision: 3 });
        expect(off).toMatchObject({ ok: true, session: { advisor: null, revision: 4 } });
        expect((await repo.getSession(id))?.advisor).toBeNull();
      });

      it('saves autoStart, true by default, and a queued start snapshot and carried source', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({ projectId: 'default', title: 'Server queue' });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        expect(created.session.autoStart).toBe(true);
        expect((await repo.getSession(id))?.autoStart).toBe(true);
        const off = await repo.updateSession(id, { autoStart: false, expectedRevision: 1 });
        expect(off).toMatchObject({ ok: true, session: { autoStart: false, revision: 2 } });
        expect((await repo.getSession(id))?.autoStart).toBe(false);
        expect(
          await repo.updateSession(id, { autoStart: true, expectedRevision: 1 }),
        ).toMatchObject({ ok: false, error: 'revision_conflict' });
        const start = {
          choice: { modelProfile: 'model-a' },
          mode: 'mock' as const,
          team: 'none' as const,
          permissionMode: 'ask' as const,
        };
        const queued = await repo.addSessionEntry(id, {
          intent: 'queue',
          text: 'Start me later',
          state: 'queued',
          permissionMode: 'ask',
          start,
          carriedFrom: 'directive_original',
        });
        if (!queued.ok) throw new Error(queued.message);
        expect((await repo.getSession(id))?.entries[0]).toMatchObject({
          start,
          carriedFrom: 'directive_original',
        });
        const plain = await repo.addSessionEntry(id, {
          intent: 'queue',
          text: 'No snapshot',
          state: 'queued',
        });
        if (!plain.ok) throw new Error(plain.message);
        const stored = (await repo.getSession(id))?.entries[1];
        expect(stored && 'start' in stored).toBe(false);
        expect(stored && 'carriedFrom' in stored).toBe(false);
        for (const refused of [
          { intent: 'queue' as const, start: { ...start, mode: 'later' } },
          { intent: 'queue' as const, start: { ...start, extra: true } },
          // Only new and queued requests carry a start snapshot.
          { intent: 'steer' as const, start, permissionMode: 'ask' as const },
          { intent: 'explain' as const, start, permissionMode: 'ask' as const },
          { intent: 'next' as const, start, permissionMode: 'auto' as const },
          { intent: 'next' as const, start },
          { intent: 'next' as const, carriedFrom: 'directive_original' },
          // The snapshot's permission mode is the request's: both absent, or the same.
          { intent: 'queue' as const, start },
          { intent: 'queue' as const, start, permissionMode: 'auto' as const },
          {
            intent: 'queue' as const,
            start: { ...start, permissionMode: undefined },
            permissionMode: 'ask' as const,
          },
        ])
          expect(
            await repo.addSessionEntry(id, {
              text: 'Refused',
              state: 'queued',
              ...(refused as object),
            } as Parameters<CorralRepository['addSessionEntry']>[1]),
          ).toMatchObject({ ok: false, error: 'invalid' });
        // Without a permission mode, only the intent rule can refuse these.
        const bare = { choice: { modelProfile: 'model-a' }, mode: 'mock' as const };
        for (const intent of ['steer', 'explain'] as const)
          expect(
            await repo.addSessionEntry(id, {
              intent,
              text: 'Refused',
              state: 'queued',
              start: bare,
            }),
          ).toEqual({
            ok: false,
            error: 'invalid',
            message: 'a start request requires a valid new or queued request',
          });
        expect((await repo.getSession(id))?.entries).toHaveLength(2);
        // A new request keeps the snapshot it started with, so a carried request can copy it.
        const sent = await repo.addSessionEntry(id, {
          intent: 'next',
          text: 'Started by the screen',
          state: 'started',
          runId: 'run_sent',
          permissionMode: 'ask',
          start,
        });
        if (!sent.ok) throw new Error(sent.message);
        expect((await repo.getSession(id))?.entries[2]).toMatchObject({
          intent: 'next',
          state: 'started',
          start,
        });
      });

      it('a resent queued command keeps its start and carried source, and refuses others', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({ projectId: 'default', title: 'Resend' });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        const start = { choice: { modelProfile: 'model-a' }, mode: 'mock' as const };
        const entry = {
          commandId: 'queue_resent',
          intent: 'queue' as const,
          text: 'Once',
          state: 'queued' as const,
          start,
          carriedFrom: 'directive_one',
        };
        const first = await repo.addSessionEntry(id, entry);
        if (!first.ok) throw new Error(first.message);
        const again = await repo.addSessionEntry(id, clone(entry));
        expect(again).toMatchObject({ ok: true });
        expect(again.ok && again.session.entries).toEqual(first.session.entries);
        for (const changed of [
          { ...entry, start: { ...start, choice: { modelProfile: 'model-b' } } },
          { ...entry, start: { ...start, team: 'auto' as const } },
          { ...entry, carriedFrom: 'directive_two' },
          (({ start: _start, ...rest }) => rest)(entry),
          (({ carriedFrom: _from, ...rest }) => rest)(entry),
        ])
          expect(await repo.addSessionEntry(id, changed)).toMatchObject({
            ok: false,
            error: 'invalid',
          });
        expect((await repo.getSession(id))?.entries).toHaveLength(1);
      });

      it('records one carried request per directive, however often it is carried', async () => {
        const repo = makeRepository();
        const created = await repo.createSession({ projectId: 'default', title: 'Carry' });
        if (!created.ok) throw new Error(created.message);
        const id = created.session.sessionId;
        const carried = {
          intent: 'queue' as const,
          text: 'Read this after all.',
          state: 'queued' as const,
          start: { choice: { modelProfile: 'model-a' }, mode: 'mock' as const },
          carriedFrom: 'directive_unread',
        };
        const first = await repo.addSessionEntry(id, carried);
        if (!first.ok) throw new Error(first.message);
        const again = await repo.addSessionEntry(id, clone(carried));
        expect(again).toMatchObject({ ok: true });
        expect(again.ok && again.session.entries).toEqual(first.session.entries);
        const other = await repo.addSessionEntry(id, { ...carried, carriedFrom: 'directive_next' });
        expect(other.ok && other.session.entries.map((e) => e.carriedFrom)).toEqual([
          'directive_unread',
          'directive_next',
        ]);
      });
    });
  });
}
