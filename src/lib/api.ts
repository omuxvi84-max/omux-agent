export interface Capability {
  name: string;
  description: string;
  available: boolean;
}

export interface CapabilitiesResponse {
  capabilities: Capability[];
  limitations: string[];
}

export interface AgentRunResponse {
  conversation_id: string;
  task_id: string;
  status: string;
  content: string;
  clarification_question: string | null;
  steps: Array<{ capability: string; status: string; detail: string }>;
  provider: string;
  model: string;
  fallbacks_used: number;
}

export interface Conversation {
  id: string;
  title: string;
  model_key: string;
  pinned: boolean;
  created_at: string;
  updated_at: string;
  last_message_at: string;
}

export interface Message {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  status: string;
  model: string | null;
  error: string | null;
  created_at: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(
  baseUrl: string,
  path: string,
  token: string,
  init?: RequestInit,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/v1${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...init?.headers,
      },
    });
  } catch {
    throw new ApiError(0, "Agent runtime API is unreachable.");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      response.status,
      body?.error?.message ?? `Request failed (${response.status}).`,
      body?.error?.code,
    );
  }
  return body as T;
}

export function fetchCapabilities(baseUrl: string, token: string) {
  return request<CapabilitiesResponse>(baseUrl, "/agent/capabilities", token);
}

export function runAgent(
  baseUrl: string,
  token: string,
  payload: { message: string; conversation_id?: string },
) {
  return request<AgentRunResponse>(baseUrl, "/agent/run", token, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
