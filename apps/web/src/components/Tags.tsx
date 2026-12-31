import { useId, useState } from 'react';
import { mergeTags, TAG_MAX_LENGTH, TAGS_MAX_COUNT } from '@lhcc/shared';
import { useKnownTags, useUpdateOccurrence } from '../api/hooks.js';
import { useToast } from './Toast.js';

/** Read-only tag chips; renders nothing when there are none. */
export function TagList({ tags, style }: { tags: string[]; style?: React.CSSProperties }) {
  if (tags.length === 0) return null;
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '0.3rem', verticalAlign: 'middle', ...style }}>
      {tags.map((tag) => (
        <span key={tag} className="tag">
          {tag}
        </span>
      ))}
    </span>
  );
}

/**
 * Add/remove chips. A typed tag is added on Enter, "Add tag", or when the box loses focus, so it
 * can't be silently dropped by clicking Save or a link. Admin-only (loads the known tags).
 */
export function TagEditor({
  tags,
  onChange,
  disabled,
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const { data: known } = useKnownTags();
  const listId = useId();
  const full = tags.length >= TAGS_MAX_COUNT;

  function add() {
    if (!draft.trim() || disabled || full) return;
    const next = mergeTags(tags, [draft]);
    setDraft('');
    if (next.length !== tags.length) onChange(next);
  }

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', alignItems: 'center' }}>
      {tags.map((tag) => (
        <span key={tag} className="tag tag-removable">
          {tag}
          <button type="button" onClick={() => onChange(tags.filter((t) => t !== tag))} disabled={disabled} aria-label={`Remove tag ${tag}`}>
            ✕
          </button>
        </span>
      ))}
      <input
        value={draft}
        list={listId}
        maxLength={TAG_MAX_LENGTH}
        disabled={full}
        placeholder={full ? 'No more tags' : 'e.g. Choir sings'}
        aria-label="New tag"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault(); // don't submit a surrounding form
          add();
        }}
        style={{ width: 180 }}
      />
      <datalist id={listId}>
        {(known ?? [])
          .filter((k) => !tags.some((t) => t.toLowerCase() === k.toLowerCase()))
          .map((k) => (
            <option key={k} value={k} />
          ))}
      </datalist>
      <button type="button" onClick={add} disabled={disabled || full || !draft.trim()} className="btn btn-secondary btn-sm">
        Add tag
      </button>
    </div>
  );
}

/** Tag editor for one date; every change saves right away. */
export function DateTagEditor({ occurrenceId, tags }: { occurrenceId: string; tags: string[] }) {
  const update = useUpdateOccurrence();
  const toast = useToast();

  // mutateAsync, not mutate callbacks: Undo (and a save made just as a popup closes) can run
  // after this editor has unmounted.
  async function save(next: string[], message: string, undoTo?: string[]) {
    try {
      await update.mutateAsync({ id: occurrenceId, input: { tags: next } });
      toast(message, undoTo && { action: { label: 'Undo', onClick: () => void save(undoTo, 'Tag put back') } });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the tags', { variant: 'error' });
    }
  }

  function change(next: string[]) {
    const removed = tags.find((t) => !next.includes(t));
    if (removed) void save(next, `Removed "${removed}"`, tags);
    else void save(next, 'Tag added');
  }

  return <TagEditor tags={tags} onChange={change} disabled={update.isPending} />;
}
