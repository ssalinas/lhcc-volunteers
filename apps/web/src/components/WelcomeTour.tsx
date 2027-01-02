import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useSession } from '../auth/client.js';
import { useMarkTourSeen, useMyProfile } from '../api/hooks.js';

const STEPS = [
  {
    path: null, // stay on whatever page they arrived at
    title: 'Welcome!',
    body: 'This is where you see the schedule, say which dates you can serve, and choose your teams. Would you like a quick look around?',
  },
  {
    path: '/',
    title: 'Calendar',
    body: "This shows what's coming up. Dates you're scheduled to serve are in solid blue. Tap any event to see who is serving.",
  },
  {
    path: '/availability',
    title: 'Availability',
    body: "For each date, tap Available or Unavailable. Your answer saves right away, and you can add a note, like 'I have to leave early'. If you don't answer, you won't be scheduled for that date.",
  },
  {
    path: '/teams',
    title: 'Teams',
    body: 'Tap Join on each team you would like to serve with. You are only scheduled for teams you belong to, and you can leave a team here too.',
  },
];

// Pages reachable from email links without using the app itself; no tour on top of these.
const NO_TOUR_PATHS = ['/login', '/respond', '/signin-link'];

/** Skippable walk through the volunteer tabs, shown once to each non-admin. */
export function WelcomeTour() {
  const { data } = useSession();
  const { pathname } = useLocation();
  const user = data?.user as { id: string; active?: boolean } | undefined;
  if (!user || user.active === false || NO_TOUR_PATHS.includes(pathname)) return null;
  return <Tour key={user.id} userId={user.id} />;
}

function Tour({ userId }: { userId: string }) {
  const { data: me } = useMyProfile();
  const markSeen = useMarkTourSeen();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [closed, setClosed] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  const show = !closed && !!me && me.id === userId && me.role !== 'admin' && !me.tourSeenAt;

  // Move focus into the card so keyboard and screen-reader users start there.
  useEffect(() => {
    if (show) cardRef.current?.focus();
  }, [show, step]);

  if (!show) return null;

  const { title, body, path } = STEPS[step];
  // The Availability page only covers your own dates, so tell parents where their child's are.
  const children = path === '/availability' ? (me?.childNames ?? []) : [];
  const childList = new Intl.ListFormat('en-US').format(children);
  const isFirst = step === 0;
  const isLast = step === STEPS.length - 1;

  function goTo(next: number) {
    setStep(next);
    const { path } = STEPS[next];
    if (path) navigate(path);
  }

  function finish() {
    setClosed(true);
    markSeen.mutate();
  }

  return (
    <div className="tour-overlay">
      <div ref={cardRef} className="card tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title" tabIndex={-1}>
        {!isFirst && (
          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
            Step {step} of {STEPS.length - 1}
          </div>
        )}
        <h2 id="tour-title">{title}</h2>
        <p style={{ marginTop: 0 }}>{body}</p>
        {children.length > 0 && (
          <p>
            <strong>For {childList}:</strong> this page is just your own dates. To answer for your{' '}
            {children.length > 1 ? 'children' : 'child'}, tap the buttons with their name in our reminder emails. No
            sign-in needed.
          </p>
        )}
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
          {!isLast ? (
            <button type="button" className="btn btn-secondary" onClick={finish}>
              Skip tour
            </button>
          ) : (
            <span />
          )}
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            {step > 1 && (
              <button type="button" className="btn btn-secondary" onClick={() => goTo(step - 1)}>
                Back
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={() => (isLast ? finish() : goTo(step + 1))}>
              {isFirst ? 'Show me around' : isLast ? 'Done' : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
