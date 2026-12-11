export interface SessionConfigSelectOption {
  readonly value: string;
  readonly name: string;
  readonly description?: string | null | undefined;
}

export interface SessionConfigSelectGroup {
  readonly group?: string;
  readonly name?: string;
  readonly options: ReadonlyArray<SessionConfigSelectOption>;
}

export type SessionConfigSelectOptions = ReadonlyArray<
  SessionConfigSelectOption | SessionConfigSelectGroup
>;

interface SessionConfigOptionBase {
  readonly id: string;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly category?: string | null | undefined;
}

export type SessionConfigOption =
  | (SessionConfigOptionBase & {
      readonly type: 'select';
      readonly currentValue: string;
      readonly options: SessionConfigSelectOptions;
    })
  | (SessionConfigOptionBase & { readonly type: 'boolean'; readonly currentValue: boolean });

export type ElicitationContentValue = string | number | boolean | ReadonlyArray<string>;

export type CreateElicitationResponse =
  | { readonly action: 'accept'; readonly content: Record<string, ElicitationContentValue> }
  | { readonly action: 'decline' | 'cancel' };
