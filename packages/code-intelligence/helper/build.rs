// Build script: rule bundling (all platforms, `build_rules.rs`) + the Windows
// VERSIONINFO resource.
#[path = "build_rules.rs"]
mod build_rules;

fn bundle_outline_rules() {
    let manifest_dir = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    build_rules::bundle_outline_rules(&manifest_dir);
}

#[cfg(windows)]
fn main() {
    bundle_outline_rules();
    let mut resource = winresource::WindowsResource::new();
    resource
        .set("ProductName", "Corral")
        .set("CompanyName", "Corral")
        .set("FileDescription", "Corral")
        .set("OriginalFilename", "corral-code-helper.exe")
        .set("LegalCopyright", "Copyright (c) 2026 Bell");
    // Resource metadata is cosmetic: a machine without the Windows SDK
    // resource compiler must still produce a working binary, so a failure
    // downgrades to the previous "no version info" behaviour instead of
    // breaking the build.
    if let Err(error) = resource.compile() {
        println!("cargo:warning=corral-code-helper version resource skipped: {error}");
    }
}

#[cfg(not(windows))]
fn main() {
    bundle_outline_rules();
}
