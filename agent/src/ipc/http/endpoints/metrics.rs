use axum::{
    extract::{Json, Path, Query},
    http::StatusCode,
    response::Json as ResponseJson,
    routing::{get, post, MethodRouter},
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use crate::{
    data_processor::store::{
        CpuSeriesPoint, EventLoopSeriesPoint, MemorySeriesPoint, ProcessMetrics,
        MAX_SERIES_WINDOW_MS, PROCESS_MAP_STORE,
    },
    log_print,
};

use super::super::common::BaseRouter;

// GET /metrics/:pid
pub struct MetricsRouter {
    pub path: &'static str,
    pub handler: fn() -> MethodRouter,
}

impl BaseRouter for MetricsRouter {
    fn get_path(&self) -> &'static str {
        &self.path
    }
    fn get_handler(&self) -> fn() -> MethodRouter {
        self.handler
    }
}

pub const METRICS_ROUTER: MetricsRouter = MetricsRouter {
    path: "/metrics/:pid",
    handler: || get(get_metrics),
};

#[derive(Deserialize, Default)]
struct MetricsQuery {
    #[serde(default)]
    summary: Option<bool>,
}

#[derive(Serialize)]
struct MetricCounts {
    errors: usize,
    timers: usize,
}

#[derive(Serialize)]
struct MetricsResponse {
    success: bool,
    data: Option<ProcessMetrics>,
    registered_subjects: Vec<String>,
    updated_at: HashMap<String, u64>,
    intervals: HashMap<String, u64>,
    truncated: crate::data_processor::store::TruncatedMetrics,
    counts: MetricCounts,
    #[serde(skip_serializing_if = "Option::is_none")]
    sdk_version: Option<String>,
}

async fn get_metrics(
    Path(pid): Path<u32>,
    Query(query): Query<MetricsQuery>,
) -> ResponseJson<MetricsResponse> {
    let summary = query.summary.unwrap_or(false);
    log_print!("/metrics/{} summary={}", pid, summary);
    let data = PROCESS_MAP_STORE.get_data();
    let store = data.get(&pid);
    let counts = store
        .map(|s| MetricCounts {
            errors: s.metrics.errors.len(),
            timers: s.metrics.timers.len(),
        })
        .unwrap_or(MetricCounts {
            errors: 0,
            timers: 0,
        });
    let metrics = store.map(|s| {
        if !summary {
            return s.metrics.clone();
        }
        // TUI 摘要轮询跳过上千条定时器堆栈序列化，仅保留最新 5 条错误预览，降低本地 HTTP 负载。
        let recent_errors = if s.metrics.errors.len() > 5 {
            s.metrics.errors[s.metrics.errors.len() - 5..].to_vec()
        } else {
            s.metrics.errors.clone()
        };
        ProcessMetrics {
            cpu: s.metrics.cpu.clone(),
            memory: s.metrics.memory.clone(),
            errors: recent_errors,
            timers: Vec::new(),
            event_loop: s.metrics.event_loop.clone(),
            last_updated: s.metrics.last_updated,
        }
    });
    ResponseJson(MetricsResponse {
        success: store.is_some(),
        data: metrics,
        registered_subjects: store
            .map(|s| s.registered_subjects.clone())
            .unwrap_or_default(),
        updated_at: store.map(|s| s.updated_at.clone()).unwrap_or_default(),
        intervals: store.map(|s| s.intervals.clone()).unwrap_or_default(),
        truncated: store.map(|s| s.truncated.clone()).unwrap_or_default(),
        counts,
        sdk_version: store.and_then(|s| s.sdk_version.clone()),
    })
}

// GET /metrics/:pid/series — 按时间窗口与增量游标读取有界时序历史
pub struct MetricsSeriesRouter {
    pub path: &'static str,
    pub handler: fn() -> MethodRouter,
}

impl BaseRouter for MetricsSeriesRouter {
    fn get_path(&self) -> &'static str {
        self.path
    }
    fn get_handler(&self) -> fn() -> MethodRouter {
        self.handler
    }
}

pub const METRICS_SERIES_ROUTER: MetricsSeriesRouter = MetricsSeriesRouter {
    path: "/metrics/:pid/series",
    handler: || get(get_metrics_series),
};

#[derive(Deserialize, Default)]
struct SeriesQuery {
    window_ms: Option<u64>,
    since: Option<u64>,
}

#[derive(Serialize)]
struct MetricsSeriesResponse {
    success: bool,
    pid: u32,
    server_time_ms: u64,
    registered_subjects: Vec<String>,
    updated_at: HashMap<String, u64>,
    intervals: HashMap<String, u64>,
    cpu: Vec<CpuSeriesPoint>,
    memory: Vec<MemorySeriesPoint>,
    event_loop: Vec<EventLoopSeriesPoint>,
}

async fn get_metrics_series(
    Path(pid): Path<u32>,
    Query(query): Query<SeriesQuery>,
) -> ResponseJson<MetricsSeriesResponse> {
    let window_ms = query
        .window_ms
        .unwrap_or(60_000)
        .clamp(1, MAX_SERIES_WINDOW_MS);
    let since = query.since.unwrap_or(0);
    let server_time_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    let cutoff = server_time_ms.saturating_sub(window_ms);
    log_print!(
        "/metrics/{}/series window_ms={} since={}",
        pid,
        window_ms,
        since
    );
    let data = PROCESS_MAP_STORE.get_data();
    let store = data.get(&pid);
    match store {
        Some(s) => ResponseJson(MetricsSeriesResponse {
            success: true,
            pid,
            server_time_ms,
            registered_subjects: s.registered_subjects.clone(),
            updated_at: s.updated_at.clone(),
            intervals: s.intervals.clone(),
            cpu: s
                .series
                .cpu
                .iter()
                .filter(|p| p.at >= cutoff && p.at > since)
                .cloned()
                .collect(),
            memory: s
                .series
                .memory
                .iter()
                .filter(|p| p.at >= cutoff && p.at > since)
                .cloned()
                .collect(),
            event_loop: s
                .series
                .event_loop
                .iter()
                .filter(|p| p.at >= cutoff && p.at > since)
                .cloned()
                .collect(),
        }),
        None => ResponseJson(MetricsSeriesResponse {
            success: false,
            pid,
            server_time_ms,
            registered_subjects: Vec::new(),
            updated_at: HashMap::new(),
            intervals: HashMap::new(),
            cpu: Vec::new(),
            memory: Vec::new(),
            event_loop: Vec::new(),
        }),
    }
}

// POST /metrics/push — SDK 推送指标数据
pub struct MetricsPushRouter {
    pub path: &'static str,
    pub handler: fn() -> MethodRouter,
}

impl BaseRouter for MetricsPushRouter {
    fn get_path(&self) -> &'static str {
        &self.path
    }
    fn get_handler(&self) -> fn() -> MethodRouter {
        self.handler
    }
}

pub const METRICS_PUSH_ROUTER: MetricsPushRouter = MetricsPushRouter {
    path: "/metrics/push",
    handler: || post(push_metrics),
};

#[derive(Deserialize)]
struct PushMetricsRequest {
    pid: u32,
    subject: String,
    data: serde_json::Value,
    #[serde(default)]
    truncated: crate::data_processor::store::TruncatedMetrics,
}

async fn push_metrics(
    Json(payload): Json<PushMetricsRequest>,
) -> Result<ResponseJson<serde_json::Value>, StatusCode> {
    log_print!(
        "/metrics/push pid={} subject={}",
        payload.pid,
        payload.subject
    );
    if PROCESS_MAP_STORE.get(&payload.pid).is_none() {
        return Err(StatusCode::NOT_FOUND);
    }
    if !PROCESS_MAP_STORE.update_metrics(&payload.pid, &payload.subject, payload.data) {
        return Err(StatusCode::BAD_REQUEST);
    }
    if payload.subject == "Timeout" || payload.subject == "timeout" {
        if let Some(store) = PROCESS_MAP_STORE.get_data().get_mut(&payload.pid) {
            store.truncated.timers += payload.truncated.timers;
        }
    }
    Ok(ResponseJson(serde_json::json!({"success": true})))
}
