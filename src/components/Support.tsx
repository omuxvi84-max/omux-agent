import { useState, type FormEvent } from 'react';
import { CheckCircle2, LifeBuoy, Send } from 'lucide-react';
import { SkelList } from './Skeleton';
import { createSupportTicket } from '../lib/api';
import { supabase } from '../lib/supabase';
import type { SupportTicket } from '../lib/types';
import { useTable } from '../lib/useTable';

const CATEGORIES: [string, string][] = [
  ['general', 'General question'], ['bug', 'Something is broken'], ['account', 'Account or sign-in'],
  ['billing', 'Billing'], ['privacy', 'Privacy or data'], ['feature', 'Feature request'],
];
const STATUS_LABEL: Record<string, string> = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', closed: 'Closed' };

export default function Support({ notify }: { notify: (t: string) => void }) {
  const { rows: tickets, loaded, reload } = useTable<SupportTicket>('support_tickets', () =>
    supabase.from('support_tickets').select('id,subject,category,message,status,priority,created_at,updated_at').order('created_at', { ascending: false }).limit(100));
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState('general');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!subject.trim() || !message.trim()) return;
    setBusy(true);
    try {
      await createSupportTicket({ subject, category, message });
      setSubject(''); setMessage(''); setCategory('general');
      setSent(true);
      notify('Your request was sent to support.');
      await reload();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Your request could not be sent. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fields">
      <div className="support-intro">
        <span className="settings-icon"><LifeBuoy /></span>
        <div><strong>We are here to help</strong><small>Send a request and support will follow up.</small></div>
      </div>
      <ul className="about-list">
        <li><strong>Chat &amp; DeepThink</strong><span>Streaming answers, sources and charts</span></li>
        <li><strong>Voice</strong><span>Live conversation and read-aloud</span></li>
        <li><strong>Search &amp; YouTube</strong><span>Web results and playable videos in the thread</span></li>
        <li><strong>Files &amp; memory</strong><span>Read attachments and remember facts you approve</span></li>
        <li><strong>Google</strong><span>Calendar, Gmail, Drive and Sheets when connected</span></li>
      </ul>
      <form className="fields" onSubmit={submit}>
        <label htmlFor="support-subject">Subject<input id="support-subject" value={subject} maxLength={160} required placeholder="What do you need help with?" onChange={(e) => setSubject(e.target.value)} /></label>
        <label htmlFor="support-category">Category
          <select id="support-category" value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label htmlFor="support-message">Message<textarea id="support-message" rows={5} maxLength={4000} required placeholder="Tell us what happened, and what you expected." value={message} onChange={(e) => setMessage(e.target.value)} /></label>
        <button className="primary" disabled={busy || !subject.trim() || !message.trim()}>
          <Send /> {busy ? 'Sending…' : 'Send request'}
        </button>
        {sent && <p className="note ok" role="status"><CheckCircle2 /> Your request is with support.</p>}
      </form>
      <hr />
      <h3 className="section-title">Your requests</h3>
      {!loaded && <SkelList rows={3} label="Loading requests" />}
      {loaded && !tickets.length && <p className="empty">You have not sent any requests yet.</p>}
      <ul className="list tickets">
        {tickets.map((t) => (
          <li key={t.id}>
            <div className="main">
              <strong>{t.subject}</strong>
              <small>{t.message}</small>
              <small className="ticket-meta">
                <span className={`badge status-${t.status}`}>{STATUS_LABEL[t.status] ?? t.status}</span>
                {new Date(t.created_at).toLocaleDateString()}
              </small>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
