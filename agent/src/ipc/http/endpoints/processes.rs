use axum::{
    response::Json as ResponseJson,
    routing::{get, MethodRouter},
};
use serde::Serialize;
use std::collections::HashMap;

use crate::{data_processor::store::PROCESS_MAP_STORE, log_print};

use super::super::common::BaseRouter;

pub struct ProcessesRouter {
    pub path: &'static str,
    pub handler: fn() -> MethodRouter,
}

impl BaseRouter for ProcessesRouter {
    fn get_path(&self) -> &'static str {
        self.path
    }

    fn get_handler(&self) -> fn() -> MethodRouter {
        self.handler
    }
}

pub const PROCESSES_ROUTER: ProcessesRouter = ProcessesRouter {
    path: "/processes",
    handler: || get(list_processes),
};

#[derive(Serialize)]
struct LatestSummary {
    #[serde(skip_serializing_if = "Option::is_none")]
    cpu_load: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cpu_use_load: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rss: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    heap_used: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    heap_total: Option<u64>,
    error_count: usize,
    timer_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    event_loop_p99: Option<f64>,
}

#[derive(Serialize)]
struct RegisteredProcessItem {
    pid: u32,
    registered_subjects: Vec<String>,
    intervals: HashMap<String, u64>,
    updated_at: HashMap<String, u64>,
    latest_heartbeat_time: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    sdk_version: Option<String>,
    latest: LatestSummary,
}

#[derive(Serialize)]
struct ProcessesResponse {
    success: bool,
    processes: Vec<RegisteredProcessItem>,
}

async fn list_processes() -> ResponseJson<ProcessesResponse> {
    log_print!("/processes");
    let data = PROCESS_MAP_STORE.get_data();
    let mut processes: Vec<RegisteredProcessItem> = data
        .iter()
        .map(|(&pid, store)| {
            let cpu_point = store.series.cpu.back();
            let mem_point = store.series.memory.back();
            let el_point = store.series.event_loop.back();
            RegisteredProcessItem {
                pid,
                registered_subjects: store.registered_subjects.clone(),
                intervals: store.intervals.clone(),
                updated_at: store.updated_at.clone(),
                latest_heartbeat_time: store.latest_heartbeat_time,
                sdk_version: store.sdk_version.clone(),
                latest: LatestSummary {
                    cpu_load: cpu_point.map(|p| p.load),
                    cpu_use_load: cpu_point.map(|p| p.use_load),
                    rss: mem_point.map(|p| p.rss),
                    heap_used: mem_point.map(|p| p.heap_used),
                    heap_total: mem_point.map(|p| p.heap_total),
                    error_count: store.metrics.errors.len(),
                    timer_count: store.metrics.timers.len(),
                    event_loop_p99: el_point.map(|p| p.p99),
                },
            }
        })
        .collect();
    // 按 PID 升序返回，保证 CLI ps 与 TUI 进程列表输出确定。
    processes.sort_by_key(|item| item.pid);
    ResponseJson(ProcessesResponse {
        success: true,
        processes,
    })
}
