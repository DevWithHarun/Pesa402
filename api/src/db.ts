import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';

export const db = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_KEY, {
  auth: { persistSession: false },
});
