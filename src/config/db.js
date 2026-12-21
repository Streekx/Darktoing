const {
  getSupabase,
  isSupabaseConfigured,
  isTableMissingError,
  warnMissingTableOnce,
} = require('./supabase');

let isConnected = false;

const connectDB = async () => {
  if (!isSupabaseConfigured()) {
    console.log(
      '[Supabase] Notice: SUPABASE_URL or SUPABASE_SECRET_KEY is not set in .env. Running with local in-memory fallback.'
    );
    isConnected = false;
    return false;
  }

  try {
    const supabase = getSupabase();
    if (!supabase) return false;
    const { error } = await supabase.from('settings').select('key').limit(1);
    if (error) {
      if (isTableMissingError(error)) {
        warnMissingTableOnce(error);
      } else {
        console.warn(`[Supabase] Check warning (${error.message}).`);
      }
      isConnected = false;
      return false;
    }
    isConnected = true;
    console.log('[Supabase] Connected successfully!');
    return true;
  } catch (err) {
    console.warn(`[Supabase] Connection error (${err?.message || err}). Using in-memory fallback.`);
    isConnected = false;
    return false;
  }
};

const getStatus = () => isConnected;

module.exports = { connectDB, getStatus };
