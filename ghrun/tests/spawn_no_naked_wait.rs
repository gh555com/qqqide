//! Regression: a command's result must always be produced.
//!
//! The old implementation joined the stdout/stderr reader threads *before*
//! waiting for the child. If any grandchild inherited the pipe (very common:
//! wrappers, installers, daemons, `start /b`, `cmd &`), `read()` never returned
//! 0, so `join()` never returned, so `wait()` and the result line never ran.
//! The caller then sat on its own hard timeout and lost the output that had
//! already been collected.
//!
//! These tests drive the real binary over its documented wire format and fail
//! if a result does not appear — i.e. they fail on the old code by hanging past
//! the per-test deadline.

use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

fn ghrun_bin() -> &'static str {
    env!("CARGO_BIN_EXE_ghrun")
}

/// Send one brief and return (result line, elapsed).
/// Panics if no result arrives within `hard` — that is the regression itself.
///
/// Note: the result is read *line by line*, not to EOF. Handles are inherited
/// on Windows, so a grandchild can hold this pipe open long after ghrun exited;
/// waiting for EOF would report a false failure of the very thing under test.
fn run_brief(brief: &str, hard: Duration) -> (String, Duration) {
    let start = Instant::now();
    let mut child = Command::new(ghrun_bin())
        .args(["spawn", "--json"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn ghrun");

    {
        let si = child.stdin.as_mut().expect("ghrun stdin");
        si.write_all(brief.as_bytes()).expect("write brief");
        si.write_all(b"\n").expect("write newline");
    }
    drop(child.stdin.take());

    let stdout = child.stdout.take().expect("ghrun stdout");
    let (tx_line, rx_line) = mpsc::channel::<String>();
    thread::spawn(move || {
        let mut r = BufReader::new(stdout);
        let mut s = String::new();
        let _ = r.read_line(&mut s);
        let _ = tx_line.send(s);
    });

    let mut exit_seen_at: Option<Instant> = None;
    loop {
        if let Ok(line) = rx_line.try_recv() {
            let _ = child.wait();
            return (line.trim_end().to_string(), start.elapsed());
        }
        if exit_seen_at.is_none() {
            if let Ok(Some(_)) = child.try_wait() {
                exit_seen_at = Some(Instant::now());
            }
        }
        if let Some(t) = exit_seen_at {
            if t.elapsed() > Duration::from_secs(2) {
                panic!("ghrun exited without producing a result line");
            }
        }
        if start.elapsed() >= hard {
            let _ = child.kill();
            panic!(
                "no result within {:?} — the result path is blocked (a grandchild holding \
                 the pipe must not be able to stall the result)",
                hard
            );
        }
        thread::sleep(Duration::from_millis(20));
    }
}

fn parse(line: &str) -> Value {
    serde_json::from_str(line)
        .unwrap_or_else(|e| panic!("result must be one JSON line, got {:?} ({})", line, e))
}

fn stdout_of(v: &Value) -> String {
    v["stdout"].as_str().unwrap_or("").to_string()
}

fn kill_reason_of(v: &Value) -> String {
    v["killReason"].as_str().unwrap_or("").to_string()
}

#[test]
fn normal_exit_produces_a_result() {
    let brief = if cfg!(windows) {
        r#"{"cmd":"cmd.exe","args":["/c","echo hello"],"timeout":15000,"captureOutput":true}"#
    } else {
        r#"{"cmd":"sh","args":["-c","echo hello"],"timeout":15000,"captureOutput":true}"#
    };
    let (line, took) = run_brief(brief, Duration::from_secs(20));
    let v = parse(&line);
    assert_eq!(v["exitCode"].as_i64(), Some(0), "exit code, got {}", line);
    assert!(stdout_of(&v).contains("hello"), "stdout, got {}", line);
    assert_eq!(kill_reason_of(&v), "", "nothing was killed");
    // Surviving-pid reporting must be an empty list on the normal path.
    assert_eq!(
        v["survivedPids"].as_array().map(|a| a.len()),
        Some(0),
        "survivedPids must be empty, got {}",
        line
    );
    assert!(took < Duration::from_secs(10), "took {:?}", took);
}

#[test]
fn grandchild_holding_the_pipe_cannot_stall_the_result() {
    // The child exits immediately; a grandchild keeps the pipe open far longer
    // than this test is willing to wait. Old code: no result, ever, until the
    // grandchild died on its own.
    let brief = if cfg!(windows) {
        r#"{"cmd":"cmd.exe","args":["/c","echo started & start /b ping -n 20 127.0.0.1"],"timeout":15000,"captureOutput":true}"#
    } else {
        r#"{"cmd":"sh","args":["-c","echo started; sleep 20 &"],"timeout":15000,"captureOutput":true}"#
    };
    let (line, took) = run_brief(brief, Duration::from_secs(12));
    let v = parse(&line);
    assert!(
        stdout_of(&v).contains("started"),
        "output collected before the grandchild kept the pipe open must survive, got {}",
        line
    );
    assert_eq!(kill_reason_of(&v), "", "the direct child exited on its own");
    assert!(took < Duration::from_secs(8), "took {:?}", took);
}

#[test]
fn deadline_always_produces_a_result() {
    // A command that never ends on its own: the deadline must end the wait and
    // the result must still come back (with whatever output was collected).
    let brief = if cfg!(windows) {
        r#"{"cmd":"cmd.exe","args":["/c","ping -n 40 127.0.0.1"],"timeout":1500,"captureOutput":true}"#
    } else {
        r#"{"cmd":"sh","args":["-c","sleep 40"],"timeout":1500,"captureOutput":true}"#
    };
    let (line, took) = run_brief(brief, Duration::from_secs(20));
    let v = parse(&line);
    assert_eq!(kill_reason_of(&v), "deadline", "got {}", line);
    // 1.5s deadline + 1.5s kill grace + drain grace, with room for slow CI.
    assert!(took < Duration::from_secs(12), "took {:?}", took);
}

#[test]
fn piped_output_is_not_required_to_finish_the_result() {
    // captureOutput=false must not leave an unread pipe behind: a child that
    // writes a lot would otherwise block on write and never be waited on.
    let brief = if cfg!(windows) {
        r#"{"cmd":"cmd.exe","args":["/c","for /l %i in (1,1,20000) do @echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"],"timeout":20000,"captureOutput":false}"#
    } else {
        r#"{"cmd":"sh","args":["-c","i=0; while [ $i -lt 20000 ]; do echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; i=$((i+1)); done"],"timeout":20000,"captureOutput":false}"#
    };
    let (line, _took) = run_brief(brief, Duration::from_secs(25));
    let v = parse(&line);
    assert_eq!(v["exitCode"].as_i64(), Some(0), "got {}", line);
    assert_eq!(stdout_of(&v), "", "nothing is captured when captureOutput=false");
}
