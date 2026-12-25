import type { HarnessEntryView } from '@corral/contracts';
import { BUILTIN_SKILLS } from '@corral/core';
import {
  AlignJustify,
  BookOpen,
  Boxes,
  Bug,
  CheckCheck,
  ClipboardList,
  Columns3,
  Equal,
  Eye,
  FileDiff,
  FilePen,
  FileText,
  FlaskConical,
  Gauge,
  GitBranch,
  Globe,
  History,
  LayoutGrid,
  ListChecks,
  ListFilter,
  ListTree,
  type LucideIcon,
  MessageSquare,
  Pencil,
  Pin,
  Play,
  Presentation,
  Quote,
  Route,
  ScanEye,
  Send,
  ShieldCheck,
  Sparkles,
  Split,
  Target,
  Undo2,
  UserCheck,
  Users,
  Zap,
} from '@corral/react/icons';
import { useTranslations } from 'use-intl';

const ICONS = new Map<string, LucideIcon>(
  Object.entries({
    'corral-browser-verification': Globe,
    'corral-change-report': ClipboardList,
    'corral-delegation': Users,
    'corral-evidence': Quote,
    'corral-handoff': Send,
    'corral-interactive-plan': ListFilter,
    'corral-review': ScanEye,
    'corral-review-brief': FileText,
    'corral-verification': ShieldCheck,
    'corral-visual-blocks': Presentation,
    'ask-the-record': History,
    'behavior-pin': Pin,
    'break-it': Zap,
    'change-impact': Target,
    'comment-hygiene': MessageSquare,
    'doc-writing': FileText,
    'engineering-principles': BookOpen,
    'failing-test-first': FlaskConical,
    'measure-first': Gauge,
    'pick-and-graft': Split,
    'plain-prose': AlignJustify,
    'prove-it': CheckCheck,
    'root-cause': Bug,
    'shape-first': Boxes,
    'smallest-change': Pencil,
    'trace-the-code': Route,
    'audit-design': Eye,
    'check-accessibility': UserCheck,
    'compare-action-outcomes': Equal,
    'design-workflow': ListChecks,
    'edit-copy': FilePen,
    'map-flows': GitBranch,
    'plan-structure': ListTree,
    'review-components': LayoutGrid,
    'review-motion': Play,
    'review-visuals': Columns3,
    'verify-action-recovery': Undo2,
    'verify-changes': FileDiff,
    'verify-content': Quote,
  }),
);

export const bundledSkill = (resourceHash: string, entry: string) =>
  BUILTIN_SKILLS.find((skill) => skill.resourceHash === resourceHash && skill.entry === entry);

export function useSkillDescription() {
  const t = useTranslations('BuiltinSkills');
  return (resourceHash: string, entry: string, description: string) => {
    const name = bundledSkill(resourceHash, entry)?.name;
    return name && t.has(name) ? t(name) : description;
  };
}

export function useSkillName() {
  const t = useTranslations('BuiltinSkillNames');
  return (entry: Pick<HarnessEntryView, 'resourceHash' | 'entry' | 'name'>) => {
    const name = bundledSkill(entry.resourceHash, entry.entry)?.name;
    return name && t.has(name) ? t(name) : entry.name;
  };
}

export const skillIcon = (entry: Pick<HarnessEntryView, 'resourceHash' | 'entry'>) =>
  ICONS.get(bundledSkill(entry.resourceHash, entry.entry)?.name ?? '') ?? Sparkles;
