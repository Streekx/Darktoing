const {
  getSupabase,
  isSupabaseConfigured,
  isTableMissingError,
  warnMissingTableOnce,
} = require('../config/supabase');

const memByUser = new Map();

function normalizeUserId(tgUserId) {
  return String(tgUserId || '').trim();
}

function normalizeHash(val) {
  return String(val || '').trim().toLowerCase();
}

function isMissingColumnError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return code === '42703' || code === 'PGRST204' || /column .* does not exist|could not find .* column/i.test(msg);
}

function formatRecord(row) {
  if (!row) return null;
  return {
    telegramUserId: String(row.telegram_user_id ?? row.telegramUserId ?? ''),
    deviceHash: String(row.device_hash ?? row.deviceHash ?? ''),
    ipHash: String(row.ip_hash ?? row.ipHash ?? ''),
    persistHash: String(row.persist_hash ?? row.persistHash ?? ''),
    userAgent: String(row.user_agent ?? row.userAgent ?? ''),
    status: row.status === 'verified' ? 'verified' : 'failed',
    failReason: String(row.fail_reason ?? row.failReason ?? ''),
    verifiedAt: row.verified_at || row.verifiedAt ? new Date(row.verified_at || row.verifiedAt) : null,
  };
}

function getClient() {
  if (!isSupabaseConfigured()) return null;
  return getSupabase();
}

const VerificationRepo = {
  async getByUser(tgUserId) {
    const uid = normalizeUserId(tgUserId);
    if (!uid) return null;
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('verifications')
        .select('*')
        .eq('telegram_user_id', uid)
        .maybeSingle();
      if (!error) return formatRecord(data);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
      else console.warn('[Supabase Verification.getByUser]:', error.message);
    }
    return formatRecord(memByUser.get(uid) || null);
  },

  async isVerified(tgUserId) {
    const rec = await this.getByUser(tgUserId);
    return Boolean(rec && rec.status === 'verified');
  },

  async recordFailure({ tgUserId, deviceHash = '', ipHash = '', persistHash = '', userAgent = '', failReason = '' }) {
    const uid = normalizeUserId(tgUserId);
    const dHash = normalizeHash(deviceHash);
    const iHash = normalizeHash(ipHash);
    const pHash = normalizeHash(persistHash);
    const ua = String(userAgent || '').slice(0, 300);
    const allowedReasons = new Set(['', 'DUPLICATE_DEVICE', 'DUPLICATE_IP', 'VPN_DETECTED', 'FOREIGN_COUNTRY']);
    const reason = allowedReasons.has(String(failReason || '')) ? String(failReason || '') : '';
    if (!uid) return;

    const existing = await this.getByUser(uid);
    if (existing && existing.status === 'verified') return;

    const sb = getClient();
    if (sb) {
      const payload = {
        telegram_user_id: uid,
        device_hash: dHash,
        ip_hash: iHash,
        persist_hash: pHash,
        user_agent: ua,
        status: 'failed',
        fail_reason: reason,
        verified_at: null,
        updated_at: new Date().toISOString(),
      };
      let { error } = await sb.from('verifications').upsert(payload, { onConflict: 'telegram_user_id' });
      if (error && isMissingColumnError(error)) {
        delete payload.persist_hash;
        ({ error } = await sb.from('verifications').upsert(payload, { onConflict: 'telegram_user_id' }));
      }
      if (!error) return;
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    memByUser.set(uid, {
      telegramUserId: uid,
      deviceHash: dHash,
      ipHash: iHash,
      persistHash: pHash,
      userAgent: ua,
      status: 'failed',
      failReason: reason,
      verifiedAt: null,
    });
  },

  async verifyAndBind({ tgUserId, deviceHash, ipHash, persistHash = '', userAgent = '' }) {
    const uid = normalizeUserId(tgUserId);
    const dHash = normalizeHash(deviceHash);
    const iHash = normalizeHash(ipHash);
    const pHash = normalizeHash(persistHash);
    const ua = String(userAgent || '').slice(0, 300);

    if (!uid || !dHash || !iHash) {
      return { ok: false, reason: 'INVALID_INPUT' };
    }

    const sb = getClient();
    if (sb) {
      try {
        const { data: existingSelf, error: selfErr } = await sb
          .from('verifications')
          .select('*')
          .eq('telegram_user_id', uid)
          .maybeSingle();

        if (selfErr) {
          if (isTableMissingError(selfErr)) {
            warnMissingTableOnce(selfErr);
          } else {
            throw selfErr;
          }
        } else {
          if (existingSelf && existingSelf.status === 'verified') {
            return {
              ok: true,
              alreadyVerified: true,
              newlyVerified: false,
              record: formatRecord(existingSelf),
            };
          }

          // Strict check 1: hardware device fingerprint already verified by another TG account
          const { data: dupDevice } = await sb
            .from('verifications')
            .select('telegram_user_id')
            .neq('telegram_user_id', uid)
            .eq('status', 'verified')
            .eq('device_hash', dHash)
            .limit(1)
            .maybeSingle();

          if (dupDevice) {
            await this.recordFailure({
              tgUserId: uid,
              deviceHash: dHash,
              ipHash: iHash,
              persistHash: pHash,
              userAgent: ua,
              failReason: 'DUPLICATE_DEVICE',
            });
            return { ok: false, reason: 'DUPLICATE_DEVICE' };
          }

          // Strict check 2: persistent browser/storage token already verified by another TG account
          if (pHash) {
            const { data: dupPersist, error: pErr } = await sb
              .from('verifications')
              .select('telegram_user_id')
              .neq('telegram_user_id', uid)
              .eq('status', 'verified')
              .eq('persist_hash', pHash)
              .limit(1)
              .maybeSingle();
            if (!pErr && dupPersist) {
              await this.recordFailure({
                tgUserId: uid,
                deviceHash: dHash,
                ipHash: iHash,
                persistHash: pHash,
                userAgent: ua,
                failReason: 'DUPLICATE_DEVICE',
              });
              return { ok: false, reason: 'DUPLICATE_DEVICE' };
            }
          }

          // Strict check 3: public IP already verified by another TG account
          const { data: dupIp } = await sb
            .from('verifications')
            .select('telegram_user_id')
            .neq('telegram_user_id', uid)
            .eq('status', 'verified')
            .eq('ip_hash', iHash)
            .limit(1)
            .maybeSingle();

          if (dupIp) {
            await this.recordFailure({
              tgUserId: uid,
              deviceHash: dHash,
              ipHash: iHash,
              persistHash: pHash,
              userAgent: ua,
              failReason: 'DUPLICATE_IP',
            });
            return { ok: false, reason: 'DUPLICATE_IP' };
          }

          const nowIso = new Date().toISOString();
          const payload = {
            telegram_user_id: uid,
            device_hash: dHash,
            ip_hash: iHash,
            persist_hash: pHash,
            user_agent: ua,
            status: 'verified',
            fail_reason: '',
            verified_at: nowIso,
            updated_at: nowIso,
          };
          let { data: upserted, error: upErr } = await sb
            .from('verifications')
            .upsert(payload, { onConflict: 'telegram_user_id' })
            .select('*')
            .single();

          if (upErr && isMissingColumnError(upErr)) {
            delete payload.persist_hash;
            ({ data: upserted, error: upErr } = await sb
              .from('verifications')
              .upsert(payload, { onConflict: 'telegram_user_id' })
              .select('*')
              .single());
          }

          if (upErr) {
            // Partial unique index caught concurrent duplicate device/IP/persist token
            if (String(upErr.code) === '23505') {
              const reason = /ip/i.test(String(upErr.message || ''))
                ? 'DUPLICATE_IP'
                : 'DUPLICATE_DEVICE';
              await this.recordFailure({
                tgUserId: uid,
                deviceHash: dHash,
                ipHash: iHash,
                persistHash: pHash,
                userAgent: ua,
                failReason: reason,
              });
              return { ok: false, reason };
            }
            if (isTableMissingError(upErr)) {
              warnMissingTableOnce(upErr);
            } else {
              throw upErr;
            }
          } else {
            return {
              ok: true,
              alreadyVerified: false,
              newlyVerified: true,
              record: formatRecord(upserted),
            };
          }
        }
      } catch (err) {
        console.warn('[Supabase Verification.verifyAndBind]:', err?.message || err);
        throw err;
      }
    }

    // In-memory fallback (still strictly enforces 1 device / 1 persist token / 1 IP = 1 TG account!)
    const self = memByUser.get(uid);
    if (self && self.status === 'verified') {
      return {
        ok: true,
        alreadyVerified: true,
        newlyVerified: false,
        record: formatRecord(self),
      };
    }

    for (const [otherId, rec] of memByUser.entries()) {
      if (otherId === uid || rec.status !== 'verified') continue;
      if (rec.deviceHash === dHash || (pHash && rec.persistHash && rec.persistHash === pHash)) {
        memByUser.set(uid, {
          telegramUserId: uid,
          deviceHash: dHash,
          ipHash: iHash,
          persistHash: pHash,
          userAgent: ua,
          status: 'failed',
          failReason: 'DUPLICATE_DEVICE',
          verifiedAt: null,
        });
        return { ok: false, reason: 'DUPLICATE_DEVICE' };
      }
      if (rec.ipHash === iHash) {
        memByUser.set(uid, {
          telegramUserId: uid,
          deviceHash: dHash,
          ipHash: iHash,
          persistHash: pHash,
          userAgent: ua,
          status: 'failed',
          failReason: 'DUPLICATE_IP',
          verifiedAt: null,
        });
        return { ok: false, reason: 'DUPLICATE_IP' };
      }
    }

    const rec = {
      telegramUserId: uid,
      deviceHash: dHash,
      ipHash: iHash,
      persistHash: pHash,
      userAgent: ua,
      status: 'verified',
      failReason: '',
      verifiedAt: new Date(),
    };
    memByUser.set(uid, rec);
    return {
      ok: true,
      alreadyVerified: false,
      newlyVerified: true,
      record: formatRecord(rec),
    };
  },

  async countVerified() {
    const sb = getClient();
    if (sb) {
      const { count, error } = await sb
        .from('verifications')
        .select('telegram_user_id', { count: 'exact', head: true })
        .eq('status', 'verified');
      if (!error) return Number(count || 0);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    let count = 0;
    for (const rec of memByUser.values()) {
      if (rec.status === 'verified') count += 1;
    }
    return count;
  },
};

module.exports = { VerificationRepo };
