import { useCallback, useEffect, useState } from 'react';
import { uid } from './id';
import { supabase } from './supabase';

type Query = PromiseLike<{ data: any; error: { message: string } | null }>;

const asRows = <T,>(data: unknown): T[] => (Array.isArray(data) ? data as T[] : []);

/** Loads rows and reloads them whenever the table changes, on this device or another. */
export function useTable<T>(table: string, query: () => Query): { rows: T[]; loaded: boolean; reload: () => Promise<void> } {
  const [rows, setRows] = useState<T[]>([]);
  const [loaded, setLoaded] = useState(false);
  const reload = useCallback(async () => {
    try {
      const { data, error } = await query();
      if (error) {
        console.warn(`${table} not loaded`, error.message);
        setRows([]);
      } else {
        setRows(asRows<T>(data));
      }
    } catch (e) {
      console.warn(`${table} not loaded`, e instanceof Error ? e.message : e);
      setRows([]);
    } finally {
      setLoaded(true);
    }
    // `query` is constant for each caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table]);
  useEffect(() => {
    let timer = 0;
    let primed = false;
    const soon = () => { clearTimeout(timer); timer = window.setTimeout(() => void reload(), 150); };
    void reload();
    const channel = supabase.channel(`table-${table}-${uid()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table }, soon)
      // Skip the first SUBSCRIBED: reload() is already in flight.
      .subscribe((status) => {
        if (status !== 'SUBSCRIBED') return;
        if (!primed) { primed = true; return; }
        soon();
      });
    return () => { clearTimeout(timer); void supabase.removeChannel(channel); };
  }, [reload, table]);
  return { rows, loaded, reload };
}
