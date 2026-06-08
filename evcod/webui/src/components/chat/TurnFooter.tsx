import { CheckCircle2, Copy, Timer } from 'lucide-react';
import { formatTime } from '../../lib';
import type { TurnFooterStreamItem } from '../../chat/streamTypes';

export function TurnFooter({ item }: { item: TurnFooterStreamItem }) {
  return (
    <footer className="turn-footer">
      <span>
        <CheckCircle2 size={13} />
        {item.status}
      </span>
      {item.usage ? <span>{item.usage.label}</span> : null}
      <span>
        <Timer size={13} />
        {formatTime(item.timestamp.toISOString())}
      </span>
      {item.assistantText ? (
        <button type="button" title="Copy assistant turn" onClick={() => void navigator.clipboard?.writeText(item.assistantText)}>
          <Copy size={12} />
        </button>
      ) : null}
    </footer>
  );
}
