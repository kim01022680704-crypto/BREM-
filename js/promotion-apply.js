const BremPromotionApply = (function () {
  function normalizePlatform(platform) {
    return BremPlatforms.normalize(platform);
  }

  function getWeekStatsForDriver(driverId, startDate, endDate, platform) {
    const stats = BremWeeklySettlement.buildDriverCallStatsForPeriod(
      driverId,
      startDate,
      endDate,
      platform
    );
    return {
      callCount: stats.callCount,
      deliveryAmount: stats.deliveryAmount,
      deliveryDistanceM: Math.max(0, Math.round(Number(stats.deliveryDistanceM) || 0)),
      outsideCallCount: Math.max(0, Math.round(Number(stats.outsideCallCount) || 0)),
      byDay: stats.byDay,
      uploadDays: stats.uploadDays
    };
  }

  // 직계약: 프로모션 콜수·배달료는 주정산서(정산결과와 동일) 우선.
  // 일정산 합계만 쓰면 ERP 등록 전 주·누락 일정산 때문에 건당/구간 프로모션이 틀어진다.
  function resolveRiderWeekStats(rider, driverId, settlement, platform, options = {}) {
    const daily = getWeekStatsForDriver(
      driverId,
      settlement?.startDate,
      settlement?.endDate,
      platform
    );
    const channel = normalizeChannel(options.channel || settlement?.channel);
    if (channel !== 'direct' || !rider) return daily;

    const weeklyCalls = Math.round(Number(rider.weeklyOrderCount || 0));
    if (weeklyCalls <= 0) return daily;

    const sheetDelivery = Math.round(Number(rider.amounts?.deliveryFee || 0));
    return {
      callCount: weeklyCalls,
      deliveryAmount: sheetDelivery > 0 ? sheetDelivery : daily.deliveryAmount,
      deliveryDistanceM: daily.deliveryDistanceM,
      outsideCallCount: daily.outsideCallCount,
      byDay: daily.byDay,
      uploadDays: daily.uploadDays
    };
  }

  function makeCoupangLoginIdFromDriver(driver) {
    if (!driver) return '';
    const name = String(driver.name || '').replace(/\s+/g, '');
    const phone = String(driver.phone || '').replace(/[^0-9]/g, '').slice(-4);
    return phone ? `${name}${phone}` : name;
  }

  function makeCoupangDisplayName(driver, rider) {
    const fromDriver = makeCoupangLoginIdFromDriver(driver);
    if (fromDriver) return fromDriver;

    const name = String(rider?.driverName || rider?.riderName || '').replace(/\s+/g, '');
    const fromRider = String(rider?.coupangLoginKey || rider?.originalName || '').trim().replace(/\s+/g, '');
    return fromRider || name;
  }

  function makeBaeminDisplayName(driver, rider) {
    return getBaeminUserId(rider, driver) || '-';
  }

  function matchKeyBaemin(value) {
    if (typeof BremWeeklySettlement?.baeminIdMatchKey === 'function') {
      return BremWeeklySettlement.baeminIdMatchKey(value);
    }
    const v = String(value || '').trim().replace(/\s+/g, '');
    if (!v) return '';
    return /^\d+$/.test(v) ? (v.replace(/^0+/, '') || '0') : v.toLowerCase();
  }

  function collectBaeminLookupIds(rider, driver) {
    return [
      getBaeminUserId(rider, driver),
      rider?.baeminUserId,
      rider?.baeminId,
      rider?.riderId,
      rider?.userId,
      driver?.baeminId,
      driver?.baeminUserId
    ];
  }

  function lookupSlaOutComplete(slaOutMap, ids) {
    if (!slaOutMap || typeof slaOutMap !== 'object') return 0;
    const seen = new Set();
    for (const raw of (Array.isArray(ids) ? ids : [ids])) {
      const text = String(raw || '').trim();
      const keys = [matchKeyBaemin(text), text.toLowerCase()].filter(Boolean);
      for (const key of keys) {
        if (seen.has(key)) continue;
        seen.add(key);
        if (slaOutMap[key] == null) continue;
        const n = Number(slaOutMap[key] || 0);
        if (Number.isFinite(n) && n > 0) return Math.max(0, Math.round(n));
      }
    }
    return 0;
  }

  function ruleUsesSlaApply(rule) {
    if (!rule || rule.slaApply !== true) return false;
    const p = normalizePlatform(rule.platform);
    return p === 'baemin' || p === 'combined';
  }

  function calculationNeedsSlaOutMap(platform, selectedRuleIds, assignmentMode) {
    const p = normalizePlatform(platform);
    if (p === 'coupang') return false;
    const list = BremStorage.getUserPromotionRules?.() || BremStorage.promotionRules.getAll?.() || [];
    if (assignmentMode === 'selected_rules' && Array.isArray(selectedRuleIds) && selectedRuleIds.length) {
      return selectedRuleIds.some(id => (
        ruleUsesSlaApply(list.find(rule => rule.id === id) || BremStorage.promotionRules.getById?.(id))
      ));
    }
    return list.some(rule => {
      if (!ruleUsesSlaApply(rule)) return false;
      const rulePlatform = normalizePlatform(rule.platform);
      return p === 'combined' || rulePlatform === p || rulePlatform === 'combined';
    });
  }

  function settlementNeedsSlaOutMap(settlement, platform, selectedRuleIds, assignmentMode) {
    const p = normalizePlatform(platform);
    if (p === 'coupang' || !settlement) return false;
    if (assignmentMode === 'selected_rules') {
      return calculationNeedsSlaOutMap(p, selectedRuleIds, assignmentMode);
    }
    return (settlement.riders || []).some(rider => {
      const driver = resolveDriverForWeeklyRider(rider, p);
      if (!driver) return false;
      return ruleUsesSlaApply(pickPromotionRule(driver, p, [], { assignmentMode: 'per_driver' }));
    });
  }

  function combinedSettlementsNeedSlaOutMap(coupangSettlement, baeminSettlement, selectedRuleIds, assignmentMode) {
    if (assignmentMode === 'selected_rules') {
      return calculationNeedsSlaOutMap('combined', selectedRuleIds, assignmentMode);
    }
    if (!coupangSettlement || !baeminSettlement) return false;
    return buildDriverAssignments(coupangSettlement, baeminSettlement).some(item => {
      const driver = BremStorage.drivers.getById(item.driverId);
      if (!driver) return false;
      const plan = resolveCombinedTabDriverPlan(driver, item, 'per_driver', []);
      if (plan.kind === 'baemin' || plan.kind === 'combined') return ruleUsesSlaApply(plan.rule);
      if (plan.kind === 'split') return ruleUsesSlaApply(plan.baeminRule);
      return false;
    });
  }

  function summarizeSlaApply(results = []) {
    const rows = Array.isArray(results) ? results : [];
    const withRule = rows.filter(row => row.ruleId || row.ruleName);
    const slaRows = rows.filter(row => row.slaApply === true);
    return {
      slaApply: slaRows.length > 0,
      slaApplyAll: withRule.length > 0 && slaRows.length === withRule.length,
      slaApplyCount: slaRows.length,
      slaOtherCount: Math.max(0, withRule.length - slaRows.length),
      slaMissions: [...new Set(slaRows.map(row => row.ruleName).filter(Boolean))],
      slaOtherMissions: [...new Set(withRule.filter(row => row.slaApply !== true).map(row => row.ruleName).filter(Boolean))]
    };
  }

  function applySlaToBaeminCallCount(callCount, slaOutComplete, slaApply) {
    const before = Math.max(0, Number(callCount || 0) || 0);
    const slaOut = slaApply ? Math.max(0, Number(slaOutComplete || 0) || 0) : 0;
    return {
      callCount: slaApply ? Math.max(0, before - slaOut) : before,
      slaOutComplete: slaOut,
      callCountBeforeSla: before
    };
  }

  async function loadBaeminSlaOutMap(weekStart) {
    const fromDate = applyWeekWednesday(weekStart);
    const toDate = weekEndKey(fromDate);
    if (!fromDate || !toDate) return null;
    const token = await BremStorage.resolveAdminAccessToken?.();
    if (!token) return null;
    try {
      const qs = new URLSearchParams({ fromDate, toDate });
      const response = await fetch(`/api/admin/baemin-delivery/sla-out-range?${qs}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Authorization: `Bearer ${token}` }
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.ok === false) return null;
      return payload.byRider && typeof payload.byRider === 'object' ? payload.byRider : {};
    } catch (_error) {
      return null;
    }
  }

  // 엑셀 ID(104…)로 기사 등록 ID(010…)를 찾아낸다.
  function findDriverByBaeminIdLoose(baeminId) {
    const key = matchKeyBaemin(baeminId);
    if (!key) return null;
    const list = BremStorage?.drivers?.getAll?.() || [];
    return list.find(driver => matchKeyBaemin(driver.baeminId) === key) || null;
  }

  // 엑셀에서 0 이 빠진 ID 보다 기사 등록 배민 ID(010…)를 항상 우선한다.
  function getBaeminUserId(rider, driver) {
    const excel = String(rider?.baeminUserId || rider?.baeminId || '').trim();
    let resolved = driver;
    if (!String(resolved?.baeminId || '').trim()) {
      resolved = findDriverByBaeminIdLoose(excel)
        || (rider?.matchedRiderId ? BremStorage.drivers.getById(rider.matchedRiderId) : null);
    }
    if (typeof BremWeeklySettlement?.preferRegisteredBaeminId === 'function') {
      return BremWeeklySettlement.preferRegisteredBaeminId(excel, resolved) || excel || '';
    }
    const registered = String(resolved?.baeminId || '').trim();
    if (registered && excel && matchKeyBaemin(registered) === matchKeyBaemin(excel)) {
      return registered;
    }
    return registered || excel || '';
  }

  function resolveDriverForWeeklyRider(rider, platform) {
    if (normalizePlatform(platform) === 'baemin') {
      return BremWeeklySettlement.resolveBaeminDriver(rider)
        || findDriverByBaeminIdLoose(rider?.baeminUserId);
    }
    const exact = window.BremWeeklySettlement?.resolveCoupangDriver?.(rider) || null;
    if (exact?.id) return exact;
    const storedId = String(rider?.matchedRiderId || '').trim();
    const stored = storedId ? BremStorage.drivers.getById(storedId) || null : null;
    if (!stored) return null;
    const sheetKey = String(rider?.coupangLoginKey || rider?.originalName || '').replace(/\s+/g, '');
    const erpKey = String(
      window.BremDriverUtils?.getErpCoupangId?.(stored)
      || stored.coupangId
      || stored.coupangLoginId
      || ''
    ).replace(/\s+/g, '');
    return sheetKey && erpKey && sheetKey === erpKey ? stored : null;
  }

  function enrichCoupangRider(rider, driver) {
    if (!driver) return rider;
    return {
      ...rider,
      matched: true,
      matchedRiderId: driver.id,
      driverName: driver.name || rider.driverName || rider.riderName,
      coupangLoginKey: rider.coupangLoginKey
        || (window.BremDriverUtils?.getErpCoupangId?.(driver) || ''),
      baeminUserId: getBaeminUserId(rider, driver)
    };
  }

  function enrichBaeminRider(rider, driver) {
    if (!driver) return rider;
    return {
      ...rider,
      matchedRiderId: driver.id,
      driverName: driver.name,
      baeminUserId: getBaeminUserId(rider, driver)
    };
  }

  function formatDriverDisplayName(platform, driver, rider) {
    if (normalizePlatform(platform) === 'coupang') {
      return makeCoupangDisplayName(driver, rider);
    }
    if (normalizePlatform(platform) === 'baemin') {
      return makeBaeminDisplayName(driver, rider);
    }
    return driver?.name || rider?.driverName || rider?.riderName || '';
  }

  function getResultRowBaeminRiderId(row) {
    const driver = (row?.matchedRiderId ? BremStorage.drivers.getById(row.matchedRiderId) : null)
      || findDriverByBaeminIdLoose(row?.baeminUserId);
    return getBaeminUserId(row, driver) || '-';
  }

  function getResultRowMatchedDriverName(row) {
    const driver = row?.matchedRiderId ? BremStorage.drivers.getById(row.matchedRiderId) : null;
    return String(driver?.name || row?.driverName || '').trim();
  }

  function getResultRowDisplayName(row, platform) {
    const driver = row?.matchedRiderId ? BremStorage.drivers.getById(row.matchedRiderId) : null;
    let displayPlatform = normalizePlatform(platform);
    if (displayPlatform === 'combined') {
      const applied = normalizePlatform(row.appliedPlatform || 'coupang');
      displayPlatform = applied === 'combined'
        ? (row.baeminUserId || driver?.baeminId ? 'baemin' : 'coupang')
        : applied;
    }
    if (displayPlatform === 'coupang') {
      return makeCoupangDisplayName(driver, row);
    }
    if (displayPlatform === 'baemin') {
      return makeBaeminDisplayName(driver, row);
    }
    return row?.displayName || row?.driverName || row?.riderName || '';
  }

  function getResultRowErpName(row) {
    return getResultRowMatchedDriverName(row)
      || String(row?.driverName || row?.riderName || '').trim()
      || '-';
  }

  function getResultRowCoupangId(row) {
    const driver = row?.matchedRiderId ? BremStorage.drivers.getById(row.matchedRiderId) : null;
    return makeCoupangLoginIdFromDriver(driver)
      || String(row?.coupangLoginKey || '').trim()
      || '-';
  }

  function getResultRowBaeminId(row) {
    return getResultRowBaeminRiderId(row) || '-';
  }

  function describePerDriverMissionFailure(driver, platform, assignment = null) {
    const catalog = window.BremMissionPromotionCatalog;
    const issues = catalog?.describeInvalidMissionFields?.(driver) || [];
    if (issues.length) {
      return `미션 배정 오류 — ${issues.join(' · ')}. 미션 관리에서 다시 저장하세요.`;
    }

    const assigned = catalog?.getDriverAssignment?.(driver, { strict: true }) || {};
    const p = normalizePlatform(platform);

    if (p === 'combined' && assignment) {
      const hasCoupang = Boolean(assignment.coupangRider);
      const hasBaemin = Boolean(assignment.baeminRider);
      if (assigned.baemin && !assigned.coupang && hasCoupang && !hasBaemin) {
        const rule = BremStorage.promotionRules.getById(assigned.baemin);
        return rule
          ? `쿠팡 미션 없음 (배민「${rule.name}」만 배정 · 쿠팡 정산/쿠팡 미션 필요)`
          : '쿠팡 미션 없음 (배민 미션만 배정됨)';
      }
      if (assigned.coupang && !assigned.baemin && hasBaemin && !hasCoupang) {
        const rule = BremStorage.promotionRules.getById(assigned.coupang);
        return rule
          ? `배민 미션 없음 (쿠팡「${rule.name}」만 배정 · 배민 정산/배민 미션 필요)`
          : '배민 미션 없음 (쿠팡 미션만 배정됨)';
      }
      if (assigned.coupang && !assigned.baemin && hasBaemin && hasCoupang) {
        const rule = BremStorage.promotionRules.getById(assigned.coupang);
        return rule
          ? `배민 미션 없음 (쿠팡「${rule.name}」만 배정 · 배민 칸 미션 추가 또는 쿠팡 정산만 적용)`
          : '배민 미션 없음 (쿠팡 미션만 배정됨)';
      }
      if (assigned.baemin && !assigned.coupang && hasBaemin && hasCoupang) {
        const rule = BremStorage.promotionRules.getById(assigned.baemin);
        return rule
          ? `쿠팡 미션 없음 (배민「${rule.name}」만 배정 · 쿠팡 칸 미션 추가 또는 배민 정산만 적용)`
          : '쿠팡 미션 없음 (배민 미션만 배정됨)';
      }
    }

    if (p === 'baemin' && !assigned.baemin && assigned.coupang) {
      const rule = BremStorage.promotionRules.getById(assigned.coupang);
      return rule
        ? `배민 미션 없음 (쿠팡「${rule.name}」만 배정됨 · 미션관리에서 배민 미션 추가)`
        : '배민 미션 없음 (쿠팡 미션만 배정됨)';
    }
    if (p === 'coupang' && !assigned.coupang && assigned.baemin) {
      const rule = BremStorage.promotionRules.getById(assigned.baemin);
      return rule
        ? `쿠팡 미션 없음 (배민「${rule.name}」만 배정됨 · 미션관리에서 쿠팡 미션 추가)`
        : '쿠팡 미션 없음 (배민 미션만 배정됨)';
    }

    const slot = p === 'combined' ? 'combined' : p;
    if (assigned[slot]) {
      return '배정된 미션이 비활성화되었거나 플랫폼이 맞지 않습니다';
    }
    return p === 'combined'
      ? '미션 미배정 (미션 관리에서 합산·쿠팡·배민 미션 배정)'
      : '미션 미배정 (미션 관리에서 기사별 배정)';
  }

  function pickPromotionRule(driver, platform, selectedPromotionRuleIds = [], options = {}) {
    const p = normalizePlatform(platform);
    const selected = (selectedPromotionRuleIds || []).filter(Boolean);
    const assignmentMode = options.assignmentMode === 'per_driver' ? 'per_driver' : 'selected_rules';

    if (p === 'combined') {
      if (assignmentMode === 'per_driver') {
        const catalog = window.BremMissionPromotionCatalog;
        if (catalog?.getDriverAssignment) {
          const assigned = catalog.getDriverAssignment(driver, { strict: true });
          if (assigned.combined) {
            const rule = BremStorage.promotionRules.getById(assigned.combined);
            if (rule && rule.enabled !== false && normalizePlatform(rule.platform) === 'combined') return rule;
          }
        }
        const driverRuleId = String(
          driver?.selectedMissionIdCombined
          || driver?.promotionRuleIdCombined
          || driver?.promotionSelectorCombined
          || ''
        ).trim();
        if (driverRuleId) {
          const assigned = BremStorage.promotionRules.getById(driverRuleId);
          if (assigned && assigned.enabled !== false && normalizePlatform(assigned.platform) === 'combined') {
            return assigned;
          }
        }
        return null;
      }
      const combinedIds = selected.filter(id => {
        const rule = BremStorage.promotionRules.getById(id);
        return rule && normalizePlatform(rule.platform) === 'combined';
      });
      if (combinedIds.length === 1) return BremStorage.promotionRules.getById(combinedIds[0]);
      if (combinedIds.length) return BremStorage.promotionRules.getById(combinedIds[0]);
      return null;
    }

    if (assignmentMode === 'selected_rules') {
      const forPlatform = selected.filter(id => {
        const rule = BremStorage.promotionRules.getById(id);
        return rule && normalizePlatform(rule.platform) === p;
      });
      if (forPlatform.length === 1) return BremStorage.promotionRules.getById(forPlatform[0]);
      if (forPlatform.length) return BremStorage.promotionRules.getById(forPlatform[0]);
      return null;
    }

    const driverRuleId = (() => {
      const catalog = window.BremMissionPromotionCatalog;
      if (catalog?.getDriverAssignment) {
        const assigned = catalog.getDriverAssignment(driver, { strict: true });
        if (p === 'baemin') return assigned.baemin;
        if (p === 'coupang') return assigned.coupang;
        return assigned.combined;
      }
      return '';
    })();

    if (!driverRuleId) return null;

    const assigned = BremStorage.promotionRules.getById(driverRuleId);
    if (!assigned || assigned.enabled === false) return null;
    if (normalizePlatform(assigned.platform) !== p) return null;
    return assigned;
  }

  function getEnabledPromotionRule(ruleId, expectedPlatform) {
    const id = String(ruleId || '').trim();
    if (!id) return null;
    const rule = BremStorage.promotionRules.getById(id);
    if (!rule || rule.enabled === false) return null;
    if (normalizePlatform(rule.platform) !== normalizePlatform(expectedPlatform)) return null;
    return rule;
  }

  /** 합산 탭 · 기사별 미션: 합산 우선, 없으면 쿠팡/배민 개별(또는 둘 다) */
  function resolveCombinedTabDriverPlan(driver, assignment, assignmentMode, selectedRuleIds = []) {
    if (assignmentMode === 'selected_rules') {
      const rule = pickPromotionRule(driver, 'combined', selectedRuleIds, { assignmentMode: 'selected_rules' });
      return rule ? { kind: 'combined', rule } : { kind: 'none' };
    }

    const assigned = window.BremMissionPromotionCatalog?.getDriverAssignment?.(driver, { strict: true }) || {};
    const combinedRule = getEnabledPromotionRule(assigned.combined, 'combined');
    if (combinedRule) return { kind: 'combined', rule: combinedRule };

    const hasCoupang = Boolean(assignment?.coupangRider);
    const hasBaemin = Boolean(assignment?.baeminRider);
    const coupangRule = hasCoupang ? getEnabledPromotionRule(assigned.coupang, 'coupang') : null;
    const baeminRule = hasBaemin ? getEnabledPromotionRule(assigned.baemin, 'baemin') : null;

    if (coupangRule && baeminRule) return { kind: 'split', coupangRule, baeminRule };
    if (coupangRule) return { kind: 'coupang', rule: coupangRule };
    if (baeminRule) return { kind: 'baemin', rule: baeminRule };
    return { kind: 'none' };
  }

  function isUnpaidConditionReason(reason) {
    const text = String(reason || '').trim();
    if (!text) return false;
    if (/미등록/.test(text)) return false;
    if (/미션 미배정|미션 없음|미션 배정 오류|배달처리비|미매칭|기사 데이터 없음/.test(text)) return false;
    return (
      /거절율.+(초과|미만)/.test(text)
      || /수락률.+(미만|초과)/.test(text)
      || /총 콜수 .+미만/.test(text)
      || /주\d+일 조건 미달/.test(text)
      || /하루 .+미달/.test(text)
      || /달성일 부족/.test(text)
      || /지급 시작 콜수 미달/.test(text)
      || /단가보장 대상 아님/.test(text)
      || /실제 배달수행금액이 보장금액 이상/.test(text)
      || /건당 지급 0원/.test(text)
      || /프로모션 불일치/.test(text)
      || /미지급 조건으로 인해 미적용/.test(text)
      || /프로모션 미선택/.test(text)
    );
  }

  function normalizeSettlementRegionAlias(value) {
    let raw = String(value || '').replace(/\s+/g, '').replace(/[_-]/g, '');
    if (!raw) return '';
    raw = raw.replace(/^울산/, '');
    const split = raw.match(/^([가-힣]+?)([A-Za-z])$/);
    let base = raw;
    let suffix = '';
    if (split) {
      base = split[1];
      suffix = split[2].toUpperCase();
    }
    const shorts = { 중: '중구', 남: '남구', 동: '동구', 북: '북구' };
    if (shorts[base]) base = shorts[base];
    return suffix ? `${base}${suffix}` : base;
  }

  function scoreRegionAliasMatch(hint, label) {
    const a = normalizeSettlementRegionAlias(hint);
    const b = normalizeSettlementRegionAlias(label);
    if (!a || !b) return 0;
    if (a === b) return 100;
    const aBase = a.replace(/[A-Z]$/, '');
    const bBase = b.replace(/[A-Z]$/, '');
    if (a === bBase || b === aBase) return 60;
    if (aBase && aBase === bBase) return 40;
    if (a.includes(b) || b.includes(a)) return 20;
    return 0;
  }

  function assignmentDiffersFromRegionDefault(assigned = {}, defaults = {}) {
    const expected = {
      baemin: String(defaults.baemin || '').trim(),
      coupang: String(defaults.coupang || '').trim(),
      combined: String(defaults.combined || '').trim()
    };
    const current = {
      baemin: String(assigned.baemin || '').trim(),
      coupang: String(assigned.coupang || '').trim(),
      combined: String(assigned.combined || '').trim()
    };
    if (!expected.baemin && !expected.coupang && !expected.combined) return [];

    // 합산 기본이 있어도, 배민·쿠팡으로 다니는 다수에게 합산을 씌우지 않는다.
    if (current.combined) {
      if (expected.combined) {
        return current.combined === expected.combined
          ? []
          : [{ slot: 'combined', currentId: current.combined, expectedId: expected.combined }];
      }
      const diffs = [];
      if (expected.baemin) diffs.push({ slot: 'baemin', currentId: current.combined, expectedId: expected.baemin });
      if (expected.coupang) diffs.push({ slot: 'coupang', currentId: current.combined, expectedId: expected.coupang });
      return diffs;
    }

    const diffs = [];
    if (expected.baemin && current.baemin !== expected.baemin) {
      diffs.push({ slot: 'baemin', currentId: current.baemin, expectedId: expected.baemin });
    }
    if (expected.coupang && current.coupang !== expected.coupang) {
      diffs.push({ slot: 'coupang', currentId: current.coupang, expectedId: expected.coupang });
    }
    if (!current.baemin && !current.coupang && expected.combined && !expected.baemin && !expected.coupang) {
      diffs.push({ slot: 'combined', currentId: '', expectedId: expected.combined });
    }
    return diffs;
  }

  function pickBestRegion(list, hint) {
    const raw = String(hint || '').trim();
    if (!raw) return null;
    const rows = Array.isArray(list) ? list : [];
    const exact = rows.find(region =>
      region.key === raw
      || region.label === raw
      || region.partnerId === raw
      || region.vendorId === raw
      || region.vendorName === raw
    );
    if (exact) return exact;
    const scored = rows
      .map(region => ({
        region,
        score: Math.max(
          scoreRegionAliasMatch(raw, region.label),
          scoreRegionAliasMatch(raw, region.vendorName)
        )
      }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score || String(b.region.label || '').length - String(a.region.label || '').length);
    return scored[0]?.region || null;
  }

  function pickMajorityId(counts = new Map()) {
    let best = '';
    let bestCount = 0;
    counts.forEach((count, id) => {
      if (count > bestCount) {
        best = id;
        bestCount = count;
      }
    });
    return counts.size > 1 ? best : '';
  }

  function majorityRuleIdBySlot(rows = [], platformHint = '') {
    const counts = { baemin: new Map(), coupang: new Map(), combined: new Map() };
    rows.forEach(row => {
      const id = String(row?.ruleId || '').trim();
      if (!id) return;
      const rawApplied = String(row.appliedPlatform || '').trim();
      const rawRulePlatform = String(BremStorage.promotionRules?.getById?.(id)?.platform || '').trim();
      const fromRow = rawApplied ? normalizePlatform(rawApplied) : '';
      const fromRule = rawRulePlatform ? normalizePlatform(rawRulePlatform) : '';
      const slot = fromRow || fromRule || normalizePlatform(platformHint);
      const map = counts[slot] || counts.baemin;
      map.set(id, (map.get(id) || 0) + 1);
    });
    return {
      baemin: pickMajorityId(counts.baemin),
      coupang: pickMajorityId(counts.coupang),
      combined: pickMajorityId(counts.combined)
    };
  }

  function collectRegionMissionMismatches(result, context = {}) {
    if (!result || result.assignmentMode === 'selected_rules') return [];
    const rows = Array.isArray(result.results) ? result.results : [];
    const setupIds = new Set((context.setupDriverIds || []).map(id => String(id || '').trim()).filter(Boolean));
    const regions = context.regions || { baemin: [], coupang: [] };
    const getDriver = context.getDriver || (id => BremStorage.drivers.getById?.(id) || null);
    const getAssignment = context.getAssignment || (() => ({ baemin: '', coupang: '', combined: '' }));
    const readDefaults = context.readDefaults || (() => ({ baemin: '', coupang: '', combined: '' }));
    const missionName = context.missionName || (id => String(id || ''));
    const isLocked = context.isAssignmentLocked || (driver => Boolean(driver?.missionAssignmentLocked));
    const lockedIds = new Set();
    rows.forEach(row => {
      const id = String(row?.matchedRiderId || '').trim();
      if (!id) return;
      const driver = getDriver(id);
      if (driver && isLocked(driver)) lockedIds.add(id);
    });
    const majorityBySlot = majorityRuleIdBySlot(
      rows.filter(row => !lockedIds.has(String(row?.matchedRiderId || ''))),
      result.platform
    );
    const seen = new Set();
    const items = [];

    const settlementHint = (platform) => {
      const raw = String(result?.region || '').trim();
      if (!raw) return '';
      if (normalizePlatform(result?.platform) === 'combined') {
        const parts = raw.split('/').map(part => part.trim()).filter(Boolean);
        return platform === 'coupang' ? (parts[0] || '') : (parts[1] || parts[0] || '');
      }
      return raw;
    };

    rows.forEach((row, index) => {
      const driverId = String(row?.matchedRiderId || '').trim();
      if (!driverId || setupIds.has(driverId) || seen.has(driverId) || lockedIds.has(driverId)) return;
      const driver = getDriver(driverId);
      if (!driver || isLocked(driver)) return;
      const assigned = { ...(getAssignment(driver) || {}) };
      const rowPlatform = normalizePlatform(row.appliedPlatform || result.platform);
      if (row.ruleId) {
        if (rowPlatform === 'baemin') assigned.baemin = row.ruleId;
        else if (rowPlatform === 'coupang') assigned.coupang = row.ruleId;
        else assigned.combined = row.ruleId;
      }
      if (!assigned.baemin && !assigned.coupang && !assigned.combined) return;

      const sides = rowPlatform === 'combined'
        ? ['baemin', 'coupang']
        : [rowPlatform === 'coupang' ? 'coupang' : 'baemin'];
      const reasons = [];
      const expected = { baemin: '', coupang: '', combined: '' };

      sides.forEach(side => {
        const hint = settlementHint(side);
        const region = pickBestRegion(regions[side] || [], hint);
        const defaults = region ? (readDefaults(side, region) || {}) : {};
        const hasSavedDefault = Boolean(defaults.baemin || defaults.coupang || defaults.combined);
        const compare = { baemin: '', coupang: '', combined: '' };
        if (hasSavedDefault) Object.assign(compare, defaults);
        else {
          if (majorityBySlot[side]) compare[side] = majorityBySlot[side];
          if (assigned.combined && majorityBySlot.combined) compare.combined = majorityBySlot.combined;
          if (!compare.baemin && !compare.coupang && !compare.combined) return;
        }
        assignmentDiffersFromRegionDefault(assigned, compare).forEach(diff => {
          if (side !== 'combined' && diff.slot !== 'combined' && diff.slot !== side) return;
          const currentName = missionName(diff.currentId) || row.ruleName || '다른 미션';
          const expectedName = missionName(diff.expectedId) || '기본미션';
          const where = region?.label || hint || '이 정산';
          reasons.push(hasSavedDefault
            ? `${where} 기본과 다름 · 현재 「${currentName}」 · 기본 「${expectedName}」`
            : `${where} 다수 미션과 다름 · 현재 「${currentName}」 · 이 정산 기본 「${expectedName}」`);
          if (diff.slot === 'combined') {
            expected.combined = diff.expectedId;
          } else {
            expected[diff.slot] = diff.expectedId;
            if (compare.baemin) expected.baemin = compare.baemin;
            if (compare.coupang) expected.coupang = compare.coupang;
          }
        });
      });

      const majorityForRow = majorityBySlot[rowPlatform] || '';
      if (!reasons.length && row.ruleId && majorityForRow && row.ruleId !== majorityForRow) {
        reasons.push(`이 정산 기본과 다름 · 현재 「${row.ruleName || missionName(row.ruleId)}」 · 기본 「${missionName(majorityForRow)}」`);
        if (rowPlatform === 'baemin') expected.baemin = majorityForRow;
        else if (rowPlatform === 'coupang') expected.coupang = majorityForRow;
        else expected.combined = majorityForRow;
      }

      if (!reasons.length) return;
      seen.add(driverId);
      items.push({
        key: `${driverId}|region-mission|${rowPlatform}|${index}`,
        row,
        driver,
        driverId,
        platform: rowPlatform,
        reasons: [...new Set(reasons)],
        category: 'region_mission',
        canEdit: true,
        reviewOnly: true,
        expectedMissions: expected
      });
    });

    return items;
  }

  function classifySetupGapCategory(reasons = []) {
    const text = (reasons || []).map(item => String(item || '')).join(' ');
    if (/미매칭|기사 데이터 없음/.test(text)) return 'match';
    if (/배달처리비/.test(text)) return 'delivery_fee';
    if (/미등록/.test(text)) return 'rate';
    if (/미션 미배정|미션 없음|미션 배정 오류|비활성화|선택한 프로모션|건당 지급 설정 없음/.test(text)) return 'mission';
    if (/지역 미배정/.test(text)) return 'region';
    return 'other';
  }

  function isDriverMissionLocked(driver) {
    if (!driver) return false;
    if (typeof window !== 'undefined' && window.BremMissionPromotionCatalog?.isAssignmentLocked?.(driver)) {
      return true;
    }
    return Boolean(driver.missionAssignmentLocked || driver.raw_data?.missionAssignmentLocked);
  }

  function collectPromotionSetupGaps(result, context = {}) {
    const rows = Array.isArray(result?.results) ? result.results : [];
    const platform = normalizePlatform(result?.platform);
    const seen = new Set();
    const gaps = [];
    const isLocked = context.isAssignmentLocked || isDriverMissionLocked;

    rows.forEach((row, index) => {
      if (Number(row?.totalPromotionAmount || 0) > 0) return;
      const rawReasons = (row?.failureReasons || []).map(item => String(item || '').trim()).filter(Boolean);
      const setupReasons = rawReasons.filter(reason => !isUnpaidConditionReason(reason));
      const hasRule = Boolean(row?.ruleName || row?.ruleId);
      if (!setupReasons.length && hasRule) return;
      if (!setupReasons.length && !hasRule) {
        setupReasons.push(platform === 'combined'
          ? '미션 미배정 (미션 관리에서 합산·쿠팡·배민 미션 배정)'
          : '미션 미배정 (미션 관리에서 기사별 배정)');
      }

      const driverId = String(row?.matchedRiderId || '').trim();
      const driver = driverId ? BremStorage.drivers.getById?.(driverId) || null : null;
      if (driver && isLocked(driver)) return;
      const rowPlatform = normalizePlatform(row?.appliedPlatform || platform);
      if (driver) {
        const needBaemin = rowPlatform === 'baemin' || rowPlatform === 'combined';
        const needCoupang = rowPlatform === 'coupang' || rowPlatform === 'combined';
        if (needBaemin && !String(driver.regionBaemin || driver.raw_data?.regionBaemin || '').trim()) {
          setupReasons.push('배민 지역 미배정');
        }
        if (needCoupang && !String(driver.regionCoupang || driver.raw_data?.regionCoupang || '').trim()) {
          setupReasons.push('쿠팡 지역 미배정');
        }
      }

      const uniqueReasons = [...new Set(setupReasons)];
      if (!uniqueReasons.length) return;
      const rateOnly = uniqueReasons.every(reason => /미등록/.test(reason) && !/미션|지역|배달처리비|미매칭|기사 데이터/.test(reason));
      if (rateOnly) return;

      const key = [
        driverId || row?.baeminUserId || row?.coupangLoginKey || row?.displayName || row?.riderName || index,
        rowPlatform
      ].join('|');
      if (seen.has(key)) return;
      seen.add(key);

      gaps.push({
        key,
        row,
        driver,
        driverId,
        platform: rowPlatform,
        reasons: uniqueReasons,
        category: classifySetupGapCategory(uniqueReasons),
        canEdit: Boolean(driver)
      });
    });

    return gaps;
  }

  function collectResultRuleSummary(results = []) {
    const names = [...new Set(results.map(row => row.ruleName).filter(Boolean))];
    const unassigned = results.filter(row =>
      (row.failureReasons || []).some(reason => String(reason || '').includes('미션 미배정'))
    ).length;
    const label = names.length
      ? names.join(', ')
      : (unassigned ? `미션 미배정 ${unassigned}명` : '기사별 미션 배정');
    return { names, label, unassigned };
  }

  function ruleUsesGuarantee(rule) {
    if (!rule) return false;
    const type = rule.type || 'count_per_order';
    return type === 'guaranteed_unit_price' || type === 'both';
  }

  function selectedRulesNeedDeliveryFee(ruleIds = []) {
    return (ruleIds || []).some(id => ruleUsesGuarantee(BremStorage.promotionRules.getById(id)));
  }

  function settlementNeedsDeliveryFee(settlement, platform, selectedRuleIds = [], options = {}) {
    const assignmentMode = options.assignmentMode === 'per_driver' ? 'per_driver' : 'selected_rules';
    if (assignmentMode === 'selected_rules' && selectedRulesNeedDeliveryFee(selectedRuleIds)) return true;
    if (!settlement) return false;
    const p = normalizePlatform(platform);
    const pickOptions = { assignmentMode };
    const ruleIds = assignmentMode === 'per_driver' ? [] : selectedRuleIds;
    return (settlement.riders || []).some(rider => {
      const driver = resolveDriverForWeeklyRider(rider, p);
      if (!driver) return false;
      const rule = pickPromotionRule(driver, p, ruleIds, pickOptions);
      return ruleUsesGuarantee(rule);
    });
  }

  function guaranteeTopUpFromFees(unitPrice, fees, orders, amount) {
    const unit = Number(unitPrice || 0);
    if (unit <= 0) return 0;
    const list = Array.isArray(fees)
      ? fees.map(fee => Number(fee || 0)).filter(fee => Number.isFinite(fee))
      : [];
    if (list.length) {
      return list.reduce((sum, fee) => sum + Math.max(0, unit - fee), 0);
    }
    const orderCount = Number(orders || 0);
    const deliveryAmount = Number(amount || 0);
    if (orderCount <= 0) return 0;
    return Math.max(0, unit * orderCount - deliveryAmount);
  }

  // 기상할증(AC)이 붙은 건은 AH에 500원이 이미 포함되어 있다.
  // 우천적용 시 비교 금액을 AH-500으로 두고 단가보장을 계산한다. (보장액이 500원 오르는 것과 같음)
  const WEATHER_SURCHARGE_WON = 500;

  function adjustBaeminFeesForRain(fees, weatherFlags, rainApply) {
    const list = Array.isArray(fees) ? fees.map(fee => Number(fee || 0)) : [];
    const flags = Array.isArray(weatherFlags) ? weatherFlags : [];
    if (!rainApply) {
      return { fees: list, weatherCount: flags.filter(Boolean).length };
    }
    let weatherCount = 0;
    const adjusted = list.map((fee, i) => {
      if (!flags[i]) return fee;
      weatherCount += 1;
      return Math.max(0, fee - WEATHER_SURCHARGE_WON);
    });
    return { fees: adjusted, weatherCount };
  }

  function combinedSettlementsNeedDeliveryFee(coupangSettlement, baeminSettlement, selectedRuleIds = [], options = {}) {
    // 합산 단가보장은 쿠팡+배민 콜수 합으로 구간을 고르고,
    // 쿠팡·배민 배달처리비에 각각 보장액을 적용한다.
    const assignmentMode = options.assignmentMode === 'per_driver' ? 'per_driver' : 'selected_rules';
    const ruleIds = assignmentMode === 'per_driver' ? [] : selectedRuleIds;
    if (selectedRulesNeedDeliveryFee(ruleIds)) return true;
    if (!coupangSettlement && !baeminSettlement) return false;
    const assignments = buildDriverAssignments(coupangSettlement, baeminSettlement);
    return assignments.some(item => {
      const driver = BremStorage.drivers.getById(item.driverId);
      if (!driver) return false;
      const plan = resolveCombinedTabDriverPlan(driver, item, assignmentMode, ruleIds);
      if (plan.kind === 'combined') return ruleUsesGuarantee(plan.rule);
      if (plan.kind === 'coupang') return ruleUsesGuarantee(plan.rule);
      if (plan.kind === 'baemin') return ruleUsesGuarantee(plan.rule);
      if (plan.kind === 'split') {
        return ruleUsesGuarantee(plan.coupangRule) || ruleUsesGuarantee(plan.baeminRule);
      }
      return false;
    });
  }

  function emptyWeekStats() {
    return { callCount: 0, deliveryAmount: 0, byDay: {}, uploadDays: 0 };
  }

  function mergeDailyOrders(a = {}, b = {}) {
    const out = { ...a };
    Object.entries(b || {}).forEach(([day, count]) => {
      out[day] = Number(out[day] || 0) + Number(count || 0);
    });
    return out;
  }

  function hasValidDeliveryFeeData(feeData) {
    return Boolean(
      feeData
      && Number(feeData.orderCount || 0) > 0
      && Number(feeData.deliveryAmount || 0) > 0
    );
  }

  function resolveBaeminStats(rider, driver, settlement, statsPlatform, deliveryFeeIndex, options = {}) {
    const stats = resolveRiderWeekStats(
      rider,
      driver.id,
      settlement,
      statsPlatform,
      { channel: options.channel || settlement?.channel }
    );

    const useDeliveryFee = options.useDeliveryFee === true;
    if (statsPlatform !== 'baemin' || !useDeliveryFee || !deliveryFeeIndex) {
      return { stats, feeData: null };
    }

    const feeData = BremBaeminDeliveryFee.lookup(deliveryFeeIndex, rider, driver);
    if (!hasValidDeliveryFeeData(feeData)) {
      return { stats, feeData: feeData || null };
    }

    const callCount = feeData.orderCount;

    return {
      stats: {
        ...stats,
        callCount,
        deliveryAmount: feeData.deliveryAmount
      },
      feeData: {
        ...feeData,
        callCount,
        deliveryFees: Array.isArray(feeData.deliveryFees) ? feeData.deliveryFees : [],
        weatherFlags: Array.isArray(feeData.weatherFlags) ? feeData.weatherFlags : []
      }
    };
  }

  function buildDriverAssignments(coupangSettlement, baeminSettlement) {
    const coupangMap = new Map();
    const baeminMap = new Map();

    (coupangSettlement?.riders || []).forEach(rider => {
      const driver = resolveDriverForWeeklyRider(rider, 'coupang');
      if (!driver?.id) return;
      coupangMap.set(String(driver.id), enrichCoupangRider(rider, driver));
    });
    (baeminSettlement?.riders || []).forEach(rider => {
      const driver = resolveDriverForWeeklyRider(rider, 'baemin');
      if (!driver?.id) return;
      baeminMap.set(String(driver.id), enrichBaeminRider(rider, driver));
    });

    const driverIds = new Set([...coupangMap.keys(), ...baeminMap.keys()]);
    return [...driverIds].map(driverId => {
      const coupangRider = coupangMap.get(driverId) || null;
      const baeminRider = baeminMap.get(driverId) || null;
      const hasCoupang = Boolean(coupangRider);
      const hasBaemin = Boolean(baeminRider);
      let assignmentSource = '쿠팡';
      if (hasCoupang && hasBaemin) assignmentSource = '쿠팡+배민';
      else if (hasBaemin) assignmentSource = '배민';
      // 거절율/수락률 조건 판별용. 양쪽이면 거절율(쿠팡) 기준을 유지한다.
      const ratePlatform = hasCoupang ? 'coupang' : 'baemin';
      return {
        driverId,
        coupangRider,
        baeminRider,
        rider: baeminRider || coupangRider,
        ratePlatform,
        appliedPlatform: hasCoupang && hasBaemin ? 'combined' : ratePlatform,
        assignmentSource
      };
    });
  }

  function extraPayFromEngine(result) {
    return Number(result?.bonusPay || 0)
      + Number(result?.distanceBonus || 0)
      + Number(result?.outsideCallBonus || 0);
  }

  function mergeAppliedConditionNames(result) {
    const names = [
      ...(result?.appliedBlockConditions || []).map(item => item.name),
      ...(result?.appliedBonusConditions || []).map(item => item.name)
    ];
    const seen = new Set();
    return names.filter(name => {
      const key = String(name || '').trim();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function calculateRiderPromotion({
    rider,
    driver,
    appliedPlatform,
    rulePlatform,
    settlement,
    selectedRuleIds,
    promotionSettings,
    assignmentSource = '',
    assignmentMode = 'per_driver',
    deliveryFeeIndex = null,
    requireDeliveryFee = false,
    ignoreMissingRates = false,
    rainApply = false,
    slaApply = false,
    slaOutMap = null
  }) {
    const statsPlatform = normalizePlatform(appliedPlatform);
    const ruleP = normalizePlatform(rulePlatform);

    if (!driver) {
      return {
        riderName: rider.riderName,
        driverName: rider.driverName || rider.riderName,
        displayName: formatDriverDisplayName(statsPlatform, null, rider),
        coupangLoginKey: rider.coupangLoginKey || '',
        originalName: rider.originalName || '',
        baeminUserId: rider.baeminUserId || '',
        matchedRiderId: rider.matchedRiderId || '',
        appliedPlatform: statsPlatform,
        assignmentSource,
        basePromotionAmount: 0,
        extraPromotionAmount: 0,
        totalPromotionAmount: 0,
        appliedConditions: [],
        failedConditions: [],
        failureReasons: [statsPlatform === 'baemin' ? '배민 User ID 미매칭' : '기사 데이터 없음']
      };
    }

    const ruleMode = assignmentMode === 'selected_rules' ? 'selected_rules' : 'per_driver';
    const rule = pickPromotionRule(driver, ruleP, selectedRuleIds, { assignmentMode: ruleMode });
    const needsDeliveryFee = statsPlatform === 'baemin' && ruleUsesGuarantee(rule);

    if (!rule || !rule.enabled || normalizePlatform(rule.platform) !== ruleP) {
      const failureReasons = ruleMode === 'selected_rules'
        ? ['선택한 프로모션 조건을 찾을 수 없거나 비활성화되었습니다']
        : [describePerDriverMissionFailure(driver, ruleP)];
      return {
        riderName: rider.riderName,
        driverName: driver.name,
        displayName: formatDriverDisplayName(statsPlatform, driver, rider),
        coupangLoginKey: rider.coupangLoginKey || makeCoupangLoginIdFromDriver(driver),
        originalName: rider.originalName || '',
        baeminUserId: getBaeminUserId(rider, driver),
        matchedRiderId: driver.id,
        appliedPlatform: statsPlatform,
        assignmentSource,
        basePromotionAmount: 0,
        extraPromotionAmount: 0,
        totalPromotionAmount: 0,
        appliedConditions: [],
        failedConditions: [],
        failureReasons
      };
    }

    // 매칭·조회는 기사 등록 배민 ID(앞 0 포함) 기준으로 통일
    const riderForLookup = driver
      ? { ...rider, baeminUserId: getBaeminUserId(rider, driver) }
      : rider;

    let { stats, feeData } = driver
      ? resolveBaeminStats(riderForLookup, driver, settlement, statsPlatform, deliveryFeeIndex, {
        useDeliveryFee: needsDeliveryFee
      })
      : { stats: { callCount: 0, deliveryAmount: 0, byDay: {}, uploadDays: 0 }, feeData: null };

    const slaOn = ruleUsesSlaApply(rule) && statsPlatform === 'baemin';
    const slaAdjusted = applySlaToBaeminCallCount(
      stats.callCount,
      slaOn ? lookupSlaOutComplete(slaOutMap, collectBaeminLookupIds(riderForLookup, driver)) : 0,
      slaOn
    );
    if (slaOn) {
      stats = { ...stats, callCount: slaAdjusted.callCount };
    }

    if (needsDeliveryFee && !hasValidDeliveryFeeData(feeData)) {
      return {
        riderName: rider.riderName,
        driverName: driver.name,
        displayName: formatDriverDisplayName(statsPlatform, driver, rider),
        coupangLoginKey: rider.coupangLoginKey || '',
        originalName: rider.originalName || '',
        baeminUserId: getBaeminUserId(rider, driver),
        matchedRiderId: driver.id,
        appliedPlatform: statsPlatform,
        assignmentSource,
        callCount: 0,
        deliveryAmountTotal: 0,
        avgDeliveryUnitPrice: 0,
        guaranteedUnitPrice: 0,
        guaranteePromotionAmount: 0,
        basePromotionAmount: 0,
        extraPromotionAmount: 0,
        totalPromotionAmount: 0,
        appliedConditions: [],
        failedConditions: [],
        failureReasons: [!deliveryFeeIndex
          ? '단가보장은 배민 배달처리비 정산서 업로드가 필요합니다'
          : (feeData
            ? '배달처리비 유효 건 없음 (U·V열 빈칸·AI열 0·배달 미수행)'
            : '배달처리비 정산서에서 User ID를 찾지 못했습니다 (K열·기사 배민 ID 확인)')]
      };
    }

    const platformRate = BremStorage.rejections.getRateForWeek(driver.id, settlement.startDate, statsPlatform);
    const rainAdjusted = adjustBaeminFeesForRain(
      feeData?.deliveryFees,
      feeData?.weatherFlags,
      rainApply === true
    );

    const riderData = {
      driverId: driver.id,
      name: driver.name,
      platform: statsPlatform,
      totalOrders: stats.callCount,
      platformRate: platformRate === null || platformRate === undefined ? null : Number(platformRate),
      rateLabel: BremPlatforms.rateLabel(statsPlatform),
      dailyOrders: stats.byDay,
      deliveryAmount: stats.deliveryAmount,
      totalDistanceMeters: statsPlatform === 'coupang' ? Number(stats.deliveryDistanceM || 0) : 0,
      outsideCallCount: statsPlatform === 'baemin' ? 0 : Math.max(0, Math.round(Number(stats.outsideCallCount) || 0)),
      deliveryFees: rainAdjusted.fees,
      selectedPromotionRuleId: rule.id,
      selectedPromotionName: rule.name,
      uploadDays: stats.uploadDays,
      weekStart: settlement.startDate,
      weekEnd: settlement.endDate,
      ignoreMissingRates: ignoreMissingRates === true
    };

    const result = BremPromotionEngine.calculatePromotionForRider(rule, riderData, promotionSettings);

    const guaranteePromotionAmount = Number(result.guaranteeBonus || 0);

    return {
      riderName: rider.riderName,
      driverName: driver.name,
      displayName: formatDriverDisplayName(statsPlatform, driver, rider),
      coupangLoginKey: rider.coupangLoginKey || '',
      originalName: rider.originalName || '',
      baeminUserId: getBaeminUserId(rider, driver),
      matchedRiderId: driver.id,
      appliedPlatform: statsPlatform,
      assignmentSource,
      callCount: stats.callCount,
      sheetMergeNote: String(rider.sheetMergeNote || ''),
      slaApply: slaOn,
      slaOutComplete: slaAdjusted.slaOutComplete,
      callCountBeforeSla: slaAdjusted.callCountBeforeSla,
      platformRate: riderData.platformRate,
      deliveryAmountTotal: Number(feeData?.deliveryAmount ?? stats.deliveryAmount ?? 0),
      avgDeliveryUnitPrice: Number(feeData?.avgUnitPrice || 0),
      guaranteedUnitPrice: Number(result.appliedUnitPrice || 0),
      guaranteePromotionAmount,
      ruleId: rule.id,
      ruleName: rule.name,
      basePromotionAmount: Number(result.basePay || result.perCallBonus || 0),
      extraPromotionAmount: extraPayFromEngine(result),
      distancePromotionAmount: Number(result.distanceBonus || 0),
      totalPromotionAmount: Number(result.totalBonus || 0),
      appliedConditions: mergeAppliedConditionNames(result),
      failedConditions: (result.failedBonusConditions || []).map(item => item.name || item.reason),
      failureReasons: result.failureReasons || []
    };
  }

  function applyPromotionToSettlement(settlement, selectedPromotionRuleIds = [], settings, options = {}) {
    if (!settlement) throw new Error('저장된 주간정산을 선택하세요.');

    const platform = normalizePlatform(settlement.platform);
    const promotionSettings = settings || BremStorage.promotionSettings.get();
    const selected = (selectedPromotionRuleIds || []).filter(Boolean);
    const assignmentMode = options.assignmentMode === 'per_driver' ? 'per_driver' : 'selected_rules';

    if (assignmentMode === 'selected_rules' && !selected.length) {
      throw new Error('적용할 프로모션 조건을 선택하세요.');
    }

    const deliveryFeeIndex = options.deliveryFeeIndex || null;

    const calcRuleIds = assignmentMode === 'per_driver' ? [] : selected;
    const results = (settlement.riders || []).map(rider => {
      const driver = resolveDriverForWeeklyRider(rider, platform);
      const riderForCalc = platform === 'baemin' && driver
        ? enrichBaeminRider(rider, driver)
        : rider;
      return calculateRiderPromotion({
        rider: riderForCalc,
        driver,
        appliedPlatform: platform,
        rulePlatform: platform,
        settlement,
        selectedRuleIds: calcRuleIds,
        promotionSettings,
        assignmentMode,
        deliveryFeeIndex: platform === 'baemin' ? deliveryFeeIndex : null,
        ignoreMissingRates: options.ignoreMissingRates === true,
        rainApply: options.rainApply === true,
        slaOutMap: options.slaOutMap || null
      });
    });

    const totalPromotionAmount = results.reduce((sum, item) => sum + item.totalPromotionAmount, 0);
    const ruleSummary = collectResultRuleSummary(results);
    const selectedRuleNames = selected
      .map(id => BremStorage.promotionRules.getById(id)?.name)
      .filter(Boolean);

    return {
      settlementId: settlement.id,
      settlementLabel: `${settlement.region} · ${settlement.matchedNamesLabel || ''}`,
      // 어느 채널 정산서로 계산했는지 남긴다. 프로모션정산등록에서 브로/직계약을
      // 구분해 보여줘야 엉뚱한 채널 결과를 적용하는 실수를 막을 수 있다.
      channel: normalizeChannel(options.channel || settlement.channel),
      platform,
      region: settlement.region,
      startDate: settlement.startDate,
      endDate: settlement.endDate,
      assignmentMode,
      selectedPromotionRuleIds: assignmentMode === 'selected_rules'
        ? selected
        : [...new Set(results.map(row => row.ruleId).filter(Boolean))],
      selectedPromotionRuleNames: assignmentMode === 'selected_rules'
        ? selectedRuleNames
        : ruleSummary.names,
      appliedRuleLabel: assignmentMode === 'selected_rules'
        ? (selectedRuleNames.join(', ') || '-')
        : ruleSummary.label,
      unassignedRiderCount: assignmentMode === 'selected_rules' ? 0 : ruleSummary.unassigned,
      deliveryFeeFileName: options.deliveryFeeMeta?.fileName || '',
      deliveryFeeLabel: options.deliveryFeeMeta
        ? BremBaeminDeliveryFee.formatMetaLabel(options.deliveryFeeMeta)
        : '',
      rainApply: options.rainApply === true,
      sheetMergeSummary: String(settlement._sheetMergeSummary || ''),
      ...summarizeSlaApply(results),
      results,
      summary: {
        riderCount: results.length,
        totalPromotionAmount
      }
    };
  }

  function tagCombinedSplitRow(row, platform) {
    const p = normalizePlatform(platform);
    return {
      ...row,
      appliedPlatform: p,
      assignmentSource: p === 'coupang' ? '쿠팡' : '배민'
    };
  }

  function normalizeCombinedPromotionRows(rowOrRows) {
    const list = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];
    return list.filter(Boolean).map(item => assignCombinedAttachAmounts(item));
  }

  function summarizeCombinedAssignmentResults(results = []) {
    const byDriver = new Map();
    results.forEach(row => {
      const id = String(row.matchedRiderId || row.driverName || '').trim();
      if (!id) return;
      if (!byDriver.has(id)) {
        byDriver.set(id, { combined: false, coupang: false, baemin: false });
      }
      const bucket = byDriver.get(id);
      const src = String(row.assignmentSource || '').trim();
      if (src === '쿠팡+배민') bucket.combined = true;
      else if (src === '쿠팡' || normalizePlatform(row.appliedPlatform) === 'coupang') bucket.coupang = true;
      else if (src === '배민' || normalizePlatform(row.appliedPlatform) === 'baemin') bucket.baemin = true;
    });

    let overlapAssigned = 0;
    let splitAssigned = 0;
    let coupangAssigned = 0;
    let baeminAssigned = 0;
    byDriver.forEach(bucket => {
      if (bucket.combined) overlapAssigned += 1;
      else if (bucket.coupang && bucket.baemin) splitAssigned += 1;
      else if (bucket.coupang) coupangAssigned += 1;
      else if (bucket.baemin) baeminAssigned += 1;
    });

    return {
      riderCount: byDriver.size,
      resultRowCount: results.length,
      overlapAssigned,
      splitAssigned,
      coupangAssigned,
      baeminAssigned
    };
  }

  /** 합산 결과를 정산서에 붙일 때: 1순위 배민, 2순위 쿠팡(배민-only·쿠팡-only·양쪽 겹침 규칙) */
  function assignCombinedAttachAmounts(row = {}) {
    const total = Number(row.totalPromotionAmount || 0);
    if (row.baeminAttachAmount != null && row.coupangAttachAmount != null) {
      return {
        ...row,
        baeminAttachAmount: Number(row.baeminAttachAmount || 0),
        coupangAttachAmount: Number(row.coupangAttachAmount || 0)
      };
    }

    const source = String(row.assignmentSource || '').trim();
    let baeminAttachAmount = 0;
    let coupangAttachAmount = 0;
    if (source === '배민') {
      baeminAttachAmount = total;
    } else if (source === '쿠팡') {
      coupangAttachAmount = total;
    } else if (source === '쿠팡+배민') {
      baeminAttachAmount = total;
    } else {
      const applied = normalizePlatform(row.appliedPlatform || '');
      if (applied === 'coupang') coupangAttachAmount = total;
      else baeminAttachAmount = total;
    }
    return { ...row, baeminAttachAmount, coupangAttachAmount };
  }

  function resolveCombinedRowAttachAmount(row, settlementPlatform) {
    const attach = assignCombinedAttachAmounts(row);
    return normalizePlatform(settlementPlatform) === 'coupang'
      ? Number(attach.coupangAttachAmount || 0)
      : Number(attach.baeminAttachAmount || 0);
  }

  function mergeCombinedDriverResults(rows, context = {}) {
    const parts = (Array.isArray(rows) ? rows : []).filter(Boolean);
    if (!parts.length) return null;
    if (parts.length === 1) return assignCombinedAttachAmounts(parts[0]);

    const { driver, assignment, displayRider, ratePlatform } = context;
    const totalPromotionAmount = parts.reduce((sum, row) => sum + Number(row.totalPromotionAmount || 0), 0);
    const baeminAttachAmount = parts.reduce((sum, row) => (
      normalizePlatform(row.appliedPlatform) === 'baemin'
        ? sum + Number(row.totalPromotionAmount || 0)
        : sum
    ), 0);
    const coupangAttachAmount = parts.reduce((sum, row) => (
      normalizePlatform(row.appliedPlatform) === 'coupang'
        ? sum + Number(row.totalPromotionAmount || 0)
        : sum
    ), 0);
    const failureReasons = totalPromotionAmount > 0
      ? []
      : [...new Set(parts.flatMap(row => row.failureReasons || []).filter(Boolean))];

    return {
      riderName: displayRider?.riderName || driver?.name || parts[0].riderName,
      driverName: driver?.name || parts[0].driverName,
      displayName: parts[0].displayName,
      coupangLoginKey: parts[0].coupangLoginKey,
      originalName: parts[0].originalName,
      baeminUserId: parts[0].baeminUserId,
      matchedRiderId: driver?.id || parts[0].matchedRiderId,
      appliedPlatform: assignment?.appliedPlatform || 'combined',
      assignmentSource: assignment?.assignmentSource || parts[0].assignmentSource,
      callCount: parts.reduce((sum, row) => sum + Number(row.callCount || 0), 0),
      coupangCallCount: parts.reduce((sum, row) => sum + Number(
        row.coupangCallCount ?? (normalizePlatform(row.appliedPlatform) === 'coupang' ? row.callCount : 0)
      ), 0),
      baeminCallCount: parts.reduce((sum, row) => sum + Number(
        row.baeminCallCount ?? (normalizePlatform(row.appliedPlatform) === 'baemin' ? row.callCount : 0)
      ), 0),
      platformRate: parts.find(row => row.platformRate != null)?.platformRate ?? null,
      deliveryAmountTotal: parts.reduce((sum, row) => sum + Number(row.deliveryAmountTotal || 0), 0),
      avgDeliveryUnitPrice: 0,
      guaranteedUnitPrice: 0,
      guaranteePromotionAmount: parts.reduce((sum, row) => sum + Number(row.guaranteePromotionAmount || 0), 0),
      coupangGuaranteeAmount: parts.reduce((sum, row) => sum + Number(row.coupangGuaranteeAmount || 0), 0),
      baeminGuaranteeAmount: parts.reduce((sum, row) => sum + Number(row.baeminGuaranteeAmount || 0), 0),
      ruleId: parts.map(row => row.ruleId).filter(Boolean).join('+'),
      ruleName: parts.map(row => row.ruleName).filter(Boolean).join(' + '),
      basePromotionAmount: parts.reduce((sum, row) => sum + Number(row.basePromotionAmount || 0), 0),
      extraPromotionAmount: parts.reduce((sum, row) => sum + Number(row.extraPromotionAmount || 0), 0),
      distancePromotionAmount: parts.reduce((sum, row) => sum + Number(row.distancePromotionAmount || 0), 0),
      totalPromotionAmount,
      appliedConditions: [...new Set(parts.flatMap(row => row.appliedConditions || []))],
      failedConditions: [...new Set(parts.flatMap(row => row.failedConditions || []))],
      failureReasons,
      baeminAttachAmount,
      coupangAttachAmount
    };
  }

  function calculateCoupangPortionInCombined({
    rule,
    assignment,
    driver,
    coupangSettlement,
    promotionSettings,
    coupangDeliveryFeeIndex = null,
    ignoreMissingRates = false,
    rainApply = false
  }) {
    const rider = assignment.coupangRider;
    const displayRider = rider || assignment.rider;

    if (!ruleUsesGuarantee(rule)) {
      return calculateRiderPromotion({
        rider,
        driver,
        appliedPlatform: 'coupang',
        rulePlatform: 'coupang',
        settlement: coupangSettlement,
        selectedRuleIds: [rule.id],
        promotionSettings,
        assignmentSource: assignment.assignmentSource,
        assignmentMode: 'selected_rules',
        ignoreMissingRates
      });
    }

    let stats = resolveRiderWeekStats(
      rider,
      driver.id,
      coupangSettlement,
      'coupang',
      { channel: coupangSettlement?.channel }
    );
    const coupangRiderForLookup = {
      ...(rider || {}),
      coupangLoginKey: rider?.coupangLoginKey || makeCoupangLoginIdFromDriver(driver)
    };
    let feeData = null;
    if (coupangDeliveryFeeIndex && typeof BremCoupangDeliveryFee?.lookup === 'function') {
      feeData = BremCoupangDeliveryFee.lookup(coupangDeliveryFeeIndex, coupangRiderForLookup, driver);
      if (hasValidDeliveryFeeData(feeData)) {
        stats = {
          ...stats,
          callCount: Number(feeData.orderCount || 0),
          deliveryAmount: Number(feeData.deliveryAmount || 0),
          uploadDays: Math.max(Number(stats.uploadDays || 0), 1)
        };
      }
    }

    if (!hasValidDeliveryFeeData(feeData)) {
      return {
        riderName: displayRider?.riderName || driver.name,
        driverName: driver.name,
        displayName: formatDriverDisplayName('coupang', driver, displayRider),
        coupangLoginKey: coupangRiderForLookup.coupangLoginKey,
        originalName: displayRider?.originalName || '',
        baeminUserId: '',
        matchedRiderId: driver.id,
        appliedPlatform: 'coupang',
        assignmentSource: assignment.assignmentSource,
        callCount: 0,
        coupangCallCount: 0,
        baeminCallCount: 0,
        basePromotionAmount: 0,
        extraPromotionAmount: 0,
        totalPromotionAmount: 0,
        appliedConditions: [],
        failedConditions: [],
        failureReasons: [!coupangDeliveryFeeIndex
          ? '단가보장은 쿠팡 배달처리비 정산서 업로드가 필요합니다'
          : (feeData
            ? '쿠팡 배달처리비 유효 건 없음 (Y열 정산금액 0)'
            : '쿠팡 배달처리비에서 이름(B열)·쿠팡ID 매칭 실패')]
      };
    }

    const fees = Array.isArray(feeData.deliveryFees) ? feeData.deliveryFees : [];
    const platformRate = BremStorage.rejections.getRateForWeek(driver.id, coupangSettlement.startDate, 'coupang');
    const riderData = {
      driverId: driver.id,
      name: driver.name,
      platform: 'coupang',
      totalOrders: stats.callCount,
      platformRate: platformRate === null || platformRate === undefined ? null : Number(platformRate),
      rateLabel: BremPlatforms.rateLabel('coupang'),
      dailyOrders: stats.byDay,
      deliveryAmount: stats.deliveryAmount,
      totalDistanceMeters: Number(stats.deliveryDistanceM || 0),
      outsideCallCount: Math.max(0, Math.round(Number(stats.outsideCallCount) || 0)),
      deliveryFees: fees,
      selectedPromotionRuleId: rule.id,
      selectedPromotionName: rule.name,
      uploadDays: stats.uploadDays,
      weekStart: coupangSettlement.startDate,
      weekEnd: coupangSettlement.endDate,
      ignoreMissingRates: ignoreMissingRates === true
    };
    const result = BremPromotionEngine.calculatePromotionForRider(rule, riderData, promotionSettings);
    const guaranteedUnitPrice = Number(result.appliedUnitPrice || 0);
    const guaranteePromotionAmount = guaranteeTopUpFromFees(
      guaranteedUnitPrice,
      fees,
      stats.callCount,
      stats.deliveryAmount
    );
    const engineGuarantee = Number(result.guaranteeBonus || 0);
    const engineTotal = Number(result.totalBonus || 0);
    const totalPromotionAmount = Math.max(0, engineTotal - engineGuarantee + guaranteePromotionAmount);

    return {
      riderName: displayRider?.riderName || driver.name,
      driverName: driver.name,
      displayName: formatDriverDisplayName('coupang', driver, displayRider),
      coupangLoginKey: coupangRiderForLookup.coupangLoginKey,
      originalName: displayRider?.originalName || '',
      baeminUserId: '',
      matchedRiderId: driver.id,
      appliedPlatform: 'coupang',
      assignmentSource: assignment.assignmentSource,
      callCount: stats.callCount,
      coupangCallCount: stats.callCount,
      baeminCallCount: 0,
      platformRate: riderData.platformRate,
      deliveryAmountTotal: stats.deliveryAmount,
      avgDeliveryUnitPrice: stats.callCount > 0 ? Math.round(stats.deliveryAmount / stats.callCount) : 0,
      guaranteedUnitPrice,
      guaranteePromotionAmount,
      coupangGuaranteeAmount: guaranteePromotionAmount,
      baeminGuaranteeAmount: 0,
      ruleId: rule.id,
      ruleName: rule.name,
      basePromotionAmount: Number(result.basePay || result.perCallBonus || 0),
      extraPromotionAmount: extraPayFromEngine(result),
      distancePromotionAmount: Number(result.distanceBonus || 0),
      totalPromotionAmount,
      appliedConditions: mergeAppliedConditionNames(result),
      failedConditions: (result.failedBonusConditions || []).map(item => item.name || item.reason),
      failureReasons: result.failureReasons || []
    };
  }

  function calculateCombinedRiderPromotion({
    assignment,
    driver,
    coupangSettlement,
    baeminSettlement,
    selectedRuleIds,
    promotionSettings,
    deliveryFeeIndex = null,
    coupangDeliveryFeeIndex = null,
    ignoreMissingRates = false,
    rainApply = false,
    assignmentMode = 'selected_rules',
    slaApply = false,
    slaOutMap = null
  }) {
    const ratePlatform = normalizePlatform(assignment.ratePlatform || 'coupang');
    const displayRider = assignment.baeminRider || assignment.coupangRider || assignment.rider;

    if (!driver) {
      return {
        riderName: displayRider?.riderName || '',
        driverName: displayRider?.driverName || displayRider?.riderName || '',
        displayName: formatDriverDisplayName(ratePlatform, null, displayRider),
        coupangLoginKey: displayRider?.coupangLoginKey || '',
        originalName: displayRider?.originalName || '',
        baeminUserId: displayRider?.baeminUserId || '',
        matchedRiderId: '',
        appliedPlatform: assignment.appliedPlatform || ratePlatform,
        assignmentSource: assignment.assignmentSource || '',
        basePromotionAmount: 0,
        extraPromotionAmount: 0,
        totalPromotionAmount: 0,
        appliedConditions: [],
        failedConditions: [],
        failureReasons: [ratePlatform === 'baemin' ? '배민 User ID 미매칭' : '기사 데이터 없음']
      };
    }

    const ruleMode = assignmentMode === 'selected_rules' ? 'selected_rules' : 'per_driver';
    const plan = resolveCombinedTabDriverPlan(driver, assignment, ruleMode, selectedRuleIds);

    if (plan.kind === 'baemin') {
      const baeminRider = assignment.baeminRider || displayRider;
      return tagCombinedSplitRow(calculateRiderPromotion({
        rider: baeminRider,
        driver,
        appliedPlatform: 'baemin',
        rulePlatform: 'baemin',
        settlement: baeminSettlement,
        selectedRuleIds: [plan.rule.id],
        promotionSettings,
        assignmentSource: '배민',
        assignmentMode: 'selected_rules',
        deliveryFeeIndex,
        ignoreMissingRates,
        rainApply,
        slaApply,
        slaOutMap
      }), 'baemin');
    }

    if (plan.kind === 'coupang') {
      return tagCombinedSplitRow(calculateCoupangPortionInCombined({
        rule: plan.rule,
        assignment,
        driver,
        coupangSettlement,
        promotionSettings,
        coupangDeliveryFeeIndex,
        ignoreMissingRates,
        rainApply
      }), 'coupang');
    }

    if (plan.kind === 'split') {
      return [
        tagCombinedSplitRow(calculateCoupangPortionInCombined({
          rule: plan.coupangRule,
          assignment,
          driver,
          coupangSettlement,
          promotionSettings,
          coupangDeliveryFeeIndex,
          ignoreMissingRates,
          rainApply
        }), 'coupang'),
        tagCombinedSplitRow(calculateRiderPromotion({
          rider: assignment.baeminRider || displayRider,
          driver,
          appliedPlatform: 'baemin',
          rulePlatform: 'baemin',
          settlement: baeminSettlement,
          selectedRuleIds: [plan.baeminRule.id],
          promotionSettings,
          assignmentSource: '배민',
          assignmentMode: 'selected_rules',
          deliveryFeeIndex,
          ignoreMissingRates,
          rainApply,
          slaApply,
          slaOutMap
        }), 'baemin')
      ];
    }

    if (plan.kind === 'none') {
      const failureReasons = ruleMode === 'selected_rules'
        ? ['선택한 프로모션 조건을 찾을 수 없거나 비활성화되었습니다']
        : [describePerDriverMissionFailure(driver, 'combined', assignment)];
      return {
        riderName: displayRider?.riderName || driver.name,
        driverName: driver.name,
        displayName: formatDriverDisplayName(ratePlatform, driver, displayRider),
        coupangLoginKey: displayRider?.coupangLoginKey || makeCoupangLoginIdFromDriver(driver),
        originalName: displayRider?.originalName || '',
        baeminUserId: getBaeminUserId(displayRider, driver),
        matchedRiderId: driver.id,
        appliedPlatform: assignment.appliedPlatform || ratePlatform,
        assignmentSource: assignment.assignmentSource || '',
        basePromotionAmount: 0,
        extraPromotionAmount: 0,
        totalPromotionAmount: 0,
        appliedConditions: [],
        failedConditions: [],
        failureReasons
      };
    }

    const rule = plan.rule;

    const needsDeliveryFee = ruleUsesGuarantee(rule);
    let coupangStats = assignment.coupangRider && coupangSettlement
      ? resolveRiderWeekStats(
        assignment.coupangRider,
        driver.id,
        coupangSettlement,
        'coupang',
        { channel: coupangSettlement.channel }
      )
      : emptyWeekStats();
    let baeminStats = assignment.baeminRider && baeminSettlement
      ? resolveRiderWeekStats(
        assignment.baeminRider,
        driver.id,
        baeminSettlement,
        'baemin',
        { channel: baeminSettlement.channel }
      )
      : emptyWeekStats();

    const coupangRiderForLookup = {
      ...(assignment.coupangRider || {}),
      coupangLoginKey: assignment.coupangRider?.coupangLoginKey
        || makeCoupangLoginIdFromDriver(driver)
    };
    const baeminRiderForLookup = {
      ...(assignment.baeminRider || displayRider || {}),
      baeminUserId: getBaeminUserId(assignment.baeminRider || displayRider, driver)
    };

    let coupangFeeData = null;
    let baeminFeeData = null;

    if (needsDeliveryFee && coupangDeliveryFeeIndex && typeof BremCoupangDeliveryFee?.lookup === 'function') {
      coupangFeeData = BremCoupangDeliveryFee.lookup(
        coupangDeliveryFeeIndex,
        coupangRiderForLookup,
        driver
      );
      if (hasValidDeliveryFeeData(coupangFeeData)) {
        coupangStats = {
          ...coupangStats,
          callCount: Number(coupangFeeData.orderCount || 0),
          deliveryAmount: Number(coupangFeeData.deliveryAmount || 0),
          uploadDays: Math.max(Number(coupangStats.uploadDays || 0), 1)
        };
      }
    }

    if (needsDeliveryFee && deliveryFeeIndex) {
      baeminFeeData = BremBaeminDeliveryFee.lookup(
        deliveryFeeIndex,
        baeminRiderForLookup,
        driver
      );
      if (hasValidDeliveryFeeData(baeminFeeData)) {
        baeminStats = {
          ...baeminStats,
          callCount: Number(baeminFeeData.orderCount || 0),
          deliveryAmount: Number(baeminFeeData.deliveryAmount || 0),
          uploadDays: Math.max(Number(baeminStats.uploadDays || 0), 1)
        };
      }
    }

    const hasCoupangFee = hasValidDeliveryFeeData(coupangFeeData);
    const hasBaeminFee = hasValidDeliveryFeeData(baeminFeeData);

    if (needsDeliveryFee && !hasCoupangFee && !hasBaeminFee) {
      const reasons = [];
      if (!coupangDeliveryFeeIndex && !deliveryFeeIndex) {
        reasons.push('단가보장은 쿠팡·배민 배달처리비 정산서 업로드가 필요합니다');
      } else {
        if (assignment.coupangRider) {
          reasons.push(!coupangDeliveryFeeIndex
            ? '단가보장은 쿠팡 배달처리비 정산서 업로드가 필요합니다'
            : (coupangFeeData
              ? '쿠팡 배달처리비 유효 건 없음 (Y열 정산금액 0)'
              : '쿠팡 배달처리비에서 이름(B열)·쿠팡ID 매칭 실패'));
        }
        if (assignment.baeminRider) {
          reasons.push(!deliveryFeeIndex
            ? '단가보장은 배민 배달처리비 정산서 업로드가 필요합니다'
            : (baeminFeeData
              ? '배민 배달처리비 유효 건 없음 (U·V열 빈칸·AI열 0)'
              : '배민 배달처리비에서 User ID(K열) 매칭 실패'));
        }
        if (!reasons.length) {
          reasons.push('배달처리비 정산서에서 해당 기사를 찾지 못했습니다');
        }
      }
      return {
        riderName: displayRider?.riderName || driver.name,
        driverName: driver.name,
        displayName: formatDriverDisplayName(ratePlatform, driver, displayRider),
        coupangLoginKey: displayRider?.coupangLoginKey || makeCoupangLoginIdFromDriver(driver),
        originalName: displayRider?.originalName || '',
        baeminUserId: getBaeminUserId(displayRider, driver),
        matchedRiderId: driver.id,
        appliedPlatform: assignment.appliedPlatform || ratePlatform,
        assignmentSource: assignment.assignmentSource || '',
        callCount: 0,
        coupangCallCount: Number(coupangStats.callCount || 0),
        baeminCallCount: Number(baeminStats.callCount || 0),
        deliveryAmountTotal: 0,
        avgDeliveryUnitPrice: 0,
        guaranteedUnitPrice: 0,
        guaranteePromotionAmount: 0,
        coupangGuaranteeAmount: 0,
        baeminGuaranteeAmount: 0,
        basePromotionAmount: 0,
        extraPromotionAmount: 0,
        totalPromotionAmount: 0,
        appliedConditions: [],
        failedConditions: [],
        failureReasons: reasons
      };
    }

    const coupangCallCount = Number(coupangStats.callCount || 0);
    const slaOn = ruleUsesSlaApply(rule);
    const slaAdjusted = applySlaToBaeminCallCount(
      Number(baeminStats.callCount || 0),
      slaOn ? lookupSlaOutComplete(slaOutMap, collectBaeminLookupIds(baeminRiderForLookup, driver)) : 0,
      slaOn
    );
    const baeminCallCount = slaAdjusted.callCount;
    // 단가보장 구간·건당 지급 모두 쿠팡+배민 합산 콜수로 적용한다. 배민만 SLA 시간외를 뺀다.
    const totalOrders = coupangCallCount + baeminCallCount;
    const weekStart = coupangSettlement?.startDate || baeminSettlement?.startDate || '';
    const weekEnd = coupangSettlement?.endDate || baeminSettlement?.endDate || '';
    const platformRate = BremStorage.rejections.getRateForWeek(driver.id, weekStart, ratePlatform);

    const coupangFees = hasCoupangFee && Array.isArray(coupangFeeData.deliveryFees)
      ? coupangFeeData.deliveryFees
      : [];
    const baeminFeesRaw = hasBaeminFee && Array.isArray(baeminFeeData.deliveryFees)
      ? baeminFeeData.deliveryFees
      : [];
    const baeminRain = adjustBaeminFeesForRain(
      baeminFeesRaw,
      baeminFeeData?.weatherFlags,
      rainApply === true
    );
    const baeminFees = baeminRain.fees;
    const coupangDeliveryAmount = hasCoupangFee
      ? Number(coupangFeeData.deliveryAmount || 0)
      : 0;
    const baeminDeliveryAmount = hasBaeminFee
      ? Number(baeminFeeData.deliveryAmount || 0)
      : 0;
    const deliveryAmountTotal = coupangDeliveryAmount + baeminDeliveryAmount;

    const riderData = {
      driverId: driver.id,
      name: driver.name,
      platform: ratePlatform,
      totalOrders,
      platformRate: platformRate === null || platformRate === undefined ? null : Number(platformRate),
      rateLabel: BremPlatforms.rateLabel(ratePlatform),
      dailyOrders: mergeDailyOrders(coupangStats.byDay, baeminStats.byDay),
      deliveryAmount: deliveryAmountTotal,
      totalDistanceMeters: Number(coupangStats.deliveryDistanceM || 0),
      outsideCallCount: Math.max(0, Math.round(Number(coupangStats.outsideCallCount) || 0)),
      deliveryFees: [...coupangFees, ...baeminFees],
      selectedPromotionRuleId: rule.id,
      selectedPromotionName: rule.name,
      uploadDays: Math.max(Number(coupangStats.uploadDays || 0), Number(baeminStats.uploadDays || 0)),
      weekStart,
      weekEnd,
      ignoreMissingRates: ignoreMissingRates === true
    };

    const result = BremPromotionEngine.calculatePromotionForRider(rule, riderData, promotionSettings);
    const guaranteedUnitPrice = Number(result.appliedUnitPrice || 0);
    const coupangGuaranteeAmount = guaranteeTopUpFromFees(
      guaranteedUnitPrice,
      coupangFees,
      hasCoupangFee ? coupangCallCount : 0,
      coupangDeliveryAmount
    );
    const baeminGuaranteeAmount = guaranteeTopUpFromFees(
      guaranteedUnitPrice,
      baeminFees,
      hasBaeminFee ? baeminCallCount : 0,
      baeminDeliveryAmount
    );
    const guaranteePromotionAmount = coupangGuaranteeAmount + baeminGuaranteeAmount;
    // 엔진 합산과 분리 합이 다르면(둘 다 없는 경우 등) 엔진 값을 우선하되, 분리 적용이 있으면 그 합을 쓴다.
    const engineGuarantee = Number(result.guaranteeBonus || 0);
    const finalGuarantee = (coupangFees.length || baeminFees.length)
      ? guaranteePromotionAmount
      : engineGuarantee;
    const avgDeliveryUnitPrice = totalOrders > 0
      ? Math.round(deliveryAmountTotal / totalOrders)
      : 0;

    // 엔진 totalBonus 에서 엔진 보장액을 빼고 분리 보장액으로 교체
    const engineTotal = Number(result.totalBonus || 0);
    const distancePromotionAmount = Number(result.distanceBonus || 0);
    const basePromotionAmount = Number(result.basePay || result.perCallBonus || 0);
    const extraPromotionAmount = extraPayFromEngine(result);
    const totalPromotionAmount = Math.max(0, engineTotal - engineGuarantee + finalGuarantee);

    return {
      riderName: displayRider?.riderName || driver.name,
      driverName: driver.name,
      displayName: formatDriverDisplayName(ratePlatform, driver, displayRider),
      coupangLoginKey: displayRider?.coupangLoginKey || makeCoupangLoginIdFromDriver(driver),
      originalName: displayRider?.originalName || '',
      baeminUserId: getBaeminUserId(displayRider, driver),
      matchedRiderId: driver.id,
      appliedPlatform: assignment.appliedPlatform || ratePlatform,
      assignmentSource: assignment.assignmentSource || '',
      callCount: totalOrders,
      sheetMergeNote: [assignment.coupangRider?.sheetMergeNote, assignment.baeminRider?.sheetMergeNote]
        .map(note => String(note || '').trim())
        .filter(Boolean)
        .join(' · '),
      coupangCallCount,
      baeminCallCount,
      slaApply: slaOn,
      slaOutComplete: slaAdjusted.slaOutComplete,
      callCountBeforeSla: slaAdjusted.callCountBeforeSla + coupangCallCount,
      platformRate: riderData.platformRate,
      deliveryAmountTotal,
      avgDeliveryUnitPrice,
      guaranteedUnitPrice,
      guaranteePromotionAmount: finalGuarantee,
      coupangGuaranteeAmount,
      baeminGuaranteeAmount,
      ruleId: rule.id,
      ruleName: rule.name,
      basePromotionAmount,
      extraPromotionAmount,
      distancePromotionAmount,
      totalPromotionAmount,
      appliedConditions: mergeAppliedConditionNames(result),
      failedConditions: (result.failedBonusConditions || []).map(item => item.name || item.reason),
      failureReasons: result.failureReasons || []
    };
  }

  function applyPromotionToCombinedSettlements(
    coupangSettlement,
    baeminSettlement,
    selectedPromotionRuleIds = [],
    settings,
    options = {}
  ) {
    if (!coupangSettlement) throw new Error('저장된 쿠팡 주정산서를 선택하세요.');
    if (!baeminSettlement) throw new Error('저장된 배민 주정산서를 선택하세요.');

    const promotionSettings = settings || BremStorage.promotionSettings.get();
    const assignmentMode = options.assignmentMode === 'per_driver' ? 'per_driver' : 'selected_rules';
    const selected = assignmentMode === 'per_driver'
      ? []
      : (selectedPromotionRuleIds || []).filter(Boolean);
    if (assignmentMode === 'selected_rules' && !selected.length) {
      throw new Error('적용할 합산 프로모션 조건을 선택하세요.');
    }

    const assignments = buildDriverAssignments(coupangSettlement, baeminSettlement);
    if (!assignments.length) throw new Error('매칭된 기사가 없습니다.');

    const deliveryFeeIndex = options.deliveryFeeIndex || null;
    const coupangDeliveryFeeIndex = options.coupangDeliveryFeeIndex || null;

    const results = assignments.flatMap(item => {
      const driver = BremStorage.drivers.getById(item.driverId);
      return normalizeCombinedPromotionRows(calculateCombinedRiderPromotion({
        assignment: item,
        driver,
        coupangSettlement,
        baeminSettlement,
        selectedRuleIds: selected,
        promotionSettings,
        deliveryFeeIndex,
        coupangDeliveryFeeIndex,
        ignoreMissingRates: options.ignoreMissingRates === true,
        rainApply: options.rainApply === true,
        assignmentMode,
        slaOutMap: options.slaOutMap || null
      }));
    });

    const totalPromotionAmount = results.reduce((sum, item) => sum + item.totalPromotionAmount, 0);
    const baeminAttachTotal = results.reduce((sum, item) => sum + Number(item.baeminAttachAmount || 0), 0);
    const coupangAttachTotal = results.reduce((sum, item) => sum + Number(item.coupangAttachAmount || 0), 0);
    const assignmentSummary = summarizeCombinedAssignmentResults(results);
    const startDate = [coupangSettlement.startDate, baeminSettlement.startDate].filter(Boolean).sort()[0] || '';
    const endDate = [coupangSettlement.endDate, baeminSettlement.endDate].filter(Boolean).sort().slice(-1)[0] || '';

    const baeminLabel = options.deliveryFeeMeta && typeof BremBaeminDeliveryFee?.formatMetaLabel === 'function'
      ? BremBaeminDeliveryFee.formatMetaLabel(options.deliveryFeeMeta)
      : '';
    const coupangLabel = options.coupangDeliveryFeeMeta && typeof BremCoupangDeliveryFee?.formatMetaLabel === 'function'
      ? BremCoupangDeliveryFee.formatMetaLabel(options.coupangDeliveryFeeMeta)
      : '';
    const feeLabels = [coupangLabel, baeminLabel].filter(Boolean);
    const feeFiles = [
      options.coupangDeliveryFeeMeta?.fileName,
      options.deliveryFeeMeta?.fileName
    ].filter(Boolean);

    return {
      settlementId: `${coupangSettlement.id}|${baeminSettlement.id}`,
      coupangSettlementId: coupangSettlement.id,
      baeminSettlementId: baeminSettlement.id,
      settlementLabel: `쿠팡 ${coupangSettlement.region || '-'} + 배민 ${baeminSettlement.region || '-'}`,
      channel: normalizeChannel(options.channel || coupangSettlement.channel),
      platform: 'combined',
      region: `${coupangSettlement.region || ''} / ${baeminSettlement.region || ''}`.trim(),
      startDate,
      endDate,
      assignmentMode,
      selectedPromotionRuleIds: selected,
      selectedPromotionRuleNames: assignmentMode === 'per_driver'
        ? collectResultRuleSummary(results).names
        : selected.map(id => BremStorage.promotionRules.getById(id)?.name || id).filter(Boolean),
      appliedRuleLabel: assignmentMode === 'per_driver' ? collectResultRuleSummary(results).label : '',
      unassignedRiderCount: assignmentMode === 'per_driver' ? collectResultRuleSummary(results).unassigned : 0,
      deliveryFeeFileName: feeFiles.join(' / '),
      deliveryFeeLabel: feeLabels.join(' / '),
      rainApply: options.rainApply === true,
      sheetMergeSummary: [coupangSettlement._sheetMergeSummary, baeminSettlement._sheetMergeSummary]
        .map(note => String(note || '').trim())
        .filter(Boolean)
        .join(' '),
      ...summarizeSlaApply(results),
      results,
      summary: {
        ...assignmentSummary,
        totalPromotionAmount,
        baeminAttachTotal,
        coupangAttachTotal
      }
    };
  }

  function dateKeyLocal(date) {
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')
    ].join('-');
  }

  function todayLocal() {
    return dateKeyLocal(new Date());
  }

  function parseLocalDate(value) {
    const raw = String(value || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
    const date = new Date(`${raw}T00:00:00`);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function weekStartKey(dateValue = todayLocal()) {
    if (window.BremDatePicker?.weekStartKey) return BremDatePicker.weekStartKey(dateValue);
    const date = parseLocalDate(dateValue) || parseLocalDate(todayLocal());
    if (!date) return todayLocal();
    const day = date.getDay();
    const diff = (day - 3 + 7) % 7;
    date.setDate(date.getDate() - diff);
    return dateKeyLocal(date);
  }

  function applyWeekWednesday(dateValue) {
    if (window.BremDatePicker?.applyWeekWednesday) return BremDatePicker.applyWeekWednesday(dateValue);
    const date = parseLocalDate(dateValue);
    if (!date) return weekStartKey(dateValue);
    if (date.getDay() === 3) return dateKeyLocal(date);
    if (date.getDay() === 2) {
      date.setDate(date.getDate() + 1);
      return dateKeyLocal(date);
    }
    return weekStartKey(dateValue);
  }

  function weekEndKey(weekStart) {
    if (window.BremDatePicker?.weekEndKey) return BremDatePicker.weekEndKey(weekStart);
    const date = parseLocalDate(applyWeekWednesday(weekStart));
    if (!date) return '';
    date.setDate(date.getDate() + 6);
    return dateKeyLocal(date);
  }

  function getWeeklySettlementWeekStart(record) {
    const start = String(record?.startDate || record?.baseSettlementDate || '').slice(0, 10);
    const end = String(record?.endDate || '').slice(0, 10);
    if (start) return applyWeekWednesday(start);
    if (end) return weekStartKey(end);
    const legacy = String(record?.weekStart || '').slice(0, 10);
    return legacy ? applyWeekWednesday(legacy) : '';
  }

  function buildSaveRecord(calculationResult) {
    if (!calculationResult) throw new Error('저장할 계산 결과가 없습니다.');
    const weekStart = getWeeklySettlementWeekStart({
      weekStart: calculationResult.weekStart,
      startDate: calculationResult.startDate
    });
    return {
      id: BremStorage.createId(),
      platform: calculationResult.platform,
      channel: normalizeChannel(calculationResult.channel),
      settlementId: calculationResult.settlementId,
      settlementLabel: calculationResult.settlementLabel,
      region: calculationResult.region,
      weekStart,
      startDate: calculationResult.startDate,
      endDate: calculationResult.endDate,
      selectedPromotionRuleIds: calculationResult.selectedPromotionRuleIds || [],
      selectedPromotionRuleNames: calculationResult.selectedPromotionRuleNames || [],
      appliedRuleLabel: calculationResult.appliedRuleLabel || '',
      assignmentMode: calculationResult.assignmentMode || '',
      unassignedRiderCount: Number(calculationResult.unassignedRiderCount || 0),
      deliveryFeeFileName: String(calculationResult.deliveryFeeFileName || ''),
      deliveryFeeLabel: String(calculationResult.deliveryFeeLabel || ''),
      slaApply: calculationResult.slaApply === true,
      slaApplyAll: calculationResult.slaApplyAll === true,
      slaApplyCount: Number(calculationResult.slaApplyCount || 0),
      slaOtherCount: Number(calculationResult.slaOtherCount || 0),
      slaMissions: calculationResult.slaMissions || [],
      slaOtherMissions: calculationResult.slaOtherMissions || [],
      savedAt: new Date().toISOString(),
      coupangSettlementId: calculationResult.coupangSettlementId || '',
      baeminSettlementId: calculationResult.baeminSettlementId || '',
      results: calculationResult.results || [],
      summary: calculationResult.summary || { riderCount: 0, totalPromotionAmount: 0 }
    };
  }

  function saveResult(calculationResult) {
    return BremStorage.promotionApplyResults.save(buildSaveRecord(calculationResult));
  }

  function getSavedResults(platform) {
    const list = BremStorage.promotionApplyResults.getAll();
    if (!platform) return list;
    const p = normalizePlatform(platform);
    return list.filter(item => normalizePlatform(item.platform) === p);
  }

  function getSavedResultById(id) {
    return BremStorage.promotionApplyResults.getById(id);
  }

  function deleteSavedResult(id) {
    return BremStorage.promotionApplyResults.remove(id);
  }

  function formatRateForExport(value, platform) {
    if (value === null || value === undefined || value === '') return '-';
    return `${Number(value).toLocaleString('ko-KR')}%`;
  }

  function buildExportRows(record) {
    const platform = normalizePlatform(record.platform);
    const isCombined = platform === 'combined';
    const rateLabel = isCombined ? '수락/거절율' : BremPlatforms.rateLabel(platform);
    const metaRows = [
      ['프로모션 적용 결과'],
      ['플랫폼', BremPlatforms.label(platform)],
      ['지역', record.region || ''],
      ['정산기간', `${record.startDate || ''} ~ ${record.endDate || ''}`],
      ['주간정산', record.settlementLabel || ''],
      ...(isCombined ? [
        ['쿠팡 정산서 ID', record.coupangSettlementId || ''],
        ['배민 정산서 ID', record.baeminSettlementId || ''],
        ['쿠팡 적용', record.summary?.coupangAssigned ?? ''],
        ['배민 적용', record.summary?.baeminAssigned ?? ''],
        ['분리(쿠팡+배민 각각)', record.summary?.splitAssigned ?? ''],
        ['합산 미션', record.summary?.overlapAssigned ?? ''],
        ['배민 정산서 합계', record.summary?.baeminAttachTotal ?? ''],
        ['쿠팡 정산서 합계', record.summary?.coupangAttachTotal ?? '']
      ] : []),
      ['적용 프로모션', record.appliedRuleLabel || (record.selectedPromotionRuleNames || []).join(', ')],
      ...(record.deliveryFeeLabel ? [['배달처리비', record.deliveryFeeLabel]] : []),
      ...(record.deliveryFeeFileName ? [['배달처리비 파일', record.deliveryFeeFileName]] : []),
      ['저장일', String(record.savedAt || '').slice(0, 19).replace('T', ' ')],
      ['기사 수', record.summary?.riderCount || 0],
      ['총 프로모션', record.summary?.totalPromotionAmount || 0],
      []
    ];
    const baeminIdLabel = '배민 RIDER ID';
    const baeminNameLabel = '매칭 기사명';
    const showDeliveryFee = platform === 'baemin' || isCombined
      || (record.results || []).some(row => Number(row.guaranteePromotionAmount || 0) > 0);
    const header = [
      ...(platform === 'baemin'
        ? [baeminIdLabel, baeminNameLabel]
        : isCombined
          ? ['ERP 기사명', '쿠팡ID', '배민ID']
          : [platform === 'coupang' ? '쿠팡 ID' : '기사명', 'ERP 기사명']),
      ...(isCombined ? ['적용 플랫폼', '구분', '쿠팡콜', '배민콜'] : []),
      '주간 콜수',
      rateLabel,
      '적용 프로모션',
      ...(showDeliveryFee ? [
        '배달처리비합계',
        '건당실제',
        '보장단가',
        ...(isCombined ? ['쿠팡보장', '배민보장'] : []),
        '단가보장지급'
      ] : []),
      '기본 지급',
      '추가 지급',
      '총 지급',
      '적용 조건',
      '미달성 조건',
      '미지급 사유'
    ];
    const dataRows = (record.results || []).map(row => {
      const rowPlatform = isCombined ? normalizePlatform(row.appliedPlatform || 'coupang') : platform;
      const identityCells = platform === 'baemin'
        ? [getResultRowBaeminRiderId(row), getResultRowMatchedDriverName(row)]
        : isCombined
          ? [getResultRowErpName(row), getResultRowCoupangId(row), getResultRowBaeminId(row)]
          : [getResultRowDisplayName(row, platform), getResultRowErpName(row)];
      const base = [
        ...identityCells,
        ...(isCombined ? [
          BremPlatforms.label(rowPlatform),
          row.assignmentSource || '-',
          Number(row.coupangCallCount || 0),
          Number(row.baeminCallCount || 0)
        ] : []),
        Number(row.callCount || 0),
        formatRateForExport(row.platformRate, rowPlatform),
        row.ruleName || '',
        ...(showDeliveryFee ? [
          Number(row.deliveryAmountTotal || 0),
          Number(row.avgDeliveryUnitPrice || 0),
          Number(row.guaranteedUnitPrice || 0),
          ...(isCombined ? [
            Number(row.coupangGuaranteeAmount || 0),
            Number(row.baeminGuaranteeAmount || 0)
          ] : []),
          Number(row.guaranteePromotionAmount || 0)
        ] : []),
        Number(row.basePromotionAmount || 0),
        Number(row.extraPromotionAmount || 0),
        Number(row.totalPromotionAmount || 0),
        (row.appliedConditions || []).join(', '),
        (row.failedConditions || []).join(', '),
        (row.failureReasons || []).join(', ') || '없음'
      ];
      return base;
    });
    return metaRows.concat([header], dataRows);
  }

  function buildExportFileName(record) {
    const region = String(record.region || '지역')
      .split('/')[0]
      .trim()
      .replace(/[\\/:*?"<>|]/g, '_');
    const date = String(record.savedAt || record.startDate || new Date().toISOString()).slice(0, 10);
    const slaTag = record.slaApplyAll === true
      ? '_SLA시간'
      : (Number(record.slaApplyCount || 0) > 0 || record.slaApply === true ? '_SLA일부' : '');
    return `${region}_프로모션계산결과${slaTag}_${date}.xlsx`;
  }

  function buildSimpleExportRows(record) {
    const rows = (record.results || []).map(row => {
      const driver = row.matchedRiderId ? BremStorage.drivers.getById(row.matchedRiderId) : null;
      const platform = normalizePlatform(row.appliedPlatform || record.platform);
      const baeminId = getBaeminUserId(row, driver);
      const coupangId = makeCoupangLoginIdFromDriver(driver) || row.coupangLoginKey || '';
      const name = driver?.name || row.driverName || row.riderName || '';
      return {
        baeminId: baeminId || '-',
        coupangId: coupangId || '-',
        name,
        amount: Number(row.totalPromotionAmount) || 0,
        platform: BremPlatforms.label(platform),
        region: record.region || '',
        missionName: row.ruleName || '',
        weekLabel: `${record.startDate || ''} ~ ${record.endDate || ''}`,
        basis: [
          row.slaApply === true ? 'SLA시간' : '',
          (row.appliedConditions || []).join(', ') || (row.failureReasons || []).join(', ') || '-'
        ].filter(Boolean).join(' · ')
      };
    });
    return rows;
  }

  function exportResultToExcel(record) {
    if (!window.XLSX) throw new Error('엑셀 라이브러리를 불러오지 못했습니다.');
    if (!record) throw new Error('다운로드할 결과가 없습니다.');

    const simpleRows = buildSimpleExportRows(record);
    const simpleHeader = ['배민ID', '쿠팡ID', '이름', '금액', '플랫폼', '지역', '미션명', '정산주차', '계산기준'];
    const simpleSheet = XLSX.utils.aoa_to_sheet([
      simpleHeader,
      ...simpleRows.map(row => [
        row.baeminId,
        row.coupangId,
        row.name,
        row.amount,
        row.platform,
        row.region,
        row.missionName,
        row.weekLabel,
        row.basis
      ])
    ]);

    const detailRows = buildExportRows(record);
    const detailSheet = XLSX.utils.aoa_to_sheet(detailRows);

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, simpleSheet, '요약');
    XLSX.utils.book_append_sheet(workbook, detailSheet, '상세');
    XLSX.writeFile(workbook, buildExportFileName(record));
  }

  function coupangVendorTagsLabel(item) {
    const files = [item?.fileName, ...(Array.isArray(item?.fileNames) ? item.fileNames : [])]
      .filter(Boolean)
      .join(' ');
    const tags = BremWeeklySettlement?.coupangVendorTags?.(files) || [];
    return tags.join('+');
  }

  function settlementWeekKey(item) {
    return applyWeekWednesday(item?.weekStart || item?.startDate || item?.endDate || '');
  }

  function getSettlementOptions(platform, options = {}) {
    const p = normalizePlatform(platform);
    const weekStart = options.weekStart ? applyWeekWednesday(options.weekStart) : '';
    let items = getWeeklySettlementIndex(options.channel)
      .filter(item => item.platform === p);
    if (weekStart) {
      items = items.filter(item => settlementWeekKey(item) === weekStart);
    }
    return items
      .map(item => {
        const vendorLabel = coupangVendorTagsLabel(item);
        const regionLabel = (typeof BremCoupangRegion !== 'undefined' && BremCoupangRegion.coupangSettlementRegionLabel)
          ? (BremCoupangRegion.coupangSettlementRegionLabel(item) || item.region)
          : item.region;
        return {
          id: item.id,
          weekStart: item.weekStart,
          platform: item.platform,
          region: item.region,
          regionLabel,
          fileName: item.fileName,
          fileNames: item.fileNames,
          vendorLabel,
          startDate: item.startDate,
          endDate: item.endDate,
          matchedNamesLabel: item.matchedNamesLabel,
          label: [regionLabel, vendorLabel, item.matchedNamesLabel, `(${item.startDate}~${item.endDate})`]
            .filter(Boolean)
            .join(' · ')
        };
      })
      .sort((a, b) => String(a.region || '').localeCompare(String(b.region || ''), 'ko')
        || String(a.vendorLabel || '').localeCompare(String(b.vendorLabel || ''), 'ko'));
  }

  // 브로와 직계약은 저장 키가 달라서 캐시도 채널별로 나눠 둔다.
  // 하나로 두면 채널을 바꿀 때 이전 채널 목록이 그대로 남는다.
  const weeklySettlementIndexCache = {};

  function normalizeChannel(channel) {
    return channel === 'direct' ? 'direct' : 'bro';
  }

  function getWeeklySettlementIndex(channel) {
    const ch = normalizeChannel(channel);
    const all = BremStorage.weeklySettlements.getAll(ch);
    const fingerprint = all.map(item => `${item.id}:${item.uploadedAt || ''}`).join('|');
    if (weeklySettlementIndexCache[ch]?.fingerprint === fingerprint) {
      return weeklySettlementIndexCache[ch].items;
    }

    const items = all.map(item => ({
      id: item.id,
      channel: ch,
      platform: BremStorage.resolveWeeklySettlementPlatform(item),
      weekStart: getWeeklySettlementWeekStart(item),
      region: item.region,
      startDate: item.startDate,
      endDate: item.endDate,
      fileName: item.fileName || '',
      fileNames: Array.isArray(item.fileNames) ? item.fileNames : [],
      matchedNamesLabel: item.matchedNamesLabel || `${item.summary?.matchedRiders || item.riders?.length || 0}명`
    }));
    weeklySettlementIndexCache[ch] = { fingerprint, items };
    return items;
  }

  function invalidateSettlementOptionsCache() {
    Object.keys(weeklySettlementIndexCache).forEach(key => {
      delete weeklySettlementIndexCache[key];
    });
  }

  function getSavedResultWeekStart(item) {
    if (!item) return '';
    const raw = String(item.weekStart || item.startDate || '').slice(0, 10);
    return raw ? applyWeekWednesday(raw) : '';
  }

  function exportWeekResultsToExcel(records, weekStart) {
    if (!window.XLSX) throw new Error('엑셀 라이브러리를 불러오지 못했습니다.');
    if (!records?.length) throw new Error('보낼 결과가 없습니다.');

    const simpleHeader = ['적용주', '배민ID', '쿠팡ID', '이름', '금액', '플랫폼', '지역', '미션명', '정산기간', '계산기준'];
    const simpleRows = [];
    records.forEach(record => {
      const itemWeekStart = getSavedResultWeekStart(record);
      const weekLabel = itemWeekStart
        ? `${itemWeekStart} ~ ${weekEndKey(itemWeekStart)}`
        : `${record.startDate || ''} ~ ${record.endDate || ''}`;
      buildSimpleExportRows(record).forEach(row => {
        simpleRows.push([
          weekLabel,
          row.baeminId,
          row.coupangId,
          row.name,
          row.amount,
          row.platform,
          row.region,
          row.missionName,
          row.weekLabel,
          row.basis
        ]);
      });
    });

    const simpleSheet = XLSX.utils.aoa_to_sheet([simpleHeader, ...simpleRows]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, simpleSheet, '요약');

    const usedSheetNames = new Set(['요약']);
    records.forEach((record, index) => {
      let sheetName = String(record.region || `결과${index + 1}`)
        .split('/')[0]
        .trim()
        .replace(/[\\/:*?"<>|]/g, '_')
        .slice(0, 28) || `결과${index + 1}`;
      let suffix = 2;
      while (usedSheetNames.has(sheetName)) {
        const base = sheetName.slice(0, 24);
        sheetName = `${base}_${suffix}`;
        suffix += 1;
      }
      usedSheetNames.add(sheetName);
      const detailSheet = XLSX.utils.aoa_to_sheet(buildExportRows(record));
      XLSX.utils.book_append_sheet(workbook, detailSheet, sheetName);
    });

    const weekKey = String(weekStart || '전체').slice(0, 10);
    XLSX.writeFile(workbook, `프로모션적용_${weekKey}.xlsx`);
  }

  // 배민 부분1·부분2를 콜수 합산으로 계산하기 위한 가상 정산서 병합(자동: 같은 지역).
  function mergeRegionPartSettlements(settlement, options = {}) {
    if (!settlement) return settlement;
    const platform = normalizePlatform(settlement.platform);
    if (platform !== 'baemin') return settlement;
    const channel = normalizeChannel(options.channel || settlement.channel);
    const week = applyWeekWednesday(settlement.startDate || settlement.baseSettlementDate);
    const region = String(settlement.region || '').trim();
    const all = BremStorage.weeklySettlements.getAll(channel === 'direct' ? 'direct' : 'bro') || [];
    const parts = all.filter(rec => (
      normalizePlatform(rec.platform) === 'baemin'
      && String(rec.region || '').trim() === region
      && applyWeekWednesday(rec.startDate || rec.baseSettlementDate) === week
    ));
    if (parts.length <= 1) return settlement;
    return mergePartSettlementsList(parts, settlement);
  }

  // 관리자가 직접 고른 배민 정산서 목록(부분1·부분2 등)을 사람별로 합쳐 하나의 가상 정산서로.
  // 콜수(weeklyOrderCount)·배달료·지급항목을 합산해 프로모션 구간이 주 전체 콜수로 잡히게 한다.
  function mergePartSettlementsList(settlements, baseSettlement) {
    const parts = (Array.isArray(settlements) ? settlements : []).filter(Boolean);
    const settlement = baseSettlement || parts[0];
    if (!settlement) return settlement;
    if (parts.length <= 1) return settlement;

    const numericAmountKeys = new Set();
    parts.forEach(rec => (rec.riders || []).forEach(rider => {
      Object.keys(rider.amounts || {}).forEach(k => {
        if (typeof rider.amounts[k] === 'number') numericAmountKeys.add(k);
      });
    }));

    const ordered = [...parts].sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));
    const startDate = ordered.map(r => String(r.startDate || '').slice(0, 10)).filter(Boolean).sort()[0] || settlement.startDate;
    const endDate = ordered.map(r => String(r.endDate || '').slice(0, 10)).filter(Boolean).sort().slice(-1)[0] || settlement.endDate;
    if (
      normalizePlatform(settlement.platform) === 'coupang'
      && typeof BremWeeklySettlement?.mergeRidersBySheetIdentity === 'function'
    ) {
      const merged = BremWeeklySettlement.mergeRidersBySheetIdentity(ordered.map((rec, index) => ({
        label: BremWeeklySettlement.coupangVendorLabel?.(rec.fileName)
          || BremWeeklySettlement.coupangVendorLabel?.(rec.region)
          || String(rec.region || '').trim()
          || `정산${index + 1}`,
        riders: rec.riders || []
      })), 'coupang');
      const coupangRegions = [];
      const seenCoupangRegion = new Set();
      ordered.forEach(rec => {
        const region = String(rec.region || '').trim();
        if (!region || seenCoupangRegion.has(region)) return;
        seenCoupangRegion.add(region);
        coupangRegions.push(region);
      });
      return {
        ...settlement,
        id: `combined-parts:${settlement.id}`,
        region: coupangRegions.join(' + ') || settlement.region,
        startDate,
        endDate,
        riders: merged.riders,
        _combinedPartIds: ordered.map(r => r.id),
        _combinedPartRegions: coupangRegions,
        _combinedParts: true,
        _sheetMergeSummary: merged.summary || ''
      };
    }
    const byKey = new Map();
    function riderKey(rider) {
      const mid = String(rider.matchedRiderId || '').trim();
      if (mid) return `m:${mid}`;
      const bid = matchKeyBaemin(rider.baeminUserId || rider.originalName);
      if (bid) return `b:${bid}`;
      return `n:${String(rider.riderName || rider.originalName || '').replace(/\s+/g, '')}`;
    }
    ordered.forEach(rec => (rec.riders || []).forEach(rider => {
      const key = riderKey(rider);
      if (!key) return;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, { ...rider, amounts: { ...(rider.amounts || {}) }, weeklyOrderCount: Math.round(Number(rider.weeklyOrderCount || 0)) });
        return;
      }
      existing.weeklyOrderCount = Math.round(Number(existing.weeklyOrderCount || 0)) + Math.round(Number(rider.weeklyOrderCount || 0));
      numericAmountKeys.forEach(k => {
        existing.amounts[k] = Number(existing.amounts[k] || 0) + Number(rider.amounts?.[k] || 0);
      });
      // 매칭·아이디는 있는 값 우선 유지
      if (!existing.matchedRiderId && rider.matchedRiderId) existing.matchedRiderId = rider.matchedRiderId;
      if (!existing.baeminUserId && rider.baeminUserId) existing.baeminUserId = rider.baeminUserId;
    }));

    // 합친 부분(부분1·부분2)의 지역을 모두 라벨·지역에 남긴다. 부분1만 보이던 표기를 둘 다 보이게 한다.
    const partRegions = [];
    const seenRegion = new Set();
    ordered.forEach(rec => {
      const region = String(rec.region || '').trim();
      if (!region || seenRegion.has(region)) return;
      seenRegion.add(region);
      partRegions.push(region);
    });
    const regionLabel = partRegions.join(' + ') || settlement.region;
    return {
      ...settlement,
      id: `combined-parts:${settlement.id}`,
      region: regionLabel,
      startDate,
      endDate,
      riders: [...byKey.values()],
      _combinedPartIds: ordered.map(r => r.id),
      _combinedPartRegions: partRegions,
      _combinedParts: true
    };
  }

  return {
    applyPromotionToSettlement,
    applyPromotionToCombinedSettlements,
    loadBaeminSlaOutMap,
    calculationNeedsSlaOutMap,
    settlementNeedsSlaOutMap,
    combinedSettlementsNeedSlaOutMap,
    summarizeSlaApply,
    ruleUsesSlaApply,
    mergeRegionPartSettlements,
    mergePartSettlementsList,
    selectedRulesNeedDeliveryFee,
    settlementNeedsDeliveryFee,
    combinedSettlementsNeedDeliveryFee,
    ruleUsesGuarantee,
    getSettlementOptions,
    invalidateSettlementOptionsCache,
    getWeeklySettlementWeekStart,
    getWeeklySettlementIndex,
    getSavedResultWeekStart,
    weekStartKey,
    applyWeekWednesday,
    weekEndKey,
    exportWeekResultsToExcel,
    getWeekStatsForDriver,
    resolveRiderWeekStats,
    getResultRowDisplayName,
    getResultRowBaeminRiderId,
    getResultRowMatchedDriverName,
    getResultRowErpName,
    getResultRowCoupangId,
    getResultRowBaeminId,
    isUnpaidConditionReason,
    isDriverMissionLocked,
    collectPromotionSetupGaps,
    assignmentDiffersFromRegionDefault,
    collectRegionMissionMismatches,
    resolveDriverForWeeklyRider,
    pickBestRegion,
    normalizeSettlementRegionAlias,
    scoreRegionAliasMatch,
    buildSaveRecord,
    saveResult,
    getSavedResults,
    getSavedResultById,
    deleteSavedResult,
    exportResultToExcel,
    assignCombinedAttachAmounts,
    resolveCombinedRowAttachAmount
  };
})();

(function normalizePromotionApplyWeekFields() {
  const KEYS = ['coupang', 'baemin', 'combined-coupang', 'combined-baemin'];

  function formatRange(weekStart) {
    if (!weekStart) return '';
    if (window.BremDatePicker?.formatWednesdayWeekRange) {
      return `표시 범위: ${BremDatePicker.formatWednesdayWeekRange(weekStart)}`;
    }
    const end = BremPromotionApply.weekEndKey(weekStart);
    const weekday = value => {
      const day = new Date(`${value}T00:00:00`).getDay();
      return ['일', '월', '화', '수', '목', '금', '토'][day] || '';
    };
    const fmt = value => new Intl.DateTimeFormat('ko-KR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(`${value}T00:00:00`));
    return `표시 범위: ${fmt(weekStart)}(${weekday(weekStart)}) ~ ${fmt(end)}(${weekday(end)})`;
  }

  function syncField(selectKey) {
    const input = document.getElementById(`promotionApplySettlementWeek-${selectKey}`);
    if (!input?.value) return;
    const week = BremPromotionApply.applyWeekWednesday(input.value);
    if (week !== input.value) input.value = week;
    const label = document.querySelector(`[data-promotion-apply-week-label="${selectKey}"]`);
    if (label && window.BremDatePicker) {
      const weekday = BremDatePicker.formatWeekdayKo(week);
      label.textContent = weekday
        ? `${BremDatePicker.formatDate(week)}(${weekday})`
        : BremDatePicker.formatDate(week);
    }
    const range = document.getElementById(`promotionApplySettlementWeekRange-${selectKey}`);
    if (range) range.textContent = formatRange(week);
  }

  function run() {
    if (!document.getElementById('promotion-apply')) return;
    KEYS.forEach(syncField);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
})();
