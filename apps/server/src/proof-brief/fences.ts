export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function* fencedJson(text: string, tags: readonly string[]) {
  let fence: { marker: string; capture: boolean; start: number } | undefined;
  for (const match of text.matchAll(/^( {0,3})(`{3,}|~{3,})([^\r\n]*)\r?$/gm)) {
    const [, indent, marker, info] = match;
    if (!marker || info === undefined) continue;
    if (!fence) {
      if (marker[0] === '`' && info.includes('`')) continue;
      fence = {
        marker,
        start: match.index + match[0].length,
        capture: !indent && tags.includes(info.trim()),
      };
    } else if (
      marker[0] === fence.marker[0] &&
      marker.length >= fence.marker.length &&
      !info.trim()
    ) {
      if (fence.capture) {
        const body = text.slice(fence.start, match.index);
        if (Buffer.byteLength(body) <= 32768) yield parseJson(body);
      }
      fence = undefined;
    }
  }
}
