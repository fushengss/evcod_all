import { Bot, Copy } from 'lucide-react';
import { Markdown } from '../../markdown';
import { cx, formatTime } from '../../lib';
import type { AssistantStreamItem } from '../../chat/streamTypes';

export function AssistantMessage({ item, onOpenFile }: { item: AssistantStreamItem; onOpenFile?: (path: string) => void }) {
  const streaming = item.status === 'streaming';
  return (
    <article className={cx('chat-assistant', streaming && 'streaming', item.status === 'failed' && 'failed')}>
      <div className="chat-assistant-rail">
        <Bot size={15} />
      </div>
      <div className="chat-assistant-main">
        <div className="chat-assistant-meta">
          <span>assistant</span>
          {streaming ? <em>streaming</em> : null}
          <time>{formatTime(item.message.createdAt)}</time>
          <button type="button" title="Copy response" onClick={() => void navigator.clipboard?.writeText(item.text)}>
            <Copy size={12} />
          </button>
        </div>
        <div className="chat-assistant-blocks">
          {item.blocks.map((block, index) => (
            <Markdown key={`${item.id}:${index}`} source={block} onOpenFile={onOpenFile} />
          ))}
        </div>
      </div>
    </article>
  );
}
