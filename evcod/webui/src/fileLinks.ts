export type FileLinkSegment =
  | { type: 'text'; text: string }
  | { type: 'file'; text: string; path: string; line?: number };

const PATH_TOKEN_RE =
  /(@(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s,;)\]}]+))|((?:(?:\.{1,2}[\\/]|[A-Za-z]:[\\/]|[A-Za-z0-9_.-]+[\\/])(?:[A-Za-z0-9_.@+ -]+[\\/])*[A-Za-z0-9_.@+ -]+(?:\.[A-Za-z0-9_+-]{1,16})?|[A-Za-z0-9_.@+-]+\.[A-Za-z0-9_+-]{1,16})(?::\d+)?))/g;

export function parseFileLinkSegments(text: string): FileLinkSegment[] {
  const segments: FileLinkSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PATH_TOKEN_RE.exec(text)) !== null) {
    const raw = match[0];
    const quotedAtPath = match[2] ?? match[3];
    const unquotedAtPath = match[4];
    const plainPath = match[5];
    const isExplicit = raw.startsWith('@');
    const candidate = quotedAtPath ?? unquotedAtPath ?? plainPath ?? '';
    const cleaned = cleanPathCandidate(candidate, Boolean(quotedAtPath));
    if (!cleaned || (!quotedAtPath && !looksLikeWorkspacePath(cleaned.path))) continue;
    if (match.index > lastIndex) segments.push({ type: 'text', text: text.slice(lastIndex, match.index) });
    segments.push({
      type: 'file',
      text: isExplicit ? raw.slice(0, raw.length - cleaned.trailing.length) : cleaned.display,
      path: cleaned.path,
      line: cleaned.line,
    });
    if (cleaned.trailing) segments.push({ type: 'text', text: cleaned.trailing });
    lastIndex = PATH_TOKEN_RE.lastIndex;
  }
  if (lastIndex < text.length) segments.push({ type: 'text', text: text.slice(lastIndex) });
  return segments.length > 0 ? segments : [{ type: 'text', text }];
}

export function formatFileReference(path: string): string {
  const normalized = path.replace(/\\/g, '/').trim();
  if (!normalized) return '';
  if (/\s/.test(normalized)) return `@"${normalized.replace(/"/g, '\\"')}"`;
  return `@${normalized}`;
}

function cleanPathCandidate(value: string, quoted: boolean) {
  const trailing = quoted ? '' : value.match(/[),.;]+$/)?.[0] ?? '';
  const display = trailing ? value.slice(0, -trailing.length) : value;
  const lineMatch = /^(.*):(\d+)$/.exec(display);
  const path = (lineMatch ? lineMatch[1] : display).replace(/\\/g, '/').trim();
  if (!path) return undefined;
  return {
    display,
    path,
    line: lineMatch ? Number(lineMatch[2]) : undefined,
    trailing,
  };
}

function looksLikeWorkspacePath(path: string) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return false;
  if (/^[A-Za-z]:\//.test(path)) return true;
  if (path.startsWith('./') || path.startsWith('../') || path.startsWith('/')) return true;
  if (path.includes('/')) return true;
  return /\.[A-Za-z0-9_+-]{1,16}$/.test(path);
}
