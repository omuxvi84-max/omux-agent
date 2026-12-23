import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { apiBaseUrl, supabase, supabaseConfigured } from "./lib/supabase";
import { LIVE_CAPABILITIES, streamChat, type Message, type ToolChip } from "./lib/api";

type Convo = { id: string; title: string; last_message_at: string } & Record<string, unknown>;
type Approval = {
  id: string;
  tool_id: string;
  status: string;
  summary: string | null;
  destination: string | null;
  decision: string | null;
} & Record<string, unknown>;
type Memory = {
  id: string;
  title: string | null;
  memory_key: string;
  content: string | null;
  memory_value: string;
} & Record<string, unknown>;

const PHASES = [
  "Backend foundation",
  "Infrastructure",
  "Auth & users",
  "Provider AI",
  "Agent core",
  "Tools & approvals",
];

function LogoMark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <path d="M18 2H36L22 18H4L18 2Z" fill="#141414" />
      <path d="M14 18H32L18 34H0L14 18Z" fill="#141414" />
    </svg>
  );
}

function MenuIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2 4.5h12M2 8h12M2 11.5h12" stroke="#222" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function BotIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="3" y="6" width="14" height="11" rx="3" stroke="#222" strokeWidth="1.2" />
      <path d="M10 3v3M7 3h6" stroke="#222" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="7.5" cy="11" r="1" fill="#222" />
      <circle cx="12.5" cy="11" r="1" fill="#222" />
      <path d="M7.5 14h5" stroke="#222" strokeWidth="1.1" strokeLinecap="round" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M9 3v12M3 9h12" stroke="#1d1d1d" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function MicIcon() {
  return (
    <svg width="15" height="17" viewBox="0 0 16 18" fill="none" aria-hidden="true">
      <rect x="5.5" y="1.5" width="5" height="9" rx="2.5" stroke="#222" strokeWidth="1.2" />
      <path d="M3 8.5a5 5 0 0 0 10 0M8 13.5V16M5.5 16h5" stroke="#222" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

function WaveButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="wave-button" onClick={onClick} disabled={disabled} aria-label="Send or voice">
      <svg width="15" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2" y="6" width="1.4" height="4" rx="0.7" fill="#fff" />
        <rect x="5" y="3.5" width="1.4" height="9" rx="0.7" fill="#fff" />
        <rect x="8" y="1.5" width="1.4" height="13" rx="0.7" fill="#fff" />
        <rect x="11" y="4" width="1.4" height="8" rx="0.7" fill="#fff" />
        <rect x="14" y="6" width="1.4" height="4" rx="0.7" fill="#fff" />
      </svg>
    </button>
  );
}

function renderBody(text: string) {
  const lines = text.split("\n");
  return lines.map((line, index) => {
    const trimmed = line.trim();
    if (/^[-*•]\s+/.test(trimmed)) {
      return (
        <div className="bullet" key={index}>
          <span className="bullet-dot">•</span>
          <span>{trimmed.replace(/^[-*•]\s+/, "")}</span>
        </div>
      );
    }
    if (!trimmed) return <div className="spacer" key={index} />;
    return <div key={index}>{line}</div>;
  });
}

function firstName(user: User | null): string {
  const raw = user?.email?.split("@")[0] ?? "there";
  return raw.charAt(0).toUpperCase() + raw.slice(1).replace(/[._-]+/g, " ");
}

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good Morning";
  if (hour < 17) return "Good Afternoon";
  return "Good Evening";
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authPending, setAuthPending] = useState(false);

  const [conversations, setConversations] = useState<Convo[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<null | "menu" | "about" | "plus" | "auth">(null);
  const [drawerTab, setDrawerTab] = useState<"chats" | "approvals" | "memories">("chats");
  const [notice, setNotice] = useState<string | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);

  const [draft, setDraft] = useState("");
  const [modelKey, setModelKey] = useState<"core" | "reasoner">("core");
  const [sending, setSending] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [chips, setChips] = useState<ToolChip[]>([]);
  const [runError, setRunError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const user: User | null = session?.user ?? null;
  const gatewayReady = Boolean(apiBaseUrl && supabaseConfigured);
  const pendingApprovals = approvals.filter((item) => item.status === "pending").length;

  useEffect(() => {
    if (!supabase) { setAuthLoading(false); return; }
    void supabase.auth.getSession().then(({ data }) => { setSession(data.session); setAuthLoading(false); });
    const { data: listener } = supabase.auth.onAuthStateChange((_e, next) => setSession(next));
    return () => listener.subscription.unsubscribe();
  }, []);

  const loadAccount = useCallback(async (u: User) => {
    if (!supabase) return;
    setDataError(null);
    const [c, a, m] = await Promise.all([
      supabase.from("conversations").select("*").eq("user_id", u.id).order("last_message_at", { ascending: false }).limit(50),
      supabase.from("approvals").select("*").eq("user_id", u.id).order("created_at", { ascending: false }).limit(50),
      supabase.from("memories").select("*").eq("user_id", u.id).order("created_at", { ascending: false }).limit(50),
    ]);
    if (c.error) { setDataError(c.error.message); return; }
    const rows = (c.data ?? []) as Convo[];
    setConversations(rows);
    setApprovals((a.data ?? []) as Approval[]);
    setMemories((m.data ?? []) as Memory[]);
    setSelectedId((cur) => (cur && rows.some((r) => r.id === cur) ? cur : rows[0]?.id ?? null));
  }, []);

  const loadMessages = useCallback(async (u: User, id: string | null) => {
    if (!supabase) return;
    if (!id) { setMessages([]); return; }
    const r = await supabase
      .from("messages")
      .select("*")
      .eq("user_id", u.id)
      .eq("conversation_id", id)
      .order("created_at", { ascending: true })
      .limit(100);
    if (r.error) { setDataError(r.error.message); return; }
    setMessages((r.data ?? []) as Message[]);
  }, []);

  useEffect(() => {
    if (user) void loadAccount(user);
    else { setConversations([]); setMessages([]); setApprovals([]); setMemories([]); setSelectedId(null); }
  }, [user, loadAccount]);

  useEffect(() => { if (user) void loadMessages(user, selectedId); }, [user, selectedId, loadMessages]);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages, streamText, chips, sending]);

  async function handleAuth(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setAuthError(null);
    setAuthPending(true);
    const r = authMode === "signup"
      ? await supabase.auth.signUp({ email, password })
      : await supabase.auth.signInWithPassword({ email, password });
    if (r.error) setAuthError(r.error.message);
    setAuthPending(false);
  }

  async function handleSend(e?: FormEvent) {
    e?.preventDefault();
    const content = draft.trim();
    if (!content) {
      setNotice("Voice streaming is not enabled. Type a message to chat.");
      return;
    }
    if (!user) {
      setNotice("Sign in to chat with the live agent.");
      setDrawer("auth");
      return;
    }
    if (!apiBaseUrl || !supabase || !session) return;
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
    if (!anonKey) { setRunError("VITE_SUPABASE_ANON_KEY is missing from this deployment."); return; }
    setNotice(null);
    setSending(true);
    setRunError(null);
    setStreamText("");
    setChips([]);
    let activeConversationId = selectedId;
    try {
      await streamChat({
        baseUrl: apiBaseUrl,
        anonKey,
        accessToken: session.access_token,
        content,
        conversationId: selectedId,
        modelKey,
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
    } finally {
      setSending(false);
      setStreamText("");
      setChips([]);
    }
  }

  async function decideApproval(a: Approval, decision: "approved" | "rejected") {
    if (!supabase || !user) return;
    setDataError(null);
    const r = await supabase
      .from("approvals")
      .update({ status: decision, decision, decided_at: new Date().toISOString() })
      .eq("id", a.id)
      .eq("user_id", user.id);
    if (r.error) setDataError(r.error.message);
    else await loadAccount(user);
  }

  async function deleteMemory(id: string) {
    if (!supabase || !user) return;
    setDataError(null);
    const r = await supabase.from("memories").delete().eq("id", id).eq("user_id", user.id);
    if (r.error) setDataError(r.error.message);
    else await loadAccount(user);
  }

  function openMenu(tab?: "chats" | "approvals" | "memories") {
    if (tab) setDrawerTab(tab);
    setDrawer("menu");
  }

  const active = conversations.find((c) => c.id === selectedId);

  return (
    <div className="stage">
      <div className="stage-title" aria-hidden="true">
        <div className="stage-title-main">AI Chatbot</div>
        <div className="stage-title-sub">Mobile App UI UX DESIGN</div>
      </div>
      <div className="phone">
        <div className="status-bar">
          <span className="status-time">9:41</span>
          <div className="status-icons" aria-hidden="true">
            <svg width="16" height="11" viewBox="0 0 16 11" fill="#1d1d1d">
              <rect x="0" y="7" width="2.5" height="4" rx="0.6" />
              <rect x="4" y="5" width="2.5" height="6" rx="0.6" />
              <rect x="8" y="2.5" width="2.5" height="8.5" rx="0.6" />
              <rect x="12" y="0" width="2.5" height="11" rx="0.6" />
            </svg>
            <svg width="14" height="11" viewBox="0 0 16 12" fill="none" stroke="#1d1d1d" strokeWidth="1.5" strokeLinecap="round">
              <path d="M1.5 4.2a9.5 9.5 0 0 1 13 0M4 6.8a6 6 0 0 1 8 0M6.6 9.3a2.5 2.5 0 0 1 2.8 0" />
              <circle cx="8" cy="10.6" r="0.7" fill="#1d1d1d" stroke="none" />
            </svg>
            <svg width="22" height="11" viewBox="0 0 22 11" fill="none">
              <rect x="0.6" y="0.6" width="18" height="9.8" rx="2.2" stroke="#1d1d1d" strokeWidth="1" />
              <rect x="2" y="2" width="14" height="7" rx="1.2" fill="#1d1d1d" />
              <path d="M20 3.5v4" stroke="#1d1d1d" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </div>
        </div>

        {!supabaseConfigured ? (
          <div className="center-screen">
            <LogoMark />
            <p className="serif-title">Configuration required</p>
            <p className="hint">Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.</p>
          </div>
        ) : authLoading ? (
          <div className="center-screen"><LogoMark /></div>
        ) : (
          <>
            <header className="app-header">
              <button type="button" className="icon-button" aria-label="Menu" onClick={() => user ? openMenu() : setDrawer("auth")}>
                <MenuIcon />
              </button>
              <div className="plan-pill">
                <span>Free plan · </span>
                <button type="button" className="upgrade-link" onClick={() => user ? setDrawer("about") : setDrawer("auth")}>Upgrade</button>
              </div>
              <button type="button" className="icon-button" aria-label="Assistant capabilities" onClick={() => user ? setDrawer("about") : setDrawer("auth")}>
                <BotIcon />
              </button>
            </header>

            {pendingApprovals > 0 ? (
              <button type="button" className="approval-strip" onClick={() => openMenu("approvals")}>
                {pendingApprovals} staged action{pendingApprovals > 1 ? "s" : ""} awaiting your approval
              </button>
            ) : null}

            <div className="chat-scroll" ref={scrollRef}>
              {messages.length === 0 && !streamText && chips.length === 0 ? (
                <div className="empty-screen">
                  <LogoMark size={44} />
                  <h1 className="serif-title">{user ? `${greeting()}, ${firstName(user)}` : "Good Morning, Mithila"}</h1>
                </div>
              ) : (
                <div className="messages">
                  {messages.map((m) => (
                    <div key={m.id} className={m.role === "user" ? "row-user" : "row-assistant"}>
                      {m.role === "user" ? (
                        <div className="user-bubble">{m.content}</div>
                      ) : (
                        <div className="assistant-text">
                          {renderBody(m.content || (m.status === "error" ? "No response produced." : ""))}
                          {Array.isArray(m.metadata) && m.metadata.length > 0 ? (
                            <div className="tool-chips">
                              {m.metadata.map((chip, i) => (
                                <span className="tool-chip" key={`${chip.tool}-${i}`}>
                                  {chip.tool} · {chip.status}
                                </span>
                              ))}
                            </div>
                          ) : null}
                          {m.error ? <div className="error-text">error: {m.error}</div> : null}
                        </div>
                      )}
                    </div>
                  ))}
                  {sending ? (
                    <div className="row-assistant">
                      <div className="assistant-text">
                        {renderBody(streamText || "Working…")}
                        {chips.length > 0 ? (
                          <div className="tool-chips">
                            {chips.map((chip, i) => (
                              <span className="tool-chip" key={`${chip.tool}-${i}`}>
                                {chip.tool} · {chip.status}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            {runError || notice || dataError ? (
              <div className="inline-notice">
                {runError || notice || dataError}
                <button type="button" onClick={() => { setRunError(null); setNotice(null); setDataError(null); }} aria-label="Dismiss">×</button>
              </div>
            ) : null}

            <div className="composer-wrap">
              <form className="composer" onSubmit={handleSend}>
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void handleSend(); } }}
                  placeholder="How can I help you today?"
                  disabled={sending || !gatewayReady}
                  aria-label="Message"
                />
                <div className="composer-actions">
                  <button type="button" className="composer-icon" aria-label="Quick actions" onClick={() => user ? setDrawer("plus") : setDrawer("auth")}>
                    <PlusIcon />
                  </button>
                  <label className="model-picker">
                    <select value={modelKey} onChange={(e) => setModelKey(e.target.value as "core" | "reasoner")} aria-label="Model">
                      <option value="core">Quantum 3</option>
                      <option value="reasoner">Quantum 3 DeepThink</option>
                    </select>
                  </label>
                  <button type="button" className="composer-icon" aria-label="Voice" onClick={() => setNotice("Voice streaming is not enabled. Type a message to chat.")}>
                    <MicIcon />
                  </button>
                  <WaveButton onClick={() => void handleSend()} disabled={sending || !gatewayReady} />
                </div>
              </form>
            </div>
            <div className="home-indicator" aria-hidden="true" />

            {drawer ? (
              <div className="sheet-backdrop" onClick={() => setDrawer(null)}>
                <aside className="sheet" onClick={(e) => e.stopPropagation()}>
                  <div className="sheet-head">
                    <LogoMark size={20} />
                    <button type="button" className="sheet-close" onClick={() => setDrawer(null)} aria-label="Close">×</button>
                  </div>

                  {drawer === "auth" ? (
                    <div className="sheet-body">
                      <h2 className="sheet-title">{authMode === "signin" ? "Welcome back" : "Good Morning"}</h2>
                      <p className="sheet-muted">Sign in to chat with the live agent. Conversations are private to your account.</p>
                      <form className="auth-form" onSubmit={handleAuth}>
                        <input
                          type="email"
                          required
                          autoComplete="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="How can I help you today?"
                        />
                        <input
                          type="password"
                          required
                          minLength={8}
                          autoComplete={authMode === "signin" ? "current-password" : "new-password"}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Password (at least 8 characters)"
                        />
                        {authError ? <p className="error-text">{authError}</p> : null}
                        <button type="submit" className="dark-pill" disabled={authPending}>
                          {authPending ? "One moment…" : authMode === "signin" ? "Continue" : "Create account"}
                        </button>
                      </form>
                      <button type="button" className="text-link" onClick={() => { setAuthMode(authMode === "signin" ? "signup" : "signin"); setAuthError(null); }}>
                        {authMode === "signin" ? "New here? Create an account" : "Already have an account? Sign in"}
                      </button>
                    </div>
                  ) : drawer === "about" ? (
                    <div className="sheet-body">
                      <h2 className="sheet-title">{active ? active.title : "OMUX Agent"}</h2>
                      <p className="sheet-muted">{gatewayReady ? "Live gateway connected" : "Gateway not configured"}</p>
                      <h3>Capabilities</h3>
                      <ul className="sheet-list">
                        {LIVE_CAPABILITIES.capabilities.map((cap) => (
                          <li key={cap.name}><strong>{cap.name}</strong><span>{cap.description}</span></li>
                        ))}
                      </ul>
                      <h3>Hard limitations</h3>
                      <ul className="sheet-list muted-list">
                        {LIVE_CAPABILITIES.limitations.map((item) => <li key={item}>{item}</li>)}
                      </ul>
                      <h3>Build phases</h3>
                      <p className="sheet-muted">{PHASES.map((p, i) => `Phase ${i + 1} · ${p}`).join(" — ")}</p>
                      <button type="button" className="signout-link" onClick={() => void supabase?.auth.signOut()}>Sign out</button>
                    </div>
                  ) : (
                    <>
                      {drawer === "plus" ? (
                        <div className="quick-actions">
                          <button type="button" className="quick-action" onClick={() => { setSelectedId(null); setDrawer(null); }}>New conversation</button>
                          <button type="button" className="quick-action" onClick={() => openMenu("approvals")}>Approvals ({pendingApprovals})</button>
                          <button type="button" className="quick-action" onClick={() => openMenu("memories")}>Memories</button>
                        </div>
                      ) : null}
                      <div className="sheet-tabs">
                        <button type="button" className={drawerTab === "chats" ? "active" : ""} onClick={() => setDrawerTab("chats")}>Chats</button>
                        <button type="button" className={drawerTab === "approvals" ? "active" : ""} onClick={() => setDrawerTab("approvals")}>Approvals</button>
                        <button type="button" className={drawerTab === "memories" ? "active" : ""} onClick={() => setDrawerTab("memories")}>Memories</button>
                      </div>
                      <div className="sheet-body">
                        {drawerTab === "chats" ? (
                          <>
                            <button type="button" className="new-chat" onClick={() => { setSelectedId(null); setDrawer(null); }}>+ New conversation</button>
                            {conversations.map((c) => (
                              <button
                                type="button"
                                key={c.id}
                                className={selectedId === c.id ? "sheet-row active" : "sheet-row"}
                                onClick={() => { setSelectedId(c.id); setDrawer(null); }}
                              >
                                <span>{c.title}</span>
                                <small>{c.last_message_at ? new Date(c.last_message_at).toLocaleDateString() : ""}</small>
                              </button>
                            ))}
                            {conversations.length === 0 ? <p className="sheet-muted">No conversations yet.</p> : null}
                          </>
                        ) : null}
                        {drawerTab === "approvals" ? (
                          approvals.length === 0 ? <p className="sheet-muted">No staged actions. High-impact actions appear here for your review.</p> :
                            approvals.map((a) => (
                              <div className="sheet-card" key={a.id}>
                                <div className="sheet-card-head"><strong>{a.tool_id}</strong><span>{a.status}</span></div>
                                <p>{a.summary || `Destination: ${a.destination ?? "n/a"}`}</p>
                                {a.status === "pending" ? (
                                  <div className="row-actions">
                                    <button type="button" onClick={() => void decideApproval(a, "approved")}>Approve</button>
                                    <button type="button" onClick={() => void decideApproval(a, "rejected")}>Reject</button>
                                  </div>
                                ) : <small>Decision: {a.decision ?? a.status}</small>}
                              </div>
                            ))
                        ) : null}
                        {drawerTab === "memories" ? (
                          memories.length === 0 ? <p className="sheet-muted">No saved memories yet. Ask the agent to remember something.</p> :
                            memories.map((m) => (
                              <div className="sheet-card" key={m.id}>
                                <div className="sheet-card-head">
                                  <strong>{m.title || m.memory_key}</strong>
                                  <button type="button" onClick={() => void deleteMemory(m.id)}>Delete</button>
                                </div>
                                <p>{m.content || m.memory_value}</p>
                              </div>
                            ))
                        ) : null}
                        <button type="button" className="signout-link" onClick={() => void supabase?.auth.signOut()}>Sign out</button>
                      </div>
                    </>
                  )}
                </aside>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
