/**
 * 배민 라이더 조회 상세의 주민등록번호를 메모리에서만 읽어 반환한다.
 * 파일·DB·로그에 번호를 남기지 않는다. 엑셀은 브라우저가 받는다.
 */
const { BAEMIN_ORIGIN } = require('./baemin-delivery-hosts');

const LIST_URL = `${BAEMIN_ORIGIN}/rider/info?name=&userId=&phoneNumber=&accountStatus=&orderName=&orderBy=`;
const DETAIL_PATH = '/rider/info/info/';
const MAX_RIDERS = 2000;
const MAX_LIST_PAGES = 40;

const LABEL_SET = new Set([
  '아이디', '생년월일', '휴대전화번호', '휴대폰번호', '계약상태', '등록일',
  '주민등록번호', '계좌정보', '배달수단', '기본정보', '정산정보', '배달정보',
  '유의사항', '계약종료'
]);

const RRN_KEY_RE = /resident|rrn|jumin|regist|identit|ssn|social|personal|regno/i;
const ACCOUNT_KEY_RE = /account|bank|card|deposit/i;

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function formatRrn(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 40) return '';
  const exact = text.match(/^(\d{6})-?(\d{7})$/);
  if (exact) return `${exact[1]}-${exact[2]}`;
  const hyphenated = text.match(/(?:^|\D)(\d{6})-(\d{7})(?:\D|$)/);
  if (!hyphenated) return '';
  return `${hyphenated[1]}-${hyphenated[2]}`;
}

function pickString(obj, keys) {
  if (!obj || typeof obj !== 'object') return '';
  for (const key of keys) {
    const value = obj[key];
    if (value == null || typeof value === 'object') continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

function pickNumericId(obj) {
  const keys = ['riderInfoId', 'riderId', 'infoId', 'id', 'accountId', 'userNo', 'memberId'];
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    const value = obj[key];
    if (value == null || typeof value === 'object') continue;
    const text = String(value).trim();
    if (!/^\d{4,12}$/.test(text)) continue;
    if (/^01[0-9]/.test(text)) continue;
    return text;
  }
  return '';
}

function pickLoginId(obj) {
  const text = pickString(obj, ['userId', 'loginId', 'riderUserId', 'baeminId', 'account']);
  if (!text || text.includes('*') || /^\d+$/.test(text)) return '';
  return text;
}

function looksLikeRider(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const name = pickString(obj, ['name', 'riderName', 'userName', 'accountName', 'realName']);
  if (!name || !/[가-힣]/.test(name)) return false;
  return Boolean(pickNumericId(obj));
}

function cleanPhone(value) {
  const text = String(value || '').trim();
  if (!text || text.includes('*')) return '';
  return text;
}

function riderFromObject(obj) {
  return {
    id: pickNumericId(obj),
    name: pickString(obj, ['name', 'riderName', 'userName', 'accountName', 'realName']),
    userId: pickLoginId(obj),
    phone: cleanPhone(pickString(obj, ['phoneNumber', 'phone', 'mobile', 'tel'])),
    birthDate: pickString(obj, ['birthDate', 'birthday', 'birth', 'birthDay']),
    contractStatus: pickString(obj, ['accountStatus', 'contractStatus', 'statusName', 'contractState', 'status'])
  };
}

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  if (Array.isArray(node)) {
    node.forEach(item => walk(item, visit));
    return;
  }
  Object.values(node).forEach(child => walk(child, visit));
}

function extractRidersFromJson(json) {
  const groups = [];
  walk(json, node => {
    if (!Array.isArray(node) || node.length < 1) return;
    const riders = node.filter(looksLikeRider).map(riderFromObject).filter(row => row.id);
    if (!riders.length) return;
    if (riders.length < Math.ceil(node.length * 0.5)) return;
    groups.push(riders);
  });
  groups.sort((a, b) => b.length - a.length);
  return groups[0] || [];
}

function readListTotals(json) {
  let total = 0;
  let pages = 0;
  walk(json, node => {
    Object.entries(node).forEach(([key, value]) => {
      if (typeof value !== 'number' || value <= 0 || value >= 100000) return;
      if (/^(totalElements|totalCount|total|totalRiders|totalSize)$/i.test(key) && value > total) {
        total = value;
      }
      if (/^(totalPages|totalPage)$/i.test(key) && value > pages) pages = value;
    });
  });
  return { total, pages };
}

function findResidentHit(json) {
  const hits = [];
  function visit(node, key) {
    if (typeof node === 'string' || typeof node === 'number') {
      const rrn = formatRrn(node);
      if (rrn) hits.push({ key: String(key || ''), rrn });
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(item => visit(item, key));
      return;
    }
    if (node && typeof node === 'object') {
      Object.entries(node).forEach(([childKey, child]) => visit(child, childKey));
    }
  }
  visit(json, '');
  const preferred = hits.find(hit => RRN_KEY_RE.test(hit.key) && !ACCOUNT_KEY_RE.test(hit.key));
  if (preferred) return { rrn: preferred.rrn, keyed: true };
  const plain = hits.find(hit => !ACCOUNT_KEY_RE.test(hit.key));
  return { rrn: plain ? plain.rrn : '', keyed: false };
}

function findResidentNumber(json) {
  return findResidentHit(json).rrn;
}

function valueAfterLabel(text, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matched = String(text || '').match(new RegExp(`${escaped}\\s*[:：]?\\s*([^\\n]+)`));
  if (!matched) return '';
  const value = matched[1].trim();
  if (!value || LABEL_SET.has(value)) return '';
  return value;
}

function nameFromDetailText(text) {
  const lines = String(text || '').split('\n').map(line => line.trim()).filter(Boolean);
  const index = lines.indexOf('기본정보');
  if (index < 0) return '';
  for (let i = index - 1; i >= 0 && i >= index - 5; i -= 1) {
    const line = lines[i];
    if (!line || line.length > 20) continue;
    if (/유의사항|조회|관리|홈|배민|정보/.test(line)) continue;
    if (/[가-힣]{2,}/.test(line)) return line;
  }
  return '';
}

function readDetailFromText(bodyText) {
  const text = String(bodyText || '');
  const userId = valueAfterLabel(text, '아이디');
  const phone = valueAfterLabel(text, '휴대전화번호') || valueAfterLabel(text, '휴대폰번호');
  return {
    name: nameFromDetailText(text),
    userId: userId.includes('*') ? '' : userId,
    birthDate: valueAfterLabel(text, '생년월일'),
    phone,
    contractStatus: valueAfterLabel(text, '계약상태'),
    residentNumber: formatRrn(valueAfterLabel(text, '주민등록번호'))
  };
}

function pickDetailFields(json) {
  const out = {};
  walk(json, node => {
    const login = pickLoginId(node);
    const phone = cleanPhone(pickString(node, ['phoneNumber', 'phone', 'mobile', 'tel']));
    const birth = pickString(node, ['birthDate', 'birthday', 'birth', 'birthDay']);
    const name = pickString(node, ['name', 'riderName', 'userName', 'realName']);
    const contract = pickString(node, ['accountStatus', 'contractStatus', 'statusName', 'contractState']);
    const phoneDigits = phone.replace(/\D/g, '');
    if (login && !out.userId) out.userId = login;
    if (phone && /^01[016789]\d{7,8}$/.test(phoneDigits) && !out.phone) out.phone = phone;
    if (birth && /^\d{4}-\d{2}-\d{2}/.test(birth) && !out.birthDate) out.birthDate = birth.slice(0, 10);
    if (name && /^[가-힣]{2,10}$/.test(name) && !out.name) out.name = name;
    if (contract && /계약/.test(contract) && !out.contractStatus) out.contractStatus = contract;
  });
  out.residentNumber = findResidentNumber(json);
  return out;
}

function mergeRider(base, extra) {
  const next = { ...base };
  ['name', 'userId', 'phone', 'birthDate', 'contractStatus', 'residentNumber'].forEach(key => {
    const value = String(extra?.[key] || '').trim();
    if (value) next[key] = value;
  });
  return next;
}

function dedupeRiders(rows) {
  const map = new Map();
  rows.forEach(row => {
    const id = String(row?.id || '').trim();
    if (!/^\d{4,12}$/.test(id)) return;
    map.set(id, mergeRider(map.get(id) || { id }, row));
  });
  return [...map.values()];
}

function bumpPageUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return '';
  }
  for (const key of ['page', 'pageNo', 'pageNumber', 'pageIndex']) {
    if (!parsed.searchParams.has(key)) continue;
    const current = Number(parsed.searchParams.get(key) || 0);
    if (!Number.isFinite(current)) return '';
    parsed.searchParams.set(key, String(current + 1));
    return parsed.toString();
  }
  return '';
}

function applyIdTemplate(template, fromId, toId) {
  const from = String(fromId || '');
  const to = String(toId || '');
  if (!/^\d{4,12}$/.test(from) || !/^\d{4,12}$/.test(to)) return String(template || '');
  return String(template || '').replace(new RegExp(`(^|\\D)${from}(?=\\D|$)`, 'g'), `$1${to}`);
}

function attachJsonCapture(page, bucket) {
  const handler = async response => {
    try {
      const url = response.url();
      if (!/baemin\.com/i.test(url)) return;
      if (response.status() >= 400) return;
      const headers = response.headers();
      const contentType = String(headers['content-type'] || '');
      if (!/json|text\/plain/i.test(contentType) && !/api-deliverycenter/i.test(url)) return;
      const length = Number(headers['content-length'] || 0);
      if (length > 2500000) return;
      const text = await response.text();
      if (!text || text.length > 2500000 || (text[0] !== '{' && text[0] !== '[')) return;
      const json = JSON.parse(text);
      const request = response.request();
      bucket.push({
        url,
        method: request.method(),
        postData: request.postData() || '',
        json
      });
    } catch {
      // 응답 본문은 주민번호일 수 있어 로그하지 않는다.
    }
  };
  page.on('response', handler);
  return () => {
    page.off('response', handler);
  };
}

function takeCaptured(bucket) {
  return bucket.splice(0, bucket.length);
}

function ridersFromCaptured(items) {
  let best = [];
  let bestScore = -1;
  let bestUrl = '';
  let bestTotal = 0;
  items.forEach(item => {
    const riders = extractRidersFromJson(item.json);
    if (!riders.length) return;
    let score = riders.length;
    if (/rider/i.test(item.url)) score += 10000;
    if (/info/i.test(item.url)) score += 1000;
    if (score > bestScore) {
      best = riders;
      bestScore = score;
      bestUrl = item.url;
      bestTotal = readListTotals(item.json).total;
    }
  });
  return { riders: best, url: bestUrl, total: bestTotal };
}

async function fetchJsonViaPage(page, request) {
  const result = await page.evaluate(async req => {
    try {
      const headers = { Accept: 'application/json, text/plain, */*' };
      const init = {
        method: req.method || 'GET',
        credentials: 'include',
        headers
      };
      if (req.postData && req.method && req.method !== 'GET' && req.method !== 'HEAD') {
        init.body = req.postData;
        headers['Content-Type'] = 'application/json';
      }
      const response = await fetch(req.url, init);
      return { status: response.status, text: await response.text() };
    } catch (error) {
      return { status: 0, text: '', error: error.message || 'fetch failed' };
    }
  }, {
    url: request.url,
    method: request.method || 'GET',
    postData: request.postData || ''
  });
  if (!result || result.status < 200 || result.status >= 300 || !result.text) {
    return { ok: false, status: result?.status || 0 };
  }
  try {
    return { ok: true, status: result.status, json: JSON.parse(result.text) };
  } catch {
    return { ok: false, status: result.status };
  }
}

async function scrapeDomRiders(page) {
  return page.evaluate(() => {
    const map = new Map();
    document.querySelectorAll('a[href*="/rider/info/info/"]').forEach(anchor => {
      const href = anchor.getAttribute('href') || '';
      const matched = href.match(/\/rider\/info\/info\/(\d+)/);
      if (!matched) return;
      const name = (anchor.textContent || '').replace(/\s+/g, ' ').trim();
      map.set(matched[1], { id: matched[1], name });
    });
    const html = document.body ? document.body.innerHTML : '';
    const re = /\/rider\/info\/info\/(\d+)/g;
    let matched;
    while ((matched = re.exec(html))) {
      if (!map.has(matched[1])) map.set(matched[1], { id: matched[1], name: '' });
    }
    const totalMatch = (document.body?.innerText || '').match(/총\s*([\d,]+)\s*명/);
    return {
      riders: [...map.values()],
      total: totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : 0
    };
  });
}

async function scrollList(page) {
  return page.evaluate(() => {
    const tables = [...document.querySelectorAll('table')];
    const table = tables.find(item => /계약상태|휴대폰|휴대전화/.test(item.innerText || '')) || tables[0];
    let node = table ? table.parentElement : null;
    while (node && node !== document.body) {
      if (node.scrollHeight > node.clientHeight + 20) {
        const before = node.scrollTop;
        node.scrollTop = Math.min(node.scrollHeight, node.scrollTop + node.clientHeight);
        return node.scrollTop !== before;
      }
      node = node.parentElement;
    }
    const before = window.scrollY;
    window.scrollBy(0, window.innerHeight || 600);
    return window.scrollY !== before;
  }).catch(() => false);
}

async function clickNextPage(page) {
  return page.evaluate(() => {
    const nodes = [...document.querySelectorAll('button, a, li')];
    const next = nodes.find(el => {
      const label = `${el.getAttribute('aria-label') || ''} ${el.innerText || ''}`.trim();
      if (!/다음|next/i.test(label)) return false;
      if (el.getAttribute('aria-disabled') === 'true') return false;
      const className = String(el.className || '');
      if (/disabled/.test(className)) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    if (!next) return false;
    (next.querySelector('button, a') || next).click();
    return true;
  }).catch(() => false);
}

async function readDetailSnapshot(page) {
  const snap = await page.evaluate(() => ({
    text: document.body ? document.body.innerText : '',
    url: location.href
  }));
  return { ...readDetailFromText(snap.text), url: snap.url };
}

function findDetailTemplate(items, riderId, residentNumber) {
  const target = formatRrn(residentNumber);
  let fallback = null;
  for (const item of items) {
    const hit = findResidentHit(item.json);
    if (!hit.rrn) continue;
    if (target && hit.rrn !== target) continue;
    const urlHasId = new RegExp(`(^|\\D)${riderId}(\\D|$)`).test(item.url);
    const bodyHasId = new RegExp(`(^|\\D)${riderId}(\\D|$)`).test(item.postData || '');
    if (!urlHasId && !bodyHasId) continue;
    const template = {
      url: item.url,
      method: item.method || 'GET',
      postData: item.postData || '',
      fromId: riderId,
      rrn: hit.rrn,
      keyed: hit.keyed
    };
    if (hit.keyed || target) return template;
    if (!fallback) fallback = template;
  }
  return fallback;
}

function report(onProgress, payload) {
  if (typeof onProgress === 'function') onProgress(payload);
}

async function collectRiderList(page, onProgress) {
  const bucket = [];
  const stop = attachJsonCapture(page, bucket);
  try {
    report(onProgress, { message: '라이더 목록을 여는 중…', done: 0, total: 0, found: 0 });
    await page.goto(LIST_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const landed = page.url();
    if (/\/login|signin|sign-in/i.test(landed)) {
      throw new Error('배민 로그인이 필요합니다. [브라우저 열기/세션 유지] 후 로그인하고 다시 누르세요.');
    }
    await page.waitForFunction(() => {
      const text = document.body?.innerText || '';
      return text.includes('라이더 목록') || /총\s*[\d,]+\s*명/.test(text) || Boolean(document.querySelector('a[href*="/rider/info/info/"]'));
    }, { timeout: 20000 }).catch(() => {});
    try {
      const { dismissBaeminBlockingModals } = require('./baemin-page-capture');
      await dismissBaeminBlockingModals(page);
    } catch {
      // 모달이 없으면 목록 수집을 계속한다.
    }
    await delay(800);

    let captured = ridersFromCaptured(takeCaptured(bucket));
    let riders = captured.riders.slice();
    let listUrl = captured.url;
    let expected = captured.total;

    for (let pageNo = 1; pageNo < MAX_LIST_PAGES && listUrl; pageNo += 1) {
      if (expected && riders.length >= expected) break;
      const nextUrl = bumpPageUrl(listUrl);
      if (!nextUrl || nextUrl === listUrl) break;
      const fetched = await fetchJsonViaPage(page, { url: nextUrl, method: 'GET' });
      if (!fetched.ok) break;
      const more = extractRidersFromJson(fetched.json);
      if (!more.length) break;
      const before = riders.length;
      riders = dedupeRiders(riders.concat(more));
      if (riders.length === before) break;
      listUrl = nextUrl;
      const totals = readListTotals(fetched.json);
      if (totals.total > expected) expected = totals.total;
    }

    let stable = 0;
    for (let step = 0; step < 25 && stable < 2; step += 1) {
      const dom = await scrapeDomRiders(page);
      if (dom.total > expected) expected = dom.total;
      const before = riders.length;
      riders = dedupeRiders(riders.concat(dom.riders));
      if (expected && riders.length >= expected) break;
      const moved = await scrollList(page);
      const clicked = moved ? false : await clickNextPage(page);
      await delay(clicked ? 700 : 250);
      if (riders.length === before && !moved && !clicked) stable += 1;
      else stable = 0;
    }

    riders = dedupeRiders(riders).slice(0, MAX_RIDERS);
    console.log(`[BREM][rider-resident] list=${riders.length} expected=${expected || '-'}`);
    return riders;
  } finally {
    stop();
    bucket.length = 0;
  }
}

async function readRiderDetail(page, rider) {
  const bucket = [];
  const stop = attachJsonCapture(page, bucket);
  let template = null;
  try {
    await page.goto(`${BAEMIN_ORIGIN}${DETAIL_PATH}${rider.id}`, {
      waitUntil: 'domcontentloaded',
      timeout: 45000
    });
    await page.waitForFunction(() => (document.body?.innerText || '').includes('주민등록번호'), {
      timeout: 12000
    }).catch(() => {});
    await delay(300);
    const detail = await readDetailSnapshot(page);
    const captured = takeCaptured(bucket);
    template = findDetailTemplate(captured, rider.id, detail.residentNumber);
    captured.forEach(item => {
      item.json = null;
    });
    const domRrn = detail.residentNumber;
    const apiRrn = template?.rrn || '';
    if (domRrn && apiRrn && domRrn !== apiRrn) template = null;
    if (!domRrn && template && !template.keyed) template = null;
    const residentNumber = domRrn || (template ? apiRrn : '');
    if (template) delete template.rrn;
    return {
      rider: mergeRider(rider, { ...detail, residentNumber }),
      template
    };
  } finally {
    stop();
    bucket.length = 0;
  }
}

const TAX_FILE = 'E:\\원천세\\10월\\원천세신고_2026-10.xlsx';
const TAX_SHEET = '원천세신고';

function baeminKey(value) {
  return String(value || '').trim().toLowerCase();
}

function assertTaxFileReady(filePath) {
  const fs = require('fs');
  const path = require('path');
  if (!fs.existsSync(filePath)) {
    throw new Error(`원천세 파일이 없습니다. ${filePath}`);
  }
  const lockPath = path.join(path.dirname(filePath), `~$${path.basename(filePath)}`);
  if (fs.existsSync(lockPath)) {
    throw new Error('엑셀에서 원천세신고_2026-10.xlsx 를 닫은 뒤 다시 누르세요.');
  }
}

function readTaxGaps(filePath) {
  const XLSX = require('xlsx');
  const workbook = XLSX.readFile(filePath);
  const sheet = workbook.Sheets[TAX_SHEET] || workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  const header = (rows[0] || []).map(cell => String(cell || '').trim());
  const idCol = header.indexOf('배민ID');
  const rrnCol = header.indexOf('주민번호');
  if (idCol < 0 || rrnCol < 0) {
    throw new Error('원천세 파일에서 배민ID 또는 주민번호 열을 찾지 못했습니다.');
  }
  const needed = new Set();
  let noBaemin = 0;
  let already = 0;
  rows.slice(1).forEach(row => {
    const id = baeminKey(row[idCol]);
    const resident = String(row[rrnCol] || '').trim();
    const name = String(row[0] || '').trim();
    if (!name && !id) return;
    if (resident) {
      already += 1;
      return;
    }
    if (!id) {
      noBaemin += 1;
      return;
    }
    needed.add(id);
  });
  return { needed, noBaemin, already };
}

function applyTaxMatches(filePath, matches) {
  const { spawn } = require('child_process');
  const path = require('path');
  const script = path.join(__dirname, 'fill-withholding-resident.py');
  const payload = {};
  matches.forEach((residentNumber, id) => {
    payload[id] = residentNumber;
  });
  return new Promise((resolve, reject) => {
    const child = spawn('python', [script, filePath], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    });
    let out = '';
    let err = '';
    child.stdout.on('data', chunk => {
      out += chunk;
    });
    child.stderr.on('data', chunk => {
      err += chunk;
    });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) {
        const message = String(err || '원천세 파일을 저장하지 못했습니다.').trim().split('\n')[0];
        reject(new Error(message));
        return;
      }
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error('원천세 저장 결과를 읽지 못했습니다.'));
      }
    });
    child.stdin.write(Buffer.from(JSON.stringify(payload), 'utf8'));
    child.stdin.end();
  });
}

async function loadAllRegionPartners(page) {
  const { listPartnerCentersViaPage } = require('./baemin-center-context');
  const region = require('./baemin-partner-region');
  let partners = await listPartnerCentersViaPage(page);
  partners = (partners || []).filter(partner => /^DP\d{6,}$/i.test(String(partner?.partnerId || '').trim()));
  try {
    const regionMap = await region.readPartnerRegionMap();
    const filtered = region.filterPartnersForCollect(partners, regionMap);
    if (filtered.skipped?.length) {
      console.log(`[BREM][rider-resident] 지역 미등록 ${filtered.skipped.length}곳 생략`);
    }
    if (filtered.partners?.length) partners = filtered.partners;
  } catch (error) {
    console.warn(`[BREM][rider-resident] 지역 매핑을 읽지 못해 배민 협력사 전체를 사용합니다: ${error.message || error}`);
  }
  const seen = new Set();
  return partners.filter(partner => {
    const id = String(partner.partnerId || '').trim().toUpperCase();
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function needsResident(rider, needed, matches) {
  const id = baeminKey(rider?.userId);
  if (id && matches.has(id)) return false;
  if (!id) return true;
  return needed.has(id);
}

function storeTaxMatch(matches, needed, rider) {
  const id = baeminKey(rider?.userId);
  const residentNumber = formatRrn(rider?.residentNumber || '');
  if (!id || !residentNumber || !needed.has(id) || matches.has(id)) return false;
  matches.set(id, residentNumber);
  return true;
}

async function collectTaxMatches(page, riders, matches, needed, onProgress, label) {
  const targets = riders.filter(rider => needsResident(rider, needed, matches));
  const total = targets.length;
  if (!total || matches.size >= needed.size) return;

  const first = await readRiderDetail(page, targets[0]);
  storeTaxMatch(matches, needed, first.rider);
  let template = first.template;
  report(onProgress, {
    message: `${label} 상세 1/${total} · 원천세 ${matches.size}/${needed.size}`,
    done: 1,
    total,
    found: matches.size
  });
  if (matches.size >= needed.size) return;

  if (template && targets[1]) {
    const probed = await fetchJsonViaPage(page, {
      url: applyIdTemplate(template.url, template.fromId, targets[1].id),
      method: template.method,
      postData: applyIdTemplate(template.postData, template.fromId, targets[1].id)
    });
    const probedRrn = probed.ok ? findResidentNumber(probed.json) : '';
    if (probed.json) probed.json = null;
    if (!probedRrn) template = null;
  }

  for (let index = 1; index < targets.length; index += 1) {
    if (matches.size >= needed.size) return;
    const rider = targets[index];
    let merged = { ...rider };
    try {
      if (template) {
        const fetched = await fetchJsonViaPage(page, {
          url: applyIdTemplate(template.url, template.fromId, rider.id),
          method: template.method,
          postData: applyIdTemplate(template.postData, template.fromId, rider.id)
        });
        const fields = fetched.ok ? pickDetailFields(fetched.json) : {};
        merged = mergeRider(rider, fields);
        if (fetched.json) fetched.json = null;
      } else {
        const detail = await readRiderDetail(page, rider);
        merged = detail.rider;
      }
    } catch {
      merged = rider;
    }
    storeTaxMatch(matches, needed, merged);
    if ((index + 1) % 10 === 0 || index + 1 === total) {
      console.log(`[BREM][rider-resident] ${label} ${index + 1}/${total} matched=${matches.size}/${needed.size}`);
    }
    report(onProgress, {
      message: `${label} 상세 ${index + 1}/${total} · 원천세 ${matches.size}/${needed.size}`,
      done: index + 1,
      total,
      found: matches.size
    });
    await delay(template ? 60 : 150);
  }
}

async function exportBaeminRiderResidents(page, options = {}) {
  if (!page || page.isClosed?.()) {
    throw new Error('Playwright 브라우저가 없습니다. [브라우저 열기/세션 유지] 후 로그인하세요.');
  }
  const onProgress = options.onProgress;
  const taxFile = options.taxFile || TAX_FILE;
  assertTaxFileReady(taxFile);
  const gaps = readTaxGaps(taxFile);
  console.log(`[BREM][rider-resident] tax emptyWithBaemin=${gaps.needed.size} noBaemin=${gaps.noBaemin} already=${gaps.already}`);
  if (!gaps.needed.size) {
    return {
      filled: 0,
      message: `원천세 파일에 배민ID는 있는데 주민번호가 빈 행이 없습니다. 배민ID 없는 ${gaps.noBaemin}명은 비워 두었습니다.`
    };
  }
  report(onProgress, {
    message: `원천세 빈칸 ${gaps.needed.size}명 · 전 지역 협력사를 확인하는 중…`,
    done: 0,
    total: 0,
    found: 0
  });
  const partners = await loadAllRegionPartners(page);
  if (!partners.length) {
    throw new Error('수집할 지역 협력사가 없습니다. 배민 브라우저에서 로그인 상태를 확인하세요.');
  }
  console.log(`[BREM][rider-resident] regions=${partners.length}`);

  const { selectPartnerCenter } = require('./baemin-center-context');
  const matches = new Map();
  let failedRegions = 0;

  for (let index = 0; index < partners.length; index += 1) {
    if (matches.size >= gaps.needed.size) break;
    const partner = partners[index];
    const regionLabel = String(partner.regionName || partner.partnerName || partner.partnerId).trim();
    const label = `지역 ${index + 1}/${partners.length} ${regionLabel}`;
    report(onProgress, {
      message: `${label} 전환 중… · 원천세 ${matches.size}/${gaps.needed.size}`,
      done: index,
      total: partners.length,
      found: matches.size
    });
    try {
      const active = await selectPartnerCenter(page, {
        partnerId: partner.partnerId,
        partnerName: partner.partnerName,
        regionName: partner.regionName,
        requireSessionChange: false
      });
      const activeId = String(active?.partnerId || '').trim().toUpperCase();
      const wantId = String(partner.partnerId || '').trim().toUpperCase();
      if (activeId && activeId !== wantId) {
        throw new Error(`활성 협력사 불일치 (${wantId} / ${activeId})`);
      }
      const riders = await collectRiderList(page, payload => {
        report(onProgress, {
          ...payload,
          message: `${label} ${payload?.message || ''}`.trim(),
          found: matches.size
        });
      });
      console.log(`[BREM][rider-resident] ${label} riders=${riders.length}`);
      if (!riders.length) continue;
      await collectTaxMatches(page, riders, matches, gaps.needed, payload => {
        report(onProgress, {
          ...payload,
          message: payload?.message || label,
          done: index + 1,
          total: partners.length,
          found: matches.size
        });
      }, label);
    } catch (error) {
      failedRegions += 1;
      console.warn(`[BREM][rider-resident] ${label} 실패: ${error.message || error}`);
      report(onProgress, {
        message: `${label} 실패 · 다음 지역으로`,
        done: index + 1,
        total: partners.length,
        found: matches.size
      });
    }
  }

  assertTaxFileReady(taxFile);
  let filled = 0;
  if (matches.size) {
    report(onProgress, {
      message: `원천세 파일에 ${matches.size}명을 넣는 중…`,
      done: partners.length,
      total: partners.length,
      found: matches.size
    });
    const saved = await applyTaxMatches(taxFile, matches);
    filled = Number(saved?.filled || 0);
  }
  matches.clear();
  const notFound = Math.max(0, gaps.needed.size - filled);
  const failText = failedRegions ? ` 지역 ${failedRegions}곳은 넘어갔습니다.` : '';
  const message = `원천세 빈칸 ${gaps.needed.size}명 중 ${filled}명을 채웠습니다. 배민에서 못 찾은 ${notFound}명, 배민ID 없는 ${gaps.noBaemin}명은 비워 두었습니다. 이미 있던 번호는 그대로입니다.${failText}`;
  console.log(`[BREM][rider-resident] done filled=${filled} notFound=${notFound} noBaemin=${gaps.noBaemin} failedRegions=${failedRegions}`);
  return { filled, total: gaps.needed.size, message };
}

module.exports = {
  formatRrn,
  extractRidersFromJson,
  readListTotals,
  findResidentNumber,
  readDetailFromText,
  exportBaeminRiderResidents
};
