import { useEffect, useState } from 'react';
import { ArrowLeft, BellOff, CheckCheck, Trash2, X } from 'lucide-react';
import { SkelNotifs } from './Skeleton';
import { clearNotifications, deleteNotification, listNotifications, markAllNotificationsRead, markNotificationRead } from '../lib/api';
import { uid } from '../lib/id';
import { supabase } from '../lib/supabase';
import type { Notification } from '../lib/types';

const ICON: Record<string, string> = { welcome: '👋', approval: '🔐', system: '🔔', chat: '💬', account: '👤' };

export default function Notifications({ onClose, notify, onSelect }: { onClose: () => void; notify: (t: string) => void; onSelect?: (n: Notification) => void }) {
  const [rows, setRows] = useState<Notification[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try { setRows(await listNotifications()); } catch { notify('Notifications could not be loaded.'); }
    setLoaded(true);
  };

  useEffect(() => {
    void load();
    const channel = supabase.channel(`notifications-${uid()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications' }, () => { void load(); })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, []);

  const unread = rows.filter((r) => !r.read_at).length;

  const readOne = async (n: Notification) => {
    if (n.read_at) return;
    setRows((now) => now.map((r) => (r.id === n.id ? { ...r, read_at: new Date().toISOString() } : r)));
    try { await markNotificationRead(n.id); } catch { notify('That could not be saved.'); void load(); }
  };
  const readAll = async () => {
    setBusy(true);
    try { await markAllNotificationsRead(); await load(); } catch { notify('That could not be saved.'); }
    setBusy(false);
  };
  const remove = async (n: Notification) => {
    setRows((now) => now.filter((r) => r.id !== n.id));
    try { await deleteNotification(n.id); } catch { notify('That could not be removed.'); void load(); }
  };
  const clearAll = async () => {
    if (!confirm('Clear all notifications? This cannot be undone.')) return;
    setBusy(true);
    try { await clearNotifications(); setRows([]); } catch { notify('That could not be cleared.'); }
    setBusy(false);
  };

  return (
    <div className="settings-page" role="dialog" aria-modal="true" aria-label="Notifications">
      <header>
        <button className="icon" aria-label="Back" onClick={onClose}><ArrowLeft /></button>
        <h1>Notifications</h1>
        <button className="icon" aria-label="Close notifications" onClick={onClose}><X /></button>
      </header>
      <div className="settings-body">
        <div className="notif-toolbar">
          <span className="note">{unread ? `${unread} unread` : 'All caught up'}</span>
          <div className="row">
            {unread > 0 && <button className="text" disabled={busy} onClick={() => void readAll()}><CheckCheck /> Mark all read</button>}
            {rows.length > 0 && <button className="text danger" disabled={busy} onClick={() => void clearAll()}><Trash2 /> Clear</button>}
          </div>
        </div>
        {!loaded && <SkelNotifs />}
        {loaded && !rows.length && (
          <div className="notif-empty"><BellOff /><p>No notifications yet.</p><small>Updates about your account and Muxi will appear here.</small></div>
        )}
        <ul className="notif-list">
          {rows.map((n) => (
            <li key={n.id} className={n.read_at ? 'read' : 'unread'}>
              <button className="notif-main" onClick={() => { void readOne(n); onSelect?.(n); }}>
                <span className="notif-icon" aria-hidden="true">{ICON[n.type] ?? '🔔'}</span>
                <span className="notif-text">
                  <strong>{n.title}</strong>
                  {n.body && <span>{n.body}</span>}
                  <small>{new Date(n.created_at).toLocaleString()}</small>
                </span>
                {!n.read_at && <span className="dot" aria-label="Unread" />}
              </button>
              <button className="icon" aria-label={`Delete ${n.title}`} onClick={() => void remove(n)}><Trash2 /></button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
