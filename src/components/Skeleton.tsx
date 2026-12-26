type Props = { className?: string; label?: string };

export function Skeleton({ className = '' }: { className?: string }) {
  return <i className={`skel ${className}`} aria-hidden="true" />;
}

export function SkelChats({ rows = 6 }: { rows?: number }) {
  return (
    <ul className="chats" aria-busy="true" aria-label="Loading chats">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="skel-chat"><Skeleton /><Skeleton className="short" /></li>
      ))}
    </ul>
  );
}

export function SkelMessages() {
  return (
    <div className="thread" aria-busy="true" aria-label="Loading messages">
      <div className="skel-msg user"><Skeleton /><Skeleton className="short" /></div>
      <div className="skel-msg"><Skeleton /><Skeleton /><Skeleton className="med" /></div>
      <div className="skel-msg user"><Skeleton className="med" /></div>
      <div className="skel-msg"><Skeleton /><Skeleton className="short" /></div>
    </div>
  );
}

export function SkelList({ rows = 4, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <ul className="list" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="skel-row"><span className="main"><Skeleton /><Skeleton className="short" /></span></li>
      ))}
    </ul>
  );
}

export function SkelCards({ n = 4, label = 'Loading' }: { n?: number; label?: string }) {
  return (
    <div className="choice-grid" aria-busy="true" aria-label={label}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="choice skel-card"><Skeleton className="med" /><Skeleton className="short" /></div>
      ))}
    </div>
  );
}

export function SkelForm({ label = 'Loading' }: Props) {
  return (
    <div className="fields skel-form" aria-busy="true" aria-label={label}>
      <Skeleton className="skel-avatar big" />
      <Skeleton className="skel-field" />
      <Skeleton className="skel-field" />
      <Skeleton className="skel-field" />
      <Skeleton className="skel-field" />
    </div>
  );
}

export function SkelAccount() {
  return (
    <div className="settings-account" aria-busy="true" aria-label="Loading profile">
      <Skeleton className="skel-avatar" />
      <div className="skel-stack grow"><Skeleton className="med" /><Skeleton className="short" /></div>
    </div>
  );
}

export function SkelNotifs({ rows = 5 }: { rows?: number }) {
  return (
    <ul className="notif-list" aria-busy="true" aria-label="Loading notifications">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="skel-notif"><Skeleton className="skel-avatar" /><span className="main"><Skeleton /><Skeleton className="short" /></span></li>
      ))}
    </ul>
  );
}
