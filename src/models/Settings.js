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
      default: 3,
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
    referCount: {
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
  orderFee: 3,
  minDeposit: 15,
  forceJoinEnabled: false,
  forceJoinChannel: '',
  forceJoinUrl: '',
  defaultBulkLimit: 20,
};

const formatSettings = (doc) => ({
  orderFee: Number(doc?.orderFee ?? 3),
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
        doc = await SettingsModel.create({ key: 'app_config', orderFee: 3, minDeposit: 15 });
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

  async recordReferral(newUserId, referrerId, bonusPerRefer = 10) {
    const uid = String(newUserId || '').trim();
    const refId = String(referrerId || '').trim();
    if (!uid || !refId || uid === refId) return { credited: false };
    const doc = await this.getCustom(uid);
    if (doc && doc.referredBy) return { credited: false, reason: 'already_referred' };
    if (mongoose.connection.readyState === 1) {
      await BulkAccessModel.findOneAndUpdate(
        { telegramUserId: uid },
        { $set: { referredBy: refId }, $setOnInsert: { maxJson: 0, usedCount: 0, referCount: 0, bonusJson: 0 } },
        { upsert: true }
      );
      const updatedRef = await BulkAccessModel.findOneAndUpdate(
        { telegramUserId: refId },
        { $inc: { referCount: 1, bonusJson: bonusPerRefer }, $setOnInsert: { maxJson: 0, usedCount: 0 } },
        { returnDocument: 'after', upsert: true }
      ).lean();
      return {
        credited: true,
        referrerId: refId,
        bonusAdded: bonusPerRefer,
        referCount: Number(updatedRef?.referCount || 1),
        totalBonus: Number(updatedRef?.bonusJson || bonusPerRefer),
      };
    }
    const existingNew = memBulkAccess.get(uid) || { telegramUserId: uid, maxJson: 0, usedCount: 0, referCount: 0, bonusJson: 0, expiresAt: null };
    existingNew.referredBy = refId;
    memBulkAccess.set(uid, existingNew);
    const existingRef = memBulkAccess.get(refId) || { telegramUserId: refId, maxJson: 0, usedCount: 0, referCount: 0, bonusJson: 0, expiresAt: null };
    existingRef.referCount = Number(existingRef.referCount || 0) + 1;
    existingRef.bonusJson = Number(existingRef.bonusJson || 0) + bonusPerRefer;
    memBulkAccess.set(refId, existingRef);
    return {
      credited: true,
      referrerId: refId,
      bonusAdded: bonusPerRefer,
      referCount: existingRef.referCount,
      totalBonus: existingRef.bonusJson,
    };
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
