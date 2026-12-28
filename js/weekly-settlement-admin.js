const BremWeeklySettlementAdmin = (function () {
  const CHANNELS = ['bro', 'direct'];
  const PLATFORMS = ['coupang', 'baemin'];

  const state = {
    // per-channel, per-platform
    previewByChannel: {
      bro: { coupang: null, baemin: null },
      direct: { coupang: null, baemin: null }
    },
    weeklyLogWeekByChannel: {
      bro: { coupang: null, baemin: null },
      direct: { coupang: null, baemin: null }
    },
    detailId: ''
  };

  const $ = selector => document.querySelector(selector);

  // 저장/업로드 더블클릭 방지용 in-flight 키(채널:플랫폼)
  const savingKeys = new Set();
  const uploadingKeys = new Set();

  function normChannel(channel) {
    return channel === 'direct' ? 'direct' : 'bro';
  }

  function prefix(channel) {
    return normChannel(channel) === 'direct' ? 'weeklySettlementDirect' : 'weeklySettlement';
  }

  function sectionIdFor(channel) {
    return normChannel(channel) === 'direct' ? 'weekly-settlement-direct' : 'weekly-settlement';
  }

  // element lookup: q(channel, 'UploadForm', 'coupang') → #weeklySettlementUploadForm-coupang
  function q(channel, thing, platform) {
    return $(`#${prefix(channel)}${thing}-${platform}`);
  }

  function getPreview(channel, platform) {
    return state.previewByChannel[normChannel(channel)][platform];
  }

  function setPreview(channel, platform, value) {
    state.previewByChannel[normChannel(channel)][platform] = value;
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

  function formatCallFeeLogBadge(unit, required) {
    if (unit == null || unit === '') {
      return required
        ? '<span class="weekly-part-tag weekly-part-tag--missing">수수료 미설정</span>'
        : '';
    }
    const n = Math.max(0, Math.round(Number(unit) || 0));
    return `<span class="settlement-call-fee-log-badge">콜수수료 ${n.toLocaleString('ko-KR')}원/콜 반영</span>`;
  }

  function resolveWeeklyLogCallFeeUnit(log) {
    if (!log || log.channel !== 'direct') return null;
    if (log.callFeeUnit != null && log.callFeeUnit !== '') {
      return Math.max(0, Math.round(Number(log.callFeeUnit) || 0));
    }
    const rec = log.linkedRecordId
      ? window.BremStorage?.weeklySettlements?.getById?.(log.linkedRecordId)
      : null;
    const rider = (rec?.riders || []).find(item => (
      item?.amounts?.callFeeUnit != null && item.amounts.callFeeUnit !== ''
    ) || (item?.callFeeUnit != null && item.callFeeUnit !== ''));
    if (!rider) return null;
    const unit = rider.amounts?.callFeeUnit != null ? rider.amounts.callFeeUnit : rider.callFeeUnit;
    return Math.max(0, Math.round(Number(unit) || 0));
  }

  function readDirectCallFeeUnit(platform) {
    const previewEl = q('direct', 'CallFee', platform);
    const formEl = $(`#weeklySettlementDirectCallFeeForm-${platform}`);
    const previewCard = q('direct', 'PreviewCard', platform);
    const previewVisible = previewCard && !previewCard.hidden && previewEl;
    const previewValue = previewEl && previewEl.value !== '' ? previewEl.value : '';
    const formValue = formEl && formEl.value !== '' ? formEl.value : '';
    const raw = previewVisible && previewValue !== ''
      ? previewValue
      : (formValue || previewValue);
    if (raw === '') return null;
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || numeric < 0 || !Number.isInteger(numeric)) return null;
    return numeric;
  }

  function prefillDirectCallFeeUnit(platform) {
    const previewEl = q('direct', 'CallFee', platform);
    const formEl = $(`#weeklySettlementDirectCallFeeForm-${platform}`);
    if (previewEl && formEl) {
      if (previewEl.value === '' && formEl.value !== '') previewEl.value = formEl.value;
      else if (formEl.value === '' && previewEl.value !== '') formEl.value = previewEl.value;
    }
    [previewEl, formEl].forEach(el => {
      if (el) el.dataset.prefilled = '1';
    });
  }

  function weeklyRecordCallCount(record) {
    return [...(record?.riders || []), ...(record?.previewUnmatched || [])]
      .reduce((sum, rider) => sum + Math.max(0, Number(rider.weeklyOrderCount || 0)), 0);
  }

  function riderCallFee(rider, unitOverride) {
    const amounts = rider?.amounts || {};
    if (unitOverride != null && unitOverride !== '') {
      return Math.max(0, Number(rider?.weeklyOrderCount || 0)) * Math.max(0, Number(unitOverride || 0));
    }
    if (amounts.callFee != null && amounts.callFee !== '') {
      return Math.max(0, Math.round(Number(amounts.callFee) || 0));
    }
    const storedUnit = amounts.callFeeUnit ?? rider?.callFeeUnit;
    if (storedUnit == null || storedUnit === '') return null;
    return Math.max(0, Number(rider?.weeklyOrderCount || 0)) * Math.max(0, Number(storedUnit || 0));
  }

  function setDirectPreviewCallFeeUnit(platform, unit) {
    const normalized = window.BremCallFeeDialog?.normalizeUnit?.(unit);
    const record = getPreview('direct', platform);
    if (!record || normalized == null) return null;
    record.callFeeUnit = normalized;
    const previewEl = q('direct', 'CallFee', platform);
    const formEl = $(`#weeklySettlementDirectCallFeeForm-${platform}`);
    if (previewEl) previewEl.value = String(normalized);
    if (formEl) formEl.value = String(normalized);
    if (record.uploadLogId) {
      BremStorage.settlementUploadLogs.update(record.uploadLogId, { callFeeUnit: normalized });
    }
    if (record.previewUnmatched?.length) {
      BremStorage.settlementUnmatched.saveWeeklyBatch({
        weekStart: settlementWeekStartKey(record.startDate),
        startDate: record.startDate,
        endDate: record.endDate,
        records: record.previewUnmatched,
        sourceFileName: record.fileName || '',
        platform,
        region: record.region,
        channel: 'direct',
        callFeeUnit: normalized
      });
    }
    renderPreview('direct', platform);
    return normalized;
  }

  async function requestDirectCallFeeUnit(platform, record, options = {}) {
    if (!record || !window.BremCallFeeDialog?.open) return null;
    const initial = record.callFeeUnit ?? readDirectCallFeeUnit(platform);
    const unit = await window.BremCallFeeDialog.open({
      kind: 'weekly',
      platform,
      fileName: options.fileName || record.fileName || (record.fileNames || []).join(', '),
      period: record.startDate && record.endDate ? `${record.startDate} ~ ${record.endDate}` : record.startDate,
      totalCalls: options.totalCalls ?? weeklyRecordCallCount(record),
      initialValue: initial
    });
    if (unit == null) return null;
    if (getPreview('direct', platform) === record) {
      const saved = setDirectPreviewCallFeeUnit(platform, unit);
      await BremStorage?.awaitPersist?.(BremStorage.flushStorage?.());
      return saved;
    }
    const normalized = window.BremCallFeeDialog.normalizeUnit(unit);
    const previewEl = q('direct', 'CallFee', platform);
    const formEl = $(`#weeklySettlementDirectCallFeeForm-${platform}`);
    if (previewEl) previewEl.value = String(normalized);
    if (formEl) formEl.value = String(normalized);
    return normalized;
  }

  // 직계약 정산서 금액/공제 열 (미리보기·상세에 표시).
  // 배민과 쿠팡은 정산서 서식이 달라 뽑는 항목도 다르다.
  const DIRECT_AMOUNT_FIELDS_BAEMIN = [
    { key: 'deliveryFee', label: '배달료(E)' },
    { key: 'missionPay', label: '추가지급(F)' },
    { key: 'totalDeliveryPay', label: '총배달료(G)' },
    { key: 'hourlyInsurance', label: '시간제보험(H)' },
    { key: 'employmentInsurance', label: '고용보험(L)' },
    { key: 'accidentInsurance', label: '산재보험(N)' },
    { key: 'withholdingTax', label: '원천세(Y)' },
    { key: 'sheetPayout', label: '라이더별 지급(Z)' }
  ];

  const DIRECT_AMOUNT_FIELDS_COUPANG = [
    { key: 'deliveryFee', label: '배달료(AM+AB)' },
    { key: 'sheetPayout', label: '라이더별 지급(Z)' },
    { key: 'deductionDetail', label: '차감내역(AB)' },
    { key: 'deductionBase', label: '원천세기준(AC)' },
    { key: 'withholdingTax', label: '원천세(AC×3.3%)' },
    { key: 'employmentInsurance', label: '고용보험(AE)' },
    { key: 'accidentInsurance', label: '산재보험(AG)' },
    { key: 'hourlyInsurance', label: '시간제보험(AH)' }
  ];

  function directAmountFields(platform) {
    return platform === 'coupang' ? DIRECT_AMOUNT_FIELDS_COUPANG : DIRECT_AMOUNT_FIELDS_BAEMIN;
  }

  function isDirectAmountView(channel, platform) {
    if (normChannel(channel) !== 'direct') return false;
    return platform === 'baemin' || platform === 'coupang';
  }

  function directAmountHeadCells(channel, platform) {
    if (!isDirectAmountView(channel, platform)) return '';
    return '<th>콜수수료 차감</th>'
      + directAmountFields(platform).map(f => `<th>${escapeHtml(f.label)}</th>`).join('');
  }

  function directAmountBodyCells(rider, channel, platform, callFeeUnit) {
    if (!isDirectAmountView(channel, platform)) return '';
    const amounts = rider?.amounts || {};
    const fee = riderCallFee(rider, callFeeUnit);
    return `<td class="weekly-amount-cell">${fee == null ? '설정 필요' : formatNumber(fee)}</td>`
      + directAmountFields(platform)
      .map(f => `<td class="weekly-amount-cell">${formatNumber(amounts[f.key] || 0)}</td>`)
      .join('');
  }

  function platformLabel(platform) {
    return BremPlatforms.label(platform);
  }

  function showToast(message) {
    document.dispatchEvent(new CustomEvent('brem-admin-toast', { detail: { message } }));
  }

  function localDateKey(date) {
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')
    ].join('-');
  }

  function localTodayKey() {
    return localDateKey(new Date());
  }

  function weekStartKey(dateValue = localTodayKey()) {
    if (window.BremDatePicker?.weekStartKey) return BremDatePicker.weekStartKey(dateValue);
    const date = new Date(`${dateValue}T00:00:00`);
    const day = date.getDay();
    const diff = (day - 3 + 7) % 7;
    date.setDate(date.getDate() - diff);
    return localDateKey(date);
  }

  function weekEndKey(weekStart) {
    if (window.BremDatePicker?.weekEndKey) return BremDatePicker.weekEndKey(weekStart);
    const end = new Date(`${weekStart}T00:00:00`);
    end.setDate(end.getDate() + 6);
    return localDateKey(end);
  }

  /** 정산 시작일 → 적용주 수요일 (화요일 시작 off-by-one 보정) */
  function partsApi() {
    return window.BremWeeklySettlement || {};
  }

  function readPartSlot(channel, platform) {
    const name = `${prefix(channel)}PartSlot-${platform}`;
    const checked = document.querySelector(`input[name="${name}"]:checked`);
    return partsApi().normalizePartSlot?.(checked?.value) || 0;
  }

  function readPartTag(channel, platform) {
    return partsApi().normalizePartTag?.(q(channel, 'PartTag', platform)?.value) || '';
  }

  function formatPartCell(item) {
    const rec = item?.linkedRecordId
      ? (window.BremStorage?.weeklySettlements?.getById?.(item.linkedRecordId, item.channel)
        || window.BremStorage?.weeklySettlements?.getById?.(item.linkedRecordId))
      : null;
    const slot = partsApi().recordPartSlot?.(rec) || partsApi().normalizePartSlot?.(item.partSlot) || 0;
    const tag = partsApi().recordPartTag?.(rec) || partsApi().normalizePartTag?.(item.partTag) || '';
    const slotText = slot ? `부분${slot}` : '전체';
    const tagBtn = rec?.id
      ? `<button type="button" class="small-btn" data-weekly-tag="${escapeHtml(rec.id)}">${tag ? '태그수정' : '태그하기'}</button>`
      : '';
    return `<span class="weekly-part-tag">${escapeHtml(slotText)}</span>${tag ? ` <strong>${escapeHtml(tag)}</strong>` : ''} ${tagBtn}`;
  }

  function syncPartWeekLabel(channel, platform) {
    const form = q(channel, 'UploadForm', platform);
    const el = form?.querySelector('[data-weekly-part-week]');
    if (!el) return;
    const start = q(channel, 'StartDate', platform)?.value
      || q(channel, 'BaseDate', platform)?.value
      || '';
    const weekStart = start ? settlementWeekStartKey(start) : '';
    if (!weekStart) {
      el.textContent = '적용주: 시작일·종료일을 넣으면 수~화 주가 표시됩니다';
      return;
    }
    const weekEnd = window.BremDatePicker?.weekEndKey?.(weekStart)
      || (() => {
        const date = new Date(`${weekStart}T00:00:00`);
        date.setDate(date.getDate() + 6);
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      })();
    const partStart = q(channel, 'StartDate', platform)?.value || weekStart;
    const partEnd = q(channel, 'EndDate', platform)?.value || weekEnd;
    el.textContent = `${weekStart.slice(5)}~${weekEnd.slice(5)} · ${partStart.slice(5)}~${partEnd.slice(5)}`;
  }

  async function editSettlementPartTag(channel, platform, recordId) {
    const id = String(recordId || '').trim();
    const rec = window.BremStorage?.weeklySettlements?.getById?.(id, channel)
      || window.BremStorage?.weeklySettlements?.getById?.(id);
    if (!rec) {
      showToast('정산서를 찾지 못했습니다.');
      return;
    }
    const current = partsApi().recordPartTag?.(rec) || '';
    const next = window.prompt('태그를 입력하세요. (비우면 태그 없음)', current);
    if (next == null) return;
    const tag = partsApi().normalizePartTag?.(next) || '';
    rec.partTag = tag;
    rec.summary = { ...(rec.summary || {}), partTag: tag };
    if (!tag) delete rec.summary.partTag;
    window.BremStorage.weeklySettlements.save(rec);
    await window.BremStorage.flushStorage?.();
    renderSavedList(channel, platform);
    if (typeof BremFinalDeposit !== 'undefined') void BremFinalDeposit.refresh?.();
    if (typeof BremSettlementResultDirect !== 'undefined') {
      void BremSettlementResultDirect.refresh?.(BremSettlementResultDirect.state?.platform);
    }
    showToast(`태그 · ${tag}`);
  }

  function settlementWeekStartKey(startDate) {
    if (window.BremWeeklySettlement?.baeminWeekStartKey) {
      return BremWeeklySettlement.baeminWeekStartKey(startDate);
    }
    if (window.BremDatePicker?.applyWeekWednesday) {
      return BremDatePicker.applyWeekWednesday(startDate);
    }
    return weekStartKey(startDate);
  }

  function formatDate(value) {
    if (!value) return '-';
    return new Intl.DateTimeFormat('ko-KR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(`${value}T00:00:00`));
  }

  function uploadLogStatusLabel(status) {
    switch (String(status || '')) {
      case 'saved':
        return '저장완료';
      case 'applied':
        return '반영완료';
      default:
        return '업로드';
    }
  }

  function ensureWeeklyLogWeek(channel, platform) {
    const ch = normChannel(channel);
    if (!state.weeklyLogWeekByChannel[ch][platform]) {
      state.weeklyLogWeekByChannel[ch][platform] = weekStartKey();
    }
    const input = q(channel, 'LogWeek', platform);
    if (input && !input.value) {
      input.value = state.weeklyLogWeekByChannel[ch][platform];
    }
    return state.weeklyLogWeekByChannel[ch][platform];
  }

  function updateWeeklyLogWeekRangeLabel(channel, platform) {
    const weekStart = ensureWeeklyLogWeek(channel, platform);
    const label = q(channel, 'LogWeekRange', platform);
    if (label) {
      const missing = normChannel(channel) === 'direct'
        ? BremStorage.settlementUploadLogs.getFiltered({
          kind: 'weekly',
          platform,
          weekStart,
          channel: 'direct'
        }).filter(item => item.linkedRecordId && resolveWeeklyLogCallFeeUnit(item) == null).length
        : 0;
      const range = weekStart
        ? `표시 범위: ${formatDate(weekStart)}(수) ~ ${formatDate(weekEndKey(weekStart))}(화)`
        : '';
      label.textContent = missing
        ? `${range} · 수수료 미설정 ${missing}건 · 「이 주 수수료 설정」`
        : range;
    }
  }

  function fillCoupangDatesFromBase(channel) {
    const baseInput = q(channel, 'BaseDate', 'coupang');
    if (!baseInput?.value) return;
    if (window.BremDatePicker?.applyWeekWednesday) {
      const normalized = BremDatePicker.applyWeekWednesday(baseInput.value);
      if (normalized && normalized !== baseInput.value) {
        baseInput.value = normalized;
      }
    }
    const dates = BremWeeklySettlement.calculateCoupangSettlementDates(baseInput.value, { platform: 'coupang' });
    const startInput = q(channel, 'StartDate', 'coupang');
    const endInput = q(channel, 'EndDate', 'coupang');
    const paymentInput = q(channel, 'PaymentDate', 'coupang');
    if (startInput) startInput.value = dates.startDate;
    if (endInput) endInput.value = dates.endDate;
    if (paymentInput) paymentInput.value = dates.paymentDate;
  }

  /** 배민 파일 1·2 에서 기간을 읽어 시작/종료/주차표시/지급일/적용주 필터를 한꺼번에 맞춤 */
  function syncBaeminPeriodFields(channel, fileNameOrList) {
    const ch = normChannel(channel);
    const names = Array.isArray(fileNameOrList)
      ? fileNameOrList.map(String).filter(Boolean)
      : (fileNameOrList ? [String(fileNameOrList)] : collectBaeminFileNames(ch));
    if (!names.length || typeof BremWeeklySettlement?.parseBaeminFileName !== 'function') return null;

    const parsedList = names.map(name => BremWeeklySettlement.parseBaeminFileName(name));
    const starts = parsedList.map(p => p.startDate).filter(Boolean).sort();
    const ends = parsedList.map(p => p.endDate).filter(Boolean).sort();
    const startDate = starts[0] || '';
    const endDate = ends[ends.length - 1] || '';
    const regions = [...new Set(parsedList
      .map(p => BremWeeklySettlement.canonicalBaeminTeamRegion?.(p.teamName) || String(p.teamName || '').trim())
      .filter(Boolean))];
    const weekStart = startDate ? settlementWeekStartKey(startDate) : '';
    const weekLabel = startDate && endDate ? `${startDate} ~ ${endDate}` : '';
    const paymentDate = startDate
      ? (window.BremSettlementHoliday?.paymentDateForRange?.({
        platform: 'baemin',
        startDate,
        endDate
      }) || BremWeeklySettlement.calculateCoupangSettlementDates(startDate, {
        platform: 'baemin',
        endDate
      }).paymentDate)
      : '';

    const regionInput = q(ch, 'Region', 'baemin');
    const startInput = q(ch, 'StartDate', 'baemin');
    const endInput = q(ch, 'EndDate', 'baemin');
    const paymentInput = q(ch, 'PaymentDate', 'baemin');
    const weekLabelInput = q(ch, 'WeekLabel', 'baemin');
    const logWeekInput = q(ch, 'LogWeek', 'baemin');

    if (regionInput && regions.length === 1) regionInput.value = regions[0];
    if (startInput && startDate) startInput.value = startDate;
    if (endInput && endDate) endInput.value = endDate;
    if (paymentInput && paymentDate) paymentInput.value = paymentDate;
    // 주차 표시는 항상 두 파일 합친 전체 기간 (한쪽 파일 기간만 남지 않게)
    if (weekLabelInput && weekLabel) weekLabelInput.value = weekLabel;
    if (logWeekInput && weekStart) {
      logWeekInput.value = weekStart;
      state.weeklyLogWeekByChannel[ch].baemin = weekStart;
    }
    return { startDate, endDate, weekStart, weekLabel, paymentDate, regions };
  }

  function applyFilenameHints(channel, platform, fileNameOrList) {
    const names = Array.isArray(fileNameOrList)
      ? fileNameOrList.map(String).filter(Boolean)
      : (fileNameOrList ? [String(fileNameOrList)] : []);
    if (!names.length) return;
    if (platform === 'coupang') {
      const parsed = BremWeeklySettlement.parseCoupangFileName(names[0]);
      const regionInput = q(channel, 'Region', 'coupang');
      const weekLabelInput = q(channel, 'WeekLabel', 'coupang');
      if (regionInput && parsed.region) regionInput.value = parsed.region;
      if (weekLabelInput && parsed.settlementWeekLabel) weekLabelInput.value = parsed.settlementWeekLabel;
      return;
    }
    syncBaeminPeriodFields(channel, names);
  }

  function platformWeeklyOrderLabel(platform) {
    return platform === 'baemin' ? '처리건수(D)' : '오더수(F)';
  }

  function platformMatchIdLabel(platform) {
    return platform === 'baemin' ? 'User ID(B)' : '쿠팡 ID';
  }

  function riderMatchIdValue(rider, platform) {
    if (platform === 'baemin') {
      const driver = rider.matchedRiderId
        ? window.BremStorage?.drivers?.getById?.(rider.matchedRiderId)
        : null;
      if (window.BremWeeklySettlement?.preferRegisteredBaeminId) {
        return BremWeeklySettlement.preferRegisteredBaeminId(rider.baeminUserId, driver) || '-';
      }
      return rider.baeminUserId || driver?.baeminId || '-';
    }
    return rider.coupangLoginKey || rider.originalName || '-';
  }

  // 매칭 기준이 되는 ID는 눈에 바로 들어와야 해서 태그로 감싼다.
  function riderMatchIdTag(rider, platform) {
    const value = riderMatchIdValue(rider, platform);
    if (!value || value === '-') return '-';
    return `<span class="weekly-id-tag">${escapeHtml(value)}</span>`;
  }

  // 기사명 가나다순. 파일에 적힌 순서대로 두면 찾기 어렵다.
  function byDriverName(nameOf) {
    return (a, b) => String(nameOf(a) || '').localeCompare(String(nameOf(b) || ''), 'ko-KR');
  }

  function isDirectBaemin(channel, platform) {
    return normChannel(channel) === 'direct' && platform === 'baemin';
  }

  function isDirectCoupang(channel, platform) {
    return normChannel(channel) === 'direct' && platform === 'coupang';
  }

  function readDirectBaeminAmountColumns(channel) {
    return {
      deliveryFee: q(channel, 'DeliveryFeeCol', 'baemin')?.value?.trim() || 'E',
      missionPay: q(channel, 'MissionPayCol', 'baemin')?.value?.trim() || 'F',
      totalDeliveryPay: q(channel, 'TotalPayCol', 'baemin')?.value?.trim() || 'G',
      hourlyInsurance: q(channel, 'HourlyInsCol', 'baemin')?.value?.trim() || 'H',
      employmentInsurance: q(channel, 'EmploymentInsCol', 'baemin')?.value?.trim() || 'L',
      accidentInsurance: q(channel, 'AccidentInsCol', 'baemin')?.value?.trim() || 'N',
      withholdingTax: q(channel, 'WithholdingTaxCol', 'baemin')?.value?.trim() || 'Y',
      riderPayout: q(channel, 'RiderPayoutCol', 'baemin')?.value?.trim() || 'Z'
    };
  }

  function readDirectCoupangAmountColumns(channel) {
    return {
      deliveryFee: q(channel, 'DeliveryFeeCol', 'coupang')?.value?.trim() || 'AM',
      deductionDetail: q(channel, 'DeductionDetailCol', 'coupang')?.value?.trim() || 'AB',
      deductionBase: q(channel, 'DeductionBaseCol', 'coupang')?.value?.trim() || 'AC',
      employmentInsurance: q(channel, 'EmploymentInsCol', 'coupang')?.value?.trim() || 'AE',
      accidentInsurance: q(channel, 'AccidentInsCol', 'coupang')?.value?.trim() || 'AG',
      hourlyInsurance: q(channel, 'HourlyInsCol', 'coupang')?.value?.trim() || 'AH',
      riderPayout: q(channel, 'RiderPayoutCol', 'coupang')?.value?.trim() || 'Z'
    };
  }

  function readUploadForm(channel, platform) {
    if (platform === 'coupang') fillCoupangDatesFromBase(channel);
    // 직계약은 시작행을 여유있게 앞으로 두고, 오더수(콜수)가 숫자이거나 '-' 인 행만 읽어 헤더행을 건너뛴다.
    const startRowDefault = isDirectBaemin(channel, platform)
      ? 15
      : (platform === 'coupang' ? 12 : 2);
    const columnConfig = {
      nameColumn: q(channel, 'NameCol', platform)?.value || 'C',
      userIdColumn: platform === 'baemin'
        ? (q(channel, 'UserIdCol', 'baemin')?.value || 'B')
        : '',
      orderCountColumn: q(channel, 'OrderCol', platform)?.value
        || (platform === 'baemin' ? 'D' : 'F'),
      startRow: Number(q(channel, 'StartRow', platform)?.value || startRowDefault)
    };
    if (isDirectBaemin(channel, platform)) {
      columnConfig.amountColumns = readDirectBaeminAmountColumns(channel);
    } else if (isDirectCoupang(channel, platform)) {
      columnConfig.amountColumns = readDirectCoupangAmountColumns(channel);
    }
    const files = [];
    const passwords = [];
    // 정산서마다 비밀번호가 다를 수 있어 파일별 비밀번호를 각각 읽는다.
    const password1 = q(channel, 'Password', platform)?.value || '';
    const file1 = q(channel, 'File', platform)?.files?.[0];
    if (file1) { files.push(file1); passwords.push(password1); }
    // 배민 월말 분할, 쿠팡 이글스·119: 두 번째 파일을 같이 올리면 한 건으로 합친다.
    if (platform === 'baemin' || platform === 'coupang') {
      const file2 = q(channel, 'File2', platform)?.files?.[0];
      if (file2) {
        const pw2El = q(channel, 'Password2', platform);
        const password2 = pw2El ? pw2El.value : '';
        // 파일 2 비밀번호를 비워두면 파일 1 비밀번호를 그대로 쓴다.
        files.push(file2);
        passwords.push(password2 || password1);
      }
    }
    return {
      platform,
      channel: normChannel(channel),
      region: q(channel, 'Region', platform)?.value?.trim() || '',
      baseSettlementDate: q(channel, 'BaseDate', platform)?.value
        || q(channel, 'StartDate', platform)?.value || '',
      startDate: q(channel, 'StartDate', platform)?.value || '',
      endDate: q(channel, 'EndDate', platform)?.value || '',
      paymentDate: q(channel, 'PaymentDate', platform)?.value || '',
      settlementWeekLabel: q(channel, 'WeekLabel', platform)?.value?.trim() || '',
      partSlot: readPartSlot(channel, platform),
      partTag: readPartTag(channel, platform),
      password: password1,
      passwords,
      file: files[0] || null,
      files,
      columnConfig
    };
  }

  function collectBaeminFileNames(channel) {
    const names = [];
    const f1 = q(channel, 'File', 'baemin')?.files?.[0]?.name;
    const f2 = q(channel, 'File2', 'baemin')?.files?.[0]?.name;
    if (f1) names.push(f1);
    if (f2) names.push(f2);
    return names;
  }

  function validateUploadForm(payload) {
    const multiBaemin = payload.platform === 'baemin' && (payload.files?.length || 0) > 1;
    // 배민 여러 파일이면 지역은 파일명에서 나눠 쓰므로 폼 지역 생략 가능
    if (!payload.region && !multiBaemin) return '지역을 입력하세요.';
    if (!payload.startDate || !payload.endDate) return '정산 시작일과 종료일을 입력하세요.';
    if (!payload.file && !(payload.files && payload.files.length)) return '엑셀 파일을 선택하세요.';
    return '';
  }

  function finalizeWeeklyPreviewRecord(ch, platform, record, sourceFileName, callFeeUnit) {
    const weekStart = settlementWeekStartKey(record.startDate);
    const uploadLog = BremStorage.settlementUploadLogs.add({
      kind: 'weekly',
      channel: ch,
      platform,
      fileName: record.fileName || sourceFileName || '',
      period: weekStart || record.startDate,
      weekStart,
      region: record.region,
      startDate: record.startDate,
      endDate: record.endDate,
      status: 'uploaded',
      callFeeUnit,
      matchedCount: Number(record.summary?.matchedRiders || record.riders?.length || 0)
    });
    record.uploadLogId = uploadLog.id;
    if (record.previewUnmatched?.length) {
      try {
        BremStorage.settlementUnmatched.saveWeeklyBatch({
          weekStart: settlementWeekStartKey(record.startDate),
          startDate: record.startDate,
          endDate: record.endDate,
          records: record.previewUnmatched,
          sourceFileName: record.fileName || sourceFileName || '',
          platform,
          region: record.region,
          channel: ch,
          callFeeUnit
        });
      } catch (error) {
        console.warn('[BREM] weekly unmatched save skipped:', error);
      }
    }
    return record;
  }

  async function ensureWeeklyMatchDataReady(channel) {
    const ch = normChannel(channel);
    await BremStorage.ensureSectionLoaded?.(sectionIdFor(ch));
    // 일정산·콜 전체 로드는 타임아웃 난다. 업로드 매칭은 기사 목록만 있으면 된다.

    const driverLoad = BremStorage.awaitDriversFullyLoaded
      ? await BremStorage.awaitDriversFullyLoaded({ includeInactive: true })
      : await BremStorage.refreshDriversForSettlementMatch?.();

    if (driverLoad && driverLoad.ok === false) {
      return { ok: false, message: driverLoad.message || '기사 목록을 불러오지 못했습니다.' };
    }

    const driverCount = Array.isArray(driverLoad)
      ? driverLoad.length
      : (Number(driverLoad?.count) || BremStorage.drivers?.getAll?.()?.length || 0);
    const serverTotal = Array.isArray(driverLoad)
      ? 0
      : Number(driverLoad?.supabaseTotal || 0);

    if (!driverCount) {
      return { ok: false, message: '등록된 기사가 없습니다. 기사 목록을 확인하세요.' };
    }

    // 부분 로드로 매칭하면 등록 기사도 미매칭으로 뜸 — 전체가 올 때까지 막는다.
    if (driverLoad && !Array.isArray(driverLoad)
      && (driverLoad.complete === false || driverLoad.partial || (serverTotal && driverCount + 2 < serverTotal))) {
      return {
        ok: false,
        message: `기사 목록이 아직 ${driverCount}명만 로드됐습니다. DB ${serverTotal || '?'}명이 끝날 때까지 기다렸다가 다시 업로드하세요.`
      };
    }

    return { ok: true, count: driverCount };
  }

  async function uploadAndMatch(channel, platform) {
    const ch = normChannel(channel);
    const guardKey = `${ch}:${platform}`;
    if (uploadingKeys.has(guardKey)) return; // 더블클릭 방지
    uploadingKeys.add(guardKey);
    try {
    // 배민: 업로드 직전에 파일 1·2 기간으로 폼·적용주를 다시 맞춤 (주차 어긋남 방지)
    if (platform === 'baemin') {
      syncBaeminPeriodFields(ch, collectBaeminFileNames(ch));
    }
    const payload = readUploadForm(channel, platform);
    if (platform === 'baemin' && payload.files?.length) {
      const synced = syncBaeminPeriodFields(ch, payload.files.map(file => file.name));
      if (synced?.startDate) payload.startDate = synced.startDate;
      if (synced?.endDate) payload.endDate = synced.endDate;
      if (synced?.weekLabel) payload.settlementWeekLabel = synced.weekLabel;
      if (synced?.paymentDate) payload.paymentDate = synced.paymentDate;
      if (synced?.startDate) payload.baseSettlementDate = synced.startDate;
    }
    const error = validateUploadForm(payload);
    if (error) {
      showToast(error);
      return;
    }
    try {
      showToast('기사 전체를 불러오는 중입니다. 끝날 때까지 기다려 주세요.');
      const ready = await ensureWeeklyMatchDataReady(ch);
      if (!ready.ok) {
        showToast(ready.message);
        return;
      }
      // 여러 지역 파일이면 폼 지역값을 비워 파일명 지역을 각각 쓴다
      if (platform === 'baemin' && payload.files?.length > 1) {
        const regions = new Set(
          payload.files
            .map(file => {
              const team = BremWeeklySettlement.parseBaeminFileName(file.name).teamName;
              return BremWeeklySettlement.canonicalBaeminTeamRegion?.(team) || team;
            })
            .filter(Boolean)
        );
        if (regions.size > 1) payload.region = '';
      }
      const result = await BremWeeklySettlement.processWeeklyUpload(payload);

      // 배민 여러 지역 묶음: 각각 합친 뒤 바로 저장(미리보기 생략)
      if (result?.multi && Array.isArray(result.records)) {
        // 금액 열 밀림 의심 시 자동저장 전에 한 번 경고(비차단)
        const batchAnomalies = result.records
          .map(rec => BremWeeklySettlement.detectAmountColumnAnomaly?.(rec.riders || [], platform))
          .filter(Boolean);
        if (batchAnomalies.length) {
          const okAnomaly = window.confirm(
            '⚠️ ' + batchAnomalies[0].message + '\n\n'
            + `이대로 저장하면 금액이 잘못 반영될 수 있습니다. (의심 지역 ${batchAnomalies.length}개)\n\n`
            + '그래도 저장할까요? (취소 권장 — 열 설정 확인 후 재업로드)'
          );
          if (!okAnomaly) { showToast('저장을 취소했습니다. 정산서 열 설정을 확인하세요.'); return; }
        }
        // ③ 재업로드 이중계상 의심(자동저장 전)
        const batchDupes = result.records
          .map(rec => BremWeeklySettlement.detectBaeminReuploadOverlap?.(rec, ch))
          .filter(Boolean);
        if (batchDupes.length) {
          const okDup = window.confirm('⚠️ ' + batchDupes[0].message + `\n\n(의심 지역 ${batchDupes.length}개) 그래도 저장할까요? (취소 권장)`);
          if (!okDup) { showToast('저장을 취소했습니다. 재업로드 중복을 확인하세요.'); return; }
        }
        // ④ 매칭 모호성 의심(자동저장 전)
        const batchAmbiguous = result.records
          .map(rec => BremWeeklySettlement.detectAmbiguousDriverMatches?.(rec.riders || [], platform))
          .filter(Boolean);
        if (batchAmbiguous.length) {
          const okAmb = window.confirm('⚠️ ' + batchAmbiguous[0].message + `\n\n(의심 지역 ${batchAmbiguous.length}개) 그래도 저장할까요?`);
          if (!okAmb) { showToast('저장을 취소했습니다. 기사 중복 ID를 확인하세요.'); return; }
        }
        let batchCallFeeUnit;
        if (ch === 'direct') {
          const firstRecord = result.records[0];
          batchCallFeeUnit = await requestDirectCallFeeUnit(platform, firstRecord, {
            fileName: (payload.files || []).map(file => file.name).join(', '),
            totalCalls: result.records.reduce((sum, item) => sum + weeklyRecordCallCount(item), 0)
          });
          if (batchCallFeeUnit == null) {
            showToast('콜수수료 단가를 확정하지 않아 주정산서를 저장하지 않았습니다.');
            return;
          }
        }
        let savedCount = 0;
        let matchedTotal = 0;
        for (const record of result.records) {
          finalizeWeeklyPreviewRecord(ch, platform, record, record.fileName, batchCallFeeUnit);
          const { previewUnmatched, ...saveRecord } = record;
          saveRecord.channel = ch;
          const refreshed = BremWeeklySettlement.refreshWeeklySettlementRiders(saveRecord);
          refreshed.channel = ch;
          refreshed.summary = {
            ...(refreshed.summary || {}),
            totalExtracted: refreshed.riders.length,
            matchedRiders: refreshed.riders.length,
            unmatchedRiders: 0,
            callCountMismatches: refreshed.riders.filter(r => isMismatchRider(r)).length,
            channel: ch
          };
          const saved = BremWeeklySettlement.saveWeeklySettlement(refreshed, {
            callFeeUnit: batchCallFeeUnit
          });
          if (record.uploadLogId) {
            BremStorage.settlementUploadLogs.update(record.uploadLogId, {
              status: 'saved',
              channel: ch,
              linkedRecordId: saved.id,
              matchedCount: saveRecord.riders.length,
              fileName: saveRecord.fileName || '',
              callFeeUnit: batchCallFeeUnit
            });
          }
          savedCount += 1;
          matchedTotal += Number(saved.riders?.length || 0);
        }
        void BremStorage.flushStorage?.();
        setPreview(ch, platform, null);
        const card = q(ch, 'PreviewCard', platform);
        if (card) card.hidden = true;
        renderSavedList(ch, platform);
        renderWeeklyUnmatched(ch, platform);
        if (typeof BremPromotionApplyAdmin !== 'undefined') BremPromotionApplyAdmin.refresh();
        showToast(`배민 ${savedCount}개 지역 · 월말 분할 합산 저장 · 매칭 ${matchedTotal}명`);
        return;
      }

      const record = result;
      finalizeWeeklyPreviewRecord(ch, platform, record, payload.file?.name || record.fileName);
      setPreview(ch, platform, record);
      renderPreview(ch, platform);
      let selectedCallFeeUnit;
      if (ch === 'direct') {
        selectedCallFeeUnit = await requestDirectCallFeeUnit(platform, record);
      }
      renderSavedList(ch, platform);
      renderWeeklyUnmatched(ch, platform);
      const mismatchCount = record.summary?.callCountMismatches || 0;
      const parts = Array.isArray(record.fileNames) ? record.fileNames.length : 1;
      let toastMessage = parts > 1
        ? (platform === 'coupang'
          ? `이글스·119 ${parts}파일 합산 · 인수 ${record.summary.totalExtracted}명 · 매칭 ${record.summary.matchedRiders}명${record.mergeNote ? ` · ${record.mergeNote}` : ''}`
          : `월말 분할 ${parts}파일 합산 · 인수 ${record.summary.totalExtracted}명 · 매칭 ${record.summary.matchedRiders}명`)
        : `정산 인수 ${record.summary.totalExtracted}명 · 매칭 ${record.summary.matchedRiders}명`;
      if (mismatchCount > 0) {
        toastMessage += ` · ⚠ 콜수 불일치 ${mismatchCount}명 (정산표/콜수입력 확인)`;
      }
      if (ch === 'direct') {
        toastMessage += selectedCallFeeUnit == null
          ? ' · 콜수수료 설정 후 저장할 수 있습니다'
          : ` · 콜수수료 ${formatNumber(selectedCallFeeUnit)}원/콜`;
      }
      const previewAnomaly = BremWeeklySettlement.detectAmountColumnAnomaly?.(record.riders || [], platform);
      if (previewAnomaly) toastMessage = '⚠️ 열 위치 의심! ' + toastMessage;
      showToast(toastMessage);
    } catch (uploadError) {
      showToast(uploadError.message || '주간정산서 처리 중 오류가 발생했습니다.');
    }
    } finally {
      uploadingKeys.delete(guardKey);
    }
  }

  async function savePreview(channel, platform) {
    const ch = normChannel(channel);
    const guardKey = `${ch}:${platform}`;
    if (savingKeys.has(guardKey)) return; // 더블클릭 방지
    savingKeys.add(guardKey);
    try {
    const record = getPreview(ch, platform);
    if (!record) {
      showToast('먼저 업로드 및 매칭을 실행하세요.');
      return;
    }
    const toSavePreview = BremWeeklySettlement.includeSheetPayoutRiders?.(record) || record;
    if (!toSavePreview.riders?.length) {
      showToast('매칭된 기사가 없어 저장할 수 없습니다.');
      return;
    }
    // 금액 열 밀림 의심 시 저장(금액 커밋) 직전에 강한 확인(비차단)
    const saveAnomaly = BremWeeklySettlement.detectAmountColumnAnomaly?.(toSavePreview.riders || [], platform);
    if (saveAnomaly) {
      const okAnomaly = window.confirm(
        '⚠️ ' + saveAnomaly.message + '\n\n'
        + '이대로 저장하면 금액이 잘못 반영될 수 있습니다.\n\n'
        + '그래도 저장할까요? (취소 권장 — 열 설정 확인 후 재업로드)'
      );
      if (!okAnomaly) { showToast('저장을 취소했습니다. 정산서 열 설정을 확인하세요.'); return; }
    }
    // ③ 배민 재업로드 이중계상(겹치는 기간·다른 파일명) 의심 시 확인
    const reupOverlap = BremWeeklySettlement.detectBaeminReuploadOverlap?.(record, ch);
    if (reupOverlap) {
      const okDup = window.confirm('⚠️ ' + reupOverlap.message + '\n\n그래도 저장할까요? (취소 권장)');
      if (!okDup) { showToast('저장을 취소했습니다. 재업로드 중복을 확인하세요.'); return; }
    }
    // ④ 한 ID에 기사 2명 이상 매칭(중복 ID/동명이인) 의심 시 확인
    const ambiguous = BremWeeklySettlement.detectAmbiguousDriverMatches?.(toSavePreview.riders || [], platform);
    if (ambiguous) {
      const okAmb = window.confirm('⚠️ ' + ambiguous.message + '\n\n그래도 저장할까요? (권장: 중복 ID 정리 후 재저장)');
      if (!okAmb) { showToast('저장을 취소했습니다. 기사 중복 ID를 확인하세요.'); return; }
    }
    let callFeeUnit;
    if (ch === 'direct') {
      callFeeUnit = record.callFeeUnit ?? readDirectCallFeeUnit(platform);
      if (callFeeUnit == null) {
        callFeeUnit = await requestDirectCallFeeUnit(platform, record);
        if (callFeeUnit == null) {
          showToast('콜수수료 단가를 확정해야 직계약 주정산서를 저장할 수 있습니다.');
          return;
        }
      } else {
        callFeeUnit = setDirectPreviewCallFeeUnit(platform, callFeeUnit);
      }
    }
    const { previewUnmatched, ...saveRecord } = toSavePreview;
    saveRecord.channel = ch;
    const refreshedRecord = BremWeeklySettlement.refreshWeeklySettlementRiders(saveRecord);
    refreshedRecord.channel = ch;
    refreshedRecord.summary = {
      ...(refreshedRecord.summary || {}),
      totalExtracted: refreshedRecord.riders.length,
      matchedRiders: refreshedRecord.riders.length,
      unmatchedRiders: 0,
      callCountMismatches: refreshedRecord.riders.filter(r => isMismatchRider(r)).length,
      channel: ch
    };
    const saved = BremWeeklySettlement.saveWeeklySettlement(refreshedRecord, { callFeeUnit });
    const savedWeek = settlementWeekStartKey(saved.startDate || saveRecord.startDate || record.startDate);
    if (record.uploadLogId) {
      BremStorage.settlementUploadLogs.update(record.uploadLogId, {
        status: 'saved',
        channel: ch,
        linkedRecordId: saved.id,
        period: savedWeek,
        weekStart: savedWeek,
        matchedCount: saveRecord.riders.length,
        fileName: saveRecord.fileName || record.fileName || '',
        callFeeUnit,
        partSlot: saveRecord.partSlot || 0,
        partTag: saveRecord.partTag || ''
      });
    } else {
      BremStorage.settlementUploadLogs.add({
        kind: 'weekly',
        channel: ch,
        platform,
        fileName: saveRecord.fileName || record.fileName || '',
        period: savedWeek,
        weekStart: savedWeek,
        region: saveRecord.region,
        startDate: saveRecord.startDate,
        endDate: saveRecord.endDate,
        status: 'saved',
        matchedCount: saveRecord.riders.length,
        linkedRecordId: saved.id,
        callFeeUnit,
        uploadedAt: saveRecord.uploadedAt
      });
    }
    state.weeklyLogWeekByChannel[ch][platform] = savedWeek;
    const logWeekInput = q(ch, 'LogWeek', platform);
    if (logWeekInput) logWeekInput.value = savedWeek;
    setPreview(ch, platform, null);
    const card = q(ch, 'PreviewCard', platform);
    if (card) card.hidden = true;
    const finishSave = async () => {
      try {
        if (typeof BremStorage.flushStorage === 'function') {
          await BremStorage.flushStorage();
        }
      } catch (error) {
        showToast(error.message || '주정산 저장은 됐지만 업로드 기록 반영에 실패했습니다. 다시 저장하세요.');
        renderSavedList(ch, platform);
        return;
      }
      renderSavedList(ch, platform);
    };
    void finishSave();
    renderSavedList(ch, platform);
    renderWeeklyUnmatched(ch, platform);
    if (typeof BremPromotionApplyAdmin !== 'undefined') BremPromotionApplyAdmin.refresh();
    const zSaved = (toSavePreview.riders || []).filter(r => r.amounts?.useSheetPayout).length;
    showToast(
      zSaved
        ? `${window.BremCoupangRegion?.coupangSettlementRegionLabel?.(toSavePreview) || toSavePreview.region} · ${toSavePreview.riders.length}명 저장 (Z지급 ${zSaved}명 포함)`
        : `${window.BremCoupangRegion?.coupangSettlementRegionLabel?.(toSavePreview) || toSavePreview.region} · 매칭 ${toSavePreview.riders.length}명 저장 완료`
    );
    } finally {
      savingKeys.delete(guardKey);
    }
  }

  function formatCallMismatchWarnings(rider) {
    const lines = [];
    if (rider?.sheetMergeNote) lines.push(rider.sheetMergeNote);
    (rider.warnings || []).filter(Boolean).forEach(line => lines.push(line));
    if (!lines.length) return '-';
    return lines.map(line => `<span class="weekly-mismatch-line">${escapeHtml(line)}</span>`).join('');
  }

  function callCountStatusHtml(rider) {
    if (BremWeeklySettlement.isCallCountIgnored?.(rider) || rider?.callCountIgnored === true) {
      return '<span class="promotion-status-ok weekly-call-ignored-badge">승인(콜수무시)</span>';
    }
    if (rider?.callCountMatched === false) {
      return '<span class="promotion-status-no">불일치</span>';
    }
    return '<span class="promotion-status-ok">일치</span>';
  }

  function isMismatchRider(rider) {
    if (typeof BremWeeklySettlement.isCallCountMismatch === 'function') {
      return BremWeeklySettlement.isCallCountMismatch(rider);
    }
    return rider?.callCountMatched === false && rider?.callCountIgnored !== true;
  }

  function renderCallAuditButton(rider, context = {}) {
    if (!rider?.matchedRiderId) return '-';
    const label = rider.driverName || rider.riderName || '기사';
    const ignored = rider.callCountIgnored === true;
    const mismatch = isMismatchRider(rider);
    const ignoreBtn = mismatch
      ? `<button type="button" class="small-btn weekly-ignore-call-btn"
        data-weekly-ignore-call="1"
        data-driver-id="${escapeHtml(rider.matchedRiderId)}"
        data-platform="${escapeHtml(context.platform || 'coupang')}"
        data-channel="${escapeHtml(context.channel || 'bro')}"
        data-settlement-id="${escapeHtml(context.settlementId || '')}"
        data-driver-label="${escapeHtml(label)}"
        title="시스템 콜수는 그대로 두고, 콜수 불일치 경고만 승인합니다. 정산금액은 주간서 기준으로 유지됩니다."
      >콜수무시 승인</button>`
      : '';
    const undoIgnoreBtn = ignored
      ? `<button type="button" class="small-btn weekly-undo-ignore-call-btn"
        data-weekly-undo-ignore-call="1"
        data-driver-id="${escapeHtml(rider.matchedRiderId)}"
        data-platform="${escapeHtml(context.platform || 'coupang')}"
        data-channel="${escapeHtml(context.channel || 'bro')}"
        data-settlement-id="${escapeHtml(context.settlementId || '')}"
        data-driver-label="${escapeHtml(label)}"
        title="콜수무시 승인을 취소하고 불일치 경고를 다시 표시합니다."
      >승인취소</button>`
      : '';
    const applyBtn = mismatch
      ? `<button type="button" class="small-btn weekly-apply-call-btn"
        data-weekly-apply-call="1"
        data-driver-id="${escapeHtml(rider.matchedRiderId)}"
        data-platform="${escapeHtml(context.platform || 'coupang')}"
        data-channel="${escapeHtml(context.channel || 'bro')}"
        data-start-date="${escapeHtml(context.startDate || '')}"
        data-end-date="${escapeHtml(context.endDate || '')}"
        data-weekly-order-count="${Number(rider.weeklyOrderCount || 0)}"
        data-driver-label="${escapeHtml(label)}"
        title="주간정산서 오더수로 콜수를 맞춥니다. 콜수입력·일정산 기록이 조정됩니다. 여러 권역 콜이 있으면 쓰지 마세요."
      >주간서 기준 입력</button>`
      : '';
    return `<div class="weekly-call-action-cell">
      <button type="button" class="small-btn weekly-call-audit-btn"
        data-weekly-call-audit="1"
        data-driver-id="${escapeHtml(rider.matchedRiderId)}"
        data-platform="${escapeHtml(context.platform || 'coupang')}"
        data-channel="${escapeHtml(context.channel || 'bro')}"
        data-start-date="${escapeHtml(context.startDate || '')}"
        data-end-date="${escapeHtml(context.endDate || '')}"
        data-weekly-order-count="${Number(rider.weeklyOrderCount || 0)}"
        data-stored-system-call-count="${Number(rider.systemCallCount || 0)}"
        data-driver-label="${escapeHtml(label)}"
      >상세분석</button>
      ${ignoreBtn}
      ${undoIgnoreBtn}
      ${applyBtn}
    </div>`;
  }

  function formatAuditSource(source) {
    if (source === 'settlement') return '일정산';
    if (source === 'call') return '콜입력';
    return '없음';
  }

  function formatAuditStatusClass(day) {
    if (day.status === 'missing') return 'weekly-call-audit-row-missing';
    if (day.status === 'duplicate_settlement') return 'weekly-call-audit-row-duplicate';
    if (day.usedCount > 0) return 'weekly-call-audit-row-ok';
    return '';
  }

  function formatSettlementRecordsCell(day) {
    if (!day.settlements?.length) return '-';
    return day.settlements.map(row => {
      const used = day.usedSettlementId && row.id === day.usedSettlementId;
      const tag = used ? ' ✓반영' : ' (미반영)';
      const className = used ? 'weekly-call-audit-record-used' : 'weekly-call-audit-record-skipped';
      return (
        `<span class="weekly-call-audit-record ${className}">${formatNumber(row.orderCount)}건${tag}${day.settlements.length > 1 ? ` · ${escapeHtml(String(row.id).slice(0, 8))}` : ''}</span>`
      );
    }).join('<br>');
  }

  function formatCallRecordsCell(day) {
    if (!day.calls?.length) return '-';
    return day.calls.map(row => `${formatNumber(row.count)}건`).join('<br>');
  }

  async function applyWeeklyCallFromReport(params = {}) {
    const driverId = String(params.driverId || '').trim();
    const platform = params.platform || 'coupang';
    const channel = normChannel(params.channel);
    const startDate = params.startDate || '';
    const endDate = params.endDate || '';
    const weeklyOrderCount = Number(params.weeklyOrderCount || 0);
    const driverLabel = params.driverLabel || '기사';

    if (!driverId) {
      showToast('매칭된 기사가 없어 적용할 수 없습니다.');
      return;
    }

    const orderLabel = platformWeeklyOrderLabel(platform);
    const confirmMessage = [
      `${driverLabel} 기사의 콜수를 주간정산서 기준으로 맞출까요?`,
      '',
      `주간서 ${orderLabel}: ${formatNumber(weeklyOrderCount)}건`,
      '해당 주간의 기존 일정산·콜수 기록을 지우고, 정산 마지막 날에 주간서 총 콜수를 콜수입력으로 넣습니다.',
      '콜수입력 메뉴·대시보드에 바로 반영됩니다.',
      '적용 후 「라이더 앱 반영」을 누르면 기사 앱에도 갱신됩니다.'
    ].join('\n');

    if (!window.confirm(confirmMessage)) return;

    try {
      await BremStorage.ensureSectionLoaded?.('settlements');
      await BremStorage.ensureSectionLoaded?.('calls');

      const result = await BremWeeklySettlement.applyWeeklySettlementCallCount({
        driverId,
        startDate,
        endDate,
        platform,
        weeklyOrderCount
      });

      document.dispatchEvent(new CustomEvent('brem-calls-changed'));

      const preview = getPreview(channel, platform);
      if (preview) {
        setPreview(channel, platform, BremWeeklySettlement.refreshWeeklySettlementRiders(preview));
        renderPreview(channel, platform);
      }

      if (state.detailId) {
        const record = BremStorage.weeklySettlements.getById(state.detailId);
        if (record) renderDetail(record);
      }

      if (!result.applied) {
        showToast(`${driverLabel} · 이미 주간서와 콜수가 일치합니다.`);
        return;
      }

      const matched = result.systemCallCount === weeklyOrderCount;
      showToast(
        matched
          ? `${driverLabel} · 주간서 ${formatNumber(weeklyOrderCount)}건으로 콜수 입력 완료`
          : `${driverLabel} · ${formatNumber(weeklyOrderCount)}건 적용 (현재 합계 ${formatNumber(result.systemCallCount)}건 — 상세분석에서 확인)`
      );
    } catch (error) {
      console.error('[BREM] weekly call apply failed:', error);
      const raw = String(error?.message || '');
      const friendly = raw.includes('cannot affect row a second time')
        ? '같은 콜수 기록이 중복되어 저장에 실패했습니다. 잠시 후 다시 시도해 주세요.'
        : (raw || '주간정산서 기준 콜수 입력에 실패했습니다.');
      showToast(friendly);
    }
  }

  function hideCallAudit() {
    const card = $('#weeklySettlementCallAuditCard');
    if (card) card.hidden = true;
  }

  async function openCallAudit(params = {}) {
    const driverId = String(params.driverId || '').trim();
    if (!driverId) {
      showToast('매칭된 기사가 없어 분석할 수 없습니다.');
      return;
    }

    try {
      await BremStorage.ensureSectionLoaded?.('settlements');
      await BremStorage.ensureSectionLoaded?.('calls');
      await BremStorage.ensureSectionLoaded?.('weekly-settlement');

      const audit = BremWeeklySettlement.buildDriverCallAudit(
        driverId,
        params.startDate,
        params.endDate,
        params.platform,
        params.weeklyOrderCount
      );
      renderCallAuditPanel(audit, params.driverLabel, {
        storedSystemCallCount: params.storedSystemCallCount
      });
    } catch (error) {
      console.error('[BREM] call audit failed:', error);
      showToast(error.message || '콜수 상세 분석 중 오류가 발생했습니다.');
    }
  }

  function renderCallAuditPanel(audit, driverLabel = '', options = {}) {
    const card = $('#weeklySettlementCallAuditCard');
    const titleEl = $('#weeklySettlementCallAuditTitle');
    const metaEl = $('#weeklySettlementCallAuditMeta');
    const insightsEl = $('#weeklySettlementCallAuditInsights');
    const rowsEl = $('#weeklySettlementCallAuditRows');
    if (!card || !metaEl || !rowsEl) return;

    card.hidden = false;
    const orderLabel = platformWeeklyOrderLabel(audit.platform);
    const storedSystemCallCount = options.storedSystemCallCount;
    const storedDiffers = storedSystemCallCount !== null
      && storedSystemCallCount !== undefined
      && Number(storedSystemCallCount) !== Number(audit.systemCallCount);
    if (titleEl) {
      titleEl.textContent = `콜수 상세 분석 · ${driverLabel || audit.driverName || '기사'}`;
    }

    const deltaText = audit.delta === null
      ? '-'
      : (audit.delta === 0 ? '0건 (일치)' : `${audit.delta > 0 ? '+' : ''}${formatNumber(audit.delta)}건`);

    metaEl.innerHTML = `
      <p>기사: <strong>${escapeHtml(audit.driverName || driverLabel || '-')}</strong> · ${escapeHtml(platformLabel(audit.platform))}</p>
      <p>정산기간: <strong>${escapeHtml(audit.startDate)} ~ ${escapeHtml(audit.endDate)}</strong></p>
      <p>주간서 ${escapeHtml(orderLabel)}: <strong>${audit.weeklyOrderCount === null ? '-' : formatNumber(audit.weeklyOrderCount)}</strong>
        · 시스템 합계(일정산): <strong>${formatNumber(audit.systemCallCount)}</strong>
        · 차이: <strong class="${audit.delta ? 'weekly-call-audit-delta-warn' : ''}">${escapeHtml(deltaText)}</strong></p>
      ${storedDiffers ? `<p class="weekly-call-audit-stale">저장된 시스템 콜수 <strong>${formatNumber(storedSystemCallCount)}</strong> → 현재 재계산 <strong>${formatNumber(audit.systemCallCount)}</strong> (일정산 다시 불러옴)</p>` : ''}
      <p class="form-help">주간서 ${escapeHtml(orderLabel)}는 <strong>주간정산서 엑셀</strong> 값, 시스템 합계는 <strong>일정산 업로드 합</strong>입니다. 숫자가 다르면 둘 중 어느 쪽이 맞는지 확인하세요.</p>
      <p class="form-help">시스템 합계는 일정산 우선 · 없으면 콜입력 · 같은 날 일정산 중복 시 <strong>마지막 1건</strong>만 반영됩니다.</p>
    `;

    if (insightsEl) {
      insightsEl.innerHTML = audit.insights?.length
        ? `<ul class="weekly-call-audit-insight-list">${audit.insights.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
        : '';
    }

    rowsEl.innerHTML = (audit.dayAudits || []).map(day => `
      <tr class="${formatAuditStatusClass(day)}">
        <td><strong>${escapeHtml(day.label)}</strong><span class="weekly-call-audit-date">${escapeHtml(day.date)}</span></td>
        <td><strong>${formatNumber(day.usedCount)}</strong></td>
        <td><strong>${formatNumber(day.cumulativeSum || 0)}</strong></td>
        <td>${escapeHtml(formatAuditSource(day.source))}${day.status === 'duplicate_settlement' ? ' <span class="weekly-call-audit-tag">중복</span>' : ''}</td>
        <td class="weekly-call-audit-records">${formatSettlementRecordsCell(day)}</td>
        <td>${formatCallRecordsCell(day)}</td>
        <td class="weekly-call-audit-hints">${(day.uploadHints || []).map(hint => `<span class="weekly-call-audit-hint">${escapeHtml(hint)}</span>`).join('<br>') || '-'}</td>
      </tr>
    `).join('') || '<tr><td colspan="7" class="empty">분석할 일별 데이터가 없습니다.</td></tr>';

    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderPreview(channel, platform) {
    const ch = normChannel(channel);
    let record = getPreview(ch, platform);
    const card = q(ch, 'PreviewCard', platform);
    const rowsEl = q(ch, 'PreviewRows', platform);
    if (!card || !rowsEl) return;

    if (!record) {
      card.hidden = true;
      rowsEl.innerHTML = '';
      return;
    }

    record = BremWeeklySettlement.refreshWeeklySettlementRiders(record);
    setPreview(ch, platform, record);

    card.hidden = false;
    if (ch === 'direct') prefillDirectCallFeeUnit(platform);
    const callFeeUnit = ch === 'direct'
      ? (record.callFeeUnit ?? readDirectCallFeeUnit(platform))
      : null;
    const unmatched = record.previewUnmatched || [];
    const mismatchCount = record.summary.callCountMismatches || 0;
    const orderLabel = platformWeeklyOrderLabel(platform);
    const outsideMismatches = Array.isArray(record.outsideCallMismatches) ? record.outsideCallMismatches : [];
    const outsideSample = outsideMismatches.slice(0, 8).map(item =>
      `${escapeHtml(item.name)} 일정산 ${formatNumber(item.daily)} / 주정산 ${formatNumber(item.weekly)}`
    ).join(' · ');
    const outsideExtra = platform === 'coupang' && outsideMismatches.length
      ? `<p class="weekly-call-mismatch-banner">⚠ 권외콜 미매칭 <strong>${formatNumber(outsideMismatches.length)}</strong>명 — 그 주 일정산 합계와 주정산서 오더별 상세가 다릅니다.${outsideSample ? ` ${outsideSample}` : ''}</p>`
      : '';
    const summaryExtra = `${mismatchCount
      ? `<p class="weekly-call-mismatch-banner">⚠ 콜수 미매칭 <strong>${formatNumber(mismatchCount)}</strong>명 — 여러 권역 콜이면 「콜수무시 승인」, 콜수를 주간서에 맞출 때만 「주간서 기준 입력」.</p>`
      : ''}${outsideExtra}`;

    const matchBasisLabel = platform === 'baemin'
      ? '배민 User ID ↔ 기사 배민 ID'
      : '정산표/콜수 기준';
    const summaryEl = q(ch, 'PreviewSummary', platform);
    if (summaryEl) {
      summaryEl.innerHTML = `
      <p>추출 인수 <strong>${formatNumber(record.summary.totalExtracted)}</strong>명</p>
      <p>매칭 <strong>${formatNumber(record.summary.matchedRiders)}</strong>명 (${matchBasisLabel})</p>
      <p>미매칭 <strong>${formatNumber(record.summary.unmatchedRiders)}</strong>명</p>
      <p>콜수 불일치 <strong>${formatNumber(mismatchCount)}</strong>명</p>
      ${platform === 'coupang' ? `<p>권외콜 불일치 <strong>${formatNumber(outsideMismatches.length)}</strong>명</p>` : ''}
      <p>저장 대상 <strong>${formatNumber(record.riders.length + (record.previewUnmatched || []).filter(r => r.amounts?.useSheetPayout).length)}</strong>명 (매칭 + Z지급 맞춤)</p>
      ${ch === 'direct'
        ? `<p>예상 콜수수료 <strong>${callFeeUnit == null
          ? '설정 필요'
          : `${formatNumber((record.riders || []).reduce((sum, rider) => sum + Number(riderCallFee(rider, callFeeUnit) || 0), 0))}원`}</strong></p>`
        : ''}
      ${summaryExtra}
    `;
    }

    const auditContext = {
      platform,
      channel: ch,
      startDate: record.startDate,
      endDate: record.endDate,
      settlementId: record.id || ''
    };

    const showPayoutSelect = ch === 'direct' && platform === 'baemin';
    const selectCell = rider => {
      if (!showPayoutSelect) return '';
      const key = BremWeeklySettlement.riderPayoutSelectKey(rider, platform);
      const applied = rider.amounts?.useSheetPayout === true;
      return `<td><input type="checkbox" data-weekly-payout-key="${escapeHtml(key)}" ${applied ? 'data-z-applied="1"' : ''}></td>`;
    };
    const matchLabel = (ok, rider) => {
      const zMark = rider?.amounts?.useSheetPayout ? ' · Z지급' : '';
      return ok
        ? `<td class="promotion-status-ok">매칭${zMark}</td>`
        : `<td class="promotion-status-no">미매칭${zMark}</td>`;
    };

    // 저장 순서를 바꾸지 않으려고 원본 배열은 그대로 두고 사본을 정렬한다.
    const matchedRows = [...(record.riders || [])]
      .sort(byDriverName(r => r.driverName || r.riderName))
      .map(rider => {
      const warningText = formatCallMismatchWarnings(rider);
      const rowClass = isMismatchRider(rider) ? 'promotion-row-unpaid' : '';
      return `
      <tr class="${rowClass}">
        ${selectCell(rider)}
        <td><strong>${escapeHtml(rider.driverName || rider.riderName)}</strong></td>
        <td>${escapeHtml(rider.originalName)}</td>
        <td>${riderMatchIdTag(rider, platform)}</td>
        <td>${formatNumber(rider.weeklyOrderCount)}</td>
        ${directAmountBodyCells(rider, ch, platform, callFeeUnit)}
        <td>${formatNumber(rider.systemCallCount)}</td>
        <td>${callCountStatusHtml(rider)}</td>
        ${matchLabel(true, rider)}
        <td class="weekly-warning-cell weekly-mismatch-detail">${warningText}</td>
        <td>${renderCallAuditButton(rider, auditContext)}</td>
      </tr>
    `;
    }).join('');

    const unmatchedRows = [...unmatched]
      .sort(byDriverName(r => r.riderName))
      .map(rider => {
      const warningText = (rider.warnings || []).join(', ') || unmatchedDefaultWarning(platform);
      return `
      <tr class="promotion-row-unpaid">
        ${selectCell(rider)}
        <td><strong>${escapeHtml(rider.riderName)}</strong></td>
        <td>${escapeHtml(rider.originalName)}</td>
        <td>${riderMatchIdTag(rider, platform)}</td>
        <td>${formatNumber(rider.weeklyOrderCount)}</td>
        ${directAmountBodyCells(rider, ch, platform, callFeeUnit)}
        <td>-</td>
        <td class="promotion-status-no">-</td>
        ${matchLabel(false, rider)}
        <td class="weekly-warning-cell">${escapeHtml(warningText)}</td>
        <td>-</td>
      </tr>
    `;
    }).join('');

    const emptyColspan = (isDirectAmountView(ch, platform)
      ? 10 + directAmountFields(platform).length
      : 9) + (showPayoutSelect ? 1 : 0);
    rowsEl.innerHTML = matchedRows + unmatchedRows || `<tr><td colspan="${emptyColspan}" class="empty">데이터 없음</td></tr>`;
    syncBaeminPayoutSelectAll(ch);
  }

  function collectPreviewRiders(record) {
    return [...(record?.riders || []), ...(record?.previewUnmatched || [])];
  }

  function syncBaeminPayoutSelectAll(channel) {
    const box = q(channel, 'SelectAll', 'baemin');
    const rowsEl = q(channel, 'PreviewRows', 'baemin');
    if (!box || !rowsEl) return;
    const boxes = [...rowsEl.querySelectorAll('input[data-weekly-payout-key]')];
    box.checked = boxes.length > 0 && boxes.every(el => el.checked);
  }

  function applySelectedSheetPayout(channel, platform) {
    const ch = normChannel(channel);
    if (ch !== 'direct' || platform !== 'baemin') return;
    const record = getPreview(ch, platform);
    if (!record) {
      showToast('먼저 업로드 및 매칭을 실행하세요.');
      return;
    }
    const rowsEl = q(ch, 'PreviewRows', platform);
    const keys = new Set(
      [...(rowsEl?.querySelectorAll('input[data-weekly-payout-key]:checked') || [])]
        .map(el => el.dataset.weeklyPayoutKey)
        .filter(Boolean)
    );
    if (!keys.size) {
      showToast('Z열 지급액을 맞출 기사를 선택하세요.');
      return;
    }

    const applyOne = rider => {
      const key = BremWeeklySettlement.riderPayoutSelectKey(rider, platform);
      if (!keys.has(key)) return rider;
      return BremWeeklySettlement.applySheetPayoutOverride(rider, platform);
    };
    const nextRiders = (record.riders || []).map(applyOne);
    const nextUnmatched = (record.previewUnmatched || []).map(applyOne);
    const applied = collectPreviewRiders({ riders: nextRiders, previewUnmatched: nextUnmatched })
      .filter(rider => {
        const key = BremWeeklySettlement.riderPayoutSelectKey(rider, platform);
        return keys.has(key) && rider.amounts?.useSheetPayout;
      });
    const skipped = [...keys].filter(key => !applied.some(rider => (
      BremWeeklySettlement.riderPayoutSelectKey(rider, platform) === key
    )));

    if (!applied.length) {
      showToast('선택한 기사에 Z열 지급액이 없습니다. 열 설정의 Z를 확인하세요.');
      return;
    }

    const preview = applied.slice(0, 12)
      .map(r => `· ${r.driverName || r.riderName || r.originalName} ${formatNumber(r.amounts.payoutOverride)}원`)
      .join('\n');
    const more = applied.length > 12 ? `\n외 ${applied.length - 12}명` : '';
    const stillUnmatched = applied.filter(r => !r.matchedRiderId).length;
    const ok = window.confirm(
      [
        `선택한 ${applied.length}명의 총지급액을 Z열 금액으로 맞춥니다.`,
        '저장하면 정산결과 총지급액에 그대로 들어갑니다. 미매칭이어도 Z지급 기사는 저장됩니다.',
        stillUnmatched ? `기사 미등록 ${stillUnmatched}명은 정산결과에는 들어가지만, 출금·최종입금 매칭을 위해 기사 관리에 등록하세요.` : '',
        '',
        preview
      ].filter(Boolean).join('\n') + more + '\n\n적용할까요?'
    );
    if (!ok) return;

    const nextRecord = BremWeeklySettlement.includeSheetPayoutRiders({
      ...record,
      riders: nextRiders,
      previewUnmatched: nextUnmatched
    });
    setPreview(ch, platform, nextRecord);
    renderPreview(ch, platform);
    showToast(
      skipped.length
        ? `${applied.length}명 Z열 지급액 맞춤 · Z 없는 선택 ${skipped.length}명은 건너뜀`
        : `${applied.length}명 Z열 지급액 맞춤 · 저장하면 정산결과에 반영`
    );
  }

  function unmatchedDefaultWarning(platform) {
    return platform === 'baemin' ? '배민 User ID 미매칭' : '쿠팡 ID(이름+연락처)/기사명 미매칭';
  }

  function renderWeeklyUnmatched(channel, platform) {
    const ch = normChannel(channel);
    const rowsEl = q(ch, 'UnmatchedRows', platform);
    if (!rowsEl) return;

    const weekStart = ensureWeeklyLogWeek(ch, platform);
    updateWeeklyLogWeekRangeLabel(ch, platform);
    const label = q(ch, 'UnmatchedLabel', platform);
    if (label) {
      label.textContent = weekStart ? `· ${formatDate(weekStart)} 주` : '';
    }

    const rows = BremStorage.settlementUnmatched.getByWeek({
      weekStart,
      platform,
      kind: 'weekly',
      channel: ch
    }).sort((a, b) => b.savedAt.localeCompare(a.savedAt));

    if (!rows.length) {
      rowsEl.innerHTML = `<tr><td colspan="8" class="empty">${formatDate(weekStart)} 주 ${platformLabel(platform)} 주정산 미매칭 기사가 없습니다.</td></tr>`;
      return;
    }

    rowsEl.innerHTML = rows.map(record => {
      const periodLabel = record.period && record.endDate
        ? `${escapeHtml(record.period)} ~ ${escapeHtml(record.endDate)}`
        : '-';
      const idValue = platform === 'baemin'
        ? (record.baeminUserId || '-')
        : (record.coupangLoginKey || '-');
      return `
      <tr>
        <td>${periodLabel}</td>
        <td>${escapeHtml(window.BremCoupangRegion?.coupangSettlementRegionLabel?.(record) || record.region || '-')}</td>
        <td>${escapeHtml(record.rawName || record.name)}</td>
        <td>${escapeHtml(idValue)}</td>
        <td>${formatNumber(record.orderCount)}</td>
        <td>${escapeHtml(record.sourceFileName || '-')}</td>
        <td>${formatDate(String(record.savedAt || '').slice(0, 10))}</td>
        <td>
          <button type="button" class="small-btn" data-weekly-retry-unmatched="${record.id}">재시도</button>
        </td>
      </tr>
    `;
    }).join('');
  }

  function retryWeeklyUnmatched(channel, platform, options = {}) {
    const ch = normChannel(channel);
    const weekStart = ensureWeeklyLogWeek(ch, platform);
    const recordIds = Array.isArray(options.recordIds) ? options.recordIds : [];
    const pendingCount = BremStorage.settlementUnmatched.getByWeek({
      weekStart,
      platform,
      kind: 'weekly',
      channel: ch
    }).filter(record => !recordIds.length || recordIds.includes(record.id)).length;
    if (!pendingCount) {
      showToast(recordIds.length ? '재시도할 미매칭 기사가 없습니다.' : '선택한 주에 미매칭 기사가 없습니다.');
      return;
    }

    void (async () => {
      try {
        showToast('기사 전체를 불러오는 중입니다. 끝날 때까지 기다려 주세요.');
        const ready = await ensureWeeklyMatchDataReady(ch);
        if (!ready.ok) {
          showToast(ready.message);
          return;
        }
        const result = BremStorage.settlementUnmatched.retryWeeklyMatching({
          platform,
          weekStart,
          recordIds,
          channel: ch
        });
        await BremStorage.flushStorage?.();

        if (result.needsManualSave && result.matched?.length) {
          setPreview(ch, platform, {
            platform,
            channel: ch,
            region: result.region || '',
            startDate: result.startDate,
            endDate: result.endDate,
            fileName: '',
            riders: result.matched,
            previewUnmatched: [],
            callFeeUnit: result.callFeeUnit,
            summary: BremWeeklySettlement.buildWeeklySummary(result.matched, []),
            uploadedAt: new Date().toISOString()
          });
          renderPreview(ch, platform);
          showToast(`매칭 ${result.matchedCount}명 — 저장된 주정산이 없어 미리보기를 열었습니다. 「매칭 기사만 저장」을 눌러주세요.`);
        } else {
          let message = `매칭 재시도: ${result.matchedCount}명`;
          if (result.mergedToSaved) message += ` · 저장된 주정산에 ${result.mergedToSaved}명 반영`;
          if (result.stillUnmatchedCount) message += ` · 미매칭 ${result.stillUnmatchedCount}명 유지`;
          if (!result.matchedCount) {
            message = '새로 등록한 기사와 매칭되지 않았습니다. 배민 User ID·쿠팡 ID를 확인하세요.';
          }
          showToast(message);
        }

        renderWeeklyUnmatched(ch, platform);
        renderSavedList(ch, platform);
        if (typeof BremPromotionApplyAdmin !== 'undefined') BremPromotionApplyAdmin.refresh();
      } catch (error) {
        console.error('[BREM] weekly unmatched retry failed:', error);
        showToast(error.message || '매칭 재시도에 실패했습니다.');
      }
    })();
  }

  function writeDirectCallFeeInputs(platform, unit) {
    const previewEl = q('direct', 'CallFee', platform);
    const formEl = $(`#weeklySettlementDirectCallFeeForm-${platform}`);
    if (previewEl) previewEl.value = String(unit);
    if (formEl) formEl.value = String(unit);
  }

  function applyWeeklyCallFeeToLog(log, unit) {
    const record = BremStorage.weeklySettlements.getById(log.linkedRecordId, 'direct')
      || BremStorage.weeklySettlements.getById(log.linkedRecordId);
    if (!record?.riders?.length) return null;
    const saved = BremStorage.weeklySettlements.save(record, { callFeeUnit: unit });
    BremStorage.settlementUploadLogs.update(log.id, {
      callFeeUnit: unit,
      linkedRecordId: saved.id,
      matchedCount: saved.riders.length,
      status: 'saved'
    });
    return saved;
  }

  function refreshAfterCallFee(platform) {
    renderSavedList('direct', platform);
    if (typeof BremSettlementResultDirect !== 'undefined') {
      void BremSettlementResultDirect.refresh?.(platform);
    }
    if (typeof BremFinalDeposit !== 'undefined') void BremFinalDeposit.refresh?.();
  }

  async function editWeeklySettlementCallFee(logId) {
    const log = BremStorage.settlementUploadLogs.getById(logId);
    if (!log || log.kind !== 'weekly' || log.channel !== 'direct' || !log.linkedRecordId) {
      showToast('수수료를 수정할 직계약 주정산 기록을 찾지 못했습니다.');
      return;
    }
    const record = BremStorage.weeklySettlements.getById(log.linkedRecordId, 'direct')
      || BremStorage.weeklySettlements.getById(log.linkedRecordId);
    if (!record?.riders?.length) {
      showToast('저장된 주정산 기사 데이터가 없어 수수료를 수정할 수 없습니다.');
      return;
    }
    const platform = record.platform || log.platform;
    const unit = await window.BremCallFeeDialog?.open?.({
      kind: 'weekly',
      platform,
      fileName: log.fileName || record.fileName || '',
      period: record.startDate && record.endDate
        ? `${record.startDate} ~ ${record.endDate}`
        : (record.startDate || log.period),
      totalCalls: weeklyRecordCallCount(record),
      initialValue: resolveWeeklyLogCallFeeUnit(log)
    });
    if (unit == null) return;

    const saved = applyWeeklyCallFeeToLog(log, unit);
    if (!saved) {
      showToast('저장된 주정산 기사 데이터가 없어 수수료를 수정할 수 없습니다.');
      return;
    }
    writeDirectCallFeeInputs(platform, unit);
    await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());
    if (state.detailId === saved.id) renderDetail(saved);
    refreshAfterCallFee(platform);
    showToast(
      `${platformLabel(platform)} ${formatDate(record.startDate)} 주정산 콜수수료를 `
      + `${formatNumber(unit)}원/콜로 수정해 정산결과에 재반영했습니다.`
    );
  }

  async function applyWeekCallFee(channel, platform) {
    const ch = normChannel(channel);
    if (ch !== 'direct') return;
    const weekStart = ensureWeeklyLogWeek(ch, platform);
    const list = BremStorage.settlementUploadLogs.getFiltered({
      kind: 'weekly',
      platform,
      weekStart,
      channel: ch
    }).filter(item => item.linkedRecordId);
    const rowsEl = q(ch, 'SavedRows', platform);
    const selected = new Set(
      [...(rowsEl?.querySelectorAll('input[data-weekly-merge-id]:checked') || [])]
        .map(box => String(box.dataset.weeklyMergeId || '').trim())
        .filter(Boolean)
    );
    const targets = selected.size
      ? list.filter(item => selected.has(String(item.linkedRecordId)))
      : list;
    if (!targets.length) {
      showToast('수수료를 넣을 저장된 주정산서가 없습니다.');
      return;
    }
    const totalCalls = targets.reduce((sum, item) => {
      const record = BremStorage.weeklySettlements.getById(item.linkedRecordId, 'direct')
        || BremStorage.weeklySettlements.getById(item.linkedRecordId);
      return sum + weeklyRecordCallCount(record);
    }, 0);
    const initial = targets.map(resolveWeeklyLogCallFeeUnit).find(unit => unit != null)
      ?? readDirectCallFeeUnit(platform)
      ?? window.BremStorage?.payrollDailySettlement?.getFees?.(platform)?.callFee
      ?? '';
    const unit = await window.BremCallFeeDialog?.open?.({
      kind: 'weekly',
      platform,
      fileName: selected.size ? `선택한 ${targets.length}건` : `${formatDate(weekStart)}(수) 주 ${targets.length}건`,
      period: `${weekStart} ~ ${weekEndKey(weekStart)}`,
      totalCalls,
      initialValue: initial
    });
    if (unit == null) return;
    let savedCount = 0;
    targets.forEach(item => {
      if (applyWeeklyCallFeeToLog(item, unit)) savedCount += 1;
    });
    writeDirectCallFeeInputs(platform, unit);
    await BremStorage.awaitPersist?.(BremStorage.flushStorage?.());
    refreshAfterCallFee(platform);
    showToast(
      `${platformLabel(platform)} ${formatDate(weekStart)}(수) 주 ${savedCount}건 · 콜수수료 ${formatNumber(unit)}원/콜 반영`
    );
  }

  function renderSavedList(channel, platform) {
    const ch = normChannel(channel);
    const rowsEl = q(ch, 'SavedRows', platform);
    if (!rowsEl) return;

    BremStorage.settlementUploadLogs.syncWeeklyFromSavedRecords(ch);
    const weekStart = ensureWeeklyLogWeek(ch, platform);
    updateWeeklyLogWeekRangeLabel(ch, platform);

    const list = BremStorage.settlementUploadLogs.getFiltered({
      kind: 'weekly',
      platform,
      weekStart,
      channel: ch
    });

    if (!list.length) {
      rowsEl.innerHTML = `<tr><td colspan="10" class="empty">${formatDate(weekStart)} 주에 업로드한 ${platformLabel(platform)} 주정산 기록이 없습니다.</td></tr>`;
      return;
    }

    rowsEl.innerHTML = list.map(item => {
      const periodLabel = item.startDate && item.endDate
        ? `${escapeHtml(item.startDate)} ~ ${escapeHtml(item.endDate)}`
        : '-';
      const detailBtn = item.linkedRecordId
        ? `<button type="button" class="small-btn" data-weekly-detail="${escapeHtml(item.linkedRecordId)}">상세</button>`
        : '';
      const settlementDeleteBtn = item.linkedRecordId
        ? `<button type="button" class="small-btn danger-btn" data-weekly-delete="${escapeHtml(item.linkedRecordId)}">정산 삭제</button>`
        : '';
      const callFeeEditBtn = ch === 'direct' && item.linkedRecordId
        ? `<button type="button" class="small-btn" data-weekly-edit-call-fee="${escapeHtml(item.id)}">수수료 수정</button>`
        : '';
      const mergeCell = item.linkedRecordId
        ? `<td><input type="checkbox" data-weekly-merge-id="${escapeHtml(item.linkedRecordId)}"></td>`
        : '<td></td>';
      return `
      <tr>
        ${mergeCell}
        <td>${formatDate(item.weekStart)} ~ ${formatDate(item.weekEnd)}</td>
        <td>${formatPartCell(item)}</td>
        <td>${escapeHtml(window.BremCoupangRegion?.coupangSettlementRegionLabel?.(item) || item.region || '-')}</td>
        <td>${periodLabel}</td>
        <td>${escapeHtml(item.fileName || '-')} ${formatCallFeeLogBadge(resolveWeeklyLogCallFeeUnit(item), ch === 'direct')}</td>
        <td>${escapeHtml(uploadLogStatusLabel(item.status))}</td>
        <td>${formatNumber(item.matchedCount)}명</td>
        <td>${formatDate(String(item.uploadedAt || '').slice(0, 10))}</td>
        <td class="promotion-rule-actions">
          ${detailBtn}
          ${callFeeEditBtn}
          ${settlementDeleteBtn}
          <button type="button" class="small-btn danger-btn" data-weekly-delete-log="${escapeHtml(item.id)}">기록 삭제</button>
        </td>
      </tr>
    `;
    }).join('');
    syncWeeklyMergeSelectAll(ch, platform);
  }

  function syncWeeklyMergeSelectAll(channel, platform) {
    const box = q(channel, 'MergeSelectAll', platform);
    const rowsEl = q(channel, 'SavedRows', platform);
    if (!box || !rowsEl) return;
    const boxes = [...rowsEl.querySelectorAll('input[data-weekly-merge-id]')];
    box.checked = boxes.length > 0 && boxes.every(item => item.checked);
    box.indeterminate = boxes.some(item => item.checked) && !box.checked;
  }

  async function mergeSelectedSavedSettlements(channel, platform) {
    const ch = normChannel(channel);
    const rowsEl = q(ch, 'SavedRows', platform);
    const ids = [...new Set(
      [...(rowsEl?.querySelectorAll('input[data-weekly-merge-id]:checked') || [])]
        .map(box => String(box.dataset.weeklyMergeId || '').trim())
        .filter(Boolean)
    )];
    if (ids.length < 2) {
      showToast('합칠 정산서를 2건 이상 선택하세요.');
      return;
    }
    const records = ids
      .map(id => BremStorage.weeklySettlements.getById(id, ch) || BremStorage.weeklySettlements.getById(id))
      .filter(Boolean);
    if (records.length < 2) {
      showToast('선택한 정산서를 찾지 못했습니다.');
      return;
    }
    const labels = records.map(item => window.BremCoupangRegion?.coupangSettlementRegionLabel?.(item) || item.region || item.fileName || item.id).join('\n+ ');
    const mergeHelp = platform === 'coupang'
      ? '쿠팡ID(ERP ID)가 같은 사람은 콜수·배달료·보험·세금을 더합니다. 그 기사에 배민ID가 있으면 같이 붙습니다. 상세에서 항목별 합산을 볼 수 있습니다.'
      : '같은 기사는 콜수·배달료를 더하고, 표기는 지역A + 지역B 로 남습니다.';
    if (!window.confirm(`선택한 ${records.length}건을 합칠까요?\n${mergeHelp}\n\n${labels}`)) {
      return;
    }
    const result = BremWeeklySettlement.mergeSelectedWeeklySettlements(records, { channel: ch });
    if (!result?.ok) {
      showToast(result?.error || '합치지 못했습니다.');
      return;
    }
    await BremStorage.flushStorage?.();
    renderSavedList(ch, platform);
    showToast(
      `정산서 ${result.mergedCount}건을 합쳤습니다. ${result.mergeNote || '같은 기사 콜수·금액이 다시 계산됩니다.'}`
    );
  }

  function renderDetail(record) {
    const card = $('#weeklySettlementDetailCard');
    if (!card || !record) return;
    state.detailId = record.id;
    card.hidden = false;
    const period = BremWeeklySettlement.resolveWeeklyComparePeriod(record);
    const refreshedRiders = (record.riders || []).map(rider => (
      BremWeeklySettlement.refreshRiderCallMatch(rider, {
        platform: record.platform,
        startDate: period.startDate,
        endDate: period.endDate
      })
    ));
    const mismatchCount = refreshedRiders.filter(r => isMismatchRider(r)).length;
    const orderLabel = platformWeeklyOrderLabel(record.platform);
    const idLabel = platformMatchIdLabel(record.platform);
    const channelLabel = (record.channel === 'direct') ? ' · 직계약' : '';
    const callFeeUnitRider = refreshedRiders.find(rider => (
      rider?.amounts?.callFeeUnit != null && rider.amounts.callFeeUnit !== ''
    ) || (rider?.callFeeUnit != null && rider.callFeeUnit !== ''));
    const detailCallFeeUnit = callFeeUnitRider
      ? Math.max(0, Math.round(Number(
        callFeeUnitRider.amounts?.callFeeUnit ?? callFeeUnitRider.callFeeUnit
      ) || 0))
      : null;
    const detailCallFees = refreshedRiders.map(rider => riderCallFee(rider));
    const detailCallFeeTotal = detailCallFees.reduce((sum, fee) => sum + Number(fee || 0), 0);
    const detailCallCount = refreshedRiders.reduce(
      (sum, rider) => sum + Math.max(0, Number(rider.weeklyOrderCount || 0)),
      0
    );
    const callFeeMeta = record.channel === 'direct'
      ? (detailCallFees.some(fee => fee == null)
        ? '<p>콜수수료 반영: <strong>저장 단가 확인 불가</strong></p>'
        : (detailCallFeeTotal === 0
          ? '<p>콜수수료 반영: <strong>차감 없음 (0원)</strong></p>'
          : `<p>콜수수료 반영: <strong>${formatNumber(detailCallFeeTotal)}원 차감</strong>${detailCallFeeUnit == null ? '' : ` (${formatNumber(detailCallFeeUnit)}원/콜 × ${formatNumber(detailCallCount)}콜)`}</p>`))
      : '';
    $('#weeklySettlementDetailTitle').textContent = `${platformLabel(record.platform)} · ${window.BremCoupangRegion?.coupangSettlementRegionLabel?.(record) || record.region}${channelLabel}`;
    $('#weeklySettlementDetailMeta').innerHTML = `
      <p>정산기간: <strong>${escapeHtml(period.startDate)} ~ ${escapeHtml(period.endDate)}</strong> (수~화 7일)</p>
      <p>매칭 ${formatNumber(record.summary.matchedRiders)}명: <strong>${escapeHtml(record.matchedNamesLabel || '-')}</strong></p>
      ${callFeeMeta}
      ${mismatchCount ? `<p class="weekly-call-mismatch-banner">⚠ 콜수 불일치 ${formatNumber(mismatchCount)}명 — 여러 권역 콜이면 「콜수무시 승인」으로 정산을 진행하세요. (시스템 콜수는 유지)</p>` : ''}
    `;
    const detailIsDirectAmount = isDirectAmountView(record.channel, record.platform);
    const headEl = $('#weeklySettlementDetailHead');
    if (headEl) {
      headEl.innerHTML = `<tr>
            <th>기사명</th>
            <th>원본 이름</th>
            <th>${escapeHtml(idLabel)}</th>
            <th>주간 ${escapeHtml(orderLabel)}</th>
            ${directAmountHeadCells(record.channel, record.platform)}
            <th>시스템 콜수</th>
            <th>콜수 일치</th>
            <th>경고</th>
            <th>분석 · 적용</th>
          </tr>`;
    }
    const auditContext = {
      platform: record.platform,
      channel: normChannel(record.channel),
      startDate: period.startDate,
      endDate: period.endDate,
      settlementId: record.id || ''
    };
    $('#weeklySettlementDetailRows').innerHTML = [...refreshedRiders]
      .sort(byDriverName(r => r.driverName || r.riderName))
      .map(rider => {
      const warningText = formatCallMismatchWarnings(rider);
      return `
      <tr${isMismatchRider(rider) ? ' class="promotion-row-unpaid"' : ''}>
        <td><strong>${escapeHtml(rider.driverName || rider.riderName)}</strong></td>
        <td>${escapeHtml(rider.originalName)}</td>
        <td>${riderMatchIdTag(rider, record.platform)}</td>
        <td>${formatNumber(rider.weeklyOrderCount)}</td>
        ${detailIsDirectAmount ? directAmountBodyCells(rider, record.channel, record.platform) : ''}
        <td>${formatNumber(rider.systemCallCount)}</td>
        <td>${callCountStatusHtml(rider)}</td>
        <td class="weekly-warning-cell weekly-mismatch-detail">${warningText}</td>
        <td>${renderCallAuditButton(rider, auditContext)}</td>
      </tr>
    `;
    }).join('');
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function setCallCountIgnoredForRider(params = {}) {
    const driverId = String(params.driverId || '').trim();
    const platform = params.platform || 'coupang';
    const channel = normChannel(params.channel);
    const settlementId = String(params.settlementId || '').trim();
    const driverLabel = params.driverLabel || '기사';
    const ignored = params.ignored === true;

    if (!driverId) {
      showToast('매칭된 기사가 없어 처리할 수 없습니다.');
      return;
    }

    if (ignored) {
      const ok = window.confirm(
        [
          `${driverLabel} · 콜수무시 승인할까요?`,
          '',
          '· 시스템 콜수(여러 권역 합계)는 그대로 둡니다',
          '· 주간서 정산금액은 그대로 정산결과에 반영됩니다',
          '· 「주간서 기준 입력」처럼 콜수를 덮어쓰지 않습니다'
        ].join('\n')
      );
      if (!ok) return;
    }

    try {
      const saved = settlementId ? BremStorage.weeklySettlements.getById(settlementId) : null;
      if (saved) {
        const updated = BremWeeklySettlement.setRiderCallCountIgnored(saved, driverId, ignored);
        updated.channel = normChannel(saved.channel || channel);
        BremWeeklySettlement.saveWeeklySettlement(updated);
        await BremStorage?.awaitPersist?.(BremStorage.flushStorage?.());
        if (state.detailId === settlementId) renderDetail(updated);
      }

      const preview = getPreview(channel, platform);
      if (preview) {
        const nextPreview = BremWeeklySettlement.setRiderCallCountIgnored(preview, driverId, ignored);
        setPreview(channel, platform, nextPreview);
        renderPreview(channel, platform);
      } else if (!saved) {
        showToast('정산서 미리보기 또는 저장 기록을 찾지 못했습니다.');
        return;
      }

      renderSavedList(channel, platform);
      showToast(
        ignored
          ? `${driverLabel} · 콜수무시 승인 완료 (시스템 콜수 유지 · 정산금액 반영)`
          : `${driverLabel} · 콜수무시 승인을 취소했습니다.`
      );
    } catch (error) {
      console.error('[call-count-ignore]', error);
      showToast(error.message || '콜수무시 처리에 실패했습니다.');
    }
  }

  function hideDetail() {
    state.detailId = '';
    const card = $('#weeklySettlementDetailCard');
    if (card) card.hidden = true;
  }

  function channelFromEvent(event) {
    const section = event.target.closest('.section');
    return section?.id === 'weekly-settlement-direct' ? 'direct' : 'bro';
  }

  function platformFromEvent(event) {
    const panel = event.target.closest('.admin-platform-panel[data-platform]');
    return panel?.dataset?.platform || 'coupang';
  }

  function bindPlatformEvents(channel, platform) {
    const ch = normChannel(channel);
    if (ch === 'direct') {
      prefillDirectCallFeeUnit(platform);
      const previewCallFee = q(ch, 'CallFee', platform);
      const formCallFee = $(`#weeklySettlementDirectCallFeeForm-${platform}`);
      [previewCallFee, formCallFee].forEach(input => {
        input?.addEventListener('input', event => {
          const other = event.currentTarget === previewCallFee ? formCallFee : previewCallFee;
          if (other) other.value = event.currentTarget.value;
          const record = getPreview(ch, platform);
          if (!record) return;
          const unit = window.BremCallFeeDialog?.normalizeUnit?.(event.currentTarget.value);
          if (unit == null) {
            delete record.callFeeUnit;
            if (record.uploadLogId) {
              BremStorage.settlementUploadLogs.update(record.uploadLogId, { callFeeUnit: null });
              void BremStorage.flushStorage?.();
            }
            renderPreview(ch, platform);
            return;
          }
          setDirectPreviewCallFeeUnit(platform, unit);
          void BremStorage.flushStorage?.();
        });
      });
    }
    q(ch, 'UploadForm', platform)?.addEventListener('submit', event => {
      event.preventDefault();
      uploadAndMatch(ch, platform);
    });
    q(ch, 'SaveBtn', platform)?.addEventListener('click', () => savePreview(ch, platform));
    q(ch, 'CancelBtn', platform)?.addEventListener('click', () => {
      setPreview(ch, platform, null);
      renderPreview(ch, platform);
    });
    q(ch, 'File', platform)?.addEventListener('change', () => {
      if (platform === 'baemin') {
        syncBaeminPeriodFields(ch, collectBaeminFileNames(ch));
        return;
      }
      applyFilenameHints(ch, platform, q(ch, 'File', platform)?.files?.[0]?.name || '');
    });
    if (platform === 'coupang') {
      q(ch, 'File2', platform)?.addEventListener('change', () => {
        const first = q(ch, 'File', platform)?.files?.[0]?.name;
        applyFilenameHints(ch, platform, first || q(ch, 'File2', platform)?.files?.[0]?.name || '');
      });
    }
    if (platform === 'baemin') {
      q(ch, 'File2', platform)?.addEventListener('change', () => {
        syncBaeminPeriodFields(ch, collectBaeminFileNames(ch));
      });
      // 시작·종료를 손으로 고쳐도 주차 표시는 항상 따라가게
      const syncLabelFromInputs = () => {
        const start = q(ch, 'StartDate', 'baemin')?.value || '';
        const end = q(ch, 'EndDate', 'baemin')?.value || '';
        const weekLabelInput = q(ch, 'WeekLabel', 'baemin');
        if (weekLabelInput && start && end) weekLabelInput.value = `${start} ~ ${end}`;
        const logWeekInput = q(ch, 'LogWeek', 'baemin');
        if (logWeekInput && start) {
          const wk = settlementWeekStartKey(start);
          logWeekInput.value = wk;
          state.weeklyLogWeekByChannel[ch].baemin = wk;
        }
      };
      q(ch, 'StartDate', 'baemin')?.addEventListener('change', syncLabelFromInputs);
      q(ch, 'EndDate', 'baemin')?.addEventListener('change', syncLabelFromInputs);
    }
    if (platform === 'coupang') {
      q(ch, 'BaseDate', 'coupang')?.addEventListener('change', () => fillCoupangDatesFromBase(ch));
    }
    q(ch, 'LogWeek', platform)?.addEventListener('change', event => {
      const picked = weekStartKey(event.target.value || weekStartKey());
      state.weeklyLogWeekByChannel[ch][platform] = picked;
      event.target.value = picked;
      renderSavedList(ch, platform);
      renderWeeklyUnmatched(ch, platform);
    });
    q(ch, 'UnmatchedRetryBtn', platform)?.addEventListener('click', () => {
      retryWeeklyUnmatched(ch, platform);
    });
    q(ch, 'FeeBtn', platform)?.addEventListener('click', () => {
      void applyWeekCallFee(ch, platform);
    });
    q(ch, 'MergeBtn', platform)?.addEventListener('click', () => {
      void mergeSelectedSavedSettlements(ch, platform);
    });
    q(ch, 'MergeSelectAll', platform)?.addEventListener('change', event => {
      const rowsEl = q(ch, 'SavedRows', platform);
      [...(rowsEl?.querySelectorAll('input[data-weekly-merge-id]') || [])]
        .forEach(box => { box.checked = event.target.checked; });
    });
    q(ch, 'SavedRows', platform)?.addEventListener('change', event => {
      if (event.target?.matches?.('input[data-weekly-merge-id]')) {
        syncWeeklyMergeSelectAll(ch, platform);
      }
    });
    q(ch, 'SavedRows', platform)?.addEventListener('click', event => {
      const tagBtn = event.target?.closest?.('[data-weekly-tag]');
      if (!tagBtn) return;
      void editSettlementPartTag(ch, platform, tagBtn.dataset.weeklyTag);
    });
    const form = q(ch, 'UploadForm', platform);
    form?.querySelectorAll('[data-part-tag]')?.forEach(btn => {
      btn.addEventListener('click', () => {
        const input = q(ch, 'PartTag', platform);
        if (input) input.value = btn.getAttribute('data-part-tag') || '';
      });
    });
    const syncPartWeek = () => syncPartWeekLabel(ch, platform);
    q(ch, 'StartDate', platform)?.addEventListener('change', syncPartWeek);
    q(ch, 'EndDate', platform)?.addEventListener('change', syncPartWeek);
    q(ch, 'BaseDate', platform)?.addEventListener('change', syncPartWeek);
    syncPartWeek();
    if (ch === 'direct' && platform === 'baemin') {
      q(ch, 'ApplySheetPayoutBtn', platform)?.addEventListener('click', () => {
        applySelectedSheetPayout(ch, platform);
      });
      q(ch, 'SelectAll', platform)?.addEventListener('change', event => {
        const rowsEl = q(ch, 'PreviewRows', platform);
        [...(rowsEl?.querySelectorAll('input[data-weekly-payout-key]') || [])]
          .forEach(box => { box.checked = event.target.checked; });
      });
      q(ch, 'PreviewRows', platform)?.addEventListener('change', event => {
        if (event.target?.matches?.('input[data-weekly-payout-key]')) {
          syncBaeminPayoutSelectAll(ch);
        }
      });
    }
  }

  // 주정산서 삭제는 정산서 자체 + 업로드 로그 + 그 정산서에 붙은 프로모션/기타지급까지
  // 한 번에 정리해야 한다. 하나라도 남으면 정산결과·최종입금에 삭제한 건이 계속 보인다.
  async function removeSettlementRecord(recordId, options = {}) {
    const id = String(recordId || '').trim();
    if (!id) return;
    const record = await BremWeeklySettlement.deleteDirectSettlementCascade(id, {
      logId: options.logId
    });
    const channel = normChannel(record?.channel || options.fallbackChannel);
    const platform = record?.platform || options.fallbackPlatform || 'coupang';

    if (state.detailId === id) hideDetail();
    renderSavedList(channel, platform);
    if (typeof BremPromotionApplyAdmin !== 'undefined') BremPromotionApplyAdmin.refresh();
    if (typeof BremDirectAdjustmentAdmin !== 'undefined') BremDirectAdjustmentAdmin.refresh?.(platform);
    // 각 화면이 보고 있던 플랫폼은 그대로 두고 다시 그리게 한다.
    if (typeof BremSettlementResultDirect !== 'undefined') {
      void BremSettlementResultDirect.refresh?.(BremSettlementResultDirect.state?.platform);
    }
    if (typeof BremFinalDeposit !== 'undefined') void BremFinalDeposit.refresh?.();
    showToast(options.message || '주간정산이 삭제되었습니다.');
  }

  function bindEvents() {
    if (bindEvents.bound) return;
    bindEvents.bound = true;
    CHANNELS.forEach(channel => {
      PLATFORMS.forEach(platform => bindPlatformEvents(channel, platform));
    });
    $('#weeklySettlementDetailClose')?.addEventListener('click', hideDetail);
    $('#weeklySettlementCallAuditClose')?.addEventListener('click', hideCallAudit);
    document.addEventListener('click', event => {
      const auditBtn = event.target.closest('[data-weekly-call-audit]');
      if (auditBtn) {
        openCallAudit({
          driverId: auditBtn.dataset.driverId,
          platform: auditBtn.dataset.platform,
          startDate: auditBtn.dataset.startDate,
          endDate: auditBtn.dataset.endDate,
          weeklyOrderCount: Number(auditBtn.dataset.weeklyOrderCount || 0),
          storedSystemCallCount: Number(auditBtn.dataset.storedSystemCallCount || 0),
          driverLabel: auditBtn.dataset.driverLabel || ''
        });
        return;
      }
      const applyCallBtn = event.target.closest('[data-weekly-apply-call]');
      if (applyCallBtn) {
        void applyWeeklyCallFromReport({
          driverId: applyCallBtn.dataset.driverId,
          platform: applyCallBtn.dataset.platform,
          channel: applyCallBtn.dataset.channel || 'bro',
          startDate: applyCallBtn.dataset.startDate,
          endDate: applyCallBtn.dataset.endDate,
          weeklyOrderCount: Number(applyCallBtn.dataset.weeklyOrderCount || 0),
          driverLabel: applyCallBtn.dataset.driverLabel || ''
        });
        return;
      }
      const ignoreCallBtn = event.target.closest('[data-weekly-ignore-call]');
      if (ignoreCallBtn) {
        void setCallCountIgnoredForRider({
          driverId: ignoreCallBtn.dataset.driverId,
          platform: ignoreCallBtn.dataset.platform,
          channel: ignoreCallBtn.dataset.channel || 'bro',
          settlementId: ignoreCallBtn.dataset.settlementId || '',
          driverLabel: ignoreCallBtn.dataset.driverLabel || '',
          ignored: true
        });
        return;
      }
      const undoIgnoreCallBtn = event.target.closest('[data-weekly-undo-ignore-call]');
      if (undoIgnoreCallBtn) {
        void setCallCountIgnoredForRider({
          driverId: undoIgnoreCallBtn.dataset.driverId,
          platform: undoIgnoreCallBtn.dataset.platform,
          channel: undoIgnoreCallBtn.dataset.channel || 'bro',
          settlementId: undoIgnoreCallBtn.dataset.settlementId || '',
          driverLabel: undoIgnoreCallBtn.dataset.driverLabel || '',
          ignored: false
        });
        return;
      }
      const weeklyRetryBtn = event.target.closest('[data-weekly-retry-unmatched]');
      if (weeklyRetryBtn) {
        const channel = channelFromEvent(event);
        const platform = platformFromEvent(event);
        retryWeeklyUnmatched(channel, platform, { recordIds: [weeklyRetryBtn.dataset.weeklyRetryUnmatched] });
        return;
      }
      const detailBtn = event.target.closest('[data-weekly-detail]');
      if (detailBtn) {
        const record = BremStorage.weeklySettlements.getById(detailBtn.dataset.weeklyDetail);
        if (record) renderDetail(record);
        return;
      }
      const editCallFeeBtn = event.target.closest('[data-weekly-edit-call-fee]');
      if (editCallFeeBtn) {
        void editWeeklySettlementCallFee(editCallFeeBtn.dataset.weeklyEditCallFee);
        return;
      }
      const deleteBtn = event.target.closest('[data-weekly-delete]');
      if (deleteBtn) {
        if (!window.confirm('저장된 주간정산을 삭제할까요?\n정산결과·최종입금에서도 함께 사라집니다.')) return;
        void removeSettlementRecord(deleteBtn.dataset.weeklyDelete, {
          fallbackChannel: channelFromEvent(event),
          fallbackPlatform: platformFromEvent(event),
          message: '주간정산이 삭제되었습니다.'
        });
        return;
      }
      const deleteLogBtn = event.target.closest('[data-weekly-delete-log]');
      if (deleteLogBtn) {
        const log = BremStorage.settlementUploadLogs.getById(deleteLogBtn.dataset.weeklyDeleteLog);
        const channel = channelFromEvent(event);
        const platform = log?.platform || platformFromEvent(event);
        // 저장된 정산서가 딸린 기록은 로그만 지워도 소용이 없다. 정산서가 남아 있으면
        // 목록을 다시 그릴 때 syncWeeklyFromSavedRecords 가 로그를 되살리고,
        // 정산결과·최종입금에도 그대로 남는다. 그래서 정산서까지 함께 지운다.
        if (log?.linkedRecordId) {
          if (!window.confirm('이 기록에는 저장된 주간정산이 딸려 있습니다.\n기록과 정산서를 함께 삭제할까요? (정산결과·최종입금에서도 사라집니다)')) return;
          void removeSettlementRecord(log.linkedRecordId, {
            fallbackChannel: channel,
            fallbackPlatform: platform,
            logId: deleteLogBtn.dataset.weeklyDeleteLog,
            message: '업로드 기록과 주간정산이 삭제되었습니다.'
          });
          return;
        }
        if (!window.confirm('업로드 기록을 삭제할까요?')) return;
        BremStorage.settlementUploadLogs.remove(deleteLogBtn.dataset.weeklyDeleteLog);
        void BremStorage.flushStorage?.().then(() => {
          renderSavedList(channel, platform);
          showToast('업로드 기록이 삭제되었습니다.');
        });
      }
    });
  }

  function refresh(channelFilter) {
    const channels = (channelFilter === 'bro' || channelFilter === 'direct')
      ? [channelFilter]
      : CHANNELS;
    channels.forEach(channel => {
      if (!$(`#${sectionIdFor(channel)}`)) return;
      PLATFORMS.forEach(platform => {
        renderPreview(channel, platform);
        renderSavedList(channel, platform);
        renderWeeklyUnmatched(channel, platform);
      });
    });
  }

  function init() {
    if (!$('#weekly-settlement') && !$('#weekly-settlement-direct')) return;
    bindEvents();
    refresh();
  }

  return { init, refresh, hideDetail };
})();

document.addEventListener('DOMContentLoaded', () => {
  BremWeeklySettlementAdmin.init();
});
