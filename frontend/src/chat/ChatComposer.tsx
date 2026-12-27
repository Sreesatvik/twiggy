import { useRef } from 'react';
import type { Ordering } from '../ordering/useOrdering';
import { Icon } from '../shared/Icon';
export function ChatComposer({ chat, locked }: { chat: Ordering['chat']; locked: boolean }) {
  const { draft, setDraft, sendMessage } = chat;
  const filters = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  function submit() {
    if (!locked && draft.trim()) sendMessage(draft.trim());
  }
  return (
    <>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <button
          type="button"
          title="Filters"
          aria-label="Filters"
          onClick={() => filters.current?.showModal()}
        >
          <Icon name="filters" />
        </button>
        <textarea
          aria-label="Message Genie"
          ref={input}
          rows={1}
          maxLength={4000}
          placeholder="Message Genie"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button className="send" aria-label="Send message" disabled={locked || !draft.trim()}>
          <Icon name="send" />
        </button>
      </form>
      <dialog ref={filters} aria-label="Food filters">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const text = [
              draft.trim(),
              data.get('cuisine'),
              data.get('spice'),
              data.get('price') && 'under ₹' + data.get('price'),
              data.get('eta') && 'within ' + data.get('eta') + ' minutes',
            ]
              .filter(Boolean)
              .join(', ');
            setDraft(text);
            e.currentTarget.reset();
            filters.current?.close();
            input.current?.focus();
          }}
        >
          <div className="row">
            <h2>Food filters</h2>
            <button
              type="button"
              aria-label="Close filters"
              onClick={() => filters.current?.close()}
            >
              <Icon name="close" />
            </button>
          </div>
          <label className="field-label">
            Cuisine
            <input name="cuisine" maxLength={60} />
          </label>
          <label className="field-label">
            Spice
            <select name="spice">
              <option value="">Any</option>
              <option>Mild</option>
              <option>Medium spice</option>
              <option>Spicy</option>
            </select>
          </label>
          <label className="field-label">
            Budget (₹)
            <input type="number" name="price" min="1" />
          </label>
          <label className="field-label">
            Delivery time (minutes)
            <input type="number" name="eta" min="1" />
          </label>
          <button className="primary">Add to message</button>
        </form>
      </dialog>
    </>
  );
}
