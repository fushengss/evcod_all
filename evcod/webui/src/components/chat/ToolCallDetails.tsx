import { diffLineKind } from '../../lib';
import { compactJson } from '../../messageParts';
import type { EvcodToolDetail } from '../../chat/streamTypes';

export function ToolCallDetails({ detail, error, input, output }: { detail: EvcodToolDetail; error?: unknown; input?: unknown; output?: unknown }) {
  return (
    <div className="tool-detail">
      {renderDetail(detail)}
      {input !== undefined && detail.type !== 'unknown' ? <JsonSection title="Input" value={input} /> : null}
      {output !== undefined && detail.type !== 'unknown' ? <JsonSection title={error ? 'Error' : 'Output'} value={error ?? output} tone={error ? 'error' : undefined} /> : null}
      {error !== undefined && detail.type !== 'unknown' ? <JsonSection title="Error" value={error} tone="error" /> : null}
    </div>
  );
}

function renderDetail(detail: EvcodToolDetail) {
  switch (detail.type) {
    case 'shell':
      return <CodeSection title="Shell" value={`$ ${detail.command}${detail.output ? `\n\n${detail.output}` : ''}`} />;
    case 'read':
      return (
        <>
          <PathSection path={detail.filePath} />
          {detail.content ? <CodeSection title="Content" value={detail.content} /> : null}
        </>
      );
    case 'edit':
      return (
        <>
          <PathSection path={detail.filePath} />
          {detail.unifiedDiff ? <DiffSection value={detail.unifiedDiff} /> : <DiffSection value={buildDiff(detail.oldString ?? '', detail.newString ?? '')} />}
        </>
      );
    case 'write':
      return (
        <>
          <PathSection path={detail.filePath} />
          {detail.content ? <CodeSection title="Content" value={detail.content} /> : null}
        </>
      );
    case 'search':
      return (
        <>
          <CodeSection title="Query" value={detail.query} />
          {detail.content ? <CodeSection title="Results" value={detail.content} /> : null}
          {detail.filePaths?.length ? <CodeSection title="Files" value={detail.filePaths.join('\n')} /> : null}
        </>
      );
    case 'fetch':
      return <CodeSection title="Fetch" value={`${detail.url}${detail.result ? `\n\n${detail.result}` : ''}`} />;
    case 'worktree_setup':
      return <CodeSection title="Worktree" value={`${detail.worktreePath}\n${detail.branchName}\n\n${detail.log}`} />;
    case 'sub_agent':
      return <CodeSection title="Sub-agent" value={[detail.subAgentType, detail.description, detail.childSessionId, detail.log].filter(Boolean).join('\n')} />;
    case 'plain_text':
      return detail.text ? <CodeSection title={detail.label ?? 'Text'} value={detail.text} /> : null;
    case 'plan':
      return <div className="tool-plan">{detail.text}</div>;
    case 'unknown':
      return (
        <>
          <JsonSection title="Input" value={detail.input} />
          <JsonSection title="Output" value={detail.output} />
        </>
      );
  }
}

function PathSection({ path }: { path: string }) {
  return <div className="tool-detail-path">{path}</div>;
}

function CodeSection({ title, value }: { title: string; value: string }) {
  return (
    <section className="tool-detail-section">
      <h4>{title}</h4>
      <pre>{value}</pre>
    </section>
  );
}

function JsonSection({ title, value, tone }: { title: string; value: unknown; tone?: 'error' }) {
  const text = compactJson(value);
  if (!text) return null;
  return (
    <section className={tone === 'error' ? 'tool-detail-section error' : 'tool-detail-section'}>
      <h4>{title}</h4>
      <pre>{text}</pre>
    </section>
  );
}

function DiffSection({ value }: { value: string }) {
  if (!value) return null;
  return (
    <section className="tool-detail-section diff">
      <h4>Diff</h4>
      <pre>
        {value.split('\n').map((line, index) => (
          <span key={index} className={`diff-line ${diffLineKind(line)}`}>
            {line || ' '}
          </span>
        ))}
      </pre>
    </section>
  );
}

function buildDiff(oldText: string, newText: string) {
  const lines: string[] = [];
  if (oldText) oldText.split('\n').forEach((line) => lines.push(`-${line}`));
  if (newText) newText.split('\n').forEach((line) => lines.push(`+${line}`));
  return lines.join('\n');
}
