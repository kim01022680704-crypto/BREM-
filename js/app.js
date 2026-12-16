(async function () {
  const {
    makeDriverLoginId,
    normalizePhone,
    formatResidentNumber,
    normalizeLoginPassword,
    DEFAULT_DRIVER_PASSWORD,
    DRIVER_SENSITIVE_FIELDS,
    isDriverFieldHidden,
    updateDriverTotal,
    showToast: showToastUtil,
    findDuplicateDrivers
  } = window.BremDriverUtils;

  const form = document.getElementById('driverForm');
  if (!form) return;

  const pageParams = new URLSearchParams(window.location.search);
  if (!pageParams.get('edit') && !pageParams.get('register')) {
    window.location.replace('drivers.html');
    return;
  }

  async function ensureAdminAccess() {
    return window.BremDriverProgramAccess?.ensure?.() ?? false;
  }

  const driverIdInput = document.getElementById('driverId');
  const nameInput = document.getElementById('driverName');
  const phoneInput = document.getElementById('driverPhone');
  const baeminIdInput = document.getElementById('driverBaeminId');
  const platformCoupangInput = document.getElementById('platformCoupang');
  const platformBaeminInput = document.getElementById('platformBaemin');
  const regionBaeminInput = document.getElementById('driverRegionBaemin');
  const regionCoupangInput = document.getElementById('driverRegionCoupang');
  const passwordInput = document.getElementById('driverPassword');
  const residentNumberInput = document.getElementById('driverResidentNumber');
  const bankNameInput = document.getElementById('driverBankName');
  const accountHolderInput = document.getElementById('driverAccountHolder');
  const accountNumberInput = document.getElementById('driverAccountNumber');
  const eventItemInput = document.getElementById('driverEventItem');
  const eventStartButton = document.getElementById('driverEventStartButton');
  const eventStartDateInput = document.getElementById('driverEventStartDate');
  const joinDateInput = document.getElementById('driverJoinDate');
  const statusInput = document.getElementById('driverStatus');
  const memoInput = document.getElementById('driverMemo');
  const submitBtn = document.getElementById('submitBtn');
  const resetBtn = document.getElementById('resetBtn');
  const formTitle = document.getElementById('formTitle');
  const driverTotal = document.getElementById('driverTotal');
  const toast = document.getElementById('toast');
  const resetDriverPasswordBtn = document.getElementById('resetDriverPasswordBtn');
  const hideResidentNumberBtn = document.getElementById('hideResidentNumberBtn');
  const hideAccountNumberBtn = document.getElementById('hideAccountNumberBtn');
  const hideAllResidentNumbersBtn = document.getElementById('hideAllResidentNumbersBtn');
  const unhideAllResidentNumbersBtn = document.getElementById('unhideAllResidentNumbersBtn');
  const residentNumberBulkStatus = document.getElementById('residentNumberBulkStatus');
  let loadedEditPassword = '';
  const residentNumberPrivacyStatus = document.getElementById('residentNumberPrivacyStatus');
  const accountNumberPrivacyStatus = document.getElementById('accountNumberPrivacyStatus');
  const loginIdPreview = document.getElementById('loginIdPreview');

  const SENSITIVE_FIELDS = DRIVER_SENSITIVE_FIELDS.map(field => ({
    ...field,
    input: field.key === 'residentNumber' ? residentNumberInput : accountNumberInput,
    hideBtn: field.key === 'residentNumber' ? hideResidentNumberBtn : hideAccountNumberBtn,
    statusEl: field.key === 'residentNumber' ? residentNumberPrivacyStatus : accountNumberPrivacyStatus,
    formatValue(value) {
      if (field.key === 'residentNumber') return formatResidentNumber(value || '');
      return stripAccountHyphens(value || '');
    }
  }));

  let eventStartDatePicker;
  let platformAutoSync = true;

  function today() {
    // UTC 기준이면 KST 00~09시에 어제 날짜로 가입일이 들어간다 → 서울 기준 고정
    return window.BremDriverUtils?.todayKST?.()
      || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
  }

  function showToast(message) {
    showToastUtil(toast, message);
  }

  function isFieldHidden(driver, fieldKey) {
    return isDriverFieldHidden(driver, fieldKey);
  }

  function updatePrivacyStatusUi(driver) {
    const editing = Boolean(driver?.id);
    SENSITIVE_FIELDS.forEach(field => {
      const hidden = editing && isFieldHidden(driver, field.key);
      if (field.statusEl) {
        field.statusEl.hidden = !editing;
        field.statusEl.textContent = hidden ? '가리기 ON' : '가리기 OFF';
        field.statusEl.classList.toggle('field-privacy-status--on', hidden);
        field.statusEl.classList.toggle('field-privacy-status--off', !hidden);
      }
      if (field.hideBtn) {
        field.hideBtn.hidden = !editing;
        field.hideBtn.textContent = hidden ? field.unhideLabel : field.hideLabel;
        field.hideBtn.classList.toggle('field-hide-btn--active', hidden);
      }
    });

    const all = BremStorage.drivers.getAll();
    const hiddenCount = all.filter(item => isFieldHidden(item, 'residentNumber')).length;
    if (residentNumberBulkStatus) {
      if (!all.length) {
        residentNumberBulkStatus.hidden = true;
        residentNumberBulkStatus.textContent = '';
      } else {
        residentNumberBulkStatus.hidden = false;
        residentNumberBulkStatus.textContent = `주민번호 가림 ${hiddenCount}/${all.length}명`;
        residentNumberBulkStatus.classList.toggle('header-privacy-status--on', hiddenCount === all.length);
        residentNumberBulkStatus.classList.toggle('header-privacy-status--partial', hiddenCount > 0 && hiddenCount < all.length);
        residentNumberBulkStatus.classList.toggle('header-privacy-status--off', hiddenCount === 0);
      }
    }
  }

  function applyAccountLockUi(driver) {
    const locked = Boolean(driver?.accountEditLocked);
    [bankNameInput, accountHolderInput, accountNumberInput].forEach(input => {
      if (!input) return;
      input.readOnly = locked;
      input.title = locked ? '계좌 수정이 잠겨 있습니다.' : '';
    });
    let note = document.getElementById('accountEditLockNote');
    if (!note && accountNumberInput) {
      note = document.createElement('p');
      note.id = 'accountEditLockNote';
      note.className = 'form-note form-note--subtle';
      const section = accountNumberInput.closest('details, .form-section') || accountNumberInput.parentElement;
      section?.appendChild(note);
    }
    if (note) {
      note.hidden = !locked;
      note.textContent = '계좌 수정이 잠겨 있습니다. 기사상세검색에서 잠금을 해제해야 은행·예금주·계좌번호를 바꿀 수 있습니다.';
    }
  }

  function applySensitiveFieldUi(driver) {
    const editing = Boolean(driver?.id);
    SENSITIVE_FIELDS.forEach(field => {
      if (!field.input) return;
      field.input.classList.remove('field-input--masked');
      field.input.readOnly = false;
      field.input.disabled = false;
      field.input.value = editing
        ? field.formatValue(driver?.[field.key] || '')
        : field.input.value;
    });
    updatePrivacyStatusUi(driver);
  }

  function resetSensitiveFieldUi() {
    SENSITIVE_FIELDS.forEach(field => {
      if (!field.input) return;
      field.input.classList.remove('field-input--masked');
      field.input.readOnly = false;
      field.input.disabled = false;
      field.input.value = '';
      if (field.hideBtn) {
        field.hideBtn.hidden = true;
        field.hideBtn.textContent = field.hideLabel;
        field.hideBtn.classList.remove('field-hide-btn--active');
      }
      if (field.statusEl) {
        field.statusEl.hidden = true;
        field.statusEl.textContent = '가리기 OFF';
        field.statusEl.classList.remove('field-privacy-status--on');
        field.statusEl.classList.add('field-privacy-status--off');
      }
    });
    updatePrivacyStatusUi(null);
  }

  async function toggleFieldHidden(fieldKey, label) {
    const id = driverIdInput.value;
    if (!id) return;

    const driver = BremStorage.drivers.getById(id);
    if (!driver) return;

    const currentlyHidden = isFieldHidden(driver, fieldKey);
    try {
      if (!currentlyHidden) {
        if (!window.confirm(`${label} 가리기를 켜시겠습니까?\n기사 전용·기사 목록에서는 표시·수정되지 않습니다.\n(index에서는 계속 확인·수정 가능)`)) return;
        await BremStorage.drivers.setFieldHidden(id, fieldKey, true);
        showToast(`${label} 가리기 ON`);
      } else {
        if (!window.confirm(`${label} 가리기를 해제하시겠습니까?\n기사 전용·기사 목록에서 다시 표시·수정됩니다.`)) return;
        await BremStorage.drivers.setFieldHidden(id, fieldKey, false);
        showToast(`${label} 가리기 OFF`);
      }
      await BremStorage.flushStorage?.();
      editDriver(id);
    } catch (error) {
      showToast(error.message || '가리기 설정 저장에 실패했습니다.');
    }
  }

  async function handleHideAllResidentNumbers() {
    const all = BremStorage.drivers.getAll();
    if (!all.length) {
      showToast('등록된 기사가 없습니다.');
      return;
    }
    const visibleCount = all.filter(driver => !isFieldHidden(driver, 'residentNumber')).length;
    if (!visibleCount) {
      showToast('모든 기사 주민번호가 이미 가려져 있습니다.');
      return;
    }
    if (!window.confirm(`등록된 기사 ${all.length}명의 주민등록번호 가리기를 켜시겠습니까?\n기사 전용·기사 목록에만 적용됩니다.`)) return;
    try {
      await BremStorage.drivers.setFieldHiddenForAll('residentNumber', true);
      await BremStorage.flushStorage?.();
      showToast(`기사 ${all.length}명 주민번호 가리기 ON`);
      const id = driverIdInput.value;
      if (id) editDriver(id);
    } catch (error) {
      showToast(error.message || '가리기 설정 저장에 실패했습니다.');
    }
  }

  async function handleUnhideAllResidentNumbers() {
    const all = BremStorage.drivers.getAll();
    if (!all.length) {
      showToast('등록된 기사가 없습니다.');
      return;
    }
    const hiddenCount = all.filter(driver => isFieldHidden(driver, 'residentNumber')).length;
    if (!hiddenCount) {
      showToast('가려진 주민번호가 없습니다.');
      return;
    }
    if (!window.confirm(`가려진 주민등록번호 ${hiddenCount}명분의 가리기를 해제하시겠습니까?`)) return;
    try {
      await BremStorage.drivers.setFieldHiddenForAll('residentNumber', false);
      await BremStorage.flushStorage?.();
      showToast(`기사 ${hiddenCount}명 주민번호 가리기 OFF`);
      const id = driverIdInput.value;
      if (id) editDriver(id);
    } catch (error) {
      showToast(error.message || '가리기 설정 저장에 실패했습니다.');
    }
  }

  function normalizeResidentNumber(value) {
    return String(value || '').replace(/[^0-9]/g, '');
  }

  let phoneKeepAsIs = false;

  function formatPhoneField(value, keepHyphen) {
    const raw = String(value || '').trim();
    if (keepHyphen && raw.includes('-')) return raw;
    const digits = raw.replace(/\D/g, '').slice(0, 11);
    if (!digits) return '';
    const tenDigit = digits.length <= 10 && !digits.startsWith('010');
    if (digits.length <= 3) return digits;
    if (tenDigit) {
      if (digits.length <= 6) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
      return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6, 10)}`;
    }
    if (digits.length <= 7) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
    return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7, 11)}`;
  }

  function stripAccountHyphens(value) {
    if (window.BremBankName?.normalizeAccountNumber) return window.BremBankName.normalizeAccountNumber(value);
    return String(value || '').replace(/\D/g, '');
  }

  function updateLoginIdPreview() {
    if (!loginIdPreview) return;
    const name = nameInput.value.trim();
    const phone = normalizePhone(phoneInput.value);
    if (!name || phone.length < 4) {
      loginIdPreview.textContent = '이름과 연락처 입력 후 자동 표시';
      return;
    }
    loginIdPreview.textContent = makeDriverLoginId({ name, phone });
  }

  function syncPlatformChecksFromBaeminId() {
    const hasBaeminId = baeminIdInput.value.trim().length > 0;
    platformCoupangInput.checked = true;
    platformBaeminInput.checked = hasBaeminId;
  }

  function ensurePlatformSelection() {
    if (!platformCoupangInput.checked && !platformBaeminInput.checked) {
      platformCoupangInput.checked = true;
      showToast('쿠팡 또는 배민 중 하나 이상 선택해야 합니다.');
    }
  }

  function eventCatalog() {
    return BremStorage.events.getCatalog();
  }

  function renderEventOptions(selectedValue) {
    const items = eventCatalog();
    eventItemInput.innerHTML = '<option value="">미선택</option>';
    items.forEach(item => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = `${item.name} (목표 ${item.targetCount}개)`;
      if (selectedValue && (selectedValue === item.id || selectedValue === item.name)) {
        option.selected = true;
      }
      eventItemInput.appendChild(option);
    });
  }

  function selectedEventItem() {
    const item = eventCatalog().find(eventItem => eventItem.id === eventItemInput.value);
    return {
      id: item ? item.id : '',
      name: item ? item.name : ''
    };
  }

  function refreshHeader() {
    updateDriverTotal(driverTotal);
    updatePrivacyStatusUi(driverIdInput.value ? BremStorage.drivers.getById(driverIdInput.value) : null);
  }

  function configurePasswordFieldForMode(editing, passwordValue = '') {
    if (editing) {
      passwordInput.readOnly = false;
      passwordInput.value = passwordValue || '';
      passwordInput.placeholder = '기사 로그인 비밀번호 (변경 시에만 저장됨)';
      passwordInput.autocomplete = 'off';
      return;
    }
    loadedEditPassword = '';
    passwordInput.readOnly = false;
    passwordInput.placeholder = '1234 또는 주민번호 뒷7자리';
    passwordInput.autocomplete = 'new-password';
    if (!passwordInput.value) passwordInput.value = DEFAULT_DRIVER_PASSWORD;
  }

  function resetForm() {
    form.reset();
    driverIdInput.value = '';
    platformAutoSync = true;
    phoneKeepAsIs = false;
    renderEventOptions('');
    joinDateInput.value = today();
    if (eventStartDatePicker) eventStartDatePicker.setDate('');
    else if (eventStartDateInput) eventStartDateInput.value = '';
    statusInput.value = '근무중';
    baeminIdInput.value = '';
    if (bankNameInput) bankNameInput.value = '';
    if (accountHolderInput) accountHolderInput.value = '';
    if (accountNumberInput) accountNumberInput.value = '';
    passwordInput.value = DEFAULT_DRIVER_PASSWORD;
    configurePasswordFieldForMode(false);
    resetSensitiveFieldUi();
    applyAccountLockUi(null);
    platformCoupangInput.checked = true;
    platformBaeminInput.checked = false;
    formTitle.textContent = '기사 등록';
    submitBtn.textContent = '기사 등록';
    updateLoginIdPreview();
    nameInput.focus();
  }

  function syncDriverEventSettings(driverId, data) {
    const item = eventCatalog().find(eventItem => eventItem.id === data.longEventItemId);
    if (item) {
      BremStorage.events.setDriverItem(driverId, item);
      if (data.longEventStartDate) {
        BremStorage.events.setDriverStartDate(driverId, data.longEventStartDate);
      }
    } else if (!data.longEventItemId) {
      BremStorage.events.setDriverItem(driverId, null);
    }
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function savedCoupangOptionValue(selectEl, saved) {
    const raw = String(saved || '').trim();
    if (!raw || !selectEl) return '';
    const options = [...selectEl.options].filter(option => option.value);
    if (options.some(option => option.value === raw)) return raw;
    const api = window.BremCoupangRegion;
    if (!api?.displayCoupangRegionLabel) return raw;
    const display = api.displayCoupangRegionLabel(raw);
    const tag = api.coupangValueBranchTag?.(raw) || '';
    const city = api.coupangCityMark?.(raw) || '';
    const hits = options.filter(option => {
      if (api.displayCoupangRegionLabel(option.value) !== display) return false;
      const optionTag = api.coupangValueBranchTag?.(option.value) || '';
      if (tag && optionTag !== tag) return false;
      if (!city) return true;
      const optionCity = api.coupangCityMark?.(option.value) || '';
      return !optionCity || optionCity === city;
    });
    if (!tag && !city && hits.length !== 1) return raw;
    return hits.length === 1 ? hits[0].value : raw;
  }

  function normalizeSavedCoupangRegion(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const stripped = raw
      .replace(/\s*·\s*(119|이글스)\s*$/u, '')
      .replace(/\s+(119|이글스)\s*$/u, '')
      .trim();
    const labeled = window.BremCoupangRegion?.displayCoupangRegionLabel?.(stripped) || '';
    if (labeled && !/이글스|119/.test(labeled)) return labeled;
    return stripped;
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

  function ensureSelectValue(selectEl, value) {
    if (!selectEl || !value) return;
    const exists = [...selectEl.options].some(option => option.value === value);
    if (!exists) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = `${value} (저장값)`;
      selectEl.appendChild(option);
    }
    selectEl.value = value;
  }

  async function fillRegionSelects(preferred = {}) {
    if (!regionBaeminInput && !regionCoupangInput) return;
    const token = await BremStorage.resolveAdminAccessToken?.();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const editingId = driverIdInput?.value || '';
    const editingDriver = editingId ? BremStorage.drivers.getById(editingId) : null;
    const keepBaemin = preferred.regionBaemin
      || regionBaeminInput?.value
      || editingDriver?.regionBaemin
      || '';
    const keepCoupang = preferred.regionCoupang
      || regionCoupangInput?.value
      || editingDriver?.regionCoupang
      || '';

    if (regionBaeminInput) {
      try {
        const res = await fetch('/api/admin/baemin-delivery/partner-regions', { headers, credentials: 'same-origin' });
        const payload = await res.json().catch(() => ({}));
        const items = Array.isArray(payload.allItems) ? payload.allItems : (payload.items || []);
        regionBaeminInput.innerHTML = '<option value="">미선택</option>'
          + items.map(item => {
            const label = String(item.regionName || '').trim();
            const partnerId = String(item.partnerId || '').trim();
            if (!label) return '';
            return `<option value="${label}">${label}${partnerId ? ` (${partnerId})` : ''}</option>`;
          }).join('');
        ensureSelectValue(regionBaeminInput, keepBaemin);
      } catch (_) { /* ignore */ }
    }

    if (regionCoupangInput) {
      try {
        const res = await fetch('/api/admin/coupang/vendor-regions', { headers, credentials: 'same-origin' });
        const payload = await res.json().catch(() => ({}));
        const operatingIds = Array.isArray(payload.operatingVendorIds)
          ? new Set(payload.operatingVendorIds.map(id => String(id || '').trim()).filter(Boolean))
          : null;
        const source = Array.isArray(payload.allItems) ? payload.allItems : (payload.items || []);
        const items = operatingIds
          ? source.filter(item => operatingIds.has(String(item.vendorId || '').trim()))
          : source;
        const seen = new Set();
        const options = [];
        items.forEach(item => {
          const vendorName = String(item.vendorName || '').trim();
          const api = window.BremCoupangRegion;
          const text = api?.coupangRegionSelectLabel
            ? api.coupangRegionSelectLabel(vendorName)
            : shortCoupangRegionLabel(vendorName);
          if (!text) return;
          if (seen.has(text)) return;
          seen.add(text);
          options.push(`<option value="${escapeHtml(text)}">${escapeHtml(text)}</option>`);
        });
        options.sort((a, b) => a.localeCompare(b, 'ko'));
        regionCoupangInput.innerHTML = `<option value="">미선택</option>${options.join('')}`;
        ensureSelectValue(regionCoupangInput, savedCoupangOptionValue(regionCoupangInput, keepCoupang));
      } catch (_) { /* ignore */ }
    }
  }

  function getFormData() {
    const eventItem = selectedEventItem();
    const baeminId = baeminIdInput.value.trim();
    return {
      name: nameInput.value.trim(),
      phone: formatPhoneField(phoneInput.value, phoneKeepAsIs),
      residentNumber: normalizeResidentNumber(residentNumberInput?.value || ''),
      password: normalizeLoginPassword(passwordInput.value) || DEFAULT_DRIVER_PASSWORD,
      bankName: window.BremBankName?.normalizeBankName
        ? window.BremBankName.normalizeBankName(bankNameInput ? bankNameInput.value : '')
        : (bankNameInput ? bankNameInput.value.trim() : ''),
      accountHolder: accountHolderInput ? accountHolderInput.value.trim() : '',
      accountNumber: accountNumberInput ? stripAccountHyphens(accountNumberInput.value) : '',
      baeminId,
      platformCoupang: platformCoupangInput.checked,
      platformBaemin: platformBaeminInput.checked,
      regionBaemin: regionBaeminInput ? regionBaeminInput.value.trim() : '',
      regionCoupang: regionCoupangInput ? regionCoupangInput.value.trim() : '',
      longEventItemId: eventItem.id,
      longEventItem: eventItem.name,
      longEventStartDate: eventStartDateInput.value,
      joinDate: joinDateInput.value,
      status: statusInput.value,
      memo: memoInput.value.trim()
    };
  }

  function keepLockedAccount(data) {
    const editingId = driverIdInput?.value || '';
    const driver = editingId ? BremStorage.drivers.getById(editingId) : null;
    if (!driver?.accountEditLocked) return data;
    return {
      ...data,
      bankName: String(driver.bankName || '').trim(),
      accountHolder: String(driver.accountHolder || '').trim(),
      accountNumber: String(driver.accountNumber || '').trim()
    };
  }

  function validateFormData(data) {
    if (!data.name || !data.phone || !data.password || !data.joinDate || !data.status) {
      showToast('필수 항목을 모두 입력해주세요.');
      return false;
    }

    if (!data.platformCoupang && !data.platformBaemin) {
      showToast('쿠팡 또는 배민 중 하나 이상 선택해주세요.');
      return false;
    }

    if (data.platformBaemin && !data.baeminId) {
      showToast('배민 수행 선택 시 배민 아이디를 입력해주세요.');
      return false;
    }

    return true;
  }

  function askDuplicateDecision(data, excludeId) {
    const hits = typeof findDuplicateDrivers === 'function'
      ? findDuplicateDrivers(data, excludeId)
      : [];
    if (!hits.length) return Promise.resolve({ proceed: true });
    if (excludeId && !hits.some(item => item.hard)) {
      return Promise.resolve({ proceed: true });
    }
    if (typeof BremDriverDuplicateDialog?.open !== 'function') {
      showToast(`중복 기사가 있습니다. ${hits[0].reasons.join(' · ')} (${hits[0].driver?.name || ''})`);
      return Promise.resolve({ proceed: false });
    }
    return new Promise(resolve => {
      BremDriverDuplicateDialog.open({
        hits,
        onEdit(driver) {
          if (driver?.id) editDriver(driver.id);
          resolve({ proceed: false });
        },
        onCreateAnyway() {
          resolve({ proceed: true });
        },
        onCancel() {
          resolve({ proceed: false });
        }
      });
    });
  }

  async function ensureStorageReadyForSave() {
    const resume = await BremStorage.resumeSupabaseAfterAuth?.();
    if (!resume?.ok) {
      throw new Error(resume?.message || 'Supabase에 연결되지 않았습니다. 관리자 화면에서 다시 로그인하세요.');
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();

    const data = keepLockedAccount(getFormData());
    if (!validateFormData(data)) return;

    const queryEditId = new URLSearchParams(window.location.search).get('edit');
    const editingId = driverIdInput.value;
    if (queryEditId && editingId !== queryEditId) {
      showToast('기사 정보를 아직 불러오는 중입니다.');
      return;
    }
    const decision = await askDuplicateDecision(data, editingId);
    if (!decision.proceed) return;
    const previousLabel = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = editingId ? '수정 중…' : '등록 중…';

    try {
      await ensureStorageReadyForSave();

      const updateData = editingId ? { ...data } : data;
      if (editingId) {
        const nextPassword = normalizeLoginPassword(passwordInput.value) || '';
        if (nextPassword && nextPassword !== loadedEditPassword) {
          updateData.password = nextPassword;
          updateData.passwordExplicit = true;
        } else {
          delete updateData.password;
        }
      }

      const persist = editingId
        ? BremStorage.drivers.update(editingId, updateData)
        : BremStorage.drivers.create(data);

      const driver = await Promise.resolve(persist);
      const savedDriver = editingId
        ? BremStorage.drivers.getById(editingId)
        : driver;
      if (!savedDriver) return;

      syncDriverEventSettings(savedDriver.id, data);
      await (BremStorage.awaitPersist?.(persist) || BremStorage.flushStorage?.());

      refreshHeader();
      window.BremDbConnectionStatus?.render('driverDbStatus');

      if (editingId) {
        showToast('기사 정보가 수정되었습니다.');
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({
            type: 'brem-driver-saved',
            id: String(savedDriver.id || editingId)
          }, window.location.origin);
        }
        editDriver(savedDriver.id);
        return;
      }

      showToast(`기사가 등록되었습니다. 로그인: ${makeDriverLoginId(savedDriver)} / 비밀번호: ${savedDriver.password || DEFAULT_DRIVER_PASSWORD}`);
      window.location.href = 'drivers.html';
    } catch (error) {
      showToast(error.message || '기사 저장에 실패했습니다.');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = previousLabel;
    }
  }

  function editSubmitLabel() {
    return document.documentElement.classList.contains('is-embed-edit') ? '정보 저장' : '수정 저장';
  }

  function editDriver(id) {
    const driver = BremStorage.drivers.getById(id);
    if (!driver) return;

    driverIdInput.value = driver.id;
    nameInput.value = driver.name;
    phoneKeepAsIs = String(driver.phone || '').includes('-');
    phoneInput.value = formatPhoneField(driver.phone, phoneKeepAsIs);
    baeminIdInput.value = driver.baeminId || '';
    platformAutoSync = false;
    platformCoupangInput.checked = driver.platformCoupang !== false;
    platformBaeminInput.checked = Boolean(driver.platformBaemin);
    ensureSelectValue(regionBaeminInput, driver.regionBaemin || '');
    ensureSelectValue(regionCoupangInput, driver.regionCoupang || '');
    void fillRegionSelects({
      regionBaemin: driver.regionBaemin || '',
      regionCoupang: driver.regionCoupang || ''
    });
    const currentPassword = driver.password || DEFAULT_DRIVER_PASSWORD;
    loadedEditPassword = currentPassword;
    configurePasswordFieldForMode(true, currentPassword);
    if (bankNameInput) bankNameInput.value = driver.bankName || '';
    if (accountHolderInput) accountHolderInput.value = driver.accountHolder || '';
    applySensitiveFieldUi(driver);
    renderEventOptions(driver.longEventItemId || driver.longEventItem || '');
    if (eventStartDatePicker) eventStartDatePicker.setDate(driver.longEventStartDate || '');
    else if (eventStartDateInput) eventStartDateInput.value = driver.longEventStartDate || '';
    joinDateInput.value = driver.joinDate;
    statusInput.value = driver.status;
    memoInput.value = driver.memo || '';
    applyAccountLockUi(driver);
    formTitle.textContent = '기사 수정';
    submitBtn.textContent = editSubmitLabel();
    updateLoginIdPreview();

    window.scrollTo({ top: 0, behavior: 'smooth' });
    nameInput.focus();
  }

  function notifyEditLoad(type, id) {
    if (!window.parent || window.parent === window) return;
    window.parent.postMessage({ type, id: String(id || '') }, window.location.origin);
  }

  function beginEditLoading() {
    document.documentElement.classList.add('is-embed-loading');
    document.documentElement.classList.remove('is-embed-load-failed');
    form.classList.add('is-loading-driver');
    submitBtn.disabled = true;
    if (resetBtn) resetBtn.disabled = true;
    submitBtn.textContent = '불러오는 중…';
  }

  function finishEditLoading() {
    document.documentElement.classList.remove('is-embed-loading', 'is-embed-load-failed');
    form.classList.remove('is-loading-driver');
    submitBtn.disabled = false;
    if (resetBtn) resetBtn.disabled = false;
    submitBtn.textContent = editSubmitLabel();
  }

  function failEditLoading() {
    document.documentElement.classList.add('is-embed-loading', 'is-embed-load-failed');
    form.classList.add('is-loading-driver');
    submitBtn.disabled = true;
    if (resetBtn) resetBtn.disabled = true;
    submitBtn.textContent = '불러오는 중…';
  }

  async function loadEditFromQuery(options = {}) {
    const id = new URLSearchParams(window.location.search).get('edit');
    if (!id) return;
    if (options.quiet === true && driverIdInput.value === id) return;
    beginEditLoading();

    let loaded = false;
    try {
      let driver = null;
      if (BremStorage.drivers.fetchById) {
        try {
          driver = await BremStorage.drivers.fetchById(id, { force: true });
        } catch (error) {
          showToast(error.message || '기사 정보를 불러오지 못했습니다. 목록에서 다시 시도하세요.');
          return;
        }
      }
      if (!driver) {
        await BremStorage.waitForDriversFetch?.();
        driver = BremStorage.drivers.getById(id);
      }
      if (!driver) {
        showToast('기사 정보를 불러오지 못했습니다. 목록에서 다시 시도하세요.');
        return;
      }
      editDriver(id);
      loaded = driverIdInput.value === id;
    } finally {
      if (loaded) {
        finishEditLoading();
        notifyEditLoad('brem-driver-ready', id);
      } else {
        failEditLoading();
        notifyEditLoad('brem-driver-load-failed', id);
      }
    }
  }

  function setupEventStartDatePicker() {
    eventStartDatePicker = BremDatePicker.setupSingle({
      popup: document.getElementById('indexDateCalendar'),
      daysContainer: document.getElementById('indexDateCalendarDays'),
      titleEl: document.getElementById('indexDateCalendarTitle'),
      prevBtn: document.getElementById('indexDateCalendarPrev'),
      nextBtn: document.getElementById('indexDateCalendarNext'),
      hiddenInput: eventStartDateInput,
      openButton: eventStartButton,
      dayAttr: 'data-index-pick-date',
      emptyLabel: '시작일 선택'
    });
  }

  async function handleResetDriverPassword() {
    const id = driverIdInput.value;
    if (id) {
      const driver = BremStorage.drivers.getById(id);
      if (!driver) return;
      if (!window.confirm(`${driver.name} 기사의 로그인 비밀번호를 1234로 초기화할까요?`)) return;
      try {
        await BremStorage.drivers.resetPassword(id, DEFAULT_DRIVER_PASSWORD);
        loadedEditPassword = DEFAULT_DRIVER_PASSWORD;
        configurePasswordFieldForMode(true, DEFAULT_DRIVER_PASSWORD);
        showToast('비밀번호를 1234로 초기화했습니다.');
      } catch (error) {
        showToast(error.message || '비밀번호 초기화에 실패했습니다.');
      }
      return;
    }
    passwordInput.value = DEFAULT_DRIVER_PASSWORD;
    showToast('비밀번호를 1234로 설정했습니다.');
  }

  function pasteLabel(raw) {
    return String(raw || '')
      .replace(/★/g, '')
      .replace(/（/g, '(')
      .replace(/）/g, ')')
      .replace(/\([^)]*\)/g, '')
      .replace(/\s/g, '')
      .toLowerCase();
  }

  function parseLeaderPaste(text) {
    const alias = {
      이름: 'name',
      전화번호: 'phone',
      연락처: 'phone',
      은행명: 'bankName',
      은행: 'bankName',
      계좌번호: 'accountNumber',
      예금주명: 'accountHolder',
      예금주: 'accountHolder',
      주민번호: 'residentNumber',
      주민등록번호: 'residentNumber',
      운행지역: 'region',
      지역: 'region',
      추천인: 'referrer',
      가입경로: 'source',
      배민아이디: 'baeminId',
      배민id: 'baeminId'
    };
    const fields = {};
    String(text || '').split(/\r?\n/).forEach(line => {
      const match = String(line || '').trim().match(/^([^:：]+)[:：]\s*(.*)$/);
      if (!match) return;
      const key = alias[pasteLabel(match[1])];
      const value = String(match[2] || '').trim();
      if (!key || !value || value === '-' || value === '없음') return;
      fields[key] = value;
    });
    return fields;
  }

  function matchRegionOption(selectEl, raw) {
    if (!selectEl) return '';
    const wanted = String(raw || '').replace(/\s/g, '');
    const core = wanted.replace(/(시|군|구)$/, '');
    if (!wanted) return '';
    const scored = [...selectEl.options].filter(option => option.value).map(option => {
      const text = String(option.textContent || '').replace(/\s/g, '');
      const value = String(option.value || '').replace(/\s/g, '');
      let score = 0;
      if (text === wanted || value === wanted) score = 100;
      else if (text.includes(wanted) || value.includes(wanted)) score = 80;
      else if (core && core.length >= 2 && (text.includes(core) || value.includes(core))) score = 60;
      return { value: option.value, score };
    }).filter(item => item.score > 0);
    scored.sort((a, b) => b.score - a.score);
    if (!scored.length) return '';
    if (scored.length > 1 && scored[0].score === scored[1].score && scored[0].score < 100) return '';
    return scored[0].value;
  }

  function applyLeaderPaste(text) {
    const fields = parseLeaderPaste(text);
    if (!fields.name && !fields.phone && !fields.baeminId) {
      showToast('이름: 전화번호: 형식으로 붙여넣어 주세요.');
      return false;
    }
    if (fields.name) nameInput.value = fields.name;
    if (fields.phone) {
      phoneKeepAsIs = fields.phone.includes('-');
      phoneInput.value = formatPhoneField(fields.phone, phoneKeepAsIs);
    }
    if (fields.bankName && bankNameInput) {
      bankNameInput.value = window.BremBankName?.normalizeBankName
        ? window.BremBankName.normalizeBankName(fields.bankName)
        : fields.bankName;
    }
    if (fields.accountHolder && accountHolderInput) accountHolderInput.value = fields.accountHolder;
    if (fields.accountNumber && accountNumberInput) accountNumberInput.value = stripAccountHyphens(fields.accountNumber);
    if (fields.residentNumber && residentNumberInput) {
      residentNumberInput.value = formatResidentNumber(fields.residentNumber);
    }
    if (fields.baeminId) baeminIdInput.value = fields.baeminId.replace(/\s/g, '');
    const memoLines = [];
    if (fields.referrer) memoLines.push(`추천인: ${fields.referrer}`);
    if (fields.source) memoLines.push(`가입경로: ${fields.source}`);
    let regionNote = '';
    if (fields.region) {
      const baeminRegion = matchRegionOption(regionBaeminInput, fields.region);
      const coupangRegion = matchRegionOption(regionCoupangInput, fields.region);
      if (baeminRegion && regionBaeminInput) regionBaeminInput.value = baeminRegion;
      if (coupangRegion && regionCoupangInput) regionCoupangInput.value = coupangRegion;
      if (!baeminRegion && !coupangRegion) {
        memoLines.push(`운행지역: ${fields.region}`);
        regionNote = ' 운행지역은 목록에서 직접 고르세요.';
      }
    }
    if (memoLines.length && memoInput) {
      const prev = memoInput.value.trim();
      memoInput.value = prev ? `${prev}\n${memoLines.join('\n')}` : memoLines.join('\n');
    }
    updateLoginIdPreview();
    syncPlatformChecksFromBaeminId();
    const filled = [
      fields.name && '이름',
      fields.phone && '연락처',
      fields.bankName && '은행',
      fields.accountNumber && '계좌번호',
      fields.baeminId && '배민 아이디'
    ].filter(Boolean);
    showToast(`${filled.join('·') || '입력'}을 넣었습니다.${regionNote}`);
    return true;
  }

  function bindLeaderPaste() {
    const box = document.getElementById('driverLeaderPaste');
    const button = document.getElementById('driverLeaderPasteBtn');
    const openBtn = document.getElementById('kakaoRegisterOpenBtn');
    const modal = document.getElementById('kakaoRegisterModal');
    if (!box || !openBtn || !modal) return;
    const close = () => { modal.hidden = true; };
    const inAdminAppFrame = () => {
      try {
        return window.parent !== window
          && /admin-app\.html$/i.test(new URL(window.parent.location.href).pathname);
      } catch (e) {
        return false;
      }
    };
    openBtn.addEventListener('click', () => {
      if (inAdminAppFrame()) {
        window.parent.postMessage({ type: 'brem-open-kakao-paste' }, window.location.origin);
        return;
      }
      modal.hidden = false;
      box.focus();
    });
    window.addEventListener('message', event => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type !== 'brem-kakao-paste') return;
      box.value = String(event.data.text || '');
      applyLeaderPaste(box.value);
    });
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'brem-kakao-ready' }, window.location.origin);
    }
    modal.querySelectorAll('[data-close-kakao-register]').forEach(el => {
      el.addEventListener('click', close);
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !modal.hidden) close();
    });
    box.addEventListener('paste', event => {
      const text = event.clipboardData?.getData('text') || '';
      if (!String(text).trim()) return;
      event.preventDefault();
      box.value = text;
      if (applyLeaderPaste(text)) close();
    });
    button?.addEventListener('click', () => {
      if (applyLeaderPaste(box.value)) close();
    });
  }

  function init() {
    joinDateInput.value = today();
    if (!driverIdInput.value) passwordInput.value = DEFAULT_DRIVER_PASSWORD;
    setupEventStartDatePicker();
    renderEventOptions('');
    if (residentNumberInput) {
      residentNumberInput.addEventListener('input', () => {
        if (residentNumberInput.disabled) return;
        residentNumberInput.value = formatResidentNumber(residentNumberInput.value);
      });
    }
    hideResidentNumberBtn?.addEventListener('click', () => {
      toggleFieldHidden('residentNumber', '주민등록번호');
    });
    hideAccountNumberBtn?.addEventListener('click', () => {
      toggleFieldHidden('accountNumber', '계좌번호');
    });
    hideAllResidentNumbersBtn?.addEventListener('click', handleHideAllResidentNumbers);
    unhideAllResidentNumbersBtn?.addEventListener('click', handleUnhideAllResidentNumbers);
    resetDriverPasswordBtn?.addEventListener('click', handleResetDriverPassword);
    nameInput.addEventListener('input', updateLoginIdPreview);
    phoneInput.addEventListener('paste', event => {
      const text = String(event.clipboardData?.getData('text') || '').trim();
      if (!text) return;
      event.preventDefault();
      phoneKeepAsIs = text.includes('-');
      phoneInput.value = formatPhoneField(text, phoneKeepAsIs);
      updateLoginIdPreview();
    });
    phoneInput.addEventListener('input', () => {
      if (!phoneInput.value.trim()) phoneKeepAsIs = false;
      if (!phoneKeepAsIs) {
        const next = formatPhoneField(phoneInput.value, false);
        if (next !== phoneInput.value) {
          const atEnd = phoneInput.selectionStart === phoneInput.value.length;
          phoneInput.value = next;
          if (atEnd) phoneInput.setSelectionRange(next.length, next.length);
        }
      }
      updateLoginIdPreview();
    });
    accountNumberInput?.addEventListener('input', () => {
      if (accountNumberInput.disabled) return;
      const next = stripAccountHyphens(accountNumberInput.value);
      if (next === accountNumberInput.value) return;
      const atEnd = accountNumberInput.selectionStart === accountNumberInput.value.length;
      accountNumberInput.value = next;
      if (atEnd) accountNumberInput.setSelectionRange(next.length, next.length);
    });
    baeminIdInput.addEventListener('input', () => {
      if (platformAutoSync) syncPlatformChecksFromBaeminId();
    });
    platformCoupangInput.addEventListener('change', () => {
      platformAutoSync = false;
      ensurePlatformSelection();
    });
    platformBaeminInput.addEventListener('change', () => {
      platformAutoSync = false;
      ensurePlatformSelection();
    });
    form.addEventListener('submit', handleSubmit);
    bindLeaderPaste();
    resetBtn.addEventListener('click', resetForm);
    refreshHeader();
    window.BremDriverIndex = { refresh: refreshHeader };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  if (!(await ensureAdminAccess())) return;

  refreshHeader();
  await fillRegionSelects();
  await loadEditFromQuery();
  void BremStorage.reloadDrivers?.(false, { includeInactive: true }).then(async () => {
    refreshHeader();
    await fillRegionSelects();
    void loadEditFromQuery({ quiet: true });
  }).catch(error => {
    showToast(error?.message || '기사 목록을 불러오지 못했습니다.');
  });
})();
