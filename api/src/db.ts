import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config } from './config.js';

const defaultDb = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_KEY, {
  auth: { persistSession: false },
});

let activeDb: any = defaultDb;

export function setDbForTests(custom: any | null) {
  activeDb = custom ?? defaultDb;
}

export const db: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop) {
    const value = Reflect.get(activeDb, prop, activeDb);
    return typeof value === 'function' ? value.bind(activeDb) : value;
  },
});
