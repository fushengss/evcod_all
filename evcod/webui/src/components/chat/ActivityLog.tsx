import { AlertTriangle, Info, Terminal } from 'lucide-react';
import { cx, formatTime } from '../../lib';
import type { ActivityStreamItem } from '../../chat/streamTypes';

export function ActivityLog({ item }: { item: ActivityStreamItem }) {
  const Icon = item.activityType === 'error' ? AlertTriangle : item.activityType === 'system' ? Terminal : Info;
  return (
    <article className={cx('activity-log', item.activityType)}>
      <Icon size={14} />
      <span>{item.message}</span>
      <time>{formatTime(item.timestamp.toISOString())}</time>
    </article>
  );
}
