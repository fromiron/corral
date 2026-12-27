import { expect, it } from 'vitest';
import {
  modelNameAlone,
  modelProfileLabel,
  modelShownNames,
  newestModels,
} from '../src/model-label.ts';

const deepseek = {
  providerName: 'Deploy',
  modelId: 'deepseek-ai/deepseek-v4.1-flash-1214',
  modelName: 'deepseek-ai/deepseek-v4.1-flash-1214',
};

it('reads an owner-prefixed model ID as a name and keeps what tells two versions apart', () => {
  expect(modelProfileLabel(deepseek)).toBe('Deploy · DeepSeek V4.1 Flash 1214');
  expect(modelNameAlone({ modelId: 'zai-org/GLM-5.3-Flash' })).toBe('GLM 5.3 Flash');
  expect(modelNameAlone({ modelId: 'openai/gpt-oss-120b' })).toBe('GPT OSS 120B');
});

it('keeps the catalog name, and an ID that has no owner', () => {
  expect(modelNameAlone({ modelId: 'vendor/x-1', modelName: 'X One' })).toBe('X One');
  expect(modelNameAlone({ modelId: 'gpt-6-luna' })).toBe('gpt-6-luna');
});

it('still finds the model by the ID its name no longer shows', () => {
  expect(modelShownNames(deepseek)).toContain(deepseek.modelId);
});

it('keeps a new version ahead of cached releases without treating a preview month as a version', () => {
  const models = [
    { id: 'research-preview-04-2026', name: 'Research Preview (Apr-21-2026)' },
    { id: 'gemini-2.5-pro', releaseDate: '2025-06' },
    { id: 'gemini-3.5-flash', releaseDate: '2026-05-01' },
    { id: 'gemini-4-new' },
  ];
  expect(newestModels(models, (model) => model).map((model) => model.id)).toEqual([
    'gemini-4-new',
    'gemini-3.5-flash',
    'gemini-2.5-pro',
    'research-preview-04-2026',
  ]);
});

it('keeps the same first choice when settings regroup a catalog with missing dates', () => {
  const models = [
    { id: 'gemini-4-argon', releaseDate: '2026-10-13' },
    { id: 'gemini-4-carbon' },
    { id: 'gemini-helium', releaseDate: '2026-12-18' },
    { id: 'claude-opus-5.5', releaseDate: '2026-09-22' },
    { id: 'gpt-6-luna', releaseDate: '2026-09-22' },
    { id: 'gpt-6.3', releaseDate: '2026-12-11' },
  ];
  const choices = newestModels(models, (model) => model);
  expect(choices[0]?.id).toBe('gemini-helium');
  expect(newestModels(choices, (model) => model)).toEqual(choices);
});

it('puts a new dated snapshot ahead of the previous one while metadata catches up', () => {
  for (const [previous, next] of [
    ['deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash-1214'],
    ['mistral-large-2411', 'mistral-large-2501'],
  ] as const) {
    const models = [{ id: previous, releaseDate: '2024-11' }, { id: next }];
    expect(newestModels(models, (model) => model)[0]?.id).toBe(next);
  }
});
