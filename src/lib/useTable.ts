import { useCallback, useEffect, useState } from 'react';
import { supabase } from './supabase';

type Query = PromiseLike<{ data: any; error: { message: string } | null }>;

/** Loads rows and reloads them whenever the table changes, on this device or another. */
export function useTable<T>(table: string, query: () => Query): { rows: T[]; loaded: boolean; reload: () => Promise<void> } {
  const [rows, setRows] = useState<T[]>([]);
  const [loaded, setLoaded] = useState(false);
  const reload = useCallback(async () => {
    const { data, error } = await query();
    if (error) return console.warn(`${table} not loaded`, error.message);
    setRows(data);
    setLoaded(true);
    // `query` is constant for each caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table]);
  useEffect(() => {
    let timer = 0;
    const soon = () => { clearTimeout(timer); timer = window.setTimeout(reload, 150); };
    void reload();
    const channel = supabase.channel(`table-${table}-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table }, soon)
      // Catches up on anything missed while the phone was asleep or offline.
      .subscribe((status) => { if (status === 'SUBSCRIBED') soon(); });
    return () => { clearTimeout(timer); void supabase.removeChannel(channel); };
  }, [reload, table]);
  return { rows, loaded, reload };
}
