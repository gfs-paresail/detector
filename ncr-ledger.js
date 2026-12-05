/**
 * 문서관리 - 부적합관리대장 모듈
 * - 부적합대장(통합) 연도/월/공정/완료/검색 관리
 * - 생산실적 불량수량 자동 연동
 * - 수신기 품목별 PBA BOM 설정 및 빠른 선택
 * - KPI · 원인분석 대시보드
 * - 원본 엑셀(.xlsx) 서식 유지 월별 시트(1월~12월) 내보내기
 */
(function (root) {
  'use strict';

  const LS_KEYS = {
    ROWS: 'pms_ncr_ledger_rows_v1',
    BOMS: 'pms_ncr_pba_boms_v1',
    TPL_B64: 'pms_ncr_xlsx_tpl_b64_v1',
    TPL_NAME: 'pms_ncr_xlsx_tpl_name_v1',
    DEFECT_NAMES: 'pms_ncr_defect_names_v1'
  };

  const DEFAULT_DEFECT_NAMES = [
    '동작이상',
    '전원이상',
    '통신이상',
    '부품파손',
    '부품소손',
    '부품이탈',
    '부품역삽',
    '부품오삽',
    '외관불량',
    '내력이상'
  ];

  const DEFAULT_PBA_BOMS = [
    {
      id: 'bom_gt1',
      code: 'PGGLB-1163',
      name: 'R형 수신기 - GT1 (공용)',
      matchKeywords: ['GT1', 'PGGL'],
      pbas: [
        { pbaCode: '900-A004A', pbaSpec: 'Main, G1GL-Main Assy, V1.00, 외주' },
        { pbaCode: '900-B007A', pbaSpec: 'Power, G1GL-POWER Assy, V1.00, 외주' },
        { pbaCode: '900-C006A', pbaSpec: 'G1GL-DLD Assy' },
        { pbaCode: '900-C007A', pbaSpec: 'Interface, G1GL-NIM Assy, V1.00, SMT, 외주' },
        { pbaCode: '900-C008A', pbaSpec: 'G1GL-ROUT Assy' },
        { pbaCode: '900-C009A', pbaSpec: 'G1GL-PUMP Assy' },
        { pbaCode: '900-E001A', pbaSpec: 'Front, G1GL-BUZSW Assy, V1.00, SMT, 외주' },
        { pbaCode: '900-Z004P', pbaSpec: 'ETC, G1GLE-BASE Assy, V1.00, DIP' }
      ]
    },
    {
      id: 'bom_f3p',
      code: 'PFPCE-3400',
      name: 'P형 수신기 - F3P (공용)',
      matchKeywords: ['F3P', 'PFPC'],
      pbas: [
        { pbaCode: '901-A007A', pbaSpec: 'Main, F3PCE_MAIN Assy, 외주' },
        { pbaCode: '900-B007A', pbaSpec: 'Power, G1GL-POWER Assy, V1.00, 외주' },
        { pbaCode: '901-D002A', pbaSpec: 'F3PCE_PUMP_CONTROL Assy' },
        { pbaCode: '901-F019A', pbaSpec: 'F3PCE_IO Assy' },
        { pbaCode: '901-F020A', pbaSpec: 'F3PCE_PUMP Assy' }
      ]
    },
    {
      id: 'bom_t4g',
      code: 'PTGXX-4400',
      name: '중계반 - T4G',
      matchKeywords: ['T4G', 'PTGX'],
      pbas: [
        { pbaCode: '902-A007A', pbaSpec: 'Main, T4G-40-Main ASSY, V1.00, 외주' },
        { pbaCode: '902-E006A', pbaSpec: 'FRONT, T4G ASSY' },
        { pbaCode: '902-F008P', pbaSpec: 'TERMINAL ASSY' }
      ]
    },
    {
      id: 'bom_yaw',
      code: 'PYAWX-1000',
      name: '비상경보장치 (무선)',
      matchKeywords: ['PYAWX', '비상경보'],
      pbas: [
        { pbaCode: '915-A001A', pbaSpec: 'Main, 비상경보장치(Y1AW)Assy, -V1.0, 외주' },
        { pbaCode: '915-A002P', pbaSpec: 'FRONT, Y1AW' }
      ]
    }
  ];

  let ncrState = {
    rows: [],
    boms: [],
    defectNames: [...DEFAULT_DEFECT_NAMES],
    subtab: 'ledger',
    yearFilter: String(new Date().getFullYear()),
    monthFilter: 'ALL',
    procFilter: 'ALL',
    searchQuery: '',
    colFilters: {},
    colSort: { key: null, dir: null },
    pageSize: 50,
    currentPage: 1,
    bomSearch: '',
    selectedIds: new Set(),
    initialized: false
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function safeInt(v) {
    const n = parseInt(String(v ?? '').replace(/[^0-9-]/g, ''), 10);
    return Number.isFinite(n) ? n : 0;
  }

  function formatDefectRate(defectQty, inputQty) {
    if (inputQty <= 0 || defectQty <= 0) return '0.00%';
    return ((defectQty / inputQty) * 100).toFixed(2) + '%';
  }

  function normalizeDateYMD(raw) {
    const s = String(raw || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const m = s.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
    if (m) {
      return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    }
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function mapGroupToProcessType(groupName, code, name) {
    const g = String(groupName || '').trim();
    const text = `${g} ${code || ''} ${name || ''}`;
    if (g.includes('감지') || /^PD/i.test(code || '')) return '감지기';
    if (g.includes('유도') || /^PL/i.test(code || '')) return '유도등';
    if (text.includes('중계반') || text.includes('전원')) return '전원/중계반';
    if (text.includes('비상경보')) return '수신기(기타)';
    if (g.includes('수신') || /^P[GF]/i.test(code || '')) return '수신기';
    return '감지기';
  }

  function findMasterItemByCode(code) {
    const c = String(code || '').trim();
    if (!c) return null;
    const list = getMasterItems();
    const exact = list.find(it => String(it.code || '').trim() === c);
    if (exact) return exact;
    const upper = c.toUpperCase();
    return list.find(it => String(it.code || '').trim().toUpperCase() === upper) || null;
  }

  function resolveItemGroupByCode(code, fallbackGroup = '', fallbackName = '') {
    const mItem = findMasterItemByCode(code);
    const grp = String(mItem?.group || '').trim();
    if (grp) return grp;
    const fb = String(fallbackGroup || '').trim();
    if (fb) return fb;
    const mapped = mapGroupToProcessType('', code, fallbackName || mItem?.name || '');
    if (mapped === '감지기') return '감지기반';
    if (mapped === '유도등') return '유도등반';
    if (mapped === '수신기' || mapped === '수신기(기타)') return '수신기반';
    return mapped;
  }

  function syncRowItemGroupsFromMaster() {
    if (!Array.isArray(ncrState.rows) || ncrState.rows.length === 0) return;
    ncrState.rows.forEach(r => {
      if (!r || r.manualItemGroup) return;
      const mItem = findMasterItemByCode(r.code);
      const grp = String(mItem?.group || '').trim();
      if (grp) r.processType = grp;
    });
  }

  function getItemGroupChoices() {
    const seen = new Set();
    const list = [];
    const add = (val) => {
      const s = String(val || '').trim();
      if (!s || seen.has(s)) return;
      seen.add(s);
      list.push(s);
    };
    getMasterItems().forEach(it => add(it?.group));
    ncrState.rows.forEach(r => add(r?.processType));
    if (list.length === 0) {
      ['감지기반', '유도등반', '수신기반', '기타'].forEach(add);
    }
    const GROUP_ORDER = { '감지기반': 1, '유도등반': 2, '수신기반': 3, '기타': 90, '-': 99 };
    list.sort((a, b) => ((GROUP_ORDER[a] || 50) - (GROUP_ORDER[b] || 50)) || a.localeCompare(b, 'ko'));
    return list;
  }

  function syncProcFilterOptions() {
    const sel = document.getElementById('ncr-proc-filter');
    if (!sel) return;
    const choices = getItemGroupChoices();
    sel.innerHTML = `<option value="ALL">전체 작업반</option>` +
      choices.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
    if (ncrState.procFilter !== 'ALL' && !choices.includes(ncrState.procFilter)) {
      ncrState.procFilter = 'ALL';
    }
    sel.value = ncrState.procFilter;
  }

  function syncModalProcOptions(selectedVal = '') {
    const sel = document.getElementById('ncr-f-proc');
    if (!sel) return;
    const choices = getItemGroupChoices();
    const cur = String(selectedVal || '').trim();
    if (cur && !choices.includes(cur)) choices.push(cur);
    sel.innerHTML = choices.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
    sel.value = cur || choices[0] || '';
  }

  function loadLocal() {
    try {
      const rawRows = localStorage.getItem(LS_KEYS.ROWS);
      ncrState.rows = rawRows ? JSON.parse(rawRows) : [];
      if (!Array.isArray(ncrState.rows)) ncrState.rows = [];
    } catch (e) {
      ncrState.rows = [];
    }
    try {
      const rawBoms = localStorage.getItem(LS_KEYS.BOMS);
      const parsed = rawBoms ? JSON.parse(rawBoms) : null;
      ncrState.boms = Array.isArray(parsed) && parsed.length > 0
        ? parsed
        : JSON.parse(JSON.stringify(DEFAULT_PBA_BOMS));
    } catch (e) {
      ncrState.boms = JSON.parse(JSON.stringify(DEFAULT_PBA_BOMS));
    }
    try {
      const rawDefects = localStorage.getItem(LS_KEYS.DEFECT_NAMES);
      const parsedDef = rawDefects ? JSON.parse(rawDefects) : [];
      const merged = [...DEFAULT_DEFECT_NAMES];
      if (Array.isArray(parsedDef)) {
        parsedDef.forEach(d => {
          const s = String(d || '').trim();
          if (s && !merged.includes(s)) merged.push(s);
        });
      }
      ncrState.defectNames = merged;
    } catch (e) {
      ncrState.defectNames = [...DEFAULT_DEFECT_NAMES];
    }
  }

  function saveLocal() {
    try {
      localStorage.setItem(LS_KEYS.ROWS, JSON.stringify(ncrState.rows));
      localStorage.setItem(LS_KEYS.BOMS, JSON.stringify(ncrState.boms));
      localStorage.setItem(LS_KEYS.DEFECT_NAMES, JSON.stringify(ncrState.defectNames));
    } catch (e) { /* ignore */ }
  }

  function getAllDefectNames() {
    const set = new Set(ncrState.defectNames || DEFAULT_DEFECT_NAMES);
    ncrState.rows.forEach(r => {
      const d = String(r.defectName || '').trim();
      if (d) set.add(d);
    });
    return Array.from(set);
  }

  function addCustomDefectName(name) {
    const clean = String(name || '').trim();
    if (!clean) return '';
    if (!ncrState.defectNames.includes(clean)) {
      ncrState.defectNames.push(clean);
      saveLocal();
    }
    return clean;
  }

  function getBomPbaOptionsForRow(code, name) {
    const matchedBom = findBomForProduct(code, name);
    const seen = new Set();
    const list = [];
    const pushBom = (bom, isMatched) => {
      if (!bom || !Array.isArray(bom.pbas)) return;
      bom.pbas.forEach(p => {
        const pc = String(p.pbaCode || '').trim();
        if (!pc || seen.has(pc)) return;
        seen.add(pc);
        list.push({
          pbaCode: pc,
          pbaSpec: String(p.pbaSpec || '').trim(),
          bomName: String(bom.name || bom.code || '').trim(),
          isMatched
        });
      });
    };
    if (matchedBom) pushBom(matchedBom, true);
    ncrState.boms.forEach(b => {
      if (b !== matchedBom) pushBom(b, false);
    });
    return list;
  }

  function findPbaSpecInBoms(pbaCode, code = '', name = '') {
    const target = String(pbaCode || '').trim();
    if (!target) return '';
    const matchedBom = findBomForProduct(code, name);
    if (matchedBom && Array.isArray(matchedBom.pbas)) {
      const hit = matchedBom.pbas.find(p => String(p.pbaCode || '').trim() === target);
      if (hit) return String(hit.pbaSpec || '').trim();
    }
    for (const bom of ncrState.boms) {
      const hit = (bom.pbas || []).find(p => String(p.pbaCode || '').trim() === target);
      if (hit) return String(hit.pbaSpec || '').trim();
    }
    return '';
  }

  async function saveToDb(silent = false) {
    saveLocal();
    if (!root.isFirestoreActive || !root.db) {
      if (!silent && typeof root.showToast === 'function') {
        root.showToast('로컬에 저장되었습니다.');
      }
      return;
    }
    try {
      await root.db.collection('pms_metadata').doc('ncr_ledger').set({
        rows: ncrState.rows,
        boms: ncrState.boms,
        updatedAt: Date.now()
      });
      if (!silent && typeof root.showToast === 'function') {
        root.showToast('부적합관리대장이 DB에 저장되었습니다.');
      }
    } catch (err) {
      console.error('부적합관리대장 DB 저장 실패:', err);
      if (!silent && typeof root.showToast === 'function') {
        root.showToast('DB 저장에 실패했습니다.');
      }
    }
  }

  async function loadFromDb() {
    loadLocal();
    if (!root.isFirestoreActive || !root.db) return;
    try {
      const doc = await root.db.collection('pms_metadata').doc('ncr_ledger').get();
      if (doc.exists) {
        const d = doc.data() || {};
        if (Array.isArray(d.rows)) ncrState.rows = d.rows;
        if (Array.isArray(d.boms) && d.boms.length > 0) ncrState.boms = d.boms;
        saveLocal();
        renderAll();
      }
    } catch (err) {
      console.warn('부적합관리대장 DB 조회 실패:', err);
    }
  }

  function getCertSavedRows() {
    const mem = root.state?.certSavedRows;
    if (Array.isArray(mem) && mem.length > 0) return mem;
    try {
      const raw = localStorage.getItem('pms_cert_saved_rows_v4');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function findCertRowForNcr(row) {
    if (!row) return null;
    const saved = getCertSavedRows();
    if (saved.length === 0) return null;
    if (row.linkedCertRowId) {
      const byId = saved.find(c => c && c.id === row.linkedCertRowId);
      if (byId) return byId;
    }
    const lot = String(row.lotNo || '').trim().toUpperCase();
    const code = String(row.code || '').trim().toUpperCase();
    if (lot && code) {
      const byLotCode = saved.find(c => c && String(c.lotNo || '').trim().toUpperCase() === lot && String(c.code || '').trim().toUpperCase() === code);
      if (byLotCode) return byLotCode;
    }
    return null;
  }

  function isCurrentUserAdmin() {
    return root.state?.currentUser?.role === 'admin';
  }

  function isProdCompletedRow(r) {
    if (!r) return false;
    const lc = findCertRowForNcr(r);
    return Boolean(lc && (lc.status === '일정완료' || lc.hideFromSchedule));
  }

  function getGroupSiblings(r) {
    if (!r) return [];
    if (!r.lotGroupId) return [r];
    return ncrState.rows.filter(x => x && x.lotGroupId === r.lotGroupId);
  }

  function expandIdsWithLotGroups(ids) {
    const out = new Set();
    (ids || []).forEach(id => {
      const r = ncrState.rows.find(x => x && x.id === id);
      if (!r) return;
      getGroupSiblings(r).forEach(s => out.add(s.id));
    });
    return Array.from(out);
  }

  function countSelectedLotGroups() {
    const seen = new Set();
    (ncrState.selectedIds || new Set()).forEach(id => {
      const r = ncrState.rows.find(x => x && x.id === id);
      if (!r) return;
      seen.add(r.lotGroupId ? `grp:${r.lotGroupId}` : `row:${r.id}`);
    });
    return seen.size;
  }

  function isRowLocked(r) {
    if (!r) return false;
    return getGroupSiblings(r).some(s => Boolean(s.done || (isProdCompletedRow(s) && !s.adminUnlocked)));
  }

  function getMasterItems() {
    const appState = root.state || {};
    const list = [];
    const seen = new Set();
    (appState.certMasterItems || []).forEach(it => {
      if (!it || !it.code || seen.has(it.code)) return;
      seen.add(it.code);
      list.push(it);
    });
    (appState.masterItems || []).forEach(it => {
      if (!it || !it.code || seen.has(it.code)) return;
      seen.add(it.code);
      list.push(it);
    });
    return list;
  }

  function findBomForProduct(code, name) {
    const c = String(code || '').trim().toUpperCase();
    const n = String(name || '').trim().toUpperCase();
    if (!c && !n) return null;
    const exact = ncrState.boms.find(b => String(b.code || '').trim().toUpperCase() === c);
    if (exact) return exact;
    return ncrState.boms.find(b => {
      const kws = Array.isArray(b.matchKeywords) ? b.matchKeywords : [];
      return kws.some(kw => {
        const k = String(kw || '').trim().toUpperCase();
        return k && (c.includes(k) || n.includes(k));
      });
    }) || null;
  }

  function isReceiverUnitLot(code, groupOrProc, name, qty) {
    if (safeInt(qty) !== 1) return false;
    const mItem = findMasterItemByCode(code);
    const grp = `${groupOrProc || ''} ${mItem?.group || ''} ${mItem?.itemGroup || ''} ${name || ''} ${mItem?.name || ''}`;
    return grp.includes('수신');
  }

  function syncFromProductionDefect(cRow, defectQty) {
    if (!cRow || !cRow.id) return;
    if (!ncrState.initialized) loadLocal();

    const dQty = Math.max(0, safeInt(defectQty));
    const idx = ncrState.rows.findIndex(r => r.linkedCertRowId === cRow.id);

    if (dQty <= 0) {
      if (idx >= 0) {
        const cur = ncrState.rows[idx];
        if (!cur.done && !cur.cause && !cur.action && !cur.pbaCode) {
          ncrState.rows.splice(idx, 1);
        } else {
          cur.defectQty = 0;
          cur.prodQty = Math.max(0, safeInt(cRow.qty));
          cur.inputQty = cur.prodQty;
        }
        saveToDb(true);
        if (document.getElementById('tab-ncr-ledger')?.classList.contains('active')) renderAll();
      }
      return;
    }

    const mItem = findMasterItemByCode(cRow.code) || {};
    const dateStr = normalizeDateYMD(cRow.inspectDate || cRow.weekDate || '');
    const year = dateStr.slice(0, 4);
    const month = dateStr.slice(5, 7);
    const prodQty = Math.max(0, safeInt(cRow.qty));
    const itemGroup = resolveItemGroupByCode(cRow.code, cRow.group || mItem.group, cRow.name || mItem.name);
    const dispName = (typeof root.getDisplayItemName === 'function' ? root.getDisplayItemName(mItem) : '') || cRow.name || mItem.name || cRow.code || '';
    const inputQty = isReceiverUnitLot(cRow.code, itemGroup, dispName, prodQty) ? prodQty : (prodQty + dQty);
    const spec = String(cRow.spec || mItem.spec || '').trim();

    if (idx >= 0) {
      const row = ncrState.rows[idx];
      row.prodQty = prodQty;
      row.defectQty = dQty;
      row.inputQty = inputQty;
      if (!row.manualItemGroup) row.processType = itemGroup;
      row.lotNo = cRow.lotNo || row.lotNo || '';
      if (cRow.site) row.site = String(cRow.site).trim();
      row.actualDate = dateStr;
      row.year = year;
      row.month = month;
      row.yearMonth = `${year}. ${month}`;
      if (row.lotGroupId) {
        ncrState.rows.forEach(sib => {
          if (sib && sib.id !== row.id && sib.lotGroupId === row.lotGroupId) {
            sib.prodQty = prodQty;
            sib.inputQty = inputQty;
            if (!sib.manualItemGroup) sib.processType = itemGroup;
            sib.lotNo = row.lotNo;
            if (row.site) sib.site = row.site;
            sib.actualDate = dateStr;
            sib.year = year;
            sib.month = month;
            sib.yearMonth = row.yearMonth;
          }
        });
      }
    } else {
      ncrState.rows.unshift({
        id: `ncr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        linkedCertRowId: cRow.id,
        done: false,
        year,
        month,
        yearMonth: `${year}. ${month}`,
        actualDate: dateStr,
        processType: itemGroup,
        lotNo: String(cRow.lotNo || '').trim(),
        site: String(cRow.site || '').trim(),
        code: String(cRow.code || '').trim(),
        name: dispName,
        spec,
        prodQty,
        inputQty,
        defectQty: dQty,
        pbaCode: '',
        pbaSpec: '',
        defectName: '동작이상',
        cause: '',
        action: '',
        inputMode: itemGroup.includes('감지') ? '자동조립' : '',
        remark: ''
      });
    }
    saveToDb(true);
    if (document.getElementById('tab-ncr-ledger')?.classList.contains('active')) {
      renderAll();
    }
  }

  function getRowColVal(r, colKey) {
    if (!r) return '';
    const pQty = safeInt(r.prodQty);
    const iQty = safeInt(r.inputQty);
    const dQty = safeInt(r.defectQty);
    switch (colKey) {
      case 'processType': return String(r.processType || '');
      case 'actualDate': return String(r.actualDate || '');
      case 'lotNo': return String(r.lotNo || '');
      case 'code': return String(r.code || '');
      case 'spec': return String(r.spec || r.name || '');
      case 'inputQty': return String(iQty);
      case 'prodQty': return String(pQty);
      case 'defectQty': return String(dQty);
      case 'defectRate': return formatDefectRate(dQty, iQty);
      case 'pbaCode': return String(r.pbaCode || '');
      case 'pbaSpec': return String(r.pbaSpec || '');
      case 'defectName': return String(r.defectName || '');
      case 'cause': return String(r.cause || '');
      case 'action': return String(r.action || '');
      case 'inputMode': return String(r.inputMode || '');
      case 'remark': return String(r.remark || '');
      default: return String(r[colKey] || '');
    }
  }

  function getBaseFilteredRows() {
    const q = ncrState.searchQuery.trim().toLowerCase();
    return ncrState.rows.filter(r => {
      const rYear = String(r.year || (r.actualDate || '').slice(0, 4) || '');
      const rMonth = String(r.month || (r.actualDate || '').slice(5, 7) || '');
      if (ncrState.yearFilter !== 'ALL' && rYear !== ncrState.yearFilter) return false;
      if (ncrState.monthFilter !== 'ALL' && rMonth !== ncrState.monthFilter) return false;
      if (ncrState.procFilter !== 'ALL' && String(r.processType || '') !== ncrState.procFilter) return false;
      if (q) {
        const hay = [
          r.actualDate, r.yearMonth, r.processType, r.code, r.name, r.spec,
          r.lotNo, r.inputQty, r.prodQty, r.defectQty,
          r.pbaCode, r.pbaSpec, r.defectName, r.cause, r.action, r.inputMode, r.remark
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function getFilteredRows() {
    let rows = getBaseFilteredRows();
    const cf = ncrState.colFilters || {};
    const activeEntries = Object.entries(cf).filter(([, s]) => s instanceof Set);
    if (activeEntries.length > 0) {
      rows = rows.filter(r => activeEntries.every(([k, allowed]) => {
        const raw = String(getRowColVal(r, k) ?? '').trim();
        const token = (raw === '' || raw === '-') ? '(비어 있음)' : raw;
        return allowed.has(token);
      }));
    }
    const sort = ncrState.colSort;
    if (sort && sort.key && sort.dir) {
      const isNum = ['inputQty', 'prodQty', 'defectQty', 'defectRate'].includes(sort.key);
      const factor = sort.dir === 'desc' ? -1 : 1;
      rows = [...rows].sort((a, b) => {
        const strA = String(getRowColVal(a, sort.key) ?? '').trim();
        const strB = String(getRowColVal(b, sort.key) ?? '').trim();
        const emptyA = strA === '' || strA === '-';
        const emptyB = strB === '' || strB === '-';
        if (emptyA && emptyB) return 0;
        if (emptyA) return 1;
        if (emptyB) return -1;
        if (isNum) {
          const nA = Number(strA.replace(/[,%]/g, ''));
          const nB = Number(strB.replace(/[,%]/g, ''));
          if (Number.isFinite(nA) && Number.isFinite(nB) && nA !== nB) {
            return (nA - nB) * factor;
          }
        }
        return strA.localeCompare(strB, 'ko', { numeric: true, sensitivity: 'base' }) * factor;
      });
    }
    return rows;
  }

  function renderPagination(totalCount) {
    const infoEl = document.getElementById('ncr-page-range-info');
    const btnsEl = document.getElementById('ncr-page-btns');
    const limitSel = document.getElementById('ncr-row-limit');
    if (limitSel) limitSel.value = String(ncrState.pageSize);

    if (totalCount === 0) {
      if (infoEl) infoEl.textContent = '0건';
      if (btnsEl) btnsEl.innerHTML = '';
      return { startIdx: 0, endIdx: 0 };
    }

    if (ncrState.pageSize === 'ALL') {
      if (infoEl) infoEl.textContent = `1-${totalCount} / 총 ${totalCount.toLocaleString()}건`;
      if (btnsEl) btnsEl.innerHTML = '';
      return { startIdx: 0, endIdx: totalCount };
    }

    const size = Math.max(1, Number(ncrState.pageSize) || 50);
    const totalPages = Math.max(1, Math.ceil(totalCount / size));
    if (ncrState.currentPage > totalPages) ncrState.currentPage = totalPages;
    if (ncrState.currentPage < 1) ncrState.currentPage = 1;

    const startIdx = (ncrState.currentPage - 1) * size;
    const endIdx = Math.min(totalCount, startIdx + size);
    if (infoEl) {
      infoEl.textContent = `${(startIdx + 1).toLocaleString()}-${endIdx.toLocaleString()} / 총 ${totalCount.toLocaleString()}건`;
    }

    if (btnsEl) {
      if (totalPages <= 1) {
        btnsEl.innerHTML = '';
      } else {
        const cur = ncrState.currentPage;
        const maxBtns = 7;
        let pStart = Math.max(1, cur - Math.floor(maxBtns / 2));
        let pEnd = Math.min(totalPages, pStart + maxBtns - 1);
        if (pEnd - pStart + 1 < maxBtns) pStart = Math.max(1, pEnd - maxBtns + 1);

        let html = `<button type="button" class="btn btn-xs btn-outline ncr-page-btn" data-page="${cur - 1}" ${cur <= 1 ? 'disabled' : ''}>이전</button>`;
        for (let p = pStart; p <= pEnd; p++) {
          html += `<button type="button" class="btn btn-xs ${p === cur ? 'btn-primary' : 'btn-outline'} ncr-page-btn" data-page="${p}">${p}</button>`;
        }
        html += `<button type="button" class="btn btn-xs btn-outline ncr-page-btn" data-page="${cur + 1}" ${cur >= totalPages ? 'disabled' : ''}>다음</button>`;
        btnsEl.innerHTML = html;
      }
    }
    return { startIdx, endIdx };
  }

  function syncYearOptions() {
    const sel = document.getElementById('ncr-year-filter');
    if (!sel) return;
    const curY = new Date().getFullYear();
    const yearSet = new Set([String(curY - 1), String(curY), String(curY + 1)]);
    ncrState.rows.forEach(r => {
      const y = String(r.year || (r.actualDate || '').slice(0, 4) || '').trim();
      if (/^\d{4}$/.test(y)) yearSet.add(y);
    });
    const sorted = Array.from(yearSet).sort((a, b) => b.localeCompare(a));
    sel.innerHTML = `<option value="ALL">전체 연도</option>` +
      sorted.map(y => `<option value="${y}">${y}년</option>`).join('');
    if (ncrState.yearFilter !== 'ALL' && !yearSet.has(ncrState.yearFilter)) {
      ncrState.yearFilter = String(curY);
    }
    sel.value = ncrState.yearFilter;
  }

  function sumUniqueLotInputQty(rows) {
    const seen = new Set();
    let total = 0;
    (rows || []).forEach(r => {
      if (!r) return;
      const gKey = r.lotGroupId ? `grp:${r.lotGroupId}` : `row:${r.id}`;
      if (seen.has(gKey)) return;
      seen.add(gKey);
      total += safeInt(r.inputQty);
    });
    return total;
  }

  function renderLedger() {
    const tbody = document.getElementById('ncr-ledger-tbody');
    const strip = document.getElementById('ncr-ledger-summary-strip');
    if (!tbody) return;

    const list = getFilteredRows();
    const totalCount = list.length;
    const totalDefect = list.reduce((s, r) => s + safeInt(r.defectQty), 0);
    const totalInput = sumUniqueLotInputQty(list);
    const rate = formatDefectRate(totalDefect, totalInput);

    if (strip) {
      const selCount = countSelectedLotGroups();
      const disAttr = selCount === 0 ? 'disabled' : '';
      strip.innerHTML = `
        <div class="ls-card-head-left" style="gap:8px; flex-wrap:wrap;">
          <h4 class="ls-sheet-title">부적합 발생 · 조치 내역</h4>
          <span class="summary-pill">조회 건수: <strong>${totalCount.toLocaleString()}건</strong></span>
          <span class="summary-pill">총 불량수량: <strong style="color:#dc2626;">${totalDefect.toLocaleString()}개</strong></span>
          <span class="summary-pill pill-primary">평균 불량률: <strong>${rate}</strong></span>
        </div>
        <div class="ls-card-head-right" style="gap:6px; flex-wrap:wrap;">
          <button type="button" class="btn btn-xs btn-primary" id="btn-ncr-bulk-confirm" ${disAttr} title="체크한 행을 확정 처리(노랑색 · 잠금)">확정 처리 (${selCount})</button>
          <button type="button" class="btn btn-xs btn-outline" id="btn-ncr-bulk-unconfirm" ${disAttr} title="체크한 행의 확정/잠금 해제 (생산완료 항목은 관리자만 가능)">확정/잠금 해제 (${selCount})</button>
          <button type="button" class="btn btn-xs btn-outline text-danger" id="btn-ncr-bulk-delete" ${disAttr} title="체크한 행 삭제 (잠금 행 제외)">선택 삭제 (${selCount})</button>
        </div>
      `;
    }

    const { startIdx, endIdx } = renderPagination(totalCount);

    const selectAllChk = document.getElementById('ncr-select-all-chk');
    if (list.length === 0) {
      if (selectAllChk) selectAllChk.checked = false;
      tbody.innerHTML = `<tr><td colspan="17" style="text-align:center; padding:28px; color:#94a3b8;">조건에 해당하는 부적합 내역이 없습니다.</td></tr>`;
      return;
    }

    const defectChoices = getAllDefectNames();
    const pageRows = list.slice(startIdx, endIdx);
    if (selectAllChk) {
      selectAllChk.checked = pageRows.length > 0 && pageRows.every(r => ncrState.selectedIds.has(r.id));
    }

    let groupSeq = 0;
    tbody.innerHTML = pageRows.map((r, idx) => {
      const pQty = safeInt(r.prodQty);
      const iQty = safeInt(r.inputQty);
      const dQty = safeInt(r.defectQty);
      const rateStr = formatDefectRate(dQty, iQty);
      const curPba = String(r.pbaCode || '').trim();

      const prevRow = idx > 0 ? pageRows[idx - 1] : null;
      const isMergedCont = Boolean(r.lotGroupId && prevRow && prevRow.lotGroupId === r.lotGroupId);
      let rowSpan = 1;
      if (!isMergedCont) {
        groupSeq += 1;
        if (r.lotGroupId) {
          for (let j = idx + 1; j < pageRows.length; j++) {
            if (pageRows[j].lotGroupId === r.lotGroupId) rowSpan += 1;
            else break;
          }
        }
      }
      const spanAttr = rowSpan > 1 ? ` rowspan="${rowSpan}"` : '';

      const curDefect = String(r.defectName || '').trim();
      const defectSelectHtml = `
        <option value="">선택</option>
        ${defectChoices.map(d => `<option value="${esc(d)}" ${d === curDefect ? 'selected' : ''}>${esc(d)}</option>`).join('')}
        ${curDefect && !defectChoices.includes(curDefect) ? `<option value="${esc(curDefect)}" selected>${esc(curDefect)}</option>` : ''}
        <option value="__ADD_DEFECT__">+ 불량명 추가...</option>
      `;

      const curAction = String(r.action || '').trim();
      const actionChoices = ['RMA창고 이관', '수리완료', '수리불가', '폐기처리'];
      const actionSelectHtml = `
        <option value="">선택</option>
        ${actionChoices.map(a => `<option value="${esc(a)}" ${curAction === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}
        ${curAction && !actionChoices.includes(curAction) ? `<option value="${esc(curAction)}" selected>${esc(curAction)}</option>` : ''}
      `;

      const curMode = String(r.inputMode || '').trim();
      const modeSelectHtml = `
        <option value="">선택</option>
        <option value="자동조립" ${curMode === '자동조립' ? 'selected' : ''}>자동조립</option>
        <option value="수동조립" ${curMode === '수동조립' ? 'selected' : ''}>수동조립</option>
        ${curMode && curMode !== '자동조립' && curMode !== '수동조립' ? `<option value="${esc(curMode)}" selected>${esc(curMode)}</option>` : ''}
      `;

      const groupSibs = getGroupSiblings(r);
      const prodLocked = groupSibs.some(s => isProdCompletedRow(s) && !s.adminUnlocked);
      const groupDone = groupSibs.some(s => Boolean(s.done));
      const locked = Boolean(groupDone || prodLocked);
      const disCellAttr = locked ? 'disabled' : '';
      const lockBadge = locked
        ? `<span title="${prodLocked ? '생산완료 자동 잠금 (관리자만 해제 가능)' : '확정 잠금'}" style="display:inline-flex; align-items:center; vertical-align:middle; margin-left:3px; color:#64748b;"><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg></span>`
        : '';
      const isChecked = groupSibs.some(s => ncrState.selectedIds.has(s.id));

      const mergedLeftCells = isMergedCont ? '' : `
          <td class="text-center ncr-fixed-col ncr-col-chk"${spanAttr}><input type="checkbox" class="ncr-row-chk" data-id="${esc(r.id)}" ${isChecked ? 'checked' : ''}></td>
          <td class="text-center ncr-fixed-col ncr-col-no"${spanAttr}>${startIdx + groupSeq}${lockBadge}</td>
          <td class="text-center ncr-fixed-col ncr-col-date"${spanAttr}>${esc(r.actualDate || '-')}</td>
          <td class="text-center ncr-fixed-col ncr-col-code"${spanAttr}><code>${esc(r.code || '-')}</code></td>
          <td class="ncr-spec-cell"${spanAttr} title="${esc(r.name || '')} ${esc(r.spec || '')}">${esc(r.spec || r.name || '-')}</td>
          <td class="text-center"${spanAttr}>${esc(r.lotNo || '-')}</td>
          <td class="num-cell text-center"${spanAttr}>${iQty.toLocaleString()}</td>
          <td class="num-cell text-center"${spanAttr}>${pQty.toLocaleString()}</td>
      `;

      const isZeroDefect = groupSibs.every(s => safeInt(s.defectQty) === 0);
      const isConfirmed = !isZeroDefect && groupDone;
      const rowClsList = [];
      if (isZeroDefect) rowClsList.push('is-ncr-zero-defect');
      else if (isConfirmed) rowClsList.push('is-ncr-has-cause-action');
      if (locked) rowClsList.push('is-ncr-locked');

      return `
        <tr data-ncr-id="${esc(r.id)}" class="${rowClsList.join(' ')}">
          ${mergedLeftCells}
          <td class="num-cell text-center font-bold" style="color:#dc2626;">${dQty.toLocaleString()}</td>
          <td class="num-cell text-center">${rateStr}</td>
          <td>
            <button type="button" class="ncr-pba-tree-trigger" data-id="${esc(r.id)}" title="수신기 폴더에서 자품목 선택" ${disCellAttr}>
              ${esc(curPba || '선택')}
            </button>
          </td>
          <td class="ncr-wrap-cell ncr-inline-pba-spec" data-id="${esc(r.id)}">${esc(r.pbaSpec || '-')}</td>
          <td class="text-center">
            <select class="ncr-inline-select ncr-select-center ncr-inline-defect" data-id="${esc(r.id)}" title="불량명 선택 또는 추가" ${disCellAttr}>
              ${defectSelectHtml}
            </select>
          </td>
          <td>
            <input type="text" class="ncr-inline-input ncr-inline-text" data-id="${esc(r.id)}" data-field="cause" value="${esc(r.cause || '')}" placeholder="원인 입력" ${disCellAttr}>
          </td>
          <td class="text-center">
            <select class="ncr-inline-select ncr-select-center ncr-inline-action" data-id="${esc(r.id)}" title="대책 선택" ${disCellAttr}>
              ${actionSelectHtml}
            </select>
          </td>
          <td class="text-center">
            <select class="ncr-inline-select ncr-select-center ncr-inline-mode" data-id="${esc(r.id)}" title="구분 선택" ${disCellAttr}>
              ${modeSelectHtml}
            </select>
          </td>
          <td>
            <input type="text" class="ncr-inline-input ncr-inline-text" data-id="${esc(r.id)}" data-field="remark" value="${esc(r.remark || '')}" placeholder="비고 입력" ${disCellAttr}>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderKpi() {
    const cardsEl = document.getElementById('ncr-kpi-cards');
    const monEl = document.getElementById('ncr-kpi-monthly');
    const procEl = document.getElementById('ncr-kpi-process');
    const causeEl = document.getElementById('ncr-kpi-causes');
    const pbaEl = document.getElementById('ncr-kpi-pba');
    if (!cardsEl) return;

    // KPI는 연도/공정/검색 필터 기준(월 전체 포함 가능)
    const rows = getFilteredRows();
    const totalCases = rows.length;
    const totalDef = rows.reduce((s, r) => s + safeInt(r.defectQty), 0);
    const totalIn = sumUniqueLotInputQty(rows);
    const doneCases = rows.filter(r => r.done).length;
    const donePct = totalCases > 0 ? ((doneCases / totalCases) * 100).toFixed(1) : '0.0';
    const defRate = formatDefectRate(totalDef, totalIn);

    cardsEl.innerHTML = `
      <div class="ncr-kpi-card">
        <span class="ncr-kpi-label">총 부적합 건수</span>
        <span class="ncr-kpi-value">${totalCases.toLocaleString()}건</span>
        <span class="ncr-kpi-sub">${ncrState.yearFilter === 'ALL' ? '전체 연도' : ncrState.yearFilter + '년'} 기준</span>
      </div>
      <div class="ncr-kpi-card">
        <span class="ncr-kpi-label">총 불량수량</span>
        <span class="ncr-kpi-value" style="color:#dc2626;">${totalDef.toLocaleString()}개</span>
        <span class="ncr-kpi-sub">총 투입 ${totalIn.toLocaleString()}개 대비</span>
      </div>
      <div class="ncr-kpi-card">
        <span class="ncr-kpi-label">전체 불량률</span>
        <span class="ncr-kpi-value" style="color:#2563eb;">${defRate}</span>
        <span class="ncr-kpi-sub">불량수량 / 투입수량</span>
      </div>
      <div class="ncr-kpi-card">
        <span class="ncr-kpi-label">조치 완료율</span>
        <span class="ncr-kpi-value" style="color:#059669;">${donePct}%</span>
        <span class="ncr-kpi-sub">완료 ${doneCases}건 / 미완료 ${totalCases - doneCases}건</span>
      </div>
    `;

    const renderBars = (el, items, fillCls = '', clickableCause = false) => {
      if (!el) return;
      if (items.length === 0) {
        el.innerHTML = '<div style="font-size:12px; color:#94a3b8; padding:12px 0;">집계할 데이터가 없습니다.</div>';
        return;
      }
      const maxVal = Math.max(1, ...items.map(x => x.val));
      el.innerHTML = items.map(it => {
        const pct = Math.max(3, Math.round((it.val / maxVal) * 100));
        const cls = clickableCause ? 'ncr-bar-row is-clickable' : 'ncr-bar-row';
        const attr = clickableCause ? `data-cause-kw="${esc(it.label)}" title="클릭 시 해당 원인 내역만 대장에서 조회"` : '';
        return `
          <div class="${cls}" ${attr}>
            <span class="ncr-bar-label" title="${esc(it.label)}">${esc(it.label)}</span>
            <div class="ncr-bar-track"><div class="ncr-bar-fill ${fillCls}" style="width:${pct}%"></div></div>
            <span class="ncr-bar-val">${esc(it.display)}</span>
          </div>
        `;
      }).join('');
    };

    // 월별 추이
    const monthMap = new Map();
    rows.forEach(r => {
      const m = String(r.month || (r.actualDate || '').slice(5, 7) || '00');
      if (!monthMap.has(m)) monthMap.set(m, { qty: 0, cases: 0 });
      const b = monthMap.get(m);
      b.qty += safeInt(r.defectQty);
      b.cases += 1;
    });
    const monthItems = Array.from(monthMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([m, b]) => ({ label: `${Number(m) || m}월`, val: b.qty, display: `${b.qty.toLocaleString()}개 (${b.cases}건)` }));
    renderBars(monEl, monthItems, '');

    // 공정구분별
    const procMap = new Map();
    rows.forEach(r => {
      const p = String(r.processType || '기타');
      if (!procMap.has(p)) procMap.set(p, { qty: 0, cases: 0 });
      const b = procMap.get(p);
      b.qty += safeInt(r.defectQty);
      b.cases += 1;
    });
    const procItems = Array.from(procMap.entries())
      .sort((a, b) => b[1].qty - a[1].qty)
      .map(([p, b]) => ({ label: p, val: b.qty, display: `${b.qty.toLocaleString()}개 (${b.cases}건)` }));
    renderBars(procEl, procItems, 'is-warn');

    // 원인 파레토 (콤마 분리 집계)
    const causeMap = new Map();
    rows.forEach(r => {
      const raw = String(r.cause || '').trim();
      if (!raw) return;
      raw.split(/[,/]/).map(s => s.trim()).filter(Boolean).forEach(kw => {
        const prev = causeMap.get(kw) || { cases: 0, qty: 0 };
        prev.cases += 1;
        prev.qty += safeInt(r.defectQty);
        causeMap.set(kw, prev);
      });
    });
    const causeItems = Array.from(causeMap.entries())
      .sort((a, b) => b[1].cases - a[1].cases || b[1].qty - a[1].qty)
      .slice(0, 12)
      .map(([kw, b]) => ({ label: kw, val: b.cases, display: `${b.cases}건 (${b.qty}개)` }));
    renderBars(causeEl, causeItems, 'is-danger', true);

    // PBA 품목별 & 대책별
    const pbaMap = new Map();
    rows.forEach(r => {
      const pc = String(r.pbaCode || '').trim();
      if (!pc) return;
      const prev = pbaMap.get(pc) || { qty: 0, cases: 0 };
      prev.qty += safeInt(r.defectQty);
      prev.cases += 1;
      pbaMap.set(pc, prev);
    });
    const pbaItems = Array.from(pbaMap.entries())
      .sort((a, b) => b[1].qty - a[1].qty)
      .slice(0, 12)
      .map(([pc, b]) => ({ label: pc, val: b.qty, display: `${b.qty}개 (${b.cases}건)` }));
    renderBars(pbaEl, pbaItems, 'is-ok');
  }

  function renderBom() {
    const grid = document.getElementById('ncr-bom-grid');
    if (!grid) return;
    const q = ncrState.bomSearch.trim().toLowerCase();
    const list = ncrState.boms.filter(b => {
      if (!q) return true;
      const pbaText = (b.pbas || []).map(p => `${p.pbaCode} ${p.pbaSpec}`).join(' ');
      return `${b.code} ${b.name} ${(b.matchKeywords || []).join(' ')} ${pbaText}`.toLowerCase().includes(q);
    });

    if (list.length === 0) {
      grid.innerHTML = '<div style="color:#94a3b8; font-size:12.5px; padding:16px;">등록된 수신기 PBA BOM이 없습니다.</div>';
      return;
    }

    grid.innerHTML = list.map(b => {
      const pbaHtml = (b.pbas || []).map(p => `
        <div class="ncr-bom-pba-item">
          <code>${esc(p.pbaCode)}</code>
          <span style="color:#475569; flex:1; text-align:right; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${esc(p.pbaSpec)}">${esc(p.pbaSpec)}</span>
        </div>
      `).join('');
      return `
        <div class="ncr-bom-card">
          <div class="ncr-bom-card-head">
            <div>
              <div style="font-weight:800; font-size:13px;">${esc(b.name)}</div>
              <div style="font-size:11px; color:#64748b;">대표코드: <code>${esc(b.code)}</code> · PBA ${(b.pbas || []).length}종</div>
            </div>
            <div style="display:flex; gap:4px;">
              <button type="button" class="btn btn-xs btn-outline btn-ncr-bom-edit" data-id="${esc(b.id)}">수정</button>
              <button type="button" class="btn btn-xs btn-outline text-danger btn-ncr-bom-del" data-id="${esc(b.id)}">삭제</button>
            </div>
          </div>
          ${pbaHtml || '<div style="font-size:11px; color:#94a3b8;">등록된 PBA가 없습니다.</div>'}
        </div>
      `;
    }).join('');
  }

  function renderAll() {
    syncRowItemGroupsFromMaster();
    syncYearOptions();
    syncProcFilterOptions();
    const tplName = localStorage.getItem(LS_KEYS.TPL_NAME);
    const tplLbl = document.getElementById('ncr-tpl-status-label');
    if (tplLbl) tplLbl.textContent = tplName ? '양식 등록됨' : '양식 등록';

    document.querySelectorAll('#ncr-subtab-group .plan-seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.ncrSubtab === ncrState.subtab);
    });
    const pLedger = document.getElementById('ncr-pane-ledger');
    const pKpi = document.getElementById('ncr-pane-kpi');
    const pBom = document.getElementById('ncr-pane-bom');
    if (pLedger) pLedger.style.display = ncrState.subtab === 'ledger' ? 'flex' : 'none';
    if (pKpi) pKpi.style.display = ncrState.subtab === 'kpi' ? 'flex' : 'none';
    if (pBom) pBom.style.display = ncrState.subtab === 'bom' ? 'flex' : 'none';

    if (ncrState.subtab === 'ledger') renderLedger();
    else if (ncrState.subtab === 'kpi') renderKpi();
    else renderBom();
  }

  let activePbaTreeContext = null;

  function closePbaTreePopover() {
    const pop = document.getElementById('ncr-pba-tree-popover');
    if (pop) pop.classList.remove('is-open');
    activePbaTreeContext = null;
  }

  function openPbaTreePopover(triggerBtn, rowId) {
    const r = ncrState.rows.find(x => x.id === rowId);
    if (!r || !triggerBtn) return;

    let pop = document.getElementById('ncr-pba-tree-popover');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'ncr-pba-tree-popover';
      pop.className = 'ncr-pba-tree-popover';
      document.body.appendChild(pop);

      pop.addEventListener('click', (e) => {
        e.stopPropagation();
        const folderBtn = e.target.closest('.ncr-pba-folder-btn');
        if (folderBtn) {
          const itemsEl = folderBtn.nextElementSibling;
          const isOpen = folderBtn.classList.toggle('is-open');
          if (itemsEl) itemsEl.classList.toggle('is-open', isOpen);
          const arrow = folderBtn.querySelector('.ncr-pba-folder-arrow');
          if (arrow) arrow.textContent = isOpen ? '▾' : '▸';
          return;
        }
        const subBtn = e.target.closest('.ncr-pba-sub-item');
        if (subBtn && activePbaTreeContext) {
          const { row, btn } = activePbaTreeContext;
          row.pbaBomId = subBtn.dataset.bomId || '';
          row.pbaCode = subBtn.dataset.pbaCode || '';
          row.pbaSpec = subBtn.dataset.pbaSpec || '';
          btn.textContent = row.pbaCode || '선택';
          const specTd = btn.closest('tr')?.querySelector('.ncr-inline-pba-spec');
          if (specTd) specTd.textContent = row.pbaSpec || '-';
          saveToDb(true);
          closePbaTreePopover();
        }
      });
    }

    if (activePbaTreeContext && activePbaTreeContext.btn === triggerBtn && pop.classList.contains('is-open')) {
      closePbaTreePopover();
      return;
    }

    activePbaTreeContext = { row: r, btn: triggerBtn };
    const curPba = String(r.pbaCode || '').trim();
    const matchedBom = (r.pbaBomId && ncrState.boms.find(b => b.id === r.pbaBomId))
      || (curPba ? ncrState.boms.find(b => (b.pbas || []).some(p => String(p.pbaCode || '').trim() === curPba)) : null)
      || findBomForProduct(r.code, r.name);

    const clearHtml = `
      <button type="button" class="ncr-pba-sub-item" data-bom-id="" data-pba-code="" data-pba-spec="" style="border-bottom:1px solid #e2e8f0; margin-bottom:4px;">
        <span class="ncr-pba-sub-code" style="color:#64748b;">선택 해제</span>
      </button>
    `;

    const folderSvg = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0; color:#475569;"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`;
    const foldersHtml = ncrState.boms.map(bom => {
      const isOpen = matchedBom && matchedBom.id === bom.id;
      const pbas = Array.isArray(bom.pbas) ? bom.pbas : [];
      return `
        <button type="button" class="ncr-pba-folder-btn ${isOpen ? 'is-open' : ''}">
          <span class="ncr-pba-folder-arrow">${isOpen ? '▾' : '▸'}</span>
          ${folderSvg}
          <span>${esc(bom.name || bom.code)}</span>
        </button>
        <div class="ncr-pba-folder-items ${isOpen ? 'is-open' : ''}">
          ${pbas.map(p => {
            const pc = String(p.pbaCode || '').trim();
            const ps = String(p.pbaSpec || '').trim();
            const sel = curPba && curPba === pc;
            return `
              <button type="button" class="ncr-pba-sub-item ${sel ? 'is-selected' : ''}" data-bom-id="${esc(bom.id)}" data-pba-code="${esc(pc)}" data-pba-spec="${esc(ps)}">
                <span class="ncr-pba-sub-code">${esc(pc)}</span>
                ${ps ? `<span class="ncr-pba-sub-spec">${esc(ps)}</span>` : ''}
              </button>
            `;
          }).join('')}
        </div>
      `;
    }).join('');

    pop.innerHTML = clearHtml + foldersHtml;

    const rect = triggerBtn.getBoundingClientRect();
    pop.classList.add('is-open');
    const popW = Math.min(360, Math.max(280, pop.offsetWidth || 280));
    const popH = Math.min(320, pop.offsetHeight || 260);
    let left = rect.left;
    if (left + popW > window.innerWidth - 12) left = Math.max(8, window.innerWidth - popW - 12);
    let top = rect.bottom + 4;
    if (top + popH > window.innerHeight - 12) top = Math.max(8, rect.top - popH - 4);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function syncModalDefectSelect(selectedVal = '동작이상') {
    const sel = document.getElementById('ncr-f-defect-name');
    if (!sel) return;
    const choices = getAllDefectNames();
    const cur = String(selectedVal || '').trim();
    sel.innerHTML = `<option value="">선택</option>` +
      choices.map(d => `<option value="${esc(d)}">${esc(d)}</option>`).join('') +
      (cur && !choices.includes(cur) ? `<option value="${esc(cur)}">${esc(cur)}</option>` : '') +
      `<option value="__ADD_DEFECT__">+ 불량명 추가...</option>`;
    sel.value = cur || (choices.includes('동작이상') ? '동작이상' : '');
  }

  function syncModalBomAndPbaSelect(bomId, selectedPbaCode = '') {
    const bomSel = document.getElementById('ncr-f-pba-bom');
    const pbaWrap = document.getElementById('ncr-f-pba-code-wrap');
    const pbaSel = document.getElementById('ncr-f-pba-code');
    if (!bomSel || !pbaSel) return;

    bomSel.innerHTML = `<option value="">수신기 선택</option>` +
      ncrState.boms.map(b => `<option value="${esc(b.id)}">${esc(b.name || b.code)}</option>`).join('');
    bomSel.value = bomId && ncrState.boms.some(b => b.id === bomId) ? bomId : '';

    const bom = ncrState.boms.find(b => b.id === bomSel.value);
    const curPba = String(selectedPbaCode || '').trim();
    if (bom || curPba) {
      if (pbaWrap) pbaWrap.style.display = '';
      const pbas = bom && Array.isArray(bom.pbas) ? bom.pbas : [];
      const hasCur = !curPba || pbas.some(p => String(p.pbaCode || '').trim() === curPba);
      pbaSel.innerHTML = `<option value="">자품목 선택</option>` +
        (!hasCur ? `<option value="${esc(curPba)}">${esc(curPba)}</option>` : '') +
        pbas.map(p => `<option value="${esc(p.pbaCode)}">${esc(p.pbaCode)} · ${esc(p.pbaSpec || '')}</option>`).join('');
      pbaSel.value = curPba;
    } else {
      if (pbaWrap) pbaWrap.style.display = 'none';
      pbaSel.innerHTML = `<option value="">자품목 선택</option>`;
      pbaSel.value = '';
    }
  }

  function updatePbaPickerInModal(code, name) {
    const wrap = document.getElementById('ncr-pba-bom-picker-wrap');
    const chipsEl = document.getElementById('ncr-pba-bom-chips');
    const bom = findBomForProduct(code, name);
    const bomSel = document.getElementById('ncr-f-pba-bom');
    const pbaSel = document.getElementById('ncr-f-pba-code');
    if (bom && bomSel && !bomSel.value) {
      syncModalBomAndPbaSelect(bom.id, pbaSel ? pbaSel.value : '');
    }
    if (!wrap || !chipsEl) return;
    if (!bom || !Array.isArray(bom.pbas) || bom.pbas.length === 0) {
      wrap.style.display = 'none';
      chipsEl.innerHTML = '';
      return;
    }
    wrap.style.display = 'block';
    chipsEl.innerHTML = bom.pbas.map(p => `
      <button type="button" class="ncr-pba-chip-btn" data-bom-id="${esc(bom.id)}" data-pba-code="${esc(p.pbaCode)}" data-pba-spec="${esc(p.pbaSpec)}">
        ${esc(p.pbaCode)} · ${esc(p.pbaSpec)}
      </button>
    `).join('');
  }

  function openEditModal(rowId = '') {
    const overlay = document.getElementById('ncr-edit-modal-overlay');
    if (!overlay) return;
    const dl = document.getElementById('ncr-master-code-list');
    if (dl) {
      dl.innerHTML = getMasterItems().map(it => `<option value="${esc(it.code)}">${esc(it.name || '')}</option>`).join('');
    }
    const r = rowId ? ncrState.rows.find(x => x.id === rowId) : null;
    document.getElementById('ncr-edit-modal-title').textContent = r ? '부적합 내역 수정' : '부적합 내역 등록';
    document.getElementById('ncr-edit-id').value = r ? r.id : '';
    document.getElementById('ncr-f-date').value = normalizeDateYMD(r ? r.actualDate : '');
    const initGroup = (r && r.processType) || (r?.code ? resolveItemGroupByCode(r.code, '', r.name) : '') || '감지기반';
    syncModalProcOptions(initGroup);
    document.getElementById('ncr-f-lot').value = (r && r.lotNo) || '';
    document.getElementById('ncr-f-code').value = (r && r.code) || '';
    document.getElementById('ncr-f-name').value = (r && r.name) || '';
    document.getElementById('ncr-f-spec').value = (r && r.spec) || '';
    document.getElementById('ncr-f-prod-qty').value = r ? safeInt(r.prodQty) : 0;
    document.getElementById('ncr-f-input-qty').value = r ? safeInt(r.inputQty) : 0;
    document.getElementById('ncr-f-defect-qty').value = r ? safeInt(r.defectQty) : 1;
    syncModalDefectSelect((r && r.defectName) || '동작이상');
    document.getElementById('ncr-f-action').value = (r && r.action) || '';
    document.getElementById('ncr-f-input-mode').value = (r && r.inputMode) || '';
    const initBom = (r?.pbaBomId && ncrState.boms.find(b => b.id === r.pbaBomId))
      || (r?.pbaCode ? ncrState.boms.find(b => (b.pbas || []).some(p => p.pbaCode === r.pbaCode)) : null)
      || findBomForProduct(r?.code || '', r?.name || '');
    syncModalBomAndPbaSelect(initBom ? initBom.id : '', (r && r.pbaCode) || '');
    document.getElementById('ncr-f-pba-spec').value = (r && r.pbaSpec) || '';
    document.getElementById('ncr-f-cause').value = (r && r.cause) || '';
    document.getElementById('ncr-f-remark').value = (r && r.remark) || '';

    updatePbaPickerInModal(r?.code || '', r?.name || '');
    overlay.classList.add('is-open');
    overlay.setAttribute('aria-hidden', 'false');
  }

  function closeEditModal() {
    const overlay = document.getElementById('ncr-edit-modal-overlay');
    if (!overlay) return;
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
  }

  function appendBomEditorRow(pbaCode = '', pbaSpec = '') {
    const wrap = document.getElementById('ncr-bom-rows-editor');
    if (!wrap) return;
    const div = document.createElement('div');
    div.className = 'ncr-bom-editor-row';
    div.style.cssText = 'display:grid; grid-template-columns:130px 1fr 32px; gap:6px; align-items:center;';
    div.innerHTML = `
      <input type="text" class="form-input form-input-sm ncr-bom-pba-code" placeholder="PBA 코드" value="${esc(pbaCode)}">
      <input type="text" class="form-input form-input-sm ncr-bom-pba-spec" placeholder="PBA 규격/설명" value="${esc(pbaSpec)}">
      <button type="button" class="btn btn-xs btn-outline text-danger ncr-bom-row-del">×</button>
    `;
    wrap.appendChild(div);
  }

  function openBomModal(bomId = '') {
    const overlay = document.getElementById('ncr-bom-modal-overlay');
    if (!overlay) return;
    const b = bomId ? ncrState.boms.find(x => x.id === bomId) : null;
    document.getElementById('ncr-bom-modal-title').textContent = b ? '수신기 PBA BOM 수정' : '수신기 PBA BOM 추가';
    document.getElementById('ncr-bom-edit-id').value = b ? b.id : '';
    document.getElementById('ncr-bom-code').value = b ? b.code : '';
    document.getElementById('ncr-bom-name').value = b ? b.name : '';
    const editor = document.getElementById('ncr-bom-rows-editor');
    if (editor) {
      editor.innerHTML = '';
      if (b && Array.isArray(b.pbas) && b.pbas.length > 0) {
        b.pbas.forEach(p => appendBomEditorRow(p.pbaCode, p.pbaSpec));
      } else {
        appendBomEditorRow('', '');
      }
    }
    overlay.classList.add('is-open');
    overlay.setAttribute('aria-hidden', 'false');
  }

  function closeBomModal() {
    const overlay = document.getElementById('ncr-bom-modal-overlay');
    if (!overlay) return;
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
  }

  // =========================================================================
  // 원본 엑셀(.xlsx) 서식 유지 월별 시트 패처 (Stored/Deflate ZIP)
  // =========================================================================
  function crc32Bytes(bytes) {
    let crc = -1;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
      }
    }
    return (crc ^ -1) >>> 0;
  }

  async function buildZipBlobFromEntries(entries) {
    const enc = new TextEncoder();
    const parts = [];
    const centralParts = [];
    let offset = 0;

    for (const ent of entries) {
      const nameBytes = enc.encode(ent.name);
      const data = ent.bytes;
      const crc = crc32Bytes(data);

      const lh = new ArrayBuffer(30 + nameBytes.length);
      const lv = new DataView(lh);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8
      lv.setUint16(8, 0, true); // STORE
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      new Uint8Array(lh, 30).set(nameBytes);

      parts.push(new Uint8Array(lh), data);

      const ch = new ArrayBuffer(46 + nameBytes.length);
      const cv = new DataView(ch);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      new Uint8Array(ch, 46).set(nameBytes);

      centralParts.push(new Uint8Array(ch));
      offset += 30 + nameBytes.length + data.length;
    }

    const cdSize = centralParts.reduce((s, p) => s + p.length, 0);
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...parts, ...centralParts, new Uint8Array(eocd)], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }

  async function decompressZipEntryBytes(entry) {
    const method = entry.compMethod !== undefined ? entry.compMethod : entry.compressionMethod;
    const raw = entry.data !== undefined ? entry.data : entry.compressedData;
    if (method === 0) return raw;
    if (method === 8 && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(raw);
      writer.close();
      return new Uint8Array(await new Response(ds.readable).arrayBuffer());
    }
    throw new Error('지원되지 않는 압축 방식');
  }

  function toExcelSerialDate(dateStr) {
    const s = normalizeDateYMD(dateStr);
    const [y, m, d] = s.split('-').map(Number);
    const utc = Date.UTC(y, m - 1, d);
    const epoch = Date.UTC(1899, 11, 30);
    return Math.round((utc - epoch) / 86400000);
  }

  function xmlEscape(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function normHeaderText(s) {
    return String(s || '').replace(/[\s\r\n]+/g, '').toUpperCase();
  }

  function getWorksheetCellText(cEl, ns, sharedStrings) {
    const tAttr = cEl.getAttribute('t');
    if (tAttr === 's') {
      const vEl = cEl.getElementsByTagNameNS(ns, 'v')[0] || cEl.getElementsByTagName('v')[0];
      const idx = vEl ? parseInt(vEl.textContent, 10) : NaN;
      return Number.isFinite(idx) && sharedStrings[idx] !== undefined ? String(sharedStrings[idx]) : '';
    }
    if (tAttr === 'inlineStr') {
      const tEls = cEl.getElementsByTagNameNS(ns, 't');
      let out = '';
      for (let i = 0; i < tEls.length; i++) out += tEls[i].textContent || '';
      return out;
    }
    const tEl = cEl.getElementsByTagNameNS(ns, 't')[0];
    if (tEl) return tEl.textContent || '';
    const vEl = cEl.getElementsByTagNameNS(ns, 'v')[0];
    return vEl ? (vEl.textContent || '') : '';
  }

  function setWorksheetCellInlineText(doc, ns, cEl, text) {
    while (cEl.firstChild) cEl.removeChild(cEl.firstChild);
    if (text === '' || text === null || text === undefined) {
      cEl.removeAttribute('t');
      return;
    }
    cEl.setAttribute('t', 'inlineStr');
    const isEl = doc.createElementNS(ns, 'is');
    const tEl = doc.createElementNS(ns, 't');
    if (/^\s|\s$|\n/.test(String(text))) tEl.setAttribute('xml:space', 'preserve');
    tEl.textContent = String(text);
    isEl.appendChild(tEl);
    cEl.appendChild(isEl);
  }

  function mapHeaderToFieldKey(headerNorm) {
    if (!headerNorm) return '';
    if (['NO', '번호', '순번'].includes(headerNorm)) return 'no';
    if (['작업반', '품목그룹', '공정구분'].includes(headerNorm)) return 'processType';
    if (['제품코드', '품목코드', '코드'].includes(headerNorm)) return 'code';
    if (['완료일자', '일자', '발생일', '날짜'].includes(headerNorm)) return 'actualDate';
    if (['LOTNO.', 'LOTNO', 'LOT번호', '로트번호'].includes(headerNorm)) return 'lotNo';
    if (['제품명', '품목명', '품명'].includes(headerNorm)) return 'name';
    if (['규격', '모델/규격'].includes(headerNorm)) return 'spec';
    if (['생산수량'].includes(headerNorm)) return 'prodQty';
    if (['투입수량', '로트수량'].includes(headerNorm)) return 'inputQty';
    if (['불량수량'].includes(headerNorm)) return 'defectQty';
    if (['불량률', '불량율'].includes(headerNorm)) return 'defectRate';
    if (['자품목코드', '부품코드', 'PBA코드'].includes(headerNorm)) return 'pbaCode';
    if (['자품목', '자품목명', '자품목규격', '부품명', 'PBA규격'].includes(headerNorm)) return 'pbaSpec';
    if (['불량명'].includes(headerNorm)) return 'defectName';
    if (['불량현상'].includes(headerNorm)) return 'defectSymptom';
    if (['원인', '불량원인'].includes(headerNorm)) return 'cause';
    if (['대책', '조치', '조치내용', '개선대책', '처리방안'].includes(headerNorm)) return 'action';
    if (['내외작구분', '구분'].includes(headerNorm)) return 'inputMode';
    if (['비고'].includes(headerNorm)) return 'remark';
    return '';
  }

  function colLetterToNum(colStr) {
    let n = 0;
    const s = String(colStr || '').trim().toUpperCase();
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (code >= 65 && code <= 90) n = n * 26 + (code - 64);
    }
    return n;
  }

  function applyHiddenColumnsToWorksheet(doc, ns, sheetData, hiddenCols = []) {
    if (!Array.isArray(hiddenCols) || hiddenCols.length === 0) return;
    const hiddenSet = new Set(hiddenCols.map(colLetterToNum).filter(n => n > 0));
    if (hiddenSet.size === 0) return;

    let colsEl = doc.getElementsByTagNameNS(ns, 'cols')[0];
    if (!colsEl) {
      colsEl = doc.createElementNS(ns, 'cols');
      doc.documentElement.insertBefore(colsEl, sheetData);
    }

    const existingCols = Array.from(colsEl.getElementsByTagNameNS(ns, 'col'));
    const newColNodes = [];
    const covered = new Set();

    existingCols.forEach(c => {
      const min = parseInt(c.getAttribute('min') || '0', 10);
      const max = parseInt(c.getAttribute('max') || String(min), 10);
      if (!min || max < min) {
        newColNodes.push(c);
        return;
      }
      let intersects = false;
      for (let k = min; k <= max; k++) {
        if (hiddenSet.has(k)) { intersects = true; break; }
      }
      if (!intersects) {
        for (let k = min; k <= max; k++) covered.add(k);
        newColNodes.push(c);
        return;
      }
      for (let k = min; k <= max; k++) {
        covered.add(k);
        const clone = c.cloneNode(true);
        clone.setAttribute('min', String(k));
        clone.setAttribute('max', String(k));
        if (hiddenSet.has(k)) clone.setAttribute('hidden', '1');
        newColNodes.push(clone);
      }
    });

    hiddenSet.forEach(k => {
      if (!covered.has(k)) {
        const c = doc.createElementNS(ns, 'col');
        c.setAttribute('min', String(k));
        c.setAttribute('max', String(k));
        c.setAttribute('width', '10');
        c.setAttribute('hidden', '1');
        newColNodes.push(c);
      }
    });

    newColNodes.sort((a, b) => parseInt(a.getAttribute('min') || '0', 10) - parseInt(b.getAttribute('min') || '0', 10));
    while (colsEl.firstChild) colsEl.removeChild(colsEl.firstChild);
    newColNodes.forEach(n => colsEl.appendChild(n));
  }

  function patchMonthlyWorksheetXml(xmlStr, monthRows, yearNum, monthNum, sharedStrings = [], options = {}) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlStr, 'application/xml');
    const ns = doc.documentElement.namespaceURI || 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const sheetData = doc.getElementsByTagNameNS(ns, 'sheetData')[0];
    if (!sheetData) return xmlStr;

    if (options && Array.isArray(options.hiddenCols) && options.hiddenCols.length > 0) {
      applyHiddenColumnsToWorksheet(doc, ns, sheetData, options.hiddenCols);
    }

    const allRows = Array.from(sheetData.getElementsByTagNameNS(ns, 'row'));
    let headerRowNum = 3;
    let headerRowEl = null;
    for (const r of allRows) {
      const cellTexts = Array.from(r.getElementsByTagNameNS(ns, 'c')).map(c =>
        normHeaderText(getWorksheetCellText(c, ns, sharedStrings))
      );
      if (
        cellTexts.some(t => t === '제품코드' || t === '품목코드') &&
        cellTexts.some(t => t === '불량명' || t === '불량현상' || t === '불량수량')
      ) {
        headerRowNum = parseInt(r.getAttribute('r'), 10) || 3;
        headerRowEl = r;
        break;
      }
    }
    const startRowNum = headerRowNum + 1;

    // 기존 제목 행의 [ YYYY년   MM월 ] 갱신 (sharedStrings 포함, 없으면 A2 셀 갱신)
    const monthTitleText = `[ ${yearNum}년   ${String(monthNum).padStart(2, '0')}월 ]`;
    let titleUpdated = false;
    let a1Cell = null;
    let a2Cell = null;
    allRows.forEach(r => {
      const rNum = parseInt(r.getAttribute('r'), 10);
      if (rNum < headerRowNum) {
        Array.from(r.getElementsByTagNameNS(ns, 'c')).forEach(c => {
          const refUpper = (c.getAttribute('r') || '').toUpperCase();
          if (refUpper === 'A1') a1Cell = c;
          if (refUpper === 'A2') a2Cell = c;
          const txt = getWorksheetCellText(c, ns, sharedStrings);
          if (/\d{4}\s*년/.test(txt)) {
            setWorksheetCellInlineText(doc, ns, c, monthTitleText);
            titleUpdated = true;
          }
        });
      }
    });
    if (options && options.sheetTitle && a1Cell) {
      setWorksheetCellInlineText(doc, ns, a1Cell, options.sheetTitle);
    }
    if (!titleUpdated && a2Cell) {
      setWorksheetCellInlineText(doc, ns, a2Cell, monthTitleText);
    }

    // 헤더명 기반 열 매핑 구성 (헤더를 찾지 못하면 기본 A~P 매핑 사용)
    const defaultCols = [
      { col: 'A', field: 'no' },
      { col: 'B', field: 'code' },
      { col: 'C', field: 'actualDate' },
      { col: 'D', field: 'lotNo' },
      { col: 'E', field: 'name' },
      { col: 'F', field: 'spec' },
      { col: 'G', field: 'prodQty' },
      { col: 'H', field: 'inputQty' },
      { col: 'I', field: 'defectQty' },
      { col: 'J', field: 'defectRate' },
      { col: 'K', field: 'pbaCode' },
      { col: 'L', field: 'pbaSpec' },
      { col: 'M', field: 'defectName' },
      { col: 'N', field: 'defectSymptom' },
      { col: 'O', field: 'cause' },
      { col: 'P', field: 'action' }
    ];

    let mappedCols = [];
    if (headerRowEl) {
      Array.from(headerRowEl.getElementsByTagNameNS(ns, 'c')).forEach(c => {
        const ref = c.getAttribute('r') || '';
        const col = ref.replace(/\d+/g, '');
        if (!col) return;
        const hNorm = normHeaderText(getWorksheetCellText(c, ns, sharedStrings));
        const field = mapHeaderToFieldKey(hNorm);
        if (field === 'action' && options && options.actionHeaderLabel) {
          setWorksheetCellInlineText(doc, ns, c, options.actionHeaderLabel);
        }
        mappedCols.push({ col, field });
      });
    }
    if (!mappedCols.some(m => m.field === 'code' || m.field === 'name' || m.field === 'defectName')) {
      mappedCols = defaultCols;
    }

    // 템플릿 데이터 첫 행(startRowNum)에서 열별 스타일(s) 추출
    const colStyles = {};
    let templateRowHeight = '';
    const sampleRow = allRows.find(r => parseInt(r.getAttribute('r'), 10) === startRowNum);
    if (sampleRow) {
      templateRowHeight = sampleRow.getAttribute('ht') || '';
      Array.from(sampleRow.getElementsByTagNameNS(ns, 'c')).forEach(c => {
        const ref = c.getAttribute('r') || '';
        const col = ref.replace(/\d+/g, '');
        const s = c.getAttribute('s');
        if (col && s) colStyles[col] = s;
      });
    }

    // 기존 데이터 행(>= startRowNum) 제거 후 월별 데이터로 채움
    allRows.forEach(r => {
      const rNum = parseInt(r.getAttribute('r'), 10);
      if (rNum >= startRowNum) sheetData.removeChild(r);
    });

    const createCell = (col, rowNum, val, isNum = false) => {
      const c = doc.createElementNS(ns, 'c');
      c.setAttribute('r', `${col}${rowNum}`);
      if (colStyles[col]) c.setAttribute('s', colStyles[col]);
      if (val === '' || val === null || val === undefined) return c;
      if (isNum && Number.isFinite(Number(val))) {
        const vEl = doc.createElementNS(ns, 'v');
        vEl.textContent = String(Number(val));
        c.appendChild(vEl);
      } else {
        setWorksheetCellInlineText(doc, ns, c, String(val));
      }
      return c;
    };

    monthRows.forEach((item, idx) => {
      const rNum = startRowNum + idx;
      const rowEl = doc.createElementNS(ns, 'row');
      rowEl.setAttribute('r', String(rNum));
      if (templateRowHeight) {
        rowEl.setAttribute('ht', templateRowHeight);
        rowEl.setAttribute('customHeight', '1');
      }
      const pQty = safeInt(item.prodQty);
      const iQty = safeInt(item.inputQty);
      const dQty = safeInt(item.defectQty);
      const rateNum = iQty > 0 ? (dQty / iQty) : 0;

      const resolved = mappedCols.map((m) => {
        switch (m.field) {
          case 'no': return [idx + 1, true];
          case 'processType': return [item.processType || '', false];
          case 'code': return [item.code || '', false];
          case 'actualDate': return [item.actualDate ? toExcelSerialDate(item.actualDate) : '', true];
          case 'lotNo': return [item.lotNo || '', false];
          case 'name': return [item.name || '', false];
          case 'spec': return [item.spec || '', false];
          case 'prodQty': return [pQty, true];
          case 'inputQty': return [iQty, true];
          case 'defectQty': return [dQty, true];
          case 'defectRate': return [rateNum, true];
          case 'pbaCode': return [item.pbaCode || '', false];
          case 'pbaSpec': return [item.pbaSpec || '', false];
          case 'defectName': return [item.defectName || '', false];
          case 'defectSymptom': return ['__PENDING_LEFT__', false];
          case 'cause': return [item.cause || '', false];
          case 'action': return [item.action || '', false];
          case 'inputMode': return [item.inputMode || '', false];
          case 'remark': return [item.remark || '', false];
          default: return ['', false];
        }
      });

      // 불량현상은 왼쪽 셀이 비어있지 않으면 "동작불량"으로 채움
      mappedCols.forEach((m, cIdx) => {
        if (m.field === 'defectSymptom') {
          const leftVal = cIdx > 0 ? resolved[cIdx - 1][0] : (item.defectName || '');
          resolved[cIdx] = [String(leftVal ?? '').trim() !== '' ? '동작불량' : '', false];
        }
        rowEl.appendChild(createCell(m.col, rNum, resolved[cIdx][0], resolved[cIdx][1]));
      });
      sheetData.appendChild(rowEl);
    });

    return new XMLSerializer().serializeToString(doc);
  }

  async function exportMonthlyExcelWithRows(byMonth, yearFilter, filePrefix, toastLabel, options = {}) {
    const tplB64 = localStorage.getItem(LS_KEYS.TPL_B64);
    if (tplB64 && root.XLSXEngine && typeof root.XLSXEngine.readZipEntries === 'function') {
      try {
        const bin = atob(tplB64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

        const zipEntries = await root.XLSXEngine.readZipEntries(bytes.buffer);
        const dec = new TextDecoder();
        const enc = new TextEncoder();

        let sharedStrings = [];
        if (zipEntries['xl/sharedStrings.xml'] && typeof root.XLSXEngine.parseSharedStrings === 'function') {
          const ssXml = dec.decode(await decompressZipEntryBytes(zipEntries['xl/sharedStrings.xml']));
          sharedStrings = root.XLSXEngine.parseSharedStrings(ssXml);
        }

        const wbEnt = zipEntries['xl/workbook.xml'];
        const relEnt = zipEntries['xl/_rels/workbook.xml.rels'];
        const ctEnt = zipEntries['[Content_Types].xml'];
        const wbXml = dec.decode(await decompressZipEntryBytes(wbEnt));
        const relXml = dec.decode(await decompressZipEntryBytes(relEnt));

        const parser = new DOMParser();
        const wbDoc = parser.parseFromString(wbXml, 'application/xml');
        const relDoc = parser.parseFromString(relXml, 'application/xml');
        const relMap = new Map();
        Array.from(relDoc.getElementsByTagName('Relationship')).forEach(rel => {
          relMap.set(rel.getAttribute('Id'), rel.getAttribute('Target'));
        });

        const sheetNodes = Array.from(wbDoc.getElementsByTagName('sheet'));
        const sheetPathToMonth = new Map();
        sheetNodes.forEach(s => {
          const title = String(s.getAttribute('name') || '').trim();
          const mMatch = title.match(/^(\d{1,2})월$/);
          if (!mMatch) return;
          const rId = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
          const target = relMap.get(rId);
          if (target) {
            const cleanTarget = target.replace(/^\/+/, '');
            const fullPath = cleanTarget.startsWith('xl/') ? cleanTarget : `xl/${cleanTarget}`;
            sheetPathToMonth.set(fullPath, Number(mMatch[1]));
          }
        });

        const hasAll12Sheets = sheetPathToMonth.size >= 12;
        const outEntries = [];

        if (hasAll12Sheets) {
          for (const [name, ent] of Object.entries(zipEntries)) {
            if (name === 'xl/calcChain.xml') continue;
            const rawBytes = await decompressZipEntryBytes(ent);
            if (sheetPathToMonth.has(name)) {
              const mNum = sheetPathToMonth.get(name);
              const mKey = String(mNum).padStart(2, '0');
              const patchedXml = patchMonthlyWorksheetXml(dec.decode(rawBytes), byMonth.get(mKey) || [], yearFilter, mNum, sharedStrings, options);
              outEntries.push({ name, bytes: enc.encode(patchedXml) });
            } else {
              outEntries.push({ name, bytes: rawBytes });
            }
          }
        } else {
          // 단일 시트(또는 12개월 미만) 양식을 1월~12월 시트로 복제하여 생성
          const baseSheetEl = sheetNodes.find(s => /^1월$/.test(String(s.getAttribute('name') || '').trim())) || sheetNodes[0];
          const baseRId = baseSheetEl?.getAttribute('r:id') || baseSheetEl?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
          const baseTarget = relMap.get(baseRId) || 'worksheets/sheet1.xml';
          const cleanBase = baseTarget.replace(/^\.\//, '').replace(/^\/+/, '');
          const basePath = cleanBase.startsWith('xl/') ? cleanBase : `xl/${cleanBase}`;
          const tplSheetXml = dec.decode(await decompressZipEntryBytes(zipEntries[basePath]));

          const baseFileName = basePath.split('/').pop();
          const baseSheetRelsPath = `xl/worksheets/_rels/${baseFileName}.rels`;
          const baseSheetRelsBytes = zipEntries[baseSheetRelsPath]
            ? await decompressZipEntryBytes(zipEntries[baseSheetRelsPath])
            : null;

          // workbook.xml의 <sheets> 재구성
          const wbNs = wbDoc.documentElement.namespaceURI || 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
          const relNsAttr = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
          const sheetsContainer = wbDoc.getElementsByTagName('sheets')[0];
          while (sheetsContainer.firstChild) sheetsContainer.removeChild(sheetsContainer.firstChild);

          // workbook.xml.rels의 기존 worksheet 관계 제거 후 1~12월 추가
          const relRoot = relDoc.documentElement;
          const relNs = relRoot.namespaceURI || 'http://schemas.openxmlformats.org/package/2006/relationships';
          Array.from(relDoc.getElementsByTagName('Relationship')).forEach(rel => {
            if ((rel.getAttribute('Type') || '').endsWith('/worksheet')) {
              relRoot.removeChild(rel);
            }
          });

          // definedNames의 localSheetId 충돌 방지
          const definedNames = wbDoc.getElementsByTagName('definedNames')[0];
          if (definedNames) {
            while (definedNames.firstChild) definedNames.removeChild(definedNames.firstChild);
          }

          for (let m = 1; m <= 12; m++) {
            const rId = `rIdNcrSheet${m}`;
            const shEl = wbDoc.createElementNS(wbNs, 'sheet');
            shEl.setAttribute('name', `${m}월`);
            shEl.setAttribute('sheetId', String(m));
            shEl.setAttributeNS(relNsAttr, 'r:id', rId);
            sheetsContainer.appendChild(shEl);

            const rEl = relDoc.createElementNS(relNs, 'Relationship');
            rEl.setAttribute('Id', rId);
            rEl.setAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet');
            rEl.setAttribute('Target', `worksheets/sheet${m}.xml`);
            relRoot.appendChild(rEl);
          }

          const newWbXml = new XMLSerializer().serializeToString(wbDoc);
          const newRelXml = new XMLSerializer().serializeToString(relDoc);

          // [Content_Types].xml 갱신
          let newCtXml = null;
          if (ctEnt) {
            const ctXml = dec.decode(await decompressZipEntryBytes(ctEnt));
            const ctDoc = parser.parseFromString(ctXml, 'application/xml');
            const ctRoot = ctDoc.documentElement;
            const ctNs = ctRoot.namespaceURI || 'http://schemas.openxmlformats.org/package/2006/content-types';
            Array.from(ctDoc.getElementsByTagName('Override')).forEach(ov => {
              const pn = ov.getAttribute('PartName') || '';
              if (/^\/xl\/worksheets\/sheet\d+\.xml$/i.test(pn) || pn === '/xl/calcChain.xml') {
                ctRoot.removeChild(ov);
              }
            });
            for (let m = 1; m <= 12; m++) {
              const ov = ctDoc.createElementNS(ctNs, 'Override');
              ov.setAttribute('PartName', `/xl/worksheets/sheet${m}.xml`);
              ov.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml');
              ctRoot.appendChild(ov);
            }
            newCtXml = new XMLSerializer().serializeToString(ctDoc);
          }

          for (const [name, ent] of Object.entries(zipEntries)) {
            if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(name)) continue;
            if (/^xl\/worksheets\/_rels\/sheet\d+\.xml\.rels$/i.test(name)) continue;
            if (name === 'xl/calcChain.xml') continue;
            if (name === 'xl/workbook.xml') {
              outEntries.push({ name, bytes: enc.encode(newWbXml) });
            } else if (name === 'xl/_rels/workbook.xml.rels') {
              outEntries.push({ name, bytes: enc.encode(newRelXml) });
            } else if (name === '[Content_Types].xml' && newCtXml) {
              outEntries.push({ name, bytes: enc.encode(newCtXml) });
            } else {
              outEntries.push({ name, bytes: await decompressZipEntryBytes(ent) });
            }
          }

          for (let m = 1; m <= 12; m++) {
            const mKey = String(m).padStart(2, '0');
            const patchedXml = patchMonthlyWorksheetXml(tplSheetXml, byMonth.get(mKey) || [], yearFilter, m, sharedStrings, options);
            outEntries.push({ name: `xl/worksheets/sheet${m}.xml`, bytes: enc.encode(patchedXml) });
            if (baseSheetRelsBytes) {
              outEntries.push({ name: `xl/worksheets/_rels/sheet${m}.xml.rels`, bytes: baseSheetRelsBytes });
            }
          }
        }

        const blob = await buildZipBlobFromEntries(outEntries);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${filePrefix}_${yearFilter}년.xlsx`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        if (typeof root.showToast === 'function') root.showToast(toastLabel);
        return true;
      } catch (err) {
        console.error('원본 양식 엑셀 패치 실패:', err);
        if (typeof root.showToast === 'function') root.showToast('원본 양식 처리 중 오류가 발생해 기본 시트로 내보냅니다.');
      }
    }
    return false;
  }

  async function exportMonthlyExcel() {
    const yearFilter = ncrState.yearFilter === 'ALL' ? String(new Date().getFullYear()) : ncrState.yearFilter;
    const yearRows = ncrState.rows.filter(r => {
      const y = String(r.year || (r.actualDate || '').slice(0, 4) || '');
      return y === yearFilter;
    });

    const byMonth = new Map();
    for (let m = 1; m <= 12; m++) byMonth.set(String(m).padStart(2, '0'), []);
    yearRows.forEach(r => {
      const m = String(r.month || (r.actualDate || '').slice(5, 7) || '01').padStart(2, '0');
      if (byMonth.has(m)) byMonth.get(m).push(r);
    });

    const exportedTpl = await exportMonthlyExcelWithRows(
      byMonth,
      yearFilter,
      '부적합관리대장',
      `원본 서식을 유지하여 ${yearFilter}년 월별 엑셀을 저장했습니다.`,
      { sheetTitle: '부적합품 관리대장', actionHeaderLabel: '대책', hiddenCols: ['B', 'F', 'K', 'L'] }
    );
    if (exportedTpl) return;

    // 양식 미등록 시 기본 다중 월별 시트 내보내기
    if (root.XLSXEngine && typeof root.XLSXEngine.exportMultiSheetWorkbook === 'function') {
      const headers = [['No', '제품코드', '완료일자', 'LOT NO.', '제품명', '규격', '생산수량', '투입수량', '불량수량', '불량률', '자품목코드', '자품목', '불량명', '불량현상', '원인', '대책']];
      const sheets = [];
      for (let m = 1; m <= 12; m++) {
        const mKey = String(m).padStart(2, '0');
        const list = byMonth.get(mKey) || [];
        const rows = list.map((r, i) => [
          i + 1, r.code || '', r.actualDate || '', r.lotNo || '', r.name || '', r.spec || '',
          safeInt(r.prodQty), safeInt(r.inputQty), safeInt(r.defectQty), formatDefectRate(safeInt(r.defectQty), safeInt(r.inputQty)),
          r.pbaCode || '', r.pbaSpec || '', r.defectName || '',
          String(r.defectName || '').trim() !== '' ? '동작불량' : '',
          r.cause || '', r.action || ''
        ]);
        sheets.push({ name: `${m}월`, headers, rows });
      }
      root.XLSXEngine.exportMultiSheetWorkbook(sheets, `부적합관리대장_${yearFilter}년.xls`);
      return;
    }

    if (typeof root.showToast === 'function') {
      root.showToast('엑셀 엔진(XLSXEngine)이 로드되지 않았습니다. 새로고침(Ctrl+F5) 후 다시 시도해 주세요.');
    }
  }

  async function exportCombinedMonthlyExcel() {
    const yearFilter = ncrState.yearFilter === 'ALL' ? String(new Date().getFullYear()) : ncrState.yearFilter;
    const lsMod = root.LotShipmentModule;
    if (lsMod && typeof lsMod.isDbLoaded === 'function' && !lsMod.isDbLoaded() && typeof lsMod.loadFromDb === 'function') {
      await lsMod.loadFromDb(false);
    }
    const rawProd = lsMod && typeof lsMod.getProdRows === 'function' ? lsMod.getProdRows() : [];
    const prodList = rawProd.filter(p => {
      if (!p) return false;
      const code = String(p.code || '').trim();
      const y = String(p.date || '').slice(0, 4);
      return /^P/i.test(code) && y === yearFilter;
    });

    if (prodList.length === 0) {
      if (typeof root.showToast === 'function') {
        root.showToast(`${yearFilter}년 LOT생산실적(P코드) 데이터가 없습니다. 로트출하관리대장에서 LOT생산실적을 먼저 첨부해 주세요.`);
      }
      return;
    }

    const yearNcrRows = ncrState.rows.filter(r => {
      const y = String(r.year || (r.actualDate || '').slice(0, 4) || '');
      return y === yearFilter;
    });

    const ncrByCodeLot = new Map();
    yearNcrRows.forEach(r => {
      const c = String(r.code || '').trim().toUpperCase();
      const l = String(r.lotNo || '').trim().toUpperCase();
      if (!c || !l) return;
      const k = `${c}||${l}`;
      if (!ncrByCodeLot.has(k)) ncrByCodeLot.set(k, []);
      ncrByCodeLot.get(k).push(r);
    });

    const matchedNcrIds = new Set();
    const byMonth = new Map();
    for (let m = 1; m <= 12; m++) byMonth.set(String(m).padStart(2, '0'), []);

    const sortedProd = [...prodList].sort((a, b) => {
      const dCmp = String(a.date || '').localeCompare(String(b.date || ''));
      if (dCmp !== 0) return dCmp;
      const cCmp = String(a.code || '').localeCompare(String(b.code || ''));
      if (cCmp !== 0) return cCmp;
      return String(a.lot || '').localeCompare(String(b.lot || ''), 'ko', { numeric: true });
    });

    sortedProd.forEach(p => {
      const mKey = String(p.date || '').slice(5, 7);
      if (!byMonth.has(mKey)) return;
      const code = String(p.code || '').trim();
      const lot = String(p.lot || '').trim();
      const pQty = Math.max(0, safeInt(p.qty));
      const mItem = findMasterItemByCode(code);
      const dispName = (mItem && typeof root.getDisplayItemName === 'function' ? root.getDisplayItemName(mItem) : '') || p.name || mItem?.name || '';
      const dispSpec = p.spec || mItem?.spec || '';

      const key = `${code.toUpperCase()}||${lot.toUpperCase()}`;
      const matched = ncrByCodeLot.get(key) || [];

      if (matched.length === 0) {
        byMonth.get(mKey).push({
          code,
          actualDate: p.date || '',
          lotNo: lot,
          name: dispName,
          spec: dispSpec,
          prodQty: pQty,
          inputQty: pQty,
          defectQty: 0,
          pbaCode: '',
          pbaSpec: '',
          defectName: '',
          cause: '',
          action: '',
          inputMode: '',
          remark: ''
        });
      } else {
        matched.forEach(ncr => matchedNcrIds.add(ncr.id));
        const mergeFieldLines = (vals, numbered = true) => {
          const clean = vals.map(v => String(v || '').trim()).filter(Boolean);
          if (clean.length === 0) return '';
          const uniq = Array.from(new Set(clean));
          if (uniq.length === 1) return uniq[0];
          return numbered ? clean.map((v, i) => `${i + 1}. ${v}`).join('\n') : uniq.join(', ');
        };
        const first = matched[0];
        const sumDefect = matched.reduce((s, x) => s + Math.max(0, safeInt(x.defectQty)), 0);
        const isRecv1 = isReceiverUnitLot(code, first.processType || mItem?.group, dispName, pQty);
        const dQty = isRecv1 ? (sumDefect > 0 ? 1 : 0) : sumDefect;
        const iQty = isRecv1 ? pQty : (pQty + dQty);

        byMonth.get(mKey).push({
          code,
          actualDate: p.date || first.actualDate || '',
          lotNo: lot,
          name: first.name || dispName,
          spec: first.spec || dispSpec,
          prodQty: pQty,
          inputQty: iQty,
          defectQty: dQty,
          pbaCode: mergeFieldLines(matched.map(x => x.pbaCode), true),
          pbaSpec: mergeFieldLines(matched.map(x => x.pbaSpec), true),
          defectName: mergeFieldLines(matched.map(x => x.defectName), false),
          cause: mergeFieldLines(matched.map(x => x.cause), true),
          action: mergeFieldLines(matched.map(x => x.action), true),
          inputMode: mergeFieldLines(matched.map(x => x.inputMode), false),
          remark: mergeFieldLines(matched.map(x => x.remark), false)
        });
      }
    });

    const unmatchedGroups = new Map();
    yearNcrRows.forEach(ncr => {
      if (matchedNcrIds.has(ncr.id)) return;
      if (!/^P/i.test(String(ncr.code || '').trim())) return;
      const gKey = ncr.lotGroupId ? `grp:${ncr.lotGroupId}` : `row:${ncr.id}`;
      if (!unmatchedGroups.has(gKey)) unmatchedGroups.set(gKey, []);
      unmatchedGroups.get(gKey).push(ncr);
    });
    unmatchedGroups.forEach(grpRows => {
      const first = grpRows[0];
      const mKey = String(first.month || (first.actualDate || '').slice(5, 7) || '01').padStart(2, '0');
      if (!byMonth.has(mKey)) return;
      if (grpRows.length === 1) {
        byMonth.get(mKey).push(first);
        return;
      }
      const mergeFieldLines = (vals, numbered = true) => {
        const clean = vals.map(v => String(v || '').trim()).filter(Boolean);
        if (clean.length === 0) return '';
        const uniq = Array.from(new Set(clean));
        if (uniq.length === 1) return uniq[0];
        return numbered ? clean.map((v, i) => `${i + 1}. ${v}`).join('\n') : uniq.join(', ');
      };
      const pQty = Math.max(0, safeInt(first.prodQty));
      const sumDefect = grpRows.reduce((s, x) => s + Math.max(0, safeInt(x.defectQty)), 0);
      const isRecv1 = isReceiverUnitLot(first.code, first.processType, first.name, pQty);
      const dQty = isRecv1 ? (sumDefect > 0 ? 1 : 0) : sumDefect;
      const iQty = isRecv1 ? pQty : Math.max(safeInt(first.inputQty), pQty + dQty);
      byMonth.get(mKey).push({
        ...first,
        prodQty: pQty,
        inputQty: iQty,
        defectQty: dQty,
        pbaCode: mergeFieldLines(grpRows.map(x => x.pbaCode), true),
        pbaSpec: mergeFieldLines(grpRows.map(x => x.pbaSpec), true),
        defectName: mergeFieldLines(grpRows.map(x => x.defectName), false),
        cause: mergeFieldLines(grpRows.map(x => x.cause), true),
        action: mergeFieldLines(grpRows.map(x => x.action), true),
        inputMode: mergeFieldLines(grpRows.map(x => x.inputMode), false),
        remark: mergeFieldLines(grpRows.map(x => x.remark), false)
      });
    });

    const exportedTpl = await exportMonthlyExcelWithRows(
      byMonth,
      yearFilter,
      '공정검사관리대장',
      `${yearFilter}년 LOT생산실적(P코드) + 부적합 통합 엑셀을 저장했습니다.`,
      { sheetTitle: '공정검사 관리대장', actionHeaderLabel: '처리방안', hiddenCols: ['B', 'K', 'L'] }
    );
    if (exportedTpl) return;

    if (root.XLSXEngine && typeof root.XLSXEngine.exportMultiSheetWorkbook === 'function') {
      const headers = [['No', '품목코드', '완료일자', 'LOT NO.', '제품명', '모델/규격', '생산수량', '투입수량', '불량수량', '불량률', '자품목코드', '자품목', '불량명', '불량현상', '처리방안', '내외작 구분']];
      const sheets = [];
      for (let m = 1; m <= 12; m++) {
        const mKey = String(m).padStart(2, '0');
        const list = byMonth.get(mKey) || [];
        const rows = list.map((r, i) => [
          i + 1, r.code || '', r.actualDate || '', r.lotNo || '', r.name || '', r.spec || '',
          safeInt(r.prodQty), safeInt(r.inputQty), safeInt(r.defectQty),
          safeInt(r.inputQty) > 0 && safeInt(r.defectQty) > 0 ? formatDefectRate(safeInt(r.defectQty), safeInt(r.inputQty)) : '0%',
          r.pbaCode || '', r.pbaSpec || '', r.defectName || '',
          String(r.defectName || '').trim() !== '' ? '동작불량' : '',
          r.action || r.cause || '', r.inputMode || ''
        ]);
        sheets.push({ name: `${m}월`, headers, rows });
      }
      root.XLSXEngine.exportMultiSheetWorkbook(sheets, `공정검사관리대장_${yearFilter}년.xls`);
      if (typeof root.showToast === 'function') {
        root.showToast(`${yearFilter}년 LOT생산실적(P코드) + 부적합 통합 엑셀을 저장했습니다.`);
      }
      return;
    }

    if (typeof root.showToast === 'function') {
      root.showToast('엑셀 엔진(XLSXEngine)이 로드되지 않았습니다. 새로고침(Ctrl+F5) 후 다시 시도해 주세요.');
    }
  }

  function initEvents() {
    if (ncrState.initialized) return;
    ncrState.initialized = true;
    loadLocal();

    document.getElementById('ncr-subtab-group')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ncr-subtab]');
      if (!btn) return;
      ncrState.subtab = btn.dataset.ncrSubtab;
      renderAll();
    });

    document.getElementById('ncr-year-filter')?.addEventListener('change', (e) => {
      ncrState.yearFilter = e.target.value;
      ncrState.currentPage = 1;
      renderAll();
    });
    document.getElementById('ncr-month-filter')?.addEventListener('change', (e) => {
      ncrState.monthFilter = e.target.value;
      ncrState.currentPage = 1;
      renderAll();
    });
    document.getElementById('ncr-proc-filter')?.addEventListener('change', (e) => {
      ncrState.procFilter = e.target.value;
      ncrState.currentPage = 1;
      renderAll();
    });
    document.getElementById('ncr-search-input')?.addEventListener('input', (e) => {
      ncrState.searchQuery = e.target.value || '';
      ncrState.currentPage = 1;
      renderAll();
    });
    document.getElementById('ncr-row-limit')?.addEventListener('change', (e) => {
      const v = e.target.value;
      ncrState.pageSize = v === 'ALL' ? 'ALL' : (parseInt(v, 10) || 50);
      ncrState.currentPage = 1;
      renderLedger();
    });
    document.getElementById('ncr-page-btns')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.ncr-page-btn');
      if (!btn || btn.disabled) return;
      const p = parseInt(btn.dataset.page, 10);
      if (Number.isFinite(p) && p >= 1) {
        ncrState.currentPage = p;
        renderLedger();
      }
    });
    document.getElementById('ncr-bom-search')?.addEventListener('input', (e) => {
      ncrState.bomSearch = e.target.value || '';
      renderBom();
    });

    document.getElementById('btn-ncr-add')?.addEventListener('click', () => {
      let dateStr = normalizeDateYMD('');
      const fy = ncrState.filterYear && ncrState.filterYear !== 'ALL' ? String(ncrState.filterYear) : '';
      const fm = ncrState.filterMonth && ncrState.filterMonth !== 'ALL' ? String(ncrState.filterMonth).padStart(2, '0') : '';
      if (fy && dateStr.slice(0, 4) !== fy) {
        dateStr = `${fy}-${fm || dateStr.slice(5, 7)}-${dateStr.slice(8, 10)}`;
      } else if (fm && dateStr.slice(5, 7) !== fm) {
        dateStr = `${dateStr.slice(0, 4)}-${fm}-01`;
      }
      const procVal = ncrState.filterProc && ncrState.filterProc !== 'ALL' ? ncrState.filterProc : '감지기반';
      ncrState.rows.unshift({
        id: `ncr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        year: dateStr.slice(0, 4),
        month: dateStr.slice(5, 7),
        yearMonth: `${dateStr.slice(0, 4)}. ${dateStr.slice(5, 7)}`,
        actualDate: dateStr,
        processType: procVal,
        manualItemGroup: false,
        lotNo: '',
        code: '',
        name: '',
        spec: '',
        prodQty: 0,
        inputQty: 0,
        defectQty: 1,
        defectName: '동작이상',
        action: '',
        inputMode: '',
        pbaBomId: '',
        pbaCode: '',
        pbaSpec: '',
        cause: '',
        remark: ''
      });
      ncrState.currentPage = 1;
      saveLocal();
      renderAll();
      if (typeof root.showToast === 'function') root.showToast('새 부적합 행이 추가되었습니다.');
    });
    document.getElementById('btn-ncr-save-db')?.addEventListener('click', () => saveToDb(false));
    document.getElementById('btn-ncr-export-xlsx')?.addEventListener('click', exportMonthlyExcel);
    document.getElementById('btn-ncr-export-combined-xlsx')?.addEventListener('click', exportCombinedMonthlyExcel);

    document.getElementById('ncr-template-file-input')?.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 8192) {
          bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
        }
        localStorage.setItem(LS_KEYS.TPL_B64, btoa(bin));
        localStorage.setItem(LS_KEYS.TPL_NAME, file.name);
        renderAll();
        if (typeof root.showToast === 'function') root.showToast(`원본 양식(${file.name})이 등록되었습니다.`);
      } catch (err) {
        if (typeof root.showToast === 'function') root.showToast('양식 파일이 너무 크거나 읽을 수 없습니다.');
      }
      e.target.value = '';
    });

    document.getElementById('ncr-ledger-tbody')?.addEventListener('change', (e) => {
      const rowChk = e.target.closest('.ncr-row-chk');
      if (rowChk) {
        const id = rowChk.dataset.id;
        const r = id ? ncrState.rows.find(x => x && x.id === id) : null;
        if (r) {
          getGroupSiblings(r).forEach(s => {
            if (rowChk.checked) ncrState.selectedIds.add(s.id);
            else ncrState.selectedIds.delete(s.id);
          });
          renderLedger();
        }
        return;
      }

      const defectSel = e.target.closest('.ncr-inline-defect');
      if (defectSel) {
        const r = ncrState.rows.find(x => x.id === defectSel.dataset.id);
        if (!r) return;
        if (defectSel.value === '__ADD_DEFECT__') {
          const added = addCustomDefectName(prompt('추가할 불량명을 입력하세요:', '') || '');
          if (added) {
            r.defectName = added;
            saveToDb(true);
            renderLedger();
          } else {
            defectSel.value = r.defectName || '';
          }
          return;
        }
        r.defectName = defectSel.value;
        saveToDb(true);
        return;
      }

      const actionSel = e.target.closest('.ncr-inline-action');
      if (actionSel) {
        const r = ncrState.rows.find(x => x.id === actionSel.dataset.id);
        if (r) {
          if (isRowLocked(r)) {
            actionSel.value = r.action || '';
            return;
          }
          r.action = actionSel.value;
          saveToDb(true);
        }
        return;
      }

      const modeSel = e.target.closest('.ncr-inline-mode');
      if (modeSel) {
        const r = ncrState.rows.find(x => x.id === modeSel.dataset.id);
        if (r) {
          r.inputMode = modeSel.value;
          saveToDb(true);
        }
        return;
      }

      const txtInp = e.target.closest('.ncr-inline-text');
      if (txtInp) {
        const r = ncrState.rows.find(x => x.id === txtInp.dataset.id);
        const field = txtInp.dataset.field;
        if (r && field) {
          if (isRowLocked(r)) {
            txtInp.value = r[field] || '';
            return;
          }
          r[field] = txtInp.value.trim();
          saveToDb(true);
        }
      }
    });

    document.getElementById('ncr-ledger-tbody')?.addEventListener('click', (e) => {
      const pbaTrigger = e.target.closest('.ncr-pba-tree-trigger');
      if (pbaTrigger) {
        e.stopPropagation();
        openPbaTreePopover(pbaTrigger, pbaTrigger.dataset.id);
        return;
      }
      const editBtn = e.target.closest('.btn-ncr-edit');
      if (editBtn) {
        openEditModal(editBtn.dataset.id);
        return;
      }
      const delBtn = e.target.closest('.btn-ncr-del');
      if (delBtn) {
        if (!confirm('이 부적합 내역을 삭제하시겠습니까?')) return;
        ncrState.rows = ncrState.rows.filter(x => x.id !== delBtn.dataset.id);
        saveToDb(true);
        renderAll();
      }
    });

    let ctxRowId = '';
    const ctxMenu = document.getElementById('ncr-row-context-menu');
    const hoverTip = document.getElementById('ncr-row-hover-tooltip');
    const closeRowContextMenu = () => {
      if (ctxMenu) {
        ctxMenu.style.display = 'none';
        ctxMenu.classList.remove('is-open');
      }
      if (hoverTip) {
        hoverTip.style.display = 'none';
        hoverTip.classList.remove('is-ctx-docked');
      }
      ctxRowId = '';
    };

    function addChildPbaRow(baseRowId) {
      const baseIdx = ncrState.rows.findIndex(x => x.id === baseRowId);
      if (baseIdx < 0) return;
      const base = ncrState.rows[baseIdx];
      const groupId = base.lotGroupId || base.id;
      base.lotGroupId = groupId;

      let insertIdx = baseIdx;
      for (let i = baseIdx + 1; i < ncrState.rows.length; i++) {
        if (ncrState.rows[i].lotGroupId === groupId) insertIdx = i;
        else break;
      }

      const newRow = {
        id: `ncr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        lotGroupId: groupId,
        isChildPbaRow: true,
        done: false,
        year: base.year,
        month: base.month,
        yearMonth: base.yearMonth,
        actualDate: base.actualDate,
        processType: base.processType,
        manualItemGroup: base.manualItemGroup || false,
        lotNo: base.lotNo || '',
        site: base.site || '',
        code: base.code || '',
        name: base.name || '',
        spec: base.spec || '',
        prodQty: safeInt(base.prodQty),
        inputQty: safeInt(base.inputQty),
        defectQty: 1,
        pbaBomId: base.pbaBomId || '',
        pbaCode: '',
        pbaSpec: '',
        defectName: '동작이상',
        cause: '',
        action: '',
        inputMode: base.inputMode || '',
        remark: ''
      };
      ncrState.rows.splice(insertIdx + 1, 0, newRow);
      saveToDb(true);
      renderAll();
      if (typeof root.showToast === 'function') {
        root.showToast('같은 로트에 자품목 행을 추가했습니다.');
      }
    }

    const tbodyEl = document.getElementById('ncr-ledger-tbody');
    if (tbodyEl && hoverTip) {
      tbodyEl.addEventListener('mousemove', (e) => {
        if (ctxMenu && ctxMenu.style.display !== 'none') {
          return;
        }
        const tr = e.target.closest('tr[data-ncr-id]');
        if (!tr) {
          hoverTip.style.display = 'none';
          return;
        }
        const row = ncrState.rows.find(x => x.id === tr.dataset.ncrId);
        if (!row) {
          hoverTip.style.display = 'none';
          return;
        }
        const mItem = findMasterItemByCode(row.code);
        const dispName = (mItem && typeof root.getDisplayItemName === 'function' ? root.getDisplayItemName(mItem) : '') || row.name || mItem?.name || '-';
        const dispSpec = row.spec || mItem?.spec || '-';
        const linkedCert = findCertRowForNcr(row);
        const dispSite = row.site || linkedCert?.site || row.remark || '-';

        hoverTip.innerHTML = `
          <div class="doc-tt-row"><span class="doc-tt-lbl">품명</span><span class="doc-tt-val">${esc(dispName)}</span></div>
          <div class="doc-tt-row"><span class="doc-tt-lbl">규격</span><span class="doc-tt-val">${esc(dispSpec)}</span></div>
          <div class="doc-tt-row"><span class="doc-tt-lbl">현장명(비고)</span><span class="doc-tt-val">${esc(dispSite)}</span></div>
        `;
        hoverTip.style.display = 'block';
        const pad = 14;
        let x = e.clientX + pad;
        let y = e.clientY + pad;
        if (x + hoverTip.offsetWidth > window.innerWidth - 10) {
          x = Math.max(10, e.clientX - hoverTip.offsetWidth - pad);
        }
        if (y + hoverTip.offsetHeight > window.innerHeight - 10) {
          y = Math.max(10, e.clientY - hoverTip.offsetHeight - pad);
        }
        hoverTip.style.left = `${x}px`;
        hoverTip.style.top = `${y}px`;
      });

      tbodyEl.addEventListener('mouseleave', () => {
        if (ctxMenu && ctxMenu.style.display !== 'none') return;
        hoverTip.style.display = 'none';
      });
    }

    function confirmRowsByIds(ids) {
      const targetIds = expandIdsWithLotGroups(ids);
      let changed = 0;
      targetIds.forEach(id => {
        const r = ncrState.rows.find(x => x && x.id === id);
        if (!r || r.done) return;
        r.done = true;
        changed++;
      });
      if (changed > 0) {
        ncrState.selectedIds.clear();
        saveToDb(true);
        if (typeof root.appendAdminAuditLog === 'function') {
          root.appendAdminAuditLog('확정 처리', '부적합관리대장', `${changed}행 확정 처리`);
        }
        renderAll();
        if (typeof root.showToast === 'function') root.showToast('확정 처리했습니다.');
      }
    }

    function unconfirmOrUnlockRowsByIds(ids) {
      const targetIds = expandIdsWithLotGroups(ids);
      const isAdmin = isCurrentUserAdmin();
      let unlocked = 0;
      let blockedProd = 0;
      targetIds.forEach(id => {
        const r = ncrState.rows.find(x => x && x.id === id);
        if (!r) return;
        const prodComp = isProdCompletedRow(r);
        if (prodComp && !r.adminUnlocked) {
          if (!isAdmin) {
            blockedProd++;
            return;
          }
          r.adminUnlocked = true;
          r.done = false;
          unlocked++;
        } else if (r.done) {
          r.done = false;
          unlocked++;
        }
      });
      if (unlocked > 0) {
        ncrState.selectedIds.clear();
        saveToDb(true);
        if (typeof root.appendAdminAuditLog === 'function') {
          root.appendAdminAuditLog('잠금 해제', '부적합관리대장', `${unlocked}행 확정/잠금 해제`);
        }
        renderAll();
      }
      if (blockedProd > 0 && typeof root.showToast === 'function') {
        root.showToast('생산완료 잠금 항목은 관리자만 해제할 수 있습니다.');
      } else if (unlocked > 0 && typeof root.showToast === 'function') {
        root.showToast('확정/잠금을 해제했습니다.');
      }
    }

    function deleteCheckedRowsByIds(ids, expandGroups = true) {
      const targetIds = expandGroups ? expandIdsWithLotGroups(ids) : (Array.isArray(ids) ? ids : []);
      const isAdmin = isCurrentUserAdmin();
      const deletable = [];
      let blockedLocked = 0;
      targetIds.forEach(id => {
        const r = ncrState.rows.find(x => x && x.id === id);
        if (!r) return;
        const prodLocked = isProdCompletedRow(r) && !r.adminUnlocked;
        if (r.done || (prodLocked && !isAdmin)) {
          blockedLocked++;
          return;
        }
        deletable.push(id);
      });
      if (deletable.length === 0) {
        if (blockedLocked > 0 && typeof root.showToast === 'function') {
          root.showToast('확정 또는 생산완료 잠금된 행은 먼저 해제해야 삭제할 수 있습니다.');
        }
        return;
      }
      if (!confirm(`선택한 부적합 내역(${deletable.length}행)을 삭제하시겠습니까?${blockedLocked > 0 ? ` (잠금 ${blockedLocked}행 제외)` : ''}`)) return;
      const delSet = new Set(deletable);
      ncrState.rows = ncrState.rows.filter(x => !delSet.has(x.id));
      ncrState.selectedIds.clear();
      saveToDb(true);
      if (typeof root.appendAdminAuditLog === 'function') {
        root.appendAdminAuditLog('행 삭제', '부적합관리대장', `${deletable.length}행 삭제`);
      }
      renderAll();
      if (typeof root.showToast === 'function') root.showToast(`${deletable.length}행을 삭제했습니다.`);
    }

    document.getElementById('ncr-select-all-chk')?.addEventListener('change', (e) => {
      const list = getFilteredRows();
      const { startIdx, endIdx } = renderPagination(list.length);
      const pageRows = list.slice(startIdx, endIdx);
      pageRows.forEach(r => {
        if (e.target.checked) ncrState.selectedIds.add(r.id);
        else ncrState.selectedIds.delete(r.id);
      });
      renderLedger();
    });

    document.getElementById('ncr-ledger-summary-strip')?.addEventListener('click', (e) => {
      const ids = Array.from(ncrState.selectedIds);
      if (ids.length === 0) return;
      if (e.target.closest('#btn-ncr-bulk-confirm')) {
        confirmRowsByIds(ids);
      } else if (e.target.closest('#btn-ncr-bulk-unconfirm')) {
        unconfirmOrUnlockRowsByIds(ids);
      } else if (e.target.closest('#btn-ncr-bulk-delete')) {
        deleteCheckedRowsByIds(ids);
      }
    });

    document.getElementById('ncr-ledger-tbody')?.addEventListener('contextmenu', (e) => {
      const tr = e.target.closest('tr[data-ncr-id]');
      if (!tr || !ctxMenu) return;
      e.preventDefault();
      ctxRowId = tr.dataset.ncrId || '';
      const targetRow = ncrState.rows.find(x => x.id === ctxRowId);
      const groupSibs = targetRow ? getGroupSiblings(targetRow) : [];
      const prodLocked = groupSibs.some(s => isProdCompletedRow(s) && !s.adminUnlocked);
      const groupDone = groupSibs.some(s => Boolean(s.done));
      const locked = Boolean(groupDone || prodLocked);
      const isAdmin = isCurrentUserAdmin();

      const confirmBtn = document.getElementById('ncr-ctx-confirm');
      const unconfirmBtn = document.getElementById('ncr-ctx-unconfirm');
      const delBtn = document.getElementById('ncr-ctx-del');
      if (confirmBtn) {
        confirmBtn.disabled = groupDone;
        confirmBtn.title = groupDone ? '이미 확정된 항목입니다.' : '';
      }
      if (unconfirmBtn) {
        const canUnconfirm = locked && (!prodLocked || isAdmin);
        unconfirmBtn.disabled = !canUnconfirm;
        unconfirmBtn.textContent = prodLocked && !isAdmin ? '잠금 해제 (관리자 전용)' : '확정/잠금 해제';
        unconfirmBtn.title = prodLocked && !isAdmin ? '생산완료 잠금은 관리자만 해제할 수 있습니다.' : '';
      }
      if (delBtn) {
        delBtn.disabled = locked;
        delBtn.title = locked ? '잠금된 행은 해제 후 삭제하세요.' : '';
      }

      const linkedCert = targetRow ? findCertRowForNcr(targetRow) : null;
      const goLinkedBtn = document.getElementById('ncr-ctx-go-linked');
      const goLinkedSep = document.getElementById('ncr-ctx-go-linked-sep');
      if (goLinkedBtn) {
        goLinkedBtn.style.display = linkedCert ? 'flex' : 'none';
      }
      if (goLinkedSep) {
        goLinkedSep.style.display = linkedCert ? 'block' : 'none';
      }
      ctxMenu.style.display = 'flex';
      ctxMenu.classList.add('is-open');
      const menuW = ctxMenu.offsetWidth || 210;
      const menuH = ctxMenu.offsetHeight || 120;
      const left = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8));
      const top = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8));
      ctxMenu.style.left = `${left}px`;
      ctxMenu.style.top = `${top}px`;

      if (hoverTip && hoverTip.style.display !== 'none') {
        hoverTip.classList.add('is-ctx-docked');
        void hoverTip.offsetWidth;
        const tipW = hoverTip.offsetWidth || 260;
        const tipH = hoverTip.offsetHeight || 80;
        const tipLeft = (left + tipW > window.innerWidth - 10) ? Math.max(10, window.innerWidth - tipW - 10) : left;
        let tipTop = top + menuH + 8;
        if (tipTop + tipH > window.innerHeight - 10) {
          tipTop = Math.max(10, top - tipH - 8);
        }
        requestAnimationFrame(() => {
          hoverTip.style.left = `${tipLeft}px`;
          hoverTip.style.top = `${tipTop}px`;
        });
      }
    });

    document.getElementById('ncr-ctx-add-pba')?.addEventListener('click', () => {
      const targetId = ctxRowId;
      closeRowContextMenu();
      if (targetId) addChildPbaRow(targetId);
    });
    document.getElementById('ncr-ctx-confirm')?.addEventListener('click', () => {
      const targetId = ctxRowId;
      closeRowContextMenu();
      if (!targetId) return;
      if (ncrState.selectedIds.size > 0 && ncrState.selectedIds.has(targetId)) {
        confirmRowsByIds(Array.from(ncrState.selectedIds));
      } else {
        confirmRowsByIds([targetId]);
      }
    });
    document.getElementById('ncr-ctx-unconfirm')?.addEventListener('click', () => {
      const targetId = ctxRowId;
      closeRowContextMenu();
      if (!targetId) return;
      if (ncrState.selectedIds.size > 0 && ncrState.selectedIds.has(targetId)) {
        unconfirmOrUnlockRowsByIds(Array.from(ncrState.selectedIds));
      } else {
        unconfirmOrUnlockRowsByIds([targetId]);
      }
    });
    document.getElementById('ncr-ctx-go-linked')?.addEventListener('click', () => {
      const targetId = ctxRowId;
      closeRowContextMenu();
      const targetRow = targetId ? ncrState.rows.find(x => x.id === targetId) : null;
      const linkedCert = targetRow ? findCertRowForNcr(targetRow) : null;
      if (linkedCert && typeof root.jumpToInspectionCertRow === 'function') {
        root.jumpToInspectionCertRow(linkedCert.id);
      }
    });
    document.getElementById('ncr-ctx-del')?.addEventListener('click', () => {
      const targetId = ctxRowId;
      closeRowContextMenu();
      if (!targetId) return;
      if (ncrState.selectedIds.size > 0 && ncrState.selectedIds.has(targetId)) {
        deleteCheckedRowsByIds(Array.from(ncrState.selectedIds), true);
      } else {
        const targetRow = ncrState.rows.find(x => x.id === targetId);
        const expand = !(targetRow && targetRow.isChildPbaRow && getGroupSiblings(targetRow).length > 1);
        deleteCheckedRowsByIds([targetId], expand);
      }
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('#ncr-pba-tree-popover') && !e.target.closest('.ncr-pba-tree-trigger')) {
        closePbaTreePopover();
      }
      if (!e.target.closest('#ncr-row-context-menu')) {
        closeRowContextMenu();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeRowContextMenu();
    });

    document.getElementById('ncr-kpi-causes')?.addEventListener('click', (e) => {
      const row = e.target.closest('[data-cause-kw]');
      if (!row) return;
      ncrState.searchQuery = row.dataset.causeKw || '';
      const inp = document.getElementById('ncr-search-input');
      if (inp) inp.value = ncrState.searchQuery;
      ncrState.subtab = 'ledger';
      renderAll();
    });

    // 등록/수정 모달 이벤트
    document.getElementById('btn-close-ncr-modal')?.addEventListener('click', closeEditModal);
    document.getElementById('btn-cancel-ncr-modal')?.addEventListener('click', closeEditModal);
    document.getElementById('ncr-f-code')?.addEventListener('input', (e) => {
      const code = String(e.target.value || '').trim();
      const m = findMasterItemByCode(code);
      if (m) {
        document.getElementById('ncr-f-name').value = m.name || '';
        document.getElementById('ncr-f-spec').value = m.spec || '';
        syncModalProcOptions(resolveItemGroupByCode(m.code, m.group, m.name));
      }
      updatePbaPickerInModal(code, document.getElementById('ncr-f-name').value);
    });
    document.getElementById('ncr-pba-bom-chips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.ncr-pba-chip-btn');
      if (!btn) return;
      const bomId = btn.dataset.bomId || '';
      const pbaCode = btn.dataset.pbaCode || '';
      const pbaSpec = btn.dataset.pbaSpec || '';
      syncModalBomAndPbaSelect(bomId, pbaCode);
      document.getElementById('ncr-f-pba-spec').value = pbaSpec;
    });
    document.getElementById('ncr-f-pba-bom')?.addEventListener('change', (e) => {
      syncModalBomAndPbaSelect(e.target.value, '');
      document.getElementById('ncr-f-pba-spec').value = '';
    });
    document.getElementById('ncr-f-pba-code')?.addEventListener('change', (e) => {
      const bomId = document.getElementById('ncr-f-pba-bom')?.value || '';
      const bom = ncrState.boms.find(b => b.id === bomId);
      const hit = bom?.pbas?.find(p => String(p.pbaCode || '').trim() === e.target.value);
      const code = document.getElementById('ncr-f-code')?.value || '';
      const name = document.getElementById('ncr-f-name')?.value || '';
      document.getElementById('ncr-f-pba-spec').value = hit ? String(hit.pbaSpec || '').trim() : findPbaSpecInBoms(e.target.value, code, name);
    });
    document.getElementById('ncr-f-defect-name')?.addEventListener('change', (e) => {
      if (e.target.value === '__ADD_DEFECT__') {
        const added = addCustomDefectName(prompt('추가할 불량명을 입력하세요:', '') || '');
        syncModalDefectSelect(added || '동작이상');
      }
    });

    document.getElementById('form-ncr-edit')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const editId = document.getElementById('ncr-edit-id').value;
      const dateStr = normalizeDateYMD(document.getElementById('ncr-f-date').value);
      const prodQty = Math.max(0, safeInt(document.getElementById('ncr-f-prod-qty').value));
      const defectQty = Math.max(0, safeInt(document.getElementById('ncr-f-defect-qty').value));
      let inputQty = Math.max(0, safeInt(document.getElementById('ncr-f-input-qty').value));
      const defectSelVal = document.getElementById('ncr-f-defect-name').value;
      const codeVal = document.getElementById('ncr-f-code').value.trim();
      const nameVal = document.getElementById('ncr-f-name').value.trim();
      const procVal = document.getElementById('ncr-f-proc').value;
      if (inputQty === 0 && (prodQty > 0 || defectQty > 0)) {
        inputQty = isReceiverUnitLot(codeVal, procVal, nameVal, prodQty) ? prodQty : (prodQty + defectQty);
      }
      const masterMatch = findMasterItemByCode(codeVal);
      const autoGroup = masterMatch ? String(masterMatch.group || '').trim() : '';
      const payload = {
        year: dateStr.slice(0, 4),
        month: dateStr.slice(5, 7),
        yearMonth: `${dateStr.slice(0, 4)}. ${dateStr.slice(5, 7)}`,
        actualDate: dateStr,
        processType: procVal,
        manualItemGroup: Boolean(autoGroup && procVal !== autoGroup),
        lotNo: document.getElementById('ncr-f-lot').value.trim(),
        code: codeVal,
        name: document.getElementById('ncr-f-name').value.trim(),
        spec: document.getElementById('ncr-f-spec').value.trim(),
        prodQty,
        inputQty,
        defectQty,
        defectName: defectSelVal === '__ADD_DEFECT__' ? '' : defectSelVal.trim(),
        action: document.getElementById('ncr-f-action').value.trim(),
        inputMode: document.getElementById('ncr-f-input-mode').value.trim(),
        pbaBomId: document.getElementById('ncr-f-pba-bom')?.value || '',
        pbaCode: document.getElementById('ncr-f-pba-code').value.trim(),
        pbaSpec: document.getElementById('ncr-f-pba-spec').value.trim(),
        cause: document.getElementById('ncr-f-cause').value.trim(),
        remark: document.getElementById('ncr-f-remark').value.trim()
      };

      if (editId) {
        const idx = ncrState.rows.findIndex(x => x.id === editId);
        if (idx >= 0) ncrState.rows[idx] = { ...ncrState.rows[idx], ...payload };
      } else {
        ncrState.rows.unshift({
          id: `ncr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          ...payload
        });
      }
      closeEditModal();
      saveToDb(true);
      renderAll();
    });

    // BOM 모달 이벤트
    document.getElementById('btn-ncr-bom-add')?.addEventListener('click', () => openBomModal(''));
    document.getElementById('btn-close-ncr-bom-modal')?.addEventListener('click', closeBomModal);
    document.getElementById('btn-cancel-ncr-bom')?.addEventListener('click', closeBomModal);
    document.getElementById('btn-ncr-bom-add-row')?.addEventListener('click', () => appendBomEditorRow('', ''));
    document.getElementById('ncr-bom-rows-editor')?.addEventListener('click', (e) => {
      const del = e.target.closest('.ncr-bom-row-del');
      if (del) del.closest('.ncr-bom-editor-row')?.remove();
    });
    document.getElementById('ncr-bom-grid')?.addEventListener('click', (e) => {
      const edit = e.target.closest('.btn-ncr-bom-edit');
      if (edit) return openBomModal(edit.dataset.id);
      const del = e.target.closest('.btn-ncr-bom-del');
      if (del && confirm('이 수신기 BOM을 삭제하시겠습니까?')) {
        ncrState.boms = ncrState.boms.filter(x => x.id !== del.dataset.id);
        saveToDb(true);
        renderBom();
      }
    });
    document.getElementById('form-ncr-bom')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const editId = document.getElementById('ncr-bom-edit-id').value;
      const code = document.getElementById('ncr-bom-code').value.trim();
      const name = document.getElementById('ncr-bom-name').value.trim();
      const pbas = [];
      document.querySelectorAll('#ncr-bom-rows-editor .ncr-bom-editor-row').forEach(row => {
        const pc = row.querySelector('.ncr-bom-pba-code')?.value.trim();
        const ps = row.querySelector('.ncr-bom-pba-spec')?.value.trim();
        if (pc) pbas.push({ pbaCode: pc, pbaSpec: ps || '' });
      });
      if (editId) {
        const idx = ncrState.boms.findIndex(x => x.id === editId);
        if (idx >= 0) ncrState.boms[idx] = { ...ncrState.boms[idx], code, name, pbas };
      } else {
        ncrState.boms.push({
          id: `bom_${Date.now()}`,
          code,
          name,
          matchKeywords: [code],
          pbas
        });
      }
      closeBomModal();
      saveToDb(true);
      renderBom();
    });
  }

  async function restoreBackupRows(importedRows, { targetYear = '2026', mode = 'overwrite', cutoffDate = '' } = {}) {
    if (!ncrState.initialized) loadLocal();
    const yTarget = String(targetYear || '').trim();
    const normalized = (importedRows || []).map((raw, idx) => {
      const code = String(raw.code || '').trim();
      const mItem = findMasterItemByCode(code) || {};
      const dateStr = normalizeDateYMD(raw.actualDate || (yTarget ? `${yTarget}-01-01` : ''));
      const year = String(raw.year || dateStr.slice(0, 4) || yTarget || new Date().getFullYear());
      const month = String(raw.month || dateStr.slice(5, 7) || '01').padStart(2, '0');
      const prodQty = Math.max(0, safeInt(raw.prodQty));
      const defectQty = Math.max(0, safeInt(raw.defectQty));
      const dispName = String(raw.name || '').trim() || (typeof root.getDisplayItemName === 'function' ? root.getDisplayItemName(mItem) : '') || mItem.name || code;
      const spec = String(raw.spec || mItem.spec || '').trim();
      const workGroup = String(raw.processType || '').trim() || resolveItemGroupByCode(code, mItem.group, dispName);
      let inputQty = Math.max(0, safeInt(raw.inputQty));
      if (inputQty === 0 && (prodQty > 0 || defectQty > 0)) {
        inputQty = isReceiverUnitLot(code, workGroup, dispName, prodQty) ? prodQty : (prodQty + defectQty);
      }
      const isDone = Boolean(raw.done || (cutoffDate && dateStr <= cutoffDate));
      return {
        id: String(raw.id || `ncr_bk_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`),
        linkedCertRowId: raw.linkedCertRowId || '',
        lotGroupId: raw.lotGroupId || '',
        done: isDone,
        year,
        month,
        yearMonth: `${year}. ${month}`,
        actualDate: dateStr,
        processType: workGroup,
        manualItemGroup: Boolean(raw.manualItemGroup),
        lotNo: String(raw.lotNo || '').trim(),
        site: String(raw.site || '').trim(),
        code,
        name: dispName,
        spec,
        prodQty,
        inputQty,
        defectQty,
        pbaBomId: raw.pbaBomId || '',
        pbaCode: String(raw.pbaCode || '').trim(),
        pbaSpec: String(raw.pbaSpec || '').trim(),
        defectName: String(raw.defectName || '').trim() || '동작이상',
        cause: String(raw.cause || '').trim(),
        action: String(raw.action || '').trim(),
        inputMode: String(raw.inputMode || '').trim() || (workGroup.includes('감지') ? '자동조립' : ''),
        remark: String(raw.remark || '').trim()
      };
    });

    if (mode === 'overwrite') {
      if (yTarget && /^\d{4}$/.test(yTarget)) {
        const otherYears = ncrState.rows.filter(r => String(r.year || (r.actualDate || '').slice(0, 4) || '') !== yTarget);
        ncrState.rows = [...normalized, ...otherYears];
      } else {
        ncrState.rows = normalized;
      }
    } else {
      ncrState.rows = [...normalized, ...ncrState.rows];
    }

    await saveToDb(false);
    renderAll();
    return { count: normalized.length, total: ncrState.rows.length };
  }

  root.NcrLedgerModule = {
    onActivate() {
      initEvents();
      renderAll();
    },
    loadFromDb,
    restoreBackupRows,
    syncFromProductionDefect,
    getBaseFilteredRows,
    getRowColVal,
    setGridSortAndFilters(sort, filters) {
      ncrState.colSort = sort || { key: null, dir: null };
      ncrState.colFilters = filters || {};
      ncrState.currentPage = 1;
    },
    renderLedger
  };
})(window);
