/**
 * 쿠팡 권역 라벨/매칭 — 포항중앙 vs 포항중앙(Z) 를 구분한다.
 * 브라우저(기사지역관리)와 Node 테스트에서 같이 쓴다.
 */
(function (root) {
  function stripCoupangBranchSuffix(name) {
    return String(name || '')
      .replace(/\s*·\s*(119|이글스)\s*$/u, '')
      .replace(/\s+(119|이글스)\s*$/u, '')
      .trim();
  }

  function stripCoupangCityMark(name) {
    return String(name || '').replace(/\((?:부|대|울)\)/g, '');
  }

  const COUPANG_CITIES = ['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주'];

  /** 파일명·지역명에서 시·도를 읽는다. `119컴퍼니_부산_북구중앙(Z)_…` → 부산 */
  function coupangCityName(value) {
    const parts = String(value || '')
      .replace(/\.(xlsx|xls)$/i, '')
      .split(/[\s_#\-–—+]+/)
      .map(part => part.replace(/\(Z\)$/i, '').trim())
      .filter(Boolean);
    return parts.find(part => COUPANG_CITIES.includes(part)) || '';
  }

  /** 쿠팡 정산서 화면용. 지역명 앞에 부산·울산 같은 도시를 붙인다. */
  function coupangSettlementRegionLabel(record) {
    const region = String(record?.region || '').trim();
    if (!region) return '';
    const platform = String(record?.platform || '').toLowerCase();
    if (platform && platform !== 'coupang') return region;
    const sources = [
      record?.fileName,
      ...(Array.isArray(record?.fileNames) ? record.fileNames : []),
      record?.sourceFileName,
      region
    ];
    let city = '';
    for (const source of sources) {
      city = coupangCityName(source);
      if (city) break;
    }
    if (!city || region === city || region.startsWith(`${city} `) || region.startsWith(`${city}_`)) return region;
    return `${city} ${region}`;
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

  /** 119컴퍼니 / 그 외(이글스). 붙인 태그 「 119」도 119로 본다. */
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

  function coupangRegionTagOf(region) {
    return coupangRegionBranchTag(region?.vendorName || region?.label || '');
  }

  function coupangRegionExactKey(region) {
    const display = displayCoupangRegionLabel(region?.vendorName || region?.label || '');
    const tag = coupangRegionTagOf(region);
    if (!display || !tag) return '';
    return `${display}|${tag}`;
  }

  function coupangValueExactKey(value) {
    const display = displayCoupangRegionLabel(value);
    const tag = coupangValueBranchTag(value);
    if (!display || !tag) return '';
    return `${display}|${tag}`;
  }

  function coupangTagsForDisplay(catalog, display, isZ) {
    const tags = new Set();
    (Array.isArray(catalog) ? catalog : []).forEach(region => {
      const regionDisplay = displayCoupangRegionLabel(region?.vendorName || region?.label || '');
      if (regionDisplay !== display) return;
      if (coupangRegionLooksZ(region) !== isZ) return;
      const tag = coupangRegionTagOf(region);
      if (tag) tags.add(tag);
    });
    return tags;
  }

  function riderMatchesCoupangRegion(value, region, catalog) {
    const raw = String(value || '').trim();
    if (!region || !raw) return false;
    if (raw === region.vendorId || raw === region.key) return true;
    if (region.vendorName && raw === region.vendorName) return true;
    if (coupangCitiesConflict(raw, region)) return false;
    const regionKey = coupangRegionExactKey(region);
    const valueKey = coupangValueExactKey(raw);
    if (valueKey) return Boolean(regionKey) && valueKey === regionKey;
    const display = displayCoupangRegionLabel(raw);
    const regionDisplay = displayCoupangRegionLabel(region?.vendorName || region?.label || '');
    if (!display || display !== regionDisplay) return false;
    if (coupangRegionIsZ(raw) !== coupangRegionLooksZ(region)) return false;
    const tags = coupangTagsForDisplay(catalog, display, coupangRegionIsZ(raw));
    return tags.size === 1 && tags.has(coupangRegionTagOf(region));
  }

  function pickCoupangCatalogRegion(catalog, value) {
    const list = Array.isArray(catalog) ? catalog : [];
    const hits = list.filter(region => riderMatchesCoupangRegion(value, region, list));
    if (!hits.length) return null;
    hits.sort((a, b) => String(a.vendorId || a.key || '').localeCompare(String(b.vendorId || b.key || '')));
    return hits[0];
  }

  /** 선택 목록 표기. 값은 지역명(+Z)만 두고, 화면에는 태그를 붙인다. */
  function coupangRegionSelectLabel(name) {
    const display = visibleCoupangRegionLabel(name);
    if (!display) return '';
    const tag = coupangRegionBranchTag(name);
    return tag ? `${display} · ${tag}` : display;
  }

  function coupangCitiesConflict(value, region) {
    const valueCity = coupangCityMark(value);
    const regionCity = coupangCityMark(region?.vendorName || region?.label || '');
    return Boolean(valueCity && regionCity && valueCity !== regionCity);
  }

  function coupangRegionLooksZ(region) {
    return coupangRegionIsZ(`${region?.label || ''} ${region?.vendorName || ''}`);
  }

  function coupangZKey(region) {
    const base = shortCoupangRegionLabel(region?.vendorName || region?.label || '');
    if (!base) return '';
    return `${coupangRegionTagOf(region)}|${base}`;
  }

  function coupangZBases(regions) {
    const set = new Set();
    (regions || []).forEach(region => {
      if (!coupangRegionLooksZ(region)) return;
      const key = coupangZKey(region);
      if (key) set.add(key);
    });
    return set;
  }

  function collapseCoupangZTwins(regions) {
    const list = Array.isArray(regions) ? regions : [];
    const zBases = coupangZBases(list);
    if (!zBases.size) return list;
    return list.filter(region => {
      const key = coupangZKey(region);
      if (!key || !zBases.has(key)) return true;
      return coupangRegionLooksZ(region);
    });
  }

  const api = {
    shortCoupangRegionLabel,
    displayCoupangRegionLabel,
    visibleCoupangRegionLabel,
    coupangCityMark,
    coupangCityName,
    coupangSettlementRegionLabel,
    coupangRegionBranchTag,
    coupangRegionSelectLabel,
    coupangValueBranchTag,
    coupangRegionIsZ,
    coupangRegionLooksZ,
    coupangZBases,
    collapseCoupangZTwins,
    riderMatchesCoupangRegion,
    pickCoupangCatalogRegion
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) root.BremCoupangRegion = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
