/**
 * Supabase storage adapter — lazy load + column-pruned queries
 */
window.BremSupabaseStorageAdapter = (function () {
  const Mapper = () => window.BremSupabaseMapper;

  function isLocalReadOnlySupabase() {
    const config = window.BREM_SUPABASE_CONFIG || {};
    return config.productionSupabaseForbidden === true
      || config.writeBlocked === true
      || config.supabaseReadOnly === true
      || (config.mode !== 'production' && config.backend === 'local');
  }

  function noopLocalPersist() {
    return Promise.resolve({ ok: true, localOnly: true, readOnly: true });
  }

  const DEFAULT_RIDER_PAGE_SIZE = 100;
  const DEFAULT_CALLS_LOOKBACK_DAYS = 730;
  const DEFAULT_REJECTION_LOOKBACK_WEEKS = 104;
  const TABLE_FETCH_PAGE_SIZE = 1000;
  const PAGINATED_TABLES = new Set([
    'admin_calls',
    'admin_rejection_rates',
    'admin_targets',
    'daily_settlements',
    // weekly_settlements: 지사·직계약 × 쿠팡·배민 × 주차가 한 테이블에 쌓여 1년만 지나도
    // 1000행(Supabase 기본 상한)을 넘긴다. 페이지네이션 없으면 초과분 정산서가 조용히
    // 누락되므로 반드시 전 페이지를 받는다.
    'weekly_settlements',
    'settlement_upload_logs',
    'settlement_unmatched',
    'promotion_apply_results',
    // 명세서 업로드 이력·공지도 해가 지날수록 쌓여 1000행을 넘길 수 있어 선제적으로 전 페이지 로드.
    'payroll_slip_uploads',
    'payroll_notices',
    'payroll_slip_lines',
    'lease_vehicles',
    'lease_contracts',
    'lease_payments',
    'lease_accidents',
    'lease_maintenance',
    'lease_profit_logs',
    'lease_arrears'
  ]);

  function getDefaultRejectionSinceWeek() {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - DEFAULT_REJECTION_LOOKBACK_WEEKS * 7);
    return date.toISOString().slice(0, 10);
  }

  function getDefaultCallsSinceDate() {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - DEFAULT_CALLS_LOOKBACK_DAYS);
    return date.toISOString().slice(0, 10);
  }

  const RIDER_SELECT_BASE = [
    'id', 'auth_user_id', 'name', 'phone', 'resident_number', 'bank_name', 'account_holder',
    'account_number', 'baemin_id', 'platform_coupang', 'platform_baemin',
    'long_event_item_id', 'long_event_item', 'long_event_start_date', 'join_date',
    'status', 'memo', 'hidden_fields', 'promotion_selector_coupang', 'promotion_selector_baemin',
    'promotion_rule_id_coupang', 'promotion_rule_id_baemin',
    'raw_data', 'created_at', 'updated_at'
  ].join(',');

  const RIDER_SELECT_WITH_PLATFORM = [
    'id', 'auth_user_id', 'name', 'phone', 'resident_number', 'bank_name', 'account_holder',
    'account_number', 'baemin_id', 'platform_coupang', 'platform_baemin',
    'long_event_item_id', 'long_event_item', 'long_event_start_date', 'long_event_platform', 'join_date',
    'status', 'memo', 'hidden_fields', 'promotion_selector_coupang', 'promotion_selector_baemin',
    'promotion_rule_id_coupang', 'promotion_rule_id_baemin',
    'raw_data', 'created_at', 'updated_at'
  ].join(',');

  const RIDER_SELECT = [
    'id', 'auth_user_id', 'name', 'phone', 'resident_number', 'bank_name', 'account_holder',
    'account_number', 'baemin_id', 'platform_coupang', 'platform_baemin',
    'long_event_item_id', 'long_event_item', 'long_event_start_date', 'long_event_platform', 'join_date',
    'status', 'memo', 'hidden_fields', 'promotion_selector_coupang', 'promotion_selector_baemin',
    'promotion_rule_id_coupang', 'promotion_rule_id_baemin',
    'selected_mission_id', 'selected_mission_id_baemin', 'selected_mission_id_coupang', 'selected_mission_id_combined',
    'raw_data', 'created_at', 'updated_at'
  ].join(',');

  const RIDER_LIST_SELECT = [
    'id', 'name', 'phone', 'baemin_id', 'platform_coupang', 'platform_baemin',
    'status', 'join_date', 'long_event_item', 'long_event_item_id', 'long_event_start_date',
    'memo', 'promotion_selector_coupang', 'promotion_selector_baemin',
    'promotion_rule_id_coupang', 'promotion_rule_id_baemin',
    'selected_mission_id', 'selected_mission_id_baemin', 'selected_mission_id_coupang', 'selected_mission_id_combined',
    'raw_data', 'created_at', 'updated_at'
  ].join(',');

  const RIDER_LIST_SELECT_VARIANTS = [RIDER_LIST_SELECT, RIDER_SELECT_WITH_PLATFORM, RIDER_SELECT_BASE];
  const RIDER_SELECT_VARIANTS = [RIDER_SELECT, RIDER_SELECT_WITH_PLATFORM, RIDER_SELECT_BASE];

  function isMissingRiderColumnError(error) {
    const message = String(error?.message || error || '').toLowerCase();
    return message.includes('does not exist') || message.includes('column');
  }

  function stripOptionalRiderColumns(row) {
    delete row.selected_mission_id;
    delete row.selected_mission_id_baemin;
    delete row.selected_mission_id_coupang;
    delete row.selected_mission_id_combined;
    delete row.long_event_platform;
  }

  const LEASE_VEHICLE_OPTIONAL_COLUMNS = [
    'unpaid_days',
    'payment_check',
    'unpaid_collection_method',
    'acquisition_tax_rate',
    'acquisition_tax_amount',
    'other_acquisition_cost',
    'total_acquisition_cost'
  ];

  function isMissingLeaseVehicleColumnError(error) {
    const message = String(error?.message || error || '').toLowerCase();
    return message.includes('lease_vehicles')
      && (
        message.includes('schema cache')
        || message.includes('could not find')
        || message.includes('does not exist')
      );
  }

  function stripOptionalLeaseVehicleColumns(row) {
    const next = { ...row };
    LEASE_VEHICLE_OPTIONAL_COLUMNS.forEach(key => {
      delete next[key];
    });
    return next;
  }

  async function queryRidersWithSelectFallback(variants, runQuery) {
    const columnVariants = Array.isArray(variants) ? variants : RIDER_SELECT_VARIANTS;
    let lastResult = null;
    for (const selectColumns of columnVariants) {
      lastResult = await runQuery(selectColumns);
      if (!lastResult?.error) {
        return { ...lastResult, selectColumns };
      }
      if (!isMissingRiderColumnError(lastResult.error)) break;
    }
    return lastResult || { error: new Error('기사 목록을 불러오지 못했습니다.') };
  }

  const NOTICE_SELECT = 'id,title,content,pinned,raw_data,created_at,updated_at';
  const PROMOTION_SELECT = 'id,name,platform,type,enabled,selector_key,start_date,end_date,priority,payload,created_at,updated_at';
  const INQUIRY_SELECT = 'id,name,phone,area,inquiry_type,message,status,raw_data,created_at,updated_at';
  const MISSION_SELECT = 'id,title,description,type,conditions,is_active,raw_data,created_at,updated_at';

  const ADMIN_SCHEDULE_SELECT = 'id,date,title,memo,created_by,created_by_id,raw_data,created_at,updated_at';

  const DAILY_SETTLEMENT_SELECT_BASE = 'id,driver_id,period,platform,rider_id,order_count,hourly_insurance,deduction_base,delivery_amount,settlement_amount,applied_at';
  const DAILY_SETTLEMENT_SELECT = `${DAILY_SETTLEMENT_SELECT_BASE.replace(',applied_at', '')},call_fee,call_fee_unit,applied_at`;
  let dailySettlementCallFeeColumnsOk = true;

  let dailySettlementDistanceColumnOk = true;
  let dailySettlementOutsideColumnOk = true;

  function getDailySettlementSelect() {
    let core = dailySettlementCallFeeColumnsOk ? DAILY_SETTLEMENT_SELECT : DAILY_SETTLEMENT_SELECT_BASE;
    if (dailySettlementDistanceColumnOk) {
      core = core.replace(/,applied_at$/, ',delivery_distance_m,applied_at');
    }
    if (dailySettlementOutsideColumnOk) {
      core = core.replace(/,applied_at$/, ',outside_call_count,applied_at');
    }
    return core;
  }

  function isMissingDailySettlementOutsideColumnError(error) {
    const message = String(error?.message || error || '').toLowerCase();
    if (!message.includes('outside_call')) return false;
    return message.includes('schema cache')
      || message.includes('could not find')
      || message.includes('does not exist')
      || message.includes('column');
  }

  function stripOptionalDailySettlementOutsideColumn(row) {
    const next = { ...row };
    delete next.outside_call_count;
    return next;
  }

  function isMissingDailySettlementDistanceColumnError(error) {
    const message = String(error?.message || error || '').toLowerCase();
    if (!message.includes('delivery_distance')) return false;
    return message.includes('schema cache')
      || message.includes('could not find')
      || message.includes('does not exist')
      || message.includes('column');
  }

  function stripOptionalDailySettlementDistanceColumn(row) {
    const next = { ...row };
    delete next.delivery_distance_m;
    return next;
  }

  function isMissingDailySettlementCallFeeColumnError(error) {
    const message = String(error?.message || error || '').toLowerCase();
    if (!message.includes('call_fee')) return false;
    return message.includes('schema cache')
      || message.includes('could not find')
      || message.includes('does not exist')
      || message.includes('column');
  }

  function stripOptionalDailySettlementCallFeeColumns(row) {
    const next = { ...row };
    delete next.call_fee;
    delete next.call_fee_unit;
    return next;
  }
  const WEEKLY_SETTLEMENT_SELECT = 'id,platform,region,file_name,base_settlement_date,start_date,end_date,payment_date,settlement_week_label,matched_names_label,summary,riders,uploaded_at';
  const SETTLEMENT_UPLOAD_LOG_SELECT = 'id,kind,platform,file_name,period,week_start,week_end,region,start_date,end_date,status,matched_count,unmatched_count,total_delivery_amount,total_order_count,content_hash,matched_records,unmatched_records,applied_records,duplicate_of_log_id,skip_reason,linked_record_id,uploaded_at,applied_at';
  const SETTLEMENT_UNMATCHED_SELECT = 'id,kind,platform,week_start,period,end_date,region,raw_name,name,rider_id,order_count,delivery_amount,settlement_amount,coupang_login_key,baemin_user_id,match_payload,source_file_name,saved_at';
  const PROMOTION_APPLY_RESULT_SELECT = 'id,platform,region,settlement_kind,week_start,week_end,settlement_label,settlement_id,coupang_settlement_id,baemin_settlement_id,selected_rule_ids,selected_rule_names,summary,rows,meta,published,created_at,updated_at';

  const TABLE_KEYS = new Set();

  function mergeRidersById(existing, incoming) {
    const map = new Map((existing || []).map(item => [item.id, item]));
    (incoming || []).forEach(item => {
      const prev = map.get(item.id) || {};
      map.set(item.id, { ...prev, ...item });
    });
    return Array.from(map.values()).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  function createSupabaseAdapter(client, keys) {
    const cache = new Map();
    let coreHydrated = false;
    const loadedTableKeys = new Set();
    const keyLoadPromises = new Map();
    let persistQueue = Promise.resolve();
    const pendingPersist = new Map();
    let ridersMeta = { total: 0, hasMore: false, pageSize: DEFAULT_RIDER_PAGE_SIZE, offset: 0 };

    TABLE_KEYS.clear();
    [
      keys.drivers,
      keys.notices,
      keys.promotionRules,
      keys.riderInquiries,
      keys.missions,
      keys.adminSchedules,
      keys.calls,
      keys.rejections,
      keys.targets,
      keys.settlements,
      keys.weeklySettlements,
      keys.settlementUploadLogs,
      keys.settlementUnmatched,
      keys.promotionApplyResults,
      keys.leaseVehicles,
      keys.leaseContracts,
      keys.leasePayments,
      keys.leaseAccidents,
      keys.leaseMaintenance,
      keys.leaseProfitLogs,
      keys.leaseArrears,
      keys.payrollSlipUploads,
      keys.payrollSlipLines,
      keys.payrollNotices
    ].forEach(key => TABLE_KEYS.add(key));

    function buildSystemSettingsWhitelist() {
      return [
        keys.weeklyTargets,
        keys.leases,
        keys.revenue,
        keys.eventCatalog,
        keys.eventItems,
        keys.eventConfig,
        keys.legacyBikes,
        keys.legacyMission,
        keys.callEditLogs,
        keys.riderViewPublish,
        keys.promotionSettings,
        keys.friendInvites,
        keys.promotionSelectorOptions,
        keys.manualNameMappings,
        // [Egress 최적화] 직계약 정산 클러스터(약 7.3MB)는 코어에서 분리한다.
        // 모든 읽기가 ensureSectionLoaded 뒤(promotion-settlement/settlement-result-direct/
        // final-deposit/tax-management/revenue-region-settlement/weekly-settlement-direct)에서만 일어나므로,
        // 해당 섹션 진입시 reloadSettingKey(storage.js ensureSectionLoadedInternal)로 지연 로드된다.
        // 코어 콜드로드 9.70MB -> 2.43MB, 응답 526ms -> 136ms. (쓰기/판별엔 이 목록을 쓰지 않음)
        // keys.weeklySettlementsDirect,        // 6.3MB  (deferred)
        // keys.settlementUploadLogsDirect,     // 161KB  (deferred)
        // keys.settlementUnmatchedDirect,      // 95KB   (deferred)
        // keys.directOtherPayments,            // ~0KB   (deferred)
        // keys.directBremPromotions,           // 10KB   (deferred)
        // keys.directSettlementAdjustments,    // 728KB  (deferred)
        // keys.directRetroAdjustments,         // 102KB  (deferred)
        // keys.payrollWithdrawalRequests,      // 2.4MB  (deferred) — UI는 fetchFromAdminApi(서버)로 읽고,
        //   getAll() fallback은 payroll-daily-settlement/final-deposit/settlement-result-direct/
        //   revenue-region-settlement 섹션 진입 시 reloadSettingKey로 지연 로드된다. 코어에서 분리해 egress 절감.
        keys.leaseLoans,
        keys.deductionLedger,
        keys.missionDefaults,
        keys.dashboardWeekBasis,
        keys.leaseDashboardWeekBasis,
        keys.leaseVehicleModelTypes,
        keys.payrollDailySettlementRoster,
        keys.payrollDailySettlementRegions,
        keys.payrollDailySettlementFees,
        // keys.payrollWithdrawalRequests,  // 2.4MB — 위 주석대로 섹션 진입 시 지연 로드 (코어 분리)
        keys.payrollDailyExcludedSettlements,
        keys.payrollWeekFinalized,
        keys.payrollWithdrawalPaused,
        keys.payrollRiderPublish,
        keys.preservedUnknown,
        keys.adminAccounts,
        keys.adminCredentials,
        keys.driverOrgChart,
        keys.workRequests,
        'brem_data_schema_version',
        'brem_rider_published_long_event_catalog',
        'brem_rider_published_long_event_items',
        'brem_rider_published_long_event_config'
      ].filter(Boolean);
    }

    const SYSTEM_SETTINGS_KEYS = buildSystemSettingsWhitelist();

    const tableAvailability = new Map();

    function isMissingTableError(error) {
      const message = String(error?.message || error || '').toLowerCase();
      const code = String(error?.code || '').toUpperCase();
      return code === 'PGRST204'
        || code === 'PGRST205'
        || message.includes('does not exist')
        || message.includes('schema cache')
        || message.includes('could not find the table')
        || (message.includes('relation') && message.includes('does not exist'));
    }

    async function probeTable(tableName, options = {}) {
      const force = options.force === true;
      if (!force && tableAvailability.has(tableName)) return tableAvailability.get(tableName);
      try {
        const { error } = await client.from(tableName).select('id').limit(1);
        if (!error) {
          tableAvailability.set(tableName, true);
          return true;
        }
        const available = !isMissingTableError(error);
        tableAvailability.set(tableName, available);
        return available;
      } catch {
        tableAvailability.set(tableName, false);
        return false;
      }
    }

    async function probeOperationTables(tableNames = [], options = {}) {
      const names = [...new Set((tableNames || []).map(name => String(name || '').trim()).filter(Boolean))];
      if (!names.length) return {};
      const results = {};
      await Promise.all(names.map(async name => {
        results[name] = await probeTable(name, options);
      }));
      return results;
    }

    function dedupeRowsById(rows) {
      const byId = new Map();
      (rows || []).forEach(row => {
        const id = String(row?.id || '').trim();
        if (id) byId.set(id, row);
      });
      return [...byId.values()];
    }

    async function upsertRowsInChunks(tableName, rows, chunkSize = 200) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      const deduped = dedupeRowsById(rows);
      if (!deduped.length) return;
      window.BremPerf?.countSupabase?.(deduped.length);
      for (let index = 0; index < deduped.length; index += chunkSize) {
        const chunk = deduped.slice(index, index + chunkSize);
        let payload = chunk;
        let { error } = await client.from(tableName).upsert(payload, { onConflict: 'id' });
        if (error && tableName === 'lease_vehicles' && isMissingLeaseVehicleColumnError(error)) {
          payload = chunk.map(stripOptionalLeaseVehicleColumns);
          ({ error } = await client.from(tableName).upsert(payload, { onConflict: 'id' }));
        }
        if (error && tableName === 'daily_settlements' && isMissingDailySettlementOutsideColumnError(error)) {
          dailySettlementOutsideColumnOk = false;
          payload = payload.map(stripOptionalDailySettlementOutsideColumn);
          ({ error } = await client.from(tableName).upsert(payload, { onConflict: 'id' }));
        }
        if (error && tableName === 'daily_settlements' && isMissingDailySettlementDistanceColumnError(error)) {
          dailySettlementDistanceColumnOk = false;
          payload = payload.map(stripOptionalDailySettlementDistanceColumn);
          ({ error } = await client.from(tableName).upsert(payload, { onConflict: 'id' }));
        }
        if (error && tableName === 'daily_settlements' && isMissingDailySettlementCallFeeColumnError(error)) {
          dailySettlementCallFeeColumnsOk = false;
          payload = payload.map(stripOptionalDailySettlementCallFeeColumns);
          ({ error } = await client.from(tableName).upsert(payload, { onConflict: 'id' }));
        }
        if (error) throw error;
      }
    }

    async function deleteRowsInChunks(tableName, ids, chunkSize = 200) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      if (!ids.length) return;
      for (let index = 0; index < ids.length; index += chunkSize) {
        const chunk = ids.slice(index, index + chunkSize);
        const { error } = await client.from(tableName).delete().in('id', chunk);
        if (error) throw error;
      }
    }

    async function fetchAllTableRows(buildQuery, fromRow, pageSize = TABLE_FETCH_PAGE_SIZE) {
      // 페이지를 순차로 받으면 대용량 테이블에서 왕복 지연이 누적된다(예: 5천여 행 → 6.8초).
      // 데이터/정렬 결과는 그대로 두고, 페이지를 소규모 웨이브로 병렬 요청해 왕복 횟수를 줄인다.
      const CONCURRENCY = 4;
      const rows = [];
      let offset = 0;
      let done = false;
      while (!done) {
        const batch = [];
        for (let i = 0; i < CONCURRENCY; i += 1) {
          const off = offset + i * pageSize;
          batch.push(buildQuery().range(off, off + pageSize - 1));
        }
        const results = await Promise.all(batch);
        for (const { data, error } of results) {
          if (error) throw error;
          const page = (data || []).map(fromRow);
          rows.push(...page);
          if (page.length < pageSize) { done = true; break; }
        }
        offset += CONCURRENCY * pageSize;
      }
      return rows;
    }

    async function syncTableRows(tableName, list, toRow) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      const rows = (list || []).map(toRow).filter(row => row?.id);
      window.BremPerf?.countSupabase?.(1);
      const { data: existing, error: readError } = await client.from(tableName).select('id');
      if (readError) throw readError;
      const keepIds = new Set(rows.map(row => row.id));
      const toDelete = (existing || []).map(row => row.id).filter(id => !keepIds.has(id));
      await upsertRowsInChunks(tableName, rows);
      if (toDelete.length) {
        window.BremPerf?.countSupabase?.(toDelete.length);
        await deleteRowsInChunks(tableName, toDelete);
      }
    }

    async function loadTableCollection(config, options = {}) {
      const { table, key, label, fromRow, order } = config;
      if (!options.force && window.BremDataCache?.isValid(key)) {
        const cached = window.BremDataCache.getData(key);
        // 빈 [] 는 미로드로 보고 다시 받는다 (콜수 0 고착 방지)
        if (Array.isArray(cached) && cached.length > 0) {
          setCache(key, cached);
          loadedTableKeys.add(key);
          window.BremDataCache?.logDataSource?.(label, true);
          return cached;
        }
      }
      if (!(await probeTable(table))) {
        console.error(`[BREM] ${table} table missing — run supabase/MIGRATION_ORDER.md migrations (see supabase/admin_schedules_migration.sql)`);
        tableAvailability.set(table, false);
        const empty = [];
        setCache(key, empty);
        loadedTableKeys.add(key);
        window.BremDataCache?.set?.(key, empty);
        return empty;
      }
      window.BremDataCache?.logDataSource?.(label, false);
      const resolveSelectColumns = (dailySelect) => (
        table === 'admin_calls'
          ? 'id,driver_id,date,platform,count,updated_at,rider_published_at'
          : table === 'admin_rejection_rates'
            ? 'id,driver_id,week_start,platform,rate,stats,source,updated_at,rider_published_at'
            : table === 'admin_targets'
              ? 'id,driver_id,month,count,updated_at,rider_published_at'
              : table === 'admin_schedules'
                ? ADMIN_SCHEDULE_SELECT
                : table === 'daily_settlements'
                  ? dailySelect
                  : table === 'weekly_settlements'
                    ? WEEKLY_SETTLEMENT_SELECT
                    : table === 'settlement_upload_logs'
                      ? SETTLEMENT_UPLOAD_LOG_SELECT
                      : table === 'settlement_unmatched'
                        ? SETTLEMENT_UNMATCHED_SELECT
                        : table === 'promotion_apply_results'
                          ? PROMOTION_APPLY_RESULT_SELECT
                          : '*'
      );
      const fetchCollection = async (selectColumns) => {
        let query = client.from(table).select(selectColumns);
        if (table === 'admin_calls' && !options.allHistory) {
          const sinceDate = String(options.sinceDate || getDefaultCallsSinceDate()).slice(0, 10);
          if (sinceDate) query = query.gte('date', sinceDate);
          const untilDate = String(options.untilDate || '').slice(0, 10);
          if (untilDate) query = query.lte('date', untilDate);
        }
        if (table === 'daily_settlements' && options.sinceDate) {
          const sinceDate = String(options.sinceDate || '').slice(0, 10);
          if (sinceDate) query = query.gte('period', sinceDate);
          const untilDate = String(options.untilDate || '').slice(0, 10);
          if (untilDate) query = query.lte('period', untilDate);
        }
        if (table === 'admin_rejection_rates' && !options.allHistory) {
          const sinceWeek = String(options.sinceWeek || getDefaultRejectionSinceWeek()).slice(0, 10);
          if (sinceWeek) query = query.gte('week_start', sinceWeek);
        }
        if (order?.column) {
          query = query.order(order.column, { ascending: order.ascending !== false });
        }
        return PAGINATED_TABLES.has(table)
          ? fetchAllTableRows(() => {
            let pageQuery = client.from(table).select(selectColumns);
            if (table === 'admin_calls' && !options.allHistory) {
              const sinceDate = String(options.sinceDate || getDefaultCallsSinceDate()).slice(0, 10);
              if (sinceDate) pageQuery = pageQuery.gte('date', sinceDate);
              const untilDate = String(options.untilDate || '').slice(0, 10);
              if (untilDate) pageQuery = pageQuery.lte('date', untilDate);
            }
            if (table === 'daily_settlements' && options.sinceDate) {
              const sinceDate = String(options.sinceDate || '').slice(0, 10);
              if (sinceDate) pageQuery = pageQuery.gte('period', sinceDate);
              const untilDate = String(options.untilDate || '').slice(0, 10);
              if (untilDate) pageQuery = pageQuery.lte('period', untilDate);
            }
            if (table === 'admin_rejection_rates' && !options.allHistory) {
              const sinceWeek = String(options.sinceWeek || getDefaultRejectionSinceWeek()).slice(0, 10);
              if (sinceWeek) pageQuery = pageQuery.gte('week_start', sinceWeek);
            }
            if (order?.column) {
              pageQuery = pageQuery.order(order.column, { ascending: order.ascending !== false });
            }
            // 페이지 경계 중복/누락 방지: 정렬 키(uploaded_at·period·created_at 등)가 유니크가
            // 아닐 수 있으므로 항상 PK(id)로 tie-break 해 페이지 간 순서를 확정한다.
            pageQuery = pageQuery.order('id', { ascending: true });
            return pageQuery;
          }, fromRow)
          : (async () => {
            const { data, error } = await query;
            if (error) throw error;
            return (data || []).map(fromRow);
          })();
      };
      let value;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          value = await fetchCollection(resolveSelectColumns(getDailySettlementSelect()));
          break;
        } catch (error) {
          if (table !== 'daily_settlements') throw error;
          if (isMissingDailySettlementOutsideColumnError(error)) {
            dailySettlementOutsideColumnOk = false;
            continue;
          }
          if (isMissingDailySettlementDistanceColumnError(error)) {
            dailySettlementDistanceColumnOk = false;
            continue;
          }
          if (isMissingDailySettlementCallFeeColumnError(error)) {
            dailySettlementCallFeeColumnsOk = false;
            continue;
          }
          throw error;
        }
      }
      let nextValue = value;
      if (options.mergeWithExisting) {
        const prev = getCache(key, null);
        const cached = Array.isArray(prev) ? prev : (window.BremDataCache?.getData?.(key) || []);
        const byId = new Map();
        (Array.isArray(cached) ? cached : []).forEach(row => {
          const id = String(row?.id || '').trim();
          if (id) byId.set(id, row);
        });
        (value || []).forEach(row => {
          const id = String(row?.id || '').trim();
          if (id) byId.set(id, row);
        });
        nextValue = [...byId.values()];
      }
      setCache(key, nextValue);
      loadedTableKeys.add(key);
      window.BremDataCache?.set?.(key, nextValue);
      return nextValue;
    }

    async function persistTableRowsIncremental(tableName, rows) {
      if (!rows.length) return;
      await upsertRowsInChunks(tableName, rows);
    }

    async function persistTableCollection(table, key, list, toRow, options = {}) {
      if (isLocalReadOnlySupabase()) {
        setCache(key, list);
        window.BremDataCache?.set?.(key, list, { source: 'local-session' });
        loadedTableKeys.add(key);
        return noopLocalPersist();
      }
      if (!(await probeTable(table))) {
        throw new Error(`${table} 테이블이 없습니다. Supabase migration을 실행하세요.`);
      }
      const LEASE_ERP_SERVER_TABLES = new Set([
        'lease_vehicles',
        'lease_contracts',
        'lease_payments',
        'lease_accidents',
        'lease_maintenance',
        'lease_profit_logs',
        'lease_arrears'
      ]);
      const incremental = Array.isArray(options.incrementalRows) ? options.incrementalRows : null;
      const deletedRowIds = Array.isArray(options.deletedRowIds)
        ? options.deletedRowIds.map(id => String(id || '').trim()).filter(Boolean)
        : [];
      const deleteOnly = options.deleteOnly === true && deletedRowIds.length > 0;
      const rows = deleteOnly
        ? []
        : (incremental?.length
          ? incremental.map(toRow).filter(row => row?.id)
          : (list || []).map(toRow).filter(row => row?.id));
      if (LEASE_ERP_SERVER_TABLES.has(table) && window.BremStorageGuard?.isProductionMode?.()) {
        const persistLease = window.BremStorage?.persistLeaseErpTableViaServer;
        if (typeof persistLease === 'function') {
          await persistLease(table, rows, options);
          setCache(key, list);
          window.BremDataCache?.set?.(key, list, { source: 'write' });
          loadedTableKeys.add(key);
          return;
        }
      }
      const UPSERT_ONLY_TABLES = new Set([
        'admin_calls',
        'admin_rejection_rates',
        'daily_settlements',
        'settlement_upload_logs',
        'settlement_unmatched',
        'weekly_settlements',
        'lease_vehicles',
        'lease_contracts',
        'lease_payments',
        'lease_accidents',
        'lease_maintenance',
        'lease_profit_logs',
        'lease_arrears'
      ]);
      if (deleteOnly) {
        await deleteRowsInChunks(table, deletedRowIds);
      } else if (incremental?.length) {
        await persistTableRowsIncremental(table, rows);
      } else if (UPSERT_ONLY_TABLES.has(table) && options.fullSync !== true) {
        await upsertRowsInChunks(table, rows);
      } else {
        await syncTableRows(table, list, toRow);
      }
      if (!deleteOnly && deletedRowIds.length) {
        await deleteRowsInChunks(table, deletedRowIds);
      }
      setCache(key, list);
      window.BremDataCache?.set?.(key, list, { source: 'write' });
    }

    function setCache(key, value) {
      cache.set(key, value);
    }

    function getCache(key, fallback) {
      return cache.has(key) ? cache.get(key) : fallback;
    }

    function isTableKey(key) {
      return TABLE_KEYS.has(key);
    }

    async function upsertRiderRows(rows) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      if (!rows.length) return;
      let payload = rows;
      let { error } = await client.from('riders').upsert(payload, { onConflict: 'id' });
      if (error && isMissingRiderColumnError(error)) {
        payload = rows.map(row => {
          const next = { ...row };
          stripOptionalRiderColumns(next);
          return next;
        });
        ({ error } = await client.from('riders').upsert(payload, { onConflict: 'id' }));
      }
      if (error) throw error;
    }

    async function loadSettings() {
      window.BremPerf?.time?.('settings.fetch');
      window.BremDataCache?.logDataSource?.('settings', false);
      const { data, error } = await client
        .from('settings')
        .select('key,value')
        .in('key', SYSTEM_SETTINGS_KEYS);
      window.BremPerf?.timeEnd?.('settings.fetch');
      if (error) throw error;
      (data || []).forEach(row => {
        if (isTableKey(row.key)) return;
        setCache(row.key, row.value);
        window.BremDataCache?.set?.(row.key, row.value);
      });
    }

    async function migrateLegacySettingsToTable(config, legacyKey) {
      if (isLocalReadOnlySupabase()) return false;
      if (!legacyKey) return false;
      const { data, error } = await client.from('settings').select('value').eq('key', legacyKey).maybeSingle();
      if (error || !data?.value || !Array.isArray(data.value) || !data.value.length) return false;
      await persistTableCollection(config.table, config.key, data.value, config.toRow);
      return true;
    }

    async function loadTableWithLegacyFallback(config, options = {}) {
      const value = await loadTableCollection(config, options);
      if (value.length) return value;
      if (!(await probeTable(config.table))) return value;

      const legacyKeys = [...new Set([config.legacyKey, config.key].filter(Boolean))];
      for (const legacyKey of legacyKeys) {
        const migrated = await migrateLegacySettingsToTable(config, legacyKey);
        if (!migrated) continue;
        loadedTableKeys.delete(config.key);
        return loadTableCollection(config, { ...options, force: true });
      }

      return value;
    }

    function scheduleToRow(item) {
      const extra = { ...(item || {}) };
      ['id', 'date', 'title', 'memo', 'createdBy', 'createdById', 'createdAt', 'updatedAt'].forEach(field => {
        delete extra[field];
      });
      return {
        id: item.id,
        date: item.date,
        title: item.title || '',
        memo: item.memo || '',
        created_by: item.createdBy || '',
        created_by_id: item.createdById || '',
        raw_data: extra,
        created_at: item.createdAt || new Date().toISOString(),
        updated_at: item.updatedAt || new Date().toISOString()
      };
    }

    function rowToSchedule(row) {
      const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
      return {
        ...raw,
        id: row.id,
        date: row.date,
        title: row.title || '',
        memo: row.memo || '',
        createdBy: row.created_by || '',
        createdById: row.created_by_id || '',
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }

    function payrollSlipUploadToRow(item) {
      const extra = { ...(item || {}) };
      [
        'id', 'payMonth', 'fileName', 'uploadedBy', 'uploadedById', 'status',
        'contentHash', 'rowCount', 'totalGross', 'totalDeduction', 'totalNet',
        'rawSummary', 'uploadedAt', 'updatedAt'
      ].forEach(field => { delete extra[field]; });
      return {
        id: item.id,
        pay_month: item.payMonth || '',
        file_name: item.fileName || '',
        uploaded_by: item.uploadedBy || '',
        uploaded_by_id: item.uploadedById || '',
        status: item.status || 'applied',
        content_hash: item.contentHash || '',
        row_count: Number(item.rowCount || 0),
        total_gross: Number(item.totalGross || 0),
        total_deduction: Number(item.totalDeduction || 0),
        total_net: Number(item.totalNet || 0),
        raw_summary: item.rawSummary && typeof item.rawSummary === 'object' ? item.rawSummary : {},
        uploaded_at: item.uploadedAt || new Date().toISOString(),
        updated_at: item.updatedAt || new Date().toISOString()
      };
    }

    function rowToPayrollSlipUpload(row) {
      const raw = row.raw_summary && typeof row.raw_summary === 'object' ? row.raw_summary : {};
      return {
        ...raw,
        id: row.id,
        payMonth: row.pay_month || '',
        fileName: row.file_name || '',
        uploadedBy: row.uploaded_by || '',
        uploadedById: row.uploaded_by_id || '',
        status: row.status || 'applied',
        contentHash: row.content_hash || '',
        rowCount: Number(row.row_count || 0),
        totalGross: Number(row.total_gross || 0),
        totalDeduction: Number(row.total_deduction || 0),
        totalNet: Number(row.total_net || 0),
        rawSummary: row.raw_summary || {},
        uploadedAt: row.uploaded_at,
        updatedAt: row.updated_at
      };
    }

    function payrollSlipLineToRow(item) {
      const extra = { ...(item || {}) };
      [
        'id', 'uploadId', 'payMonth', 'driverId', 'riderName', 'employeeNo', 'department',
        'basePay', 'allowance', 'grossPay', 'incomeTax', 'localTax', 'insurance',
        'otherDeduction', 'totalDeduction', 'netPay', 'memo', 'rawData', 'createdAt', 'updatedAt'
      ].forEach(field => { delete extra[field]; });
      return {
        id: item.id,
        upload_id: item.uploadId || '',
        pay_month: item.payMonth || '',
        driver_id: item.driverId || '',
        rider_name: item.riderName || '',
        employee_no: item.employeeNo || '',
        department: item.department || '',
        base_pay: Number(item.basePay || 0),
        allowance: Number(item.allowance || 0),
        gross_pay: Number(item.grossPay || 0),
        income_tax: Number(item.incomeTax || 0),
        local_tax: Number(item.localTax || 0),
        insurance: Number(item.insurance || 0),
        other_deduction: Number(item.otherDeduction || 0),
        total_deduction: Number(item.totalDeduction || 0),
        net_pay: Number(item.netPay || 0),
        memo: item.memo || '',
        raw_data: item.rawData && typeof item.rawData === 'object' ? item.rawData : extra,
        rider_published_at: item.riderPublishedAt || null,
        created_at: item.createdAt || new Date().toISOString(),
        updated_at: item.updatedAt || new Date().toISOString()
      };
    }

    function rowToPayrollSlipLine(row) {
      const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
      return {
        ...raw,
        id: row.id,
        uploadId: row.upload_id || '',
        payMonth: row.pay_month || '',
        driverId: row.driver_id || '',
        riderName: row.rider_name || '',
        employeeNo: row.employee_no || '',
        department: row.department || '',
        basePay: Number(row.base_pay || 0),
        allowance: Number(row.allowance || 0),
        grossPay: Number(row.gross_pay || 0),
        incomeTax: Number(row.income_tax || 0),
        localTax: Number(row.local_tax || 0),
        insurance: Number(row.insurance || 0),
        otherDeduction: Number(row.other_deduction || 0),
        totalDeduction: Number(row.total_deduction || 0),
        netPay: Number(row.net_pay || 0),
        memo: row.memo || '',
        rawData: row.raw_data || {},
        riderPublishedAt: row.rider_published_at || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }

    function payrollNoticeToRow(item) {
      return {
        id: item.id,
        title: item.title || '',
        body: item.body || '',
        label: item.label || 'notice',
        settlement_week_start: item.settlementWeekStart || '',
        sort_order: Number(item.sortOrder || 0),
        rider_published_at: item.riderPublishedAt || null,
        created_at: item.createdAt || new Date().toISOString(),
        updated_at: item.updatedAt || new Date().toISOString()
      };
    }

    function rowToPayrollNotice(row) {
      return {
        id: row.id,
        title: row.title || '',
        body: row.body || '',
        label: row.label || 'notice',
        settlementWeekStart: row.settlement_week_start || '',
        sortOrder: Number(row.sort_order || 0),
        riderPublishedAt: row.rider_published_at || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }

    function callToRow(item) {
      return {
        id: item.id,
        driver_id: item.driverId || '',
        date: item.date,
        platform: item.platform || 'coupang',
        count: Number(item.count) || 0,
        updated_at: new Date().toISOString(),
        rider_published_at: item.riderPublishedAt || null
      };
    }

    function rowToCall(row) {
      return {
        id: row.id,
        driverId: row.driver_id || '',
        date: row.date,
        platform: row.platform || 'coupang',
        count: Number(row.count) || 0,
        riderPublishedAt: row.rider_published_at || null
      };
    }

    function weeklyRateToRow(item) {
      return {
        id: item.id,
        driver_id: item.driverId || '',
        week_start: item.weekStart,
        platform: item.platform || 'coupang',
        rate: item.rate == null ? 0 : Number(item.rate) || 0,
        stats: item.stats && typeof item.stats === 'object' ? item.stats : {},
        source: String(item.source || 'manual'),
        updated_at: item.updatedAt || new Date().toISOString(),
        rider_published_at: item.riderPublishedAt || null
      };
    }

    function rowToWeeklyRate(row) {
      const stats = row.stats && typeof row.stats === 'object' ? row.stats : {};
      const unmeasured = stats.unmeasured === true;
      return {
        id: row.id,
        driverId: row.driver_id || '',
        weekStart: row.week_start,
        platform: row.platform || 'coupang',
        rate: unmeasured ? null : Number(row.rate) || 0,
        stats,
        source: row.source || 'manual',
        updatedAt: row.updated_at,
        riderPublishedAt: row.rider_published_at || null
      };
    }

    function targetToRow(item) {
      return {
        id: item.id,
        driver_id: item.driverId || '',
        month: item.month || '',
        count: Number(item.count) || 0,
        updated_at: new Date().toISOString(),
        rider_published_at: item.riderPublishedAt || null
      };
    }

    function rowToTarget(row) {
      return {
        id: row.id,
        driverId: row.driver_id || '',
        month: row.month || '',
        count: Number(row.count) || 0,
        riderPublishedAt: row.rider_published_at || null
      };
    }

    function dbDate(value) {
      const text = String(value || '').trim().slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
    }

    function leaseVehicleToRow(item) {
      const raw = {
        contractType: item.contractType,
        weeklyRent: item.weeklyRent,
        operationType: item.operationType,
        lesseePhone: item.lesseePhone || '',
        unpaidDays: Number(item.unpaidDays || 0),
        paymentCheck: item.paymentCheck || '',
        unpaidCollectionMethod: item.unpaidCollectionMethod || '',
        acquisitionTaxRate: Number(item.acquisitionTaxRate || 0),
        acquisitionTaxAmount: Number(item.acquisitionTaxAmount || 0),
        otherAcquisitionCost: Number(item.otherAcquisitionCost || 0),
        totalAcquisitionCost: Number(item.totalAcquisitionCost || 0),
        annualInsuranceCost: Number(item.annualInsuranceCost || 0),
        emptyDailyLoss: Number(item.emptyDailyLoss || 0),
        dailyInsuranceCost: Number(item.dailyInsuranceCost || 0)
      };
      return {
        id: item.id,
        vehicle_category: item.vehicleCategory || 'external_lease',
        operation_type: item.operationType || item.contractType || 'lease',
        model: item.model || '',
        chassis_number: item.chassisNumber || '',
        vehicle_number: item.vehicleNumber || '',
        lease_company: item.leaseCompany || item.lessor || '',
        daily_lease_cost: Number(item.dailyLeaseCost || 0),
        insurance_company: item.insuranceCompany || '',
        insurance_age: item.insuranceAge || '',
        insurance_type: item.insuranceType || '',
        daily_insurance_cost: Number(item.dailyInsuranceCost || 0),
        contract_start_date: dbDate(item.contractStartDate),
        contract_end_date: dbDate(item.contractEndDate),
        return_date: dbDate(item.returnDate),
        renter: item.renter || '',
        lessor: item.lessor || '',
        daily_charge_amount: Number(item.dailyChargeAmount ?? item.dailyRent ?? 0),
        unpaid_amount: Number(item.unpaidAmount || 0),
        unpaid_days: Number(item.unpaidDays || 0),
        payment_check: item.paymentCheck || '',
        unpaid_collection_method: item.unpaidCollectionMethod || '',
        balance_diff: Number(item.balanceDiff || 0),
        memo: item.memo || '',
        vehicle_status: item.vehicleStatus || 'operating',
        empty_start_date: dbDate(item.emptyStartDate),
        expected_daily_rent: Number(item.expectedDailyRent || 0),
        daily_other_cost: Number(item.dailyOtherCost || 0),
        purchase_price: Number(item.purchasePrice || 0),
        acquisition_tax_rate: Number(item.acquisitionTaxRate || 0),
        acquisition_tax_amount: Number(item.acquisitionTaxAmount || 0),
        other_acquisition_cost: Number(item.otherAcquisitionCost || 0),
        total_acquisition_cost: Number(item.totalAcquisitionCost || 0),
        acquisition_date: dbDate(item.acquisitionDate),
        rental_assignment: item.rentalAssignment || null,
        raw_data: raw,
        created_at: item.createdAt || new Date().toISOString(),
        updated_at: item.updatedAt || new Date().toISOString()
      };
    }

    function rowToLeaseVehicle(row) {
      const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
      return {
        id: row.id,
        vehicleCategory: row.vehicle_category || 'external_lease',
        operationType: row.operation_type || raw.operationType || 'lease',
        contractType: raw.contractType || (row.operation_type === 'rental' ? 'rental' : 'lease'),
        model: row.model || '',
        chassisNumber: row.chassis_number || '',
        vehicleNumber: row.vehicle_number || '',
        leaseCompany: row.lease_company || '',
        dailyLeaseCost: Number(row.daily_lease_cost || 0),
        insuranceCompany: row.insurance_company || '',
        insuranceAge: row.insurance_age || '',
        insuranceType: row.insurance_type || '',
        dailyInsuranceCost: Number(row.daily_insurance_cost || 0),
        contractStartDate: row.contract_start_date || '',
        contractEndDate: row.contract_end_date || '',
        returnDate: row.return_date || '',
        renter: row.renter || '',
        lesseePhone: raw.lesseePhone || '',
        lessor: row.lessor || '',
        dailyChargeAmount: Number(row.daily_charge_amount || 0),
        dailyRent: Number(row.daily_charge_amount || 0),
        weeklyRent: Number(raw.weeklyRent || 0) || Number(row.daily_charge_amount || 0) * 7,
        unpaidAmount: Number(row.unpaid_amount || 0),
        unpaidDays: Number(row.unpaid_days ?? raw.unpaidDays ?? 0),
        paymentCheck: row.payment_check || raw.paymentCheck || '',
        unpaidCollectionMethod: row.unpaid_collection_method || raw.unpaidCollectionMethod || '',
        balanceDiff: Number(row.balance_diff || 0),
        memo: row.memo || '',
        vehicleStatus: row.vehicle_status || 'operating',
        emptyStartDate: row.empty_start_date || '',
        expectedDailyRent: Number(row.expected_daily_rent || 0),
        dailyOtherCost: Number(row.daily_other_cost || 0),
        purchasePrice: Number(row.purchase_price || 0),
        acquisitionTaxRate: Number(row.acquisition_tax_rate ?? raw.acquisitionTaxRate ?? 0),
        acquisitionTaxAmount: Number(row.acquisition_tax_amount ?? raw.acquisitionTaxAmount ?? 0),
        otherAcquisitionCost: Number(row.other_acquisition_cost ?? raw.otherAcquisitionCost ?? 0),
        totalAcquisitionCost: Number(row.total_acquisition_cost ?? raw.totalAcquisitionCost ?? 0),
        annualInsuranceCost: Number(raw.annualInsuranceCost || 0),
        emptyDailyLoss: Number(raw.emptyDailyLoss || 0),
        dailyInsuranceCost: Number(row.daily_insurance_cost || raw.dailyInsuranceCost || 0),
        acquisitionDate: row.acquisition_date || '',
        rentalAssignment: row.rental_assignment || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }

    function leasePaymentToRow(item) {
      return {
        id: item.id,
        vehicle_id: item.vehicleId,
        due_date: item.dueDate || null,
        paid_date: item.paidDate || null,
        charge_amount: Number(item.chargeAmount || 0),
        paid_amount: Number(item.paidAmount || 0),
        unpaid_amount: Number(item.unpaidAmount || 0),
        overdue_days: Number(item.overdueDays || 0),
        payment_status: item.paymentStatus || 'normal',
        memo: item.memo || '',
        raw_data: {},
        created_at: item.createdAt || new Date().toISOString(),
        updated_at: item.updatedAt || new Date().toISOString()
      };
    }

    function rowToLeasePayment(row) {
      return {
        id: row.id,
        vehicleId: row.vehicle_id || '',
        dueDate: row.due_date || '',
        paidDate: row.paid_date || '',
        chargeAmount: Number(row.charge_amount || 0),
        paidAmount: Number(row.paid_amount || 0),
        unpaidAmount: Number(row.unpaid_amount || 0),
        overdueDays: Number(row.overdue_days || 0),
        paymentStatus: row.payment_status || 'normal',
        memo: row.memo || '',
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }

    function leaseAccidentToRow(item) {
      return {
        id: item.id,
        vehicle_id: item.vehicleId,
        accident_date: item.accidentDate || null,
        driver_name: item.driverName || '',
        vehicle_number: item.vehicleNumber || '',
        repair_cost: Number(item.repairCost || 0),
        insurance_payout: Number(item.insurancePayout || 0),
        self_pay: Number(item.selfPay || 0),
        actual_loss: Number(item.actualLoss || 0),
        memo: item.memo || '',
        raw_data: {},
        created_at: item.createdAt || new Date().toISOString(),
        updated_at: item.updatedAt || new Date().toISOString()
      };
    }

    function rowToLeaseAccident(row) {
      return {
        id: row.id,
        vehicleId: row.vehicle_id || '',
        accidentDate: row.accident_date || '',
        driverName: row.driver_name || '',
        vehicleNumber: row.vehicle_number || '',
        repairCost: Number(row.repair_cost || 0),
        insurancePayout: Number(row.insurance_payout || 0),
        selfPay: Number(row.self_pay || 0),
        actualLoss: Number(row.actual_loss || 0),
        memo: row.memo || '',
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }

    function leaseMaintenanceToRow(item) {
      return {
        id: item.id,
        vehicle_id: item.vehicleId,
        maintenance_date: item.maintenanceDate || null,
        vehicle_number: item.vehicleNumber || '',
        description: item.description || '',
        maintenance_cost: Number(item.maintenanceCost || 0),
        parts_cost: Number(item.partsCost || 0),
        memo: item.memo || '',
        raw_data: {},
        created_at: item.createdAt || new Date().toISOString(),
        updated_at: item.updatedAt || new Date().toISOString()
      };
    }

    function rowToLeaseMaintenance(row) {
      return {
        id: row.id,
        vehicleId: row.vehicle_id || '',
        maintenanceDate: row.maintenance_date || '',
        vehicleNumber: row.vehicle_number || '',
        description: row.description || '',
        maintenanceCost: Number(row.maintenance_cost || 0),
        partsCost: Number(row.parts_cost || 0),
        memo: row.memo || '',
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }

    function leaseContractToRow(item) {
      // rawData를 먼저 깔고, 계약/렌탈 일렌탈료·기사정보는 항상 최신 필드로 덮어쓴다.
      // (예전엔 rawData.dailyRent가 뒤에 덮어써서 차량 요금/구값이 기사앱에 남을 수 있었음)
      const dailyRent = Number(item.dailyCharge || item.dailyRent || 0);
      const weeklyRent = Number(item.weeklyRent || 0) || (dailyRent > 0 ? dailyRent * 7 : 0);
      const raw = {
        ...(item.rawData || {}),
        vehicleNumber: item.vehicleNumber || '',
        vehicleName: item.vehicleName || '',
        modelType: item.modelType || '',
        driverName: item.driverName || '',
        driverPhone: item.driverPhone || '',
        driverId: item.driverId || item.rawData?.driverId || '',
        deductionPlatform: item.deductionPlatform || item.rawData?.deductionPlatform || 'coupang',
        returnDate: item.returnDate || '',
        depositAmount: Number(item.depositAmount ?? item.penaltyFee ?? 0),
        weeklyRent,
        dailyRent,
        rentalDays: Number(item.rentalDays || 0),
        emptyDays: Number(item.emptyDays || 0),
        unpaidDays: Number(item.unpaidDays || 0),
        paidAmount: Number(item.paidAmount || 0),
        unpaidAmount: Number(item.unpaidAmount || 0),
        recoveredAmount: Number(item.recoveredAmount || 0),
        vehicleCost: Number(item.vehicleCost || 0),
        insuranceCost: Number(item.insuranceCost || 0),
        leaseCost: Number(item.leaseCost || 0),
        maintenanceCost: Number(item.maintenanceCost || 0),
        accidentCost: Number(item.accidentCost || 0),
        otherCost: Number(item.otherCost || 0),
        penaltyFee: Number(item.penaltyFee || 0),
        collectionStatus: item.collectionStatus || '',
        collectionMethods: item.collectionMethods || [],
        collectionMethod: item.collectionMethod || '',
        processedDate: item.processedDate || '',
        rentalRevenue: Number(item.rentalRevenue || 0),
        emptyLoss: Number(item.emptyLoss || 0),
        totalCost: Number(item.totalCost || 0),
        netProfit: Number(item.netProfit || 0),
        finalApplyEnabled: item.finalApplyEnabled != null
          ? Boolean(item.finalApplyEnabled)
          : Boolean(item.rawData?.finalApplyEnabled),
        deductStartDate: item.rawData?.deductStartDate || item.deductStartDate || item.startDate || ''
      };
      return {
        id: item.id,
        vehicle_id: item.vehicleId || null,
        contract_type: item.contractType || 'lease',
        start_date: item.startDate || null,
        end_date: item.endDate || null,
        daily_charge: dailyRent,
        daily_cost: Number(item.dailyCost || 0),
        status: item.status || 'active',
        memo: item.memo || '',
        raw_data: raw,
        created_at: item.createdAt || new Date().toISOString(),
        updated_at: item.updatedAt || new Date().toISOString()
      };
    }

    function rowToLeaseContract(row) {
      const raw = row.raw_data || {};
      return {
        id: row.id,
        vehicleId: row.vehicle_id || '',
        contractType: row.contract_type || 'lease',
        startDate: row.start_date || '',
        endDate: row.end_date || '',
        returnDate: raw.returnDate || '',
        dailyCharge: Number(row.daily_charge || 0),
        dailyCost: Number(row.daily_cost || 0),
        status: row.status || 'active',
        memo: row.memo || '',
        vehicleNumber: raw.vehicleNumber || '',
        vehicleName: raw.vehicleName || '',
        modelType: raw.modelType || '',
        driverName: raw.driverName || '',
        driverPhone: raw.driverPhone || '',
        driverId: raw.driverId || '',
        deductionPlatform: raw.deductionPlatform === 'baemin' ? 'baemin' : 'coupang',
        depositAmount: Number(raw.depositAmount ?? raw.penaltyFee ?? 0),
        weeklyRent: Number(raw.weeklyRent || 0),
        dailyRent: Number(raw.dailyRent || row.daily_charge || 0),
        rentalDays: Number(raw.rentalDays || 0),
        emptyDays: Number(raw.emptyDays || 0),
        unpaidDays: Number(raw.unpaidDays || 0),
        paidAmount: Number(raw.paidAmount || 0),
        unpaidAmount: Number(raw.unpaidAmount || 0),
        recoveredAmount: Number(raw.recoveredAmount || 0),
        vehicleCost: Number(raw.vehicleCost || 0),
        insuranceCost: Number(raw.insuranceCost || 0),
        leaseCost: Number(raw.leaseCost || 0),
        maintenanceCost: Number(raw.maintenanceCost || 0),
        accidentCost: Number(raw.accidentCost || 0),
        otherCost: Number(raw.otherCost || 0),
        penaltyFee: Number(raw.penaltyFee || 0),
        collectionStatus: raw.collectionStatus || '',
        collectionMethods: Array.isArray(raw.collectionMethods) ? raw.collectionMethods : [],
        collectionMethod: raw.collectionMethod || '',
        processedDate: raw.processedDate || '',
        rentalRevenue: Number(raw.rentalRevenue || 0),
        emptyLoss: Number(raw.emptyLoss || 0),
        totalCost: Number(raw.totalCost || 0),
        netProfit: Number(raw.netProfit || 0),
        rawData: raw,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }

    function leaseArrearToRow(item) {
      return {
        id: item.id,
        vehicle_id: item.vehicleId || null,
        contract_id: item.contractId || null,
        unpaid_days: Number(item.unpaidDays || 0),
        unpaid_amount: Number(item.unpaidAmount || 0),
        paid_amount: Number(item.paidAmount || 0),
        recovered_amount: Number(item.recoveredAmount || 0),
        collection_methods: item.collectionMethods || [],
        collection_status: item.collectionStatus || 'unpaid',
        processed_date: item.processedDate || null,
        memo: item.memo || '',
        raw_data: item.rawData || {},
        created_at: item.createdAt || new Date().toISOString(),
        updated_at: item.updatedAt || new Date().toISOString()
      };
    }

    function rowToLeaseArrear(row) {
      return {
        id: row.id,
        vehicleId: row.vehicle_id || '',
        contractId: row.contract_id || '',
        unpaidDays: Number(row.unpaid_days || 0),
        unpaidAmount: Number(row.unpaid_amount || 0),
        paidAmount: Number(row.paid_amount || 0),
        recoveredAmount: Number(row.recovered_amount || 0),
        collectionMethods: Array.isArray(row.collection_methods) ? row.collection_methods : [],
        collectionStatus: row.collection_status || 'unpaid',
        processedDate: row.processed_date || '',
        unpaidWeekStart: String(row.raw_data?.unpaidWeekStart || row.unpaid_week_start || '').slice(0, 10),
        memo: row.memo || '',
        rawData: row.raw_data || {},
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }

    function leaseProfitLogToRow(item) {
      return {
        id: item.id,
        vehicle_id: item.vehicleId || null,
        period_type: item.periodType || 'daily',
        period_start: item.periodStart || null,
        period_end: item.periodEnd || null,
        rental_revenue: Number(item.rentalRevenue || 0),
        lease_cost: Number(item.leaseCost || 0),
        insurance_cost: Number(item.insuranceCost || 0),
        other_cost: Number(item.otherCost || 0),
        maintenance_cost: Number(item.maintenanceCost || 0),
        accident_loss: Number(item.accidentLoss || 0),
        unpaid_amount: Number(item.unpaidAmount || 0),
        empty_loss: Number(item.emptyLoss || 0),
        empty_opportunity: Number(item.emptyOpportunity || 0),
        net_profit: Number(item.netProfit || 0),
        raw_data: item.rawData || {},
        created_at: item.createdAt || new Date().toISOString(),
        updated_at: item.updatedAt || new Date().toISOString()
      };
    }

    function rowToLeaseProfitLog(row) {
      return {
        id: row.id,
        vehicleId: row.vehicle_id || '',
        periodType: row.period_type || 'daily',
        periodStart: row.period_start || '',
        periodEnd: row.period_end || '',
        rentalRevenue: Number(row.rental_revenue || 0),
        leaseCost: Number(row.lease_cost || 0),
        insuranceCost: Number(row.insurance_cost || 0),
        otherCost: Number(row.other_cost || 0),
        maintenanceCost: Number(row.maintenance_cost || 0),
        accidentLoss: Number(row.accident_loss || 0),
        unpaidAmount: Number(row.unpaid_amount || 0),
        emptyLoss: Number(row.empty_loss || 0),
        emptyOpportunity: Number(row.empty_opportunity || 0),
        netProfit: Number(row.net_profit || 0),
        rawData: row.raw_data || {},
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }

    const TABLE_BACKED_KEYS = [
      {
        table: 'admin_schedules',
        key: keys.adminSchedules,
        label: 'schedules',
        fromRow: rowToSchedule,
        toRow: scheduleToRow,
        order: { column: 'date', ascending: true }
      },
      {
        table: 'payroll_slip_uploads',
        key: keys.payrollSlipUploads,
        label: 'payroll-slip-uploads',
        fromRow: rowToPayrollSlipUpload,
        toRow: payrollSlipUploadToRow,
        order: { column: 'uploaded_at', ascending: false }
      },
      {
        table: 'payroll_slip_lines',
        key: keys.payrollSlipLines,
        label: 'payroll-slip-lines',
        fromRow: rowToPayrollSlipLine,
        toRow: payrollSlipLineToRow,
        order: { column: 'pay_month', ascending: false }
      },
      {
        table: 'payroll_notices',
        key: keys.payrollNotices,
        label: 'payroll-notices',
        fromRow: rowToPayrollNotice,
        toRow: payrollNoticeToRow,
        order: { column: 'updated_at', ascending: false }
      },
      {
        table: 'admin_calls',
        key: keys.calls,
        label: 'calls',
        fromRow: rowToCall,
        toRow: callToRow,
        order: { column: 'date', ascending: true }
      },
      {
        table: 'admin_rejection_rates',
        key: keys.rejections,
        label: 'rejections',
        fromRow: rowToWeeklyRate,
        toRow: weeklyRateToRow,
        order: { column: 'week_start', ascending: false }
      },
      {
        table: 'admin_targets',
        key: keys.targets,
        label: 'targets',
        fromRow: rowToTarget,
        toRow: targetToRow,
        order: { column: 'month', ascending: false }
      },
      {
        table: 'daily_settlements',
        key: keys.settlements,
        label: 'daily-settlements',
        legacyKey: keys.settlements,
        fromRow: row => Mapper().rowToDailySettlement(row),
        toRow: item => Mapper().dailySettlementToRow(item),
        order: { column: 'period', ascending: false }
      },
      {
        table: 'weekly_settlements',
        key: keys.weeklySettlements,
        label: 'weekly-settlements',
        legacyKey: keys.weeklySettlements,
        fromRow: row => Mapper().rowToWeeklySettlementRecord(row),
        toRow: item => Mapper().weeklySettlementRecordToRow(item),
        order: { column: 'uploaded_at', ascending: false }
      },
      {
        table: 'settlement_upload_logs',
        key: keys.settlementUploadLogs,
        label: 'settlement-upload-logs',
        legacyKey: keys.settlementUploadLogs,
        fromRow: row => Mapper().rowToSettlementUploadLog(row),
        toRow: item => Mapper().settlementUploadLogToRow(item),
        order: { column: 'uploaded_at', ascending: false }
      },
      {
        table: 'settlement_unmatched',
        key: keys.settlementUnmatched,
        label: 'settlement-unmatched',
        legacyKey: keys.settlementUnmatched,
        fromRow: row => Mapper().rowToSettlementUnmatched(row),
        toRow: item => Mapper().settlementUnmatchedToRow(item),
        order: { column: 'saved_at', ascending: false }
      },
      {
        table: 'promotion_apply_results',
        key: keys.promotionApplyResults,
        label: 'promotion-apply-results',
        legacyKey: keys.promotionApplyResults,
        fromRow: row => Mapper().rowToPromotionApplyResult(row),
        toRow: item => Mapper().promotionApplyResultToRow(item),
        order: { column: 'created_at', ascending: false }
      },
      {
        table: 'lease_vehicles',
        key: keys.leaseVehicles,
        label: 'lease-vehicles',
        fromRow: rowToLeaseVehicle,
        toRow: leaseVehicleToRow,
        order: { column: 'updated_at', ascending: false }
      },
      {
        table: 'lease_contracts',
        key: keys.leaseContracts,
        label: 'lease-contracts',
        fromRow: rowToLeaseContract,
        toRow: leaseContractToRow,
        order: { column: 'start_date', ascending: false }
      },
      {
        table: 'lease_payments',
        key: keys.leasePayments,
        label: 'lease-payments',
        fromRow: rowToLeasePayment,
        toRow: leasePaymentToRow,
        order: { column: 'due_date', ascending: false }
      },
      {
        table: 'lease_accidents',
        key: keys.leaseAccidents,
        label: 'lease-accidents',
        fromRow: rowToLeaseAccident,
        toRow: leaseAccidentToRow,
        order: { column: 'accident_date', ascending: false }
      },
      {
        table: 'lease_maintenance',
        key: keys.leaseMaintenance,
        label: 'lease-maintenance',
        fromRow: rowToLeaseMaintenance,
        toRow: leaseMaintenanceToRow,
        order: { column: 'maintenance_date', ascending: false }
      },
      {
        table: 'lease_profit_logs',
        key: keys.leaseProfitLogs,
        label: 'lease-profit-logs',
        fromRow: rowToLeaseProfitLog,
        toRow: leaseProfitLogToRow,
        order: { column: 'period_start', ascending: false }
      },
      {
        table: 'lease_arrears',
        key: keys.leaseArrears,
        label: 'lease-arrears',
        fromRow: rowToLeaseArrear,
        toRow: leaseArrearToRow,
        order: { column: 'updated_at', ascending: false }
      }
    ];

    async function loadAdminSchedulesData(options = {}) {
      if (!keys.adminSchedules) return [];
      return loadTableCollection(TABLE_BACKED_KEYS[0], options);
    }

    async function loadTableBackedCollections(options = {}) {
      await Promise.all(TABLE_BACKED_KEYS.map(config => {
        if (!config.key) return Promise.resolve();
        return loadTableCollection(config, options);
      }));
    }

    async function persistAdminSchedules(value, options = {}) {
      const list = Array.isArray(value) ? value : [];
      await persistTableCollection('admin_schedules', keys.adminSchedules, list, scheduleToRow, options);
    }

    async function deleteAdminRejectionRatesByIds(ids = []) {
      const targetIds = [...new Set((ids || []).map(id => String(id || '').trim()).filter(Boolean))];
      if (!targetIds.length) return;
      if (!(await probeTable('admin_rejection_rates'))) return;

      const drop = new Set(targetIds);
      const list = getCache(keys.rejections, []).filter(item => !drop.has(item.id));
      stage(keys.rejections, list);
      window.BremDataCache?.set?.(keys.rejections, list, { source: 'write', tableLoaded: true });

      await deleteRowsInChunks('admin_rejection_rates', targetIds);

      if (!isLocalReadOnlySupabase()) {
        try {
          await client.from('settings').delete().eq('key', keys.rejections);
        } catch (error) {
          console.warn('[BREM] Legacy rejection settings cleanup skipped:', error.message || error);
        }
      }
    }

    async function deleteAdminTargetsByIds(ids = []) {
      const targetIds = [...new Set((ids || []).map(id => String(id || '').trim()).filter(Boolean))];
      if (!targetIds.length) return;
      if (!(await probeTable('admin_targets'))) return;

      const drop = new Set(targetIds);
      const list = getCache(keys.targets, []).filter(item => !drop.has(item.id));
      stage(keys.targets, list);
      window.BremDataCache?.set?.(keys.targets, list, { source: 'write', tableLoaded: true });

      await deleteRowsInChunks('admin_targets', targetIds);
    }

    async function deleteWeeklyTargetsByIds(ids = []) {
      const targetIds = [...new Set((ids || []).map(id => String(id || '').trim()).filter(Boolean))];
      if (!targetIds.length) return;

      const drop = new Set(targetIds);
      const list = getCache(keys.weeklyTargets, []).filter(item => !drop.has(item.id));
      stage(keys.weeklyTargets, list);
      window.BremDataCache?.set?.(keys.weeklyTargets, list, { source: 'write' });

      await persistSetting(keys.weeklyTargets, list);
    }

    async function deleteAdminCallsByIds(ids = []) {
      const targetIds = [...new Set((ids || []).map(id => String(id || '').trim()).filter(Boolean))];
      if (!targetIds.length) return;
      if (!(await probeTable('admin_calls'))) return;

      const drop = new Set(targetIds);
      const list = getCache(keys.calls, []).filter(call => !drop.has(call.id));
      stage(keys.calls, list);
      window.BremDataCache?.set?.(keys.calls, list, { source: 'write', tableLoaded: true });

      await deleteRowsInChunks('admin_calls', targetIds);
    }

    async function deleteAdminCallsByPeriod(platform, periodKey) {
      const p = String(platform || '').trim();
      const date = String(periodKey || '').slice(0, 10);
      if (!p || !date) return;
      if (!(await probeTable('admin_calls'))) return;

      const { data, error } = await client
        .from('admin_calls')
        .select('id')
        .eq('platform', p)
        .eq('date', date);
      if (error) throw error;

      const dbIds = (data || []).map(row => row.id).filter(Boolean);
      const drop = new Set(dbIds);
      const list = getCache(keys.calls, []);
      const next = list.filter(call => !drop.has(call.id));
      stage(keys.calls, next);
      window.BremDataCache?.set?.(keys.calls, next, { source: 'write', tableLoaded: true });

      if (dbIds.length) {
        await deleteRowsInChunks('admin_calls', dbIds);
      }
    }

    async function deleteDailySettlementsByIds(ids = []) {
      const targetIds = [...new Set((ids || []).map(id => String(id || '').trim()).filter(Boolean))];
      if (!targetIds.length) return;
      if (!(await probeTable('daily_settlements'))) return;

      const drop = new Set(targetIds);
      const list = getCache(keys.settlements, []).filter(item => !drop.has(item.id));
      stage(keys.settlements, list);
      window.BremDataCache?.set?.(keys.settlements, list, { source: 'write', tableLoaded: true });

      await deleteRowsInChunks('daily_settlements', targetIds);
    }

    async function persistCalls(value, options = {}) {
      await persistTableCollection('admin_calls', keys.calls, value, callToRow, options);
    }

    async function persistWeeklyRates(value, options = {}) {
      await persistTableCollection('admin_rejection_rates', keys.rejections, value, weeklyRateToRow, options);
      if (!isLocalReadOnlySupabase() && !options.incrementalRows?.length) {
        try {
          await client.from('settings').delete().eq('key', keys.rejections);
        } catch (error) {
          console.warn('[BREM] Legacy rejection settings cleanup skipped:', error.message || error);
        }
      }
    }

    async function persistMonthlyTargets(value, options = {}) {
      await persistTableCollection('admin_targets', keys.targets, value, targetToRow, options);
    }

    async function persistDailySettlements(value, options = {}) {
      await persistTableCollection('daily_settlements', keys.settlements, value, item => Mapper().dailySettlementToRow(item), options);
      if (!isLocalReadOnlySupabase() && !options.incrementalRows?.length) {
        try {
          await client.from('settings').delete().eq('key', keys.settlements);
        } catch (error) {
          console.warn('[BREM] Legacy daily settlement settings cleanup skipped:', error.message || error);
        }
      }
    }

    async function persistWeeklySettlements(value, options = {}) {
      await persistTableCollection('weekly_settlements', keys.weeklySettlements, value, item => Mapper().weeklySettlementRecordToRow(item), options);
      if (!isLocalReadOnlySupabase() && !options.incrementalRows?.length) {
        try {
          await client.from('settings').delete().eq('key', keys.weeklySettlements);
        } catch (error) {
          console.warn('[BREM] Legacy weekly settlement settings cleanup skipped:', error.message || error);
        }
      }
    }

    async function persistSettlementUploadLogs(value, options = {}) {
      await persistTableCollection('settlement_upload_logs', keys.settlementUploadLogs, value, item => Mapper().settlementUploadLogToRow(item), options);
      if (!isLocalReadOnlySupabase() && !options.incrementalRows?.length) {
        try {
          await client.from('settings').delete().eq('key', keys.settlementUploadLogs);
        } catch (error) {
          console.warn('[BREM] Legacy settlement upload log settings cleanup skipped:', error.message || error);
        }
      }
    }

    async function persistSettlementUnmatched(value, options = {}) {
      await persistTableCollection('settlement_unmatched', keys.settlementUnmatched, value, item => Mapper().settlementUnmatchedToRow(item), options);
      if (!isLocalReadOnlySupabase() && !options.incrementalRows?.length) {
        try {
          await client.from('settings').delete().eq('key', keys.settlementUnmatched);
        } catch (error) {
          console.warn('[BREM] Legacy settlement unmatched settings cleanup skipped:', error.message || error);
        }
      }
    }

    async function persistPromotionApplyResults(value, options = {}) {
      if (!(await probeTable('promotion_apply_results'))) {
        await persistSetting(keys.promotionApplyResults, value);
        return;
      }
      // [동시작업] 증분 저장이면 이번에 만진 결과만 업서트해 남의 결과를 덮지 않는다.
      const incremental = Array.isArray(options.incrementalRows) ? options.incrementalRows : null;
      const source = incremental?.length ? incremental : (value || []);
      const rows = source.map(item => Mapper().promotionApplyResultToRow(item)).filter(row => row.id);
      await upsertRowsInChunks('promotion_apply_results', rows);
      const deletedRowIds = Array.isArray(options.deletedRowIds)
        ? options.deletedRowIds.map(id => String(id || '').trim()).filter(Boolean)
        : [];
      if (deletedRowIds.length) {
        await deleteRowsInChunks('promotion_apply_results', deletedRowIds);
      }
      setCache(keys.promotionApplyResults, value);
      loadedTableKeys.add(keys.promotionApplyResults);
      window.BremDataCache?.set?.(keys.promotionApplyResults, value, { source: 'write', tableLoaded: true });
    }

    async function deletePromotionApplyResultById(id) {
      const targetId = String(id || '').trim();
      if (!targetId) return;
      if (!(await probeTable('promotion_apply_results'))) return;
      await deleteRowsInChunks('promotion_apply_results', [targetId]);
    }

    // [동시작업] egress 최소화용 가벼운 변경 신호. 행 전체를 받지 않고
    // "총 개수 + 가장 최근 updated_at" 한 줄만 읽어 revision 문자열을 만든다.
    // 이 값이 바뀌었을 때만 호출부가 전체 목록을 다시 받는다.
    async function fetchOperationTableRevision(tableName) {
      if (isLocalReadOnlySupabase()) return null;
      const table = String(tableName || '').trim();
      if (!table) return null;
      if (!(await probeTable(table))) return null;
      const { data, count, error } = await client
        .from(table)
        .select('updated_at', { count: 'exact' })
        .order('updated_at', { ascending: false })
        .limit(1);
      if (error) throw error;
      const latest = Array.isArray(data) && data[0] ? (data[0].updated_at || '') : '';
      return `${count ?? 0}:${latest || ''}`;
    }

    // [동시작업] settings 블롭 키(직계약 주정산서 등)의 변경 신호. updated_at만 읽는다.
    async function fetchSettingRevision(key) {
      if (isLocalReadOnlySupabase()) return null;
      const settingKey = String(key || '').trim();
      if (!settingKey) return null;
      const { data, error } = await client
        .from('settings')
        .select('updated_at')
        .eq('key', settingKey)
        .maybeSingle();
      if (error) throw error;
      return data ? (data.updated_at || '') : '';
    }

    async function loadNotices(options = {}) {
      if (!options.force && window.BremDataCache?.isValid(keys.notices)) {
        const cached = window.BremDataCache.getData(keys.notices);
        if (Array.isArray(cached)) {
          setCache(keys.notices, cached);
          loadedTableKeys.add(keys.notices);
          window.BremDataCache?.logDataSource?.('notices', true);
          return cached;
        }
      }

      window.BremPerf?.time?.('notices.fetch');
      window.BremDataCache?.logDataSource?.('notices', false);
      const limit = Number(options.limit) > 0 ? Number(options.limit) : null;
      let query = client
        .from('notices')
        .select(NOTICE_SELECT)
        .order('pinned', { ascending: false })
        .order('created_at', { ascending: false });
      if (limit) query = query.limit(limit);
      const { data, error } = await query;
      window.BremPerf?.timeEnd?.('notices.fetch');
      if (error) throw error;
      const value = (data || []).map(row => Mapper().rowToNotice(row));
      if (options.append && cache.has(keys.notices)) {
        const merged = new Map(getCache(keys.notices, []).map(item => [item.id, item]));
        value.forEach(item => merged.set(item.id, item));
        setCache(keys.notices, Array.from(merged.values()));
      } else {
        setCache(keys.notices, value);
      }
      loadedTableKeys.add(keys.notices);
      window.BremDataCache?.set?.(keys.notices, getCache(keys.notices, value));
      return value;
    }

    async function loadPromotions(options = {}) {
      if (!options.force && window.BremDataCache?.isValid(keys.promotionRules)) {
        const cached = window.BremDataCache.getData(keys.promotionRules);
        if (Array.isArray(cached)) {
          setCache(keys.promotionRules, cached);
          loadedTableKeys.add(keys.promotionRules);
          window.BremDataCache?.logDataSource?.('promotions', true);
          return cached;
        }
      }

      window.BremPerf?.time?.('promotions.fetch');
      window.BremDataCache?.logDataSource?.('promotions', false);
      const { data, error } = await client
        .from('promotions')
        .select(PROMOTION_SELECT)
        .order('created_at', { ascending: false });
      window.BremPerf?.timeEnd?.('promotions.fetch');
      if (error) throw error;
      const value = (data || []).map(row => Mapper().rowToPromotion(row));
      setCache(keys.promotionRules, value);
      loadedTableKeys.add(keys.promotionRules);
      window.BremDataCache?.set?.(keys.promotionRules, value);
      return value;
    }

    async function loadMissions(options = {}) {
      if (!options.force && window.BremDataCache?.isValid(keys.missions)) {
        const cached = window.BremDataCache.getData(keys.missions);
        if (Array.isArray(cached)) {
          setCache(keys.missions, cached);
          loadedTableKeys.add(keys.missions);
          return cached;
        }
      }

      window.BremPerf?.time?.('missions.fetch');
      const { data, error } = await client
        .from('missions')
        .select(MISSION_SELECT)
        .order('created_at', { ascending: true });
      window.BremPerf?.timeEnd?.('missions.fetch');
      if (error) throw error;
      const value = (data || []).map(row => Mapper().rowToMission(row));
      setCache(keys.missions, value);
      loadedTableKeys.add(keys.missions);
      window.BremDataCache?.set?.(keys.missions, value, { tableLoaded: true });
      return value;
    }

    async function loadRiderInquiries(options = {}) {
      if (!options.force && window.BremDataCache?.isValid(keys.riderInquiries)) {
        const cached = window.BremDataCache.getData(keys.riderInquiries);
        if (Array.isArray(cached)) {
          setCache(keys.riderInquiries, cached);
          loadedTableKeys.add(keys.riderInquiries);
          return cached;
        }
      }

      window.BremPerf?.time?.('riderInquiries.fetch');
      const { data, error } = await client
        .from('rider_inquiries')
        .select(INQUIRY_SELECT)
        .order('created_at', { ascending: false });
      window.BremPerf?.timeEnd?.('riderInquiries.fetch');
      if (error) throw error;
      const value = (data || []).map(row => Mapper().rowToInquiry(row));
      setCache(keys.riderInquiries, value);
      loadedTableKeys.add(keys.riderInquiries);
      window.BremDataCache?.set?.(keys.riderInquiries, value);
      return value;
    }

    async function loadRiders(options = {}) {
      const force = options.force === true;
      const append = options.append === true;
      const hasFilter = Boolean(String(options.search || '').trim())
        || (options.status && options.status !== '전체');

      if (!force && !append && !hasFilter && window.BremDataCache?.isValid(keys.drivers)) {
        const cached = window.BremDataCache.getData(keys.drivers);
        if (Array.isArray(cached)) {
          window.BremDataCache?.logDataSource?.('riders', true);
          setCache(keys.drivers, cached);
          loadedTableKeys.add(keys.drivers);
          ridersMeta = {
            total: cached.length,
            hasMore: false,
            pageSize: DEFAULT_RIDER_PAGE_SIZE,
            offset: 0
          };
          return { riders: cached, meta: ridersMeta, cached: true };
        }
      }

      window.BremPerf?.time?.('riders.fetch');
      const pageSize = Math.min(Math.max(Number(options.limit) || DEFAULT_RIDER_PAGE_SIZE, 1), 200);
      const offset = Math.max(Number(options.offset) || 0, 0);

      const status = String(options.status || '').trim();
      const search = String(options.search || '').trim();

      const riderVariants = options.view === 'list'
        ? RIDER_LIST_SELECT_VARIANTS
        : RIDER_SELECT_VARIANTS;

      const { data, error, count } = await queryRidersWithSelectFallback(riderVariants, selectColumns => {
        window.BremDataCache?.logDataSource?.('riders', false);
        let nextQuery = client
          .from('riders')
          .select(selectColumns, { count: 'exact' })
          .order('created_at', { ascending: false })
          .range(offset, offset + pageSize - 1);
        if (status && status !== '전체' && status !== 'all') {
          nextQuery = status === 'active'
            ? nextQuery.not('status', 'in', '("휴무","퇴사")')
            : nextQuery.eq('status', status);
        }
        if (search) nextQuery = nextQuery.ilike('name', `%${search}%`);
        return nextQuery;
      });
      window.BremPerf?.timeEnd?.('riders.fetch');
      if (error) throw error;

      const page = (data || []).map(row => Mapper().rowToRider(row));
      let merged = append ? mergeRidersById(getCache(keys.drivers, []), page) : page;
      if (window.BremStorage?.dedupeDriversList) {
        merged = window.BremStorage.dedupeDriversList(merged);
      }
      setCache(keys.drivers, merged);
      ridersMeta = {
        total: count ?? merged.length,
        // count(전체 건수)를 못 구하면(RLS·HEAD count 실패 등) 0으로 보고 조기 종료되어
        // 기사목록이 1페이지에서 잘리는 문제가 있었다. count 미상이면 "꽉 찬 페이지면 더 있다"로
        // 판단해 마지막(부분) 페이지가 올 때까지 계속 로드한다. → 누락 방지.
        hasMore: count != null
          ? (offset + page.length < count)
          : (page.length >= pageSize),
        pageSize,
        offset
      };
      loadedTableKeys.add(keys.drivers);
      if (!append && !hasFilter) {
        window.BremDataCache?.set?.(keys.drivers, merged);
      }
      return { riders: merged, meta: ridersMeta };
    }

    async function loadKey(key, options = {}) {
      if (key === keys.drivers) return loadRiders(options);
      if (key === keys.notices) return loadNotices(options);
      if (key === keys.promotionRules) return loadPromotions(options);
      if (key === keys.riderInquiries) return loadRiderInquiries(options);
      if (key === keys.missions) return loadMissions(options);
      const backed = TABLE_BACKED_KEYS.find(config => config.key === key);
      if (backed) {
        let tableOptions = options;
        if (key === keys.calls && !options.allHistory) {
          tableOptions = {
            ...options,
            sinceDate: options.sinceDate || getDefaultCallsSinceDate(),
            untilDate: options.untilDate || undefined,
            mergeWithExisting: options.mergeWithExisting === true
          };
        }
        if (key === keys.settlements && options.sinceDate) {
          tableOptions = {
            ...options,
            sinceDate: String(options.sinceDate).slice(0, 10),
            untilDate: options.untilDate ? String(options.untilDate).slice(0, 10) : undefined,
            mergeWithExisting: options.mergeWithExisting === true
          };
        }
        // 거절율은 예전에 여기서 무조건 allHistory=true 로 덮어써서, 대시보드 첫 로딩에도
        // 테이블 전체(수년치)를 받아왔다. 호출자 옵션을 그대로 따르고(기본 2년) 거절율 메뉴만
        // 전체 이력을 요청한다.
        if (backed.legacyKey) return loadTableWithLegacyFallback(backed, tableOptions);
        return loadTableCollection(backed, tableOptions);
      }
      return null;
    }

    async function ensureKeysLoaded(targetKeys = [], options = {}) {
      await hydrateCore();
      const unique = [...new Set((targetKeys || []).filter(isTableKey))];
      const force = options.force === true;
      const missing = [];

      unique.forEach(key => {
        if (force) {
          loadedTableKeys.delete(key);
          missing.push(key);
          return;
        }
        if (loadedTableKeys.has(key)) {
          if (window.BremDataCache?.isValid(key)) return;
          loadedTableKeys.delete(key);
        }

        const cached = window.BremDataCache?.getData(key);
        // 빈 배열은 "로드 완료"로 보지 않음 — calls/settlements 가 []로 굳으면 콜수·배달료 0 고착
        if (Array.isArray(cached) && cached.length > 0) {
          setCache(key, cached);
          loadedTableKeys.add(key);
          return;
        }

        missing.push(key);
      });

      if (!missing.length) return { ok: true, cached: true };

      window.BremPerf?.time?.('storage.ensureKeysLoaded');
      await Promise.all(missing.map(key => window.BremDataCache.runOnce(`load:${key}`, () => loadKey(key, {
        ...(options[key] || options),
        force
      }))));
      window.BremPerf?.timeEnd?.('storage.ensureKeysLoaded');
      return { ok: true };
    }

    function invalidateKeys(targetKeys = []) {
      (targetKeys || []).forEach(key => {
        if (!isTableKey(key)) return;
        loadedTableKeys.delete(key);
        keyLoadPromises.delete(key);
        window.BremDataCache?.invalidate?.(key);
      });
    }

    async function hydrateCore() {
      if (coreHydrated) return;

      if (window.BremDataCache?.isCoreReady?.()) {
        const snapshot = window.BremDataCache.getData('__settings_snapshot__');
        if (Array.isArray(snapshot) && snapshot.length) {
          let restored = 0;
          snapshot.forEach(key => {
            if (isTableKey(key)) return;
            const cached = window.BremDataCache.getData(key);
            if (cached !== null && cached !== undefined) {
              setCache(key, cached);
              restored += 1;
            }
          });
          if (restored > 0) {
            coreHydrated = true;
            window.BremDataCache?.logDataSource?.('settings', true);
            if (window.BremDataCache?.isValid?.(keys.adminSchedules)) {
              window.BremDataCache?.logDataSource?.('schedules', true);
            }
            return;
          }
        }
      }

      window.BremPerf?.time?.('storage.hydrateCore');
      await loadSettings();
      coreHydrated = true;
      window.BremDataCache?.markCoreReady?.();
      window.BremDataCache?.set?.('__settings_snapshot__', Array.from(cache.keys()).filter(key => !isTableKey(key)));
      window.BremPerf?.timeEnd?.('storage.hydrateCore');
    }

    async function reloadSettingKey(key) {
      const { data, error } = await client.from('settings').select('key,value').eq('key', key).maybeSingle();
      if (error) throw error;
      if (data) {
        setCache(key, data.value);
        window.BremDataCache?.set?.(key, data.value);
      }
      return data?.value ?? null;
    }

    async function hydrate(options = {}) {
      const skip = new Set(options.skipKeys || []);
      window.BremPerf?.time?.('storage.hydrate');
      await hydrateCore();

      const tasks = [];
      if (!skip.has(keys.drivers)) {
        tasks.push(loadRiders({ limit: DEFAULT_RIDER_PAGE_SIZE }));
      } else {
        setCache(keys.drivers, getCache(keys.drivers, []));
      }
      if (!skip.has(keys.notices)) tasks.push(loadNotices());
      if (!skip.has(keys.promotionRules)) tasks.push(loadPromotions());
      if (!skip.has(keys.riderInquiries)) tasks.push(loadRiderInquiries());

      if (tasks.length) await Promise.all(tasks);
      window.BremPerf?.timeEnd?.('storage.hydrate');
    }

    async function upsertRider(driver) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      const row = Mapper().riderToRow(driver);
      if (!row.id) throw new Error('기사 ID가 없습니다.');
      await upsertRiderRows([row]);
    }

    async function persistRiders(value) {
      if (window.BremStorageGuard?.isProductionMode?.()) {
        console.warn('[BREM] Client-side bulk rider persist is blocked in production.');
        return;
      }
      const rows = (value || []).map(item => Mapper().riderToRow(item)).filter(row => row.id);
      if (!rows.length) return;
      await upsertRiderRows(rows);
    }

    async function deleteRider(id) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      const riderId = String(id || '').trim();
      if (!riderId) return;
      const { error } = await client.from('riders').delete().eq('id', riderId);
      if (error) throw error;
    }

    async function reloadRiders(options = {}) {
      invalidateKeys([keys.drivers]);
      return loadRiders(options);
    }

    async function upsertTableRows(table, rows) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      if (!rows.length) return;
      const { error } = await client.from(table).upsert(rows, { onConflict: 'id' });
      if (error) throw error;
    }

    async function deleteTableRow(table, id) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      const rowId = String(id || '').trim();
      if (!rowId) return;
      const { error } = await client.from(table).delete().eq('id', rowId);
      if (error) throw error;
    }

    const TABLE_BY_KEY = {
      [keys.notices]: 'notices',
      [keys.promotionRules]: 'promotions',
      [keys.riderInquiries]: 'rider_inquiries',
      [keys.missions]: 'missions'
    };

    function validatePersistPayload(key, value, options = {}) {
      const guard = window.BremStorageGuard;
      if (!guard) return { ok: true };
      return guard.validatePersist(key, value, options);
    }

    async function persistMissions(value) {
      const rows = (value || []).map(item => Mapper().missionToRow(item)).filter(row => row.id);
      const check = validatePersistPayload(keys.missions, value);
      if (!check.ok) {
        window.BremStorageGuard?.logBlocked?.(check);
        throw new Error(check.message || '미션 저장이 차단되었습니다.');
      }
      await upsertTableRows('missions', rows);
      loadedTableKeys.add(keys.missions);
    }

    async function upsertMission(mission) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      const row = Mapper().missionToRow(mission);
      if (!row.id) throw new Error('미션 ID가 없습니다.');
      const { error } = await client.from('missions').upsert(row, { onConflict: 'id' });
      if (error) throw error;

      const list = getCache(keys.missions, []);
      const exists = list.some(item => item.id === mission.id);
      const next = exists
        ? list.map(item => (item.id === mission.id ? mission : item))
        : [mission, ...list];
      setCache(keys.missions, next);
      loadedTableKeys.add(keys.missions);
      window.BremDataCache?.set?.(keys.missions, next);
      return mission;
    }

    async function fetchMissionById(id) {
      const missionId = String(id || '').trim();
      if (!missionId) return null;
      const { data, error } = await client
        .from('missions')
        .select(MISSION_SELECT)
        .eq('id', missionId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const mission = Mapper().rowToMission(data);
      const list = getCache(keys.missions, []);
      const next = list.some(item => item.id === mission.id)
        ? list.map(item => (item.id === mission.id ? mission : item))
        : [...list, mission];
      setCache(keys.missions, next);
      window.BremDataCache?.set?.(keys.missions, next);
      loadedTableKeys.add(keys.missions);
      return mission;
    }

    function inquiryRaw(value) {
      if (!value) return {};
      if (typeof value === 'object') return { ...value };
      if (typeof value === 'string') {
        try {
          const parsed = JSON.parse(value);
          if (parsed && typeof parsed === 'object') return { ...parsed };
        } catch {
          /* raw_data가 문자로 오면 답장이 빠지지 않게 한 번 더 읽는다 */
        }
      }
      return {};
    }

    async function persistRiderInquiries(value) {
      const incoming = (value || []).map(item => Mapper().inquiryToRow(item)).filter(row => row.id);
      const check = validatePersistPayload(keys.riderInquiries, value);
      if (!check.ok) {
        window.BremStorageGuard?.logBlocked?.(check);
        throw new Error(check.message || '문의 저장이 차단되었습니다.');
      }
      if (!incoming.length) return;

      const { data, error } = await client
        .from('rider_inquiries')
        .select('id,status,raw_data,updated_at,created_at');
      if (error) throw error;

      const existing = new Map((data || []).map(row => [String(row.id), row]));
      const replyKeys = ['adminReply', 'adminRepliedAt', 'adminReplyBy', 'adminReplyById', 'riderAckAt'];
      const statusRank = { new: 0, read: 1, done: 2 };
      const now = Date.now();
      const rows = [];

      incoming.forEach(row => {
        const prev = existing.get(String(row.id));
        if (!prev) {
          const created = Date.parse(row.created_at || '') || 0;
          if (!created || now - created > 2 * 60 * 1000) return;
          rows.push(row);
          return;
        }

        const prevRaw = inquiryRaw(prev.raw_data);
        const nextRaw = inquiryRaw(row.raw_data);
        replyKeys.forEach(key => {
          if (!String(nextRaw[key] || '').trim() && prevRaw[key]) nextRaw[key] = prevRaw[key];
        });

        const prevAt = Date.parse(prev.updated_at || '') || 0;
        const nextAt = Date.parse(row.updated_at || '') || 0;
        let status = String(row.status || prev.status || 'new');
        const incomingNewer = nextAt > prevAt + 1000;
        const incomingRank = statusRank[status] ?? 0;
        const previousRank = statusRank[String(prev.status || '')] ?? 0;
        if (!incomingNewer && incomingRank < previousRank) {
          status = String(prev.status || status);
        }
        if (!incomingNewer) {
          replyKeys.forEach(key => {
            if (prevRaw[key]) nextRaw[key] = prevRaw[key];
          });
        }
        nextRaw.status = status;

        const unchanged = status === String(prev.status || '')
          && replyKeys.every(key => String(nextRaw[key] || '') === String(prevRaw[key] || ''));
        if (unchanged) return;

        rows.push({
          ...row,
          status,
          raw_data: { ...prevRaw, ...nextRaw },
          updated_at: incomingNewer ? (row.updated_at || prev.updated_at) : (prev.updated_at || row.updated_at)
        });
      });

      if (!rows.length) return;
      await upsertTableRows('rider_inquiries', rows);
      loadedTableKeys.add(keys.riderInquiries);
    }

    async function persistNotices(value) {
      const rows = (value || []).map(item => Mapper().noticeToRow(item)).filter(row => row.id);
      const check = validatePersistPayload(keys.notices, value);
      if (!check.ok) {
        window.BremStorageGuard?.logBlocked?.(check);
        throw new Error(check.message || '공지 저장이 차단되었습니다.');
      }
      await upsertTableRows('notices', rows);
      loadedTableKeys.add(keys.notices);
    }

    async function persistPromotions(value) {
      const rows = (value || []).map(item => Mapper().promotionToRow(item)).filter(row => row.id);
      const check = validatePersistPayload(keys.promotionRules, value);
      if (!check.ok) {
        window.BremStorageGuard?.logBlocked?.(check);
        throw new Error(check.message || '프로모션 저장이 차단되었습니다.');
      }
      await upsertRowsInChunks('promotions', rows);
      loadedTableKeys.add(keys.promotionRules);
    }

    async function persistSetting(key, value) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      const { error } = await client.from('settings').upsert({
        key,
        value,
        updated_at: new Date().toISOString()
      }, { onConflict: 'key' });
      if (error) throw error;
    }

    const persistHandlers = {
      [keys.drivers]: persistRiders,
      [keys.notices]: persistNotices,
      [keys.promotionRules]: persistPromotions,
      [keys.riderInquiries]: persistRiderInquiries,
      [keys.missions]: persistMissions
    };

    // settings JSON 은 키 하나에 전체가 들어 있어, 탭 캐시 값을 그대로 올리면
    // 그 사이 다른 탭·PC가 저장한 내용이 지워진다.
    // 서버 최신값 위에 이번 변경(rebaseOps)만 다시 적용하고, updated_at 이 그대로일 때만 쓴다.
    async function persistSettingRebased(key, rebaseOps, options = {}) {
      const MAX_ATTEMPTS = 6;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const { data, error } = await client
          .from('settings')
          .select('value,updated_at')
          .eq('key', key)
          .maybeSingle();
        if (error) throw error;
        let next = data?.value ?? null;
        if (typeof next === 'string') {
          try { next = JSON.parse(next); } catch (_) { /* 원본 유지 */ }
        }
        rebaseOps.forEach(op => {
          const result = op(next);
          if (result !== undefined) next = result;
        });
        const check = validatePersistPayload(key, next, options);
        if (!check.ok) {
          window.BremStorageGuard?.logBlocked?.(check);
          if (check.blocked) return null;
          throw new Error(check.message || '데이터 저장이 보호 정책에 의해 차단되었습니다.');
        }
        const now = new Date().toISOString();
        if (!data) {
          const { error: insertError } = await client
            .from('settings')
            .insert({ key, value: next, updated_at: now });
          if (!insertError) return next;
          if (String(insertError.code || '') === '23505') continue;
          throw insertError;
        }
        let query = client.from('settings').update({ value: next, updated_at: now }).eq('key', key);
        query = data.updated_at ? query.eq('updated_at', data.updated_at) : query.is('updated_at', null);
        const { data: updated, error: updateError } = await query.select('key');
        if (updateError) throw updateError;
        if (Array.isArray(updated) && updated.length) return next;
        await new Promise(resolve => setTimeout(resolve, 150 + Math.random() * 350));
      }
      throw new Error('다른 화면에서 같은 데이터를 동시에 저장하고 있어 저장하지 못했습니다. 잠시 후 다시 눌러주세요.');
    }

    async function persistQueuedEntry(key, value, options = {}) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      const check = validatePersistPayload(key, value, options);
      if (!check.ok) {
        if (check.blocked) {
          window.BremStorageGuard?.logBlocked?.(check);
          return;
        }
        window.BremStorageGuard?.logBlocked?.(check);
        throw new Error(check.message || '데이터 저장이 보호 정책에 의해 차단되었습니다.');
      }
      const rebaseOps = Array.isArray(options.rebaseOps) ? options.rebaseOps : null;
      if (rebaseOps?.length && !persistHandlers[key] && !isTableKey(key)) {
        const merged = await persistSettingRebased(key, rebaseOps, options);
        // 저장 중에 이 탭에서 또 고친 값이 대기 중이면, 그 값이 다음 저장에서 다시 합쳐진다.
        if (merged != null && !pendingPersist.has(key)) {
          setCache(key, merged);
          window.BremDataCache?.set?.(key, merged);
        }
        return;
      }
      if (persistHandlers[key]) {
        await persistHandlers[key](value, options);
      } else if (key === keys.adminSchedules) {
        await persistAdminSchedules(value, options);
      } else if (key === keys.calls) {
        await persistCalls(value, options);
      } else if (key === keys.rejections) {
        await persistWeeklyRates(value, options);
      } else if (key === keys.targets) {
        await persistMonthlyTargets(value, options);
      } else if (key === keys.settlements) {
        await persistDailySettlements(value, options);
      } else if (key === keys.weeklySettlements) {
        await persistWeeklySettlements(value, options);
      } else if (key === keys.settlementUploadLogs) {
        await persistSettlementUploadLogs(value, options);
      } else if (key === keys.settlementUnmatched) {
        await persistSettlementUnmatched(value, options);
      } else if (key === keys.promotionApplyResults) {
        await persistPromotionApplyResults(value, options);
      } else {
        const backed = TABLE_BACKED_KEYS.find(config => config.key === key);
        if (backed) {
          await persistTableCollection(backed.table, backed.key, value, backed.toRow, options);
          loadedTableKeys.add(backed.key);
          return;
        }
        await persistSetting(key, value);
      }
    }

    async function drainPersistQueue() {
      while (pendingPersist.size) {
        const batch = new Map(pendingPersist);
        pendingPersist.clear();
        for (const [key, payload] of batch) {
          await persistQueuedEntry(key, payload.value, payload.options);
        }
      }
    }

    function mergeQueuedPersistOptions(prev, next = {}) {
      if (!prev) return next || {};
      const merged = { ...prev, ...next };
      const prevInc = Array.isArray(prev.incrementalRows) ? prev.incrementalRows : null;
      const nextInc = Array.isArray(next.incrementalRows) ? next.incrementalRows : null;
      // 둘 다 변경 목록일 때만 증분 저장으로 올린다. 한쪽이라도 전체값이면 최신 전체값을 저장하고,
      // 대기 중이던 변경 행은 queuePersist 가 그 전체값에 다시 합친다.
      if (prevInc && nextInc) {
        const byId = new Map();
        [...prevInc, ...nextInc].forEach(row => {
          const id = String(row?.id || '').trim();
          if (id) byId.set(id, row);
        });
        merged.incrementalRows = [...byId.values()];
      } else {
        delete merged.incrementalRows;
      }
      const deletedRowIds = new Set([
        ...(Array.isArray(prev.deletedRowIds) ? prev.deletedRowIds : []),
        ...(Array.isArray(next.deletedRowIds) ? next.deletedRowIds : [])
      ].map(id => String(id || '').trim()).filter(Boolean));
      if (deletedRowIds.size) merged.deletedRowIds = [...deletedRowIds];
      if (Array.isArray(merged.incrementalRows) && deletedRowIds.size) {
        merged.incrementalRows = merged.incrementalRows.filter(row => !deletedRowIds.has(String(row?.id || '').trim()));
      }
      // 변경 목록은 이어 붙인다. 한쪽이라도 전체값 저장이면 전체값(최신)으로 올린다.
      const prevOps = Array.isArray(prev.rebaseOps) ? prev.rebaseOps : null;
      const nextOps = Array.isArray(next.rebaseOps) ? next.rebaseOps : null;
      if (prevOps && nextOps) merged.rebaseOps = [...prevOps, ...nextOps];
      else delete merged.rebaseOps;
      merged.allowEmpty = Boolean(prev.allowEmpty || next.allowEmpty);
      merged.deleteOnly = Boolean(prev.deleteOnly && next.deleteOnly) && !merged.incrementalRows;
      return merged;
    }

    function queuePersist(key, value, options = {}) {
      if (isLocalReadOnlySupabase()) return noopLocalPersist();
      if (key === keys.adminAccounts || key === keys.adminCredentials) {
        return noopLocalPersist();
      }
      const prev = pendingPersist.get(key);
      const mergedOptions = prev ? mergeQueuedPersistOptions(prev.options, options) : options;
      let nextValue = value;
      const pendingIncremental = [
        ...(Array.isArray(prev?.options?.incrementalRows) ? prev.options.incrementalRows : []),
        ...(Array.isArray(options.incrementalRows) ? options.incrementalRows : [])
      ];
      // 전체값 저장이 바로 이어져도, 삭제 저장이 아니면 직전 변경 행을 값에 남긴다.
      // 이걸 빼면 일정산 파일 앞부분처럼 방금 넣은 행이 서버에 안 올라갈 수 있다.
      const nextIsDelete = options.allowEmpty === true || options.deleteOnly === true;
      if (prev && pendingIncremental.length && Array.isArray(value) && !nextIsDelete) {
        const deleted = new Set((mergedOptions.deletedRowIds || []).map(id => String(id || '').trim()).filter(Boolean));
        const byId = new Map();
        value.forEach(row => {
          const id = String(row?.id || '').trim();
          if (id) byId.set(id, row);
        });
        pendingIncremental.forEach(row => {
          const id = String(row?.id || '').trim();
          if (!id || deleted.has(id) || byId.has(id)) return;
          byId.set(id, row);
        });
        nextValue = [...byId.values()];
      }
      if (nextValue !== value) {
        setCache(key, nextValue);
        if (isTableKey(key)) {
          window.BremDataCache?.set?.(key, nextValue, { source: 'write', tableLoaded: true });
        }
      }
      pendingPersist.set(key, { value: nextValue, options: mergedOptions });
      persistQueue = persistQueue.then(async () => {
        await drainPersistQueue();
      });

      persistQueue = persistQueue.catch(error => {
        document.dispatchEvent(new CustomEvent('brem-storage-persist-error', {
          detail: { key, message: error.message || String(error) }
        }));
        throw error;
      });

      return persistQueue;
    }

    function stage(key, value) {
      setCache(key, value);
      if (isTableKey(key)) {
        loadedTableKeys.add(key);
        window.BremDataCache?.set?.(key, value, { tableLoaded: true });
      }
    }

    return {
      type: 'supabase',
      isHydrated() {
        return coreHydrated;
      },
      isKeyLoaded(key) {
        return !isTableKey(key) || loadedTableKeys.has(key);
      },
      getRidersMeta() {
        return { ...ridersMeta };
      },
      hydrate,
      hydrateCore,
      ensureKeysLoaded,
      invalidateKeys,
      reloadRiders,
      reloadSettingKey,
      fetchMissionById,
      deleteRider,
      deleteTableRow,
      deletePromotionApplyResultById,
      fetchOperationTableRevision,
      fetchSettingRevision,
      upsertMission,
      upsertRider,
      stage,
      enqueuePersist(key, value, options = {}) {
        return queuePersist(key, value, options);
      },
      deleteAdminCallsByPeriod,
      deleteAdminCallsByIds,
      deleteDailySettlementsByIds,
      deleteAdminRejectionRatesByIds,
      deleteAdminTargetsByIds,
      deleteWeeklyTargetsByIds,
      flush() {
        return persistQueue;
      },
      read(key, fallback) {
        return getCache(key, fallback);
      },
      readRaw(key) {
        if (!cache.has(key)) return { exists: false, value: null };
        return { exists: true, value: cache.get(key) };
      },
      write(key, value, options = {}) {
        stage(key, value);
        if (isLocalReadOnlySupabase()) return noopLocalPersist();
        return queuePersist(key, value, options);
      },
      remove(key) {
        if (isLocalReadOnlySupabase()) {
          cache.delete(key);
          invalidateKeys([key]);
          return noopLocalPersist();
        }
        if (isTableKey(key)) {
          const guard = window.BremStorageGuard;
          if (guard?.isProductionMode?.()) {
            console.error('[BREM Data Guard] 운영 환경에서 테이블 전체 삭제(remove)는 차단됩니다:', key);
            guard?.logBlocked?.({ message: `[데이터 보호] ${key} 전체 삭제가 차단되었습니다.` });
            return;
          }
          cache.delete(key);
          invalidateKeys([key]);
          return;
        }
        cache.delete(key);
        invalidateKeys([key]);
        persistQueue = persistQueue.then(async () => {
          if (isLocalReadOnlySupabase()) return;
          await client.from('settings').delete().eq('key', key);
        }).catch(error => {
          console.error('[BremSupabaseStorageAdapter] remove failed:', key, error);
        });
      },
      has(key) {
        return cache.has(key);
      },
      listBremKeys() {
        return Array.from(cache.keys()).filter(key => key.startsWith('brem_')).sort();
      },
      getMissingOperationTables() {
        return TABLE_BACKED_KEYS
          .map(config => config.table)
          .filter(table => tableAvailability.has(table) && tableAvailability.get(table) === false);
      },
      isOperationTableAvailable(tableName) {
        if (!tableAvailability.has(tableName)) return null;
        return tableAvailability.get(tableName);
      },
      probeOperationTables
    };
  }

  return { createSupabaseAdapter, DEFAULT_RIDER_PAGE_SIZE };
})();
