import { useState } from 'react';
import { AVAILABILITY_COMMENT_MAX } from '@lhcc/shared';
import { useToast } from './Toast.js';
import { useUnsavedChangesWarning } from './useUnsavedChangesWarning.js';

/**
 * Optional note on an answered date ("have to leave early"), shown to whoever schedules.
 * Saves when the box loses focus or on Enter — no Save button, same as the answers themselves.
 */
export function AvailabilityNote({
  dateLabel,
  note,
  onSave,
}: {
  dateLabel: string;
  note: string | null;
  onSave: (comment: string) => Promise<unknown>;
}) {
  const [opened, setOpened] = useState(false);
  const [draft, setDraft] = useState<string | null>(null); // null = showing the saved note
  const toast = useToast();
  useUnsavedChangesWarning(draft !== null && draft.trim() !== (note ?? ''));

  async function save() {
    if (draft === null) return;
    const typed = draft;
    if (typed.trim() !== (note ?? '')) {
      try {
        await onSave(typed.trim());
        toast(typed.trim() ? 'Note saved' : 'Note removed');
      } catch {
        toast('Sorry, that note didn’t save. Please try again.', { variant: 'error' });
        return;
      }
    }
    // Keep anything typed while the save was in flight.
    setDraft((d) => (d === typed ? null : d));
  }

  if (!opened && !note && draft === null) {
    return (
      <button
        type="button"
        onClick={() => setOpened(true)}
        className="btn-ghost"
        style={{ alignSelf: 'flex-start', padding: '0.2rem 0', fontSize: '0.85rem', cursor: 'pointer' }}
      >
        + Add a note
      </button>
    );
  }

  return (
    <input
      type="text"
      value={draft ?? note ?? ''}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      autoFocus={opened && !note}
      maxLength={AVAILABILITY_COMMENT_MAX}
      placeholder="e.g. I have to leave early"
      aria-label={`Note for ${dateLabel}`}
      style={{ width: '100%', boxSizing: 'border-box' }}
    />
  );
}
