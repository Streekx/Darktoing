const { createClient } = require('@supabase/supabase-js');

let client = null;
let initializedKey = '';
let missingTableWarned = false;

function cleanEnv(val) {
  return String(val || '').trim().replace(/^['"]|['"]$/g, '').trim();
}

function getSupabaseConfig() {
  const url = cleanEnv(process.env.SUPABASE_URL);
  const key = cleanEnv(
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  );
  return { url, key };
}

function isSupabaseConfigured() {
  const { url, key } = getSupabaseConfig();
  return Boolean(url && key && /^https:\/\/.+\.supabase\.co$/i.test(url));
}

function getSupabase() {
  const { url, key } = getSupabaseConfig();
  if (!url || !key || !/^https:\/\//i.test(url)) return null;
  const sig = `${url}|${key.slice(0, 12)}`;
  if (client && initializedKey === sig) return client;
  client = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  initializedKey = sig;
  return client;
}

function isTableMissingError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    /relation .* does not exist/i.test(msg) ||
    /could not find the table/i.test(msg)
  );
}

function warnMissingTableOnce(err) {
  if (missingTableWarned) return;
  missingTableWarned = true;
  console.warn(
    `[Supabase] Tables not found yet (${err?.message || err}). Run supabase_schema.sql in Supabase SQL Editor — using temporary in-memory fallback until tables exist.`
  );
}

module.exports = {
  getSupabase,
  isSupabaseConfigured,
  getSupabaseConfig,
  isTableMissingError,
  warnMissingTableOnce,
};
