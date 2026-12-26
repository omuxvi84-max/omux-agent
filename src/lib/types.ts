export type Source = { title: string; url: string };
export type Video = { id: string; title: string; channel: string; thumb: string; url: string };
export type GeneratedImage = { id: string; alt: string; url?: string };
export type ToolNote = { name: string; status: 'done' | 'failed' | 'awaiting_approval'; summary: string };
export type Attachment = { id: string; name: string; type: string; preview?: string };
export type ModelChoice = { provider: string; id: string };
export type ModelInfo = { id: string; label: string; free: boolean; think: boolean; verified: boolean };
export type ModelProvider = { id: string; label: string; configured: boolean; reachable: boolean; models: ModelInfo[] };
export type Message = {
  id: string; role: 'user' | 'assistant'; content: string; status: 'streaming' | 'complete' | 'error';
  error: string | null; attachments: Attachment[]; seq: number; created_at: string;
  metadata: { sources: Source[]; tools: ToolNote[]; videos?: Video[]; images?: GeneratedImage[]; stopped?: boolean };
};
export type Conversation = { id: string; title: string; pinned: boolean; agent_id: string | null; last_message_at: string };
export type Agent = { id: string; name: string; description: string; instructions: string; is_default: boolean; icon: string };
export type Memory = { id: string; content: string; memory_value: string; pinned: boolean };
export type Task = { id: string; title: string; status: 'queued' | 'running' | 'completed' | 'failed' };
export type Job = {
  id: string; title: string; prompt: string; schedule: 'hourly' | 'daily' | 'weekly';
  hour: number; minute: number; enabled: boolean;
  next_run_at: string; last_run_at: string | null; last_status: string | null;
};
export type Approval = {
  id: string; summary: string | null; tool_id: string; status: string; result?: string | null; created_at?: string;
  decided_at?: string | null; expires_at?: string | null; worker_lease_until?: string | null; worker_claimed_by?: string | null;
};
export type StoredFile = { id: string; object_path: string; original_filename: string; content_type: string; file_size: number; created_at: string };
export type Notification = {
  id: string; type: string; title: string; body: string; data: Record<string, unknown>;
  read_at: string | null; created_at: string;
};
export type SupportTicket = {
  id: string; subject: string; category: string; message: string;
  status: 'open' | 'in_progress' | 'resolved' | 'closed'; priority: 'low' | 'normal' | 'high';
  created_at: string; updated_at: string;
};
export type Profile = {
  user_id: string; display_name: string | null; username: string | null; avatar_url: string | null;
  bio: string; timezone: string; locale: string; onboarded_at: string | null;
};
export type Appearance = {
  theme?: 'midnight' | 'aurora' | 'dawn' | 'light' | 'neu' | 'glass'
    | 'obsidian' | 'ocean' | 'forest' | 'sunset' | 'ember' | 'arctic'
    | 'grape' | 'sand' | 'carbon' | 'sakura' | 'matrix' | 'copper';
  accent?: 'indigo' | 'violet' | 'teal' | 'rose';
  fontScale?: number;
  reduceMotion?: boolean;
};
export type Prefs = {
  memoryEnabled?: boolean; personality?: string; mood?: string; voice?: string; activeAgentId?: string | null; voiceLanguage?: 'en' | 'ny';
  readingVoice?: string; readingRate?: number;
  appearance?: Appearance;
  notificationsEnabled?: boolean;
  onboardingDone?: boolean;
  model?: ModelChoice | null;
  disabledTools?: string[];
};
