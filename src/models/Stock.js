const mongoose = require('mongoose');
const crypto = require('crypto');

const stockCategorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    referCost: { type: Number, default: 1, min: 1, max: 1000 },
    description: { type: String, default: '', trim: true, maxlength: 300 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

const stockItemSchema = new mongoose.Schema(
  {
    categoryId: { type: String, required: true, index: true, trim: true },
    payload: { type: String, required: true },
    claimedBy: { type: String, default: '', index: true, trim: true },
    claimedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const StockCategoryModel =
  mongoose.models.StockCategory || mongoose.model('StockCategory', stockCategorySchema);
const StockItemModel =
  mongoose.models.StockItem || mongoose.model('StockItem', stockItemSchema);

const memCategories = new Map();
const memItems = [];

function isDbConnected() {
  return mongoose.connection && mongoose.connection.readyState === 1;
}

function makeMemId() {
  return crypto.randomBytes(8).toString('hex');
}

function formatCategory(doc, availableCount = 0, claimedCount = 0) {
  if (!doc) return null;
  const raw = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  return {
    id: String(raw._id || raw.id || ''),
    name: String(raw.name || ''),
    referCost: Math.max(1, Math.floor(Number(raw.referCost) || 1)),
    description: String(raw.description || ''),
    active: raw.active !== false,
    availableCount: Number(availableCount) || 0,
    claimedCount: Number(claimedCount) || 0,
    createdAt: raw.createdAt ? new Date(raw.createdAt) : new Date(),
  };
}

function parseStockJsonItems(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return [];

  // 1) Try full JSON parse (array of objects/strings or single object)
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
    // Fallback to line-by-line or brace-balanced extraction
  }

  // 2) Try newline-delimited JSON objects
  const lineItems = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        lineItems.push(JSON.stringify(parsed, null, 2));
      }
    } catch {
      // Ignore invalid lines below
    }
  }
  if (lineItems.length > 0) return lineItems;

  // 3) Brace-balanced JSON object extraction (handles concatenated pretty/minified JSONs)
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
    if (isDbConnected()) {
      const query = activeOnly ? { active: true } : {};
      const cats = await StockCategoryModel.find(query).sort({ createdAt: 1 }).lean();
      if (cats.length === 0) return [];

      const ids = cats.map((c) => String(c._id));
      const agg = await StockItemModel.aggregate([
        { $match: { categoryId: { $in: ids } } },
        {
          $group: {
            _id: '$categoryId',
            available: {
              $sum: { $cond: [{ $eq: ['$claimedBy', ''] }, 1, 0] },
            },
            claimed: {
              $sum: { $cond: [{ $ne: ['$claimedBy', ''] }, 1, 0] },
            },
          },
        },
      ]);
      const countMap = new Map();
      for (const row of agg) {
        countMap.set(String(row._id), {
          available: row.available || 0,
          claimed: row.claimed || 0,
        });
      }
      return cats.map((c) => {
        const counts = countMap.get(String(c._id)) || { available: 0, claimed: 0 };
        return formatCategory(c, counts.available, counts.claimed);
      });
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

    if (isDbConnected()) {
      if (!mongoose.Types.ObjectId.isValid(cid)) return null;
      const cat = await StockCategoryModel.findById(cid).lean();
      if (!cat) return null;
      const [available, claimed] = await Promise.all([
        StockItemModel.countDocuments({ categoryId: cid, claimedBy: '' }),
        StockItemModel.countDocuments({ categoryId: cid, claimedBy: { $ne: '' } }),
      ]);
      return formatCategory(cat, available, claimed);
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

  async createCategory({ name, referCost = 1, description = '' }) {
    const cleanName = String(name || '').trim().slice(0, 80);
    const cleanCost = Math.max(1, Math.min(1000, Math.floor(Number(referCost) || 1)));
    const cleanDesc = String(description || '').trim().slice(0, 300);
    if (!cleanName) throw new Error('Stock name required');

    if (isDbConnected()) {
      const created = await StockCategoryModel.create({
        name: cleanName,
        referCost: cleanCost,
        description: cleanDesc,
        active: true,
      });
      return formatCategory(created, 0, 0);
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

    if (isDbConnected()) {
      if (!mongoose.Types.ObjectId.isValid(cid)) return null;
      await StockCategoryModel.findByIdAndUpdate(cid, { $set: { referCost: cleanCost } });
      return this.getCategory(cid);
    }

    const cat = memCategories.get(cid);
    if (!cat) return null;
    cat.referCost = cleanCost;
    return this.getCategory(cid);
  },

  async deleteCategory(id) {
    const cid = String(id || '').trim();
    if (!cid) return false;

    if (isDbConnected()) {
      if (!mongoose.Types.ObjectId.isValid(cid)) return false;
      const deleted = await StockCategoryModel.findByIdAndDelete(cid);
      await StockItemModel.deleteMany({ categoryId: cid, claimedBy: '' });
      return Boolean(deleted);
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

    if (isDbConnected()) {
      const docs = cleanList.map((payload) => ({
        categoryId: cid,
        payload,
        claimedBy: '',
        claimedAt: null,
      }));
      await StockItemModel.insertMany(docs);
      const totalAvailable = await StockItemModel.countDocuments({
        categoryId: cid,
        claimedBy: '',
      });
      return { added: docs.length, totalAvailable };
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

    if (isDbConnected()) {
      const claimed = await StockItemModel.findOneAndUpdate(
        { categoryId: cid, claimedBy: '' },
        { $set: { claimedBy: uid, claimedAt: new Date() } },
        { sort: { createdAt: 1 }, new: true }
      ).lean();
      if (!claimed) return null;
      return {
        id: String(claimed._id),
        categoryId: String(claimed.categoryId),
        payload: String(claimed.payload),
        claimedBy: String(claimed.claimedBy),
        claimedAt: claimed.claimedAt ? new Date(claimed.claimedAt) : new Date(),
      };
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
  StockCategoryModel,
  StockItemModel,
  StockRepo,
  parseStockJsonItems,
};
