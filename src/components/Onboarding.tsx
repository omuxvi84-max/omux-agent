import { useState } from 'react';
import { ArrowRight, Check, Sparkles } from 'lucide-react';
import { completeOnboarding } from '../lib/api';
import Logo from './Logo';

const STEPS = [
  { title: 'Meet Muxi', body: 'A personal AI assistant that thinks ahead, decides for you, remembers what you approve, searches the web, reads your files and talks with you by voice.' },
  { title: 'Make it yours', body: 'Choose how Muxi speaks to you. You can change this any time in Settings.' },
  { title: 'You are in control', body: 'Your chats, files and memories belong to you. Export or delete them whenever you like.' },
];

const PERSONALITIES: [string, string, string][] = [
  ['balanced', 'Balanced', 'Warm, clear and practical'],
  ['focus', 'Short and direct', 'Leads with the answer'],
  ['coach', 'Encouraging coach', 'Helps you see the next step'],
  ['creative', 'Creative', 'Offers unexpected angles'],
  ['professional', 'Professional', 'Polished and structured'],
];

export default function Onboarding({ name, onDone }: { name: string; onDone: () => void }) {
  const [step, setStep] = useState(0);
  const [displayName, setDisplayName] = useState(name);
  const [personality, setPersonality] = useState('balanced');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  const finish = async () => {
    setBusy(true);
    setError('');
    try {
      await completeOnboarding({ displayName: displayName.trim() || name, personality, timezone });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save your setup. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const last = step === STEPS.length - 1;
  return (
    <div className="onboard">
      <div className="onboard-top">
        <Logo size={34} />
        <span>Muxi</span>
        <button className="text" onClick={() => void finish()} disabled={busy}>Skip</button>
      </div>
      <div className="onboard-body" key={step}>
        {step === 0 && (
          <>
            <div className="onboard-art"><Sparkles /></div>
            <h1>{STEPS[0].title}</h1>
            <p>{STEPS[0].body}</p>
          </>
        )}
        {step === 1 && (
          <>
            <h1>{STEPS[1].title}</h1>
            <p>{STEPS[1].body}</p>
            <label className="field" htmlFor="onboard-name">What should Muxi call you?
              <input id="onboard-name" value={displayName} maxLength={100} autoComplete="name" placeholder="Your name" onChange={(e) => setDisplayName(e.target.value)} />
            </label>
            <div className="choice-grid" role="radiogroup" aria-label="Personality">
              {PERSONALITIES.map(([id, label, hint]) => (
                <button key={id} type="button" role="radio" aria-checked={personality === id}
                  className={personality === id ? 'choice on' : 'choice'} onClick={() => setPersonality(id)}>
                  <strong>{label}</strong><small>{hint}</small>
                  {personality === id && <Check className="choice-tick" />}
                </button>
              ))}
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <div className="onboard-art"><Check /></div>
            <h1>{STEPS[2].title}</h1>
            <p>{STEPS[2].body}</p>
            <ul className="onboard-points">
              <li>Chats are private to your account</li>
              <li>Memory can be turned off or cleared</li>
              <li>Download or delete your data in Settings</li>
            </ul>
          </>
        )}
        {error && <p className="note bad" role="alert">{error}</p>}
      </div>
      <div className="onboard-foot">
        <div className="dots" aria-hidden="true">{STEPS.map((_, i) => <i key={i} className={i === step ? 'on' : ''} />)}</div>
        <button className="primary" disabled={busy} onClick={() => (last ? void finish() : setStep(step + 1))}>
          {busy ? 'Setting up…' : last ? 'Start chatting' : 'Continue'} <ArrowRight />
        </button>
      </div>
    </div>
  );
}
