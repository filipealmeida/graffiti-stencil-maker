//! Measures the CLI progress hook against an otherwise identical graph with no hook.
use serde_json::json;
use std::{cell::Cell, rc::Rc, time::Instant};
use stencil_core::{graph::Engine, progress};

fn main() {
    stencil_core::init_threads(Some(1));
    let path = std::env::args().nth(1).expect("supply the benchmark SVG");
    let svg = std::fs::read(path).expect("read benchmark SVG");
    let mut samples = Vec::new();
    for iteration in 0..6 {
        let hooked = iteration % 2 == 1;
        let mut engine = Engine::new();
        let image = engine.add_image(svg.clone()).unwrap();
        let graph = json!({
            "nodes": [
                {"id":"src","type":"source","params":{"image_id":image["id"],"resolution":500}},
                {"id":"thr","type":"threshold","params":{}},
                {"id":"st","type":"stencil","params":{"width_mm":120,"thickness_mm":2}},
                {"id":"br","type":"bridges","params":{"bridge_spacing":"almost greedy"}}
            ],
            "edges": [
                {"from":["src","image"],"to":["thr","image"]},
                {"from":["thr","mask"],"to":["st","mask"]},
                {"from":["st","solid"],"to":["br","body"]}
            ]
        });
        let calls = Rc::new(Cell::new(0));
        let spent = Rc::new(Cell::new(0.0));
        let start = Instant::now();
        if hooked {
            let calls = calls.clone();
            let spent = spent.clone();
            progress::set_hook(Some(Rc::new(move |label, fraction| {
                let t = Instant::now();
                eprintln!(
                    "progress {:3.0}% ({:.1}s): {label}",
                    fraction * 100.0,
                    start.elapsed().as_secs_f64()
                );
                calls.set(calls.get() + 1);
                spent.set(spent.get() + t.elapsed().as_secs_f64() * 1000.0);
            })));
        }
        let result = engine.run(&graph, None, &|| start.elapsed().as_secs_f64() * 1000.0);
        let wall_ms = start.elapsed().as_secs_f64() * 1000.0;
        progress::set_hook(None);
        assert_eq!(result["status"], "done", "{result}");
        assert_eq!(result["nodes"]["br"]["state"], "done", "{result}");
        samples.push(json!({"hooked":hooked, "wallMs":wall_ms, "events":calls.get(), "callbackMs":spent.get(),
            "key":result["nodes"]["br"]["key"]}));
    }
    assert!(samples.iter().all(|s| s["key"] == samples[0]["key"]));
    println!("{}", json!(samples));
}
