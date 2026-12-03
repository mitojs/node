use std::{
    collections::{HashMap, VecDeque},
    sync::{LazyLock, Mutex},
};

/// 单进程各指标环形缓冲上限：1s 采样可覆盖 15 分钟，避免长时间运行导致 Agent 内存无界增长。
pub const MAX_SERIES_POINTS: usize = 900;
/// 时序最大保留窗口（15 分钟），与 TUI 1m / 5m / 15m 窗口切换对齐。
pub const MAX_SERIES_WINDOW_MS: u64 = 900_000;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CpuSeriesPoint {
    pub at: u64,
    pub load: f64,
    pub use_load: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MemorySeriesPoint {
    pub at: u64,
    pub rss: u64,
    pub heap_used: u64,
    pub heap_total: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct EventLoopSeriesPoint {
    pub at: u64,
    pub p50: f64,
    pub p95: f64,
    pub p99: f64,
    pub max: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProcessSeries {
    pub cpu: VecDeque<CpuSeriesPoint>,
    pub memory: VecDeque<MemorySeriesPoint>,
    pub event_loop: VecDeque<EventLoopSeriesPoint>,
}

impl ProcessSeries {
    #[cfg(test)]
    pub fn new() -> Self {
        Self::default()
    }

    fn push_bounded<T>(buf: &mut VecDeque<T>, item: T, at_of: impl Fn(&T) -> u64, now_ms: u64) {
        let cutoff = now_ms.saturating_sub(MAX_SERIES_WINDOW_MS);
        while buf.front().is_some_and(|head| at_of(head) < cutoff) {
            buf.pop_front();
        }
        buf.push_back(item);
        while buf.len() > MAX_SERIES_POINTS {
            buf.pop_front();
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessMetrics {
    pub cpu: Option<serde_json::Value>,
    pub memory: Option<serde_json::Value>,
    pub errors: Vec<serde_json::Value>,
    pub timers: Vec<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event_loop: Option<serde_json::Value>,
    pub last_updated: u64,
}

impl ProcessMetrics {
    pub fn new() -> Self {
        Self {
            cpu: None,
            memory: None,
            errors: Vec::new(),
            timers: Vec::new(),
            event_loop: None,
            last_updated: 0,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct TruncatedMetrics {
    pub errors: u64,
    pub timers: u64,
}

#[derive(Debug, Clone)]
pub struct ProcessStore {
    // timestamp second
    pub latest_heartbeat_time: u64,
    pub metrics: ProcessMetrics,
    pub registered_subjects: Vec<String>,
    pub updated_at: HashMap<String, u64>,
    pub intervals: HashMap<String, u64>,
    pub truncated: TruncatedMetrics,
    pub series: ProcessSeries,
    pub sdk_version: Option<String>,
}

#[derive(Debug)]
pub struct PartialProcessStore {
    // timestamp second
    pub latest_heartbeat_time: Option<u64>,
}

// 将数据存储改为静态变量，只对数据加锁
pub static PROCESS_DATA: LazyLock<Mutex<HashMap<u32, ProcessStore>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Debug)]
pub struct Store;

impl Store {
    pub fn new() -> Self {
        Self
    }

    pub fn get_data(&self) -> std::sync::MutexGuard<'_, HashMap<u32, ProcessStore>> {
        PROCESS_DATA.lock().unwrap()
    }

    #[cfg(test)]
    pub fn set(&self, key: &u32, value: ProcessStore) -> () {
        PROCESS_DATA.lock().unwrap().insert(*key, value);
    }

    pub fn update(&self, key: &u32, value: PartialProcessStore) -> () {
        let mut data = PROCESS_DATA.lock().unwrap();
        let old = data.get(key);

        if let Some(old) = old {
            let mut new = ProcessStore {
                latest_heartbeat_time: value
                    .latest_heartbeat_time
                    .unwrap_or(old.latest_heartbeat_time),
                metrics: old.metrics.clone(),
                registered_subjects: old.registered_subjects.clone(),
                updated_at: old.updated_at.clone(),
                intervals: old.intervals.clone(),
                truncated: old.truncated.clone(),
                series: old.series.clone(),
                sdk_version: old.sdk_version.clone(),
            };
            // 心跳证明错误监听仍存活，不伪造错误事件，也不修改历史事件时间。
            if value.latest_heartbeat_time.is_some()
                && new
                    .registered_subjects
                    .iter()
                    .any(|subject| subject == "JSError")
            {
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_millis() as u64;
                new.updated_at.insert("JSError".to_string(), now_ms);
            }
            data.insert(*key, new);
        }
    }

    /// 只有显式注册的进程可以推送；迟到请求不能复活已注销的进程。
    pub fn update_metrics(&self, pid: &u32, subject: &str, metric_data: serde_json::Value) -> bool {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        self.update_metrics_at(pid, subject, metric_data, now)
    }

    /// 显式时间戳入口供生产默认时间戳与确定性窗口测试复用。
    pub fn update_metrics_at(
        &self,
        pid: &u32,
        subject: &str,
        metric_data: serde_json::Value,
        now: u64,
    ) -> bool {
        let mut data = PROCESS_DATA.lock().unwrap();
        let Some(store) = data.get_mut(pid) else {
            return false;
        };
        let name = match subject {
            "cpu" | "CPU" => "CPU",
            "memory" | "Memory" => "Memory",
            "js_error" | "JSError" => "JSError",
            "timeout" | "Timeout" => "Timeout",
            "event_loop" | "EventLoopDelay" => "EventLoopDelay",
            _ => return false,
        };
        store.metrics.last_updated = now;
        store.updated_at.insert(name.to_string(), now);
        match name {
            "CPU" => {
                if let Some(load) = metric_data
                    .get("load")
                    .or_else(|| metric_data.get("usage"))
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite() && *v >= 0.0)
                {
                    let use_load = metric_data
                        .get("useLoad")
                        .or_else(|| metric_data.get("use_load"))
                        .and_then(|v| v.as_f64())
                        .filter(|v| v.is_finite() && *v >= 0.0)
                        .unwrap_or(0.0);
                    ProcessSeries::push_bounded(
                        &mut store.series.cpu,
                        CpuSeriesPoint {
                            at: now,
                            load,
                            use_load,
                        },
                        |p| p.at,
                        now,
                    );
                }
                store.metrics.cpu = Some(metric_data);
            }
            "Memory" => {
                let mem = metric_data.get("memory").unwrap_or(&metric_data);
                if let Some(rss) = mem.get("rss").and_then(|v| v.as_u64()) {
                    let heap_used = mem
                        .get("heapUsed")
                        .or_else(|| mem.get("heap_used"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    let heap_total = mem
                        .get("heapTotal")
                        .or_else(|| mem.get("heap_total"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    ProcessSeries::push_bounded(
                        &mut store.series.memory,
                        MemorySeriesPoint {
                            at: now,
                            rss,
                            heap_used,
                            heap_total,
                        },
                        |p| p.at,
                        now,
                    );
                }
                store.metrics.memory = Some(metric_data);
            }
            "EventLoopDelay" => {
                if let Some(p99) = metric_data
                    .get("p99")
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite() && *v >= 0.0)
                {
                    let read_f64 = |key: &str| {
                        metric_data
                            .get(key)
                            .and_then(|v| v.as_f64())
                            .filter(|v| v.is_finite() && *v >= 0.0)
                            .unwrap_or(0.0)
                    };
                    ProcessSeries::push_bounded(
                        &mut store.series.event_loop,
                        EventLoopSeriesPoint {
                            at: now,
                            p50: read_f64("p50"),
                            p95: read_f64("p95"),
                            p99,
                            max: read_f64("max"),
                        },
                        |p| p.at,
                        now,
                    );
                }
                store.metrics.event_loop = Some(metric_data);
            }
            "JSError" => {
                store.metrics.errors.push(metric_data);
                if store.metrics.errors.len() > 100 {
                    store.metrics.errors.remove(0);
                    store.truncated.errors += 1;
                }
            }
            "Timeout" => {
                // 定时器是当前快照，空数组必须清空历史，不能追加形成嵌套数组。
                let timers = metric_data
                    .as_array()
                    .cloned()
                    .unwrap_or_else(|| vec![metric_data]);
                store.truncated.timers = timers.len().saturating_sub(1000) as u64;
                store.metrics.timers = timers.into_iter().take(1000).collect();
            }
            _ => unreachable!(),
        }
        true
    }

    #[cfg(test)]
    pub fn get_metrics(&self, pid: &u32) -> Option<ProcessMetrics> {
        PROCESS_DATA
            .lock()
            .unwrap()
            .get(pid)
            .map(|s| s.metrics.clone())
    }

    pub fn get(&self, pid: &u32) -> Option<ProcessStore> {
        PROCESS_DATA.lock().unwrap().get(pid).cloned()
    }

    pub fn remove(&self, pid: &u32) -> Option<ProcessStore> {
        PROCESS_DATA.lock().unwrap().remove(pid)
    }

    /// 清理心跳超时的进程条目
    ///
    /// 移除 `latest_heartbeat_time` 距当前时间超过 `timeout_secs` 秒的所有条目。
    /// 心跳为 0 的条目（刚通过 update_metrics 自动创建但从未上报心跳）也会被清理。
    pub fn cleanup_expired(&self, timeout_secs: u64) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let mut data = PROCESS_DATA.lock().unwrap();
        data.retain(|_pid, store| now.saturating_sub(store.latest_heartbeat_time) <= timeout_secs);
    }
}

pub static PROCESS_MAP_STORE: LazyLock<Store> = LazyLock::new(|| Store::new());
