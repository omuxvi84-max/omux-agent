import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { apiBaseUrl, supabase, supabaseConfigured } from "./lib/supabase";
import { LIVE_CAPABILITIES, streamChat, type Message, type ToolChip } from "./lib/api";

type Convo = { id: string; title: string; last_message_at: string } & Record<string, unknown>;
type Approval = { id: string; tool_id: string; status: string; summary: string | null; destination: string | null; decision: string | null } & Record<string, unknown>;
type Memory = { id: string; title: string | null; memory_key: string; content: string | null; memory_value: string } & Record<string, unknown>;
type Counts = { conversations: number | null; messages: number | null; tasks: number | null; agent_events: number | null; approvals: number | null; memories: number | null };
const BLANK: Counts = { conversations: null, messages: null, tasks: null, agent_events: null, approvals: null, memories: null };

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authPending, setAuthPending] = useState(false);

  const [conversations, setConversations] = useState<Convo[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [counts, setCounts] = useState<Counts>(BLANK);
  const [dataError, setDataError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tab, setTab] = useState<"chats" | "approvals" | "memories">("chats");

  const [draft, setDraft] = useState("");
  const [modelKey, setModelKey] = useState<"core" | "reasoner">("core");
  const [sending, setSending] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [chips, setChips] = useState<ToolChip[]>([]);
  const [runError, setRunError] = useState<string | null>(null);

  const user: User | null = session?.user ?? null;
  const gatewayReady = Boolean(apiBaseUrl && supabaseConfigured);

  useEffect(() => {
    if (!supabase) { setAuthLoading(false); return; }
    void supabase.auth.getSession().then(({ data }) => { setSession(data.session); setAuthLoading(false); });
    const { data: listener } = supabase.auth.onAuthStateChange((_e, next) => setSession(next));
    return () => listener.subscription.unsubscribe();
  }, []);

  const loadAccount = useCallback(async (u: User) => {
    if (!supabase) return;
    setDataError(null);
    const [c, t, e, a, m] = await Promise.all([
      supabase.from("conversations").select("*").eq("user_id", u.id).order("last_message_at", { ascending: false }).limit(50),
      supabase.from("tasks").select("*", { count: "exact", head: true }).eq("user_id", u.id),
      supabase.from("agent_events").select("*", { count: "exact", head: true }).eq("user_id", u.id),
      supabase.from("approvals").select("*").eq("user_id", u.id).order("created_at", { ascending: false }).limit(50),
      supabase.from("memories").select("*").eq("user_id", u.id).order("created_at", { ascending: false }).limit(50),
    ]);
    if (c.error) { setDataError(c.error.message); return; }
    const rows = (c.data ?? []) as Convo[];
    setConversations(rows);
    setApprovals((a.data ?? []) as Approval[]);
    setMemories((m.data ?? []) as Memory[]);
    setCounts({ conversations: rows.length, messages: null, tasks: t.count, agent_events: e.count, approvals: a.count ?? (a.data ?? []).length, memories: m.count ?? (m.data ?? []).length });
    setSelectedId((cur) => cur && rows.some((r) => r.id === cur) ? cur : rows[0]?.id ?? null);
  }, []);

  const loadMessages = useCallback(async (u: User, id: string | null) => {
    if (!supabase) return;
    if (!id) { setMessages([]); setCounts((p) => ({ ...p, messages: null })); return; }
    const r = await supabase.from("messages").select("*").eq("user_id", u.id).eq("conversation_id", id).order("created_at", { ascending: true }).limit(100);
    if (r.error) { setDataError(r.error.message); return; }
    const rows = (r.data ?? []) as Message[];
    setMessages(rows);
    setCounts((p) => ({ ...p, messages: rows.length }));
  }, []);

  useEffect(() => {
    if (user) void loadAccount(user);
    else { setConversations([]); setMessages([]); setApprovals([]); setMemories([]); setSelectedId(null); setCounts(BLANK); }
  }, [user, loadAccount]);

  useEffect(() => { if (user) void loadMessages(user, selectedId); }, [user, selectedId, loadMessages]);

  async function handleAuth(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setAuthError(null); setAuthPending(true);
    const r = mode === "signup"
      ? await supabase.auth.signUp({ email, password })
      : await supabase.auth.signInWithPassword({ email, password });
    if (r.error) setAuthError(r.error.message);
    setAuthPending(false);
  }

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    const content = draft.trim();
    if (!content || !user || !apiBaseUrl || !supabase || !session) return;
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
    if (!anonKey) { setRunError("VITE_SUPABASE_ANON_KEY is missing from this deployment."); return; }
    setSending(true); setRunError(null); setStreamText(""); setChips([]);
    let activeConversationId = selectedId;
    try {
      await streamChat({
        baseUrl: apiBaseUrl, anonKey, accessToken: session.access_token,
        content, conversationId: selectedId, modelKey,
        onEvent: (evt) => {
          if (evt.type === "ready") {
            const id = evt.conversationId ?? evt.conversation_id;
            if (id) { activeConversationId = id; setSelectedId(id); }
          } else if (evt.type === "delta") {
            setStreamText((p) => p + (evt.delta ?? evt.text ?? ""));
          } else if (evt.type === "tool") {
            setChips((p) => [...p, { tool: evt.tool, status: evt.status, summary: evt.summary }]);
          } else if (evt.type === "error") {
            setRunError(evt.error);
          }
        },
      });
      setDraft("");
      await loadAccount(user);
      await loadMessages(user, activeConversationId);
    } catch (err) {
      setRunError(err instanceof Error ? err.message : "The agent could not complete this reply.");
      await loadMessages(user, activeConversationId);
    } finally { setSending(false); setStreamText(""); setChips([]); }
  }

  async function decideApproval(a: Approval, decision: "approved" | "rejected") {
    if (!supabase || !user) return;
    setActionError(null);
    const r = await supabase.from("approvals").update({ status: decision, decision, decided_at: new Date().toISOString() }).eq("id", a.id).eq("user_id", user.id);
    if (r.error) setActionError(r.error.message); else await loadAccount(user);
  }

  async function deleteMemory(id: string) {
    if (!supabase || !user) return;
    setActionError(null);
    const r = await supabase.from("memories").delete().eq("id", id).eq("user_id", user.id);
    if (r.error) setActionError(r.error.message); else await loadAccount(user);
  }

  const pending = approvals.filter((a) => a.status === "pending").length;
  const active = conversations.find((c) => c.id === selectedId);
  const phases = ["Backend foundation", "Infrastructure", "Auth & users", "Provider AI", "Agent core", "Tools & approvals"];

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">OM</div>
          <div><h1>OMUX Agent</h1><p>Personal AI assistant · live Supabase Edge Function gateway</p></div>
        </div>
        <div className="topbar-actions">
          <span className={`pill ${gatewayReady ? "ok" : "warn"}`}>Gateway: {gatewayReady ? "configured" : "missing config"}</span>
          <span className="pill ok">Supabase: configured</span>
          {user ? <><span className="muted small">{user.email}</span><button className="ghost" onClick={() => void supabase?.auth.signOut()}>Sign out</button></> : null}
        </div>
      </header>

      {!supabaseConfigured ? (
        <main className="notice"><h2>Supabase configuration required</h2><p>Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.</p></main>
      ) : authLoading ? (
        <main className="notice">Loading session…</main>
      ) : !user ? (
        <main className="auth-layout">
          <section className="card">
            <div className="tabs">
              <button className={mode === "signin" ? "active" : ""} onClick={() => { setMode("signin"); setAuthError(null); }}>Sign in</button>
              <button className={mode === "signup" ? "active" : ""} onClick={() => { setMode("signup"); setAuthError(null); }}>Create account</button>
            </div>
            <h2>{mode === "signin" ? "Welcome back" : "Create your OMUX account"}</h2>
            <p className="muted">Supabase Auth secures your account. Conversations, memories, tasks, and approvals are row-level isolated.</p>
            <form onSubmit={handleAuth} className="stack">
              <label>Email<input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></label>
              <label>Password<input type="password" required minLength={8} autoComplete={mode === "signin" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" /></label>
              {authError ? <p className="error-box">{authError}</p> : null}
              <button className="primary" disabled={authPending}>{authPending ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}</button>
            </form>
          </section>
          <section className="card">
            <h2>Build progress</h2>
            <ul className="phase-list">{phases.map((label, i) => <li key={label}><span className="phase-name">Phase {i + 1}</span><span>{label}</span><span className="phase-state">Live</span></li>)}</ul>
            <h3>Declared capabilities</h3>
            <ul className="contract">{LIVE_CAPABILITIES.capabilities.map((c) => <li key={c.name}><strong>{c.name}</strong> ({c.risk}) — {c.description}</li>)}</ul>
            <h3>Hard limitations</h3>
            <ul className="contract limits">{LIVE_CAPABILITIES.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
          </section>
        </main>
      ) : (
        <main className="workspace">
          <aside className="card sidebar">
            <div className="tabs compact">
              <button className={tab === "chats" ? "active" : ""} onClick={() => setTab("chats")}>Chats</button>
              <button className={tab === "approvals" ? "active" : ""} onClick={() => setTab("approvals")}>Approvals ({pending})</button>
              <button className={tab === "memories" ? "active" : ""} onClick={() => setTab("memories")}>Memories</button>
            </div>
            {dataError ? <p className="error-box">{dataError}</p> : null}
            {actionError ? <p className="error-box">{actionError}</p> : null}

            {tab === "chats" ? <>
              <button className="ghost full" onClick={() => setSelectedId(null)}>+ New conversation</button>
              <ul className="convo-list">{conversations.map((c) => (
                <li key={c.id}><button className={selectedId === c.id ? "convo active" : "convo"} onClick={() => setSelectedId(c.id)}>
                  <span>{c.title}</span><span className="small">{c.last_message_at ? new Date(c.last_message_at).toLocaleString() : ""}</span>
                </button></li>
              ))}</ul>
              {conversations.length === 0 ? <p className="muted small">No conversations yet. Start one below.</p> : null}
            </> : null}

            {tab === "approvals" ? <div className="side-list">{approvals.length === 0
              ? <p className="muted small">No staged actions. High-impact actions appear here for your review.</p>
              : approvals.map((a) => <article key={a.id} className="side-item">
                <div className="side-head"><strong>{a.tool_id}</strong><span className="pill">{a.status}</span></div>
                <p className="small">{a.summary || `Destination: ${a.destination ?? "n/a"}`}</p>
                {a.status === "pending"
                  ? <div className="row"><button className="ghost" onClick={() => void decideApproval(a, "approved")}>Approve</button><button className="ghost" onClick={() => void decideApproval(a, "rejected")}>Reject</button></div>
                  : <p className="small">Decision recorded: {a.decision ?? a.status}</p>}
              </article>)}</div> : null}

            {tab === "memories" ? <div className="side-list">{memories.length === 0
              ? <p className="muted small">No saved memories yet. Ask the agent to remember something.</p>
              : memories.map((m) => <article key={m.id} className="side-item">
                <div className="side-head"><strong>{m.title || m.memory_key}</strong><button className="ghost tiny" onClick={() => void deleteMemory(m.id)}>Delete</button></div>
                <p className="small">{m.content || m.memory_value}</p>
              </article>)}</div> : null}

            <div className="sidebar-section">
              <h3>Live account data</h3>
              <dl className="stats">
                {(["conversations", "messages", "tasks", "agent_events", "approvals", "memories"] as const).map((k) => (
                  <div key={k}><dt>{k.replace("_", " ")}</dt><dd>{counts[k] ?? "—"}</dd></div>
                ))}
              </dl>
            </div>
          </aside>

          <section className="card chat-panel">
            <div className="chat-head">
              <div><h2>{active?.title ?? "New conversation"}</h2><p className="muted small">{active ? `Conversation ${active.id.slice(0, 8)}` : "Send a message to create a persisted conversation."}</p></div>
              <label className="model-select">Model<select value={modelKey} onChange={(e) => setModelKey(e.target.value as "core" | "reasoner")}><option value="core">core</option><option value="reasoner">reasoner</option></select></label>
            </div>
            <div className="message-list">
              {messages.length === 0 && !streamText && chips.length === 0
                ? <div className="empty"><h3>Ready when you are</h3><p className="muted">The live gateway streams responses and uses reviewed tools: memory, tasks, read-only research skills, and staged actions that always await your approval.</p></div>
                : <>
                  {messages.map((m) => <article key={m.id} className={`message ${m.role} ${m.status !== "complete" ? "failed" : ""}`}>
                    <div className="msg-head"><strong>{m.role === "user" ? "You" : "OMUX Agent"}</strong><span>{m.status}</span></div>
                    <div className="msg-body">{m.content || (m.status === "error" ? "No response produced." : "")}</div>
                    {Array.isArray(m.metadata) && m.metadata.length > 0 ? <div className="chips">{m.metadata.map((c, i) => <span className="chip" key={`${c.tool}-${i}`}>{c.tool}: {c.status}</span>)}</div> : null}
                    {m.error ? <div className="small">error: {m.error}</div> : null}
                    {m.model ? <div className="small">model: {m.model}</div> : null}
                  </article>)}
                  {sending ? <article className="message assistant">
                    <div className="msg-head"><strong>OMUX Agent</strong><span>streaming</span></div>
                    <div className="msg-body">{streamText || "Working…"}</div>
                    {chips.length > 0 ? <div className="chips">{chips.map((c, i) => <span className="chip" key={`${c.tool}-${i}`}>{c.tool}: {c.status} — {c.summary}</span>)}</div> : null}
                  </article> : null}
                </>}
            </div>
            {runError ? <p className="error-box">{runError}</p> : null}
            <form className="composer" onSubmit={handleSend}>
              <textarea rows={2} value={draft} onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void handleSend(e); } }}
                placeholder={gatewayReady ? "Message OMUX Agent… (Enter to send, Shift+Enter for newline)" : "Gateway not configured"}
                disabled={sending || !gatewayReady} />
              <button className="primary" disabled={sending || !draft.trim() || !gatewayReady}>{sending ? "Running…" : "Send"}</button>
            </form>
          </section>

          <aside className="card info-panel">
            <h2>Capability contract</h2>
            <p className="muted small">Live gateway: {LIVE_CAPABILITIES.endpoint}</p>
            <ul className="contract">{LIVE_CAPABILITIES.capabilities.map((c) => <li key={c.name}><strong>{c.name}</strong> — {c.description}</li>)}</ul>
            <h3>Hard limitations</h3>
            <ul className="contract limits">{LIVE_CAPABILITIES.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
            <div className="sidebar-section"><h3>Phases 1–6</h3>
              <ul className="phase-list compact">{phases.map((label, i) => <li key={label}><span className="phase-name">Phase {i + 1}</span><span>{label}</span></li>)}</ul>
            </div>
          </aside>
        </main>
      )}
    </div>
  );
}
