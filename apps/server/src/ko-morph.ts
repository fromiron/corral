const mixed = [
  '으로부터',
  '에게서',
  '한테서',
  '께서는',
  '에서는',
  '으로는',
  '에게는',
  '한테는',
  '께서',
  '에서',
  '으로',
  '에게',
  '한테',
  '처럼',
  '보다',
  '부터',
  '까지',
  '은',
  '는',
  '이',
  '가',
  '을',
  '를',
  '에',
  '로',
  '와',
  '과',
  '의',
  '도',
  '만',
];
const particles = [
  '으로부터',
  '에게서',
  '한테서',
  '께서는',
  '에서는',
  '에게는',
  '한테는',
  '께서',
  '에서',
  '에게',
  '한테',
  '부터',
  '까지',
];
const endings = [
  '하셨었던',
  '하셨던',
  '하였던',
  '했었던',
  '했습니다',
  '하였다',
  '했는데',
  '했지만',
  '했으며',
  '했던',
  '해서',
  '하고',
  '하면',
  '하는',
  '했다',
  '했음',
];
const batchim: Record<string, (jong: number) => boolean> = {
  으로: (jong) => jong !== 0 && jong !== 8,
  은: (jong) => jong !== 0,
  는: (jong) => jong === 0,
  이: (jong) => jong !== 0,
  가: (jong) => jong === 0,
  을: (jong) => jong !== 0,
  를: (jong) => jong === 0,
  과: (jong) => jong !== 0,
  와: (jong) => jong === 0,
};
const past = [
  ['되었던', ''],
  ['됐던', ''],
  ['왔던', '오'],
  ['겼던', '기'],
] as const;
const hangul = /^\p{Script=Hangul}+$/u;
function strip(value: string) {
  const match = /^([a-z0-9_./:-]{2,})(\p{Script=Hangul}+)$/iu.exec(value);
  if (match && mixed.includes(match[2]!)) return match[1]!;
  if (!hangul.test(value)) return value;
  for (const particle of particles)
    if (value.endsWith(particle) && value.length >= particle.length + 2)
      return value.slice(0, -particle.length);
  for (const [particle, accepts] of Object.entries(batchim)) {
    if (!value.endsWith(particle)) continue;
    const stem = value.slice(0, -particle.length);
    if (stem.length < 2) continue;
    const syllable = stem.charCodeAt(stem.length - 1) - 0xac00;
    if (syllable >= 0 && syllable <= 0xd7a3 - 0xac00 && accepts(syllable % 28)) return stem;
  }
  return value;
}

function normalize(token: string) {
  const value = strip(token.trim().toLowerCase());
  if (!hangul.test(value)) return value;
  for (const ending of endings)
    if (value.endsWith(ending) && value.length >= ending.length + 2)
      return value.slice(0, -ending.length);
  for (const [ending, restore] of past) {
    if (!value.endsWith(ending)) continue;
    const stem = value.slice(0, -ending.length) + restore;
    if (stem.length >= 2) return stem;
  }
  return value;
}

export function recallTokens(text: string) {
  const words = text.normalize('NFKC').match(/-{0,2}[\p{L}\p{N}_][\p{L}\p{N}_./:-]*/gu) ?? [];
  return [...new Set(words.map(normalize).filter(Boolean))];
}
