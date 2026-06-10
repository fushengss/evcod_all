import { Archive } from 'lucide-react';
import { formatTime } from '../../lib';
import type { CompactionStreamItem } from '../../chat/streamTypes';

export function CompactionLog({ item }: { item: CompactionStreamItem }) {
  return (
    <article className="compaction-log">
      <Archive size={14} />
      <span>{item.summary}</span>
      <time>{formatTime(item.timestamp.toISOString())}</time>
    </article>
  );
}
