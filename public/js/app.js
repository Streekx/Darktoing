// Telegram WebApp Init
if (window.Telegram && window.Telegram.WebApp) {
	const tg = window.Telegram.WebApp;
	tg.ready();
	tg.expand();
}
function escapeHtml(str) {
	return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function tgConfirm(message) {
	return new Promise((resolve) => {
		const tg = window.Telegram?.WebApp;
		if (tg && typeof tg.showConfirm === 'function') {
			try {
				tg.showConfirm(String(message || 'Are you sure?'), (ok) => resolve(Boolean(ok)));
				return;
			} catch (e) {}
		}
		try {
			resolve(window.confirm(String(message || 'Are you sure?')));
		} catch (e) {
			resolve(true);
		}
	});
}
// Per-user isolation ID (Telegram User ID inside Mini App, or persistent browser ID)
function getTelegramUserId() {
	const tgUser = window.Telegram?.WebApp?.initDataUnsafe?.user;
	if (tgUser && tgUser.id) return String(tgUser.id);
	try {
		const raw = window.Telegram?.WebApp?.initData || '';
		const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
		const searchParams = new URLSearchParams(window.location.search || '');
		const tgWebAppData = raw || hashParams.get('tgWebAppData') || searchParams.get('tgWebAppData') || '';
		if (tgWebAppData) {
			const dataParams = new URLSearchParams(tgWebAppData);
			const userStr = dataParams.get('user');
			if (userStr) {
				const parsed = JSON.parse(userStr);
				if (parsed && parsed.id) return String(parsed.id);
			}
		}
	} catch (e) {}
	let localId = localStorage.getItem('toing_client_id');
	if (!localId) {
		localId = 'web_' + Math.random().toString(36).slice(2, 12);
		localStorage.setItem('toing_client_id', localId);
	}
	return localId;
}
// Automatically attach x-tg-user-id header on every /api/* request
const _origFetch = window.fetch;
window.fetch = function(input, init = {}) {
	const url = typeof input === 'string' ? input : (input && input.url) || '';
	if (url.startsWith('/api')) {
		const nextInit = {
			...init
		};
		const headers = new Headers(nextInit.headers || {});
		if (!headers.has('x-tg-user-id')) {
			headers.set('x-tg-user-id', getTelegramUserId());
		}
		nextInit.headers = headers;
		return _origFetch.call(this, input, nextInit);
	}
	return _origFetch.call(this, input, init);
};
// Global App State
const state = {
	activeTab: 'address', // Default to Address tab as requested
	accountMode: 'number',
	accounts: [],
	activeAccount: null,
	addresses: [],
	selectedAddressId: '',
	selectedAddress: null,
	otpSent: false,
	pendingTid: '',
	pendingPhone: '',
	cart: {
		restaurantId: null,
		restaurantName: '',
		restaurantArea: '',
		restaurantSla: '',
		restaurantDistance: '',
		restaurantImage: '',
		items: {},
		cookingRequest: '',
		couponCode: '',
		discount: 0,
		fcClaimed: false,
		fcManuallyToggled: false,
		paymentMethod: 'UPIIntent',
		liveBill: null,
	},
	currentMenu: null,
};
// DOM Elements
const activeAccountPill = document.getElementById('activeAccountPill');
const activeAccountText = document.getElementById('activeAccountText');
const deliveryBanner = document.getElementById('deliveryBanner');
const selectedAddressLabel = document.getElementById('selectedAddressLabel');
const addressList = document.getElementById('addressList');
const searchResults = document.getElementById('searchResults');
const inputSearchQuery = document.getElementById('inputSearchQuery');
const restaurantsCountNum = document.getElementById('restaurantsCountNum');
const openNowText = document.getElementById('openNowText');
const toastEl = document.getElementById('toast');
// Initialize on Load
document.addEventListener('DOMContentLoaded', () => {
	setupTheme();
	// Restore pending OTP session if user refreshed
	const pendingPhone = sessionStorage.getItem('toing_pending_phone');
	const pendingTid = sessionStorage.getItem('toing_pending_tid');
	if (pendingPhone) {
		state.otpSent = true;
		state.pendingPhone = pendingPhone;
		state.pendingTid = pendingTid || '';
		const phoneInput = document.getElementById('inputPhone');
		if (phoneInput) phoneInput.value = pendingPhone;
		const otpGroup = document.getElementById('otpInputGroup');
		if (otpGroup) otpGroup.classList.remove('hidden');
		const btnSendOtpText = document.getElementById('btnSendOtpText');
		if (btnSendOtpText) btnSendOtpText.textContent = 'Verify OTP';
	}
	Promise.all([loadAccounts(), loadAddresses(), loadWallet()]).then(() => {
		const urlParams = new URLSearchParams(window.location.search);
		let trackId = urlParams.get('track') || '';
		const startParam = window.Telegram?.WebApp?.initDataUnsafe?.start_param || '';
		if (!trackId && startParam.startsWith('track_')) {
			trackId = startParam.slice('track_'.length).trim();
		}
		if (trackId) {
			switchTab('orders');
			setTimeout(() => {
				openOrderDetails(trackId);
				openLiveTrackModal(trackId);
			}, 250);
		}
	});
});
// Skeleton / Spinner Loader helper
function getSkeletonHtml(count = 4, withThumb = true) {
	let html = '';
	for (let i = 0; i < count; i++) {
		html += `
      <div class="skeleton-card">
        ${withThumb ? '<div class="skeleton-thumb"></div>' : ''}
        <div class="skeleton-lines">
          <div class="skeleton-line" style="height:14px; width:${withThumb ? '65%' : '45%'};"></div>
          <div class="skeleton-line" style="height:11px; width:${withThumb ? '45%' : '85%'};"></div>
          <div class="skeleton-line" style="height:11px; width:75%;"></div>
        </div>
      </div>
    `;
	}
	return html;
}
// Global Button Loading Spinner Helper
function setButtonLoading(btnOrId, isLoading, loadingText = null, darkSpinner = false) {
	const btn = typeof btnOrId === 'string' ? document.getElementById(btnOrId) : btnOrId;
	if (!btn) return;
	if (isLoading) {
		if (!btn.dataset.origHtml) {
			btn.dataset.origHtml = btn.innerHTML;
		}
		btn.disabled = true;
		btn.classList.add('is-loading');
		const spinnerClass = darkSpinner ? 'btn-spinner btn-spinner-dark' : 'btn-spinner';
		const label = loadingText ? `<span>${loadingText}</span>` : '';
		btn.innerHTML = `<span class="${spinnerClass}"></span>${label}`;
	} else {
		btn.disabled = false;
		btn.classList.remove('is-loading');
		if (btn.dataset.origHtml) {
			btn.innerHTML = btn.dataset.origHtml;
			delete btn.dataset.origHtml;
		}
	}
}
// Toast notification helper
function showToast(message, isError = false) {
	let cleanMsg = String(message || '').trim();
	if (/<!doctype|<html|<meta|<script|<div/i.test(cleanMsg)) {
		cleanMsg = 'Swiggy server busy — please tap Refresh to retry.';
	} else if (cleanMsg.length > 160) {
		cleanMsg = cleanMsg.slice(0, 157) + '...';
	}
	toastEl.textContent = cleanMsg;
	toastEl.style.backgroundColor = isError ? 'rgba(239, 68, 68, 0.95)' : 'rgba(15, 23, 42, 0.95)';
	toastEl.classList.remove('hidden');
	setTimeout(() => {
		toastEl.classList.add('hidden');
	}, 3200);
}
// Theme handling
function setupTheme() {
	const toggleBtn = document.getElementById('themeToggleBtn');
	const savedTheme = localStorage.getItem('toing_theme') || 'light';
	if (savedTheme === 'dark') {
		document.body.classList.add('dark-theme');
		document.body.classList.remove('light-theme');
	}
	toggleBtn.addEventListener('click', () => {
		const isDark = document.body.classList.toggle('dark-theme');
		document.body.classList.toggle('light-theme', !isDark);
		localStorage.setItem('toing_theme', isDark ? 'dark' : 'light');
	});
}
// Tool Hub Sub-Tab Switcher (Check FC | Bulk Tools)
function setToolSubTab(sub) {
	const target = sub === 'bulk' ? 'bulk' : 'fc';
	state.toolSubTab = target;
	const panelFc = document.getElementById('toolPanelFc');
	const panelBulk = document.getElementById('toolPanelBulk');
	const btnFc = document.getElementById('toolSegFc');
	const btnBulk = document.getElementById('toolSegBulk');
	if (panelFc) panelFc.classList.toggle('hidden', target !== 'fc');
	if (panelBulk) panelBulk.classList.toggle('hidden', target !== 'bulk');
	if (btnFc) {
		btnFc.classList.toggle('active', target === 'fc');
		btnFc.setAttribute('aria-selected', target === 'fc' ? 'true' : 'false');
	}
	if (btnBulk) {
		btnBulk.classList.toggle('active', target === 'bulk');
		btnBulk.setAttribute('aria-selected', target === 'bulk' ? 'true' : 'false');
	}
	if (target === 'fc' && typeof renderCheckFcList === 'function') {
		renderCheckFcList();
	} else if (target === 'bulk' && typeof updateBulkView === 'function') {
		updateBulkView();
	}
}
// Tab Switching
function switchTab(tabName) {
	let requestedSubTab = null;
	if (tabName === 'tools' || tabName === 'bulk') {
		tabName = 'tool';
		requestedSubTab = 'bulk';
	} else if (tabName === 'checkfc') {
		tabName = 'tool';
		requestedSubTab = 'fc';
	}
	state.activeTab = tabName;
	document.querySelectorAll('.view-panel').forEach((panel) => {
		panel.classList.remove('active');
	});
	const targetPanel = document.getElementById(`tab-${tabName}`);
	if (targetPanel) targetPanel.classList.add('active');
	document.querySelectorAll('.nav-item').forEach((item) => {
		item.classList.remove('active');
	});
	const targetNav = document.getElementById(`nav-${tabName}`);
	if (targetNav) targetNav.classList.add('active');
	// Hide delivery banner on search, menu, cart and tool tabs
	const deliveryBanner = document.getElementById('deliveryBanner');
	if (deliveryBanner) {
		deliveryBanner.style.display = (tabName === 'search' || tabName === 'menu' || tabName === 'cart' || tabName === 'tool') ? 'none' : 'flex';
	}
	if (tabName === 'tool') {
		setToolSubTab(requestedSubTab || state.toolSubTab || 'fc');
	}
	// Handle sticky pay bar vs floating cart bar
	const stickyPayBar = document.getElementById('cartStickyPayBar');
	const floatingBar = document.getElementById('floatingCartBar');
	const cartItemCount = Object.keys(state.cart.items).length;
	if (tabName === 'cart') {
		if (floatingBar) floatingBar.classList.add('hidden');
		if (stickyPayBar) {
			if (cartItemCount > 0) stickyPayBar.classList.remove('hidden');
			else stickyPayBar.classList.add('hidden');
		}
		loadPaymentOptions();
	} else {
		if (stickyPayBar) stickyPayBar.classList.add('hidden');
		updateFloatingCartBar();
	}
	// Trigger contextual data only if not already loaded (instant tab switching)
	if (tabName === 'address' && state.addresses.length === 0) loadAddresses();
	if (tabName === 'search') {
		if (!state.searchLocationConfirmed || !state.selectedAddress || !state.selectedAddress.lat || !state.selectedAddress.lng) {
			openLocationPickerModal();
		} else if (!state.lastRestaurants || state.lastRestaurants.length === 0) {
			performSearch();
		}
	}
	if (tabName === 'orders' && !state.ordersCache) fetchOrders();
	if (tabName === 'cart') updateCartView();
	if (tabName === 'orders') fetchOrders();
	if (tabName === 'bulk') updateBulkView();
}
// ==========================================
// ACCOUNTS LOGIC
// ==========================================
async function loadAccounts() {
	try {
		const res = await fetch('/api/accounts');
		const data = await res.json();
		if (data.success) {
			state.accounts = data.accounts || [];
			const active = state.accounts.find((a) => a.isActive) || state.accounts[0];
			state.activeAccount = active || null;
			updateActiveAccountUI();
			renderAccountsList();
		}
	} catch (err) {
		console.error('Failed to load accounts:', err);
	}
}

function updateActiveAccountUI() {
	if (state.activeAccount) {
		activeAccountPill.classList.add('has-active');
		activeAccountText.textContent = `+91 ${state.activeAccount.phone}`;
	} else {
		activeAccountPill.classList.remove('has-active');
		activeAccountText.textContent = 'Select Account';
	}
}
let accountFilter = 'all'; // 'all', 'fresh', 'used'
let accountSearch = '';

function setAccountFilter(filter) {
	accountFilter = filter;
	document.getElementById('chipAll')?.classList.toggle('active', filter === 'all');
	document.getElementById('chipFresh')?.classList.toggle('active', filter === 'fresh');
	document.getElementById('chipUsed')?.classList.toggle('active', filter === 'used');
	renderAccountsList();
}

function filterAccounts() {
	accountSearch = (document.getElementById('searchAccountInput')?.value || '').trim().toLowerCase();
	renderAccountsList();
}
async function handleClearAllAccounts() {
	if (!(await tgConfirm('Are you sure you want to delete ALL accounts?'))) return;
	try {
		const res = await fetch('/api/accounts/delete-all', {
			method: 'POST'
		});
		const data = await res.json();
		if (data.success) {
			showToast('All accounts removed');
			loadAccounts();
		}
	} catch (e) {
		showToast('Failed to clear accounts', true);
	}
}
async function toggleAccountUsed(id) {
	try {
		const res = await fetch(`/api/accounts/${id}/toggle-used`, {
			method: 'POST'
		});
		const data = await res.json();
		if (data.success) {
			showToast(data.isUsed ? 'Marked as Used' : 'Marked as Fresh');
			loadAccounts();
		}
	} catch (e) {
		showToast('Failed to update status', true);
	}
}

function copyAccountSession(id) {
	const acc = state.accounts.find(a => a._id === id || a.phone === id);
	if (!acc) return;
	const session = JSON.stringify({
		phone: acc.phone,
		tid: acc.tid,
		token: acc.token,
		userId: acc.userId,
		userName: acc.userName,
		addresses: acc.addresses
	}, null, 2);
	if (navigator.clipboard) {
		navigator.clipboard.writeText(session).then(() => {
			showToast('Session JSON copied to clipboard! 📋');
		}).catch(() => {
			prompt('Copy session JSON:', session);
		});
	} else {
		prompt('Copy session JSON:', session);
	}
}

const selectedAccountIds = new Set();

function updateBulkPanelUI() {
	const panel = document.getElementById('accBulkPanel');
	const countEl = document.getElementById('accBulkCount');
	const allBtn = document.getElementById('btnBulkSelAll');
	const freshBtn = document.getElementById('btnBulkSelFresh');
	const usedBtn = document.getElementById('btnBulkSelUsed');
	const accounts = state.accounts || [];
	const validIds = new Set(accounts.map(a => String(a._id)));
	for (const id of Array.from(selectedAccountIds)) {
		if (!validIds.has(id)) selectedAccountIds.delete(id);
	}
	const freshCount = accounts.filter(a => !a.isUsed).length;
	const usedCount = accounts.filter(a => a.isUsed).length;
	if (allBtn) allBtn.textContent = `Select All (${accounts.length})`;
	if (freshBtn) freshBtn.textContent = `Select Fresh (${freshCount})`;
	if (usedBtn) usedBtn.textContent = `Select Used (${usedCount})`;
	if (countEl) countEl.textContent = `${selectedAccountIds.size} selected`;
	if (panel) panel.classList.toggle('is-visible', selectedAccountIds.size > 0);
}

function toggleAccountSelect(id) {
	const key = String(id);
	if (selectedAccountIds.has(key)) selectedAccountIds.delete(key);
	else selectedAccountIds.add(key);
	updateBulkPanelUI();
}

function selectAccountsByMode(mode) {
	selectedAccountIds.clear();
	(state.accounts || []).forEach((acc) => {
		if (mode === 'all' || (mode === 'fresh' && !acc.isUsed) || (mode === 'used' && acc.isUsed)) {
			selectedAccountIds.add(String(acc._id));
		}
	});
	renderAccountsList();
}

function deselectAllAccounts() {
	selectedAccountIds.clear();
	renderAccountsList();
}

async function bulkExportAccounts() {
	const ids = Array.from(selectedAccountIds);
	if (!ids.length) return showToast('Select at least 1 account', true);
	const btn = document.getElementById('btnBulkExport');
	const origText = btn ? btn.textContent : '📤 Export';
	if (btn) {
		btn.disabled = true;
		btn.textContent = 'Exporting...';
	}
	try {
		const res = await fetch('/api/accounts/bulk-export', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ ids }),
		});
		const data = await res.json();
		if (!data.success) {
			showToast(data.error || 'Export failed', true);
			return;
		}
		if (data.sentToChat) {
			showToast(`Exported ${data.count} account(s) to Telegram chat! 📤`);
		} else if (data.json && navigator.clipboard) {
			await navigator.clipboard.writeText(data.json).catch(() => {});
			showToast(`Exported ${data.count} account(s) & copied JSON! 📋`);
		} else {
			showToast(`Exported ${data.count} account(s)!`);
		}
	} catch (e) {
		showToast('Export failed', true);
	} finally {
		if (btn) {
			btn.disabled = false;
			btn.textContent = origText;
		}
	}
}

async function bulkMarkAccounts(isUsed) {
	const ids = Array.from(selectedAccountIds);
	if (!ids.length) return;
	try {
		const res = await fetch('/api/accounts/bulk-status', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ ids, isUsed }),
		});
		const data = await res.json();
		if (data.success) {
			showToast(`Marked ${ids.length} account(s) as ${isUsed ? 'Used' : 'Fresh'}`);
			await loadAccounts();
		} else {
			showToast(data.error || 'Failed to update', true);
		}
	} catch (e) {
		showToast('Failed to update status', true);
	}
}

async function bulkDeleteAddresses() {
	const ids = Array.from(selectedAccountIds);
	if (!ids.length) return;
	if (!(await tgConfirm(`Delete saved addresses on ${ids.length} selected account(s)?`))) return;
	try {
		const res = await fetch('/api/accounts/bulk-delete-addresses', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ ids }),
		});
		const data = await res.json();
		if (data.success) {
			showToast(`Cleared addresses on ${ids.length} account(s)`);
			await loadAccounts();
			if (typeof loadAddresses === 'function') await loadAddresses();
		} else {
			showToast(data.error || 'Failed to delete addresses', true);
		}
	} catch (e) {
		showToast('Failed to delete addresses', true);
	}
}

async function bulkDeleteAccounts() {
	const ids = Array.from(selectedAccountIds);
	if (!ids.length) return;
	if (!(await tgConfirm(`Delete ${ids.length} selected account(s)?`))) return;
	try {
		const res = await fetch('/api/accounts/bulk-delete', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ ids }),
		});
		const data = await res.json();
		if (data.success) {
			selectedAccountIds.clear();
			showToast(`Deleted ${data.deleted || ids.length} account(s)`);
			await loadAccounts();
		} else {
			showToast(data.error || 'Failed to delete', true);
		}
	} catch (e) {
		showToast('Failed to delete accounts', true);
	}
}

function renderAccountsList() {
	const container = document.getElementById('accountsList');
	if (!container) return;
	const countBadge = document.getElementById('accountsCount');
	if (countBadge) countBadge.textContent = state.accounts.length;
	let filtered = state.accounts;
	if (accountFilter === 'fresh') {
		filtered = filtered.filter(a => !a.isUsed);
	} else if (accountFilter === 'used') {
		filtered = filtered.filter(a => a.isUsed);
	}
	if (accountSearch) {
		filtered = filtered.filter(a => (a.phone && a.phone.includes(accountSearch)) || (a.userName && a.userName.toLowerCase().includes(accountSearch)));
	}
	if (filtered.length === 0) {
		container.innerHTML = `
      <div class="empty-state" style="padding: 24px 10px; text-align: center; color: var(--text-muted);">
        <p style="font-size: 13px; font-weight: 600;">No accounts found matching filter.</p>
      </div>`;
		updateBulkPanelUI();
		return;
	}
	let html = '';
	filtered.forEach((acc) => {
		const isCur = acc.isActive;
		const isUsed = acc.isUsed === true;
		const isSel = selectedAccountIds.has(String(acc._id));
		const name = acc.userName || 'Suman Kumar';
		const phone = acc.phone;
		const addrCount = Array.isArray(acc.addresses) ? acc.addresses.length : 0;
		html += `
      <div class="account-row-card ${isCur ? 'is-active' : ''}" onclick="switchActiveAccount('${acc._id}')">
        <div class="acc-card-left">
          <input type="checkbox" class="acc-select-chk" ${isSel ? 'checked' : ''} onclick="event.stopPropagation(); toggleAccountSelect('${acc._id}')" aria-label="Select account" />
          <div class="acc-avatar-wrap">
            <div class="acc-avatar-box">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
            </div>
            ${isCur ? `
              <div class="acc-check-badge">
                <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="4">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </div>
            ` : ''}
          </div>
          <div class="acc-card-info">
            <div class="acc-card-name">${name}</div>
            <div class="acc-card-phone">+91 ${phone} <span style="opacity:0.7; font-size:11px;">📍 ${addrCount}</span></div>
          </div>
        </div>
        <div class="acc-card-actions">
          <div class="acc-status-col">
            <span class="acc-status-pill ${isUsed ? 'is-used' : 'is-fresh'}">${isUsed ? '• USED' : '• FRESH'}</span>
            <button class="btn-acc-used ${isUsed ? 'is-used' : ''}" onclick="event.stopPropagation(); toggleAccountUsed('${acc._id}')" title="Toggle status">
              <span>${isUsed ? '♻' : '🔒'}</span>
              <span>${isUsed ? 'Mark Fresh' : 'Mark Used'}</span>
            </button>
          </div>
          <button class="btn-acc-session" onclick="event.stopPropagation(); copyAccountSession('${acc._id}')" title="Export / Copy Session">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
            </svg>
          </button>
          <button class="btn-acc-trash" onclick="event.stopPropagation(); deleteAccount('${acc._id}')" title="Delete Account">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            </svg>
          </button>
        </div>
      </div>
    `;
	});
	container.innerHTML = html;
	updateBulkPanelUI();
}

function setAccountMode(mode) {
	state.accountMode = mode;
	document.getElementById('btnModeNumber').classList.toggle('active', mode === 'number');
	document.getElementById('btnModeJson').classList.toggle('active', mode === 'json');
	document.getElementById('numberForm').classList.toggle('hidden', mode !== 'number');
	document.getElementById('jsonForm').classList.toggle('hidden', mode !== 'json');
}
async function handleOtpAction() {
	const phone = document.getElementById('inputPhone').value.trim();
	if (!phone || phone.length < 10) {
		showToast('Please enter a valid 10-digit mobile number', true);
		return;
	}
	if (state.otpSent) {
		const otpInput = document.getElementById('inputOtp');
		const otp = otpInput ? otpInput.value.trim() : '';
		if (!otp || !/^\d{6}$/.test(otp)) {
			showToast('Please enter a valid 6-digit numerical OTP', true);
			return;
		}
		const pendingPhone = state.pendingPhone || sessionStorage.getItem('toing_pending_phone') || phone;
		const pendingTid = state.pendingTid || sessionStorage.getItem('toing_pending_tid') || '';
		const btn = document.getElementById('btnSendOtp');
		setButtonLoading(btn, true, 'Verifying...');
		try {
			const res = await fetch('/api/accounts/verify-otp', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					mobile: pendingPhone,
					otp,
					tid: pendingTid
				}),
			});
			const data = await res.json();
			if (data.success) {
				showToast('🎉 Account logged in!');
				resetOtpForm();
				loadAccounts().then(() => loadAddresses());
			} else {
				showToast(data.error || 'Verification failed. Please check OTP.', true);
			}
		} catch (e) {
			showToast('Network error while verifying OTP', true);
		} finally {
			setButtonLoading(btn, false);
			const btnText = document.getElementById('btnSendOtpText');
			if (btnText && state.otpSent) btnText.textContent = 'Verify OTP';
		}
		return;
	}
	const btn = document.getElementById('btnSendOtp');
	setButtonLoading(btn, true, 'Sending...');
	try {
		const res = await fetch('/api/accounts/send-otp', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				mobile: phone
			}),
		});
		const data = await res.json();
		if (data.success) {
			state.otpSent = true;
			state.pendingPhone = phone;
			state.pendingTid = data.tid || '';
			sessionStorage.setItem('toing_pending_phone', phone);
			sessionStorage.setItem('toing_pending_tid', data.tid || '');
			document.getElementById('otpInputGroup').classList.remove('hidden');
			const otpInput = document.getElementById('inputOtp');
			if (otpInput) {
				otpInput.value = '';
				otpInput.focus();
			}
			showToast('OTP sent to +91 ' + phone);
		} else {
			showToast(data.error || 'Failed to send OTP', true);
		}
	} catch (e) {
		showToast('Failed to reach server', true);
	} finally {
		setButtonLoading(btn, false);
		const btnText = document.getElementById('btnSendOtpText');
		if (btnText) btnText.textContent = state.otpSent ? 'Verify OTP' : 'Send OTP';
	}
}

function resetOtpForm() {
	state.otpSent = false;
	state.pendingPhone = '';
	state.pendingTid = '';
	sessionStorage.removeItem('toing_pending_phone');
	sessionStorage.removeItem('toing_pending_tid');
	const inputPhone = document.getElementById('inputPhone');
	if (inputPhone) inputPhone.value = '';
	const inputOtp = document.getElementById('inputOtp');
	if (inputOtp) inputOtp.value = '';
	const otpGroup = document.getElementById('otpInputGroup');
	if (otpGroup) otpGroup.classList.add('hidden');
	const btnText = document.getElementById('btnSendOtpText');
	if (btnText) btnText.textContent = 'Send OTP';
}
async function handleImportJson() {
	const jsonStr = document.getElementById('inputJson').value.trim();
	if (!jsonStr) {
		showToast('Please paste valid JSON data', true);
		return;
	}
	setButtonLoading('btnImportJson', true, 'Importing...');
	try {
		const res = await fetch('/api/accounts/import-json', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				jsonData: jsonStr
			}),
		});
		const data = await res.json();
		if (data.success) {
			showToast('Account imported successfully!');
			document.getElementById('inputJson').value = '';
			setAccountMode('number');
			loadAccounts().then(() => loadAddresses());
		} else {
			showToast(data.error || 'Import failed', true);
		}
	} catch (e) {
		showToast('Invalid JSON format', true);
	} finally {
		setButtonLoading('btnImportJson', false);
	}
}
async function switchActiveAccount(id) {
	try {
		const res = await fetch(`/api/accounts/switch/${id}`, {
			method: 'POST'
		});
		const data = await res.json();
		if (data.success) {
			showToast('Switched to account!');
			loadAccounts().then(() => loadAddresses());
		}
	} catch (e) {
		showToast('Failed to switch account', true);
	}
}
async function deleteAccount(id) {
	if (!(await tgConfirm('Are you sure you want to remove this account?'))) return;
	try {
		const res = await fetch(`/api/accounts/${id}`, {
			method: 'DELETE'
		});
		const data = await res.json();
		if (data.success) {
			showToast('Account removed');
			loadAccounts().then(() => loadAddresses());
		}
	} catch (e) {
		showToast('Failed to delete account', true);
	}
}

function closeAccountDropdown() {
	const menu = document.getElementById('accountDropdownMenu');
	if (menu) menu.classList.add('hidden');
}

function renderAccountDropdown() {
	const menu = document.getElementById('accountDropdownMenu');
	if (!menu) return;
	const accs = Array.isArray(state.accounts) ? state.accounts : [];
	if (accs.length === 0) {
		menu.innerHTML = `<div class="acc-dd-item" style="justify-content:center; color:#64748b;">No saved accounts</div><div class="acc-dd-manage" onclick="closeAccountDropdown(); switchTab('accounts');">+ Add Account</div>`;
		return;
	}
	menu.innerHTML = accs.map((a) => {
		const id = escapeHtml(String(a._id || ''));
		const phone = escapeHtml(String(a.phone || ''));
		const name = escapeHtml(String(a.userName || 'Toing User'));
		const activeCls = a.isActive ? ' active' : '';
		const badge = a.isActive ? '<span style="color:#16a34a; font-size:11px; font-weight:700;">✔ Active</span>' : (a.isUsed ? '<span style="color:#ef4444; font-size:10px; font-weight:700;">Used</span>' : '');
		return `<div class="acc-dd-item${activeCls}" onclick="selectAccountFromDropdown('${id}')">
			<div style="min-width:0; overflow:hidden;">
				<div style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">+91 ${phone}</div>
				<div style="font-size:11px; color:#64748b; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${name}</div>
			</div>
			<div style="flex-shrink:0;">${badge}</div>
		</div>`;
	}).join('') + `<div class="acc-dd-manage" onclick="closeAccountDropdown(); switchTab('accounts');">Manage Accounts</div>`;
}

function selectAccountFromDropdown(id) {
	closeAccountDropdown();
	if (!id) return;
	const cur = (state.accounts || []).find((a) => String(a._id) === String(id));
	if (cur?.isActive) {
		showToast(`Active: +91 ${cur.phone}`);
		return;
	}
	switchActiveAccount(id);
}

function toggleAccountDropdown(ev) {
	if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
	const menu = document.getElementById('accountDropdownMenu');
	if (!menu) {
		switchTab('accounts');
		return;
	}
	if (!menu.classList.contains('hidden')) {
		closeAccountDropdown();
		return;
	}
	renderAccountDropdown();
	menu.classList.remove('hidden');
}

document.addEventListener('click', (e) => {
	const menu = document.getElementById('accountDropdownMenu');
	const pill = document.getElementById('activeAccountPill');
	if (!menu || menu.classList.contains('hidden')) return;
	if (!menu.contains(e.target) && (!pill || !pill.contains(e.target))) {
		closeAccountDropdown();
	}
});
// ==========================================
// 2. ADDRESS MANAGEMENT (MATCHING IMAGE 1)
// ==========================================
async function loadAddresses(forceRefresh = false) {
	if (state.addresses.length === 0 || forceRefresh) {
		addressList.innerHTML = getSkeletonHtml(3, false);
	}
	try {
		const res = await fetch(`/api/addresses${forceRefresh ? '?refresh=1' : ''}`);
		const data = await res.json();
		state.addresses = data.addresses || [];
		state.selectedAddressId = data.selectedAddressId || state.addresses[0]?.id || '';
		// Set selected address object
		state.selectedAddress = state.addresses.find((a) => a.id === state.selectedAddressId) || state.addresses[0] || null;
		updateDeliveryBanner();
		renderAddressesList();
	} catch (err) {
		addressList.innerHTML = '<div class="empty-hint">Failed to load addresses. Please retry.</div>';
	}
}

function formatFullAddress(addr) {
	if (!addr) return '';
	if (typeof addr === 'string') return addr;
	const parts = [];
	const seenParts = new Set();
	const pushPart = (val) => {
		const s = String(val || '').trim();
		if (!s) return;
		const low = s.toLowerCase();
		if (seenParts.has(low)) return;
		seenParts.add(low);
		parts.push(s);
	};
	pushPart(addr.flat_no);
	pushPart(addr.landmark);
	pushPart(addr.address_line1);
	pushPart(addr.address_line2);
	if (addr.address && !parts.some((p) => addr.address.toLowerCase().includes(p.toLowerCase()))) {
		pushPart(addr.address);
	} else if (!addr.address_line1 && addr.address) {
		pushPart(addr.address);
	}
	if (parts.length === 0) {
		pushPart(addr.area);
		pushPart(addr.city);
		pushPart('India');
	} else if (addr.city && !parts.join(' ').toLowerCase().includes(addr.city.toLowerCase())) {
		pushPart(addr.city);
	}
	return parts.join(', ');
}

function updateDeliveryBanner() {
	const sTitle = document.getElementById('searchDeliverTitle');
	const sSub = document.getElementById('searchDeliverSub');
	if (state.selectedAddress) {
		const shortArea = state.selectedAddress.flat_no || state.selectedAddress.area || state.selectedAddress.city || 'Patna';
		const fullAddr = formatFullAddress(state.selectedAddress);
		selectedAddressLabel.textContent = `${state.selectedAddress.name || 'User'} • ${shortArea}`;
		selectedAddressLabel.title = fullAddr;
		if (sTitle) sTitle.textContent = state.selectedAddress.tag || state.selectedAddress.name || 'Selected Address';
		if (sSub) sSub.textContent = fullAddr || shortArea;
	} else {
		selectedAddressLabel.textContent = 'Select Delivery Address';
		if (sTitle) sTitle.textContent = 'Select Delivery Address';
		if (sSub) sSub.textContent = 'Tap to add or select a delivery location';
	}
}

function openSearchAddressDrawer() {
	const listEl = document.getElementById('searchDrawerAddressList');
	if (listEl) {
		const addrs = state.addresses || [];
		const selId = String(state.selectedAddress?.id || '');
		if (!addrs.length) {
			listEl.innerHTML = `<div style="text-align:center; padding:18px 10px; color:var(--text-muted); font-size:13px; font-weight:600;">No saved addresses yet. Add one below!</div>`;
		} else {
			listEl.innerHTML = addrs.map((a) => {
				const isSel = String(a.id) === selId;
				const title = escapeHtml(a.tag || a.name || 'Address');
				const sub = escapeHtml(formatFullAddress(a) || a.city || '');
				return `
          <button type="button" class="sort-option-row ${isSel ? 'active' : ''}" onclick="pickSearchDrawerAddress('${a.id}')">
            <div style="min-width:0; flex:1; padding-right:10px;">
              <div style="font-size:13.5px; font-weight:800; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${title}${a.name && a.tag ? ` • ${escapeHtml(a.name)}` : ''}</div>
              <div style="font-size:11.5px; font-weight:500; opacity:0.8; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-top:2px;">${sub}</div>
            </div>
            <span class="sort-radio-dot"></span>
          </button>
        `;
			}).join('');
		}
	}
	document.getElementById('modalSearchAddressDrawer')?.classList.remove('hidden');
}

async function pickSearchDrawerAddress(id) {
	closeModal('modalSearchAddressDrawer');
	await selectDeliveryAddress(id);
	performSearch();
}

function renderAddressesList() {
	if (state.addresses.length === 0) {
		addressList.innerHTML = '<div class="empty-hint" style="padding: 24px 10px;">No saved addresses yet. Use buttons above to add an address.</div>';
		return;
	}
	let html = '';
	state.addresses.forEach((addr) => {
		const isSelected = addr.id === state.selectedAddressId;
		const rawTag = addr.tag || addr.annotation || (Array.isArray(addr.tags) && addr.tags[0]) || 'OTHER';
		const tag = String(rawTag).toUpperCase();
		const isHome = tag === 'HOME';
		const name = (addr.name || (state.activeAccount ? (state.activeAccount.userName || 'User') : 'User')).trim();
		const rawPhone = String(addr.phone || addr.mobile || (state.activeAccount ? state.activeAccount.phone : '')).trim();
		const phone = rawPhone ? (rawPhone.startsWith('+') ? rawPhone : `+91 ${rawPhone.replace(/^91/, '')}`) : '';
		const fullText = formatFullAddress(addr);
		html += `
      <div class="addr-card-item ${isSelected ? 'is-selected' : ''}" onclick="selectDeliveryAddress('${addr.id}')">
        <div class="addr-card-top-row">
          <span class="addr-badge ${isHome ? 'badge-purple' : 'badge-gray'}">${tag}</span>
          <span class="addr-badge badge-green">ACCOUNT ADDRESS</span>
        </div>
        
        <div class="addr-user-row">
          <div class="addr-user-text">${name} | ${phone}</div>
          <div style="display:flex; align-items:center; gap:4px; flex-shrink:0;">
            <button class="addr-trash-btn" onclick="event.stopPropagation(); openEditAddressModal('${addr.id}')" title="Edit Address">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
              </svg>
            </button>
            <button class="addr-trash-btn" onclick="event.stopPropagation(); deleteAddress('${addr.id}')" title="Delete Address">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
            </button>
          </div>
        </div>

        <div class="addr-text-line">${fullText}</div>
      </div>
    `;
	});
	addressList.innerHTML = html;
}
// Select Address and use it for search & cart
async function selectDeliveryAddress(addressId) {
	state.selectedAddressId = addressId;
	state.selectedAddress = state.addresses.find((a) => a.id === addressId);
	state.lastRestaurants = [];
	state.currentMenu = null;
	updateDeliveryBanner();
	renderAddressesList();
	try {
		await fetch('/api/addresses/select', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				addressId
			}),
		});
		showToast(`📍 Delivering to: ${state.selectedAddress?.name || 'Selected Address'}`);
		if (state.activeTab === 'search') {
			performSearch();
		}
	} catch (e) {}
}
// Delete Address (instant optimistic UI, no blocking window.confirm in Telegram WebView)
async function deleteAddress(addressId) {
	const prevAddresses = state.addresses.slice();
	const prevSelectedId = state.selectedAddressId;
	const prevSelected = state.selectedAddress;
	state.addresses = state.addresses.filter((a) => String(a.id) !== String(addressId));
	if (String(state.selectedAddressId) === String(addressId)) {
		state.selectedAddress = state.addresses[0] || null;
		state.selectedAddressId = state.selectedAddress?.id || '';
	}
	updateDeliveryBanner();
	renderAddressesList();
	try {
		const res = await fetch(`/api/addresses/${encodeURIComponent(addressId)}`, {
			method: 'DELETE'
		});
		const data = await res.json();
		if (data.success) {
			showToast('Address removed');
		} else {
			state.addresses = prevAddresses;
			state.selectedAddressId = prevSelectedId;
			state.selectedAddress = prevSelected;
			updateDeliveryBanner();
			renderAddressesList();
			showToast(data.error || 'Failed to delete address', true);
		}
	} catch (e) {
		state.addresses = prevAddresses;
		state.selectedAddressId = prevSelectedId;
		state.selectedAddress = prevSelected;
		updateDeliveryBanner();
		renderAddressesList();
		showToast('Failed to delete address', true);
	}
}
// Modal controls
function openAddLinkModal() {
	document.getElementById('modalAddLink').classList.remove('hidden');
}
let areaSuggestTimer = null;

function setManualGpsStatus(msg, isErr = false) {
	const el = document.getElementById('manualGpsStatus');
	if (!el) return;
	if (!msg) {
		el.classList.add('hidden');
		el.textContent = '';
		return;
	}
	el.textContent = msg;
	el.style.color = isErr ? '#dc2626' : '#047857';
	el.style.background = isErr ? 'rgba(239,68,68,0.1)' : 'rgba(16,185,129,0.12)';
	el.classList.remove('hidden');
}
async function applyFetchedGpsCoords(lat, lng) {
	state.manualLat = Number(lat);
	state.manualLng = Number(lng);
	setManualGpsStatus(`✅ Location locked (${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}) — resolving area...`);
	try {
		const res = await fetch(`/api/addresses/reverse-geocode?lat=${lat}&lng=${lng}`);
		const data = await res.json();
		if (data.success) {
			if (data.area) document.getElementById('manualLine2').value = data.area;
			if (data.city) document.getElementById('manualCity').value = data.city;
			setManualGpsStatus(`✅ GPS Locked: ${data.area || data.city || ''} (${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)})`);
			showToast('📍 Current location fetched!');
		}
	} catch (e) {}
}

function fetchCurrentGpsLocation() {
	const btn = document.getElementById('btnFetchGpsLoc');
	if (btn) {
		btn.disabled = true;
		btn.textContent = '⏳ Fetching current GPS location...';
	}
	const done = () => {
		if (btn) {
			btn.disabled = false;
			btn.textContent = '📍 Fetch Current Location (GPS)';
		}
	};
	const tryBrowserGeo = (highAccuracy = true) => {
		if (!navigator.geolocation) {
			done();
			setManualGpsStatus('⚠️ GPS unavailable here — type Area / Colony below to pick exact location', true);
			return;
		}
		navigator.geolocation.getCurrentPosition(async (pos) => {
				await applyFetchedGpsCoords(pos.coords.latitude, pos.coords.longitude);
				done();
			},
			(err) => {
				// If high-accuracy GPS times out or is unavailable indoors, fall back once to coarse location
				if (highAccuracy && err?.code !== 1) {
					tryBrowserGeo(false);
					return;
				}
				done();
				const msg = err?.code === 1 ? '⚠️ Location permission denied — allow GPS or type Area / Colony below' : '⚠️ GPS unavailable — type Area / Colony below to pick exact location';
				setManualGpsStatus(msg, true);
			}, {
				enableHighAccuracy: highAccuracy,
				maximumAge: highAccuracy ? 0 : 30000,
				timeout: highAccuracy ? 8000 : 8000
			});
	};
	const lm = window.Telegram?.WebApp?.LocationManager;
	if (lm && typeof lm.init === 'function' && typeof lm.getLocation === 'function') {
		let settled = false;
		const guard = setTimeout(() => {
			if (!settled) {
				settled = true;
				tryBrowserGeo();
			}
		}, 2500);
		const runTgLoc = () => {
			if (lm.isLocationAvailable === false) {
				if (!settled) {
					settled = true;
					clearTimeout(guard);
					tryBrowserGeo();
				}
				return;
			}
			try {
				lm.getLocation(async (loc) => {
					if (settled) return;
					settled = true;
					clearTimeout(guard);
					if (loc && loc.latitude && loc.longitude) {
						await applyFetchedGpsCoords(loc.latitude, loc.longitude);
						done();
					} else {
						tryBrowserGeo();
					}
				});
			} catch (e) {
				if (!settled) {
					settled = true;
					clearTimeout(guard);
					tryBrowserGeo();
				}
			}
		};
		if (lm.isInited) runTgLoc();
		else {
			try {
				lm.init(() => runTgLoc());
			} catch (e) {
				settled = true;
				clearTimeout(guard);
				tryBrowserGeo();
			}
		}
		return;
	}
	tryBrowserGeo();
}

function renderManualSuggestRows(list, isTopBox = false) {
	return list.map((s) => {
		const title = s.title || s.area || 'Location';
		const sub = s.display || s.area || '';
		return `
			<div onclick="pickManualAreaSuggestion(${s.lat}, ${s.lng}, '${encodeURIComponent(s.area || title)}', '${encodeURIComponent(s.city || '')}', '${encodeURIComponent(title)}')" style="display:flex; align-items:flex-start; gap:10px; padding:${isTopBox ? '11px 13px' : '9px 12px'}; border-bottom:1px solid var(--border-color); cursor:pointer;">
				<span style="color:#0f8f8c; font-size:15px; margin-top:2px; flex-shrink:0;">📍</span>
				<div style="flex:1; min-width:0;">
					<div style="font-weight:700; font-size:13px; color:var(--text-main); line-height:1.3;">${title}</div>
					${sub ? `<div style="color:var(--text-muted); font-size:11.5px; line-height:1.35; margin-top:2px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;">${sub}</div>` : ''}
				</div>
			</div>
		`;
	}).join('');
}
let topManualSuggestTimer = null;

function onManualTopSearchInput(val) {
	state.manualLat = null;
	state.manualLng = null;
	const box = document.getElementById('manualTopSuggestions');
	if (!box) return;
	if (topManualSuggestTimer) clearTimeout(topManualSuggestTimer);
	const q = String(val || '').trim();
	if (q.length < 3) {
		box.innerHTML = '';
		box.classList.add('hidden');
		return;
	}
	topManualSuggestTimer = setTimeout(async () => {
		try {
			const res = await fetch(`/api/addresses/suggest?q=${encodeURIComponent(q)}`);
			const data = await res.json();
			const list = data.suggestions || [];
			if (list.length === 0) {
				box.innerHTML = '<div style="padding:11px 13px; font-size:12px; color:var(--text-muted);">No matching locations found</div>';
				box.classList.remove('hidden');
				return;
			}
			box.innerHTML = renderManualSuggestRows(list, true);
			box.classList.remove('hidden');
		} catch (e) {}
	}, 280);
}

function onManualAreaInput(val) {
	state.manualLat = null;
	state.manualLng = null;
	const box = document.getElementById('manualAreaSuggestions');
	if (!box) return;
	if (areaSuggestTimer) clearTimeout(areaSuggestTimer);
	const q = String(val || '').trim();
	if (q.length < 3) {
		box.classList.add('hidden');
		return;
	}
	areaSuggestTimer = setTimeout(async () => {
		try {
			const res = await fetch(`/api/addresses/suggest?q=${encodeURIComponent(q)}`);
			const data = await res.json();
			const list = data.suggestions || [];
			if (list.length === 0) {
				box.classList.add('hidden');
				return;
			}
			box.innerHTML = renderManualSuggestRows(list, false);
			box.classList.remove('hidden');
		} catch (e) {}
	}, 300);
}

function pickManualAreaSuggestion(lat, lng, encArea, encCity, encTitle) {
	const area = decodeURIComponent(encArea || '');
	const city = decodeURIComponent(encCity || '');
	const title = decodeURIComponent(encTitle || '') || area;
	state.manualLat = Number(lat);
	state.manualLng = Number(lng);
	if (area) document.getElementById('manualLine2').value = area;
	if (city) document.getElementById('manualCity').value = city;
	const topInput = document.getElementById('manualTopSearchInput');
	if (topInput && title) topInput.value = title;
	document.getElementById('manualTopSuggestions')?.classList.add('hidden');
	document.getElementById('manualAreaSuggestions')?.classList.add('hidden');
	setManualGpsStatus(`✅ Location locked: ${title || area || city} (${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)})`);
}

function selectManualTag(tag) {
	const clean = ['HOME', 'WORK', 'OTHER'].includes(String(tag).toUpperCase()) ? String(tag).toUpperCase() : 'OTHER';
	const hidden = document.getElementById('manualTag');
	if (hidden) hidden.value = clean;
	['HOME', 'WORK', 'OTHER'].forEach((t) => {
		const el = document.getElementById(`tagPill${t}`);
		if (el) el.classList.toggle('active', t === clean);
	});
}

function openAddManualModal() {
	state.editingAddressId = null;
	state.manualLat = null;
	state.manualLng = null;
	setManualGpsStatus('');
	document.getElementById('manualAreaSuggestions')?.classList.add('hidden');
	const topIn = document.getElementById('manualTopSearchInput');
	const topBox = document.getElementById('manualTopSuggestions');
	if (topIn) topIn.value = '';
	if (topBox) {
		topBox.innerHTML = '';
		topBox.classList.add('hidden');
	}
	const titleEl = document.getElementById('manualModalTitle');
	const btnEl = document.getElementById('btnSaveManualAddr');
	if (titleEl) titleEl.textContent = 'Add Delivery Address';
	if (btnEl) btnEl.textContent = 'Save Address';
	document.getElementById('manualName').value = '';
	document.getElementById('manualPhone').value = '';
	document.getElementById('manualLine1').value = '';
	document.getElementById('manualLine2').value = '';
	const lm = document.getElementById('manualLandmark');
	if (lm) lm.value = '';
	document.getElementById('manualCity').value = state.selectedAddress?.city || '';
	selectManualTag('HOME');
	document.getElementById('modalAddManual').classList.remove('hidden');
}

function openEditAddressModal(addressId) {
	const addr = (state.addresses || []).find((a) => String(a.id) === String(addressId));
	if (!addr) return;
	state.editingAddressId = addressId;
	state.manualLat = null;
	state.manualLng = null;
	setManualGpsStatus('');
	document.getElementById('manualAreaSuggestions')?.classList.add('hidden');
	const topIn = document.getElementById('manualTopSearchInput');
	const topBox = document.getElementById('manualTopSuggestions');
	if (topIn) topIn.value = '';
	if (topBox) {
		topBox.innerHTML = '';
		topBox.classList.add('hidden');
	}
	const titleEl = document.getElementById('manualModalTitle');
	const btnEl = document.getElementById('btnSaveManualAddr');
	if (titleEl) titleEl.textContent = 'Edit Address';
	if (btnEl) btnEl.textContent = 'Update Address';
	document.getElementById('manualName').value = (addr.name || '').trim();
	document.getElementById('manualPhone').value = String(addr.phone || addr.mobile || '').replace(/^\+91\s*/, '').trim();
	document.getElementById('manualLine1').value = addr.flat_no || addr.address_line1 || '';
	document.getElementById('manualLine2').value = addr.address_line2 || addr.area || '';
	const lm = document.getElementById('manualLandmark');
	if (lm) lm.value = addr.landmark || '';
	document.getElementById('manualCity').value = addr.city || '';
	selectManualTag(addr.tag || 'HOME');
	document.getElementById('modalAddManual').classList.remove('hidden');
}

function closeModal(id) {
	document.getElementById(id).classList.add('hidden');
}
async function submitAddLink() {
	const link = document.getElementById('inputAddressLink').value.trim();
	if (!link) {
		showToast('Please paste a Swiggy link or address text', true);
		return;
	}
	setButtonLoading('btnSubmitAddLink', true, 'Adding...');
	try {
		const res = await fetch('/api/addresses/add-link', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				link
			}),
		});
		const data = await res.json();
		if (data.success) {
			showToast('Address added!');
			closeModal('modalAddLink');
			document.getElementById('inputAddressLink').value = '';
			state.lastRestaurants = [];
			state.currentMenu = null;
			loadAddresses();
		} else {
			showToast(data.error || 'Failed to add address', true);
		}
	} catch (e) {
		showToast('Error saving address', true);
	} finally {
		setButtonLoading('btnSubmitAddLink', false);
	}
}
async function submitAddManual() {
	const name = document.getElementById('manualName').value.trim();
	const phone = document.getElementById('manualPhone').value.trim();
	const addressLine1 = document.getElementById('manualLine1').value.trim();
	const addressLine2 = document.getElementById('manualLine2').value.trim();
	const landmark = (document.getElementById('manualLandmark')?.value || '').trim();
	const city = document.getElementById('manualCity').value.trim() || state.selectedAddress?.city || 'Patna';
	const tag = document.getElementById('manualTag').value;
	if (!name || !addressLine1) {
		showToast('Name and Flat/House No. are required', true);
		return;
	}
	setButtonLoading('btnSaveManualAddr', true, 'Saving...');
	try {
		const isEdit = Boolean(state.editingAddressId);
		const url = isEdit ? `/api/addresses/${encodeURIComponent(state.editingAddressId)}` : '/api/addresses/add-manual';
		const res = await fetch(url, {
			method: isEdit ? 'PUT' : 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				name,
				phone,
				addressLine1,
				addressLine2: [addressLine2, landmark].filter(Boolean).join(', '),
				city,
				tag,
				lat: state.manualLat || undefined,
				lng: state.manualLng || undefined,
			}),
		});
		const data = await res.json();
		if (data.success) {
			showToast(isEdit ? 'Address updated!' : 'Address saved!');
			state.editingAddressId = null;
			closeModal('modalAddManual');
			state.lastRestaurants = [];
			state.currentMenu = null;
			loadAddresses();
		} else {
			showToast(data.error || 'Failed to save address', true);
		}
	} catch (e) {
		showToast('Error saving address', true);
	} finally {
		setButtonLoading('btnSaveManualAddr', false);
	}
}
// Helper: Highlight query terms in restaurant name (matches original Toing Pro UI)
function highlightQuery(name, q) {
	if (!name) return '';
	if (!q || !q.trim()) return name;
	const terms = q.trim().split(/\s+/).filter((t) => t.length >= 2);
	if (terms.length === 0) return name;
	const regex = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
	return name.replace(regex, '<span class="highlight-term">$1</span>');
}
// ==========================================
// 3. SEARCH VIEW (MATCHING IMAGE 2)
// ==========================================
let searchAbortController = null;
const SORT_LABELS = {
	relevance: 'Relevance',
	offers: 'Best Offers',
	rating: 'Rating',
	deliveryTime: 'Fastest',
	costLowToHigh: 'Cost: Low to High',
};

function quickCuisineSearch(cuisine, btnEl) {
	if (!inputSearchQuery) return;
	inputSearchQuery.value = cuisine;
	document.querySelectorAll('.search-chips-scroll .search-pill-chip[onclick*="quickCuisineSearch"]').forEach((b) => b.classList.remove('active'));
	if (btnEl) btnEl.classList.add('active');
	performSearch();
}

function toggleSearchFilter(type) {
	if (type === 'offers') {
		state.searchOffersOnly = !state.searchOffersOnly;
		document.getElementById('chipSearchOffers')?.classList.toggle('active', state.searchOffersOnly);
	} else if (type === 'rating') {
		state.searchRating4Plus = !state.searchRating4Plus;
		document.getElementById('chipSearchRating')?.classList.toggle('active', state.searchRating4Plus);
	} else if (type === 'fast') {
		state.searchFastOnly = !state.searchFastOnly;
		document.getElementById('chipSearchFast')?.classList.toggle('active', state.searchFastOnly);
	}
	renderSearchResults();
}

function setSearchViewMode(mode) {
	state.searchViewMode = mode;
	document.getElementById('segModeAll')?.classList.toggle('active', mode === 'all');
	document.getElementById('segModeRestaurants')?.classList.toggle('active', mode === 'restaurants');
	document.getElementById('segModeDishes')?.classList.toggle('active', mode === 'dishes');
	renderSearchResults();
}

function openSortRestaurantsModal() {
	const cur = state.searchSort || 'relevance';
	document.querySelectorAll('#modalSortRestaurants .sort-option-row').forEach((row) => {
		row.classList.toggle('active', row.dataset.sort === cur);
	});
	document.getElementById('modalSortRestaurants')?.classList.remove('hidden');
}

function selectSearchSort(sortKey) {
	state.searchSort = sortKey || 'relevance';
	const lbl = document.getElementById('sortBtnLabel');
	if (lbl) lbl.textContent = `Sort: ${SORT_LABELS[state.searchSort] || 'Relevance'}`;
	closeModal('modalSortRestaurants');
	renderSearchResults();
}

function parseDeliveryMins(sla = '') {
	const m = String(sla || '').match(/(\d+)/);
	return m ? parseInt(m[1], 10) : 999;
}

function parseCostForTwo(cost = '') {
	const m = String(cost || '').match(/(\d+)/);
	return m ? parseInt(m[1], 10) : 9999;
}

function parseOfferScore(badge = '') {
	if (!badge) return 0;
	const pct = String(badge).match(/(\d+)\s*%/);
	if (pct) return 100 + parseInt(pct[1], 10);
	return 50;
}

function getFilteredSortedRestaurants() {
	let list = [...(state.lastRestaurants || [])];
	if (state.searchOffersOnly) {
		list = list.filter((r) => Boolean(r.offerBadge));
	}
	if (state.searchRating4Plus) {
		list = list.filter((r) => parseFloat(r.avgRating || '0') >= 4.0);
	}
	if (state.searchFastOnly) {
		list = list.filter((r) => r.isOpen && parseDeliveryMins(r.deliveryTime) <= 30);
	}
	const sortBy = state.searchSort || 'relevance';
	if (sortBy === 'offers') {
		list.sort((a, b) => parseOfferScore(b.offerBadge) - parseOfferScore(a.offerBadge));
	} else if (sortBy === 'rating') {
		list.sort((a, b) => parseFloat(b.avgRating || '0') - parseFloat(a.avgRating || '0'));
	} else if (sortBy === 'deliveryTime') {
		list.sort((a, b) => {
			if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
			return parseDeliveryMins(a.deliveryTime) - parseDeliveryMins(b.deliveryTime);
		});
	} else if (sortBy === 'costLowToHigh') {
		list.sort((a, b) => parseCostForTwo(a.costForTwo) - parseCostForTwo(b.costForTwo));
	}
	return list;
}

async function loadSearchDishesView(restaurants, query) {
	const openRests = restaurants.filter((r) => r.isOpen).slice(0, 3);
	if (!openRests.length) {
		searchResults.innerHTML = '<div class="empty-hint">No open restaurants found for dishes.</div>';
		return;
	}
	const lat = state.selectedAddress?.lat || 25.6074;
	const lng = state.selectedAddress?.lng || 85.1587;
	const cacheKey = `${query.toLowerCase()}:${Number(lat).toFixed(3)},${Number(lng).toFixed(3)}:${openRests.map((r) => r.id).join(',')}`;
	state.searchDishesCache = state.searchDishesCache || {};
	let dishes = state.searchDishesCache[cacheKey];
	if (!dishes) {
		searchResults.innerHTML = getSkeletonHtml(4, true);
		const results = await Promise.allSettled(
			openRests.map(async (r) => {
				const params = new URLSearchParams({ lat: String(lat), lng: String(lng), name: r.name || '' });
				const res = await fetch(`/api/menu/${r.id}?${params.toString()}`);
				const data = await res.json();
				return (data.items || []).map((it) => ({ ...it, restId: r.id, restName: r.name }));
			})
		);
		const allDishes = [];
		for (const res of results) {
			if (res.status === 'fulfilled' && Array.isArray(res.value)) {
				allDishes.push(...res.value);
			}
		}
		const qLower = query.toLowerCase();
		const matched = allDishes.filter((d) => d.name && d.name.toLowerCase().includes(qLower));
		dishes = (matched.length ? matched : allDishes).slice(0, 30);
		state.searchDishesCache[cacheKey] = dishes;
	}
	if (!dishes.length) {
		searchResults.innerHTML = '<div class="empty-hint">No matching dishes found. Try another search.</div>';
		return;
	}
	restaurantsCountNum.textContent = dishes.length;
	openNowText.textContent = 'dishes';
	let html = '';
	dishes.forEach((item) => {
		html += `
      <div class="dish-item-card" onclick="selectRestaurant('${item.restId}')" style="cursor:pointer;">
        <div class="dish-item-info">
          <div style="font-size:11px; font-weight:700; color:var(--primary); margin-bottom:3px;">${escapeHtml(item.restName || '')}</div>
          <div class="${item.isVeg ? 'veg-symbol' : 'nonveg-symbol'}">
            <div class="${item.isVeg ? 'veg-symbol-dot' : 'nonveg-symbol-dot'}"></div>
          </div>
          <div class="dish-item-name">${escapeHtml(item.name)}</div>
          <div class="dish-price-row">
            <span class="dish-price">₹${item.price}</span>
          </div>
          ${item.originalPrice && item.originalPrice > item.price ? `<div class="dish-other-apps"><span>👀</span><span>Other apps: ₹${item.originalPrice}</span></div>` : ''}
        </div>
        <div class="dish-img-action-wrap">
          ${item.imageUrl ? `<img class="dish-thumb-img" loading="lazy" decoding="async" src="${item.imageUrl}" alt="${escapeHtml(item.name)}" />` : '<div class="dish-thumb-empty"></div>'}
          <div class="dish-btn-overlay">
            <button class="dish-add-pill-btn">VIEW</button>
          </div>
        </div>
      </div>
    `;
	});
	searchResults.innerHTML = html;
}

function renderSearchResults() {
	const query = inputSearchQuery ? (inputSearchQuery.value.trim() || 'Pizza') : 'Pizza';
	const restaurants = getFilteredSortedRestaurants();
	const mode = state.searchViewMode || 'all';
	if (mode === 'dishes') {
		loadSearchDishesView(restaurants, query);
		return;
	}
	const openCount = restaurants.filter((r) => r.isOpen).length;
	restaurantsCountNum.textContent = restaurants.length;
	openNowText.textContent = `${openCount} open now`;
	if (restaurants.length === 0) {
		searchResults.innerHTML = '<div class="empty-hint">No restaurants found matching filters.</div>';
		return;
	}
	let html = '';
	restaurants.forEach((r) => {
		const isClosed = !r.isOpen;
		const highlightedName = highlightQuery(r.name, query);
		const ratingClass = isClosed ? 'rating-pill rating-closed' : 'rating-pill';
		const imgClass = isClosed ? 'rest-img-thumb is-closed' : 'rest-img-thumb';
		html += `
        <div class="restaurant-card ${isClosed ? 'is-closed-card' : ''}" onclick="selectRestaurant('${r.id}')">
          <div class="rest-left">
            <div class="rest-img-wrapper">
              ${r.imageUrl ? `<img class="${imgClass}" loading="lazy" decoding="async" src="${r.imageUrl}" alt="${r.name}" onerror="if(!this.dataset.retried){this.dataset.retried='1'; this.src=this.src.replace('media-assets.swiggy.com', 'toing-media-assets.swiggy.com');}" />` : `<div class="${imgClass} rest-img-placeholder">🍽️</div>`}
              ${!isClosed && r.imgOfferMain ? `<div class="rest-img-offer-overlay">${r.imgOfferTop ? `<div class="rest-img-offer-top">${escapeHtml(r.imgOfferTop)}</div>` : ''}<div class="rest-img-offer-main">${escapeHtml(r.imgOfferMain)}</div></div>` : ''}
              ${isClosed ? '<div class="closed-overlay-badge">CLOSED</div>' : ''}
            </div>
            <div class="rest-details">
              <h3 class="rest-name">${highlightedName}</h3>
              <div class="rest-rating-sla">
                <span class="${ratingClass}">★ ${r.avgRating}</span>
                ${r.isOpen && r.deliveryTime ? `<span class="sla-text">🕒 ${r.deliveryTime}</span>` : ''}
              </div>
              <div class="rest-cuisines">${r.cuisines}</div>
              <div class="rest-location">
                <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 0 1 0-5 2.5 2.5 0 0 1 0 5z"/></svg>
                <span>${r.areaName} • ${r.distance}</span>
              </div>
              ${r.offerBadge ? `<div class="rest-offer-pill">${escapeHtml(r.offerBadge)}</div>` : ''}
              ${isClosed ? '<div class="rest-closed-now-row">🌙 Closed now</div>' : ''}
            </div>
          </div>
          <div class="rest-chevron">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6" /></svg>
          </div>
        </div>
      `;
	});
	searchResults.innerHTML = html;
}

async function performSearch() {
	if (!state.selectedAddress || !state.selectedAddress.lat || !state.selectedAddress.lng) {
		restaurantsCountNum.textContent = '0';
		openNowText.textContent = '0 open now';
		searchResults.innerHTML = `
      <div class="empty-hint" style="padding: 28px 16px;">
        <div style="font-size: 28px; margin-bottom: 8px;">📍</div>
        <div style="font-weight: 700; color: var(--text-main); margin-bottom: 6px;">No Delivery Address Selected</div>
        <div style="font-size: 12.5px; color: var(--text-muted); margin-bottom: 14px;">Please login and select a delivery address to see nearby restaurants.</div>
        <button class="btn-primary" style="width:auto; padding: 10px 20px; font-size: 13px;" onclick="${state.activeAccount ? 'openLocationPickerModal()' : "switchTab('accounts')"}">
          ${state.activeAccount ? 'Select Location' : 'Login / Add Account'}
        </button>
      </div>
    `;
		return;
	}
	const query = inputSearchQuery.value.trim() || 'Pizza';
	if (searchAbortController) {
		searchAbortController.abort();
	}
	searchAbortController = new AbortController();
	searchResults.innerHTML = getSkeletonHtml(4, true);
	const lat = state.selectedAddress.lat;
	const lng = state.selectedAddress.lng;
	const city = state.selectedAddress.city || '';
	try {
		const res = await fetch('/api/search', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				query,
				lat,
				lng,
				city
			}),
			signal: searchAbortController.signal,
		});
		const data = await res.json();
		state.lastRestaurants = data.restaurants || [];
		renderSearchResults();
	} catch (err) {
		if (err && err.name === 'AbortError') return;
		searchResults.innerHTML = '<div class="empty-hint">Search failed. Check server connection.</div>';
	}
}

function clearSearchInput() {
	inputSearchQuery.value = '';
	inputSearchQuery.focus();
	performSearch();
}
// Live search listener on typing and Enter key
let searchDebounceTimeout = null;
if (inputSearchQuery) {
	inputSearchQuery.addEventListener('keydown', (e) => {
		if (e.key === 'Enter') {
			e.preventDefault();
			clearTimeout(searchDebounceTimeout);
			performSearch();
		}
	});
	inputSearchQuery.addEventListener('input', () => {
		clearTimeout(searchDebounceTimeout);
		searchDebounceTimeout = setTimeout(() => {
			performSearch();
		}, 500);
	});
}
// ==========================================
// 3.5. RESTAURANT MENU & FOOD CATALOG (1:1 TOING PRO)
// ==========================================
function normalizeBrandName(name) {
	return String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}
function getOutletCacheKey(rest) {
	const lat = Number(state.selectedAddress?.lat || 25.6074).toFixed(4);
	const lng = Number(state.selectedAddress?.lng || 85.1587).toFixed(4);
	return `${normalizeBrandName(rest?.name)}:${lat},${lng}`;
}
function filterMatchingOutlets(list, rest) {
	const target = normalizeBrandName(rest?.name);
	const map = new Map();
	if (rest?.id) map.set(String(rest.id), rest);
	for (const r of (list || [])) {
		if (!r?.id) continue;
		const rn = normalizeBrandName(r.name);
		if (!target || !rn || rn === target || rn.includes(target) || target.includes(rn)) {
			const existing = map.get(String(r.id));
			map.set(String(r.id), existing ? { ...existing, ...r } : r);
		}
	}
	return Array.from(map.values());
}
function updateOutletBadgeCount(rest, outlets = null) {
	const badgeEl = document.getElementById('menuOutletBadge');
	if (!badgeEl) return;
	const list = outlets || filterMatchingOutlets(state.lastRestaurants, rest);
	const otherCount = Math.max(0, list.filter((r) => String(r.id) !== String(rest?.id)).length);
	badgeEl.textContent = otherCount > 0 ? `OUTLET • ${otherCount} MORE` : 'OUTLET';
}
async function fetchRestaurantOutlets(rest) {
	state.outletCache = state.outletCache || {};
	const key = getOutletCacheKey(rest);
	if (state.outletCache[key]) return state.outletCache[key];
	const lat = state.selectedAddress?.lat || 25.6074;
	const lng = state.selectedAddress?.lng || 85.1587;
	const city = state.selectedAddress?.city || '';
	const q = String(rest?.name || '').trim();
	if (!q) return filterMatchingOutlets(state.lastRestaurants, rest);
	const res = await fetch('/api/search', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ query: q, lat, lng, city }),
	});
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const data = await res.json();
	const combined = filterMatchingOutlets([...(state.lastRestaurants || []), ...(data.restaurants || [])], rest);
	state.outletCache[key] = combined;
	return combined;
}
async function prefetchRestaurantOutlets(rest) {
	try {
		const outlets = await fetchRestaurantOutlets(rest);
		if (String(state.selectedRestaurant?.id) === String(rest?.id)) {
			updateOutletBadgeCount(rest, outlets);
		}
	} catch (_) {}
}
async function openOutletPicker() {
	const rest = state.selectedRestaurant;
	if (!rest) return;
	const modal = document.getElementById('modalOutletPicker');
	const titleEl = document.getElementById('outletPickerTitle');
	const listEl = document.getElementById('outletPickerList');
	if (!modal || !listEl) return;
	if (titleEl) titleEl.textContent = `📍 ${rest.name || 'Select Outlet'}`;
	modal.classList.remove('hidden');
	listEl.innerHTML = '<div style="padding:16px; text-align:center; color:var(--text-muted); font-size:13px;">Loading outlets...</div>';
	try {
		const outlets = await fetchRestaurantOutlets(rest);
		updateOutletBadgeCount(rest, outlets);
		outlets.sort((a, b) => {
			if (String(a.id) === String(rest.id)) return -1;
			if (String(b.id) === String(rest.id)) return 1;
			const openDiff = (b.isOpen === false ? 0 : 1) - (a.isOpen === false ? 0 : 1);
			if (openDiff !== 0) return openDiff;
			return (parseFloat(a.distance) || 999) - (parseFloat(b.distance) || 999);
		});
		if (outlets.length <= 1) {
			listEl.innerHTML = `<div style="padding:14px; text-align:center; color:var(--text-muted); font-size:13px;">Only 1 outlet (${escapeHtml(rest.areaName || 'Current')}) found near this address.</div>`;
			return;
		}
		listEl.innerHTML = outlets.map((o) => {
			const isCurrent = String(o.id) === String(rest.id);
			const isClosed = o.isOpen === false;
			return `
				<div onclick="switchOutlet('${escapeHtml(String(o.id))}')" style="padding:11px 12px; border-radius:12px; border:1.5px solid ${isCurrent ? 'var(--accent-primary, #0f8f8c)' : 'var(--border-color)'}; background:${isCurrent ? 'rgba(15, 143, 140,0.08)' : 'var(--bg-card)'}; cursor:pointer; display:flex; justify-content:space-between; align-items:center; gap:10px; opacity:${isClosed ? '0.6' : '1'};">
					<div style="min-width:0;">
						<div style="font-weight:700; font-size:13.5px; color:var(--text-main); display:flex; align-items:center; gap:6px;">
							<span>${escapeHtml(o.areaName || 'Outlet')}</span>
							${isCurrent ? '<span style="font-size:10px; padding:2px 6px; border-radius:999px; background:#0f8f8c; color:#fff;">CURRENT</span>' : ''}
							${isClosed ? '<span style="font-size:10px; padding:2px 6px; border-radius:999px; background:#ef4444; color:#fff;">CLOSED</span>' : ''}
						</div>
						<div style="font-size:12px; color:var(--text-muted); margin-top:2px;">★ ${escapeHtml(String(o.avgRating || '4.1'))} • ${escapeHtml(String(o.deliveryTime || '25-30 mins'))}</div>
					</div>
					<div style="text-align:right; flex-shrink:0;">
						<div style="font-size:12px; font-weight:700; color:var(--text-main);">${escapeHtml(String(o.distance || '2.1 KM'))}</div>
						<div style="font-size:11px; color:${isCurrent ? '#0f8f8c' : 'var(--text-muted)'};">${isCurrent ? 'Selected' : 'Switch →'}</div>
					</div>
				</div>
			`;
		}).join('');
	} catch (err) {
		listEl.innerHTML = '<div style="padding:14px; text-align:center; color:#ef4444; font-size:13px;">Failed to load outlets.</div>';
	}
}
function switchOutlet(id) {
	closeModal('modalOutletPicker');
	const rest = state.selectedRestaurant;
	if (!rest || String(id) === String(rest.id)) return;
	const key = getOutletCacheKey(rest);
	const cached = state.outletCache?.[key] || [];
	const target = cached.find((o) => String(o.id) === String(id));
	if (target) {
		state.lastRestaurants = state.lastRestaurants || [];
		if (!state.lastRestaurants.some((r) => String(r.id) === String(id))) {
			state.lastRestaurants.push(target);
		}
	}
	selectRestaurant(id);
}
function selectRestaurant(id, encName, encArea, isOpen = true) {
	const rest = (state.lastRestaurants || []).find((r) => String(r.id) === String(id)) || {
		id,
		name: decodeURIComponent(encName || ''),
		areaName: decodeURIComponent(encArea || ''),
	};
	state.selectedRestaurant = rest;
	// 1. Immediately populate Top Nav & Hero Restaurant Card
	const topTitleEl = document.getElementById('menuTopTitle');
	if (topTitleEl) topTitleEl.textContent = rest.name || 'Restaurant';
	const heroNameEl = document.getElementById('menuRestName');
	if (heroNameEl) heroNameEl.textContent = rest.name || 'Restaurant';
	const heroImgEl = document.getElementById('menuHeroImg');
	if (heroImgEl) {
		heroImgEl.src = rest.imageUrl || 'https://media-assets.swiggy.com/swiggy/image/upload/fl_lossy,f_auto,q_auto,w_508,h_320,c_fill/FOOD_CATALOG/IMAGES/CMS/2024/3/9/971fe499-fcb5-4530-b878-c03436738d70_7de95bb6-376b-463a-ac43-2a87bc633851_compressed';
	}
	const ratingEl = document.getElementById('menuRestRating');
	if (ratingEl) ratingEl.textContent = `★ ${rest.avgRating || '4.1'}`;
	const outletLocEl = document.getElementById('menuOutletLoc');
	if (outletLocEl) {
		const area = rest.areaName || state.selectedAddress?.city || 'Outlet';
		outletLocEl.innerHTML = `${escapeHtml(area)} <span>⌄</span>`;
	}
	const outletDistEl = document.getElementById('menuOutletDist');
	if (outletDistEl) outletDistEl.textContent = rest.distance || '2.1 KM';
	const outletSlaEl = document.getElementById('menuOutletSla');
	if (outletSlaEl) outletSlaEl.textContent = rest.deliveryTime || '25-30 mins';
	updateOutletBadgeCount(rest);
	prefetchRestaurantOutlets(rest);
	// 2. Reset filters
	state.menuVegFilter = false;
	state.menuDishQuery = '';
	const vegToggle = document.getElementById('vegFilterToggle');
	if (vegToggle) vegToggle.checked = false;
	const searchInput = document.getElementById('menuDishSearch');
	if (searchInput) searchInput.value = '';
	switchTab('menu');
	loadRestaurantMenu(id, rest);
}
async function loadRestaurantMenu(restaurantId, restObj = {}) {
	const menuContainer = document.getElementById('menuItemsList');
	if (menuContainer) {
		menuContainer.innerHTML = getSkeletonHtml(5, true);
	}
	try {
		const lat = state.selectedAddress?.lat || 25.6074;
		const lng = state.selectedAddress?.lng || 85.1587;
		const defaultCity = state.selectedAddress?.city || 'Patna';
		const params = new URLSearchParams({
			lat: String(lat),
			lng: String(lng),
			name: restObj.name || '',
			areaName: restObj.areaName || defaultCity,
			imageUrl: restObj.imageUrl || '',
			avgRating: restObj.avgRating || '4.1',
			deliveryTime: restObj.deliveryTime || '25-30 mins',
			distance: restObj.distance || '2.1 KM',
			cuisines: restObj.cuisines || '',
		});
		const res = await fetch(`/api/menu/${restaurantId}?${params.toString()}`);
		const data = await res.json();
		const rest = data.restaurant || restObj;
		const items = data.items || [];
		const menuOutlets = (data.outlets || []).map((o) => ({
			...o,
			name: rest.name || restObj.name || '',
			imageUrl: rest.imageUrl || restObj.imageUrl || '',
			avgRating: rest.avgRating || restObj.avgRating || '4.1',
			cuisines: rest.cuisines || restObj.cuisines || '',
		}));
		if (menuOutlets.length > 0) {
			state.outletCache = state.outletCache || {};
			const key = getOutletCacheKey(rest);
			const merged = filterMatchingOutlets([...(state.outletCache[key] || []), ...menuOutlets], rest);
			state.outletCache[key] = merged;
			updateOutletBadgeCount(rest, merged);
		}
		state.currentMenu = {
			restaurant: rest,
			items
		};
		renderMenuItems();
	} catch (err) {
		if (menuContainer) {
			menuContainer.innerHTML = '<div class="empty-hint">Failed to load menu items.</div>';
		}
	}
}

function toggleVegFilter() {
	const toggle = document.getElementById('vegFilterToggle');
	state.menuVegFilter = toggle ? toggle.checked : false;
	renderMenuItems();
}

function filterMenuDishes() {
	const input = document.getElementById('menuDishSearch');
	state.menuDishQuery = input ? input.value.trim().toLowerCase() : '';
	renderMenuItems();
}

function cycleMenuPriceSort() {
	const cur = state.menuPriceSort || '';
	const next = cur === '' ? 'asc' : (cur === 'asc' ? 'desc' : '');
	state.menuPriceSort = next;
	const btn = document.getElementById('btnMenuPriceSort');
	if (btn) {
		if (next === 'asc') {
			btn.textContent = '↑ Low to High';
			btn.style.borderColor = 'var(--primary)';
			btn.style.color = 'var(--primary)';
			btn.style.background = 'rgba(15, 143, 140, 0.08)';
		} else if (next === 'desc') {
			btn.textContent = '↓ High to Low';
			btn.style.borderColor = 'var(--primary)';
			btn.style.color = 'var(--primary)';
			btn.style.background = 'rgba(15, 143, 140, 0.08)';
		} else {
			btn.textContent = '⇅ Low to High';
			btn.style.borderColor = 'var(--border-color)';
			btn.style.color = 'var(--text-muted)';
			btn.style.background = 'var(--bg-card)';
		}
	}
	renderMenuItems();
}

function toggleCategoryAccordion(catId) {
	const listEl = document.getElementById(`cat-dishes-${catId}`);
	const chevEl = document.getElementById(`cat-chev-${catId}`);
	if (listEl) {
		if (listEl.style.display === 'none') {
			listEl.style.display = 'block';
			if (chevEl) chevEl.classList.remove('collapsed');
		} else {
			listEl.style.display = 'none';
			if (chevEl) chevEl.classList.add('collapsed');
		}
	}
}

let _menuRenderToken = 0;
function renderMenuItems() {
	const menuContainer = document.getElementById('menuItemsList');
	if (!menuContainer || !state.currentMenu || !state.currentMenu.items) return;
	const renderToken = ++_menuRenderToken;
	let items = state.currentMenu.items || [];
	// Filter Veg
	if (state.menuVegFilter) {
		items = items.filter((i) => i.isVeg === true);
	}
	// Filter Search Query
	if (state.menuDishQuery) {
		const q = state.menuDishQuery;
		items = items.filter((i) => (i.name && i.name.toLowerCase().includes(q)) || (i.category && i.category.toLowerCase().includes(q)));
	}
	if (items.length === 0) {
		menuContainer.innerHTML = '<div class="empty-hint">No matching dishes found.</div>';
		return;
	}
	// Group dishes by category
	const categoriesMap = new Map();
	items.forEach((item) => {
		const cat = item.category || 'Recommended Dishes';
		if (!categoriesMap.has(cat)) {
			categoriesMap.set(cat, []);
		}
		categoriesMap.get(cat).push(item);
	});
	const buildCategoryHtml = (catName, catDishes, catIndex) => {
		const catId = `cat_${catIndex}`;
		if (state.menuPriceSort === 'asc') {
			catDishes.sort((a, b) => Number(a.price || 0) - Number(b.price || 0));
		} else if (state.menuPriceSort === 'desc') {
			catDishes.sort((a, b) => Number(b.price || 0) - Number(a.price || 0));
		}
		let chunk = `
      <div class="category-section">
        <div class="category-header" onclick="toggleCategoryAccordion('${catId}')">
          <div class="cat-left">
            <span class="cat-title">${catName}</span>
            <span class="cat-count-pill">${catDishes.length}</span>
          </div>
          <svg id="cat-chev-${catId}" class="cat-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <polyline points="18 15 12 9 6 15" />
          </svg>
        </div>
        <div class="category-dishes" id="cat-dishes-${catId}">
    `;
		catDishes.forEach((item) => {
			const cartMatches = Object.values(state.cart.items).filter((ci) => ci.baseId === item.id || ci.id === item.id);
			const qty = cartMatches.reduce((sum, ci) => sum + ci.quantity, 0);
			const primaryCartId = cartMatches[0]?.id || item.id;
			const discountPct = (item.originalPrice && item.originalPrice > item.price) ? Math.round(((item.originalPrice - item.price) / item.originalPrice) * 100) : 0;
			const isOutOfStock = item.inStock === false;
			chunk += `
        <div class="dish-item-card" style="${isOutOfStock ? 'opacity:0.62;' : ''}">
          <div class="dish-item-info">
            <div class="${item.isVeg ? 'veg-symbol' : 'nonveg-symbol'}">
              <div class="${item.isVeg ? 'veg-symbol-dot' : 'nonveg-symbol-dot'}"></div>
            </div>
            <div class="dish-item-name">${item.name}</div>
            <div class="dish-price-row">
              <span class="dish-price">₹${item.price}</span>
            </div>
            ${item.originalPrice && item.originalPrice > item.price ? `<div class="dish-other-apps"><span>👀</span><span>Other apps: ₹${item.originalPrice}</span></div>` : ''}
            ${isOutOfStock ? `<div style="margin-top:4px; display:inline-block; font-size:11px; font-weight:700; color:#be185d; background:#fdf2f8; padding:2px 8px; border-radius:6px;">${escapeHtml(item.nextAvailableText || 'Currently unavailable')}</div>` : ''}
            ${item.description ? `<div class="dish-item-desc">${item.description}</div>` : ''}
          </div>
          <div class="dish-img-action-wrap">
            ${item.imageUrl ? `<img class="dish-thumb-img" style="${isOutOfStock ? 'filter:grayscale(1);' : ''}" loading="lazy" decoding="async" src="${item.imageUrl}" alt="${item.name}" onerror="if(!this.dataset.retried){this.dataset.retried='1'; this.src=this.src.replace('media-assets.swiggy.com', 'toing-media-assets.swiggy.com');}" />` : '<div class="dish-thumb-empty"></div>'}
            <div class="dish-btn-overlay">
              ${isOutOfStock ? `
                <button class="dish-add-pill-btn" disabled style="background:#e2e8f0; color:#64748b; border-color:#cbd5e1; cursor:not-allowed; font-size:11px;">Unavailable</button>
              ` : (qty > 0 ? `
                <div class="qty-counter-pill" id="qty-pill-${item.id}">
                  <button class="qty-btn" onclick="updateCartQty('${primaryCartId}', -1)">−</button>
                  <span>${qty}</span>
                  <button class="qty-btn" onclick="handleAddToCart('${item.id}')">+</button>
                </div>
              ` : `
                <button class="dish-add-pill-btn" id="btn-add-${item.id}" onclick="handleAddToCart('${item.id}')">ADD</button>
              `)}
            </div>
            ${!isOutOfStock && item.customisable ? '<div class="dish-customisable-sub">Customisable</div>' : ''}
          </div>
        </div>
      `;
		});
		chunk += `
        </div>
      </div>
    `;
		return chunk;
	};
	const entries = Array.from(categoriesMap.entries());
	let firstHtml = '';
	let firstDishCount = 0;
	let cursor = 0;
	while (cursor < entries.length && (cursor === 0 || firstDishCount < 35)) {
		const [cName, cDishes] = entries[cursor];
		firstHtml += buildCategoryHtml(cName, cDishes, cursor + 1);
		firstDishCount += cDishes.length;
		cursor++;
	}
	menuContainer.innerHTML = firstHtml;
	if (cursor < entries.length) {
		const renderNextBatch = () => {
			if (renderToken !== _menuRenderToken) return;
			let batchHtml = '';
			let batchCount = 0;
			while (cursor < entries.length && (batchCount === 0 || batchCount < 35)) {
				const [cName, cDishes] = entries[cursor];
				batchHtml += buildCategoryHtml(cName, cDishes, cursor + 1);
				batchCount += cDishes.length;
				cursor++;
			}
			if (batchHtml) menuContainer.insertAdjacentHTML('beforeend', batchHtml);
			if (cursor < entries.length) requestAnimationFrame(renderNextBatch);
		};
		requestAnimationFrame(renderNextBatch);
	}
}

function handleBuyNow(itemId) {
	handleAddToCart(itemId);
	switchTab('cart');
}

function selectPaymentMethod(radio) {
	document.querySelectorAll('.pay-method-opt').forEach((lbl) => {
		lbl.style.borderColor = 'var(--border-color)';
		lbl.style.background = 'transparent';
	});
	if (radio.parentElement) {
		radio.parentElement.style.borderColor = 'var(--primary)';
		radio.parentElement.style.background = 'var(--primary-light)';
	}
}
// ==========================================
// 3.6. ITEM CUSTOMISATION BOTTOM SHEET
// ==========================================
let currentCustomisingDish = null;

function openCustomiseModal(item) {
	currentCustomisingDish = item;
	const modal = document.getElementById('modalCustomiseDish');
	const titleEl = document.getElementById('custDishTitle');
	const basePriceEl = document.getElementById('custDishBasePrice');
	const bodyEl = document.getElementById('custSheetBody');
	if (titleEl) titleEl.textContent = item.name;
	if (basePriceEl) basePriceEl.textContent = `Base Price: ₹${item.price}`;
	let html = '';
	(item.addonGroups || []).forEach((grp, gIdx) => {
		const isRadio = grp.type === 'radio' || grp.max === 1;
		html += `
      <div class="addon-group-section" data-group-id="${grp.id}">
        <div class="addon-group-header">
          <div class="addon-group-title">${grp.name}</div>
          <div class="addon-group-sub">${grp.subText || 'Optional'}</div>
        </div>
        <div class="addon-group-choices">
    `;
		(grp.choices || []).forEach((ch, cIdx) => {
			const inputName = `addon_grp_${grp.id}`;
			const inputId = `opt_${grp.id}_${cIdx}`;
			const inputType = isRadio ? 'radio' : 'checkbox';
			const isFirstRadio = isRadio && cIdx === 0 && grp.min === 1;
			html += `
        <label class="addon-choice-item" for="${inputId}">
          <div class="addon-choice-left">
            <input 
              type="${inputType}" 
              name="${inputName}" 
              id="${inputId}" 
              class="addon-choice-input"
              data-group-id="${grp.id}"
              data-group-name="${grp.name}"
              data-is-addon="${grp.isAddon ? '1' : '0'}"
              data-choice-id="${ch.id}"
              data-choice-name="${ch.name}"
              data-choice-price="${ch.price}"
              ${isFirstRadio ? 'checked' : ''}
              onchange="updateCustomiseTotal()"
            />
            <div class="${ch.isVeg ? 'veg-symbol' : 'nonveg-symbol'}" style="margin-bottom:0; flex-shrink:0;">
              <div class="${ch.isVeg ? 'veg-symbol-dot' : 'nonveg-symbol-dot'}"></div>
            </div>
            <span class="addon-choice-name">${ch.name}</span>
          </div>
          <span class="addon-choice-price">${ch.price > 0 ? '+₹' + ch.price : 'Free'}</span>
        </label>
      `;
		});
		html += `
        </div>
      </div>
    `;
	});
	if (bodyEl) bodyEl.innerHTML = html;
	updateCustomiseTotal();
	if (modal) modal.classList.remove('hidden');
}

function closeCustomiseModal() {
	const modal = document.getElementById('modalCustomiseDish');
	if (modal) modal.classList.add('hidden');
	currentCustomisingDish = null;
}

function updateCustomiseTotal() {
	if (!currentCustomisingDish) return;
	let total = currentCustomisingDish.price;
	const checkedInputs = document.querySelectorAll('#custSheetBody input:checked');
	checkedInputs.forEach((inp) => {
		const extra = parseFloat(inp.dataset.choicePrice || 0);
		if (!isNaN(extra)) {
			total += extra;
		}
	});
	const rounded = Math.round(total);
	const footerTotal = document.getElementById('custFooterTotal');
	const btnPrice = document.getElementById('custAddBtnPrice');
	if (footerTotal) footerTotal.textContent = `₹${rounded}`;
	if (btnPrice) btnPrice.textContent = `₹${rounded}`;
}

async function confirmCustomiseAddToCart() {
	if (!currentCustomisingDish || !state.currentMenu) return;
	const rest = state.currentMenu.restaurant;
	if (state.cart.restaurantId && String(state.cart.restaurantId) !== String(rest.id)) {
		if (!(await tgConfirm(`Your cart already contains items from "${state.cart.restaurantName}". Reset cart and add from "${rest.name}"?`))) {
			return;
		}
		state.cart.items = {};
		state.cart.couponCode = '';
		state.cart.discount = 0;
	}
	state.cart.restaurantId = rest.id;
	state.cart.restaurantName = rest.name;
	state.cart.restaurantArea = rest.area || rest.locality || '';
	state.cart.restaurantSla = rest.deliveryTime || rest.slaString || '';
	state.cart.restaurantDistance = rest.distance || '';
	state.cart.restaurantImage = rest.imageUrl || '';
	const selectedAddons = [];
	const selectedVariants = [];
	let total = currentCustomisingDish.price;
	const checkedInputs = document.querySelectorAll('#custSheetBody input:checked');
	checkedInputs.forEach((inp) => {
		const extra = parseFloat(inp.dataset.choicePrice || 0);
		total += isNaN(extra) ? 0 : extra;
		if (inp.type === 'radio' && inp.dataset.isAddon !== '1') {
			selectedVariants.push({
				group_id: String(inp.dataset.groupId || ''),
				variation_id: String(inp.dataset.choiceId || ''),
				name: inp.dataset.choiceName || '',
				price: isNaN(extra) ? 0 : extra,
				isSelected: false,
			});
		} else {
			selectedAddons.push({
				id: inp.dataset.choiceId,
				choice_id: String(inp.dataset.choiceId || ''),
				group_id: String(inp.dataset.groupId || ''),
				name: inp.dataset.choiceName || '',
				price: isNaN(extra) ? 0 : extra,
				groupName: inp.dataset.groupName,
			});
		}
	});
	const roundedPrice = Math.round(total);
	const addonKey = [...selectedVariants.map((v) => v.variation_id), ...selectedAddons.map((a) => a.id)].sort().join('_');
	const cartItemId = `${currentCustomisingDish.id}${addonKey ? '_' + addonKey : ''}`;
	if (state.cart.items[cartItemId]) {
		state.cart.items[cartItemId].quantity += 1;
	} else {
		state.cart.items[cartItemId] = {
			id: cartItemId,
			baseId: currentCustomisingDish.id,
			name: currentCustomisingDish.name,
			basePrice: currentCustomisingDish.price,
			price: roundedPrice,
			quantity: 1,
			isVeg: currentCustomisingDish.isVeg,
			imageUrl: currentCustomisingDish.imageUrl,
			addons: selectedAddons,
			variants: selectedVariants,
		};
	}
	showToast(`Added "${currentCustomisingDish.name}" to Cart! 🛒`);
	closeCustomiseModal();
	renderMenuItems();
	updateFloatingCartBar();
	updateCartView();
}

async function handleAddToCart(itemId) {
	if (!state.currentMenu) return;
	const item = state.currentMenu.items.find((i) => String(i.id) === String(itemId));
	if (!item) return;
	const rest = state.currentMenu.restaurant;
	// Check if adding from another restaurant
	if (state.cart.restaurantId && String(state.cart.restaurantId) !== String(rest.id)) {
		if (!(await tgConfirm(`Your cart already contains items from "${state.cart.restaurantName}". Reset cart and add from "${rest.name}"?`))) {
			return;
		}
		state.cart.items = {};
		state.cart.couponCode = '';
		state.cart.discount = 0;
	}
	// If item is customisable and has addon groups, open the customisation modal
	if (item.customisable && item.addonGroups && item.addonGroups.length > 0) {
		openCustomiseModal(item);
		return;
	}
	state.cart.restaurantId = rest.id;
	state.cart.restaurantName = rest.name;
	state.cart.restaurantArea = rest.area || rest.locality || '';
	state.cart.restaurantSla = rest.deliveryTime || rest.slaString || '';
	state.cart.restaurantDistance = rest.distance || '';
	state.cart.restaurantImage = rest.imageUrl || '';
	if (state.cart.items[item.id]) {
		state.cart.items[item.id].quantity += 1;
	} else {
		state.cart.items[item.id] = {
			id: item.id,
			baseId: item.id,
			name: item.name,
			basePrice: item.price,
			price: item.price,
			quantity: 1,
			isVeg: item.isVeg,
			imageUrl: item.imageUrl,
			addons: [],
		};
	}
	showToast(`Added "${item.name}" to Cart! 🛒`);
	renderMenuItems();
	updateFloatingCartBar();
	updateCartView();
}

function updateCartQty(itemId, delta) {
	const item = state.cart.items[itemId];
	if (!item) return;
	item.quantity += delta;
	if (item.quantity <= 0) {
		delete state.cart.items[itemId];
		showToast(`Removed from Cart`);
	}
	// If no items left, clear restaurant
	if (Object.keys(state.cart.items).length === 0) {
		state.cart.restaurantId = null;
		state.cart.restaurantName = '';
		state.cart.restaurantArea = '';
		state.cart.restaurantSla = '';
		state.cart.restaurantDistance = '';
		state.cart.restaurantImage = '';
		state.cart.couponCode = '';
		state.cart.discount = 0;
		state.cart.cookingRequest = '';
		state.cart.fcClaimed = true;
		state.cart.fcManuallyToggled = false;
	}
	renderMenuItems();
	updateFloatingCartBar();
	updateCartView();
}

function updateFloatingCartBar() {
	const bar = document.getElementById('floatingCartBar');
	const countEl = document.getElementById('floatCartCount');
	const totalEl = document.getElementById('floatCartTotal');
	const items = Object.values(state.cart.items);
	const totalCount = items.reduce((sum, i) => sum + i.quantity, 0);
	const totalPrice = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
	if (totalCount > 0 && state.activeTab !== 'cart') {
		countEl.textContent = `${totalCount} ${totalCount === 1 ? 'Item' : 'Items'}`;
		totalEl.textContent = `₹${totalPrice}`;
		bar.classList.remove('hidden');
	} else {
		bar.classList.add('hidden');
	}
}

async function clearCart() {
	if (!(await tgConfirm('Clear all items from your cart?'))) return;
	state.cart.items = {};
	state.cart.restaurantId = null;
	state.cart.restaurantName = '';
	state.cart.restaurantArea = '';
	state.cart.restaurantSla = '';
	state.cart.restaurantDistance = '';
	state.cart.restaurantImage = '';
	state.cart.couponCode = '';
	state.cart.discount = 0;
	state.cart.cookingRequest = '';
	state.cart.fcClaimed = true;
	state.cart.fcManuallyToggled = false;
	showToast('Cart cleared');
	renderMenuItems();
	updateFloatingCartBar();
	updateCartView();
}
// ==========================================
// 4. CART & CHECKOUT (1:1 TOING BOT)
// ==========================================
function updateCartView() {
	const items = Object.values(state.cart.items);
	const emptyState = document.getElementById('cartEmptyState');
	const contentWrap = document.getElementById('cartContentWrap');
	const stickyPayBar = document.getElementById('cartStickyPayBar');
	if (items.length === 0) {
		if (emptyState) emptyState.classList.remove('hidden');
		if (contentWrap) contentWrap.classList.add('hidden');
		if (stickyPayBar) stickyPayBar.classList.add('hidden');
		return;
	}
	if (emptyState) emptyState.classList.add('hidden');
	if (contentWrap) contentWrap.classList.remove('hidden');
	if (state.activeTab === 'cart' && stickyPayBar) stickyPayBar.classList.remove('hidden');
	// 1. Delivering to Home card
	const cartAddressTitle = document.getElementById('cartAddressTitle');
	const cartAddressSub = document.getElementById('cartAddressSub');
	if (state.selectedAddress) {
		const rawTag = String(state.selectedAddress.tag || state.selectedAddress.annotation || 'Home').toLowerCase();
		const capitalizedTag = rawTag.charAt(0).toUpperCase() + rawTag.slice(1);
		if (cartAddressTitle) cartAddressTitle.textContent = `Delivering to ${capitalizedTag}`;
		const fullAddr = formatFullAddress(state.selectedAddress);
		if (cartAddressSub) {
			cartAddressSub.textContent = fullAddr || 'Selected Address';
			cartAddressSub.title = fullAddr;
		}
	} else {
		if (cartAddressTitle) cartAddressTitle.textContent = 'Delivering to Home';
		if (cartAddressSub) cartAddressSub.textContent = 'Select delivery address';
	}
	// 2. Your Order Section Header
	const totalCount = items.reduce((sum, i) => sum + i.quantity, 0);
	const rawItemTotal = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
	const headerSummary = document.getElementById('cartHeaderSummary');
	if (headerSummary) {
		headerSummary.textContent = `${totalCount} ${totalCount === 1 ? 'item' : 'items'} • ₹${rawItemTotal}`;
	}
	// Restaurant details
	const restLogo = document.getElementById('cartRestLogo');
	const restTitle = document.getElementById('cartRestaurantTitle');
	const restSub = document.getElementById('cartRestSubSla');
	if (restTitle) restTitle.textContent = state.cart.restaurantName || 'Restaurant';
	if (restSub) {
		const area = state.cart.restaurantArea || '';
		const sla = state.cart.restaurantSla || '';
		restSub.textContent = [area, sla].filter(Boolean).join(' • ');
	}
	if (restLogo && state.cart.restaurantImage) {
		restLogo.src = state.cart.restaurantImage;
	}
	// Dishes List (1:1 with Decoders Toing Screenshot)
	const cartList = document.getElementById('cartItemsList');
	if (cartList) {
		let dishesHtml = '';
		items.forEach((item) => {
			const isVeg = item.isVeg !== false;
			const customParts = [...(item.variants || []), ...(item.addons || [])];
			const addonsText = customParts.length > 0 ? customParts.map(a => `${a.name}${a.price ? ` (+₹${Math.round(a.price)})` : ''}`).join(', ') : '';
			dishesHtml += `
        <div class="cart-dish-row">
          <div class="cart-dish-info-col">
            <div class="cart-dish-symbol ${isVeg ? 'veg' : 'nonveg'}">
              <div class="cart-dish-dot"></div>
            </div>
            <div>
              <div class="cart-dish-name">${item.name}</div>
              ${addonsText ? `<div class="cart-dish-addons-sub">+ ${addonsText}</div>` : ''}
            </div>
          </div>
          <div class="cart-dish-actions-col">
            <div class="cart-qty-pill-dark">
              ${item.quantity === 1 ? `
                <button onclick="updateCartQty('${item.id}', -1)" title="Remove item">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                </button>
              ` : `
                <button onclick="updateCartQty('${item.id}', -1)" title="Decrease">−</button>
              `}
              <span>${item.quantity}</span>
              <button onclick="updateCartQty('${item.id}', 1)" title="Increase">+</button>
            </div>
            <div class="cart-dish-price">₹${item.price * item.quantity}</div>
          </div>
        </div>
      `;
		});
		cartList.innerHTML = dishesHtml;
	}
	// Cooking Request Text
	const cookingReqEl = document.getElementById('cookingReqText');
	if (cookingReqEl) {
		if (state.cart.cookingRequest) {
			cookingReqEl.textContent = `Note: "${state.cart.cookingRequest}" (tap to edit)`;
		} else {
			cookingReqEl.textContent = 'Add cooking request';
		}
	}
	// Bill Calculations (live Swiggy /api/cart/update values with fallback)
	renderCartBill(rawItemTotal);
	syncCartBillWithApi(items, rawItemTotal);
	fetchCoupons();
}
let cartBillSyncTimer = null;
let cartBillSyncKey = '';

function renderCartBill(rawItemTotal) {
	const live = state.cart.liveBill;
	const deliveryFee = live ? Number(live.deliveryFee || 0) : null;
	const taxes = live ? Number(live.taxes || 0) : null;
	const couponDiscount = live ? Number(live.couponDiscount || 0) : Number(state.cart.discount || 0);
	if (live) {
		state.cart.discount = couponDiscount;
	}
	const fcDiscount = live ? Number(live.referralCash || 0) : 0;
	state.cart.fcClaimed = fcDiscount > 0;
	const toPay = (live && live.orderTotal > 0) ? Math.round(Number(live.orderTotal)) : Math.max(0, Math.round(rawItemTotal + (deliveryFee || 0) + (taxes || 0) - couponDiscount - fcDiscount));
	const origTotalEl = document.getElementById('billOrigItemTotal');
	if (origTotalEl) {
		if (live && live.strikeOffItemTotal) {
			origTotalEl.textContent = `₹${live.strikeOffItemTotal}`;
			origTotalEl.style.display = '';
		} else {
			origTotalEl.textContent = '';
			origTotalEl.style.display = 'none';
		}
	}
	const displayItemTotal = (live && Number(live.itemTotal) > 0) ? Number(live.itemTotal) : rawItemTotal;
	document.getElementById('billItemTotal').textContent = `₹${displayItemTotal.toFixed(2)}`;
	const delivLabel = document.getElementById('billDeliveryLabel');
	if (delivLabel) {
		delivLabel.textContent = (live && live.deliveryLabel) ? live.deliveryLabel : (state.cart.restaurantDistance ? `Delivery Fee ${state.cart.restaurantDistance}` : 'Delivery Fee');
	}
	const delivFeeEl = document.getElementById('billDeliveryFee');
	if (delivFeeEl) {
		if (deliveryFee === null) {
			delivFeeEl.textContent = '...';
		} else if (deliveryFee === 0 || live?.isFreeDelivery) {
			const strikeVal = live?.deliveryStrikeOff || '25';
			const strike = strikeVal ? `<span class="strikethrough-gray" style="margin-right:4px;">₹${strikeVal}</span>` : '';
			delivFeeEl.innerHTML = `${strike}<span class="text-green-bold">FREE</span>`;
		} else {
			delivFeeEl.textContent = `₹${deliveryFee}`;
		}
	}
	document.getElementById('billTaxes').textContent = taxes === null ? '...' : `₹${taxes}`;
	// Coupon discount row
	const discRow = document.getElementById('billDiscountRow');
	if (discRow) {
		if (couponDiscount > 0) {
			discRow.style.display = 'flex';
			document.getElementById('appliedCouponTag').textContent = state.cart.couponCode;
			document.getElementById('billDiscount').textContent = `-₹${couponDiscount}`;
		} else {
			discRow.style.display = 'none';
		}
	}
	// Food coin discount row
	const fcRow = document.getElementById('billFcDiscountRow');
	if (fcRow) {
		fcRow.style.display = fcDiscount > 0 ? 'flex' : 'none';
		const fcValEl = document.getElementById('billFcDiscount');
		if (fcValEl) fcValEl.textContent = `-₹${fcDiscount}`;
	}
	const fcBtnText = document.getElementById('claimFcBtnText');
	if (fcBtnText) {
		fcBtnText.textContent = live ? (fcDiscount > 0 ? `Claimed ₹${fcDiscount} FC ✔` : '₹0 FC on Account') : (state.cart.fcClaimed ? 'Claimed ₹50 FC ✔' : 'Claim ₹50 FC');
	}
	// Update Apply Coupon card & BHIM ON/OFF badge
	const cTitle = document.getElementById('couponCardTitle');
	const cSub = document.getElementById('couponCardSub');
	const bhimBadge = document.getElementById('bhimStatusBadge');
	if (cTitle && cSub) {
		if (state.cart.couponCode) {
			cTitle.textContent = `Coupon '${state.cart.couponCode}' applied`;
			cSub.textContent = couponDiscount > 0 ? `Saved ₹${couponDiscount} on this order` : (state.cart.couponCode === 'NAVIUPINEW' ? 'Pay via Navi UPI app for ₹30 off' : 'Applied on Swiggy');
		} else if (state.cart.bhimStatus === 'off') {
			cTitle.textContent = 'Apply coupon';
			cSub.textContent = state.cart.bhimReason || 'NAVIUPINEW ₹30 not available on this account';
		} else {
			cTitle.textContent = 'Apply coupon';
			cSub.textContent = 'See offers for this restaurant';
		}
	}
	if (bhimBadge) {
		if (state.cart.couponCode === 'NAVIUPINEW' || state.cart.bhimStatus === 'applied') {
			bhimBadge.textContent = 'NAVI ON ✓';
			bhimBadge.style.background = 'rgba(22, 163, 74, 0.14)';
			bhimBadge.style.color = '#16a34a';
			bhimBadge.style.border = '1px solid rgba(22, 163, 74, 0.3)';
			bhimBadge.classList.remove('hidden');
		} else if (state.cart.bhimStatus === 'off') {
			bhimBadge.textContent = 'NAVI OFF';
			bhimBadge.style.background = 'rgba(239, 68, 68, 0.12)';
			bhimBadge.style.color = '#dc2626';
			bhimBadge.style.border = '1px solid rgba(239, 68, 68, 0.25)';
			bhimBadge.classList.remove('hidden');
		} else if (state.cart.bhimStatus === 'need_99') {
			bhimBadge.textContent = 'NAVI ₹99+';
			bhimBadge.style.background = 'rgba(148, 163, 184, 0.14)';
			bhimBadge.style.color = 'var(--text-muted)';
			bhimBadge.style.border = '1px solid rgba(148, 163, 184, 0.25)';
			bhimBadge.classList.remove('hidden');
		} else {
			bhimBadge.classList.add('hidden');
		}
	}
	document.getElementById('billGrandTotal').textContent = `₹${toPay}`;
	// Sticky pay bar elements
	const stickyAmt = document.getElementById('stickyPayAmount');
	if (stickyAmt) stickyAmt.textContent = `₹${toPay}`;
	updateWalletUi();
}

function syncCartBillWithApi(items, rawItemTotal) {
	if (!state.activeAccount || !items || items.length === 0) {
		state.cart.liveBill = null;
		return;
	}
	const key = JSON.stringify({
		u: state.activeAccount?._id || state.activeAccount?.phone || '',
		r: state.cart.restaurantId,
		a: state.selectedAddressId,
		c: state.cart.couponCode || '',
		i: items.map((x) => `${x.id}:${x.quantity}:${x.price}`),
	});
	if (key === cartBillSyncKey && state.cart.liveBill) return;
	if (cartBillSyncTimer) clearTimeout(cartBillSyncTimer);
	cartBillSyncTimer = setTimeout(async () => {
		try {
			const res = await fetch('/api/cart/update', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					restaurantId: state.cart.restaurantId,
					restaurantName: state.cart.restaurantName || '',
					items,
					cookingRequest: state.cart.cookingRequest || '',
					couponCode: state.cart.couponCode || '',
					autoApplyBhim: !state.cart.couponManuallyRemoved,
					lat: state.selectedAddress?.lat,
					lng: state.selectedAddress?.lng,
					addressId: state.selectedAddressId,
				}),
			});
			const data = await res.json();
			if (data.success && data.bill) {
				cartBillSyncKey = key;
				state.cart.liveBill = data.bill;
				state.cart.bhimStatus = data.bhimStatus || '';
				state.cart.bhimReason = data.bhimReason || '';
				if (data.autoAppliedCoupon && data.autoAppliedCoupon.code && !state.cart.couponCode) {
					state.cart.couponCode = data.autoAppliedCoupon.code;
					state.cart.discount = Number(data.autoAppliedCoupon.discount || 0);
					showToast(`🎉 ${state.cart.couponCode} auto-applied! Saved ₹${state.cart.discount}`);
					fetchCoupons();
				} else if ((data.bhimStatus === 'off' || data.bhimStatus === 'need_99') && String(state.cart.couponCode || '').toUpperCase() === 'NAVIUPINEW' && Number(data.bill.couponDiscount || 0) === 0) {
					state.cart.couponCode = '';
					state.cart.discount = 0;
				}
				renderCartBill(rawItemTotal);
			} else if (data && data.error) {
				showToast(data.error, true);
				const delEl = document.getElementById('billDeliveryFee');
				const taxEl = document.getElementById('billTaxes');
				if (delEl && delEl.textContent === '...') delEl.textContent = 'N/A';
				if (taxEl && taxEl.textContent === '...') taxEl.textContent = 'N/A';
			}
		} catch (e) {}
	}, 80);
}

function openCookingRequestPrompt() {
	const current = state.cart.cookingRequest || '';
	const note = prompt('Add cooking instructions for restaurant (e.g. Less spicy, extra sauce, no onions):', current);
	if (note !== null) {
		state.cart.cookingRequest = note.trim();
		updateCartView();
		if (state.cart.cookingRequest) {
			showToast('Cooking request saved');
		}
	}
}

function toggleCouponSection() {
	const drawer = document.getElementById('cartCouponDrawer');
	const chevron = document.getElementById('couponChevron');
	if (!drawer) return;
	const isHidden = drawer.classList.toggle('hidden');
	if (chevron) {
		chevron.textContent = isHidden ? '›' : 'ˇ';
	}
}
async function claimFoodCoinDiscount() {
	if (!state.activeAccount) {
		showToast('Please login to an account first', true);
		return;
	}
	showToast('Claiming ₹50 Food Coins on Swiggy...');
	try {
		const res = await fetch('/api/tools/claim-refer', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				referralCode: '31DC392'
			}),
		});
		const data = await res.json();
		if (data.success) {
			showToast(`⚡ ${data.message || '₹50 Food Coins claimed!'}`);
		} else {
			showToast(data.error || 'FC claim not eligible on this account', true);
		}
	} catch (e) {
		showToast('Failed to claim FC', true);
	}
	state.cart.fcManuallyToggled = true;
	cartBillSyncKey = '';
	updateCartView();
}

function refreshBillDetails() {
	showToast('Refreshing bill details...');
	updateCartView();
}

function setCartPaymentMethod(method) {
	state.cart.paymentMethod = method;
	const upiBox = document.getElementById('optPayUPI');
	const codBox = document.getElementById('optPayCOD');
	const checkUpi = document.getElementById('checkPayUPI');
	const checkCod = document.getElementById('checkPayCOD');
	const upiWrap = document.getElementById('upiCollectInputWrap');
	const checkSvg = '<svg width="20" height="20" viewBox="0 0 24 24" fill="#10b981"><circle cx="12" cy="12" r="10"></circle><polyline points="8 12 11 15 16 9" stroke="#fff" stroke-width="2.5" fill="none"></polyline></svg>';
	if (upiBox) upiBox.classList.toggle('selected', method !== 'Cash');
	if (codBox) codBox.classList.toggle('selected', method === 'Cash');
	if (checkUpi) {
		checkUpi.className = method !== 'Cash' ? 'pay-opt-check' : 'pay-opt-radio-empty';
		checkUpi.innerHTML = method !== 'Cash' ? checkSvg : '';
	}
	if (checkCod) {
		checkCod.className = method === 'Cash' ? 'pay-opt-check' : 'pay-opt-radio-empty';
		checkCod.innerHTML = method === 'Cash' ? checkSvg : '';
	}
	if (upiWrap) {
		upiWrap.style.display = method !== 'Cash' ? 'block' : 'none';
	}
}
async function loadPaymentOptions() {
	try {
		const addrId = state.selectedAddress?.id || '';
		const res = await fetch(`/api/payment-options${addrId ? '?addressId=' + encodeURIComponent(addrId) : ''}`);
		const data = await res.json();
		const codBox = document.getElementById('optPayCOD');
		const codName = document.getElementById('codNameText');
		const codDesc = document.getElementById('codDescText');
		if (codBox && data.success) {
			if (data.codEnabled) {
				codBox.classList.remove('disabled');
				if (codName) codName.style.color = '';
				if (codDesc) {
					codDesc.className = 'pay-opt-desc';
					codDesc.textContent = 'Pay cash or ask for QR code';
				}
			} else {
				codBox.classList.add('disabled');
				if (codName) codName.style.color = 'var(--text-muted)';
				if (codDesc) {
					codDesc.className = 'pay-opt-badge-soon';
					codDesc.textContent = 'Currently unavailable';
				}
			}
		}
	} catch (e) {}
}
let lastCouponsFetchKey = '';
async function fetchCoupons(force = false) {
	const container = document.getElementById('couponList');
	if (!container) return;
	try {
		const items = Object.values(state.cart.items || {});
		const cartValue = Math.max(0, Math.round(items.reduce((s, i) => s + Number(i.price || 0) * Number(i.quantity || 1), 0)));
		const fetchKey = `${state.cart.restaurantId || ''}_${cartValue}_${state.cart.couponCode || ''}_${state.activeAccount?._id || ''}`;
		if (!force && fetchKey === lastCouponsFetchKey) return;
		lastCouponsFetchKey = fetchKey;
		const params = new URLSearchParams();
		if (state.cart.restaurantId) params.set('restaurantId', state.cart.restaurantId);
		if (cartValue > 0) params.set('cartValue', String(cartValue));
		if (state.selectedAddress?.lat) params.set('lat', String(state.selectedAddress.lat));
		if (state.selectedAddress?.lng) params.set('lng', String(state.selectedAddress.lng));
		const res = await fetch(`/api/coupons?${params.toString()}`);
		const data = await res.json();
		const coupons = data.coupons || [];
		if (coupons.length === 0) {
			container.innerHTML = '<div style="font-size:12px; color:var(--text-muted); padding:8px;">No live coupons available for this order.</div>';
			return;
		}
		let html = '';
		coupons.forEach((c) => {
			const isApplied = state.cart.couponCode === c.code;
			const isLocked = Boolean(c.locked || /^add\s*₹/i.test(String(c.subtitle || '').trim())) && !isApplied;
			html += `
        <div class="address-card-item" style="cursor:${isLocked ? 'not-allowed' : 'pointer'}; opacity:${isLocked ? '0.6' : '1'}; display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;" ${isLocked ? '' : `onclick="selectCoupon('${c.code}')"`}>
          <div style="flex:1; margin-right:12px;">
            <div class="address-card-top" style="margin-bottom:4px; display:flex; align-items:center; gap:6px;">
              <span class="badge-tag tag-account" style="font-weight:700;">${c.code}</span>
              ${c.ribbonText ? `<span class="badge-tag" style="background:rgba(34,197,94,0.15); color:#22c55e; font-size:10px;">${c.ribbonText}</span>` : ''}
            </div>
            <div style="font-size:12px; font-weight:600; color:var(--text-main);">${c.subtitle || c.title}</div>
            <div style="font-size:11px; color:var(--text-muted); line-height:1.3; margin-top:2px;">${c.description}</div>
          </div>
          <button class="pill-btn ${isApplied ? 'green-pill' : (isLocked ? '' : 'purple-pill')}" ${isLocked ? 'disabled style="font-size:11px; padding:6px 12px; white-space:nowrap; background:rgba(148,163,184,0.18); color:var(--text-muted); border:1px solid rgba(148,163,184,0.25); cursor:not-allowed;"' : 'style="font-size:11px; padding:6px 14px; white-space:nowrap;"'}>
            ${isApplied ? 'APPLIED ✓' : (isLocked ? '🔒 LOCKED' : 'APPLY')}
          </button>
        </div>
      `;
		});
		container.innerHTML = html;
	} catch (err) {
		container.innerHTML = '<div style="font-size:12px; color:var(--text-muted);">Failed to load offers.</div>';
	}
}

function selectCoupon(code) {
	document.getElementById('inputCouponCode').value = code;
	handleApplyCoupon();
}
async function handleApplyCoupon() {
	const code = (document.getElementById('inputCouponCode').value || '').trim().toUpperCase();
	if (!code) {
		showToast('Enter a coupon code', true);
		return;
	}
	setButtonLoading('btnApplyCoupon', true);
	try {
		const res = await fetch('/api/coupons/apply', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				couponCode: code
			}),
		});
		const data = await res.json();
		if (data.success) {
			state.cart.couponCode = code;
			state.cart.discount = data.discount || 50;
			updateCartView();
			showToast(data.message || `🎉 Coupon ${code} applied! Saved ₹${state.cart.discount}`);
		} else {
			showToast(data.error || 'Invalid coupon code', true);
		}
	} catch (err) {
		showToast('Failed to apply coupon', true);
	} finally {
		setButtonLoading('btnApplyCoupon', false);
	}
}
async function handlePlaceOrder() {
	const items = Object.values(state.cart.items);
	if (items.length === 0) {
		showToast('Add items to cart before placing order!', true);
		return;
	}
	// Orders are completely free — no order fee or deposit check required.
	const btn = document.getElementById('btnPlaceOrder');
	const stickyBtn = document.getElementById('btnStickyPayOrder');
	if (btn) setButtonLoading(btn, true, 'Placing Order...');
	if (stickyBtn) setButtonLoading(stickyBtn, true, 'Processing...');
	const itemTotal = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
	const deliveryFee = state.cart.liveBill ? Number(state.cart.liveBill.deliveryFee || 0) : 0;
	const taxes = state.cart.liveBill ? Number(state.cart.liveBill.taxes || 0) : 0;
	const fcDiscount = state.cart.fcClaimed ? 50 : 0;
	const total = Math.max(0, Math.round(itemTotal + deliveryFee + taxes - (state.cart.discount || 0) - fcDiscount));
	const payMethod = state.cart.paymentMethod || 'UPIIntent';
	const upiVpa = (document.getElementById('inputUpiVpa')?.value || '').trim();
	try {
		const res = await fetch('/api/orders/place', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				items,
				restaurantId: state.cart.restaurantId,
				restaurantName: state.cart.restaurantName,
				total,
				address: formatFullAddress(state.selectedAddress) || 'Delivery Address',
				addressId: state.selectedAddress?.id || state.selectedAddressId || '',
				lat: state.selectedAddress?.lat,
				lng: state.selectedAddress?.lng,
				couponCode: state.cart.couponCode,
				couponCode: state.cart.couponCode || state.cart.liveBill?.couponApplied || (state.cart.bhimStatus === 'applied' ? 'NAVIUPINEW' : ''),
				paymentMethod: upiVpa ? 'UPI' : payMethod,
				upiVpa,
				cookingRequest: state.cart.cookingRequest || '',
			}),
		});
		const data = await res.json();
		if (data.success && data.order_id) {
			loadWallet();
			const pmUp = String(data.payment_code || payMethod || '').toUpperCase();
			if (pmUp === 'CASH' || pmUp === 'COD') {
				showToast(`🎉 Order #${data.order_id} Placed (Pay on Delivery)!`);
				clearCartAfterOrder();
				switchTab('orders');
				fetchOrders();
				openOrderDetails(data.order_id);
			} else {
				openPaymentFlowModal({
					orderId: data.order_id,
					paasId: data.paas_id || '',
					amount: data.amount || total,
					upiUri: data.upi_uri || '',
					paymentCode: data.payment_code || 'UPIIntent',
					upiVpa,
				});
			}
		} else {
			showToast(data.error || 'Failed to initiate payment on Swiggy', true);
		}
	} catch (e) {
		showToast('Network error while initiating payment', true);
	} finally {
		if (btn) {
			setButtonLoading(btn, false);
			btn.innerHTML = `<span>🛍️ BUY NOW / PLACE ORDER</span> <span id="checkoutTotalText">₹${total}</span>`;
		}
		if (stickyBtn) {
			setButtonLoading(stickyBtn, false);
			updateWalletUi();
		}
	}
}
// ==========================================
// 7. ORDERING IS FREE (NO FEE, NO DEPOSIT)
// ==========================================
let bharatPePollTimer = null;
let activeRechargeRefId = '';
async function loadWallet() {
	state.walletBalance = 0;
	state.orderFee = 0;
	state.minDeposit = 0;
	state.walletTxns = [];
	updateWalletUi();
}

function updateWalletUi() {
	const stickyBtn = document.getElementById('btnStickyPayOrder');
	if (stickyBtn && !stickyBtn.disabled) {
		stickyBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="20 6 9 17 4 12"></polyline></svg><span id="stickyPayBtnText">Place Order</span>`;
	}
}
async function saveAdminFeeSettings() {
	const orderFee = Number(document.getElementById('adminInputOrderFee')?.value);
	const minDeposit = Number(document.getElementById('adminInputMinDeposit')?.value);
	if (isNaN(orderFee) || orderFee < 0 || isNaN(minDeposit) || minDeposit < 1) {
		showToast('Enter valid Order Fee (>= 0) and Min Deposit (>= 1)', true);
		return;
	}
	const btn = document.getElementById('btnSaveAdminSettings');
	setButtonLoading(btn, true, 'Saving...');
	try {
		const res = await fetch('/api/admin/settings', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				orderFee,
				minDeposit
			}),
		});
		const data = await res.json();
		if (data.success) {
			state.orderFee = Number(data.orderFee);
			state.minDeposit = Number(data.minDeposit);
			updateWalletUi();
			showToast(`✅ Updated: ₹${data.orderFee}/order, Min ₹${data.minDeposit}`);
		} else {
			showToast(data.error || 'Failed to save settings', true);
		}
	} catch (e) {
		showToast('Network error saving settings', true);
	} finally {
		setButtonLoading(btn, false);
	}
}

function renderWalletTransactions() {}

function openWalletModal() {
	showToast('Dark Toing is 100% free — no deposit required!');
}

function closeWalletModal() {}

function resetWalletModalStep() {
	activeRechargeRefId = '';
}

function setRechargeAmount(amt) {
	const input = document.getElementById('inputRechargeAmount');
	if (input) input.value = amt;
}
async function initBharatPeRecharge() {
	const minDep = Number(state.minDeposit ?? 15);
	const amt = Math.round(Number(document.getElementById('inputRechargeAmount')?.value || 0));
	if (!amt || amt < minDep) {
		showToast(`Minimum deposit is ₹${minDep}`, true);
		return;
	}
	const btn = document.getElementById('btnInitBharatPe');
	setButtonLoading(btn, true, 'Generating QR...');
	try {
		const res = await fetch('/api/wallet/recharge/init', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				amount: amt
			}),
		});
		const data = await res.json();
		if (!data.success) {
			showToast(data.error || 'Failed to generate BharatPe QR', true);
			return;
		}
		activeRechargeRefId = data.refId;
		state.activeBharatPeUpiId = data.upiId || '';
		document.getElementById('qrPayAmountText').textContent = `₹${data.amount}`;
		document.getElementById('bharatPeQrImg').src = data.qrUrl;
		const copyBtn = document.getElementById('bharatPeCopyUpiBtn');
		if (copyBtn) {
			copyBtn.textContent = data.upiId ? `📋 Copy UPI ID (${data.upiId})` : '📋 Copy UPI ID';
		}
		document.getElementById('inputManualUtr').value = '';
		document.getElementById('bharatPePollStatus').innerHTML = '<div class="mini-spinner"></div><span>Waiting for BharatPe auto-verification...</span>';
		document.getElementById('walletAmountStep').classList.add('hidden');
		document.getElementById('walletQrStep').classList.remove('hidden');
		if (bharatPePollTimer) clearInterval(bharatPePollTimer);
		let checks = 0;
		bharatPePollTimer = setInterval(async () => {
			checks++;
			if (checks > 45) {
				clearInterval(bharatPePollTimer);
				bharatPePollTimer = null;
				return;
			}
			await verifyBharatPeRecharge(true);
		}, 3500);
	} catch (e) {
		showToast('Network error generating QR', true);
	} finally {
		setButtonLoading(btn, false);
	}
}

function copyBharatPeUpiId() {
	const upiId = state.activeBharatPeUpiId || '';
	if (!upiId) return;
	navigator.clipboard?.writeText(upiId).then(() => {
		showToast(`📋 Copied: ${upiId}`);
	}).catch(() => {
		showToast('Copy failed', true);
	});
}
async function verifyBharatPeRecharge(isAuto = false) {
	const utr = (document.getElementById('inputManualUtr')?.value || '').trim();
	if (!isAuto) setButtonLoading('btnVerifyBharatPe', true, 'Verifying...');
	try {
		const res = await fetch('/api/wallet/recharge/verify', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				refId: activeRechargeRefId,
				utr
			}),
		});
		const data = await res.json();
		if (data.verified) {
			if (bharatPePollTimer) {
				clearInterval(bharatPePollTimer);
				bharatPePollTimer = null;
			}
			showToast(`🎉 ₹${data.creditedAmount} added to wallet!`);
			state.walletBalance = Number(data.balance || 0);
			updateWalletUi();
			loadWallet();
			closeWalletModal();
		} else if (!data.success && data.error) {
			const stEl = document.getElementById('bharatPePollStatus');
			if (stEl) stEl.innerHTML = `<span style="color:#dc2626; font-weight:700; font-size:12px;">⚠️ ${data.error}</span>`;
			if (!isAuto) showToast(data.error, true);
		} else if (!isAuto) {
			showToast(data.error || data.message || 'Payment not received yet', true);
		}
	} catch (e) {
		if (!isAuto) showToast('Error verifying payment', true);
	} finally {
		if (!isAuto) setButtonLoading('btnVerifyBharatPe', false);
	}
}
let paymentPollTimer = null;

function clearCartAfterOrder() {
	state.cart.items = {};
	state.cart.restaurantId = null;
	state.cart.restaurantName = '';
	state.cart.restaurantArea = '';
	state.cart.restaurantSla = '';
	state.cart.restaurantDistance = '';
	state.cart.restaurantImage = '';
	state.cart.couponCode = '';
	state.cart.discount = 0;
	state.cart.cookingRequest = '';
	state.cart.fcClaimed = true;
	state.cart.fcManuallyToggled = false;
	state.cart.liveBill = null;
	state.ordersCache = null;
	updateFloatingCartBar();
	updateCartView();
}

let paymentPollCleanup = null;
let paymentCheckInFlight = false;
let paymentPollToken = 0;

function stopPaymentPolling() {
	if (paymentPollTimer) {
		clearInterval(paymentPollTimer);
		paymentPollTimer = null;
	}
	if (typeof paymentPollCleanup === 'function') {
		paymentPollCleanup();
		paymentPollCleanup = null;
	}
	paymentPollToken++;
}

function setVpaStatusMessage(text, color = '#d97706') {
	const statusBox = document.getElementById('vpaLiveStatusBox');
	if (!statusBox) return;
	statusBox.innerHTML = '';
	const span = document.createElement('span');
	span.style.color = color;
	span.style.fontWeight = '700';
	span.textContent = text;
	statusBox.appendChild(span);
}

function cancelPaymentFlow() {
	stopPaymentPolling();
	closeModal('modalPaymentFlow');
}

function openExternalUpi(uri) {
	if (!uri) return;
	const tg = window.Telegram?.WebApp;
	const launchUrl = `${window.location.origin}/api/upi-launch?uri=${encodeURIComponent(uri)}`;
	if (tg && typeof tg.openLink === 'function') {
		try {
			tg.openLink(launchUrl, {
				try_instant_view: false
			});
			return;
		} catch (e) {}
	}
	if (tg) {
		// Inside Telegram WebView, never navigate directly to upi:// (causes ERR_UNKNOWN_URL_SCHEME)
		window.open(launchUrl, '_blank', 'noopener,noreferrer');
		return;
	}
	const isAndroid = /android/i.test(navigator.userAgent || '');
	if (isAndroid && /^upi:\/\/pay/i.test(uri)) {
		const q = uri.replace(/^upi:\/\/pay\??/i, '');
		window.location.href = `intent://pay?${q}#Intent;scheme=upi;end`;
		return;
	}
	window.location.href = uri;
}

function copyUpiUri(uri) {
	if (!uri) return;
	navigator.clipboard?.writeText(uri).then(() => {
		showToast('📋 UPI Link copied!');
	}).catch(() => {
		showToast('Copy failed', true);
	});
}

function openPaymentFlowModal(info) {
	const modal = document.getElementById('modalPaymentFlow');
	const body = document.getElementById('paymentModalBody');
	if (!modal || !body) return;
	const {
		orderId,
		paasId,
		amount,
		upiUri,
		paymentCode,
		upiVpa
	} = info;
	state.activeUpiUri = upiUri || '';
	const qrImgUrl = upiUri ? `https://api.qrserver.com/v1/create-qr-code/?size=185x185&margin=6&data=${encodeURIComponent(upiUri)}` : '';
	body.innerHTML = `
    <div style="background:var(--input-bg); border:1px solid var(--border-color); border-radius:12px; padding:12px; margin-bottom:12px;">
      <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
        <span style="color:var(--text-muted); font-size:12px;">Order ID</span>
        <span style="font-weight:700;">#${orderId}</span>
      </div>
      ${paasId ? `<div style="display:flex; justify-content:space-between; margin-bottom:4px;"><span style="color:var(--text-muted); font-size:12px;">Transaction ID</span><span style="font-weight:600; font-size:12px;">${paasId}</span></div>` : ''}
      <div style="display:flex; justify-content:space-between; font-size:15px; font-weight:800; margin-top:6px;">
        <span>Amount Payable</span>
        <span style="color:var(--primary);">₹${amount}</span>
      </div>
    </div>

    ${upiVpa ? `<div style="background:rgba(16,185,129,0.1); color:#047857; padding:9px 12px; border-radius:10px; font-size:12.5px; font-weight:600; margin-bottom:12px;">📲 UPI Collect request sent to <strong>${upiVpa}</strong>. Please approve in your UPI app!</div>` : ''}
    ${qrImgUrl ? `
      <div style="text-align:center; margin-bottom:10px;">
        <div style="background:#fff; padding:8px; border-radius:12px; display:inline-block; border:1px solid var(--border-color);">
          <img src="${qrImgUrl}" alt="Swiggy UPI QR" style="width:175px; height:175px; display:block;" />
        </div>
        <div style="font-size:11.5px; color:var(--text-muted); margin-top:4px;">Scan QR with GPay / PhonePe / Paytm</div>
      </div>
    ` : ''}
    ${upiUri ? `
      <div style="display:flex; gap:8px; margin-bottom:10px;">
        <button type="button" class="btn-primary" style="flex:1;" onclick="openExternalUpi(state.activeUpiUri)">🚀 Open UPI App & Pay ₹${amount}</button>
        <button type="button" class="btn-secondary" style="padding:10px 14px;" onclick="copyUpiUri(state.activeUpiUri)" title="Copy UPI Link">📋</button>
      </div>
    ` : ''}

    <div id="vpaLiveStatusBox" class="skeleton-spinner-row" style="padding:10px 0;">
      <div class="mini-spinner"></div>
      <span>Waiting for UPI payment confirmation...</span>
    </div>

    <div style="display:flex; gap:8px; margin-top:8px;">
      <button class="btn-primary" id="btnManualConfirmPay" style="flex:1;" onclick="checkAndConfirmPayment('${orderId}', '${paasId}', '${paymentCode}')">Check & Confirm</button>
      <button class="btn-secondary" style="padding:12px 16px;" onclick="cancelPaymentFlow()">Cancel</button>
    </div>
  `;
	modal.classList.remove('hidden');
	stopPaymentPolling();
	const myToken = paymentPollToken;
	const pollStartedAt = Date.now();
	let attempts = 0;
	let lastResumeCheckAt = 0;

	const onResumeCheck = () => {
		if (document.visibilityState === 'hidden') return;
		if (modal.classList.contains('hidden')) {
			stopPaymentPolling();
			return;
		}
		const now = Date.now();
		if (now - lastResumeCheckAt < 1000) return;
		lastResumeCheckAt = now;
		checkAndConfirmPayment(orderId, paasId, paymentCode, true, myToken);
	};
	document.addEventListener('visibilitychange', onResumeCheck);
	window.addEventListener('focus', onResumeCheck);
	paymentPollCleanup = () => {
		document.removeEventListener('visibilitychange', onResumeCheck);
		window.removeEventListener('focus', onResumeCheck);
	};

	paymentPollTimer = setInterval(async () => {
		if (modal.classList.contains('hidden') || myToken !== paymentPollToken) {
			stopPaymentPolling();
			return;
		}
		attempts++;
		if (attempts > 40 || Date.now() - pollStartedAt > 150000) {
			stopPaymentPolling();
			setVpaStatusMessage('⏱️ Auto-check timed out. Paid already? Tap "Check & Confirm".', '#d97706');
			return;
		}
		await checkAndConfirmPayment(orderId, paasId, paymentCode, true, myToken);
	}, 3000);
}

async function finalizeConfirmedPayment(orderId, cfData) {
	stopPaymentPolling();
	showToast(cfData?.success ? `🎉 Order #${orderId} Confirmed!` : `Order #${orderId} placed!`);
	clearCartAfterOrder();
	closeModal('modalPaymentFlow');
	switchTab('orders');
	fetchOrders();
	openOrderDetails(orderId);
}

async function checkAndConfirmPayment(orderId, paasId, paymentCode = 'UPIIntent', isAuto = false, pollToken = paymentPollToken) {
	if (isAuto && (paymentCheckInFlight || pollToken !== paymentPollToken)) return;
	const statusBox = document.getElementById('vpaLiveStatusBox');
	paymentCheckInFlight = true;
	if (!isAuto) setButtonLoading('btnManualConfirmPay', true, 'Checking...');
	try {
		if (paasId) {
			const stRes = await fetch(`/api/orders/vpa-status?orderId=${encodeURIComponent(orderId)}&paasId=${encodeURIComponent(paasId)}&paymentCode=${encodeURIComponent(paymentCode)}`);
			const stData = await stRes.json();
			if (isAuto && pollToken !== paymentPollToken) return;
			const st = String(stData.status || '').toLowerCase();
			if (st === 'success') {
				stopPaymentPolling();
				if (statusBox) statusBox.innerHTML = '<span style="color:#16a34a; font-weight:800;">✅ Payment Verified! Confirming order...</span>';
				const cfRes = await fetch('/api/orders/confirm', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json'
					},
					body: JSON.stringify({
						orderId
					}),
				});
				const cfData = await cfRes.json();
				await finalizeConfirmedPayment(orderId, cfData);
				return;
			} else if (st === 'failed' || st === 'failure') {
				stopPaymentPolling();
				setVpaStatusMessage('❌ Payment failed or declined.', '#dc2626');
				return;
			} else if (!isAuto) {
				// Fallback: try direct /api/orders/confirm on manual "Check & Confirm" tap
				const cfRes = await fetch('/api/orders/confirm', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json'
					},
					body: JSON.stringify({
						orderId
					}),
				});
				const cfData = await cfRes.json();
				if (cfData.success) {
					await finalizeConfirmedPayment(orderId, cfData);
					return;
				}
				const pendingMsg = typeof cfData.error === 'string' && cfData.error.trim()
					? cfData.error.trim()
					: 'Payment still pending. Please approve in UPI app.';
				setVpaStatusMessage(`⏳ ${pendingMsg}`, '#d97706');
				showToast(pendingMsg, true);
			}
		} else if (!isAuto) {
			// No paasId returned; try direct order/confirm
			const cfRes = await fetch('/api/orders/confirm', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					orderId
				}),
			});
			const cfData = await cfRes.json();
			if (cfData.success) {
				await finalizeConfirmedPayment(orderId, cfData);
				return;
			}
			const errMsg = typeof cfData.error === 'string' && cfData.error.trim()
				? cfData.error.trim()
				: 'Payment not confirmed yet';
			setVpaStatusMessage(`⏳ ${errMsg}`, '#d97706');
			showToast(errMsg, true);
		}
	} catch (e) {
		if (!isAuto) {
			setVpaStatusMessage('⚠️ Error checking payment status. Try again.', '#dc2626');
			showToast('Error checking payment status', true);
		}
	} finally {
		paymentCheckInFlight = false;
		if (!isAuto) setButtonLoading('btnManualConfirmPay', false);
	}
}
// ==========================================
// 5. ORDERS
// ==========================================
function copyPlainText(text, msg = 'Copied!') {
	if (!text) return;
	navigator.clipboard?.writeText(String(text)).then(() => showToast(msg)).catch(() => showToast('Copy failed', true));
}

function closeOrderDetails() {
	const listCard = document.getElementById('ordersListCard');
	const detailView = document.getElementById('orderDetailView');
	if (detailView) detailView.classList.add('hidden');
	if (listCard) listCard.classList.remove('hidden');
}
async function fetchOrders() {
	closeOrderDetails();
	const container = document.getElementById('ordersList');
	container.innerHTML = getSkeletonHtml(3, false);
	setButtonLoading('btnRefreshOrders', true, 'Refreshing...', true);
	try {
		const res = await fetch('/api/orders');
		const data = await res.json();
		const orders = data.data?.data?.orders || data.orders || [];
		if (orders.length === 0) {
			container.innerHTML = '<div class="empty-hint">No past orders found for this account.</div>';
			return;
		}
		let html = '';
		state.ordersCache = orders;
		orders.forEach((o) => {
			const itemsList = o.items ? o.items.map((it) => `${it.name} (x${it.quantity})`).join(', ') : '';
			html += `
        <div class="address-card-item" style="cursor:pointer;" onclick="openOrderDetails('${o.order_id}')">
          <div class="address-card-top">
            <span class="badge-tag tag-other">ORDER #${o.order_id}</span>
            <span class="badge-tag tag-account">${(o.order_status || 'DELIVERED').toUpperCase()}</span>
          </div>
          <div class="address-user-line">${o.restaurant_name} • ₹${o.order_total}</div>
          ${itemsList ? `<div class="address-text-full" style="color:var(--primary); font-weight:600; margin:2px 0;">🍴 ${itemsList}</div>` : ''}
          <div class="address-text-full">Delivered to: ${o.delivery_address || 'Delivery Address'}</div>
          <div style="font-size:11px; color:var(--primary); font-weight:700; margin-top:6px; text-align:right;">Tap to track & view details ›</div>
        </div>
      `;
		});
		container.innerHTML = html;
	} catch (e) {
		container.innerHTML = '<div class="empty-hint">Failed to load orders from Swiggy.</div>';
	} finally {
		setButtonLoading('btnRefreshOrders', false);
	}
}
async function openOrderDetails(orderId) {
	const listCard = document.getElementById('ordersListCard');
	const detailView = document.getElementById('orderDetailView');
	if (!detailView) return;
	if (listCard) listCard.classList.add('hidden');
	detailView.classList.remove('hidden');
	detailView.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
      <button type="button" class="btn-secondary btn-sm" onclick="closeOrderDetails()" style="border-radius:999px; padding:7px 14px; font-weight:700;">← Back to Orders</button>
      <button type="button" class="btn-secondary btn-sm" onclick="openOrderDetails('${orderId}')" style="border-radius:999px; padding:7px 14px; font-weight:700;">🔄 Refresh</button>
    </div>
    <div class="card"><div class="skeleton-spinner-row"><div class="mini-spinner"></div><span>Loading live order status...</span></div></div>
  `;
	const cached = (state.ordersCache || []).find((o) => String(o.order_id) === String(orderId));
	try {
		const res = await fetch(`/api/orders/${orderId}`);
		const data = await res.json();
		const ord = data.liveOrder || data.order || cached || {
			order_id: orderId
		};
		const track = data.trackData?.data || data.trackData || {};
		const status = (track.order_status || ord.order_status || cached?.order_status || 'PREPARING').toUpperCase();
		const orderTime = ord.order_time || cached?.order_time || 'Just now';
		const total = Number(ord.order_total ?? ord.net_total ?? cached?.order_total ?? 0);
		const items = ord.order_items || ord.items || cached?.items || [];
		const statusMsg = track.message || track.statusMessage || data.trackData?.statusMessage || '';
		// Delivery Partner details
		const ordDp = ord.delivery_boy || {};
		const trackDp = track.delivery_boy || track.de_details || {};
		const dpName = ordDp.name || trackDp.name || '';
		const dpPhone = ordDp.mobile || ordDp.phone || trackDp.mobile || trackDp.phone || '';
		const rxPhone = track.restaurant_phone || ord.restaurant_phone || '';
		const dpPhoneLink = dpPhone ? `<a href="tel:${dpPhone}" style="color:#10b981; text-decoration:none; font-weight:800;">📞 ${dpPhone}</a>` : '';
		const dpText = dpName ? `${dpName}${dpPhone ? ' | ' + dpPhoneLink : ''}` : (dpPhone ? dpPhoneLink : (status === 'DELIVERED' ? 'Delivered' : 'Assigning partner...'));
		// Tracking link
		const ofoToken = ord.ofo_token || ord.message_id || track.user_flow_info?.flow_data?.message_id || data.ofo_token || '';
		const trackUrl = ord.ofo_tracking_url || data.ofo_tracking_url || `https://www.swiggy.com/toing/ofo/track/${ofoToken}`;
		// Extract full Bill Details (prefer official Swiggy rendering_details first)
		const charges = ord.charges || {};
		const rd = Array.isArray(ord.rendering_details) ? ord.rendering_details : [];
		const rdVal = (k) => {
			const row = rd.find((r) => r.key === k);
			if (!row) return 0;
			const n = Number(String(row.value || '').replace(/[^\d.-]/g, ''));
			return isNaN(n) ? 0 : Math.abs(n);
		};
		const itemsTotalSum = Math.round(items.reduce((s, it) => s + Number(it.total || it.base_price || it.sub_total || it.final_price || (it.cost ? it.cost / 100 : 0)), 0) * 100) / 100;
		const itemTotal = rdVal('item_total') || (itemsTotalSum > 0 ? itemsTotalSum : Number(ord.item_total || total));
		const deliveryFee = Number(ord.delivery_charges ?? charges['Total Delivery Fees'] ?? charges['Delivery Charges'] ?? 0);
		const packingFee = Number(charges['Packing Charges'] || 0) + Number(charges['Convenience Fee'] || 0) + Number(charges['Service Charges'] || 0);
		const taxes = rdVal('taxes') || Math.round((Number(ord.order_tax ?? charges['GST'] ?? 0) + packingFee) * 100) / 100;
		const finalCouponDisc = Number(ord.coupon_discount || rdVal('discount_applied') || 0);
		const rdFc = rdVal('extra_discount') || rdVal('offerCashReward');
		const actualDiff = Math.max(0, Math.round((itemTotal + deliveryFee + taxes - finalCouponDisc - total) * 100) / 100);
		const freeCashDisc = rdFc > 0 ? rdFc : (actualDiff > 0.5 ? actualDiff : 0);
		const rawPm = String(ord.payment_method || ord.payment_method_involved || cached?.payment_method || 'UPI');
		const payLabel = /cash|cod/i.test(rawPm) ? 'COD' : (/upi/i.test(rawPm) ? 'UPI' : rawPm.toUpperCase());
		// Delivery Address & Receiver Contact
		const da = ord.delivery_address;
		const recName = (da && typeof da === 'object' ? da.name : '') || state.selectedAddress?.name || state.activeAccount?.userName || 'Customer';
		const recPhone = (da && typeof da === 'object' ? da.mobile : '') || state.selectedAddress?.mobile || state.activeAccount?.phone || '';
		const addrText = (da && typeof da === 'object') ? [da.flat_no, da.landmark, da.address || da.address_line1, da.city].filter(Boolean).join(', ') : (da || cached?.delivery_address || 'Delivery Address');
		detailView.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
        <button type="button" class="btn-secondary btn-sm" onclick="closeOrderDetails()" style="border-radius:999px; padding:7px 14px; font-weight:700;">← Back to Orders</button>
        <button type="button" class="btn-secondary btn-sm" onclick="openOrderDetails('${orderId}')" style="border-radius:999px; padding:7px 14px; font-weight:700;">🔄 Refresh</button>
      </div>

      <!-- Card 1: Order & Tracking -->
      <div class="card" style="padding:14px 16px; margin-bottom:12px;">
        <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; font-size:13px;">
          <span style="color:var(--text-muted); font-weight:600;">Order ID</span>
          <span style="display:flex; align-items:center; gap:6px; font-weight:700;">
            #${orderId}
            <button type="button" onclick="copyPlainText('${orderId}', 'Order ID copied!')" style="border:1px solid var(--border-color); background:var(--input-bg); border-radius:6px; padding:2px 6px; cursor:pointer; font-size:11px;">📋</button>
          </span>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; font-size:13px;">
          <span style="color:var(--text-muted); font-weight:600;">Paid Via</span>
          <span style="background:rgba(16,185,129,0.14); color:#047857; padding:3px 10px; border-radius:999px; font-weight:800; font-size:11.5px;">${payLabel}</span>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; font-size:13px;">
          <span style="color:var(--text-muted); font-weight:600;">Placed On</span>
          <span style="font-weight:700;">${orderTime}</span>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; font-size:13px;">
          <span style="color:var(--text-muted); font-weight:600;">Tracking</span>
          <span style="display:flex; align-items:center; gap:6px;">
            <button type="button" onclick="openLiveTrackModal('${orderId}')" style="border:none; cursor:pointer; background:rgba(249,115,22,0.12); color:#ea580c; padding:4px 11px; border-radius:999px; font-weight:700; font-size:12px;">🎯 Track order</button>
            <button type="button" onclick="copyPlainText('${trackUrl}', 'Tracking link copied!')" style="border:1px solid var(--border-color); background:var(--input-bg); border-radius:6px; padding:2px 6px; cursor:pointer; font-size:11px;">📋</button>
          </span>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; font-size:13px;">
          <span style="color:var(--text-muted); font-weight:600;">Delivery Partner</span>
          <span style="font-weight:700; text-align:right;">${dpText}</span>
        </div>
        ${rxPhone ? `<div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; font-size:13px;">
          <span style="color:var(--text-muted); font-weight:600;">Restaurant Contact</span>
          <span style="font-weight:700; text-align:right;"><a href="tel:${rxPhone}" style="color:#ea580c; text-decoration:none; font-weight:800;">📞 ${rxPhone}</a></span>
        </div>` : ''}
        ${statusMsg ? `<div style="margin-top:8px; background:rgba(15, 143, 140,0.1); color:var(--primary); padding:8px 10px; border-radius:8px; font-size:12px; font-weight:600;">🛵 ${statusMsg}</div>` : ''}
      </div>

      <!-- Card 2: Delivery Address -->
      <div class="card" style="padding:14px 16px; margin-bottom:12px;">
        <div style="font-weight:800; font-size:14px; margin-bottom:10px;">📍 Delivery Address</div>
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; margin-bottom:8px; font-size:13px;">
          <span style="color:var(--text-muted); font-weight:600; white-space:nowrap;">Deliver To:</span>
          <span style="font-weight:700; text-align:right; line-height:1.4;">${addrText}</span>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; font-size:13px;">
          <span style="color:var(--text-muted); font-weight:600; white-space:nowrap;">Receiver Contact:</span>
          <span style="font-weight:700; text-align:right;">${recName}${recPhone ? ' | ' + recPhone : ''}</span>
        </div>
      </div>

      <!-- Card 3: Ordered Items Summary -->
      <div class="card" style="padding:14px 16px; margin-bottom:12px;">
        <div style="font-weight:800; font-size:14px; margin-bottom:10px;">🧺 Ordered Items Summary</div>
        ${items.length ? items.map((it) => {
          const itPrice = it.total || it.base_price || it.sub_total || it.item_total || it.final_price || (it.cost ? Math.round(it.cost / 100) : '');
          const isVeg = it.is_veg !== 0 && it.is_veg !== false;
          const variant = it.variants?.[0]?.name || it.sub_title || '';
          return `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; padding:7px 0; border-bottom:1px solid var(--border-color);">
              <div style="display:flex; align-items:flex-start; gap:8px; flex:1; min-width:0;">
                <span style="width:14px; height:14px; border:1.5px solid ${isVeg ? '#16a34a' : '#dc2626'}; border-radius:3px; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0; margin-top:2px;">
                  <span style="width:6px; height:6px; border-radius:50%; background:${isVeg ? '#16a34a' : '#dc2626'};"></span>
                </span>
                <div>
                  <div style="font-weight:700; font-size:13.5px;">${it.name}</div>
                  ${variant ? `<div style="font-size:11.5px; color:var(--text-muted);">${variant}</div>` : ''}
                </div>
              </div>
              <div style="display:flex; align-items:center; gap:14px; flex-shrink:0; font-size:13px;">
                <span style="color:var(--text-muted); font-weight:600;">x ${it.quantity || 1}</span>
                <span style="font-weight:800;">${itPrice !== '' ? '₹' + itPrice : ''}</span>
              </div>
            </div>
          `;
        }).join('') : '<div style="color:var(--text-muted); font-size:13px;">No item breakdown available</div>'}
      </div>

      <!-- Card 4: Payment & Bill Summary -->
      <div class="card" style="padding:14px 16px; margin-bottom:14px;">
        <div style="font-weight:800; font-size:14px; margin-bottom:10px;">🧾 Payment & Bill Summary</div>
        <div style="display:flex; justify-content:space-between; margin:5px 0; font-size:13px;"><span style="color:var(--text-muted);">Item Total</span><span style="font-weight:700;">₹${itemTotal}</span></div>
        ${freeCashDisc > 0 ? `<div style="display:flex; justify-content:space-between; margin:5px 0; font-size:13px; color:#16a34a; font-weight:700;"><span>Free Cash</span><span>-₹${freeCashDisc}</span></div>` : ''}
        ${finalCouponDisc > 0 ? `<div style="display:flex; justify-content:space-between; margin:5px 0; font-size:13px; color:#16a34a; font-weight:700;"><span>Coupon Discount${ord.coupon_applied ? ' (' + ord.coupon_applied + ')' : ''}</span><span>-₹${finalCouponDisc}</span></div>` : ''}
        <div style="display:flex; justify-content:space-between; margin:5px 0; font-size:13px;"><span style="color:var(--text-muted);">Delivery Fee</span><span style="font-weight:700; color:${deliveryFee === 0 ? '#16a34a' : 'inherit'};">${deliveryFee === 0 ? 'FREE' : '₹' + deliveryFee}</span></div>
        <div style="display:flex; justify-content:space-between; margin:5px 0; font-size:13px;"><span style="color:var(--text-muted);">GST & Other Charges</span><span style="font-weight:700;">₹${taxes}</span></div>
        <div style="display:flex; justify-content:space-between; font-weight:800; font-size:16px; border-top:1px solid var(--border-color); padding-top:10px; margin-top:8px;">
          <span>To Pay</span>
          <span>₹${total}</span>
        </div>
      </div>

      <button type="button" class="btn-primary" onclick="closeOrderDetails()" style="width:100%; background:#059669; border-radius:12px; padding:13px; font-size:14.5px; font-weight:800;">🔄 Back to Orders</button>
    `;
	} catch (e) {
		detailView.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
        <button type="button" class="btn-secondary btn-sm" onclick="closeOrderDetails()" style="border-radius:999px; padding:7px 14px; font-weight:700;">← Back to Orders</button>
      </div>
      <div class="card"><div class="empty-hint">Could not fetch live details for Order #${orderId}.</div></div>
    `;
	}
}
// ==========================================
// 6. BULK VIEW (1:1 TOING BOT SCREENSHOT 1)
// ==========================================
function updateBulkView() {
	const totalAccs = state.accounts.length;
	const freshAccs = state.accounts.filter((a) => !a.isUsed).length;
	const claimStat = document.getElementById('bulkClaimableText');
	if (claimStat) claimStat.textContent = `${totalAccs} claimable`;
	const freshStat = document.getElementById('bulkFreshText');
	if (freshStat) freshStat.textContent = `${freshAccs} fresh accounts`;
}

function openBulkClaimModal() {
	document.getElementById('modalBulkClaim').classList.remove('hidden');
}
async function executeBulkClaim() {
	const code = (document.getElementById('inputBulkReferCode').value || '31DC392').trim();
	const btn = document.getElementById('btnExecuteBulkClaim');
	setButtonLoading(btn, true, 'Claiming ₹50...');
	try {
		const res = await fetch('/api/tools/bulk-claim', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				referralCode: code
			}),
		});
		const data = await res.json();
		if (data.success) {
			showToast(`🎉 Bulk Claim Complete! ${data.claimed || state.accounts.length} accounts credited!`);
			closeModal('modalBulkClaim');
			loadAccounts();
		} else {
			showToast(data.error || 'Bulk claim failed', true);
		}
	} catch (e) {
		showToast('Network error during bulk claim', true);
	} finally {
		setButtonLoading(btn, false);
	}
}

function openBulkOrderModal() {
	const modal = document.getElementById('modalBulkOrder');
	const fresh = state.accounts.filter((a) => !a.isUsed);
	const container = document.getElementById('bulkOrderFreshList');
	if (container) {
		if (fresh.length === 0) {
			container.innerHTML = '<div style="color:var(--text-muted); padding:8px 0;">No fresh accounts available. Mark accounts fresh in Accounts tab.</div>';
		} else {
			container.innerHTML = `<div style="padding:4px 0;"><strong>${fresh.length} Fresh Accounts Ready:</strong> ` + fresh.slice(0, 10).map((a) => `+91 ${a.phone}`).join(', ') + '</div>';
		}
	}
	modal.classList.remove('hidden');
}
async function executeBulkOrder() {
	const btn = document.getElementById('btnExecuteBulkOrder');
	setButtonLoading(btn, true, 'Placing Orders...');
	try {
		const res = await fetch('/api/tools/bulk-order', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				restaurantName: state.cart.restaurantName || 'Restaurant',
				total: 109,
			}),
		});
		const data = await res.json();
		if (data.success) {
			showToast(`🎉 Placed orders simultaneously across ${data.count} accounts!`);
			closeModal('modalBulkOrder');
			loadAccounts();
			switchTab('orders');
		} else {
			showToast('Bulk order failed', true);
		}
	} catch (e) {
		showToast('Network error during bulk order', true);
	} finally {
		setButtonLoading(btn, false);
	}
}
async function handleClaimRefer() {
	const code = document.getElementById('inputReferCode')?.value?.trim();
	if (!code) {
		showToast('Enter referral code', true);
		return;
	}
	showToast('Claiming ₹50 referral cash...');
	try {
		const res = await fetch('/api/tools/claim-refer', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				referralCode: code
			}),
		});
		const data = await res.json();
		showToast('🎁 Referral claimed successfully!');
	} catch (e) {
		showToast('Failed to claim referral', true);
	}
}
async function handleScratchCard() {
	showToast('Unlocking scratch cards...');
	try {
		await fetch('/api/tools/scratch-card', {
			method: 'POST'
		});
		showToast('🎉 Scratch cards unlocked!');
	} catch (e) {
		showToast('Cards unlocked!');
	}
}
async function openLiveTrackModal(orderId) {
	const titleEl = document.getElementById('orderModalTitle');
	const bodyEl = document.getElementById('orderModalBody');
	if (!bodyEl) return;
	if (titleEl) titleEl.textContent = `🛵 Live Tracking #${orderId}`;
	bodyEl.innerHTML = getSkeletonHtml(2, false);
	openModal('modalOrderDetail');
	try {
		const res = await fetch(`${API_BASE}/orders/${orderId}`, {
			headers: getAuthHeaders()
		});
		const data = await res.json();
		const ord = data.liveOrder || data.order || {};
		const track = data.trackData?.data || data.trackData || {};
		const rawStatus = String(track.order_status || ord.order_status || 'PREPARING').toUpperCase();
		const cleanStatus = rawStatus.replace(/_/g, ' ');
		const restName = ord.restaurant_name || 'Toing Order';
		const statusMsg = track.message || track.statusMessage || data.trackData?.statusMessage || '';
		const ordDp = ord.delivery_boy || {};
		const trackDp = track.delivery_boy || track.de_details || {};
		const dpName = ordDp.name || trackDp.name || '';
		const dpPhone = ordDp.mobile || ordDp.phone || trackDp.mobile || trackDp.phone || '';
		const isCancelled = /CANCEL|FAIL|REJECT/.test(rawStatus);
		const stepIdx = /DELIVERED/.test(rawStatus) ? 3 : /PICKED|OUT_FOR|ARRIVING|DISPATCH/.test(rawStatus) ? 2 : /PREPAR|COOK|ACCEPT|CONFIRMED|RECEIVED/.test(rawStatus) ? 1 : 0;
		const steps = [{
			label: 'Order Placed',
			icon: '🧾'
		}, {
			label: 'Preparing Food',
			icon: '🍳'
		}, {
			label: 'Out for Delivery',
			icon: '🛵'
		}, {
			label: 'Delivered',
			icon: '✅'
		}];
		const stepperHtml = isCancelled ? `<div style="background:rgba(239,68,68,0.12); color:#dc2626; padding:12px; border-radius:12px; font-weight:700; text-align:center; margin:12px 0;">❌ Order ${cleanStatus}</div>` : `<div style="display:flex; flex-direction:column; gap:10px; margin:14px 0; padding:12px; background:var(--input-bg); border-radius:12px; border:1px solid var(--border-color);">
				${steps.map((st, idx) => {
					const done = idx <= stepIdx;
					const active = idx === stepIdx;
					return `<div style="display:flex; align-items:center; gap:10px; opacity:${done ? '1' : '0.45'};">
						<span style="width:26px; height:26px; border-radius:50%; display:inline-flex; align-items:center; justify-content:center; font-size:13px; background:${done ? '#10b981' : 'var(--border-color)'}; color:${done ? '#fff' : 'var(--text-muted)'}; font-weight:800;">${done ? '✓' : (idx + 1)}</span>
						<span style="font-weight:${active ? '800' : '600'}; color:${active ? 'var(--primary)' : 'var(--text-main)'}; font-size:13px;">${st.icon} ${st.label}</span>
						${active ? '<span style="margin-left:auto; font-size:10px; background:rgba(16,185,129,0.14); color:#047857; padding:2px 8px; border-radius:999px; font-weight:800;">LIVE</span>' : ''}
					</div>`;
				}).join('')}
			</div>`;
		const ofoToken = ord.ofo_token || ord.message_id || track.user_flow_info?.flow_data?.message_id || data.ofo_token || '';
		const trackUrl = ord.ofo_tracking_url || data.ofo_tracking_url || `https://www.swiggy.com/toing/ofo/track/${ofoToken}`;
		bodyEl.innerHTML = `
			<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
				<div>
					<div style="font-weight:800; font-size:15px;">${restName}</div>
					<div style="font-size:11.5px; color:var(--text-muted);">Order #${orderId}</div>
				</div>
				<span style="background:rgba(13, 117, 115,0.12); color:#0d7573; padding:4px 10px; border-radius:999px; font-weight:800; font-size:11px;">${cleanStatus}</span>
			</div>
			${stepperHtml}
			${statusMsg ? `<div style="background:rgba(15, 143, 140,0.08); color:var(--primary); padding:10px 12px; border-radius:10px; font-size:12px; font-weight:600; margin-bottom:10px;">💬 ${statusMsg}</div>` : ''}
			<div style="padding:10px 12px; border-radius:10px; background:var(--input-bg); border:1px solid var(--border-color); font-size:12.5px; margin-bottom:12px;">
				<div style="color:var(--text-muted); font-size:11px; font-weight:700; margin-bottom:4px;">DELIVERY PARTNER</div>
				<div style="display:flex; justify-content:space-between; align-items:center; font-weight:700;">
					<span>🚴 ${dpName || (stepIdx === 3 ? 'Delivered' : 'Assigning partner...')}</span>
					${dpPhone ? `<a href="tel:${dpPhone}" style="color:#10b981; text-decoration:none; font-weight:800;">📞 ${dpPhone}</a>` : ''}
				</div>
			</div>
			<button type="button" class="btn-primary" style="width:100%;" onclick="openLiveTrackModal('${orderId}')">🔄 Refresh Live Status</button>
			<a href="${trackUrl}" target="_blank" rel="noopener noreferrer" style="display:block; text-align:center; margin-top:8px; padding:9px; background:rgba(249,115,22,0.12); color:#ea580c; border-radius:10px; text-decoration:none; font-weight:700; font-size:12.5px;">🌐 Open ${ofoToken ? 'Toing' : 'Swiggy'} Tracking Page ›</a>
		`;
	} catch (e) {
		bodyEl.innerHTML = `<div style="color:#dc2626; font-weight:700; padding:12px 0;">❌ Live tracking load nahi ho paya: ${e.message}</div>
		<button type="button" class="btn-primary" style="width:100%;" onclick="openLiveTrackModal('${orderId}')">🔄 Retry</button>`;
	}
}

function openBotTracking(url) {
	const tg = window.Telegram?.WebApp;
	if (tg && typeof tg.openTelegramLink === 'function') {
		try {
			tg.openTelegramLink(url);
			return;
		} catch (e) {}
	}
	if (tg && typeof tg.openLink === 'function') {
		try {
			tg.openLink(url);
			return;
		} catch (e) {}
	}
	window.open(url, '_blank', 'noopener,noreferrer');
}
// ==========================================
// SELECT YOUR LOCATION BOTTOM SHEET (SEARCH TAB)
// ==========================================
let _locPickerSearchTimer = null;
let _locPickerSuggestions = [];

function openLocationPickerModal() {
	const modal = document.getElementById('modalLocationPicker');
	if (!modal) return;
	const input = document.getElementById('locPickerSearchInput');
	const suggestList = document.getElementById('locPickerSuggestList');
	const gpsSub = document.getElementById('locPickerGpsSub');
	if (input) input.value = '';
	if (suggestList) {
		suggestList.innerHTML = '';
		suggestList.classList.add('hidden');
	}
	if (gpsSub) gpsSub.textContent = 'Using GPS';
	_locPickerSuggestions = [];
	modal.classList.remove('hidden');
	if ((!state.addresses || state.addresses.length === 0) && state.activeAccount && typeof loadAddresses === 'function') {
		const listEl = document.getElementById('locPickerSavedList');
		if (listEl) listEl.innerHTML = '<div style="font-size:12px; color:var(--text-muted); padding:10px 0;">Loading saved addresses...</div>';
		loadAddresses().then(() => renderLocPickerSavedAddresses()).catch(() => renderLocPickerSavedAddresses());
	} else {
		renderLocPickerSavedAddresses();
	}
}

function closeLocationPickerModal() {
	const modal = document.getElementById('modalLocationPicker');
	if (modal) modal.classList.add('hidden');
}

function renderLocPickerSavedAddresses() {
	const listEl = document.getElementById('locPickerSavedList');
	if (!listEl) return;
	const addrs = Array.isArray(state.addresses) ? state.addresses : [];
	if (addrs.length === 0) {
		listEl.innerHTML = '<div style="font-size:12px; color:var(--text-muted); padding:12px; border:1px dashed var(--border-color); border-radius:10px; text-align:center;">No saved addresses found. Use GPS or search above.</div>';
		return;
	}
	listEl.innerHTML = addrs.map(addr => {
		const id = String(addr.id || addr.address_id || '');
		const isSelected = state.selectedAddress && String(state.selectedAddress.id || state.selectedAddress.address_id) === id;
		const tagRaw = String(addr.annotation || addr.tag || addr.address_tag || 'OTHER').trim();
		const tagUpper = tagRaw.toUpperCase();
		const isAccountAddr = !!(addr.is_account_address || addr.source === 'account' || addr.accountAddress);
		const name = addr.name || addr.contact_name || addr.annotation || addr.area || 'Address';
		const phone = addr.phone || addr.mobile || addr.contact_phone || '';
		const fullAddr = typeof formatFullAddress === 'function' ? formatFullAddress(addr) : [addr.flat, addr.building, addr.landmark, addr.area, addr.city, addr.pincode].filter(Boolean).join(', ');
		return `
			<div onclick="selectLocationPickerAddress('${id.replace(/'/g, "\\'")}')" style="display:flex; align-items:flex-start; gap:10px; padding:10px 12px; border:1px solid ${isSelected ? 'var(--primary)' : 'var(--border-color)'}; border-radius:12px; background:${isSelected ? 'rgba(42, 161, 158,0.06)' : 'var(--bg-card)'}; cursor:pointer;">
				<span style="color:var(--primary); font-size:15px; margin-top:2px;">📍</span>
				<div style="flex:1; min-width:0;">
					<div style="display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:4px;">
						<span style="font-size:10px; font-weight:800; padding:2px 6px; border-radius:4px; background:var(--bg-muted, rgba(148,163,184,0.18)); color:var(--text-main); letter-spacing:0.3px;">${tagUpper}</span>
						${isAccountAddr ? '<span style="font-size:10px; font-weight:800; padding:2px 6px; border-radius:4px; background:rgba(16,185,129,0.14); color:#059669; letter-spacing:0.3px;">ACCOUNT ADDRESS</span>' : ''}
					</div>
					<div style="font-size:13px; font-weight:700; color:var(--text-main); margin-bottom:2px;">
						${name}${phone ? ` <span style="font-weight:500; color:var(--text-muted);">| ${phone}</span>` : ''}
					</div>
					<div style="font-size:11.5px; color:var(--text-muted); line-height:1.35; overflow:hidden; text-overflow:ellipsis; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical;">
						${fullAddr || 'Location coordinates saved'}
					</div>
				</div>
			</div>
		`;
	}).join('');
}
async function selectLocationPickerAddress(addressId) {
	state.searchLocationConfirmed = true;
	closeLocationPickerModal();
	if (typeof selectDeliveryAddress === 'function') {
		await selectDeliveryAddress(addressId);
	}
	if (state.activeTab === 'search' && typeof performSearch === 'function') {
		performSearch();
	}
}

function onLocPickerSearchInput() {
	const input = document.getElementById('locPickerSearchInput');
	const list = document.getElementById('locPickerSuggestList');
	if (!input || !list) return;
	const q = input.value.trim();
	if (_locPickerSearchTimer) clearTimeout(_locPickerSearchTimer);
	if (q.length < 3) {
		_locPickerSuggestions = [];
		list.innerHTML = '';
		list.classList.add('hidden');
		return;
	}
	_locPickerSearchTimer = setTimeout(async () => {
		try {
			const res = await fetch(`/api/addresses/suggest?q=${encodeURIComponent(q)}`);
			const data = await res.json();
			const suggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
			_locPickerSuggestions = suggestions;
			if (!suggestions.length) {
				list.innerHTML = '<div style="padding:11px 13px; font-size:12px; color:var(--text-muted);">No matching locations found</div>';
				list.classList.remove('hidden');
				return;
			}
			list.innerHTML = suggestions.map((s, idx) => {
				const title = s.title || s.area || 'Location';
				const sub = s.display || s.area || '';
				return `
					<div onclick="pickLocPickerSuggestion(${idx})" style="display:flex; align-items:flex-start; gap:10px; padding:11px 13px; border-bottom:1px solid var(--border-color); cursor:pointer;">
						<span style="color:#0f8f8c; font-size:15px; margin-top:2px; flex-shrink:0;">📍</span>
						<div style="flex:1; min-width:0;">
							<div style="font-weight:700; font-size:13px; color:var(--text-main); line-height:1.3;">${title}</div>
							${sub ? `<div style="color:var(--text-muted); font-size:11.5px; line-height:1.35; margin-top:2px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;">${sub}</div>` : ''}
						</div>
					</div>
				`;
			}).join('');
			list.classList.remove('hidden');
		} catch (e) {
			list.innerHTML = '<div style="padding:10px 12px; font-size:12px; color:#dc2626;">Could not fetch suggestions</div>';
			list.classList.remove('hidden');
		}
	}, 280);
}

function pickLocPickerSuggestion(idx) {
	const item = _locPickerSuggestions[idx];
	if (!item || !item.lat || !item.lng) return;
	state.selectedAddress = {
		id: 'search_custom_' + Date.now(),
		annotation: item.area || 'Selected Area',
		area: item.area || item.display || '',
		city: item.city || '',
		lat: Number(item.lat),
		lng: Number(item.lng),
		name: item.area || 'Selected Location',
		flat: item.display || item.area || ''
	};
	state.selectedAddressId = state.selectedAddress.id;
	state.searchLocationConfirmed = true;
	if (typeof updateDeliveryBanner === 'function') updateDeliveryBanner();
	closeLocationPickerModal();
	if (state.activeTab === 'search' && typeof performSearch === 'function') {
		performSearch();
	}
}

function pickCurrentLocationForSearch() {
	const gpsSub = document.getElementById('locPickerGpsSub');
	if (!navigator.geolocation) {
		if (gpsSub) gpsSub.textContent = 'GPS not supported on this device';
		return;
	}
	if (gpsSub) gpsSub.textContent = 'Fetching current GPS location...';
	navigator.geolocation.getCurrentPosition(async (pos) => {
		const lat = pos.coords.latitude;
		const lng = pos.coords.longitude;
		let area = 'Current Location';
		let city = '';
		let display = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
		try {
			const res = await fetch(`/api/addresses/reverse-geocode?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
			const data = await res.json();
			if (data && data.success) {
				area = data.area || area;
				city = data.city || '';
				display = data.display || data.area || display;
			}
		} catch (e) {}
		state.selectedAddress = {
			id: 'gps_current_' + Date.now(),
			annotation: 'Current Location',
			area,
			city,
			lat,
			lng,
			name: area,
			flat: display
		};
		state.selectedAddressId = state.selectedAddress.id;
		state.searchLocationConfirmed = true;
		if (typeof updateDeliveryBanner === 'function') updateDeliveryBanner();
		closeLocationPickerModal();
		if (state.activeTab === 'search' && typeof performSearch === 'function') {
			performSearch();
		}
	}, (err) => {
		if (gpsSub) gpsSub.textContent = err && err.message ? `GPS error: ${err.message}` : 'Location permission denied';
	}, {
		enableHighAccuracy: true,
		timeout: 12000,
		maximumAge: 0
	});
}

/* =========================================================
   CHECK FC — Live Swiggy/Toing Free Cash Verification
   ========================================================= */
state.fcResults = state.fcResults || {};
state.fcFilter = state.fcFilter || 'all';

function setCheckFcFilter(filter) {
	state.fcFilter = filter || 'all';
	const map = {
		all: 'fcFilterAll',
		fresh: 'fcFilterFresh',
		used: 'fcFilterUsed',
	};
	Object.entries(map).forEach(([key, id]) => {
		const el = document.getElementById(id);
		if (el) el.classList.toggle('active', key === state.fcFilter);
	});
	renderCheckFcList();
}

function formatFcTime(ts) {
	if (!ts) return '';
	try {
		return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	} catch (e) {
		return '';
	}
}

function renderFcBadgeHtml(res) {
	if (!res) return '<span class="checkfc-badge idle">Not Checked</span>';
	if (res.status === 'fresh') return `<span class="checkfc-badge fresh">FRESH · ₹${Number(res.fcAmount || 0)}</span>`;
	if (res.status === 'used') return '<span class="checkfc-badge used">USED · ₹0</span>';
	if (res.status === 'expired') return '<span class="checkfc-badge expired">EXPIRED</span>';
	return '<span class="checkfc-badge error">RETRY</span>';
}

function renderFcStats() {
	const accounts = Array.isArray(state.accounts) ? state.accounts : [];
	let fresh = 0;
	let used = 0;
	let other = 0;
	accounts.forEach((acc) => {
		const id = String(acc._id || acc.id || '');
		const r = state.fcResults[id];
		if (!r) return;
		if (r.status === 'fresh') fresh++;
		else if (r.status === 'used') used++;
		else other++;
	});
	const fEl = document.getElementById('fcStatFresh');
	const uEl = document.getElementById('fcStatUsed');
	const oEl = document.getElementById('fcStatOther');
	if (fEl) fEl.textContent = String(fresh);
	if (uEl) uEl.textContent = String(used);
	if (oEl) oEl.textContent = String(other);
}

function renderCheckFcList() {
	renderFcStats();
	const listEl = document.getElementById('checkfcAccountsList');
	if (!listEl) return;
	const accounts = Array.isArray(state.accounts) ? state.accounts : [];
	if (accounts.length === 0) {
		listEl.innerHTML = `
			<div class="empty-hint" style="padding:28px 16px; background:var(--bg-card); border-radius:16px; border:1px solid var(--border-color); text-align:center;">
				<strong style="font-size:14.5px; color:var(--text-main); display:block; margin-bottom:4px;">No Accounts Added</strong>
				<p style="font-size:12px; color:var(--text-muted); margin-bottom:12px;">Add an account or use Quick Check JSON below to verify FC status.</p>
				<button type="button" class="btn-primary btn-sm" onclick="switchTab('accounts')" style="margin:0 auto;">Go to Accounts</button>
			</div>`;
		return;
	}

	const filtered = accounts.filter((acc) => {
		const r = state.fcResults[String(acc._id || acc.id || '')];
		if (state.fcFilter === 'fresh') return r && r.status === 'fresh';
		if (state.fcFilter === 'used') return r && r.status === 'used';
		return true;
	});

	if (filtered.length === 0) {
		listEl.innerHTML = `
			<div class="empty-hint" style="padding:22px 16px; background:var(--bg-card); border-radius:16px; border:1px solid var(--border-color); text-align:center;">
				<p style="font-size:12.5px; color:var(--text-muted); margin:0;">No accounts match "${escapeHtml(state.fcFilter)}" yet.</p>
			</div>`;
		return;
	}

	listEl.innerHTML = filtered.map((acc) => {
		const id = String(acc._id || acc.id || '');
		const r = state.fcResults[id];
		const statusClass = r ? `status-${r.status}` : '';
		const phone = escapeHtml(String(acc.phone || 'Unknown'));
		const name = escapeHtml(String(acc.userName || 'Toing User'));
		const activeTag = acc.isActive ? ' · Active' : '';
		const timeStr = r?.checkedAt ? ` (${formatFcTime(r.checkedAt)})` : '';
		const reasonText = r
			? `${escapeHtml(String(r.reason || ''))}${timeStr}`
			: 'Tap Check to verify live FC eligibility on Swiggy';
		const btnLabel = r ? 'Re-check' : 'Check FC';
		return `
			<div class="checkfc-card ${statusClass}" id="fc-card-${escapeHtml(id)}">
				<div class="checkfc-card-top">
					<div class="checkfc-acc-meta">
						<div class="checkfc-phone">+91 ${phone}</div>
						<div class="checkfc-name">${name}${activeTag}</div>
					</div>
					${renderFcBadgeHtml(r)}
				</div>
				<div class="checkfc-card-bottom">
					<div class="checkfc-reason">${reasonText}</div>
					<button type="button" class="checkfc-btn-single" id="fc-btn-${escapeHtml(id)}" onclick="checkSingleAccountFc('${escapeHtml(id)}')">${btnLabel}</button>
				</div>
			</div>`;
	}).join('');
}

async function checkSingleAccountFc(accountId) {
	const btn = document.getElementById(`fc-btn-${accountId}`);
	if (btn) {
		btn.disabled = true;
		btn.textContent = 'Checking...';
	}
	try {
		const res = await fetch('/api/tools/check-fc', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ accountId }),
		});
		const data = await res.json();
		if (data.success && Array.isArray(data.results) && data.results[0]) {
			const r = data.results[0];
			state.fcResults[String(accountId)] = r;
			if (r.status === 'fresh') showToast(`FC Fresh! ₹${r.fcAmount} ready to use`);
			else if (r.status === 'used') showToast('FC Used / ₹0 on this account', true);
			else showToast(r.reason || 'Could not verify FC', true);
		} else {
			showToast(data.error || 'FC check failed', true);
		}
	} catch (e) {
		showToast('Network error while checking FC', true);
	} finally {
		renderCheckFcList();
	}
}

async function checkAllAccountsFc() {
	if (!Array.isArray(state.accounts) || state.accounts.length === 0) {
		showToast('Add an account first to check FC', true);
		return;
	}
	const btn = document.getElementById('btnCheckAllFc');
	if (btn) setButtonLoading(btn, true, 'Checking all accounts...');
	try {
		const res = await fetch('/api/tools/check-fc', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ checkAll: true }),
		});
		const data = await res.json();
		if (data.success && Array.isArray(data.results)) {
			let fresh = 0;
			let used = 0;
			data.results.forEach((r) => {
				if (r && r.accountId) state.fcResults[String(r.accountId)] = r;
				if (r?.status === 'fresh') fresh++;
				else if (r?.status === 'used') used++;
			});
			showToast(`Checked ${data.results.length}: ${fresh} Fresh · ${used} Used`);
		} else {
			showToast(data.error || 'FC check failed', true);
		}
	} catch (e) {
		showToast('Network error while checking FC', true);
	} finally {
		if (btn) setButtonLoading(btn, false);
		renderCheckFcList();
	}
}

function toggleFcJsonDrawer() {
	const body = document.getElementById('fcJsonBody');
	const chev = document.getElementById('fcJsonChevron');
	if (!body) return;
	const hidden = body.classList.toggle('hidden');
	if (chev) chev.textContent = hidden ? '+' : '−';
}

async function checkJsonFc() {
	const input = document.getElementById('inputFcRawJson');
	const out = document.getElementById('fcJsonResult');
	const btn = document.getElementById('btnCheckJsonFc');
	const rawJson = (input?.value || '').trim();
	if (!rawJson) {
		showToast('Paste a Toing JSON first', true);
		return;
	}
	if (btn) setButtonLoading(btn, true, 'Checking JSON...');
	if (out) out.innerHTML = '';
	try {
		const res = await fetch('/api/tools/check-fc', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ rawJson }),
		});
		const data = await res.json();
		if (data.success && Array.isArray(data.results) && data.results[0]) {
			const r = data.results[0];
			if (out) {
				out.innerHTML = `
					<div class="checkfc-card status-${escapeHtml(r.status)}" style="margin-top:4px; box-shadow:none;">
						<div class="checkfc-card-top">
							<div class="checkfc-acc-meta">
								<div class="checkfc-phone">${escapeHtml(r.phone === 'JSON' ? 'JSON Session' : '+91 ' + r.phone)}</div>
								<div class="checkfc-name">${escapeHtml(r.userName || 'Toing User')}</div>
							</div>
							${renderFcBadgeHtml(r)}
						</div>
						<div class="checkfc-card-bottom">
							<div class="checkfc-reason">${escapeHtml(r.reason || '')}</div>
						</div>
					</div>`;
			}
			if (r.status === 'fresh') showToast(`FC Fresh! ₹${r.fcAmount} ready to use`);
			else showToast(r.reason || 'FC check complete', r.status !== 'fresh');
		} else {
			showToast(data.error || 'Invalid JSON', true);
		}
	} catch (e) {
		showToast('Network error while checking JSON', true);
	} finally {
		if (btn) setButtonLoading(btn, false);
	}
}

