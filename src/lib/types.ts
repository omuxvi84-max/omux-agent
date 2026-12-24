export type Source = { title: string; url: string };
export type ToolNote = { name: string; status: 'done' | 'failed' | 'awaiting_approval'; summary: string };
export type Attachment = { id: string; name: string; type: string };
export type Message = {
  id: string; role: 'user' | 'assistant'; content: string; status: 'streaming' | 'complete' | 'error';
  error: string | null; attachments: Attachment[]; seq: number; created_at: string;
  metadata: { sources: Source[]; tools: ToolNote[]; stopped?: boolean };
};
export type Conversation = { id: string; title: string; pinned: boolean; agent_id: string | null; last_message_at: string };
export type Agent = { id: string; name: string; description: string; instructions: string; is_default: boolean; icon: string };
export type Memory = { id: string; content: string; memory_value: string; pinned: boolean };
export type Task = { id: string; title: string; status: 'queued' | 'running' | 'completed' | 'failed' };
export type Approval = { id: string; summary: string | null; tool_id: string; status: string };
export type StoredFile = { id: string; object_path: string; original_filename: string; content_type: string; file_size: number; created_at: string };
export type Prefs = {
  memoryEnabled?: boolean; personality?: string; voice?: string; activeAgentId?: string | null; voiceLanguage?: 'en' | 'ny';
  readingVoice?: string; readingRate?: number;
};
