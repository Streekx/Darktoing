const mongoose = require('mongoose');

const settingsSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'app_config',
    },
    orderFee: {
      type: Number,
      default: 0,
      min: 0,
    },
    minDeposit: {
      type: Number,
      default: 15,
      min: 1,
    },
    forceJoinEnabled: {
      type: Boolean,
      default: false,
    },
    forceJoinChannel: {
      type: String,
      default: '',
      trim: true,
    },
    forceJoinUrl: {
      type: String,
      default: '',
      trim: true,
    },
    defaultBulkLimit: {
      type: Number,
      default: 20,
      min: 1,
    },
  },
  { timestamps: true }
);

const bulkAccessSchema = new mongoose.Schema(
  {
    telegramUserId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    maxJson: {
      type: Number,
      required: true,
      min: 1,
    },
    usedCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
    referredBy: {
      type: String,
      default: '',
      trim: true,
    },
    pendingReferredBy: {
      type: String,
      default: '',
      trim: true,
    },
    referStatus: {
      type: String,
      enum: ['', 'pending', 'verified', 'failed'],
      default: '',
    },
    referCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    spentReferPoints: {
      type: Number,
      default: 0,
      min: 0,
    },
    bonusJson: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { timestamps: true }
);

let SettingsModel;
let BulkAccessModel;
try {
  SettingsModel = mongoose.model('Settings', settingsSchema);
} catch (e) {
  SettingsModel = mongoose.models.Settings;
}
try {
  BulkAccessModel = mongoose.model('BulkAccess', bulkAccessSchema);
} catch (e) {
  BulkAccessModel = mongoose.models.BulkAccess;
}

const memBulkAccess = new Map();

let memSettings = {
  key: 'app_config',
  orderFee: 0,
  minDeposit: 15,
  forceJoinEnabled: false,
  forceJoinChannel: '',
  forceJoinUrl: '',
  defaultBulkLimit: 20,
};

const formatSettings = (doc) => ({
  orderFee: 0,
  minDeposit: Number(doc?.minDeposit ?? 15),
  forceJoinEnabled: Boolean(doc?.forceJoinEnabled),
  forceJoinChannel: String(doc?.forceJoinChannel || ''),
  forceJoinUrl: String(doc?.forceJoinUrl || ''),
  defaultBulkLimit: Math.max(1, Math.round(Number(doc?.defaultBulkLimit ?? 20))),
});

const SettingsRepo = {
  async get() {
    if (mongoose.connection.readyState === 1) {
      let doc = await SettingsModel.findOne({ key: 'app_config' });
      if (!doc) {
        doc = await SettingsModel.create({ key: 'app_config', orderFee: 0, minDeposit: 0 });
      }
      return formatSettings(doc);
    }
    return formatSettings(memSettings);
  },

  async update({ orderFee, minDeposit, forceJoinEnabled, forceJoinChannel, forceJoinUrl, defaultBulkLimit }) {
    const patch = {};
    if (orderFee !== undefined && !isNaN(Number(orderFee)) && Number(orderFee) >= 0) {
      patch.orderFee = Math.round(Number(orderFee) * 100) / 100;
    }
    if (minDeposit !== undefined && !isNaN(Number(minDeposit)) && Number(minDeposit) >= 1) {
      patch.minDeposit = Math.round(Number(minDeposit));
    }
    if (forceJoinEnabled !== undefined) {
      patch.forceJoinEnabled = Boolean(forceJoinEnabled);
    }
    if (forceJoinChannel !== undefined) {
      patch.forceJoinChannel = String(forceJoinChannel).trim();
    }
    if (forceJoinUrl !== undefined) {
      patch.forceJoinUrl = String(forceJoinUrl).trim();
    }
    if (defaultBulkLimit !== undefined && !isNaN(Number(defaultBulkLimit)) && Number(defaultBulkLimit) >= 1) {
      patch.defaultBulkLimit = Math.round(Number(defaultBulkLimit));
    }

    if (mongoose.connection.readyState === 1) {
      const updated = await SettingsModel.findOneAndUpdate(
        { key: 'app_config' },
        { $set: patch },
        { returnDocument: 'after', upsert: true }
      );
      return formatSettings(updated);
    }
    memSettings = { ...memSettings, ...patch };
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
    if (mongoose.connection.readyState === 1) {
      return await BulkAccessModel.findOne({ telegramUserId: uid }).lean();
    }
    return memBulkAccess.get(uid) || null;
  },

  async getEffectiveLimit(tgUserId, isAdmin = false) {
    if (isAdmin) {
      return { isUnlimited: true, isCustom: false, maxJson: Infinity, usedCount: 0, remaining: Infinity, bonusJson: 0, referCount: 0, expiresAt: null };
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

  async recordPendingReferral(newUserId, referrerId) {
    const uid = String(newUserId || '').trim();
    const refId = String(referrerId || '').trim();
    if (!uid || !refId || uid === refId) return { recorded: false, reason: 'invalid' };
    if (!/^\d+$/.test(refId)) return { recorded: false, reason: 'invalid_ref' };

    const doc = await this.getCustom(uid);
    if (doc && (doc.referredBy || doc.pendingReferredBy)) {
      return { recorded: false, reason: 'already_tracked' };
    }

    if (mongoose.connection.readyState === 1) {
      const updated = await BulkAccessModel.findOneAndUpdate(
        {
          telegramUserId: uid,
          referredBy: { $in: ['', null] },
          pendingReferredBy: { $in: ['', null] },
        },
        {
          $set: { pendingReferredBy: refId, referStatus: 'pending' },
          $setOnInsert: { maxJson: 0, usedCount: 0, referCount: 0, spentReferPoints: 0, bonusJson: 0 },
        },
        { upsert: true, returnDocument: 'after' }
      ).lean().catch(() => null);
      if (!updated || String(updated.pendingReferredBy || '') !== refId) {
        return { recorded: false, reason: 'already_tracked' };
      }
      return { recorded: true, referrerId: refId };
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
      expiresAt: null,
    };
    if (existing.referredBy || existing.pendingReferredBy) {
      return { recorded: false, reason: 'already_tracked' };
    }
    existing.pendingReferredBy = refId;
    existing.referStatus = 'pending';
    memBulkAccess.set(uid, existing);
    return { recorded: true, referrerId: refId };
  },

  async finalizeReferralOnVerify(newUserId, bonusPerRefer = 10) {
    const uid = String(newUserId || '').trim();
    const bonus = Math.max(0, Math.round(Number(bonusPerRefer) || 0));
    if (!uid) return { credited: false };

    if (mongoose.connection.readyState === 1) {
      const pendingDoc = await BulkAccessModel.findOne({
        telegramUserId: uid,
        referredBy: { $in: ['', null] },
        pendingReferredBy: { $ne: '' },
      }).lean();
      if (!pendingDoc || !pendingDoc.pendingReferredBy) {
        return { credited: false };
      }
      const refId = String(pendingDoc.pendingReferredBy).trim();
      if (!refId || refId === uid) return { credited: false };

      const claimed = await BulkAccessModel.findOneAndUpdate(
        {
          telegramUserId: uid,
          referredBy: { $in: ['', null] },
          pendingReferredBy: refId,
        },
        {
          $set: { referredBy: refId, pendingReferredBy: '', referStatus: 'verified' },
        },
        { returnDocument: 'after' }
      ).lean();

      if (!claimed) return { credited: false };

      const updatedRef = await BulkAccessModel.findOneAndUpdate(
        { telegramUserId: refId },
        {
          $inc: { referCount: 1, bonusJson: bonus },
          $setOnInsert: { maxJson: 0, usedCount: 0, spentReferPoints: 0 },
        },
        { returnDocument: 'after', upsert: true }
      ).lean();

      const referCount = Number(updatedRef?.referCount || 1);
      const spent = Number(updatedRef?.spentReferPoints || 0);
      return {
        credited: true,
        referrerId: refId,
        bonusAdded: bonus,
        referCount,
        totalBonus: Number(updatedRef?.bonusJson || bonus),
        availablePoints: Math.max(0, referCount - spent),
      };
    }

    const existingNew = memBulkAccess.get(uid);
    if (!existingNew || existingNew.referredBy || !existingNew.pendingReferredBy) {
      return { credited: false };
    }
    const refId = String(existingNew.pendingReferredBy).trim();
    if (!refId || refId === uid) return { credited: false };

    existingNew.referredBy = refId;
    existingNew.pendingReferredBy = '';
    existingNew.referStatus = 'verified';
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
      expiresAt: null,
    };
    existingRef.referCount = Number(existingRef.referCount || 0) + 1;
    existingRef.bonusJson = Number(existingRef.bonusJson || 0) + bonus;
    memBulkAccess.set(refId, existingRef);

    const spent = Number(existingRef.spentReferPoints || 0);
    return {
      credited: true,
      referrerId: refId,
      bonusAdded: bonus,
      referCount: existingRef.referCount,
      totalBonus: existingRef.bonusJson,
      availablePoints: Math.max(0, existingRef.referCount - spent),
    };
  },

  async markReferralFailed(newUserId) {
    const uid = String(newUserId || '').trim();
    if (!uid) return { failed: false };

    if (mongoose.connection.readyState === 1) {
      const updated = await BulkAccessModel.findOneAndUpdate(
        {
          telegramUserId: uid,
          referredBy: { $in: ['', null] },
          pendingReferredBy: { $ne: '' },
          referStatus: { $ne: 'failed' },
        },
        { $set: { referStatus: 'failed' } },
        { returnDocument: 'before' }
      ).lean();
      if (!updated || !updated.pendingReferredBy) return { failed: false };
      return { failed: true, referrerId: String(updated.pendingReferredBy) };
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

    if (mongoose.connection.readyState === 1) {
      const updated = await BulkAccessModel.findOneAndUpdate(
        {
          telegramUserId: uid,
          $expr: {
            $gte: [
              { $subtract: [{ $ifNull: ['$referCount', 0] }, { $ifNull: ['$spentReferPoints', 0] }] },
              n,
            ],
          },
        },
        { $inc: { spentReferPoints: n } },
        { returnDocument: 'after' }
      ).lean();
      if (!updated) {
        const stats = await this.getReferStats(uid);
        return { ok: false, reason: 'insufficient_points', ...stats };
      }
      const referCount = Math.max(0, Math.round(Number(updated.referCount || 0)));
      const spentReferPoints = Math.max(0, Math.round(Number(updated.spentReferPoints || 0)));
      return {
        ok: true,
        referCount,
        spentReferPoints,
        availablePoints: Math.max(0, referCount - spentReferPoints),
      };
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

    if (mongoose.connection.readyState === 1) {
      const doc = await BulkAccessModel.findOne({ telegramUserId: uid }).lean();
      if (!doc) return;
      const nextSpent = Math.max(0, Number(doc.spentReferPoints || 0) - n);
      await BulkAccessModel.updateOne(
        { telegramUserId: uid },
        { $set: { spentReferPoints: nextSpent } }
      );
      return;
    }

    const doc = memBulkAccess.get(uid);
    if (!doc) return;
    doc.spentReferPoints = Math.max(0, Number(doc.spentReferPoints || 0) - n);
    memBulkAccess.set(uid, doc);
  },

  async recordReferral(newUserId, referrerId, bonusPerRefer = 10) {
    // Keep legacy callers safe: only finalize if called explicitly on verified flow
    const pending = await this.recordPendingReferral(newUserId, referrerId);
    if (!pending.recorded) return { credited: false, reason: pending.reason };
    return this.finalizeReferralOnVerify(newUserId, bonusPerRefer);
  },

  async grant(tgUserId, days, maxJson) {
    const uid = String(tgUserId || '').trim();
    const d = Math.max(1, Number(days || 1));
    const m = Math.max(1, Math.round(Number(maxJson || 5)));
    const expiresAt = new Date(Date.now() + d * 86400000);
    const data = { telegramUserId: uid, maxJson: m, usedCount: 0, expiresAt };
    if (mongoose.connection.readyState === 1) {
      return await BulkAccessModel.findOneAndUpdate(
        { telegramUserId: uid },
        { $set: data },
        { returnDocument: 'after', upsert: true }
      ).lean();
    }
    const prev = memBulkAccess.get(uid) || {};
    const merged = { ...prev, ...data };
    memBulkAccess.set(uid, merged);
    return merged;
  },

  async revoke(tgUserId) {
    const uid = String(tgUserId || '').trim();
    if (mongoose.connection.readyState === 1) {
      return await BulkAccessModel.updateOne(
        { telegramUserId: uid },
        { $set: { maxJson: 0, usedCount: 0, expiresAt: null } }
      );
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
    if (mongoose.connection.readyState === 1) {
      await BulkAccessModel.updateOne(
        { telegramUserId: uid },
        { $inc: { usedCount: incUsed, bonusJson: -decBonus } }
      );
      return;
    }
    doc.usedCount = Number(doc.usedCount || 0) + incUsed;
    doc.bonusJson = Math.max(0, Number(doc.bonusJson || 0) - decBonus);
    memBulkAccess.set(uid, doc);
  },

  async listActive() {
    const now = new Date();
    if (mongoose.connection.readyState === 1) {
      return await BulkAccessModel.find({
        maxJson: { $gt: 0 },
        $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
      }).sort({ expiresAt: 1 }).lean();
    }
    return Array.from(memBulkAccess.values()).filter((d) => Number(d.maxJson) > 0 && (!d.expiresAt || new Date(d.expiresAt) > now));
  },
};

module.exports = { Settings: SettingsModel, SettingsRepo, BulkAccess: BulkAccessModel, BulkAccessRepo, isAdminUser, getAdminIds };
