//! The runtime everything of casting runs on (discovery, the CASTV2 session, the LAN server, SOAP, the
//! ffmpeg jobs): one tokio runtime, made on first use.
//!
//! Version 1's discovery code spawns through `tauri::async_runtime`; version 2 has no Tauri, and its
//! copies of that code spawn here instead. `JoinHandle` is tokio's, with the `abort` and the `Future`
//! the discovery code relies on.
use std::future::Future;
use std::sync::OnceLock;

pub use tokio::task::JoinHandle;

fn runtime() -> &'static tokio::runtime::Runtime {
    static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("fp-net")
            .enable_all()
            .build()
            .expect("tokio runtime")
    })
}

pub fn spawn<F>(task: F) -> JoinHandle<F::Output>
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    runtime().spawn(task)
}

/// Work that blocks (an ffmpeg run, a walk of the cache) on tokio's blocking pool, awaited from a task.
pub fn spawn_blocking<F, R>(work: F) -> JoinHandle<R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    runtime().spawn_blocking(work)
}

/// Run a future to its end from a thread that is not one of the runtime's own: the quit path, which
/// has to say goodbye to a television before the process goes, and the tests.
pub fn block_on<F: Future>(task: F) -> F::Output {
    runtime().block_on(task)
}
