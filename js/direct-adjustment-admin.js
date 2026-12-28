const BremDirectAdjustmentAdmin = (function () {
  const $ = selector => document.querySelector(selector);

  const KINDS = {
    other: {
      key: 'other',
      label: '기타지급',
      file: '#directOtherBulkFile',
      paste: '#directOtherBulkPasteBtn',
      apply: '#directOtherBulkApplyBtn',
      clearPending: '#directOtherBulkClearPendingBtn',
      retry: '#directOtherBulkRetryBtn',
      summary: '#directOtherBulkSummary',
      preview: '#directOtherBulkPreview',
      body: '#directOtherBulkBody',
      issues: '#directOtherBulkIssues',
      unmatchedBox: '#directOtherUnmatchedBox',
      unmatchedBody: '#directOtherUnmatchedBody',
      unmatchedCount: '#directOtherUnmatchedCount',
      applied: '#directOtherAppliedBody',
      clearAll: '#directOtherClearAllBtn'
    },
    promotion: {
      key: 'promotion',
      label: 'BREM프로모션',
      file: '#directPromotionBulkFile',
      paste: '#directPromotionBulkPasteBtn',
      apply: '#directPromotionBulkApplyBtn',
      clearPending: '#directPromotionBulkClearPendingBtn',
      retry: '#directPromotionBulkRetryBtn',
      summary: '#directPromotionBulkSummary',
      preview: '#directPromotionBulkPreview',
      body: '#directPromotionBulkBody',
      issues: '#directPromotionBulkIssues',
      unmatchedBox: '#directPromotionUnmatchedBox',
      unmatchedBody: '#directPromotionUnmatchedBody',
      unmatchedCount: '#directPromotionUnmatchedCount',
      applied: '#directPromotionAppliedBody',
      clearAll: '#directPromotionClearAllBtn'
    }
  };

  const PROMO_TAX_RATE = 0.033;

  const state = {
    platform: 'baemin',
    settlementId: '',
    // 빈 문자열이면 주 필터 없음(전체 주). 정산주는 항상 수요일 시작.
    week: '',
    pending: { other: null, promotion: null },
    erpSelected: new Set(),
    erpPlatform: '',
    viewMode: 'register'
  };

  let renderPass = null;
  let regionReportTimer = 0;

  function beginRenderPass() {
    renderPass = { directSettlements: null, applyResults: null, applyRaw: null, promoKind: null, slaRuleNames: null };
  }

  function endRenderPass() {
    renderPass = null;
  }

  function cachedDirectSettlements() {
    if (renderPass) {
      if (!renderPass.directSettlements) {
        renderPass.directSettlements = window.BremStorage?.weeklySettlements?.getAll?.('direct') || [];
      }
      return renderPass.directSettlements;
    }
    return window.BremStorage?.weeklySettlements?.getAll?.('direct') || [];
  }

  function cachedApplyResults() {
    if (renderPass) {
      if (!renderPass.applyResults) {
        renderPass.applyResults = window.BremStorage?.promotionApplyResults?.getAll?.() || [];
      }
      return renderPass.applyResults;
    }
    return window.BremStorage?.promotionApplyResults?.getAll?.() || [];
  }

  function cachedApplyResultsRaw() {
    if (renderPass?.applyRaw) return renderPass.applyRaw;
    const raw = window.BremStorage?.promotionApplyResults?.readRaw?.();
    const list = Array.isArray(raw) ? raw : cachedApplyResults();
    if (renderPass) renderPass.applyRaw = list;
    return list;
  }

  function slaRuleNames() {
    if (renderPass?.slaRuleNames) return renderPass.slaRuleNames;
    const names = new Set();
    (window.BremStorage?.promotionRules?.getAll?.() || []).forEach(rule => {
      if (rule?.slaApply === true && String(rule.name || '').trim()) {
        names.add(String(rule.name).trim());
      }
    });
    if (renderPass) renderPass.slaRuleNames = names;
    return names;
  }

  function cachedPromoKind() {
    const store = window.BremStorage?.directSettlementAdjustments;
    if (renderPass?.promoKind) return renderPass.promoKind;
    const kind = store?.getKind?.('promotion');
    const value = (kind && typeof kind === 'object') ? kind : {};
    if (renderPass) renderPass.promoKind = value;
    return value;
  }

  function promoMapForSettlement(settlementId) {
    const fromKind = cachedPromoKind()?.[settlementId];
    if (fromKind && typeof fromKind === 'object') return fromKind;
    return window.BremStorage?.directSettlementAdjustments?.getSettlement?.('promotion', settlementId) || {};
  }

  function promoAmountOf(settlementId, driverId) {
    const entry = promoMapForSettlement(settlementId)?.[driverId];
    return Math.round(Number(entry?.amount || 0));
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatNumber(value) {
    return Number(value || 0).toLocaleString('ko-KR');
  }

  function showToast(message) {
    document.dispatchEvent(new CustomEvent('brem-admin-toast', { detail: { message } }));
  }

  // 저장을 서버까지 끝낸 뒤에 "저장 완료"를 알린다.
  // 새로고침해도 사라지지 않게, 업로드가 끝날 때까지 기다리는 게 핵심이다.
  async function flushAndToast(baseMessage) {
    showToast(`${baseMessage} · 저장 중…`);
    try {
      await window.BremStorage?.flushStorage?.();
      showToast(`${baseMessage} · 저장 완료`);
      return true;
    } catch (error) {
      console.error('[BREM] direct adjustment flush failed:', error);
      showToast(`저장 실패 · 새로고침 전에 다시 눌러주세요 (${error?.message || error})`);
      return false;
    }
  }

  // 날짜를 로컬 기준으로 찍는다. toISOString 을 쓰면 UTC+9 에서 하루씩 밀린다.
  function dateKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function weekStartKey(dateValue = dateKey(new Date())) {
    if (window.BremDatePicker?.weekStartKey) return window.BremDatePicker.weekStartKey(dateValue);
    const date = new Date(`${String(dateValue).slice(0, 10)}T00:00:00`);
    const diff = (date.getDay() - 3 + 7) % 7;
    date.setDate(date.getDate() - diff);
    return dateKey(date);
  }

  function formatDate(value) {
    if (!value) return '-';
    return new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(`${String(value).slice(0, 10)}T00:00:00`));
  }

  function platformLabel(platform) {
    if (platform === 'coupang') return '쿠팡';
    if (platform === 'baemin') return '배민';
    if (platform === 'combined') return '합산';
    return platform || '-';
  }

  function driversList() {
    return window.BremStorage?.drivers?.getAll?.() || [];
  }

  function matchOptions() {
    return { settlementRiders: currentSettlement()?.riders || [] };
  }

  function driverName(driverId, fallback) {
    const driver = window.BremStorage?.drivers?.getById?.(driverId);
    return driver?.name || fallback || '(이름 없음)';
  }

  function promoTax(sum) {
    return Math.floor(Number(sum || 0) * PROMO_TAX_RATE);
  }

  function idField() {
    return state.platform === 'coupang' ? 'coupangId' : 'baeminId';
  }

  function idLabel() {
    return state.platform === 'coupang' ? '쿠팡ID' : '배민ID';
  }

  function driverPlatformId(driverId) {
    const driver = window.BremStorage?.drivers?.getById?.(driverId);
    if (!driver) return '';
    // 쿠팡ID는 기사 레코드에 저장되지 않고 이름+연락처 뒤 4자리로 계산된다.
    // 일괄등록 매칭과 같은 함수를 써야 화면에 표시되는 ID가 실제 매칭 값과 일치한다.
    return window.BremDirectAdjustmentBulk?.driverIdForMatch?.(driver, state.platform)
      ?? String(driver?.[idField()] || '').trim();
  }

  // --- 정산서(직계약) 목록 -------------------------------------------------

  function platformSettlements() {
    return cachedDirectSettlements()
      .filter(record => String(record.platform || '') === state.platform)
      .slice()
      .sort((a, b) => String(b.startDate || '').localeCompare(String(a.startDate || '')));
  }

  // 정산주를 고르면 그 주의 정산서만 남긴다. 주를 안 골랐으면 전체를 보여준다.
  function settlementList() {
    const all = platformSettlements();
    if (!state.week) return all;
    return all.filter(record => settlementWeek(record) === state.week);
  }

  function currentSettlement() {
    const list = settlementList();
    if (!list.length) return null;
    return list.find(item => item.id === state.settlementId) || list[0];
  }

  // 최초 진입 시 기본 정산주 = 가장 최근 정산서의 주.
  function ensureWeek() {
    if (state.week) return state.week;
    const latest = platformSettlements()[0];
    state.week = latest ? settlementWeek(latest) : weekStartKey();
    return state.week;
  }

  function settlementRegionLabel(record) {
    const labeled = window.BremCoupangRegion?.coupangSettlementRegionLabel?.(record)
      || String(record?.region || '');
    const region = String(record?.region || '').trim();
    if (labeled && labeled !== region) return labeled;
    const settlementId = String(record?.settlementId || '').trim();
    if (!settlementId || !window.BremStorage?.weeklySettlements?.getById) return labeled;
    const channel = record?.channel === 'direct' || record?.channel === 'bro' ? record.channel : undefined;
    const settlement = window.BremStorage.weeklySettlements.getById(settlementId, channel)
      || window.BremStorage.weeklySettlements.getById(settlementId);
    if (!settlement) return labeled;
    return window.BremCoupangRegion?.coupangSettlementRegionLabel?.(settlement) || labeled;
  }

  function settlementOptionLabel(record) {
    const riders = Array.isArray(record.riders) ? record.riders.length : 0;
    const regionLabel = settlementRegionLabel(record);
    const region = regionLabel ? ` · ${regionLabel}` : '';
    return `${formatDate(record.startDate)} ~ ${formatDate(record.endDate)}${region} · ${riders}명`;
  }

  function settlementWeek(record) {
    if (!record) return weekStartKey();
    return weekStartKey(String(record.startDate || '').slice(0, 10) || weekStartKey());
  }

  function weekPlatformSettlements(settlement) {
    if (!settlement) return [];
    const week = settlementWeek(settlement);
    const platform = String(settlement.platform || '');
    return cachedDirectSettlements()
      .filter(record => String(record.platform || '') === platform && settlementWeek(record) === week);
  }

  function riderCallsOnSettlement(settlement, driverId) {
    const id = String(driverId || '').trim();
    if (!id || !settlement) return 0;
    return (Array.isArray(settlement.riders) ? settlement.riders : [])
      .filter(rider => String(rider.matchedRiderId || '').trim() === id)
      .reduce((sum, rider) => sum + Math.round(Number(rider.weeklyOrderCount || 0)), 0);
  }

  function riderOnSettlement(settlement, driverId) {
    const id = String(driverId || '').trim();
    if (!id || !settlement) return false;
    return (Array.isArray(settlement.riders) ? settlement.riders : [])
      .some(rider => String(rider.matchedRiderId || '').trim() === id);
  }

  function siblingRegionLabel(record) {
    const raw = String(record?.region || record?.id || '');
    const hit = raw.match(/포항(?:북A|남B|중앙(?:\(Z\))?)|표준경북포항[남북][AB]/);
    if (hit) return hit[0].replace(/^표준경북/, '');
    return raw.replace(/주식회사\s*/g, '').replace(/_DP\d+.*/i, '').slice(0, 24) || '다른 정산서';
  }

  // 같은 주·같은 플랫폼 정산서가 여러 장이면(포항 배민 북A+남B) 기사는 콜이 더 많은 쪽에만 붙인다.
  function homeSettlementForDriver(settlement, driverId) {
    const list = weekPlatformSettlements(settlement);
    if (list.length <= 1) return settlement || null;
    let best = null;
    list.forEach(record => {
      if (!riderOnSettlement(record, driverId)) return;
      const cand = { record, calls: riderCallsOnSettlement(record, driverId) };
      if (!best
        || cand.calls > best.calls
        || (cand.calls === best.calls && String(record.id) < String(best.record.id))) {
        best = cand;
      }
    });
    return best?.record || settlement;
  }

  function renderWeekButton() {
    const label = state.week
      ? `${formatDate(state.week)}(수) 주`
      : '전체 주';
    const btn = $('#directAdjustWeekBtn');
    if (btn) btn.textContent = label;
    const regionBtn = $('#directRegionWeekBtn');
    if (regionBtn) regionBtn.textContent = label;
    const hidden = $('#directAdjustWeek');
    if (hidden) hidden.value = state.week;
  }

  function syncAdjustView() {
    const registerCard = $('#directAdjustCard');
    const regionCard = $('#directRegionReportCard');
    const registerTab = $('#directAdjustRegisterTabBtn');
    const regionTab = $('#directAdjustRegionTabBtn');
    if (registerCard) registerCard.hidden = state.viewMode !== 'register';
    if (regionCard) regionCard.hidden = state.viewMode !== 'region';
    if (registerTab) registerTab.classList.toggle('active', state.viewMode === 'register');
    if (regionTab) regionTab.classList.toggle('active', state.viewMode === 'region');
  }

  function scheduleRegionReport() {
    const body = $('#directRegionReportBody');
    if (body && !body.dataset.filled) {
      body.innerHTML = '<tr><td colspan="7" class="empty">계산 중…</td></tr>';
    }
    if (regionReportTimer) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(regionReportTimer);
      else clearTimeout(regionReportTimer);
      regionReportTimer = 0;
    }
    const run = () => {
      regionReportTimer = 0;
      beginRenderPass();
      try { renderRegionReport(); } finally { endRenderPass(); }
    };
    if (typeof requestAnimationFrame === 'function') {
      regionReportTimer = requestAnimationFrame(run);
    } else {
      run();
    }
  }

  function setAdjustView(mode) {
    state.viewMode = mode === 'region' ? 'region' : 'register';
    syncAdjustView();
    if (state.viewMode === 'region') scheduleRegionReport();
  }

  function setWeek(value) {
    state.week = value ? weekStartKey(value) : '';
    state.settlementId = '';
    state.erpSelected.clear();
    state.pending.other = null;
    state.pending.promotion = null;
    renderAll();
  }

  function shiftWeek(deltaWeeks) {
    const base = ensureWeek();
    const date = new Date(`${base}T00:00:00`);
    date.setDate(date.getDate() + deltaWeeks * 7);
    setWeek(dateKey(date));
  }

  function renderSettlementPicker() {
    const select = $('#directAdjustSettlementSelect');
    const info = $('#directAdjustSettlementInfo');
    const platformEl = $('#directAdjustPlatformLabel');
    if (platformEl) platformEl.textContent = `· ${platformLabel(state.platform)}`;
    if (!select) return;

    renderWeekButton();

    const list = settlementList();
    const active = currentSettlement();
    state.settlementId = active?.id || '';

    if (!list.length) {
      select.innerHTML = '<option value="">저장된 정산서 없음</option>';
      select.disabled = true;
      if (info) {
        const total = platformSettlements().length;
        info.textContent = state.week && total
          ? `${formatDate(state.week)}(수) 주에 저장된 ${platformLabel(state.platform)} 직계약 정산서가 없습니다. 다른 주를 고르거나 「전체 주」를 누르세요. (전체 ${total}건)`
          : `${platformLabel(state.platform)} 직계약 정산서가 없습니다. 「주정산서 업로드 (직계약)」에서 먼저 정산서를 저장하세요.`;
      }
      return;
    }

    select.disabled = false;
    select.innerHTML = list
      .map(item => `<option value="${escapeHtml(item.id)}"${item.id === state.settlementId ? ' selected' : ''}>${escapeHtml(settlementOptionLabel(item))}</option>`)
      .join('');

    const weekInput = $('#directAdjustWeek');
    if (weekInput) weekInput.value = settlementWeek(active);

    if (info && active) {
      const riders = Array.isArray(active.riders) ? active.riders.length : 0;
      const file = active.fileName ? ` · 파일 ${active.fileName}` : '';
      info.textContent = `기간 ${formatDate(active.startDate)} ~ ${formatDate(active.endDate)} · 적용주 ${formatDate(settlementWeek(active))}(수) · 대상 ${riders}명${file}`;
    }
  }

  // --- 엑셀 일괄등록 -------------------------------------------------------

  let pasteDialogKind = 'other';

  function pasteDialogEls() {
    return {
      dialog: $('#directAdjustPasteDialog'),
      title: $('#directAdjustPasteTitle'),
      help: $('#directAdjustPasteHelp'),
      input: $('#directAdjustPasteInput'),
      hint: $('#directAdjustPasteHint'),
      submit: $('#directAdjustPasteSubmitBtn'),
      cancel: $('#directAdjustPasteCancelBtn')
    };
  }

  function openPasteDialog(kind) {
    const cfg = KINDS[kind];
    if (!cfg) return;
    if (!currentSettlement()) {
      showToast('먼저 정산서를 선택하세요.');
      return;
    }
    pasteDialogKind = kind;
    const els = pasteDialogEls();
    if (!els.dialog) {
      showToast('붙여넣기 창을 열 수 없습니다.');
      return;
    }
    if (els.title) els.title.textContent = `${cfg.label} · 엑셀 붙여넣기`;
    if (els.help) {
      els.help.textContent = `엑셀에서 ${idLabel()}·금액 열을 복사한 뒤 아래에 붙여넣으세요. 빈 칸·사유 열은 자동으로 건너뜁니다. (A·B 또는 A·C 금액 모두 인식)`;
    }
    if (els.input) els.input.value = '';
    if (els.hint) els.hint.textContent = '';
    if (typeof els.dialog.showModal === 'function') els.dialog.showModal();
    else els.dialog.setAttribute('open', '');
    queueMicrotask(() => els.input?.focus());
  }

  function closePasteDialog() {
    const els = pasteDialogEls();
    if (!els.dialog) return;
    if (typeof els.dialog.close === 'function') els.dialog.close();
    else els.dialog.removeAttribute('open');
  }

  async function ingestSheetRows(kind, rows, sourceLabel) {
    const cfg = KINDS[kind];
    if (!cfg) return;
    if (!currentSettlement()) {
      showToast('먼저 정산서를 선택하세요.');
      return;
    }
    if (!Array.isArray(rows) || !rows.length) {
      showToast('인식된 행이 없습니다. ID·금액이 보이게 복사했는지 확인하세요.');
      return;
    }
    await window.BremStorage?.ensureSectionLoaded?.('promotion-settlement');
    const parsed = window.BremDirectAdjustmentBulk.parseSheetRows(rows, driversList(), state.platform, matchOptions());
    state.pending[kind] = parsed;
    const fileInput = $(cfg.file);
    if (fileInput) fileInput.value = '';
    renderPreview(kind);
    const summary = window.BremDirectAdjustmentBulk.summarizeRows(parsed.rows);
    let toast = `${cfg.label}${sourceLabel ? ` (${sourceLabel})` : ''}: ${summary.total}행 · 매칭 ${summary.matched}행 · 합계 ${formatNumber(summary.amountTotal)}원`;
    if (summary.unmatched) {
      toast += ` · 미매칭 ${summary.unmatched}행 ${formatNumber(summary.unmatchedAmount)}원`;
    }
    showToast(toast);
  }

  async function handleFileChange(kind, file) {
    if (!file) return;
    const cfg = KINDS[kind];
    if (!currentSettlement()) {
      showToast('먼저 정산서를 선택하세요.');
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const workbook = window.XLSX.read(new Uint8Array(buffer), { type: 'array' });
      const { rows } = window.BremDirectAdjustmentBulk.sheetRowsFromWorkbook(workbook);
      await ingestSheetRows(kind, rows, '파일');
    } catch (error) {
      console.error('[BREM] direct adjustment parse failed:', error);
      showToast(`${cfg.label} 파일을 읽지 못했습니다. (${error.message || '오류'})`);
    }
  }

  async function handlePasteSubmit() {
    const kind = pasteDialogKind;
    const cfg = KINDS[kind];
    const els = pasteDialogEls();
    const text = String(els.input?.value || '');
    if (!text.trim()) {
      showToast('붙여넣을 내용을 입력하세요.');
      return;
    }
    try {
      const rows = window.BremDirectAdjustmentBulk.sheetRowsFromPasteText(text);
      if (els.hint) {
        els.hint.textContent = rows.length
          ? `${rows.length}행 인식됨 · 미리보기로 이동합니다.`
          : '행을 인식하지 못했습니다.';
      }
      await ingestSheetRows(kind, rows, '붙여넣기');
      if (rows.length) closePasteDialog();
    } catch (error) {
      console.error('[BREM] direct adjustment paste failed:', error);
      showToast(`${cfg.label} 붙여넣기를 처리하지 못했습니다. (${error.message || '오류'})`);
    }
  }

  let driverOptionsCache = '';
  function driverOptionsHtml() {
    if (driverOptionsCache) return driverOptionsCache;
    const opts = driversList()
      .slice()
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko-KR'))
      .map(d => {
        const platformId = window.BremDirectAdjustmentBulk?.driverIdForMatch?.(d, state.platform) || '';
        return `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name || '(이름 없음)')}${platformId ? ` · ${escapeHtml(platformId)}` : ''}</option>`;
      })
      .join('');
    driverOptionsCache = `<option value="">기사 직접 선택</option>${opts}`;
    return driverOptionsCache;
  }

  function renderPreview(kind) {
    const cfg = KINDS[kind];
    const wrap = $(cfg.preview);
    const body = $(cfg.body);
    const summaryEl = $(cfg.summary);
    const parsed = state.pending[kind];
    if (!wrap || !body) return;

    if (!parsed || !parsed.rows.length) {
      wrap.hidden = true;
      body.innerHTML = '';
      if (summaryEl) summaryEl.textContent = '';
      renderUnmatchedBox(kind, []);
      return;
    }

    wrap.hidden = false;
    const summary = window.BremDirectAdjustmentBulk.summarizeRows(parsed.rows);
    const dupGroups = window.BremDirectAdjustmentBulk.duplicateDriverGroups?.(parsed.rows) || new Map();
    if (summaryEl) {
      const dupNote = dupGroups.size
        ? ` · 중복 <strong>${dupGroups.size}</strong>명은 합산 적용`
        : '';
      const unmatchedNote = summary.unmatched
        ? ` · 미매칭 <strong class="promotion-status-no">${summary.unmatched}행 ${formatNumber(summary.unmatchedAmount)}원</strong>`
        : ' · 미매칭 <strong>0</strong>행';
      summaryEl.innerHTML = `추출 <strong>${summary.total}</strong>행 · 매칭 <strong>${summary.matched}</strong>행${unmatchedNote} · 합계 <strong>${formatNumber(summary.amountTotal)}</strong>원${dupNote}`;
    }
    renderUnmatchedBox(kind, parsed.rows);

    const previewRows = window.BremDirectAdjustmentBulk.sortPreviewRows?.(parsed.rows) || parsed.rows;
    body.innerHTML = previewRows.map(row => {
      const index = parsed.rows.indexOf(row);
      const matched = row.matchStatus === 'matched' || row.matchStatus === 'manual';
      const statusClass = matched ? 'promotion-status-ok' : 'promotion-status-no';
      const matchedId = matched ? driverPlatformId(row.driverId) : '';
      const matchedIdText = matchedId ? ` <span class="muted-inline">(${escapeHtml(matchedId)})</span>` : '';
      const driverCell = matched
        ? `${escapeHtml(row.driverName || driverName(row.driverId))}${matchedIdText}`
        : `<select class="small-select" data-direct-adj-driver="${kind}" data-row-index="${index}">${driverOptionsHtml()}</select>`;
      const dup = dupGroups.get(String(row.driverId || '').trim());
      const dupText = dup
        ? ` <span class="muted-inline">(${dup.rowNumbers.join('+')}행 합산 ${formatNumber(dup.total)}원)</span>`
        : '';
      return `
      <tr class="${matched ? '' : 'promotion-row-unpaid'}">
        <td>${row.rowNumber}</td>
        <td>${escapeHtml(row.baeminId || '-')}</td>
        <td>${driverCell}</td>
        <td class="weekly-amount-cell">${formatNumber(row.amount)}${dupText}</td>
        <td class="${statusClass}">${escapeHtml(row.matchStatusLabel)}${row.error ? ` · ${escapeHtml(row.error)}` : ''}</td>
      </tr>`;
    }).join('');
  }

  function renderUnmatchedBox(kind, rows) {
    const cfg = KINDS[kind];
    const issues = cfg.issues ? $(cfg.issues) : null;
    const box = cfg.unmatchedBox ? $(cfg.unmatchedBox) : null;
    const body = cfg.unmatchedBody ? $(cfg.unmatchedBody) : null;
    const countEl = cfg.unmatchedCount ? $(cfg.unmatchedCount) : null;
    const unmatched = window.BremDirectAdjustmentBulk.getUnmatchedLines(rows);
    if (issues) issues.hidden = !unmatched.length;
    if (box) box.hidden = !unmatched.length;
    if (countEl) countEl.textContent = `${unmatched.length}행`;
    if (!body) return;
    if (!unmatched.length) {
      body.innerHTML = '';
      return;
    }
    const parsed = state.pending[kind];
    body.innerHTML = unmatched.map(row => {
      const index = parsed?.rows ? parsed.rows.indexOf(row) : -1;
      return `
      <tr class="promotion-row-unpaid">
        <td>${row.rowNumber}</td>
        <td>${escapeHtml(row.baeminId || '-')} · ${formatNumber(row.amount)}원</td>
        <td class="promotion-status-no">${escapeHtml(row.matchStatusLabel)}${row.error ? ` · ${escapeHtml(row.error)}` : ''}</td>
        <td>${index >= 0
          ? `<select class="small-select" data-direct-adj-driver="${kind}" data-row-index="${index}">${driverOptionsHtml()}</select>`
          : '-'}</td>
      </tr>`;
    }).join('');
  }

  async function applyPending(kind) {
    const cfg = KINDS[kind];
    const settlement = currentSettlement();
    if (!settlement) {
      showToast('먼저 정산서를 선택하세요.');
      return;
    }
    const parsed = state.pending[kind];
    if (!parsed || !parsed.rows.length) {
      showToast('먼저 파일 업로드 또는 엑셀 붙여넣기로 미리보기를 만드세요.');
      return;
    }
    const { toApply, mergedRows, mergedDrivers, skippedNoAmount, skippedUnmatched } = window.BremDirectAdjustmentBulk.filterRowsForApply(parsed.rows);
    if (!toApply.length) {
      showToast('적용할 매칭 행이 없습니다. (매칭·금액 확인)');
      return;
    }
    const unmatchedRows = window.BremDirectAdjustmentBulk.getUnmatchedLines(parsed.rows);
    const duplicateRows = window.BremDirectAdjustmentBulk.getDuplicateLines(parsed.rows);
    if (unmatchedRows.length || duplicateRows.length) {
      const lines = [
        `미매칭 ${unmatchedRows.length}행 · ${formatNumber(unmatchedRows.reduce((s, r) => s + Number(r.amount || 0), 0))}원은 빠집니다.`,
        ...unmatchedRows.slice(0, 8).map(row => `· ${row.baeminId || '(ID 없음)'} ${formatNumber(row.amount)}원`),
        unmatchedRows.length > 8 ? `· 외 ${unmatchedRows.length - 8}행` : '',
        duplicateRows.length ? `중복매칭 ${duplicateRows.length}행도 빠집니다.` : '',
        '',
        `맞은 ${toApply.length}명만 적용할까요?`
      ].filter(Boolean);
      if (!window.confirm(lines.join('\n'))) return;
    }
    const coupang = state.platform === 'coupang';
    const entries = toApply.map(row => {
      const platformId = row.matchedBaeminId || row.baeminId || '';
      return {
        driverId: row.driverId,
        amount: row.amount,
        baeminId: coupang ? '' : platformId,
        coupangId: coupang ? platformId : '',
        driverName: row.driverName || driverName(row.driverId),
        source: 'excel'
      };
    });
    const already = window.BremStorage.directSettlementAdjustments.getSettlement(kind, settlement.id);
    const addedToExisting = toApply.filter(row => already[String(row.driverId || '').trim()]).length;
    window.BremStorage.directSettlementAdjustments.applyEntries(kind, settlement.id, entries, { add: true });
    state.pending[kind] = null;
    const fileInput = $(cfg.file);
    if (fileInput) fileInput.value = '';
    renderPreview(kind);
    renderApplied(kind);
    renderPromoTax();
    renderAppliedSummary();
    renderRegistry();
    let message = `${cfg.label} ${toApply.length}명 적용 완료`;
    if (addedToExisting) message += ` · 기존 ${addedToExisting}명 금액에 합산`;
    if (mergedDrivers) message += ` · 중복 ${mergedDrivers}명(${mergedRows + mergedDrivers}행) 합산`;
    if (skippedUnmatched) message += ` · 미매칭 ${skippedUnmatched}행 제외`;
    if (skippedNoAmount) message += ` · 금액 없음 ${skippedNoAmount} 제외`;
    await flushAndToast(message);
  }

  function clearPending(kind) {
    state.pending[kind] = null;
    const fileInput = $(KINDS[kind].file);
    if (fileInput) fileInput.value = '';
    renderPreview(kind);
  }

  function retryMatch(kind) {
    const parsed = state.pending[kind];
    if (!parsed || !parsed.rows.length) {
      showToast('미리보기가 없습니다. 파일 업로드 또는 엑셀 붙여넣기를 먼저 하세요.');
      return;
    }
    parsed.rows = window.BremDirectAdjustmentBulk.rematchRows(parsed.rows, driversList(), state.platform, matchOptions());
    renderPreview(kind);
    showToast('매칭을 다시 시도했습니다.');
  }

  // --- 적용 현황 -----------------------------------------------------------

  function appliedMap(kind) {
    const settlement = currentSettlement();
    if (!settlement) return {};
    return window.BremStorage?.directSettlementAdjustments?.getSettlement?.(kind, settlement.id) || {};
  }

  function renderApplied(kind) {
    const cfg = KINDS[kind];
    const body = $(cfg.applied);
    if (!body) return;
    const clearAllBtn = cfg.clearAll ? $(cfg.clearAll) : null;
    const settlement = currentSettlement();
    if (!settlement) {
      body.innerHTML = `<tr><td colspan="5" class="empty">정산서를 선택하세요.</td></tr>`;
      if (clearAllBtn) clearAllBtn.disabled = true;
      return;
    }
    const entries = Object.entries(appliedMap(kind));
    if (clearAllBtn) clearAllBtn.disabled = !entries.length;
    if (!entries.length) {
      body.innerHTML = `<tr><td colspan="5" class="empty">이 정산서에 적용된 ${escapeHtml(cfg.label)}이 없습니다.</td></tr>`;
      return;
    }
    body.innerHTML = entries
      .sort((a, b) => Number(b[1]?.amount || 0) - Number(a[1]?.amount || 0))
      .map(([driverId, entry]) => `
      <tr>
        <td><strong>${escapeHtml(driverName(driverId, entry?.driverName))}</strong></td>
        <td>${escapeHtml((state.platform === 'coupang' ? entry?.coupangId : entry?.baeminId) || driverPlatformId(driverId) || '-')}</td>
        <td class="weekly-amount-cell">${formatNumber(entry?.amount)}</td>
        <td>${entry?.source === 'erp' ? 'ERP' : '엑셀'}</td>
        <td><button type="button" class="small-btn danger-btn" data-direct-adj-remove="${kind}" data-driver-id="${escapeHtml(driverId)}">삭제</button></td>
      </tr>`).join('');
  }

  function renderAppliedSummary() {
    const el = $('#directAdjustAppliedSummary');
    if (!el) return;
    const settlement = currentSettlement();
    if (!settlement) {
      el.textContent = '';
      return;
    }
    const summary = window.BremStorage?.directSettlementAdjustments?.summary?.(settlement.id)
      || { promotionCount: 0, promotionTotal: 0, otherCount: 0, otherTotal: 0 };
    if (!summary.promotionCount && !summary.otherCount) {
      el.innerHTML = '이 정산서에 등록된 금액이 없습니다.';
      return;
    }
    const tax = promoTax(summary.promotionTotal + summary.otherTotal);
    el.innerHTML = `저장됨 · BREM프로모션 <strong>${formatNumber(summary.promotionCount)}</strong>명 <strong>${formatNumber(summary.promotionTotal)}</strong>원 · 기타지급 <strong>${formatNumber(summary.otherCount)}</strong>명 <strong>${formatNumber(summary.otherTotal)}</strong>원 · 프로모션원천세 <strong>${formatNumber(tax)}</strong>원`;
  }

  function renderPromoTax() {
    const body = $('#directPromoTaxBody');
    const summaryEl = $('#directPromoTaxSummary');
    if (!body) return;
    const settlement = currentSettlement();
    if (!settlement) {
      body.innerHTML = '<tr><td colspan="5" class="empty">정산서를 선택하세요.</td></tr>';
      if (summaryEl) summaryEl.textContent = '';
      return;
    }
    const promoMap = appliedMap('promotion');
    const otherMap = appliedMap('other');
    const driverIds = new Set([...Object.keys(promoMap), ...Object.keys(otherMap)]);

    if (!driverIds.size) {
      body.innerHTML = '<tr><td colspan="5" class="empty">이 정산서에 적용된 BREM프로모션·기타지급이 없습니다.</td></tr>';
      if (summaryEl) summaryEl.textContent = '';
      return;
    }

    let promoTotal = 0;
    let otherTotal = 0;
    let taxTotal = 0;
    const rows = [...driverIds].map(driverId => {
      const promo = Number(promoMap[driverId]?.amount || 0);
      const other = Number(otherMap[driverId]?.amount || 0);
      const sum = promo + other;
      const tax = promoTax(sum);
      promoTotal += promo;
      otherTotal += other;
      taxTotal += tax;
      const name = driverName(driverId, promoMap[driverId]?.driverName || otherMap[driverId]?.driverName);
      return { name, promo, other, sum, tax };
    }).sort((a, b) => b.sum - a.sum);

    body.innerHTML = rows.map(row => `
      <tr>
        <td><strong>${escapeHtml(row.name)}</strong></td>
        <td class="weekly-amount-cell">${formatNumber(row.promo)}</td>
        <td class="weekly-amount-cell">${formatNumber(row.other)}</td>
        <td class="weekly-amount-cell">${formatNumber(row.sum)}</td>
        <td class="weekly-amount-cell"><strong>${formatNumber(row.tax)}</strong></td>
      </tr>`).join('');

    if (summaryEl) {
      summaryEl.innerHTML = `대상 <strong>${rows.length}</strong>명 · BREM프로모션 <strong>${formatNumber(promoTotal)}</strong> · 기타지급 <strong>${formatNumber(otherTotal)}</strong> · 프로모션원천세 합계 <strong>${formatNumber(taxTotal)}</strong>원`;
    }
  }

  async function removeApplied(kind, driverId) {
    const settlement = currentSettlement();
    if (!settlement) return;
    window.BremStorage.directSettlementAdjustments.removeDriver(kind, settlement.id, driverId);
    renderApplied(kind);
    renderPromoTax();
    renderAppliedSummary();
    renderRegistry();
    await flushAndToast(`${KINDS[kind].label} 1명 삭제`);
  }

  // 이 정산서에 등록된 금액을 한 번에 비운다. 되돌릴 수 없으니 건수·합계를 보여주고 확인받는다.
  async function clearAllApplied(kind) {
    const cfg = KINDS[kind];
    const settlement = currentSettlement();
    if (!settlement) {
      showToast('먼저 정산서를 선택하세요.');
      return;
    }
    const entries = Object.entries(appliedMap(kind));
    if (!entries.length) {
      showToast(`이 정산서에 적용된 ${cfg.label}이 없습니다.`);
      return;
    }
    const total = entries.reduce((sum, [, info]) => sum + Number(info?.amount || 0), 0);
    const message = [
      `${formatDate(settlement.startDate)} ~ ${formatDate(settlement.endDate)}${settlementRegionLabel(settlement) ? ` · ${settlementRegionLabel(settlement)}` : ''} 정산서의`,
      `${cfg.label} ${entries.length}명 · ${formatNumber(total)}원을 모두 지웁니다.`,
      '',
      '되돌릴 수 없습니다. 계속하시겠습니까?'
    ].join('\n');
    if (!window.confirm(message)) return;

    window.BremStorage.directSettlementAdjustments.clearSettlement(kind, settlement.id);
    // 프로모션을 비웠으면 ERP 선택도 풀어야 한다. 선택이 남아 있으면
    // 다음에 「선택 → 적용」을 누를 때 방금 지운 금액이 되살아난다.
    if (kind === 'promotion') state.erpSelected.clear();
    renderApplied(kind);
    renderPromoTax();
    renderAppliedSummary();
    renderRegistry();
    if (kind === 'promotion') renderErpList();
    await flushAndToast(`${cfg.label} ${entries.length}명 · ${formatNumber(total)}원 전체 삭제`);
  }

  // --- 정산서 미지정(구 데이터) --------------------------------------------

  // 한 주에 정산서를 여러 장 올리는 경우가 있어서, 어느 정산서에 얼마가 등록됐는지
  // 한눈에 보여준다. 이게 없으면 지금 고른 정산서 하나만 보이고 나머지는 안 보인다.
  function settlementRegistry() {
    const store = window.BremStorage?.directSettlementAdjustments;
    return settlementList().map(record => {
      const summary = store?.summary?.(record.id)
        || { promotionCount: 0, promotionTotal: 0, otherCount: 0, otherTotal: 0 };
      const promotionTotal = Number(summary.promotionTotal || 0);
      const otherTotal = Number(summary.otherTotal || 0);
      return {
        record,
        promotionCount: Number(summary.promotionCount || 0),
        promotionTotal,
        otherCount: Number(summary.otherCount || 0),
        otherTotal,
        tax: promoTax(promotionTotal + otherTotal)
      };
    });
  }

  function renderRegistry() {
    const card = $('#directRegistryCard');
    const body = $('#directRegistryBody');
    const head = $('#directRegistryHead');
    if (!card || !body) return;

    const rows = settlementRegistry();
    if (!rows.length) {
      card.hidden = true;
      body.innerHTML = '';
      return;
    }
    card.hidden = false;

    if (head) {
      const registered = rows.filter(row => row.promotionCount || row.otherCount).length;
      head.textContent = state.week
        ? `${formatDate(state.week)}(수) 주 정산서 ${rows.length}장 · 등록된 정산서 ${registered}장`
        : `전체 정산서 ${rows.length}장 · 등록된 정산서 ${registered}장`;
    }

    const activeId = currentSettlement()?.id || '';
    body.innerHTML = rows.map(row => {
      const isActive = row.record.id === activeId;
      const has = row.promotionCount || row.otherCount;
      return `
      <tr class="${isActive ? 'direct-registry-active' : ''}">
        <td>${isActive ? '<strong>선택됨</strong>' : ''}</td>
        <td>${escapeHtml(formatDate(row.record.startDate))} ~ ${escapeHtml(formatDate(row.record.endDate))}${settlementRegionLabel(row.record) ? ` · ${escapeHtml(settlementRegionLabel(row.record))}` : ''}</td>
        <td>${escapeHtml(row.record.fileName || '-')}</td>
        <td class="weekly-amount-cell">${has || row.promotionCount ? `${formatNumber(row.promotionCount)}명 · ${formatNumber(row.promotionTotal)}` : '-'}</td>
        <td class="weekly-amount-cell">${has || row.otherCount ? `${formatNumber(row.otherCount)}명 · ${formatNumber(row.otherTotal)}` : '-'}</td>
        <td class="weekly-amount-cell">${has ? formatNumber(row.tax) : '-'}</td>
        <td>${isActive
        ? (has ? '' : '<span class="direct-registry-empty">미등록</span>')
        : `<button type="button" class="small-btn" data-direct-registry-pick="${escapeHtml(row.record.id)}">이 정산서 보기</button>`}</td>
      </tr>`;
    }).join('');
  }

  function legacyBuckets() {
    const out = [];
    ['promotion', 'other'].forEach(kind => {
      const blob = window.BremStorage?.directPayAdjustments?.getBlob?.(kind) || {};
      Object.entries(blob).forEach(([week, map]) => {
        const drivers = Object.keys(map || {});
        if (!drivers.length) return;
        const total = drivers.reduce((sum, id) => sum + Number(map[id]?.amount || 0), 0);
        out.push({ kind, week, count: drivers.length, total });
      });
    });
    return out.sort((a, b) => String(b.week).localeCompare(String(a.week)));
  }

  function renderLegacy() {
    const card = $('#directLegacyCard');
    const body = $('#directLegacyBody');
    const note = $('#directLegacyNote');
    const target = $('#directLegacyTarget');
    if (!card || !body) return;

    const all = legacyBuckets();
    if (!all.length) {
      card.hidden = true;
      body.innerHTML = '';
      if (note) { note.textContent = ''; note.hidden = true; }
      if (target) { target.textContent = ''; target.hidden = true; }
      return;
    }
    card.hidden = false;

    // 고른 주만 보여준다. 여러 주가 섞여 나오면 어느 주 금액인지 헷갈린다.
    const shown = state.week ? all.filter(item => item.week === state.week) : all;
    const others = state.week ? all.filter(item => item.week !== state.week) : [];

    if (shown.length) {
      body.innerHTML = shown.map(item => `
      <tr>
        <td>${escapeHtml(KINDS[item.kind].label)}</td>
        <td>${formatDate(item.week)}(수)</td>
        <td class="weekly-amount-cell">${formatNumber(item.count)}</td>
        <td class="weekly-amount-cell">${formatNumber(item.total)}</td>
        <td><button type="button" class="small-btn" data-direct-legacy-move="${escapeHtml(item.kind)}" data-week="${escapeHtml(item.week)}">이 정산서로 옮기기</button></td>
      </tr>`).join('');
    } else {
      body.innerHTML = `<tr><td colspan="5" class="empty">${escapeHtml(formatDate(state.week))}(수) 주에는 미지정 데이터가 없습니다.</td></tr>`;
    }

    // 다른 주 데이터를 그냥 감추면 있는 줄도 모르고 넘어간다. 남은 규모를 알려준다.
    if (note) {
      if (others.length) {
        const total = others.reduce((sum, item) => sum + item.total, 0);
        const weeks = [...new Set(others.map(item => item.week))]
          .sort().reverse().map(week => `${formatDate(week)}(수)`).join(', ');
        note.innerHTML = `다른 주에 미지정 데이터가 <strong>${formatNumber(others.length)}건</strong> 더 있습니다. 합계 <strong>${formatNumber(total)}</strong>원 · ${escapeHtml(weeks)} — 「전체 주」를 누르면 모두 보입니다.`;
        note.hidden = false;
      } else {
        note.textContent = '';
        note.hidden = true;
      }
    }

    // 「이 정산서로 옮기기」가 어디로 가는지 버튼 누르기 전에 보이게 한다.
    if (target) {
      const settlement = currentSettlement();
      if (settlement) {
        target.innerHTML = `옮길 대상 정산서: <strong>${escapeHtml(settlementOptionLabel(settlement))}</strong>${settlement.fileName ? ` · ${escapeHtml(settlement.fileName)}` : ''}`;
        target.hidden = false;
      } else {
        target.textContent = '옮길 대상 정산서가 없습니다. 먼저 정산서를 고르세요.';
        target.hidden = false;
      }
    }
  }

  async function moveLegacy(kind, week) {
    const settlement = currentSettlement();
    if (!settlement) {
      showToast('먼저 정산서를 선택하세요.');
      return;
    }
    const map = window.BremStorage?.directPayAdjustments?.getWeek?.(kind, week) || {};
    const entries = Object.entries(map).map(([driverId, entry]) => ({
      driverId,
      amount: entry?.amount,
      baeminId: entry?.baeminId,
      driverName: entry?.driverName,
      source: entry?.source
    }));
    if (!entries.length) {
      showToast('옮길 금액이 없습니다.');
      return;
    }
    const label = `${KINDS[kind].label} ${formatDate(week)} 주 ${entries.length}명`;
    if (!window.confirm(`${label}을(를) 선택한 정산서(${settlementOptionLabel(settlement)})로 옮길까요?\n\n같은 기사에 이미 등록된 금액이 있으면 덮어씁니다.`)) return;
    window.BremStorage.directSettlementAdjustments.applyEntries(kind, settlement.id, entries);
    window.BremStorage.directPayAdjustments.clearWeek(kind, week);
    renderApplied(kind);
    renderPromoTax();
    renderAppliedSummary();
    renderRegistry();
    renderLegacy();
    await flushAndToast(`${label} → ${formatDate(settlement.startDate)} 정산서로 이동`);
  }

  // --- ERP 프로모션 불러오기 -----------------------------------------------

  // 같은 정산서를 여러 번 저장한 경우가 실제로 있다(조건을 고쳐 다시 저장).
  // 둘 다 고르면 같은 기사 금액이 두 번 들어가므로, 최신 저장본만 기본으로 쓰고
  // 이전 저장본은 stale로 표시해 고를 때 경고한다.
  function erpChannelOf(item) {
    return item?.channel === 'direct' ? 'direct' : 'bro';
  }

  function erpChannelLabel(item) {
    return erpChannelOf(item) === 'direct' ? '직계약' : '브로';
  }

  function erpRowAttachAmount(row, savedItem) {
    return amountForSettlementPlatform(row, savedItem, state.platform);
  }

  function erpSavedResults() {
    const all = cachedApplyResults();
    const settlement = currentSettlement();
    if (!settlement) return [];
    const week = settlementWeek(settlement);
    const platform = state.erpPlatform;
    const matched = all.filter(item => {
      const itemWeek = weekStartKey(String(item.startDate || '').slice(0, 10) || week);
      if (itemWeek !== week) return false;
      const itemPlatform = String(item.platform || '').trim();
      if (!platform) return true;
      if (itemPlatform === platform) return true;
      // 합산 결과는 배민·쿠팡 정산서 탭에서도 보여 준다(1순위 배민 / 2순위 쿠팡).
      if (itemPlatform === 'combined' && (platform === 'baemin' || platform === 'coupang')) return true;
      return false;
    });

    const groups = new Map();
    matched.forEach(item => {
      // 채널을 키에 넣는다. 안 넣으면 지역명으로 대체될 때 브로/직계약 결과가
      // 같은 정산서로 묶여 한쪽이 "이전 계산본"으로 잘못 표시된다.
      const key = `${erpChannelOf(item)}|${item.platform}|${item.settlementId || item.region || item.id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });

    const annotated = [];
    groups.forEach(group => {
      group.sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
      group.forEach((item, index) => {
        annotated.push({ ...item, isStale: index > 0, siblingCount: group.length });
      });
    });
    return annotated.sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
  }

  // 선택한 결과들을 기사별로 합산하고, 적용 전에 알려야 할 위험을 함께 계산한다.
  function buildErpPlan() {
    const settlement = currentSettlement();
    const empty = {
      settlement: null, perDriver: new Map(), applicable: new Map(), selected: [],
      staleSelected: [], sameSettlementGroups: [], overlapDrivers: [],
      notInSettlement: [], notInSettlementAmount: 0,
      routedToSibling: [],
      overwriteExcel: [], droppedErp: [], droppedErpAmount: 0,
      skippedUnmatched: 0, total: 0
    };
    if (!settlement) return empty;

    const selected = erpSavedResults().filter(item => state.erpSelected.has(item.id));
    if (!selected.length) return { ...empty, settlement };

    const staleSelected = selected.filter(item => item.isStale);

    // 같은 정산서에서 2건 이상 골랐는지
    const bySettlement = new Map();
    selected.forEach(item => {
      const key = `${erpChannelOf(item)}|${item.platform}|${item.settlementId || item.region || item.id}`;
      if (!bySettlement.has(key)) bySettlement.set(key, []);
      bySettlement.get(key).push(item);
    });
    const sameSettlementGroups = [...bySettlement.values()].filter(g => g.length > 1);

    // 기사별 합산 + 몇 개 결과에 걸쳐 있는지
    const perDriver = new Map();
    let skippedUnmatched = 0;
    selected.forEach(item => {
      (Array.isArray(item.results) ? item.results : []).forEach(row => {
        const driverId = String(row.matchedRiderId || '').trim();
        const amount = erpRowAttachAmount(row, item);
        if (!driverId) { skippedUnmatched += 1; return; }
        if (!amount) return;
        const prev = perDriver.get(driverId)
          || { amount: 0, name: row.driverName || row.displayName || '', sources: [] };
        prev.amount += amount;
        prev.sources.push({ region: item.region || '', amount, resultId: item.id });
        perDriver.set(driverId, prev);
      });
    });

    const overlapDrivers = [...perDriver.entries()]
      .filter(([, info]) => info.sources.length > 1)
      .map(([driverId, info]) => ({ driverId, ...info }));

    // 직계약 정산서에 없는 기사는 적용해도 정산결과에 나오지 않는다.
    const settlementDriverIds = new Set(
      (Array.isArray(settlement.riders) ? settlement.riders : [])
        .map(rider => String(rider.matchedRiderId || '').trim())
        .filter(Boolean)
    );
    const notInSettlement = [...perDriver.entries()]
      .filter(([driverId]) => !settlementDriverIds.has(driverId))
      .map(([driverId, info]) => ({ driverId, ...info }));
    const notInSettlementAmount = notInSettlement.reduce((sum, item) => sum + item.amount, 0);

    // 정산서에 없는 기사는 저장하지 않는다. 저장해봐야 정산결과에는 안 나오면서
    // 프로모션원천세 합계만 부풀리기 때문이다.
    // 같은 주 배민 정산서가 두 장이고 기사가 양쪽에 있으면, 콜이 많은 쪽에만 붙인다.
    const routedToSibling = [];
    const applicable = new Map();
    [...perDriver.entries()].forEach(([driverId, info]) => {
      if (!settlementDriverIds.has(driverId)) return;
      const home = homeSettlementForDriver(settlement, driverId);
      if (home && home.id && home.id !== settlement.id) {
        routedToSibling.push({
          driverId,
          ...info,
          homeSettlementId: home.id,
          homeRegion: siblingRegionLabel(home)
        });
        return;
      }
      applicable.set(driverId, info);
    });

    // 엑셀로 직접 넣은 금액을 ERP가 덮어쓰게 되는 기사
    const applied = window.BremStorage?.directSettlementAdjustments?.getSettlement?.('promotion', settlement.id) || {};
    const overwriteExcel = [...applicable.keys()]
      .filter(driverId => applied[driverId] && applied[driverId].source !== 'erp')
      .map(driverId => ({
        driverId,
        name: applicable.get(driverId).name || driverName(driverId),
        prevAmount: Number(applied[driverId].amount || 0),
        nextAmount: applicable.get(driverId).amount
      }));

    // ERP 몫은 선택한 결과로 다시 쓰므로, 이번 선택에 없는 기존 ERP 적용분은 빠진다.
    // 조용히 사라지면 안 되니 미리 알린다.
    const keptIds = new Set([
      ...applicable.keys(),
      ...notInSettlement.map(item => item.driverId)
    ]);
    const routedIds = new Set(routedToSibling.map(item => item.driverId));
    const droppedErp = Object.entries(applied)
      .filter(([driverId, item]) => (
        item?.source === 'erp'
        && !keptIds.has(driverId)
        && !routedIds.has(driverId)
      ))
      .map(([driverId, item]) => ({
        driverId,
        name: item.driverName || driverName(driverId),
        amount: Number(item.amount || 0)
      }));
    const droppedErpAmount = droppedErp.reduce((sum, item) => sum + item.amount, 0);

    const total = [...applicable.values()].reduce((sum, info) => sum + info.amount, 0);

    return {
      settlement, perDriver, applicable, selected, staleSelected, sameSettlementGroups,
      overlapDrivers, notInSettlement, notInSettlementAmount, routedToSibling,
      overwriteExcel, droppedErp, droppedErpAmount, skippedUnmatched, total
    };
  }

  function renderErpPreview() {
    const box = $('#directErpPreview');
    if (!box) return;
    const plan = buildErpPlan();
    if (!plan.settlement || !plan.selected.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }

    const warnings = [];
    if (plan.sameSettlementGroups.length) {
      const names = plan.sameSettlementGroups
        .map(group => escapeHtml(settlementRegionLabel(group[0]) || group[0].settlementId || '-'))
        .join(', ');
      warnings.push(`같은 정산서에서 저장본을 2건 이상 선택했습니다 (${names}). 같은 기사 금액이 두 번 더해집니다.`);
    }
    if (plan.staleSelected.length) {
      warnings.push(`이전 저장본 ${plan.staleSelected.length}건이 선택돼 있습니다. 보통은 최신 저장본만 씁니다.`);
    }
    if (plan.overlapDrivers.length) {
      warnings.push(`기사 ${plan.overlapDrivers.length}명이 선택한 결과 여러 곳에 들어 있어 금액이 합산됩니다.`);
    }
    if (plan.notInSettlement.length) {
      const names = plan.notInSettlement
        .map(item => `${escapeHtml(item.name || '이름없음')} ${formatNumber(item.amount)}원`)
        .join(', ');
      warnings.push(`정산서에 없는 기사 ${plan.notInSettlement.length}명(${names})은 적용 때 확인을 눌러야 프로모션만 들어갑니다.`);
    }
    if (plan.routedToSibling.length) {
      const names = plan.routedToSibling
        .map(item => `${escapeHtml(item.name || '이름없음')} → ${escapeHtml(item.homeRegion || '다른 정산서')}`)
        .join(', ');
      warnings.push(`같은 주 다른 정산서에 붙일 기사 ${plan.routedToSibling.length}명(${names})은 여기서 빼 이중 등록을 막습니다.`);
    }
    if (plan.overwriteExcel.length) {
      warnings.push(`엑셀로 넣은 금액 ${plan.overwriteExcel.length}건을 ERP 금액이 덮어씁니다.`);
    }
    if (plan.droppedErp.length) {
      warnings.push(`전에 적용한 ERP 프로모션 ${plan.droppedErp.length}명(${formatNumber(plan.droppedErpAmount)}원)이 이번 선택에 없어 빠집니다. 같이 두려면 그 결과도 함께 선택하세요.`);
    }
    if (plan.skippedUnmatched) {
      warnings.push(`기사 매칭이 안 된 ${plan.skippedUnmatched}행은 제외됩니다.`);
    }

    box.hidden = false;
    box.innerHTML = `
      <p class="direct-erp-preview-head">적용 미리보기 · 기사 <strong>${formatNumber(plan.applicable.size)}</strong>명 · 합계 <strong>${formatNumber(plan.total)}</strong>원</p>
      ${warnings.length
        ? `<ul class="direct-erp-preview-warn">${warnings.map(text => `<li>${text}</li>`).join('')}</ul>`
        : '<p class="direct-erp-preview-ok">겹치거나 빠지는 기사 없이 깔끔하게 적용됩니다.</p>'}
    `;
  }

  function renderErpList() {
    const body = $('#directErpSavedRows');
    const summaryEl = $('#directErpSummary');
    if (!body) return;
    const settlement = currentSettlement();
    if (!settlement) {
      body.innerHTML = '<tr><td colspan="9" class="empty">정산서를 선택하세요.</td></tr>';
      if (summaryEl) summaryEl.textContent = '';
      renderErpPreview();
      return;
    }
    const results = erpSavedResults();
    const validIds = new Set(results.map(r => r.id));
    [...state.erpSelected].forEach(id => { if (!validIds.has(id)) state.erpSelected.delete(id); });

    if (!results.length) {
      body.innerHTML = `<tr><td colspan="9" class="empty">${formatDate(settlementWeek(settlement))} 주에 저장된 프로모션 적용 결과가 없습니다.</td></tr>`;
      if (summaryEl) summaryEl.textContent = '';
      const allChk = $('#directErpSelectAllChk');
      if (allChk) allChk.checked = false;
      renderErpPreview();
      return;
    }

    body.innerHTML = results.map(item => {
      const checked = state.erpSelected.has(item.id) ? 'checked' : '';
      const conditions = Array.isArray(item.selectedPromotionRuleNames) ? item.selectedPromotionRuleNames.join(', ') : '';
      const riderCount = item.summary?.riderCount ?? (Array.isArray(item.results) ? item.results.length : 0);
      const total = item.summary?.totalPromotionAmount ?? 0;
      const attachNote = String(item.platform || '') === 'combined'
        ? `<br><span class="hint">배민 ${formatNumber(item.summary?.baeminAttachTotal ?? total)} · 쿠팡 ${formatNumber(item.summary?.coupangAttachTotal ?? 0)}</span>`
        : '';
      const badge = item.isStale
        ? '<span class="direct-erp-badge stale">이전 저장본</span>'
        : (item.siblingCount > 1 ? '<span class="direct-erp-badge latest">최신</span>' : '-');
      return `
      <tr class="${item.isStale ? 'direct-erp-stale-row' : ''}">
        <td><input type="checkbox" data-erp-select="${escapeHtml(item.id)}" ${checked}></td>
        <td>${badge}</td>
        <td>${platformLabel(item.platform)}<span class="promotion-channel-badge ${erpChannelOf(item) === 'direct' ? 'is-direct' : 'is-bro'}">${escapeHtml(erpChannelLabel(item))}</span></td>
        <td>${escapeHtml(item.settlementLabel || formatDate(item.startDate))}</td>
        <td>${escapeHtml(settlementRegionLabel(item) || '-')}</td>
        <td class="weekly-amount-cell">${formatNumber(riderCount)}</td>
        <td class="weekly-amount-cell">${formatNumber(total)}${attachNote}</td>
        <td>${escapeHtml(conditions || '-')}</td>
        <td>${escapeHtml(String(item.savedAt || '').slice(0, 10))}</td>
      </tr>`;
    }).join('');

    if (summaryEl) {
      const staleCount = results.filter(item => item.isStale).length;
      summaryEl.innerHTML = `저장 결과 <strong>${results.length}</strong>건 · 선택 <strong>${state.erpSelected.size}</strong>건`
        + (staleCount ? ` · 이전 저장본 ${staleCount}건은 전체선택에서 제외됩니다` : '');
    }
    const allChk = $('#directErpSelectAllChk');
    const fresh = results.filter(item => !item.isStale);
    if (allChk) allChk.checked = fresh.length > 0 && fresh.every(r => state.erpSelected.has(r.id));
    renderErpPreview();
  }

  // 전체선택은 최신 저장본만 고른다. 이전 저장본까지 한 번에 켜지면 이중 합산이 된다.
  function toggleErpSelectAll(checked) {
    const results = erpSavedResults().filter(item => !item.isStale);
    if (checked) results.forEach(r => state.erpSelected.add(r.id));
    else results.forEach(r => state.erpSelected.delete(r.id));
    renderErpList();
  }

  function applyErp() {
    const settlement = currentSettlement();
    if (!settlement) {
      showToast('먼저 정산서를 선택하세요.');
      return;
    }
    if (!state.erpSelected.size) {
      showToast('적용할 저장 결과를 선택하세요.');
      return;
    }
    const plan = buildErpPlan();
    if (!plan.applicable.size && !plan.notInSettlement.length && !plan.droppedErp.length && !plan.routedToSibling.length) {
      showToast(plan.perDriver.size
        ? '선택한 결과에 적용할 프로모션 금액이 없습니다.'
        : '선택한 결과에 매칭된 기사·금액이 없습니다.');
      return;
    }

    const confirmLines = [];
    if (plan.sameSettlementGroups.length) {
      confirmLines.push(`· 같은 정산서 저장본을 ${plan.sameSettlementGroups.length}곳에서 2건 이상 선택했습니다. 금액이 두 번 더해집니다.`);
    }
    if (plan.staleSelected.length) {
      confirmLines.push(`· 이전 저장본 ${plan.staleSelected.length}건이 포함돼 있습니다.`);
    }
    if (plan.overlapDrivers.length) {
      confirmLines.push(`· 기사 ${plan.overlapDrivers.length}명은 여러 결과에 있어 합산됩니다.`);
    }
    if (plan.overwriteExcel.length) {
      confirmLines.push(`· 엑셀로 넣은 금액 ${plan.overwriteExcel.length}건을 덮어씁니다.`);
    }
    if (plan.droppedErp.length) {
      confirmLines.push(`· 전에 적용한 ERP 프로모션 ${plan.droppedErp.length}명(${formatNumber(plan.droppedErpAmount)}원)이 빠집니다.`);
    }
    if (plan.routedToSibling.length) {
      confirmLines.push(`· 같은 주 다른 정산서에 붙일 기사 ${plan.routedToSibling.length}명은 이 정산서에서 빼 이중 등록을 막습니다.`);
    }

    const summaryLine = `기사 ${formatNumber(plan.applicable.size)}명 · 합계 ${formatNumber(plan.total)}원을 이 정산서에 등록합니다.`;
    const warningBlock = confirmLines.length
      ? `\n\n확인이 필요한 내용:\n${confirmLines.join('\n')}`
      : '';
    const proceed = window.confirm(`${summaryLine}${warningBlock}\n\n이 금액으로 등록할까요?`);
    if (!proceed) return;

    // 정산서에 없는 기사는 한 명씩 넣기/빼기를 고르게 한다.
    // 예) 포항북A 정산서에 없는 기사는 남A 정산서에 넣어야 하므로 여기선 빼둔다.
    if (plan.notInSettlement.length) {
      openErpNotInDialog(settlement, plan);
      return;
    }
    commitErp(settlement, plan, []);
  }

  // 선택을 실제 저장에 반영한다. promoOnlyList = 정산서에 없지만 이번에 '프로모션만' 넣기로 고른 기사.
  async function commitErp(settlement, plan, promoOnlyList) {
    if (!settlement || !plan) return;
    const included = Array.isArray(promoOnlyList) ? promoOnlyList : [];

    // ERP 몫은 선택한 결과로 매번 다시 쓴다. 그래야 여러 번 눌러도 금액이 쌓이지 않는다.
    // 엑셀로 넣은 금액은 이번 ERP 대상이 아닌 한 그대로 둔다.
    const store = window.BremStorage.directSettlementAdjustments;
    const includedIds = new Set(included.map(item => item.driverId));
    // 이번에 '넣기'로 고르지 않은, 정산서에 없는 기사 = 뺀 사람. 그 사람의 기존 ERP 몫은 남긴다.
    const declinedIds = new Set(
      plan.notInSettlement.filter(item => !includedIds.has(item.driverId)).map(item => item.driverId)
    );

    const erpEntries = [...plan.applicable.entries(), ...included.map(item => [item.driverId, item])].map(([driverId, info]) => {
      const driver = window.BremStorage?.drivers?.getById?.(driverId);
      const bulk = window.BremDirectAdjustmentBulk;
      return {
        driverId,
        amount: info.amount,
        baeminId: bulk?.driverIdForMatch?.(driver, 'baemin') || driver?.baeminId || '',
        // 쿠팡ID는 저장된 필드가 아니라 이름+연락처 뒤 4자리로 계산된 값을 넣는다.
        coupangId: bulk?.driverIdForMatch?.(driver, 'coupang') || driver?.coupangId || '',
        driverName: info.name || driverName(driverId),
        source: 'erp'
      };
    });

    // 지울 줄은 서버 최신값에서 고른다. 다른 탭에서 그 사이 넣은 엑셀 프로모션이 지워지지 않게.
    store.applyEntries('promotion', settlement.id, erpEntries, {
      dropWhere: (item, driverId) => item?.source === 'erp' && !declinedIds.has(driverId)
    });
    renderApplied('promotion');
    renderPromoTax();
    renderAppliedSummary();
    renderErpPreview();
    renderRegistry();
    const excludedCount = plan.notInSettlement.length - included.length;
    const savedCount = plan.applicable.size + included.length;
    const savedTotal = plan.total + included.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    let message = `ERP 프로모션 ${savedCount}명 · ${formatNumber(savedTotal)}원 적용 완료`;
    if (included.length) message += ` · 정산서에 없는 ${included.length}명은 프로모션만 넣음`;
    if (excludedCount) message += ` · 정산서에 없는 ${excludedCount}명은 빼둠`;
    if (plan.skippedUnmatched) message += ` · 미매칭 ${plan.skippedUnmatched}행 제외`;
    await flushAndToast(message);
  }

  // --- 정산서에 없는 기사 넣기/빼기 선택 모달 --------------------------------
  let erpNotInPending = null;

  function erpNotInDialogEls() {
    return {
      dialog: $('#directErpNotInDialog'),
      list: $('#directErpNotInList'),
      hint: $('#directErpNotInHint'),
      allBtn: $('#directErpNotInAllBtn'),
      noneBtn: $('#directErpNotInNoneBtn'),
      apply: $('#directErpNotInApplyBtn'),
      cancel: $('#directErpNotInCancelBtn')
    };
  }

  function renderErpNotInHint() {
    const els = erpNotInDialogEls();
    if (!els.list || !els.hint) return;
    const boxes = [...els.list.querySelectorAll('input[type="checkbox"][data-notin-id]')];
    const checked = boxes.filter(box => box.checked);
    const amount = checked.reduce((sum, box) => sum + Number(box.dataset.amount || 0), 0);
    els.hint.textContent = `넣기 ${checked.length}명 · 빼기 ${boxes.length - checked.length}명 · 넣는 금액 ${formatNumber(amount)}원`;
  }

  function openErpNotInDialog(settlement, plan) {
    const els = erpNotInDialogEls();
    // 모달이 없으면(구버전 HTML) 통째로 넣을지 한 번만 묻는 예전 방식으로 떨어뜨린다.
    if (!els.dialog || !els.list) {
      const ok = window.confirm(`정산서에 없는 기사 ${plan.notInSettlement.length}명을 프로모션만 넣을까요?`);
      if (!ok && !plan.applicable.size && !plan.droppedErp.length) {
        showToast('정산서에 없는 기사 프로모션 넣기를 취소했습니다.');
        return;
      }
      commitErp(settlement, plan, ok ? plan.notInSettlement : []);
      return;
    }
    els.list.innerHTML = plan.notInSettlement.map(item => {
      const promo = Math.round(Number(item.amount || 0));
      const tax = Math.floor(promo * 0.033);
      const name = escapeHtml(item.name || driverName(item.driverId));
      return `<label class="direct-erp-notin-row">
        <input type="checkbox" data-notin-id="${escapeHtml(item.driverId)}" data-amount="${promo}">
        <span class="direct-erp-notin-name">${name}</span>
        <span class="direct-erp-notin-amt">프로모션 ${formatNumber(promo)}원 · 원천세 ${formatNumber(tax)}원 · 총지급 ${formatNumber(promo - tax)}원</span>
      </label>`;
    }).join('');
    erpNotInPending = { settlement, plan };
    renderErpNotInHint();
    if (typeof els.dialog.showModal === 'function') els.dialog.showModal();
    else els.dialog.setAttribute('open', '');
  }

  function closeErpNotInDialog() {
    const els = erpNotInDialogEls();
    erpNotInPending = null;
    if (els.dialog?.open && typeof els.dialog.close === 'function') els.dialog.close();
    else els.dialog?.removeAttribute('open');
  }

  function confirmErpNotInDialog() {
    if (!erpNotInPending) { closeErpNotInDialog(); return; }
    const { settlement, plan } = erpNotInPending;
    const els = erpNotInDialogEls();
    const checkedIds = new Set(
      [...(els.list?.querySelectorAll('input[type="checkbox"][data-notin-id]:checked') || [])]
        .map(box => box.dataset.notinId)
    );
    const promoOnlyList = plan.notInSettlement.filter(item => checkedIds.has(item.driverId));
    if (!promoOnlyList.length && !plan.applicable.size && !plan.droppedErp.length) {
      showToast('넣을 기사를 고르지 않아 적용을 멈췄습니다.');
      return;
    }
    closeErpNotInDialog();
    commitErp(settlement, plan, promoOnlyList);
  }

  function setAllErpNotIn(checked) {
    const els = erpNotInDialogEls();
    els.list?.querySelectorAll('input[type="checkbox"][data-notin-id]')
      .forEach(box => { box.checked = checked; });
    renderErpNotInHint();
  }

  // --- 지역별 현황 ----------------------------------------------------------

  function weekDirectSettlements(week) {
    const key = String(week || '').slice(0, 10);
    return cachedDirectSettlements().filter(record => !key || settlementWeek(record) === key);
  }

  function buildHomeIndex(settlements) {
    const index = new Map();
    settlements.forEach(record => {
      const week = settlementWeek(record);
      const plat = String(record.platform || '');
      const callsByDriver = new Map();
      (Array.isArray(record.riders) ? record.riders : []).forEach(rider => {
        const id = String(rider.matchedRiderId || '').trim();
        if (!id) return;
        callsByDriver.set(id, (callsByDriver.get(id) || 0) + Math.round(Number(rider.weeklyOrderCount || 0)));
      });
      callsByDriver.forEach((calls, driverId) => {
        const mapKey = `${week}|${plat}|${driverId}`;
        const prev = index.get(mapKey);
        if (!prev
          || calls > prev.calls
          || (calls === prev.calls && String(record.id) < String(prev.record.id))) {
          index.set(mapKey, { record, calls });
        }
      });
    });
    return index;
  }

  function homeSettlementInWeek(week, platform, driverId) {
    const list = weekDirectSettlements(week).filter(record => String(record.platform || '') === platform);
    let best = null;
    list.forEach(record => {
      if (!riderOnSettlement(record, driverId)) return;
      const cand = { record, calls: riderCallsOnSettlement(record, driverId) };
      if (!best
        || cand.calls > best.calls
        || (cand.calls === best.calls && String(record.id) < String(best.record.id))) {
        best = cand;
      }
    });
    return best?.record || null;
  }

  function legacyAttachAmount(row, item, platform) {
    const total = Math.round(Number(row?.totalPromotionAmount || 0));
    if (!total) return 0;
    const itemPlatform = String(item?.platform || '').trim();
    if (itemPlatform !== 'combined') {
      return itemPlatform === platform ? total : 0;
    }
    const source = String(row.assignmentSource || '').trim();
    if (platform === 'coupang') {
      return (source === '배민' || source === '쿠팡+배민') ? 0 : total;
    }
    return source === '쿠팡' ? 0 : total;
  }

  // 정산등록에 넣는 금액. 합산은 배민 1순위·쿠팡 2순위와 같은 함수를 쓴다.
  function amountForSettlementPlatform(row, item, platform) {
    const total = Math.round(Number(row?.totalPromotionAmount || 0));
    if (!total) return 0;
    const target = String(platform || '').trim();
    const itemPlatform = String(item?.platform || '').trim();
    if (itemPlatform !== 'combined') return itemPlatform === target ? total : 0;
    const resolver = window.BremPromotionApply?.resolveCombinedRowAttachAmount;
    if (typeof resolver === 'function') return Math.round(Number(resolver(row, target) || 0));
    return legacyAttachAmount(row, item, target);
  }

  function attachAmountForPlatform(row, item, platform) {
    return amountForSettlementPlatform(row, item, platform);
  }

  function compactRegionLabel(item) {
    const raw = String(item?.settlementLabel || item?.region || '').trim();
    const cleaned = raw
      .replace(/주식회사\s*119컴퍼니_?/g, '')
      .replace(/주식회사119컴퍼니_?/g, '')
      .replace(/_DP\d+.*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    const hits = cleaned.match(/포항북A|포항남B|포항중앙(?:\(Z\))?|양산[동서남북중]?[부A-Z]?|울산남A|울산동A|울산북필드[AB]|울산중필드A|울주A|창원|남구서부|남구|북구|동구|서부|포항/g) || [];
    const uniq = [...new Set(hits)];
    if (uniq.length > 1) return uniq.join(' · ');
    if (uniq[0] && cleaned.length > 28) return uniq[0];
    return cleaned.slice(0, 42) || '지역없음';
  }

  function missionSlaNames(item) {
    return new Set((Array.isArray(item?.slaMissions) ? item.slaMissions : []).filter(Boolean));
  }

  function missionParts(item) {
    const paid = (Array.isArray(item?.results) ? item.results : [])
      .filter(row => Math.round(Number(row.totalPromotionAmount || 0)) > 0);
    const slaNames = missionSlaNames(item);
    const ruleSla = slaRuleNames();
    const slaAll = item?.slaApplyAll === true;
    const byName = new Map();
    paid.forEach(row => {
      const name = String(row.ruleName || '').trim() || '미션없음';
      const cur = byName.get(name) || { count: 0, amount: 0, slaCount: 0 };
      cur.count += 1;
      cur.amount += Math.round(Number(row.totalPromotionAmount || 0));
      if (row.slaApply === true || slaAll || slaNames.has(name) || ruleSla.has(name)) cur.slaCount += 1;
      byName.set(name, cur);
    });
    if (byName.size) {
      return [...byName.entries()]
        .sort((a, b) => b[1].amount - a[1].amount)
        .map(([name, info]) => ({
          name,
          count: info.count,
          slaCount: info.slaCount,
          slaAll: info.slaCount > 0 && info.slaCount === info.count
        }));
    }
    const names = Array.isArray(item?.selectedPromotionRuleNames) ? item.selectedPromotionRuleNames.filter(Boolean) : [];
    return names.map(name => ({
      name,
      count: 0,
      slaCount: slaAll || slaNames.has(name) || ruleSla.has(name) ? 1 : 0,
      slaAll: slaAll || slaNames.has(name) || ruleSla.has(name)
    }));
  }

  function formatMissionPart(part) {
    const label = part.count ? `${part.name} ${part.count}명` : part.name;
    if (!part.slaCount) return label;
    return part.slaAll || !part.count ? `${label} SLA시간` : `${label} SLA ${part.slaCount}명`;
  }

  function missionSummary(item) {
    const parts = missionParts(item);
    return parts.length ? parts.map(formatMissionPart).join(' · ') : '-';
  }

  function formatMissionHtml(parts) {
    if (!parts.length) return '<span class="direct-region-muted">-</span>';
    return `<div class="direct-region-missions">${parts.map(part => {
      const tag = part.slaCount
        ? `<span class="promotion-sla-tag">${escapeHtml(part.slaAll || !part.count ? 'SLA시간' : `SLA ${part.slaCount}명`)}</span>`
        : '';
      return `<span class="direct-region-mission"><b>${escapeHtml(part.name)}</b>${part.count ? `<em>${formatNumber(part.count)}명</em>` : ''}${tag}</span>`;
    }).join('')}</div>`;
  }

  function missionSummaryHtml(item) {
    return formatMissionHtml(missionParts(item));
  }

  function latestDirectApplyResults(week) {
    const all = cachedApplyResultsRaw();
    const matched = all.filter(item => {
      if (String(item.channel || '') !== 'direct') return false;
      const itemWeek = weekStartKey(String(item.startDate || '').slice(0, 10));
      if (week && itemWeek !== week) return false;
      return true;
    });
    const groups = new Map();
    matched.forEach(item => {
      const key = `${item.platform}|${item.settlementId || item.region || item.id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });
    const latest = [];
    groups.forEach(group => {
      group.sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
      latest.push(group[0]);
    });
    return latest.sort((a, b) => compactRegionLabel(a).localeCompare(compactRegionLabel(b), 'ko'));
  }

  function buildRegionReport(week) {
    const key = String(week || '').slice(0, 10);
    const applies = latestDirectApplyResults(key);
    const weekAll = weekDirectSettlements(key);
    const homeIndex = buildHomeIndex(weekAll);
    const byPlat = {
      baemin: weekAll.filter(record => String(record.platform || '') === 'baemin'),
      coupang: weekAll.filter(record => String(record.platform || '') === 'coupang')
    };
    const counted = new Set();
    const rows = applies.map(item => {
      const itemWeek = weekStartKey(String(item.startDate || '').slice(0, 10) || key);
      const paid = (Array.isArray(item.results) ? item.results : [])
        .filter(row => Math.round(Number(row.totalPromotionAmount || 0)) > 0);
      const applyAmount = paid.reduce((sum, row) => sum + Math.round(Number(row.totalPromotionAmount || 0)), 0);
      const applyDrivers = new Set(paid.map(row => String(row.matchedRiderId || '').trim()).filter(Boolean));
      let registerAmount = 0;
      const registerDrivers = new Set();
      const parts = missionParts(item);
      paid.forEach(row => {
        const driverId = String(row.matchedRiderId || '').trim();
        if (!driverId) return;
        ['baemin', 'coupang'].forEach(plat => {
          const expect = attachAmountForPlatform(row, item, plat);
          if (!expect) return;
          const home = homeIndex.get(`${itemWeek}|${plat}|${driverId}`)?.record || null;
          const targets = home ? [home] : (byPlat[plat] || []);
          targets.forEach(target => {
            const got = promoAmountOf(target.id, driverId);
            if (!got) return;
            const mark = `${target.id}|${driverId}`;
            if (counted.has(mark)) return;
            counted.add(mark);
            registerAmount += got;
            registerDrivers.add(driverId);
          });
        });
      });
      return {
        week: itemWeek,
        region: compactRegionLabel(item),
        platform: item.platform,
        mission: parts.length ? parts.map(formatMissionPart).join(' · ') : '-',
        missionHtml: formatMissionHtml(parts),
        applyCount: applyDrivers.size || paid.length,
        applyAmount,
        registerCount: registerDrivers.size,
        registerAmount,
        gap: registerAmount - applyAmount
      };
    });

    const leftoverByKey = new Map();
    weekAll.forEach(record => {
      const map = promoMapForSettlement(record.id);
      Object.entries(map).forEach(([driverId, entry]) => {
        const mark = `${record.id}|${driverId}`;
        const amount = Math.round(Number(entry?.amount || 0));
        if (!amount || counted.has(mark)) return;
        const region = compactRegionLabel({ region: settlementRegionLabel(record), settlementLabel: settlementRegionLabel(record) || record.id });
        const leftoverKey = `${settlementWeek(record)}|${record.platform}|${region}`;
        const cur = leftoverByKey.get(leftoverKey) || {
          week: settlementWeek(record),
          region,
          platform: record.platform,
          mission: '수기·엑셀 등록',
          applyCount: 0,
          applyAmount: 0,
          registerCount: 0,
          registerAmount: 0,
          leftover: true
        };
        cur.registerCount += 1;
        cur.registerAmount += amount;
        leftoverByKey.set(leftoverKey, cur);
      });
    });
    leftoverByKey.forEach(row => {
      row.gap = row.registerAmount - row.applyAmount;
      rows.push(row);
    });

    return {
      week: key,
      rows,
      applyAmount: rows.reduce((sum, row) => sum + row.applyAmount, 0),
      applyCount: rows.reduce((sum, row) => sum + row.applyCount, 0),
      registerAmount: rows.reduce((sum, row) => sum + row.registerAmount, 0),
      registerCount: rows.reduce((sum, row) => sum + row.registerCount, 0)
    };
  }

  function weeksForRegionReport() {
    const weeks = new Set();
    cachedApplyResults().forEach(item => {
      if (String(item.channel || '') !== 'direct') return;
      const week = weekStartKey(String(item.startDate || '').slice(0, 10));
      if (week) weeks.add(week);
    });
    weekDirectSettlements('').forEach(record => {
      const week = settlementWeek(record);
      if (week) weeks.add(week);
    });
    return [...weeks].sort((a, b) => b.localeCompare(a));
  }

  function renderRegionReport() {
    const body = $('#directRegionReportBody');
    const summaryEl = $('#directRegionReportSummary');
    if (!body) return;
    renderWeekButton();
    const weeks = state.week ? [state.week] : weeksForRegionReport();
    const reports = weeks.map(week => buildRegionReport(week)).filter(report => report.rows.length);
    body.dataset.filled = '1';
    if (!reports.length) {
      body.innerHTML = '<tr><td colspan="7" class="empty">이 주에 직계약 프로모션 적용·등록이 없습니다.</td></tr>';
      if (summaryEl) {
        summaryEl.textContent = state.week
          ? `${formatDate(state.week)}(수) 주 · 표시할 지역이 없습니다.`
          : '표시할 지역이 없습니다.';
      }
      return;
    }
    const applyAmount = reports.reduce((sum, report) => sum + report.applyAmount, 0);
    const registerAmount = reports.reduce((sum, report) => sum + report.registerAmount, 0);
    const rowCount = reports.reduce((sum, report) => sum + report.rows.length, 0);
    if (summaryEl) {
      const weekNote = state.week ? `${formatDate(state.week)}(수) 주` : `전체 ${reports.length}주`;
      summaryEl.innerHTML = `${weekNote} · 지역 <strong>${rowCount}</strong>곳 · 적용 <strong>${formatNumber(applyAmount)}</strong>원 · 정산등록 <strong>${formatNumber(registerAmount)}</strong>원`
        + (applyAmount === registerAmount
          ? ' · <span class="direct-region-ok">금액 일치</span>'
          : ` · <span class="direct-region-gap">차이 ${formatNumber(registerAmount - applyAmount)}원</span>`);
    }
    body.innerHTML = reports.flatMap(report => report.rows.map(row => {
      const gapClass = row.gap ? 'direct-region-gap' : 'direct-region-ok';
      const amountHtml = (count, amount) => (count || amount)
        ? `<strong>${formatNumber(amount)}원</strong><small>${formatNumber(count)}명</small>`
        : '-';
      const missionHtml = row.leftover
        ? `<span class="direct-region-mission is-extra">${escapeHtml(row.mission)}</span>`
        : (row.missionHtml || '<span class="direct-region-muted">-</span>');
      return `<tr>
        <td class="direct-region-week">${escapeHtml(formatDate(row.week))}<small>수~화</small></td>
        <td class="direct-region-name"><strong>${escapeHtml(row.region)}</strong></td>
        <td class="direct-region-plat">${escapeHtml(platformLabel(row.platform))}</td>
        <td class="direct-region-mission-cell">${missionHtml}</td>
        <td class="direct-region-num">${amountHtml(row.applyCount, row.applyAmount)}</td>
        <td class="direct-region-num">${amountHtml(row.registerCount, row.registerAmount)}</td>
        <td class="direct-region-num ${gapClass}">${row.gap ? formatNumber(row.gap) : '0'}</td>
      </tr>`;
    })).join('');
  }

  // --- 이벤트 --------------------------------------------------------------

  function renderAll() {
    const ownsPass = !renderPass;
    if (ownsPass) beginRenderPass();
    try {
      document.querySelectorAll('#promotion-settlement [data-direct-id-label]')
        .forEach(el => { el.textContent = idLabel(); });
      renderSettlementPicker();
      renderPreview('other');
      renderPreview('promotion');
      renderApplied('other');
      renderApplied('promotion');
      renderPromoTax();
      renderAppliedSummary();
      renderRegistry();
      renderLegacy();
      renderErpList();
      syncAdjustView();
      if (state.viewMode === 'region') scheduleRegionReport();
    } finally {
      if (ownsPass) endRenderPass();
    }
  }

  function bindEvents() {
    if (bindEvents.bound) return;
    bindEvents.bound = true;

    Object.values(KINDS).forEach(cfg => {
      $(cfg.file)?.addEventListener('change', event => handleFileChange(cfg.key, event.target.files?.[0] || null));
      $(cfg.paste)?.addEventListener('click', () => openPasteDialog(cfg.key));
      $(cfg.apply)?.addEventListener('click', () => applyPending(cfg.key));
      $(cfg.clearPending)?.addEventListener('click', () => clearPending(cfg.key));
      $(cfg.retry)?.addEventListener('click', () => retryMatch(cfg.key));
      if (cfg.clearAll) $(cfg.clearAll)?.addEventListener('click', () => clearAllApplied(cfg.key));
    });

    const pasteEls = pasteDialogEls();
    pasteEls.submit?.addEventListener('click', () => { void handlePasteSubmit(); });
    pasteEls.cancel?.addEventListener('click', () => closePasteDialog());
    pasteEls.dialog?.addEventListener('cancel', event => {
      event.preventDefault();
      closePasteDialog();
    });
    // Ctrl/Cmd+Enter 로 바로 미리보기
    pasteEls.input?.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        void handlePasteSubmit();
      }
    });

    $('#directAdjustSettlementSelect')?.addEventListener('change', event => {
      state.settlementId = event.target.value || '';
      state.erpSelected.clear();
      state.pending.other = null;
      state.pending.promotion = null;
      renderAll();
    });

    $('#directAdjustWeekPrevBtn')?.addEventListener('click', () => shiftWeek(-1));
    $('#directAdjustWeekNextBtn')?.addEventListener('click', () => shiftWeek(1));
    $('#directAdjustWeekAllBtn')?.addEventListener('click', () => setWeek(''));
    $('#directAdjustRegisterTabBtn')?.addEventListener('click', () => setAdjustView('register'));
    $('#directAdjustRegionTabBtn')?.addEventListener('click', () => setAdjustView('region'));
    $('#directRegionWeekPrevBtn')?.addEventListener('click', () => shiftWeek(-1));
    $('#directRegionWeekNextBtn')?.addEventListener('click', () => shiftWeek(1));
    $('#directRegionWeekAllBtn')?.addEventListener('click', () => setWeek(''));
    $('#directRegionReloadBtn')?.addEventListener('click', () => {
      void (async () => {
        await window.BremStorage?.ensureSectionLoaded?.('promotion-settlement');
        const body = $('#directRegionReportBody');
        if (body) delete body.dataset.filled;
        scheduleRegionReport();
        showToast('지역별 현황을 다시 계산했습니다.');
      })();
    });

    $('#directErpPlatformFilter')?.addEventListener('change', event => {
      state.erpPlatform = event.target.value || '';
      renderErpList();
    });
    $('#directErpSelectAllBtn')?.addEventListener('click', () => toggleErpSelectAll(true));
    $('#directErpSelectAllChk')?.addEventListener('change', event => toggleErpSelectAll(event.target.checked));
    $('#directErpApplyBtn')?.addEventListener('click', applyErp);
    $('#directErpWeekAutoBtn')?.addEventListener('click', () => { void registerWeekPromotions(); });
    $('#directOtherWeekBulkBtn')?.addEventListener('click', () => openOtherWeekDialog());
    const otherWeekEls = otherWeekDialogEls();
    otherWeekEls.next?.addEventListener('click', () => { void otherWeekPreview(); });
    otherWeekEls.apply?.addEventListener('click', () => { void otherWeekApply(); });
    otherWeekEls.cancel?.addEventListener('click', () => closeOtherWeekDialog());
    otherWeekEls.dialog?.addEventListener('cancel', event => { event.preventDefault(); closeOtherWeekDialog(); });
    const weekAutoEls = weekAutoDialogEls();
    weekAutoEls.apply?.addEventListener('click', () => closeWeekAutoDialog(true));
    weekAutoEls.cancel?.addEventListener('click', () => closeWeekAutoDialog(false));
    weekAutoEls.dialog?.addEventListener('cancel', event => {
      event.preventDefault();
      closeWeekAutoDialog(false);
    });

    const notInEls = erpNotInDialogEls();
    notInEls.apply?.addEventListener('click', () => confirmErpNotInDialog());
    notInEls.cancel?.addEventListener('click', () => closeErpNotInDialog());
    notInEls.allBtn?.addEventListener('click', () => setAllErpNotIn(true));
    notInEls.noneBtn?.addEventListener('click', () => setAllErpNotIn(false));
    notInEls.dialog?.addEventListener('cancel', event => { event.preventDefault(); closeErpNotInDialog(); });
    notInEls.list?.addEventListener('change', event => {
      if (event.target.closest('input[type="checkbox"][data-notin-id]')) renderErpNotInHint();
    });

    const section = document.getElementById('promotion-settlement');
    section?.addEventListener('change', event => {
      const erpChk = event.target.closest('[data-erp-select]');
      if (erpChk) {
        const id = erpChk.dataset.erpSelect;
        if (erpChk.checked) state.erpSelected.add(id);
        else state.erpSelected.delete(id);
        renderErpList();
        return;
      }
      const select = event.target.closest('[data-direct-adj-driver]');
      if (!select) return;
      const kind = select.dataset.directAdjDriver;
      const index = Number(select.dataset.rowIndex);
      const parsed = state.pending[kind];
      if (!parsed || !parsed.rows[index]) return;
      parsed.rows[index] = window.BremDirectAdjustmentBulk.applyManualDriverToRow(parsed.rows[index], select.value, driversList(), state.platform);
      renderPreview(kind);
    });

    section?.addEventListener('click', event => {
      const pickBtn = event.target.closest('[data-direct-registry-pick]');
      if (pickBtn) {
        state.settlementId = pickBtn.dataset.directRegistryPick || '';
        state.erpSelected.clear();
        state.pending.other = null;
        state.pending.promotion = null;
        renderAll();
        return;
      }
      const moveBtn = event.target.closest('[data-direct-legacy-move]');
      if (moveBtn) {
        moveLegacy(moveBtn.dataset.directLegacyMove, moveBtn.dataset.week);
        return;
      }
      const removeBtn = event.target.closest('[data-direct-adj-remove]');
      if (!removeBtn) return;
      const kind = removeBtn.dataset.directAdjRemove;
      const driverId = removeBtn.dataset.driverId;
      if (!window.confirm('이 기사의 적용 금액을 삭제할까요?')) return;
      removeApplied(kind, driverId);
    });
  }

  async function refresh(platform) {
    if (!$('#directAdjustCard')) return;
    const next = platform === 'coupang' ? 'coupang' : 'baemin';
    if (next !== state.platform) {
      state.platform = next;
      state.settlementId = '';
      if (state.viewMode !== 'region') state.week = '';
      state.erpSelected.clear();
      state.pending.other = null;
      state.pending.promotion = null;
    }
    bindEvents();
    await window.BremStorage?.ensureSectionLoaded?.('promotion-settlement');
    beginRenderPass();
    try {
      if (!(state.viewMode === 'region' && !state.week)) ensureWeek();
      driverOptionsCache = '';
      const erpFilter = $('#directErpPlatformFilter');
      if (erpFilter && !erpFilter.dataset.userTouched) {
        erpFilter.value = state.platform;
        state.erpPlatform = state.platform;
      }
      renderAll();
    } finally {
      endRenderPass();
    }
  }

  function promoIdentityValues(row, platform) {
    return platform === 'coupang'
      ? [row?.coupangLoginKey, row?.displayName, row?.originalName]
      : [row?.baeminUserId];
  }

  // 일괄등록과 같다. 쿠팡은 이름+전화 뒤 4자리, 배민은 배민ID.
  // 정산서에 적힌 같은 ID도 기사로 연결한다.
  function resolveWeekDriver(row, platform, sheetRiders) {
    const drivers = driversList();
    const bulk = window.BremDirectAdjustmentBulk;
    const storedId = String(row?.matchedRiderId || '').trim();
    const stored = drivers.find(item => item.id === storedId) || null;
    const label = platform === 'coupang' ? '쿠팡ID' : '배민ID';
    const nameOf = row?.displayName || row?.driverName || '';
    const dedicated = platform === 'coupang' ? [row?.coupangLoginKey] : [row?.baeminUserId];
    const extra = stored ? [] : (platform === 'coupang' ? [row?.displayName, row?.originalName] : []);
    let idMatch = null;
    if (typeof bulk?.matchRow === 'function') {
      for (const raw of [...dedicated, ...extra]) {
        const text = String(raw || '').trim();
        if (!text) continue;
        const found = bulk.matchRow(text, drivers, platform, { settlementRiders: sheetRiders });
        if (found?.status === 'duplicate') {
          return { ok: false, name: nameOf || text, conflict: `${text} 와 같은 ID의 기사가 여러 명입니다` };
        }
        if (found?.status === 'matched' && found.driverId) {
          idMatch = found;
          break;
        }
      }
    }
    if (stored && idMatch && stored.id !== idMatch.driverId) {
      return {
        ok: false,
        name: nameOf || stored.name || idMatch.driverName || '',
        conflict: `적용 기사 ${stored.name || storedId} 와 ${label} ${idMatch.driverName || idMatch.driverId} 가 다릅니다`
      };
    }
    if (idMatch) {
      return {
        ok: true,
        driverId: idMatch.driverId,
        name: idMatch.driverName || stored?.name || nameOf,
        how: label
      };
    }
    if (stored) {
      return { ok: true, driverId: stored.id, name: stored.name || nameOf, how: '적용기사' };
    }
    const shown = promoIdentityValues(row, platform).map(value => String(value || '').trim()).find(Boolean) || nameOf || '이름없음';
    return { ok: false, name: shown, conflict: '' };
  }

  function targetSheetForResult(item, platform, sheets) {
    const explicit = platform === 'coupang'
      ? String(item?.coupangSettlementId || '').trim()
      : String(item?.baeminSettlementId || '').trim();
    const settlementId = String(item?.settlementId || '').trim();
    let id = explicit;
    if (!id && String(item?.platform || '') === platform) id = settlementId;
    if (!id && item?.platform === 'combined' && settlementId.includes('|')) {
      const [coupangId, baeminId] = settlementId.split('|');
      id = platform === 'coupang' ? coupangId : baeminId;
    }
    if (!id) return null;
    return sheets.find(sheet => sheet.id === id && sheet.platform === platform) || null;
  }

  // 이번 주 직계약 프로모션 적용(최신 저장본)을 배민·쿠팡 정산서에 1원 단위로 나눈다.
  function buildWeekAutoRegisterPlan(week) {
    const key = weekStartKey(String(week || '').slice(0, 10));
    const results = latestDirectApplyResults(key);
    const settlements = weekDirectSettlements(key)
      .filter(record => record.platform === 'baemin' || record.platform === 'coupang');
    const byPlat = { baemin: [], coupang: [] };
    settlements.forEach(record => {
      if (byPlat[record.platform]) byPlat[record.platform].push(record);
    });

    const buckets = new Map();
    const unplaced = [];
    const conflicts = [];
    const splitGaps = [];
    const overlap = [];
    const expected = { baemin: 0, coupang: 0 };
    const matchCounts = { 쿠팡ID: 0, 배민ID: 0, 적용기사: 0 };
    let rowTotal = 0;
    let skippedUnmatched = 0;
    const seen = new Set();

    results.forEach(item => {
      (Array.isArray(item.results) ? item.results : []).forEach(row => {
        const rowSum = Math.round(Number(row.totalPromotionAmount || 0));
        if (!rowSum) return;
        rowTotal += rowSum;
        const name = row.driverName || row.displayName || '';
        const parts = {
          baemin: amountForSettlementPlatform(row, item, 'baemin'),
          coupang: amountForSettlementPlatform(row, item, 'coupang')
        };
        if (parts.baemin + parts.coupang !== rowSum) {
          splitGaps.push({ name: name || '이름없음', rowSum, baemin: parts.baemin, coupang: parts.coupang });
        }
        ['baemin', 'coupang'].forEach(plat => {
          const amount = parts[plat];
          if (!amount) return;
          expected[plat] += amount;
          const home = targetSheetForResult(item, plat, byPlat[plat]);
          if (!home) {
            unplaced.push({
              driverId: '',
              name: name || '이름없음',
              platform: plat,
              amount,
              reason: '이 지역 정산서 없음'
            });
            return;
          }
          const resolved = resolveWeekDriver(row, plat, home.riders || []);
          const resolvedName = resolved.name || name || driverName(resolved.driverId);
          if (!resolved.ok || !resolved.driverId) {
            if (resolved.conflict) {
              conflicts.push({ name: resolvedName, platform: plat, amount, reason: resolved.conflict });
            }
            skippedUnmatched += amount;
            unplaced.push({
              driverId: '',
              name: resolvedName,
              platform: plat,
              amount,
              reason: resolved.conflict || `${plat === 'coupang' ? '쿠팡ID' : '배민ID'} 매칭 없음`
            });
            return;
          }
          if (!riderOnSettlement(home, resolved.driverId)) {
            unplaced.push({
              driverId: resolved.driverId,
              name: resolvedName,
              platform: plat,
              amount,
              reason: `${home.region || '이 지역'} 정산서에 없음`
            });
            return;
          }
          matchCounts[resolved.how] = (matchCounts[resolved.how] || 0) + 1;
          const mark = `${home.id}|${resolved.driverId}`;
          if (seen.has(mark)) overlap.push({ name: resolvedName, platform: plat, amount });
          seen.add(mark);
          if (!buckets.has(home.id)) buckets.set(home.id, new Map());
          const bag = buckets.get(home.id);
          const prev = bag.get(resolved.driverId) || { amount: 0, name: resolvedName, how: resolved.how };
          prev.amount += amount;
          bag.set(resolved.driverId, prev);
        });
      });
    });

    const placed = { baemin: 0, coupang: 0 };
    const sheets = [];
    settlements.forEach(settlement => {
      const bag = buckets.get(settlement.id);
      if (!bag || !bag.size) return;
      let total = 0;
      const overwrites = [];
      const applied = window.BremStorage?.directSettlementAdjustments?.getSettlement?.('promotion', settlement.id) || {};
      bag.forEach((info, driverId) => {
        total += info.amount;
        const prev = applied[driverId];
        if (prev && prev.source !== 'erp' && Math.round(Number(prev.amount || 0)) !== info.amount) {
          overwrites.push({
            name: info.name,
            prevAmount: Math.round(Number(prev.amount || 0)),
            nextAmount: info.amount
          });
        }
      });
      placed[settlement.platform] = (placed[settlement.platform] || 0) + total;
      sheets.push({
        settlement,
        drivers: bag,
        total,
        count: bag.size,
        overwrites
      });
    });

    const unplacedAmount = unplaced.reduce((sum, item) => sum + item.amount, 0);
    const balanced = skippedUnmatched === 0
      && conflicts.length === 0
      && splitGaps.length === 0
      && unplacedAmount === 0
      && placed.baemin === expected.baemin
      && placed.coupang === expected.coupang
      && placed.baemin + placed.coupang === rowTotal;

    return {
      week: key,
      results,
      sheets,
      expected,
      placed,
      rowTotal,
      unplaced,
      unplacedAmount,
      splitGaps,
      overlap,
      conflicts,
      matchCounts,
      skippedUnmatched,
      balanced
    };
  }

  function weekAutoDialogEls() {
    return {
      dialog: $('#directErpWeekAutoDialog'),
      body: $('#directErpWeekAutoBody'),
      apply: $('#directErpWeekAutoApplyBtn'),
      cancel: $('#directErpWeekAutoCancelBtn')
    };
  }

  let weekAutoResolver = null;

  function closeWeekAutoDialog(accepted) {
    const dialog = weekAutoDialogEls().dialog;
    if (dialog?.open && typeof dialog.close === 'function') dialog.close();
    else dialog?.removeAttribute('open');
    const resolve = weekAutoResolver;
    weekAutoResolver = null;
    resolve?.(accepted === true);
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderWeekAutoDialog(plan) {
    const lines = [];
    lines.push('<details class="direct-week-auto-how-box" open>');
    lines.push('<summary>이렇게 넣습니다</summary>');
    lines.push('<ul class="direct-week-auto-how">');
    lines.push('<li>쿠팡은 <strong>이름+전화 뒤 4자리</strong>, 배민은 <strong>배민ID</strong>로 일괄등록과 똑같이 맞춥니다.</li>');
    lines.push('<li>각 지역 적용분은 <strong>그 지역 정산서에만</strong> 넣고, 다른 지역으로 옮기지 않습니다.</li>');
    lines.push('<li>합산은 배민 정산서·쿠팡만은 쿠팡 정산서로 나누고, 기존 ERP 금액은 이 금액으로 바꿉니다.</li>');
    lines.push('</ul>');
    lines.push('</details>');

    lines.push('<p class="direct-week-auto-section-title">정산서에 넣는 곳</p>');
    lines.push('<div class="direct-week-auto-list">');
    ['coupang', 'baemin'].forEach(plat => {
      const group = plan.sheets.filter(sheet => sheet.settlement.platform === plat);
      lines.push(`<div class="dwa-row dwa-group"><span class="dwa-name">${platformLabel(plat)}</span><span class="dwa-amt">${formatNumber(plan.placed[plat] || 0)}원</span></div>`);
      if (!group.length) {
        lines.push('<div class="dwa-row"><span class="dwa-name">등록할 정산서 없음</span><span class="dwa-amt">-</span></div>');
      } else {
        group.forEach(sheet => {
          const region = settlementRegionLabel(sheet.settlement) || sheet.settlement.fileName || sheet.settlement.id;
          lines.push(`<div class="dwa-row"><span class="dwa-name">${escapeHtml(region)} · ${formatNumber(sheet.count)}명</span><span class="dwa-amt">${formatNumber(sheet.total)}원</span></div>`);
        });
      }
    });
    const placedSum = (plan.placed.baemin || 0) + (plan.placed.coupang || 0);
    lines.push(`<div class="dwa-row dwa-total"><span class="dwa-name">등록 합계</span><span class="dwa-amt">${formatNumber(placedSum)}원</span></div>`);
    lines.push('</div>');

    const counts = plan.matchCounts || {};
    lines.push(`<p class="direct-week-auto-note">매칭 ${formatNumber(counts['쿠팡ID'] || 0)}명은 쿠팡ID, ${formatNumber(counts['배민ID'] || 0)}명은 배민ID, ${formatNumber(counts['적용기사'] || 0)}명은 적용 때 붙은 기사입니다.</p>`);

    if (plan.overlap.length) {
      lines.push(`<p class="direct-week-auto-note">여러 적용 결과에 겹친 기사 ${formatNumber(plan.overlap.length)}명은 금액을 더합니다.</p>`);
    }
    const overwriteCount = plan.sheets.reduce((sum, sheet) => sum + sheet.overwrites.length, 0);
    if (overwriteCount) {
      lines.push(`<p class="direct-week-auto-note">엑셀·수기로 넣은 다른 금액 ${formatNumber(overwriteCount)}건은 이 적용 금액으로 바뀝니다.</p>`);
    }

    if (!plan.balanced) {
      lines.push('<p class="direct-week-auto-block"><strong>금액이 1원이라도 다르면 등록하지 않습니다.</strong></p>');
      lines.push('<ul class="direct-week-auto-how direct-week-auto-block">');
      plan.unplaced.slice(0, 12).forEach(item => {
        lines.push(`<li>${escapeHtml(item.name)} ${platformLabel(item.platform)} ${formatNumber(item.amount)}원 · ${escapeHtml(item.reason || '정산서 없음')}</li>`);
      });
      if (plan.unplaced.length > 12) lines.push(`<li>외 ${plan.unplaced.length - 12}명</li>`);
      plan.splitGaps.slice(0, 8).forEach(item => {
        lines.push(`<li>${escapeHtml(item.name)} 적용 ${formatNumber(item.rowSum)}원 / 배민 ${formatNumber(item.baemin)} + 쿠팡 ${formatNumber(item.coupang)}</li>`);
      });
      if (plan.placed.baemin !== plan.expected.baemin || plan.placed.coupang !== plan.expected.coupang) {
        lines.push(`<li>배민 배치 ${formatNumber(plan.placed.baemin)} / 적용 ${formatNumber(plan.expected.baemin)}</li>`);
        lines.push(`<li>쿠팡 배치 ${formatNumber(plan.placed.coupang)} / 적용 ${formatNumber(plan.expected.coupang)}</li>`);
      }
      if (placedSum !== plan.rowTotal) {
        lines.push(`<li>등록 합계 ${formatNumber(placedSum)}원 / 적용 합계 ${formatNumber(plan.rowTotal)}원</li>`);
      }
      lines.push('</ul>');
    }
    return lines.join('');
  }

  function openWeekAutoDialog(plan) {
    const els = weekAutoDialogEls();
    if (!els.dialog || !els.body) return Promise.resolve(false);
    els.body.innerHTML = renderWeekAutoDialog(plan);
    if (els.apply) els.apply.hidden = !plan.balanced;
    return new Promise(resolve => {
      weekAutoResolver = resolve;
      try {
        if (typeof els.dialog.showModal === 'function') els.dialog.showModal();
        else els.dialog.setAttribute('open', '');
      } catch (error) {
        els.dialog.setAttribute('open', '');
      }
    });
  }

  function promotionEntry(driverId, info) {
    const driver = window.BremStorage?.drivers?.getById?.(driverId);
    const bulk = window.BremDirectAdjustmentBulk;
    return {
      driverId,
      amount: info.amount,
      baeminId: bulk?.driverIdForMatch?.(driver, 'baemin') || driver?.baeminId || '',
      coupangId: bulk?.driverIdForMatch?.(driver, 'coupang') || driver?.coupangId || '',
      driverName: info.name || driverName(driverId),
      source: 'erp'
    };
  }

  async function registerWeekPromotions() {
    const week = String(state.week || '').slice(0, 10);
    if (!week) {
      showToast('정산주를 먼저 고르세요. 전체 주에서는 일괄 등록하지 않습니다.');
      return;
    }
    const plan = buildWeekAutoRegisterPlan(week);
    if (!plan.results.length) {
      showToast(`${formatDate(week)} 주 직계약 프로모션 적용 결과가 없습니다.`);
      return;
    }
    const accepted = await openWeekAutoDialog(plan);
    if (!accepted || !plan.balanced) return;

    const store = window.BremStorage?.directSettlementAdjustments;
    if (!store?.applyEntries) {
      showToast('정산등록 저장소를 찾지 못했습니다.');
      return;
    }
    const plannedIds = new Set(plan.sheets.map(sheet => sheet.settlement.id));
    weekDirectSettlements(plan.week).forEach(settlement => {
      if (settlement.platform !== 'baemin' && settlement.platform !== 'coupang') return;
      const existing = store.getSettlement?.('promotion', settlement.id) || {};
      const hasErp = Object.values(existing).some(item => item?.source === 'erp');
      if (!plannedIds.has(settlement.id) && !hasErp) return;
      const entries = plannedIds.has(settlement.id)
        ? [...plan.sheets.find(sheet => sheet.settlement.id === settlement.id).drivers.entries()]
          .map(([driverId, info]) => promotionEntry(driverId, info))
        : [];
      store.applyEntries('promotion', settlement.id, entries, {
        dropWhere: item => item?.source === 'erp'
      });
    });

    let mismatch = 0;
    plan.sheets.forEach(sheet => {
      const saved = store.getSettlement('promotion', sheet.settlement.id) || {};
      sheet.drivers.forEach((info, driverId) => {
        if (Math.round(Number(saved[driverId]?.amount || 0)) !== info.amount) mismatch += 1;
      });
    });
    if (mismatch) {
      showToast(`등록 후 ${mismatch}명의 금액이 적용 금액과 다릅니다. 다시 확인하세요.`);
      return;
    }

    renderApplied('promotion');
    renderPromoTax();
    renderAppliedSummary();
    renderErpPreview();
    renderRegistry();
    const total = plan.rowTotal;
    await flushAndToast(`이번 주 프로모션 ${formatNumber(total)}원 등록 완료 · 배민 ${formatNumber(plan.placed.baemin)} · 쿠팡 ${formatNumber(plan.placed.coupang)}`);
  }

  // --- 기타지급 · 배민·쿠팡 지역 일괄 등록 (엑셀 붙여넣기) --------------------

  function otherWeekDialogEls() {
    return {
      dialog: $('#directOtherWeekDialog'),
      title: $('#directOtherWeekTitle'),
      pasteStage: $('#directOtherWeekPasteStage'),
      confirmStage: $('#directOtherWeekConfirmStage'),
      input: $('#directOtherWeekPasteInput'),
      hint: $('#directOtherWeekPasteHint'),
      next: $('#directOtherWeekNextBtn'),
      apply: $('#directOtherWeekApplyBtn'),
      cancel: $('#directOtherWeekCancelBtn')
    };
  }

  let otherWeekPlan = null;

  function parseOtherAmount(raw) {
    const text = String(raw ?? '').replace(/[^\d.\-]/g, '');
    if (!text) return 0;
    const num = Number(text);
    return Number.isFinite(num) ? Math.round(num) : 0;
  }

  // 붙여넣은 ID·금액을 배민/쿠팡으로 구분해 그 기사가 있는 지역 정산서로 배정한다.
  function buildOtherWeekPlan(week, rawRows) {
    const key = weekStartKey(String(week || '').slice(0, 10));
    const drivers = driversList();
    const bulk = window.BremDirectAdjustmentBulk;
    const sheets = weekDirectSettlements(key)
      .filter(record => record.platform === 'baemin' || record.platform === 'coupang');
    // 배민 매칭에는 쿠팡 로그인키를, 쿠팡 매칭에는 배민ID를 쓰지 않는다.
    // 안 그러면 쿠팡 로그인키가 배민 정산서에도 걸려 "둘 다 맞음"으로 빠진다.
    const ridersByPlat = {
      baemin: sheets.filter(s => s.platform === 'baemin')
        .flatMap(s => Array.isArray(s.riders) ? s.riders : [])
        .map(rider => ({ ...rider, coupangLoginKey: '' })),
      coupang: sheets.filter(s => s.platform === 'coupang')
        .flatMap(s => Array.isArray(s.riders) ? s.riders : [])
        .map(rider => ({ ...rider, baeminUserId: '' }))
    };

    const buckets = new Map(); // sheetId -> Map(driverId -> { amount, name, platform })
    const unmatched = [];
    const matchCounts = { 배민ID: 0, 쿠팡ID: 0 };
    let matchedTotal = 0;
    let pastedTotal = 0;

    (Array.isArray(rawRows) ? rawRows : []).forEach((row, index) => {
      const id = String(row?.[0] ?? '').trim();
      const amount = parseOtherAmount(row?.[1]);
      if (!id && !amount) return;
      const rowNo = index + 1;
      pastedTotal += amount;
      if (!amount) { unmatched.push({ id, amount: 0, rowNo, reason: '금액 없음' }); return; }
      if (!id) { unmatched.push({ id: '(ID 없음)', amount, rowNo, reason: 'ID 없음' }); return; }

      const bm = bulk?.matchRow?.(id, drivers, 'baemin', { settlementRiders: ridersByPlat.baemin });
      const cp = bulk?.matchRow?.(id, drivers, 'coupang', { settlementRiders: ridersByPlat.coupang });
      const bmOk = bm?.status === 'matched' && bm.driverId;
      const cpOk = cp?.status === 'matched' && cp.driverId;

      let platform = null;
      let found = null;
      if (bmOk && !cpOk) { platform = 'baemin'; found = bm; }
      else if (cpOk && !bmOk) { platform = 'coupang'; found = cp; }
      else if (bmOk && cpOk) {
        unmatched.push({ id, amount, rowNo, reason: '배민ID·쿠팡ID 둘 다 맞아 어느 쪽인지 알 수 없음' });
        return;
      } else {
        const dup = bm?.status === 'duplicate' || cp?.status === 'duplicate';
        unmatched.push({ id, amount, rowNo, reason: dup ? '같은 ID의 기사가 여러 명' : '등록된 기사와 매칭 실패' });
        return;
      }

      const home = homeSettlementInWeek(key, platform, found.driverId);
      if (!home) {
        unmatched.push({ id, amount, rowNo, reason: `${platform === 'coupang' ? '쿠팡' : '배민'} 정산서에 없음` });
        return;
      }
      matchedTotal += amount;
      matchCounts[platform === 'coupang' ? '쿠팡ID' : '배민ID'] += 1;
      const name = found.driverName || driverName(found.driverId) || id;
      if (!buckets.has(home.id)) buckets.set(home.id, new Map());
      const bag = buckets.get(home.id);
      const prev = bag.get(found.driverId) || { amount: 0, name, platform };
      prev.amount += amount;
      bag.set(found.driverId, prev);
    });

    const placed = { baemin: 0, coupang: 0 };
    const sheetPlans = [];
    sheets.forEach(settlement => {
      const bag = buckets.get(settlement.id);
      if (!bag || !bag.size) return;
      let total = 0;
      const overwrites = [];
      const applied = window.BremStorage?.directSettlementAdjustments?.getSettlement?.('other', settlement.id) || {};
      bag.forEach((info, driverId) => {
        total += info.amount;
        const prev = applied[driverId];
        if (prev && Math.round(Number(prev.amount || 0)) !== info.amount) {
          overwrites.push({ name: info.name, prevAmount: Math.round(Number(prev.amount || 0)), nextAmount: info.amount });
        }
      });
      placed[settlement.platform] = (placed[settlement.platform] || 0) + total;
      sheetPlans.push({ settlement, drivers: bag, total, count: bag.size, overwrites });
    });

    return {
      week: key,
      sheets: sheetPlans,
      placed,
      matchedTotal,
      pastedTotal,
      unmatched,
      matchCounts,
      hasMatched: matchedTotal > 0 && sheetPlans.length > 0
    };
  }

  function renderOtherWeekConfirm(plan) {
    const lines = [];
    lines.push(`<p class="direct-week-auto-section-title">${escapeHtml(formatDate(plan.week))} 주 · 정산서에 넣는 곳</p>`);
    lines.push('<div class="direct-week-auto-list">');
    ['coupang', 'baemin'].forEach(plat => {
      const group = plan.sheets.filter(sheet => sheet.settlement.platform === plat);
      if (!group.length) return;
      lines.push(`<div class="dwa-row dwa-group"><span class="dwa-name">${platformLabel(plat)}</span><span class="dwa-amt">${formatNumber(plan.placed[plat] || 0)}원</span></div>`);
      group.forEach(sheet => {
        const region = settlementRegionLabel(sheet.settlement) || sheet.settlement.fileName || sheet.settlement.id;
        lines.push(`<div class="dwa-row"><span class="dwa-name">${escapeHtml(region)} · ${formatNumber(sheet.count)}명</span><span class="dwa-amt">${formatNumber(sheet.total)}원</span></div>`);
      });
    });
    const placedSum = (plan.placed.baemin || 0) + (plan.placed.coupang || 0);
    lines.push(`<div class="dwa-row dwa-total"><span class="dwa-name">등록 합계</span><span class="dwa-amt">${formatNumber(placedSum)}원</span></div>`);
    lines.push('</div>');

    const counts = plan.matchCounts || {};
    lines.push(`<p class="direct-week-auto-note">배민ID ${formatNumber(counts['배민ID'] || 0)}명 · 쿠팡ID ${formatNumber(counts['쿠팡ID'] || 0)}명. 이미 들어간 기타지급이 있으면 이 금액으로 바뀝니다.</p>`);

    const overwriteCount = plan.sheets.reduce((sum, sheet) => sum + sheet.overwrites.length, 0);
    if (overwriteCount) {
      lines.push(`<p class="direct-week-auto-note">이미 등록된 다른 금액 ${formatNumber(overwriteCount)}건은 이 금액으로 바뀝니다.</p>`);
    }

    if (plan.unmatched.length) {
      const sum = plan.unmatched.reduce((s, u) => s + Number(u.amount || 0), 0);
      lines.push(`<p class="direct-week-auto-section-title direct-week-auto-block">매칭 안 된 ${formatNumber(plan.unmatched.length)}건 · ${formatNumber(sum)}원은 등록되지 않습니다</p>`);
      lines.push('<ul class="direct-week-auto-how direct-week-auto-block">');
      plan.unmatched.slice(0, 20).forEach(item => {
        lines.push(`<li>${escapeHtml(item.id)} ${formatNumber(item.amount)}원 · ${escapeHtml(item.reason)}</li>`);
      });
      if (plan.unmatched.length > 20) lines.push(`<li>외 ${plan.unmatched.length - 20}건</li>`);
      lines.push('</ul>');
    }
    return lines.join('');
  }

  function openOtherWeekDialog() {
    const week = String(state.week || '').slice(0, 10);
    if (!week) {
      showToast('정산주를 먼저 고르세요. 전체 주에서는 일괄 등록하지 않습니다.');
      return;
    }
    const els = otherWeekDialogEls();
    if (!els.dialog) {
      showToast('일괄 등록 창을 열 수 없습니다.');
      return;
    }
    otherWeekPlan = null;
    if (els.input) els.input.value = '';
    if (els.hint) els.hint.textContent = '';
    if (els.confirmStage) { els.confirmStage.hidden = true; els.confirmStage.innerHTML = ''; }
    if (els.pasteStage) els.pasteStage.hidden = false;
    if (els.next) els.next.hidden = false;
    if (els.apply) els.apply.hidden = true;
    if (els.title) els.title.textContent = `${formatDate(week)} 주 · 기타지급 배민·쿠팡 지역 일괄 등록`;
    if (typeof els.dialog.showModal === 'function') els.dialog.showModal();
    else els.dialog.setAttribute('open', '');
    queueMicrotask(() => els.input?.focus());
  }

  function closeOtherWeekDialog() {
    const els = otherWeekDialogEls();
    if (!els.dialog) return;
    if (els.dialog.open && typeof els.dialog.close === 'function') els.dialog.close();
    else els.dialog.removeAttribute('open');
    otherWeekPlan = null;
  }

  async function otherWeekPreview() {
    const week = String(state.week || '').slice(0, 10);
    if (!week) return;
    const els = otherWeekDialogEls();
    const text = String(els.input?.value || '');
    if (!text.trim()) {
      if (els.hint) els.hint.textContent = '붙여넣을 내용을 입력하세요.';
      return;
    }
    await window.BremStorage?.ensureSectionLoaded?.('promotion-settlement');
    let rows = [];
    try {
      rows = window.BremDirectAdjustmentBulk.sheetRowsFromPasteText(text);
    } catch (error) {
      if (els.hint) els.hint.textContent = `붙여넣기를 처리하지 못했습니다. (${error.message || '오류'})`;
      return;
    }
    if (!rows.length) {
      if (els.hint) els.hint.textContent = '행을 인식하지 못했습니다. ID·금액이 보이게 복사했는지 확인하세요.';
      return;
    }
    const plan = buildOtherWeekPlan(week, rows);
    otherWeekPlan = plan;
    if (els.confirmStage) {
      els.confirmStage.innerHTML = renderOtherWeekConfirm(plan);
      els.confirmStage.hidden = false;
    }
    if (els.pasteStage) els.pasteStage.hidden = true;
    if (els.next) els.next.hidden = true;
    if (els.apply) els.apply.hidden = !plan.hasMatched;
  }

  async function otherWeekApply() {
    const plan = otherWeekPlan;
    if (!plan || !plan.hasMatched) return;
    const store = window.BremStorage?.directSettlementAdjustments;
    if (!store?.applyEntries) {
      showToast('정산등록 저장소를 찾지 못했습니다.');
      return;
    }
    plan.sheets.forEach(sheet => {
      const entries = [...sheet.drivers.entries()].map(([driverId, info]) => {
        const driver = window.BremStorage?.drivers?.getById?.(driverId);
        const bulk = window.BremDirectAdjustmentBulk;
        const platformId = bulk?.driverIdForMatch?.(driver, info.platform) || '';
        return {
          driverId,
          amount: info.amount,
          baeminId: info.platform === 'baemin' ? platformId : '',
          coupangId: info.platform === 'coupang' ? platformId : '',
          driverName: info.name || driverName(driverId),
          source: 'excel'
        };
      });
      store.applyEntries('other', sheet.settlement.id, entries);
    });

    closeOtherWeekDialog();
    renderApplied('other');
    renderPromoTax();
    renderAppliedSummary();
    renderRegistry();
    const placedSum = (plan.placed.baemin || 0) + (plan.placed.coupang || 0);
    await flushAndToast(`기타지급 ${formatNumber(placedSum)}원 등록 완료 · 배민 ${formatNumber(plan.placed.baemin)} · 쿠팡 ${formatNumber(plan.placed.coupang)}`);
  }

  function init() {
    if (!$('#directAdjustCard')) return;
    bindEvents();
    $('#directErpPlatformFilter')?.addEventListener('change', event => {
      event.target.dataset.userTouched = '1';
    });
  }

  return { init, refresh, state, renderAll, renderPreview, renderErpList, onWeekPicked: setWeek, buildErpPlan, commitErp, buildRegionReport, setAdjustView, buildWeekAutoRegisterPlan, registerWeekPromotions, buildOtherWeekPlan, otherWeekPreview, otherWeekApply };
})();

document.addEventListener('DOMContentLoaded', () => {
  BremDirectAdjustmentAdmin.init();
});
