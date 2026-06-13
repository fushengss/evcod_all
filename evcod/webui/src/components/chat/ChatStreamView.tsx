import type { EvcodStreamItem } from '../../chat/streamTypes';
import { ActivityLog } from './ActivityLog';
import { AssistantMessage } from './AssistantMessage';
import { CompactionLog } from './CompactionLog';
import { InteractiveRequestCard } from './InteractiveRequestCard';
import { ThoughtBadge } from './ThoughtBadge';
import { TodoListCard } from './TodoListCard';
import { ToolCallBadge } from './ToolCallBadge';
import { TurnFooter } from './TurnFooter';
import { UserMessageBubble } from './UserMessageBubble';

export function ChatStreamView({
  items,
  onOpenFile,
  onRespondInteractiveRequest,
}: {
  items: EvcodStreamItem[];
  onOpenFile?: (path: string) => void;
  onRespondInteractiveRequest?: (item: Extract<EvcodStreamItem, { kind: 'interactive_request' }>, response: string) => Promise<void>;
}) {
  return (
    <div className="chat-stream">
      {items.map((item, index) => {
        const previous = items[index - 1];
        const next = items[index + 1];
        if (item.kind === 'user_message') {
          return <UserMessageBubble key={item.id} item={item} compact={previous?.kind === 'user_message'} onOpenFile={onOpenFile} />;
        }
        if (item.kind === 'assistant_message') {
          return <AssistantMessage key={item.id} item={item} onOpenFile={onOpenFile} />;
        }
        if (item.kind === 'thought') {
          return <ThoughtBadge key={item.id} item={item} />;
        }
        if (item.kind === 'tool_call') {
          return <ToolCallBadge key={item.id} item={item} isLastInSequence={next?.kind !== 'tool_call'} />;
        }
        if (item.kind === 'todo_list') {
          return <TodoListCard key={item.id} item={item} />;
        }
        if (item.kind === 'compaction') {
          return <CompactionLog key={item.id} item={item} />;
        }
        if (item.kind === 'interactive_request') {
          return <InteractiveRequestCard key={item.id} item={item} onRespond={onRespondInteractiveRequest} />;
        }
        if (item.kind === 'turn_footer') {
          return <TurnFooter key={item.id} item={item} />;
        }
        return <ActivityLog key={item.id} item={item} />;
      })}
    </div>
  );
}
