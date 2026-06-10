import { CheckSquare2, ListChecks, Square } from 'lucide-react';
import { formatTime } from '../../lib';
import type { TodoListStreamItem } from '../../chat/streamTypes';

export function TodoListCard({ item }: { item: TodoListStreamItem }) {
  const completed = item.items.filter((todo) => todo.completed).length;
  return (
    <article className="todo-list-card">
      <header>
        <span>
          <ListChecks size={14} />
          Todo
        </span>
        <small>
          {completed}/{item.items.length}
        </small>
        <time>{formatTime(item.timestamp.toISOString())}</time>
      </header>
      <div className="todo-list-items">
        {item.items.map((todo, index) => {
          const Icon = todo.completed ? CheckSquare2 : Square;
          return (
            <div className={todo.completed ? 'todo-item completed' : 'todo-item'} key={`${todo.text}:${index}`}>
              <Icon size={14} />
              <span>{todo.text}</span>
            </div>
          );
        })}
      </div>
    </article>
  );
}
