/** Prominent "these are your teams" box above the availability questions. */
export function AnsweringFor({ teamNames, childName }: { teamNames: string[]; childName?: string }) {
  if (teamNames.length === 0) return null;
  return (
    <div
      className="card"
      style={{ marginBottom: '1.5rem', background: 'var(--color-primary-lighter)', borderLeft: '5px solid var(--color-primary)' }}
    >
      <div style={{ color: 'var(--color-text-muted)' }}>{childName ? `${childName}’s` : 'Your'} {teamNames.length > 1 ? 'teams' : 'team'}</div>
      <div style={{ fontWeight: 700, fontSize: '1.35rem', lineHeight: 1.4 }}>{teamNames.join(' · ')}</div>
    </div>
  );
}
