import type { AgentSession, ChatMessage, PermissionRequest, QueuedMessage, TimelineEvent } from '../types';

export type TimelineRenderState = {
  messages: ChatMessage[];
  permissions: PermissionRequest[];
  queuedMessages: QueuedMessage[];
  session?: AgentSession;
  lastSeq: number;
};

export function createTimelineRenderState(): TimelineRenderState {
  return {
    messages: [],
    permissions: [],
    queuedMessages: [],
    session: undefined,
    lastSeq: 0,
  };
}

export function reduceTimelineEvents(state: TimelineRenderState, events: TimelineEvent[]): TimelineRenderState {
  let next = state;
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (event.seq <= next.lastSeq) continue;
    next = reduceTimelineEvent(next, event);
  }
  return next;
}

export function reduceTimelineEvent(state: TimelineRenderState, event: TimelineEvent): TimelineRenderState {
  const payload = event.payload ?? {};
  const message = payload.message as ChatMessage | undefined;
  const messageId = typeof payload.messageId === 'string' ? payload.messageId : undefined;
  const permission = payload.permission as PermissionRequest | undefined;
  const queuedMessage = payload.queuedMessage as QueuedMessage | undefined;
  const session = payload.session as AgentSession | undefined;
  const lastSeq = Math.max(state.lastSeq, event.seq);

  switch (event.kind) {
    case 'message.stream':
    case 'message.status':
      return message ? { ...state, messages: upsertMessage(state.messages, message), lastSeq } : { ...state, lastSeq };
    case 'message.delta':
      if (message) return { ...state, messages: upsertMessage(state.messages, message), lastSeq };
      if (!messageId) return { ...state, lastSeq };
      return {
        ...state,
        messages: state.messages.map((item) =>
          item.id === messageId
            ? {
                ...item,
                content: item.content + String(payload.delta ?? ''),
                status: typeof payload.status === 'string' ? payload.status : item.status,
              }
            : item,
        ),
        lastSeq,
      };
    case 'queue.created':
    case 'queue.updated':
    case 'queue.cancelled':
    case 'queue.consumed':
      return queuedMessage ? { ...state, queuedMessages: upsertQueuedMessage(state.queuedMessages, queuedMessage), lastSeq } : { ...state, lastSeq };
    case 'permission.requested':
    case 'permission.responded':
      return permission ? { ...state, permissions: upsertPermission(state.permissions, permission), lastSeq } : { ...state, lastSeq };
    case 'agent.session.bound':
    case 'agent.session.updated':
    case 'agent.lifecycle.changed':
    case 'agent.lock.changed':
    case 'agent.cancel.requested':
    case 'turn.accepted':
    case 'turn.started':
    case 'turn.cancelling':
      return session ? { ...state, session, lastSeq } : { ...state, lastSeq };
    default:
      return { ...state, lastSeq };
  }
}

function upsertMessage(items: ChatMessage[], message: ChatMessage) {
  const index = items.findIndex((item) => item.id === message.id);
  if (index < 0) return [...items, message].sort(byMessageSeq);
  const next = [...items];
  next[index] = message;
  return next.sort(byMessageSeq);
}

function upsertQueuedMessage(items: QueuedMessage[], message: QueuedMessage) {
  const index = items.findIndex((item) => item.id === message.id);
  const next = index < 0 ? [...items, message] : items.map((item) => (item.id === message.id ? message : item));
  return next.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

function upsertPermission(items: PermissionRequest[], permission: PermissionRequest) {
  const index = items.findIndex((item) => item.id === permission.id);
  const next = index < 0 ? [...items, permission] : items.map((item) => (item.id === permission.id ? permission : item));
  return next.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

function byMessageSeq(a: ChatMessage, b: ChatMessage) {
  return (a.seq ?? 0) - (b.seq ?? 0) || a.createdAt.localeCompare(b.createdAt);
}
