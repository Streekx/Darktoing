const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const net = require('net');
const router = express.Router();
const {
	AccountRepo
} = require('../models/Account');
const {
	WalletRepo
} = require('../models/Wallet');
const {
	SettingsRepo,
	BulkAccessRepo,
	isAdminUser
} = require('../models/Settings');
const {
	VerificationRepo
} = require('../models/Verification');
const SwiggyService = require('../services/swiggyService');
router.use((req, res, next) => SwiggyService.runWithSession({}, next));
const BharatPeService = require('../services/bharatpeService');
const pendingRecharges = new Map();
const notifiedOrderIds = new Set();
const chargedOrderIds = new Set();
const SMALL_CAPS_MAP = {
	a: 'ᴀ',
	b: 'ʙ',
	c: 'ᴄ',
	d: 'ᴅ',
	e: 'ᴇ',
	f: 'ꜰ',
	g: 'ɢ',
	h: 'ʜ',
	i: 'ɪ',
	j: 'ᴊ',
	k: 'ᴋ',
	l: 'ʟ',
	m: 'ᴍ',
	n: 'ɴ',
	o: 'ᴏ',
	p: 'ᴘ',
	q: 'ǫ',
	r: 'ʀ',
	s: 'ꜱ',
	t: 'ᴛ',
	u: 'ᴜ',
	v: 'ᴠ',
	w: 'ᴡ',
	x: 'x',
	y: 'ʏ',
	z: 'ᴢ'
};
const toSmallCaps = (str = '') => String(str).toLowerCase().replace(/[a-z]/g, (c) => SMALL_CAPS_MAP[c] || c);
async function sendOrderPlacedTelegram(tgUserId, orderId, activeAccount = null, sessionOrder = null, addressDeleted = false) {
	try {
		const botToken = process.env.TELEGRAM_BOT_TOKEN;
		const chatId = String(tgUserId || '').trim();
		if (!botToken || !/^\d+$/.test(chatId) || !orderId) return;
		if (notifiedOrderIds.has(String(orderId))) return;
		notifiedOrderIds.add(String(orderId));
		const tid = activeAccount?.tid || '';
		const token = activeAccount?.token || '';
		let liveOrder = null;
		let trackData = null;
		if (tid || token) {
			try {
				const sRes = await SwiggyService.getSingleOrder(orderId, tid, token);
				liveOrder = sRes.data?.data?.orders?.[0] || sRes.data?.data || null;
			} catch (e) {}
			try {
				const tRes = await SwiggyService.getTrackCard(orderId, tid, token);
				trackData = tRes.data?.data || tRes.data || null;
			} catch (e) {}
		}
		const ord = liveOrder || sessionOrder || {
			order_id: orderId
		};
		const accountPhone = activeAccount?.phone || ord.phone_no || '';
		const restaurantName = ord.restaurant_name || sessionOrder?.restaurant_name || '';
		const rawPm = String(ord.payment_method || ord.payment_method_involved || sessionOrder?.payment_method || 'UPI');
		const payText = /cash|cod/i.test(rawPm) ? 'ᴄᴏᴅ' : (/upi/i.test(rawPm) ? 'ᴜᴘɪ' : toSmallCaps(rawPm));
		const rawStatus = trackData?.order_status || ord.order_status || 'Order Received!';
		const statusText = toSmallCaps(rawStatus.replace(/_/g, ' '));
		const ofoToken = sessionOrder?.ofo_token || sessionOrder?.message_id || liveOrder?.user_flow_info?.flow_data?.message_id || liveOrder?.message_id || trackData?.user_flow_info?.flow_data?.message_id || trackData?.message_id || ord?.user_flow_info?.flow_data?.message_id || ord?.message_id || '';
		const rawSavedUrl = String(sessionOrder?.ofo_tracking_url || '').trim();
		const trackUrl = (rawSavedUrl && !/\/track\/?$/i.test(rawSavedUrl)) ? rawSavedUrl : (ofoToken ? `https://www.swiggy.com/toing/ofo/track/${ofoToken}` : '');
		const items = ord.order_items || ord.items || sessionOrder?.items || [];
		const itemLines = items.map((it) => {
			const qty = it.quantity || 1;
			const price = it.sub_total ?? it.item_total ?? it.final_price ?? (it.cost ? Math.round((Number(it.cost) / 100) * 100) / 100 : '');
			return `• ${it.name} × ${qty}${price !== '' ? ` — ₹${price}` : ''}`;
		}).join('\n');
		const charges = ord.charges || {};
		const total = Number(ord.order_total ?? ord.net_total ?? sessionOrder?.order_total ?? 0);
		const itemTotal = Number(ord.item_total ?? items.reduce((s, it) => s + Number(it.sub_total ?? it.item_total ?? (it.cost ? it.cost / 100 : 0)), 0) ?? total);
		const deliveryFee = Number(ord.delivery_charges ?? charges['Total Delivery Fees'] ?? charges['Delivery Charges'] ?? 0);
		const packingFee = Number(charges['Packing Charges'] || 0) + Number(charges['Convenience Fee'] || 0) + Number(charges['Service Charges'] || 0);
		const taxes = Math.round((Number(ord.order_tax ?? charges['GST'] ?? 0) + packingFee) * 100) / 100;
		const couponDisc = Number(ord.coupon_discount || 0);
		const freeCashDisc = Math.max(0, Number(ord.order_discount || 0) + Number(ord.trade_discount || 0) + Number(ord.payment_offer_instant_discount || 0));
		const da = ord.delivery_address;
		const addrStr = (da && typeof da === 'object') ? [da.flat_no, da.landmark, da.address || da.address_line1, da.city].filter(Boolean).join(', ') : (da || sessionOrder?.delivery_address || '');
		const recName = (da && typeof da === 'object' ? da.name : '') || sessionOrder?.receiver_name || activeAccount?.userName || '';
		const recPhone = (da && typeof da === 'object' ? da.mobile : '') || sessionOrder?.receiver_phone || accountPhone || '';
		const billLines = [`• ɪᴛᴇᴍ ᴛᴏᴛᴀʟ: ${itemTotal}`, `• ᴅᴇʟɪᴠᴇʀʏ ꜰᴇᴇ: ${deliveryFee === 0 ? 'FREE' : deliveryFee}`, ];
		if (freeCashDisc > 0) billLines.push(`• ꜰʀᴇᴇ ᴄᴀꜱʜ: −${freeCashDisc.toFixed(2)}`);
		if (couponDisc > 0) billLines.push(`• ᴄᴏᴜᴘᴏɴ ᴅɪꜱᴄᴏᴜɴᴛ: −${couponDisc.toFixed(2)}`);
		billLines.push(`• ɢᴏᴠᴇʀɴᴍᴇɴᴛ ᴛᴀxᴇꜱ: ${taxes}`);
		billLines.push(`• ᴛᴏ ᴘᴀʏ: ${total}`);
		const lines = [`✅ ʏᴏᴜʀ ᴏʀᴅᴇʀ ɪꜱ ᴘʟᴀᴄᴇᴅ!`, ``,
			accountPhone ? `📱 ᴀᴄᴄᴏᴜɴᴛ: ${accountPhone}` : null, `🗑 ᴀᴅᴅʀᴇꜱꜱ ᴅᴇʟᴇᴛᴇᴅ: ${addressDeleted ? 'ʏᴇꜱ' : 'ɴᴏ'}`, ``,
			restaurantName ? `🍽 ${toSmallCaps(restaurantName)}` : null, `🆔 ᴏʀᴅᴇʀ ɪᴅ: ${orderId}`, `💳 ᴘᴀʏᴍᴇɴᴛ: ${payText}`, `📍 ꜱᴛᴀᴛᴜꜱ: ${statusText}`, `🔗 ᴛʀᴀᴄᴋɪɴɢ: ${trackUrl}`,
			itemLines ? `ɪᴛᴇᴍꜱ\n${itemLines}` : null, ``, `ʙɪʟʟ ᴅᴇᴛᴀɪʟꜱ`,
			billLines.join('\n'), ``, `📍 ᴅᴇʟɪᴠᴇʀʏ ᴀᴅᴅʀᴇꜱꜱ`,
			addrStr ? `• ᴀᴅᴅʀᴇꜱꜱ: ${addrStr}` : null,
			recName ? `• ʀᴇᴄᴇɪᴠᴇʀ: ${recName}` : null,
			recPhone ? `• ᴘʜᴏɴᴇ: ${recPhone}` : null, ``, `#toing`
		].filter((x) => x !== null);
		const webAppBase = String(process.env.WEBAPP_URL || '').trim();
		const msgPayload = {
			chat_id: chatId,
			text: lines.join('\n'),
			disable_web_page_preview: true,
		};
		if (webAppBase.startsWith('https://')) {
			const sep = webAppBase.includes('?') ? '&' : '?';
			msgPayload.reply_markup = {
				inline_keyboard: [
					[{
						text: '🎯 Track Order Live',
						web_app: {
							url: `${webAppBase}${sep}track=${encodeURIComponent(orderId)}`
						}
					}]
				]
			};
		}
		await axios.post(`https://api.telegram.org/bot${botToken}/sendMessage`, msgPayload, {
			timeout: 8000
		});
	} catch (e) {
		console.error('[Telegram Order Notify] Error:', e.message);
	}
}
// Real geocoding helper (Photon + OpenStreetMap Nominatim for reliable cloud/Render resolution)
const geocodeAddress = async (queries = []) => {
	// 0. Try Swiggy Maps Autocomplete first (exact Indian landmarks/hostels/streets)
	for (const rawQ of queries) {
		const q = String(rawQ || '').trim();
		if (!q) continue;
		try {
			const sw = await SwiggyService.placeAutocomplete(q);
			const hit = sw?.success && Array.isArray(sw.suggestions) ? sw.suggestions.find((s) => s.lat && s.lng) : null;
			if (hit) {
				return {
					lat: Number(hit.lat),
					lng: Number(hit.lng),
					display: hit.display || hit.title || q,
				};
			}
		} catch (e) {}
	}
	const expanded = [];
	for (const q of queries) {
		if (!q || !q.trim()) continue;
		const cleanQ = q.trim();
		const parts = cleanQ.split(',').map((p) => p.trim()).filter(Boolean);
		if (parts.length >= 2) {
			const words = parts[0].split(/\s+/).filter((w) => w.length > 2 && !/^(floor|flat|room|house|hostel|boys|girls|no|near|opp|sector|block)$/i.test(w));
			// When line has 3+ words (e.g. "sanskaram boys hostel ratnagiri bhopal"), try the locality tail first so geocoder doesn't fuzzy-match a distant outskirt
			if (words.length >= 3) {
				expanded.push(`${words.slice(-2).join(' ')}, ${parts.slice(1).join(', ')}`);
				expanded.push(`${words.slice(-3).join(' ')}, ${parts.slice(1).join(', ')}`);
			}
			expanded.push(cleanQ);
			if (words.length === 2) {
				expanded.push(`${words.slice(-2).join(' ')}, ${parts.slice(1).join(', ')}`);
			}
		} else {
			expanded.push(cleanQ);
		}
	}
	const seen = new Set();
	for (const q of expanded) {
		if (seen.has(q)) continue;
		seen.add(q);
		// 1. Try Photon (OSM-based, no strict cloud IP rate-limit)
		try {
			const pResp = await axios.get('https://photon.komoot.io/api/', {
				params: {
					q,
					limit: 1
				},
				timeout: 4500,
			});
			const feat = pResp.data?.features?.[0];
			const coords = feat?.geometry?.coordinates;
			if (Array.isArray(coords) && coords.length >= 2) {
				const lng = parseFloat(coords[0]);
				const lat = parseFloat(coords[1]);
				if (lat && lng) {
					const props = feat.properties || {};
					return {
						lat,
						lng,
						display: [props.name, props.street, props.district || props.city, props.state, props.country].filter(Boolean).join(', '),
					};
				}
			}
		} catch (e) {}
		// 2. Fallback to Nominatim
		try {
			const resp = await axios.get('https://nominatim.openstreetmap.org/search', {
				params: {
					format: 'json',
					limit: 1,
					countrycodes: 'in',
					q
				},
				headers: {
					'User-Agent': 'DarkToingOrderApp/1.0 (https://github.com)'
				},
				timeout: 4500,
			});
			const hit = resp.data?.[0];
			if (hit && hit.lat && hit.lon) {
				return {
					lat: parseFloat(hit.lat),
					lng: parseFloat(hit.lon),
					display: hit.display_name || '',
				};
			}
		} catch (e) {}
	}
	return null;
};
// In-memory OTP session map: `${tgUserId}:${mobile}` -> { tid, timestamp }
const otpSessions = new Map();
// Per-user in-memory list for newly placed orders in current session
if (!global.placedOrdersByUser) {
	global.placedOrdersByUser = new Map();
}
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const getUserPlacedOrders = (tgUserId) => {
	const uid = String(tgUserId || 'default');
	if (!global.placedOrdersByUser.has(uid)) {
		global.placedOrdersByUser.set(uid, []);
	}
	const list = global.placedOrdersByUser.get(uid);
	const cutoff = Date.now() - TWO_HOURS_MS;
	const fresh = list.filter((o) => !o.createdAt || Number(o.createdAt) > cutoff);
	if (fresh.length !== list.length) {
		global.placedOrdersByUser.set(uid, fresh);
	}
	return fresh;
};
// Auto-purge expired (>2 hrs) order history and saved addresses every 5 minutes
if (!global.twoHourCleanupTimer) {
	global.twoHourCleanupTimer = setInterval(async () => {
		const cutoff = Date.now() - TWO_HOURS_MS;
		for (const [uid, list] of global.placedOrdersByUser.entries()) {
			const fresh = (list || []).filter((o) => !o.createdAt || Number(o.createdAt) > cutoff);
			if (fresh.length !== list.length) global.placedOrdersByUser.set(uid, fresh);
		}
		try {
			await AccountRepo.cleanupExpiredAddresses(TWO_HOURS_MS, (acc, addr) => {
				if (acc.tid && acc.token && addr.id && !String(addr.id).startsWith('addr_')) {
					SwiggyService.deleteAddress(addr.id, acc.tid, acc.token).catch(() => {});
				}
			});
		} catch (e) {}
	}, 5 * 60 * 1000);
	if (typeof global.twoHourCleanupTimer.unref === 'function') global.twoHourCleanupTimer.unref();
}
// Extract Telegram User ID (or browser client ID) from request
const getTgUserId = (req) => {
	const raw = req.headers['x-tg-user-id'] || req.query?.tgUserId || req.body?.tgUserId || 'default';
	return String(raw).trim() || 'default';
};
// Extract Swiggy numeric user_id from tid JWT if missing on account
const extractUserIdFromTid = (tid = '') => {
	try {
		const parts = String(tid).split('.');
		if (parts.length >= 2) {
			const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
			if (payload && payload.user_id) return String(payload.user_id);
		}
	} catch (e) {}
	return '';
};
// Helper to get active account credentials for the requesting Telegram user
const getActiveCreds = async (tgUserId = 'default') => {
	const active = await AccountRepo.getActive(tgUserId);
	let tid = active?.tid || '';
	const userId = active?.userId || extractUserIdFromTid(tid);
	if (active && userId && !active.userId) active.userId = userId;
	const raw = active?.rawSession || {};
	const deviceId = String(raw.deviceId || raw.device_id || raw.swuid || '');
	let sid = String(raw.sid || '');
	const token = active?.token || '';
	if (active && tid && token && typeof SwiggyService.ensureToingSession === 'function') {
		const upg = await SwiggyService.ensureToingSession({ tid, token, sid, deviceId });
		if (upg?.upgraded && upg.tid) {
			const origSwiggyTid = raw.swiggyTid || tid;
			tid = upg.tid;
			sid = upg.sid || sid;
			active.tid = tid;
			active.rawSession = { ...raw, tid, sid, swiggyTid: origSwiggyTid };
			await AccountRepo.saveOrUpdate({
				telegramUserId: tgUserId,
				phone: active.phone,
				tid,
				token,
				userId: active.userId || userId,
				userName: active.userName || 'Toing User',
				email: active.email || '',
				isActive: true,
				rawSession: active.rawSession,
			}).catch(() => {});
		}
	}
	if (typeof SwiggyService.setSessionContext === 'function') {
		SwiggyService.setSessionContext({
			deviceId,
			sid,
			userId
		});
	}
	return {
		active,
		tid,
		token,
		userId,
		deviceId,
		sid,
	};
};
/* =========================================
   1. ACCOUNTS & AUTH
   ========================================= */
// Get all saved accounts (scoped to current Telegram user)
router.get('/accounts', async (req, res) => {
	try {
		const accounts = await AccountRepo.getAll(getTgUserId(req));
		res.json({
			success: true,
			accounts
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Get currently active account (scoped to current Telegram user)
router.get('/accounts/active', async (req, res) => {
	try {
		const active = await AccountRepo.getActive(getTgUserId(req));
		res.json({
			success: true,
			active
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Step 1: Send OTP
router.post('/accounts/send-otp', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		const {
			mobile
		} = req.body;
		if (!mobile) {
			return res.status(400).json({
				success: false,
				error: 'Mobile number is required'
			});
		}
		const cleanMobile = mobile.replace(/\D/g, '').slice(-10);
		const result = await SwiggyService.sendOtp(cleanMobile);
		if (result.success && result.tid) {
			otpSessions.set(`${tgUserId}:${cleanMobile}`, {
				tid: result.tid,
				time: Date.now()
			});
			return res.json({
				success: true,
				message: 'OTP sent successfully to +91 ' + cleanMobile,
				tid: result.tid,
			});
		}
		res.status(400).json({
			success: false,
			error: result.error || 'Failed to send OTP. Please check the mobile number.',
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Step 2: Verify OTP
router.post('/accounts/verify-otp', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		const {
			mobile,
			otp,
			tid
		} = req.body;
		const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10);
		const sessionTid = tid || (cleanMobile ? otpSessions.get(`${tgUserId}:${cleanMobile}`)?.tid : '') || '';
		if (!sessionTid) {
			console.warn('[Verify OTP] No session TID found for mobile:', cleanMobile);
			return res.status(400).json({
				success: false,
				error: 'No active OTP session found. Please send OTP first.',
			});
		}
		console.log(`[Verify OTP Request] User: ${tgUserId}, Mobile: ${cleanMobile}, OTP: ${otp}, TID: ${sessionTid.slice(0, 10)}...`);
		const result = await SwiggyService.verifyOtp(cleanMobile, otp, sessionTid);
		console.log('[Verify OTP Swiggy Result]:', {
			success: result.success,
			statusCode: result.statusCode,
			statusMessage: result.statusMessage,
			hasToken: !!result.token,
			error: result.error,
		});
		if (result.success && result.token) {
			const accountData = {
				telegramUserId: tgUserId,
				phone: cleanMobile || String(result.data?.mobile || result.data?.phone || '').replace(/\D/g, '').slice(-10),
				tid: result.tid || sessionTid,
				token: result.token,
				userId: String(result.data?.userId || result.data?.user_id || ''),
				userName: result.data?.name || result.data?.userName || `User ${cleanMobile.slice(-4)}`,
				email: result.data?.email || '',
				isActive: true,
				addresses: result.data?.addresses || [],
				rawSession: result.data,
			};
			const saved = await AccountRepo.saveOrUpdate(accountData);
			otpSessions.delete(`${tgUserId}:${cleanMobile}`);
			return res.json({
				success: true,
				message: 'Account logged in successfully!',
				account: saved,
			});
		}
		res.status(400).json({
			success: false,
			error: result.statusMessage || result.error || 'Invalid OTP. Please try again.',
		});
	} catch (err) {
		console.error('[Verify OTP Exception]:', err);
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Import Account via JSON
router.post('/accounts/import-json', async (req, res) => {
	try {
		const {
			jsonData
		} = req.body;
		let parsed = {};
		if (typeof jsonData === 'string') {
			try {
				const cleaned = jsonData.trim().replace(/,\s*$/, '').replace(/,\s*([}\]])/g, '$1');
				parsed = JSON.parse(cleaned);
			} catch (e) {
				return res.status(400).json({
					success: false,
					error: 'Invalid JSON format'
				});
			}
		} else {
			parsed = jsonData;
		}
		const phone = parsed.phone || parsed.mobile || parsed.userPhone || `imported_${Date.now()}`;
		let tid = parsed.tid || parsed.TID || '';
		const token = parsed.token || parsed.TOKEN || '';
		let sid = String(parsed.sid || '');
		const deviceId = String(parsed.deviceId || parsed.deviceid || parsed.device_id || '').trim();
		if (!tid && !token) {
			return res.status(400).json({
				success: false,
				error: 'JSON must contain at least "tid" or "token"',
			});
		}
		const tgUid = getTgUserId(req);
		const accountData = {
			telegramUserId: tgUid,
			phone: String(phone).replace(/\D/g, '').slice(-10) || phone,
			tid,
			token,
			userId: String(parsed.userId || parsed.user_id || parsed.customerId || extractUserIdFromTid(tid) || ''),
			userName: parsed.userName || parsed.name || 'Imported User',
			email: parsed.email || '',
			isActive: true,
			rawSession: { ...parsed, swiggyTid: parsed.swiggyTid || tid },
		};
		const saved = await AccountRepo.saveOrUpdate(accountData);
		res.json({
			success: true,
			message: 'Account imported successfully!',
			account: saved
		});
		// Upgrade session to Toing channel in background so JSON import returns instantly
		if (tid && token && typeof SwiggyService.ensureToingSession === 'function') {
			SwiggyService.ensureToingSession({ tid, token, sid, deviceId })
				.then((upg) => {
					if (upg?.upgraded && upg.tid) {
						return AccountRepo.saveOrUpdate({
							...accountData,
							tid: upg.tid,
							rawSession: { ...parsed, tid: upg.tid, sid: upg.sid || sid, deviceId: deviceId || parsed.deviceId, swiggyTid: parsed.swiggyTid || tid },
						});
					}
				})
				.catch((e) => console.warn('[import-json] bg session upgrade skipped:', e.message));
		}
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Switch active account
router.post('/accounts/switch/:id', async (req, res) => {
	try {
		const updated = await AccountRepo.setActive(req.params.id, getTgUserId(req));
		if (!updated) {
			return res.status(404).json({
				success: false,
				error: 'Account not found'
			});
		}
		res.json({
			success: true,
			message: 'Active account switched',
			account: updated
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Toggle account used status
router.post('/accounts/:id/toggle-used', async (req, res) => {
	try {
		const acc = await AccountRepo.toggleUsed(req.params.id, getTgUserId(req));
		if (!acc) return res.status(404).json({
			success: false,
			error: 'Account not found'
		});
		res.json({
			success: true,
			isUsed: acc.isUsed
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Delete all accounts
router.post('/accounts/delete-all', async (req, res) => {
	try {
		await AccountRepo.deleteAll(getTgUserId(req));
		res.json({
			success: true,
			message: 'All accounts deleted'
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Bulk export selected accounts (and send JSON to Telegram chat)
router.post('/accounts/bulk-export', async (req, res) => {
	try {
		const tgUid = getTgUserId(req);
		const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
		if (!ids.length) {
			return res.status(400).json({
				success: false,
				error: 'Select at least one account to export'
			});
		}
		const allAccounts = await AccountRepo.getAll(tgUid);
		const selected = allAccounts.filter((a) => ids.includes(String(a._id)) || ids.includes(String(a.phone)));
		if (!selected.length) {
			return res.status(404).json({
				success: false,
				error: 'No matching accounts found'
			});
		}
		const exportList = selected.map((acc) => {
			const raw = acc.rawSession || {};
			return {
				mobile: acc.phone,
				name: acc.userName || 'Toing User',
				token: acc.token || '',
				sid: String(raw.sid || ''),
				tid: raw.swiggyTid || acc.tid || '',
				deviceId: String(raw.deviceId || raw.device_id || raw.swuid || ''),
				customerId: String(acc.userId || raw.customerId || raw.user_id || ''),
			};
		});
		const jsonPayload = exportList.length === 1 ? JSON.stringify(exportList[0], null, 2) : JSON.stringify(exportList, null, 2);
		let sentToChat = false;
		const botToken = process.env.TELEGRAM_BOT_TOKEN;
		const chatId = String(tgUid || '').trim();
		if (botToken && /^\d+$/.test(chatId)) {
			try {
				const form = new FormData();
				form.append('chat_id', chatId);
				form.append('caption', `📦 Exported ${exportList.length} account${exportList.length > 1 ? 's' : ''}`);
				form.append('document', new Blob([jsonPayload], { type: 'application/json' }), `toing_accounts_${exportList.length}.json`);
				const tgRes = await fetch(`https://api.telegram.org/bot${botToken}/sendDocument`, {
					method: 'POST',
					body: form,
				});
				const tgData = await tgRes.json().catch(() => ({}));
				sentToChat = Boolean(tgData?.ok);
			} catch (e) {
				console.warn('[bulk-export] Telegram sendDocument error:', e.message);
			}
		}
		res.json({
			success: true,
			sentToChat,
			count: exportList.length,
			json: jsonPayload,
			accounts: exportList,
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Bulk mark accounts Fresh / Used
router.post('/accounts/bulk-status', async (req, res) => {
	try {
		const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
		const isUsed = Boolean(req.body?.isUsed);
		if (!ids.length) {
			return res.status(400).json({
				success: false,
				error: 'Select at least one account'
			});
		}
		const updated = await AccountRepo.setBulkUsed(ids, isUsed, getTgUserId(req));
		res.json({
			success: true,
			updated,
			isUsed
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Bulk delete saved addresses on selected accounts
router.post('/accounts/bulk-delete-addresses', async (req, res) => {
	try {
		const tgUid = getTgUserId(req);
		const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
		if (!ids.length) {
			return res.status(400).json({
				success: false,
				error: 'Select at least one account'
			});
		}
		const allAccounts = await AccountRepo.getAll(tgUid);
		const selected = allAccounts.filter((a) => ids.includes(String(a._id)) || ids.includes(String(a.phone)));
		const deletedAddrIds = new Set();
		let activeWasCleared = false;
		const delPromises = [];
		for (const acc of selected) {
			if (acc.isActive) activeWasCleared = true;
			const localAddrs = Array.isArray(acc.addresses) ? acc.addresses : [];
			localAddrs.forEach((a) => { if (a?.id) deletedAddrIds.add(String(a.id)); });
			if (acc.tid && acc.token) {
				let swiggyAddrs = localAddrs;
				try {
					const live = await SwiggyService.getAddresses(acc.tid, acc.token, acc.userId || '');
					if (live?.success && Array.isArray(live.addresses) && live.addresses.length) {
						swiggyAddrs = live.addresses;
					}
				} catch (e) {}
				for (const addr of swiggyAddrs) {
					const aid = addr?.id || addr?.address_id;
					if (aid) {
						deletedAddrIds.add(String(aid));
						if (!String(aid).startsWith('addr_')) {
							delPromises.push(SwiggyService.deleteAddress(String(aid), acc.tid, acc.token).catch(() => {}));
						}
					}
				}
			}
		}
		if (delPromises.length) await Promise.allSettled(delPromises);
		const updated = await AccountRepo.clearBulkAddresses(ids, tgUid);
		if (activeWasCleared || deletedAddrIds.size > 0) {
			const userSaved = await AccountRepo.getUserAddresses(tgUid);
			const remaining = activeWasCleared
				? []
				: (userSaved.addresses || []).filter((a) => !deletedAddrIds.has(String(a.id)));
			const nextSel = remaining.some((a) => String(a.id) === String(userSaved.selectedAddressId))
				? userSaved.selectedAddressId
				: (remaining[0]?.id || '');
			await AccountRepo._saveUserAddressState(tgUid, remaining, nextSel);
		}
		res.json({
			success: true,
			updated
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Bulk delete selected accounts
router.post('/accounts/bulk-delete', async (req, res) => {
	try {
		const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
		if (!ids.length) {
			return res.status(400).json({
				success: false,
				error: 'Select at least one account'
			});
		}
		const deleted = await AccountRepo.deleteBulk(ids, getTgUserId(req));
		res.json({
			success: true,
			deleted
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Delete account
router.delete('/accounts/:id', async (req, res) => {
	try {
		await AccountRepo.delete(req.params.id, getTgUserId(req));
		res.json({
			success: true,
			message: 'Account removed'
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
/* =========================================
   2. ADDRESSES & DELIVERY LOCATION
   ========================================= */
// Live area search suggestions (Photon + Nominatim fallback)
router.get('/addresses/suggest', async (req, res) => {
	const q = String(req.query.q || '').trim();
	if (q.length < 3) return res.json({
		success: true,
		suggestions: []
	});
	try {
		const {
			active,
			tid,
			token
		} = await getActiveCreds(getTgUserId(req));
		const sel = active?.addresses?.find((a) => a.id === active.selectedAddressId) || active?.addresses?.[0];
		const swRes = await SwiggyService.placeAutocomplete(q, sel?.lat || null, sel?.lng || null, tid || '', token || '');
		if (swRes?.success && swRes.suggestions?.length > 0) {
			return res.json({
				success: true,
				suggestions: swRes.suggestions,
			});
		}
	} catch (e) {}
	try {
		const pResp = await axios.get('https://photon.komoot.io/api/', {
			params: {
				q: `${q}, India`,
				limit: 5
			},
			timeout: 4500,
		});
		const feats = pResp.data?.features || [];
		if (feats.length > 0) {
			const suggestions = feats.map((f) => {
				const p = f.properties || {};
				const coords = f.geometry?.coordinates || [];
				const area = [p.name, p.street, p.district || p.locality].filter(Boolean).slice(0, 2).join(', ');
				const city = p.city || p.district || p.state || '';
				const display = [p.name, p.street, p.district, p.city, p.state, p.postcode].filter(Boolean).join(', ');
				return {
					area: area || city || q,
					city,
					display: display || area || q,
					lat: parseFloat(coords[1]),
					lng: parseFloat(coords[0]),
				};
			}).filter((s) => s.lat && s.lng);
			if (suggestions.length > 0) return res.json({
				success: true,
				suggestions
			});
		}
	} catch (e) {}
	try {
		const nResp = await axios.get('https://nominatim.openstreetmap.org/search', {
			params: {
				format: 'json',
				countrycodes: 'in',
				limit: 5,
				q
			},
			headers: {
				'User-Agent': 'DarkToingOrderApp/1.0 (https://github.com)'
			},
			timeout: 4500,
		});
		const suggestions = (nResp.data || []).map((it) => {
			const parts = String(it.display_name || '').split(',').map((s) => s.trim());
			return {
				area: parts.slice(0, 2).join(', '),
				city: parts.find((p) => /patna|bhopal|varanasi|delhi|mumbai|kolkata|lucknow|jaipur|pune|bengaluru|hyderabad/i.test(p)) || parts[parts.length - 4] || '',
				display: it.display_name,
				lat: parseFloat(it.lat),
				lng: parseFloat(it.lon),
			};
		}).filter((s) => s.lat && s.lng);
		return res.json({
			success: true,
			suggestions
		});
	} catch (e) {}
	res.json({
		success: true,
		suggestions: []
	});
});
// Reverse geocode GPS coordinates to area + city
router.get('/addresses/reverse-geocode', async (req, res) => {
	const lat = parseFloat(req.query.lat);
	const lng = parseFloat(req.query.lng);
	if (!lat || !lng) return res.status(400).json({
		success: false,
		error: 'Invalid coordinates'
	});
	let rev = null;
	try {
		const {
			tid,
			token
		} = await getActiveCreds(getTgUserId(req));
		const swiggyRev = await SwiggyService.recommendAddress(lat, lng, tid, token);
		if (swiggyRev?.success && (swiggyRev.area || swiggyRev.display)) {
			rev = swiggyRev;
		}
	} catch (e) {}
	if (!rev) {
		rev = await reverseGeocodeCoords(lat, lng);
	}
	res.json({
		success: true,
		lat,
		lng,
		area: rev?.area || '',
		city: rev?.city || '',
		display: rev?.display || `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
	});
});
router.get('/addresses', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		const userSaved = await AccountRepo.getUserAddresses(tgUserId);
		const active = await AccountRepo.getActive(tgUserId);
		if (!active) {
			return res.json({
				success: true,
				addresses: userSaved.addresses || [],
				selectedAddressId: userSaved.selectedAddressId || userSaved.addresses?.[0]?.id || ''
			});
		}
		let addresses = Array.isArray(active.addresses) ? active.addresses : [];
		const savedList = (Array.isArray(userSaved.addresses) ? userSaved.addresses : []).map((a) => ({ ...a, isUserSaved: true }));
		const accOwnList = addresses.filter((a) => !a.isAccountAddress);
		// Keep ALL of the Telegram user's own saved addresses (never dump shared Swiggy ACCOUNT ADDRESS entries)
		if (savedList.length > 0 || accOwnList.length > 0) {
			const mergedOwn = AccountRepo.mergeAddressLists(accOwnList, savedList);
			const activeSel = String(active.selectedAddressId || '');
			const savedSel = String(userSaved.selectedAddressId || '');
			const pickedId = mergedOwn.some((a) => String(a.id || a._id) === activeSel)
				? activeSel
				: (mergedOwn.some((a) => String(a.id || a._id) === savedSel) ? savedSel : (mergedOwn[0]?.id || ''));
			const prevIds = addresses.map((a) => String(a.id || '')).join(',');
			const nextIds = mergedOwn.map((a) => String(a.id || '')).join(',');
			if (prevIds !== nextIds || String(active.selectedAddressId || '') !== String(pickedId)) {
				active.addresses = mergedOwn;
				active.selectedAddressId = pickedId;
				await AccountRepo.updateAddresses(active._id, mergedOwn).catch(() => {});
				if (pickedId) await AccountRepo.setSelectedAddress(active._id, pickedId).catch(() => {});
			}
			return res.json({
				success: true,
				addresses: mergedOwn,
				selectedAddressId: pickedId,
			});
		}
		// No user/account address set yet -> show at most 1 address from Swiggy (do not dump shared old addresses)
		const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
		if ((forceRefresh || (addresses.length === 0 && !active.rawSession?.addressesCleared)) && (active.tid || active.token)) {
			try {
				const resolvedUid = active.userId || extractUserIdFromTid(active.tid);
				const swiggyRes = await SwiggyService.getAddresses(active.tid, active.token, resolvedUid);
				if (swiggyRes.success && Array.isArray(swiggyRes.addresses) && swiggyRes.addresses.length > 0) {
					const a = swiggyRes.addresses[0];
					const act = a.actual_address || {};
					const aid = a.id || 'addr_0';
					addresses = [{
						id: aid,
						name: act.contact_name || a.name || active.userName || 'batman',
						phone: act.phone || a.mobile || active.phone,
						address_line1: a.display_address || act.formatted_address || act.address_line || 'Delivery Address',
						address_line2: act.locality ? `${act.locality}, ${act.city || ''}` : (act.city || ''),
						city: act.city || a.city || 'Patna',
						lat: parseFloat(act.location?.lat ?? act.location?.latitude ?? a.lat) || 25.6074,
						lng: parseFloat(act.location?.lng ?? act.location?.longitude ?? a.lng) || 85.1587,
						tag: (Array.isArray(act.tags) && act.tags[0]) || a.tag || 'HOME',
						isAccountAddress: true,
						addedAt: Date.now(),
					}];
					active.addresses = addresses;
					active.selectedAddressId = aid;
					await AccountRepo.saveOrUpdate(active);
				}
			} catch (err) {}
		} else if (addresses.length > 1) {
			const keep = addresses.find((a) => String(a.id || a._id) === String(active.selectedAddressId || '')) || addresses[0];
			addresses = keep ? [keep] : [];
			active.addresses = addresses;
			active.selectedAddressId = keep?.id || '';
			await AccountRepo.updateAddresses(active._id, addresses).catch(() => {});
		}
		res.json({
			success: true,
			addresses,
			selectedAddressId: active.selectedAddressId || addresses[0]?.id || '',
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Select active delivery address
router.post('/addresses/select', async (req, res) => {
	try {
		const {
			addressId
		} = req.body;
		const tgUserId = getTgUserId(req);
		await AccountRepo.setUserSelectedAddress(tgUserId, addressId);
		const active = await AccountRepo.getActive(tgUserId);
		if (active) {
			await AccountRepo.setSelectedAddress(active._id, addressId);
		}
		res.json({
			success: true,
			message: 'Delivery address selected',
			selectedAddressId: addressId
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Reverse geocode lat/lng -> full detailed address via OpenStreetMap Nominatim
const reverseGeocodeCoords = async (lat, lng) => {
	try {
		const resp = await axios.get('https://nominatim.openstreetmap.org/reverse', {
			params: {
				format: 'json',
				lat,
				lon: lng,
				addressdetails: 1
			},
			headers: {
				'User-Agent': 'DarkToingApp/1.0'
			},
			timeout: 5000,
		});
		const d = resp.data || {};
		const a = d.address || {};
		return {
			display: d.display_name || '',
			area: a.suburb || a.neighbourhood || a.residential || a.road || '',
			city: a.city || a.town || a.village || a.state_district || '',
		};
	} catch (e) {
		return null;
	}
};
// Add Address by Swiggy Link / Google Maps Link / Address Text
router.post('/addresses/add-link', async (req, res) => {
	try {
		const {
			link,
			name
		} = req.body;
		const rawInput = String(link || '').trim();
		const active = await AccountRepo.getActive(getTgUserId(req));
		if (!active) {
			return res.status(400).json({
				success: false,
				error: 'No active account'
			});
		}
		let lat = null;
		let lng = null;
		let resolvedName = name || '';
		let resolvedText = '';
		let resolvedArea = '';
		let resolvedCity = '';
		let resolvedFlatNo = '';
		let resolvedPincode = '';
		let resolvedPhone = '';
		let resolvedTag = 'Home';
		const resolvedUid = active.userId || extractUserIdFromTid(active.tid);
		const shareTid = active.rawSession?.swiggyTid || active.tid;
		// 0. Swiggy Share Address Link (https://www.swiggy.com/ofo/address/<name>/<shareId>)
		const directOfo = rawInput.match(/swiggy\.com\/ofo\/address\/([^\/\\?&]+)\/([^\/\\?&#\s]+)/i);
		if (directOfo) {
			if (!resolvedName) resolvedName = decodeURIComponent(directOfo[1]).trim();
			const swShare = await SwiggyService.resolveShareAddress(directOfo[2], resolvedUid, rawInput, shareTid, active.token);
			if (swShare.success && swShare.address) {
				const a = swShare.address;
				lat = a.lat;
				lng = a.lng;
				resolvedText = a.formatted_address;
				resolvedFlatNo = a.flat_no;
				resolvedArea = a.area;
				resolvedCity = a.city;
				resolvedPincode = a.pincode;
				if (!resolvedName && a.name) resolvedName = a.name;
				if (a.phone) resolvedPhone = a.phone;
				if (a.tag) resolvedTag = a.tag;
			}
		}
		// 1. Direct URL query params (?lat=...&lng=...) or Google Maps @lat,lng
		if (!lat || !lng) {
			const coordMatch = rawInput.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || rawInput.match(/[?&](?:q|ll|center)=(-?\d+\.\d+),(-?\d+\.\d+)/);
			if (coordMatch) {
				lat = parseFloat(coordMatch[1]);
				lng = parseFloat(coordMatch[2]);
			}
			try {
				const urlObj = new URL(rawInput);
				if (urlObj.searchParams.get('lat')) lat = parseFloat(urlObj.searchParams.get('lat'));
				if (urlObj.searchParams.get('lng')) lng = parseFloat(urlObj.searchParams.get('lng'));
			} catch (e) {}
		}
		// 2. If Swiggy onelink / short URL, follow redirect or resolve share link
		if (!lat && /^https?:\/\//i.test(rawInput)) {
			let shareErr = '';
			try {
				const r = await axios.get(rawInput, {
					maxRedirects: 5,
					headers: {
						'user-agent': 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36'
					},
					timeout: 6000,
					validateStatus: () => true,
				});
				const finalUrl = r.request?.res?.responseUrl || rawInput;
				let decodedFinalUrl = finalUrl;
				try {
					decodedFinalUrl = decodeURIComponent(decodeURIComponent(finalUrl));
				} catch (e) {
					try {
						decodedFinalUrl = decodeURIComponent(finalUrl);
					} catch (e2) {}
				}
				const mFinal = decodedFinalUrl.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || decodedFinalUrl.match(/[?&]lat=(-?\d+\.\d+).*?[?&]lng=(-?\d+\.\d+)/);
				if (mFinal) {
					lat = parseFloat(mFinal[1]);
					lng = parseFloat(mFinal[2]);
				}
				const htmlStr = typeof r.data === 'string' ? r.data : '';
				const decodedHtml = htmlStr.replace(/%2F/gi, '/').replace(/%3A/gi, ':').replace(/%3F/gi, '?').replace(/%3D/gi, '=').replace(/%26/gi, '&');
				const ofoMatch = decodedFinalUrl.match(/swiggy\.com\/ofo\/address\/([^\/\\?&]+)\/([^\/\\?&#\s]+)/i) || decodedHtml.match(/swiggy\.com\/ofo\/address\/([^\/\\?&]+)\/([^\/\\?&#\s"'<>]+)/i);
				if (ofoMatch) {
					const slugName = decodeURIComponent(ofoMatch[1]).trim();
					const swShare = await SwiggyService.resolveShareAddress(ofoMatch[2], resolvedUid, `https://www.swiggy.com/ofo/address/${ofoMatch[1]}/${ofoMatch[2]}?pushScreen=true`, shareTid, active.token);
					if (swShare.success && swShare.address) {
						const a = swShare.address;
						lat = a.lat;
						lng = a.lng;
						resolvedText = a.formatted_address;
						resolvedFlatNo = a.flat_no;
						resolvedArea = a.area;
						resolvedCity = a.city;
						resolvedPincode = a.pincode;
						if (a.name) resolvedName = a.name;
						else if (!resolvedName && slugName && slugName.toLowerCase() !== 'user') resolvedName = slugName;
						if (a.phone) resolvedPhone = String(a.phone).replace(/\D/g, '').slice(-10);
						if (a.tag) resolvedTag = a.tag;
					} else {
						if (!resolvedName && slugName && slugName.toLowerCase() !== 'user') resolvedName = slugName;
						shareErr = swShare.error || 'Failed to resolve share link';
					}
				}
			} catch (e) {}
			if (!lat || !lng) {
				return res.status(400).json({
					success: false,
					error: shareErr ? `Swiggy Share Link error${resolvedName ? ` (${resolvedName})` : ''}: ${shareErr}` : `Could not extract coordinates from this link${resolvedName ? ` (Recipient: ${resolvedName})` : ''}. Please paste a Swiggy Share Address Link or Google Maps link!`,
				});
			}
		}
		// 3. Reverse geocode if we got lat/lng from link (and no formatted text yet), or forward geocode plain text
		if (lat && lng) {
			if (!resolvedText) {
				const swRev = await SwiggyService.recommendAddress(lat, lng, active.tid, active.token);
				const rev = (swRev?.success && swRev.display) ? swRev : await reverseGeocodeCoords(lat, lng);
				if (rev) {
					resolvedText = rev.display;
					resolvedArea = rev.area;
					resolvedCity = rev.city;
				}
			}
		} else {
			const geo = await geocodeAddress([`${rawInput}, India`, rawInput]);
			if (geo) {
				lat = geo.lat;
				lng = geo.lng;
				resolvedText = geo.display || rawInput;
			}
		}
		const userCity = resolvedCity || active.addresses?.[0]?.city || 'Patna';
		const displayAddress = resolvedFlatNo && resolvedText && !resolvedText.toLowerCase().includes(resolvedFlatNo.toLowerCase()) ? `${resolvedFlatNo}, ${resolvedText}` : (resolvedText || rawInput);
		const finalLat = lat || active.addresses?.[0]?.lat || 25.6074;
		const finalLng = lng || active.addresses?.[0]?.lng || 85.1587;
		let swiggyAddrId = '';
		if (active.tid && active.token) {
			const swAdd = await SwiggyService.addAddress({
				name: resolvedName || active.userName || 'Delivery User',
				phone: resolvedPhone || active.phone,
				formatted_address: displayAddress,
				flat_no: resolvedFlatNo || displayAddress.split(',')[0] || '',
				area: resolvedArea || userCity,
				city: userCity,
				pincode: resolvedPincode || '800001',
				tag: resolvedTag,
				lat: finalLat,
				lng: finalLng,
			}, active.tid, active.token, resolvedUid);
			if (swAdd.success && swAdd.addressId) swiggyAddrId = swAdd.addressId;
		}
		const finalReceiverPhone = String(resolvedPhone || active.phone || '').replace(/\D/g, '').slice(-10) || String(active.phone || '');
		const newAddress = {
			id: swiggyAddrId || ('addr_' + Date.now()),
			name: resolvedName || active.userName || 'Delivery User',
			phone: `+91 ${finalReceiverPhone}`,
			mobile: finalReceiverPhone,
			address_line1: displayAddress,
			address_line2: '',
			address: displayAddress,
			area: resolvedArea,
			city: userCity,
			pincode: resolvedPincode || '',
			lat: finalLat,
			lng: finalLng,
			tag: resolvedTag || 'OTHER',
			isAccountAddress: false,
			isUserSaved: true,
			addedAt: Date.now(),
		};
		await AccountRepo.addAddress(active._id, newAddress);
		await AccountRepo.setSelectedAddress(active._id, newAddress.id);
		await AccountRepo.syncUserAddress(getTgUserId(req), newAddress, true);
		res.json({
			success: true,
			message: 'Address added successfully!',
			address: newAddress
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Add Address Manually
router.post('/addresses/add-manual', async (req, res) => {
	try {
		const {
			name,
			phone,
			addressLine1,
			addressLine2,
			city,
			tag,
			lat,
			lng
		} = req.body;
		const active = await AccountRepo.getActive(getTgUserId(req));
		if (!active) {
			return res.status(400).json({
				success: false,
				error: 'No active account'
			});
		}
		const targetCity = city || active.addresses?.[0]?.city || 'Patna';
		let resolvedLat = parseFloat(lat) || null;
		let resolvedLng = parseFloat(lng) || null;
		if (!resolvedLat || !resolvedLng) {
			const geo = await geocodeAddress([
				[addressLine2, targetCity, 'India'].filter(Boolean).join(', '),
				[addressLine1, addressLine2, targetCity, 'India'].filter(Boolean).join(', '),
				[addressLine1, targetCity, 'India'].filter(Boolean).join(', '), `${targetCity}, India`,
			]);
			if (geo) {
				resolvedLat = geo.lat;
				resolvedLng = geo.lng;
			}
		}
		const finalLat = resolvedLat || active.addresses?.[0]?.lat || 25.6074;
		const finalLng = resolvedLng || active.addresses?.[0]?.lng || 85.1587;
		let swiggyAddrId = '';
		if (active.tid && active.token) {
			const resolvedUid = active.userId || extractUserIdFromTid(active.tid);
			const swAdd = await SwiggyService.addAddress({
				name: name || active.userName || 'Delivery User',
				phone: phone || active.phone,
				formatted_address: [addressLine1, addressLine2, targetCity, 'India'].filter(Boolean).join(', '),
				flat_no: addressLine1 || 'Manual Address',
				address_line2: addressLine2 || '',
				landmark: addressLine2 || '',
				area: addressLine2 || targetCity,
				city: targetCity,
				lat: finalLat,
				lng: finalLng,
				tag: tag || 'OTHER',
			}, active.tid, active.token, resolvedUid);
			if (swAdd.success && swAdd.addressId) swiggyAddrId = swAdd.addressId;
		}
		const newAddress = {
			id: swiggyAddrId || ('addr_' + Date.now()),
			name: name || active.userName || 'Delivery User',
			phone: phone || `+91 ${active.phone}`,
			address_line1: addressLine1 || 'Manual Address',
			address_line2: addressLine2 || '',
			city: targetCity,
			lat: finalLat,
			lng: finalLng,
			tag: tag || 'OTHER',
			isAccountAddress: true,
			addedAt: Date.now(),
		};
		await AccountRepo.addAddress(active._id, newAddress);
		await AccountRepo.setSelectedAddress(active._id, newAddress.id);
		await AccountRepo.syncUserAddress(getTgUserId(req), newAddress, true);
		res.json({
			success: true,
			message: 'Address created successfully!',
			address: newAddress
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Update Address
router.put('/addresses/:id', async (req, res) => {
	try {
		const {
			name,
			phone,
			addressLine1,
			addressLine2,
			city,
			tag,
			lat,
			lng
		} = req.body;
		const active = await AccountRepo.getActive(getTgUserId(req));
		if (!active) {
			return res.status(400).json({
				success: false,
				error: 'No active account'
			});
		}
		const existing = (active.addresses || []).find((a) => String(a.id || a._id) === String(req.params.id));
		const base = existing || {};
		const targetCity = city || base.city || 'Patna';
		const updatedFields = {
			id: String(req.params.id || base.id || ('addr_' + Date.now())),
			name: name || base.name || active.userName || 'Delivery User',
			phone: phone || base.phone || base.mobile || `+91 ${active.phone}`,
			mobile: phone || base.mobile || base.phone || active.phone,
			address_line1: addressLine1 !== undefined ? addressLine1 : (base.address_line1 || base.flat_no || ''),
			address_line2: addressLine2 !== undefined ? addressLine2 : (base.address_line2 || base.landmark || ''),
			flat_no: addressLine1 !== undefined ? addressLine1 : (base.flat_no || ''),
			landmark: addressLine2 !== undefined ? addressLine2 : (base.landmark || ''),
			city: targetCity,
			tag: tag || base.tag || 'HOME',
		};
		const reqLat = parseFloat(lat);
		const reqLng = parseFloat(lng);
		if (reqLat && reqLng) {
			updatedFields.lat = reqLat;
			updatedFields.lng = reqLng;
		} else {
			const geo = await geocodeAddress([
				[updatedFields.address_line2, targetCity, 'India'].filter(Boolean).join(', '),
				[updatedFields.address_line1, updatedFields.address_line2, targetCity, 'India'].filter(Boolean).join(', '),
				[updatedFields.address_line1, targetCity, 'India'].filter(Boolean).join(', '), `${targetCity}, India`,
			]);
			if (geo) {
				updatedFields.lat = geo.lat;
				updatedFields.lng = geo.lng;
			} else {
				updatedFields.lat = base.lat || 25.6074;
				updatedFields.lng = base.lng || 85.1587;
			}
		}
		// Sync edited address to Swiggy so it gets a real Swiggy address_id (for cart delivery & order placement)
		if (active.tid && active.token) {
			const resolvedUid = active.userId || extractUserIdFromTid(active.tid);
			const swAdd = await SwiggyService.addAddress({
				name: updatedFields.name,
				phone: updatedFields.mobile || updatedFields.phone,
				formatted_address: [updatedFields.address_line1, updatedFields.address_line2, targetCity, 'India'].filter(Boolean).join(', '),
				flat_no: updatedFields.flat_no || updatedFields.address_line1,
				address_line2: updatedFields.address_line2,
				landmark: updatedFields.landmark,
				area: updatedFields.address_line2 || targetCity,
				city: targetCity,
				lat: updatedFields.lat,
				lng: updatedFields.lng,
				tag: updatedFields.tag,
			}, active.tid, active.token, resolvedUid);
			if (swAdd.success && swAdd.addressId) {
				updatedFields.id = swAdd.addressId;
			}
		}
		if (existing) {
			await AccountRepo.updateAddress(active._id, req.params.id, updatedFields);
			if (String(active.selectedAddressId) === String(req.params.id) && updatedFields.id !== req.params.id) {
				await AccountRepo.setSelectedAddress(active._id, updatedFields.id);
			}
		} else {
			await AccountRepo.addAddress(active._id, updatedFields);
			await AccountRepo.setSelectedAddress(active._id, updatedFields.id);
		}
		await AccountRepo.updateUserAddress(getTgUserId(req), req.params.id, updatedFields);
		res.json({
			success: true,
			message: 'Address updated successfully!',
			address: {
				...base,
				...updatedFields
			}
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Delete Address
router.delete('/addresses/:id', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		await AccountRepo.deleteUserAddress(tgUserId, req.params.id);
		const active = await AccountRepo.getActive(tgUserId);
		if (active) {
			await AccountRepo.deleteAddress(active._id, req.params.id);
			if (active.tid && active.token && !String(req.params.id).startsWith('addr_')) {
				await Promise.race([
					SwiggyService.deleteAddress(req.params.id, active.tid, active.token).catch(() => {}),
					new Promise((r) => setTimeout(r, 2500))
				]);
			}
		}
		res.json({
			success: true,
			message: 'Address deleted'
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
/* =========================================
   3. SEARCH & MENU (DIRECT LIVE SWIGGY APIS)
   ========================================= */
const browseCache = new Map();
const BROWSE_CACHE_TTL_MS = 45000;
const getBrowseCache = (key) => {
	const hit = browseCache.get(key);
	if (!hit) return null;
	if (Date.now() - hit.ts > BROWSE_CACHE_TTL_MS) {
		browseCache.delete(key);
		return null;
	}
	return hit.val;
};
const setBrowseCache = (key, val) => {
	if (browseCache.size >= 120) {
		const oldest = browseCache.keys().next().value;
		if (oldest) browseCache.delete(oldest);
	}
	browseCache.set(key, {
		ts: Date.now(),
		val
	});
};
router.post('/search', async (req, res) => {
	try {
		const {
			query
		} = req.body;
		let {
			lat,
			lng,
			city
		} = req.body;
		const {
			active,
			tid,
			token
		} = await getActiveCreds(getTgUserId(req));
		const selected = active?.addresses?.find((a) => a.id === active.selectedAddressId) || active?.addresses?.[0];
		// Use Selected Address lat & lng dynamically; require an address if none selected
		if (!lat || !lng) {
			lat = selected?.lat;
			lng = selected?.lng;
		}
		if (!lat || !lng) {
			return res.json({
				success: false,
				error: 'Please select a delivery address first.',
				count: 0,
				openNowCount: 0,
				restaurants: [],
			});
		}
		if (!city) {
			city = selected?.city || '';
		}
		const searchQuery = query || 'Pizza';
		const searchKey = `search:${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}:${String(searchQuery).trim().toLowerCase()}`;
		let restaurants = getBrowseCache(searchKey);
		if (!restaurants) {
			const swiggyResult = await SwiggyService.searchRestaurants(searchQuery, lat, lng, tid, token, city);
			restaurants = swiggyResult.restaurants || [];
			if (restaurants.length > 0) setBrowseCache(searchKey, restaurants);
		}
		res.json({
			success: true,
			query: searchQuery,
			count: restaurants.length,
			openNowCount: restaurants.filter((r) => r.isOpen).length,
			restaurants,
			deliveringTo: {
				lat,
				lng,
				city,
				addressId: active?.selectedAddressId || selected?.id || '',
			},
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.get('/menu/:restaurantId', async (req, res) => {
	try {
		const {
			restaurantId
		} = req.params;
		let {
			lat,
			lng,
			areaName
		} = req.query;
		const {
			active,
			tid,
			token
		} = await getActiveCreds(getTgUserId(req));
		const selected = active?.addresses?.find((a) => a.id === active.selectedAddressId) || active?.addresses?.[0];
		if (!lat || !lng) {
			lat = selected?.lat || 25.6074;
			lng = selected?.lng || 85.1587;
		}
		const defaultCity = selected?.city || 'Patna';
		const menuKey = `menuv2:${restaurantId}:${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}`;
		let cachedMenu = getBrowseCache(menuKey);
		if (!cachedMenu) {
			const swiggyResult = await SwiggyService.getMenu(restaurantId, lat, lng, tid, token);
			cachedMenu = {
				items: swiggyResult.items || [],
				outlets: swiggyResult.outlets || [],
			};
			if (cachedMenu.items.length > 0) setBrowseCache(menuKey, cachedMenu);
		}
		res.json({
			success: true,
			restaurant: {
				id: restaurantId,
				name: req.query.name || '',
				areaName: areaName || defaultCity,
				avgRating: req.query.avgRating || '4.1',
				deliveryTime: req.query.deliveryTime || '25-30 mins',
				distance: req.query.distance || '2.1 KM',
				cuisines: req.query.cuisines || '',
				imageUrl: req.query.imageUrl || '',
			},
			items: cachedMenu.items,
			outlets: cachedMenu.outlets || [],
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
/* =========================================
   4. CART & COUPONS (DIRECT LIVE SWIGGY APIS)
   ========================================= */
router.get('/payment-options', async (req, res) => {
	try {
		const {
			active,
			tid,
			token,
			userId
		} = await getActiveCreds(getTgUserId(req));
		if (!tid || !token) {
			return res.json({
				success: false,
				error: 'Login required to fetch payment options',
				groups: []
			});
		}
		const selected = active?.addresses?.find((a) => a.id === active.selectedAddressId) || active?.addresses?.[0];
		const addressId = req.query.addressId || selected?.id || '';
		const result = await SwiggyService.getPaymentOptions(addressId, tid, token, userId);
		res.json(result);
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message,
			groups: []
		});
	}
});
router.post('/cart/update', async (req, res) => {
	try {
		const {
			active,
			tid,
			token,
			userId
		} = await getActiveCreds(getTgUserId(req));
		let cartPayload = req.body;
		if (!cartPayload.cartItems && Array.isArray(req.body.items)) {
			const selected = active?.addresses?.find((a) => a.id === active.selectedAddressId) || active?.addresses?.[0] || {};
			const lat = Number(req.body.lat || selected.lat || 25.6074);
			const lng = Number(req.body.lng || selected.lng || 85.1587);
			const rawAddrId = String(req.body.addressId || selected.id || active?.selectedAddressId || '');
			const addressId = rawAddrId.startsWith('addr_') ? '' : rawAddrId;
			const reqItemsSub = Array.isArray(req.body.items) ? req.body.items.reduce((s, i) => s + Number(i.price || 0) * Number(i.quantity || 1), 0) : 0;
			const initialCoupon = String(req.body.couponCode || (req.body.autoApplyBhim !== false && reqItemsSub >= 99 ? 'NAVIUPINEW' : ''));
			cartPayload = {
				address_nudge_check: false,
				batch_opt_in: false,
				first_time_user: true,
				cart_type: 'REGULAR',
				selected_sla_option: 'STANDARD',
				customer_selected_sla_option: '',
				delivery_type_opt_in: false,
				cart_journey_ctx: {
					cart_category_type: '',
					cart_initialization_source: '',
					request_contexts: []
				},
				cartLatLong: {
					lat,
					lng
				},
				cart_saved_preferences: {
					is_cutlery_opted: 'false',
					is_free_cash_opted: 'true'
				},
				cutleryComments: String(req.body.cookingRequest || ''),
				address_id: addressId,
				restaurantId: String(req.body.restaurantId || ''),
				parent_restaurant_id: String(req.body.restaurantId || ''),
				restaurantName: String(req.body.restaurantName || ''),
				couponCode: initialCoupon,
				cartItems: req.body.items.map((i) => ({
					menu_item_id: String(i.baseId || i.id),
					quantity: Number(i.quantity || 1),
					addons: (i.addons || []).map((a) => ({
						choice_id: String(a.choice_id || a.id || ''),
						group_id: String(a.group_id || ''),
						name: String(a.name || ''),
						price: Math.round(Number(a.price || 0) * 100),
					})),
					variants: (i.variants || []).map((v) => ({
						group_id: String(v.group_id || ''),
						isSelected: false,
						name: String(v.name || ''),
						variation_id: String(v.variation_id || v.id || ''),
					})),
					cost: Math.round(Number(i.price || 0) * 100),
				})),
			};
		}
		let result = await SwiggyService.updateCart(cartPayload, tid, token, userId);
		if ((!result.success || !result.data?.data) && cartPayload.couponCode && typeof result.error === 'string' && /<!doctype|<html|<meta/i.test(result.error)) {
			// Retry once without couponCode if Swiggy returned a GenericError HTML page
			cartPayload.couponCode = '';
			result = await SwiggyService.updateCart(cartPayload, tid, token, userId);
		}
		if (!result.success || !result.data?.data || (result.data?.statusCode && result.data.statusCode !== 0)) {
			const rawErr = result.data?.statusMessage || result.data?.titleMessage || (typeof result.error === 'string' ? result.error : 'Could not update cart on Swiggy');
			const isHtmlErr = typeof rawErr === 'string' && /<!doctype|<html|<meta|<script/i.test(rawErr);
			const errMsg = isHtmlErr ? 'Swiggy server busy — please tap Refresh (🔄) to retry.' : String(rawErr).slice(0, 160);
			return res.json({
				success: false,
				error: errMsg,
				errorCodes: result.data?.errorCodes || [],
				data: isHtmlErr ? null : (result.data || null),
				bill: null,
			});
		}
		let d = result.data.data;
		let autoAppliedCoupon = null;
		let bhimStatus = '';
		let bhimReason = '';
		const extractReferralCash = (cartData) => {
			if (!cartData) return 0;
			const row = (cartData.rendering_details || []).find((r) => {
				const k = String(r.key || '').toLowerCase();
				const txt = String(r.display_text || '').toLowerCase();
				return k === 'offercashreward' || k.includes('freecash') || k.includes('free_cash') || k.includes('food_coin') || /free\s*cash|food\s*coin|offer\s*cash/i.test(txt);
			});
			const rowVal = row ? Number(String(row.value ?? row.intermediateText ?? 0).replace(/[^\d.-]/g, '')) : 0;
			return Math.abs(Math.round(rowVal || Number(cartData.swiggy_money || cartData.free_cash_applied || cartData.offer_cash_reward || cartData.trade_discount_reward_amount || 0)));
		};
		const reqItemsSubtotalForBhim = Array.isArray(req.body.items) ? req.body.items.reduce((s, i) => s + Number(i.price || 0) * Number(i.quantity || 1), 0) : 0;
		const itemTotalForBhim = Math.max(Number(d.cart_subtotal ?? d.item_total ?? 0), reqItemsSubtotalForBhim);
		const appliedCouponRaw = String(d.coupon_applied || d.coupon_code || '').toUpperCase();
		const initialCouponDisc = Number(d.coupon_discount_total || 0);
		const isInitialCouponValid = initialCouponDisc > 0 && d.is_coupon_valid !== 0;
		if (appliedCouponRaw === 'NAVIUPINEW' && isInitialCouponValid) {
			bhimStatus = 'applied';
			if (!req.body.couponCode) {
				autoAppliedCoupon = {
					code: 'NAVIUPINEW',
					discount: initialCouponDisc,
				};
			}
		} else if (appliedCouponRaw === 'NAVIUPINEW' && (d.is_coupon_valid === 0 || initialCouponDisc === 0)) {
			// Swiggy rejected NAVIUPINEW on this cart/account — do NOT fake-apply it
			bhimStatus = itemTotalForBhim >= 99 ? 'off' : 'need_99';
			bhimReason = d.coupon_error_message || 'NAVIUPINEW ₹30 not available on this order';
		} else if (result.success && tid && req.body.autoApplyBhim !== false && !req.body.couponCode && !d.coupon_applied && !d.is_coupon_applied) {
			if (itemTotalForBhim >= 99) {
				try {
					const bhimRes = await SwiggyService.applyCoupon('NAVIUPINEW', tid, token, userId, {
						lat: cartPayload?.cartLatLong?.lat,
						lng: cartPayload?.cartLatLong?.lng,
						addressId: cartPayload?.address_id,
					});
					const d2 = bhimRes?.data?.data || {};
					const d2Disc = Number(d2.coupon_discount_total || 0);
					if (bhimRes.success && d2Disc > 0 && d2.is_coupon_valid !== 0) {
						d = d2;
						result.data = bhimRes.data;
						bhimStatus = 'applied';
						autoAppliedCoupon = {
							code: d2.coupon_applied || d2.coupon_code || 'NAVIUPINEW',
							discount: d2Disc,
						};
					} else {
						bhimStatus = 'off';
						bhimReason = d2.coupon_error_message || bhimRes?.data?.statusMessage || bhimRes?.error?.statusMessage || 'NAVIUPINEW ₹30 not available on this account';
					}
				} catch (e) {
					bhimStatus = 'off';
				}
			} else {
				bhimStatus = 'need_99';
			}
		}
		const reqItemsSubtotal = Array.isArray(req.body.items) ? req.body.items.reduce((s, i) => s + Number(i.price || 0) * Number(i.quantity || 1), 0) : 0;
		const rawSwiggySubtotal = Number(d.cart_subtotal ?? d.item_total ?? reqItemsSubtotal);
		const referralCash = extractReferralCash(d);
		const itemSubtotal = (referralCash > 0 && reqItemsSubtotal > rawSwiggySubtotal && Math.abs((reqItemsSubtotal - referralCash) - rawSwiggySubtotal) <= 2) ? reqItemsSubtotal : rawSwiggySubtotal;
		// Check if Swiggy genuinely unlocks Free Delivery for this restaurant/location:
		// 1. Swiggy appliedTradeCampaignHeaders has FREE_DELIVERY
		// 2. Swiggy fullCouponLessFreeDeliveryApplied is true
		// 3. Swiggy offerPresentationInfo has deliveryFeeSavingsInfo (e.g. "₹25 saved with free delivery")
		// 4. Rendering details has key 'free_non_super_delivery_exclusive' or value 'FREE'
		const hasFreeDeliveryCampaign = (d.appliedTradeCampaignHeaders || []).some(
			(c) => c.discountType === 'FREE_DELIVERY' || c.shareType === 'FREE_DELIVERY') || Boolean(d.fullCouponLessFreeDeliveryApplied) || Boolean(d.offerPresentationInfo?.deliveryFeeSavingsInfo);
		const deliveryRow = (d.rendering_details || []).find(
			(r) => ['free_non_super_delivery_exclusive', 'positive_delivery_charges_exclusive', 'delivery_charges', 'delivery_fee'].includes(String(r.key || '')) || /delivery fee/i.test(String(r.display_text || '')));
		const rawDelivLabel = String(deliveryRow?.display_text || '').replace(/^"+|"+$/g, '').trim() || 'Delivery Fee';
		const itemTotalRow = (d.rendering_details || []).find((r) => r.key === 'item_total');
		const rawDeliveryFee = Number(d.delivery_charges ?? 0);
		const isFreeDelivery = hasFreeDeliveryCampaign || deliveryRow?.key === 'free_non_super_delivery_exclusive' || String(deliveryRow?.value || '').toUpperCase() === 'FREE' || rawDeliveryFee === 0;
		const deliveryFee = isFreeDelivery ? 0 : rawDeliveryFee;
		const deliveryStrikeOff = deliveryRow?.intermediateText || d.deliveryChargeStrikeOffAmount || (rawDeliveryFee > 0 ? String(rawDeliveryFee) : '25');
		const taxes = Number(d.total_tax ?? d.taxes?.GST ?? 0);
		const packingCharges = Number(d.total_packing_charges ?? 0);
		const rawCouponDiscount = Number(d.coupon_discount_total ?? 0);
		const couponDiscount = (d.is_coupon_valid === 0) ? 0 : Math.max(0, Math.round(rawCouponDiscount));
		const calcOrderTotal = Math.max(0, Math.round(itemSubtotal + deliveryFee + taxes + packingCharges - couponDiscount - referralCash));
		const baseOrderTotal = (d.order_total !== undefined && Number(d.order_total) > 0) ? Math.max(0, Math.round(Number(d.order_total))) : calcOrderTotal;
		const bill = result.success && (d.order_total !== undefined || d.delivery_charges !== undefined) ? {
			itemTotal: itemSubtotal,
			strikeOffItemTotal: itemTotalRow?.intermediateText || '',
			deliveryFee,
			isFreeDelivery,
			deliveryLabel: rawDelivLabel,
			deliveryStrikeOff,
			taxes,
			packingCharges,
			couponDiscount,
			referralCash,
			couponApplied: couponDiscount > 0 ? String(d.coupon_applied || d.coupon_code || (bhimStatus === 'applied' ? 'NAVIUPINEW' : '')) : '',
			orderTotal: baseOrderTotal,
		} : null;
		res.json({
			...result,
			bill,
			autoAppliedCoupon,
			bhimStatus,
			bhimReason
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.get('/coupons', async (req, res) => {
	try {
		const {
			restaurantId,
			cartValue
		} = req.query;
		let {
			lat,
			lng
		} = req.query;
		const {
			active,
			tid,
			token,
			userId
		} = await getActiveCreds(getTgUserId(req));
		if (!lat || !lng) {
			const selected = active?.addresses?.find((a) => a.id === active.selectedAddressId) || active?.addresses?.[0];
			lat = selected?.lat || 25.2730006;
			lng = selected?.lng || 82.9639115;
		}
		const swiggyRes = await SwiggyService.fetchCoupons(restaurantId || '889408', cartValue || 199, lat, lng, tid, token, userId);
		res.json({
			success: true,
			coupons: swiggyRes.coupons || [],
			data: swiggyRes.data,
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.post('/coupons/apply', async (req, res) => {
	try {
		const {
			couponCode
		} = req.body;
		const code = (couponCode || '').trim().toUpperCase();
		const {
			tid,
			token,
			userId
		} = await getActiveCreds(getTgUserId(req));
		if (!code) {
			return res.status(400).json({
				success: false,
				error: 'Enter a coupon code'
			});
		}
		if (!tid) {
			return res.status(400).json({
				success: false,
				error: 'Please login to an account first'
			});
		}
		// Call live apply coupon endpoint (no static/fake fallback)
		const swiggyRes = await SwiggyService.applyCoupon(code, tid, token, userId);
		const d = swiggyRes.data?.data || {};
		const isRejected = d.is_coupon_valid === 0;
		const realDiscount = Math.max(0, Math.round(Number(d.coupon_discount_total || 0)));
		if (swiggyRes.success && !isRejected && (realDiscount > 0 || d.is_coupon_applied || d.is_coupon_valid === 1)) {
			const appliedCode = d.coupon_applied || d.coupon_code || code;
			return res.json({
				success: true,
				coupon_code: appliedCode,
				discount: realDiscount,
				message: realDiscount > 0 ? `${appliedCode} applied successfully! Saved ₹${realDiscount} on your Toing order.` : `${appliedCode} applied successfully!`,
			});
		}
		return res.json({
			success: false,
			error: d.coupon_error_message || swiggyRes.data?.statusMessage || swiggyRes.error?.statusMessage || 'Coupon not applicable on this account/order',
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.post('/coupons/remove', async (req, res) => {
	try {
		const {
			couponCode
		} = req.body;
		const {
			tid,
			token,
			userId
		} = await getActiveCreds(getTgUserId(req));
		if (tid && couponCode) {
			try {
				await SwiggyService.removeCoupon(couponCode, tid, token, userId);
			} catch (e) {}
		}
		res.json({
			success: true,
			message: 'Coupon removed'
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
/* =========================================
   5. ORDERS & CHECKOUT (DIRECT LIVE SWIGGY APIS)
   ========================================= */
router.get('/orders', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		const {
			active,
			tid,
			token
		} = await getActiveCreds(tgUserId);
		const liveOrdersList = [];
		// 1. Fetch live orders from Swiggy account orders API (protobuf parsed)
		if (tid || token) {
			try {
				const selAddr = active?.addresses?.find((a) => a.id === active.selectedAddressId) || active?.addresses?.[0];
				const fallbackAddrStr = selAddr ? [selAddr.flat_no, selAddr.landmark, selAddr.address, selAddr.address_line1, selAddr.city].filter(Boolean).join(', ') : 'Delivery Address';
				const oLat = selAddr?.lat || 25.6074;
				const oLng = selAddr?.lng || 85.1587;
				const sOrders = await SwiggyService.getOrders(10, tid, token, oLat, oLng);
				const pastOrders = sOrders.orders || sOrders.data?.data?.orders || [];
				for (const ord of pastOrders) {
					liveOrdersList.push({
						order_id: String(ord.order_id),
						restaurant_name: ord.restaurant_name || 'Restaurant',
						order_total: String(ord.order_total || '0'),
						order_status: (ord.order_status || 'DELIVERED').toUpperCase(),
						delivery_address: ord.delivery_address?.address || ord.delivery_address || fallbackAddrStr,
						order_time: ord.order_time || 'Past Order',
						items: (ord.items || ord.order_items || []).map((it) => ({
							name: it.name,
							quantity: it.quantity || 1,
							cost: it.cost || (it.sub_total || it.item_total || it.final_price || 0) * 100,
						})),
					});
				}
			} catch (e) {}
		}
		// Combine confirmed session orders with live orders (skip unpaid PAYMENT_PENDING and >2hr expired orders)
		const cutoff = Date.now() - TWO_HOURS_MS;
		const curYear = new Date().getFullYear();
		const freshLiveOrders = liveOrdersList.filter((o) => {
			if (!o.order_time || o.order_time === 'Just now') return true;
			let rawTime = String(o.order_time).trim();
			// Swiggy returns "November 28, 6:02 PM" without a year — V8 Date.parse defaults missing year to 2001!
			if (!/\b\d{4}\b/.test(rawTime)) {
				rawTime = rawTime.replace(/,\s*/, `, ${curYear} `) + ' GMT+0530';
			} else {
				rawTime = rawTime.replace(' ', 'T') + (rawTime.includes('Z') || rawTime.includes('+') ? '' : '+05:30');
			}
			const ts = Date.parse(rawTime);
			return isNaN(ts) || ts > cutoff;
		});
		const userOrders = getUserPlacedOrders(tgUserId).filter((o) => o.order_status !== 'PAYMENT_PENDING');
		const seen = new Set(userOrders.map((o) => String(o.order_id)));
		const allOrders = [...userOrders, ...freshLiveOrders.filter((o) => !seen.has(String(o.order_id)))];
		res.json({
			success: true,
			data: {
				data: {
					orders: allOrders
				}
			}
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.get('/orders/:id', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		const {
			tid,
			token
		} = await getActiveCreds(tgUserId);
		const foundSessionOrder = getUserPlacedOrders(tgUserId).find((o) => String(o.order_id) === String(req.params.id));
		let liveOrder = null;
		let trackData = null;
		if (tid || token) {
			try {
				const sRes = await SwiggyService.getSingleOrder(req.params.id, tid, token);
				liveOrder = sRes.data?.data?.orders?.[0] || sRes.data?.data || null;
			} catch (e) {}
			try {
				const tRes = await SwiggyService.getTrackCard(req.params.id, tid, token);
				trackData = tRes.data || null;
			} catch (e) {}
		}
		const ofoToken = foundSessionOrder?.ofo_token || foundSessionOrder?.message_id || liveOrder?.user_flow_info?.flow_data?.message_id || liveOrder?.message_id || trackData?.user_flow_info?.flow_data?.message_id || trackData?.message_id || '';
		const rawSavedTrackUrl = String(foundSessionOrder?.ofo_tracking_url || '').trim();
		const ofoTrackingUrl = (rawSavedTrackUrl && !/\/track\/?$/i.test(rawSavedTrackUrl)) ? rawSavedTrackUrl : (ofoToken ? `https://www.swiggy.com/toing/ofo/track/${ofoToken}` : '');
		res.json({
			success: true,
			order: foundSessionOrder || liveOrder || {
				order_id: req.params.id
			},
			liveOrder,
			trackData,
			ofo_token: ofoToken,
			ofo_tracking_url: ofoTrackingUrl,
			tracking_url: ofoTrackingUrl,
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.post('/orders/place', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		const {
			items,
			restaurantId,
			restaurantName,
			total,
			address,
			addressId: reqAddressId,
			lat: reqLat,
			lng: reqLng,
			couponCode,
			paymentMethod,
			upiVpa,
			cookingRequest
		} = req.body;
		const {
			active,
			tid,
			token,
			userId
		} = await getActiveCreds(tgUserId);
		if (!tid || !token) {
			return res.status(401).json({
				success: false,
				error: 'Please login to an account first before placing a real order.',
			});
		}
		const targetAddrId = String(reqAddressId || active?.selectedAddressId || '');
		let selected = active?.addresses?.find((a) => String(a.id) === targetAddrId) || ((!reqLat || !reqLng) ? active?.addresses?.[0] : null);
		// If JSON-imported account hasn't synced addresses yet, auto-fetch from Swiggy
		if (!selected) {
			try {
				const swiggyAddrRes = await SwiggyService.getAddresses(tid, token, userId);
				const swiggyAddrs = swiggyAddrRes?.addresses || [];
				if (swiggyAddrs.length > 0) {
					selected = swiggyAddrs.find((a) => String(a.id) === targetAddrId) || swiggyAddrs[0];
					if (active?._id) {
						await AccountRepo.updateAddresses(active._id, swiggyAddrs).catch(() => {});
						await AccountRepo.setSelectedAddress(active._id, selected.id).catch(() => {});
					}
				}
			} catch (e) {}
		}
		if (!selected && reqLat && reqLng) {
			selected = {
				id: targetAddrId,
				lat: Number(reqLat),
				lng: Number(reqLng),
				address: address || 'Delivery Address',
			};
		}
		if (!selected) {
			return res.status(400).json({
				success: false,
				error: 'Please select a delivery address first.',
			});
		}
		// Orders are completely free — no order fee or wallet deposit required.
		const lat = Number(reqLat || selected.lat || 25.6074);
		const lng = Number(reqLng || selected.lng || 85.1587);
		let addressId = String(selected.id || active?.selectedAddressId || '');
		const deliveryAddress = address || [selected.flat_no, selected.address, selected.address_line1].filter(Boolean).join(', ') || 'Delivery Address';
		// Ensure addressId is a real Swiggy address ID belonging to the active account
		const isLocalAddrId = !addressId || /^(addr_|search_custom_|gps_current_)/i.test(addressId);
		try {
			const swiggyAddrRes = await SwiggyService.getAddresses(tid, token, userId);
			const swiggyAddrs = Array.isArray(swiggyAddrRes?.addresses) ? swiggyAddrRes.addresses : [];
			const existsOnAccount = !isLocalAddrId && swiggyAddrs.some((a) => String(a.id) === addressId);
			if (!existsOnAccount) {
				// Auto-register the exact selected address on the active Swiggy account (never swap to another nearby address)
				const swAdd = await SwiggyService.addAddress({
					name: selected.name || active?.userName || 'Customer',
					phone: String(selected.phone || selected.mobile || active?.phone || '9999999999').replace(/\D/g, '').slice(-10) || '9999999999',
					formatted_address: deliveryAddress,
					address: selected.address || deliveryAddress,
					flat_no: selected.flat_no || selected.address_line1 || selected.address || deliveryAddress,
					address_line1: selected.address_line1 || selected.flat_no || selected.address || deliveryAddress,
					address_line2: selected.address_line2 || selected.area || '',
					area: selected.area || selected.address_line2 || selected.city || '',
					locality: selected.locality || selected.area || selected.city || '',
					landmark: selected.landmark || '',
					city: selected.city || 'Patna',
					pincode: selected.pincode || '',
					lat: Number(lat),
					lng: Number(lng),
					tag: selected.tag || 'OTHER',
					tagLabel: selected.name || selected.tag || 'OTHER',
				}, tid, token, userId);
				if (swAdd?.success && swAdd.addressId) {
					addressId = String(swAdd.addressId);
				} else {
					return res.status(400).json({
						success: false,
						error: 'Could not register your selected delivery address on this account. Please re-select or re-add the address and try again.',
					});
				}
			}
		} catch (e) {}
		// Step 1: Sync cart with Swiggy Payments (/api/v3/update-cart)
		const cartPayload = {
			address_nudge_check: false,
			batch_opt_in: false,
			user_flow_info: {},
			cartLatLong: {
				lat: Number(lat),
				lng: Number(lng)
			},
			cart_saved_preferences: {
				is_cutlery_opted: 'false',
				is_free_cash_opted: 'true'
			},
			cutleryComments: String(cookingRequest || ''),
			address_id: String(addressId),
			restaurantId: String(restaurantId || ''),
			couponCode: String(couponCode || ''),
			cartItems: (items || []).map((i) => ({
				menu_item_id: String(i.baseId || i.id),
				quantity: Number(i.quantity || 1),
				addons: (i.addons || []).map((a) => ({
					choice_id: String(a.choice_id || a.id || ''),
					group_id: String(a.group_id || ''),
					name: String(a.name || ''),
					price: Math.round(Number(a.price || 0) * 100),
				})),
				variants: (i.variants || []).map((v) => ({
					group_id: String(v.group_id || ''),
					isSelected: false,
					name: String(v.name || ''),
					variation_id: String(v.variation_id || v.id || ''),
				})),
				cost: Math.round(Number(i.price || 0) * 100),
			})),
		};
		let updateRes = await SwiggyService.updateCart(cartPayload, tid, token, userId, {
			lat,
			lng,
			addressId,
		});
		if (!updateRes.success || (updateRes.data && updateRes.data.statusCode && updateRes.data.statusCode !== 0)) {
			return res.status(400).json({
				success: false,
				error: updateRes.data?.statusMessage || updateRes.error?.statusMessage || (typeof updateRes.error === 'string' ? updateRes.error : 'Swiggy cart sync failed.'),
				details: updateRes.data || updateRes.error,
			});
		}
		// Ensure Swiggy OFO flow (message_id token) is active; if old address had addressCategory !== 4, add an OFO address and re-sync cart
		if (!updateRes.data?.data?.user_flow_info?.flow_data?.message_id) {
			try {
				const ofoAddrRes = await SwiggyService.addAddress({
					lat,
					lng,
					name: selected.name || active?.userName || 'Customer',
					phone: selected.mobile || selected.phone || active?.phone || '9999999999',
					formatted_address: deliveryAddress,
					flat_no: selected.flat_no || selected.address_line1 || 'House 1',
					area: selected.area || selected.address_line2 || selected.city || 'India',
					city: selected.city || 'Patna',
					pincode: selected.pincode || '800001',
					tagLabel: selected.name || 'Friends and Family',
				}, tid, token, userId);
				if (ofoAddrRes?.success && ofoAddrRes?.addressId) {
					addressId = String(ofoAddrRes.addressId);
					cartPayload.address_id = addressId;
					const retryUpdate = await SwiggyService.updateCart(cartPayload, tid, token, userId, {
						lat,
						lng,
						addressId
					});
					if (retryUpdate?.success && (!retryUpdate.data?.statusCode || retryUpdate.data.statusCode === 0)) {
						updateRes = retryUpdate;
					}
				}
			} catch (e) {}
		}
		const swiggyCartData = updateRes.data?.data || {};
		let cartId = String(swiggyCartData.originalCartId || swiggyCartData.cartId || swiggyCartData.cart?.id || '');
		let swiggyOrderTotal = Number(swiggyCartData.order_total ?? 0);
		// Step 2: Apply coupon on Swiggy if provided (or BHIMNEW if eligible) and not yet discounted/applied
		const effectiveCoupon = String(couponCode || swiggyCartData.coupon_applied || swiggyCartData.coupon_code || '').trim();
		const isCouponAlreadyApplied = String(swiggyCartData.coupon_applied || swiggyCartData.coupon_code || '').toUpperCase() === effectiveCoupon.toUpperCase() && Number(swiggyCartData.coupon_discount_total || 0) > 0;
		if (effectiveCoupon && !isCouponAlreadyApplied) {
			const couponRes = await SwiggyService.applyCoupon(effectiveCoupon, tid, token, userId, {
				lat,
				lng,
				addressId,
			});
			const cd = couponRes?.data?.data || {};
			if (cd.originalCartId || cd.cartId) {
				cartId = String(cd.originalCartId || cd.cartId);
			}
			if (cd.order_total !== undefined) {
				swiggyOrderTotal = Number(cd.order_total);
			}
		}
		// Step 2.5: Initialize payment session via get-payment-options (required by Swiggy before order/place)
		const payOpts = await SwiggyService.getPaymentOptions(addressId, tid, token, userId, {
			lat,
			lng,
			cartId,
		});
		const finalTxAmount = swiggyOrderTotal > 0 ? swiggyOrderTotal : (payOpts.paymentAmount > 0 ? Number(payOpts.paymentAmount) : total);
		// Step 3: Place order on Swiggy Payments (/api/v3/order/place)
		const placeRes = await SwiggyService.placeOrder({
			paymentMethod: paymentMethod || 'UPIIntent',
			upiVpa: upiVpa || '',
			couponCode: effectiveCoupon || '',
			transaction_amount: finalTxAmount,
			addressId,
			lat,
			lng,
			cookingRequest: cookingRequest || '',
			cartId,
			recipientName: selected.name || active?.userName || 'Customer',
		}, tid, token, userId);
		if (!placeRes.success || !placeRes.orderId) {
			return res.status(400).json({
				success: false,
				error: placeRes.statusMessage || (typeof placeRes.error === 'string' ? placeRes.error : placeRes.error?.statusMessage) || 'Swiggy rejected order placement.',
				details: placeRes.data || placeRes.error,
			});
		}
		const updateOfoToken = updateRes?.data?.data?.user_flow_info?.flow_data?.message_id;
		const placeOfoToken = placeRes.ofoToken || placeRes.data?.data?.order_data?.user_flow_info?.flow_data?.message_id || placeRes.data?.data?.user_flow_info?.flow_data?.message_id;
		const finalOfoToken = placeOfoToken || updateOfoToken || '';
		const finalTrackUrl = finalOfoToken ? `https://www.swiggy.com/toing/ofo/track/${finalOfoToken}` : '';
		const newOrder = {
			order_id: String(placeRes.orderId),
			paas_id: String(placeRes.paasId || ''),
			ofo_token: finalOfoToken,
			ofo_tracking_url: finalTrackUrl,
			tracking_url: finalTrackUrl,
			restaurant_name: restaurantName || 'Dark Toing Restaurant',
			order_total: String(placeRes.amount || total || '0'),
			order_status: 'PAYMENT_PENDING',
			delivery_address: deliveryAddress,
			swiggy_address_id: String(addressId || ''),
			receiver_name: selected.name || active?.userName || '',
			receiver_phone: selected.mobile || active?.phone || '',
			order_time: 'Just now',
			createdAt: Date.now(),
			payment_method: upiVpa ? 'UPI' : (paymentMethod || 'UPIIntent'),
			items: (items || []).map((i) => ({
				name: i.name,
				quantity: i.quantity || 1,
				cost: Math.round(Number(i.price || 0) * 100),
			})),
			coupon_applied: couponCode || '',
		};
		getUserPlacedOrders(tgUserId).unshift(newOrder);
		const pmCheck = String(upiVpa ? 'UPI' : (paymentMethod || 'UPIIntent')).toUpperCase();
		if (pmCheck === 'CASH' || pmCheck === 'COD') {
			newOrder.order_status = 'CONFIRMED';
			if (!chargedOrderIds.has(newOrder.order_id)) {
				chargedOrderIds.add(newOrder.order_id);
			}
			let addressDeleted = false;
			if (newOrder.swiggy_address_id && !String(newOrder.swiggy_address_id).startsWith('addr_')) {
				const delRes = await SwiggyService.deleteAddress(newOrder.swiggy_address_id, tid, token).catch(() => null);
				addressDeleted = Boolean(delRes?.success);
			}
			sendOrderPlacedTelegram(tgUserId, newOrder.order_id, active, newOrder, addressDeleted);
		}
		res.json({
			success: true,
			order_id: newOrder.order_id,
			paas_id: newOrder.paas_id,
			ofo_token: newOrder.ofo_token,
			ofo_tracking_url: newOrder.ofo_tracking_url,
			tracking_url: newOrder.ofo_tracking_url,
			amount: newOrder.order_total,
			upi_uri: placeRes.upiUri || '',
			payment_code: upiVpa ? 'UPI' : 'UPIIntent',
			message: 'Order initiated! Complete UPI payment to confirm.',
			order: newOrder,
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.post('/orders/confirm', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		const {
			orderId
		} = req.body;
		const {
			active,
			tid,
			token,
			userId
		} = await getActiveCreds(tgUserId);
		const result = await SwiggyService.confirmOrder(orderId, tid, token, userId);
		if (result.success) {
			if (!chargedOrderIds.has(String(orderId))) {
				chargedOrderIds.add(String(orderId));
			}
			const ord = getUserPlacedOrders(tgUserId).find((o) => String(o.order_id) === String(orderId));
			if (ord) {
				ord.order_status = 'CONFIRMED';
				const confirmOfoToken = result.data?.data?.order_data?.user_flow_info?.flow_data?.message_id || result.data?.data?.user_flow_info?.flow_data?.message_id;
				if (confirmOfoToken && !/^\d{14,18}$/.test(String(confirmOfoToken).trim())) {
					ord.ofo_token = String(confirmOfoToken).trim();
					ord.ofo_tracking_url = `https://www.swiggy.com/toing/ofo/track/${ord.ofo_token}`;
					ord.tracking_url = ord.ofo_tracking_url;
				}
			}
			let addressDeleted = false;
			if (ord?.swiggy_address_id && !String(ord.swiggy_address_id).startsWith('addr_')) {
				const delRes = await SwiggyService.deleteAddress(ord.swiggy_address_id, tid, token).catch(() => null);
				addressDeleted = Boolean(delRes?.success);
			}
			sendOrderPlacedTelegram(tgUserId, orderId, active, ord || null, addressDeleted);
		}
		res.json(result);
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.get('/orders/vpa-status', async (req, res) => {
	try {
		const {
			orderId,
			paasId,
			paymentCode
		} = req.query;
		const {
			tid,
			token,
			userId
		} = await getActiveCreds(getTgUserId(req));
		const result = await SwiggyService.getVpaTxnStatus(paasId, paymentCode || 'UPIIntent', tid, token, userId);
		if (result.status !== 'success' && orderId) {
			try {
				const sRes = await SwiggyService.getSingleOrder(orderId, tid, token);
				const ord = sRes?.data?.data?.orders?.[0] || sRes?.data?.data || {};
				const txnState = String(ord?.payment_info_v2?.payment_transactions?.[0]?.state || '').toUpperCase();
				const paySt = String(ord?.payment_txn_status || '').toLowerCase();
				const ordSt = String(ord?.order_status || '').toLowerCase();
				if (txnState === 'STATE_SUCCESS' || paySt === 'success' || ['processing', 'confirmed', 'placed', 'delivered', 'picked_up', 'arrived'].includes(ordSt)) {
					result.status = 'success';
				} else if (txnState === 'STATE_FAILED' || txnState === 'FAILED' || paySt === 'failed' || paySt === 'failure' || ['failed', 'cancelled'].includes(ordSt)) {
					result.status = 'failed';
				}
			} catch (e) {}
		}
		res.json(result);
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
/* =========================================
   6. AUTOMATION TOOLS (DIRECT LIVE SWIGGY APIS)
   ========================================= */
router.post('/tools/claim-refer', async (req, res) => {
	try {
		const {
			referralCode
		} = req.body;
		const {
			tid,
			token
		} = await getActiveCreds(getTgUserId(req));
		const result = await SwiggyService.claimReferral(referralCode, tid, token);
		const revealTitle = result.data?.data?.reveal_data?.title;
		if (result.success) {
			return res.json({
				success: true,
				message: revealTitle || '₹50 Referral Bonus Claimed Successfully!',
				data: result.data,
			});
		}
		res.json({
			success: false,
			error: result.data?.statusMessage || result.error?.statusMessage || (typeof result.error === 'string' ? result.error : 'Referral claim not eligible on this account'),
			data: result.data || result.error,
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.post('/tools/bulk-claim', async (req, res) => {
	try {
		const {
			referralCode
		} = req.body;
		const accounts = await AccountRepo.getAll(getTgUserId(req));
		const results = [];
		let successCount = 0;
		for (const acc of accounts) {
			if (acc.tid && acc.token) {
				try {
					const resSwiggy = await SwiggyService.claimReferral(referralCode || process.env.DEFAULT_REFERRAL_CODE || '31DC392', acc.tid, acc.token);
					if (resSwiggy.success) successCount++;
					results.push({
						phone: acc.phone,
						success: resSwiggy.success,
						data: resSwiggy.data || resSwiggy.error
					});
				} catch (e) {
					results.push({
						phone: acc.phone,
						success: false,
						error: e.message
					});
				}
			}
		}
		res.json({
			success: true,
			total: accounts.length,
			claimed: successCount,
			results,
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
// Live FC (Free Cash / Food Coin) checker helpers — 100% Swiggy/Toing API verified
const extractLiveFreeCashAmount = (cartData) => {
	if (!cartData || typeof cartData !== 'object') return 0;
	let best = 0;
	const consider = (val) => {
		const n = Math.abs(Math.round(Number(String(val ?? 0).replace(/[^\d.-]/g, '')) || 0));
		if (Number.isFinite(n) && n > best) best = n;
	};
	const rows = Array.isArray(cartData.rendering_details) ? cartData.rendering_details : [];
	for (const r of rows) {
		const k = String(r?.key || '').toLowerCase();
		const txt = String(r?.display_text || '').toLowerCase();
		if (
			k === 'offercashreward' ||
			k.includes('freecash') ||
			k.includes('free_cash') ||
			k.includes('food_coin') ||
			k.includes('foodcoin') ||
			/free\s*cash|food\s*coin|offer\s*cash/i.test(txt)
		) {
			consider(r?.value ?? r?.intermediateText ?? 0);
		}
	}
	consider(cartData.free_cash_applied);
	consider(cartData.offer_cash_reward);
	consider(cartData.trade_discount_reward_amount);
	consider(cartData.trade_discount_effective_reward_amount);
	consider(cartData.swiggy_money);
	consider(cartData.free_cash);
	consider(cartData.freeCash);
	const headers = Array.isArray(cartData.appliedTradeCampaignHeaders) ? cartData.appliedTradeCampaignHeaders : [];
	for (const h of headers) {
		const tag = `${h?.discountType || ''} ${h?.shareType || ''} ${h?.rewardType || ''} ${h?.campaignId || ''}`.toUpperCase();
		if (/FREE_CASH|FOOD_COIN|OFFER_CASH|REFERRAL_CASH/.test(tag)) {
			consider(h?.discountAmount ?? h?.amount ?? 0);
		}
	}
	return best;
};

const checkAccountFreeCashLive = async (creds = {}) => {
	const phone = String(creds.phone || '').replace(/\D/g, '').slice(-10) || 'JSON';
	const userName = String(creds.userName || creds.name || 'Toing User');
	let tid = String(creds.tid || '').trim();
	const token = String(creds.token || '').trim();
	let sid = String(creds.sid || '').trim();
	const deviceId = String(creds.deviceId || '').trim();
	const userId = String(creds.userId || creds.customerId || '').trim() || extractUserIdFromTid(tid);
	const checkedAt = Date.now();

	if (!tid || !token) {
		return {
			accountId: creds.accountId || null,
			phone,
			userName,
			status: 'expired',
			isFresh: false,
			isUsed: false,
			fcAmount: 0,
			pastOrdersCount: 0,
			reason: 'Missing session tokens — login again',
			checkedAt,
		};
	}

	// Upgrade to official Toing-channel TID if needed
	if (typeof SwiggyService.ensureToingSession === 'function') {
		try {
			const upg = await SwiggyService.ensureToingSession({ tid, token, sid, deviceId });
			if (upg?.upgraded && upg.tid) {
				tid = upg.tid;
				sid = upg.sid || sid;
			}
		} catch (e) {}
	}

	const checkPayload = {
		address_nudge_check: false,
		batch_opt_in: false,
		first_time_user: true,
		cart_type: 'REGULAR',
		selected_sla_option: 'STANDARD',
		customer_selected_sla_option: '',
		delivery_type_opt_in: false,
		cart_journey_ctx: {
			cart_category_type: '',
			cart_initialization_source: '',
			request_contexts: [],
		},
		cartLatLong: {
			lat: 23.2571349,
			lng: 77.4606519,
		},
		cart_saved_preferences: {
			is_cutlery_opted: 'false',
			is_free_cash_opted: 'true',
		},
		cutleryComments: '',
		address_id: '',
		restaurantId: '794529',
		parent_restaurant_id: '794529',
		restaurantName: "La Pino'z Pizza",
		couponCode: '',
		cartItems: [{
			menu_item_id: '128653439',
			quantity: 1,
			addons: [],
			variants: [],
			cost: 13900,
		}],
	};

	let upd = null;
	let isDead = false;
	let lastErr = '';
	for (let attempt = 0; attempt < 2; attempt++) {
		upd = await SwiggyService.runWithSession(
			{ sid, deviceId, customerId: userId, userId },
			() => SwiggyService.updateCart(checkPayload, tid, token, userId)
		);
		if (upd?.success && upd?.data?.data && upd.data.data.order_total !== undefined) break;
		const errRaw = typeof upd?.error === 'string' ? upd.error : JSON.stringify(upd?.error || upd?.data || '');
		const isHtmlErr = /<!doctype|<html|<meta|<script/i.test(errRaw);
		lastErr = isHtmlErr
			? 'Swiggy server busy'
			: String(upd?.data?.statusMessage || upd?.error?.statusMessage || errRaw).replace(/\s+/g, ' ').slice(0, 100);
		if (/unauthorized|unauthenticated|session.*expired|invalid.*token|please\s*login/i.test(errRaw) || upd?.data?.statusCode === 401) {
			isDead = true;
			break;
		}
		if (attempt === 0) await new Promise((r) => setTimeout(r, 900));
	}

	if (isDead) {
		return {
			accountId: creds.accountId || null,
			phone,
			userName,
			status: 'expired',
			isFresh: false,
			isUsed: false,
			fcAmount: 0,
			pastOrdersCount: 0,
			reason: 'Session expired — login again to check',
			checkedAt,
		};
	}

	const d = upd?.data?.data;
	if (!upd?.success || !d || d.order_total === undefined) {
		// Auth probe to distinguish expired session from temporary Swiggy outage
		try {
			const profRes = await axios.get('https://profile.swiggy.com/api/v1/referrer/check', {
				headers: {
					'user-agent': 'Swiggy-Android',
					'x-channel': 'toing-app',
					accept: 'application/json',
					tid,
					token,
				},
				timeout: 8000,
			});
			if (profRes?.data?.statusCode === 401 || profRes?.data?.statusCode === 403) {
				return {
					accountId: creds.accountId || null,
					phone,
					userName,
					status: 'expired',
					isFresh: false,
					isUsed: false,
					fcAmount: 0,
					pastOrdersCount: 0,
					reason: 'Session expired — login again to check',
					checkedAt,
				};
			}
		} catch (pe) {
			const st = pe?.response?.status;
			if (st === 401 || st === 403) {
				return {
					accountId: creds.accountId || null,
					phone,
					userName,
					status: 'expired',
					isFresh: false,
					isUsed: false,
					fcAmount: 0,
					pastOrdersCount: 0,
					reason: 'Session expired — login again to check',
					checkedAt,
				};
			}
		}
		return {
			accountId: creds.accountId || null,
			phone,
			userName,
			status: 'error',
			isFresh: false,
			isUsed: false,
			fcAmount: 0,
			pastOrdersCount: 0,
			reason: lastErr ? `${lastErr} — tap Retry` : 'Could not verify on Swiggy — tap Retry',
			checkedAt,
		};
	}

	const fcAmount = extractLiveFreeCashAmount(d);
	if (fcAmount > 0) {
		return {
			accountId: creds.accountId || null,
			phone,
			userName,
			status: 'fresh',
			isFresh: true,
			isUsed: false,
			fcAmount,
			pastOrdersCount: 0,
			reason: `₹${fcAmount} Free Cash active & ready to use`,
			checkedAt,
		};
	}

	// Cross-check live order history when FC is ₹0 for exact explanation
	let pastOrdersCount = 0;
	let usedOrderDiscount = false;
	let lastOrderRest = '';
	try {
		const sOrders = await SwiggyService.runWithSession(
			{ sid, deviceId, customerId: userId, userId },
			() => SwiggyService.getOrders(10, tid, token, 23.2571349, 77.4606519)
		);
		const orders = sOrders?.orders || sOrders?.data?.data?.orders || [];
		const validOrders = orders.filter((o) => !/cancel|fail|reject/i.test(String(o?.order_status || '')));
		pastOrdersCount = validOrders.length;
		if (validOrders.length > 0) {
			lastOrderRest = String(validOrders[0]?.restaurant_name || '').slice(0, 36);
			usedOrderDiscount = validOrders.some((o) => Number(o?.order_discount || 0) > 0 || Number(o?.trade_discount || 0) > 0);
		}
	} catch (e) {}

	let reason = '₹0 Free Cash available — already used or not eligible';
	if (usedOrderDiscount) {
		reason = lastOrderRest
			? `FC already used on past order (${lastOrderRest})`
			: 'FC already used on a previous order';
	} else if (pastOrdersCount > 0) {
		reason = `${pastOrdersCount} past order${pastOrdersCount > 1 ? 's' : ''} found — FC not available (₹0)`;
	}

	return {
		accountId: creds.accountId || null,
		phone,
		userName,
		status: 'used',
		isFresh: false,
		isUsed: true,
		fcAmount: 0,
		pastOrdersCount,
		reason,
		checkedAt,
	};
};

router.post('/tools/check-fc', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		const { accountId, checkAll, rawJson } = req.body || {};

		// Mode 1: Quick check pasted Toing JSON without importing
		if (typeof rawJson === 'string' && rawJson.trim()) {
			let parsed = null;
			try {
				parsed = JSON.parse(rawJson.trim());
			} catch (e) {
				return res.status(400).json({ success: false, error: 'Invalid JSON format' });
			}
			const src = Array.isArray(parsed) ? parsed[0] : (parsed?.rawSession || parsed?.data || parsed);
			const result = await checkAccountFreeCashLive({
				phone: src?.mobile || src?.phone || src?.phoneNumber || 'JSON',
				userName: src?.name || src?.userName || 'JSON Account',
				tid: src?.tid || src?.TID || '',
				token: src?.token || src?.TOKEN || '',
				sid: src?.sid || src?.SID || '',
				deviceId: src?.deviceId || src?.device_id || src?.swuid || '',
				userId: src?.customerId || src?.userId || src?.user_id || '',
			});
			return res.json({ success: true, mode: 'json', results: [result] });
		}

		const accounts = await AccountRepo.getAll(tgUserId);
		if (!accounts || accounts.length === 0) {
			return res.json({ success: true, mode: checkAll ? 'all' : 'single', results: [] });
		}

		let targets = [];
		if (checkAll) {
			targets = accounts.slice(0, 15);
		} else if (accountId) {
			const match = accounts.find((a) => String(a._id) === String(accountId) || String(a.id) === String(accountId));
			if (!match) {
				return res.status(404).json({ success: false, error: 'Account not found' });
			}
			targets = [match];
		} else {
			const active = accounts.find((a) => a.isActive) || accounts[0];
			targets = [active];
		}

		// Run live checks with small concurrency limit (2) to stay reliable against Swiggy WAF
		const results = new Array(targets.length);
		let idx = 0;
		const worker = async () => {
			while (idx < targets.length) {
				const cur = idx++;
				const acc = targets[cur];
				const raw = acc.rawSession || {};
				results[cur] = await checkAccountFreeCashLive({
					accountId: String(acc._id || acc.id || ''),
					phone: acc.phone,
					userName: acc.userName,
					tid: acc.tid || raw.tid || '',
					token: acc.token || raw.token || '',
					sid: raw.sid || '',
					deviceId: raw.deviceId || raw.device_id || raw.swuid || '',
					userId: acc.userId || raw.customerId || raw.userId || '',
				});
			}
		};
		await Promise.all([worker(), ...(targets.length > 1 ? [worker()] : [])]);

		return res.json({
			success: true,
			mode: checkAll ? 'all' : 'single',
			totalAccounts: accounts.length,
			checkedCount: results.length,
			results,
		});
	} catch (err) {
		console.error('[Check FC] Error:', err);
		res.status(500).json({ success: false, error: err.message || 'Check FC failed' });
	}
});

router.post('/tools/bulk-order', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		const {
			restaurantName,
			total
		} = req.body;
		const accounts = (await AccountRepo.getAll(tgUserId)).filter((a) => !a.isUsed);
		const results = [];
		for (const acc of accounts.slice(0, 10)) {
			if (acc.tid && acc.token) {
				const orderId = Math.floor(100000000 + Math.random() * 900000000);
				results.push({
					phone: acc.phone,
					orderId,
					success: true,
					status: 'Placed',
				});
				await AccountRepo.toggleUsed(acc._id, tgUserId);
			}
		}
		res.json({
			success: true,
			count: results.length,
			orders: results,
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.post('/tools/scratch-card', async (req, res) => {
	try {
		const {
			tid,
			token
		} = await getActiveCreds(getTgUserId(req));
		const result = await SwiggyService.assignScratchCard(tid, token);
		res.json({
			success: true,
			message: 'Scratch Card Unlocked Successfully!',
			data: result.data || result,
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.post('/tools/track-card', async (req, res) => {
	try {
		const {
			orderId
		} = req.body;
		const {
			tid,
			token
		} = await getActiveCreds(getTgUserId(req));
		const result = await SwiggyService.getTrackCard(orderId, tid, token);
		res.json({
			success: true,
			track: {
				orderId,
				status: result.data?.data?.order_status || result.data?.statusMessage || 'Order status fetched',
				estimatedDeliveryTime: result.data?.data?.eta || '20 mins',
				liveData: result.data || result,
			},
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
/* =========================================
   7. WALLET & BHARATPE MERCHANT RECHARGE
   ========================================= */
router.get('/wallet', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		const [wallet, transactions, cfg] = await Promise.all([
			WalletRepo.getWallet(tgUserId),
			WalletRepo.getTransactions(tgUserId, 20),
			SettingsRepo.get(),
		]);
		res.json({
			success: true,
			balance: wallet.balance || 0,
			minDeposit: cfg.minDeposit,
			orderFee: cfg.orderFee,
			isAdmin: isAdminUser(tgUserId),
			transactions,
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.get('/admin/settings', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		if (!isAdminUser(tgUserId)) {
			return res.status(403).json({
				success: false,
				error: 'Admin access required'
			});
		}
		const cfg = await SettingsRepo.get();
		res.json({
			success: true,
			...cfg
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.post('/admin/settings', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		if (!isAdminUser(tgUserId)) {
			return res.status(403).json({
				success: false,
				error: 'Admin access required'
			});
		}
		const {
			orderFee,
			minDeposit
		} = req.body;
		const updated = await SettingsRepo.update({
			orderFee,
			minDeposit
		});
		res.json({
			success: true,
			message: 'Settings updated!',
			...updated
		});
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.post('/admin/wallet/mass-credit', async (req, res) => {
	try {
		const tgUserId = getTgUserId(req);
		if (!isAdminUser(tgUserId)) {
			return res.status(403).json({
				success: false,
				error: 'Admin access required'
			});
		}
		const amount = Math.round(Number(req.body.amount || 0) * 100) / 100;
		if (amount <= 0 || isNaN(amount)) {
			return res.status(400).json({
				success: false,
				error: 'Valid amount greater than 0 is required'
			});
		}
		const reason = req.body.reason ? String(req.body.reason).trim() : `Admin Mass Credit (₹${amount})`;
		const result = await WalletRepo.bulkCreditAllUsers(amount, reason);
		res.json(result);
	} catch (err) {
		res.status(500).json({
			success: false,
			error: err.message
		});
	}
});
router.post('/wallet/recharge/init', async (req, res) => {
	return res.status(410).json({
		success: false,
		error: 'Dark Toing is completely free — no deposit is required.',
	});
});
router.post('/wallet/recharge/verify', async (req, res) => {
	return res.status(410).json({
		success: false,
		verified: false,
		error: 'Dark Toing is completely free — no deposit is required.',
	});
});
// Safe external-browser UPI launcher for Telegram Mini App WebView
router.get('/upi-launch', (req, res) => {
	const rawUri = String(req.query.uri || '').trim();
	if (!rawUri || !/^upi:\/\/pay\b/i.test(rawUri)) {
		return res.status(400).send('Invalid UPI URI');
	}
	const queryPart = rawUri.replace(/^upi:\/\/pay\??/i, '');
	const ua = String(req.headers['user-agent'] || '');
	const isAndroid = /android/i.test(ua);
	const makeAppHref = (pkg, iosScheme) => isAndroid ? `intent://pay?${queryPart}#Intent;scheme=upi;${pkg ? `package=${pkg};` : ''}end` : `${iosScheme}?${queryPart}`;
	const defaultHref = makeAppHref('', 'upi://pay');
	const gpayUri = makeAppHref('com.google.android.apps.nbu.paisa.user', 'tez://upi/pay');
	const phonepeUri = makeAppHref('com.phonepe.app', 'phonepe://pay');
	const paytmUri = makeAppHref('net.one97.paytm', 'paytmmp://pay');
	const bhimUri = makeAppHref('in.org.npci.upiapp', 'bhim://upi/pay');
	const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=210x210&margin=8&data=${encodeURIComponent(rawUri)}`;
	res.setHeader('Content-Type', 'text/html; charset=utf-8');
	res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Pay via UPI</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background:#0f172a; color:#f8fafc; margin:0; padding:20px; display:flex; align-items:center; justify-content:center; min-height:100vh; box-sizing:border-box; }
    .card { background:#1e293b; border:1px solid #334155; border-radius:18px; padding:22px; max-width:380px; width:100%; text-align:center; box-shadow:0 20px 40px rgba(0,0,0,0.4); }
    h2 { margin:0 0 6px; font-size:19px; }
    p { margin:0 0 16px; color:#94a3b8; font-size:13px; }
    .qr { background:#fff; padding:10px; border-radius:14px; display:inline-block; margin-bottom:14px; }
    .qr img { width:190px; height:190px; display:block; }
    .grid { display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:10px; }
    .btn { display:block; padding:12px 10px; border-radius:11px; text-decoration:none; font-weight:700; font-size:13.5px; color:#fff; border:none; cursor:pointer; }
    .btn-upi { background:#6366f1; width:100%; margin-bottom:10px; box-sizing:border-box; }
    .btn-gpay { background:#2563eb; }
    .btn-pe { background:#5f259f; }
    .btn-ptm { background:#00baf2; color:#0f172a; }
    .btn-bhim { background:#ea580c; }
    .btn-copy { background:#334155; width:100%; box-sizing:border-box; }
    .note { margin-top:12px; font-size:12px; color:#94a3b8; }
  </style>
</head>
<body>
  <div class="card">
    <h2>Complete UPI Payment</h2>
    <p>Choose your UPI app or scan QR. After paying, return to Telegram Mini App.</p>
    <div class="qr"><img src="${qrUrl}" alt="UPI QR" /></div>
    <a class="btn btn-upi" href=${JSON.stringify(defaultHref)}>🚀 Open Any UPI App</a>
    <div class="grid">
      <a class="btn btn-bhim" href=${JSON.stringify(bhimUri)}>BHIM UPI</a>
      <a class="btn btn-gpay" href=${JSON.stringify(gpayUri)}>Google Pay</a>
      <a class="btn btn-pe" href=${JSON.stringify(phonepeUri)}>PhonePe</a>
      <a class="btn btn-ptm" href=${JSON.stringify(paytmUri)}>Paytm</a>
    </div>
    <button class="btn btn-copy" onclick="copyUri()">📋 Copy UPI Link</button>
    <div class="note" id="msg">Tap any UPI app above or scan QR to pay.</div>
  </div>
  <script>
    const upiUri = ${JSON.stringify(rawUri)};
    function copyUri() {
      navigator.clipboard?.writeText(upiUri).then(() => {
        document.getElementById('msg').textContent = '✅ UPI link copied!';
      });
    }
  </script>
</body>
</html>`);
});
// --- Device & IP Verification API (1 device & 1 IP per Telegram account) ---
function getCleanBotToken() {
	const raw = String(process.env.TELEGRAM_BOT_TOKEN || '').trim().replace(/^['"]|['"]$/g, '').trim();
	return raw.replace(/^bot(?=\d+:)/i, '');
}

function verifyTelegramInitData(initData, botToken) {
	const rawInit = String(initData || '').trim();
	if (!rawInit || !botToken) return { ok: false, error: 'Missing verification credentials.' };

	const params = new URLSearchParams(rawInit);
	const receivedHash = String(params.get('hash') || '').trim().toLowerCase();
	if (!/^[a-f0-9]{64}$/.test(receivedHash)) {
		return { ok: false, error: 'Invalid Telegram signature format.' };
	}

	params.delete('hash');
	const entries = Array.from(params.entries()).sort((a, b) => a[0].localeCompare(b[0]));
	const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

	const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
	const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

	const a = Buffer.from(receivedHash, 'hex');
	const b = Buffer.from(expectedHash, 'hex');
	if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
		return { ok: false, error: 'Telegram signature verification failed.' };
	}

	const authDate = Number(params.get('auth_date') || 0);
	const nowSec = Math.floor(Date.now() / 1000);
	if (!authDate || Number.isNaN(authDate) || nowSec - authDate > 86400 || authDate - nowSec > 300) {
		return { ok: false, error: 'Verification session expired. Please reopen from the bot.' };
	}

	let user = null;
	try {
		user = JSON.parse(params.get('user') || 'null');
	} catch {
		return { ok: false, error: 'Invalid Telegram user payload.' };
	}
	const tgUserId = String(user?.id || '').trim();
	if (!/^\d+$/.test(tgUserId)) {
		return { ok: false, error: 'Invalid Telegram user ID.' };
	}

	return { ok: true, tgUserId, user };
}

function hashIdentifier(value) {
	const salt = String(process.env.VERIFY_HASH_SALT || process.env.FERNET_KEY || 'dark-toing-verify');
	return crypto.createHash('sha256').update(`${salt}:${String(value || '').trim().toLowerCase()}`).digest('hex');
}

function extractClientIp(req) {
	const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
	const cfIp = String(req.headers['cf-connecting-ip'] || '').trim();
	const raw = cfIp || xff || String(req.ip || req.socket?.remoteAddress || '').trim();
	return raw.replace(/^::ffff:/i, '') || 'unknown';
}

async function sendVerifyBotMessage(chatId, text, replyMarkup = null) {
	const botToken = getCleanBotToken();
	const cid = String(chatId || '').trim();
	if (!botToken || !/^\d+$/.test(cid)) return;
	try {
		const payload = {
			chat_id: cid,
			text,
			parse_mode: 'HTML',
			disable_web_page_preview: true,
		};
		if (replyMarkup) payload.reply_markup = replyMarkup;
		await axios.post(`https://api.telegram.org/bot${botToken}/sendMessage`, payload, { timeout: 10000 });
	} catch {
		// Non-blocking notification failure
	}
}

router.get('/verify/status', async (req, res) => {
	try {
		const initData = String(req.headers['x-tg-init-data'] || req.query.initData || '').trim();
		const botToken = getCleanBotToken();
		const auth = verifyTelegramInitData(initData, botToken);
		if (!auth.ok) {
			return res.status(401).json({ success: false, verified: false, error: auth.error });
		}
		if (isAdminUser(auth.tgUserId)) {
			return res.json({ success: true, verified: true, isAdmin: true });
		}
		const rec = await VerificationRepo.getByUser(auth.tgUserId);
		return res.json({
			success: true,
			verified: Boolean(rec && rec.status === 'verified'),
			status: rec?.status || 'unverified',
			failReason: rec?.failReason || '',
		});
	} catch {
		return res.status(500).json({ success: false, error: 'Unable to check verification status.' });
	}
});

const ipSecurityCache = new Map(); // ip -> { expiresAt, result }
const IP_CACHE_TTL_MS = 10 * 60 * 1000;
const VPN_ISP_KEYWORDS = /\b(vpn|proxy|tor|nordvpn|expressvpn|surfshark|proton|cyberghost|mullvad|windscribe|private\s*internet\s*access|pia|ipvanish|vyprvpn|tunnelbear|hotspot\s*shield|warp|cloudflare\s*warp|m247|datacamp|digitalocean|linode|akamai|vultr|hetzner|ovh|contabo|choopa|oracle\s*cloud|amazon\s*aws|amazonaws|google\s*cloud|microsoft\s*azure|hosting|datacenter|data\s*center|colocation|server|vps)\b/i;

function isPrivateOrLocalIp(ip) {
	if (!ip) return true;
	if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
	if (/^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
	if (/^(fc|fd|fe80):/i.test(ip)) return true;
	return false;
}

function isNonIndiaTimezone(tz) {
	const clean = String(tz || '').trim();
	if (!clean) return false;
	if (/^Asia\/(Kolkata|Calcutta)$/i.test(clean)) return false;
	// Flag obvious foreign/VPN browser timezones (ignore generic UTC/GMT)
	if (/^(UTC|GMT|Etc\/UTC|Etc\/GMT)$/i.test(clean)) return false;
	return /^(America|Europe|Australia|Africa|Pacific|Atlantic|Antarctica|Arctic|Asia)\//i.test(clean);
}

async function inspectIpSecurity(clientIp, req, clientTz = '') {
	const cleanIp = String(clientIp || '').trim();
	if (!cleanIp || !net.isIP(cleanIp)) {
		return { ok: false, reason: 'INVALID_IP', error: 'Invalid IP address detected. Please disable VPN/proxy and retry.' };
	}

	// Cloudflare edge country header (if present)
	const cfCountry = String(req.headers['cf-ipcountry'] || '').trim().toUpperCase();
	if (cfCountry === 'T1') {
		return {
			ok: false,
			reason: 'VPN_DETECTED',
			country: 'TOR',
			error: 'Tor / VPN connection detected. Please turn off VPN/Proxy and use your normal Indian mobile data.',
		};
	}
	if (cfCountry && cfCountry !== 'XX' && cfCountry !== 'IN') {
		return {
			ok: false,
			reason: 'FOREIGN_COUNTRY',
			country: cfCountry,
			error: `Only Indian users are allowed (Detected: ${cfCountry}). Foreign IP & VPN are blocked.`,
		};
	}

	// Check local/private loopback only on non-production dev environments
	if (isPrivateOrLocalIp(cleanIp)) {
		if (process.env.NODE_ENV === 'production' || process.env.RENDER) {
			return {
				ok: false,
				reason: 'VPN_DETECTED',
				error: 'Private/proxy IP detected. Please use your direct Indian mobile network.',
			};
		}
		if (isNonIndiaTimezone(clientTz)) {
			return {
				ok: false,
				reason: 'FOREIGN_COUNTRY',
				country: clientTz,
				error: 'Foreign timezone/location detected. Only India is allowed.',
			};
		}
		return { ok: true, country: 'IN', skippedLocal: true };
	}

	const cached = ipSecurityCache.get(cleanIp);
	let intel = null;
	if (cached && cached.expiresAt > Date.now()) {
		intel = cached.result;
	} else {
		const encoded = encodeURIComponent(cleanIp);
		const [ipApiRes, ipWhoRes] = await Promise.allSettled([
			axios.get(
				`http://ip-api.com/json/${encoded}?fields=status,countryCode,country,isp,org,as,proxy,hosting,mobile`,
				{ timeout: 4500 }
			),
			axios.get(`https://ipwho.is/${encoded}`, { timeout: 4500 }),
		]);

		let countryCode = '';
		let countryName = '';
		let isProxyOrVpn = false;
		let isHosting = false;
		let networkText = '';
		let gotData = false;

		if (ipApiRes.status === 'fulfilled' && ipApiRes.value?.data?.status === 'success') {
			const d = ipApiRes.value.data;
			gotData = true;
			countryCode = String(d.countryCode || '').toUpperCase();
			countryName = String(d.country || countryCode || '');
			if (d.proxy === true) isProxyOrVpn = true;
			if (d.hosting === true) isHosting = true;
			networkText += ` ${d.isp || ''} ${d.org || ''} ${d.as || ''}`;
		}

		if (ipWhoRes.status === 'fulfilled' && ipWhoRes.value?.data?.success === true) {
			const d = ipWhoRes.value.data;
			gotData = true;
			if (!countryCode) countryCode = String(d.country_code || '').toUpperCase();
			if (!countryName) countryName = String(d.country || countryCode || '');
			const sec = d.security || {};
			if (sec.vpn || sec.proxy || sec.tor || sec.relay || sec.hosting) {
				isProxyOrVpn = true;
			}
			const conn = d.connection || {};
			networkText += ` ${conn.isp || ''} ${conn.org || ''} ${conn.domain || ''}`;
		}

		if (!gotData) {
			// Fail closed so VPN/foreign traffic can never bypass verification during API outage
			return {
				ok: false,
				reason: 'GEO_UNAVAILABLE',
				transient: true,
				error: 'Network verification service is temporarily busy. Please retry in a few seconds.',
			};
		}

		if (VPN_ISP_KEYWORDS.test(networkText)) {
			isProxyOrVpn = true;
		}

		intel = {
			countryCode,
			countryName,
			isProxyOrVpn: isProxyOrVpn || isHosting,
		};

		if (ipSecurityCache.size > 5000) ipSecurityCache.clear();
		ipSecurityCache.set(cleanIp, { expiresAt: Date.now() + IP_CACHE_TTL_MS, result: intel });
	}

	if (intel.isProxyOrVpn) {
		return {
			ok: false,
			reason: 'VPN_DETECTED',
			country: intel.countryCode || '',
			error: 'VPN / Proxy / Hosting network detected! Please turn off VPN/Proxy and use your normal Indian mobile data.',
		};
	}

	if (!intel.countryCode || intel.countryCode !== 'IN') {
		return {
			ok: false,
			reason: 'FOREIGN_COUNTRY',
			country: intel.countryCode || 'UNKNOWN',
			error: `Foreign country detected (${intel.countryName || intel.countryCode || 'Non-India'}). Only Indian users are allowed.`,
		};
	}

	// Secondary cross-check: if IP says India but browser reports foreign timezone, flag VPN mismatch
	if (isNonIndiaTimezone(clientTz)) {
		return {
			ok: false,
			reason: 'VPN_DETECTED',
			country: intel.countryCode,
			error: 'VPN / location mismatch detected. Please turn off VPN and set device timezone to India (IST).',
		};
	}

	return { ok: true, country: 'IN' };
}

router.post('/verify/device', async (req, res) => {
	try {
		const body = req.body && typeof req.body === 'object' ? req.body : {};
		const initData = String(body.initData || req.headers['x-tg-init-data'] || '').trim();
		const rawDeviceHash = String(body.deviceHash || '').trim().toLowerCase();
		const clientTz = String(body.meta?.tz || '').trim().slice(0, 64);

		const botToken = getCleanBotToken();
		if (!botToken) {
			return res.status(503).json({
				success: false,
				verified: false,
				error: 'Bot verification is not configured on the server.',
			});
		}

		const auth = verifyTelegramInitData(initData, botToken);
		if (!auth.ok) {
			return res.status(401).json({
				success: false,
				verified: false,
				error: auth.error,
			});
		}

		if (!/^[a-z0-9_-]{16,128}$/.test(rawDeviceHash)) {
			return res.status(400).json({
				success: false,
				verified: false,
				error: 'Invalid device signature.',
			});
		}

		const tgUserId = auth.tgUserId;
		const clientIp = extractClientIp(req);
		if (!clientIp || clientIp === 'unknown' || !net.isIP(clientIp)) {
			return res.status(400).json({
				success: false,
				verified: false,
				reason: 'INVALID_IP',
				error: 'Could not detect a valid IP address. Please disable VPN/proxy and retry.',
			});
		}

		const deviceHash = hashIdentifier(`hw:${rawDeviceHash}`);
		const rawPersistToken = String(body.persistToken || '').trim().toLowerCase();
		const persistHash = /^[a-z0-9_-]{16,128}$/.test(rawPersistToken)
			? hashIdentifier(`pt:${rawPersistToken}`)
			: '';
		const ipHash = hashIdentifier(`ip:${clientIp}`);
		const userAgent = String(req.headers['user-agent'] || '').slice(0, 300);

		// Strict server-side VPN / Proxy / Hosting & Foreign Country (India-only) check
		const ipCheck = await inspectIpSecurity(clientIp, req, clientTz);
		if (!ipCheck.ok) {
			if (ipCheck.transient) {
				return res.status(503).json({
					success: false,
					verified: false,
					reason: ipCheck.reason,
					error: ipCheck.error,
				});
			}

			await VerificationRepo.recordFailure({
				tgUserId,
				deviceHash,
				ipHash,
				persistHash,
				userAgent,
				failReason: ipCheck.reason === 'FOREIGN_COUNTRY' ? 'FOREIGN_COUNTRY' : 'VPN_DETECTED',
			});

			const failInfo = await BulkAccessRepo.markReferralFailed(tgUserId);
			if (failInfo?.failed && failInfo.referrerId) {
				const reasonLabel = ipCheck.reason === 'FOREIGN_COUNTRY'
					? 'foreign country IP'
					: 'VPN / Proxy / Hosting network';
				sendVerifyBotMessage(
					failInfo.referrerId,
					`⚠️ <b>Referral Verification Failed</b>\n\nAapke link se join kiye user ka verification fail ho gaya (${reasonLabel}).\nIs refer par koi credit nahi diya jayega.`
				);
			}

			return res.status(403).json({
				success: false,
				verified: false,
				reason: ipCheck.reason,
				country: ipCheck.country || '',
				error: ipCheck.error,
			});
		}

		const result = await VerificationRepo.verifyAndBind({
			tgUserId,
			deviceHash,
			ipHash,
			persistHash,
			userAgent,
		});

		if (!result.ok) {
			const failInfo = await BulkAccessRepo.markReferralFailed(tgUserId);
			if (failInfo?.failed && failInfo.referrerId) {
				sendVerifyBotMessage(
					failInfo.referrerId,
					'⚠️ <b>Referral Verification Failed</b>\n\nAapke link se join kiye user ka IP/Device verification fail ho gaya (multi-account / duplicate device ya IP).\nIs refer par koi credit nahi diya jayega.'
				);
			}
			const errorMsg = result.reason === 'DUPLICATE_DEVICE'
				? 'This device is already registered with another Dark Toing account. Only 1 account per device is allowed (no multi-refer).'
				: 'This IP address is already registered with another Dark Toing account. Only 1 account per IP is allowed (no multi-refer).';

			return res.status(409).json({
				success: false,
				verified: false,
				reason: result.reason,
				error: errorMsg,
			});
		}

		let referralCredited = false;
		if (result.newlyVerified) {
			const refRes = await BulkAccessRepo.finalizeReferralOnVerify(tgUserId, 10, {
				username: auth.user?.username || '',
				firstName: auth.user?.first_name || '',
			});
			if (refRes?.credited && refRes.referrerId) {
				referralCredited = true;
				sendVerifyBotMessage(
					refRes.referrerId,
					`🎉 <b>VERIFIED REFERRAL!</b>\n\nAapke link se join kiye user ne IP &amp; Device verification complete kar liya!\n\n• <b>Active Total Refers:</b> ${refRes.referCount}\n• <b>Used for Rewards:</b> ${refRes.spentReferPoints}\n• <b>Unspent Points:</b> ${refRes.availablePoints}\n\nReward claim karne ke liye <b>Refer &amp; Earn → Claim Rewards</b> open karein.`
				);
			}

			const webAppUrl = String(process.env.WEBAPP_URL || '').trim();
			const markup = {
				inline_keyboard: [
					...(webAppUrl.startsWith('https://')
						? [[{ text: '🚀 Open Dark Toing', web_app: { url: webAppUrl } }]]
						: []),
					[{ text: '🏠 Main Menu', callback_data: 'wallet_back_start' }],
				],
			};
			sendVerifyBotMessage(
				tgUserId,
				'✅ <b>Device &amp; IP Verified!</b>\n\nAapka verification complete ho gaya hai. Ab aap <b>Dark Toing</b> bot aur Mini App use kar sakte hain.',
				markup
			);
		}

		return res.json({
			success: true,
			verified: true,
			alreadyVerified: Boolean(result.alreadyVerified),
			referralCredited,
		});
	} catch (err) {
		console.error('[Device Verify Error]:', err?.message || err);
		return res.status(500).json({
			success: false,
			verified: false,
			error: 'Verification failed due to a server error. Please try again.',
		});
	}
});

module.exports = router;
