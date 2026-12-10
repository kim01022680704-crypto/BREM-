const BremWeeklySettlement = (function () {
  const BAEMIN_SHEET_KEYWORD = '을지_협력사 소속 라이더 정산 확인용';
  // 배민 정산서는 라이더 정산 시트가 항상 두 번째다.
  // 시트명은 파일마다 달라질 수 있어 이름보다 위치를 먼저 본다.
  const BAEMIN_SHEET_INDEX = 1;

  function normalizePlatform(platform) {
    return BremPlatforms.normalize(platform);
  }

  function dateKey(date) {
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')
    ].join('-');
  }

  function addDays(dateValue, days) {
    const date = new Date(`${String(dateValue).slice(0, 10)}T00:00:00`);
    date.setDate(date.getDate() + Number(days || 0));
    return dateKey(date);
  }

  function slugify(value) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '_')
      .replace(/[^\w가-힣_-]+/g, '')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || 'unknown';
  }

  // 배민 사업자가 바뀌어도 같은 권역 정산서는 한 주로 묶는다.
  // `주식회사 119컴퍼니_표준울산북필드B주식회사119컴퍼니_DP…`
  // `배달 이글스_표준울산북필드B배달이글스_DP…` → 권역은 표준울산북필드B.
  const BAEMIN_COMPANY_ALIASES = Object.freeze([
    '주식회사 119컴퍼니',
    '주식회사119컴퍼니',
    '119컴퍼니',
    '119라이더스',
    '119 라이더스',
    '배달 이글스',
    '배달이글스'
  ]);

  function compactBaeminLabel(value) {
    return String(value || '').replace(/[\s_\-–—]+/g, '').toLowerCase();
  }

  function trimBaeminLabelEdges(value) {
    return String(value || '').replace(/^[\s_\-–—]+|[\s_\-–—]+$/g, '').trim();
  }

  function stripBaeminPartnerId(value) {
    return trimBaeminLabelEdges(String(value || '').replace(/[_-\s]*DP\d+\s*$/i, ''));
  }

  function eatCompactPrefix(raw, compactAlias) {
    let index = 0;
    let eaten = 0;
    while (index < raw.length && eaten < compactAlias.length) {
      if (/[\s_\-–—]/.test(raw[index])) {
        index += 1;
        continue;
      }
      index += 1;
      eaten += 1;
    }
    while (index < raw.length && /[\s_\-–—]/.test(raw[index])) index += 1;
    return trimBaeminLabelEdges(raw.slice(index));
  }

  function eatCompactSuffix(raw, compactAlias) {
    let index = raw.length;
    let eaten = 0;
    while (index > 0 && eaten < compactAlias.length) {
      index -= 1;
      if (/[\s_\-–—]/.test(raw[index])) continue;
      eaten += 1;
    }
    while (index > 0 && /[\s_\-–—]/.test(raw[index - 1])) index -= 1;
    return trimBaeminLabelEdges(raw.slice(0, index));
  }

  function sortedBaeminCompanyAliases() {
    return [...BAEMIN_COMPANY_ALIASES]
      .map(alias => ({ alias, compact: compactBaeminLabel(alias) }))
      .sort((a, b) => b.compact.length - a.compact.length);
  }

  function stripBaeminCompanyOnce(teamName) {
    let raw = stripBaeminPartnerId(teamName);
    if (!raw) return '';
    const compact = compactBaeminLabel(raw);
    const aliases = sortedBaeminCompanyAliases();
    for (const item of aliases) {
      if (compact === item.compact) continue;
      if (!compact.startsWith(item.compact)) continue;
      const rest = eatCompactPrefix(raw, item.compact);
      if (rest) return rest;
    }
    for (const item of aliases) {
      if (compact === item.compact) continue;
      if (!compact.endsWith(item.compact)) continue;
      const rest = eatCompactSuffix(raw, item.compact);
      if (rest) return rest;
    }
    return raw;
  }

  function stripBaeminCompanyPrefix(teamName) {
    return canonicalBaeminTeamRegion(teamName);
  }

  function canonicalBaeminTeamRegion(teamName) {
    const original = String(teamName || '').trim();
    let current = original;
    for (let i = 0; i < 6; i += 1) {
      const next = stripBaeminCompanyOnce(current);
      if (next === current) break;
      current = next;
    }
    return stripBaeminPartnerId(current) || original;
  }

  function baeminCompanyLabelFromTeam(teamName) {
    const raw = String(teamName || '').trim();
    if (!raw) return '';
    const compact = compactBaeminLabel(raw);
    for (const item of sortedBaeminCompanyAliases()) {
      if (compact.startsWith(item.compact) || compact.endsWith(item.compact)) {
        return item.alias.replace(/\s+/g, '');
      }
    }
    return '';
  }

  function baeminCompanyLabelFromFileName(fileName) {
    return baeminCompanyLabelFromTeam(parseBaeminFileName(fileName).teamName);
  }

  function baeminDateRangesOverlap(leftStart, leftEnd, rightStart, rightEnd) {
    const a0 = String(leftStart || '').slice(0, 10);
    const a1 = String(leftEnd || leftStart || '').slice(0, 10);
    const b0 = String(rightStart || '').slice(0, 10);
    const b1 = String(rightEnd || rightStart || '').slice(0, 10);
    if (!a0 || !b0) return false;
    return a0 <= b1 && b0 <= a1;
  }

  function baeminRiderAmountSignature(rider) {
    const amounts = rider?.amounts && typeof rider.amounts === 'object' ? rider.amounts : {};
    return [
      Math.round(Number(rider?.weeklyOrderCount || 0)),
      Math.round(Number(amounts.deliveryFee || 0)),
      Math.round(Number(amounts.sheetPayout || amounts.payoutOverride || 0))
    ].join('|');
  }

  function cloneBaeminRider(rider) {
    return {
      ...rider,
      weeklyOrderCount: Math.round(Number(rider?.weeklyOrderCount || 0)),
      amounts: rider?.amounts && typeof rider.amounts === 'object' ? { ...rider.amounts } : undefined,
      warnings: Array.isArray(rider?.warnings) ? [...rider.warnings] : []
    };
  }

  function pushRiderWarning(rider, message) {
    if (!rider || !message) return;
    const warnings = Array.isArray(rider.warnings) ? rider.warnings : [];
    if (!warnings.includes(message)) warnings.push(message);
    rider.warnings = warnings;
  }

  function calculateCoupangSettlementDates(baseSettlementDate, options = {}) {
    const base = String(baseSettlementDate || '').slice(0, 10);
    if (!base) {
      return { baseSettlementDate: '', startDate: '', endDate: '', paymentDate: '' };
    }
    const startDate = base;
    const endDate = addDays(base, 6);
    const holidayPay = window.BremSettlementHoliday?.paymentDateForRange?.({
      platform: options.platform || '',
      startDate,
      endDate: String(options.endDate || endDate).slice(0, 10),
      weekStart: base
    });
    return {
      baseSettlementDate: base,
      startDate,
      endDate,
      paymentDate: holidayPay || addDays(base, 9)
    };
  }

  function listDaysInclusive(startDate, endDate) {
    const start = String(startDate || '').slice(0, 10);
    const end = String(endDate || '').slice(0, 10);
    if (!start || !end || start > end) return [];
    const days = [];
    let cursor = start;
    while (cursor <= end) {
      days.push(cursor);
      cursor = addDays(cursor, 1);
    }
    return days;
  }

  function buildCallCountMismatchDetail(stats, startDate, endDate) {
    const byDay = stats?.byDay || {};
    const days = listDaysInclusive(startDate, endDate);
    if (!days.length) return '';

    const missingDays = [];
    const dayParts = [];
    days.forEach(day => {
      const entry = byDay[day];
      const label = day.slice(5);
      if (!entry) {
        missingDays.push(label);
        dayParts.push(`${label}:0`);
      } else {
        dayParts.push(`${label}:${entry.callCount}`);
      }
    });

    const parts = [`일별 ${dayParts.join(' · ')}`];
    if (missingDays.length) {
      parts.unshift(`누락 ${missingDays.length}일 (${missingDays.join(', ')})`);
    }
    return parts.join(' · ');
  }

  function parseCoupangFileName(fileName) {
    const baseName = String(fileName || '').replace(/\.(xlsx|xls)$/i, '');
    const parts = baseName.split('_').filter(Boolean);
    const result = { branch: '', region: '', year: '', month: '', week: '', settlementWeekLabel: '' };
    if (parts.length < 2) return result;

    const weekPart = parts[parts.length - 1] || '';
    const yearPart = parts[parts.length - 2] || '';
    if (/^\d{4}$/.test(yearPart)) {
      result.year = yearPart;
      const weekMatch = weekPart.match(/^(\d{1,2})-(\d+)$/);
      if (weekMatch) {
        result.month = weekMatch[1].padStart(2, '0');
        result.week = weekMatch[2];
      }
      result.branch = parts[0] || '';
      // 브램_울산_중구중앙_2026_06-4 → 중구중앙 (연도 바로 앞 위치명)
      result.region = parts.length >= 4 ? String(parts[parts.length - 3] || '').trim() : '';
      if (result.year && result.month && result.week) {
        result.settlementWeekLabel = `${result.year}년 ${Number(result.month)}월 ${result.week}주차`;
      }
    }
    return result;
  }

  function yymmddToIso(yy, mm, dd) {
    const y = Number(yy);
    const m = Number(mm);
    const d = Number(dd);
    if (![y, m, d].every(Number.isFinite) || m < 1 || m > 12 || d < 1 || d > 31) return '';
    const year = y < 100 ? 2000 + y : y;
    return `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  /** 수~화 주차 시작(수요일). 화요일 분할 파일도 그 주(이전 수요일)에 묶는다. */
  function baeminWeekStartKey(dateValue) {
    const raw = String(dateValue || '').slice(0, 10);
    if (!raw) return '';
    if (typeof window !== 'undefined' && window.BremDatePicker?.weekStartKey) {
      return window.BremDatePicker.weekStartKey(raw);
    }
    const date = new Date(`${raw}T00:00:00`);
    if (Number.isNaN(date.getTime())) return '';
    const day = date.getDay();
    const diff = (day - 3 + 7) % 7;
    date.setDate(date.getDate() - diff);
    return dateKey(date);
  }

  function parseBaeminFileName(fileName) {
    const baseName = String(fileName || '').replace(/\.(xlsx|xls)$/i, '').trim();
    const result = { startDate: '', endDate: '', teamName: '' };
    const strict = baseName.match(/^(\d{4})(\d{2})(\d{2})_(\d{4})(\d{2})(\d{2})_(.+?)_정산서$/);
    if (strict) {
      result.startDate = `${strict[1]}-${strict[2]}-${strict[3]}`;
      result.endDate = `${strict[4]}-${strict[5]}-${strict[6]}`;
      result.teamName = String(strict[7] || '').trim();
      return result;
    }
    // 260729-260731 울산울주a  /  260729-260731_울산울주a  /  붙임상 지역명
    const compact = baseName.match(
      /^(\d{2})(\d{2})(\d{2})\s*[-–—_~]\s*(\d{2})(\d{2})(\d{2})(?:[\s_\-–—]*(.+))?$/
    );
    if (compact) {
      result.startDate = yymmddToIso(compact[1], compact[2], compact[3]);
      result.endDate = yymmddToIso(compact[4], compact[5], compact[6]);
      result.teamName = String(compact[7] || '').replace(/_?정산서$/i, '').trim();
      return result;
    }
    // 20260729-20260804 울산울주a
    const fullDash = baseName.match(
      /^(\d{4})(\d{2})(\d{2})\s*[-–—_~]\s*(\d{4})(\d{2})(\d{2})(?:[\s_\-–—]*(.+))?$/
    );
    if (fullDash) {
      result.startDate = `${fullDash[1]}-${fullDash[2]}-${fullDash[3]}`;
      result.endDate = `${fullDash[4]}-${fullDash[5]}-${fullDash[6]}`;
      result.teamName = String(fullDash[7] || '').replace(/_?정산서$/i, '').trim();
      return result;
    }
    const parts = baseName.split('_').filter(Boolean);
    if (parts.length >= 3 && /^\d{8}$/.test(parts[0]) && /^\d{8}$/.test(parts[1])) {
      result.startDate = `${parts[0].slice(0, 4)}-${parts[0].slice(4, 6)}-${parts[0].slice(6, 8)}`;
      result.endDate = `${parts[1].slice(0, 4)}-${parts[1].slice(4, 6)}-${parts[1].slice(6, 8)}`;
      result.teamName = parts.slice(2).join('_').replace(/_?정산서$/i, '');
    }
    return result;
  }

  function sumAmountMaps(a = {}, b = {}) {
    const leftObj = a && typeof a === 'object' ? a : {};
    const rightObj = b && typeof b === 'object' ? b : {};
    const out = { ...leftObj };
    Object.entries(rightObj).forEach(([key, value]) => {
      if (key === 'useSheetPayout') return;
      const left = Number(out[key] || 0);
      const right = Number(value || 0);
      out[key] = Math.round((Number.isFinite(left) ? left : 0) + (Number.isFinite(right) ? right : 0));
    });
    if (leftObj.useSheetPayout || rightObj.useSheetPayout) {
      out.useSheetPayout = true;
      out.payoutOverride = Math.max(
        Math.abs(Number(leftObj.payoutOverride || 0)),
        Math.abs(Number(rightObj.payoutOverride || 0)),
        Math.abs(Number(out.sheetPayout || 0))
      );
    } else {
      delete out.useSheetPayout;
    }
    return out;
  }

  // 쿠팡 이글스→119 이관: 쿠팡ID(ERP ID)가 같은 행만 콜수와 금액 항목을 더한다.
  // 배민 합산의 Z지급은 큰 쪽만 남기므로, 쿠팡은 지급액도 더한다.
  function sumCoupangAmountMaps(a = {}, b = {}) {
    const left = a && typeof a === 'object' ? a : {};
    const right = b && typeof b === 'object' ? b : {};
    const out = {};
    new Set([...Object.keys(left), ...Object.keys(right)]).forEach(key => {
      if (key === 'useSheetPayout') return;
      const leftValue = Number(left[key] || 0);
      const rightValue = Number(right[key] || 0);
      out[key] = Math.round(
        (Number.isFinite(leftValue) ? leftValue : 0) + (Number.isFinite(rightValue) ? rightValue : 0)
      );
    });
    if (left.useSheetPayout || right.useSheetPayout) {
      out.useSheetPayout = true;
      const leftPay = Math.abs(Number(left.payoutOverride || left.sheetPayout || 0));
      const rightPay = Math.abs(Number(right.payoutOverride || right.sheetPayout || 0));
      out.payoutOverride = Math.round(leftPay + rightPay);
      out.sheetPayout = Math.round(
        Math.abs(Number(left.sheetPayout || 0)) + Math.abs(Number(right.sheetPayout || 0))
      );
    }
    return out;
  }

  function coupangVendorTags(text) {
    const raw = String(text || '').replace(/\s+/g, '');
    const tags = [];
    if (raw.includes('119')) tags.push('119');
    if (raw.includes('이글스') || raw.includes('배달연합')) tags.push('이글스');
    return tags;
  }

  function coupangVendorLabel(text) {
    return coupangVendorTags(text).join('+');
  }

  function coupangVendorOfRecord(record) {
    const files = [
      record?.fileName,
      ...(Array.isArray(record?.fileNames) ? record.fileNames : [])
    ].map(value => String(value || '')).join(' ');
    const tags = coupangVendorTags(files);
    if (tags.length > 1) return 'both';
    if (tags[0] === '119') return '119';
    if (tags[0] === '이글스') return 'eagles';
    return '';
  }

  // 119와 이글스(배달연합)는 같은 지역·주차여도 서로 다른 정산서다.
  // 한 칸에 넣으면 나중에 올린 파일이 앞 파일을 지운다.
  function assignCoupangVendorSettlementId(record, channel) {
    const vendor = coupangVendorOfRecord(record);
    if (normalizePlatform(record?.platform) !== 'coupang' || !vendor || vendor === 'both') return record;
    const week = baeminWeekStartKey(record.startDate || record.baseSettlementDate);
    const region = String(record.region || '').trim();
    const slot = normalizePartSlot(recordPartSlot(record));
    const all = BremStorage.weeklySettlements?.getAll?.(channel) || [];
    const sibling = all.find(item => {
      if (normalizePlatform(item.platform) !== 'coupang') return false;
      if (String(item.region || '').trim() !== region) return false;
      if (baeminWeekStartKey(item.startDate || item.baseSettlementDate) !== week) return false;
      if (normalizePartSlot(recordPartSlot(item)) !== slot) return false;
      return coupangVendorOfRecord(item) === vendor;
    });
    if (sibling?.id) return { ...record, id: sibling.id };
    const suffix = vendor === '119' ? '119' : 'eagles';
    const id = String(record.id || '');
    if (!id || id.endsWith(`_${suffix}`)) return record;
    return { ...record, id: `${id}_${suffix}` };
  }

  const COUPANG_MERGE_AMOUNT_LABELS = [
    ['deliveryFee', '배달료'],
    ['withholdingTax', '원천세'],
    ['employmentInsurance', '고용보험'],
    ['accidentInsurance', '산재보험'],
    ['hourlyInsurance', '시간제보험'],
    ['deductionDetail', '차감'],
    ['deductionBase', '공제기준'],
    ['sheetPayout', '실지급'],
    ['payoutOverride', 'Z지급']
  ];

  function formatMergeMoney(value) {
    return `${Math.round(Number(value) || 0).toLocaleString('ko-KR')}원`;
  }

  function buildCoupangSheetMergeNote(parts) {
    const pieces = (Array.isArray(parts) ? parts : []).filter(Boolean);
    if (pieces.length < 2) return '';
    const orders = pieces.reduce((sum, item) => sum + Math.round(Number(item.orders || 0)), 0);
    const orderText = pieces.map(item => `${item.label} ${Math.round(Number(item.orders || 0))}`).join('+');
    const bits = [`같은 쿠팡ID 합산 · 오더 ${orderText}=${orders}`];
    COUPANG_MERGE_AMOUNT_LABELS.forEach(([key, label]) => {
      const values = pieces.map(item => Math.round(Number(item.amounts?.[key] || 0)));
      const total = values.reduce((sum, value) => sum + value, 0);
      if (!total) return;
      bits.push(`${label} ${values.map(value => formatMergeMoney(value)).join('+')}=${formatMergeMoney(total)}`);
    });
    return bits.join(' · ');
  }

  function coupangIdMergeKey(rider) {
    return normalizeCoupangLoginKey(rider?.coupangLoginKey || rider?.originalName || '');
  }

  function cloneRiderForCoupangMerge(rider) {
    const cloned = { ...rider };
    delete cloned.sheetMergeNote;
    delete cloned.sheetMergeParts;
    cloned.weeklyOrderCount = Math.round(Number(rider?.weeklyOrderCount || 0));
    cloned.amounts = rider?.amounts && typeof rider.amounts === 'object' ? { ...rider.amounts } : {};
    cloned.warnings = Array.isArray(rider?.warnings) ? [...rider.warnings] : [];
    cloned.sheetMergeParts = [];
    return cloned;
  }

  function fillCoupangMergeIdentity(target, rider) {
    if (!target.riderName && rider.riderName) target.riderName = rider.riderName;
    if (!target.originalName && rider.originalName) target.originalName = rider.originalName;
    if (!target.driverName && rider.driverName) target.driverName = rider.driverName;
    if (!target.coupangLoginKey && rider.coupangLoginKey) target.coupangLoginKey = rider.coupangLoginKey;
    if (!target.matchedRiderId && rider.matchedRiderId) {
      target.matchedRiderId = rider.matchedRiderId;
      target.matched = true;
    }
    const incomingLogin = normalizeCoupangLoginKey(rider.coupangLoginKey || rider.originalName);
    const currentLogin = normalizeCoupangLoginKey(target.coupangLoginKey || target.originalName);
    if (/\d{4}$/.test(incomingLogin) && !/\d{4}$/.test(currentLogin)) {
      target.coupangLoginKey = rider.coupangLoginKey || incomingLogin;
      if (rider.originalName) target.originalName = rider.originalName;
    }
  }

  function appendCoupangMergePiece(target, rider, label) {
    const orders = Math.round(Number(rider?.weeklyOrderCount || 0));
    const amounts = rider?.amounts && typeof rider.amounts === 'object' ? { ...rider.amounts } : {};
    if (target.sheetMergeParts.length) {
      target.weeklyOrderCount = Math.round(Number(target.weeklyOrderCount || 0) + orders);
      target.amounts = sumCoupangAmountMaps(target.amounts, amounts);
      fillCoupangMergeIdentity(target, rider);
    }
    target.sheetMergeParts.push({ label, orders, amounts });
  }

  /**
   * 쿠팡 정산서 여러 장을 쿠팡ID(ERP ID, 성함칸 전체)가 같은 행만 합친다.
   * 이글스·119에 같은 쿠팡ID가 있으면 콜수·배달료·보험·세금을 더한다.
   * 이름만 같고 ID가 다르면 다른 사람으로 둔다.
   */
  function mergeRidersBySheetIdentity(parts = [], platform = 'coupang') {
    if (normalizePlatform(platform) !== 'coupang') {
      const riders = mergeBaeminRiders((Array.isArray(parts) ? parts : []).map(part => part?.riders || part));
      return { riders, mergedCount: 0, summary: '' };
    }

    const buckets = new Map();
    let looseIndex = 0;
    (Array.isArray(parts) ? parts : []).forEach(part => {
      const label = String(part?.label || part?.fileName || '').trim() || '정산서';
      (Array.isArray(part?.riders) ? part.riders : []).forEach(rider => {
        if (!rider) return;
        const coupangId = coupangIdMergeKey(rider);
        const key = coupangId ? `id:${coupangId}` : `raw:${looseIndex += 1}`;
        if (!buckets.has(key)) buckets.set(key, cloneRiderForCoupangMerge(rider));
        appendCoupangMergePiece(buckets.get(key), rider, label);
      });
    });

    let mergedCount = 0;
    const riders = [...buckets.values()].map(rider => {
      const note = buildCoupangSheetMergeNote(rider.sheetMergeParts);
      delete rider.sheetMergeParts;
      if (note) {
        mergedCount += 1;
        rider.sheetMergeNote = note;
      } else {
        delete rider.sheetMergeNote;
      }
      return rider;
    });
    return {
      riders,
      mergedCount,
      summary: mergedCount
        ? `같은 쿠팡ID ${mergedCount}명은 콜수·배달료·보험·세금을 더했습니다.`
        : ''
    };
  }

  /** 배민ID 기준 기사 목록 합치기 — 콜수·amounts 전 항목 합산 */
  function mergeBaeminRiders(riderLists = []) {
    const byKey = new Map();
    (Array.isArray(riderLists) ? riderLists : []).forEach(list => {
      (Array.isArray(list) ? list : []).forEach(rider => {
        if (!rider) return;
        const key = baeminIdMatchKey(rider.baeminUserId)
          || String(rider.baeminUserId || '').trim()
          || baeminIdMatchKey(rider.matchedRiderId)
          || '';
        if (!key) return;
        if (!byKey.has(key)) {
          byKey.set(key, {
            ...rider,
            weeklyOrderCount: Math.round(Number(rider.weeklyOrderCount || 0)),
            amounts: rider.amounts && typeof rider.amounts === 'object'
              ? { ...rider.amounts }
              : undefined
          });
          return;
        }
        const existing = byKey.get(key);
        existing.weeklyOrderCount = Math.round(
          Number(existing.weeklyOrderCount || 0) + Number(rider.weeklyOrderCount || 0)
        );
        if (rider.amounts || existing.amounts) {
          existing.amounts = sumAmountMaps(existing.amounts, rider.amounts);
        }
        if (!existing.riderName && rider.riderName) existing.riderName = rider.riderName;
        if (!existing.originalName && rider.originalName) existing.originalName = rider.originalName;
        if (!existing.driverName && rider.driverName) existing.driverName = rider.driverName;
        if (
          String(rider.baeminUserId || '').startsWith('0')
          && !String(existing.baeminUserId || '').startsWith('0')
        ) {
          existing.baeminUserId = rider.baeminUserId;
        } else if (!existing.baeminUserId && rider.baeminUserId) {
          existing.baeminUserId = rider.baeminUserId;
        }
        if (!existing.matchedRiderId && rider.matchedRiderId) {
          existing.matchedRiderId = rider.matchedRiderId;
          existing.matched = true;
          if (rider.driverName) existing.driverName = rider.driverName;
        }
      });
    });
    return [...byKey.values()];
  }

  /**
   * 파일(part) 단위로 배민 기사를 합친다.
   * - 기간이 안 겹치면 월말/사업자 변경 분할로 보고 콜수·금액을 합친다.
   * - 기간이 겹치고 콜수·배달료가 같으면 회사명만 다른 중복 정산서로 보고 한 쪽만 남긴다.
   * - 기간이 겹치는데 숫자가 다르면 합치되 경고를 붙인다.
   */
  function mergeBaeminRidersFromParts(parts = []) {
    const byKey = new Map();
    (Array.isArray(parts) ? parts : []).forEach(part => {
      const startDate = String(part?.startDate || '').slice(0, 10);
      const endDate = String(part?.endDate || part?.startDate || '').slice(0, 10);
      const fileName = String(part?.fileName || '').trim();
      const company = baeminCompanyLabelFromFileName(fileName)
        || baeminCompanyLabelFromTeam(part?.region || '');
      const label = company || fileName || '다른 회사 정산서';
      (Array.isArray(part?.riders) ? part.riders : []).forEach(rider => {
        if (!rider) return;
        const key = baeminIdMatchKey(rider.baeminUserId)
          || String(rider.baeminUserId || '').trim()
          || baeminIdMatchKey(rider.matchedRiderId)
          || '';
        if (!key) return;
        const chunk = {
          startDate,
          endDate,
          fileName,
          company: label,
          signature: baeminRiderAmountSignature(rider),
          count: Math.round(Number(rider.weeklyOrderCount || 0))
        };
        if (!byKey.has(key)) {
          byKey.set(key, {
            rider: cloneBaeminRider(rider),
            chunks: [chunk]
          });
          return;
        }
        const entry = byKey.get(key);
        const overlap = entry.chunks.some(item => baeminDateRangesOverlap(
          item.startDate,
          item.endDate,
          startDate,
          endDate
        ));
        const duplicate = overlap && entry.chunks.some(item => (
          baeminDateRangesOverlap(item.startDate, item.endDate, startDate, endDate)
          && item.signature === chunk.signature
        ));
        if (duplicate) {
          pushRiderWarning(
            entry.rider,
            `회사명이 다른 정산서에 같은 기간·같은 콜수가 있어 중복으로 보고 한 쪽만 반영했습니다. (${label})`
          );
          entry.chunks.push({ ...chunk, skipped: true });
          return;
        }
        entry.rider.weeklyOrderCount = Math.round(
          Number(entry.rider.weeklyOrderCount || 0) + Number(rider.weeklyOrderCount || 0)
        );
        if (rider.amounts || entry.rider.amounts) {
          entry.rider.amounts = sumAmountMaps(entry.rider.amounts, rider.amounts);
        }
        if (!entry.rider.riderName && rider.riderName) entry.rider.riderName = rider.riderName;
        if (!entry.rider.originalName && rider.originalName) entry.rider.originalName = rider.originalName;
        if (!entry.rider.driverName && rider.driverName) entry.rider.driverName = rider.driverName;
        if (!entry.rider.matchedRiderId && rider.matchedRiderId) {
          entry.rider.matchedRiderId = rider.matchedRiderId;
          entry.rider.matched = true;
        }
        if (overlap) {
          pushRiderWarning(
            entry.rider,
            `회사명이 다른 정산서 기간이 겹칩니다. 콜수를 합쳤습니다. (${label} ${chunk.count}건)`
          );
        }
        entry.chunks.push(chunk);
      });
    });
    return [...byKey.values()].map(entry => entry.rider);
  }

  function listBaeminSourceParts(record) {
    if (Array.isArray(record?.sourceParts) && record.sourceParts.length) {
      return record.sourceParts.map(part => ({
        fileName: String(part.fileName || '').trim(),
        startDate: String(part.startDate || '').slice(0, 10),
        endDate: String(part.endDate || '').slice(0, 10),
        riders: Array.isArray(part.riders) ? part.riders : []
      })).filter(part => part.fileName);
    }
    const fileName = String(record?.fileName || '').trim();
    if (!fileName || fileName.includes(' + ')) {
      const names = fileName.split(/\s*\+\s*/).map(s => s.trim()).filter(Boolean);
      if (names.length > 1) {
        // 예전 합쳐진 라벨만 있고 part 없으면 통짜 riders 를 첫 파일에만 귀속
        return [{
          fileName: names[0],
          startDate: String(record?.startDate || '').slice(0, 10),
          endDate: String(record?.endDate || '').slice(0, 10),
          riders: Array.isArray(record?.riders) ? record.riders : []
        }];
      }
    }
    if (!fileName) return [];
    return [{
      fileName,
      startDate: String(record?.startDate || '').slice(0, 10),
      endDate: String(record?.endDate || '').slice(0, 10),
      riders: Array.isArray(record?.riders) ? record.riders : []
    }];
  }

  /**
   * 월말 쪼개진 배민 주정산 part 를 같은 지역·수~화 주에 upsert 후 기사별 합산.
   * 같은 fileName 재업로드면 그 part 만 교체(이중 합산 방지).
   */
  function upsertBaeminWeeklyParts(existing, incoming) {
    const base = existing && typeof existing === 'object' ? existing : null;
    const parts = listBaeminSourceParts(base);
    const incomingName = String(incoming?.fileName || '').trim();
    const incomingPart = {
      fileName: incomingName,
      startDate: String(incoming?.startDate || '').slice(0, 10),
      endDate: String(incoming?.endDate || '').slice(0, 10),
      riders: Array.isArray(incoming?.riders) ? incoming.riders : []
    };
    const incomingParts = Array.isArray(incoming?.sourceParts) ? incoming.sourceParts : [];
    // 합쳐진 라벨("a.xlsx + b.xlsx")은 part 가 아닐 수 있다. sourceParts 가 있으면 그걸 쓴다.
    if (incomingName && !incomingParts.length && !incomingName.includes(' + ')) {
      const idx = parts.findIndex(part => part.fileName === incomingName);
      if (idx >= 0) parts[idx] = incomingPart;
      else parts.push(incomingPart);
    }
    incomingParts.forEach(part => {
      const name = String(part?.fileName || '').trim();
      if (!name) return;
      const next = {
        fileName: name,
        startDate: String(part.startDate || '').slice(0, 10),
        endDate: String(part.endDate || '').slice(0, 10),
        riders: Array.isArray(part.riders) ? part.riders : []
      };
      const idx = parts.findIndex(item => item.fileName === name);
      if (idx >= 0) parts[idx] = next;
      else parts.push(next);
    });

    const startDate = parts.map(p => p.startDate).filter(Boolean).sort()[0]
      || String(incoming?.startDate || base?.startDate || '').slice(0, 10);
    const endDate = parts.map(p => p.endDate).filter(Boolean).sort().pop()
      || String(incoming?.endDate || base?.endDate || '').slice(0, 10);
    const fileNames = parts.map(p => p.fileName).filter(Boolean);
    const riders = mergeBaeminRidersFromParts(parts);
    const region = canonicalBaeminTeamRegion(incoming?.region || base?.region || '')
      || String(incoming?.region || base?.region || '').trim();
    const channel = (incoming?.channel === 'direct' || base?.channel === 'direct') ? 'direct' : 'bro';
    const weekStart = baeminWeekStartKey(startDate);
    const holidayPay = window.BremSettlementHoliday?.paymentDateForRange?.({
      platform: 'baemin',
      startDate,
      endDate,
      weekStart
    });
    const id = base?.id || incoming?.id || buildWeeklySettlementId({
      platform: 'baemin',
      region,
      startDate: weekStart || startDate,
      channel
    });
    return {
      ...(base || {}),
      ...(incoming || {}),
      id,
      platform: 'baemin',
      channel,
      region,
      startDate,
      endDate,
      baseSettlementDate: startDate,
      paymentDate: holidayPay || incoming?.paymentDate || base?.paymentDate || '',
      settlementWeekLabel: startDate && endDate ? `${startDate} ~ ${endDate}` : (incoming?.settlementWeekLabel || base?.settlementWeekLabel || ''),
      fileName: fileNames.join(' + '),
      fileNames,
      sourceParts: parts,
      riders,
      matchedNamesLabel: buildMatchedNamesLabel(riders.filter(r => r.matched || r.matchedRiderId)),
      summary: buildWeeklySummary(
        riders.filter(r => r.matched || r.matchedRiderId),
        riders.filter(r => !r.matched && !r.matchedRiderId)
      )
    };
  }

  function normalizeCoupangName(rawName) {
    return String(rawName || '').trim().replace(/[0-9]+$/, '').trim();
  }

  function normalizeBaeminName(rawName) {
    return String(rawName || '').trim().replace(/\s+/g, '');
  }

  function normalizeBaeminUserId(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    // 엑셀이 숫자로 인식해 붙인 소수점 .0 만 제거하고, 앞자리 0 은 보존한다.
    // (예전엔 Number() 변환으로 "0123456" → "123456" 으로 앞 0 이 사라졌다)
    const m = raw.match(/^(\d+)\.0+$/);
    return m ? m[1] : raw;
  }

  // 매칭 비교용 키: 앞자리 0 유무·대소문자 차이를 무시해 과거 데이터와도 맞춘다.
  function baeminIdMatchKey(value) {
    const v = normalizeBaeminUserId(value).replace(/\s+/g, '');
    if (!v) return '';
    return /^\d+$/.test(v) ? (v.replace(/^0+/, '') || '0') : v.toLowerCase();
  }

  // 엑셀에서 앞 0 이 빠진 ID 와 기사 등록 ID(010…)가 같으면 등록 ID 를 쓴다.
  function preferRegisteredBaeminId(excelOrStoredId, driverOrRegisteredId) {
    const excel = normalizeBaeminUserId(excelOrStoredId);
    const registered = normalizeBaeminUserId(
      typeof driverOrRegisteredId === 'object'
        ? (driverOrRegisteredId?.baeminId || driverOrRegisteredId?.raw_data?.baeminId || '')
        : driverOrRegisteredId
    );
    if (!registered) return excel;
    if (!excel) return registered;
    if (baeminIdMatchKey(excel) === baeminIdMatchKey(registered)) return registered;
    return excel;
  }

  function parseAmount(value) {
    const num = Number(String(value ?? '').replace(/[^\d.-]/g, ''));
    return Number.isFinite(num) ? num : 0;
  }

  function isDirectSummaryName(name) {
    const n = String(name || '').replace(/\s+/g, '');
    return /^(합계|총계|소계|총합계)/.test(n);
  }

  // 직계약: 헤더 문구는 건너뛰고, 숫자(0 포함)와 '-' 는 데이터 행으로 본다.
  // 고용·산재 소급만 있는 기사는 오더수 칸이 '-' 라서 예전엔 통째로 빠졌다.
  function isDirectDataOrderCell(orderRaw) {
    const text = String(orderRaw ?? '').trim();
    if (/^[\d,]+(\.\d+)?$/.test(text)) return true;
    return text === '-' || text === '–' || text === '—' || text === '－';
  }

  function hasDirectPayoutSignal(amounts) {
    if (!amounts) return false;
    return [
      amounts.deliveryFeeAm,
      amounts.sheetPayout,
      amounts.deductionDetail,
      amounts.employmentInsurance,
      amounts.accidentInsurance,
      amounts.hourlyInsurance,
      amounts.deductionBase,
      amounts.deliveryFee,
      amounts.missionPay,
      amounts.totalDeliveryPay,
      amounts.withholdingTax
    ].some(v => Number(v || 0) !== 0);
  }

  // 콜 0 / '-' 행은 고용·산재 소급이나 Z 지급액이 있을 때만 넣는다.
  // 잔여 숫자만 있는 빈 행까지 읽으면 업로드 매칭이 타임아웃 난다.
  function hasRetroPayoutSignal(amounts) {
    if (!amounts) return false;
    return [
      amounts.sheetPayout,
      amounts.employmentInsurance,
      amounts.accidentInsurance
    ].some(v => Number(v || 0) !== 0);
  }

  // 직계약 배민 정산서 금액/공제 열 기본값 (사용자 지정: E/F/G, 공제 H/L/N/Y)
  const DIRECT_BAEMIN_AMOUNT_COLUMNS = Object.freeze({
    deliveryFee: 'E',           // 배달료
    missionPay: 'F',            // 추가지급(배민미션)
    totalDeliveryPay: 'G',      // 총배달료 지급계액 (프로모션·기타지급은 추후 합산)
    hourlyInsurance: 'H',       // 시간제보험(공제)
    employmentInsurance: 'L',   // 고용보험(공제)
    accidentInsurance: 'N',     // 산재보험(공제)
    withholdingTax: 'Y',        // 원천세(공제)
    riderPayout: 'Z'            // 라이더별 지급금액. 고용/산재 소급 행에서 선택 적용
  });

  // 직계약 쿠팡 정산서 금액/공제 열 기본값.
  // AM 은 시트상 배달료이지만 AB(차감내역)가 이미 빠진 금액이다.
  // 그래서 표기·지급용 배달료 = AM + AB. 공제에서 AB를 다시 빼면 순지급이 AM 기준으로 맞는다.
  // 일정산서(brem-standard) 정산금액 열(AL)과는 다르다.
  // 공제: AB 차감내역 · AE 고용 · AG 산재 · AH 시간제는 정산서 수치 그대로.
  // 원천세만 정산서에 없어 AC × 3.3% 로 계산한다. 추가지급(미션) 항목은 없다.
  const DIRECT_COUPANG_AMOUNT_COLUMNS = Object.freeze({
    deliveryFee: 'AM',          // 시트 배달료(AB 차감 후) — 저장 시 AM+AB 로 보정
    deductionDetail: 'AB',      // 차감내역(공제)
    deductionBase: 'AC',        // 원천세 기준 금액
    employmentInsurance: 'AE',  // 고용보험(공제)
    accidentInsurance: 'AG',    // 산재보험(공제)
    hourlyInsurance: 'AH',      // 시간제보험(공제)
    riderPayout: 'Z'            // 라이더별 지급금액. 콜·배달료 0인 고용/산재 소급 행
  });

  const COUPANG_WITHHOLDING_RATE = 0.033;

  function extractCoupangAmounts(row, amountColumns) {
    if (!amountColumns) return null;
    const cols = { ...DIRECT_COUPANG_AMOUNT_COLUMNS, ...amountColumns };
    const amDeliveryFee = parseAmount(readCell(row, cols.deliveryFee));
    // 차감내역·고용·산재·시간제는 정산서에 음수로 올 수 있어 절대값으로 맞춘다.
    // (부호를 그대로 두면 공제합계가 줄어 총지급액이 부푼다.)
    const deductionDetail = Math.abs(parseAmount(readCell(row, cols.deductionDetail)));
    // AM 은 AB가 이미 빠진 값이므로 표기 배달료는 AM+AB.
    const deliveryFee = amDeliveryFee + deductionDetail;
    // AC가 비어 있으면 시트 AM(원본)으로 대체 — 세금 기준은 시트 값을 우선.
    const deductionBase = Math.abs(parseAmount(readCell(row, cols.deductionBase)))
      || Math.abs(amDeliveryFee);
    const employmentInsurance = Math.abs(parseAmount(readCell(row, cols.employmentInsurance)));
    const accidentInsurance = Math.abs(parseAmount(readCell(row, cols.accidentInsurance)));
    const hourlyInsurance = Math.abs(parseAmount(readCell(row, cols.hourlyInsurance)));
    const withholdingTax = Math.floor(deductionBase * COUPANG_WITHHOLDING_RATE);
    const sheetPayout = Math.abs(parseAmount(readCell(row, cols.riderPayout || 'Z')));
    return {
      deliveryFee,
      deliveryFeeAm: amDeliveryFee,
      deductionDetail,
      deductionBase,
      withholdingTax,
      employmentInsurance,
      accidentInsurance,
      hourlyInsurance,
      sheetPayout
    };
  }

  function extractBaeminAmounts(row, amountColumns) {
    if (!amountColumns) return null;
    const cols = { ...DIRECT_BAEMIN_AMOUNT_COLUMNS, ...amountColumns };
    return {
      deliveryFee: parseAmount(readCell(row, cols.deliveryFee)),
      missionPay: parseAmount(readCell(row, cols.missionPay)),
      totalDeliveryPay: parseAmount(readCell(row, cols.totalDeliveryPay)),
      // 공제는 정산서에 음수로 적혀 오는 경우가 있어 절대값으로 맞춘다.
      // 부호를 그대로 두면 공제합계가 줄어 총지급액이 부풀어 오른다.
      hourlyInsurance: Math.abs(parseAmount(readCell(row, cols.hourlyInsurance))),
      employmentInsurance: Math.abs(parseAmount(readCell(row, cols.employmentInsurance))),
      accidentInsurance: Math.abs(parseAmount(readCell(row, cols.accidentInsurance))),
      withholdingTax: Math.abs(parseAmount(readCell(row, cols.withholdingTax))),
      sheetPayout: Math.abs(parseAmount(readCell(row, cols.riderPayout || 'Z')))
    };
  }

  function resolveDriverByUniqueName(rider, platform) {
    const p = normalizePlatform(platform);
    if (p !== 'baemin') return null;
    const name = normalizeName(rider?.riderName || rider?.originalName, p);
    if (!name) return null;
    const hits = (BremStorage.drivers.getAll() || []).filter(driver => (
      normalizeName(driver?.name, p) === name
    ));
    return hits.length === 1 ? hits[0] : null;
  }

  function attachDriverIfMissing(rider, platform) {
    if (!rider || rider.matchedRiderId) return rider;
    const p = normalizePlatform(platform);
    const driver = p === 'baemin'
      ? (resolveBaeminDriver(rider) || resolveDriverByUniqueName(rider, p))
      : resolveCoupangDriver(rider);
    if (!driver) return rider;
    const baeminUserId = (p === 'baemin' || driver.baeminId)
      ? (preferRegisteredBaeminId(rider.baeminUserId, driver) || rider.baeminUserId || '')
      : (rider.baeminUserId || '');
    return {
      ...rider,
      matched: true,
      matchedRiderId: driver.id,
      driverName: driver.name || rider.driverName || rider.riderName,
      baeminUserId,
      ...(p === 'coupang' && !rider.coupangLoginKey
        ? { coupangLoginKey: window.BremDriverUtils?.getErpCoupangId?.(driver) || '' }
        : {})
    };
  }

  // 관리자가 고른 소급 기사만 Z열 지급액을 총지급 목표로 표시한다. 계산식은 건드리지 않는다.
  function applySheetPayoutOverride(rider, platform = 'baemin') {
    if (!rider || !rider.amounts) return rider;
    const z = Math.abs(Number(rider.amounts.sheetPayout || 0));
    if (!z) return rider;
    const withPay = {
      ...rider,
      amounts: {
        ...rider.amounts,
        useSheetPayout: true,
        payoutOverride: z
      }
    };
    return attachDriverIfMissing(withPay, platform);
  }

  function riderPayoutSelectKey(rider, platform) {
    if (normalizePlatform(platform) === 'baemin') {
      return String(rider?.baeminUserId || rider?.originalName || '').trim();
    }
    return String(rider?.coupangLoginKey || rider?.originalName || '').trim();
  }

  // Z열 지급액을 맞춘 미매칭 기사도 저장 대상에 넣어 정산결과에 총지급액이 보이게 한다.
  function includeSheetPayoutRiders(record) {
    if (!record) return record;
    const platform = normalizePlatform(record.platform);
    const unmatched = Array.isArray(record.previewUnmatched) ? record.previewUnmatched : [];
    const keep = [];
    const promote = [];
    unmatched.forEach(rider => {
      if (rider?.amounts?.useSheetPayout) {
        promote.push(attachDriverIfMissing({ ...rider, forceIncluded: true }, platform));
      } else {
        keep.push(rider);
      }
    });
    if (!promote.length) return record;
    const existingKeys = new Set(
      (record.riders || []).map(rider => riderPayoutSelectKey(rider, platform)).filter(Boolean)
    );
    const extra = promote.filter(rider => {
      const key = riderPayoutSelectKey(rider, platform);
      return key ? !existingKeys.has(key) : true;
    });
    return {
      ...record,
      riders: [...(record.riders || []), ...extra],
      previewUnmatched: keep
    };
  }

  function normalizeName(rawName, platform) {
    return normalizePlatform(platform) === 'baemin'
      ? normalizeBaeminName(rawName)
      : normalizeCoupangName(rawName);
  }

  function columnIndex(column) {
    return SettlementFormats.columnToIndex(column);
  }

  function readCell(row, column) {
    const index = columnIndex(column);
    if (index < 0) return '';
    return row[index];
  }

  function cellText(value) {
    return BremSettlementParser.cellText(value);
  }

  async function readWeeklyRows(file, password, options = {}) {
    const arrayBuffer = await file.arrayBuffer();
    return BremSettlementParser.openWorkbookSheetRows(
      new Uint8Array(arrayBuffer),
      BremSettlementParser.normalizePassword(password),
      options
    );
  }

  function normalizeCoupangLoginKey(rawName) {
    return String(rawName || '')
      .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
      .trim()
      .replace(/\s+/g, '');
  }

  // 일정산(settlement-client)과 동일: 커스텀 쿠팡ID 우선, 없으면 이름+전화뒤4
  function makeCoupangLoginKeyForDriver(driver) {
    if (window.BremDriverUtils?.getErpCoupangId) {
      return normalizeCoupangLoginKey(BremDriverUtils.getErpCoupangId(driver));
    }
    if (window.BremDriverUtils?.makeDriverLoginId) {
      return normalizeCoupangLoginKey(BremDriverUtils.makeDriverLoginId(driver));
    }
    const name = String(driver?.name || '').replace(/\s/g, '');
    const phone = String(driver?.phone || '').replace(/[^0-9]/g, '').slice(-4);
    return `${name}${phone}`;
  }

  function makeCoupangNamePhoneKey(driver) {
    if (window.BremDriverUtils?.makeDriverLoginId) {
      return normalizeCoupangLoginKey(BremDriverUtils.makeDriverLoginId(driver));
    }
    const name = String(driver?.name || '').replace(/\s/g, '');
    const phone = String(driver?.phone || '').replace(/[^0-9]/g, '').slice(-4);
    return `${name}${phone}`;
  }

  // ERP 쿠팡ID(등록 ID 또는 이름+전화뒤4)만 인덱싱. 이름만으로는 찾지 않는다.
  function buildCoupangDriverLookup(driverList) {
    const byKey = new Map();
    (Array.isArray(driverList) ? driverList : []).forEach(driver => {
      if (!driver?.id) return;
      const keys = new Set();
      const erpKey = makeCoupangLoginKeyForDriver(driver);
      const namePhoneKey = makeCoupangNamePhoneKey(driver);
      if (erpKey) keys.add(erpKey);
      if (namePhoneKey) keys.add(namePhoneKey);
      keys.forEach(key => {
        const prev = byKey.get(key);
        if (!prev) byKey.set(key, driver);
        else if (prev !== 'ambiguous' && String(prev.id) !== String(driver.id)) {
          byKey.set(key, 'ambiguous');
        }
      });
    });
    return { byKey };
  }

  function resolveCoupangDriverFromLookup(rider, lookup) {
    const loginKey = normalizeCoupangLoginKey(rider.coupangLoginKey || rider.originalName);
    if (loginKey && lookup?.byKey) {
      const hit = lookup.byKey.get(loginKey);
      if (hit && hit !== 'ambiguous') return hit;
    }

    // 쿠팡ID가 ERP ID와 정확히 같을 때만 붙인다. 이름만 같은 기사에는 붙이지 않는다.
    // 수동매핑은 관리자가 그 성함칸을 특정 기사로 지정한 경우만 쓴다.
    const manual = resolveDriverByManualMapping(rider.originalName, rider.riderName, 'coupang');
    if (manual) return manual;
    return null;
  }

  function pushUniqueRider(list, seen, key, rider) {
    if (!key) return;
    if (seen.has(key)) {
      // 같은 매칭키면 앞자리 0 이 있는 ID 를 우선 보존
      const existing = list.find(item => (
        baeminIdMatchKey(item.baeminUserId) === key
        || baeminIdMatchKey(item.coupangLoginKey || item.originalName) === key
        || normalizeCoupangLoginKey(item.coupangLoginKey || item.originalName) === key
      ));
      if (
        existing
        && String(rider.baeminUserId || '').startsWith('0')
        && !String(existing.baeminUserId || '').startsWith('0')
      ) {
        existing.baeminUserId = rider.baeminUserId;
      }
      return;
    }
    seen.add(key);
    list.push(rider);
  }

  /**
   * 배민 한 파일 안 중복(같은 User ID / 같은 이름) → 콜수·amounts 합산.
   * User ID 가 있으면 ID 우선, 없으면 정규화 이름으로 합친다.
   */
  function pushOrSumBaeminRider(list, byKey, rider) {
    const idKey = baeminIdMatchKey(rider.baeminUserId);
    const nameKey = normalizeBaeminName(rider.riderName || rider.originalName);
    const key = idKey ? `id:${idKey}` : (nameKey ? `name:${nameKey}` : '');
    if (!key) return;
    if (!byKey.has(key)) {
      const row = {
        ...rider,
        weeklyOrderCount: Math.round(Number(rider.weeklyOrderCount || 0)),
        amounts: rider.amounts && typeof rider.amounts === 'object' ? { ...rider.amounts } : undefined
      };
      byKey.set(key, row);
      list.push(row);
      return;
    }
    const existing = byKey.get(key);
    existing.weeklyOrderCount = Math.round(
      Number(existing.weeklyOrderCount || 0) + Number(rider.weeklyOrderCount || 0)
    );
    if (rider.amounts || existing.amounts) {
      existing.amounts = sumAmountMaps(existing.amounts, rider.amounts);
    }
    if (!existing.riderName && rider.riderName) existing.riderName = rider.riderName;
    if (!existing.originalName && rider.originalName) existing.originalName = rider.originalName;
    if (
      String(rider.baeminUserId || '').startsWith('0')
      && !String(existing.baeminUserId || '').startsWith('0')
    ) {
      existing.baeminUserId = rider.baeminUserId;
    } else if (!existing.baeminUserId && rider.baeminUserId) {
      existing.baeminUserId = rider.baeminUserId;
    }
  }

  function buildDriversInPeriod(startDate, endDate, platform) {
    const p = normalizePlatform(platform);
    const start = String(startDate || '').slice(0, 10);
    const end = String(endDate || '').slice(0, 10);
    const driverIds = new Set();

    BremStorage.settlements.getAll().forEach(record => {
      if (normalizePlatform(record.platform) !== p) return;
      const day = String(record.period).slice(0, 10);
      if (start && day < start) return;
      if (end && day > end) return;
      if (record.driverId) driverIds.add(record.driverId);
    });

    BremStorage.calls.getAll().forEach(call => {
      if (normalizePlatform(call.platform) !== p) return;
      const day = String(call.date).slice(0, 10);
      if (start && day < start) return;
      if (end && day > end) return;
      if (call.driverId) driverIds.add(call.driverId);
    });

    return driverIds;
  }

  function normalizePeriodDay(period) {
    return String(period || '').slice(0, 10);
  }

  function pickLatestSettlementRecord(records = []) {
    if (!records.length) return null;
    return records.slice().sort((a, b) => (
      String(b.appliedAt || '').localeCompare(String(a.appliedAt || ''))
      || String(b.id || '').localeCompare(String(a.id || ''))
    ))[0];
  }

  function buildDriverCallStatsForPeriod(driverId, startDate, endDate, platform) {
    const p = normalizePlatform(platform);
    const start = String(startDate || '').slice(0, 10);
    const end = String(endDate || '').slice(0, 10);
    const byDay = {};

    BremStorage.settlements.getAll().forEach(record => {
      if (record.driverId !== driverId) return;
      if (normalizePlatform(record.platform) !== p) return;
      const day = normalizePeriodDay(record.period);
      if (start && day < start) return;
      if (end && day > end) return;
      const next = {
        callCount: Number(record.orderCount || 0),
        deliveryAmount: Number(record.deliveryAmount ?? record.settlementAmount ?? 0),
        deliveryDistanceM: Math.max(0, Math.round(Number(record.deliveryDistanceM) || 0)),
        outsideCallCount: Math.max(0, Math.round(Number(record.outsideCallCount) || 0)),
        source: 'settlement',
        appliedAt: String(record.appliedAt || ''),
        recordId: String(record.id || '')
      };
      const prev = byDay[day];
      if (!prev || next.appliedAt >= String(prev.appliedAt || '')) {
        byDay[day] = next;
      }
    });

    BremStorage.calls.getAll().forEach(call => {
      if (call.driverId !== driverId) return;
      if (normalizePlatform(call.platform) !== p) return;
      const day = String(call.date).slice(0, 10);
      if (start && day < start) return;
      if (end && day > end) return;
      if (byDay[day]) return;
      byDay[day] = {
        callCount: Number(call.count || 0),
        deliveryAmount: 0,
        source: 'call'
      };
    });

    let callCount = 0;
    let deliveryAmount = 0;
    let deliveryDistanceM = 0;
    let outsideCallCount = 0;
    Object.values(byDay).forEach(day => {
      callCount += Number(day.callCount || 0);
      deliveryAmount += Number(day.deliveryAmount || 0);
      deliveryDistanceM += Math.max(0, Math.round(Number(day.deliveryDistanceM) || 0));
      outsideCallCount += Math.max(0, Math.round(Number(day.outsideCallCount) || 0));
    });

    return {
      callCount,
      deliveryAmount,
      deliveryDistanceM,
      outsideCallCount,
      byDay,
      uploadDays: Object.keys(byDay).length,
      hasData: Object.keys(byDay).length > 0
    };
  }

  function nameMatchesDriverRecord(record, driver, platform) {
    if (!driver) return false;
    if (record?.driverId && record.driverId === driver.id) return true;
    const driverName = normalizeName(driver.name, platform);
    const candidates = [
      record?.driverName,
      record?.rawName,
      record?.name,
      record?.riderName,
      record?.originalName
    ]
      .map(value => normalizeName(value, platform))
      .filter(Boolean);
    return candidates.some(name => name === driverName || name.includes(driverName) || driverName.includes(name));
  }

  function findDailyUploadHints(day, platform, driver) {
    const p = normalizePlatform(platform);
    const hints = [];
    const logs = (BremStorage.settlementUploadLogs?.getAll?.() || []).filter(log => (
      log.kind === 'daily'
      && normalizePlatform(log.platform) === p
      && String(log.period || log.startDate || '').slice(0, 10) === day
    ));

    if (!logs.length) {
      hints.push('해당 날짜 일정산 업로드 기록 없음');
      return hints;
    }

    logs.forEach(log => {
      const fileLabel = log.fileName || '파일명 없음';
      const inApplied = (log.appliedRecords || []).some(row => row.driverId === driver?.id);
      const inMatched = (log.matchedRecords || []).some(row => row.driverId === driver?.id);
      const unmatchedRow = (log.unmatchedRecords || []).find(row => nameMatchesDriverRecord(row, driver, p));

      if (inApplied || inMatched) {
        const row = [...(log.appliedRecords || []), ...(log.matchedRecords || [])]
          .find(item => item.driverId === driver?.id);
        hints.push(`업로드 반영 · ${fileLabel}${row ? ` · ${row.orderCount}건` : ''}`);
      } else if (unmatchedRow) {
        hints.push(`업로드 미매칭 · ${fileLabel} · 엑셀 ${unmatchedRow.orderCount}건`);
      } else if (log.status === 'applied') {
        hints.push(`업로드됐으나 이 기사 없음 · ${fileLabel}`);
      } else {
        hints.push(`업로드 기록 · ${fileLabel} (${log.status || '상태 미상'})`);
      }
    });

    return [...new Set(hints)];
  }

  function buildCallCountExcessInsights(audit = {}) {
    const insights = [];
    const delta = audit.delta;
    if (delta === null || delta <= 0) return insights;

    const platform = normalizePlatform(audit.platform);
    const dayAudits = audit.dayAudits || [];
    const weekly = audit.weeklyOrderCount;
    const system = audit.systemCallCount;

    if (platform === 'baemin') {
      insights.push(
        '배민 일정산: U열(가게도착)·V열·AI열 중 하나라도 빈칸/0이면 해당 행 전체 무효(콜 0건)입니다. 주간서 D열과 다르면 해당 날짜 일정산을 삭제→재업로드→반영하세요.'
      );
      if (system > (weekly || 0)) {
        insights.push(
          '표시된 시스템 콜수는 DB에 저장된 업로드 결과입니다. U·V·AI 무효 규칙 적용 전에 반영된 건수가 남아 있을 수 있습니다.'
        );
      }
    }

    const duplicateDays = dayAudits.filter(day => (day.settlements || []).length > 1);
    duplicateDays.forEach(day => {
      const used = (day.settlements || []).find(row => row.id === day.usedSettlementId);
      const skipped = (day.settlements || []).filter(row => row.id !== day.usedSettlementId);
      const skippedCounts = skipped.map(row => Number(row.orderCount || 0));
      if (used && skippedCounts.some(count => count !== Number(used.orderCount || 0))) {
        insights.push(
          `${day.label}: 같은 날 일정산 ${day.settlements.length}건 — 반영 ${used.orderCount}건(최신), 미반영 ${skippedCounts.join('/')}건`
        );
      }
    });

    const daysWithData = dayAudits.filter(day => day.usedCount > 0);
    const missingDays = dayAudits.filter(day => day.status === 'missing');
    if (missingDays.length && weekly !== null && system > weekly) {
      insights.push(
        `누락 ${missingDays.length}일(${missingDays.map(day => day.label).join(', ')})이 있어도 업로드된 날만 합쳐 ${system}건 → 주간서(${weekly})보다 ${delta}건 많음. 누락 때문이 아닙니다.`
      );
    }

    if (delta === 1) {
      insights.push(
        '검수: ① 아래 일별 반영 콜수 합 확인 ② 콜수 많은 날 일정산 엑셀에서 U·V·AI 모두 유효한 행 수 직접 세기 ③ 중복 업로드·조정/환불 행 1건 있는지 확인'
      );
      const topDays = daysWithData
        .slice()
        .sort((a, b) => Number(b.usedCount || 0) - Number(a.usedCount || 0))
        .slice(0, 3);
      if (topDays.length) {
        insights.push(`우선 확인: ${topDays.map(day => `${day.label} ${day.usedCount}건`).join(', ')}`);
      }
    }

    return insights;
  }

  function buildDriverCallAudit(driverId, startDate, endDate, platform, weeklyOrderCount = null) {
    const p = normalizePlatform(platform);
    const start = String(startDate || '').slice(0, 10);
    const end = String(endDate || '').slice(0, 10);
    const driver = BremStorage.drivers.getById(driverId);
    const stats = buildDriverCallStatsForPeriod(driverId, start, end, p);
    const days = listDaysInclusive(start, end);

    const settlementsByDay = {};
    BremStorage.settlements.getAll().forEach(record => {
      if (record.driverId !== driverId) return;
      if (normalizePlatform(record.platform) !== p) return;
      const day = normalizePeriodDay(record.period);
      if (start && day < start) return;
      if (end && day > end) return;
      if (!settlementsByDay[day]) settlementsByDay[day] = [];
      settlementsByDay[day].push({
        id: record.id,
        orderCount: Number(record.orderCount || 0),
        settlementAmount: Number(record.settlementAmount ?? record.deliveryAmount ?? 0),
        appliedAt: record.appliedAt || record.createdAt || ''
      });
    });

    const callsByDay = {};
    BremStorage.calls.getAll().forEach(call => {
      if (call.driverId !== driverId) return;
      if (normalizePlatform(call.platform) !== p) return;
      const day = String(call.date).slice(0, 10);
      if (start && day < start) return;
      if (end && day > end) return;
      if (!callsByDay[day]) callsByDay[day] = [];
      callsByDay[day].push({
        id: call.id,
        count: Number(call.count || 0),
        date: day
      });
    });

    let runningSum = 0;
    const dayAudits = days.map(day => {
      const settlements = settlementsByDay[day] || [];
      const calls = callsByDay[day] || [];
      const usedSettlement = pickLatestSettlementRecord(settlements);
      const usedEntry = stats.byDay[day] || null;
      const uploadHints = findDailyUploadHints(day, p, driver);
      let status = 'missing';
      if (settlements.length > 1) status = 'duplicate_settlement';
      else if (settlements.length === 1) status = 'settlement';
      else if (calls.length > 0) status = 'call_only';
      else if (usedEntry) status = usedEntry.source || 'unknown';

      const settlementSum = settlements.reduce((sum, row) => sum + Number(row.orderCount || 0), 0);
      const callSum = calls.reduce((sum, row) => sum + Number(row.count || 0), 0);
      const usedCount = Number(usedEntry?.callCount || 0);
      runningSum += usedCount;

      return {
        date: day,
        label: day.slice(5),
        status,
        usedCount,
        cumulativeSum: runningSum,
        source: usedEntry?.source || 'none',
        usedSettlementId: usedSettlement?.id || '',
        settlements,
        calls,
        settlementSum,
        callSum,
        uploadHints
      };
    });

    const weekly = weeklyOrderCount === null || weeklyOrderCount === undefined
      ? null
      : Number(weeklyOrderCount || 0);
    const systemCallCount = Number(stats.callCount || 0);
    const delta = weekly === null ? null : systemCallCount - weekly;
    const daysWithData = dayAudits.filter(day => day.usedCount > 0);
    const sumWithData = daysWithData.reduce((sum, day) => sum + day.usedCount, 0);
    const missingDays = dayAudits.filter(day => day.status === 'missing');
    const duplicateDays = dayAudits.filter(day => day.settlements.length > 1);

    const insights = [];
    if (weekly !== null && weekly === systemCallCount && weekly > 0) {
      insights.push('주간서 콜수와 시스템 합계가 같습니다. (일정산 합이 주간서와 일치)');
    } else if (weekly !== null && weekly !== systemCallCount) {
      insights.push(`주간정산서 ${weekly}건 vs 일정산 합계 ${systemCallCount}건 — ${systemCallCount > weekly ? '일정산이 1건 이상 많음' : '주간서가 1건 이상 많음'}`);
    }
    if (delta !== null && delta !== 0) {
      insights.push(delta > 0
        ? `시스템 합계가 주간서보다 ${delta}건 많습니다.`
        : `시스템 합계가 주간서보다 ${Math.abs(delta)}건 적습니다.`);
    }
    if (missingDays.length) {
      insights.push(`일정산/콜입력 없는 날 ${missingDays.length}일: ${missingDays.map(day => day.label).join(', ')}`);
    }
    if (duplicateDays.length) {
      insights.push(`같은 날 일정산 중복 ${duplicateDays.length}일 (마지막 1건만 합산): ${duplicateDays.map(day => day.label).join(', ')}`);
    }
    if (weekly !== null && sumWithData > weekly) {
      insights.push(`데이터 있는 ${daysWithData.length}일 합(${sumWithData})만으로도 주간서(${weekly})보다 ${sumWithData - weekly}건 많습니다.`);
    }
    duplicateDays.forEach(day => {
      const used = day.usedCount;
      if (day.settlementSum !== used) {
        insights.push(`${day.label}: 일정산 ${day.settlements.length}건 합 ${day.settlementSum}건 · 반영 ${used}건`);
      }
    });
    insights.push(...buildCallCountExcessInsights({
      platform: p,
      delta,
      weeklyOrderCount: weekly,
      systemCallCount,
      dayAudits
    }));

    return {
      driverId,
      driverName: driver?.name || '',
      platform: p,
      startDate: start,
      endDate: end,
      weeklyOrderCount: weekly,
      systemCallCount,
      delta,
      dayAudits,
      insights,
      stats
    };
  }

  async function extractCoupangWeeklyRiders(file, password, columnConfig = {}) {
    const nameColumn = columnConfig.nameColumn || 'C';
    const orderCountColumn = columnConfig.orderCountColumn || 'F';
    const startRow = Number(columnConfig.startRow || 12);
    // 직계약: 금액/공제 열이 지정되면 라이더별 amounts(배달료·고용/산재/시간제보험)를 함께 추출한다.
    const amountColumns = columnConfig.amountColumns || null;
    const rows = await readWeeklyRows(file, password, { sheetIndex: 0 });
    const riders = [];
    const seen = new Set();
    const startIndex = Math.max(0, startRow - 1);

    for (let i = startIndex; i < rows.length; i += 1) {
      const rawName = cellText(readCell(rows[i] || [], nameColumn));
      if (!rawName) continue;
      const orderRaw = readCell(rows[i] || [], orderCountColumn);
      // 직계약: 헤더·합계는 건너뛰고, 오더수 숫자 또는 '-' 행만 읽는다.
      // '-' 는 콜 0인 고용/산재 소급 행이다. 브로 업로드는 기존 동작을 그대로 둔다.
      if (amountColumns) {
        if (isDirectSummaryName(rawName)) continue;
        if (!isDirectDataOrderCell(orderRaw)) continue;
      }
      const weeklyOrderCount = Number(String(orderRaw ?? '').replace(/[^\d.-]/g, '')) || 0;
      const amounts = extractCoupangAmounts(rows[i] || [], amountColumns);
      if (amountColumns && !weeklyOrderCount && !hasRetroPayoutSignal(amounts)) continue;
      const loginKey = normalizeCoupangLoginKey(rawName);
      const rider = {
        originalName: rawName,
        riderName: normalizeCoupangName(rawName),
        coupangLoginKey: loginKey,
        weeklyOrderCount
      };
      if (amounts) rider.amounts = amounts;
      pushUniqueRider(riders, seen, loginKey, rider);
    }

    if (!riders.length) {
      throw new Error('쿠팡 정산서에서 기사명을 읽지 못했습니다. 기사명 열/시작행을 확인하세요.');
    }
    return riders;
  }

  function parseBaeminRiderRows(rows, options = {}) {
    const { userIdColumn, nameColumn, orderCountColumn, startIndex, amountColumns } = options;
    const riders = [];
    const byKey = new Map();

    for (let i = startIndex; i < rows.length; i += 1) {
      const rawName = cellText(readCell(rows[i] || [], nameColumn));
      const baeminUserId = cellText(readCell(rows[i] || [], userIdColumn));
      const normalizedUserId = normalizeBaeminUserId(baeminUserId);
      if (!normalizedUserId) continue;
      const orderRaw = readCell(rows[i] || [], orderCountColumn);
      // 직계약: 처리건수가 숫자이거나 '-' 인 데이터 행만 읽는다. 소급(콜 0) 행이 빠지지 않게.
      if (amountColumns) {
        if (isDirectSummaryName(rawName)) continue;
        if (!isDirectDataOrderCell(orderRaw)) continue;
      }
      const weeklyOrderCount = Number(String(orderRaw ?? '').replace(/[^\d.-]/g, '')) || 0;
      const amounts = extractBaeminAmounts(rows[i] || [], amountColumns);
      if (amountColumns && !weeklyOrderCount && !hasRetroPayoutSignal(amounts)) continue;
      const rider = {
        originalName: rawName,
        riderName: normalizeBaeminName(rawName),
        // 앞 0 이 있으면 그대로 보존해 이후 매칭·표시에 쓴다.
        baeminUserId: normalizedUserId,
        weeklyOrderCount
      };
      if (amounts) rider.amounts = amounts;
      pushOrSumBaeminRider(riders, byKey, rider);
    }

    return riders;
  }

  async function extractBaeminWeeklyRiders(file, password, columnConfig = {}) {
    const parseOptions = {
      userIdColumn: columnConfig.userIdColumn || 'B',
      nameColumn: columnConfig.nameColumn || 'C',
      orderCountColumn: columnConfig.orderCountColumn || 'D',
      startIndex: Math.max(0, Number(columnConfig.startRow || 2) - 1),
      // 직계약: 금액/공제 열이 지정되면 라이더별 amounts(배달료·추가지급·총배달료·공제)를 함께 추출한다.
      amountColumns: columnConfig.amountColumns || null
    };

    // 두 번째 시트 → 시트명 매칭 → 첫 시트 순으로 시도하고,
    // User ID(B열)를 실제로 읽어낸 시트를 채택한다.
    const attempts = [
      { sheetIndex: BAEMIN_SHEET_INDEX },
      { sheetMatcher: name => name.includes(BAEMIN_SHEET_KEYWORD) },
      { sheetIndex: 0 }
    ];

    for (const attempt of attempts) {
      const rows = await readWeeklyRows(file, password, attempt);
      const riders = parseBaeminRiderRows(rows || [], parseOptions);
      if (riders.length) return canonicalizeBaeminRiderIds(riders);
    }

    throw new Error('배민 정산서 두 번째 시트에서 User ID(B열)를 읽지 못했습니다. 시트 순서와 열/시작행을 확인하세요.');
  }

  function findBaeminSettlementSheetName(sheetNames = []) {
    const names = Array.isArray(sheetNames) ? sheetNames : [];
    return names[BAEMIN_SHEET_INDEX]
      || names.find(name => String(name || '').includes(BAEMIN_SHEET_KEYWORD))
      || '';
  }

  function findBaeminSettlementSheet(workbookOrNames) {
    if (Array.isArray(workbookOrNames)) return findBaeminSettlementSheetName(workbookOrNames);
    return findBaeminSettlementSheetName(workbookOrNames?.SheetNames || []);
  }

  function loadManualNameMappings() {
    return BremStorage.manualNameMappings.getAll();
  }

  function saveManualNameMapping(mapping) {
    return BremStorage.manualNameMappings.save(mapping);
  }

  function resolveDriverByManualMapping(originalName, riderName, platform, baeminUserId) {
    const p = normalizePlatform(platform);
    const mappings = loadManualNameMappings().filter(item => normalizePlatform(item.platform) === p);
    const manual = mappings.find(item => {
      const source = normalizeName(item.originalName, p);
      if (p === 'baemin') {
        const userId = baeminIdMatchKey(baeminUserId);
        if (userId && baeminIdMatchKey(item.originalName) === userId) return true;
      }
      return source === normalizeName(originalName, p) || source === normalizeName(riderName, p);
    });

    if (manual?.driverId) {
      return BremStorage.drivers.getById(manual.driverId) || null;
    }
    return null;
  }

  function resolveCoupangDriver(rider, lookup) {
    const index = lookup || buildCoupangDriverLookup(BremStorage.drivers.getAll());
    return resolveCoupangDriverFromLookup(rider, index);
  }

  function collectDriverBaeminKeys(driver) {
    const keys = [];
    const push = (value) => {
      const key = baeminIdMatchKey(value);
      if (key && !keys.includes(key)) keys.push(key);
    };
    push(driver?.baeminId);
    push(driver?.raw_data?.baeminId);
    push(driver?.raw_data?.baemin_id);
    push(driver?.coupangId);
    push(driver?.coupangLoginId);
    push(driver?.loginId);
    push(driver?.coupangLoginKey);
    return keys;
  }

  function buildBaeminDriverLookup(driverList) {
    const byId = new Map();
    (Array.isArray(driverList) ? driverList : (BremStorage.drivers.getAll() || [])).forEach(driver => {
      collectDriverBaeminKeys(driver).forEach(key => {
        if (!byId.has(key)) byId.set(key, driver);
      });
    });
    return byId;
  }

  function resolveBaeminDriver(rider, lookup) {
    const manual = resolveDriverByManualMapping(rider.originalName, rider.riderName, 'baemin', rider.baeminUserId);
    if (manual) {
      // 호출측 rider.baeminUserId 를 등록 ID 로 복원할 수 있게 참조만 돌려준다.
      return manual;
    }

    const userId = baeminIdMatchKey(rider.baeminUserId);
    const index = lookup || buildBaeminDriverLookup();
    if (userId && index.has(userId)) return index.get(userId);

    if (userId) {
      const scanned = (BremStorage.drivers.getAll() || []).find(
        driver => collectDriverBaeminKeys(driver).includes(userId)
      );
      if (scanned) return scanned;
    }

    return resolveDriverByUniqueName(rider, 'baemin');
  }

  // 정산 라이더 목록의 배민 ID 를 기사 등록값(앞 0 포함)으로 맞춘다.
  function canonicalizeBaeminRiderIds(riders) {
    const lookup = buildBaeminDriverLookup();
    return (Array.isArray(riders) ? riders : []).map(rider => {
      const driver = resolveBaeminDriver(rider, lookup);
      if (!driver?.baeminId) return rider;
      const fixed = preferRegisteredBaeminId(rider.baeminUserId, driver);
      if (!fixed || fixed === rider.baeminUserId) {
        return driver && !rider.matchedRiderId
          ? { ...rider, matchedRiderId: driver.id, driverName: driver.name || rider.driverName }
          : rider;
      }
      return {
        ...rider,
        baeminUserId: fixed,
        matchedRiderId: rider.matchedRiderId || driver.id,
        driverName: driver.name || rider.driverName
      };
    });
  }

  function resolveDriverByWeeklyRider(rider, platform, lookup) {
    return normalizePlatform(platform) === 'baemin'
      ? resolveBaeminDriver(rider)
      : resolveCoupangDriver(rider, lookup);
  }

  function findDriverInPeriodByWeeklyRider(rider, platform, driverIdsInPeriod, lookup) {
    const p = normalizePlatform(platform);

    if (p === 'baemin') {
      const userId = baeminIdMatchKey(rider.baeminUserId);
      if (!userId) return null;
      for (const driverId of driverIdsInPeriod) {
        const driver = BremStorage.drivers.getById(driverId);
        if (driver && baeminIdMatchKey(driver.baeminId) === userId) return driver;
      }
      return null;
    }

    const resolved = resolveCoupangDriver(rider, lookup);
    if (resolved && driverIdsInPeriod.has(resolved.id)) return resolved;

    // period 쪽 기사만으로도 키 매칭 (전체 목록에 아직 없는 캐시 공백 대비)
    const loginKey = normalizeCoupangLoginKey(rider.coupangLoginKey || rider.originalName);
    if (loginKey) {
      for (const driverId of driverIdsInPeriod) {
        const driver = BremStorage.drivers.getById(driverId);
        if (!driver) continue;
        if (makeCoupangLoginKeyForDriver(driver) === loginKey) return driver;
        if (makeCoupangNamePhoneKey(driver) === loginKey) return driver;
      }
    }
    return null;
  }

  function resolveDriverFromPeriodData(rider, platform, driverIdsInPeriod, lookup, baeminLookup) {
    const p = normalizePlatform(platform);
    if (p === 'baemin') {
      return resolveBaeminDriver(rider, baeminLookup);
    }

    const inPeriod = findDriverInPeriodByWeeklyRider(rider, platform, driverIdsInPeriod, lookup);
    if (inPeriod) return inPeriod;

    const resolved = resolveCoupangDriver(rider, lookup);
    if (resolved && driverIdsInPeriod.has(resolved.id)) return resolved;

    return resolved || null;
  }

  function unmatchedReasonForRider(platform, driver, hasSystemData, rider) {
    const p = normalizePlatform(platform);
    if (p === 'baemin') {
      if (!normalizeBaeminUserId(rider?.baeminUserId)) return 'User ID 없음';
      if (!driver) return '배민 User ID 미매칭 (기사 관리 배민 ID 확인)';
      if (!hasSystemData) return '시스템 콜수/정산표 데이터 없음';
      return '미매칭';
    }
    if (driver && !hasSystemData) return '시스템 콜수/정산표 데이터 없음';
    return '쿠팡 ID(이름+연락처)/기사명 미매칭';
  }

  function evaluateCallCountMatch(rider, stats, startDate = '', endDate = '') {
    const weeklyOrderCount = Number(rider.weeklyOrderCount ?? 0);
    const systemCallCount = Number(stats.callCount || 0);
    const warnings = [];

    if (!stats.hasData) {
      warnings.push('시스템 콜수/정산표 데이터 없음');
      const detail = buildCallCountMismatchDetail(stats, startDate, endDate);
      if (detail) warnings.push(detail);
      return { weeklyOrderCount, systemCallCount, callCountMatched: false, warnings, callStatsByDay: stats.byDay || {} };
    }

    if (weeklyOrderCount > 0 && weeklyOrderCount !== systemCallCount) {
      warnings.push(`콜수 불일치 (주간서 ${weeklyOrderCount} / 시스템 ${systemCallCount})`);
      const detail = buildCallCountMismatchDetail(stats, startDate, endDate);
      if (detail) warnings.push(detail);
      return {
        weeklyOrderCount,
        systemCallCount,
        callCountMatched: false,
        warnings,
        callStatsByDay: stats.byDay || {}
      };
    }

    return {
      weeklyOrderCount,
      systemCallCount,
      callCountMatched: true,
      warnings,
      callStatsByDay: stats.byDay || {}
    };
  }

  function isCallCountIgnored(rider) {
    return rider?.callCountIgnored === true;
  }

  // 실제 경고·카운트에 쓸 불일치: 관리자가 「콜수무시 승인」한 건은 제외한다.
  function isCallCountMismatch(rider) {
    return rider?.callCountMatched === false && !isCallCountIgnored(rider);
  }

  function refreshRiderCallMatch(rider, { platform, startDate, endDate } = {}) {
    const driverId = rider?.matchedRiderId || '';
    if (!driverId) return rider;
    // 콜 0 소급 행은 일정산/콜입력이 없어서 전체 스캔하면 업로드가 멈춘다.
    if (Number(rider.weeklyOrderCount || 0) <= 0) {
      return {
        ...rider,
        systemCallCount: Number(rider.systemCallCount || 0),
        callCountMatched: true,
        callCountIgnored: isCallCountIgnored(rider),
        callStatsByDay: rider.callStatsByDay || {},
        warnings: (rider.warnings || []).filter(item => !/콜수|시스템 콜수/.test(String(item || '')))
      };
    }

    const stats = buildDriverCallStatsForPeriod(driverId, startDate, endDate, platform);
    const callMatch = evaluateCallCountMatch(rider, stats, startDate, endDate);
    const ignored = isCallCountIgnored(rider);
    const warnings = ignored
      ? [`콜수무시 승인 (주간서 ${callMatch.weeklyOrderCount} / 시스템 ${callMatch.systemCallCount} · 시스템 콜수 유지)`]
      : callMatch.warnings;
    return {
      ...rider,
      systemCallCount: callMatch.systemCallCount,
      callCountMatched: callMatch.callCountMatched,
      callCountIgnored: ignored,
      callStatsByDay: callMatch.callStatsByDay,
      warnings
    };
  }

  function resolveWeeklyComparePeriod(record = {}) {
    const platform = normalizePlatform(record.platform);
    const startDate = String(record.startDate || record.baseSettlementDate || '').slice(0, 10);
    if (platform === 'coupang' && startDate) {
      const dates = calculateCoupangSettlementDates(record.baseSettlementDate || startDate);
      return { startDate: dates.startDate, endDate: dates.endDate };
    }
    return {
      startDate,
      endDate: String(record.endDate || '').slice(0, 10)
    };
  }

  function matchSettlementRidersWithExistingData(riders, platform, options = {}) {
    const p = normalizePlatform(platform);
    const startDate = options.startDate || '';
    const endDate = options.endDate || '';
    const skipCallAudit = options.skipCallAudit !== false;
    const allDrivers = BremStorage.drivers.getAll();
    const coupangLookup = p === 'coupang'
      ? buildCoupangDriverLookup(allDrivers)
      : null;
    const baeminLookup = p === 'baemin' ? buildBaeminDriverLookup(allDrivers) : null;
    const driverIdsInPeriod = skipCallAudit
      ? new Set()
      : buildDriversInPeriod(startDate, endDate, p);

    return riders.map(rider => {
      const driver = resolveDriverFromPeriodData(rider, p, driverIdsInPeriod, coupangLookup, baeminLookup);
      const hasSystemData = Boolean(driver && driverIdsInPeriod.has(driver.id));
      const weeklyFromSheet = Number(rider.weeklyOrderCount || 0);
      const stats = !skipCallAudit && driver && hasSystemData && weeklyFromSheet > 0
        ? buildDriverCallStatsForPeriod(driver.id, startDate, endDate, p)
        : { callCount: 0, hasData: Boolean(driver && hasSystemData) };

      const callMatch = !skipCallAudit && weeklyFromSheet > 0
        ? evaluateCallCountMatch(rider, stats, startDate, endDate)
        : {
          weeklyOrderCount: weeklyFromSheet,
          systemCallCount: 0,
          callCountMatched: true,
          warnings: [],
          callStatsByDay: {}
        };
      const matched = p === 'baemin'
        ? Boolean(driver && normalizeBaeminUserId(rider.baeminUserId))
        : Boolean(driver);

      const priorWarnings = Array.isArray(rider.warnings) ? rider.warnings : [];
      const warnings = matched ? [...priorWarnings, ...callMatch.warnings] : [];
      if (!skipCallAudit && matched && !hasSystemData && weeklyFromSheet > 0) {
        warnings.push('시스템 콜수/정산표 데이터 없음');
      }

      return {
        originalName: rider.originalName,
        riderName: rider.riderName,
        coupangLoginKey: rider.coupangLoginKey || '',
        // 엑셀에서 앞 0 이 빠졌어도 기사 등록 배민 ID(010…)로 복원
        baeminUserId: p === 'baemin'
          ? preferRegisteredBaeminId(rider.baeminUserId, driver)
          : (driver?.baeminId
            ? preferRegisteredBaeminId(rider.baeminUserId, driver)
            : (rider.baeminUserId || '')),
        driverName: driver?.name || '',
        matchedRiderId: driver?.id || '',
        matched,
        weeklyOrderCount: callMatch.weeklyOrderCount,
        systemCallCount: callMatch.systemCallCount,
        callCountMatched: skipCallAudit || weeklyFromSheet <= 0
          ? Boolean(matched)
          : (matched && hasSystemData ? callMatch.callCountMatched : false),
        callStatsByDay: callMatch.callStatsByDay || {},
        // 직계약 금액/공제(있으면) 보존. 두 장 합산 내역도 미리보기·상세에 남긴다.
        ...(rider.amounts ? { amounts: rider.amounts } : {}),
        ...(rider.sheetMergeNote ? { sheetMergeNote: rider.sheetMergeNote } : {}),
        warnings: matched
          ? warnings
          : [...priorWarnings, unmatchedReasonForRider(p, driver, hasSystemData, rider)].filter(Boolean)
      };
    });
  }

  function buildWeeklySummary(matchedRiders = [], unmatchedRiders = []) {
    const callCountMismatches = matchedRiders.filter(item => isCallCountMismatch(item)).length;
    return {
      totalExtracted: matchedRiders.length + unmatchedRiders.length,
      matchedRiders: matchedRiders.length,
      unmatchedRiders: unmatchedRiders.length,
      callCountMismatches
    };
  }

  function buildMatchedNamesLabel(matchedRiders = []) {
    return matchedRiders.map(item => item.driverName || item.riderName).filter(Boolean).join(', ');
  }

  // 정산서 엑셀의 "금액 열 밀림"(플랫폼이 열을 추가/이동) 감지 — 비차단 경고용.
  // 계산식은 절대 건드리지 않는다. 파일 내부의 항등식/총합만으로 판단한다.
  //  · 배민: 총배달료(G) = 배달료(E) + 추가지급(F) 가 성립해야 한다(G는 계산에 안 쓰는 참조값).
  //          열이 밀리면 이 항등식이 대부분의 행에서 깨진다.
  //  · 공통: 데이터 행이 많은데 지급 총합이 0원이면 금액 열이 빈/글자 열을 가리키는 것.
  // 표본이 적으면(5행 미만) 오탐 방지를 위해 검사하지 않는다.
  function detectAmountColumnAnomaly(riders, platform) {
    const p = normalizePlatform(platform);
    const list = (Array.isArray(riders) ? riders : []).filter(r => r && r.amounts);
    if (list.length < 5) return null;
    const reasons = [];

    if (p === 'baemin') {
      let moneyRows = 0;
      let mismatch = 0;
      let sumTotal = 0;
      list.forEach(r => {
        const e = Math.round(Number(r.amounts.deliveryFee || 0));
        const f = Math.round(Number(r.amounts.missionPay || 0));
        const g = Math.round(Number(r.amounts.totalDeliveryPay || 0));
        sumTotal += g;
        if (Math.abs(e) + Math.abs(f) + Math.abs(g) === 0) return;
        moneyRows += 1;
        const tol = Math.max(10, Math.round(Math.abs(g) * 0.01));
        if (Math.abs(g - (e + f)) > tol) mismatch += 1;
      });
      if (moneyRows >= 5 && sumTotal <= 0) {
        reasons.push('총배달료(G) 합계가 0원 — 금액 열이 빈 열/글자 열을 가리킴');
      } else if (moneyRows >= 5 && mismatch / moneyRows > 0.5) {
        reasons.push(`총배달료(G) ≠ 배달료(E)+추가지급(F) 인 행 ${mismatch}/${moneyRows}`);
      }
    } else {
      let moneyRows = 0;
      let zeroDelivery = 0;
      let sumDelivery = 0;
      list.forEach(r => {
        const am = Math.round(Number(r.amounts.deliveryFeeAm || 0));
        const other = Math.abs(Number(r.amounts.deductionBase || 0))
          + Math.abs(Number(r.amounts.sheetPayout || 0));
        if (Math.abs(am) + other === 0) return;
        moneyRows += 1;
        sumDelivery += am;
        if (am === 0) zeroDelivery += 1;
      });
      if (moneyRows >= 5 && sumDelivery <= 0) {
        reasons.push('배달료(AM) 합계가 0원 — 금액 열이 빈 열/글자 열을 가리킴');
      } else if (moneyRows >= 5 && zeroDelivery / moneyRows > 0.7) {
        reasons.push(`배달료(AM)=0 인 행 ${zeroDelivery}/${moneyRows}`);
      }
    }

    if (!reasons.length) return null;
    return {
      suspected: true,
      platform: p,
      message: `${p === 'coupang' ? '쿠팡' : '배민'} 정산서의 금액 열 위치가 바뀐 것 같습니다: ${reasons.join(' · ')}. 열 설정(금액/공제 열)을 확인하세요.`
    };
  }

  // ③ 배민 재업로드 이중계상 감지(비차단 경고).
  // 새로 올린 기간이 이미 저장된(파일명이 다른) 파트와 겹치면, 저장 시 콜수·금액이
  // 합산되어 2배가 될 수 있다. 같은 파일명은 교체되므로 안전, 기간이 안 겹치면 월말분할로 정상.
  function detectBaeminReuploadOverlap(record, channel) {
    if (normalizePlatform(record?.platform) !== 'baemin') return null;
    const ch = channel === 'direct' || record?.channel === 'direct' ? 'direct' : 'bro';
    let existingList;
    try {
      existingList = listExistingBaeminWeeklyRecords(record, ch);
    } catch (_e) {
      return null;
    }
    if (!existingList || !existingList.length) return null;
    const incomingParts = (Array.isArray(record?.sourceParts) && record.sourceParts.length)
      ? record.sourceParts
      : [{
        fileName: String(record?.fileName || '').trim(),
        startDate: String(record?.startDate || '').slice(0, 10),
        endDate: String(record?.endDate || record?.startDate || '').slice(0, 10)
      }];
    const existingParts = [];
    existingList.forEach(rec => listBaeminSourceParts(rec).forEach(p => existingParts.push(p)));
    const overlaps = [];
    incomingParts.forEach(inc => {
      const incName = String(inc.fileName || '').trim();
      existingParts.forEach(ex => {
        const exName = String(ex.fileName || '').trim();
        if (incName && exName && incName === exName) return; // 같은 파일 → 교체(안전)
        if (baeminDateRangesOverlap(inc.startDate, inc.endDate, ex.startDate, ex.endDate)) {
          overlaps.push({ incoming: incName || '(파일명 없음)', existing: exName || '(파일명 없음)' });
        }
      });
    });
    if (!overlaps.length) return null;
    const sample = overlaps.slice(0, 5)
      .map(o => `${o.incoming} ↔ ${o.existing}`)
      .join(', ');
    return {
      count: overlaps.length,
      overlaps,
      message: `이미 반영된 기간과 겹치는 재업로드가 감지되었습니다(${overlaps.length}건: ${sample}${overlaps.length > 5 ? ' 외' : ''}). `
        + '저장하면 겹치는 기간의 콜수·금액이 합산(이중계상)될 수 있습니다. 같은 파일 재업로드면 취소하세요.'
    };
  }

  // ④ 기사 매칭 모호성 감지(비차단 경고).
  // 정산서 라이더의 플랫폼 ID가 기사DB에서 2명 이상과 매칭되면(중복 ID/동명이인 정리 누락)
  // 매칭이 엉뚱한 기사에 붙을 수 있다. 계산·매칭 로직은 건드리지 않고 경고만 한다.
  function detectAmbiguousDriverMatches(riders, platform) {
    const p = normalizePlatform(platform);
    const drivers = (typeof BremStorage !== 'undefined' ? (BremStorage.drivers.getAll() || []) : []);
    if (!drivers.length) return null;
    const list = Array.isArray(riders) ? riders : [];
    const ambiguous = [];
    const seen = new Set();
    list.forEach(r => {
      let matches = [];
      let label = r.riderName || r.driverName || r.originalName || '';
      if (p === 'baemin') {
        const key = baeminIdMatchKey(r.baeminUserId);
        if (!key) return;
        matches = drivers.filter(d => baeminIdMatchKey(d.baeminId) === key);
        label = `${label}(${r.baeminUserId || key})`;
      } else {
        const key = normalizeCoupangLoginKey(r.coupangLoginKey || r.originalName);
        if (!key || !/\d{3,}/.test(key)) return; // 숫자 ID가 아닌(이름 기반) 키는 제외 — 오탐 방지
        matches = drivers.filter(d => normalizeCoupangLoginKey(d.coupangId) === key);
        label = `${label}(${key})`;
      }
      if (matches.length > 1 && !seen.has(label)) {
        seen.add(label);
        ambiguous.push({ rider: label, count: matches.length });
      }
    });
    if (!ambiguous.length) return null;
    const sample = ambiguous.slice(0, 5).map(a => `${a.rider}=${a.count}명`).join(', ');
    return {
      count: ambiguous.length,
      ambiguous,
      message: `한 ID에 기사가 2명 이상 매칭되는 라이더가 ${ambiguous.length}명 있습니다(${sample}${ambiguous.length > 5 ? ' 외' : ''}). `
        + '엉뚱한 기사에 정산이 붙을 수 있으니 기사목록에서 중복 ID를 정리하세요.'
    };
  }

  function normalizePartSlot(value) {
    const n = Math.round(Number(value || 0));
    return n >= 1 && n <= 3 ? n : 0;
  }

  function normalizePartTag(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  }

  function partSlotLabel(slot) {
    const n = normalizePartSlot(slot);
    return n ? `부분${n}` : '';
  }

  function recordPartSlot(record) {
    const raw = record?.partSlot ?? record?.summary?.partSlot;
    return normalizePartSlot(raw);
  }

  function recordPartTag(record) {
    return normalizePartTag(record?.partTag || record?.summary?.partTag);
  }

  function formatPartBadge(record) {
    const slot = partSlotLabel(recordPartSlot(record));
    const tag = recordPartTag(record);
    if (slot && tag) return `${slot} · ${tag}`;
    return tag || slot || '';
  }

  function isSelectablePart(record) {
    return Boolean(recordPartTag(record) || recordPartSlot(record));
  }

  function buildWeeklySettlementId({ platform, region, year, month, week, startDate, channel, partSlot }) {
    const p = normalizePlatform(platform);
    const regionSlug = slugify(region);
    const prefix = channel === 'direct' ? 'weekly_direct' : 'weekly';
    const slot = normalizePartSlot(partSlot);
    const slotSuffix = slot ? `_p${slot}` : '';
    if (year && month && week) return `${prefix}_${p}_${regionSlug}_${year}_${month}_${week}${slotSuffix}`;
    // 배민: 월말 쪼개진 파일이 같은 수~화 주를 공유하도록 startDate 대신 수요일 weekStart 사용
    const idDate = p === 'baemin'
      ? (baeminWeekStartKey(startDate) || startDate)
      : startDate;
    return `${prefix}_${p}_${regionSlug}_${String(idDate || '').replace(/-/g, '')}${slotSuffix}`;
  }

  function buildWeeklySettlementRecord(payload) {
    const platform = normalizePlatform(payload.platform);
    const channel = payload.channel === 'direct' ? 'direct' : 'bro';
    const matchedRiders = payload.matchedRiders || [];
    const parsedMeta = platform === 'coupang'
      ? parseCoupangFileName(payload.fileName || '')
      : parseBaeminFileName(payload.fileName || '');

    const dates = platform === 'coupang'
      ? calculateCoupangSettlementDates(payload.baseSettlementDate, { platform: 'coupang' })
      : {
        baseSettlementDate: payload.baseSettlementDate || payload.startDate || parsedMeta.startDate || '',
        startDate: payload.startDate || parsedMeta.startDate || '',
        endDate: payload.endDate || parsedMeta.endDate || '',
        paymentDate: payload.paymentDate
          || window.BremSettlementHoliday?.paymentDateForRange?.({
            platform: 'baemin',
            startDate: payload.startDate || parsedMeta.startDate || '',
            endDate: payload.endDate || parsedMeta.endDate || ''
          })
          || calculateCoupangSettlementDates(payload.startDate || parsedMeta.startDate, {
            platform: 'baemin',
            endDate: payload.endDate || parsedMeta.endDate || ''
          }).paymentDate
      };

    const region = String(payload.region || parsedMeta.region || parsedMeta.teamName || '').trim();
    const fileNames = Array.isArray(payload.fileNames)
      ? payload.fileNames.map(String).filter(Boolean)
      : (payload.fileName ? [String(payload.fileName)] : []);
    const sourceParts = Array.isArray(payload.sourceParts) ? payload.sourceParts : null;
    const partSlot = normalizePartSlot(payload.partSlot);
    const partTag = normalizePartTag(payload.partTag);

    return {
      id: payload.id || buildWeeklySettlementId({
        platform,
        region,
        year: parsedMeta.year,
        month: parsedMeta.month,
        week: parsedMeta.week,
        startDate: dates.startDate,
        channel,
        partSlot
      }),
      platform,
      channel,
      region,
      fileName: fileNames.length ? fileNames.join(' + ') : (payload.fileName || ''),
      fileNames,
      sourceParts: sourceParts || undefined,
      baseSettlementDate: dates.baseSettlementDate,
      startDate: dates.startDate,
      endDate: dates.endDate,
      paymentDate: dates.paymentDate,
      settlementWeekLabel: payload.settlementWeekLabel
        || parsedMeta.settlementWeekLabel
        || (dates.startDate && dates.endDate ? `${dates.startDate} ~ ${dates.endDate}` : ''),
      uploadedAt: payload.uploadedAt || new Date().toISOString(),
      matchedNamesLabel: buildMatchedNamesLabel(matchedRiders),
      riders: matchedRiders,
      partSlot,
      partTag,
      summary: {
        ...buildWeeklySummary(matchedRiders, payload.unmatchedRiders || []),
        partSlot,
        partTag
      },
      // 금액 열 밀림 의심(비차단 경고용). 없으면 undefined.
      columnAnomaly: detectAmountColumnAnomaly(
        matchedRiders.concat(payload.unmatchedRiders || []),
        platform
      ) || undefined
    };
  }

  function refreshWeeklySettlementRiders(record) {
    if (!record) return record;
    // 업로드·저장 때 일정산/콜 전체를 기사마다 스캔하면 타임아웃 난다.
    // 콜수 대조는 「분석」 버튼에서만 한다.
    const riders = record.riders || [];
    const matchedRiders = riders.filter(rider => rider.matched !== false && rider.matchedRiderId);
    return {
      ...record,
      riders,
      summary: {
        ...(record.summary || {}),
        totalExtracted: riders.length,
        matchedRiders: matchedRiders.length,
        unmatchedRiders: riders.length - matchedRiders.length,
        callCountMismatches: matchedRiders.filter(rider => isCallCountMismatch(rider)).length
      }
    };
  }

  function setRiderCallCountIgnored(record, driverId, ignored = true) {
    if (!record || !driverId) return record;
    const targetId = String(driverId || '').trim();
    const riders = (record.riders || []).map(rider => {
      if (String(rider.matchedRiderId || '') !== targetId) return rider;
      return {
        ...rider,
        callCountIgnored: ignored === true
      };
    });
    return refreshWeeklySettlementRiders({ ...record, riders });
  }

  function findExistingBaeminWeeklyRecord(record, channel) {
    return listExistingBaeminWeeklyRecords(record, channel)[0] || null;
  }

  function listExistingBaeminWeeklyRecords(record, channel) {
    if (!record) return [];
    const seen = new Set();
    const out = [];
    const push = (item) => {
      if (!item || normalizePlatform(item.platform) !== 'baemin') return;
      const id = String(item.id || '').trim();
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push(item);
    };
    push(BremStorage.weeklySettlements.getById(record.id, channel));
    push(BremStorage.weeklySettlements.getById(record.id));
    const weekStart = baeminWeekStartKey(record.startDate || record.baseSettlementDate);
    const canon = canonicalBaeminTeamRegion(record.region);
    const company = compactBaeminLabel(
      baeminCompanyLabelFromTeam(record.region) || baeminCompanyLabelFromFileName(record.fileName || '')
    );
    if (weekStart && canon) {
      (BremStorage.weeklySettlements.getAll(channel) || []).forEach(item => {
        if (normalizePlatform(item.platform) !== 'baemin') return;
        if (canonicalBaeminTeamRegion(item.region) !== canon) return;
        if (baeminWeekStartKey(item.startDate || item.baseSettlementDate) !== weekStart) return;
        const itemCompany = compactBaeminLabel(
          baeminCompanyLabelFromTeam(item.region) || baeminCompanyLabelFromFileName(item.fileName || '')
        );
        // 회사 이관(119→이글스)은 자동으로 합치지 않는다. 같은 회사 월말 분할만 자동 합친다.
        if (company && itemCompany && company !== itemCompany) return;
        push(item);
      });
    }
    return out;
  }

  function saveWeeklySettlement(record, options = {}) {
    // 채널(브로/직계약) 보존: 저장 키 라우팅에 사용되므로 반드시 유지.
    const channel = record.channel === 'direct' || record.summary?.channel === 'direct' ? 'direct' : 'bro';
    let toSave = record;
    const extraIds = [];
    // 배민: 같은 권역(회사명 무시)·수~화 주 기존 건이 있으면 part upsert 후 금액·콜수 합산
    if (
      normalizePlatform(record.platform) === 'baemin'
      && options.skipAutoMerge !== true
      && !normalizePartSlot(record.partSlot || record.summary?.partSlot)
    ) {
      const existingList = listExistingBaeminWeeklyRecords(record, channel);
      if (existingList.length) {
        let merged = existingList[0];
        for (let i = 1; i < existingList.length; i += 1) {
          const extra = existingList[i];
          merged = upsertBaeminWeeklyParts(merged, {
            ...extra,
            channel,
            fileName: '',
            sourceParts: listBaeminSourceParts(extra)
          });
          extraIds.push(String(extra.id || '').trim());
        }
        toSave = upsertBaeminWeeklyParts(merged, { ...record, channel });
        toSave.id = existingList[0].id || toSave.id;
      }
    }
    if (normalizePlatform(toSave.platform) === 'coupang') {
      toSave = assignCoupangVendorSettlementId({ ...toSave, channel }, channel);
    }
    const refreshed = refreshWeeklySettlementRiders(toSave);
    refreshed.channel = channel;
    refreshed.summary = { ...(refreshed.summary || {}), channel };
    if (Array.isArray(toSave.fileNames)) refreshed.fileNames = toSave.fileNames;
    if (Array.isArray(toSave.sourceParts)) refreshed.sourceParts = toSave.sourceParts;
    const saved = BremStorage.weeklySettlements.save(refreshed, options);
    extraIds
      .filter(id => id && id !== String(saved?.id || refreshed.id || ''))
      .forEach(id => {
        BremStorage.weeklySettlements.remove?.(id, channel);
        relinkWeeklyUploadLogs(id, saved, channel);
      });
    return saved;
  }

  function relinkWeeklyUploadLogs(fromId, toRecord, channel) {
    const logsApi = BremStorage.settlementUploadLogs;
    if (!logsApi?.getAll || !logsApi?.update) return;
    const keepId = String(toRecord?.id || '').trim();
    const extraId = String(fromId || '').trim();
    if (!keepId || !extraId || extraId === keepId) return;
    (logsApi.getAll(channel) || []).forEach(log => {
      if (String(log.linkedRecordId || '').trim() !== extraId) return;
      logsApi.update(log.id, {
        linkedRecordId: keepId,
        region: toRecord.region || log.region,
        channel
      });
    });
  }

  function uniqueJoinLabels(values) {
    const seen = new Set();
    const out = [];
    (Array.isArray(values) ? values : [values]).forEach(value => {
      String(value || '').split(/\s*\+\s*/).forEach(part => {
        const label = String(part || '').trim();
        if (!label) return;
        const key = compactBaeminLabel(label);
        if (!key || seen.has(key)) return;
        seen.add(key);
        out.push(label);
      });
    });
    return out;
  }

  /**
   * 관리자가 고른 주정산서를 한 건으로 합친다.
   * 회사 이관처럼 같은 사람이 두 장에 있으면 콜수·금액을 더하고,
   * 지역·파일명은 `어디 + 어디` 로 남긴다.
   */
  function mergeSelectedWeeklySettlements(records = [], options = {}) {
    const list = [];
    const seen = new Set();
    (Array.isArray(records) ? records : []).forEach(record => {
      const id = String(record?.id || '').trim();
      if (!record || !id || seen.has(id)) return;
      seen.add(id);
      list.push(record);
    });
    if (list.length < 2) {
      return { ok: false, error: '합칠 정산서를 2건 이상 선택하세요.' };
    }
    const channel = options.channel === 'bro' || list[0].channel === 'bro' ? 'bro' : 'direct';
    const platform = normalizePlatform(list[0].platform || 'baemin');
    const parts = list.flatMap(record => {
      const listed = listBaeminSourceParts(record);
      if (listed.length) return listed;
      return [{
        fileName: String(record.fileName || record.region || record.id || '').trim(),
        startDate: String(record.startDate || '').slice(0, 10),
        endDate: String(record.endDate || '').slice(0, 10),
        riders: Array.isArray(record.riders) ? record.riders : []
      }];
    });
    let riders;
    let mergeNote = '';
    if (platform === 'coupang') {
      const labeled = [];
      list.forEach(record => {
        const chunks = listBaeminSourceParts(record);
        const source = chunks.length ? chunks : [{
          fileName: String(record.fileName || '').trim(),
          riders: Array.isArray(record.riders) ? record.riders : []
        }];
        source.forEach(part => {
          labeled.push({
            label: coupangVendorLabel(part.fileName)
              || coupangVendorLabel(record.region)
              || coupangVendorLabel(record.fileName)
              || `정산${labeled.length + 1}`,
            riders: Array.isArray(part.riders) ? part.riders : []
          });
        });
      });
      const merged = mergeRidersBySheetIdentity(labeled, 'coupang');
      riders = merged.riders;
      mergeNote = merged.summary || '';
    } else {
      riders = mergeBaeminRiders(parts.map(part => part.riders));
    }
    const startDate = list.map(item => String(item.startDate || '').slice(0, 10)).filter(Boolean).sort()[0] || '';
    const endDate = list.map(item => String(item.endDate || '').slice(0, 10)).filter(Boolean).sort().pop() || '';
    const region = uniqueJoinLabels(list.map(item => item.region)).join(' + ');
    const fileNames = uniqueJoinLabels(list.flatMap(item => [
      ...(Array.isArray(item.fileNames) ? item.fileNames : []),
      item.fileName
    ]));
    const keep = list[0];
    const extraIds = list.slice(1).map(item => String(item.id || '').trim()).filter(id => id && id !== keep.id);
    const mergedTag = normalizePartTag(
      uniqueJoinLabels(list.map(item => recordPartTag(item))).join(' + ') || '합침'
    );
    const toSave = {
      ...keep,
      platform,
      channel,
      region,
      fileName: fileNames.join(' + '),
      fileNames,
      sourceParts: parts,
      partSlot: 0,
      partTag: mergedTag,
      startDate,
      endDate,
      settlementWeekLabel: startDate && endDate ? `${startDate} ~ ${endDate}` : String(keep.settlementWeekLabel || ''),
      riders,
      matchedNamesLabel: buildMatchedNamesLabel(riders.filter(item => item.matched || item.matchedRiderId)),
      summary: {
        ...buildWeeklySummary(
          riders.filter(item => item.matched || item.matchedRiderId),
          riders.filter(item => !item.matched && !item.matchedRiderId)
        ),
        channel,
        partSlot: 0,
        partTag: mergedTag
      }
    };
    const saved = saveWeeklySettlement(toSave, { ...options, skipAutoMerge: true });
    extraIds.forEach(id => {
      BremStorage.weeklySettlements.remove?.(id, channel);
      relinkWeeklyUploadLogs(id, saved, channel);
    });
    collapseWeeklyUploadLogsForMerge(saved, extraIds, channel);
    return { ok: true, record: saved, mergedCount: list.length, mergeNote };
  }

  function collapseWeeklyUploadLogsForMerge(saved, extraIds, channel) {
    const logsApi = BremStorage.settlementUploadLogs;
    if (!logsApi?.getAll) return;
    const keepId = String(saved?.id || '').trim();
    const extra = new Set((extraIds || []).map(id => String(id || '').trim()).filter(Boolean));
    const related = (logsApi.getAll(channel) || []).filter(log => {
      const linked = String(log.linkedRecordId || '').trim();
      return linked === keepId || extra.has(linked);
    });
    if (!related.length) return;
    const primary = related[0];
    related.slice(1).forEach(log => {
      logsApi.remove?.(log.id, { rollback: false });
    });
    logsApi.update?.(primary.id, {
      linkedRecordId: keepId,
      region: saved.region,
      fileName: saved.fileName,
      startDate: saved.startDate,
      endDate: saved.endDate,
      matchedCount: Number(saved.summary?.matchedRiders || saved.riders?.length || 0),
      channel
    });
  }

  /** 이미 따로 저장된 같은 권역·주차 배민 정산서를 월말 분할처럼 한 건으로 합친다. */
  function consolidateOverlappingBaeminWeeklySettlements(channel) {
    const ch = channel === 'direct' ? 'direct' : 'bro';
    const list = BremStorage.weeklySettlements.getAll(ch) || [];
    const groups = new Map();
    list.forEach(item => {
      if (normalizePlatform(item.platform) !== 'baemin') return;
      const weekStart = baeminWeekStartKey(item.startDate || item.baseSettlementDate);
      const canon = canonicalBaeminTeamRegion(item.region);
      if (!weekStart || !canon) return;
      const key = `${canon}|${weekStart}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });
    let mergedGroups = 0;
    groups.forEach(items => {
      if (items.length < 2) return;
      saveWeeklySettlement({ ...items[0], channel: ch });
      mergedGroups += 1;
    });
    return mergedGroups;
  }

  function loadWeeklySettlements(filter = {}) {
    let list = BremStorage.weeklySettlements.getAll();
    if (filter.platform) {
      list = list.filter(item => normalizePlatform(item.platform) === normalizePlatform(filter.platform));
    }
    if (filter.region) list = list.filter(item => item.region === filter.region);
    return list;
  }

  function deleteWeeklySettlement(id) {
    return BremStorage.weeklySettlements.remove(id);
  }

  // 직계약 정산서 삭제: 정산서 + 업로드 로그 + 그 정산서에 붙인 프로모션/기타지급까지 한 번에.
  // 하나만 남으면 정산결과·최종입금에 삭제한 건이 계속 보이거나, 로그가 되살아난다.
  async function deleteDirectSettlementCascade(id, options = {}) {
    const targetId = String(id || '').trim();
    if (!targetId) return null;
    const record = BremStorage.weeklySettlements.getById(targetId);
    const channel = record?.channel === 'bro' ? 'bro' : 'direct';
    if (record) BremStorage.weeklySettlements.remove(targetId, channel);
    else BremStorage.weeklySettlements.remove(targetId);
    BremStorage.settlementUploadLogs.removeByLinkedRecordId(targetId);
    if (options.logId) BremStorage.settlementUploadLogs.remove(options.logId);
    BremStorage.directSettlementAdjustments?.clearSettlement?.('promotion', targetId);
    BremStorage.directSettlementAdjustments?.clearSettlement?.('other', targetId);

    let blockedMessage = '';
    const onBlocked = (event) => {
      blockedMessage = event?.detail?.message || '데이터 저장이 보호 정책에 의해 차단되었습니다.';
    };
    document.addEventListener('brem-storage-persist-blocked', onBlocked);
    try {
      await BremStorage.flushStorage?.();
    } finally {
      document.removeEventListener('brem-storage-persist-blocked', onBlocked);
    }
    if (blockedMessage) {
      throw new Error(blockedMessage);
    }
    // 캐시에 남아 있으면 삭제 실패로 본다. (보호 차단 후 서버 값이 되살아난 경우 포함)
    if (BremStorage.weeklySettlements.getById(targetId, channel)
      || BremStorage.weeklySettlements.getById(targetId)) {
      throw new Error('정산서 삭제가 반영되지 않았습니다. 잠시 후 다시 시도하세요.');
    }
    return record;
  }

  async function auditCoupangOutsideCallsForFiles(files, password, record) {
    const list = (Array.isArray(files) ? files : []).filter(Boolean);
    // 정산서마다 비밀번호가 다를 수 있어 파일별 비밀번호를 쓴다. 없으면 공통 비밀번호.
    const passwords = Array.isArray(password) ? password : [];
    const passwordFor = index => (passwords[index] != null && passwords[index] !== ''
      ? passwords[index]
      : (Array.isArray(password) ? '' : password));
    if (list.length <= 1) {
      return auditCoupangOutsideCalls(list[0], passwordFor(0), record);
    }
    const byKey = new Map();
    for (let i = 0; i < list.length; i += 1) {
      const file = list[i];
      const rows = await auditCoupangOutsideCalls(file, passwordFor(i), record);
      (rows || []).forEach(row => {
        const key = String(row?.key || row?.name || '').trim();
        if (!key) return;
        const prev = byKey.get(key);
        if (!prev) {
          byKey.set(key, { ...row });
          return;
        }
        prev.weekly = Math.round(Number(prev.weekly || 0) + Number(row.weekly || 0));
        prev.delta = prev.weekly - Number(prev.daily || 0);
      });
    }
    return [...byKey.values()].filter(row => Number(row.daily || 0) !== Number(row.weekly || 0));
  }

  async function auditCoupangOutsideCalls(file, password, record) {
    if (!file || !window.BremOutsideCall?.sumFromSheetRows || !record) return [];
    const outsideFileName = file?.name || record.fileName || '';
    if (window.BremOutsideCall.outsideCallTargetFile
      && !window.BremOutsideCall.outsideCallTargetFile(outsideFileName)) return [];
    let rows;
    try {
      rows = await readWeeklyRows(file, password, {
        sheetMatcher: name => {
          const text = String(name || '');
          return text.includes('오더별') && text.includes('상세');
        }
      });
    } catch (error) {
      console.warn('[BREM] 주정산 권외콜 시트를 읽지 못했습니다.', error?.message || error);
      return [];
    }
    const region = window.BremOutsideCall.parseDailyFileRegion?.(file?.name || record.fileName || '')
      || null;
    const keywords = region
      ? window.BremStorage?.outsideCallRegions?.get?.(region.city, region.region)
      : null;
    const summary = window.BremOutsideCall.sumFromSheetRowsAsync
      ? await window.BremOutsideCall.sumFromSheetRowsAsync(rows, {
        keywordMode: true,
        keywords,
        region
      })
      : window.BremOutsideCall.sumFromSheetRows(rows, {
        keywordMode: true,
        keywords
      });
    if (!summary?.byName || !summary.ready) return [];
    const start = String(record.startDate || '').slice(0, 10);
    const end = String(record.endDate || '').slice(0, 10);
    if (!start || !end) return [];
    // 직계약 화면은 일정산 전체를 안 올린다. 전체를 읽으면 타임아웃 나고,
    // 메모리에 없으면 일정산 권외가 전부 0으로 보여 불일치가 쏟아진다.
    // 그 주만 읽어 온다.
    try {
      if (BremStorage.ensureSettlementsSinceDate) {
        await BremStorage.ensureSettlementsSinceDate(start, { untilDate: end, force: true });
      } else {
        await BremStorage.ensureSectionLoaded?.('settlements');
      }
      await BremStorage.ensureSectionLoaded?.('drivers');
    } catch (error) {
      console.warn('[BREM] 권외콜 대조용 일정산을 읽지 못했습니다.', error?.message || error);
      return [];
    }
    const daily = sumCoupangOutsideByLoginKey(start, end);
    if (!daily) {
      console.warn('[BREM] 이 주 쿠팡 일정산이 없어 권외콜을 대조하지 않습니다.', start, end);
      return [];
    }
    const mismatches = [];
    summary.byName.forEach((weekly, key) => {
      const count = daily.byKey.get(key) || 0;
      if (count === weekly) return;
      mismatches.push({
        name: daily.names.get(key) || key,
        key,
        weekly,
        daily: count,
        delta: weekly - count
      });
    });
    mismatches.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.name.localeCompare(b.name, 'ko'));
    return mismatches;
  }

  // 기사·날짜당 마지막 일정산의 권외만 합친다. 성함칸(이름+전화뒤4, 쿠팡ID)으로 찾는다.
  function sumCoupangOutsideByLoginKey(start, end) {
    const latestByDriverDay = new Map();
    (BremStorage.settlements?.getAll?.() || []).forEach(item => {
      if (normalizePlatform(item.platform) !== 'coupang') return;
      const day = normalizePeriodDay(item.period);
      if (!day || day < start || day > end) return;
      const driverId = String(item.driverId || '').trim();
      if (!driverId) return;
      const applied = String(item.appliedAt || '');
      const slot = `${driverId}|${day}`;
      const prev = latestByDriverDay.get(slot);
      if (prev && applied < prev.applied) return;
      latestByDriverDay.set(slot, {
        driverId,
        applied,
        count: Math.max(0, Math.round(Number(item.outsideCallCount) || 0))
      });
    });
    if (!latestByDriverDay.size) return null;
    const totalByDriver = new Map();
    latestByDriverDay.forEach(slot => {
      totalByDriver.set(slot.driverId, (totalByDriver.get(slot.driverId) || 0) + slot.count);
    });
    const byKey = new Map();
    const names = new Map();
    totalByDriver.forEach((count, driverId) => {
      const driver = BremStorage.drivers?.getById?.(driverId);
      if (!driver) return;
      const keys = new Set();
      const namePhone = makeCoupangNamePhoneKey(driver);
      const erp = makeCoupangLoginKeyForDriver(driver);
      if (namePhone) keys.add(namePhone);
      if (erp) keys.add(erp);
      keys.forEach(key => {
        const prev = byKey.get(key);
        if (prev == null || count > prev) byKey.set(key, count);
        if (!names.has(key)) names.set(key, driver.name || key);
      });
    });
    if (!byKey.size) return null;
    return { byKey, names };
  }

  async function processWeeklyUpload(options) {
    const platform = normalizePlatform(options.platform);
    const files = Array.isArray(options.files) && options.files.length
      ? options.files.filter(Boolean)
      : (options.file ? [options.file] : []);
    if (!files.length) throw new Error('정산서 파일을 선택하세요.');

    const columnConfig = options.columnConfig || {};
    const channel = options.channel === 'direct' ? 'direct' : 'bro';

    // 배민 여러 파일: 파일별 추출 후 지역·주차로 묶고 배민ID별 금액 합산
    if (platform === 'baemin' && files.length > 1) {
      const parts = [];
      const baeminPasswords = Array.isArray(options.passwords) ? options.passwords : [];
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        const parsed = parseBaeminFileName(file.name);
        // 파일별 기간·지역은 파일명을 우선 (폼에 합친 기간이 들어와 반쪽 날짜가 덮이지 않게)
        const startDate = parsed.startDate || options.startDate || '';
        const endDate = parsed.endDate || options.endDate || '';
        const region = canonicalBaeminTeamRegion(parsed.teamName || options.region || '')
          || parsed.teamName || options.region || '';
        // 정산서마다 비밀번호가 다를 수 있어 파일별 비밀번호로 연다. 없으면 공통 비밀번호.
        const filePassword = baeminPasswords[i] != null && baeminPasswords[i] !== ''
          ? baeminPasswords[i]
          : options.password;
        const riders = await extractBaeminWeeklyRiders(file, filePassword, columnConfig);
        parts.push({
          fileName: file.name,
          startDate,
          endDate,
          region,
          sourceTeamName: parsed.teamName || '',
          weekStart: baeminWeekStartKey(startDate || parsed.startDate),
          riders
        });
      }
      const groups = new Map();
      parts.forEach(part => {
        const region = canonicalBaeminTeamRegion(part.region || options.region || '')
          || String(part.region || options.region || '').trim()
          || 'unknown';
        const weekStart = part.weekStart || baeminWeekStartKey(part.startDate) || '';
        const company = compactBaeminLabel(
          baeminCompanyLabelFromTeam(part.region) || baeminCompanyLabelFromFileName(part.fileName)
        ) || 'none';
        const key = `${company}|${slugify(region)}|${weekStart}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(part);
      });

      const records = [];
      for (const groupParts of groups.values()) {
        const region = groupParts.map(p => p.sourceTeamName || p.region).find(Boolean) || options.region || '';
        const startDate = groupParts.map(p => p.startDate).filter(Boolean).sort()[0] || options.startDate || '';
        const endDate = groupParts.map(p => p.endDate).filter(Boolean).sort().pop() || options.endDate || '';
        const extracted = mergeBaeminRidersFromParts(groupParts);
        const allMatched = matchSettlementRidersWithExistingData(extracted, platform, {
          startDate,
          endDate
        });
        const matchedRiders = allMatched.filter(item => item.matched);
        const unmatchedRiders = allMatched.filter(item => !item.matched);
        const sourceParts = groupParts.map(part => ({
          fileName: part.fileName,
          startDate: part.startDate,
          endDate: part.endDate,
          riders: matchSettlementRidersWithExistingData(part.riders, platform, { startDate, endDate })
        }));
        let record = buildWeeklySettlementRecord({
          platform,
          channel,
          region,
          fileName: groupParts.map(p => p.fileName).join(' + '),
          fileNames: groupParts.map(p => p.fileName),
          sourceParts,
          partSlot: options.partSlot,
          partTag: options.partTag,
          baseSettlementDate: startDate,
          startDate,
          endDate,
          paymentDate: options.paymentDate
            || window.BremSettlementHoliday?.paymentDateForRange?.({
              platform: 'baemin',
              startDate,
              endDate
            })
            || calculateCoupangSettlementDates(startDate, { platform: 'baemin', endDate }).paymentDate,
          // 합친 전체 기간을 우선 (폼에 한쪽 파일 기간만 남아 주차가 어긋나지 않게)
          settlementWeekLabel: (startDate && endDate ? `${startDate} ~ ${endDate}` : '')
            || options.settlementWeekLabel
            || '',
          matchedRiders,
          unmatchedRiders
        });
        record = {
          ...record,
          startDate,
          endDate,
          baseSettlementDate: startDate,
          settlementWeekLabel: startDate && endDate ? `${startDate} ~ ${endDate}` : record.settlementWeekLabel,
          sourceParts,
          fileNames: groupParts.map(p => p.fileName),
          previewUnmatched: unmatchedRiders
        };
        records.push(record);
      }
      if (records.length === 1) return records[0];
      return { ok: true, multi: true, records };
    }

    // 쿠팡 이글스·119: 파일 1·2를 올릴 때 성함칸이 같은 사람은 콜수·금액을 합친다.
    if (platform === 'coupang' && files.length > 1) {
      const dates = calculateCoupangSettlementDates(options.baseSettlementDate || options.startDate);
      const startDate = dates.startDate || options.startDate || '';
      const endDate = dates.endDate || options.endDate || '';
      const parts = [];
      const passwords = Array.isArray(options.passwords) ? options.passwords : [];
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        // 정산서마다 비밀번호가 다를 수 있어 파일별 비밀번호로 연다. 없으면 공통 비밀번호.
        const filePassword = passwords[i] != null && passwords[i] !== '' ? passwords[i] : options.password;
        const riders = await extractCoupangWeeklyRiders(file, filePassword, columnConfig);
        parts.push({
          fileName: file.name,
          label: coupangVendorLabel(file.name) || file.name,
          startDate,
          endDate,
          riders
        });
      }
      const merged = mergeRidersBySheetIdentity(parts, 'coupang');
      const allMatched = matchSettlementRidersWithExistingData(merged.riders, platform, {
        startDate,
        endDate
      });
      const matchedRiders = allMatched.filter(item => item.matched);
      const unmatchedRiders = allMatched.filter(item => !item.matched);
      const sourceParts = parts.map(part => ({
        fileName: part.fileName,
        startDate,
        endDate,
        riders: part.riders
      }));
      const record = buildWeeklySettlementRecord({
        platform,
        channel,
        region: options.region || '',
        fileName: files.map(file => file.name).join(' + '),
        fileNames: files.map(file => file.name),
        sourceParts,
        partSlot: options.partSlot,
        partTag: options.partTag,
        baseSettlementDate: options.baseSettlementDate || startDate,
        startDate,
        endDate,
        paymentDate: options.paymentDate,
        settlementWeekLabel: options.settlementWeekLabel,
        matchedRiders,
        unmatchedRiders
      });
      const outsideCallMismatches = await auditCoupangOutsideCallsForFiles(
        files,
        Array.isArray(options.passwords) && options.passwords.length ? options.passwords : options.password,
        record
      );
      return {
        ...record,
        sourceParts,
        fileNames: files.map(file => file.name),
        previewUnmatched: unmatchedRiders,
        outsideCallMismatches,
        mergeNote: merged.summary || ''
      };
    }

    const file = files[0];
    const parsedMeta = platform === 'baemin' ? parseBaeminFileName(file.name) : {};
    let startDate = options.startDate || parsedMeta.startDate || '';
    let endDate = options.endDate || parsedMeta.endDate || '';
    // 쿠팡: 저장 레코드와 동일하게 base~base+6 으로 일정산·콜수 period 를 잡는다.
    if (platform === 'coupang') {
      const dates = calculateCoupangSettlementDates(options.baseSettlementDate || startDate);
      if (dates.startDate) startDate = dates.startDate;
      if (dates.endDate) endDate = dates.endDate;
    }

    const extracted = platform === 'coupang'
      ? await extractCoupangWeeklyRiders(file, options.password, columnConfig)
      : await extractBaeminWeeklyRiders(file, options.password, columnConfig);

    const allMatched = matchSettlementRidersWithExistingData(extracted, platform, {
      startDate,
      endDate
    });
    const matchedRiders = allMatched.filter(item => item.matched);
    const unmatchedRiders = allMatched.filter(item => !item.matched);

    const record = buildWeeklySettlementRecord({
      platform,
      channel,
      region: options.region || parsedMeta.teamName || '',
      fileName: file.name,
      fileNames: [file.name],
      sourceParts: platform === 'baemin'
        ? [{ fileName: file.name, startDate, endDate, riders: allMatched }]
        : undefined,
      partSlot: options.partSlot,
      partTag: options.partTag,
      baseSettlementDate: options.baseSettlementDate || startDate,
      startDate,
      endDate,
      paymentDate: options.paymentDate,
      settlementWeekLabel: options.settlementWeekLabel,
      matchedRiders,
      unmatchedRiders
    });

    let outsideCallMismatches = [];
    if (platform === 'coupang') {
      outsideCallMismatches = await auditCoupangOutsideCalls(file, options.password, record);
    }
    return { ...record, previewUnmatched: unmatchedRiders, outsideCallMismatches };
  }

  async function clearDriverPeriodCallData(driverId, startDate, endDate, platform) {
    const id = String(driverId || '').trim();
    const p = normalizePlatform(platform);
    const start = String(startDate || '').slice(0, 10);
    const end = String(endDate || '').slice(0, 10);
    const days = new Set(listDaysInclusive(start, end));

    await BremStorage.ensureSectionLoaded?.('settlements');
    await BremStorage.ensureSectionLoaded?.('calls');

    const settlementIds = [...new Set(BremStorage.settlements.getAll()
      .filter(item => item.driverId === id
        && normalizePlatform(item.platform) === p
        && days.has(normalizePeriodDay(item.period)))
      .map(item => item.id))];

    const callIds = [...new Set(BremStorage.calls.getAll()
      .filter(item => item.driverId === id
        && normalizePlatform(item.platform) === p
        && days.has(String(item.date).slice(0, 10)))
      .map(item => item.id))];

    if (settlementIds.length) {
      await BremStorage.settlements.removeByIdsAsync(settlementIds);
    }
    if (callIds.length) {
      await BremStorage.calls.removeByIdsAsync(callIds);
    }
    await BremStorage.flushStorage?.();
  }

  async function applyWeeklySettlementCallCount({
    driverId,
    startDate,
    endDate,
    platform,
    weeklyOrderCount
  } = {}) {
    const id = String(driverId || '').trim();
    const p = normalizePlatform(platform);
    const start = String(startDate || '').slice(0, 10);
    const end = String(endDate || '').slice(0, 10);
    const target = Number(weeklyOrderCount || 0);

    if (!id) throw new Error('매칭된 기사가 없습니다.');
    if (!start || !end) throw new Error('정산 기간이 없습니다.');
    if (target < 0) throw new Error('주간정산서 콜수가 올바르지 않습니다.');

    const beforeAudit = buildDriverCallAudit(id, start, end, p, target);
    const current = Number(beforeAudit.systemCallCount || 0);
    if (target === current) {
      return {
        ok: true,
        applied: false,
        weeklyOrderCount: target,
        systemCallCount: current,
        updates: []
      };
    }

    await clearDriverPeriodCallData(id, start, end, p);

    const writeResult = BremStorage.calls.upsertDaily({
      driverId: id,
      date: end,
      count: target,
      platform: p,
      logEdit: true
    });
    await BremStorage.awaitPersist?.(writeResult);
    await BremStorage.flushStorage?.();

    const afterAudit = buildDriverCallAudit(id, start, end, p, target);
    return {
      ok: true,
      applied: true,
      weeklyOrderCount: target,
      systemCallCount: Number(afterAudit.systemCallCount || 0),
      updates: [{ date: end, count: target, source: 'call' }]
    };
  }

  return {
    BAEMIN_SHEET_KEYWORD,
    BAEMIN_SHEET_INDEX,
    calculateCoupangSettlementDates,
    listDaysInclusive,
    buildCallCountMismatchDetail,
    isCallCountIgnored,
    isCallCountMismatch,
    refreshRiderCallMatch,
    setRiderCallCountIgnored,
    resolveWeeklyComparePeriod,
    parseCoupangFileName,
    parseBaeminFileName,
    baeminWeekStartKey,
    mergeBaeminRiders,
    mergeBaeminRidersFromParts,
    mergeRidersBySheetIdentity,
    coupangVendorLabel,
    coupangVendorTags,
    coupangVendorOfRecord,
    listBaeminSourceParts,
    normalizePartSlot,
    normalizePartTag,
    partSlotLabel,
    recordPartSlot,
    recordPartTag,
    formatPartBadge,
    isSelectablePart,
    canonicalBaeminTeamRegion,
    stripBaeminCompanyPrefix,
    baeminCompanyLabelFromTeam,
    upsertBaeminWeeklyParts,
    normalizeCoupangName,
    normalizeBaeminName,
    normalizeBaeminUserId,
    baeminIdMatchKey,
    preferRegisteredBaeminId,
    canonicalizeBaeminRiderIds,
    normalizeName,
    findBaeminSettlementSheetName,
    findBaeminSettlementSheet,
    extractCoupangWeeklyRiders,
    extractBaeminWeeklyRiders,
    detectAmountColumnAnomaly,
    detectBaeminReuploadOverlap,
    detectAmbiguousDriverMatches,
    applySheetPayoutOverride,
    includeSheetPayoutRiders,
    riderPayoutSelectKey,
    buildDriversInPeriod,
    buildDriverCallStatsForPeriod,
    buildDriverCallAudit,
    applyWeeklySettlementCallCount,
    matchSettlementRidersWithExistingData,
    buildWeeklySummary,
    buildMatchedNamesLabel,
    buildWeeklySettlementRecord,
    refreshWeeklySettlementRiders,
    saveWeeklySettlement,
    mergeSelectedWeeklySettlements,
    consolidateOverlappingBaeminWeeklySettlements,
    loadWeeklySettlements,
    deleteWeeklySettlement,
    deleteDirectSettlementCascade,
    saveManualNameMapping,
    loadManualNameMappings,
    resolveBaeminDriver,
    resolveCoupangDriver,
    processWeeklyUpload
  };
})();

if (typeof window !== 'undefined') window.BremWeeklySettlement = BremWeeklySettlement;
