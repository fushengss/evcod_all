import { createElement, Fragment, type ReactNode } from 'react';

// A small, dependency-free Markdown renderer. It builds React nodes directly
// (never dangerouslySetInnerHTML) so file content can never inject markup.

function renderInline(text: string, keyBase: string, onOpenFile?: (path: string) => void): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Order matters: code spans first so their contents are not re-parsed.
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  const pushText = (value: string, key: string) => {
    nodes.push(...renderPlainText(value, key, onOpenFile));
  };
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) pushText(text.slice(lastIndex, match.index), `${keyBase}-t${index}`);
    const token = match[0];
    const key = `${keyBase}-${index}`;
    if (token.startsWith('`')) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*')) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      const linkMatch = /\[([^\]]+)\]\(([^)]+)\)/.exec(token);
      if (linkMatch) {
        const href = linkMatch[2];
        const safe = /^(https?:|mailto:|#|\/)/i.test(href) ? href : '#';
        nodes.push(
          <a key={key} href={safe} target="_blank" rel="noreferrer noopener">
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = pattern.lastIndex;
    index += 1;
  }
  if (lastIndex < text.length) pushText(text.slice(lastIndex), `${keyBase}-tail`);
  return nodes;
}

function renderPlainText(text: string, keyBase: string, onOpenFile?: (path: string) => void): ReactNode[] {
  if (!onOpenFile) return [text];
  const nodes: ReactNode[] = [];
  const pattern = /((?:\.{1,2}[\\/]|[A-Za-z]:[\\/]|[A-Za-z0-9_.-]+[\\/])(?:[A-Za-z0-9_.@+ -]+[\\/])*[A-Za-z0-9_.@+ -]+\.[A-Za-z0-9_+-]{1,16}(?::\d+)?)/g;
  let lastIndex = 0;
  let index = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const raw = match[0];
    const trimmed = raw.replace(/[),.;]+$/, '');
    const trailing = raw.slice(trimmed.length);
    const path = trimmed.replace(/:\d+$/, '');
    nodes.push(
      <button key={`${keyBase}-file-${index}`} type="button" className="inline-file-link" onClick={() => onOpenFile(path)} title={`Open ${path}`}>
        {trimmed}
      </button>,
    );
    if (trailing) nodes.push(trailing);
    lastIndex = pattern.lastIndex;
    index += 1;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes.length > 0 ? nodes : [text];
}

export function Markdown({ source, onOpenFile }: { source: string; onOpenFile?: (path: string) => void }) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trimStart().startsWith('```')) {
      const buffer: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        buffer.push(lines[i]);
        i += 1;
      }
      i += 1; // skip closing fence
      blocks.push(
        <pre className="md-code" key={`b${key++}`}>
          <code>{buffer.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(<hr key={`b${key++}`} />);
      i += 1;
      continue;
    }

    // Heading
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length, 6);
      blocks.push(createElement(`h${level}`, { key: `b${key++}` }, renderInline(heading[2], `h${key}`, onOpenFile)));
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const buffer: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buffer.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote key={`b${key++}`}>{renderInline(buffer.join(' '), `q${key}`, onOpenFile)}</blockquote>,
      );
      continue;
    }

    // Unordered / ordered list
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, ''));
        i += 1;
      }
      const content = items.map((item, idx) => <li key={idx}>{renderInline(item, `li${key}-${idx}`, onOpenFile)}</li>);
      blocks.push(ordered ? <ol key={`b${key++}`}>{content}</ol> : <ul key={`b${key++}`}>{content}</ul>);
      continue;
    }

    // Blank line
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Paragraph: gather consecutive non-blank, non-special lines
    const buffer: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trimStart().startsWith('```') &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*([-*+]|\d+\.)\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i])
    ) {
      buffer.push(lines[i]);
      i += 1;
    }
    blocks.push(<p key={`b${key++}`}>{renderInline(buffer.join(' '), `p${key}`, onOpenFile)}</p>);
  }

  return <div className="markdown-body">{blocks.map((block, idx) => <Fragment key={idx}>{block}</Fragment>)}</div>;
}
