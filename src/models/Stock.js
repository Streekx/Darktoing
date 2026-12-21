const crypto = require('crypto');
const {
  getSupabase,
  isSupabaseConfigured,
  isTableMissingError,
  warnMissingTableOnce,
} = require('../config/supabase');

const memCategories = new Map();
const memItems = [];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getClient() {
  if (!isSupabaseConfigured()) return null;
  return getSupabase();
}

function makeMemId() {
  return crypto.randomBytes(8).toString('hex');
}

function formatCategory(row, availableCount = 0, claimedCount = 0) {
  if (!row) return null;
  return {
    id: String(row.id || ''),
    name: String(row.name || ''),
    referCost: Math.max(1, Math.floor(Number(row.refer_cost ?? row.referCost) || 1)),
    description: String(row.description || 'Instant use only'),
    active: row.active !== false,
    availableCount: Number(availableCount) || 0,
    claimedCount: Number(claimedCount) || 0,
    createdAt: row.created_at || row.createdAt ? new Date(row.created_at || row.createdAt) : new Date(),
  };
}

function parseStockJsonItems(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return [];

  // 1) Standard JSON (array or single object)
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((entry) => entry !== null && entry !== undefined)
        .map((entry) => (typeof entry === 'string' ? entry.trim() : JSON.stringify(entry, null, 2)))
        .filter(Boolean);
    }
    if (parsed && typeof parsed === 'object') {
      return [JSON.stringify(parsed, null, 2)];
    }
  } catch {
    // Fallback below
  }

  // 2) Newline-delimited JSON objects
  const lineItems = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        lineItems.push(JSON.stringify(parsed, null, 2));
      }
    } catch {
      // Ignore invalid lines
    }
  }
  if (lineItems.length > 0) return lineItems;

  // 3) Brace-balanced JSON object extraction (handles concatenated JSON objects)
  const extracted = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        const chunk = text.slice(start, i + 1);
        start = -1;
        try {
          const parsed = JSON.parse(chunk);
          if (parsed && typeof parsed === 'object') {
            extracted.push(JSON.stringify(parsed, null, 2));
          }
        } catch {
          // Skip malformed chunk
        }
      }
    }
  }

  return extracted;
}

const StockRepo = {
  async listCategories({ activeOnly = false } = {}) {
    const sb = getClient();
    if (sb) {
      let query = sb.from('stock_categories').select('*').order('created_at', { ascending: true });
      if (activeOnly) query = query.eq('active', true);
      const { data: cats, error } = await query;
      if (!error) {
        if (!cats || cats.length === 0) return [];
        const ids = cats.map((c) => c.id);
        const { data: items } = await sb
          .from('stock_items')
          .select('category_id, claimed_by')
          .in('category_id', ids);

        const countMap = new Map();
        for (const it of items || []) {
          const cid = String(it.category_id);
          const cur = countMap.get(cid) || { available: 0, claimed: 0 };
          if (it.claimed_by) cur.claimed += 1;
          else cur.available += 1;
          countMap.set(cid, cur);
        }
        return cats.map((c) => {
          const counts = countMap.get(String(c.id)) || { available: 0, claimed: 0 };
          return formatCategory(c, counts.available, counts.claimed);
        });
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
      else console.warn('[Supabase Stock.listCategories]:', error.message);
    }

    const result = [];
    for (const cat of memCategories.values()) {
      if (activeOnly && cat.active === false) continue;
      let available = 0;
      let claimed = 0;
      for (const item of memItems) {
        if (item.categoryId !== cat.id) continue;
        if (item.claimedBy) claimed += 1;
        else available += 1;
      }
      result.push(formatCategory(cat, available, claimed));
    }
    return result;
  },

  async getCategory(id) {
    const cid = String(id || '').trim();
    if (!cid) return null;

    const sb = getClient();
    if (sb && UUID_RE.test(cid)) {
      const { data: cat, error } = await sb
        .from('stock_categories')
        .select('*')
        .eq('id', cid)
        .maybeSingle();
      if (!error) {
        if (!cat) return null;
        const [{ count: available }, { count: claimed }] = await Promise.all([
          sb.from('stock_items').select('id', { count: 'exact', head: true }).eq('category_id', cid).eq('claimed_by', ''),
          sb.from('stock_items').select('id', { count: 'exact', head: true }).eq('category_id', cid).neq('claimed_by', ''),
        ]);
        return formatCategory(cat, available || 0, claimed || 0);
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const cat = memCategories.get(cid);
    if (!cat) return null;
    let available = 0;
    let claimed = 0;
    for (const item of memItems) {
      if (item.categoryId !== cid) continue;
      if (item.claimedBy) claimed += 1;
      else available += 1;
    }
    return formatCategory(cat, available, claimed);
  },

  async createCategory({ name, referCost = 1, description = 'Instant use only' }) {
    const cleanName = String(name || '').trim().slice(0, 80);
    const cleanCost = Math.max(1, Math.min(1000, Math.floor(Number(referCost) || 1)));
    const cleanDesc = String(description || 'Instant use only').trim().slice(0, 300) || 'Instant use only';
    if (!cleanName) throw new Error('Stock name required');

    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('stock_categories')
        .insert({
          name: cleanName,
          refer_cost: cleanCost,
          description: cleanDesc,
          active: true,
        })
        .select('*')
        .single();
      if (!error) return formatCategory(data, 0, 0);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
      else throw error;
    }

    const id = makeMemId();
    const cat = {
      id,
      name: cleanName,
      referCost: cleanCost,
      description: cleanDesc,
      active: true,
      createdAt: new Date(),
    };
    memCategories.set(id, cat);
    return formatCategory(cat, 0, 0);
  },

  async updateCategoryCost(id, referCost) {
    const cid = String(id || '').trim();
    const cleanCost = Math.max(1, Math.min(1000, Math.floor(Number(referCost) || 1)));
    if (!cid) return null;

    const sb = getClient();
    if (sb && UUID_RE.test(cid)) {
      const { error } = await sb
        .from('stock_categories')
        .update({ refer_cost: cleanCost })
        .eq('id', cid);
      if (!error) return this.getCategory(cid);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const cat = memCategories.get(cid);
    if (!cat) return null;
    cat.referCost = cleanCost;
    return this.getCategory(cid);
  },

  async deleteCategory(id) {
    const cid = String(id || '').trim();
    if (!cid) return false;

    const sb = getClient();
    if (sb && UUID_RE.test(cid)) {
      const { error } = await sb.from('stock_categories').delete().eq('id', cid);
      if (!error) return true;
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const existed = memCategories.delete(cid);
    for (let i = memItems.length - 1; i >= 0; i -= 1) {
      if (memItems[i].categoryId === cid && !memItems[i].claimedBy) {
        memItems.splice(i, 1);
      }
    }
    return existed;
  },

  async addItems(categoryId, jsonStrings = []) {
    const cid = String(categoryId || '').trim();
    const cleanList = (Array.isArray(jsonStrings) ? jsonStrings : [])
      .map((s) => String(s || '').trim())
      .filter(Boolean);

    if (!cid) throw new Error('Category ID required');
    if (cleanList.length === 0) {
      const cat = await this.getCategory(cid);
      return { added: 0, totalAvailable: cat ? cat.availableCount : 0 };
    }

    const sb = getClient();
    if (sb && UUID_RE.test(cid)) {
      const rows = cleanList.map((payload) => ({
        category_id: cid,
        payload,
        claimed_by: '',
      }));
      const CHUNK = 200;
      let missing = false;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const { error } = await sb.from('stock_items').insert(rows.slice(i, i + CHUNK));
        if (error) {
          if (isTableMissingError(error)) {
            warnMissingTableOnce(error);
            missing = true;
            break;
          }
          throw error;
        }
      }
      if (!missing) {
        const { count } = await sb
          .from('stock_items')
          .select('id', { count: 'exact', head: true })
          .eq('category_id', cid)
          .eq('claimed_by', '');
        return { added: rows.length, totalAvailable: Number(count || 0) };
      }
    }

    for (const payload of cleanList) {
      memItems.push({
        id: makeMemId(),
        categoryId: cid,
        payload,
        claimedBy: '',
        claimedAt: null,
        createdAt: new Date(),
      });
    }
    const cat = await this.getCategory(cid);
    return { added: cleanList.length, totalAvailable: cat ? cat.availableCount : 0 };
  },

  async claimOneItem(categoryId, tgUserId) {
    const cid = String(categoryId || '').trim();
    const uid = String(tgUserId || '').trim();
    if (!cid || !uid) return null;

    const sb = getClient();
    if (sb && UUID_RE.test(cid)) {
      // Atomic RPC claim (prevents double-claim under concurrency)
      const { data: rpcRows, error: rpcErr } = await sb.rpc('claim_stock_item', {
        p_category_id: cid,
        p_user_id: uid,
      });

      if (!rpcErr) {
        const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
        if (!row) return null;
        return {
          id: String(row.id),
          categoryId: String(row.category_id),
          payload: String(row.payload),
          claimedBy: String(row.claimed_by),
          claimedAt: row.claimed_at ? new Date(row.claimed_at) : new Date(),
        };
      }

      if (isTableMissingError(rpcErr)) {
        warnMissingTableOnce(rpcErr);
      } else {
        // Fallback guarded update if RPC function hasn't been created yet
        const { data: candidate } = await sb
          .from('stock_items')
          .select('id')
          .eq('category_id', cid)
          .eq('claimed_by', '')
          .order('created_at', { ascending: true })
          .limit(1)
          .maybeSingle();

        if (!candidate) return null;
        const { data: updated, error: updErr } = await sb
          .from('stock_items')
          .update({ claimed_by: uid, claimed_at: new Date().toISOString() })
          .eq('id', candidate.id)
          .eq('claimed_by', '')
          .select('*')
          .maybeSingle();
        if (updErr || !updated) return null;
        return {
          id: String(updated.id),
          categoryId: String(updated.category_id),
          payload: String(updated.payload),
          claimedBy: String(updated.claimed_by),
          claimedAt: updated.claimed_at ? new Date(updated.claimed_at) : new Date(),
        };
      }
    }

    const found = memItems.find((item) => item.categoryId === cid && !item.claimedBy);
    if (!found) return null;
    found.claimedBy = uid;
    found.claimedAt = new Date();
    return {
      id: found.id,
      categoryId: found.categoryId,
      payload: found.payload,
      claimedBy: found.claimedBy,
      claimedAt: found.claimedAt,
    };
  },
};

module.exports = {
  StockRepo,
  parseStockJsonItems,
};
