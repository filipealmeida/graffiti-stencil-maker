//! cargo run --release -p stencil-core --example graph_cache -- [small|large|split|edits]
use serde_json::{json, Value as Json};
use std::time::Instant;
use stencil_core::graph::{Engine, PreparedRun};

const SVG: &[u8] = br#"<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048"><rect width="2048" height="2048" fill="white"/><circle cx="1024" cy="1024" r="700"/></svg>"#;

fn engine() -> (Engine, String) {
    let mut e = Engine::new();
    let id = e.add_image(SVG.to_vec()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    (e, id)
}

fn graph(id: &str, count: usize, branches: bool) -> Json {
    let mut nodes =
        vec![json!({"id":"n0","type":"source","params":{"image_id":id,"resolution":32}})];
    let mut edges = vec![];
    for i in 1..count {
        let threshold = branches || i == 1;
        nodes.push(
            json!({"id":format!("n{i}"),"type":if threshold {"threshold"} else {"morphology"},
            "params":if threshold {json!({"threshold":i})} else {json!({"radius":1})}}),
        );
        edges.push(json!({"from":[if threshold {"n0".into()} else {format!("n{}", i-1)},if threshold {"image"} else {"mask"}],
            "to":[format!("n{i}"),if threshold {"image"} else {"mask"}]}));
    }
    json!({"nodes":nodes,"edges":edges})
}

fn run(e: &mut Engine, g: &Json, targets: Option<&[String]>) -> Json {
    let mut prepared = PreparedRun::new(g, targets).unwrap();
    let mut hits = 0;
    let mut fresh = 0;
    let start = Instant::now();
    for id in prepared.order().to_vec() {
        let r = e.step(&mut prepared, &id, &|| 0.0).unwrap();
        assert_eq!(r["nodes"][&id]["state"], "done", "{r}");
        hits += usize::from(r["nodes"][&id]["cached"] == true);
        for f in r["fresh"].as_array().unwrap() {
            let v = e
                .value(f["key"].as_str().unwrap(), f["out"].as_str().unwrap())
                .unwrap();
            assert!(!v.encode().unwrap().1.is_empty());
            fresh += 1;
        }
    }
    json!({"nodes":prepared.order().len(),"hits":hits,"computed":prepared.order().len()-hits,
        "fresh":fresh,"wall_ms":start.elapsed().as_secs_f64()*1000.0,"cache":e.cache_stats()})
}

fn main() {
    let scenario = std::env::args().nth(1).unwrap_or("small".into());
    let (mut e, id) = engine();
    let mut samples = vec![];
    match scenario.as_str() {
        "small" => {
            for branches in [false, true] {
                let (mut e, id) = engine();
                let mut g = graph(&id, 96, branches);
                let cold = run(&mut e, &g, None);
                let warm = run(&mut e, &g, None);
                g["nodes"][95]["params"] = if branches {
                    json!({"threshold":200})
                } else {
                    json!({"radius":2})
                };
                let edit = run(&mut e, &g, None);
                samples.push(json!({"branches":branches,"cold":cold,"warm":warm,"edit":edit}));
            }
        }
        "large" => {
            let mut g = graph(&id, 1, false);
            for resolution in 1976..2000 {
                g["nodes"][0]["params"]["resolution"] = json!(resolution);
                let sample = run(&mut e, &g, None);
                assert_eq!(
                    sample["computed"], 1,
                    "large workload must use distinct keys"
                );
                samples.push(sample);
            }
            samples.push(run(&mut e, &g, None));
        }
        "edits" => {
            let mut g = graph(&id, 2, true);
            for threshold in 1..=80 {
                g["nodes"][1]["params"]["threshold"] = json!(threshold);
                samples.push(run(&mut e, &g, None));
            }
        }
        "split" => {
            let (mut helper, _) = engine();
            let g = graph(&id, 96, true);
            // Same target closures used by independent UI engines; shared source runs in both.
            let a: Vec<_> = (1..48).map(|i| format!("n{i}")).collect();
            let b: Vec<_> = (48..96).map(|i| format!("n{i}")).collect();
            samples.push(json!({"primary":run(&mut e,&g,None)}));
            for _ in 0..3 {
                samples.push(json!({"primary":run(&mut e,&g,Some(&a)),
                    "helper":run(&mut helper,&g,Some(&b))}));
            }
        }
        _ => panic!("unknown scenario: {scenario}"),
    }
    println!("{}", json!({"scenario":scenario,"samples":samples}));
}
