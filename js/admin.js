(function () {
  const selectedCallIds = new Set();
  const selectedRejectionIds = new Set();
  let targetMonthPicker = null;
  let rejectionHistoryReloaded = false;
  const CALL_RECORDS_VISIBLE_LIMIT = 30;
  const REJECTION_HISTORY_VISIBLE_LIMIT = 80;

  const state = {
    currentSection: 'dashboard',
    editingNoticeId: '',
    editingAdminAccountId: '',
    adminAccountFormMode: '',
    rejectionWeekByPlatform: { coupang: null, baemin: null },
    rejectionHistoryWeekByPlatform: { coupang: null, baemin: null },
    rejectionHistorySearchByPlatform: { coupang: '', baemin: '' },
    driverSearchQuery: '',
    dashboardSearchQuery: '',
    dashboardWeekStart: '',
    eventSettingsSearchQuery: '',
    missionResultsSearchQuery: '',
    dashboardSort: { key: 'totalWeekCalls', dir: 'desc' },
    missionResultsSort: { key: 'rate', dir: 'desc' },
    eventSettingsSort: { key: 'name', dir: 'asc' },
    settlementPreviewByPlatform: { coupang: null, baemin: null },
    baeminHourlyInsurancePreview: null,
    baeminHourlyInsuranceLogDay: '',
    settlementLogDayByPlatform: { coupang: '', baemin: '' },
    settlementVerifyByPlatform: { coupang: null, baemin: null },
    settlementUnmatchedWeekByPlatform: { coupang: null, baemin: null },
    settlementHistoryDayByPlatform: { coupang: null, baemin: null },
    settlementUploadLogDetailId: '',
    settlementHistorySearchByPlatform: { coupang: '', baemin: '' },
    callRecordsSearchByPlatform: { coupang: '', baemin: '' },
    unifiedPlatform: { calls: 'coupang', rejections: 'coupang', settlements: 'coupang', 'weekly-settlement': 'coupang', 'weekly-settlement-direct': 'coupang' }
  };

  const eventSettingsDrafts = new Map();
  const eventSettingsDirty = new Set();

  async function persistAndRender(label, writeFn, renderFn) {
    if (window.BremPerf?.runSave) {
      return window.BremPerf.runSave(label, {
        write: async () => {
          const result = writeFn();
          await (BremStorage.awaitPersist?.(result) || BremStorage.flushStorage?.() || Promise.resolve());
        },
        render: () => {
          if (typeof renderFn === 'function') renderFn();
        }
      });
    }
    const result = writeFn();
    await (BremStorage.awaitPersist?.(result) || BremStorage.flushStorage?.() || Promise.resolve());
    if (typeof renderFn === 'function') renderFn();
  }

  // 리스관리 메뉴처럼 "앞에서 즉시 그리고 → 뒤에서 저장" 하는 낙관적 저장.
  // mutateFn: 인메모리 반영(동기). storageAdapter.write 는 캐시를 즉시 갱신하고 persist 프라미스를 반환한다.
  // renderFn: 즉시 페인트. onErrorFn: 백그라운드 저장 실패 시 롤백/재렌더.
  function optimisticSave(label, mutateFn, renderFn, onErrorFn) {
    let result;
    try {
      result = mutateFn();
    } catch (error) {
      console.error(`[BREM] optimistic mutate failed: ${label}`, error);
      showToast(error.message || '저장에 실패했습니다.');
      if (typeof onErrorFn === 'function') onErrorFn(error);
      return;
    }
    if (typeof renderFn === 'function') renderFn();
    setTimeout(() => {
      Promise.resolve(BremStorage.awaitPersist?.(result) || BremStorage.flushStorage?.() || Promise.resolve())
        .catch(error => {
          console.error(`[BREM] optimistic persist failed: ${label}`, error);
          showToast(error.message || '저장에 실패했습니다. 잠시 후 다시 시도하세요.');
          if (typeof onErrorFn === 'function') onErrorFn(error);
        });
    }, 0);
    return result;
  }

  let callStatsIndex = null;
  let callStatsIndexKey = '';
  let dashboardDistanceLoadKey = '';
  const driverSelectOptionsCache = new Map();
  const sectionRenderFingerprints = new Map();
  let pendingSectionNavRaf = 0;

  const UNIFIED_SECTIONS = {
    calls: { title: '콜수 입력', defaultPlatform: 'coupang' },
    rejections: { title: '거절율 입력', defaultPlatform: 'coupang' },
    settlements: { title: '일정산서 업로드', defaultPlatform: 'coupang' },
    'weekly-settlement': { title: '주정산서 업로드 (브로)', defaultPlatform: 'coupang' },
    'weekly-settlement-direct': { title: '주정산서 업로드 (직계약)', defaultPlatform: 'coupang' },
    'promotion-settlement': { title: '프로모션정산등록', defaultPlatform: 'baemin' },
    'settlement-result-direct': { title: '정산결과 (직계약)', defaultPlatform: 'baemin' },
    'tax-invoice-management': { title: '계산서 관리', defaultPlatform: 'baemin' },
    'tax-invoice-monthly': { title: '계산서 월별', defaultPlatform: 'baemin' },
    'tax-invoice-weekly': { title: '계산서 주별', defaultPlatform: 'baemin' }
  };

  const DRIVER_FILTERED_SECTIONS = new Set([
    'calls',
    'rejections',
    'targets',
    'settlements'
  ]);

  const DRIVER_SEARCH_SECTIONS = new Set([
    'calls',
    'rejections',
    'targets',
    'settlements'
  ]);

  const LEGACY_SECTION_MAP = {
    'calls-coupang': { section: 'calls', platform: 'coupang' },
    'calls-baemin': { section: 'calls', platform: 'baemin' },
    'rejections-coupang': { section: 'rejections', platform: 'coupang' },
    'rejections-baemin': { section: 'rejections', platform: 'baemin' },
    'settlements-coupang': { section: 'settlements', platform: 'coupang' },
    'settlements-baemin': { section: 'settlements', platform: 'baemin' },
    'weekly-settlement-coupang': { section: 'weekly-settlement', platform: 'coupang' },
    'weekly-settlement-baemin': { section: 'weekly-settlement', platform: 'baemin' },
    'weekly-settlement-direct-coupang': { section: 'weekly-settlement-direct', platform: 'coupang' },
    'weekly-settlement-direct-baemin': { section: 'weekly-settlement-direct', platform: 'baemin' },
    'settlement-result-direct-coupang': { section: 'settlement-result-direct', platform: 'coupang' },
    'settlement-result-direct-baemin': { section: 'settlement-result-direct', platform: 'baemin' },
    'promotion-settlement-coupang': { section: 'promotion-settlement', platform: 'coupang' },
    'promotion-settlement-baemin': { section: 'promotion-settlement', platform: 'baemin' }
  };

  const PLATFORMS = BremPlatforms.all().map(item => item.id);
  const Sort = window.BremTableSort;

  const dashboardSortSchema = {
    name: entry => entry.driver.name,
    phone: entry => entry.driver.phone,
    platform: entry => `${entry.driver.platformCoupang !== false ? 1 : 0}${entry.driver.platformBaemin ? 1 : 0}`,
    coupangWeekCalls: { get: entry => entry.coupangWeekCalls, type: 'number' },
    baeminWeekCalls: { get: entry => entry.baeminWeekCalls, type: 'number' },
    totalWeekCalls: { get: entry => entry.totalWeekCalls, type: 'number' },
    coupangWeekDistance: { get: entry => entry.coupangWeekDistance, type: 'number' },
    coupangRejectionRate: { get: entry => entry.coupangRejectionSort, type: 'number' },
    baeminRejectionRate: { get: entry => entry.baeminRejectionSort, type: 'number' },
    monthlyCallCount: { get: entry => entry.monthlyCallCount, type: 'number' },
    eventRate: { get: entry => eventDriverStats(entry.driver).rate, type: 'number' }
  };

  const missionResultsSortSchema = {
    name: entry => entry.driver.name,
    phone: entry => entry.driver.phone,
    item: entry => entry.stats.item?.name || '',
    platform: entry => longEventPlatformLabel(entry.stats.platform),
    startDate: { get: entry => entry.stats.startDate, type: 'date' },
    total: { get: entry => entry.stats.total, type: 'number' },
    target: { get: entry => entry.stats.target, type: 'number' },
    rate: { get: entry => entry.stats.rate, type: 'number' },
    status: {
      get: entry => ({ achieved: 0, 'in-progress': 1, 'no-start': 2, unset: 3 }[entry.stats.status] ?? 9),
      type: 'number'
    }
  };

  const eventSettingsSortSchema = {
    name: driver => driver.name,
    item: driver => (eventItemFor(driver)?.name || driver.longEventItem || ''),
    platform: driver => BremStorage.events.getDriverEventPlatform(driver),
    startDate: { get: driver => driver.longEventStartDate || '', type: 'date' }
  };

  function initTableSorting() {
    if (!Sort) return;

    Sort.bind(document.querySelector('[data-sort-table="dashboard"]'), state.dashboardSort, () => {
      renderDashboard();
    });
    Sort.bind(document.querySelector('[data-sort-table="mission-results"]'), state.missionResultsSort, () => {
      renderMissionResults();
    });
    Sort.bind(document.querySelector('[data-sort-table="event-settings"]'), state.eventSettingsSort, () => {
      renderMissions();
    });

    Sort.markScope(document.querySelector('[data-sort-table="dashboard"]'), state.dashboardSort);
    Sort.markScope(document.querySelector('[data-sort-table="mission-results"]'), state.missionResultsSort);
    Sort.markScope(document.querySelector('[data-sort-table="event-settings"]'), state.eventSettingsSort);
  }

  function platformLabel(platform) {
    return BremPlatforms.label(platform);
  }

  function platformRateLabel(platform) {
    return BremPlatforms.rateLabel(platform);
  }

  function normalizePlatform(platform) {
    return BremPlatforms.normalize(platform);
  }

  const ADMIN_MENU_OPTIONS = [
    { id: 'notices', label: '공지사항' },
    { id: 'urgent-missions', label: '긴급미션' },
    { id: 'rider-push', label: '앱푸쉬' },
    { id: 'rider-inquiries', label: '라이더 문의' },
    { id: 'dashboard', label: '대시보드' },
    { id: 'admin-schedule', label: '관리자 스케줄표' },
    { id: 'status-analysis', label: '지사데이터 분석' },
    { id: 'work-requests', label: '업무' },
    { id: 'mission-results', label: '장기근속이벤트 결과' },
    { id: 'missions', label: '장기근속이벤트' },
    { id: 'mission-management', label: '미션 관리' },
    { id: 'mission-assignment', label: '미션 배정' },
    { id: 'lease-management', label: '리스 및 대여관리' },
    { id: 'rider-maintenance', label: '기사들 정비기록' },
    { id: 'calls', label: '콜수 입력' },
    { id: 'baemin-biz-status', label: '배민 BIZ 현황' },
    { id: 'baemin-status', label: '배민현황' },
    { id: 'baemin-rider-hourly', label: '라이더별내역' },
    { id: 'coupang-rider-status', label: '쿠팡현황' },
    { id: 'coupang-status', label: '쿠팡 밴더현황' },
    { id: 'outside-call-regions', label: '권외 권역설정' },
    { id: 'contribution', label: '기여도' },
    { id: 'rejections', label: '거절율 입력' },
    { id: 'targets', label: '목표 콜수' },
    { id: 'promotions', label: '프로모션 관리' },
    { id: 'friend-invite', label: '친구초대' },
    { id: 'promotion-apply', label: '프로모션 적용' },
    { id: 'promotion-settlement', label: '프로모션정산등록' },
    { id: 'settlements', label: '일정산서 업로드' },
    { id: 'weekly-settlement', label: '주정산서 업로드 (브로)' },
    { id: 'weekly-settlement-direct', label: '주정산서 업로드 (직계약)' },
    { id: 'settlement-result-direct', label: '정산결과 (직계약)' },
    { id: 'final-deposit', label: '최종입금' },
    { id: 'withdrawal-management', label: '출금 관리' },
    { id: 'tax-management', label: '세무관리' },
    { id: 'tax-invoice-management', label: '계산서 관리' },
    { id: 'tax-invoice-monthly', label: '계산서 월별' },
    { id: 'tax-invoice-weekly', label: '계산서 주별' },
    { id: 'driver-management', label: '기사관리' },
    { id: 'inactive-drivers', label: '비활성기사' },
    { id: 'admin-account', label: '관리자 계정' },
    { id: 'revenue-management', label: '수익 관리' },
    { id: 'payroll-slips', label: '급여명세서' },
    { id: 'payroll-slip-search', label: '급여명세서 (검색)' },
    { id: 'payroll-daily-settlement', label: '급여 일정산' },
    { id: 'data-backup', label: '데이터 백업' }
  ];

  const ADMIN_ROLES = BremStorage.auth.ADMIN_ROLES;

  const adminRoleLabelMap = BremStorage.auth.ADMIN_ROLE_LABELS;

  function getSessionAdminAccount() {
    return BremStorage.auth.getAdminSessionAccount();
  }

  function getSessionAdminRole() {
    return getSessionAdminAccount()?.role || ADMIN_ROLES.MANAGER;
  }

  function isCeoLevelRole(role = getSessionAdminRole()) {
    return role === ADMIN_ROLES.CEO || role === ADMIN_ROLES.OPERATOR;
  }

  function canCreateAdminAccount() {
    return isCeoLevelRole();
  }

  function canDeleteAdminAccount() {
    return isCeoLevelRole();
  }

  function canEditAdminAccountMenus(account) {
    const role = getSessionAdminRole();
    if (isCeoLevelRole(role)) return true;
    if (role === ADMIN_ROLES.DIRECTOR) return account.role === ADMIN_ROLES.MANAGER;
    return false;
  }

  function canFullyEditAdminAccount() {
    return isCeoLevelRole();
  }

  function adminRoleBadgeClass(role) {
    if (role === ADMIN_ROLES.CEO) return 'admin-role-badge admin-role-badge--ceo';
    if (role === ADMIN_ROLES.OPERATOR) return 'admin-role-badge admin-role-badge--operator';
    if (role === ADMIN_ROLES.DIRECTOR) return 'admin-role-badge admin-role-badge--director';
    return 'admin-role-badge admin-role-badge--manager';
  }

  function applyAdminAccountFormMode(mode) {
    const isCreate = mode === 'create';
    const isMenuOnly = mode === 'menu-only';
    const isFullEdit = mode === 'full-edit';

    $('#adminAccountRoleWrap').hidden = !isCreate && !isFullEdit;
    $('#adminAccountRoleHelp').hidden = isMenuOnly;
    $('#adminAccountPasswordWrap').hidden = isMenuOnly;
    $('#adminAccountPasswordConfirmWrap').hidden = isMenuOnly;
    $('#adminAccountActiveWrap').hidden = !isCreate && !isFullEdit;
    $('#adminAccountName').readOnly = isMenuOnly;
    const showCrawl = canEditBaeminPartnerScope();
    if ($('#adminAccountCrawlPanel')) {
      $('#adminAccountCrawlPanel').hidden = !showCrawl;
    }
    const crawlCb = $('#adminAccountCanOperateCrawl');
    if (crawlCb) crawlCb.disabled = !showCrawl;
    const showBaemin = canEditBaeminPartnerScope() && cachedBaeminRegionItems.length > 0;
    if ($('#adminAccountBaeminPanel')) {
      $('#adminAccountBaeminPanel').hidden = !showBaemin;
    }
  }

  let cachedBaeminRegionItems = [];
  let cachedCoupangVendorItems = [];
  let cachedCoupangVendorLoadError = '';
  let cachedOperatingCoupangVendorIds = null;
  let coupangAccountCheckedOnly = false;
  let coupangAccountSelectedIds = [];

  function canEditBaeminPartnerScope() {
    const role = getSessionAdminRole();
    return isCeoLevelRole(role) || role === ADMIN_ROLES.DIRECTOR;
  }

  function canEditCoupangVendorScope() {
    return canEditBaeminPartnerScope();
  }

  async function loadBaeminRegionCatalog() {
    const token = await BremStorage.resolveAdminAccessToken?.();
    if (!token) {
      cachedBaeminRegionItems = [];
      return [];
    }
    try {
      const response = await fetch('/api/admin/baemin-delivery/partner-regions', {
        credentials: 'same-origin',
        headers: { Authorization: `Bearer ${token}` }
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        cachedBaeminRegionItems = [];
        return [];
      }
      cachedBaeminRegionItems = Array.isArray(payload.allItems)
        ? payload.allItems
        : (Array.isArray(payload.items) ? payload.items : []);
      return cachedBaeminRegionItems;
    } catch {
      cachedBaeminRegionItems = [];
      return [];
    }
  }

  async function loadCoupangVendorCatalog() {
    const token = await BremStorage.resolveAdminAccessToken?.();
    cachedCoupangVendorLoadError = '';
    if (!token) {
      cachedCoupangVendorItems = [];
      cachedOperatingCoupangVendorIds = null;
      cachedCoupangVendorLoadError = '로그인이 필요합니다.';
      return [];
    }
    try {
      const response = await fetch('/api/admin/coupang/vendor-regions', {
        credentials: 'same-origin',
        headers: { Authorization: `Bearer ${token}` }
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        cachedCoupangVendorItems = [];
        cachedOperatingCoupangVendorIds = null;
        cachedCoupangVendorLoadError = payload.message || payload.error || `매장 목록 조회 실패 (${response.status})`;
        return [];
      }
      cachedCoupangVendorItems = Array.isArray(payload.allItems)
        ? payload.allItems
        : (Array.isArray(payload.items) ? payload.items : []);
      cachedOperatingCoupangVendorIds = Array.isArray(payload.operatingVendorIds)
        ? payload.operatingVendorIds.map(id => String(id || '').trim()).filter(Boolean)
        : null;
      if (!cachedCoupangVendorItems.length) {
        cachedCoupangVendorLoadError = '수집된 쿠팡 매장이 없습니다. 쿠팡 밴더현황에서 수집 후 다시 열어주세요.';
      }
      return cachedCoupangVendorItems;
    } catch (e) {
      cachedCoupangVendorItems = [];
      cachedOperatingCoupangVendorIds = null;
      cachedCoupangVendorLoadError = e?.message || '매장 목록 조회 중 오류';
      return [];
    }
  }

  function renderAdminAccountBaeminGrid(selectedIds = []) {
    const panel = $('#adminAccountBaeminPanel');
    const grid = $('#adminAccountBaeminGrid');
    if (!panel || !grid) return;
    if (!canEditBaeminPartnerScope() || !cachedBaeminRegionItems.length) {
      panel.hidden = true;
      grid.innerHTML = '';
      return;
    }
    panel.hidden = false;
    const selected = new Set((selectedIds || []).map(id => String(id).toUpperCase()));
    grid.innerHTML = cachedBaeminRegionItems.map(item => {
      const id = String(item.partnerId || '').trim().toUpperCase();
      const active = selected.has(id);
      return `<label class="admin-account-baemin-item${active ? ' is-active' : ''}">
        <input type="checkbox" value="${escapeHtml(id)}" ${active ? 'checked' : ''}>
        <span>${escapeHtml(item.regionName || id)}</span>
      </label>`;
    }).join('');
    grid.querySelectorAll('.admin-account-baemin-item').forEach(label => {
      const input = label.querySelector('input[type="checkbox"]');
      if (!input) return;
      input.addEventListener('change', () => {
        label.classList.toggle('is-active', input.checked);
      });
      label.addEventListener('click', event => {
        if (event.target === input) return;
        event.preventDefault();
        input.checked = !input.checked;
        label.classList.toggle('is-active', input.checked);
      });
    });
  }

  function coupangVendorHangulBase(name) {
    let raw = String(name || '').replace(/\s+/g, '').trim();
    if (!raw) return '';
    raw = raw.replace(/\(\d+\)$/g, '');
    return raw.replace(/[^가-힣]/g, '') || raw;
  }

  function shortCoupangVendorLabel(name) {
    const base = coupangVendorHangulBase(name);
    if (!base) return '-';
    return base.length <= 4 ? base : base.slice(-4);
  }

  function coupangVendorIs119(name) {
    const raw = String(name || '').replace(/\s+/g, '');
    return raw.includes('119컴퍼니') || raw.startsWith('119');
  }

  function coupangVendorDisplayName(name) {
    const raw = String(name || '').replace(/\s+/g, '').trim();
    if (!raw) return '-';
    const api = window.BremCoupangRegion;
    if (api && typeof api.visibleCoupangRegionLabel === 'function') {
      const labeled = api.visibleCoupangRegionLabel(raw);
      if (labeled) return labeled;
    }
    if (api && typeof api.displayCoupangRegionLabel === 'function') {
      const labeled = api.displayCoupangRegionLabel(raw);
      if (labeled) return labeled;
    }
    const short = shortCoupangVendorLabel(raw);
    if (/\(Z\)/i.test(raw) && short && short !== '-' && !/\(Z\)/i.test(short)) return `${short}(Z)`;
    return short;
  }

  function coupangVendorTagHtml(name) {
    const shown = coupangVendorDisplayName(name);
    if (!shown || shown === '-') return '';
    const is119 = coupangVendorIs119(name);
    const key = is119 ? '119' : 'eagles';
    const label = is119 ? '119' : '이글스';
    return `<span class="dashboard-coupang-tag is-${key}">${label}</span>`;
  }

  function uniqueCoupangVendorLabels(items = []) {
    return items.map(item => {
      const id = String(item.vendorId || '').trim();
      const full = String(item.vendorName || id).trim();
      return {
        item,
        id,
        full,
        label: coupangVendorDisplayName(full),
        tagHtml: coupangVendorTagHtml(full),
        branch: coupangVendorIs119(full) ? '119' : '이글스'
      };
    }).sort((a, b) => String(a.label).localeCompare(String(b.label), 'ko')
      || String(a.branch).localeCompare(String(b.branch), 'ko')
      || String(a.id).localeCompare(String(b.id)));
  }

  function renderAdminAccountCoupangGrid(selectedIds = []) {
    const panel = $('#adminAccountCoupangPanel');
    const grid = $('#adminAccountCoupangGrid');
    if (!panel || !grid) return;
    // 대표·총괄이면 매장 유무와 관계없이 패널 표시 (배민과 동일하게 항상 노출)
    if (!canEditCoupangVendorScope()) {
      panel.hidden = true;
      grid.innerHTML = '';
      return;
    }
    panel.hidden = false;
    if (!cachedCoupangVendorItems.length) {
      grid.innerHTML = `<p class="form-help">${escapeHtml(cachedCoupangVendorLoadError || '수집된 쿠팡 매장이 없습니다. 쿠팡 밴더현황에서 수집 후 다시 열어주세요.')}</p>`;
      return;
    }
    const visibleItems = coupangAccountScopeItems();
    if (!visibleItems.length) {
      grid.innerHTML = '<p class="form-help">대표(관리자)가 체크한 운영 지역이 없습니다. 그 계정에서 운영 지역을 먼저 체크하세요.</p>';
      return;
    }
    const selected = new Set((selectedIds || []).map(id => String(id).trim()).filter(Boolean));
    coupangAccountSelectedIds = [...selected];
    const scopedRows = uniqueCoupangVendorLabels(visibleItems);
    const query = coupangAccountSearchQuery();
    let rows = query ? scopedRows.filter(row => coupangAccountRowMatchesQuery(row, query)) : scopedRows;
    if (coupangAccountCheckedOnly) rows = rows.filter(row => selected.has(row.id));
    const checkedCount = scopedRows.filter(row => selected.has(row.id)).length;
    const countEl = $('#adminAccountCoupangFilterCount');
    if (countEl) countEl.textContent = `${scopedRows.length}곳 중 ${checkedCount}곳 체크`;
    const checkedOnlyBtn = $('#adminAccountCoupangCheckedOnly');
    if (checkedOnlyBtn) checkedOnlyBtn.setAttribute('aria-pressed', coupangAccountCheckedOnly ? 'true' : 'false');
    if (!rows.length) {
      grid.innerHTML = `<p class="form-help">${coupangAccountCheckedOnly && !query
        ? '체크된 쿠팡 지역이 없습니다.'
        : '찾는 쿠팡 지역이 없습니다.'}</p>`;
      return;
    }
    grid.innerHTML = rows.map(row => {
      const active = selected.has(row.id);
      return `<label class="admin-account-baemin-item${active ? ' is-active' : ''}" title="${escapeHtml(row.full)}">
        <input type="checkbox" value="${escapeHtml(row.id)}" ${active ? 'checked' : ''}>
        <span class="admin-account-coupang-label"><span>${escapeHtml(row.label)}</span>${row.tagHtml || ''}</span>
      </label>`;
    }).join('');
    grid.querySelectorAll('.admin-account-baemin-item').forEach(labelEl => {
      const input = labelEl.querySelector('input[type="checkbox"]');
      if (!input) return;
      const refreshCheckedView = () => {
        if (!coupangAccountCheckedOnly) return;
        renderAdminAccountCoupangGrid(getSelectedAdminAccountCoupangVendorIds());
      };
      input.addEventListener('change', () => {
        labelEl.classList.toggle('is-active', input.checked);
        refreshCheckedView();
      });
      labelEl.addEventListener('click', event => {
        if (event.target === input) return;
        event.preventDefault();
        input.checked = !input.checked;
        labelEl.classList.toggle('is-active', input.checked);
        refreshCheckedView();
      });
    });
  }

  function coupangAccountSearchQuery() {
    return String($('#adminAccountCoupangSearch')?.value || '').replace(/\s+/g, '').toLowerCase();
  }

  function coupangAccountRowMatchesQuery(row, query) {
    if (!query) return true;
    return `${row.label}${row.full}${row.branch}`.replace(/\s+/g, '').toLowerCase().includes(query);
  }

  function coupangAccountScopeItems() {
    const limitToOperating = $('#adminAccountRole')?.value !== 'operator'
      && Array.isArray(cachedOperatingCoupangVendorIds);
    const allowOperating = limitToOperating ? new Set(cachedOperatingCoupangVendorIds) : null;
    return allowOperating
      ? cachedCoupangVendorItems.filter(item => allowOperating.has(String(item.vendorId || '').trim()))
      : cachedCoupangVendorItems;
  }

  function coupangAccountBulkIds() {
    const query = coupangAccountSearchQuery();
    return uniqueCoupangVendorLabels(coupangAccountScopeItems())
      .filter(row => coupangAccountRowMatchesQuery(row, query))
      .map(row => row.id);
  }

  function getSelectedAdminAccountBaeminPartnerIds() {
    const grid = $('#adminAccountBaeminGrid');
    if (!grid) return [];
    return [...grid.querySelectorAll('input[type="checkbox"]:checked')]
      .map(input => String(input.value || '').trim().toUpperCase())
      .filter(id => /^DP\d{6,}$/i.test(id));
  }

  function getSelectedAdminAccountCoupangVendorIds() {
    const grid = $('#adminAccountCoupangGrid');
    const rendered = grid ? [...grid.querySelectorAll('input[type="checkbox"]')] : [];
    if (!rendered.length) return coupangAccountSelectedIds.slice();
    const renderedIds = new Set(rendered.map(input => String(input.value || '').trim()));
    const checkedNow = rendered
      .filter(input => input.checked)
      .map(input => String(input.value || '').trim())
      .filter(Boolean);
    const hiddenChecked = coupangAccountSelectedIds.filter(id => !renderedIds.has(id));
    return [...new Set([...hiddenChecked, ...checkedNow])];
  }

  function updateAdminAccountSectionAccess() {
    const role = getSessionAdminRole();
    const createBtn = $('#adminAccountCreateBtn');
    const intro = $('#adminAccountIntro');

    if (createBtn) createBtn.hidden = !canCreateAdminAccount();

    if (intro) {
      if (isCeoLevelRole(role)) {
        intro.textContent = role === ADMIN_ROLES.OPERATOR
          ? '대표(관리자): 대표와 같은 계정·직책·메뉴·지역 배정 권한입니다. 이 계정에서 체크한 쿠팡 지역만 실제 운영 지역입니다.'
          : '대표: 관리자 계정 생성·직책·메뉴·배민/쿠팡 담당 지역 배정이 가능합니다. 대시보드·현황은 계정에 배정한 지역만 보입니다.';
      } else if (role === ADMIN_ROLES.DIRECTOR) {
        intro.textContent = '총괄: 팀장 메뉴·배민/쿠팡 담당 지역 배정이 가능합니다. 대시보드·현황은 계정에 배정한 지역만 보입니다.';
      } else {
        intro.textContent = '팀장: 관리자 계정과 접근 메뉴를 조회만 할 수 있습니다. 배민/쿠팡 현황은 배정받은 지역만 보입니다.';
      }
    }
  }

  const adminMenuLabelMap = Object.fromEntries(
    ADMIN_MENU_OPTIONS.map(option => [option.id, option.label])
  );

  function getCurrentAdminMenus() {
    return BremStorage.auth.getAdminSessionMenus();
  }

  function canAccessAdminSection(sectionId) {
    return getCurrentAdminMenus().includes(sectionId);
  }

  function applyAdminMenuPermissions() {
    const allowed = new Set(getCurrentAdminMenus());
    $$('.nav-btn[data-section]').forEach(button => {
      const section = button.dataset.section === 'driver-detail-search'
        ? 'driver-management'
        : button.dataset.section;
      button.hidden = !allowed.has(section);
    });
  }

  function getCurrentAdminEditableMenus() {
    return BremStorage.auth.getAdminSessionEditableMenus();
  }

  function canEditCurrentAdminSection(sectionId = state.currentSection) {
    return getCurrentAdminEditableMenus().includes(sectionId);
  }

  function isViewOnlyAllowedControl(element) {
    if (!element) return false;
    if (element.dataset.readonlyAllow === 'true') return true;
    if (element.matches('input[type="search"]')) return true;
    const id = String(element.id || '');
    if (id && /SearchClear$/i.test(id)) return true;
    if (element.dataset.readonlyAllowFilter === 'true') return true;
    return false;
  }

  function applySectionEditPermissions() {
    $$('.section').forEach(section => {
      const isActive = section.classList.contains('active');
      const sectionCanEdit = isActive ? canEditCurrentAdminSection(section.id) : true;

      section.querySelectorAll('input, select, textarea, button').forEach(element => {
        if (element.closest('#adminAccountFormCard')) return;
        if (section.id === 'admin-account' && canFullyEditAdminAccount()) {
          element.disabled = false;
          element.classList.remove('admin-view-only-field');
          return;
        }
        if (element.id === 'menuBtn' || element.id === 'adminLogoutBtn') return;
        if (element.classList.contains('nav-btn')) return;
        if (isViewOnlyAllowedControl(element)) {
          element.disabled = false;
          element.classList.remove('admin-view-only-field');
          return;
        }

        if (!isActive) {
          element.disabled = false;
          element.classList.remove('admin-view-only-field');
          return;
        }

        const isField = element.matches('input, select, textarea');
        const isSaveAction = element.type === 'submit'
          || element.classList.contains('primary-btn')
          || element.classList.contains('danger-btn');

        if (!sectionCanEdit && (isField || isSaveAction)) {
          element.disabled = true;
          element.classList.add('admin-view-only-field');
        } else if (isField || element.tagName === 'BUTTON') {
          element.disabled = false;
          element.classList.remove('admin-view-only-field');
        }
      });

      let banner = section.querySelector('.admin-view-only-banner');
      if (isActive && !sectionCanEdit) {
        if (!banner) {
          banner = document.createElement('p');
          banner.className = 'admin-view-only-banner';
          banner.textContent = '이 메뉴는 조회 전용입니다. 기사 검색은 가능하며, 입력·저장하려면 수정 권한이 필요합니다.';
          section.prepend(banner);
        }
      } else if (banner) {
        banner.remove();
      }
    });
  }

  function getSelectedAdminAccountMenus() {
    return getMenuPermissionsFromGrid().menus;
  }

  function getSelectedAdminAccountEditableMenus() {
    return getMenuPermissionsFromGrid().editableMenus;
  }

  function syncAdminAccountMenuRow(row) {
    if (!row) return;
    const accessInput = row.querySelector('.menu-access-cb');
    const editInput = row.querySelector('.menu-edit-cb');
    const hasAccess = !!accessInput?.checked;
    const hasEdit = hasAccess && !!editInput?.checked;

    if (editInput) {
      editInput.disabled = !hasAccess;
      if (!hasAccess) editInput.checked = false;
    }

    row.classList.toggle('is-active', hasAccess);
    row.classList.toggle('is-edit', hasEdit);
    row.classList.toggle('is-view-only', hasAccess && !hasEdit);
  }

  function getMenuPermissionsFromGrid() {
    const menus = [];
    const editableMenus = [];

    $$('.admin-account-menu-item').forEach(row => {
      const menuId = row.dataset.menuId;
      if (!menuId) return;

      const hasAccess = row.querySelector('.menu-access-cb')?.checked;
      const hasEdit = row.querySelector('.menu-edit-cb')?.checked;

      if (hasAccess) menus.push(menuId);
      if (hasAccess && hasEdit) editableMenus.push(menuId);
    });

    return { menus, editableMenus };
  }

  function setAdminAccountMenuPermissions(menus = [], editableMenus = []) {
    const menuSet = new Set(menus);
    const editableSet = new Set(editableMenus);

    $$('.admin-account-menu-item').forEach(row => {
      const menuId = row.dataset.menuId;
      const accessInput = row.querySelector('.menu-access-cb');
      const editInput = row.querySelector('.menu-edit-cb');
      const hasAccess = menuSet.has(menuId);

      if (accessInput) accessInput.checked = hasAccess;
      if (editInput) editInput.checked = hasAccess && editableSet.has(menuId);
      syncAdminAccountMenuRow(row);
    });
  }

  function setSelectedAdminAccountMenus(menuIds) {
    setAdminAccountMenuPermissions(menuIds, menuIds);
  }

  function bindAdminAccountMenuRowEvents(row) {
    const accessInput = row.querySelector('.menu-access-cb');
    const editInput = row.querySelector('.menu-edit-cb');

    accessInput?.addEventListener('change', () => {
      syncAdminAccountMenuRow(row);
    });

    editInput?.addEventListener('change', () => {
      if (editInput.checked && accessInput) {
        accessInput.checked = true;
      }
      syncAdminAccountMenuRow(row);
    });
  }

  function renderAdminAccountMenuGrid(menus = [], editableMenus = []) {
    const grid = $('#adminAccountMenuGrid');
    if (!grid) return;

    const menuSet = new Set(menus.length ? menus : []);
    const editableSet = new Set(editableMenus.length ? editableMenus : menus);

    grid.innerHTML = ADMIN_MENU_OPTIONS.map(option => {
      const hasAccess = menuSet.has(option.id);
      const hasEdit = hasAccess && editableSet.has(option.id);
      return `
        <div class="admin-account-menu-item ${hasAccess ? 'is-active' : ''} ${hasEdit ? 'is-edit' : hasAccess ? 'is-view-only' : ''}" data-menu-id="${option.id}">
          <span class="admin-account-menu-name">${escapeHtml(option.label)}</span>
          <div class="admin-account-menu-checks">
            <label class="admin-account-menu-check">
              <input type="checkbox" class="menu-access-cb" ${hasAccess ? 'checked' : ''}>
              <span>노출</span>
            </label>
            <label class="admin-account-menu-check">
              <input type="checkbox" class="menu-edit-cb" ${hasEdit ? 'checked' : ''} ${hasAccess ? '' : 'disabled'}>
              <span>수정</span>
            </label>
          </div>
        </div>
      `;
    }).join('');

    grid.querySelectorAll('.admin-account-menu-item').forEach(bindAdminAccountMenuRowEvents);
  }

  function formatAccountMenuSummary(account) {
    return account.menus.map(menuId => {
      const label = adminMenuLabelMap[menuId] || menuId;
      const canEdit = (account.editableMenus || []).includes(menuId);
      return `${label}(${canEdit ? '수정' : '노출'})`;
    }).join(', ');
  }

  function formatAccountCrawlBadge(account) {
    return account?.canOperateCrawl
      ? '<span class="admin-account-crawl-badge" title="크롤링 UI 노출">크롤</span>'
      : '';
  }

  function defaultCanOperateCrawlChecked(account) {
    if (!account) return false;
    if (account.canOperateCrawl === true) return true;
    if (account.canOperateCrawl === false) return false;
    // 미설정 계정: 기존 기본 운영자면 체크된 상태로 열어 저장 시 권한 유지
    const tokens = [account.name, account.email, account.loginName]
      .map(v => String(v || '').trim().toLowerCase())
      .filter(Boolean);
    const legacy = ['김형진', 'admin.g7yfepgm@gmail.com', '관리자', 'kim01022680704@gmail.com'];
    return tokens.some(token => legacy.includes(token));
  }

  function applyAdminAccountEmailField() {
    const isProduction = BremStorage.getSupabaseConfig?.().mode === 'production';
    const isCreate = state.adminAccountFormMode === 'create';
    const show = isProduction && isCreate;
    if ($('#adminAccountEmailWrap')) $('#adminAccountEmailWrap').hidden = !show;
    if ($('#adminAccountEmailHelp')) $('#adminAccountEmailHelp').hidden = !show;
  }

  function resetAdminAccountForm() {
    state.adminAccountFormMode = 'create';
    state.editingAdminAccountId = '';
    $('#adminAccountId').value = '';
    $('#adminAccountName').value = '';
    $('#adminAccountName').readOnly = false;
    if ($('#adminAccountEmail')) $('#adminAccountEmail').value = '';
    $('#adminAccountRole').value = ADMIN_ROLES.MANAGER;
    $('#adminAccountPassword').value = '';
    $('#adminAccountPasswordConfirm').value = '';
    $('#adminAccountActive').checked = true;
    if ($('#adminAccountCanOperateCrawl')) $('#adminAccountCanOperateCrawl').checked = false;
    $('#adminAccountStatus').textContent = '';
    $('#adminAccountFormTitle').textContent = '관리자 계정 만들기';
    $('#adminAccountPasswordLabel').textContent = '비밀번호';
    $('#adminAccountPasswordConfirmLabel').textContent = '비밀번호 확인';
    $('#adminAccountPassword').required = true;
    $('#adminAccountPasswordConfirm').required = true;
    $('#adminAccountSubmit').textContent = '계정 저장';
    renderAdminAccountMenuGrid(ADMIN_MENU_OPTIONS.map(option => option.id), ADMIN_MENU_OPTIONS.map(option => option.id));
    renderAdminAccountBaeminGrid([]);
    renderAdminAccountCoupangGrid([]);
    applyAdminAccountFormMode('create');
    applyAdminAccountEmailField();
  }

  async function openAdminAccountCreateForm() {
    if (!canCreateAdminAccount()) {
      showToast('대표만 관리자 계정을 생성할 수 있습니다.');
      return;
    }

    await Promise.all([loadBaeminRegionCatalog(), loadCoupangVendorCatalog()]);
    resetAdminAccountForm();
    $('#adminAccountFormCard').hidden = false;
    $('#adminAccountName').focus();
  }

  async function openAdminAccountEditForm(accountId) {
    const account = BremStorage.auth.getAdminAccountById(accountId);
    if (!account) {
      showToast('관리자 계정을 찾을 수 없습니다.');
      return;
    }

    if (!canEditAdminAccountMenus(account)) {
      showToast('이 계정을 수정할 권한이 없습니다.');
      return;
    }

    await Promise.all([loadBaeminRegionCatalog(), loadCoupangVendorCatalog()]);

    state.editingAdminAccountId = account.id;
    const menuOnly = !canFullyEditAdminAccount();
    state.adminAccountFormMode = menuOnly ? 'menu-only' : 'full-edit';

    $('#adminAccountId').value = account.id;
    $('#adminAccountName').value = account.name;
    $('#adminAccountRole').value = account.role || ADMIN_ROLES.MANAGER;
    $('#adminAccountPassword').value = '';
    $('#adminAccountPasswordConfirm').value = '';
    $('#adminAccountActive').checked = account.active;
    if ($('#adminAccountCanOperateCrawl')) {
      $('#adminAccountCanOperateCrawl').checked = defaultCanOperateCrawlChecked(account);
    }
    $('#adminAccountStatus').textContent = '';
    $('#adminAccountFormTitle').textContent = menuOnly
      ? `접근 메뉴 수정 · ${account.name}`
      : '관리자 계정 수정';
    $('#adminAccountPasswordLabel').textContent = '새 비밀번호 (변경 시만 입력)';
    $('#adminAccountPasswordConfirmLabel').textContent = '새 비밀번호 확인';
    $('#adminAccountPassword').required = false;
    $('#adminAccountPasswordConfirm').required = false;
    $('#adminAccountSubmit').textContent = menuOnly ? '메뉴 저장' : '계정 저장';
    renderAdminAccountMenuGrid(account.menus, account.editableMenus || account.menus);
    renderAdminAccountBaeminGrid(account.baeminPartnerIds || []);
    renderAdminAccountCoupangGrid(account.coupangVendorIds || []);
    applyAdminAccountFormMode(state.adminAccountFormMode);
    applyAdminAccountEmailField();
    $('#adminAccountFormCard').hidden = false;
    if (menuOnly) {
      $('#adminAccountMenuPanel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else {
      $('#adminAccountName').focus();
    }
  }

  function renderAdminAccountRows() {
    const tbody = $('#adminAccountRows');
    if (!tbody) return;

    const sessionAccount = getSessionAdminAccount();
    const accounts = BremStorage.auth.getAdminAccounts();
    const ceoCount = accounts.filter(account => account.role === ADMIN_ROLES.CEO).length;

    if (!accounts.length) {
      tbody.innerHTML = '<tr><td colspan="5">등록된 관리자 계정이 없습니다.</td></tr>';
      return;
    }

    tbody.innerHTML = accounts.map(account => {
      const menuLabels = formatAccountMenuSummary(account);
      const isSelf = sessionAccount?.id === account.id;
      const canEditMenus = canEditAdminAccountMenus(account);
      const canDelete = canDeleteAdminAccount()
        && !(account.role === ADMIN_ROLES.CEO && ceoCount <= 1);
      const editLabel = canFullyEditAdminAccount() ? '수정' : '메뉴 수정';

      return `
        <tr>
          <td>
            <strong>${escapeHtml(account.name)}</strong>
            ${isSelf ? '<span class="admin-account-self-badge">현재 로그인</span>' : ''}
          </td>
          <td><span class="${adminRoleBadgeClass(account.role)}">${escapeHtml(adminRoleLabelMap[account.role] || '팀장')}</span></td>
          <td class="admin-account-menu-cell">${escapeHtml(menuLabels || '-')}${formatAccountCrawlBadge(account)}</td>
          <td><span class="badge ${account.active ? 'work' : 'left'}">${account.active ? '사용' : '중지'}</span></td>
          <td class="admin-account-actions">
            ${canEditMenus ? `<button class="small-btn" type="button" data-edit-admin-account="${account.id}">${editLabel}</button>` : ''}
            ${canDelete ? `<button class="small-btn danger-btn" type="button" data-delete-admin-account="${account.id}">삭제</button>` : ''}
            ${!canEditMenus && !canDelete ? '<span class="admin-account-readonly-label">조회만</span>' : ''}
          </td>
        </tr>
      `;
    }).join('');
  }

  async function renderAdminAccountSection() {
    if (BremStorage.getSupabaseConfig?.().mode === 'production') {
      await BremStorage.auth.refreshProductionAdminSession?.().catch(() => ({}));
      const syncResult = await BremStorage.auth.syncProductionAdminAccounts?.();
      if (!syncResult?.ok) {
        const message = syncResult?.message || '관리자 계정 목록을 Supabase에서 불러오지 못했습니다.';
        showToast(message);
        const status = $('#adminAccountStatus');
        if (status) status.textContent = message;
      }
    }
    await loadBaeminRegionCatalog();
    await loadCoupangVendorCatalog();
    updateAdminAccountSectionAccess();
    applyAdminMenuPermissions();
    renderAdminAccountRows();
    if (!state.editingAdminAccountId && $('#adminAccountFormCard')?.hidden !== false) {
      resetAdminAccountForm();
    }
  }

  function bindAdminAccountForm() {
    $('#adminAccountCreateBtn')?.addEventListener('click', openAdminAccountCreateForm);

    $('#adminAccountFormCancelBtn')?.addEventListener('click', () => {
      state.editingAdminAccountId = '';
      state.adminAccountFormMode = '';
      $('#adminAccountFormCard').hidden = true;
      $('#adminAccountStatus').textContent = '';
    });

    $('#adminAccountSelectAllMenus')?.addEventListener('click', () => {
      setAdminAccountMenuPermissions(
        ADMIN_MENU_OPTIONS.map(option => option.id),
        ADMIN_MENU_OPTIONS.map(option => option.id)
      );
    });

    $('#adminAccountSelectViewMenus')?.addEventListener('click', () => {
      setAdminAccountMenuPermissions(
        ADMIN_MENU_OPTIONS.map(option => option.id),
        []
      );
    });

    $('#adminAccountClearMenus')?.addEventListener('click', () => {
      setAdminAccountMenuPermissions([], []);
    });

    $('#adminAccountBaeminSelectAll')?.addEventListener('click', () => {
      const grid = $('#adminAccountBaeminGrid');
      grid?.querySelectorAll('input[type="checkbox"]').forEach(input => {
        input.checked = true;
        input.closest('.admin-account-baemin-item')?.classList.add('is-active');
      });
    });

    $('#adminAccountBaeminClearAll')?.addEventListener('click', () => {
      const grid = $('#adminAccountBaeminGrid');
      grid?.querySelectorAll('input[type="checkbox"]').forEach(input => {
        input.checked = false;
        input.closest('.admin-account-baemin-item')?.classList.remove('is-active');
      });
    });

    $('#adminAccountCoupangSelectAll')?.addEventListener('click', () => {
      const next = new Set(getSelectedAdminAccountCoupangVendorIds());
      coupangAccountBulkIds().forEach(id => next.add(id));
      renderAdminAccountCoupangGrid([...next]);
    });

    $('#adminAccountCoupangSearch')?.addEventListener('input', () => {
      renderAdminAccountCoupangGrid(getSelectedAdminAccountCoupangVendorIds());
    });

    $('#adminAccountCoupangCheckedOnly')?.addEventListener('click', () => {
      coupangAccountCheckedOnly = !coupangAccountCheckedOnly;
      renderAdminAccountCoupangGrid(getSelectedAdminAccountCoupangVendorIds());
    });

    $('#adminAccountRole')?.addEventListener('change', () => {
      renderAdminAccountCoupangGrid(getSelectedAdminAccountCoupangVendorIds());
    });

    $('#adminAccountCoupangClearAll')?.addEventListener('click', () => {
      const hide = new Set(coupangAccountBulkIds());
      const next = getSelectedAdminAccountCoupangVendorIds().filter(id => !hide.has(id));
      renderAdminAccountCoupangGrid(next);
    });

    $('#adminAccountForm')?.addEventListener('submit', async event => {
      event.preventDefault();

      const actor = getSessionAdminAccount();
      const accountId = $('#adminAccountId').value.trim();
      const name = $('#adminAccountName').value.trim();
      const role = $('#adminAccountRole').value;
      const password = $('#adminAccountPassword').value;
      const confirmPassword = $('#adminAccountPasswordConfirm').value;
      const active = $('#adminAccountActive').checked;
      const menus = getSelectedAdminAccountMenus();
      const editableMenus = getSelectedAdminAccountEditableMenus();
      const baeminPartnerIds = getSelectedAdminAccountBaeminPartnerIds();
      const coupangVendorIds = getSelectedAdminAccountCoupangVendorIds();
      const canOperateCrawl = Boolean($('#adminAccountCanOperateCrawl')?.checked);
      const status = $('#adminAccountStatus');
      const menuOnly = state.adminAccountFormMode === 'menu-only';
      const isProduction = BremStorage.getSupabaseConfig?.().mode === 'production';
      const minPasswordLength = isProduction ? 6 : 4;

      if (!menus.length) {
        const message = '노출 메뉴를 1개 이상 선택하세요.';
        if (status) status.textContent = message;
        showToast(message);
        return;
      }

      if (!menuOnly && (password || confirmPassword)) {
        if (password !== confirmPassword) {
          const message = '비밀번호 확인이 일치하지 않습니다.';
          if (status) status.textContent = message;
          showToast(message);
          return;
        }
      }

      let result;
      if (accountId) {
        if (menuOnly) {
          result = await BremStorage.auth.updateAdminAccount(accountId, {
            menus,
            editableMenus,
            baeminPartnerIds,
            coupangVendorIds,
            canOperateCrawl
          }, { actor });
        } else {
          if (password && password.length < minPasswordLength) {
            const message = isProduction ? '비밀번호는 6자 이상 입력하세요.' : '비밀번호는 4자 이상 입력하세요.';
            if (status) status.textContent = message;
            showToast(message);
            return;
          }
          result = await BremStorage.auth.updateAdminAccount(accountId, {
            name,
            role,
            password: password || undefined,
            menus,
            editableMenus,
            baeminPartnerIds,
            coupangVendorIds,
            canOperateCrawl,
            active
          }, { actor });
        }
      } else {
        if (!password) {
          const message = '비밀번호를 입력하세요.';
          if (status) status.textContent = message;
          showToast(message);
          return;
        }
        if (password.length < minPasswordLength) {
          const message = isProduction ? '비밀번호는 6자 이상 입력하세요.' : '비밀번호는 4자 이상 입력하세요.';
          if (status) status.textContent = message;
          showToast(message);
          return;
        }
        result = await BremStorage.auth.createAdminAccount({
          name,
          email: $('#adminAccountEmail')?.value?.trim() || undefined,
          role,
          password,
          menus,
          editableMenus,
          baeminPartnerIds,
          coupangVendorIds,
          canOperateCrawl,
          active
        }, { actor });
      }

      if (status) status.textContent = result.message;
      showToast(result.message);

      if (!result.ok) return;

      $('#adminAccountFormCard').hidden = true;
      state.editingAdminAccountId = '';
      state.adminAccountFormMode = '';
      renderAdminAccountSection();
      applyAdminMenuPermissions();
      // 크롤링 노출 변경이 현재 로그인 계정에 반영되도록 재확인
      document.dispatchEvent(new CustomEvent('brem-admin-session-ready'));

      const allowedMenus = getCurrentAdminMenus();
      if (!allowedMenus.includes(state.currentSection)) {
        showSection(allowedMenus[0] || 'dashboard');
      }

      updateAdminLoginHelp();
    });

    document.addEventListener('click', async event => {
      const editButton = event.target.closest('[data-edit-admin-account]');
      if (editButton) {
        openAdminAccountEditForm(editButton.dataset.editAdminAccount);
        return;
      }

      const deleteButton = event.target.closest('[data-delete-admin-account]');
      if (!deleteButton || deleteButton.disabled) return;

      const accountId = deleteButton.dataset.deleteAdminAccount;
      const account = BremStorage.auth.getAdminAccountById(accountId);
      if (!account) return;

      if (!window.confirm(`"${account.name}" 관리자 계정을 삭제할까요?`)) return;

      const result = await BremStorage.auth.deleteAdminAccount(accountId, { actor: getSessionAdminAccount() });
      showToast(result.message);
      if (!result.ok) return;

      if (!BremStorage.auth.isAdminLoggedIn()) {
        location.reload();
        return;
      }

      renderAdminAccountSection();
      applyAdminMenuPermissions();
      updateAdminLoginHelp();
    });
  }

  function isProductionAdminLogin(config = {}) {
    const host = String(window.location?.hostname || '').toLowerCase();
    return config.mode === 'production'
      || window.BremEnv?.isProductionHost?.(host) === true;
  }

  function updateAdminLoginHelp() {
    const help = $('#adminLoginHelp');
    if (!help) return;

    try {
      const config = BremStorage.getSupabaseConfig?.() || {};
      const host = String(window.location?.hostname || '').toLowerCase();
      const isProduction = config.mode === 'production'
        || window.BremEnv?.isProductionHost?.(host) === true;

      if (!config.isConfigured) {
        help.textContent = isProduction
          ? 'Supabase 연결 설정을 불러오는 중… (운영 환경)'
          : '로컬 개발 로그인 — 아이디: 관리자 / 비밀번호: 1234 (Supabase 미연결 시)';
        return;
      }

      if (isProduction) {
        help.textContent = '운영 로그인: 계정 생성 시 입력한 관리자 이름(아이디) + 비밀번호 (이메일로도 로그인 가능)';
        return;
      }

      if (config.backend === 'local') {
        help.textContent = '로컬 개발 — Supabase 미사용 · 관리자/1234 · 저장은 브라우저(localStorage)만';
        return;
      }

      if (config.isConfigured) {
        help.textContent = '개발 모드: Supabase Auth 로그인 (관리자 이름/이메일 + 비밀번호)';
        return;
      }

      help.textContent = '개발 모드: Supabase 미설정 — settings 테이블 연결 후 관리자 계정 사용';
    } catch (error) {
      console.warn('[BREM] updateAdminLoginHelp skipped:', error.message);
      help.textContent = 'Supabase 연결 후 로그인하세요.';
    }
  }

  const $ = selector => document.querySelector(selector);
  const $$ = selector => Array.from(document.querySelectorAll(selector));

  function allDrivers() {
    return BremStorage.drivers.getAll();
  }

  function drivers() {
    return allDrivers().filter(driver => !window.BremDriverUtils?.isRiderAppAccessBlocked?.(driver));
  }

  function normalizeSearchText(value) {
    return String(value || '').replace(/\s/g, '').toLowerCase();
  }

  function normalizePhoneSearch(value) {
    return String(value || '').replace(/[^0-9]/g, '');
  }

  function matchesDriverSearch(driver, query) {
    const keyword = String(query || '').trim();
    if (!keyword) return true;

    const nameQuery = normalizeSearchText(keyword);
    const phoneQuery = normalizePhoneSearch(keyword);
    const driverNameText = normalizeSearchText(driver.name);
    const driverPhoneText = normalizePhoneSearch(driver.phone);

    if (nameQuery && driverNameText.includes(nameQuery)) return true;
    if (phoneQuery && driverPhoneText.includes(phoneQuery)) return true;

    const lowered = keyword.toLowerCase();
    const baeminId = String(driver.baeminId || '').toLowerCase();
    const coupangId = String(
      driver.coupangId || driver.coupangLoginId || driver.loginId || ''
    ).toLowerCase();

    if (baeminId && baeminId.includes(lowered)) return true;
    if (coupangId && coupangId.includes(lowered)) return true;
    return false;
  }

  function matchesDashboardDriverSearch(driver, query) {
    const keyword = String(query || '').trim();
    if (!keyword) return true;

    if (matchesDriverSearch(driver, keyword)) return true;

    const lowered = keyword.toLowerCase();
    const baeminId = String(driver.baeminId || '').toLowerCase();
    const coupangId = String(
      driver.coupangId || driver.coupangLoginId || driver.loginId || ''
    ).toLowerCase();

    if (baeminId && baeminId.includes(lowered)) return true;
    if (coupangId && coupangId.includes(lowered)) return true;
    return false;
  }

  function filteredDrivers() {
    const query = state.driverSearchQuery.trim();
    if (!query) return drivers();
    return drivers().filter(driver => matchesDriverSearch(driver, query));
  }

  function filteredDashboardDrivers() {
    const query = state.dashboardSearchQuery.trim();
    if (!query) return drivers();
    return drivers().filter(driver => matchesDashboardDriverSearch(driver, query));
  }

  function driverMatchesSearch(driverId) {
    if (!state.driverSearchQuery.trim()) return true;
    const driver = drivers().find(item => item.id === driverId);
    if (!driver) return false;
    return matchesDriverSearch(driver, state.driverSearchQuery);
  }

  function rejectionHistorySearch(platform) {
    const p = normalizePlatform(platform);
    return String(state.rejectionHistorySearchByPlatform[p] || '').trim();
  }

  // 정산·목표·콜수 표를 그릴 때 행마다 조회하므로 선형 탐색이면 O(행수 × 기사수)가 된다.
  // 기사 목록 배열이 바뀔 때만 Map 을 다시 만든다.
  let driverByIdIndex = null;
  let driverByIdIndexRef = null;

  function getDriverByIdIndex() {
    const list = allDrivers();
    if (driverByIdIndex && driverByIdIndexRef === list) return driverByIdIndex;
    const map = new Map();
    list.forEach(driver => {
      if (driver?.id) map.set(driver.id, driver);
    });
    driverByIdIndex = map;
    driverByIdIndexRef = list;
    return map;
  }

  function buildDriverByIdMap() {
    return getDriverByIdIndex();
  }

  function matchingDriverIdsForRejectionSearch(platform, driverById) {
    const query = rejectionHistorySearch(platform) || state.driverSearchQuery.trim();
    if (!query) return null;
    const ids = new Set();
    const list = driverById instanceof Map ? driverById.values() : drivers();
    for (const driver of list) {
      if (matchesDriverSearch(driver, query)) ids.add(driver.id);
    }
    return ids;
  }

  function driverMatchesRejectionHistorySearch(driverId, platform, driverById = null) {
    const query = rejectionHistorySearch(platform) || state.driverSearchQuery.trim();
    if (!query) return true;
    const driver = driverById instanceof Map
      ? driverById.get(driverId)
      : drivers().find(item => item.id === driverId);
    if (!driver) return false;
    return matchesDriverSearch(driver, query);
  }

  function updateRejectionHistoryWeekPreview(platform) {
    const p = normalizePlatform(platform);
    const weekStart = state.rejectionHistoryWeekByPlatform[p];
    const preview = document.querySelector(`[data-rejection-history-preview="${p}"]`);
    const input = document.querySelector(`[data-rejection-history-week="${p}"]`);
    if (input) input.value = weekStart || '';
    if (preview) {
      preview.textContent = weekStart
        ? `${formatDate(weekStart)} ~ ${formatDate(weekEndKey(weekStart))}`
        : '전체 주간';
    }
  }

  function shiftRejectionHistoryWeek(days, platform) {
    const p = normalizePlatform(platform);
    const current = state.rejectionHistoryWeekByPlatform[p] || state.rejectionWeekByPlatform[p] || weekStartKey();
    const base = new Date(`${current}T00:00:00`);
    base.setDate(base.getDate() + days);
    state.rejectionHistoryWeekByPlatform[p] = weekStartKey(dateKey(base));
    updateRejectionHistoryWeekPreview(p);
    renderRejections();
  }

  function settlementHistorySearch(platform) {
    return String(state.settlementHistorySearchByPlatform[normalizePlatform(platform)] || '').trim();
  }

  function driverMatchesSettlementHistorySearch(driverId, platform) {
    const query = settlementHistorySearch(platform);
    if (!query) return true;
    const driver = drivers().find(item => item.id === driverId);
    if (!driver) return false;
    return matchesDriverSearch(driver, query);
  }

  function callRecordsSearch(platform) {
    const p = normalizePlatform(platform);
    return String(state.callRecordsSearchByPlatform[p] || '').trim();
  }

  function driverMatchesCallRecordsSearch(driverId, platform) {
    const query = callRecordsSearch(platform);
    if (!query) return true;
    const driver = drivers().find(item => item.id === driverId);
    if (!driver) return false;
    return matchesDriverSearch(driver, query);
  }

  function updateDriverSearchStatus() {
    const result = $('#adminDriverSearchResult');
    const clearBtn = $('#adminDriverSearchClear');
    const query = state.driverSearchQuery.trim();
    const matched = filteredDrivers();

    if (clearBtn) clearBtn.hidden = !query;
    if (!result) return;

    if (!query) {
      const loaded = drivers().length;
      const dbTotal = Number(window.BremStorage?.getCacheStatus?.()?.driversSupabaseTotal || 0);
      result.textContent = dbTotal && loaded + 2 < dbTotal
        ? `전체 기사 ${loaded}명 표시 중 · DB ${dbTotal}명 불러오는 중`
        : `전체 기사 ${loaded}명 표시 중`;
      return;
    }

    result.textContent = matched.length
      ? `"${query}" 검색 결과 ${matched.length}명`
      : `"${query}" 검색 결과 없음`;
  }

  function updateDashboardSearchStatus(totalCount, visibleCount) {
    const result = $('#dashboardDriverSearchResult');
    if (!result) return;

    const query = state.dashboardSearchQuery.trim();
    const total = Number.isFinite(totalCount) ? totalCount : drivers().length;
    const visible = Number.isFinite(visibleCount) ? visibleCount : total;

    if (!query) {
      result.textContent = `전체 ${total}명 표시`;
      return;
    }

    result.textContent = visible
      ? `전체 ${total}명 중 ${visible}명 표시`
      : `전체 ${total}명 중 검색 결과 없음`;
  }

  function dashboardWeekStart() {
    return state.dashboardWeekStart || weekStartKey();
  }

  function dashboardMonth() {
    return dashboardWeekStart().slice(0, 7);
  }

  function updateDashboardWeekLabel() {
    const weekStart = dashboardWeekStart();
    const label = `주간 ${formatDate(weekStart)} ~ ${formatDate(weekEndKey(weekStart))} · 월간 ${dashboardMonth()}`;
    const labelEl = $('#dashboardWeekLabel');
    if (labelEl) labelEl.textContent = label;
    const hidden = $('#dashboardWeekBasisDate');
    if (hidden) hidden.value = weekStart;
    const trigger = $('#dashboardWeekBasisBtn');
    if (trigger) trigger.hidden = false;
  }

  function loadDashboardWeekBasis() {
    state.dashboardWeekStart = BremStorage.adminPreferences?.getDashboardWeekBasis?.() || weekStartKey();
    updateDashboardWeekLabel();
  }

  async function saveDashboardWeekBasis(dateValue) {
    const weekStart = weekStartKey(dateValue);
    state.dashboardWeekStart = weekStart;
    updateDashboardWeekLabel();
    if (BremStorage.adminPreferences?.setDashboardWeekBasis) {
      await Promise.resolve(BremStorage.adminPreferences.setDashboardWeekBasis(dateValue));
    }
    try {
      showAdminDataLoading(true);
      await BremStorage.ensureDashboardCallsLoaded?.({ weekStart, force: false });
      invalidateCallStatsIndex();
    } catch (error) {
      console.warn('[BREM] Dashboard calls reload failed:', error);
      showToast(error.message || '대시보드 콜수를 불러오지 못했습니다.');
    } finally {
      showAdminDataLoading(false);
    }
    renderDashboard();
  }

  function calls() {
    return BremStorage.calls.getAll();
  }

  function rejections() {
    return BremStorage.rejections.getAll();
  }

  function targets() {
    return BremStorage.targets.getAll();
  }

  function weeklyTargets() {
    return BremStorage.weeklyTargets.getAll();
  }

  function notices() {
    return BremStorage.notices.getAll();
  }

  function riderInquiries() {
    return BremStorage.riderInquiries.getAll();
  }

  let inquiryListCache = [];
  let inquiryListMenu = 'open';
  const inquirySelectedIds = new Set();

  function rememberInquiries(list) {
    const incoming = Array.isArray(list) ? list : [];
    const merge = window.BremRiderInquiryApi?.mergeInquiryLists;
    inquiryListCache = merge ? merge(inquiryListCache, incoming) : incoming;
    return inquiryListCache;
  }

  function inquiryListKey(list) {
    return (list || []).map(item => [
      item.id,
      item.status,
      item.adminReply || '',
      item.adminRepliedAt || '',
      item.adminReplyBy || '',
      item.replyingBy || '',
      item.replyingAt || '',
      item.riderAckAt || ''
    ].join('\u001f')).join('\n');
  }

  function syncInquirySelection(event) {
    const rows = document.getElementById('riderInquiryRows');
    if (!rows || !rows.contains(event.target)) return;
    const rowCheck = event.target.closest('[data-inquiry-check]');
    const selectAll = event.target.closest('[data-inquiry-select-all]');
    if (!rowCheck && !selectAll) return;
    if (selectAll) {
      rows.querySelectorAll('[data-inquiry-check]').forEach(input => {
        input.checked = selectAll.checked;
        const id = String(input.dataset.inquiryCheck || '');
        if (selectAll.checked) inquirySelectedIds.add(id);
        else inquirySelectedIds.delete(id);
      });
    } else {
      const id = String(rowCheck.dataset.inquiryCheck || '');
      if (rowCheck.checked) inquirySelectedIds.add(id);
      else inquirySelectedIds.delete(id);
    }
    const checks = [...rows.querySelectorAll('[data-inquiry-check]')];
    const selected = checks.filter(input => input.checked).length;
    const all = rows.querySelector('[data-inquiry-select-all]');
    if (all) {
      all.checked = checks.length > 0 && selected === checks.length;
      all.indeterminate = selected > 0 && selected < checks.length;
    }
    const btn = rows.querySelector('[data-inquiry-bulk-done]');
    if (btn && btn.dataset.busy !== '1') {
      btn.disabled = selected === 0;
      btn.textContent = selected ? `선택 처리완료 ${selected}` : '선택 처리완료';
    }
  }

  function markSelectedInquiriesDone(button) {
    const rows = document.getElementById('riderInquiryRows');
    const ids = [...(rows?.querySelectorAll('[data-inquiry-check]:checked') || [])]
      .map(input => input.dataset.inquiryCheck)
      .filter(Boolean);
    if (!ids.length) {
      showToast('처리할 문의를 선택하세요.');
      return;
    }
    if (!window.confirm(`선택한 ${ids.length}건을 처리완료 할까요?`)) return;
    if (button) {
      button.disabled = true;
      button.dataset.busy = '1';
      button.textContent = '처리 중…';
    }
    void window.BremRiderInquiryApi.bulkComplete(ids).then(result => {
      (result?.doneIds || ids).forEach(id => inquirySelectedIds.delete(String(id)));
      if (Array.isArray(result?.list)) rememberInquiries(result.list);
      const doneCount = Math.max(0, (result?.total || ids.length) - (result?.failed || 0));
      showToast(result?.failed
        ? `${doneCount}건 처리완료, ${result.failed}건은 실패했습니다.`
        : `${doneCount}건을 처리완료했습니다.`);
      if (rows) delete rows.dataset.inquiryKey;
      void renderRiderInquiries(inquiryListCache.length ? inquiryListCache : undefined);
    }).catch(error => {
      showToast(error.message || '처리완료에 실패했습니다.');
      if (button?.isConnected) {
        button.disabled = false;
        delete button.dataset.busy;
        button.textContent = '선택 처리완료';
      }
    });
  }

  async function loadRiderInquiries() {
    if (window.BremRiderInquiryApi?.ready) {
      await window.BremRiderInquiryApi.ready;
    }
    if (window.BremRiderInquiryApi?.list) {
      try {
        return rememberInquiries(await window.BremRiderInquiryApi.list());
      } catch (error) {
        if (BremStorage.getSupabaseConfig?.().mode === 'production') {
          throw error;
        }
      }
    }
    return rememberInquiries(BremStorage.riderInquiries.getAll());
  }

  function renderDbConnectionStatus() {
    window.BremDbConnectionStatus?.render('adminDbStatus');
  }

  // 렌더 1회당 정산 전체를 여러 번 재정규화하던 비용 제거용 메모.
  // 동기 렌더 구간에서만 유지되고 마이크로태스크에서 자동 해제된다.
  // (정산 데이터 변경은 항상 비동기 저장을 거쳐 마이크로태스크 경계가 생기므로 stale 위험 없음)
  let _settlementsRenderMemo = null;
  let _settlementUnmatchedRenderMemo = null;
  function settlements() {
    if (_settlementsRenderMemo) return _settlementsRenderMemo;
    _settlementsRenderMemo = BremStorage.settlements.getAll();
    Promise.resolve().then(() => { _settlementsRenderMemo = null; });
    return _settlementsRenderMemo;
  }

  function settlementUnmatchedList() {
    if (_settlementUnmatchedRenderMemo) return _settlementUnmatchedRenderMemo;
    _settlementUnmatchedRenderMemo = BremStorage.settlementUnmatched.getAll();
    Promise.resolve().then(() => { _settlementUnmatchedRenderMemo = null; });
    return _settlementUnmatchedRenderMemo;
  }

  function saveSettlementUnmatched({ period, records, sourceFileName, platform, callFeeUnit }) {
    if (!records?.length) return;
    BremStorage.settlementUnmatched.saveBatch({ period, records, sourceFileName, platform, callFeeUnit });
  }

  function formatMoney(value) {
    return `${Number(value || 0).toLocaleString('ko-KR')}원`;
  }

  function eventCatalog() {
    return BremStorage.events.getCatalog();
  }

  function eventItemFor(driver) {
    return BremStorage.events.getItemForDriver(driver);
  }

  function eventOptions(selectedValue) {
    const options = ['<option value="">미선택</option>'];
    eventCatalog().forEach(item => {
      const selected = selectedValue && (selectedValue === item.id || selectedValue === item.name) ? 'selected' : '';
      options.push(`<option value="${item.id}" ${selected}>${escapeHtml(item.name)} (목표 ${number(item.targetCount)}개)</option>`);
    });
    return options.join('');
  }

  function longEventPlatformLabel(platform) {
    const value = BremStorage.events.getDriverEventPlatform({ longEventPlatform: platform });
    if (value === 'baemin') return '배민';
    if (value === 'both') return '쿠팡+배민';
    return '쿠팡';
  }

  function eventPlatformOptions(selectedValue) {
    const value = BremStorage.events.getDriverEventPlatform({ longEventPlatform: selectedValue });
    return `
      <option value="coupang" ${value === 'coupang' ? 'selected' : ''}>쿠팡</option>
      <option value="baemin" ${value === 'baemin' ? 'selected' : ''}>배민</option>
      <option value="both" ${value === 'both' ? 'selected' : ''}>쿠팡+배민</option>
    `;
  }

  function currentMonth() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  }

  function today() {
    const now = new Date();
    return [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0')
    ].join('-');
  }

  function dateKey(date) {
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')
    ].join('-');
  }

  function weekStartKey(dateValue = today()) {
    const date = new Date(`${dateValue}T00:00:00`);
    const day = date.getDay();
    const diff = (day - 3 + 7) % 7;
    date.setDate(date.getDate() - diff);
    return dateKey(date);
  }

  function weekEndKey(weekStart) {
    const end = new Date(`${weekStart}T00:00:00`);
    end.setDate(end.getDate() + 6);
    return dateKey(end);
  }

  function weekDateKeys(weekStart) {
    const keys = [];
    const cursor = new Date(`${weekStartKey(weekStart)}T00:00:00`);
    for (let i = 0; i < 7; i += 1) {
      keys.push(dateKey(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    return keys;
  }

  function formatDate(value) {
    if (!value) return '-';
    return new Intl.DateTimeFormat('ko-KR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(`${value}T00:00:00`));
  }

  function formatDateTime(value) {
    if (!value) return '-';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    return new Intl.DateTimeFormat('ko-KR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);
  }

  function formatMonthLabel(value) {
    if (!value || !/^\d{4}-\d{2}$/.test(value)) return '월을 선택하세요';
    const [year, month] = value.split('-');
    return `${year}년 ${month}월`;
  }

  function updateTargetMonthLabel() {
    const input = $('#targetMonth');
    const label = $('#targetMonthLabel');
    if (label && input) label.textContent = formatMonthLabel(input.value);
  }

  function isWednesday(dateValue) {
    return new Date(`${dateValue}T00:00:00`).getDay() === 3;
  }

  function updateInlineWeekRange(targetId, weekStart) {
    const rangeEl = document.querySelector(`[data-week-range-for="${targetId}"]`);
    const labelEl = document.querySelector(`[data-week-picker-label="${targetId}"]`);
    if (labelEl) labelEl.textContent = formatDate(weekStart);
    if (rangeEl) {
      rangeEl.textContent = `${formatDate(weekStart)} ~ ${formatDate(weekEndKey(weekStart))}`;
    }
  }

  function updateAdminWeekTargetPreview(weekStart) {
    const normalizedWeekStart = weekStartKey(weekStart || today());
    const weekInput = $('#weeklyTargetWeekDate');
    const preview = $('#adminTargetWeekRange');
    const label = $('#weeklyTargetWeekLabel');
    if (weekInput) weekInput.value = normalizedWeekStart;
    if (label) label.textContent = formatDate(normalizedWeekStart);
    if (preview) preview.textContent = `${formatDate(normalizedWeekStart)} ~ ${formatDate(weekEndKey(normalizedWeekStart))}`;
  }

  function updateRejectionWeekPreview(weekStart, platform) {
    const p = normalizePlatform(platform);
    const normalizedWeekStart = weekStartKey(weekStart || today());
    state.rejectionWeekByPlatform[p] = normalizedWeekStart;
    const weekInput = $(`#rejectionWeekDate-${p}`);
    const preview = $(`#rejectionWeekPreview-${p}`);
    if (weekInput) weekInput.value = normalizedWeekStart;
    const label = `${formatDate(normalizedWeekStart)} ~ ${formatDate(weekEndKey(normalizedWeekStart))}`;
    if (preview) preview.textContent = label;
  }

  function fillRejectionRateInput(platform) {
    const p = normalizePlatform(platform);
    const driverId = $(`#rejectionDriver-${p}`)?.value;
    const weekStart = state.rejectionWeekByPlatform[p] || weekStartKey();
    const rateInput = $(`#rejectionRate-${p}`);
    if (!rateInput) return;
    const savedRate = driverId ? BremStorage.rejections.getRateForWeek(driverId, weekStart, p) : null;
    rateInput.value = savedRate === null ? '' : savedRate;
  }

  function shiftRejectionWeek(days, platform) {
    const p = normalizePlatform(platform);
    const base = new Date(`${state.rejectionWeekByPlatform[p] || weekStartKey()}T00:00:00`);
    base.setDate(base.getDate() + days);
    updateRejectionWeekPreview(weekStartKey(dateKey(base)), p);
    fillRejectionRateInput(p);
  }

  function eventStartButtonLabel(dateValue) {
    return dateValue ? formatDate(dateValue) : '시작일 선택';
  }

  function getSavedEventSettings(driver) {
    const item = eventItemFor(driver);
    return {
      itemId: item?.id || driver.longEventItemId || '',
      platform: BremStorage.events.getDriverEventPlatform(driver),
      startDate: driver.longEventStartDate || ''
    };
  }

  function getDriverEventDraft(driver) {
    return eventSettingsDrafts.get(driver.id) || getSavedEventSettings(driver);
  }

  function readEventDraftFromDom(driverId) {
    const itemSelect = document.querySelector(`[data-event-driver="${driverId}"]`);
    const platformSelect = document.querySelector(`[data-event-platform="${driverId}"]`);
    const startInput = document.querySelector(`[data-event-start="${driverId}"]`);
    const itemId = String(itemSelect?.value || '').trim();
    const selectedItem = eventCatalog().find(item => item.id === itemId);
    return {
      itemId,
      itemName: selectedItem?.name || '',
      platform: platformSelect?.value || 'coupang',
      startDate: String(startInput?.value || '').slice(0, 10)
    };
  }

  function isEventSettingsDirty(driverId) {
    const driver = drivers().find(item => item.id === driverId);
    if (!driver) return false;
    const draft = getDriverEventDraft(driver);
    const saved = getSavedEventSettings(driver);
    return draft.itemId !== saved.itemId
      || draft.platform !== saved.platform
      || draft.startDate !== saved.startDate;
  }

  function syncEventDirtyState(driverId) {
    if (isEventSettingsDirty(driverId)) eventSettingsDirty.add(driverId);
    else eventSettingsDirty.delete(driverId);
  }

  function updateEventSettingsSaveAllUi() {
    const saveAllBtn = $('#eventSettingsSaveAllBtn');
    if (!saveAllBtn) return;
    const dirtyCount = eventSettingsDirty.size;
    saveAllBtn.hidden = dirtyCount === 0;
    saveAllBtn.textContent = dirtyCount > 0
      ? `변경사항 일괄 저장 (${dirtyCount}명)`
      : '변경사항 일괄 저장';
  }

  function updateEventDriverRowUi(driverId) {
    const row = document.querySelector(`.event-driver-row[data-driver-id="${CSS.escape(String(driverId))}"]`);
    if (!row) {
      renderMissions();
      return;
    }

    const isDirty = isEventSettingsDirty(driverId);
    row.classList.toggle('event-driver-row-dirty', isDirty);
    const saveBtn = row.querySelector('[data-save-event-settings]');
    if (saveBtn) saveBtn.disabled = !isDirty;
    updateEventSettingsSaveAllUi();
  }

  function resetEventSettingsDrafts() {
    eventSettingsDrafts.clear();
    eventSettingsDirty.clear();
    updateEventSettingsSaveAllUi();
  }

  async function saveDriverEventSettings(driverId) {
    const driver = drivers().find(item => item.id === driverId);
    if (!driver) throw new Error('기사를 찾을 수 없습니다.');

    const draft = readEventDraftFromDom(driverId);
    await BremStorage.events.saveDriverSettings(driverId, draft);
    eventSettingsDrafts.delete(driverId);
    eventSettingsDirty.delete(driverId);
  }

  async function saveAllDirtyEventSettings() {
    const ids = [...eventSettingsDirty];
    if (!ids.length) return;

    const failed = [];
    for (const driverId of ids) {
      try {
        await saveDriverEventSettings(driverId);
      } catch (error) {
        failed.push({ id: driverId, error: error.message || '저장 실패' });
      }
    }

    if (failed.length && failed.length === ids.length) {
      throw new Error(failed[0].error || '장기근속이벤트 저장에 실패했습니다.');
    }

    if (failed.length) {
      throw new Error(`${ids.length - failed.length}명 저장 · ${failed.length}명 실패`);
    }
  }

  function callDateLabelId(targetId) {
    const dash = targetId.lastIndexOf('-');
    if (dash === -1) return `${targetId}Label`;
    return `${targetId.slice(0, dash)}Label${targetId.slice(dash)}`;
  }

  function refreshCallDateLabel(targetId) {
    const input = document.getElementById(targetId);
    const label = document.getElementById(callDateLabelId(targetId));
    if (input && label) {
      label.textContent = input.value ? formatDate(input.value) : '날짜 선택';
    }
  }

  function enhanceAdminPeriodDateInputs() {
    const root = document.getElementById('adminApp');
    if (!root) return;
    root.querySelectorAll('input[type="date"]:not([data-admin-date-enhanced]):not([data-settlement-week-only]):not([data-admin-date-skip])').forEach(input => {
      input.dataset.adminDateEnhanced = 'true';
      const parentLabel = input.closest('label');
      const currentValue = input.value;
      const inputId = input.id || `adminDate_${Math.random().toString(36).slice(2, 9)}`;
      if (!input.id) input.id = inputId;

      input.type = 'hidden';
      input.classList.remove('admin-period-input');

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'call-date-picker-btn';
      button.dataset.callDateTrigger = '';
      button.dataset.callDateTarget = inputId;

      const labelSpan = document.createElement('span');
      labelSpan.id = callDateLabelId(inputId);
      labelSpan.textContent = currentValue ? formatDate(currentValue) : '날짜 선택';
      button.appendChild(labelSpan);

      if (parentLabel) {
        parentLabel.classList.add('call-date-field');
        const existingSpan = parentLabel.querySelector(':scope > span');
        if (!existingSpan) {
          const inlineText = Array.from(parentLabel.childNodes)
            .filter(node => node.nodeType === Node.TEXT_NODE)
            .map(node => node.textContent.trim())
            .join('')
            .trim();
          Array.from(parentLabel.childNodes).forEach(node => {
            if (node.nodeType === Node.TEXT_NODE) node.remove();
          });
          if (inlineText) {
            const span = document.createElement('span');
            span.textContent = inlineText;
            parentLabel.insertBefore(span, input);
          }
        }
        parentLabel.insertBefore(button, input);
      } else {
        const wrap = document.createElement('label');
        wrap.className = 'call-date-field';
        input.parentNode?.insertBefore(wrap, input);
        wrap.appendChild(button);
        wrap.appendChild(input);
      }

      refreshCallDateLabel(inputId);
    });
  }

  function initCallDateFields() {
    PLATFORMS.forEach(platform => {
      const date = today();
      const callDate = $(`#callDate-${platform}`);
      const filterDate = $(`#callFilterDate-${platform}`);
      if (callDate) callDate.value = date;
      if (filterDate) filterDate.value = date;
      refreshCallDateLabel(`callDate-${platform}`);
    });
  }

  function callFilterDate(platform) {
    return String($(`#callFilterDate-${platform}`)?.value || today()).slice(0, 10);
  }

  function shiftCallFilterDate(platform, deltaDays) {
    const input = $(`#callFilterDate-${platform}`);
    if (!input) return;
    const base = new Date(`${callFilterDate(platform)}T00:00:00`);
    base.setDate(base.getDate() + Number(deltaDays || 0));
    input.value = dateKey(base);
    selectedCallIds.clear();
    renderCalls();
  }

  function setCallFilterDate(platform, dateValue) {
    const input = $(`#callFilterDate-${platform}`);
    if (!input) return;
    input.value = String(dateValue || today()).slice(0, 10);
    selectedCallIds.clear();
    renderCalls();
  }

  function formatCallEditChange(entry) {
    if (entry.action === 'create') {
      return `신규 ${number(entry.nextCount)}콜`;
    }
    return `${number(entry.previousCount)} → ${number(entry.nextCount)}콜`;
  }

  function callEditLogsForPlatform(platform) {
    const date = callFilterDate(platform);
    let list = BremStorage.callEditLogs?.getForPlatformDate?.(platform, date) || [];
    const query = callRecordsSearch(platform);
    if (query) {
      list = list.filter(entry => {
        const driver = drivers().find(item => item.id === entry.driverId);
        return driver ? matchesDriverSearch(driver, query) : false;
      });
    }
    return list;
  }

  function setupCallDatePicker() {
    if (setupCallDatePicker.bound) return;
    setupCallDatePicker.bound = true;

    BremDatePicker.setupDelegated({
      popup: $('#adminCallDateCalendar'),
      daysContainer: $('#adminCallDateCalendarDays'),
      titleEl: $('#adminCallDateCalendarTitle'),
      prevBtn: $('#adminCallDateCalendarPrev'),
      nextBtn: $('#adminCallDateCalendarNext'),
      openSelector: '[data-call-date-trigger]',
      dayAttr: 'data-call-date-pick',
      getContext(button) {
        const targetId = button.dataset.callDateTarget;
        const hiddenInput = document.getElementById(targetId);
        if (!hiddenInput) return null;
        return {
          hiddenInput,
          refreshButtonLabel() {
            refreshCallDateLabel(targetId);
          },
          onSelect() {
            /* call input date only */
          }
        };
      }
    });
  }

  function setupTargetMonthPicker() {
    if (setupTargetMonthPicker.bound) return;
    setupTargetMonthPicker.bound = true;

    targetMonthPicker = BremDatePicker.setupMonthSingle({
      popup: $('#adminTargetMonthCalendar'),
      monthsContainer: $('#adminTargetMonthGrid'),
      titleEl: $('#adminTargetMonthTitle'),
      prevBtn: $('#adminTargetMonthPrev'),
      nextBtn: $('#adminTargetMonthNext'),
      todayBtn: $('#adminTargetMonthThisMonth'),
      hiddenInput: $('#targetMonth'),
      openButton: $('#targetMonthButton'),
      labelEl: $('#targetMonthLabel'),
      emptyLabel: '월을 선택하세요',
      onSelect: updateTargetMonthLabel
    });
  }

  function setupAdminWeekPicker() {
    if (setupAdminWeekPicker.bound) return;
    setupAdminWeekPicker.bound = true;

    window.BremAdminWednesdayWeekPicker = BremDatePicker.setupWednesdayWeekDelegated({
      popup: $('#adminWeekPickerCalendar'),
      daysContainer: $('#adminWeekPickerDays'),
      titleEl: $('#adminWeekPickerTitle'),
      prevBtn: $('#adminWeekPickerPrev'),
      nextBtn: $('#adminWeekPickerNext'),
      todayBtn: $('#adminWeekPickerThisWeek'),
      openSelector: '[data-week-picker-trigger]',
      getContext(button) {
        const triggerId = button.dataset.weekPickerTrigger;
        if (triggerId === 'form') {
          return {
            hiddenInput: $('#weeklyTargetWeekDate'),
            labelEl: $('#weeklyTargetWeekLabel'),
            onSelect(value) {
              updateAdminWeekTargetPreview(value);
            }
          };
        }

        if (triggerId === 'revenue') {
          return {
            hiddenInput: $('#revenueWeekDate'),
            labelEl: $('#revenueWeekLabel'),
            onSelect(value) {
              const preview = $('#revenueWeekRangePreview');
              if (preview) {
                preview.textContent = `${formatDate(value)} ~ ${formatDate(weekEndKey(value))}`;
              }
              if (window.BremAdminRevenue?.setWeekStart) {
                window.BremAdminRevenue.setWeekStart(value);
              }
            }
          };
        }

        if (triggerId === 'revenue-region') {
          return {
            hiddenInput: $('#revenueRegionWeekDate'),
            labelEl: $('#revenueRegionWeekLabel'),
            onSelect(value) {
              const preview = $('#revenueRegionWeekRangePreview');
              if (preview) {
                preview.textContent = `${formatDate(value)} ~ ${formatDate(weekEndKey(value))}`;
              }
              window.BremRevenueRegionSettlement?.setWeekStart?.(value);
            }
          };
        }

        if (triggerId === 'dashboard') {
          return {
            hiddenInput: $('#dashboardWeekBasisDate'),
            labelEl: $('#dashboardWeekLabel'),
            onSelect(value) {
              void saveDashboardWeekBasis(value);
            }
          };
        }

        if (triggerId === 'coupang-rider') {
          return {
            hiddenInput: $('#coupangRiderWeekDate'),
            labelEl: $('#coupangRiderWeekBtn'),
            onSelect(value) {
              window.BremCoupangRiderStatusAdmin?.onWeekPicked?.(value);
            }
          };
        }

        if (triggerId === 'coupang-vendor') {
          return {
            hiddenInput: $('#coupangStatusWeekDate'),
            labelEl: $('#coupangStatusWeekBtn'),
            onSelect(value) {
              window.BremCoupangStatusAdmin?.onWeekPicked?.(value);
            }
          };
        }

        if (triggerId === 'payroll-week-withdrawal') {
          return {
            hiddenInput: $('#payrollDailyWeekWithdrawalWeekStart'),
            labelEl: $('#payrollDailyWeekWithdrawalWeekBtn'),
            onSelect(value) {
              window.BremAdminPayrollDailySettlement?.onWeekWithdrawalPicked?.(value);
            }
          };
        }

        if (triggerId === 'direct-adjust-week') {
          return {
            hiddenInput: $('#directAdjustWeek'),
            labelEl: $('#directAdjustWeekBtn'),
            onSelect(value) {
              window.BremDirectAdjustmentAdmin?.onWeekPicked?.(value);
            }
          };
        }

        if (triggerId === 'direct-region-week') {
          return {
            hiddenInput: $('#directAdjustWeek'),
            labelEl: $('#directRegionWeekBtn'),
            onSelect(value) {
              window.BremDirectAdjustmentAdmin?.onWeekPicked?.(value);
            }
          };
        }

        if (triggerId === 'settlement-result-week') {
          return {
            hiddenInput: $('#settlementResultWeek'),
            labelEl: $('#settlementResultWeekBtn'),
            onSelect(value) {
              window.BremSettlementResultDirect?.onWeekPicked?.(value);
            }
          };
        }

        if (triggerId === 'tax-invoice-week-view') {
          return {
            hiddenInput: $('#taxInvoiceWeekView'),
            labelEl: $('#taxInvoiceWeekViewBtn'),
            onSelect(value) {
              if (typeof BremTaxInvoiceAdmin !== 'undefined') BremTaxInvoiceAdmin.onSalesWeekPicked(value);
            }
          };
        }

        if (triggerId === 'tax-invoice-baemin' || triggerId === 'tax-invoice-coupang') {
          const invoicePlatform = triggerId === 'tax-invoice-coupang' ? 'coupang' : 'baemin';
          return {
            hiddenInput: $(`#taxInvoiceWeek-${invoicePlatform}`),
            labelEl: $(`#taxInvoiceWeekBtn-${invoicePlatform}`),
            onSelect(value) {
              if (typeof BremTaxInvoiceAdmin !== 'undefined') BremTaxInvoiceAdmin.onWeekPicked(invoicePlatform, value);
            }
          };
        }

        if (triggerId === 'final-deposit-week') {
          return {
            hiddenInput: $('#finalDepositWeek'),
            labelEl: $('#finalDepositWeekBtn'),
            onSelect(value) {
              window.BremFinalDeposit?.onWeekPicked?.(value);
            }
          };
        }

        if (triggerId === 'driver-org-week') {
          return {
            hiddenInput: $('#driverOrgWeek'),
            labelEl: $('#driverOrgWeekBtn'),
            onSelect(value) {
              window.BremDriverManagementAdmin?.onWeekPicked?.(value);
            }
          };
        }

        if (triggerId === 'driver-region-week') {
          return {
            hiddenInput: $('#driverRegionWeek'),
            labelEl: $('#driverRegionWeekBtn'),
            onSelect(value) {
              window.BremDriverManagementAdmin?.onWeekPicked?.(value);
            }
          };
        }

        if (triggerId === 'driver-detail-week') {
          return {
            hiddenInput: $('#driverDetailWeek'),
            labelEl: $('#driverDetailWeekBtn'),
            onSelect(value) {
              window.BremDriverDetailSearch?.setWeek?.(value);
            }
          };
        }

        if (triggerId === 'payroll-week-available') {
          return {
            hiddenInput: $('#payrollDailyAvailableWeekStart'),
            labelEl: $('#payrollDailyAvailableWeekBtn'),
            onSelect(value) {
              window.BremAdminPayrollDailySettlement?.onAvailableWeekPicked?.(value);
            }
          };
        }

        if (triggerId === 'payroll-week-hold') {
          return {
            hiddenInput: $('#payrollDailyHoldWeekStart'),
            labelEl: $('#payrollDailyHoldWeekBtn'),
            onSelect(value) {
              window.BremAdminPayrollDailySettlement?.onHoldWeekPicked?.(value);
            }
          };
        }

        if (triggerId === 'payroll-week-final') {
          return {
            hiddenInput: $('#payrollDailyFinalWeekStart'),
            labelEl: $('#payrollDailyFinalWeekBtn'),
            onSelect(value) {
              window.BremAdminPayrollDailySettlement?.onFinalWeekPicked?.(value);
            }
          };
        }

        if (triggerId === 'payroll-week-finalize') {
          return {
            hiddenInput: $('#payrollWeekFinalizeWeekStart'),
            labelEl: $('#payrollWeekFinalizeWeekBtn'),
            onSelect(value) {
              window.BremAdminPayrollDailySettlement?.onWeekFinalizePicked?.(value);
            }
          };
        }

        if (triggerId === 'promotion-apply-saved') {
          return {
            hiddenInput: $('#promotionApplySavedWeekFilter'),
            labelEl: $('#promotionApplySavedWeekFilterLabel'),
            onSelect(value) {
              window.BremPromotionApplyAdmin?.handleSavedWeekSelect?.(value);
            }
          };
        }

        // 일정산 미반영 기사 — 수요일만 고를 수 있어야 한다.
        const settlementWeekMatch = triggerId?.match(/^settlement-unmatched-(coupang|baemin)$/);
        if (settlementWeekMatch) {
          const weekPlatform = settlementWeekMatch[1];
          const hiddenInput = $(`#settlementUnmatchedWeek-${weekPlatform}`);
          if (!hiddenInput) return null;
          return {
            hiddenInput,
            labelEl: $(`#settlementUnmatchedWeekBtn-${weekPlatform}`),
            onSelect(value) {
              handleSettlementWeekPicked(weekPlatform, value);
            }
          };
        }

        const promotionApplyMatch = triggerId?.match(/^promotion-apply-(.+)$/);
        if (promotionApplyMatch) {
          const selectKey = promotionApplyMatch[1];
          const hiddenInput = $(`#promotionApplySettlementWeek-${selectKey}`);
          const labelEl = $(`#promotionApplySettlementWeekLabel-${selectKey}`)
            || $(`[data-promotion-apply-week-label="${selectKey}"]`);
          if (!hiddenInput) return null;
          return {
            hiddenInput,
            labelEl,
            onSelect(value) {
              window.BremPromotionApplyAdmin?.handleWeekSelect?.(selectKey, value);
            }
          };
        }

        if (triggerId === 'baemin-status-week') {
          return {
            hiddenInput: $('#baeminStatusWeekStart'),
            labelEl: $('#baeminStatusWeekStartLabel'),
            onSelect(value) {
              window.BremBaeminDeliveryStatusAdmin?.handleWeekSelect?.(value);
            }
          };
        }

        if (triggerId === 'baemin-biz-collect-week') {
          return {
            hiddenInput: $('#baeminBizCollectWeekStart'),
            labelEl: $('#baeminBizCollectWeekLabel'),
            onSelect(value) {
              window.BremBaeminDeliveryStatusAdmin?.handleBizCollectWeekSelect?.(value);
            }
          };
        }

        if (triggerId === 'baemin-rider-coverage-week') {
          return {
            hiddenInput: $('#baeminRiderCoverageWeekStart'),
            labelEl: $('#baeminRiderCoverageWeekLabel'),
            onSelect(value) {
              window.BremBaeminDeliveryStatusAdmin?.handleCoverageWeekSelect?.('rider_history', value);
            }
          };
        }

        if (triggerId === 'baemin-daily-coverage-week') {
          return {
            hiddenInput: $('#baeminDailyCoverageWeekStart'),
            labelEl: $('#baeminDailyCoverageWeekLabel'),
            onSelect(value) {
              window.BremBaeminDeliveryStatusAdmin?.handleCoverageWeekSelect?.('daily_history', value);
            }
          };
        }

        if (triggerId === 'payroll-slip-search' || triggerId === 'payroll-slip-search-popup') {
          return {
            hiddenInput: $('#payrollSlipSearchWeekStart'),
            labelEl: triggerId === 'payroll-slip-search' ? $('#payrollSlipSearchWeekLabel') : null,
            onSelect(value) {
              window.BremAdminPayrollSlipSearch?.handleWeekChange?.(value);
            }
          };
        }

        if (triggerId === 'payroll-list') {
          return {
            hiddenInput: $('#payrollSearchSettlementWeekStart'),
            labelEl: $('#payrollSearchSettlementWeekLabel'),
            onSelect(value) {
              window.BremAdminPayrollSlips?.handlePayrollListWeekChange?.(value);
            }
          };
        }

        if (triggerId === 'payroll-upload') {
          return {
            hiddenInput: $('#payrollSettlementWeekStart'),
            labelEl: $('#payrollSettlementWeekLabel'),
            onSelect(value) {
              void window.BremAdminPayrollSlips?.handleSettlementWeekChange?.(value);
            }
          };
        }

        if (triggerId === 'payroll-upload-edit') {
          return {
            hiddenInput: $('#payrollUploadEditWeekStart'),
            labelEl: null,
            onSelect(value) {
              void window.BremAdminPayrollSlips?.handleUploadEditWeekSelect?.(value);
            }
          };
        }

        if (triggerId === 'payroll-publish') {
          return {
            hiddenInput: $('#payrollPublishWeekStart'),
            labelEl: $('#payrollPublishWeekLabel'),
            onSelect(value) {
              window.BremAdminPayrollSlips?.handlePublishWeekChange?.(value);
            }
          };
        }

        if (triggerId === 'payroll-notice') {
          return {
            hiddenInput: $('#payrollNoticeWeekStart'),
            labelEl: $('#payrollNoticeWeekLabel'),
            onSelect(value) {
              window.BremAdminPayrollNotices?.handleNoticeWeekChange?.(value);
            }
          };
        }

        if (triggerId === 'menu-payroll-notice') {
          return {
            hiddenInput: $('#menuPayrollNoticeWeekStart'),
            labelEl: $('#menuPayrollNoticeWeekLabel'),
            onSelect(value) {
              window.BremAdminPayrollNotices?.handleMenuNoticeWeekChange?.(value);
            }
          };
        }

        if (triggerId === 'lease-week') {
          return {
            hiddenInput: $('#leaseWeekStart'),
            labelEl: $('#leaseWeekStartLabel'),
            onSelect(value) {
              window.BremAdminLeaseMenus?.handleWeeklyWeekChange?.(value);
            }
          };
        }

        if (triggerId === 'lease-loan-week') {
          return {
            hiddenInput: $('#leaseLoanWeekStart'),
            labelEl: $('#leaseLoanWeekStartLabel'),
            onSelect(value) {
              window.BremAdminLeaseMenus?.handleLoanWeeklyWeekChange?.(value);
            }
          };
        }

        if (triggerId === 'lease-dash-week') {
          return {
            hiddenInput: $('#leaseDashWeekStart'),
            labelEl: $('#leaseDashWeekLabel'),
            onSelect(value) {
              window.BremAdminLeaseMenus?.handleDashboardWeekChange?.(value);
            }
          };
        }

        if (triggerId === 'lease-arrear-week') {
          return {
            hiddenInput: $('#leaseArrearWeekStart'),
            labelEl: $('#leaseArrearWeekLabel'),
            onSelect(value) {
              window.BremAdminLeaseMenus?.handleArrearWeekChange?.(value);
            }
          };
        }

        if (triggerId === 'lease-payment-week') {
          return {
            hiddenInput: $('#leasePaymentConfirmWeekStart'),
            labelEl: $('#leasePaymentConfirmWeekLabel'),
            onSelect(value) {
              window.BremAdminLeaseMenus?.handlePaymentWeekChange?.(value);
            }
          };
        }

        if (triggerId === 'lease-payment-paid-week') {
          return {
            hiddenInput: $('#leasePaymentPaidWeekStart'),
            labelEl: $('#leasePaymentPaidWeekLabel'),
            onSelect(value) {
              window.BremAdminLeaseMenus?.handlePaymentPaidWeekChange?.(value);
            }
          };
        }

        // 프로모션정산등록·정산결과(직계약)는 주차를 직접 고르지 않는다.
        // 정산서를 고르면 그 정산서의 기간에서 주차가 정해진다.

        const hiddenInput = document.querySelector(`[data-edit-weekly-week="${triggerId}"]`);
        const labelEl = document.querySelector(`[data-week-picker-label="${triggerId}"]`);
        if (!hiddenInput) return null;
        return {
          hiddenInput,
          labelEl,
          onSelect(value) {
            updateInlineWeekRange(triggerId, value);
          }
        };
      }
    });
  }

  function setupEventStartDatePicker() {
    if (setupEventStartDatePicker.bound) return;
    setupEventStartDatePicker.bound = true;

    BremDatePicker.setupDelegated({
      popup: $('#eventStartCalendar'),
      daysContainer: $('#eventStartCalendarDays'),
      titleEl: $('#eventStartCalendarTitle'),
      prevBtn: $('#eventStartCalendarPrev'),
      nextBtn: $('#eventStartCalendarNext'),
      openSelector: '[data-event-start-button]',
      dayAttr: 'data-event-start-date',
      getContext(button) {
        const driverId = button.dataset.eventStartButton;
        const hiddenInput = document.querySelector(`[data-event-start="${driverId}"]`);
        if (!hiddenInput) return null;
        return {
          hiddenInput,
          refreshButtonLabel() {
            button.textContent = eventStartButtonLabel(hiddenInput.value);
          },
          onSelect(value) {
            const driverId = button.dataset.eventStartButton;
            const current = eventSettingsDrafts.get(driverId) || getSavedEventSettings(
              drivers().find(item => item.id === driverId) || {}
            );
            eventSettingsDrafts.set(driverId, { ...current, startDate: value || '' });
            syncEventDirtyState(driverId);
            button.textContent = eventStartButtonLabel(value);
            updateEventDriverRowUi(driverId);
          }
        };
      }
    });
  }

  function eventProgressSummary(driver) {
    const item = eventItemFor(driver);
    if (!item) return '미설정';
    const startDate = driver.longEventStartDate || '';
    if (!startDate) return `${item.name} · 시작일 필요`;
    const platform = BremStorage.events.getDriverEventPlatform(driver);
    const total = BremStorage.events.eventCallsForDriver(driver);
    const target = Number(item.targetCount || 0);
    const rate = target ? Math.round((total / target) * 100) : 0;
    return `${longEventPlatformLabel(platform)} ${number(total)} / ${number(target)}콜 · ${rate}%`;
  }

  function eventProgressDetail(driver) {
    const item = eventItemFor(driver);
    if (!item) return '이벤트 아이템 미설정';
    const startDate = driver.longEventStartDate || '';
    if (!startDate) return '시작일을 설정하면 집계됩니다.';
    const platform = BremStorage.events.getDriverEventPlatform(driver);
    const total = BremStorage.events.eventCallsForDriver(driver);
    const target = Number(item.targetCount || 0);
    const rate = target ? Math.round((total / target) * 100) : 0;
    return `
      <p>집계: ${longEventPlatformLabel(platform)}${platform === 'both' ? ' (합산)' : ''}</p>
      <p>시작일: ${formatDate(startDate)}</p>
      <p>${number(total)} / ${number(target)}콜</p>
      ${progress(rate)}
    `;
  }

  function eventDriverStats(driver) {
    const item = eventItemFor(driver);
    const platform = BremStorage.events.getDriverEventPlatform(driver);
    if (!item) {
      return {
        status: 'unset',
        item: null,
        platform,
        total: 0,
        target: 0,
        rate: 0,
        startDate: ''
      };
    }

    const startDate = driver.longEventStartDate || '';
    const target = Number(item.targetCount || 0);
    if (!startDate) {
      return {
        status: 'no-start',
        item,
        platform,
        total: 0,
        target,
        rate: 0,
        startDate: ''
      };
    }

    const total = BremStorage.events.eventCallsForDriver(driver);
    const rate = target ? Math.round((total / target) * 100) : 0;
    return {
      status: rate >= 100 ? 'achieved' : 'in-progress',
      item,
      platform,
      total,
      target,
      rate,
      startDate
    };
  }

  function missionStatusBadge(status) {
    if (status === 'achieved') return '<span class="badge success">달성 완료</span>';
    if (status === 'in-progress') return '<span class="badge warning">진행 중</span>';
    if (status === 'no-start') return '<span class="badge left">시작일 필요</span>';
    return '<span class="badge left">미설정</span>';
  }

  function missionResultsFilterState() {
    return {
      itemId: $('#missionResultItemFilter')?.value || '',
      status: $('#missionResultStatusFilter')?.value || ''
    };
  }

  function missionResultsDrivers(options = {}) {
    const filters = missionResultsFilterState();
    const query = options.includeSearch === false ? '' : state.missionResultsSearchQuery.trim();
    return drivers().filter(driver => {
      if (query && !matchesDriverSearch(driver, query)) return false;
      const stats = eventDriverStats(driver);
      if (filters.itemId && stats.item?.id !== filters.itemId) return false;
      if (filters.status && stats.status !== filters.status) return false;
      return true;
    });
  }

  function updateMissionResultsSearchStatus(visibleCount, totalCount) {
    const result = $('#missionResultsSearchResult');
    const clearBtn = $('#missionResultsSearchClear');
    const query = state.missionResultsSearchQuery.trim();

    if (clearBtn) clearBtn.hidden = !query;
    if (!result) return;

    if (!query) {
      result.textContent = totalCount
        ? `전체 기사 ${totalCount}명 · 아래 표 스크롤`
        : '등록된 기사가 없습니다.';
      return;
    }

    result.textContent = visibleCount
      ? `"${query}" 검색 결과 ${visibleCount}명`
      : `"${query}" 검색 결과 없음`;
  }

  function renderMissionResultsChartRow(label, achieved, total, tone = '') {
    const percent = total ? Math.round((achieved / total) * 100) : 0;
    return `
      <div class="mission-chart-row">
        <span class="mission-chart-label">${escapeHtml(label)}</span>
        <div class="mission-chart-track ${tone}">
          <span style="width:${percent}%"></span>
        </div>
        <span class="mission-chart-value">${number(achieved)} / ${number(total)}명</span>
      </div>
    `;
  }

  function renderMissionResults() {
    const visibleDrivers = filteredDrivers();
    const statsList = visibleDrivers.map(driver => ({
      driver,
      stats: eventDriverStats(driver)
    }));

    const activeCount = statsList.filter(entry => entry.stats.item && entry.stats.startDate).length;
    const achievedCount = statsList.filter(entry => entry.stats.status === 'achieved').length;
    const progressCount = statsList.filter(entry => entry.stats.status === 'in-progress').length;
    const unsetCount = statsList.filter(entry => entry.stats.status === 'unset' || entry.stats.status === 'no-start').length;

    $('#missionResultStatActive').textContent = `${activeCount}명`;
    $('#missionResultStatAchieved').textContent = `${achievedCount}명`;
    $('#missionResultStatProgress').textContent = `${progressCount}명`;
    $('#missionResultStatUnset').textContent = `${unsetCount}명`;

    const catalog = eventCatalog();
    const itemFilter = $('#missionResultItemFilter');
    if (itemFilter) {
      const current = itemFilter.value;
      itemFilter.innerHTML = [
        '<option value="">전체</option>',
        ...catalog.map(item => `<option value="${item.id}">${escapeHtml(item.name)}</option>`)
      ].join('');
      if (current && catalog.some(item => item.id === current)) {
        itemFilter.value = current;
      }
    }

    const itemChart = $('#missionResultsItemChart');
    if (itemChart) {
      if (!catalog.length) {
        itemChart.innerHTML = '<div class="empty">등록된 장기근속이벤트 아이템이 없습니다.</div>';
      } else {
        itemChart.innerHTML = catalog.map(item => {
          const assigned = statsList.filter(entry => entry.stats.item?.id === item.id);
          const achieved = assigned.filter(entry => entry.stats.status === 'achieved').length;
          return renderMissionResultsChartRow(item.name, achieved, assigned.length, 'mission-chart-track--gold');
        }).join('');
      }
    }

    const rateBuckets = [
      { label: '100% 달성', min: 100, max: Infinity, tone: 'mission-chart-track--success' },
      { label: '80% 이상', min: 80, max: 99, tone: 'mission-chart-track--gold' },
      { label: '50% 이상', min: 50, max: 79, tone: 'mission-chart-track--warning' },
      { label: '50% 미만', min: 1, max: 49, tone: 'mission-chart-track--muted' },
      { label: '미집계', min: -1, max: 0, tone: 'mission-chart-track--muted' }
    ];

    const activeStats = statsList.filter(entry => entry.stats.status === 'achieved' || entry.stats.status === 'in-progress');
    const rateChart = $('#missionResultsRateChart');
    if (rateChart) {
      if (!activeStats.length) {
        rateChart.innerHTML = '<div class="empty">집계 중인 기사가 없습니다. 이벤트 아이템과 시작일을 설정하세요.</div>';
      } else {
        rateChart.innerHTML = rateBuckets.map(bucket => {
          const count = bucket.min === -1
            ? statsList.filter(entry => entry.stats.status === 'no-start' || entry.stats.status === 'unset').length
            : activeStats.filter(entry => entry.stats.rate >= bucket.min && entry.stats.rate <= bucket.max).length;
          return renderMissionResultsChartRow(bucket.label, count, visibleDrivers.length, bucket.tone);
        }).join('');
      }
    }

    const emptyMessage = state.missionResultsSearchQuery.trim()
      ? '검색 결과에 해당하는 기사가 없습니다.'
      : '기사등록 프로그램에서 기사를 먼저 등록하세요.';

    const missionResultEntries = Sort
      ? Sort.sortItems(
        missionResultsDrivers().map(driver => ({ driver, stats: eventDriverStats(driver) })),
        state.missionResultsSort,
        missionResultsSortSchema
      )
      : missionResultsDrivers().map(driver => ({ driver, stats: eventDriverStats(driver) }));

    $('#missionResultRows').innerHTML = missionResultEntries.map(({ driver, stats }) => `
        <tr>
          <td>${escapeHtml(driver.name)}</td>
          <td>${escapeHtml(driver.phone)}</td>
          <td>${escapeHtml(stats.item ? stats.item.name : '미설정')}</td>
          <td>${longEventPlatformLabel(stats.platform)}</td>
          <td>${stats.startDate ? formatDate(stats.startDate) : '-'}</td>
          <td><strong>${number(stats.total)}</strong></td>
          <td>${stats.target ? number(stats.target) : '-'}</td>
          <td>${stats.target ? progress(stats.rate) : '-'}</td>
          <td>${missionStatusBadge(stats.status)}</td>
        </tr>
      `).join('') || emptyRow(9, emptyMessage);
    updateMissionResultsSearchStatus(
      missionResultEntries.length,
      missionResultsDrivers({ includeSearch: false }).length
    );
    Sort?.markScope(document.querySelector('[data-sort-table="mission-results"]'), state.missionResultsSort);
  }

  function money(value) {
    return `${Number(value || 0).toLocaleString('ko-KR')}원`;
  }

  function number(value) {
    return Number(value || 0).toLocaleString('ko-KR');
  }

  function escapeHtml(value) {
    return String(value || '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function showToast(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.remove('show'), 2200);
  }

  function isAdminLoggedIn() {
    return BremStorage.auth.isAdminLoggedIn();
  }

  function showAdminDataLoading(loading) {
    const app = $('#adminApp');
    const banner = document.getElementById('bremDataLoading');
    const section = document.getElementById(state.currentSection);
    // 사이드바·탑바는 그대로 두고, 배너+현재 화면만 로딩 표시한다.
    app?.classList.remove('is-data-loading');
    document.querySelectorAll('.is-section-loading').forEach(el => el.classList.remove('is-section-loading'));
    if (loading) {
      window.BremLoadingUI?.show(banner || section || app, '데이터 불러오는 중...');
      app?.classList.remove('is-data-loading');
      section?.classList.add('is-section-loading');
    } else {
      window.BremLoadingUI?.forceHide?.(banner || section || app);
      app?.classList.remove('is-data-loading');
    }
  }

  // [오류 처리] 정산 설정 데이터 로딩 실패 시, 0원 표 대신 명확한 오류+재시도 배너를 띄운다.
  function showSectionDataLoadError(sectionId, result) {
    const section = document.getElementById(sectionId)
      || document.getElementById(state.currentSection);
    const message = result?.message
      || '정산 데이터를 불러오지 못했습니다. 네트워크 확인 후 재시도해 주세요.';
    if (window.BremLoadingUI?.showStatus) {
      window.BremLoadingUI.showStatus(section, {
        type: 'error',
        message,
        action: {
          label: '재시도',
          onClick: () => { void showSection(sectionId, { force: true }); }
        }
      });
    } else {
      showToast(message);
    }
  }

  function showSectionLoadingSkeleton(sectionId) {
    if (BremStorage.isSectionCacheReady?.(sectionId)) return;
    if (sectionId === 'dashboard') {
      $('#statDrivers').textContent = '…';
      $('#statWeekCallsCoupang').textContent = '…';
      $('#statWeekCallsBaemin').textContent = '…';
      $('#statWeekCallsTotal').textContent = '…';
      $('#statMonthCalls').textContent = '…';
      if ($('#statEmptyLease')) $('#statEmptyLease').textContent = '…';
      $('#dashboardRows').innerHTML = emptyRow(8, '데이터 불러오는 중…');
      $('#dashboardNotices').innerHTML = '<p class="empty-state">공지 불러오는 중…</p>';
    }
  }

  function showAdminLoginPageOnly() {
    $('#adminLoginPage').classList.remove('app-hidden');
    $('#adminApp').classList.add('app-hidden');
  }

  function consumeLogoutNotice() {
    const notice = window.BremSessionSecurity?.consumeLogoutNotice?.() || '';
    if (notice) showToast(notice);
    try {
      const accessError = sessionStorage.getItem('brem_driver_program_access_error');
      if (accessError) {
        sessionStorage.removeItem('brem_driver_program_access_error');
        showToast(accessError);
      }
    } catch {
      /* ignore */
    }
  }

  async function logoutAdmin(options = {}) {
    const { idle = false, reload = !idle, message = '' } = options;
    window.BremSessionSecurity?.stop();

    if (BremStorage.getSupabaseConfig?.().mode === 'production') {
      await BremStorage.auth.signOutSupabase('admin');
    } else {
      BremStorage.auth.clearAdminSession();
      BremStorage.auth.clearSessionAuth?.('admin');
    }

    if (reload) {
      location.reload();
      return;
    }

    showAdminLoginPageOnly();
    window.BremLoginPrefs?.restoreIdAfterLogout?.('admin', {
      idInput: $('#adminName'),
      rememberCheckbox: $('#adminRememberId'),
      passwordInput: $('#adminPassword')
    });
    if (idle) {
      showToast(message || window.BremSessionSecurity?.IDLE_MESSAGE || '로그아웃되었습니다.');
    }
  }

  function startAdminSessionSecurity() {
    // 관리자: 유휴 자동 로그아웃 없음 — 명시적 로그아웃까지 유지
    window.BremSessionSecurity?.stop?.();
    // 이미 로그인 중이면 localStorage로 승격
    window.BremLoginPrefs?.setKeepLoggedIn?.('admin', true);
  }

  function enforceAdminRouteAccess() {
    if (BremStorage.auth.isAdminLoggedIn()) return true;
    showAdminLoginPageOnly();
    return false;
  }

  function showAdminAppShell() {
    $('#adminLoginPage').classList.add('app-hidden');
    $('#adminApp').classList.remove('app-hidden');
    showSection('dashboard', { skipRender: true });
    showSectionLoadingSkeleton('dashboard');
    showAdminDataLoading(true);
    renderRiderPublishStatus();
  }

  function applyLocalReadOnlyBanner() {
    const banner = $('#adminLocalReadOnlyBanner');
    if (!banner) return;
    const config = BremStorage.getSupabaseConfig?.() || {};
    const show = config.mode === 'development'
      && (config.devSupabase === true || config.writeBlocked === true || config.backend === 'local');
    banner.classList.toggle('app-hidden', !show);
  }

  function showAdminApp(options = {}) {
    if (!options.shellReady && !enforceAdminRouteAccess()) return;
    if (options.shellReady && !enforceAdminRouteAccess()) {
      showAdminLoginPageOnly();
      return;
    }

    if (!options.shellReady) {
      $('#adminLoginPage').classList.add('app-hidden');
      $('#adminApp').classList.remove('app-hidden');
    }

    if (options.endLoginTimer) {
      console.timeEnd('adminLogin');
    }

    renderDbConnectionStatus();
    applyLocalReadOnlyBanner();
    initDefaults();
    bindEvents();
    applyAdminMenuPermissions();
    const allowedMenus = getCurrentAdminMenus();
    const initialSection = allowedMenus.includes(state.currentSection)
      ? state.currentSection
      : (allowedMenus[0] || 'dashboard');

    showSection(initialSection, { skipRender: true });
    const initialCacheReady = BremStorage.isSectionCacheReady?.(initialSection);
    if (!options.shellReady && !initialCacheReady) {
      showSectionLoadingSkeleton(initialSection);
      showAdminDataLoading(true);
    }
    applySectionEditPermissions();
    window.BremBaeminDeliveryStatusAdmin?.ensureCrawlOperatorUi?.();

    startAdminSessionSecurity();
    window.BremSessionSecurity?.touchActivity?.();
    startInquiryWatch();
    startSettlementCollabWatch();

    const loadPromise = (async () => {
      const core = await (BremStorage.hydrateAdminDataInBackground?.() || Promise.resolve({ ok: true }));
      if (core?.ok === false) return core;
      return BremStorage.ensureSectionLoaded?.(initialSection) || { ok: true };
    })();

    Promise.resolve(loadPromise).then(result => {
      showAdminDataLoading(false);
      if (result && result.ok === false) {
        if (result.settingsLoadFailed) {
          showSectionDataLoadError(initialSection, result);
        } else {
          showToast(result.message || '데이터 연결에 실패했습니다.');
        }
        renderDbConnectionStatus();
        return;
      }
      renderDbConnectionStatus();
      // 각 메뉴 모듈은 파싱 시점이 아니라 진입 시점에 로드된다 → 첫 화면도 여기서 한 번 깨워준다.
      runSectionModuleRefresh(initialSection);
      renderActiveSection(initialSection);
      renderRiderPublishStatus();
      applySectionEditPermissions();
    }).catch(error => {
      showAdminDataLoading(false);
      console.error('[BREM] Admin data hydrate failed:', error);
      showToast(error.message || '데이터 연결에 실패했습니다.');
      renderDbConnectionStatus();
    });
  }

  function ensureAdminStorage() {
    const status = BremStorage.getStorageStatus?.() || {};
    if (status.backend === 'supabase' && status.supabaseHydrated) {
      return Promise.resolve({ ok: true });
    }
    return BremStorage.hydrateAdminDataInBackground?.() || BremStorage.ensureSupabaseHydrated?.();
  }

  function bindAuthEvents() {
    window.BremLoginPrefs?.applyLoginForm?.('admin', {
      idInput: $('#adminName'),
      rememberCheckbox: $('#adminRememberId'),
      keepCheckbox: $('#adminKeepLoggedIn')
    });

    const pwToggle = $('#adminPasswordToggle');
    const pwInput = $('#adminPassword');
    if (pwToggle && pwInput) {
      pwToggle.addEventListener('click', () => {
        const visible = pwInput.type === 'password';
        pwInput.type = visible ? 'text' : 'password';
        pwToggle.classList.toggle('is-visible', visible);
        pwToggle.setAttribute('aria-label', visible ? '비밀번호 숨기기' : '비밀번호 표시');
      });
    }

    $('#adminLoginForm').addEventListener('submit', async event => {
      event.preventDefault();
      const submitBtn = event.target.querySelector('.login-submit');
      const name = $('#adminName').value.trim();
      const password = $('#adminPassword').value;

      if (!name || !password) {
        showToast('아이디와 비밀번호를 입력하세요.');
        return;
      }

      const originalLabel = submitBtn?.textContent || '로그인';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = '서버 로그인 중…';
      }

      let adminLoginTimerActive = false;

      try {
        console.time('adminLogin');
        adminLoginTimerActive = true;

        if (window.BremSupabaseConfig?.load) {
          const configLoad = window.BremSupabaseConfig.load();
          const timeout = new Promise(resolve => setTimeout(() => resolve('bootstrap-timeout'), 1500));
          await Promise.race([configLoad, timeout]);
        }

        // 관리자: 로그인 전에 먼저 로그인 유지(localStorage)로 고정 — 토큰이 sessionStorage에만 쌓이지 않게
        window.BremLoginPrefs?.setKeepLoggedIn?.('admin', true);
        const keepBoxEarly = $('#adminKeepLoggedIn');
        if (keepBoxEarly) keepBoxEarly.checked = true;

        window.BremPerf?.time?.('admin.signInApi');
        const config = BremStorage.getSupabaseConfig?.() || {};
        const useLocalAdminLogin = !isProductionAdminLogin(config)
          && (config.backend === 'local' || !config.isConfigured);
        const result = await Promise.race([
          useLocalAdminLogin
            ? Promise.resolve(BremStorage.auth.verifyAdminLogin(name, password))
            : BremStorage.auth.signInAdmin(name, password),
          new Promise((_, reject) => setTimeout(
            () => reject(new Error('로그인 시간 초과입니다. 새로고침 후 다시 시도하세요.')),
            60000
          ))
        ]);
        window.BremPerf?.timeEnd?.('admin.signInApi');

        if (!result?.ok) {
          showToast(result?.message || '이름 또는 비밀번호가 올바르지 않습니다.');
          return;
        }

        if (useLocalAdminLogin) {
          BremStorage.auth.setAdminSession(result.account.id);
        } else {
          void BremStorage.initStorage?.({ backend: 'supabase', deferHydrate: true });
        }

        // 관리자: 항상 로그인 유지(localStorage) — 로그아웃 전까지 유지
        window.BremLoginPrefs?.setKeepLoggedIn?.('admin', true);
        const keepBox = $('#adminKeepLoggedIn');
        if (keepBox) keepBox.checked = true;

        window.BremLoginPrefs?.captureLoginPrefs?.('admin', {
          idInput: $('#adminName'),
          rememberCheckbox: $('#adminRememberId'),
          keepCheckbox: $('#adminKeepLoggedIn')
        });
        window.BremLoginPrefs?.migrateSessionToPersist?.('admin');

        showAdminAppShell();
        showAdminApp({ shellReady: true });
        console.timeEnd('adminLogin');
        adminLoginTimerActive = false;
        showToast('관리자 로그인 성공');
        window.BremSessionSecurity?.touchActivity?.();

        const returnPath = new URLSearchParams(window.location.search).get('return');
        if (returnPath && returnPath.startsWith('/') && !returnPath.startsWith('//')) {
          // 세션이 localStorage에 반영된 뒤에만 drivers로 이동
          let sessionReady = false;
          try {
            window.BremLoginPrefs?.migrateSessionToPersist?.('admin');
            const client = BremStorage.getSupabaseClient?.();
            if (client?.auth?.getSession) {
              const { data } = await client.auth.getSession();
              sessionReady = Boolean(data?.session?.access_token);
            }
            if (!sessionReady) {
              // 최대 2초 대기 후 재확인
              await new Promise(resolve => setTimeout(resolve, 500));
              const { data } = await client?.auth?.getSession?.() || {};
              sessionReady = Boolean(data?.session?.access_token);
            }
          } catch {
            sessionReady = false;
          }

          if (sessionReady) {
            window.location.replace(returnPath);
          } else {
            // 세션 미반영이면 자동 이동하지 않음 — 루프 방지
            history.replaceState({}, '', 'admin.html');
            showToast('로그인되었습니다. 좌측 메뉴에서 기사등록/기사목록을 다시 열어주세요.');
          }
        }
      } catch (error) {
        console.error('[BREM] Admin login failed:', error);
        BremStorage.auth.clearAdminSession?.();
        showToast(error.message || '로그인 중 오류가 발생했습니다.');
        renderDbConnectionStatus();
      } finally {
        if (adminLoginTimerActive) {
          console.timeEnd('adminLogin');
        }
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = originalLabel;
        }
      }
    });
  }

  function driverName(id) {
    const driver = getDriverByIdIndex().get(id);
    return driver ? driver.name : '삭제된 기사';
  }

  // 쿠팡ID(=이름+전화 뒷4자리) 계산. 기사에 등록된 coupangId 가 있으면 그것을 우선한다.
  function driverCoupangKey(id) {
    const driver = getDriverByIdIndex().get(id);
    if (!driver) return '';
    const explicit = String(driver.coupangId || driver.coupangLoginId || driver.loginId || '').trim();
    if (explicit) return explicit;
    const name = String(driver.name || '').replace(/\s/g, '');
    const last4 = String(driver.phone || '').replace(/[^0-9]/g, '').slice(-4);
    return name && last4 ? `${name}${last4}` : name;
  }

  function statusBadge(status) {
    const cls = status === '근무중' ? 'work' : status === '휴무' ? 'off' : 'left';
    return `<span class="badge ${cls}">${status}</span>`;
  }

  function platformBadges(driver) {
    const tags = [];
    if (driver?.platformCoupang !== false) {
      tags.push('<span class="platform-tag platform-tag--coupang">쿠팡</span>');
    }
    if (driver?.platformBaemin) {
      tags.push('<span class="platform-tag platform-tag--baemin">배민</span>');
    }
    return tags.length
      ? `<span class="platform-tags">${tags.join('')}</span>`
      : '<span class="platform-tag platform-tag--empty">-</span>';
  }

  function invalidateCallStatsIndex() {
    callStatsIndex = null;
    callStatsIndexKey = '';
  }

  function getCallStatsIndex() {
    const list = calls();
    const key = `${list.length}:${list[0]?.id || ''}:${list[list.length - 1]?.id || ''}`;
    if (callStatsIndex && callStatsIndexKey === key) return callStatsIndex;

    const driverWeekPlatform = new Map();
    const driverMonth = new Map();
    const weekPlatformTotal = new Map();

    for (const call of list) {
      const driverId = call.driverId;
      const date = call.date;
      if (!driverId || !date) continue;
      const count = Number(call.count || 0);
      const platform = normalizePlatform(call.platform);
      const month = date.slice(0, 7);

      const monthKey = `${driverId}|${month}`;
      driverMonth.set(monthKey, (driverMonth.get(monthKey) || 0) + count);

      const weekStart = weekStartKey(date);
      const weekDriverKey = `${driverId}|${weekStart}|${platform}`;
      driverWeekPlatform.set(weekDriverKey, (driverWeekPlatform.get(weekDriverKey) || 0) + count);

      const weekTotalKey = `${weekStart}|${platform}`;
      weekPlatformTotal.set(weekTotalKey, (weekPlatformTotal.get(weekTotalKey) || 0) + count);
    }

    callStatsIndex = { driverWeekPlatform, driverMonth, weekPlatformTotal };
    callStatsIndexKey = key;
    return callStatsIndex;
  }

  function monthCalls(driverId, month) {
    return getCallStatsIndex().driverMonth.get(`${driverId}|${month}`) || 0;
  }

  function currentWeekCalls(driverId) {
    return weekCalls(driverId, weekStartKey());
  }

  function targetFor(driverId, month) {
    return BremStorage.targets.getMonthlyCount(driverId, month);
  }

  function rateFor(driverId, month) {
    const target = targetFor(driverId, month);
    if (!target) return 0;
    return Math.round((monthCalls(driverId, month) / target) * 100);
  }

  function weeklyTargetFor(driverId, weekStart) {
    return BremStorage.weeklyTargets.getCount(driverId, weekStart);
  }

  function weekCalls(driverId, weekStart) {
    return weekCallsForDriverByPlatform(driverId, weekStart, 'coupang')
      + weekCallsForDriverByPlatform(driverId, weekStart, 'baemin');
  }

  function weeklyRateFor(driverId, weekStart) {
    const target = weeklyTargetFor(driverId, weekStart);
    if (!target) return 0;
    return Math.round((weekCalls(driverId, weekStart) / target) * 100);
  }

  function progress(rate) {
    const width = Math.min(rate, 100);
    return `<div class="progress"><div class="bar"><span style="width:${width}%"></span></div><strong>${rate}%</strong></div>`;
  }

  function emptyRow(colspan, text) {
    return `<tr><td colspan="${colspan}" class="empty">${text}</td></tr>`;
  }

  function driverEligibleForPlatform(driver, platform) {
    const p = normalizePlatform(platform);
    if (p === 'baemin') {
      return Boolean(driver?.platformBaemin) || Boolean(String(driver?.baeminId || '').trim());
    }
    if (driver?.platformCoupang === false) return false;
    return Boolean(String(driver?.name || '').trim()) && Boolean(normalizePhoneSearch(driver?.phone));
  }

  function getSelectPlatform(select) {
    if (!select?.id) return null;
    const match = select.id.match(/-(coupang|baemin)$/i);
    return match ? normalizePlatform(match[1]) : null;
  }

  function driversForSelect(select) {
    const platform = getSelectPlatform(select);
    let list = filteredDrivers();
    if (platform) {
      list = list.filter(driver => driverEligibleForPlatform(driver, platform));
    }
    return list;
  }

  function invalidateDriverSelectCache() {
    driverSelectOptionsCache.clear();
    $$('.call-driver, .rejection-driver, #targetDriver, #weeklyTargetDriver').forEach(select => {
      if (select) delete select.dataset.selectOptionsKey;
    });
  }

  function getDriverSelectOptionsCacheKey(platform) {
    return `${platform || 'all'}:${state.driverSearchQuery.trim()}:${drivers().length}`;
  }

  function fillDriverSelect(select) {
    if (!select) return;
    const current = select.value;
    const platform = getSelectPlatform(select);
    const cacheKey = getDriverSelectOptionsCacheKey(platform);

    let cached = driverSelectOptionsCache.get(cacheKey);
    if (!cached) {
      const list = driversForSelect(select);
      cached = {
        html: '<option value="">기사 선택</option>' + list
          .map(driver => `<option value="${driver.id}">${escapeHtml(driver.name)} · ${escapeHtml(driver.phone)}</option>`)
          .join(''),
        ids: new Set(list.map(driver => driver.id))
      };
      driverSelectOptionsCache.set(cacheKey, cached);
    }

    if (select.dataset.selectOptionsKey !== cacheKey) {
      select.innerHTML = cached.html;
      select.dataset.selectOptionsKey = cacheKey;
    }

    if (current && cached.ids.has(current)) {
      select.value = current;
    } else {
      select.value = '';
    }
  }

  function resetDriverFormSelects() {
    $$('.call-driver, .rejection-driver, #targetDriver, #weeklyTargetDriver').forEach(select => {
      if (select) select.value = '';
    });
  }

  function refreshSelects() {
    $$('.call-driver, .rejection-driver').forEach(fillDriverSelect);
    ['#targetDriver', '#weeklyTargetDriver'].forEach(selector => fillDriverSelect($(selector)));
  }

  function refreshSelectsForSection(sectionId) {
    const section = document.getElementById(sectionId);
    if (!section) {
      refreshSelects();
      return;
    }
    section.querySelectorAll('.call-driver, .rejection-driver').forEach(fillDriverSelect);
    if (sectionId === 'targets') {
      fillDriverSelect($('#targetDriver'));
      fillDriverSelect($('#weeklyTargetDriver'));
    }
  }

  function updateDriverSearchBarVisibility(sectionId) {
    const bar = $('#adminDriverSearchBar');
    if (!bar) return;
    const visible = DRIVER_SEARCH_SECTIONS.has(sectionId);
    bar.hidden = !visible;
    if (visible) updateDriverSearchStatus();
  }

  function weekCallsForDriverByPlatform(driverId, weekStart, platform) {
    const p = normalizePlatform(platform);
    return getCallStatsIndex().driverWeekPlatform.get(`${driverId}|${weekStart}|${p}`) || 0;
  }

  function weekCallsByPlatform(platform, weekStart) {
    const p = normalizePlatform(platform);
    return getCallStatsIndex().weekPlatformTotal.get(`${weekStart}|${p}`) || 0;
  }

  function rejectionSortValue(entry) {
    if (!entry) return -1;
    if (entry.stats?.unmeasured) return -0.5;
    const rate = Number(entry.rate);
    return Number.isNaN(rate) ? -1 : rate;
  }

  function dashboardRejectionCell(driver, weekStart, platform) {
    const p = normalizePlatform(platform);
    if (p === 'coupang' && driver.platformCoupang === false) return '-';
    if (p === 'baemin' && !driver.platformBaemin) return '-';
    const entry = BremStorage.rejections.getEntryForWeek(driver.id, weekStart, p);
    if (!entry) return '-';
    return formatPercent(entry.rate, entry);
  }

  function formatDistanceKm(meters) {
    const value = Math.max(0, Math.round(Number(meters) || 0));
    const km = value / 1000;
    return `${km.toLocaleString('ko-KR', { maximumFractionDigits: 1, minimumFractionDigits: value ? 1 : 0 })}km`;
  }

  function weekDeliveryDistanceMap(weekStart) {
    const end = weekEndKey(weekStart);
    const latest = new Map();
    (BremStorage.settlements?.getAll?.() || []).forEach(row => {
      if (normalizePlatform(row.platform) !== 'coupang') return;
      const day = String(row.period || '').slice(0, 10);
      if (!day || day < weekStart || day > end) return;
      const driverId = String(row.driverId || '');
      if (!driverId) return;
      const key = `${driverId}|${day}`;
      const appliedAt = String(row.appliedAt || '');
      const prev = latest.get(key);
      if (prev && appliedAt < prev.appliedAt) return;
      latest.set(key, {
        driverId,
        appliedAt,
        meters: Math.max(0, Math.round(Number(row.deliveryDistanceM) || 0))
      });
    });
    const totals = new Map();
    latest.forEach(row => {
      totals.set(row.driverId, (totals.get(row.driverId) || 0) + row.meters);
    });
    return totals;
  }

  function scheduleDashboardDistanceLoad(weekStart) {
    const end = weekEndKey(weekStart);
    const key = `${weekStart}|${end}`;
    if (dashboardDistanceLoadKey === key) return;
    if (typeof BremStorage.ensureSettlementsSinceDate !== 'function') return;
    dashboardDistanceLoadKey = key;
    void BremStorage.ensureSettlementsSinceDate(weekStart, { untilDate: end, merge: true }).then(result => {
      if (result?.cached) return;
      if (dashboardWeekStart() !== weekStart) {
        dashboardDistanceLoadKey = '';
        return;
      }
      renderDashboard();
    }).catch(() => {});
  }

  function renderDashboard() {
    window.BremPerf?.time?.('admin.renderDashboard');
    const distanceWeekStart = dashboardWeekStart();
    scheduleDashboardDistanceLoad(distanceWeekStart);
    void window.BremBaeminDeliveryStatusAdmin?.refreshDashboardBaeminLive?.();
    void window.BremCoupangStatusAdmin?.refreshDashboardCard?.();
    const month = dashboardMonth();
    const weekStart = dashboardWeekStart();
    const totalDrivers = drivers().length;
    const allDrivers = filteredDashboardDrivers();
    const distanceByDriver = weekDeliveryDistanceMap(weekStart);
    const driverStats = allDrivers.map(driver => {
      const coupangWeekCalls = weekCallsForDriverByPlatform(driver.id, weekStart, 'coupang');
      const baeminWeekCalls = weekCallsForDriverByPlatform(driver.id, weekStart, 'baemin');
      const totalWeekCalls = coupangWeekCalls + baeminWeekCalls;
      const coupangWeekDistance = distanceByDriver.get(driver.id) || 0;
      const monthlyCallCount = monthCalls(driver.id, month);
      const coupangRejectionEntry = BremStorage.rejections.getEntryForWeek(driver.id, weekStart, 'coupang');
      const baeminRejectionEntry = BremStorage.rejections.getEntryForWeek(driver.id, weekStart, 'baemin');
      return {
        driver,
        coupangWeekCalls,
        baeminWeekCalls,
        totalWeekCalls,
        coupangWeekDistance,
        monthlyCallCount,
        coupangRejectionEntry,
        baeminRejectionEntry,
        coupangRejectionSort: rejectionSortValue(coupangRejectionEntry),
        baeminRejectionSort: rejectionSortValue(baeminRejectionEntry)
      };
    });

    const sortedDriverStats = Sort
      ? Sort.sortItems(driverStats, state.dashboardSort, dashboardSortSchema)
      : driverStats;

    const rows = sortedDriverStats.map(({
      driver,
      coupangWeekCalls,
      baeminWeekCalls,
      totalWeekCalls,
      coupangWeekDistance,
      monthlyCallCount
    }) => {
      const eventSummary = eventProgressSummary(driver);
      return `
        <tr>
          <td class="dashboard-cell-name" title="${escapeHtml(driver.name)}">${escapeHtml(driver.name)}</td>
          <td class="dashboard-cell-phone">${escapeHtml(driver.phone)}</td>
          <td class="dashboard-cell-platform">${platformBadges(driver)}</td>
          <td class="dashboard-cell-num"><strong>${number(coupangWeekCalls)}</strong></td>
          <td class="dashboard-cell-num"><strong>${number(baeminWeekCalls)}</strong></td>
          <td class="dashboard-cell-num"><strong>${number(totalWeekCalls)}</strong></td>
          <td class="dashboard-cell-num">${formatDistanceKm(coupangWeekDistance)}</td>
          <td class="dashboard-cell-rate">${dashboardRejectionCell(driver, weekStart, 'coupang')}</td>
          <td class="dashboard-cell-rate">${dashboardRejectionCell(driver, weekStart, 'baemin')}</td>
          <td class="dashboard-cell-num"><strong>${number(monthlyCallCount)}</strong></td>
          <td class="dashboard-cell-event" title="${escapeHtml(eventSummary)}">${escapeHtml(eventSummary)}</td>
        </tr>
      `;
    }).join('');

    const totalWeekCallsCoupang = weekCallsByPlatform('coupang', weekStart);
    const totalWeekCallsBaemin = weekCallsByPlatform('baemin', weekStart);
    const totalWeekCalls = totalWeekCallsCoupang + totalWeekCallsBaemin;
    const totalMonthCalls = allDrivers.reduce((sum, driver) => sum + monthCalls(driver.id, month), 0);
    $('#statDrivers').textContent = `${allDrivers.length}명`;
    $('#statWeekCallsCoupang').textContent = `${number(totalWeekCallsCoupang)}콜`;
    $('#statWeekCallsBaemin').textContent = `${number(totalWeekCallsBaemin)}콜`;
    $('#statWeekCallsTotal').textContent = `${number(totalWeekCalls)}콜`;
    $('#statMonthCalls').textContent = `${number(totalMonthCalls)}콜`;
    if ($('#statEmptyLease') && BremStorage.leases?.getEmptyVehicles) {
      $('#statEmptyLease').textContent = `${BremStorage.leases.getEmptyVehicles().length}대`;
    }
    $('#dashboardWeekLabel').textContent = `주간 ${formatDate(weekStart)} ~ ${formatDate(weekEndKey(weekStart))} · 월간 ${month}`;
    const emptyMessage = state.dashboardSearchQuery.trim()
      ? '검색 결과에 해당하는 기사가 없습니다.'
      : '기사등록 프로그램에서 기사를 먼저 등록하세요.';
    $('#dashboardRows').innerHTML = rows || emptyRow(11, emptyMessage);
    updateDashboardSearchStatus(totalDrivers, allDrivers.length);
    const dashboardCountEl = $('#dashboardDriverCount');
    if (dashboardCountEl) {
      if (!allDrivers.length) {
        dashboardCountEl.hidden = true;
        dashboardCountEl.textContent = '';
      } else {
        dashboardCountEl.hidden = false;
        if (state.dashboardSearchQuery.trim()) {
          dashboardCountEl.textContent = `전체 ${totalDrivers}명 중 ${allDrivers.length}명 표시 · 스크롤하여 확인`;
        } else if (allDrivers.length === totalDrivers) {
          dashboardCountEl.textContent = `등록 기사 ${totalDrivers}명 전체 표시 · 스크롤하여 확인`;
        } else {
          dashboardCountEl.textContent = `등록 기사 ${totalDrivers}명 중 ${allDrivers.length}명 표시 · 스크롤하여 확인`;
        }
      }
    }
    $('#dashboardNotices').innerHTML = renderNoticeItems(notices(), false);
    Sort?.markScope(document.querySelector('[data-sort-table="dashboard"]'), state.dashboardSort);
    window.BremPerf?.timeEnd?.('admin.renderDashboard');
  }

  function platformCalls(platform) {
    const date = callFilterDate(platform);
    return calls()
      .filter(call => normalizePlatform(call.platform) === platform
        && String(call.date).slice(0, 10) === date
        && driverMatchesCallRecordsSearch(call.driverId, platform))
      .sort((a, b) => driverName(a.driverId).localeCompare(driverName(b.driverId), 'ko'));
  }

  function pruneSelectedCallIds() {
    const validIds = new Set(calls().map(call => call.id));
    selectedCallIds.forEach(id => {
      if (!validIds.has(id)) selectedCallIds.delete(id);
    });
  }

  function updateCallSelectionUi(platform) {
    const visibleCalls = platformCalls(platform);
    const visibleIds = visibleCalls.map(call => call.id);
    const selectedVisible = visibleIds.filter(id => selectedCallIds.has(id));
    const count = selectedVisible.length;
    const bulkBtn = $(`#bulkDeleteCalls-${platform}`);
    const selectAll = $(`#selectAllCalls-${platform}`);

    if (bulkBtn) {
      bulkBtn.disabled = count === 0;
      bulkBtn.textContent = count > 0 ? `선택 삭제 (${count})` : '선택 삭제';
    }

    if (selectAll) {
      selectAll.checked = visibleIds.length > 0 && selectedVisible.length === visibleIds.length;
      selectAll.indeterminate = selectedVisible.length > 0 && selectedVisible.length < visibleIds.length;
    }
  }

  function deleteSelectedCalls(platform) {
    const ids = platformCalls(platform).filter(call => selectedCallIds.has(call.id)).map(call => call.id);
    if (!ids.length) {
      showToast('삭제할 콜수 기록을 선택해주세요.');
      return;
    }
    if (!window.confirm(`선택한 ${ids.length}건을 삭제하시겠습니까?`)) return;

    void (async () => {
      try {
        await BremStorage.ensureSectionLoaded('calls');
        await BremStorage.calls.removeByIdsAsync(ids);
        ids.forEach(id => selectedCallIds.delete(id));
        showToast(`${ids.length}건 삭제되었습니다.`);
        renderAll();
      } catch (error) {
        console.error('[BREM] call bulk delete failed:', error);
        showToast(error.message || '콜수 삭제 저장에 실패했습니다.');
        renderAll();
      }
    })();
  }

  function renderCallEditLogs() {
    PLATFORMS.forEach(platform => {
      const date = callFilterDate(platform);
      const dateLabel = formatDate(date);
      const rowsEl = $(`#callEditLogRows-${platform}`);
      const summaryEl = $(`#callEditLogSummary-${platform}`);
      if (!rowsEl) return;

      const logs = callEditLogsForPlatform(platform);
      const displayLogs = logs.slice(0, CALL_RECORDS_VISIBLE_LIMIT);
      const hiddenCount = Math.max(0, logs.length - displayLogs.length);
      const emptyMessage = callRecordsSearch(platform)
        ? '검색 결과에 해당하는 수정 기록이 없습니다.'
        : `${dateLabel} 수정 기록이 없습니다.`;

      rowsEl.innerHTML = displayLogs.map(entry => `
        <tr class="call-edit-log-row">
          <td>${escapeHtml(formatDateTime(entry.editedAt))}</td>
          <td>${formatDate(entry.date)}</td>
          <td>${escapeHtml(driverName(entry.driverId))}</td>
          <td>${escapeHtml(formatCallEditChange(entry))}</td>
          <td>${escapeHtml(entry.editedBy || '-')}</td>
        </tr>
      `).join('') || emptyRow(5, emptyMessage);

      if (summaryEl) {
        if (!logs.length) {
          summaryEl.textContent = '';
        } else {
          summaryEl.textContent = hiddenCount > 0
            ? `${dateLabel} · 총 ${number(logs.length)}건 · 표시 ${number(displayLogs.length)}건 (스크롤)`
            : `${dateLabel} · 총 ${number(logs.length)}건`;
        }
      }
    });
  }

  function summarizeCallRecords(platformCallList, dateLabel) {
    if (!platformCallList.length) return '';
    const totalCalls = platformCallList.reduce((sum, call) => sum + Number(call.count || 0), 0);
    const driverCount = new Set(platformCallList.map(call => call.driverId)).size;
    return `${dateLabel} · ${number(driverCount)}명 · 총 ${number(totalCalls)}콜 · ${number(platformCallList.length)}건`;
  }

  function renderCalls() {
    pruneSelectedCallIds();
    PLATFORMS.forEach(platform => {
      const date = callFilterDate(platform);
      const p = normalizePlatform(platform);
      const dateLabel = formatDate(date);
      const emptyMessage = callRecordsSearch(p)
        ? '검색 결과에 해당하는 콜수 기록이 없습니다.'
        : `${dateLabel} ${platformLabel(platform)} 콜수 기록이 없습니다.`;
      const rowsEl = $(`#callRows-${platform}`);
      const summaryEl = $(`#callRowsSummary-${platform}`);
      if (!rowsEl) return;

      const platformCallList = platformCalls(platform);
      const displayLimit = CALL_RECORDS_VISIBLE_LIMIT;
      const displayCalls = platformCallList.slice(0, displayLimit);
      const hiddenCount = Math.max(0, platformCallList.length - displayCalls.length);

      rowsEl.innerHTML = displayCalls.map(call => `
        <tr${selectedCallIds.has(call.id) ? ' class="row-selected"' : ''}>
          <td class="col-select">
            <input type="checkbox" class="call-select-check" data-select-call="${call.id}" aria-label="선택"${selectedCallIds.has(call.id) ? ' checked' : ''}>
          </td>
          <td>${formatDate(call.date)}</td>
          <td>${escapeHtml(driverName(call.driverId))}</td>
          <td>${number(call.count)}</td>
          <td><button type="button" class="small-btn danger-btn" data-delete-call="${call.id}">삭제</button></td>
        </tr>
      `).join('') || emptyRow(5, emptyMessage);

      if (summaryEl) {
        if (!platformCallList.length) {
          summaryEl.textContent = `${dateLabel} · 기록 없음`;
        } else {
          const baseSummary = summarizeCallRecords(platformCallList, dateLabel);
          summaryEl.textContent = hiddenCount > 0
            ? `${baseSummary} · 표시 ${number(displayCalls.length)}건 (스크롤)`
            : baseSummary;
        }
      }

      updateCallSelectionUi(platform);
    });
    renderCallEditLogs();
  }

  function platformRejections(platform, options = {}) {
    const p = normalizePlatform(platform);
    const weekFilter = state.rejectionHistoryWeekByPlatform[p];
    const driverById = options.driverById instanceof Map ? options.driverById : null;
    const matchingIds = Object.prototype.hasOwnProperty.call(options, 'matchingIds')
      ? options.matchingIds
      : matchingDriverIdsForRejectionSearch(p, driverById);

    // 검색어가 있는데 매칭 기사가 없으면 전체 거절율 목록을 돌 필요 없음
    if (matchingIds && matchingIds.size === 0) return [];

    return rejections()
      .filter(entry => {
        if (normalizePlatform(entry.platform) !== p) return false;
        if (weekFilter && entry.weekStart !== weekFilter) return false;
        if (matchingIds && !matchingIds.has(entry.driverId)) return false;
        return true;
      })
      .sort((a, b) => b.weekStart.localeCompare(a.weekStart));
  }

  function pruneSelectedRejectionIds() {
    const validIds = new Set(rejections().map(entry => entry.id));
    selectedRejectionIds.forEach(id => {
      if (!validIds.has(id)) selectedRejectionIds.delete(id);
    });
  }

  function updateRejectionSelectionUi(platform, options = {}) {
    const p = normalizePlatform(platform);
    const filtered = Array.isArray(options.filteredList)
      ? options.filteredList
      : platformRejections(p, options);
    const visibleIds = Array.isArray(options.visibleIds)
      ? options.visibleIds
      : filtered.slice(0, REJECTION_HISTORY_VISIBLE_LIMIT).map(entry => entry.id);
    const selectedVisible = visibleIds.filter(id => selectedRejectionIds.has(id));
    const count = selectedVisible.length;
    const bulkBtn = $(`#bulkDeleteRejections-${p}`);
    const selectAll = $(`#selectAllRejections-${p}`);
    const deleteAllBtn = $(`#deleteAllRejections-${p}`);

    if (bulkBtn) {
      bulkBtn.disabled = count === 0;
      bulkBtn.textContent = count > 0 ? `선택 삭제 (${count})` : '선택 삭제';
    }

    if (deleteAllBtn) {
      deleteAllBtn.disabled = filtered.length === 0;
    }

    if (selectAll) {
      selectAll.checked = visibleIds.length > 0 && selectedVisible.length === visibleIds.length;
      selectAll.indeterminate = selectedVisible.length > 0 && selectedVisible.length < visibleIds.length;
    }
  }

  function deleteSelectedRejections(platform) {
    const ids = platformRejections(platform)
      .filter(entry => selectedRejectionIds.has(entry.id))
      .map(entry => entry.id);
    if (!ids.length) {
      showToast('삭제할 기록을 선택해주세요.');
      return;
    }
    if (!window.confirm(`선택한 ${ids.length}건의 ${platformRateLabel(platform)} 기록을 삭제하시겠습니까?`)) return;

    ids.forEach(id => selectedRejectionIds.delete(id));
    void BremStorage.rejections.removeByIdsAsync(ids).then(() => {
      showToast(`${ids.length}건 삭제되었습니다.`);
      renderAll();
    }).catch(error => {
      console.error('[BREM] rejection bulk delete failed:', error);
      showToast(error.message || '삭제 저장에 실패했습니다.');
      renderAll();
    });
  }

  function deleteAllRejections(platform) {
    const entries = platformRejections(platform);
    if (!entries.length) {
      showToast('삭제할 기록이 없습니다.');
      return;
    }
    const label = `${platformLabel(platform)} ${platformRateLabel(platform)}`;
    if (!window.confirm(`표시된 ${label} 기록 ${entries.length}건을 전체 삭제하시겠습니까?\n\n되돌릴 수 없습니다.`)) return;

    entries.forEach(entry => selectedRejectionIds.delete(entry.id));
    void BremStorage.rejections.removeByIdsAsync(entries.map(entry => entry.id)).then(() => {
      showToast(`${entries.length}건 전체 삭제되었습니다.`);
      renderAll();
    }).catch(error => {
      console.error('[BREM] rejection delete all failed:', error);
      showToast(error.message || '삭제 저장에 실패했습니다.');
      renderAll();
    });
  }

  let riderPublishStatusRequest = 0;

  function renderRiderPublishStatus() {
    const statusEl = $('#riderAppPublishStatus');
    const publishBtns = document.querySelectorAll('[data-rider-app-publish]');
    const requestId = ++riderPublishStatusRequest;

    void (async () => {
      const serverStatus = await BremStorage.riderViewPublish?.fetchStatusFromServer?.().catch(() => null);
      if (requestId !== riderPublishStatusRequest) return;

      const pending = serverStatus?.ok
        ? {
          pendingCalls: serverStatus.pendingCalls || 0,
          pendingRejections: serverStatus.pendingRejections || 0,
          pendingTotal: serverStatus.pendingTotal || 0
        }
        : BremStorage.riderViewPublish?.countPending?.() || {};
      const meta = BremStorage.riderViewPublish?.getMeta?.() || {};
      const publishedAt = (serverStatus?.ok && serverStatus.publishedAt)
        ? serverStatus.publishedAt
        : meta.publishedAt;
      const publishedLabel = window.BremDriverUtils?.formatRiderPublishDateTime?.(publishedAt)
        || (publishedAt ? formatDateTime(publishedAt) : '');

      publishBtns.forEach(btn => {
        btn.title = pending.pendingTotal > 0
          ? `미반영 ${pending.pendingTotal}건 · 콜수 ${pending.pendingCalls} · 거절율 ${pending.pendingRejections}`
          : '장기근속 설정 포함 전체 스냅샷 반영 (월·주간 목표는 실시간 연동)';
      });

      if (!statusEl) return;

      const parts = [];
      if (pending.pendingCalls) parts.push(`콜수 ${number(pending.pendingCalls)}`);
      if (pending.pendingRejections) parts.push(`거절율 ${number(pending.pendingRejections)}`);
      const pendingLabel = parts.length ? parts.join(' · ') : '';

      if (publishedLabel && pendingLabel) {
        statusEl.textContent = `마지막 반영 ${publishedLabel} · 미반영 ${pendingLabel}`;
      } else if (publishedLabel) {
        statusEl.textContent = `마지막 반영 ${publishedLabel}`;
      } else if (pendingLabel) {
        statusEl.textContent = `미반영 ${pendingLabel} · 「라이더 앱 반영」 클릭`;
      } else {
        statusEl.textContent = '검수 후 「라이더 앱 반영」으로 기사앱에 공개';
      }
    })();
  }

  function handleRiderAppPublish() {
    const pending = BremStorage.riderViewPublish?.countPending?.() || {};
    const pendingNote = pending.pendingTotal
      ? `\n\n미반영 ${pending.pendingTotal}건 (콜수 ${pending.pendingCalls} · 거절율 ${pending.pendingRejections})`
      : '\n\n월·주간 목표는 실시간 연동됩니다. 장기근속 설정도 함께 최신 스냅샷으로 반영됩니다.';
    if (!window.confirm(`콜수·거절율·장기근속 등 연동 데이터를 기사 전용 앱에 반영하시겠습니까? (월·주간 목표는 실시간 연동)${pendingNote}`)) return;

    void (async () => {
      const publishBtns = document.querySelectorAll('[data-rider-app-publish]');
      publishBtns.forEach(btn => { btn.disabled = true; });
      try {
        await Promise.all([
          BremStorage.ensureSectionLoaded?.('rejections'),
          BremStorage.ensureSectionLoaded?.('calls'),
          BremStorage.ensureSectionLoaded?.('targets')
        ]);
        await BremStorage.flushStorage?.();
        const result = await BremStorage.riderViewPublish.publishAllToRiderView();
        const label = window.BremDriverUtils?.formatRiderPublishDateTime?.(result.publishedAt) || formatDateTime(result.publishedAt);
        const detail = [
          result.callsPublished ? `콜수 ${result.callsPublished}` : '',
          result.rejectionsPublished ? `거절율 ${result.rejectionsPublished}` : '',
          result.targetsPublished ? `목표 ${result.targetsPublished}` : ''
        ].filter(Boolean).join(' · ');
        showToast(detail
          ? `기사앱 반영 완료 · ${detail} · ${label}`
          : `기사앱 반영 완료 · ${label}`);
        renderAll();
      } catch (error) {
        console.error('[BREM] rider app publish failed:', error);
        showToast(error.message || '기사앱 반영에 실패했습니다.');
      } finally {
        publishBtns.forEach(btn => { btn.disabled = false; });
        renderRiderPublishStatus();
      }
    })();
  }

  function renderRejectionHistoryRows(platform, shared = {}) {
    const p = normalizePlatform(platform);
    const rowsEl = $(`#rejectionRows-${p}`);
    if (!rowsEl) return;

    const driverById = shared.driverById instanceof Map ? shared.driverById : buildDriverByIdMap();
    const matchingIds = Object.prototype.hasOwnProperty.call(shared, 'matchingIds')
      ? shared.matchingIds
      : matchingDriverIdsForRejectionSearch(p, driverById);
    const platformList = platformRejections(p, { driverById, matchingIds });
    const displayList = platformList.slice(0, REJECTION_HISTORY_VISIBLE_LIMIT);
    const hiddenCount = Math.max(0, platformList.length - displayList.length);

    const emptyMessage = (rejectionHistorySearch(p) || state.driverSearchQuery.trim())
      ? `검색 결과에 해당하는 ${platformRateLabel(p)} 기록이 없습니다.`
      : state.rejectionHistoryWeekByPlatform[p]
        ? `${platformLabel(p)} 선택 주간 ${platformRateLabel(p)} 기록이 없습니다.`
        : `${platformLabel(p)} 주간 ${platformRateLabel(p)} 기록이 없습니다.`;

    rowsEl.innerHTML = displayList.map(entry => {
      const driver = driverById.get(entry.driverId);
      const name = driver ? driver.name : '삭제된 기사';
      return `
          <tr${selectedRejectionIds.has(entry.id) ? ' class="row-selected"' : ''}>
            <td class="col-select">
              <input type="checkbox" class="rejection-select-check" data-select-rejection="${entry.id}" aria-label="선택"${selectedRejectionIds.has(entry.id) ? ' checked' : ''}>
            </td>
            <td>${formatDate(entry.weekStart)} ~ ${formatDate(weekEndKey(entry.weekStart))}</td>
            <td>${escapeHtml(name)}</td>
            <td>${formatPercent(entry.rate, entry)}</td>
            <td><button type="button" class="small-btn danger-btn" data-delete-rejection="${entry.id}">삭제</button></td>
          </tr>
        `;
    }).join('') || emptyRow(5, emptyMessage);

    const summaryEl = $(`#rejectionHistorySummary-${p}`);
    if (summaryEl) {
      if (!platformList.length) {
        summaryEl.textContent = '기록 없음';
      } else {
        const weekLabel = state.rejectionHistoryWeekByPlatform[p]
          ? `${formatDate(state.rejectionHistoryWeekByPlatform[p])} ~ ${formatDate(weekEndKey(state.rejectionHistoryWeekByPlatform[p]))}`
          : '전체 주간';
        const base = `${weekLabel} · ${number(platformList.length)}건`;
        summaryEl.textContent = hiddenCount > 0
          ? `${base} · 표시 ${number(displayList.length)}건 (검색·주간으로 좁히세요)`
          : base;
      }
    }

    updateRejectionSelectionUi(p, {
      driverById,
      matchingIds,
      filteredList: platformList,
      visibleIds: displayList.map(entry => entry.id)
    });
  }

  function renderRejections() {
    renderRiderPublishStatus();
    pruneSelectedRejectionIds();
    const driverById = buildDriverByIdMap();
    PLATFORMS.forEach(platform => {
      updateRejectionWeekPreview(state.rejectionWeekByPlatform[platform] || weekStartKey(), platform);
      updateRejectionHistoryWeekPreview(platform);
      fillRejectionRateInput(platform);
      const matchingIds = matchingDriverIdsForRejectionSearch(platform, driverById);
      renderRejectionHistoryRows(platform, { driverById, matchingIds });
    });
  }

  function formatPercent(value, entry) {
    const unmeasured = entry?.stats?.unmeasured === true;
    if (unmeasured || value == null) return '미집계';
    const rate = Number(value);
    if (Number.isNaN(rate)) return '-';
    return `${rate % 1 === 0 ? rate : rate.toFixed(1)}%`;
  }

  function renderTargets() {
    updateAdminWeekTargetPreview(weekStartKey());
    updateTargetMonthLabel();
    const monthlyEmptyMessage = state.driverSearchQuery.trim()
      ? '검색 결과에 해당하는 월간 목표가 없습니다.'
      : '월간 목표 콜수를 입력하세요.';
    const weeklyEmptyMessage = state.driverSearchQuery.trim()
      ? '검색 결과에 해당하는 주간 목표가 없습니다.'
      : '주간 목표 콜수를 입력하세요.';

    $('#targetRows').innerHTML = targets()
      .filter(target => driverMatchesSearch(target.driverId))
      .sort((a, b) => b.month.localeCompare(a.month))
      .map(target => {
        const rate = rateFor(target.driverId, target.month);
        return `
          <tr>
            <td>${escapeHtml(driverName(target.driverId))}</td>
            <td>${formatMonthLabel(target.month)}</td>
            <td>${number(monthCalls(target.driverId, target.month))}</td>
            <td class="target-count-cell">
              <input
                type="number"
                class="inline-target-input"
                min="1"
                value="${target.count}"
                data-edit-monthly-target="${target.id}"
              >
            </td>
            <td>${progress(rate)}</td>
            <td class="target-action-cell">
              <button class="small-btn" type="button" data-save-monthly-target="${target.id}">저장</button>
              <button class="small-btn danger-btn" type="button" data-delete-target="${target.id}">삭제</button>
            </td>
          </tr>
        `;
      }).join('') || emptyRow(6, monthlyEmptyMessage);

    $('#weeklyTargetRows').innerHTML = weeklyTargets()
      .filter(target => driverMatchesSearch(target.driverId))
      .sort((a, b) => b.weekStart.localeCompare(a.weekStart))
      .map(target => {
        const rate = weeklyRateFor(target.driverId, target.weekStart);
        return `
          <tr>
            <td>${escapeHtml(driverName(target.driverId))}</td>
            <td class="target-week-cell">
              <button type="button" class="week-picker-trigger inline-week-picker-trigger" data-week-picker-trigger="${target.id}">
                <span data-week-picker-label="${target.id}">${formatDate(target.weekStart)}</span>
              </button>
              <input type="hidden" value="${target.weekStart}" data-edit-weekly-week="${target.id}">
              <span class="inline-week-range" data-week-range-for="${target.id}">
                ${formatDate(target.weekStart)} ~ ${formatDate(weekEndKey(target.weekStart))}
              </span>
            </td>
            <td>${number(weekCalls(target.driverId, target.weekStart))}</td>
            <td class="target-count-cell">
              <input
                type="number"
                class="inline-target-input"
                min="1"
                value="${target.count}"
                data-edit-weekly-target="${target.id}"
              >
            </td>
            <td>${progress(rate)}</td>
            <td class="target-action-cell">
              <button class="small-btn" type="button" data-save-weekly-target="${target.id}">저장</button>
              <button class="small-btn danger-btn" type="button" data-delete-weekly-target="${target.id}">삭제</button>
            </td>
          </tr>
        `;
      }).join('') || emptyRow(6, weeklyEmptyMessage);
  }

  function updateEventSettingsSearchStatus(visibleCount, totalCount) {
    const result = $('#eventSettingsSearchResult');
    const clearBtn = $('#eventSettingsSearchClear');
    const query = state.eventSettingsSearchQuery.trim();

    if (clearBtn) clearBtn.hidden = !query;
    if (!result) return;

    if (!query) {
      result.textContent = totalCount
        ? `전체 기사 ${totalCount}명 · 아래 목록 스크롤`
        : '등록된 기사가 없습니다.';
      return;
    }

    result.textContent = visibleCount
      ? `"${query}" 검색 결과 ${visibleCount}명`
      : `"${query}" 검색 결과 없음`;
  }

  function applyEventSettingsFilter() {
    const container = $('#eventSettings');
    if (!container) return;

    const query = state.eventSettingsSearchQuery.trim();
    const allDrivers = drivers();
    const driverMap = new Map(allDrivers.map(driver => [driver.id, driver]));
    let visibleCount = 0;

    container.querySelectorAll('.event-driver-row[data-driver-id]').forEach(row => {
      const driver = driverMap.get(row.dataset.driverId);
      const visible = Boolean(driver && matchesDriverSearch(driver, query));
      row.hidden = !visible;
      if (visible) visibleCount += 1;
    });

    const emptyEl = container.querySelector('.event-settings-empty');
    if (emptyEl) emptyEl.hidden = visibleCount > 0 || Boolean(query);

    let noResultEl = container.querySelector('.event-settings-no-results');
    if (query && allDrivers.length && visibleCount === 0) {
      if (!noResultEl) {
        noResultEl = document.createElement('div');
        noResultEl.className = 'empty event-settings-no-results';
        noResultEl.textContent = '검색 결과에 해당하는 기사가 없습니다.';
        container.appendChild(noResultEl);
      }
      noResultEl.hidden = false;
    } else if (noResultEl) {
      noResultEl.hidden = true;
    }

    updateEventSettingsSearchStatus(visibleCount, allDrivers.length);
  }

  function handleEventSettingsSearchChange() {
    if ($('#eventSettings')?.querySelector('.event-driver-row[data-driver-id]')) {
      applyEventSettingsFilter();
      return;
    }
    renderMissions();
  }

  const debouncedEventSettingsSearchChange = window.BremPerf?.debounce
    ? window.BremPerf.debounce(handleEventSettingsSearchChange, 120)
    : handleEventSettingsSearchChange;

  function renderMissions() {
    const catalog = eventCatalog();
    const allDrivers = drivers();
    const emptyMessage = '기사등록 프로그램에서 기사를 먼저 등록하세요.';

    $('#eventItemList').innerHTML = catalog.map(item => `
      <div class="mission-item">
        <h3>${escapeHtml(item.name)}</h3>
        <p>목표 갯수: ${number(item.targetCount)}개</p>
        <div class="notice-actions">
          <button class="small-btn danger-btn" data-delete-event-item="${item.id}">삭제</button>
        </div>
      </div>
    `).join('') || '<div class="empty">등록된 장기근속이벤트 아이템이 없습니다.</div>';

    const sortedDrivers = Sort
      ? Sort.sortItems(allDrivers, state.eventSettingsSort, eventSettingsSortSchema)
      : allDrivers;

    const sortHeader = Sort ? `
      <div class="event-settings-sort-header">
        ${Sort.header('기사', 'name', state.eventSettingsSort)}
        ${Sort.header('이벤트 아이템', 'item', state.eventSettingsSort)}
        ${Sort.header('집계 플랫폼', 'platform', state.eventSettingsSort)}
        ${Sort.header('시작일', 'startDate', state.eventSettingsSort)}
        <span class="event-settings-actions-col">저장</span>
      </div>
    ` : '';

    $('#eventSettings').innerHTML = allDrivers.length ? [
      sortHeader,
      ...sortedDrivers.map(driver => {
        const draft = getDriverEventDraft(driver);
        const isDirty = isEventSettingsDirty(driver.id);
        const itemId = draft.itemId || (eventItemFor(driver) || {}).id || driver.longEventItemId || driver.longEventItem || '';
        const platform = draft.platform || BremStorage.events.getDriverEventPlatform(driver);
        const startDate = draft.startDate || driver.longEventStartDate || '';
        return `
      <div class="event-driver-row${isDirty ? ' event-driver-row-dirty' : ''}" data-driver-id="${escapeHtml(driver.id)}">
        <strong>${escapeHtml(driver.name)} · ${escapeHtml(driver.phone)}</strong>
        <label>
          이벤트 아이템
          <select data-event-driver="${driver.id}">
            ${eventOptions(itemId)}
          </select>
        </label>
        <label>
          집계 플랫폼
          <select data-event-platform="${driver.id}" title="쿠팡 / 배민 / 쿠팡+배민(합산) 중 선택">
            ${eventPlatformOptions(platform)}
          </select>
        </label>
        <label class="event-start-date-field">
          <span>시작일</span>
          <button type="button" class="date-range-button" data-event-start-button="${driver.id}">
            ${eventStartButtonLabel(startDate)}
          </button>
          <input type="hidden" data-event-start="${driver.id}" value="${startDate || ''}">
        </label>
        <div class="event-driver-row-actions">
          <button type="button" class="small-btn primary-btn" data-save-event-settings="${escapeHtml(driver.id)}"${isDirty ? '' : ' disabled'}>저장</button>
        </div>
      </div>
    `;
      })
    ].join('') : `<div class="empty event-settings-empty">${emptyMessage}</div>`;

    applyEventSettingsFilter();
    Sort?.markScope(document.querySelector('[data-sort-table="event-settings"]'), state.eventSettingsSort);
    updateEventSettingsSaveAllUi();
  }

  function renderNoticeItems(items, withActions) {
    if (!items.length) return '<div class="empty">공지사항이 없습니다.</div>';
    return items
      .sort((a, b) => Number(b.popup) - Number(a.popup) || Number(b.pinned) - Number(a.pinned) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .map((notice, index) => {
        const open = index === 0;
        return `
        <article class="notice-item${notice.pinned ? ' is-pinned' : ''}${open ? ' is-open' : ''}">
          <button type="button" class="notice-item__toggle" aria-expanded="${open ? 'true' : 'false'}">
            <span class="notice-item__title">${notice.pinned ? '📌 ' : ''}${notice.popup ? '<span class="notice-badge notice-badge--popup">팝업</span>' : ''}${escapeHtml(notice.title)}</span>
            <time class="notice-item__date">${escapeHtml(formatDateTime(notice.createdAt || notice.updatedAt || ''))}</time>
          </button>
          <p class="notice-item__body"${open ? '' : ' hidden'}>${escapeHtml(notice.content)}</p>
          ${withActions ? `
            <div class="notice-actions"${open ? '' : ' hidden'}>
              <button class="small-btn" data-edit-notice="${notice.id}">수정</button>
              <button class="small-btn danger-btn" data-delete-notice="${notice.id}">삭제</button>
            </div>
          ` : ''}
        </article>`;
      }).join('');
  }

  function syncNoticeFormMode() {
    const submitBtn = $('#noticeSubmit');
    const resetBtn = $('#noticeResetBtn');
    const editing = Boolean(state.editingNoticeId);
    if (submitBtn) submitBtn.textContent = editing ? '수정 저장' : '공지 등록';
    if (resetBtn) resetBtn.hidden = !editing;
  }

  function resetNoticeForm() {
    state.editingNoticeId = '';
    $('#noticeForm')?.reset();
    syncNoticeFormMode();
  }

  function renderNotices() {
    const list = notices();
    $('#noticeRows').innerHTML = renderNoticeItems(list, true);
    const countEl = $('#noticeListCount');
    if (countEl) countEl.textContent = list.length ? `· ${list.length}건` : '';
  }

  function inquiryStatusLabel(inquiry) {
    return window.BremRiderInquiryApi?.statusLabel?.(inquiry) || '미확인';
  }

  function inquiryStatusClass(inquiry) {
    return window.BremRiderInquiryApi?.statusClass?.(inquiry) || 'inquiry-badge inquiry-badge--new';
  }

  async function renderRiderInquiries(preset) {
    const rowsEl = $('#riderInquiryRows');
    const summaryEl = $('#riderInquirySummary');
    if (!rowsEl) return;

    const list = rememberInquiries(preset || await loadRiderInquiries());
    const menu = inquiryListMenu || 'open';
    const visible = list.filter(item => (window.BremRiderInquiryApi?.inquiryMenu?.(item) || 'open') === menu);
    const key = `${menu}\n${inquiryListKey(list)}`;
    const newCount = list.filter(item => item.status === 'new').length;
    const counts = window.BremRiderInquiryApi?.menuCounts?.(list) || { open: 0, ack: 0, done: 0 };
    document.querySelectorAll('[data-inquiry-menu]').forEach(button => {
      const id = button.dataset.inquiryMenu;
      const label = id === 'ack' ? '답장확인' : id === 'done' ? '처리완료' : '미확인';
      button.textContent = `${label} ${counts[id] || 0}`;
      button.classList.toggle('active', id === menu);
    });

    const canBulk = menu === 'open' || menu === 'ack';
    if (summaryEl) {
      const menuLabel = menu === 'ack' ? '답장확인' : menu === 'done' ? '처리완료' : '미확인';
      summaryEl.textContent = canBulk
        ? `${menuLabel} ${visible.length}건 · 고른 뒤 처리완료할 수 있습니다.`
        : `${menuLabel} ${visible.length}건 · 클릭하면 상세를 봅니다.`;
    }

    if (rowsEl.dataset.inquiryKey === key && rowsEl.childElementCount) return;
    rowsEl.dataset.inquiryKey = key;

    if (!visible.length) {
      rowsEl.innerHTML = '<p class="empty-state">이 메뉴에 문의가 없습니다.</p>';
      return;
    }

    if (canBulk) {
      const visibleIds = new Set(visible.map(item => String(item.id)));
      inquirySelectedIds.forEach(id => {
        if (!visibleIds.has(id)) inquirySelectedIds.delete(id);
      });
    }
    const selectedCount = canBulk
      ? visible.filter(item => inquirySelectedIds.has(String(item.id))).length
      : 0;

    rowsEl.innerHTML = `
      ${canBulk ? `
        <div class="inquiry-bulk-bar">
          <label class="inquiry-bulk-check">
            <input type="checkbox" data-inquiry-select-all ${visible.length && selectedCount === visible.length ? 'checked' : ''}>
            <span>전체 선택</span>
          </label>
          <button type="button" class="small-btn" data-inquiry-bulk-done ${selectedCount ? '' : 'disabled'}>선택 처리완료${selectedCount ? ` ${selectedCount}` : ''}</button>
        </div>
      ` : ''}
      ${visible.map(inquiry => `
      <article class="notice-item inquiry-item" data-open-inquiry="${escapeHtml(inquiry.id)}" role="button" tabindex="0">
        <div class="inquiry-item-row">
          ${canBulk ? `<label class="inquiry-select" data-inquiry-select><input type="checkbox" data-inquiry-check="${escapeHtml(inquiry.id)}" ${inquirySelectedIds.has(String(inquiry.id)) ? 'checked' : ''} aria-label="선택"></label>` : ''}
          <div class="inquiry-item-body">
            <div class="notice-item-head">
              <div>
                <span class="${inquiryStatusClass(inquiry)}">${escapeHtml(inquiryStatusLabel(inquiry))}</span>
                <strong>${escapeHtml(inquiry.name || '-')} · ${escapeHtml(inquiry.phone || '-')}</strong>
              </div>
              <span class="notice-date">${formatDateTime(inquiry.createdAt)}</span>
            </div>
            <p class="inquiry-meta">
              <span>지역: ${escapeHtml(inquiry.area || '-')}</span>
              <span>구분: ${escapeHtml(inquiry.inquiryType || '-')}</span>
              ${inquiry.source === 'payslip' ? '<span>주급명세서 첨부</span>' : ''}
            </p>
            <p class="notice-content">${escapeHtml(inquiry.message || '')}</p>
            ${window.BremRiderInquiryApi?.listExtraHtml?.(inquiry) || ''}
          </div>
        </div>
      </article>
    `).join('')}`;
    const allBox = rowsEl.querySelector('[data-inquiry-select-all]');
    if (allBox) allBox.indeterminate = selectedCount > 0 && selectedCount < visible.length;
  }

  function inquiryMoney(value) {
    return `${Number(value || 0).toLocaleString('ko-KR')}원`;
  }

  function renderInquiryPayslipCard(title, bucket = {}) {
    const payRows = [
      ['배달비', bucket.deliveryFee],
      ['추가지급(미션)', bucket.missionPay],
      ['기타지급', bucket.other],
      ['BREM프로모션', bucket.promo],
      ['지급합계', bucket.grossPay, 'total']
    ];
    const deductRows = [
      ['차감내역', bucket.deductionDetail],
      ['고용보험', bucket.employmentInsurance],
      ['산재보험', bucket.accidentInsurance],
      ['시간제보험', bucket.hourlyInsurance],
      ['원천세', bucket.withholdingTax],
      ['프로모션원천세', bucket.promotionWithholdingTax],
      ['콜수수료', bucket.callFee],
      ['일정산수수료', bucket.dailySettlementFee],
      ['선정산(처리완료)', bucket.prepaid],
      ['리스차감', bucket.leaseFee],
      ['대여차감', bucket.loanFee],
      ['공제합계', bucket.deductTotal, 'total']
    ];
    const line = ([label, amount, kind]) => (
      `<p class="${kind === 'total' ? 'is-total' : ''}"><span>${escapeHtml(label)}</span><strong>${inquiryMoney(amount)}</strong></p>`
    );
    return `
      <article class="inquiry-payslip-card">
        <h3>${escapeHtml(title)}</h3>
        <p class="inquiry-payslip-card__hint">지급 내역</p>
        ${payRows.map(line).join('')}
        <p class="inquiry-payslip-card__hint">공제 내역</p>
        ${deductRows.map(line).join('')}
        <p class="is-net"><span>총지급액</span><strong>${inquiryMoney(bucket.netPay)}</strong></p>
      </article>
    `;
  }

  let inquiryPresenceTimer = null;

  function bindInquiryReplyPresence() {
    const input = $('#adminInquiryReplyInput');
    const popup = $('#adminInquiryPopup');
    if (!input || !popup || input.dataset.presenceBound === '1') return;
    input.dataset.presenceBound = '1';
    const beat = () => {
      const inquiryId = popup.dataset.inquiryId || '';
      if (!inquiryId || document.activeElement !== input) return;
      const me = window.BremRiderInquiryApi?.currentAdmin?.() || { id: '', name: '관리자' };
      window.BremRiderInquiryApi?.updateInquiry(inquiryId, {
        replyingBy: me.name,
        replyingById: me.id
      }).catch(() => {});
    };
    input.addEventListener('focus', () => {
      beat();
      if (inquiryPresenceTimer) window.clearInterval(inquiryPresenceTimer);
      inquiryPresenceTimer = window.setInterval(beat, 12000);
    });
    input.addEventListener('blur', () => {
      if (inquiryPresenceTimer) {
        window.clearInterval(inquiryPresenceTimer);
        inquiryPresenceTimer = null;
      }
      const inquiryId = popup.dataset.inquiryId || '';
      window.setTimeout(() => {
        if (document.activeElement === input || !inquiryId) return;
        window.BremRiderInquiryApi?.updateInquiry(inquiryId, { replyingClear: true }).catch(() => {});
      }, 700);
    });
  }

  function showMotionPopup(popup) {
    if (!popup) return;
    const token = String(Date.now());
    popup.dataset.motionToken = token;
    popup.dataset.motionOpen = '1';
    popup.hidden = false;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (popup.dataset.motionToken === token) popup.classList.add('is-open');
      });
    });
  }

  function hideMotionPopup(popup) {
    if (!popup) return;
    const token = String(Date.now());
    popup.dataset.motionToken = token;
    popup.dataset.motionOpen = '0';
    popup.classList.remove('is-open');
    window.setTimeout(() => {
      if (popup.dataset.motionToken === token) popup.hidden = true;
    }, 180);
  }

  function closeAdminInquiryPopup() {
    const popup = $('#adminInquiryPopup');
    const inquiryId = popup?.dataset.inquiryId || '';
    if (inquiryPresenceTimer) {
      window.clearInterval(inquiryPresenceTimer);
      inquiryPresenceTimer = null;
    }
    if (inquiryId) {
      window.BremRiderInquiryApi?.updateInquiry(inquiryId, { replyingClear: true }).catch(() => {});
    }
    hideMotionPopup(popup);
  }

  function paintAdminInquiryPopup(inquiry, { keepDraft = false } = {}) {
    const popup = $('#adminInquiryPopup');
    if (!popup || !inquiry) return;
    const statusEl = $('#adminInquiryPopupStatus');
    const metaEl = $('#adminInquiryPopupMeta');
    const messageEl = $('#adminInquiryPopupMessage');
    const payslipEl = $('#adminInquiryPopupPayslip');
    const actionsEl = $('#adminInquiryPopupActions');
    if (statusEl) {
      statusEl.className = inquiryStatusClass(inquiry);
      statusEl.textContent = inquiryStatusLabel(inquiry);
    }
    if (metaEl) {
      metaEl.textContent = [
        `${inquiry.name || '-'} · ${inquiry.phone || '-'}`,
        `지역 ${inquiry.area || '-'}`,
        `구분 ${inquiry.inquiryType || '-'}`,
        formatDateTime(inquiry.createdAt)
      ].join(' · ');
    }
    if (messageEl) messageEl.textContent = inquiry.message || '';
    const snap = inquiry.payslipSnapshot;
    if (payslipEl) {
      const payslipKey = snap ? `${inquiry.id}:${snap.weekStart || ''}:${snap.weekEnd || ''}` : '';
      if (payslipEl.dataset.payslipKey !== payslipKey) {
        payslipEl.dataset.payslipKey = payslipKey;
        if (snap) {
          payslipEl.hidden = false;
          payslipEl.innerHTML = `
            <p class="inquiry-popup__payslip-head">${escapeHtml(snap.weekLabel || `${snap.weekStart || ''} ~ ${snap.weekEnd || ''}`)} · ${escapeHtml(snap.riderName || inquiry.name || '')}</p>
            <div class="inquiry-payslip-grid">
              ${renderInquiryPayslipCard('쿠팡 주급명세서', snap.coupang)}
              ${renderInquiryPayslipCard('배민 주급명세서', snap.baemin)}
            </div>
          `;
        } else {
          payslipEl.hidden = true;
          payslipEl.innerHTML = '';
        }
      }
    }
    const replyBox = $('#adminInquiryPopupReplyBox');
    if (replyBox) {
      replyBox.hidden = false;
      const replyInput = $('#adminInquiryReplyInput');
      const replyNote = $('#adminInquiryReplyNote');
      if (replyInput && !keepDraft) {
        const draft = String(replyInput.value || '').trim();
        const serverReply = String(inquiry.adminReply || '').trim();
        const ownDraft = document.activeElement === replyInput && draft && draft !== serverReply;
        if (!ownDraft && replyInput.value !== (inquiry.adminReply || '')) {
          replyInput.value = inquiry.adminReply || '';
        }
      }
      if (replyNote) replyNote.textContent = window.BremRiderInquiryApi?.replyNote?.(inquiry) || '';
    }
    popup.dataset.inquiryId = String(inquiry.id || '');
    if (actionsEl) {
      const actionKey = `${inquiry.id}:${inquiry.status}`;
      if (actionsEl.dataset.actionKey !== actionKey) {
        actionsEl.dataset.actionKey = actionKey;
        actionsEl.innerHTML = `
          ${inquiry.status !== 'read' ? `<button class="small-btn" data-mark-inquiry="${escapeHtml(inquiry.id)}" data-status="read">확인중</button>` : ''}
          ${inquiry.status !== 'done' ? `<button class="small-btn" data-reply-inquiry="${escapeHtml(inquiry.id)}">답장보내기</button>` : ''}
          ${inquiry.status !== 'done' ? `<button class="small-btn" data-mark-inquiry="${escapeHtml(inquiry.id)}" data-status="done">처리완료</button>` : ''}
          <button class="small-btn danger-btn" data-delete-inquiry="${escapeHtml(inquiry.id)}">삭제</button>
          <button class="small-btn" type="button" data-inquiry-popup-close>닫기</button>
        `;
      }
    }
    bindInquiryReplyPresence();
  }

  function openAdminInquiryPopup(inquiryId) {
    const popup = $('#adminInquiryPopup');
    if (!popup) return;
    const cached = inquiryListCache.find(item => String(item.id) === String(inquiryId))
      || riderInquiries().find(item => String(item.id) === String(inquiryId));
    popup.dataset.inquiryId = String(inquiryId || '');
    if (cached) {
      paintAdminInquiryPopup(cached);
    } else {
      const messageEl = $('#adminInquiryPopupMessage');
      if (messageEl) messageEl.textContent = '불러오는 중…';
    }
    showMotionPopup(popup);
    void loadRiderInquiries().then(list => {
      if (popup.dataset.motionOpen !== '1' || popup.dataset.inquiryId !== String(inquiryId)) return;
      const inquiry = list.find(item => String(item.id) === String(inquiryId));
      if (!inquiry) {
        if (!cached) {
          showToast('문의를 찾지 못했습니다.');
          hideMotionPopup(popup);
        }
        return;
      }
      const input = $('#adminInquiryReplyInput');
      paintAdminInquiryPopup(inquiry, { keepDraft: document.activeElement === input });
    }).catch(() => {
      if (!cached && popup.dataset.inquiryId === String(inquiryId)) {
        showToast('문의를 불러오지 못했습니다.');
        hideMotionPopup(popup);
      }
    });
  }

  function closeInquiryAlertPopup() {
    hideMotionPopup($('#adminInquiryAlertPopup'));
  }

  let lastAlertInquiryId = '';

  function showInquiryAlertPopup(items) {
    const popup = $('#adminInquiryAlertPopup');
    const body = $('#adminInquiryAlertBody');
    if (!popup || !body || !items.length) return;
    lastAlertInquiryId = String(items[0].id || '');
    body.innerHTML = items.slice(0, 5).map(item => (
      `<p><strong>${escapeHtml(item.name || '-')}</strong> · ${escapeHtml(item.inquiryType || '문의')}<br><span>${escapeHtml(String(item.message || '').slice(0, 80))}</span></p>`
    )).join('');
    showMotionPopup(popup);
  }

  let inquiryWatchTimer = null;
  let inquiryWatchBusy = false;

  function startInquiryWatch() {
    if (inquiryWatchTimer) return;
    void watchNewRiderInquiries({ announce: true });
    inquiryWatchTimer = window.setInterval(() => {
      void watchNewRiderInquiries({ announce: true });
    }, 10000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void watchNewRiderInquiries({ announce: false });
      }
    });
  }

  // [동시작업] 주정산서/프로모션 화면을 여러 명이 지역별로 나눠 작업할 때,
  // 새로고침 없이 서로의 저장이 보이도록 가벼운 revision 폴링으로 변경만 감지해 다시 그린다.
  let settlementWatchTimer = null;
  let settlementWatchBusy = false;
  let lastLocalSettlementWriteAt = 0;
  const settlementRevisions = {};
  document.addEventListener('brem-settlement-local-write', () => {
    lastLocalSettlementWriteAt = Date.now();
  });

  function settlementCollabKindFor(sectionId) {
    if (sectionId === 'weekly-settlement') return 'weekly-bro';
    if (sectionId === 'weekly-settlement-direct') return 'weekly-direct';
    if (sectionId === 'promotion-apply') return 'promotion';
    return null;
  }

  function refreshSettlementCollabSection(kind) {
    if (kind === 'weekly-bro') {
      if (typeof BremWeeklySettlementAdmin !== 'undefined') BremWeeklySettlementAdmin.refresh('bro');
    } else if (kind === 'weekly-direct') {
      if (typeof BremWeeklySettlementAdmin !== 'undefined') BremWeeklySettlementAdmin.refresh('direct');
    } else if (kind === 'promotion') {
      if (typeof BremPromotionApplyAdmin !== 'undefined') BremPromotionApplyAdmin.refresh();
    }
  }

  async function watchSettlementCollab({ announce = true } = {}) {
    if (settlementWatchBusy) return;
    if (document.visibilityState !== 'visible') return;
    const kind = settlementCollabKindFor(state.currentSection);
    if (!kind) return;
    settlementWatchBusy = true;
    try {
      const rev = await BremStorage.fetchSettlementCollabRevision?.(kind);
      if (rev == null) return; // supabase 아님/조회 실패 → 조용히 패스
      const prev = settlementRevisions[kind];
      settlementRevisions[kind] = rev;
      if (prev === undefined) return; // 첫 관측은 기준선만 잡는다 (불필요한 토스트 방지)
      if (prev === rev) return;       // 변경 없음 → 전체 목록을 받지 않는다 (egress 절감)
      await BremStorage.reloadSettlementCollabData?.(kind);
      // 재조회 동안 사용자가 다른 섹션으로 옮겼으면 다시 그리지 않는다.
      if (settlementCollabKindFor(state.currentSection) !== kind) return;
      refreshSettlementCollabSection(kind);
      // 내 저장으로 생긴 변경이면 조용히 반영만 하고 토스트는 띄우지 않는다.
      const selfRecent = Date.now() - lastLocalSettlementWriteAt < 25000;
      if (announce && !selfRecent) showToast('다른 사용자의 정산 변경이 반영됐습니다.');
    } catch {
      /* 폴링 실패는 무시 */
    } finally {
      settlementWatchBusy = false;
    }
  }

  function startSettlementCollabWatch() {
    if (settlementWatchTimer) return;
    void watchSettlementCollab({ announce: false });
    settlementWatchTimer = window.setInterval(() => {
      void watchSettlementCollab({ announce: true });
    }, 15000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void watchSettlementCollab({ announce: true });
      }
    });
  }

  function setSidebarNavBadge(section, count) {
    document.querySelectorAll(`.nav-btn[data-section="${section}"]`).forEach(btn => {
      if (btn.hasAttribute('data-baemin-menu-focus')) return;
      let badge = btn.querySelector('.nav-count-badge');
      if (count > 0) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'nav-count-badge';
          btn.appendChild(badge);
        }
        badge.textContent = count > 99 ? '99+' : String(count);
      } else if (badge) {
        badge.remove();
      }
    });
  }

  async function watchNewRiderInquiries({ announce = true } = {}) {
    if (inquiryWatchBusy) return;
    inquiryWatchBusy = true;
    try {
      const before = inquiryListCache.slice();
      const list = await loadRiderInquiries();
      const fresh = list.filter(item => item.status === 'new');
      setSidebarNavBadge('rider-inquiries', fresh.length);
      const unseen = window.BremRiderInquiryApi?.freshInquiryAlerts?.(list) || [];
      if (announce && unseen.length) showInquiryAlertPopup(unseen);
      const section = document.getElementById('rider-inquiries');
      const popup = $('#adminInquiryPopup');
      const screenOpen = section?.classList.contains('active') || (popup && !popup.hidden);
      if (screenOpen) {
        await renderRiderInquiries(list);
        const openId = popup && !popup.hidden ? popup.dataset.inquiryId : '';
        if (openId) {
          const current = list.find(item => String(item.id) === String(openId));
          if (current) paintAdminInquiryPopup(current, { keepDraft: false });
        }
        if (before.length) {
          const known = new Map(before.map(item => [String(item.id), item]));
          const me = window.BremRiderInquiryApi?.currentAdmin?.() || {};
          const arrived = list.filter(item => {
            if (!item.adminReply || known.get(String(item.id))?.adminReply) return false;
            if (me.id && item.adminReplyById && String(item.adminReplyById) === String(me.id)) return false;
            return true;
          });
          if (arrived.length) {
            showToast(arrived.length === 1
              ? '다른 관리자 답장이 반영됐습니다.'
              : `다른 관리자 답장 ${arrived.length}건이 반영됐습니다.`);
          }
        }
      }
    } catch {
      /* 목록 실패는 무시 */
    } finally {
      inquiryWatchBusy = false;
    }
    void window.BremAdminWorkRequests?.refreshBadge?.();
  }

  function isBaeminSettlementPlatform(platform) {
    return normalizePlatform(platform) === 'baemin';
  }

  function settlementAmountValue(record) {
    return Number(record.deliveryAmount ?? record.settlementAmount ?? 0);
  }

  function getSettlementPeriodFilter(platform) {
    const value = $(`#settlementPeriod-${normalizePlatform(platform)}`)?.value?.trim() || '';
    return value.slice(0, 10);
  }

  function latestSettlementActivityForPlatform(platform) {
    const p = normalizePlatform(platform);
    const latestLog = BremStorage.settlementUploadLogs.getFiltered({ kind: 'daily', platform: p })[0];
    const latestLogPeriod = String(latestLog?.period || '').slice(0, 10);
    if (latestLogPeriod) {
      return {
        period: latestLogPeriod,
        weekStart: String(latestLog.weekStart || weekStartKey(latestLogPeriod)).slice(0, 10)
      };
    }

    const latestSettlement = settlements()
      .filter(record => normalizePlatform(record.platform) === p)
      .map(record => String(record.period || '').slice(0, 10))
      .filter(Boolean)
      .sort((a, b) => b.localeCompare(a))[0] || '';

    return {
      period: latestSettlement,
      weekStart: latestSettlement ? weekStartKey(latestSettlement) : ''
    };
  }

  function ensureSettlementHistoryDay(platform) {
    const p = normalizePlatform(platform);
    if (!state.settlementHistoryDayByPlatform[p]) {
      const uploadPeriod = getSettlementPeriodFilter(p);
      const latest = latestSettlementActivityForPlatform(p);
      state.settlementHistoryDayByPlatform[p] = uploadPeriod || latest.period || today();
    }
    const input = $(`#settlementHistoryDay-${p}`);
    if (input && !input.value) input.value = state.settlementHistoryDayByPlatform[p];
    if (input) refreshCallDateLabel(input.id);
    return state.settlementHistoryDayByPlatform[p];
  }

  function getSettlementHistoryDayFilter(platform) {
    return ensureSettlementHistoryDay(normalizePlatform(platform));
  }

  function setSettlementHistoryDay(platform, dayValue) {
    const p = normalizePlatform(platform);
    const dayKey = String(dayValue || '').slice(0, 10);
    state.settlementHistoryDayByPlatform[p] = dayKey;
    const input = $(`#settlementHistoryDay-${p}`);
    if (input) {
      input.value = dayKey;
      refreshCallDateLabel(input.id);
    }
    return dayKey;
  }

  // 적용주는 수요일만 골라야 해서 date input 대신 수요일 달력 버튼을 쓴다.
  // (예전 date input 은 아무 날짜나 들어가서 표시 범위와 값이 어긋났다)
  function syncSettlementWeekPicker(kind, platform, weekStart) {
    const p = normalizePlatform(platform);
    const suffix = kind === 'log' ? 'settlementLogWeek' : 'settlementUnmatchedWeek';
    const input = $(`#${suffix}-${p}`);
    if (input) input.value = weekStart || '';
    const button = $(`#${suffix}Btn-${p}`);
    if (button) {
      button.textContent = weekStart ? `${formatDate(weekStart)}(수)` : '수요일 선택';
    }
  }

  function setSettlementLogDay(platform, day) {
    const p = normalizePlatform(platform);
    const dayKey = String(day || '').slice(0, 10);
    if (!dayKey) return '';
    state.settlementLogDayByPlatform[p] = dayKey;
    const input = $(`#settlementLogDay-${p}`);
    if (input) {
      input.value = dayKey;
      refreshCallDateLabel(input.id);
    }
    return dayKey;
  }

  function setSettlementWeekFilters(platform, dateValue) {
    const p = normalizePlatform(platform);
    const raw = String(dateValue || '').slice(0, 10);
    const picked = weekStartKey(raw || weekStartKey());
    state.settlementUnmatchedWeekByPlatform[p] = picked;
    syncSettlementWeekPicker('unmatched', p, picked);
    if (raw) setSettlementLogDay(p, raw);
    return picked;
  }

  function handleSettlementWeekPicked(platform, value) {
    const p = normalizePlatform(platform);
    const picked = weekStartKey(value || weekStartKey());
    state.settlementUnmatchedWeekByPlatform[p] = picked;
    syncSettlementWeekPicker('unmatched', p, picked);
    renderSettlementUnmatched(p);
  }

  function ensureSettlementLogDay(platform) {
    const p = normalizePlatform(platform);
    if (!state.settlementLogDayByPlatform[p]) {
      const latest = latestSettlementActivityForPlatform(p);
      state.settlementLogDayByPlatform[p] = latest.period || today();
    }
    const input = $(`#settlementLogDay-${p}`);
    if (input && !input.value) input.value = state.settlementLogDayByPlatform[p];
    if (input) refreshCallDateLabel(input.id);
    return state.settlementLogDayByPlatform[p];
  }

  function updateSettlementLogDayLabel(platform, dayKey) {
    const p = normalizePlatform(platform);
    const label = $(`#settlementLogDayRange-${p}`);
    if (label) {
      label.textContent = dayKey ? `표시 정산일: ${formatDate(dayKey)}` : '';
    }
  }

  function settlementUploadLogStatusLabel(status) {
    switch (String(status || '')) {
      case 'applied':
        return '반영완료';
      case 'applied_gap':
        return '저장누락';
      case 'duplicate_skipped':
        return '중복스킵';
      case 'saved':
        return '저장완료';
      default:
        return '업로드';
    }
  }

  function settlementRecordLabel(record) {
    return String(record?.driverName || record?.name || record?.rawName || record?.driverId || '').trim();
  }

  function settlementRecordsRequiringSave(records) {
    return (Array.isArray(records) ? records : []).filter(record => {
      const driverId = String(record?.driverId || '').trim();
      if (!driverId) return false;
      const amount = Math.abs(Number(record.settlementAmount ?? record.deliveryAmount ?? 0));
      const orders = Number(record.orderCount || 0);
      return amount > 0 || orders > 0;
    });
  }

  // 줄이 없거나 금액이 다르면 누락으로 본다. 금액까지 봐야 덮어쓰기로 줄어든 경우가 잡힌다.
  function missingSettlementRecords(expected, savedRows) {
    const savedById = new Map((savedRows || []).map(row => [String(row.driver_id || ''), row]));
    return expected.filter(record => {
      const saved = savedById.get(String(record.driverId || ''));
      if (!saved) return true;
      return Math.round(Number(saved.settlement_amount || 0)) !== Math.round(settlementAmountValue(record));
    });
  }

  async function fetchDailySettlementSavedRows(period, platform) {
    const client = await BremStorage.ensureSupabaseClient?.();
    if (!client) throw new Error('Supabase 연결이 없습니다. 로그인 후 다시 시도하세요.');
    const day = String(period || '').slice(0, 10);
    const p = normalizePlatform(platform);
    const rows = [];
    let from = 0;
    while (true) {
      const { data, error } = await client.from('daily_settlements')
        .select('driver_id,settlement_amount,order_count')
        .eq('period', day)
        .eq('platform', p)
        .range(from, from + 999);
      if (error) throw new Error(error.message || '일정산 저장 조회에 실패했습니다.');
      if (!data?.length) break;
      rows.push(...data);
      if (data.length < 1000) break;
      from += 1000;
    }
    return rows;
  }

  function renderSettlementVerifyBadge(platform) {
    const p = normalizePlatform(platform);
    const el = $(`#settlementVerifyBadge-${p}`);
    if (!el) return;
    const report = state.settlementVerifyByPlatform?.[p];
    const dayKey = ensureSettlementLogDay(p);
    if (!report || report.period !== dayKey) {
      el.hidden = true;
      el.textContent = '';
      el.className = 'settlement-verify-badge';
      return;
    }
    el.hidden = false;
    if (!report.missing.length) {
      el.className = 'settlement-verify-badge is-ok';
      el.textContent = `저장 대조 일치 · 반영 ${report.expected.toLocaleString('ko-KR')}명 / 저장 ${report.saved.toLocaleString('ko-KR')}건`;
      return;
    }
    const names = report.missing.slice(0, 8).join(', ');
    const more = report.missing.length > 8 ? ` 외 ${report.missing.length - 8}명` : '';
    el.className = 'settlement-verify-badge is-gap';
    el.textContent = `저장 누락 ${report.missing.length}명 · ${names}${more}`;
  }

  async function reconcileSettlementDay(platform, options = {}) {
    const p = normalizePlatform(platform);
    const dayKey = String(options.period || ensureSettlementLogDay(p) || '').slice(0, 10);
    if (!dayKey) throw new Error('정산일을 선택하세요.');
    // 저장할 때와 같은 기준(파일마다 최근 반영, 같은 내용 파일은 한 번, 여러 파일은 합산)으로 기대값을 만든다.
    const shares = await BremStorage.settlements.otherDailyFileShares({ period: dayKey, platform: p });
    const expected = new Map();
    shares.forEach((share, driverId) => {
      if (!(Math.abs(share.settlementAmount) > 0 || share.orderCount > 0)) return;
      expected.set(driverId, { name: share.driverName || driverId, amount: share.settlementAmount });
    });
    const saved = await fetchDailySettlementSavedRows(dayKey, p);
    const savedById = new Map(saved.map(row => [String(row.driver_id || ''), row]));
    const missing = [];
    const missingDriverIds = new Set();
    expected.forEach((item, driverId) => {
      const row = savedById.get(driverId);
      if (!row) {
        missing.push(item.name);
        missingDriverIds.add(driverId);
      } else if (Math.round(Number(row.settlement_amount || 0)) !== Math.round(item.amount)) {
        missing.push(`${item.name}(금액 ${Math.round(Number(row.settlement_amount || 0)).toLocaleString('ko-KR')}≠${Math.round(item.amount).toLocaleString('ko-KR')})`);
        missingDriverIds.add(driverId);
      }
    });
    if (missingDriverIds.size) {
      const logs = BremStorage.settlementUploadLogs.getFiltered({ kind: 'daily', platform: p, period: dayKey })
        .filter(log => log.status === 'applied');
      logs.forEach(log => {
        const records = (Array.isArray(log.appliedRecords) && log.appliedRecords.length
          ? log.appliedRecords
          : log.matchedRecords) || [];
        const hit = records.some(record => missingDriverIds.has(String(record.driverId || '').trim()));
        if (!hit) return;
        BremStorage.settlementUploadLogs.update(log.id, {
          status: 'applied_gap',
          skipReason: `저장 누락 ${missing.length}명 (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? '…' : ''}) · 다시 반영해야 합니다`
        });
      });
    }
    const report = {
      period: dayKey,
      expected: expected.size,
      saved: saved.length,
      missing
    };
    state.settlementVerifyByPlatform[p] = report;
    renderSettlementVerifyBadge(p);
    return report;
  }

  function serializeSettlementLogRecords(records = []) {
    return (Array.isArray(records) ? records : []).map(record => ({
      driverId: record.driverId || '',
      driverName: record.driverName || '',
      riderId: record.riderId || '',
      rawName: record.rawName || '',
      name: record.name || '',
      orderCount: Number(record.orderCount ?? record.callCount ?? 0),
      hourlyInsurance: Math.abs(Number(record.hourlyInsurance || 0)),
      // 「재반영」이 이 기록으로 정산을 다시 쓰기 때문에 공제기준금액도 보관해야 한다.
      deductionBase: Math.abs(Number(record.deductionBase || 0)),
      deliveryAmount: settlementAmountValue(record),
      settlementAmount: settlementAmountValue(record),
      reason: record.reason || '',
      ...(record.deliveryDistanceM != null && record.deliveryDistanceM !== ''
        ? { deliveryDistanceM: Math.max(0, Math.round(Number(record.deliveryDistanceM) || 0)) }
        : {}),
      ...(record.outsideCallCount != null && record.outsideCallCount !== ''
        ? { outsideCallCount: Math.max(0, Math.round(Number(record.outsideCallCount) || 0)) }
        : {}),
      ...(record.shownOutsideCount != null && record.shownOutsideCount !== ''
        ? { shownOutsideCount: Math.max(0, Math.round(Number(record.shownOutsideCount) || 0)) }
        : {})
    }));
  }

  function stampShownOutsideCounts(records, summary) {
    const byName = summary?.byName;
    if (!summary?.ready || !byName || typeof byName.get !== 'function') return;
    (Array.isArray(records) ? records : []).forEach(record => {
      const key = previewOutsideLookupKey(record);
      if (!key) return;
      record.shownOutsideCount = Math.max(0, Math.round(Number(byName.get(key) || 0)));
    });
  }

  function savedSettlementForLogRecord(log, record) {
    const driverId = String(record?.driverId || '').trim();
    const period = String(log?.period || '').slice(0, 10);
    const platform = normalizePlatform(log?.platform);
    if (!driverId || !period) return null;
    const list = BremStorage.settlements?.getAll?.() || [];
    return list.find(item => (
      String(item.driverId || '') === driverId
      && String(item.period || '').slice(0, 10) === period
      && normalizePlatform(item.platform) === platform
    )) || null;
  }

  function logDetailOutsideText(record, saved) {
    if (record?.shownOutsideCount != null && record.shownOutsideCount !== '') {
      return Number(record.shownOutsideCount).toLocaleString('ko-KR');
    }
    if (record?.outsideCallCount != null && record.outsideCallCount !== '') {
      return Number(record.outsideCallCount).toLocaleString('ko-KR');
    }
    const savedCount = Number(saved?.outsideCallCount);
    if (Number.isFinite(savedCount) && savedCount > 0) {
      return savedCount.toLocaleString('ko-KR');
    }
    return '-';
  }

  function logDetailDistanceText(record, saved) {
    if (record?.deliveryDistanceM != null && record.deliveryDistanceM !== '') return settlementDistanceText(record);
    if (saved?.deliveryDistanceM != null && saved.deliveryDistanceM !== '') return settlementDistanceText(saved);
    return '-';
  }

  function recordDailySettlementUploadLog(platform, payload = {}) {
    const p = normalizePlatform(platform);
    const period = String(payload.period || '').slice(0, 10);
    const weekStart = period ? weekStartKey(period) : weekStartKey();
    const matchedRecords = serializeSettlementLogRecords(payload.matchedRecords || []);
    const unmatchedRecords = serializeSettlementLogRecords(payload.unmatchedRecords || []);
    const contentHash = payload.contentHash
      || (matchedRecords.length
        ? BremStorage.settlementUploadLogs.buildContentHash(p, period, matchedRecords)
        : '');
    const totalOrderCount = matchedRecords.reduce((sum, row) => sum + Number(row.orderCount || 0), 0);
    return BremStorage.settlementUploadLogs.add({
      kind: 'daily',
      platform: p,
      fileName: payload.fileName || '',
      period,
      weekStart,
      status: payload.status || 'uploaded',
      matchedCount: Number(payload.matchedCount ?? matchedRecords.length ?? 0),
      unmatchedCount: Number(payload.unmatchedCount ?? unmatchedRecords.length ?? 0),
      totalDeliveryAmount: Number(payload.totalDeliveryAmount || 0),
      totalOrderCount,
      contentHash,
      matchedRecords,
      unmatchedRecords,
      appliedRecords: serializeSettlementLogRecords(payload.appliedRecords || []),
      duplicateOfLogId: payload.duplicateOfLogId || '',
      skipReason: payload.skipReason || '',
      payrollDailyEligible: payload.payrollDailyEligible === true,
      callFeeUnit: payload.callFeeUnit,
      uploadedAt: payload.uploadedAt || new Date().toISOString(),
      appliedAt: payload.appliedAt || ''
    });
  }

  function formatSettlementCallFeeLogBadge(unit) {
    if (unit == null || unit === '') return '';
    const n = Math.max(0, Math.round(Number(unit) || 0));
    return `<span class="settlement-call-fee-log-badge">콜수수료 ${n.toLocaleString('ko-KR')}원/콜 반영</span>`;
  }

  function resolveDailyLogCallFeeUnit(log) {
    if (!log) return null;
    if (log.callFeeUnit != null && log.callFeeUnit !== '') {
      return Math.max(0, Math.round(Number(log.callFeeUnit) || 0));
    }
    if (log.status !== 'applied') return null;
    const p = normalizePlatform(log.platform);
    const period = String(log.period || '').slice(0, 10);
    const row = BremStorage.settlements?.getAll?.()?.find(item => (
      normalizePlatform(item.platform) === p
      && String(item.period || '').slice(0, 10) === period
      && item.callFeeUnit != null
      && item.callFeeUnit !== ''
    ));
    return row ? Math.max(0, Math.round(Number(row.callFeeUnit) || 0)) : null;
  }

  function hideSettlementUploadLogDetail() {
    state.settlementUploadLogDetailId = '';
    const card = $('#settlementUploadLogDetailCard');
    if (card) card.hidden = true;
  }

  function renderSettlementUploadLogDetail(logId) {
    const log = BremStorage.settlementUploadLogs.getById(logId);
    const card = $('#settlementUploadLogDetailCard');
    if (!card || !log || log.kind !== 'daily') {
      if (log?.kind === 'hourly_insurance') {
        renderBaeminHourlyInsuranceLogDetail(logId);
      }
      return;
    }

    state.settlementUploadLogDetailId = log.id;
    card.hidden = false;

    const p = normalizePlatform(log.platform);
    const appliedRecords = log.appliedRecords?.length ? log.appliedRecords : log.matchedRecords;
    const unmatchedRecords = log.unmatchedRecords || [];
    const callFeeUnit = resolveDailyLogCallFeeUnit(log);
    const appliedCallCount = (appliedRecords || []).reduce(
      (sum, record) => sum + Math.max(0, Number(record.orderCount || 0)),
      0
    );
    const totalHourlyInsurance = (appliedRecords || []).reduce(
      (sum, record) => sum + Math.abs(Number(record.hourlyInsurance || 0)),
      0
    );
    const totalCallFee = callFeeUnit == null ? null : appliedCallCount * callFeeUnit;
    const callFeeSummary = callFeeUnit == null
      ? '<strong>저장 단가 확인 불가</strong>'
      : (callFeeUnit === 0
        ? '<strong>차감 없음 (0원/콜)</strong>'
        : `<strong>${formatMoney(totalCallFee)} 차감</strong> (${number(callFeeUnit)}원/콜 × ${number(appliedCallCount)}콜)`);
    const duplicateNote = log.status === 'duplicate_skipped'
      ? `<p class="weekly-call-mismatch-banner">⚠ ${escapeHtml(log.skipReason || '동일 데이터 — 중복 반영을 건너뛰었습니다.')}</p>`
      : '';
    const gapNote = log.status === 'applied_gap'
      ? `<p class="weekly-call-mismatch-banner">⚠ ${escapeHtml(log.skipReason || '저장 누락 — 반영완료로 확정되지 않았습니다.')}</p>`
      : '';
    const duplicateRef = log.duplicateOfLogId
      ? `<p>중복 기준 기록 ID: <code>${escapeHtml(log.duplicateOfLogId)}</code></p>`
      : '';

    $('#settlementUploadLogDetailTitle').textContent = `${platformLabel(p)} 일정산 업로드 상세`;
    $('#settlementUploadLogDetailMeta').innerHTML = `
      <p>정산일: <strong>${escapeHtml(formatDate(log.period))}</strong></p>
      <p>파일명: <strong>${escapeHtml(log.fileName || '-')}</strong> ${formatSettlementCallFeeLogBadge(resolveDailyLogCallFeeUnit(log))}</p>
      <p>상태: <strong>${escapeHtml(settlementUploadLogStatusLabel(log.status))}</strong></p>
      <p>매칭 ${number(log.matchedCount)}명 · 미매칭 ${number(log.unmatchedCount || 0)}명 · 총 오더수 ${number(log.totalOrderCount || 0)} · 총 정산금액 ${formatMoney(log.totalDeliveryAmount || 0)}</p>
      <p>콜수수료 반영: ${callFeeSummary}</p>
      <p>매칭 시간제보험: <strong>${formatMoney(totalHourlyInsurance)}</strong></p>
      <p>업로드: ${escapeHtml(formatDateTime(log.uploadedAt))}${log.appliedAt ? ` · 반영: ${escapeHtml(formatDateTime(log.appliedAt))}` : ''}</p>
      ${duplicateNote}
      ${gapNote}
      ${duplicateRef}
    `;

    const headEl = $('#settlementUploadLogDetailHead');
    if (headEl) {
      headEl.innerHTML = isBaeminSettlementPlatform(p)
        ? `<tr>
            <th>배민 ID</th>
            <th>기사명</th>
            <th>콜수</th>
            <th>콜수수료 차감</th>
            <th>시간제보험</th>
            <th>배달수행금액</th>
          </tr>`
        : `<tr>
            <th>기사명</th>
            <th>엑셀 성함</th>
            <th>콜수</th>
            <th>권외</th>
            <th>배달거리</th>
            <th>콜수수료 차감</th>
            <th>시간제보험</th>
            <th>정산금액</th>
          </tr>`;
    }

    const appliedRows = (appliedRecords || []).map(record => {
      const saved = isBaeminSettlementPlatform(p) ? null : savedSettlementForLogRecord(log, record);
      if (isBaeminSettlementPlatform(p)) {
        return `
          <tr>
            <td>${escapeHtml(record.riderId || '-')}</td>
            <td><strong>${escapeHtml(record.driverName || record.name || '-')}</strong></td>
            <td>${number(record.orderCount)}</td>
            <td>${callFeeUnit == null ? '확인 불가' : (callFeeUnit === 0 ? '0원 (차감 없음)' : formatMoney(Number(record.orderCount || 0) * callFeeUnit))}</td>
            <td>${formatMoney(Math.abs(Number(record.hourlyInsurance || 0)))}</td>
            <td>${formatMoney(settlementAmountValue(record))}</td>
          </tr>
        `;
      }
      return `
        <tr>
          <td><strong>${escapeHtml(record.driverName || record.name || '-')}</strong></td>
          <td>${escapeHtml(record.rawName || record.name || '-')}</td>
          <td>${number(record.orderCount)}</td>
          <td>${logDetailOutsideText(record, saved)}</td>
          <td>${logDetailDistanceText(record, saved)}</td>
          <td>${callFeeUnit == null ? '확인 불가' : (callFeeUnit === 0 ? '0원 (차감 없음)' : formatMoney(Number(record.orderCount || 0) * callFeeUnit))}</td>
          <td>${formatMoney(Number(record.hourlyInsurance || 0))}</td>
          <td>${formatMoney(settlementAmountValue(record))}</td>
        </tr>
      `;
    }).join('');

    $('#settlementUploadLogDetailAppliedRows').innerHTML = appliedRows
      || `<tr><td colspan="${isBaeminSettlementPlatform(p) ? 6 : 8}" class="empty">적용/매칭 내역이 없습니다.</td></tr>`;

    const unmatchedBlock = $('#settlementUploadLogDetailUnmatchedBlock');
    const unmatchedRowsEl = $('#settlementUploadLogDetailUnmatchedRows');
    const unmatchedHeadEl = $('#settlementUploadLogDetailUnmatchedHead');
    if (unmatchedBlock && unmatchedRowsEl) {
      if (!unmatchedRecords.length) {
        unmatchedBlock.hidden = true;
        unmatchedRowsEl.innerHTML = '';
      } else {
        unmatchedBlock.hidden = false;
        if (unmatchedHeadEl) {
          unmatchedHeadEl.innerHTML = isBaeminSettlementPlatform(p)
            ? `<tr>
                <th>엑셀 성함</th>
                <th>추출 이름</th>
                <th>오더수</th>
                <th>정산금액</th>
              </tr>`
            : `<tr>
                <th>엑셀 성함</th>
                <th>추출 이름</th>
                <th>오더수</th>
                <th>권외</th>
                <th>배달거리</th>
                <th>시간제보험</th>
                <th>정산금액</th>
              </tr>`;
        }
        unmatchedRowsEl.innerHTML = unmatchedRecords.map(record => (
          isBaeminSettlementPlatform(p) ? `
          <tr>
            <td>${escapeHtml(record.rawName || record.name || '-')}</td>
            <td>${escapeHtml(record.name || '-')}</td>
            <td>${number(record.orderCount)}</td>
            <td>${formatMoney(settlementAmountValue(record))}</td>
          </tr>
        ` : `
          <tr>
            <td>${escapeHtml(record.rawName || record.name || '-')}</td>
            <td>${escapeHtml(record.name || '-')}</td>
            <td>${number(record.orderCount)}</td>
            <td>${logDetailOutsideText(record, null)}</td>
            <td>${logDetailDistanceText(record, null)}</td>
            <td>${formatMoney(Number(record.hourlyInsurance || 0))}</td>
            <td>${formatMoney(settlementAmountValue(record))}</td>
          </tr>
        `
        )).join('');
      }
    }

    card.scrollIntoView({ behavior: 'smooth', block: 'start' });

    const reapplyBtn = $('#settlementUploadLogDetailReapply');
    if (reapplyBtn) {
      const canReapply = canReapplySettlementUploadLog(log);
      reapplyBtn.hidden = !canReapply;
      reapplyBtn.disabled = !canReapply;
      reapplyBtn.dataset.reapplySettlementUploadLog = log.id;
    }
  }

  function renderSettlementUploadLogs(platform) {
    const p = normalizePlatform(platform);
    const dayKey = ensureSettlementLogDay(p);
    updateSettlementLogDayLabel(p, dayKey);
    const rowsEl = $(`#settlementUploadLogRows-${p}`);
    const summaryEl = $(`#settlementUploadLogSummary-${p}`);
    if (!rowsEl) return;

    const rows = BremStorage.settlementUploadLogs.getFiltered({
      kind: 'daily',
      platform: p,
      period: dayKey
    });

    const emptyMessage = `${formatDate(dayKey)} 정산일 ${platformLabel(p)} 일정산 업로드 기록이 없습니다. 다른 날은 상단 정산일을 바꾸세요.`;

    rowsEl.innerHTML = rows.map(item => {
      const payrollEligible = settlementUploadLogPayrollEligible(item);
      const statusLabel = settlementUploadLogStatusLabel(item.status);
      const statusHtml = item.status === 'applied_gap'
        ? `<strong class="settlement-verify-gap">${escapeHtml(statusLabel)}</strong>`
        : escapeHtml(statusLabel);
      return `
      <tr>
        <td>${formatDate(item.weekStart)} ~ ${formatDate(item.weekEnd)}</td>
        <td>${formatDate(item.period)}</td>
        <td>${escapeHtml(item.fileName || '-')} ${formatSettlementCallFeeLogBadge(resolveDailyLogCallFeeUnit(item))}</td>
        <td>${statusHtml}</td>
        <td><strong class="${payrollEligible ? 'text-success' : ''}">${payrollEligible ? '반영' : '미반영'}</strong></td>
        <td>${Number(item.matchedCount || 0).toLocaleString('ko-KR')}명</td>
        <td>${formatDate(String(item.uploadedAt || '').slice(0, 10))}</td>
        <td class="settlement-upload-log-actions">
          <button type="button" class="small-btn" data-settlement-upload-log-detail="${escapeHtml(item.id)}">상세</button>
          ${canReapplySettlementUploadLog(item)
            ? `<button type="button" class="small-btn ${payrollEligible ? '' : 'primary-btn'}" data-toggle-payroll-eligible="${escapeHtml(item.id)}" title="출금가능금액에 반영(포함)하거나 제외합니다.">${payrollEligible ? '급여 제외' : '급여 포함'}</button>`
            : ''}
          ${canReapplySettlementUploadLog(item)
            ? `<button type="button" class="small-btn" data-edit-settlement-call-fee="${escapeHtml(item.id)}">수수료 수정</button>`
            : ''}
          ${canReapplySettlementUploadLog(item)
            ? `<button type="button" class="small-btn primary-btn" data-reapply-settlement-upload-log="${escapeHtml(item.id)}">재반영</button>`
            : ''}
          <button type="button" class="small-btn danger-btn" data-delete-settlement-upload-log="${escapeHtml(item.id)}">기록 삭제</button>
        </td>
      </tr>`;
    }).join('') || `<tr><td colspan="8" class="empty">${emptyMessage}</td></tr>`;

    if (summaryEl) {
      summaryEl.textContent = rows.length ? `총 ${number(rows.length)}건` : '';
    }

    const clearWeekBtn = $(`#settlementUploadLogClearWeek-${p}`);
    if (clearWeekBtn) clearWeekBtn.disabled = !rows.length;

    const reapplyWeekBtn = $(`#settlementUploadLogReapplyWeek-${p}`);
    if (reapplyWeekBtn) {
      reapplyWeekBtn.disabled = !rows.some(canReapplySettlementUploadLog);
    }
    renderSettlementVerifyBadge(p);
  }

  function matchesSettlementPeriod(record, periodKey) {
    if (!periodKey) return true;
    return String(record.period || '').slice(0, 10) === periodKey;
  }

  function updateSettlementPeriodLabels(platform) {
    updateSettlementUnmatchedWeekLabel(normalizePlatform(platform));
  }

  function updateSettlementHistoryDayLabels(platform, dayKey) {
    const p = normalizePlatform(platform);
    const labelText = dayKey ? `· ${formatDate(dayKey)}` : '';
    const historyLabel = $(`#settlementHistoryPeriodLabel-${p}`);
    if (historyLabel) historyLabel.textContent = labelText;

    const historyClearBtn = $(`#settlementHistoryClearBtn-${p}`);
    if (historyClearBtn) historyClearBtn.disabled = !dayKey;
  }

  function ensureSettlementUnmatchedWeek(platform) {
    const p = normalizePlatform(platform);
    if (!state.settlementUnmatchedWeekByPlatform[p]) {
      state.settlementUnmatchedWeekByPlatform[p] = weekStartKey();
    }
    syncSettlementWeekPicker('unmatched', p, state.settlementUnmatchedWeekByPlatform[p]);
    return state.settlementUnmatchedWeekByPlatform[p];
  }

  function settlementUnmatchedSortName(record) {
    return String(record?.rawName || record?.name || '').trim();
  }

  function updateSettlementUnmatchedWeekLabel(platform, rows = null) {
    const p = normalizePlatform(platform);
    const weekStart = ensureSettlementUnmatchedWeek(p);
    const label = $(`#settlementUnmatchedWeekRange-${p}`);
    const periodLabel = $(`#settlementUnmatchedPeriodLabel-${p}`);
    if (label) {
      const summary = Array.isArray(rows) && rows.length
        ? ` · 미반영 ${rows.length}건 / 정산일 ${new Set(rows.map(row => String(row.period || '').slice(0, 10))).size}일치`
        : '';
      label.textContent = weekStart
        ? `표시 범위: ${formatDate(weekStart)}(수) ~ ${formatDate(weekEndKey(weekStart))}(화)${summary}`
        : '';
    }
    if (periodLabel) {
      periodLabel.textContent = weekStart ? `· ${formatDate(weekStart)} 주` : '';
    }
    const clearBtn = $(`#settlementUnmatchedClearBtn-${p}`);
    const retryBtn = $(`#settlementUnmatchedRetryBtn-${p}`);
    if (clearBtn) clearBtn.disabled = !weekStart;
    if (retryBtn) retryBtn.disabled = !weekStart;
  }

  function getSettlementUnmatchedWeekFilter(platform) {
    return ensureSettlementUnmatchedWeek(normalizePlatform(platform));
  }

  function settlementDistanceText(record) {
    if (record?.deliveryDistanceM == null || record.deliveryDistanceM === '') return '-';
    return formatDistanceKm(record.deliveryDistanceM);
  }

  function settlementRowCells(record, platform) {
    const orderCount = Number(record.orderCount ?? record.callCount ?? 0);
    const amount = settlementAmountValue(record);
    const hourlyInsurance = Math.abs(Number(record.hourlyInsurance || 0));

    if (isBaeminSettlementPlatform(platform)) {
      return `
        <td>${escapeHtml(record.riderId || '-')}</td>
        <td>${orderCount.toLocaleString('ko-KR')}</td>
        <td>${formatMoney(hourlyInsurance)}</td>
        <td>${formatMoney(amount)}</td>
      `;
    }

    const outside = record?.outsideCallCount != null && record.outsideCallCount !== ''
      ? Number(record.outsideCallCount).toLocaleString('ko-KR')
      : '-';
    return `
      <td>${orderCount.toLocaleString('ko-KR')}</td>
      <td>${outside}</td>
      <td>${settlementDistanceText(record)}</td>
      <td>${formatMoney(hourlyInsurance)}</td>
      <td>${formatMoney(amount)}</td>
    `;
  }

  function renderBaeminMatchedRow(record, callFeeUnit) {
    const callFee = callFeeUnit == null
      ? '설정 필요'
      : formatMoney(Number(record.orderCount || 0) * callFeeUnit);
    return `
      <tr>
        <td>${escapeHtml(record.riderId || '-')}</td>
        <td><strong>${escapeHtml(record.driverName)}</strong></td>
        <td>${Number(record.orderCount || 0).toLocaleString('ko-KR')}</td>
        <td>${callFee}</td>
        <td>${formatMoney(settlementAmountValue(record))}</td>
      </tr>
    `;
  }

  function renderBaeminUnmatchedRow(record) {
    return `
      <tr>
        <td>${escapeHtml(record.riderId || '-')}</td>
        <td>${escapeHtml(record.rawName || record.name)}</td>
        <td>${Number(record.orderCount || 0).toLocaleString('ko-KR')}</td>
        <td>${formatMoney(settlementAmountValue(record))}</td>
      </tr>
    `;
  }

  function previewOutsideLookupKey(record) {
    return String(record?.rawName || record?.name || record?.driverName || '')
      .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
      .replace(/\s+/g, '')
      .trim();
  }

  function previewOutsideCount(record, preview) {
    const byName = preview?.outsideByName;
    if (!byName || typeof byName.get !== 'function' || !preview?.outsideReady) return null;
    return Math.max(0, Math.round(Number(byName.get(previewOutsideLookupKey(record)) || 0)));
  }

  function previewOutsideCountText(record, preview) {
    const count = previewOutsideCount(record, preview);
    return count == null ? '-' : count.toLocaleString('ko-KR');
  }

  function previewOutsideTotal(preview) {
    if (!preview?.outsideReady || !preview.outsideByName || typeof preview.outsideByName.get !== 'function') return null;
    const rows = [...(preview.matched || []), ...(preview.unmatched || [])];
    return rows.reduce((sum, record) => sum + (previewOutsideCount(record, preview) || 0), 0);
  }

  function renderSettlementPreview(platform) {
    const p = normalizePlatform(platform);
    const previewCard = $(`#settlementPreviewCard-${p}`);
    const preview = state.settlementPreviewByPlatform[p];
    const isBaemin = isBaeminSettlementPlatform(p);

    if (!previewCard) return;

    if (!preview) {
      previewCard.hidden = true;
      return;
    }

    previewCard.hidden = false;
    const callFeeUnit = preview.callFeeUnit != null
      ? Math.max(0, Math.round(Number(preview.callFeeUnit) || 0))
      : readSettlementCallFeeUnit(p);
    const totalCallFee = callFeeUnit == null
      ? null
      : (preview.matched || []).reduce(
        (sum, row) => sum + Math.max(0, Number(row.orderCount || 0)) * callFeeUnit,
        0
      );
    const totalCallFeeEl = $(`#settlementTotalCallFee-${p}`);
    if (totalCallFeeEl) {
      totalCallFeeEl.textContent = totalCallFee == null ? '설정 필요' : formatMoney(totalCallFee);
    }
    const applyBtn = $(`#settlementApplyBtn-${p}`);
    if (applyBtn) {
      applyBtn.classList.toggle('needs-call-fee', callFeeUnit == null);
      applyBtn.title = callFeeUnit == null ? '콜수수료 단가를 먼저 설정하세요.' : '';
    }
    $(`#settlementPreviewPeriod-${p}`).textContent = preview.period
      ? formatDate(preview.period.length >= 10 ? preview.period.slice(0, 10) : preview.period)
      : '-';
    syncSettlementPayrollPreviewBadge(p);

    if (isBaemin) {
      $(`#settlementTotalDeliveries-${p}`).textContent = String(preview.totalDeliveries || 0);
      $(`#settlementTotalRiders-${p}`).textContent = String(preview.totalRiders || preview.totalRows || 0);
      $(`#settlementSuccessCount-${p}`).textContent = String(preview.matched.length);
      $(`#settlementFailedCount-${p}`).textContent = String(preview.unmatched.length);
      $(`#settlementTotalDeliveryAmount-${p}`).textContent = formatMoney(preview.totalDeliveryAmount || 0);

      $(`#settlementMatchedRows-${p}`).innerHTML = preview.matched
        .map(record => renderBaeminMatchedRow(record, callFeeUnit)).join('')
        || '<tr><td colspan="5" class="empty">매칭된 기사가 없습니다.</td></tr>';
    } else {
      $(`#settlementTotalCount-${p}`).textContent = String(preview.totalRows);
      $(`#settlementSuccessCount-${p}`).textContent = String(preview.matched.length);
      $(`#settlementFailedCount-${p}`).textContent = String(preview.unmatched.length);

      const outsideTotalEl = $(`#settlementOutsideCount-${p}`);
      if (outsideTotalEl) {
        const outsideTotal = previewOutsideTotal(preview);
        outsideTotalEl.textContent = outsideTotal == null ? '-' : outsideTotal.toLocaleString('ko-KR');
      }
      $(`#settlementMatchedRows-${p}`).innerHTML = preview.matched.map(record => `
        <tr>
          <td><strong>${escapeHtml(record.driverName)}</strong></td>
          <td>${Number(record.orderCount || 0).toLocaleString('ko-KR')}</td>
          <td>${previewOutsideCountText(record, preview)}</td>
          <td>${settlementDistanceText(record)}</td>
          <td>${callFeeUnit == null ? '설정 필요' : formatMoney(Number(record.orderCount || 0) * callFeeUnit)}</td>
          <td>${formatMoney(Number(record.hourlyInsurance || 0))}</td>
          <td>${formatMoney(settlementAmountValue(record))}</td>
        </tr>
      `).join('') || '<tr><td colspan="7" class="empty">매칭된 기사가 없습니다.</td></tr>';
    }

    const failedBlock = $(`#settlementFailedBlock-${p}`);
    if (preview.unmatched.length) {
      failedBlock.hidden = false;
      $(`#settlementFailedRows-${p}`).innerHTML = preview.unmatched.map(record => (
        isBaemin ? renderBaeminUnmatchedRow(record) : `
          <tr>
            <td>${escapeHtml(record.rawName)}</td>
            <td>${escapeHtml(record.name)}</td>
            <td>${Number(record.orderCount || 0).toLocaleString('ko-KR')}</td>
            <td>${previewOutsideCountText(record, preview)}</td>
            <td>${settlementDistanceText(record)}</td>
            <td>${formatMoney(Number(record.hourlyInsurance || 0))}</td>
            <td>${formatMoney(settlementAmountValue(record))}</td>
          </tr>
        `
      )).join('');
    } else {
      failedBlock.hidden = true;
      $(`#settlementFailedRows-${p}`).innerHTML = '';
    }
  }

  function renderSettlements() {
    PLATFORMS.forEach(platform => {
      const p = normalizePlatform(platform);
      const historyDay = getSettlementHistoryDayFilter(p);
      updateSettlementPeriodLabels(p);
      updateSettlementHistoryDayLabels(p, historyDay);

      const periodInput = $(`#settlementPeriod-${p}`);
      if (periodInput && !periodInput.value) {
        const latest = latestSettlementActivityForPlatform(p);
        if (latest.period) periodInput.value = latest.period;
      }

      const rows = settlements()
        .filter(record => normalizePlatform(record.platform) === p)
        .filter(record => matchesSettlementPeriod(record, historyDay))
        .filter(record => driverMatchesSettlementHistorySearch(record.driverId, p))
        .sort((a, b) => b.period.localeCompare(a.period) || b.appliedAt.localeCompare(a.appliedAt));

      const historyEl = $(`#settlementHistoryRows-${p}`);
      const summaryEl = $(`#settlementHistorySummary-${p}`);
      if (!historyEl) return;

      const emptyMessage = settlementHistorySearch(p)
        ? '검색 결과에 해당하는 정산 반영 내역이 없습니다.'
        : historyDay
          ? settlements().some(record => normalizePlatform(record.platform) === p)
            ? `${formatDate(historyDay)} ${platformLabel(p)} 반영 내역이 없습니다. 정산일을 변경해 보세요.`
            : `${formatDate(historyDay)} ${platformLabel(p)} 반영된 정산 내역이 없습니다.`
          : '정산일을 선택하세요.';

      historyEl.innerHTML = rows.map(record => {
        const coupangIdCell = p === 'coupang'
          ? (() => {
              const key = driverCoupangKey(record.driverId);
              return key
                ? `<td><span class="settlement-coupang-id">${escapeHtml(key)}</span></td>`
                : '<td><span class="settlement-coupang-id settlement-coupang-id--none">미등록</span></td>';
            })()
          : '';
        return `
        <tr>
          <td>${formatDate(record.period.length >= 10 ? record.period.slice(0, 10) : record.period)}</td>
          <td>${escapeHtml(driverName(record.driverId))}</td>
          ${coupangIdCell}
          ${settlementRowCells(record, p)}
          <td>${formatDate(record.appliedAt.slice(0, 10))}</td>
          <td>
            <button class="small-btn danger-btn" type="button" data-delete-settlement="${record.id}">삭제</button>
          </td>
        </tr>
      `;
      }).join('') || `<tr><td colspan="${p === 'coupang' ? 10 : 8}" class="empty">${emptyMessage}</td></tr>`;

      if (summaryEl) {
        summaryEl.textContent = rows.length
          ? `총 ${number(rows.length)}명 · ${formatDate(historyDay)}${settlementHistorySearch(p) ? ' · 이름 검색 적용' : ''}`
          : historyDay ? `${formatDate(historyDay)} 반영 내역 없음` : '';
      }

      renderSettlementPreview(p);
      renderSettlementUnmatched(p);
      renderSettlementUploadLogs(p);
      if (p === 'baemin') renderBaeminHourlyInsuranceUploadLogs();
    });
  }

  function renderPromotions() {
    if (typeof BremPromotionAdmin !== 'undefined') BremPromotionAdmin.refresh();
  }

  function renderSettlementUnmatched(platform) {
    const p = normalizePlatform(platform);
    const weekStart = getSettlementUnmatchedWeekFilter(p);
    // 미반영 내역은 업로드 폼의 정산일과 무관하게 선택한 주(수~화) 전체를 보여준다.
    // 같은 기사가 29일·30일에 각각 미매칭이면 두 행이 모두 떠야 매칭할 수 있다.
    const rows = settlementUnmatchedList()
      .filter(record => normalizePlatform(record.platform) === p)
      .filter(record => record.kind !== 'weekly')
      .filter(record => record.weekStart === weekStart)
      .sort((a, b) => String(a.period || '').localeCompare(String(b.period || ''))
        || settlementUnmatchedSortName(a).localeCompare(settlementUnmatchedSortName(b), 'ko-KR'));

    updateSettlementUnmatchedWeekLabel(p, rows);

    const rowsEl = $(`#settlementUnmatchedHistoryRows-${p}`);
    if (!rowsEl) return;

    const emptyMessage = weekStart
      ? `${formatDate(weekStart)} ~ ${formatDate(weekEndKey(weekStart))} ${platformLabel(p)} 미반영 기사 내역이 없습니다.`
      : `${platformLabel(p)} 미반영 기사 내역이 없습니다.`;

    rowsEl.innerHTML = rows.map(record => {
      if (isBaeminSettlementPlatform(p)) {
        return `
          <tr>
            <td>${formatDate(record.period)}</td>
            <td>${escapeHtml(record.riderId || '-')}</td>
            <td>${escapeHtml(record.rawName || record.name)}</td>
            <td>${Number(record.orderCount || 0).toLocaleString('ko-KR')}</td>
            <td>${formatMoney(settlementAmountValue(record))}</td>
            <td>${formatDate(record.savedAt.slice(0, 10))}</td>
            <td>
              <button class="small-btn primary-btn" type="button" data-match-settlement-unmatched="${record.id}">매칭</button>
              <button class="small-btn" type="button" data-retry-settlement-unmatched="${record.id}">재시도</button>
              <button class="small-btn danger-btn" type="button" data-delete-settlement-unmatched="${record.id}">삭제</button>
            </td>
          </tr>
        `;
      }

      return `
        <tr>
          <td>${formatDate(record.period)}</td>
          <td>${escapeHtml(record.rawName)}</td>
          <td>${escapeHtml(record.name)}</td>
          <td>${Number(record.orderCount || 0).toLocaleString('ko-KR')}</td>
          <td>${formatMoney(Number(record.hourlyInsurance || 0))}</td>
          <td>${formatMoney(settlementAmountValue(record))}</td>
          <td>${formatDate(record.savedAt.slice(0, 10))}</td>
          <td>
            <button class="small-btn primary-btn" type="button" data-match-settlement-unmatched="${record.id}">매칭</button>
            <button class="small-btn" type="button" data-retry-settlement-unmatched="${record.id}">재시도</button>
            <button class="small-btn danger-btn" type="button" data-delete-settlement-unmatched="${record.id}">삭제</button>
          </td>
        </tr>
      `;
    }).join('') || `<tr><td colspan="${isBaeminSettlementPlatform(p) ? 7 : 8}" class="empty">${emptyMessage}</td></tr>`;
  }

  function handleSettlementPeriodChange(platform) {
    const p = normalizePlatform(platform);
    const periodKey = getSettlementPeriodFilter(p);
    const preview = state.settlementPreviewByPlatform[p];
    if (preview && periodKey) {
      preview.period = periodKey;
    }
    if (periodKey) {
      setSettlementHistoryDay(p, periodKey);
      setSettlementWeekFilters(p, periodKey);
      if (p === 'baemin') syncBaeminSettlementDay(periodKey, 'period');
      const holidayWarn = window.BremSettlementHoliday?.dailyPeriodWarning?.(periodKey, p);
      if (holidayWarn) showToast(holidayWarn);
    }
    renderSettlements();
  }

  // 배민 일정산 정산일과 시간제보험 정산일·기록은 항상 같은 날이다.
  function syncBaeminSettlementDay(day, source) {
    const dayKey = String(day || '').slice(0, 10);
    if (!dayKey) return '';
    const periodInput = $('#settlementPeriod-baemin');
    if (periodInput && source !== 'period') {
      periodInput.value = dayKey;
      refreshCallDateLabel(periodInput.id);
    }
    const insurancePeriod = $('#baeminHourlyInsurancePeriod');
    if (insurancePeriod && source !== 'insurance') {
      insurancePeriod.value = dayKey;
      refreshCallDateLabel(insurancePeriod.id);
    }
    if (source !== 'log') setSettlementLogDay('baemin', dayKey);
    if (source !== 'history') setSettlementHistoryDay('baemin', dayKey);
    setBaeminHourlyInsuranceLogDay(dayKey);
    if (source !== 'log') renderSettlementUploadLogs('baemin');
    renderBaeminHourlyInsuranceUploadLogs();
    if (source !== 'period' && source !== 'history') renderSettlements();
    return dayKey;
  }

  function clearSettlementHistoryForSelectedPeriod(platform) {
    const p = normalizePlatform(platform);
    const period = getSettlementHistoryDayFilter(p);
    if (!period) {
      showToast('정산일을 먼저 선택하세요.');
      return;
    }
    const count = settlements()
      .filter(record => normalizePlatform(record.platform) === p)
      .filter(record => matchesSettlementPeriod(record, period))
      .length;
    if (!count) {
      showToast('선택한 정산일 반영 내역이 없습니다.');
      return;
    }
    if (!window.confirm(`${formatDate(period)} ${platformLabel(p)} 정산 반영 ${count}건을 전체 삭제하시겠습니까?\n연결된 콜수·업로드 기록도 함께 삭제됩니다.`)) return;

    void (async () => {
      try {
        await BremStorage.ensureSectionLoaded('calls');
        await BremStorage.settlements.clearByPeriod(period, p);
        showToast(`${formatDate(period)} 정산 반영 ${count}건과 연결 콜수가 삭제되었습니다.`);
        renderAll();
      } catch (error) {
        console.error('[BREM] settlement clear failed:', error);
        showToast(error.message || '삭제 저장에 실패했습니다.');
        renderAll();
      }
    })();
  }

  function clearSettlementUploadLogsForSelectedWeek(platform) {
    const p = normalizePlatform(platform);
    const dayKey = ensureSettlementLogDay(p);
    if (!dayKey) {
      showToast('정산일을 먼저 선택하세요.');
      return;
    }
    const rows = BremStorage.settlementUploadLogs.getFiltered({
      kind: 'daily',
      platform: p,
      period: dayKey
    });
    if (!rows.length) {
      showToast('선택한 정산일 업로드 기록이 없습니다.');
      return;
    }
    const appliedCount = rows.filter(item => item.status === 'applied').length;
    const rangeLabel = formatDate(dayKey);
    const confirmMessage = appliedCount > 0
      ? `${rangeLabel} ${platformLabel(p)} 업로드 기록 ${rows.length}건을 전체 삭제하시겠습니까?\n반영된 기록 ${appliedCount}건은 연결된 일정산·콜수입력도 함께 제거됩니다.`
      : `${rangeLabel} ${platformLabel(p)} 업로드 기록 ${rows.length}건을 전체 삭제하시겠습니까?`;
    if (!window.confirm(confirmMessage)) return;

    void (async () => {
      try {
        await Promise.all([
          BremStorage.ensureSectionLoaded('settlements'),
          BremStorage.ensureSectionLoaded('calls')
        ]);
        const result = await BremStorage.settlementUploadLogs.removeDailyByWeekAsync(weekStartKey(dayKey), p, { period: dayKey });
        if (state.settlementUploadLogDetailId && rows.some(item => item.id === state.settlementUploadLogDetailId)) {
          hideSettlementUploadLogDetail();
        }
        invalidateCallStatsIndex();
        showToast(
          result.appliedCount > 0
            ? `업로드 기록 ${result.removed}건 삭제 · 반영 ${result.appliedCount}건 연동 정산·콜수 제거`
            : `업로드 기록 ${result.removed}건 삭제`
        );
        renderSettlements();
        renderCalls();
        renderDashboard();
        renderSettlementUploadLogs(p);
      } catch (error) {
        console.error('[BREM] settlement upload log week clear failed:', error);
        showToast(error.message || '삭제 저장에 실패했습니다.');
        invalidateCallStatsIndex();
        renderSettlements();
        renderCalls();
        renderDashboard();
        renderSettlementUploadLogs(p);
      }
    })();
  }

  function reapplySettlementUploadLogsForSelectedWeek(platform) {
    const p = normalizePlatform(platform);
    const dayKey = ensureSettlementLogDay(p);
    if (!dayKey) {
      showToast('정산일을 먼저 선택하세요.');
      return;
    }
    const rows = BremStorage.settlementUploadLogs.getFiltered({
      kind: 'daily',
      platform: p,
      period: dayKey
    });
    const logs = rows.filter(canReapplySettlementUploadLog);
    if (!logs.length) {
      showToast('선택한 정산일에 재반영할 저장 데이터가 없습니다.');
      return;
    }

    const rangeLabel = formatDate(dayKey);
    const riderTotal = logs.reduce(
      (sum, log) => sum + settlementUploadLogApplicableRecords(log).length,
      0
    );
    const confirmMessage = `${rangeLabel} ${platformLabel(p)} 업로드 기록 ${logs.length}건을 저장 데이터로 전체 재반영하시겠습니까?\n총 ${riderTotal}명 · 기존 콜수·일정산이 덮어씌워집니다.\n(엑셀 파일 없이 저장된 매칭 데이터만 사용합니다.)`;
    if (!window.confirm(confirmMessage)) return;

    const reapplyWeekBtn = $(`#settlementUploadLogReapplyWeek-${p}`);
    if (reapplyWeekBtn) {
      reapplyWeekBtn.disabled = true;
      reapplyWeekBtn.textContent = '재반영 중…';
    }

    void (async () => {
      try {
        await Promise.all([
          BremStorage.ensureSectionLoaded('settlements'),
          BremStorage.ensureSectionLoaded('calls')
        ]);

        const sorted = [...logs].sort((a, b) => {
          const periodCmp = String(a.period).localeCompare(String(b.period));
          if (periodCmp !== 0) return periodCmp;
          return String(a.uploadedAt || '').localeCompare(String(b.uploadedAt || ''));
        });

        let successCount = 0;
        let appliedRiders = 0;
        let gapPeople = 0;
        for (const log of sorted) {
          const applicable = settlementUploadLogApplicableRecords(log);
          const result = await applyDailySettlementFromLogData(p, {
            period: String(log.period || '').slice(0, 10),
            matched: applicable,
            unmatched: log.unmatchedRecords || [],
            sourceFileName: log.fileName || '',
            uploadLogId: log.id,
            forceReapply: true,
            payrollDailyEligible: settlementUploadLogPayrollEligible(log),
            callFeeUnit: resolveDailyLogCallFeeUnit(log),
            totalDeliveryAmount: Number(log.totalDeliveryAmount || 0),
            skipRender: true,
            silent: true
          });
          if (result.verified) {
            successCount += 1;
            appliedRiders += applicable.length;
          } else if (result.gap) {
            gapPeople += result.gap;
          }
        }

        await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());
        await BremStorage.refetchDataKey?.(BremStorage.STORAGE_KEYS.calls);
        await BremStorage.refetchDataKey?.(BremStorage.STORAGE_KEYS.settlements);
        invalidateCallStatsIndex();
        setSettlementLogDay(p, dayKey);
        renderSettlements();
        renderCalls();
        renderDashboard();
        if (state.settlementUploadLogDetailId) {
          renderSettlementUploadLogDetail(state.settlementUploadLogDetailId);
        }
        try {
          await reconcileSettlementDay(p, { period: dayKey });
        } catch (verifyError) {
          console.warn('[BREM] settlement day verify skipped:', verifyError?.message || verifyError);
        }
        showToast(
          gapPeople > 0
            ? `${platformLabel(p)} ${rangeLabel} 재반영 ${successCount}건 · 저장 누락 ${gapPeople}명 (반영완료로 확정 안 됨)`
            : (successCount > 0
              ? `${platformLabel(p)} ${rangeLabel} 업로드 ${successCount}건 · ${appliedRiders}명 재반영 완료 · 저장 대조 일치`
              : '재반영에 성공한 기록이 없습니다.')
        );
      } catch (error) {
        console.error('[BREM] settlement upload log week reapply failed:', error);
        showToast(error.message || '전체 재반영 저장에 실패했습니다.');
        invalidateCallStatsIndex();
        renderSettlements();
        renderCalls();
        renderDashboard();
      } finally {
        if (reapplyWeekBtn) {
          reapplyWeekBtn.textContent = '해당일 전체 재반영';
          reapplyWeekBtn.disabled = !rows.some(canReapplySettlementUploadLog);
        }
      }
    })();
  }

  function clearSettlementUnmatchedForSelectedWeek(platform) {
    const p = normalizePlatform(platform);
    const weekStart = getSettlementUnmatchedWeekFilter(p);
    if (!weekStart) {
      showToast('적용주를 먼저 선택하세요.');
      return;
    }
    const count = settlementUnmatchedList()
      .filter(record => normalizePlatform(record.platform) === p)
      .filter(record => record.kind !== 'weekly')
      .filter(record => record.weekStart === weekStart)
      .length;
    if (!count) {
      showToast('선택한 주 미반영 내역이 없습니다.');
      return;
    }
    if (!window.confirm(`${formatDate(weekStart)} ~ ${formatDate(weekEndKey(weekStart))} ${platformLabel(p)} 미반영 ${count}건을 전체 삭제하시겠습니까?`)) return;

    BremStorage.settlementUnmatched.clearByWeek({ weekStart, platform: p, kind: 'daily' });
    void BremStorage.flushStorage?.().then(() => {
      showToast(`${formatDate(weekStart)} 주 미반영 ${count}건 삭제되었습니다.`);
      renderSettlements();
    }).catch(error => {
      console.error('[BREM] settlement unmatched clear failed:', error);
      showToast(error.message || '삭제 저장에 실패했습니다.');
      renderSettlements();
    });
  }

  function retryDailySettlementUnmatched(platform, options = {}) {
    const p = normalizePlatform(platform);
    const weekStart = getSettlementUnmatchedWeekFilter(p);
    const recordIds = Array.isArray(options.recordIds) ? options.recordIds : [];
    if (!weekStart) {
      showToast('적용주를 먼저 선택하세요.');
      return;
    }
    // 재시도도 선택한 주 전체가 대상이다. (정산일 하나만 돌리면 나머지 날짜가 계속 남는다)
    const pendingCount = settlementUnmatchedList()
      .filter(record => normalizePlatform(record.platform) === p)
      .filter(record => record.kind !== 'weekly')
      .filter(record => record.weekStart === weekStart)
      .filter(record => !recordIds.length || recordIds.includes(record.id))
      .length;
    if (!pendingCount) {
      showToast(recordIds.length ? '재시도할 미반영 기사가 없습니다.' : '선택한 주에 미반영 기사가 없습니다.');
      return;
    }

    void (async () => {
      try {
        await BremStorage.refreshDriversForSettlementMatch?.();
        await Promise.all([
          BremStorage.ensureSectionLoaded('settlements'),
          BremStorage.ensureSectionLoaded('calls')
        ]);
        const result = await BremStorage.settlementUnmatched.retryDailyMatching({
          platform: p,
          weekStart,
          recordIds
        });
        await BremStorage.flushStorage?.();
        let message = `매칭 재시도: ${result.matchedCount}건 반영`;
        if (result.stillUnmatchedCount) {
          message += ` · 미매칭 ${result.stillUnmatchedCount}건 유지`;
        }
        if (!result.matchedCount) {
          message = '새로 등록한 기사와 매칭되지 않았습니다. 배민 ID·쿠팡 ID를 확인하세요.';
        }
        showToast(message);
        renderSettlements();
      } catch (error) {
        console.error('[BREM] daily unmatched retry failed:', error);
        showToast(error.message || '매칭 재시도에 실패했습니다.');
      }
    })();
  }

  // ===== 일정산 미매칭 매칭 툴 =====
  // 미매칭 행을 기존 기사에 연결하거나, 여기서 바로 기사를 등록해 매칭한다.
  // 연결 정보는 manualNameMappings 로 남겨서 다음 업로드부터 자동 매칭된다.
  const settlementMatchState = {
    recordId: '',
    platform: 'coupang',
    selectedDriverId: '',
    tab: 'link',
    busy: false,
    regionsLoaded: false,
    regionsLoading: false
  };

  // 큐는 화면(주 단위)과 같은 순서여야 "다음"으로 넘어갈 때 헷갈리지 않는다.
  function settlementMatchQueue(platform) {
    const p = normalizePlatform(platform || settlementMatchState.platform);
    const weekStart = getSettlementUnmatchedWeekFilter(p);
    return settlementUnmatchedList()
      .filter(record => normalizePlatform(record.platform) === p)
      .filter(record => record.kind !== 'weekly')
      .filter(record => record.weekStart === weekStart)
      .sort((a, b) => String(a.period || '').localeCompare(String(b.period || ''))
        || settlementUnmatchedSortName(a).localeCompare(settlementUnmatchedSortName(b), 'ko-KR'));
  }

  function settlementMatchRecord() {
    const queue = settlementMatchQueue();
    return queue.find(record => record.id === settlementMatchState.recordId) || null;
  }

  // 매핑 키: 배민은 라이더 User ID, 쿠팡은 정산서 성함(=쿠팡ID)
  function settlementMatchOriginalName(record) {
    if (!record) return '';
    if (isBaeminSettlementPlatform(record.platform)) {
      return String(record.riderId || record.baeminUserId || record.rawName || record.name || '').trim();
    }
    return String(record.rawName || record.coupangLoginKey || record.name || '').trim();
  }

  function shortCoupangRegionLabel(name) {
    let raw = String(name || '').replace(/\s+/g, '').trim();
    if (!raw) return '';
    raw = raw.replace(/\(\d+\)$/g, '');
    const hangul = raw.replace(/[^가-힣]/g, '');
    const base = hangul || raw;
    if (!base) return '';
    return base.length <= 4 ? base : base.slice(-4);
  }

  async function fillSettlementMatchRegionSelects() {
    if (settlementMatchState.regionsLoaded || settlementMatchState.regionsLoading) return;
    const baeminSelect = $('#settlementMatchRegionBaemin');
    const coupangSelect = $('#settlementMatchRegionCoupang');
    if (!baeminSelect && !coupangSelect) return;
    settlementMatchState.regionsLoading = true;
    // 지역은 없어도 등록은 되어야 하므로 실패는 조용히 넘긴다.
    // 빈손으로 돌아오면 다음에 열 때 다시 시도한다. (로그인 직후 토큰이 없을 수 있다)
    const [baeminItems, coupangItems] = await Promise.all([
      baeminSelect ? loadBaeminRegionCatalog().catch(() => []) : Promise.resolve([]),
      coupangSelect ? loadCoupangVendorCatalog().catch(() => []) : Promise.resolve([])
    ]).finally(() => {
      settlementMatchState.regionsLoading = false;
    });
    settlementMatchState.regionsLoaded = Boolean(baeminItems.length || coupangItems.length);
    if (baeminSelect) {
      const options = baeminItems
        .map(item => String(item?.regionName || '').trim())
        .filter(Boolean);
      baeminSelect.innerHTML = '<option value="">미선택</option>'
        + [...new Set(options)].map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
    }
    if (coupangSelect) {
      const options = coupangItems
        .map(item => {
          const vendorName = String(item?.vendorName || '').trim();
          const api = window.BremCoupangRegion;
          return api?.visibleCoupangRegionLabel?.(vendorName) || shortCoupangRegionLabel(vendorName);
        })
        .filter(Boolean);
      coupangSelect.innerHTML = '<option value="">미선택</option>'
        + [...new Set(options)].map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
    }
  }

  function renderSettlementMatchRecordInfo(record) {
    const el = $('#settlementMatchRecord');
    if (!el) return;
    const p = normalizePlatform(record.platform);
    const cells = [
      ['플랫폼', platformLabel(p)],
      ['정산일', formatDate(record.period)],
      ['엑셀 성함', record.rawName || record.name || '-']
    ];
    if (isBaeminSettlementPlatform(p)) {
      cells.push(['라이더 ID', record.riderId || '-']);
    }
    const siblings = settlementMatchSiblingRecords(record);
    if (siblings.length > 1) {
      const dates = siblings
        .map(item => String(item.period || '').slice(5).replace('-', '/'))
        .join(', ');
      cells.push(['같은 주 미매칭', `${siblings.length}건 (${dates}) 함께 반영`]);
    }
    cells.push(['오더수', `${Number(record.orderCount || 0).toLocaleString('ko-KR')}건`]);
    cells.push(['정산금액', formatMoney(settlementAmountValue(record))]);
    el.innerHTML = cells
      .map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(String(value))}</dd></div>`)
      .join('');
  }

  function settlementMatchCandidateList(record) {
    const query = String($('#settlementMatchSearch')?.value || '').trim();
    const recordNameKey = normalizeSearchText(record.name || record.rawName);
    const scored = allDrivers()
      .filter(driver => !query || matchesDriverSearch(driver, query))
      .map(driver => {
        const nameKey = normalizeSearchText(driver.name);
        let score = 0;
        if (recordNameKey && nameKey === recordNameKey) score = 3;
        else if (recordNameKey && nameKey && (nameKey.includes(recordNameKey) || recordNameKey.includes(nameKey))) score = 2;
        return { driver, score };
      })
      // 검색어가 없으면 이름이 비슷한 후보만 보여준다. (전체 목록을 다 그리면 느리다)
      .filter(item => query || item.score > 0)
      .sort((a, b) => b.score - a.score || String(a.driver.name || '').localeCompare(String(b.driver.name || ''), 'ko'))
      .slice(0, 40);
    return scored.map(item => item.driver);
  }

  function renderSettlementMatchCandidates(record) {
    const el = $('#settlementMatchCandidates');
    if (!el) return;
    const list = settlementMatchCandidateList(record);
    const query = String($('#settlementMatchSearch')?.value || '').trim();
    if (!list.length) {
      el.innerHTML = `<div class="empty">${query
        ? '검색 결과가 없습니다. 「기사 간이 등록」에서 새로 등록하세요.'
        : '이름이 비슷한 등록기사가 없습니다. 위에서 검색하거나 「기사 간이 등록」을 이용하세요.'}</div>`;
    } else {
      el.innerHTML = list.map(driver => {
        const coupangId = window.BremDriverUtils?.getErpCoupangId?.(driver)
          || driver.coupangId
          || window.BremDriverUtils?.makeDriverLoginId?.(driver)
          || '';
        const meta = [
          driver.phone ? `연락처 ${driver.phone}` : '',
          driver.baeminId ? `배민 ${driver.baeminId}` : '',
          coupangId ? `쿠팡 ${coupangId}` : '',
          driver.status || ''
        ].filter(Boolean).join(' · ');
        const selected = settlementMatchState.selectedDriverId === driver.id ? ' is-selected' : '';
        return `
          <button type="button" class="settlement-match-candidate${selected}" data-settlement-match-driver="${escapeHtml(driver.id)}">
            <span class="settlement-match-candidate__body">
              <strong>${escapeHtml(driver.name || '-')}</strong>
              <span>${escapeHtml(meta || '정보 없음')}</span>
            </span>
          </button>
        `;
      }).join('');
    }
    const linkBtn = $('#settlementMatchLinkBtn');
    if (linkBtn) {
      const stillListed = list.some(driver => driver.id === settlementMatchState.selectedDriverId);
      if (!stillListed) settlementMatchState.selectedDriverId = '';
      linkBtn.disabled = settlementMatchState.busy || !settlementMatchState.selectedDriverId;
    }
  }

  function updateSettlementMatchCreateHint(record) {
    const hint = $('#settlementMatchCreateHint');
    if (!hint) return;
    const name = String($('#settlementMatchName')?.value || '').trim();
    const phone = String($('#settlementMatchPhone')?.value || '').replace(/[^0-9]/g, '');
    const derived = window.BremDriverUtils?.makeDriverLoginId?.({ name, phone }) || '';
    const lines = [];
    if (derived) lines.push(`쿠팡ID(이름+연락처 뒤4자리): ${derived}`);
    if (!isBaeminSettlementPlatform(record.platform)) {
      const excelKey = String(record.rawName || '').replace(/\s+/g, '');
      if (derived && excelKey && derived !== excelKey) {
        lines.push(`엑셀 성함 "${excelKey}" 과 다릅니다. 연락처 뒤 4자리를 확인하세요. (그래도 이 행은 매칭됩니다)`);
      }
    }
    hint.textContent = lines.join(' · ');
  }

  function prefillSettlementMatchCreateForm(record) {
    const p = normalizePlatform(record.platform);
    const isBaemin = isBaeminSettlementPlatform(p);
    const setValue = (id, value) => {
      const el = $(id);
      if (el) el.value = value;
    };
    setValue('#settlementMatchName', String(record.name || record.rawName || '').trim());
    setValue('#settlementMatchPhone', '');
    setValue('#settlementMatchBaeminId', isBaemin ? String(record.riderId || record.baeminUserId || '').trim() : '');
    setValue('#settlementMatchJoinDate', String(record.period || '').slice(0, 10));
    setValue('#settlementMatchStatus', '근무중');
    setValue('#settlementMatchBankName', '');
    setValue('#settlementMatchAccountHolder', String(record.name || record.rawName || '').trim());
    setValue('#settlementMatchAccountNumber', '');
    const holderEl = $('#settlementMatchAccountHolder');
    if (holderEl) holderEl.dataset.auto = '1';
    setValue('#settlementMatchRegionBaemin', '');
    setValue('#settlementMatchRegionCoupang', '');
    setValue('#settlementMatchMemo', `${platformLabel(p)} 일정산 미매칭에서 등록 (${formatDate(record.period)})`);
    const coupangCheck = $('#settlementMatchPlatformCoupang');
    const baeminCheck = $('#settlementMatchPlatformBaemin');
    if (coupangCheck) coupangCheck.checked = !isBaemin;
    if (baeminCheck) baeminCheck.checked = isBaemin;
    updateSettlementMatchCreateHint(record);
  }

  const SETTLEMENT_MATCH_LINK_HINT = '연결하면 이 정산서 행이 즉시 반영되고, 다음 업로드부터는 자동으로 매칭됩니다.';

  function resetSettlementMatchLinkHint() {
    const hint = $('#settlementMatchLinkHint');
    if (hint) hint.textContent = SETTLEMENT_MATCH_LINK_HINT;
  }

  function renderSettlementMatchModal() {
    const record = settlementMatchRecord();
    if (!record) {
      closeSettlementMatchModal();
      return;
    }
    const queue = settlementMatchQueue();
    const index = queue.findIndex(item => item.id === record.id);
    const progress = $('#settlementMatchProgress');
    if (progress) {
      progress.textContent = queue.length > 1 ? `${index + 1} / ${queue.length}건` : '1건';
    }
    renderSettlementMatchRecordInfo(record);
    renderSettlementMatchCandidates(record);
    updateSettlementMatchCreateHint(record);
  }

  function setSettlementMatchTab(tab) {
    const next = tab === 'create' ? 'create' : 'link';
    settlementMatchState.tab = next;
    $$('[data-settlement-match-tab]').forEach(button => {
      button.classList.toggle('is-active', button.dataset.settlementMatchTab === next);
    });
    $$('[data-settlement-match-pane]').forEach(pane => {
      pane.hidden = pane.dataset.settlementMatchPane !== next;
    });
    const focusTarget = next === 'create' ? $('#settlementMatchName') : $('#settlementMatchSearch');
    focusTarget?.focus();
  }

  function openSettlementMatchModal(recordId, platform) {
    const p = normalizePlatform(platform);
    settlementMatchState.platform = p;
    settlementMatchState.recordId = String(recordId || '');
    settlementMatchState.selectedDriverId = '';
    settlementMatchState.busy = false;
    const record = settlementMatchRecord();
    if (!record) {
      showToast('미매칭 내역을 찾을 수 없습니다. 목록을 새로 고쳐주세요.');
      return;
    }
    const modal = $('#settlementMatchModal');
    if (!modal) return;
    const search = $('#settlementMatchSearch');
    if (search) search.value = '';
    resetSettlementMatchLinkHint();
    prefillSettlementMatchCreateForm(record);
    renderSettlementMatchModal();
    setSettlementMatchBusy(false);
    modal.hidden = false;
    setSettlementMatchTab('link');
    void fillSettlementMatchRegionSelects();
  }

  // 목록 필터에 걸린 미매칭 행을 처음부터 순서대로 처리한다.
  function openSettlementMatchQueue(platform) {
    const p = normalizePlatform(platform);
    settlementMatchState.platform = p;
    const queue = settlementMatchQueue(p);
    if (!queue.length) {
      showToast(`${platformLabel(p)} 미매칭 기사가 없습니다. 적용주(수요일)를 확인하세요.`);
      return;
    }
    openSettlementMatchModal(queue[0].id, p);
  }

  function closeSettlementMatchModal() {
    const modal = $('#settlementMatchModal');
    if (modal) modal.hidden = true;
    settlementMatchState.recordId = '';
    settlementMatchState.selectedDriverId = '';
    settlementMatchState.busy = false;
  }

  function setSettlementMatchBusy(busy) {
    settlementMatchState.busy = Boolean(busy);
    const linkBtn = $('#settlementMatchLinkBtn');
    if (linkBtn) linkBtn.disabled = settlementMatchState.busy || !settlementMatchState.selectedDriverId;
    const createBtn = $('#settlementMatchCreateBtn');
    if (createBtn) createBtn.disabled = settlementMatchState.busy;
  }

  // 업로드 기록·미리보기는 정산서 원본 행을 따로 들고 있다. 같은 행을 찾기 위한 키.
  function settlementMatchRowKey(row, platform) {
    if (isBaeminSettlementPlatform(platform)) {
      return String(row?.riderId || row?.baeminUserId || row?.rawName || '').replace(/\s+/g, '');
    }
    return String(row?.rawName || row?.name || '').replace(/\s+/g, '');
  }

  // retryDailyMatching 은 정산·미매칭 저장소만 갱신한다.
  // 업로드 기록과 화면의 미리보기에서도 해결된 행을 옮겨야 유령 미매칭이 남지 않는다.
  // (미리보기에 남으면 나중에 「반영하기」를 누를 때 미매칭이 되살아난다)
  function syncSettlementSourcesAfterMatch(record, driver) {
    const p = normalizePlatform(record.platform);
    const period = String(record.period || '').slice(0, 10);
    const targetKey = settlementMatchRowKey(record.matchPayload || record, p);
    if (!targetKey) return;

    BremStorage.settlementUploadLogs
      .getFiltered({ kind: 'daily', platform: p })
      .filter(log => String(log.period || '').slice(0, 10) === period)
      .forEach(log => {
        const unmatchedRecords = Array.isArray(log.unmatchedRecords) ? log.unmatchedRecords : [];
        const hit = unmatchedRecords.find(row => settlementMatchRowKey(row, p) === targetKey);
        if (!hit) return;
        const nextUnmatched = unmatchedRecords.filter(row => row !== hit);
        // 공제기준금액은 미매칭 저장분(matchPayload)이 가장 정확하다.
        // 이 수정 전에 만들어진 업로드 기록에는 값이 없어서 0 으로 읽힌다.
        const resolvedRow = {
          ...hit,
          deductionBase: Math.abs(Number(
            record.matchPayload?.deductionBase ?? record.deductionBase ?? hit.deductionBase ?? 0
          )),
          driverId: driver.id,
          driverName: driver.name
        };
        const nextMatched = (Array.isArray(log.matchedRecords) ? log.matchedRecords : [])
          .concat([resolvedRow]);
        BremStorage.settlementUploadLogs.update(log.id, {
          matchedRecords: nextMatched,
          unmatchedRecords: nextUnmatched,
          matchedCount: nextMatched.length,
          unmatchedCount: nextUnmatched.length
        });
      });

    const preview = state.settlementPreviewByPlatform[p];
    if (!preview || String(preview.period || '').slice(0, 10) !== period) return;
    const previewUnmatched = Array.isArray(preview.unmatched) ? preview.unmatched : [];
    const previewHit = previewUnmatched.find(row => settlementMatchRowKey(row, p) === targetKey);
    if (!previewHit) return;
    preview.unmatched = previewUnmatched.filter(row => row !== previewHit);
    preview.matched = (Array.isArray(preview.matched) ? preview.matched : [])
      .concat([{ ...previewHit, driverId: driver.id, driverName: driver.name }]);
  }

  function settlementMatchKey(record) {
    return settlementMatchOriginalName(record).replace(/\s+/g, '').toLowerCase();
  }

  // 같은 주에 정산일만 다른 동일 기사 행(예: 29일·30일 홍길동)은 한 번 연결하면 같이 반영한다.
  function settlementMatchSiblingRecords(record) {
    if (!record) return [];
    const p = normalizePlatform(record.platform);
    const weekStart = String(record.weekStart || '').slice(0, 10);
    const key = settlementMatchKey(record);
    return settlementUnmatchedList()
      .filter(item => item.kind !== 'weekly')
      .filter(item => normalizePlatform(item.platform) === p)
      .filter(item => String(item.weekStart || '').slice(0, 10) === weekStart)
      .filter(item => item.id === record.id || (key && settlementMatchKey(item) === key));
  }

  // 매핑 저장 → 같은 주의 동일 기사 행 재매칭 → 정산 반영. 실패한 행은 미매칭으로 남는다.
  async function applySettlementMatchForRecord(record, driver) {
    const p = normalizePlatform(record.platform);
    const originalName = settlementMatchOriginalName(record);
    if (originalName) {
      BremStorage.manualNameMappings.save({
        platform: p,
        originalName,
        driverId: driver.id,
        driverName: driver.name
      });
      await BremStorage.flushStorage?.();
    }
    await Promise.all([
      BremStorage.ensureSectionLoaded('settlements'),
      BremStorage.ensureSectionLoaded('calls')
    ]);
    const weekStart = String(record.weekStart || '').slice(0, 10);
    const siblings = settlementMatchSiblingRecords(record);
    const result = await BremStorage.settlementUnmatched.retryDailyMatching({
      platform: p,
      weekStart,
      recordIds: siblings.map(item => item.id)
    });
    if (result.matchedCount) {
      // 반영된(=미매칭 목록에서 빠진) 행만 업로드 기록·미리보기에 옮긴다.
      const remaining = new Set(BremStorage.settlementUnmatched
        .getByWeek({ weekStart, platform: p, kind: 'daily' })
        .map(item => String(item.id)));
      siblings
        .filter(item => !remaining.has(String(item.id)))
        .forEach(item => syncSettlementSourcesAfterMatch(item, driver));
      invalidateCallStatsIndex();
    }
    await BremStorage.flushStorage?.();
    return result;
  }

  function settlementMatchAppliedSuffix(result) {
    const count = Number(result?.matchedCount || 0);
    return count > 1 ? ` (정산일 ${count}건 함께 반영)` : '';
  }

  function advanceSettlementMatchModal(previousIndex) {
    const queue = settlementMatchQueue();
    if (!queue.length) {
      closeSettlementMatchModal();
      renderSettlements();
      return;
    }
    const nextIndex = Math.min(Math.max(previousIndex, 0), queue.length - 1);
    settlementMatchState.recordId = queue[nextIndex].id;
    settlementMatchState.selectedDriverId = '';
    const search = $('#settlementMatchSearch');
    if (search) search.value = '';
    resetSettlementMatchLinkHint();
    const nextRecord = settlementMatchRecord();
    if (nextRecord) prefillSettlementMatchCreateForm(nextRecord);
    renderSettlementMatchModal();
    renderSettlements();
  }

  async function linkSettlementMatchToDriver() {
    if (settlementMatchState.busy) return;
    const record = settlementMatchRecord();
    const driver = allDrivers().find(item => item.id === settlementMatchState.selectedDriverId);
    if (!record || !driver) {
      showToast('연결할 기사를 선택하세요.');
      return;
    }
    const previousIndex = settlementMatchQueue().findIndex(item => item.id === record.id);
    setSettlementMatchBusy(true);
    try {
      const result = await applySettlementMatchForRecord(record, driver);
      if (!result.matchedCount) {
        showToast('매칭 저장에 실패했습니다. 다시 시도해주세요.');
        renderSettlementMatchModal();
        return;
      }
      setSettlementHistoryDay(normalizePlatform(record.platform), String(record.period || '').slice(0, 10));
      showToast(`${driver.name} 기사로 매칭해 반영했습니다.${settlementMatchAppliedSuffix(result)}`);
      advanceSettlementMatchModal(previousIndex);
    } catch (error) {
      console.error('[BREM] settlement match link failed:', error);
      showToast(error.message || '매칭에 실패했습니다.');
    } finally {
      setSettlementMatchBusy(false);
    }
  }

  async function createDriverForSettlementMatch(event) {
    event?.preventDefault();
    if (settlementMatchState.busy) return;
    const record = settlementMatchRecord();
    if (!record) {
      closeSettlementMatchModal();
      return;
    }

    const name = String($('#settlementMatchName')?.value || '').trim();
    const phone = String($('#settlementMatchPhone')?.value || '').trim();
    const baeminId = String($('#settlementMatchBaeminId')?.value || '').trim();
    const joinDate = String($('#settlementMatchJoinDate')?.value || '').slice(0, 10);
    const platformCoupang = Boolean($('#settlementMatchPlatformCoupang')?.checked);
    const platformBaemin = Boolean($('#settlementMatchPlatformBaemin')?.checked);

    if (!name || !phone || !joinDate) {
      showToast('이름·연락처·가입일은 필수입니다.');
      return;
    }
    if (!platformCoupang && !platformBaemin) {
      showToast('플랫폼을 최소 1개 선택하세요.');
      return;
    }
    if (platformBaemin && !baeminId) {
      showToast('배민 기사는 배민 라이더 ID가 필요합니다.');
      return;
    }

    const hits = window.BremDriverUtils?.findDuplicateDrivers?.({ name, phone, baeminId }) || [];
    if (hits.length) {
      const hard = hits.some(item => item.hard);
      const decided = await new Promise(resolve => {
        if (typeof BremDriverDuplicateDialog?.open !== 'function') {
          resolve(hard ? 'cancel' : 'create');
          return;
        }
        BremDriverDuplicateDialog.open({
          hits,
          onEdit(driver) {
            settlementMatchState.selectedDriverId = driver.id;
            const search = $('#settlementMatchSearch');
            if (search) search.value = driver.name || '';
            setSettlementMatchTab('link');
            renderSettlementMatchCandidates(record);
            const hint = $('#settlementMatchLinkHint');
            if (hint) hint.textContent = `기존 «${driver.name}» 기사입니다. 「이 기사로 매칭」을 누르거나 수정 화면에서 고치세요.`;
            window.open(`rider-manage.html?edit=${encodeURIComponent(driver.id)}`, '_blank', 'noopener');
            resolve('edit');
          },
          onCreateAnyway() { resolve('create'); },
          onCancel() { resolve('cancel'); }
        });
      });
      if (decided !== 'create') return;
    }

    const previousIndex = settlementMatchQueue().findIndex(item => item.id === record.id);
    setSettlementMatchBusy(true);
    try {
      const created = await BremStorage.drivers.create({
        name,
        phone,
        baeminId,
        platformCoupang,
        platformBaemin,
        regionBaemin: String($('#settlementMatchRegionBaemin')?.value || '').trim(),
        regionCoupang: String($('#settlementMatchRegionCoupang')?.value || '').trim(),
        bankName: String($('#settlementMatchBankName')?.value || '').trim(),
        accountNumber: String($('#settlementMatchAccountNumber')?.value || '').trim(),
        accountHolder: String($('#settlementMatchAccountHolder')?.value || '').trim() || name,
        joinDate,
        status: String($('#settlementMatchStatus')?.value || '근무중'),
        memo: String($('#settlementMatchMemo')?.value || '').trim()
      });
      if (!created?.id) throw new Error('기사 등록 결과를 확인할 수 없습니다.');
      const result = await applySettlementMatchForRecord(record, created);
      if (!result.matchedCount) {
        showToast(`${created.name} 기사는 등록됐지만 매칭에 실패했습니다. 「재시도」로 다시 시도해주세요.`);
        renderSettlements();
        renderSettlementMatchModal();
        return;
      }
      setSettlementHistoryDay(normalizePlatform(record.platform), String(record.period || '').slice(0, 10));
      showToast(`${created.name} 기사를 등록하고 정산을 반영했습니다.${settlementMatchAppliedSuffix(result)}`);
      advanceSettlementMatchModal(previousIndex);
    } catch (error) {
      console.error('[BREM] settlement match create failed:', error);
      showToast(error.message || '기사 등록에 실패했습니다.');
    } finally {
      setSettlementMatchBusy(false);
    }
  }

  function bindSettlementMatchModal() {
    const modal = $('#settlementMatchModal');
    if (!modal) return;
    modal.addEventListener('click', event => {
      if (event.target.closest('[data-close-settlement-match]')) {
        closeSettlementMatchModal();
        return;
      }
      const tabButton = event.target.closest('[data-settlement-match-tab]');
      if (tabButton) {
        setSettlementMatchTab(tabButton.dataset.settlementMatchTab);
        return;
      }
      const candidate = event.target.closest('[data-settlement-match-driver]');
      if (candidate) {
        settlementMatchState.selectedDriverId = candidate.dataset.settlementMatchDriver || '';
        const record = settlementMatchRecord();
        if (record) renderSettlementMatchCandidates(record);
      }
    });
    $('#settlementMatchSearch')?.addEventListener('input', () => {
      const record = settlementMatchRecord();
      if (record) renderSettlementMatchCandidates(record);
    });
    $('#settlementMatchLinkBtn')?.addEventListener('click', () => {
      void linkSettlementMatchToDriver();
    });
    $('#settlementMatchCreateForm')?.addEventListener('submit', event => {
      void createDriverForSettlementMatch(event);
    });
    ['#settlementMatchName', '#settlementMatchPhone'].forEach(selector => {
      $(selector)?.addEventListener('input', () => {
        const record = settlementMatchRecord();
        if (record) updateSettlementMatchCreateHint(record);
      });
    });
    $('#settlementMatchName')?.addEventListener('input', () => {
      const holder = $('#settlementMatchAccountHolder');
      if (!holder || holder.dataset.auto !== '1') return;
      holder.value = String($('#settlementMatchName')?.value || '').trim();
    });
    $('#settlementMatchAccountHolder')?.addEventListener('input', () => {
      const holder = $('#settlementMatchAccountHolder');
      if (!holder) return;
      const name = String($('#settlementMatchName')?.value || '').trim();
      holder.dataset.auto = holder.value.trim() === name ? '1' : '0';
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !modal.hidden) closeSettlementMatchModal();
    });
  }

  function clearSettlementPreview(platform) {
    const p = normalizePlatform(platform);
    state.settlementPreviewByPlatform[p] = null;
    renderSettlementPreview(p);
  }

  function applyBaeminHourlyInsuranceDateFromFilename(filename) {
    const date = BremSettlementParser.parseSettlementDateFromFilename(filename);
    const periodInput = $('#baeminHourlyInsurancePeriod');
    const hint = $('#baeminHourlyInsuranceFileHint');
    if (date && periodInput) {
      periodInput.value = date;
      if (hint) {
        hint.hidden = false;
        hint.textContent = `파일명에서 정산일 ${formatDate(date)} 자동 인식`;
      }
    } else if (hint) {
      hint.hidden = true;
      hint.textContent = '';
    }
    return date;
  }

  function renderBaeminHourlyInsurancePreview() {
    const card = $('#baeminHourlyInsurancePreviewCard');
    const preview = state.baeminHourlyInsurancePreview;
    if (!card) return;
    if (!preview) {
      card.hidden = true;
      return;
    }

    card.hidden = false;
    $('#baeminHourlyInsurancePreviewPeriod').textContent = preview.period
      ? formatDate(preview.period)
      : '-';
    $('#baeminHourlyInsuranceTotalCount').textContent = String(preview.totalRows || 0);
    $('#baeminHourlyInsuranceSuccessCount').textContent = String(preview.matched?.length || 0);
    $('#baeminHourlyInsuranceFailedCount').textContent = String(preview.unmatched?.length || 0);
    $('#baeminHourlyInsuranceTotalAmount').textContent = formatMoney(preview.totalHourlyInsurance || 0);

    $('#baeminHourlyInsuranceMatchedRows').innerHTML = (preview.matched || []).map(record => `
      <tr>
        <td>${escapeHtml(record.baeminId || record.riderId || '-')}</td>
        <td><strong>${escapeHtml(record.driverName || record.name || '-')}</strong></td>
        <td>${formatMoney(Math.abs(Number(record.hourlyInsurance || 0)))}</td>
      </tr>
    `).join('') || '<tr><td colspan="3" class="empty">매칭된 기사가 없습니다.</td></tr>';

    const failedBlock = $('#baeminHourlyInsuranceFailedBlock');
    if (preview.unmatched?.length) {
      failedBlock.hidden = false;
      $('#baeminHourlyInsuranceFailedRows').innerHTML = preview.unmatched.map(record => `
        <tr>
          <td>${escapeHtml(record.baeminId || record.riderId || record.rawName || '-')}</td>
          <td>${formatMoney(Math.abs(Number(record.hourlyInsurance || 0)))}</td>
          <td>${escapeHtml(record.reason || '매칭 실패')}</td>
        </tr>
      `).join('');
    } else {
      failedBlock.hidden = true;
      $('#baeminHourlyInsuranceFailedRows').innerHTML = '';
    }
  }

  function clearBaeminHourlyInsurancePreview() {
    state.baeminHourlyInsurancePreview = null;
    renderBaeminHourlyInsurancePreview();
  }

  function confirmProceedIfSettlementDriversPartial(driverLoad, driverList) {
    if (driverLoad?.complete === false || driverLoad?.partial) {
      const knownTotal = Number(driverLoad?.supabaseTotal || 0);
      return window.confirm(
        '기사 목록이 끝까지 불러와지지 않았습니다.\n\n'
        + `로드됨: ${driverList.length}명${knownTotal ? ` / DB ${knownTotal}명` : ''}\n\n`
        + '이 상태로 매칭하면 등록된 기사가 「미매칭」으로 잡혀\n'
        + '정산 금액이 틀어질 수 있습니다.\n\n'
        + '취소하고 잠시 후 다시 업로드하는 것을 권합니다.\n'
        + '그래도 진행할까요?'
      );
    }
    return true;
  }

  async function loadAllDriversForSettlementUpload() {
    await BremStorage.ensureSectionLoaded?.('settlements');
    const driverLoad = BremStorage.awaitDriversFullyLoaded
      ? await BremStorage.awaitDriversFullyLoaded({ includeInactive: true, force: true })
      : null;
    if (driverLoad && driverLoad.ok === false) {
      return { ok: false, message: driverLoad.message, driverLoad, driverList: [] };
    }
    if (!driverLoad) {
      try {
        await BremStorage.refreshDriversForSettlementMatch?.();
      } catch (error) {
        return { ok: false, message: error.message, driverLoad: null, driverList: [] };
      }
    }
    const driverList = allDrivers();
    if (!driverList.length) {
      return { ok: false, message: '등록된 기사가 없습니다. 기사 목록을 확인하세요.', driverLoad, driverList };
    }
    return { ok: true, driverLoad, driverList };
  }

  async function uploadBaeminHourlyInsurance(event) {
    event.preventDefault();
    const fileInput = $('#baeminHourlyInsuranceFile');
    const passwordInput = $('#baeminHourlyInsurancePassword');
    const periodInput = $('#baeminHourlyInsurancePeriod');
    const uploadBtn = $('#baeminHourlyInsuranceUploadBtn');
    const file = fileInput?.files?.[0];

    if (!file) {
      showToast('시간제보험 엑셀 파일을 선택해주세요.');
      return;
    }

    applyBaeminHourlyInsuranceDateFromFilename(file.name);
    uploadBtn.disabled = true;
    uploadBtn.textContent = '기사 목록 불러오는 중...';

    try {
      const loaded = await loadAllDriversForSettlementUpload();
      if (!loaded.ok) {
        showToast(loaded.message || '기사 목록을 불러오지 못했습니다.');
        return;
      }
      const { driverLoad, driverList } = loaded;
      if (!confirmProceedIfSettlementDriversPartial(driverLoad, driverList)) {
        showToast('업로드를 취소했습니다. 기사 목록이 전원 로드된 뒤 다시 시도하세요.');
        return;
      }

      uploadBtn.textContent = '시간제보험 처리 중...';
      const result = await BremSettlementParser.parseBaeminHourlyInsuranceFile({
        file,
        password: String(passwordInput?.value || '').trim(),
        period: periodInput?.value || BremSettlementParser.parseSettlementDateFromFilename(file.name) || '',
        drivers: driverList.map(driver => ({
          id: driver.id,
          name: driver.name,
          baeminId: driver.baeminId || ''
        }))
      });

      const period = result.period || periodInput?.value || '';
      if (!period) {
        showToast('정산일을 찾지 못했습니다. 파일명에 YYYYMMDD(예: _20240721)가 있는지 확인하세요.');
        return;
      }
      if (periodInput) periodInput.value = period;

      state.baeminHourlyInsurancePreview = {
        period,
        fileName: file.name,
        matched: result.matched || [],
        unmatched: result.unmatched || [],
        totalRows: result.totalRows || 0,
        totalHourlyInsurance: result.totalHourlyInsurance || 0
      };

      const uploadLog = recordBaeminHourlyInsuranceUploadLog({
        fileName: file.name,
        period,
        status: 'uploaded',
        matchedRecords: result.matched || [],
        unmatchedRecords: result.unmatched || [],
        totalHourlyInsurance: result.totalHourlyInsurance || 0
      });
      state.baeminHourlyInsurancePreview.uploadLogId = uploadLog?.id || '';
      setBaeminHourlyInsuranceLogDay(period);
      renderBaeminHourlyInsuranceUploadLogs();
      renderBaeminHourlyInsurancePreview();
      showToast(
        `배민 시간제보험 미리보기 · 매칭 ${result.matched.length}명 · 실패 ${result.unmatched.length}명 · ${formatMoney(result.totalHourlyInsurance || 0)}`
      );
      $('#baeminHourlyInsurancePreviewCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      showToast(error.message || '시간제보험 파일을 처리하지 못했습니다.');
    } finally {
      uploadBtn.disabled = false;
      uploadBtn.textContent = '업로드 및 미리보기';
    }
  }

  function canReapplyBaeminHourlyInsuranceLog(log) {
    if (!log || log.kind !== 'hourly_insurance') return false;
    const source = (log.matchedRecords?.length ? log.matchedRecords : log.appliedRecords) || [];
    return source.some(record => String(record.driverId || '').trim());
  }

  function recordBaeminHourlyInsuranceUploadLog(payload = {}) {
    const period = String(payload.period || '').slice(0, 10);
    const weekStart = period ? weekStartKey(period) : weekStartKey();
    const matchedRecords = serializeSettlementLogRecords(payload.matchedRecords || []);
    const unmatchedRecords = serializeSettlementLogRecords(
      (payload.unmatchedRecords || []).map(record => ({
        ...record,
        riderId: record.riderId || record.baeminId || '',
        rawName: record.rawName || record.baeminId || record.riderId || '',
        name: record.name || record.baeminId || ''
      }))
    );
    const totalHourlyInsurance = Number(
      payload.totalHourlyInsurance
      ?? matchedRecords.reduce((sum, row) => sum + Math.abs(Number(row.hourlyInsurance || 0)), 0)
    );
    const contentHash = payload.contentHash
      || (matchedRecords.length
        ? BremStorage.settlementUploadLogs.buildContentHash('baemin', period, matchedRecords)
        : '');
    return BremStorage.settlementUploadLogs.add({
      kind: 'hourly_insurance',
      platform: 'baemin',
      fileName: payload.fileName || '',
      period,
      weekStart,
      status: payload.status || 'uploaded',
      matchedCount: Number(payload.matchedCount ?? matchedRecords.length ?? 0),
      unmatchedCount: Number(payload.unmatchedCount ?? unmatchedRecords.length ?? 0),
      totalDeliveryAmount: totalHourlyInsurance,
      totalHourlyInsurance,
      totalOrderCount: 0,
      contentHash,
      matchedRecords,
      unmatchedRecords,
      appliedRecords: serializeSettlementLogRecords(payload.appliedRecords || []),
      uploadedAt: payload.uploadedAt || new Date().toISOString(),
      appliedAt: payload.appliedAt || ''
    });
  }

  function ensureBaeminHourlyInsuranceLogDay() {
    if (!state.baeminHourlyInsuranceLogDay) {
      const linked = state.settlementLogDayByPlatform.baemin
        || String($('#settlementPeriod-baemin')?.value || '').slice(0, 10);
      const latest = BremStorage.settlementUploadLogs.getFiltered({
        kind: 'hourly_insurance',
        platform: 'baemin'
      })
        .map(item => String(item.period || '').slice(0, 10))
        .filter(Boolean)
        .sort()
        .pop();
      state.baeminHourlyInsuranceLogDay = linked || latest || today();
    }
    const input = $('#baeminHourlyInsuranceLogDay');
    if (input && !input.value) input.value = state.baeminHourlyInsuranceLogDay;
    if (input) refreshCallDateLabel(input.id);
    return state.baeminHourlyInsuranceLogDay;
  }

  function setBaeminHourlyInsuranceLogDay(day) {
    const dayKey = String(day || '').slice(0, 10);
    if (!dayKey) return '';
    state.baeminHourlyInsuranceLogDay = dayKey;
    const input = $('#baeminHourlyInsuranceLogDay');
    if (input) {
      input.value = dayKey;
      refreshCallDateLabel(input.id);
    }
    const label = $('#baeminHourlyInsuranceLogDayRange');
    if (label) label.textContent = `표시 정산일: ${formatDate(dayKey)}`;
    return dayKey;
  }

  function renderBaeminHourlyInsuranceUploadLogs() {
    const dayKey = ensureBaeminHourlyInsuranceLogDay();
    setBaeminHourlyInsuranceLogDay(dayKey);
    const rowsEl = $('#baeminHourlyInsuranceLogRows');
    const summaryEl = $('#baeminHourlyInsuranceLogSummary');
    if (!rowsEl) return;

    const rows = BremStorage.settlementUploadLogs.getFiltered({
      kind: 'hourly_insurance',
      platform: 'baemin',
      period: dayKey
    });
    const emptyMessage = `${formatDate(dayKey)} 정산일 배민 시간제보험 업로드 기록이 없습니다. 다른 날은 상단 정산일을 바꾸세요.`;

    rowsEl.innerHTML = rows.map(item => `
      <tr>
        <td>${formatDate(item.weekStart)} ~ ${formatDate(item.weekEnd)}</td>
        <td>${formatDate(item.period)}</td>
        <td>${escapeHtml(item.fileName || '-')}</td>
        <td>${escapeHtml(settlementUploadLogStatusLabel(item.status))}</td>
        <td>${Number(item.matchedCount || 0).toLocaleString('ko-KR')}명</td>
        <td>${formatDate(String(item.uploadedAt || '').slice(0, 10))}</td>
        <td class="settlement-upload-log-actions">
          <button type="button" class="small-btn" data-baemin-hourly-insurance-log-detail="${escapeHtml(item.id)}">상세</button>
          ${canReapplyBaeminHourlyInsuranceLog(item)
            ? `<button type="button" class="small-btn primary-btn" data-reapply-baemin-hourly-insurance-log="${escapeHtml(item.id)}">재반영</button>`
            : ''}
          <button type="button" class="small-btn danger-btn" data-delete-baemin-hourly-insurance-log="${escapeHtml(item.id)}">기록 삭제</button>
        </td>
      </tr>
    `).join('') || `<tr><td colspan="7" class="empty">${emptyMessage}</td></tr>`;

    if (summaryEl) summaryEl.textContent = rows.length ? `총 ${number(rows.length)}건` : '';
    const clearWeekBtn = $('#baeminHourlyInsuranceLogClearWeek');
    if (clearWeekBtn) clearWeekBtn.disabled = !rows.length;
    const reapplyWeekBtn = $('#baeminHourlyInsuranceLogReapplyWeek');
    if (reapplyWeekBtn) reapplyWeekBtn.disabled = !rows.some(canReapplyBaeminHourlyInsuranceLog);
  }

  function renderBaeminHourlyInsuranceLogDetail(logId) {
    const log = BremStorage.settlementUploadLogs.getById(logId);
    const card = $('#settlementUploadLogDetailCard');
    if (!card || !log || log.kind !== 'hourly_insurance') return;

    state.settlementUploadLogDetailId = log.id;
    card.hidden = false;
    const appliedRecords = log.appliedRecords?.length ? log.appliedRecords : log.matchedRecords;
    const unmatchedRecords = log.unmatchedRecords || [];

    $('#settlementUploadLogDetailTitle').textContent = '배민 시간제보험 업로드 상세';
    $('#settlementUploadLogDetailMeta').innerHTML = `
      <p>정산일: <strong>${escapeHtml(formatDate(log.period))}</strong></p>
      <p>파일명: <strong>${escapeHtml(log.fileName || '-')}</strong></p>
      <p>상태: <strong>${escapeHtml(settlementUploadLogStatusLabel(log.status))}</strong></p>
      <p>매칭 ${number(log.matchedCount)}명 · 미매칭 ${number(log.unmatchedCount || 0)}명 · 총 시간제보험 ${formatMoney(log.totalHourlyInsurance || log.totalDeliveryAmount || 0)}</p>
      <p>업로드: ${escapeHtml(formatDateTime(log.uploadedAt))}${log.appliedAt ? ` · 반영: ${escapeHtml(formatDateTime(log.appliedAt))}` : ''}</p>
    `;

    const headEl = $('#settlementUploadLogDetailHead');
    if (headEl) {
      headEl.innerHTML = `<tr><th>배민 ID</th><th>기사명</th><th>시간제보험</th></tr>`;
    }
    $('#settlementUploadLogDetailAppliedRows').innerHTML = (appliedRecords || []).map(record => `
      <tr>
        <td>${escapeHtml(record.riderId || '-')}</td>
        <td><strong>${escapeHtml(record.driverName || record.name || '-')}</strong></td>
        <td>${formatMoney(Math.abs(Number(record.hourlyInsurance || 0)))}</td>
      </tr>
    `).join('') || '<tr><td colspan="3" class="empty">적용/매칭 내역이 없습니다.</td></tr>';

    const unmatchedBlock = $('#settlementUploadLogDetailUnmatchedBlock');
    const unmatchedRowsEl = $('#settlementUploadLogDetailUnmatchedRows');
    const unmatchedHeadEl = $('#settlementUploadLogDetailUnmatchedHead');
    if (unmatchedBlock && unmatchedRowsEl) {
      if (!unmatchedRecords.length) {
        unmatchedBlock.hidden = true;
        unmatchedRowsEl.innerHTML = '';
      } else {
        unmatchedBlock.hidden = false;
        if (unmatchedHeadEl) {
          unmatchedHeadEl.innerHTML = `<tr><th>배민 ID</th><th>시간제보험</th><th>사유</th></tr>`;
        }
        unmatchedRowsEl.innerHTML = unmatchedRecords.map(record => `
          <tr>
            <td>${escapeHtml(record.riderId || record.rawName || '-')}</td>
            <td>${formatMoney(Math.abs(Number(record.hourlyInsurance || 0)))}</td>
            <td>${escapeHtml(record.reason || '매칭 실패')}</td>
          </tr>
        `).join('');
      }
    }

    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const reapplyBtn = $('#settlementUploadLogDetailReapply');
    if (reapplyBtn) {
      const canReapply = canReapplyBaeminHourlyInsuranceLog(log);
      reapplyBtn.hidden = !canReapply;
      reapplyBtn.disabled = !canReapply;
      reapplyBtn.dataset.reapplySettlementUploadLog = '';
      reapplyBtn.dataset.reapplyBaeminHourlyInsuranceLog = log.id;
    }
  }

  async function retryBaeminHourlyInsuranceLogMatching(logId) {
    const log = BremStorage.settlementUploadLogs.getById(logId);
    if (!log || log.kind !== 'hourly_insurance') {
      showToast('업로드 기록을 찾지 못했습니다.');
      return;
    }
    const unmatchedRecords = Array.isArray(log.unmatchedRecords) ? log.unmatchedRecords : [];
    if (!unmatchedRecords.length) {
      showToast('미매칭 내역이 없습니다.');
      return;
    }

    const retryBtn = $('#settlementUploadLogDetailRetryMatch');
    if (retryBtn) { retryBtn.disabled = true; retryBtn.textContent = '기사 전체 불러오는 중…'; }

    try {
      const loaded = await loadAllDriversForSettlementUpload();
      if (!loaded.ok) {
        showToast(loaded.message || '기사 목록을 불러오지 못했습니다.');
        return;
      }
      if (!confirmProceedIfSettlementDriversPartial(loaded.driverLoad, loaded.driverList)) {
        showToast('매칭 재시도를 취소했습니다.');
        return;
      }

      const matchByBaeminId = window.BremDriverUtils?.matchDriverByBaeminErpId
        ? (baeminId) => window.BremDriverUtils.matchDriverByBaeminErpId(baeminId, loaded.driverList)
        : (baeminId) => {
          const key = window.BremWeeklySettlement?.baeminIdMatchKey?.(baeminId);
          if (!key) return null;
          return loaded.driverList.find(
            driver => window.BremWeeklySettlement?.baeminIdMatchKey?.(driver.baeminId) === key
          ) || null;
        };

      const newlyMatched = [];
      const stillUnmatched = [];
      unmatchedRecords.forEach(record => {
        const baeminId = String(record.baeminId || record.riderId || record.rawName || '').trim();
        const driver = matchByBaeminId(baeminId);
        if (!driver) {
          stillUnmatched.push(record);
          return;
        }
        newlyMatched.push({
          driverId: driver.id,
          driverName: driver.name || '',
          riderId: baeminId,
          baeminId,
          rawName: baeminId,
          name: driver.name || baeminId,
          hourlyInsurance: Math.abs(Number(record.hourlyInsurance || 0))
        });
      });

      if (!newlyMatched.length) {
        showToast(`새로 매칭된 기사가 없습니다. (미매칭 ${stillUnmatched.length}명) — 기사 배민 ID 등록을 확인하세요.`);
        return;
      }

      const existingMatched = (log.matchedRecords?.length ? log.matchedRecords : log.appliedRecords) || [];
      const mergedMatched = existingMatched.concat(newlyMatched);
      const serializedMatched = serializeSettlementLogRecords(mergedMatched);
      const serializedUnmatched = serializeSettlementLogRecords(stillUnmatched);
      const totalHourlyInsurance = mergedMatched.reduce(
        (sum, row) => sum + Math.abs(Number(row.hourlyInsurance || 0)),
        0
      );

      await BremStorage.ensureSectionLoaded?.('settlements');
      if (log.status === 'applied') {
        await BremStorage.settlements.upsertHourlyInsuranceBatch({
          period: log.period,
          platform: 'baemin',
          records: mergedMatched.map(record => ({
            driverId: record.driverId,
            riderId: record.riderId || record.baeminId || '',
            hourlyInsurance: Math.abs(Number(record.hourlyInsurance || 0))
          }))
        });
        await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());
        setSettlementHistoryDay('baemin', log.period);
        renderSettlements();
      }

      BremStorage.settlementUploadLogs.update(log.id, {
        matchedRecords: serializedMatched,
        appliedRecords: log.status === 'applied' ? serializedMatched : log.appliedRecords,
        unmatchedRecords: serializedUnmatched,
        matchedCount: serializedMatched.length,
        unmatchedCount: serializedUnmatched.length,
        totalDeliveryAmount: totalHourlyInsurance,
        totalHourlyInsurance
      });
      await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());

      renderBaeminHourlyInsuranceUploadLogs();
      renderBaeminHourlyInsuranceLogDetail(log.id);
      showToast(`매칭 재시도 · ${newlyMatched.length}명 새로 매칭됨 (남은 미매칭 ${stillUnmatched.length}명)`);
    } catch (error) {
      console.error('[BREM] baemin hourly insurance retry match failed:', error);
      showToast(error.message || '매칭 재시도에 실패했습니다.');
    } finally {
      if (retryBtn) { retryBtn.disabled = false; retryBtn.textContent = '미매칭 매칭 재시도'; }
    }
  }

  async function reapplyBaeminHourlyInsuranceLog(logId) {
    const log = BremStorage.settlementUploadLogs.getById(logId);
    if (!canReapplyBaeminHourlyInsuranceLog(log)) {
      showToast('재반영할 저장 데이터가 없습니다.');
      return;
    }
    const matched = (log.matchedRecords?.length ? log.matchedRecords : log.appliedRecords) || [];
    try {
      await BremStorage.ensureSectionLoaded?.('settlements');
      await BremStorage.settlements.upsertHourlyInsuranceBatch({
        period: log.period,
        platform: 'baemin',
        records: matched.map(record => ({
          driverId: record.driverId,
          riderId: record.riderId || '',
          hourlyInsurance: Math.abs(Number(record.hourlyInsurance || 0))
        }))
      });
      BremStorage.settlementUploadLogs.update(log.id, {
        status: 'applied',
        appliedRecords: serializeSettlementLogRecords(matched),
        appliedAt: new Date().toISOString(),
        totalDeliveryAmount: matched.reduce((sum, row) => sum + Math.abs(Number(row.hourlyInsurance || 0)), 0)
      });
      await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());
      setSettlementHistoryDay('baemin', log.period);
      renderBaeminHourlyInsuranceUploadLogs();
      renderSettlements();
      showToast(`배민 시간제보험 ${matched.length}명 재반영 완료`);
    } catch (error) {
      console.error('[BREM] baemin hourly insurance reapply failed:', error);
      showToast(error.message || '재반영에 실패했습니다.');
    }
  }

  function clearBaeminHourlyInsuranceLogsForSelectedWeek() {
    const dayKey = ensureBaeminHourlyInsuranceLogDay();
    const rows = BremStorage.settlementUploadLogs.getFiltered({
      kind: 'hourly_insurance',
      platform: 'baemin',
      period: dayKey
    });
    if (!rows.length) {
      showToast('선택한 정산일 시간제보험 기록이 없습니다.');
      return;
    }
    const appliedCount = rows.filter(item => item.status === 'applied').length;
    const rangeLabel = formatDate(dayKey);
    const confirmMessage = appliedCount > 0
      ? `${rangeLabel} 배민 시간제보험 기록 ${rows.length}건을 전체 삭제할까요?\n반영된 ${appliedCount}건의 시간제보험 금액도 0으로 되돌립니다.`
      : `${rangeLabel} 배민 시간제보험 기록 ${rows.length}건을 전체 삭제할까요?`;
    if (!window.confirm(confirmMessage)) return;

    void (async () => {
      try {
        await BremStorage.ensureSectionLoaded?.('settlements');
        const result = await BremStorage.settlementUploadLogs.removeHourlyInsuranceByWeekAsync(weekStartKey(dayKey), 'baemin', { period: dayKey });
        if (state.settlementUploadLogDetailId && rows.some(item => item.id === state.settlementUploadLogDetailId)) {
          hideSettlementUploadLogDetail();
        }
        showToast(
          result.appliedCount > 0
            ? `시간제보험 기록 ${result.removed}건 삭제 · 반영 ${result.appliedCount}건 금액 초기화`
            : `시간제보험 기록 ${result.removed}건 삭제`
        );
        renderBaeminHourlyInsuranceUploadLogs();
        renderSettlements();
      } catch (error) {
        console.error('[BREM] baemin hourly insurance week clear failed:', error);
        showToast(error.message || '삭제에 실패했습니다.');
        renderBaeminHourlyInsuranceUploadLogs();
        renderSettlements();
      }
    })();
  }

  function reapplyBaeminHourlyInsuranceLogsForSelectedWeek() {
    const dayKey = ensureBaeminHourlyInsuranceLogDay();
    const logs = BremStorage.settlementUploadLogs.getFiltered({
      kind: 'hourly_insurance',
      platform: 'baemin',
      period: dayKey
    }).filter(canReapplyBaeminHourlyInsuranceLog);
    if (!logs.length) {
      showToast('선택한 정산일에 재반영할 시간제보험 데이터가 없습니다.');
      return;
    }
    if (!window.confirm(`${formatDate(dayKey)} 시간제보험 ${logs.length}건을 저장 데이터로 재반영할까요?`)) return;
    void (async () => {
      for (const log of logs) {
        await reapplyBaeminHourlyInsuranceLog(log.id);
      }
    })();
  }

  async function applyBaeminHourlyInsurancePreview() {
    const preview = state.baeminHourlyInsurancePreview;
    if (!preview?.matched?.length) {
      showToast('반영할 매칭 데이터가 없습니다.');
      return;
    }
    if (!preview.period) {
      showToast('정산일이 없어 반영할 수 없습니다.');
      return;
    }

    const applyBtn = $('#baeminHourlyInsuranceApplyBtn');
    if (applyBtn) {
      applyBtn.disabled = true;
      applyBtn.textContent = '반영 중…';
    }

    try {
      await BremStorage.ensureSectionLoaded?.('settlements');
      const records = preview.matched.map(record => ({
        driverId: record.driverId,
        riderId: record.baeminId || record.riderId || '',
        hourlyInsurance: Math.abs(Number(record.hourlyInsurance || 0))
      }));
      const write = () => BremStorage.settlements.upsertHourlyInsuranceBatch({
        period: preview.period,
        platform: 'baemin',
        records
      });
      if (window.BremPerf?.runSave) {
        await window.BremPerf.runSave('settlements.baeminHourlyInsurance', { write });
      } else {
        await write();
      }

      await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());
      const appliedRecords = serializeSettlementLogRecords(preview.matched);
      const logPatch = {
        status: 'applied',
        matchedRecords: appliedRecords,
        appliedRecords,
        unmatchedRecords: serializeSettlementLogRecords(preview.unmatched || []),
        matchedCount: appliedRecords.length,
        unmatchedCount: Number(preview.unmatched?.length || 0),
        totalDeliveryAmount: Number(preview.totalHourlyInsurance || 0),
        totalHourlyInsurance: Number(preview.totalHourlyInsurance || 0),
        fileName: preview.fileName || '',
        appliedAt: new Date().toISOString()
      };
      if (preview.uploadLogId) {
        BremStorage.settlementUploadLogs.update(preview.uploadLogId, logPatch);
      } else {
        recordBaeminHourlyInsuranceUploadLog({
          fileName: preview.fileName || '',
          period: preview.period,
          ...logPatch
        });
      }
      setSettlementHistoryDay('baemin', preview.period);
      setBaeminHourlyInsuranceLogDay(preview.period);
      clearBaeminHourlyInsurancePreview();
      renderBaeminHourlyInsuranceUploadLogs();
      renderSettlements();
      showToast(`배민 시간제보험 ${preview.matched.length}명 · ${formatMoney(preview.totalHourlyInsurance || 0)} 반영 완료`);
    } catch (error) {
      console.error('[BREM] baemin hourly insurance apply failed:', error);
      showToast(error.message || '시간제보험 반영에 실패했습니다.');
    } finally {
      if (applyBtn) {
        applyBtn.disabled = false;
        applyBtn.textContent = '반영하기';
      }
    }
  }

  function applySettlementDateFromFilename(filename, platform) {
    const p = normalizePlatform(platform);
    const date = BremSettlementParser.parseSettlementDateFromFilename(filename);
    const periodInput = $(`#settlementPeriod-${p}`);
    const hint = $(`#settlementFileHint-${p}`);

    if (date && periodInput) {
      periodInput.value = date;
      if (hint) {
        hint.hidden = false;
        hint.textContent = `파일명에서 정산일 ${formatDate(date)} 자동 인식`;
      }
    } else if (hint) {
      hint.hidden = true;
      hint.textContent = '';
    }

    return date;
  }

  async function uploadSettlement(event, platform) {
    event.preventDefault();

    const p = normalizePlatform(platform);
    const fileInput = $(`#settlementFile-${p}`);
    const passwordInput = $(`#settlementPassword-${p}`);
    const periodInput = $(`#settlementPeriod-${p}`);
    const uploadBtn = $(`#settlementUploadBtn-${p}`);
    const file = fileInput?.files?.[0];

    if (!file) {
      showToast('정산표 파일을 선택해주세요.');
      return;
    }

    applySettlementDateFromFilename(file.name, p);

    uploadBtn.disabled = true;
    uploadBtn.textContent = '기사 목록 불러오는 중...';

    try {
      // 부분 로드·캐시만 쓰면 등록 기사도 미매칭으로 뜬다 — 서버에서 전원 다시 불러온다.
      const loaded = await loadAllDriversForSettlementUpload();
      if (!loaded.ok) {
        showToast(loaded.message || '기사 목록을 불러오지 못했습니다.');
        return;
      }
      const { driverLoad, driverList } = loaded;
      if (!confirmProceedIfSettlementDriversPartial(driverLoad, driverList)) {
        showToast('업로드를 취소했습니다. 기사 목록이 전원 로드된 뒤 다시 시도하세요.');
        return;
      }

      uploadBtn.textContent = '정산서 처리 중...';
      const result = await BremSettlementParser.parseSettlementFile({
        file,
        password: String(passwordInput?.value || '').trim(),
        period: periodInput?.value || BremSettlementParser.parseSettlementDateFromFilename(file.name) || '',
        formatId: BremPlatforms.settlementFormatId(p),
        drivers: driverList.map(driver => ({
          id: driver.id,
          name: driver.name,
          phone: driver.phone || '',
          baeminId: driver.baeminId || '',
          coupangId: window.BremDriverUtils?.getErpCoupangId?.(driver)
            || driver.coupangId
            || driver.coupangLoginId
            || driver.loginId
            || ''
        }))
      });

      const period = result.period || periodInput?.value || '';
      if (!period) {
        showToast('정산일을 찾지 못했습니다. 파일명 끝에 YYYYMMDD 형식(예: _20260610)을 사용해주세요.');
        return;
      }

      const holidayWarn = window.BremSettlementHoliday?.dailyPeriodWarning?.(period, p);
      if (holidayWarn && !window.confirm(
        `${holidayWarn}\n\n이 날짜가 정말 운행일(다음 주 수요일 등)이면 확인을 누르세요.\n지급일로 올리면 다음 주 일정산에 섞입니다.`
      )) {
        showToast('업로드를 취소했습니다. 일정산 정산일은 운행일로 올리세요.');
        return;
      }

      if (periodInput) periodInput.value = period;
      setSettlementWeekFilters(p, period);
      setSettlementHistoryDay(p, period);

      state.settlementPreviewByPlatform[p] = {
        period,
        platform: p,
        sourceFileName: file.name,
        totalRows: result.totalRows,
        totalDeliveries: result.totalDeliveries || 0,
        totalRiders: result.totalRiders || result.totalRows,
        totalDeliveryAmount: result.totalDeliveryAmount || 0,
        matched: result.matched,
        unmatched: result.unmatched,
        payrollDailyEligible: readSettlementPayrollDailyEligibleCheckbox(p)
      };

      const uploadLog = recordDailySettlementUploadLog(p, {
        fileName: file.name,
        period,
        status: 'uploaded',
        matchedCount: result.matched.length,
        unmatchedCount: result.unmatched.length,
        totalDeliveryAmount: result.totalDeliveryAmount || 0,
        matchedRecords: result.matched,
        unmatchedRecords: result.unmatched
      });
      state.settlementPreviewByPlatform[p].uploadLogId = uploadLog.id;
      await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());

      if (result.unmatched.length) {
        saveSettlementUnmatched({
          period,
          records: result.unmatched,
          sourceFileName: file.name,
          platform: p
        });
      } else {
        BremStorage.settlementUnmatched.clearByPeriod(period, p);
      }

      renderSettlements();
      const selectedCallFeeUnit = await requestSettlementPreviewCallFeeUnit(p);
      let outsideHint = '';
      if (p === 'coupang' && window.BremOutsideCall?.outsideCallTargetFile?.(file.name) === true) {
        const countOutside = window.BremCallFeeDialog?.takeOutsideCount?.() === true;
        let summary = result.outsideSummary;
        if (window.BremSettlementParser?.readCoupangOutsideCallSums) {
          uploadBtn.textContent = '권외 지역 계산 중...';
          try {
            const region = summary?.region
              || window.BremOutsideCall?.parseDailyFileRegion?.(file.name)
              || null;
            const stored = region
              ? window.BremStorage?.outsideCallRegions?.get?.(region.city, region.region)
              : null;
            const bordered = await window.BremSettlementParser.readCoupangOutsideCallSums(
              new Uint8Array(await file.arrayBuffer()),
              String(passwordInput?.value || '').trim(),
              { keywordMode: true, keywords: stored, region, border: true }
            );
            if (bordered) {
              bordered.region = region;
              summary = bordered;
            }
          } catch (error) {
            console.warn('[BREM] 권외 테두리 계산을 넘기고 키워드로 집계했습니다.', error?.message || error);
          }
        }
        if (state.settlementPreviewByPlatform[p]) {
          state.settlementPreviewByPlatform[p].outsideByName = summary?.byName || null;
          state.settlementPreviewByPlatform[p].outsideReady = !!summary?.ready;
        }
        const ready = !!(countOutside && summary?.ready);
        stampShownOutsideCounts(result.matched, summary);
        stampShownOutsideCounts(result.unmatched, summary);
        window.BremSettlementParser?.applyOutsideCallChoice?.(result.matched, summary, ready);
        window.BremSettlementParser?.applyOutsideCallChoice?.(result.unmatched, summary, ready);
        if (state.settlementPreviewByPlatform[p]) {
          state.settlementPreviewByPlatform[p].matched = result.matched;
          state.settlementPreviewByPlatform[p].unmatched = result.unmatched;
          state.settlementPreviewByPlatform[p].countOutside = ready;
        }
        if (uploadLog?.id && BremStorage.settlementUploadLogs?.update) {
          BremStorage.settlementUploadLogs.update(uploadLog.id, {
            matchedRecords: serializeSettlementLogRecords(result.matched),
            unmatchedRecords: serializeSettlementLogRecords(result.unmatched)
          });
        }
        outsideHint = ready
          ? ' · 권외 카운팅 반영'
          : (countOutside ? ' · 권역 키워드(시·구·동)가 없어 권외를 세지 않음' : ' · 권외는 미리보기만');
        renderSettlementPreview(p);
      }
      if (selectedCallFeeUnit != null && result.unmatched.length) {
        saveSettlementUnmatched({
          period,
          records: result.unmatched,
          sourceFileName: file.name,
          platform: p,
          callFeeUnit: selectedCallFeeUnit
        });
        await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());
      }
      const unmatchedHint = result.unmatched.length
        ? ` · 미매칭 ${result.unmatched.length}명은 「미매칭 매칭하기」로 처리하세요`
        : '';
      const callFeeHint = selectedCallFeeUnit == null
        ? ' · 콜수수료 설정 후 반영할 수 있습니다'
        : ` · 콜수수료 ${selectedCallFeeUnit.toLocaleString('ko-KR')}원/콜`;
      if (isBaeminSettlementPlatform(p)) {
        const skip = result.skippedBaeminRows;
        const excluded = skip
          ? Number(skip.emptyStoreArrival || 0)
            + Number(skip.emptyColumnV || 0)
            + Number(skip.invalidAmount || 0)
            + Number(skip.otherInvalid || 0)
          : 0;
        const fieldSkip = skip
          ? Number(skip.emptyStoreArrival || 0) + Number(skip.emptyColumnV || 0)
          : 0;
        const skipLabel = excluded > 0
          ? ` · 무효행 제외 ${excluded}건${fieldSkip > 0 ? `(U·V 빈칸 등 ${fieldSkip}건)` : ''}`
          : '';
        showToast(`${platformLabel(p)} 미리보기 · 유효 배달 ${result.totalDeliveries || 0}건 · 라이더 ${result.totalRiders || result.totalRows}명 · 매칭 ${result.matched.length}명${skipLabel}${unmatchedHint}${callFeeHint}`);
      } else {
        showToast(`${platformLabel(p)} 미리보기 준비 · 매칭 ${result.matched.length}명 / 실패 ${result.unmatched.length}명${unmatchedHint}${callFeeHint}${outsideHint}`);
      }
    } catch (error) {
      showToast(error.message || '정산표를 처리하지 못했습니다.');
    } finally {
      uploadBtn.disabled = false;
      uploadBtn.textContent = '업로드 및 미리보기';
    }
  }

  function settlementUploadLogApplicableRecords(log) {
    const source = (log?.matchedRecords?.length ? log.matchedRecords : log?.appliedRecords) || [];
    return source.filter(record => String(record.driverId || '').trim());
  }

  function canReapplySettlementUploadLog(log) {
    if (!log || log.kind !== 'daily') return false;
    return settlementUploadLogApplicableRecords(log).length > 0;
  }

  function settlementUploadLogPayrollEligible(log) {
    const records = settlementUploadLogApplicableRecords(log);
    if (!records.length) return false;
    const period = String(log.period || '').slice(0, 10);
    const platform = normalizePlatform(log.platform);
    const api = BremStorage?.payrollDailySettlement;
    if (!api?.isSettlementPayrollDailyEligible) return true;
    return records.every(row => api.isSettlementPayrollDailyEligible(
      api.settlementRowId?.(row.driverId, period, platform) || `${row.driverId}-${period}-${platform}`
    ));
  }

  function readSettlementPayrollDailyEligibleCheckbox(platform) {
    const el = $(`#settlementPayrollDailyEligible-${normalizePlatform(platform)}`);
    return el ? el.checked === true : false;
  }

  function readSettlementCallFeeUnit(platform) {
    const el = $(`#settlementCallFeeUnit-${normalizePlatform(platform)}`);
    if (!el || el.value === '') return null;
    const numeric = Number(el.value);
    if (!Number.isFinite(numeric) || numeric < 0 || !Number.isInteger(numeric)) return null;
    return numeric;
  }

  function settlementPreviewTotalCalls(preview) {
    return [...(preview?.matched || []), ...(preview?.unmatched || [])]
      .reduce((sum, row) => sum + Math.max(0, Number(row.orderCount || 0)), 0);
  }

  function setSettlementPreviewCallFeeUnit(platform, unit) {
    const p = normalizePlatform(platform);
    const preview = state.settlementPreviewByPlatform[p];
    const normalized = window.BremCallFeeDialog?.normalizeUnit?.(unit);
    if (!preview || normalized == null) return null;
    preview.callFeeUnit = normalized;
    const input = $(`#settlementCallFeeUnit-${p}`);
    if (input) input.value = String(normalized);
    if (preview.uploadLogId) {
      BremStorage.settlementUploadLogs.update(preview.uploadLogId, { callFeeUnit: normalized });
    }
    renderSettlementPreview(p);
    return normalized;
  }

  async function requestSettlementPreviewCallFeeUnit(platform) {
    const p = normalizePlatform(platform);
    const preview = state.settlementPreviewByPlatform[p];
    if (!preview || !window.BremCallFeeDialog?.open) return null;
    const current = preview.callFeeUnit ?? readSettlementCallFeeUnit(p);
    const unit = await window.BremCallFeeDialog.open({
      kind: 'daily',
      platform: p,
      fileName: preview.sourceFileName,
      period: preview.period,
      totalCalls: settlementPreviewTotalCalls(preview),
      initialValue: current
    });
    if (unit == null) return null;
    const saved = setSettlementPreviewCallFeeUnit(p, unit);
    await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());
    return saved;
  }

  function clearSettlementCallFeeUnit(platform) {
    const el = $(`#settlementCallFeeUnit-${normalizePlatform(platform)}`);
    if (el) el.value = '';
  }

  function syncSettlementPayrollPreviewBadge(platform) {
    const p = normalizePlatform(platform);
    const badge = $(`#settlementPayrollPreviewBadge-${p}`);
    if (!badge) return;
    const preview = state.settlementPreviewByPlatform[p];
    const eligible = preview
      ? preview.payrollDailyEligible === true
      : readSettlementPayrollDailyEligibleCheckbox(p);
    if (eligible) {
      badge.textContent = '급여 일정산 반영';
      badge.classList.add('is-on');
      badge.classList.remove('is-off');
    } else {
      badge.textContent = '급여 일정산 미반영';
      badge.classList.add('is-off');
      badge.classList.remove('is-on');
    }
  }

  async function applyDailySettlementFromLogData(platform, options = {}) {
    const p = normalizePlatform(platform);
    const period = String(options.period || '').slice(0, 10);
    const matched = Array.isArray(options.matched) ? options.matched : [];
    const unmatched = Array.isArray(options.unmatched) ? options.unmatched : [];
    const sourceFileName = options.sourceFileName || '';
    const uploadLogId = options.uploadLogId || '';
    const forceReapply = options.forceReapply === true;
    const clearPreview = options.clearPreview === true;
    const skipRender = options.skipRender === true;
    const silent = options.silent === true;
    const payrollDailyEligible = options.payrollDailyEligible === true;
    const callFeeUnit = options.callFeeUnit != null && options.callFeeUnit !== ''
      ? Math.max(0, Math.round(Number(options.callFeeUnit) || 0))
      : undefined;
    const totalDeliveryAmount = Number(
      options.totalDeliveryAmount
      ?? matched.reduce((sum, row) => sum + settlementAmountValue(row), 0)
    );

    if (!matched.length) {
      if (!silent) showToast('반영할 매칭 데이터가 없습니다.');
      return { ok: false };
    }
    if (!period) {
      if (!silent) showToast('정산일이 없어 반영할 수 없습니다.');
      return { ok: false };
    }

    const appliedRecords = serializeSettlementLogRecords(matched);
    const contentHash = BremStorage.settlementUploadLogs.buildContentHash(p, period, appliedRecords);

    if (!forceReapply) {
      const duplicateCheck = BremStorage.settlementUploadLogs.isDuplicateApply({
        platform: p,
        period,
        contentHash,
        records: appliedRecords,
        excludeLogId: uploadLogId
      });

      if (duplicateCheck.duplicate) {
        let missingSaved = [];
        try {
          const savedRows = await fetchDailySettlementSavedRows(period, p);
          const savedIds = new Set((savedRows || []).map(row => String(row.driver_id || '').trim()).filter(Boolean));
          missingSaved = settlementRecordsRequiringSave(appliedRecords)
            .filter(record => !savedIds.has(String(record.driverId || '').trim()));
        } catch (error) {
          console.warn('[BREM] duplicate settlement recheck skipped:', error?.message || error);
        }
        if (missingSaved.length) {
          if (!silent) {
            showToast(`이미 반영된 파일이지만 저장 누락 ${missingSaved.length}명이 있어 다시 반영합니다.`);
          }
        } else {
          const duplicatePatch = {
            status: 'duplicate_skipped',
            contentHash,
            matchedRecords: appliedRecords,
            appliedRecords,
            unmatchedRecords: serializeSettlementLogRecords(unmatched),
            unmatchedCount: unmatched.length,
            totalDeliveryAmount,
            totalOrderCount: appliedRecords.reduce((sum, row) => sum + Number(row.orderCount || 0), 0),
            matchedCount: appliedRecords.length,
            fileName: sourceFileName,
            appliedAt: new Date().toISOString(),
            duplicateOfLogId: duplicateCheck.existingLog?.id || '',
            skipReason: '동일 파일이 이미 반영된 업로드 기록이 있습니다.'
          };

          if (uploadLogId) {
            BremStorage.settlementUploadLogs.update(uploadLogId, duplicatePatch);
          } else {
            recordDailySettlementUploadLog(p, {
              fileName: sourceFileName,
              period,
              ...duplicatePatch
            });
          }

          try {
            await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());
            setSettlementWeekFilters(p, period);
            if (clearPreview) clearSettlementPreview(p);
            renderSettlements();
            renderSettlementUploadLogs(p);
            renderCalls();
            showToast('동일한 파일이 이미 반영되어 있어 중복 적용을 건너뛰었습니다.');
          } catch (error) {
            console.error('[BREM] settlement duplicate skip save failed:', error);
            showToast(error.message || '중복 기록 저장에 실패했습니다.');
          }
          return { ok: false, duplicate: true };
        }
      }
    }

    try {
      await BremStorage.ensureSectionLoaded?.('settlements');

      const toWriteRecord = record => ({
        driverId: record.driverId,
        driverName: record.driverName || record.name || '',
        riderId: record.riderId || '',
        orderCount: record.orderCount,
        hourlyInsurance: Math.abs(Number(record.hourlyInsurance || 0)),
        // 공제기준금액(쿠팡 AC열)을 빼면 0으로 저장되어 원천세가 정산금액 기준으로 계산된다.
        // → 실지급액이 부풀고 초과출금으로 이어진다. 반드시 같이 넘긴다.
        deductionBase: Math.abs(Number(record.deductionBase || 0)),
        deliveryAmount: settlementAmountValue(record),
        settlementAmount: settlementAmountValue(record),
        ...(record.deliveryDistanceM != null && record.deliveryDistanceM !== ''
          ? { deliveryDistanceM: Math.max(0, Math.round(Number(record.deliveryDistanceM) || 0)) }
          : {}),
        ...(record.outsideCallCount != null && record.outsideCallCount !== ''
          ? { outsideCallCount: Math.max(0, Math.round(Number(record.outsideCallCount) || 0)) }
          : {})
      });
      let verifyResult = null;
      let mergedDrivers = [];

      await window.BremPerf?.runSave?.(`settlements.apply.${p}`, {
        write: async () => {
          // 같은 날 다른 지역 파일에도 있는 기사는 그 파일 몫을 더해 합계로 저장한다(덮어쓰기 방지).
          const merged = await BremStorage.settlements.mergeDailyFileShares({
            period,
            platform: p,
            records: matched.map(toWriteRecord),
            excludeFileName: sourceFileName,
            excludeLogId: uploadLogId
          });
          const writeRecords = merged.records;
          mergedDrivers = merged.mergedDrivers;
          const writeResult = await BremStorage.settlements.upsertBatch({
            period,
            platform: p,
            callFeeUnit,
            records: writeRecords
          });
          await BremStorage.awaitPersist?.(writeResult);

          const required = settlementRecordsRequiringSave(writeRecords);
          let missing = [];
          if (required.length) {
            let savedRows = await fetchDailySettlementSavedRows(period, p);
            missing = missingSettlementRecords(required, savedRows);
            if (missing.length) {
              const retryResult = await BremStorage.settlements.upsertBatch({
                period,
                platform: p,
                callFeeUnit,
                records: missing
              });
              await BremStorage.awaitPersist?.(retryResult);
              savedRows = await fetchDailySettlementSavedRows(period, p);
              missing = missingSettlementRecords(required, savedRows);
            }
          }
          const verified = missing.length === 0;
          verifyResult = { verified, missing };

          BremStorage.payrollDailySettlement?.setPayrollDailyEligibleForRecords?.({
            period,
            platform: p,
            records: matched,
            eligible: payrollDailyEligible
          });
          await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());

          const applyPatch = {
            status: verified ? 'applied' : 'applied_gap',
            appliedAt: new Date().toISOString(),
            matchedCount: matched.length,
            unmatchedCount: unmatched.length,
            fileName: sourceFileName,
            contentHash,
            matchedRecords: appliedRecords,
            appliedRecords,
            unmatchedRecords: serializeSettlementLogRecords(unmatched),
            totalDeliveryAmount,
            totalOrderCount: appliedRecords.reduce((sum, row) => sum + Number(row.orderCount || 0), 0),
            duplicateOfLogId: '',
            skipReason: verified
              ? ''
              : `저장 누락 ${missing.length}명 (${missing.slice(0, 8).map(settlementRecordLabel).join(', ')}${missing.length > 8 ? '…' : ''}) · 재저장 후에도 반영되지 않았습니다`,
            payrollDailyEligible,
            callFeeUnit
          };

          if (uploadLogId) {
            BremStorage.settlementUploadLogs.update(uploadLogId, applyPatch);
          } else {
            recordDailySettlementUploadLog(p, {
              fileName: sourceFileName,
              period,
              ...applyPatch
            });
          }

          if (unmatched.length) {
            saveSettlementUnmatched({
              period,
              records: unmatched,
              sourceFileName,
              platform: p,
              callFeeUnit
            });
          } else {
            BremStorage.settlementUnmatched.clearByPeriod(period, p);
          }

          await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());
          await BremStorage.refetchDataKey?.(BremStorage.STORAGE_KEYS.calls);
          await BremStorage.refetchDataKey?.(BremStorage.STORAGE_KEYS.settlements);
        },
        render: () => {
          if (skipRender) return;
          setSettlementWeekFilters(p, period);
          setSettlementHistoryDay(p, period);
          if (clearPreview) clearSettlementPreview(p);
          renderSettlements();
          renderSettlementUploadLogs(p);
          renderCalls();
          if (state.currentSection === 'dashboard') renderDashboard();
          if (uploadLogId && state.settlementUploadLogDetailId === uploadLogId) {
            renderSettlementUploadLogDetail(uploadLogId);
          }
        }
      });

      if (!verifyResult) {
        return { ok: false, verified: false, gap: 0, count: matched.length };
      }
      if (!silent && !verifyResult.verified) {
        const names = verifyResult.missing.slice(0, 6).map(settlementRecordLabel).join(', ');
        showToast(`저장 대조 실패 · ${verifyResult.missing.length}명 누락 (${names}). 반영완료로 표시하지 않았습니다.`);
      }
      if (!skipRender) {
        try {
          await reconcileSettlementDay(p, { period });
        } catch (verifyError) {
          console.warn('[BREM] settlement day verify skipped:', verifyError?.message || verifyError);
        }
      }
      return {
        ok: verifyResult.verified,
        verified: verifyResult.verified,
        gap: verifyResult.missing.length,
        missingNames: verifyResult.missing.map(settlementRecordLabel),
        mergedDrivers,
        count: matched.length
      };
    } catch (error) {
      console.error('[BREM] settlement apply failed:', error);
      showToast(error.message || '일정산 반영 저장에 실패했습니다. 다시 시도하세요.');
      return { ok: false, error };
    }
  }

  // 이미 반영된 일정산을 재업로드 없이 급여 일정산(출금)에 포함/제외 토글
  async function toggleSettlementUploadLogPayrollEligible(logId) {
    const log = BremStorage.settlementUploadLogs.getById(logId);
    if (!log || log.kind !== 'daily') {
      showToast('일정산 업로드 기록을 찾지 못했습니다.');
      return;
    }
    const records = settlementUploadLogApplicableRecords(log);
    if (!records.length) {
      showToast('저장된 매칭 데이터가 없습니다.');
      return;
    }
    const p = normalizePlatform(log.platform);
    const period = String(log.period || '').slice(0, 10);
    const nextEligible = !settlementUploadLogPayrollEligible(log);
    try {
      BremStorage.payrollDailySettlement.setPayrollDailyEligibleForRecords({
        period,
        platform: p,
        records,
        eligible: nextEligible
      });
      await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());
      renderSettlementUploadLogs(p);
      showToast(nextEligible
        ? `급여 일정산 포함 · ${records.length}명 (기사앱 출금가능금액에 반영)`
        : `급여 일정산 제외 · ${records.length}명`);
    } catch (error) {
      console.error('[BREM] toggle payroll eligible failed:', error);
      showToast(error.message || '급여 일정산 반영 상태 변경에 실패했습니다.');
    }
  }

  async function reapplySettlementUploadLog(logId) {
    const log = BremStorage.settlementUploadLogs.getById(logId);
    if (!log || log.kind !== 'daily') {
      showToast('업로드 기록을 찾지 못했습니다.');
      return;
    }

    const applicable = settlementUploadLogApplicableRecords(log);
    if (!applicable.length) {
      showToast('저장된 매칭 데이터가 없어 재반영할 수 없습니다.');
      return;
    }

    const p = normalizePlatform(log.platform);
    const period = String(log.period || '').slice(0, 10);
    const rangeLabel = formatDate(period);
    const confirmMessage = log.status === 'applied' || log.status === 'applied_gap'
      ? `${rangeLabel} ${platformLabel(p)} 저장 데이터 ${applicable.length}명을 다시 반영하시겠습니까?\n기존 콜수·일정산이 덮어씌워집니다.\n(엑셀 파일 없이 저장된 매칭 데이터만 사용합니다.)`
      : `${rangeLabel} ${platformLabel(p)} 저장 데이터 ${applicable.length}명을 반영하시겠습니까?\n(엑셀 파일 없이 저장된 매칭 데이터만 사용합니다.)`;
    if (!window.confirm(confirmMessage)) return;

    try {
      await BremStorage.ensureSectionLoaded?.('settlements');
      await BremStorage.ensureSectionLoaded?.('calls');
      const result = await applyDailySettlementFromLogData(p, {
        period,
        matched: applicable,
        unmatched: log.unmatchedRecords || [],
        sourceFileName: log.fileName || '',
        uploadLogId: log.id,
        forceReapply: true,
        payrollDailyEligible: settlementUploadLogPayrollEligible(log),
        callFeeUnit: log.callFeeUnit,
        totalDeliveryAmount: Number(log.totalDeliveryAmount || 0)
      });
      if (result.ok) {
        invalidateCallStatsIndex();
        showToast(`${platformLabel(p)} 일정산 ${result.count}건을 저장 데이터로 재반영했습니다. · 저장 대조 일치`);
      }
    } catch (error) {
      console.error('[BREM] settlement reapply failed:', error);
      showToast(error.message || '재반영 저장에 실패했습니다.');
    }
  }

  async function editSettlementUploadLogCallFee(logId) {
    const log = BremStorage.settlementUploadLogs.getById(logId);
    const applicable = settlementUploadLogApplicableRecords(log);
    if (!log || log.kind !== 'daily' || !applicable.length) {
      showToast('수수료를 수정할 일정산 저장 데이터를 찾지 못했습니다.');
      return;
    }
    const p = normalizePlatform(log.platform);
    const period = String(log.period || '').slice(0, 10);
    const unit = await window.BremCallFeeDialog?.open?.({
      kind: 'daily',
      platform: p,
      fileName: log.fileName || '',
      period,
      totalCalls: Number(log.totalOrderCount || applicable.reduce(
        (sum, row) => sum + Number(row.orderCount || 0),
        0
      )),
      initialValue: resolveDailyLogCallFeeUnit(log)
    });
    if (unit == null) return;

    const result = await applyDailySettlementFromLogData(p, {
      period,
      matched: applicable,
      unmatched: log.unmatchedRecords || [],
      sourceFileName: log.fileName || '',
      uploadLogId: log.id,
      forceReapply: true,
      payrollDailyEligible: settlementUploadLogPayrollEligible(log),
      callFeeUnit: unit,
      totalDeliveryAmount: Number(log.totalDeliveryAmount || 0)
    });
    if (!result.ok) return;

    invalidateCallStatsIndex();
    renderSettlementUploadLogs(p);
    if (state.settlementUploadLogDetailId === log.id) {
      renderSettlementUploadLogDetail(log.id);
    }
    showToast(
      `${platformLabel(p)} ${formatDate(period)} 콜수수료를 `
      + `${Number(unit).toLocaleString('ko-KR')}원/콜로 수정해 급여에 재반영했습니다.`
    );
  }

  // 미매칭 내역만 현재 등록기사(배민ID·이름) 기준으로 다시 매칭해 반영한다.
  // 기존 매칭분은 그대로 두고, 새로 매칭된 기사만 추가한다. (출금기록은 건드리지 않음)
  async function retrySettlementUploadLogMatching(logId) {
    const log = BremStorage.settlementUploadLogs.getById(logId);
    if (!log || log.kind !== 'daily') {
      showToast('업로드 기록을 찾지 못했습니다.');
      return;
    }
    const unmatchedRecords = Array.isArray(log.unmatchedRecords) ? log.unmatchedRecords : [];
    if (!unmatchedRecords.length) {
      showToast('미매칭 내역이 없습니다.');
      return;
    }

    const p = normalizePlatform(log.platform);
    const period = String(log.period || '').slice(0, 10);
    const retryBtn = $('#settlementUploadLogDetailRetryMatch');
    if (retryBtn) { retryBtn.disabled = true; retryBtn.textContent = '기사 전체 불러오는 중…'; }

    try {
      const loaded = await loadAllDriversForSettlementUpload();
      if (!loaded.ok) {
        showToast(loaded.message || '기사 목록을 불러오지 못했습니다.');
        return;
      }
      await BremStorage.ensureSectionLoaded?.('calls');

      const driverList = loaded.driverList.map(driver => ({
        id: driver.id,
        name: driver.name,
        phone: driver.phone || '',
        baeminId: driver.baeminId || '',
        coupangId: window.BremDriverUtils?.getErpCoupangId?.(driver)
          || driver.coupangId
          || driver.coupangLoginId
          || driver.loginId
          || ''
      }));

      const format = SettlementFormats.getFormat(BremPlatforms.settlementFormatId(p));
      const { matched: newlyMatched, unmatched: stillUnmatched } =
        BremSettlementParser.matchDrivers(unmatchedRecords, driverList, format);

      if (!newlyMatched.length) {
        showToast(`새로 매칭된 기사가 없습니다. (미매칭 ${stillUnmatched.length}명) — 기사 ${isBaeminSettlementPlatform(p) ? '배민ID' : '쿠팡ID·이름'} 등록을 확인하세요.`);
        return;
      }

      const existingMatched = settlementUploadLogApplicableRecords(log);
      const mergedMatched = existingMatched.concat(newlyMatched);

      const result = await applyDailySettlementFromLogData(p, {
        period,
        matched: mergedMatched,
        unmatched: stillUnmatched,
        sourceFileName: log.fileName || '',
        uploadLogId: log.id,
        forceReapply: true,
        payrollDailyEligible: settlementUploadLogPayrollEligible(log),
        callFeeUnit: log.callFeeUnit,
        totalDeliveryAmount: mergedMatched.reduce((sum, row) => sum + settlementAmountValue(row), 0)
      });

      if (result.ok) {
        invalidateCallStatsIndex();
        showToast(`매칭 재시도 · ${newlyMatched.length}명 새로 매칭됨 (남은 미매칭 ${stillUnmatched.length}명)`);
        renderSettlementUploadLogDetail(log.id);
      }
    } catch (error) {
      console.error('[BREM] settlement retry match failed:', error);
      showToast(error.message || '매칭 재시도에 실패했습니다.');
    } finally {
      if (retryBtn) { retryBtn.disabled = false; retryBtn.textContent = '미매칭 매칭 재시도'; }
    }
  }

  async function applySettlementPreview(platform) {
    const p = normalizePlatform(platform);
    const preview = state.settlementPreviewByPlatform[p];
    if (!preview?.matched?.length) {
      showToast('반영할 매칭 데이터가 없습니다.');
      return;
    }

    if (!preview.period) {
      showToast('정산일이 없어 반영할 수 없습니다.');
      return;
    }

    let callFeeUnit = preview.callFeeUnit ?? readSettlementCallFeeUnit(p);
    if (callFeeUnit == null) {
      callFeeUnit = await requestSettlementPreviewCallFeeUnit(p);
      if (callFeeUnit == null) {
        showToast('콜수수료 단가를 확정해야 정산서를 반영할 수 있습니다.');
        return;
      }
    } else {
      callFeeUnit = setSettlementPreviewCallFeeUnit(p, callFeeUnit);
    }

    const applyBtn = $(`#settlementApplyBtn-${p}`);
    if (applyBtn) {
      applyBtn.disabled = true;
      applyBtn.textContent = '반영 중…';
    }

    try {
      const payrollDailyEligible = preview.payrollDailyEligible === true
        || readSettlementPayrollDailyEligibleCheckbox(p);
      const result = await applyDailySettlementFromLogData(p, {
        period: preview.period,
        matched: preview.matched,
        unmatched: preview.unmatched || [],
        sourceFileName: preview.sourceFileName || '',
        uploadLogId: preview.uploadLogId || '',
        forceReapply: false,
        clearPreview: true,
        payrollDailyEligible,
        callFeeUnit,
        totalDeliveryAmount: Number(preview.totalDeliveryAmount || 0)
      });
      if (result.ok) {
        clearSettlementCallFeeUnit(p);
        showToast(
          (payrollDailyEligible
            ? `${platformLabel(p)} 일정산 ${preview.matched.length}건 반영 · 매칭 기사 급여 일정산 포함`
            : `${platformLabel(p)} 일정산 ${preview.matched.length}건 반영 · 급여 일정산 미포함`)
          + ` · 콜수수료 ${callFeeUnit.toLocaleString('ko-KR')}원/콜 · 저장 대조 일치`
          + (result.mergedDrivers?.length
            ? ` · 같은 날 다른 파일과 합산 ${result.mergedDrivers.length}명 (${result.mergedDrivers.slice(0, 3).map(item => item.driverName || item.driverId).join(', ')}${result.mergedDrivers.length > 3 ? ' 외' : ''})`
            : '')
        );
      }
    } finally {
      if (applyBtn) {
        applyBtn.disabled = false;
        applyBtn.textContent = '반영하기';
      }
    }
  }

  function invalidateSectionRenders(sectionId) {
    if (sectionId) {
      sectionRenderFingerprints.delete(sectionId);
      return;
    }
    sectionRenderFingerprints.clear();
  }

  function getSectionRenderFingerprint(sectionId) {
    const driverQuery = state.driverSearchQuery.trim();
    const dashQuery = state.dashboardSearchQuery.trim();
    switch (sectionId) {
      case 'dashboard':
        return [
          'dashboard',
          dashboardMonth(),
          dashboardWeekStart(),
          dashQuery,
          drivers().length,
          calls().length,
          rejections().length,
          state.dashboardSort.key,
          state.dashboardSort.dir
        ].join('\0');
      case 'calls':
        return [
          'calls',
          driverQuery,
          calls().length,
          state.unifiedPlatform.calls,
          ...PLATFORMS.map(platform => callFilterDate(platform)),
          ...PLATFORMS.map(platform => callRecordsSearch(platform)),
          BremStorage.callEditLogs?.getAll?.().length || 0
        ].join('\0');
      case 'rejections':
        return [
          'rejections',
          driverQuery,
          rejections().length,
          state.unifiedPlatform.rejections,
          state.rejectionWeekByPlatform.coupang,
          state.rejectionWeekByPlatform.baemin,
          state.rejectionHistoryWeekByPlatform.coupang,
          state.rejectionHistoryWeekByPlatform.baemin,
          state.rejectionHistorySearchByPlatform.coupang,
          state.rejectionHistorySearchByPlatform.baemin
        ].join('\0');
      case 'targets':
        return [
          'targets',
          driverQuery,
          targets().length,
          weeklyTargets().length,
          $('#targetMonth')?.value || ''
        ].join('\0');
      case 'notices':
        return ['notices', notices().length, state.editingNoticeId].join('\0');
      case 'mission-results':
        return [
          'mission-results',
          drivers().length,
          calls().length,
          state.missionResultsSearchQuery.trim(),
          state.missionResultsSort.key,
          state.missionResultsSort.dir
        ].join('\0');
      case 'missions':
        return [
          'missions',
          drivers().length,
          calls().length,
          state.eventSettingsSearchQuery.trim(),
          state.eventSettingsSort.key,
          state.eventSettingsSort.dir
        ].join('\0');
      // 프로모션 적용은 개수가 같아도 주차·규칙 내용이 바뀔 수 있어 지문 생략.
      default:
        return '';
    }
  }

  function renderActiveSection(sectionId = state.currentSection, options = {}) {
    window.BremPerf?.time?.(`admin.renderSection:${sectionId}`);

    const force = options.force === true;
    if (!force) {
      const fingerprint = getSectionRenderFingerprint(sectionId);
      if (fingerprint && sectionRenderFingerprints.get(sectionId) === fingerprint) {
        updateDriverSearchStatus();
        applySectionEditPermissions();
        window.BremPerf?.timeEnd?.(`admin.renderSection:${sectionId}:skipped`);
        return;
      }
      if (fingerprint) {
        sectionRenderFingerprints.set(sectionId, fingerprint);
      }
    } else {
      sectionRenderFingerprints.delete(sectionId);
    }

    switch (sectionId) {
      case 'dashboard':
        renderDashboard();
        break;
      case 'status-analysis':
        window.BremStatusAnalysis?.render?.();
        break;
      case 'mission-results':
        renderMissionResults();
        break;
      case 'calls':
        renderCalls();
        break;
      case 'baemin-biz-status':
      case 'baemin-status':
        window.BremBaeminDeliveryStatusAdmin?.refresh?.(sectionId);
        break;
      case 'baemin-rider-hourly':
        window.BremBaeminRiderHourlyAdmin?.refresh?.();
        break;
      case 'coupang-status':
        window.BremCoupangStatusAdmin?.refresh?.();
        break;
      case 'coupang-rider-status':
        window.BremCoupangRiderStatusAdmin?.refresh?.();
        break;
      case 'rejections':
        renderRejections();
        break;
      case 'targets':
        renderTargets();
        break;
      case 'missions':
        renderMissions();
        break;
      case 'mission-management':
        window.BremAdminMissions?.render?.();
        break;
      case 'mission-assignment':
        window.BremAdminMissionAssignment?.render?.();
        break;
      case 'settlements':
        renderSettlements();
        break;
      case 'outside-call-regions':
        window.BremOutsideCallRegionsAdmin?.refresh?.();
        break;
      case 'promotions':
        renderPromotions();
        break;
      case 'friend-invite':
        window.BremFriendInviteAdmin?.refresh?.();
        break;
      case 'weekly-settlement':
        if (typeof BremWeeklySettlementAdmin !== 'undefined') BremWeeklySettlementAdmin.refresh('bro');
        break;
      case 'weekly-settlement-direct':
        if (typeof BremWeeklySettlementAdmin !== 'undefined') BremWeeklySettlementAdmin.refresh('direct');
        break;
      case 'promotion-apply':
        if (typeof BremPromotionApplyAdmin !== 'undefined') BremPromotionApplyAdmin.refresh();
        break;
      case 'promotion-settlement':
        if (typeof BremDirectAdjustmentAdmin !== 'undefined') {
          BremDirectAdjustmentAdmin.refresh(state.unifiedPlatform['promotion-settlement'] || 'baemin');
        }
        break;
      case 'settlement-result-direct':
        if (typeof BremSettlementResultDirect !== 'undefined') {
          BremSettlementResultDirect.refresh(state.unifiedPlatform['settlement-result-direct'] || 'baemin');
        }
        break;
      case 'final-deposit':
        // 최종입금은 쿠팡·배민을 한 표에서 합치므로 플랫폼 탭이 없다.
        if (typeof BremFinalDeposit !== 'undefined') BremFinalDeposit.refresh();
        break;
      case 'withdrawal-management':
        if (typeof BremWithdrawalManagementAdmin !== 'undefined') {
          void BremWithdrawalManagementAdmin.refresh();
        }
        break;
      case 'tax-management':
        if (typeof BremTaxManagementAdmin !== 'undefined') BremTaxManagementAdmin.refresh();
        break;
      case 'tax-invoice-management':
        if (typeof BremTaxInvoiceAdmin !== 'undefined') BremTaxInvoiceAdmin.refresh();
        break;
      case 'tax-invoice-monthly':
        if (typeof BremTaxInvoiceAdmin !== 'undefined') BremTaxInvoiceAdmin.refreshMonthly();
        break;
      case 'tax-invoice-weekly':
        if (typeof BremTaxInvoiceAdmin !== 'undefined') BremTaxInvoiceAdmin.refreshWeekly();
        break;
      case 'driver-management':
        window.BremDriverManagementAdmin?.refresh?.();
        break;
      case 'inactive-drivers':
        void window.BremInactiveDriversAdmin?.refresh?.();
        break;
      case 'notices':
        renderNotices();
        window.BremAdminPayrollNotices?.refresh?.();
        break;
      case 'urgent-missions':
        window.BremAdminUrgentMissions?.refresh?.();
        break;
      case 'rider-push':
        window.BremAdminRiderPush?.refresh?.();
        break;
      case 'rider-inquiries':
        renderRiderInquiries();
        break;
      case 'admin-account':
        renderAdminAccountSection();
        break;
      default:
        break;
    }

    updateDriverSearchStatus();
    applySectionEditPermissions();
    window.BremPerf?.timeEnd?.(`admin.renderSection:${sectionId}`);
  }

  function renderAll() {
    window.BremPerf?.time?.('admin.renderAll');
    invalidateCallStatsIndex();
    invalidateSectionRenders(state.currentSection);
    renderActiveSection(state.currentSection, { force: true });
    renderRiderPublishStatus();
    window.BremPerf?.timeEnd?.('admin.renderAll');
  }

  function handleDriverSearchChange() {
    updateDriverSearchStatus();
    invalidateDriverSelectCache();
    if (!state.driverSearchQuery.trim()) {
      resetDriverFormSelects();
    }
    if (DRIVER_SEARCH_SECTIONS.has(state.currentSection)) {
      refreshSelectsForSection(state.currentSection);
    }
    if (DRIVER_FILTERED_SECTIONS.has(state.currentSection)) {
      invalidateSectionRenders(state.currentSection);
      renderActiveSection(state.currentSection, { force: true });
    }
  }

  function handleDashboardSearchChange() {
    if (state.currentSection === 'dashboard') {
      invalidateSectionRenders('dashboard');
      renderActiveSection('dashboard', { force: true });
    }
  }

  const debouncedDriverSearchChange = window.BremPerf?.debounce
    ? window.BremPerf.debounce(handleDriverSearchChange, 180)
    : handleDriverSearchChange;

  const debouncedDashboardSearchChange = window.BremPerf?.debounce
    ? window.BremPerf.debounce(handleDashboardSearchChange, 180)
    : handleDashboardSearchChange;

  const debouncedRejectionHistorySearch = window.BremPerf?.debounce
    ? window.BremPerf.debounce((platform) => {
      renderRejectionHistoryRows(platform);
    }, 180)
    : (platform) => renderRejectionHistoryRows(platform);

  function resolveSectionNavigation(id) {
    const legacy = LEGACY_SECTION_MAP[id];
    if (legacy) {
      return { sectionId: legacy.section, platform: legacy.platform };
    }
    if (UNIFIED_SECTIONS[id]) {
      return {
        sectionId: id,
        platform: state.unifiedPlatform[id] || UNIFIED_SECTIONS[id].defaultPlatform
      };
    }
    return { sectionId: id, platform: null };
  }

  function setUnifiedPlatform(sectionId, platform) {
    const config = UNIFIED_SECTIONS[sectionId];
    if (!config) return;
    const normalized = normalizePlatform(platform);
    state.unifiedPlatform[sectionId] = normalized;
    const section = document.getElementById(sectionId);
    if (!section) return;
    section.querySelectorAll('.admin-platform-panel[data-platform]').forEach(panel => {
      panel.hidden = panel.dataset.platform !== normalized;
    });
    section.querySelectorAll(`[data-admin-platform-tab="${sectionId}"]`).forEach(button => {
      button.classList.toggle('active', button.dataset.platform === normalized);
    });
  }

  function runSectionModuleRefresh(sectionId) {
    let pendingRefresh = null;
    if (sectionId !== 'baemin-biz-status' && sectionId !== 'baemin-status') {
      window.BremBaeminDeliveryStatusAdmin?.stopPolling?.();
    }
    if (sectionId === 'data-backup' && window.BremDataBackupAdmin?.refresh) {
      window.BremDataBackupAdmin.refresh();
    }
    if (sectionId === 'admin-schedule' && window.BremAdminSchedule?.refresh) {
      window.BremAdminSchedule.refresh();
    }
    if (sectionId === 'work-requests' && window.BremAdminWorkRequests?.reload) {
      void window.BremAdminWorkRequests.reload();
    }
    if (sectionId === 'lease-management' && window.BremAdminLeaseMenus?.init) {
      void window.BremAdminLeaseMenus.init();
    }
    if (sectionId === 'lease-management' && window.BremAdminLease?.refresh) {
      const filter = window.__leaseFilterOnOpen;
      window.__leaseFilterOnOpen = null;
      void window.BremAdminLease.refresh(filter ? { filter } : {});
    }
    if (sectionId === 'revenue-management' && window.BremAdminRevenue?.refresh) {
      window.BremAdminRevenue.refresh();
    }
    if (sectionId === 'payroll-slips' && window.BremAdminPayrollSlips?.refresh) {
      void window.BremAdminPayrollSlips.refresh();
    }
    if (sectionId === 'payroll-slip-search' && window.BremAdminPayrollSlipSearch?.refresh) {
      void window.BremAdminPayrollSlipSearch.refresh();
    }
    if (sectionId === 'payroll-daily-settlement' && window.BremAdminPayrollDailySettlement?.refresh) {
      void window.BremAdminPayrollDailySettlement.refresh();
    }
    if (sectionId === 'mission-management' && window.BremAdminMissions?.refresh) {
      pendingRefresh = window.BremAdminMissions.refresh({ force: false });
    }
    if (sectionId === 'mission-assignment' && window.BremAdminMissionAssignment?.refresh) {
      void window.BremAdminMissionAssignment.refresh();
    }
    if (sectionId === 'mission-forecast' && window.BremAdminMissionForecast?.refresh) {
      pendingRefresh = window.BremAdminMissionForecast.refresh();
    }
    if (sectionId === 'mission-adjust' && window.BremAdminMissionAdjust?.refresh) {
      pendingRefresh = window.BremAdminMissionAdjust.refresh();
    }
    if (sectionId === 'baemin-biz-status' || sectionId === 'baemin-status') {
      void window.BremBaeminDeliveryStatusAdmin.refresh(sectionId);
    }
    if (sectionId === 'coupang-status' && window.BremCoupangStatusAdmin?.refresh) {
      void window.BremCoupangStatusAdmin.refresh();
    }
    if (sectionId === 'coupang-rider-status' && window.BremCoupangRiderStatusAdmin?.refresh) {
      void window.BremCoupangRiderStatusAdmin.refresh();
    }
    if (sectionId === 'contribution' && window.BremContributionAdmin?.refresh) {
      void window.BremContributionAdmin.refresh();
    } else {
      window.BremContributionAdmin?.stopLiveWatch?.();
    }
    return pendingRefresh;
  }

  function finishSectionNavigation(sectionId) {
    const pendingRefresh = runSectionModuleRefresh(sectionId);
    if (DRIVER_SEARCH_SECTIONS.has(sectionId)) {
      refreshSelectsForSection(sectionId);
    }
    // 미션관리는 refresh()가 표를 그린다. 여기서 render()를 또 호출하면 같은 표를 두 번 그린다.
    if (sectionId === 'mission-management') {
      void Promise.resolve(pendingRefresh).finally(() => {
        if (state.currentSection === 'mission-management') applySectionEditPermissions();
      });
      return;
    }
    renderActiveSection(sectionId);
  }

  function scheduleSectionNavigationFinish(sectionId) {
    if (pendingSectionNavRaf) {
      cancelAnimationFrame(pendingSectionNavRaf);
    }
    pendingSectionNavRaf = requestAnimationFrame(() => {
      pendingSectionNavRaf = 0;
      finishSectionNavigation(sectionId);
    });
  }

  async function showSection(id, options = {}) {
    const nav = resolveSectionNavigation(id);
    const sectionId = nav.sectionId;

    if (!canAccessAdminSection(sectionId)) {
      showToast('접근 권한이 없는 메뉴입니다.');
      return;
    }

    state.currentSection = sectionId;
    // [동시작업] 섹션 진입 시 진입 로직이 이미 최신 데이터를 받으므로, 폴링 기준선을
    // 비워 다음 틱에 다시 잡게 한다. (재진입 시 가짜 "변경됨" 토스트/이중 리프레시 방지)
    const enteringCollabKind = settlementCollabKindFor(sectionId);
    if (enteringCollabKind) {
      delete settlementRevisions[enteringCollabKind];
      window.setTimeout(() => { void watchSettlementCollab({ announce: false }); }, 1500);
    }
    updateDriverSearchBarVisibility(sectionId);
    $$('.section').forEach(section => section.classList.toggle('active', section.id === sectionId));
    $$('.nav-btn').forEach(button => button.classList.toggle('active', button.dataset.section === sectionId));
    const titleEl = $('#pageTitle');
    if (UNIFIED_SECTIONS[sectionId]) {
      titleEl.textContent = UNIFIED_SECTIONS[sectionId].title;
      setUnifiedPlatform(sectionId, nav.platform);
    } else {
      const navBtn = $(`.nav-btn[data-section="${sectionId}"]`);
      titleEl.textContent = navBtn ? navBtn.textContent : sectionId;
    }
    $('#sidebar').classList.remove('open');
    $('#overlay').classList.remove('active');
    window.BremBaeminDeliveryStatusAdmin?.ensureCrawlOperatorUi?.();
    if (sectionId !== 'weekly-settlement' && sectionId !== 'weekly-settlement-direct' && sectionId !== 'promotion-apply') {
      const detailCard = $('#weeklySettlementDetailCard');
      if (detailCard) detailCard.hidden = true;
    }
    if (options.skipRender) {
      return;
    }

    const cacheReady = BremStorage.isSectionCacheReady?.(sectionId);
    if (cacheReady) {
      if (sectionId === 'mission-results' || sectionId === 'missions') {
        showSectionLoadingSkeleton(sectionId);
        showAdminDataLoading(true);
        try {
          await BremStorage.ensureLongEventCallsLoaded?.();
        } catch (error) {
          console.warn('[BREM] Long-event calls load failed:', error);
        } finally {
          showAdminDataLoading(false);
        }
      }
      scheduleSectionNavigationFinish(sectionId);
      return;
    }

    showSectionLoadingSkeleton(sectionId);
    showAdminDataLoading(true);

    let settingsFailResult = null;
    try {
      const result = await (BremStorage.ensureSectionLoaded?.(sectionId, { force: options.force === true }) || Promise.resolve({ ok: true }));
      // 거절율 메뉴만 전체 이력이 필요하다 (다른 메뉴는 최근 2년 범위로 로딩됨)
      if (sectionId === 'rejections' && !rejectionHistoryReloaded && BremStorage.refreshDataFromServer) {
        rejectionHistoryReloaded = true;
        await BremStorage.refreshDataFromServer(BremStorage.STORAGE_KEYS.rejections, { allHistory: true });
      }
      if (result?.settingsLoadFailed) {
        // 정산 설정 로딩 실패: 0원 표를 그리지 말고 오류+재시도 배너만 띄운다.
        settingsFailResult = result;
      } else if (result?.ok === false && !BremStorage.drivers?.getAll?.().length && sectionId !== 'admin-account') {
        showToast(result.message || '데이터를 불러오지 못했습니다.');
      } else if (result?.ok === false && result?.stale) {
        console.warn('[BREM] Section load used stale cache:', sectionId, result.message);
      }
    } catch (error) {
      console.error('[BREM] Section load failed:', error);
      if (!BremStorage.drivers?.getAll?.().length) {
        showToast(error.message || '데이터를 불러오지 못했습니다.');
      }
    } finally {
      showAdminDataLoading(false);
    }

    // 로딩 실패 시엔 섹션 렌더(계산 포함)를 건너뛴다 → 빈 금액/0원 표 방지.
    // 배너는 로딩 표시 해제(finally) 이후에 띄워야 가려지지 않는다.
    if (settingsFailResult) {
      showSectionDataLoadError(sectionId, settingsFailResult);
      return;
    }
    finishSectionNavigation(sectionId);
  }

  function bindEvents() {
    if (bindEvents.bound) return;
    bindEvents.bound = true;

    bindAdminAccountForm();

    document.addEventListener('brem-admin-data-ready', () => {
      if (state.currentSection === 'rider-inquiries') {
        renderRiderInquiries();
      }
    });

    document.addEventListener('brem-cache-status-changed', () => {
      invalidateCallStatsIndex();
      invalidateDriverSelectCache();
      invalidateSectionRenders();
      if (state.currentSection === 'missions'
        || state.currentSection === 'mission-results'
        || state.currentSection === 'dashboard'
        || state.currentSection === 'calls'
        || state.currentSection === 'targets') {
        renderActiveSection(state.currentSection, { force: true });
      }
    });

    document.addEventListener('brem-drivers-sync-ready', (event) => {
      invalidateCallStatsIndex();
      invalidateDriverSelectCache();
      invalidateSectionRenders();
      // 기사지역관리는 모듈이 sync 를 가볍게 처리한다.
      // 여기서 force refresh 하면 표·셀렉트가 계속 깜빡인다.
      if (state.currentSection === 'driver-management') {
        updateDriverSearchStatus();
        return;
      }
      if (state.currentSection === 'inactive-drivers') {
        void window.BremInactiveDriversAdmin?.refresh?.();
        updateDriverSearchStatus();
        return;
      }
      if (state.currentSection === 'mission-management') {
        window.BremAdminMissions?.render?.();
        updateDriverSearchStatus();
        return;
      }
      if (state.currentSection === 'mission-assignment') {
        window.BremAdminMissionAssignment?.render?.();
        updateDriverSearchStatus();
        return;
      }
      if (state.currentSection === 'missions'
        || state.currentSection === 'mission-results') {
        renderActiveSection(state.currentSection, { force: true });
      }
      updateDriverSearchStatus();
    });

    document.addEventListener('brem-heavy-data-ready', () => {
      invalidateCallStatsIndex();
      invalidateSectionRenders();
      renderActiveSection(state.currentSection, { force: true });
      renderRiderPublishStatus();
    });

    $$('.nav-btn').forEach(button => {
      button.addEventListener('click', () => {
        if (button.dataset.section === 'driver-detail-search') {
          window.BremDriverDetailSearch?.openPanel?.();
          $('#sidebar')?.classList.remove('open');
          $('#overlay')?.classList.remove('active');
          return;
        }
        const focus = String(button.dataset.baeminMenuFocus || '').trim();
        if (focus) {
          try {
            sessionStorage.setItem('brem_baemin_menu_focus', focus);
          } catch (_error) {
            /* ignore */
          }
        }
        void showSection(button.dataset.section);
      });
    });

    document.addEventListener('click', event => {
      const platformTab = event.target.closest('[data-admin-platform-tab]');
      if (platformTab) {
        const sectionId = platformTab.dataset.adminPlatformTab;
        const platform = platformTab.dataset.platform;
        if (state.currentSection === sectionId) {
          setUnifiedPlatform(sectionId, platform);
          if (sectionId === 'settlement-result-direct' && typeof BremSettlementResultDirect !== 'undefined') {
            void BremSettlementResultDirect.refresh(platform);
            return;
          }
          renderAll();
        }
        return;
      }

      const sectionLink = event.target.closest('[data-section-link]');
      if (sectionLink) {
        event.preventDefault();
        showSection(sectionLink.dataset.sectionLink);
      }
    });

    setupEventStartDatePicker();
    setupTargetMonthPicker();
    setupAdminWeekPicker();
    setupCallDatePicker();
    enhanceAdminPeriodDateInputs();
    initTableSorting();

    document.addEventListener('brem-admin-toast', event => {
      showToast(event.detail?.message || '');
    });

    document.addEventListener('brem-rejection-bulk-applied', () => {
      renderAll();
    });

    document.addEventListener('brem-rejection-erp-applied', () => {
      renderAll();
    });

    document.addEventListener('brem-calls-changed', () => {
      renderCalls();
      renderSettlements();
      renderDashboard();
    });

    document.addEventListener('click', event => {
      if (event.target.closest('[data-rider-app-publish]')) {
        handleRiderAppPublish();
      }
    });

    initCallDateFields();

    $('#adminDriverSearch').addEventListener('input', event => {
      state.driverSearchQuery = event.target.value;
      debouncedDriverSearchChange();
    });

    $('#adminDriverSearchClear').addEventListener('click', () => {
      state.driverSearchQuery = '';
      $('#adminDriverSearch').value = '';
      resetDriverFormSelects();
      handleDriverSearchChange();
    });

    $('#dashboardDriverSearch')?.addEventListener('input', event => {
      state.dashboardSearchQuery = event.target.value;
      debouncedDashboardSearchChange();
    });

    $('#eventSettingsSearch')?.addEventListener('input', event => {
      state.eventSettingsSearchQuery = event.target.value;
      debouncedEventSettingsSearchChange();
    });

    $('#eventSettingsSearchClear')?.addEventListener('click', () => {
      state.eventSettingsSearchQuery = '';
      if ($('#eventSettingsSearch')) $('#eventSettingsSearch').value = '';
      handleEventSettingsSearchChange();
    });

    $('#dashboardEmptyLeaseBtn')?.addEventListener('click', () => {
      window.__leaseFilterOnOpen = 'empty';
      showSection('lease-management');
    });

    $('#missionResultItemFilter')?.addEventListener('change', renderMissionResults);
    $('#missionResultStatusFilter')?.addEventListener('change', renderMissionResults);

    const debouncedMissionResultsSearchChange = window.BremPerf?.debounce
      ? window.BremPerf.debounce(() => renderMissionResults(), 120)
      : () => renderMissionResults();

    $('#missionResultsSearch')?.addEventListener('input', event => {
      state.missionResultsSearchQuery = event.target.value;
      debouncedMissionResultsSearchChange();
    });

    $('#missionResultsSearchClear')?.addEventListener('click', () => {
      state.missionResultsSearchQuery = '';
      if ($('#missionResultsSearch')) $('#missionResultsSearch').value = '';
      renderMissionResults();
    });

    $('#adminLogoutBtn').addEventListener('click', () => {
      logoutAdmin({ reload: true });
    });

    function closeAdminSidebar() {
      $('#sidebar').classList.remove('open');
      $('#overlay').classList.remove('active');
    }

    $('#menuBtn').addEventListener('click', () => {
      $('#sidebar').classList.add('open');
      $('#overlay').classList.add('active');
    });

    $('#sidebarCloseBtn')?.addEventListener('click', closeAdminSidebar);

    $('#overlay').addEventListener('click', closeAdminSidebar);

    PLATFORMS.forEach(platform => {
      $(`#callFilterDate-${platform}`)?.addEventListener('change', () => {
        selectedCallIds.clear();
        renderCalls();
      });

      document.querySelectorAll(`[data-call-filter-shift][data-platform="${platform}"]`).forEach(button => {
        button.addEventListener('click', () => {
          shiftCallFilterDate(platform, Number(button.dataset.callFilterShift || 0));
        });
      });

      document.querySelectorAll(`[data-call-filter-today][data-platform="${platform}"]`).forEach(button => {
        button.addEventListener('click', () => {
          setCallFilterDate(platform, today());
        });
      });

      $(`#callRecordsSearch-${platform}`)?.addEventListener('input', event => {
        state.callRecordsSearchByPlatform[platform] = event.target.value || '';
        renderCalls();
      });

      $(`#callForm-${platform}`)?.addEventListener('submit', event => {
        event.preventDefault();
        const driverId = $(`#callDriver-${platform}`).value;
        const date = $(`#callDate-${platform}`).value;
        if (!date) {
          showToast('날짜를 선택하세요.');
          return;
        }

        const countValue = Number($(`#callCount-${platform}`).value);
        optimisticSave(
          `calls.save.${platform}`,
          () => {
            const writeResult = BremStorage.calls.upsertDaily({
              driverId,
              date,
              count: countValue,
              platform
            });
            $(`#callCount-${platform}`).value = '';
            setCallFilterDate(platform, date);
            return writeResult;
          },
          () => {
            renderSettlements();
            renderCalls();
            showToast(`${platformLabel(platform)} 콜수 저장 중…`);
          },
          () => {
            renderSettlements();
            renderCalls();
          }
        );
      });

      $(`#rejectionForm-${platform}`)?.addEventListener('submit', event => {
        event.preventDefault();
        const driverId = $(`#rejectionDriver-${platform}`).value;
        const weekStart = weekStartKey($(`#rejectionWeekDate-${platform}`).value);
        const rate = Number($(`#rejectionRate-${platform}`).value);
        if (!driverId) {
          showToast('기사를 선택하세요.');
          return;
        }
        if (rate < 0 || rate > 100) {
          showToast(`${platformRateLabel(platform)}은 0~100 사이로 입력하세요.`);
          return;
        }

        optimisticSave(
          `rejections.save.${platform}`,
          () => BremStorage.rejections.upsertWeekly({ driverId, weekStart, rate, platform }),
          () => {
            renderRejections();
            if (state.currentSection === 'dashboard') renderDashboard();
            showToast(`${platformLabel(platform)} 주간 ${platformRateLabel(platform)} 저장 중…`);
          },
          () => {
            renderRejections();
            if (state.currentSection === 'dashboard') renderDashboard();
          }
        );
      });

      $(`#rejectionWeekDate-${platform}`)?.addEventListener('change', event => {
        const pickedDate = event.target.value;
        const weekStart = weekStartKey(pickedDate);
        if (pickedDate && !isWednesday(pickedDate)) {
          showToast('적용주는 수요일만 선택됩니다. 해당 주 수요일로 변경했습니다.');
        }
        updateRejectionWeekPreview(weekStart, platform);
        fillRejectionRateInput(platform);
        renderRejections();
      });

      $(`#rejectionDriver-${platform}`)?.addEventListener('change', () => {
        fillRejectionRateInput(platform);
      });

      $(`#rejectionPrevWeekBtn-${platform}`)?.addEventListener('click', () => {
        shiftRejectionWeek(-7, platform);
        renderRejections();
      });
      $(`#rejectionNextWeekBtn-${platform}`)?.addEventListener('click', () => {
        shiftRejectionWeek(7, platform);
        renderRejections();
      });

      document.querySelector(`[data-rejection-history-week="${platform}"]`)?.addEventListener('change', event => {
        const pickedDate = event.target.value;
        if (!pickedDate) {
          state.rejectionHistoryWeekByPlatform[platform] = null;
        } else {
          const weekStart = weekStartKey(pickedDate);
          if (!isWednesday(pickedDate)) {
            showToast('적용주는 수요일만 선택됩니다. 해당 주 수요일로 변경했습니다.');
          }
          state.rejectionHistoryWeekByPlatform[platform] = weekStart;
        }
        updateRejectionHistoryWeekPreview(platform);
        renderRejections();
      });

      document.querySelector(`[data-rejection-history-prev="${platform}"]`)?.addEventListener('click', () => {
        if (!state.rejectionHistoryWeekByPlatform[platform]) {
          state.rejectionHistoryWeekByPlatform[platform] = state.rejectionWeekByPlatform[platform] || weekStartKey();
        }
        shiftRejectionHistoryWeek(-7, platform);
      });

      document.querySelector(`[data-rejection-history-next="${platform}"]`)?.addEventListener('click', () => {
        if (!state.rejectionHistoryWeekByPlatform[platform]) {
          state.rejectionHistoryWeekByPlatform[platform] = state.rejectionWeekByPlatform[platform] || weekStartKey();
        }
        shiftRejectionHistoryWeek(7, platform);
      });

      document.querySelector(`[data-rejection-history-all="${platform}"]`)?.addEventListener('click', () => {
        state.rejectionHistoryWeekByPlatform[platform] = null;
        const input = document.querySelector(`[data-rejection-history-week="${platform}"]`);
        if (input) input.value = '';
        updateRejectionHistoryWeekPreview(platform);
        renderRejections();
      });

      document.querySelector(`[data-rejection-history-search="${platform}"]`)?.addEventListener('input', event => {
        state.rejectionHistorySearchByPlatform[platform] = event.target.value || '';
        debouncedRejectionHistorySearch(platform);
      });
    });

    $('#targetForm').addEventListener('submit', event => {
      event.preventDefault();
      const driverId = $('#targetDriver').value;
      const month = $('#targetMonth').value;
      if (!month) {
        showToast('적용 월을 선택하세요.');
        return;
      }
      const monthlyCount = Number($('#targetCount').value);
      optimisticSave(
        'targets.monthly',
        () => {
          const writeResult = BremStorage.targets.upsertMonthly({ driverId, month, count: monthlyCount });
          $('#targetCount').value = '';
          return writeResult;
        },
        () => {
          renderTargets();
          if (state.currentSection === 'dashboard') renderDashboard();
          showToast('월간 목표 콜수 저장 중…');
        },
        () => {
          renderTargets();
          if (state.currentSection === 'dashboard') renderDashboard();
        }
      );
    });

    $('#weeklyTargetForm').addEventListener('submit', event => {
      event.preventDefault();
      const driverId = $('#weeklyTargetDriver').value;
      const weekStart = weekStartKey($('#weeklyTargetWeekDate').value);
      if (!$('#weeklyTargetWeekDate').value) {
        showToast('적용주 수요일을 선택하세요.');
        return;
      }
      const weeklyCount = Number($('#weeklyTargetCount').value);
      optimisticSave(
        'targets.weekly',
        () => {
          const writeResult = BremStorage.weeklyTargets.upsert({ driverId, weekStart, count: weeklyCount });
          $('#weeklyTargetCount').value = '';
          updateAdminWeekTargetPreview(weekStart);
          return writeResult;
        },
        () => {
          renderTargets();
          if (state.currentSection === 'dashboard') renderDashboard();
          showToast('주간 목표 콜수 저장 중…');
        },
        () => {
          renderTargets();
          if (state.currentSection === 'dashboard') renderDashboard();
        }
      );
    });

    bindSettlementMatchModal();

    $('#settlementUploadLogDetailClose')?.addEventListener('click', hideSettlementUploadLogDetail);
    $('#settlementUploadLogDetailRetryMatch')?.addEventListener('click', () => {
      const logId = state.settlementUploadLogDetailId;
      if (!logId) return;
      const log = BremStorage.settlementUploadLogs.getById(logId);
      if (log?.kind === 'hourly_insurance') {
        void retryBaeminHourlyInsuranceLogMatching(logId);
        return;
      }
      void retrySettlementUploadLogMatching(logId);
    });
    $('#settlementUploadLogDetailReapply')?.addEventListener('click', event => {
      const hourlyLogId = event.currentTarget?.dataset?.reapplyBaeminHourlyInsuranceLog;
      if (hourlyLogId) {
        void reapplyBaeminHourlyInsuranceLog(hourlyLogId);
        return;
      }
      const logId = event.currentTarget?.dataset?.reapplySettlementUploadLog || state.settlementUploadLogDetailId;
      if (!logId) return;
      void reapplySettlementUploadLog(logId);
    });

    PLATFORMS.forEach(platform => {
      const p = normalizePlatform(platform);
      const formatLabel = $(`#settlementFormatLabel-${p}`);
      if (formatLabel) formatLabel.textContent = platformLabel(p);

      $(`#settlementPayrollDailyEligible-${p}`)?.addEventListener('change', () => {
        const preview = state.settlementPreviewByPlatform[p];
        if (preview) {
          preview.payrollDailyEligible = readSettlementPayrollDailyEligibleCheckbox(p);
          syncSettlementPayrollPreviewBadge(p);
        }
      });

      $(`#settlementCallFeeUnit-${p}`)?.addEventListener('input', event => {
        const preview = state.settlementPreviewByPlatform[p];
        if (!preview) return;
        const unit = window.BremCallFeeDialog?.normalizeUnit?.(event.target.value);
        if (unit == null) {
          delete preview.callFeeUnit;
          if (preview.uploadLogId) {
            BremStorage.settlementUploadLogs.update(preview.uploadLogId, { callFeeUnit: null });
            void BremStorage.flushStorage?.();
          }
          renderSettlementPreview(p);
          return;
        }
        setSettlementPreviewCallFeeUnit(p, unit);
        void BremStorage.flushStorage?.();
      });

      $(`#settlementUploadForm-${p}`)?.addEventListener('submit', event => uploadSettlement(event, p));
      $(`#settlementApplyBtn-${p}`)?.addEventListener('click', () => applySettlementPreview(p));
      $(`#settlementCancelBtn-${p}`)?.addEventListener('click', () => {
        clearSettlementPreview(p);
        showToast(`${platformLabel(p)} 미리보기를 취소했습니다. 미반영 내역은 아래 목록에 유지됩니다.`);
      });
      $(`#settlementUnmatchedClearBtn-${p}`)?.addEventListener('click', () => {
        clearSettlementUnmatchedForSelectedWeek(p);
      });
      $(`#settlementUnmatchedRetryBtn-${p}`)?.addEventListener('click', () => {
        retryDailySettlementUnmatched(p);
      });
      $(`#settlementHistoryClearBtn-${p}`)?.addEventListener('click', () => {
        clearSettlementHistoryForSelectedPeriod(p);
      });
      $(`#settlementHistoryDay-${p}`)?.addEventListener('change', event => {
        const dayKey = String(event.target.value || '').slice(0, 10);
        if (!dayKey) {
          showToast('정산일을 선택하세요.');
          ensureSettlementHistoryDay(p);
          return;
        }
        setSettlementHistoryDay(p, dayKey);
        if (p === 'baemin') syncBaeminSettlementDay(dayKey, 'history');
        renderSettlements();
      });
      $(`#settlementPeriod-${p}`)?.addEventListener('change', () => {
        handleSettlementPeriodChange(p);
      });
      $(`#settlementLogDay-${p}`)?.addEventListener('change', event => {
        const dayKey = String(event.target.value || '').slice(0, 10);
        if (!dayKey) {
          showToast('정산일을 선택하세요.');
          ensureSettlementLogDay(p);
          return;
        }
        setSettlementLogDay(p, dayKey);
        if (p === 'baemin') syncBaeminSettlementDay(dayKey, 'log');
        renderSettlementUploadLogs(p);
      });
      $(`#settlementUploadLogReapplyWeek-${p}`)?.addEventListener('click', () => {
        reapplySettlementUploadLogsForSelectedWeek(p);
      });
      $(`#settlementVerifyDay-${p}`)?.addEventListener('click', () => {
        const btn = $(`#settlementVerifyDay-${p}`);
        if (btn) {
          btn.disabled = true;
          btn.textContent = '대조 중…';
        }
        void reconcileSettlementDay(p).then(result => {
          showToast(result.missing.length
            ? `${formatDate(result.period)} 저장 누락 ${result.missing.length}명`
            : `${formatDate(result.period)} 저장 대조 일치 (${result.expected}명)`);
        }).catch(error => {
          showToast(error.message || '저장 대조에 실패했습니다.');
        }).finally(() => {
          if (btn) {
            btn.disabled = false;
            btn.textContent = '저장 대조';
          }
        });
      });
      $(`#settlementUploadLogClearWeek-${p}`)?.addEventListener('click', () => {
        clearSettlementUploadLogsForSelectedWeek(p);
      });
      $(`#settlementHistorySearch-${p}`)?.addEventListener('input', event => {
        state.settlementHistorySearchByPlatform[p] = event.target.value || '';
        renderSettlements();
      });
      $(`#settlementFile-${p}`)?.addEventListener('change', event => {
        const file = event.target.files?.[0];
        if (!file) return;
        const date = applySettlementDateFromFilename(file.name, p);
        if (date) {
          showToast(`${platformLabel(p)} 정산일 ${formatDate(date)} 자동 설정`);
          handleSettlementPeriodChange(p);
        }
      });
    });

    $('#baeminHourlyInsuranceUploadForm')?.addEventListener('submit', event => {
      void uploadBaeminHourlyInsurance(event);
    });
    $('#baeminHourlyInsuranceApplyBtn')?.addEventListener('click', () => {
      void applyBaeminHourlyInsurancePreview();
    });
    $('#baeminHourlyInsuranceCancelBtn')?.addEventListener('click', () => {
      clearBaeminHourlyInsurancePreview();
      showToast('배민 시간제보험 미리보기를 취소했습니다.');
    });
    $('#baeminHourlyInsuranceFile')?.addEventListener('change', event => {
      const file = event.target.files?.[0];
      if (!file) return;
      const date = applyBaeminHourlyInsuranceDateFromFilename(file.name);
      if (date) {
        syncBaeminSettlementDay(date, 'insurance');
        showToast(`배민 시간제보험 정산일 ${formatDate(date)} 자동 설정`);
      }
    });
    $('#baeminHourlyInsurancePeriod')?.addEventListener('change', event => {
      const dayKey = String(event.target.value || '').slice(0, 10);
      if (!dayKey) return;
      syncBaeminSettlementDay(dayKey, 'insurance');
    });
    $('#baeminHourlyInsuranceLogDay')?.addEventListener('change', event => {
      const dayKey = String(event.target.value || '').slice(0, 10);
      if (!dayKey) return;
      syncBaeminSettlementDay(dayKey, 'hourlyLog');
    });
    $('#baeminHourlyInsuranceLogReapplyWeek')?.addEventListener('click', () => {
      reapplyBaeminHourlyInsuranceLogsForSelectedWeek();
    });
    $('#baeminHourlyInsuranceLogClearWeek')?.addEventListener('click', () => {
      clearBaeminHourlyInsuranceLogsForSelectedWeek();
    });

    $('#missionForm').addEventListener('submit', event => {
      event.preventDefault();
      const name = $('#eventTargetItem').value.trim();
      const targetCount = Number($('#eventTargetCount').value);
      if (!name || !targetCount) {
        showToast('아이템 이름과 목표 갯수를 입력하세요.');
        return;
      }

      BremStorage.events.upsertCatalogItem({ name, targetCount });
      $('#eventTargetItem').value = '';
      $('#eventTargetCount').value = '500';
      showToast('장기근속이벤트 아이템이 등록되었습니다.');
      renderAll();
    });

    document.addEventListener('change', event => {
      const input = event.target.closest('[data-event-driver]');
      if (!input) return;
      const driverId = input.dataset.eventDriver;
      const selectedItem = eventCatalog().find(item => item.id === input.value);
      const isClear = !input.value;
      const current = eventSettingsDrafts.get(driverId) || getSavedEventSettings(
        drivers().find(item => item.id === driverId) || {}
      );
      eventSettingsDrafts.set(driverId, {
        ...current,
        itemId: selectedItem ? selectedItem.id : '',
        itemName: selectedItem ? selectedItem.name : '',
        startDate: isClear ? '' : current.startDate
      });
      if (isClear) {
        const startInput = document.querySelector(`[data-event-start="${driverId}"]`);
        const startButton = document.querySelector(`[data-event-start-button="${driverId}"]`);
        if (startInput) startInput.value = '';
        if (startButton) startButton.textContent = eventStartButtonLabel('');
      }
      syncEventDirtyState(driverId);
      updateEventDriverRowUi(driverId);
    });

    document.addEventListener('change', event => {
      const input = event.target.closest('[data-event-platform]');
      if (!input) return;
      const driverId = input.dataset.eventPlatform;
      const current = eventSettingsDrafts.get(driverId) || getSavedEventSettings(
        drivers().find(item => item.id === driverId) || {}
      );
      eventSettingsDrafts.set(driverId, {
        ...current,
        platform: input.value
      });
      syncEventDirtyState(driverId);
      updateEventDriverRowUi(driverId);
    });

    $('#eventSettings')?.addEventListener('click', event => {
      const saveBtn = event.target.closest('[data-save-event-settings]');
      if (!saveBtn) return;

      const driverId = saveBtn.dataset.saveEventSettings;
      saveBtn.disabled = true;
      saveBtn.textContent = '저장 중…';

      void BremPerf.runSave('events.driverSettings', {
        write: () => saveDriverEventSettings(driverId),
        render: () => {
          renderMissions();
          if (state.currentSection === 'dashboard') renderDashboard();
        }
      })
        .then(() => {
          showToast('장기근속이벤트 설정이 저장되었습니다. 기사앱에 반영됩니다.');
        })
        .catch(error => {
          showToast(error.message || '장기근속이벤트 저장에 실패했습니다.');
          renderMissions();
        })
        .finally(() => {
          saveBtn.disabled = false;
          saveBtn.textContent = '저장';
        });
    });

    $('#eventSettingsSaveAllBtn')?.addEventListener('click', () => {
      const btn = $('#eventSettingsSaveAllBtn');
      if (!btn || eventSettingsDirty.size === 0) return;
      const count = eventSettingsDirty.size;
      btn.disabled = true;
      const prevText = btn.textContent;
      btn.textContent = '저장 중…';

      void BremPerf.runSave('events.driverSettings.bulk', {
        write: () => saveAllDirtyEventSettings(),
        render: () => {
          resetEventSettingsDrafts();
          renderMissions();
          if (state.currentSection === 'dashboard') renderDashboard();
        }
      })
        .then(() => {
          showToast(`${count}명 장기근속이벤트 설정을 저장했습니다. 기사앱에 반영됩니다.`);
        })
        .catch(error => {
          showToast(error.message || '장기근속이벤트 일괄 저장에 실패했습니다.');
          renderMissions();
        })
        .finally(() => {
          btn.disabled = false;
          btn.textContent = prevText;
        });
    });

    $('#noticeForm').addEventListener('submit', event => {
      event.preventDefault();
      const data = {
        title: $('#noticeTitle').value.trim(),
        content: $('#noticeContent').value.trim(),
        pinned: $('#noticePinned').checked,
        popup: $('#noticePopup')?.checked === true
      };
      const submitBtn = $('#noticeSubmit');
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = '저장 중…';
      }

      void (async () => {
        try {
          if (state.editingNoticeId) {
            await BremStorage.notices.update(state.editingNoticeId, data);
            showToast('공지사항이 수정되었습니다. 기사앱에 반영됩니다.');
          } else {
            await BremStorage.notices.create(data);
            showToast('공지사항이 등록되었습니다. 기사앱에 반영됩니다.');
          }
          await BremStorage.flushStorage?.().catch(() => ({}));
          resetNoticeForm();
          renderAll();
        } catch (error) {
          showToast(error.message || '공지사항 저장에 실패했습니다.');
        } finally {
          if (submitBtn) {
            submitBtn.disabled = false;
            if (!state.editingNoticeId) submitBtn.textContent = '공지 등록';
            else submitBtn.textContent = '수정 저장';
          }
        }
      })();
    });

    $('#noticeResetBtn')?.addEventListener('click', () => {
      resetNoticeForm();
    });

    document.addEventListener('change', event => {
      const callCheck = event.target.closest('[data-select-call]');
      if (callCheck) {
        if (callCheck.checked) selectedCallIds.add(callCheck.dataset.selectCall);
        else selectedCallIds.delete(callCheck.dataset.selectCall);
        const platform = PLATFORMS.find(p => callCheck.closest(`#callRows-${p}`));
        if (platform) updateCallSelectionUi(platform);
        callCheck.closest('tr')?.classList.toggle('row-selected', callCheck.checked);
        return;
      }

      const selectAll = event.target.closest('.call-select-all');
      if (selectAll) {
        const platform = selectAll.id.replace('selectAllCalls-', '');
        platformCalls(platform).forEach(call => {
          if (selectAll.checked) selectedCallIds.add(call.id);
          else selectedCallIds.delete(call.id);
        });
        renderCalls();
        return;
      }

      const rejectionCheck = event.target.closest('[data-select-rejection]');
      if (rejectionCheck) {
        if (rejectionCheck.checked) selectedRejectionIds.add(rejectionCheck.dataset.selectRejection);
        else selectedRejectionIds.delete(rejectionCheck.dataset.selectRejection);
        const platform = PLATFORMS.find(p => rejectionCheck.closest(`#rejectionRows-${p}`));
        if (platform) updateRejectionSelectionUi(platform);
        rejectionCheck.closest('tr')?.classList.toggle('row-selected', rejectionCheck.checked);
        return;
      }

      const selectAllRejections = event.target.closest('.rejection-select-all');
      if (selectAllRejections) {
        const platform = selectAllRejections.id.replace('selectAllRejections-', '');
        const displayIds = platformRejections(platform)
          .slice(0, REJECTION_HISTORY_VISIBLE_LIMIT)
          .map(entry => entry.id);
        displayIds.forEach(id => {
          if (selectAllRejections.checked) selectedRejectionIds.add(id);
          else selectedRejectionIds.delete(id);
        });
        renderRejectionHistoryRows(platform);
      }
    });

    document.addEventListener('change', event => {
      if (event.target.closest('#riderInquiryRows [data-inquiry-check], #riderInquiryRows [data-inquiry-select-all]')) {
        syncInquirySelection(event);
      }
    });

    document.addEventListener('click', event => {
      const bulkDeleteCallsBtn = event.target.closest('[id^="bulkDeleteCalls-"]');
      if (bulkDeleteCallsBtn && !bulkDeleteCallsBtn.disabled) {
        deleteSelectedCalls(bulkDeleteCallsBtn.id.replace('bulkDeleteCalls-', ''));
        return;
      }

      const bulkDeleteRejectionsBtn = event.target.closest('[id^="bulkDeleteRejections-"]');
      if (bulkDeleteRejectionsBtn && !bulkDeleteRejectionsBtn.disabled) {
        deleteSelectedRejections(bulkDeleteRejectionsBtn.id.replace('bulkDeleteRejections-', ''));
        return;
      }

      const deleteAllRejectionsBtn = event.target.closest('[id^="deleteAllRejections-"]');
      if (deleteAllRejectionsBtn && !deleteAllRejectionsBtn.disabled) {
        deleteAllRejections(deleteAllRejectionsBtn.id.replace('deleteAllRejections-', ''));
        return;
      }

      const callButton = event.target.closest('[data-delete-call]');
      if (callButton) {
        void (async () => {
          try {
            await BremStorage.ensureSectionLoaded('calls');
            await BremStorage.calls.removeByIdAsync(callButton.dataset.deleteCall);
            selectedCallIds.delete(callButton.dataset.deleteCall);
            showToast('콜수 기록이 삭제되었습니다.');
            renderSettlements();
            renderCalls();
          } catch (error) {
            console.error('[BREM] call delete failed:', error);
            showToast(error.message || '콜수 삭제 저장에 실패했습니다.');
            renderSettlements();
            renderCalls();
          }
        })();
        return;
      }

      const rejectionButton = event.target.closest('[data-delete-rejection]');
      if (rejectionButton) {
        const rejectionId = rejectionButton.dataset.deleteRejection;
        selectedRejectionIds.delete(rejectionId);
        void BremStorage.rejections.removeByIdAsync(rejectionId).then(() => {
          showToast('주간 기록이 삭제되었습니다.');
          renderRejections();
        }).catch(error => {
          console.error('[BREM] rejection delete failed:', error);
          showToast(error.message || '삭제 저장에 실패했습니다.');
          renderRejections();
        });
        return;
      }

      const targetButton = event.target.closest('[data-delete-target]');
      if (targetButton) {
        BremStorage.targets.removeById(targetButton.dataset.deleteTarget);
        showToast('월간 목표가 삭제되었습니다.');
        renderAll();
        void BremStorage.targets.removeByIdAsync(targetButton.dataset.deleteTarget).catch(error => {
          console.error('[BREM] monthly target delete failed:', error);
          showToast(error.message || '월간 목표 삭제 저장에 실패했습니다.');
          renderAll();
        });
        return;
      }

      const saveMonthlyTargetButton = event.target.closest('[data-save-monthly-target]');
      if (saveMonthlyTargetButton) {
        const targetId = saveMonthlyTargetButton.dataset.saveMonthlyTarget;
        const target = targets().find(item => item.id === targetId);
        const input = document.querySelector(`[data-edit-monthly-target="${targetId}"]`);
        const count = Number(input?.value || 0);
        if (!target || !count) {
          showToast('목표 콜수를 입력하세요.');
          return;
        }
        optimisticSave(
          'targets.monthly.inline',
          () => BremStorage.targets.upsertMonthly({ driverId: target.driverId, month: target.month, count }),
          () => {
            renderTargets();
            if (state.currentSection === 'dashboard') renderDashboard();
            showToast('월간 목표 콜수 저장 중…');
          },
          () => {
            renderTargets();
            if (state.currentSection === 'dashboard') renderDashboard();
          }
        );
        return;
      }

      const saveWeeklyTargetButton = event.target.closest('[data-save-weekly-target]');
      if (saveWeeklyTargetButton) {
        const targetId = saveWeeklyTargetButton.dataset.saveWeeklyTarget;
        const target = weeklyTargets().find(item => item.id === targetId);
        const countInput = document.querySelector(`[data-edit-weekly-target="${targetId}"]`);
        const weekInput = document.querySelector(`[data-edit-weekly-week="${targetId}"]`);
        const count = Number(countInput?.value || 0);
        const newWeekStart = weekStartKey(weekInput?.value || target?.weekStart || today());
        if (!target || !count) {
          showToast('목표 콜수를 입력하세요.');
          return;
        }
        if (weekInput) weekInput.value = newWeekStart;
        updateInlineWeekRange(targetId, newWeekStart);

        const duplicate = weeklyTargets().find(
          item => item.driverId === target.driverId && item.weekStart === newWeekStart && item.id !== target.id
        );
        if (duplicate) {
          showToast('해당 주에 이미 목표가 등록되어 있습니다.');
          return;
        }

        void persistAndRender('targets.weekly.inline', async () => {
          if (newWeekStart !== target.weekStart) {
            if (BremStorage.weeklyTargets.removeByIdAsync) {
              await BremStorage.weeklyTargets.removeByIdAsync(target.id);
            } else {
              BremStorage.weeklyTargets.removeById(target.id);
            }
          }
          return BremStorage.weeklyTargets.upsert({
            driverId: target.driverId,
            weekStart: newWeekStart,
            count
          });
        }, () => {
          renderTargets();
          if (state.currentSection === 'dashboard') renderDashboard();
        }).then(() => {
          showToast('주간 목표가 수정되었습니다.');
        }).catch(error => {
          console.error('[BREM] weekly target save failed:', error);
          showToast(error.message || '주간 목표 저장에 실패했습니다.');
        });
        return;
      }

      const weeklyTargetButton = event.target.closest('[data-delete-weekly-target]');
      if (weeklyTargetButton) {
        BremStorage.weeklyTargets.removeById(weeklyTargetButton.dataset.deleteWeeklyTarget);
        showToast('주간 목표가 삭제되었습니다.');
        renderAll();
        void BremStorage.weeklyTargets.removeByIdAsync(weeklyTargetButton.dataset.deleteWeeklyTarget).catch(error => {
          console.error('[BREM] weekly target delete failed:', error);
          showToast(error.message || '주간 목표 삭제 저장에 실패했습니다.');
          renderAll();
        });
        return;
      }

      const eventItemButton = event.target.closest('[data-delete-event-item]');
      if (eventItemButton) {
        BremStorage.events.removeCatalogItemReferences(eventItemButton.dataset.deleteEventItem);
        showToast('장기근속이벤트 아이템이 삭제되었습니다.');
        renderAll();
      }

      const settlementButton = event.target.closest('[data-delete-settlement]');
      if (settlementButton) {
        void (async () => {
          try {
            await BremStorage.settlements.removeByIdAsync(settlementButton.dataset.deleteSettlement);
            showToast('정산 내역이 삭제되었습니다.');
            renderSettlements();
            renderCalls();
          } catch (error) {
            console.error('[BREM] settlement delete failed:', error);
            showToast(error.message || '삭제 저장에 실패했습니다.');
            renderSettlements();
            renderCalls();
          }
        })();
        return;
      }

      const togglePayrollEligibleBtn = event.target.closest('[data-toggle-payroll-eligible]');
      if (togglePayrollEligibleBtn) {
        void toggleSettlementUploadLogPayrollEligible(togglePayrollEligibleBtn.dataset.togglePayrollEligible);
        return;
      }

      const settlementUploadLogButton = event.target.closest('[data-delete-settlement-upload-log]');
      if (settlementUploadLogButton) {
        const logId = settlementUploadLogButton.dataset.deleteSettlementUploadLog;
        const log = BremStorage.settlementUploadLogs.getById(logId);
        if (log?.kind === 'daily' && log.status === 'applied') {
          const ok = window.confirm(
            '이 업로드 기록을 삭제하면 이 파일로 반영된\n'
            + '· 일정산 정산 데이터\n'
            + '· 콜수입력(기사별 일별 콜수)\n'
            + '도 함께 제거됩니다.\n'
            + '(같은 날 더 최근 반영 기록이 있으면 그 데이터는 유지됩니다.)\n계속할까요?'
          );
          if (!ok) return;
        }
        if (state.settlementUploadLogDetailId === logId) hideSettlementUploadLogDetail();
        void (async () => {
          try {
            const removed = await BremStorage.settlementUploadLogs.removeAsync(logId);
            const rolledBack = removed?.rollbackResult?.rolledBackCalls || 0;
            const rolledBackLabel = rolledBack < 0
              ? '해당 일자 전체'
              : `${rolledBack}명`;
            showToast(
              removed?.kind === 'daily' && removed?.status === 'applied'
                ? `업로드 기록 삭제 · 정산·콜수입력 ${rolledBackLabel} 연동 제거`
                : '업로드 기록이 삭제되었습니다.'
            );
            invalidateCallStatsIndex();
            renderSettlements();
            renderCalls();
            renderDashboard();
            renderSettlementUploadLogs(normalizePlatform(removed?.platform || log?.platform));
          } catch (error) {
            console.error('[BREM] settlement upload log delete failed:', error);
            showToast(error.message || '기록 삭제 저장에 실패했습니다.');
            invalidateCallStatsIndex();
            renderSettlements();
            renderCalls();
            renderDashboard();
          }
        })();
        return;
      }

      const baeminHourlyLogDetailBtn = event.target.closest('[data-baemin-hourly-insurance-log-detail]');
      if (baeminHourlyLogDetailBtn) {
        renderBaeminHourlyInsuranceLogDetail(baeminHourlyLogDetailBtn.dataset.baeminHourlyInsuranceLogDetail);
        return;
      }

      const baeminHourlyLogReapplyBtn = event.target.closest('[data-reapply-baemin-hourly-insurance-log]');
      if (baeminHourlyLogReapplyBtn) {
        void reapplyBaeminHourlyInsuranceLog(baeminHourlyLogReapplyBtn.dataset.reapplyBaeminHourlyInsuranceLog);
        return;
      }

      const baeminHourlyLogDeleteBtn = event.target.closest('[data-delete-baemin-hourly-insurance-log]');
      if (baeminHourlyLogDeleteBtn) {
        const logId = baeminHourlyLogDeleteBtn.dataset.deleteBaeminHourlyInsuranceLog;
        const log = BremStorage.settlementUploadLogs.getById(logId);
        if (log?.status === 'applied') {
          const ok = window.confirm(
            '이 시간제보험 업로드 기록을 삭제하면\n반영된 시간제보험 금액도 0으로 되돌립니다.\n계속할까요?'
          );
          if (!ok) return;
        }
        if (state.settlementUploadLogDetailId === logId) hideSettlementUploadLogDetail();
        void (async () => {
          try {
            const removed = await BremStorage.settlementUploadLogs.removeAsync(logId);
            showToast(
              removed?.status === 'applied'
                ? `시간제보험 기록 삭제 · ${removed?.rollbackResult?.rolledBackHourly || 0}명 금액 초기화`
                : '시간제보험 기록이 삭제되었습니다.'
            );
            renderBaeminHourlyInsuranceUploadLogs();
            renderSettlements();
          } catch (error) {
            console.error('[BREM] baemin hourly insurance log delete failed:', error);
            showToast(error.message || '기록 삭제에 실패했습니다.');
            renderBaeminHourlyInsuranceUploadLogs();
            renderSettlements();
          }
        })();
        return;
      }

      const settlementUploadLogDetailButton = event.target.closest('[data-settlement-upload-log-detail]');
      if (settlementUploadLogDetailButton) {
        renderSettlementUploadLogDetail(settlementUploadLogDetailButton.dataset.settlementUploadLogDetail);
        return;
      }

      const settlementCallFeeEditButton = event.target.closest('[data-edit-settlement-call-fee]');
      if (settlementCallFeeEditButton) {
        void editSettlementUploadLogCallFee(settlementCallFeeEditButton.dataset.editSettlementCallFee);
        return;
      }

      const settlementUploadLogReapplyButton = event.target.closest('[data-reapply-settlement-upload-log]');
      if (settlementUploadLogReapplyButton) {
        void reapplySettlementUploadLog(settlementUploadLogReapplyButton.dataset.reapplySettlementUploadLog);
        return;
      }

      const matchQueueButton = event.target.closest('[data-open-settlement-match-queue]');
      if (matchQueueButton) {
        openSettlementMatchQueue(matchQueueButton.dataset.openSettlementMatchQueue);
        return;
      }

      const unmatchedMatchButton = event.target.closest('[data-match-settlement-unmatched]');
      if (unmatchedMatchButton) {
        const panel = unmatchedMatchButton.closest('.admin-platform-panel[data-platform]');
        openSettlementMatchModal(
          unmatchedMatchButton.dataset.matchSettlementUnmatched,
          panel?.dataset?.platform || 'coupang'
        );
        return;
      }

      const unmatchedRetryButton = event.target.closest('[data-retry-settlement-unmatched]');
      if (unmatchedRetryButton) {
        const row = unmatchedRetryButton.closest('tr');
        const panel = unmatchedRetryButton.closest('.admin-platform-panel[data-platform]');
        const p = panel?.dataset?.platform || 'coupang';
        retryDailySettlementUnmatched(p, { recordIds: [unmatchedRetryButton.dataset.retrySettlementUnmatched] });
        return;
      }

      const unmatchedButton = event.target.closest('[data-delete-settlement-unmatched]');
      if (unmatchedButton) {
        BremStorage.settlementUnmatched.removeById(unmatchedButton.dataset.deleteSettlementUnmatched);
        void BremStorage.flushStorage?.().then(() => {
          showToast('미반영 기사 내역이 삭제되었습니다.');
          renderSettlements();
        }).catch(error => {
          console.error('[BREM] settlement unmatched delete failed:', error);
          showToast(error.message || '삭제 저장에 실패했습니다.');
          renderSettlements();
        });
        return;
      }

      const noticeToggle = event.target.closest('.notice-item__toggle');
      if (noticeToggle) {
        const item = noticeToggle.closest('.notice-item');
        const list = noticeToggle.closest('.notice-list');
        if (item && list) {
          const willOpen = !item.classList.contains('is-open');
          list.querySelectorAll('.notice-item.is-open').forEach((openItem) => {
            openItem.classList.remove('is-open');
            openItem.querySelector('.notice-item__toggle')?.setAttribute('aria-expanded', 'false');
            const body = openItem.querySelector('.notice-item__body');
            const actions = openItem.querySelector('.notice-actions');
            if (body) body.hidden = true;
            if (actions) actions.hidden = true;
          });
          if (willOpen) {
            item.classList.add('is-open');
            noticeToggle.setAttribute('aria-expanded', 'true');
            const body = item.querySelector('.notice-item__body');
            const actions = item.querySelector('.notice-actions');
            if (body) body.hidden = false;
            if (actions) actions.hidden = false;
          }
        }
        return;
      }

      const editNoticeButton = event.target.closest('[data-edit-notice]');
      if (editNoticeButton) {
        const notice = notices().find(item => item.id === editNoticeButton.dataset.editNotice);
        if (!notice) return;
        state.editingNoticeId = notice.id;
        $('#noticeTitle').value = notice.title;
        $('#noticeContent').value = notice.content;
        $('#noticePinned').checked = notice.pinned;
        if ($('#noticePopup')) $('#noticePopup').checked = Boolean(notice.popup);
        syncNoticeFormMode();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }

      const deleteNoticeButton = event.target.closest('[data-delete-notice]');
      if (deleteNoticeButton) {
        void (async () => {
          try {
            await BremStorage.notices.removeById(deleteNoticeButton.dataset.deleteNotice);
            await BremStorage.flushStorage?.().catch(() => ({}));
            showToast('공지사항이 삭제되었습니다. 기사앱에 반영됩니다.');
            renderAll();
          } catch (error) {
            showToast(error.message || '공지사항 삭제에 실패했습니다.');
          }
        })();
      }

      if (event.target.closest('[data-inquiry-popup-close]')) {
        closeAdminInquiryPopup();
        return;
      }
      if (event.target.closest('[data-inquiry-alert-close]')) {
        closeInquiryAlertPopup();
        return;
      }
      if (event.target.closest('#adminInquiryAlertOpenBtn')) {
        const inquiryId = lastAlertInquiryId;
        closeInquiryAlertPopup();
        void showSection('rider-inquiries');
        if (inquiryId) void openAdminInquiryPopup(inquiryId);
        return;
      }

      const replyInquiryButton = event.target.closest('[data-reply-inquiry]');
      if (replyInquiryButton) {
        if (replyInquiryButton.disabled) return;
        const inquiryId = replyInquiryButton.dataset.replyInquiry;
        const reply = String($('#adminInquiryReplyInput')?.value || '').trim();
        if (!reply) {
          showToast('답장 내용을 입력하세요.');
          return;
        }
        const me = window.BremRiderInquiryApi?.currentAdmin?.() || { id: '', name: '관리자' };
        replyInquiryButton.disabled = true;
        replyInquiryButton.textContent = '보내는 중…';
        void (async () => {
          try {
            let latest = inquiryListCache.find(item => String(item.id) === String(inquiryId));
            if (!latest) latest = (await loadRiderInquiries()).find(item => String(item.id) === String(inquiryId));
            const typing = window.BremRiderInquiryApi?.typingName?.(latest);
            if (typing && !window.confirm(`아이디 ${typing} 답장 쓰는 중입니다. 그래도 보낼까요?`)) return;
            if (
              latest?.adminReply
              && latest.adminReply !== reply
              && latest.adminReplyById
              && latest.adminReplyById !== me.id
              && !window.confirm(`아이디 ${latest.adminReplyBy || '다른 관리자'} 답장입니다. 보내면 그 답장이 바뀝니다. 보낼까요?`)
            ) return;
            const patch = {
              adminReply: reply,
              adminReplyBy: me.name,
              adminReplyById: me.id,
              status: latest?.status === 'done' ? 'done' : 'read',
              replyingClear: true
            };
            const update = window.BremRiderInquiryApi?.updateInquiry
              ? window.BremRiderInquiryApi.updateInquiry(inquiryId, patch)
              : Promise.resolve(BremStorage.riderInquiries.updateInquiry(inquiryId, patch));
            const saved = await update;
            if (Array.isArray(saved)) rememberInquiries(saved);
            const updated = inquiryListCache.find(item => String(item.id) === String(inquiryId)) || {
              ...(latest || {}),
              ...patch
            };
            paintAdminInquiryPopup(updated, { keepDraft: true });
            showToast('답장을 보냈습니다.');
            void renderRiderInquiries(inquiryListCache);
          } catch (error) {
            showToast(error.message || '답장 전송에 실패했습니다.');
          } finally {
            if (replyInquiryButton.isConnected) {
              replyInquiryButton.disabled = false;
              replyInquiryButton.textContent = '답장보내기';
            }
          }
        })();
        return;
      }

      const markInquiryButton = event.target.closest('[data-mark-inquiry]');
      if (markInquiryButton) {
        if (markInquiryButton.disabled) return;
        const inquiryId = markInquiryButton.dataset.markInquiry;
        const nextStatus = markInquiryButton.dataset.status;
        const previousLabel = markInquiryButton.textContent;
        const draft = String($('#adminInquiryReplyInput')?.value || '').trim();
        const current = inquiryListCache.find(item => String(item.id) === String(inquiryId));
        const me = window.BremRiderInquiryApi?.currentAdmin?.() || { id: '', name: '관리자' };
        const patch = { status: nextStatus };
        const savingReply = Boolean(draft && draft !== String(current?.adminReply || '').trim());
        if (savingReply) {
          patch.adminReply = draft;
          patch.adminReplyBy = me.name;
          patch.adminReplyById = me.id;
          patch.replyingClear = true;
        }
        markInquiryButton.disabled = true;
        markInquiryButton.textContent = '처리 중…';
        const update = window.BremRiderInquiryApi?.updateInquiry
          ? window.BremRiderInquiryApi.updateInquiry(inquiryId, patch)
          : Promise.resolve(BremStorage.riderInquiries.updateInquiry(inquiryId, patch));
        update.then(saved => {
          if (Array.isArray(saved)) rememberInquiries(saved);
          const updated = inquiryListCache.find(item => String(item.id) === String(inquiryId));
          if (updated && $('#adminInquiryPopup')?.dataset.motionOpen === '1') {
            paintAdminInquiryPopup(updated, { keepDraft: true });
          }
          showToast(savingReply
            ? '적은 답장도 함께 저장했습니다.'
            : (nextStatus === 'read' ? '확인중으로 표시했습니다.' : '처리완료로 변경했습니다.'));
          void renderRiderInquiries(inquiryListCache);
        }).catch(error => {
          showToast(error.message || '문의 상태 변경에 실패했습니다.');
        }).finally(() => {
          if (markInquiryButton.isConnected) {
            markInquiryButton.disabled = false;
            markInquiryButton.textContent = previousLabel;
          }
        });
        return;
      }

      const deleteInquiryButton = event.target.closest('[data-delete-inquiry]');
      if (deleteInquiryButton) {
        if (deleteInquiryButton.disabled) return;
        deleteInquiryButton.disabled = true;
        deleteInquiryButton.textContent = '삭제 중…';
        const remove = window.BremRiderInquiryApi?.remove
          ? window.BremRiderInquiryApi.remove(deleteInquiryButton.dataset.deleteInquiry)
          : Promise.resolve(BremStorage.riderInquiries.removeById(deleteInquiryButton.dataset.deleteInquiry));
        remove.then(saved => {
          if (Array.isArray(saved)) rememberInquiries(saved);
          showToast('문의가 삭제되었습니다.');
          closeAdminInquiryPopup();
          void renderRiderInquiries(Array.isArray(saved) ? saved : undefined);
        }).catch(error => {
          showToast(error.message || '문의 삭제에 실패했습니다.');
          if (deleteInquiryButton.isConnected) {
            deleteInquiryButton.disabled = false;
            deleteInquiryButton.textContent = '삭제';
          }
        });
        return;
      }

      const bulkDoneBtn = event.target.closest('[data-inquiry-bulk-done]');
      if (bulkDoneBtn) {
        if (!bulkDoneBtn.disabled) markSelectedInquiriesDone(bulkDoneBtn);
        return;
      }

      if (event.target.closest('[data-inquiry-select], [data-inquiry-select-all], .inquiry-bulk-bar')) return;

      const openInquiry = event.target.closest('[data-open-inquiry]');
      if (openInquiry) {
        void openAdminInquiryPopup(openInquiry.dataset.openInquiry);
        return;
      }

      const inquiryMenuBtn = event.target.closest('[data-inquiry-menu]');
      if (inquiryMenuBtn) {
        inquiryListMenu = inquiryMenuBtn.dataset.inquiryMenu || 'open';
        inquirySelectedIds.clear();
        const rowsEl = $('#riderInquiryRows');
        if (rowsEl) delete rowsEl.dataset.inquiryKey;
        void renderRiderInquiries(inquiryListCache.length ? inquiryListCache : undefined);
        return;
      }

      const refreshInquiryButton = event.target.closest('#riderInquiryRefreshBtn');
      if (refreshInquiryButton) {
        renderRiderInquiries().then(() => {
          showToast('라이더 문의 목록을 새로고침했습니다.');
        });
      }
    });
  }

  function initDefaults() {
    initCallDateFields();
    PLATFORMS.forEach(platform => {
      state.rejectionWeekByPlatform[platform] = weekStartKey();
    });
    state.driverSearchQuery = '';
    state.dashboardSearchQuery = '';
    if ($('#adminDriverSearch')) $('#adminDriverSearch').value = '';
    if ($('#dashboardDriverSearch')) $('#dashboardDriverSearch').value = '';
    loadDashboardWeekBasis();
    $('#targetMonth').value = currentMonth();
    targetMonthPicker?.setMonth(currentMonth());
    updateTargetMonthLabel();
    updateAdminWeekTargetPreview(weekStartKey());
    refreshSelects();
  }

  async function bootstrapAdminPage() {
    document.addEventListener('brem-config-ready', updateAdminLoginHelp);

    if (window.BremSupabaseConfig?.load) {
      await window.BremSupabaseConfig.load();
    }

    bindAuthEvents();
    updateAdminLoginHelp();
    consumeLogoutNotice();

    renderDbConnectionStatus();
    document.addEventListener('brem-storage-ready', renderDbConnectionStatus);
    document.addEventListener('brem-storage-error', renderDbConnectionStatus);
    document.addEventListener('brem-storage-persist-error', event => {
      const message = event.detail?.message || '데이터 저장에 실패했습니다.';
      showToast(message);
      renderDbConnectionStatus();
    });
    document.addEventListener('brem-storage-persist-blocked', event => {
      const message = event.detail?.message || '로컬 개발환경에서는 운영 DB 저장이 차단됩니다';
      showToast(message);
    });
    document.addEventListener('brem-admin-session-ready', () => {
      if (!$('#adminApp').classList.contains('app-hidden')) {
        applyAdminMenuPermissions();
        applySectionEditPermissions();
      }
    });
    document.addEventListener('brem-admin-data-ready', () => {
      if ($('#adminApp').classList.contains('app-hidden')) return;
      showAdminDataLoading(false);
      renderDbConnectionStatus();
      renderActiveSection(state.currentSection);
      renderRiderPublishStatus();
      applySectionEditPermissions();
    });

    const config = BremStorage.getSupabaseConfig?.() || {};

    await BremStorage.waitForStorageBootstrap?.();

    if (config.mode === 'production') {
      let profile = null;
      try {
        profile = await BremStorage.loadSupabaseProfile?.();
      } catch (error) {
        console.warn('[BREM] 관리자 프로필 로드 실패(세션 유지 폴백):', error?.message || error);
      }
      if (profile?.active && profile.role === 'admin') {
        if (!BremStorage.auth.isAdminLoggedIn()) {
          BremStorage.auth.setAdminSession(profile.user_id);
        }
        // return= 자동 재진입은 로그인 루프를 만들 수 있어 사용하지 않음
        // (로그인 성공 시에만 returnPath로 이동)
        try {
          const params = new URLSearchParams(window.location.search);
          if (params.has('return')) {
            history.replaceState({}, '', 'admin.html');
          }
        } catch {
          /* ignore */
        }
        showAdminApp();
        return;
      }
    }

    if (isAdminLoggedIn()) {
      showAdminApp();
    } else {
      showAdminLoginPageOnly();
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    bootstrapAdminPage().catch(error => {
      console.error('[BREM] Admin bootstrap failed:', error);
    });
  });
})();
