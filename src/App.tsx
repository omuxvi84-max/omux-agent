import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { apiBaseUrl, supabase, supabaseConfigured } from "./lib/supabase";
import {
  ApiError,
  fetchCapabilities,
  runAgent,
  type CapabilitiesResponse,
  type Conversation,
  type Message,
} from "./lib/api";

const DECLARED_CAPABILITIES: CapabilitiesResponse = {
  capabilities: [
    {
      name: "converse",
      description: "Respond conversationally using configured AI providers with capability-aware fallback.",
      available: true,
    },
    {
      name: "plan",
      description: "Decompose a request into a bounded internal plan of at most six steps.",
      available: true,
    },
    {
      name: "clarify",
      description: "Ask the user a clarifying question when a request is ambiguous.",
      available: true,
    },
  ],
  limitations: [
    "External tools and API integrations are not enabled.",
    "Autonomous external actions and approval-gated execution are not enabled.",
    "Long-term or semantic memory is not enabled; only recent conversation context is used.",
    "Voice streaming is not enabled.",
    "Model-generated text never grants authorization or proves an action occurred.",
  ],
};

const PHASES = [
  { name: "Phase 1", label: "Backend foundation", state: "Complete" },
  { name: "Phase 2", label: "Infrastructure & workers", state: "Complete" },
  { name: "Phase 3", label: "Supabase Auth & users", state: "Complete" },
  { name: "Phase 4", label: "Provider-independent AI", state: "Complete" },
  { name: "Phase 5", label: "Core agent intelligence", state: "Complete" },
];

interface Counts {
  conversations: number | null;
  messages: number | null;
  tasks: number | null;
  agent_events: number | null;
  model_usage: number | null;
}

const EMPTY_COUNTS: Counts = {
  conversations: null,
  messages: null,
  tasks: null,
  agent_events: null,
  model_usage: null,
};

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authPending, setAuthPending] = useState(false);

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [counts, setCounts] = useState<Counts>(EMPTY_COUNTS);
  const [dataError, setDataError] = useState<string | null>(null);

  const [capabilities, setCapabilities] = useState<CapabilitiesResponse>(DECLARED_CAPABILITIES);
  const [backendState, setBackendState] = useState<"idle" | "live" | "unconfigured" | "error">(
    apiBaseUrl ? "idle" : "unconfigured",
  );
  const [backendDetail, setBackendDetail] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<{
    status: string;
    provider: string;
    model: string;
    steps: number;
  } | null>(null);

  const user: User | null = session?.user ?? null;

  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return;
    }
    void supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthLoading(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  const loadUserData = useCallback(async (activeUser: User) => {
    if (!supabase) return;
    setDataError(null);
    const [convoResult, tasksCount, eventsCount, usageCount] = await Promise.all([
      supabase
        .from("conversations")
        .select("*")
        .eq("user_id", activeUser.id)
        .order("last_message_at", { ascending: false })
        .limit(50),
      supabase.from("tasks").select("*", { count: "exact", head: true }).eq("user_id", activeUser.id),
      supabase
        .from("agent_events")
        .select("*", { count: "exact", head: true })
        .eq("user_id", activeUser.id),
      supabase
        .from("model_usage")
        .select("*", { count: "exact", head: true })
        .eq("user_id", activeUser.id),
    ]);
    if (convoResult.error) {
      setDataError(convoResult.error.message);
      return;
    }
    const rows = (convoResult.data ?? []) as Conversation[];
    setConversations(rows);
    setCounts({
      conversations: rows.length,
      messages: null,
      tasks: tasksCount.count,
      agent_events: eventsCount.count,
      model_usage: usageCount.count,
    });
    setSelectedId((current) => current ?? rows[0]?.id ?? null);
  }, []);

  const loadMessages = useCallback(async (activeUser: User, conversationId: string | null) => {
    if (!supabase) return;
    if (!conversationId) {
      setMessages([]);
      setCounts((prev) => ({ ...prev, messages: null }));
      return;
    }
    const result = await supabase
      .from("messages")
      .select("*")
      .eq("user_id", activeUser.id)
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true })
      .limit(100);
    if (result.error) {
      setDataError(result.error.message);
      return;
    }
    const rows = (result.data ?? []) as Message[];
    setMessages(rows);
    setCounts((prev) => ({ ...prev, messages: rows.length }));
  }, []);

  useEffect(() => {
    if (user) void loadUserData(user);
    else {
      setConversations([]);
      setMessages([]);
      setSelectedId(null);
      setCounts(EMPTY_COUNTS);
    }
  }, [user, loadUserData]);

  useEffect(() => {
    if (user) void loadMessages(user, selectedId);
  }, [user, selectedId, loadMessages]);

  useEffect(() => {
    if (!user || !apiBaseUrl) return;
    let active = true;
    const token = session?.access_token;
    if (!token) return;
    void fetchCapabilities(apiBaseUrl, token)
      .then((result) => {
        if (active) {
          setCapabilities(result);
          setBackendState("live");
          setBackendDetail(null);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setBackendState("error");
          setBackendDetail(error instanceof ApiError ? error.message : "Backend unavailable.");
        }
      });
    return () => {
      active = false;
    };
  }, [user, session?.access_token]);

  async function handleAuth(event: FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    setAuthError(null);
    setAuthPending(true);
    const result =
      authMode === "signup"
        ? await supabase.auth.signUp({ email, password })
        : await supabase.auth.signInWithPassword({ email, password });
    if (result.error) setAuthError(result.error.message);
    setAuthPending(false);
  }

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || !user || !apiBaseUrl) return;
    setSending(true);
    setRunError(null);
    setLastRun(null);
    try {
      const token = session?.access_token;
      if (!token) throw new ApiError(401, "No active session.");
      const result = await runAgent(apiBaseUrl, token, {
        message,
        conversation_id: selectedId ?? undefined,
      });
      setSelectedId(result.conversation_id);
      setLastRun({
        status: result.status,
        provider: result.provider,
        model: result.model,
        steps: result.steps.length,
      });
      setDraft("");
      setBackendState("live");
      setBackendDetail(null);
      await Promise.all([loadUserData(user), loadMessages(user, result.conversation_id)]);
    } catch (error) {
      setRunError(error instanceof Error ? error.message : "Agent run failed.");
      await loadMessages(user, selectedId);
    } finally {
      setSending(false);
    }
  }

  const selectedConversation = useMemo(
    () => conversations.find((item) => item.id === selectedId) ?? null,
    [conversations, selectedId],
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            OM
          </div>
          <div>
            <h1>OMUX Agent</h1>
            <p>Personal AI assistant · Phase 5 console</p>
          </div>
        </div>
        <div className="topbar-actions">
          <span className={`status-pill ${backendState === "live" ? "ok" : "warn"}`}>
            API: {backendState === "live" ? "connected" : backendState}
          </span>
          {supabase && (
            <span className="status-pill ok">Supabase: configured</span>
          )}
          {user ? (
            <>
              <span className="user-email">{user.email}</span>
              <button
                type="button"
                className="ghost-button"
                onClick={() => void supabase?.auth.signOut()}
              >
                Sign out
              </button>
            </>
          ) : null}
        </div>
      </header>

      {!supabaseConfigured ? (
        <main className="notice">
          <h2>Supabase configuration required</h2>
          <p>
            Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> for this
            deployment to enable authentication and live data access.
          </p>
        </main>
      ) : authLoading ? (
        <main className="notice">Loading session…</main>
      ) : !user ? (
        <main className="auth-layout">
          <section className="card auth-card">
            <div className="tabs" role="tablist">
              <button
                type="button"
                className={authMode === "signin" ? "active" : ""}
                onClick={() => {
                  setAuthMode("signin");
                  setAuthError(null);
                }}
              >
                Sign in
              </button>
              <button
                type="button"
                className={authMode === "signup" ? "active" : ""}
                onClick={() => {
                  setAuthMode("signup");
                  setAuthError(null);
                }}
              >
                Create account
              </button>
            </div>
            <h2>{authMode === "signin" ? "Welcome back" : "Create your OMUX account"}</h2>
            <p className="muted">
              Authentication is handled by Supabase Auth. Your conversations and tasks are
              row-level isolated to your account.
            </p>
            <form onSubmit={handleAuth} className="stack">
              <label>
                Email
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete={authMode === "signin" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="At least 8 characters"
                />
              </label>
              {authError ? <p className="error-box">{authError}</p> : null}
              <button type="submit" className="primary-button" disabled={authPending}>
                {authPending
                  ? "Please wait…"
                  : authMode === "signin"
                    ? "Sign in"
                    : "Create account"}
              </button>
            </form>
          </section>

          <section className="card overview-card">
            <h2>Build progress</h2>
            <ul className="phase-list">
              {PHASES.map((phase) => (
                <li key={phase.name}>
                  <span className="phase-name">{phase.name}</span>
                  <span>{phase.label}</span>
                  <span className="phase-state">{phase.state}</span>
                </li>
              ))}
            </ul>
            <h3>Declared capabilities</h3>
            <ul className="capability-list">
              {DECLARED_CAPABILITIES.capabilities.map((cap) => (
                <li key={cap.name}>
                  <strong>{cap.name}</strong> — {cap.description}
                </li>
              ))}
            </ul>
            <h3>Hard limitations</h3>
            <ul className="limitation-list">
              {DECLARED_CAPABILITIES.limitations.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        </main>
      ) : (
        <main className="workspace">
          <aside className="card sidebar">
            <div className="sidebar-head">
              <h2>Conversations</h2>
              <span className="count">{counts.conversations ?? 0}</span>
            </div>
            <button
              type="button"
              className="ghost-button full"
              onClick={() => setSelectedId(null)}
            >
              + New conversation
            </button>
            {dataError ? <p className="error-box">{dataError}</p> : null}
            <ul className="conversation-list">
              {conversations.map((conversation) => (
                <li key={conversation.id}>
                  <button
                    type="button"
                    className={selectedId === conversation.id ? "conversation active" : "conversation"}
                    onClick={() => setSelectedId(conversation.id)}
                  >
                    <span className="conversation-title">{conversation.title}</span>
                    <span className="conversation-meta">
                      {new Date(conversation.last_message_at).toLocaleString()}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {conversations.length === 0 ? (
              <p className="muted small">No conversations yet. Start one below.</p>
            ) : null}

            <div className="sidebar-section">
              <h3>Live account data</h3>
              <dl className="stat-grid">
                <div>
                  <dt>Conversations</dt>
                  <dd>{counts.conversations ?? "—"}</dd>
                </div>
                <div>
                  <dt>Messages</dt>
                  <dd>{counts.messages ?? "—"}</dd>
                </div>
                <div>
                  <dt>Tasks</dt>
                  <dd>{counts.tasks ?? "—"}</dd>
                </div>
                <div>
                  <dt>Agent events</dt>
                  <dd>{counts.agent_events ?? "—"}</dd>
                </div>
                <div>
                  <dt>Model usage</dt>
                  <dd>{counts.model_usage ?? "—"}</dd>
                </div>
              </dl>
            </div>
          </aside>

          <section className="card chat-panel">
            <div className="chat-head">
              <div>
                <h2>{selectedConversation?.title ?? "New conversation"}</h2>
                <p className="muted small">
                  {selectedConversation
                    ? `Conversation ${selectedConversation.id.slice(0, 8)} · model ${selectedConversation.model_key}`
                    : "Send a message to create a persisted conversation through the agent runtime."}
                </p>
              </div>
            </div>

            <div className="message-list">
              {messages.length === 0 ? (
                <div className="empty-state">
                  <h3>Ready when you are</h3>
                  <p className="muted">
                    The agent runtime plans and executes bounded internal steps using configured
                    AI providers. External tools and autonomous actions are not enabled.
                  </p>
                </div>
              ) : (
                messages.map((message) => (
                  <article
                    key={message.id}
                    className={`message ${message.role} ${message.status !== "complete" ? `status-${message.status}` : ""}`}
                  >
                    <div className="message-head">
                      <strong>{message.role === "user" ? "You" : "OMUX Agent"}</strong>
                      <span>{message.status}</span>
                    </div>
                    <div className="message-body">
                      {message.content || (message.status === "failed" ? "No response produced." : "")}
                    </div>
                    {message.model ? <div className="message-meta">model: {message.model}</div> : null}
                  </article>
                ))
              )}
            </div>

            {runError ? <p className="error-box">{runError}</p> : null}
            {lastRun ? (
              <p className="run-meta">
                Run {lastRun.status} · {lastRun.provider}/{lastRun.model} · {lastRun.steps} plan
                steps
              </p>
            ) : null}
            {backendDetail ? <p className="error-box">{backendDetail}</p> : null}

            <form className="composer" onSubmit={handleSend}>
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void handleSend(event);
                  }
                }}
                rows={2}
                placeholder={
                  apiBaseUrl
                    ? "Message OMUX Agent… (Enter to send, Shift+Enter for newline)"
                    : "Agent runtime API not configured (VITE_API_BASE_URL)"
                }
                disabled={sending || !apiBaseUrl}
              />
              <button type="submit" className="primary-button" disabled={sending || !draft.trim() || !apiBaseUrl}>
                {sending ? "Running…" : "Send"}
              </button>
            </form>
          </section>

          <aside className="card info-panel">
            <h2>Capability contract</h2>
            <p className="muted small">Live from backend {backendState === "live" ? "runtime" : "declaration"}.</p>
            <ul className="capability-list">
              {capabilities.capabilities.map((cap) => (
                <li key={cap.name}>
                  <strong>{cap.name}</strong> — {cap.description}
                </li>
              ))}
            </ul>
            <h3>Hard limitations</h3>
            <ul className="limitation-list">
              {capabilities.limitations.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <div className="sidebar-section">
              <h3>Phases 1–5</h3>
              <ul className="phase-list compact">
                {PHASES.map((phase) => (
                  <li key={phase.name}>
                    <span className="phase-name">{phase.name}</span>
                    <span>{phase.label}</span>
                    <span className="phase-state">{phase.state}</span>
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        </main>
      )}
    </div>
  );
}
