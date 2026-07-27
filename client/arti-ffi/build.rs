//! Attach the linker version script to the Android cdylib.
//!
//! See `arti-mobile.map` for why hiding symbols is a correctness requirement here and not just a
//! size optimisation: this library statically links its own sqlite, and the app already loads
//! SQLCipher, which exports the same names.
//!
//! `rustc-cdylib-link-arg` applies to the cdylib only, so the unit-test binary — which has to keep
//! its own symbols visible to run at all — is unaffected.

fn main() {
    println!("cargo:rerun-if-changed=arti-mobile.map");
    println!("cargo:rerun-if-changed=build.rs");

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("android") {
        return;
    }

    let dir = std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR");
    // Forward slashes even on Windows: the path is passed through `-Wl,` and a backslash there is
    // an escape character to the linker's argument parser, not a separator.
    let map = format!("{dir}/arti-mobile.map").replace('\\', "/");
    println!("cargo:rustc-cdylib-link-arg=-Wl,--version-script={map}");
}
