const STORAGE_ORDERS = "cx_recent_orders_v1";
const STORAGE_REDEEMS = "cx_recent_redeems_v1";
const STORAGE_THEME = "cx_theme_v1";
const STORAGE_CHIME = "cx_chime_v1";

const THEME_ORDER = ["light", "twilight", "dark"];
const THEME_LABELS = {
  light: "晨曦",
  twilight: "暮光",
  dark: "星夜",
};

const TERMINAL_REDEEM = new Set([
  "success",
  "succeeded",
  "completed",
  "failed",
  "failure",
  "rejected",
  "cancelled",
  "canceled",
  "expired",
]);

const STATUS_LABELS = {
  delivered: "已完成交付",
  completed: "已完成",
  success: "兑换成功",
  succeeded: "兑换成功",
  valid: "卡密有效",
  checked: "预检通过",
  paid: "已支付",
  accepted: "指令已受理",
  unused: "未使用",
  pending: "正在处理中",
  submitting: "正在提交",
  awaiting_payment: "待付款核销",
  unpaid: "待付款",
  failed: "需客服协助",
  failure: "处理未通过",
  rejected: "请求被拒绝",
  invalid: "卡密无效",
  used: "已被使用",
  redeemed: "已兑换",
  expired: "超时已关闭",
  revoked: "已作废",
  uncertain: "状态确认中",
  refunded: "已退回提货码",
  cancelled: "已取消",
  canceled: "已取消",
};

const PAYMENT_METHOD_LABELS = {
  manual: "联系客服付款",
  voucher: "提货码秒发",
};

const state = {
  bootstrap: null,
  selectedCategory: "all",
  searchQuery: "",
  selectedSku: null,
  pollTimer: null,
  orderPollTimer: null,
  adminData: null,
  activeAdminSubtab: "orders",
  soundEnabled: false,
  audioCtx: null,
};

// --- Sacred Realm SVG Sigils (ChatGPT / Codex / Grok) ---

function getRealmSigilSvg(realm) {
  if (realm === "codex") {
    return `<svg viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-width="1.1">
      <circle cx="60" cy="60" r="48" stroke-opacity="0.45" stroke-dasharray="3 5" />
      <polygon points="60,12 106,60 60,108 14,60" stroke-opacity="0.85" />
      <polygon points="60,24 96,60 60,96 24,60" stroke-opacity="0.55" />
      <rect x="36" y="36" width="48" height="48" transform="rotate(0 60 60)" stroke-opacity="0.45" />
      <line x1="60" y1="12" x2="60" y2="108" stroke-opacity="0.35" />
      <line x1="14" y1="60" x2="106" y2="60" stroke-opacity="0.35" />
      <circle cx="60" cy="60" r="7" fill="currentColor" fill-opacity="0.22" />
    </svg>`;
  }
  if (realm === "grok") {
    return `<svg viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-width="1.15">
      <circle cx="60" cy="60" r="46" stroke-opacity="0.36" />
      <ellipse cx="60" cy="60" rx="52" ry="20" transform="rotate(-28 60 60)" stroke-opacity="0.85" />
      <ellipse cx="60" cy="60" rx="44" ry="14" transform="rotate(-28 60 60)" stroke-opacity="0.45" />
      <circle cx="60" cy="60" r="18" fill="currentColor" fill-opacity="0.14" stroke-opacity="0.8" />
      <line x1="22" y1="98" x2="98" y2="22" stroke-opacity="0.5" stroke-dasharray="4 4" />
      <path d="M60 36L62 42L68 44L62 46L60 52L58 46L52 44L58 42Z" fill="currentColor" fill-opacity="0.55" stroke="none" />
    </svg>`;
  }
  return `<svg viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-width="1.1">
    <circle cx="60" cy="60" r="48" stroke-opacity="0.42" />
    <circle cx="60" cy="38" r="22" stroke-opacity="0.6" />
    <circle cx="60" cy="82" r="22" stroke-opacity="0.6" />
    <circle cx="41" cy="49" r="22" stroke-opacity="0.6" />
    <circle cx="79" cy="71" r="22" stroke-opacity="0.6" />
    <circle cx="79" cy="49" r="22" stroke-opacity="0.6" />
    <circle cx="41" cy="71" r="22" stroke-opacity="0.6" />
    <path d="M60 44C61.8 55 65 58.2 76 60C65 61.8 61.8 65 60 76C58.2 65 55 61.8 44 60C55 58.2 58.2 55 60 44Z" fill="currentColor" fill-opacity="0.35" stroke="none" />
  </svg>`;
}

// --- Theme Management (Tri-Realm: 晨曦 light · 暮光 twilight · 星夜 dark) ---

function prefersReducedMotion() {
  return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function syncThemeLabel() {
  const cur = document.documentElement.getAttribute("data-theme") || "light";
  const labelEl = document.getElementById("theme-realm-label");
  if (labelEl) {
    labelEl.textContent = THEME_LABELS[cur] || "晨曦";
  }
}

function initTheme() {
  let theme = "light";
  try {
    const saved = localStorage.getItem(STORAGE_THEME);
    if (THEME_ORDER.includes(saved)) {
      theme = saved;
    } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      theme = "dark";
    }
  } catch {
    theme = "light";
  }
  document.documentElement.setAttribute("data-theme", theme);
}

function applyTheme(next) {
  document.documentElement.setAttribute("data-theme", next);
  syncThemeLabel();
  try {
    localStorage.setItem(STORAGE_THEME, next);
  } catch {
    // ignore storage quota errors
  }
}

function toggleTheme(event) {
  const root = document.documentElement;
  const cur = root.getAttribute("data-theme") || "light";
  const idx = THEME_ORDER.indexOf(cur);
  const next = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
  playCrystalChime("tap");

  if (!document.startViewTransition || prefersReducedMotion()) {
    applyTheme(next);
    return;
  }

  const btn = event?.currentTarget;
  const rect = btn?.getBoundingClientRect?.();
  const x = rect ? rect.left + rect.width / 2 : window.innerWidth - 40;
  const y = rect ? rect.top + rect.height / 2 : 30;
  const r = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  root.style.setProperty("--vt-x", `${x}px`);
  root.style.setProperty("--vt-y", `${y}px`);
  root.style.setProperty("--vt-r", `${Math.ceil(r)}px`);
  root.classList.add("theme-switching");

  const transition = document.startViewTransition(() => applyTheme(next));
  const cleanup = () => root.classList.remove("theme-switching");
  transition.finished.then(cleanup, cleanup);
}

initTheme();

// --- Optional Zero-File WebAudio Crystal Harmonics (Default Muted) ---

function initChimePreference() {
  try {
    state.soundEnabled = localStorage.getItem(STORAGE_CHIME) === "1";
  } catch {
    state.soundEnabled = false;
  }
  syncChimeButton();
}

function syncChimeButton() {
  const btn = document.getElementById("sound-toggle-btn");
  if (!btn) return;
  btn.setAttribute("aria-pressed", state.soundEnabled ? "true" : "false");
  btn.title = state.soundEnabled ? "空灵水晶微圣音：已开启（点击静音）" : "空灵水晶微圣音：当前静音（点击开启）";
}

function playCrystalChime(kind = "tap") {
  if (!state.soundEnabled) return;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  try {
    if (!state.audioCtx) {
      state.audioCtx = new AudioCtx();
    }
    const ctx = state.audioCtx;
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    const notes =
      kind === "unseal"
        ? [
            { f: 523.25, t: 0, d: 0.46, g: 0.025 },
            { f: 659.25, t: 0.055, d: 0.48, g: 0.026 },
            { f: 783.99, t: 0.11, d: 0.54, g: 0.028 },
            { f: 1046.5, t: 0.17, d: 0.62, g: 0.022 },
          ]
        : [
            { f: 659.25, t: 0, d: 0.22, g: 0.02 },
            { f: 1318.5, t: 0.015, d: 0.18, g: 0.011 },
          ];

    notes.forEach(({ f, t, d, g }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(f, now + t);
      gain.gain.setValueAtTime(0.0001, now + t);
      gain.gain.linearRampToValueAtTime(g, now + t + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + t + d);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + t);
      osc.stop(now + t + d + 0.02);
    });
  } catch {
    // ignore audio policy errors
  }
}

function toggleChime() {
  state.soundEnabled = !state.soundEnabled;
  try {
    localStorage.setItem(STORAGE_CHIME, state.soundEnabled ? "1" : "0");
  } catch {
    // ignore
  }
  syncChimeButton();
  if (state.soundEnabled) {
    playCrystalChime("unseal");
    showToast("已开启空灵水晶微圣音");
  } else {
    showToast("已恢复静音模式");
  }
}

// --- Weightless Stardust Celebration Burst ---

function spawnStardustBurst(hostEl) {
  if (!hostEl || prefersReducedMotion()) return;
  const layer = document.createElement("div");
  layer.className = "stardust-layer";
  layer.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 18; i += 1) {
    const mote = document.createElement("span");
    mote.className = "stardust-mote";
    const angle = (Math.PI * 2 * i) / 18 + (Math.random() - 0.5) * 0.25;
    const dist = 46 + Math.random() * 78;
    mote.style.setProperty("--tx", `${(Math.cos(angle) * dist).toFixed(1)}px`);
    mote.style.setProperty("--ty", `${(Math.sin(angle) * dist - 14).toFixed(1)}px`);
    mote.style.setProperty("--sz", `${(3.2 + Math.random() * 3.4).toFixed(1)}px`);
    layer.appendChild(mote);
  }
  hostEl.appendChild(layer);
  setTimeout(() => layer.remove(), 1200);
}

// --- Ethereal Ambience, Astrolabe Parallax, Holographic Tilt & Magnetic Ripples ---

function initEther() {
  document.addEventListener("visibilitychange", () => {
    document.body.classList.toggle("is-page-hidden", document.hidden);
  });

  const ether = document.getElementById("ether");
  const motesHost = document.getElementById("ether-motes");
  if (!ether || prefersReducedMotion()) return;

  if (motesHost && !motesHost.childElementCount) {
    const count = window.innerWidth < 680 ? 10 : 22;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i += 1) {
      const m = document.createElement("span");
      const d = 16 + Math.random() * 22;
      m.className = "mote";
      m.style.setProperty("--x", `${(Math.random() * 100).toFixed(2)}%`);
      m.style.setProperty("--s", `${(1.6 + Math.random() * 3.4).toFixed(2)}px`);
      m.style.setProperty("--d", `${d.toFixed(1)}s`);
      m.style.setProperty("--delay", `${(-Math.random() * d).toFixed(1)}s`);
      m.style.setProperty("--dx", `${(Math.random() * 120 - 60).toFixed(0)}px`);
      m.style.setProperty("--o", (0.35 + Math.random() * 0.55).toFixed(2));
      frag.appendChild(m);
    }
    motesHost.appendChild(frag);
  }

  const glow = document.getElementById("ether-glow");
  const finePointer = window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (!glow || !finePointer) return;

  let tx = window.innerWidth / 2;
  let ty = window.innerHeight / 3;
  let cx = tx;
  let cy = ty;
  let rafId = 0;
  const step = () => {
    cx += (tx - cx) * 0.12;
    cy += (ty - cy) * 0.12;
    glow.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0)`;
    if (Math.abs(tx - cx) > 0.4 || Math.abs(ty - cy) > 0.4) {
      rafId = requestAnimationFrame(step);
    } else {
      rafId = 0;
    }
  };
  window.addEventListener(
    "pointermove",
    e => {
      if (document.hidden) return;
      tx = e.clientX;
      ty = e.clientY;
      ether.classList.add("has-pointer");
      if (!rafId) rafId = requestAnimationFrame(step);
    },
    { passive: true },
  );
  document.documentElement.addEventListener("pointerleave", () => ether.classList.remove("has-pointer"));
}

function initAstrolabeParallax() {
  const hero = document.getElementById("hero-card");
  const astrolabe = document.getElementById("hero-astrolabe");
  const finePointer = window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (!hero || !astrolabe || !finePointer || prefersReducedMotion()) return;

  let rafId = 0;
  let nextX = 0;
  let nextY = 0;
  hero.addEventListener(
    "pointermove",
    e => {
      const rect = hero.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
      const ny = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
      nextX = nx * 16;
      nextY = ny * 14;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        astrolabe.style.setProperty("--ax", `${nextX.toFixed(1)}px`);
        astrolabe.style.setProperty("--ay", `${nextY.toFixed(1)}px`);
      });
    },
    { passive: true },
  );
  hero.addEventListener("pointerleave", () => {
    astrolabe.style.setProperty("--ax", "0px");
    astrolabe.style.setProperty("--ay", "0px");
  });
}

function initCardSheen() {
  const grid = document.getElementById("catalog-grid");
  const finePointer = window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (!grid || !finePointer || prefersReducedMotion()) return;
  let pending = null;
  let rafId = 0;
  let lastCard = null;

  const resetCard = card => {
    if (!card) return;
    card.style.setProperty("--rx", "0deg");
    card.style.setProperty("--ry", "0deg");
  };

  grid.addEventListener(
    "pointermove",
    e => {
      const card = e.target.closest?.(".sku-card");
      if (lastCard && lastCard !== card) {
        resetCard(lastCard);
      }
      lastCard = card || null;
      if (!card) return;
      pending = { card, x: e.clientX, y: e.clientY };
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (!pending) return;
        const rect = pending.card.getBoundingClientRect();
        const lx = pending.x - rect.left;
        const ly = pending.y - rect.top;
        const pxPct = Math.max(0, Math.min(1, lx / Math.max(1, rect.width)));
        const pyPct = Math.max(0, Math.min(1, ly / Math.max(1, rect.height)));
        const ry = (pxPct - 0.5) * 6.4;
        const rx = (0.5 - pyPct) * 5.6;
        pending.card.style.setProperty("--px", `${lx.toFixed(0)}px`);
        pending.card.style.setProperty("--py", `${ly.toFixed(0)}px`);
        pending.card.style.setProperty("--hx", `${(pxPct * 100).toFixed(1)}%`);
        pending.card.style.setProperty("--hy", `${(pyPct * 100).toFixed(1)}%`);
        pending.card.style.setProperty("--rx", `${rx.toFixed(2)}deg`);
        pending.card.style.setProperty("--ry", `${ry.toFixed(2)}deg`);
      });
    },
    { passive: true },
  );

  grid.addEventListener("pointerleave", () => {
    resetCard(lastCard);
    lastCard = null;
  });
}

function initMagneticAndRipples() {
  document.addEventListener("pointerdown", e => {
    const btn = e.target.closest?.(".btn:not(:disabled)");
    if (!btn || prefersReducedMotion()) return;
    const rect = btn.getBoundingClientRect();
    const ripple = document.createElement("span");
    ripple.className = "halo-ripple";
    ripple.style.left = `${(e.clientX - rect.left).toFixed(1)}px`;
    ripple.style.top = `${(e.clientY - rect.top).toFixed(1)}px`;
    btn.appendChild(ripple);
    setTimeout(() => ripple.remove(), 700);
  });

  const finePointer = window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (!finePointer || prefersReducedMotion()) return;

  let activeBtn = null;
  document.addEventListener(
    "pointermove",
    e => {
      const btn = e.target.closest?.(".btn-magnetic:not(:disabled)");
      if (activeBtn && activeBtn !== btn) {
        activeBtn.style.setProperty("--mx", "0px");
        activeBtn.style.setProperty("--my", "0px");
      }
      activeBtn = btn || null;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const dx = ((e.clientX - (rect.left + rect.width / 2)) / Math.max(1, rect.width)) * 7;
      const dy = ((e.clientY - (rect.top + rect.height / 2)) / Math.max(1, rect.height)) * 6;
      btn.style.setProperty("--mx", `${dx.toFixed(2)}px`);
      btn.style.setProperty("--my", `${dy.toFixed(2)}px`);
    },
    { passive: true },
  );
}

function updateNavIndicator() {
  const nav = document.querySelector(".nav-tabs");
  const indicator = nav?.querySelector(".nav-indicator");
  const active = nav?.querySelector(".nav-tab.active");
  if (!nav || !indicator || !active || nav.offsetParent === null) return;
  indicator.style.width = `${active.offsetWidth}px`;
  indicator.style.transform = `translateX(${active.offsetLeft}px)`;
  nav.classList.add("has-indicator");
}

function initNavIndicator() {
  const nav = document.querySelector(".nav-tabs");
  if (!nav) return;
  updateNavIndicator();
  requestAnimationFrame(() => requestAnimationFrame(() => nav.classList.remove("no-anim")));
  let resizeRaf = 0;
  window.addEventListener("resize", () => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      nav.classList.add("no-anim");
      updateNavIndicator();
      requestAnimationFrame(() => nav.classList.remove("no-anim"));
    });
  });
  if (document.fonts?.ready) {
    document.fonts.ready.then(updateNavIndicator).catch(() => {});
  }
}

function initTopbarScroll() {
  const topbar = document.querySelector(".topbar");
  if (!topbar) return;
  let ticking = false;
  const sync = () => {
    ticking = false;
    topbar.classList.toggle("is-scrolled", window.scrollY > 6);
  };
  window.addEventListener(
    "scroll",
    () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(sync);
      }
    },
    { passive: true },
  );
  sync();
}

let revealObserver = null;

function observeReveal(nodes) {
  if (!nodes.length) return;
  if (!("IntersectionObserver" in window) || prefersReducedMotion()) {
    nodes.forEach(n => n.classList.add("is-visible"));
    return;
  }
  if (!revealObserver) {
    revealObserver = new IntersectionObserver(
      entries => {
        let k = 0;
        entries.forEach(entry => {
          if (!entry.isIntersecting) return;
          const el = entry.target;
          el.style.setProperty("--d", `${Math.min(k, 10) * 55}ms`);
          k += 1;
          el.classList.add("is-visible");
          revealObserver.unobserve(el);
        });
      },
      { rootMargin: "0px 0px -4% 0px", threshold: 0.06 },
    );
  }
  nodes.forEach(n => revealObserver.observe(n));
}

// --- Formatting & Helpers ---

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(message) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add("hidden"), 3000);
}

async function copyWithFeedback(btn, text, toastMessage = "已复制到剪贴板") {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    playCrystalChime("tap");
    if (btn) {
      const prev = btn.dataset.origLabel || btn.textContent;
      btn.dataset.origLabel = prev;
      btn.textContent = "✓ 已复制";
      btn.classList.add("btn-copied");
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(() => {
        btn.textContent = prev;
        btn.classList.remove("btn-copied");
      }, 1500);
    }
    showToast(toastMessage);
  } catch {
    showToast("复制失败，请手动选中复制");
  }
}

async function apiFetch(url, options = {}) {
  const init = {
    credentials: "same-origin",
    headers: { Accept: "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}) },
    ...options,
  };
  const resp = await fetch(url, init);
  const text = await resp.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { ok: false, error: "HTTP_ERROR", message: text || `HTTP ${resp.status}` };
  }
  if (!resp.ok || data.ok === false) {
    const err = new Error(data.message || data.error || `请求失败 (${resp.status})`);
    err.status = resp.status;
    err.code = data.error || "API_ERROR";
    err.payload = data;
    throw err;
  }
  return data;
}

function formatTime(ts) {
  if (!ts) return "-";
  return new Date(Number(ts) * 1000).toLocaleString("zh-CN", { hour12: false });
}

function formatPrice(val) {
  const num = Number(val);
  return Number.isFinite(num) ? `¥${num.toFixed(2)}` : "-";
}

function renderPriceHtml(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return `<span class="price-int">-</span>`;
  const [intPart, decPart] = num.toFixed(2).split(".");
  return `<span class="price-sym">¥</span><span class="price-int">${escapeHtml(intPart)}</span><span class="price-dec">.${escapeHtml(decPart)}</span>`;
}

function translateStatus(status) {
  const raw = String(status || "").trim();
  if (!raw) return "未知状态";
  const lower = raw.toLowerCase();
  if (lower.startsWith("precheck:")) {
    const sub = lower.slice("precheck:".length);
    return `预检·${STATUS_LABELS[sub] || sub}`;
  }
  return STATUS_LABELS[lower] || raw;
}

function translatePaymentMethod(method) {
  const key = String(method || "").toLowerCase();
  return PAYMENT_METHOD_LABELS[key] || method || "-";
}

function statusBadge(status) {
  const raw = String(status || "");
  const s = raw.toLowerCase().replace(/^precheck:/, "");
  const label = translateStatus(raw);
  if (["delivered", "success", "succeeded", "completed", "valid", "paid", "accepted"].includes(s)) {
    return `<span class="badge badge-ok">${escapeHtml(label)}</span>`;
  }
  if (["pending", "submitting", "awaiting_payment", "unpaid", "checked", "unused"].includes(s)) {
    return `<span class="badge badge-warn">${escapeHtml(label)}</span>`;
  }
  if (["failed", "failure", "rejected", "invalid", "used", "redeemed", "uncertain", "refunded", "expired", "revoked"].includes(s)) {
    return `<span class="badge badge-bad">${escapeHtml(label)}</span>`;
  }
  return `<span class="badge badge-neutral">${escapeHtml(label)}</span>`;
}

function switchTab(tabName) {
  document.querySelectorAll(".nav-tab, .m-nav-item").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll(".view-panel").forEach(sec => {
    sec.classList.toggle("active", sec.id === `tab-${tabName}`);
  });
  updateNavIndicator();
  if (!window.location.hash.startsWith(`#${tabName}`)) {
    history.replaceState(null, "", `#${tabName}`);
  }
  if (tabName === "admin") {
    renderAdminSection();
  }
}

function getLocalList(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function pushLocalItem(key, item, idField) {
  const list = getLocalList(key).filter(x => x[idField] !== item[idField]);
  list.unshift(item);
  try {
    localStorage.setItem(key, JSON.stringify(list.slice(0, 12)));
  } catch {
    // ignore
  }
}

// --- SKU Smart Classification & Copywriting ---

function resolveDisplayCategory(item) {
  const name = String(item.name || "").toLowerCase();
  const cat = String(item.category || "").toLowerCase();
  if (name.includes("codex") || cat === "codex") return "codex";
  if (cat === "grok" || name.includes("grok")) return "grok";
  return "chatgpt";
}

function extractSkuTags(item) {
  const name = String(item.name || "");
  const tags = [];
  for (const region of ["菲区", "美区", "智利区", "印度区", "埃及区"]) {
    if (name.includes(region)) tags.push(region);
  }
  if (name.includes("一年") || name.includes("年")) tags.push("年度订阅");
  if (name.includes("半价")) tags.push("特惠规格");
  if (name.includes("点额度")) tags.push("算力点数");
  return tags;
}

function smartSkuDescription(item) {
  if (item.description && String(item.description).trim()) {
    return String(item.description).trim();
  }
  const name = String(item.name || "");
  if (name.includes("Codex")) return "编程智能体专用算力额度包，适合高频代码生成与自动化任务直充";
  if (name.includes("Pro 500")) return "旗舰顶配推理额度规格，满足重度科研、深度推理与高强度工作流";
  if (name.includes("Pro 200") || name.includes("Pro 100")) return "高阶专业版大容量配额，兼顾深度推理模型与高频多模态创作";
  if (name.includes("半价 Plus")) return "高性价比精选 Plus 订阅规格，支持主流多模态模型与日常创作";
  if (name.includes("GPT Plus")) return "主力热销全能会员规格，覆盖日常对话、文档分析、绘图与语音能力";
  if (name.includes("GPT Go")) return "轻量入门级高性价比订阅，适合日常轻度问答与学习辅助体验";
  if (name.includes("Grok Ultra")) return "xAI 旗舰顶配会员规格，解锁最高优先级推理配额与前沿功能";
  if (name.includes("Grok Super")) return "xAI 进阶高配订阅规格，适合高频实时信息检索与深度分析";
  if (name.includes("一年")) return "整年长效无忧订阅方案，折算单月更具性价比，免去每月续期繁琐";
  if (name.includes("Grok Premium")) return "热门美区主力订阅规格，畅享实时资讯推理与多模态对话体验";
  if (name.includes("Grok Plus")) return "轻量高性价比美区订阅，快速开启流畅智能助手体验";
  return "精选数字权益直充规格，支持提货码自动秒发与订单进度实时追踪";
}

// --- Bootstrap & Catalog ---

function applyBootstrapData(data) {
  if (!data || !data.settings) return;
  state.bootstrap = data;
  const s = data.settings;
  document.title = s.site_title || "ChenXi AI";
  document.getElementById("site-title").textContent = s.site_title || "ChenXi AI";
  document.getElementById("site-notice").textContent = s.site_notice || "";
  const rawContact = (s.support_contact || "").trim();
  document.getElementById("hero-contact").textContent =
    !rawContact || rawContact.includes("管理后台") ? "在线工单与专属客服" : rawContact;
  document.getElementById("hero-sku-count").textContent = String((data.catalog || []).length);

  const st = data.status || {};
  document.getElementById("demo-banner").classList.toggle("hidden", !st.demo_mode);

  const headerStatus = document.getElementById("header-status");
  const headerText = document.getElementById("header-status-text");
  if (st.demo_mode) {
    headerStatus.classList.add("warn");
    headerText.textContent = "演示模式";
  } else {
    headerStatus.classList.remove("warn");
    headerText.textContent = "服务在线";
  }

  renderCategoryFilters();
  renderCatalog();
}

async function loadBootstrap() {
  const data = await apiFetch("/api/bootstrap");
  applyBootstrapData(data);
  return data;
}

function hydrateInlineBootstrap() {
  const el = document.getElementById("cx-bootstrap-data");
  if (!el || !el.textContent) return false;
  try {
    const parsed = JSON.parse(el.textContent);
    if (parsed && parsed.ok) {
      applyBootstrapData(parsed);
      return true;
    }
  } catch {
    // fall back to network fetch
  }
  return false;
}

function syncSkyRealm() {
  document.documentElement.setAttribute("data-realm", state.selectedCategory || "all");
}

function renderCategoryFilters() {
  const container = document.getElementById("category-filters");
  const catalog = state.bootstrap?.catalog || [];
  const counts = { all: catalog.length, chatgpt: 0, codex: 0, grok: 0 };
  catalog.forEach(item => {
    const k = resolveDisplayCategory(item);
    counts[k] = (counts[k] || 0) + 1;
  });

  const defs = [
    { key: "all", label: "全部规格" },
    { key: "chatgpt", label: "ChatGPT 会员" },
    { key: "codex", label: "Codex 额度" },
    { key: "grok", label: "Grok 会员" },
  ].filter(d => d.key === "all" || counts[d.key] > 0);

  if (!defs.some(b => b.key === state.selectedCategory)) {
    state.selectedCategory = "all";
  }
  syncSkyRealm();

  container.innerHTML = defs
    .map(
      b =>
        `<button type="button" class="pill ${state.selectedCategory === b.key ? "active" : ""}" data-category="${escapeHtml(b.key)}">` +
        `<span>${escapeHtml(b.label)}</span><span class="pill-count">${counts[b.key] ?? 0}</span></button>`,
    )
    .join("");

  container.querySelectorAll(".pill").forEach(btn => {
    btn.addEventListener("click", () => {
      state.selectedCategory = btn.dataset.category;
      playCrystalChime("tap");
      renderCategoryFilters();
      renderCatalog();
    });
  });
}

function renderSkuCardHtml(item, idx, { isSanctuary = false } = {}) {
  const catStyleMap = {
    chatgpt: { cls: "cat-gpt", label: "ChatGPT" },
    codex: { cls: "cat-codex", label: "Codex" },
    grok: { cls: "cat-grok", label: "Grok" },
  };
  const displayCat = resolveDisplayCategory(item);
  const badgeMeta = catStyleMap[displayCat] || { cls: "", label: item.category };
  const extraTags = extractSkuTags(item);
  const desc = smartSkuDescription(item);
  const cls = [
    "sku-card",
    item.featured ? "is-featured" : "",
    isSanctuary ? "is-sanctuary" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return `
    <article class="${cls}" data-sku-realm="${escapeHtml(displayCat)}" data-reveal style="--i:${idx}">
      <span class="card-filigree" aria-hidden="true"></span>
      <div class="sku-sigil" aria-hidden="true">${getRealmSigilSvg(displayCat)}</div>
      <div>
        <div class="sku-card-top">
          <div class="sku-badges">
            ${item.featured ? `<span class="hot-tag">热门首选</span>` : ""}
            <span class="cat-badge ${badgeMeta.cls}">${escapeHtml(badgeMeta.label)}</span>
            ${extraTags.map(t => `<span class="meta-tag">${escapeHtml(t)}</span>`).join("")}
          </div>
          <span class="sku-id-tag">#${escapeHtml(item.sku_id)}</span>
        </div>
        <h3 class="sku-title">${escapeHtml(item.name)}</h3>
        <p class="sku-desc">${escapeHtml(desc)}</p>
      </div>
      <div class="sku-card-foot">
        <div class="sku-price">${renderPriceHtml(item.retail_price_cny)}</div>
        <button type="button" class="btn btn-primary btn-sm btn-magnetic" data-buy-sku="${escapeHtml(item.sku_id)}">立即选购</button>
      </div>
    </article>`;
}

function renderCatalog() {
  const grid = document.getElementById("catalog-grid");
  const items = (state.bootstrap?.catalog || []).filter(item => {
    const displayCat = resolveDisplayCategory(item);
    if (state.selectedCategory !== "all" && displayCat !== state.selectedCategory) return false;
    if (state.searchQuery) {
      const q = state.searchQuery.toLowerCase();
      return (
        String(item.name).toLowerCase().includes(q) ||
        String(item.sku_id).includes(q) ||
        String(item.description || "").toLowerCase().includes(q) ||
        displayCat.includes(q)
      );
    }
    return true;
  });

  if (items.length === 0) {
    grid.classList.remove("has-sanctuary-trio");
    grid.innerHTML = `
      <div class="card-surface" style="grid-column: 1 / -1; text-align: center; padding: 34px 20px;">
        <p class="muted" style="margin: 0 0 12px;">没有找到符合当前筛选条件的在售商品。</p>
        <button type="button" class="btn btn-outline btn-sm" id="btn-reset-filter">重置筛选条件</button>
      </div>`;
    document.getElementById("btn-reset-filter")?.addEventListener("click", () => {
      state.selectedCategory = "all";
      state.searchQuery = "";
      document.getElementById("catalog-search").value = "";
      renderCategoryFilters();
      renderCatalog();
    });
    return;
  }

  const featuredItems = items.filter(x => x.featured);
  const regularItems = items.filter(x => !x.featured);
  const useSanctuaryTrio =
    state.selectedCategory === "all" && !state.searchQuery && featuredItems.length === 3 && regularItems.length > 0;

  grid.classList.toggle("has-sanctuary-trio", useSanctuaryTrio);

  if (useSanctuaryTrio) {
    const shrineHtml = featuredItems.map((it, idx) => renderSkuCardHtml(it, idx, { isSanctuary: true })).join("");
    const dividerHtml = `<div class="constellation-divider" aria-hidden="true"><span>✧ 三垣主推圣龛 · 全境星辰规格 ✧</span></div>`;
    const restHtml = regularItems.map((it, idx) => renderSkuCardHtml(it, idx + 3, { isSanctuary: false })).join("");
    grid.innerHTML = shrineHtml + dividerHtml + restHtml;
  } else {
    grid.innerHTML = items.map((it, idx) => renderSkuCardHtml(it, idx, { isSanctuary: false })).join("");
  }

  grid.querySelectorAll("[data-buy-sku]").forEach(btn => {
    btn.addEventListener("click", () => openCheckoutModal(Number(btn.dataset.buySku)));
  });
  observeReveal(Array.from(grid.querySelectorAll(".sku-card[data-reveal]")));
}

// --- Checkout Modal, Auto-Polling & Order Tracking ---

function stopOrderPolling() {
  if (state.orderPollTimer) {
    clearTimeout(state.orderPollTimer);
    state.orderPollTimer = null;
  }
}

function openCheckoutModal(skuId) {
  const sku = (state.bootstrap?.catalog || []).find(s => s.sku_id === skuId);
  if (!sku) return;
  stopOrderPolling();
  playCrystalChime("tap");
  state.selectedSku = sku;
  const realm = resolveDisplayCategory(sku);
  const modalEl = document.getElementById("checkout-modal");
  modalEl.dataset.modalRealm = realm;
  const watermarkEl = document.getElementById("modal-sigil-watermark");
  if (watermarkEl) {
    watermarkEl.innerHTML = getRealmSigilSvg(realm);
  }

  document.getElementById("modal-sku-id").textContent = sku.sku_id;
  document.getElementById("modal-sku-name").textContent = sku.name;
  document.getElementById("modal-sku-price").textContent = formatPrice(sku.retail_price_cny);
  document.getElementById("checkout-customer-ref").value = "";
  document.getElementById("checkout-voucher-code").value = "";
  document.getElementById("checkout-result").classList.add("hidden");
  document.getElementById("checkout-form").classList.remove("hidden");
  clearTimeout(closeCheckoutModal._timer);
  modalEl.classList.remove("is-closing");
  modalEl.classList.remove("hidden");
  document.body.classList.add("modal-open");
  setTimeout(() => document.getElementById("checkout-customer-ref")?.focus({ preventScroll: true }), 60);
}

function closeCheckoutModal() {
  stopOrderPolling();
  const modalEl = document.getElementById("checkout-modal");
  document.body.classList.remove("modal-open");
  if (modalEl.classList.contains("hidden")) return;
  if (prefersReducedMotion()) {
    modalEl.classList.add("hidden");
    return;
  }
  modalEl.classList.add("is-closing");
  clearTimeout(closeCheckoutModal._timer);
  closeCheckoutModal._timer = setTimeout(() => {
    modalEl.classList.add("hidden");
    modalEl.classList.remove("is-closing");
  }, 250);
}

function buildDirectOrderLink(order) {
  return `${window.location.origin}/#orders?oid=${encodeURIComponent(order.external_order_id)}&qc=${encodeURIComponent(order.query_code)}`;
}

function extractPrimaryDeliveryValue(order) {
  for (const key of ["card", "redeem_code", "delivery", "content", "cards"]) {
    if (order[key] !== undefined && order[key] !== null && String(order[key]).trim() !== "") {
      return typeof order[key] === "string" ? order[key] : JSON.stringify(order[key]);
    }
  }
  return null;
}

function renderOrderDetailHtml(order, { isPolling = false } = {}) {
  const primaryDelivery = extractPrimaryDeliveryValue(order);
  const extraFields = ["message", "note"]
    .filter(k => order[k] !== undefined && order[k] !== null && String(order[k]).trim() !== "")
    .map(
      k =>
        `<div class="kv-row"><span>附加说明</span><span>${escapeHtml(typeof order[k] === "string" ? order[k] : JSON.stringify(order[k]))}</span></div>`,
    )
    .join("");

  return `
    ${
      isPolling
        ? `<div class="poll-banner"><span class="spinner" aria-hidden="true"></span><span>提货码已核销成功，正在为您自动提取发货内容…</span></div>`
        : ""
    }
    ${
      primaryDelivery
        ? `<div class="delivery-highlight">
            <div class="delivery-highlight-head">
              <span>✦ 鎏金圣契 · 已完成发货交付</span>
              <button type="button" class="btn btn-primary btn-xs" data-copy-delivery="${escapeHtml(primaryDelivery)}">一键复制发货内容</button>
            </div>
            <div class="delivery-code">${escapeHtml(primaryDelivery)}</div>
          </div>`
        : ""
    }
    <div class="kv-list">
      <div class="kv-row"><span>订单编号</span><span class="mono"><strong>${escapeHtml(order.external_order_id)}</strong></span></div>
      <div class="kv-row"><span>安全查询码</span><span class="mono"><strong>${escapeHtml(order.query_code)}</strong></span></div>
      <div class="kv-row"><span>选购规格</span><span>${escapeHtml(order.sku_name)} (#${escapeHtml(order.sku_id)})</span></div>
      <div class="kv-row"><span>订单金额</span><span class="mono">${formatPrice(order.sell_price_cny)}</span></div>
      <div class="kv-row"><span>支付方式 / 状态</span><span>${escapeHtml(translatePaymentMethod(order.payment_method))} · ${statusBadge(order.payment_status)}</span></div>
      <div class="kv-row"><span>当前进度</span><span>${statusBadge(order.fulfillment_status)}</span></div>
      ${order.customer_ref ? `<div class="kv-row"><span>客户备注</span><span>${escapeHtml(order.customer_ref)}</span></div>` : ""}
      ${extraFields}
      <div class="kv-row"><span>下单时间</span><span class="mono">${formatTime(order.created_at)}</span></div>
      ${order.delivered_at ? `<div class="kv-row"><span>交付时间</span><span class="mono">${formatTime(order.delivered_at)}</span></div>` : ""}
    </div>
    ${
      order.payment_instructions
        ? `<div class="payment-guide-box">
            <div style="font-weight:600;margin-bottom:4px;">待付款办理指引</div>
            <div class="muted">${escapeHtml(order.payment_instructions)}</div>
            ${
              order.support_contact
                ? `<div style="margin-top:8px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <span class="muted">客服联系：<strong>${escapeHtml(order.support_contact)}</strong></span>
                    <button type="button" class="btn btn-outline btn-xs" data-copy-text="${escapeHtml(order.support_contact)}">复制客服联系方式</button>
                  </div>`
                : ""
            }
          </div>`
        : ""
    }
    ${order.error_message ? `<p class="muted" style="margin:10px 0 0;"><strong>状态提示：</strong>${escapeHtml(order.error_message)}</p>` : ""}
  `;
}

function bindOrderCardButtons(container) {
  container.querySelectorAll("[data-copy-delivery]").forEach(btn => {
    btn.addEventListener("click", () => copyWithFeedback(btn, btn.dataset.copyDelivery, "已复制发货内容"));
  });
  container.querySelectorAll("[data-copy-text]").forEach(btn => {
    btn.addEventListener("click", () => copyWithFeedback(btn, btn.dataset.copyText, "已复制客服联系方式"));
  });
}

function renderCheckoutModalOrder(order, { isPolling = false } = {}) {
  const box = document.getElementById("checkout-result");
  box.innerHTML = `
    <div class="inline-head" style="margin-bottom:8px;">
      <h4>${order.fulfillment_status === "delivered" ? "圣契已降临 · 完成交付" : "订单已缔结"}</h4>
      ${statusBadge(order.fulfillment_status)}
    </div>
    ${renderOrderDetailHtml(order, { isPolling })}
    <div class="btn-row" style="margin-top:14px;">
      <button type="button" class="btn btn-outline btn-sm" id="copy-order-cred">复制单号与查询码</button>
      <button type="button" class="btn btn-outline btn-sm" id="copy-order-link">复制免填查单链接</button>
      <button type="button" class="btn btn-primary btn-sm" id="goto-order-lookup">前往查单页跟进</button>
    </div>`;
  box.classList.remove("hidden");
  bindOrderCardButtons(box);

  if (order.fulfillment_status === "delivered") {
    playCrystalChime("unseal");
    spawnStardustBurst(box);
  }

  document.getElementById("copy-order-cred")?.addEventListener("click", e => {
    copyWithFeedback(e.currentTarget, `订单号: ${order.external_order_id}\n查询码: ${order.query_code}`, "已复制订单号和查询码");
  });
  document.getElementById("copy-order-link")?.addEventListener("click", e => {
    copyWithFeedback(e.currentTarget, buildDirectOrderLink(order), "已复制专属免填查单链接");
  });
  document.getElementById("goto-order-lookup")?.addEventListener("click", () => {
    closeCheckoutModal();
    document.getElementById("lookup-order-id").value = order.external_order_id;
    document.getElementById("lookup-query-code").value = order.query_code;
    switchTab("orders");
    performOrderLookup(true);
  });
}

async function autoPollVoucherOrder(order, attempt = 0) {
  if (attempt >= 8) {
    renderCheckoutModalOrder(order, { isPolling: false });
    return;
  }
  state.orderPollTimer = setTimeout(async () => {
    try {
      const res = await apiFetch(
        `/api/shop/orders/${encodeURIComponent(order.external_order_id)}?query_code=${encodeURIComponent(order.query_code)}&refresh=true`,
      );
      const latest = res.order;
      saveLocalOrderRecord(latest);
      if (latest.fulfillment_status === "pending" || latest.fulfillment_status === "submitting") {
        renderCheckoutModalOrder(latest, { isPolling: true });
        autoPollVoucherOrder(latest, attempt + 1);
      } else {
        renderCheckoutModalOrder(latest, { isPolling: false });
        if (latest.fulfillment_status === "delivered") {
          showToast("发货已完成，请及时复制保存");
        }
      }
    } catch {
      renderCheckoutModalOrder(order, { isPolling: false });
    }
  }, 2500);
}

function saveLocalOrderRecord(order) {
  pushLocalItem(
    STORAGE_ORDERS,
    {
      external_order_id: order.external_order_id,
      query_code: order.query_code,
      sku_name: order.sku_name,
      fulfillment_status: order.fulfillment_status,
      created_at: order.created_at,
    },
    "external_order_id",
  );
  renderLocalOrderHistory();
}

async function handleCheckoutSubmit(event) {
  event.preventDefault();
  if (!state.selectedSku) return;
  const submitBtn = document.getElementById("checkout-submit-btn");
  submitBtn.disabled = true;
  submitBtn.textContent = "正在创建订单…";
  try {
    const res = await apiFetch("/api/shop/orders", {
      method: "POST",
      body: JSON.stringify({
        sku_id: state.selectedSku.sku_id,
        customer_ref: document.getElementById("checkout-customer-ref").value.trim() || null,
        voucher_code: document.getElementById("checkout-voucher-code").value.trim() || null,
      }),
    });
    const order = res.order;
    saveLocalOrderRecord(order);
    document.getElementById("checkout-form").classList.add("hidden");

    const needsAutoPoll =
      order.payment_status === "paid" && (order.fulfillment_status === "pending" || order.fulfillment_status === "submitting");
    renderCheckoutModalOrder(order, { isPolling: needsAutoPoll });
    if (needsAutoPoll) {
      autoPollVoucherOrder(order, 0);
    }
  } catch (err) {
    showToast(err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "立即提交订单";
  }
}

async function performOrderLookup(refresh = false) {
  const orderId = document.getElementById("lookup-order-id").value.trim();
  const queryCode = document.getElementById("lookup-query-code").value.trim();
  if (!orderId || !queryCode) {
    showToast("请填写订单编号与安全查询码");
    return;
  }
  const box = document.getElementById("order-lookup-result");
  const refreshBtn = document.getElementById("btn-refresh-order");
  if (refresh && refreshBtn) refreshBtn.disabled = true;
  try {
    const res = await apiFetch(
      `/api/shop/orders/${encodeURIComponent(orderId)}?query_code=${encodeURIComponent(queryCode)}&refresh=${refresh ? "true" : "false"}`,
    );
    const order = res.order;
    box.innerHTML = `
      ${renderOrderDetailHtml(order)}
      <div class="btn-row" style="margin-top:12px;">
        <button type="button" class="btn btn-outline btn-xs" id="lookup-copy-cred">复制单号与查询码</button>
        <button type="button" class="btn btn-outline btn-xs" id="lookup-copy-link">复制免填查单链接</button>
      </div>`;
    box.classList.remove("hidden");
    bindOrderCardButtons(box);
    if (order.fulfillment_status === "delivered") {
      spawnStardustBurst(box);
    }
    document.getElementById("lookup-copy-cred")?.addEventListener("click", e => {
      copyWithFeedback(e.currentTarget, `订单号: ${order.external_order_id}\n查询码: ${order.query_code}`, "已复制单号与查询码");
    });
    document.getElementById("lookup-copy-link")?.addEventListener("click", e => {
      copyWithFeedback(e.currentTarget, buildDirectOrderLink(order), "已复制专属免填查单链接");
    });
    saveLocalOrderRecord(order);
    if (refresh) showToast("已同步最新订单状态");
  } catch (err) {
    box.innerHTML = `<p class="muted" style="margin:0;">${escapeHtml(err.message)}</p>`;
    box.classList.remove("hidden");
  } finally {
    if (refresh && refreshBtn) refreshBtn.disabled = false;
  }
}

function renderLocalOrderHistory() {
  const container = document.getElementById("local-order-history");
  const list = getLocalList(STORAGE_ORDERS);
  if (list.length === 0) {
    container.innerHTML = `<p class="muted">暂无本机下单记录</p>`;
    return;
  }
  container.innerHTML = list
    .map(
      item => `
      <button type="button" class="history-item" data-pick-order="${escapeHtml(item.external_order_id)}" data-pick-code="${escapeHtml(item.query_code)}">
        <div>
          <strong class="mono">${escapeHtml(item.external_order_id)}</strong>
          <div class="muted">${escapeHtml(item.sku_name)}</div>
        </div>
        ${statusBadge(item.fulfillment_status)}
      </button>`,
    )
    .join("");
  container.querySelectorAll("[data-pick-order]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.getElementById("lookup-order-id").value = btn.dataset.pickOrder;
      document.getElementById("lookup-query-code").value = btn.dataset.pickCode;
      performOrderLookup(true);
    });
  });
}

// --- Redeem Center (Star-Key Altar & Sacred Scroll Receipt) ---

function updateAltarCharge() {
  const box = document.getElementById("redeem-result-box");
  if (!box || !box.classList.contains("altar-idle")) return;
  const val = (document.getElementById("redeem-card-input")?.value || "").trim();
  const ratio = Math.min(1, val.length / 12);
  box.style.setProperty("--charge", ratio.toFixed(2));
  box.classList.toggle("is-charged", val.length >= 4);
  const whisper = document.getElementById("altar-whisper");
  if (whisper) {
    whisper.textContent =
      val.length >= 4
        ? `星钥已感应（${val.length} 位星轨就绪）· 请选择预检或启封`
        : "星坛静候 · 置入卡密即刻感应";
  }
}

function setStepper(stepNum, isDone = false) {
  document.querySelectorAll("#redeem-stepper .step-item").forEach(el => {
    const n = Number(el.dataset.step);
    el.classList.toggle("active", !isDone && n === stepNum);
    el.classList.toggle("done", isDone ? n <= stepNum : n < stepNum);
  });
}

function parseJsonOrNull(rawText, label) {
  const clean = rawText.trim();
  if (!clean) return null;
  let parsed;
  try {
    parsed = JSON.parse(clean);
  } catch {
    throw new Error(`${label} 不是合法的 JSON 格式`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} 必须是 JSON 对象（例如 {"email": "a@b.com"}）`);
  }
  return parsed;
}

function buildRedeemExtra() {
  const emailVal = (document.getElementById("redeem-email-input")?.value || "").trim();
  const rawJson = (document.getElementById("redeem-extra-input")?.value || "").trim();
  const parsed = parseJsonOrNull(rawJson, "附加参数");
  if (!emailVal && !parsed) return null;
  return {
    ...(emailVal ? { email: emailVal } : {}),
    ...(parsed || {}),
  };
}

function describeRedeemConclusion(stateText, data) {
  if (data && typeof data.message === "string" && data.message.trim()) {
    return data.message.trim();
  }
  const s = String(stateText || "").toLowerCase();
  if (s === "valid" || s === "checked") return "该卡密核验有效，当前处于可兑换状态，您可以直接提交激活。";
  if (s === "pending") return "兑换请求已受理，系统正在自动核销并配置权益，请保持页面开启等待完成。";
  if (["success", "succeeded", "completed"].includes(s)) return "恭喜！该卡密已完成核销激活，相应权益已生效。";
  if (s === "accepted") return "补充指令已成功提交，系统正在继续完成后续激活步骤。";
  if (["used", "redeemed"].includes(s)) return "该卡密此前已被使用过，无法重复兑换。";
  if (s === "invalid") return "卡密格式有误或不存在，请仔细核对卡密字符是否完整。";
  if (s === "expired") return "该卡密已超过有效期，请联系售卡客服协助处理。";
  if (["failed", "failure", "rejected"].includes(s)) return "本次兑换未能通过，请检查附加参数或联系客服协助。";
  return "已收到服务端核验回执。";
}

function renderRedeemResult(title, data, { isPolling = false } = {}) {
  const box = document.getElementById("redeem-result-box");
  const stateText = data.status || data.state || (data.error ? "failed" : "checked");
  const lowerState = String(stateText).toLowerCase();
  const summary = describeRedeemConclusion(stateText, data);
  const resultContent =
    data.result && typeof data.result === "string"
      ? data.result
      : data.data && typeof data.data === "string"
        ? data.data
        : null;

  box.className = "result-card";
  box.innerHTML = `
    <div class="inline-head" style="margin-bottom:8px;">
      <strong>${escapeHtml(title)}</strong>
      ${statusBadge(stateText)}
    </div>
    ${
      isPolling
        ? `<div class="poll-banner"><span class="spinner" aria-hidden="true"></span><span>正在自动跟进核销进度，每 2 秒刷新一次…</span></div>`
        : ""
    }
    <div class="receipt-summary">${escapeHtml(summary)}</div>
    ${
      resultContent
        ? `<div class="delivery-highlight">
            <div class="delivery-highlight-head">
              <span>✦ 鎏金圣契 · 兑换结果凭证</span>
              <button type="button" class="btn btn-primary btn-xs" id="btn-copy-redeem-res">复制结果</button>
            </div>
            <div class="delivery-code">${escapeHtml(resultContent)}</div>
          </div>`
        : ""
    }
    ${
      data.token
        ? `<div class="kv-row" style="margin-top:8px;">
            <span>任务编号</span>
            <span class="mono" style="display:inline-flex;align-items:center;gap:8px;">
              ${escapeHtml(data.token)}
              <button type="button" class="btn btn-outline btn-xs" id="btn-copy-redeem-tok">复制</button>
            </span>
          </div>`
        : ""
    }
    <details class="raw-json-toggle">
      <summary>查看技术回执明细</summary>
      <pre class="json-box">${escapeHtml(JSON.stringify(data, null, 2))}</pre>
    </details>
  `;

  if (["valid", "checked", "success", "succeeded", "completed"].includes(lowerState)) {
    playCrystalChime("unseal");
    spawnStardustBurst(box);
  }

  if (resultContent) {
    document.getElementById("btn-copy-redeem-res")?.addEventListener("click", e => {
      copyWithFeedback(e.currentTarget, resultContent, "已复制兑换结果");
    });
  }
  if (data.token) {
    document.getElementById("action-token-input").value = data.token;
    document.getElementById("redeem-action-box").classList.remove("hidden");
    document.getElementById("btn-copy-redeem-tok")?.addEventListener("click", e => {
      copyWithFeedback(e.currentTarget, data.token, "已复制任务编号");
    });
  }
}

function stopRedeemPolling() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
  document.getElementById("btn-stop-poll").classList.add("hidden");
}

function renderLocalRedeemHistory() {
  const container = document.getElementById("local-redeem-history");
  const list = getLocalList(STORAGE_REDEEMS);
  if (list.length === 0) {
    container.innerHTML = `<p class="muted">暂无本机兑换记录</p>`;
    return;
  }
  container.innerHTML = list
    .map(
      item => `
      <div class="history-item" style="cursor:default">
        <div>
          <strong class="mono">${escapeHtml(item.card_masked)}</strong>
          <div class="muted">${formatTime(item.ts)}</div>
        </div>
        ${statusBadge(item.status)}
      </div>`,
    )
    .join("");
}

function maskCardLocal(card) {
  const c = card.trim();
  if (c.length <= 6) return `${c.slice(0, 1)}****${c.slice(-1)}`;
  return `${c.slice(0, 4)}****${c.slice(-4)}`;
}

async function runRedeemPrecheckOnly() {
  stopRedeemPolling();
  const card = document.getElementById("redeem-card-input").value.trim();
  if (!card) return showToast("请输入卡密");
  let extra = null;
  try {
    extra = buildRedeemExtra();
  } catch (err) {
    return showToast(err.message);
  }
  setStepper(1);
  try {
    const res = await apiFetch("/api/redeem/precheck", {
      method: "POST",
      body: JSON.stringify({ card, extra }),
    });
    renderRedeemResult("卡密预检结论", res);
    setStepper(1, true);
  } catch (err) {
    renderRedeemResult("预检未通过", err.payload || { error: err.code, message: err.message });
    showToast(err.message);
  }
}

async function runCardStatusCheck() {
  stopRedeemPolling();
  const card = document.getElementById("redeem-card-input").value.trim();
  if (!card) return showToast("请输入卡密");
  let extra = null;
  try {
    extra = buildRedeemExtra();
  } catch (err) {
    return showToast(err.message);
  }
  try {
    const res = await apiFetch("/api/redeem/card-status", {
      method: "POST",
      body: JSON.stringify({ card, extra }),
    });
    renderRedeemResult("卡密状态查询结果", res);
  } catch (err) {
    renderRedeemResult("状态查询失败", err.payload || { error: err.code, message: err.message });
    showToast(err.message);
  }
}

async function runRedeemFullFlow(event) {
  event.preventDefault();
  stopRedeemPolling();
  const card = document.getElementById("redeem-card-input").value.trim();
  if (!card) return showToast("请输入卡密");
  let extra = null;
  try {
    extra = buildRedeemExtra();
  } catch (err) {
    return showToast(err.message);
  }

  const runBtn = document.getElementById("btn-redeem-run");
  runBtn.disabled = true;
  try {
    setStepper(1);
    const pre = await apiFetch("/api/redeem/precheck", {
      method: "POST",
      body: JSON.stringify({ card, extra }),
    });
    renderRedeemResult("步骤 Ⅰ：预检结果", pre);
    const preState = String(pre.status || pre.state || "").toLowerCase();
    if (["invalid", "used", "redeemed", "expired", "disabled", "blocked", "error", "failed", "rejected"].includes(preState)) {
      showToast(`卡密当前不可兑换（${translateStatus(preState)}）`);
      return;
    }

    setStepper(2);
    const sub = await apiFetch("/api/redeem/submit", {
      method: "POST",
      body: JSON.stringify({ card, extra }),
    });
    pushLocalItem(
      STORAGE_REDEEMS,
      { id: sub.token || card, card_masked: maskCardLocal(card), status: sub.status || "pending", ts: Math.floor(Date.now() / 1000) },
      "id",
    );
    renderLocalRedeemHistory();

    const subState = String(sub.status || sub.state || "").toLowerCase();
    if (TERMINAL_REDEEM.has(subState) || !sub.token) {
      renderRedeemResult("圣契已启封 · 兑换完成", sub, { isPolling: false });
      setStepper(3, true);
      return;
    }

    renderRedeemResult("步骤 Ⅱ：已提交兑换", sub, { isPolling: true });
    setStepper(3);
    pollRedeemStatus(sub.token, card, 0);
  } catch (err) {
    renderRedeemResult("兑换流程中断", err.payload || { error: err.code, message: err.message });
    showToast(err.message);
  } finally {
    runBtn.disabled = false;
  }
}

async function pollRedeemStatus(token, card, attempt) {
  const stopBtn = document.getElementById("btn-stop-poll");
  stopBtn.classList.remove("hidden");
  try {
    const res = await apiFetch("/api/redeem/status", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
    const st = String(res.status || res.state || "").toLowerCase();
    const isTerminal = TERMINAL_REDEEM.has(st);
    renderRedeemResult(isTerminal ? "步骤 Ⅲ：兑换最终结果" : `步骤 Ⅲ：核销进度跟进（第 ${attempt + 1} 次）`, res, {
      isPolling: !isTerminal,
    });
    pushLocalItem(
      STORAGE_REDEEMS,
      { id: token, card_masked: maskCardLocal(card), status: st || "pending", ts: Math.floor(Date.now() / 1000) },
      "id",
    );
    renderLocalRedeemHistory();

    if (isTerminal) {
      setStepper(3, true);
      stopRedeemPolling();
      showToast(`兑换结束：${translateStatus(st)}`);
      return;
    }
    if (attempt + 1 >= 30) {
      stopRedeemPolling();
      renderRedeemResult("已暂停自动轮询", res, { isPolling: false });
      showToast("已达自动刷新上限，可稍后再次查询");
      return;
    }
    state.pollTimer = setTimeout(() => pollRedeemStatus(token, card, attempt + 1), 2000);
  } catch (err) {
    stopRedeemPolling();
    showToast(err.message);
  }
}

async function handleSendAction() {
  const op = document.getElementById("action-op-input").value.trim();
  const token = document.getElementById("action-token-input").value.trim();
  if (!op || !token) return showToast("请填写操作指令 op");
  let extra = null;
  try {
    extra = parseJsonOrNull(document.getElementById("action-extra-input").value, "补充参数");
  } catch (err) {
    return showToast(err.message);
  }
  try {
    const res = await apiFetch("/api/redeem/action", {
      method: "POST",
      body: JSON.stringify({ op, payload: { ...(extra || {}), token } }),
    });
    renderRedeemResult(`已提交补充指令：${op}`, res);
    showToast("补充操作提交成功");
  } catch (err) {
    showToast(err.message);
  }
}

// --- Admin Auth Gate (Console UI loaded only after auth) ---

function loadAdminPanelScript() {
  if (window.__CX_ADMIN_PANEL__) {
    return Promise.resolve(window.__CX_ADMIN_PANEL__);
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `/api/admin/panel.js?t=${Date.now()}`;
    script.onload = () => {
      if (window.__CX_ADMIN_PANEL__) {
        resolve(window.__CX_ADMIN_PANEL__);
      } else {
        reject(new Error("管理面板加载失败"));
      }
    };
    script.onerror = () => reject(new Error("管理面板鉴权或加载失败"));
    document.body.appendChild(script);
  });
}

async function renderAdminSection() {
  if (!state.bootstrap) await loadBootstrap();
  const { admin_configured, admin_logged_in } = state.bootstrap.status;
  const authCard = document.getElementById("admin-auth-card");
  const consoleEl = document.getElementById("admin-console");

  if (!admin_logged_in) {
    consoleEl.classList.add("hidden");
    consoleEl.innerHTML = "";
    consoleEl.dataset.mounted = "";
    authCard.classList.remove("hidden");
    if (!admin_configured) {
      document.getElementById("admin-auth-title").textContent = "首次启用：设置管理员密码";
      document.getElementById("admin-auth-desc").textContent = "当前尚未配置管理员密码，请立即设置一个至少 6 位的密码以保护后台。";
      document.getElementById("admin-pass-label").textContent = "设置新管理员密码";
      document.getElementById("admin-auth-submit").textContent = "初始化并进入后台";
    } else {
      document.getElementById("admin-auth-title").textContent = "管理员登录";
      document.getElementById("admin-auth-desc").textContent = "输入管理员密码进入后台管理中心。";
      document.getElementById("admin-pass-label").textContent = "管理员密码";
      document.getElementById("admin-auth-submit").textContent = "登录后台";
    }
    return;
  }

  authCard.classList.add("hidden");
  consoleEl.classList.remove("hidden");
  try {
    const panel = await loadAdminPanelScript();
    await panel.mount();
  } catch (err) {
    showToast(err.message);
  }
}

async function handleAdminAuthSubmit(event) {
  event.preventDefault();
  const password = document.getElementById("admin-password-input").value;
  const endpoint = state.bootstrap?.status?.admin_configured ? "/api/admin/login" : "/api/admin/setup";
  try {
    await apiFetch(endpoint, { method: "POST", body: JSON.stringify({ password }) });
    document.getElementById("admin-password-input").value = "";
    await loadBootstrap();
    await renderAdminSection();
    showToast("已进入管理后台");
  } catch (err) {
    showToast(err.message);
  }
}

window.__CX_APP__ = {
  state,
  apiFetch,
  escapeHtml,
  showToast,
  copyWithFeedback,
  formatTime,
  formatPrice,
  translateStatus,
  translatePaymentMethod,
  statusBadge,
  loadBootstrap,
  renderAdminSection,
};

// --- URL Hash & Direct Order Link Routing ---

function handleInitialRoute() {
  const rawHash = window.location.hash.replace(/^#/, "");
  if (!rawHash) return;
  const [tabPart, queryPart] = rawHash.split("?", 2);
  if (tabPart === "orders" && queryPart) {
    const params = new URLSearchParams(queryPart);
    const oid = (params.get("oid") || "").trim();
    const qc = (params.get("qc") || "").trim();
    switchTab("orders");
    history.replaceState(null, "", "#orders");
    if (oid && qc) {
      document.getElementById("lookup-order-id").value = oid;
      document.getElementById("lookup-query-code").value = qc;
      performOrderLookup(true);
    }
    return;
  }
  if (["shop", "redeem", "orders", "admin"].includes(tabPart)) {
    switchTab(tabPart);
  }
}

// --- Event Wiring ---

function init() {
  syncThemeLabel();
  initChimePreference();

  document.querySelectorAll(".nav-tab, .m-nav-item").forEach(btn => {
    btn.addEventListener("click", () => {
      playCrystalChime("tap");
      switchTab(btn.dataset.tab);
    });
  });
  document.querySelector(".brand")?.addEventListener("click", e => {
    e.preventDefault();
    playCrystalChime("tap");
    switchTab("shop");
  });
  document.querySelectorAll("[data-jump]").forEach(btn => {
    btn.addEventListener("click", () => {
      playCrystalChime("tap");
      switchTab(btn.dataset.jump);
    });
  });
  document.getElementById("theme-toggle-btn")?.addEventListener("click", toggleTheme);
  document.getElementById("sound-toggle-btn")?.addEventListener("click", toggleChime);

  document.getElementById("jump-catalog-btn")?.addEventListener("click", () => {
    playCrystalChime("tap");
    document.getElementById("catalog-anchor")?.scrollIntoView({ behavior: "smooth" });
  });

  document.getElementById("catalog-search")?.addEventListener("input", e => {
    state.searchQuery = e.target.value.trim();
    renderCatalog();
  });

  document.getElementById("redeem-card-input")?.addEventListener("input", updateAltarCharge);

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !document.getElementById("checkout-modal").classList.contains("hidden")) {
      closeCheckoutModal();
      return;
    }
    if (
      e.key === "/" &&
      !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName || "") &&
      document.getElementById("tab-shop")?.classList.contains("active")
    ) {
      e.preventDefault();
      document.getElementById("catalog-search")?.focus();
    }
  });

  document.getElementById("modal-close-btn")?.addEventListener("click", closeCheckoutModal);
  document.getElementById("checkout-modal")?.addEventListener("click", e => {
    if (e.target.id === "checkout-modal") closeCheckoutModal();
  });
  document.getElementById("checkout-form")?.addEventListener("submit", handleCheckoutSubmit);

  document.getElementById("order-lookup-form")?.addEventListener("submit", e => {
    e.preventDefault();
    performOrderLookup(false);
  });
  document.getElementById("btn-refresh-order")?.addEventListener("click", () => performOrderLookup(true));
  document.getElementById("btn-clear-local-orders")?.addEventListener("click", () => {
    localStorage.removeItem(STORAGE_ORDERS);
    renderLocalOrderHistory();
  });

  document.getElementById("btn-precheck")?.addEventListener("click", runRedeemPrecheckOnly);
  document.getElementById("btn-card-status")?.addEventListener("click", runCardStatusCheck);
  document.getElementById("redeem-form")?.addEventListener("submit", runRedeemFullFlow);
  document.getElementById("btn-stop-poll")?.addEventListener("click", stopRedeemPolling);
  document.getElementById("btn-send-action")?.addEventListener("click", handleSendAction);
  document.getElementById("btn-clear-local-redeems")?.addEventListener("click", () => {
    localStorage.removeItem(STORAGE_REDEEMS);
    renderLocalRedeemHistory();
  });

  document.getElementById("admin-auth-form")?.addEventListener("submit", handleAdminAuthSubmit);

  initEther();
  initAstrolabeParallax();
  initCardSheen();
  initMagneticAndRipples();
  initTopbarScroll();

  renderLocalOrderHistory();
  renderLocalRedeemHistory();

  const hydrated = hydrateInlineBootstrap();
  if (hydrated) {
    handleInitialRoute();
    initNavIndicator();
  } else {
    initNavIndicator();
    loadBootstrap()
      .then(() => handleInitialRoute())
      .catch(err => showToast(`初始化失败: ${err.message}`));
  }
}

init();
