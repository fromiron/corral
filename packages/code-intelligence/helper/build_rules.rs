use std::path::Path;
use std::path::PathBuf;

fn rule_sources(rules_dir: &Path) -> Vec<PathBuf> {
    let mut sources: Vec<PathBuf> = match std::fs::read_dir(rules_dir) {
        Ok(entries) => entries
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.is_file()
                    && path
                        .extension()
                        .and_then(|ext| ext.to_str())
                        .is_some_and(|ext| {
                            ext.eq_ignore_ascii_case("yml") || ext.eq_ignore_ascii_case("yaml")
                        })
            })
            .collect(),
        Err(_) => Vec::new(),
    };
    sources.sort();
    sources
}

fn concatenate(kind: &str, sources: &[PathBuf]) -> String {
    let mut bundle = String::new();
    for path in sources {
        println!("cargo:rerun-if-changed={}", path.display());
        let Ok(text) = std::fs::read_to_string(path) else {
            println!(
                "cargo:warning=corral-code-helper {kind} rules skipped (unreadable): {}",
                path.display()
            );
            continue;
        };
        // A UTF-8 BOM would end up inside the first YAML key.
        let text = text.strip_prefix('\u{feff}').unwrap_or(&text).trim();
        if text.is_empty() {
            continue;
        }
        if !bundle.is_empty() {
            bundle.push_str("\n---\n");
        }
        bundle.push_str("# file: ");
        bundle.push_str(&path.file_name().unwrap_or_default().to_string_lossy());
        bundle.push('\n');
        bundle.push_str(text);
        bundle.push('\n');
    }
    bundle
}

fn bundle_rules(package_dir: &Path, kind: &str, out_file: &str, count_env: &str) {
    let rules_dir = package_dir.join("rules").join(kind);
    println!("cargo:rerun-if-changed={}", rules_dir.display());
    let sources = rule_sources(&rules_dir);
    let bundle = concatenate(kind, &sources);

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let out_path = out_dir.join(out_file);
    // An unchanged rewrite would still bump the mtime that rustc's dep-info compares.
    if std::fs::read_to_string(&out_path).ok().as_deref() != Some(bundle.as_str()) {
        std::fs::write(&out_path, bundle).unwrap_or_else(|error| {
            panic!("failed to write {}: {error}", out_path.display());
        });
    }
    println!("cargo:rustc-env={count_env}={}", sources.len());
}

pub fn bundle_outline_rules(package_dir: &Path) {
    let tidy = package_dir.join("rules/tidy");
    println!("cargo:rerun-if-changed={}", tidy.display());
    let mut sources: Vec<_> = std::fs::read_dir(&tidy)
        .expect("read bundled quality rules")
        .flat_map(|dir| rule_sources(&dir.expect("language folder").path()))
        .collect();
    sources.sort();
    assert_eq!(sources.len(), 60, "incomplete quality rule bundle");
    let output = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR")).join("tidy.yml");
    let bundle = concatenate("quality", &sources);
    assert_eq!(
        bundle
            .lines()
            .filter(|line| line.starts_with("id: "))
            .count(),
        sources.len()
    );
    std::fs::write(output, bundle).expect("write bundled quality rules");
    println!("cargo:rustc-env=CORRAL_TIDY_FILES={}", sources.len());
    bundle_rules(
        package_dir,
        "outline",
        "outline_rules.yml",
        "CORRAL_OUTLINE_RULE_FILES",
    );
    bundle_rules(
        package_dir,
        "calls",
        "call_rules.yml",
        "CORRAL_CALL_RULE_FILES",
    );
}
