// 기사관리 — 조직도 / 기사지역관리 / 지역별 미배정기사 / 지역 일괄등록
const BremDriverManagementAdmin = (function () {
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];

  const state = {
    tab: 'org',
    org: { nodes: [], topRepNodeId: '', topRepRegions: [] },
    orgDirty: false,
    selectedNodeId: '',
    memberSearch: '',
    weekStart: '',
    regionPlatform: 'baemin',
    selectedRegionKey: '',
    baeminRegions: [],
    coupangRegions: [],
    coupangOperatingVendorIds: null,
    regionExposure: { baemin: {}, coupang: {} },
    regionRanking: null,
    regionRankingKey: '',
    regionRankingCache: new Map(),
    regionRankingRequestSeq: 0,
    regionRankingBusy: false,
    regionRankingPollTimer: null,
    regionAdd: { open: false, highlight: -1, candidates: [] },
    bulkRows: [],
    bulkCreateIndex: -1,
    bulkCreateBusy: false,
    bulkCreateSource: 'bulk',
    crawlMatch: { rows: [], partnerId: '', label: '', busy: false, searchIndex: -1 },
    clusterAssign: { assignments: [], summary: {}, today: '', busy: false },
    statsLoadPromise: null,
    statsLoadTried: false,
    statsLoadError: '',
    statsLoadedWeekSince: '',
    weekStatsIndex: null,
    weekStatsIndexWeek: '',
    regionMemberCache: { fingerprint: '', byKey: new Map() },
    regionRefreshSeq: 0,
    regionDetailSyncTimer: null,
    regionDetailDriverCount: -1,
    regionListFilter: '',
    regionListFilterTimer: null,
    unassignedFilter: 'any',
    unassignedStatus: 'working',
    unassignedSearch: '',
    unassignedSearchTimer: null,
    orgListModalNodeId: '',
    orgListModalRows: []
  };

  const REGION_RANKING_POLL_MS = 120 * 1000;

  function weekWindowLoaded(kind, weekStart, weekEnd) {
    const start = String(weekStart || '').slice(0, 10);
    const end = String(weekEnd || '').slice(0, 10);
    if (!start || !end) return false;
    const storage = window.BremStorage;
    if (kind === 'calls') return storage?.callsWindowLoaded?.(start, end) === true;
    if (kind === 'settlements') return storage?.settlementsWindowLoaded?.(start, end) === true;
    return false;
  }

  function driversListStillSyncing() {
    if (driversLoadComplete()) return false;
    const loaded = window.BremStorage?.drivers?.getAll?.()?.length || 0;
    const total = Number(window.BremStorage?.drivers?.getSupabaseTotal?.() || 0);
    if (total > 0 && loaded + 2 >= total) return false;
    return true;
  }

  async function loadSettlementsAndCallsDirect(force = false, weekStart = ensureWeek()) {
    const start = weekStartKey(weekStart);
    const end = weekEndKey(start);
    if (!force && state.statsLoadedWeekSince === start && !state.statsLoadError) return;
    // 선택 정산주만 조회 — 90일/전체 로드는 statement timeout 유발
    // 주에 한 줄이라도 있다고 그 주를 다 받은 것으로 보면 앞날이 빠진다.
    const needSettlements = force || !weekWindowLoaded('settlements', start, end);
    const needCalls = force || !weekWindowLoaded('calls', start, end);
    if (!needSettlements && !needCalls) {
      state.statsLoadedWeekSince = start;
      state.statsLoadError = '';
      return;
    }

    const errors = [];
    if (needCalls && typeof window.BremStorage?.ensureCallsSinceDate === 'function') {
      try {
        await window.BremStorage.ensureCallsSinceDate(start, {
          force: force === true,
          untilDate: end,
          merge: true
        });
      } catch (error) {
        errors.push(`콜수: ${error?.message || error}`);
        console.warn('[driver-mgmt] calls week load failed:', error);
      }
    }
    if (needSettlements && typeof window.BremStorage?.ensureSettlementsSinceDate === 'function') {
      try {
        await window.BremStorage.ensureSettlementsSinceDate(start, {
          force: force === true,
          untilDate: end,
          merge: true
        });
      } catch (error) {
        errors.push(`일정산: ${error?.message || error}`);
        console.warn('[driver-mgmt] settlements week load failed:', error);
      }
    }
    invalidateWeekStatsIndex();
    state.statsLoadedWeekSince = start;
    state.statsLoadError = errors.length ? errors.join(' / ') : '';
  }

  async function ensureDriverMgmtStatsLoaded(options = {}) {
    const force = options.force === true;
    if (!force && state.statsLoadPromise) return state.statsLoadPromise;
    const run = async () => {
      try {
        await window.BremStorage?.ensureSectionLoaded?.('driver-management', { force: false });
        await loadSettlementsAndCallsDirect(force, options.weekStart || ensureWeek());
        state.statsLoadTried = true;
        invalidateRegionMemberCache();
      } catch (error) {
        state.statsLoadTried = true;
        state.statsLoadError = error?.message || String(error);
        console.warn('[driver-mgmt] calls/settlements load failed:', error);
      }
    };
    if (force) {
      invalidateWeekStatsIndex();
      await run();
      return;
    }
    state.statsLoadPromise = run();
    try {
      await state.statsLoadPromise;
    } finally {
      state.statsLoadPromise = null;
    }
  }

  function localDateKey(date = new Date()) {
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')
    ].join('-');
  }

  // 정산주는 무조건 수~화. 오늘(토·일 등)이 들어오면 그 주의 수요일로 당긴다.
  // BremDatePicker 미로딩·UTC 날짜(toISOString)로 수요일이 아닌 값이 남는 걸 막는다.
  function weekStartKey(dateValue) {
    const picker = window.BremDatePicker;
    if (picker?.weekStartKey) {
      const picked = String(picker.weekStartKey(dateValue || picker.today?.() || localDateKey()) || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(picked)) return picked;
    }
    const seed = String(dateValue || localDateKey()).slice(0, 10);
    const date = new Date(`${/^\d{4}-\d{2}-\d{2}$/.test(seed) ? seed : localDateKey()}T00:00:00`);
    if (Number.isNaN(date.getTime())) return localDateKey();
    const diff = (date.getDay() - 3 + 7) % 7;
    date.setDate(date.getDate() - diff);
    return localDateKey(date);
  }

  function weekEndKey(weekStart) {
    const picker = window.BremDatePicker;
    if (picker?.weekEndKey) return picker.weekEndKey(weekStartKey(weekStart));
    const date = new Date(`${weekStartKey(weekStart)}T00:00:00`);
    date.setDate(date.getDate() + 6);
    return localDateKey(date);
  }

  function formatWeekRange(weekStart) {
    const picker = window.BremDatePicker;
    if (picker?.formatWednesdayWeekRange) return picker.formatWednesdayWeekRange(weekStartKey(weekStart));
    return `${weekStartKey(weekStart)} ~ ${weekEndKey(weekStart)}`;
  }

  function formatDateShort(value) {
    if (!value) return '-';
    return new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(`${String(value).slice(0, 10)}T00:00:00`));
  }

  function ensureWeek() {
    // 이미 값이 있어도 수요일이 아니면 그 주의 수요일로 보정한다.
    state.weekStart = weekStartKey(state.weekStart || localDateKey());
    return state.weekStart;
  }

  function setWeek(value) {
    const next = weekStartKey(value || localDateKey());
    if (next === state.weekStart) {
      renderWeekControls();
      return;
    }
    state.weekStart = next;
    invalidateWeekStatsIndex();
    renderWeekControls();
    if (state.tab === 'org') void refreshOrgMemberPanel({ force: false });
    else if (state.tab === 'org-list') void refreshOrgList({ force: false });
    else if (state.tab === 'unassigned') renderUnassignedList();
    else {
      void ensureDriverMgmtStatsLoaded({ force: false });
      renderRegionDetail();
    }
  }

  function shiftWeek(deltaWeeks) {
    const base = ensureWeek();
    const date = new Date(`${base}T00:00:00`);
    date.setDate(date.getDate() + deltaWeeks * 7);
    setWeek(localDateKey(date));
  }

  function renderWeekControls() {
    const week = ensureWeek();
    const label = `${formatDateShort(week)}(수) 주`;
    const rangeText = formatWeekRange(week);
    const orgBtn = $('#driverOrgWeekBtn');
    if (orgBtn) orgBtn.textContent = label;
    const orgListBtn = $('#driverOrgListWeekBtn');
    if (orgListBtn) orgListBtn.textContent = label;
    const regionBtn = $('#driverRegionWeekBtn');
    if (regionBtn) regionBtn.textContent = label;
    const orgHidden = $('#driverOrgWeek');
    if (orgHidden) orgHidden.value = week;
    const regionHidden = $('#driverRegionWeek');
    if (regionHidden) regionHidden.value = week;
    const orgRange = $('#driverOrgWeekRange');
    if (orgRange) orgRange.textContent = rangeText;
    const orgListRange = $('#driverOrgListWeekRange');
    if (orgListRange) orgListRange.textContent = rangeText;
    const regionRange = $('#driverRegionWeekRange');
    if (regionRange) regionRange.textContent = rangeText;
  }

  // 하위 호환 별칭
  function renderOrgWeekControls() {
    renderWeekControls();
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(message) {
    document.dispatchEvent(new CustomEvent('brem-admin-toast', { detail: { message } }));
  }

  function createId() {
    return window.BremStorage?.createId?.() || `id_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function makeDriverLoginId(driver) {
    const make = window.BremDriverUtils?.makeDriverLoginId;
    if (typeof make === 'function') return make(driver);
    const name = String(driver?.name || '').replace(/\s/g, '');
    const phone = String(driver?.phone || '').replace(/[^0-9]/g, '').slice(-4);
    return phone ? `${name}${phone}` : name;
  }

  function regionAssignedNameHtml(driver) {
    const name = String(driver?.name || '').trim() || '-';
    const erpId = String(makeDriverLoginId(driver) || '').trim();
    const erpHtml = erpId
      ? ` <span class="driver-region-erp-id" title="ERP ID">${escapeHtml(erpId)}</span>`
      : '';
    return `<strong>${escapeHtml(name)}</strong>${erpHtml}`;
  }

  const CoupangRegion = window.BremCoupangRegion || {};

  function shortCoupangRegion(name) {
    return CoupangRegion.shortCoupangRegionLabel
      ? CoupangRegion.shortCoupangRegionLabel(name)
      : String(name || '').replace(/\s+/g, '').trim();
  }

  function displayCoupangRegion(name) {
    if (CoupangRegion.visibleCoupangRegionLabel) return CoupangRegion.visibleCoupangRegionLabel(name);
    return CoupangRegion.displayCoupangRegionLabel
      ? CoupangRegion.displayCoupangRegionLabel(name)
      : shortCoupangRegion(name);
  }

  function coupangZBases(regions) {
    return CoupangRegion.coupangZBases ? CoupangRegion.coupangZBases(regions) : new Set();
  }

  function collapseCoupangZTwins(regions) {
    return CoupangRegion.collapseCoupangZTwins ? CoupangRegion.collapseCoupangZTwins(regions) : (regions || []);
  }

  function riderMatchesCoupangRegion(value, region, zBases) {
    if (CoupangRegion.riderMatchesCoupangRegion) {
      return CoupangRegion.riderMatchesCoupangRegion(value, region, zBases);
    }
    const raw = String(value || '').trim();
    return Boolean(raw && region && (raw === region.label || raw === region.vendorId || raw === region.key));
  }

  function isDriverManagementSectionActive() {
    return Boolean(document.getElementById('driver-management')?.classList.contains('active'));
  }

  function stopRegionRankingPoll() {
    if (state.regionRankingPollTimer) {
      clearInterval(state.regionRankingPollTimer);
      state.regionRankingPollTimer = null;
    }
  }

  function startRegionRankingPoll() {
    stopRegionRankingPoll();
    state.regionRankingPollTimer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (!isDriverManagementSectionActive()) return;
      if (state.tab !== 'region') return;
      if (!selectedRegion()) return;
      if (state.regionRankingBusy) return;
      const region = selectedRegion();
      const week = ensureWeek();
      const cacheKey = `${region.platform}|${region.key}|${week}`;
      const cached = state.regionRankingCache.get(cacheKey);
      // 캐시가 있으면 폴링은 실시간만 조용히 갱신 (강제 전체 재로드 없음)
      void loadRegionRanking({ silent: Boolean(cached) });
    }, REGION_RANKING_POLL_MS);
  }

  function setTab(tab, options = {}) {
    const next = String(tab || 'org');
    if (next === 'detail') {
      window.BremDriverDetailSearch?.togglePanel?.();
      return;
    }
    const detailTabs = new Set(['region', 'org-list', 'unassigned']);
    state.tab = detailTabs.has(next) ? next : 'org';
    $$('[data-driver-mgmt-tab]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.driverMgmtTab === state.tab);
    });
    $$('[data-driver-mgmt-panel]').forEach(panel => {
      panel.hidden = panel.dataset.driverMgmtPanel !== state.tab;
    });
    if (state.tab === 'org') {
      stopRegionRankingPoll();
      renderOrg();
      void (async () => {
        await ensureDriverMgmtStatsLoaded({ force: false });
        await ensureOrgRegionsLoaded();
        renderOrg();
      })();
      return;
    }
    if (state.tab === 'org-list') {
      stopRegionRankingPoll();
      void refreshOrgList({ force: false });
      return;
    }
    if (state.tab === 'unassigned') {
      stopRegionRankingPoll();
      void refreshUnassigned();
      return;
    }
    // refresh() 경로에서는 skipRegionLoad 로 이중 refreshRegions 를 막는다.
    if (!options.skipRegionLoad) void refreshRegions();
    startRegionRankingPoll();
  }

  /** 저장하지 않은 조직도 편집이 있는지 표시 — 백그라운드 새로고침이 덮어쓰는 것을 막는다. */
  function markOrgDirty() {
    state.orgDirty = true;
  }

  function loadOrg(options = {}) {
    // 저장 안 한 편집 내용을 백그라운드 데이터 동기화(brem-*-data-ready)가 덮어써 사라지게 하던 문제 방지.
    // 명시적으로 force 를 준 경우(저장 직후 등)에만 서버 값으로 다시 읽는다.
    if (state.orgDirty && options.force !== true) return;
    const chart = window.BremStorage?.driverOrgChart?.get?.() || { nodes: [], topRepNodeId: '', topRepRegions: [] };
    state.org = {
      nodes: Array.isArray(chart.nodes) ? chart.nodes : [],
      topRepNodeId: String(chart.topRepNodeId || '').trim(),
      topRepRegions: Array.isArray(chart.topRepRegions) ? chart.topRepRegions : []
    };
    state.orgDirty = false;
  }

  function resolveLeaderName(leaderRef) {
    if (!leaderRef?.id) return '';
    const resolved = resolveOrgMemberName(leaderRef);
    return resolved?.name || '';
  }

  function aggregateDriverIdsStats(driverIds, weekStart = ensureWeek()) {
    let coupangCalls = 0;
    let baeminCalls = 0;
    let coupangFee = 0;
    let baeminFee = 0;
    const seen = new Set();
    (driverIds || []).forEach(rawId => {
      const id = String(rawId || '').trim();
      if (!id || seen.has(id)) return;
      seen.add(id);
      const coupang = driverCallAndFee(id, weekStart, 'coupang');
      const baemin = driverCallAndFee(id, weekStart, 'baemin');
      coupangCalls += coupang.callCount;
      baeminCalls += baemin.callCount;
      coupangFee += coupang.deliveryFee;
      baeminFee += baemin.deliveryFee;
    });
    return {
      driverCount: seen.size,
      coupangCalls,
      baeminCalls,
      coupangFee,
      baeminFee,
      totalCalls: coupangCalls + baeminCalls,
      totalFee: coupangFee + baeminFee
    };
  }

  function driversMatchingRegionSpec(region) {
    if (!region) return [];
    const platform = region.platform === 'coupang' ? 'coupang' : 'baemin';
    const list = (typeof window.BremStorage?.drivers?.getAllKnownById === 'function'
      ? window.BremStorage.drivers.getAllKnownById()
      : window.BremStorage?.drivers?.getAll?.()) || [];
    return list.filter(driver => {
      const value = driverRegionValue(driver, platform);
      if (!value) return false;
      if (platform === 'baemin') {
        return value === region.label
          || value === region.partnerId
          || value === region.key
          || (region.partnerId && String(region.partnerId).length >= 6 && value.includes(region.partnerId));
      }
      const picked = CoupangRegion.pickCoupangCatalogRegion
        ? CoupangRegion.pickCoupangCatalogRegion(state.coupangRegions, value)
        : null;
      if (picked) return String(picked.key || '') === String(region.key || '');
      return riderMatchesCoupangRegion(value, region, state.coupangRegions);
    });
  }

  function topRepRegionDriverIds() {
    const byId = new Map();
    (state.org.topRepRegions || []).forEach(region => {
      driversMatchingRegionSpec(region).forEach(driver => {
        if (driver?.id) byId.set(driver.id, driver);
      });
    });
    return [...byId.keys()];
  }

  function isTopRepRegionSelected(platform, key) {
    const k = String(key || '').trim();
    return (state.org.topRepRegions || []).some(item => (
      item.platform === platform && String(item.key || '') === k
    ));
  }

  function toggleTopRepRegion(region) {
    if (!region?.key) return;
    const platform = region.platform === 'coupang' ? 'coupang' : 'baemin';
    const key = String(region.key).trim();
    const list = Array.isArray(state.org.topRepRegions) ? [...state.org.topRepRegions] : [];
    const idx = list.findIndex(item => item.platform === platform && String(item.key) === key);
    if (idx >= 0) list.splice(idx, 1);
    else {
      list.push({
        platform,
        key,
        label: region.label || key,
        partnerId: region.partnerId || (platform === 'baemin' ? key : ''),
        vendorId: region.vendorId || ''
      });
    }
    state.org.topRepRegions = list;
    markOrgDirty();
    renderOrgMemberPanel();
  }

  async function ensureOrgRegionsLoaded() {
    if (!state.baeminRegions.length) await fetchBaeminRegions();
    if (!state.coupangRegions.length) await fetchCoupangRegions();
  }

  function renderTopRepRegionChecks() {
    const baeminEl = $('#driverOrgTopRepBaeminChecks');
    const coupangEl = $('#driverOrgTopRepCoupangChecks');
    if (baeminEl) {
      baeminEl.innerHTML = (state.baeminRegions || []).length
        ? state.baeminRegions.map(region => {
          const checked = isTopRepRegionSelected('baemin', region.key) ? ' checked' : '';
          return `<label class="driver-org-region-check">
            <input type="checkbox" data-org-toprep-region="baemin" data-region-key="${escapeHtml(region.key)}"${checked}>
            <span>${escapeHtml(region.label || region.key)}${region.partnerId ? ` (${escapeHtml(region.partnerId)})` : ''}</span>
          </label>`;
        }).join('')
        : '<p class="empty">배민 지역 없음 · 지역 새로고침</p>';
    }
    if (coupangEl) {
      coupangEl.innerHTML = (state.coupangRegions || []).length
        ? state.coupangRegions.map(region => {
          const checked = isTopRepRegionSelected('coupang', region.key) ? ' checked' : '';
          return `<label class="driver-org-region-check">
            <input type="checkbox" data-org-toprep-region="coupang" data-region-key="${escapeHtml(region.key)}"${checked}>
            <span>${escapeHtml(region.label || region.key)}</span>
          </label>`;
        }).join('')
        : '<p class="empty">쿠팡 지역 없음 · 지역 새로고침</p>';
    }
  }

  function roots() {
    return state.org.nodes
      .filter(node => !node.parentId || !state.org.nodes.some(n => n.id === node.parentId))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label, 'ko'));
  }

  function childrenOf(parentId) {
    return state.org.nodes
      .filter(node => node.parentId === parentId)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label, 'ko'));
  }

  function formatNumber(value) {
    return Number(value || 0).toLocaleString('ko-KR');
  }

  /**
   * 기사지역관리·조직도 수치 출처
   * - 콜수: 날짜마다 콜수 입력이 있으면 그 날을 쓰고, 없는 날은 일정산 orderCount
   * - 배달료: 일정산 업로드(daily_settlements / settlements)의 deliveryAmount
   *   (쿠팡 기본정산 AL, 배민 건별 AI — 업로드·매칭된 금액만 합산)
   */
  function invalidateWeekStatsIndex() {
    state.weekStatsIndex = null;
    state.weekStatsIndexWeek = '';
  }

  function invalidateRegionMemberCache() {
    state.regionMemberCache = { fingerprint: '', byKey: new Map() };
  }

  function buildWeekStatsIndex(weekStart = ensureWeek()) {
    const start = weekStartKey(weekStart);
    const end = weekEndKey(start);
    if (state.weekStatsIndex && state.weekStatsIndexWeek === start) {
      return state.weekStatsIndex;
    }

    const map = new Map();
    const touch = (driverId, platform) => {
      const key = `${driverId}|${platform}`;
      let row = map.get(key);
      if (!row) {
        row = {
          callCount: 0,
          deliveryFee: 0,
          feeByDay: new Map(),
          orderByDay: new Map(),
          callByDay: new Map()
        };
        map.set(key, row);
      }
      return row;
    };

    (window.BremStorage?.calls?.getAll?.() || []).forEach(call => {
      const id = String(call.driverId || '').trim();
      if (!id) return;
      const platform = String(call.platform || '').toLowerCase();
      if (platform !== 'coupang' && platform !== 'baemin') return;
      const day = String(call.date || '').slice(0, 10);
      if (!day || day < start || day > end) return;
      const bucket = touch(id, platform);
      const count = Math.max(0, Number(call.count || call.orderCount || 0));
      bucket.callByDay.set(day, (bucket.callByDay.get(day) || 0) + count);
    });

    (window.BremStorage?.settlements?.getAll?.() || []).forEach(row => {
      const id = String(row.driverId || '').trim();
      if (!id) return;
      const platform = String(row.platform || '').toLowerCase();
      if (platform !== 'coupang' && platform !== 'baemin') return;
      const day = String(row.period || row.date || '').slice(0, 10);
      if (!day || day < start || day > end) return;
      const bucket = touch(id, platform);
      const appliedAt = String(row.appliedAt || '');
      const prevFee = bucket.feeByDay.get(day);
      if (!prevFee || appliedAt >= prevFee.appliedAt) {
        bucket.feeByDay.set(day, {
          deliveryFee: Math.max(0, Number(row.deliveryAmount ?? row.settlementAmount ?? 0)),
          appliedAt
        });
      }
      const prevOrder = bucket.orderByDay.get(day);
      if (!prevOrder || appliedAt >= prevOrder.appliedAt) {
        bucket.orderByDay.set(day, {
          orderCount: Math.max(0, Math.round(Number(row.orderCount ?? row.callCount ?? 0))),
          appliedAt
        });
      }
    });

    map.forEach(row => {
      let deliveryFee = 0;
      row.feeByDay.forEach(day => {
        deliveryFee += day.deliveryFee;
      });
      row.deliveryFee = deliveryFee;
      const days = new Set([...row.callByDay.keys(), ...row.orderByDay.keys()]);
      let callCount = 0;
      days.forEach(day => {
        if (row.callByDay.has(day)) callCount += row.callByDay.get(day);
        else callCount += row.orderByDay.get(day)?.orderCount || 0;
      });
      row.callCount = callCount;
      delete row.feeByDay;
      delete row.orderByDay;
      delete row.callByDay;
    });

    state.weekStatsIndexWeek = start;
    state.weekStatsIndex = map;
    return map;
  }

  function driverCallAndFee(driverId, weekStart = ensureWeek(), platformFilter = '') {
    const id = String(driverId || '').trim();
    if (!id) return { callCount: 0, deliveryFee: 0 };
    const index = buildWeekStatsIndex(weekStart);
    const platforms = platformFilter === 'coupang' || platformFilter === 'baemin'
      ? [platformFilter]
      : ['coupang', 'baemin'];
    let callCount = 0;
    let deliveryFee = 0;
    platforms.forEach(platform => {
      const row = index.get(`${id}|${platform}`);
      if (!row) return;
      callCount += row.callCount;
      deliveryFee += row.deliveryFee;
    });
    return { callCount, deliveryFee };
  }

  /** 선택 정산주에 올라온 일정산 건수·금액 요약 (진단용) */
  function weekSettlementCoverage(weekStart = ensureWeek()) {
    const start = weekStartKey(weekStart);
    const end = weekEndKey(start);
    const rows = window.BremStorage?.settlements?.getAll?.() || [];
    let coupangRows = 0;
    let baeminRows = 0;
    let coupangFee = 0;
    let baeminFee = 0;
    rows.forEach(row => {
      const day = String(row.period || row.date || '').slice(0, 10);
      if (!day || day < start || day > end) return;
      const fee = Math.max(0, Number(row.deliveryAmount ?? row.settlementAmount ?? 0));
      const platform = String(row.platform || '').toLowerCase();
      if (platform === 'baemin') {
        baeminRows += 1;
        baeminFee += fee;
      } else if (platform === 'coupang') {
        coupangRows += 1;
        coupangFee += fee;
      }
    });
    return {
      loadedTotal: rows.length,
      coupangRows,
      baeminRows,
      weekRows: coupangRows + baeminRows,
      coupangFee,
      baeminFee
    };
  }

  async function refreshOrgMemberPanel(options = {}) {
    state.statsLoadTried = false;
    state.statsLoadError = '';
    await ensureDriverMgmtStatsLoaded({ force: options.force === true });
    renderOrgMemberPanel();
  }

  function isRankingVisibleMode(mode) {
    // 미노출도 집계·순위에는 포함 (기사앱 대시보드만 숨김)
    return mode === 'full' || mode === 'metrics' || mode === 'hidden';
  }

  function buildLocalWeeklyRanking(region, weekStart, platform) {
    if (!region) return [];
    return driversInRegion(region)
      .filter(driver => isRankingVisibleMode(getDriverRegionMode(platform, region.key, driver.id)))
      .map(driver => {
        const stats = driverCallAndFee(driver.id, weekStart, platform);
        return {
          driverId: driver.id,
          name: driver.name || '-',
          callCount: Number(stats.callCount || 0)
        };
      })
      .filter(row => row.callCount > 0)
      .sort((a, b) => b.callCount - a.callCount || String(a.name).localeCompare(String(b.name), 'ko'))
      .slice(0, 10)
      .map((row, index) => ({ ...row, rank: index + 1 }));
  }

  function descendantNodeIds(rootId) {
    const ids = [];
    const queue = [rootId];
    const seen = new Set();
    while (queue.length) {
      const id = queue.shift();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      childrenOf(id).forEach(child => queue.push(child.id));
    }
    return ids;
  }

  function collectSubtreeMemberEntries(rootNode) {
    if (!rootNode) return [];
    const entries = [];
    descendantNodeIds(rootNode.id).forEach(nodeId => {
      const node = state.org.nodes.find(item => item.id === nodeId);
      if (!node) return;
      (node.memberRefs || []).forEach(ref => {
        entries.push({
          kind: ref.kind === 'admin' ? 'admin' : 'driver',
          id: ref.id,
          nodeId: node.id,
          boxLabel: node.label || '이름 없음',
          isDirect: node.id === rootNode.id
        });
      });
    });
    return entries;
  }

  function memberSummary(node) {
    const n = (node.memberRefs || []).length;
    const c = childrenOf(node.id).length;
    return `인원 ${n} · 하위 ${c}`;
  }

  function renderOrgTreeHtml(nodes, isRoot = false) {
    if (!nodes.length) return '';
    const cls = isRoot ? ' class="driver-org-tree"' : '';
    return `<ul${cls}>${nodes.map(node => {
      const isTopRep = state.org.topRepNodeId === node.id;
      const leaderName = resolveLeaderName(node.leaderRef);
      const badges = [
        isTopRep ? '<span class="driver-org-badge driver-org-badge--toprep">대표</span>' : '',
        leaderName ? `<span class="driver-org-badge driver-org-badge--crew" title="크루장">크루장 ${escapeHtml(leaderName)}</span>` : ''
      ].filter(Boolean).join('');
      return `
      <li>
        <button type="button" class="driver-org-node${state.selectedNodeId === node.id ? ' is-selected' : ''}${isTopRep ? ' is-toprep' : ''}" data-org-node="${escapeHtml(node.id)}">
          <span class="driver-org-node-label">${escapeHtml(node.label || '이름 없음')}</span>
          ${badges ? `<span class="driver-org-node-badges">${badges}</span>` : ''}
          <small>${escapeHtml(memberSummary(node))}</small>
        </button>
        ${renderOrgTreeHtml(childrenOf(node.id), false)}
      </li>`;
    }).join('')}</ul>`;
  }

  function renderOrgMemberPanel() {
    const panel = $('#driverOrgMemberPanel');
    const rows = $('#driverOrgMemberRows');
    const foot = $('#driverOrgMemberFoot');
    const title = $('#driverOrgMemberPanelTitle');
    const summary = $('#driverOrgMemberPanelSummary');
    const totalsEl = $('#driverOrgWeekTotals');
    const topRepPanel = $('#driverOrgTopRepPanel');
    const dualTotals = $('#driverOrgDualTotals');
    if (!panel || !rows) return;

    const node = selectedNode();
    if (!node) {
      panel.hidden = true;
      rows.innerHTML = '';
      if (foot) foot.innerHTML = '';
      if (totalsEl) totalsEl.textContent = '';
      if (topRepPanel) topRepPanel.hidden = true;
      return;
    }

    panel.hidden = false;
    renderOrgWeekControls();
    const isTopRep = state.org.topRepNodeId === node.id;
    if (title) {
      title.textContent = isTopRep
        ? `「${node.label}」 대표박스 · 소속 목록 (하위 포함)`
        : `「${node.label}」 소속 목록 (하위 포함)`;
    }

    const week = ensureWeek();
    const entries = collectSubtreeMemberEntries(node);
    let totalCoupangCalls = 0;
    let totalBaeminCalls = 0;
    let totalCoupangFee = 0;
    let totalBaeminFee = 0;
    const countedDrivers = new Set();
    const people = entries.map(entry => {
      if (entry.kind === 'admin') {
        const resolved = resolveOrgMemberName(entry);
        const boxNode = state.org.nodes.find(n => n.id === entry.nodeId);
        const isCrew = boxNode?.leaderRef?.kind === 'admin' && boxNode?.leaderRef?.id === entry.id;
        return {
          kind: '관리자',
          name: resolved?.name || '관리자',
          boxLabel: entry.boxLabel,
          crewTag: isCrew,
          coupangCalls: '-',
          baeminCalls: '-',
          coupangFee: '-',
          baeminFee: '-',
          deliveryFee: '-',
          nodeId: entry.nodeId,
          memberKind: 'admin',
          memberId: entry.id
        };
      }
      const resolved = resolveOrgMemberName(entry);
      const boxNode = state.org.nodes.find(n => n.id === entry.nodeId);
      const isCrew = boxNode?.leaderRef?.kind === 'driver' && boxNode?.leaderRef?.id === entry.id;
      const coupang = driverCallAndFee(entry.id, week, 'coupang');
      const baemin = driverCallAndFee(entry.id, week, 'baemin');
      const deliveryFee = coupang.deliveryFee + baemin.deliveryFee;
      if (!countedDrivers.has(entry.id)) {
        countedDrivers.add(entry.id);
        totalCoupangCalls += coupang.callCount;
        totalBaeminCalls += baemin.callCount;
        totalCoupangFee += coupang.deliveryFee;
        totalBaeminFee += baemin.deliveryFee;
      }
      return {
        kind: '기사',
        name: resolved?.name || '이름 없음',
        boxLabel: entry.boxLabel,
        crewTag: isCrew,
        coupangCalls: formatNumber(coupang.callCount),
        baeminCalls: formatNumber(baemin.callCount),
        coupangFee: `${formatNumber(coupang.deliveryFee)}원`,
        baeminFee: `${formatNumber(baemin.deliveryFee)}원`,
        deliveryFee: `${formatNumber(deliveryFee)}원`,
        nodeId: entry.nodeId,
        memberKind: 'driver',
        memberId: entry.id
      };
    });

    if (summary) {
      const driverCount = entries.filter(ref => ref.kind !== 'admin').length;
      const adminCount = entries.length - driverCount;
      const directCount = entries.filter(ref => ref.isDirect).length;
      const crewName = resolveLeaderName(node.leaderRef);
      summary.textContent = `기사 ${driverCount}명 · 관리자 ${adminCount}명 · 직속 ${directCount}명`
        + (crewName ? ` · 크루장 ${crewName}` : '')
        + (isTopRep ? ' · 대표박스' : '')
        + ' (하위 포함)';
    }

    const totalFee = totalCoupangFee + totalBaeminFee;
    const totalCalls = totalCoupangCalls + totalBaeminCalls;
    if (totalsEl) {
      const cover = weekSettlementCoverage(week);
      const feeLine = `쿠팡배달료 ${formatNumber(totalCoupangFee)}원 · 배민배달료 ${formatNumber(totalBaeminFee)}원 · 배달료합계 ${formatNumber(totalFee)}원`;
      const callLine = `쿠팡콜 ${formatNumber(totalCoupangCalls)} · 배민콜 ${formatNumber(totalBaeminCalls)} · 콜수합계 ${formatNumber(totalCalls)}`;
      if (!cover.loadedTotal && !state.statsLoadTried) {
        totalsEl.textContent = `조직 합계 · ${callLine} · 일정산·콜수 불러오는 중…`;
      } else if (!cover.loadedTotal) {
        totalsEl.textContent = `조직 합계 · ${callLine} · 일정산을 못 불러옴${state.statsLoadError ? ` (${state.statsLoadError})` : ''} — 일정산 메뉴에서 업로드 후 주차 이동하거나 새로고침`;
      } else if (cover.weekRows <= 0) {
        totalsEl.textContent = `조직 합계 · ${callLine} · ${feeLine} · 이 주(수~화) 일정산 0건 — 해당 일 쿠팡/배민 일정산을 올리면 배달료가 채워집니다`;
      } else {
        totalsEl.textContent = `조직 합계 · ${callLine} · ${feeLine} · 이 주 일정산 ${formatNumber(cover.weekRows)}건(쿠팡 ${formatNumber(cover.coupangRows)} · 배민 ${formatNumber(cover.baeminRows)})`;
      }
    }

    if (topRepPanel) {
      topRepPanel.hidden = !isTopRep;
      if (isTopRep) {
        void ensureOrgRegionsLoaded().then(() => {
          if (state.selectedNodeId !== node.id || state.org.topRepNodeId !== node.id) return;
          renderTopRepRegionChecks();
        });
        renderTopRepRegionChecks();
        const regionStats = aggregateDriverIdsStats(topRepRegionDriverIds(), week);
        if (dualTotals) {
          dualTotals.innerHTML = `
            <div class="driver-org-dual-card">
              <strong>조직 인원 합계</strong>
              <p>콜수 ${formatNumber(totalCalls)} (쿠팡 ${formatNumber(totalCoupangCalls)} · 배민 ${formatNumber(totalBaeminCalls)})</p>
              <p>배달료 ${formatNumber(totalFee)}원 (쿠팡 ${formatNumber(totalCoupangFee)} · 배민 ${formatNumber(totalBaeminFee)})</p>
              <p class="form-help">하위 포함 배정 인원</p>
            </div>
            <div class="driver-org-dual-card">
              <strong>선택 지역 합계</strong>
              <p>기사 ${formatNumber(regionStats.driverCount)}명 · 콜수 ${formatNumber(regionStats.totalCalls)} (쿠팡 ${formatNumber(regionStats.coupangCalls)} · 배민 ${formatNumber(regionStats.baeminCalls)})</p>
              <p>배달료 ${formatNumber(regionStats.totalFee)}원 (쿠팡 ${formatNumber(regionStats.coupangFee)} · 배민 ${formatNumber(regionStats.baeminFee)})</p>
              <p class="form-help">선택 지역 등록 기사 전원 (조직 배정과 무관)</p>
            </div>`;
        }
      }
    }

    rows.innerHTML = people.length
      ? people.map(person => `
        <tr>
          <td>${escapeHtml(person.kind)}${person.crewTag ? ' <span class="driver-org-badge driver-org-badge--crew">크루장</span>' : ''}</td>
          <td><strong>${escapeHtml(person.name)}</strong></td>
          <td>${escapeHtml(person.boxLabel)}</td>
          <td class="weekly-amount-cell">${escapeHtml(person.coupangCalls)}</td>
          <td class="weekly-amount-cell">${escapeHtml(person.baeminCalls)}</td>
          <td class="weekly-amount-cell">${escapeHtml(person.coupangFee)}</td>
          <td class="weekly-amount-cell">${escapeHtml(person.baeminFee)}</td>
          <td class="weekly-amount-cell">${escapeHtml(person.deliveryFee)}</td>
          <td>
            <button type="button" class="small-btn danger"
              data-org-unassign-node="${escapeHtml(person.nodeId)}"
              data-org-unassign-kind="${escapeHtml(person.memberKind)}"
              data-org-unassign-id="${escapeHtml(person.memberId)}">체크해제</button>
          </td>
        </tr>`).join('')
      : '<tr><td colspan="9" class="empty">소속된 인원이 없습니다. 오른쪽에서 기사·관리자를 체크하세요.</td></tr>';

    if (foot) {
      foot.innerHTML = people.length
        ? `<tr class="driver-org-total-row">
            <td></td>
            <td class="driver-org-total-label">총합계</td>
            <td></td>
            <td class="weekly-amount-cell">${formatNumber(totalCoupangCalls)}</td>
            <td class="weekly-amount-cell">${formatNumber(totalBaeminCalls)}</td>
            <td class="weekly-amount-cell">${formatNumber(totalCoupangFee)}원</td>
            <td class="weekly-amount-cell">${formatNumber(totalBaeminFee)}원</td>
            <td class="weekly-amount-cell">${formatNumber(totalFee)}원</td>
            <td></td>
          </tr>`
        : '';
    }
  }

  async function unassignOrgMember(nodeId, kind, memberId) {
    const node = state.org.nodes.find(item => item.id === nodeId);
    if (!node) return;
    const nextKind = kind === 'admin' ? 'admin' : 'driver';
    const before = (node.memberRefs || []).length;
    node.memberRefs = (node.memberRefs || []).filter(ref => !(ref.kind === nextKind && ref.id === memberId));
    if (node.memberRefs.length === before) return;
    if (node.leaderRef?.kind === nextKind && node.leaderRef?.id === memberId) {
      node.leaderRef = null;
    }
    try {
      await window.BremStorage.driverOrgChart.save(state.org);
      state.orgDirty = false;
      showToast('박스에서 제외했습니다.');
      loadOrg({ force: true });
      renderOrg();
    } catch (error) {
      showToast(error.message || '제외에 실패했습니다.');
    }
  }

  function renderOrg() {
    const canvas = $('#driverOrgCanvas');
    if (!canvas) return;
    const top = roots();
    if (!top.length) {
      canvas.innerHTML = '<p class="empty">박스가 없습니다. 「루트 박스 추가」로 시작하세요.</p>';
    } else {
      canvas.innerHTML = renderOrgTreeHtml(top, true);
    }
    renderOrgEditor();
    renderOrgMemberPanel();
    if (state.tab === 'org-list') renderOrgList();
  }

  const missingOrgDriverHydrate = new Set();
  const missingOrgDriverFailed = new Set();
  const missingOrgDriverNames = new Map();

  function resolveOrgMemberName(ref) {
    if (!ref?.id) return null;
    if (ref.kind === 'admin') {
      const account = window.BremStorage?.auth?.getAdminAccountById?.(ref.id)
        || (window.BremStorage?.auth?.getAdminAccounts?.() || []).find(item => item.id === ref.id);
      return {
        kind: 'admin',
        name: account?.name || account?.loginId || '관리자'
      };
    }
    const id = String(ref.id || '').trim();
    let driver = window.BremStorage?.drivers?.getById?.(id);
    if (!driver && typeof window.BremStorage?.drivers?.getAllKnownById === 'function') {
      driver = (window.BremStorage.drivers.getAllKnownById() || []).find(item => String(item.id || '').trim() === id) || null;
    }
    if (driver?.name) {
      return { kind: 'driver', name: driver.name };
    }
    if (driver) {
      return { kind: 'driver', name: makeDriverLoginId(driver) || '이름 없음' };
    }
    if (missingOrgDriverNames.has(id)) {
      return { kind: 'driver', name: missingOrgDriverNames.get(id) };
    }
    // 일정산에 남은 이름 (중복제거로 drivers 목록에서 빠졌거나 세션 캐시에 없을 때)
    const settlementRow = (window.BremStorage?.settlements?.getAll?.() || [])
      .find(row => String(row.driverId || '').trim() === id);
    const settlementName = String(
      settlementRow?.driverName || settlementRow?.name || settlementRow?.rawName || settlementRow?.rawData?.driverName || ''
    ).trim();
    if (settlementName) {
      missingOrgDriverNames.set(id, settlementName);
      return { kind: 'driver', name: settlementName };
    }
    if (missingOrgDriverFailed.has(id)) {
      return { kind: 'driver', name: '삭제된 기사' };
    }
    // 목록 동기화 중에는 기사마다 fetchById 하지 않는다. 수백 건이 동시에 나가 서버가 멈춘다.
    if (driversListStillSyncing()) {
      return { kind: 'driver', name: '이름 불러오는 중…' };
    }
    void hydrateMissingOrgDriverName(id);
    return { kind: 'driver', name: '이름 불러오는 중…' };
  }

  async function hydrateMissingOrgDriverName(driverId) {
    const id = String(driverId || '').trim();
    if (!id || missingOrgDriverHydrate.has(id) || missingOrgDriverFailed.has(id) || missingOrgDriverNames.has(id)) {
      return;
    }
    missingOrgDriverHydrate.add(id);
    try {
      const driver = await window.BremStorage?.drivers?.fetchById?.(id, { force: true });
      const name = String(driver?.name || '').trim()
        || (driver ? (makeDriverLoginId(driver) || '') : '');
      if (name) {
        // getById 가 중복제거로 비어도 이름은 캐시에 고정 — 재조회 루프 방지
        missingOrgDriverNames.set(id, name);
      } else {
        missingOrgDriverFailed.add(id);
        missingOrgDriverNames.set(id, '삭제된 기사');
      }
      if (state.tab === 'org' || state.tab === 'org-list') {
        renderOrgMemberPanel();
        if (state.tab === 'org-list') renderOrgList();
      }
    } catch (error) {
      missingOrgDriverFailed.add(id);
      missingOrgDriverNames.set(id, '삭제된 기사');
      console.warn('[driver-mgmt] org driver name hydrate failed:', id, error);
      if (state.tab === 'org' || state.tab === 'org-list') renderOrgMemberPanel();
    } finally {
      missingOrgDriverHydrate.delete(id);
    }
  }

  function collectOrgListRows() {
    const week = ensureWeek();
    // 크루장이 지정된 박스만 — 그게 조직도 정리의 기준
    const crewBoxes = state.org.nodes.filter(node => node.leaderRef?.id);
    return crewBoxes.map(node => {
      const entries = collectSubtreeMemberEntries(node);
      const driverIds = [];
      const seen = new Set();
      entries.forEach(entry => {
        if (entry.kind === 'admin') return;
        const id = String(entry.id || '').trim();
        if (!id || seen.has(id)) return;
        seen.add(id);
        driverIds.push(id);
      });
      const stats = aggregateDriverIdsStats(driverIds, week);
      return {
        id: node.id,
        label: node.label || '이름 없음',
        leaderName: resolveLeaderName(node.leaderRef) || '-',
        people: driverIds.length,
        coupangCalls: stats.coupangCalls,
        baeminCalls: stats.baeminCalls,
        coupangFee: stats.coupangFee,
        baeminFee: stats.baeminFee,
        isTopRep: state.org.topRepNodeId === node.id
      };
    }).sort((a, b) => String(a.leaderName).localeCompare(String(b.leaderName), 'ko')
      || String(a.label).localeCompare(String(b.label), 'ko'));
  }

  function buildOrgListCrewDriverRows(node) {
    if (!node) return [];
    const week = ensureWeek();
    const entries = collectSubtreeMemberEntries(node).filter(entry => entry.kind !== 'admin');
    const byDriver = new Map();
    entries.forEach(entry => {
      const id = String(entry.id || '').trim();
      if (!id) return;
      let row = byDriver.get(id);
      if (!row) {
        const resolved = resolveOrgMemberName(entry);
        const coupang = driverCallAndFee(id, week, 'coupang');
        const baemin = driverCallAndFee(id, week, 'baemin');
        row = {
          id,
          name: resolved?.name || '이름 없음',
          boxLabels: new Set(),
          isCrew: false,
          coupangCalls: coupang.callCount,
          baeminCalls: baemin.callCount,
          coupangFee: coupang.deliveryFee,
          baeminFee: baemin.deliveryFee,
          totalFee: coupang.deliveryFee + baemin.deliveryFee,
          totalCalls: coupang.callCount + baemin.callCount
        };
        byDriver.set(id, row);
      }
      row.boxLabels.add(entry.boxLabel || '이름 없음');
      const boxNode = state.org.nodes.find(n => n.id === entry.nodeId);
      if (boxNode?.leaderRef?.kind === 'driver' && boxNode?.leaderRef?.id === id) {
        row.isCrew = true;
      }
    });
    return [...byDriver.values()]
      .map(row => ({
        ...row,
        boxLabel: [...row.boxLabels].sort((a, b) => a.localeCompare(b, 'ko')).join(', ')
      }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ko'));
  }

  function closeOrgListCrewModal() {
    const modal = $('#driverOrgListCrewModal');
    if (modal) modal.hidden = true;
    state.orgListModalNodeId = '';
    state.orgListModalRows = [];
  }

  function renderOrgListCrewModal() {
    const title = $('#driverOrgListCrewTitle');
    const summary = $('#driverOrgListCrewSummary');
    const totalsEl = $('#driverOrgListCrewTotals');
    const tbody = $('#driverOrgListCrewRows');
    const tfoot = $('#driverOrgListCrewFoot');
    if (!tbody) return;
    loadOrg();
    const node = state.org.nodes.find(item => item.id === state.orgListModalNodeId);
    if (!node) {
      closeOrgListCrewModal();
      return;
    }
    const week = ensureWeek();
    const leaderName = resolveLeaderName(node.leaderRef) || '-';
    const isTopRep = state.org.topRepNodeId === node.id;
    if (title) {
      title.textContent = `${leaderName} · ${node.label || '이름 없음'}${isTopRep ? ' (대표)' : ''}`;
    }
    const rows = buildOrgListCrewDriverRows(node);
    state.orgListModalRows = rows;
    let totalCoupangCalls = 0;
    let totalBaeminCalls = 0;
    let totalCoupangFee = 0;
    let totalBaeminFee = 0;
    rows.forEach(row => {
      totalCoupangCalls += row.coupangCalls;
      totalBaeminCalls += row.baeminCalls;
      totalCoupangFee += row.coupangFee;
      totalBaeminFee += row.baeminFee;
    });
    const totalCalls = totalCoupangCalls + totalBaeminCalls;
    const totalFee = totalCoupangFee + totalBaeminFee;
    if (summary) {
      summary.textContent = `${formatWeekRange(week)} · 하위 박스 포함`;
    }
    if (totalsEl) {
      totalsEl.innerHTML = `
        <div class="driver-org-list-crew-stat"><span>기사</span><strong>${formatNumber(rows.length)}명</strong></div>
        <div class="driver-org-list-crew-stat"><span>쿠팡콜</span><strong>${formatNumber(totalCoupangCalls)}</strong></div>
        <div class="driver-org-list-crew-stat"><span>배민콜</span><strong>${formatNumber(totalBaeminCalls)}</strong></div>
        <div class="driver-org-list-crew-stat"><span>콜합계</span><strong>${formatNumber(totalCalls)}</strong></div>
        <div class="driver-org-list-crew-stat"><span>쿠팡배달료</span><strong>${formatNumber(totalCoupangFee)}원</strong></div>
        <div class="driver-org-list-crew-stat"><span>배민배달료</span><strong>${formatNumber(totalBaeminFee)}원</strong></div>
        <div class="driver-org-list-crew-stat driver-org-list-crew-stat--accent"><span>배달료합계</span><strong>${formatNumber(totalFee)}원</strong></div>`;
    }
    tbody.innerHTML = rows.length
      ? rows.map(row => `
        <tr>
          <td><strong>${escapeHtml(row.name)}</strong>${row.isCrew ? ' <span class="driver-org-badge driver-org-badge--crew">크루장</span>' : ''}</td>
          <td>${escapeHtml(row.boxLabel)}</td>
          <td class="weekly-amount-cell">${formatNumber(row.coupangCalls)}</td>
          <td class="weekly-amount-cell">${formatNumber(row.baeminCalls)}</td>
          <td class="weekly-amount-cell">${formatNumber(row.coupangFee)}원</td>
          <td class="weekly-amount-cell">${formatNumber(row.baeminFee)}원</td>
          <td class="weekly-amount-cell">${formatNumber(row.totalFee)}원</td>
        </tr>`).join('')
      : '<tr><td colspan="7" class="empty">소속 기사가 없습니다.</td></tr>';
    if (tfoot) {
      tfoot.innerHTML = rows.length
        ? `<tr class="driver-org-total-row">
            <td class="driver-org-total-label">합계 (${formatNumber(rows.length)}명)</td>
            <td></td>
            <td class="weekly-amount-cell">${formatNumber(totalCoupangCalls)}</td>
            <td class="weekly-amount-cell">${formatNumber(totalBaeminCalls)}</td>
            <td class="weekly-amount-cell">${formatNumber(totalCoupangFee)}원</td>
            <td class="weekly-amount-cell">${formatNumber(totalBaeminFee)}원</td>
            <td class="weekly-amount-cell">${formatNumber(totalCoupangFee + totalBaeminFee)}원</td>
          </tr>`
        : '';
    }
  }

  async function openOrgListCrewModal(nodeId) {
    const id = String(nodeId || '').trim();
    if (!id) return;
    loadOrg();
    const node = state.org.nodes.find(item => item.id === id);
    if (!node) return;
    await ensureDriverMgmtStatsLoaded({ force: false });
    state.orgListModalNodeId = id;
    renderOrgListCrewModal();
    const modal = $('#driverOrgListCrewModal');
    if (modal) modal.hidden = false;
  }

  function exportOrgListCrewExcel() {
    if (!window.XLSX) {
      showToast('엑셀 라이브러리를 불러오지 못했습니다.');
      return;
    }
    const rows = state.orgListModalRows || [];
    if (!rows.length) {
      showToast('내보낼 기사가 없습니다.');
      return;
    }
    loadOrg();
    const node = state.org.nodes.find(item => item.id === state.orgListModalNodeId);
    const leaderName = node ? (resolveLeaderName(node.leaderRef) || '-') : '-';
    const boxLabel = node?.label || '크루';
    const week = ensureWeek();
    const header = ['이름', '소속박스', '쿠팡콜', '배민콜', '쿠팡배달료', '배민배달료', '배달료합계'];
    const data = rows.map(row => [
      row.name,
      row.boxLabel,
      row.coupangCalls,
      row.baeminCalls,
      row.coupangFee,
      row.baeminFee,
      row.totalFee
    ]);
    let totalCoupangCalls = 0;
    let totalBaeminCalls = 0;
    let totalCoupangFee = 0;
    let totalBaeminFee = 0;
    rows.forEach(row => {
      totalCoupangCalls += row.coupangCalls;
      totalBaeminCalls += row.baeminCalls;
      totalCoupangFee += row.coupangFee;
      totalBaeminFee += row.baeminFee;
    });
    data.push(['합계', `${rows.length}명`, totalCoupangCalls, totalBaeminCalls, totalCoupangFee, totalBaeminFee, totalCoupangFee + totalBaeminFee]);
    const sheet = XLSX.utils.aoa_to_sheet([header, ...data]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet, '기사실적');
    const safeName = `${leaderName}_${boxLabel}`.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
    XLSX.writeFile(wb, `BREM_조직도정리_${safeName}_${week}.xlsx`);
    showToast('엑셀 파일을 저장했습니다.');
  }

  function renderOrgList() {
    const root = $('#driverOrgListRoot');
    const summary = $('#driverOrgListSummary');
    if (!root) return;
    loadOrg();
    renderWeekControls();
    if (!state.org.nodes.length) {
      root.innerHTML = '<p class="driver-org-list__empty">조직도 박스가 없습니다. 「조직도」에서 루트 박스를 추가하세요.</p>';
      if (summary) summary.textContent = '크루 0';
      return;
    }

    const rows = collectOrgListRows();
    if (!rows.length) {
      root.innerHTML = '<p class="driver-org-list__empty">크루장이 지정된 박스가 없습니다. 「조직도」에서 박스마다 크루장을 지정하세요.</p>';
      if (summary) summary.textContent = '크루 0 · 크루장 지정 후 표시됩니다';
      return;
    }

    const seenDrivers = new Set();
    let sumCoupangCalls = 0;
    let sumBaeminCalls = 0;
    let sumCoupangFee = 0;
    let sumBaeminFee = 0;
    rows.forEach(row => {
      // 크루 간 인원 중복은 합계 인원에서만 제거 — 콜/배달료는 크루별 합을 그대로 더함
      sumCoupangCalls += row.coupangCalls;
      sumBaeminCalls += row.baeminCalls;
      sumCoupangFee += row.coupangFee;
      sumBaeminFee += row.baeminFee;
    });
    // 인원: 크루장 박스 subtree 기사 합집합
    rows.forEach(row => {
      const node = state.org.nodes.find(item => item.id === row.id);
      if (!node) return;
      collectSubtreeMemberEntries(node).forEach(entry => {
        if (entry.kind !== 'admin' && entry.id) seenDrivers.add(String(entry.id));
      });
    });
    if (summary) {
      summary.textContent = `크루 ${formatNumber(rows.length)} · 기사 ${formatNumber(seenDrivers.size)}명 · 쿠팡콜 ${formatNumber(sumCoupangCalls)} · 배민콜 ${formatNumber(sumBaeminCalls)} · 쿠팡배달료 ${formatNumber(sumCoupangFee)}원 · 배민배달료 ${formatNumber(sumBaeminFee)}원`;
    }

    root.innerHTML = `
      <table class="driver-org-list-table">
        <thead>
          <tr>
            <th>크루장</th>
            <th>박스</th>
            <th>인원</th>
            <th>쿠팡콜</th>
            <th>배민콜</th>
            <th>쿠팡배달료</th>
            <th>배민배달료</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(row => `
            <tr class="${row.isTopRep ? 'is-toprep ' : ''}is-clickable" data-org-list-crew="${escapeHtml(row.id)}" tabindex="0" role="button" title="클릭하면 기사별 실적 보기">
              <td><strong>${escapeHtml(row.leaderName)}</strong></td>
              <td class="driver-org-list-table__box">
                ${row.isTopRep ? '<span class="driver-org-badge driver-org-badge--toprep">대표</span> ' : ''}
                ${escapeHtml(row.label)}
              </td>
              <td class="weekly-amount-cell">${formatNumber(row.people)}</td>
              <td class="weekly-amount-cell">${formatNumber(row.coupangCalls)}</td>
              <td class="weekly-amount-cell">${formatNumber(row.baeminCalls)}</td>
              <td class="weekly-amount-cell">${formatNumber(row.coupangFee)}원</td>
              <td class="weekly-amount-cell">${formatNumber(row.baeminFee)}원</td>
            </tr>`).join('')}
        </tbody>
      </table>`;
  }

  async function refreshOrgList(options = {}) {
    await ensureDriverMgmtStatsLoaded({ force: options.force === true });
    renderOrgList();
    if (state.orgListModalNodeId) renderOrgListCrewModal();
  }

  function selectedNode() {
    return state.org.nodes.find(node => node.id === state.selectedNodeId) || null;
  }

  function allPeople() {
    const utils = window.BremDriverUtils;
    const drivers = (window.BremStorage?.drivers?.getAll?.() || []).map(driver => {
      const loginId = makeDriverLoginId(driver);
      const coupangErp = utils?.getErpCoupangId?.(driver) || loginId;
      const baeminId = String(driver.baeminId || '').trim();
      return {
        kind: 'driver',
        id: driver.id,
        label: `${driver.name} · ${loginId}${baeminId ? ` · 배민 ${baeminId}` : ''}${coupangErp && coupangErp !== loginId ? ` · 쿠팡 ${coupangErp}` : ''}`,
        search: `${driver.name} ${loginId} ${baeminId} ${coupangErp} ${driver.phone || ''}`
      };
    });
    const admins = (window.BremStorage?.auth?.getAdminAccounts?.() || []).map(account => ({
      kind: 'admin',
      id: account.id,
      label: `${account.name || account.loginId || account.id} · 관리자${account.role ? ` (${account.role})` : ''}`,
      search: `${account.name || ''} ${account.loginId || ''} ${account.id}`
    }));
    return [...admins, ...drivers];
  }

  function normalizeOrgErpCell(value) {
    if (value === undefined || value === null) return '';
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(Math.trunc(value));
    }
    let raw = String(value).trim().replace(/\s+/g, '');
    if (!raw) return '';
    if (/^\d+\.0+$/.test(raw)) raw = raw.replace(/\.0+$/, '');
    return raw;
  }

  function normalizeOrgHeaderKey(value) {
    return String(value ?? '').trim().toLowerCase().replace(/\s+/g, '');
  }

  function isOrgErpHeader(value) {
    const h = normalizeOrgHeaderKey(value);
    if (!h) return false;
    return /^(erpid|erp아이디|비고|배민id|쿠팡id|로그인id|아이디|id)$/.test(h)
      || h.includes('erpid')
      || h === 'erp'
      || h.includes('배민아이디')
      || h.includes('쿠팡아이디');
  }

  /**
   * BREM ERP ID 매칭 (일정산/최종입금 비고와 동일 우선순위)
   * 1) 이름+전화뒤4 (makeDriverLoginId)
   * 2) 쿠팡 ERP ID (getErpCoupangId / 이름+전체전화 셀)
   * 3) 배민 ID
   * 4) 관리자 로그인ID
   */
  function matchPersonByErpId(rawId, drivers, admins) {
    const raw = normalizeOrgErpCell(rawId);
    if (!raw) return null;
    const utils = window.BremDriverUtils;
    const loginKey = raw.toLowerCase();

    const byErpLogin = (drivers || []).find(driver => {
      const loginId = String(makeDriverLoginId(driver) || '').replace(/\s/g, '').toLowerCase();
      return loginId && loginId === loginKey;
    });
    if (byErpLogin?.id) return { kind: 'driver', id: byErpLogin.id, via: 'erp' };

    const byCoupang = utils?.matchDriverByCoupangErpId?.(raw, drivers);
    if (byCoupang?.id) return { kind: 'driver', id: byCoupang.id, via: 'coupang' };

    const parsed = utils?.buildCoupangErpIdFromCell?.(raw);
    const loginIds = Array.isArray(parsed?.loginIds) ? parsed.loginIds : [];
    for (const lid of loginIds) {
      const key = normalizeOrgErpCell(lid).toLowerCase();
      if (!key) continue;
      const hit = utils?.matchDriverByCoupangErpId?.(lid, drivers)
        || (drivers || []).find(driver => {
          const loginId = String(makeDriverLoginId(driver) || '').replace(/\s/g, '').toLowerCase();
          const erp = String(utils?.getErpCoupangId?.(driver) || '').replace(/\s/g, '').toLowerCase();
          return loginId === key || erp === key;
        });
      if (hit?.id) return { kind: 'driver', id: hit.id, via: 'coupang' };
    }

    const byErpCi = (drivers || []).find(driver => {
      const erp = String(utils?.getErpCoupangId?.(driver) || '').replace(/\s/g, '').toLowerCase();
      return erp && erp === loginKey;
    });
    if (byErpCi?.id) return { kind: 'driver', id: byErpCi.id, via: 'coupang' };

    const byBaemin = utils?.matchDriverByBaeminErpId?.(raw, drivers);
    if (byBaemin?.id) return { kind: 'driver', id: byBaemin.id, via: 'baemin' };

    const admin = (admins || []).find(account => {
      const adminLogin = String(account.loginId || '').replace(/\s/g, '').toLowerCase();
      return adminLogin === loginKey || String(account.id || '') === raw;
    });
    if (admin?.id) return { kind: 'admin', id: admin.id, via: 'admin' };
    return null;
  }

  function extractOrgErpIdsFromRows(rows) {
    if (!Array.isArray(rows) || !rows.length) return [];
    const header = rows[0] || [];
    let col = 0;
    let start = 0;
    let headerHit = -1;
    for (let i = 0; i < header.length; i += 1) {
      if (isOrgErpHeader(header[i])) {
        headerHit = i;
        break;
      }
    }
    if (headerHit >= 0) {
      col = headerHit;
      start = 1;
    } else if (isOrgErpHeader(rows[0]?.[0])) {
      start = 1;
    }

    const ids = [];
    const seen = new Set();
    for (const row of rows.slice(start)) {
      const id = normalizeOrgErpCell(row?.[col]);
      if (!id || isOrgErpHeader(id)) continue;
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      ids.push(id);
    }
    return ids;
  }

  function downloadOrgMemberTemplate() {
    if (!window.XLSX) {
      showToast('엑셀 모듈을 불러오지 못했습니다.');
      return;
    }
    const ws = window.XLSX.utils.aoa_to_sheet([
      ['ERP ID'],
      ['홍길동1234'],
      ['BC000001']
    ]);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, '조직도일괄');
    window.XLSX.writeFile(wb, 'BREM_조직도_ERP_ID_일괄등록.xlsx');
  }

  function isOrgExcelFile(file) {
    if (!file) return false;
    const name = String(file.name || '').toLowerCase();
    return /\.(xlsx|xls|csv)$/.test(name)
      || /sheet|excel|csv/.test(String(file.type || '').toLowerCase());
  }

  async function applyOrgMemberBulkExcel(file, options = {}) {
    const targetId = String(options.nodeId || state.selectedNodeId || '').trim();
    if (targetId && targetId !== state.selectedNodeId) {
      state.selectedNodeId = targetId;
      renderOrg();
    }
    const node = selectedNode();
    if (!node) {
      showToast('조직도 박스를 선택하거나, 박스 위에 엑셀을 놓으세요.');
      return;
    }
    if (!window.XLSX) throw new Error('엑셀 모듈을 불러오지 못했습니다.');
    if (!isOrgExcelFile(file)) {
      showToast('xlsx / xls / csv 파일만 올릴 수 있습니다.');
      return;
    }

    const buffer = await file.arrayBuffer();
    const workbook = window.XLSX.read(buffer, { type: 'array' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
    if (!rows.length) {
      showToast('엑셀에 데이터가 없습니다.');
      return;
    }

    const ids = extractOrgErpIdsFromRows(rows);
    if (!ids.length) {
      showToast('ERP ID 열을 찾지 못했습니다. A열 ERP ID 또는 「비고」열을 확인하세요.');
      return;
    }

    const drivers = window.BremStorage?.drivers?.getAll?.() || [];
    const admins = window.BremStorage?.auth?.getAdminAccounts?.() || [];
    const next = new Map((node.memberRefs || []).map(ref => [`${ref.kind}:${ref.id}`, ref]));
    let matched = 0;
    let already = 0;
    const missing = [];
    ids.forEach(id => {
      const hit = matchPersonByErpId(id, drivers, admins);
      if (!hit) {
        missing.push(id);
        return;
      }
      const key = `${hit.kind}:${hit.id}`;
      if (next.has(key)) {
        already += 1;
        return;
      }
      next.set(key, { kind: hit.kind, id: hit.id });
      matched += 1;
    });

    node.memberRefs = [...next.values()];
    markOrgDirty();
    state.memberSearch = '';
    const searchInput = $('#driverOrgMemberSearch');
    if (searchInput) searchInput.value = '';
    const summary = $('#driverOrgMemberBulkSummary');
    const summaryText = `체크 ${matched}명 · 이미선택 ${already}명 · 미매칭 ${missing.length}명 / 총 ${ids.length}건`;
    if (summary) summary.textContent = summaryText;
    renderOrg();
    // 미매칭은 건수와 무관하게 전부 보여준다. 토스트로만 알리면 사라지고,
    // 예전에는 8명 이하일 때만 명단을 띄워서 그보다 많으면 누군지 알 수 없었다.
    renderOrgMemberBulkMissing(buildOrgMissingRows(missing, drivers));
    showToast(missing.length
      ? `${summaryText} · 미매칭 ${missing.length}명은 아래 목록에서 확인하세요.`
      : `${summaryText}. 저장하려면 「조직도 저장」을 누르세요.`);
  }

  /**
   * 못 붙은 ERP ID 마다 왜 안 붙었는지 판정한다.
   * ERP ID 는 "이름+전화뒤4" 형식이라, 이름으로 등록 기사를 찾아 뒤4를 비교하면
   * 미등록인지 · 번호가 다른지 · 동명이인인지 구분된다.
   */
  function buildOrgMissingRows(missing = [], drivers = []) {
    const strip = value => String(value || '').replace(/\s/g, '');
    const tailOf = value => String(value || '').replace(/[^0-9]/g, '').slice(-4);
    return missing.map(id => {
      const name = strip(String(id).replace(/[0-9]+$/, ''));
      const sheetTail = (String(id).match(/(\d{4})\s*$/) || [])[1] || '';
      const sameName = name
        ? (drivers || []).filter(driver => strip(driver?.name) === name)
        : [];
      if (!sameName.length) {
        return { id, hint: '등록된 기사가 없습니다 (미등록)' };
      }
      if (sameName.length > 1) {
        return {
          id,
          hint: `같은 이름 ${sameName.length}명 — ${sameName.map(d => tailOf(d.phone) || '번호없음').join(', ')}`
        };
      }
      const own = tailOf(sameName[0].phone);
      if (sheetTail && own && sheetTail !== own) {
        return { id, hint: `등록돼 있음 · 전화 뒤4 다름 (엑셀 ${sheetTail} / 등록 ${own})` };
      }
      return { id, hint: 'ERP ID 형식을 확인하세요 (이름+전화뒤4 / 배민ID / 쿠팡ID)' };
    });
  }

  /** 엑셀 일괄등록에서 못 붙은 ERP ID 전체 목록 + 사유. 복사해서 바로 확인할 수 있게 둔다. */
  function renderOrgMemberBulkMissing(rows = []) {
    const box = $('#driverOrgMemberBulkMissing');
    if (!box) return;
    if (!rows.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    box.hidden = false;
    box.innerHTML = `
      <p class="driver-org-member-missing__head">
        미매칭 <strong>${rows.length}명</strong> — 이 ERP ID 들은 기사·관리자 명단에서 찾지 못했습니다.
      </p>
      <ul class="driver-org-member-missing__rows">
        ${rows.map(row => `<li><code>${escapeHtml(row.id)}</code><span>${escapeHtml(row.hint)}</span></li>`).join('')}
      </ul>
      <textarea class="driver-org-member-missing__list" id="driverOrgMemberBulkMissingList"
        readonly rows="${Math.min(8, rows.length)}">${escapeHtml(rows.map(row => `${row.id}\t${row.hint}`).join('\n'))}</textarea>
      <button type="button" class="small-btn" id="driverOrgMemberBulkMissingCopyBtn">목록 복사</button>
    `;
    box.querySelector('#driverOrgMemberBulkMissingCopyBtn')?.addEventListener('click', () => {
      const text = rows.map(row => `${row.id}\t${row.hint}`).join('\n');
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).then(
          () => showToast(`미매칭 ${rows.length}건을 복사했습니다.`),
          () => showToast('복사에 실패했습니다. 목록을 직접 선택해 복사하세요.')
        );
        return;
      }
      const el = box.querySelector('#driverOrgMemberBulkMissingList');
      el?.select?.();
      showToast('목록을 선택했습니다. Ctrl+C 로 복사하세요.');
    });
  }

  function clearOrgFileDragStyles() {
    $('#driverOrgCanvasWrap')?.classList.remove('is-file-dragover');
    $$('.driver-org-node.is-file-dragover').forEach(el => el.classList.remove('is-file-dragover'));
  }

  /** 조직도 캔버스·박스 위에 엑셀 드롭 → 그 박스에 ERP ID 일괄 체크 */
  function bindOrgChartExcelDrop() {
    const wrap = $('#driverOrgCanvasWrap');
    if (!wrap || wrap.dataset.excelDropBound === '1') return;
    wrap.dataset.excelDropBound = '1';

    wrap.addEventListener('dragenter', event => {
      if (![...event.dataTransfer?.types || []].includes('Files')) return;
      event.preventDefault();
      wrap.classList.add('is-file-dragover');
    });
    wrap.addEventListener('dragover', event => {
      if (![...event.dataTransfer?.types || []].includes('Files')) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      wrap.classList.add('is-file-dragover');
      const nodeBtn = event.target.closest?.('[data-org-node]');
      $$('.driver-org-node.is-file-dragover').forEach(el => {
        if (el !== nodeBtn) el.classList.remove('is-file-dragover');
      });
      nodeBtn?.classList.add('is-file-dragover');
    });
    wrap.addEventListener('dragleave', event => {
      if (!wrap.contains(event.relatedTarget)) clearOrgFileDragStyles();
    });
    wrap.addEventListener('drop', event => {
      if (![...event.dataTransfer?.types || []].includes('Files')) return;
      event.preventDefault();
      const nodeBtn = event.target.closest?.('[data-org-node]');
      const nodeId = nodeBtn?.dataset?.orgNode || state.selectedNodeId || '';
      clearOrgFileDragStyles();
      const file = event.dataTransfer?.files?.[0];
      if (!file) return;
      void applyOrgMemberBulkExcel(file, { nodeId })
        .catch(error => showToast(error.message || '엑셀 일괄등록 실패'));
    });
  }

  function renderOrgEditor() {
    const editor = $('#driverOrgEditor');
    const node = selectedNode();
    if (!editor) return;
    if (!node) {
      editor.hidden = true;
      return;
    }
    editor.hidden = false;
    const title = $('#driverOrgEditorTitle');
    const labelInput = $('#driverOrgNodeLabel');
    if (title) {
      title.textContent = state.org.topRepNodeId === node.id
        ? `박스 편집 · ${node.label} (대표)`
        : `박스 편집 · ${node.label}`;
    }
    if (labelInput && document.activeElement !== labelInput) labelInput.value = node.label;

    const leaderSelect = $('#driverOrgLeaderSelect');
    if (leaderSelect && document.activeElement !== leaderSelect) {
      const members = (node.memberRefs || []).map(ref => {
        const resolved = resolveOrgMemberName(ref);
        return {
          kind: ref.kind,
          id: ref.id,
          label: resolved?.name || ref.id
        };
      });
      const current = node.leaderRef
        ? `${node.leaderRef.kind}:${node.leaderRef.id}`
        : '';
      leaderSelect.innerHTML = `<option value="">없음</option>${members.map(member => {
        const value = `${member.kind}:${member.id}`;
        return `<option value="${escapeHtml(value)}"${value === current ? ' selected' : ''}>${escapeHtml(member.label)}${member.kind === 'admin' ? ' (관리자)' : ''}</option>`;
      }).join('')}`;
    }

    const topRepBtn = $('#driverOrgSetTopRepBtn');
    const topRepHint = $('#driverOrgTopRepHint');
    const isTop = state.org.topRepNodeId === node.id;
    if (topRepBtn) {
      topRepBtn.textContent = isTop ? '대표박스 해제' : '대표박스로 지정';
      topRepBtn.classList.toggle('is-on', isTop);
    }
    if (topRepHint) {
      topRepHint.textContent = isTop
        ? '이 박스가 대표박스입니다. 아래에서 지역을 고르면 지역 합계가 표시됩니다.'
        : '조직도 전체에서 대표박스는 1개입니다. 지정하면 기존 대표는 해제됩니다.';
    }

    const q = String(state.memberSearch || '').trim().toLowerCase();
    const selected = new Set((node.memberRefs || []).map(ref => `${ref.kind}:${ref.id}`));
    const list = $('#driverOrgMemberList');
    if (list) {
      // 체크된 인원을 위로 — 일괄등록 직후 바로 보이게
      const people = allPeople()
        .filter(person => !q || person.search.toLowerCase().includes(q))
        .sort((a, b) => {
          const ak = selected.has(`${a.kind}:${a.id}`) ? 0 : 1;
          const bk = selected.has(`${b.kind}:${b.id}`) ? 0 : 1;
          if (ak !== bk) return ak - bk;
          return String(a.label).localeCompare(String(b.label), 'ko');
        });
      const selectedPeople = people.filter(person => selected.has(`${person.kind}:${person.id}`));
      const rest = people.filter(person => !selected.has(`${person.kind}:${person.id}`)).slice(0, 200);
      const visible = [...selectedPeople, ...rest];
      list.innerHTML = visible
        .map(person => {
          const key = `${person.kind}:${person.id}`;
          const checked = selected.has(key);
          const isCrew = node.leaderRef && node.leaderRef.kind === person.kind && node.leaderRef.id === person.id;
          return `<label class="${checked ? 'is-org-checked' : ''}">
            <input type="checkbox" data-org-member-kind="${person.kind}" data-org-member-id="${escapeHtml(person.id)}"${checked ? ' checked' : ''}>
            <span>${escapeHtml(person.label)}${isCrew ? ' · 크루장' : ''}</span>
          </label>`;
        }).join('') || '<p class="empty">검색 결과가 없습니다.</p>';
    }

    const childList = $('#driverOrgChildList');
    if (childList) {
      const kids = childrenOf(node.id);
      childList.innerHTML = kids.length
        ? kids.map(child => `<li><button type="button" class="small-btn" data-org-select-child="${escapeHtml(child.id)}">${escapeHtml(child.label)}</button></li>`).join('')
        : '<li class="empty">하위 박스 없음</li>';
    }
  }

  function addNode(parentId = '') {
    const parent = String(parentId || '').trim();
    const siblings = parent
      ? childrenOf(parent)
      : roots();
    const node = {
      id: createId(),
      label: parent ? `하위 ${siblings.length + 1}` : (siblings.length ? `루트 ${siblings.length + 1}` : '루트'),
      parentId: parent,
      memberRefs: [],
      leaderRef: null,
      sortOrder: state.org.nodes.length
    };
    state.org.nodes.push(node);
    // 하위 추가 후에도 부모를 선택 유지 → 연속 추가 시 옆으로(형제) 붙는다.
    // (새 박스를 선택하면 그다음 추가가 또 그 아래로만 깊어졌다.)
    state.selectedNodeId = parent || node.id;
    markOrgDirty();
    renderOrg();
  }

  /** 선택 박스 위에 새 상위 박스를 끼워 넣음 (선택 박스는 그 하위가 됨) */
  function addParentAboveSelected() {
    const node = selectedNode();
    if (!node) {
      showToast('박스를 먼저 선택하세요.');
      return;
    }
    const oldParentId = String(node.parentId || '').trim();
    const parent = {
      id: createId(),
      label: '상위',
      parentId: oldParentId,
      memberRefs: [],
      leaderRef: null,
      sortOrder: Number.isFinite(Number(node.sortOrder)) ? Number(node.sortOrder) : state.org.nodes.length
    };
    state.org.nodes.push(parent);
    node.parentId = parent.id;
    state.selectedNodeId = parent.id;
    markOrgDirty();
    renderOrg();
    showToast('상위 박스를 추가했습니다. 이름을 바꾼 뒤 「조직도 저장」하세요.');
  }

  /** 선택 박스를 부모와 같은 단계(한 단계 위)로 올림 */
  function moveSelectedNodeUp() {
    const node = selectedNode();
    if (!node) {
      showToast('박스를 먼저 선택하세요.');
      return;
    }
    const parentId = String(node.parentId || '').trim();
    if (!parentId) {
      showToast('이미 최상위 박스입니다.');
      return;
    }
    const parent = state.org.nodes.find(item => item.id === parentId);
    if (!parent) {
      node.parentId = '';
      markOrgDirty();
      renderOrg();
      return;
    }
    node.parentId = String(parent.parentId || '').trim();
    node.sortOrder = Number.isFinite(Number(parent.sortOrder))
      ? Number(parent.sortOrder) + 0.001
      : state.org.nodes.length;
    markOrgDirty();
    renderOrg();
    showToast(`「${node.label}」을(를) 한 단계 올렸습니다. 저장하려면 「조직도 저장」을 누르세요.`);
  }

  function deleteSelectedNode() {
    const node = selectedNode();
    if (!node) return;
    if (!window.confirm(`「${node.label}」박스를 삭제할까요? 하위 박스는 루트로 올라갑니다.`)) return;
    state.org.nodes.forEach(item => {
      if (item.parentId === node.id) item.parentId = node.parentId || '';
    });
    state.org.nodes = state.org.nodes.filter(item => item.id !== node.id);
    if (state.org.topRepNodeId === node.id) state.org.topRepNodeId = '';
    state.selectedNodeId = '';
    markOrgDirty();
    renderOrg();
  }

  function toggleTopRepForSelected() {
    const node = selectedNode();
    if (!node) {
      showToast('박스를 먼저 선택하세요.');
      return;
    }
    if (state.org.topRepNodeId === node.id) {
      state.org.topRepNodeId = '';
      showToast('대표박스를 해제했습니다. 「조직도 저장」을 누르세요.');
    } else {
      state.org.topRepNodeId = node.id;
      showToast(`「${node.label}」을(를) 대표박스로 지정했습니다. 「조직도 저장」을 누르세요.`);
      void ensureOrgRegionsLoaded();
    }
    markOrgDirty();
    renderOrg();
  }

  function setLeaderForSelected(value) {
    const node = selectedNode();
    if (!node) return;
    const raw = String(value || '').trim();
    if (!raw) {
      node.leaderRef = null;
      markOrgDirty();
      renderOrg();
      return;
    }
    const [kindRaw, ...idParts] = raw.split(':');
    const kind = kindRaw === 'admin' ? 'admin' : 'driver';
    const id = idParts.join(':');
    if (!(node.memberRefs || []).some(ref => ref.kind === kind && ref.id === id)) {
      showToast('박스에 체크된 인원만 크루장으로 지정할 수 있습니다.');
      renderOrgEditor();
      return;
    }
    node.leaderRef = { kind, id };
    markOrgDirty();
    renderOrg();
  }

  async function saveOrg() {
    try {
      await window.BremStorage.driverOrgChart.save(state.org);
      state.orgDirty = false;
      showToast('조직도를 저장했습니다.');
      loadOrg({ force: true });
      renderOrg();
    } catch (error) {
      showToast(error.message || '조직도 저장에 실패했습니다.');
    }
  }

  async function fetchBaeminRegions() {
    try {
      const token = await window.BremStorage?.resolveAdminAccessToken?.();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch('/api/admin/baemin-delivery/partner-regions', { headers, credentials: 'same-origin' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || '배민 지역을 불러오지 못했습니다.');
      const items = payload.allItems || payload.items || [];
      state.baeminRegions = items.map(item => ({
        key: String(item.partnerId || '').trim(),
        partnerId: String(item.partnerId || '').trim(),
        label: String(item.regionName || '').trim(),
        platform: 'baemin'
      })).filter(item => item.key && item.label);
    } catch (error) {
      console.warn('[BREM] baemin regions:', error);
      state.baeminRegions = [];
      showToast(error.message || '배민 지역 목록을 불러오지 못했습니다.');
    }
  }

  async function fetchCoupangRegions() {
    try {
      const token = await window.BremStorage?.resolveAdminAccessToken?.();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch('/api/admin/coupang/vendor-regions', { headers, credentials: 'same-origin' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || '쿠팡 지역을 불러오지 못했습니다.');
      const operatingIds = Array.isArray(payload.operatingVendorIds)
        ? payload.operatingVendorIds.map(id => String(id || '').trim()).filter(Boolean)
        : null;
      state.coupangOperatingVendorIds = operatingIds;
      const allowOperating = operatingIds ? new Set(operatingIds) : null;
      const items = (payload.allItems || payload.items || []).filter(item => {
        if (!allowOperating) return true;
        return allowOperating.has(String(item.vendorId || '').trim());
      });
      const seen = new Set();
      state.coupangRegions = items.map(item => {
        const vendorId = String(item.vendorId || '').trim();
        const vendorName = String(item.vendorName || '').trim();
        if (!vendorId || seen.has(vendorId)) return null;
        seen.add(vendorId);
        const branch = /119컴퍼니|^119/.test(vendorName.replace(/\s+/g, '')) ? '119' : '이글스';
        const label = `${displayCoupangRegion(vendorName) || vendorId} ${branch}`;
        return {
          key: vendorId,
          vendorId,
          vendorName,
          label,
          platform: 'coupang'
        };
      }).filter(Boolean);
      if (!operatingIds) state.coupangRegions = collapseCoupangZTwins(state.coupangRegions);
      state.coupangRegions.sort((a, b) => a.label.localeCompare(b.label, 'ko') || a.vendorId.localeCompare(b.vendorId));
      invalidateRegionMemberCache();
    } catch (error) {
      console.warn('[BREM] coupang regions:', error);
      state.coupangOperatingVendorIds = null;
      state.coupangRegions = [];
      showToast(error.message || '쿠팡 지역 목록을 불러오지 못했습니다.');
    }
  }

  function regionCatalog() {
    return state.regionPlatform === 'coupang' ? state.coupangRegions : state.baeminRegions;
  }

  function isRegionExposed(platform, key) {
    const side = state.regionExposure?.[platform] || {};
    return Boolean(side[key]?.exposed);
  }

  /**
   * 지역 설정이 없을 때의 전역 기본 모드 = 미노출. (server/rider-region-dashboard.js 와 같아야 한다)
   * 지역마다 defaultRiderMode 로 올노출/미노출을 바꿀 수 있다.
   * 미노출은 앱 대시보드만 숨기고 집계·순위에는 그대로 포함된다.
   */
  const DEFAULT_DRIVER_REGION_MODE = 'hidden';

  function normalizeRegionDefaultMode(value) {
    const mode = String(value || '').toLowerCase();
    if (mode === 'full' || mode === 'all' || mode === '올노출') return 'full';
    if (mode === 'hidden' || mode === 'off' || mode === 'none' || mode === '미노출') return 'hidden';
    return DEFAULT_DRIVER_REGION_MODE;
  }

  function getRegionDefaultRiderMode(regionOrKey) {
    const region = typeof regionOrKey === 'object' && regionOrKey
      ? regionOrKey
      : regionCatalog().find(item => item.key === regionOrKey) || { key: regionOrKey };
    const platform = region.platform || state.regionPlatform;
    const side = state.regionExposure?.[platform] || {};
    const keys = [region.key, region.partnerId, region.label, regionOrKey]
      .map(value => String(value || '').trim())
      .filter(Boolean)
      .filter((value, index, list) => list.indexOf(value) === index);
    for (const key of keys) {
      const raw = side[key]?.defaultRiderMode;
      if (raw != null && String(raw).trim() !== '') return normalizeRegionDefaultMode(raw);
    }
    return DEFAULT_DRIVER_REGION_MODE;
  }

  /** 기사별 옵션: full=올노출, dashboard=전체열람, rank=순위만열람, metrics=할당만, leader=팀장, hidden=미노출 */
  function normalizeDriverRegionMode(value) {
    const mode = String(value || '').toLowerCase();
    if (mode === 'dashboard' || mode === 'view' || mode === '전체열람') return 'dashboard';
    if (mode === 'rank' || mode === 'rank_only' || mode === 'ranking' || mode === '순위만열람') return 'rank';
    if (mode === 'metrics' || mode === 'quota' || mode === '할당만') return 'metrics';
    if (mode === 'leader' || mode === 'team_leader' || mode === '팀장') return 'leader';
    if (mode === 'hidden' || mode === 'off' || mode === 'none' || mode === '미노출') return 'hidden';
    // 올노출은 명시값으로 다뤄야 한다. 기본값이 미노출이라 여기서 흘려보내면 안 된다.
    if (mode === 'full' || mode === 'all' || mode === '올노출') return 'full';
    return DEFAULT_DRIVER_REGION_MODE;
  }

  function getDriverRegionMode(platform, regionKey, driverId) {
    const fallback = getRegionDefaultRiderMode(regionKey);
    const id = String(driverId || '').trim();
    if (!id) return fallback;
    const side = state.regionExposure?.[platform] || {};
    const region = regionCatalog().find(item => item.key === regionKey) || null;
    const keys = [regionKey, region?.partnerId, region?.label]
      .map(value => String(value || '').trim())
      .filter(Boolean)
      .filter((value, index, list) => list.indexOf(value) === index);
    for (const key of keys) {
      const raw = side[key]?.riders?.[id]?.mode;
      if (raw != null && String(raw).trim() !== '') {
        return normalizeDriverRegionMode(raw);
      }
    }
    return fallback;
  }

  function isDriverBranchManager(platform, regionKey, driverId) {
    const id = String(driverId || '').trim();
    if (!id) return false;
    const side = state.regionExposure?.[platform] || {};
    const region = regionCatalog().find(item => item.key === regionKey) || null;
    const keys = [regionKey, region?.partnerId, region?.vendorId, region?.label]
      .map(value => String(value || '').trim())
      .filter(Boolean)
      .filter((value, index, list) => list.indexOf(value) === index);
    return keys.some(key => Boolean(side[key]?.branchManagers?.[id]));
  }

  async function loadRegionExposure() {
    try {
      const token = await window.BremStorage?.resolveAdminAccessToken?.();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch('/api/admin/rider-dashboard/region-exposure', {
        headers,
        credentials: 'same-origin'
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || '노출 설정을 불러오지 못했습니다.');
      state.regionExposure = {
        baemin: payload.exposure?.baemin || {},
        coupang: payload.exposure?.coupang || {}
      };
    } catch (error) {
      console.warn('[BREM] region exposure:', error);
      state.regionExposure = { baemin: {}, coupang: {} };
    }
  }

  async function postRegionExposure(body) {
    const token = await window.BremStorage?.resolveAdminAccessToken?.();
    const headers = {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    };
    const res = await fetch('/api/admin/rider-dashboard/region-exposure', {
      method: 'POST',
      headers,
      credentials: 'same-origin',
      body: JSON.stringify(body)
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(payload.error || '노출 설정 저장에 실패했습니다.');
    state.regionExposure = {
      baemin: payload.exposure?.baemin || {},
      coupang: payload.exposure?.coupang || {}
    };
    return payload;
  }

  async function setRegionExposure(region, exposed) {
    if (!region) return;
    await postRegionExposure({
      platform: region.platform,
      key: region.key,
      exposed: exposed === true,
      label: region.label,
      partnerId: region.partnerId || '',
      vendorId: region.vendorId || '',
      vendorName: region.vendorName || ''
    });
  }

  async function setDriverRegionMode(region, driverId, mode) {
    if (!region || !driverId) return;
    await postRegionExposure({
      platform: region.platform,
      key: region.key,
      driverId,
      mode: normalizeDriverRegionMode(mode),
      exposed: isRegionExposed(region.platform, region.key),
      label: region.label,
      partnerId: region.partnerId || '',
      vendorId: region.vendorId || '',
      vendorName: region.vendorName || ''
    });
    invalidateRegionRankingCache(region);
  }

  async function setDriverBranchManager(region, driverId, enabled) {
    if (!region || !driverId) return;
    await postRegionExposure({
      platform: region.platform,
      key: region.key,
      driverId,
      branchManager: enabled === true,
      exposed: isRegionExposed(region.platform, region.key),
      label: region.label,
      partnerId: region.partnerId || '',
      vendorId: region.vendorId || '',
      vendorName: region.vendorName || ''
    });
    invalidateRegionRankingCache(region);
  }

  function invalidateRegionRankingCache(region = null) {
    if (!region) {
      state.regionRankingCache.clear();
      return;
    }
    const prefix = `${region.platform}|${region.key}|`;
    [...state.regionRankingCache.keys()].forEach(key => {
      if (String(key).startsWith(prefix)) state.regionRankingCache.delete(key);
    });
  }

  async function setAllDriversRegionMode(mode) {
    const region = selectedRegion();
    if (!region) {
      showToast('지역을 선택하세요.');
      return;
    }
    const drivers = driversInRegion(region);
    if (!drivers.length) {
      showToast('이 지역에 배정된 기사가 없습니다.');
      return;
    }
    const next = normalizeDriverRegionMode(mode);
    const label = next === 'hidden' ? '전체 미노출' : '전체 올노출';
    const leaders = drivers.filter(driver => getDriverRegionMode(region.platform, region.key, driver.id) === 'leader');
    const targets = drivers.filter(driver => getDriverRegionMode(region.platform, region.key, driver.id) !== 'leader');
    if (!targets.length) {
      showToast(leaders.length
        ? `팀장 ${leaders.length}명은 유지됩니다. 변경할 기사가 없습니다.`
        : '변경할 기사가 없습니다.');
      return;
    }
    const detail = next === 'hidden'
      ? `기사앱 대시보드만 숨깁니다. 집계·순위는 유지됩니다.${leaders.length ? `\n팀장 ${leaders.length}명은 그대로 둡니다.` : ''}`
      : `올노출(대시보드+순위)로 되돌립니다.${leaders.length ? `\n팀장 ${leaders.length}명은 유지됩니다.` : ''}`;
    if (!window.confirm(`${region.label || region.key} · ${targets.length}명\n\n${label}로 일괄 설정할까요?\n${detail}`)) {
      return;
    }
    const fullBtn = $('#driverRegionBulkFullBtn');
    const hiddenBtn = $('#driverRegionBulkHiddenBtn');
    if (fullBtn) fullBtn.disabled = true;
    if (hiddenBtn) hiddenBtn.disabled = true;
    try {
      await postRegionExposure({
        platform: region.platform,
        key: region.key,
        driverIds: targets.map(driver => driver.id).filter(Boolean),
        mode: next,
        defaultRiderMode: next,
        exposed: isRegionExposed(region.platform, region.key),
        label: region.label,
        partnerId: region.partnerId || '',
        vendorId: region.vendorId || ''
      });
      invalidateRegionRankingCache(region);
      renderRegionDetail();
      showToast(leaders.length
        ? `${label} — ${targets.length}명 적용 · 이 지역 기본 저장 · 팀장 ${leaders.length}명 유지`
        : `${label} — ${targets.length}명 적용 · 이 지역 기본도 저장`);
    } catch (error) {
      showToast(error.message || `${label} 저장 실패`);
    } finally {
      if (fullBtn) fullBtn.disabled = false;
      if (hiddenBtn) hiddenBtn.disabled = false;
    }
  }

  function syncRegionDefaultModeButtons(region) {
    const mode = region ? getRegionDefaultRiderMode(region) : '';
    const fullBtn = $('#driverRegionDefaultFullBtn');
    const hiddenBtn = $('#driverRegionDefaultHiddenBtn');
    [fullBtn, hiddenBtn].forEach(btn => {
      if (btn) btn.disabled = !region;
    });
    if (fullBtn) fullBtn.classList.toggle('is-on', mode === 'full');
    if (hiddenBtn) hiddenBtn.classList.toggle('is-on', mode === 'hidden');
  }

  async function setRegionDefaultRiderMode(mode) {
    const region = selectedRegion();
    if (!region) {
      showToast('지역을 선택하세요.');
      return;
    }
    const next = normalizeRegionDefaultMode(mode);
    const fullBtn = $('#driverRegionDefaultFullBtn');
    const hiddenBtn = $('#driverRegionDefaultHiddenBtn');
    if (fullBtn) fullBtn.disabled = true;
    if (hiddenBtn) hiddenBtn.disabled = true;
    try {
      await postRegionExposure({
        platform: region.platform,
        key: region.key,
        defaultRiderMode: next,
        exposed: isRegionExposed(region.platform, region.key),
        label: region.label,
        partnerId: region.partnerId || '',
        vendorId: region.vendorId || ''
      });
      invalidateRegionRankingCache(region);
      renderRegionCatalog();
      renderRegionDetail();
      showToast(next === 'full'
        ? '이 지역 기본을 올노출로 저장했습니다. 개별 설정이 없는 기사에게 바로 적용됩니다.'
        : '이 지역 기본을 미노출로 저장했습니다. 개별 설정이 없는 기사에게 바로 적용됩니다.');
    } catch (error) {
      showToast(error.message || '이 지역 기본 저장 실패');
      syncRegionDefaultModeButtons(region);
    } finally {
      if (fullBtn) fullBtn.disabled = false;
      if (hiddenBtn) hiddenBtn.disabled = false;
    }
  }

  function selectedRegion() {
    return regionCatalog().find(item => item.key === state.selectedRegionKey) || null;
  }

  function driverRegionValue(driver, platform) {
    return platform === 'coupang'
      ? String(driver?.regionCoupang || '').trim()
      : String(driver?.regionBaemin || '').trim();
  }

  function usesPlatform(driver, platform) {
    if (platform === 'baemin') return Boolean(driver?.platformBaemin);
    return driver?.platformCoupang !== false;
  }

  function regionMatchesDriverValue(region, value, platform) {
    const raw = String(value || '').trim();
    if (!region || !raw) return false;
    if (platform === 'baemin') {
      return raw === region.label
        || raw === region.partnerId
        || raw === region.key
        || (region.partnerId && region.partnerId.length >= 6 && raw.includes(region.partnerId));
    }
    const picked = CoupangRegion.pickCoupangCatalogRegion
      ? CoupangRegion.pickCoupangCatalogRegion(state.coupangRegions, raw)
      : null;
    if (picked) return String(picked.key || '') === String(region.key || '');
    return riderMatchesCoupangRegion(raw, region, state.coupangRegions);
  }

  function findCatalogRegion(value, platform) {
    const catalog = platform === 'coupang' ? state.coupangRegions : state.baeminRegions;
    if (platform === 'coupang' && CoupangRegion.pickCoupangCatalogRegion) {
      return CoupangRegion.pickCoupangCatalogRegion(catalog, value);
    }
    return catalog.find(region => regionMatchesDriverValue(region, value, platform)) || null;
  }

  function hasValidRegion(driver, platform) {
    const value = driverRegionValue(driver, platform);
    if (!value) return false;
    const catalog = platform === 'coupang' ? state.coupangRegions : state.baeminRegions;
    if (!catalog.length) {
      if (platform === 'coupang' && Array.isArray(state.coupangOperatingVendorIds)) return false;
      return true;
    }
    return Boolean(findCatalogRegion(value, platform));
  }

  function isRegionUnassigned(driver, platform) {
    return usesPlatform(driver, platform) && !hasValidRegion(driver, platform);
  }

  function driversInRegion(region) {
    if (!region) return [];
    const platform = state.regionPlatform;
    const list = (typeof window.BremStorage?.drivers?.getAllKnownById === 'function'
      ? window.BremStorage.drivers.getAllKnownById()
      : window.BremStorage?.drivers?.getAll?.()) || [];
    const fingerprint = `${platform}|${list.length}|${driversLoadComplete() ? 1 : 0}`;
    if (state.regionMemberCache.fingerprint !== fingerprint) {
      state.regionMemberCache = { fingerprint, byKey: new Map() };
    }
    const cached = state.regionMemberCache.byKey.get(region.key);
    if (cached) return cached;

    const matched = list.filter(driver => {
      const value = driverRegionValue(driver, platform);
      return regionMatchesDriverValue(region, value, platform);
    });
    state.regionMemberCache.byKey.set(region.key, matched);
    return matched;
  }

  function driversLoadComplete() {
    return window.BremStorage?.drivers?.isLoadComplete?.() === true;
  }

  function formatRegionHeadcount(count) {
    const n = Math.max(0, Number(count) || 0);
    return driversLoadComplete() ? `${n}명` : `${n}명…`;
  }

  /** 서버 메모의 「지역등록 N명」을 로컬(사이드바) 집계와 같은 숫자로 맞춘다. */
  function alignRegionRegisteredNote(sourceNote, region, serverCount = null) {
    const localN = region ? driversInRegion(region).length : 0;
    const base = String(sourceNote || '');
    let next = base;
    if (!next) {
      next = localN ? `지역등록 ${localN}명` : '';
    } else if (/지역등록\s*\d+명/.test(next)) {
      next = next.replace(/지역등록\s*\d+명/, `지역등록 ${localN}명`);
    } else {
      next = `${next} · 지역등록 ${localN}명`;
    }
    const serverN = Number(serverCount);
    if (Number.isFinite(serverN) && serverN >= 0 && serverN !== localN && driversLoadComplete()) {
      next = `${next} · DB ${serverN}명`;
    }
    return next;
  }

  function renderRegionCatalog() {
    const el = $('#driverRegionCatalog');
    if (!el) return;
    const list = regionCatalog();
    if (!list.length) {
      el.innerHTML = '<p class="empty">등록·수집된 지역이 없습니다.</p>';
      return;
    }
    el.innerHTML = list.map(region => {
      const count = driversInRegion(region).length;
      const active = state.selectedRegionKey === region.key;
      const exposed = isRegionExposed(region.platform, region.key);
      const defaultMode = getRegionDefaultRiderMode(region);
      const sub = region.platform === 'baemin' ? region.partnerId : (region.vendorName || '');
      const name = region.label || region.key || '이름 없음';
      return `<div class="driver-region-item${active ? ' is-active' : ''}${exposed ? ' is-exposed' : ''}" data-region-key="${escapeHtml(region.key)}">
        <button type="button" class="driver-region-item-main" data-region-select="${escapeHtml(region.key)}" title="${escapeHtml(sub || name)}">
          <span class="driver-region-item-name">${escapeHtml(name)}</span>
          <span class="driver-region-item-meta">${escapeHtml(sub && sub !== name ? sub : '')}</span>
          <span class="driver-region-item-count">${formatRegionHeadcount(count)}<small class="driver-region-item-default${defaultMode === 'full' ? ' is-full' : ''}">${defaultMode === 'full' ? '기본 올노출' : '기본 미노출'}</small></span>
        </button>
        <label class="driver-region-expose" title="기사앱 기사대시보드 노출">
          <input type="checkbox" data-region-expose="${escapeHtml(region.key)}" ${exposed ? 'checked' : ''}>
          <span>라이더 노출</span>
        </label>
      </div>`;
    }).join('');
  }

  /** 기사 sync 중에는 표 전체를 다시 그리지 않고 인원 수만 갱신한다. */
  function updateRegionCatalogCounts() {
    $$('#driverRegionCatalog .driver-region-item').forEach(el => {
      const key = el.dataset.regionKey;
      const region = regionCatalog().find(item => item.key === key);
      if (!region) return;
      const countEl = el.querySelector('.driver-region-item-count');
      if (countEl) countEl.textContent = formatRegionHeadcount(driversInRegion(region).length);
    });
  }

  function scheduleRegionDetailSoftRefresh() {
    if (state.regionDetailSyncTimer) clearTimeout(state.regionDetailSyncTimer);
    state.regionDetailSyncTimer = setTimeout(() => {
      state.regionDetailSyncTimer = null;
      if (state.tab !== 'region') return;
      if (!selectedRegion()) return;
      if (!isDriverManagementSectionActive()) return;
      // 노출 옵션·추가 입력 중이면 표 재생성 보류
      const active = document.activeElement;
      if (active?.matches?.('[data-region-rider-mode], [data-region-expose], #driverRegionAddInput, #driverRegionListFilter')) {
        scheduleRegionDetailSoftRefresh();
        return;
      }
      renderRegionDetail();
    }, 900);
  }

  const COUPANG_PEAK_ORDER = ['MORNING', 'LUNCH', 'POST_LUNCH', 'DINNER', 'POST_DINNER'];
  const COUPANG_PEAK_LABEL = {
    MORNING: '아침',
    LUNCH: '점심피크',
    POST_LUNCH: '점심논피크',
    DINNER: '저녁피크',
    POST_DINNER: '저녁논피크'
  };
  const COUPANG_PEAK_LABEL_SHORT = {
    MORNING: '아침',
    LUNCH: '점피',
    POST_LUNCH: '점논',
    DINNER: '저피',
    POST_DINNER: '저논'
  };

  function formatCoupangQuotaNumber(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '0';
    const rounded = Math.round(n * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  function coupangPeakHasData(peaks) {
    if (!peaks || typeof peaks !== 'object') return false;
    return COUPANG_PEAK_ORDER.some(pt => {
      const row = peaks[pt] || {};
      return Number(row.goal || 0) > 0 || Number(row.completed || 0) > 0;
    });
  }

  function renderCoupangPeakQuotaCell(completed, goal) {
    const done = Number(completed) || 0;
    const target = Number(goal) || 0;
    if (!target && !done) {
      return '<td class="dashboard-baemin-qcell"><span class="form-help">-</span></td>';
    }
    const achieved = target > 0 ? done >= target : done > 0;
    const statusClass = achieved ? 'baemin-quota-tag--achieved' : 'baemin-quota-tag--missed';
    return `<td class="dashboard-baemin-qcell">
      <div class="dashboard-baemin-qcell__stack">
        <span class="dashboard-baemin-qcell__ratio">${escapeHtml(formatCoupangQuotaNumber(done))}/${escapeHtml(formatCoupangQuotaNumber(target))}</span>
        <span class="dashboard-baemin-qcell__meta">
          <span class="baemin-quota-tag ${statusClass}">${achieved ? '달성' : '미달'}</span>
        </span>
      </div>
    </td>`;
  }

  function renderCoupangPeakTable(metrics, collectDate = '') {
    const peaks = metrics?.peaks || {};
    const operating = Number(metrics?.operating || 0);
    const peakHeads = COUPANG_PEAK_ORDER.map(pt =>
      `<th title="${escapeHtml(COUPANG_PEAK_LABEL[pt] || pt)}">${escapeHtml(COUPANG_PEAK_LABEL_SHORT[pt] || pt)}</th>`
    ).join('');
    const peakCells = COUPANG_PEAK_ORDER.map(pt => {
      const row = peaks[pt] || { goal: 0, completed: 0 };
      return renderCoupangPeakQuotaCell(row.completed, row.goal);
    }).join('');
    const dateLabel = collectDate ? ` · ${collectDate}` : '';
    return `<div class="driver-region-peak-table__head">
        <strong>피크타임별 할당</strong>
        <span class="form-help">쿠팡 대시보드와 동일${escapeHtml(dateLabel)}</span>
      </div>
      <div class="dashboard-baemin-table-wrap dashboard-coupang-table-wrap driver-region-peak-table">
        <table class="admin-table dashboard-baemin-compact-table dashboard-coupang-compact-table">
          <thead>
            <tr>
              <th>운행</th>
              ${peakHeads}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>${escapeHtml(formatNumber(operating))}</td>
              ${peakCells}
            </tr>
          </tbody>
        </table>
      </div>`;
  }

  function clearRegionRankingUi(message = '') {
    const panels = $('#driverRegionRankPanels');
    if (panels) panels.hidden = true;
    const realtimeList = $('#driverRegionRealtimeList');
    const weeklyList = $('#driverRegionWeeklyList');
    const realtimeFirst = $('#driverRegionRealtimeFirst');
    const weeklyFirst = $('#driverRegionWeeklyFirst');
    const realtimeNote = $('#driverRegionRealtimeNote');
    const weeklyNote = $('#driverRegionWeeklyNote');
    const metricsEl = $('#driverRegionLiveMetrics');
    const metricsNote = $('#driverRegionMetricsNote');
    if (realtimeList) realtimeList.innerHTML = '';
    if (weeklyList) weeklyList.innerHTML = '';
    if (realtimeFirst) realtimeFirst.textContent = '—';
    if (weeklyFirst) weeklyFirst.textContent = '—';
    if (realtimeNote) realtimeNote.textContent = message || '';
    if (weeklyNote) weeklyNote.textContent = '';
    if (metricsEl) metricsEl.hidden = true;
    if (metricsNote) metricsNote.textContent = '';
    const peakTableWrap = $('#driverRegionPeakTableWrap');
    if (peakTableWrap) {
      peakTableWrap.hidden = true;
      peakTableWrap.innerHTML = '';
    }
    ['driverRegionMetricAssigned', 'driverRegionMetricOperating', 'driverRegionMetricRemaining']
      .forEach(id => {
        const el = $(`#${id}`);
        if (el) el.textContent = '-';
      });
    state.regionRanking = null;
    state.regionRankingKey = '';
  }

  function renderRankList(el, rows, emptyText = '집계된 순위가 없습니다.') {
    if (!el) return;
    if (!rows?.length) {
      el.innerHTML = `<li class="empty">${escapeHtml(emptyText)}</li>`;
      return;
    }
    el.innerHTML = rows.map(row => {
      const rank = Number(row.rank || 0) || 0;
      const top = rank === 1 ? ' is-top' : '';
      return `<li class="${top.trim()}">
        <span class="driver-region-rank__n">${rank || '-'}</span>
        <span class="driver-region-rank__name">${escapeHtml(row.name || '-')}</span>
        <span class="driver-region-rank__count">${formatNumber(row.callCount || 0)}콜</span>
      </li>`;
    }).join('');
  }

  function renderRegionRankingUi(payload) {
    const panels = $('#driverRegionRankPanels');
    if (!panels) return;
    panels.hidden = false;
    const metrics = payload?.metrics || {};
    const metricsEl = $('#driverRegionLiveMetrics');
    const metricsNote = $('#driverRegionMetricsNote');
    const peakTableWrap = $('#driverRegionPeakTableWrap');
    const platform = state.regionPlatform === 'coupang' ? 'coupang' : 'baemin';
    const showCoupangPeakTable = platform === 'coupang' && coupangPeakHasData(metrics.peaks);

    if (peakTableWrap) {
      if (showCoupangPeakTable) {
        peakTableWrap.hidden = false;
        peakTableWrap.innerHTML = renderCoupangPeakTable(metrics, payload?.collectDate || payload?.today || '');
      } else {
        peakTableWrap.hidden = true;
        peakTableWrap.innerHTML = '';
      }
    }

    const hasMetrics = showCoupangPeakTable
      || Number(metrics.assigned || 0) > 0
      || Number(metrics.operating || 0) > 0
      || Number(metrics.remaining || 0) > 0
      || Boolean(metrics.sourceNote)
      || typeof metrics.progressLabel === 'string';
    if (metricsEl) {
      metricsEl.hidden = !hasMetrics || showCoupangPeakTable;
      const a = $('#driverRegionMetricAssigned');
      const o = $('#driverRegionMetricOperating');
      const r = $('#driverRegionMetricRemaining');
      // 배민: 콜달성과 동일하게 완료/할당. 쿠팡 피크표는 별도 테이블.
      const assignedLabel = $('#driverRegionMetricAssignedLabel');
      const hasProgress = typeof metrics.progressLabel === 'string';
      if (assignedLabel) assignedLabel.textContent = hasProgress ? '완료/할당' : '할당';
      if (a) a.textContent = hasProgress ? metrics.progressLabel : formatNumber(metrics.assigned);
      if (o) o.textContent = formatNumber(metrics.operating);
      if (r) r.textContent = formatNumber(metrics.remaining);
    }
    if (metricsNote) {
      metricsNote.textContent = alignRegionRegisteredNote(
        metrics.sourceNote || '',
        selectedRegion(),
        payload?.registeredCount
      );
    }

    const realtimeDisabled = payload?.realtimeRankingDisabled === true;
    const realtime = realtimeDisabled ? [] : (payload?.realtimeRanking || []);
    const weekly = payload?.weeklyRanking || [];
    renderRankList(
      $('#driverRegionRealtimeList'),
      realtime,
      realtimeDisabled
        ? (payload.realtimeRankingReason || '실시간 순위를 불러오지 못했습니다.')
        : '집계된 순위가 없습니다.'
    );
    renderRankList($('#driverRegionWeeklyList'), weekly);
    const rf = payload?.realtimeFirst || realtime[0] || null;
    const wf = payload?.weeklyFirst || weekly[0] || null;
    const realtimeFirst = $('#driverRegionRealtimeFirst');
    const weeklyFirst = $('#driverRegionWeeklyFirst');
    if (realtimeFirst) {
      realtimeFirst.textContent = realtimeDisabled
        ? '해당없음'
        : (rf ? `1등 ${rf.name} · ${formatNumber(rf.callCount || 0)}콜` : '1등 —');
    }
    if (weeklyFirst) {
      weeklyFirst.textContent = wf
        ? `1등 ${wf.name} · ${formatNumber(wf.callCount || 0)}콜`
        : '1등 —';
    }
    const realtimeNote = $('#driverRegionRealtimeNote');
    const weeklyNote = $('#driverRegionWeeklyNote');
    if (realtimeNote) {
      if (realtimeDisabled) {
        realtimeNote.textContent = payload.realtimeRankingReason
          || '실시간 순위를 불러오지 못했습니다.';
      } else {
        const note = alignRegionRegisteredNote(
          metrics.sourceNote || '',
          selectedRegion(),
          payload?.registeredCount
        );
        realtimeNote.textContent = realtime.length
          ? `오늘(${payload.today || ''}) 크롤링 · 지역 등록 기사만 · ${note}`
          : `오늘(${payload.today || ''}) · 지역 등록 기사와 매칭된 실시간 콜이 없습니다. 운행현황 수집·지역 등록을 확인하세요.`;
      }
    }
    if (weeklyNote) {
      const weekBasis = '콜수입력·없으면 일정산 업로드 콜수';
      weeklyNote.textContent = weekly.length
        ? `${formatWeekRange(payload.weekStart)} · 지역 등록 기사 · ${weekBasis}`
        : `${formatWeekRange(payload.weekStart)} · 이 지역 등록 기사의 ${weekBasis}가 없으면 주간 순위가 비어 있습니다.`;
    }
  }

  async function loadRegionRanking(options = {}) {
    const region = selectedRegion();
    if (!region) {
      clearRegionRankingUi();
      return;
    }
    const week = ensureWeek();
    const platform = state.regionPlatform === 'coupang' ? 'coupang' : 'baemin';
    const cacheKey = `${region.platform}|${region.key}|${week}`;
    const requestSeq = ++state.regionRankingRequestSeq;
    state.regionRankingBusy = true;
    const panels = $('#driverRegionRankPanels');
    if (panels) panels.hidden = false;

    // 주간 순위: 콜수 입력(로컬 calls) — 표의 콜수·1등과 동일 출처
    const weeklyRanking = buildLocalWeeklyRanking(region, week, platform);
    const today = localDateKey(new Date());
    const cached = state.regionRankingCache.get(cacheKey) || null;
    const basePayload = {
      today,
      weekStart: week,
      weekEnd: weekEndKey(week),
      metrics: cached?.metrics || {},
      realtimeRanking: cached?.realtimeRanking || [],
      realtimeRankingDisabled: cached?.realtimeRankingDisabled === true,
      realtimeRankingReason: cached?.realtimeRankingReason || '',
      weeklyRanking,
      realtimeFirst: cached?.realtimeFirst || null,
      weeklyFirst: weeklyRanking[0] || null
    };
    // 직전 실시간 값이 있으면 바로 그리고, 없으면 주간만이라도 먼저 그린다.
    renderRegionRankingUi(basePayload);

    const realtimeNote = $('#driverRegionRealtimeNote');
    const hadCachedRealtime = Boolean(cached?.metrics || cached?.realtimeRanking?.length);
    if (realtimeNote && !hadCachedRealtime && !options.silent) {
      realtimeNote.textContent = '실시간 크롤링 순위 불러오는 중…';
    }

    try {
      const token = await window.BremStorage?.resolveAdminAccessToken?.();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const params = new URLSearchParams({
        platform: region.platform,
        regionKey: region.key,
        label: region.label || '',
        partnerId: region.partnerId || '',
        vendorId: region.vendorId || '',
        vendorName: region.vendorName || '',
        weekStart: week
      });
      const res = await fetch(`/api/admin/rider-dashboard/region-ranking?${params}`, {
        headers,
        credentials: 'same-origin'
      });
      const payload = await res.json().catch(() => ({}));
      if (requestSeq !== state.regionRankingRequestSeq) return;
      if (!res.ok) throw new Error(payload.error || '실시간 순위를 불러오지 못했습니다.');
      const merged = {
        ...basePayload,
        today: payload.today || today,
        collectDate: payload.collectDate || payload.today || today,
        registeredCount: payload.registeredCount,
        metrics: payload.metrics || {},
        realtimeRanking: payload.realtimeRankingDisabled ? [] : (payload.realtimeRanking || []),
        realtimeRankingDisabled: payload.realtimeRankingDisabled === true,
        realtimeRankingReason: payload.realtimeRankingReason || basePayload.realtimeRankingReason,
        realtimeFirst: payload.realtimeRankingDisabled
          ? null
          : (payload.realtimeFirst || (payload.realtimeRanking || [])[0] || null),
        weeklyRanking,
        weeklyFirst: weeklyRanking[0] || null
      };
      state.regionRanking = merged;
      state.regionRankingKey = cacheKey;
      state.regionRankingCache.set(cacheKey, merged);
      if (state.regionRankingCache.size > 40) {
        const oldest = state.regionRankingCache.keys().next().value;
        state.regionRankingCache.delete(oldest);
      }
      renderRegionRankingUi(merged);
    } catch (error) {
      if (requestSeq !== state.regionRankingRequestSeq) return;
      console.warn('[BREM] region ranking realtime:', error);
      if (realtimeNote && !hadCachedRealtime) {
        realtimeNote.textContent = error.message || '실시간 순위를 불러오지 못했습니다.';
      } else if (realtimeNote && hadCachedRealtime) {
        // 이전 숫자는 유지하고 갱신 실패만 짧게 알린다.
        const prev = realtimeNote.textContent || '';
        if (!/이전 데이터/.test(prev)) {
          realtimeNote.textContent = `${prev || '이전 데이터 표시 중'} · 갱신 실패`;
        }
      }
      state.regionRanking = basePayload;
      state.regionRankingKey = cacheKey;
    } finally {
      // 더 새 요청이 이미 돌고 있으면 busy는 그쪽 finally가 내린다.
      if (requestSeq === state.regionRankingRequestSeq) {
        state.regionRankingBusy = false;
      }
    }
  }

  function renderRegionDetail() {
    const region = selectedRegion();
    const title = $('#driverRegionDetailTitle');
    const rows = $('#driverRegionRows');
    const totalsEl = $('#driverRegionWeekTotals');
    const crawlBtn = $('#driverRegionCrawlMatchBtn');
    const platform = state.regionPlatform === 'coupang' ? 'coupang' : 'baemin';
    const platformLabel = platform === 'coupang' ? '쿠팡' : '배민';
    syncRegionPlatformControls();
    if (crawlBtn) crawlBtn.hidden = false;
    renderWeekControls();
    if (title) {
      title.textContent = region
        ? `${region.label}${region.platform === 'baemin' ? ` (${region.partnerId})` : ''}`
        : '지역을 선택하세요';
    }
    if (!rows) return;
    if (!region) {
      rows.innerHTML = '<tr><td colspan="5" class="empty">왼쪽에서 지역을 선택하세요.</td></tr>';
      state.regionAdd.candidates = [];
      state.regionDetailDriverCount = -1;
      state.regionListFilter = '';
      resetRegionAddCombo();
      const filterInput = $('#driverRegionListFilter');
      if (filterInput) {
        filterInput.value = '';
        filterInput.disabled = true;
      }
      const filterMeta = $('#driverRegionListFilterMeta');
      if (filterMeta) filterMeta.textContent = '';
      ['driverRegionBulkFullBtn', 'driverRegionBulkHiddenBtn'].forEach(id => {
        const btn = $(`#${id}`);
        if (btn) btn.disabled = true;
      });
      syncRegionDefaultModeButtons(null);
      if (totalsEl) totalsEl.textContent = '';
      clearRegionRankingUi();
      return;
    }
    const week = ensureWeek();
    const inRegion = driversInRegion(region);
    state.regionDetailDriverCount = inRegion.length;
    ['driverRegionBulkFullBtn', 'driverRegionBulkHiddenBtn'].forEach(id => {
      const btn = $(`#${id}`);
      if (btn) btn.disabled = inRegion.length === 0;
    });
    syncRegionDefaultModeButtons(region);
    // 주간 콜수 기준 로컬 1등 표시(표 상단 합계와 함께)
    const ranked = inRegion.map(driver => {
      const stats = driverCallAndFee(driver.id, week, platform);
      return { driver, ...stats };
    }).sort((a, b) => b.callCount - a.callCount || String(a.driver.name || '').localeCompare(String(b.driver.name || ''), 'ko'));
    // 1등 뱃지·합계 문구도 순위 노출 대상만 (팀장·전체열람·순위만열람 제외, 미노출은 집계 포함)
    const weeklyLocalFirst = ranked.find(row => {
      if (!(row.callCount > 0)) return false;
      return isRankingVisibleMode(getDriverRegionMode(platform, region.key, row.driver.id));
    }) || null;
    let totalCalls = 0;
    let totalFee = 0;
    ranked.forEach(row => {
      totalCalls += row.callCount;
      totalFee += row.deliveryFee;
    });

    const filterKey = String(state.regionListFilter || '').replace(/\s+/g, '').toLowerCase();
    const filtered = filterKey
      ? ranked.filter(row => regionAddSearchKey(row.driver).includes(filterKey))
      : ranked;
    const filterMeta = $('#driverRegionListFilterMeta');
    if (filterMeta) {
      filterMeta.textContent = ranked.length
        ? (filterKey
          ? `검색 ${filtered.length}명 / 전체 ${ranked.length}명${driversLoadComplete() ? '' : '…'}`
          : `배정 ${formatRegionHeadcount(ranked.length)}`)
        : (driversLoadComplete() ? '' : '기사 목록 동기화 중…');
    }
    if (rows) rows.dataset.assignedCount = String(ranked.length);
    const filterInput = $('#driverRegionListFilter');
    if (filterInput) {
      if (document.activeElement !== filterInput && filterInput.value !== state.regionListFilter) {
        filterInput.value = state.regionListFilter;
      }
      filterInput.disabled = false;
    }

    rows.innerHTML = filtered.length
      ? filtered.map(row => {
        const isFirst = weeklyLocalFirst && row.driver.id === weeklyLocalFirst.driver.id;
        const mode = getDriverRegionMode(platform, region.key, row.driver.id);
        const branchManager = isDriverBranchManager(platform, region.key, row.driver.id);
        const rowClass = [
          isFirst ? 'is-week-first' : '',
          mode === 'dashboard' ? 'is-dashboard-only' : '',
          mode === 'rank' ? 'is-rank-only' : '',
          mode === 'metrics' ? 'is-metrics-only' : '',
          mode === 'hidden' ? 'is-dashboard-hidden' : '',
          mode === 'leader' ? 'is-region-leader' : ''
        ].filter(Boolean).join(' ');
        return `<tr${rowClass ? ` class="${rowClass}"` : ''}>
          <td>${regionAssignedNameHtml(row.driver)}${isFirst ? ' <span class="driver-region-week-crown" title="주간 콜수 1등">1등</span>' : ''}${branchManager ? ' <span class="driver-region-branch-badge" title="이 플랫폼·지역의 지사장">지사장</span>' : ''}${mode === 'leader' ? ' <span class="driver-region-leader-badge" title="팀장 — 기사앱에서 할당·실시간·주간 전원 표시">팀장</span>' : ''}${mode === 'dashboard' ? ' <span class="driver-region-dash-badge" title="자기 순위 비노출 · 남 순위+할당 열람">전체열람</span>' : ''}${mode === 'rank' ? ' <span class="driver-region-rank-badge" title="자기 순위 비노출 · 남 순위만 열람">순위만열람</span>' : ''}${mode === 'metrics' ? ' <span class="driver-region-metrics-badge" title="순위 노출 · 본인 보드엔 할당만">할당만</span>' : ''}${mode === 'hidden' ? ' <span class="driver-region-hidden-badge" title="기사앱 대시보드만 숨김 · 집계·순위 포함">미노출</span>' : ''}</td>
          <td class="weekly-amount-cell">${formatNumber(row.callCount)}</td>
          <td class="weekly-amount-cell">${formatNumber(row.deliveryFee)}원</td>
          <td>
            <div class="driver-region-mode-group" role="group" aria-label="기사앱 노출">
              <label class="driver-region-mode${mode === 'full' ? ' is-on' : ''}" title="대시보드(할당+순위) + 본인 순위 노출">
                <input type="radio" name="region-rider-mode-${escapeHtml(row.driver.id)}" data-region-rider-mode="${escapeHtml(row.driver.id)}" value="full" ${mode === 'full' ? 'checked' : ''}>
                <span>올노출</span>
              </label>
              <label class="driver-region-mode driver-region-mode--dash${mode === 'dashboard' ? ' is-on' : ''}" title="자기 순위는 안 나오고 · 남 순위+할당은 봄 (대시보드 전체열람)">
                <input type="radio" name="region-rider-mode-${escapeHtml(row.driver.id)}" data-region-rider-mode="${escapeHtml(row.driver.id)}" value="dashboard" ${mode === 'dashboard' ? 'checked' : ''}>
                <span>전체열람</span>
              </label>
              <label class="driver-region-mode driver-region-mode--rank${mode === 'rank' ? ' is-on' : ''}" title="자기 순위는 안 나오고 · 남 순위만 봄 (할당 숨김)">
                <input type="radio" name="region-rider-mode-${escapeHtml(row.driver.id)}" data-region-rider-mode="${escapeHtml(row.driver.id)}" value="rank" ${mode === 'rank' ? 'checked' : ''}>
                <span>순위만열람</span>
              </label>
              <label class="driver-region-mode driver-region-mode--metrics${mode === 'metrics' ? ' is-on' : ''}" title="순위는 노출 · 본인 기사대시보드엔 할당만">
                <input type="radio" name="region-rider-mode-${escapeHtml(row.driver.id)}" data-region-rider-mode="${escapeHtml(row.driver.id)}" value="metrics" ${mode === 'metrics' ? 'checked' : ''}>
                <span>할당만</span>
              </label>
              <label class="driver-region-mode driver-region-mode--hidden${mode === 'hidden' ? ' is-on' : ''}" title="기사앱에서만 대시보드 숨김 · 집계·순위·팀장 열람에는 포함">
                <input type="radio" name="region-rider-mode-${escapeHtml(row.driver.id)}" data-region-rider-mode="${escapeHtml(row.driver.id)}" value="hidden" ${mode === 'hidden' ? 'checked' : ''}>
                <span>미노출</span>
              </label>
              <button type="button" class="small-btn driver-region-leader-btn${mode === 'leader' ? ' is-on' : ''}" data-region-rider-leader="${escapeHtml(row.driver.id)}" title="${mode === 'leader' ? '팀장 해제 후 올노출로 되돌립니다' : '팀장: 전원(미노출 포함) 집계·순위를 봄 · 본인은 순위에 안 나옴'}">
                ${mode === 'leader' ? '팀장해제' : '팀장임명'}
              </button>
              <button type="button" class="small-btn driver-region-branch-btn${branchManager ? ' is-on' : ''}" data-region-rider-branch="${escapeHtml(row.driver.id)}" title="이 기사에게 현재 플랫폼·지역의 지사관리 메뉴를 부여합니다">
                ${branchManager ? '지사장해제' : '지사장등록'}
              </button>
            </div>
          </td>
          <td><button type="button" class="small-btn danger" data-region-remove="${escapeHtml(row.driver.id)}">해제</button></td>
        </tr>`;
      }).join('')
      : `<tr><td colspan="5" class="empty">${ranked.length ? '검색 결과가 없습니다.' : '이 지역에 배정된 기사가 없습니다.'}</td></tr>`;

    if (totalsEl) {
      const firstText = weeklyLocalFirst
        ? ` · 주간1등 ${weeklyLocalFirst.driver.name}(${formatNumber(weeklyLocalFirst.callCount)}콜)`
        : '';
      totalsEl.textContent = inRegion.length
        ? `${platformLabel} · ${formatWeekRange(week)} · 콜수합계 ${formatNumber(totalCalls)} · 배달료합계 ${formatNumber(totalFee)}원${firstText}`
          + (totalCalls === 0 && totalFee === 0
            ? ' · 콜수입력·일정산이 없으면 0입니다'
            : '')
        : '';
    }

    refreshRegionAddCandidates(inRegion);

    void loadRegionRanking();
  }

  // ===== 기사 추가 — 선택칸에 바로 입력해 검색하는 콤보박스 =====
  // 별도 검색칸을 만들지 않고, 「기사 선택」 칸에 이름·ID·연락처를 입력하면 후보가 좁혀진다.
  function regionAddIdLabel(driver) {
    return state.regionPlatform === 'baemin'
      ? (driver.baeminId || makeDriverLoginId(driver))
      : makeDriverLoginId(driver);
  }

  function regionAddSearchKey(driver) {
    return [
      driver.name,
      driver.baeminId,
      driver.coupangId,
      makeDriverLoginId(driver),
      String(driver.phone || '').replace(/[^0-9]/g, '')
    ].map(value => String(value || '').replace(/\s+/g, '').toLowerCase()).join('|');
  }

  function refreshRegionAddCandidates(inRegion = []) {
    const assigned = new Set(inRegion.map(driver => driver.id));
    state.regionAdd.candidates = (window.BremStorage?.drivers?.getAll?.() || [])
      .filter(driver => !assigned.has(driver.id))
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko'));
    resetRegionAddCombo();
  }

  function resetRegionAddCombo() {
    const input = $('#driverRegionAddInput');
    const hidden = $('#driverRegionAddSelect');
    const hasRegion = Boolean(selectedRegion());
    if (hidden) hidden.value = '';
    if (input) {
      input.value = '';
      input.classList.remove('is-picked');
      input.disabled = !hasRegion;
      input.placeholder = hasRegion ? '기사 선택 · 이름·ID·연락처 입력' : '지역 선택 후 추가';
    }
    closeRegionAddList();
  }

  function filterRegionAddCandidates(query) {
    const key = String(query || '').replace(/\s+/g, '').toLowerCase();
    const list = state.regionAdd.candidates;
    if (!key) return list.slice(0, 50);
    return list.filter(driver => regionAddSearchKey(driver).includes(key)).slice(0, 50);
  }

  function renderRegionAddList() {
    const listEl = $('#driverRegionAddOptions');
    const input = $('#driverRegionAddInput');
    if (!listEl || !input) return;
    const rows = filterRegionAddCandidates(input.value);
    if (!rows.length) {
      listEl.innerHTML = state.regionAdd.candidates.length
        ? '<li class="empty">검색 결과가 없습니다.</li>'
        : '<li class="empty">추가할 수 있는 기사가 없습니다.</li>';
      state.regionAdd.highlight = -1;
      return;
    }
    if (state.regionAdd.highlight >= rows.length) state.regionAdd.highlight = rows.length - 1;
    listEl.innerHTML = rows.map((driver, index) => `
      <li role="option" class="${index === state.regionAdd.highlight ? 'is-active' : ''}"
        data-region-add-option="${escapeHtml(driver.id)}"
        aria-selected="${index === state.regionAdd.highlight ? 'true' : 'false'}">
        ${escapeHtml(driver.name || '-')} <span class="muted">· ${escapeHtml(regionAddIdLabel(driver))}</span>
      </li>
    `).join('');
  }

  function openRegionAddList() {
    if (!selectedRegion()) return;
    const listEl = $('#driverRegionAddOptions');
    const input = $('#driverRegionAddInput');
    state.regionAdd.open = true;
    renderRegionAddList();
    if (listEl) listEl.hidden = false;
    if (input) input.setAttribute('aria-expanded', 'true');
  }

  function closeRegionAddList() {
    const listEl = $('#driverRegionAddOptions');
    const input = $('#driverRegionAddInput');
    state.regionAdd.open = false;
    state.regionAdd.highlight = -1;
    if (listEl) listEl.hidden = true;
    if (input) input.setAttribute('aria-expanded', 'false');
  }

  function pickRegionAddDriver(driverId) {
    const driver = state.regionAdd.candidates.find(item => item.id === driverId);
    if (!driver) return;
    const input = $('#driverRegionAddInput');
    const hidden = $('#driverRegionAddSelect');
    if (hidden) hidden.value = driver.id;
    if (input) {
      input.value = `${driver.name} · ${regionAddIdLabel(driver)}`;
      input.classList.add('is-picked');
    }
    closeRegionAddList();
  }

  function moveRegionAddHighlight(step) {
    const rows = filterRegionAddCandidates($('#driverRegionAddInput')?.value);
    if (!rows.length) return;
    const next = state.regionAdd.highlight + step;
    state.regionAdd.highlight = next < 0 ? rows.length - 1 : (next >= rows.length ? 0 : next);
    renderRegionAddList();
    $('#driverRegionAddOptions')?.querySelector('li.is-active')?.scrollIntoView({ block: 'nearest' });
  }

  function bindRegionAddCombo() {
    const input = $('#driverRegionAddInput');
    const listEl = $('#driverRegionAddOptions');
    if (!input || !listEl) return;

    input.addEventListener('input', () => {
      // 직접 입력하면 이전 선택은 무효 — 목록에서 다시 골라야 추가된다.
      const hidden = $('#driverRegionAddSelect');
      if (hidden) hidden.value = '';
      input.classList.remove('is-picked');
      state.regionAdd.highlight = -1;
      openRegionAddList();
    });
    input.addEventListener('focus', () => openRegionAddList());
    input.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!state.regionAdd.open) openRegionAddList();
        moveRegionAddHighlight(event.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (event.key === 'Enter') {
        const rows = filterRegionAddCandidates(input.value);
        const target = rows[state.regionAdd.highlight] || (rows.length === 1 ? rows[0] : null);
        if (target) {
          event.preventDefault();
          pickRegionAddDriver(target.id);
        }
        return;
      }
      if (event.key === 'Escape' && state.regionAdd.open) {
        event.preventDefault();
        closeRegionAddList();
      }
    });

    // mousedown 으로 처리해야 input blur 보다 먼저 선택된다.
    listEl.addEventListener('mousedown', event => {
      const option = event.target.closest('[data-region-add-option]');
      if (!option) return;
      event.preventDefault();
      pickRegionAddDriver(option.dataset.regionAddOption);
    });

    document.addEventListener('click', event => {
      if (!state.regionAdd.open) return;
      if (event.target.closest('.driver-region-combo')) return;
      closeRegionAddList();
    });
  }

  function isWorkingDriver(driver) {
    const status = String(driver?.status || '').trim();
    return !status || status === '근무중';
  }

  function formatUnassignedPhone(driver) {
    const raw = driver?.phone || '';
    return window.BremDriverUtils?.formatPhoneDisplay?.(raw) || String(raw || '').trim() || '-';
  }

  function unassignedRegionLabel(driver, platform) {
    if (!usesPlatform(driver, platform)) {
      return '<span class="driver-unassigned-na">해당없음</span>';
    }
    const value = driverRegionValue(driver, platform);
    const matched = findCatalogRegion(value, platform);
    if (matched) return escapeHtml(matched.label);
    if (value) {
      return `<span class="driver-unassigned-stale" title="등록 지역 목록에 없음">${escapeHtml(value)} · 목록없음</span>`;
    }
    return '<span class="driver-unassigned-empty">미배정</span>';
  }

  function unassignedAssignSelectHtml(driver, platform) {
    if (!isRegionUnassigned(driver, platform)) return '';
    const catalog = platform === 'coupang' ? state.coupangRegions : state.baeminRegions;
    const label = platform === 'coupang' ? '쿠팡 지역' : '배민 지역';
    const options = catalog.map(region => (
      `<option value="${escapeHtml(region.key)}">${escapeHtml(region.label)}</option>`
    )).join('');
    return `<select class="driver-unassigned-assign" data-unassigned-assign="${escapeHtml(driver.id)}" data-unassigned-platform="${platform}" aria-label="${label} 배정">
      <option value="">${label} 선택</option>
      ${options || '<option value="" disabled>지역 목록 없음</option>'}
    </select>`;
  }

  function collectUnassignedDrivers() {
    const list = (typeof window.BremStorage?.drivers?.getAllKnownById === 'function'
      ? window.BremStorage.drivers.getAllKnownById()
      : window.BremStorage?.drivers?.getAll?.()) || [];
    const missingBaemin = [];
    const missingCoupang = [];
    const missingAny = [];
    const missingBoth = [];
    list.forEach(driver => {
      if (state.unassignedStatus === 'working' && !isWorkingDriver(driver)) return;
      const baemin = isRegionUnassigned(driver, 'baemin');
      const coupang = isRegionUnassigned(driver, 'coupang');
      if (baemin) missingBaemin.push(driver);
      if (coupang) missingCoupang.push(driver);
      if (baemin || coupang) missingAny.push(driver);
      if (baemin && coupang) missingBoth.push(driver);
    });
    const filter = state.unassignedFilter || 'any';
    let rows = missingAny;
    if (filter === 'baemin') rows = missingBaemin;
    else if (filter === 'coupang') rows = missingCoupang;
    else if (filter === 'both') rows = missingBoth;
    const query = String(state.unassignedSearch || '').trim().toLowerCase();
    if (query) {
      rows = rows.filter(driver => {
        const blob = [
          driver.name,
          makeDriverLoginId(driver),
          driver.phone,
          driver.baeminId,
          driver.coupangId,
          driver.regionBaemin,
          driver.regionCoupang
        ].join(' ').toLowerCase();
        return blob.includes(query);
      });
    }
    rows.sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || ''), 'ko'));
    return {
      rows,
      missingBaemin: missingBaemin.length,
      missingCoupang: missingCoupang.length,
      missingAny: missingAny.length,
      missingBoth: missingBoth.length
    };
  }

  function updateUnassignedTabLabel(count) {
    const btn = document.querySelector('[data-driver-mgmt-tab="unassigned"]');
    if (!btn) return;
    btn.textContent = Number.isFinite(count)
      ? `지역별 미배정기사 (${count})`
      : '지역별 미배정기사';
  }

  function renderUnassignedList() {
    const body = $('#driverUnassignedRows');
    const summary = $('#driverUnassignedSummary');
    const stats = collectUnassignedDrivers();
    updateUnassignedTabLabel(stats.missingAny);
    const loadNote = driversLoadComplete() ? '' : ' · 기사 목록 동기화 중…';
    if (summary) {
      summary.innerHTML = [
        `배민 미배정 <strong>${stats.missingBaemin}</strong>명`,
        `쿠팡 미배정 <strong>${stats.missingCoupang}</strong>명`,
        `양쪽 <strong>${stats.missingBoth}</strong>명`,
        `표시 <strong>${stats.rows.length}</strong>명`
      ].join(' · ') + loadNote;
    }
    if (!body) return;
    if (!stats.rows.length) {
      body.innerHTML = `<tr><td colspan="7" class="empty">${
        driversLoadComplete()
          ? '조건에 맞는 미배정 기사가 없습니다.'
          : '기사 목록을 불러오는 중…'
      }</td></tr>`;
      return;
    }
    body.innerHTML = stats.rows.map(driver => {
      const assign = [
        unassignedAssignSelectHtml(driver, 'baemin'),
        unassignedAssignSelectHtml(driver, 'coupang')
      ].filter(Boolean).join('');
      const status = String(driver.status || '근무중').trim() || '근무중';
      return `<tr data-unassigned-driver="${escapeHtml(driver.id)}">
        <td>${regionAssignedNameHtml(driver)}</td>
        <td>${window.BremDriverUtils?.renderPlatformBadges?.(driver) || '-'}</td>
        <td>${unassignedRegionLabel(driver, 'baemin')}</td>
        <td>${unassignedRegionLabel(driver, 'coupang')}</td>
        <td>${escapeHtml(formatUnassignedPhone(driver))}</td>
        <td>${escapeHtml(status)}</td>
        <td class="driver-unassigned-actions">${assign || '<span class="driver-unassigned-na">-</span>'}</td>
      </tr>`;
    }).join('');
  }

  async function refreshUnassigned(options = {}) {
    const force = options.force === true;
    const summary = $('#driverUnassignedSummary');
    if (summary && (force || (!state.baeminRegions.length && !state.coupangRegions.length))) {
      summary.textContent = '지역 목록을 불러오는 중…';
    }
    await Promise.all([
      !force && state.baeminRegions.length ? Promise.resolve() : fetchBaeminRegions(),
      !force && state.coupangRegions.length ? Promise.resolve() : fetchCoupangRegions()
    ]);
    try {
      await window.BremStorage?.ensureSectionLoaded?.('driver-management');
    } catch (error) {
      console.warn('[driver-mgmt] unassigned drivers load failed:', error);
    }
    renderUnassignedList();
  }

  async function assignUnassignedDriver(driverId, platform, regionKey) {
    const region = (platform === 'coupang' ? state.coupangRegions : state.baeminRegions)
      .find(item => item.key === regionKey);
    if (!driverId || !region) {
      showToast('지역을 다시 선택하세요.');
      return;
    }
    await assignDriverToRegion(driverId, region, platform);
    renderUnassignedList();
    showToast(`${region.label}에 배정했습니다.`);
  }

  async function assignDriverToRegion(driverId, region = selectedRegion(), platform = '') {
    if (!driverId || !region) return;
    // 기사등록프로그램과 동일 필드(regionBaemin/regionCoupang)에 저장한다.
    const side = platform || region.platform || state.regionPlatform;
    const patch = side === 'coupang'
      ? {
        regionCoupang: (CoupangRegion.coupangRegionSelectLabel
          ? CoupangRegion.coupangRegionSelectLabel(region.vendorName || region.label)
          : '') || displayCoupangRegion(region.vendorName || region.label) || region.label,
        platformCoupang: true
      }
      : { regionBaemin: region.label, platformBaemin: true };
    await window.BremStorage.drivers.update(driverId, patch);
    invalidateRegionMemberCache();
  }

  async function clearDriverRegion(driverId) {
    const patch = state.regionPlatform === 'coupang'
      ? { regionCoupang: '' }
      : { regionBaemin: '' };
    await window.BremStorage.drivers.update(driverId, patch);
    invalidateRegionMemberCache();
  }

  async function refreshRegions() {
    const seq = ++state.regionRefreshSeq;
    const hint = $('#driverRegionHint');
    if (hint) {
      hint.textContent = state.regionPlatform === 'coupang'
        ? '쿠팡: rider_daily 크롤의 vendor(클러스터)로 「클러스터 크롤 배정」 일괄 배정. 「이 지역 기본」으로 올노출/미노출 기본값을 정합니다. 「라이더 노출」켜면 기사앱 대시보드 표시.'
        : '배민: 오늘 배달현황 크롤의 DP(지역)로 「배달현황 크롤 배정」 일괄 배정. 「이 지역 기본」으로 올노출/미노출 기본값을 정합니다. 「라이더 노출」켜면 기사앱 대시보드 표시.';
    }

    // 지역 목록·노출은 기사 전체 로드를 기다리지 않고 먼저 그린다.
    // (예전엔 awaitDriversFullyLoaded 동안 sync 이벤트마다 빈 목록이 깜빡였다.)
    await loadRegionExposure();
    if (seq !== state.regionRefreshSeq) return;
    if (state.regionPlatform === 'coupang') await fetchCoupangRegions();
    else await fetchBaeminRegions();
    if (seq !== state.regionRefreshSeq) return;
    if (!selectedRegion() && regionCatalog().length) {
      const remapped = state.regionPlatform === 'coupang'
        ? (CoupangRegion.pickCoupangCatalogRegion?.(regionCatalog(), state.selectedRegionKey)
          || regionCatalog().find(item => /\(Z\)/i.test(`${item.label || ''} ${item.vendorName || ''}`)))
        : null;
      state.selectedRegionKey = remapped?.key || regionCatalog()[0].key;
    }
    renderRegionCatalog();
    renderRegionDetail();

    try {
      await ensureDriverMgmtStatsLoaded();
      await window.BremStorage?.ensureSectionLoaded?.('driver-management');
    } catch (error) {
      console.warn('[driver-mgmt] calls/settlements/drivers load failed:', error);
    }
    if (seq !== state.regionRefreshSeq) return;
    // 기사·콜수·일정산 로드 후 표·인원 한 번 확정
    renderRegionCatalog();
    renderRegionDetail();
  }

  function matchBaeminRegion(input) {
    const raw = String(input || '').trim();
    if (!raw) return null;
    const upper = raw.toUpperCase();
    return state.baeminRegions.find(item => (
      item.partnerId.toUpperCase() === upper
      || item.label === raw
      || item.key.toUpperCase() === upper
    )) || null;
  }

  function matchCoupangRegion(input) {
    const raw = String(input || '').trim();
    if (!raw) return null;
    if (CoupangRegion.pickCoupangCatalogRegion) {
      const picked = CoupangRegion.pickCoupangCatalogRegion(state.coupangRegions, raw);
      if (picked) return picked;
    }
    const short = shortCoupangRegion(raw);
    const hits = state.coupangRegions.filter(item => (
      item.key === raw
      || item.vendorId === raw
      || item.label === raw
      || item.label === short
      || item.vendorName === raw
      || shortCoupangRegion(item.vendorName) === short
    ));
    return hits.find(item => /\(Z\)/i.test(`${item.label || ''} ${item.vendorName || ''}`)) || hits[0] || null;
  }

  function findDriverByPlatformId(platform, idValue) {
    const id = String(idValue || '').trim();
    if (!id) return null;
    const drivers = window.BremStorage?.drivers?.getAll?.() || [];
    if (platform === 'baemin') {
      const key = window.BremDriverUtils?.baeminIdMatchKey?.(id)
        || window.BremWeeklySettlement?.baeminIdMatchKey?.(id)
        || id.toUpperCase();
      return drivers.find(driver => {
        const driverKey = window.BremDriverUtils?.baeminIdMatchKey?.(driver.baeminId)
          || window.BremWeeklySettlement?.baeminIdMatchKey?.(driver.baeminId)
          || String(driver.baeminId || '').trim().toUpperCase();
        return driverKey && driverKey === key;
      }) || null;
    }
    const compact = id.replace(/\s/g, '');
    return drivers.find(driver => makeDriverLoginId(driver) === compact) || null;
  }

  function renderBulkPreview() {
    const body = $('#driverRegionBulkRows');
    const summary = $('#driverRegionBulkSummary');
    const applyBtn = $('#driverRegionBulkApplyBtn');
    if (!body) return;
    if (!state.bulkRows.length) {
      body.innerHTML = '<tr><td colspan="6" class="empty">엑셀을 선택하세요.</td></tr>';
      if (summary) summary.textContent = '';
      if (applyBtn) applyBtn.disabled = true;
      return;
    }
    const ok = state.bulkRows.filter(row => row.status === 'ok').length;
    const fail = state.bulkRows.length - ok;
    if (summary) summary.innerHTML = `총 ${state.bulkRows.length}행 · 매칭성공 <strong>${ok}</strong> · 실패 <strong>${fail}</strong>`;
    if (applyBtn) applyBtn.disabled = ok === 0;
    body.innerHTML = state.bulkRows.map((row, index) => {
      const driverFail = row.status !== 'ok' && (!row.driverId || /기사/.test(row.error || ''));
      const createBtn = driverFail
        ? `<button type="button" class="small-btn primary-btn" data-bulk-quick-create="${index}">간이등록</button>`
        : '';
      return `<tr>
        <td class="${row.status === 'ok' ? 'driver-region-bulk-ok' : 'driver-region-bulk-fail'}">${row.status === 'ok' ? '성공' : '실패'}</td>
        <td><input type="text" data-bulk-id="${index}" value="${escapeHtml(row.idValue)}"></td>
        <td><input type="text" data-bulk-region="${index}" value="${escapeHtml(row.regionInput)}"></td>
        <td>${escapeHtml(row.matchLabel || '-')}</td>
        <td>${escapeHtml(row.driverName || '-')}</td>
        <td class="driver-region-bulk-actions">
          <button type="button" class="small-btn" data-bulk-recheck="${index}">다시매칭</button>
          ${createBtn}
        </td>
      </tr>`;
    }).join('');
  }

  function recheckBulkRow(row, platform) {
    const driver = findDriverByPlatformId(platform, row.idValue);
    const region = platform === 'coupang'
      ? matchCoupangRegion(row.regionInput)
      : matchBaeminRegion(row.regionInput);
    row.driverId = driver?.id || '';
    row.driverName = driver?.name || '';
    row.regionKey = region?.key || '';
    row.matchLabel = region
      ? (platform === 'baemin' ? `${region.label} (${region.partnerId})` : region.label)
      : '';
    if (!driver && !region) row.error = '기사·지역 모두 매칭 실패';
    else if (!driver) row.error = '기사 매칭 실패';
    else if (!region) row.error = '지역 매칭 실패';
    else row.error = '';
    row.status = (!row.error && driver && region) ? 'ok' : 'fail';
    if (row.error) row.matchLabel = row.error;
  }

  async function parseBulkFile(file) {
    if (!window.XLSX) throw new Error('엑셀 모듈을 불러오지 못했습니다.');
    const platform = $('#driverRegionBulkPlatform')?.value === 'coupang' ? 'coupang' : 'baemin';
    if (platform === 'coupang' && !state.coupangRegions.length) await fetchCoupangRegions();
    if (platform === 'baemin' && !state.baeminRegions.length) await fetchBaeminRegions();

    const buffer = await file.arrayBuffer();
    const workbook = window.XLSX.read(buffer, { type: 'array' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    const dataRows = rows.slice(1).filter(row => String(row[0] || '').trim() || String(row[1] || '').trim());
    state.bulkRows = dataRows.map(row => {
      const item = {
        idValue: String(row[0] ?? '').trim(),
        regionInput: String(row[1] ?? '').trim(),
        status: 'fail',
        error: '',
        driverId: '',
        driverName: '',
        regionKey: '',
        matchLabel: ''
      };
      recheckBulkRow(item, platform);
      return item;
    });
    renderBulkPreview();
  }

  async function applyBulk() {
    const platform = $('#driverRegionBulkPlatform')?.value === 'coupang' ? 'coupang' : 'baemin';
    const targets = state.bulkRows.filter(row => row.status === 'ok');
    if (!targets.length) {
      showToast('적용할 매칭 성공 행이 없습니다.');
      return;
    }
    let saved = 0;
    for (const row of targets) {
      const region = platform === 'coupang'
        ? state.coupangRegions.find(item => item.key === row.regionKey)
        : state.baeminRegions.find(item => item.key === row.regionKey);
      if (!region || !row.driverId) continue;
      const patch = platform === 'coupang'
        ? {
          regionCoupang: (CoupangRegion.coupangRegionSelectLabel
            ? CoupangRegion.coupangRegionSelectLabel(region.vendorName || region.label)
            : '') || displayCoupangRegion(region.vendorName || region.label) || region.label,
          platformCoupang: true
        }
        : { regionBaemin: region.label, platformBaemin: true };
      await window.BremStorage.drivers.update(row.driverId, patch);
      saved += 1;
    }
    showToast(`${saved}명 지역을 반영했습니다.`);
    state.regionPlatform = platform;
    $$('[data-driver-region-platform]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.driverRegionPlatform === platform);
    });
    await refreshRegions();
  }

  function downloadBulkTemplate() {
    if (!window.XLSX) {
      showToast('엑셀 모듈을 불러오지 못했습니다.');
      return;
    }
    const platform = $('#driverRegionBulkPlatform')?.value === 'coupang' ? 'coupang' : 'baemin';
    const header = platform === 'coupang'
      ? [['쿠팡ID', '지역(4글자)'], ['홍길동1234', '양산동부']]
      : [['배민ID', 'DP코드'], ['BC000001', 'DP2603096926']];
    const ws = window.XLSX.utils.aoa_to_sheet(header);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, '지역일괄');
    window.XLSX.writeFile(wb, platform === 'coupang' ? 'BREM_쿠팡지역일괄.xlsx' : 'BREM_배민지역일괄.xlsx');
  }

  function bulkCreatePlatform() {
    return $('#driverRegionBulkPlatform')?.value === 'coupang' ? 'coupang' : 'baemin';
  }

  function fillBulkCreateRegionSelects() {
    const baeminSelect = $('#driverRegionBulkCreateRegionBaemin');
    const coupangSelect = $('#driverRegionBulkCreateRegionCoupang');
    if (baeminSelect) {
      const options = state.baeminRegions
        .map(item => String(item.label || '').trim())
        .filter(Boolean);
      const current = baeminSelect.value;
      baeminSelect.innerHTML = '<option value="">미선택</option>'
        + [...new Set(options)].map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
      if (current) baeminSelect.value = current;
    }
    if (coupangSelect) {
      const options = state.coupangRegions
        .map(item => String(item.label || item.key || '').trim())
        .filter(Boolean);
      const current = coupangSelect.value;
      coupangSelect.innerHTML = '<option value="">미선택</option>'
        + [...new Set(options)].map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
      if (current) coupangSelect.value = current;
    }
  }

  function closeBulkCreateModal() {
    const modal = $('#driverRegionBulkCreateModal');
    if (modal) modal.hidden = true;
    state.bulkCreateIndex = -1;
    state.bulkCreateBusy = false;
    state.bulkCreateSource = 'bulk';
    const btn = $('#driverRegionBulkCreateBtn');
    if (btn) btn.disabled = false;
  }

  function prefillBulkCreateForm({
    platform = 'baemin',
    idValue = '',
    regionLabel = '',
    crawlName = '',
    recordHtml = ''
  } = {}) {
    fillBulkCreateRegionSelects();
    const recordEl = $('#driverRegionBulkCreateRecord');
    if (recordEl) recordEl.innerHTML = recordHtml;

    const nameEl = $('#driverRegionBulkCreateName');
    const phoneEl = $('#driverRegionBulkCreatePhone');
    const baeminEl = $('#driverRegionBulkCreateBaeminId');
    const joinEl = $('#driverRegionBulkCreateJoinDate');
    const statusEl = $('#driverRegionBulkCreateStatus');
    const bankEl = $('#driverRegionBulkCreateBankName');
    const holderEl = $('#driverRegionBulkCreateAccountHolder');
    const accountEl = $('#driverRegionBulkCreateAccountNumber');
    const regionBaeminEl = $('#driverRegionBulkCreateRegionBaemin');
    const regionCoupangEl = $('#driverRegionBulkCreateRegionCoupang');
    const platformCoupangEl = $('#driverRegionBulkCreatePlatformCoupang');
    const platformBaeminEl = $('#driverRegionBulkCreatePlatformBaemin');
    const memoEl = $('#driverRegionBulkCreateMemo');
    const hintEl = $('#driverRegionBulkCreateHint');

    if (nameEl) nameEl.value = crawlName && crawlName !== '-' ? crawlName : '';
    if (phoneEl) phoneEl.value = '';
    if (baeminEl) baeminEl.value = platform === 'baemin' ? (idValue || '') : '';
    if (joinEl) joinEl.value = localDateKey(new Date());
    if (statusEl) statusEl.value = '근무중';
    if (bankEl) bankEl.value = '';
    if (holderEl) {
      holderEl.value = nameEl?.value || '';
      holderEl.dataset.auto = '1';
    }
    if (accountEl) accountEl.value = '';
    if (memoEl) {
      memoEl.value = state.bulkCreateSource === 'crawl'
        ? '크롤링 지역등록에서 등록'
        : '지역 일괄등록에서 등록';
    }
    if (platformBaeminEl) platformBaeminEl.checked = platform === 'baemin';
    if (platformCoupangEl) platformCoupangEl.checked = platform === 'coupang';
    if (regionBaeminEl) regionBaeminEl.value = platform === 'baemin' ? (regionLabel || '') : '';
    if (regionCoupangEl) regionCoupangEl.value = platform === 'coupang' ? (regionLabel || '') : '';
    if (hintEl) {
      hintEl.textContent = platform === 'baemin'
        ? '배민 ID는 채워 둡니다. 이름·연락처를 입력하면 기사등록프로그램에 등록되고 이 지역에 배정됩니다.'
        : '쿠팡은 이름·연락처로 로그인 ID가 만들어집니다.';
    }
  }

  function openBulkCreateModal(index) {
    const row = state.bulkRows[index];
    if (!row) return;
    const platform = bulkCreatePlatform();
    state.bulkCreateIndex = index;
    state.bulkCreateSource = 'bulk';
    const region = platform === 'coupang'
      ? matchCoupangRegion(row.regionInput)
      : matchBaeminRegion(row.regionInput);
    prefillBulkCreateForm({
      platform,
      idValue: row.idValue,
      regionLabel: region?.label || '',
      recordHtml: `
        <div><dt>플랫폼</dt><dd>${platform === 'coupang' ? '쿠팡' : '배민'}</dd></div>
        <div><dt>엑셀 ID</dt><dd>${escapeHtml(row.idValue || '-')}</dd></div>
        <div><dt>지역 입력</dt><dd>${escapeHtml(row.regionInput || '-')}</dd></div>
        <div><dt>지역 매칭</dt><dd>${escapeHtml(region ? (platform === 'baemin' ? `${region.label} (${region.partnerId})` : region.label) : '미매칭')}</dd></div>
      `
    });
    const modal = $('#driverRegionBulkCreateModal');
    if (modal) modal.hidden = false;
    $('#driverRegionBulkCreateName')?.focus();
  }

  function openBulkCreateFromCrawl(row) {
    const region = selectedRegion();
    if (!region) {
      showToast('지역을 먼저 선택하세요.');
      return;
    }
    const platform = region.platform === 'coupang' ? 'coupang' : 'baemin';
    state.bulkCreateIndex = -1;
    state.bulkCreateSource = 'crawl';
    const idValue = platform === 'coupang'
      ? (row.coupangId || row.matchKey || '')
      : (row.baeminId || '');
    prefillBulkCreateForm({
      platform,
      idValue,
      regionLabel: region.label,
      crawlName: row.crawlName || '',
      recordHtml: platform === 'coupang'
        ? `
        <div><dt>플랫폼</dt><dd>쿠팡</dd></div>
        <div><dt>크롤 매칭키</dt><dd>${escapeHtml(row.matchKey || row.coupangId || '-')}</dd></div>
        <div><dt>크롤 이름</dt><dd>${escapeHtml(row.crawlName || '-')}</dd></div>
        <div><dt>등록 지역</dt><dd>${escapeHtml(region.label || '')}</dd></div>
      `
        : `
        <div><dt>플랫폼</dt><dd>배민</dd></div>
        <div><dt>크롤 배민ID</dt><dd>${escapeHtml(row.baeminId || '-')}</dd></div>
        <div><dt>크롤 이름</dt><dd>${escapeHtml(row.crawlName || '-')}</dd></div>
        <div><dt>등록 지역</dt><dd>${escapeHtml(`${region.label} (${region.partnerId})`)}</dd></div>
      `
    });
    const modal = $('#driverRegionBulkCreateModal');
    if (modal) modal.hidden = false;
    const nameEl = $('#driverRegionBulkCreateName');
    if (nameEl?.value) $('#driverRegionBulkCreatePhone')?.focus();
    else nameEl?.focus();
  }

  function regionForBaeminAssign(partnerId, label = '') {
    const pid = String(partnerId || '').trim();
    const name = String(label || '').trim();
    const byId = state.baeminRegions.find(item => item.partnerId === pid || item.key === pid);
    if (byId) return byId;
    const byLabel = name
      ? state.baeminRegions.find(item => item.label === name)
      : null;
    if (byLabel) return byLabel;
    return {
      key: pid || name,
      partnerId: pid,
      label: name || pid,
      platform: 'baemin'
    };
  }

  function regionForCluster(clusterKey, vendorId = '', vendorName = '') {
    const key = String(clusterKey || '').trim();
    const vid = String(vendorId || '').trim();
    if (vid) {
      const byId = state.coupangRegions.find(item => item.vendorId === vid || item.key === vid);
      if (byId) return byId;
    }
    if (key && CoupangRegion.pickCoupangCatalogRegion) {
      const picked = CoupangRegion.pickCoupangCatalogRegion(state.coupangRegions, key)
        || CoupangRegion.pickCoupangCatalogRegion(state.coupangRegions, vendorName);
      if (picked) return picked;
    }
    if (key) {
      const hits = state.coupangRegions.filter(item => item.label === key || item.key === key);
      const zHit = hits.find(item => /\(Z\)/i.test(`${item.label || ''} ${item.vendorName || ''}`));
      if (zHit || hits[0]) return zHit || hits[0];
    }
    if (Array.isArray(state.coupangOperatingVendorIds)) return null;
    const label = key || displayCoupangRegion(vendorName) || vid;
    return {
      key: vid || label,
      label,
      vendorId: vid,
      vendorName: String(vendorName || label).trim(),
      platform: 'coupang'
    };
  }

  function syncRegionPlatformControls() {
    const clusterBtn = $('#driverRegionClusterAssignBtn');
    if (!clusterBtn) return;
    clusterBtn.hidden = false;
    if (state.regionPlatform === 'coupang') {
      clusterBtn.textContent = '클러스터 크롤 배정';
      clusterBtn.title = '오늘 rider_daily 크롤의 vendor(클러스터)별로 ERP 기사를 일괄 배정';
    } else {
      clusterBtn.textContent = '배달현황 크롤 배정';
      clusterBtn.title = '오늘 배민 배달현황 크롤의 DP(지역)별로 ERP 기사를 일괄 배정';
    }
  }

  function closeClusterAssignModal() {
    const modal = $('#driverRegionClusterAssignModal');
    if (modal) modal.hidden = true;
    state.clusterAssign = { assignments: [], summary: {}, today: '', busy: false };
  }

  function clusterAssignStatusLabel(status, row) {
    if (status === 'already') return '이미 등록';
    if (status === 'assignable') {
      return row?.currentRegion
        ? `${row.currentRegion} → ${row.targetRegion || ''}`
        : `→ ${row?.targetRegion || ''}`;
    }
    return status || '-';
  }

  function renderClusterAssignRows() {
    const body = $('#driverRegionClusterAssignRows');
    const summaryEl = $('#driverRegionClusterAssignSummary');
    const footnote = $('#driverRegionClusterAssignFootnote');
    const applyBtn = $('#driverRegionClusterAssignApplyBtn');
    const checkAll = $('#driverRegionClusterAssignCheckAll');
    const assignments = state.clusterAssign.assignments || [];
    const s = state.clusterAssign.summary || {};

    if (summaryEl) {
      const datePart = state.clusterAssign.dateNote || state.clusterAssign.collectDate
        ? `<strong>${escapeHtml(state.clusterAssign.dateNote || state.clusterAssign.collectDate)}</strong> · `
        : '';
      summaryEl.innerHTML = `${datePart}${[
        `크롤 <strong>${s.crawlTotal || 0}</strong>행`,
        `클러스터 <strong>${s.clusterCount || 0}</strong>`,
        `매칭 <strong>${s.matchedDrivers || 0}</strong>`,
        `반영가능 <strong>${s.assignable || 0}</strong>`,
        `이미등록 <strong>${s.already || 0}</strong>`,
        `미등록 <strong>${s.unregistered || 0}</strong>`,
        s.noVendor ? `지역없음 <strong>${s.noVendor}</strong>` : ''
      ].filter(Boolean).join(' · ')}`;
    }
    if (footnote) {
      const parts = [];
      if (state.clusterAssign.dateNote) parts.push(state.clusterAssign.dateNote);
      if (s.noVendor) {
        parts.push(state.regionPlatform === 'baemin'
          ? `DP/지역명 없는 크롤 ${s.noVendor}건은 자동 배정에서 제외됩니다.`
          : `vendor 정보 없는 크롤 ${s.noVendor}건은 자동 배정에서 제외됩니다.`);
      }
      if (s.unregistered) parts.push(`ERP 미등록 ${s.unregistered}건 — 개별 지역의 「크롤링으로 지역등록」에서 간이등록하세요.`);
      footnote.textContent = parts.join(' ');
    }
    if (!body) return;

    const rows = [...assignments].sort((a, b) => {
      const clusterCmp = String(a.cluster || '').localeCompare(String(b.cluster || ''), 'ko');
      if (clusterCmp) return clusterCmp;
      const order = { assignable: 0, already: 1 };
      const d = (order[a.status] ?? 9) - (order[b.status] ?? 9);
      if (d) return d;
      return String(a.driverName || '').localeCompare(String(b.driverName || ''), 'ko');
    });

    if (!rows.length) {
      const isBaemin = state.regionPlatform === 'baemin';
      const emptyMsg = (s.crawlTotal || 0) > 0
        ? (isBaemin
          ? '크롤 기사는 있으나 ERP 매칭·배정 가능 건이 없습니다. 기사등록·배민ID를 확인하세요.'
          : '크롤 기사는 있으나 ERP 매칭·배정 가능 건이 없습니다. 기사등록·쿠팡ID(이름+전화4자리)를 확인하세요.')
        : (state.clusterAssign.dateNote
          ? `${state.clusterAssign.dateNote} — 해당일 ${isBaemin ? '배달현황' : 'rider_daily'} 가 없습니다. 수집 후 다시 시도하세요.`
          : (isBaemin
            ? '배정할 기사가 없습니다. 배민 배달현황 수집 후 다시 시도하세요.'
            : '배정할 기사가 없습니다. 쿠팡 rider_daily 수집 후 다시 시도하세요.'));
      body.innerHTML = `<tr><td colspan="7" class="empty">${escapeHtml(emptyMsg)}</td></tr>`;
      if (applyBtn) applyBtn.disabled = true;
      if (checkAll) {
        checkAll.checked = false;
        checkAll.disabled = true;
      }
      return;
    }

    body.innerHTML = rows.map((row, index) => {
      const checked = row.status === 'assignable' ? ' checked' : '';
      const disabled = row.status !== 'assignable' ? ' disabled' : '';
      const statusClass = `driver-region-crawl-status--${row.status}`;
      return `<tr>
        <td><input type="checkbox" data-cluster-assign-check="${index}"${checked}${disabled}></td>
        <td><strong>${escapeHtml(row.cluster || '-')}</strong></td>
        <td>${escapeHtml(row.crawlName || '-')}</td>
        <td>${escapeHtml(row.driverName || '-')}</td>
        <td>${escapeHtml(row.currentRegion || '미배정')}</td>
        <td>${formatNumber(row.completeCount || 0)}</td>
        <td class="${statusClass}">${escapeHtml(clusterAssignStatusLabel(row.status, row))}</td>
      </tr>`;
    }).join('');

    state.clusterAssign.renderRows = rows;
    const selectable = rows.filter(r => r.status === 'assignable').length;
    if (applyBtn) applyBtn.disabled = selectable === 0;
    if (checkAll) {
      checkAll.checked = selectable > 0;
      checkAll.disabled = selectable === 0;
    }
  }

  async function openClusterAssignModal() {
    const platform = state.regionPlatform === 'coupang' ? 'coupang' : 'baemin';
    const modal = $('#driverRegionClusterAssignModal');
    if (!modal) return;
    const title = $('#driverRegionClusterAssignTitle');
    const help = modal.querySelector('.form-help');
    const clusterTh = $('#driverRegionClusterAssignClusterCol');
    if (title) {
      title.textContent = platform === 'coupang' ? '클러스터 크롤 배정' : '배달현황 크롤 배정';
    }
    if (help) {
      help.textContent = platform === 'coupang'
        ? '오늘 rider_daily 크롤에 붙은 vendor(지역명) 기준으로 4글자 클러스터별 ERP 기사를 자동 배정합니다. 지역별 따로 수집하지 않아도, 크롤 행의 vendorName/vendorId 로 클러스터를 나눕니다.'
        : '오늘 배달현황 크롤을 등록 지역(DP)별로 묶어 ERP 기사에 한 번에 배정합니다. 이미 그 지역인 기사는 제외됩니다.';
    }
    if (clusterTh) clusterTh.textContent = platform === 'coupang' ? '클러스터' : '지역';
    modal.hidden = false;
    const body = $('#driverRegionClusterAssignRows');
    if (body) body.innerHTML = '<tr><td colspan="7" class="empty">불러오는 중…</td></tr>';
    const applyBtn = $('#driverRegionClusterAssignApplyBtn');
    if (applyBtn) applyBtn.disabled = true;
    state.clusterAssign.busy = true;
    try {
      const token = await window.BremStorage?.resolveAdminAccessToken?.();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const url = platform === 'coupang'
        ? '/api/admin/rider-dashboard/coupang-cluster-crawl-assign'
        : '/api/admin/rider-dashboard/baemin-region-crawl-assign';
      const res = await fetch(url, {
        headers,
        credentials: 'same-origin'
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || '크롤 배정 미리보기를 불러오지 못했습니다.');
      state.clusterAssign = {
        assignments: payload.assignments || [],
        summary: payload.summary || {},
        today: payload.today || payload.collectDate || '',
        collectDate: payload.collectDate || payload.today || '',
        dateNote: payload.dateNote || '',
        unregistered: payload.unregistered || [],
        noVendorRows: payload.noVendorRows || [],
        busy: false
      };
      renderClusterAssignRows();
    } catch (error) {
      state.clusterAssign.busy = false;
      if (body) {
        body.innerHTML = `<tr><td colspan="7" class="empty">${escapeHtml(error.message || '불러오기 실패')}</td></tr>`;
      }
      showToast(error.message || '크롤 배정 미리보기를 불러오지 못했습니다.');
    }
  }

  async function applyClusterAssignSelection() {
    const platform = state.regionPlatform === 'coupang' ? 'coupang' : 'baemin';
    const renderRows = state.clusterAssign.renderRows || state.clusterAssign.assignments || [];
    const checks = [...document.querySelectorAll('[data-cluster-assign-check]:checked')];
    const targets = checks
      .map(el => renderRows[Number(el.dataset.clusterAssignCheck)])
      .filter(row => row && row.status === 'assignable' && row.driverId);
    if (!targets.length) {
      showToast('반영할 기사를 선택하세요.');
      return;
    }
    const applyBtn = $('#driverRegionClusterAssignApplyBtn');
    if (applyBtn) applyBtn.disabled = true;
    let saved = 0;
    let failed = 0;
    try {
      for (const row of targets) {
        const region = platform === 'coupang'
          ? regionForCluster(row.cluster, row.vendorId, row.vendorName)
          : regionForBaeminAssign(row.partnerId || row.vendorId, row.cluster || row.targetRegion);
        if (!region) {
          failed += 1;
          continue;
        }
        try {
          await assignDriverToRegion(row.driverId, region, platform);
          saved += 1;
        } catch (error) {
          console.warn('[BREM] cluster assign failed:', row.driverId, error);
          failed += 1;
        }
      }
      showToast(failed
        ? `${saved}명 반영 · ${failed}명 실패`
        : `${saved}명을 ${platform === 'coupang' ? '클러스터' : '배달현황'} 크롤 기준으로 배정했습니다.`);
      closeClusterAssignModal();
      if (platform === 'coupang') await fetchCoupangRegions();
      else await fetchBaeminRegions();
      renderRegionCatalog();
      renderRegionDetail();
    } catch (error) {
      showToast(error.message || '크롤 배정 반영에 실패했습니다.');
      if (applyBtn) applyBtn.disabled = false;
    }
  }

  function crawlStatusLabel(status) {
    if (status === 'already') return '이미 등록';
    if (status === 'assignable') return '반영 가능';
    if (status === 'unregistered') return '미등록';
    return status || '-';
  }

  function rematchUnregisteredCrawlRows(rows, platform) {
    const list = Array.isArray(rows) ? rows : [];
    const drivers = window.BremStorage?.drivers?.getAll?.() || [];
    if (!list.length || !drivers.length) return list;
    const matchKey = window.BremDriverUtils?.baeminIdMatchKey
      || (value => String(value || '').trim().toLowerCase());
    const makeLogin = window.BremDriverUtils?.makeDriverLoginId;
    const byBaemin = new Map();
    const byLogin = new Map();
    const byName = new Map();
    drivers.forEach(driver => {
      if (window.BremDriverUtils?.isRiderAppAccessBlocked?.(driver)) return;
      const idKey = matchKey(driver.baeminId || driver.raw_data?.baeminId);
      if (idKey && !byBaemin.has(idKey)) byBaemin.set(idKey, driver);
      const login = matchKey(makeLogin?.(driver) || '');
      if (login && !byLogin.has(login)) byLogin.set(login, driver);
      const nameKey = String(driver.name || '').replace(/\s+/g, '').toLowerCase();
      if (!nameKey) return;
      if (byName.has(nameKey)) byName.set(nameKey, null);
      else byName.set(nameKey, driver);
    });
    const region = selectedRegion();
    list.forEach(row => {
      if (row.driverId) return;
      const idKey = matchKey(row.baeminId || row.coupangId || row.matchKey);
      let driver = (idKey && byBaemin.get(idKey)) || (idKey && byLogin.get(idKey)) || null;
      let matchBy = '';
      if (driver) matchBy = byBaemin.get(idKey) ? 'baeminId' : 'loginId';
      if (!driver) {
        const nameKey = String(row.crawlName || '').replace(/\s+/g, '').toLowerCase();
        driver = (nameKey && byName.get(nameKey)) || null;
        if (!driver && nameKey.length >= 4) driver = byName.get(nameKey.slice(0, -1)) || null;
        if (driver) matchBy = 'name';
      }
      if (!driver) return;
      const currentRegion = platform === 'coupang'
        ? String(driver.regionCoupang || driver.raw_data?.regionCoupang || '').trim()
        : String(driver.regionBaemin || driver.raw_data?.regionBaemin || '').trim();
      const already = Boolean(region && (
        platform === 'coupang'
          ? riderMatchesCoupangRegion(currentRegion, region, state.coupangRegions)
          : (
            currentRegion === region.label
            || currentRegion === region.partnerId
            || currentRegion === region.vendorId
            || (region.partnerId && currentRegion.includes(region.partnerId))
          )
      ));
      row.driverId = driver.id;
      row.driverName = driver.name || '';
      row.erpBaeminId = driver.baeminId || driver.raw_data?.baeminId || '';
      row.currentRegion = currentRegion;
      row.matchBy = matchBy;
      row.status = already ? 'already' : 'assignable';
    });
    return list;
  }

  function recountCrawlMatchSummary(rows) {
    const list = Array.isArray(rows) ? rows : [];
    return {
      total: list.length,
      already: list.filter(row => row.status === 'already').length,
      assignable: list.filter(row => row.status === 'assignable').length,
      unregistered: list.filter(row => row.status === 'unregistered').length
    };
  }

  function closeCrawlSearchPanel() {
    state.crawlMatch.searchIndex = -1;
    const panel = $('#driverRegionCrawlSearchPanel');
    if (panel) panel.hidden = true;
    const input = $('#driverRegionCrawlSearchInput');
    if (input) input.value = '';
    const rows = $('#driverRegionCrawlSearchRows');
    if (rows) rows.innerHTML = '<tr><td colspan="4" class="empty">이름이나 배민ID를 입력하세요.</td></tr>';
  }

  function closeCrawlMatchModal() {
    closeCrawlSearchPanel();
    const modal = $('#driverRegionCrawlMatchModal');
    if (modal) modal.hidden = true;
    state.crawlMatch = { rows: [], partnerId: '', label: '', busy: false, searchIndex: -1 };
  }

  function searchErpDrivers(query) {
    const q = String(query || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!q) return [];
    const list = window.BremStorage?.drivers?.getAll?.() || [];
    const matchKey = window.BremDriverUtils?.baeminIdMatchKey
      || window.BremWeeklySettlement?.baeminIdMatchKey;
    const qKey = matchKey ? matchKey(q) : q;
    const hits = [];
    list.forEach(driver => {
      const name = String(driver.name || '').replace(/\s+/g, '').toLowerCase();
      const baeminId = String(driver.baeminId || driver.raw_data?.baeminId || '').toLowerCase();
      const phone = String(driver.phone || '').replace(/\D/g, '');
      const idKey = matchKey ? matchKey(driver.baeminId || driver.raw_data?.baeminId) : baeminId;
      if (
        (name && name.includes(q))
        || (baeminId && baeminId.includes(q))
        || (qKey && idKey && idKey === qKey)
        || (phone && phone.includes(q.replace(/\D/g, '')))
      ) {
        hits.push(driver);
      }
    });
    return hits.slice(0, 20);
  }

  function renderCrawlSearchHits(query) {
    const body = $('#driverRegionCrawlSearchRows');
    if (!body) return;
    const hits = searchErpDrivers(query);
    if (!String(query || '').trim()) {
      body.innerHTML = '<tr><td colspan="4" class="empty">이름이나 배민ID를 입력하세요.</td></tr>';
      return;
    }
    if (!hits.length) {
      body.innerHTML = '<tr><td colspan="4" class="empty">검색 결과가 없습니다. 기사관리에서 등록 여부를 확인하세요.</td></tr>';
      return;
    }
    body.innerHTML = hits.map(driver => `
      <tr>
        <td><strong>${escapeHtml(driver.name || '-')}</strong></td>
        <td>${escapeHtml(driver.baeminId || driver.raw_data?.baeminId || '-')}</td>
        <td>${escapeHtml(driver.regionBaemin || driver.raw_data?.regionBaemin || '미배정')}</td>
        <td><button type="button" class="small-btn primary-btn" data-crawl-search-pick="${escapeHtml(driver.id)}">이 기사로 연결</button></td>
      </tr>
    `).join('');
  }

  async function openCrawlSearchPanel(index) {
    const row = state.crawlMatch.rows[index];
    if (!row) return;
    state.crawlMatch.searchIndex = index;
    const panel = $('#driverRegionCrawlSearchPanel');
    const hint = $('#driverRegionCrawlSearchHint');
    const input = $('#driverRegionCrawlSearchInput');
    if (hint) {
      hint.innerHTML = `크롤 <strong>${escapeHtml(row.crawlName || '-')}</strong> · ${escapeHtml(row.baeminId || row.coupangId || '-')} 을(를) ERP 기사와 연결합니다.`;
    }
    if (panel) panel.hidden = false;
    if (typeof window.BremStorage?.awaitDriversFullyLoaded === 'function') {
      try { await window.BremStorage.awaitDriversFullyLoaded(); } catch (_) { /* ignore */ }
    }
    if (input) {
      input.value = row.crawlName && row.crawlName !== '-' ? row.crawlName : '';
      renderCrawlSearchHits(input.value);
      input.focus();
      input.select();
    }
    panel?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function applyCrawlSearchPick(driverId) {
    const index = state.crawlMatch.searchIndex;
    const row = state.crawlMatch.rows[index];
    const driver = window.BremStorage?.drivers?.getById?.(driverId);
    if (!row || !driver) {
      showToast('연결할 기사를 찾지 못했습니다.');
      return;
    }
    const region = selectedRegion();
    const currentRegion = String(driver.regionBaemin || driver.raw_data?.regionBaemin || '').trim();
    const already = region && (
      currentRegion === region.label
      || currentRegion === region.partnerId
      || (region.partnerId && currentRegion.includes(region.partnerId))
    );
    row.driverId = driver.id;
    row.driverName = driver.name || '';
    row.erpBaeminId = driver.baeminId || driver.raw_data?.baeminId || '';
    row.currentRegion = currentRegion;
    row.matchBy = 'search';
    row.status = already ? 'already' : 'assignable';
    closeCrawlSearchPanel();
    renderCrawlMatchRows();
    showToast(already
      ? `«${driver.name}» 은(는) 이미 이 지역입니다.`
      : `«${driver.name}» 과(와) 연결했습니다. 선택 반영으로 지역을 넣으세요.`);
  }

  function renderCrawlMatchRows() {
    const body = $('#driverRegionCrawlMatchRows');
    const summary = $('#driverRegionCrawlMatchSummary');
    const applyBtn = $('#driverRegionCrawlMatchApplyBtn');
    const checkAll = $('#driverRegionCrawlMatchCheckAll');
    const rows = state.crawlMatch.rows || [];
    const s = state.crawlMatch.summary || {};
    if (summary) {
      const snap = state.crawlMatch.snapshotDate
        ? ` · 스냅샷 ${state.crawlMatch.snapshotDate}`
        : '';
      summary.innerHTML = `총 <strong>${s.total || 0}</strong> · 이미등록 <strong>${s.already || 0}</strong> · 반영가능 <strong>${s.assignable || 0}</strong> · 미등록 <strong>${s.unregistered || 0}</strong>${snap}`;
    }
    if (!body) return;
    if (!rows.length) {
      const platform = selectedRegion()?.platform === 'coupang' ? 'coupang' : 'baemin';
      const emptyHint = platform === 'coupang'
        ? '크롤링된 기사가 없습니다. 쿠팡현황 수집(rider_daily) 후 다시 시도하세요.'
        : '크롤링된 기사가 없습니다. 배민현황 수집 후 다시 시도하세요.';
      body.innerHTML = `<tr><td colspan="7" class="empty">${emptyHint}</td></tr>`;
      if (applyBtn) applyBtn.disabled = true;
      if (checkAll) {
        checkAll.checked = false;
        checkAll.disabled = true;
      }
      return;
    }
    const region = selectedRegion();
    body.innerHTML = rows.map((row, index) => {
      const checked = row.status === 'assignable' ? ' checked' : '';
      const disabled = row.status !== 'assignable' ? ' disabled' : '';
      const statusClass = `driver-region-crawl-status--${row.status}`;
      let statusText = crawlStatusLabel(row.status);
      if (row.status === 'assignable' && row.currentRegion) {
        statusText = `${row.currentRegion} → ${region?.label || row.targetRegion || ''}`;
      } else if (row.status === 'assignable' && row.matchBy === 'name') {
        statusText = '반영 가능 · 이름 매칭';
      } else if (row.status === 'assignable' && row.matchBy === 'search') {
        statusText = '반영 가능 · 검색 연결';
      }
      const erpLabel = row.driverName
        ? (row.matchBy === 'name' && row.erpBaeminId && row.baeminId && row.erpBaeminId !== row.baeminId
          ? `${row.driverName} (ERP ${row.erpBaeminId})`
          : row.driverName)
        : '-';
      const action = row.status === 'unregistered'
        ? `<button type="button" class="small-btn" data-crawl-search-match="${index}">검색 매칭</button>
           <button type="button" class="small-btn primary-btn" data-crawl-quick-create="${index}">간이등록</button>`
        : (row.status === 'assignable'
          ? `<button type="button" class="small-btn" data-crawl-search-match="${index}">다시 검색</button>`
          : '—');
      return `<tr>
        <td><input type="checkbox" data-crawl-check="${index}"${checked}${disabled}></td>
        <td>${escapeHtml(row.crawlName || '-')}</td>
        <td>${escapeHtml(row.baeminId || row.coupangId || row.matchKey || '-')}</td>
        <td>${escapeHtml(erpLabel)}</td>
        <td>${escapeHtml(row.currentRegion || (row.status === 'unregistered' ? '-' : '미배정'))}</td>
        <td class="${statusClass}">${escapeHtml(statusText)}</td>
        <td>${action}</td>
      </tr>`;
    }).join('');
    const selectable = rows.filter(r => r.status === 'assignable').length;
    if (applyBtn) applyBtn.disabled = selectable === 0;
    if (checkAll) {
      checkAll.checked = selectable > 0;
      checkAll.disabled = selectable === 0;
    }
  }

  async function openCrawlMatchModal() {
    const region = selectedRegion();
    if (!region) {
      showToast('지역을 먼저 선택하세요.');
      return;
    }
    const platform = region.platform === 'coupang' ? 'coupang' : 'baemin';
    const modal = $('#driverRegionCrawlMatchModal');
    if (!modal) return;
    const title = $('#driverRegionCrawlMatchTitle');
    const help = modal.querySelector('.form-help');
    const idHeader = modal.querySelector('.driver-region-crawl-match-table-wrap thead th:nth-child(3)');
    if (title) title.textContent = '크롤링으로 지역등록';
    if (help) {
      help.textContent = platform === 'coupang'
        ? '오늘 쿠팡 라이더일일(rider_daily) 크롤의 매칭키·쿠팡ID로 ERP 기사를 매칭합니다. 반영 가능 건을 선택한 뒤 「선택 반영」하세요. 미등록은 간이등록으로 추가할 수 있습니다.'
        : '오늘 배달현황 크롤의 배민ID·ERP로그인ID·이름으로 등록 기사를 매칭합니다. 크롤 이름 끝 한 글자(박우진일→박우진)도 맞춥니다. 반영 가능 건을 선택한 뒤 「선택 반영」하세요. 그래도 미등록이면 검색 매칭이나 간이등록을 쓰세요.';
    }
    if (idHeader) idHeader.textContent = platform === 'coupang' ? '쿠팡ID/키' : '배민ID';
    modal.hidden = false;
    const body = $('#driverRegionCrawlMatchRows');
    if (body) body.innerHTML = '<tr><td colspan="7" class="empty">불러오는 중…</td></tr>';
    const applyBtn = $('#driverRegionCrawlMatchApplyBtn');
    if (applyBtn) applyBtn.disabled = true;
    state.crawlMatch.busy = true;
    try {
      const token = await window.BremStorage?.resolveAdminAccessToken?.();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const params = new URLSearchParams({
        platform: region.platform,
        regionKey: region.key,
        label: region.label || ''
      });
      if (platform === 'baemin') {
        params.set('partnerId', region.partnerId || region.key);
      } else {
        params.set('vendorId', region.vendorId || '');
      }
      const res = await fetch(`/api/admin/rider-dashboard/region-crawl-match?${params}`, {
        headers,
        credentials: 'same-origin'
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || '크롤링 매칭을 불러오지 못했습니다.');
      if (typeof window.BremStorage?.awaitDriversFullyLoaded === 'function') {
        try { await window.BremStorage.awaitDriversFullyLoaded(); } catch (_) { /* ignore */ }
      }
      const rows = rematchUnregisteredCrawlRows(payload.rows || [], platform);
      state.crawlMatch = {
        rows,
        summary: recountCrawlMatchSummary(rows),
        partnerId: payload.partnerId || region.partnerId || '',
        vendorId: payload.vendorId || region.vendorId || '',
        label: payload.label || region.label,
        snapshotDate: payload.snapshotDate || '',
        busy: false
      };
      renderCrawlMatchRows();
    } catch (error) {
      state.crawlMatch.busy = false;
      if (body) {
        body.innerHTML = `<tr><td colspan="7" class="empty">${escapeHtml(error.message || '불러오기 실패')}</td></tr>`;
      }
      showToast(error.message || '크롤링 매칭을 불러오지 못했습니다.');
    }
  }

  async function applyCrawlMatchSelection() {
    const region = selectedRegion();
    if (!region) return;
    const checks = [...document.querySelectorAll('[data-crawl-check]:checked')];
    const targets = checks
      .map(el => state.crawlMatch.rows[Number(el.dataset.crawlCheck)])
      .filter(row => row && row.status === 'assignable' && row.driverId);
    if (!targets.length) {
      showToast('반영할 기사를 선택하세요.');
      return;
    }
    const applyBtn = $('#driverRegionCrawlMatchApplyBtn');
    if (applyBtn) applyBtn.disabled = true;
    let saved = 0;
    try {
      for (const row of targets) {
        await assignDriverToRegion(row.driverId, region);
        saved += 1;
      }
      showToast(`${saved}명을 «${region.label}»에 등록했습니다.`);
      closeCrawlMatchModal();
      renderRegionCatalog();
      renderRegionDetail();
    } catch (error) {
      showToast(error.message || '지역 반영에 실패했습니다.');
      if (applyBtn) applyBtn.disabled = false;
    }
  }

  async function submitBulkCreate(event) {
    event?.preventDefault();
    if (state.bulkCreateBusy) return;
    const fromCrawl = state.bulkCreateSource === 'crawl';
    const index = state.bulkCreateIndex;
    const row = fromCrawl ? null : state.bulkRows[index];
    if (!fromCrawl && !row) {
      closeBulkCreateModal();
      return;
    }

    const platform = fromCrawl ? 'baemin' : bulkCreatePlatform();
    const name = String($('#driverRegionBulkCreateName')?.value || '').trim();
    const phone = String($('#driverRegionBulkCreatePhone')?.value || '').trim();
    const baeminId = String($('#driverRegionBulkCreateBaeminId')?.value || '').trim();
    const joinDate = String($('#driverRegionBulkCreateJoinDate')?.value || '').slice(0, 10);
    const platformCoupang = Boolean($('#driverRegionBulkCreatePlatformCoupang')?.checked);
    const platformBaemin = Boolean($('#driverRegionBulkCreatePlatformBaemin')?.checked);
    const regionBaemin = String($('#driverRegionBulkCreateRegionBaemin')?.value || '').trim();
    const regionCoupang = String($('#driverRegionBulkCreateRegionCoupang')?.value || '').trim();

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
            window.open(`rider-manage.html?edit=${encodeURIComponent(driver.id)}`, '_blank', 'noopener');
            resolve({ action: 'edit', driver });
          },
          onCreateAnyway() { resolve({ action: 'create' }); },
          onCancel() { resolve({ action: 'cancel' }); }
        });
      });
      const action = decided?.action || decided;
      if (action === 'edit' && fromCrawl) {
        const driver = decided.driver;
        const region = selectedRegion();
        if (region && driver?.id) {
          try {
            const existingBaemin = String(driver.baeminId || '').trim();
            const matchKey = window.BremDriverUtils?.baeminIdMatchKey;
            const sameBaemin = existingBaemin && baeminId && matchKey
              ? matchKey(existingBaemin) === matchKey(baeminId)
              : (existingBaemin && baeminId && existingBaemin === baeminId);
            const patch = {};
            if (baeminId && !existingBaemin) {
              patch.baeminId = baeminId;
              patch.platformBaemin = true;
            } else if (baeminId && existingBaemin && !sameBaemin) {
              showToast(`기존 «${driver.name}»에 다른 배민ID(${existingBaemin})가 있습니다. 수정 화면에서 확인하세요.`);
              return;
            }
            if (platformBaemin && !driver.platformBaemin) patch.platformBaemin = true;
            if (Object.keys(patch).length) {
              await window.BremStorage.drivers.update(driver.id, patch);
            }
            await assignDriverToRegion(driver.id, region);
            showToast(`기존 «${driver.name}»을 이 지역에 반영했습니다. 수정 화면을 확인하세요.`);
            closeBulkCreateModal();
            void openCrawlMatchModal();
            renderRegionCatalog();
            renderRegionDetail();
          } catch (error) {
            showToast(error.message || '지역 반영에 실패했습니다.');
          }
        }
        return;
      }
      if (action === 'edit') {
        if (row) {
          row.idValue = platform === 'baemin'
            ? (decided.driver?.baeminId || baeminId || row.idValue)
            : (makeDriverLoginId(decided.driver) || row.idValue);
          recheckBulkRow(row, platform);
          renderBulkPreview();
        }
        closeBulkCreateModal();
        return;
      }
      if (action !== 'create') return;
    }

    state.bulkCreateBusy = true;
    const btn = $('#driverRegionBulkCreateBtn');
    if (btn) btn.disabled = true;
    try {
      const created = await window.BremStorage.drivers.create({
        name,
        phone,
        baeminId,
        platformCoupang,
        platformBaemin,
        regionBaemin,
        regionCoupang,
        bankName: String($('#driverRegionBulkCreateBankName')?.value || '').trim(),
        accountNumber: String($('#driverRegionBulkCreateAccountNumber')?.value || '').trim(),
        accountHolder: String($('#driverRegionBulkCreateAccountHolder')?.value || '').trim() || name,
        joinDate,
        status: String($('#driverRegionBulkCreateStatus')?.value || '근무중'),
        memo: String($('#driverRegionBulkCreateMemo')?.value || '').trim()
      });
      if (!created?.id) throw new Error('기사 등록 결과를 확인할 수 없습니다.');

      if (fromCrawl) {
        const region = selectedRegion();
        if (region) await assignDriverToRegion(created.id, region);
        closeBulkCreateModal();
        showToast(`${created.name} 기사를 등록하고 «${region?.label || ''}»에 반영했습니다.`);
        void openCrawlMatchModal();
        renderRegionCatalog();
        renderRegionDetail();
        return;
      }

      if (platform === 'baemin' && created.baeminId) {
        row.idValue = created.baeminId;
      } else {
        row.idValue = makeDriverLoginId(created) || row.idValue;
      }
      recheckBulkRow(row, platform);

      if (row.status === 'ok' && row.driverId) {
        const region = platform === 'coupang'
          ? state.coupangRegions.find(item => item.key === row.regionKey)
          : state.baeminRegions.find(item => item.key === row.regionKey);
        if (region) await assignDriverToRegion(created.id, region);
      }

      renderBulkPreview();
      closeBulkCreateModal();
      showToast(
        row.status === 'ok'
          ? `${created.name} 기사를 등록하고 지역까지 반영했습니다.`
          : `${created.name} 기사를 등록했습니다. 지역 입력을 확인한 뒤 다시매칭하세요.`
      );
      if (row.status === 'ok') {
        renderRegionCatalog();
        renderRegionDetail();
      }
    } catch (error) {
      console.error('[BREM] region bulk create failed:', error);
      showToast(error.message || '기사 등록에 실패했습니다.');
    } finally {
      state.bulkCreateBusy = false;
      if (btn) btn.disabled = false;
    }
  }

  function bindEvents() {
    if (bindEvents.bound) return;
    bindEvents.bound = true;

    // 기사 목록이 백그라운드로 더 채워지면 인원 수를 맞춘다.
    // 표는 인원 변화(증가·감소)·최종 완료·표/사이드바 불일치 때 갱신.
    document.addEventListener('brem-drivers-sync-ready', event => {
      if (!isDriverManagementSectionActive()) return;
      if (state.tab === 'org') {
        renderOrg();
        return;
      }
      if (state.tab === 'org-list') {
        void refreshOrgList({ force: false });
        return;
      }
      if (state.tab === 'unassigned') {
        renderUnassignedList();
        return;
      }
      if (state.tab !== 'region') return;
      updateRegionCatalogCounts();
      const region = selectedRegion();
      if (!region) return;
      const n = driversInRegion(region).length;
      const complete = event.detail?.complete === true;
      const changed = n !== state.regionDetailDriverCount;
      const assignedShown = Number($('#driverRegionRows')?.dataset?.assignedCount);
      const mismatch = Number.isFinite(assignedShown)
        && assignedShown >= 0
        && assignedShown !== n
        && !String(state.regionListFilter || '').trim();
      const filterMeta = $('#driverRegionListFilterMeta');
      if (filterMeta && !String(state.regionListFilter || '').trim()) {
        filterMeta.textContent = n
          ? `배정 ${formatRegionHeadcount(n)}`
          : (driversLoadComplete() ? '' : '기사 목록 동기화 중…');
      }
      if (!changed && !complete && !mismatch) return;
      state.regionDetailDriverCount = n;
      scheduleRegionDetailSoftRefresh();
    });

    document.addEventListener('click', event => {
      const tabBtn = event.target.closest('[data-driver-mgmt-tab]');
      if (tabBtn) {
        setTab(tabBtn.dataset.driverMgmtTab);
        return;
      }

      const orgNode = event.target.closest('[data-org-node]');
      if (orgNode) {
        state.selectedNodeId = orgNode.dataset.orgNode;
        renderOrg();
        return;
      }

      const childBtn = event.target.closest('[data-org-select-child]');
      if (childBtn) {
        state.selectedNodeId = childBtn.dataset.orgSelectChild;
        renderOrg();
        return;
      }

      const regionBtn = event.target.closest('[data-region-select]');
      if (regionBtn) {
        state.selectedRegionKey = regionBtn.dataset.regionSelect;
        state.regionListFilter = '';
        renderRegionCatalog();
        renderRegionDetail();
        return;
      }

      const platformBtn = event.target.closest('[data-driver-region-platform]');
      if (platformBtn) {
        state.regionPlatform = platformBtn.dataset.driverRegionPlatform === 'coupang' ? 'coupang' : 'baemin';
        state.selectedRegionKey = '';
        syncRegionPlatformControls();
        $$('[data-driver-region-platform]').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.driverRegionPlatform === state.regionPlatform);
        });
        void refreshRegions();
        return;
      }

      const removeBtn = event.target.closest('[data-region-remove]');
      if (removeBtn) {
        void clearDriverRegion(removeBtn.dataset.regionRemove).then(() => {
          renderRegionCatalog();
          renderRegionDetail();
          showToast('지역 배정을 해제했습니다.');
        }).catch(error => showToast(error.message || '해제 실패'));
        return;
      }

      const leaderBtn = event.target.closest('[data-region-rider-leader]');
      if (leaderBtn) {
        const region = selectedRegion();
        const driverId = leaderBtn.dataset.regionRiderLeader;
        if (!region || !driverId) return;
        const prev = getDriverRegionMode(region.platform, region.key, driverId);
        const next = prev === 'leader' ? 'full' : 'leader';
        leaderBtn.disabled = true;
        void setDriverRegionMode(region, driverId, next)
          .then(() => {
            renderRegionDetail();
            showToast(next === 'leader'
              ? '팀장임명 — 미노출 포함 전원 집계·순위를 봅니다 (본인 순위 비노출)'
              : '팀장해제 — 올노출로 되돌렸습니다');
          })
          .catch(error => {
            showToast(error.message || '팀장 설정 저장 실패');
          })
          .finally(() => {
            leaderBtn.disabled = false;
          });
        return;
      }

      const branchBtn = event.target.closest('[data-region-rider-branch]');
      if (branchBtn) {
        const region = selectedRegion();
        const driverId = branchBtn.dataset.regionRiderBranch;
        if (!region || !driverId) return;
        const enabled = !isDriverBranchManager(region.platform, region.key, driverId);
        branchBtn.disabled = true;
        void setDriverBranchManager(region, driverId, enabled)
          .then(() => {
            renderRegionDetail();
            showToast(enabled
              ? `${region.label} ${region.platform === 'coupang' ? '쿠팡' : '배민'} 지사장으로 등록했습니다.`
              : '지사장 권한을 해제했습니다.');
          })
          .catch(error => showToast(error.message || '지사장 설정 저장 실패'))
          .finally(() => {
            branchBtn.disabled = false;
          });
        return;
      }

      const unassignBtn = event.target.closest('[data-org-unassign-id]');
      if (unassignBtn) {
        void unassignOrgMember(
          unassignBtn.dataset.orgUnassignNode,
          unassignBtn.dataset.orgUnassignKind,
          unassignBtn.dataset.orgUnassignId
        );
        return;
      }

      const recheckBtn = event.target.closest('[data-bulk-recheck]');
      if (recheckBtn) {
        const index = Number(recheckBtn.dataset.bulkRecheck);
        const row = state.bulkRows[index];
        if (!row) return;
        const idInput = document.querySelector(`[data-bulk-id="${index}"]`);
        const regionInput = document.querySelector(`[data-bulk-region="${index}"]`);
        row.idValue = idInput?.value?.trim() || row.idValue;
        row.regionInput = regionInput?.value?.trim() || row.regionInput;
        const platform = $('#driverRegionBulkPlatform')?.value === 'coupang' ? 'coupang' : 'baemin';
        recheckBulkRow(row, platform);
        renderBulkPreview();
        return;
      }

      const createBtn = event.target.closest('[data-bulk-quick-create]');
      if (createBtn) {
        const index = Number(createBtn.dataset.bulkQuickCreate);
        const row = state.bulkRows[index];
        if (!row) return;
        const idInput = document.querySelector(`[data-bulk-id="${index}"]`);
        const regionInput = document.querySelector(`[data-bulk-region="${index}"]`);
        row.idValue = idInput?.value?.trim() || row.idValue;
        row.regionInput = regionInput?.value?.trim() || row.regionInput;
        openBulkCreateModal(index);
        return;
      }

      if (event.target.closest('[data-close-region-bulk-create]')) {
        closeBulkCreateModal();
        return;
      }

      if (event.target.closest('[data-close-region-crawl-match]')) {
        closeCrawlMatchModal();
        return;
      }

      if (event.target.closest('[data-close-org-list-crew]')) {
        closeOrgListCrewModal();
        return;
      }

      const orgListCrewRow = event.target.closest('[data-org-list-crew]');
      if (orgListCrewRow) {
        void openOrgListCrewModal(orgListCrewRow.dataset.orgListCrew);
        return;
      }

      if (event.target?.closest('[data-close-region-cluster-assign]')) {
        closeClusterAssignModal();
        return;
      }

      const crawlQuick = event.target.closest('[data-crawl-quick-create]');
      if (crawlQuick) {
        const index = Number(crawlQuick.dataset.crawlQuickCreate);
        const row = state.crawlMatch.rows[index];
        if (row) openBulkCreateFromCrawl(row);
        return;
      }
      const crawlSearch = event.target.closest('[data-crawl-search-match]');
      if (crawlSearch) {
        void openCrawlSearchPanel(Number(crawlSearch.dataset.crawlSearchMatch));
        return;
      }
      const crawlPick = event.target.closest('[data-crawl-search-pick]');
      if (crawlPick) {
        applyCrawlSearchPick(crawlPick.dataset.crawlSearchPick);
        return;
      }
      if (event.target?.id === 'driverRegionCrawlSearchCancelBtn') {
        closeCrawlSearchPanel();
      }
    });

    document.addEventListener('change', event => {
      if (event.target?.id === 'driverRegionClusterAssignCheckAll') {
        const on = Boolean(event.target.checked);
        document.querySelectorAll('[data-cluster-assign-check]:not(:disabled)').forEach(el => {
          el.checked = on;
        });
        return;
      }
      if (event.target?.id === 'driverRegionCrawlMatchCheckAll') {
        const on = Boolean(event.target.checked);
        document.querySelectorAll('[data-crawl-check]:not(:disabled)').forEach(el => {
          el.checked = on;
        });
        return;
      }
      const expose = event.target.closest('[data-region-expose]');
      if (expose) {
        const key = expose.dataset.regionExpose;
        const region = regionCatalog().find(item => item.key === key);
        if (!region) return;
        const checked = expose.checked === true;
        void setRegionExposure(region, checked)
          .then(() => {
            renderRegionCatalog();
            showToast(checked
              ? `「${region.label}」 라이더 노출 ON`
              : `「${region.label}」 라이더 노출 OFF`);
          })
          .catch(error => {
            expose.checked = !checked;
            showToast(error.message || '노출 설정 저장 실패');
          });
        return;
      }

      const riderMode = event.target.closest('[data-region-rider-mode]');
      if (riderMode) {
        const region = selectedRegion();
        const driverId = riderMode.dataset.regionRiderMode;
        if (!region || !driverId) return;
        const mode = normalizeDriverRegionMode(riderMode.value);
        const prev = getDriverRegionMode(region.platform, region.key, driverId);
        if (mode === prev) return;
        void setDriverRegionMode(region, driverId, mode)
          .then(() => {
            // 표 전체 재생성 없이 해당 행만 반영 — 스크롤·깜빡임 방지
            const tr = riderMode.closest('tr');
            if (tr) {
              tr.classList.toggle('is-dashboard-only', mode === 'dashboard');
              tr.classList.toggle('is-rank-only', mode === 'rank');
              tr.classList.toggle('is-metrics-only', mode === 'metrics');
              tr.classList.toggle('is-dashboard-hidden', mode === 'hidden');
              tr.classList.remove('is-region-leader');
              tr.querySelector('.driver-region-leader-badge')?.remove();
              tr.querySelector('.driver-region-metrics-badge')?.remove();
              tr.querySelector('.driver-region-dash-badge')?.remove();
              tr.querySelector('.driver-region-rank-badge')?.remove();
              tr.querySelector('.driver-region-hidden-badge')?.remove();
              const nameCell = tr.querySelector('td strong');
              if (mode === 'metrics' && nameCell && !tr.querySelector('.driver-region-metrics-badge')) {
                nameCell.insertAdjacentHTML('afterend', ' <span class="driver-region-metrics-badge" title="순위 노출 · 본인 보드엔 할당만">할당만</span>');
              }
              if (mode === 'dashboard' && nameCell && !tr.querySelector('.driver-region-dash-badge')) {
                nameCell.insertAdjacentHTML('afterend', ' <span class="driver-region-dash-badge" title="자기 순위 비노출 · 남 순위+할당 열람">전체열람</span>');
              }
              if (mode === 'rank' && nameCell && !tr.querySelector('.driver-region-rank-badge')) {
                nameCell.insertAdjacentHTML('afterend', ' <span class="driver-region-rank-badge" title="자기 순위 비노출 · 남 순위만 열람">순위만열람</span>');
              }
              if (mode === 'hidden' && nameCell && !tr.querySelector('.driver-region-hidden-badge')) {
                nameCell.insertAdjacentHTML('afterend', ' <span class="driver-region-hidden-badge" title="기사앱 대시보드만 숨김 · 집계·순위 포함">미노출</span>');
              }
              const leaderBtn = tr.querySelector('[data-region-rider-leader]');
              if (leaderBtn) {
                leaderBtn.classList.remove('is-on');
                leaderBtn.textContent = '팀장임명';
                leaderBtn.title = '팀장: 기사앱에서 할당·실시간·주간콜수를 전원 기준으로 봄 (본인은 순위에 안 나옴)';
              }
              tr.querySelectorAll('.driver-region-mode').forEach(label => {
                const input = label.querySelector('input[data-region-rider-mode]');
                const on = input && input.value === mode;
                label.classList.toggle('is-on', Boolean(on));
                if (input) input.checked = Boolean(on);
              });
            }
            showToast(mode === 'dashboard'
              ? '전체열람 — 자기 순위 비노출 · 남 순위+할당 열람'
              : mode === 'rank'
                ? '순위만열람 — 자기 순위 비노출 · 남 순위만 열람'
                : mode === 'metrics'
                  ? '할당만 — 순위는 노출 · 본인 보드엔 할당만'
                  : mode === 'hidden'
                    ? '미노출 — 기사앱 대시보드만 숨김 · 집계·순위는 유지'
                    : '올노출 — 대시보드 + 순위 노출');
            void loadRegionRanking();
          })
          .catch(error => {
            const tr = riderMode.closest('tr');
            const restore = prev === 'leader' ? 'full' : prev;
            tr?.querySelectorAll('input[data-region-rider-mode]').forEach(input => {
              input.checked = input.value === restore;
            });
            showToast(error.message || '기사 옵션 저장 실패');
          });
        return;
      }

      const member = event.target.closest('[data-org-member-id]');
      if (member) {
        const node = selectedNode();
        if (!node) return;
        const kind = member.dataset.orgMemberKind === 'admin' ? 'admin' : 'driver';
        const id = member.dataset.orgMemberId;
        const next = new Map((node.memberRefs || []).map(ref => [`${ref.kind}:${ref.id}`, ref]));
        const key = `${kind}:${id}`;
        if (member.checked) next.set(key, { kind, id });
        else {
          next.delete(key);
          if (node.leaderRef?.kind === kind && node.leaderRef?.id === id) {
            node.leaderRef = null;
          }
        }
        node.memberRefs = [...next.values()];
        markOrgDirty();
        renderOrg();
        return;
      }

      const topRepRegion = event.target.closest('[data-org-toprep-region]');
      if (topRepRegion && event.target.matches?.('input[type="checkbox"]')) {
        const platform = topRepRegion.dataset.orgToprepRegion === 'coupang' ? 'coupang' : 'baemin';
        const key = topRepRegion.dataset.regionKey;
        const region = platform === 'coupang'
          ? state.coupangRegions.find(item => item.key === key)
          : state.baeminRegions.find(item => item.key === key);
        if (region) toggleTopRepRegion({ ...region, platform });
        else if (!event.target.checked) {
          state.org.topRepRegions = (state.org.topRepRegions || []).filter(item => !(
            item.platform === platform && String(item.key) === String(key)
          ));
          markOrgDirty();
          renderOrgMemberPanel();
        }
      }
    });

    $('#driverOrgListReloadBtn')?.addEventListener('click', () => {
      void refreshOrgList().then(() => showToast('조직도 정리를 새로고침했습니다.'));
    });
    $('#driverOrgListWeekPrevBtn')?.addEventListener('click', () => shiftWeek(-1));
    $('#driverOrgListWeekNextBtn')?.addEventListener('click', () => shiftWeek(1));
    $('#driverOrgListCrewExportBtn')?.addEventListener('click', () => exportOrgListCrewExcel());
    $('#driverOrgListRoot')?.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const row = event.target.closest('[data-org-list-crew]');
      if (!row) return;
      event.preventDefault();
      void openOrgListCrewModal(row.dataset.orgListCrew);
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if (!$('#driverOrgListCrewModal')?.hidden) closeOrgListCrewModal();
    });
    $('#driverOrgAddRootBtn')?.addEventListener('click', () => addNode(''));
    $('#driverOrgAddChildBtn')?.addEventListener('click', () => {
      if (!state.selectedNodeId) {
        showToast('상위 박스를 먼저 선택하세요.');
        return;
      }
      addNode(state.selectedNodeId);
    });
    $('#driverOrgAddParentBtn')?.addEventListener('click', () => addParentAboveSelected());
    $('#driverOrgMoveUpBtn')?.addEventListener('click', () => moveSelectedNodeUp());
    $('#driverOrgDeleteBtn')?.addEventListener('click', () => deleteSelectedNode());
    $('#driverOrgSetTopRepBtn')?.addEventListener('click', () => toggleTopRepForSelected());
    $('#driverOrgLeaderSelect')?.addEventListener('change', event => {
      setLeaderForSelected(event.target.value);
    });
    $('#driverOrgCloseBtn')?.addEventListener('click', () => {
      state.selectedNodeId = '';
      renderOrg();
    });
    $('#driverOrgSaveBtn')?.addEventListener('click', () => { void saveOrg(); });
    $('#driverOrgWeekPrevBtn')?.addEventListener('click', () => shiftWeek(-1));
    $('#driverOrgWeekNextBtn')?.addEventListener('click', () => shiftWeek(1));
    $('#driverRegionWeekPrevBtn')?.addEventListener('click', () => shiftWeek(-1));
    $('#driverRegionWeekNextBtn')?.addEventListener('click', () => shiftWeek(1));
    $('#driverOrgNodeLabel')?.addEventListener('input', event => {
      const node = selectedNode();
      if (!node) return;
      node.label = String(event.target.value || '').trim() || node.label;
      markOrgDirty();
      renderOrg();
    });
    $('#driverOrgMemberSearch')?.addEventListener('input', event => {
      state.memberSearch = event.target.value || '';
      renderOrgEditor();
    });
    $('#driverOrgMemberTemplateBtn')?.addEventListener('click', () => downloadOrgMemberTemplate());
    $('#driverOrgMemberBulkFile')?.addEventListener('change', event => {
      const file = event.target.files?.[0];
      if (!file) return;
      void applyOrgMemberBulkExcel(file)
        .catch(error => showToast(error.message || '엑셀 일괄등록 실패'))
        .finally(() => { event.target.value = ''; });
    });
    bindOrgChartExcelDrop();

    $('#driverUnassignedReloadBtn')?.addEventListener('click', () => {
      void refreshUnassigned({ force: true }).then(() => showToast('미배정 기사를 새로고침했습니다.'));
    });
    $('#driverUnassignedFilter')?.addEventListener('change', event => {
      state.unassignedFilter = event.target.value || 'any';
      renderUnassignedList();
    });
    $('#driverUnassignedStatusFilter')?.addEventListener('change', event => {
      state.unassignedStatus = event.target.value === 'all' ? 'all' : 'working';
      renderUnassignedList();
    });
    $('#driverUnassignedSearch')?.addEventListener('input', event => {
      const value = String(event.target.value || '');
      if (state.unassignedSearchTimer) clearTimeout(state.unassignedSearchTimer);
      state.unassignedSearchTimer = setTimeout(() => {
        state.unassignedSearch = value;
        renderUnassignedList();
      }, 160);
    });
    $('#driverUnassignedRows')?.addEventListener('change', event => {
      const select = event.target.closest('[data-unassigned-assign]');
      if (!select) return;
      const driverId = select.dataset.unassignedAssign;
      const platform = select.dataset.unassignedPlatform === 'coupang' ? 'coupang' : 'baemin';
      const regionKey = String(select.value || '').trim();
      if (!driverId || !regionKey) return;
      select.disabled = true;
      void assignUnassignedDriver(driverId, platform, regionKey)
        .catch(error => {
          select.disabled = false;
          select.value = '';
          showToast(error.message || '지역 배정 실패');
        });
    });
    $('#driverRegionReloadBtn')?.addEventListener('click', () => { void refreshRegions(); });
    $('#driverRegionClusterAssignBtn')?.addEventListener('click', () => { void openClusterAssignModal(); });
    $('#driverRegionClusterAssignApplyBtn')?.addEventListener('click', () => { void applyClusterAssignSelection(); });
    $('#driverRegionCrawlMatchBtn')?.addEventListener('click', () => { void openCrawlMatchModal(); });
    $('#driverRegionCrawlMatchApplyBtn')?.addEventListener('click', () => { void applyCrawlMatchSelection(); });
    $('#driverRegionCrawlSearchInput')?.addEventListener('input', event => {
      renderCrawlSearchHits(event.target.value);
    });
    bindRegionAddCombo();
    $('#driverRegionListFilter')?.addEventListener('input', event => {
      const value = String(event.target.value || '');
      if (state.regionListFilterTimer) clearTimeout(state.regionListFilterTimer);
      state.regionListFilterTimer = setTimeout(() => {
        state.regionListFilter = value;
        renderRegionDetail();
      }, 160);
    });
    $('#driverRegionBulkFullBtn')?.addEventListener('click', () => {
      void setAllDriversRegionMode('full');
    });
    $('#driverRegionBulkHiddenBtn')?.addEventListener('click', () => {
      void setAllDriversRegionMode('hidden');
    });
    $('#driverRegionDefaultFullBtn')?.addEventListener('click', () => {
      void setRegionDefaultRiderMode('full');
    });
    $('#driverRegionDefaultHiddenBtn')?.addEventListener('click', () => {
      void setRegionDefaultRiderMode('hidden');
    });
    $('#driverRegionAddBtn')?.addEventListener('click', () => {
      const id = $('#driverRegionAddSelect')?.value;
      if (!id) {
        const typed = String($('#driverRegionAddInput')?.value || '').trim();
        showToast(typed ? '검색 목록에서 기사를 선택하세요.' : '기사를 선택하세요.');
        openRegionAddList();
        return;
      }
      void assignDriverToRegion(id).then(() => {
        renderRegionCatalog();
        renderRegionDetail();
        showToast('지역에 추가했습니다.');
      }).catch(error => showToast(error.message || '추가 실패'));
    });

    $('#driverRegionBulkFile')?.addEventListener('change', event => {
      const file = event.target.files?.[0];
      if (!file) return;
      void parseBulkFile(file).catch(error => showToast(error.message || '엑셀 파싱 실패'));
    });
    $('#driverRegionBulkTemplateBtn')?.addEventListener('click', () => downloadBulkTemplate());
    $('#driverRegionBulkApplyBtn')?.addEventListener('click', () => { void applyBulk(); });
    $('#driverRegionBulkCreateForm')?.addEventListener('submit', event => {
      void submitBulkCreate(event);
    });
    $('#driverRegionBulkCreateName')?.addEventListener('input', () => {
      const holder = $('#driverRegionBulkCreateAccountHolder');
      if (!holder || holder.dataset.auto !== '1') return;
      holder.value = String($('#driverRegionBulkCreateName')?.value || '').trim();
    });
    $('#driverRegionBulkCreateAccountHolder')?.addEventListener('input', () => {
      const holder = $('#driverRegionBulkCreateAccountHolder');
      if (!holder) return;
      const name = String($('#driverRegionBulkCreateName')?.value || '').trim();
      holder.dataset.auto = holder.value.trim() === name ? '1' : '0';
    });
    $('#driverRegionBulkPlatform')?.addEventListener('change', () => {
      state.bulkRows = [];
      renderBulkPreview();
      const file = $('#driverRegionBulkFile');
      if (file) file.value = '';
    });
  }

  async function refresh() {
    bindEvents();
    loadOrg();
    // 진입 즉시 이번 정산주(수요일)로 맞춘다. 안 맞으면 주간콜수가 빈 것처럼 보인다.
    ensureWeek();
    renderWeekControls();
    setTab(state.tab, { skipRegionLoad: true });
    syncRegionPlatformControls();
    if (state.tab === 'region') {
      void refreshRegions();
      startRegionRankingPoll();
    } else {
      stopRegionRankingPoll();
    }
    if (state.tab === 'org-list') void refreshOrgList({ force: false });
    if (state.tab === 'org' || state.tab === 'org-list') {
      void ensureOrgRegionsLoaded();
    }
  }

  return {
    refresh,
    shortCoupangRegion,
    onWeekPicked: setWeek,
    async loadRegionOptions() {
      await Promise.all([fetchBaeminRegions(), fetchCoupangRegions()]);
      return {
        baemin: state.baeminRegions.map(item => ({ value: item.label, label: `${item.label} (${item.partnerId})`, partnerId: item.partnerId })),
        coupang: state.coupangRegions.map(item => ({ value: item.label, label: item.label, vendorName: item.vendorName }))
      };
    }
  };
})();

window.BremDriverManagementAdmin = BremDriverManagementAdmin;
