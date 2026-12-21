const mongoose = require('mongoose');

mongoose.set('bufferCommands', false);

let isConnected = false;

const connectDB = async () => {
  const uri = String(process.env.MONGODB_URI || '').trim().replace(/^['"]|['"]$/g, '').trim();

  if (!uri) {
    console.log('[MongoDB] Notice: MONGODB_URI is not set in .env. Running with local fallback in-memory cache.');
    return false;
  }

  const isPlaceholder =
    /<username>|<password>|cluster0\.mongodb\.net/i.test(uri) ||
    !/^mongodb(\+srv)?:\/\//i.test(uri);

  if (isPlaceholder) {
    console.log('[MongoDB] Notice: MONGODB_URI appears to be a placeholder or invalid URI. Running with local fallback in-memory cache.');
    return false;
  }

  try {
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000,
    });
    isConnected = true;
    console.log(`[MongoDB] Atlas Connected: ${conn.connection.host}`);
    return true;
  } catch (error) {
    console.warn(`[MongoDB] Unavailable (${error.message}). Running with local fallback in-memory cache.`);
    return false;
  }
};

const getStatus = () => isConnected;

module.exports = { connectDB, getStatus };

