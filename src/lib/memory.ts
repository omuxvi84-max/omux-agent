import { supabase } from './supabase';
export type Memory = { id: string; content: string; created_at: string };
export async function listMemories() { if (!supabase) throw Error('Supabase is not configured'); const { data, error } = await supabase.from('memories').select('id,content,created_at').order('created_at', { ascending: false }); if (error) throw error; return data as Memory[]; }
export async function saveMemory(content: string) { if (!supabase) throw Error('Supabase is not configured'); const { data: { user } } = await supabase.auth.getUser(); if (!user) throw Error('Please sign in'); const { data, error } = await supabase.from('memories').insert({ user_id: user.id, content }).select('id,content,created_at').single(); if (error) throw error; return data as Memory; }
export async function deleteMemory(id: string) { if (!supabase) throw Error('Supabase is not configured'); const { error } = await supabase.from('memories').delete().eq('id', id); if (error) throw error; }
