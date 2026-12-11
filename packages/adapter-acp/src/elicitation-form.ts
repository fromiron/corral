import type { UserAnswers, UserInputRequest } from '@corral/contracts';
import type * as EffectAcpSchema from './acp-schema.ts';
import { unknownRecord } from './client-policy.ts';

export interface ElicitationQuestion {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly description: string;
    readonly value?: string;
  }>;
  readonly multiSelect?: boolean;
  readonly minSelections?: number;
  readonly allowCustomAnswer?: boolean;
  readonly required?: boolean;
}

export type ElicitationAnswers = Readonly<Record<string, unknown>>;

type Field =
  | { readonly kind: 'text'; readonly allowsEmpty: boolean }
  | { readonly kind: 'number'; readonly integer: boolean }
  | { readonly kind: 'boolean' }
  | { readonly kind: 'choice'; readonly values: ReadonlySet<string> }
  | {
      readonly kind: 'multiChoice';
      readonly values: ReadonlySet<string>;
      readonly minItems: number;
      readonly maxItems: number;
    };

type Option = ElicitationQuestion['options'][number];

export interface ElicitationQuestionForm {
  readonly questions: ReadonlyArray<ElicitationQuestion>;
  readonly respond: (answers: ElicitationAnswers) => EffectAcpSchema.CreateElicitationResponse;
}

export interface ElicitationForm {
  readonly questions: ReadonlyArray<ElicitationQuestion>;

  readonly content: (
    answers: ElicitationAnswers,
  ) => Record<string, EffectAcpSchema.ElicitationContentValue> | undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function choiceOptions(
  entries: unknown,
  toOption: (entry: unknown) => Option | undefined,
): Option[] | undefined {
  if (!Array.isArray(entries) || entries.length === 0) return undefined;
  const options = entries.map(toOption);
  return options.every((option) => option !== undefined) ? distinctLabels(options) : undefined;
}

function hasDistinctLabels(options: ReadonlyArray<Option>): boolean {
  return new Set(options.map((option) => option.label)).size === options.length;
}

function quotedLabel(option: Option): Option {
  const label = JSON.stringify(option.value);
  const description = option.description === option.label ? label : option.description;
  return { ...option, label, description };
}

function distinctLabels(options: Option[]): Option[] {
  if (hasDistinctLabels(options)) return options;
  const counts = new Map<string, number>();
  for (const { label } of options) counts.set(label, (counts.get(label) ?? 0) + 1);
  const relabeled = options.map((option) =>
    counts.get(option.label) === 1 ? option : quotedLabel(option),
  );
  return hasDistinctLabels(relabeled) ? relabeled : options.map(quotedLabel);
}

function enumOptions(entries: unknown): Option[] | undefined {
  if (
    !Array.isArray(entries) ||
    entries.length === 0 ||
    !entries.every((value): value is string => typeof value === 'string')
  )
    return undefined;
  const counts = new Map<string, number>();
  for (const value of entries) counts.set(value.trim(), (counts.get(value.trim()) ?? 0) + 1);
  const options = entries.map((value) => {
    const plain = value.trim();
    const label = plain !== '' && counts.get(plain) === 1 ? plain : JSON.stringify(value);
    return { label, description: label, value };
  });

  return new Set(options.map((option) => option.label)).size === options.length
    ? options
    : options.map((option) => {
        const label = JSON.stringify(option.value);
        return { ...option, label, description: label };
      });
}

function titledOption(entry: unknown): Option | undefined {
  const option = unknownRecord(entry);
  if (typeof option?.const !== 'string') return undefined;
  const label = text(option.title) ?? text(option.const) ?? JSON.stringify(option.const);
  return { label, description: text(option.description) ?? label, value: option.const };
}

function parseField(
  property: Readonly<Record<string, unknown>>,
): { readonly field: Field; readonly options: Option[] } | undefined {
  switch (property.type) {
    case 'string': {
      if ((property.enum ?? property.oneOf ?? undefined) === undefined) {
        const allowsEmpty = !(typeof property.minLength === 'number' && property.minLength > 0);
        return { field: { kind: 'text', allowsEmpty }, options: [] };
      }
      const options = Array.isArray(property.oneOf)
        ? choiceOptions(property.oneOf, titledOption)
        : enumOptions(property.enum);
      return options === undefined
        ? undefined
        : {
            field: { kind: 'choice', values: new Set(options.map(optionValue)) },
            options,
          };
    }
    case 'array': {
      const items = unknownRecord(property.items);
      const options =
        items?.type === 'string'
          ? enumOptions(items.enum)
          : items !== undefined && items.type === undefined
            ? choiceOptions(items.anyOf, titledOption)
            : undefined;
      if (options === undefined) return undefined;

      const values = new Set(options.map(optionValue));
      const minItems = typeof property.minItems === 'number' ? property.minItems : 0;
      const maxItems = typeof property.maxItems === 'number' ? property.maxItems : Infinity;

      if (maxItems === 0 || minItems > maxItems || minItems > values.size) return undefined;
      return { field: { kind: 'multiChoice', values, minItems, maxItems }, options };
    }
    case 'boolean':
      return {
        field: { kind: 'boolean' },
        options: [
          { label: 'true', description: 'Yes', value: 'true' },
          { label: 'false', description: 'No', value: 'false' },
        ],
      };
    case 'number':
    case 'integer':
      return { field: { kind: 'number', integer: property.type === 'integer' }, options: [] };
    default:
      return undefined;
  }
}

function optionValue(option: Option): string {
  return option.value ?? option.label;
}

function typedAnswer(
  field: Field,
  answer: unknown,
): EffectAcpSchema.ElicitationContentValue | undefined {
  switch (field.kind) {
    case 'text':
      return typeof answer === 'string' && (answer !== '' || field.allowsEmpty)
        ? answer
        : undefined;
    case 'boolean':
      if (typeof answer === 'boolean') return answer;
      return answer === 'true' ? true : answer === 'false' ? false : undefined;
    case 'number': {
      const parsed =
        typeof answer === 'number'
          ? answer
          : typeof answer === 'string' && answer.trim().length > 0
            ? Number(answer.trim())
            : Number.NaN;
      if (!Number.isFinite(parsed)) return undefined;
      return field.integer && !Number.isInteger(parsed) ? undefined : parsed;
    }
    case 'choice':
      return typeof answer === 'string' && field.values.has(answer) ? answer : undefined;
    case 'multiChoice': {
      if (!Array.isArray(answer)) return undefined;
      const selected = [
        ...new Set(
          answer.filter(
            (entry): entry is string => typeof entry === 'string' && field.values.has(entry),
          ),
        ),
      ];

      if (selected.length === 0 && answer.length > 0) return undefined;
      return selected.length >= field.minItems && selected.length <= field.maxItems
        ? selected
        : undefined;
    }
  }
}

function requiredIds(schema: Readonly<Record<string, unknown>> | undefined): ReadonlySet<string> {
  return new Set(
    Array.isArray(schema?.required)
      ? schema.required.filter((key): key is string => typeof key === 'string')
      : [],
  );
}

export function withOptionalChoices(
  form: ElicitationQuestionForm,
  requestedSchema: unknown,
): ElicitationQuestionForm {
  const schema = unknownRecord(requestedSchema);
  const properties = unknownRecord(schema?.properties) ?? {};
  const required = requiredIds(schema);
  return {
    questions: form.questions.map((question) =>
      question.required === undefined &&
      question.multiSelect !== true &&
      question.options.length > 0 &&
      Object.hasOwn(properties, question.id) &&
      !required.has(question.id)
        ? { ...question, required: false }
        : question,
    ),
    respond: (answers) =>
      form.questions.some(
        (question) => required.has(question.id) && !Object.hasOwn(answers, question.id),
      )
        ? { action: 'cancel' }
        : form.respond(answers),
  };
}

export function parseElicitationForm(
  requestedSchema: unknown,
  message: string,
  { allowOther = false }: { readonly allowOther?: boolean } = {},
): ElicitationForm | undefined {
  const schema = unknownRecord(requestedSchema);
  const required = requiredIds(schema);
  const fields = new Map<string, Field>();
  const parsedFields: Array<{
    readonly id: string;
    readonly property: Readonly<Record<string, unknown>>;
    readonly options: Option[];
  }> = [];
  for (const [id, value] of Object.entries(unknownRecord(schema?.properties) ?? {})) {
    const property = unknownRecord(value);
    const parsed = property === undefined ? undefined : parseField(property);

    if (property === undefined || parsed === undefined || text(id) !== id) return undefined;
    fields.set(id, parsed.field);
    parsedFields.push({ id, property, options: parsed.options });
  }

  const companions = new Map<string, string>();
  for (const [id, field] of fields) {
    if (field.kind !== 'choice' || required.has(id)) continue;
    const companionId = [`${id}__other`, `${id}_other`].find(
      (candidate) => fields.get(candidate)?.kind === 'text' && !required.has(candidate),
    );
    if (companionId !== undefined) {
      companions.set(id, companionId);
    }
  }
  const folded = new Set(companions.values());
  const questions: ElicitationQuestion[] = [];
  for (const { id, property, options } of parsedFields) {
    if (folded.has(id)) continue;
    const field = fields.get(id);
    const kind = field?.kind;
    questions.push({
      id,
      header: text(property.title) ?? `Question ${questions.length + 1}`,
      question: text(property.description) ?? message,
      options,
      ...(kind === 'text' ||
      kind === 'number' ||
      companions.has(id) ||
      (allowOther && kind === 'choice')
        ? {}
        : { allowCustomAnswer: false }),
      ...(kind === 'multiChoice' ? { multiSelect: true } : {}),
      ...(field?.kind === 'multiChoice' && field.minItems > 1
        ? { minSelections: field.minItems }
        : {}),

      ...(field?.kind === 'multiChoice' && field.minItems > 0 && required.has(id)
        ? { required: true }
        : {}),
      ...(kind !== 'multiChoice' && !required.has(id) ? { required: false } : {}),
    });
  }
  return {
    questions,
    content: (answers) => {
      const entries: Array<[string, EffectAcpSchema.ElicitationContentValue]> = [];
      for (const [id, field] of fields) {
        if (folded.has(id)) continue;
        const answer = Object.hasOwn(answers, id) ? answers[id] : undefined;
        const typed = answer === undefined ? undefined : typedAnswer(field, answer);
        const companionId = companions.get(id);
        const companion = companionId === undefined ? undefined : fields.get(companionId);
        if (typed !== undefined) entries.push([id, typed]);
        else if (
          allowOther &&
          field.kind === 'choice' &&
          typeof answer === 'string' &&
          answer.trim() !== ''
        ) {
          entries.push([id, answer]);
        } else if (companionId !== undefined && companion !== undefined) {
          const companionAnswer = typedAnswer(companion, answer);
          if (companionAnswer !== undefined) entries.push([companionId, companionAnswer]);
        } else if (required.has(id)) return undefined;
      }

      return Object.fromEntries(entries);
    },
  };
}

const MAX_CARD_QUESTIONS = 4;
const MAX_CARD_OPTIONS = 5;

export interface ElicitationCard {
  readonly request: UserInputRequest;
  readonly respond: (answers: UserAnswers) => EffectAcpSchema.CreateElicitationResponse;
}

export function elicitationCard(
  key: string,
  requestedSchema: unknown,
  message: string,
): ElicitationCard | undefined {
  const form = parseElicitationForm(requestedSchema, message);
  if (
    form === undefined ||
    form.questions.length === 0 ||
    form.questions.length > MAX_CARD_QUESTIONS
  )
    return undefined;
  const properties = unknownRecord(unknownRecord(requestedSchema)?.properties) ?? {};
  const fallback = text(message)?.slice(0, 2000) ?? 'Question';
  const questions: UserInputRequest['questions'] = [];
  const values = new Map<string, ReadonlyMap<string, string>>();
  for (const [index, question] of form.questions.entries()) {
    const property = unknownRecord(properties[question.id]);
    const title = text(property?.title);
    const description = text(property?.description);
    const id = `q${index + 1}`;
    const head = {
      id,
      prompt: (title ?? description ?? fallback).slice(0, 2000),
      ...(title !== undefined && description !== undefined
        ? { description: description.slice(0, 4000) }
        : {}),
    };
    if (question.options.length === 0) {
      questions.push({ ...head, kind: 'text' });
      continue;
    }
    if (question.options.length < 2 || question.options.length > MAX_CARD_OPTIONS) return undefined;
    const byOption = new Map<string, string>();
    const boolean = property?.type === 'boolean';
    questions.push({
      ...head,
      kind: question.multiSelect === true ? 'multiple' : 'single',
      options: question.options.map((option, optionIndex) => {
        const optionId = `o${optionIndex + 1}`;
        byOption.set(optionId, optionValue(option));
        const label = (boolean ? option.description : option.label).slice(0, 200);
        return {
          id: optionId,
          label,
          ...(!boolean && option.description !== option.label
            ? { description: option.description.slice(0, 2000) }
            : {}),
        };
      }),
      ...(question.allowCustomAnswer === false || question.multiSelect === true
        ? {}
        : { allowFreeText: true }),
    });
    values.set(id, byOption);
  }
  return {
    request: { key, questions },
    respond: (answers) => {
      const byField: Record<string, unknown> = {};
      for (const [index, question] of form.questions.entries()) {
        const answer = answers.find((item) => item.questionId === `q${index + 1}`);
        if (answer === undefined) continue;
        const chosen = (answer.optionIds ?? []).flatMap((optionId) => {
          const value = values.get(answer.questionId)?.get(optionId);
          return value === undefined ? [] : [value];
        });
        if (question.multiSelect === true) byField[question.id] = chosen;
        else if (chosen[0] !== undefined) byField[question.id] = chosen[0];
        else if (answer.text !== undefined) byField[question.id] = answer.text;
      }
      const content = form.content(byField);
      return content === undefined ? { action: 'cancel' } : { action: 'accept', content };
    },
  };
}
