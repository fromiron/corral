export interface BuiltinSkill {
  name: string;
  description: string;
  pack: string;
  resourceHash: string;
  entry: string;
}

export { BUILTIN_SKILLS } from './generated/builtin-skills.ts';
