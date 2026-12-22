(function () {
  'use strict';

  const FALLBACK_BACKEND_URL = 'https://ayuracalc-vault-backend.ayura.workers.dev';
  const STORAGE_KEY_JWT = 'ayuracalc_vault_jwt';
  const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  const isAndroidWebView = Boolean(window.AndroidVault);

  /* ========================================================================
   * Native Android Bridge (with safe desktop browser fallbacks)
   * ====================================================================== */
  const Bridge = {
    getBackendUrl() {
      try {
        if (window.AndroidVault && typeof window.AndroidVault.getBackendUrl === 'function') {
          const url = String(window.AndroidVault.getBackendUrl() || '').trim();
          if (url) {
            return url.replace(/\/+$/, '');
          }
        }
      } catch (_err) {
        // Fallback to local development URL.
      }
      return FALLBACK_BACKEND_URL;
    },

    saveSession(jwt) {
      try {
        if (window.AndroidVault && typeof window.AndroidVault.saveSession === 'function') {
          window.AndroidVault.saveSession(jwt);
          return;
        }
      } catch (_err) {
        // Fallback to localStorage.
      }
      try {
        window.localStorage.setItem(STORAGE_KEY_JWT, jwt);
      } catch (_err) {
        // Storage unavailable.
      }
    },

    getSavedSession() {
      try {
        if (window.AndroidVault && typeof window.AndroidVault.getSavedSession === 'function') {
          return String(window.AndroidVault.getSavedSession() || '').trim();
        }
      } catch (_err) {
        // Fallback to localStorage.
      }
      try {
        return String(window.localStorage.getItem(STORAGE_KEY_JWT) || '').trim();
      } catch (_err) {
        return '';
      }
    },

    clearSession() {
      try {
        if (window.AndroidVault && typeof window.AndroidVault.clearSession === 'function') {
          window.AndroidVault.clearSession();
          return;
        }
      } catch (_err) {
        // Fallback to localStorage.
      }
      try {
        window.localStorage.removeItem(STORAGE_KEY_JWT);
      } catch (_err) {
        // Storage unavailable.
      }
    },

    lockNow() {
      if (!isAndroidWebView) {
        exitToCalculator();
        return;
      }

      forceDisconnect();
      try {
        if (window.AndroidVault && typeof window.AndroidVault.lockNow === 'function') {
          window.AndroidVault.lockNow();
          return;
        }
      } catch (_err) {
        // Fallback if native call throws.
      }
    },
  };

  const BACKEND_URL = Bridge.getBackendUrl();

  /* ========================================================================
   * Application State
   * ====================================================================== */
  let isIn03404Mode = false;
  let isPickingBrowserFile = false;
  let isConfirmingDialog = false;
  let filePickerResetTimer = null;

  // Calculator State
  let currentExpr = '';
  let justEvaluated = false;
  const calcHistory = [];

  const state = {
    jwt: '',
    currentUser: null, // { id, fullName, email }
    contacts: [], // [{ id, fullName, lastSeenAt, in03404Mode, hasUnread }]
    activeContactId: null,
    messagesByContact: new Map(), // contactId -> MessageRow[]
    renderedMessageIds: new Set(),

    ws: null,
    wsPingTimer: null,
    wsReconnectTimer: null,
    wsReconnectDelay: 2000,
    isForceDisconnected: false,

    pendingOtpTargetId: '',

    // Voicemail MediaRecorder state
    isRecording: false,
    mediaRecorder: null,
    recordStream: null,
    recordChunks: [],
    recordStartTime: 0,
    recordTimerInterval: null,
    discardRecording: false,

    // WebRTC Call state
    call: {
      active: false,
      direction: null, // 'outgoing' | 'incoming'
      callType: 'voice', // 'voice' | 'video'
      peerId: null,
      peerName: '',
      incomingSdp: null,
      pc: null,
      localStream: null,
      remoteStream: null,
      pendingIceCandidates: [],
      micMuted: false,
      cameraOff: false,
      timerInterval: null,
      connectedAt: 0,
    },

    copyBtnResetTimer: null,
    toastTimer: null,
  };

  /* ========================================================================
   * DOM References
   * ====================================================================== */
  const el = {};

  function cacheDom() {
    el.calcView = document.getElementById('calc-view');
    el.calcSciToggle = document.getElementById('calc-sci-toggle');
    el.calcHistoryToggle = document.getElementById('calc-history-toggle');
    el.calcHistoryDrawer = document.getElementById('calc-history-drawer');
    el.calcHistoryClear = document.getElementById('calc-history-clear');
    el.calcHistoryList = document.getElementById('calc-history-list');
    el.calcExpression = document.getElementById('calc-expression');
    el.calcDisplay = document.getElementById('calc-display');
    el.calcSciRow = document.getElementById('calc-sci-row');
    el.calcKeypad = document.getElementById('calc-keypad');

    el.otpBanner = document.getElementById('otp-banner');
    el.otpBannerText = document.getElementById('otp-banner-text');
    el.otpBannerCode = document.getElementById('otp-banner-code');
    el.otpBannerDismiss = document.getElementById('otp-banner-dismiss');

    el.authView = document.getElementById('auth-view');
    el.authLockBtn = document.getElementById('auth-lock-btn');
    el.tabLogin = document.getElementById('tab-login');
    el.tabSignup = document.getElementById('tab-signup');
    el.loginForm = document.getElementById('login-form');
    el.loginUserId = document.getElementById('login-user-id');
    el.loginSubmitBtn = document.getElementById('login-submit-btn');
    el.signupForm = document.getElementById('signup-form');
    el.signupName = document.getElementById('signup-name');
    el.signupEmail = document.getElementById('signup-email');
    el.signupSubmitBtn = document.getElementById('signup-submit-btn');
    el.authStatus = document.getElementById('auth-status');

    el.contactsView = document.getElementById('contacts-view');
    el.copySelfIdBtn = document.getElementById('copy-self-id-btn');
    el.wsStatusDot = document.getElementById('ws-status-dot');
    el.selfUserId = document.getElementById('self-user-id');
    el.openAddContactBtn = document.getElementById('open-add-contact-btn');
    el.btnOpenSettings = document.getElementById('btn-open-settings');
    el.contactsLockBtn = document.getElementById('contacts-lock-btn');
    el.logoutBtn = document.getElementById('logout-btn');
    el.contactsList = document.getElementById('contacts-list');

    el.chatView = document.getElementById('chat-view');
    el.chatBackBtn = document.getElementById('chat-back-btn');
    el.chatContactName = document.getElementById('chat-contact-name');
    el.chatContactStatus = document.getElementById('chat-contact-status');
    el.chatContactDot = document.getElementById('chat-contact-dot');
    el.chatContactStatusText = document.getElementById('chat-contact-status-text');
    el.voiceCallBtn = document.getElementById('voice-call-btn');
    el.videoCallBtn = document.getElementById('video-call-btn');
    el.chatLockBtn = document.getElementById('chat-lock-btn');
    el.messagesList = document.getElementById('messages-list');
    el.chatComposer = document.getElementById('chat-composer');
    el.mediaInput = document.getElementById('media-input');
    el.attachMediaBtn = document.getElementById('attach-media-btn');
    el.recordVoiceBtn = document.getElementById('record-voice-btn');
    el.recordTimer = document.getElementById('record-timer');
    el.messageInput = document.getElementById('message-input');
    el.sendMessageBtn = document.getElementById('send-message-btn');

    el.contactModal = document.getElementById('contact-modal');
    el.closeContactModalBtn = document.getElementById('close-contact-modal-btn');
    el.contactRequestForm = document.getElementById('contact-request-form');
    el.targetUserIdInput = document.getElementById('target-user-id-input');
    el.sendOtpBtn = document.getElementById('send-otp-btn');
    el.contactVerifyForm = document.getElementById('contact-verify-form');
    el.otpTargetBanner = document.getElementById('otp-target-banner');
    el.contactOtpInput = document.getElementById('contact-otp-input');
    el.verifyOtpBtn = document.getElementById('verify-otp-btn');
    el.contactModalStatus = document.getElementById('contact-modal-status');

    el.settingsModal = document.getElementById('settings-modal');
    el.btnCloseSettings = document.getElementById('btn-close-settings');
    el.settingsName = document.getElementById('settings-name');
    el.settingsEmail = document.getElementById('settings-email');
    el.settingsUserId = document.getElementById('settings-user-id');
    el.btnCopyId = document.getElementById('btn-copy-id');
    el.btnSettingsLock = document.getElementById('btn-settings-lock');
    el.btnSettingsLogout = document.getElementById('btn-settings-logout');

    el.callOverlay = document.getElementById('call-overlay');
    el.remoteVideo = document.getElementById('remote-video');
    el.localVideo = document.getElementById('local-video');
    el.callTypeLabel = document.getElementById('call-type-label');
    el.callPeerAvatar = document.getElementById('call-peer-avatar');
    el.callPeerName = document.getElementById('call-peer-name');
    el.callStatusText = document.getElementById('call-status-text');
    el.incomingCallControls = document.getElementById('incoming-call-controls');
    el.declineCallBtn = document.getElementById('decline-call-btn');
    el.acceptCallBtn = document.getElementById('accept-call-btn');
    el.activeCallControls = document.getElementById('active-call-controls');
    el.toggleMicBtn = document.getElementById('toggle-mic-btn');
    el.toggleCameraBtn = document.getElementById('toggle-camera-btn');
    el.hangupCallBtn = document.getElementById('hangup-call-btn');

    el.imageLightbox = document.getElementById('image-lightbox');
    el.lightboxCloseBtn = document.getElementById('lightbox-close-btn');
    el.lightboxImg = document.getElementById('lightbox-img');

    el.toast = document.getElementById('toast');
  }

  /* ========================================================================
   * Utility Helpers
   * ====================================================================== */
  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getInitials(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function formatTime(timestamp) {
    const d = new Date(timestamp || Date.now());
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatDuration(totalSeconds) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }

  function decodeJwtPayload(token) {
    try {
      const parts = String(token).split('.');
      if (parts.length !== 3) return null;
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
      const binary = atob(padded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const jsonStr = new TextDecoder().decode(bytes);
      const payload = JSON.parse(jsonStr);
      if (!payload || typeof payload.sub !== 'string' || typeof payload.exp !== 'number') {
        return null;
      }
      if (payload.exp <= Math.floor(Date.now() / 1000)) {
        return null;
      }
      return payload;
    } catch (_err) {
      return null;
    }
  }

  function buildWsUrl(jwt) {
    let wsBase;
    if (BACKEND_URL.startsWith('https://')) {
      wsBase = 'wss://' + BACKEND_URL.slice('https://'.length);
    } else if (BACKEND_URL.startsWith('http://')) {
      wsBase = 'ws://' + BACKEND_URL.slice('http://'.length);
    } else {
      wsBase = 'wss://' + BACKEND_URL;
    }
    return `${wsBase}/ws?token=${encodeURIComponent(jwt)}`;
  }

  function buildMediaUrl(mediaKey) {
    const encodedPath = String(mediaKey || '')
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `${BACKEND_URL}/api/media/${encodedPath}?token=${encodeURIComponent(state.jwt)}`;
  }

  async function apiFetch(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (state.jwt && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${state.jwt}`);
    }
    if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    let response;
    try {
      response = await fetch(`${BACKEND_URL}${path}`, {
        ...options,
        headers,
      });
    } catch (_err) {
      throw new Error('Network unreachable. Check your connection.');
    }

    let data = null;
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      try {
        data = await response.json();
      } catch (_err) {
        data = null;
      }
    }

    if (!response.ok) {
      if (response.status === 401 && state.jwt && !path.startsWith('/api/auth/')) {
        handleLogout(false);
      }
      const message =
        (data && typeof data.error === 'string' && data.error) ||
        `Request failed (${response.status})`;
      const err = new Error(message);
      err.status = response.status;
      throw err;
    }

    return data;
  }

  function showToast(message, variant = 'info', durationMs = 3400) {
    if (!el.toast) return;
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
    }
    el.toast.textContent = message;
    el.toast.className = 'toast show' + (variant === 'error' ? ' error' : variant === 'success' ? ' success' : '');
    state.toastTimer = setTimeout(() => {
      el.toast.classList.remove('show');
    }, durationMs);
  }

  function setAlertBox(boxEl, message, type) {
    if (!message) {
      boxEl.className = 'alert-box hidden';
      boxEl.textContent = '';
      return;
    }
    boxEl.textContent = message;
    boxEl.className = `alert-box ${type}`;
  }

  function showView(viewName) {
    el.calcView.classList.toggle('hidden', viewName !== 'calc');
    el.authView.classList.toggle('hidden', viewName !== 'auth');
    el.contactsView.classList.toggle('hidden', viewName !== 'contacts');
    el.chatView.classList.toggle('hidden', viewName !== 'chat');
  }

  function getActiveContact() {
    if (!state.activeContactId) return null;
    return state.contacts.find((c) => c.id === state.activeContactId) || null;
  }

  function setWsDotState(status) {
    if (!el.wsStatusDot) return;
    el.wsStatusDot.className = `status-dot ${status}`;
  }

  async function copyTextToClipboard(text) {
    const value = String(text || '');
    if (!value) return false;

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch (_err) {
        // Fall through to execCommand fallback for Android WebView compatibility.
      }
    }

    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, value.length);
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  }

  /* ========================================================================
   * Safe Calculator Engine (Zero eval / Recursive-Descent Math Parser)
   * ====================================================================== */
  function tokenizeMathExpression(rawInput) {
    const sanitized = String(rawInput || '')
      .replace(/\s+/g, '')
      .replace(/×/g, '*')
      .replace(/÷/g, '/')
      .replace(/−/g, '-');

    const tokens = [];
    let i = 0;

    while (i < sanitized.length) {
      const ch = sanitized[i];

      if ((ch >= '0' && ch <= '9') || ch === '.') {
        let numStr = '';
        let dotCount = 0;
        while (i < sanitized.length && ((sanitized[i] >= '0' && sanitized[i] <= '9') || sanitized[i] === '.')) {
          if (sanitized[i] === '.') {
            dotCount += 1;
            if (dotCount > 1) {
              throw new Error('Invalid number');
            }
          }
          numStr += sanitized[i];
          i += 1;
        }
        if (numStr === '.') {
          throw new Error('Invalid number');
        }
        tokens.push({ type: 'number', value: Number(numStr) });
        continue;
      }

      if (ch === 'π') {
        tokens.push({ type: 'number', value: Math.PI });
        i += 1;
        continue;
      }

      if (ch === 'e') {
        tokens.push({ type: 'number', value: Math.E });
        i += 1;
        continue;
      }

      if (ch === '√') {
        tokens.push({ type: 'func', value: 'sqrt' });
        i += 1;
        continue;
      }

      if (sanitized.startsWith('sin', i)) {
        tokens.push({ type: 'func', value: 'sin' });
        i += 3;
        continue;
      }
      if (sanitized.startsWith('cos', i)) {
        tokens.push({ type: 'func', value: 'cos' });
        i += 3;
        continue;
      }
      if (sanitized.startsWith('tan', i)) {
        tokens.push({ type: 'func', value: 'tan' });
        i += 3;
        continue;
      }
      if (sanitized.startsWith('log', i)) {
        tokens.push({ type: 'func', value: 'log10' });
        i += 3;
        continue;
      }
      if (sanitized.startsWith('ln', i)) {
        tokens.push({ type: 'func', value: 'ln' });
        i += 2;
        continue;
      }

      if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^' || ch === '%') {
        tokens.push({ type: 'op', value: ch });
        i += 1;
        continue;
      }

      if (ch === '(' || ch === ')') {
        tokens.push({ type: 'paren', value: ch });
        i += 1;
        continue;
      }

      throw new Error(`Unexpected token: ${ch}`);
    }

    // Insert implicit multiplication (e.g., 2π, 2(3+4), (2)(3), 2sin(1), 50%2)
    const expanded = [];
    for (let idx = 0; idx < tokens.length; idx++) {
      const curr = tokens[idx];
      if (expanded.length > 0) {
        const prev = expanded[expanded.length - 1];
        const prevEndsValue =
          prev.type === 'number' ||
          (prev.type === 'paren' && prev.value === ')') ||
          (prev.type === 'op' && prev.value === '%');
        const currStartsValue =
          curr.type === 'number' ||
          curr.type === 'func' ||
          (curr.type === 'paren' && curr.value === '(');
        if (prevEndsValue && currStartsValue) {
          expanded.push({ type: 'op', value: '*' });
        }
      }
      expanded.push(curr);
    }

    return expanded;
  }

  function safeEvaluateMath(rawInput) {
    const tokens = tokenizeMathExpression(rawInput);
    if (tokens.length === 0) {
      return 0;
    }

    // Auto-close unmatched opening parentheses for ergonomic evaluation
    let openParens = 0;
    for (const t of tokens) {
      if (t.type === 'paren' && t.value === '(') openParens += 1;
      if (t.type === 'paren' && t.value === ')') openParens -= 1;
    }
    while (openParens > 0) {
      tokens.push({ type: 'paren', value: ')' });
      openParens -= 1;
    }

    let pos = 0;

    function peek() {
      return tokens[pos] || null;
    }

    function consume() {
      const token = tokens[pos];
      pos += 1;
      return token;
    }

    function parseExpression() {
      let left = parseTerm();
      while (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = consume().value;
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    }

    function parseTerm() {
      let left = parseUnary();
      while (peek() && peek().type === 'op' && (peek().value === '*' || peek().value === '/')) {
        const op = consume().value;
        const right = parseUnary();
        if (op === '/') {
          if (right === 0) throw new Error('Division by zero');
          left = left / right;
        } else {
          left = left * right;
        }
      }
      return left;
    }

    function parseUnary() {
      if (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = consume().value;
        const val = parseUnary();
        return op === '-' ? -val : val;
      }
      return parsePower();
    }

    function parsePower() {
      const base = parsePostfix();
      if (peek() && peek().type === 'op' && peek().value === '^') {
        consume();
        const exponent = parseUnary();
        return Math.pow(base, exponent);
      }
      return base;
    }

    function parsePostfix() {
      let val = parsePrimary();
      while (peek() && peek().type === 'op' && peek().value === '%') {
        consume();
        val = val / 100;
      }
      return val;
    }

    function parsePrimary() {
      const token = peek();
      if (!token) {
        throw new Error('Incomplete expression');
      }

      if (token.type === 'number') {
        consume();
        return token.value;
      }

      if (token.type === 'func') {
        consume();
        const fnName = token.value;
        let arg;
        if (peek() && peek().type === 'paren' && peek().value === '(') {
          consume();
          arg = parseExpression();
          if (!peek() || peek().type !== 'paren' || peek().value !== ')') {
            throw new Error('Missing closing parenthesis');
          }
          consume();
        } else {
          arg = parseUnary();
        }

        switch (fnName) {
          case 'sin': return Math.sin(arg);
          case 'cos': return Math.cos(arg);
          case 'tan': return Math.tan(arg);
          case 'log10': return Math.log10(arg);
          case 'ln': return Math.log(arg);
          case 'sqrt': return Math.sqrt(arg);
          default: throw new Error('Unknown function');
        }
      }

      if (token.type === 'paren' && token.value === '(') {
        consume();
        const val = parseExpression();
        if (!peek() || peek().type !== 'paren' || peek().value !== ')') {
          throw new Error('Missing closing parenthesis');
        }
        consume();
        return val;
      }

      throw new Error('Syntax error');
    }

    const result = parseExpression();
    if (pos !== tokens.length) {
      throw new Error('Unexpected trailing input');
    }
    if (!Number.isFinite(result)) {
      throw new Error('Math error');
    }
    return result;
  }

  function formatCalcNumber(num) {
    if (!Number.isFinite(num)) return 'Error';
    if (Object.is(num, -0) || Math.abs(num) < 1e-12) {
      if (num === 0 || Math.abs(num) < 1e-12) {
        return num === 0 ? '0' : Number(num.toPrecision(10)).toString();
      }
    }
    const abs = Math.abs(num);
    if (abs >= 1e12 || (abs > 0 && abs < 1e-7)) {
      return num.toExponential(6).replace(/\.?0+e/, 'e');
    }
    return Number(num.toPrecision(12)).toString();
  }

  function formatExprForDisplay(expr) {
    return String(expr || '')
      .replace(/\*/g, '×')
      .replace(/\//g, '÷')
      .replace(/(?<=[\d)πe%])-/g, ' − ')
      .replace(/\+/g, ' + ')
      .replace(/×/g, ' × ')
      .replace(/÷/g, ' ÷ ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isCalcBinaryOperator(ch) {
    return ch === '+' || ch === '-' || ch === '−' || ch === '*' || ch === '×' || ch === '/' || ch === '÷' || ch === '^';
  }

  function updateCalculatorScreen() {
    el.calcDisplay.classList.remove('error');
    el.calcExpression.textContent = formatExprForDisplay(currentExpr);

    if (!currentExpr) {
      el.calcDisplay.textContent = '0';
      return;
    }

    // Show live evaluated preview when expression is complete & valid
    try {
      const value = safeEvaluateMath(currentExpr);
      el.calcDisplay.textContent = formatCalcNumber(value);
    } catch (_err) {
      el.calcDisplay.textContent = formatExprForDisplay(currentExpr) || '0';
    }
  }

  function resetCalculatorDisplay() {
    currentExpr = '';
    justEvaluated = false;
    el.calcExpression.textContent = '';
    el.calcDisplay.textContent = '0';
    el.calcDisplay.classList.remove('error');
    closeCalcHistoryDrawer();
  }

  function renderCalcHistory() {
    if (calcHistory.length === 0) {
      el.calcHistoryList.innerHTML = '<div class="calc-history-empty">No calculations yet.</div>';
      return;
    }

    el.calcHistoryList.innerHTML = calcHistory
      .slice()
      .reverse()
      .map(
        (item, idx) => `
          <button type="button" class="calc-history-item" data-history-result="${escapeHtml(item.result)}" data-history-idx="${idx}">
            <span class="calc-history-expr">${escapeHtml(item.expression)}</span>
            <span class="calc-history-res">= ${escapeHtml(item.result)}</span>
          </button>
        `
      )
      .join('');
  }

  function closeCalcHistoryDrawer() {
    if (!el.calcHistoryDrawer) return;
    el.calcHistoryDrawer.classList.remove('open');
    el.calcHistoryDrawer.setAttribute('aria-hidden', 'true');
    el.calcHistoryToggle.classList.remove('active');
    el.calcHistoryToggle.setAttribute('aria-pressed', 'false');
  }

  function appendCalcToken(token) {
    if (justEvaluated) {
      if (isCalcBinaryOperator(token) || token === '%') {
        justEvaluated = false;
      } else {
        currentExpr = '';
        justEvaluated = false;
      }
    }

    const lastChar = currentExpr.slice(-1);

    // Replace consecutive binary operators (except allowing unary minus after *, /, ^, ()
    if (isCalcBinaryOperator(token)) {
      if (!currentExpr && token !== '−' && token !== '-') {
        return;
      }
      if (isCalcBinaryOperator(lastChar)) {
        if ((token === '−' || token === '-') && (lastChar === '×' || lastChar === '*' || lastChar === '÷' || lastChar === '/' || lastChar === '^')) {
          currentExpr += token;
          updateCalculatorScreen();
          return;
        }
        currentExpr = currentExpr.slice(0, -1) + token;
        updateCalculatorScreen();
        return;
      }
    }

    // Prevent multiple decimals in the same numeric segment
    if (token === '.') {
      const trailingNumber = currentExpr.match(/[\d.]+$/);
      if (trailingNumber && trailingNumber[0].includes('.')) {
        return;
      }
      if (!trailingNumber) {
        currentExpr += '0.';
        updateCalculatorScreen();
        return;
      }
    }

    currentExpr += token;
    updateCalculatorScreen();
  }

  function handleCalcBackspace() {
    if (!currentExpr) return;
    justEvaluated = false;

    const multiCharSuffixes = ['sin(', 'cos(', 'tan(', 'log(', 'ln(', '√('];
    for (const suffix of multiCharSuffixes) {
      if (currentExpr.endsWith(suffix)) {
        currentExpr = currentExpr.slice(0, -suffix.length);
        updateCalculatorScreen();
        return;
      }
    }

    currentExpr = currentExpr.slice(0, -1);
    updateCalculatorScreen();
  }

  function handleCalcNegate() {
    if (!currentExpr) {
      currentExpr = '−';
      updateCalculatorScreen();
      return;
    }

    justEvaluated = false;
    const match = currentExpr.match(/(.*?)(−|-)?(\d*\.?\d+)$/);
    if (match) {
      const prefix = match[1];
      const sign = match[2];
      const num = match[3];
      const prevChar = prefix.slice(-1);

      if (sign && (!prefix || isCalcBinaryOperator(prevChar) || prevChar === '(')) {
        currentExpr = prefix + num;
      } else if (!sign && (!prefix || isCalcBinaryOperator(prevChar) || prevChar === '(')) {
        currentExpr = prefix + '−' + num;
      } else if (sign === '−' || sign === '-') {
        currentExpr = prefix + '+' + num;
      } else {
        currentExpr = `−(${currentExpr})`;
      }
    } else if (currentExpr.startsWith('−(') && currentExpr.endsWith(')')) {
      currentExpr = currentExpr.slice(2, -1);
    } else {
      currentExpr = `−(${currentExpr})`;
    }

    updateCalculatorScreen();
  }

  function handleCalcSquare() {
    if (!currentExpr) return;
    justEvaluated = false;
    appendCalcToken('^2');
  }

  function evaluateCalculator() {
    const normalized = currentExpr.replace(/\s+/g, '');

    // Secret 03404 Mode trigger: clear display, skip history, unlock Vault
    const triggerExpr = String(normalized || '')
      .replace(/[\s,\u00A0\u202F]+/g, '')
      .replace(/[\u00D7\u2217\u2715\u2A2FxX]/g, '*');
    if (triggerExpr === '03404*03404') {
      resetCalculatorDisplay();
      enter03404Mode();
      return;
    }

    if (!normalized) {
      return;
    }

    try {
      const resultValue = safeEvaluateMath(currentExpr);
      const formattedResult = formatCalcNumber(resultValue);
      const formattedExpr = formatExprForDisplay(currentExpr);

      calcHistory.push({
        expression: formattedExpr,
        result: formattedResult,
      });
      if (calcHistory.length > 50) {
        calcHistory.shift();
      }
      renderCalcHistory();

      el.calcExpression.textContent = `${formattedExpr} =`;
      el.calcDisplay.textContent = formattedResult;
      el.calcDisplay.classList.remove('error');
      currentExpr = formattedResult;
      justEvaluated = true;
    } catch (_err) {
      el.calcDisplay.textContent = 'Error';
      el.calcDisplay.classList.add('error');
      justEvaluated = true;
    }
  }

  /* ========================================================================
   * 03404 Mode Transitions & Browser Stealth Auto-Lock
   * ====================================================================== */
  function bootVaultSession() {
    const savedJwt = Bridge.getSavedSession();
    if (savedJwt) {
      const payload = decodeJwtPayload(savedJwt);
      if (payload) {
        state.jwt = savedJwt;
        state.currentUser = {
          id: payload.sub,
          fullName: payload.name || payload.sub,
          email: payload.email || '',
        };
        enterVaultSession();
        return;
      }
      Bridge.clearSession();
    }

    showView('auth');
    switchAuthTab('login');
  }

  function enter03404Mode() {
    isIn03404Mode = true;
    state.isForceDisconnected = false;
    if (window.AndroidVault && typeof window.AndroidVault.setVaultMode === 'function') {
      window.AndroidVault.setVaultMode(true);
    }
    el.calcView.classList.add('hidden');
    bootVaultSession();
  }

  function exitToCalculator() {
    if (!isIn03404Mode) {
      return;
    }

    isIn03404Mode = false;
    isPickingBrowserFile = false;
    isConfirmingDialog = false;

    if (filePickerResetTimer) {
      clearTimeout(filePickerResetTimer);
      filePickerResetTimer = null;
    }

    window.VaultApp.forceDisconnect();

    el.authView.classList.add('hidden');
    el.contactsView.classList.add('hidden');
    el.chatView.classList.add('hidden');
    el.contactModal.classList.add('hidden');
    el.settingsModal.classList.add('hidden');
    el.callOverlay.classList.add('hidden');
    el.otpBanner.classList.add('hidden');
    el.imageLightbox.classList.add('hidden');
    el.lightboxImg.src = '';

    state.activeContactId = null;
    resetCalculatorDisplay();
    showView('calc');
  }

  function registerBrowserStealthAutoLock() {
    if (isAndroidWebView) {
      return;
    }

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && !isPickingBrowserFile) {
        exitToCalculator();
      }
    });

    window.addEventListener('blur', () => {
      if (!isPickingBrowserFile && !isConfirmingDialog) {
        exitToCalculator();
      }
    });

    window.addEventListener('focus', () => {
      if (isPickingBrowserFile) {
        if (filePickerResetTimer) {
          clearTimeout(filePickerResetTimer);
        }
        filePickerResetTimer = setTimeout(() => {
          isPickingBrowserFile = false;
          filePickerResetTimer = null;
        }, 400);
      }
    });

    window.addEventListener('pagehide', () => {
      exitToCalculator();
    });

    window.addEventListener('beforeunload', () => {
      exitToCalculator();
    });
  }

  /* ========================================================================
   * Stealth Force-Disconnect Hook (called by VaultActivity & Browser Auto-Lock)
   * ====================================================================== */
  function stopActiveRecorder(discard) {
    if (state.recordTimerInterval) {
      clearInterval(state.recordTimerInterval);
      state.recordTimerInterval = null;
    }

    if (discard) {
      state.discardRecording = true;
    }

    if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
      try {
        state.mediaRecorder.stop();
      } catch (_err) {
        // Ignore stop errors during teardown.
      }
    }

    if (state.recordStream) {
      state.recordStream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_err) {
          // Ignore track stop errors.
        }
      });
      state.recordStream = null;
    }

    state.isRecording = false;
    if (el.recordVoiceBtn) {
      el.recordVoiceBtn.classList.remove('recording');
    }
    if (el.recordTimer) {
      el.recordTimer.classList.add('hidden');
      el.recordTimer.textContent = '00:00';
    }
  }

  function forceDisconnect() {
    state.isForceDisconnected = true;

    if (state.wsReconnectTimer) {
      clearTimeout(state.wsReconnectTimer);
      state.wsReconnectTimer = null;
    }
    if (state.wsPingTimer) {
      clearInterval(state.wsPingTimer);
      state.wsPingTimer = null;
    }

    endCall(false);
    stopActiveRecorder(true);

    if (state.ws) {
      try {
        state.ws.onopen = null;
        state.ws.onmessage = null;
        state.ws.onerror = null;
        state.ws.onclose = null;
        state.ws.close(1000, 'Stealth lock');
      } catch (_err) {
        // Ignore WebSocket close error.
      }
      state.ws = null;
    }
    setWsDotState('offline');
  }

  window.VaultApp = {
    forceDisconnect,
    exitToCalculator,
  };

  /* ========================================================================
   * Authentication & Settings Modal
   * ====================================================================== */
  function switchAuthTab(tab) {
    const isLogin = tab === 'login';
    el.tabLogin.classList.toggle('active', isLogin);
    el.tabLogin.setAttribute('aria-selected', String(isLogin));
    el.tabSignup.classList.toggle('active', !isLogin);
    el.tabSignup.setAttribute('aria-selected', String(!isLogin));
    el.loginForm.classList.toggle('hidden', !isLogin);
    el.signupForm.classList.toggle('hidden', isLogin);
    setAlertBox(el.authStatus, '', '');
  }

  async function handleLogin(event) {
    event.preventDefault();
    const userId = el.loginUserId.value.trim().toUpperCase();
    if (!userId) {
      setAlertBox(el.authStatus, 'Enter your Access ID.', 'error');
      return;
    }

    el.loginSubmitBtn.disabled = true;
    el.loginSubmitBtn.textContent = 'Entering...';
    setAlertBox(el.authStatus, '', '');

    try {
      const data = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ userId }),
      });

      state.jwt = data.token;
      state.currentUser = {
        id: data.user.id,
        fullName: data.user.fullName,
        email: data.user.email,
      };
      Bridge.saveSession(data.token);
      el.loginUserId.value = '';
      enterVaultSession();
    } catch (err) {
      setAlertBox(el.authStatus, err.message || 'Login failed.', 'error');
    } finally {
      el.loginSubmitBtn.disabled = false;
      el.loginSubmitBtn.textContent = 'Enter Vault';
    }
  }

  async function handleSignup(event) {
    event.preventDefault();
    const fullName = el.signupName.value.trim();
    const email = el.signupEmail.value.trim().toLowerCase();
    const selectedRadio = el.signupForm.querySelector('input[name="deliveryMethod"]:checked');
    const deliveryMethod = selectedRadio ? selectedRadio.value : '';

    if (!fullName || !email || !deliveryMethod) {
      setAlertBox(el.authStatus, 'Complete all fields and choose an ID delivery method.', 'error');
      return;
    }

    el.signupSubmitBtn.disabled = true;
    el.signupSubmitBtn.textContent = 'Submitting...';
    setAlertBox(el.authStatus, '', '');

    try {
      const data = await apiFetch('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify({ fullName, email, deliveryMethod }),
      });

      setAlertBox(
        el.authStatus,
        data.message || 'Sign-up submitted successfully.',
        'success'
      );
      el.signupForm.reset();
    } catch (err) {
      setAlertBox(el.authStatus, err.message || 'Sign-up failed.', 'error');
    } finally {
      el.signupSubmitBtn.disabled = false;
      el.signupSubmitBtn.textContent = 'Request Access';
    }
  }

  function enterVaultSession() {
    state.isForceDisconnected = false;
    state.activeContactId = null;
    el.selfUserId.textContent = state.currentUser.id;
    showView('contacts');
    loadContacts();
    connectWebSocket();
  }

  function handleLogout(notifyToast = true) {
    forceDisconnect();
    Bridge.clearSession();
    state.jwt = '';
    state.currentUser = null;
    state.contacts = [];
    state.activeContactId = null;
    state.messagesByContact.clear();
    state.renderedMessageIds.clear();
    el.otpBanner.classList.add('hidden');
    closeContactModal();
    closeSettingsModal();
    showView('auth');
    switchAuthTab('login');
    if (notifyToast) {
      showToast('Signed out.', 'info');
    }
  }

  function openSettingsModal() {
    if (!state.currentUser) return;
    el.settingsName.textContent = state.currentUser.fullName || 'User';
    el.settingsEmail.textContent = state.currentUser.email || '—';
    el.settingsUserId.textContent = state.currentUser.id;
    el.btnCopyId.textContent = 'Copy ID';
    el.settingsModal.classList.remove('hidden');
  }

  function closeSettingsModal() {
    if (state.copyBtnResetTimer) {
      clearTimeout(state.copyBtnResetTimer);
      state.copyBtnResetTimer = null;
    }
    if (el.btnCopyId) {
      el.btnCopyId.textContent = 'Copy ID';
    }
    if (el.settingsModal) {
      el.settingsModal.classList.add('hidden');
    }
  }

  async function handleCopySettingsId() {
    if (!state.currentUser) return;
    const ok = await copyTextToClipboard(state.currentUser.id);
    if (ok) {
      if (state.copyBtnResetTimer) {
        clearTimeout(state.copyBtnResetTimer);
      }
      el.btnCopyId.textContent = 'Copied!';
      state.copyBtnResetTimer = setTimeout(() => {
        el.btnCopyId.textContent = 'Copy ID';
        state.copyBtnResetTimer = null;
      }, 2000);
      showToast('Access ID copied!', 'success', 2200);
    } else {
      showToast(state.currentUser.id, 'info', 2500);
    }
  }

  /* ========================================================================
   * Contacts & OTP Pairing
   * ====================================================================== */
  async function loadContacts() {
    try {
      const data = await apiFetch('/api/contacts', { method: 'GET' });
      const prevUnread = new Map(state.contacts.map((c) => [c.id, Boolean(c.hasUnread)]));
      state.contacts = (data.contacts || []).map((c) => ({
        id: c.id,
        fullName: c.fullName,
        lastSeenAt: c.lastSeenAt,
        in03404Mode: Boolean(c.in03404Mode),
        hasUnread: prevUnread.get(c.id) || false,
      }));
      renderContacts();
      updateChatHeaderPresence();
    } catch (err) {
      showToast(err.message || 'Failed to load contacts.', 'error');
    }
  }

  function renderContacts() {
    if (!state.contacts.length) {
      el.contactsList.innerHTML = `
        <div class="empty-state">
          <h3>No contacts yet</h3>
          <p>Tap <strong>+ Add</strong> and verify with a 6-digit OTP to start chatting or calling.</p>
        </div>
      `;
      return;
    }

    const sorted = [...state.contacts].sort((a, b) => {
      if (a.in03404Mode !== b.in03404Mode) return a.in03404Mode ? -1 : 1;
      return a.fullName.localeCompare(b.fullName);
    });

    el.contactsList.innerHTML = sorted
      .map((contact) => {
        const onlineClass = contact.in03404Mode ? 'online' : 'offline';
        const pillText = contact.in03404Mode ? 'In 03404 Mode' : 'Offline';
        const unreadClass = contact.hasUnread ? ' has-unread' : '';
        return `
          <button type="button" class="contact-row${unreadClass}" data-contact-id="${escapeHtml(contact.id)}">
            <div class="contact-main">
              <div class="avatar">
                ${escapeHtml(getInitials(contact.fullName))}
                <span class="avatar-dot ${onlineClass}"></span>
              </div>
              <div class="contact-info">
                <div class="contact-name">${escapeHtml(contact.fullName)}</div>
                <div class="contact-id">${escapeHtml(contact.id)}</div>
              </div>
            </div>
            <span class="presence-pill ${onlineClass}">${pillText}</span>
          </button>
        `;
      })
      .join('');
  }

  function openContactModal() {
    state.pendingOtpTargetId = '';
    el.contactRequestForm.reset();
    el.contactVerifyForm.reset();
    el.contactVerifyForm.classList.add('hidden');
    el.targetUserIdInput.disabled = false;
    el.sendOtpBtn.textContent = 'Send OTP';
    setAlertBox(el.contactModalStatus, '', '');
    el.contactModal.classList.remove('hidden');
    el.targetUserIdInput.focus();
  }

  function closeContactModal() {
    el.contactModal.classList.add('hidden');
    state.pendingOtpTargetId = '';
  }

  async function handleContactRequest(event) {
    event.preventDefault();
    const targetUserId = el.targetUserIdInput.value.trim().toUpperCase();
    if (!targetUserId) {
      setAlertBox(el.contactModalStatus, 'Enter a valid User ID.', 'error');
      return;
    }

    el.sendOtpBtn.disabled = true;
    el.sendOtpBtn.textContent = 'Sending OTP...';
    setAlertBox(el.contactModalStatus, '', '');

    try {
      const data = await apiFetch('/api/contacts/request', {
        method: 'POST',
        body: JSON.stringify({ targetUserId }),
      });

      state.pendingOtpTargetId = targetUserId;
      el.otpTargetBanner.textContent = `OTP sent to ${data.targetName} (${targetUserId}). Ask them for the 6-digit code.`;
      el.contactVerifyForm.classList.remove('hidden');
      el.sendOtpBtn.textContent = 'Resend OTP';
      el.contactOtpInput.focus();
    } catch (err) {
      setAlertBox(el.contactModalStatus, err.message || 'Could not send OTP.', 'error');
      el.sendOtpBtn.textContent = 'Send OTP';
    } finally {
      el.sendOtpBtn.disabled = false;
    }
  }

  async function handleContactVerify(event) {
    event.preventDefault();
    const targetUserId = state.pendingOtpTargetId || el.targetUserIdInput.value.trim().toUpperCase();
    const otpCode = el.contactOtpInput.value.trim();

    if (!targetUserId || otpCode.length !== 6) {
      setAlertBox(el.contactModalStatus, 'Enter the 6-digit OTP code.', 'error');
      return;
    }

    el.verifyOtpBtn.disabled = true;
    el.verifyOtpBtn.textContent = 'Verifying...';
    setAlertBox(el.contactModalStatus, '', '');

    try {
      await apiFetch('/api/contacts/verify', {
        method: 'POST',
        body: JSON.stringify({ targetUserId, otpCode }),
      });

      closeContactModal();
      showToast('Contact verified and added.', 'success');
      await loadContacts();
    } catch (err) {
      setAlertBox(el.contactModalStatus, err.message || 'Verification failed.', 'error');
    } finally {
      el.verifyOtpBtn.disabled = false;
      el.verifyOtpBtn.textContent = 'Verify & Add Contact';
    }
  }

  /* ========================================================================
   * Chat View, Messaging, Deletion, Media Upload & Voicemail Recording
   * ====================================================================== */
  async function openChat(contactId) {
    const contact = state.contacts.find((c) => c.id === contactId);
    if (!contact) return;

    contact.hasUnread = false;
    state.activeContactId = contactId;
    el.chatContactName.textContent = contact.fullName;
    updateChatHeaderPresence();
    showView('chat');

    el.messagesList.innerHTML = '';
    state.renderedMessageIds.clear();

    try {
      const data = await apiFetch(`/api/messages/${encodeURIComponent(contactId)}`, {
        method: 'GET',
      });
      const messages = data.messages || [];
      state.messagesByContact.set(contactId, messages);
      renderAllMessages(messages);
    } catch (err) {
      showToast(err.message || 'Failed to load messages.', 'error');
    }
  }

  function updateChatHeaderPresence() {
    const contact = getActiveContact();
    if (!contact) return;
    const online = Boolean(contact.in03404Mode);
    el.chatContactStatus.className = 'chat-header-sub' + (online ? ' online' : '');
    el.chatContactDot.className = 'status-dot ' + (online ? 'online' : 'offline');
    el.chatContactStatusText.textContent = online ? 'In 03404 Mode' : 'Offline';
  }

  function renderAllMessages(messages) {
    el.messagesList.innerHTML = '';
    state.renderedMessageIds.clear();
    for (const msg of messages) {
      appendMessageElement(msg);
    }
    scrollMessagesToBottom();
  }

  function createMessageNode(msg) {
    const isSent = state.currentUser && msg.sender_id === state.currentUser.id;
    const row = document.createElement('div');
    row.className = `msg-row ${isSent ? 'sent msg-sent' : 'received msg-received'}`;
    const effectiveId = msg.id || msg._tempId || '';
    if (effectiveId) {
      row.dataset.messageId = effectiveId;
    }
    if (msg.id) {
      row.dataset.msgId = msg.id;
    }
    if (msg._tempId) {
      row.dataset.tempId = msg._tempId;
    }

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';

    if (msg.msg_type === 'text') {
      const textDiv = document.createElement('div');
      textDiv.className = 'msg-text';
      textDiv.innerHTML = escapeHtml(msg.body || '');
      bubble.appendChild(textDiv);
    } else if (msg.msg_type === 'image' && msg.media_key) {
      const img = document.createElement('img');
      img.className = 'msg-image';
      img.src = buildMediaUrl(msg.media_key);
      img.alt = 'Shared image';
      img.loading = 'lazy';
      img.addEventListener('click', () => openLightbox(img.src));
      bubble.appendChild(img);
    } else if (msg.msg_type === 'video' && msg.media_key) {
      const video = document.createElement('video');
      video.className = 'msg-video';
      video.controls = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.src = buildMediaUrl(msg.media_key);
      bubble.appendChild(video);
    } else if (msg.msg_type === 'audio' && msg.media_key) {
      const audio = document.createElement('audio');
      audio.className = 'msg-audio';
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = buildMediaUrl(msg.media_key);
      bubble.appendChild(audio);
    }

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    const timeSpan = document.createElement('span');
    timeSpan.textContent = formatTime(msg.created_at);
    meta.appendChild(timeSpan);

    if (isSent) {
      const statusSpan = document.createElement('span');
      statusSpan.className = 'msg-status';
      if (msg._pending) {
        statusSpan.textContent = 'Sending';
      } else if (msg.is_delivered) {
        statusSpan.textContent = 'Delivered';
      } else {
        statusSpan.textContent = 'Sent';
      }
      meta.appendChild(statusSpan);
    }

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'msg-delete-btn';
    deleteBtn.dataset.id = effectiveId;
    deleteBtn.title = 'Delete message';
    deleteBtn.setAttribute('aria-label', 'Delete message');
    deleteBtn.textContent = '🗑';
    meta.appendChild(deleteBtn);

    bubble.appendChild(meta);
    row.appendChild(bubble);
    return row;
  }

  function appendMessageElement(msg) {
    if (msg.id && state.renderedMessageIds.has(msg.id)) {
      return;
    }
    if (msg.id) {
      state.renderedMessageIds.add(msg.id);
    }
    const node = createMessageNode(msg);
    el.messagesList.appendChild(node);
  }

  function removeMessageFromStateAndDom(messageId, conversationWith) {
    if (!messageId) return;

    const node = document.querySelector(
      `[data-message-id="${CSS.escape(messageId)}"]`
    );
    if (node) {
      node.remove();
    }

    state.renderedMessageIds.delete(messageId);

    if (conversationWith && state.messagesByContact.has(conversationWith)) {
      const filtered = state.messagesByContact
        .get(conversationWith)
        .filter((m) => m.id !== messageId);
      state.messagesByContact.set(conversationWith, filtered);
    } else {
      for (const [contactId, msgs] of state.messagesByContact.entries()) {
        const next = msgs.filter((m) => m.id !== messageId);
        if (next.length !== msgs.length) {
          state.messagesByContact.set(contactId, next);
        }
      }
    }
  }

  async function handleDeleteMessageClick(buttonEl) {
    const messageId = (buttonEl.dataset.id || '').trim();
    if (!messageId || messageId.startsWith('tmp_')) {
      showToast('Please wait until the message finishes sending.', 'info', 2200);
      return;
    }

    isConfirmingDialog = true;
    let confirmed = false;
    try {
      confirmed = window.confirm('Delete this message for everyone? This cannot be undone.');
    } finally {
      setTimeout(() => {
        isConfirmingDialog = false;
      }, 150);
    }

    if (!confirmed) {
      return;
    }

    buttonEl.disabled = true;
    try {
      await apiFetch(`/api/messages/${encodeURIComponent(messageId)}`, {
        method: 'DELETE',
      });
      removeMessageFromStateAndDom(messageId, state.activeContactId);
      showToast('Message deleted.', 'success', 2200);
    } catch (err) {
      buttonEl.disabled = false;
      showToast(err.message || 'Failed to delete message.', 'error');
    }
  }

  function scrollMessagesToBottom() {
    el.messagesList.scrollTop = el.messagesList.scrollHeight;
  }

  function openLightbox(src) {
    el.lightboxImg.src = src;
    el.imageLightbox.classList.remove('hidden');
  }

  function closeLightbox() {
    el.imageLightbox.classList.add('hidden');
    el.lightboxImg.src = '';
  }

  function sendWsPayload(payload) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      state.ws.send(JSON.stringify(payload));
      return true;
    } catch (_err) {
      return false;
    }
  }

  function handleSendText(event) {
    event.preventDefault();
    const contact = getActiveContact();
    if (!contact) return;

    const text = el.messageInput.value.trim();
    if (!text) return;

    const tempId = `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const sent = sendWsPayload({
      type: 'chat_message',
      to: contact.id,
      msgType: 'text',
      body: text,
      tempId,
    });

    if (!sent) {
      showToast('Reconnecting to 03404 Mode. Try again.', 'error');
      return;
    }

    el.messageInput.value = '';
    const optimisticMsg = {
      id: '',
      _tempId: tempId,
      _pending: true,
      sender_id: state.currentUser.id,
      recipient_id: contact.id,
      msg_type: 'text',
      body: text,
      media_key: null,
      media_mime: null,
      is_delivered: 0,
      created_at: Date.now(),
    };

    const existing = state.messagesByContact.get(contact.id) || [];
    existing.push(optimisticMsg);
    state.messagesByContact.set(contact.id, existing);
    appendMessageElement(optimisticMsg);
    scrollMessagesToBottom();
  }

  async function uploadAndSendMedia(fileOrBlob, msgType, filename) {
    const contact = getActiveContact();
    if (!contact) return;

    const formData = new FormData();
    if (filename) {
      formData.append('file', fileOrBlob, filename);
    } else {
      formData.append('file', fileOrBlob);
    }
    formData.append('recipientId', contact.id);
    formData.append('msgType', msgType);

    showToast(`Uploading ${msgType}...`, 'info', 2500);

    try {
      const uploadRes = await apiFetch('/api/media/upload', {
        method: 'POST',
        body: formData,
      });

      const tempId = `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const sent = sendWsPayload({
        type: 'chat_message',
        to: contact.id,
        msgType,
        mediaKey: uploadRes.mediaKey,
        mediaMime: uploadRes.mediaMime,
        tempId,
      });

      if (!sent) {
        showToast('Upload succeeded, but WebSocket is disconnected.', 'error');
        return;
      }

      const optimisticMsg = {
        id: '',
        _tempId: tempId,
        _pending: true,
        sender_id: state.currentUser.id,
        recipient_id: contact.id,
        msg_type: msgType,
        body: null,
        media_key: uploadRes.mediaKey,
        media_mime: uploadRes.mediaMime,
        is_delivered: 0,
        created_at: Date.now(),
      };

      const existing = state.messagesByContact.get(contact.id) || [];
      existing.push(optimisticMsg);
      state.messagesByContact.set(contact.id, existing);
      appendMessageElement(optimisticMsg);
      scrollMessagesToBottom();
    } catch (err) {
      showToast(err.message || 'Media upload failed.', 'error');
    }
  }

  async function handleFileSelected(event) {
    isPickingBrowserFile = false;
    if (filePickerResetTimer) {
      clearTimeout(filePickerResetTimer);
      filePickerResetTimer = null;
    }

    const file = event.target.files && event.target.files[0];
    el.mediaInput.value = '';
    if (!file) return;

    const mime = (file.type || '').toLowerCase();
    let msgType = '';
    if (mime.startsWith('image/')) {
      msgType = 'image';
    } else if (mime.startsWith('video/')) {
      msgType = 'video';
    } else if (mime.startsWith('audio/')) {
      msgType = 'audio';
    } else {
      showToast('Only image, video, or audio files are supported.', 'error');
      return;
    }

    if (file.size > 25 * 1024 * 1024) {
      showToast('File exceeds the 25 MB limit.', 'error');
      return;
    }

    await uploadAndSendMedia(file, msgType);
  }

  async function toggleVoicemailRecording() {
    if (!getActiveContact()) return;

    if (state.isRecording) {
      state.discardRecording = false;
      if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
        state.mediaRecorder.stop();
      }
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      showToast('Voice recording is not supported on this device.', 'error');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.recordStream = stream;
      state.recordChunks = [];
      state.discardRecording = false;

      let mimeType = 'audio/webm';
      if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
        mimeType = 'audio/webm;codecs=opus';
      } else if (MediaRecorder.isTypeSupported('audio/webm')) {
        mimeType = 'audio/webm';
      } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
        mimeType = 'audio/mp4';
      } else {
        mimeType = '';
      }

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      state.mediaRecorder = recorder;
      state.isRecording = true;
      state.recordStartTime = Date.now();

      el.recordVoiceBtn.classList.add('recording');
      el.recordTimer.classList.remove('hidden');
      el.recordTimer.textContent = '00:00';

      state.recordTimerInterval = setInterval(() => {
        const elapsed = Math.floor((Date.now() - state.recordStartTime) / 1000);
        el.recordTimer.textContent = formatDuration(elapsed);
      }, 500);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          state.recordChunks.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const shouldDiscard = state.discardRecording;
        const chunks = state.recordChunks.slice();
        state.recordChunks = [];
        stopActiveRecorder(false);

        if (shouldDiscard || chunks.length === 0) {
          return;
        }

        const blobType = recorder.mimeType || 'audio/webm';
        const finalType = blobType.startsWith('audio/') ? blobType : 'audio/webm';
        const blob = new Blob(chunks, { type: finalType });
        if (blob.size > 0) {
          await uploadAndSendMedia(blob, 'audio', `voice_${Date.now()}.webm`);
        }
      };

      recorder.onerror = () => {
        stopActiveRecorder(true);
        showToast('Recording interrupted.', 'error');
      };

      recorder.start();
    } catch (_err) {
      stopActiveRecorder(true);
      showToast('Microphone permission denied.', 'error');
    }
  }

  /* ========================================================================
   * WebSocket Connection & Server Event Dispatch
   * ====================================================================== */
  function connectWebSocket() {
    if (!state.jwt || state.isForceDisconnected) {
      return;
    }

    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    if (state.wsReconnectTimer) {
      clearTimeout(state.wsReconnectTimer);
      state.wsReconnectTimer = null;
    }

    setWsDotState('connecting');
    const ws = new WebSocket(buildWsUrl(state.jwt));
    state.ws = ws;

    ws.onopen = () => {
      if (state.isForceDisconnected) {
        ws.close(1000, 'Stealth lock');
        return;
      }
      state.wsReconnectDelay = 2000;
      setWsDotState('online');

      if (state.wsPingTimer) {
        clearInterval(state.wsPingTimer);
      }
      state.wsPingTimer = setInterval(() => {
        sendWsPayload({ type: 'ping' });
      }, 25000);
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (_err) {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      handleWsMessage(msg);
    };

    ws.onerror = () => {
      setWsDotState('offline');
    };

    ws.onclose = () => {
      if (state.wsPingTimer) {
        clearInterval(state.wsPingTimer);
        state.wsPingTimer = null;
      }
      if (state.ws === ws) {
        state.ws = null;
      }
      setWsDotState('offline');

      if (!state.isForceDisconnected && state.jwt && isIn03404Mode) {
        const delay = state.wsReconnectDelay;
        state.wsReconnectDelay = Math.min(state.wsReconnectDelay * 1.6, 10000);
        state.wsReconnectTimer = setTimeout(() => {
          connectWebSocket();
        }, delay);
      }
    };
  }

  function handleWsMessage(msg) {
    switch (msg.type) {
      case 'pong':
        return;

      case 'chat_message':
        handleIncomingChatMessage(msg.message, msg.tempId);
        return;

      case 'message_ack':
        handleMessageAck(msg);
        return;

      case 'message_deleted':
        handleIncomingMessageDeleted(msg);
        return;

      case 'presence_update':
        handlePresenceUpdate(msg.userId, Boolean(msg.in03404Mode));
        return;

      case 'otp_alert':
        handleOtpAlert(msg);
        return;

      case 'call_offer':
        handleIncomingCallOffer(msg);
        return;

      case 'call_answer':
        handleIncomingCallAnswer(msg);
        return;

      case 'call_ice':
        handleIncomingCallIce(msg);
        return;

      case 'call_hangup':
        handleIncomingCallHangup(msg);
        return;

      case 'call_error':
        handleIncomingCallError(msg);
        return;

      case 'error':
        if (msg.message) {
          showToast(msg.message, 'error');
        }
        return;

      default:
        return;
    }
  }

  function handleIncomingChatMessage(message, tempId) {
    if (!message || !state.currentUser) return;

    const peerId =
      message.sender_id === state.currentUser.id
        ? message.recipient_id
        : message.sender_id;

    const list = state.messagesByContact.get(peerId) || [];
    const alreadyExists = list.some((m) => m.id === message.id || (tempId && m._tempId === tempId));
    if (!alreadyExists) {
      list.push(message);
      state.messagesByContact.set(peerId, list);
    }

    if (state.activeContactId === peerId && !el.chatView.classList.contains('hidden')) {
      if (tempId) {
        const existingNode = el.messagesList.querySelector(`[data-temp-id="${CSS.escape(tempId)}"]`);
        if (existingNode) {
          existingNode.dataset.msgId = message.id;
          existingNode.dataset.messageId = message.id;
          const deleteBtn = existingNode.querySelector('.msg-delete-btn');
          if (deleteBtn) {
            deleteBtn.dataset.id = message.id;
          }
          state.renderedMessageIds.add(message.id);
          return;
        }
      }
      appendMessageElement(message);
      scrollMessagesToBottom();
    } else if (message.sender_id !== state.currentUser.id) {
      const contact = state.contacts.find((c) => c.id === peerId);
      if (contact) {
        contact.hasUnread = true;
        renderContacts();
      }
      showToast('New message received.', 'success', 2200);
    }
  }

  function handleMessageAck(ack) {
    if (!ack) return;
    if (ack.messageId) {
      state.renderedMessageIds.add(ack.messageId);
    }

    if (ack.tempId) {
      const node = el.messagesList.querySelector(`[data-temp-id="${CSS.escape(ack.tempId)}"]`);
      if (node) {
        node.dataset.msgId = ack.messageId;
        node.dataset.messageId = ack.messageId;
        const deleteBtn = node.querySelector('.msg-delete-btn');
        if (deleteBtn) {
          deleteBtn.dataset.id = ack.messageId;
        }
        const statusEl = node.querySelector('.msg-status');
        if (statusEl) {
          statusEl.textContent = ack.delivered ? 'Delivered' : 'Sent';
        }
      }

      if (state.activeContactId) {
        const list = state.messagesByContact.get(state.activeContactId) || [];
        const item = list.find((m) => m._tempId === ack.tempId);
        if (item) {
          item.id = ack.messageId;
          item._pending = false;
          item.is_delivered = ack.delivered ? 1 : 0;
        }
      }
    }
  }

  function handleIncomingMessageDeleted(msg) {
    if (!msg || !msg.messageId) return;
    removeMessageFromStateAndDom(msg.messageId, msg.conversationWith);
  }

  function handlePresenceUpdate(userId, in03404Mode) {
    const contact = state.contacts.find((c) => c.id === userId);
    if (!contact) return;

    contact.in03404Mode = in03404Mode;
    renderContacts();
    if (state.activeContactId === userId) {
      updateChatHeaderPresence();
    }
  }

  function handleOtpAlert(alert) {
    el.otpBannerText.textContent = `${alert.requesterName} (${alert.requesterId}) wants to add you. Share this code only if you consent:`;
    el.otpBannerCode.textContent = alert.otpCode;
    el.otpBanner.classList.remove('hidden');
  }

  /* ========================================================================
   * WebRTC Voice & Video Calling
   * ====================================================================== */
  function createPeerConnection(peerId) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

    const remoteStream = new MediaStream();
    state.call.remoteStream = remoteStream;
    el.remoteVideo.srcObject = remoteStream;

    pc.ontrack = (event) => {
      if (event.streams && event.streams[0]) {
        event.streams[0].getTracks().forEach((track) => {
          remoteStream.addTrack(track);
        });
      } else if (event.track) {
        remoteStream.addTrack(event.track);
      }
      el.remoteVideo.play().catch(() => {});
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendWsPayload({
          type: 'call_ice',
          to: peerId,
          candidate: event.candidate.toJSON ? event.candidate.toJSON() : event.candidate,
        });
      }
    };

    pc.onconnectionstatechange = () => {
      const connState = pc.connectionState;
      if (connState === 'connected') {
        startCallTimer();
      } else if (connState === 'failed' || connState === 'disconnected' || connState === 'closed') {
        if (state.call.active) {
          endCall(false);
          showToast('Call disconnected.', 'info');
        }
      }
    };

    return pc;
  }

  function showCallOverlay(options) {
    const isVideo = options.callType === 'video';
    el.callTypeLabel.textContent = isVideo ? 'Video Call' : 'Voice Call';
    el.callPeerName.textContent = options.peerName || options.peerId;
    el.callPeerAvatar.textContent = getInitials(options.peerName || options.peerId);
    el.callPeerAvatar.classList.toggle('hidden', isVideo && options.mode === 'active');
    el.callStatusText.textContent = options.statusText;

    el.remoteVideo.classList.toggle('audio-only', !isVideo);
    el.localVideo.classList.toggle('hidden', !isVideo);
    el.toggleCameraBtn.classList.toggle('hidden', !isVideo);

    el.incomingCallControls.classList.toggle('hidden', options.mode !== 'incoming');
    el.activeCallControls.classList.toggle('hidden', options.mode === 'incoming');

    el.toggleMicBtn.classList.remove('active-toggle');
    el.toggleCameraBtn.classList.remove('active-toggle');
    el.callOverlay.classList.remove('hidden');
  }

  function startCallTimer() {
    if (state.call.timerInterval) return;
    state.call.connectedAt = Date.now();
    el.callStatusText.textContent = '00:00';
    state.call.timerInterval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - state.call.connectedAt) / 1000);
      el.callStatusText.textContent = formatDuration(elapsed);
    }, 1000);
  }

  async function flushPendingIceCandidates() {
    const pc = state.call.pc;
    if (!pc || !pc.remoteDescription) return;

    const queued = state.call.pendingIceCandidates.slice();
    state.call.pendingIceCandidates = [];
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (_err) {
        // Ignore stale ICE candidates.
      }
    }
  }

  async function startCall(callType) {
    const contact = getActiveContact();
    if (!contact) return;

    if (state.call.active) {
      showToast('A call is already in progress.', 'error');
      return;
    }

    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      showToast('Not connected to 03404 Mode.', 'error');
      return;
    }

    if (!contact.in03404Mode) {
      showToast('Recipient is not in 03404 mode.', 'error');
      return;
    }

    state.call.active = true;
    state.call.direction = 'outgoing';
    state.call.callType = callType;
    state.call.peerId = contact.id;
    state.call.peerName = contact.fullName;
    state.call.micMuted = false;
    state.call.cameraOff = false;
    state.call.pendingIceCandidates = [];

    showCallOverlay({
      callType,
      peerId: contact.id,
      peerName: contact.fullName,
      statusText: 'Calling...',
      mode: 'active',
    });

    try {
      const localStream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: callType === 'video' ? { facingMode: 'user' } : false,
      });

      if (!state.call.active) {
        localStream.getTracks().forEach((t) => t.stop());
        return;
      }

      state.call.localStream = localStream;
      if (callType === 'video') {
        el.localVideo.srcObject = localStream;
        el.localVideo.play().catch(() => {});
      }

      const pc = createPeerConnection(contact.id);
      state.call.pc = pc;
      localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const sent = sendWsPayload({
        type: 'call_offer',
        to: contact.id,
        callType,
        sdp: offer.sdp,
      });

      if (!sent) {
        endCall(false);
        showToast('Unable to initiate call. Connection lost.', 'error');
      }
    } catch (_err) {
      endCall(false);
      showToast(
        callType === 'video'
          ? 'Camera and microphone permissions are required.'
          : 'Microphone permission is required.',
        'error'
      );
    }
  }

  function handleIncomingCallOffer(msg) {
    if (state.call.active) {
      sendWsPayload({
        type: 'call_hangup',
        to: msg.from,
        reason: 'busy',
      });
      return;
    }

    state.call.active = true;
    state.call.direction = 'incoming';
    state.call.callType = msg.callType === 'video' ? 'video' : 'voice';
    state.call.peerId = msg.from;
    state.call.peerName = msg.fromName || msg.from;
    state.call.incomingSdp = msg.sdp;
    state.call.micMuted = false;
    state.call.cameraOff = false;
    state.call.pendingIceCandidates = [];

    showCallOverlay({
      callType: state.call.callType,
      peerId: state.call.peerId,
      peerName: state.call.peerName,
      statusText: 'Incoming Call',
      mode: 'incoming',
    });
  }

  async function acceptCall() {
    if (!state.call.active || state.call.direction !== 'incoming' || !state.call.incomingSdp) {
      return;
    }

    const peerId = state.call.peerId;
    const callType = state.call.callType;

    el.incomingCallControls.classList.add('hidden');
    el.activeCallControls.classList.remove('hidden');
    el.callStatusText.textContent = 'Connecting...';
    if (callType === 'video') {
      el.callPeerAvatar.classList.add('hidden');
    }

    try {
      const localStream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: callType === 'video' ? { facingMode: 'user' } : false,
      });

      if (!state.call.active) {
        localStream.getTracks().forEach((t) => t.stop());
        return;
      }

      state.call.localStream = localStream;
      if (callType === 'video') {
        el.localVideo.srcObject = localStream;
        el.localVideo.play().catch(() => {});
      }

      const pc = createPeerConnection(peerId);
      state.call.pc = pc;
      localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));

      await pc.setRemoteDescription(
        new RTCSessionDescription({ type: 'offer', sdp: state.call.incomingSdp })
      );
      await flushPendingIceCandidates();

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      sendWsPayload({
        type: 'call_answer',
        to: peerId,
        sdp: answer.sdp,
      });

      startCallTimer();
    } catch (_err) {
      sendWsPayload({
        type: 'call_hangup',
        to: peerId,
        reason: 'media_error',
      });
      endCall(false);
      showToast('Could not access microphone/camera.', 'error');
    }
  }

  async function handleIncomingCallAnswer(msg) {
    if (!state.call.active || state.call.peerId !== msg.from || !state.call.pc) {
      return;
    }

    try {
      await state.call.pc.setRemoteDescription(
        new RTCSessionDescription({ type: 'answer', sdp: msg.sdp })
      );
      await flushPendingIceCandidates();
      startCallTimer();
    } catch (_err) {
      endCall(true);
      showToast('Call handshake failed.', 'error');
    }
  }

  async function handleIncomingCallIce(msg) {
    if (!state.call.active || state.call.peerId !== msg.from || !msg.candidate) {
      return;
    }

    if (state.call.pc && state.call.pc.remoteDescription) {
      try {
        await state.call.pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
      } catch (_err) {
        // Ignore invalid ICE candidate.
      }
    } else {
      state.call.pendingIceCandidates.push(msg.candidate);
    }
  }

  function handleIncomingCallHangup(msg) {
    if (!state.call.active || state.call.peerId !== msg.from) {
      return;
    }
    endCall(false);
    showToast(msg.reason === 'busy' ? 'Contact is on another call.' : 'Call ended.', 'info');
  }

  function handleIncomingCallError(msg) {
    endCall(false);
    const errorText =
      msg.code === 'NOT_IN_03404_MODE'
        ? 'Recipient is not in 03404 mode.'
        : msg.message || 'Call could not be completed.';
    showToast(errorText, 'error', 4200);
  }

  function declineCall() {
    if (state.call.peerId) {
      sendWsPayload({
        type: 'call_hangup',
        to: state.call.peerId,
        reason: 'declined',
      });
    }
    endCall(false);
  }

  function hangupCall() {
    endCall(true);
  }

  function toggleMic() {
    if (!state.call.localStream) return;
    state.call.micMuted = !state.call.micMuted;
    state.call.localStream.getAudioTracks().forEach((track) => {
      track.enabled = !state.call.micMuted;
    });
    el.toggleMicBtn.classList.toggle('active-toggle', state.call.micMuted);
  }

  function toggleCamera() {
    if (!state.call.localStream || state.call.callType !== 'video') return;
    state.call.cameraOff = !state.call.cameraOff;
    state.call.localStream.getVideoTracks().forEach((track) => {
      track.enabled = !state.call.cameraOff;
    });
    el.toggleCameraBtn.classList.toggle('active-toggle', state.call.cameraOff);
  }

  function endCall(sendHangup) {
    const peerId = state.call.peerId;
    if (sendHangup && peerId) {
      sendWsPayload({
        type: 'call_hangup',
        to: peerId,
        reason: 'ended',
      });
    }

    if (state.call.timerInterval) {
      clearInterval(state.call.timerInterval);
      state.call.timerInterval = null;
    }

    if (state.call.pc) {
      try {
        state.call.pc.ontrack = null;
        state.call.pc.onicecandidate = null;
        state.call.pc.onconnectionstatechange = null;
        state.call.pc.close();
      } catch (_err) {
        // Ignore peer connection close error.
      }
      state.call.pc = null;
    }

    if (state.call.localStream) {
      state.call.localStream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_err) {
          // Ignore track stop error.
        }
      });
      state.call.localStream = null;
    }

    if (state.call.remoteStream) {
      state.call.remoteStream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_err) {
          // Ignore track stop error.
        }
      });
      state.call.remoteStream = null;
    }

    if (el.localVideo) el.localVideo.srcObject = null;
    if (el.remoteVideo) el.remoteVideo.srcObject = null;
    if (el.callOverlay) el.callOverlay.classList.add('hidden');

    state.call.active = false;
    state.call.direction = null;
    state.call.peerId = null;
    state.call.peerName = '';
    state.call.incomingSdp = null;
    state.call.pendingIceCandidates = [];
    state.call.micMuted = false;
    state.call.cameraOff = false;
    state.call.connectedAt = 0;
  }

  /* ========================================================================
   * Calculator Event Binding
   * ====================================================================== */
  function bindCalculatorEvents() {
    el.calcSciToggle.addEventListener('click', () => {
      const willShow = el.calcSciRow.classList.contains('hidden');
      el.calcSciRow.classList.toggle('hidden', !willShow);
      el.calcSciToggle.classList.toggle('active', willShow);
      el.calcSciToggle.setAttribute('aria-pressed', String(willShow));
    });

    el.calcHistoryToggle.addEventListener('click', () => {
      const willOpen = !el.calcHistoryDrawer.classList.contains('open');
      el.calcHistoryDrawer.classList.toggle('open', willOpen);
      el.calcHistoryDrawer.setAttribute('aria-hidden', String(!willOpen));
      el.calcHistoryToggle.classList.toggle('active', willOpen);
      el.calcHistoryToggle.setAttribute('aria-pressed', String(willOpen));
    });

    el.calcHistoryClear.addEventListener('click', () => {
      calcHistory.length = 0;
      renderCalcHistory();
    });

    el.calcHistoryList.addEventListener('click', (event) => {
      const item = event.target.closest('.calc-history-item');
      if (!item) return;
      const resultVal = item.dataset.historyResult;
      if (resultVal) {
        currentExpr = resultVal;
        justEvaluated = false;
        updateCalculatorScreen();
        closeCalcHistoryDrawer();
      }
    });

    function handleCalcButtonClick(event) {
      const btn = event.target.closest('button[data-calc-action]');
      if (!btn) return;
      const action = btn.dataset.calcAction;
      const val = btn.dataset.calcVal || '';

      switch (action) {
        case 'input':
        case 'func':
          appendCalcToken(val);
          return;
        case 'clear':
          resetCalculatorDisplay();
          return;
        case 'backspace':
          handleCalcBackspace();
          return;
        case 'negate':
          handleCalcNegate();
          return;
        case 'square':
          handleCalcSquare();
          return;
        case 'equals':
          evaluateCalculator();
          return;
        default:
          return;
      }
    }

    el.calcSciRow.addEventListener('click', handleCalcButtonClick);
    el.calcKeypad.addEventListener('click', handleCalcButtonClick);

    document.addEventListener('keydown', (event) => {
      if (isAndroidWebView || isIn03404Mode || el.calcView.classList.contains('hidden')) {
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      const key = event.key;

      if (key >= '0' && key <= '9') {
        event.preventDefault();
        appendCalcToken(key);
        return;
      }

      switch (key) {
        case '.':
        case '(':
        case ')':
        case '+':
        case '%':
        case '^':
          event.preventDefault();
          appendCalcToken(key);
          return;
        case '-':
          event.preventDefault();
          appendCalcToken('−');
          return;
        case '*':
          event.preventDefault();
          appendCalcToken('×');
          return;
        case '/':
          event.preventDefault();
          appendCalcToken('÷');
          return;
        case 'Enter':
        case '=':
          event.preventDefault();
          evaluateCalculator();
          return;
        case 'Backspace':
          event.preventDefault();
          handleCalcBackspace();
          return;
        case 'Escape':
          event.preventDefault();
          resetCalculatorDisplay();
          return;
        default:
          return;
      }
    });
  }

  /* ========================================================================
   * Event Binding & Bootstrap
   * ====================================================================== */
  function bindEvents() {
    bindCalculatorEvents();

    el.authLockBtn.addEventListener('click', () => Bridge.lockNow());
    el.contactsLockBtn.addEventListener('click', () => Bridge.lockNow());
    el.chatLockBtn.addEventListener('click', () => Bridge.lockNow());

    el.tabLogin.addEventListener('click', () => switchAuthTab('login'));
    el.tabSignup.addEventListener('click', () => switchAuthTab('signup'));
    el.loginForm.addEventListener('submit', handleLogin);
    el.signupForm.addEventListener('submit', handleSignup);

    el.copySelfIdBtn.addEventListener('click', async () => {
      if (!state.currentUser) return;
      const ok = await copyTextToClipboard(state.currentUser.id);
      if (ok) {
        showToast('Access ID copied!', 'success', 2000);
      } else {
        showToast(state.currentUser.id, 'info', 2500);
      }
    });

    el.openAddContactBtn.addEventListener('click', openContactModal);
    el.closeContactModalBtn.addEventListener('click', closeContactModal);
    el.contactModal.addEventListener('click', (event) => {
      if (event.target === el.contactModal) {
        closeContactModal();
      }
    });
    el.contactRequestForm.addEventListener('submit', handleContactRequest);
    el.contactVerifyForm.addEventListener('submit', handleContactVerify);

    el.btnOpenSettings.addEventListener('click', openSettingsModal);
    el.btnCloseSettings.addEventListener('click', closeSettingsModal);
    el.settingsModal.addEventListener('click', (event) => {
      if (event.target === el.settingsModal) {
        closeSettingsModal();
      }
    });
    el.btnCopyId.addEventListener('click', handleCopySettingsId);
    el.btnSettingsLock.addEventListener('click', () => Bridge.lockNow());
    el.btnSettingsLogout.addEventListener('click', () => {
      closeSettingsModal();
      handleLogout(true);
    });

    el.logoutBtn.addEventListener('click', () => handleLogout(true));

    el.contactsList.addEventListener('click', (event) => {
      const row = event.target.closest('.contact-row');
      if (!row) return;
      const contactId = row.dataset.contactId;
      if (contactId) {
        openChat(contactId);
      }
    });

    el.chatBackBtn.addEventListener('click', () => {
      stopActiveRecorder(true);
      state.activeContactId = null;
      showView('contacts');
      renderContacts();
    });

    el.voiceCallBtn.addEventListener('click', () => startCall('voice'));
    el.videoCallBtn.addEventListener('click', () => startCall('video'));

    el.chatComposer.addEventListener('submit', handleSendText);
    el.messagesList.addEventListener('click', (event) => {
      const deleteBtn = event.target.closest('.msg-delete-btn');
      if (deleteBtn) {
        handleDeleteMessageClick(deleteBtn);
      }
    });

    el.attachMediaBtn.addEventListener('click', () => {
      if (!isAndroidWebView) {
        isPickingBrowserFile = true;
      }
      el.mediaInput.click();
    });
    el.mediaInput.addEventListener('change', handleFileSelected);
    el.mediaInput.addEventListener('cancel', () => {
      isPickingBrowserFile = false;
    });
    el.recordVoiceBtn.addEventListener('click', toggleVoicemailRecording);

    el.otpBannerDismiss.addEventListener('click', () => {
      el.otpBanner.classList.add('hidden');
    });

    el.acceptCallBtn.addEventListener('click', acceptCall);
    el.declineCallBtn.addEventListener('click', declineCall);
    el.hangupCallBtn.addEventListener('click', hangupCall);
    el.toggleMicBtn.addEventListener('click', toggleMic);
    el.toggleCameraBtn.addEventListener('click', toggleCamera);

    el.lightboxCloseBtn.addEventListener('click', closeLightbox);
    el.imageLightbox.addEventListener('click', (event) => {
      if (event.target === el.imageLightbox) {
        closeLightbox();
      }
    });

    if (isAndroidWebView) {
      window.addEventListener('pagehide', () => {
        forceDisconnect();
      });
    } else {
      registerBrowserStealthAutoLock();
    }
  }

  function init() {
    cacheDom();
    bindEvents();

    if (window.AndroidVault && typeof window.AndroidVault.setVaultMode === 'function') {
      window.AndroidVault.setVaultMode(false);
    }

    isIn03404Mode = false;
    resetCalculatorDisplay();
    showView('calc');
  }

  document.addEventListener('DOMContentLoaded', init);
})();
