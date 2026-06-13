import { Copy, Monitor, User } from 'lucide-react';
import { formatTime } from '../../lib';
import { parseFileLinkSegments } from '../../fileLinks';
import type { UserStreamItem } from '../../chat/streamTypes';

export function UserMessageBubble({ item, compact, onOpenFile }: { item: UserStreamItem; compact?: boolean; onOpenFile?: (path: string) => void }) {
  return (
    <article className={compact ? 'chat-user compact' : 'chat-user'}>
      <div className="chat-user-bubble">
        <p>{renderUserText(item.text, onOpenFile)}</p>
      </div>
      <div className="chat-user-meta">
        <span title={item.source === 'terminal' ? 'Typed in terminal' : 'Sent from chat'}>
          {item.source === 'terminal' ? <Monitor size={12} /> : <User size={12} />}
          {item.source === 'terminal' ? 'terminal' : 'you'}
        </span>
        <time>{formatTime(item.message.createdAt)}</time>
        <button type="button" title="Copy message" onClick={() => void navigator.clipboard?.writeText(item.text)}>
          <Copy size={12} />
        </button>
      </div>
    </article>
  );
}

function renderUserText(text: string, onOpenFile?: (path: string) => void) {
  if (!onOpenFile) return text;
  return parseFileLinkSegments(text).map((segment, index) => {
    if (segment.type === 'text') return segment.text;
    return (
      <button key={index} type="button" className="inline-file-link" onClick={() => onOpenFile(segment.path)} title={`Open ${segment.path}`}>
        {segment.text}
      </button>
    );
  });
}
