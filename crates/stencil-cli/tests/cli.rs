use serde_json::{json, Value as Json};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
};

const RING: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#fff"/><circle cx="60" cy="60" r="48" fill="#000"/><circle cx="60" cy="60" r="28" fill="#fff"/><circle cx="60" cy="60" r="12" fill="#000"/></svg>"##;
const HOLES: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#fff"/><circle cx="70" cy="70" r="28" fill="#000"/><circle cx="25" cy="25" r="8" fill="#000"/></svg>"##;

fn bin() -> Command {
    Command::new(env!("CARGO_BIN_EXE_stencil"))
}

fn scratch(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("stencil-cli-test-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    d
}

/// A binary STL is an 80 byte header, a u32 count and 50 bytes per triangle.
fn assert_stl(path: &std::path::Path) {
    let b = fs::read(path).unwrap();
    assert!(b.len() > 84, "{} is empty", path.display());
    let n = u32::from_le_bytes(b[80..84].try_into().unwrap()) as usize;
    assert!(n > 0);
    assert_eq!(
        b.len(),
        84 + 50 * n,
        "{} is not a well-formed STL",
        path.display()
    );
}

#[test]
fn raster_svg_makes_an_stl() {
    let d = scratch("raster");
    let input = d.join("ring.svg");
    fs::write(&input, RING).unwrap();
    let out = d.join("ring.stl");
    let r = bin()
        .args([
            input.to_str().unwrap(),
            "--width",
            "60",
            "--resolution",
            "200",
            "-o",
            out.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    assert_stl(&out);
}

#[test]
fn runs_a_saved_project_with_an_embedded_3d_model() {
    use base64::Engine as _;
    let d = scratch("model-project");
    let mesh = stencil_core::mesh::Mesh::cuboid([-10.0, -5.0, -2.0], [30.0, 15.0, 0.0]);
    let project = serde_json::json!({
        "version": 2,
        "models": {"old-model-id": {
            "name": "plate.stl", "format": "stl",
            "base64": base64::engine::general_purpose::STANDARD.encode(mesh.to_stl())
        }},
        "graph": {
            "nodes": [{"id": "m", "data": {"type": "mesh_import", "params": {
                "model_id": "old-model-id", "format": "stl", "scale": 2
            }}}],
            "edges": []
        }
    });
    let path = d.join("model.stencil.json");
    fs::write(&path, project.to_string()).unwrap();
    let out = d.join("model.stl");
    let r = bin()
        .args([
            "--project",
            path.to_str().unwrap(),
            "-o",
            out.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    assert_stl(&out);
    let m = stencil_core::mesh::Mesh::from_stl(&fs::read(out).unwrap()).unwrap();
    assert_eq!(m.bounds(), ([0.0; 3], [80.0, 40.0, 4.0]));
    assert!(m.is_watertight());
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn vector_mode_makes_an_island_free_stl() {
    let d = scratch("vector");
    let input = d.join("ring.svg");
    fs::write(&input, RING).unwrap();
    let out = d.join("ring.stl");
    let r = bin()
        .args([
            input.to_str().unwrap(),
            "--vector",
            "--detail",
            "2",
            "--width",
            "60",
            "-o",
            out.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    assert_stl(&out);
    let stderr = String::from_utf8_lossy(&r.stderr);
    assert!(stderr.contains("0 remaining, watertight true"), "{stderr}");
}

#[test]
fn aligned_spacing_exports_raster_and_vector_stencils() {
    let d = scratch("aligned");
    let input = d.join("ring.svg");
    fs::write(&input, RING).unwrap();
    for vector in [false, true] {
        let out = d.join(if vector { "vector.stl" } else { "raster.stl" });
        let mut command = bin();
        command
            .arg(&input)
            .args([
                "--bridge-spacing",
                "aligned",
                "--bridge-min-angle",
                "90",
                "--bridges-per-island",
                "5",
                "--resolution",
                "120",
                "--width",
                "60",
                "--report",
            ])
            .arg("-o")
            .arg(&out);
        if vector {
            command.args(["--vector", "--detail", "2"]);
        }
        let result = command.output().unwrap();
        let stderr = String::from_utf8_lossy(&result.stderr);
        assert!(result.status.success(), "{stderr}");
        assert_stl(&out);
        let mesh = stencil_core::mesh::Mesh::from_stl(&fs::read(&out).unwrap()).unwrap();
        assert!(mesh.is_watertight());
        assert!(stderr.contains("0 remaining, watertight true"), "{stderr}");
        assert!(stderr.contains("line-axis angle"), "{stderr}");
    }
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn hardware_writes_parts_and_a_zip() {
    let d = scratch("hardware");
    let input = d.join("ring.svg");
    fs::write(&input, RING).unwrap();
    let out = d.join("parts");
    let r = bin()
        .args([
            input.to_str().unwrap(),
            "--width",
            "60",
            "--hardware",
            "M5",
            "-o",
            out.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    let stls: Vec<_> = fs::read_dir(&out)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert!(stls.len() > 1);
    for p in &stls {
        assert_stl(p);
    }
    assert!(d.join("parts.zip").exists());
}

#[test]
fn runs_a_saved_project_in_studio_format() {
    use base64::Engine as _;
    let d = scratch("project");
    let id = stencil_core::graph::Engine::new()
        .add_image(RING.as_bytes().to_vec())
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let b64 = base64::engine::general_purpose::STANDARD.encode(RING);
    let node = |nid: &str, ty: &str, params: &str| {
        format!(r#"{{"id":"{nid}","type":"studio","data":{{"type":"{ty}","params":{params}}}}}"#)
    };
    let edge = |a: &str, ao: &str, b: &str, bi: &str| {
        format!(r#"{{"source":"{a}","sourceHandle":"{ao}","target":"{b}","targetHandle":"{bi}"}}"#)
    };
    let nodes = [
        node(
            "s",
            "source",
            &format!(r#"{{"image_id":"{id}","resolution":160}}"#),
        ),
        node("t", "threshold", "{}"),
        node("tr", "trace", "{}"),
        node("v", "vector_stencil", r#"{"width_mm":60,"detail":2}"#),
        node("b", "bridges", "{}"),
    ]
    .join(",");
    let edges = [
        edge("s", "image", "t", "image"),
        edge("t", "mask", "tr", "mask"),
        edge("tr", "shapes", "v", "shapes"),
        edge("v", "solid", "b", "body"),
    ]
    .join(",");
    let project = format!(
        r#"{{"version":2,"images":{{"{id}":{{"name":"ring.svg","base64":"{b64}"}}}},"graph":{{"nodes":[{nodes}],"edges":[{edges}]}}}}"#
    );
    let path = d.join("ring.stencil.json");
    fs::write(&path, project).unwrap();
    let out = d.join("project.stl");
    let r = bin()
        .args([
            "--project",
            path.to_str().unwrap(),
            "-o",
            out.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    assert_stl(&out);
    assert!(String::from_utf8_lossy(&r.stderr).contains("0 remaining, watertight true"));
}

fn tiled_project(d: &std::path::Path) -> PathBuf {
    use base64::Engine as _;
    let id = stencil_core::graph::Engine::new()
        .add_image(RING.as_bytes().to_vec())
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let b64 = base64::engine::general_purpose::STANDARD.encode(RING);
    let node = |nid: &str, ty: &str, params: &str| {
        format!(r#"{{"id":"{nid}","type":"studio","data":{{"type":"{ty}","params":{params}}}}}"#)
    };
    let edge = |a: &str, ao: &str, b: &str, bi: &str| {
        format!(r#"{{"source":"{a}","sourceHandle":"{ao}","target":"{b}","targetHandle":"{bi}"}}"#)
    };
    let nodes = [
        node(
            "s",
            "source",
            &format!(r#"{{"image_id":"{id}","resolution":160}}"#),
        ),
        node("t", "threshold", "{}"),
        node("tr", "trace", "{}"),
        node(
            "lay",
            "tile_layout",
            r#"{"width_mm":100,"margin_mm":6,"max_x":60,"max_y":60}"#,
        ),
        node("v", "vector_stencil", r#"{"detail":2,"thickness_mm":6}"#),
        node("bridges", "bridges", "{}"),
    ]
    .join(",");
    let edges = [
        edge("s", "image", "t", "image"),
        edge("t", "mask", "tr", "mask"),
        edge("tr", "shapes", "lay", "shapes"),
        edge("tr", "shapes", "v", "shapes"),
        edge("lay", "tiles", "v", "tiles"),
        edge("v", "parts", "bridges", "body"),
    ]
    .join(",");
    let path = d.join("tiled.stencil.json");
    fs::write(
        &path,
        format!(
            r#"{{"version":2,"images":{{"{id}":{{"name":"ring.svg","base64":"{b64}"}}}},"graph":{{"nodes":[{nodes}],"edges":[{edges}]}}}}"#
        ),
    )
    .unwrap();
    path
}

#[test]
fn overrides_layout_and_report_flags_work() {
    let d = scratch("flags");
    let path = tiled_project(&d);
    let layout = d.join("layout.png");
    let report = d.join("report.json");
    let out = d.join("tiled.stl");
    let r = bin()
        .args(["--project", path.to_str().unwrap(), "-o"])
        .arg(&out)
        .args(["--set", "lay.max_x=50", "--set", "bridges.bridge_mm=2.2"])
        .arg("--layout")
        .arg(&layout)
        .arg("--report")
        .arg("--report-file")
        .arg(&report)
        .output()
        .unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    // several parts are written as files inside a folder with the output's name
    let parts: Vec<_> = fs::read_dir(&out)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert!(parts.len() > 1);
    parts.iter().for_each(|p| assert_stl(p));
    assert!(fs::read(&layout).unwrap().starts_with(b"\x89PNG"));
    let json: serde_json::Value = serde_json::from_slice(&fs::read(&report).unwrap()).unwrap();
    assert!(["ready", "check", "blocked"].contains(&json["verdict"].as_str().unwrap()));
    assert!(json["timing"].as_array().is_some_and(|t| !t.is_empty()));
    assert!(String::from_utf8_lossy(&r.stderr).contains("print readiness:"));
    let strict = bin()
        .args(["--project", path.to_str().unwrap(), "--strict"])
        .arg("-o")
        .arg(&out)
        .output()
        .unwrap();
    assert_eq!(
        strict.status.success(),
        json["verdict"] == "ready",
        "{}",
        String::from_utf8_lossy(&strict.stderr)
    );
}

#[test]
fn bad_overrides_are_rejected() {
    let d = scratch("badset");
    let path = tiled_project(&d);
    for set in [
        "lay.nope=1",
        "ghost.max_x=1",
        "lay.max_x=abc",
        "lay.max_x=100000",
        "lay.max_x",
    ] {
        let r = bin()
            .args(["--project", path.to_str().unwrap(), "--set", set])
            .output()
            .unwrap();
        assert!(!r.status.success(), "{set} should fail");
    }
}

#[test]
fn list_params_shows_ranges() {
    let r = bin()
        .args(["--list-params", "tile_layout"])
        .output()
        .unwrap();
    assert!(r.status.success());
    let out = String::from_utf8_lossy(&r.stdout);
    assert!(out.contains("seam_shift") && out.contains("max_x"));
    assert!(!out.contains("vector_stencil"));
    assert!(!bin()
        .args(["--list-params", "nope"])
        .output()
        .unwrap()
        .status
        .success());
}

#[test]
fn list_params_can_print_markdown() {
    let r = bin()
        .args([
            "--list-params",
            "tile_layout",
            "--params-format",
            "markdown",
        ])
        .output()
        .unwrap();
    assert!(r.status.success());
    let out = String::from_utf8_lossy(&r.stdout);
    assert!(out.contains("| Parameter |") && out.contains("| `seam_shift` |"));
    assert!(!bin()
        .args(["--list-params", "--params-format", "html"])
        .output()
        .unwrap()
        .status
        .success());
}

#[test]
fn the_parameter_reference_is_up_to_date() {
    let r = bin()
        .args(["--list-params", "--params-format", "markdown"])
        .output()
        .unwrap();
    let now = String::from_utf8_lossy(&r.stdout);
    let file =
        fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../PARAMETERS.md")).unwrap();
    assert!(
        file.ends_with(now.as_ref()),
        "PARAMETERS.md is out of date: regenerate it with `stencil --list-params --params-format markdown`"
    );
}

#[test]
fn sweep_and_batch_make_one_folder_per_run_and_a_summary() {
    let d = scratch("many");
    let path = tiled_project(&d);
    let out = d.join("runs");
    let r = bin()
        .args([
            "--project",
            path.to_str().unwrap(),
            "--sweep",
            "lay.max_x=50,60",
            "-o",
        ])
        .arg(&out)
        .output()
        .unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    for run in ["max_x=50", "max_x=60"] {
        assert!(out.join(run).join("report.json").exists(), "{run}");
    }
    let csv = fs::read_to_string(out.join("summary.csv")).unwrap();
    assert_eq!(csv.lines().count(), 3);
    assert!(csv
        .lines()
        .next()
        .unwrap()
        .contains("seam_step_mm,paint_under_blocks_mm2"));
    let one: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(out.join("max_x=50").join("report.json")).unwrap(),
    )
    .unwrap();
    assert!(one["metrics"]["seam_step_mm"].is_number(), "{one}");
    assert!(String::from_utf8_lossy(&r.stderr).contains("fewest seam steps"));

    let pics = d.join("pics");
    fs::create_dir_all(&pics).unwrap();
    fs::write(pics.join("a.svg"), RING).unwrap();
    fs::write(pics.join("b.svg"), RING).unwrap();
    let out = d.join("batch");
    let r = bin()
        .args(["--project", path.to_str().unwrap(), "--batch"])
        .arg(&pics)
        .arg("-o")
        .arg(&out)
        .output()
        .unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    for run in ["a", "b"] {
        assert!(out.join(run).join("report.json").exists(), "{run}");
        assert!(fs::read_dir(out.join(run)).unwrap().count() > 2);
    }
    let bad = bin()
        .args([
            "--project",
            path.to_str().unwrap(),
            "--sweep",
            "lay.max_x=50,abc",
            "-o",
        ])
        .arg(d.join("bad"))
        .output()
        .unwrap();
    assert!(!bad.status.success());
}

fn reuse_project(d: &Path) -> PathBuf {
    use base64::Engine as _;
    let path = d.join("reuse.json");
    fs::write(&path, json!({
        "images": {"picture": {"base64": base64::engine::general_purpose::STANDARD.encode(HOLES)}},
        "graph": {
            "nodes": [
                {"id": "src", "type": "source", "params": {"image_id": "picture", "resolution": 80}},
                {"id": "thr", "type": "threshold", "params": {}},
                {"id": "st", "type": "stencil", "params": {"width_mm": 60, "thickness_mm": 2}},
                {"id": "br", "type": "bridges", "params": {}}
            ],
            "edges": [
                {"from": ["src", "image"], "to": ["thr", "image"]},
                {"from": ["thr", "mask"], "to": ["st", "mask"]},
                {"from": ["st", "solid"], "to": ["br", "body"]}
            ]
        }
    }).to_string()).unwrap();
    path
}

fn report_in(dir: &Path) -> Json {
    serde_json::from_slice(&fs::read(dir.join("report.json")).unwrap()).unwrap()
}

fn cached(report: &Json, id: &str) -> bool {
    report["timing"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["node"] == id)
        .unwrap()["cached"]
        .as_bool()
        .unwrap()
}

fn assert_same_run(actual: &Path, expected: &Path) {
    let files = |dir: &Path| {
        let mut files: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .filter(|n| n != "report.json")
            .collect();
        files.sort();
        files
    };
    let names = files(expected);
    assert_eq!(files(actual), names);
    for name in names {
        assert!(
            fs::read(actual.join(&name)).unwrap() == fs::read(expected.join(&name)).unwrap(),
            "output bytes differ: {}",
            actual.join(name).display()
        );
    }
    let normalize = |mut report: Json| {
        let timing = report["timing"].as_array_mut().unwrap();
        for t in timing.iter_mut() {
            t.as_object_mut().unwrap().remove("ms");
            t.as_object_mut().unwrap().remove("cached");
        }
        timing.sort_by_key(|t| t["node"].as_str().unwrap().to_string());
        report
    };
    assert_eq!(normalize(report_in(actual)), normalize(report_in(expected)));
}

fn single_args(project: &Path, dir: &Path, extra: &[&str]) -> Vec<String> {
    fs::create_dir_all(dir).unwrap();
    let mut args = vec![
        "stencil".into(),
        "--project".into(),
        project.to_str().unwrap().into(),
        "--threads".into(),
        "1".into(),
        "-o".into(),
        dir.to_str().unwrap().into(),
        "--report-file".into(),
        dir.join("report.json").to_str().unwrap().into(),
    ];
    args.extend(extra.iter().map(|s| s.to_string()));
    args
}

fn independent(project: &Path, dir: &Path, extra: &[&str]) -> std::process::Output {
    bin()
        .args(&single_args(project, dir, extra)[1..])
        .output()
        .unwrap()
}

struct ReusedCli {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl ReusedCli {
    fn new() -> Self {
        let mut child = bin()
            .arg("--sweep-worker")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        Self {
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
            child,
        }
    }

    fn run(&mut self, project: &Path, dir: &Path, extra: &[&str]) {
        serde_json::to_writer(&mut self.input, &single_args(project, dir, extra)).unwrap();
        writeln!(self.input).unwrap();
        self.input.flush().unwrap();
        loop {
            let mut line = String::new();
            assert_ne!(
                self.output.read_line(&mut line).unwrap(),
                0,
                "worker exited"
            );
            if line.trim_end() == "stencil-sweep-completed" {
                break;
            }
        }
    }
}

impl Drop for ReusedCli {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn reused_batch_cartesian_sweeps_match_independent_runs() {
    let d = scratch("reuse-cartesian");
    let project = reuse_project(&d);
    let pics = d.join("pics");
    fs::create_dir(&pics).unwrap();
    fs::write(pics.join("a.svg"), HOLES).unwrap();
    fs::write(pics.join("b.svg"), HOLES.replace("r=\"28\"", "r=\"24\"")).unwrap();
    let out = d.join("runs");
    let result = bin()
        .arg("--project")
        .arg(&project)
        .arg("--batch")
        .arg(&pics)
        .args([
            "--threads",
            "1",
            "--set",
            "st.thickness_mm=3",
            "--sweep=st.width_mm=50,60",
            "--sweep",
            "br.bridge_mm=1,2",
            "-o",
        ])
        .arg(&out)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let summary = fs::read_to_string(out.join("summary.csv")).unwrap();
    assert_eq!(summary.lines().count(), 9);
    for (row, (picture, width, bridge)) in
        summary
            .lines()
            .skip(1)
            .zip(["a", "b"].into_iter().flat_map(|p| {
                [50, 60]
                    .into_iter()
                    .flat_map(move |w| [1, 2].into_iter().map(move |b| (p, w, b)))
            }))
    {
        let name = format!("{picture}_width_mm={width}_bridge_mm={bridge}");
        let dir = out.join(&name);
        let fields: Vec<_> = row.split(',').collect();
        assert_eq!(fields[0], name);
        assert_eq!(fields[1], "ok");
        assert_eq!(fields.len(), 7);
        let reference = d.join("independent");
        let source = pics.join(format!("{picture}.svg"));
        let result = independent(
            &project,
            &reference,
            &[
                "--source",
                source.to_str().unwrap(),
                "--set",
                "st.thickness_mm=3",
                "--set",
                &format!("st.width_mm={width}"),
                "--set",
                &format!("br.bridge_mm={bridge}"),
            ],
        );
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert_same_run(&dir, &reference);
        let report = report_in(&dir);
        assert_eq!(fields[2], report["verdict"].as_str().unwrap());
        assert_eq!(
            fields[3],
            report["findings"].as_array().unwrap().len().to_string()
        );
        for (field, metric) in fields[4..6]
            .iter()
            .zip(["seam_step_mm", "paint_under_blocks_mm2"])
        {
            assert_eq!(
                *field,
                report["metrics"][metric]
                    .as_f64()
                    .map_or("-".to_string(), |v| format!("{v:.1}"))
            );
        }
        assert!(fields[6].parse::<f64>().unwrap() >= 0.0);
        let first = width == 50 && bridge == 1;
        assert_eq!(cached(&report, "src"), !first);
        assert_eq!(cached(&report, "thr"), !first);
        assert_eq!(cached(&report, "st"), bridge == 2);
        assert!(!cached(&report, "br"));
    }
    assert_ne!(
        fs::read(out.join("a_width_mm=50_bridge_mm=1/stencil.stl")).unwrap(),
        fs::read(out.join("b_width_mm=50_bridge_mm=1/stencil.stl")).unwrap()
    );
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn reused_picture_pipeline_matches_independent_runs() {
    let d = scratch("reuse-picture");
    let picture = d.join("holes.svg");
    fs::write(&picture, HOLES).unwrap();
    let out = d.join("runs");
    let flags = ["--resolution", "80", "--width", "60", "--threads", "2"];
    let result = bin()
        .arg(&picture)
        .args(flags)
        .args(["--sweep", "br.bridge_mm=1,2", "-o"])
        .arg(&out)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    for bridge in [1, 2] {
        let reference = d.join("independent");
        fs::create_dir_all(&reference).unwrap();
        let result = bin()
            .arg(&picture)
            .args(flags)
            .args(["--set", &format!("br.bridge_mm={bridge}"), "-o"])
            .arg(&reference)
            .arg("--report-file")
            .arg(reference.join("report.json"))
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let dir = out.join(format!("bridge_mm={bridge}"));
        assert_same_run(&dir, &reference);
        assert_eq!(cached(&report_in(&dir), "st"), bridge == 2);
    }
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn reused_cli_reloads_same_path_sources_projects_and_embedded_assets() {
    use base64::Engine as _;
    let d = scratch("reuse-source-changes");
    let project = reuse_project(&d);
    let source = d.join("source.svg");
    fs::write(&source, HOLES).unwrap();
    let mut worker = ReusedCli::new();
    let mut previous_bytes = vec![];
    for i in 0..5 {
        if i == 2 {
            fs::write(&source, HOLES.replace("r=\"28\"", "r=\"24\"")).unwrap();
        }
        if i >= 3 {
            let mut p: Json = serde_json::from_slice(&fs::read(&project).unwrap()).unwrap();
            if i == 3 {
                p["graph"]["nodes"][2]["params"]["width_mm"] = json!(75);
            } else {
                p["images"]["picture"]["base64"] = json!(base64::engine::general_purpose::STANDARD
                    .encode(HOLES.replace("r=\"8\"", "r=\"9\"")));
            }
            fs::write(&project, p.to_string()).unwrap();
        }
        let dir = d.join(format!("run-{i}"));
        let extra = ["--source", source.to_str().unwrap()];
        worker.run(&project, &dir, &extra);
        let reference = d.join("independent");
        assert!(independent(&project, &reference, &extra).status.success());
        assert_same_run(&dir, &reference);
        let report = report_in(&dir);
        assert_eq!(cached(&report, "src"), i == 1 || i == 3);
        assert_eq!(cached(&report, "st"), i == 1);
        let bytes = fs::read(dir.join("stencil.stl")).unwrap();
        if i == 2 || i == 3 {
            assert_ne!(bytes, previous_bytes);
        }
        previous_bytes = bytes;
    }
    drop(worker);
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn reused_cli_reloads_fonts_and_preserves_unavailable_font_fallback() {
    let d = scratch("reuse-fonts");
    let project = d.join("text.json");
    fs::write(&project, json!({"graph": {
        "nodes": [
            {"id": "text", "type": "text", "params": {"text": "L", "size": 30, "system_font": "SweepTest"}},
            {"id": "st", "type": "stencil", "params": {"width_mm": 60}},
            {"id": "br", "type": "bridges", "params": {}}
        ],
        "edges": [
            {"from": ["text", "mask"], "to": ["st", "mask"]},
            {"from": ["st", "solid"], "to": ["br", "body"]}
        ]
    }}).to_string()).unwrap();
    let font = d.join("font.ttf");
    let sans = include_bytes!("../../stencil-core/fonts/DejaVuSans-Bold.ttf");
    let serif = include_bytes!("../../stencil-core/fonts/DejaVuSerif-Bold.ttf");
    let mut worker = ReusedCli::new();
    let mut outputs = vec![];
    for (i, bytes) in [
        sans.as_slice(),
        sans.as_slice(),
        serif.as_slice(),
        b"broken",
        b"broken",
        sans.as_slice(),
    ]
    .into_iter()
    .enumerate()
    {
        fs::write(&font, bytes).unwrap();
        let extra = ["--font", &format!("SweepTest={}", font.display())];
        let dir = d.join(format!("run-{i}"));
        worker.run(&project, &dir, &extra);
        let reference = d.join("independent");
        let result = independent(&project, &reference, &extra);
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert_same_run(&dir, &reference);
        assert_eq!(cached(&report_in(&dir), "text"), i == 1 || i == 4);
        outputs.push(fs::read(dir.join("stencil.stl")).unwrap());
    }
    assert_ne!(outputs[0], outputs[2]);
    assert_eq!(outputs[0], outputs[3]);
    assert_eq!(outputs[0], outputs[5]);
    drop(worker);
    let out = d.join("sweep");
    let font_arg = format!("SweepTest={}", font.display());
    let result = bin()
        .arg("--project")
        .arg(&project)
        .args(["--font", &font_arg, "--sweep", "st.width_mm=50,60", "-o"])
        .arg(&out)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    for width in [50, 60] {
        let reference = d.join("independent");
        let result = independent(
            &project,
            &reference,
            &[
                "--font",
                &font_arg,
                "--set",
                &format!("st.width_mm={width}"),
            ],
        );
        assert!(result.status.success());
        let dir = out.join(format!("width_mm={width}"));
        assert_same_run(&dir, &reference);
        assert_eq!(cached(&report_in(&dir), "text"), width == 60);
    }
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn reused_cli_does_not_cache_svg_linked_files() {
    let d = scratch("reuse-linked-svg");
    let project = reuse_project(&d);
    let linked = d.join("linked.svg");
    let source = d.join("source.svg");
    fs::write(&source, format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="120" height="120"><image width="120" height="120" xlink:href="{}"/></svg>"#,
        linked.display()
    )).unwrap();
    let mut worker = ReusedCli::new();
    let mut outputs = vec![];
    for i in 0..3 {
        fs::write(
            &linked,
            if i < 2 {
                HOLES.to_string()
            } else {
                HOLES.replace("r=\"28\"", "r=\"24\"")
            },
        )
        .unwrap();
        let extra = ["--source", source.to_str().unwrap()];
        let dir = d.join(format!("run-{i}"));
        worker.run(&project, &dir, &extra);
        let reference = d.join("independent");
        assert!(independent(&project, &reference, &extra).status.success());
        assert_same_run(&dir, &reference);
        assert!(!cached(&report_in(&dir), "src"));
        outputs.push(fs::read(dir.join("stencil.stl")).unwrap());
    }
    assert_eq!(outputs[0], outputs[1]);
    assert!(
        outputs[1] != outputs[2],
        "linked file edit did not change output"
    );
    drop(worker);
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn reused_cli_reloads_changed_embedded_models() {
    use base64::Engine as _;
    let d = scratch("reuse-models");
    let project = d.join("model.json");
    let mut worker = ReusedCli::new();
    let mut outputs = vec![];
    for (i, size) in [10.0, 10.0, 20.0].into_iter().enumerate() {
        let mesh = stencil_core::mesh::Mesh::cuboid([0.0; 3], [size; 3]);
        fs::write(&project, json!({
            "models": {"model": {"format": "stl", "base64": base64::engine::general_purpose::STANDARD.encode(mesh.to_stl())}},
            "graph": {"nodes": [{"id": "m", "type": "mesh_import", "params": {"model_id": "model", "format": "stl"}}], "edges": []}
        }).to_string()).unwrap();
        let dir = d.join(format!("run-{i}"));
        worker.run(&project, &dir, &[]);
        let reference = d.join("independent");
        assert!(independent(&project, &reference, &[]).status.success());
        assert_same_run(&dir, &reference);
        assert_eq!(cached(&report_in(&dir), "m"), i == 1);
        outputs.push(fs::read(dir.join("model.stl")).unwrap());
    }
    assert!(
        outputs[1] != outputs[2],
        "embedded model edit did not change output"
    );
    drop(worker);
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn reused_sweeps_continue_after_parameter_graph_and_strict_failures() {
    let d = scratch("reuse-failures");
    let project = reuse_project(&d);
    let image_id = stencil_core::graph::Engine::new()
        .add_image(HOLES.as_bytes().to_vec())
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    for (i, sweep) in [
        "st.width_mm=60,abc,70".to_string(),
        format!("src.image_id={image_id},missing,{image_id}"),
        "br.bridge_mm=2,0.6,3".to_string(),
    ]
    .into_iter()
    .enumerate()
    {
        let out = d.join(format!("runs-{i}"));
        let mut command = bin();
        command
            .arg("--project")
            .arg(&project)
            .args(["--threads", "1", "--sweep", &sweep, "-o"])
            .arg(&out);
        if i == 2 {
            command.arg("--strict");
        }
        let result = command.output().unwrap();
        assert_eq!(
            result.status.code(),
            Some(1),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let csv = fs::read_to_string(out.join("summary.csv")).unwrap();
        let rows: Vec<_> = csv.lines().skip(1).collect();
        assert_eq!(rows.len(), 3);
        for (row, status) in rows.iter().zip(["ok", "failed", "ok"]) {
            assert_eq!(row.split(',').nth(1).unwrap(), status, "{csv}");
        }
        let last = out.join(rows[2].split(',').next().unwrap());
        assert!(report_in(&last)["timing"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["cached"] == false));
        let (target, values) = sweep.split_once('=').unwrap();
        for (j, value) in values.split(',').enumerate() {
            let extra = format!("{target}={value}");
            let mut flags = vec!["--set", extra.as_str()];
            if i == 2 {
                flags.push("--strict");
            }
            let reference = d.join(format!("independent-{i}-{j}"));
            let result = independent(&project, &reference, &flags);
            assert_eq!(result.status.success(), j != 1);
            let actual = out.join(rows[j].split(',').next().unwrap());
            if j != 1 || i != 0 {
                assert_same_run(&actual, &reference);
            } else {
                assert!(!actual.join("report.json").exists());
            }
        }
    }
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn reused_cli_keeps_current_outputs_at_the_cache_limit() {
    use base64::Engine as _;
    let d = scratch("reuse-cache-limit");
    let project = reuse_project(&d);
    let mut p: Json = serde_json::from_slice(&fs::read(&project).unwrap()).unwrap();
    let mesh = stencil_core::mesh::Mesh::cuboid([0.0; 3], [10.0; 3]);
    p["models"] = json!({"model": {"format": "stl", "base64": base64::engine::general_purpose::STANDARD.encode(mesh.to_stl())}});
    p["graph"]["nodes"] = json!([
        {"id": "a", "type": "mesh_import", "params": {"model_id": "model", "format": "stl"}},
        {"id": "src", "type": "source", "params": {"image_id": "picture", "resolution": 20}},
        {"id": "thr", "type": "threshold", "params": {}}
    ]);
    p["graph"]["edges"] = json!([{"from": ["src", "image"], "to": ["thr", "image"]}]);
    for i in 0..61 {
        p["graph"]["nodes"].as_array_mut().unwrap().push(json!({
            "id": format!("z{i:02}"), "type": "morphology", "params": {"radius": 0, "iterations": i + 1}
        }));
        p["graph"]["edges"].as_array_mut().unwrap().push(json!({
            "from": ["thr", "mask"], "to": [format!("z{i:02}"), "mask"]
        }));
    }
    fs::write(&project, p.to_string()).unwrap();
    let out = d.join("runs");
    let result = bin()
        .arg("--project")
        .arg(&project)
        .args(["--threads", "1", "--sweep", "thr.threshold=100,110", "-o"])
        .arg(&out)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let dir = out.join("threshold=110");
    let reference = d.join("independent");
    assert!(
        independent(&project, &reference, &["--set", "thr.threshold=110"])
            .status
            .success()
    );
    assert_same_run(&dir, &reference);
    assert!(cached(&report_in(&dir), "a"));
    fs::remove_dir_all(d).unwrap();
}

#[test]
fn a_graph_without_output_is_reported() {
    let d = scratch("empty");
    let path = d.join("empty.stencil.json");
    fs::write(
        &path,
        r#"{"version":2,"images":{},"graph":{"nodes":[],"edges":[]}}"#,
    )
    .unwrap();
    let r = bin()
        .args(["--project", path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(!r.status.success());
    assert!(String::from_utf8_lossy(&r.stderr).contains("no STL"));
}

#[test]
fn bad_input_fails_with_a_message() {
    let r = bin().arg("/definitely/not/here.png").output().unwrap();
    assert!(!r.status.success());
    assert!(String::from_utf8_lossy(&r.stderr).contains("cannot read"));
    let r = bin().output().unwrap();
    assert!(!r.status.success());
    let r = bin()
        .args(["x.png", "--z-bridging", "nonsense"])
        .output()
        .unwrap();
    assert!(!r.status.success());
}
