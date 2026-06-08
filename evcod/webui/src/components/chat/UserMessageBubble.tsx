import { Copy, Monitor, User } from 'lucide-react';
import { formatTime } from '../../lib';
import type { UserStreamItem } from '../../chat/streamTypes';

export function UserMessageBubble({ item, compact }: { item: UserStreamItem; compact?: boolean }) {
  return (
    <article className={compact ? 'chat-user compact' : 'chat-user'}>
      <div className="chat-user-bubble">
        <p>{item.text}</p>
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
