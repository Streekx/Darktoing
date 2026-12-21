const {
  getSupabase,
  isSupabaseConfigured,
  isTableMissingError,
  warnMissingTableOnce,
} = require('../config/supabase');

const memWallets = new Map();
const memTxns = [];
const claimedUtrs = new Set();

const normUid = (tgUserId) => String(tgUserId || 'default').trim() || 'default';

function getClient() {
  if (!isSupabaseConfigured()) return null;
  return getSupabase();
}

function formatWallet(row) {
  if (!row) return null;
  return {
    telegramUserId: String(row.telegram_user_id ?? row.telegramUserId ?? 'default'),
    balance: Number(row.balance ?? 0),
    totalDeposited: Number(row.total_deposited ?? row.totalDeposited ?? 0),
    totalOrders: Number(row.total_orders ?? row.totalOrders ?? 0),
    createdAt: row.created_at || row.createdAt || null,
    updatedAt: row.updated_at || row.updatedAt || null,
  };
}

function formatTxn(row) {
  if (!row) return null;
  return {
    _id: String(row.id ?? row._id ?? ''),
    telegramUserId: String(row.telegram_user_id ?? row.telegramUserId ?? ''),
    type: String(row.type || 'CREDIT'),
    amount: Number(row.amount ?? 0),
    utr: row.utr || '',
    orderId: String(row.order_id ?? row.orderId ?? ''),
    description: String(row.description || ''),
    createdAt: row.created_at || row.createdAt || new Date().toISOString(),
  };
}

const WalletRepo = {
  async getWallet(tgUserId) {
    const uid = normUid(tgUserId);
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('wallets')
        .select('*')
        .eq('telegram_user_id', uid)
        .maybeSingle();
      if (!error) {
        if (!data) {
          const { data: created } = await sb
            .from('wallets')
            .upsert({ telegram_user_id: uid, balance: 0, total_deposited: 0, total_orders: 0 }, { onConflict: 'telegram_user_id' })
            .select('*')
            .maybeSingle();
          return formatWallet(created || { telegram_user_id: uid, balance: 0, total_deposited: 0, total_orders: 0 });
        }
        return formatWallet(data);
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    if (!memWallets.has(uid)) {
      memWallets.set(uid, { telegramUserId: uid, balance: 0, totalDeposited: 0, totalOrders: 0 });
    }
    return memWallets.get(uid);
  },

  async getTransactions(tgUserId, limit = 20) {
    const uid = normUid(tgUserId);
    const lim = Math.max(1, Number(limit || 20));
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('wallet_transactions')
        .select('*')
        .eq('telegram_user_id', uid)
        .order('created_at', { ascending: false })
        .limit(lim);
      if (!error) return (data || []).map(formatTxn);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    return memTxns.filter((t) => t.telegramUserId === uid).slice(0, lim);
  },

  async isUtrClaimed(utr) {
    const cleanUtr = String(utr || '').trim();
    if (!cleanUtr) return false;
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('wallet_transactions')
        .select('id')
        .eq('utr', cleanUtr)
        .limit(1)
        .maybeSingle();
      if (!error) return Boolean(data);
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }
    return claimedUtrs.has(cleanUtr);
  },

  async findByUtr(utr) {
    const cleanUtr = String(utr || '').replace(/\s+/g, '').trim();
    if (!cleanUtr) return null;
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb
        .from('wallet_transactions')
        .select('*')
        .eq('utr', cleanUtr)
        .maybeSingle();
      if (!error && data) {
        const wallet = await this.getWallet(data.telegram_user_id);
        return { txn: formatTxn(data), wallet };
      }
      if (error && isTableMissingError(error)) warnMissingTableOnce(error);
      if (!error) return null;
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

  async creditByUtr(tgUserId, amount, utr, description = 'Wallet Credit') {
    const uid = normUid(tgUserId);
    const amt = Number(amount || 0);
    const cleanUtr = String(utr || '').trim();
    if (amt <= 0 || !cleanUtr) return { success: false, error: 'Invalid amount or UTR' };

    const sb = getClient();
    if (sb) {
      const { error: txErr } = await sb.from('wallet_transactions').insert({
        telegram_user_id: uid,
        type: 'CREDIT',
        amount: amt,
        utr: cleanUtr,
        description,
      });
      if (txErr) {
        if (String(txErr.code) === '23505') {
          return { success: false, error: 'This payment (UTR) has already been claimed.' };
        }
        if (isTableMissingError(txErr)) warnMissingTableOnce(txErr);
        else throw txErr;
      } else {
        const cur = await this.getWallet(uid);
        const nextBal = Math.round((cur.balance + amt) * 100) / 100;
        const nextDep = Math.round((cur.totalDeposited + amt) * 100) / 100;
        await sb.from('wallets').upsert(
          {
            telegram_user_id: uid,
            balance: nextBal,
            total_deposited: nextDep,
            total_orders: cur.totalOrders,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'telegram_user_id' }
        );
        return { success: true, balance: nextBal };
      }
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

  async deductOrderFee(tgUserId, fee = 0, orderId = '') {
    const uid = normUid(tgUserId);
    const amt = Math.max(0, Number(fee ?? 0));
    const sb = getClient();
    if (sb) {
      if (orderId) {
        const { data: existing } = await sb
          .from('wallet_transactions')
          .select('id')
          .eq('order_id', String(orderId))
          .eq('type', 'DEBIT')
          .limit(1)
          .maybeSingle();
        if (existing) {
          const w = await this.getWallet(uid);
          return { success: true, balance: w.balance, alreadyCharged: true };
        }
      }
      const cur = await this.getWallet(uid);
      if (cur.balance < amt) {
        return { success: false, error: 'Insufficient wallet balance' };
      }
      const nextBal = Math.round((cur.balance - amt) * 100) / 100;
      const { error } = await sb.from('wallets').upsert(
        {
          telegram_user_id: uid,
          balance: nextBal,
          total_deposited: cur.totalDeposited,
          total_orders: cur.totalOrders + 1,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'telegram_user_id' }
      );
      if (!error) {
        if (amt > 0) {
          await sb.from('wallet_transactions').insert({
            telegram_user_id: uid,
            type: 'DEBIT',
            amount: amt,
            order_id: String(orderId || ''),
            description: orderId ? `Order Fee (#${orderId})` : 'Order Fee',
          });
        }
        return { success: true, balance: nextBal };
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const w = await this.getWallet(uid);
    if (w.balance < amt) return { success: false, error: 'Insufficient wallet balance' };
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

  async refundOrderFee(tgUserId, fee = 0, reason = 'Order Failed Refund') {
    const uid = normUid(tgUserId);
    const amt = Number(fee || 0);
    const sb = getClient();
    if (sb) {
      const cur = await this.getWallet(uid);
      const nextBal = Math.round((cur.balance + amt) * 100) / 100;
      const nextOrders = Math.max(0, cur.totalOrders - 1);
      const { error } = await sb.from('wallets').upsert(
        {
          telegram_user_id: uid,
          balance: nextBal,
          total_deposited: cur.totalDeposited,
          total_orders: nextOrders,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'telegram_user_id' }
      );
      if (!error) {
        await sb.from('wallet_transactions').insert({
          telegram_user_id: uid,
          type: 'CREDIT',
          amount: amt,
          description: reason,
        });
        return { success: true, balance: nextBal };
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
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
    if (!uid || !num || isNaN(num)) return { success: false, error: 'Invalid user ID or amount' };

    const isCredit = num > 0;
    const absAmt = Math.abs(num);
    const desc = reason || (isCredit ? 'Admin Wallet Credit' : 'Admin Wallet Debit');

    const sb = getClient();
    if (sb) {
      const cur = await this.getWallet(uid);
      const actualDelta = isCredit ? absAmt : -Math.min(cur.balance, absAmt);
      const nextBal = Math.round((cur.balance + actualDelta) * 100) / 100;
      const { error } = await sb.from('wallets').upsert(
        {
          telegram_user_id: uid,
          balance: nextBal,
          total_deposited: cur.totalDeposited,
          total_orders: cur.totalOrders,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'telegram_user_id' }
      );
      if (!error) {
        await sb.from('wallet_transactions').insert({
          telegram_user_id: uid,
          type: isCredit ? 'CREDIT' : 'DEBIT',
          amount: Math.abs(actualDelta),
          description: desc,
        });
        return { success: true, balance: nextBal, adjusted: actualDelta };
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const w = await this.getWallet(uid);
    const actualDelta = isCredit ? absAmt : -Math.min(w.balance, absAmt);
    w.balance = Math.round((w.balance + actualDelta) * 100) / 100;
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

    const sb = getClient();
    if (sb) {
      const { data: allRows, error } = await sb
        .from('wallets')
        .select('*')
        .order('total_orders', { ascending: false })
        .order('updated_at', { ascending: false });
      if (!error) {
        const all = (allRows || []).map(formatWallet);
        const filtered = onlyActive
          ? all.filter((u) => u.totalOrders > 0 || u.totalDeposited > 0 || u.balance > 0)
          : all;
        const totalBalance = Math.round(all.reduce((s, u) => s + Number(u.balance || 0), 0) * 100) / 100;
        const totalOrders = all.reduce((s, u) => s + Number(u.totalOrders || 0), 0);
        return {
          users: filtered.slice((p - 1) * lim, p * lim),
          totalUsers: all.length,
          filteredCount: filtered.length,
          totalBalance,
          totalOrders,
          page: p,
          totalPages: Math.max(1, Math.ceil(filtered.length / lim)),
        };
      }
      if (isTableMissingError(error)) warnMissingTableOnce(error);
    }

    const all = Array.from(memWallets.values());
    const filtered = onlyActive
      ? all.filter((u) => Number(u.totalOrders || 0) > 0 || Number(u.totalDeposited || 0) > 0 || Number(u.balance || 0) > 0)
      : all;
    const totalBalance = Math.round(all.reduce((s, u) => s + Number(u.balance || 0), 0) * 100) / 100;
    const totalOrders = all.reduce((s, u) => s + Number(u.totalOrders || 0), 0);
    return {
      users: filtered.slice((p - 1) * lim, p * lim),
      totalUsers: all.length,
      filteredCount: filtered.length,
      totalBalance,
      totalOrders,
      page: p,
      totalPages: Math.max(1, Math.ceil(filtered.length / lim)),
    };
  },

  async getUserReport(tgUserId) {
    const uid = normUid(tgUserId);
    const [wallet, txns] = await Promise.all([
      this.getWallet(uid),
      this.getTransactions(uid, 50),
    ]);
    const list = txns || [];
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
    if (amt <= 0 || isNaN(amt)) return { success: false, error: 'Invalid credit amount' };

    const sb = getClient();
    if (sb) {
      const userIds = await this.getAllUserIds();
      let modifiedCount = 0;
      for (const uid of userIds) {
        const res = await this.adminAdjustBalance(uid, amt, reason);
        if (res.success) modifiedCount += 1;
      }
      return {
        success: true,
        count: userIds.length,
        modifiedCount,
        amount: amt,
        userIds,
      };
    }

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
      if (/^\d+$/.test(String(w.telegramUserId))) validTgIds.push(String(w.telegramUserId));
    }
    return { success: true, count: all.length, modifiedCount: all.length, amount: amt, userIds: validTgIds };
  },

  async getAllUserIds() {
    const sb = getClient();
    if (sb) {
      const [wRes, aRes, vRes, bRes] = await Promise.all([
        sb.from('wallets').select('telegram_user_id'),
        sb.from('accounts').select('telegram_user_id'),
        sb.from('verifications').select('telegram_user_id'),
        sb.from('bulk_access').select('telegram_user_id'),
      ]);
      if (!wRes.error) {
        const set = new Set();
        for (const row of [...(wRes.data || []), ...(aRes.data || []), ...(vRes.data || []), ...(bRes.data || [])]) {
          const id = String(row?.telegram_user_id || '').trim();
          if (/^\d+$/.test(id)) set.add(id);
        }
        return Array.from(set);
      }
      if (isTableMissingError(wRes.error)) warnMissingTableOnce(wRes.error);
    }
    return Array.from(memWallets.keys()).map((id) => String(id).trim()).filter((id) => /^\d+$/.test(id));
  },
};

module.exports = { WalletRepo };
