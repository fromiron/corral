import { expect, it } from 'vitest';
import { editPreview, editSummary, hasVisualChanges } from '../src/edit-summary.ts';

it.each([
  'public/img.png',
  'assets/photo.jpg',
  'assets/photo.JPEG',
  'assets/banner.webp',
  'assets/loader.gif',
  'assets/background.avif',
  'favicon.ico',
  'assets/icon.bmp',
  'styles/site.css',
  'index.html',
])('detects a visual change when only %s changes', (path) => {
  expect(hasVisualChanges([{ path }])).toBe(true);
});

it('ignores non-visual code and documentation changes', () => {
  expect(hasVisualChanges([{ path: 'src/math.ts' }, { path: 'README.md' }])).toBe(false);
});

const opening = '장바구니 목록을 개선했습니다.';
const detail = '상품 간격을 늘렸습니다.';

function diagram(path = 'src/cart/list.ts', label = '목록') {
  return [
    '~~~corral-visual',
    JSON.stringify({
      kind: 'diagram_diff',
      title: '장바구니',
      provenance: { kind: 'agent_summary' },
      view: 'flow',
      nodes: [{ nodeId: 'list', label, change: 'changed' }],
      edges: [],
      fileBindings: [{ nodeId: 'list', path, line: 1, side: 'head' }],
    }),
    '~~~',
  ].join('\n');
}

it.each(['cart', 'api', 'auth', 'config'])(
  'folds the same edit with a final diagram bound to src/%s/list.ts',
  (folder) => {
    const answer = `${opening}\n\n${detail}\n\n${diagram(`src/${folder}/list.ts`)}`;
    expect(editPreview(answer)).toEqual({ text: opening, hiddenSentences: 1 });
  },
);

it('ignores diagram labels when deciding whether to show a chat or Brief summary', () => {
  const answer = `${opening}\n\n${diagram('src/cart/list.ts', 'Migration settings')}`;
  expect(editSummary(answer)).toBe(opening);
  expect(editSummary(answer, 'brief')).toBe(opening);
});

it('preserves inline file paths and counts the sentences after the original opening', () => {
  const first = '`src/auth/session.ts`에서 목록 표시를 개선했습니다.';
  const answer = `${first}\n\nsrc/config/list.ts에서 상품 간격을 늘렸습니다.\n\n${diagram()}`;
  expect(editPreview(answer)).toEqual({ text: first, hiddenSentences: 1 });
});

it('counts an edit mentioning a file in inline code as a finished sentence', () => {
  const answer = `${opening}\n\n\`src/auth/session.ts\`에서 간격을 늘렸습니다.\n\n${diagram()}`;
  expect(editPreview(answer)).toEqual({ text: opening, hiddenSentences: 1 });
});

it('prefers a real permission change over an earlier file path in the Brief', () => {
  const change = '접근 권한을 바꿨습니다.';
  const answer = `${opening}\n- \`src/auth/session.ts\`에서 간격을 늘렸습니다.\n- ${change}\n\n${diagram()}`;
  expect(editSummary(answer, 'brief')).toBe(`${opening} ${change}`);
});

it('keeps a Korean price change above its visual comparison without folding chat or hiding warnings', () => {
  const increase = '쿠폰 할인 금액을 3,000원에서 5,000원으로 올렸습니다.';
  const decrease = '배송비를 4,000원에서 2,000원으로 내렸습니다.';
  expect(editSummary(increase, 'brief')).toBe(increase);
  expect(editSummary(decrease, 'brief')).toBe(decrease);
  expect(editSummary(`${increase} 결제 확인은 아직 남았습니다.`, 'brief')).toBeNull();
  expect(editSummary(increase)).toBeNull();
});

it.each([
  '접근 권한을 바꿨습니다.',
  '`src/config/list.ts`의 설정을 변경했습니다.',
  '주의가 필요한 항목을 추가했습니다.',
  '목록도 수정할까요?',
  'Changed visibility to public/private.',
])('keeps important prose visible before a final diagram: %s', (line) => {
  expect(editPreview(`${opening}\n\n${line}\n\n${diagram()}`)).toBeNull();
});

it.each([
  ['invalid JSON', '~~~corral-visual\n{\n~~~'],
  ['missing line', diagram().replace(',"line":1', '')],
  ['multiple diagrams', `${diagram()}\n\n${diagram()}`],
  ['trailing prose', `${diagram()}\n\n${detail}`],
])('keeps the full answer for %s', (_case, tail) => {
  expect(editPreview(`${opening}\n\n${tail}`)).toBeNull();
});
