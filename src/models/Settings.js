const {
  getSupabase,
  isSupabaseConfigured,
  isTableMissingError,
  warnMissingTableOnce,
} = require('../config/supabase');

const memBulkAccess = new Map();

let memSettings = {
  key: 'app_config',
  orderFee: 0,
  minDeposit: 0,
  forceJoinEnabled: false,
  forceJoinChannel: '',
  forceJoinUrl: '',
  defaultBulkLimit: 20,
};

function getClient() {
  if (!isSupabaseConfigured()) return null;
  return getSupabase();
}

const formatSettings = (doc) => ({
  orderFee: 0,
  minDeposit: Number(doc?.min_deposit ?? doc?.minDeposit ?? 0),
  forceJoinEnabled: Boolean(doc?.force_join_enabled ?? doc?.forceJoinEnabled),
  forceJoinChannel: String(doc?.force_join_channel ?? doc?.forceJoinChannel ?? ''),
  forceJoinUrl: String(doc?.force_join_url ?? doc?.forceJoinUrl ?? ''),
  defaultBulkLimit: Math.max(1, Math.round(Number(doc?.default_bulk_limit ?? doc?.defaultBulkLimit ?? 20))),
});

function isMissingColErr(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return code === '42703' || code === 'PGRST204' || /column .* does not exist|could not find .* column/i.test(msg);
}

const formatBulkDoc = (row) => {
  if (!row) return null;
  return {
    telegramUserId: String(row.telegram_user_id ?? row.telegramUserId ?? ''),
    maxJson: Number(row.max_json ?? row.maxJson ?? 0),
    usedCount: Number(row.used_count ?? row.usedCount ?? 0),
    expiresAt: row.expires_at || row.expiresAt || null,
    referredBy: String(row.referred_by ?? row.referredBy ?? ''),
    pendingReferredBy: String(row.pending_referred_by ?? row.pendingReferredBy ?? ''),
    referStatus: String(row.refer_status ?? row.referStatus ?? ''),
    refereeUsername: String(row.referee_username ?? row.refereeUsername ?? ''),
    refereeName: String(row.referee_name ?? row.refereeName ?? ''),
    referCount: Number(row.refer_count ?? row.referCount ?? 0),
    spentReferPoints: Number(row.spent_refer_points ?? row.spentReferPoints ?? 0),
    bonusJson: Number(row.bonus_json ?? row.bonusJson ?? 0),
  };
};

const SettingsRepo = {
  async get() {
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('settings')
        .select('*')
        .eq('key', 'app_config')
        .maybeSingle();
      if (!error) {
        if (!data) {
          const { data: created } = await sb
            .from('settings')
            .upsert({ key: 'app_config', order_fee: 0, min_deposit: 0 }, { onConflict: 'key' })
            .select('*')
            .maybeSingle();
          return formatSettings(created || memSettings);
        }
        return formatSettings(data);
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    return formatSettings(memSettings);
  },

  async update({ orderFee, minDeposit, forceJoinEnabled, forceJoinChannel, forceJoinUrl, defaultBulkLimit }) {
    const dbPatch = { updated_at: new Date().toISOString() };
    const memPatch = {};
    if (orderFee !== undefined && !isNaN(Number(orderFee)) && Number(orderFee) >= 0) {
      const val = Math.round(Number(orderFee) * 100) / 100;
      dbPatch.order_fee = val;
      memPatch.orderFee = val;
    }
    if (minDeposit !== undefined && !isNaN(Number(minDeposit)) && Number(minDeposit) >= 0) {
      const val = Math.round(Number(minDeposit));
      dbPatch.min_deposit = val;
      memPatch.minDeposit = val;
    }
    if (forceJoinEnabled !== undefined) {
      dbPatch.force_join_enabled = Boolean(forceJoinEnabled);
      memPatch.forceJoinEnabled = Boolean(forceJoinEnabled);
    }
    if (forceJoinChannel !== undefined) {
      const val = String(forceJoinChannel).trim();
      dbPatch.force_join_channel = val;
      memPatch.forceJoinChannel = val;
    }
    if (forceJoinUrl !== undefined) {
      const val = String(forceJoinUrl).trim();
      dbPatch.force_join_url = val;
      memPatch.forceJoinUrl = val;
    }
    if (defaultBulkLimit !== undefined && !isNaN(Number(defaultBulkLimit)) && Number(defaultBulkLimit) >= 1) {
      const val = Math.round(Number(defaultBulkLimit));
      dbPatch.default_bulk_limit = val;
      memPatch.defaultBulkLimit = val;
    }

    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('settings')
        .upsert({ key: 'app_config', ...dbPatch }, { onConflict: 'key' })
        .select('*')
        .single();
      if (!error) return formatSettings(data);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    memSettings = { ...memSettings, ...memPatch };
    return formatSettings(memSettings);
  },
};

const getAdminIds = () => {
  const raw = process.env.ADMIN_TG_IDS || '8477477601';
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
};

const isAdminUser = (tgUserId) => {
  const uid = String(tgUserId || '').trim();
  if (!uid) return false;
  return getAdminIds().includes(uid);
};

const BulkAccessRepo = {
  async getCustom(tgUserId) {
    const uid = String(tgUserId || '').trim();
    if (!uid) return null;
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('bulk_access')
        .select('*')
        .eq('telegram_user_id', uid)
        .maybeSingle();
      if (!error) return formatBulkDoc(data);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    return formatBulkDoc(memBulkAccess.get(uid) || null);
  },

  async getEffectiveLimit(tgUserId, isAdmin = false) {
    if (isAdmin) {
      return {
        isUnlimited: true,
        isCustom: false,
        maxJson: Infinity,
        usedCount: 0,
        remaining: Infinity,
        bonusJson: 0,
        referCount: 0,
        expiresAt: null,
      };
    }
    const cfg = await SettingsRepo.get();
    const defLimit = Math.max(1, Number(cfg.defaultBulkLimit || 20));
    const doc = await this.getCustom(tgUserId);
    const bonusJson = Math.max(0, Math.round(Number(doc?.bonusJson || 0)));
    const referCount = Math.max(0, Math.round(Number(doc?.referCount || 0)));
    if (doc && Number(doc.maxJson) > 0) {
      const exp = doc.expiresAt ? new Date(doc.expiresAt).getTime() : null;
      if (!exp || exp > Date.now()) {
        const maxJson = Math.round(Number(doc.maxJson));
        const usedCount = Math.max(0, Math.round(Number(doc.usedCount || 0)));
        const customRem = Math.max(0, maxJson - usedCount);
        return {
          isUnlimited: false,
          isCustom: true,
          maxJson,
          usedCount,
          bonusJson,
          referCount,
          remaining: customRem + bonusJson,
          expiresAt: doc.expiresAt ? new Date(doc.expiresAt) : null,
        };
      }
    }
    return {
      isUnlimited: false,
      isCustom: false,
      maxJson: defLimit,
      usedCount: 0,
      bonusJson,
      referCount,
      remaining: defLimit + bonusJson,
      expiresAt: null,
    };
  },

  async recomputeReferrerCount(referrerId) {
    const refId = String(referrerId || '').trim();
    if (!refId) return { referCount: 0, spentReferPoints: 0, availablePoints: 0 };

    const sb = getClient();
    if (sb) {
      const { count, error: cntErr } = await sb
        .from('bulk_access')
        .select('telegram_user_id', { count: 'exact', head: true })
        .eq('referred_by', refId)
        .eq('refer_status', 'verified');

      if (!cntErr) {
        const activeCount = Math.max(0, Number(count || 0));
        const { data: refRow } = await sb
          .from('bulk_access')
          .select('spent_refer_points')
          .eq('telegram_user_id', refId)
          .maybeSingle();
        const spent = Math.max(0, Number(refRow?.spent_refer_points || 0));
        await sb.from('bulk_access').upsert(
          {
            telegram_user_id: refId,
            refer_count: activeCount,
            spent_refer_points: spent,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'telegram_user_id' }
        );
        return {
          referCount: activeCount,
          spentReferPoints: spent,
          availablePoints: Math.max(0, activeCount - spent),
        };
      }
      if (isTableMissingError(cntErr)) warnMissingTableOnce(cntErr);
    }

    let activeCount = 0;
    for (const d of memBulkAccess.values()) {
      if (String(d.referredBy) === refId && d.referStatus === 'verified') activeCount += 1;
    }
    const refDoc = memBulkAccess.get(refId) || {
      telegramUserId: refId,
      maxJson: 0,
      usedCount: 0,
      referCount: 0,
      spentReferPoints: 0,
      bonusJson: 0,
      referredBy: '',
      pendingReferredBy: '',
      referStatus: '',
      refereeUsername: '',
      refereeName: '',
      expiresAt: null,
    };
    refDoc.referCount = activeCount;
    memBulkAccess.set(refId, refDoc);
    const spent = Math.max(0, Number(refDoc.spentReferPoints || 0));
    return {
      referCount: activeCount,
      spentReferPoints: spent,
      availablePoints: Math.max(0, activeCount - spent),
    };
  },

  async recordPendingReferral(newUserId, referrerId, meta = {}) {
    const uid = String(newUserId || '').trim();
    const refId = String(referrerId || '').trim();
    const username = String(meta?.username || '').replace(/^@/, '').trim().slice(0, 64);
    const firstName = String(meta?.firstName || '').trim().slice(0, 64);
    if (!uid || !refId || uid === refId) return { recorded: false, reason: 'invalid' };
    if (!/^\d+$/.test(refId)) return { recorded: false, reason: 'invalid_ref' };

    const doc = await this.getCustom(uid);
    // Permanent lock: once linked, left_channel, pending, or failed, NEVER accept a new/repeat referrer!
    if (doc && (doc.referredBy || doc.pendingReferredBy || doc.referStatus === 'failed' || doc.referStatus === 'left_channel' || doc.referStatus === 'verified')) {
      return { recorded: false, reason: 'already_tracked' };
    }

    const sb = getClient();
    if (sb) {
      if (!doc) {
        const payload = {
          telegram_user_id: uid,
          pending_referred_by: refId,
          refer_status: 'pending',
          referee_username: username,
          referee_name: firstName,
        };
        let { error } = await sb.from('bulk_access').insert(payload);
        if (error && isMissingColErr(error)) {
          delete payload.referee_username;
          delete payload.referee_name;
          ({ error } = await sb.from('bulk_access').insert(payload));
        }
        if (!error) return { recorded: true, referrerId: refId };
        if (String(error.code) === '23505') return { recorded: false, reason: 'already_tracked' };
        if (isTableMissingError(error)) warnMissingTableOnce(error);
      } else {
        const patch = {
          pending_referred_by: refId,
          refer_status: 'pending',
          referee_username: username,
          referee_name: firstName,
          updated_at: new Date().toISOString(),
        };
        let { data, error } = await sb
          .from('bulk_access')
          .update(patch)
          .eq('telegram_user_id', uid)
          .eq('referred_by', '')
          .eq('pending_referred_by', '')
          .not('refer_status', 'in', '(failed,verified,left_channel)')
          .select('telegram_user_id')
          .maybeSingle();
        if (error && isMissingColErr(error)) {
          delete patch.referee_username;
          delete patch.referee_name;
          ({ data, error } = await sb
            .from('bulk_access')
            .update(patch)
            .eq('telegram_user_id', uid)
            .eq('referred_by', '')
            .eq('pending_referred_by', '')
            .select('telegram_user_id')
            .maybeSingle());
        }
        if (!error) return data ? { recorded: true, referrerId: refId } : { recorded: false, reason: 'already_tracked' };
        if (isTableMissingError(error)) warnMissingTableOnce(error);
      }
    }

    const existing = memBulkAccess.get(uid) || {
      telegramUserId: uid,
      maxJson: 0,
      usedCount: 0,
      referCount: 0,
      spentReferPoints: 0,
      bonusJson: 0,
      referredBy: '',
      pendingReferredBy: '',
      referStatus: '',
      refereeUsername: '',
      refereeName: '',
      expiresAt: null,
    };
    if (existing.referredBy || existing.pendingReferredBy || existing.referStatus === 'failed' || existing.referStatus === 'left_channel' || existing.referStatus === 'verified') {
      return { recorded: false, reason: 'already_tracked' };
    }
    existing.pendingReferredBy = refId;
    existing.referStatus = 'pending';
    existing.refereeUsername = username;
    existing.refereeName = firstName;
    memBulkAccess.set(uid, existing);
    return { recorded: true, referrerId: refId };
  },

  async finalizeReferralOnVerify(newUserId, bonusPerRefer = 10, meta = {}) {
    const uid = String(newUserId || '').trim();
    const bonus = Math.max(0, Math.round(Number(bonusPerRefer) || 0));
    const username = String(meta?.username || '').replace(/^@/, '').trim().slice(0, 64);
    const firstName = String(meta?.firstName || '').trim().slice(0, 64);
    if (!uid) return { credited: false };

    const sb = getClient();
    if (sb) {
      // STRICT: only credit if referred_by is EMPTY and refer_status is 'pending' (never re-credit!)
      const { data: pendingDoc, error } = await sb
        .from('bulk_access')
        .select('*')
        .eq('telegram_user_id', uid)
        .eq('referred_by', '')
        .eq('refer_status', 'pending')
        .neq('pending_referred_by', '')
        .maybeSingle();

      if (!error) {
        if (!pendingDoc || !pendingDoc.pending_referred_by) return { credited: false };
        const refId = String(pendingDoc.pending_referred_by).trim();
        if (!refId || refId === uid) return { credited: false };

        const claimPatch = {
          referred_by: refId,
          pending_referred_by: '',
          refer_status: 'verified',
          updated_at: new Date().toISOString(),
        };
        if (username) claimPatch.referee_username = username;
        if (firstName) claimPatch.referee_name = firstName;

        let { data: claimed, error: claimErr } = await sb
          .from('bulk_access')
          .update(claimPatch)
          .eq('telegram_user_id', uid)
          .eq('referred_by', '')
          .eq('pending_referred_by', refId)
          .eq('refer_status', 'pending')
          .select('telegram_user_id')
          .maybeSingle();

        if (claimErr && isMissingColErr(claimErr)) {
          delete claimPatch.referee_username;
          delete claimPatch.referee_name;
          ({ data: claimed } = await sb
            .from('bulk_access')
            .update(claimPatch)
            .eq('telegram_user_id', uid)
            .eq('referred_by', '')
            .eq('pending_referred_by', refId)
            .eq('refer_status', 'pending')
            .select('telegram_user_id')
            .maybeSingle());
        }

        if (!claimed) return { credited: false };

        const { data: refRow } = await sb
          .from('bulk_access')
          .select('bonus_json')
          .eq('telegram_user_id', refId)
          .maybeSingle();
        const nextBonusJson = Number(refRow?.bonus_json || 0) + bonus;
        await sb.from('bulk_access').upsert(
          {
            telegram_user_id: refId,
            bonus_json: nextBonusJson,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'telegram_user_id' }
        );

        const counts = await this.recomputeReferrerCount(refId);
        return {
          credited: true,
          referrerId: refId,
          bonusAdded: bonus,
          referCount: counts.referCount,
          spentReferPoints: counts.spentReferPoints,
          totalBonus: nextBonusJson,
          availablePoints: counts.availablePoints,
        };
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const existingNew = memBulkAccess.get(uid);
    if (
      !existingNew ||
      existingNew.referredBy ||
      !existingNew.pendingReferredBy ||
      existingNew.referStatus !== 'pending'
    ) {
      return { credited: false };
    }
    const refId = String(existingNew.pendingReferredBy).trim();
    if (!refId || refId === uid) return { credited: false };

    existingNew.referredBy = refId;
    existingNew.pendingReferredBy = '';
    existingNew.referStatus = 'verified';
    if (username) existingNew.refereeUsername = username;
    if (firstName) existingNew.refereeName = firstName;
    memBulkAccess.set(uid, existingNew);

    const existingRef = memBulkAccess.get(refId) || {
      telegramUserId: refId,
      maxJson: 0,
      usedCount: 0,
      referCount: 0,
      spentReferPoints: 0,
      bonusJson: 0,
      referredBy: '',
      pendingReferredBy: '',
      referStatus: '',
      refereeUsername: '',
      refereeName: '',
      expiresAt: null,
    };
    existingRef.bonusJson = Number(existingRef.bonusJson || 0) + bonus;
    memBulkAccess.set(refId, existingRef);

    const counts = await this.recomputeReferrerCount(refId);
    return {
      credited: true,
      referrerId: refId,
      bonusAdded: bonus,
      referCount: counts.referCount,
      spentReferPoints: counts.spentReferPoints,
      totalBonus: existingRef.bonusJson,
      availablePoints: counts.availablePoints,
    };
  },

  async markRefereeLeftChannel(refereeUserId, meta = {}) {
    const uid = String(refereeUserId || '').trim();
    if (!uid) return { changed: false };
    const username = String(meta?.username || '').replace(/^@/, '').trim().slice(0, 64);
    const firstName = String(meta?.firstName || '').trim().slice(0, 64);

    const sb = getClient();
    if (sb) {
      const patch = {
        refer_status: 'left_channel',
        updated_at: new Date().toISOString(),
      };
      if (username) patch.referee_username = username;
      if (firstName) patch.referee_name = firstName;

      let { data: updated, error } = await sb
        .from('bulk_access')
        .update(patch)
        .eq('telegram_user_id', uid)
        .eq('refer_status', 'verified')
        .neq('referred_by', '')
        .select('*')
        .maybeSingle();

      if (error && isMissingColErr(error)) {
        delete patch.referee_username;
        delete patch.referee_name;
        ({ data: updated, error } = await sb
          .from('bulk_access')
          .update(patch)
          .eq('telegram_user_id', uid)
          .eq('refer_status', 'verified')
          .neq('referred_by', '')
          .select('*')
          .maybeSingle());
      }

      if (!error) {
        if (!updated || !updated.referred_by) return { changed: false };
        const refId = String(updated.referred_by).trim();
        const counts = await this.recomputeReferrerCount(refId);
        return {
          changed: true,
          referrerId: refId,
          refereeUserId: uid,
          refereeUsername: String(updated.referee_username || username || ''),
          refereeName: String(updated.referee_name || firstName || ''),
          referCount: counts.referCount,
          spentReferPoints: counts.spentReferPoints,
          availablePoints: counts.availablePoints,
        };
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const doc = memBulkAccess.get(uid);
    if (!doc || !doc.referredBy || doc.referStatus !== 'verified') return { changed: false };
    doc.referStatus = 'left_channel';
    if (username) doc.refereeUsername = username;
    if (firstName) doc.refereeName = firstName;
    memBulkAccess.set(uid, doc);
    const counts = await this.recomputeReferrerCount(doc.referredBy);
    return {
      changed: true,
      referrerId: String(doc.referredBy),
      refereeUserId: uid,
      refereeUsername: String(doc.refereeUsername || username || ''),
      refereeName: String(doc.refereeName || firstName || ''),
      referCount: counts.referCount,
      spentReferPoints: counts.spentReferPoints,
      availablePoints: counts.availablePoints,
    };
  },

  async markRefereeRejoinedChannel(refereeUserId, meta = {}) {
    const uid = String(refereeUserId || '').trim();
    if (!uid) return { changed: false };
    const username = String(meta?.username || '').replace(/^@/, '').trim().slice(0, 64);
    const firstName = String(meta?.firstName || '').trim().slice(0, 64);

    const sb = getClient();
    if (sb) {
      const patch = {
        refer_status: 'verified',
        updated_at: new Date().toISOString(),
      };
      if (username) patch.referee_username = username;
      if (firstName) patch.referee_name = firstName;

      let { data: updated, error } = await sb
        .from('bulk_access')
        .update(patch)
        .eq('telegram_user_id', uid)
        .eq('refer_status', 'left_channel')
        .neq('referred_by', '')
        .select('*')
        .maybeSingle();

      if (error && isMissingColErr(error)) {
        delete patch.referee_username;
        delete patch.referee_name;
        ({ data: updated, error } = await sb
          .from('bulk_access')
          .update(patch)
          .eq('telegram_user_id', uid)
          .eq('refer_status', 'left_channel')
          .neq('referred_by', '')
          .select('*')
          .maybeSingle());
      }

      if (!error) {
        if (!updated || !updated.referred_by) return { changed: false };
        const refId = String(updated.referred_by).trim();
        const counts = await this.recomputeReferrerCount(refId);
        return {
          changed: true,
          referrerId: refId,
          refereeUserId: uid,
          refereeUsername: String(updated.referee_username || username || ''),
          refereeName: String(updated.referee_name || firstName || ''),
          referCount: counts.referCount,
          spentReferPoints: counts.spentReferPoints,
          availablePoints: counts.availablePoints,
        };
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const doc = memBulkAccess.get(uid);
    if (!doc || !doc.referredBy || doc.referStatus !== 'left_channel') return { changed: false };
    doc.referStatus = 'verified';
    if (username) doc.refereeUsername = username;
    if (firstName) doc.refereeName = firstName;
    memBulkAccess.set(uid, doc);
    const counts = await this.recomputeReferrerCount(doc.referredBy);
    return {
      changed: true,
      referrerId: String(doc.referredBy),
      refereeUserId: uid,
      refereeUsername: String(doc.refereeUsername || username || ''),
      refereeName: String(doc.refereeName || firstName || ''),
      referCount: counts.referCount,
      spentReferPoints: counts.spentReferPoints,
      availablePoints: counts.availablePoints,
    };
  },

  async listTrackedReferees() {
    const sb = getClient();
    if (sb) {
      let { data, error } = await sb
        .from('bulk_access')
        .select('telegram_user_id, referred_by, refer_status, referee_username, referee_name')
        .neq('referred_by', '')
        .in('refer_status', ['verified', 'left_channel']);
      if (error && isMissingColErr(error)) {
        ({ data, error } = await sb
          .from('bulk_access')
          .select('telegram_user_id, referred_by, refer_status')
          .neq('referred_by', '')
          .in('refer_status', ['verified', 'left_channel']));
      }
      if (!error) return (data || []).map(formatBulkDoc);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    return Array.from(memBulkAccess.values())
      .filter((d) => d.referredBy && (d.referStatus === 'verified' || d.referStatus === 'left_channel'))
      .map(formatBulkDoc);
  },

  async markReferralFailed(newUserId) {
    const uid = String(newUserId || '').trim();
    if (!uid) return { failed: false };

    const sb = getClient();
    if (sb) {
      const { data: pendingDoc, error } = await sb
        .from('bulk_access')
        .select('pending_referred_by, refer_status')
        .eq('telegram_user_id', uid)
        .eq('referred_by', '')
        .neq('pending_referred_by', '')
        .maybeSingle();

      if (!error) {
        if (!pendingDoc || !pendingDoc.pending_referred_by) return { failed: false };
        const alreadyFailed = pendingDoc.refer_status === 'failed';
        await sb
          .from('bulk_access')
          .update({ refer_status: 'failed', updated_at: new Date().toISOString() })
          .eq('telegram_user_id', uid)
          .eq('referred_by', '');
        if (alreadyFailed) return { failed: false };
        return { failed: true, referrerId: String(pendingDoc.pending_referred_by) };
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const existing = memBulkAccess.get(uid);
    if (!existing || existing.referredBy || !existing.pendingReferredBy) {
      return { failed: false };
    }
    const alreadyFailed = existing.referStatus === 'failed';
    existing.referStatus = 'failed';
    memBulkAccess.set(uid, existing);
    if (alreadyFailed) return { failed: false };
    return { failed: true, referrerId: String(existing.pendingReferredBy) };
  },

  async getReferStats(tgUserId) {
    const uid = String(tgUserId || '').trim();
    const doc = await this.getCustom(uid);
    const referCount = Math.max(0, Math.round(Number(doc?.referCount || 0)));
    const spentReferPoints = Math.max(0, Math.round(Number(doc?.spentReferPoints || 0)));
    const availablePoints = Math.max(0, referCount - spentReferPoints);
    const bonusJson = Math.max(0, Math.round(Number(doc?.bonusJson || 0)));
    return {
      referCount,
      spentReferPoints,
      availablePoints,
      bonusJson,
      referStatus: String(doc?.referStatus || ''),
    };
  },

  async spendReferPoints(tgUserId, cost) {
    const uid = String(tgUserId || '').trim();
    const n = Math.max(1, Math.round(Number(cost) || 0));
    if (!uid) return { ok: false, reason: 'invalid_user' };

    const sb = getClient();
    if (sb) {
      const { data: rpcRows, error: rpcErr } = await sb.rpc('spend_refer_points', {
        p_user_id: uid,
        p_cost: n,
      });

      if (!rpcErr) {
        const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
        if (!row) return { ok: false, reason: 'insufficient_points', referCount: 0, spentReferPoints: 0, availablePoints: 0 };
        return {
          ok: Boolean(row.ok),
          reason: row.ok ? undefined : 'insufficient_points',
          referCount: Number(row.refer_count || 0),
          spentReferPoints: Number(row.spent_refer_points || 0),
          availablePoints: Number(row.available_points || 0),
        };
      }

      if (isTableMissingError(rpcErr)) {
        warnMissingTableOnce(rpcErr);
      } else {
        // Fallback optimistic check
        const stats = await this.getReferStats(uid);
        if (stats.availablePoints < n) {
          return { ok: false, reason: 'insufficient_points', ...stats };
        }
        const { data: updated } = await sb
          .from('bulk_access')
          .update({ spent_refer_points: stats.spentReferPoints + n, updated_at: new Date().toISOString() })
          .eq('telegram_user_id', uid)
          .eq('spent_refer_points', stats.spentReferPoints)
          .select('*')
          .maybeSingle();
        if (!updated) {
          const cur = await this.getReferStats(uid);
          return { ok: false, reason: 'insufficient_points', ...cur };
        }
        const referCount = Number(updated.refer_count || 0);
        const spentReferPoints = Number(updated.spent_refer_points || 0);
        return {
          ok: true,
          referCount,
          spentReferPoints,
          availablePoints: Math.max(0, referCount - spentReferPoints),
        };
      }
    }

    const doc = memBulkAccess.get(uid);
    const referCount = Math.max(0, Math.round(Number(doc?.referCount || 0)));
    const spent = Math.max(0, Math.round(Number(doc?.spentReferPoints || 0)));
    if (!doc || referCount - spent < n) {
      return {
        ok: false,
        reason: 'insufficient_points',
        referCount,
        spentReferPoints: spent,
        availablePoints: Math.max(0, referCount - spent),
      };
    }
    doc.spentReferPoints = spent + n;
    memBulkAccess.set(uid, doc);
    return {
      ok: true,
      referCount,
      spentReferPoints: doc.spentReferPoints,
      availablePoints: Math.max(0, referCount - doc.spentReferPoints),
    };
  },

  async refundReferPoints(tgUserId, cost) {
    const uid = String(tgUserId || '').trim();
    const n = Math.max(1, Math.round(Number(cost) || 0));
    if (!uid) return;

    const sb = getClient();
    if (sb) {
      const { data: doc, error } = await sb
        .from('bulk_access')
        .select('spent_refer_points')
        .eq('telegram_user_id', uid)
        .maybeSingle();
      if (!error && doc) {
        const nextSpent = Math.max(0, Number(doc.spent_refer_points || 0) - n);
        await sb
          .from('bulk_access')
          .update({ spent_refer_points: nextSpent, updated_at: new Date().toISOString() })
          .eq('telegram_user_id', uid);
        return;
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const doc = memBulkAccess.get(uid);
    if (!doc) return;
    doc.spentReferPoints = Math.max(0, Number(doc.spentReferPoints || 0) - n);
    memBulkAccess.set(uid, doc);
  },

  async recordReferral(newUserId, referrerId, bonusPerRefer = 10) {
    const pending = await this.recordPendingReferral(newUserId, referrerId);
    if (!pending.recorded) return { credited: false, reason: pending.reason };
    return this.finalizeReferralOnVerify(newUserId, bonusPerRefer);
  },

  async grant(tgUserId, days, maxJson) {
    const uid = String(tgUserId || '').trim();
    const d = Math.max(1, Number(days || 1));
    const m = Math.max(1, Math.round(Number(maxJson || 5)));
    const expiresAt = new Date(Date.now() + d * 86400000).toISOString();

    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('bulk_access')
        .upsert(
          {
            telegram_user_id: uid,
            max_json: m,
            used_count: 0,
            expires_at: expiresAt,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'telegram_user_id' }
        )
        .select('*')
        .single();
      if (!error) return formatBulkDoc(data);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const prev = memBulkAccess.get(uid) || {};
    const merged = { ...prev, telegramUserId: uid, maxJson: m, usedCount: 0, expiresAt };
    memBulkAccess.set(uid, merged);
    return merged;
  },

  async revoke(tgUserId) {
    const uid = String(tgUserId || '').trim();
    const sb = getClient();
    if (sb) {
      const { error } = await sb
        .from('bulk_access')
        .update({ max_json: 0, used_count: 0, expires_at: null, updated_at: new Date().toISOString() })
        .eq('telegram_user_id', uid);
      if (!error) return true;
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    const prev = memBulkAccess.get(uid);
    if (prev) {
      prev.maxJson = 0;
      prev.usedCount = 0;
      prev.expiresAt = null;
      memBulkAccess.set(uid, prev);
    }
    return true;
  },

  async consume(tgUserId, count) {
    const uid = String(tgUserId || '').trim();
    const n = Math.max(0, Math.round(Number(count || 0)));
    if (!uid || n <= 0) return;
    const cfg = await SettingsRepo.get();
    const defLimit = Math.max(1, Number(cfg.defaultBulkLimit || 20));
    const doc = await this.getCustom(uid);
    if (!doc) return;
    const exp = doc.expiresAt ? new Date(doc.expiresAt).getTime() : null;
    const hasCustom = Number(doc.maxJson) > 0 && (!exp || exp > Date.now());
    let incUsed = 0;
    let decBonus = 0;
    if (hasCustom) {
      const customRem = Math.max(0, Number(doc.maxJson) - Number(doc.usedCount || 0));
      incUsed = Math.min(customRem, n);
      const overflow = Math.max(0, n - incUsed);
      decBonus = Math.min(Math.max(0, Number(doc.bonusJson || 0)), overflow);
    } else if (n > defLimit) {
      decBonus = Math.min(Math.max(0, Number(doc.bonusJson || 0)), n - defLimit);
    }
    if (incUsed === 0 && decBonus === 0) return;

    const sb = getClient();
    if (sb) {
      const { error } = await sb
        .from('bulk_access')
        .update({
          used_count: Number(doc.usedCount || 0) + incUsed,
          bonus_json: Math.max(0, Number(doc.bonusJson || 0) - decBonus),
          updated_at: new Date().toISOString(),
        })
        .eq('telegram_user_id', uid);
      if (!error) return;
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const mem = memBulkAccess.get(uid) || doc;
    mem.usedCount = Number(mem.usedCount || 0) + incUsed;
    mem.bonusJson = Math.max(0, Number(mem.bonusJson || 0) - decBonus);
    memBulkAccess.set(uid, mem);
  },

  async listActive() {
    const nowIso = new Date().toISOString();
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('bulk_access')
        .select('*')
        .gt('max_json', 0)
        .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
        .order('expires_at', { ascending: true });
      if (!error) return (data || []).map(formatBulkDoc);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    const now = new Date();
    return Array.from(memBulkAccess.values()).filter(
      (d) => Number(d.maxJson) > 0 && (!d.expiresAt || new Date(d.expiresAt) > now)
    );
  },
};

module.exports = { SettingsRepo, BulkAccessRepo, isAdminUser, getAdminIds };
