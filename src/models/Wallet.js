const mongoose = require('mongoose');

const walletSchema = new mongoose.Schema(
  {
    telegramUserId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    balance: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalDeposited: {
      type: Number,
      default: 0,
    },
    totalOrders: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

const walletTxnSchema = new mongoose.Schema(
  {
    telegramUserId: {
      type: String,
      required: true,
      index: true,
      trim: true,
    },
    type: {
      type: String,
      enum: ['CREDIT', 'DEBIT'],
      required: true,
    },
    amount: {
      type: Number,
      required: true,
    },
    utr: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
    },
    orderId: {
      type: String,
      default: '',
    },
    description: {
      type: String,
      default: '',
    },
  },
  { timestamps: true }
);

let WalletModel;
let WalletTxnModel;
try {
  WalletModel = mongoose.model('Wallet', walletSchema);
} catch (e) {
  WalletModel = mongoose.models.Wallet;
}
try {
  WalletTxnModel = mongoose.model('WalletTransaction', walletTxnSchema);
} catch (e) {
  WalletTxnModel = mongoose.models.WalletTransaction;
}

// In-memory fallback if MongoDB is disconnected
const memWallets = new Map();
const memTxns = [];
const claimedUtrs = new Set();

const normUid = (tgUserId) => String(tgUserId || 'default').trim() || 'default';

const WalletRepo = {
  async getWallet(tgUserId) {
    const uid = normUid(tgUserId);
    if (mongoose.connection.readyState === 1) {
      let w = await WalletModel.findOne({ telegramUserId: uid });
      if (!w) {
        w = await WalletModel.create({ telegramUserId: uid, balance: 0 });
      }
      return w;
    }
    if (!memWallets.has(uid)) {
      memWallets.set(uid, { telegramUserId: uid, balance: 0, totalDeposited: 0, totalOrders: 0 });
    }
    return memWallets.get(uid);
  },

  async getTransactions(tgUserId, limit = 20) {
    const uid = normUid(tgUserId);
    if (mongoose.connection.readyState === 1) {
      return await WalletTxnModel.find({ telegramUserId: uid }).sort({ createdAt: -1 }).limit(limit);
    }
    return memTxns.filter((t) => t.telegramUserId === uid).slice(0, limit);
  },

  async isUtrClaimed(utr) {
    const cleanUtr = String(utr || '').trim();
    if (!cleanUtr) return false;
    if (mongoose.connection.readyState === 1) {
      const exists = await WalletTxnModel.findOne({ utr: cleanUtr });
      return Boolean(exists);
    }
    return claimedUtrs.has(cleanUtr);
  },

  async findByUtr(utr) {
    const cleanUtr = String(utr || '').replace(/\s+/g, '').trim();
    if (!cleanUtr) return null;
    if (mongoose.connection.readyState === 1) {
      let txn = await WalletTxnModel.findOne({ utr: cleanUtr }).lean();
      if (!txn) {
        const escaped = cleanUtr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(escaped, 'i');
        txn = await WalletTxnModel.findOne({
          type: 'CREDIT',
          $or: [{ utr: re }, { description: re }],
        })
          .sort({ createdAt: -1 })
          .lean();
      }
      if (!txn) return null;
      const wallet = await this.getWallet(txn.telegramUserId);
      return {
        txn,
        wallet: wallet?.toObject ? wallet.toObject() : wallet,
      };
    }

    const lower = cleanUtr.toLowerCase();
    const txn =
      memTxns.find((t) => String(t.utr || '').trim() === cleanUtr) ||
      memTxns.find(
        (t) =>
          t.type === 'CREDIT' &&
          (String(t.utr || '').toLowerCase().includes(lower) ||
            String(t.description || '').toLowerCase().includes(lower))
      );
    if (!txn) return null;
    const wallet = await this.getWallet(txn.telegramUserId);
    return { txn, wallet };
  },

  async creditByUtr(tgUserId, amount, utr, description = 'BharatPe Wallet Recharge') {
    const uid = normUid(tgUserId);
    const amt = Number(amount || 0);
    const cleanUtr = String(utr || '').trim();
    if (amt <= 0 || !cleanUtr) {
      return { success: false, error: 'Invalid amount or UTR' };
    }

    if (mongoose.connection.readyState === 1) {
      try {
        await WalletTxnModel.create({
          telegramUserId: uid,
          type: 'CREDIT',
          amount: amt,
          utr: cleanUtr,
          description,
        });
      } catch (err) {
        if (err && err.code === 11000) {
          return { success: false, error: 'This payment (UTR) has already been claimed.' };
        }
        throw err;
      }

      const wallet = await WalletModel.findOneAndUpdate(
        { telegramUserId: uid },
        { $inc: { balance: amt, totalDeposited: amt } },
        { returnDocument: 'after', upsert: true }
      );
      return { success: true, balance: wallet.balance };
    }

    if (claimedUtrs.has(cleanUtr)) {
      return { success: false, error: 'This payment (UTR) has already been claimed.' };
    }
    claimedUtrs.add(cleanUtr);
    const w = await this.getWallet(uid);
    w.balance += amt;
    w.totalDeposited += amt;
    memTxns.unshift({
      telegramUserId: uid,
      type: 'CREDIT',
      amount: amt,
      utr: cleanUtr,
      description,
      createdAt: new Date().toISOString(),
    });
    return { success: true, balance: w.balance };
  },

  async deductOrderFee(tgUserId, fee = 3, orderId = '') {
    const uid = normUid(tgUserId);
    const amt = Math.max(0, Number(fee ?? 3));

    if (mongoose.connection.readyState === 1) {
      if (orderId) {
        const existing = await WalletTxnModel.findOne({ orderId: String(orderId), type: 'DEBIT' });
        if (existing) {
          const w = await this.getWallet(uid);
          return { success: true, balance: w.balance, alreadyCharged: true };
        }
      }
      const query = amt > 0 ? { telegramUserId: uid, balance: { $gte: amt } } : { telegramUserId: uid };
      const updated = await WalletModel.findOneAndUpdate(
        query,
        { $inc: { balance: -amt, totalOrders: 1 } },
        { returnDocument: 'after', upsert: amt === 0 }
      );
      if (!updated) {
        return { success: false, error: 'Insufficient wallet balance' };
      }
      if (amt > 0) {
        await WalletTxnModel.create({
          telegramUserId: uid,
          type: 'DEBIT',
          amount: amt,
          orderId: String(orderId || ''),
          description: orderId ? `Order Fee (#${orderId})` : 'Order Fee',
        });
      }
      return { success: true, balance: updated.balance };
    }

    const w = await this.getWallet(uid);
    if (w.balance < amt) {
      return { success: false, error: 'Insufficient wallet balance' };
    }
    w.balance -= amt;
    w.totalOrders += 1;
    memTxns.unshift({
      telegramUserId: uid,
      type: 'DEBIT',
      amount: amt,
      orderId: String(orderId || ''),
      description: orderId ? `Order Fee (#${orderId})` : 'Order Fee',
      createdAt: new Date().toISOString(),
    });
    return { success: true, balance: w.balance };
  },

  async refundOrderFee(tgUserId, fee = 3, reason = 'Order Failed Refund') {
    const uid = normUid(tgUserId);
    const amt = Number(fee || 3);

    if (mongoose.connection.readyState === 1) {
      const updated = await WalletModel.findOneAndUpdate(
        { telegramUserId: uid },
        { $inc: { balance: amt, totalOrders: -1 } },
        { returnDocument: 'after' }
      );
      await WalletTxnModel.create({
        telegramUserId: uid,
        type: 'CREDIT',
        amount: amt,
        description: reason,
      });
      return { success: true, balance: updated?.balance || 0 };
    }

    const w = await this.getWallet(uid);
    w.balance += amt;
    memTxns.unshift({
      telegramUserId: uid,
      type: 'CREDIT',
      amount: amt,
      description: reason,
      createdAt: new Date().toISOString(),
    });
    return { success: true, balance: w.balance };
  },

  async adminAdjustBalance(tgUserId, delta, reason = '') {
    const uid = normUid(tgUserId);
    const num = Math.round(Number(delta || 0) * 100) / 100;
    if (!uid || !num || isNaN(num)) {
      return { success: false, error: 'Invalid user ID or amount' };
    }

    const isCredit = num > 0;
    const absAmt = Math.abs(num);
    const desc = reason || (isCredit ? 'Admin Wallet Credit' : 'Admin Wallet Debit');

    if (mongoose.connection.readyState === 1) {
      const current = await this.getWallet(uid);
      const curBal = Number(current.balance || 0);
      const actualDelta = isCredit ? absAmt : -Math.min(curBal, absAmt);
      const nextBal = Math.round((curBal + actualDelta) * 100) / 100;

      await WalletModel.findOneAndUpdate(
        { telegramUserId: uid },
        { $set: { balance: nextBal } },
        { returnDocument: 'after', upsert: true }
      );
      await WalletTxnModel.create({
        telegramUserId: uid,
        type: isCredit ? 'CREDIT' : 'DEBIT',
        amount: Math.abs(actualDelta),
        description: desc,
      });
      return { success: true, balance: nextBal, adjusted: actualDelta };
    }

    const w = await this.getWallet(uid);
    const curBal = Number(w.balance || 0);
    const actualDelta = isCredit ? absAmt : -Math.min(curBal, absAmt);
    w.balance = Math.round((curBal + actualDelta) * 100) / 100;
    memTxns.unshift({
      telegramUserId: uid,
      type: isCredit ? 'CREDIT' : 'DEBIT',
      amount: Math.abs(actualDelta),
      description: desc,
      createdAt: new Date().toISOString(),
    });
    return { success: true, balance: w.balance, adjusted: actualDelta };
  },

  async listUsers(page = 1, limit = 6, onlyActive = false) {
    const p = Math.max(1, Number(page || 1));
    const lim = Math.max(1, Number(limit || 6));

    if (mongoose.connection.readyState === 1) {
      const filter = onlyActive
        ? { $or: [{ totalOrders: { $gt: 0 } }, { totalDeposited: { $gt: 0 } }, { balance: { $gt: 0 } }] }
        : {};
      const [totalUsers, filteredCount, users, agg] = await Promise.all([
        WalletModel.countDocuments({}),
        onlyActive ? WalletModel.countDocuments(filter) : WalletModel.countDocuments({}),
        WalletModel.find(filter).sort({ totalOrders: -1, updatedAt: -1 }).skip((p - 1) * lim).limit(lim).lean(),
        WalletModel.aggregate([
          {
            $group: {
              _id: null,
              totalBalance: { $sum: '$balance' },
              totalOrders: { $sum: '$totalOrders' },
            },
          },
        ]),
      ]);
      const totals = agg?.[0] || { totalBalance: 0, totalOrders: 0 };
      return {
        users,
        totalUsers,
        filteredCount,
        totalBalance: Math.round(Number(totals.totalBalance || 0) * 100) / 100,
        totalOrders: Number(totals.totalOrders || 0),
        page: p,
        totalPages: Math.max(1, Math.ceil(filteredCount / lim)),
      };
    }

    const all = Array.from(memWallets.values());
    const filtered = onlyActive
      ? all.filter((u) => Number(u.totalOrders || 0) > 0 || Number(u.totalDeposited || 0) > 0 || Number(u.balance || 0) > 0)
      : all;
    const totalUsers = all.length;
    const filteredCount = filtered.length;
    const totalBalance = Math.round(all.reduce((s, u) => s + Number(u.balance || 0), 0) * 100) / 100;
    const totalOrders = all.reduce((s, u) => s + Number(u.totalOrders || 0), 0);
    const users = filtered.slice((p - 1) * lim, p * lim);
    return {
      users,
      totalUsers,
      filteredCount,
      totalBalance,
      totalOrders,
      page: p,
      totalPages: Math.max(1, Math.ceil(filteredCount / lim)),
    };
  },

  async getUserReport(tgUserId) {
    const uid = normUid(tgUserId);
    const [wallet, txns] = await Promise.all([
      this.getWallet(uid),
      this.getTransactions(uid, 50),
    ]);
    const list = (txns || []).map((t) => (t.toObject ? t.toObject() : t));
    const deposits = list.filter((t) => t.type === 'CREDIT');
    const debits = list.filter((t) => t.type === 'DEBIT');
    const totalSpent = Math.round(debits.reduce((s, t) => s + Number(t.amount || 0), 0) * 100) / 100;
    const totalDeposited = Math.max(
      Number(wallet?.totalDeposited || 0),
      Math.round(deposits.reduce((s, t) => s + Number(t.amount || 0), 0) * 100) / 100
    );
    return {
      telegramUserId: uid,
      balance: Number(wallet?.balance || 0),
      totalDeposited,
      totalSpent,
      totalOrders: Number(wallet?.totalOrders || 0),
      deposits,
      debits,
    };
  },

  async bulkCreditAllUsers(amount, reason = 'Mass Admin Wallet Credit') {
    const amt = Math.round(Number(amount || 0) * 100) / 100;
    if (amt <= 0 || isNaN(amt)) {
      return { success: false, error: 'Invalid credit amount' };
    }

    if (mongoose.connection.readyState === 1) {
      // 1. Gather all unique user IDs from WalletModel and Account
      const walletUids = await WalletModel.distinct('telegramUserId');
      let accountUids = [];
      try {
        if (mongoose.models.Account) {
          accountUids = await mongoose.models.Account.distinct('telegramUserId');
        }
      } catch (e) {}

      const allSet = new Set(
        [...(walletUids || []), ...(accountUids || [])]
          .map((id) => String(id).trim())
          .filter(Boolean)
      );

      // Ensure any account not yet in Wallet collection has a document initialized
      const missing = Array.from(allSet).filter((uid) => !(walletUids || []).includes(uid));
      if (missing.length > 0) {
        const initDocs = missing.map((uid) => ({
          telegramUserId: uid,
          balance: 0,
          totalDeposited: 0,
          totalOrders: 0,
        }));
        await WalletModel.insertMany(initDocs, { ordered: false }).catch(() => {});
      }

      // 2. High-speed bulk atomic increment for all users in one query
      const updateRes = await WalletModel.updateMany(
        {},
        { $inc: { balance: amt, totalDeposited: amt } }
      );

      // 3. Batch insert transaction history records
      const now = new Date();
      const userList = Array.from(allSet);
      const txns = userList.map((uid) => ({
        telegramUserId: uid,
        type: 'CREDIT',
        amount: amt,
        description: reason,
        createdAt: now,
        updatedAt: now,
      }));

      // Insert in chunks of 500 for optimal memory and network performance
      const CHUNK = 500;
      for (let i = 0; i < txns.length; i += CHUNK) {
        await WalletTxnModel.insertMany(txns.slice(i, i + CHUNK), { ordered: false }).catch(() => {});
      }

      const validTgIds = userList.filter((id) => /^\d+$/.test(id));
      return {
        success: true,
        count: userList.length,
        modifiedCount: updateRes.modifiedCount ?? userList.length,
        amount: amt,
        userIds: validTgIds,
      };
    }

    // In-memory fallback
    const all = Array.from(memWallets.values());
    const validTgIds = [];
    for (const w of all) {
      w.balance = Math.round((Number(w.balance || 0) + amt) * 100) / 100;
      w.totalDeposited = Math.round((Number(w.totalDeposited || 0) + amt) * 100) / 100;
      memTxns.unshift({
        telegramUserId: w.telegramUserId,
        type: 'CREDIT',
        amount: amt,
        description: reason,
        createdAt: new Date().toISOString(),
      });
      if (/^\d+$/.test(String(w.telegramUserId))) {
        validTgIds.push(String(w.telegramUserId));
      }
    }
    return {
      success: true,
      count: all.length,
      modifiedCount: all.length,
      amount: amt,
      userIds: validTgIds,
    };
  },

  async getAllUserIds() {
    if (mongoose.connection.readyState === 1) {
      const ids = await WalletModel.distinct('telegramUserId');
      let accIds = [];
      try {
        if (mongoose.models.Account) {
          accIds = await mongoose.models.Account.distinct('telegramUserId');
        }
      } catch (e) {}
      const combined = new Set([...(ids || []), ...(accIds || [])].map((id) => String(id).trim()).filter((id) => /^\d+$/.test(id)));
      return Array.from(combined);
    }
    return Array.from(memWallets.keys()).map((id) => String(id).trim()).filter((id) => /^\d+$/.test(id));
  },
};

module.exports = { Wallet: WalletModel, WalletTransaction: WalletTxnModel, WalletRepo };
