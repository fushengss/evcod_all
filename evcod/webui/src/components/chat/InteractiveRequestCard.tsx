import { ClipboardList, HelpCircle, SendHorizonal, ShieldCheck, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { formatTime } from '../../lib';
import type { InteractiveRequestField, InteractiveRequestStreamItem } from '../../chat/streamTypes';

export function InteractiveRequestCard({
  item,
  onRespond,
}: {
  item: InteractiveRequestStreamItem;
  onRespond?: (item: InteractiveRequestStreamItem, response: string) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [values, setValues] = useState<Record<string, unknown>>(() => initialFieldValues(item.fields));
  const [submitting, setSubmitting] = useState(false);
  const pending = item.status === 'pending' || item.status === 'streaming';
  const disabled = !pending || submitting || !onRespond;
  const Icon = item.interactionType === 'ask_user' ? HelpCircle : item.interactionType === 'input_form' ? ClipboardList : ShieldCheck;

  async function respond(response: string) {
    if (disabled || !response.trim()) return;
    setSubmitting(true);
    try {
      await onRespond?.(item, response);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <article className={`interactive-request-card ${item.interactionType} ${pending ? 'pending' : 'closed'}`}>
      <header className="interactive-request-head">
        <span className="interactive-request-icon">
          <Icon size={14} />
        </span>
        <strong>{labelForInteraction(item.interactionType)}</strong>
        {item.risk ? <em>{item.risk}</em> : null}
        <span className="interactive-request-state">{item.status}</span>
        <time>{formatTime(item.timestamp.toISOString())}</time>
      </header>
      <div className="interactive-request-body">
        <p>{item.title}</p>
        {item.description ? <small>{item.description}</small> : null}
        {item.resources?.length ? (
          <div className="interactive-resource-list">
            {item.resources.map((resource) => (
              <span key={resource}>{resource}</span>
            ))}
          </div>
        ) : null}
        {item.response ? <div className="interactive-response">{item.response}</div> : null}
        {pending ? (
          item.interactionType === 'input_form' ? (
            <InputForm fields={item.fields} values={values} onChange={setValues} disabled={disabled} />
          ) : item.interactionType === 'ask_user' ? (
            <textarea className="interactive-answer" value={text} disabled={disabled} rows={3} onChange={(event) => setText(event.target.value)} aria-label="Response" />
          ) : null
        ) : null}
      </div>
      {pending ? (
        <div className="interactive-request-actions">
          {item.interactionType === 'permission' ? (
            item.choices.map((choice) => (
              <button key={choice} type="button" className={choiceTone(choice)} disabled={disabled} onClick={() => void respond(choice)}>
                {choiceIcon(choice)}
                {labelForChoice(choice)}
              </button>
            ))
          ) : (
            <>
              <button
                type="button"
                className="primary"
                disabled={disabled || (item.interactionType === 'ask_user' && text.trim().length === 0)}
                onClick={() => void respond(item.interactionType === 'input_form' ? JSON.stringify(values) : text)}
              >
                <SendHorizonal size={13} />
                {item.interactionType === 'input_form' ? 'Submit' : 'Respond'}
              </button>
              {item.choices.includes('cancel') ? (
                <button type="button" disabled={disabled} onClick={() => void respond('cancel')}>
                  <X size={13} />
                  Cancel
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </article>
  );
}

function InputForm(props: {
  fields: InteractiveRequestField[];
  values: Record<string, unknown>;
  disabled: boolean;
  onChange: (values: Record<string, unknown>) => void;
}) {
  const fields = useMemo(() => props.fields.length > 0 ? props.fields : [{ name: 'response', label: 'Response', type: 'text' }], [props.fields]);
  return (
    <div className="interactive-form-grid">
      {fields.map((field) => (
        <label key={field.name} className={field.type === 'checkbox' ? 'checkbox' : undefined}>
          <span>
            {field.label}
            {field.required ? <em>*</em> : null}
          </span>
          {renderField(field, props.values[field.name], props.disabled, (value) => props.onChange({ ...props.values, [field.name]: value }))}
        </label>
      ))}
    </div>
  );
}

function renderField(field: InteractiveRequestField, value: unknown, disabled: boolean, onChange: (value: unknown) => void) {
  if (field.type === 'textarea') {
    return <textarea rows={3} value={String(value ?? '')} disabled={disabled} placeholder={field.placeholder} onChange={(event) => onChange(event.target.value)} />;
  }
  if (field.type === 'checkbox') {
    return <input type="checkbox" checked={value === true || value === 'true'} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />;
  }
  if (field.type === 'select') {
    return (
      <select value={String(value ?? field.options?.[0] ?? '')} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        {(field.options ?? []).map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }
  return <input type={field.type === 'number' ? 'number' : field.type === 'password' ? 'password' : 'text'} value={String(value ?? '')} disabled={disabled} placeholder={field.placeholder} onChange={(event) => onChange(field.type === 'number' ? Number(event.target.value) : event.target.value)} />;
}

function initialFieldValues(fields: InteractiveRequestField[]) {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.value !== undefined) out[field.name] = field.value;
    else if (field.type === 'checkbox') out[field.name] = false;
    else if (field.type === 'select') out[field.name] = field.options?.[0] ?? '';
    else out[field.name] = '';
  }
  return out;
}

function labelForInteraction(value: string) {
  if (value === 'ask_user') return 'Question';
  if (value === 'input_form') return 'Input';
  return 'Permission';
}

function labelForChoice(value: string) {
  const normalized = value.toLowerCase();
  if (normalized === 'allow') return 'Allow';
  if (normalized === 'deny') return 'Deny';
  if (normalized === 'accept') return 'Accept';
  if (normalized === 'reject') return 'Reject';
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}

function choiceTone(value: string) {
  const normalized = value.toLowerCase();
  if (normalized === 'allow' || normalized === 'accept') return 'primary';
  if (normalized === 'deny' || normalized === 'reject' || normalized === 'cancel') return 'danger';
  return undefined;
}

function choiceIcon(value: string) {
  const normalized = value.toLowerCase();
  return normalized === 'deny' || normalized === 'reject' || normalized === 'cancel' ? <X size={13} /> : <ShieldCheck size={13} />;
}
