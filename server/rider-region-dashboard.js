const { getServiceClient } = require('./admin-bootstrap');
const { getRiderMe } = require('./rider-auth');
const { computeSlotTargets, SLOT_LABELS, currentBaeminSlotKey, kstHour } = require('./baemin-quota');
const { readWeekdayQuotaMatrix } = require('./baemin-weekday-quota');
const { readPartnerSetCountMap, normalizeSetCount } = require('./baemin-partner-set-count');
const {
  buildCoupangLookup,
  resolveDriver,
  metricsFromParsed
} = require('./coupang-erp-sync');
const {
  shortCoupangRegionLabel,
  displayCoupangRegionLabel,
  coupangCityMark,
  coupangRegionBranchTag,
  coupangValueBranchTag,
  coupangRegionSelectLabel,
  coupangRegionIsZ,
  coupangVendorMatchesRegion,
  PEAK_LABELS,
  PEAK_ORDER
} = require('./coupang-collect-sources');
const {
  calcAcceptRateFromDelivery,
  loadBaeminAcceptRatesBatch,
  loadCoupangRejectRatesBatch
} = require('./rider-crew-leader');

const shortCoupangRegion = shortCoupangRegionLabel;

const EXPOSURE_KEY = 'brem_rider_dashboard_region_exposure_v1';

function isDrivingStatus(statusDesc) {
  const compact = String(statusDesc || '').replace(/\s+/g, '');
  if (!compact) return false;
  if (compact.includes('운행종료') || compact.includes('운행중지') || compact.includes('운행불가')) return false;
  return compact.includes('운행중');
}

function formatLocalDateKey(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-');
}

/** 서버 타임존과 무관하게 KST 달력 날짜(YYYY-MM-DD) */
function formatKstDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

/** 쿠팡 현재 피크 슬롯 (KST). 0~6시는 전 영업일 마지막 피크(저녁논피크) */
function currentCoupangPeakKey(now = new Date()) {
  const hour = kstHour(now);
  if (hour < 6) return 'POST_DINNER';
  if (hour >= 7 && hour < 11) return 'MORNING';
  if (hour >= 11 && hour < 13) return 'LUNCH';
  if (hour >= 13 && hour < 17) return 'POST_LUNCH';
  if (hour >= 17 && hour < 20) return 'DINNER';
  return 'POST_DINNER';
}

function formatCoupangCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10) / 10;
}

function coupangProgressLabel(complete, assigned) {
  const c = formatCoupangCount(complete);
  const a = formatCoupangCount(assigned);
  const show = v => (Number.isInteger(v) ? String(v) : String(v));
  return `${show(c)}/${show(a)}`;
}

/** 쿠팡 영업일 — KST 06:00 이전이면 전날 (coupang-session collect 와 동일) */
function coupangBusinessDateKst(date = new Date()) {
  const kst = new Date(date.getTime() + 9 * 3600 * 1000);
  if (kst.getUTCHours() < 6) kst.setUTCDate(kst.getUTCDate() - 1);
  return kst.toISOString().slice(0, 10);
}

/** rider_daily 조회일 — 영업일 우선, 없으면 최신 수집일 (자정~06시 0건 방지) */
async function resolveCoupangRiderDailyDate(supabase, preferredDate = '') {
  const want = String(preferredDate || '').slice(0, 10);
  const biz = coupangBusinessDateKst();
  const cal = formatKstDateKey(new Date());
  const candidates = [];
  if (want) candidates.push(want);
  if (!candidates.includes(biz)) candidates.push(biz);
  if (!candidates.includes(cal)) candidates.push(cal);

  for (const date of candidates) {
    const { count, error } = await supabase
      .from('coupang_collect_items')
      .select('*', { count: 'exact', head: true })
      .eq('source_menu', 'rider_daily')
      .eq('collect_date', date);
    if (!error && (count || 0) > 0) {
      const primary = want || biz;
      return {
        collectDate: date,
        requestedDate: primary,
        fallback: date !== primary,
        crawlRowCount: count || 0
      };
    }
  }

  const { data, error } = await supabase
    .from('coupang_collect_items')
    .select('collect_date')
    .eq('source_menu', 'rider_daily')
    .order('collect_date', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  const latest = String(data?.collect_date || '').slice(0, 10);
  const primary = want || biz;
  return {
    collectDate: latest || primary,
    requestedDate: primary,
    fallback: Boolean(latest && latest !== primary),
    crawlRowCount: 0
  };
}

function normalizeSettlementWeekStart(dateValue) {
  const seed = String(dateValue || '').trim().slice(0, 10);
  const base = /^\d{4}-\d{2}-\d{2}$/.test(seed) ? seed : formatKstDateKey(new Date());
  // 정오 KST 고정 — DST/UTC 경계에서 요일 계산이 하루 밀리지 않게
  const date = new Date(`${base}T12:00:00+09:00`);
  if (Number.isNaN(date.getTime())) return formatKstDateKey(new Date());
  const dow = date.getUTCDay(); // +09:00 정오 → UTC 03:00, getUTCDay = KST 요일
  const diff = (dow - 3 + 7) % 7;
  date.setUTCDate(date.getUTCDate() - diff);
  return formatKstDateKey(date);
}

function settlementWeekEnd(weekStart) {
  const startKey = normalizeSettlementWeekStart(weekStart);
  if (!startKey) return '';
  const start = new Date(`${startKey}T12:00:00+09:00`);
  if (Number.isNaN(start.getTime())) return '';
  start.setUTCDate(start.getUTCDate() + 6);
  return formatKstDateKey(start);
}

function normalizePlatform(value) {
  return String(value || '').toLowerCase() === 'coupang' ? 'coupang' : 'baemin';
}

function maskName(name, mask = true) {
  const text = String(name || '').trim();
  if (!text) return '-';
  if (!mask) return text;
  if (text.length === 1) return text;
  if (text.length === 2) return `${text[0]}*`;
  return `${text[0]}${'*'.repeat(Math.min(2, text.length - 2))}${text[text.length - 1]}`;
}

function normalizeBaeminUserId(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const m = raw.match(/^(\d+)\.0+$/);
  return m ? m[1] : raw;
}

function baeminIdMatchKey(value) {
  const v = normalizeBaeminUserId(value).replace(/\s+/g, '');
  if (!v) return '';
  return /^\d+$/.test(v) ? (v.replace(/^0+/, '') || '0') : v.toLowerCase();
}

function normalizePersonName(value) {
  return String(value || '').replace(/\s+/g, '').trim().toLowerCase();
}

/** 지역에 등록된 기사 인덱스 (배민ID → rider, 이름 → rider) */
function phoneMatchKey(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits : '';
}

function indexRegionRiders(riders = []) {
  const byBaeminId = new Map();
  const byName = new Map();
  const byPhone = new Map();
  riders.forEach(rider => {
    const idKey = baeminIdMatchKey(rider.baeminId || rider.raw_data?.baeminId);
    if (idKey) byBaeminId.set(idKey, rider);
    const phoneKey = phoneMatchKey(rider.phone || rider.raw_data?.phone);
    if (phoneKey && !byPhone.has(phoneKey)) byPhone.set(phoneKey, rider);
    const nameKey = normalizePersonName(rider.name);
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, rider);
  });
  return { byBaeminId, byName, byPhone };
}

function matchRegionRider(indexes, parsed = {}) {
  if (!indexes) return null;
  const crawlId = baeminIdMatchKey(
    parsed.userId || parsed.riderId || parsed.rider_user_id || parsed.baeminId || ''
  );
  if (crawlId && indexes.byBaeminId.has(crawlId)) {
    return indexes.byBaeminId.get(crawlId);
  }
  const phoneKey = phoneMatchKey(parsed.phone || parsed.phoneNumber || parsed.phone_number);
  if (phoneKey && indexes.byPhone?.has(phoneKey)) {
    return indexes.byPhone.get(phoneKey);
  }
  const nameKey = normalizePersonName(
    parsed.riderName || parsed.rider_name || parsed.name || ''
  );
  if (nameKey && indexes.byName.has(nameKey)) {
    return indexes.byName.get(nameKey);
  }
  return null;
}

async function readExposureMap(supabase) {
  const { data, error } = await supabase
    .from('settings')
    .select('value')
    .eq('key', EXPOSURE_KEY)
    .maybeSingle();
  if (error) throw error;
  const value = data?.value && typeof data.value === 'object' ? data.value : {};
  return {
    baemin: value.baemin && typeof value.baemin === 'object' ? value.baemin : {},
    coupang: value.coupang && typeof value.coupang === 'object' ? value.coupang : {}
  };
}

function listExposedRegions(exposure, platform) {
  const side = exposure[platform] || {};
  return Object.entries(side)
    .filter(([, meta]) => meta && meta.exposed !== false && meta.exposed !== 0)
    .map(([key, meta]) => ({
      key,
      platform,
      label: String(meta.label || key).trim() || key,
      partnerId: String(meta.partnerId || '').trim(),
      vendorId: String(meta.vendorId || '').trim(),
      vendorName: String(meta.vendorName || meta.label || '').trim()
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ko'));
}

function regionLookupKeys(region = {}) {
  return [region.key, region.partnerId, region.vendorId, region.label]
    .map(value => String(value || '').trim())
    .filter(Boolean)
    .filter((value, index, list) => list.indexOf(value) === index);
}

function isBranchManagerForRegion(exposure, region, driverId) {
  const id = String(driverId || '').trim();
  if (!id || !region) return false;
  const platform = normalizePlatform(region.platform || 'baemin');
  const side = exposure?.[platform] || {};
  return regionLookupKeys(region).some(key => {
    const managers = side[key]?.branchManagers;
    return Boolean(managers && typeof managers === 'object' && managers[id]);
  });
}

function listBranchManagerRegions(exposure, platform, driverId) {
  const id = String(driverId || '').trim();
  if (!id) return [];
  return Object.entries(exposure?.[platform] || {})
    .filter(([, meta]) => Boolean(meta?.branchManagers?.[id]))
    .map(([key, meta]) => ({
      key,
      platform,
      label: String(meta.label || key).trim() || key,
      partnerId: String(meta.partnerId || '').trim(),
      vendorId: String(meta.vendorId || '').trim(),
      vendorName: String(meta.vendorName || meta.label || '').trim()
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ko') || String(a.vendorId || a.key).localeCompare(String(b.vendorId || b.key)));
}

function decorateCoupangBranchRegion(region, vendorName) {
  const name = String(vendorName || region?.vendorName || '').trim();
  const label = displayCoupangRegionLabel(name || region?.label) || region?.label;
  const displayLabel = name
    ? (coupangRegionSelectLabel(name) || label)
    : label;
  return {
    ...region,
    vendorName: name || region?.vendorName || '',
    label,
    displayLabel: displayLabel || label
  };
}

function coupangRegionLooksZ(region) {
  return coupangRegionIsZ(`${region?.label || ''} ${region?.vendorName || ''}`);
}

/** 같은 회사의 4글자 클러스터에 Z 쌍이 있으면 그 회사의 일반 권역만 목록에서 뺀다. 119 Z가 이글스 일반을 지우지 않는다. */
function collapseCoupangZTwins(regions) {
  const list = Array.isArray(regions) ? regions : [];
  const zKeys = new Set();
  list.forEach(region => {
    if (!coupangRegionLooksZ(region)) return;
    const base = shortCoupangRegionLabel(region.vendorName || region.label);
    const tag = coupangRegionBranchTag(region.vendorName || region.label);
    if (base) zKeys.add(`${tag}|${base}`);
  });
  if (!zKeys.size) return list;
  return list.filter(region => {
    const base = shortCoupangRegionLabel(region.vendorName || region.label);
    const tag = coupangRegionBranchTag(region.vendorName || region.label);
    if (!base || !zKeys.has(`${tag}|${base}`)) return true;
    return coupangRegionLooksZ(region);
  });
}

function pickDefaultBranchRegion(regions, requestedKey) {
  const list = Array.isArray(regions) ? regions : [];
  if (!list.length) return null;
  const pool = collapseCoupangZTwins(list);
  const use = pool.length ? pool : list;
  const want = String(requestedKey || '').trim();
  if (want) {
    const hit = use.find(region => region.key === want || region.vendorId === want);
    if (hit) return hit;
  }
  const z = use.find(region => coupangRegionLooksZ(region));
  return z || use[0];
}

async function attachCoupangRegionName(supabase, region) {
  if (!region || region.platform !== 'coupang') return region;
  const vendorId = String(region.vendorId || (/^\d+$/.test(String(region.key || '')) ? region.key : '') || '').trim();
  const current = String(region.vendorName || '').trim();
  if (current && coupangRegionIsZ(region.label || current)) {
    return {
      ...region,
      vendorId: vendorId || region.vendorId,
      vendorName: current,
      label: displayCoupangRegionLabel(current) || region.label,
      displayLabel: coupangRegionSelectLabel(current) || region.displayLabel || region.label
    };
  }
  if (!vendorId) return region;
  const { data, error } = await supabase
    .from('coupang_collect_items')
    .select('vendor_name')
    .eq('vendor_id', vendorId)
    .in('source_menu', ['vendor_info', 'peak_realtime', 'rider_daily'])
    .order('collected_at', { ascending: false })
    .limit(1);
  if (error) {
    console.warn('[BREM][region-dashboard] coupang vendor name:', error.message || error);
    return region;
  }
  const name = String(data?.[0]?.vendor_name || current || '').trim();
  if (!name) return region;
  return {
    ...region,
    vendorId: vendorId || region.vendorId,
    vendorName: name,
    label: displayCoupangRegionLabel(name) || region.label,
    displayLabel: coupangRegionSelectLabel(name) || region.displayLabel || region.label
  };
}

async function enrichCoupangBranchRegions(supabase, platform, regions) {
  if (platform !== 'coupang' || !Array.isArray(regions) || !regions.length) return regions || [];
  const ids = [...new Set(regions
    .map(region => String(region.vendorId || region.key || '').trim())
    .filter(Boolean))];
  if (!ids.length) return regions.map(region => decorateCoupangBranchRegion(region));
  const { data, error } = await supabase
    .from('coupang_collect_items')
    .select('vendor_id,vendor_name')
    .in('vendor_id', ids)
    .in('source_menu', ['vendor_info', 'peak_realtime', 'rider_daily'])
    .order('collected_at', { ascending: false })
    .limit(Math.min(80, ids.length * 10));
  if (error) {
    console.warn('[BREM][branch] coupang vendor names:', error.message || error);
    return regions.map(region => decorateCoupangBranchRegion(region));
  }
  const nameById = new Map();
  (data || []).forEach(row => {
    const id = String(row.vendor_id || '').trim();
    const name = String(row.vendor_name || '').trim();
    if (id && name && !nameById.has(id)) nameById.set(id, name);
  });
  return regions
    .map(region => decorateCoupangBranchRegion(
      region,
      nameById.get(String(region.vendorId || region.key || ''))
    ))
    .sort((a, b) => a.label.localeCompare(b.label, 'ko') || String(a.vendorId || a.key).localeCompare(String(b.vendorId || b.key)));
}

/** 기사 지역 옵션:
 * full=올노출(기본, 본인 순위 노출 + 전체 보드)
 * dashboard=전체열람(자기 순위 비노출, 남 순위+할당 열람)
 * rank=순위만열람(자기 순위 비노출, 남 순위만 열람 · 할당 숨김)
 * metrics=할당만(순위 노출, 본인 보드엔 할당만)
 * leader=팀장(전원 보드 열람·본인 순위 비노출)
 * hidden=미노출(기사앱 대시보드만 숨김 — 집계·순위·팀장 열람에는 포함)
 */
/**
 * 설정이 없을 때의 기본 모드 = 미노출.
 * 신규 등록 기사가 자동으로 기사앱 대시보드에 노출되지 않게 한다.
 * (미노출은 "앱 대시보드만 숨김"이고 집계·순위에는 그대로 포함된다 — filterRankingRiders 참고)
 */
const DEFAULT_RIDER_REGION_MODE = 'hidden';

function normalizeRegionDefaultRiderMode(value) {
  const mode = String(value || '').toLowerCase();
  if (mode === 'full' || mode === 'all' || mode === '올노출') return 'full';
  if (mode === 'hidden' || mode === 'off' || mode === 'none' || mode === '미노출') return 'hidden';
  return DEFAULT_RIDER_REGION_MODE;
}

function readRegionEntryDefault(entry) {
  if (!entry || typeof entry !== 'object') return DEFAULT_RIDER_REGION_MODE;
  if (entry.defaultRiderMode == null || String(entry.defaultRiderMode).trim() === '') {
    return DEFAULT_RIDER_REGION_MODE;
  }
  return normalizeRegionDefaultRiderMode(entry.defaultRiderMode);
}

function getRegionDefaultRiderMode(exposure, platform, regionKey, region = null) {
  const side = exposure?.[normalizePlatform(platform || region?.platform || 'baemin')] || {};
  const keys = region
    ? regionLookupKeys({ ...region, key: regionKey || region.key })
    : [regionKey, region?.partnerId, region?.label]
      .map(value => String(value || '').trim())
      .filter(Boolean);
  for (const key of keys) {
    if (!side[key]) continue;
    if (side[key].defaultRiderMode == null || String(side[key].defaultRiderMode).trim() === '') continue;
    return normalizeRegionDefaultRiderMode(side[key].defaultRiderMode);
  }
  return DEFAULT_RIDER_REGION_MODE;
}

function regionEntryIsEmpty(entry) {
  if (!entry || typeof entry !== 'object') return true;
  const hasRiders = Object.keys(entry.riders || {}).length > 0;
  const hasManagers = Object.keys(entry.branchManagers || {}).length > 0;
  const customDefault = readRegionEntryDefault(entry) !== DEFAULT_RIDER_REGION_MODE;
  return !entry.exposed && !hasRiders && !hasManagers && !customDefault;
}

function normalizeRiderRegionMode(value) {
  const mode = String(value || '').toLowerCase();
  if (mode === 'dashboard' || mode === 'view' || mode === '전체열람') return 'dashboard';
  if (mode === 'rank' || mode === 'rank_only' || mode === 'ranking' || mode === '순위만열람') return 'rank';
  if (mode === 'metrics' || mode === 'quota' || mode === '할당만') return 'metrics';
  if (mode === 'leader' || mode === 'team_leader' || mode === '팀장') return 'leader';
  if (mode === 'hidden' || mode === 'off' || mode === 'none' || mode === '미노출') return 'hidden';
  // 올노출은 명시값으로 다뤄야 한다. 기본값이 미노출이라 여기서 흘려보내면 안 된다.
  if (mode === 'full' || mode === 'all' || mode === '올노출') return 'full';
  return DEFAULT_RIDER_REGION_MODE;
}

function getRiderRegionMode(exposure, platform, regionKey, driverId) {
  const fallback = getRegionDefaultRiderMode(exposure, platform, regionKey);
  const id = String(driverId || '').trim();
  if (!id) return fallback;
  const entry = exposure?.[platform]?.[String(regionKey || '').trim()]?.riders?.[id];
  if (entry && entry.mode != null && String(entry.mode).trim() !== '') {
    return normalizeRiderRegionMode(entry.mode);
  }
  return fallback;
}

/** region 객체 기준으로 모드 조회 (key / partnerId / label 모두 시도) */
function getRiderRegionModeForRegion(exposure, region, driverId) {
  const fallback = getRegionDefaultRiderMode(exposure, region?.platform, region?.key, region);
  const id = String(driverId || '').trim();
  if (!id || !region) return fallback;
  const platform = normalizePlatform(region.platform || 'baemin');
  const side = exposure?.[platform] || {};
  const keys = [region.key, region.partnerId, region.label]
    .map(value => String(value || '').trim())
    .filter(Boolean)
    .filter((value, index, list) => list.indexOf(value) === index);
  for (const key of keys) {
    const entry = side[key]?.riders?.[id];
    if (entry && entry.mode != null && String(entry.mode).trim() !== '') {
      return normalizeRiderRegionMode(entry.mode);
    }
  }
  return fallback;
}

/** 일반 순위에 올릴 기사 — 올노출·할당만·미노출 (전체열람·순위만열람·팀장만 제외)
 * 미노출 = 기사앱 대시보드만 숨김. 집계·순위·팀장 열람에는 그대로 포함.
 * 팀장·전체열람·순위만열람 = 순위에 절대 안 올림 (본인 포함).
 */
function filterRankingRiders(exposure, platform, regionKey, riders = [], region = null) {
  return (riders || []).filter(rider => {
    const mode = region
      ? getRiderRegionModeForRegion(exposure, region, rider.id)
      : getRiderRegionMode(exposure, platform, regionKey, rider.id);
    return mode === 'full' || mode === 'metrics' || mode === 'hidden';
  });
}

/** 팀장 열람용 순위 집합 — 전원 보되 팀장(본인·다른 팀장)은 목록에서 제외 */
function filterLeaderViewRankingRiders(exposure, region, riders = []) {
  return (riders || []).filter(rider => {
    const mode = getRiderRegionModeForRegion(exposure, region, rider.id);
    return mode !== 'leader';
  });
}

/** 기사앱에 대시보드를 보여줄 지역 — 미노출 기사 제외 */
function filterViewerRegions(exposure, platform, riderRow, regions = [], zClusters = null) {
  const riderId = riderRow?.id;
  return (regions || []).filter(region => {
    if (!riderMatchesRegion(riderRow, region, zClusters)) return false;
    return getRiderRegionModeForRegion(exposure, { ...region, platform }, riderId) !== 'hidden';
  });
}

function zClusterInfo(zClusters) {
  if (!zClusters) return { shorts: null, vendorIds: null };
  if (zClusters instanceof Set) return { shorts: zClusters, vendorIds: null };
  return {
    shorts: zClusters.shorts || zClusters.set || null,
    vendorIds: zClusters.vendorIds || null
  };
}

function coupangRegionVendorId(region) {
  const vendorId = String(region?.vendorId || '').trim();
  if (vendorId) return vendorId;
  const key = String(region?.key || '').trim();
  return /^\d+$/.test(key) ? key : '';
}

function regionIsCoupangZ(region, zClusters) {
  if (coupangRegionIsZ(`${region?.label || ''} ${region?.vendorName || ''}`)) return true;
  const info = zClusterInfo(zClusters);
  const vendorId = coupangRegionVendorId(region);
  return Boolean(vendorId && info.vendorIds && info.vendorIds.has(vendorId));
}

function withCollectedCoupangCompany(stored, vendorName) {
  const value = String(stored || '').trim();
  const name = String(vendorName || '').trim();
  if (!value || !name || coupangValueBranchTag(value)) return value;
  if (displayCoupangRegionLabel(name) !== displayCoupangRegionLabel(value)) return value;
  if (coupangRegionIsZ(name) !== coupangRegionIsZ(value)) return value;
  return coupangRegionSelectLabel(name) || value;
}

/** 지역명만 저장된 기사(포항중앙(Z))를 최근 쿠팡 수집 회사(이글스/119)에 붙인다. */
async function stampRidersCoupangCompany(supabase, riders) {
  const list = Array.isArray(riders) ? riders : [];
  const pending = list.filter(rider => {
    const value = String(rider?.regionCoupang || '').trim();
    return value && !coupangValueBranchTag(value);
  });
  if (!pending.length || !supabase) return list;
  const phones = [...new Set(pending.map(rider => String(rider.phone || rider.raw_data?.phone || '').replace(/\D/g, '')).filter(phone => phone.length >= 10))];
  if (!phones.length) return list;
  const since = formatKstDateKey(new Date(Date.now() - 21 * 24 * 60 * 60 * 1000));
  const latest = new Map();
  for (let index = 0; index < phones.length; index += 80) {
    const chunk = phones.slice(index, index + 80);
    const { data, error } = await supabase
      .from('coupang_collect_items')
      .select('phone_number,vendor_name,collect_date')
      .eq('source_menu', 'rider_daily')
      .gte('collect_date', since)
      .in('phone_number', chunk)
      .order('collect_date', { ascending: false })
      .limit(4000);
    if (error) {
      console.warn('[BREM][region-dashboard] coupang company stamp skipped:', error.message || error);
      return list;
    }
    (data || []).forEach(row => {
      const phone = String(row.phone_number || '').replace(/\D/g, '');
      if (!phone) return;
      const prev = latest.get(phone);
      if (prev && String(row.collect_date || '') < String(prev.collect_date || '')) return;
      latest.set(phone, row);
    });
  }
  return list.map(rider => {
    const phone = String(rider.phone || rider.raw_data?.phone || '').replace(/\D/g, '');
    const hit = latest.get(phone);
    if (!hit) return rider;
    const next = withCollectedCoupangCompany(rider.regionCoupang, hit.vendor_name);
    if (!next || next === rider.regionCoupang) return rider;
    return { ...rider, regionCoupang: next };
  });
}

function riderMatchesRegion(rider, region, zClusters) {
  if (!rider || !region) return false;
  if (region.platform === 'baemin') {
    const value = String(rider.regionBaemin || rider.raw_data?.regionBaemin || '').trim();
    if (!value) return false;
    return value === region.label
      || value === region.partnerId
      || value === region.key
      || (region.partnerId && String(region.partnerId).length >= 6 && value.includes(region.partnerId));
  }
  const value = String(rider.regionCoupang || rider.raw_data?.regionCoupang || '').trim();
  if (!value) return false;
  if (value === region.vendorId || value === region.key) return true;
  if (region.vendorName && value === region.vendorName) return true;
  let regionDisplay = displayCoupangRegionLabel(region.vendorName || region.label || '');
  const regionIsZ = coupangRegionIsZ(`${region.vendorName || ''} ${region.label || ''}`)
    || Boolean(zClusterInfo(zClusters).vendorIds?.has(coupangRegionVendorId(region)));
  if (regionIsZ && regionDisplay && !/\(Z\)/i.test(regionDisplay)) {
    regionDisplay = `${shortCoupangRegionLabel(regionDisplay)}(Z)`;
  }
  const valueDisplay = displayCoupangRegionLabel(value);
  if (!regionDisplay || valueDisplay !== regionDisplay) return false;
  if (coupangRegionIsZ(value) !== regionIsZ) return false;
  const regionTag = coupangRegionBranchTag(region.vendorName || region.label || '');
  const valueTag = coupangValueBranchTag(value);
  let tag = valueTag;
  if (!tag) {
    const tags = zClusters?.tagsByDisplay?.get(valueDisplay);
    if (!tags || tags.size !== 1) return false;
    tag = [...tags][0];
  }
  if (!regionTag || tag !== regionTag) return false;
  const valueCity = coupangCityMark(value);
  const regionCity = coupangCityMark(`${region.vendorName || ''} ${region.label || ''}`);
  if (valueCity && regionCity && valueCity !== regionCity) return false;
  const owners = zClusters?.ownersByKey?.get(`${regionDisplay}|${regionTag}`) || [];
  if (!(valueCity && regionCity) && owners.length > 1) {
    const chosen = owners.slice().sort((a, b) => a.localeCompare(b))[0];
    return coupangRegionVendorId(region) === chosen;
  }
  return true;
}

let zClusterCache = { at: 0, info: null };

function emptyZClusterInfo() {
  const shorts = new Set();
  const vendorIds = new Set();
  return {
    shorts,
    vendorIds,
    tagsByDisplay: new Map(),
    ownersByKey: new Map(),
    has(value) { return shorts.has(value); }
  };
}

async function loadCoupangZClusters(supabase) {
  if (zClusterCache.info && Date.now() - zClusterCache.at < 60 * 1000) return zClusterCache.info;
  const { listKnownVendors } = require('./coupang-collect-pipeline');
  const catalog = await listKnownVendors().catch(() => ({ ok: false, items: [] }));
  const info = emptyZClusterInfo();
  const seen = new Set();
  if (catalog.ok) {
    (catalog.items || []).forEach(row => {
      const vendorId = String(row.vendorId || '').trim();
      const name = String(row.vendorName || '').trim();
      if (!vendorId || !name || seen.has(vendorId)) return;
      seen.add(vendorId);
      const display = displayCoupangRegionLabel(name);
      const tag = coupangRegionBranchTag(name);
      if (coupangRegionIsZ(name)) {
        const short = shortCoupangRegionLabel(name);
        if (short) info.shorts.add(short);
        info.vendorIds.add(vendorId);
      }
      if (!display || !tag) return;
      if (!info.tagsByDisplay.has(display)) info.tagsByDisplay.set(display, new Set());
      info.tagsByDisplay.get(display).add(tag);
      const key = `${display}|${tag}`;
      if (!info.ownersByKey.has(key)) info.ownersByKey.set(key, []);
      info.ownersByKey.get(key).push(vendorId);
    });
    zClusterCache = { at: Date.now(), info };
  }
  return zClusterCache.info || info;
}

function isInactiveRiderStatus(status) {
  const value = String(status || '').trim();
  return value === '휴무' || value === '퇴사';
}

function mapRiderRow(row) {
  const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
  return {
    id: row.id,
    name: row.name || raw.name || '',
    baeminId: row.baemin_id || raw.baeminId || '',
    phone: String(row.phone || raw.phone || '').trim(),
    regionBaemin: String(raw.regionBaemin || '').trim(),
    regionCoupang: String(raw.regionCoupang || '').trim(),
    raw_data: raw,
    status: row.status || ''
  };
}

function makeRiderLoginId(name, phone) {
  const compactName = String(name || '').replace(/\s+/g, '');
  const digits = String(phone || '').replace(/\D/g, '');
  if (!compactName || digits.length < 4) return '';
  return `${compactName}${digits.slice(-4)}`;
}

async function fetchAllRidersLite(supabase, selectColumns = 'id,name,phone,baemin_id,status,raw_data') {
  const pageSize = 1000;
  const all = [];
  for (let from = 0; from < 40000; from += pageSize) {
    const { data, error } = await supabase
      .from('riders')
      .select(selectColumns)
      .not('status', 'in', '("휴무","퇴사")')
      .range(from, from + pageSize - 1);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return all;
}

function uniqueLookupGet(map, key) {
  const hit = key ? map.get(key) : null;
  return hit && hit !== 'dup' ? hit : null;
}

function buildBaeminDriverLookup(riderRows) {
  const byBaeminId = new Map();
  const byLoginId = new Map();
  const byPhone = new Map();
  const byName = new Map();

  (riderRows || []).forEach(row => {
    const rider = mapRiderRow(row);
    if (!rider.id || isInactiveRiderStatus(rider.status)) return;
    const idKey = baeminIdMatchKey(rider.baeminId);
    if (idKey && !byBaeminId.has(idKey)) byBaeminId.set(idKey, rider);
    const loginKey = baeminIdMatchKey(makeRiderLoginId(rider.name, rider.phone));
    if (loginKey && !byLoginId.has(loginKey)) byLoginId.set(loginKey, rider);
    const phone = String(rider.phone || '').replace(/\D/g, '');
    if (phone.length >= 8) {
      if (byPhone.has(phone)) byPhone.set(phone, 'dup');
      else byPhone.set(phone, rider);
    }
    const nameKey = normalizePersonName(rider.name);
    if (!nameKey) return;
    if (byName.has(nameKey)) byName.set(nameKey, 'dup');
    else byName.set(nameKey, rider);
  });

  return { byBaeminId, byLoginId, byPhone, byName };
}

function resolveBaeminCrawlDriver(lookup, baeminId, crawlName, phone) {
  const idKey = baeminIdMatchKey(baeminId);
  if (idKey && lookup.byBaeminId.has(idKey)) {
    return { driver: lookup.byBaeminId.get(idKey), matchBy: 'baeminId' };
  }
  if (idKey && lookup.byLoginId.has(idKey)) {
    return { driver: lookup.byLoginId.get(idKey), matchBy: 'loginId' };
  }

  const phoneDigits = String(phone || '').replace(/\D/g, '');
  if (phoneDigits.length >= 8) {
    const byPhone = uniqueLookupGet(lookup.byPhone, phoneDigits);
    if (byPhone) return { driver: byPhone, matchBy: 'phone' };
  }

  const nameKey = normalizePersonName(crawlName);
  const exact = uniqueLookupGet(lookup.byName, nameKey);
  if (exact) return { driver: exact, matchBy: 'name' };

  // 크롤 이름 끝에 한 글자가 붙는 경우(박우진일 → 박우진)
  if (nameKey.length >= 4) {
    const trimmed = uniqueLookupGet(lookup.byName, nameKey.slice(0, -1));
    if (trimmed) return { driver: trimmed, matchBy: 'name' };
  }
  return { driver: null, matchBy: '' };
}

function escapePostgrestValue(value) {
  const escaped = String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
  return `"${escaped}"`;
}

/** 응답 메모리 캐시 — 같은 지역을 연속으로 열면 DB 없이 바로 돌려준다. */
const RESPONSE_CACHE_TTL_MS = 20 * 1000;
const responseCache = new Map();

function readResponseCache(key) {
  const hit = responseCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > RESPONSE_CACHE_TTL_MS) {
    responseCache.delete(key);
    return null;
  }
  return hit.data;
}

function writeResponseCache(key, data) {
  responseCache.set(key, { at: Date.now(), data });
  if (responseCache.size > 80) {
    const oldest = [...responseCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) responseCache.delete(oldest[0]);
  }
}

function clearResponseCache() {
  responseCache.clear();
}

async function loadRidersForRegion(supabase, region) {
  // 전체 5000건을 매번 받으면 대시보드가 12초 타임아웃 난다.
  // raw_data JSON 키로 DB에서 먼저 좁힌 뒤, 기존 매칭 규칙으로 한 번 더 거른다.
  // 한 번에 800으로 자르면 남구처럼 인원이 많은 지역이 덜 잡혀 「190 vs 71」 같은 불일치가 난다.
  const pageSize = 1000;
  const all = [];

  async function fetchPages(buildQuery) {
    for (let from = 0; from < 20000; from += pageSize) {
      const { data, error } = await buildQuery()
        .range(from, from + pageSize - 1);
      if (error) return { error, data: all };
      all.push(...(data || []));
      if (!data || data.length < pageSize) break;
    }
    return { data: all, error: null };
  }

  let result;
  if (region.platform === 'baemin') {
    const parts = [region.label, region.partnerId, region.key]
      .map(value => String(value || '').trim())
      .filter(Boolean)
      .filter((value, index, list) => list.indexOf(value) === index)
      .map(value => `raw_data->>regionBaemin.eq.${escapePostgrestValue(value)}`);
    const partnerId = String(region.partnerId || '').trim();
    // 클라이언트 driversInRegion 의 includes(partnerId) 와 맞춘다.
    if (partnerId.length >= 6) {
      parts.push(`raw_data->>regionBaemin.ilike.${escapePostgrestValue(`%${partnerId}%`)}`);
    }
    if (parts.length) {
      result = await fetchPages(() => supabase
        .from('riders')
        .select('id,name,baemin_id,phone,status,raw_data')
        .not('status', 'in', '("휴무","퇴사")')
        .or(parts.join(',')));
    } else {
      result = { data: [], error: null };
    }
  } else {
    const short = shortCoupangRegion(region.label || region.key);
    const parts = [region.label, region.key, region.vendorId, region.vendorName]
      .map(value => String(value || '').trim())
      .filter(Boolean)
      .filter((value, index, list) => list.indexOf(value) === index)
      .map(value => `raw_data->>regionCoupang.eq.${escapePostgrestValue(value)}`);
    if (short) parts.push(`raw_data->>regionCoupang.ilike.${escapePostgrestValue(`%${short}%`)}`);
    if (parts.length) {
      result = await fetchPages(() => supabase
        .from('riders')
        .select('id,name,baemin_id,phone,status,raw_data')
        .not('status', 'in', '("휴무","퇴사")')
        .or(parts.join(',')));
    } else {
      result = { data: [], error: null };
    }
  }

  if (!result.error && region.platform === 'coupang' && !(result.data || all).length) {
    const shortOnly = shortCoupangRegion(region.label || region.key || region.vendorName || '');
    const retry = [];
    if (region.vendorId) retry.push(`raw_data->>regionCoupang.eq.${escapePostgrestValue(region.vendorId)}`);
    if (shortOnly) retry.push(`raw_data->>regionCoupang.ilike.${escapePostgrestValue(`%${shortOnly}%`)}`);
    if (retry.length) {
      all.length = 0;
      result = await fetchPages(() => supabase
        .from('riders')
        .select('id,name,baemin_id,phone,status,raw_data')
        .not('status', 'in', '("휴무","퇴사")')
        .or(retry.join(',')));
    }
  }

  if (result.error) {
    console.warn('[BREM][region-dashboard] riders region filter fallback:', result.error.message || result.error);
    all.length = 0;
    result = await fetchPages(() => supabase
      .from('riders')
      .select('id,name,baemin_id,phone,status,raw_data')
      .not('status', 'in', '("휴무","퇴사")'));
    if (result.error) throw result.error;
  }

  const zClusters = region.platform === 'coupang'
    ? await loadCoupangZClusters(supabase)
    : null;
  let riders = (result.data || all)
    .map(mapRiderRow)
    .filter(rider => !isInactiveRiderStatus(rider.status));
  if (region.platform === 'coupang') {
    riders = await stampRidersCoupangCompany(supabase, riders);
  }
  return riders.filter(rider => riderMatchesRegion(rider, region, zClusters));
}

/**
 * 주간 콜수 — admin_calls 우선, 없으면 일정산(daily_settlements) order_count (기사지역관리·조직도와 동일)
 */
async function loadWeekCallTotalsForDrivers(supabase, driverIds, weekStart, weekEnd, platform) {
  const ids = [...new Set((driverIds || []).map(id => String(id || '').trim()).filter(Boolean))];
  const plat = normalizePlatform(platform);
  const totals = new Map();
  if (!ids.length) return totals;

  const touch = (driverId) => {
    if (!totals.has(driverId)) {
      totals.set(driverId, { callCount: 0, orderByDay: new Map() });
    }
    return totals.get(driverId);
  };

  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const { data: callRows, error: callError } = await supabase
      .from('admin_calls')
      .select('driver_id,date,platform,count')
      .in('driver_id', chunk)
      .eq('platform', plat)
      .gte('date', weekStart)
      .lte('date', weekEnd);
    if (callError) throw callError;
    (callRows || []).forEach(row => {
      const id = String(row.driver_id || '').trim();
      if (!id) return;
      touch(id).callCount += Math.max(0, Math.round(Number(row.count || 0)));
    });

    const { data: settlementRows, error: settlementError } = await supabase
      .from('daily_settlements')
      .select('driver_id,period,platform,order_count,applied_at')
      .in('driver_id', chunk)
      .eq('platform', plat)
      .gte('period', weekStart)
      .lte('period', weekEnd);
    if (settlementError) throw settlementError;
    (settlementRows || []).forEach(row => {
      const id = String(row.driver_id || '').trim();
      if (!id) return;
      const day = String(row.period || '').slice(0, 10);
      if (!day) return;
      const bucket = touch(id);
      const appliedAt = String(row.applied_at || '');
      const orderCount = Math.max(0, Math.round(Number(row.order_count || 0)));
      const prev = bucket.orderByDay.get(day);
      if (!prev || appliedAt >= prev.appliedAt) {
        bucket.orderByDay.set(day, { orderCount, appliedAt });
      }
    });
  }

  ids.forEach(id => {
    const row = totals.get(id);
    if (!row) {
      totals.set(id, 0);
      return;
    }
    let callCount = row.callCount;
    if (callCount <= 0) {
      row.orderByDay.forEach(day => {
        callCount += day.orderCount;
      });
    }
    totals.set(id, callCount);
  });

  return totals;
}

/** 쿠팡 rider_daily completeCount — 0.8/1 가중치 합(소수). 정수만 있으면 ×0.8 */
function coupangRealtimeCallUnits(complete) {
  const n = Math.max(0, Number(complete) || 0);
  if (n <= 0) return 0;
  if (!Number.isInteger(n)) return Math.round(n * 10) / 10;
  return Math.round(n * 0.8 * 10) / 10;
}

async function buildWeeklyRanking(supabase, region, weekStart, weekEnd, options = {}) {
  const mask = options.maskNames !== false;
  const riders = Array.isArray(options.rankingRiders)
    ? options.rankingRiders
    : (Array.isArray(options.regionRiders)
      ? options.regionRiders
      : await loadRidersForRegion(supabase, region));
  if (!riders.length) return [];
  const riderIds = riders.map(r => r.id);
  const totals = await loadWeekCallTotalsForDrivers(
    supabase,
    riderIds,
    weekStart,
    weekEnd,
    region.platform
  );

  return riders
    .map(rider => ({
      driverId: rider.id,
      name: maskName(rider.name, mask),
      callCount: totals.get(String(rider.id)) || 0
    }))
    .filter(row => row.callCount > 0)
    .sort((a, b) => b.callCount - a.callCount || a.name.localeCompare(b.name, 'ko'))
    .slice(0, 10)
    .map((row, index) => ({ ...row, rank: index + 1 }));
}

/**
 * 배달현황(delivery_status) 최신 스냅샷을 지역(DP) 기준으로 읽는다.
 * 소유권 판정은 dedupe_key 접두사만 쓴다 — partner_id 컬럼은 수집 저장 payload 에서
 * 빠지기 때문에(baemin-collect-pipeline saveCollectItems) 항상 비어 있어 0건이 된다.
 */
async function loadBaeminDeliverySnapshot(supabase, partnerId, today) {
  const base = () => supabase
    .from('baemin_biz_collect_items')
    .select('dedupe_key,parsed_json,collect_date,rider_user_id,rider_name,phone_number')
    .eq('source_menu', 'delivery_status')
    .like('dedupe_key', `${partnerId}:%`)
    .limit(3000);

  let { data, error } = await base().eq('collect_date', today);
  if (error) return { error };
  // 오늘분이 없으면 빈 스냅샷으로 둔다.
  // 예전처럼 최신(며칠 전)으로 넘어가면 안 뛴 기사가 실적·운행중에 남는다.
  const rows = data || [];
  return {
    snapshotDate: rows.length ? today : '',
    rows
  };
}

async function buildBaeminLive(supabase, region, today, options = {}) {
  const mask = options.maskNames !== false;
  const partnerId = String(region.partnerId || region.key || '').trim().toUpperCase();
  if (!/^DP\d{6,}$/.test(partnerId)) {
    return {
      metrics: { ...emptyMetrics(), sourceNote: '지역에 배민 협력사(DP) 코드가 없어 실시간 집계를 못 합니다' },
      realtimeRanking: []
    };
  }

  // regionRiders 를 밖에서 넘기면 riders 테이블을 한 번만 읽는다.
  // rankingRiders 가 있으면 실시간 순위만 그 집합으로 잡는다(전체열람 기사는 제외).
  const snapshotPromise = loadBaeminDeliverySnapshot(supabase, partnerId, today);
  const ridersPromise = Array.isArray(options.regionRiders)
    ? Promise.resolve(options.regionRiders)
    : loadRidersForRegion(supabase, region);
  const [snapshot, regionRiders] = await Promise.all([snapshotPromise, ridersPromise]);
  const rankingRiders = Array.isArray(options.rankingRiders) ? options.rankingRiders : regionRiders;

  const error = snapshot.error;
  if (error) {
    if (/does not exist|schema cache/i.test(error.message || '')) {
      return { metrics: emptyMetrics(), realtimeRanking: [] };
    }
    throw error;
  }

  const riderIndex = indexRegionRiders(rankingRiders);
  const regionRiderIndex = indexRegionRiders(regionRiders);
  const rows = snapshot.rows || [];
  const slotKey = currentBaeminSlotKey();
  const slotPeakField = {
    morning: ['morningCount', 'completeMorning'],
    afternoon: ['afternoonCount', 'completeAfternoon'],
    evening: ['eveningCount', 'completeEvening'],
    midnight: ['midnightCount', 'completeMidnight']
  }[slotKey] || ['eveningCount', 'completeEvening'];

  let driving = 0;
  let slotComplete = 0;
  const operatingByDriver = new Map();
  const operatingLiveMap = new Map();
  // 지역 등록 기사만 순위 — 같은 기사 중복 행은 최대 완료콜 유지
  const rankingByDriver = new Map();
  rows.forEach(row => {
    const parsed = row.parsed_json || {};
    const statusDesc = String(parsed.statusDesc || parsed.status_desc || '').trim();
    if (isDrivingStatus(statusDesc)) {
      driving += 1;
      const operatingRider = matchRegionRider(regionRiderIndex, {
        ...parsed,
        userId: parsed.userId || parsed.riderId || row.rider_user_id,
        riderName: parsed.riderName || parsed.rider_name || parsed.name || row.rider_name,
        phone: parsed.phone || parsed.phoneNumber || row.phone_number
      });
      if (operatingRider) {
        operatingLiveMap.set(operatingRider.id, {
          acceptRateFromDelivery: calcAcceptRateFromDelivery(parsed)
        });
        operatingByDriver.set(operatingRider.id, {
          driverId: operatingRider.id,
          name: operatingRider.name || '-',
          status: statusDesc || '운행중',
          callCount: Math.max(0, Math.round(Number(parsed.totalComplete || parsed.total_complete || 0)))
        });
      }
    }
    // 콜달성 대시보드와 동일: DP 스냅샷 전체의 시간대 완료콜 합
    slotComplete += Math.max(
      0,
      Math.round(Number(parsed[slotPeakField[0]] ?? parsed[slotPeakField[1]] ?? 0))
    );
    const complete = Math.max(0, Math.round(Number(parsed.totalComplete || parsed.total_complete || 0)));
    if (complete <= 0) return;
    const matched = matchRegionRider(riderIndex, {
      ...parsed,
      userId: parsed.userId || parsed.riderId || row.rider_user_id,
      riderName: parsed.riderName || parsed.rider_name || parsed.name || row.rider_name,
      phone: parsed.phone || parsed.phoneNumber || row.phone_number
    });
    if (!matched) return;
    const prev = rankingByDriver.get(matched.id);
    if (!prev || complete > prev.callCount) {
      rankingByDriver.set(matched.id, {
        driverId: matched.id,
        name: maskName(matched.name || '-', mask),
        callCount: complete
      });
    }
  });

  const top = [...rankingByDriver.values()]
    .sort((a, b) => b.callCount - a.callCount || a.name.localeCompare(b.name, 'ko'))
    .slice(0, 10)
    .map((row, index) => ({ ...row, rank: index + 1 }));

  // 할당/남은할당 = 콜 목표 기준 (배민현황·콜달성 대시보드와 동일).
  // 예전처럼 할당(콜) - 운행중(명) 하면 단위가 섞여 중구B가 36-7=29 로 어긋났다.
  let assigned = 0;
  let setCount = 1;
  let quotaNote = '';
  try {
    const [setCountMap, matrix] = await Promise.all([
      readPartnerSetCountMap(),
      readWeekdayQuotaMatrix()
    ]);
    setCount = normalizeSetCount(setCountMap?.[partnerId]?.setCount) || 1;
    const targets = computeSlotTargets(setCount, today, matrix);
    assigned = Math.max(0, Math.round(Number(targets[slotKey] || 0)));
  } catch (settingsError) {
    console.warn('[BREM][region-ranking] 할당 설정 읽기 실패:', settingsError?.message || settingsError);
    assigned = Math.max(0, Math.round(Number(computeSlotTargets(1, today)[slotKey] || 0)));
    quotaNote = ' · 할당은 기본표(세트수·요일할당 설정 읽기 실패)';
  }

  const remaining = Math.max(0, assigned - slotComplete);
  const slotLabel = SLOT_LABELS[slotKey] || slotKey;
  const snapshotDate = snapshot.snapshotDate || '';
  const snapshotNote = !rows.length
    ? ' · 오늘 배달현황 수집분이 없습니다'
    : (snapshotDate && snapshotDate !== today ? ` · 배달현황 스냅샷 ${snapshotDate}` : '');

  const operatingRows = [...operatingByDriver.values()]
    .sort((a, b) => b.callCount - a.callCount || a.name.localeCompare(b.name, 'ko'));
  const operatingIds = new Set(operatingRows.map(row => row.driverId));
  const acceptRates = await loadBaeminAcceptRatesBatch(
    supabase,
    regionRiders.filter(rider => operatingIds.has(rider.id)),
    operatingLiveMap
  );

  return {
    metrics: {
      assigned,
      slotComplete,
      operating: driving,
      remaining,
      progressLabel: `${slotComplete}/${assigned}`,
      setCount,
      slotKey,
      slotLabel,
      snapshotDate,
      sourceNote: `배민 ${slotLabel} ${slotComplete}/${assigned} · 운행중 ${driving}명 · ${setCount}세트 · 실시간순위=지역등록 ${regionRiders.length}명 중${snapshotNote}${quotaNote}`
    },
    realtimeRanking: top,
    operatingRiders: operatingRows.map(row => ({
      ...row,
      acceptRate: acceptRates.get(row.driverId) ?? null
    }))
  };
}

async function buildCoupangLive(supabase, region, today, options = {}) {
  const mask = options.maskNames !== false;
  const rankingRiders = Array.isArray(options.rankingRiders)
    ? options.rankingRiders
    : (Array.isArray(options.regionRiders)
      ? options.regionRiders
      : await loadRidersForRegion(supabase, region));
  const vendorId = region.vendorId || '';
  const label = shortCoupangRegion(region.label || region.key);

  const baseQuery = () => supabase
    .from('coupang_collect_items')
    .select('vendor_id,vendor_name,parsed_json,source_menu,collect_date')
    .eq('collect_date', today)
    .in('source_menu', ['peak_realtime', 'vendor_info']);

  let { data, error } = vendorId
    ? await baseQuery().eq('vendor_id', vendorId).limit(5000)
    : await baseQuery().limit(5000);

  if (error) {
    if (/does not exist|schema cache/i.test(error.message || '')) {
      return {
        metrics: {
          ...emptyMetrics(),
          sourceNote: '쿠팡 피크타임·지역요약 크롤링 테이블 없음'
        },
        realtimeRanking: []
      };
    }
    throw error;
  }

  const regionRef = {
    key: vendorId || label,
    vendorId,
    label: displayCoupangRegionLabel(region.vendorName || region.label || '') || region.label || label,
    vendorName: region.vendorName || region.label || ''
  };

  const rows = (data || []).filter(row => {
    const parsed = row.parsed_json || {};
    return coupangVendorMatchesRegion(
      regionRef,
      row.vendor_id || parsed.vendorId,
      row.vendor_name || parsed.vendorName
    );
  });

  const peaksByType = {};
  let vendorInfo = null;
  let operating = 0;

  rows.forEach(row => {
    const parsed = row.parsed_json || {};
    if (row.source_menu === 'peak_realtime') {
      const peakType = String(parsed.peakType || '').toUpperCase();
      if (PEAK_ORDER.includes(peakType)) {
        peaksByType[peakType] = {
          goal: Math.max(0, Number(parsed.goalCount || 0)),
          completed: Math.max(0, Number(parsed.completedCount || 0))
        };
      }
    }
    if (row.source_menu === 'vendor_info') {
      vendorInfo = parsed;
      operating = Math.max(operating, Math.round(Number(parsed.riderOnLineCount || 0)));
    }
  });

  const peakKey = currentCoupangPeakKey();
  const peakLabel = PEAK_LABELS[peakKey] || peakKey;
  const currentPeak = peaksByType[peakKey];
  let assigned = 0;
  let slotComplete = 0;
  let remaining = 0;
  let metricsSource = '';

  if (currentPeak && currentPeak.goal > 0) {
    assigned = formatCoupangCount(currentPeak.goal);
    slotComplete = formatCoupangCount(currentPeak.completed);
    remaining = formatCoupangCount(Math.max(0, currentPeak.goal - currentPeak.completed));
    metricsSource = `피크 ${peakLabel}`;
  } else if (vendorInfo) {
    assigned = formatCoupangCount(vendorInfo.target || 0);
    slotComplete = formatCoupangCount(vendorInfo.completedCount || 0);
    remaining = formatCoupangCount(Math.max(0, assigned - slotComplete));
    metricsSource = '현재시프트';
  }

  const dailyBaseQuery = () => supabase
    .from('coupang_collect_items')
    .select('vendor_id,vendor_name,match_key,phone_number,courier_id,parsed_json,collect_date')
    .eq('collect_date', today)
    .eq('source_menu', 'rider_daily');

  let { data: dailyRows, error: dailyError } = vendorId
    ? await dailyBaseQuery().eq('vendor_id', vendorId).limit(5000)
    : await dailyBaseQuery().limit(5000);

  let realtimeRanking = [];
  let performanceRiders = [];
  if (!dailyError) {
    const filteredDaily = (dailyRows || []).filter(row => {
      const parsed = row.parsed_json || {};
      return coupangVendorMatchesRegion(
        regionRef,
        row.vendor_id || parsed.vendorId,
        row.vendor_name || parsed.vendorName
      );
    });

    const lookup = buildCoupangLookup(rankingRiders.map(rider => ({
      id: rider.id,
      name: rider.name,
      phone: rider.phone || rider.raw_data?.phone || '',
      raw: rider.raw_data || {},
      coupangId: rider.raw_data?.coupangId || rider.raw_data?.coupangLoginKey || ''
    })));
    const rankingIds = new Set(rankingRiders.map(rider => rider.id));
    const rankingByDriver = new Map();
    const performanceByDriver = new Map();

    filteredDaily.forEach(row => {
      const parsed = row.parsed_json || {};
      const driver = resolveDriver({
        matchKey: row.match_key || parsed.matchKey,
        phone: row.phone_number || parsed.phone
      }, lookup);
      if (!driver || !rankingIds.has(driver.id)) return;
      const rawMetrics = metricsFromParsed(parsed);
      const complete = coupangRealtimeCallUnits(rawMetrics.complete);
      if (complete <= 0) return;
      const performance = {
        driverId: driver.id,
        name: driver.name || parsed.name || '-',
        callCount: complete,
        rejectCount: Math.max(0, Math.round(rawMetrics.reject)),
        cancelCount: Math.max(0, Math.round(rawMetrics.cancel))
      };
      const performancePrev = performanceByDriver.get(driver.id);
      if (!performancePrev || complete > performancePrev.callCount) {
        performanceByDriver.set(driver.id, performance);
      }
      const prev = rankingByDriver.get(driver.id);
      if (!prev || complete > prev.callCount) {
        rankingByDriver.set(driver.id, {
          driverId: driver.id,
          name: maskName(driver.name || parsed.name || '-', mask),
          callCount: complete
        });
      }
    });

    realtimeRanking = [...rankingByDriver.values()]
      .filter(row => row.callCount > 0)
      .sort((a, b) => b.callCount - a.callCount || a.name.localeCompare(b.name, 'ko'))
      .slice(0, 10)
      .map((row, index) => ({ ...row, rank: index + 1 }));
    performanceRiders = [...performanceByDriver.values()]
      .sort((a, b) => b.callCount - a.callCount || a.name.localeCompare(b.name, 'ko'));
  }

  const performanceIds = new Set(performanceRiders.map(row => row.driverId));
  const rejectRates = await loadCoupangRejectRatesBatch(
    supabase,
    rankingRiders.filter(rider => performanceIds.has(rider.id))
  );
  performanceRiders = performanceRiders.map(row => ({
    ...row,
    rejectionRate: rejectRates.get(row.driverId) ?? null
  }));

  const metricsNote = Object.keys(peaksByType).length
    ? `쿠팡 피크타임 현황 · 운행중 ${operating}명 · 실시간순위=rider_daily 0.8가중치`
    : metricsSource
      ? `쿠팡 ${metricsSource} ${coupangProgressLabel(slotComplete, assigned)} · 운행중 ${operating}명 · 실시간순위=rider_daily 0.8가중치`
      : '오늘 쿠팡 피크타임·지역요약 크롤링 데이터가 없습니다';

  const peaks = Object.fromEntries(PEAK_ORDER.map(pt => {
    const row = peaksByType[pt] || { goal: 0, completed: 0 };
    return [pt, {
      goal: formatCoupangCount(row.goal),
      completed: formatCoupangCount(row.completed),
      has: Boolean(peaksByType[pt])
    }];
  }));

  return {
    metrics: {
      assigned,
      slotComplete,
      operating,
      remaining,
      progressLabel: assigned > 0 ? coupangProgressLabel(slotComplete, assigned) : undefined,
      peakKey,
      peakLabel,
      peaks,
      collectDate: today,
      sourceNote: realtimeRanking.length
        ? `${metricsNote} · 지역등록 ${rankingRiders.length}명 중`
        : metricsNote
    },
    realtimeRanking,
    performanceRiders
  };
}

function dateKeysBetween(fromDate, toDate) {
  const rows = [];
  const cursor = new Date(`${fromDate}T12:00:00+09:00`);
  const end = new Date(`${toDate}T12:00:00+09:00`);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(end.getTime())) return rows;
  while (cursor <= end && rows.length < 8) {
    rows.push(formatKstDateKey(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return rows;
}

const BAEMIN_SLOT_KEYS = ['morning', 'afternoon', 'evening', 'midnight'];
const BAEMIN_COMPLETE_FIELDS = {
  morning: ['morningCount', 'completeMorning'],
  afternoon: ['afternoonCount', 'completeAfternoon'],
  evening: ['eveningCount', 'completeEvening'],
  midnight: ['midnightCount', 'completeMidnight']
};

function slotRate(completed, goal) {
  const g = Number(goal || 0);
  return g > 0 ? Math.round((Number(completed || 0) / g) * 1000) / 10 : 0;
}

function sumBaeminDeliverySlotTotals(rows) {
  const totals = {
    morning: 0,
    afternoon: 0,
    evening: 0,
    midnight: 0
  };
  (rows || []).forEach(row => {
    const parsed = row?.parsed_json || {};
    BAEMIN_SLOT_KEYS.forEach(key => {
      const fields = BAEMIN_COMPLETE_FIELDS[key];
      totals[key] += Math.max(0, Number(parsed[fields[0]] ?? parsed[fields[1]] ?? 0));
    });
  });
  return totals;
}

/** 오늘(또는 스냅샷 날짜) 칸만 실시간 슬롯으로 덮어쓴다. 지난 날은 이력 그대로. */
function mergeLiveDaySlots(days, liveDate, liveSlots, slotOrder, labels) {
  if (!liveDate || !liveSlots || !Array.isArray(slotOrder) || !slotOrder.length) {
    return Array.isArray(days) ? days : [];
  }
  const list = (Array.isArray(days) ? days : []).map(day => ({
    ...day,
    slots: Array.isArray(day?.slots) ? day.slots.map(slot => ({ ...slot })) : []
  }));
  let day = list.find(item => item.date === liveDate);
  if (!day) {
    day = { date: liveDate, goal: 0, completed: 0, slots: [] };
    list.push(day);
    list.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }
  day.live = true;
  day.slots = slotOrder.map(key => {
    const prev = (day.slots || []).find(slot => slot.key === key) || {};
    const live = liveSlots[key] || {};
    const hasLiveCompleted = live.completed != null && live.completed !== '';
    const hasLiveGoal = live.goal != null && live.goal !== '';
    const goal = hasLiveGoal ? Number(live.goal) : Number(prev.goal || 0);
    const completed = hasLiveCompleted ? Number(live.completed) : Number(prev.completed || 0);
    return {
      key,
      label: prev.label || labels?.[key] || key,
      goal,
      completed,
      rate: slotRate(completed, goal)
    };
  });
  day.goal = day.slots.reduce((sum, slot) => sum + Number(slot.goal || 0), 0);
  day.completed = day.slots.reduce((sum, slot) => sum + Number(slot.completed || 0), 0);
  return list;
}

function totalsFromWeeklyDays(days) {
  const list = Array.isArray(days) ? days : [];
  const goal = list.reduce((sum, row) => sum + Number(row.goal || 0), 0);
  const completed = list.reduce((sum, row) => sum + Number(row.completed || 0), 0);
  return {
    goal,
    completed,
    rate: slotRate(completed, goal),
    days: list
  };
}

async function buildBranchWeeklyProgress(supabase, region, weekStart, weekEnd) {
  if (region.platform === 'baemin') {
    const partnerId = String(region.partnerId || region.key || '').trim().toUpperCase();
    let setCount = 1;
    let matrix = null;
    try {
      const [setMap, quotaMatrix] = await Promise.all([
        readPartnerSetCountMap(),
        readWeekdayQuotaMatrix()
      ]);
      setCount = normalizeSetCount(setMap?.[partnerId]?.setCount) || 1;
      matrix = quotaMatrix;
    } catch (_) {
      // 기본 할당표로 계속 계산한다.
    }
    const dates = dateKeysBetween(weekStart, weekEnd);
    const today = formatKstDateKey(new Date());
    const [historyResult, liveSnapshot] = await Promise.all([
      supabase
        .from('baemin_biz_collect_items')
        .select('collect_date,parsed_json,dedupe_key')
        .eq('source_menu', 'daily_history')
        .gte('collect_date', weekStart)
        .lte('collect_date', weekEnd)
        .like('dedupe_key', `${partnerId}:%`)
        .limit(100),
      today >= weekStart && today <= weekEnd
        ? loadBaeminDeliverySnapshot(supabase, partnerId, today)
        : Promise.resolve({ rows: [], snapshotDate: '' })
    ]);
    const { data, error } = historyResult;
    if (error && !/does not exist|schema cache/i.test(error.message || '')) throw error;
    if (liveSnapshot?.error && !/does not exist|schema cache/i.test(liveSnapshot.error.message || '')) {
      throw liveSnapshot.error;
    }
    const completedByDate = new Map();
    (data || []).forEach(row => {
      const parsed = row.parsed_json || {};
      const date = String(parsed.businessDate || parsed.deliveryDate || row.collect_date || '').slice(0, 10);
      const completed = Math.max(0, Math.round(Number(
        parsed.totalComplete ?? parsed.allDayComplete ?? parsed.completeCount ?? parsed.deliveryCount ?? 0
      )));
      completedByDate.set(date, Math.max(completedByDate.get(date) || 0, completed));
    });
    const parsedByDate = new Map();
    (data || []).forEach(row => {
      const parsed = row.parsed_json || {};
      const date = String(parsed.businessDate || parsed.deliveryDate || row.collect_date || '').slice(0, 10);
      if (!date) return;
      parsedByDate.set(date, parsed);
    });
    let days = dates.map(date => {
      const targets = computeSlotTargets(setCount, date, matrix || undefined);
      const parsed = parsedByDate.get(date) || {};
      const slots = BAEMIN_SLOT_KEYS.map(key => {
        const fields = BAEMIN_COMPLETE_FIELDS[key];
        const goal = Math.max(0, Number(targets?.[key] || 0));
        const completed = Math.max(0, Number(parsed[fields[0]] ?? parsed[fields[1]] ?? 0));
        return {
          key,
          label: SLOT_LABELS[key] || key,
          goal,
          completed,
          rate: slotRate(completed, goal)
        };
      });
      const goal = slots.reduce((sum, slot) => sum + slot.goal, 0);
      const slotCompleted = slots.reduce((sum, slot) => sum + slot.completed, 0);
      const completed = slotCompleted || completedByDate.get(date) || 0;
      return { date, goal, completed, slots };
    });
    const liveDate = String(liveSnapshot?.snapshotDate || today).slice(0, 10);
    const liveRows = liveSnapshot?.rows || [];
    if (liveRows.length && liveDate >= weekStart && liveDate <= weekEnd) {
      const totals = sumBaeminDeliverySlotTotals(liveRows);
      const liveSlots = {};
      BAEMIN_SLOT_KEYS.forEach(key => {
        liveSlots[key] = { completed: totals[key] };
      });
      days = mergeLiveDaySlots(days, liveDate, liveSlots, BAEMIN_SLOT_KEYS, SLOT_LABELS);
    }
    return totalsFromWeeklyDays(days);
  }

  const vendorId = String(region.vendorId || region.key || '').trim();
  const today = formatKstDateKey(new Date());
  const peakQuery = () => supabase
    .from('coupang_collect_items')
    .select('vendor_id,vendor_name,parsed_json,source_menu,collect_date')
    .eq('collect_date', today)
    .eq('source_menu', 'peak_realtime')
    .limit(5000);
  const [weeklyResult, peakResult] = await Promise.all([
    supabase
      .from('coupang_collect_items')
      .select('vendor_id,vendor_name,parsed_json,collect_date')
      .eq('source_menu', 'weekly_performance')
      .gte('collect_date', weekStart)
      .lte('collect_date', weekEnd)
      .limit(1000),
    today >= weekStart && today <= weekEnd
      ? (vendorId ? peakQuery().eq('vendor_id', vendorId) : peakQuery())
      : Promise.resolve({ data: [], error: null })
  ]);
  const { data, error } = weeklyResult;
  if (error && !/does not exist|schema cache/i.test(error.message || '')) throw error;
  if (peakResult?.error && !/does not exist|schema cache/i.test(peakResult.error.message || '')) {
    throw peakResult.error;
  }
  const regionRef = {
    key: vendorId || region.label,
    vendorId,
    label: displayCoupangRegionLabel(region.vendorName || region.label || '') || region.label || '',
    vendorName: region.vendorName || region.label || ''
  };
  const matchesRegion = row => {
    const parsed = row?.parsed_json || {};
    return coupangVendorMatchesRegion(
      regionRef,
      row.vendor_id || parsed.vendorId,
      row.vendor_name || parsed.vendorName
    );
  };
  const dayMap = new Map();
  (data || []).filter(matchesRegion).forEach(row => {
    const parsed = row.parsed_json || {};
    const date = String(parsed.date || parsed.businessDate || row.collect_date || '').slice(0, 10);
    if (!date || date < weekStart || date > weekEnd) return;
    const current = dayMap.get(date) || { date, goal: 0, completed: 0, slotMap: {} };
    const peakKey = String(parsed.peakType || parsed.peakTimeType || '').toUpperCase();
    if (!PEAK_ORDER.includes(peakKey)) return;
    const slot = current.slotMap[peakKey] || {
      key: peakKey,
      label: PEAK_LABELS[peakKey] || peakKey,
      goal: 0,
      completed: 0,
      rate: 0
    };
    slot.goal += Math.max(0, Number(parsed.goalCount || 0));
    slot.completed += Math.max(0, Number(parsed.completedCount || 0));
    slot.rate = slotRate(slot.completed, slot.goal);
    current.slotMap[peakKey] = slot;
    current.goal += Math.max(0, Number(parsed.goalCount || 0));
    current.completed += Math.max(0, Number(parsed.completedCount || 0));
    dayMap.set(date, current);
  });
  let days = [...dayMap.values()]
    .map(day => ({
      date: day.date,
      goal: day.goal,
      completed: day.completed,
      slots: PEAK_ORDER.map(key => day.slotMap[key] || {
        key,
        label: PEAK_LABELS[key] || key,
        goal: 0,
        completed: 0,
        rate: 0
      })
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
  let peakRows = peakResult?.data || [];
  const liveSlots = {};
  peakRows.filter(matchesRegion).forEach(row => {
    const parsed = row.parsed_json || {};
    const peakType = String(parsed.peakType || '').toUpperCase();
    if (!PEAK_ORDER.includes(peakType)) return;
    liveSlots[peakType] = {
      goal: formatCoupangCount(parsed.goalCount || 0),
      completed: formatCoupangCount(parsed.completedCount || 0)
    };
  });
  if (Object.keys(liveSlots).length && today >= weekStart && today <= weekEnd) {
    days = mergeLiveDaySlots(days, today, liveSlots, PEAK_ORDER, PEAK_LABELS);
  }
  return totalsFromWeeklyDays(days);
}

function emptyMetrics() {
  return { assigned: 0, operating: 0, remaining: 0, sourceNote: '' };
}

async function getRiderRegionDashboard(accessToken, query = {}) {
  const me = await getRiderMe(accessToken);
  if (!me.ok) return me;

  const supabase = getServiceClient();
  if (!supabase) {
    return { ok: false, status: 503, error: 'SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.' };
  }

  const platform = normalizePlatform(query.platform || 'baemin');
  const today = formatKstDateKey(new Date());
  const weekStart = normalizeSettlementWeekStart(query.weekStart || today);
  const weekEnd = settlementWeekEnd(weekStart);
  const requestedKey = String(query.regionKey || '').trim();

  let exposure;
  try {
    exposure = await readExposureMap(supabase);
  } catch (error) {
    return { ok: false, status: 500, error: error.message || '노출 설정을 불러오지 못했습니다.' };
  }

  // 라이더 노출 ON 지역 중, 이 기사가 등록된 지역만 대시보드에 보이게 한다.
  // 미노출(hidden) 기사는 해당 지역 대시보드 자체를 숨긴다.
  let riderRow = mapRiderRow({
    id: me.rider?.id,
    name: me.rider?.name,
    phone: me.rider?.phone,
    baemin_id: me.rider?.baemin_id || me.rider?.baeminId,
    raw_data: me.rider?.raw_data || {
      regionBaemin: me.rider?.regionBaemin,
      regionCoupang: me.rider?.regionCoupang
    }
  });
  if (platform === 'coupang') {
    riderRow = (await stampRidersCoupangCompany(supabase, [riderRow]))[0] || riderRow;
  }
  const exposedRaw = listExposedRegions(exposure, platform);
  const zClusters = platform === 'coupang' ? await loadCoupangZClusters(supabase) : null;
  const exposedAll = platform === 'coupang'
    ? collapseCoupangZTwins(await enrichCoupangBranchRegions(supabase, platform, exposedRaw))
    : exposedRaw;
  const regions = filterViewerRegions(exposure, platform, riderRow, exposedAll, zClusters);
  if (!regions.length) {
    const hasAnyExposure = exposedAll.length > 0;
    const hiddenOnly = hasAnyExposure && exposedAll.some(region =>
      riderMatchesRegion(riderRow, region, zClusters)
      && getRiderRegionModeForRegion(exposure, region, riderRow.id) === 'hidden'
    );
    return {
      ok: true,
      platform,
      weekStart,
      weekEnd,
      today,
      regions: [],
      selectedRegionKey: '',
      region: null,
      viewerMode: hiddenOnly ? 'hidden' : 'full',
      dashboardHidden: hiddenOnly,
      metrics: emptyMetrics(),
      realtimeRanking: [],
      weeklyRanking: [],
      message: hiddenOnly
        ? '관리자가 이 계정의 기사대시보드를 미노출로 설정했습니다.'
        : hasAnyExposure
          ? '등록된 지역에 노출된 대시보드가 없습니다. 관리자 「기사지역관리」에서 본인 지역 등록·라이더 노출을 확인하세요.'
          : '관리자가 노출로 설정한 지역이 없습니다.'
    };
  }

  const selected = pickDefaultBranchRegion(regions, requestedKey) || regions[0];

  const coupangDateInfo = platform === 'coupang'
    ? await resolveCoupangRiderDailyDate(supabase, today)
    : null;
  const liveDate = platform === 'coupang' ? coupangDateInfo.collectDate : today;
  const slotKey = platform === 'coupang' ? currentCoupangPeakKey() : currentBaeminSlotKey();
  const cacheKey = `rider|${me.riderId || riderRow.id || '-'}|${platform}|${selected.key}|${weekStart}|${liveDate}|${slotKey}`;
  const cached = readResponseCache(cacheKey);
  if (cached) {
    return { ...cached, regions, selectedRegionKey: selected.key, region: selected };
  }

  let live = { metrics: emptyMetrics(), realtimeRanking: [] };
  let weeklyRanking = [];
  const viewerMode = getRiderRegionModeForRegion(exposure, selected, riderRow.id);
  try {
    const regionRiders = await loadRidersForRegion(supabase, selected);
    // 팀장: 미노출·전체열람·순위만열람 포함 전원을 보되, 팀장 본인(및 다른 팀장)은 순위 목록에서 뺀다.
    // 일반: 올노출·할당만·미노출을 순위에 포함 (전체열람·순위만열람·팀장은 순위 비노출).
    const rankingRiders = viewerMode === 'leader'
      ? filterLeaderViewRankingRiders(exposure, selected, regionRiders)
      : filterRankingRiders(exposure, platform, selected.key, regionRiders, selected);
    const liveOpts = { regionRiders, rankingRiders };
    const weekOpts = { regionRiders, rankingRiders };
    [live, weeklyRanking] = await Promise.all([
      platform === 'coupang'
        ? buildCoupangLive(supabase, selected, liveDate, liveOpts)
        : buildBaeminLive(supabase, selected, today, liveOpts),
      buildWeeklyRanking(supabase, selected, weekStart, weekEnd, weekOpts)
    ]);
  } catch (error) {
    return { ok: false, status: 500, error: error.message || '지역 대시보드를 불러오지 못했습니다.' };
  }

  const payload = {
    ok: true,
    platform,
    weekStart,
    weekEnd,
    today: platform === 'coupang' ? liveDate : today,
    regions,
    selectedRegionKey: selected.key,
    region: selected,
    viewerMode,
    // 할당만: 본인 보드에는 TOP 순위를 숨기고 할당 지표만
    // 순위만열람: 본인 보드에는 순위만 보이고 할당은 숨김
    rankingsHidden: viewerMode === 'metrics',
    metricsHidden: viewerMode === 'rank',
    metrics: viewerMode === 'rank' ? emptyMetrics() : live.metrics,
    realtimeRanking: viewerMode === 'metrics' ? [] : (live.realtimeRanking || []),
    realtimeRankingDisabled: viewerMode === 'metrics'
      ? true
      : live.realtimeRankingDisabled === true,
    realtimeRankingReason: viewerMode === 'metrics'
      ? '할당만 보기 — 실시간·주간 순위는 표시하지 않습니다.'
      : (live.realtimeRankingReason || ''),
    weeklyRanking: viewerMode === 'metrics' ? [] : weeklyRanking,
    message: viewerMode === 'rank' ? '순위만 열람 — 할당은 표시하지 않습니다.' : ''
  };
  writeResponseCache(cacheKey, payload);
  return payload;
}

async function getRiderBranchDashboard(accessToken, query = {}) {
  const me = await getRiderMe(accessToken);
  if (!me.ok) return me;
  const supabase = getServiceClient();
  if (!supabase) {
    return { ok: false, status: 503, error: 'SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.' };
  }

  const platform = normalizePlatform(query.platform || 'baemin');
  const today = formatKstDateKey(new Date());
  const weekStart = normalizeSettlementWeekStart(query.weekStart || today);
  const weekEnd = settlementWeekEnd(weekStart);
  const requestedKey = String(query.regionKey || '').trim();
  const probe = query.probe === true
    || String(query.probe || '').trim() === '1'
    || String(query.probe || '').trim().toLowerCase() === 'true';
  const riderId = me.riderId || me.rider?.id;

  try {
    const exposure = await readExposureMap(supabase);
    const regions = collapseCoupangZTwins(await enrichCoupangBranchRegions(
      supabase,
      platform,
      listBranchManagerRegions(exposure, platform, riderId)
    ));
    if (!regions.length) {
      return {
        ok: true,
        isBranchManager: false,
        probe,
        platform,
        weekStart,
        weekEnd,
        regions: [],
        message: '이 플랫폼에서 등록된 지사장 권한이 없습니다.'
      };
    }
    const selected = pickDefaultBranchRegion(regions, requestedKey) || regions[0];
    if (!isBranchManagerForRegion(exposure, selected, riderId)) {
      return { ok: false, status: 403, error: '이 지역의 지사장 권한이 없습니다.' };
    }

    // 하단 탭 노출은 집계 전에 권한만 확인한다. 집계 오류로 메뉴가 사라지지 않게.
    if (probe) {
      return {
        ok: true,
        isBranchManager: true,
        probe: true,
        platform,
        weekStart,
        weekEnd,
        regions,
        selectedRegionKey: selected.key,
        region: selected
      };
    }

    try {
      const dateInfo = platform === 'coupang'
        ? await resolveCoupangRiderDailyDate(supabase, today)
        : null;
      const liveDate = dateInfo?.collectDate || today;
      const cacheKey = `branch|${riderId}|${platform}|${selected.key}|${weekStart}|${liveDate}`;
      const cached = readResponseCache(cacheKey);
      if (cached) return { ...cached, regions, selectedRegionKey: selected.key, region: selected };

      const regionRiders = await loadRidersForRegion(supabase, selected);
      const options = { maskNames: false, regionRiders, rankingRiders: regionRiders };
      const [live, weeklyProgress, weeklyRanking] = await Promise.all([
        platform === 'coupang'
          ? buildCoupangLive(supabase, selected, liveDate, options)
          : buildBaeminLive(supabase, selected, today, options),
        buildBranchWeeklyProgress(supabase, selected, weekStart, weekEnd),
        buildWeeklyRanking(supabase, selected, weekStart, weekEnd, options)
      ]);
      const payload = {
        ok: true,
        isBranchManager: true,
        platform,
        today: liveDate,
        weekStart,
        weekEnd,
        regions,
        selectedRegionKey: selected.key,
        region: selected,
        registeredCount: regionRiders.length,
        metrics: live.metrics || emptyMetrics(),
        operatingRiders: platform === 'baemin' ? (live.operatingRiders || []) : [],
        performanceRiders: platform === 'coupang' ? (live.performanceRiders || []) : [],
        weeklyProgress,
        weeklyRanking,
        coupangRiderOnlineUnavailable: platform === 'coupang'
      };
      writeResponseCache(cacheKey, payload);
      return payload;
    } catch (error) {
      return {
        ok: true,
        isBranchManager: true,
        platform,
        weekStart,
        weekEnd,
        regions,
        selectedRegionKey: selected.key,
        region: selected,
        registeredCount: 0,
        metrics: emptyMetrics(),
        operatingRiders: [],
        performanceRiders: [],
        weeklyProgress: {},
        weeklyRanking: [],
        message: error.message || '지사관리 현황을 불러오지 못했습니다.'
      };
    }
  } catch (error) {
    return { ok: false, status: 500, error: error.message || '지사관리 현황을 불러오지 못했습니다.' };
  }
}

/**
 * 관리자 기사지역관리: 실시간 TOP10 + 주간 TOP10 (노출 여부와 무관)
 */
async function getAdminRegionRanking(accessToken, query = {}) {
  const { verifyAdminCaller } = require('./admin-users');
  const admin = await verifyAdminCaller(accessToken);
  if (!admin.ok) return admin;

  const supabase = getServiceClient();
  if (!supabase) {
    return { ok: false, status: 503, error: 'SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.' };
  }

  const platform = normalizePlatform(query.platform || 'baemin');
  const today = formatKstDateKey(new Date());
  const weekStart = normalizeSettlementWeekStart(query.weekStart || today);
  const weekEnd = settlementWeekEnd(weekStart);
  let region = {
    key: String(query.regionKey || query.key || '').trim(),
    platform,
    label: String(query.label || query.regionKey || '').trim(),
    partnerId: String(query.partnerId || '').trim(),
    vendorId: String(query.vendorId || '').trim(),
    vendorName: String(query.vendorName || '').trim()
  };
  if (!region.key && !region.partnerId && !region.label) {
    return { ok: false, status: 400, error: '지역 정보가 없습니다.' };
  }
  if (!region.key) region.key = region.partnerId || region.label;
  if (!region.label) region.label = region.key;
  if (platform === 'coupang') {
    region = await attachCoupangRegionName(supabase, region);
  }

  const cacheKey = `admin|${platform}|${region.key}|${weekStart}|${today}|nomask|${platform === 'coupang' ? currentCoupangPeakKey() : currentBaeminSlotKey()}`;
  const cached = readResponseCache(cacheKey);
  if (cached) return cached;

  try {
    const exposure = await readExposureMap(supabase);
    const regionRiders = await loadRidersForRegion(supabase, region);
    // 관리자 화면도 기사앱과 동일: 팀장·전체열람·순위만열람은 순위에서 제외 (미노출은 집계 포함)
    const rankingRiders = filterRankingRiders(exposure, platform, region.key, regionRiders, region);
    const shared = { maskNames: false, regionRiders, rankingRiders };
    const coupangDateInfo = platform === 'coupang'
      ? await resolveCoupangRiderDailyDate(supabase, today)
      : null;
    const liveDate = platform === 'coupang' ? coupangDateInfo.collectDate : today;
    const [live, weeklyRanking] = await Promise.all([
      platform === 'coupang'
        ? buildCoupangLive(supabase, region, liveDate, shared)
        : buildBaeminLive(supabase, region, today, shared),
      buildWeeklyRanking(supabase, region, weekStart, weekEnd, shared)
    ]);
    const payload = {
      ok: true,
      platform,
      today: platform === 'coupang' ? liveDate : today,
      weekStart,
      weekEnd,
      region,
      registeredCount: regionRiders.length,
      rankingCount: rankingRiders.length,
      metrics: live.metrics,
      realtimeRanking: live.realtimeRanking || [],
      realtimeRankingDisabled: live.realtimeRankingDisabled === true,
      realtimeRankingReason: live.realtimeRankingReason || '',
      weeklyRanking: weeklyRanking || [],
      realtimeFirst: (live.realtimeRanking || [])[0] || null,
      weeklyFirst: (weeklyRanking || [])[0] || null,
      collectDate: platform === 'coupang' ? liveDate : today,
      dateNote: platform === 'coupang' && coupangDateInfo?.fallback
        ? `rider_daily ${liveDate} (오늘 ${coupangDateInfo.requestedDate} 수집분 없음)`
        : ''
    };
    writeResponseCache(cacheKey, payload);
    return payload;
  } catch (error) {
    return { ok: false, status: 500, error: error.message || '지역 순위를 불러오지 못했습니다.' };
  }
}

async function getAdminRegionExposure(accessToken) {
  const { verifyAdminCaller } = require('./admin-users');
  const admin = await verifyAdminCaller(accessToken);
  if (!admin.ok) return admin;
  const supabase = getServiceClient();
  if (!supabase) {
    return { ok: false, status: 503, error: 'SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.' };
  }
  try {
    const exposure = await readExposureMap(supabase);
    return { ok: true, exposure };
  } catch (error) {
    return { ok: false, status: 500, error: error.message || '노출 설정을 불러오지 못했습니다.' };
  }
}

/**
 * 선택 쿠팡 지역의 오늘 rider_daily 크롤 ↔ ERP 기사 매칭 미리보기.
 */
async function getAdminRegionCoupangCrawlMatch(accessToken, query = {}) {
  const { verifyAdminCaller } = require('./admin-users');
  const admin = await verifyAdminCaller(accessToken);
  if (!admin.ok) return admin;

  const supabase = getServiceClient();
  if (!supabase) {
    return { ok: false, status: 503, error: 'SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.' };
  }

  const vendorId = String(query.vendorId || '').trim();
  const label = String(query.label || query.regionKey || '').trim();
  const short = shortCoupangRegion(label);
  if (!vendorId && !short) {
    return { ok: false, status: 400, error: '쿠팡 vendorId 또는 지역명이 필요합니다.' };
  }

  const dateInfo = await resolveCoupangRiderDailyDate(supabase, query.date || '');
  const collectDate = dateInfo.collectDate;
  const baseQuery = () => supabase
    .from('coupang_collect_items')
    .select('vendor_id,vendor_name,match_key,phone_number,courier_id,rider_name,parsed_json,collect_date')
    .eq('collect_date', collectDate)
    .eq('source_menu', 'rider_daily');

  let { data: crawlRows, error: crawlError } = vendorId
    ? await baseQuery().eq('vendor_id', vendorId).limit(5000)
    : await baseQuery().limit(5000);
  if (crawlError) {
    return { ok: false, status: 500, error: crawlError.message || '쿠팡 라이더일일 크롤을 불러오지 못했습니다.' };
  }

  const targetRegion = {
    key: vendorId || short,
    vendorId,
    label: displayCoupangRegionLabel(label) || short || label,
    vendorName: label
  };
  const rowsFiltered = (crawlRows || []).filter(row => {
    const parsed = row.parsed_json || {};
    return coupangVendorMatchesRegion(targetRegion, row.vendor_id || parsed.vendorId, row.vendor_name || parsed.vendorName);
  });
  const zClusters = await loadCoupangZClusters(supabase);

  let riderRows;
  try {
    riderRows = await fetchAllRidersLite(supabase);
  } catch (riderError) {
    return { ok: false, status: 500, error: riderError.message || '기사 목록을 불러오지 못했습니다.' };
  }

  const drivers = (riderRows || []).map(row => {
    const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
    return {
      id: String(row.id || ''),
      name: String(row.name || raw.name || ''),
      phone: String(row.phone || raw.phone || ''),
      coupangId: String(raw.coupangId || raw.coupangLoginKey || ''),
      coupangLoginKey: String(raw.coupangLoginKey || ''),
      regionCoupang: String(raw.regionCoupang || '').trim(),
      raw
    };
  }).filter(driver => driver.id);

  const lookup = buildCoupangLookup(drivers);

  function regionMatchesTarget(regionValue) {
    return riderMatchesRegion(
      { regionCoupang: regionValue },
      { ...targetRegion, platform: 'coupang' },
      zClusters
    );
  }

  const seen = new Set();
  const rows = [];
  rowsFiltered.forEach(row => {
    const parsed = row.parsed_json || {};
    const matchKey = String(row.match_key || parsed.matchKey || '').trim();
    const courierId = String(row.courier_id || parsed.courierId || '').trim();
    const identity = matchKey || courierId;
    if (!identity || seen.has(identity)) return;
    seen.add(identity);

    const crawlName = String(
      row.rider_name || parsed.name || parsed.riderName || ''
    ).trim();
    const phone = String(row.phone_number || parsed.phone || '').trim();
    const driver = resolveDriver({ matchKey, phone, courierId }, lookup);
    const currentRegion = driver ? String(driver.regionCoupang || '').trim() : '';

    let status = 'unregistered';
    if (driver) {
      status = regionMatchesTarget(currentRegion) ? 'already' : 'assignable';
    }

    rows.push({
      matchKey,
      coupangId: courierId || matchKey,
      crawlName: crawlName || '-',
      phone,
      driverId: driver?.id || '',
      driverName: driver?.name || '',
      currentRegion,
      status,
      targetRegion: displayCoupangRegionLabel(label) || short || label
    });
  });

  rows.sort((a, b) => {
    const order = { assignable: 0, unregistered: 1, already: 2 };
    const d = (order[a.status] ?? 9) - (order[b.status] ?? 9);
    if (d) return d;
    return String(a.crawlName).localeCompare(String(b.crawlName), 'ko');
  });

  const summary = {
    total: rows.length,
    already: rows.filter(r => r.status === 'already').length,
    assignable: rows.filter(r => r.status === 'assignable').length,
    unregistered: rows.filter(r => r.status === 'unregistered').length
  };

  return {
    ok: true,
    platform: 'coupang',
    vendorId,
    label: short || label,
    today: collectDate,
    collectDate,
    snapshotDate: collectDate,
    dateNote: dateInfo.fallback
      ? `rider_daily ${collectDate} (요청일 ${dateInfo.requestedDate} 수집분 없음)`
      : '',
    summary,
    rows
  };
}

/**
 * 선택 DP의 오늘 배달현황 크롤 ↔ 전체 ERP 배민ID 매칭 미리보기.
 * 기사지역관리 「크롤링으로 지역등록」용.
 */
async function getAdminRegionCrawlMatch(accessToken, query = {}) {
  const platform = normalizePlatform(query.platform || 'baemin');
  if (platform === 'coupang') {
    return getAdminRegionCoupangCrawlMatch(accessToken, query);
  }
  const { verifyAdminCaller } = require('./admin-users');
  const admin = await verifyAdminCaller(accessToken);
  if (!admin.ok) return admin;

  const supabase = getServiceClient();
  if (!supabase) {
    return { ok: false, status: 503, error: 'SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.' };
  }

  const partnerId = String(query.partnerId || query.regionKey || query.key || '').trim().toUpperCase();
  const label = String(query.label || '').trim();
  if (!/^DP\d{6,}$/.test(partnerId)) {
    return { ok: false, status: 400, error: '배민 협력사(DP) 코드가 필요합니다.' };
  }

  const today = formatKstDateKey(new Date());
  const snapshot = await loadBaeminDeliverySnapshot(supabase, partnerId, today);
  if (snapshot.error) {
    return { ok: false, status: 500, error: snapshot.error.message || '배달현황 크롤을 불러오지 못했습니다.' };
  }

  // 전체 기사 — 페이지네이션으로 전원 로드 후 배민ID·로그인ID·이름 매칭
  let riderRows;
  try {
    riderRows = await fetchAllRidersLite(supabase);
  } catch (riderError) {
    return { ok: false, status: 500, error: riderError.message || '기사 목록을 불러오지 못했습니다.' };
  }

  const lookup = buildBaeminDriverLookup(riderRows);

  function regionMatchesTarget(regionValue) {
    const value = String(regionValue || '').trim();
    if (!value) return false;
    return value === label
      || value === partnerId
      || (partnerId && value.includes(partnerId));
  }

  const seen = new Set();
  const rows = [];
  (snapshot.rows || []).forEach(row => {
    const parsed = row.parsed_json || {};
    const baeminId = String(
      parsed.userId || parsed.riderId || parsed.rider_user_id || parsed.baeminId || row.rider_user_id || ''
    ).trim();
    const idKey = baeminIdMatchKey(baeminId);
    if (!idKey || seen.has(idKey)) return;
    seen.add(idKey);

    const crawlName = String(
      parsed.riderName || parsed.rider_name || parsed.name || row.rider_name || ''
    ).trim();
    const phone = String(parsed.phone || parsed.phoneNumber || row.phone_number || '').trim();
    const resolved = resolveBaeminCrawlDriver(lookup, baeminId, crawlName, phone);
    const driver = resolved.driver;
    const matchBy = resolved.matchBy;
    const currentRegion = driver
      ? String(driver.regionBaemin || driver.raw_data?.regionBaemin || '').trim()
      : '';

    let status = 'unregistered';
    if (driver) {
      status = regionMatchesTarget(currentRegion) ? 'already' : 'assignable';
    }

    rows.push({
      baeminId: baeminId || idKey,
      baeminIdKey: idKey,
      crawlName: crawlName || '-',
      driverId: driver?.id || '',
      driverName: driver?.name || '',
      erpBaeminId: driver?.baeminId || '',
      currentRegion,
      status,
      matchBy,
      targetRegion: label || partnerId
    });
  });

  rows.sort((a, b) => {
    const order = { assignable: 0, unregistered: 1, already: 2 };
    const d = (order[a.status] ?? 9) - (order[b.status] ?? 9);
    if (d) return d;
    return String(a.crawlName).localeCompare(String(b.crawlName), 'ko');
  });

  const summary = {
    total: rows.length,
    already: rows.filter(r => r.status === 'already').length,
    assignable: rows.filter(r => r.status === 'assignable').length,
    unregistered: rows.filter(r => r.status === 'unregistered').length
  };

  return {
    ok: true,
    partnerId,
    label: label || partnerId,
    today,
    snapshotDate: snapshot.snapshotDate || '',
    summary,
    rows
  };
}

/**
 * 쿠팡 rider_daily 크롤의 vendor(클러스터)별 ERP 기사 자동 배정 미리보기.
 * 지역별 수집 없이 한 번에 받은 rider_daily 에 vendorId/vendorName 이 있으면
 * 4글자 클러스터(울산남 등)로 묶어 배정 후보를 만든다.
 */
async function getAdminCoupangClusterCrawlAssign(accessToken, query = {}) {
  const { verifyAdminCaller } = require('./admin-users');
  const admin = await verifyAdminCaller(accessToken);
  if (!admin.ok) return admin;

  const supabase = getServiceClient();
  if (!supabase) {
    return { ok: false, status: 503, error: 'SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.' };
  }

  const dateInfo = await resolveCoupangRiderDailyDate(supabase, query.date || '');
  const collectDate = dateInfo.collectDate;
  const { data: crawlRows, error: crawlError } = await supabase
    .from('coupang_collect_items')
    .select('vendor_id,vendor_name,match_key,phone_number,courier_id,rider_name,parsed_json,collect_date')
    .eq('collect_date', collectDate)
    .eq('source_menu', 'rider_daily')
    .limit(20000);
  if (crawlError) {
    return { ok: false, status: 500, error: crawlError.message || '쿠팡 라이더일일 크롤을 불러오지 못했습니다.' };
  }

  let riderRows;
  try {
    riderRows = await fetchAllRidersLite(supabase);
  } catch (riderError) {
    return { ok: false, status: 500, error: riderError.message || '기사 목록을 불러오지 못했습니다.' };
  }

  const drivers = (riderRows || []).map(row => {
    const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
    return {
      id: String(row.id || ''),
      name: String(row.name || raw.name || ''),
      phone: String(row.phone || raw.phone || ''),
      coupangId: String(raw.coupangId || raw.coupangLoginKey || ''),
      coupangLoginKey: String(raw.coupangLoginKey || ''),
      regionCoupang: String(raw.regionCoupang || '').trim(),
      raw
    };
  }).filter(driver => driver.id);

  const lookup = buildCoupangLookup(drivers);
  const bestByDriver = new Map();
  const noVendorRows = [];
  const unregistered = [];
  const { collectOperatingCoupangVendorIds } = require('./coupang-admin-access');
  const { loadAdminRegistry } = require('./admin-registry');
  const operatingList = collectOperatingCoupangVendorIds(await loadAdminRegistry(supabase).catch(() => []));
  const operatingVendorIds = Array.isArray(operatingList) ? new Set(operatingList) : null;

  (crawlRows || []).forEach(row => {
    const parsed = row.parsed_json || {};
    const vendorId = String(row.vendor_id || parsed.vendorId || '').trim();
    const vendorName = String(row.vendor_name || parsed.vendorName || '').trim();
    if (operatingVendorIds && !operatingVendorIds.has(vendorId)) return;
    const cluster = displayCoupangRegionLabel(vendorName) || shortCoupangRegionLabel(vendorName) || '';
    const matchKey = String(row.match_key || parsed.matchKey || '').trim();
    const courierId = String(row.courier_id || parsed.courierId || '').trim();
    const crawlName = String(row.rider_name || parsed.name || parsed.riderName || '').trim();
    const phone = String(row.phone_number || parsed.phone || '').trim();
    const completeCount = metricsFromParsed(parsed).complete;

    if (!cluster) {
      noVendorRows.push({
        matchKey,
        coupangId: courierId || matchKey,
        crawlName: crawlName || '-',
        phone,
        completeCount: Math.round(completeCount * 10) / 10
      });
      return;
    }

    const driver = resolveDriver({ matchKey, phone, courierId }, lookup);
    if (!driver) {
      unregistered.push({
        cluster,
        vendorId,
        vendorName,
        matchKey,
        coupangId: courierId || matchKey,
        crawlName: crawlName || '-',
        phone,
        completeCount: Math.round(completeCount * 10) / 10
      });
      return;
    }

    const prev = bestByDriver.get(driver.id);
    if (!prev || completeCount > prev.completeCount) {
      bestByDriver.set(driver.id, {
        driverId: driver.id,
        driverName: driver.name || crawlName || '-',
        currentRegion: String(driver.regionCoupang || '').trim(),
        cluster,
        vendorId,
        vendorName,
        completeCount: Math.round(completeCount * 10) / 10,
        crawlName: crawlName || '-'
      });
    }
  });

  const assignments = [];
  const clusterMap = new Map();

  bestByDriver.forEach(entry => {
    const currentDisplay = displayCoupangRegionLabel(entry.currentRegion);
    const sameCluster = shortCoupangRegionLabel(entry.currentRegion) === shortCoupangRegionLabel(entry.cluster);
    const sameZ = coupangRegionIsZ(entry.currentRegion) === coupangRegionIsZ(entry.cluster);
    const status = currentDisplay === entry.cluster || (sameCluster && sameZ) ? 'already' : 'assignable';
    const row = { ...entry, status, targetRegion: entry.cluster };
    assignments.push(row);

    if (!clusterMap.has(entry.cluster)) {
      clusterMap.set(entry.cluster, {
        key: entry.cluster,
        label: entry.cluster,
        vendorId: entry.vendorId,
        vendorName: entry.vendorName,
        assignable: 0,
        already: 0,
        rows: []
      });
    }
    const bucket = clusterMap.get(entry.cluster);
    bucket.rows.push(row);
    if (status === 'assignable') bucket.assignable += 1;
    else bucket.already += 1;
    if (!bucket.vendorId && entry.vendorId) bucket.vendorId = entry.vendorId;
    if (!bucket.vendorName && entry.vendorName) bucket.vendorName = entry.vendorName;
  });

  const clusters = [...clusterMap.values()]
    .sort((a, b) => a.label.localeCompare(b.label, 'ko'));

  const summary = {
    crawlTotal: (crawlRows || []).length,
    matchedDrivers: assignments.length,
    assignable: assignments.filter(r => r.status === 'assignable').length,
    already: assignments.filter(r => r.status === 'already').length,
    unregistered: unregistered.length,
    noVendor: noVendorRows.length,
    clusterCount: clusters.length
  };

  return {
    ok: true,
    platform: 'coupang',
    today: collectDate,
    collectDate,
    dateNote: dateInfo.fallback
      ? `rider_daily ${collectDate} (요청일 ${dateInfo.requestedDate} 수집분 없음 · 쿠팡 영업일 06시 기준)`
      : `rider_daily ${collectDate}`,
    summary,
    clusters,
    assignments,
    unregistered,
    noVendorRows
  };
}

function partnerIdFromDeliveryDedupeKey(dedupeKey) {
  const head = String(dedupeKey || '').split(':')[0].trim().toUpperCase();
  return /^DP\d{6,}$/.test(head) ? head : '';
}

function baeminCrawlCompleteCount(parsed) {
  const n = Number(
    parsed?.allDayComplete
    ?? parsed?.totalComplete
    ?? parsed?.completeCount
    ?? parsed?.deliveryCount
    ?? 0
  );
  return Number.isFinite(n) ? n : 0;
}

function baeminRegionAlreadyAssigned(currentRegion, label, partnerId) {
  const value = String(currentRegion || '').trim();
  if (!value) return false;
  const name = String(label || '').trim();
  const pid = String(partnerId || '').trim().toUpperCase();
  return value === name
    || value === pid
    || (pid.length >= 6 && value.toUpperCase().includes(pid));
}

async function resolveBaeminDeliveryStatusDate(supabase, preferredDate = '') {
  const today = formatKstDateKey(new Date());
  const want = String(preferredDate || '').slice(0, 10);
  const candidates = [];
  if (want) candidates.push(want);
  if (!candidates.includes(today)) candidates.push(today);

  for (const date of candidates) {
    const { count, error } = await supabase
      .from('baemin_biz_collect_items')
      .select('*', { count: 'exact', head: true })
      .eq('source_menu', 'delivery_status')
      .eq('collect_date', date);
    if (!error && (count || 0) > 0) {
      return { collectDate: date, requestedDate: want || today, fallback: date !== (want || today) };
    }
  }

  const { data } = await supabase
    .from('baemin_biz_collect_items')
    .select('collect_date')
    .eq('source_menu', 'delivery_status')
    .order('collect_date', { ascending: false })
    .limit(1);
  const latest = String(data?.[0]?.collect_date || '').slice(0, 10);
  if (latest) {
    return { collectDate: latest, requestedDate: want || today, fallback: true };
  }
  return { collectDate: want || today, requestedDate: want || today, fallback: false };
}

async function loadAllBaeminDeliveryStatus(supabase, collectDate) {
  const pageSize = 1000;
  const all = [];
  for (let from = 0; from < 20000; from += pageSize) {
    const { data, error } = await supabase
      .from('baemin_biz_collect_items')
      .select('dedupe_key,parsed_json,collect_date,rider_user_id,rider_name')
      .eq('source_menu', 'delivery_status')
      .eq('collect_date', collectDate)
      .range(from, from + pageSize - 1);
    if (error) return { error, rows: [] };
    all.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return { rows: all };
}

/**
 * 오늘(없으면 최근) 배달현황 크롤을 등록 DP별로 묶어 ERP 기사 일괄 배정 미리보기.
 * 쿠팡 「클러스터 크롤 배정」과 같은 화면에서 쓴다.
 */
async function getAdminBaeminRegionCrawlAssign(accessToken, query = {}) {
  const { verifyAdminCaller } = require('./admin-users');
  const admin = await verifyAdminCaller(accessToken);
  if (!admin.ok) return admin;

  const supabase = getServiceClient();
  if (!supabase) {
    return { ok: false, status: 503, error: 'SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.' };
  }

  const { readPartnerRegionMap, resolvePartnerDisplay } = require('./baemin-partner-region');
  let regionMap = {};
  try {
    regionMap = await readPartnerRegionMap();
  } catch (error) {
    return { ok: false, status: 500, error: error.message || '배민 지역 목록을 불러오지 못했습니다.' };
  }

  const dateInfo = await resolveBaeminDeliveryStatusDate(supabase, query.date || '');
  const collectDate = dateInfo.collectDate;
  const crawl = await loadAllBaeminDeliveryStatus(supabase, collectDate);
  if (crawl.error) {
    return { ok: false, status: 500, error: crawl.error.message || '배민 배달현황 크롤을 불러오지 못했습니다.' };
  }

  let riderRows;
  try {
    riderRows = await fetchAllRidersLite(supabase);
  } catch (riderError) {
    return { ok: false, status: 500, error: riderError.message || '기사 목록을 불러오지 못했습니다.' };
  }

  const lookup = buildBaeminDriverLookup(riderRows);
  const bestByDriver = new Map();
  const noVendorRows = [];
  const unregistered = [];
  const seenCrawl = new Set();

  (crawl.rows || []).forEach(row => {
    const parsed = row.parsed_json || {};
    const partnerId = partnerIdFromDeliveryDedupeKey(row.dedupe_key)
      || String(parsed.partnerId || parsed.partner_id || '').trim().toUpperCase();
    const display = resolvePartnerDisplay(
      partnerId,
      parsed.partnerName || parsed.partner_name || '',
      parsed.regionName || parsed.displayName || '',
      regionMap
    );
    const label = String(regionMap[partnerId] || display.regionName || display.displayName || '').trim();
    const baeminId = String(
      parsed.userId || parsed.riderId || parsed.rider_user_id || parsed.baeminId || row.rider_user_id || ''
    ).trim();
    const crawlName = String(
      parsed.riderName || parsed.rider_name || parsed.name || row.rider_name || ''
    ).trim();
    const phone = String(parsed.phone || parsed.phoneNumber || '').trim();
    const completeCount = baeminCrawlCompleteCount(parsed);
    const idKey = `${partnerId}:${baeminIdMatchKey(baeminId) || crawlName || phone}`;
    if (seenCrawl.has(idKey)) return;
    seenCrawl.add(idKey);

    if (!/^DP\d{6,}$/.test(partnerId) || !label) {
      noVendorRows.push({
        baeminId,
        crawlName: crawlName || '-',
        completeCount: Math.round(completeCount * 10) / 10
      });
      return;
    }

    const resolved = resolveBaeminCrawlDriver(lookup, baeminId, crawlName, phone);
    const driver = resolved.driver;
    if (!driver) {
      unregistered.push({
        cluster: label,
        partnerId,
        vendorId: partnerId,
        baeminId,
        crawlName: crawlName || '-',
        completeCount: Math.round(completeCount * 10) / 10
      });
      return;
    }

    const prev = bestByDriver.get(driver.id);
    if (!prev || completeCount > prev.completeCount) {
      bestByDriver.set(driver.id, {
        driverId: driver.id,
        driverName: driver.name || crawlName || '-',
        currentRegion: String(driver.regionBaemin || '').trim(),
        cluster: label,
        partnerId,
        vendorId: partnerId,
        vendorName: label,
        targetRegion: label,
        completeCount: Math.round(completeCount * 10) / 10,
        crawlName: crawlName || '-',
        matchBy: resolved.matchBy
      });
    }
  });

  const assignments = [];
  const clusterMap = new Map();
  bestByDriver.forEach(entry => {
    const status = baeminRegionAlreadyAssigned(entry.currentRegion, entry.cluster, entry.partnerId)
      ? 'already'
      : 'assignable';
    const row = { ...entry, status };
    assignments.push(row);
    if (!clusterMap.has(entry.cluster)) {
      clusterMap.set(entry.cluster, {
        key: entry.partnerId,
        label: entry.cluster,
        partnerId: entry.partnerId,
        assignable: 0,
        already: 0,
        rows: []
      });
    }
    const bucket = clusterMap.get(entry.cluster);
    bucket.rows.push(row);
    if (status === 'assignable') bucket.assignable += 1;
    else bucket.already += 1;
  });

  const clusters = [...clusterMap.values()]
    .sort((a, b) => a.label.localeCompare(b.label, 'ko'));
  const summary = {
    crawlTotal: (crawl.rows || []).length,
    matchedDrivers: assignments.length,
    assignable: assignments.filter(r => r.status === 'assignable').length,
    already: assignments.filter(r => r.status === 'already').length,
    unregistered: unregistered.length,
    noVendor: noVendorRows.length,
    clusterCount: clusters.length
  };

  return {
    ok: true,
    platform: 'baemin',
    today: collectDate,
    collectDate,
    dateNote: dateInfo.fallback
      ? `배달현황 ${collectDate} (요청일 ${dateInfo.requestedDate} 수집분 없음 · 최근 수집일)`
      : `배달현황 ${collectDate}`,
    summary,
    clusters,
    assignments,
    unregistered,
    noVendorRows
  };
}

async function upsertExposureMap(supabase, next) {
  const { error } = await supabase.from('settings').upsert({
    key: EXPOSURE_KEY,
    value: next,
    updated_at: new Date().toISOString()
  }, { onConflict: 'key' });
  if (error) throw error;
  clearResponseCache();
  return next;
}

async function saveAdminRegionExposure(accessToken, body = {}) {
  const { verifyAdminCaller } = require('./admin-users');
  const admin = await verifyAdminCaller(accessToken);
  if (!admin.ok) return admin;
  const supabase = getServiceClient();
  if (!supabase) {
    return { ok: false, status: 503, error: 'SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.' };
  }

  const platform = normalizePlatform(body.platform);
  const key = String(body.key || '').trim();
  if (!key) return { ok: false, status: 400, error: '지역 키가 없습니다.' };

  // 기사별 옵션 저장 (기본=올노출).
  // - driverId: 단건
  // - driverIds: 일괄 (전체 올노출/미노출 등)
  const driverIdsBulk = Array.isArray(body.driverIds)
    ? body.driverIds.map(id => String(id || '').trim()).filter(Boolean)
    : [];
  const driverId = String(body.driverId || '').trim();
  if (driverId && body.branchManager != null) {
    try {
      const exposure = await readExposureMap(supabase);
      const side = { ...(exposure[platform] || {}) };
      const prev = side[key] && typeof side[key] === 'object' ? side[key] : {};
      const branchManagers = {
        ...(prev.branchManagers && typeof prev.branchManagers === 'object' ? prev.branchManagers : {})
      };
      if (body.branchManager === true) {
        branchManagers[driverId] = { enabled: true, updatedAt: new Date().toISOString() };
      } else {
        delete branchManagers[driverId];
      }
      const now = new Date().toISOString();
      side[key] = {
        ...prev,
        exposed: prev.exposed === true || body.exposed === true,
        label: String(body.label || prev.label || key).trim() || key,
        partnerId: String(body.partnerId || prev.partnerId || '').trim(),
        vendorId: String(body.vendorId || prev.vendorId || '').trim(),
        vendorName: String(body.vendorName || prev.vendorName || '').trim(),
        branchManagers,
        updatedAt: now
      };
      const next = await upsertExposureMap(supabase, {
        ...exposure,
        [platform]: side,
        updatedAt: now
      });
      return { ok: true, exposure: next, branchManager: body.branchManager === true };
    } catch (error) {
      return { ok: false, status: 500, error: error.message || '지사장 권한을 저장하지 못했습니다.' };
    }
  }
  if (driverId || driverIdsBulk.length) {
    try {
      const exposure = await readExposureMap(supabase);
      const side = { ...(exposure[platform] || {}) };
      const prev = side[key] && typeof side[key] === 'object' ? side[key] : {};
      const riders = { ...(prev.riders && typeof prev.riders === 'object' ? prev.riders : {}) };
      const mode = normalizeRiderRegionMode(body.mode);
      const regionDefault = body.defaultRiderMode != null
        ? normalizeRegionDefaultRiderMode(body.defaultRiderMode)
        : readRegionEntryDefault(prev);
      const targets = driverIdsBulk.length ? driverIdsBulk : [driverId];
      const now = new Date().toISOString();
      targets.forEach(id => {
        if (mode === regionDefault) {
          // 이 지역 기본값과 같으면 맵에서 지운다. 조회 시 지역 기본으로 되돌아온다.
          delete riders[id];
        } else {
          riders[id] = {
            mode, // dashboard | rank | metrics | leader | hidden | full
            updatedAt: now
          };
        }
      });
      const wasExposed = prev.exposed === true || prev.exposed === 1
        || ((!prev.exposed && body.exposed === true));
      side[key] = {
        ...prev,
        // 기사 옵션만 바꿀 때는 지역 노출을 끄지 않는다. (미존재 키 + body.exposed 로 ON 유지 가능)
        exposed: wasExposed,
        label: String(body.label || prev.label || key).trim() || key,
        partnerId: String(body.partnerId || prev.partnerId || '').trim(),
        vendorId: String(body.vendorId || prev.vendorId || '').trim(),
        vendorName: String(body.vendorName || prev.vendorName || '').trim(),
        riders,
        updatedAt: now
      };
      if (body.defaultRiderMode != null) {
        if (regionDefault === DEFAULT_RIDER_REGION_MODE) delete side[key].defaultRiderMode;
        else side[key].defaultRiderMode = regionDefault;
      }
      if (regionEntryIsEmpty(side[key])) {
        delete side[key];
      }
      const next = await upsertExposureMap(supabase, {
        ...exposure,
        [platform]: side,
        updatedAt: now
      });
      return { ok: true, exposure: next, updatedCount: targets.length };
    } catch (error) {
      return { ok: false, status: 500, error: error.message || '기사 노출 옵션을 저장하지 못했습니다.' };
    }
  }

  try {
    const exposure = await readExposureMap(supabase);
    const side = { ...(exposure[platform] || {}) };
    const exposed = body.exposed === true;
    const prev = side[key] && typeof side[key] === 'object' ? side[key] : {};
    const riders = prev.riders && typeof prev.riders === 'object' ? prev.riders : {};
    const branchManagers = prev.branchManagers && typeof prev.branchManagers === 'object'
      ? prev.branchManagers
      : {};
    const defaultRiderMode = body.defaultRiderMode != null
      ? normalizeRegionDefaultRiderMode(body.defaultRiderMode)
      : readRegionEntryDefault(prev);
    const nextEntry = {
      ...prev,
      exposed,
      label: String(body.label || prev.label || key).trim() || key,
      partnerId: String(body.partnerId || prev.partnerId || '').trim(),
      vendorId: String(body.vendorId || prev.vendorId || '').trim(),
      vendorName: String(body.vendorName || prev.vendorName || '').trim(),
      riders,
      branchManagers,
      updatedAt: new Date().toISOString()
    };
    if (defaultRiderMode === DEFAULT_RIDER_REGION_MODE) delete nextEntry.defaultRiderMode;
    else nextEntry.defaultRiderMode = defaultRiderMode;
    if (!exposed && regionEntryIsEmpty({ ...nextEntry, exposed: false })) {
      delete side[key];
    } else {
      side[key] = nextEntry;
    }
    const next = await upsertExposureMap(supabase, {
      ...exposure,
      [platform]: side,
      updatedAt: new Date().toISOString()
    });
    return { ok: true, exposure: next };
  } catch (error) {
    return { ok: false, status: 500, error: error.message || '노출 설정을 저장하지 못했습니다.' };
  }
}

module.exports = {
  EXPOSURE_KEY,
  DEFAULT_RIDER_REGION_MODE,
  getRiderRegionDashboard,
  getRiderBranchDashboard,
  getAdminRegionRanking,
  getAdminRegionCrawlMatch,
  getAdminCoupangClusterCrawlAssign,
  getAdminBaeminRegionCrawlAssign,
  getAdminRegionExposure,
  saveAdminRegionExposure,
  // 기본값 변경 검증용 (scripts/_test-region-mode-default.js)
  __test: {
    normalizeRiderRegionMode,
    getRiderRegionMode,
    getRiderRegionModeForRegion,
    getRegionDefaultRiderMode,
    normalizeRegionDefaultRiderMode,
    filterRankingRiders,
    filterLeaderViewRankingRiders,
    filterViewerRegions,
    isBranchManagerForRegion,
    listBranchManagerRegions,
    pickDefaultBranchRegion,
    decorateCoupangBranchRegion,
    collapseCoupangZTwins,
    riderMatchesRegion,
    withCollectedCoupangCompany,
    stampRidersCoupangCompany,
    escapePostgrestValue,
    mergeLiveDaySlots,
    sumBaeminDeliverySlotTotals,
    buildBranchWeeklyProgress
  }
};
