const BremSettlementResultDirect = (function () {
  const $ = selector => document.querySelector(selector);
  // 지급내역·공제내역 정의와 계산은 「최종입금」과 공유한다. (js/direct-settlement-calc.js)
  const Calc = () => window.BremDirectSettlementCalc;

  // week: 빈 문자열이면 아직 기본주 미정. weekAll=true 이면 주 필터 없음(전체 주).
  // viewMode: platform | final | retroUnpaid | spillover
  const state = {
    platform: 'baemin',
    settlementId: '',
    week: '',
    weekAll: false,
    withdrawals: [],
    viewMode: 'platform',
    retroWeekFilter: '',
    retroSearch: '',
    negativeRows: [],
    negativeWeekFilter: null,
    finalSearch: '',
    spillFilter: 'crossed',
    // 반영(급여명세서 반영) 안전장치용
    publishing: false,            // 반영 진행 중(더블클릭 방지)
    publishedWeeks: new Set(),    // 이번 세션에서 반영한 주(수요일 시작 키)
    finalStaleWeek: '',           // 반영 후 조정되어 재반영이 필요한 주
    payoutWaveId: '',
    excludedPartIds: new Set(),
    partSlot: null,
    // 합산(주 전체) 보기: 배민 부분1+2를 한 주로 합쳐 선정산을 주 전체 한도로 붙인다.
    combined: false,
    withdrawalsWeek: '',
    _settlementsCache: null
  };
  const detailInitial = {
    missionPay: 0,
    other: 0,
    promo: 0,
    leaseFee: 0,
    loanFee: 0
  };

  function escapeHtml(value) {
    return Calc().escapeHtml(value);
  }

  function formatNumber(value) {
    return Number(value || 0).toLocaleString('ko-KR');
  }

  function showToast(message) {
    document.dispatchEvent(new CustomEvent('brem-admin-toast', { detail: { message } }));
  }

  function dateKey(date) {
    return Calc().dateKey(date);
  }

  function weekStartKey(dateValue) {
    return Calc().weekStartKey(dateValue);
  }

  function formatDate(value) {
    if (!value) return '-';
    return new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(`${String(value).slice(0, 10)}T00:00:00`));
  }

  function settlementWeek(record) {
    return Calc().settlementWeek(record);
  }

  // --- 정산서 선택 ---------------------------------------------------------

  function allDirectSettlements() {
    if (!state._settlementsCache) {
      state._settlementsCache = window.BremStorage?.weeklySettlements?.getAll?.('direct') || [];
    }
    return state._settlementsCache;
  }

  function invalidateSettlementCache() {
    state._settlementsCache = null;
  }

  function recordPlatform(record) {
    const id = String(record?.id || '').toLowerCase();
    if (id.includes('_baemin_') || id.includes('weekly_direct_baemin') || id.includes('weekly_baemin')) {
      return 'baemin';
    }
    if (id.includes('_coupang_') || id.includes('weekly_direct_coupang') || id.includes('weekly_coupang')) {
      return 'coupang';
    }
    return Calc().normalizePlatform(record?.platform);
  }

  function platformSettlements() {
    return allDirectSettlements()
      .filter(record => recordPlatform(record) === state.platform)
      .slice()
      .sort((a, b) => String(b.startDate || '').localeCompare(String(a.startDate || '')));
  }

  function recordMatchesWeek(record, week) {
    if (Calc().recordMatchesWeek) return Calc().recordMatchesWeek(record, week);
    return settlementWeek(record) === week;
  }

  function recordSlot(record) {
    return window.BremWeeklySettlement?.recordPartSlot?.(record) || 0;
  }

  function weekPlatformSettlements() {
    const all = platformSettlements();
    if (state.weekAll || !state.week) return all;
    return all.filter(record => recordMatchesWeek(record, state.week));
  }

  function ensurePartSlot(list) {
    const slots = [...new Set((list || []).map(recordSlot))].sort((a, b) => a - b);
    if (state.partSlot != null && slots.includes(Number(state.partSlot))) return Number(state.partSlot);
    state.partSlot = slots.includes(0) ? 0 : (slots[0] ?? 0);
    return state.partSlot;
  }

  function renderPartTabs(hostId, list) {
    const host = $(hostId);
    if (!host) return;
    const present = new Set((list || []).map(recordSlot));
    const current = ensurePartSlot(list);
    const slotBtns = [0, 1, 2, 3].map(slot => {
      const label = slot ? `부분${slot}` : '전체';
      const count = (list || []).filter(item => recordSlot(item) === slot).length;
      const active = !state.combined && Number(current) === slot ? ' active' : '';
      const disabled = count ? '' : ' disabled';
      return `<button type="button" data-part-slot="${slot}" class="${active.trim()}"${disabled}>${label}${count ? ` ${count}` : ''}</button>`;
    }).join('');
    // 합산(주 전체): 부분이 2개 이상 있을 때만 의미가 있다. 배민 부분1+2를 한 주로 합쳐 본다.
    const slotCount = [1, 2, 3].filter(s => present.has(s)).length;
    const totalCount = (list || []).length;
    const combinedActive = state.combined ? ' active' : '';
    const combinedDisabled = slotCount >= 2 ? '' : ' disabled';
    const combinedBtn = `<button type="button" data-part-slot="combined" class="wr-combined-tab${combinedActive}"${combinedDisabled} title="배민 부분1·2를 주 전체로 합쳐 선정산을 정확히 붙입니다">합산(주 전체)${totalCount ? ` ${totalCount}` : ''}</button>`;
    host.innerHTML = slotBtns + combinedBtn;
  }

  function setPartSlot(slot) {
    if (String(slot) === 'combined') {
      state.combined = true;
      state.settlementId = '';
      state.excludedPartIds.clear();
      void refresh(state.platform, { reuseWithdrawals: true });
      return;
    }
    state.combined = false;
    state.partSlot = Number(slot) || 0;
    state.settlementId = '';
    state.excludedPartIds.clear();
    void refresh(state.platform, { reuseWithdrawals: true });
  }

  // 정산주를 고르면 그 주의 정산서만 남긴다. 부분1·2·3은 같은 부분끼리만 본다.
  function settlementList() {
    const weekList = weekPlatformSettlements();
    const slot = ensurePartSlot(weekList);
    return weekList.filter(record => recordSlot(record) === slot);
  }

  function currentSettlement() {
    const list = settlementList();
    if (!list.length) return null;
    return list.find(item => item.id === state.settlementId) || list[0];
  }

  // 최초 진입 시 기본 정산주 = 가장 최근 정산서의 주.
  function ensureWeek() {
    if (state.weekAll) return '';
    if (state.week) return state.week;
    const latest = platformSettlements()[0];
    state.week = latest ? settlementWeek(latest) : weekStartKey();
    return state.week;
  }

  function renderWeekButton() {
    const label = state.weekAll || !state.week ? '전체 주' : `${formatDate(state.week)}(수) 주`;
    const btn = $('#settlementResultWeekBtn');
    if (btn) btn.textContent = label;
    // 최종결산·스필오버 카드에도 같은 정산주를 표시한다.
    const finalBtn = $('#settlementFinalWeekBtn');
    if (finalBtn) finalBtn.textContent = state.week ? label : '수요일 선택';
    const spillBtn = $('#settlementSpillWeekBtn');
    if (spillBtn) spillBtn.textContent = state.week ? label : '수요일 선택';
    const hidden = $('#settlementResultWeek');
    if (hidden) hidden.value = state.week;
  }

  function setWeek(value) {
    if (!value) {
      state.weekAll = true;
      state.week = '';
    } else {
      state.weekAll = false;
      state.week = weekStartKey(value);
    }
    state.settlementId = '';
    state.payoutWaveId = '';
    state.partSlot = null;
    state.excludedPartIds.clear();
    void refresh(state.platform);
  }

  function shiftWeek(deltaWeeks) {
    const base = ensureWeek();
    const date = new Date(`${base}T00:00:00`);
    date.setDate(date.getDate() + deltaWeeks * 7);
    setWeek(dateKey(date));
  }

  function partBadge(record) {
    return window.BremWeeklySettlement?.formatPartBadge?.(record) || '';
  }

  function settlementRegionLabel(record) {
    return window.BremCoupangRegion?.coupangSettlementRegionLabel?.(record)
      || String(record?.region || '');
  }

  function settlementOptionLabel(record) {
    const riders = Array.isArray(record.riders) ? record.riders.length : 0;
    const regionLabel = settlementRegionLabel(record);
    const region = regionLabel ? ` · ${regionLabel}` : '';
    const part = partBadge(record);
    const partText = part ? ` · ${part}` : '';
    const platformKo = recordPlatform(record) === 'coupang' ? '쿠팡' : '배민';
    return `${platformKo} · ${formatDate(record.startDate)} ~ ${formatDate(record.endDate)}${region}${partText} · ${riders}명`;
  }

  function renderSettlementPicker() {
    const select = $('#settlementResultSettlementSelect');
    const info = $('#settlementResultWeekRange');
    const platformLabel = $('#settlementResultPlatformLabel');
    if (platformLabel) platformLabel.textContent = state.platform === 'coupang' ? '· 쿠팡' : '· 배민';
    if (!select) return;

    renderWeekButton();
    renderPartTabs('#settlementResultPartTabs', weekPlatformSettlements());

    if (state.combined) {
      const platformKo = state.platform === 'coupang' ? '쿠팡' : '배민';
      const combinedList = combinedPlatformSettlements();
      select.disabled = true;
      select.innerHTML = `<option value="">합산 보기 (${platformKo} · 부분 전체 ${combinedList.length}건)</option>`;
      setDeleteButtonsEnabled(false);
      if (info) {
        const slots = [...new Set(combinedList.map(recordSlot))].sort().map(s => (s ? `부분${s}` : '전체')).join('+');
        info.textContent = combinedList.length
          ? `${formatDate(ensureWeek())}(수) 주 · ${platformKo} ${slots} 합산 · 개별 금액 수정은 부분 탭에서 하세요.`
          : `${formatDate(ensureWeek())}(수) 주 · ${platformKo} 합산할 부분 정산서가 없습니다.`;
      }
      return;
    }

    const list = settlementList();

    if (!list.length) {
      select.innerHTML = '<option value="">저장된 정산서 없음</option>';
      select.disabled = true;
      setDeleteButtonsEnabled(false);
      if (info) {
        const total = platformSettlements().length;
        const weekParts = weekPlatformSettlements();
        const hasOtherSlot = weekParts.some(item => recordSlot(item) !== Number(state.partSlot || 0));
        info.textContent = hasOtherSlot
          ? `${formatDate(state.week)}(수) 주 · ${Number(state.partSlot) ? `부분${state.partSlot}` : '전체'} 정산서가 없습니다. 다른 부분을 누르세요.`
          : (!state.weekAll && state.week && total
            ? `${formatDate(state.week)}(수) 주에 저장된 정산서가 없습니다. 다른 주를 고르거나 「전체 주」를 누르세요. (전체 ${total}건)`
            : '「주정산서 업로드 (직계약)」에서 정산서를 먼저 저장하세요.');
      }
      return;
    }

    if (state.settlementId && !list.some(item => item.id === state.settlementId)) {
      state.settlementId = '';
    }
    const active = state.settlementId ? currentSettlement() : null;
    const slotName = Number(state.partSlot) ? `부분${state.partSlot}` : '전체';
    select.disabled = false;
    setDeleteButtonsEnabled(Boolean(state.settlementId));
    select.innerHTML = `<option value="">${escapeHtml(`${slotName} 합계 ${list.length}건`)}</option>`
      + list.map(item => `<option value="${escapeHtml(item.id)}"${item.id === state.settlementId ? ' selected' : ''}>${escapeHtml(settlementOptionLabel(item))}</option>`).join('');

    const weekInput = $('#settlementResultWeek');
    if (weekInput && (active || list[0])) weekInput.value = settlementWeek(active || list[0]);

    if (info) {
      if (!active) {
        const range = Calc().partDateRange?.(list) || {};
        info.textContent = `${formatDate(state.week)}(수) 주 · ${slotName} ${list.length}건 합계`
          + (range.start ? ` · ${formatDate(range.start)} ~ ${formatDate(range.end)}` : '')
          + ' · 지역을 고르면 그 정산서만 봅니다.';
      } else {
        const file = active.fileName ? ` · 파일 ${active.fileName}` : '';
        const part = partBadge(active);
        const partText = part ? ` · ${part}` : '';
        info.textContent = `기간 ${formatDate(active.startDate)} ~ ${formatDate(active.endDate)} · 정산주 ${formatDate(settlementWeek(active))}(수)${partText}${file}`;
      }
    }
  }

  function setDeleteButtonsEnabled(enabled) {
    const deleteBtn = $('#settlementResultDeleteBtn');
    const deleteWeekBtn = $('#settlementResultDeleteWeekBtn');
    if (deleteBtn) deleteBtn.disabled = !enabled;
    if (deleteWeekBtn) deleteWeekBtn.disabled = !enabled;
  }

  // 정산결과 화면에서 「처음부터」다시 할 때 쓰는 삭제.
  // 정산서 + 업로드 로그 + 그 정산서에 붙인 프로모션/기타지급까지 지운다.
  async function deleteCurrentSettlement() {
    const settlement = currentSettlement();
    if (!settlement) {
      showToast('삭제할 정산서가 없습니다.');
      return;
    }
    const platform = state.platform === 'coupang' ? '쿠팡' : '배민';
    const riders = Array.isArray(settlement.riders) ? settlement.riders.length : 0;
    const ok = window.confirm(
      `${platform} 정산서를 삭제할까요?\n`
      + `${formatDate(settlement.startDate)} ~ ${formatDate(settlement.endDate)}`
      + `${settlementRegionLabel(settlement) ? ` · ${settlementRegionLabel(settlement)}` : ''} · ${riders}명\n\n`
      + '주정산서·업로드 기록·이 정산서에 등록한 BREM프로모션/기타지급도 함께 지워집니다.\n'
      + '최종입금에서도 사라지고, 「주정산서 업로드 (직계약)」에서 처음부터 다시 올릴 수 있습니다.'
    );
    if (!ok) return;

    try {
      await BremWeeklySettlement.deleteDirectSettlementCascade(settlement.id);
    } catch (error) {
      console.error('[BREM] settlement-result delete failed:', error);
      showToast(error.message || '정산서 삭제에 실패했습니다.');
      await refresh(state.platform);
      return;
    }
    state.settlementId = '';
    invalidateSettlementCache();
    notifyRelatedScreens();
    await loadWithdrawals({ force: true });
    render();
    showToast('정산서를 삭제했습니다. 주정산서 업로드(직계약)에서 다시 올리세요.');
  }

  // 지금 고른 정산주의 같은 플랫폼 정산서를 전부 지운다.
  async function deleteWeekSettlements() {
    const week = ensureWeek();
    const list = platformSettlements().filter(record => recordMatchesWeek(record, week));
    if (!list.length) {
      showToast('이 주에 삭제할 정산서가 없습니다.');
      return;
    }
    const platform = state.platform === 'coupang' ? '쿠팡' : '배민';
    const ok = window.confirm(
      `${platform} · ${formatDate(week)}(수) 주 정산서 ${list.length}건을 모두 삭제할까요?\n\n`
      + '주정산서·업로드 기록·프로모션/기타지급도 함께 지워집니다.\n'
      + '처음부터 다시 업로드할 수 있습니다.'
    );
    if (!ok) return;

    try {
      for (const record of list) {
        await BremWeeklySettlement.deleteDirectSettlementCascade(record.id);
      }
    } catch (error) {
      console.error('[BREM] settlement-result week delete failed:', error);
      showToast(error.message || '정산서 삭제에 실패했습니다.');
      await refresh(state.platform);
      return;
    }
    state.settlementId = '';
    invalidateSettlementCache();
    notifyRelatedScreens();
    await loadWithdrawals({ force: true });
    render();
    showToast(`${platform} ${formatDate(week)}(수) 주 정산서 ${list.length}건을 삭제했습니다.`);
  }

  function notifyRelatedScreens() {
    if (typeof BremWeeklySettlementAdmin !== 'undefined') {
      BremWeeklySettlementAdmin.refresh?.('direct');
    }
    if (typeof BremPromotionApplyAdmin !== 'undefined') BremPromotionApplyAdmin.refresh?.();
    if (typeof BremDirectAdjustmentAdmin !== 'undefined') {
      BremDirectAdjustmentAdmin.refresh?.(state.platform);
    }
    if (typeof BremFinalDeposit !== 'undefined') void BremFinalDeposit.refresh?.();
  }

  // --- 계산 ---------------------------------------------------------------

  // 이 주의 쿠팡+배민 직계약 정산서 전체 (스필오버 한도 계산용)
  function weekAllPlatformSettlements(settlement) {
    const week = settlementWeek(settlement);
    const slot = recordSlot(settlement);
    return allDirectSettlements()
      .filter(record => recordMatchesWeek(record, week) && recordSlot(record) === slot);
  }

  function weekSettlementsForAllocation(week) {
    const key = String(week || '').slice(0, 10);
    return allDirectSettlements().filter(record => recordMatchesWeek(record, key));
  }

  // 합산 보기 대상: 이 주 · 이 플랫폼의 모든 부분(부분1·2·3) 정산서.
  function combinedPlatformSettlements() {
    const week = ensureWeek();
    return platformSettlements().filter(record => recordMatchesWeek(record, week));
  }

  // 합산(주 전체) 계산: 배민 부분1+2를 한 주로 합쳐 사람별 1줄로 묶는다.
  // 선정산·리스·대여는 주 전체 한도(부분1+부분2 합)로 붙어 부분 쪼갬으로 새던 게 사라진다.
  function computeCombinedRows() {
    const Cx = Calc();
    const platformList = combinedPlatformSettlements();
    if (!platformList.length) return [];
    const week = ensureWeek();
    const allWeek = weekSettlementsForAllocation(week);
    const dateRange = { start: week, end: Cx.weekEndFromStart ? Cx.weekEndFromStart(week) : addDaysKeyLocal(week, 6) };
    const dailySettlements = window.BremStorage?.settlements?.getAll?.() || [];

    // 부분별로 따로 붙이지 않도록, 주 전체를 한 번에 배분한 뒤 부분들을 이어서 계산한다.
    const allocation = Cx.allocateWeekWithdrawals(
      state.withdrawals, week, Cx.buildWeekCapacityMap(allWeek),
      { dateRange, weekSettlements: allWeek, dailySettlements }
    );
    const remain = new Map();
    const leaseConsumed = new Set();
    const loanConsumed = new Set();
    const spill = Cx.buildLeaseLoanSpilloverAllocation(allWeek, {
      week, withdrawals: state.withdrawals, dateRange, dailySettlements, _allocation: allocation
    });

    const numericKeys = Cx.NUMERIC_KEYS;
    const byDriver = new Map();
    // 부분1 → 부분2 순서로 이어붙여, 앞 부분부터 선정산 한도를 채운다.
    const ordered = [...platformList].sort((a, b) => {
      const sa = recordSlot(a); const sb = recordSlot(b);
      if (sa !== sb) return sa - sb;
      return String(a.startDate || '').localeCompare(String(b.startDate || ''));
    });
    ordered.forEach(settlement => {
      Cx.computeRows(settlement, {
        withdrawals: state.withdrawals,
        weekSettlements: allWeek,
        dateRange,
        dailySettlements,
        _allocation: allocation,
        _prepaidRemain: remain,
        _leaseLoanSpill: spill,
        _leaseConsumed: leaseConsumed,
        _loanConsumed: loanConsumed
      }).forEach(row => {
        const key = row.driverId
          ? `d:${row.driverId}`
          : `u:${row.platform}:${row.idLabel}:${row.name}`;
        const existing = byDriver.get(key);
        if (!existing) {
          byDriver.set(key, {
            ...row,
            _regions: new Set(row.region ? [row.region] : []),
            _idLabels: new Set(row.idLabel && row.idLabel !== '-' ? [row.idLabel] : [])
          });
          return;
        }
        numericKeys.forEach(field => { existing[field] = Number(existing[field] || 0) + Number(row[field] || 0); });
        if (row.region) existing._regions.add(row.region);
        if (row.idLabel && row.idLabel !== '-') existing._idLabels.add(row.idLabel);
        // Z고정은 한 줄이라도 있으면 유지(합산 표기용)
        if (row.useSheetPayout) existing.useSheetPayout = true;
      });
    });

    const rows = [...byDriver.values()].map(row => ({
      ...row,
      region: [...row._regions].join(', ') || row.region || '',
      idLabel: [...row._idLabels].join(' / ') || row.idLabel || '-'
    }));
    return Cx.sortByName(rows);
  }

  function addDaysKeyLocal(startKey, days) {
    const d = new Date(`${String(startKey).slice(0, 10)}T00:00:00`);
    d.setDate(d.getDate() + Number(days || 0));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // 전체·부분 탭의 기본 화면. 그 슬롯의 지역을 한 번에 모아 선정산 합계를 보여 준다.
  function computeSlotRows() {
    const Cx = Calc();
    const platformList = settlementList();
    if (!platformList.length) return [];
    const week = ensureWeek();
    const allWeek = weekSettlementsForAllocation(week);
    const dateRange = Cx.partDateRange?.(platformList) || {};
    const dailySettlements = window.BremStorage?.settlements?.getAll?.() || [];
    const allocation = Cx.allocateWeekWithdrawals(
      state.withdrawals, week, Cx.buildWeekCapacityMap(allWeek),
      { dateRange, weekSettlements: allWeek, dailySettlements }
    );
    const remain = new Map();
    const leaseConsumed = new Set();
    const loanConsumed = new Set();
    const spill = Cx.buildLeaseLoanSpilloverAllocation(allWeek, {
      week, withdrawals: state.withdrawals, dateRange, dailySettlements, _allocation: allocation
    });
    const numericKeys = Cx.NUMERIC_KEYS;
    const byDriver = new Map();
    platformList.forEach(settlement => {
      Cx.computeRows(settlement, {
        withdrawals: state.withdrawals,
        weekSettlements: allWeek,
        dateRange,
        dailySettlements,
        _allocation: allocation,
        _prepaidRemain: remain,
        _leaseLoanSpill: spill,
        _leaseConsumed: leaseConsumed,
        _loanConsumed: loanConsumed
      }).forEach(row => {
        const key = row.driverId
          ? `d:${row.driverId}`
          : `u:${row.platform}:${row.idLabel}:${row.name}`;
        const existing = byDriver.get(key);
        if (!existing) {
          byDriver.set(key, {
            ...row,
            _regions: new Set(row.region ? [row.region] : []),
            _idLabels: new Set(row.idLabel && row.idLabel !== '-' ? [row.idLabel] : [])
          });
          return;
        }
        numericKeys.forEach(field => { existing[field] = Number(existing[field] || 0) + Number(row[field] || 0); });
        if (row.region) existing._regions.add(row.region);
        if (row.idLabel && row.idLabel !== '-') existing._idLabels.add(row.idLabel);
        if (row.useSheetPayout) existing.useSheetPayout = true;
      });
    });
    const rows = [...byDriver.values()].map(row => ({
      ...row,
      region: [...row._regions].join(', ') || row.region || '',
      idLabel: [...row._idLabels].join(' / ') || row.idLabel || '-'
    }));
    return Cx.sortByName(rows);
  }

  function computeRows() {
    if (state.combined) return computeCombinedRows();
    if (!state.settlementId) return computeSlotRows();
    const settlement = currentSettlement();
    if (!settlement) return [];
    // 선정산은 출금 플랫폼에 먼저, 로스는 그 주 쿠팡+배민(부분 포함) 여유분으로만 넘긴다.
    const slotList = weekAllPlatformSettlements(settlement);
    const allWeek = weekSettlementsForAllocation(settlementWeek(settlement));
    return Calc().sortByName(Calc().computeRows(settlement, {
      withdrawals: state.withdrawals,
      weekSettlements: allWeek,
      dateRange: Calc().partDateRange?.(slotList) || Calc().recordDateRange?.(settlement),
      dailySettlements: window.BremStorage?.settlements?.getAll?.() || []
    }));
  }

  // 쿠팡·배민 열을 통일했다. 한쪽에만 있는 항목(배민 추가지급, 쿠팡 차감내역)도
  // 0으로 보여주어 두 플랫폼 표가 같은 모양이 되게 한다.
  function columns() {
    return Calc().COLUMNS;
  }

  function renderHead() {
    const head = $('#settlementResultHead');
    if (!head) return;
    head.innerHTML = Calc().theadHtml(columns());
  }

  function render() {
    const body = $('#settlementResultRows');
    const summaryEl = $('#settlementResultSummary');
    if (!body) return;
    renderSettlementPicker();
    renderHead();
    // 열린 보조 카드는 정산주 변경 시 함께 갱신한다.
    if (!$('#settlementFinalCard')?.hidden) renderFinal();
    if (!$('#settlementSpilloverCard')?.hidden) renderSpillover();
    const settlement = state.combined ? (combinedPlatformSettlements()[0] || null) : currentSettlement();
    const colspan = columns().length;

    if (!settlement) {
      const total = platformSettlements().length;
      const platformKo = state.platform === 'coupang' ? '쿠팡' : '배민';
      let emptyMsg = `${platformKo} 직계약 정산서가 없습니다. 「주정산서 업로드 (직계약)」에서 먼저 저장하세요.`;
      if (!state.weekAll && state.week) {
        emptyMsg = `${formatDate(state.week)}(수) 주 · ${platformKo} 업로드한 직계약 정산서가 없습니다.`;
        if (total > 0) emptyMsg += ` ${platformKo}은 다른 주에 ${total}건 있습니다.`;
      }
      body.innerHTML = `<tr><td colspan="${colspan}" class="empty">${escapeHtml(emptyMsg)}</td></tr>`;
      if (summaryEl) summaryEl.textContent = '';
      return;
    }

    try {
      const rows = computeRows();
      if (!rows.length) {
        body.innerHTML = `<tr><td colspan="${colspan}" class="empty">선택한 정산서에 라이더 데이터가 없습니다.</td></tr>`;
        if (summaryEl) summaryEl.textContent = '';
        return;
      }

      const totals = Calc().sumRows(rows);
      const cols = columns();
      body.innerHTML = rows.map(row => `
      <tr data-result-row="1"
        data-settlement-id="${escapeHtml(row.settlementId || '')}"
        data-driver-id="${escapeHtml(row.driverId || '')}"
        data-platform="${escapeHtml(row.platform || '')}"
        style="cursor:pointer;"
        title="클릭하여 추가지급·기타지급·BREM프로모션·리스·대여 조정">${cols.map(col => cellHtml(col, row)).join('')}</tr>`).join('');

      if (summaryEl) {
        // 선정산(처리완료)은 이 플랫폼에서 실제 출금한 금액을 그대로 공제한다.
        // 다 못 빼면 총지급액이 음수로 표기된다. 플랫폼 미지정 출금은 반영 못 하므로 알린다.
        const platformLabelKo = state.platform === 'coupang' ? '쿠팡' : '배민';
        const slotName = Number(state.partSlot) ? `부분${state.partSlot}` : '전체';
        let prepaidScope = formatNumber(totals.prepaid);
        if (!state.combined && state.settlementId) {
          const slotPrepaid = Calc().sumRows(computeSlotRows()).prepaid;
          prepaidScope = `${formatNumber(totals.prepaid)} · ${slotName} 합계 ${formatNumber(slotPrepaid)}`;
        } else if (!state.combined) {
          prepaidScope = `${slotName} 합계 ${formatNumber(totals.prepaid)}`;
        } else {
          prepaidScope = `합산 ${formatNumber(totals.prepaid)}`;
        }
        const negative = Number(totals.negativeNetCount || 0);
        const untagged = Number(totals.untaggedWithdrawalCount || 0);
        const notes = [];
        if (negative) {
          notes.push(`총지급액 음수 <strong>${negative}</strong>명(선정산이 지급액보다 큼 — 정상 표기)`);
        }
        if (untagged) {
          notes.push(`플랫폼 미지정 출금 <strong>${untagged}</strong>건(${formatNumber(totals.untaggedWithdrawalAmount)}원) 미반영 — 출금내역에서 쿠팡/배민 지정 필요`);
        }
        const extraNote = notes.length ? ` · <span class="muted-inline">${notes.join(' · ')}</span>` : '';
        const negativeCount = rows.filter(r => Math.round(Number(r.netPay || 0)) < 0).length;
        const negNote = negativeCount
          ? ` · <span class="muted-inline">총지급액 음수 <strong>${negativeCount}</strong>명 — 「마이너스 일괄 맞추기」로 0원 처리 가능</span>`
          : '';
        summaryEl.innerHTML = `대상 <strong>${rows.length}</strong>명 · 지급합계 <strong>${formatNumber(totals.grossPay)}</strong> · 공제합계 <strong>${formatNumber(totals.deductTotal)}</strong> · 총지급액 <strong>${formatNumber(totals.netPay)}</strong>원`
          + ` <span class="muted-inline">(BREM프로모션 ${formatNumber(totals.promo)} · 기타지급 ${formatNumber(totals.other)} · ${platformLabelKo} 선정산(처리완료) ${prepaidScope} · 리스차감 ${formatNumber(totals.leaseFee)} · 대여차감 ${formatNumber(totals.loanFee)})</span>`
          + extraNote + negNote;
      }

      if (state.viewMode === 'retroUnpaid') renderRetro();
      if (state.viewMode === 'final') renderFinal();
      if (state.viewMode === 'spillover') renderSpillover();
    } catch (error) {
      console.error('[settlement-result-direct] render failed', error);
      body.innerHTML = `<tr><td colspan="${colspan}" class="empty">정산 계산 중 오류가 발생했습니다. 새로고침 후에도 같으면 관리자에게 알려주세요. (${escapeHtml(error?.message || error)})</td></tr>`;
      if (summaryEl) summaryEl.textContent = '';
      showToast(error?.message || '정산결과 표시에 실패했습니다.');
    }
  }

  // 엑셀에는 원본 값이 나가야 하므로 태그는 화면 렌더에서만 씌운다.
  function cellHtml(col, row) {
    if (col.tag) return `<td class="settle-col-${col.group}"><span class="weekly-id-tag">${escapeHtml(row[col.key])}</span></td>`;
    const value = col.money === false ? escapeHtml(row[col.key]) : formatNumber(row[col.key]);
    const classes = [`settle-col-${col.group}`];
    if (col.money !== false) classes.push('weekly-amount-cell');
    if (col.note) classes.push('settle-col-note');

    // BREM프로모션·리스차감·대여차감: 칸 클릭으로 이번 정산서만 금액 수정
    // 합산 보기에서는 한 줄이 여러 부분을 합친 것이라 개별 수정을 막는다(부분 탭에서 수정).
    if (!state.combined && state.settlementId && (col.key === 'promo' || col.key === 'leaseFee' || col.key === 'loanFee') && row.driverId && row.settlementId) {
      classes.push('settle-fee-editable');
      const title = col.key === 'promo'
        ? `${col.label} — 클릭하여 수기 입력 (0=없앰)`
        : col.key === 'leaseFee'
          ? `${col.label} — 클릭하여 수기 입력 (0=없앰)`
          : `${col.label} — 클릭하여 수정 (0=없앰, 자동=ERP복원)`;
      return `<td class="${classes.join(' ')}" title="${escapeHtml(title)}"
        data-settle-fee-edit="1"
        data-fee-kind="${escapeHtml(col.key === 'promo' ? 'promotion' : col.key)}"
        data-settlement-id="${escapeHtml(row.settlementId)}"
        data-driver-id="${escapeHtml(row.driverId)}"
        data-driver-name="${escapeHtml(row.name || '')}"
        data-z-lock="${row.useSheetPayout ? '1' : '0'}"
        data-current-amount="${Math.max(0, Math.round(Number(row[col.key] || 0)))}"
        style="cursor:pointer;">${value}</td>`;
    }

    // 총지급액이 Z열 지급액으로 고정된 기사는 배지를 붙여 한눈에 식별시킨다.
    // (배지는 화면 표시 전용 — 계산·엑셀 값에는 영향 없음)
    if (col.key === 'netPay' && row.useSheetPayout) {
      const inner = col.strong ? `<strong>${value}</strong>` : value;
      return `<td class="${classes.join(' ')}" title="Z열 지급액 고정 — 지급·차감을 수정해도 총지급액은 이 값으로 고정됩니다. 상세에서 「Z고정 해제」 가능">${inner} <span class="z-lock-badge">Z고정</span></td>`;
    }

    return `<td class="${classes.join(' ')}">${col.strong ? `<strong>${value}</strong>` : value}</td>`;
  }

  function closeFinalDetailModal() {
    const modal = $('#settlementFinalDetailModal');
    if (modal) modal.hidden = true;
  }

  function moneyLi(label, value) {
    return `<li>${escapeHtml(label)}: <strong>${formatNumber(value)}</strong>원</li>`;
  }

  function refreshAfterDetailSave() {
    markFinalStale();
    if (state.viewMode === 'final') renderFinal();
    else {
      render();
      if (state.viewMode === 'spillover') renderSpillover();
    }
  }

  async function openFinalDetailModal(row) {
    if (!row?.driverId || !row?.settlementId) {
      showToast('이 행은 지급·차감을 수정할 수 없습니다.');
      return;
    }
    if (isCombinedSettlementId(row.settlementId)) {
      showToast(COMBINED_EDIT_BLOCKED);
      return;
    }
    await window.BremStorage?.ensureSectionLoaded?.('settlement-result-direct');
    await window.BremStorage.directSettlementAdjustments?.reloadFromServer?.();
    const sameRow = (r) => (
      String(r.settlementId || '') === String(row.settlementId || '')
      && String(r.driverId || '') === String(row.driverId || '')
      && String(r.platform || '') === String(row.platform || '')
    );
    const fresh = (state.viewMode === 'final' ? finalRows() : computeRows()).find(sameRow) || row;
    fillFinalDetailModal(fresh);
  }

  function fillFinalDetailModal(row) {
    const modal = $('#settlementFinalDetailModal');
    if (!modal) return;
    const platKo = row.platform === 'coupang' ? '쿠팡' : '배민';
    const titleEl = $('#settlementFinalDetailTitle');
    const metaEl = $('#settlementFinalDetailMeta');
    const payList = $('#settlementFinalDetailPayList');
    const deductList = $('#settlementFinalDetailDeductList');
    if (titleEl) titleEl.textContent = `${row.name || '-'} · 지급·차감 조정`;
    if (metaEl) {
      metaEl.textContent = `${platKo} · ID ${row.idLabel || '-'} · 건수 ${formatNumber(row.callCount)} · 총지급액 ${formatNumber(row.netPay)}원`;
    }
    // Z열 지급 고정 기사: 수정해도 총지급액이 안 바뀐다는 것을 경고하고 해제 버튼을 노출한다.
    const zLocked = row.useSheetPayout === true;
    state.detailZLocked = zLocked;
    const zBanner = $('#settlementFinalDetailZLock');
    if (zBanner) {
      zBanner.hidden = !zLocked;
      if (zLocked) {
        zBanner.innerHTML = `⚠️ 이 기사는 <strong>Z열 지급 고정</strong>(총지급액 ${formatNumber(row.netPay)}원)입니다. `
          + `아래 지급·차감을 수정해도 <strong>총지급액은 바뀌지 않습니다.</strong> `
          + `수정을 총지급액에 반영하려면 「Z고정 해제」를 누르세요.`;
      }
    }
    const releaseBtn = $('#settlementFinalDetailReleaseZBtn');
    if (releaseBtn) {
      releaseBtn.hidden = !zLocked;
      releaseBtn.dataset.settlementId = row.settlementId || '';
      releaseBtn.dataset.driverId = row.driverId || '';
      releaseBtn.dataset.driverName = row.name || '';
    }
    if (payList) {
      payList.innerHTML = [
        moneyLi('배달료', row.deliveryFee),
        moneyLi('추가지급(미션)', row.missionPay),
        moneyLi('기타지급', row.other),
        moneyLi('BREM프로모션', row.promo),
        moneyLi('지급합계', row.grossPay)
      ].join('');
    }
    if (deductList) {
      deductList.innerHTML = [
        moneyLi('차감내역', row.deductionDetail),
        moneyLi('고용보험', row.employmentInsurance),
        moneyLi('산재보험', row.accidentInsurance),
        moneyLi('시간제보험', row.hourlyInsurance),
        moneyLi('원천세', row.withholdingTax),
        moneyLi('프로모션원천세', row.promotionWithholdingTax),
        moneyLi('콜수수료', row.callFee),
        moneyLi('일일정산수수료', row.dailySettlementFee),
        moneyLi('선정산(처리완료)', row.prepaid),
        moneyLi('리스차감(현재)', row.leaseFee),
        moneyLi('대여차감(현재)', row.loanFee),
        moneyLi('공제합계', row.deductTotal)
      ].join('');
    }
    const sid = $('#settlementFinalDetailSettlementId');
    const did = $('#settlementFinalDetailDriverId');
    const dname = $('#settlementFinalDetailDriverName');
    const missionInput = $('#settlementFinalDetailMissionPay');
    const otherInput = $('#settlementFinalDetailOtherPay');
    const promoInput = $('#settlementFinalDetailPromo');
    const leaseInput = $('#settlementFinalDetailLeaseFee');
    const loanInput = $('#settlementFinalDetailLoanFee');
    if (sid) sid.value = row.settlementId || '';
    if (did) did.value = row.driverId || '';
    if (dname) dname.value = row.name || '';
    if (missionInput) missionInput.value = String(Math.max(0, Math.round(Number(row.missionPay || 0))));
    if (otherInput) otherInput.value = String(Math.max(0, Math.round(Number(row.other || 0))));
    if (promoInput) promoInput.value = String(Math.max(0, Math.round(Number(row.promo || 0))));
    if (leaseInput) leaseInput.value = String(Math.max(0, Math.round(Number(row.leaseFee || 0))));
    if (loanInput) loanInput.value = String(Math.max(0, Math.round(Number(row.loanFee || 0))));
    detailInitial.missionPay = Math.max(0, Math.round(Number(row.missionPay || 0)));
    detailInitial.other = Math.max(0, Math.round(Number(row.other || 0)));
    detailInitial.promo = Math.max(0, Math.round(Number(row.promo || 0)));
    detailInitial.leaseFee = Math.max(0, Math.round(Number(row.leaseFee || 0)));
    detailInitial.loanFee = Math.max(0, Math.round(Number(row.loanFee || 0)));
    updatePromoTaxHint();
    modal.hidden = false;
    promoInput?.focus?.();
  }

  function parseMoneyInput(selector) {
    return Math.max(0, Math.round(Number(String($(selector)?.value || '0').replace(/,/g, '')) || 0));
  }

  function updatePromoTaxHint() {
    const hint = $('#settlementFinalDetailPromoTaxHint');
    if (!hint || typeof Calc()?.promoTax !== 'function') return;
    const promo = parseMoneyInput('#settlementFinalDetailPromo');
    const other = parseMoneyInput('#settlementFinalDetailOtherPay');
    const tax = Calc().promoTax(promo + other);
    hint.textContent = `프로모션원천세 ${(tax || 0).toLocaleString('ko-KR')}원 = (BREM프로모션 ${promo.toLocaleString('ko-KR')} + 기타지급 ${other.toLocaleString('ko-KR')}) × 3.3%`;
  }

  function patchRiderManualAdjustments(settlementId, driverId, patch) {
    const weekly = window.BremStorage?.weeklySettlements;
    if (!weekly?.getById || !weekly?.save) return;
    const settlement = weekly.getById(settlementId, 'direct') || weekly.getById(settlementId);
    if (!settlement) return;
    const target = String(driverId || '').trim();
    let changed = false;
    const riders = (settlement.riders || []).map(rider => {
      if (String(rider.matchedRiderId || '').trim() !== target) return rider;
      changed = true;
      if (patch == null) {
        if (!rider.manualAdjustments) return rider;
        const next = { ...rider };
        delete next.manualAdjustments;
        return next;
      }
      const prev = (rider.manualAdjustments && typeof rider.manualAdjustments === 'object')
        ? rider.manualAdjustments
        : {};
      return {
        ...rider,
        manualAdjustments: {
          ...prev,
          ...patch,
          updatedAt: new Date().toISOString()
        }
      };
    });
    if (!changed) return;
    weekly.save({ ...settlement, riders });
  }

  // Z열 지급 고정 해제: rider.amounts.useSheetPayout/payoutOverride 만 끈다.
  // 계산식은 손대지 않으며, 해제되면 netPay 가 기존 계산식(지급합계−공제합계)으로 복귀한다.
  async function releaseSheetPayoutLock(settlementId, driverId, driverName) {
    const weekly = window.BremStorage?.weeklySettlements;
    if (!weekly?.getById || !weekly?.save) {
      showToast('저장소를 불러오지 못했습니다.');
      return;
    }
    const settlement = weekly.getById(settlementId, 'direct') || weekly.getById(settlementId);
    if (!settlement) {
      showToast('정산서를 찾을 수 없습니다.');
      return;
    }
    const target = String(driverId || '').trim();
    let changed = false;
    const riders = (settlement.riders || []).map(rider => {
      if (String(rider.matchedRiderId || '').trim() !== target) return rider;
      const amounts = rider.amounts;
      if (!amounts) return rider;
      const locked = amounts.useSheetPayout === true
        || amounts.useSheetPayout === 1
        || amounts.useSheetPayout === 'true'
        || Number(amounts.payoutOverride) > 0;
      if (!locked) return rider;
      changed = true;
      return { ...rider, amounts: { ...amounts, useSheetPayout: false, payoutOverride: 0 } };
    });
    if (!changed) {
      showToast('이미 Z고정이 해제된 상태입니다.');
      return;
    }
    weekly.save({ ...settlement, riders });
    await window.BremStorage.flushStorage?.();
    showToast(`${driverName || driverId} · Z고정 해제 · 총지급액이 계산식(지급합계−공제합계)으로 복귀`);
    closeFinalDetailModal();
    refreshAfterDetailSave();
  }

  const COMBINED_EDIT_BLOCKED = '합산(주 전체) 보기에서는 지급·차감을 고칠 수 없습니다. 부분 탭(부분1·2)에서 고쳐주세요.';

  function isCombinedSettlementId(id) {
    return String(id || '').startsWith('combined-');
  }

  async function saveFinalDetailFees({ restoreAuto = false } = {}) {
    const settlementId = String($('#settlementFinalDetailSettlementId')?.value || '').trim();
    const driverId = String($('#settlementFinalDetailDriverId')?.value || '').trim();
    const driverName = String($('#settlementFinalDetailDriverName')?.value || '').trim();
    const store = window.BremStorage?.directSettlementAdjustments;
    if (!settlementId || !driverId || !store?.applyEntries) {
      showToast('저장할 수 없습니다.');
      return;
    }
    if (isCombinedSettlementId(settlementId)) {
      showToast(COMBINED_EDIT_BLOCKED);
      return;
    }
    await window.BremStorage?.ensureSectionLoaded?.('settlement-result-direct');
    if (restoreAuto) {
      // 추가지급 → 주정산서 금액, 기타지급 → 0, 리스 → 0(수기만), 대여 → ERP 자동
      // BREM프로모션은 수기/ERP 값이 섞여 있어 자동복원에서 건드리지 않는다.
      store.removeDriver('missionPay', settlementId, driverId);
      store.removeDriver('other', settlementId, driverId);
      store.removeDriver('leaseFee', settlementId, driverId);
      store.removeDriver('loanFee', settlementId, driverId);
      patchRiderManualAdjustments(settlementId, driverId, null);
      await window.BremStorage.flushStorage?.();
      showToast('자동복원 · 추가지급(주정산서) · 기타지급 0 · 리스 0(수기) · 대여 ERP · BREM프로모션 유지');
      closeFinalDetailModal();
      refreshAfterDetailSave();
      return;
    }
    const missionPay = parseMoneyInput('#settlementFinalDetailMissionPay');
    const otherPay = parseMoneyInput('#settlementFinalDetailOtherPay');
    const promo = parseMoneyInput('#settlementFinalDetailPromo');
    const leaseFee = parseMoneyInput('#settlementFinalDetailLeaseFee');
    const loanFee = parseMoneyInput('#settlementFinalDetailLoanFee');
    if (![missionPay, otherPay, promo, leaseFee, loanFee].every(Number.isFinite)) {
      showToast('금액은 숫자로 입력하세요.');
      return;
    }
    // Z열 지급 고정 기사는 저장해도 총지급액이 안 바뀌므로, 바뀐 값이 있으면 명확히 경고한다.
    if (state.detailZLocked) {
      const willChange = missionPay !== detailInitial.missionPay
        || otherPay !== detailInitial.other
        || promo !== detailInitial.promo
        || leaseFee !== detailInitial.leaseFee
        || loanFee !== detailInitial.loanFee;
      if (willChange) {
        const ok = window.confirm(
          '이 기사는 Z열 지급 고정입니다.\n'
          + '지급·차감을 저장해도 총지급액은 그대로 유지됩니다.\n\n'
          + '총지급액에 반영하려면 저장을 취소하고 「Z고정 해제」를 먼저 누르세요.\n\n'
          + '그래도 이대로 저장할까요? (총지급액은 안 바뀜)'
        );
        if (!ok) return;
      }
    }
    const entry = { driverId, driverName, source: 'manual' };
    const patch = {};
    if (missionPay !== detailInitial.missionPay) {
      store.applyEntries('missionPay', settlementId, [{ ...entry, amount: missionPay }]);
      patch.missionPay = missionPay;
    }
    if (otherPay !== detailInitial.other) {
      store.applyEntries('other', settlementId, [{ ...entry, amount: otherPay }]);
      patch.other = otherPay;
    }
    if (promo !== detailInitial.promo) {
      store.applyEntries('promotion', settlementId, [{ ...entry, amount: promo }]);
      patch.promo = promo;
    }
    if (leaseFee !== detailInitial.leaseFee) {
      store.applyEntries('leaseFee', settlementId, [{ ...entry, amount: leaseFee }]);
      patch.leaseFee = leaseFee;
    }
    if (loanFee !== detailInitial.loanFee) {
      store.applyEntries('loanFee', settlementId, [{ ...entry, amount: loanFee }]);
      patch.loanFee = loanFee;
    }
    if (!Object.keys(patch).length) {
      showToast('바뀐 금액이 없습니다.');
      return;
    }
    patchRiderManualAdjustments(settlementId, driverId, patch);
    await window.BremStorage.flushStorage?.();
    showToast(
      `저장 · 추가 ${missionPay.toLocaleString('ko-KR')} · 기타 ${otherPay.toLocaleString('ko-KR')}`
      + ` · 프로모션 ${promo.toLocaleString('ko-KR')} · 리스 ${leaseFee.toLocaleString('ko-KR')} · 대여 ${loanFee.toLocaleString('ko-KR')}`
    );
    closeFinalDetailModal();
    refreshAfterDetailSave();
  }

  function editLeaseLoanFeeCell(cell) {
    const kind = String(cell.getAttribute('data-fee-kind') || '').trim();
    const settlementId = String(cell.getAttribute('data-settlement-id') || '').trim();
    const driverId = String(cell.getAttribute('data-driver-id') || '').trim();
    const driverName = String(cell.getAttribute('data-driver-name') || '').trim();
    const current = Math.max(0, Math.round(Number(cell.getAttribute('data-current-amount') || 0)));
    const allowed = new Set(['promotion', 'leaseFee', 'loanFee']);
    if (!allowed.has(kind) || !settlementId || !driverId) return;
    if (isCombinedSettlementId(settlementId)) {
      showToast(COMBINED_EDIT_BLOCKED);
      return;
    }
    const store = window.BremStorage?.directSettlementAdjustments;
    if (!store?.applyEntries || !store?.removeDriver) {
      showToast('저장소를 불러오지 못했습니다.');
      return;
    }
    // Z열 지급 고정 기사: 이 칸을 수정해도 총지급액은 안 바뀐다는 것을 먼저 경고한다.
    if (cell.getAttribute('data-z-lock') === '1') {
      const ok = window.confirm(
        `${driverName || driverId} 님은 Z열 지급 고정입니다.\n`
        + '이 값을 수정해도 총지급액은 바뀌지 않습니다.\n\n'
        + '총지급액에 반영하려면 정산 상세(행 클릭)에서 「Z고정 해제」를 먼저 누르세요.\n\n'
        + '그래도 이 항목만 수정할까요?'
      );
      if (!ok) return;
    }
    const label = kind === 'promotion' ? 'BREM프로모션' : (kind === 'leaseFee' ? '리스차감' : '대여차감');
    const help = kind === 'promotion'
      ? `숫자 = 이번 정산서 수기 금액 · 0 = 없앰\n(저장 후 프로모션원천세 3.3%가 다시 계산됩니다)`
      : kind === 'leaseFee'
        ? `숫자 = 이번 정산서 수기 차감 · 0 = 없앰\n(ERP 자동 반영 없음 — 주 끝나면 직접 입력)`
        : `숫자 = 이번 정산서에 적용 · 0 = 없앰 · 자동 = ERP 자동계산으로 복원`;
    const input = window.prompt(
      `${label} (${driverName || driverId})\n${help}\n현재: ${current.toLocaleString('ko-KR')}원`,
      String(current)
    );
    if (input == null) return;
    const trimmed = String(input).trim();
    if (kind !== 'promotion' && (!trimmed || trimmed === '자동' || trimmed.toLowerCase() === 'auto')) {
      store.removeDriver(kind, settlementId, driverId);
      void window.BremStorage.flushStorage?.();
      markFinalStale();
      showToast(kind === 'leaseFee'
        ? `${label} 수기 해제 · 0원`
        : `${label} 자동계산으로 복원했습니다.`);
      if (state.viewMode === 'final') renderFinal();
      else {
        render();
        if (state.viewMode === 'spillover') renderSpillover();
      }
      return;
    }
    const amount = Math.max(0, Math.round(Number(String(trimmed).replace(/,/g, ''))));
    if (!Number.isFinite(amount)) {
      showToast(kind === 'promotion' ? '금액을 숫자로 입력하세요.' : '금액을 숫자로 입력하세요. (자동복원은 「자동」)');
      return;
    }
    store.applyEntries(kind, settlementId, [{
      driverId,
      amount,
      driverName,
      source: 'manual'
    }]);
    if (kind === 'promotion') {
      patchRiderManualAdjustments(settlementId, driverId, { promo: amount });
    }
    void window.BremStorage.flushStorage?.();
    markFinalStale();
    showToast(`${label} ${amount.toLocaleString('ko-KR')}원으로 반영했습니다.`);
    if (state.viewMode === 'final') renderFinal();
    else {
      render();
      if (state.viewMode === 'spillover') renderSpillover();
    }
  }

  function exportExcel() {
    const rows = computeRows();
    if (!rows.length) {
      showToast('내보낼 데이터가 없습니다.');
      return;
    }
    if (!window.XLSX) {
      showToast('엑셀 모듈을 불러오지 못했습니다.');
      return;
    }
    const cols = columns();
    const data = [
      cols.map(col => col.label),
      ...rows.map(row => cols.map(col => row[col.key]))
    ];
    const ws = window.XLSX.utils.aoa_to_sheet(data);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, '정산결과');
    const platform = state.platform === 'coupang' ? '쿠팡' : '배민';
    const week = settlementWeek(currentSettlement());
    window.XLSX.writeFile(wb, `정산결과_직계약_${platform}_${week}.xlsx`);
  }

  async function loadWithdrawals(options = {}) {
    const week = state.week || settlementWeek(currentSettlement()) || weekStartKey();
    if (!options.force && state.withdrawalsWeek === week && Array.isArray(state.withdrawals)) {
      return;
    }
    try {
      if (options.force) {
        await window.BremStorage?.ensureLeaseErpKeysLoaded?.();
        await window.BremStorage?.payrollDailySettlement?.reloadWithdrawalHoldsFromServer?.();
      }
      const weekEnd = Calc().weekEndFromStart?.(week);
      if (week && weekEnd && (options.force || state.withdrawalsWeek !== week)) {
        await window.BremStorage?.ensureSettlementsSinceDate?.(week, { untilDate: weekEnd });
      }
      const fetchApi = window.BremStorage?.payrollWithdrawal?.fetchFromAdminApi;
      if (typeof fetchApi === 'function') {
        state.withdrawals = await fetchApi({ weekStart: week });
        state.withdrawalsWeek = week;
        return;
      }
    } catch (error) {
      console.warn('[BREM] settlement-result: withdrawal fetch failed, fallback to cache:', error);
    }
    state.withdrawals = window.BremStorage?.payrollWithdrawal?.getAll?.() || [];
    state.withdrawalsWeek = week;
  }

  async function reload() {
    invalidateSettlementCache();
    await refresh(state.platform, { force: true });
    showToast('정산결과를 다시 불러왔습니다.');
  }

  // 마이너스(총지급액<0) 를 0으로 만들기 위해 기타지급에 얹을 그로스업 금액.
  // 기타지급 X 를 올리면 프로모션원천세 3.3% 도 오르므로, 순증 = X*(1-0.033).
  // 스필오버에서도 선정산_A 는 고정이라 net' = net + X - Δ원천세 로 정확히 0에 도달한다.
  // taxRow: 기타지급을 실제로 얹을 정산서 줄. 원천세는 그 줄의 (프로모션+기타지급) 기준으로만 바뀐다.
  function grossUpForZero(row, taxRow = row) {
    const net = Math.round(Number(row.netPay || 0));
    if (net >= 0) return 0;
    const promoPlusOther = Math.round(Number(taxRow.promo || 0) + Number(taxRow.other || 0));
    const curTax = Math.floor(promoPlusOther * 0.033);
    const start = Math.max(0, Math.floor(-net / (1 - 0.033)) - 5);
    for (let x = start; x <= start + 200; x += 1) {
      const newTax = Math.floor((promoPlusOther + x) * 0.033);
      const newNet = net + x - (newTax - curTax);
      if (newNet >= 0) return x;
    }
    return Math.ceil(-net / (1 - 0.033));
  }

  function buildNegativeFixPlans(negatives) {
    const store = window.BremStorage?.directSettlementAdjustments;
    const bySettlement = new Map();
    const retro = [];
    (Array.isArray(negatives) ? negatives : []).forEach(row => {
      // 합산 줄은 합성 id 라 저장할 곳이 없다. 그 기사의 마지막 부분 정산서에 얹는다.
      // Z열 고정 부분은 기타지급을 얹어도 총지급액이 안 바뀌므로 고정이 아닌 부분을 우선한다.
      const parts = Array.isArray(row._parts) ? row._parts.filter(part => part?.settlementId) : [];
      const unlocked = parts.filter(part => !part.useSheetPayout);
      const pool = unlocked.length ? unlocked : parts;
      const target = pool.length ? pool[pool.length - 1] : row;
      const settlementId = String(target.settlementId || '').trim();
      const driverId = String(row.driverId || '').trim();
      if (!settlementId || !driverId || settlementId.startsWith('combined-')) return;
      const x = grossUpForZero(row, target);
      if (x <= 0) return;
      const otherMap = store?.getSettlement?.('other', settlementId) || {};
      const prev = otherMap[driverId] || {};
      const platform = String(row.platform || '').trim();
      const list = bySettlement.get(settlementId) || [];
      list.push({
        driverId,
        amount: x,
        driverName: row.name,
        baeminId: prev.baeminId || (platform === 'baemin' ? row.idLabel : ''),
        coupangId: prev.coupangId || (platform === 'coupang' ? row.idLabel : '')
      });
      bySettlement.set(settlementId, list);

      const shortfall = Math.abs(Math.round(Number(row.netPay || 0)));
      const leaseFee = Math.max(0, Math.round(Number(row.leaseFee || 0)));
      const loanFee = Math.max(0, Math.round(Number(row.loanFee || 0)));
      const prepaid = Math.max(0, Math.round(Number(row.prepaid || 0)));
      const feeSum = leaseFee + loanFee + prepaid;
      const unpaidBalance = feeSum > 0 ? shortfall : 0;
      const reasonParts = [];
      if (leaseFee > 0) reasonParts.push(`리스차감 ${leaseFee.toLocaleString('ko-KR')}`);
      if (loanFee > 0) reasonParts.push(`대여차감 ${loanFee.toLocaleString('ko-KR')}`);
      if (prepaid > 0) reasonParts.push(`선정산 ${prepaid.toLocaleString('ko-KR')}`);
      if (feeSum <= 0) reasonParts.push('고용·산재 로스(회사부담)');
      retro.push({
        driverId,
        name: row.name,
        idLabel: row.idLabel,
        platform,
        amount: x,
        grossUpAmount: x,
        unpaidBalance,
        leaseFee,
        loanFee,
        prepaid,
        status: 'logged',
        lossType: feeSum > 0 ? 'recoverable' : 'insurance_loss',
        reason: reasonParts.join(' · ') || '',
        settlementId
      });
    });
    return { bySettlement, retro };
  }

  function platformKo(platform) {
    return platform === 'coupang' ? '쿠팡' : '배민';
  }

  // ERP 대여차감은 사람별 총액을 쿠팡·배민의 남은 한도대로 나눈다.
  // 기타지급을 얹으면 한도가 바뀌어 배분이 옮겨갈 수 있어, 맞추기 전후 배분을 비교한다.
  function loanSplitByDriver(week) {
    const allWeek = weekSettlementsForAllocation(week);
    const out = new Map();
    if (!allWeek.length) return out;
    const dateRange = Calc().partDateRange?.(allWeek) || {};
    const dailySettlements = window.BremStorage?.settlements?.getAll?.() || [];
    const allocation = Calc().allocateWeekWithdrawals(
      state.withdrawals,
      week,
      Calc().buildWeekCapacityMap(allWeek),
      { dateRange, weekSettlements: allWeek, dailySettlements }
    );
    const spill = Calc().buildLeaseLoanSpilloverAllocation(allWeek, {
      week,
      withdrawals: state.withdrawals,
      dateRange,
      dailySettlements,
      _allocation: allocation
    });
    spill.loanAlloc.forEach((alloc, key) => {
      out.set(key, {
        coupang: Math.round(Number(alloc?.coupang || 0)),
        baemin: Math.round(Number(alloc?.baemin || 0))
      });
    });
    return out;
  }

  function driverLoanKey(driverId) {
    return Calc().canonicalDriverKey?.(driverId) || String(driverId || '');
  }

  // 맞추기 직후 검증: 대상 줄이 0원 이상이 됐는지, 대여차감 배분이 그대로인지.
  function verifyNegativeFix(retro, beforeLoan, afterLoan, rowsAfter) {
    const issues = [];
    const seen = new Set();
    retro.forEach(r => {
      const key = driverLoanKey(r.driverId);
      if (seen.has(key)) return;
      seen.add(key);
      const before = beforeLoan.get(key) || { coupang: 0, baemin: 0 };
      const after = afterLoan.get(key) || { coupang: 0, baemin: 0 };
      if (before.coupang !== after.coupang || before.baemin !== after.baemin) {
        issues.push(`· ${r.name} 대여차감 배분 바뀜: 쿠팡 ${formatNumber(before.coupang)}→${formatNumber(after.coupang)}`
          + ` · 배민 ${formatNumber(before.baemin)}→${formatNumber(after.baemin)}`);
      }
    });
    if (Array.isArray(rowsAfter)) {
      retro.forEach(r => {
        const stillNegative = rowsAfter.filter(row => (
          String(row.driverId || '') === String(r.driverId || '')
          && String(row.platform || '') === String(r.platform || '')
          && Math.round(Number(row.netPay || 0)) < 0
        ));
        stillNegative.forEach(row => {
          issues.push(`· ${r.name} (${platformKo(r.platform)}) 아직 ${formatNumber(Math.round(Number(row.netPay || 0)))}원`);
        });
      });
    }
    return issues;
  }

  async function applyNegativeFixPlans(week, bySettlement, retro, options = {}) {
    const store = window.BremStorage?.directSettlementAdjustments;
    if (!store) { showToast('조정 저장소를 사용할 수 없습니다.'); return false; }
    if (!bySettlement.size || !retro.length) { showToast('맞출 금액이 없습니다.'); return false; }

    const beforeLoan = loanSplitByDriver(week);
    const loanRisk = retro.filter(r => {
      const split = beforeLoan.get(driverLoanKey(r.driverId));
      return split && (split.coupang + split.baemin) > 0;
    });

    const recoverable = retro.filter(r => r.unpaidBalance > 0 || (r.leaseFee + r.loanFee + r.prepaid) > 0);
    const insuranceLoss = retro.length - recoverable.length;
    const preview = retro.slice(0, 15)
      .map(r => {
        const transfer = resolveTransferUnpaid(r);
        return `· ${r.name} (${platformKo(r.platform)} ${r.idLabel}) 이관 ${formatNumber(transfer)}원 · 그로스업 +${formatNumber(r.amount)}원`
          + (transfer <= 0 ? ' [회사로스]' : '')
          + (r.reason ? ` [${r.reason}]` : '');
      });
    const more = retro.length > 15 ? `\n외 ${retro.length - 15}명` : '';
    const scope = options.scopeLabel || '선택한 정산서';
    const ok = window.confirm(
      [
        `${scope} · ${retro.length}명의 마이너스를 0원으로 맞춥니다.`,
        '마이너스만큼 기타지급을 올리고, 원천세 3.3%까지 반영(그로스업)합니다.',
        `회수대상(리스·대여·선정산·미납) ${recoverable.length}명 · 고용·산재 회사로스 ${insuranceLoss}명(이관 선택 불가)`,
        '차감관리 이관은 자동이 아닙니다. 「소급분」탭에서 이관액 있는 건만 선택해 보내세요.',
        ...(loanRisk.length
          ? [`※ ERP 대여차감이 있는 기사 ${loanRisk.length}명(${loanRisk.slice(0, 5).map(r => r.name).join(', ')}${loanRisk.length > 5 ? ' 외' : ''}) — 맞춘 뒤 쿠팡·배민 배분이 그대로인지 자동 확인합니다.`]
          : []),
        '',
        ...preview
      ].join('\n') + more + '\n\n적용할까요?'
    );
    if (!ok) return false;

    // 더하기로 저장해야 다른 탭에서 그 사이 넣은 기타지급 위에 그로스업만 얹힌다.
    bySettlement.forEach((entries, settlementId) => {
      store.applyEntries('other', settlementId, entries, { add: true });
    });
    window.BremStorage?.directRetroAdjustments?.add?.(week, retro);
    await window.BremStorage?.awaitPersist?.(window.BremStorage.flushStorage?.());
    markFinalStale();
    if (typeof BremFinalDeposit !== 'undefined') void BremFinalDeposit.refresh?.();

    const issues = verifyNegativeFix(
      retro,
      beforeLoan,
      loanSplitByDriver(week),
      typeof options.recompute === 'function' ? options.recompute() : null
    );
    if (issues.length) {
      window.alert([
        `⚠️ 일괄 맞춤 후 확인이 필요한 기사 ${issues.length}건`,
        '',
        ...issues.slice(0, 20),
        issues.length > 20 ? `외 ${issues.length - 20}건` : '',
        '',
        '대여차감이 다른 플랫폼으로 옮겨가 0원이 안 됐거나 다른 줄 금액이 바뀌었습니다.',
        '최종입금 엑셀을 받기 전에 이 기사들의 쿠팡·배민 줄을 확인하고,',
        '필요하면 부분 탭에서 대여차감을 수기로 고정한 뒤 다시 맞추세요.'
      ].filter(Boolean).join('\n'));
      showToast(`${retro.length}명 맞춤 · 확인 필요 ${issues.length}건`);
    } else {
      showToast(`${retro.length}명 일괄 맞춤 완료 · 총지급액 0원 · 대여차감 배분 변동 없음 (소급분 기록)`);
    }
    return true;
  }

  async function batchFixNegatives() {
    const settlement = currentSettlement();
    if (!settlement) { showToast('정산서를 먼저 선택하세요.'); return; }
    const negatives = computeRows().filter(r => Math.round(Number(r.netPay || 0)) < 0 && r.driverId);
    if (!negatives.length) { showToast('마이너스(총지급액<0)인 기사가 없습니다.'); return; }
    const { bySettlement, retro } = buildNegativeFixPlans(negatives);
    const applied = await applyNegativeFixPlans(settlementWeek(settlement), bySettlement, retro, {
      scopeLabel: `${platformKo(settlement.platform)} · ${settlementRegionLabel(settlement) || settlement.id}`,
      recompute: () => computeRows()
    });
    if (applied) {
      render();
      if (state.viewMode === 'final') renderFinal();
    }
  }

  async function batchFixFinalNegatives() {
    const week = finalWeek();
    if (!week) { showToast('정산주(수요일)를 선택하세요.'); return; }
    const negatives = finalRows().filter(r => Math.round(Number(r.netPay || 0)) < 0 && r.driverId);
    if (!negatives.length) { showToast('마이너스(총지급액<0)인 기사가 없습니다.'); return; }
    const { bySettlement, retro } = buildNegativeFixPlans(negatives);
    const applied = await applyNegativeFixPlans(week, bySettlement, retro, {
      scopeLabel: `최종결산 ${week}(수) 주 전체`,
      recompute: () => finalRows()
    });
    if (applied) {
      renderFinal();
      if (state.viewMode === 'retroUnpaid') renderRetro();
    }
  }

  function retroStatusLabel(status) {
    if (status === 'sent_to_deduction') return '차감관리 이관';
    if (status === 'skipped') return '제외';
    return '기록됨';
  }

  /** 차감/미납으로 보낼 금액. 그로스업(회사 고용·산재 로스)은 포함하지 않음. */
  function resolveTransferUnpaid(entry) {
    const leaseFee = Math.max(0, Math.round(Number(entry?.leaseFee || 0)));
    const loanFee = Math.max(0, Math.round(Number(entry?.loanFee || 0)));
    const prepaid = Math.max(0, Math.round(Number(entry?.prepaid || 0)));
    const feeSum = leaseFee + loanFee + prepaid;
    const unpaid = Math.max(0, Math.round(Number(entry?.unpaidBalance || 0)));
    // 리스·대여·선정산이 전혀 없으면 회사로스 → 이관액 0
    if (feeSum <= 0 && unpaid <= 0) return 0;
    if (feeSum <= 0) return 0;
    return unpaid > 0 ? unpaid : feeSum;
  }

  function isCompanyLoss(row) {
    return resolveTransferUnpaid(row) <= 0;
  }

  function isRetroSelectable(row) {
    if (String(row?.status || '') === 'sent_to_deduction') return false;
    return resolveTransferUnpaid(row) > 0;
  }

  function collectRetroRows() {
    const store = window.BremStorage?.directRetroAdjustments;
    const all = store?.getAll?.() || {};
    const q = String(state.retroSearch || '').trim().toLowerCase();
    const weekFilter = String(state.retroWeekFilter || '').slice(0, 10);
    const rows = [];
    Object.keys(all).sort((a, b) => b.localeCompare(a)).forEach(wk => {
      if (weekFilter && wk !== weekFilter) return;
      Object.entries(all[wk] || {}).forEach(([entryKey, r]) => {
        if (!r) return;
        const name = String(r.name || '');
        const idLabel = String(r.idLabel || '');
        if (q && !`${name} ${idLabel} ${r.driverId || ''}`.toLowerCase().includes(q)) return;
        rows.push({
          weekStart: wk,
          entryKey,
          ...r,
          unpaidBalance: Math.max(0, Math.round(Number(r.unpaidBalance != null ? r.unpaidBalance : 0))),
          grossUpAmount: Math.max(0, Math.round(Number(r.grossUpAmount != null ? r.grossUpAmount : r.amount || 0))),
          leaseFee: Math.max(0, Math.round(Number(r.leaseFee || 0))),
          loanFee: Math.max(0, Math.round(Number(r.loanFee || 0))),
          prepaid: Math.max(0, Math.round(Number(r.prepaid || 0))),
          status: String(r.status || 'logged')
        });
      });
    });
    return rows;
  }

  function fillRetroWeekFilter() {
    const select = $('#settlementRetroWeekFilter');
    if (!select) return;
    const all = window.BremStorage?.directRetroAdjustments?.getAll?.() || {};
    const weeks = Object.keys(all).sort((a, b) => b.localeCompare(a));
    const current = state.retroWeekFilter || select.value || '';
    select.innerHTML = `<option value="">전체 주</option>${weeks.map(wk =>
      `<option value="${escapeHtml(wk)}"${wk === current ? ' selected' : ''}>${escapeHtml(wk)}(수)</option>`
    ).join('')}`;
    state.retroWeekFilter = select.value || '';
  }

  function renderRetro() {
    const body = $('#settlementResultRetroBody');
    const summaryEl = $('#settlementRetroSummary');
    if (!body) return;
    fillRetroWeekFilter();
    const rows = collectRetroRows();
    if (!rows.length) {
      body.innerHTML = '<p class="form-help">표시할 소급분·미납 내역이 없습니다. 「마이너스 일괄 맞추기」후 여기에 쌓입니다.</p>';
      if (summaryEl) summaryEl.textContent = '';
      return;
    }

    let unpaidSum = 0;
    let grossSum = 0;
    let transferSum = 0;
    let sentCount = 0;
    let lossCount = 0;
    rows.forEach(r => {
      unpaidSum += r.unpaidBalance;
      grossSum += r.grossUpAmount;
      const t = resolveTransferUnpaid(r);
      if (t > 0 && r.status !== 'sent_to_deduction') transferSum += t;
      if (r.status === 'sent_to_deduction') sentCount += 1;
      if (isCompanyLoss(r) && r.status !== 'sent_to_deduction') lossCount += 1;
    });
    const selectableCount = rows.filter(isRetroSelectable).length;
    if (summaryEl) {
      summaryEl.innerHTML = `표시 <strong>${rows.length}</strong>건`
        + ` · <strong style="color:#b45309;">이관가능 ${selectableCount}건 / ${formatNumber(transferSum)}원</strong>`
        + ` · 회사로스(고용·산재) ${lossCount}건`
        + ` · 그로스업(참고) ${formatNumber(grossSum)}원`
        + ` · 이관됨 ${sentCount}건`;
    }

    const byWeek = new Map();
    rows.forEach(r => {
      if (!byWeek.has(r.weekStart)) byWeek.set(r.weekStart, []);
      byWeek.get(r.weekStart).push(r);
    });

    const weekBlocks = [...byWeek.entries()].map(([wk, list]) => {
      list.sort((a, b) => {
        const ta = resolveTransferUnpaid(a);
        const tb = resolveTransferUnpaid(b);
        if (tb !== ta) return tb - ta;
        return String(a.name).localeCompare(String(b.name), 'ko');
      });
      const transferWeek = list.reduce((s, r) => (
        r.status === 'sent_to_deduction' ? s : s + resolveTransferUnpaid(r)
      ), 0);
      const rowsHtml = list.map(r => {
        const sent = r.status === 'sent_to_deduction';
        const transferAmt = resolveTransferUnpaid(r);
        const companyLoss = transferAmt <= 0;
        const checkDisabled = (sent || companyLoss) ? ' disabled' : '';
        const checkTitle = sent
          ? '이미 차감관리로 이관됨'
          : (companyLoss
            ? '고용·산재 회사로스 — 차감 이관 대상 아님'
            : `선택 후 「미납·차감으로 보내기」→ 이관액 ${transferAmt.toLocaleString('ko-KR')}원`);
        const kindLabel = sent
          ? '이관완료'
          : (companyLoss ? '회사로스' : '회수대상');
        const checkVal = `${escapeHtml(r.weekStart)}||${escapeHtml(r.entryKey)}`;
        const rowClass = [
          sent ? 'settlement-retro-row--sent' : '',
          companyLoss && !sent ? 'settlement-retro-row--no-unpaid' : '',
          !companyLoss && !sent ? 'settlement-retro-row--recoverable' : ''
        ].filter(Boolean).join(' ');
        return `
        <tr class="${rowClass}">
          <td class="settlement-retro-check-cell"><input type="checkbox" class="settlement-retro-check" value="${checkVal}" title="${escapeHtml(checkTitle)}"${checkDisabled}></td>
          <td class="settlement-retro-name"><strong>${escapeHtml(r.name || '-')}</strong></td>
          <td class="settlement-retro-id">${escapeHtml(r.idLabel || '-')}</td>
          <td class="settlement-retro-platform">${escapeHtml(r.platform === 'coupang' ? '쿠팡' : (r.platform === 'baemin' ? '배민' : '-'))}</td>
          <td class="settlement-retro-amount weekly-amount-cell"><strong style="color:${transferAmt > 0 ? '#b45309' : 'inherit'};">${formatNumber(transferAmt)}</strong>원</td>
          <td>${escapeHtml(kindLabel)}</td>
          <td class="settlement-retro-amount weekly-amount-cell">${formatNumber(r.unpaidBalance)}원</td>
          <td class="settlement-retro-amount weekly-amount-cell">${formatNumber(r.leaseFee)}원</td>
          <td class="settlement-retro-amount weekly-amount-cell">${formatNumber(r.loanFee)}원</td>
          <td class="settlement-retro-amount weekly-amount-cell">${formatNumber(r.prepaid)}원</td>
          <td class="settlement-retro-amount weekly-amount-cell">${formatNumber(r.grossUpAmount)}원</td>
          <td>${escapeHtml(r.reason || '-')}</td>
          <td>${escapeHtml(retroStatusLabel(r.status))}</td>
        </tr>`;
      }).join('');
      return `
        <div class="settlement-retro-week">
          <p class="settlement-retro-week-head"><strong>${escapeHtml(wk)}(수)</strong> 주 · ${list.length}건 · <strong>이관액 합 ${formatNumber(transferWeek)}원</strong></p>
          <div class="table-wrap">
            <table class="weekly-settlement-saved-table settlement-retro-table">
              <thead>
                <tr>
                  <th class="settlement-retro-check-cell" title="이 주 선택"><input type="checkbox" class="settlement-retro-check-all" data-week="${escapeHtml(wk)}" title="이 주 · 회수대상(이관액&gt;0)만 선택"></th>
                  <th class="settlement-retro-name">기사</th>
                  <th class="settlement-retro-id">아이디</th>
                  <th class="settlement-retro-platform">플랫폼</th>
                  <th class="settlement-retro-amount">이관액</th>
                  <th>구분</th>
                  <th class="settlement-retro-amount">미납잔액</th>
                  <th class="settlement-retro-amount">리스차감</th>
                  <th class="settlement-retro-amount">대여차감</th>
                  <th class="settlement-retro-amount">선정산</th>
                  <th class="settlement-retro-amount">그로스업(참고)</th>
                  <th>이유/메모</th>
                  <th>이관상태</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </div>`;
    }).join('');

    body.innerHTML = `<p class="settlement-retro-select-hint">☑ <strong>이관액</strong>이 있는 회수대상만 체크 → 「미납·차감으로 보내기」(이관 가능 ${selectableCount}건 / ${formatNumber(transferSum)}원 · 회사로스 ${lossCount}건은 선택 불가)</p>${weekBlocks}`;
    const updateSelectHint = () => {
      const checked = [...body.querySelectorAll('input.settlement-retro-check:checked:not([disabled])')];
      const n = checked.length;
      let selectedSum = 0;
      checked.forEach(cb => {
        const raw = String(cb.value || '');
        const sep = raw.indexOf('||');
        const weekStart = raw.slice(0, sep);
        const entryKey = raw.slice(sep + 2);
        const entry = window.BremStorage?.directRetroAdjustments?.getWeek?.(weekStart)?.[entryKey];
        if (entry) selectedSum += resolveTransferUnpaid(entry);
      });
      const hint = body.querySelector('.settlement-retro-select-hint');
      if (hint) {
        hint.innerHTML = n > 0
          ? `☑ <strong>${n}건</strong> 선택 · 이관 예정 <strong>${formatNumber(selectedSum)}원</strong> → 「미납·차감으로 보내기」`
          : `☑ <strong>이관액</strong>이 있는 회수대상만 체크 → 「미납·차감으로 보내기」(이관 가능 ${selectableCount}건 / ${formatNumber(transferSum)}원 · 회사로스 ${lossCount}건은 선택 불가)`;
      }
    };
    body.querySelectorAll('.settlement-retro-check-all').forEach(master => {
      master.addEventListener('change', () => {
        const week = master.getAttribute('data-week') || '';
        body.querySelectorAll('input.settlement-retro-check:not([disabled])').forEach(cb => {
          if (String(cb.value || '').startsWith(`${week}||`)) cb.checked = master.checked;
        });
        updateSelectHint();
      });
    });
    body.querySelectorAll('input.settlement-retro-check:not([disabled])').forEach(cb => {
      cb.addEventListener('change', updateSelectHint);
    });
  }

  async function sendSelectedToDeduction() {
    const body = $('#settlementResultRetroBody');
    if (!body) return;
    const checked = [...body.querySelectorAll('input.settlement-retro-check:checked:not([disabled])')];
    if (!checked.length) {
      showToast('이관할 건을 먼저 체크하세요. (전체 자동 전송 없음)');
      return;
    }

    const selected = checked.map(cb => {
      const raw = String(cb.value || '');
      const sep = raw.indexOf('||');
      return { weekStart: raw.slice(0, sep), entryKey: raw.slice(sep + 2) };
    }).filter(x => x.weekStart && x.entryKey);

    const store = window.BremStorage?.directRetroAdjustments;
    const ledger = window.BremStorage?.deductionLedger;
    const pairFn = window.BremAdminLeaseMenus?.createRetroUnpaidPair;
    if (!store || !ledger) {
      showToast('저장소를 사용할 수 없습니다.');
      return;
    }
    if (typeof pairFn !== 'function') {
      showToast('미납/회수 연동 기능을 불러오지 못했습니다. 페이지를 새로고침하세요.');
      return;
    }

    const drivers = window.BremStorage?.drivers?.getAll?.() || [];
    const driverById = new Map(drivers.map(d => [String(d.id), d]));

    const previewRows = [];
    selected.forEach(({ weekStart, entryKey }) => {
      const entry = store.getWeek?.(weekStart)?.[entryKey];
      if (!entry) return;
      if (entry.status === 'sent_to_deduction') return;
      const unpaid = resolveTransferUnpaid(entry);
      previewRows.push({ weekStart, entryKey, entry, unpaid });
    });
    if (!previewRows.length) {
      showToast('이관 가능한 선택 건이 없습니다. (이미 이관됐거나 데이터 없음)');
      return;
    }

    const sendRows = previewRows.filter(p => p.unpaid > 0);
    if (!sendRows.length) {
      showToast('이관액이 있는 회수대상만 보낼 수 있습니다. (고용·산재 회사로스는 제외)');
      return;
    }
    const totalTransfer = sendRows.reduce((s, p) => s + p.unpaid, 0);
    const defaultDaily = sendRows.length === 1 ? sendRows[0].unpaid : '';
    const dailyRaw = window.prompt(
      [
        `${sendRows.length}건 · 합계 ${formatNumber(totalTransfer)}원을 「미납/회수」+「차감관리」로 보냅니다.`,
        '· 미납/회수: 장부·회수 관리',
        '· 차감관리: 출금가능 홀드(반영 ON)',
        '· 이관액 = 미납잔액(없으면 리스+대여+선정산). 그로스업은 보내지 않음',
        '',
        '일 차감액을 입력하세요. (비우면 각 건의 이관액 전액)',
        sendRows.slice(0, 10).map(p =>
          `· ${p.entry.name} 이관 ${formatNumber(p.unpaid)}원`
        ).join('\n')
      ].join('\n'),
      defaultDaily === '' ? '' : String(defaultDaily)
    );
    if (dailyRaw === null) return;
    const dailyOverride = String(dailyRaw).trim() === ''
      ? null
      : Math.max(0, Math.round(Number(String(dailyRaw).replace(/,/g, ''))));
    if (dailyOverride !== null && (!Number.isFinite(dailyOverride) || dailyOverride <= 0)) {
      showToast('일 차감액이 올바르지 않습니다.');
      return;
    }

    const ok = window.confirm(
      `${sendRows.length}건 / ${formatNumber(totalTransfer)}원을 미납/회수 + 차감관리로 이관할까요?\n일 차감: ${dailyOverride == null ? '건별 이관액' : `${formatNumber(dailyOverride)}원`}`
    );
    if (!ok) return;

    let created = 0;
    let skipped = 0;
    for (const item of sendRows) {
      const sourceRef = `${item.weekStart}|${item.entryKey}`;
      const existing = ledger.findBySource?.('unpaid', sourceRef);
      if (existing || item.entry.status === 'sent_to_deduction' || item.entry.ledgerId) {
        skipped += 1;
        continue;
      }
      const unpaid = item.unpaid;
      const dailyDeduct = dailyOverride != null ? Math.min(dailyOverride, unpaid) : unpaid;
      const driver = driverById.get(String(item.entry.driverId)) || null;
      const result = pairFn({
        sourceRef,
        weekStart: item.weekStart,
        unpaid,
        dailyDeduct,
        driverId: item.entry.driverId,
        driverName: item.entry.name || driver?.name || '',
        driverPhone: driver?.phone || driver?.mobile || '',
        reason: item.entry.reason || `소급/미납 ${item.weekStart}`,
        deductionPlatform: item.entry.platform === 'baemin' ? 'baemin' : 'coupang',
        leaseFee: item.entry.leaseFee,
        loanFee: item.entry.loanFee,
        prepaid: item.entry.prepaid
      });
      if (!result?.ok) {
        skipped += 1;
        continue;
      }
      store.updateEntry?.(item.weekStart, item.entryKey, {
        status: 'sent_to_deduction',
        ledgerId: result.ledger?.id || '',
        arrearId: result.arrear?.id || ''
      });
      created += 1;
    }

    try {
      await window.BremLeaseErp?.persistAll?.({ skipFlushStorage: true });
    } catch (_err) { /* ignore */ }
    await window.BremStorage?.awaitPersist?.(window.BremStorage.flushStorage?.());
    renderRetro();
    try {
      window.BremAdminLeaseMenus?.refresh?.({ loadRemote: false });
    } catch (_err) { /* ignore */ }
    showToast(`미납/회수·차감 이관 ${created}건${skipped ? ` · 건너뜀 ${skipped}건` : ''}`);
  }

  // ── 최종결산 (그 주 전체, 쿠팡+배민, 합치지 않음) ────────────────────────
  function finalWeek() {
    const cur = currentSettlement();
    return state.week || (cur ? settlementWeek(cur) : weekStartKey());
  }

  function weekDirectSettlements() {
    const week = finalWeek();
    return allDirectSettlements().filter(record => recordMatchesWeek(record, week));
  }

  function allFinalWeekSettlements() {
    const all = weekDirectSettlements();
    if (state.combined) return all; // 합산: 그 주 부분1·2 전부(쿠팡+배민)
    const slot = ensurePartSlot(all);
    return all.filter(record => recordSlot(record) === slot);
  }

  function finalWeekSettlements() {
    return allFinalWeekSettlements().filter(record => !state.excludedPartIds.has(String(record.id)));
  }

  function addDaysKey(dateKeyValue, days) {
    const raw = String(dateKeyValue || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return '';
    const dt = new Date(`${raw}T00:00:00`);
    if (Number.isNaN(dt.getTime())) return '';
    dt.setDate(dt.getDate() + Number(days || 0));
    return dateKey(dt);
  }

  function findDriversByQuery(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const list = window.BremStorage?.drivers?.getAll?.() || [];
    return list.filter(d => {
      const name = String(d.name || '').toLowerCase();
      const id = String(d.id || '').toLowerCase();
      const baeminId = String(d.baeminId || d.raw_data?.baeminId || '').toLowerCase();
      const coupangId = String(d.coupangId || d.coupangLoginKey || d.raw_data?.coupangId || '').toLowerCase();
      const phone = String(d.phone || d.mobile || '').replace(/\D/g, '');
      const qDigits = q.replace(/\D/g, '');
      return name.includes(q)
        || id.includes(q)
        || baeminId.includes(q)
        || coupangId.includes(q)
        || (qDigits && phone.includes(qDigits));
    }).slice(0, 20);
  }

  function pickDriverInteractive(query) {
    const matches = findDriversByQuery(query);
    if (!matches.length) {
      showToast(`「${query}」 기사를 찾지 못했습니다. 기사등록을 확인하세요.`);
      return null;
    }
    if (matches.length === 1) return matches[0];
    const lines = matches.map((d, i) => {
      const ids = [
        d.baeminId ? `배민 ${d.baeminId}` : '',
        (d.coupangId || d.coupangLoginKey) ? `쿠팡 ${d.coupangId || d.coupangLoginKey}` : ''
      ].filter(Boolean).join(' · ');
      return `${i + 1}. ${d.name || '-'} (${ids || d.id})`;
    }).join('\n');
    const pick = window.prompt(`여러 명이 검색됐습니다. 번호를 입력하세요.\n${lines}`, '1');
    if (pick == null) return null;
    const idx = Math.max(1, Math.round(Number(pick))) - 1;
    return matches[idx] || null;
  }

  function ensureFinalSettlement(week, platform) {
    const p = platform === 'coupang' ? 'coupang' : 'baemin';
    const existing = allFinalWeekSettlements().find(s => String(s.platform || '') === p);
    if (existing) return existing;
    const endDate = addDaysKey(week, 6) || week;
    const record = {
      id: (window.crypto?.randomUUID?.() || `manual-${p}-${week}-${Date.now()}`),
      platform: p,
      channel: 'direct',
      region: '',
      fileName: '수동추가',
      fileNames: ['수동추가'],
      baseSettlementDate: week,
      startDate: week,
      endDate,
      paymentDate: '',
      settlementWeekLabel: `${week}~${endDate}`,
      uploadedAt: new Date().toISOString(),
      riders: [],
      summary: {
        channel: 'direct',
        totalExtracted: 0,
        matchedRiders: 0,
        unmatchedRiders: 0,
        callCountMismatches: 0
      }
    };
    return window.BremStorage.weeklySettlements.save(record);
  }

  function buildManualRiderStub(driver, platform) {
    const name = String(driver?.name || '').trim();
    return {
      originalName: name,
      riderName: name,
      driverName: name,
      matchedRiderId: String(driver?.id || '').trim(),
      matched: true,
      weeklyOrderCount: 0,
      systemCallCount: 0,
      callCountMatched: true,
      callCountIgnored: false,
      coupangLoginKey: String(driver?.coupangId || driver?.coupangLoginKey || driver?.raw_data?.coupangId || '').trim(),
      baeminUserId: String(driver?.baeminId || driver?.raw_data?.baeminId || '').trim(),
      warnings: ['수동추가'],
      amounts: {
        deliveryFee: 0,
        missionPay: 0,
        totalDeliveryPay: 0,
        deductionBase: 0,
        deductionDetail: 0,
        hourlyInsurance: 0,
        employmentInsurance: 0,
        accidentInsurance: 0,
        withholdingTax: 0
      }
    };
  }

  async function addDriverToFinalSettlement() {
    const week = finalWeek();
    if (!week) {
      showToast('정산주(수요일)를 먼저 선택하세요.');
      return;
    }
    const nameHint = String(state.finalSearch || '').trim();
    const nameInput = window.prompt('추가할 기사 이름(또는 ID)을 입력하세요.', nameHint);
    if (nameInput == null) return;
    const query = String(nameInput).trim();
    if (!query) {
      showToast('이름을 입력하세요.');
      return;
    }
    const driver = pickDriverInteractive(query);
    if (!driver?.id) return;

    const platformRaw = window.prompt(
      `${driver.name || driver.id}\n플랫폼을 입력하세요. (쿠팡 / 배민)`,
      '배민'
    );
    if (platformRaw == null) return;
    const platformText = String(platformRaw).trim();
    const platform = /쿠팡|coupang/i.test(platformText) ? 'coupang' : 'baemin';

    const leaseRaw = window.prompt('리스차감 금액 (없으면 0)', '0');
    if (leaseRaw == null) return;
    const loanRaw = window.prompt('대여차감 금액 (없으면 0)', '0');
    if (loanRaw == null) return;
    const leaseFee = Math.max(0, Math.round(Number(String(leaseRaw).replace(/,/g, '')) || 0));
    const loanFee = Math.max(0, Math.round(Number(String(loanRaw).replace(/,/g, '')) || 0));
    if (!Number.isFinite(leaseFee) || !Number.isFinite(loanFee)) {
      showToast('금액은 숫자로 입력하세요.');
      return;
    }

    await window.BremStorage?.ensureSectionLoaded?.('settlement-result-direct');
    const settlement = ensureFinalSettlement(week, platform);
    const riders = Array.isArray(settlement.riders) ? [...settlement.riders] : [];
    const already = riders.some(r => String(r.matchedRiderId || '').trim() === String(driver.id).trim());
    if (!already) {
      riders.push(buildManualRiderStub(driver, platform));
      settlement.riders = riders;
      settlement.summary = {
        ...(settlement.summary || {}),
        channel: 'direct',
        totalExtracted: riders.length,
        matchedRiders: riders.filter(r => r.matchedRiderId).length,
        unmatchedRiders: riders.filter(r => !r.matchedRiderId).length,
        callCountMismatches: riders.filter(r => r.callCountMatched === false && r.callCountIgnored !== true).length
      };
      settlement.matchedNamesLabel = riders.map(r => r.driverName || r.riderName).filter(Boolean).join(', ');
      window.BremStorage.weeklySettlements.save(settlement);
    }

    const adj = window.BremStorage.directSettlementAdjustments;
    // 입력한 리스/대여 금액을 이번 정산서에 반영 (0도 가능)
    adj.applyEntries('leaseFee', settlement.id, [{
      driverId: driver.id,
      amount: leaseFee,
      driverName: driver.name || '',
      source: 'manual'
    }]);
    adj.applyEntries('loanFee', settlement.id, [{
      driverId: driver.id,
      amount: loanFee,
      driverName: driver.name || '',
      source: 'manual'
    }]);

    void window.BremStorage.flushStorage?.();
    state.finalSearch = String(driver.name || query).trim();
    state.viewMode = 'final';
    setSettlementView('final');
    renderFinal();
    const platKo = platform === 'coupang' ? '쿠팡' : '배민';
    showToast(
      already
        ? `${driver.name} · ${platKo} 행이 이미 있어 차감만 반영했습니다.`
        : `${driver.name} · ${platKo} 행을 추가했습니다. (리스 ${leaseFee.toLocaleString('ko-KR')} · 대여 ${loanFee.toLocaleString('ko-KR')})`
    );
  }

  // 그 주 모든 정산서(쿠팡+배민)의 라이더 행을 합치지 않고 모은다.
  function finalRows() {
    const settlements = finalWeekSettlements();
    const allWeek = weekDirectSettlements();
    const rows = [];
    const leaseConsumed = new Set();
    const loanConsumed = new Set();
    const week = finalWeek();
    const dateRange = Calc().partDateRange?.(settlements) || Calc().partDateRange?.(allWeek) || {};
    const dailySettlements = window.BremStorage?.settlements?.getAll?.() || [];
    const allocation = Calc().allocateWeekWithdrawals(
      state.withdrawals,
      week,
      Calc().buildWeekCapacityMap(allWeek),
      { dateRange, weekSettlements: allWeek, dailySettlements }
    );
    const remain = new Map();
    const spill = Calc().buildLeaseLoanSpilloverAllocation(allWeek, {
      week,
      withdrawals: state.withdrawals,
      dateRange,
      dailySettlements,
      _allocation: allocation
    });
    const ordered = [...settlements].sort((a, b) => {
      const as = String(a.startDate || a.id || '');
      const bs = String(b.startDate || b.id || '');
      if (as !== bs) return as.localeCompare(bs);
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
    ordered.forEach(settlement => {
      Calc().computeRows(settlement, {
        withdrawals: state.withdrawals,
        weekSettlements: allWeek,
        dateRange,
        dailySettlements,
        _allocation: allocation,
        _prepaidRemain: remain,
        _leaseLoanSpill: spill,
        _leaseConsumed: leaseConsumed,
        _loanConsumed: loanConsumed
      }).forEach(r => rows.push(r));
    });

    // 합산 보기: 배민 부분1+2를 사람별 1줄로 묶는다. 같은 사람이 쿠팡·배민이면 각각 1줄.
    // 합친 줄은 명세서 반영 때 회차 하나(주 전체)로 나가야 하므로 합성 정산서 id 를 부여한다.
    const finalList = state.combined ? mergeFinalByDriver(rows, week) : rows;

    // 쿠팡 먼저, 그다음 배민, 각 그룹 내 이름순
    return finalList.sort((a, b) => {
      if (a.platform !== b.platform) return a.platform === 'coupang' ? -1 : 1;
      return String(a.name).localeCompare(String(b.name), 'ko');
    });
  }

  // 합산: 사람(+플랫폼)별로 여러 부분 줄을 하나로 합친다.
  function mergeFinalByDriver(rows, week) {
    const numericKeys = Calc().NUMERIC_KEYS;
    const byKey = new Map();
    rows.forEach(row => {
      const platform = row.platform === 'coupang' ? 'coupang' : 'baemin';
      const idKey = row.driverId ? `d:${row.driverId}` : `u:${row.idLabel}:${row.name}`;
      const key = `${platform}|${idKey}`;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, {
          ...row,
          // 합성 정산서 id: 주·플랫폼·기사 단위로 고정 → 재반영 시 같은 명세서 줄을 덮어쓴다.
          settlementId: `combined-${platform}-${week}-${row.driverId || row.idLabel || row.name}`,
          _parts: [row],
          _regions: new Set(row.region ? [row.region] : []),
          _idLabels: new Set(row.idLabel && row.idLabel !== '-' ? [row.idLabel] : [])
        });
        return;
      }
      numericKeys.forEach(field => { existing[field] = Number(existing[field] || 0) + Number(row[field] || 0); });
      existing._parts.push(row);
      if (row.region) existing._regions.add(row.region);
      if (row.idLabel && row.idLabel !== '-') existing._idLabels.add(row.idLabel);
      if (row.useSheetPayout) existing.useSheetPayout = true;
    });
    return [...byKey.values()].map(row => ({
      ...row,
      region: [...row._regions].join(', ') || row.region || '',
      idLabel: [...row._idLabels].join(' / ') || row.idLabel || '-'
    }));
  }

  function renderWavePicker() {
    renderPartTabs('#settlementFinalPartTabs', weekDirectSettlements());
  }

  function renderFinal() {
    const head = $('#settlementFinalHead');
    const body = $('#settlementFinalRows');
    const summaryEl = $('#settlementFinalSummary');
    if (!body) return;
    renderWavePicker();

    const searchEl = $('#settlementFinalSearch');
    if (searchEl && document.activeElement !== searchEl) {
      searchEl.value = state.finalSearch || '';
    }
    const q = String(state.finalSearch || '').trim().toLowerCase();
    const allRows = finalRows();
    const rows = q
      ? allRows.filter(row => {
        const name = String(row.name || '').toLowerCase();
        const idLabel = String(row.idLabel || '').toLowerCase();
        const driverId = String(row.driverId || '').toLowerCase();
        return name.includes(q) || idLabel.includes(q) || driverId.includes(q);
      })
      : allRows;

    // 헤더: 기사 · 플랫폼 · ID + 정산 열들
    const cols = Calc().COLUMNS;
    if (head) {
      const lead = '<th rowspan="2">플랫폼</th>';
      head.innerHTML = Calc().theadHtml(cols, lead);
    }
    if (!allRows.length) {
      body.innerHTML = `<tr><td colspan="${cols.length + 1}" class="empty">이 보기에 직계약 정산서가 없습니다. 전체/부분1·2·3을 확인하세요.</td></tr>`;
      if (summaryEl) summaryEl.textContent = '';
      return;
    }
    if (!rows.length) {
      body.innerHTML = `<tr><td colspan="${cols.length + 1}" class="empty">검색 결과가 없습니다.</td></tr>`;
    } else {
      body.innerHTML = rows.map(row => {
        const tag = row.platform === 'coupang'
          ? '<span class="settle-platform-tag settle-platform-tag--coupang">쿠팡</span>'
          : '<span class="settle-platform-tag settle-platform-tag--baemin">배민</span>';
        const cells = cols.map(col => {
          if (col.key === 'name') {
            return `<td class="settle-col-${col.group}" style="cursor:pointer;text-decoration:underline;">`
              + `<strong>${escapeHtml(row.name || '-')}</strong></td>`;
          }
          return cellHtml(col, row);
        }).join('');
        return `<tr class="settle-final-row" style="cursor:pointer;" title="클릭하면 지급·공제 팝업"
          data-final-row="1"
          data-settlement-id="${escapeHtml(row.settlementId || '')}"
          data-driver-id="${escapeHtml(row.driverId || '')}"
          data-platform="${escapeHtml(row.platform || '')}">
          <td>${tag}</td>${cells}</tr>`;
      }).join('');
    }

    if (summaryEl) {
      const t = Calc().sumRows(rows);
      const coupangCount = rows.filter(r => r.platform === 'coupang').length;
      const baeminCount = rows.filter(r => r.platform === 'baemin').length;
      const negativeCount = rows.filter(r => Math.round(Number(r.netPay || 0)) < 0).length;
      const selected = finalWeekSettlements();
      const partNote = selected.length
        ? ` · 부분 ${selected.map(item => escapeHtml(partBadge(item) || `${item.startDate}~${item.endDate}`)).join(', ')}`
        : '';
      const searchNote = q ? ` · 검색 “${escapeHtml(state.finalSearch)}”` : '';
      const negNote = negativeCount
        ? ` · <span class="muted-inline">총지급액 음수 <strong>${negativeCount}</strong>명 — 「마이너스 일괄 맞추기」로 한 번에 0원 처리</span>`
        : '';
      const staleNote = (state.finalStaleWeek && state.finalStaleWeek === finalWeek())
        ? `<div class="final-restale-note">⚠️ 반영 후 조정됨 — 「급여명세서 반영하기」를 다시 눌러 기사앱에 최신 값을 반영하세요.</div>`
        : '';
      summaryEl.innerHTML = staleNote + `표시 <strong>${rows.length}</strong>줄 / 전체 ${allRows.length}줄 (쿠팡 ${coupangCount} · 배민 ${baeminCount})${partNote}${searchNote}`
        + ` · 총프로모션 <strong>${formatNumber(t.promo)}</strong>`
        + ` · 총기타지급 <strong>${formatNumber(t.other)}</strong>`
        + ` · 총선정산 <strong>${formatNumber(t.prepaid)}</strong>`
        + ` · 총리스차감 <strong>${formatNumber(t.leaseFee)}</strong>`
        + ` · 총대여차감 <strong>${formatNumber(t.loanFee)}</strong>`
        + ` · 총콜수수료 <strong>${formatNumber(t.callFee)}</strong>`
        + ` · 총일정산수수료 <strong>${formatNumber(t.dailySettlementFee)}</strong>`
        + ` · <span class="final-deposit-total">총지급액 <strong>${formatNumber(t.netPay)}</strong>원</span>`
        + negNote;
    }
  }

  function renderSpillover() {
    const body = $('#settlementSpillRows');
    const summaryEl = $('#settlementSpillSummary');
    if (!body) return;
    const filterEl = $('#settlementSpillFilter');
    if (filterEl) state.spillFilter = filterEl.value === 'all' ? 'all' : 'crossed';

    const week = finalWeek();
    if (!week) {
      body.innerHTML = '<tr><td colspan="14" class="empty">정산주(수요일)를 선택하세요.</td></tr>';
      if (summaryEl) summaryEl.textContent = '';
      return;
    }
    const settlements = allFinalWeekSettlements();
    if (!settlements.length) {
      body.innerHTML = '<tr><td colspan="14" class="empty">이 주에 저장된 직계약 정산서가 없습니다.</td></tr>';
      if (summaryEl) summaryEl.textContent = '';
      return;
    }

    const report = Calc().buildSpilloverReport(settlements, {
      week,
      withdrawals: state.withdrawals
    });
    let rows = report.rows || [];
    if (state.spillFilter === 'crossed') rows = rows.filter(r => r.crossed);
    const crossedCount = (report.rows || []).filter(r => r.crossed).length;

    if (summaryEl) {
      summaryEl.innerHTML = `${week}(수) 주 · 배분 대상 <strong>${(report.rows || []).length}</strong>명`
        + ` · 크로스 스필 <strong>${crossedCount}</strong>명`
        + ` · 표시 <strong>${rows.length}</strong>건`;
    }
    if (!rows.length) {
      body.innerHTML = state.spillFilter === 'crossed'
        ? '<tr><td colspan="14" class="empty">양쪽으로 나뉜 스필오버 건이 없습니다. 「전체」로 바꾸면 단일 플랫폼 배분도 볼 수 있습니다.</td></tr>'
        : '<tr><td colspan="14" class="empty">리스·대여·선정산 배분 대상이 없습니다.</td></tr>';
      return;
    }

    body.innerHTML = rows.map(r => {
      const prefer = r.prefer === 'baemin' ? '배민' : '쿠팡';
      const badge = r.crossed
        ? '<span class="settle-platform-tag settle-platform-tag--coupang">크로스</span>'
        : '<span class="muted-inline">단일</span>';
      const nameSub = [
        r.coupangId ? `쿠팡 ${r.coupangId}` : '',
        r.baeminId ? `배민 ${r.baeminId}` : ''
      ].filter(Boolean).join(' · ');
      return `<tr class="${r.crossed ? 'settlement-spill-row--crossed' : ''}">
        <td class="settlement-retro-name"><strong>${escapeHtml(r.name || '-')}</strong>${nameSub ? `<br><span class="muted-inline">${escapeHtml(nameSub)}</span>` : ''}</td>
        <td>${escapeHtml(prefer)}</td>
        <td class="weekly-amount-cell">${formatNumber(r.capacityCoupang)}</td>
        <td class="weekly-amount-cell">${formatNumber(r.capacityBaemin)}</td>
        <td class="weekly-amount-cell"><strong>${formatNumber(r.leaseTotal)}</strong></td>
        <td class="weekly-amount-cell">${formatNumber(r.leaseCoupang)}</td>
        <td class="weekly-amount-cell">${formatNumber(r.leaseBaemin)}</td>
        <td class="weekly-amount-cell"><strong>${formatNumber(r.loanTotal)}</strong></td>
        <td class="weekly-amount-cell">${formatNumber(r.loanCoupang)}</td>
        <td class="weekly-amount-cell">${formatNumber(r.loanBaemin)}</td>
        <td class="weekly-amount-cell"><strong>${formatNumber(r.prepaidTotal)}</strong></td>
        <td class="weekly-amount-cell">${formatNumber(r.prepaidCoupang)}</td>
        <td class="weekly-amount-cell">${formatNumber(r.prepaidBaemin)}</td>
        <td>${badge}</td>
      </tr>`;
    }).join('');
  }

  function setSettlementView(mode) {
    const next = mode === 'final' || mode === 'retroUnpaid' || mode === 'spillover' || mode === 'negativeList'
      ? mode
      : 'platform';
    state.viewMode = next;
    const finalCard = $('#settlementFinalCard');
    const mainCard = $('#settlementResultMainCard');
    const retroCard = $('#settlementResultRetroCard');
    const spillCard = $('#settlementSpilloverCard');
    const negativeCard = $('#settlementNegativeCard');
    const finalTab = $('#settlementFinalTabBtn');
    const retroTab = $('#settlementRetroUnpaidTabBtn');
    const spillTab = $('#settlementSpilloverTabBtn');
    const negativeTab = $('#settlementNegativeTabBtn');
    if (mainCard) mainCard.hidden = next !== 'platform';
    if (finalCard) finalCard.hidden = next !== 'final';
    if (retroCard) retroCard.hidden = next !== 'retroUnpaid';
    if (spillCard) spillCard.hidden = next !== 'spillover';
    if (negativeCard) negativeCard.hidden = next !== 'negativeList';
    if (finalTab) finalTab.classList.toggle('active', next === 'final');
    if (retroTab) retroTab.classList.toggle('active', next === 'retroUnpaid');
    if (spillTab) spillTab.classList.toggle('active', next === 'spillover');
    if (negativeTab) negativeTab.classList.toggle('active', next === 'negativeList');
    if (next !== 'platform') {
      document.querySelectorAll('[data-admin-platform-tab="settlement-result-direct"]').forEach(btn => btn.classList.remove('active'));
    } else {
      document.querySelectorAll('[data-admin-platform-tab="settlement-result-direct"]').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-platform') === state.platform);
      });
    }
    if (next === 'final') renderFinal();
    if (next === 'retroUnpaid') renderRetro();
    if (next === 'spillover') renderSpillover();
    if (next === 'negativeList') void renderNegativeList();
  }

  function combinedRowsForPlatform(platform) {
    const savedPlatform = state.platform;
    const savedCombined = state.combined;
    state.platform = platform === 'coupang' ? 'coupang' : 'baemin';
    state.combined = true;
    try {
      return computeCombinedRows();
    } finally {
      state.platform = savedPlatform;
      state.combined = savedCombined;
    }
  }

  function directSettlementWeeks() {
    const weeks = new Set();
    allDirectSettlements().forEach(record => {
      const week = String(settlementWeek(record) || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(week)) weeks.add(week);
    });
    return [...weeks].sort((a, b) => b.localeCompare(a));
  }

  function weekRangeLabel(week) {
    const start = String(week || '').slice(0, 10);
    if (!start) return '-';
    const end = Calc().weekEndFromStart ? Calc().weekEndFromStart(start) : addDaysKeyLocal(start, 6);
    return `${formatDate(start)}(수) ~ ${formatDate(end)}(화)`;
  }

  function negativeFilterWeek() {
    if (state.negativeWeekFilter === '') return '';
    if (state.negativeWeekFilter) return String(state.negativeWeekFilter).slice(0, 10);
    return ensureWeek() || '';
  }

  function fillNegativeWeekFilter(weeks) {
    const select = $('#settlementNegativeWeekFilter');
    if (!select) return;
    const current = negativeFilterWeek();
    select.innerHTML = `<option value=""${current === '' ? ' selected' : ''}>전체 주</option>${weeks.map(week =>
      `<option value="${escapeHtml(week)}"${week === current ? ' selected' : ''}>${escapeHtml(weekRangeLabel(week))}</option>`
    ).join('')}`;
  }

  async function collectNegativeRowsForWeek(week) {
    const saved = {
      week: state.week,
      weekAll: state.weekAll,
      withdrawals: state.withdrawals,
      withdrawalsWeek: state.withdrawalsWeek
    };
    state.weekAll = false;
    state.week = week;
    try {
      await loadWithdrawals();
      return ['baemin', 'coupang'].flatMap(platform => combinedRowsForPlatform(platform))
        .filter(row => Math.round(Number(row.netPay || 0)) < 0)
        .map(row => ({ ...row, weekStart: week }))
        .sort((a, b) => Number(a.netPay || 0) - Number(b.netPay || 0));
    } finally {
      state.week = saved.week;
      state.weekAll = saved.weekAll;
      state.withdrawals = saved.withdrawals;
      state.withdrawalsWeek = saved.withdrawalsWeek;
    }
  }

  function negativeWeekTable(week, rows, startIndex) {
    const bodyRows = rows.map((row, offset) => {
      const index = startIndex + offset;
      const oweAmount = Math.abs(Math.round(Number(row.netPay || 0)));
      return `<tr>
        <td class="settlement-retro-check-cell"><input type="checkbox" class="settlement-negative-check" data-negative-index="${index}" data-week="${escapeHtml(week)}"></td>
        <td class="settlement-negative-week">${escapeHtml(weekRangeLabel(week))}</td>
        <td class="settlement-retro-name"><strong>${escapeHtml(row.name || '-')}</strong></td>
        <td class="settlement-retro-platform">${escapeHtml(row.platform === 'coupang' ? '쿠팡' : '배민')}</td>
                <td class="settlement-retro-id">${escapeHtml(row.idLabel || '-')}</td>
                <td class="settlement-retro-amount">${formatNumber(row.prepaid)}</td>
        <td class="settlement-retro-amount settlement-negative-net">${formatNumber(row.netPay)}</td>
        <td class="settlement-retro-amount settlement-negative-owe">${formatNumber(oweAmount)}</td>
      </tr>`;
    }).join('');
    const owe = rows.reduce((sum, row) => sum + Math.abs(Math.round(Number(row.netPay || 0))), 0);
    return `
      <div class="settlement-retro-week">
        <p class="settlement-retro-week-head"><strong>${escapeHtml(weekRangeLabel(week))}</strong> 주 · ${rows.length}명 · 받을 금액 <strong>${formatNumber(owe)}</strong>원</p>
        <div class="table-wrap direct-scroll direct-scroll-wide">
          <table class="settlement-retro-table settlement-negative-table">
            <colgroup>
              <col class="settlement-negative-col-check">
              <col class="settlement-negative-col-week">
              <col class="settlement-negative-col-name">
              <col class="settlement-negative-col-platform">
              <col class="settlement-negative-col-id">
              <col class="settlement-negative-col-money">
              <col class="settlement-negative-col-money">
              <col class="settlement-negative-col-money">
            </colgroup>
            <thead>
              <tr>
                <th class="settlement-retro-check-cell"><input type="checkbox" class="settlement-negative-check-week" data-week="${escapeHtml(week)}" title="이 주 전체 선택"></th>
                <th class="settlement-negative-week">정산주</th>
                <th class="settlement-retro-name">기사</th>
                <th class="settlement-retro-platform">플랫폼</th>
                <th class="settlement-retro-id">ID</th>
                <th class="settlement-retro-amount">선정산</th>
                <th class="settlement-retro-amount">총지급액</th>
                <th class="settlement-retro-amount">받을 금액</th>
              </tr>
            </thead>
            <tbody>${bodyRows}</tbody>
          </table>
        </div>
      </div>`;
  }

  async function renderNegativeList() {
    const body = $('#settlementNegativeBody');
    const summaryEl = $('#settlementNegativeSummary');
    if (!body) return;
    await window.BremStorage?.ensureSectionLoaded?.('settlement-result-direct');
    const weeks = directSettlementWeeks();
    fillNegativeWeekFilter(weeks);
    const filter = negativeFilterWeek();
    const targetWeeks = filter ? [filter] : weeks;
    if (summaryEl) summaryEl.textContent = '주별 마이너스를 계산하는 중입니다.';
    body.innerHTML = '<p class="form-help">주별 마이너스를 계산하는 중입니다.</p>';
    const groups = [];
    for (let i = 0; i < targetWeeks.length; i += 1) {
      const week = targetWeeks[i];
      if (summaryEl) summaryEl.textContent = `${weekRangeLabel(week)} 계산 중 (${i + 1}/${targetWeeks.length})`;
      const rows = await collectNegativeRowsForWeek(week);
      if (rows.length || filter) groups.push({ week, rows });
    }
    const flat = groups.flatMap(group => group.rows);
    state.negativeRows = flat;
    const owe = flat.reduce((sum, row) => sum + Math.abs(Math.round(Number(row.netPay || 0))), 0);
    const weekCount = groups.filter(group => group.rows.length).length;
    if (summaryEl) {
      const scope = filter ? weekRangeLabel(filter) : `전체 ${weekCount}주`;
      summaryEl.innerHTML = flat.length
        ? `${escapeHtml(scope)} · 마이너스 <strong>${flat.length}</strong>명 · 받을 금액 <strong>${formatNumber(owe)}</strong>원`
        : `${escapeHtml(scope)} · 합산 총지급이 마이너스인 기사가 없습니다.`;
    }
    if (!flat.length) {
      body.innerHTML = '<p class="form-help">이 범위는 합산 후 이미 입금된 금액을 빼도 마이너스가 없습니다.</p>';
      return;
    }
    let index = 0;
    body.innerHTML = groups.filter(group => group.rows.length).map(group => {
      const html = negativeWeekTable(group.week, group.rows, index);
      index += group.rows.length;
      return html;
    }).join('');
    body.querySelectorAll('.settlement-negative-check-week').forEach(box => {
      box.addEventListener('change', event => {
        const week = event.target.getAttribute('data-week');
        body.querySelectorAll(`.settlement-negative-check[data-week="${week}"]`).forEach(item => {
          item.checked = event.target.checked;
        });
      });
    });
  }

  async function sendNegativeListToDeduction() {
    const rows = (state.negativeRows || []).filter((_, index) => (
      document.querySelector(`.settlement-negative-check[data-negative-index="${index}"]`)?.checked
    ));
    if (!rows.length) {
      showToast('차감으로 보낼 기사를 먼저 체크하세요.');
      return;
    }
    const store = window.BremStorage?.directRetroAdjustments;
    const ledger = window.BremStorage?.deductionLedger;
    const pairFn = window.BremAdminLeaseMenus?.createRetroUnpaidPair;
    if (!store || !ledger || typeof pairFn !== 'function') {
      showToast('차감 연동을 불러오지 못했습니다. 페이지를 새로고침하세요.');
      return;
    }
    const total = rows.reduce((sum, row) => sum + Math.abs(Math.round(Number(row.netPay || 0))), 0);
    const weekLines = [];
    const byWeek = new Map();
    rows.forEach(row => {
      const week = String(row.weekStart || '').slice(0, 10);
      if (!byWeek.has(week)) byWeek.set(week, []);
      byWeek.get(week).push(row);
    });
    byWeek.forEach((list, week) => {
      const sub = list.reduce((sum, row) => sum + Math.abs(Math.round(Number(row.netPay || 0))), 0);
      weekLines.push(`${weekRangeLabel(week)} ${list.length}명 ${formatNumber(sub)}원`);
    });
    const ok = window.confirm(
      `${rows.length}명 / ${formatNumber(total)}원을 미납·차감으로 보낼까요?\n`
      + '각 기사의 정산주 기준으로 보냅니다.\n\n'
      + weekLines.join('\n') + '\n\n'
      + rows.slice(0, 12).map(row => `· ${String(row.weekStart || '').slice(0, 10)} ${row.name} ${formatNumber(Math.abs(Math.round(Number(row.netPay || 0))))}원`).join('\n')
    );
    if (!ok) return;
    const drivers = window.BremStorage?.drivers?.getAll?.() || [];
    const driverById = new Map(drivers.map(driver => [String(driver.id), driver]));
    let created = 0;
    let skipped = 0;
    for (const row of rows) {
      const unpaid = Math.abs(Math.round(Number(row.netPay || 0)));
      const driverId = String(row.driverId || '').trim();
      const platform = row.platform === 'coupang' ? 'coupang' : 'baemin';
      if (!driverId || unpaid <= 0) {
        skipped += 1;
        continue;
      }
      const week = String(row.weekStart || '').slice(0, 10);
      const entryKey = `${driverId}|${platform}`;
      const sourceRef = `already-paid-overlap:${week}:${entryKey}`;
      const prev = store.getWeek?.(week)?.[entryKey];
      if (prev?.status === 'sent_to_deduction' || ledger.findBySource?.('unpaid', sourceRef)) {
        skipped += 1;
        continue;
      }
      store.add?.(week, [{
        driverId,
        name: row.name || '',
        idLabel: row.idLabel || '',
        platform,
        settlementId: row.settlementId || '',
        amount: unpaid,
        unpaidBalance: unpaid,
        prepaid: unpaid,
        status: 'logged',
        reason: `${week} 부분1 입금 후 합산 마이너스`
      }]);
      const driver = driverById.get(driverId) || null;
      const result = pairFn({
        sourceRef,
        weekStart: week,
        unpaid,
        dailyDeduct: unpaid,
        driverId,
        driverName: row.name || driver?.name || '',
        driverPhone: driver?.phone || driver?.mobile || '',
        reason: `${week} 부분1 입금 후 합산 마이너스`,
        deductionPlatform: platform,
        leaseFee: 0,
        loanFee: 0,
        prepaid: unpaid
      });
      if (!result?.ok) {
        skipped += 1;
        continue;
      }
      store.updateEntry?.(week, entryKey, {
        status: 'sent_to_deduction',
        ledgerId: result.ledger?.id || '',
        arrearId: result.arrear?.id || ''
      });
      created += 1;
    }
    try {
      await window.BremLeaseErp?.persistAll?.({ skipFlushStorage: true });
    } catch (_err) { /* ignore */ }
    await window.BremStorage?.awaitPersist?.(window.BremStorage.flushStorage?.());
    try {
      window.BremAdminLeaseMenus?.refresh?.({ loadRemote: false });
    } catch (_err) { /* ignore */ }
    showToast(`마이너스 ${created}명을 차감으로 보냈습니다.${skipped ? ` 건너뜀 ${skipped}명` : ''}`);
    await renderNegativeList();
  }

  function toggleFinalView(show) {
    setSettlementView(show ? 'final' : 'platform');
  }

  // 반영 후 조정이 생기면 "재반영 필요"로 표시한다(이번 세션에서 반영한 주에 한함).
  function markFinalStale() {
    const week = finalWeek();
    if (week && state.publishedWeeks.has(week)) {
      state.finalStaleWeek = week;
    }
  }

  async function publishFinalPayslips() {
    if (state.publishing) return; // 더블클릭 방지
    const preview = finalRows().filter(r => r.driverId);
    if (!preview.length) { showToast('반영할 정산 행이 없습니다.'); return; }
    const week = finalWeek();
    // 음수(총지급액<0) 명세서가 기사앱에 노출되지 않게 반영 직전에 강한 경고를 붙인다.
    const negatives = preview.filter(r => Math.round(Number(r.netPay || 0)) < 0);
    if (negatives.length) {
      const sample = negatives.slice(0, 8)
        .map(r => `${r.name || r.driverId}(${formatNumber(Math.round(Number(r.netPay || 0)))}원)`)
        .join(', ');
      const negOk = window.confirm(
        [
          `⚠️ 총지급액이 마이너스(음수)인 기사가 ${negatives.length}명 있습니다.`,
          sample + (negatives.length > 8 ? ' 외' : ''),
          '',
          '이대로 반영하면 기사앱 주급명세서에 음수 금액이 그대로 노출됩니다.',
          '먼저 「마이너스 일괄 맞추기」로 0원 처리(소급분 이관)하는 것을 강력히 권장합니다.',
          '',
          '그래도 음수인 채로 반영할까요? (일반적으로 「취소」가 맞습니다)'
        ].join('\n')
      );
      if (!negOk) { showToast('반영을 취소했습니다. 「마이너스 일괄 맞추기」로 먼저 0원 처리하세요.'); return; }
    }
    const selected = finalWeekSettlements();
    const partStarts = selected.map(item => String(item.startDate || '').slice(0, 10)).filter(Boolean).sort();
    const partEnds = selected.map(item => String(item.endDate || '').slice(0, 10)).filter(Boolean).sort();
    const periodStart = partStarts[0] || week;
    const periodEnd = partEnds[partEnds.length - 1] || '';
    const paymentDate = selected
      .map(item => String(item.paymentDate || '').slice(0, 10))
      .filter(Boolean)
      .sort()[0]
      || window.BremSettlementHoliday?.paymentDateForRange?.({
        platform: selected[0]?.platform,
        startDate: periodStart,
        endDate: periodEnd,
        weekStart: week
      })
      || '';
    const partLabels = selected.map(item => partBadge(item) || `${item.startDate}~${item.endDate}`).join(', ');
    // 합산 반영은 회차를 「week」로 고정한다. 합성 정산서 id(combined-…)와 맞물려
    // 다시 눌러도 같은 명세서 줄을 덮어쓰고, 사람당 주 1줄로 반영된다.
    const payoutWaveId = state.combined
      ? 'week'
      : (selected.length === 1
        ? `p${window.BremWeeklySettlement?.recordPartSlot?.(selected[0]) || 1}`
        : `parts-${selected.length}`);
    const waveLines = [
      `${week}(수) 주 · ${partLabels || '선택 부분'}`,
      periodStart && periodEnd ? `부분 기간 ${periodStart} ~ ${periodEnd}` : '',
      paymentDate ? `지급일 ${paymentDate}` : '',
      '체크한 부분만 기존 정산 로직으로 반영합니다.'
    ].filter(Boolean);
    const ok = window.confirm(
      [
        ...waveLines,
        `${preview.length}줄이 라이더앱에 즉시 공개됩니다.`,
        '팝업에서 고친 추가지급·기타지급·리스·대여는 그대로 반영됩니다.',
        negatives.length ? `※ 음수 명세서 ${negatives.length}명 포함됨` : '',
        '',
        '반영할까요?'
      ].filter(Boolean).join('\n')
    );
    if (!ok) return;
    const publishBtn = $('#settlementFinalPublishBtn');
    state.publishing = true;
    if (publishBtn) { publishBtn.disabled = true; }
    try {
      await window.BremStorage?.ensureSectionLoaded?.('settlement-result-direct');
      await window.BremStorage.flushStorage?.();
      const rows = finalRows().filter(r => r.driverId);
      if (!rows.length) { showToast('반영할 정산 행이 없습니다.'); return; }
      const result = await window.BremStorage.publishDirectSettlementPayslips({
        weekStart: week,
        rows: rows.map(({ _parts, ...row }) => ({
          ...row,
          periodStart,
          periodEnd,
          partTag: partBadge(selected.find(item => item.id === row.settlementId) || selected[0] || {})
        })),
        paymentDate,
        payoutWaveId
      });
      if (!result?.ok) throw new Error(result?.error || result?.message || '반영 실패');
      // 반영 성공: 이 주를 반영완료로 기록하고 재반영 필요 표시 해제
      state.publishedWeeks.add(week);
      if (state.finalStaleWeek === week) state.finalStaleWeek = '';
      showToast(result.message || `급여명세서 반영 완료 · ${result.published || rows.length}건 (라이더앱 즉시 공개)`);
      await window.BremStorage.directSettlementAdjustments?.reloadFromServer?.();
      renderFinal();
    } catch (error) {
      console.error('[direct payslip publish]', error);
      showToast(error.message || '급여명세서 반영에 실패했습니다.');
    } finally {
      state.publishing = false;
      if (publishBtn) { publishBtn.disabled = false; }
    }
  }

  function bindEvents() {
    if (bindEvents.bound) return;
    bindEvents.bound = true;
    $('#settlementFinalTabBtn')?.addEventListener('click', () => setSettlementView('final'));
    $('#settlementSpilloverTabBtn')?.addEventListener('click', () => setSettlementView('spillover'));
    $('#settlementRetroUnpaidTabBtn')?.addEventListener('click', () => setSettlementView('retroUnpaid'));
    $('#settlementNegativeTabBtn')?.addEventListener('click', () => setSettlementView('negativeList'));
    $('#settlementNegativeWeekFilter')?.addEventListener('change', event => {
      state.negativeWeekFilter = String(event.target.value || '');
      void renderNegativeList();
    });
    $('#settlementNegativeReloadBtn')?.addEventListener('click', () => { void renderNegativeList(); });
    $('#settlementNegativeSendBtn')?.addEventListener('click', () => { void sendNegativeListToDeduction(); });
    $('#settlementFinalReloadBtn')?.addEventListener('click', async () => {
      await window.BremStorage.directSettlementAdjustments?.reloadFromServer?.();
      await loadWithdrawals();
      renderFinal();
    });
    $('#settlementFinalBatchFixBtn')?.addEventListener('click', () => { void batchFixFinalNegatives(); });
    $('#settlementSpillReloadBtn')?.addEventListener('click', async () => { await loadWithdrawals(); renderSpillover(); });
    $('#settlementSpillFilter')?.addEventListener('change', () => renderSpillover());
    $('#settlementSpillWeekPrevBtn')?.addEventListener('click', () => shiftWeek(-1));
    $('#settlementSpillWeekNextBtn')?.addEventListener('click', () => shiftWeek(1));
    $('#settlementFinalPublishBtn')?.addEventListener('click', () => { void publishFinalPayslips(); });
    $('#settlementFinalWeekPrevBtn')?.addEventListener('click', () => shiftWeek(-1));
    $('#settlementFinalWeekNextBtn')?.addEventListener('click', () => shiftWeek(1));
    document.getElementById('settlementFinalWaveOptions')?.addEventListener('change', event => {
      const box = event.target?.closest?.('[data-final-part]');
      if (!box) return;
      const id = String(box.dataset.finalPart || '');
      if (!id) return;
      if (box.checked) state.excludedPartIds.delete(id);
      else state.excludedPartIds.add(id);
      renderFinal();
    });
    document.querySelectorAll('[data-admin-platform-tab="settlement-result-direct"]').forEach(btn => {
      btn.addEventListener('click', () => setSettlementView('platform'));
    });
    $('#settlementResultSettlementSelect')?.addEventListener('change', async event => {
      state.settlementId = event.target.value || '';
      await loadWithdrawals();
      render();
    });
    $('#settlementResultWeekPrevBtn')?.addEventListener('click', () => shiftWeek(-1));
    $('#settlementResultWeekNextBtn')?.addEventListener('click', () => shiftWeek(1));
    $('#settlementResultWeekAllBtn')?.addEventListener('click', () => setWeek(''));
    const onPartTab = event => {
      const btn = event.target?.closest?.('[data-part-slot]');
      if (!btn || btn.disabled) return;
      setPartSlot(btn.getAttribute('data-part-slot'));
    };
    $('#settlementResultPartTabs')?.addEventListener('click', onPartTab);
    $('#settlementFinalPartTabs')?.addEventListener('click', onPartTab);
    $('#settlementResultReloadBtn')?.addEventListener('click', () => { void reload(); });
    $('#settlementResultExportBtn')?.addEventListener('click', exportExcel);
    $('#settlementResultDeleteBtn')?.addEventListener('click', () => { void deleteCurrentSettlement(); });
    $('#settlementResultDeleteWeekBtn')?.addEventListener('click', () => { void deleteWeekSettlements(); });
    $('#settlementResultBatchFixBtn')?.addEventListener('click', () => { void batchFixNegatives(); });
    $('#settlementResultTable')?.addEventListener('click', (event) => {
      const cell = event.target?.closest?.('[data-settle-fee-edit="1"]');
      if (cell && $('#settlementResultTable')?.contains(cell)) {
        event.stopPropagation();
        editLeaseLoanFeeCell(cell);
        return;
      }
      const rowEl = event.target?.closest?.('tr[data-result-row="1"]');
      if (!rowEl || !$('#settlementResultTable')?.contains(rowEl)) return;
      if (state.combined) {
        showToast('합산 보기에서는 개별 수정을 할 수 없습니다. 부분1·2 탭에서 수정하세요.');
        return;
      }
      const settlementId = String(rowEl.getAttribute('data-settlement-id') || '').trim();
      const driverId = String(rowEl.getAttribute('data-driver-id') || '').trim();
      const platform = String(rowEl.getAttribute('data-platform') || '').trim();
      const row = computeRows().find(r => (
        String(r.settlementId || '') === settlementId
        && String(r.driverId || '') === driverId
        && String(r.platform || '') === platform
      ));
      if (row) void openFinalDetailModal(row);
    });
    $('#settlementFinalTable')?.addEventListener('click', (event) => {
      const cell = event.target?.closest?.('[data-settle-fee-edit="1"]');
      if (cell && $('#settlementFinalTable')?.contains(cell)) {
        event.stopPropagation();
        editLeaseLoanFeeCell(cell);
        return;
      }
      const rowEl = event.target?.closest?.('tr[data-final-row="1"]');
      if (!rowEl || !$('#settlementFinalTable')?.contains(rowEl)) return;
      if (state.combined) {
        showToast('합산 보기에서는 개별 수정을 할 수 없습니다. 부분1·2 탭에서 수정하세요.');
        return;
      }
      const settlementId = String(rowEl.getAttribute('data-settlement-id') || '').trim();
      const driverId = String(rowEl.getAttribute('data-driver-id') || '').trim();
      const platform = String(rowEl.getAttribute('data-platform') || '').trim();
      const row = finalRows().find(r => (
        String(r.settlementId || '') === settlementId
        && String(r.driverId || '') === driverId
        && String(r.platform || '') === platform
      ));
      if (row) void openFinalDetailModal(row);
    });
    $('#settlementFinalSearch')?.addEventListener('input', (event) => {
      state.finalSearch = event.target.value || '';
      renderFinal();
    });
    document.querySelectorAll('[data-close-settlement-final-detail]').forEach(el => {
      el.addEventListener('click', () => closeFinalDetailModal());
    });
    $('#settlementFinalDetailSaveBtn')?.addEventListener('click', () => { void saveFinalDetailFees(); });
    $('#settlementFinalDetailAutoBtn')?.addEventListener('click', () => { void saveFinalDetailFees({ restoreAuto: true }); });
    $('#settlementFinalDetailReleaseZBtn')?.addEventListener('click', () => {
      const btn = $('#settlementFinalDetailReleaseZBtn');
      const sid = btn?.dataset.settlementId || '';
      const did = btn?.dataset.driverId || '';
      const dname = btn?.dataset.driverName || '';
      if (!sid || !did) { showToast('해제할 수 없습니다.'); return; }
      const ok = window.confirm(
        `${dname || did} 님의 Z열 지급 고정을 해제합니다.\n\n`
        + '해제하면 총지급액이 「지급합계 − 공제합계」 계산식으로 바뀝니다.\n'
        + '(지금까지 수정한 지급·차감·프로모션이 총지급액에 반영됩니다.)\n\n'
        + '해제할까요?'
      );
      if (!ok) return;
      void releaseSheetPayoutLock(sid, did, dname);
    });
    ['#settlementFinalDetailPromo', '#settlementFinalDetailOtherPay'].forEach(selector => {
      $(selector)?.addEventListener('input', () => updatePromoTaxHint());
    });
    $('#settlementRetroReloadBtn')?.addEventListener('click', () => renderRetro());
    $('#settlementRetroSendBtn')?.addEventListener('click', () => { void sendSelectedToDeduction(); });
    $('#settlementRetroWeekFilter')?.addEventListener('change', event => {
      state.retroWeekFilter = event.target.value || '';
      renderRetro();
    });
    $('#settlementRetroSearch')?.addEventListener('input', event => {
      state.retroSearch = event.target.value || '';
      renderRetro();
    });
  }

  async function refresh(platform, options = {}) {
    if (!$('#settlementResultRows')) return;
    const next = platform === 'coupang' ? 'coupang' : 'baemin';
    if (next !== state.platform) {
      state.platform = next;
      state.settlementId = '';
      state.partSlot = null;
      state.combined = false;
      state.viewMode = 'platform';
      const mainCard = $('#settlementResultMainCard');
      const finalCard = $('#settlementFinalCard');
      const retroCard = $('#settlementResultRetroCard');
      const spillCard = $('#settlementSpilloverCard');
      if (mainCard) mainCard.hidden = false;
      if (finalCard) finalCard.hidden = true;
      if (retroCard) retroCard.hidden = true;
      if (spillCard) spillCard.hidden = true;
    }
    if (!state.weekAll) ensureWeek();
    bindEvents();
    if (!options.reuseWithdrawals && state.withdrawalsWeek && state.withdrawalsWeek !== state.week) {
      state.withdrawals = [];
    }
    invalidateSettlementCache();
    render();
    if (options.force) {
      await window.BremStorage?.ensureSectionLoaded?.('settlement-result-direct');
    }
    const needWithdrawals = options.force
      || (!options.reuseWithdrawals && state.withdrawalsWeek !== state.week);
    if (!needWithdrawals) return;
    const week = state.week;
    const platformNow = state.platform;
    await loadWithdrawals({ force: options.force === true });
    if (state.week === week && state.platform === platformNow) {
      invalidateSettlementCache();
      render();
    }
  }

  function init() {
    if (!$('#settlementResultRows')) return;
    bindEvents();
  }

  return { init, refresh, state, onWeekPicked: setWeek };
})();

document.addEventListener('DOMContentLoaded', () => {
  BremSettlementResultDirect.init();
});
