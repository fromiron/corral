use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn resident_protocol_reports_language_coverage_and_scans_only_supplied_sources() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_corral-code-helper"))
        .arg("--serve")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let files = json!([{"path":"src/main.ts","text":"import { calc } from './math';\nexport function total(n: number) { debugger; return calc(n); }"}]);
    for req in [
        json!({"id":1,"op":"hello"}),
        json!({"id":2,"op":"outline","files":files}),
        json!({"id":3,"op":"calls","files":files,"query":"total"}),
        json!({"id":4,"op":"scan","files":files}),
        json!({"id":5,"op":"outline","files":[{"path":"../.env","text":"private"}]}),
        json!({"id":6,"op":"references","files":files,"query":"calc"}),
        json!({"id":7,"op":"imports","files":files}),
        json!({"id":8,"op":"search","files":files,"query":"calc($A)"}),
        json!({"id":9,"op":"scan","files":[{"path":"README.unknown","text":"private"}]}),
        json!({"id":10,"op":"scan","files":[{"path":"broken.ts","text":"const x = ;"}]}),
    ] {
        writeln!(input, "{req}").unwrap();
    }
    drop(input);
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "resident handshake refused");
    let rows = std::str::from_utf8(&out.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(rows.len(), 10);
    assert_eq!(rows[0]["languages"].as_array().unwrap().len(), 31);
    assert_eq!(rows[0]["rules"], 60);
    assert_eq!(rows[1]["items"][0]["name"], "total");
    assert_eq!(rows[2]["items"][0]["name"], "calc");
    assert_eq!(rows[3]["items"][0]["ruleId"], "no-debugger");
    assert_eq!(rows[3]["items"][0]["severity"], "error");
    assert_eq!(rows[3]["summary"]["errors"], json!([]));
    assert!(rows[4]["error"].is_string());
    assert_eq!(rows[5]["items"].as_array().unwrap().len(), 2);
    assert_eq!(rows[6]["items"][0]["name"], "./math");
    assert_eq!(rows[7]["items"][0]["line"], 2);
    assert_eq!(rows[8]["unsupported"], json!(["README.unknown"]));
    assert_eq!(rows[9]["summary"]["errors"], json!(["broken.ts"]));
    assert!(!String::from_utf8_lossy(&out.stdout).contains("private"));
}
