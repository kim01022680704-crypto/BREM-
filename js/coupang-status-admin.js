/**
 * BREM 관리자 · 쿠팡 현황 (조회 전용)
 * coupang_collect_items 를 /api/admin/coupang/* 로 읽어 표시.
 * 수집은 PC 로컬 세션 서버(npm run coupang:session-server)에서 수행.
 */
(function () {
  'use strict';

  const MENUS = [
    { id: 'peak_realtime', label: '피크타임 현황(오늘)' },
    { id: 'weekly_performance', label: '요일별 달성(주간)' },
    { id: 'vendor_info', label: '지역별 요약' },
    { id: 'rider_daily', label: '라이더별' }
  ];

  const LOCAL_BASE = 'http://127.0.0.1:3940';
  const PEAK_ORDER = ['MORNING', 'LUNCH', 'POST_LUNCH', 'DINNER', 'POST_DINNER'];
  const PEAK_LABEL = {
    MORNING: '아침',
    LUNCH: '점심피크',
    POST_LUNCH: '점심논피크',
    DINNER: '저녁피크',
    POST_DINNER: '저녁논피크'
  };
  /** 한눈에 보기용 짧은 헤더 */
  const PEAK_LABEL_SHORT = {
    MORNING: '아침',
    LUNCH: '점피',
    POST_LUNCH: '점논',
    DINNER: '저피',
    POST_DINNER: '저논'
  };
  const state = { activeMenu: 'peak_realtime', loaded: false };
  const dash = {
    busy: false,
    pollTimer: null,
    lastQueryAt: 0,
    lastActivity: 0,
    weekVendorId: '',
    weekCache: null,
    weekRange: null,
    bound: false,
    operatingByVendor: {},
    vendorMeta: [],
    openVendorId: ''
  };
  const local = { running: false, hasToken: false, vendorCount: 0, collecting: false, loop: {}, tokenSource: '', seenAnyAuthHeader: false };
  let localPollTimer = null;
  const $ = (id) => document.getElementById(id);

  function dp() { return window.BremDatePicker; }
  function localDateKey(d) {
    return [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0')
    ].join('-');
  }
  function currentWeekStart() {
    const val = $('coupangStatusWeekDate')?.value || '';
    const picker = dp();
    if (!picker) return String(val || '').slice(0, 10);
    return picker.applyWeekWednesday(val || picker.weekStartKey());
  }
  function setWeekLabel() {
    const btn = $('coupangStatusWeekBtn');
    if (!btn) return;
    const ws = currentWeekStart();
    if (!ws) { btn.textContent = '수요일 선택'; return; }
    const wd = dp()?.formatWeekdayKo ? dp().formatWeekdayKo(ws) : '수';
    btn.textContent = `${dp()?.formatDate ? dp().formatDate(ws) : ws}(${wd})`;
  }
  function shiftWeek(days) {
    const cur = currentWeekStart();
    const d = new Date(`${cur}T00:00:00`);
    if (Number.isNaN(d.getTime())) return;
    d.setDate(d.getDate() + days);
    const next = dp() ? dp().applyWeekWednesday(localDateKey(d)) : localDateKey(d);
    const input = $('coupangStatusWeekDate');
    if (input) input.value = next;
    setWeekLabel();
    renderWeekPreview();
  }
  function renderWeekPreview() {
    const el = $('coupangStatusWeekPreview');
    if (!el) return;
    const ws = currentWeekStart();
    if (!ws) { el.textContent = '수요일을 선택하면 수~화 범위가 표시됩니다'; return; }
    const range = dp()?.formatWednesdayWeekRangeLong
      ? dp().formatWednesdayWeekRangeLong(ws)
      : (dp()?.formatWednesdayWeekRange ? dp().formatWednesdayWeekRange(ws) : `${ws} ~`);
    el.textContent = `수집 범위 ${range} · 라이더/지역을 하루씩 저장`;
  }
  function onWeekPicked(value) {
    const input = $('coupangStatusWeekDate');
    if (input && value) input.value = dp() ? dp().applyWeekWednesday(value) : value;
    setWeekLabel();
    renderWeekPreview();
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function n(v, d = 0) {
    const x = Number(v);
    return Number.isFinite(x) ? (Math.round(x * 100) / 100).toLocaleString('ko-KR') : d;
  }
  /** 쿠팡 API 거절율: 0.103 → 10.3 (이미 %면 그대로) */
  function toRejectionPercent(v) {
    if (v == null || v === '') return null;
    const x = Number(v);
    if (!Number.isFinite(x)) return null;
    const pct = Math.abs(x) <= 1 ? x * 100 : x;
    return Math.round(pct * 10) / 10;
  }
  function rejectionPctLabel(v) {
    const p = toRejectionPercent(v);
    return p == null ? '-' : `${n(p)}%`;
  }
  function toast(msg) {
    if (window.BremBaeminDeliveryStatusAdmin?.showToast) return window.BremBaeminDeliveryStatusAdmin.showToast(msg);
    console.log('[coupang]', msg);
  }

  async function adminApi(path, options = {}) {
    const token = await window.BremStorage?.resolveAdminAccessToken?.();
    if (!token) return { ok: false, message: '관리자 로그인이 필요합니다.' };
    try {
      const res = await fetch(path, {
        credentials: 'same-origin',
        ...options,
        cache: 'no-store',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(options.headers || {}) }
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, message: payload.message || payload.error || `요청 실패 (${res.status})` };
      return { ok: true, ...payload };
    } catch (e) {
      return { ok: false, message: e.message || '네트워크 오류' };
    }
  }

  function renderMenuBar() {
    const bar = $('coupangStatusMenuBar');
    if (!bar) return;
    bar.innerHTML = MENUS.map(m =>
      `<button type="button" class="baemin-menu-tab${m.id === state.activeMenu ? ' is-active' : ''}" data-coupang-menu="${m.id}">${esc(m.label)}</button>`
    ).join('');
    bar.querySelectorAll('[data-coupang-menu]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeMenu = btn.dataset.coupangMenu;
        renderMenuBar();
        void loadItems();
      });
    });
  }

  function currentCoupangPeakKey(date = new Date()) {
    const hour = date.getHours();
    if (hour >= 7 && hour < 11) return 'MORNING';
    if (hour >= 11 && hour < 13) return 'LUNCH';
    if (hour >= 13 && hour < 17) return 'POST_LUNCH';
    if (hour >= 17 && hour < 20) return 'DINNER';
    return 'POST_DINNER';
  }

  function isUpcomingCoupangPeak(pt, date = '') {
    const afterCurrent = PEAK_ORDER.indexOf(pt) > PEAK_ORDER.indexOf(currentCoupangPeakKey());
    if (!date) return afterCurrent;
    const today = todayBusinessKey();
    const day = String(date).slice(0, 10);
    if (day > today) return true;
    if (day < today) return false;
    return afterCurrent;
  }

  function markCurrentCoupangPeaks() {
    const key = currentCoupangPeakKey();
    document.querySelectorAll('#dashboard [data-coupang-peak]').forEach(el => {
      const on = el.getAttribute('data-coupang-peak') === key;
      el.classList.toggle('is-current', on);
      if (el.tagName !== 'TH') return;
      const em = el.querySelector('em');
      if (on && !em) el.insertAdjacentHTML('beforeend', ' <em>지금</em>');
      if (!on && em) em.remove();
    });
  }

  function renderQuotaTagCell(actual, target, options = {}) {
    const a = Number(actual) || 0;
    const t = Number(target) || 0;
    const empty = !t && !a;
    const achieved = t > 0 ? a >= t : a > 0;
    const percent = t > 0 ? Math.round((a / t) * 1000) / 10 : (a > 0 ? 100 : 0);
    const width = empty ? 0 : Math.max(0, Math.min(100, percent));
    const near = !achieved && t > 0 && percent >= 70;
    const statusClass = achieved ? 'baemin-quota-tag--achieved' : 'baemin-quota-tag--missed';
    const stateClass = empty ? ' is-empty' : (achieved ? ' is-achieved' : (near ? ' is-missed is-near' : ' is-missed'));
    const currentClass = options.current ? ' is-current' : '';
    const peakAttr = options.peak ? ` data-coupang-peak="${esc(options.peak)}"` : '';
    if (!empty && options.upcoming && a <= 0) {
      return `<td class="dashboard-baemin-qcell is-upcoming${currentClass}"${peakAttr}>
        <div class="dashboard-baemin-qcell__stack">
          <div class="dashboard-baemin-qcell__bar" aria-hidden="true"><span class="dashboard-baemin-qcell__bar-fill" style="width:0%"></span></div>
          <span class="dashboard-baemin-qcell__ratio">0/${esc(n(t))}</span>
          <span class="dashboard-baemin-qcell__meta"><span class="dashboard-baemin-qcell__wait">대기</span></span>
        </div>
      </td>`;
    }
    if (empty) {
      return `<td class="dashboard-baemin-qcell is-empty${currentClass}"${peakAttr}>
        <div class="dashboard-baemin-qcell__stack">
          <div class="dashboard-baemin-qcell__bar" aria-hidden="true"><span class="dashboard-baemin-qcell__bar-fill" style="width:0%"></span></div>
          <span class="dashboard-baemin-qcell__ratio">-</span>
        </div>
      </td>`;
    }
    return `<td class="dashboard-baemin-qcell${stateClass}${currentClass}"${peakAttr}>
      <div class="dashboard-baemin-qcell__stack">
        <div class="dashboard-baemin-qcell__bar" aria-hidden="true"><span class="dashboard-baemin-qcell__bar-fill" style="width:${width}%"></span></div>
        <span class="dashboard-baemin-qcell__ratio">${esc(n(a))}/${esc(n(t))}</span>
        <span class="dashboard-baemin-qcell__meta">
          <span class="baemin-quota-cell__percent">${esc(String(percent))}%</span>
          <span class="baemin-quota-tag ${statusClass}">${achieved ? '달성' : '미달'}</span>
        </span>
      </div>
    </td>`;
  }

  /**
   * 쿠팡 지역 표시명: 항상 알아볼 수 있는 뒤 4글자.
   * 예) 울산남구중앙 → 남구중앙, 울산북구남부(2) → 북구남부
   * (2)/(3) 접미사를 먼저 제거하지 않으면 "북구남부(2)".slice(-4) === "부(2)" 가 된다.
   */
  function shortRegionLabel(name) {
    let raw = String(name || '').replace(/\s+/g, '').trim();
    if (!raw) return '-';
    if (raw === '전체합계' || raw === '전체 합계') return '합계';
    raw = raw.replace(/\(\d+\)$/g, '');
    const hangul = raw.replace(/[^가-힣]/g, '');
    const base = hangul || raw;
    if (!base) return '-';
    if (base.length <= 4) return base;
    return base.slice(-4);
  }

  function coupangPortalAccount(parsed, item) {
    const fromParsed = String(parsed?.portalAccount || '').trim();
    if (fromParsed) return fromParsed;
    const key = String(item?.dedupe_key || '');
    const matched = key.match(/^acct:([^|]+)\|/);
    return matched ? matched[1] : '';
  }

  function isCoupang119Account(account, vendorName) {
    const acct = String(account || '').trim().toLowerCase();
    if (acct && acct !== 'default' && (acct === 'cmp119' || acct.includes('119'))) return true;
    const name = String(vendorName || '').replace(/\s+/g, '');
    return name.includes('119컴퍼니') || name.startsWith('119');
  }

  function rememberPortalAccount(row, parsed, item) {
    const acct = coupangPortalAccount(parsed, item);
    if (!acct || !row) return;
    if (!row.portalAccount || isCoupang119Account(acct, row.vendorName || parsed?.vendorName)) {
      row.portalAccount = acct;
    }
  }

  /** 지역명: 뒤 4글자 + (Z). 119/이글스는 이름에 붙이지 않고 태그로 둔다. */
  function dashboardRegionBase(name) {
    const raw = String(name || '').replace(/\s+/g, '').trim();
    if (!raw) return '-';
    if (raw === '전체합계' || raw === '전체 합계') return '합계';
    const api = window.BremCoupangRegion;
    if (api && typeof api.visibleCoupangRegionLabel === 'function') {
      const labeled = api.visibleCoupangRegionLabel(raw);
      if (labeled) return labeled;
    }
    if (api && typeof api.displayCoupangRegionLabel === 'function') {
      const labeled = api.displayCoupangRegionLabel(raw);
      if (labeled) return labeled;
    }
    const short = shortRegionLabel(raw);
    if (/\(Z\)/i.test(raw) && short && short !== '-' && !/\(Z\)/i.test(short)) return `${short}(Z)`;
    return short;
  }

  function coupangBranch(name, account) {
    const base = dashboardRegionBase(name);
    if (!base || base === '-' || base === '합계') return null;
    return isCoupang119Account(account, name)
      ? { key: '119', label: '119' }
      : { key: 'eagles', label: '이글스' };
  }

  function branchTagHtml(name, account) {
    const branch = coupangBranch(name, account);
    if (!branch) return '';
    return `<span class="dashboard-coupang-tag is-${branch.key}">${branch.label}</span>`;
  }

  function dashboardRegionLabel(name, account) {
    const base = dashboardRegionBase(name);
    const branch = coupangBranch(name, account);
    if (!branch) return base || '-';
    return `${base} · ${branch.label}`;
  }

  function regionNameCell(fullName, account, titleExtra) {
    const full = String(fullName || '').trim() || '-';
    const shown = dashboardRegionBase(full);
    const title = titleExtra ? `${full} · ${titleExtra}` : full;
    return `<strong class="dashboard-baemin-region-name" title="${esc(title)}">${esc(shown)}</strong>${branchTagHtml(full, account)}`;
  }

  /**
   * 지역 중복 판정 키: 공백/괄호숫자 접미사 제거한 정규화 이름.
   * 쿠팡이 같은 지역에 밴더ID를 새로 발급하면 이름 뒤에 (2)/(3)가 붙는데,
   * 이를 제거해 옛 밴더·새 밴더를 같은 지역으로 묶는다.
   */
  function regionDedupeKey(name, account) {
    const raw = String(name || '').replace(/\s+/g, '').replace(/\(\d+\)$/g, '').trim();
    if (!raw) return '';
    return isCoupang119Account(account, raw) ? `119|${raw}` : raw;
  }

  /** 오늘 현황 행 활동 점수: 운행/완료가 있으면 최우선(최신·활성), 그다음 완료·목표 순 */
  function todayRowActivityScore(row) {
    let completed = 0;
    let goal = 0;
    PEAK_ORDER.forEach(pt => {
      completed += Number(row.peaks?.[pt]?.completed) || 0;
      goal += Number(row.peaks?.[pt]?.goal) || 0;
    });
    const active = (Number(row.drivingCount) > 0 || completed > 0) ? 1 : 0;
    return active * 1e12 + completed * 1e6 + goal * 1e3 + (Number(row.drivingCount) || 0);
  }

  /**
   * 같은 지역(정규화 이름)에 밴더ID가 둘 이상이면 활동 점수가 가장 높은(=최신·수집된) 하나만 남기고
   * 비어 있는 옛 밴더 행은 버린다. 밴더ID가 서로 다른 실제 별도 지역은 그대로 유지.
   */
  function dedupeRegionRows(rows, scoreFn) {
    const best = new Map();
    (rows || []).forEach(row => {
      const key = regionDedupeKey(row.vendorName, row.portalAccount) || String(row.vendorId || '');
      const score = scoreFn(row);
      const prev = best.get(key);
      if (!prev || score > prev.score) best.set(key, { row, score });
    });
    return [...best.values()].map(x => x.row);
  }

  function tableFor(menu, items) {
    if (!items.length) return '<p class="form-help">데이터가 없습니다. PC에서 수집(coupang:session-server → /collect) 후 조회하세요.</p>';
    const rows = items.map(it => it.parsed_json || {});
    if (menu === 'peak_realtime') {
      return wrapHtml(['지역', '피크', '완료/목표', '잔여', '상태', '거절율'],
        rows.map(p => {
          const done = Number(p.completedCount) || 0;
          const goal = Number(p.goalCount) || 0;
          const achieved = goal > 0 ? done >= goal : done > 0;
          const tag = (goal || done)
            ? `<span class="baemin-quota-tag ${achieved ? 'baemin-quota-tag--achieved' : 'baemin-quota-tag--missed'}">${achieved ? '달성' : '미달성'}</span>`
            : '-';
          return [
            regionNameCell(p.vendorName || p.vendorId, p.portalAccount),
            esc(p.peakLabel || p.peakType),
            `${n(done)} / ${n(goal)}`,
            esc(n(p.remainingCount)),
            tag,
            '-'
          ];
        }), true);
    }
    if (menu === 'weekly_performance') {
      const dayKo = {
        WEDNESDAY: '수', THURSDAY: '목', FRIDAY: '금', SATURDAY: '토',
        SUNDAY: '일', MONDAY: '월', TUESDAY: '화',
        수: '수', 목: '목', 금: '금', 토: '토', 일: '일', 월: '월', 화: '화'
      };
      const dayOrder = { WEDNESDAY: 0, THURSDAY: 1, FRIDAY: 2, SATURDAY: 3, SUNDAY: 4, MONDAY: 5, TUESDAY: 6 };
      const sorted = rows.slice().sort((a, b) => {
        const da = String(a.date || '').slice(0, 10);
        const db = String(b.date || '').slice(0, 10);
        if (da && db && da !== db) return da.localeCompare(db);
        const oa = dayOrder[String(a.dayOfWeek || '').toUpperCase()] ?? 99;
        const ob = dayOrder[String(b.dayOfWeek || '').toUpperCase()] ?? 99;
        if (oa !== ob) return oa - ob;
        return String(a.peakType || '').localeCompare(String(b.peakType || ''));
      });
      return wrapHtml(['지역', '요일(수~화)', '날짜', '타임존', '완료/목표', '상태', '거절율'],
        sorted.map(p => {
          const done = p.completedCount == null ? 0 : Number(p.completedCount) || 0;
          const goal = Number(p.goalCount) || 0;
          const has = p.completedCount != null || goal > 0;
          const achieved = goal > 0 ? done >= goal : done > 0;
          const tag = has
            ? `<span class="baemin-quota-tag ${achieved ? 'baemin-quota-tag--achieved' : 'baemin-quota-tag--missed'}">${achieved ? '달성' : '미달성'}</span>`
            : '-';
          const ratio = p.completedCount == null && !goal ? '-' : `${p.completedCount == null ? '-' : n(done)} / ${n(goal)}`;
          const dowRaw = String(p.dayOfWeek || '');
          const dow = dayKo[dowRaw.toUpperCase()] || dayKo[dowRaw] || dowRaw || '-';
          const dateLabel = String(p.date || '').slice(0, 10) || '-';
          return [
            regionNameCell(p.vendorName || p.vendorId, p.portalAccount),
            esc(dow),
            esc(dateLabel),
            esc(p.peakLabel || p.peakType),
            ratio,
            tag,
            p.rejectionRate == null ? '-' : rejectionPctLabel(p.rejectionRate)
          ];
        }), true);
    }
    if (menu === 'vendor_info') {
      return wrapHtml(['지역', '목표', '완료', '진행중', '운행중', '거절율'],
        rows.map(p => [
          regionNameCell(p.vendorName || p.vendorId, p.portalAccount),
          esc(n(p.target)),
          esc(n(p.completedCount)),
          esc(n(p.onGoingCount)),
          esc(`${n(p.riderOnLineCount)}/${n(p.riderTotalCount)}`),
          p.rejectionRate == null ? '-' : rejectionPctLabel(p.rejectionRate)
        ]), true);
    }
    // rider_daily
    return wrapHtml(['매칭키', '이름', '연락처', '쿠팡ID', '완료', '거절', '취소', '지역'],
      rows.map(p => [
        esc(p.matchKey),
        esc(p.name),
        esc(p.phone),
        esc(p.courierId),
        esc(n(p.completeCount)),
        esc(n(p.rejectCount)),
        esc(n(p.cancelCount)),
        regionNameCell(p.vendorName || p.vendorId, p.portalAccount)
      ]), true);
  }

  function wrap(headers, rows) {
    return `<div class="dashboard-baemin-table-wrap"><table class="admin-table">
      <thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  }

  function wrapHtml(headers, rows, alreadyEscaped) {
    return `<div class="dashboard-baemin-table-wrap"><table class="admin-table dashboard-baemin-compact-table">
      <thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr>${r.map(c => `<td>${alreadyEscaped ? c : esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  }

  function todayBusinessKey() {
    const kst = new Date(Date.now() + 9 * 3600 * 1000);
    if (kst.getUTCHours() < 6) kst.setUTCDate(kst.getUTCDate() - 1);
    return kst.toISOString().slice(0, 10);
  }

  function addDaysKey(dateKey, days) {
    const d = new Date(`${String(dateKey).slice(0, 10)}T00:00:00`);
    if (Number.isNaN(d.getTime())) return '';
    d.setDate(d.getDate() + days);
    return localDateKey(d);
  }

  function listDatesInclusive(fromDate, toDate) {
    const out = [];
    let cur = String(fromDate || '').slice(0, 10);
    const end = String(toDate || '').slice(0, 10);
    if (!cur || !end || end < cur) return out;
    for (let i = 0; i < 14 && cur <= end; i += 1) {
      out.push(cur);
      cur = addDaysKey(cur, 1);
    }
    return out;
  }

  function formatDateTimeLabel(d) {
    const x = d instanceof Date ? d : new Date(d);
    if (Number.isNaN(x.getTime())) return '—';
    const pad = (v) => String(v).padStart(2, '0');
    return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ${pad(x.getHours())}:${pad(x.getMinutes())}:${pad(x.getSeconds())}`;
  }

  function formatDeliveryDateWithWeekday(dateKey) {
    const key = String(dateKey || '').slice(0, 10);
    const picker = dp();
    const wd = picker?.formatWeekdayKo ? picker.formatWeekdayKo(key) : '';
    // 모바일 한눈에: 7/15(수)
    const m = key.slice(5, 7).replace(/^0/, '');
    const d = key.slice(8, 10).replace(/^0/, '');
    return wd ? `${m}/${d}(${wd})` : `${m}/${d}`;
  }

  /** 정산주 시작(수요일). BremDatePicker 없어도 동작 */
  function settlementWeekStartKey(dateKey) {
    const key = String(dateKey || '').slice(0, 10);
    if (dp()?.weekStartKey) return dp().weekStartKey(key);
    const d = new Date(`${key}T12:00:00`);
    if (Number.isNaN(d.getTime())) return key;
    const diff = (d.getDay() - 3 + 7) % 7;
    d.setDate(d.getDate() - diff);
    return localDateKey(d);
  }

  function thisWeekWedToToday() {
    const today = todayBusinessKey();
    const weekStart = settlementWeekStartKey(today);
    return { fromDate: weekStart, toDate: today, weekStart };
  }

  function absorbWeekPeakItem(byVendor, vendorMap, it, weekRange) {
    const p = it.parsed_json || {};
    const vid = String(p.vendorId || it.vendor_id || '').trim();
    const date = String(p.date || it.collect_date || '').slice(0, 10);
    if (!vid || !date || date < weekRange.fromDate || date > weekRange.toDate) return;
    const name = String(p.vendorName || it.vendor_name || vid);
    const acct = coupangPortalAccount(p, it);
    if (!vendorMap.has(vid)) {
      vendorMap.set(vid, { vendorName: name, portalAccount: acct });
    } else {
      const cur = vendorMap.get(vid);
      if (cur && typeof cur === 'object' && acct && !cur.portalAccount) cur.portalAccount = acct;
    }
    if (!byVendor[vid]) byVendor[vid] = {};
    if (!byVendor[vid][date]) {
      byVendor[vid][date] = { peaks: emptyPeaks(), rejectionRate: null };
    }
    const day = byVendor[vid][date];
    const pt = String(p.peakType || '').toUpperCase();
    if (PEAK_ORDER.includes(pt)) {
      day.peaks[pt].goal += Number(p.goalCount) || 0;
      if (p.completedCount != null) {
        day.peaks[pt].completed += Number(p.completedCount) || 0;
        day.peaks[pt].has = true;
      } else if (Number(p.goalCount) > 0) {
        day.peaks[pt].has = true;
      }
    }
    if (p.rejectionRate != null) day.rejectionRate = toRejectionPercent(p.rejectionRate);
  }

  function emptyPeaks() {
    return Object.fromEntries(PEAK_ORDER.map(pt => [pt, { goal: 0, completed: 0, has: false }]));
  }

  function bindDashboardCardOnce() {
    if (dash.bound) return;
    dash.bound = true;
    $('dashboardCoupangLiveQueryBtn')?.addEventListener('click', () => {
      void queryDashboardCoupangLive({ silent: false });
    });
    $('dashboardCoupangOpenStatusBtn')?.addEventListener('click', () => {
      document.querySelector('[data-section="coupang-rider-status"]')?.click();
    });
    bindCoupangRegionRiders();
    startDashboardCoupangLivePoll();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      const dashboard = $('dashboard');
      if ((dashboard?.classList.contains('active') || dashboard?.classList.contains('is-active')) && !dash.busy) {
        void queryDashboardCoupangLive({ silent: true });
      }
    });
    document.addEventListener('brem-app-resume', () => {
      if (document.visibilityState === 'hidden') return;
      const dashboard = $('dashboard');
      if (dashboard?.hidden) return;
      if (!(dashboard?.classList.contains('active') || dashboard?.classList.contains('is-active'))) return;
      void queryDashboardCoupangLive({ silent: true });
    });
  }

  async function loadConfig() {
    const cfg = await adminApi('/api/admin/coupang/config');
    const el = $('coupangStatusSession');
    if (!el) return;
    if (!cfg.ok) { el.textContent = cfg.message || '상태 조회 실패'; return; }
    const s = cfg.session || {};
    const parts = [];
    parts.push(s.hasToken ? (s.expired ? '세션: 만료됨(갱신 필요)' : '세션: 연결됨') : '세션: 없음(PC 로컬 서버 로그인 필요)');
    if (cfg.latest) {
      const l = cfg.latest;
      parts.push(`최근수집 · 피크 ${l.peak_realtime || '-'} · 주간 ${l.weekly_performance || '-'} · 지역 ${l.vendor_info || '-'} · 라이더 ${l.rider_daily || '-'}`);
    }
    el.textContent = parts.join('  |  ');
  }

  async function loadItems() {
    const summary = $('coupangStatusSummary');
    const tableEl = $('coupangStatusTable');
    if (!tableEl) return;
    const day = String($('coupangStatusDate')?.value || '').slice(0, 10);
    const weekStart = currentWeekStart();
    if (summary) summary.textContent = '불러오는 중…';
    let q = `/api/admin/coupang/items?sourceMenu=${encodeURIComponent(state.activeMenu)}`;
    let labelDate = day;
    if (state.activeMenu === 'weekly_performance') {
      // 주간 데이터는 collect_date = 수요일(정산주 시작)
      const ws = weekStart || day;
      if (ws) q += `&collectDate=${encodeURIComponent(ws)}`;
      labelDate = ws;
    } else if (day) {
      q += `&collectDate=${encodeURIComponent(day)}`;
    }
    const res = await adminApi(q);
    if (!res.ok) {
      if (summary) summary.textContent = res.message || '조회 실패';
      tableEl.innerHTML = `<p class="form-help">${esc(res.message || '조회 실패')}</p>`;
      return;
    }
    const items = res.items || [];
    tableEl.innerHTML = tableFor(state.activeMenu, items);
    if (summary) {
      const menuLabel = MENUS.find(m => m.id === state.activeMenu)?.label || state.activeMenu;
      const hint = state.activeMenu === 'rider_daily'
        ? ' · 날짜를 바꿔 [하루 조회]'
        : (state.activeMenu === 'weekly_performance' ? ' · 정산주(수)' : '');
      summary.textContent = `${menuLabel} · ${items.length}건${labelDate ? ' · ' + labelDate : ''}${hint}`;
    }
  }

  function coupangDuty(status) {
    const compact = String(status || '').replace(/[\s_-]+/g, '').toUpperCase();
    if (compact === 'ONLINE') return 'run';
    if (compact === 'IDLE') return 'idle';
    return '';
  }

  // 대시보드 운행 숫자는 쿠팡 onLineCount. 그 값은 배달중(ON_LINE)과 대기(IDLE)의 합이다.
  function isCoupangOnline(status) {
    return coupangDuty(status) !== '';
  }

  function coupangRateLabel(value) {
    if (value == null || !Number.isFinite(Number(value))) return '-';
    return `${Number(value).toFixed(1)}%`;
  }

  function collectCoupangRiderRows(items) {
    const latest = new Map();
    (items || []).forEach(it => {
      const parsed = it.parsed_json || {};
      const vendorId = String(parsed.vendorId || it.vendor_id || '').trim();
      if (!vendorId) return;
      const name = String(parsed.name || it.rider_name || '').trim();
      const phone = String(parsed.phone || it.phone_number || '').trim();
      const matchKey = String(parsed.matchKey || it.match_key || '').trim();
      const courierId = String(parsed.courierId || it.courier_id || '').trim();
      const identity = matchKey || courierId || `${name}|${phone}`;
      if (!identity || identity === '|') return;
      const at = String(it.collected_at || '');
      const key = `${vendorId}|${identity}`;
      const prev = latest.get(key);
      if (prev && at < prev.at) return;
      const complete = Math.max(0, Number(parsed.completeCount) || 0);
      const reject = Math.max(0, Number(parsed.rejectCount) || 0);
      const cancel = Math.max(0, Number(parsed.cancelCount) || 0);
      const denom = complete + reject + cancel;
      const status = String(parsed.edpStatus || '').trim();
      const duty = coupangDuty(status);
      latest.set(key, {
        at,
        rider: {
          name: name || '-',
          phone,
          matchKey,
          courierId,
          complete,
          acceptRate: denom > 0 ? (complete / denom) * 100 : null,
          rejectRate: denom > 0 ? (reject / denom) * 100 : null,
          duty,
          online: isCoupangOnline(status),
          hasStatus: Boolean(status)
        },
        vendorId
      });
    });
    const byVendor = {};
    latest.forEach(row => {
      if (!byVendor[row.vendorId]) byVendor[row.vendorId] = [];
      byVendor[row.vendorId].push(row.rider);
    });
    return byVendor;
  }

  function coupangOperatingForRows(regionRows, pool, items) {
    const byVendorRaw = collectCoupangRiderRows(items);
    const byVendor = {};
    (regionRows || []).forEach(region => {
      const vendorId = String(region.vendorId || '').trim();
      if (!vendorId) return;
      const key = regionDedupeKey(region.vendorName, region.portalAccount);
      const ids = new Set([vendorId]);
      (pool || []).forEach(row => {
        const id = String(row.vendorId || '').trim();
        if (!id) return;
        if (id === vendorId || (key && regionDedupeKey(row.vendorName, row.portalAccount) === key)) ids.add(id);
      });
      const seen = new Set();
      const all = [];
      ids.forEach(id => {
        (byVendorRaw[id] || []).forEach(rider => {
          const ident = rider.matchKey || rider.courierId || `${rider.name}|${rider.phone}`;
          if (seen.has(ident)) return;
          seen.add(ident);
          all.push(rider);
        });
      });
      const statusKnown = all.some(rider => rider.hasStatus);
      const riders = (statusKnown ? all.filter(rider => rider.online) : all.filter(rider => rider.complete > 0))
        .sort((a, b) => b.complete - a.complete || String(a.name).localeCompare(String(b.name), 'ko'));
      byVendor[vendorId] = { riders, statusKnown };
    });
    return { byVendor };
  }

  function restoreCoupangOperatingFromCache(cache) {
    const raw = cache?.operatingByVendor;
    if (raw && typeof raw === 'object') {
      const next = {};
      Object.entries(raw).forEach(([id, bag]) => {
        const vendorId = String(id || '').trim();
        const rows = Array.isArray(bag?.riders) ? bag.riders : (Array.isArray(bag) ? bag : null);
        if (!vendorId || !rows) return;
        next[vendorId] = {
          statusKnown: bag?.statusKnown !== false,
          riders: rows.map(row => ({
            name: String(row?.name || '').trim() || '-',
            phone: String(row?.phone || '').trim(),
            matchKey: String(row?.matchKey || '').trim(),
            courierId: String(row?.courierId || '').trim(),
            complete: Math.max(0, Number(row?.complete || 0) || 0),
            duty: row?.duty === 'idle' || row?.duty === 'run' ? row.duty : '',
            acceptRate: row?.acceptRate == null || !Number.isFinite(Number(row.acceptRate)) ? null : Number(row.acceptRate),
            rejectRate: row?.rejectRate == null || !Number.isFinite(Number(row.rejectRate)) ? null : Number(row.rejectRate)
          }))
        };
      });
      if (Object.keys(next).length) dash.operatingByVendor = next;
    }
    if (Array.isArray(cache?.vendorMeta)) {
      dash.vendorMeta = cache.vendorMeta
        .map(row => ({
          vendorId: String(row?.vendorId || '').trim(),
          vendorName: String(row?.vendorName || '').trim(),
          portalAccount: String(row?.portalAccount || '').trim()
        }))
        .filter(row => row.vendorId);
    }
  }

  function coupangRegionRiderSort() {
    return $('dashboardRegionRidersModal')?.dataset.ridersSort === 'calls' ? 'calls' : 'name';
  }

  function coupangRegionRiderQuery() {
    return String($('dashboardRegionRidersSearch')?.value || '').trim().toLowerCase();
  }

  function syncCoupangRegionRiderSort() {
    const sort = coupangRegionRiderSort();
    document.querySelectorAll('[data-region-riders-sort]').forEach(button => {
      const on = button.getAttribute('data-region-riders-sort') === sort;
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function filterCoupangOperatingRiders(riders) {
    const query = coupangRegionRiderQuery();
    const sort = coupangRegionRiderSort();
    const keys = ['name', 'phone', 'matchKey', 'courierId'];
    const indexed = (riders || []).map((rider, index) => ({ rider, index }));
    const filtered = query
      ? indexed.filter(({ rider }) => keys.some(key => String(rider?.[key] || '').toLowerCase().includes(query)))
      : indexed.slice();
    filtered.sort((a, b) => {
      if (sort === 'calls') {
        return b.rider.complete - a.rider.complete || String(a.rider.name).localeCompare(String(b.rider.name), 'ko');
      }
      return String(a.rider.name).localeCompare(String(b.rider.name), 'ko');
    });
    return { filtered, query, sort, total: (riders || []).length };
  }

  function renderCoupangRegionRiderList(vendorId, riders) {
    const view = filterCoupangOperatingRiders(riders);
    if (!view.total) return '<p class="form-help">운행중 기사가 없습니다.</p>';
    if (!view.filtered.length) return '<p class="form-help">검색 결과가 없습니다.</p>';
    return `<ul class="dashboard-region-riders">${view.filtered.map(({ rider, index }) => {
      const acceptClass = rider.acceptRate == null ? '' : (rider.acceptRate >= 95 ? ' is-good' : ' is-bad');
      const rejectClass = rider.rejectRate == null ? '' : (rider.rejectRate <= 5 ? ' is-good' : ' is-bad');
      const dutyLabel = rider.duty === 'idle' ? '대기' : (rider.duty === 'run' ? '배달중' : '');
      const idText = rider.matchKey || rider.courierId || '';
      const meta = [dutyLabel, idText].filter(Boolean).join(' · ');
      const idLine = meta ? `<small>${esc(meta)}</small>` : '';
      return `<li>
        <button type="button" class="dashboard-region-rider" data-dashboard-coupang-rider="${esc(vendorId)}" data-dashboard-coupang-index="${index}">
          <span class="dashboard-region-rider__name">${esc(rider.name)}${idLine}</span>
          <span class="dashboard-region-rider__calls"><b>${esc(n(rider.complete))}</b><small>오늘 콜</small></span>
          <span class="dashboard-region-rider__rates">
            <span class="dashboard-region-rider__rate${acceptClass}"><small>수락</small><b>${esc(coupangRateLabel(rider.acceptRate))}</b></span>
            <span class="dashboard-region-rider__rate${rejectClass}"><small>거절</small><b>${esc(coupangRateLabel(rider.rejectRate))}</b></span>
          </span>
          <span class="dashboard-region-rider__go">상세</span>
        </button>
      </li>`;
    }).join('')}</ul>`;
  }

  function paintCoupangRegionRiders(vendorId) {
    const id = String(vendorId || '').trim();
    const modal = $('dashboardRegionRidersModal');
    const title = $('dashboardRegionRidersTitle');
    const summary = $('dashboardRegionRidersSummary');
    const body = $('dashboardRegionRidersBody');
    if (!modal || !body) return;
    const meta = (dash.vendorMeta || []).find(row => row.vendorId === id);
    const regionName = dashboardRegionBase(meta?.vendorName || id);
    const bag = dash.operatingByVendor?.[id] || null;
    if (title) {
      title.innerHTML = `${esc(regionName)} ${branchTagHtml(meta?.vendorName || id, meta?.portalAccount)} · 운행중 기사`;
    }
    if (!bag) {
      if (summary) summary.textContent = '기사 목록을 아직 받지 못했습니다.';
      body.innerHTML = '<p class="form-help">실시간 조회가 끝난 뒤 지역 줄을 다시 눌러 주세요.</p>';
      return;
    }
    const riders = bag.riders || [];
    syncCoupangRegionRiderSort();
    const view = filterCoupangOperatingRiders(riders);
    const sortLabel = view.sort === 'calls' ? '콜 많은 순' : '가나다순';
    const head = bag.statusKnown === false ? '오늘 콜' : '운행중';
    const runCount = riders.filter(rider => rider.duty === 'run').length;
    const idleCount = riders.filter(rider => rider.duty === 'idle').length;
    const dutyText = (runCount || idleCount)
      ? ` · 배달중 ${n(runCount)} · 대기 ${n(idleCount)}`
      : '';
    if (summary) {
      if (!riders.length) {
        summary.textContent = bag.statusKnown === false
          ? '오늘 콜이 있는 기사가 없습니다.'
          : '지금 운행중인 기사가 없습니다.';
      } else if (view.query) {
        summary.textContent = view.filtered.length
          ? `${head} ${n(riders.length)}명 중 ${n(view.filtered.length)}명${dutyText} · ${sortLabel}`
          : `${head} ${n(riders.length)}명 중 검색 결과 없음`;
      } else {
        summary.textContent = `${head} ${n(riders.length)}명${dutyText} · ${sortLabel} · 기사를 누르면 상세가 열립니다.`;
      }
    }
    body.innerHTML = renderCoupangRegionRiderList(id, riders);
  }

  function openCoupangRegionRiders(vendorId) {
    const id = String(vendorId || '').trim();
    const modal = $('dashboardRegionRidersModal');
    if (!id || !modal) return;
    dash.openVendorId = id;
    modal.dataset.ridersSource = 'coupang';
    if (!modal.dataset.ridersSort) modal.dataset.ridersSort = 'name';
    const search = $('dashboardRegionRidersSearch');
    if (search) search.value = '';
    paintCoupangRegionRiders(id);
    modal.hidden = false;
    document.body.classList.add('dashboard-week-modal-open');
    modal.querySelector('.dashboard-region-riders-modal__close')?.focus();
  }

  function coupangVendorFromRow(row) {
    if (!row) return '';
    const marked = String(row.getAttribute('data-dashboard-coupang-region') || '').trim();
    if (marked) return marked;
    const title = String(row.querySelector('.dashboard-baemin-region-name')?.getAttribute('title') || '')
      .replace(/\s*·\s*누르면 운행중 기사$/, '')
      .trim();
    const text = String(row.querySelector('.dashboard-baemin-region-name')?.textContent || '').trim();
    const hit = (dash.vendorMeta || []).find(item => {
      if (item.vendorName === title) return true;
      const label = dashboardRegionLabel(item.vendorName, item.portalAccount);
      return label === text || shortRegionLabel(item.vendorName) === text || dashboardRegionBase(item.vendorName) === text;
    });
    return hit?.vendorId || '';
  }

  async function openCoupangRiderDetail(vendorId, index) {
    const rider = dash.operatingByVendor?.[String(vendorId || '').trim()]?.riders?.[Number(index)];
    if (!rider) return;
    const opener = window.BremDriverDetailSearch?.openDriverMatch;
    if (typeof opener !== 'function') {
      toast('기사상세를 열 수 없습니다.');
      return;
    }
    await opener({
      name: rider.name,
      phone: rider.phone,
      coupangId: rider.matchKey || rider.courierId,
      matchKey: rider.matchKey
    });
  }

  function bindCoupangRegionRiders() {
    const card = $('dashboardCoupangCard');
    const host = $('dashboard');
    if (!card || card.dataset.regionRidersBound === '1') return;
    card.dataset.regionRidersBound = '1';
    card.addEventListener('click', event => {
      const row = event.target.closest('tbody tr');
      if (!row || !card.contains(row) || row.classList.contains('dashboard-baemin-compact-table__summary')) return;
      const vendorId = coupangVendorFromRow(row);
      if (!vendorId) return;
      openCoupangRegionRiders(vendorId);
    });
    card.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const row = event.target.closest?.('[data-dashboard-coupang-region]');
      if (!row || !card.contains(row)) return;
      event.preventDefault();
      openCoupangRegionRiders(row.getAttribute('data-dashboard-coupang-region'));
    });
    host?.addEventListener('click', event => {
      const riderBtn = event.target.closest('[data-dashboard-coupang-rider]');
      if (riderBtn) {
        void openCoupangRiderDetail(
          riderBtn.getAttribute('data-dashboard-coupang-rider'),
          riderBtn.getAttribute('data-dashboard-coupang-index')
        );
        return;
      }
      if (event.target.closest('[data-region-riders-close]')) dash.openVendorId = '';
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if ($('dashboardRegionRidersModal')?.dataset.ridersSource !== 'coupang') return;
      dash.openVendorId = '';
    });
    const modal = $('dashboardRegionRidersModal');
    modal?.addEventListener('input', event => {
      if (event.target?.id !== 'dashboardRegionRidersSearch') return;
      if (modal.dataset.ridersSource !== 'coupang' || !dash.openVendorId) return;
      paintCoupangRegionRiders(dash.openVendorId);
    });
    modal?.addEventListener('click', event => {
      const sortBtn = event.target.closest?.('[data-region-riders-sort]');
      if (!sortBtn || modal.dataset.ridersSource !== 'coupang' || !dash.openVendorId) return;
      modal.dataset.ridersSort = sortBtn.getAttribute('data-region-riders-sort') === 'calls' ? 'calls' : 'name';
      paintCoupangRegionRiders(dash.openVendorId);
    });
  }

  function renderTodayTable(regionRows, totals) {
    const nowPeak = currentCoupangPeakKey();
    const peakHeads = PEAK_ORDER.map(pt => {
      const current = pt === nowPeak;
      return `<th data-coupang-peak="${pt}" class="${current ? 'is-current' : ''}" title="${esc(PEAK_LABEL[pt])}">${esc(PEAK_LABEL_SHORT[pt])}${current ? ' <em>지금</em>' : ''}</th>`;
    }).join('');
    const summaryPeakCells = PEAK_ORDER.map(pt =>
      renderQuotaTagCell(totals.peaks[pt].completed, totals.peaks[pt].goal, {
        peak: pt,
        current: pt === nowPeak,
        upcoming: isUpcomingCoupangPeak(pt)
      })
    ).join('');
    const summaryRow = `<tr class="dashboard-baemin-compact-table__summary">
      <td><strong class="dashboard-baemin-region-name">합계</strong></td>
      <td>${esc(n(totals.drivingSum))}</td>
      ${summaryPeakCells}
      <td>${totals.rejectionRate == null ? '-' : `${esc(n(totals.rejectionRate))}%`}</td>
    </tr>`;
    const bodyRows = regionRows.map(region => {
      const peakCells = PEAK_ORDER.map(pt => {
        const peak = region.peaks[pt] || { goal: 0, completed: 0 };
        return renderQuotaTagCell(peak.completed, peak.goal, {
          peak: pt,
          current: pt === nowPeak,
          upcoming: isUpcomingCoupangPeak(pt)
        });
      }).join('');
      const fullName = String(region.vendorName || '').trim() || '-';
      const aria = dashboardRegionLabel(fullName, region.portalAccount);
      return `<tr class="dashboard-baemin-region-row" data-dashboard-coupang-region="${esc(region.vendorId)}" tabindex="0" role="button" aria-label="${esc(aria)} 운행중 기사">
        <td>${regionNameCell(fullName, region.portalAccount, '누르면 운행중 기사')}</td>
        <td>${esc(n(region.drivingCount))}</td>
        ${peakCells}
        <td>${region.rejectionRate == null ? '-' : `${esc(n(region.rejectionRate))}%`}</td>
      </tr>`;
    }).join('');
    return `<div class="dashboard-baemin-table-wrap dashboard-coupang-table-wrap">
      <table class="admin-table dashboard-baemin-compact-table dashboard-coupang-compact-table">
        <thead>
          <tr>
            <th>지역</th>
            <th>운행</th>
            ${peakHeads}
            <th>거절</th>
          </tr>
        </thead>
        <tbody>${summaryRow}${bodyRows}</tbody>
      </table>
    </div>`;
  }

  function renderWeekRegionTabs(vendors) {
    const bar = $('dashboardCoupangWeekRegionBar');
    if (!bar) return;
    const list = vendors || [];
    if (!list.length) {
      bar.hidden = true;
      bar.innerHTML = '';
      dash.weekVendorId = '';
      return;
    }
    if (!list.some(v => v.vendorId === dash.weekVendorId)) {
      dash.weekVendorId = list[0].vendorId;
    }
    bar.hidden = false;
    bar.innerHTML = list.map(v => {
      const active = v.vendorId === dash.weekVendorId ? ' is-active' : '';
      const full = String(v.vendorName || v.vendorId);
      return `<button type="button" class="baemin-region-tab${active}" data-coupang-week-vendor="${esc(v.vendorId)}" title="${esc(full)}" aria-pressed="${v.vendorId === dash.weekVendorId ? 'true' : 'false'}">${esc(dashboardRegionBase(full))}${branchTagHtml(full, v.portalAccount)}</button>`;
    }).join('');
    bar.querySelectorAll('[data-coupang-week-vendor]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.coupangWeekVendor || '';
        if (!id || id === dash.weekVendorId) return;
        dash.weekVendorId = id;
        renderWeekRegionTabs(list);
        renderWeekRowsForVendor(id);
      });
    });
  }

  function renderWeekRowsForVendor(vendorId) {
    const rowsEl = $('dashboardCoupangWeekRows');
    const summaryEl = $('dashboardCoupangWeekSummary');
    if (!rowsEl || !dash.weekCache || !dash.weekRange) return;
    const vendor = (dash.weekCache.vendors || []).find(v => v.vendorId === vendorId);
    const regionName = vendor?.vendorName || vendorId;
    const regionAccount = vendor?.portalAccount || '';
    const byDate = dash.weekCache.byVendor?.[vendorId] || {};
    const dates = listDatesInclusive(dash.weekRange.fromDate, dash.weekRange.toDate);
    if (!dates.length) {
      rowsEl.innerHTML = '<tr><td colspan="8" class="form-help">이번주 조회 기간이 없습니다.</td></tr>';
      if (summaryEl) summaryEl.textContent = '조회 기간 없음';
      return;
    }
    let filled = 0;
    rowsEl.innerHTML = dates.map(date => {
      const day = byDate[date];
      if (day) filled += 1;
      const peaks = day?.peaks || emptyPeaks();
      const nowPeak = currentCoupangPeakKey();
      const peakCells = PEAK_ORDER.map(pt =>
        renderQuotaTagCell(peaks[pt]?.completed || 0, peaks[pt]?.goal || 0, {
          peak: pt,
          current: pt === nowPeak,
          upcoming: isUpcomingCoupangPeak(pt, date)
        })
      ).join('');
      const rej = day?.rejectionRate;
      return `<tr>
        <td>${regionNameCell(regionName, regionAccount)}</td>
        <td class="dashboard-baemin-date-cell" title="${esc(date)}">${esc(formatDeliveryDateWithWeekday(date))}</td>
        ${peakCells}
        <td>${rej == null ? '-' : `${esc(n(rej))}%`}</td>
      </tr>`;
    }).join('');
    if (summaryEl) {
      summaryEl.textContent = `${dashboardRegionLabel(regionName, regionAccount)} · ${dash.weekRange.fromDate}(수) ~ ${dash.weekRange.toDate}(화) · ${filled}/${dates.length}일`;
    }
    persistWeekCache();
  }

  async function loadWeekQuota(vendorsHint = []) {
    const weekRange = thisWeekWedToToday();
    const weekEnd = dp()?.weekEndKey
      ? dp().weekEndKey(weekRange.weekStart)
      : addDaysKey(weekRange.weekStart, 6);
    // 조회는 수~오늘, 표는 수~화 7일(안 온 날은 '대기')
    dash.weekRange = { ...weekRange, toDate: weekEnd };
    const summaryEl = $('dashboardCoupangWeekSummary');
    const rowsEl = $('dashboardCoupangWeekRows');
    if (summaryEl) summaryEl.textContent = `${weekRange.fromDate} ~ ${weekRange.toDate} · 불러오는 중…`;

    // 주간 API(collect_date=수요일) + 일별 피크(수~오늘) — 주간 미수집이어도 오늘 피크로 채움
    const [weeklyRes, peakRes] = await Promise.all([
      adminApi(
        `/api/admin/coupang/items?sourceMenu=weekly_performance&fromDate=${encodeURIComponent(weekRange.weekStart)}&toDate=${encodeURIComponent(weekEnd)}`
      ),
      adminApi(
        `/api/admin/coupang/items?sourceMenu=peak_realtime&fromDate=${encodeURIComponent(weekRange.fromDate)}&toDate=${encodeURIComponent(weekRange.toDate)}`
      )
    ]);

    if (!weeklyRes.ok && !peakRes.ok) {
      if (rowsEl) rowsEl.innerHTML = `<tr><td colspan="8" class="form-help">${esc(weeklyRes.message || peakRes.message || '주간 조회 실패')}</td></tr>`;
      if (summaryEl) summaryEl.textContent = weeklyRes.message || peakRes.message || '주간 조회 실패';
      return;
    }

    const byVendor = {};
    const vendorMap = new Map();
    // 1) 주간 달성(있으면 우선)
    (weeklyRes.ok ? weeklyRes.items || [] : []).forEach(it => {
      absorbWeekPeakItem(byVendor, vendorMap, it, weekRange);
    });
    // 2) 일별 피크로 빈 날·빈 피크 보완 (주간 수집 안 된 경우 핵심)
    (peakRes.ok ? peakRes.items || [] : []).forEach(it => {
      const p = it.parsed_json || {};
      const vid = String(p.vendorId || it.vendor_id || '').trim();
      const date = String(p.date || it.collect_date || '').slice(0, 10);
      if (!vid || !date || date < weekRange.fromDate || date > weekRange.toDate) return;
      const name = String(p.vendorName || it.vendor_name || vid);
      const acct = coupangPortalAccount(p, it);
      if (!vendorMap.has(vid)) {
        vendorMap.set(vid, { vendorName: name, portalAccount: acct });
      } else {
        const cur = vendorMap.get(vid);
        if (cur && typeof cur === 'object' && acct && !cur.portalAccount) cur.portalAccount = acct;
      }
      if (!byVendor[vid]) byVendor[vid] = {};
      if (!byVendor[vid][date]) {
        byVendor[vid][date] = { peaks: emptyPeaks(), rejectionRate: null };
      }
      const day = byVendor[vid][date];
      const pt = String(p.peakType || '').toUpperCase();
      if (!PEAK_ORDER.includes(pt)) return;
      const peak = day.peaks[pt];
      // 주간에서 이미 채워진 피크는 유지
      if (peak.has && (peak.goal > 0 || peak.completed > 0)) return;
      peak.goal = Number(p.goalCount) || 0;
      peak.completed = Number(p.completedCount) || 0;
      peak.has = true;
      if (p.rejectionRate != null && day.rejectionRate == null) {
        day.rejectionRate = toRejectionPercent(p.rejectionRate);
      }
    });

    let vendors = Array.from(vendorMap.entries()).map(([vendorId, info]) => {
      if (info && typeof info === 'object') {
        return {
          vendorId,
          vendorName: String(info.vendorName || vendorId),
          portalAccount: String(info.portalAccount || '')
        };
      }
      return { vendorId, vendorName: String(info || vendorId), portalAccount: '' };
    });
    if (!vendors.length && vendorsHint.length) vendors = vendorsHint.slice();
    // 같은 지역에 밴더ID가 여러 개면(구ID/신ID) 주간 완료합계가 큰 최신 밴더만 남긴다.
    const weekVendorScore = (vendor) => {
      const days = byVendor[vendor.vendorId] || {};
      let completed = 0;
      let goal = 0;
      Object.values(days).forEach(day => {
        PEAK_ORDER.forEach(pt => {
          completed += Number(day.peaks?.[pt]?.completed) || 0;
          goal += Number(day.peaks?.[pt]?.goal) || 0;
        });
      });
      const active = completed > 0 ? 1 : 0;
      return active * 1e12 + completed * 1e6 + goal * 1e3 + Object.keys(days).length;
    };
    vendors = dedupeRegionRows(vendors, weekVendorScore);
    vendors.sort((a, b) => String(a.vendorName).localeCompare(String(b.vendorName), 'ko'));
    dash.weekCache = { vendors, byVendor, weekRange };
    renderWeekRegionTabs(vendors);
    if (!vendors.length) {
      if (rowsEl) rowsEl.innerHTML = '<tr><td colspan="8" class="form-help">이번주 할당 데이터가 없습니다. 쿠팡 밴더현황에서 주간·일별 수집 후 다시 조회하세요.</td></tr>';
      if (summaryEl) summaryEl.textContent = '주간 데이터 없음';
      return;
    }
    renderWeekRowsForVendor(dash.weekVendorId || vendors[0].vendorId);
  }

  async function queryDashboardCoupangLive(options = {}) {
    const silent = options.silent === true;
    const mount = $('dashboardCoupangCard');
    const summary = $('dashboardCoupangLiveSummary');
    const appliedEl = $('dashboardCoupangAppliedTime');
    const btn = $('dashboardCoupangLiveQueryBtn');
    const card = $('dashboardCoupangLiveCard');
    if (!mount) return;
    bindDashboardCardOnce();
    if (dash.busy) return;
    dash.busy = true;

    const hadTable = Boolean(mount.querySelector('table'));
    if (!silent) {
      btn?.classList.add('is-loading');
      if (btn) btn.textContent = '조회 중…';
      if (!hadTable && summary) summary.textContent = '오늘 피크·운행중 불러오는 중…';
      else card?.classList.add('is-soft-refreshing');
    } else {
      card?.classList.add('is-soft-refreshing');
    }

    try {
      const today = todayBusinessKey();
      const queriedAt = new Date();

      const [peakRes, vendorRes, riderRes] = await Promise.all([
        adminApi(`/api/admin/coupang/items?sourceMenu=peak_realtime&collectDate=${encodeURIComponent(today)}`),
        adminApi(`/api/admin/coupang/items?sourceMenu=vendor_info&collectDate=${encodeURIComponent(today)}`),
        adminApi(`/api/admin/coupang/items?sourceMenu=rider_daily&collectDate=${encodeURIComponent(today)}`)
      ]);

      if (!peakRes.ok && !vendorRes.ok) {
        const msg = peakRes.message || vendorRes.message || '조회 실패';
        // 자동갱신 실패 시 기존 표 유지 (0으로 리셋 금지)
        if (!silent) {
          mount.innerHTML = `<p class="form-help">${esc(msg)}</p>`;
          if (summary) summary.textContent = msg;
          toast(msg);
        }
        return;
      }

      const vendorById = new Map();
      (vendorRes.items || []).forEach(it => {
        const p = it.parsed_json || {};
        const vid = String(p.vendorId || it.vendor_id || '').trim();
        if (!vid) return;
        const row = {
          vendorId: vid,
          vendorName: String(p.vendorName || it.vendor_name || vid),
          portalAccount: '',
          drivingCount: Number(p.riderOnLineCount) || 0,
          riderTotalCount: Number(p.riderTotalCount) || 0,
          rejectionRate: p.rejectionRate == null ? null : toRejectionPercent(p.rejectionRate),
          peaks: emptyPeaks()
        };
        rememberPortalAccount(row, p, it);
        vendorById.set(vid, row);
      });

      (peakRes.items || []).forEach(it => {
        const p = it.parsed_json || {};
        const vid = String(p.vendorId || it.vendor_id || '').trim();
        if (!vid) return;
        if (!vendorById.has(vid)) {
          vendorById.set(vid, {
            vendorId: vid,
            vendorName: String(p.vendorName || it.vendor_name || vid),
            portalAccount: '',
            drivingCount: 0,
            riderTotalCount: 0,
            rejectionRate: null,
            peaks: emptyPeaks()
          });
        }
        const row = vendorById.get(vid);
        if (p.vendorName) row.vendorName = String(p.vendorName);
        rememberPortalAccount(row, p, it);
        const pt = String(p.peakType || '').toUpperCase();
        if (!PEAK_ORDER.includes(pt)) return;
        row.peaks[pt].goal += Number(p.goalCount) || 0;
        row.peaks[pt].completed += Number(p.completedCount) || 0;
        row.peaks[pt].has = true;
      });

      const viewIds = [...new Set([
        ...(peakRes.viewVendorIds || []),
        ...(vendorRes.viewVendorIds || [])
      ].map(id => String(id || '').trim()).filter(Boolean))];
      const assigned = assignedCoupangIds();
      const allowIds = viewIds.length ? viewIds : assigned;
      let regionRows = dedupeRegionRows(Array.from(vendorById.values()), todayRowActivityScore)
        .sort((a, b) => String(a.vendorName).localeCompare(String(b.vendorName), 'ko'));
      if (allowIds.length) {
        const allow = new Set(allowIds);
        regionRows = regionRows.filter(row => allow.has(String(row.vendorId || '').trim()));
      } else if (!isCoupangManagerRole()) {
        regionRows = [];
      }

      if (!regionRows.length) {
        if (!silent) {
          const viewIds = peakRes.viewVendorIds || vendorRes.viewVendorIds || [];
          const canManage = Boolean(peakRes.canManageRegions || vendorRes.canManageRegions);
          const emptyMsg = (!canManage && !(viewIds || []).length)
            ? '계정에 배정된 쿠팡 지역이 없습니다. 대표/총괄에게 지역 배정을 요청하세요.'
            : '오늘 피크·지역 수집 데이터가 없습니다. 쿠팡 밴더현황에서 오늘 수집 또는 자동순회를 실행하세요.';
          mount.innerHTML = `<p class="form-help">${esc(emptyMsg)}</p>`;
          if (summary) summary.textContent = emptyMsg;
        }
        return;
      }

      const totals = {
        drivingSum: 0,
        rejectionRateSum: 0,
        rejectionRateN: 0,
        rejectionRate: null,
        peaks: emptyPeaks()
      };
      regionRows.forEach(r => {
        totals.drivingSum += r.drivingCount;
        if (r.rejectionRate != null) {
          totals.rejectionRateSum += r.rejectionRate;
          totals.rejectionRateN += 1;
        }
        PEAK_ORDER.forEach(pt => {
          totals.peaks[pt].goal += r.peaks[pt].goal;
          totals.peaks[pt].completed += r.peaks[pt].completed;
        });
      });
      if (totals.rejectionRateN > 0) {
        totals.rejectionRate = Math.round((totals.rejectionRateSum / totals.rejectionRateN) * 10) / 10;
      }

      const nextActivity = Number(totals.drivingSum || 0)
        + PEAK_ORDER.reduce((sum, pt) => sum + Number(totals.peaks[pt]?.completed || 0), 0);
      const itemCount = (peakRes.items || []).length + (vendorRes.items || []).length;
      const prevActivity = Number(dash.lastActivity || 0);
      // 자동갱신: 이전 숫자가 있는데 빈/0 응답이면 표 유지 (깜빡이며 0 되는 것 방지)
      if (silent && hadTable && prevActivity > 0 && (nextActivity <= 0 || itemCount <= 0)) {
        return;
      }

      const operating = coupangOperatingForRows(regionRows, Array.from(vendorById.values()), riderRes.ok ? riderRes.items || [] : []);
      dash.operatingByVendor = operating.byVendor;
      dash.vendorMeta = regionRows.map(row => ({
        vendorId: String(row.vendorId || '').trim(),
        vendorName: String(row.vendorName || '').trim(),
        portalAccount: String(row.portalAccount || '').trim()
      }));
      if (dash.openVendorId && $('dashboardRegionRidersModal')?.dataset.ridersSource === 'coupang' && !$('dashboardRegionRidersModal')?.hidden) {
        paintCoupangRegionRiders(dash.openVendorId);
      }

      if (appliedEl) {
        appliedEl.innerHTML = `기준일 ${esc(today)}<span class="dashboard-baemin-queried-at"> · 자동조회 ${esc(formatDateTimeLabel(queriedAt))}</span>`;
      }
      mount.innerHTML = renderTodayTable(regionRows, totals);
      markCurrentCoupangPeaks();
      const summaryText = `오늘 ${today} · 지역 ${regionRows.length}곳 · 운행중 ${n(totals.drivingSum)}명 · 피크 할당 대비 · 2분마다 자동 조회`;
      if (summary) summary.textContent = summaryText;
      dash.lastActivity = nextActivity;
      dash.lastVendorIds = regionRows.map(r => String(r.vendorId || '').trim()).filter(Boolean);
      persistTodayCache();
      if (!silent || !dash.weekCache) {
        void loadWeekQuota(regionRows.map(r => ({
          vendorId: r.vendorId,
          vendorName: r.vendorName,
          portalAccount: r.portalAccount || ''
        })));
      }
      if (!silent) {
        toast(`오늘 쿠팡 할당 · 운행중 ${n(totals.drivingSum)}명 · 지역 ${regionRows.length}곳`);
      }
    } finally {
      dash.busy = false;
      card?.classList.remove('is-soft-refreshing');
      if (!silent) {
        btn?.classList.remove('is-loading');
        if (btn) btn.textContent = '실시간 조회';
      } else if (btn && !btn.classList.contains('is-loading')) {
        btn.textContent = '실시간 조회';
      }
    }
  }

  function stopDashboardCoupangLivePoll() {
    if (dash.pollTimer) {
      clearInterval(dash.pollTimer);
      dash.pollTimer = null;
    }
    if (dash.peakMarkTimer) {
      clearInterval(dash.peakMarkTimer);
      dash.peakMarkTimer = null;
    }
  }

  function startDashboardCoupangLivePoll() {
    stopDashboardCoupangLivePoll();
    const POLL_MS = 2 * 60 * 1000;
    dash.pollTimer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const dashboard = $('dashboard');
      if (!dashboard || !dashboard.classList.contains('active')) return;
      markCurrentCoupangPeaks();
      void queryDashboardCoupangLive({ silent: true });
    }, POLL_MS);
    if (dash.peakMarkTimer) clearInterval(dash.peakMarkTimer);
    dash.peakMarkTimer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      markCurrentCoupangPeaks();
    }, 30 * 1000);
  }

  const DASHBOARD_CACHE_KEY = 'brem_dashboard_coupang_cache_v10';

  function readDashboardCache() {
    try { return JSON.parse(localStorage.getItem(DASHBOARD_CACHE_KEY) || 'null'); } catch { return null; }
  }
  function saveDashboardCache(data) {
    try { localStorage.setItem(DASHBOARD_CACHE_KEY, JSON.stringify(data)); } catch { /* ignore */ }
  }
  function mergeDashboardCache(patch) {
    const prev = readDashboardCache() || {};
    saveDashboardCache({ ...prev, ...patch, savedAt: Date.now() });
  }

  function getSessionAccount() {
    return window.BremStorage?.auth?.getAdminSessionAccount?.() || null;
  }

  function currentAccountId() {
    return String(getSessionAccount()?.id || '').trim();
  }

  function assignedCoupangIds() {
    return [...new Set((getSessionAccount()?.coupangVendorIds || [])
      .map(id => String(id || '').trim())
      .filter(Boolean))];
  }

  function isCoupangManagerRole() {
    const role = String(getSessionAccount()?.role || '').toLowerCase();
    return role === 'ceo' || role === 'operator' || role === 'director';
  }

  /** 계정+배정 지역 키. 배정이 바뀌면 이전 전체 표 캐시를 쓰지 않는다. */
  function buildCoupangScopeKey(options = {}) {
    const account = getSessionAccount();
    const accountId = String(options.accountId || account?.id || 'anon');
    const rawIds = options.viewVendorIds != null
      ? options.viewVendorIds
      : assignedCoupangIds();
    const ids = [...new Set((rawIds || []).map(id => String(id || '').trim()).filter(Boolean))]
      .sort()
      .join('|');
    return `acct:${accountId}:v:${ids || (isCoupangManagerRole() ? 'all' : 'none')}`;
  }

  /** 같은 계정 + 배정 지역 밖이 없는 캐시만 즉시 표시 */
  function isCacheAllowedForSession(cache) {
    if (!cache || !cache.panelsHtml) return false;
    const accountId = currentAccountId();
    if (!accountId) return false;
    if (cache.accountId && cache.accountId !== accountId) return false;
    if (!cache.accountId && !(cache.scopeKey && String(cache.scopeKey).startsWith(`acct:${accountId}:`))) {
      return false;
    }

    const assigned = assignedCoupangIds();
    if (assigned.length) {
      const allowed = new Set(assigned);
      const cachedIds = (Array.isArray(cache.vendorIds) ? cache.vendorIds : [])
        .map(id => String(id || '').trim())
        .filter(Boolean);
      if (!cachedIds.length) return false;
      if (cachedIds.some(id => !allowed.has(id))) return false;
      return true;
    }
    return isCoupangManagerRole();
  }

  function purgeLegacyCoupangCaches() {
    [
      'brem_dashboard_coupang_cache',
      'brem_dashboard_coupang_cache_v2',
      'brem_dashboard_coupang_cache_v3',
      'brem_dashboard_coupang_cache_v4',
      'brem_dashboard_coupang_cache_v5',
      'brem_dashboard_coupang_cache_v6',
      'brem_dashboard_coupang_cache_v7'
    ].forEach(key => {
      try { localStorage.removeItem(key); } catch { /* ignore */ }
    });
  }

  // 로그인·대시보드 진입 즉시: 이 계정의 마지막 숫자부터 표시 → 뒤에서 조용히 갱신
  function paintDashboardCacheInstant() {
    purgeLegacyCoupangCaches();
    const cache = readDashboardCache();
    if (!isCacheAllowedForSession(cache)) {
      // 다른 계정 캐시만 제거. 같은 계정 스냅샷이 없으면 빈 안내만 (네트워크 올 때까지)
      const accountId = currentAccountId();
      if (cache?.accountId && accountId && cache.accountId !== accountId) {
        try { localStorage.removeItem(DASHBOARD_CACHE_KEY); } catch { /* ignore */ }
      }
      const mount = $('dashboardCoupangCard');
      if (mount && !mount.querySelector('table')) {
        mount.innerHTML = '<p class="form-help">마지막 현황 불러오는 중…</p>';
      }
      return false;
    }

    const mount = $('dashboardCoupangCard');
    if (mount && cache.panelsHtml) {
      mount.innerHTML = cache.panelsHtml;
      const drive = String(cache.summaryText || '').match(/운행중\s*([\d,]+)/);
      dash.lastActivity = Number(cache.activityScore || 0)
        || (drive ? Number(String(drive[1]).replace(/,/g, '')) || 0 : 0)
        || dash.lastActivity
        || 1;
      const summary = $('dashboardCoupangLiveSummary');
      if (summary && cache.summaryText) summary.textContent = `${cache.summaryText} · 최신 갱신 중…`;
      const appliedEl = $('dashboardCoupangAppliedTime');
      if (appliedEl && cache.appliedHtml) appliedEl.innerHTML = cache.appliedHtml;
    }

    const weekRows = $('dashboardCoupangWeekRows');
    if (weekRows && cache.weekRowsHtml) {
      weekRows.innerHTML = cache.weekRowsHtml;
      const weekSummary = $('dashboardCoupangWeekSummary');
      if (weekSummary && cache.weekSummaryText) {
        weekSummary.textContent = `${cache.weekSummaryText} · 최신 갱신 중…`;
      }
    }
    restoreCoupangOperatingFromCache(cache);
    markCurrentCoupangPeaks();
    return true;
  }

  function persistTodayCache() {
    const mount = $('dashboardCoupangCard');
    const summary = $('dashboardCoupangLiveSummary');
    const appliedEl = $('dashboardCoupangAppliedTime');
    if (!mount?.querySelector('table')) return;
    const accountId = currentAccountId();
    if (!accountId) return;
    mergeDashboardCache({
      accountId,
      scopeKey: buildCoupangScopeKey(),
      panelsHtml: mount.innerHTML,
      summaryText: summary ? String(summary.textContent || '').replace(/\s*·\s*최신 갱신 중…$/, '') : '',
      appliedHtml: appliedEl ? appliedEl.innerHTML : '',
      activityScore: Number(dash.lastActivity || 0),
      vendorIds: Array.isArray(dash.lastVendorIds) ? dash.lastVendorIds : [],
      operatingByVendor: dash.operatingByVendor || {},
      vendorMeta: Array.isArray(dash.vendorMeta) ? dash.vendorMeta : []
    });
  }

  function persistWeekCache() {
    const weekRows = $('dashboardCoupangWeekRows');
    const weekSummary = $('dashboardCoupangWeekSummary');
    if (!weekRows?.querySelector('.dashboard-baemin-qcell')) return;
    const accountId = currentAccountId();
    if (!accountId) return;
    mergeDashboardCache({
      accountId,
      scopeKey: buildCoupangScopeKey(),
      weekRowsHtml: weekRows.innerHTML,
      weekSummaryText: weekSummary
        ? String(weekSummary.textContent || '').replace(/\s*·\s*최신 갱신 중…$/, '')
        : ''
    });
  }

  // 캐시 즉시 페인팅 → 백그라운드 조용히 재조회
  function renderDashboardCard(options = {}) {
    bindDashboardCardOnce();
    paintDashboardCacheInstant();
    const silent = options.silent !== false;
    // 대시보드 재렌더마다 조회하면 렉이 생긴다 — 캐시 먼저 그리고 60초 간격으로만 재조회.
    if (silent && Date.now() - (dash.lastQueryAt || 0) < 60 * 1000) return;
    dash.lastQueryAt = Date.now();
    void queryDashboardCoupangLive({ silent });
  }

  // ── 로컬 세션서버(3940) 제어: 배민 BIZ와 동일한 방식 ──
  async function callLocal(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || 120000);
    try {
      const res = await fetch(`${LOCAL_BASE}${path}`, {
        method: options.method || 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: options.body != null ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
        cache: 'no-store',
        mode: 'cors'
      });
      clearTimeout(timer);
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, status: res.status, message: payload.message || payload.error || `요청 실패 (${res.status})`, ...payload };
      return { ok: true, ...payload };
    } catch (e) {
      clearTimeout(timer);
      return { ok: false, message: e.message || '로컬 서버 연결 실패' };
    }
  }

  function renderLocalStatus() {
    const el = $('coupangLocalStatus');
    if (!el) return;
    if (!local.running) {
      el.textContent = '로컬 세션서버(3940): 꺼짐 — 바탕화면 [BREM-배민쿠팡-통합세션서버.bat]을 실행하세요.';
      return;
    }
    const authState = local.authState || (local.hasToken ? 'ok' : 'authRequired');
    const authLabel = local.authStateLabel
      || (authState === 'ok' ? '정상' : (authState === 'recovering' ? '복구 중' : '로그인 필요'));
    const parts = [`로컬 세션서버: 실행 중 · 세션 ${authLabel}`];
    if (authState === 'recovering') {
      parts.push(local.authRequiredReason || '네이버 OTP 복구 중…');
    } else if (local.hasToken) {
      parts.push(`로그인: 완료${local.tokenSource ? ` (토큰:${local.tokenSource})` : ''}`);
    } else if (local.seenAnyAuthHeader) {
      parts.push('로그인: 필요 (토큰 만료 · 네이버 OTP 복구/다시 로그인)');
    } else {
      parts.push('로그인: 필요 (브라우저 열기 → 대시보드 열기)');
    }
    if (local.vendorCount) parts.push(`매장 ${local.vendorCount}개 감지`);
    if (local.collecting) parts.push('수집 중…');
    if (local.second) {
      const second = local.second;
      parts.push(`3941 ${second.accountLabel || second.accountId || 'cmp119'}: ${second.hasToken ? '로그인 완료' : (second.ok ? '로그인 필요' : '꺼짐')}`);
    }
    el.textContent = parts.join('  |  ');
  }

  function renderLoopStatus() {
    const el = $('coupangStatusLoopStatus');
    if (!el) return;
    const loop = local.loop || {};
    if (!local.running) { el.textContent = '자동순회: 로컬 세션서버 꺼짐'; return; }
    if (loop.active) {
      const bits = [`실행 중 · ${loop.round || 0}회차`];
      if (loop.message) bits.push(loop.message);
      if (loop.lastError) bits.push(`오류: ${loop.lastError}`);
      el.textContent = `자동순회: ${bits.join(' · ')}`;
    } else {
      el.textContent = `자동순회: 중지됨${loop.message ? ' — ' + loop.message : ''}`;
    }
  }

  function updateLocalButtons() {
    const openBtn = $('coupangOpenBrowserBtn');
    const collectBtn = $('coupangCollectBtn');
    const weekBtn = $('coupangCollectWeekBtn');
    const loopStart = $('coupangStatusLoopStartBtn');
    const loopStop = $('coupangStatusLoopStopBtn');
    const loop = local.loop || {};
    const busy = local.collecting || Boolean(loop.active);
    if (openBtn) openBtn.disabled = !local.running || busy;
    if (collectBtn) collectBtn.disabled = !local.running || !local.hasToken || busy;
    if (weekBtn) weekBtn.disabled = !local.running || !local.hasToken || busy;
    if (loopStart) loopStart.disabled = !local.running || !local.hasToken || Boolean(loop.active);
    if (loopStop) loopStop.disabled = !local.running || !loop.active;
  }

  async function refreshLocalStatus() {
    const h = await callLocal('/health', { timeoutMs: 2500 });
    local.running = Boolean(h.ok);
    local.hasToken = Boolean(h.hasToken);
    local.vendorCount = Number(h.vendorCount || 0);
    local.collecting = Boolean(h.collecting);
    local.loop = h.statusLoop || {};
    local.tokenSource = String(h.tokenSource || '');
    local.seenAnyAuthHeader = Boolean(h.seenAnyAuthHeader);
    local.authState = h.authState || null;
    local.authStateLabel = h.authStateLabel || '';
    local.authRequiredReason = h.authRequiredReason || '';
    try {
      const second = await fetch('http://127.0.0.1:3941/health', { cache: 'no-store', mode: 'cors', signal: AbortSignal.timeout(2000) });
      const payload = await second.json().catch(() => ({}));
      local.second = { ok: second.ok, ...payload };
    } catch {
      local.second = { ok: false };
    }
    renderLocalStatus();
    renderLoopStatus();
    updateLocalButtons();
  }

  async function openBrowser() {
    await refreshLocalStatus();
    if (!local.running) {
      toast('로컬 세션서버(3940)가 꺼져 있어요. 바탕화면 통합 세션서버 bat을 먼저 실행하세요.');
      return;
    }
    toast('쿠팡 브라우저를 엽니다…');
    const r = await callLocal('/browser/open', { method: 'POST', timeoutMs: 60000 });
    await refreshLocalStatus();
    toast(r.ok ? '브라우저를 열었습니다. 로그인 후 대시보드를 한 번 여세요.' : (r.message || '브라우저 열기 실패'));
  }

  async function runCollect() {
    await refreshLocalStatus();
    if (!local.running) { toast('로컬 세션서버(3940)가 꺼져 있어요.'); return; }
    if (!local.hasToken) { toast('먼저 [브라우저 열기]로 로그인 후 대시보드를 한 번 여세요.'); return; }
    if (local.collecting) { toast('이미 수집 중입니다.'); return; }
    local.collecting = true;
    updateLocalButtons();
    renderLocalStatus();
    toast('쿠팡 데이터 수집 중… (몇 분 소요)');
    const r = await callLocal('/collect', { method: 'POST', body: {}, timeoutMs: 300000 });
    await refreshLocalStatus();
    if (!r.ok) { toast(r.message || '수집 실패'); return; }
    const s = r.summary || {};
    const total = (s.peak_realtime || 0) + (s.weekly_performance || 0) + (s.vendor_info || 0) + (s.rider_daily || 0);
    toast(`수집 완료 · 피크 ${s.peak_realtime || 0} · 주간 ${s.weekly_performance || 0} · 지역 ${s.vendor_info || 0} · 라이더 ${s.rider_daily || 0}`);
    if (total === 0) {
      const tableEl = $('coupangStatusTable');
      if (tableEl) {
        const errs = (s.errors || []).map(e => `<li>${esc(e)}</li>`).join('');
        const diag = (s.diag || []).map(e => `<li>${esc(e)}</li>`).join('');
        const samples = (r.apiSamples || []).map(e => `<li><code>${esc(e)}</code></li>`).join('');
        tableEl.innerHTML = `
          <div class="form-help" style="line-height:1.7">
            <p><strong>수집 결과가 0건입니다.</strong> 아래 진단을 확인하세요(그대로 복사해 알려주면 매핑을 고칩니다).</p>
            ${errs ? `<p><strong>오류</strong><ul>${errs}</ul></p>` : ''}
            ${diag ? `<p><strong>API 상태</strong><ul>${diag}</ul></p>` : ''}
            ${samples ? `<p><strong>브라우저가 실제 호출한 API 경로(샘플)</strong><ul>${samples}</ul></p>` : '<p>브라우저에서 쿠팡 대시보드 각 메뉴(피크/요일별/지역/라이더)를 한 번씩 연 뒤 다시 수집하세요.</p>'}
          </div>`;
      }
      return;
    }
    await loadConfig();
    await loadItems();
    void renderDashboardCard({ silent: true });
  }

  async function collectWeek() {
    await refreshLocalStatus();
    if (!local.running) { toast('로컬 세션서버(3940)가 꺼져 있어요.'); return; }
    if (!local.hasToken) { toast('먼저 [브라우저 열기]로 로그인 후 대시보드를 한 번 여세요.'); return; }
    if (local.collecting || local.loop?.active) { toast('이미 수집 중입니다.'); return; }
    const weekStart = currentWeekStart();
    const rangeLabel = dp()?.formatWednesdayWeekRangeLong
      ? dp().formatWednesdayWeekRangeLong(weekStart)
      : weekStart;
    local.collecting = true;
    updateLocalButtons();
    renderLocalStatus();
    toast(`${rangeLabel} 수집 중… (라이더/지역 하루씩, 몇 분 소요)`);
    const r = await callLocal('/collect', {
      method: 'POST',
      body: { weekStartDate: weekStart, fullWeek: true, includeRider: true },
      timeoutMs: 600000
    });
    await refreshLocalStatus();
    if (!r.ok) { toast(r.message || '주간 수집 실패'); return; }
    const s = r.summary || {};
    const days = (r.dates || []).join(', ');
    toast(`주간 수집 완료 · ${rangeLabel} · ${(r.dates || []).length}일(${days}) · 지역 ${s.vendor_info || 0} · 라이더 ${s.rider_daily || 0}`);
    // 조회일을 주 시작일로 맞춰 바로 확인 가능하게
    const dateInput = $('coupangStatusDate');
    if (dateInput && weekStart) dateInput.value = weekStart;
    state.activeMenu = 'rider_daily';
    renderMenuBar();
    await loadConfig();
    await loadItems();
    void renderDashboardCard({ silent: true });
  }

  async function startLoop() {
    await refreshLocalStatus();
    if (!local.running) { toast('로컬 세션서버(3940)가 꺼져 있어요.'); return; }
    if (!local.hasToken) { toast('먼저 [브라우저 열기]로 로그인 후 대시보드를 한 번 여세요.'); return; }
    const r = await callLocal('/status-loop/start', { method: 'POST', body: {}, timeoutMs: 15000 });
    if (r.statusLoop) local.loop = r.statusLoop;
    toast(r.ok ? '자동순회를 시작했습니다. (매 회차 대시보드+라이더 퍼포먼스 · 약 30초 주기)' : (r.message || '자동순회 시작 실패'));
    renderLoopStatus();
    updateLocalButtons();
  }

  async function stopLoop() {
    const r = await callLocal('/status-loop/stop', { method: 'POST', body: {}, timeoutMs: 10000 });
    if (r.statusLoop) local.loop = r.statusLoop;
    toast(r.ok ? '자동순회를 중지했습니다.' : (r.message || '자동순회 중지 실패'));
    renderLoopStatus();
    updateLocalButtons();
  }

  function startLocalPoll() {
    if (localPollTimer) return;
    // 쿠팡현황 메뉴를 벗어나면 폴러를 끈다 (예전엔 5초 폴링이 계속 살아 있었다)
    localPollTimer = setInterval(() => {
      const sec = document.getElementById('coupang-status');
      if (!sec || !sec.classList.contains('active')) {
        clearInterval(localPollTimer);
        localPollTimer = null;
        return;
      }
      void refreshLocalStatus();
    }, 5000);
  }

  function bindOnce(id, handler) {
    const btn = $(id);
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = '1';
      btn.addEventListener('click', handler);
    }
  }

  async function refresh() {
    renderMenuBar();
    bindOnce('coupangOpenBrowserBtn', () => void openBrowser());
    bindOnce('coupangCollectBtn', () => void runCollect());
    bindOnce('coupangCollectWeekBtn', () => void collectWeek());
    bindOnce('coupangStatusLoopStartBtn', () => void startLoop());
    bindOnce('coupangStatusLoopStopBtn', () => void stopLoop());
    bindOnce('coupangStatusPrevWeekBtn', () => shiftWeek(-7));
    bindOnce('coupangStatusNextWeekBtn', () => shiftWeek(7));
    startLocalPoll();
    void refreshLocalStatus();
    const weekInput = $('coupangStatusWeekDate');
    if (weekInput && !weekInput.value) {
      weekInput.value = dp() ? dp().weekStartKey() : new Date().toISOString().slice(0, 10);
    }
    setWeekLabel();
    renderWeekPreview();
    const dateInput = $('coupangStatusDate');
    if (dateInput && !dateInput.value) {
      const kst = new Date(Date.now() + 9 * 3600 * 1000);
      if (kst.getUTCHours() < 6) kst.setUTCDate(kst.getUTCDate() - 1);
      dateInput.value = kst.toISOString().slice(0, 10);
    }
    const btn = $('coupangStatusLoadBtn');
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = '1';
      btn.addEventListener('click', () => void loadItems());
    }
    await loadConfig();
    await loadItems();
    state.loaded = true;
  }

  window.BremCoupangStatusAdmin = {
    refresh,
    renderDashboardCard,
    refreshDashboardCard: renderDashboardCard,
    onWeekPicked
  };
})();
