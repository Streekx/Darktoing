const telegramModule = require('node-telegram-bot-api');
const BotClass = telegramModule.Bot || telegramModule;
const axios = require('axios');
const {
	AccountRepo
} = require('./models/Account');
const {
	WalletRepo
} = require('./models/Wallet');
const {
	SettingsRepo,
	BulkAccessRepo,
	isAdminUser,
	getAdminIds
} = require('./models/Settings');
const {
	VerificationRepo
} = require('./models/Verification');
const {
	StockRepo,
	parseStockJsonItems
} = require('./models/Stock');
const BharatPeService = require('./services/bharatpeService');
const SwiggyService = require('./services/swiggyService');
let bot = null;
const adminPending = new Map(); // adminTgId -> { action, mode, targetUid }
const walletPending = new Map(); // tgUid -> { step: 'await_amount' }
const bulkLoginPending = new Map(); // tgUid -> { createdAt }
const botDeposits = new Map(); // depId -> { uid, chatId, amount, createdAt }
const initBot = (webAppUrl) => {
	const rawToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim().replace(/^['"]|['"]$/g, '').trim();
	const token = rawToken.replace(/^bot(?=\d+:)/i, '');
	if (!token) {
		console.log('[Telegram Bot] TELEGRAM_BOT_TOKEN is not set in .env. Bot polling skipped.');
		console.log('[Telegram Bot] You can access the WebApp in browser at: ' + (webAppUrl || 'http://localhost:3000'));
		return null;
	}
	if (!/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token)) {
		console.warn('[Telegram Bot] TELEGRAM_BOT_TOKEN format appears invalid (expected "<digits>:<secret>"). Bot polling skipped.');
		return null;
	}
	try {
		let currentWebAppUrl = webAppUrl || process.env.WEBAPP_URL || 'http://localhost:3000';
		const getLiveWebAppUrl = () => process.env.WEBAPP_URL || currentWebAppUrl;
		bot = new BotClass(token);
		const stripButtonStyles = (markup) => {
			if (!markup || !Array.isArray(markup.inline_keyboard)) return markup;
			return {
				...markup,
				inline_keyboard: markup.inline_keyboard.map((row) => row.map(({
					style,
					...rest
				}) => rest)),
			};
		};
		const tgApi = async (method, payload) => {
			try {
				const res = await axios.post(`https://api.telegram.org/bot${token}/${method}`, payload, {
					timeout: 10000
				});
				return res.data;
			} catch (err) {
				if (err.response?.status === 400 && payload?.reply_markup?.inline_keyboard) {
					const fallback = {
						...payload,
						reply_markup: stripButtonStyles(payload.reply_markup)
					};
					const res2 = await axios.post(`https://api.telegram.org/bot${token}/${method}`, fallback, {
						timeout: 10000
					});
					return res2.data;
				}
				throw err;
			}
		};
		const sendOrEdit = async (chatId, messageId, text, inlineKeyboard, parseMode = 'Markdown') => {
			const reply_markup = {
				inline_keyboard: inlineKeyboard
			};
			if (messageId) {
				try {
					await tgApi('editMessageText', {
						chat_id: chatId,
						message_id: messageId,
						text,
						parse_mode: parseMode,
						disable_web_page_preview: true,
						reply_markup,
					});
					return;
				} catch (e) {
					// If edit fails (e.g. message unchanged or too old), send a fresh message
				}
			}
			await tgApi('sendMessage', {
				chat_id: chatId,
				text,
				parse_mode: parseMode,
				disable_web_page_preview: true,
				reply_markup,
			});
		};
		const syncMenuButton = async (url) => {
			try {
				await tgApi('setChatMenuButton', {
					menu_button: {
						type: 'web_app',
						text: '🚀 Dark Toing',
						web_app: {
							url
						},
					},
				});
				console.log('[Telegram Bot] Telegram Menu button successfully updated to:', url);
			} catch (e) {}
		};
		const normalizeChatId = (raw) => {
			let ch = String(raw || '').trim();
			if (!ch) return '';
			if (/^https?:\/\/(t\.me|telegram\.me)\/\+/i.test(ch)) return ch;
			const linkMatch = ch.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/([A-Za-z0-9_]+)\/?/i);
			if (linkMatch) return `@${linkMatch[1]}`;
			if (/^-100\d+$/.test(ch) || /^-\d+$/.test(ch)) return ch;
			if (!ch.startsWith('@') && /^[A-Za-z][A-Za-z0-9_]{3,}$/.test(ch)) return `@${ch}`;
			return ch;
		};
		const resolveChannelUrl = (cfg) => {
			const explicit = String(cfg.forceJoinUrl || '').trim();
			if (explicit && /^https?:\/\//i.test(explicit)) return explicit;
			const first = String(cfg.forceJoinChannel || '').split(/[,\n]+/)[0] || '';
			const ch = normalizeChatId(first);
			if (ch.startsWith('@')) return `https://t.me/${ch.slice(1)}`;
			if (ch.startsWith('http')) return ch;
			return '';
		};
		const getForceJoinChannels = (cfg) => {
			const rawList = String(cfg.forceJoinChannel || '')
				.split(/[,\n]+/)
				.map((s) => normalizeChatId(s))
				.filter(Boolean);
			return rawList;
		};
		const fcWarnedAt = new Map();
		const checkForceJoin = async (uid) => {
			const cfg = await SettingsRepo.get();
			const channels = getForceJoinChannels(cfg);
			if (!cfg.forceJoinEnabled || channels.length === 0 || isAdminUser(uid)) {
				return {
					joined: true,
					cfg,
					channels: [],
				};
			}
			const numericUid = Number(uid);
			if (!numericUid || Number.isNaN(numericUid)) {
				return { joined: false, cfg, channelUrl: resolveChannelUrl(cfg), channels };
			}
			const missingChannels = [];
			let configError = '';

			for (const ch of channels) {
				if (/^https?:\/\//i.test(ch)) {
					configError = `Invite link saved instead of Channel ID (${ch}). Set numeric -100... ID + invite URL.`;
					missingChannels.push(ch);
					continue;
				}
				const chatIdParam = /^-?\d+$/.test(ch) ? Number(ch) : ch;
				let checked = false;
				for (let attempt = 0; attempt < 2; attempt += 1) {
					try {
						const res = await tgApi('getChatMember', {
							chat_id: chatIdParam,
							user_id: numericUid,
						});
						const status = String(res?.result?.status || '').toLowerCase();
						const isMember =
							status === 'member' ||
							status === 'administrator' ||
							status === 'creator' ||
							(status === 'restricted' && res?.result?.is_member !== false);
						if (!isMember) {
							missingChannels.push(ch);
						}
						checked = true;
						break;
					} catch (e) {
						const desc = String(e?.response?.data?.description || e?.message || '');
						if (attempt === 0 && /timeout|ECONNRESET|ETIMEDOUT|429/i.test(desc)) {
							await new Promise((r) => setTimeout(r, 400));
							continue;
						}
						console.warn(`[Force Join] getChatMember failed for "${ch}" (user ${uid}): ${desc}`);
						if (/member list is inaccessible|not enough rights|need administrator|chat not found|bot was kicked|forbidden|bad request/i.test(desc)) {
							configError = desc;
							// Notify admins at most once per 10 min per channel
							const last = fcWarnedAt.get(ch) || 0;
							if (Date.now() - last > 10 * 60 * 1000) {
								fcWarnedAt.set(ch, Date.now());
								for (const aid of getAdminIds()) {
									tgApi('sendMessage', {
										chat_id: aid,
										text: `⚠️ <b>Force Join Error</b>\n\nChannel: <code>${escapeHtml(ch)}</code>\nError: <code>${escapeHtml(desc)}</code>\n\nFix: Bot ko channel me <b>Admin</b> banayein aur sahi <code>@username</code> ya <code>-100...</code> ID set karein.`,
										parse_mode: 'HTML',
									}).catch(() => {});
								}
							}
						}
						missingChannels.push(ch);
						checked = true;
						break;
					}
				}
				if (!checked) missingChannels.push(ch);
			}

			return {
				joined: missingChannels.length === 0,
				cfg,
				channels,
				missingChannels,
				configError,
				channelUrl: resolveChannelUrl(cfg),
			};
		};
		const sendForceJoinPrompt = async (chatId, messageId, cfg, channelUrl) => {
			const channels = getForceJoinChannels(cfg);
			const chListText = channels.length > 0
				? channels.map((c) => `• <code>${escapeHtml(c)}</code>`).join('\n')
				: `• <code>${escapeHtml(cfg.forceJoinChannel || '')}</code>`;
			const text = `🔒 <b>Channel Join Required</b>\n\n` +
				`Bot use karne ke liye pehle neeche diye channel(s) join karein:\n${chListText}\n\n` +
				`Join karne ke baad <b>✅ Joined All Channels</b> par tap karein.`;
			const rows = [];
			if (channelUrl) {
				rows.push([{
					text: '📢 Join Channel',
					url: channelUrl,
					style: 'primary'
				}]);
			}
			// If multiple public @channels are set, show direct buttons for each
			if (channels.length > 1) {
				for (const c of channels) {
					if (c.startsWith('@')) {
						rows.push([{
							text: `📢 Join ${c}`,
							url: `https://t.me/${c.slice(1)}`,
							style: 'primary'
						}]);
					}
				}
			}
			rows.push([{
				text: '✅ Joined All Channels',
				callback_data: 'fc_verify',
				style: 'success'
			}]);
			await sendOrEdit(chatId, messageId, text, rows, 'HTML');
		};
		const escapeHtml = (val) => String(val ?? '')
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
		const getVerifyMiniAppUrl = () => {
			const base = String(getLiveWebAppUrl() || '').replace(/\/+$/, '');
			return `${base}/verify.html`;
		};
		const sendVerifyPrompt = async (chatId, messageId = null) => {
			const verifyUrl = getVerifyMiniAppUrl();
			const text = `🔐 <b>IP &amp; Device Verification Required</b>\n\n` +
				`Bot aur rewards access karne ke liye apna device aur IP verify karein.\n\n` +
				`• <b>Rule:</b> 1 Device = 1 Bot Account\n` +
				`• Referral credit sirf verified device refer par milta hai.`;
			const rows = [];
			if (verifyUrl.startsWith('https://')) {
				rows.push([{
					text: '🔐 Verify Device & IP',
					web_app: { url: verifyUrl },
					style: 'success'
				}]);
			} else {
				rows.push([{
					text: '🔐 Verify Device & IP',
					url: verifyUrl,
					style: 'success'
				}]);
			}
			rows.push([{
				text: '🔄 Check Verification Status',
				callback_data: 'dev_verify_check',
				style: 'primary'
			}]);
			await sendOrEdit(chatId, messageId, text, rows, 'HTML');
		};
		const isUserDeviceVerified = async (uid) => {
			if (isAdminUser(uid)) return true;
			return VerificationRepo.isVerified(uid);
		};
		const formatRefereeLabel = (username, name, uid) => {
			const u = String(username || '').replace(/^@/, '').trim();
			if (u) return `@${escapeHtml(u)}`;
			const n = String(name || '').trim();
			if (n) return escapeHtml(n);
			return `User <code>${escapeHtml(uid)}</code>`;
		};
		const handleRefereeChannelStatus = async (refereeUid, joined, meta = {}) => {
			try {
				if (joined) {
					const res = await BulkAccessRepo.markRefereeRejoinedChannel(refereeUid, meta);
					if (res?.changed && res.referrerId) {
						const label = formatRefereeLabel(res.refereeUsername, res.refereeName, refereeUid);
						const text = `✅ <b>Referral Point Restored</b>\n\n` +
							`${label} ne required channel dubara join kar liya hai!\n` +
							`🆔 Telegram ID: <code>${escapeHtml(refereeUid)}</code>\n` +
							`➕ Restored: <b>+1 point</b>\n` +
							`🏆 Active Total: <b>${res.referCount}</b> | Unspent: <b>${res.availablePoints}</b>`;
						await tgApi('sendMessage', {
							chat_id: res.referrerId,
							text,
							parse_mode: 'HTML',
							disable_web_page_preview: true,
						}).catch(() => {});
					}
				} else {
					const res = await BulkAccessRepo.markRefereeLeftChannel(refereeUid, meta);
					if (res?.changed && res.referrerId) {
						const label = formatRefereeLabel(res.refereeUsername, res.refereeName, refereeUid);
						const text = `⚠️ <b>Referral Point Deducted</b>\n\n` +
							`${label} ne required channel leave kar diya hai.\n` +
							`🆔 Telegram ID: <code>${escapeHtml(refereeUid)}</code>\n` +
							`➖ Removed: <b>1 point</b>\n` +
							`🏆 Active Total: <b>${res.referCount}</b> | Unspent: <b>${res.availablePoints}</b>\n\n` +
							`Agar wo channel dubara join karke verify kar lete hain, to aapka 1 point wapas add ho jayega.`;
						await tgApi('sendMessage', {
							chat_id: res.referrerId,
							text,
							parse_mode: 'HTML',
							disable_web_page_preview: true,
						}).catch(() => {});
					}
				}
			} catch (e) {
				console.warn('[Referral Audit] Failed to process channel status:', e?.message || e);
			}
		};
		const renderRewardsHome = async (chatId, uid, messageId = null) => {
			const [stats, categories] = await Promise.all([
				BulkAccessRepo.getReferStats(uid),
				StockRepo.listCategories({ activeOnly: true }),
			]);
			const lines = [
				`🎁 <b>CLAIM REWARDS</b>`,
				``,
				`• <b>Active Total Refers:</b> ${stats.referCount}`,
				`• <b>Used for Rewards:</b> ${stats.spentReferPoints}`,
				`• <b>Unspent Points:</b> ${stats.availablePoints}`,
				`⚠️ <b>Note:</b> Instant use only — stock claim karne ke baad turant use karein.`,
				``,
			];
			const keyboard = [];
			if (categories.length === 0) {
				lines.push(`Abhi koi reward stock available nahi hai. Baad me check karein!`);
			} else {
				lines.push(`<b>Available Rewards:</b>`);
				for (const cat of categories) {
					lines.push(`• <b>${escapeHtml(cat.name)}</b> — Stock: <b>${cat.availableCount}</b> | Cost: <b>${cat.referCost}</b> refer <i>(Instant use only)</i>`);
					const stockLabel = cat.availableCount > 0 ? `(${cat.availableCount} left • ${cat.referCost} ref)` : `(Out of stock)`;
					keyboard.push([{
						text: `🎁 ${cat.name} ${stockLabel}`,
						callback_data: `rew_claim_${cat.id}`,
						style: cat.availableCount > 0 && stats.availablePoints >= cat.referCost ? 'success' : 'primary'
					}]);
				}
			}
			keyboard.push([{
				text: '🔄 Refresh',
				callback_data: 'rewards_home',
				style: 'primary'
			}, {
				text: '🔙 Refer & Earn',
				callback_data: 'bulk_refer_home',
				style: 'danger'
			}]);
			await sendOrEdit(chatId, messageId, lines.join('\n'), keyboard, 'HTML');
		};
		const renderStockHome = async (chatId, messageId = null) => {
			adminPending.delete(String(chatId));
			const categories = await StockRepo.listCategories({ activeOnly: false });
			const lines = [
				`📦 <b>STOCK MANAGEMENT</b>`,
				``,
				`Yahan se aap <b>Stock Name</b> create karke uske andar Toing JSON add kar sakte hain.`,
				``,
			];
			const keyboard = [];
			if (categories.length === 0) {
				lines.push(`Abhi koi stock category nahi bani hai.`);
			} else {
				lines.push(`<b>Categories (${categories.length}):</b>`);
				for (const cat of categories) {
					lines.push(`• <b>${escapeHtml(cat.name)}</b> — Avail: <b>${cat.availableCount}</b> | Claimed: <b>${cat.claimedCount}</b> | Cost: <b>${cat.referCost}</b> ref`);
					keyboard.push([{
						text: `📦 ${cat.name} (${cat.availableCount} avail • ${cat.referCost} ref)`,
						callback_data: `adm_stk_cat_${cat.id}`,
						style: 'primary'
					}]);
				}
			}
			keyboard.push([{
				text: '➕ Create Stock Name',
				callback_data: 'adm_stk_new',
				style: 'success'
			}]);
			keyboard.push([{
				text: '🔙 Back to Admin',
				callback_data: 'adm_home',
				style: 'danger'
			}]);
			await sendOrEdit(chatId, messageId, lines.join('\n'), keyboard, 'HTML');
		};
		const renderStockCategory = async (chatId, messageId, catId) => {
			adminPending.delete(String(chatId));
			const cat = await StockRepo.getCategory(catId);
			if (!cat) {
				await renderStockHome(chatId, messageId);
				return;
			}
			const text = `📦 <b>${escapeHtml(cat.name)}</b>\n\n` +
				`• <b>Available Stock:</b> ${cat.availableCount} JSON\n` +
				`• <b>Claimed:</b> ${cat.claimedCount} JSON\n` +
				`• <b>Claim Cost:</b> ${cat.referCost} verified refer(s)\n` +
				`• <b>Note:</b> ${escapeHtml(cat.description || 'Instant use only')}\n\n` +
				`Neeche se stock add ya manage karein:`;
			const keyboard = [
				[{
					text: '➕ Add Stock (Toing JSON)',
					callback_data: `adm_stk_add_${cat.id}`,
					style: 'success'
				}],
				[{
					text: `🎯 Set Refer Cost (${cat.referCost})`,
					callback_data: `adm_stk_cost_${cat.id}`,
					style: 'primary'
				}, {
					text: '🗑 Delete Stock',
					callback_data: `adm_stk_del_${cat.id}`,
					style: 'danger'
				}],
				[{
					text: '🔄 Refresh',
					callback_data: `adm_stk_cat_${cat.id}`,
					style: 'primary'
				}, {
					text: '🔙 All Stocks',
					callback_data: 'adm_stock_home',
					style: 'danger'
				}],
			];
			await sendOrEdit(chatId, messageId, text, keyboard, 'HTML');
		};
		const sendStartMenu = async (chatId, tgUid, messageId = null) => {
			const [accounts, wallet, cfg] = await Promise.all([
				AccountRepo.getAll(tgUid),
				WalletRepo.getWallet(tgUid),
				SettingsRepo.get(),
			]);
			const totalAccounts = (accounts || []).length;
			const totalOrders = Number(wallet?.totalOrders || 0);
			const balance = Number(wallet?.balance || 0);
			const welcomeText = `🚀 *WELCOME TO DARK TOING ORDER BOT !*\n\n` + `YOU CAN USE WEB MINI FOR ORDERS.\n\n` + `📊 *STATS*\n` + `• *TOTAL ACCOUNTS* : ${totalAccounts}\n` + `• *TOTAL ORDERS* : ${totalOrders}\n` + `• *ORDER FEES* : FREE 🎉`;
			const keyboard = [
				[{
					text: '🚀 Open Dark Toing',
					web_app: {
						url: getLiveWebAppUrl()
					},
					style: 'success'
				}],
				[{
					text: '👥 Saved Accounts',
					callback_data: 'view_accounts',
					style: 'primary'
				}, {
					text: '⚡ Tools & Claims',
					callback_data: 'tools_menu',
					style: 'primary'
				}, ],
				[{
					text: '📥 Bulk Login',
					callback_data: 'bulk_login_start',
					style: 'success'
				}, {
					text: '📤 Bulk Export',
					callback_data: 'bulk_export_start',
					style: 'primary'
				}, ],
				[{
					text: '🎁 Refer & Earn',
					callback_data: 'bulk_refer_home',
					style: 'success'
				}, {
					text: '💬 Support',
					url: 'https://t.me/DarkToing_Support_Bot',
					style: 'primary'
				}],
			];
			if (isAdminUser(tgUid)) {
				keyboard.push([{
					text: '👑 Admin Panel',
					callback_data: 'adm_home',
					style: 'danger'
				}]);
			}
			await sendOrEdit(chatId, messageId, welcomeText, keyboard);
		};
		const sendTrackOrderCard = async (chatId, tgUid, orderId, messageId = null) => {
			try {
				let acc = await AccountRepo.getActive(tgUid);
				if (!acc || (!acc.tid && !acc.token)) {
					const allAccs = await AccountRepo.getAll(tgUid);
					acc = (allAccs || []).find((a) => a.tid || a.token) || acc;
				}
				let ord = null;
				let track = null;
				if (acc && (acc.tid || acc.token)) {
					try {
						const sRes = await SwiggyService.getSingleOrder(orderId, acc.tid, acc.token);
						ord = sRes.data?.data?.orders?.[0] || sRes.data?.data || null;
					} catch (e) {}
					try {
						const tRes = await SwiggyService.getTrackCard(orderId, acc.tid, acc.token);
						track = tRes.data?.data || tRes.data || null;
					} catch (e) {}
				}
				const status = String(track?.order_status || ord?.order_status || 'CHECKING').replace(/_/g, ' ').toUpperCase();
				const restName = ord?.restaurant_name || 'Toing Order';
				const total = ord?.order_total ?? ord?.net_total ?? '';
				const statusMsg = track?.message || track?.statusMessage || '';
				const ordDp = ord?.delivery_boy || {};
				const trackDp = track?.delivery_boy || track?.de_details || {};
				const dpName = ordDp.name || trackDp.name || '';
				const dpPhone = ordDp.mobile || ordDp.phone || trackDp.mobile || trackDp.phone || '';
				const dpLine = dpName ? `${dpName}${dpPhone ? ` (\`${dpPhone}\`)` : ''}` : (status === 'DELIVERED' ? 'Delivered' : 'Assigning partner...');
				const items = ord?.order_items || ord?.items || [];
				const itemLines = items.slice(0, 8).map((it) => `• ${it.name} × ${it.quantity || 1}`).join('\n');
				let text = `🛵 *LIVE ORDER TRACKING*\n\n` + `🆔 *Order ID:* \`#${orderId}\`\n` + `🍽 *Restaurant:* ${restName}\n` + `📍 *Status:* *${status}*\n` + `🚴 *Delivery Partner:* ${dpLine}\n`;
				if (total !== '') text += `💰 *Total:* ₹${total}\n`;
				if (statusMsg) text += `\n💬 _${statusMsg}_\n`;
				if (itemLines) text += `\n📦 *Items:*\n${itemLines}\n`;
				if (!acc || (!acc.tid && !acc.token)) {
					text += `\n⚠️ _Account session login nahi mila — live status ke liye Mini App me account login karein._`;
				}
				const liveBase = getLiveWebAppUrl();
				const trackMiniAppUrl = `${liveBase}${liveBase.includes('?') ? '&' : '?'}track=${encodeURIComponent(orderId)}`;
				const ofoToken = ord?.ofo_token || ord?.user_flow_info?.flow_data?.message_id || ord?.message_id || '';
				const toingTrackUrl = `https://www.swiggy.com/toing/ofo/track/${ofoToken}`;
				const keyboard = [
					[{
						text: '🔄 Refresh Status',
						callback_data: `track_ref_${orderId}`,
						style: 'primary'
					}, {
						text: '🚀 Open in Mini App',
						web_app: {
							url: trackMiniAppUrl
						},
						style: 'success'
					}],
					[{
						text: '🌐 Toing Tracking Link',
						url: toingTrackUrl
					}],
					[{
						text: '🏠 Main Menu',
						callback_data: 'wallet_back_start',
						style: 'primary'
					}],
				];
				await sendOrEdit(chatId, messageId, text, keyboard);
			} catch (e) {
				await sendOrEdit(chatId, messageId, `❌ Tracking fetch karne me error aaya: ${e.message}`, [
					[{
						text: '🔄 Retry',
						callback_data: `track_ref_${orderId}`,
						style: 'primary'
					}],
					[{
						text: '🏠 Main Menu',
						callback_data: 'wallet_back_start',
						style: 'primary'
					}],
				]);
			}
		};
		const renderWalletHome = async (chatId, uid, messageId = null) => {
			const text = `🎉 *DARK TOING IS 100% FREE!*\n\nKoi order fee ya deposit ki zarurat nahi hai.\nDirect *🚀 Open Dark Toing* par tap karke FREE orders place karein!`;
			const keyboard = [
				[{
					text: '⬅️ BACK',
					callback_data: 'wallet_back_start',
					style: 'primary'
				}, {
					text: '🚀 Open Dark Toing',
					web_app: {
						url: getLiveWebAppUrl()
					},
					style: 'success'
				}, ],
			];
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		const renderDepositPrompt = async (chatId, uid, messageId = null) => {
			walletPending.delete(uid);
			await renderWalletHome(chatId, uid, messageId);
		};
		const renderAdminHome = async (chatId, messageId = null) => {
			const [cfg, summary] = await Promise.all([
				SettingsRepo.get(),
				WalletRepo.listUsers(1, 1),
			]);
			const fjBadge = cfg.forceJoinEnabled ? '🟢 ON' : '🔴 OFF';
			const fjBtnStyle = cfg.forceJoinEnabled ? 'success' : 'danger';
			const chText = cfg.forceJoinChannel || 'Not Set';
			const text = `👑 *DARK TOING — ADMIN PANEL*\n\n` + `👥 *Total Users:* ${summary.totalUsers}\n` + `📦 *Total Orders:* ${summary.totalOrders}\n\n` + `🎉 *Mode:* 100% Free (No Order Fee / No Deposit)\n` + `📢 *Force Join:* ${fjBadge} (\`${chText}\`)`;
			const keyboard = [
				[{
					text: '📢 Channel Setup',
					callback_data: 'adm_channel',
					style: 'primary'
				}, {
					text: `Force Join: ${fjBadge}`,
					callback_data: 'adm_toggle_fj',
					style: fjBtnStyle
				}, ],
				[{
					text: '👥 Users Status',
					callback_data: 'adm_users_1',
					style: 'primary'
				}, ],
				[{
					text: '📢 Broadcast',
					callback_data: 'adm_broadcast',
					style: 'primary'
				}, {
					text: '🔐 Bulk Limits',
					callback_data: 'adm_bulk_home',
					style: 'primary'
				}, ],
				[{
					text: '📦 Stock',
					callback_data: 'adm_stock_home',
					style: 'success'
				}],
				[{
					text: '🔄 Refresh',
					callback_data: 'adm_home',
					style: 'primary'
				}, {
					text: '🔙 Main Menu',
					callback_data: 'adm_to_start',
					style: 'danger'
				}, ],
			];
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		const formatRemaining = (expiresAt) => {
			if (!expiresAt) return 'Unlimited';
			const ms = new Date(expiresAt).getTime() - Date.now();
			if (ms <= 0) return 'Expired';
			const mins = Math.floor(ms / 60000);
			const days = Math.floor(mins / 1440);
			const hrs = Math.floor((mins % 1440) / 60);
			const remMins = mins % 60;
			if (days > 0) return `${days}d ${hrs}h left`;
			if (hrs > 0) return `${hrs}h ${remMins}m left`;
			return `${Math.max(1, remMins)}m left`;
		};
		const renderBulkLimitsHome = async (chatId, messageId = null) => {
			const [cfg, activeList] = await Promise.all([
				SettingsRepo.get(),
				BulkAccessRepo.listActive(),
			]);
			adminPending.delete(String(chatId));
			const text = `🔐 *BULK LOGIN LIMITS*\n\n` +
				`• *Default Limit (All Users):* ${cfg.defaultBulkLimit} JSON / file\n` +
				`• *Active Custom Users:* ${activeList.length}\n\n` +
				`Neeche se setting choose karein:`;
			const keyboard = [
				[{
					text: `✏️ Set Default Limit (${cfg.defaultBulkLimit})`,
					callback_data: 'adm_bulk_def',
					style: 'primary'
				}],
				[{
					text: '➕ Grant User Access',
					callback_data: 'adm_bulk_grant',
					style: 'success'
				}, {
					text: `📋 Active Users (${activeList.length})`,
					callback_data: 'adm_bulk_list',
					style: 'primary'
				}],
				[{
					text: '🔙 Back to Admin',
					callback_data: 'adm_home',
					style: 'danger'
				}],
			];
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		const renderBulkGrantPicker = async (chatId, messageId, targetUid) => {
			const cur = await BulkAccessRepo.getEffectiveLimit(targetUid, false);
			adminPending.set(String(chatId), {
				action: 'await_bulk_plan',
				targetUid
			});
			const curLine = cur.isCustom
				? `${cur.maxJson} JSON (Remaining: ${cur.remaining} • ${formatRemaining(cur.expiresAt)})`
				: `${cur.maxJson} JSON (Default)`;
			const text = `✅ *GRANT BULK LOGIN ACCESS*\n\n` +
				`👤 *User ID:* \`${targetUid}\`\n` +
				`📊 *Current:* ${curLine}\n\n` +
				`Preset chunein **YA** chat me \`<days> <maxJson>\` bhejein (e.g. \`1 50\` = 1 day, 50 JSON):`;
			const keyboard = [
				[{
					text: '1 Day / 50 JSON',
					callback_data: `adm_blk_p_${targetUid}_1_50`,
					style: 'success'
				}, {
					text: '1 Day / 100 JSON',
					callback_data: `adm_blk_p_${targetUid}_1_100`,
					style: 'success'
				}],
				[{
					text: '7 Days / 200 JSON',
					callback_data: `adm_blk_p_${targetUid}_7_200`,
					style: 'primary'
				}, {
					text: '30 Days / 500 JSON',
					callback_data: `adm_blk_p_${targetUid}_30_500`,
					style: 'primary'
				}],
				[{
					text: '🗑 Revoke Custom Access',
					callback_data: `adm_blk_rev_${targetUid}`,
					style: 'danger'
				}],
				[{
					text: '🔙 Back',
					callback_data: 'adm_bulk_home',
					style: 'primary'
				}],
			];
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		const renderBulkActiveList = async (chatId, messageId = null) => {
			const list = await BulkAccessRepo.listActive();
			if (!list.length) {
				await sendOrEdit(chatId, messageId, `📋 *ACTIVE BULK ACCESS USERS*\n\nKoi custom access user abhi active nahi hai.`, [
					[{ text: '🔙 Back', callback_data: 'adm_bulk_home', style: 'primary' }]
				]);
				return;
			}
			const lines = list.slice(0, 15).map((u, idx) =>
				`${idx + 1}. \`${u.telegramUserId}\` — *${u.maxJson} JSON* (Used: ${u.usedCount || 0}) • ${formatRemaining(u.expiresAt)}`
			);
			const rows = list.slice(0, 10).map((u) => [{
				text: `⚙️ ${u.telegramUserId} (${u.maxJson} • ${formatRemaining(u.expiresAt)})`,
				callback_data: `adm_blk_usr_${u.telegramUserId}`,
				style: 'primary'
			}]);
			rows.push([{ text: '🔙 Back', callback_data: 'adm_bulk_home', style: 'danger' }]);
			await sendOrEdit(chatId, messageId, `📋 *ACTIVE BULK ACCESS USERS (${list.length})*\n\n${lines.join('\n')}`, rows);
		};
		const executeBulkGrant = async (chatId, messageId, targetUid, days, maxJson) => {
			const d = Math.max(1, Number(days || 0));
			const m = Math.max(1, Math.round(Number(maxJson || 0)));
			if (!d || isNaN(d) || !m || isNaN(m)) {
				await tgApi('sendMessage', {
					chat_id: chatId,
					text: '❌ Format: `<days> <maxJson>` (e.g. `1 50` ya `7 200`)',
					parse_mode: 'Markdown'
				});
				return;
			}
			await BulkAccessRepo.grant(targetUid, d, m);
			adminPending.delete(String(chatId));
			await sendOrEdit(chatId, messageId,
				`✅ *Bulk Login Access Granted!*\n\n• *User ID:* \`${targetUid}\`\n• *Limit:* ${m} JSON\n• *Validity:* ${d} Day${d > 1 ? 's' : ''}`,
				[[{ text: '🔐 Back to Bulk Limits', callback_data: 'adm_bulk_home', style: 'primary' }]]
			);
			if (/^\d+$/.test(String(targetUid)) && String(targetUid) !== String(chatId)) {
				tgApi('sendMessage', {
					chat_id: targetUid,
					text: `🎉 *Bulk Login Access Approved!*\n\n• *Limit:* ${m} JSON\n• *Valid For:* ${d} Day${d > 1 ? 's' : ''}\n\nAb aap *📥 Bulk Login* button se apni file upload kar sakte hain!`,
					parse_mode: 'Markdown',
				}).catch(() => {});
			}
		};
		const renderChannelSetup = async (chatId, messageId = null) => {
			const cfg = await SettingsRepo.get();
			const fjBadge = cfg.forceJoinEnabled ? '🟢 ON' : '🔴 OFF';
			const urlText = resolveChannelUrl(cfg) || 'Not Set';
			const text = `📢 *CHANNEL / FORCE JOIN SETUP*\n\n` + `• *Status:* ${fjBadge}\n` + `• *Channel ID / Username:* \`${cfg.forceJoinChannel || 'Not Set'}\`\n` + `• *Join Link:* ${urlText}\n\n` + `⚠️ *Note:* Force Join kaam karne ke liye bot ko channel me *Admin* banayein.`;
			const keyboard = [
				[{
					text: '📝 Set / Change Channel',
					callback_data: 'adm_set_channel',
					style: 'primary'
				}],
				[{
					text: cfg.forceJoinEnabled ? '🔴 Turn OFF Force Join' : '🟢 Turn ON Force Join',
					callback_data: 'adm_toggle_fj_from_ch',
					style: cfg.forceJoinEnabled ? 'danger' : 'success',
				}, ],
				[{
					text: '🔙 Back to Admin',
					callback_data: 'adm_home',
					style: 'danger'
				}],
			];
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		const renderWalletUserPicker = async (chatId, messageId, mode) => {
			const isAdd = mode === 'add';
			const data = await WalletRepo.listUsers(1, 6);
			adminPending.set(String(chatId), {
				action: 'await_wallet_uid',
				mode
			});
			const text = `${isAdd ? '➕ *ADD WALLET BALANCE*' : '➖ *DEDUCT WALLET BALANCE*'}\n\n` + `Neeche kisi user par tap karein **YA** seedha chat me *Telegram User ID* bhejein:`;
			const rows = (data.users || []).map((u) => [{
				text: `👤 ${u.telegramUserId}  •  ₹${Number(u.balance || 0)}`,
				callback_data: `adm_w_user_${mode}_${u.telegramUserId}`,
				style: 'primary',
			}, ]);
			rows.push([{
				text: '🔙 Back to Admin',
				callback_data: 'adm_home',
				style: 'danger'
			}]);
			await sendOrEdit(chatId, messageId, text, rows);
		};
		const renderWalletAmountPicker = async (chatId, messageId, mode, targetUid) => {
			const isAdd = mode === 'add';
			const w = await WalletRepo.getWallet(targetUid);
			adminPending.set(String(chatId), {
				action: 'await_wallet_amount',
				mode,
				targetUid
			});
			const text = `${isAdd ? '➕ *ADD BALANCE*' : '➖ *DEDUCT BALANCE*'}\n\n` + `👤 *User ID:* \`${targetUid}\`\n` + `💰 *Current Balance:* ₹${Number(w?.balance || 0)}\n\n` + `Quick amount select karein **YA** chat me custom amount likh kar bhejein (e.g. \`35\`):`;
			const style = isAdd ? 'success' : 'danger';
			const sign = isAdd ? '+' : '-';
			const keyboard = [
				[{
					text: `${sign}₹15`,
					callback_data: `adm_w_amt_${mode}_${targetUid}_15`,
					style
				}, {
					text: `${sign}₹20`,
					callback_data: `adm_w_amt_${mode}_${targetUid}_20`,
					style
				}, ],
				[{
					text: `${sign}₹60`,
					callback_data: `adm_w_amt_${mode}_${targetUid}_60`,
					style
				}, {
					text: `${sign}₹100`,
					callback_data: `adm_w_amt_${mode}_${targetUid}_100`,
					style
				}, ],
				[{
					text: '🔙 Cancel',
					callback_data: 'adm_home',
					style: 'primary'
				}],
			];
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		const executeWalletAdjust = async (chatId, messageId, mode, targetUid, rawAmt) => {
			const amt = Math.abs(Number(rawAmt || 0));
			if (!amt || isNaN(amt)) {
				await tgApi('sendMessage', {
					chat_id: chatId,
					text: '❌ Invalid amount. Please enter a positive number.'
				});
				return;
			}
			const delta = mode === 'add' ? amt : -amt;
			const res = await WalletRepo.adminAdjustBalance(targetUid, delta, mode === 'add' ? 'Admin Credit' : 'Admin Debit');
			adminPending.delete(String(chatId));
			if (!res.success) {
				await sendOrEdit(chatId, messageId, `❌ Error: ${res.error}`, [
					[{
						text: '🔙 Back',
						callback_data: 'adm_home',
						style: 'danger'
					}]
				]);
				return;
			}
			const verb = mode === 'add' ? 'Added' : 'Deducted';
			const emoji = mode === 'add' ? '✅' : '🔻';
			await sendOrEdit(chatId, messageId, `${emoji} *Wallet Updated!*\n\n• *User:* \`${targetUid}\`\n• *${verb}:* ₹${Math.abs(res.adjusted)}\n• *New Balance:* ₹${res.balance}`,
				[
					[{
						text: mode === 'add' ? '➕ Add More' : '➖ Deduct More',
						callback_data: `adm_w_user_${mode}_${targetUid}`,
						style: mode === 'add' ? 'success' : 'danger'
					}],
					[{
						text: '👑 Back to Admin Panel',
						callback_data: 'adm_home',
						style: 'primary'
					}],
				]);
			// Notify target user if numeric Telegram ID
			if (/^\d+$/.test(String(targetUid)) && String(targetUid) !== String(chatId)) {
				const userMsg = mode === 'add' ? `💰 *Wallet Credited!*\nAdmin ne aapke wallet me *₹${Math.abs(res.adjusted)}* add kiye hain.\nNew Balance: *₹${res.balance}*` : `ℹ️ *Wallet Updated*\nAdmin ne aapke wallet se *₹${Math.abs(res.adjusted)}* deduct kiye hain.\nNew Balance: *₹${res.balance}*`;
				tgApi('sendMessage', {
					chat_id: targetUid,
					text: userMsg,
					parse_mode: 'Markdown'
				}).catch(() => {});
			}
		};
		const renderMassCreditAmountPicker = async (chatId, messageId = null) => {
			const ids = await WalletRepo.getAllUserIds();
			adminPending.set(String(chatId), {
				action: 'await_mass_credit_amt'
			});
			const text = `🎁 *MASS CREDIT (ALL USERS)*\n\n` + `👥 *Total Eligible Users:* ${ids.length}\n\n` + `Aap ek click me sabhi users ke wallet me paise add kar sakte hain.\n\n` + `Neeche se **Quick Amount** select karein ya chat me custom amount likhein (e.g. \`25\`):`;
			const keyboard = [
				[{
					text: '➕ ₹5 Sabko',
					callback_data: 'adm_mass_amt_5',
					style: 'success'
				}, {
					text: '➕ ₹10 Sabko',
					callback_data: 'adm_mass_amt_10',
					style: 'success'
				}],
				[{
					text: '➕ ₹20 Sabko',
					callback_data: 'adm_mass_amt_20',
					style: 'success'
				}, {
					text: '➕ ₹50 Sabko',
					callback_data: 'adm_mass_amt_50',
					style: 'success'
				}],
				[{
					text: '➕ ₹100 Sabko',
					callback_data: 'adm_mass_amt_100',
					style: 'success'
				}],
				[{
					text: '🔙 Back to Admin',
					callback_data: 'adm_home',
					style: 'danger'
				}]
			];
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		const renderMassCreditConfirm = async (chatId, messageId, rawAmt) => {
			const amt = Math.abs(Number(rawAmt || 0));
			if (!amt || isNaN(amt) || amt <= 0) {
				await tgApi('sendMessage', {
					chat_id: chatId,
					text: '❌ Invalid amount. Positive number enter karein.'
				});
				return;
			}
			const ids = await WalletRepo.getAllUserIds();
			const totalDisbursed = Math.round(amt * ids.length * 100) / 100;
			adminPending.set(String(chatId), {
				action: 'await_mass_credit_confirm',
				amt
			});
			const text = `⚠️ *CONFIRM MASS WALLET CREDIT*\n\n` + `• *Amount per User:* ₹${amt}\n` + `• *Total Users:* ${ids.length}\n` + `• *Total Money Added:* ₹${totalDisbursed}\n\n` + `Kya aap confirm karte hain? Sabhi users ke wallet me ₹${amt} add ho jayenge aur sabko Telegram par message chala jayega.`;
			const keyboard = [
				[{
					text: `✅ Confirm & Send ₹${amt} to All (${ids.length})`,
					callback_data: `adm_mass_do_${amt}`,
					style: 'success'
				}],
				[{
					text: '❌ Cancel',
					callback_data: 'adm_home',
					style: 'danger'
				}]
			];
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		const executeMassCredit = async (chatId, messageId, rawAmt) => {
			const amt = Math.abs(Number(rawAmt || 0));
			adminPending.delete(String(chatId));
			if (!amt || isNaN(amt) || amt <= 0) return;
			await sendOrEdit(chatId, messageId, `⏳ *Processing Mass Credit...*\n\nDatabase me sabhi users ke wallet update ho rahe hain...`);
			const res = await WalletRepo.bulkCreditAllUsers(amt, `Admin Mass Credit (₹${amt})`);
			if (!res.success) {
				await sendOrEdit(chatId, messageId, `❌ Failed: ${res.error}`, [
					[{
						text: '🔙 Back to Admin',
						callback_data: 'adm_home',
						style: 'primary'
					}]
				]);
				return;
			}
			const totalUsers = res.count || 0;
			const totalDisbursed = Math.round(amt * totalUsers * 100) / 100;
			await sendOrEdit(chatId, messageId, `🎉 *MASS CREDIT SUCCESSFUL!*\n\n` + `• *Amount Added per User:* ₹${amt}\n` + `• *Wallets Updated:* ${totalUsers}\n` + `• *Total Money Added:* ₹${totalDisbursed}\n\n` + `📲 *Users ko background me notification bhejna shuru ho gaya hai...*`, [
				[{
					text: '👑 Admin Panel',
					callback_data: 'adm_home',
					style: 'primary'
				}]
			]);
			// Background notification loop (rate-limited batching)
			const targetIds = res.userIds || [];
			if (targetIds.length > 0) {
				(async () => {
					let sent = 0;
					let failed = 0;
					const BATCH_SIZE = 15;
					const notifyMsg = `🎁 *WALLET CREDITED!*\n\nAdmin ne aapke wallet me *₹${amt}* add kiye hain!\nAb aap Dark Toing se order karne ke liye apna wallet use kar sakte hain. 🚀`;
					for (let i = 0; i < targetIds.length; i += BATCH_SIZE) {
						const batch = targetIds.slice(i, i + BATCH_SIZE);
						await Promise.all(batch.map(async (targetId) => {
							try {
								await tgApi('sendMessage', {
									chat_id: targetId,
									text: notifyMsg,
									parse_mode: 'Markdown'
								});
								sent++;
							} catch (e) {
								const retryAfter = e?.response?.data?.parameters?.retry_after;
								if (retryAfter) {
									await new Promise((r) => setTimeout(r, (Number(retryAfter) + 1) * 1000));
									try {
										await tgApi('sendMessage', {
											chat_id: targetId,
											text: notifyMsg,
											parse_mode: 'Markdown'
										});
										sent++;
										return;
									} catch (e2) {}
								}
								failed++;
							}
						}));
						if (i + BATCH_SIZE < targetIds.length) {
							await new Promise((r) => setTimeout(r, 550));
						}
					}
					await tgApi('sendMessage', {
						chat_id: chatId,
						text: `📊 *MASS CREDIT NOTIFICATION REPORT*\n\n` + `• *Total Users:* ${targetIds.length}\n` + `• *Delivered:* ${sent}\n` + `• *Failed/Blocked:* ${failed}`,
						parse_mode: 'Markdown'
					}).catch(() => {});
				})();
			}
		};
		const renderUsersStatus = async (chatId, messageId, page = 1) => {
			const data = await WalletRepo.listUsers(page, 6, true);
			const userButtons = [];
			const lines = await Promise.all(
				(data.users || []).map(async (u, idx) => {
					const [accs, rep] = await Promise.all([
						AccountRepo.getAll(u.telegramUserId).catch(() => []),
						WalletRepo.getUserReport(u.telegramUserId).catch(() => null),
					]);
					const num = (data.page - 1) * 6 + idx + 1;
					const dep = rep ? rep.totalDeposited : Number(u.totalDeposited || 0);
					const spent = rep ? rep.totalSpent : 0;
					const latestUtr = rep?.deposits?.find((d) => d.utr)?.utr || '';
					userButtons.push({
						text: `🔍 ${num}. ${u.telegramUserId}`,
						callback_data: `adm_u_${u.telegramUserId}`,
						style: 'primary',
					});
					return (`${num}. \`${u.telegramUserId}\` — 💰Bal: *₹${Number(u.balance || 0)}* | 📥Dep: *₹${dep}* | 💸Spent: *₹${spent}* | 📦${Number(u.totalOrders || 0)} | 📱${(accs || []).length}` + (latestUtr ? `\n   🧾 Last UTR: \`${latestUtr}\`` : ''));
				}));
			const text = `👥 *ACTIVE / ORDERED USERS* (Page ${data.page}/${data.totalPages})\n` + `Showing: *${data.filteredCount}* / ${data.totalUsers} Users | Bal: *₹${data.totalBalance}* | Orders: *${data.totalOrders}*\n\n` + (lines.length ? lines.join('\n') : '_No active/ordered users yet._') + `\n\n_Tap any user or search by User ID / UTR below._`;
			const navRow = [];
			if (data.page > 1) navRow.push({
				text: '◀️ Prev',
				callback_data: `adm_users_${data.page - 1}`,
				style: 'primary'
			});
			if (data.page < data.totalPages) navRow.push({
				text: 'Next ▶️',
				callback_data: `adm_users_${data.page + 1}`,
				style: 'primary'
			});
			const keyboard = [];
			for (let i = 0; i < userButtons.length; i += 2) {
				keyboard.push(userButtons.slice(i, i + 2));
			}
			if (navRow.length) keyboard.push(navRow);
			keyboard.push([{
				text: '🔎 Search User ID',
				callback_data: 'adm_search_user',
				style: 'primary'
			}, {
				text: '🧾 Search by UTR',
				callback_data: 'adm_search_utr',
				style: 'primary'
			}, ]);
			keyboard.push([{
				text: '🔄 Refresh',
				callback_data: `adm_users_${data.page}`,
				style: 'success'
			}, {
				text: '🔙 Back to Admin',
				callback_data: 'adm_home',
				style: 'danger'
			}]);
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		const renderUserDetail = async (chatId, messageId, targetUid) => {
			const [rep, accs] = await Promise.all([
				WalletRepo.getUserReport(targetUid),
				AccountRepo.getAll(targetUid).catch(() => []),
			]);
			const depLines = rep.deposits.slice(0, 8).map((d, i) => {
				const dt = d.createdAt ? new Date(d.createdAt).toLocaleString('en-IN', {
					timeZone: 'Asia/Kolkata',
					day: '2-digit',
					month: '2-digit',
					hour: '2-digit',
					minute: '2-digit'
				}) : '';
				const utrTxt = d.utr ? `UTR: \`${d.utr}\`` : (d.description || 'Admin Credit');
				return `${i + 1}. +₹${d.amount} — ${utrTxt}${dt ? ` (${dt})` : ''}`;
			});
			const spentLines = rep.debits.slice(0, 8).map((d, i) => {
				const dt = d.createdAt ? new Date(d.createdAt).toLocaleString('en-IN', {
					timeZone: 'Asia/Kolkata',
					day: '2-digit',
					month: '2-digit',
					hour: '2-digit',
					minute: '2-digit'
				}) : '';
				const ordTxt = d.orderId ? `Order \`#${d.orderId}\`` : (d.description || 'Debit');
				return `${i + 1}. −₹${d.amount} — ${ordTxt}${dt ? ` (${dt})` : ''}`;
			});
			const text = `👤 *USER WALLET & UTR DETAILS*\n` + `• *User ID:* \`${rep.telegramUserId}\`\n` + `• *Balance:* ₹${rep.balance}\n` + `• *Total Deposited:* ₹${rep.totalDeposited}\n` + `• *Total Spent (Fees):* ₹${rep.totalSpent}\n` + `• *Total Orders:* ${rep.totalOrders} | *Accounts:* ${(accs || []).length}\n\n` + `📥 *DEPOSITS & UTRs:*\n${depLines.length ? depLines.join('\n') : '_No deposits yet._'}\n\n` + `💸 *SPENT / ORDER FEES:*\n${spentLines.length ? spentLines.join('\n') : '_No orders/debits yet._'}`;
			const keyboard = [
				[{
					text: '🔄 Refresh',
					callback_data: `adm_u_${rep.telegramUserId}`,
					style: 'success'
				}, {
					text: '👥 All Users',
					callback_data: 'adm_users_1',
					style: 'primary'
				}, ],
				[{
					text: '🔙 Back to Admin',
					callback_data: 'adm_home',
					style: 'danger'
				}],
			];
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		const renderUtrDetail = async (chatId, messageId, rawUtr) => {
			const cleanUtr = String(rawUtr || '').replace(/\s+/g, '').trim();
			const result = await WalletRepo.findByUtr(cleanUtr);
			if (!result) {
				await sendOrEdit(chatId, messageId, `❌ *UTR NOT FOUND*\n\n\`${cleanUtr}\` se koi deposit/transaction nahi mila.\n_Check karein ki UTR sahi hai ya abhi claim nahi hua hai._`,
					[
						[{
							text: '🧾 Search Another UTR',
							callback_data: 'adm_search_utr',
							style: 'primary'
						}, {
							text: '👥 All Users',
							callback_data: 'adm_users_1',
							style: 'primary'
						}],
						[{
							text: '🔙 Back to Admin',
							callback_data: 'adm_home',
							style: 'danger'
						}],
					]);
				return;
			}
			const {
				txn,
				wallet
			} = result;
			const dt = txn.createdAt ? new Date(txn.createdAt).toLocaleString('en-IN', {
				timeZone: 'Asia/Kolkata',
				day: '2-digit',
				month: '2-digit',
				year: 'numeric',
				hour: '2-digit',
				minute: '2-digit'
			}) : 'N/A';
			const text = `🧾 *UTR SEARCH RESULT*\n\n` + `• *UTR:* \`${txn.utr || cleanUtr}\`\n` + `• *Amount:* ₹${txn.amount}\n` + `• *Type:* ${txn.type}\n` + `• *Date:* ${dt}\n` + `• *Note:* ${txn.description || 'Deposit'}\n\n` + `👤 *USER DETAILS*\n` + `• *User ID:* \`${txn.telegramUserId}\`\n` + `• *Current Balance:* ₹${Number(wallet?.balance || 0)}\n` + `• *Total Deposited:* ₹${Number(wallet?.totalDeposited || 0)}\n` + `• *Total Orders:* ${Number(wallet?.totalOrders || 0)}`;
			const keyboard = [
				[{
					text: '👤 View User Details',
					callback_data: `adm_u_${txn.telegramUserId}`,
					style: 'success'
				}, {
					text: '🧾 Search Another',
					callback_data: 'adm_search_utr',
					style: 'primary'
				}],
				[{
					text: '👥 All Users',
					callback_data: 'adm_users_1',
					style: 'primary'
				}, {
					text: '🔙 Back to Admin',
					callback_data: 'adm_home',
					style: 'danger'
				}],
			];
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		const renderFeeSettings = async (chatId, messageId) => {
			const cfg = await SettingsRepo.get();
			adminPending.set(String(chatId), {
				action: 'await_fees'
			});
			const text = `⚙️ *ORDER FEE & MIN DEPOSIT*\n\n` + `• *Current Order Fee:* ₹${cfg.orderFee}\n` + `• *Current Min Deposit:* ₹${cfg.minDeposit}\n\n` + `Preset chunein **YA** chat me \`<orderFee> <minDeposit>\` likh kar bhejein (e.g. \`3 15\`):`;
			const keyboard = [
				[{
					text: 'Free (₹0 / ₹15)',
					callback_data: 'adm_setfee_0_15',
					style: 'success'
				}, {
					text: '₹3 / ₹15',
					callback_data: 'adm_setfee_3_15',
					style: 'primary'
				}, ],
				[{
					text: '₹5 / ₹20',
					callback_data: 'adm_setfee_5_20',
					style: 'primary'
				}, {
					text: '₹10 / ₹30',
					callback_data: 'adm_setfee_10_30',
					style: 'primary'
				}, ],
				[{
					text: '🔙 Back to Admin',
					callback_data: 'adm_home',
					style: 'danger'
				}],
			];
			await sendOrEdit(chatId, messageId, text, keyboard);
		};
		// Commands
		bot.command('seturl', async (ctx) => {
			const uid = String(ctx.from?.id || '');
			if (!isAdminUser(uid)) return;
			const parts = (ctx.message?.text || '').split(' ');
			if (parts.length > 1 && parts[1].startsWith('http')) {
				currentWebAppUrl = parts[1].trim();
				await syncMenuButton(currentWebAppUrl);
				await tgApi('sendMessage', {
					chat_id: uid,
					text: `✅ WebApp URL updated to:\n${currentWebAppUrl}`
				});
			} else {
				await tgApi('sendMessage', {
					chat_id: uid,
					text: 'Usage: /seturl https://your-new-url'
				});
			}
		});
		bot.command('admin', async (ctx) => {
			const uid = String(ctx.from?.id || '');
			if (!isAdminUser(uid)) {
				await tgApi('sendMessage', {
					chat_id: uid,
					text: '❌ Admin access required.'
				});
				return;
			}
			adminPending.delete(uid);
			await renderAdminHome(uid);
		});
		bot.command('setfee', async (ctx) => {
			const uid = String(ctx.from?.id || '');
			if (!isAdminUser(uid)) return;
			const parts = (ctx.message?.text || '').trim().split(/\s+/);
			if (parts.length < 3 || isNaN(Number(parts[1])) || isNaN(Number(parts[2]))) {
				await renderFeeSettings(uid, null);
				return;
			}
			const updated = await SettingsRepo.update({
				orderFee: Number(parts[1]),
				minDeposit: Number(parts[2])
			});
			await tgApi('sendMessage', {
				chat_id: uid,
				text: `✅ Settings Updated!\n• Order Fee: ₹${updated.orderFee}\n• Min Deposit: ₹${updated.minDeposit}`,
			});
		});
		bot.command('masscredit', async (ctx) => {
			const uid = String(ctx.from?.id || '');
			if (!isAdminUser(uid)) return;
			const parts = (ctx.message?.text || '').trim().split(/\s+/);
			const amt = parts[1] ? Number(parts[1]) : 0;
			if (!amt || isNaN(amt) || amt <= 0) {
				await renderMassCreditAmountPicker(uid, null);
				return;
			}
			await renderMassCreditConfirm(uid, null, amt);
		});
		bot.command('start', async (ctx) => {
			const tgUid = String(ctx.from?.id || 'default');
			adminPending.delete(tgUid);
			const rawText = String(ctx.message?.text || '');
			const startParam = String(ctx.match || rawText.split(/\s+/)[1] || '').trim();
			// Always record pending referral FIRST so Force Join never drops ref_ params.
			// Credit is only granted after IP & Device verification succeeds.
			const refMeta = {
				username: String(ctx.from?.username || ''),
				firstName: String(ctx.from?.first_name || ''),
			};
			if (startParam.startsWith('ref_')) {
				const refId = startParam.slice('ref_'.length).trim();
				if (refId && refId !== tgUid) {
					try {
						await BulkAccessRepo.recordPendingReferral(tgUid, refId, refMeta);
					} catch (e) {}
				}
			}
			const fc = await checkForceJoin(tgUid);
			if (!fc.configError && fc.channels && fc.channels.length > 0) {
				await handleRefereeChannelStatus(tgUid, fc.joined, refMeta);
			}
			if (!fc.joined) {
				await sendForceJoinPrompt(tgUid, null, fc.cfg, fc.channelUrl);
				return;
			}
			if (startParam.startsWith('track_')) {
				const trackOrderId = startParam.slice('track_'.length).trim();
				if (trackOrderId) {
					await sendTrackOrderCard(tgUid, tgUid, trackOrderId);
					return;
				}
			}
			if (!(await isUserDeviceVerified(tgUid))) {
				await sendVerifyPrompt(tgUid, null);
				return;
			}
			await sendStartMenu(tgUid, tgUid);
		});
		// Callback query router
		bot.on('callback_query', async (ctx) => {
			const cq = ctx.callbackQuery || ctx;
			const data = String(cq.data || '');
			const uid = String(cq.from?.id || ctx.from?.id || '');
			const chatId = String(cq.message?.chat?.id || uid);
			const messageId = cq.message?.message_id || null;
			try {
				if (data === 'fc_verify') {
					const fc = await checkForceJoin(uid);
					const uMeta = {
						username: String(cq.from?.username || ctx.from?.username || ''),
						firstName: String(cq.from?.first_name || ctx.from?.first_name || ''),
					};
					if (!fc.configError && fc.channels && fc.channels.length > 0) {
						await handleRefereeChannelStatus(uid, fc.joined, uMeta);
					}
					if (!fc.joined) {
						const alertMsg = fc.configError
							? '⚠️ Bot channel me Admin nahi hai ya channel ID galat hai. Please admin ko contact karein.'
							: (fc.missingChannels && fc.missingChannels.length > 0
								? `❌ Pehle sabhi channel join karein: ${fc.missingChannels.join(', ')}`
								: '❌ Pehle channel join karein!');
						if (ctx.answerCallbackQuery) {
							await ctx.answerCallbackQuery({
								text: alertMsg.slice(0, 190),
								show_alert: true
							}).catch(() => {});
						}
						return;
					}
					if (!(await isUserDeviceVerified(uid))) {
						await sendVerifyPrompt(chatId, messageId);
						return;
					}
					await sendStartMenu(chatId, uid, messageId);
				} else if (data === 'dev_verify_check') {
					if (!(await isUserDeviceVerified(uid))) {
						if (ctx.answerCallbackQuery) {
							await ctx.answerCallbackQuery({
								text: '⏳ Abhi device verify nahi hua hai. Pehle Verify Device & IP button par tap karein.',
								show_alert: true
							}).catch(() => {});
						}
						return;
					}
					await sendStartMenu(chatId, uid, messageId);
				} else if (data === 'view_accounts') {
					const accounts = await AccountRepo.getAll(uid);
					let text = '📱 *Saved Accounts:*\n\n';
					if (!accounts || accounts.length === 0) {
						text = '❌ No accounts saved yet. Open Dark Toing to add your first account.';
					} else {
						accounts.forEach((acc, i) => {
							text += `${i + 1}. +91 ${acc.phone} ${acc.isActive ? '⭐ *(Active)*' : ''}\n`;
						});
					}
					await tgApi('sendMessage', {
						chat_id: chatId,
						text,
						parse_mode: 'Markdown'
					});
				} else if (data === 'wallet_home') {
					walletPending.delete(uid);
					await renderWalletHome(chatId, uid, messageId);
				} else if (data === 'wallet_back_start') {
					walletPending.delete(uid);
					await sendStartMenu(chatId, uid, messageId);
				} else if (data.startsWith('track_ref_')) {
					const trackOrderId = data.slice('track_ref_'.length).trim();
					if (trackOrderId) {
						await sendTrackOrderCard(chatId, uid, trackOrderId, messageId);
					}
					if (ctx.answerCallbackQuery) {
						await ctx.answerCallbackQuery({
							text: '🔄 Status updated!'
						}).catch(() => {});
					}
				} else if (data === 'wallet_deposit') {
					await renderDepositPrompt(chatId, uid, messageId);
				} else if (data.startsWith('dep_can_')) {
					const depId = data.slice('dep_can_'.length);
					botDeposits.delete(depId);
					if (messageId) {
						await tgApi('deleteMessage', {
							chat_id: chatId,
							message_id: messageId
						}).catch(() => {});
					}
					await renderWalletHome(chatId, uid, null);
				} else if (data.startsWith('dep_chk_')) {
					const depId = data.slice('dep_chk_'.length);
					botDeposits.delete(depId);
					if (ctx.answerCallbackQuery) {
						await ctx.answerCallbackQuery({
							text: '🎉 Dark Toing is 100% free — no deposit needed!',
							show_alert: true
						}).catch(() => {});
					}
					return;
				} else if (false) {
					const session = null;
					if (!session) {
						return;
					}
					const bpRes = await BharatPeService.fetchTransactions(2);
					if (!bpRes.success) {
						if (ctx.answerCallbackQuery) {
							await ctx.answerCallbackQuery({
								text: `⚠️ ${bpRes.error || 'BharatPe API error'}`,
								show_alert: true
							}).catch(() => {});
						}
						return;
					}
					let matched = null;
					for (const t of (bpRes.transactions || [])) {
						if (t.status === 'SUCCESS' && t.type === 'PAYMENT_RECV' && Number(t.amount) === Number(session.amount) && Number(t.paymentTimestamp || 0) >= session.createdAt - 15000) {
							const already = await WalletRepo.isUtrClaimed(t.bankReferenceNo);
							if (!already) {
								matched = t;
								break;
							}
						}
					}
					if (!matched) {
						if (ctx.answerCallbackQuery) {
							await ctx.answerCallbackQuery({
								text: `⏳ Payment not received yet. Pay exact ₹${session.amount} and tap Check Payment again.`,
								show_alert: true
							}).catch(() => {});
						}
						return;
					}
					const creditRes = await WalletRepo.creditByUtr(uid, Number(matched.amount), String(matched.bankReferenceNo), `BharatPe Deposit (${depId})`);
					if (!creditRes.success) {
						if (ctx.answerCallbackQuery) {
							await ctx.answerCallbackQuery({
								text: `❌ ${creditRes.error}`,
								show_alert: true
							}).catch(() => {});
						}
						return;
					}
					botDeposits.delete(depId);
					if (ctx.answerCallbackQuery) {
						await ctx.answerCallbackQuery({
							text: `✅ ₹${matched.amount} added to wallet!`
						}).catch(() => {});
					}
					if (messageId) {
						await tgApi('deleteMessage', {
							chat_id: chatId,
							message_id: messageId
						}).catch(() => {});
					}
					await tgApi('sendMessage', {
						chat_id: chatId,
						text: `✅ <b>DEPOSIT CONFIRMED!</b>\n\n• <b>AMOUNT</b> : ₹${matched.amount}\n• <b>ORDER ID</b> : <code>${depId}</code>\n• <b>UTR</b> : <code>${matched.bankReferenceNo}</code>\n• <b>NEW BALANCE</b> : ₹${creditRes.balance}`,
						parse_mode: 'HTML',
						reply_markup: {
							inline_keyboard: [
								[{
									text: '🚀 Open Dark Toing',
									web_app: {
										url: currentWebAppUrl
									},
									style: 'success'
								}],
								[{
									text: '👛 Wallet',
									callback_data: 'wallet_home',
									style: 'primary'
								}],
							],
						},
					});
				} else if (data === 'tools_menu') {
					await tgApi('sendMessage', {
						chat_id: chatId,
						text: '⚡ *Tools Menu*\n\nPlease launch the Mini App using *🚀 Open Dark Toing* to access Referral Claimer, Scratch Cards, and Cart tools.',
						parse_mode: 'Markdown',
					});
				} else if (data === 'bulk_login_cancel') {
					bulkLoginPending.delete(uid);
					await sendStartMenu(chatId, uid, messageId);
				} else if (data === 'bulk_login_request') {
					const u = ctx.from || ctx.callbackQuery?.from || {};
					const displayName = [u.first_name, u.last_name].filter(Boolean).join(' ') || 'User';
					const usernameTxt = u.username ? `@${u.username}` : 'No username';
					const curLim = await BulkAccessRepo.getEffectiveLimit(uid, false);
					const adminIds = getAdminIds();
					await Promise.all(adminIds.map((aid) =>
						tgApi('sendMessage', {
							chat_id: aid,
							text: `🙋 *BULK LOGIN ACCESS REQUEST*\n\n• *User:* ${displayName} (${usernameTxt})\n• *User ID:* \`${uid}\`\n• *Current Limit:* ${curLim.maxJson} JSON${curLim.isCustom ? ` (Rem: ${curLim.remaining} • ${formatRemaining(curLim.expiresAt)})` : ' (Default)'}`,
							parse_mode: 'Markdown',
							reply_markup: {
								inline_keyboard: [[{
									text: '✅ Approve / Set Limit',
									callback_data: `adm_blk_usr_${uid}`,
									style: 'success'
								}]]
							}
						}).catch(() => {})
					));
					await sendOrEdit(chatId, messageId,
						`✅ *Request Sent!*\n\nAapki Bulk Login access request Admin ko bhej di gayi hai.\nJaise hi approve hogi, aapko Telegram par notification mil jayega.`,
						[[{ text: '🔙 Back', callback_data: 'bulk_login_cancel', style: 'primary' }]]
					);
				} else if (data === 'bulk_refer_home') {
					if (!(await isUserDeviceVerified(uid))) {
						await sendVerifyPrompt(chatId, messageId);
						return;
					}
					const botUsername = String(process.env.BOT_USERNAME || 'Toingpro_bot').replace(/^@/, '');
					const refLink = `https://t.me/${botUsername}?start=ref_${uid}`;
					const stats = await BulkAccessRepo.getReferStats(uid);
					const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${encodeURIComponent('Dark Toing Bot join karo aur verified referral rewards claim karo!')}`;
					const text = `🎁 *REFER & EARN*\n\n` +
						`Apna link dosto ke saath share karein.\nHar *verified device refer* par aapko **+1 Reward Point** milega!\n_(No multi-refer: duplicate device ya IP par credit nahi milega. Channel leave karne par 1 point deduct hoga, rejoin par wapas milega.)_\n\n` +
						`• *Active Total Refers:* ${stats.referCount}\n` +
						`• *Used for Rewards:* ${stats.spentReferPoints}\n` +
						`• *Unspent Points:* ${stats.availablePoints}\n\n` +
						`🔗 *Your Link:*\n\`${refLink}\``;
					await sendOrEdit(chatId, messageId, text, [
						[{ text: '🎁 Claim Rewards', callback_data: 'rewards_home', style: 'success' }],
						[{ text: '📲 Share Link', url: shareUrl, style: 'primary' }],
						[{ text: '🔙 Main Menu', callback_data: 'bulk_login_cancel', style: 'danger' }],
					]);
				} else if (data === 'rewards_home') {
					if (!(await isUserDeviceVerified(uid))) {
						await sendVerifyPrompt(chatId, messageId);
						return;
					}
					await renderRewardsHome(chatId, uid, messageId);
				} else if (data.startsWith('rew_claim_')) {
					if (!(await isUserDeviceVerified(uid))) {
						await sendVerifyPrompt(chatId, messageId);
						return;
					}
					const catId = data.slice('rew_claim_'.length).trim();
					const cat = await StockRepo.getCategory(catId);
					if (!cat || !cat.active) {
						if (ctx.answerCallbackQuery) {
							await ctx.answerCallbackQuery({ text: '❌ Ye reward ab available nahi hai.', show_alert: true }).catch(() => {});
						}
						await renderRewardsHome(chatId, uid, messageId);
						return;
					}
					if (cat.availableCount <= 0) {
						if (ctx.answerCallbackQuery) {
							await ctx.answerCallbackQuery({ text: '❌ Out of stock! Abhi stock khatam hai.', show_alert: true }).catch(() => {});
						}
						await renderRewardsHome(chatId, uid, messageId);
						return;
					}
					const spend = await BulkAccessRepo.spendReferPoints(uid, cat.referCost);
					if (!spend.ok) {
						if (ctx.answerCallbackQuery) {
							await ctx.answerCallbackQuery({
								text: `❌ Kam se kam ${cat.referCost} verified refer points chahiye (Aapke paas: ${spend.availablePoints}).`,
								show_alert: true
							}).catch(() => {});
						}
						return;
					}
					const item = await StockRepo.claimOneItem(cat.id, uid);
					if (!item) {
						await BulkAccessRepo.refundReferPoints(uid, cat.referCost);
						if (ctx.answerCallbackQuery) {
							await ctx.answerCallbackQuery({ text: '❌ Stock just khatam ho gaya! Points refund kar diye gaye.', show_alert: true }).catch(() => {});
						}
						await renderRewardsHome(chatId, uid, messageId);
						return;
					}
					const safeSlug = cat.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 30) || 'reward';
					const filename = `${safeSlug}_${Date.now()}.json`;
					await tgSendDocument(
						chatId,
						filename,
						item.payload,
						`🎉 REWARD CLAIMED: ${cat.name}\n⚠️ Instant use only!\n• Cost: ${cat.referCost} verified refer(s)\n• Remaining Points: ${spend.availablePoints}`,
						'application/json'
					);
					if (ctx.answerCallbackQuery) {
						await ctx.answerCallbackQuery({ text: '✅ Reward claimed! JSON file bhej di gayi hai.', show_alert: true }).catch(() => {});
					}
					await renderRewardsHome(chatId, uid, messageId);
				} else if (data === 'bulk_login_start') {
					const lim = await BulkAccessRepo.getEffectiveLimit(uid, isAdminUser(uid));
					bulkLoginPending.set(uid, {
						createdAt: Date.now()
					});
					const bonusNote = lim.bonusJson > 0 ? ` + *${lim.bonusJson} Bonus*` : '';
					const limLine = lim.isUnlimited
						? `• *Your Limit:* Unlimited (Admin)`
						: (lim.isCustom
							? `• *Your Limit:* ${lim.maxJson} JSON${bonusNote} (*Remaining:* ${lim.remaining} • ${formatRemaining(lim.expiresAt)})`
							: `• *Your Limit:* ${lim.maxJson} JSON per file${bonusNote} (*Total:* ${lim.remaining})`);
					const kb = [];
					if (!lim.isUnlimited) {
						kb.push([{
							text: '🎁 Refer & Earn',
							callback_data: 'bulk_refer_home',
							style: 'success'
						}, {
							text: '🙋 Request Access',
							callback_data: 'bulk_login_request',
							style: 'primary'
						}]);
					}
					kb.push([{
						text: '🔙 Cancel',
						callback_data: 'bulk_login_cancel',
						style: 'danger'
					}]);
					await sendOrEdit(chatId, messageId,
						`📥 *BULK LOGIN*\n\n${limLine}\n\nApni \`.json\` ya \`.txt\` file send karein.\n\n• Sirf *NAVI ON* ya *FC ₹50+* accounts Mini App me save honge.\n• Alag files (*Both / NAVI / FC / No Offer*) mil jayengi.`,
						kb
					);
				} else if (data === 'bulk_export_start') {
					const accounts = await AccountRepo.getAll(uid);
					if (!accounts || accounts.length === 0) {
						await tgApi('sendMessage', {
							chat_id: chatId,
							text: '❌ Koi saved account nahi mila export karne ke liye.',
						});
					} else {
						const exported = accounts.map((acc) => {
							const rs = acc.rawSession || {};
							return {
								mobile: String(acc.phone || rs.mobile || rs.phone || ''),
								name: String(acc.userName || rs.name || ''),
								token: String(acc.token || rs.token || ''),
								sid: String(rs.sid || ''),
								tid: String(acc.tid || rs.tid || ''),
								deviceId: String(rs.deviceId || rs.deviceid || ''),
								customerId: String(acc.userId || rs.customerId || rs.userId || ''),
							};
						});
						const filename = `TOTAL_${exported.length}ACCOUNTS_SESSIONS.json`;
						const content = JSON.stringify(exported, null, 2);
						await tgSendDocument(chatId, filename, content, `🎉 YOUR EXPORTED ${exported.length} ACCOUNTS SESSIONS !`, 'application/json');
					}
				} else if (data.startsWith('adm_')) {
					if (!isAdminUser(uid)) {
						if (ctx.answerCallbackQuery) {
							await ctx.answerCallbackQuery({
								text: '❌ Admin only',
								show_alert: true
							}).catch(() => {});
						}
						return;
					}
					if (data === 'adm_home') {
						adminPending.delete(uid);
						await renderAdminHome(chatId, messageId);
					} else if (data === 'adm_to_start') {
						adminPending.delete(uid);
						await sendStartMenu(chatId, uid, messageId);
					} else if (data === 'adm_channel') {
						adminPending.delete(uid);
						await renderChannelSetup(chatId, messageId);
					} else if (data === 'adm_toggle_fj' || data === 'adm_toggle_fj_from_ch') {
						const cur = await SettingsRepo.get();
						if (!cur.forceJoinEnabled && !cur.forceJoinChannel) {
							await renderChannelSetup(chatId, messageId);
						} else {
							await SettingsRepo.update({
								forceJoinEnabled: !cur.forceJoinEnabled
							});
							if (data === 'adm_toggle_fj_from_ch') {
								await renderChannelSetup(chatId, messageId);
							} else {
								await renderAdminHome(chatId, messageId);
							}
						}
					} else if (data === 'adm_set_channel') {
						adminPending.set(uid, {
							action: 'await_channel'
						});
						await sendOrEdit(chatId, messageId, `📝 *SET FORCE JOIN CHANNEL*\n\nChat me apna channel bhejein:\n• Public channel: \`@mychannel\`\n• Private channel: \`-1001234567890 https://t.me/+InviteLink\`\n\n_(Bot ko channel me Admin banana na bhoolein)_`,
							[
								[{
									text: '🔙 Cancel',
									callback_data: 'adm_channel',
									style: 'danger'
								}]
							]);
					} else if (data === 'adm_wallet_add') {
						await renderWalletUserPicker(chatId, messageId, 'add');
					} else if (data === 'adm_wallet_ded') {
						await renderWalletUserPicker(chatId, messageId, 'ded');
					} else if (data === 'adm_mass_credit') {
						await renderMassCreditAmountPicker(chatId, messageId);
					} else if (data.startsWith('adm_mass_amt_')) {
						const amt = data.replace('adm_mass_amt_', '');
						await renderMassCreditConfirm(chatId, messageId, amt);
					} else if (data.startsWith('adm_mass_do_')) {
						const amt = data.replace('adm_mass_do_', '');
						await executeMassCredit(chatId, messageId, amt);
					} else if (data.startsWith('adm_w_user_')) {
						const parts = data.split('_'); // adm_w_user_<mode>_<targetUid>
						const mode = parts[3];
						const targetUid = parts.slice(4).join('_');
						await renderWalletAmountPicker(chatId, messageId, mode, targetUid);
					} else if (data.startsWith('adm_w_amt_')) {
						const parts = data.split('_'); // adm_w_amt_<mode>_<targetUid>_<amt>
						const mode = parts[3];
						const amt = parts[parts.length - 1];
						const targetUid = parts.slice(4, -1).join('_');
						await executeWalletAdjust(chatId, messageId, mode, targetUid, amt);
					} else if (data === 'adm_fees') {
						await renderFeeSettings(chatId, messageId);
					} else if (data.startsWith('adm_setfee_')) {
						const [, , fee, minDep] = data.split('_');
						adminPending.delete(uid);
						await SettingsRepo.update({
							orderFee: Number(fee),
							minDeposit: Number(minDep)
						});
						await renderAdminHome(chatId, messageId);
					} else if (data === 'adm_broadcast') {
						const ids = await WalletRepo.getAllUserIds();
						adminPending.set(uid, {
							action: 'await_broadcast'
						});
						await sendOrEdit(chatId, messageId, `📢 *BROADCAST MESSAGE*\n\nTotal Bot Users: *${ids.length}*\n\nAb woh message bhejein (Text, Photo, Video, ya Forward) jo aap sabhi users ko bhejna chahte hain:`, [
							[{
								text: '🔙 Cancel',
								callback_data: 'adm_home',
								style: 'danger'
							}]
						]);
					} else if (data === 'adm_search_user') {
						adminPending.set(uid, {
							action: 'await_user_search'
						});
						await sendOrEdit(chatId, messageId, '🔎 *SEARCH USER BY ID*\n\nTelegram User ID bhejein (e.g. `1649428638`):', [
							[{
								text: '🔙 Back to Users',
								callback_data: 'adm_users_1',
								style: 'danger'
							}],
						]);
					} else if (data === 'adm_search_utr') {
						adminPending.set(uid, {
							action: 'await_utr_search'
						});
						await sendOrEdit(chatId, messageId, '🧾 *SEARCH BY UTR*\n\nUTR / RRN number bhejein (e.g. `671461991098`):', [
							[{
								text: '🔙 Back to Users',
								callback_data: 'adm_users_1',
								style: 'danger'
							}],
						]);
					} else if (data.startsWith('adm_users_')) {
						adminPending.delete(uid);
						const page = Number(data.replace('adm_users_', '')) || 1;
						await renderUsersStatus(chatId, messageId, page);
					} else if (data.startsWith('adm_u_')) {
						adminPending.delete(uid);
						const targetUid = data.slice('adm_u_'.length);
						await renderUserDetail(chatId, messageId, targetUid);
					} else if (data === 'adm_bulk_home') {
						await renderBulkLimitsHome(chatId, messageId);
					} else if (data === 'adm_bulk_def') {
						const cur = await SettingsRepo.get();
						adminPending.set(uid, { action: 'await_bulk_default' });
						await sendOrEdit(chatId, messageId,
							`✏️ *SET DEFAULT BULK LOGIN LIMIT*\n\n• *Current Default:* ${cur.defaultBulkLimit} JSON\n\nNayi default limit number bhejein (e.g. \`5\`, \`10\`, \`20\`):`,
							[[{ text: '🔙 Cancel', callback_data: 'adm_bulk_home', style: 'danger' }]]
						);
					} else if (data === 'adm_bulk_grant') {
						adminPending.set(uid, { action: 'await_bulk_uid' });
						await sendOrEdit(chatId, messageId,
							`➕ *GRANT BULK LOGIN ACCESS*\n\nUser ka *Telegram User ID* chat me bhejein:`,
							[[{ text: '🔙 Cancel', callback_data: 'adm_bulk_home', style: 'danger' }]]
						);
					} else if (data === 'adm_bulk_list') {
						await renderBulkActiveList(chatId, messageId);
					} else if (data.startsWith('adm_blk_usr_')) {
						const targetUid = data.slice('adm_blk_usr_'.length);
						await renderBulkGrantPicker(chatId, messageId, targetUid);
					} else if (data.startsWith('adm_blk_rev_')) {
						const targetUid = data.slice('adm_blk_rev_'.length);
						await BulkAccessRepo.revoke(targetUid);
						await sendOrEdit(chatId, messageId,
							`🗑 Custom Bulk Login access revoked for \`${targetUid}\`. Ab user default limit par hai.`,
							[[{ text: '🔐 Back to Bulk Limits', callback_data: 'adm_bulk_home', style: 'primary' }]]
						);
					} else if (data.startsWith('adm_blk_p_')) {
						const rest = data.slice('adm_blk_p_'.length);
						const m = rest.match(/^(.+)_(\d+)_(\d+)$/);
						if (m) {
							await executeBulkGrant(chatId, messageId, m[1], Number(m[2]), Number(m[3]));
						}
					} else if (data === 'adm_stock_home') {
						await renderStockHome(chatId, messageId);
					} else if (data === 'adm_stk_new') {
						adminPending.set(uid, { action: 'await_stk_name' });
						await sendOrEdit(chatId, messageId,
							`➕ <b>CREATE STOCK NAME</b>\n\nNaya stock name chat me bhejein.\nOptional cost dene ke liye <code>Name | Cost</code> bhejein:\n• Example: <code>Toing ₹50 FC</code>\n• Example: <code>Toing Fresh JSON | 2</code>`,
							[[{ text: '🔙 Cancel', callback_data: 'adm_stock_home', style: 'danger' }]],
							'HTML'
						);
					} else if (data.startsWith('adm_stk_cat_')) {
						const catId = data.slice('adm_stk_cat_'.length).trim();
						await renderStockCategory(chatId, messageId, catId);
					} else if (data.startsWith('adm_stk_add_')) {
						const catId = data.slice('adm_stk_add_'.length).trim();
						const cat = await StockRepo.getCategory(catId);
						if (!cat) {
							await renderStockHome(chatId, messageId);
						} else {
							adminPending.set(uid, { action: 'await_stk_json', catId: cat.id });
							await sendOrEdit(chatId, messageId,
								`➕ <b>ADD STOCK: ${escapeHtml(cat.name)}</b>\n\nAb apna <b>Toing JSON</b> paste karein YA <code>.json</code> / <code>.txt</code> file upload karein.\n\n• Single JSON object <code>{...}</code>\n• JSON array <code>[{...},{...}]</code>\n• Multiple JSONs (newline ya concatenated)`,
								[[{ text: '🔙 Cancel', callback_data: `adm_stk_cat_${cat.id}`, style: 'danger' }]],
								'HTML'
							);
						}
					} else if (data.startsWith('adm_stk_cost_')) {
						const catId = data.slice('adm_stk_cost_'.length).trim();
						const cat = await StockRepo.getCategory(catId);
						if (!cat) {
							await renderStockHome(chatId, messageId);
						} else {
							adminPending.set(uid, { action: 'await_stk_cost', catId: cat.id });
							await sendOrEdit(chatId, messageId,
								`🎯 <b>SET REFER COST: ${escapeHtml(cat.name)}</b>\n\nCurrent Cost: <b>${cat.referCost}</b> verified refer(s)\n\nNaya number bhejein (e.g. <code>1</code>, <code>2</code>, <code>3</code>):`,
								[[{ text: '🔙 Cancel', callback_data: `adm_stk_cat_${cat.id}`, style: 'danger' }]],
								'HTML'
							);
						}
					} else if (data.startsWith('adm_stk_del_yes_')) {
						const catId = data.slice('adm_stk_del_yes_'.length).trim();
						await StockRepo.deleteCategory(catId);
						await renderStockHome(chatId, messageId);
					} else if (data.startsWith('adm_stk_del_')) {
						const catId = data.slice('adm_stk_del_'.length).trim();
						const cat = await StockRepo.getCategory(catId);
						if (!cat) {
							await renderStockHome(chatId, messageId);
						} else {
							await sendOrEdit(chatId, messageId,
								`⚠️ <b>DELETE STOCK: ${escapeHtml(cat.name)}?</b>\n\nIsse category aur uske <b>${cat.availableCount}</b> unclaimed JSON items delete ho jayenge.`,
								[
									[{ text: '✅ Yes, Delete', callback_data: `adm_stk_del_yes_${cat.id}`, style: 'danger' }],
									[{ text: '🔙 Cancel', callback_data: `adm_stk_cat_${cat.id}`, style: 'primary' }],
								],
								'HTML'
							);
						}
					}
				}
			} catch (err) {
				console.error('[Telegram Bot Callback Error]:', err.message);
			}
			if (ctx.answerCallbackQuery) {
				await ctx.answerCallbackQuery().catch(() => {});
			}
		});
		const tgSendDocument = async (chatId, filename, content, caption = '', mimeType = 'text/plain') => {
			for (let attempt = 0; attempt < 2; attempt++) {
				try {
					const form = new FormData();
					form.append('chat_id', String(chatId));
					if (caption) form.append('caption', caption);
					form.append('document', new Blob([content], {
						type: mimeType
					}), filename);
					const res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
						method: 'POST',
						body: form,
					});
					return await res.json();
				} catch (err) {
					if (attempt === 1) throw err;
					await new Promise((r) => setTimeout(r, 1200));
				}
			}
		};
		const parseSessionEntries = (rawText) => {
			const cleaned = String(rawText || '').trim();
			if (!cleaned) return [];
			// 1. Standard JSON (array, single object, or wrapper)
			try {
				const parsed = JSON.parse(cleaned);
				if (Array.isArray(parsed)) return parsed.filter((x) => x && typeof x === 'object');
				if (parsed && typeof parsed === 'object') {
					if (Array.isArray(parsed.accounts)) return parsed.accounts.filter((x) => x && typeof x === 'object');
					if (Array.isArray(parsed.sessions)) return parsed.sessions.filter((x) => x && typeof x === 'object');
					return [parsed];
				}
			} catch (e) {}
			// 2. Line-by-line JSON (NDJSON)
			const out = [];
			const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
			for (const line of lines) {
				try {
					const obj = JSON.parse(line.replace(/,\s*$/, ''));
					if (obj && typeof obj === 'object') out.push(obj);
				} catch (e) {}
			}
			if (out.length > 0) return out;
			// 3. Concatenated JSON objects ({...}{...})
			let depth = 0;
			let start = -1;
			let inStr = false;
			let esc = false;
			for (let i = 0; i < cleaned.length; i++) {
				const ch = cleaned[i];
				if (esc) {
					esc = false;
					continue;
				}
				if (ch === '\\' && inStr) {
					esc = true;
					continue;
				}
				if (ch === '"') {
					inStr = !inStr;
					continue;
				}
				if (inStr) continue;
				if (ch === '{') {
					if (depth === 0) start = i;
					depth++;
				} else if (ch === '}') {
					depth--;
					if (depth === 0 && start !== -1) {
						try {
							const obj = JSON.parse(cleaned.slice(start, i + 1));
							if (obj && typeof obj === 'object') out.push(obj);
						} catch (e) {}
						start = -1;
					}
				}
			}
			return out;
		};
		const isTidExpired = (tid) => {
			try {
				const parts = String(tid || '').split('.');
				if (parts.length < 2) return false;
				const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
				if (payload?.exp && Number(payload.exp) * 1000 < Date.now()) return true;
			} catch (e) {}
			return false;
		};
		const processBulkLogin = async (chatId, uid, rawText) => {
			const entries = parseSessionEntries(rawText);
			if (entries.length === 0) {
				await tgApi('sendMessage', {
					chat_id: chatId,
					text: '❌ Koi valid JSON account nahi mila is file me. Please sahi `.json` ya `.txt` file bhejein.',
					parse_mode: 'Markdown',
				});
				return;
			}
			// Enforce Bulk Login limit (default or admin-granted custom plan)
			const lim = await BulkAccessRepo.getEffectiveLimit(uid, isAdminUser(uid));
			if (!lim.isUnlimited && entries.length > lim.remaining) {
				await tgApi('sendMessage', {
					chat_id: chatId,
					text: `⚠️ *BULK LOGIN LIMIT EXCEEDED!*\n\n• *File me JSON:* ${entries.length}\n• *Aapki Remaining Limit:* ${lim.remaining} JSON${lim.isCustom ? ` (${formatRemaining(lim.expiresAt)})` : ' (Default Limit)'}\n\nZyada JSON check karne ke liye Admin se access request karein:`,
					parse_mode: 'Markdown',
					reply_markup: {
						inline_keyboard: [[{
							text: '🙋 Request More Access',
							callback_data: 'bulk_login_request',
							style: 'success'
						}]]
					}
				});
				return;
			}
			if (!lim.isUnlimited && (lim.isCustom || lim.bonusJson > 0)) {
				await BulkAccessRepo.consume(uid, entries.length);
			}
			const statusMsg = await tgApi('sendMessage', {
				chat_id: chatId,
				text: `⏳ Checking *${entries.length}* accounts...\n\n• Live: 0\n• Dead / Failed: 0`,
				parse_mode: 'Markdown',
			});
			const statusMsgId = statusMsg?.result?.message_id || null;
			const existingActive = await AccountRepo.getActive(uid);
			let setFirstActive = !existingActive;
			let liveCount = 0;
			let savedCount = 0;
			let naviCount = 0;
			let fcCount = 0;
			let unknownCount = 0;
			let unknownSampleErr = '';
			let checked = 0;
			const failed = [];
			const offerLines = [];
			const naviOnJson = [];
			const fcActiveJson = [];
			const bothOffersJson = [];
			const noOfferJson = [];
			const BATCH_SIZE = 3;
			for (let i = 0; i < entries.length; i += BATCH_SIZE) {
				const batch = entries.slice(i, i + BATCH_SIZE);
				await Promise.all(batch.map(async (entry) => {
					const phone = String(entry.mobile || entry.phone || entry.phoneNumber || '').replace(/\D/g, '').slice(-10);
					let tid = String(entry.tid || '').trim();
					const token = String(entry.token || '').trim();
					let sid = String(entry.sid || '').trim();
					const deviceId = String(entry.deviceId || entry.deviceid || '').trim();
					const customerId = String(entry.customerId || entry.customer_id || entry.userId || entry.user_id || '').trim();
					const userName = String(entry.name || entry.userName || 'Toing User').trim() || 'Toing User';
					if (!phone || !tid || !token) {
						failed.push(`${phone || 'UNKNOWN'} — missing mobile/tid/token`);
						checked++;
						return;
					}
					try {
						if (typeof SwiggyService.ensureToingSession === 'function') {
							const upg = await SwiggyService.ensureToingSession({ tid, token, sid, deviceId });
							if (upg?.upgraded && upg.tid) {
								tid = upg.tid;
								sid = upg.sid || sid;
							}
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
								request_contexts: []
							},
							cartLatLong: {
								lat: 23.2571349,
								lng: 77.4606519
							},
							cart_saved_preferences: {
								is_cutlery_opted: 'false',
								is_free_cash_opted: 'true'
							},
							cutleryComments: '',
							address_id: '',
							restaurantId: '794529',
							parent_restaurant_id: '794529',
							restaurantName: "La Pino'z Pizza",
							couponCode: 'NAVIUPINEW',
							cartItems: [{
								menu_item_id: '128653439',
								quantity: 1,
								addons: [],
								variants: [],
								cost: 13900
							}],
						};
						let upd = null;
						let isDead = false;
						let lastErr = '';
						for (let attempt = 0; attempt < 2; attempt++) {
							upd = await SwiggyService.runWithSession({
									sid,
									deviceId,
									customerId,
									userId: customerId
								},
								() => SwiggyService.updateCart(checkPayload, tid, token, customerId));
							if (upd?.success && upd?.data?.data) break;
							const errRaw = typeof upd?.error === 'string' ? upd.error : JSON.stringify(upd?.error || upd?.data || '');
							lastErr = String(upd?.data?.statusMessage || upd?.error?.statusMessage || errRaw).slice(0, 80);
							if (/unauthorized|unauthenticated|session.*expired|invalid.*token|please\s*login/i.test(errRaw) || upd?.data?.statusCode === 401) {
								isDead = true;
								break;
							}
							if (attempt === 0) await new Promise((r) => setTimeout(r, 1500));
						}
						if (isDead) {
							failed.push(`${phone} — session dead/expired`);
							checked++;
							return;
						}
						if (!upd?.success || !upd?.data?.data) {
							// Fallback check via profile endpoint before marking dead
							let profOk = false;
							try {
								const profRes = await axios.get('https://profile.swiggy.com/api/v1/referrer/check', {
									headers: {
										'user-agent': 'Swiggy-Android',
										'x-channel': 'toing-app',
										accept: 'application/json',
										tid,
										token
									},
									timeout: 10000,
								});
								if (profRes?.data?.statusCode === 0) profOk = true;
							} catch (pe) {
								const st = pe?.response?.status;
								if (st === 401 || st === 403) {
									failed.push(`${phone} — session dead/expired (${st})`);
									checked++;
									return;
								}
							}
							if (!profOk) {
								failed.push(`${phone} — ${lastErr || 'verification failed'}`);
								checked++;
								return;
							}
						}
						const sessionObj = {
							mobile: phone,
							name: userName,
							token,
							sid,
							tid,
							deviceId,
							customerId,
						};
						liveCount++;
						const d = upd?.data?.data || {};
						let shouldSave = false;
						if (d.order_total !== undefined) {
							const hasNavi = Number(d.coupon_discount_total || 0) > 0 && d.is_coupon_valid !== 0;
							const fcAmt = Math.max(0, Math.round(Number(d.trade_discount_reward_amount || 0)));
							if (hasNavi) {
								naviCount++;
								naviOnJson.push(sessionObj);
							}
							if (fcAmt >= 50) {
								fcCount++;
								fcActiveJson.push(sessionObj);
							}
							if (hasNavi && fcAmt >= 50) {
								bothOffersJson.push(sessionObj);
							}
							if (!hasNavi && fcAmt < 50) {
								noOfferJson.push(sessionObj);
							}
							// Only save accounts with NAVI offer OR ₹50 Free Cash to bot/mini-app
							shouldSave = hasNavi || fcAmt >= 50;
							offerLines.push(`${phone} | NAVI: ${hasNavi ? 'ON (-₹' + Math.round(Number(d.coupon_discount_total)) + ')' : 'OFF'} | FC: ₹${fcAmt}${shouldSave ? ' | SAVED' : ' | SKIPPED'}`);
						} else {
							unknownCount++;
							if (!unknownSampleErr && lastErr) unknownSampleErr = lastErr;
							offerLines.push(`${phone} | NAVI: UNKNOWN | FC: UNKNOWN | ERROR: ${lastErr || 'cart check failed'}`);
						}
						if (shouldSave) {
							const makeActive = setFirstActive;
							if (makeActive) setFirstActive = false;
							await AccountRepo.saveOrUpdate({
								telegramUserId: uid,
								phone,
								tid,
								token,
								userId: customerId,
								userName,
								isActive: makeActive,
								rawSession: sessionObj,
							});
							savedCount++;
						}
					} catch (e) {
						failed.push(`${phone} — ${e.message || 'check failed'}`);
					}
					checked++;
				}));
				if (i + BATCH_SIZE < entries.length) {
					await new Promise((r) => setTimeout(r, 600));
				}
				if (statusMsgId && (checked % 15 === 0 || checked === entries.length)) {
					await tgApi('editMessageText', {
						chat_id: chatId,
						message_id: statusMsgId,
						text: `⏳ Checking *${checked}/${entries.length}* accounts...\n\n• ✅ Added (NAVI/FC50): ${savedCount}\n• 🎟 NAVI ON: ${naviCount} | ⚡ FC: ${fcCount}\n• ❌ Dead / Failed: ${failed.length}`,
						parse_mode: 'Markdown',
					}).catch(() => {});
				}
			}
			const unknownLine = unknownCount > 0 ? `\n• *⚠️ Offer Check Failed (Cart API):* ${unknownCount}` : '';
			const unknownNote = unknownCount > 0 && unknownSampleErr ? `\n\n⚠️ *Cart API Error:* \`${unknownSampleErr.replace(/`/g, "'")}\`` : '';
			const summaryText = `✅ *BULK LOGIN COMPLETE!*\n\n• *Total Checked:* ${entries.length}\n• *Live Checked:* ${liveCount}\n• *✅ Added to Mini App (NAVI/FC50):* ${savedCount}\n• *🔥 Both (NAVI + FC50):* ${bothOffersJson.length}\n• *🎟 NAVI ON:* ${naviCount}\n• *⚡ FC Active:* ${fcCount}\n• *🚫 Skipped (No Offer / Used):* ${noOfferJson.length}${unknownLine}\n• *Dead / Failed:* ${failed.length}${unknownNote}`;
			if (statusMsgId) {
				await tgApi('editMessageText', {
					chat_id: chatId,
					message_id: statusMsgId,
					text: summaryText,
					parse_mode: 'Markdown',
				}).catch(() => {});
			} else {
				await tgApi('sendMessage', {
					chat_id: chatId,
					text: summaryText,
					parse_mode: 'Markdown',
				});
			}
			if (offerLines.length > 0) {
				await tgSendDocument(chatId, 'bulk_login_offers.txt', offerLines.join('\n'), `📊 OFFER CHECK REPORT (${liveCount} LIVE | NAVI: ${naviCount} | FC: ${fcCount})`, 'text/plain');
			}
			if (bothOffersJson.length > 0) {
				await tgSendDocument(chatId, `NAVI_FC50_BOTH_${bothOffersJson.length}_SESSIONS.json`, JSON.stringify(bothOffersJson, null, 2), `🔥 BOTH NAVI + FC50 — ${bothOffersJson.length} ACCOUNTS`, 'application/json');
			}
			if (naviOnJson.length > 0) {
				await tgSendDocument(chatId, `NAVI_ON_${naviOnJson.length}_SESSIONS.json`, JSON.stringify(naviOnJson, null, 2), `🎟 NAVI ON — ${naviOnJson.length} ACCOUNTS`, 'application/json');
			}
			if (fcActiveJson.length > 0) {
				await tgSendDocument(chatId, `FC_ACTIVE_${fcActiveJson.length}_SESSIONS.json`, JSON.stringify(fcActiveJson, null, 2), `⚡ FC ACTIVE — ${fcActiveJson.length} ACCOUNTS`, 'application/json');
			}
			if (noOfferJson.length > 0) {
				await tgSendDocument(chatId, `NO_OFFER_${noOfferJson.length}_SESSIONS.json`, JSON.stringify(noOfferJson, null, 2), `🚫 NO OFFER / USED — ${noOfferJson.length} ACCOUNTS`, 'application/json');
			}
			if (failed.length > 0) {
				await tgSendDocument(chatId, 'bulk_login_failed.txt', failed.join('\n'), `❌ ${failed.length} ACCOUNTS WERE DEAD OR COULD NOT BE ADDED`, 'text/plain');
			}
		};
		// Interactive Wallet Deposit + Admin text input handler
		bot.on('message', async (ctx) => {
			const msg = ctx.message || ctx;
			const text = String(msg.text || '').trim();
			const uid = String(msg.from?.id || ctx.from?.id || '');
			const chatId = String(msg.chat?.id || uid);
			if (text.startsWith('/')) return;
			// Handle Bulk Login document or pasted JSON
			if (bulkLoginPending.has(uid) && (msg.document || text.includes('{'))) {
				bulkLoginPending.delete(uid);
				(async () => {
					try {
						let rawContent = '';
						if (msg.document && msg.document.file_id) {
							const gf = await tgApi('getFile', {
								file_id: msg.document.file_id
							});
							const filePath = gf?.result?.file_path;
							if (!filePath) {
								await tgApi('sendMessage', {
									chat_id: chatId,
									text: '❌ Telegram se file download nahi ho saki.'
								});
								return;
							}
							const dl = await axios.get(`https://api.telegram.org/file/bot${token}/${filePath}`, {
								responseType: 'text',
								timeout: 20000,
								transformResponse: [(d) => d],
							});
							rawContent = String(dl.data || '');
						} else {
							rawContent = text;
						}
						await processBulkLogin(chatId, uid, rawContent);
					} catch (err) {
						console.error('[Telegram Bot Bulk Login Error]:', err.message);
						await tgApi('sendMessage', {
							chat_id: chatId,
							text: '❌ Bulk login error: ' + err.message
						}).catch(() => {});
					}
				})();
				return;
			}
			const admPending = isAdminUser(uid) ? adminPending.get(uid) : null;
			if (admPending && admPending.action === 'await_stk_json' && (msg.document || text)) {
				const targetCatId = admPending.catId;
				adminPending.delete(uid);
				(async () => {
					try {
						let rawContent = '';
						if (msg.document && msg.document.file_id) {
							const gf = await tgApi('getFile', { file_id: msg.document.file_id });
							const filePath = gf?.result?.file_path;
							if (!filePath) {
								await tgApi('sendMessage', { chat_id: chatId, text: '❌ Telegram se file download nahi ho saki.' });
								return;
							}
							const dl = await axios.get(`https://api.telegram.org/file/bot${token}/${filePath}`, {
								responseType: 'text',
								timeout: 20000,
								transformResponse: [(d) => d],
							});
							rawContent = String(dl.data || '');
						} else {
							rawContent = text;
						}
						const items = parseStockJsonItems(rawContent);
						if (items.length === 0) {
							await tgApi('sendMessage', {
								chat_id: chatId,
								text: '❌ Valid Toing JSON nahi mila. Kripya valid JSON object, array, ya .json/.txt file bhejein.',
								reply_markup: {
									inline_keyboard: [[{ text: '🔙 Back to Stock', callback_data: `adm_stk_cat_${targetCatId}`, style: 'primary' }]]
								}
							});
							return;
						}
						const addRes = await StockRepo.addItems(targetCatId, items);
						const cat = await StockRepo.getCategory(targetCatId);
						await tgApi('sendMessage', {
							chat_id: chatId,
							text: `✅ <b>Stock Added!</b>\n\n• <b>Category:</b> ${escapeHtml(cat?.name || '')}\n• <b>Added:</b> ${addRes.added} JSON\n• <b>Total Available:</b> ${addRes.totalAvailable} JSON`,
							parse_mode: 'HTML',
							reply_markup: {
								inline_keyboard: [
									[{ text: '➕ Add More JSON', callback_data: `adm_stk_add_${targetCatId}`, style: 'success' }],
									[{ text: '📦 Open Category', callback_data: `adm_stk_cat_${targetCatId}`, style: 'primary' }],
								]
							}
						});
					} catch (err) {
						console.error('[Telegram Bot Add Stock Error]:', err.message);
						await tgApi('sendMessage', {
							chat_id: chatId,
							text: '❌ Stock add karne me error aaya: ' + err.message
						}).catch(() => {});
					}
				})();
				return;
			}
			if (admPending && admPending.action === 'await_broadcast' && msg.message_id) {
				adminPending.delete(uid);
				const broadcastMsgId = msg.message_id;
				(async () => {
					try {
						const ids = await WalletRepo.getAllUserIds();
						await tgApi('sendMessage', {
							chat_id: chatId,
							text: `⏳ Broadcasting in background to *${ids.length}* users... (Bot fast rahega!)`,
							parse_mode: 'Markdown'
						});
						let sent = 0;
						let failed = 0;
						const BATCH_SIZE = 15;
						for (let i = 0; i < ids.length; i += BATCH_SIZE) {
							const batch = ids.slice(i, i + BATCH_SIZE);
							await Promise.all(batch.map(async (targetId) => {
								try {
									await tgApi('copyMessage', {
										chat_id: targetId,
										from_chat_id: chatId,
										message_id: broadcastMsgId,
									});
									sent++;
								} catch (e) {
									const retryAfter = e?.response?.data?.parameters?.retry_after;
									if (retryAfter) {
										await new Promise((r) => setTimeout(r, (Number(retryAfter) + 1) * 1000));
										try {
											await tgApi('copyMessage', {
												chat_id: targetId,
												from_chat_id: chatId,
												message_id: broadcastMsgId,
											});
											sent++;
											return;
										} catch (e2) {}
									}
									failed++;
								}
							}));
							if (i + BATCH_SIZE < ids.length) {
								await new Promise((r) => setTimeout(r, 550));
							}
						}
						await tgApi('sendMessage', {
							chat_id: chatId,
							text: `✅ *BROADCAST COMPLETE!*\n\n• *Total Users:* ${ids.length}\n• *Sent:* ${sent}\n• *Failed / Blocked:* ${failed}`,
							parse_mode: 'Markdown',
							reply_markup: {
								inline_keyboard: [
									[{
										text: '🔙 Admin Panel',
										callback_data: 'adm_home',
										style: 'primary'
									}]
								]
							}
						});
					} catch (err) {
						console.error('[Telegram Bot Broadcast Error]:', err.message);
						await tgApi('sendMessage', {
							chat_id: chatId,
							text: '❌ Broadcast failed: ' + err.message
						}).catch(() => {});
					}
				})();
				return;
			}
			if (!text) return;
			const wPending = walletPending.get(uid);
			if (wPending && wPending.step === 'await_amount') {
				walletPending.delete(uid);
				await renderWalletHome(chatId, uid, null);
				return;
			}
			if (!isAdminUser(uid)) return;
			const pending = adminPending.get(uid);
			if (!pending) return;
			try {
				if (pending.action === 'await_channel') {
					const parts = text.split(/\s+/);
					const rawCh = String(parts[0] || '').trim();
					let url = String(parts[1] || '').trim();
					let ch = normalizeChatId(rawCh);
					if (/^https?:\/\/(t\.me|telegram\.me)\/\+/i.test(rawCh)) {
						url = rawCh;
						await tgApi('sendMessage', {
							chat_id: uid,
							text: '❌ Private channel ke liye invite link ke saath numeric Channel ID bhejein:\nExample: `-1001234567890 https://t.me/+InviteLink`',
							parse_mode: 'Markdown',
						});
						return;
					}
					if (/^https?:\/\//i.test(rawCh) && !url) {
						url = rawCh;
					} else if (ch.startsWith('@') && !url) {
						url = `https://t.me/${ch.slice(1)}`;
					}
					await SettingsRepo.update({
						forceJoinChannel: ch,
						forceJoinUrl: url,
						forceJoinEnabled: true
					});
					adminPending.delete(uid);
					// Immediately test if bot can access channel members
					try {
						const chatIdParam = /^-?\d+$/.test(ch) ? Number(ch) : ch;
						await tgApi('getChatMember', { chat_id: chatIdParam, user_id: Number(uid) });
					} catch (testErr) {
						const desc = String(testErr?.response?.data?.description || testErr?.message || '');
						await tgApi('sendMessage', {
							chat_id: uid,
							text: `⚠️ Channel save ho gaya, lekin verify test fail hua:\n\`${desc}\`\n\nBot ko channel me **Admin** banana na bhoolein!`,
							parse_mode: 'Markdown',
						}).catch(() => {});
					}
					await renderChannelSetup(uid, null);
				} else if (pending.action === 'await_user_search') {
					const targetUid = text.replace(/[^a-zA-Z0-9_-]/g, '');
					if (!targetUid) {
						await tgApi('sendMessage', {
							chat_id: uid,
							text: '❌ Invalid User ID. Please send a valid Telegram User ID.'
						});
						return;
					}
					adminPending.delete(uid);
					await renderUserDetail(uid, null, targetUid);
				} else if (pending.action === 'await_utr_search') {
					const cleanUtr = text.replace(/\s+/g, '').replace(/[^a-zA-Z0-9_-]/g, '');
					if (!cleanUtr || cleanUtr.length < 4) {
						await tgApi('sendMessage', {
							chat_id: uid,
							text: '❌ Invalid UTR. Please send a valid UTR / RRN number (min 4 characters).'
						});
						return;
					}
					adminPending.delete(uid);
					await renderUtrDetail(uid, null, cleanUtr);
				} else if (pending.action === 'await_wallet_uid') {
					const targetUid = text.replace(/[^a-zA-Z0-9_-]/g, '');
					if (!targetUid) {
						await tgApi('sendMessage', {
							chat_id: uid,
							text: '❌ Invalid User ID. Please send a valid Telegram User ID.'
						});
						return;
					}
					await renderWalletAmountPicker(uid, null, pending.mode, targetUid);
				} else if (pending.action === 'await_wallet_amount') {
					await executeWalletAdjust(uid, null, pending.mode, pending.targetUid, text);
				} else if (pending.action === 'await_mass_credit_amt') {
					const amt = Math.abs(Number(text));
					if (!amt || isNaN(amt) || amt <= 0) {
						await tgApi('sendMessage', {
							chat_id: uid,
							text: '❌ Invalid amount. Positive number enter karein (e.g. `20`).'
						});
						return;
					}
					await renderMassCreditConfirm(uid, null, amt);
				} else if (pending.action === 'await_bulk_default') {
					const limNum = Math.round(Number(text));
					if (!limNum || isNaN(limNum) || limNum < 1) {
						await tgApi('sendMessage', {
							chat_id: uid,
							text: '❌ Valid positive number bhejein (e.g. `5`, `10`, `20`).',
							parse_mode: 'Markdown'
						});
						return;
					}
					await SettingsRepo.update({ defaultBulkLimit: limNum });
					adminPending.delete(uid);
					await renderBulkLimitsHome(uid, null);
				} else if (pending.action === 'await_bulk_uid') {
					const targetUid = text.replace(/[^a-zA-Z0-9_-]/g, '');
					if (!targetUid) {
						await tgApi('sendMessage', {
							chat_id: uid,
							text: '❌ Invalid User ID. Please send a valid Telegram User ID.'
						});
						return;
					}
					await renderBulkGrantPicker(uid, null, targetUid);
				} else if (pending.action === 'await_bulk_plan') {
					const parts = text.trim().split(/\s+/);
					if (parts.length < 2 || isNaN(Number(parts[0])) || isNaN(Number(parts[1]))) {
						await tgApi('sendMessage', {
							chat_id: uid,
							text: '❌ Format: `<days> <maxJson>` (e.g. `1 50` = 1 day, 50 JSON)',
							parse_mode: 'Markdown'
						});
						return;
					}
					await executeBulkGrant(uid, null, pending.targetUid, Number(parts[0]), Number(parts[1]));
				} else if (pending.action === 'await_fees') {
					const parts = text.split(/\s+/);
					if (parts.length < 2 || isNaN(Number(parts[0])) || isNaN(Number(parts[1]))) {
						await tgApi('sendMessage', {
							chat_id: uid,
							text: '❌ Format: `<orderFee> <minDeposit>` (e.g. `3 15`)',
							parse_mode: 'Markdown'
						});
						return;
					}
					await SettingsRepo.update({
						orderFee: Number(parts[0]),
						minDeposit: Number(parts[1])
					});
					adminPending.delete(uid);
					await renderAdminHome(uid, null);
				} else if (pending.action === 'await_stk_name') {
					const parts = text.split('|').map((s) => s.trim());
					const name = String(parts[0] || '').trim();
					const cost = parts[1] !== undefined ? Math.max(1, Math.floor(Number(parts[1]) || 1)) : 1;
					if (!name) {
						await tgApi('sendMessage', {
							chat_id: uid,
							text: '❌ Valid stock name bhejein (e.g. `Toing ₹50 FC` ya `Toing JSON | 2`).',
							parse_mode: 'Markdown'
						});
						return;
					}
					const created = await StockRepo.createCategory({ name, referCost: cost });
					adminPending.delete(uid);
					await renderStockCategory(uid, null, created.id);
				} else if (pending.action === 'await_stk_cost') {
					const cost = Math.floor(Number(text));
					if (!cost || isNaN(cost) || cost < 1 || cost > 1000) {
						await tgApi('sendMessage', {
							chat_id: uid,
							text: '❌ Valid positive number bhejein (1 se 1000 ke beech).'
						});
						return;
					}
					await StockRepo.updateCategoryCost(pending.catId, cost);
					adminPending.delete(uid);
					await renderStockCategory(uid, null, pending.catId);
				}
			} catch (err) {
				console.error('[Telegram Bot Admin Input Error]:', err.message);
			}
		});
		// Real-time forced-channel leave/rejoin detection when chat_member updates arrive
		if (typeof bot.on === 'function') {
			try {
				bot.on('chat_member', async (ctx) => {
					const upd = ctx.chatMember || ctx.update?.chat_member;
					const targetUser = upd?.new_chat_member?.user;
					if (!targetUser || targetUser.is_bot) return;
					const targetUid = String(targetUser.id || '').trim();
					if (!targetUid) return;
					const fc = await checkForceJoin(targetUid);
					if (fc.configError || !fc.channels || fc.channels.length === 0) return;
					await handleRefereeChannelStatus(targetUid, fc.joined, {
						username: String(targetUser.username || ''),
						firstName: String(targetUser.first_name || ''),
					});
				});
			} catch (e) {}
		}
		// Background forced-channel audit (every 2 min) catches silent channel leaves & rejoins
		if (!global.refChannelAuditTimer) {
			let auditing = false;
			global.refChannelAuditTimer = setInterval(async () => {
				if (auditing) return;
				auditing = true;
				try {
					const cfg = await SettingsRepo.get();
					const channels = getForceJoinChannels(cfg);
					if (!cfg.forceJoinEnabled || channels.length === 0) return;
					const referees = await BulkAccessRepo.listTrackedReferees();
					for (const ref of referees) {
						if (!ref.telegramUserId || isAdminUser(ref.telegramUserId)) continue;
						const fc = await checkForceJoin(ref.telegramUserId);
						if (fc.configError) break;
						await handleRefereeChannelStatus(ref.telegramUserId, fc.joined, {
							username: ref.refereeUsername,
							firstName: ref.refereeName,
						});
						await new Promise((r) => setTimeout(r, 150));
					}
				} catch (e) {
					console.warn('[Referral Audit Error]:', e?.message || e);
				} finally {
					auditing = false;
				}
			}, 2 * 60 * 1000);
			if (typeof global.refChannelAuditTimer.unref === 'function') global.refChannelAuditTimer.unref();
		}
		if (typeof bot.catch === 'function') {
			bot.catch((err) => {
				console.error('[Telegram Bot] Update handler error:', err?.message || err);
			});
		}
		if (typeof bot.startPolling === 'function') {
			let stopping = false;
			const stopHandler = () => {
				stopping = true;
				try {
					if (typeof bot.stop === 'function') bot.stop();
				} catch (e) {}
			};
			process.once('SIGTERM', stopHandler);
			process.once('SIGINT', stopHandler);
			const runPollingWithRetry = async () => {
				const isFatalTokenError = (err) => {
					const code = Number(err?.errorCode || err?.response?.status || 0);
					const msg = String(err?.message || err || '');
					return code === 401 || code === 404 || /\b(401|404)\b/.test(msg) || /unauthorized/i.test(msg);
				};
				try {
					const me = await tgApi('getMe', {});
					if (me?.ok && me?.result) {
						console.log(`[Telegram Bot] Authenticated as @${me.result.username || me.result.first_name}.`);
						await syncMenuButton(currentWebAppUrl);
					}
				} catch (err) {
					if (isFatalTokenError(err)) {
						console.warn('[Telegram Bot] TELEGRAM_BOT_TOKEN was rejected by Telegram (401/404 Not Found). Please update it with a valid BotFather token; bot polling is paused.');
						return;
					}
					console.warn('[Telegram Bot] Could not verify token via getMe yet:', err?.message || err);
				}
				while (!stopping) {
					try {
						console.log('[Telegram Bot] Starting polling loop...');
						await bot.startPolling();
						if (stopping) break;
						console.warn('[Telegram Bot] Polling loop ended unexpectedly. Restarting in 3s...');
						await new Promise((r) => setTimeout(r, 3000));
					} catch (err) {
						if (stopping) break;
						if (isFatalTokenError(err)) {
							console.warn('[Telegram Bot] TELEGRAM_BOT_TOKEN was rejected by Telegram (401/404 Not Found). Stopping polling loop — update TELEGRAM_BOT_TOKEN with a valid BotFather token.');
							break;
						}
						const msg = String(err?.message || err || '');
						const isConflict = /409|conflict/i.test(msg);
						const waitMs = isConflict ? 8000 : 5000;
						console.error(`[Telegram Bot] Polling error (${isConflict ? '409 Conflict — retrying after old instance stops' : 'retrying'}):`, msg);
						await new Promise((r) => setTimeout(r, waitMs));
					}
				}
			};
			runPollingWithRetry();
		} else {
			syncMenuButton(currentWebAppUrl);
		}
		return bot;
	} catch (err) {
		console.error('[Telegram Bot] Failed to initialize bot:', err.message);
		return null;
	}
};
module.exports = {
	initBot,
	getBot: () => bot
};
