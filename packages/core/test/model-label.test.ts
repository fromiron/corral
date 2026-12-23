import { expect, it } from 'vitest';
import { modelNameAlone, modelProfileLabel, modelShownNames } from '../src/model-label.ts';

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
