import { supabase } from './supabase';
export async function sendPersistedMessage(content: string, onToken?: (text: string) => void) {
  const client = supabase; if (!client) throw Error('Supabase is not configured');
  const [{ data: { user } }, { data: { session } }] = await Promise.all([client.auth.getUser(), client.auth.getSession()]);
  if (!user || !session) throw Error('Please sign in to continue');
  let { data: conversation } = await client.from('conversations').select('id').eq('user_id', user.id).order('last_message_at', { ascending: false }).limit(1).maybeSingle();
  if (!conversation) { const created = await client.from('conversations').insert({ user_id: user.id, title: content.slice(0, 70), model_key: 'core' }).select('id').single(); if (created.error) throw created.error; conversation = created.data; }
  const prior = await client.from('messages').select('role,content').eq('conversation_id', conversation.id).order('created_at', { ascending: true }).limit(60); if (prior.error) throw prior.error;
  const userInsert = await client.from('messages').insert({ conversation_id: conversation.id, user_id: user.id, role: 'user', content, status: 'complete' }); if (userInsert.error) throw userInsert.error;
  const response = await fetch('/api/chat/stream', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ messages: [...(prior.data ?? []), { role: 'user', content }] }) });
  if (!response.ok) { const failure = await response.json().catch(() => ({})); throw Error(failure.error ?? 'AI streaming gateway unavailable'); }
  const reader=response.body?.getReader(); if(!reader)throw Error('Streaming response unavailable'); const decoder=new TextDecoder(); let buffer=''; let full='';
  while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});const lines=buffer.split('\n');buffer=lines.pop()??'';for(const line of lines){if(!line.startsWith('data: '))continue;const payload=line.slice(6).trim();if(payload==='[DONE]')continue;try{const token=JSON.parse(payload).text??'';full+=token;onToken?.(token)}catch{}}}
  const assistantInsert = await client.from('messages').insert({ conversation_id: conversation.id, user_id: user.id, role: 'assistant', content: full, status: 'complete', model: 'groq', metadata: { provider: 'groq' } }); if (assistantInsert.error) throw assistantInsert.error;
  return { content: full, provider: 'groq' };
}

export function subscribeToUserMessages(userId: string, onMessage: (payload: unknown) => void) { const client = supabase; if (!client) return () => undefined; const channel = client.channel(`messages:${userId}`).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `user_id=eq.${userId}` }, onMessage).subscribe(); return () => { void client.removeChannel(channel); }; }
