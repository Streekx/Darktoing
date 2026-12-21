const {
  getSupabase,
  isSupabaseConfigured,
  isTableMissingError,
  warnMissingTableOnce,
} = require('../config/supabase');

const memAccounts = new Map();
const memUserAddresses = new Map();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const normTgId = (tgUserId) => String(tgUserId || 'default').trim() || 'default';

function getClient() {
  if (!isSupabaseConfigured()) return null;
  return getSupabase();
}

function formatAccount(row) {
  if (!row) return null;
  return {
    _id: String(row.id ?? row._id ?? ''),
    id: String(row.id ?? row._id ?? ''),
    telegramUserId: String(row.telegram_user_id ?? row.telegramUserId ?? 'default'),
    phone: String(row.phone || ''),
    tid: String(row.tid || ''),
    token: String(row.token || ''),
    userId: String(row.user_id ?? row.userId ?? ''),
    userName: String(row.user_name ?? row.userName ?? 'Toing User'),
    email: String(row.email || ''),
    isActive: Boolean(row.is_active ?? row.isActive),
    isUsed: Boolean(row.is_used ?? row.isUsed),
    claimedReferral: Boolean(row.claimed_referral ?? row.claimedReferral),
    addresses: Array.isArray(row.addresses) ? row.addresses : [],
    selectedAddressId: String(row.selected_address_id ?? row.selectedAddressId ?? ''),
    rawSession: row.raw_session && typeof row.raw_session === 'object' ? row.raw_session : (row.rawSession || {}),
    lastLogin: row.last_login || row.lastLogin || new Date().toISOString(),
    createdAt: row.created_at || row.createdAt || new Date().toISOString(),
    updatedAt: row.updated_at || row.updatedAt || new Date().toISOString(),
  };
}

const mergeAddressLists = (primary = [], secondary = []) => {
  const out = [];
  const seenIds = new Set();
  const seenLocs = new Set();
  const push = (item) => {
    if (!item) return;
    const id = item.id ? String(item.id) : '';
    const lat = item.lat ? Number(item.lat).toFixed(4) : '';
    const lng = item.lng ? Number(item.lng).toFixed(4) : '';
    const line = String(item.address_line1 || item.address || '').trim().toLowerCase();
    const locKey = (lat && lng && line) ? `${lat},${lng},${line}` : '';
    if (id && seenIds.has(id)) return;
    if (locKey && seenLocs.has(locKey)) return;
    if (id) seenIds.add(id);
    if (locKey) seenLocs.add(locKey);
    out.push({ ...item, addedAt: item.addedAt || Date.now() });
  };
  (Array.isArray(primary) ? primary : []).forEach(push);
  (Array.isArray(secondary) ? secondary : []).forEach(push);
  return out;
};

async function findSupabaseAccountById(sb, id, tgUserId = null) {
  const key = String(id || '').trim();
  if (!key) return null;
  let query = sb.from('accounts').select('*');
  if (UUID_RE.test(key)) {
    query = query.eq('id', key);
  } else {
    query = query.eq('phone', key);
  }
  if (tgUserId) query = query.eq('telegram_user_id', normTgId(tgUserId));
  const { data, error } = await query.limit(1).maybeSingle();
  if (error) {
    if (isTableMissingError(error)) warnMissingTableOnce(error);
    return null;
  }
  return data;
}

const AccountRepo = {
  async getAll(tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('accounts')
        .select('*')
        .eq('telegram_user_id', uid)
        .order('updated_at', { ascending: false });
      if (!error) return (data || []).map(formatAccount);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    return Array.from(memAccounts.values()).filter((a) => normTgId(a.telegramUserId) === uid);
  },

  async getActive(tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const sb = getClient();
    if (sb) {
      const { data: active, error } = await sb
        .from('accounts')
        .select('*')
        .eq('telegram_user_id', uid)
        .eq('is_active', true)
        .limit(1)
        .maybeSingle();
      if (!error) {
        if (active) return formatAccount(active);
        const { data: latest } = await sb
          .from('accounts')
          .select('*')
          .eq('telegram_user_id', uid)
          .order('updated_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        return formatAccount(latest);
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    const list = Array.from(memAccounts.values()).filter((a) => normTgId(a.telegramUserId) === uid);
    return list.find((a) => a.isActive) || list[0] || null;
  },

  async findByPhone(phone, tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('accounts')
        .select('*')
        .eq('telegram_user_id', uid)
        .eq('phone', String(phone || ''))
        .maybeSingle();
      if (!error) return formatAccount(data);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    return memAccounts.get(`${uid}:${phone}`) || null;
  },

  async findById(id, tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const sb = getClient();
    if (sb) {
      const row = await findSupabaseAccountById(sb, id, uid);
      if (row) return formatAccount(row);
    }
    for (const acc of memAccounts.values()) {
      if (normTgId(acc.telegramUserId) === uid && (acc._id === id || acc.phone === id)) return acc;
    }
    return null;
  },

  async saveOrUpdate(accountData) {
    const uid = normTgId(accountData.telegramUserId);
    const payload = { ...accountData, telegramUserId: uid };
    const sb = getClient();
    if (sb) {
      if (payload.isActive) {
        await sb.from('accounts').update({ is_active: false }).eq('telegram_user_id', uid);
      }
      const existing = await this.findByPhone(payload.phone, uid);
      const nowIso = new Date().toISOString();
      const row = {
        telegram_user_id: uid,
        phone: String(payload.phone || ''),
        tid: payload.tid !== undefined ? String(payload.tid || '') : (existing?.tid || ''),
        token: payload.token !== undefined ? String(payload.token || '') : (existing?.token || ''),
        user_id: payload.userId !== undefined ? String(payload.userId || '') : (existing?.userId || ''),
        user_name: payload.userName !== undefined ? String(payload.userName || 'Toing User') : (existing?.userName || 'Toing User'),
        email: payload.email !== undefined ? String(payload.email || '') : (existing?.email || ''),
        is_active: payload.isActive !== undefined ? Boolean(payload.isActive) : Boolean(existing?.isActive),
        is_used: payload.isUsed !== undefined ? Boolean(payload.isUsed) : Boolean(existing?.isUsed),
        claimed_referral: payload.claimedReferral !== undefined ? Boolean(payload.claimedReferral) : Boolean(existing?.claimedReferral),
        addresses: Array.isArray(payload.addresses) ? payload.addresses : (existing?.addresses || []),
        selected_address_id: payload.selectedAddressId !== undefined ? String(payload.selectedAddressId || '') : (existing?.selectedAddressId || ''),
        raw_session: payload.rawSession && typeof payload.rawSession === 'object' ? payload.rawSession : (existing?.rawSession || {}),
        last_login: nowIso,
        updated_at: nowIso,
      };
      const { data, error } = await sb
        .from('accounts')
        .upsert(row, { onConflict: 'telegram_user_id,phone' })
        .select('*')
        .single();
      if (!error) return formatAccount(data);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    if (payload.isActive) {
      for (const a of memAccounts.values()) {
        if (normTgId(a.telegramUserId) === uid) a.isActive = false;
      }
    }
    const saved = {
      _id: 'acc_' + Date.now() + '_' + Math.random().toString(16).slice(2, 6),
      ...payload,
      updatedAt: new Date().toISOString(),
    };
    memAccounts.set(`${uid}:${payload.phone}`, saved);
    return saved;
  },

  async setActive(id, tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const sb = getClient();
    if (sb) {
      const target = await findSupabaseAccountById(sb, id, uid);
      if (target) {
        await sb.from('accounts').update({ is_active: false }).eq('telegram_user_id', uid);
        const { data } = await sb
          .from('accounts')
          .update({ is_active: true, updated_at: new Date().toISOString() })
          .eq('id', target.id)
          .select('*')
          .single();
        return formatAccount(data);
      }
    }
    let target = null;
    for (const a of memAccounts.values()) {
      if (normTgId(a.telegramUserId) !== uid) continue;
      if (a._id === id || a.phone === id) {
        a.isActive = true;
        target = a;
      } else {
        a.isActive = false;
      }
    }
    return target;
  },

  async delete(id, tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const sb = getClient();
    if (sb) {
      const existing = await findSupabaseAccountById(sb, id, uid);
      if (existing) {
        await this.preserveAccountAddresses(formatAccount(existing), uid);
        const { data } = await sb.from('accounts').delete().eq('id', existing.id).select('*').maybeSingle();
        return formatAccount(data);
      }
      return null;
    }
    for (const [key, acc] of memAccounts.entries()) {
      if (normTgId(acc.telegramUserId) === uid && (acc._id === id || acc.phone === id)) {
        await this.preserveAccountAddresses(acc, uid);
        memAccounts.delete(key);
        return true;
      }
    }
    return false;
  },

  async toggleUsed(id, tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const sb = getClient();
    if (sb) {
      const existing = await findSupabaseAccountById(sb, id, uid);
      if (existing) {
        const { data } = await sb
          .from('accounts')
          .update({ is_used: !existing.is_used, updated_at: new Date().toISOString() })
          .eq('id', existing.id)
          .select('*')
          .single();
        return formatAccount(data);
      }
      return null;
    }
    for (const acc of memAccounts.values()) {
      if (normTgId(acc.telegramUserId) === uid && (acc._id === id || acc.phone === id)) {
        acc.isUsed = !acc.isUsed;
        return acc;
      }
    }
    return null;
  },

  async deleteAll(tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const sb = getClient();
    if (sb) {
      const accs = await this.getAll(uid);
      for (const acc of accs) {
        await this.preserveAccountAddresses(acc, uid);
      }
      const { error } = await sb.from('accounts').delete().eq('telegram_user_id', uid);
      if (!error) return true;
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    for (const [key, acc] of memAccounts.entries()) {
      if (normTgId(acc.telegramUserId) === uid) {
        await this.preserveAccountAddresses(acc, uid);
        memAccounts.delete(key);
      }
    }
    return true;
  },

  async setBulkUsed(ids = [], isUsed = true, tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const idList = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
    if (!idList.length) return 0;
    const sb = getClient();
    if (sb) {
      const uuids = idList.filter((x) => UUID_RE.test(x));
      if (uuids.length > 0) {
        const { data, error } = await sb
          .from('accounts')
          .update({ is_used: Boolean(isUsed), updated_at: new Date().toISOString() })
          .eq('telegram_user_id', uid)
          .in('id', uuids)
          .select('id');
        if (!error) return (data || []).length;
        if (isTableMissingError(error)) warnMissingTableOnce(error);
      }
    }
    let count = 0;
    for (const acc of memAccounts.values()) {
      if (normTgId(acc.telegramUserId) === uid && (idList.includes(String(acc._id)) || idList.includes(String(acc.phone)))) {
        acc.isUsed = Boolean(isUsed);
        count++;
      }
    }
    return count;
  },

  async deleteBulk(ids = [], tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const idList = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
    if (!idList.length) return 0;
    const sb = getClient();
    if (sb) {
      const uuids = idList.filter((x) => UUID_RE.test(x));
      if (uuids.length > 0) {
        const { data: existing } = await sb
          .from('accounts')
          .select('*')
          .eq('telegram_user_id', uid)
          .in('id', uuids);
        for (const row of existing || []) {
          await this.preserveAccountAddresses(formatAccount(row), uid);
        }
        const { data: deleted, error } = await sb
          .from('accounts')
          .delete()
          .eq('telegram_user_id', uid)
          .in('id', uuids)
          .select('id');
        if (!error) return (deleted || []).length;
        if (isTableMissingError(error)) warnMissingTableOnce(error);
      }
    }
    let count = 0;
    for (const [key, acc] of memAccounts.entries()) {
      if (normTgId(acc.telegramUserId) === uid && (idList.includes(String(acc._id)) || idList.includes(String(acc.phone)))) {
        await this.preserveAccountAddresses(acc, uid);
        memAccounts.delete(key);
        count++;
      }
    }
    return count;
  },

  async clearBulkAddresses(ids = [], tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const idList = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
    if (!idList.length) return 0;
    const sb = getClient();
    if (sb) {
      const uuids = idList.filter((x) => UUID_RE.test(x));
      let count = 0;
      for (const id of uuids) {
        const row = await findSupabaseAccountById(sb, id, uid);
        if (!row) continue;
        const nextRaw = { ...(row.raw_session || {}), addressesCleared: true };
        await sb
          .from('accounts')
          .update({ addresses: [], selected_address_id: '', raw_session: nextRaw, updated_at: new Date().toISOString() })
          .eq('id', row.id);
        count++;
      }
      if (uuids.length > 0) return count;
    }
    let count = 0;
    for (const acc of memAccounts.values()) {
      if (normTgId(acc.telegramUserId) === uid && (idList.includes(String(acc._id)) || idList.includes(String(acc.phone)))) {
        acc.addresses = [];
        acc.selectedAddressId = '';
        acc.rawSession = { ...(acc.rawSession || {}), addressesCleared: true };
        count++;
      }
    }
    return count;
  },

  async addAddress(accountId, addressObj) {
    if (addressObj && !addressObj.addedAt) addressObj.addedAt = Date.now();
    const sb = getClient();
    if (sb) {
      const row = await findSupabaseAccountById(sb, accountId);
      if (row) {
        const addresses = [...(Array.isArray(row.addresses) ? row.addresses : []), addressObj];
        const sel = row.selected_address_id || addressObj.id || '';
        const { data } = await sb
          .from('accounts')
          .update({ addresses, selected_address_id: sel, updated_at: new Date().toISOString() })
          .eq('id', row.id)
          .select('*')
          .single();
        return formatAccount(data);
      }
    }
    for (const acc of memAccounts.values()) {
      if (acc._id === accountId || acc.phone === accountId) {
        if (!acc.addresses) acc.addresses = [];
        acc.addresses.push(addressObj);
        if (!acc.selectedAddressId) acc.selectedAddressId = addressObj.id;
        return acc;
      }
    }
    return null;
  },

  async updateAddress(accountId, addressId, updatedFields) {
    const sb = getClient();
    if (sb) {
      const row = await findSupabaseAccountById(sb, accountId);
      if (row) {
        const addresses = (Array.isArray(row.addresses) ? row.addresses : []).map((addr) =>
          String(addr.id || addr._id) === String(addressId) ? { ...addr, ...updatedFields } : addr
        );
        const { data } = await sb
          .from('accounts')
          .update({ addresses, updated_at: new Date().toISOString() })
          .eq('id', row.id)
          .select('*')
          .single();
        return formatAccount(data);
      }
    }
    for (const acc of memAccounts.values()) {
      if (acc._id === accountId || acc.phone === accountId) {
        if (acc.addresses) {
          acc.addresses = acc.addresses.map((addr) =>
            String(addr.id || addr._id) === String(addressId) ? { ...addr, ...updatedFields } : addr
          );
        }
        return acc;
      }
    }
    return null;
  },

  async deleteAddress(accountId, addressId) {
    const sb = getClient();
    if (sb) {
      const row = await findSupabaseAccountById(sb, accountId);
      if (row) {
        const addresses = (Array.isArray(row.addresses) ? row.addresses : []).filter(
          (addr) => String(addr.id || addr._id) !== String(addressId)
        );
        const sel =
          String(row.selected_address_id) === String(addressId)
            ? addresses[0]?.id || ''
            : row.selected_address_id || '';
        const { data } = await sb
          .from('accounts')
          .update({ addresses, selected_address_id: sel, updated_at: new Date().toISOString() })
          .eq('id', row.id)
          .select('*')
          .single();
        return formatAccount(data);
      }
    }
    for (const acc of memAccounts.values()) {
      if (acc._id === accountId || acc.phone === accountId) {
        if (acc.addresses) {
          acc.addresses = acc.addresses.filter((addr) => String(addr.id || addr._id) !== String(addressId));
          if (String(acc.selectedAddressId) === String(addressId)) {
            acc.selectedAddressId = acc.addresses[0]?.id || '';
          }
        }
        return acc;
      }
    }
    return null;
  },

  async setSelectedAddress(accountId, addressId) {
    const sb = getClient();
    if (sb) {
      const row = await findSupabaseAccountById(sb, accountId);
      if (row) {
        const { data } = await sb
          .from('accounts')
          .update({ selected_address_id: String(addressId || ''), updated_at: new Date().toISOString() })
          .eq('id', row.id)
          .select('*')
          .single();
        return formatAccount(data);
      }
    }
    for (const acc of memAccounts.values()) {
      if (acc._id === accountId || acc.phone === accountId) {
        acc.selectedAddressId = addressId;
        return acc;
      }
    }
    return null;
  },

  async updateAddresses(accountId, addresses) {
    const list = Array.isArray(addresses) ? addresses : [];
    const sb = getClient();
    if (sb) {
      const row = await findSupabaseAccountById(sb, accountId);
      if (row) {
        const { data } = await sb
          .from('accounts')
          .update({ addresses: list, updated_at: new Date().toISOString() })
          .eq('id', row.id)
          .select('*')
          .single();
        return formatAccount(data);
      }
    }
    for (const acc of memAccounts.values()) {
      if (acc._id === accountId || acc.phone === accountId) {
        acc.addresses = list;
        return acc;
      }
    }
    return null;
  },

  async getUserAddresses(tgUserId = 'default') {
    const uid = normTgId(tgUserId);
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('user_addresses')
        .select('*')
        .eq('telegram_user_id', uid)
        .maybeSingle();
      if (!error) {
        return {
          addresses: Array.isArray(data?.addresses) ? data.addresses : [],
          selectedAddressId: String(data?.selected_address_id || ''),
        };
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    const mem = memUserAddresses.get(uid);
    return {
      addresses: Array.isArray(mem?.addresses) ? mem.addresses : [],
      selectedAddressId: mem?.selectedAddressId || '',
    };
  },

  async _saveUserAddressState(tgUserId, addresses, selectedAddressId) {
    const uid = normTgId(tgUserId);
    const list = Array.isArray(addresses) ? addresses : [];
    const sel = selectedAddressId || list[0]?.id || '';
    const sb = getClient();
    if (sb) {
      const { error } = await sb.from('user_addresses').upsert(
        {
          telegram_user_id: uid,
          addresses: list,
          selected_address_id: String(sel),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'telegram_user_id' }
      );
      if (!error) return { addresses: list, selectedAddressId: sel };
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    memUserAddresses.set(uid, { addresses: list, selectedAddressId: sel });
    return { addresses: list, selectedAddressId: sel };
  },

  async preserveAccountAddresses(acc, tgUserId = 'default') {
    if (!acc) return;
    const uid = normTgId(tgUserId || acc.telegramUserId);
    const accAddrs = Array.isArray(acc.addresses) ? acc.addresses : [];
    if (accAddrs.length === 0) return;
    const cur = await this.getUserAddresses(uid);
    const merged = mergeAddressLists(cur.addresses, accAddrs);
    const sel = cur.selectedAddressId || acc.selectedAddressId || merged[0]?.id || '';
    await this._saveUserAddressState(uid, merged, sel);
  },

  async syncUserAddress(tgUserId, addrObj, makeSelected = true) {
    if (!addrObj) return;
    const uid = normTgId(tgUserId);
    const withTs = { ...addrObj, addedAt: addrObj.addedAt || Date.now() };
    const cur = await this.getUserAddresses(uid);
    const filtered = cur.addresses.filter((a) => String(a.id || a._id) !== String(withTs.id));
    const merged = mergeAddressLists([withTs], filtered);
    const sel = makeSelected ? withTs.id : (cur.selectedAddressId || withTs.id);
    return await this._saveUserAddressState(uid, merged, sel);
  },

  async updateUserAddress(tgUserId, addressId, updatedFields) {
    const uid = normTgId(tgUserId);
    const cur = await this.getUserAddresses(uid);
    let found = false;
    const next = cur.addresses.map((addr) => {
      if (String(addr.id || addr._id) === String(addressId)) {
        found = true;
        return { ...addr, ...updatedFields };
      }
      return addr;
    });
    if (!found) {
      next.unshift({ ...updatedFields, addedAt: updatedFields.addedAt || Date.now() });
    }
    const nextSel =
      String(cur.selectedAddressId) === String(addressId) && updatedFields.id
        ? updatedFields.id
        : cur.selectedAddressId;
    return await this._saveUserAddressState(uid, next, nextSel);
  },

  async deleteUserAddress(tgUserId, addressId) {
    const uid = normTgId(tgUserId);
    const cur = await this.getUserAddresses(uid);
    const next = cur.addresses.filter((addr) => String(addr.id || addr._id) !== String(addressId));
    const nextSel =
      String(cur.selectedAddressId) === String(addressId) ? (next[0]?.id || '') : cur.selectedAddressId;
    return await this._saveUserAddressState(uid, next, nextSel);
  },

  async setUserSelectedAddress(tgUserId, addressId) {
    const uid = normTgId(tgUserId);
    const cur = await this.getUserAddresses(uid);
    return await this._saveUserAddressState(uid, cur.addresses, addressId);
  },

  mergeAddressLists,

  async cleanupExpiredAddresses(maxAgeMs = 2 * 60 * 60 * 1000, onDelete = null) {
    const cutoff = Date.now() - maxAgeMs;
    let removedCount = 0;
    const processAcc = async (acc, saveFn) => {
      const list = Array.isArray(acc.addresses) ? acc.addresses : [];
      const expired = list.filter(
        (a) =>
          a &&
          a.addedAt &&
          !a.isUserSaved &&
          String(a.id || a._id) !== String(acc.selectedAddressId || '') &&
          Number(a.addedAt) <= cutoff
      );
      if (expired.length === 0) return;
      const expiredIds = new Set(expired.map((a) => String(a.id || a._id)));
      acc.addresses = list.filter((a) => !expiredIds.has(String(a.id || a._id)));
      if (expiredIds.has(String(acc.selectedAddressId))) {
        acc.selectedAddressId = acc.addresses[0]?.id || '';
      }
      removedCount += expired.length;
      await saveFn();
      if (typeof onDelete === 'function') {
        for (const ex of expired) {
          try { await onDelete(acc, ex); } catch (e) {}
        }
      }
    };

    const sb = getClient();
    if (sb) {
      const { data: rows, error } = await sb.from('accounts').select('*');
      if (!error) {
        for (const row of rows || []) {
          const acc = formatAccount(row);
          if (!acc.addresses.length) continue;
          await processAcc(acc, async () => {
            await sb
              .from('accounts')
              .update({
                addresses: acc.addresses,
                selected_address_id: acc.selectedAddressId,
                updated_at: new Date().toISOString(),
              })
              .eq('id', row.id);
          });
        }
        return removedCount;
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    for (const acc of memAccounts.values()) {
      await processAcc(acc, async () => {});
    }
    return removedCount;
  },
};

module.exports = { AccountRepo };
