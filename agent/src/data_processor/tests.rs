use serial_test::serial;

use super::store::{
    CpuSeriesPoint, EventLoopSeriesPoint, MemorySeriesPoint, PartialProcessStore, ProcessMetrics,
    ProcessSeries, ProcessStore, Store, MAX_SERIES_POINTS, MAX_SERIES_WINDOW_MS, PROCESS_DATA,
};

fn clear_store() {
    PROCESS_DATA.lock().unwrap().clear();
}

fn make_store_entry(heartbeat: u64) -> ProcessStore {
    ProcessStore {
        latest_heartbeat_time: heartbeat,
        metrics: ProcessMetrics::new(),
        registered_subjects: Vec::new(),
        updated_at: Default::default(),
        intervals: Default::default(),
        truncated: Default::default(),
        series: Default::default(),
        sdk_version: None,
    }
}

// ─── Store CRUD ──────────────────────────────────────────

#[test]
#[serial]
fn test_store_set_and_get() {
    clear_store();
    let store = Store::new();
    store.set(&1, make_store_entry(100));

    let result = store.get(&1);
    assert!(result.is_some());
    let ps = result.unwrap();
    assert_eq!(ps.latest_heartbeat_time, 100);
}

#[test]
#[serial]
fn test_store_get_nonexistent() {
    clear_store();
    let store = Store::new();
    assert!(store.get(&9999).is_none());
}

#[test]
#[serial]
fn test_store_remove() {
    clear_store();
    let store = Store::new();
    store.set(&1, make_store_entry(100));
    assert!(store.get(&1).is_some());

    let removed = store.remove(&1);
    assert!(removed.is_some());
    assert!(store.get(&1).is_none());
}

#[test]
#[serial]
fn test_store_update_partial() {
    clear_store();
    let store = Store::new();
    store.set(&1, make_store_entry(100));

    // 更新 heartbeat
    store.update(
        &1,
        PartialProcessStore {
            latest_heartbeat_time: Some(200),
        },
    );
    let ps = store.get(&1).unwrap();
    assert_eq!(ps.latest_heartbeat_time, 200);

    // None 不覆盖既有 heartbeat
    store.update(
        &1,
        PartialProcessStore {
            latest_heartbeat_time: None,
        },
    );
    let ps = store.get(&1).unwrap();
    assert_eq!(ps.latest_heartbeat_time, 200);
}

#[test]
#[serial]
fn test_store_update_nonexistent() {
    clear_store();
    let store = Store::new();
    // 不存在的 key 调用 update 不应 panic
    store.update(
        &999,
        PartialProcessStore {
            latest_heartbeat_time: Some(100),
        },
    );
    // 由于 update 只在 key 存在时更新，不存在的 key 不会创建条目
    assert!(store.get(&999).is_none());
}

// ─── update_metrics 分发 ────────────────────────────────

#[test]
#[serial]
fn test_update_metrics_cpu() {
    clear_store();
    let store = Store::new();
    store.set(&1, make_store_entry(1));
    store.update_metrics(&1, "cpu", serde_json::json!({"usage": 50.5}));

    let m = store.get_metrics(&1).unwrap();
    assert!(m.cpu.is_some());
    assert_eq!(m.cpu.unwrap()["usage"], 50.5);
}

#[test]
#[serial]
fn test_update_metrics_memory() {
    clear_store();
    let store = Store::new();
    store.set(&1, make_store_entry(1));
    store.update_metrics(&1, "memory", serde_json::json!({"rss": 1024}));

    let m = store.get_metrics(&1).unwrap();
    assert!(m.memory.is_some());
    assert_eq!(m.memory.unwrap()["rss"], 1024);
}

#[test]
#[serial]
fn test_update_metrics_js_error() {
    clear_store();
    let store = Store::new();
    store.set(&1, make_store_entry(1));
    store.update_metrics(
        &1,
        "js_error",
        serde_json::json!({"message": "ReferenceError"}),
    );
    store.update_metrics(&1, "js_error", serde_json::json!({"message": "TypeError"}));

    let m = store.get_metrics(&1).unwrap();
    assert_eq!(m.errors.len(), 2);
    assert_eq!(m.errors[0]["message"], "ReferenceError");
    assert_eq!(m.errors[1]["message"], "TypeError");
}

#[test]
#[serial]
fn test_update_metrics_timeout() {
    clear_store();
    let store = Store::new();
    store.set(&1, make_store_entry(1));
    store.update_metrics(
        &1,
        "timeout",
        serde_json::json!({"fn": "setTimeout", "ms": 5000}),
    );

    let m = store.get_metrics(&1).unwrap();
    assert_eq!(m.timers.len(), 1);
    assert_eq!(m.timers[0]["fn"], "setTimeout");
}

#[test]
#[serial]
fn test_update_metrics_unknown_subject() {
    clear_store();
    let store = Store::new();
    store.set(&1, make_store_entry(1));
    store.update_metrics(&1, "unknown_subject", serde_json::json!({"x": 1}));

    let m = store.get_metrics(&1).unwrap();
    assert!(m.cpu.is_none());
    assert!(m.memory.is_none());
    assert!(m.errors.is_empty());
    assert!(m.timers.is_empty());
}

#[test]
#[serial]
fn test_update_metrics_requires_registration() {
    clear_store();
    let store = Store::new();
    // 未注册进程的迟到推送必须丢弃
    assert!(store.get(&42).is_none());
    store.update_metrics(&42, "cpu", serde_json::json!({"usage": 10}));
    assert!(store.get(&42).is_none());
}

#[test]
#[serial]
fn test_get_metrics() {
    clear_store();
    let store = Store::new();
    assert!(store.get_metrics(&1).is_none());

    store.set(&1, make_store_entry(1));
    store.update_metrics(&1, "cpu", serde_json::json!({"usage": 75}));
    let m = store.get_metrics(&1);
    assert!(m.is_some());
    assert!(m.unwrap().last_updated > 0);
}

// ─── ProcessMetrics 默认值 ───────────────────────────────

#[test]
fn test_process_metrics_new() {
    let m = ProcessMetrics::new();
    assert!(m.cpu.is_none());
    assert!(m.memory.is_none());
    assert!(m.errors.is_empty());
    assert!(m.timers.is_empty());
    assert_eq!(m.last_updated, 0);
}

// ─── cleanup_expired ─────────────────────────────────────

#[test]
#[serial]
fn test_cleanup_expired_removes_old_entries() {
    clear_store();
    let store = Store::new();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();

    // 一个新鲜的条目（心跳在当前时间）
    store.set(&1, make_store_entry(now));
    // 一个过期的条目（心跳在 600 秒前）
    store.set(&2, make_store_entry(now - 600));

    store.cleanup_expired(300);

    assert!(store.get(&1).is_some(), "新鲜条目不应被清理");
    assert!(store.get(&2).is_none(), "过期条目应被清理");
}

#[test]
#[serial]
fn test_cleanup_expired_keeps_all_when_none_expired() {
    clear_store();
    let store = Store::new();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();

    store.set(&1, make_store_entry(now));
    store.set(&2, make_store_entry(now - 100));

    store.cleanup_expired(300);

    assert!(store.get(&1).is_some());
    assert!(store.get(&2).is_some());
}

#[test]
#[serial]
fn test_cleanup_expired_removes_zero_heartbeat() {
    clear_store();
    let store = Store::new();

    // 心跳为 0 的条目（如 update_metrics 自动创建的）应被视为超时
    store.set(&1, make_store_entry(0));

    store.cleanup_expired(300);

    assert!(store.get(&1).is_none(), "心跳为 0 的条目应被清理");
}

#[test]
#[serial]
fn rejects_late_metrics_after_unregister() {
    clear_store();
    let store = Store::new();
    store.update_metrics(&42, "CPU", serde_json::json!({"load": 5}));
    assert!(
        store.get(&42).is_none(),
        "late pushes must not revive an unregistered PID"
    );
}

#[test]
#[serial]
fn replaces_timer_snapshot_and_bounds_error_history() {
    clear_store();
    let store = Store::new();
    store.set(&42, make_store_entry(1));
    store.update_metrics(&42, "Timeout", serde_json::json!([{"id":1},{"id":2}]));
    store.update_metrics(&42, "Timeout", serde_json::json!([]));
    assert!(store.get_metrics(&42).unwrap().timers.is_empty());
    for n in 0..105 {
        store.update_metrics(&42, "JSError", serde_json::json!({"message": n}));
    }
    let metrics = store.get_metrics(&42).unwrap();
    assert_eq!(metrics.errors.len(), 100);
    assert_eq!(metrics.errors[0]["message"], 5);
}

// ─── 时序环形缓冲 ─────────────────────────────────────────

#[test]
fn test_series_points_serde_roundtrip() {
    let cpu = CpuSeriesPoint {
        at: 1_700_000_000_000,
        load: 42.5,
        use_load: 35.0,
    };
    let cpu_back: CpuSeriesPoint =
        serde_json::from_str(&serde_json::to_string(&cpu).unwrap()).unwrap();
    assert_eq!(cpu, cpu_back);

    let mem = MemorySeriesPoint {
        at: 1_700_000_000_000,
        rss: 100_000_000,
        heap_used: 40_000_000,
        heap_total: 60_000_000,
    };
    let mem_back: MemorySeriesPoint =
        serde_json::from_str(&serde_json::to_string(&mem).unwrap()).unwrap();
    assert_eq!(mem, mem_back);

    let el = EventLoopSeriesPoint {
        at: 1_700_000_000_000,
        p50: 1.2,
        p95: 4.5,
        p99: 12.3,
        max: 25.0,
    };
    let el_back: EventLoopSeriesPoint =
        serde_json::from_str(&serde_json::to_string(&el).unwrap()).unwrap();
    assert_eq!(el, el_back);
}

#[test]
#[serial]
fn test_series_ring_buffer_bounds_count_and_window() {
    clear_store();
    let store = Store::new();
    let mut entry = make_store_entry(1);
    entry.series = ProcessSeries::new();
    store.set(&77, entry);

    let base = 1_700_000_000_000u64;
    // 超过 MAX_SERIES_POINTS 时应丢弃最旧样本
    for i in 0..(MAX_SERIES_POINTS as u64 + 25) {
        assert!(store.update_metrics_at(
            &77,
            "CPU",
            serde_json::json!({"load": i as f64, "useLoad": (i as f64) * 0.8}),
            base + i * 100,
        ));
    }
    let ps = store.get(&77).unwrap();
    assert_eq!(ps.series.cpu.len(), MAX_SERIES_POINTS);
    assert_eq!(ps.series.cpu.front().unwrap().load, 25.0);
    assert_eq!(
        ps.series.cpu.back().unwrap().load,
        (MAX_SERIES_POINTS as u64 + 24) as f64
    );

    // 超过 15 分钟窗口的历史样本应在新样本写入时被淘汰
    let later = base + (MAX_SERIES_POINTS as u64) * 100 + MAX_SERIES_WINDOW_MS + 5_000;
    assert!(store.update_metrics_at(
        &77,
        "CPU",
        serde_json::json!({"load": 12.5, "useLoad": 10.0}),
        later,
    ));
    let ps_after = store.get(&77).unwrap();
    assert_eq!(ps_after.series.cpu.len(), 1);
    assert_eq!(ps_after.series.cpu[0].at, later);
}

#[test]
#[serial]
fn test_series_extracts_nested_memory_and_event_loop() {
    clear_store();
    let store = Store::new();
    store.set(&88, make_store_entry(1));
    let ts = 1_700_000_100_000u64;
    assert!(store.update_metrics_at(
        &88,
        "Memory",
        serde_json::json!({
            "heapInfo": {},
            "heapSpaces": [],
            "memory": { "rss": 120_000_000, "heapUsed": 45_000_000, "heapTotal": 64_000_000 }
        }),
        ts,
    ));
    assert!(store.update_metrics_at(
        &88,
        "EventLoopDelay",
        serde_json::json!({"p50": 0.5, "p95": 2.1, "p99": 8.4, "max": 18.0}),
        ts,
    ));
    let ps = store.get(&88).unwrap();
    assert_eq!(ps.series.memory.len(), 1);
    assert_eq!(ps.series.memory[0].rss, 120_000_000);
    assert_eq!(ps.series.memory[0].heap_used, 45_000_000);
    assert_eq!(ps.series.memory[0].heap_total, 64_000_000);
    assert_eq!(ps.series.event_loop.len(), 1);
    assert_eq!(ps.series.event_loop[0].p99, 8.4);
}
