import { DiagramDiffBlock } from '@corral/contracts';

const keepFullAnswer = [
  /[?？⚠❌🚨]|\b(?:warnings?|caution|important|alert|risks?|errors?|fail(?:ed|s|ing|ures?)?|limitations?|caveats?|todo|except|but|however|still)\b/iu,
  /\b(?:breaking|destructive|data loss|deletes?|erases?|overwrites?)\b|손실|삭제됩니다|덮어씁니다/iu,
  /주의|경고|중요|위험|오류|실패|한계|제한|다만|하지만|제외|유의|제약/u,
  /\b(?:blocked|pending|awaiting|remaining|remains?|incomplete|partial(?:ly)?|unfinished|unresolved|outstanding|interrupted|cancell?ed|deferred)\b/iu,
  /\b(?:unverified|untested|skipped|omitted|cannot|unable|not|never|unavailable|missing|timed out|no (?:tests?|checks?))\b|n['’]t\b/iu,
  /\b(?:may|might|could|probably|possibly|uncertain)\b|것\s*같|듯합니다|추정/iu,
  /\bexit(?:ed)?(?: with)?(?: code| status)?\s*[:=]?\s*[1-9]\d*\b/iu,
  /미실행|미수행|미확인|미완|미해결|미검증|미적용|미반영|미구현|불가|못했|못한|못하|않았|않은|않습니다|않아요|안 됩니다|안 돼요|없었|없습니다|없어요|안 했/u,
  /남았|남아|남은|일부|아직|중단|취소|건너뛰|보류|차단|실행 전|검사 전|생략|누락/u,
  /\b(?:needs?|requires?|must|approve|approval|confirm|choose|pick|decisions?|please|next steps?)\b/iu,
  /승인|(?<!불)필요|결정|선택|요청드|주세요|해야|할까요|다음 단계/u,
  /\b(?:assum\w*|temporar\w*|for now|prerequisites?|workarounds?|manual(?:ly)?|before (?:you|deploy\w*|releas\w*))\b|가정|전제|임시|수동|배포\s*전|하셔야|하세요|하십시오|바랍니다|권장/iu,
  /\b(?:env(?:ironment)? (?:var\w*|settings?)|config(?:uration)?|settings?|migrat\w*|incompatible|backwards? compatib\w*)\b|\.env\b|환경\s*변수|설정\s*(?:파일|키|값)|설정(?:을|이)?\s*(?:변경|수정|제거|삭제|바꿨)|마이그레이션|호환성/iu,
  /(?:^|[.!。！]\s+)(?:run|install|restart|rebuild|deploy|set|export|enable|disable|update|check|apply|execute)\s/imu,
];
const materialChanges = [
  /\b(?:access|permissions?|privileges?|roles?|admin(?:istrator)?s?|auth(?:entication|ori[sz]ation)?|unauthenticated|anonymous|rbac|acl|public|private|everyone|all users)\b/iu,
  /권한|관리자|접근|인증|역할|공개\s*범위|전체\s*공개|비공개|모든\s*사용자|누구나|로그인\s*없이|비로그인|익명|(?:^|\s)인가(?:\s|를|가)/u,
  /\b(?:databases?|db|schemas?|(?:primary|foreign) keys?|(?:added|renamed|removed|dropped) (?:\w+ ){0,4}(?:tables?|columns?))\b/iu,
  /데이터베이스|스키마|(?:기본|외래)\s*키|(?:테이블|컬럼|칼럼)(?:을|를|의)?\s*(?:추가|제거|삭제|이름|타입|자료형)|테이블에/u,
  /\b(?:apis?|endpoints?|contracts?|payloads?|parameters?|status codes?|(?:request|return|response|json)\s+(?:fields?|headers?|types?|formats?|body|values?|keys?|schema|structure))\b/iu,
  /엔드포인트|계약|페이로드|파라미터|매개\s*변수|상태\s*코드|(?:요청|응답|반환)\s*(?:필드|키|헤더|본문|형식|구조|타입|값|코드)/u,
  /\b(?:packages?(?!\/)|(?:dev|peer)?dependenc(?:y|ies)|librar(?:y|ies)|lockfiles?)\b|패키지|의존성|종속성|라이브러리/iu,
];
const materialChange = (text: string) => materialChanges.some((rule) => rule.test(text));

function withoutFilePaths(text: string) {
  return text.replace(/(?<![\w./\\-])(`?)[/\\]?(?:[\w.@-]+[/\\])+[\w.-]+\.\w+\b\1/gu, ' ');
}

const changedEnglish =
  /(?:fixed|changed|updated|edited|corrected|implemented|replaced|added|created|built|wrote|renamed|refactored|improved|optimi[sz]ed|moved|merged|redesigned|rewrote|adjusted|increased|decreased|reduced|raised|lowered|shortened|extended|prevented|enabled|disabled|restored|resolved|applied|patched|cleared)/;
const changedKorean =
  /(?:(?:수정|개편|변경|개선|추가|구현|적용|해결|최적화|정리|지원|교체|복구)(?:했|됐|되었)|바꿨|고쳤|만들었|옮겼|줄였|늘렸|높였|낮췄|키웠|넣었|막았)/;
const changed = new RegExp(
  String.raw`\b(?:${changedEnglish.source}|removed|deleted|now [a-z]+)\b|${changedKorean.source}|(?:삭제|제거)(?:했|됐|되었)|없앴`,
  'iu',
);
const changedInBrief = new RegExp(`${changed.source}|올렸|내렸`, 'iu');

function concreteChange(sentence: string, verb = changedInBrief) {
  if (!/\s/u.test(sentence) || !verb.test(sentence)) return false;
  const subject = sentence
    .replace(verb, '')
    .replace(/\b(?:I|we|it|that|this|all|everything|the|issue|problem|as requested)\b/giu, '')
    .replace(/(?:요청|말씀)(?:하신|한)?\s*대로|모두|전부|습니다|어요/gu, '');
  return /[\p{L}\p{N}]{2}/u.test(subject);
}

const complete = /[.!。！][”"'’)*\]]*$/u;
const block = /^(?:#|>|[-+*]\s|\d+[.)]\s|```|~~~|\||<)/u;

const changeHeading =
  /^#{1,6}\s+(?:what changed|changes?|summary|변경 ?(?:사항|내용)?|수정 ?(?:사항|내용)?|요약)$/iu;
const finished = [
  new RegExp(String.raw`^(?:also )?(?:(?:I|we) (?:also )?)?${changedEnglish.source}\b`, 'iu'),
  /^(?!now\b)[\p{L}\p{N} -]+ now [a-z]+\b/iu,
  /^(?:[\w-]+ ){0,5}tests? (?:covers? |passed[.!]$)/iu,
  new RegExp(`${changedKorean.source}(?:습니다|어요|다)[.!。！]$`, 'u'),
];
const instruction =
  /[,:;`|<>_]|\b(?:you|your|run|deploy|install|restart|rebuild|so|then|before|after|once|when|if|until|unless)\b|하면|배포|다음에|전에|뒤에|후에/iu;

function countFinishedSentences(text: string, sentences: Intl.Segmenter) {
  let count = 0;
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || changeHeading.test(trimmed)) continue;
    const words = trimmed.replace(/^(?:[-+*]|\d+[.)])\s+/u, '');
    for (const { segment } of sentences.segment(words)) {
      const sentence = segment.trim();
      if (
        !complete.test(sentence) ||
        instruction.test(withoutFilePaths(sentence)) ||
        !finished.some((rule) => rule.test(sentence))
      )
        return null;
      count++;
    }
  }
  return count;
}

function proseBeforeFinalDiagram(text: string) {
  const fence = /^(```|~~~)corral-visual\r?\n/mu.exec(text);
  if (!fence?.[1] || !text.endsWith(`\n${fence[1]}`)) return null;
  const body = text.slice(fence.index + fence[0].length, -fence[1].length);
  try {
    const parsed = DiagramDiffBlock.safeParse(JSON.parse(body));
    if (!parsed.success) return null;
    const { view, provenance, fileBindings, nodes } = parsed.data;
    if (
      !view ||
      provenance.kind !== 'agent_summary' ||
      !fileBindings.some(({ line, nodeId }) => line && nodes.some((node) => node.nodeId === nodeId))
    )
      return null;
    return text.slice(0, fence.index).trimEnd();
  } catch {
    return null;
  }
}

function briefOpening(text: string) {
  const [first = '', ...rest] = text
    .replace(/^#{1,4}\s+(?:changes?|summary|what changed|변경 사항|변경 내용|요약)\s*\r?\n/iu, '')
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/^(?:[-+*]|\d+[.)])\s+/u, ''));
  const [next, afterBreak] = rest;
  let second = next || (afterBreak && concreteChange(afterBreak) ? afterBreak : null);
  for (const line of rest) {
    if (block.test(line)) break;
    if (complete.test(line) && materialChange(withoutFilePaths(line)) && concreteChange(line)) {
      second = line;
      break;
    }
  }
  return second && complete.test(first) && complete.test(second) && !block.test(second)
    ? `${first} ${second}`
    : first;
}

function withoutResolvedIssues(source: string) {
  return source
    .replace(
      /\b(fixed|resolved|corrected|prevented)\b([^.!?\n]{0,100})\b(?:errors?|failures?)\b/giu,
      '$1$2',
    )
    .replace(/(?:오류|실패)(?:를|를? (?:현상|문제)을?)?\s*(?=수정|해결|고쳤|막았)/gu, '')
    .replace(/(?:부과되|붙|청구되|차감되|발생하|중복되|잘리|겹치)지 않습니다(?=[.!。])/gu, '');
}

export function editSummary(text: string, surface: 'chat' | 'brief' = 'chat'): string | null {
  return editPreview(text, surface)?.text ?? null;
}

export function editPreview(text: string, surface: 'chat' | 'brief' = 'chat') {
  const source = text.trim();
  if (!source || source.length > 16384 || typeof Intl.Segmenter !== 'function') return null;
  const prose = (source.includes('corral-visual') && proseBeforeFinalDiagram(source)) || source;
  const classification = withoutFilePaths(prose);
  const caution = surface === 'brief' ? withoutResolvedIssues(classification) : classification;
  if (keepFullAnswer.some((rule) => rule.test(caution))) return null;
  if (surface === 'chat' && materialChange(classification)) return null;
  const first = surface === 'brief' ? briefOpening(prose) : (prose.split(/\r?\n/u, 1)[0] ?? '');
  if (block.test(first)) return null;
  let excerpt = '';
  let count = 0;
  const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  for (const { segment } of sentences.segment(first)) {
    if (!count && !concreteChange(segment.trim(), surface === 'brief' ? changedInBrief : changed))
      return null;
    if (excerpt.length + segment.trimEnd().length > 260) break;
    excerpt += segment;
    count++;
    if (surface === 'chat' || count === 2) break;
  }
  const summary = excerpt.trim();
  if (!summary || !complete.test(summary)) return null;
  if (surface === 'brief') return { text: summary, hiddenSentences: 0 };
  const hiddenSentences = countFinishedSentences(prose.slice(excerpt.length), sentences);
  if (hiddenSentences !== null) return { text: summary, hiddenSentences };
  if (
    prose.length <= 260 &&
    complete.test(prose) &&
    prose.split(/\r?\n/u).every((line) => !block.test(line.trim())) &&
    [...sentences.segment(prose)].filter(({ segment }) => segment.trim()).length <= 2
  )
    return { text: prose, hiddenSentences: 0 };
  return null;
}

export function hasVisualChanges(files: readonly { path: string }[]) {
  return files.some(
    ({ path }) =>
      /\.(?:[jt]sx|vue|svelte|astro|html?|css|less|s[ac]ss|stories\.[cm]?[jt]s)$/i.test(path) ||
      /\.(?:svg|png|jpe?g|webp|gif|avif|ico|bmp)$/i.test(path) ||
      /(?:^|\/)(?:components?|pages|screens|views|styles|templates|ui)\//i.test(path),
  );
}
