import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { addWeeks, endOfDay, format, startOfDay } from 'date-fns';
import type { EligibleCandidate, ScheduleGrid, ScheduleGridAssignment, ScheduleGridRole } from '@lhcc/shared';
import { Modal } from '../../components/Modal.js';
import { useToast } from '../../components/Toast.js';
import { DateTagEditor, TagList } from '../../components/Tags.js';
import { ApiError } from '../../api/client.js';
import {
  useAdminEvents,
  useAdminUsers,
  useAutoScheduleSelected,
  useCreateAssignment,
  useDeleteAssignment,
  useEligibleCandidates,
  useOccurrences,
  useScheduleGrid,
  useUpdateAssignment,
} from '../../api/hooks.js';

const DEFAULT_WEEKS = 8;
const LAST_EVENT_KEY = 'batchSchedule.eventId';

type GridOccurrence = ScheduleGrid['occurrences'][number];

interface GridRow {
  key: string;
  roleName: string;
  teamName: string;
  /** 0-based slot within the role; rows are one per slot so each cell holds one volunteer. */
  slotIndex: number;
  slotsInRow: number;
}

/**
 * Spreadsheet view for ONE recurring event: dates across, role slots down, a volunteer per cell.
 * Clicking a cell opens a picker grouped by availability; picking saves immediately (Undo in the
 * toast), the same save-on-pick model as the occurrence page. "Auto-schedule empty slots" runs the
 * existing per-occurrence auto-schedule over every date shown and never changes filled cells.
 */
export default function AdminBatchSchedule() {
  const [fromDate, setFromDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [toDate, setToDate] = useState(format(addWeeks(new Date(), DEFAULT_WEEKS), 'yyyy-MM-dd'));
  const fromISO = useMemo(() => startOfDay(new Date(`${fromDate}T00:00:00`)).toISOString(), [fromDate]);
  const toISO = useMemo(() => endOfDay(new Date(`${toDate}T00:00:00`)).toISOString(), [toDate]);

  const { data: events } = useAdminEvents();
  const recurring = useMemo(
    () => (events ?? []).filter((e) => e.isRecurring && e.active).sort((a, b) => a.name.localeCompare(b.name)),
    [events],
  );
  const [eventId, setEventId] = useState<string | undefined>(() => {
    try {
      return localStorage.getItem(LAST_EVENT_KEY) ?? undefined;
    } catch {
      return undefined;
    }
  });
  // Fall back to the first recurring event if nothing (or a since-archived event) is remembered.
  useEffect(() => {
    if (recurring.length > 0 && !recurring.some((e) => e.id === eventId)) setEventId(recurring[0].id);
  }, [recurring, eventId]);
  function chooseEvent(id: string) {
    setEventId(id);
    try {
      localStorage.setItem(LAST_EVENT_KEY, id);
    } catch {
      /* per-viewer convenience only */
    }
  }

  const { data: grid, isLoading } = useScheduleGrid(eventId, fromISO, toISO);
  const [editing, setEditing] = useState<{ occurrence: GridOccurrence; role: ScheduleGridRole; slotIndex: number } | null>(null);
  const [showAutoConfirm, setShowAutoConfirm] = useState(false);
  const [taggingId, setTaggingId] = useState<string | null>(null);
  const tagging = grid?.occurrences.find((o) => o.id === taggingId);
  const [autoMessage, setAutoMessage] = useState<string | null>(null);

  const rows = useMemo(() => buildRows(grid), [grid]);
  const { emptySlots, totalSlots } = useMemo(() => countSlots(grid), [grid]);

  return (
    <div>
      <h1 style={{ marginBottom: '0.25rem' }}>Batch Scheduling</h1>
      <p style={{ marginTop: 0, color: 'var(--color-text-muted)' }}>
        Pick a repeating event to see who's serving on each date. Click any box to assign or change a volunteer —
        it saves right away. Head to Reminders to email volunteers afterward.
      </p>

      <div className="card" style={{ display: 'flex', gap: '1rem', alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: '1rem' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.85rem', fontWeight: 600 }}>
          Event
          <select value={eventId ?? ''} onChange={(e) => chooseEvent(e.target.value)} style={{ minWidth: 220 }}>
            {recurring.length === 0 && <option value="">No repeating events yet</option>}
            {recurring.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.85rem', fontWeight: 600 }}>
          From
          <input type="date" value={fromDate} onChange={(e) => e.target.value && setFromDate(e.target.value)} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.85rem', fontWeight: 600 }}>
          To
          <input type="date" value={toDate} onChange={(e) => e.target.value && setToDate(e.target.value)} />
        </label>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          {grid && totalSlots > 0 && (
            <span className={`badge ${emptySlots === 0 ? 'badge-success' : 'badge-warning'}`}>
              {totalSlots - emptySlots} of {totalSlots} filled
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setAutoMessage(null);
              setShowAutoConfirm(true);
            }}
            disabled={!grid || emptySlots === 0}
            className="btn btn-primary"
          >
            Auto-schedule empty slots
          </button>
        </div>
      </div>

      {autoMessage && (
        <p style={{ background: 'var(--color-primary-light)', padding: '0.75rem 1rem', borderRadius: 'var(--radius-md)' }}>{autoMessage}</p>
      )}

      {recurring.length === 0 ? (
        <p>
          There are no repeating events yet. <Link to="/admin/events/new">Create one</Link> to schedule it here.
        </p>
      ) : isLoading || !grid ? (
        <p>Loading…</p>
      ) : grid.occurrences.length === 0 ? (
        <p>No dates for {grid.event.name} in this range.</p>
      ) : rows.length === 0 ? (
        <p>
          {grid.event.name} has no roles yet. <Link to={`/admin/events/${grid.event.id}`}>Add roles to the event</Link> first.
        </p>
      ) : (
        <>
          {grid.event.tags.length > 0 && (
            <p style={{ margin: '0 0 0.6rem', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
              Every date: <TagList tags={grid.event.tags} />{' '}
              <Link to={`/admin/events/${grid.event.id}`}>Change on the event</Link>
            </p>
          )}
          <ScheduleTable
            grid={grid}
            rows={rows}
            onEdit={(occurrence, role, slotIndex) => setEditing({ occurrence, role, slotIndex })}
            onEditTags={setTaggingId}
          />
        </>
      )}

      <Legend />

      <OneTimeEvents fromISO={fromISO} toISO={toISO} />

      {editing && (
        <CellEditor
          occurrence={editing.occurrence}
          role={editing.role}
          slotIndex={editing.slotIndex}
          onClose={() => setEditing(null)}
        />
      )}

      {tagging && (
        <Modal title={`Tags · ${format(new Date(tagging.startAt), 'EEEE, MMMM d')}`} onClose={() => setTaggingId(null)} width={480}>
          <p style={{ marginTop: 0, color: 'var(--color-text-muted)' }}>
            Extra things to know about this date, like "Choir sings". Changes save right away.
          </p>
          <DateTagEditor key={tagging.id} occurrenceId={tagging.id} tags={tagging.dateTags} />
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1rem' }}>
            <button type="button" onClick={() => setTaggingId(null)} className="btn btn-secondary">
              Done
            </button>
          </div>
        </Modal>
      )}

      {showAutoConfirm && grid && (
        <AutoScheduleModal
          grid={grid}
          emptySlots={emptySlots}
          onClose={() => setShowAutoConfirm(false)}
          onDone={(msg) => {
            setAutoMessage(msg);
            setShowAutoConfirm(false);
          }}
        />
      )}
    </div>
  );
}

// ---------- Grid shaping ----------

function roleKey(r: { teamId: string; name: string }) {
  return `${r.teamId}::${r.name}`;
}

/** One row per (role, slot), ordered by the event's role template order, then first appearance. */
function buildRows(grid: ScheduleGrid | undefined): GridRow[] {
  if (!grid) return [];
  const byKey = new Map<string, { roleName: string; teamName: string; maxSlots: number; sortOrder: number; firstSeen: number }>();
  let seen = 0;
  for (const o of grid.occurrences) {
    for (const r of o.roles) {
      const key = roleKey(r);
      const width = Math.max(r.slotsCount, r.assignments.length);
      const existing = byKey.get(key);
      if (existing) {
        existing.maxSlots = Math.max(existing.maxSlots, width);
        if (r.sortOrder !== null) existing.sortOrder = Math.min(existing.sortOrder, r.sortOrder);
      } else {
        byKey.set(key, { roleName: r.name, teamName: r.teamName, maxSlots: width, sortOrder: r.sortOrder ?? 10_000, firstSeen: seen++ });
      }
    }
  }
  return [...byKey.entries()]
    .sort(([, a], [, b]) => a.sortOrder - b.sortOrder || a.firstSeen - b.firstSeen)
    .flatMap(([key, r]) =>
      Array.from({ length: r.maxSlots }, (_, slotIndex) => ({
        key,
        roleName: r.roleName,
        teamName: r.teamName,
        slotIndex,
        slotsInRow: r.maxSlots,
      })),
    );
}

function countSlots(grid: ScheduleGrid | undefined) {
  let totalSlots = 0;
  let emptySlots = 0;
  for (const o of grid?.occurrences ?? []) {
    for (const r of o.roles) {
      totalSlots += r.slotsCount;
      emptySlots += Math.max(0, r.slotsCount - r.assignments.length);
    }
  }
  return { totalSlots, emptySlots };
}

// ---------- Table ----------

function ScheduleTable({
  grid,
  rows,
  onEdit,
  onEditTags,
}: {
  grid: ScheduleGrid;
  rows: GridRow[];
  onEdit: (occurrence: GridOccurrence, role: ScheduleGridRole, slotIndex: number) => void;
  onEditTags: (occurrenceId: string) => void;
}) {
  return (
    <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead>
          <tr style={{ background: 'var(--color-bg)' }}>
            <th style={{ ...headCell, textAlign: 'left', position: 'sticky', left: 0, zIndex: 2, background: 'var(--color-bg)', minWidth: 150 }}>
              Role
            </th>
            {grid.occurrences.map((o) => {
              const total = o.roles.reduce((n, r) => n + r.slotsCount, 0);
              const filled = o.roles.reduce((n, r) => n + Math.min(r.slotsCount, r.assignments.length), 0);
              return (
                <th key={o.id} style={{ ...headCell, minWidth: 140 }}>
                  <Link to={`/admin/occurrences/${o.id}`} style={{ color: 'inherit', textDecoration: 'none' }} title="Open this date's page">
                    <div>{format(new Date(o.startAt), 'EEE, MMM d')}</div>
                    <div style={{ fontWeight: 500, fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{format(new Date(o.startAt), 'h:mm a')}</div>
                  </Link>
                  <span className={`badge ${filled >= total ? 'badge-success' : 'badge-warning'}`} style={{ marginTop: 4, display: 'inline-block' }}>
                    {filled}/{total}
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          <tr style={{ borderTop: '2px solid var(--color-border)' }}>
            <th
              scope="row"
              style={{ textAlign: 'left', padding: '0.45rem 0.8rem', position: 'sticky', left: 0, background: 'var(--color-surface)', zIndex: 1, fontWeight: 600 }}
            >
              Tags
            </th>
            {grid.occurrences.map((o) => (
              <td key={o.id} style={{ padding: '0.3rem', textAlign: 'center' }}>
                <button
                  type="button"
                  onClick={() => onEditTags(o.id)}
                  title={o.dateTags.length ? `${o.dateTags.join(', ')} — click to change` : 'Add a tag for this date'}
                  aria-label={`Tags for ${format(new Date(o.startAt), 'MMMM d')}`}
                  style={{ ...cellButton, minHeight: 32, border: '1px dashed var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text-muted)' }}
                >
                  {o.dateTags.length ? <TagList tags={o.dateTags} style={{ justifyContent: 'center', maxWidth: 160 }} /> : '+ Tag'}
                </button>
              </td>
            ))}
          </tr>
          {rows.map((row) => (
            <tr key={`${row.key}#${row.slotIndex}`} style={{ borderTop: row.slotIndex === 0 ? '2px solid var(--color-border)' : '1px dashed var(--color-border)' }}>
              <th
                scope="row"
                style={{
                  textAlign: 'left',
                  padding: '0.45rem 0.8rem',
                  position: 'sticky',
                  left: 0,
                  background: 'var(--color-surface)',
                  zIndex: 1,
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                }}
              >
                {row.slotIndex === 0 ? (
                  <>
                    {row.roleName}
                    {row.slotsInRow > 1 && <span style={{ color: 'var(--color-text-faint)', fontWeight: 500 }}> #1</span>}
                    <div style={{ fontSize: '0.72rem', fontWeight: 500, color: 'var(--color-text-faint)' }}>{row.teamName}</div>
                  </>
                ) : (
                  <span style={{ color: 'var(--color-text-faint)', fontWeight: 500, paddingLeft: '0.5rem' }}>
                    {row.roleName} #{row.slotIndex + 1}
                  </span>
                )}
              </th>
              {grid.occurrences.map((o) => {
                const role = o.roles.find((r) => roleKey(r) === row.key);
                return (
                  <td key={o.id} style={{ padding: '0.3rem', textAlign: 'center' }}>
                    <GridCell role={role} slotIndex={row.slotIndex} onEdit={() => role && onEdit(o, role, row.slotIndex)} />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const headCell: React.CSSProperties = { padding: '0.6rem 0.5rem', fontSize: '0.82rem', fontWeight: 700, verticalAlign: 'top' };

function GridCell({ role, slotIndex, onEdit }: { role: ScheduleGridRole | undefined; slotIndex: number; onEdit: () => void }) {
  const width = role ? Math.max(role.slotsCount, role.assignments.length) : 0;
  if (!role || slotIndex >= width) {
    return (
      <span title="This role isn't needed on this date" style={{ color: 'var(--color-text-faint)' }}>
        –
      </span>
    );
  }
  const a = role.assignments[slotIndex];
  const isExtra = slotIndex >= role.slotsCount;

  if (!a) {
    return (
      <button type="button" onClick={onEdit} style={{ ...cellButton, border: '1px dashed var(--color-accent)', background: 'var(--color-accent-light)', color: '#9a6b00' }}>
        + Assign
      </button>
    );
  }

  const look = AVAILABILITY_LOOK[a.availability ?? 'none'];
  return (
    <button type="button" onClick={onEdit} title={`${a.userName} — ${look.title}.${a.availabilityComment ? ` Note: “${a.availabilityComment}”` : ''} Click to change.`} style={{ ...cellButton, ...look.style }}>
      <span style={{ fontWeight: 700 }}>{a.userName}</span>
      <span style={{ fontSize: '0.7rem', fontWeight: 600 }}>
        {look.label}
        {isExtra ? ' · extra' : ''}
      </span>
      {a.availabilityComment && (
        <span style={{ fontSize: '0.72rem', fontStyle: 'italic', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          “{a.availabilityComment}”
        </span>
      )}
    </button>
  );
}

const cellButton: React.CSSProperties = {
  width: '100%',
  minHeight: 44,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 2,
  padding: '0.3rem 0.4rem',
  borderRadius: 'var(--radius-sm)',
  fontFamily: 'inherit',
  fontSize: '0.85rem',
  cursor: 'pointer',
  lineHeight: 1.2,
};

const AVAILABILITY_LOOK: Record<'available' | 'unavailable' | 'none', { label: string; title: string; style: React.CSSProperties }> = {
  available: {
    label: '✓ available',
    title: 'said they can serve',
    style: { border: '1px solid var(--color-success)', background: 'var(--color-success-light)', color: 'var(--color-text)' },
  },
  none: {
    label: '? no answer',
    title: "hasn't answered for this date",
    style: { border: '1px solid var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text)' },
  },
  unavailable: {
    label: "⚠ said can't",
    title: "said they can't make this date",
    style: { border: '2px solid var(--color-danger)', background: 'var(--color-danger-light)', color: 'var(--color-text)' },
  },
};

function Legend() {
  return (
    <p style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', display: 'flex', gap: '1rem', flexWrap: 'wrap', marginTop: '0.75rem' }}>
      <span>
        <strong style={{ color: 'var(--color-success)' }}>✓ available</strong> they said they can serve
      </span>
      <span>
        <strong>? no answer</strong> they haven't answered for that date
      </span>
      <span>
        <strong style={{ color: 'var(--color-danger)' }}>⚠ said can't</strong> scheduled, but said they can't make it
      </span>
      <span>
        <strong>–</strong> role not needed that date
      </span>
    </p>
  );
}

// ---------- Cell editor ----------

const GROUPS: { key: 'available' | 'none' | 'unavailable'; title: string }[] = [
  { key: 'available', title: 'Said they can serve' },
  { key: 'none', title: "Haven't answered" },
  { key: 'unavailable', title: "Said they can't make it" },
];

function CellEditor({
  occurrence,
  role,
  slotIndex,
  onClose,
}: {
  occurrence: GridOccurrence;
  role: ScheduleGridRole;
  slotIndex: number;
  onClose: () => void;
}) {
  const { data: candidates, isLoading } = useEligibleCandidates(occurrence.id, role.id);
  const { data: allUsers } = useAdminUsers();
  const createAssignment = useCreateAssignment();
  const deleteAssignment = useDeleteAssignment();
  const updateAssignment = useUpdateAssignment();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const current: ScheduleGridAssignment | undefined = role.assignments[slotIndex];
  const inThisRole = new Set(role.assignments.map((a) => a.userId));
  const dateLabel = format(new Date(occurrence.startAt), 'EEEE, MMMM d');
  const slotLabel = role.slotsCount > 1 || slotIndex > 0 ? `${role.name} #${slotIndex + 1}` : role.name;

  const candidateIds = new Set((candidates ?? []).map((c) => c.userId));
  const others = (allUsers ?? [])
    .filter((u) => u.active && !candidateIds.has(u.id) && !inThisRole.has(u.id))
    .sort((a, b) => a.name.localeCompare(b.name));

  // Undo runs from a toast AFTER this modal has closed (unmounted). useMutation's per-call
  // callbacks (mutate(..., { onSuccess })) are skipped once the calling component unmounts, so
  // every undo step here is awaited via mutateAsync instead — those promises always settle.
  async function restore(a: ScheduleGridAssignment) {
    try {
      const restored = await createAssignment.mutateAsync({
        occurrenceId: occurrence.id,
        input: { volunteerRoleId: role.id, userId: a.userId, force: true },
      });
      if (a.status !== 'scheduled') {
        await updateAssignment.mutateAsync({ id: restored.id, occurrenceId: occurrence.id, input: { status: a.status } });
      }
    } catch (err) {
      toast(`Couldn't put ${a.userName} back: ${err instanceof Error ? err.message : 'error'}`, { variant: 'error' });
    }
  }

  async function assign(userId: string, name: string): Promise<void> {
    setBusy(true);
    let removedCurrent = false;
    let declinedOverride = false;
    try {
      // Replacing: take whoever's in this slot out first, so the slot count stays right.
      if (current) {
        await deleteAssignment.mutateAsync({ id: current.id, occurrenceId: occurrence.id });
        removedCurrent = true;
      }
      const create = (force: boolean) =>
        createAssignment.mutateAsync({ occurrenceId: occurrence.id, input: { volunteerRoleId: role.id, userId, force } });
      let created;
      try {
        created = await create(false);
      } catch (err) {
        // 409 = a soft rule (already serving another role that day, etc.) — the admin can override.
        if (!(err instanceof ApiError && err.status === 409)) throw err;
        if (!confirm(`${err.message}\n\nAssign ${name} anyway?`)) {
          declinedOverride = true;
          throw err;
        }
        created = await create(true);
      }
      const createdId = created.id;
      toast(current ? `${name} replaced ${current.userName} as ${slotLabel}` : `${name} assigned as ${slotLabel}`, {
        action: {
          label: 'Undo',
          onClick: async () => {
            await deleteAssignment.mutateAsync({ id: createdId, occurrenceId: occurrence.id });
            if (current) await restore(current);
          },
        },
      });
      onClose();
    } catch (err) {
      // Whatever went wrong after the old person was removed, put them back.
      if (removedCurrent && current) await restore(current);
      if (!declinedOverride) toast(err instanceof Error ? err.message : 'Could not assign', { variant: 'error' });
    } finally {
      setBusy(false);
    }
  }

  function remove() {
    if (!current) return;
    deleteAssignment.mutate(
      { id: current.id, occurrenceId: occurrence.id },
      {
        onSuccess: () => {
          toast(`Removed ${current.userName} from ${slotLabel}`, { action: { label: 'Undo', onClick: () => void restore(current) } });
          onClose();
        },
        onError: (err) => toast(err instanceof Error ? err.message : 'Could not remove', { variant: 'error' }),
      },
    );
  }

  const grouped = (key: 'available' | 'none' | 'unavailable') =>
    (candidates ?? []).filter((c) => !inThisRole.has(c.userId) && statusOf(c) === key);

  return (
    <Modal title={`${slotLabel} · ${dateLabel}`} onClose={onClose} width={480}>
      {current ? (
        <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.7rem 0.9rem', marginBottom: '1rem', boxShadow: 'none', background: 'var(--color-bg)' }}>
          <span>
            Now: <strong>{current.userName}</strong>{' '}
            <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>{AVAILABILITY_LOOK[current.availability ?? 'none'].label}</span>
            {current.availabilityComment && <Note text={current.availabilityComment} />}
          </span>
          <button type="button" onClick={remove} disabled={busy} className="btn btn-secondary btn-sm">
            Remove
          </button>
        </div>
      ) : (
        <p style={{ marginTop: 0, color: 'var(--color-text-muted)' }}>Nobody yet. Pick someone below — it saves right away.</p>
      )}
      {current && <p style={{ margin: '0 0 0.75rem', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>Pick someone below to replace them.</p>}

      <div style={{ maxHeight: '55vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
        {isLoading && <p>Loading…</p>}
        {GROUPS.map(({ key, title }) => {
          const list = grouped(key);
          if (list.length === 0) return null;
          return (
            <div key={key}>
              <div style={groupTitle}>{title}</div>
              {list.map((c) => (
                <CandidateButton key={c.userId} disabled={busy} onClick={() => assign(c.userId, c.name)} warn={key === 'unavailable'}>
                  <span>
                    <span style={{ fontWeight: 600 }}>{c.name}</span>
                    {c.availabilityComment && <Note text={c.availabilityComment} />}
                  </span>
                  <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                    {c.alreadyUsedInOccurrence ? 'already serving that day · ' : ''}
                    {c.recentlyServedSameEvent ? 'served last time · ' : ''}
                    served {c.assignmentCountInWindow}× recently
                  </span>
                </CandidateButton>
              ))}
            </div>
          );
        })}
        {others.length > 0 && (
          <div>
            <div style={groupTitle}>Not on the {role.teamName} team</div>
            {others.map((u) => (
              <CandidateButton key={u.id} disabled={busy} onClick={() => assign(u.id, u.name)}>
                <span>{u.name}</span>
              </CandidateButton>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function Note({ text }: { text: string }) {
  return <span style={{ display: 'block', fontSize: '0.82rem', fontStyle: 'italic', overflowWrap: 'anywhere' }}>“{text}”</span>;
}

function statusOf(c: EligibleCandidate): 'available' | 'none' | 'unavailable' {
  if (c.availabilityStatus === 'available' || (c.availabilityStatus === undefined && c.available)) return 'available';
  if (c.availabilityStatus === 'unavailable') return 'unavailable';
  return 'none';
}

const groupTitle: React.CSSProperties = {
  fontSize: '0.78rem',
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  color: 'var(--color-text-muted)',
  marginBottom: '0.35rem',
};

function CandidateButton({
  children,
  onClick,
  disabled,
  warn,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  warn?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      style={{
        width: '100%',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '0.5rem',
        textAlign: 'left',
        padding: '0.6rem 0.8rem',
        marginBottom: '0.35rem',
        borderRadius: 'var(--radius-sm)',
        border: `1px solid ${warn ? 'var(--color-danger-light)' : 'var(--color-border)'}`,
        background: 'var(--color-surface)',
        fontFamily: 'inherit',
        fontSize: '0.95rem',
        cursor: disabled ? 'wait' : 'pointer',
      }}
    >
      {children}
    </button>
  );
}

// ---------- Auto-schedule ----------

function AutoScheduleModal({
  grid,
  emptySlots,
  onClose,
  onDone,
}: {
  grid: ScheduleGrid;
  emptySlots: number;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const autoSchedule = useAutoScheduleSelected();
  const roleNames = useMemo(() => [...new Set(grid.occurrences.flatMap((o) => o.roles.map((r) => r.name)))].sort(), [grid]);
  const [chosen, setChosen] = useState<Set<string>>(new Set(roleNames));

  function toggle(name: string) {
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  function run() {
    autoSchedule.mutate(
      {
        occurrenceIds: grid.occurrences.map((o) => o.id),
        roleNames: chosen.size < roleNames.length ? [...chosen] : undefined,
      },
      {
        onSuccess: (results) => {
          const filled = results.reduce((sum, r) => sum + r.createdAssignments.length, 0);
          const gaps = results.reduce((sum, r) => sum + r.gaps.reduce((n, g) => n + (g.slotsNeeded - g.slotsFilled), 0), 0);
          onDone(
            `Filled ${filled} slot(s).` +
              (gaps > 0 ? ` ${gaps} slot(s) are still empty — not enough available people. Click those boxes to fill them by hand.` : ' Everything is staffed.'),
          );
        },
      },
    );
  }

  return (
    <Modal title="Auto-schedule empty slots?" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        <p style={{ margin: 0 }}>
          Fill the <strong>{emptySlots}</strong> empty slot(s) for <strong>{grid.event.name}</strong> across the{' '}
          {grid.occurrences.length} date(s) shown, using people who said they can serve and who've served least
          recently. <strong>Anyone already scheduled stays as they are.</strong>
        </p>
        {roleNames.length > 1 && (
          <div>
            <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.4rem' }}>Roles to fill</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
              {roleNames.map((name) => (
                <label key={name} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem' }}>
                  <input type="checkbox" checked={chosen.has(name)} onChange={() => toggle(name)} />
                  {name}
                </label>
              ))}
            </div>
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.5rem' }}>
          <button type="button" onClick={onClose} className="btn btn-secondary">
            Cancel
          </button>
          <button type="button" onClick={run} disabled={autoSchedule.isPending || chosen.size === 0} className="btn btn-primary">
            {autoSchedule.isPending ? 'Scheduling…' : 'Auto-schedule'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------- One-time events ----------

/** The spreadsheet is for repeating events; one-time events in the same range are linked here instead. */
function OneTimeEvents({ fromISO, toISO }: { fromISO: string; toISO: string }) {
  const { data: events } = useAdminEvents();
  const { data: occurrences } = useOccurrences(fromISO, toISO);
  const oneOffIds = new Set((events ?? []).filter((e) => !e.isRecurring).map((e) => e.id));
  const list = (occurrences ?? [])
    .filter((o) => oneOffIds.has(o.eventId) && o.status !== 'canceled')
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
  if (list.length === 0) return null;

  return (
    <div style={{ marginTop: '2rem' }}>
      <h3 style={{ marginBottom: '0.25rem' }}>One-time events in this range</h3>
      <p style={{ marginTop: 0, fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>Click one to schedule it on its own page.</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', maxWidth: 640 }}>
        {list.map((o) => (
          <Link
            key={o.id}
            to={`/admin/occurrences/${o.id}`}
            className="card"
            style={{ display: 'flex', justifyContent: 'space-between', padding: '0.6rem 1rem', textDecoration: 'none', color: 'inherit' }}
          >
            <span>
              <strong>{o.eventName}</strong> · {format(new Date(o.startAt), 'EEE, MMM d · h:mm a')} <TagList tags={o.tags} />
            </span>
            <span className={`badge ${o.totalSlots === 0 ? 'badge-neutral' : o.filledSlots >= o.totalSlots ? 'badge-success' : 'badge-warning'}`}>
              {o.totalSlots === 0 ? 'No roles' : `${o.filledSlots}/${o.totalSlots} filled`} →
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
