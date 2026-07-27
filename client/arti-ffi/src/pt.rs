//! Pluggable transports: bridges + the managed PT binary Arti launches.
//!
//! =====================================================================================
//! WHY THIS IS DIFFERENT FROM THE C-TOR PATH
//! =====================================================================================
//! The incumbent backend uses IPtProxy, which compiles lyrebird/snowflake/webtunnel into a gomobile
//! `.aar` and runs them **in-process**. Nothing is ever exec'd, so Android's W^X restrictions never
//! come up.
//!
//! Arti cannot use that. `tor-ptmgr` speaks the Tor *managed pluggable transport* protocol — it
//! spawns an **external process**, hands it `TOR_PT_*` environment variables, and reads `CMETHOD`
//! lines back off its stdout. A JNI library is not something you can spawn.
//!
//! Since API 29, Android also refuses to exec anything from an app-writable directory. The one
//! directory that stays executable is `nativeLibraryDir`, and the packager only puts a file there if
//! it lives in `jniLibs/<abi>/` and is named `lib*.so`. So the PT binaries are real executables that
//! are *named* like shared objects purely to inherit exec permission — the same trick Orbot and Tor
//! Browser Android use. `build-pt.sh` produces `libLyrebird.so` that way, and it has been verified
//! on-device to answer `CMETHOD obfs4 socks5 127.0.0.1:<port>` / `CMETHODS DONE`.
//!
//! Consequently the Kotlin side must pass `applicationInfo.nativeLibraryDir`, and this module
//! composes the filename. Copying a PT binary anywhere else — notably `filesDir` — produces a file
//! that cannot be executed.

use std::path::{Path, PathBuf};
use std::str::FromStr as _;

use arti_client::config::{
    pt::TransportConfigBuilder, BoolOrAuto, BridgeConfigBuilder, CfgPath, PtTransportName,
    TorClientConfigBuilder,
};

/// Transports STIQ recognizes (must match `TransportType` in client/src/tor/types.ts).
pub const KNOWN_TRANSPORTS: &[&str] = &["direct", "webtunnel", "obfs4", "snowflake"];

/// The `lib*.so` that provides each transport, or `None` when STIQ does not ship one yet.
///
/// One binary can provide several protocols — lyrebird also speaks meek_lite, obfs2/3 and
/// scramblesuit — but STIQ only ever asks for obfs4. Snowflake and webtunnel are separate upstream
/// programs (`snowflake-client`, `webtunnel-client`) and are **not built yet**; until `build-pt.sh`
/// grows them, asking for those transports fails here with a precise message instead of failing
/// deep inside tor-ptmgr with a spawn error.
fn binary_for(transport: &str) -> Option<&'static str> {
    match transport {
        "obfs4" => Some("libLyrebird.so"),
        _ => None,
    }
}

/// Apply the transport + bridge configuration to a client config under construction.
///
/// `direct` is a no-op — no bridges, no PT process, which is the fast path and must stay free of
/// any PT cost. (The C-tor backend launches an obfs4 process even in direct mode, as a workaround
/// for a TorService init stall; that tax does not carry over here.)
pub fn configure(
    builder: &mut TorClientConfigBuilder,
    transport: &str,
    bridge_lines: &[String],
    native_lib_dir: Option<&str>,
) -> Result<(), String> {
    if transport == "direct" {
        return Ok(());
    }
    if !KNOWN_TRANSPORTS.contains(&transport) {
        return Err(format!("unknown transport '{transport}'"));
    }

    let binary_name = binary_for(transport).ok_or_else(|| {
        format!(
            "transport '{transport}' has no bundled PT binary yet; only obfs4 (libLyrebird.so) is \
             built. See client/arti-ffi/build-pt.sh."
        )
    })?;

    // A PT rung with no bridges cannot connect to anything, and the failure would otherwise show up
    // as a bootstrap timeout minutes later.
    if bridge_lines.is_empty() {
        return Err(format!("transport '{transport}' requires at least one bridge line"));
    }

    // Parse the bridges before touching the filesystem: a bad bridge line is something the caller
    // can act on, whereas a missing binary is a packaging fault. Reporting the actionable one first
    // makes the common failure (a stale or mistyped bridge) far easier to diagnose.
    let mut bridges = Vec::with_capacity(bridge_lines.len());
    for line in bridge_lines {
        bridges.push(
            BridgeConfigBuilder::from_str(line)
                .map_err(|e| format!("bad bridge line {line:?}: {e}"))?,
        );
    }

    let dir = native_lib_dir.ok_or(
        "nativeLibDir is required for a pluggable transport (Kotlin passes \
         applicationInfo.nativeLibraryDir; it is the only exec-capable directory on Android)",
    )?;
    let binary = resolve_binary(dir, binary_name)?;

    let protocol = PtTransportName::from_str(transport)
        .map_err(|e| format!("bad transport name '{transport}': {e}"))?;

    let mut pt = TransportConfigBuilder::default();
    pt.protocols(vec![protocol])
        .path(CfgPath::new_literal(binary))
        // Start the process up front rather than on first use. For a PT rung the transport is
        // certainly needed, so launching it during bootstrap overlaps its ~1.5 s startup with
        // directory work instead of adding it to the first channel build.
        .run_on_startup(true);

    let b = builder.bridges();
    // `Auto` would silently fall back to a direct connection if the bridge list ended up empty.
    // On a PT rung the user has already been told direct did not work, so a silent fallback would
    // be both a lie and, in a censored network, a connection attempt they did not consent to.
    b.enabled(BoolOrAuto::Explicit(true));
    b.transports().push(pt);
    for bridge in bridges {
        b.bridges().push(bridge);
    }
    Ok(())
}

/// Resolve and sanity-check the PT executable path.
fn resolve_binary(native_lib_dir: &str, binary_name: &str) -> Result<PathBuf, String> {
    let path = Path::new(native_lib_dir).join(binary_name);
    if !path.exists() {
        return Err(format!(
            "PT binary {} not found. It must be packaged as jniLibs/<abi>/{binary_name} so the \
             installer places it in nativeLibraryDir — run client/arti-ffi/build-pt.sh.",
            path.display()
        ));
    }
    Ok(path)
}

// NOTE: this module used to carry its own `parse_bridge_line`, written when it was unknown whether
// Arti would take torrc-style Bridge lines. It does — `BridgeConfigBuilder` implements `FromStr`
// over exactly the format `bridges.ts` emits — so the hand-rolled parser was deleted rather than
// left to drift out of agreement with the one that actually decides.

#[cfg(test)]
mod tests {
    use super::*;

    const OBFS4_LINE: &str = "obfs4 23.129.64.94:443 21F6BA217C1A9390600D62A6DA6D4D9C9F790259 \
         cert=id1W2fU+DRDy4I+uHZW94QkW7JhEQhW0ZsG5LkFc4804Cj8kuP6oyWZjzH33rlmhSu7JTQ iat-mode=0";

    #[test]
    fn direct_configures_nothing_and_needs_no_binary() {
        let mut b = TorClientConfigBuilder::default();
        // Passing no lib dir and no bridges must still succeed: this is the fast path.
        assert!(configure(&mut b, "direct", &[], None).is_ok());
    }

    #[test]
    fn an_unknown_transport_is_rejected() {
        let mut b = TorClientConfigBuilder::default();
        let e = configure(&mut b, "garbage", &[], None).unwrap_err();
        assert!(e.contains("unknown transport"), "{e}");
    }

    #[test]
    fn snowflake_and_webtunnel_say_which_binary_is_missing() {
        // These are real transports STIQ's ladder uses over C-tor, and they will silently not work
        // under Arti until build-pt.sh produces their binaries. The error has to say so.
        for t in ["snowflake", "webtunnel"] {
            let mut b = TorClientConfigBuilder::default();
            let e = configure(&mut b, t, &[OBFS4_LINE.to_string()], Some(".")).unwrap_err();
            assert!(e.contains("no bundled PT binary"), "{t}: {e}");
            assert!(e.contains("build-pt.sh"), "{t}: {e}");
        }
    }

    #[test]
    fn obfs4_without_bridges_is_rejected_before_bootstrap() {
        let mut b = TorClientConfigBuilder::default();
        let e = configure(&mut b, "obfs4", &[], Some(".")).unwrap_err();
        assert!(e.contains("at least one bridge"), "{e}");
    }

    #[test]
    fn obfs4_without_a_lib_dir_explains_why_one_is_needed() {
        let mut b = TorClientConfigBuilder::default();
        let e = configure(&mut b, "obfs4", &[OBFS4_LINE.to_string()], None).unwrap_err();
        assert!(e.contains("nativeLibDir"), "{e}");
    }

    #[test]
    fn a_missing_pt_binary_names_the_path_and_the_recipe() {
        let mut b = TorClientConfigBuilder::default();
        let e = configure(
            &mut b,
            "obfs4",
            &[OBFS4_LINE.to_string()],
            Some("/definitely/not/here"),
        )
        .unwrap_err();
        assert!(e.contains("libLyrebird.so"), "{e}");
        assert!(e.contains("build-pt.sh"), "{e}");
    }

    #[test]
    fn arti_accepts_the_exact_bridge_format_bridges_ts_ships() {
        // OBFS4_LINE is the first entry of DEFAULT_OBFS4_BRIDGES verbatim. If Arti's parser ever
        // stops accepting that shape, every bridge rung breaks at once and this is the cheapest
        // place to find out.
        assert!(BridgeConfigBuilder::from_str(OBFS4_LINE).is_ok());
    }

    #[test]
    fn a_malformed_bridge_line_names_itself_in_the_error() {
        let mut b = TorClientConfigBuilder::default();
        let e = configure(
            &mut b,
            "obfs4",
            &["obfs4 not-an-address".to_string()],
            Some("."),
        )
        .unwrap_err();
        assert!(e.contains("bad bridge line"), "{e}");
        assert!(e.contains("not-an-address"), "{e}");
    }
}
