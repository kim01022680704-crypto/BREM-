/**
 * 쿠팡이츠 수집 소스 정의 + 응답 → 저장행 매핑 (순수 함수)
 * 라이브 디스커버리(2026-07)에서 확인한 partner.coupangeats.com API 형태 기준.
 * 인증은 Bearer JWT (Authorization 헤더). 값은 소수점으로 오기도 함(쿠팡 가중치).
 */

const COUPANG_ORIGIN = 'https://partner.coupangeats.com';
const COUPANG_API_BASE = `${COUPANG_ORIGIN}/bff/api`;

// 쿠팡 peakType ↔ 한글 라벨 (아침/점심피크/점심논피크/저녁피크/저녁논피크)
const PEAK_LABELS = {
  MORNING: '아침',
  LUNCH: '점심피크',
  POST_LUNCH: '점심논피크',
  DINNER: '저녁피크',
  POST_DINNER: '저녁논피크'
};
const PEAK_ORDER = ['MORNING', 'LUNCH', 'POST_LUNCH', 'DINNER', 'POST_DINNER'];

const COUPANG_COLLECT_MENUS = ['peak_realtime', 'weekly_performance', 'vendor_info', 'rider_daily'];

function digitsOnly(v) {
  return String(v || '').replace(/[^0-9]/g, '');
}

/** ERP 매칭 키: 이름 + 전화 뒤 4자리 (예: 고성재5595) */
function buildMatchKey(name, phone) {
  const nm = String(name || '').replace(/\s+/g, '').trim();
  const last4 = digitsOnly(phone).slice(-4);
  if (!nm && !last4) return '';
  return `${nm}${last4}`;
}

/** 쿠팡 지역 표시용 4글자 (쿠팡현황·기사지역관리와 동일) */
function stripCoupangBranchSuffix(name) {
  return String(name || '')
    .replace(/\s*·\s*(119|이글스)\s*$/u, '')
    .replace(/\s+(119|이글스)\s*$/u, '')
    .trim();
}

function stripCoupangCityMark(name) {
  return String(name || '').replace(/\((?:부|대|울)\)/g, '');
}

/** 매장명에 들어 있는 시·도. 화면에서만 뒤에 붙인다. */
function coupangCityMark(name) {
  const compact = String(name || '').replace(/\s+/g, '');
  if (compact.includes('(부)')) return '(부)';
  if (compact.includes('(대)')) return '(대)';
  if (compact.includes('(울)')) return '(울)';
  const tokens = compact.split(/[#_]/);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i].replace(/\(Z\)$/i, '').replace(/\(\d+\)$/, '');
    if (token === '부산') return '(부)';
    if (token === '대전') return '(대)';
    if (token === '울산') return '(울)';
  }
  const hangul = compact.replace(/[^가-힣]/g, '');
  if (hangul.startsWith('부산')) return '(부)';
  if (hangul.startsWith('대전')) return '(대)';
  if (hangul.startsWith('울산')) return '(울)';
  return '';
}

function shortCoupangRegionLabel(name) {
  let raw = stripCoupangCityMark(stripCoupangBranchSuffix(name)).replace(/\s+/g, '').trim();
  if (!raw) return '';
  raw = raw.replace(/\(\d+\)$/g, '');
  const hangul = raw.replace(/[^가-힣]/g, '');
  const base = hangul || raw;
  if (!base) return '';
  return base.length <= 4 ? base : base.slice(-4);
}

function coupangRegionIsZ(name) {
  return /\(Z\)/i.test(String(name || ''));
}

/** 화면용 라벨 — 포항중앙 / 포항중앙(Z) 를 구분한다. */
function displayCoupangRegionLabel(name) {
  const raw = stripCoupangCityMark(stripCoupangBranchSuffix(name)).replace(/\s+/g, '').trim();
  if (!raw) return '';
  const short = shortCoupangRegionLabel(raw);
  if (coupangRegionIsZ(raw) && short && !coupangRegionIsZ(short)) return `${short}(Z)`;
  return short || raw;
}

/** 화면용. 부산(부) 대전(대) 울산(울)을 지역명 뒤에 붙인다. 매칭 키는 display 를 쓴다. */
function visibleCoupangRegionLabel(name) {
  const display = displayCoupangRegionLabel(name);
  if (!display) return '';
  const mark = coupangCityMark(name);
  if (!mark || display.endsWith(mark)) return display;
  return `${display}${mark}`;
}

function coupangRegionBranchTag(name) {
  const original = String(name || '').trim();
  const raw = original.replace(/\s+/g, '');
  if (!raw) return '';
  if (raw.includes('119컴퍼니') || raw.startsWith('119') || /(?:·|\s)119\s*$/.test(original)) return '119';
  return '이글스';
}

function coupangValueBranchTag(value) {
  const original = String(value || '').trim();
  const raw = original.replace(/\s+/g, '');
  if (!raw) return '';
  if (raw.includes('119컴퍼니') || raw.startsWith('119') || /(?:·|\s)119\s*$/.test(original)) return '119';
  if (original.includes('이글스')) return '이글스';
  return '';
}

function coupangRegionSelectLabel(name) {
  const display = visibleCoupangRegionLabel(name);
  if (!display) return '';
  const tag = coupangRegionBranchTag(name);
  return tag ? `${display} · ${tag}` : display;
}

/** vendorName 정규화 — (2) 접미사 제거 */
function coupangRegionDedupeKey(name) {
  return String(name || '').replace(/\s+/g, '').replace(/\(\d+\)$/g, '').trim();
}

function coupangVendorIdOf(region) {
  const vendorId = String(region?.vendorId || '').trim();
  if (vendorId) return vendorId;
  const key = String(region?.key || '').trim();
  return /^\d+$/.test(key) ? key : '';
}

/**
 * 쿠팡 크롤 행 ↔ 권역.
 * vendorId가 둘 다 있고 다르면 무조건 거부한다. 포항처럼 일반/Z 쌍이
 * 같은 4글자(포항중앙)를 쓸 때 Z 실적이 일반에 붙는 걸 막는다.
 * 라벨만 있을 때는 Z 권역이 클러스터명을 흡수하고, 일반은 Z 크롤을 못 가져간다.
 */
function coupangVendorMatchesRegion(region, vendorId, vendorName) {
  if (!region) return false;
  const vid = String(vendorId || '').trim();
  const vname = String(vendorName || '').trim();
  const regionVid = coupangVendorIdOf(region);
  if (vid && regionVid && vid === regionVid) return true;
  if (vid && regionVid && vid !== regionVid) return false;
  const short = shortCoupangRegionLabel(vname);
  const regionShort = shortCoupangRegionLabel(region.label || region.vendorName || '');
  if (short && regionShort && short === regionShort) {
    if (coupangRegionIsZ(region.label || region.vendorName)) return true;
    if (coupangRegionIsZ(vname)) return false;
    return true;
  }
  return Boolean(vname && (vname === region.vendorName || vname === region.label));
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** 쿠팡 거절율 등: 0~1 비율이면 ×100, 이미 %면 그대로 (표시용 소수 1자리) */
function asPercent(v) {
  if (v == null || v === '') return null;
  const x = Number(v);
  if (!Number.isFinite(x)) return null;
  const pct = Math.abs(x) <= 1 ? x * 100 : x;
  return Math.round(pct * 10) / 10;
}

/** GET /bff/api/v2/vendor/dashboard/{vendorId}/realtime-performance → 오늘 피크 현황 */
function mapRealtimeToItems(vendorId, vendorName, collectDate, payload) {
  const data = payload?.data || {};
  const peaks = Array.isArray(data.peakTimePerformance) ? data.peakTimePerformance : [];
  const vid = String(vendorId || '');
  return peaks.map(p => {
    const peakType = String(p.peakType || '').toUpperCase();
    return {
      collect_date: collectDate,
      source_menu: 'peak_realtime',
      vendor_id: vid,
      vendor_name: String(vendorName || ''),
      courier_id: '',
      rider_name: '',
      phone_number: '',
      match_key: '',
      dedupe_key: `${vid}:${collectDate}:peak:${peakType}`,
      parsed_json: {
        vendorId: vid,
        vendorName: String(vendorName || ''),
        date: collectDate,
        peakType,
        peakLabel: PEAK_LABELS[peakType] || peakType,
        goalCount: num(p.goalCount),
        completedCount: num(p.completedCount),
        remainingCount: num(p.remainingCount),
        achievementRate: p.achievementRate == null ? null : num(p.achievementRate),
        overallAchievementRate: data.overallAchievementRate == null ? null : num(data.overallAchievementRate),
        stats: data.stats || null
      },
      raw_json: {}
    };
  });
}

/** GET /bff/api/v2/vendor/dashboard/{vendorId}/weekly-performance?startDate= → 주간 요일x타임존 */
function mapWeeklyToItems(vendorId, vendorName, weekStart, payload) {
  const data = payload?.data || {};
  const days = Array.isArray(data.dailyAchievements) ? data.dailyAchievements : [];
  const vid = String(vendorId || '');
  const out = [];
  for (const d of days) {
    const dayOfWeek = String(d.dayOfWeek || '');
    const date = String(d.date || '').slice(0, 10);
    const details = Array.isArray(d.peakTimeDetails) ? d.peakTimeDetails : [];
    for (const t of details) {
      const peakType = String(t.peakTimeType || '').toUpperCase();
      out.push({
        collect_date: weekStart,
        source_menu: 'weekly_performance',
        vendor_id: vid,
        vendor_name: String(vendorName || ''),
        courier_id: '',
        rider_name: '',
        phone_number: '',
        match_key: '',
        dedupe_key: `${vid}:${weekStart}:${dayOfWeek}:${peakType}`,
        parsed_json: {
          vendorId: vid,
          vendorName: String(vendorName || ''),
          weekStart,
          dayOfWeek,
          date,
          peakType,
          peakLabel: PEAK_LABELS[peakType] || peakType,
          goalCount: num(t.goalCount),
          completedCount: t.completedCount == null ? null : num(t.completedCount),
          achievementRate: t.achievementRate == null ? null : num(t.achievementRate),
          dailyTargetAchievement: d.dailyTargetAchievement == null ? null : num(d.dailyTargetAchievement),
          rejectionCount: d.rejectionCount == null ? null : num(d.rejectionCount),
          rejectionRate: asPercent(d.rejectionRate),
          weeklyRejectionRate: asPercent(data.weeklyRejectionRate),
          weeklyAchievementRate: asPercent(data.weeklyAchievementRate)
        },
        raw_json: {}
      });
    }
  }
  return out;
}

/** GET /bff/api/v2/vendor/dashboard/{anyVendorId}/daily-vendor-info → 지역(매장)별 요약 (전 매장) */
function mapVendorInfoToItems(collectDate, payload) {
  const data = payload?.data || {};
  const children = Array.isArray(data.childVendorRecordDtos) ? data.childVendorRecordDtos : [];
  return children.map(c => {
    const vid = String(c.vendorId || '');
    const cum = c.totalCumulativeStatus || {};
    const shift = c.currentTimeShiftStatus || {};
    const rider = c.currentRiderStatus || {};
    return {
      collect_date: collectDate,
      source_menu: 'vendor_info',
      vendor_id: vid,
      vendor_name: String(cum.vendorName || ''),
      courier_id: '',
      rider_name: '',
      phone_number: '',
      match_key: '',
      dedupe_key: `${vid}:${collectDate}:info`,
      parsed_json: {
        vendorId: vid,
        vendorName: String(cum.vendorName || ''),
        date: collectDate,
        rejectionRate: asPercent(cum.rejectionRate),
        orderViolationCount: cum.orderViolationCount == null ? null : num(cum.orderViolationCount),
        target: shift.target == null ? null : num(shift.target),
        onGoingCount: shift.onGoingCount == null ? null : num(shift.onGoingCount),
        completedCount: shift.completedCount == null ? null : num(shift.completedCount),
        riderTotalCount: num(rider.totalCount),
        riderOnLineCount: num(rider.onLineCount),
        thirdPartyEdpCount: num(rider.thirdPartyEdpCount),
        regularEdpCount: num(rider.regularEdpCount)
      },
      raw_json: {}
    };
  });
}

/**
 * 라이더별 일 실적.
 * POST /bff/api/v1/vendor/dashboard/daily-vendor-performance → data.vendorRecordDtos[] (vendorId 포함)
 * POST /bff/api/v1/vendor/dashboard/daily-edp-performance → data.edpRecordDtos[] (매장별 호출)
 * ERP 매칭키: 이름 + 전화 뒤4자리 → courierId
 */
function mapRiderToItems(collectDate, payload, fallbackVendorId, fallbackVendorName) {
  const data = payload?.data || {};
  const rows = Array.isArray(data.vendorRecordDtos)
    ? data.vendorRecordDtos
    : (Array.isArray(data.edpRecordDtos) ? data.edpRecordDtos : []);
  const mapped = rows.map(r => {
    const edp = r.edpDetail || {};
    const name = String(edp.name || '');
    const phone = String(edp.mobileNo || '');
    const courierId = String(r.courierId || '');
    const matchKey = buildMatchKey(name, phone);
    const identity = matchKey || courierId;
    const vid = String(r.vendorId || fallbackVendorId || '');
    const vname = String(r.vendorName || fallbackVendorName || '');
    const tr = r.totalRecords || {};
    const peaks = r.completeByPeaks || {};
    return {
      collect_date: collectDate,
      source_menu: 'rider_daily',
      vendor_id: vid,
      vendor_name: vname,
      courier_id: courierId,
      rider_name: name,
      phone_number: phone,
      match_key: matchKey,
      // matchKey 우선 → 재수집 시 courierId 유무에 따라 키가 갈라지지 않음
      dedupe_key: `${vid || 'ALL'}:${collectDate}:${identity}`,
      parsed_json: {
        vendorId: vid,
        vendorName: vname,
        date: collectDate,
        courierId,
        name,
        phone,
        matchKey,
        edpStatus: r.edpStatus || '',
        delinkedStatus: r.delinkedStatus || '',
        peakTimeType: r.peakTimeType || '',
        completeCount: num(tr.completeCount),
        rejectCount: num(tr.rejectCount),
        cancelCount: num(tr.cancelCount),
        orderViolationCount: num(tr.orderViolationCount),
        lunchPeak: num(peaks.lunchPeak),
        dinnerPeak: num(peaks.dinnerPeak),
        nonPeak: num(peaks.nonPeak)
      },
      raw_json: {}
    };
  }).filter(it => it.dedupe_key && !it.dedupe_key.endsWith(':'));

  // 같은 응답 내 동일 dedupe_key는 마지막 값으로 유지
  const byKey = new Map();
  mapped.forEach(it => byKey.set(it.dedupe_key, it));
  return [...byKey.values()];
}

module.exports = {
  COUPANG_ORIGIN,
  COUPANG_API_BASE,
  PEAK_LABELS,
  PEAK_ORDER,
  COUPANG_COLLECT_MENUS,
  buildMatchKey,
  digitsOnly,
  shortCoupangRegionLabel,
  displayCoupangRegionLabel,
  visibleCoupangRegionLabel,
  coupangCityMark,
  coupangRegionBranchTag,
  coupangValueBranchTag,
  coupangRegionSelectLabel,
  coupangRegionIsZ,
  coupangRegionDedupeKey,
  coupangVendorIdOf,
  coupangVendorMatchesRegion,
  mapRealtimeToItems,
  mapWeeklyToItems,
  mapVendorInfoToItems,
  mapRiderToItems
};
