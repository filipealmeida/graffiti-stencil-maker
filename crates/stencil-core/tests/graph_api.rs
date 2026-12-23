use serde_json::json;
use std::rc::Rc;
use stencil_core::graph::{
    migrate_graph, node_types, Art, Engine, Layer, Mask, Parts, PreparedRun, RgbImage, Solid,
    Value, P,
};

#[test]
fn graph_facade_preserves_public_value_types_and_encoding() {
    let _: Option<P> = None;
    let image = Rc::new(RgbImage {
        w: 2,
        h: 1,
        rgb: vec![0, 0, 0, 255, 255, 255],
    });
    let layer = Value::Layer(Rc::new(Layer {
        art: Art::Image(image.clone()),
        x: 3.0,
        y: 4.0,
        sx: 2.0,
        sy: 3.0,
    }));
    assert_eq!(layer.info()["width"], 4.0);
    assert_eq!(layer.info()["height"], 3.0);
    assert_eq!(
        layer.encode().unwrap(),
        Value::Image(image).encode().unwrap()
    );

    let mask = Value::Mask(Rc::new(Mask {
        w: 2,
        h: 1,
        paint: vec![true, false],
    }));
    assert_eq!(mask.info()["coverage"], 0.5);
    let (mime, png) = mask.encode_png().unwrap();
    assert_eq!(mime, "image/png");
    assert_eq!(
        image::load_from_memory(&png).unwrap().to_luma8().as_raw(),
        &[0, 255]
    );
    assert!(mask.dxf().is_none());
    assert!(mask.part("missing").is_none());

    let solid = Value::Solid(Rc::new(Solid {
        stl: vec![1, 2, 3],
        stats: json!({"watertight": true}),
    }));
    assert_eq!(solid.encode().unwrap(), ("model/stl", vec![1, 2, 3]));
    assert_eq!(solid.part("plate"), Some(vec![1, 2, 3]));
    let parts = Value::Parts(Rc::new(Parts {
        files: vec![("tile.stl".into(), vec![4, 5, 6])],
        meta: json!({}),
    }));
    assert_eq!(parts.encode().unwrap(), ("model/stl", vec![4, 5, 6]));
    assert_eq!(parts.part("tile.stl"), Some(vec![4, 5, 6]));
    assert_eq!(parts.info()["files"]["tile.stl"], 3);
}

fn chain(count: usize) -> serde_json::Value {
    let mut nodes = vec![json!({"id": "n0", "type": "text", "params": {"text": "O", "size": 20}})];
    let mut edges = vec![];
    for i in 1..count {
        nodes.push(json!({"id": format!("n{i}"), "type": "morphology", "params": {"radius": 1}}));
        edges.push(
            json!({"from": [format!("n{}", i - 1), "mask"], "to": [format!("n{i}"), "mask"]}),
        );
    }
    json!({"nodes": nodes, "edges": edges})
}

#[test]
fn prepared_chain_matches_batch_and_warms_more_than_64_entries() {
    let graph = chain(70);
    let mut batch = Engine::new();
    let expected = batch.run(&graph, None, &|| 0.0);
    let mut engine = Engine::new();
    let mut run = PreparedRun::new(&graph, None).unwrap();
    for id in run.order().to_vec() {
        let step = engine.step(&mut run, &id, &|| 0.0).unwrap();
        assert_eq!(step["nodes"].as_object().unwrap().len(), 1);
        assert_eq!(step["nodes"][&id], expected["nodes"][&id]);
        assert_eq!(step["fresh"].as_array().unwrap().len(), 1);
        assert_eq!(step["log"].as_array().unwrap().len(), 1);
        assert_eq!(step["log"][0]["node"], id);
    }
    let first = expected["nodes"]["n0"]["key"].as_str().unwrap();
    assert!(engine.value(first, "mask").is_some());
    assert!(engine
        .step(&mut run, "n69", &|| 0.0)
        .unwrap_err()
        .contains("already"));
    drop(run);
    let warm = engine.run(&graph, None, &|| 0.0);
    assert!(warm["nodes"]
        .as_object()
        .unwrap()
        .values()
        .all(|n| n["cached"] == true));
    assert!(warm["fresh"].as_array().unwrap().is_empty());
}

#[test]
fn prepared_branches_allow_cost_order_target_only_warm_and_edited_reruns() {
    let mut graph = chain(3);
    graph["nodes"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id": "branch", "type": "morphology", "params": {"radius": 2}}));
    graph["edges"]
        .as_array_mut()
        .unwrap()
        .push(json!({"from": ["n0", "mask"], "to": ["branch", "mask"]}));
    let mut engine = Engine::new();
    let mut keys = std::collections::HashMap::new();
    for warm in [false, true] {
        let mut run = PreparedRun::new(&graph, None).unwrap();
        assert!(engine
            .step(&mut run, "n2", &|| 0.0)
            .unwrap_err()
            .contains("waiting"));
        for id in ["n0", "branch", "n1", "n2"] {
            let r = engine.step(&mut run, id, &|| 0.0).unwrap();
            assert_eq!(r["nodes"][id]["cached"], warm);
            assert_eq!(r["fresh"].as_array().unwrap().is_empty(), warm);
            let key = r["nodes"][id]["key"].as_str().unwrap().to_string();
            if warm {
                assert_eq!(keys[id], key);
            } else {
                keys.insert(id.to_string(), key);
            }
        }
    }
    graph["nodes"][1]["params"]["radius"] = json!(3);
    let mut run = PreparedRun::new(&graph, Some(&["n2".into()])).unwrap();
    assert_eq!(run.order(), &["n0", "n1", "n2"]);
    assert!(engine
        .step(&mut run, "branch", &|| 0.0)
        .unwrap_err()
        .contains("not selected"));
    for id in run.order().to_vec() {
        let r = engine.step(&mut run, &id, &|| 0.0).unwrap();
        assert_eq!(r["nodes"][&id]["cached"], id == "n0");
    }
}

#[test]
fn prepared_validation_is_upfront_and_failed_dependencies_do_not_block_other_branches() {
    let mut invalid = chain(3);
    invalid["nodes"][2]["type"] = json!("unknown");
    assert!(PreparedRun::new(&invalid, Some(&["n0".into()]))
        .err()
        .unwrap()
        .contains("unknown"));
    invalid = chain(3);
    invalid["nodes"][2]["id"] = json!("n0");
    assert!(PreparedRun::new(&invalid, None)
        .err()
        .unwrap()
        .contains("duplicate"));
    invalid = chain(3);
    invalid["edges"][0]["from"][1] = json!("solid");
    assert!(PreparedRun::new(&invalid, None)
        .err()
        .unwrap()
        .contains("invalid connection"));
    invalid = chain(3);
    invalid["edges"]
        .as_array_mut()
        .unwrap()
        .push(json!({"from": ["n2", "mask"], "to": ["n1", "mask"]}));
    assert!(PreparedRun::new(&invalid, None)
        .err()
        .unwrap()
        .contains("cycle"));
    assert_eq!(
        PreparedRun::new(&invalid, Some(&["n0".into()]))
            .unwrap()
            .order(),
        &["n0"]
    );
    assert!(PreparedRun::new(&json!({}), None).is_err());
    assert_eq!(
        PreparedRun::new(&chain(3), Some(&[]))
            .unwrap()
            .order()
            .len(),
        3
    );
    assert!(PreparedRun::new(&chain(3), Some(&["absent".into()]))
        .unwrap()
        .order()
        .is_empty());

    let graph = json!({
        "nodes": [
            {"id": "bad", "type": "source", "params": {"image_id": "missing"}},
            {"id": "child", "type": "threshold"},
            {"id": "ok", "type": "text", "params": {"text": "O", "size": 20}},
            {"id": "unconnected", "type": "threshold"}
        ],
        "edges": [{"from": ["bad", "image"], "to": ["child", "image"]}]
    });
    let mut engine = Engine::new();
    let mut run = PreparedRun::new(&graph, None).unwrap();
    for (id, message) in [
        ("bad", "image"),
        ("child", "earlier node failed"),
        ("unconnected", "not connected"),
    ] {
        let r = engine.step(&mut run, id, &|| 0.0).unwrap();
        assert_eq!(r["nodes"][id]["state"], "error");
        assert!(r["nodes"][id]["error"].as_str().unwrap().contains(message));
        assert!(r["fresh"].as_array().unwrap().is_empty());
    }
    assert_eq!(
        engine.step(&mut run, "ok", &|| 0.0).unwrap()["nodes"]["ok"]["state"],
        "done"
    );
}

#[test]
fn abandoning_prepared_run_preserves_completed_cache_without_leaking_run_state() {
    let graph = chain(3);
    let mut engine = Engine::new();
    let mut old = PreparedRun::new(&graph, None).unwrap();
    engine.step(&mut old, "n0", &|| 0.0).unwrap();
    let mut newer = PreparedRun::new(&graph, None).unwrap();
    drop(old);
    for id in newer.order().to_vec() {
        let r = engine.step(&mut newer, &id, &|| 0.0).unwrap();
        assert_eq!(r["nodes"][&id]["cached"], id == "n0");
    }
}

#[test]
fn prepared_schedule_uses_migrated_nodes_and_connections() {
    let graph = json!({
        "nodes": [
            {"id": "text", "type": "text", "params": {"text": "O", "size": 20}},
            {"id": "stencil", "type": "stencil", "params": {"bridge_mm": 1.0}},
            {"id": "tiles", "type": "tiles"}
        ],
        "edges": [
            {"from": ["text", "mask"], "to": ["stencil", "mask"]},
            {"from": ["stencil", "solid"], "to": ["tiles", "solid"]}
        ]
    });
    let mut run = PreparedRun::new(&graph, None).unwrap();
    assert!(run.schedule()["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == "stencil-bridges"));
    let mut engine = Engine::new();
    for id in run.order().to_vec() {
        let r = engine.step(&mut run, &id, &|| 0.0).unwrap();
        assert_eq!(r["nodes"][&id]["state"], "done", "{r}");
    }
}

#[test]
fn execution_keeps_stable_keys_clamped_params_fresh_outputs_and_hot_sources() {
    let mut engine = Engine::new();
    let bytes = br#"<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2"/></svg>"#;
    let id = engine.add_image(bytes.to_vec()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(engine.has_image(&id));
    let mut graph = json!({
        "nodes": [
            {"id": "source", "type": "source", "params": {"image_id": id, "resolution": 20}},
            {"id": "mask", "type": "threshold", "params": {"threshold": 0}}
        ],
        "edges": [{"from": ["source", "image"], "to": ["mask", "image"]}]
    });
    assert_eq!(migrate_graph(&graph), graph);
    assert!(node_types()
        .as_array()
        .unwrap()
        .iter()
        .any(|d| d["id"] == "threshold"));
    let first = engine.run(&graph, None, &|| 0.0);
    assert_eq!(first["nodes"]["mask"]["state"], "done");
    let first_key = first["nodes"]["mask"]["key"].as_str().unwrap().to_string();
    let source_key = first["nodes"]["source"]["key"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(engine.take_fresh().len(), 2);
    assert!(engine.take_fresh().is_empty());

    graph["nodes"][1]["params"]["threshold"] = json!(-10);
    let cached = engine.run(&graph, None, &|| 0.0);
    assert_eq!(cached["nodes"]["mask"]["key"], first_key);
    assert_eq!(cached["nodes"]["mask"]["cached"], true);
    assert!(cached["fresh"].as_array().unwrap().is_empty());
    assert!(engine.take_fresh().is_empty());
    assert!(engine.report(&graph, &cached)["timing"].is_array());

    for threshold in 1..=63 {
        graph["nodes"][1]["params"]["threshold"] = json!(threshold);
        let result = engine.run(&graph, None, &|| 0.0);
        assert_eq!(result["nodes"]["mask"]["state"], "done");
        assert_eq!(engine.take_fresh().len(), 1);
    }
    assert!(engine.value(&source_key, "image").is_some());
    assert!(engine.value(&first_key, "mask").is_some());
    graph["nodes"][1]["params"]["threshold"] = json!(64);
    engine.run(&graph, None, &|| 0.0);
    assert!(engine.value(&first_key, "mask").is_some());
}
