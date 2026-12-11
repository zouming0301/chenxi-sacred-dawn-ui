(function () {
  const cx = window.__CX_APP__;
  if (!cx) return;
  const {
    state,
    apiFetch,
    escapeHtml,
    showToast,
    copyWithFeedback,
    formatTime,
    formatPrice,
    translatePaymentMethod,
    statusBadge,
    loadBootstrap,
    renderAdminSection,
  } = cx;

  const adminFilterState = {
    orderFilter: "all",
    orderSearch: "",
    voucherFilter: "all",
  };

  function ensureShell(consoleEl) {
    if (consoleEl.dataset.mounted === "1") return;
    consoleEl.innerHTML = `
      <div class="admin-top-bar card-surface">
        <div class="admin-env-pills" id="admin-env-pills"></div>
        <div class="btn-row">
          <button type="button" class="btn btn-outline btn-sm" id="btn-admin-backup">下载数据库热备</button>
          <button type="button" class="btn btn-outline btn-sm" id="btn-admin-refresh">刷新数据</button>
          <button type="button" class="btn btn-outline btn-sm" id="btn-admin-logout">退出登录</button>
        </div>
      </div>

      <div class="stats-grid" id="admin-stats-grid"></div>

      <div class="subtabs" id="admin-subtabs">
        <button type="button" class="pill active" data-subtab="orders">订单与核销发货</button>
        <button type="button" class="pill" data-subtab="skus">商品定价与毛利</button>
        <button type="button" class="pill" data-subtab="vouchers">提货码生成管理</button>
        <button type="button" class="pill" data-subtab="settings">兑换日志与站点设置</button>
      </div>

      <div id="admin-sub-orders" class="card-surface admin-subpanel active"></div>
      <div id="admin-sub-skus" class="card-surface admin-subpanel"></div>
      <div id="admin-sub-vouchers" class="card-surface admin-subpanel"></div>
      <div id="admin-sub-settings" class="card-surface admin-subpanel"></div>
    `;
    consoleEl.dataset.mounted = "1";

    document.getElementById("btn-admin-backup").addEventListener("click", () => {
      window.location.href = "/api/admin/backup";
    });
    document.getElementById("btn-admin-refresh").addEventListener("click", refreshAdminDashboard);
    document.getElementById("btn-admin-logout").addEventListener("click", async () => {
      await apiFetch("/api/admin/logout", { method: "POST" });
      state.adminData = null;
      consoleEl.innerHTML = "";
      consoleEl.dataset.mounted = "";
      await loadBootstrap();
      await renderAdminSection();
    });
    document.querySelectorAll("#admin-subtabs .pill").forEach(btn => {
      btn.addEventListener("click", () => switchAdminSubtab(btn.dataset.subtab));
    });
  }

  async function refreshAdminDashboard() {
    const consoleEl = document.getElementById("admin-console");
    ensureShell(consoleEl);
    try {
      const data = await apiFetch("/api/admin/dashboard");
      state.adminData = data;
      renderAdminDashboardUI();
    } catch (err) {
      if (err.status === 401) {
        state.adminData = null;
        consoleEl.innerHTML = "";
        consoleEl.dataset.mounted = "";
        await loadBootstrap();
        await renderAdminSection();
      } else {
        showToast(err.message);
      }
    }
  }

  function renderAdminDashboardUI() {
    const d = state.adminData;
    if (!d) return;

    const cfg = d.config_status || {};
    document.getElementById("admin-env-pills").innerHTML = `
      <span class="badge badge-ok">履约引擎: ${escapeHtml(cfg.is_mock_provider ? "Mock 内置联调引擎" : cfg.provider_mode || "custom")}</span>
      <span class="badge badge-neutral">SQLite + 静态加密已启用</span>
      ${cfg.demo_mode ? `<span class="badge badge-warn">本地联调模式</span>` : ""}
    `;

    const w = d.wallet || {};
    const walletDisplay = w.error ? escapeHtml(w.error) : `${escapeHtml(w.available_credits ?? "-")} Credits`;
    const st = d.stats;
    document.getElementById("admin-stats-grid").innerHTML = `
      <div class="stat-card"><span>模拟引擎可用额度</span><strong class="mono">${walletDisplay}</strong></div>
      <div class="stat-card"><span>累计有效订单</span><strong class="mono">${st.total_orders}</strong></div>
      <div class="stat-card"><span>待收款核销</span><strong class="mono">${st.awaiting_payment_orders}</strong></div>
      <div class="stat-card"><span>已完成交付</span><strong class="mono">${st.delivered_orders}</strong></div>
      <div class="stat-card"><span>可用提货码库存</span><strong class="mono">${st.unused_vouchers}</strong></div>
    `;

    renderAdminOrders();
    renderAdminSkus();
    renderAdminVouchers();
    renderAdminSettingsAndLogs();
    switchAdminSubtab(state.activeAdminSubtab);
  }

  function switchAdminSubtab(name) {
    state.activeAdminSubtab = name;
    document.querySelectorAll("#admin-subtabs .pill").forEach(btn => btn.classList.toggle("active", btn.dataset.subtab === name));
    document.querySelectorAll(".admin-subpanel").forEach(p => p.classList.toggle("active", p.id === `admin-sub-${name}`));
  }

  function matchOrderFilter(order, filterKey) {
    const st = String(order.fulfillment_status || "");
    if (filterKey === "awaiting") return st === "awaiting_payment";
    if (filterKey === "active") return ["pending", "submitting", "uncertain"].includes(st);
    if (filterKey === "delivered") return st === "delivered";
    if (filterKey === "abnormal") return ["failed", "expired"].includes(st);
    return true;
  }

  function renderAdminOrders() {
    const el = document.getElementById("admin-sub-orders");
    const allOrders = state.adminData.orders || [];

    const counts = {
      all: allOrders.length,
      awaiting: allOrders.filter(o => matchOrderFilter(o, "awaiting")).length,
      active: allOrders.filter(o => matchOrderFilter(o, "active")).length,
      delivered: allOrders.filter(o => matchOrderFilter(o, "delivered")).length,
      abnormal: allOrders.filter(o => matchOrderFilter(o, "abnormal")).length,
    };

    const filtered = allOrders.filter(o => {
      if (!matchOrderFilter(o, adminFilterState.orderFilter)) return false;
      if (adminFilterState.orderSearch) {
        const q = adminFilterState.orderSearch.toLowerCase();
        return (
          String(o.external_order_id || "").toLowerCase().includes(q) ||
          String(o.query_code || "").toLowerCase().includes(q) ||
          String(o.sku_name || "").toLowerCase().includes(q) ||
          String(o.customer_ref || "").toLowerCase().includes(q) ||
          String(o.system_order_id || "").toLowerCase().includes(q)
        );
      }
      return true;
    });

    const filterTabs = [
      { key: "all", label: "全部" },
      { key: "awaiting", label: "待收款核销" },
      { key: "active", label: "处理中/待核对" },
      { key: "delivered", label: "已交付" },
      { key: "abnormal", label: "异常/已关闭" },
    ];

    el.innerHTML = `
      <div class="inline-head">
        <h3>订单列表与收款发货</h3>
        <span class="muted">确认买家付款后点击“确认收款并建单”；超过 24 小时未付款订单将自动归档关闭</span>
      </div>
      <div class="admin-filter-bar">
        <div class="filter-pills" id="admin-order-pills">
          ${filterTabs
            .map(
              t =>
                `<button type="button" class="pill ${adminFilterState.orderFilter === t.key ? "active" : ""}" data-ofilter="${t.key}">` +
                `<span>${t.label}</span><span class="pill-count">${counts[t.key]}</span></button>`,
            )
            .join("")}
        </div>
        <input type="search" id="admin-order-search" class="inline-input" style="width:230px;font-family:inherit;" value="${escapeHtml(adminFilterState.orderSearch)}" placeholder="搜索单号 / 查询码 / 客户备注…" />
      </div>
      ${
        filtered.length === 0
          ? `<p class="muted">当前筛选条件下暂无订单记录。</p>`
          : `<div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr><th>订单号 / 查询码</th><th>商品 / 客户备注</th><th>售价 / 成本</th><th>方式 / 进度</th><th>渠道单号</th><th>操作</th></tr>
                </thead>
                <tbody>
                  ${filtered
                    .map(
                      o => `
                    <tr>
                      <td>
                        <div class="mono">${escapeHtml(o.external_order_id)}</div>
                        <small class="mono muted">查询码: ${escapeHtml(o.query_code)}</small>
                      </td>
                      <td>
                        <div><strong>${escapeHtml(o.sku_name)}</strong></div>
                        <small class="muted">${escapeHtml(o.customer_ref || "-")}</small>
                      </td>
                      <td class="mono">
                        ${formatPrice(o.sell_price_cny)}<br>
                        <small class="muted">成本: ${o.cost_price_cny != null ? formatPrice(o.cost_price_cny) : "-"}</small>
                      </td>
                      <td>${escapeHtml(translatePaymentMethod(o.payment_method))}<br>${statusBadge(o.fulfillment_status)}</td>
                      <td class="mono">${escapeHtml(o.system_order_id || "-")}</td>
                      <td>
                        <div class="btn-row">
                          ${
                            o.fulfillment_status === "awaiting_payment" || (o.fulfillment_status === "failed" && !o.system_order_id)
                              ? `<button type="button" class="btn btn-primary btn-xs" data-confirm-order="${escapeHtml(o.external_order_id)}">确认收款并建单</button>`
                              : ""
                          }
                          ${
                            o.payment_status === "paid"
                              ? `<button type="button" class="btn btn-outline btn-xs" data-sync-order="${escapeHtml(o.external_order_id)}">同步状态</button>`
                              : ""
                          }
                          <button type="button" class="btn btn-outline btn-xs" data-copy-order="${escapeHtml(o.external_order_id)}" data-copy-qcode="${escapeHtml(o.query_code)}">复制凭证</button>
                        </div>
                        ${o.error_message ? `<div class="muted" style="max-width:230px;font-size:0.75rem;margin-top:4px;">${escapeHtml(o.error_message)}</div>` : ""}
                      </td>
                    </tr>`,
                    )
                    .join("")}
                </tbody>
              </table>
            </div>`
      }`;

    el.querySelectorAll("[data-ofilter]").forEach(btn => {
      btn.addEventListener("click", () => {
        adminFilterState.orderFilter = btn.dataset.ofilter;
        renderAdminOrders();
      });
    });

    const searchInput = document.getElementById("admin-order-search");
    searchInput?.addEventListener("input", e => {
      adminFilterState.orderSearch = e.target.value.trim();
      const pos = e.target.selectionStart;
      renderAdminOrders();
      const nextInput = document.getElementById("admin-order-search");
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(pos, pos);
      }
    });

    el.querySelectorAll("[data-copy-order]").forEach(btn => {
      btn.addEventListener("click", () => {
        copyWithFeedback(btn, `订单号: ${btn.dataset.copyOrder}\n查询码: ${btn.dataset.copyQcode}`, "已复制订单凭证");
      });
    });

    el.querySelectorAll("[data-confirm-order]").forEach(btn => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await apiFetch(`/api/admin/orders/${encodeURIComponent(btn.dataset.confirmOrder)}/confirm-fulfill`, {
            method: "POST",
            body: JSON.stringify({ allow_price_increase: false }),
          });
          showToast("已发起履约建单");
          await refreshAdminDashboard();
        } catch (err) {
          showToast(err.message);
          await refreshAdminDashboard();
        }
      });
    });

    el.querySelectorAll("[data-sync-order]").forEach(btn => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await apiFetch(`/api/admin/orders/${encodeURIComponent(btn.dataset.syncOrder)}/sync`, { method: "POST" });
          showToast("已同步订单最新状态");
          await refreshAdminDashboard();
        } catch (err) {
          showToast(err.message);
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  function formatProfitCell(retail, cost) {
    const r = Number(retail);
    const c = Number(cost);
    if (!Number.isFinite(r) || !Number.isFinite(c)) return `<span class="muted">-</span>`;
    const diff = r - c;
    const pct = r > 0 ? ((diff / r) * 100).toFixed(1) : "0.0";
    if (diff <= 0) {
      return `<span class="profit-neg">亏本倒挂 (${diff.toFixed(2)})</span>`;
    }
    return `<span class="profit-pos">+¥${diff.toFixed(2)} (${pct}%)</span>`;
  }

  function renderAdminSkus() {
    const el = document.getElementById("admin-sub-skus");
    const skus = state.adminData.skus || [];
    el.innerHTML = `
      <div class="inline-head">
        <h3>商品目录、毛利预警与主推管理</h3>
        <button type="button" class="btn btn-primary btn-sm" id="btn-sync-catalog">同步最新商品目录</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>SKU</th><th>商品名称</th><th>参考成本</th><th>对外零售价</th><th>预计毛利</th><th>上架</th><th>主推</th><th>卖点描述</th><th>保存</th></tr>
          </thead>
          <tbody>
            ${skus
              .map(
                s => `
              <tr data-sku-row="${s.sku_id}" data-sku-cost="${s.cost_price_cny}">
                <td class="mono">#${s.sku_id}</td>
                <td><strong>${escapeHtml(s.name)}</strong><br><small class="muted">${escapeHtml(s.category)} ${s.upstream_available ? "" : "（渠道已下架）"}</small></td>
                <td class="mono">${formatPrice(s.cost_price_cny)}</td>
                <td><input type="number" step="0.01" min="0" class="inline-input sku-price-input" value="${s.retail_price_cny}" /></td>
                <td class="mono sku-profit-cell">${formatProfitCell(s.retail_price_cny, s.cost_price_cny)}</td>
                <td><input type="checkbox" class="sku-enabled-input" ${s.enabled ? "checked" : ""} /></td>
                <td><input type="checkbox" class="sku-featured-input" ${s.featured ? "checked" : ""} title="勾选后在商城首页置顶并展示热门首选标签" /></td>
                <td><input type="text" class="inline-input sku-desc-input" style="width:165px;font-family:inherit;" value="${escapeHtml(s.description || "")}" placeholder="留空自动生成卖点" /></td>
                <td><button type="button" class="btn btn-outline btn-xs sku-save-btn">保存</button></td>
              </tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </div>`;

    document.getElementById("btn-sync-catalog").addEventListener("click", async btnEv => {
      const btn = btnEv.currentTarget;
      btn.disabled = true;
      try {
        const res = await apiFetch("/api/admin/catalog/sync", { method: "POST" });
        showToast(`同步成功，共更新 ${res.synced_count} 个 SKU`);
        await loadBootstrap();
        await refreshAdminDashboard();
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
      }
    });

    el.querySelectorAll("[data-sku-row]").forEach(row => {
      const skuId = Number(row.dataset.skuRow);
      const cost = Number(row.dataset.skuCost);
      const priceInput = row.querySelector(".sku-price-input");
      const profitCell = row.querySelector(".sku-profit-cell");

      priceInput.addEventListener("input", () => {
        profitCell.innerHTML = formatProfitCell(Number(priceInput.value), cost);
      });

      row.querySelector(".sku-save-btn").addEventListener("click", async e => {
        const saveBtn = e.currentTarget;
        const price = Number(priceInput.value);
        const enabled = row.querySelector(".sku-enabled-input").checked;
        const featured = row.querySelector(".sku-featured-input").checked;
        const description = row.querySelector(".sku-desc-input").value;
        saveBtn.disabled = true;
        try {
          await apiFetch(`/api/admin/skus/${skuId}`, {
            method: "PATCH",
            body: JSON.stringify({ retail_price_cny: price, enabled, featured, description }),
          });
          showToast(`SKU #${skuId} 已保存`);
          await loadBootstrap();
          await refreshAdminDashboard();
        } catch (err) {
          showToast(err.message);
        } finally {
          saveBtn.disabled = false;
        }
      });
    });
  }

  function renderAdminVouchers() {
    const el = document.getElementById("admin-sub-vouchers");
    const skus = state.adminData.skus || [];
    const allVouchers = state.adminData.vouchers || [];
    const unusedList = allVouchers.filter(v => v.status === "unused");

    const filtered = allVouchers.filter(v => {
      if (adminFilterState.voucherFilter === "all") return true;
      return v.status === adminFilterState.voucherFilter;
    });

    const options = [`<option value="">通用提货码（不限商品）</option>`]
      .concat(skus.map(s => `<option value="${s.sku_id}">#${s.sku_id} ${escapeHtml(s.name)}</option>`))
      .join("");

    el.innerHTML = `
      <div class="inline-head">
        <h3>生成与管理提货码（买家下单填入自动核销秒发）</h3>
        <button type="button" class="btn btn-outline btn-sm" id="btn-copy-all-unused" ${unusedList.length === 0 ? "disabled" : ""}>
          一键复制全部未用码 (${unusedList.length})
        </button>
      </div>
      <form id="voucher-gen-form" class="grid-2" style="margin-bottom:16px">
        <label class="field"><span>绑定商品（可选）</span><select id="voucher-sku-select">${options}</select></label>
        <label class="field"><span>生成数量（1~100）</span><input type="number" id="voucher-count-input" min="1" max="100" value="5" /></label>
        <label class="field"><span>批次备注</span><input type="text" id="voucher-note-input" placeholder="如：闲鱼/微信客户批次" /></label>
        <div style="display:flex;align-items:flex-end"><button type="submit" class="btn btn-primary btn-block">立即生成提货码</button></div>
      </form>
      <div id="voucher-new-box" class="hidden" style="margin-bottom:14px"></div>

      <div class="admin-filter-bar">
        <div class="filter-pills">
          <button type="button" class="pill ${adminFilterState.voucherFilter === "all" ? "active" : ""}" data-vfilter="all">全部 (${allVouchers.length})</button>
          <button type="button" class="pill ${adminFilterState.voucherFilter === "unused" ? "active" : ""}" data-vfilter="unused">未使用 (${unusedList.length})</button>
          <button type="button" class="pill ${adminFilterState.voucherFilter === "used" ? "active" : ""}" data-vfilter="used">已使用 (${allVouchers.filter(v => v.status === "used").length})</button>
          <button type="button" class="pill ${adminFilterState.voucherFilter === "revoked" ? "active" : ""}" data-vfilter="revoked">已作废 (${allVouchers.filter(v => v.status === "revoked").length})</button>
        </div>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>提货码</th><th>限定 SKU</th><th>状态</th><th>关联订单</th><th>备注</th><th>操作</th></tr></thead>
          <tbody>
            ${
              filtered.length === 0
                ? `<tr><td colspan="6" class="muted">当前分类下暂无提货码</td></tr>`
                : filtered
                    .map(
                      v => `
                    <tr>
                      <td class="mono">${escapeHtml(v.code)}</td>
                      <td class="mono">${v.sku_id ? `#${v.sku_id}` : "通用"}</td>
                      <td>${statusBadge(v.status)}</td>
                      <td class="mono">${escapeHtml(v.used_by_order_id || "-")}</td>
                      <td>${escapeHtml(v.note || "-")}</td>
                      <td>
                        <div class="btn-row">
                          <button type="button" class="btn btn-outline btn-xs" data-copy-v="${escapeHtml(v.code)}">复制</button>
                          ${
                            v.status === "unused"
                              ? `<button type="button" class="btn btn-outline btn-xs" data-revoke-v="${escapeHtml(v.code)}">作废</button>`
                              : ""
                          }
                        </div>
                      </td>
                    </tr>`,
                    )
                    .join("")
            }
          </tbody>
        </table>
      </div>`;

    document.getElementById("btn-copy-all-unused")?.addEventListener("click", e => {
      const text = unusedList.map(v => v.code).join("\n");
      copyWithFeedback(e.currentTarget, text, `已复制 ${unusedList.length} 个未使用提货码`);
    });

    el.querySelectorAll("[data-vfilter]").forEach(btn => {
      btn.addEventListener("click", () => {
        adminFilterState.voucherFilter = btn.dataset.vfilter;
        renderAdminVouchers();
      });
    });

    el.querySelectorAll("[data-copy-v]").forEach(btn => {
      btn.addEventListener("click", () => copyWithFeedback(btn, btn.dataset.copyV, "已复制提货码"));
    });

    el.querySelectorAll("[data-revoke-v]").forEach(btn => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await apiFetch(`/api/admin/vouchers/${encodeURIComponent(btn.dataset.revokeV)}/revoke`, { method: "POST" });
          showToast("提货码已作废");
          await refreshAdminDashboard();
        } catch (err) {
          showToast(err.message);
          btn.disabled = false;
        }
      });
    });

    document.getElementById("voucher-gen-form").addEventListener("submit", async e => {
      e.preventDefault();
      const skuRaw = document.getElementById("voucher-sku-select").value;
      const count = Number(document.getElementById("voucher-count-input").value);
      const note = document.getElementById("voucher-note-input").value.trim();
      try {
        const res = await apiFetch("/api/admin/vouchers", {
          method: "POST",
          body: JSON.stringify({ count, sku_id: skuRaw ? Number(skuRaw) : null, note }),
        });
        const codesText = res.vouchers.map(v => v.code).join("\n");
        await refreshAdminDashboard();
        const box = document.getElementById("voucher-new-box");
        box.innerHTML = `
          <div class="inline-head" style="margin-bottom:6px;">
            <span class="muted">本次新生成 ${res.vouchers.length} 个提货码：</span>
            <button type="button" class="btn btn-primary btn-xs" id="btn-copy-new-batch">一键复制本批</button>
          </div>
          <pre class="json-box">${escapeHtml(codesText)}</pre>`;
        box.classList.remove("hidden");
        document.getElementById("btn-copy-new-batch")?.addEventListener("click", ev => {
          copyWithFeedback(ev.currentTarget, codesText, "已复制本批新提货码");
        });
        showToast(`成功生成 ${res.vouchers.length} 个提货码`);
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function renderAdminSettingsAndLogs() {
    const el = document.getElementById("admin-sub-settings");
    const s = state.adminData.settings || {};
    const logs = state.adminData.redeem_logs || [];
    el.innerHTML = `
      <div class="split-layout">
        <div>
          <h3>站点文案与收款指引设置</h3>
          <form id="admin-settings-form" class="stack-form">
            <label class="field"><span>站点标题</span><input type="text" id="set-site-title" value="${escapeHtml(s.site_title || "")}" required /></label>
            <label class="field"><span>顶部公告</span><textarea id="set-site-notice" rows="2">${escapeHtml(s.site_notice || "")}</textarea></label>
            <label class="field"><span>待付款指引（用户未填提货码下单时展示）</span><textarea id="set-payment-instructions" rows="3">${escapeHtml(s.payment_instructions || "")}</textarea></label>
            <label class="field"><span>客服联系方式</span><input type="text" id="set-support-contact" value="${escapeHtml(s.support_contact || "")}" /></label>
            <button type="submit" class="btn btn-primary">保存站点设置</button>
          </form>
        </div>
        <div>
          <h3>最近凭证核验审计日志（字符已掩码）</h3>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>卡密掩码</th><th>状态</th><th>任务编号</th><th>更新时间</th></tr></thead>
              <tbody>
                ${
                  logs.length === 0
                    ? `<tr><td colspan="4" class="muted">暂无兑换记录</td></tr>`
                    : logs
                        .map(
                          l => `
                    <tr>
                      <td class="mono">${escapeHtml(l.card_masked)}</td>
                      <td>${statusBadge(l.status)}</td>
                      <td class="mono">${escapeHtml(l.token || "-")}</td>
                      <td class="mono">${formatTime(l.updated_at)}</td>
                    </tr>`,
                        )
                        .join("")
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>`;

    document.getElementById("admin-settings-form").addEventListener("submit", async e => {
      e.preventDefault();
      try {
        await apiFetch("/api/admin/settings", {
          method: "PATCH",
          body: JSON.stringify({
            site_title: document.getElementById("set-site-title").value.trim(),
            site_notice: document.getElementById("set-site-notice").value.trim(),
            payment_instructions: document.getElementById("set-payment-instructions").value.trim(),
            support_contact: document.getElementById("set-support-contact").value.trim(),
          }),
        });
        await loadBootstrap();
        await refreshAdminDashboard();
        showToast("站点设置已更新");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  window.__CX_ADMIN_PANEL__ = {
    mount: refreshAdminDashboard,
  };
})();
