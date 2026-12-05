/**
 * 문서관리 - 로트출하관리대장 모듈
 * 1. 로트 수량비교: 실적 vs 출하 비교 KPI 및 불일치 목록 (클릭 시 출하내역 편집 이동)
 * 2. 출하내역 편집: LOT별 출하관리대장 레이아웃 + LOT 변경/분할/원복 + 수신기류(형식번호+월) 조회
 * 3. 출하완료 폴더: 품목별(로트, 결번 빨간색 표시) / 월별(수신기류) / 일일(출고현황표) + 맞춤형 엑셀 내려받기
 */
(function (root) {
  'use strict';

  const LS_LOCAL_KEY = 'pms_lot_shipment_ledger_v2';
  const SHIP_CHUNK_SIZE = 1500;
  const PROD_CHUNK_SIZE = 2000;
  const WEEKDAYS_KO = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

  const SVG_FOLDER = '<svg class="ls-svg-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1.5 3.5h4.2l1.3 1.5h7.5v7.5h-13z"/></svg>';
  const SVG_DOC = '<svg class="ls-svg-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3.5 2h6l3 3v9h-9z"/><path d="M9.5 2v3h3"/></svg>';
  const SVG_CAL = '<svg class="ls-svg-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3" width="12" height="11" rx="1.5"/><path d="M5 1.5v3M11 1.5v3M2 6.5h12"/></svg>';

  const STATUS_META = {
    OVER:      { label: '초과출하', cls: 'is-over',   order: 1 },
    NO_PROD:   { label: '실적없음', cls: 'is-noprod', order: 2 },
    REMAIN:    { label: '잔량있음', cls: 'is-remain', order: 3 },
    UNSHIPPED: { label: '미출하',   cls: 'is-unship', order: 4 },
    MATCH:     { label: '일치',     cls: 'is-match',  order: 5 }
  };

  let deps = {
    getDb: () => null,
    isFirestoreActive: () => false,
    getUser: () => null,
    getMasterItems: () => [],
    showToast: (msg) => console.log('[LotShipment]', msg),
    isGuestReadOnly: () => false
  };

  // 데이터 상태
  let shipRows = [];      // ERP 원본 출하 행 (P로 시작하는 품목만)
  let prodRows = [];      // ERP 원본 생산실적 행 (P로 시작하는 품목만)
  let lotOverrides = {};  // { [shipRowId]: [{ lot, qty }, ...] }
  let isDirty = false;
  let isInitialized = false;
  let isDbLoaded = false;

  // UI 상태
  let activeSubtab = 'compare'; // 'compare' | 'edit' | 'folders'

  // 1) 로트 수량비교
  let compareStatus = 'MISMATCH';
  let compareYear = 'ALL';
  let compareSearch = '';
  let comparePage = 1;
  let comparePageSize = 50;

  // 2) 출하내역 편집
  let editSelectedCode = '';
  let editFilterLot = '';
  let editFilterModel = '';
  let editFilterMonth = '';
  let editSearchCode = '';
  let editSearchName = '';
  let editSearchSpec = '';

  // 3) 출하완료 폴더
  let folderMode = 'item'; // 'item' | 'receiver' | 'daily'
  let folderSearch = '';
  let expandedItemCodes = new Set();
  let expandedYears = new Set();
  let expandedMonths = new Set();
  let selectedFolderTarget = null; // { mode: 'item-lot'|'item-missing'|'receiver-month'|'daily', code, lot, month, date, missingInfo }
  let unmatchedDrawerOpen = false;

  // 캐시
  let cachedEffectiveShipRows = [];
  let cachedCompareRows = [];
  let cachedCompareMap = new Map();

  // =========================================================================
  // 공통 유틸리티
  // =========================================================================
  function toHalfWidth(str) {
    if (str == null) return '';
    return String(str)
      .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/\u3000/g, ' ')
      .trim();
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNum(n) {
    return (Number(n) || 0).toLocaleString('ko-KR');
  }

  function parseNum(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    const s = toHalfWidth(val).replace(/,/g, '');
    if (!s) return 0;
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }

  function parseExcelDate(val) {
    if (val == null || val === '') return '';
    if (val instanceof Date && !isNaN(val.getTime())) {
      return `${val.getFullYear()}-${String(val.getMonth() + 1).padStart(2, '0')}-${String(val.getDate()).padStart(2, '0')}`;
    }
    const raw = toHalfWidth(val);
    if (!raw) return '';
    if (/^\d+(\.\d+)?$/.test(raw)) {
      const num = parseFloat(raw);
      if (num >= 20000 && num <= 80000) {
        const dt = new Date(Math.round((num - 25569) * 86400 * 1000));
        if (!isNaN(dt.getTime())) {
          return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
        }
      }
      if (/^\d{8}$/.test(raw)) return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
    }
    const m = raw.match(/(\d{4})[-./년\s]+(\d{1,2})[-./월\s]+(\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    return '';
  }

  function getTodayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function getWeekdayKo(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return '-';
    const [y, m, d] = dateStr.split('-').map(Number);
    return WEEKDAYS_KO[new Date(y, m - 1, d).getDay()] || '-';
  }

  function normalizeHeader(h) {
    return toHalfWidth(h).replace(/[\s\r\n]+/g, '').toLowerCase();
  }

  function isProductCodeP(code) {
    return /^P/i.test(toHalfWidth(code));
  }

  function getItemAltName(code, fallbackName = '') {
    const cleanCode = toHalfWidth(code);
    const items = typeof deps.getMasterItems === 'function' ? deps.getMasterItems() : [];
    const found = Array.isArray(items)
      ? items.find(it => toHalfWidth(it.code) === cleanCode)
      : null;
    const alt = found ? toHalfWidth(found.altName || found.name) : '';
    return alt || toHalfWidth(fallbackName) || '-';
  }

  // 형식번호에 "수"가 들어가는 수신기류 판별 (예: (수18-24))
  function isReceiverItem(code, name, spec) {
    if (!isProductCodeP(code)) return false;
    const s = toHalfWidth(spec);
    return /\(수[^)]*\)/.test(s);
  }

  function extractLotNumericPart(lotStr) {
    const s = toHalfWidth(lotStr);
    const m = s.match(/-(\d+)$/);
    if (m) return parseInt(m[1], 10);
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    return null;
  }

  function matchesLotFilter(rowLot, queryLot) {
    const q = toHalfWidth(queryLot);
    if (!q) return true;
    const r = toHalfWidth(rowLot);
    if (!r) return false;
    if (r.toLowerCase() === q.toLowerCase()) return true;
    if (/^\d+$/.test(q)) {
      const qNum = parseInt(q, 10);
      const rNum = extractLotNumericPart(r);
      if (rNum !== null && rNum === qNum) return true;
    }
    return r.toLowerCase().includes(q.toLowerCase());
  }

  function stepLotString(currentVal, delta) {
    const s = toHalfWidth(currentVal);
    if (!s) return delta > 0 ? String(delta) : '1';
    const m = s.match(/^([A-Za-z0-9]+-)(\d+)$/);
    if (m) {
      const next = Math.max(1, parseInt(m[2], 10) + delta);
      return `${m[1]}${String(next).padStart(m[2].length, '0')}`;
    }
    if (/^\d+$/.test(s)) return String(Math.max(1, parseInt(s, 10) + delta));
    return s;
  }

  function sanitizeSheetName(raw, usedSet) {
    let base = toHalfWidth(raw || 'Sheet').replace(/[\\/?*[\]:]/g, '_').trim() || 'Sheet';
    if (base.length > 31) base = base.slice(0, 31);
    let candidate = base;
    let idx = 2;
    while (usedSet.has(candidate)) {
      const suffix = `_${idx++}`;
      candidate = base.slice(0, 31 - suffix.length) + suffix;
    }
    usedSet.add(candidate);
    return candidate;
  }

  // =========================================================================
  // ERP 엑셀 파서 (품목코드 P로 시작하는 것만 수집)
  // =========================================================================
  function isAllowedShipmentRow(txCat, txType, inWh) {
    const cat = toHalfWidth(txCat).replace(/\s+/g, '');
    const typ = toHalfWidth(txType).replace(/\s+/g, '');
    const wh = toHalfWidth(inWh).replace(/\s+/g, '').toUpperCase();
    if (cat.includes('판매') || typ.includes('판매')) return true;
    if (typ.includes('프로젝트')) return true;
    if ((cat.includes('재고이동') || typ.includes('창고간이동')) && wh.includes('A/S자재창고')) return true;
    return false;
  }

  function resolveDestination(txCat, txType, inWh, destRaw, projectNameRaw) {
    const cat = toHalfWidth(txCat).replace(/\s+/g, '');
    const typ = toHalfWidth(txType).replace(/\s+/g, '');
    const wh = toHalfWidth(inWh).trim();
    const dest = toHalfWidth(destRaw);
    const proj = toHalfWidth(projectNameRaw);
    if (typ.includes('프로젝트')) return proj || dest || '';
    if (cat.includes('판매') || typ.includes('판매')) return dest || proj || '';
    return dest || proj || wh || '';
  }

  function parseShipmentGrid(grid) {
    if (!Array.isArray(grid) || !grid.length) throw new Error('시트에 데이터가 없습니다.');
    let headerIdx = -1;
    let colMap = {};
    for (let r = 0; r < Math.min(20, grid.length); r++) {
      const row = grid[r];
      if (!Array.isArray(row)) continue;
      const norm = row.map(normalizeHeader);
      const dateCol = norm.findIndex(h => h.includes('출고일자') || h.includes('수불일'));
      const codeCol = norm.findIndex(h => h === '품목코드' || h === '제품code' || h === '제품코드');
      if (dateCol >= 0 && codeCol >= 0) {
        headerIdx = r;
        colMap = {
          date: dateCol,
          code: codeCol,
          name: norm.findIndex(h => h === '품목명' || h === '품명'),
          spec: norm.findIndex(h => h === '규격'),
          txCat: norm.findIndex(h => h.includes('수불구분')),
          txType: norm.findIndex(h => h.includes('수불유형')),
          inWh: norm.findIndex(h => h.includes('입고창고')),
          client: norm.findIndex(h => h.includes('납품처') || h.includes('거래처')),
          dest: norm.findIndex(h => h.includes('도착지') || h.includes('현장명')),
          projName: norm.findIndex(h => h === '프로젝트명'),
          qty: norm.findIndex(h => h === '수량'),
          lot: norm.findIndex(h => h.includes('lot'))
        };
        break;
      }
    }
    if (headerIdx < 0) throw new Error('ERP 제품출하이력조회 헤더(출고일자, 품목코드)를 찾을 수 없습니다.');

    const parsed = [];
    let excludedCount = 0;
    const seqMap = new Map();

    for (let r = headerIdx + 1; r < grid.length; r++) {
      const row = grid[r];
      if (!Array.isArray(row)) continue;
      const date = parseExcelDate(row[colMap.date]);
      const code = toHalfWidth(row[colMap.code]);
      if (!date || !code) continue;
      if (!isProductCodeP(code)) { excludedCount++; continue; }

      const txCat = colMap.txCat >= 0 ? toHalfWidth(row[colMap.txCat]) : '';
      const txType = colMap.txType >= 0 ? toHalfWidth(row[colMap.txType]) : '';
      const inWh = colMap.inWh >= 0 ? toHalfWidth(row[colMap.inWh]) : '';
      if ((colMap.txCat >= 0 || colMap.txType >= 0) && !isAllowedShipmentRow(txCat, txType, inWh)) {
        excludedCount++;
        continue;
      }

      const name = colMap.name >= 0 ? toHalfWidth(row[colMap.name]) : '';
      const spec = colMap.spec >= 0 ? toHalfWidth(row[colMap.spec]) : '';
      let client = colMap.client >= 0 ? toHalfWidth(row[colMap.client]) : '';
      const dest = resolveDestination(txCat, txType, inWh, colMap.dest >= 0 ? row[colMap.dest] : '', colMap.projName >= 0 ? row[colMap.projName] : '');
      const qty = colMap.qty >= 0 ? parseNum(row[colMap.qty]) : 0;
      const lot = colMap.lot >= 0 ? toHalfWidth(row[colMap.lot]) : '';

      if (!client && inWh && inWh.replace(/\s+/g, '').toUpperCase().includes('A/S자재창고')) client = inWh;

      const baseSig = `${date}|${code}|${txType}|${client}|${dest}|${lot}|${qty}`;
      const seq = (seqMap.get(baseSig) || 0) + 1;
      seqMap.set(baseSig, seq);
      parsed.push({ id: `${baseSig}#${seq}`, date, code, name, spec, txCat, txType, inWh, client, dest, qty, lot });
    }
    return { rows: parsed, excludedCount };
  }

  function parseProdGrid(grid) {
    if (!Array.isArray(grid) || !grid.length) throw new Error('시트에 데이터가 없습니다.');
    let headerIdx = -1;
    let colMap = {};
    for (let r = 0; r < Math.min(20, grid.length); r++) {
      const row = grid[r];
      if (!Array.isArray(row)) continue;
      const norm = row.map(normalizeHeader);
      const codeCol = norm.findIndex(h => h === '제품code' || h === '품목코드' || h === '제품코드');
      const dateCol = norm.findIndex(h => h.includes('실적일') || h.includes('생산일'));
      const lotCol = norm.findIndex(h => h.includes('lot'));
      if (codeCol >= 0 && dateCol >= 0 && lotCol >= 0) {
        headerIdx = r;
        colMap = {
          code: codeCol, date: dateCol,
          name: norm.findIndex(h => h === '품명' || h === '품목명'),
          spec: norm.findIndex(h => h === '규격'),
          qty: norm.findIndex(h => h === '수량'),
          lot: lotCol
        };
        break;
      }
    }
    if (headerIdx < 0) throw new Error('ERP 제품LOT생산실적및재고조회 헤더(제품Code, 실적일, Lot_No)를 찾을 수 없습니다.');

    const parsed = [];
    let skippedNonP = 0;
    const seqMap = new Map();
    for (let r = headerIdx + 1; r < grid.length; r++) {
      const row = grid[r];
      if (!Array.isArray(row)) continue;
      const code = toHalfWidth(row[colMap.code]);
      const date = parseExcelDate(row[colMap.date]);
      if (!code || !date) continue;
      if (!isProductCodeP(code)) { skippedNonP++; continue; }

      const name = colMap.name >= 0 ? toHalfWidth(row[colMap.name]) : '';
      const spec = colMap.spec >= 0 ? toHalfWidth(row[colMap.spec]) : '';
      const qty = colMap.qty >= 0 ? parseNum(row[colMap.qty]) : 0;
      const lot = colMap.lot >= 0 ? toHalfWidth(row[colMap.lot]) : '';

      const baseSig = `${date}|${code}|${lot}|${qty}`;
      const seq = (seqMap.get(baseSig) || 0) + 1;
      seqMap.set(baseSig, seq);
      parsed.push({ id: `${baseSig}#${seq}`, date, code, name, spec, qty, lot });
    }
    return { rows: parsed, skippedNonP };
  }

  // =========================================================================
  // 데이터 병합 & 저장 (LocalStorage + Firestore 청크)
  // =========================================================================
  function mergeById(existing, incoming) {
    const map = new Map();
    existing.forEach(r => { if (r && r.id && isProductCodeP(r.code)) map.set(r.id, r); });
    let added = 0;
    let updated = 0;
    incoming.forEach(r => {
      if (!r || !r.id || !isProductCodeP(r.code)) return;
      if (map.has(r.id)) updated++;
      else added++;
      map.set(r.id, r);
    });
    return { merged: Array.from(map.values()), added, updated };
  }

  function packShipRow(r) { return [r.id, r.date, r.code, r.name, r.spec, r.txType, r.client, r.dest, r.qty, r.lot]; }
  function unpackShipRow(arr) {
    if (!Array.isArray(arr)) return arr;
    return {
      id: arr[0] || '', date: arr[1] || '', code: arr[2] || '', name: arr[3] || '',
      spec: arr[4] || '', txType: arr[5] || '', client: arr[6] || '', dest: arr[7] || '',
      qty: Number(arr[8]) || 0, lot: arr[9] || ''
    };
  }
  function packProdRow(r) { return [r.id, r.date, r.code, r.name, r.spec, r.qty, r.lot]; }
  function unpackProdRow(arr) {
    if (!Array.isArray(arr)) return arr;
    return {
      id: arr[0] || '', date: arr[1] || '', code: arr[2] || '', name: arr[3] || '',
      spec: arr[4] || '', qty: Number(arr[5]) || 0, lot: arr[6] || ''
    };
  }

  function saveToLocalCache() {
    try {
      localStorage.setItem(LS_LOCAL_KEY, JSON.stringify({
        v: 2,
        ship: shipRows.map(packShipRow),
        prod: prodRows.map(packProdRow),
        overrides: lotOverrides,
        updatedAt: new Date().toISOString()
      }));
    } catch (e) {
      console.warn('[LotShipment] 로컬 캐시 저장 생략:', e.message);
    }
  }

  function loadFromLocalCache() {
    try {
      const raw = localStorage.getItem(LS_LOCAL_KEY) || localStorage.getItem('pms_lot_shipment_ledger_v1');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.ship)) shipRows = parsed.ship.map(unpackShipRow).filter(r => isProductCodeP(r.code));
      if (parsed && Array.isArray(parsed.prod)) prodRows = parsed.prod.map(unpackProdRow).filter(r => isProductCodeP(r.code));
      if (parsed && parsed.overrides && typeof parsed.overrides === 'object') lotOverrides = parsed.overrides;
    } catch (e) {
      console.warn('[LotShipment] 로컬 캐시 로드 실패:', e);
    }
  }

  async function loadFromDb(force = false) {
    if (isDbLoaded && !force) return;
    const db = deps.getDb();
    if (!deps.isFirestoreActive() || !db) return;

    try {
      const metaCol = db.collection('pms_metadata');
      const metaRef = metaCol.doc('lot_shipment_ledger');
      const metaSnap = await metaRef.get();
      if (!metaSnap.exists) { isDbLoaded = true; return; }
      const meta = metaSnap.data() || {};
      const shipCount = Number(meta.shipChunkCount) || 0;
      const prodCount = Number(meta.prodChunkCount) || 0;

      const shipPromises = [];
      for (let i = 0; i < shipCount; i++) shipPromises.push(metaCol.doc(`lot_shipment_ship_${i}`).get());
      const prodPromises = [];
      for (let i = 0; i < prodCount; i++) prodPromises.push(metaCol.doc(`lot_shipment_prod_${i}`).get());

      const [shipDocs, prodDocs] = await Promise.all([Promise.all(shipPromises), Promise.all(prodPromises)]);

      const loadedShip = [];
      shipDocs.forEach(doc => {
        if (!doc.exists) return;
        const d = doc.data();
        const list = typeof d?.rowsJson === 'string' ? JSON.parse(d.rowsJson) : (d?.rows || []);
        list.forEach(r => {
          const item = unpackShipRow(r);
          if (isProductCodeP(item.code)) loadedShip.push(item);
        });
      });

      const loadedProd = [];
      prodDocs.forEach(doc => {
        if (!doc.exists) return;
        const d = doc.data();
        const list = typeof d?.rowsJson === 'string' ? JSON.parse(d.rowsJson) : (d?.rows || []);
        list.forEach(r => {
          const item = unpackProdRow(r);
          if (isProductCodeP(item.code)) loadedProd.push(item);
        });
      });

      shipRows = loadedShip;
      prodRows = loadedProd;
      lotOverrides = (meta.overrides && typeof meta.overrides === 'object') ? meta.overrides : {};
      isDirty = false;
      isDbLoaded = true;
      saveToLocalCache();
      refreshAllViews();
    } catch (err) {
      console.error('[LotShipment] Firestore 로드 실패:', err);
    }
  }

  async function saveToDb(silent = false) {
    if (deps.isGuestReadOnly(!silent)) return;
    saveToLocalCache();

    const db = deps.getDb();
    if (!deps.isFirestoreActive() || !db) {
      isDirty = false;
      updateSaveButtonState();
      if (!silent) deps.showToast('로컬에 저장되었습니다 (오프라인 모드)');
      return;
    }

    const btnSave = document.getElementById('btn-ls-save-db');
    if (btnSave) { btnSave.disabled = true; btnSave.textContent = '저장 중...'; }

    try {
      const metaCol = db.collection('pms_metadata');
      const metaRef = metaCol.doc('lot_shipment_ledger');
      const prevMeta = await metaRef.get();
      const prevShipChunks = prevMeta.exists ? (Number(prevMeta.data()?.shipChunkCount) || 0) : 0;
      const prevProdChunks = prevMeta.exists ? (Number(prevMeta.data()?.prodChunkCount) || 0) : 0;

      const shipPacked = shipRows.map(packShipRow);
      const prodPacked = prodRows.map(packProdRow);
      const shipChunkCount = Math.ceil(shipPacked.length / SHIP_CHUNK_SIZE);
      const prodChunkCount = Math.ceil(prodPacked.length / PROD_CHUNK_SIZE);

      const writes = [];
      for (let i = 0; i < shipChunkCount; i++) {
        writes.push(metaCol.doc(`lot_shipment_ship_${i}`).set({
          rowsJson: JSON.stringify(shipPacked.slice(i * SHIP_CHUNK_SIZE, (i + 1) * SHIP_CHUNK_SIZE))
        }));
      }
      for (let i = shipChunkCount; i < prevShipChunks; i++) {
        writes.push(metaCol.doc(`lot_shipment_ship_${i}`).delete());
      }
      for (let i = 0; i < prodChunkCount; i++) {
        writes.push(metaCol.doc(`lot_shipment_prod_${i}`).set({
          rowsJson: JSON.stringify(prodPacked.slice(i * PROD_CHUNK_SIZE, (i + 1) * PROD_CHUNK_SIZE))
        }));
      }
      for (let i = prodChunkCount; i < prevProdChunks; i++) {
        writes.push(metaCol.doc(`lot_shipment_prod_${i}`).delete());
      }
      await Promise.all(writes);

      const user = deps.getUser();
      await metaRef.set({
        version: 2,
        shipChunkCount,
        prodChunkCount,
        shipCount: shipRows.length,
        prodCount: prodRows.length,
        overrides: lotOverrides,
        updatedAt: new Date().toISOString(),
        updatedBy: user ? `${user.name}(${user.loginId})` : ''
      });

      isDirty = false;
      updateSaveButtonState();
      if (!silent) {
        deps.showToast(`DB 저장 완료 (출하 ${formatNum(shipRows.length)}건 · 실적 ${formatNum(prodRows.length)}건 · 보정 ${Object.keys(lotOverrides).length}건)`);
      }
    } catch (err) {
      console.error('[LotShipment] Firestore 저장 실패:', err);
      if (!silent) alert('DB 저장 중 오류가 발생했습니다: ' + (err.message || err));
    } finally {
      if (btnSave) { btnSave.disabled = false; updateSaveButtonState(); }
    }
  }

  async function resetAllData() {
    const prevShip = shipRows.length;
    const prevProd = prodRows.length;
    const prevOv = Object.keys(lotOverrides).length;

    shipRows = [];
    prodRows = [];
    lotOverrides = {};
    isDirty = false;
    editSelectedCode = '';
    editFilterLot = '';
    editFilterModel = '';
    selectedFolderTarget = null;

    try {
      localStorage.removeItem(LS_LOCAL_KEY);
      localStorage.removeItem('pms_lot_shipment_ledger_v1');
    } catch (e) { /* ignore */ }

    const db = deps.getDb();
    if (deps.isFirestoreActive() && db) {
      const metaCol = db.collection('pms_metadata');
      const metaRef = metaCol.doc('lot_shipment_ledger');
      const snap = await metaRef.get();
      const shipCnt = snap.exists ? (Number(snap.data()?.shipChunkCount) || 0) : 0;
      const prodCnt = snap.exists ? (Number(snap.data()?.prodChunkCount) || 0) : 0;
      const deletes = [];
      for (let i = 0; i < shipCnt; i++) deletes.push(metaCol.doc(`lot_shipment_ship_${i}`).delete());
      for (let i = 0; i < prodCnt; i++) deletes.push(metaCol.doc(`lot_shipment_prod_${i}`).delete());
      deletes.push(metaRef.delete());
      await Promise.all(deletes);
    }

    refreshAllViews();
    return { prevShip, prevProd, prevOv };
  }

  function getStats() {
    return {
      shipCount: shipRows.length,
      prodCount: prodRows.length,
      overrideCount: Object.keys(lotOverrides).length
    };
  }

  function updateSaveButtonState() {
    const btn = document.getElementById('btn-ls-save-db');
    if (btn) btn.textContent = isDirty ? 'DB 저장 *' : 'DB 저장';
  }

  // =========================================================================
  // 보정(Overrides) 적용 & 비교 계산
  // =========================================================================
  function buildEffectiveShipRows() {
    const out = [];
    shipRows.forEach(r => {
      if (!isProductCodeP(r.code)) return;
      const ov = lotOverrides[r.id];
      if (Array.isArray(ov)) {
        // ov가 빈 배열([])이면 삭제(제외)된 행
        ov.forEach((seg, idx) => {
          out.push({
            ...r,
            lot: toHalfWidth(seg.lot),
            qty: Number(seg.qty) || 0,
            sourceId: r.id,
            splitIdx: idx,
            splitTotal: ov.length,
            isEdited: true,
            originalLot: r.lot,
            originalQty: r.qty
          });
        });
      } else {
        out.push({
          ...r,
          sourceId: r.id,
          splitIdx: 0,
          splitTotal: 1,
          isEdited: false,
          originalLot: r.lot,
          originalQty: r.qty
        });
      }
    });
    cachedEffectiveShipRows = out;
    return out;
  }

  function recomputeAllData() {
    buildEffectiveShipRows();
    const map = new Map();
    const makeKey = (code, lot) => `${code}||${lot || '(미지정)'}`;

    prodRows.forEach(r => {
      if (!isProductCodeP(r.code)) return;
      const lotKey = r.lot || '(미지정)';
      const k = makeKey(r.code, lotKey);
      if (!map.has(k)) {
        map.set(k, {
          key: k, code: r.code, name: r.name, spec: r.spec, lot: lotKey,
          prodDate: r.date, prodQty: 0, hasProd: false,
          shipQty: 0, shipCount: 0, lastShipDate: ''
        });
      }
      const rec = map.get(k);
      rec.hasProd = true;
      rec.prodQty += r.qty;
      if (!rec.name && r.name) rec.name = r.name;
      if (!rec.spec && r.spec) rec.spec = r.spec;
      if (r.date && (!rec.prodDate || r.date < rec.prodDate)) rec.prodDate = r.date;
    });

    cachedEffectiveShipRows.forEach(r => {
      const lotKey = r.lot || '(미지정)';
      const k = makeKey(r.code, lotKey);
      if (!map.has(k)) {
        map.set(k, {
          key: k, code: r.code, name: r.name, spec: r.spec, lot: lotKey,
          prodDate: '', prodQty: 0, hasProd: false,
          shipQty: 0, shipCount: 0, lastShipDate: ''
        });
      }
      const rec = map.get(k);
      rec.shipQty += r.qty;
      rec.shipCount++;
      if (!rec.name && r.name) rec.name = r.name;
      if (!rec.spec && r.spec) rec.spec = r.spec;
      if (r.date && (!rec.lastShipDate || r.date > rec.lastShipDate)) rec.lastShipDate = r.date;
    });

    const list = Array.from(map.values()).map(rec => {
      const diff = rec.shipQty - rec.prodQty; // 기준: 실적 수량 (초과 시 +, 잔량 시 -)
      let status = 'MATCH';
      if (!rec.hasProd && rec.shipQty > 0) status = 'NO_PROD';
      else if (rec.shipQty > rec.prodQty) status = 'OVER';
      else if (rec.hasProd && rec.shipQty === 0) status = 'UNSHIPPED';
      else if (rec.prodQty > rec.shipQty) status = 'REMAIN';
      const year = (rec.prodDate || rec.lastShipDate || '').slice(0, 4);
      return { ...rec, diff, status, year };
    });

    list.sort((a, b) => {
      const oa = STATUS_META[a.status]?.order || 9;
      const ob = STATUS_META[b.status]?.order || 9;
      if (oa !== ob) return oa - ob;
      const c = a.code.localeCompare(b.code);
      if (c !== 0) return c;
      return b.lot.localeCompare(a.lot, undefined, { numeric: true });
    });

    cachedCompareRows = list;
    cachedCompareMap = new Map(list.map(r => [r.key, r]));
    return list;
  }

  function isRowMatched(effRow) {
    const lotKey = effRow.lot || '(미지정)';
    const rec = cachedCompareMap.get(`${effRow.code}||${lotKey}`);
    return Boolean(rec && rec.status === 'MATCH');
  }

  // LOT 보정 액션
  function updateSegmentLot(sourceId, splitIdx, newLot) {
    const orig = shipRows.find(r => r.id === sourceId);
    if (!orig) return;
    const cleanLot = toHalfWidth(newLot);
    const current = Array.isArray(lotOverrides[sourceId])
      ? lotOverrides[sourceId].map(s => ({ ...s }))
      : [{ lot: orig.lot, qty: orig.qty }];
    if (!current[splitIdx]) return;
    current[splitIdx].lot = cleanLot;

    if (current.length === 1 && current[0].lot === orig.lot && current[0].qty === orig.qty) {
      delete lotOverrides[sourceId];
    } else {
      lotOverrides[sourceId] = current;
    }
    isDirty = true;
    saveToLocalCache();
    refreshAllViews();
  }

  function splitSegmentQty(sourceId, splitIdx, moveQty, targetLot) {
    const orig = shipRows.find(r => r.id === sourceId);
    if (!orig) return;
    const current = Array.isArray(lotOverrides[sourceId])
      ? lotOverrides[sourceId].map(s => ({ ...s }))
      : [{ lot: orig.lot, qty: orig.qty }];
    const seg = current[splitIdx];
    if (!seg) return;

    const mQty = parseNum(moveQty);
    if (mQty <= 0 || mQty >= seg.qty) {
      alert(`분할 수량은 1 ~ ${seg.qty - 1} 사이여야 합니다.`);
      return;
    }
    const remainQty = seg.qty - mQty;
    const cleanTarget = toHalfWidth(targetLot) || seg.lot;

    current.splice(splitIdx, 1, { lot: seg.lot, qty: remainQty }, { lot: cleanTarget, qty: mQty });
    lotOverrides[sourceId] = current;
    isDirty = true;
    saveToLocalCache();
    refreshAllViews();
    deps.showToast(`수량 분할 완료: ${seg.lot}(${remainQty}EA) + ${cleanTarget}(${mQty}EA)`);
  }

  function updateSegmentQty(sourceId, splitIdx, newQty) {
    const orig = shipRows.find(r => r.id === sourceId);
    if (!orig) return;
    const nQty = parseNum(newQty);
    if (nQty <= 0) {
      alert('수량은 1 이상이어야 합니다. 행을 없애려면 [삭제]를 눌러주세요.');
      refreshAllViews();
      return;
    }
    const current = Array.isArray(lotOverrides[sourceId])
      ? lotOverrides[sourceId].map(s => ({ ...s }))
      : [{ lot: orig.lot, qty: orig.qty }];
    if (!current[splitIdx]) return;
    current[splitIdx].qty = nQty;

    if (current.length === 1 && current[0].lot === orig.lot && current[0].qty === orig.qty) {
      delete lotOverrides[sourceId];
    } else {
      lotOverrides[sourceId] = current;
    }
    isDirty = true;
    saveToLocalCache();
    refreshAllViews();
  }

  function deleteSegment(sourceId, splitIdx) {
    const orig = shipRows.find(r => r.id === sourceId);
    if (!orig) return;
    const current = Array.isArray(lotOverrides[sourceId])
      ? lotOverrides[sourceId].map(s => ({ ...s }))
      : [{ lot: orig.lot, qty: orig.qty }];
    if (!current[splitIdx]) return;
    current.splice(splitIdx, 1);
    lotOverrides[sourceId] = current; // 0개면 []로 남아 삭제 상태 유지
    isDirty = true;
    saveToLocalCache();
    refreshAllViews();
    deps.showToast('해당 출하 행을 제외(삭제)했습니다. 상단 [원본 복원]으로 되돌릴 수 있습니다.');
  }

  function restoreItemOverrides() {
    if (!editSelectedCode) return;
    let restored = 0;
    shipRows.forEach(r => {
      if (r.code === editSelectedCode && lotOverrides[r.id] !== undefined) {
        delete lotOverrides[r.id];
        restored++;
      }
    });
    if (restored > 0) {
      isDirty = true;
      saveToLocalCache();
      refreshAllViews();
      deps.showToast(`${editSelectedCode} 보정/삭제 내역 ${restored}건을 원본으로 복원했습니다.`);
    }
  }

  function revertOverride(sourceId) {
    if (!lotOverrides[sourceId]) return;
    delete lotOverrides[sourceId];
    isDirty = true;
    saveToLocalCache();
    refreshAllViews();
    deps.showToast('해당 출하 건을 ERP 원본으로 복원했습니다.');
  }

  // =========================================================================
  // 서브탭 1: 로트 수량비교
  // =========================================================================
  function getFilteredCompareRows() {
    const q = toHalfWidth(compareSearch).toLowerCase();
    return cachedCompareRows.filter(r => {
      if (compareYear !== 'ALL' && r.year !== compareYear) return false;
      if (compareStatus === 'MISMATCH' && r.status === 'MATCH') return false;
      if (compareStatus !== 'ALL' && compareStatus !== 'MISMATCH' && r.status !== compareStatus) return false;
      if (q) {
        const hay = `${r.code} ${r.name} ${r.spec} ${r.lot}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderCompareTab() {
    const yearScoped = cachedCompareRows.filter(r => compareYear === 'ALL' || r.year === compareYear);
    const counts = { ALL: yearScoped.length, MISMATCH: 0, OVER: 0, NO_PROD: 0, REMAIN: 0, UNSHIPPED: 0, MATCH: 0 };
    yearScoped.forEach(r => {
      counts[r.status] = (counts[r.status] || 0) + 1;
      if (r.status !== 'MATCH') counts.MISMATCH++;
    });

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = formatNum(v); };
    setTxt('ls-cnt-all', counts.ALL);
    setTxt('ls-cnt-mismatch', counts.MISMATCH);
    setTxt('ls-cnt-over', counts.OVER);
    setTxt('ls-cnt-noprod', counts.NO_PROD);
    setTxt('ls-cnt-remain', counts.REMAIN);
    setTxt('ls-cnt-unship', counts.UNSHIPPED);
    setTxt('ls-cnt-match', counts.MATCH);

    const rate = counts.ALL > 0 ? Math.round((counts.MATCH / counts.ALL) * 1000) / 10 : 0;
    const rateEl = document.getElementById('ls-kpi-rate');
    const fillEl = document.getElementById('ls-kpi-bar-fill');
    const subEl = document.getElementById('ls-kpi-sub');
    if (rateEl) rateEl.textContent = `${rate}%`;
    if (fillEl) fillEl.style.width = `${rate}%`;
    if (subEl) subEl.textContent = `일치 ${formatNum(counts.MATCH)} / 전체 ${formatNum(counts.ALL)} LOT`;

    const labelMap = {
      MISMATCH: '수정/확인 필요', OVER: '초과출하', NO_PROD: '실적없음',
      REMAIN: '잔량있음', UNSHIPPED: '미출하', MATCH: '일치 완료', ALL: '전체 LOT'
    };
    const filterLabelEl = document.getElementById('ls-compare-filter-label');
    if (filterLabelEl) filterLabelEl.textContent = labelMap[compareStatus] || '전체';

    const tbody = document.getElementById('ls-compare-tbody');
    if (!tbody) return;

    const rows = getFilteredCompareRows();
    const limitEl = document.getElementById('ls-compare-row-limit');
    if (limitEl) {
      const lv = limitEl.value;
      comparePageSize = lv === 'ALL' ? 0 : (parseInt(lv, 10) || 50);
    }
    const isAll = !comparePageSize || comparePageSize <= 0;
    const totalPages = isAll ? 1 : Math.max(1, Math.ceil(rows.length / comparePageSize));
    comparePage = Math.min(Math.max(1, comparePage), totalPages);
    const startIdx = isAll ? 0 : (comparePage - 1) * comparePageSize;
    const fromN = rows.length === 0 ? 0 : startIdx + 1;
    const toN = isAll ? rows.length : Math.min(rows.length, startIdx + comparePageSize);

    const rangeEl = document.getElementById('ls-compare-page-range-info');
    if (rangeEl) {
      rangeEl.textContent = `전체 ${formatNum(rows.length)}건 중 ${formatNum(fromN)}~${formatNum(toN)}건`;
    }
    const btnsEl = document.getElementById('ls-compare-page-btns');
    if (btnsEl) {
      let bHtml = `<button type="button" class="quality-page-btn" data-page="${comparePage - 1}" ${comparePage <= 1 ? 'disabled' : ''}>이전</button>`;
      const maxBtns = 7;
      let pStart = Math.max(1, comparePage - Math.floor(maxBtns / 2));
      let pEnd = Math.min(totalPages, pStart + maxBtns - 1);
      if (pEnd - pStart + 1 < maxBtns) pStart = Math.max(1, pEnd - maxBtns + 1);
      if (pStart > 1) {
        bHtml += `<button type="button" class="quality-page-btn" data-page="1">1</button>`;
        if (pStart > 2) bHtml += `<span style="padding:0 3px; color:#94a3b8;">…</span>`;
      }
      for (let p = pStart; p <= pEnd; p++) {
        bHtml += `<button type="button" class="quality-page-btn ${p === comparePage ? 'active' : ''}" data-page="${p}">${p}</button>`;
      }
      if (pEnd < totalPages) {
        if (pEnd < totalPages - 1) bHtml += `<span style="padding:0 3px; color:#94a3b8;">…</span>`;
        bHtml += `<button type="button" class="quality-page-btn" data-page="${totalPages}">${totalPages}</button>`;
      }
      bHtml += `<button type="button" class="quality-page-btn" data-page="${comparePage + 1}" ${comparePage >= totalPages ? 'disabled' : ''}>다음</button>`;
      btnsEl.innerHTML = bHtml;
    }

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="11" class="ls-empty-cell">${cachedCompareRows.length ? '선택한 필터 조건에 해당하는 LOT가 없습니다.' : '출하이력과 LOT생산실적 파일을 첨부하면 LOT별 수량 차이가 자동 분석됩니다.'}</td></tr>`;
      return;
    }

    const displayRows = isAll ? rows : rows.slice(startIdx, startIdx + comparePageSize);
    tbody.innerHTML = displayRows.map(r => {
      const meta = STATUS_META[r.status] || STATUS_META.MATCH;
      const diffCls = r.diff > 0 ? 'ls-diff-neg' : (r.diff < 0 ? 'ls-diff-pos' : 'ls-diff-zero');
      return `
        <tr class="ls-compare-row" data-ls-jump-code="${escapeHtml(r.code)}" data-ls-jump-lot="${escapeHtml(r.lot === '(미지정)' ? '' : r.lot)}">
          <td class="ls-col-center"><span class="ls-status-pill ${meta.cls}">${meta.label}</span></td>
          <td class="ls-col-code">${escapeHtml(r.code)}</td>
          <td>${escapeHtml(r.name)}</td>
          <td class="ls-col-spec">${escapeHtml(r.spec)}</td>
          <td class="ls-col-center ls-col-lot">${escapeHtml(r.lot)}</td>
          <td class="ls-col-center">${escapeHtml(r.prodDate || '-')}</td>
          <td class="ls-col-num">${r.hasProd ? formatNum(r.prodQty) : '<span style="color:var(--text-muted)">-</span>'}</td>
          <td class="ls-col-num">${formatNum(r.shipQty)}</td>
          <td class="ls-col-num ${diffCls}">${r.diff > 0 ? `+${formatNum(r.diff)}` : formatNum(r.diff)}</td>
          <td class="ls-col-num">${formatNum(r.shipCount)}</td>
          <td class="ls-col-center"><button type="button" class="btn btn-xs btn-outline">편집</button></td>
        </tr>
      `;
    }).join('');
  }

  // =========================================================================
  // 서브탭 2: 출하내역 편집 (기존 LOT별 출하관리대장 레이아웃 + 직접 편집)
  // =========================================================================
  function getUniqueItems() {
    const map = new Map();
    cachedEffectiveShipRows.forEach(r => {
      if (!map.has(r.code)) map.set(r.code, { code: r.code, name: r.name, spec: r.spec, shipQty: 0, lots: new Set() });
      const it = map.get(r.code);
      if (!it.name && r.name) it.name = r.name;
      if (!it.spec && r.spec) it.spec = r.spec;
      it.shipQty += r.qty;
      if (r.lot) it.lots.add(r.lot);
    });
    prodRows.forEach(r => {
      if (!isProductCodeP(r.code)) return;
      if (!map.has(r.code)) map.set(r.code, { code: r.code, name: r.name, spec: r.spec, shipQty: 0, lots: new Set() });
      const it = map.get(r.code);
      if (!it.name && r.name) it.name = r.name;
      if (!it.spec && r.spec) it.spec = r.spec;
      if (r.lot) it.lots.add(r.lot);
    });
    return Array.from(map.values()).sort((a, b) => a.code.localeCompare(b.code));
  }

  function getFilteredEditRows() {
    const modelQ = toHalfWidth(editFilterModel).toLowerCase();
    const lotQ = toHalfWidth(editFilterLot);
    const monthQ = editFilterMonth;

    if (modelQ) {
      return cachedEffectiveShipRows.filter(r => {
        const hay = `${r.spec} ${r.name} ${r.code}`.toLowerCase();
        if (!hay.includes(modelQ)) return false;
        if (lotQ && !matchesLotFilter(r.lot, lotQ)) return false;
        if (monthQ && r.date.slice(5, 7) !== monthQ) return false;
        return true;
      }).sort((a, b) => a.date.localeCompare(b.date) || a.lot.localeCompare(b.lot, undefined, { numeric: true }));
    }

    if (editSelectedCode) {
      return cachedEffectiveShipRows.filter(r => {
        if (r.code !== editSelectedCode) return false;
        if (lotQ && !matchesLotFilter(r.lot, lotQ)) return false;
        if (monthQ && r.date.slice(5, 7) !== monthQ) return false;
        return true;
      }).sort((a, b) => a.date.localeCompare(b.date) || a.lot.localeCompare(b.lot, undefined, { numeric: true }));
    }

    if (lotQ) {
      return cachedEffectiveShipRows.filter(r => {
        if (!matchesLotFilter(r.lot, lotQ)) return false;
        if (monthQ && r.date.slice(5, 7) !== monthQ) return false;
        return true;
      }).sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code));
    }

    return [];
  }

  function populateEditItemSelect() {
    const sel = document.getElementById('ls-edit-item-select');
    if (!sel) return;
    const allItems = getUniqueItems();
    sel.innerHTML = `<option value="">품목 선택 (${allItems.length}개)</option>` +
      allItems.map(it => {
        const alt = getItemAltName(it.code, it.name);
        return `<option value="${escapeHtml(it.code)}">${escapeHtml(it.code)} · ${escapeHtml(alt)} (${it.lots.size} LOT)</option>`;
      }).join('');
    if (editSelectedCode && allItems.some(it => it.code === editSelectedCode)) {
      sel.value = editSelectedCode;
    } else {
      sel.value = '';
    }
  }

  function populateEditLotDropdown() {
    const sel = document.getElementById('ls-filter-lot-select');
    if (!sel) return;
    if (!editSelectedCode) {
      sel.innerHTML = `<option value="">전체 LOT</option>`;
      return;
    }
    const lotSet = new Set();
    cachedEffectiveShipRows.forEach(r => { if (r.code === editSelectedCode && r.lot) lotSet.add(r.lot); });
    prodRows.forEach(r => { if (r.code === editSelectedCode && r.lot) lotSet.add(r.lot); });
    const sorted = Array.from(lotSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    sel.innerHTML = `<option value="">전체 LOT (${sorted.length}개)</option>` +
      sorted.map(lot => `<option value="${escapeHtml(lot)}">${escapeHtml(lot)}</option>`).join('');
    sel.value = lotSet.has(editFilterLot) ? editFilterLot : '';
  }

  function renderEditQtyCheckCard(rows) {
    const banner = document.getElementById('ls-qty-status-banner');
    const prodBox = document.getElementById('ls-box-prod');
    const prodValEl = document.getElementById('ls-qty-prod-val');
    const shipValEl = document.getElementById('ls-qty-ship-val');
    const diffValEl = document.getElementById('ls-qty-diff-val');
    const restoreBtn = document.getElementById('btn-ls-restore-item');
    if (!banner) return;

    if (restoreBtn) {
      const hasAnyOv = editSelectedCode && shipRows.some(r => r.code === editSelectedCode && lotOverrides[r.id] !== undefined);
      restoreBtn.style.display = hasAnyOv ? 'inline-flex' : 'none';
    }

    const shipTotal = rows.reduce((acc, r) => acc + r.qty, 0);

    if (!editSelectedCode && !editFilterModel) {
      banner.className = 'ls-qty-status-pill is-neutral';
      banner.textContent = '대기';
      if (prodBox) prodBox.className = 'ls-stat-box is-green';
      prodValEl.textContent = '-';
      shipValEl.textContent = '-';
      diffValEl.textContent = '-';
      return;
    }

    if (editFilterModel) {
      banner.className = 'ls-qty-status-pill is-info';
      banner.textContent = `형식번호 (${editFilterModel})`;
      if (prodBox) prodBox.className = 'ls-stat-box is-green';
      prodValEl.textContent = '-';
      shipValEl.textContent = formatNum(shipTotal);
      diffValEl.textContent = '-';
      return;
    }

    const lotQ = toHalfWidth(editFilterLot);
    const matchingProd = prodRows.filter(r => r.code === editSelectedCode && (!lotQ || matchesLotFilter(r.lot, lotQ)));
    const hasProd = matchingProd.length > 0;
    const prodTotal = matchingProd.reduce((acc, r) => acc + r.qty, 0);
    const diff = shipTotal - prodTotal; // 기준: 실적 수량 (초과 시 +, 잔량 시 -)

    if (prodBox) {
      prodBox.className = `ls-stat-box ${hasProd ? 'is-green' : 'is-red'}`;
    }
    prodValEl.textContent = hasProd ? formatNum(prodTotal) : '없음';
    shipValEl.textContent = formatNum(shipTotal);
    diffValEl.textContent = diff > 0 ? `+${formatNum(diff)}` : formatNum(diff);

    if (!hasProd && shipTotal === 0) {
      banner.className = 'ls-qty-status-pill is-neutral';
      banner.textContent = '내역없음';
    } else if (!hasProd && shipTotal > 0) {
      banner.className = 'ls-qty-status-pill is-noprod';
      banner.textContent = '실적없음';
    } else if (shipTotal > prodTotal) {
      banner.className = 'ls-qty-status-pill is-over';
      banner.textContent = '초과출하';
    } else if (prodTotal > shipTotal && shipTotal === 0) {
      banner.className = 'ls-qty-status-pill is-unship';
      banner.textContent = '미출하';
    } else if (prodTotal > shipTotal) {
      banner.className = 'ls-qty-status-pill is-remain';
      banner.textContent = '잔량있음';
    } else {
      banner.className = 'ls-qty-status-pill is-match';
      banner.textContent = '일치';
    }
  }

  function renderEditTab() {
    populateEditItemSelect();
    const tbody = document.getElementById('ls-edit-tbody');
    const tfoot = document.getElementById('ls-edit-tfoot');
    const tfootQtyEl = document.getElementById('ls-edit-tfoot-qty');
    const tfootTail = document.getElementById('ls-edit-tfoot-tail');
    const rowCntEl = document.getElementById('ls-edit-row-count');
    const actionTh = document.getElementById('ls-edit-col-action');
    const chkAll = document.getElementById('chk-ls-edit-all');
    if (!tbody) return;

    if (chkAll) chkAll.checked = false;

    const rows = getFilteredEditRows();
    const totalQty = rows.reduce((acc, r) => acc + r.qty, 0);
    if (tfootQtyEl) tfootQtyEl.textContent = formatNum(totalQty);
    if (rowCntEl) rowCntEl.textContent = formatNum(rows.length);

    renderEditQtyCheckCard(rows);

    const hasEdited = rows.some(r => r.isEdited);
    if (actionTh) actionTh.style.display = hasEdited ? '' : 'none';
    if (tfootTail) tfootTail.colSpan = hasEdited ? 2 : 1;

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="${hasEdited ? 11 : 10}" class="ls-empty-cell">${(!editSelectedCode && !editFilterModel && !editFilterLot) ? '[로트 수량비교]에서 LOT를 클릭하거나 상단에서 품목·형식번호를 선택해 주세요.' : '선택한 조건에 해당하는 출하 이력이 없습니다.'}</td></tr>`;
      if (tfoot) tfoot.style.display = 'none';
      return;
    }

    const lotsByCode = new Map();
    const getCodeLots = (code) => {
      if (lotsByCode.has(code)) return lotsByCode.get(code);
      const s = new Set();
      cachedCompareRows.forEach(c => { if (c.code === code && c.lot && c.lot !== '(미지정)') s.add(c.lot); });
      const arr = Array.from(s).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      lotsByCode.set(code, arr);
      return arr;
    };

    tbody.innerHTML = rows.map(r => {
      const lotOpts = getCodeLots(r.code);
      const matched = isRowMatched(r);
      return `
        <tr class="${r.isEdited ? 'ls-row-edited' : ''}" data-source-id="${escapeHtml(r.sourceId)}" data-split-idx="${r.splitIdx}">
          <td class="ls-col-center"><input type="checkbox" class="chk-ls-edit-row" title="행 선택"></td>
          <td class="ls-col-center">${escapeHtml(r.date)}</td>
          <td class="ls-col-code">${escapeHtml(r.code)}</td>
          <td>${escapeHtml(r.name)}</td>
          <td class="ls-col-spec">${escapeHtml(r.spec)}</td>
          <td class="ls-col-center"><span class="ls-tx-tag">${escapeHtml(r.txType)}</span></td>
          <td>${escapeHtml(r.client)}</td>
          <td class="ls-col-dest">${escapeHtml(r.dest)}</td>
          <td class="ls-col-num">
            <input type="text" inputmode="numeric" class="form-input form-input-sm ls-inline-qty-input" value="${formatNum(r.qty)}" title="수량 직접 입력 (변경 후 Enter 또는 포커스 이동)">
          </td>
          <td class="ls-col-center">
            <select class="form-select form-select-sm ls-inline-lot-select ${matched ? 'is-ok' : 'is-warn'}" title="LOT 번호 변경">
              ${lotOpts.includes(r.lot) ? '' : `<option value="${escapeHtml(r.lot)}" selected>${escapeHtml(r.lot || '(미지정)')}</option>`}
              ${lotOpts.map(l => `<option value="${escapeHtml(l)}" ${l === r.lot ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}
              <option value="__CUSTOM__">직접 입력...</option>
            </select>
            ${r.isEdited ? `<div class="ls-orig-mini">원본 ${escapeHtml(r.originalLot)} (${formatNum(r.originalQty)})</div>` : ''}
          </td>
          ${hasEdited ? `
            <td class="ls-col-center">
              ${r.isEdited ? `<button type="button" class="btn btn-xs btn-outline ls-btn-revert" style="color:#2563eb;" title="ERP 원본으로 복원">원복</button>` : ''}
            </td>
          ` : ''}
        </tr>
      `;
    }).join('');
    if (tfoot) tfoot.style.display = '';
  }

  // =========================================================================
  // 서브탭 3: 출하완료 폴더 (품목별[로트+결번] / 월별[수신기류] / 일일[출고현황표])
  // =========================================================================
  function buildItemLotEntriesWithGaps(code, matchedLotMap) {
    // matchedLotMap: Map<lot, { qty, rows }>
    // 같은 연도 접두어(예: "26-") 그룹 내에서 min~max 사이 빠진 번호 채우기
    const prefixGroups = new Map(); // prefix -> Map<num, { lot, padLen }>
    const nonNumericLots = [];

    const addLotKey = (lotStr) => {
      const m = toHalfWidth(lotStr).match(/^(\d+-)(\d+)$/);
      if (m) {
        const prefix = m[1];
        const num = parseInt(m[2], 10);
        if (!prefixGroups.has(prefix)) prefixGroups.set(prefix, new Map());
        prefixGroups.get(prefix).set(num, { lot: lotStr, padLen: m[2].length });
      } else {
        nonNumericLots.push(lotStr);
      }
    };

    // 완료된 LOT + 해당 품목의 모든 비교 LOT 범위를 기준으로 결번 탐지
    Array.from(matchedLotMap.keys()).forEach(addLotKey);
    cachedCompareRows.forEach(c => {
      if (c.code === code && c.lot && c.lot !== '(미지정)') addLotKey(c.lot);
    });

    const entries = [];
    Array.from(prefixGroups.keys()).sort((a, b) => a.localeCompare(b)).forEach(prefix => {
      const numMap = prefixGroups.get(prefix);
      const nums = Array.from(numMap.keys());
      const minN = Math.min(...nums);
      const maxN = Math.max(...nums);
      const padLen = numMap.get(nums[0]).padLen;

      // 안전상 범위가 300개 초과면 존재하는 LOT만 표시
      if (maxN - minN > 300) {
        nums.sort((a, b) => a - b).forEach(n => {
          const lotStr = numMap.get(n).lot;
          const mInfo = matchedLotMap.get(lotStr);
          if (mInfo) entries.push({ lot: lotStr, isMissing: false, qty: mInfo.qty });
          else entries.push({ lot: lotStr, isMissing: true, compareRec: cachedCompareMap.get(`${code}||${lotStr}`) || null });
        });
        return;
      }

      for (let n = minN; n <= maxN; n++) {
        const lotStr = numMap.has(n) ? numMap.get(n).lot : `${prefix}${String(n).padStart(padLen, '0')}`;
        const mInfo = matchedLotMap.get(lotStr);
        if (mInfo) {
          entries.push({ lot: lotStr, isMissing: false, qty: mInfo.qty });
        } else {
          entries.push({
            lot: lotStr,
            isMissing: true,
            compareRec: cachedCompareMap.get(`${code}||${lotStr}`) || null
          });
        }
      }
    });

    nonNumericLots.sort().forEach(lotStr => {
      const mInfo = matchedLotMap.get(lotStr);
      if (mInfo) entries.push({ lot: lotStr, isMissing: false, qty: mInfo.qty });
      else entries.push({ lot: lotStr, isMissing: true, compareRec: cachedCompareMap.get(`${code}||${lotStr}`) || null });
    });

    return entries;
  }

  function renderFoldersTab() {
    const q = toHalfWidth(folderSearch).toLowerCase();
    const matchedRows = cachedEffectiveShipRows.filter(isRowMatched);
    const unmatched = cachedCompareRows.filter(r => r.status !== 'MATCH');
    const matchedCount = cachedCompareRows.filter(r => r.status === 'MATCH').length;

    const okEl = document.getElementById('ls-org-ok-cnt');
    const missEl = document.getElementById('ls-org-miss-cnt');
    if (okEl) okEl.textContent = formatNum(matchedCount);
    if (missEl) missEl.textContent = formatNum(unmatched.length);

    // 모드별 엑셀 컨트롤 전환
    document.getElementById('ls-export-ctrl-item').style.display = folderMode === 'item' ? 'inline-flex' : 'none';
    document.getElementById('ls-export-ctrl-receiver').style.display = folderMode === 'receiver' ? 'inline-flex' : 'none';
    document.getElementById('ls-export-ctrl-daily').style.display = folderMode === 'daily' ? 'inline-flex' : 'none';

    // 미완료 드로어
    const drawer = document.getElementById('ls-unmatched-drawer');
    const drawerCnt = document.getElementById('ls-unmatched-drawer-cnt');
    const drawerList = document.getElementById('ls-unmatched-list');
    if (drawer && drawerCnt && drawerList) {
      if (unmatched.length > 0) {
        drawer.style.display = '';
        drawerCnt.textContent = formatNum(unmatched.length);
        drawerList.style.display = unmatchedDrawerOpen ? 'flex' : 'none';
        if (unmatchedDrawerOpen) {
          drawerList.innerHTML = unmatched.slice(0, 80).map(u => {
            const meta = STATUS_META[u.status] || STATUS_META.OVER;
            return `
              <button type="button" class="ls-unmatched-item" data-ls-jump-code="${escapeHtml(u.code)}" data-ls-jump-lot="${escapeHtml(u.lot === '(미지정)' ? '' : u.lot)}">
                <span class="ls-status-pill ${meta.cls}">${meta.label}</span>
                <span class="ls-unmatched-code">${escapeHtml(u.code)}</span>
                <span class="ls-unmatched-lot">${escapeHtml(u.lot)}</span>
                <span class="ls-unmatched-diff">${u.diff > 0 ? `+${u.diff}` : u.diff}</span>
              </button>
            `;
          }).join('') + (unmatched.length > 80 ? `<div class="ls-empty-mini">외 ${unmatched.length - 80}건은 [로트 수량비교]에서 확인하세요.</div>` : '');
        }
      } else {
        drawer.style.display = 'none';
      }
    }

    const treeEl = document.getElementById('ls-folder-tree');
    if (!treeEl) return;

    if (folderMode === 'item') {
      // 일반 품목 (수신기류 제외) - 대체명칭 + 완료/전체 비율 + 점선 빈 슬롯
      const itemMap = new Map();
      matchedRows.forEach(r => {
        if (isReceiverItem(r.code, r.name, r.spec)) return;
        const altName = getItemAltName(r.code, r.name);
        if (q && !`${r.code} ${altName} ${r.name} ${r.spec} ${r.lot}`.toLowerCase().includes(q)) return;
        if (!itemMap.has(r.code)) itemMap.set(r.code, { code: r.code, name: altName, spec: r.spec, lotMap: new Map() });
        const it = itemMap.get(r.code);
        const lotKey = r.lot || '(미지정)';
        if (!it.lotMap.has(lotKey)) it.lotMap.set(lotKey, { qty: 0 });
        it.lotMap.get(lotKey).qty += r.qty;
      });

      const items = Array.from(itemMap.values()).sort((a, b) => a.code.localeCompare(b.code));
      if (!items.length) {
        treeEl.innerHTML = `<div class="ls-empty-mini">${matchedRows.length ? '조건에 맞는 출하완료 품목이 없습니다.' : '실적과 출하가 일치하는 일반 품목이 여기에 정리됩니다.'}</div>`;
      } else {
        treeEl.innerHTML = items.map(it => {
          const isExpanded = expandedItemCodes.has(it.code) || Boolean(q);
          const entries = buildItemLotEntriesWithGaps(it.code, it.lotMap);
          const doneCnt = it.lotMap.size;
          const totalCnt = entries.length;
          const isAllDone = doneCnt === totalCnt && totalCnt > 0;
          return `
            <div class="ls-tree-group">
              <button type="button" class="ls-tree-folder ${isExpanded ? 'is-open' : ''}" data-ls-toggle-item="${escapeHtml(it.code)}">
                <span class="ls-tree-caret">${isExpanded ? '▾' : '▸'}</span>
                ${SVG_FOLDER}
                <span class="ls-tree-label">
                  <strong>${escapeHtml(it.code)}</strong>
                  <small>${escapeHtml(it.name)}</small>
                </span>
                <span class="ls-tree-ratio ${isAllDone ? 'is-all-done' : ''}" title="출하완료 ${doneCnt}개 / 전체 ${totalCnt}개">${doneCnt}/${totalCnt}</span>
              </button>
              ${isExpanded ? `
                <div class="ls-tree-children">
                  ${entries.map(ent => {
                    const isActive = selectedFolderTarget && selectedFolderTarget.code === it.code && selectedFolderTarget.lot === ent.lot;
                    if (ent.isMissing) {
                      const hasRec = Boolean(ent.compareRec);
                      const statusTag = hasRec ? (STATUS_META[ent.compareRec.status]?.label || '미완료') : '비어있음';
                      const missCls = !hasRec
                        ? 'is-gap'
                        : (ent.compareRec.status === 'OVER' ? 'is-over-gap' : 'is-unmatched');
                      return `
                        <button type="button" class="ls-tree-leaf is-missing ${missCls} ${isActive ? 'active' : ''}"
                          data-ls-folder-mode="item-missing"
                          data-ls-code="${escapeHtml(it.code)}"
                          data-ls-lot="${escapeHtml(ent.lot)}">
                          ${SVG_DOC}
                          <span class="ls-leaf-name">LOT ${escapeHtml(ent.lot)}</span>
                          <span class="ls-leaf-miss-tag">${escapeHtml(statusTag)}</span>
                        </button>
                      `;
                    }
                    return `
                      <button type="button" class="ls-tree-leaf ${isActive ? 'active' : ''}"
                        data-ls-folder-mode="item-lot"
                        data-ls-code="${escapeHtml(it.code)}"
                        data-ls-lot="${escapeHtml(ent.lot)}">
                        ${SVG_DOC}
                        <span class="ls-leaf-name">LOT ${escapeHtml(ent.lot)}</span>
                        <span class="ls-leaf-qty">${formatNum(ent.qty)}EA</span>
                      </button>
                    `;
                  }).join('')}
                </div>
              ` : ''}
            </div>
          `;
        }).join('');
      }
    } else if (folderMode === 'receiver') {
      // 수신기류 전용 - 연도 -> 월별
      const yearMap = new Map();
      matchedRows.forEach(r => {
        if (!isReceiverItem(r.code, r.name, r.spec)) return;
        if (q && !`${r.code} ${r.name} ${r.spec} ${r.date} ${r.lot}`.toLowerCase().includes(q)) return;
        const ym = r.date.slice(0, 7) || '미지정';
        const yr = ym.slice(0, 4);
        if (!yearMap.has(yr)) yearMap.set(yr, new Map());
        const mMap = yearMap.get(yr);
        if (!mMap.has(ym)) mMap.set(ym, { ym, qty: 0, count: 0 });
        const mObj = mMap.get(ym);
        mObj.qty += r.qty;
        mObj.count++;
      });

      const years = Array.from(yearMap.keys()).sort((a, b) => b.localeCompare(a));
      if (!years.length) {
        treeEl.innerHTML = `<div class="ls-empty-mini">실적과 출하가 일치하는 수신기류 내역이 월별로 정리됩니다.</div>`;
      } else {
        treeEl.innerHTML = years.map(yr => {
          const months = Array.from(yearMap.get(yr).values()).sort((a, b) => b.ym.localeCompare(a.ym));
          const isExpanded = expandedYears.has(yr) || Boolean(q) || years.length <= 2;
          return `
            <div class="ls-tree-group">
              <button type="button" class="ls-tree-folder ${isExpanded ? 'is-open' : ''}" data-ls-toggle-year="${escapeHtml(yr)}">
                <span class="ls-tree-caret">${isExpanded ? '▾' : '▸'}</span>
                ${SVG_FOLDER}
                <span class="ls-tree-label"><strong>${escapeHtml(yr)}년 (수신기류)</strong></span>
                <span class="ls-tree-cnt">${months.length}개월</span>
              </button>
              ${isExpanded ? `
                <div class="ls-tree-children">
                  ${months.map(m => {
                    const isActive = selectedFolderTarget && selectedFolderTarget.mode === 'receiver-month' && selectedFolderTarget.month === m.ym;
                    return `
                      <button type="button" class="ls-tree-leaf ${isActive ? 'active' : ''}"
                        data-ls-folder-mode="receiver-month"
                        data-ls-month="${escapeHtml(m.ym)}">
                        ${SVG_CAL}
                        <span class="ls-leaf-name">${escapeHtml(m.ym)}월</span>
                        <span class="ls-leaf-qty">${formatNum(m.qty)}EA</span>
                      </button>
                    `;
                  }).join('')}
                </div>
              ` : ''}
            </div>
          `;
        }).join('');
      }
    } else {
      // 일일 출고현황표 - 월 -> 일자별
      const monthMap = new Map();
      // 해당 날짜에 미완료 건이 섞여 있는지 체크
      const dayUnmatchedSet = new Set();
      cachedEffectiveShipRows.forEach(r => { if (!isRowMatched(r) && r.date) dayUnmatchedSet.add(r.date); });

      matchedRows.forEach(r => {
        if (q && !`${r.code} ${r.name} ${r.spec} ${r.date} ${r.lot}`.toLowerCase().includes(q)) return;
        const ym = r.date.slice(0, 7) || '미지정';
        if (!monthMap.has(ym)) monthMap.set(ym, new Map());
        const dMap = monthMap.get(ym);
        if (!dMap.has(r.date)) dMap.set(r.date, { date: r.date, qty: 0, count: 0 });
        const dObj = dMap.get(r.date);
        dObj.qty += r.qty;
        dObj.count++;
      });

      const months = Array.from(monthMap.keys()).sort((a, b) => b.localeCompare(a));
      if (!months.length) {
        treeEl.innerHTML = `<div class="ls-empty-mini">실적과 출하가 일치하는 일별 출고현황표가 여기에 정리됩니다.</div>`;
      } else {
        treeEl.innerHTML = months.map(ym => {
          const days = Array.from(monthMap.get(ym).values()).sort((a, b) => b.date.localeCompare(a.date));
          const isExpanded = expandedMonths.has(ym) || Boolean(q) || months.length <= 2;
          return `
            <div class="ls-tree-group">
              <button type="button" class="ls-tree-folder ${isExpanded ? 'is-open' : ''}" data-ls-toggle-month="${escapeHtml(ym)}">
                <span class="ls-tree-caret">${isExpanded ? '▾' : '▸'}</span>
                ${SVG_FOLDER}
                <span class="ls-tree-label"><strong>${escapeHtml(ym)}</strong></span>
                <span class="ls-tree-cnt">${days.length}일</span>
              </button>
              ${isExpanded ? `
                <div class="ls-tree-children">
                  ${days.map(d => {
                    const isActive = selectedFolderTarget && selectedFolderTarget.mode === 'daily' && selectedFolderTarget.date === d.date;
                    const hasWarn = dayUnmatchedSet.has(d.date);
                    return `
                      <button type="button" class="ls-tree-leaf ${isActive ? 'active' : ''}"
                        data-ls-folder-mode="daily"
                        data-ls-date="${escapeHtml(d.date)}">
                        ${SVG_CAL}
                        <span class="ls-leaf-name">${escapeHtml(d.date)} (${getWeekdayKo(d.date).slice(0, 1)})</span>
                        ${hasWarn ? `<span class="ls-leaf-miss-tag" title="해당 일자에 미완료 건이 별도로 있습니다">일부미완료</span>` : ''}
                        <span class="ls-leaf-qty">${formatNum(d.qty)}EA</span>
                      </button>
                    `;
                  }).join('')}
                </div>
              ` : ''}
            </div>
          `;
        }).join('');
      }
    }

    renderFoldersDetail();
  }

  function getSelectedFolderRows() {
    if (!selectedFolderTarget || selectedFolderTarget.mode === 'item-missing') return [];
    const matchedRows = cachedEffectiveShipRows.filter(isRowMatched);
    const t = selectedFolderTarget;
    if (t.mode === 'item-lot') {
      return matchedRows.filter(r => r.code === t.code && (r.lot || '(미지정)') === t.lot)
        .sort((a, b) => a.date.localeCompare(b.date));
    }
    if (t.mode === 'receiver-month') {
      return matchedRows.filter(r => isReceiverItem(r.code, r.name, r.spec) && r.date.slice(0, 7) === t.month)
        .sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code));
    }
    if (t.mode === 'daily') {
      return matchedRows.filter(r => r.date === t.date)
        .sort((a, b) => a.code.localeCompare(b.code) || a.lot.localeCompare(b.lot, undefined, { numeric: true }));
    }
    return [];
  }

  function renderFoldersDetail() {
    const titleEl = document.getElementById('ls-org-title');
    const pillEl = document.getElementById('ls-org-pill');
    const totalEl = document.getElementById('ls-org-total-qty');
    const tfootQtyEl = document.getElementById('ls-org-tfoot-qty');
    const rowCntEl = document.getElementById('ls-org-row-count');
    const tbody = document.getElementById('ls-org-tbody');
    const tfoot = document.getElementById('ls-org-tfoot');
    const reasonBox = document.getElementById('ls-missing-reason-box');
    if (!tbody || !reasonBox) return;

    reasonBox.style.display = 'none';
    reasonBox.innerHTML = '';

    if (!selectedFolderTarget) {
      if (titleEl) titleEl.textContent = '폴더를 선택하세요';
      if (pillEl) pillEl.textContent = '실적·출하 일치 건만 표시';
      if (totalEl) totalEl.textContent = '0';
      tbody.innerHTML = `<tr><td colspan="9" class="ls-empty-cell">좌측 폴더에서 품목(로트), 수신기류(월), 또는 일자를 선택해 주세요.</td></tr>`;
      if (tfoot) tfoot.style.display = 'none';
      return;
    }

    const t = selectedFolderTarget;

    // 빠진 LOT 클릭 시 제외 사유 표시
    if (t.mode === 'item-missing') {
      const rec = cachedCompareMap.get(`${t.code}||${t.lot}`);
      const altName = getItemAltName(t.code, rec?.name || '');
      if (titleEl) titleEl.textContent = `${t.code} · ${altName} · LOT ${t.lot} (폴더 미포함)`;
      if (pillEl) pillEl.textContent = '미완료 / 결번';
      if (totalEl) totalEl.textContent = '0';
      if (tfoot) tfoot.style.display = 'none';

      let reasonTitle = '';
      let reasonDesc = '';
      if (!rec) {
        reasonTitle = `LOT ${t.lot} 데이터가 없습니다 (결번)`;
        reasonDesc = '업로드된 생산실적 및 출하이력 모두에 해당 LOT 번호가 존재하지 않습니다.';
      } else if (rec.status === 'OVER') {
        reasonTitle = `초과출하 때문에 출하완료 폴더에서 제외됨`;
        reasonDesc = `생산실적 ${formatNum(rec.prodQty)}EA / 출하합산 ${formatNum(rec.shipQty)}EA (차이 ${formatNum(rec.diff)}EA). 출하내역 편집에서 LOT를 수정·분할해 주세요.`;
      } else if (rec.status === 'REMAIN') {
        reasonTitle = `잔량이 남아 있어 출하완료 폴더에서 제외됨`;
        reasonDesc = `생산실적 ${formatNum(rec.prodQty)}EA / 출하합산 ${formatNum(rec.shipQty)}EA (잔량 +${formatNum(rec.diff)}EA). 전량 출고되거나 타 LOT 오기입 확인이 필요합니다.`;
      } else if (rec.status === 'NO_PROD') {
        reasonTitle = `생산실적이 없어 출하완료 폴더에서 제외됨`;
        reasonDesc = `출하이력은 ${formatNum(rec.shipQty)}EA 존재하지만 생산실적 파일에 해당 LOT가 없습니다.`;
      } else if (rec.status === 'UNSHIPPED') {
        reasonTitle = `미출하 상태 (출고 0EA)`;
        reasonDesc = `생산실적 ${formatNum(rec.prodQty)}EA는 존재하나 아직 출고된 내역이 없습니다.`;
      }

      reasonBox.style.display = 'flex';
      reasonBox.innerHTML = `
        <div class="ls-missing-reason-text">
          <strong>${escapeHtml(reasonTitle)}</strong>
          <span>${escapeHtml(reasonDesc)}</span>
        </div>
        ${rec ? `<button type="button" class="btn btn-sm btn-primary" id="btn-ls-jump-from-missing" data-code="${escapeHtml(t.code)}" data-lot="${escapeHtml(t.lot)}">출하내역 편집으로 이동</button>` : ''}
      `;

      // 참고용으로 해당 LOT 출하내역이 있으면 아래 표에 같이 보여줌
      const refRows = cachedEffectiveShipRows.filter(r => r.code === t.code && r.lot === t.lot);
      if (refRows.length) {
        tbody.innerHTML = refRows.map(r => `
          <tr class="ls-row-warn">
            <td class="ls-col-center">${escapeHtml(r.date)}</td>
            <td class="ls-col-code">${escapeHtml(r.code)}</td>
            <td>${escapeHtml(r.name)}</td>
            <td class="ls-col-spec">${escapeHtml(r.spec)}</td>
            <td class="ls-col-center"><span class="ls-tx-tag">${escapeHtml(r.txType)}</span></td>
            <td>${escapeHtml(r.client)}</td>
            <td class="ls-col-dest">${escapeHtml(r.dest)}</td>
            <td class="ls-col-num">${formatNum(r.qty)}</td>
            <td class="ls-col-center ls-col-lot" style="color:#dc2626;">${escapeHtml(r.lot)}</td>
          </tr>
        `).join('');
      } else {
        tbody.innerHTML = `<tr><td colspan="9" class="ls-empty-cell">해당 LOT의 출하 내역이 없습니다.</td></tr>`;
      }
      return;
    }

    const rows = getSelectedFolderRows();
    const totalQty = rows.reduce((acc, r) => acc + r.qty, 0);
    if (totalEl) totalEl.textContent = formatNum(totalQty);
    if (tfootQtyEl) tfootQtyEl.textContent = formatNum(totalQty);
    if (rowCntEl) rowCntEl.textContent = formatNum(rows.length);

    if (t.mode === 'item-lot') {
      const altName = getItemAltName(t.code, rows[0]?.name || '');
      if (titleEl) titleEl.textContent = `${t.code} · ${altName} · LOT ${t.lot}`;
      if (pillEl) pillEl.textContent = '품목별 (로트별 완료)';
    } else if (t.mode === 'receiver-month') {
      if (titleEl) titleEl.textContent = `수신기류 · ${t.month}월`;
      if (pillEl) pillEl.textContent = '월별 (수신기류 완료)';
    } else {
      if (titleEl) titleEl.textContent = `${t.date} (${getWeekdayKo(t.date)}) 출고현황표`;
      if (pillEl) pillEl.textContent = '일일 (출고현황표 완료)';
    }

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="9" class="ls-empty-cell">선택한 폴더에 해당하는 출하 완료 내역이 없습니다.</td></tr>`;
      if (tfoot) tfoot.style.display = 'none';
      return;
    }

    tbody.innerHTML = rows.map(r => `
      <tr>
        <td class="ls-col-center">${escapeHtml(r.date)}</td>
        <td class="ls-col-code">${escapeHtml(r.code)}</td>
        <td>${escapeHtml(r.name)}</td>
        <td class="ls-col-spec">${escapeHtml(r.spec)}</td>
        <td class="ls-col-center"><span class="ls-tx-tag">${escapeHtml(r.txType)}</span></td>
        <td>${escapeHtml(r.client)}</td>
        <td class="ls-col-dest">${escapeHtml(r.dest)}</td>
        <td class="ls-col-num">${formatNum(r.qty)}</td>
        <td class="ls-col-center ls-col-lot">${escapeHtml(r.lot)}</td>
      </tr>
    `).join('');
    if (tfoot) tfoot.style.display = '';
  }

  // =========================================================================
  // 전체 뷰 갱신 & 탭 이동
  // =========================================================================
  function populateCompareYearSelect() {
    const sel = document.getElementById('ls-compare-year');
    if (!sel) return;
    const years = new Set();
    cachedCompareRows.forEach(r => { if (r.year) years.add(r.year); });
    const sorted = Array.from(years).sort((a, b) => b.localeCompare(a));
    sel.innerHTML = `<option value="ALL">전체 연도</option>` + sorted.map(y => `<option value="${y}">${y}년</option>`).join('');
    if (compareYear !== 'ALL' && !years.has(compareYear)) compareYear = 'ALL';
    sel.value = compareYear;
  }

  function updateSummaryBar() {
    const el = document.getElementById('ls-data-summary');
    if (el) el.textContent = `출하 ${formatNum(shipRows.length)}건 · 생산실적 ${formatNum(prodRows.length)}건`;

    const mismatchCnt = cachedCompareRows.filter(r => r.status !== 'MATCH').length;
    const badge = document.getElementById('ls-compare-mismatch-badge');
    if (badge) {
      badge.textContent = formatNum(mismatchCnt);
      badge.style.display = mismatchCnt > 0 ? 'inline-flex' : 'none';
    }
    updateSaveButtonState();
  }

  function refreshAllViews() {
    recomputeAllData();
    updateSummaryBar();
    populateCompareYearSelect();
    renderCompareTab();
    populateEditLotDropdown();
    renderEditTab();
    renderFoldersTab();
  }

  function switchSubtab(subtab, skipHistory = false) {
    activeSubtab = subtab;
    if (!skipHistory) {
      try {
        const cur = window.history.state;
        if (!cur || cur.tabId !== 'tab-lot-shipment' || cur.lotSubtab !== subtab) {
          window.history.pushState({ tabId: 'tab-lot-shipment', lotSubtab: subtab }, '', `#tab-lot-shipment/${subtab}`);
        }
      } catch (e) { /* ignore */ }
    }
    document.querySelectorAll('.ls-subtab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.lsSubtab === subtab);
    });
    document.querySelectorAll('.ls-subpane').forEach(pane => {
      pane.classList.toggle('active', pane.id === `ls-pane-${subtab}`);
    });
    const isCompare = subtab === 'compare';
    ['ls-compare-year', 'ls-compare-search', 'btn-ls-export-compare'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = isCompare ? '' : 'none';
    });
    if (subtab === 'compare') renderCompareTab();
    else if (subtab === 'edit') renderEditTab();
    else renderFoldersTab();
  }

  function jumpToEdit(code, lot) {
    editSelectedCode = code || '';
    editFilterLot = lot || '';
    editFilterModel = '';
    const modelIn = document.getElementById('ls-filter-model');
    if (modelIn) modelIn.value = '';
    populateEditLotDropdown();
    switchSubtab('edit');
  }

  // =========================================================================
  // 엑셀(.xlsx) 내려받기 (로트별 / 품목전체[시트=LOT] / 월별 / 일일기간별[시트=날짜])
  // =========================================================================
  async function downloadWorkbook(wb, filename) {
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 500);
  }

  function styleHeaderCell(cell, bgHex = 'E2E8F0') {
    cell.font = { name: '맑은 고딕', size: 10, bold: true, color: { argb: 'FF0F172A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${bgHex}` } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF94A3B8' } }, bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
      left: { style: 'thin', color: { argb: 'FF94A3B8' } }, right: { style: 'thin', color: { argb: 'FF94A3B8' } }
    };
  }

  function styleDataCell(cell, align = 'left', isNum = false) {
    cell.font = { name: '맑은 고딕', size: 9.5, color: { argb: 'FF1E293B' } };
    cell.alignment = { vertical: 'middle', horizontal: align, wrapText: true };
    if (isNum) cell.numFmt = '#,##0';
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } }, bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } }, right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
    };
  }

  function appendLedgerSheet(wb, sheetName, title, rows, metaLabel = '총수량(EA)') {
    const ws = wb.addWorksheet(sheetName);
    ws.columns = [
      { width: 13 }, { width: 15 }, { width: 22 }, { width: 34 },
      { width: 16 }, { width: 24 }, { width: 36 }, { width: 12 }, { width: 12 }
    ];
    ws.mergeCells('A1:I1');
    const tc = ws.getCell('A1');
    tc.value = title;
    tc.font = { name: '맑은 고딕', size: 14, bold: true };
    tc.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.getRow(1).height = 28;

    const totalQty = rows.reduce((acc, r) => acc + r.qty, 0);
    ws.getCell('G2').value = metaLabel;
    ws.getCell('G2').font = { name: '맑은 고딕', size: 10, bold: true };
    ws.getCell('G2').alignment = { horizontal: 'right', vertical: 'middle' };
    ws.getCell('H2').value = totalQty;
    ws.getCell('H2').font = { name: '맑은 고딕', size: 11, bold: true, color: { argb: 'FF0369A1' } };
    ws.getCell('H2').numFmt = '#,##0';
    ws.getCell('H2').alignment = { horizontal: 'right', vertical: 'middle' };

    const headers = ['출고일자\n(수불일)', '품목코드', '품목명', '규격', '수불유형', '납품처명\n(거래처명)', '도착지\n(현장명)', '수량', 'LOT번호'];
    const hr = ws.getRow(4);
    hr.height = 30;
    headers.forEach((h, i) => { const c = hr.getCell(i + 1); c.value = h; styleHeaderCell(c); });

    rows.forEach((r, idx) => {
      const row = ws.getRow(5 + idx);
      row.height = 20;
      const vals = [r.date, r.code, r.name, r.spec, r.txType, r.client, r.dest, r.qty, r.lot];
      const aligns = ['center', 'center', 'left', 'left', 'center', 'left', 'left', 'right', 'center'];
      vals.forEach((v, i) => { const c = row.getCell(i + 1); c.value = v; styleDataCell(c, aligns[i], i === 7); });
    });

    const sr = ws.getRow(5 + rows.length);
    sr.height = 22;
    ws.mergeCells(sr.number, 1, sr.number, 7);
    sr.getCell(1).value = `합계 (${rows.length}건)`;
    styleHeaderCell(sr.getCell(1), 'F1F5F9');
    sr.getCell(1).alignment = { horizontal: 'right', vertical: 'middle' };
    sr.getCell(8).value = totalQty;
    styleHeaderCell(sr.getCell(8), 'F1F5F9');
    sr.getCell(8).alignment = { horizontal: 'right', vertical: 'middle' };
    sr.getCell(8).numFmt = '#,##0';
    styleHeaderCell(sr.getCell(9), 'F1F5F9');
  }

  async function exportCompareExcel() {
    const rows = getFilteredCompareRows();
    if (!rows.length) { alert('내려받을 로트 수량비교 데이터가 없습니다.'); return; }
    if (!root.ExcelJS) { alert('엑셀 생성기(ExcelJS)가 로드되지 않았습니다.'); return; }
    const wb = new root.ExcelJS.Workbook();
    const ws = wb.addWorksheet('로트수량비교');
    ws.columns = [
      { width: 12 }, { width: 15 }, { width: 22 }, { width: 34 }, { width: 12 },
      { width: 13 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 10 }
    ];
    ws.mergeCells('A1:J1');
    const tc = ws.getCell('A1');
    tc.value = 'LOT 생산실적 vs 출하 수량비교';
    tc.font = { name: '맑은 고딕', size: 14, bold: true };
    tc.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.getRow(1).height = 26;

    const headers = ['상태', '품목코드', '품목명', '규격', 'LOT번호', '실적일', 'LOT 실적수량', 'DATA 출하합산', '차이(출하-실적)', '출하건수'];
    const hr = ws.getRow(3);
    hr.height = 26;
    headers.forEach((h, i) => { const c = hr.getCell(i + 1); c.value = h; styleHeaderCell(c); });

    rows.forEach((r, idx) => {
      const row = ws.getRow(4 + idx);
      row.height = 20;
      const meta = STATUS_META[r.status] || STATUS_META.MATCH;
      const vals = [meta.label, r.code, r.name, r.spec, r.lot, r.prodDate || '-', r.hasProd ? r.prodQty : 0, r.shipQty, r.diff, r.shipCount];
      const aligns = ['center', 'center', 'left', 'left', 'center', 'center', 'right', 'right', 'right', 'right'];
      vals.forEach((v, i) => { const c = row.getCell(i + 1); c.value = v; styleDataCell(c, aligns[i], i >= 6); });
    });
    await downloadWorkbook(wb, `로트수량비교_${getTodayStr()}.xlsx`);
    deps.showToast('로트 수량비교 엑셀이 내려받아졌습니다.');
  }

  async function exportEditExcel() {
    const rows = getFilteredEditRows();
    if (!rows.length) { alert('내려받을 출하내역 데이터가 없습니다.'); return; }
    if (!root.ExcelJS) { alert('엑셀 생성기(ExcelJS)가 로드되지 않았습니다.'); return; }
    const wb = new root.ExcelJS.Workbook();
    const label = [editFilterModel || editSelectedCode || '전체', editFilterLot || '전체LOT'].join('_').replace(/[\\/:*?"<>|]/g, '_');
    appendLedgerSheet(wb, '출하관리대장', `출하관리대장 (${label})`, rows, 'LOT 총수량(EA)');
    await downloadWorkbook(wb, `출하내역_${label}_${getTodayStr()}.xlsx`);
    deps.showToast('출하내역 엑셀이 내려받아졌습니다.');
  }

  // 3-1) 선택 LOT 1개 내려받기
  async function exportSingleLotExcel() {
    if (!selectedFolderTarget || selectedFolderTarget.mode !== 'item-lot') {
      alert('좌측 품목별 폴더에서 완료된 LOT를 하나 선택해 주세요.');
      return;
    }
    const rows = getSelectedFolderRows();
    if (!rows.length) { alert('해당 LOT에 내역이 없습니다.'); return; }
    const wb = new root.ExcelJS.Workbook();
    const used = new Set();
    const sName = sanitizeSheetName(selectedFolderTarget.lot, used);
    appendLedgerSheet(wb, sName, `${selectedFolderTarget.code} · LOT ${selectedFolderTarget.lot} 출하관리대장`, rows, 'LOT 총수량(EA)');
    await downloadWorkbook(wb, `${selectedFolderTarget.code}_LOT_${selectedFolderTarget.lot.replace(/[\\/:*?"<>|]/g, '_')}.xlsx`);
    deps.showToast('선택 LOT 엑셀이 내려받아졌습니다.');
  }

  // 3-2) 품목 전체 내려받기 (시트명 = 로트번호)
  async function exportItemAllLotsExcel() {
    const code = selectedFolderTarget?.code;
    if (!code) { alert('좌측에서 품목 또는 LOT를 먼저 선택해 주세요.'); return; }
    const matchedRows = cachedEffectiveShipRows.filter(r => isRowMatched(r) && r.code === code);
    if (!matchedRows.length) { alert('해당 품목의 출하완료된 LOT가 없습니다.'); return; }

    const lotMap = new Map();
    matchedRows.forEach(r => {
      const k = r.lot || '(미지정)';
      if (!lotMap.has(k)) lotMap.set(k, []);
      lotMap.get(k).push(r);
    });
    const sortedLots = Array.from(lotMap.keys()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    const wb = new root.ExcelJS.Workbook();
    const used = new Set();
    sortedLots.forEach(lot => {
      const rows = lotMap.get(lot).sort((a, b) => a.date.localeCompare(b.date));
      const sName = sanitizeSheetName(lot, used);
      appendLedgerSheet(wb, sName, `${code} · LOT ${lot} 출하관리대장`, rows, 'LOT 총수량(EA)');
    });
    const itemName = (matchedRows[0]?.name || '').replace(/[\\/:*?"<>|]/g, '_');
    await downloadWorkbook(wb, `${code}_${itemName}_전체LOT(${sortedLots.length}개).xlsx`);
    deps.showToast(`${code} 품목 전체(${sortedLots.length}개 LOT 시트) 엑셀이 내려받아졌습니다.`);
  }

  // 3-3) 수신기류 선택 월 1개 내려받기
  async function exportSingleMonthReceiverExcel() {
    if (!selectedFolderTarget || selectedFolderTarget.mode !== 'receiver-month') {
      alert('좌측 월별(수신기) 폴더에서 월을 선택해 주세요.');
      return;
    }
    const rows = getSelectedFolderRows();
    if (!rows.length) { alert('선택한 월에 완료된 수신기류 내역이 없습니다.'); return; }
    const wb = new root.ExcelJS.Workbook();
    const used = new Set();
    const sName = sanitizeSheetName(selectedFolderTarget.month, used);
    appendLedgerSheet(wb, sName, `수신기류 출하관리대장 (${selectedFolderTarget.month}월)`, rows, '월 총수량(EA)');
    await downloadWorkbook(wb, `수신기류_출하내역_${selectedFolderTarget.month}.xlsx`);
    deps.showToast('선택 월 수신기류 엑셀이 내려받아졌습니다.');
  }

  // 3-4) 수신기류 월 범위 내려받기 (시트명 = YYYY-MM)
  async function exportRangeMonthReceiverExcel() {
    const startM = document.getElementById('ls-exp-month-start')?.value || '';
    const endM = document.getElementById('ls-exp-month-end')?.value || '';
    const rows = cachedEffectiveShipRows.filter(r => {
      if (!isRowMatched(r) || !isReceiverItem(r.code, r.name, r.spec)) return false;
      const ym = r.date.slice(0, 7);
      if (startM && ym < startM) return false;
      if (endM && ym > endM) return false;
      return true;
    });
    if (!rows.length) { alert('지정한 기간에 해당하는 출하완료 수신기류 내역이 없습니다.'); return; }

    const mMap = new Map();
    rows.forEach(r => {
      const ym = r.date.slice(0, 7);
      if (!mMap.has(ym)) mMap.set(ym, []);
      mMap.get(ym).push(r);
    });
    const sortedMonths = Array.from(mMap.keys()).sort();

    const wb = new root.ExcelJS.Workbook();
    const used = new Set();
    sortedMonths.forEach(ym => {
      const list = mMap.get(ym).sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code));
      appendLedgerSheet(wb, sanitizeSheetName(ym, used), `수신기류 출하관리대장 (${ym}월)`, list, '월 총수량(EA)');
    });
    await downloadWorkbook(wb, `수신기류_월별출하_${startM || '전체'}_${endM || '전체'}.xlsx`);
    deps.showToast(`수신기류 ${sortedMonths.length}개월 시트 엑셀이 내려받아졌습니다.`);
  }

  // 3-5) 일일 선택 일자 1개 내려받기
  async function exportSingleDayExcel() {
    if (!selectedFolderTarget || selectedFolderTarget.mode !== 'daily') {
      alert('좌측 일일(출고표) 폴더에서 날짜를 선택해 주세요.');
      return;
    }
    const rows = getSelectedFolderRows();
    if (!rows.length) { alert('선택한 일자에 완료된 출고 내역이 없습니다.'); return; }
    const wb = new root.ExcelJS.Workbook();
    const used = new Set();
    const ds = selectedFolderTarget.date;
    appendLedgerSheet(wb, sanitizeSheetName(ds, used), `출고현황표 (${ds} ${getWeekdayKo(ds)})`, rows, '일일 총수량(EA)');
    await downloadWorkbook(wb, `출고현황표_${ds}.xlsx`);
    deps.showToast('선택 일자 출고현황표 엑셀이 내려받아졌습니다.');
  }

  // 3-6) 일일 기간별 내려받기 (시트명 = 날짜)
  async function exportRangeDayExcel() {
    const startD = document.getElementById('ls-exp-day-start')?.value || '';
    const endD = document.getElementById('ls-exp-day-end')?.value || '';
    const rows = cachedEffectiveShipRows.filter(r => {
      if (!isRowMatched(r)) return false;
      if (startD && r.date < startD) return false;
      if (endD && r.date > endD) return false;
      return true;
    });
    if (!rows.length) { alert('지정한 기간에 해당하는 출하완료 일일 내역이 없습니다.'); return; }

    const dMap = new Map();
    rows.forEach(r => {
      if (!dMap.has(r.date)) dMap.set(r.date, []);
      dMap.get(r.date).push(r);
    });
    const sortedDays = Array.from(dMap.keys()).sort();

    const wb = new root.ExcelJS.Workbook();
    const used = new Set();
    sortedDays.forEach(ds => {
      const list = dMap.get(ds).sort((a, b) => a.code.localeCompare(b.code) || a.lot.localeCompare(b.lot, undefined, { numeric: true }));
      appendLedgerSheet(wb, sanitizeSheetName(ds, used), `출고현황표 (${ds} ${getWeekdayKo(ds)})`, list, '일일 총수량(EA)');
    });
    await downloadWorkbook(wb, `일일출고현황표_${startD || '전체'}_${endD || '전체'}.xlsx`);
    deps.showToast(`일일 출고현황표 ${sortedDays.length}일 시트 엑셀이 내려받아졌습니다.`);
  }

  // =========================================================================
  // 이벤트 바인딩
  // =========================================================================
  function bindEvents() {
    document.querySelectorAll('.ls-subtab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchSubtab(btn.dataset.lsSubtab));
    });

    // 출하이력 업로드
    const btnUpShip = document.getElementById('btn-ls-upload-shipment');
    const fileShip = document.getElementById('ls-file-shipment');
    if (btnUpShip && fileShip) {
      btnUpShip.addEventListener('click', () => {
        if (deps.isGuestReadOnly(true)) return;
        fileShip.value = '';
        fileShip.click();
      });
      fileShip.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const parsed = await root.XLSXEngine.parseSpreadsheetFile(file);
          const { rows, excludedCount } = parseShipmentGrid(parsed.data);
          const res = mergeById(shipRows, rows);
          shipRows = res.merged;
          isDirty = true;
          refreshAllViews();
          await saveToDb(true);
          deps.showToast(`출하이력 병합: 신규 ${formatNum(res.added)}건, 갱신 ${formatNum(res.updated)}건 (제외 ${formatNum(excludedCount)}건)`);
        } catch (err) {
          alert('출하이력 파일 처리 실패: ' + (err.message || err));
        }
      });
    }

    // LOT생산실적 업로드
    const btnUpProd = document.getElementById('btn-ls-upload-prod');
    const fileProd = document.getElementById('ls-file-prod');
    if (btnUpProd && fileProd) {
      btnUpProd.addEventListener('click', () => {
        if (deps.isGuestReadOnly(true)) return;
        fileProd.value = '';
        fileProd.click();
      });
      fileProd.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const parsed = await root.XLSXEngine.parseSpreadsheetFile(file);
          const { rows, skippedNonP } = parseProdGrid(parsed.data);
          const res = mergeById(prodRows, rows);
          prodRows = res.merged;
          isDirty = true;
          refreshAllViews();
          await saveToDb(true);
          deps.showToast(`LOT생산실적 병합: 신규 ${formatNum(res.added)}건, 갱신 ${formatNum(res.updated)}건 (비제품 제외 ${formatNum(skippedNonP)}건)`);
        } catch (err) {
          alert('LOT생산실적 파일 처리 실패: ' + (err.message || err));
        }
      });
    }

    document.getElementById('btn-ls-save-db')?.addEventListener('click', () => saveToDb(false));

    // 1) 로트 수량비교 이벤트
    document.getElementById('ls-kpi-bar')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.ls-kpi-card[data-ls-status]');
      if (!btn) return;
      compareStatus = btn.dataset.lsStatus;
      comparePage = 1;
      document.querySelectorAll('#ls-kpi-bar .ls-kpi-card').forEach(b => b.classList.toggle('active', b === btn));
      renderCompareTab();
    });
    document.getElementById('ls-compare-year')?.addEventListener('change', (e) => { compareYear = e.target.value; comparePage = 1; renderCompareTab(); });
    document.getElementById('ls-compare-search')?.addEventListener('input', (e) => { compareSearch = e.target.value; comparePage = 1; renderCompareTab(); });
    document.getElementById('ls-compare-row-limit')?.addEventListener('change', (e) => {
      const v = e.target.value;
      comparePageSize = v === 'ALL' ? 0 : (parseInt(v, 10) || 50);
      comparePage = 1;
      renderCompareTab();
    });
    document.getElementById('ls-compare-page-btns')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-page]');
      if (!btn || btn.disabled) return;
      comparePage = Math.max(1, parseInt(btn.dataset.page, 10) || 1);
      renderCompareTab();
    });
    document.getElementById('ls-compare-tbody')?.addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-ls-jump-code]');
      if (!tr) return;
      jumpToEdit(tr.dataset.lsJumpCode || '', tr.dataset.lsJumpLot || '');
    });

    // 2) 출하내역 편집 이벤트 (상단 툴바 + 인라인 편집)
    document.getElementById('ls-edit-item-select')?.addEventListener('change', (e) => {
      editSelectedCode = e.target.value || '';
      editFilterLot = '';
      editFilterModel = '';
      const modelIn = document.getElementById('ls-filter-model');
      if (modelIn) modelIn.value = '';
      populateEditLotDropdown();
      renderEditTab();
    });

    const lotSelect = document.getElementById('ls-filter-lot-select');
    lotSelect?.addEventListener('change', (e) => {
      editFilterLot = e.target.value;
      renderEditTab();
    });

    const stepLotOption = (delta) => {
      if (!lotSelect) return;
      const opts = Array.from(lotSelect.options).map(o => o.value).filter(Boolean);
      if (!opts.length) return;
      const idx = opts.indexOf(editFilterLot);
      let nextIdx = idx < 0 ? 0 : idx + delta;
      if (nextIdx < 0) nextIdx = 0;
      if (nextIdx >= opts.length) nextIdx = opts.length - 1;
      editFilterLot = opts[nextIdx];
      lotSelect.value = editFilterLot;
      renderEditTab();
    };
    document.getElementById('btn-ls-lot-prev')?.addEventListener('click', () => stepLotOption(-1));
    document.getElementById('btn-ls-lot-next')?.addEventListener('click', () => stepLotOption(1));

    document.getElementById('ls-filter-model')?.addEventListener('input', (e) => { editFilterModel = e.target.value; renderEditTab(); });
    document.getElementById('ls-filter-month')?.addEventListener('change', (e) => { editFilterMonth = e.target.value; renderEditTab(); });
    document.getElementById('btn-ls-restore-item')?.addEventListener('click', restoreItemOverrides);

    // 전체 선택 체크박스
    document.getElementById('chk-ls-edit-all')?.addEventListener('change', (e) => {
      const checked = e.target.checked;
      document.querySelectorAll('#ls-edit-tbody .chk-ls-edit-row').forEach(cb => { cb.checked = checked; });
    });

    // 상단 [삭제] 버튼 -> 체크된 행 일괄 제외(삭제)
    document.getElementById('btn-ls-delete-selected')?.addEventListener('click', () => {
      const checkedCbs = Array.from(document.querySelectorAll('#ls-edit-tbody .chk-ls-edit-row:checked'));
      if (!checkedCbs.length) {
        alert('삭제할 행의 체크박스를 선택해 주세요.');
        return;
      }
      if (!confirm(`선택한 ${checkedCbs.length}개 출하 행을 삭제(제외)하시겠습니까?`)) return;

      const bySource = new Map();
      checkedCbs.forEach(cb => {
        const tr = cb.closest('tr[data-source-id]');
        if (!tr) return;
        const sid = tr.dataset.sourceId;
        const sidx = parseInt(tr.dataset.splitIdx, 10);
        if (!bySource.has(sid)) bySource.set(sid, []);
        bySource.get(sid).push(sidx);
      });

      bySource.forEach((indices, sid) => {
        const orig = shipRows.find(r => r.id === sid);
        if (!orig) return;
        const current = Array.isArray(lotOverrides[sid])
          ? lotOverrides[sid].map(s => ({ ...s }))
          : [{ lot: orig.lot, qty: orig.qty }];
        indices.sort((a, b) => b - a).forEach(idx => {
          if (current[idx]) current.splice(idx, 1);
        });
        lotOverrides[sid] = current;
      });

      isDirty = true;
      saveToLocalCache();
      refreshAllViews();
      deps.showToast(`${checkedCbs.length}개 출하 행을 삭제했습니다. [원본 복원]으로 되돌릴 수 있습니다.`);
    });

    document.getElementById('btn-ls-reset-filter')?.addEventListener('click', () => {
      editSelectedCode = ''; editFilterLot = ''; editFilterModel = ''; editFilterMonth = '';
      const itemSel = document.getElementById('ls-edit-item-select'); if (itemSel) itemSel.value = '';
      const modelIn = document.getElementById('ls-filter-model'); if (modelIn) modelIn.value = '';
      const mEl = document.getElementById('ls-filter-month'); if (mEl) mEl.value = '';
      populateEditLotDropdown();
      renderEditTab();
    });

    // 출하내역 편집 테이블 인라인 수량 조절 / LOT 변경 / 분할 / 삭제 / 원복
    const editTbody = document.getElementById('ls-edit-tbody');
    editTbody?.addEventListener('change', (e) => {
      const tr = e.target.closest('tr[data-source-id]');
      if (!tr) return;
      const sourceId = tr.dataset.sourceId;
      const splitIdx = parseInt(tr.dataset.splitIdx, 10);

      const qtyInput = e.target.closest('.ls-inline-qty-input');
      if (qtyInput) {
        updateSegmentQty(sourceId, splitIdx, qtyInput.value);
        return;
      }

      const sel = e.target.closest('.ls-inline-lot-select');
      if (sel) {
        let nextLot = sel.value;
        if (nextLot === '__CUSTOM__') {
          nextLot = prompt('변경할 LOT 번호를 입력하세요 (예: 26-018):', '');
          if (nextLot == null || !nextLot.trim()) { renderEditTab(); return; }
        }
        updateSegmentLot(sourceId, splitIdx, nextLot);
      }
    });
    editTbody?.addEventListener('focusin', (e) => {
      const qtyInput = e.target.closest('.ls-inline-qty-input');
      if (qtyInput) {
        qtyInput.select();
      }
    });
    editTbody?.addEventListener('mouseup', (e) => {
      const qtyInput = e.target.closest('.ls-inline-qty-input');
      if (qtyInput && document.activeElement === qtyInput) {
        e.preventDefault();
        qtyInput.select();
      }
    });
    editTbody?.addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-source-id]');
      if (!tr) return;
      const sourceId = tr.dataset.sourceId;
      const splitIdx = parseInt(tr.dataset.splitIdx, 10);
      if (e.target.closest('.ls-btn-delete')) {
        deleteSegment(sourceId, splitIdx);
      } else if (e.target.closest('.ls-btn-revert')) {
        revertOverride(sourceId);
      }
    });

    // 3) 출하완료 폴더 이벤트
    document.querySelectorAll('.ls-folder-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        folderMode = btn.dataset.lsFmode;
        selectedFolderTarget = null;
        document.querySelectorAll('.ls-folder-mode-btn').forEach(b => b.classList.toggle('active', b === btn));
        renderFoldersTab();
      });
    });
    document.getElementById('ls-folder-search')?.addEventListener('input', (e) => { folderSearch = e.target.value; renderFoldersTab(); });

    document.getElementById('ls-folder-tree')?.addEventListener('click', (e) => {
      const tItem = e.target.closest('[data-ls-toggle-item]');
      if (tItem) {
        const code = tItem.dataset.lsToggleItem;
        if (expandedItemCodes.has(code)) expandedItemCodes.delete(code); else expandedItemCodes.add(code);
        renderFoldersTab(); return;
      }
      const tYear = e.target.closest('[data-ls-toggle-year]');
      if (tYear) {
        const yr = tYear.dataset.lsToggleYear;
        if (expandedYears.has(yr)) expandedYears.delete(yr); else expandedYears.add(yr);
        renderFoldersTab(); return;
      }
      const tMonth = e.target.closest('[data-ls-toggle-month]');
      if (tMonth) {
        const ym = tMonth.dataset.lsToggleMonth;
        if (expandedMonths.has(ym)) expandedMonths.delete(ym); else expandedMonths.add(ym);
        renderFoldersTab(); return;
      }
      const leaf = e.target.closest('.ls-tree-leaf');
      if (leaf) {
        const mode = leaf.dataset.lsFolderMode;
        if (mode === 'item-lot' || mode === 'item-missing') {
          selectedFolderTarget = { mode, code: leaf.dataset.lsCode, lot: leaf.dataset.lsLot };
        } else if (mode === 'receiver-month') {
          selectedFolderTarget = { mode, month: leaf.dataset.lsMonth };
        } else if (mode === 'daily') {
          selectedFolderTarget = { mode, date: leaf.dataset.lsDate };
        }
        renderFoldersTab();
      }
    });

    document.getElementById('ls-unmatched-head')?.addEventListener('click', () => {
      unmatchedDrawerOpen = !unmatchedDrawerOpen;
      renderFoldersTab();
    });
    document.getElementById('ls-unmatched-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ls-jump-code]');
      if (!btn) return;
      jumpToEdit(btn.dataset.lsJumpCode || '', btn.dataset.lsJumpLot || '');
    });
    document.getElementById('ls-missing-reason-box')?.addEventListener('click', (e) => {
      const btn = e.target.closest('#btn-ls-jump-from-missing');
      if (!btn) return;
      jumpToEdit(btn.dataset.code || '', btn.dataset.lot || '');
    });

    // 엑셀 내려받기 버튼들
    document.getElementById('btn-ls-export-compare')?.addEventListener('click', exportCompareExcel);
    document.getElementById('btn-ls-export-edit')?.addEventListener('click', exportEditExcel);
    document.getElementById('btn-ls-exp-single-lot')?.addEventListener('click', exportSingleLotExcel);
    document.getElementById('btn-ls-exp-item-all')?.addEventListener('click', exportItemAllLotsExcel);
    document.getElementById('btn-ls-exp-single-month')?.addEventListener('click', exportSingleMonthReceiverExcel);
    document.getElementById('btn-ls-exp-month-range')?.addEventListener('click', exportRangeMonthReceiverExcel);
    document.getElementById('btn-ls-exp-single-day')?.addEventListener('click', exportSingleDayExcel);
    document.getElementById('btn-ls-exp-day-range')?.addEventListener('click', exportRangeDayExcel);
  }

  // =========================================================================
  // 공개 API
  // =========================================================================
  function init(injectedDeps) {
    if (injectedDeps) deps = { ...deps, ...injectedDeps };
    if (isInitialized) return;
    isInitialized = true;
    loadFromLocalCache();
    bindEvents();
    refreshAllViews();
  }

  async function onActivate() {
    if (!isDbLoaded) await loadFromDb(false);
    refreshAllViews();
  }

  root.LotShipmentModule = {
    init,
    onActivate,
    loadFromDb,
    saveToDb,
    refreshAllViews,
    resetAllData,
    getStats,
    switchSubtab,
    getProdRows: () => prodRows.slice(),
    isDbLoaded: () => isDbLoaded
  };
})(typeof window !== 'undefined' ? window : this);
