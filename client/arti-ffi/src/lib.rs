//! STIQ Arti backend — `arti-mobile` cdylib entry point.
//!
//! =====================================================================================
//! BUILD STATUS (2026-07-27): COMPILES for `aarch64-linux-android`, 0 errors.
//!
//! The API names below are no longer provisional — they were read out of the vendored
//! `arti-client 0.28.0` source and checked by the compiler. What is *not* yet proven is behaviour:
//! nothing here has bootstrapped a real circuit on a device. Treat "it compiles" as "the types line
//! up", nothing more.
//!
//! Still missing, in the order it blocks things:
//!   * pluggable transports — `pt.rs` still refuses every non-`direct` transport, so the bridge
//!     rungs of STIQ's connect ladder do not exist under Arti (the lyrebird binary they need is
//!     already built and device-verified; only the tor-ptmgr wiring is absent).
//!   * `StiqArtiModule.kt` — the Kotlin side is still commented out and its package unregistered.
//!   * on-device verification of all of it.
//! =====================================================================================
//!
//! Lifecycle model:
//!   * ONE tokio runtime for the whole process (Arti is tokio-native; there is no IPtProxy
//!     Controller-per-process restriction, so this is simpler than the C-tor path).
//!   * ONE global `Mutex<Option<Handle>>` holding the live TorClient + SOCKS server, to mirror the
//!     single-daemon lifecycle the app expects (start → connected → stop).
//!   * Bootstrap progress is bridged from Arti's status stream to on_event("bootstrapping", …).
//!   * `connected` fires ONLY after the local SOCKS listener is bound and accepting.

mod ffi;
#[cfg(target_os = "android")]
mod jni_bridge; // the Java_com_stiq_client_StiqArtiModule_* exports Kotlin binds to
mod onion_auth; // restricted-discovery client-auth key install
mod pt; // bridges + the managed pluggable transport
mod socks; // the local SOCKS5 proxy — the seam the whole app reaches Tor through

use arti_client::config::{BoolOrAuto, TorClientConfigBuilder};
use arti_client::{BootstrapBehavior, DormantMode, HasKind as _, TorClient};
use ffi::{parse_config, ArtiBootstrap, TorStartConfigJson};
use futures::StreamExt as _;
use std::sync::{Mutex, OnceLock};
use tor_rtcompat::PreferredRuntime;

/// errno-style negative return codes for arti_start (the Kotlin side rejects the Promise on any).
pub mod codes {
    pub const ERR_BAD_CONFIG: i32 = -1; // JSON did not parse / missing required field
    pub const ERR_PT_UNSUPPORTED: i32 = -2; // non-'direct' transport requested in the spike (S5 gap)
    pub const ERR_BOOTSTRAP: i32 = -3; // TorClient failed to bootstrap
    pub const ERR_ONION_AUTH: i32 = -4; // restricted-discovery key could not be installed (S4)
    pub const ERR_SOCKS_BIND: i32 = -5; // could not bind/accept the local SOCKS listener
    pub const ERR_ALREADY_RUNNING: i32 = -6; // a client is already live; stop first
}

/// Everything the running daemon owns; dropped by arti_stop.
struct Handle {
    /// Arti has no explicit shutdown call — dropping the last `TorClient` clone tears down the
    /// circuits and the background reactor. That is why the SOCKS server must be shut down at the
    /// same time: every live proxied connection holds a clone of this client, so dropping only the
    /// copy stored here would leave traffic flowing over Tor after `arti_stop` returned.
    client: TorClient<PreferredRuntime>,
    /// The bound listener + its shutdown signal. Its `port` is what we reported on `connected`.
    socks: socks::SocksServer,
    /// The HTTP CONNECT proxy port, or -1 when Arti exposes none (WebView-proxy gap — see decision doc).
    http_port: i32,
}

fn runtime() -> &'static tokio::runtime::Runtime {
    static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_name("arti-mobile")
            .build()
            .expect("arti-mobile: tokio runtime")
    })
}

fn handle_slot() -> &'static Mutex<Option<Handle>> {
    static SLOT: OnceLock<Mutex<Option<Handle>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

/// Callback sink registered by StiqArtiModule before arti_start. `Box<dyn ArtiBootstrap>` under a
/// uniffi trait object, or a C function pointer in the plain-extern path (see README FFI section).
fn callback_slot() -> &'static Mutex<Option<Box<dyn ArtiBootstrap>>> {
    static CB: OnceLock<Mutex<Option<Box<dyn ArtiBootstrap>>>> = OnceLock::new();
    CB.get_or_init(|| Mutex::new(None))
}

fn emit(kind: &str, percent: i32, summary: &str, socks_port: i32, message: &str) {
    // Mirror every event to logcat.
    //
    // Without this the ONLY consumer of an error string is the JS layer, which renders it as a
    // "Disconnected" strip. On the first device run that made a daemon which failed in under a
    // second completely undiagnosable: the library loaded, startTor ran, an error came back, and
    // nothing anywhere said what it was. An embedded daemon has to be able to explain itself.
    #[cfg(target_os = "android")]
    if kind == "error" {
        log::error!("error: {message}");
    } else {
        log::info!("{kind} {percent}% {summary} socks={socks_port}");
    }

    if let Some(cb) = callback_slot().lock().unwrap().as_ref() {
        cb.on_event(
            kind.to_string(),
            percent,
            summary.to_string(),
            socks_port,
            message.to_string(),
        );
    }
}

/// Register the bootstrap callback. Called once by StiqArtiModule during module init.
/// (uniffi generates the boxing; the plain-extern variant stores a raw fn ptr + ctx instead.)
pub fn arti_set_callback(cb: Box<dyn ArtiBootstrap>) {
    *callback_slot().lock().unwrap() = Some(cb);
}

/// Start the embedded Arti daemon. Returns the bound SOCKS port (>0) on success, or a negative
/// `codes::*` value on failure (also emitting on_event("error", …)). See ffi.rs for the JSON shape.
pub fn arti_start(config_json: String) -> i32 {
    let cfg: TorStartConfigJson = match parse_config(&config_json) {
        Ok(c) => c,
        Err(e) => {
            emit("error", 0, "", 0, &format!("bad config json: {e}"));
            return codes::ERR_BAD_CONFIG;
        }
    };

    // Refuse a concurrent start — a client is already live. (Kotlin stops before re-starting, so
    // this is defense-in-depth, not the primary guard.)
    if handle_slot().lock().unwrap().is_some() {
        emit("error", 0, "", 0, "arti already running; stop first");
        return codes::ERR_ALREADY_RUNNING;
    }

    runtime().block_on(async move { start_async(cfg).await })
}

async fn start_async(cfg: TorStartConfigJson) -> i32 {
    // One line naming everything that decides which path below runs. Deliberately logs the SHAPE of
    // the credentials (how many, and their lengths) and never their contents — a client-auth secret
    // in logcat would be a reach credential leaked to every app that can read logs.
    #[cfg(target_os = "android")]
    log::info!(
        "start: transport={} bridges={} socksPort={} dataDir={:?} nativeLibDir={:?} auth={}+{}",
        cfg.transport,
        cfg.bridge_lines.len(),
        cfg.socks_port,
        cfg.data_dir,
        cfg.native_lib_dir,
        cfg.onion_auth.is_some() as u8,
        cfg.onion_auth_extra.len(),
    );
    emit("bootstrapping", 1, "Configuring Arti", 0, "");

    // ── 1. Validate restricted-discovery credentials (lever 2) ───────────────────────────────────
    // Shape-check every credential up front so a malformed one fails in milliseconds rather than
    // after a full bootstrap. The keys are installed further down, once there is a client to install
    // them into; both steps fail CLOSED, because an unauthorized client must not connect at all —
    // that is the whole point of lever 2.
    let mut auth_entries = Vec::new();
    if let Some(a) = &cfg.onion_auth {
        auth_entries.push(a);
    }
    for a in &cfg.onion_auth_extra {
        auth_entries.push(a);
    }
    let mut secrets = Vec::with_capacity(auth_entries.len());
    for a in &auth_entries {
        if let Err(msg) = onion_auth::validate_entry(&a.onion_host, &a.priv_key_base32) {
            // Name the lengths, never the values: "host 62 chars, key 52" is the whole diagnosis
            // when a caller passes a URL where a bare host was expected.
            emit(
                "error",
                0,
                "",
                0,
                &format!(
                    "onion-auth: {msg} (host is {} chars, key is {} chars)",
                    a.onion_host.len(),
                    a.priv_key_base32.len()
                ),
            );
            return codes::ERR_ONION_AUTH;
        }
        match onion_auth::decode_secret(&a.priv_key_base32) {
            Ok(secret) => secrets.push((a.onion_host.clone(), secret)),
            Err(msg) => {
                emit("error", 0, "", 0, &format!("onion-auth: {msg}"));
                return codes::ERR_ONION_AUTH;
            }
        }
    }

    // ── 2. Build the client config (including bridges + the PT binary) ───────────────────────────
    let config = match build_config(&cfg) {
        Ok(c) => c,
        Err((code, msg)) => {
            emit("error", 0, "", 0, &msg);
            return code;
        }
    };

    // Take the runtime handle explicitly. `TorClient::builder()` calls `PreferredRuntime::current()`
    // and `.expect()`s it — and this crate builds with `panic = "abort"`, so that would take the
    // whole app down instead of rejecting a promise.
    let runtime = match PreferredRuntime::current() {
        Ok(rt) => rt,
        Err(e) => {
            emit("error", 0, "", 0, &format!("no async runtime: {e}"));
            return codes::ERR_BOOTSTRAP;
        }
    };

    // ── 3. Create unbootstrapped, then bootstrap ─────────────────────────────────────────────────
    // Deliberately NOT `create_bootstrapped()`: the progress stream has to be attached before
    // bootstrap starts, otherwise the early phases (which on mobile are most of the wall clock) are
    // already over by the time anyone is listening, and the UI sits at 0% and then jumps.
    let client = match create_client_retrying_lock(runtime, config).await {
        Ok(c) => c,
        Err(e) => {
            emit("error", 0, "", 0, &format!("create client: {e}"));
            return codes::ERR_BOOTSTRAP;
        }
    };

    // Install the reach credentials before bootstrapping. They are only consulted at descriptor
    // fetch time, but doing it here means a keystore problem is reported in milliseconds instead of
    // after a minute of bootstrap — and it keeps the failure attributable to the credential rather
    // than to the network.
    for (host, secret) in &secrets {
        if let Err(msg) = onion_auth::install_into_keymgr(&client, host, *secret) {
            emit("error", 0, "", 0, &format!("onion-auth: {msg}"));
            return codes::ERR_ONION_AUTH;
        }
    }

    let mut events = client.bootstrap_events();
    let pump = tokio::spawn(async move {
        while let Some(status) = events.next().await {
            // Clamp to 99. 100 belongs to `connected`, and `connected` is only honest once the
            // SOCKS listener is accepting — see the emission-order contract in ffi.rs.
            let percent = ((status.as_frac() * 100.0).round() as i32).clamp(1, 99);
            emit("bootstrapping", percent, &status.to_string(), 0, "");
        }
    });

    let bootstrap_result = client.bootstrap().await;
    pump.abort();
    if let Err(e) = bootstrap_result {
        emit("error", 0, "", 0, &format!("bootstrap: {e}"));
        return codes::ERR_BOOTSTRAP;
    }

    finish_start(cfg, client).await
}

/// Build the client, retrying briefly while the previous one still holds the state-directory lock.
///
/// THE FAILURE THIS EXISTS FOR is worth spelling out, because the error message actively misleads.
/// The connect ladder tears the client down and builds a new one for each rung, but dropping a
/// `TorClient` does not release `state/state.lock` synchronously — its background tasks do, once
/// they finish unwinding. The next rung races them. When it loses, and only when bridges are
/// configured, `GuardMgr` reports the missed lock as `NoLock`, which maps to
/// `ErrorKind::NotImplemented`, which renders as:
///
///     tor: operation not implemented: Error setting up the guard manager
///
/// — a message that sounds like a missing cargo feature and mentions neither locks nor bridges. It
/// appears only on bridge rungs because the no-bridge path never consults the lock at all, which
/// makes it look like broken PT support rather than a race.
///
/// `TorClientBuilder::local_resource_timeout` does NOT cover this. That retry only fires for the
/// state manager's own `try_lock`; arti-client deliberately ignores that result and lets GuardMgr
/// fail later, so the builder returns a hard error in about four milliseconds. Hence an explicit
/// retry here. It is bounded, and any other error returns immediately.
async fn create_client_retrying_lock(
    runtime: PreferredRuntime,
    config: arti_client::TorClientConfig,
) -> Result<TorClient<PreferredRuntime>, arti_client::Error> {
    /// Long enough for a dropped client's tasks to unwind, short enough not to stall the ladder.
    const ATTEMPTS: u32 = 8;
    const DELAY: std::time::Duration = std::time::Duration::from_millis(250);

    let mut last: Option<arti_client::Error> = None;
    for attempt in 0..ATTEMPTS {
        match build_client(&runtime, config.clone()) {
            Ok(c) => {
                #[cfg(target_os = "android")]
                if attempt > 0 {
                    log::info!("state lock acquired on attempt {}", attempt + 1);
                }
                return Ok(c);
            }
            // `NotImplemented` from client creation is, in practice, only ever this lock race:
            // nothing else in the construction path is unimplemented in a build that has already
            // succeeded once. Anything else is a real failure and must not be retried.
            Err(e) if e.kind() == arti_client::ErrorKind::NotImplemented => {
                #[cfg(target_os = "android")]
                log::warn!(
                    "state lock still held (attempt {}/{ATTEMPTS}); the previous client is still \
                     unwinding",
                    attempt + 1
                );
                last = Some(e);
                tokio::time::sleep(DELAY).await;
            }
            Err(e) => return Err(e),
        }
    }
    Err(last.expect("loop ran at least once"))
}

fn build_client(
    runtime: &PreferredRuntime,
    config: arti_client::TorClientConfig,
) -> Result<TorClient<PreferredRuntime>, arti_client::Error> {
    TorClient::with_runtime(runtime.clone())
        .config(config)
        .bootstrap_behavior(BootstrapBehavior::Manual)
        // Wait for the state-directory lock instead of failing the instant it is busy.
        //
        // The connect ladder tears the client down and builds a new one for each rung, but a
        // dropped TorClient does not release `state/state.lock` synchronously — its background
        // tasks do, once they finish unwinding. The next rung then races them.
        //
        // The failure that produces is spectacularly unhelpful: with bridges configured, GuardMgr
        // reports the missed lock as `NoLock`, which maps to ErrorKind::NotImplemented, which
        // renders as "operation not implemented: Error setting up the guard manager" — a message
        // that sounds like a missing cargo feature and says nothing about a lock. It also only
        // appears on bridge rungs, because the no-bridge path never consults the lock at all.
        //
        // Also let arti retry the state manager's own lock. It does not cover the GuardMgr case
        // above — that is what the loop in `create_client_retrying_lock` is for — but it costs
        // nothing and removes one more way to lose the same race.
        // MAX_LOCAL_RESOURCE_TIMEOUT (5 s) is the largest value the builder accepts.
        .local_resource_timeout(arti_client::MAX_LOCAL_RESOURCE_TIMEOUT)
        .create_unbootstrapped()
}

/// Bind the SOCKS listener, publish the handle, and announce `connected`.
async fn finish_start(cfg: TorStartConfigJson, client: TorClient<PreferredRuntime>) -> i32 {
    // ── 4. Bind the SOCKS listener ───────────────────────────────────────────────────────────────
    let server = match socks::serve(client.clone(), cfg.socks_port).await {
        Ok(s) => s,
        Err(e) => {
            emit("error", 0, "", 0, &format!("socks bind: {e}"));
            return codes::ERR_SOCKS_BIND;
        }
    };
    let port = server.port;

    // Honour a start that asked for dormancy up front, so a background start does not spin the
    // radio. `setActive` (dormancy.ts → StiqArti.setActive) lifts it.
    if cfg.dormancy {
        client.set_dormant(DormantMode::Soft);
    }

    *handle_slot().lock().unwrap() = Some(Handle {
        client,
        socks: server,
        // Arti exposes no HTTP CONNECT proxy. -1 tells StiqWebProxy "reader mode only" rather than
        // letting it dial a port that does not exist.
        http_port: -1,
    });

    // ── 5. Only now is `connected` true ──────────────────────────────────────────────────────────
    emit("connected", 100, "Connected", port as i32, "");
    port as i32
}

/// Translate the JSON start config into a `TorClientConfig`.
///
/// The error carries the `codes::*` value to return, because a bad bridge/PT setup is a different
/// failure for the caller than a bad `dataDir`: the connect ladder retries the next rung on
/// `ERR_PT_UNSUPPORTED`, but a malformed config is not worth retrying at all.
fn build_config(cfg: &TorStartConfigJson) -> Result<arti_client::TorClientConfig, (i32, String)> {
    let bad = |m: String| (codes::ERR_BAD_CONFIG, format!("config: {m}"));

    let data_dir = cfg.data_dir.as_deref().ok_or_else(|| {
        bad("dataDir is required (Kotlin resolves it to getDir(\"ArtiState\", MODE_PRIVATE))".into())
    })?;

    // Arti wants these separated: `state` is durable (guards, persisted state) and `cache` is
    // disposable (consensus, descriptors). Keeping cache under the same app-private parent means
    // Android's "clear cache" cannot orphan the state half.
    let state_dir = std::path::Path::new(data_dir).join("state");
    let cache_dir = std::path::Path::new(data_dir).join("cache");

    // Create them, including `state/keystore`.
    //
    // On a desktop these come into being through the packaging or the user's first run; on Android
    // nothing pre-creates anything under getDir(), so the very first launch hands Arti three paths
    // that do not exist. `keystore` is called out explicitly because arti-client derives it as
    // `state_dir.join("keystore")` (client.rs create_keymgr) and opens it with
    // `ArtiNativeKeystore::from_path_and_mistrust`, which does not create it either — so a client
    // that constructs fine still fails the moment a restricted-discovery key is inserted.
    for dir in [&state_dir, &cache_dir, &state_dir.join("keystore")] {
        std::fs::create_dir_all(dir)
            .map_err(|e| bad(format!("could not create {}: {e}", dir.display())))?;
    }

    let mut builder = TorClientConfigBuilder::from_directories(&state_dir, &cache_dir);

    // Turn OFF the filesystem-permission checks.
    //
    // fs-mistrust exists to stop another user on a shared machine from tampering with Arti's state.
    // Android has no other user: the app's data dir is owned by a per-app UID inside the sandbox,
    // and that is a stronger guarantee than the mode-bit check. What mistrust *does* do here is walk
    // the ancestors of /data/user/0/<pkg>/… — paths the app does not own and cannot chmod — and
    // refuse to start. This is the same call Orbot and the Guardian Project's arti builds make.
    builder.storage().permissions().dangerously_trust_everyone();

    // State the onion policy rather than inheriting it. arti-client 0.28 defaults
    // `allow_onion_addrs` to true, but `StreamPrefs::connect_to_onion_services` still documents it
    // as disabled by default — the crate contradicts itself, and STIQ can talk to nothing else.
    builder.address_filter().allow_onion_addrs(true);

    // Same reasoning for the keystore, which is where the restricted-discovery credentials live.
    // `ArtiKeystoreConfig::is_enabled()` defaults to `cfg!(feature = "keymgr")`, i.e. it depends on
    // how this crate happens to be compiled. Members-only reach must not hinge on a feature flag
    // several crates away, so say it outright: without the keystore,
    // `insert_service_discovery_key` fails with `KeystoreRequired` and no community is reachable.
    builder
        .storage()
        .keystore()
        .enabled(BoolOrAuto::Explicit(true));

    // Bridges + the managed PT process. A no-op for `direct`, so the fast path pays nothing.
    pt::configure(
        &mut builder,
        &cfg.transport,
        &cfg.bridge_lines,
        cfg.native_lib_dir.as_deref(),
    )
    .map_err(|m| (codes::ERR_PT_UNSUPPORTED, format!("transport: {m}")))?;

    builder.build().map_err(|e| bad(e.to_string()))
}

/// The HTTP CONNECT proxy port for the opt-in full-page WebView, or -1 when unsupported. The WebView
/// path (StiqWebProxy) must treat -1 as "no full-page proxy; reader-mode only" — see decision doc.
pub fn arti_http_port() -> i32 {
    handle_slot()
        .lock()
        .unwrap()
        .as_ref()
        .map(|h| h.http_port)
        .unwrap_or(-1)
}

/// Stop the daemon: shut the SOCKS server down, drop the TorClient, then emit `stopped`.
///
/// Order matters. The SOCKS shutdown signal has to reach the connection tasks first, because each
/// of them holds its own `TorClient` clone — dropping only the copy stored here would leave live
/// circuits carrying traffic after this function returned.
pub fn arti_stop() {
    let taken = handle_slot().lock().unwrap().take();
    if let Some(h) = taken {
        h.socks.shutdown();
        drop(h.client); // Arti has no explicit shutdown; the last clone dropping tears the reactor down.
    }
    emit("stopped", 0, "", 0, "");
}

/// Suspend or resume background activity — the Arti side of `dormancy.ts`.
///
/// C-tor's `DormantClientTimeout` has no Arti equivalent; `DormantMode::Soft` is the analog, and it
/// is stronger than a timeout because it takes effect immediately rather than after an idle period.
/// Any use of the client wakes it back up on its own, so this is safe to leave set.
pub fn arti_set_dormant(dormant: bool) {
    if let Some(h) = handle_slot().lock().unwrap().as_ref() {
        h.client.set_dormant(if dormant {
            DormantMode::Soft
        } else {
            DormantMode::Normal
        });
    }
}

/// Rotate identity — the Arti side of `App.tsx → requestNewTorCircuit`.
///
/// Arti has **no global NEWNYM**, so this is not a like-for-like of the C-tor signal, and the
/// difference is worth being precise about:
///
///   * What this does do is retire the onion circuit pool, forcing every subsequent `.onion`
///     connection to build a fresh rendezvous circuit. For STIQ that covers essentially all
///     traffic, because every destination the app has is an onion.
///   * What it cannot do is disturb streams that are already open. C-tor's NEWNYM does not either
///     (it only affects new streams), so the semantics actually line up.
///   * Exit circuits are untouched. STIQ builds none.
///
/// Independently of this call, each SOCKS session already gets its own circuit via the credential
/// isolation in socks.rs, so identity separation does not depend on NEWNYM the way it would in a
/// browser.
pub fn arti_new_identity() {
    if let Some(h) = handle_slot().lock().unwrap().as_ref() {
        let _ = h.client.hs_circ_pool().retire_all_circuits();
    }
}

/// Send Arti's `log` output to logcat, so failures inside the 417-crate graph are visible at all.
///
/// `init_once` is idempotent, which is why `artiRegisterCallback` can call it unconditionally.
#[cfg(target_os = "android")]
pub fn arti_init_logging() {
    android_logger::init_once(
        android_logger::Config::default()
            .with_max_level(log::LevelFilter::Info)
            .with_tag("StiqArti"),
    );
}

// The exported symbols live in `jni_bridge.rs`. Everything above is plain Rust on purpose: the
// functions here are the daemon's behaviour and are worth reading and testing on their own, while
// the JNI layer is pure marshalling. Keeping them apart means a signature change on the Java side
// cannot quietly alter what the daemon does.
