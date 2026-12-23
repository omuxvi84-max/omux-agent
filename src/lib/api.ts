/** Client for the live OMUX agent gateway (Supabase Edge Function `chat`). */

export type ToolChip = { tool: string; status: string; summary: string };
export type ChatEvent =
  | { type: "ready"; conversationId?: string; conversation_id?: string }
  | (ToolChip & { type: "tool" })
  | { type: "delta"; delta?: string; text?: string }
  | { type: "done"; message?: Message }
  | { type: "error"; error: string };

export type Message = {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  status: string;
  model: string | null;
  error: string | null;
  metadata: ToolChip[] | null;
  created_at: string;
};

/** Declared contract of the live `chat` Edge Function (v6). */
export const LIVE_CAPABILITIES = {
  endpoint: "chat (Supabase Edge Function)",
  capabilities: [
    { name: "save_memory / list_memories", risk: "safe", description: "Store and recall durable notes scoped to your account." },
    { name: "create_task", risk: "safe", description: "Record a tracked task in the durable task queue." },
    { name: "run_skill", risk: "safe", description: "Read-only research: threat_scan, email_intel, web_research. Names every source contacted; never sends anything." },
    { name: "run_workflow", risk: "safe", description: "User-triggered workflows (incident_triage, research_brief, contact_check) with human checkpoints." },
    { name: "stage_action", risk: "high_impact", description: "Stage send_email or send_webhook into approvals for human review. Staging never sends anything." },
  ],
  limitations: [
    "High-impact external actions are only staged for human approval; never executed autonomously.",
    "Approving a staged action records the human decision; outbound delivery integrations are not enabled.",
    "The model cannot claim to browse the web, access accounts, or perform actions beyond confirmed tool results.",
    "Voice streaming is not enabled.",
    "Every tool call is written to agent_events for observability.",
  ],
};

export async function streamChat(o: {
  baseUrl: string;
  anonKey: string;
  accessToken: string;
  content: string;
  conversationId?: string | null;
  modelKey?: string;
  onEvent: (e: ChatEvent) => void;
}): Promise<void> {
  const url = `${o.baseUrl.replace(/\/+$/, "")}/chat`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: o.anonKey,
        Authorization: `Bearer ${o.accessToken}`,
      },
      body: JSON.stringify({
        content: o.content,
        ...(o.conversationId ? { conversationId: o.conversationId } : {}),
        modelKey: o.modelKey ?? "core",
      }),
    });
  } catch {
    throw new Error("Agent gateway is unreachable. Check your connection and try again.");
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let message = `Agent gateway returned ${response.status}.`;
    try {
      const d = JSON.parse(text);
      message = d.error?.message ?? d.error ?? d.message ?? message;
    } catch { /* non-JSON */ }
    throw new Error(String(message));
  }
  if (!response.body) throw new Error("Agent gateway returned no response stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let saw = false;
  const process = (raw: string) => {
    for (const block of raw.split("\n\n")) {
      const line = block.split("\n").find((x) => x.startsWith("data:"));
      if (!line) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let event: ChatEvent;
      try { event = JSON.parse(payload) as ChatEvent; } catch { continue; }
      saw = true;
      o.onEvent(event);
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const b = buffer.lastIndexOf("\n\n");
      if (b !== -1) { process(buffer.slice(0, b + 2)); buffer = buffer.slice(b + 2); }
    }
    buffer += decoder.decode();
    if (buffer.trim()) process(buffer);
  } finally { reader.releaseLock(); }
  if (!saw) throw new Error("Agent gateway closed the stream without a response.");
}
