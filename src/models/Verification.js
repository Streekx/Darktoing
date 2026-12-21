const mongoose = require('mongoose');

const verificationSchema = new mongoose.Schema(
  {
    telegramUserId: { type: String, required: true, unique: true, index: true, trim: true },
    deviceHash: { type: String, default: '', index: true, trim: true },
    ipHash: { type: String, default: '', index: true, trim: true },
    userAgent: { type: String, default: '' },
    status: { type: String, enum: ['verified', 'failed'], default: 'failed', index: true },
    failReason: {
      type: String,
      enum: ['', 'DUPLICATE_DEVICE', 'DUPLICATE_IP'],
      default: '',
    },
    verifiedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const VerificationModel =
  mongoose.models.Verification || mongoose.model('Verification', verificationSchema);

const memByUser = new Map();

function isDbConnected() {
  return mongoose.connection && mongoose.connection.readyState === 1;
}

function normalizeUserId(tgUserId) {
  return String(tgUserId || '').trim();
}

function normalizeHash(val) {
  return String(val || '').trim().toLowerCase();
}

function formatRecord(doc) {
  if (!doc) return null;
  const raw = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  return {
    telegramUserId: String(raw.telegramUserId || ''),
    deviceHash: String(raw.deviceHash || ''),
    ipHash: String(raw.ipHash || ''),
    userAgent: String(raw.userAgent || ''),
    status: raw.status === 'verified' ? 'verified' : 'failed',
    failReason: String(raw.failReason || ''),
    verifiedAt: raw.verifiedAt ? new Date(raw.verifiedAt) : null,
  };
}

const VerificationRepo = {
  async getByUser(tgUserId) {
    const uid = normalizeUserId(tgUserId);
    if (!uid) return null;
    if (isDbConnected()) {
      const doc = await VerificationModel.findOne({ telegramUserId: uid }).lean();
      return formatRecord(doc);
    }
    return formatRecord(memByUser.get(uid) || null);
  },

  async isVerified(tgUserId) {
    const rec = await this.getByUser(tgUserId);
    return Boolean(rec && rec.status === 'verified');
  },

  async verifyAndBind({ tgUserId, deviceHash, ipHash, userAgent = '' }) {
    const uid = normalizeUserId(tgUserId);
    const dHash = normalizeHash(deviceHash);
    const iHash = normalizeHash(ipHash);
    const ua = String(userAgent || '').slice(0, 300);

    if (!uid || !dHash || !iHash) {
      return { ok: false, reason: 'INVALID_INPUT' };
    }

    if (isDbConnected()) {
      const existingSelf = await VerificationModel.findOne({ telegramUserId: uid }).lean();
      if (existingSelf && existingSelf.status === 'verified') {
        return {
          ok: true,
          alreadyVerified: true,
          newlyVerified: false,
          record: formatRecord(existingSelf),
        };
      }

      const dupDevice = await VerificationModel.findOne({
        telegramUserId: { $ne: uid },
        status: 'verified',
        deviceHash: dHash,
      }).lean();

      if (dupDevice) {
        await VerificationModel.findOneAndUpdate(
          { telegramUserId: uid },
          {
            $set: {
              deviceHash: dHash,
              ipHash: iHash,
              userAgent: ua,
              status: 'failed',
              failReason: 'DUPLICATE_DEVICE',
            },
          },
          { upsert: true, new: true }
        );
        return { ok: false, reason: 'DUPLICATE_DEVICE' };
      }

      const dupIp = await VerificationModel.findOne({
        telegramUserId: { $ne: uid },
        status: 'verified',
        ipHash: iHash,
      }).lean();

      if (dupIp) {
        await VerificationModel.findOneAndUpdate(
          { telegramUserId: uid },
          {
            $set: {
              deviceHash: dHash,
              ipHash: iHash,
              userAgent: ua,
              status: 'failed',
              failReason: 'DUPLICATE_IP',
            },
          },
          { upsert: true, new: true }
        );
        return { ok: false, reason: 'DUPLICATE_IP' };
      }

      const now = new Date();
      const updated = await VerificationModel.findOneAndUpdate(
        { telegramUserId: uid },
        {
          $set: {
            deviceHash: dHash,
            ipHash: iHash,
            userAgent: ua,
            status: 'verified',
            failReason: '',
            verifiedAt: now,
          },
        },
        { upsert: true, new: true }
      ).lean();

      // Post-write race guard: ensure no concurrent duplicate slipped in
      const raceDevice = await VerificationModel.findOne({
        telegramUserId: { $ne: uid },
        status: 'verified',
        deviceHash: dHash,
      }).lean();
      if (raceDevice) {
        await VerificationModel.findOneAndUpdate(
          { telegramUserId: uid },
          { $set: { status: 'failed', failReason: 'DUPLICATE_DEVICE', verifiedAt: null } }
        );
        return { ok: false, reason: 'DUPLICATE_DEVICE' };
      }

      return {
        ok: true,
        alreadyVerified: false,
        newlyVerified: true,
        record: formatRecord(updated),
      };
    }

    // In-memory fallback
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
      if (rec.deviceHash === dHash) {
        memByUser.set(uid, {
          telegramUserId: uid,
          deviceHash: dHash,
          ipHash: iHash,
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
    if (isDbConnected()) {
      return VerificationModel.countDocuments({ status: 'verified' });
    }
    let count = 0;
    for (const rec of memByUser.values()) {
      if (rec.status === 'verified') count += 1;
    }
    return count;
  },
};

module.exports = { VerificationModel, VerificationRepo };
