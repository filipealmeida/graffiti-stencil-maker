use super::*;

/// Puts a Bridges node after each of the nodes, as the stencil nodes no longer bridge themselves.
fn with_bridges(mut g: Json, after: &[&str]) -> Json {
    for id in after {
        let ty = g["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == *id)
            .unwrap()["type"]
            .as_str()
            .unwrap()
            .to_string();
        migrate::add_bridges(&mut g, id, &ty, Default::default());
    }
    g
}

fn test_png() -> Vec<u8> {
    let img = image::GrayImage::from_fn(120, 120, |x, y| {
        let d = (((x as f64 - 60.0).powi(2) + (y as f64 - 60.0).powi(2)).sqrt()) as u32;
        image::Luma([if (30..40).contains(&d) { 0 } else { 255 }])
    });
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

#[test]
fn source_resolution_percent_preserves_legacy_and_full_image_size() {
    let mut e = Engine::new();
    let image = br#"<svg xmlns="http://www.w3.org/2000/svg" width="4001" height="100"><rect width="4001" height="100"/></svg>"#.to_vec();
    let id = e.add_image(image).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut graph = json!({
        "nodes": [{"id": "s", "type": "source", "params": {"image_id": id, "resolution": 120}}],
        "edges": []
    });
    for (percent, expected) in [
        (0, (120, 3)),
        (1, (40, 1)),
        (50, (2001, 50)),
        (100, (4001, 100)),
    ] {
        graph["nodes"][0]["params"]["resolution_percent"] = json!(percent);
        let result = e.run(&graph, None, &|| 0.0);
        assert_eq!(result["nodes"]["s"]["state"], "done", "{result}");
        let key = result["nodes"]["s"]["key"].as_str().unwrap();
        let Some(Value::Image(image)) = e.value(key, "image") else {
            panic!("missing image")
        };
        assert_eq!((image.w, image.h), expected);
        let info = e.image_info(&id, expected.0 as u32).unwrap();
        assert_eq!(info["working"], json!([expected.0, expected.1]));
    }
}

#[test]
fn reduced_colours_can_be_cleaned_before_tone_patterns() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let graph = json!({
        "nodes": [
            {"id": "s", "type": "source", "params": {"image_id": id, "resolution": 120}},
            {"id": "r", "type": "reduce", "params": {"colours": 3, "edge_smooth": 1.0, "edge_sensitivity": 30}},
            {"id": "c", "type": "clean_colours", "params": {"min_area": 5}},
            {"id": "t", "type": "tone_patterns", "params": {}}
        ],
        "edges": [
            {"from": ["s", "image"], "to": ["r", "image"]},
            {"from": ["r", "image"], "to": ["c", "image"]},
            {"from": ["c", "image"], "to": ["t", "image"]}
        ]
    });
    let result = e.run(&graph, None, &|| 0.0);
    assert_eq!(result["nodes"]["t"]["state"], "done", "{result}");
}

#[test]
fn vector_colour_workflow_preserves_physical_scale_and_exports_a_manifold_stl() {
    let mut engine = Engine::new();
    let image = br##"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#ffffff"/><rect x="4" y="4" width="32" height="12" fill="#222222"/></svg>"##;
    let id = engine.add_image(image.to_vec()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut graph = json!({
        "nodes": [
            {"id":"source","type":"source","params":{"image_id":id,"resolution":40}},
            {"id":"regions","type":"colour_regions","params":{"width_mm":40,"flatten":0,"min_area_mm2":0}},
            {"id":"pattern","type":"lattice_pattern","params":{"kind":"re-entrant hexagon","cell_mm":5,"member_mm":0.8,"angle":30}},
            {"id":"tones","type":"vector_tone_patterns","params":{}},
            {"id":"plate","type":"vector_stencil","params":{"width_mm":200,"margin_mm":4,"thickness_mm":2}}
        ],
        "edges":[
            {"from":["source","image"],"to":["regions","image"]},
            {"from":["regions","regions"],"to":["tones","regions"]},
            {"from":["pattern","pattern"],"to":["tones","pattern"]},
            {"from":["tones","shapes"],"to":["plate","shapes"]}
        ]
    });
    let result = engine.run(&graph, None, &|| 0.0);
    assert_eq!(result["nodes"]["plate"]["state"], "done", "{result}");
    let key = result["nodes"]["plate"]["key"].as_str().unwrap();
    let Some(Value::Solid(solid)) = engine.value(key, "solid") else {
        panic!("no solid")
    };
    let mesh = crate::mesh::Mesh::from_stl(&solid.stl).unwrap();
    assert!(mesh.is_watertight() && mesh.is_edge_manifold());
    let (lo, hi) = mesh.bounds();
    assert!((hi[0] - lo[0] - 48.0).abs() < 0.001);
    assert!((hi[1] - lo[1] - 28.0).abs() < 0.001);
    let key = result["nodes"]["tones"]["key"].as_str().unwrap();
    let value = engine.value(key, "shapes").unwrap();
    assert_eq!(value.info()["width_mm"], 40.0);
    assert!(String::from_utf8(value.encode().unwrap().1)
        .unwrap()
        .contains("width=\"40mm\""));

    graph["edges"]
        .as_array_mut()
        .unwrap()
        .retain(|e| e["to"] != json!(["tones", "pattern"]));
    graph["nodes"][3]["params"] = json!({"default_kind":"empty"});
    let result = engine.run(&graph, None, &|| 0.0);
    assert_eq!(result["nodes"]["plate"]["state"], "done", "{result}");
    let key = result["nodes"]["plate"]["key"].as_str().unwrap();
    let Some(Value::Solid(solid)) = engine.value(key, "solid") else {
        panic!("no full plate")
    };
    let mesh = crate::mesh::Mesh::from_stl(&solid.stl).unwrap();
    assert!(mesh.is_watertight() && mesh.is_edge_manifold());
}

#[test]
fn tone_patterns_default_and_override_extreme_colours() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut graph = json!({
        "nodes": [
            {"id": "s", "type": "source", "params": {"image_id": id, "resolution": 120}},
            {"id": "t", "type": "tone_patterns", "params": {}}
        ],
        "edges": [{"from": ["s", "image"], "to": ["t", "image"]}]
    });
    let result = e.run(&graph, None, &|| 0.0);
    assert_eq!(result["nodes"]["t"]["state"], "done", "{result}");
    let key = result["nodes"]["t"]["key"].as_str().unwrap();
    let Some(Value::Mask(default)) = e.value(key, "mask") else {
        panic!("missing mask")
    };
    assert!(default.paint[60 * 120 + 95]);
    assert!(!default.paint[0]);

    graph["nodes"][1]["params"]["lattice_invert_1"] = json!(true);
    let result = e.run(&graph, None, &|| 0.0);
    let key = result["nodes"]["t"]["key"].as_str().unwrap();
    let Some(Value::Mask(inverted)) = e.value(key, "mask") else {
        panic!("missing mask")
    };
    assert!(!inverted.paint[60 * 120 + 95]);
    assert!(!inverted.paint[0]);
    let Some(Value::Layout(palette)) = e.value(key, "palette") else {
        panic!("missing palette")
    };
    assert_eq!(palette["colours"], json!([[0, 0, 0], [255, 255, 255]]));

    graph["nodes"][1]["params"] = json!({
        "lattice_kind_1": "empty",
        "lattice_kind_2": "solid"
    });
    let result = e.run(&graph, None, &|| 0.0);
    assert_eq!(result["nodes"]["t"]["state"], "done", "{result}");
    let key = result["nodes"]["t"]["key"].as_str().unwrap();
    let Some(Value::Mask(lattices)) = e.value(key, "mask") else {
        panic!("missing mask")
    };
    assert!(!lattices.paint[60 * 120 + 95]);
    assert!(lattices.paint[0]);
}

#[test]
fn legacy_tone_settings_migrate_to_numbered_colours() {
    let graph = json!({
        "nodes": [
            {"id": "old", "type": "tone_patterns", "params": {"kind_1": "dots", "spacing_1": 3.0, "cover_1": 40}},
            {"id": "classic", "type": "tone_patterns", "params": {"tone_mode": "classic", "kind": "crosshatch"}},
            {"id": "lattice", "type": "tone_patterns", "params": {"tone_mode": "lattices", "kind_1": "dots", "lattice_kind_2": "hexagon"}}
        ],
        "edges": []
    });
    let migrated = migrate::migrate(&graph);
    assert_eq!(
        migrated["nodes"][0]["params"],
        json!({"lattice_kind_2": "dots", "lattice_spacing_2": 3.0, "lattice_cover_2": 40})
    );
    assert_eq!(
        migrated["nodes"][1]["params"],
        json!({"lattice_default": "crosshatch"})
    );
    assert_eq!(
        migrated["nodes"][2]["params"],
        json!({"lattice_kind_2": "hexagon"})
    );
    assert_eq!(migrate::migrate(&migrated), migrated);
}

#[test]
fn cut_sheet_exports_nominal_or_compensated_paths() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut graph = json!({
        "nodes": [
            {"id": "s", "type": "source", "params": {"image_id": id, "resolution": 120}},
            {"id": "t", "type": "threshold", "params": {}},
            {"id": "tr", "type": "trace", "params": {}},
            {"id": "cut", "type": "cut_sheet", "params": {"width_mm": 100.0, "margin_mm": 8.0, "tool_mm": 2.0}}
        ],
        "edges": [
            {"from": ["s", "image"], "to": ["t", "image"]},
            {"from": ["t", "mask"], "to": ["tr", "mask"]},
            {"from": ["tr", "shapes"], "to": ["cut", "shapes"]}
        ]
    });
    for compensated in [true, false] {
        if !compensated {
            graph["nodes"][3]["params"]["compensate"] = json!(false);
        }
        let result = e.run(&graph, None, &|| 0.0);
        assert_eq!(result["nodes"]["cut"]["state"], "done", "{result}");
        let key = result["nodes"]["cut"]["key"].as_str().unwrap();
        let Some(Value::Cuts(cuts)) = e.value(key, "cuts") else {
            panic!("missing cut sheet");
        };
        assert_eq!(cuts.info()["compensated"], compensated);
        let piece = &cuts.pieces[0];
        assert!((piece.w - if compensated { 102.0 } else { 100.0 }).abs() < 0.01);
        assert!(piece.bridges > 0);
        let dxf = String::from_utf8(cuts.file(&format!("{}.dxf", piece.name)).unwrap()).unwrap();
        assert!(dxf.contains("CUT_1_INNER"));
        assert!(dxf.contains("CUT_2_OUTER"));
        assert!(dxf.contains("POLYLINE"));
    }
}

fn graph(image_id: &str, thickness: f64) -> Json {
    json!({
        "nodes": [
            {"id": "s", "type": "source", "params": {"image_id": image_id, "resolution": 120}},
            {"id": "t", "type": "threshold", "params": {}},
            {"id": "st", "type": "stencil", "params": {"thickness_mm": thickness}},
            {"id": "ex", "type": "export", "params": {}},
        ],
        "edges": [
            {"from": ["s", "image"], "to": ["t", "image"]},
            {"from": ["t", "mask"], "to": ["st", "mask"]},
            {"from": ["st", "solid"], "to": ["ex", "solid"]},
        ]
    })
}

#[test]
fn svg_pictures_run_through_the_graph() {
    let svg = br#"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><rect width="40" height="40" fill="white"/><circle cx="20" cy="20" r="12" fill="none" stroke="black" stroke-width="5"/></svg>"#.to_vec();
    let mut e = Engine::new();
    let added = e.add_image(svg).unwrap();
    assert_eq!(added["width"], 40);
    let g = graph(added["id"].as_str().unwrap(), 2.0);
    let g = with_bridges(g, &["st"]);
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["st-bridges"]["state"], "done", "{r}");
    let key = r["nodes"]["st-bridges"]["key"]
        .as_str()
        .unwrap()
        .to_string();
    let Some(Value::Solid(s)) = e.value(&key, "solid") else {
        panic!()
    };
    assert_eq!(s.stats["islands_remaining"], 0);
}

#[test]
fn stencil_node_applies_first_layer_width_and_taper() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut g = graph(&id, 2.0);
    g["nodes"][2]["params"]["min_first_layer_width_mm"] = json!(2.0);
    g["nodes"][2]["params"]["first_layer_taper_mm"] = json!(0.4);
    let result = e.run(&g, None, &|| 0.0);
    assert_eq!(result["nodes"]["st"]["state"], "done", "{result}");
    let key = result["nodes"]["st"]["key"].as_str().unwrap();
    let Some(Value::Solid(s)) = e.value(key, "solid") else {
        panic!()
    };
    assert_eq!(s.stats["min_first_layer_width_mm"], json!(2.0));
    assert_eq!(s.stats["first_layer_taper_mm"], json!(0.4));
    assert_eq!(s.stats["watertight"], json!(true));
}

#[test]
fn vector_polygon_path_builds_island_free_plate_and_detail_adds_triangles() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let run = |e: &mut Engine, detail: f64, raised_bridges: bool| {
        let g = json!({
            "nodes": [
                {"id": "s", "type": "source", "params": {"image_id": id, "resolution": 120}},
                {"id": "t", "type": "threshold", "params": {}},
                {"id": "tr", "type": "trace", "params": {}},
                {"id": "v", "type": "vector_stencil", "params": {"detail": detail, "raised_bridges": raised_bridges}},
            ],
            "edges": [
                {"from": ["s", "image"], "to": ["t", "image"]},
                {"from": ["t", "mask"], "to": ["tr", "mask"]},
                {"from": ["tr", "shapes"], "to": ["v", "shapes"]},
            ]
        });
        let r = e.run(&g, None, &|| 0.0);
        assert_eq!(r["nodes"]["v"]["state"], "done", "{r}");
        let key = r["nodes"]["v-bridges"]["key"].as_str().unwrap().to_string();
        let Some(Value::Solid(s)) = e.value(&key, "solid") else {
            panic!()
        };
        let tris = s.stats["triangles"].as_u64().unwrap();
        assert_eq!(s.stats["islands_remaining"], 0);
        assert_eq!(s.stats["watertight"], true);
        assert!(
            s.stats["islands_found"].as_u64().unwrap() > 0,
            "{:?}",
            s.stats
        );
        (tris, s.stats["first_layer_islands"].as_u64().unwrap())
    };
    let (lo, _) = run(&mut e, 1.0, false);
    let (hi, _) = run(&mut e, 4.0, false);
    assert!(hi > lo, "{lo} -> {hi}");
    let (raised, _) = run(&mut e, 3.0, true);
    assert!(raised > 0);
}

#[test]
fn tiles_a_real_stencil_into_watertight_parts_and_zip() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut g = graph(&id, 6.0);
    g["nodes"][3]["params"] = json!({"max_x": 60.0, "max_y": 60.0});
    g["nodes"][2]["params"]["width_mm"] = json!(100.0);
    let t0 = std::time::Instant::now();
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["ex"]["state"], "done", "{r}");
    eprintln!("tiling took {:?}", t0.elapsed());
    let key = r["nodes"]["ex"]["key"].as_str().unwrap().to_string();
    let Some(Value::Parts(p)) = e.value(&key, "parts") else {
        panic!()
    };
    assert!(
        p.files.len() >= 5,
        "{:?}",
        p.files.iter().map(|f| &f.0).collect::<Vec<_>>()
    );
    assert!(p.meta["tiling"]["connectors"].as_u64().unwrap() > 0);
    let (mime, z) = Value::Parts(p.clone()).encode().unwrap();
    assert_eq!(mime, "application/zip");
    assert_eq!(&z[..4], &[0x50, 0x4b, 3, 4]);
}

#[test]
fn mounting_pads_threads_and_hardware_nodes_run() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut g = graph(&id, 8.0);
    g["nodes"][2]["params"] = json!({"thickness_mm": 8.0, "margin_mm": 12.0, "width_mm": 120.0});
    g["nodes"][3]["params"] = json!({"max_x": 70.0, "max_y": 0.0, "pad_count": 2, "pad_thread": "M6", "mount_screw": "M4", "mount_offset": 16.0});
    g["nodes"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id": "hw", "type": "hardware", "params": {"screw": "M8"}}));
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["ex"]["state"], "done", "{r}");
    assert_eq!(r["nodes"]["hw"]["state"], "done", "{r}");
    let key = r["nodes"]["ex"]["key"].as_str().unwrap().to_string();
    let Some(Value::Parts(p)) = e.value(&key, "parts") else {
        panic!()
    };
    let names: Vec<_> = p.files.iter().map(|f| f.0.clone()).collect();
    assert!(names.iter().any(|n| n.starts_with("joiner_")), "{names:?}");
    assert_eq!(p.meta["pads"]["pads"], 2);
}

#[test]
fn hardware_node_makes_joiner_plates_to_the_size_asked() {
    let mut e = Engine::new();
    let g = json!({"nodes": [{"id": "hw", "type": "hardware", "params": {
        "screw": "M5", "plate_distance": 40.0, "plate_height": 6.0, "plate_padding": 4.0,
        "plate_clearance": 0.4, "extend": 30.0, "fit_test": false}}], "edges": []});
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["hw"]["state"], "done", "{r}");
    let key = r["nodes"]["hw"]["key"].as_str().unwrap().to_string();
    let Some(Value::Parts(p)) = e.value(&key, "parts") else {
        panic!("{r}")
    };
    let get = |n: &str| {
        let f = p
            .files
            .iter()
            .find(|f| f.0 == n)
            .unwrap_or_else(|| panic!("{n}"));
        crate::mesh::Mesh::from_stl(&f.1).unwrap()
    };
    let two = get("joiner_plate_M5_40mm.stl");
    let four = get("joiner_plate_4holes_M5_40x30mm.stl");
    // 40 mm between centres, a 2.5 mm screw radius and 4 mm of padding each side, 6 mm high
    let (lo, hi) = two.bounds();
    assert!(
        (hi[0] - lo[0] - (40.0 + 2.0 * (2.5 + 4.0))).abs() < 0.01,
        "{lo:?} {hi:?}"
    );
    assert!((hi[1] - lo[1] - 2.0 * (2.5 + 4.0)).abs() < 0.01);
    assert!((hi[2] - lo[2] - 6.0).abs() < 1e-6);
    let (l4, h4) = four.bounds();
    assert!((h4[1] - l4[1] - (30.0 + 13.0)).abs() < 0.01);
    for m in [&two, &four] {
        assert!(m.is_watertight());
    }
    let g = json!({"nodes": [{"id": "hw", "type": "hardware", "params": {
        "screw": "M5", "plate_threaded": true, "fit_test": false}}], "edges": []});
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["hw"]["state"], "done", "{r}");
    let key = r["nodes"]["hw"]["key"].as_str().unwrap().to_string();
    let Some(Value::Parts(p)) = e.value(&key, "parts") else {
        panic!("{r}")
    };
    let f = p
        .files
        .iter()
        .find(|f| f.0.starts_with("joiner_plate_M5_"))
        .unwrap();
    let threaded = crate::mesh::Mesh::from_stl(&f.1).unwrap();
    assert!(threaded.is_watertight());
    assert!(f.1.len() > two.to_stl().len() * 2, "threads add facets");
}

#[test]
fn runs_caches_and_reruns_only_what_changed() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let now = || 0.0;
    let r = e.run(&with_bridges(graph(&id, 2.0), &["st"]), None, &now);
    assert_eq!(r["status"], "done");
    assert_eq!(r["nodes"]["st"]["state"], "done");
    assert_eq!(r["nodes"]["st"]["cached"], false);
    let key = r["nodes"]["st-bridges"]["key"].as_str().unwrap();
    let Some(Value::Solid(s)) = e.value(key, "solid") else {
        panic!("no solid")
    };
    assert_eq!(s.stats["islands_remaining"], 0);
    assert_eq!(s.stats["watertight"], true);

    let again = e.run(&with_bridges(graph(&id, 2.0), &["st"]), None, &now);
    assert_eq!(again["nodes"]["st"]["cached"], true);
    let changed = e.run(&with_bridges(graph(&id, 3.0), &["st"]), None, &now);
    assert_eq!(changed["nodes"]["t"]["cached"], true);
    assert_eq!(changed["nodes"]["st"]["cached"], false);
}

#[test]
fn targets_limit_evaluation_and_errors_stay_local() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let r = e.run(&graph(&id, 2.0), Some(&["t".to_string()]), &|| 0.0);
    assert_eq!(r["nodes"]["t"]["state"], "done");
    assert_eq!(r["nodes"]["st"]["state"], "pending");

    let missing = e.run(&graph("nope", 2.0), None, &|| 0.0);
    assert_eq!(missing["nodes"]["s"]["state"], "error");
    assert_eq!(
        missing["nodes"]["st"]["error"],
        "an earlier node failed: fix that one first"
    );
}

#[test]
fn rejects_bad_connections_and_cycles() {
    let mut e = Engine::new();
    let bad = json!({"nodes": [{"id": "a", "type": "threshold"}, {"id": "b", "type": "threshold"}],
        "edges": [{"from": ["a", "mask"], "to": ["b", "image"]}]});
    assert_eq!(e.run(&bad, None, &|| 0.0)["status"], "error");
    let cyc = json!({"nodes": [{"id": "a", "type": "export"}, {"id": "b", "type": "export"}],
        "edges": [{"from": ["a", "solid"], "to": ["b", "solid"]}, {"from": ["b", "solid"], "to": ["a", "solid"]}]});
    assert!(e.run(&cyc, None, &|| 0.0)["error"]
        .as_str()
        .unwrap()
        .contains("cycle"));
}

#[test]
fn unreadable_and_oversized_pictures_are_refused() {
    let mut e = Engine::new();
    assert!(e.add_image(b"not a picture".to_vec()).is_err());
    let huge = br#"<svg xmlns="http://www.w3.org/2000/svg" width="20000" height="20000"/>"#;
    assert!(e
        .add_image(huge.to_vec())
        .unwrap_err()
        .contains("megapixels"));
}

#[test]
fn picture_ids_are_stable_across_platforms() {
    // pinned so a 32-bit wasm build and a 64-bit native build agree
    let id = Engine::new()
        .add_image(b"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"4\" height=\"4\"/>".to_vec())
        .unwrap();
    assert_eq!(id["id"], "2dfafcadf659590b");
}

#[test]
fn morphology_node_runs_each_operation_and_reports_bad_input() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let run = |e: &mut Engine, params: Json| {
        let g = json!({
            "nodes": [
                {"id": "s", "type": "source", "params": {"image_id": id, "resolution": 120}},
                {"id": "t", "type": "threshold", "params": {}},
                {"id": "m", "type": "morphology", "params": params},
            ],
            "edges": [
                {"from": ["s", "image"], "to": ["t", "image"]},
                {"from": ["t", "mask"], "to": ["m", "mask"]},
            ]
        });
        let r = e.run(&g, None, &|| 0.0);
        let state = r["nodes"]["m"]["state"].clone();
        let count = r["nodes"]["m"]["key"]
            .as_str()
            .and_then(|k| match e.value(k, "mask") {
                Some(Value::Mask(m)) => Some(m.paint.iter().filter(|&&v| v).count()),
                _ => None,
            });
        (state, count)
    };
    let (_, base) = run(
        &mut e,
        json!({"op": "dilate", "radius": 1, "kernel": "square", "iterations": 1}),
    );
    let base = base.unwrap();
    let (s, eroded) = run(&mut e, json!({"op": "erode", "radius": 2}));
    assert_eq!(s, "done");
    let (_, dilated) = run(&mut e, json!({"op": "dilate", "radius": 2}));
    assert!(eroded.unwrap() < base && base < dilated.unwrap());
    for op in [
        "open",
        "close",
        "gradient",
        "white_hat",
        "black_hat",
        "thin",
        "skeleton",
    ] {
        let (s, c) = run(&mut e, json!({"op": op, "radius": 2}));
        assert_eq!(s, "done", "{op}");
        assert!(c.is_some(), "{op}");
    }
    let (s, ends) = run(&mut e, json!({"op": "hit_or_miss", "pattern": "isolated"}));
    assert_eq!(s, "done");
    assert_eq!(ends, Some(0));
    let (s, _) = run(
        &mut e,
        json!({"op": "hit_or_miss", "pattern": "custom", "custom": "11"}),
    );
    assert_eq!(s, "error");
}

#[test]
fn smooth_node_scales_the_mask_and_feeds_the_stencil() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let g = json!({
        "nodes": [
            {"id": "s", "type": "source", "params": {"image_id": id, "resolution": 120}},
            {"id": "t", "type": "threshold", "params": {}},
            {"id": "m", "type": "smooth", "params": {"radius": 1.5, "supersample": 2}},
            {"id": "st", "type": "stencil", "params": {"width_mm": 100}},
        ],
        "edges": [
            {"from": ["s", "image"], "to": ["t", "image"]},
            {"from": ["t", "mask"], "to": ["m", "mask"]},
            {"from": ["m", "mask"], "to": ["st", "mask"]},
        ]
    });
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["m"]["state"], "done");
    assert_eq!(r["nodes"]["st"]["state"], "done", "{r}");
    let size = |n: &str| {
        let k = r["nodes"][n]["key"].as_str().unwrap();
        match e.value(k, "mask") {
            Some(Value::Mask(m)) => (m.w, m.h),
            _ => panic!(),
        }
    };
    let (a, b) = (size("t"), size("m"));
    assert_eq!((a.0 * 2, a.1 * 2), b);
}

#[test]
fn transform_node_crops_and_rotates_before_tracing() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let g = json!({
        "nodes": [
            {"id": "s", "type": "source", "params": {"image_id": id, "resolution": 120}},
            {"id": "x", "type": "transform", "params": {"crop_left": 10, "crop_right": 10, "turn": "90"}},
            {"id": "t", "type": "threshold", "params": {}},
            {"id": "st", "type": "stencil", "params": {"width_mm": 100}},
        ],
        "edges": [
            {"from": ["s", "image"], "to": ["x", "image"]},
            {"from": ["x", "image"], "to": ["t", "image"]},
            {"from": ["t", "mask"], "to": ["st", "mask"]},
        ]
    });
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["x"]["state"], "done", "{r}");
    assert_eq!(r["nodes"]["st"]["state"], "done", "{r}");
    let dims = |n: &str| match e.value(r["nodes"][n]["key"].as_str().unwrap(), "image") {
        Some(Value::Image(i)) => (i.w, i.h),
        _ => panic!(),
    };
    let (a, b) = (dims("s"), dims("x"));
    assert_eq!(b.1, a.0 - 2 * (a.0 as f64 * 0.1).round() as usize);
    assert_eq!(b.0, a.1);
}

#[test]
fn text_node_makes_a_mask_that_becomes_an_island_free_stencil() {
    let mut e = Engine::new();
    let g = json!({
        "nodes": [
            {"id": "t", "type": "text", "params": {"text": "BOA\nO", "size": 120}},
            {"id": "st", "type": "stencil", "params": {"width_mm": 100}},
        ],
        "edges": [{"from": ["t", "mask"], "to": ["st", "mask"]}]
    });
    let g = with_bridges(g, &["st"]);
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["t"]["state"], "done", "{r}");
    assert_eq!(r["nodes"]["st-bridges"]["state"], "done", "{r}");
    let k = r["nodes"]["st-bridges"]["key"].as_str().unwrap();
    let info = e.value(k, "solid").unwrap().info();
    assert_eq!(info["stats"]["islands_remaining"], 0, "{info}");
    assert!(info["stats"]["islands_found"].as_u64().unwrap() >= 3);
}

fn remesh_run(stencil: Json, reducer: Json) -> (Vec<u8>, Vec<u8>, Json) {
    let mut e = Engine::new();
    let g = json!({
        "nodes": [
            {"id": "t", "type": "text", "params": {"text": "BOA", "size": 200}},
            {"id": "st", "type": "stencil", "params": stencil},
            {"id": "cx", "type": "remesh", "params": reducer},
        ],
        "edges": [
            {"from": ["t", "mask"], "to": ["st", "mask"]},
            {"from": ["st", "solid"], "to": ["cx", "solid"]}
        ]
    });
    let g = with_bridges(g, &["st"]);
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["cx"]["state"], "done", "{r}");
    let bytes = |id: &str| {
        let k = r["nodes"][id]["key"].as_str().unwrap();
        e.value(k, "solid").unwrap().encode().unwrap().1
    };
    let k = r["nodes"]["cx"]["key"].as_str().unwrap();
    let info = e.value(k, "solid").unwrap().info();
    (
        bytes("st-bridges"),
        bytes("cx"),
        info["stats"]["remesh"].clone(),
    )
}

fn assert_same_plate(before: &[u8], after: &[u8], volume_tol: f64, shift: f64) {
    use crate::mesh::Mesh;
    let (a, b) = (
        Mesh::from_stl(before).unwrap(),
        Mesh::from_stl(after).unwrap(),
    );
    assert!(b.is_watertight());
    assert_eq!(
        crate::tile_bridge::components(&a).0,
        crate::tile_bridge::components(&b).0
    );
    let (la, ha) = a.bounds();
    let (lb, hb) = b.bounds();
    for k in 0..3 {
        assert!(
            (la[k] - lb[k]).abs() < shift + 1e-3 && (ha[k] - hb[k]).abs() < shift + 1e-3,
            "bounds {k}"
        );
    }
    assert!(b.volume() > 0.0);
    let change = (b.volume() - a.volume()) / a.volume();
    assert!(change.abs() < volume_tol, "volume changed by {change}");
}

#[test]
fn remesh_cuts_vertices_and_keeps_the_plate() {
    let (before, after, c) = remesh_run(
        json!({"width_mm": 100, "thickness_mm": 2}),
        json!({"tolerance_mm": 0.15}),
    );
    assert_same_plate(&before, &after, 0.03, 0.15);
    let (vb, va) = (
        c["vertices_before"].as_u64().unwrap(),
        c["vertices_after"].as_u64().unwrap(),
    );
    assert!(va <= vb, "{c}");
    assert!(after.len() < before.len());
    assert_eq!(c["overhang_violation_mm2"].as_f64().unwrap(), 0.0, "{c}");
    assert!(
        c["max_deviation_mm"].as_f64().unwrap() <= 0.15 + 1e-6,
        "{c}"
    );
}

#[test]
fn remesh_rounds_towards_material() {
    use crate::mesh::Mesh;
    let args = |keep: bool| {
        (
            json!({"width_mm": 100, "thickness_mm": 2}),
            json!({"tolerance_mm": 0.15, "keep_material": keep}),
        )
    };
    let (s, r) = args(true);
    let (before, keep, _) = remesh_run(s, r);
    let (s, r) = args(false);
    let (_, neutral, _) = remesh_run(s, r);
    let v = |b: &[u8]| Mesh::from_stl(b).unwrap().volume();
    assert!(
        v(&keep) >= v(&before) * 0.995,
        "{} {}",
        v(&keep),
        v(&before)
    );
    assert!(v(&keep) >= v(&neutral) - 1e-6);
}

#[test]
fn remesh_on_raised_bridges_is_valid_or_leaves_the_solid_alone() {
    let st = json!({"width_mm": 100, "thickness_mm": 2, "layer_height_mm": 0.2});
    for params in [
        json!({"tolerance_mm": 0.15}),
        json!({"tolerance_mm": 0.15, "layer_from": 2, "layer_to": 4}),
    ] {
        let (before, after, c) = remesh_run(st.clone(), params.clone());
        assert_same_plate(&before, &after, 0.05, 0.15);
        assert_eq!(c["overhang_violation_mm2"].as_f64().unwrap(), 0.0, "{c}");
        if c["skipped"].is_null() {
            assert!(
                c["vertices_after"].as_u64() < c["vertices_before"].as_u64(),
                "{c}"
            );
        } else {
            assert_eq!(before, after, "{c}");
        }
    }
}

#[test]
fn remesh_interval_is_recorded_and_the_overhang_limit_holds() {
    let st = json!({"width_mm": 100, "thickness_mm": 2});
    let (before, after, c) = remesh_run(
        st.clone(),
        json!({"tolerance_mm": 0.15, "layer_from": 3, "layer_to": 9, "max_overhang_deg": 30}),
    );
    assert_same_plate(&before, &after, 0.05, 0.15);
    assert_eq!((c["from"].as_u64(), c["to"].as_u64()), (Some(3), Some(9)));
    assert_eq!(c["overhang_violation_mm2"].as_f64().unwrap(), 0.0, "{c}");
    let (_, _, free) = remesh_run(st, json!({"tolerance_mm": 0.15, "max_overhang_deg": 90}));
    assert_eq!(
        free["overhang_violation_mm2"].as_f64().unwrap(),
        0.0,
        "{free}"
    );
}

#[test]
fn remesh_rejects_an_empty_interval() {
    let mut e = Engine::new();
    let g = json!({
        "nodes": [
            {"id": "t", "type": "text", "params": {"text": "O"}},
            {"id": "st", "type": "stencil", "params": {"thickness_mm": 2}},
            {"id": "cx", "type": "remesh", "params": {"layer_from": 500}},
        ],
        "edges": [
            {"from": ["t", "mask"], "to": ["st", "mask"]},
            {"from": ["st", "solid"], "to": ["cx", "solid"]}
        ]
    });
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["cx"]["state"], "error", "{r}");
}

#[test]
fn shape_cleanup_nodes_feed_a_vector_stencil() {
    let mut e = Engine::new();
    let g = json!({
        "nodes": [
            {"id": "t", "type": "text", "params": {"text": "AK"}},
            {"id": "tr", "type": "trace", "params": {}},
            {"id": "rc", "type": "round_corners", "params": {"radius": 2, "max_angle": 120}},
            {"id": "ri", "type": "remove_islands", "params": {"max_area": 400}},
            {"id": "vs", "type": "vector_stencil", "params": {"width_mm": 80, "thickness_mm": 2}},
        ],
        "edges": [
            {"from": ["t", "mask"], "to": ["tr", "mask"]},
            {"from": ["tr", "shapes"], "to": ["rc", "shapes"]},
            {"from": ["rc", "shapes"], "to": ["ri", "shapes"]},
            {"from": ["ri", "shapes"], "to": ["vs", "shapes"]}
        ]
    });
    let r = e.run(&g, None, &|| 0.0);
    for n in ["rc", "ri", "vs"] {
        assert_eq!(r["nodes"][n]["state"], "done", "{n}: {r}");
    }
    let info = |n: &str, o: &str| {
        e.value(r["nodes"][n]["key"].as_str().unwrap(), o)
            .unwrap()
            .info()
    };
    assert!(info("rc", "rounded")["loops"].as_u64().unwrap() > 0);
    assert!(info("ri", "removed")["kind"] == "shapes");
}

#[test]
fn outlines_export_as_dxf_with_one_closed_polyline_per_loop() {
    let mut e = Engine::new();
    let g = json!({
        "nodes": [
            {"id": "t", "type": "text", "params": {"text": "AO"}},
            {"id": "tr", "type": "trace", "params": {}},
        ],
        "edges": [{"from": ["t", "mask"], "to": ["tr", "mask"]}]
    });
    let r = e.run(&g, None, &|| 0.0);
    let v = e
        .value(r["nodes"]["tr"]["key"].as_str().unwrap(), "shapes")
        .unwrap();
    let loops = v.info()["loops"].as_u64().unwrap() as usize;
    let dxf = String::from_utf8(v.dxf().unwrap()).unwrap();
    assert!(loops >= 3, "A, its hole and O with its hole");
    assert_eq!(dxf.matches("\nPOLYLINE\n").count(), loops);
    assert_eq!(dxf.matches("\nSEQEND\n").count(), loops);
    assert!(dxf.starts_with("0\nSECTION") && dxf.ends_with("0\nEOF\n"));
    let mask = e
        .value(r["nodes"]["t"]["key"].as_str().unwrap(), "mask")
        .unwrap();
    assert!(mask.dxf().is_none());
}

fn svg_cut_area(svg: &str) -> f64 {
    // the CUT path is made of M/L/Z runs; add up the shoelace areas of its loops (even-odd: outer minus holes would
    // need nesting, so the sum of absolute areas is only compared between runs with the same loop structure)
    let d = svg
        .split("id=\"CUT\" d=\"")
        .nth(1)
        .unwrap()
        .split('"')
        .next()
        .unwrap();
    d.split('Z')
        .filter(|l| !l.is_empty())
        .map(|l| {
            let pts: Vec<(f64, f64)> = l
                .split(|c| c == 'M' || c == 'L')
                .filter(|s| !s.is_empty())
                .map(|s| {
                    let mut v = s.split_whitespace().map(|x| x.parse::<f64>().unwrap());
                    (v.next().unwrap(), v.next().unwrap())
                })
                .collect();
            (0..pts.len())
                .map(|i| {
                    let (a, b) = (pts[i], pts[(i + 1) % pts.len()]);
                    a.0 * b.1 - b.0 * a.1
                })
                .sum::<f64>()
                .abs()
                / 2.0
        })
        .sum()
}

#[test]
fn a_plan_from_outlines_is_a_drawing_with_a_svg_and_dxf_for_every_tile() {
    let mut e = Engine::new();
    let g = json!({
        "nodes": [
            {"id": "t", "type": "text", "params": {"text": "AO"}},
            {"id": "tr", "type": "trace", "params": {}},
            {"id": "pl", "type": "tile_layout", "params": {"width_mm": 120, "max_x": 70, "max_y": 70}},
        ],
        "edges": [
            {"from": ["t", "mask"], "to": ["tr", "mask"]},
            {"from": ["tr", "shapes"], "to": ["pl", "shapes"]}
        ]
    });
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["pl"]["state"], "done", "{r}");
    let v = e
        .value(r["nodes"]["pl"]["key"].as_str().unwrap(), "tiles")
        .unwrap();
    assert_eq!(v.encode().unwrap().0, "image/svg+xml");
    assert_eq!(v.encode_png().unwrap().0, "image/png");
    let info = v.info();
    assert_eq!(info["vector"], true);
    let tiles = info["tile_list"].as_array().unwrap();
    assert!(tiles.len() >= 2, "{info}");
    let files = info["tile_files"].as_array().unwrap();
    assert_eq!(files.len(), tiles.len() * 2);
    let mut total = 0.0;
    for t in tiles {
        let name = t["name"].as_str().unwrap();
        let svg = String::from_utf8(v.part(&format!("{name}.svg")).unwrap()).unwrap();
        assert!(svg.contains(&format!("width=\"{:.2}mm\"", t["w"].as_f64().unwrap())));
        total += svg_cut_area(&svg);
        let dxf = String::from_utf8(v.part(&format!("{name}.dxf")).unwrap()).unwrap();
        assert!(dxf.contains("\nCUT\n") && dxf.contains("\nTILE\n") && dxf.ends_with("0\nEOF\n"));
    }
    assert!(total > 100.0, "the tiles carry the artwork: {total}");
    assert!(v.part("nope.svg").is_none());
}

#[test]
fn a_plan_from_a_mask_still_has_a_picture_and_drawings() {
    let mut e = Engine::new();
    let g = json!({
        "nodes": [
            {"id": "t", "type": "text", "params": {"text": "AO"}},
            {"id": "pl", "type": "tile_layout", "params": {"width_mm": 120, "max_x": 70, "max_y": 70}},
        ],
        "edges": [{"from": ["t", "mask"], "to": ["pl", "mask"]}]
    });
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["pl"]["state"], "done", "{r}");
    let v = e
        .value(r["nodes"]["pl"]["key"].as_str().unwrap(), "tiles")
        .unwrap();
    assert_eq!(v.encode().unwrap().0, "image/png");
    assert_eq!(v.info()["vector"], false);
    let first = v.info()["tile_list"][0]["name"]
        .as_str()
        .unwrap()
        .to_string();
    let svg = String::from_utf8(v.part(&format!("{first}.svg")).unwrap()).unwrap();
    assert!(svg.contains("id=\"CUT\""));
}

fn colour_set_graph(id: &str, margin: f64, second_margin: f64, params: Json) -> Json {
    json!({
        "nodes": [
            {"id": "s", "type": "source", "params": {"image_id": id, "resolution": 120}},
            {"id": "t", "type": "threshold", "params": {}},
            {"id": "a", "type": "stencil", "params": {"margin_mm": margin, "width_mm": 100.0, "thickness_mm": 2.0}},
            {"id": "b", "type": "stencil", "params": {"margin_mm": second_margin, "thickness_mm": 2.0, "flip": true, "width_mm": if second_margin == margin { 100.0 } else { 120.0 }}},
            {"id": "cs", "type": "colour_set", "params": params},
        ],
        "edges": [
            {"from": ["s", "image"], "to": ["t", "image"]},
            {"from": ["t", "mask"], "to": ["a", "mask"]},
            {"from": ["t", "mask"], "to": ["b", "mask"]},
            {"from": ["a", "solid"], "to": ["cs", "colour_1"]},
            {"from": ["b", "solid"], "to": ["cs", "colour_2"]},
        ]
    })
}

#[test]
fn colour_set_drills_matching_holes_and_adds_pins() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let r = e.run(
        &colour_set_graph(&id, 10.0, 10.0, json!({"holes": 4})),
        None,
        &|| 0.0,
    );
    assert_eq!(r["nodes"]["cs"]["state"], "done", "{r}");
    let key = r["nodes"]["cs"]["key"].as_str().unwrap().to_string();
    let Some(Value::Parts(parts)) = e.value(&key, "parts") else {
        panic!()
    };
    let parts = parts.clone();
    let names: Vec<&str> = parts.files.iter().map(|f| f.0.as_str()).collect();
    assert_eq!(names.len(), 3, "{names:?}");
    assert!(
        names[0] == "colour_1.stl" && names[1] == "colour_2.stl" && names[2].starts_with("pins_4x")
    );
    let plain = e.run(
        &colour_set_graph(&id, 10.0, 10.0, json!({"holes": 0})),
        None,
        &|| 0.0,
    );
    let pkey = plain["nodes"]["cs"]["key"].as_str().unwrap().to_string();
    let Some(Value::Parts(base)) = e.value(&pkey, "parts") else {
        panic!()
    };
    let vol = |b: &[u8]| crate::mesh::Mesh::from_stl(b).unwrap().volume();
    // four 4 mm holes through a 2.2 mm plate remove about 4 * pi * 2^2 * 2.2 mm3, even on the flipped plate
    let removed = 4.0 * std::f64::consts::PI * 4.0 * 2.2;
    for k in 0..2 {
        let cut = vol(&base.files[k].1) - vol(&parts.files[k].1);
        assert!(
            (cut - removed).abs() < removed * 0.15,
            "plate {k}: {cut} vs {removed}"
        );
    }
}

#[test]
fn colour_set_rejects_mismatched_plates_and_small_margins() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let r = e.run(
        &colour_set_graph(&id, 10.0, 12.0, json!({"holes": 3})),
        None,
        &|| 0.0,
    );
    assert_eq!(r["nodes"]["cs"]["state"], "error", "{r}");
    assert!(
        r["nodes"]["cs"]["error"]
            .as_str()
            .unwrap()
            .contains("same plate width"),
        "{r}"
    );
    let r = e.run(
        &colour_set_graph(&id, 4.0, 4.0, json!({"holes": 3, "hole_d": 6.0})),
        None,
        &|| 0.0,
    );
    assert!(
        r["nodes"]["cs"]["error"]
            .as_str()
            .unwrap()
            .contains("does not fit"),
        "{r}"
    );
}

#[test]
fn tiles_node_cuts_a_stencil_and_describes_the_plate() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut g = graph(&id, 6.0);
    g["nodes"][3] = json!({"id": "ex", "type": "tiles", "params": {"max_x": 60.0, "max_y": 60.0}});
    let g = with_bridges(g, &["ex"]);
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["ex-bridges"]["state"], "done", "{r}");
    let key = r["nodes"]["ex-bridges"]["key"]
        .as_str()
        .unwrap()
        .to_string();
    let Some(Value::Parts(p)) = e.value(&key, "parts") else {
        panic!()
    };
    let plate = &p.meta["plate"];
    assert!(plate["w"].as_f64().unwrap() > 60.0);
    let parts = plate["parts"].as_array().unwrap();
    assert!(parts.len() >= 2 && parts.iter().all(|x| x["role"] == "tile"));
    assert!(!plate["seams"].as_array().unwrap().is_empty());
    for (name, bytes) in &p.files {
        let m = crate::mesh::Mesh::from_stl(bytes).unwrap();
        assert!(m.is_watertight(), "{name}");
        if name.starts_with("stencil_") {
            assert_eq!(crate::tile_bridge::components(&m).0, 1, "{name}");
        }
    }
}

#[test]
fn slide_hinge_graph_split_and_tile_plan_build_actual_joint_parts() {
    let image = image::GrayImage::from_fn(40, 40, |x, y| {
        image::Luma([if (17..23).contains(&x) && (15..25).contains(&y) {
            0
        } else {
            255
        }])
    });
    let mut bytes = std::io::Cursor::new(Vec::new());
    image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    let mut e = Engine::new();
    let id = e.add_image(bytes.into_inner()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    for plan in [false, true] {
        for vector in [false, true] {
            for axis in ["x", "y"] {
                let mut nodes = vec![
                    json!({"id": "s", "type": "source", "params": {"image_id": id, "resolution": 40}}),
                    json!({"id": "t", "type": "threshold", "params": {}}),
                    json!({"id": "st", "type": if vector { "vector_stencil" } else { "stencil" },
                        "params": {"width_mm": 120, "margin_mm": 10, "thickness_mm": 3, "extra_top_layers": 0}}),
                ];
                let mut edges = vec![json!({"from": ["s", "image"], "to": ["t", "image"]})];
                let source = if vector {
                    nodes.push(json!({"id": "tr", "type": "trace", "params": {}}));
                    edges.push(json!({"from": ["t", "mask"], "to": ["tr", "mask"]}));
                    ["tr", "shapes"]
                } else {
                    ["t", "mask"]
                };
                nodes.push(json!({"id": "split", "type": if plan { "tile_layout" } else { "tiles" },
                    "params": {"connector": "hinge (slide-in)", "hinge_axis": axis, "hinge_clearance": 0.25,
                        "hinge_paint_out": true, "seam_gap": 0, "seam_angle_deg": 0,
                        "width_mm": 120, "margin_mm": 10,
                        "max_x": if axis == "x" { 70 } else { 2000 }, "max_y": if axis == "y" { 70 } else { 2000 }}}));
                if plan {
                    edges.push(json!({"from": source, "to": ["split", source[1]]}));
                    edges.push(json!({"from": ["split", "tiles"], "to": ["st", "tiles"]}));
                } else {
                    edges.push(json!({"from": source, "to": ["st", source[1]]}));
                    edges.push(json!({"from": ["st", "solid"], "to": ["split", "solid"]}));
                }
                let g = json!({"nodes": nodes, "edges": edges});
                let result = e.run(&g, None, &|| 0.0);
                let output = if plan { "st" } else { "split" };
                assert_eq!(
                    result["nodes"][output]["state"], "done",
                    "plan={plan} vector={vector} axis={axis}: {result}"
                );
                let Some(Value::Parts(parts)) =
                    e.value(result["nodes"][output]["key"].as_str().unwrap(), "parts")
                else {
                    panic!()
                };
                assert_eq!(parts.meta["hinge"]["captive"], false);
                assert_eq!(parts.meta["hinge"]["axially_locked"], false);
                assert_eq!(parts.meta["plate"]["parts"].as_array().unwrap().len(), 2);
                assert_eq!(parts.files.len(), 2, "parallel joints need no loose rods");
                assert!(parts.meta["tiling"]["assembly_warning"]
                    .as_str()
                    .unwrap()
                    .contains("axially sliding"));
                let mut assembled = Vec::new();
                for record in parts.meta["plate"]["parts"].as_array().unwrap() {
                    let file = record["file"].as_str().unwrap();
                    let stl = &parts.files.iter().find(|(name, _)| name == file).unwrap().1;
                    let mut mesh = crate::mesh::Mesh::from_stl(stl).unwrap();
                    assert!(mesh.is_watertight(), "{file}");
                    assert_eq!(crate::tile_bridge::components(&mesh).0, 1, "{file}");
                    assert!(
                        mesh.bounds().1[2] > 3.0,
                        "actual barrels must survive tile clipping"
                    );
                    mesh.translate([
                        record["origin"][0].as_f64().unwrap(),
                        record["origin"][1].as_f64().unwrap(),
                        0.0,
                    ]);
                    assembled.push(mesh);
                }
                assert!(
                    assembled[0]
                        .intersect(&assembled[1])
                        .unwrap()
                        .volume()
                        .abs()
                        < 1e-4
                );
            }
        }
    }
}

#[test]
fn slide_hinge_graph_rejects_gap_and_bevel_without_rod_fallback() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    for params in [
        json!({"connector": "hinge (slide-in)", "max_x": 70, "seam_gap": 0.2}),
        json!({"connector": "hinge (slide-in)", "max_x": 70, "seam_gap": 0, "seam_angle_deg": 15}),
    ] {
        let mut g = graph(&id, 6.0);
        g["nodes"][3] = json!({"id": "ex", "type": "tiles", "params": params});
        let result = e.run(&g, None, &|| 0.0);
        assert_eq!(result["nodes"]["ex"]["state"], "error", "{result}");
        assert!(result["nodes"]["ex"]["error"]
            .as_str()
            .unwrap()
            .contains("zero seam"));
    }
}

#[test]
fn pad_thread_none_adds_no_pads_but_keeps_the_mounting_holes() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut g = graph(&id, 6.0);
    g["nodes"][2]["params"] = json!({"thickness_mm": 6.0, "margin_mm": 12.0, "width_mm": 140.0});
    g["nodes"][3] = json!({"id": "ex", "type": "tiles", "params": {"max_x": 80.0, "max_y": 80.0}});
    g["nodes"].as_array_mut().unwrap().push(json!({"id": "pd", "type": "pads", "params": {"pad_thread": "none", "long_edge": 100.0, "hole_spacing": 60.0}}));
    g["edges"]
        .as_array_mut()
        .unwrap()
        .push(json!({"from": ["ex", "parts"], "to": ["pd", "parts"]}));
    let g = with_bridges(g, &["st", "ex"]);
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["pd"]["state"], "done", "{r}");
    let key = r["nodes"]["pd"]["key"].as_str().unwrap().to_string();
    let Some(Value::Parts(p)) = e.value(&key, "parts") else {
        panic!()
    };
    assert_eq!(p.meta["pads"]["pads"], 0);
    assert!(p.meta["plate"]["pads"].as_array().unwrap().is_empty());
    assert!(p.meta["pads"]["holes"].as_u64().unwrap() > 0);
}

#[test]
fn pads_stay_clear_of_a_bevelled_seam_face() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut g = graph(&id, 6.0);
    g["nodes"][2]["params"] = json!({"thickness_mm": 6.0, "margin_mm": 12.0, "width_mm": 140.0});
    g["nodes"][3] = json!({"id": "ex", "type": "tiles", "params": {"max_x": 80.0, "max_y": 80.0, "seam_angle_deg": 40.0}});
    g["nodes"].as_array_mut().unwrap().push(
        json!({"id": "pd", "type": "pads", "params": {"long_edge": 100.0, "hole_spacing": 60.0}}),
    );
    g["edges"]
        .as_array_mut()
        .unwrap()
        .push(json!({"from": ["ex", "parts"], "to": ["pd", "parts"]}));
    let g = with_bridges(g, &["st", "ex"]);
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["pd"]["state"], "done", "{r}");
    let key = r["nodes"]["pd"]["key"].as_str().unwrap().to_string();
    let Some(Value::Parts(p)) = e.value(&key, "parts") else {
        panic!()
    };
    let plate = &p.meta["plate"];
    let reach = 40f64.to_radians().tan() * 6.0 / 2.0;
    for (list, r) in [("pads", "r"), ("holes", "r")] {
        for pt in plate[list].as_array().unwrap() {
            let (x, y, rad) = (
                pt["x"].as_f64().unwrap(),
                pt["y"].as_f64().unwrap(),
                pt[r].as_f64().unwrap(),
            );
            for s in plate["seams"].as_array().unwrap() {
                let (across, along) = if s[0] == 0.0 { (x, y) } else { (y, x) };
                if along > s[2].as_f64().unwrap() - rad && along < s[3].as_f64().unwrap() + rad {
                    assert!(
                        (across - s[1].as_f64().unwrap()).abs() >= rad + reach - 1e-6,
                        "{list} at ({x}, {y}) is within the bevel's reach of a seam"
                    );
                }
            }
        }
    }
}

/// A grid of small painted rings: the material inside each is an island, and some sit beside the seams.
fn dotted_png() -> Vec<u8> {
    let img = image::GrayImage::from_fn(160, 160, |x, y| {
        let (cx, cy) = (((x + 3) % 16) as f64 - 8.0, ((y + 3) % 16) as f64 - 8.0);
        let d = cx.hypot(cy);
        image::Luma([if (4.0..6.5).contains(&d) { 0 } else { 255 }])
    });
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

/// Bevelled tiles with Bridges only before the split, only after it, or both: every tile must stay inside its leaning
/// seam faces, and where bridging comes after the split each tile must be a single piece.
#[test]
fn bridges_stay_inside_the_bevelled_seam_faces_before_after_and_around_the_split() {
    let (angle, gap, thick) = (30.0f64, 0.2, 6.0);
    let (lean, inset) = (
        angle.to_radians().tan(),
        gap / 2.0 / angle.to_radians().cos(),
    );
    for (before, after) in [(true, false), (true, true), (false, true)] {
        let mut e = Engine::new();
        let id = e.add_image(dotted_png()).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let mut g = graph(&id, thick);
        g["nodes"][2]["params"] =
            json!({"thickness_mm": thick, "margin_mm": 6.0, "width_mm": 140.0});
        g["nodes"][3] = json!({"id": "ex", "type": "tiles", "params": {
            "max_x": 80.0, "max_y": 80.0, "seam_angle_deg": angle, "seam_gap": gap}});
        let mut bridged = Vec::new();
        if before {
            bridged.push("st");
        }
        if after {
            bridged.push("ex");
        }
        let g = with_bridges(g, &bridged);
        let last = if after { "ex-bridges" } else { "ex" };
        let r = e.run(&g, None, &|| 0.0);
        let tag = format!("before={before} after={after}");
        assert_eq!(r["nodes"][last]["state"], "done", "{tag}: {r}");
        let key = r["nodes"][last]["key"].as_str().unwrap().to_string();
        let Some(Value::Parts(p)) = e.value(&key, "parts") else {
            panic!()
        };
        if !before {
            assert!(
                p.meta["bridged_fragments"]["islands_found"]
                    .as_u64()
                    .unwrap()
                    > 20,
                "{tag}"
            );
        }
        let plate = &p.meta["plate"];
        let seams = plate["seams"].as_array().unwrap();
        assert!(!seams.is_empty());
        let mut checked = 0;
        for part in plate["parts"].as_array().unwrap() {
            let name = part["file"].as_str().unwrap();
            let m = crate::mesh::Mesh::from_stl(&p.files.iter().find(|f| f.0 == name).unwrap().1)
                .unwrap();
            assert!(m.is_watertight(), "{tag}: {name}");
            if after {
                assert_eq!(crate::tile_bridge::components(&m).0, 1, "{tag}: {name}");
            }
            let o = [
                part["origin"][0].as_f64().unwrap(),
                part["origin"][1].as_f64().unwrap(),
            ];
            let size = [
                part["size"][0].as_f64().unwrap(),
                part["size"][1].as_f64().unwrap(),
            ];
            for s in seams {
                let (axis, pos) = (s[0].as_f64().unwrap() as usize, s[1].as_f64().unwrap());
                let (at, len) = (o[axis], size[axis]);
                // +1 when the tile lies on the high side of the seam, -1 when on the low side
                let side = if (pos - at).abs() < 1e-3 {
                    1.0
                } else if (pos - (at + len)).abs() < 1e-3 {
                    -1.0
                } else {
                    continue;
                };
                let (a, b) = (s[2].as_f64().unwrap(), s[3].as_f64().unwrap());
                for v in &m.v {
                    let along = v[1 - axis] + o[1 - axis];
                    if along < a + 0.5 || along > b - 0.5 {
                        continue;
                    }
                    let plane = if side > 0.0 { 0.0 } else { len }
                        + side * inset
                        + lean * (v[2] - thick / 2.0);
                    assert!(
                        (v[axis] - plane) * side >= -2e-3,
                        "{tag}: {name} pokes {:.3} mm through the bevel at z {:.2}",
                        (plane - v[axis]) * side,
                        v[2]
                    );
                    checked += 1;
                }
            }
        }
        assert!(checked > 100, "{tag}: only {checked} vertices checked");
    }
}

#[test]
fn pads_node_fits_pads_and_holes_clear_of_seams() {
    for flip in [false, true] {
        let mut e = Engine::new();
        let id = e.add_image(test_png()).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let mut g = graph(&id, 6.0);
        g["nodes"][2]["params"] =
            json!({"thickness_mm": 6.0, "margin_mm": 12.0, "flip": flip, "width_mm": 140.0});
        g["nodes"][3] =
            json!({"id": "ex", "type": "tiles", "params": {"max_x": 80.0, "max_y": 80.0}});
        g["nodes"].as_array_mut().unwrap().push(json!({"id": "pd", "type": "pads", "params": {"long_edge": 100.0, "hole_spacing": 60.0}}));
        g["edges"]
            .as_array_mut()
            .unwrap()
            .push(json!({"from": ["ex", "parts"], "to": ["pd", "parts"]}));
        let mut g = with_bridges(g, &["st", "ex"]);
        let r = e.run(&g, None, &|| 0.0);
        assert_eq!(r["nodes"]["pd"]["state"], "done", "{r}");
        let key = r["nodes"]["pd"]["key"].as_str().unwrap().to_string();
        let Some(Value::Parts(p)) = e.value(&key, "parts") else {
            panic!()
        };
        let p = p.clone();
        let plate = &p.meta["plate"];
        let pads = plate["pads"].as_array().unwrap();
        assert!(pads.len() > 4, "corners plus edge pads: {}", pads.len());
        assert!(!plate["holes"].as_array().unwrap().is_empty());
        let joins = plate["joins"].as_array().unwrap();
        assert!(!joins.is_empty(), "{}", p.meta["pads"]);
        assert!(plate["mounting"]["offset"].as_f64().unwrap() >= 12.0);
        assert!(
            p.meta["pads"]["warnings"].as_array().unwrap().is_empty(),
            "{}",
            p.meta["pads"]
        );
        g["nodes"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id": "hw", "type": "hardware", "params": {"screw": "M4"}}));
        g["edges"]
            .as_array_mut()
            .unwrap()
            .push(json!({"from": ["pd", "parts"], "to": ["hw", "parts"]}));
        let r2 = e.run(&g, None, &|| 0.0);
        assert_eq!(r2["nodes"]["hw"]["state"], "done", "{r2}");
        let hk = r2["nodes"]["hw"]["key"].as_str().unwrap().to_string();
        let Some(Value::Parts(hp)) = e.value(&hk, "parts") else {
            panic!()
        };
        assert!(hp.files.iter().any(|f| f.0.starts_with("joiner_")));
        assert!(hp.files.iter().any(|f| f.0.starts_with("extender_")));
        for pad in pads {
            let x = pad["x"].as_f64().unwrap();
            for s in plate["seams"].as_array().unwrap() {
                if s[0] == 0.0 {
                    assert!((x - s[1].as_f64().unwrap()).abs() > pad["r"].as_f64().unwrap());
                }
            }
        }
        for (name, bytes) in &p.files {
            let m = crate::mesh::Mesh::from_stl(bytes).unwrap();
            assert!(m.is_watertight(), "{name}");
            if name.starts_with("stencil_") {
                assert_eq!(crate::tile_bridge::components(&m).0, 1, "{name}");
            }
        }
    }
}

/// The picture through Tile plan, the per-tile stencil, Pads and Screws.
fn pre_tiled_chain(vector: bool, flip: bool) -> (Engine, Json) {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (shape_node, shape_port, stencil) = if vector {
        ("tr", "shapes", "vector_stencil")
    } else {
        ("t", "mask", "stencil")
    };
    let mut nodes = vec![
        json!({"id": "s", "type": "source", "params": {"image_id": id, "resolution": 120}}),
        json!({"id": "t", "type": "threshold", "params": {}}),
        json!({"id": "tl", "type": "tile_layout", "params": {"width_mm": 140.0, "margin_mm": 12.0, "max_x": 80.0, "max_y": 80.0}}),
        json!({"id": "st", "type": stencil, "params": {"thickness_mm": 6.0, "flip": flip}}),
        json!({"id": "pd", "type": "pads", "params": {"long_edge": 100.0, "hole_spacing": 60.0}}),
        json!({"id": "hw", "type": "hardware", "params": {"screw": "M4"}}),
    ];
    let mut edges = vec![
        json!({"from": ["s", "image"], "to": ["t", "image"]}),
        json!({"from": [shape_node, shape_port], "to": ["tl", shape_port]}),
        json!({"from": ["tl", "tiles"], "to": ["st", "tiles"]}),
        json!({"from": ["st", "parts"], "to": ["pd", "parts"]}),
        json!({"from": ["pd", "parts"], "to": ["hw", "parts"]}),
    ];
    if vector {
        nodes.push(json!({"id": "tr", "type": "trace", "params": {}}));
        edges.push(json!({"from": ["t", "mask"], "to": ["tr", "mask"]}));
    }
    let g = json!({"nodes": nodes, "edges": edges});
    let g = with_bridges(g, &["st"]);
    let r = e.run(&g, None, &|| 0.0);
    (e, r)
}

#[test]
fn tiling_before_bridging_gives_island_free_tiles_that_pads_and_screws_accept() {
    for vector in [false, true] {
        for flip in [false, true] {
            let (e, r) = pre_tiled_chain(vector, flip);
            for n in ["tl", "st", "st-bridges", "pd", "hw"] {
                assert_eq!(r["nodes"][n]["state"], "done", "{vector} {flip} {n}: {r}");
            }
            let key = r["nodes"]["st-bridges"]["key"]
                .as_str()
                .unwrap()
                .to_string();
            let Some(Value::Parts(p)) = e.value(&key, "parts") else {
                panic!()
            };
            assert_eq!(p.meta["tiling"]["pre_tiled"], true);
            assert_eq!(p.meta["tiling"]["tiles"], 4);
            assert!(!p.meta["plate"]["connectors"].as_array().unwrap().is_empty());
            assert_eq!(p.meta["plate"]["flip"], flip);
            for (name, bytes) in &p.files {
                let m = crate::mesh::Mesh::from_stl(bytes).unwrap();
                assert!(m.is_watertight(), "{name}");
                if name.starts_with("stencil_") {
                    assert_eq!(crate::tile_bridge::components(&m).0, 1, "{name}");
                }
            }
            let pk = r["nodes"]["pd"]["key"].as_str().unwrap().to_string();
            let Some(Value::Parts(pp)) = e.value(&pk, "parts") else {
                panic!()
            };
            assert!(!pp.meta["plate"]["pads"].as_array().unwrap().is_empty());
            assert!(
                pp.meta["pads"]["warnings"].as_array().unwrap().is_empty(),
                "{}",
                pp.meta["pads"]
            );
        }
    }
}

#[test]
fn a_layout_made_from_the_wrong_source_is_refused_by_the_stencil() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let g = json!({
        "nodes": [
            {"id": "s", "type": "source", "params": {"image_id": id, "resolution": 120}},
            {"id": "t", "type": "threshold", "params": {}},
            {"id": "tl", "type": "tile_layout", "params": {}},
            {"id": "v", "type": "vector_stencil", "params": {}},
            {"id": "st", "type": "stencil", "params": {}},
        ],
        "edges": [
            {"from": ["s", "image"], "to": ["t", "image"]},
            {"from": ["t", "mask"], "to": ["tl", "mask"]},
            {"from": ["tl", "tiles"], "to": ["v", "tiles"]},
            {"from": ["tl", "tiles"], "to": ["st", "tiles"]},
        ]
    });
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["v"]["state"], "error", "{r}");
    assert_eq!(r["nodes"]["st"]["state"], "done", "{r}");
    let g2 = json!({"nodes": [{"id": "tl", "type": "tile_layout", "params": {}}], "edges": []});
    assert_eq!(e.run(&g2, None, &|| 0.0)["nodes"]["tl"]["state"], "error");
}

fn ring_run(
    flip: bool,
    margin: f64,
    wall: bool,
    screw: &str,
    rings: u32,
) -> (serde_json::Value, Option<std::rc::Rc<Parts>>) {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut g = graph(&id, 6.0);
    g["nodes"][2]["params"] =
        json!({"thickness_mm": 6.0, "margin_mm": margin, "flip": flip, "width_mm": 140.0});
    g["nodes"][3] = json!({"id": "ex", "type": "tiles", "params": {"max_x": 80.0, "max_y": 80.0}});
    g["nodes"].as_array_mut().unwrap().push(json!({"id": "pd", "type": "pads", "params": {"pad_thread": "none", "mount_screw": screw, "hole_spacing": 40.0}}));
    g["nodes"].as_array_mut().unwrap().push(json!({"id": "rg", "type": "ring", "params": {"width": 30.0, "slab_length": 90.0, "rings": rings, "wall_holes": wall, "hole_spacing": 50.0}}));
    g["edges"]
        .as_array_mut()
        .unwrap()
        .push(json!({"from": ["ex", "parts"], "to": ["pd", "parts"]}));
    g["edges"]
        .as_array_mut()
        .unwrap()
        .push(json!({"from": ["pd", "parts"], "to": ["rg", "parts"]}));
    let g = with_bridges(g, &["st", "ex"]);
    let r = e.run(&g, None, &|| 0.0);
    let key = r["nodes"]["rg"]["key"].as_str().unwrap_or("").to_string();
    let parts = match e.value(&key, "parts") {
        Some(Value::Parts(p)) => Some(p),
        _ => None,
    };
    (r, parts.cloned())
}

#[test]
fn margin_expansion_surrounds_the_plate_with_watertight_slabs() {
    for (flip, wall) in [(false, false), (true, true)] {
        let (r, p) = ring_run(flip, 12.0, wall, "M4", 1);
        let p = p.unwrap_or_else(|| panic!("{r}"));
        let ring = &p.meta["ring"];
        assert!(ring["slabs"].as_u64().unwrap() >= 8, "{ring}");
        assert_eq!(ring["wall_holes"].as_u64().unwrap() > 0, wall);
        let slabs: Vec<_> = p
            .files
            .iter()
            .filter(|f| f.0.starts_with("ring_1_"))
            .collect();
        assert_eq!(slabs.len() as u64, ring["slabs"].as_u64().unwrap());
        for (n, b) in slabs {
            let m = crate::mesh::Mesh::from_stl(b).unwrap();
            assert!(m.is_watertight(), "{n}");
            assert_eq!(crate::tile_bridge::components(&m).0, 1, "{n}");
        }
        assert!(p.files.iter().any(|f| f.0 == "ring_joiner_M4.stl"));
        assert!(p.files.iter().any(|f| f.0 == "ring_joiner_square_M4.stl"));
    }
}

#[test]
fn margin_expansion_gives_a_bolt_and_nut_that_fit_the_joint() {
    let (r, p) = ring_run(false, 12.0, false, "M4", 1);
    let p = p.unwrap_or_else(|| panic!("{r}"));
    let h = &p.meta["ring"]["hardware"];
    // 4 mm joiner + 6 mm plate + 3.2 mm nut, rounded up
    assert_eq!(h["length_mm"].as_f64(), Some(14.0), "{h}");
    assert_eq!(
        h["bolts_needed"],
        2 * p.meta["ring"]["joiner_plates"].as_u64().unwrap()
    );
    let get = |n: &str| {
        let f = p
            .files
            .iter()
            .find(|f| f.0 == n)
            .unwrap_or_else(|| panic!("{n}"));
        crate::mesh::Mesh::from_stl(&f.1).unwrap()
    };
    let (bolt, nut) = (get("ring_bolt_M4x14.stl"), get("ring_nut_M4.stl"));
    assert!(bolt.is_watertight() && nut.is_watertight());
    // the bolt is head + 14 mm tall and the nut is 0.8 d tall
    let (_, hi) = bolt.bounds();
    assert!((hi[2] - (2.8 + 14.0)).abs() < 0.05, "{hi:?}");
    let (_, hn) = nut.bounds();
    assert!((hn[2] - 3.2).abs() < 0.05, "{hn:?}");
}

#[test]
fn margin_expansion_gap_shrinks_the_slabs_and_keeps_the_holes() {
    let size = |g: f64| {
        let mut e = Engine::new();
        let id = e.add_image(test_png()).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let mut gr = graph(&id, 6.0);
        gr["nodes"][2]["params"] =
            json!({"thickness_mm": 6.0, "margin_mm": 12.0, "flip": false, "width_mm": 140.0});
        gr["nodes"][3] =
            json!({"id": "ex", "type": "tiles", "params": {"max_x": 80.0, "max_y": 80.0}});
        gr["nodes"].as_array_mut().unwrap().push(json!({"id": "pd", "type": "pads", "params": {"pad_thread": "none", "mount_screw": "M4", "hole_spacing": 40.0}}));
        gr["nodes"].as_array_mut().unwrap().push(json!({"id": "rg", "type": "ring", "params": {"width": 30.0, "slab_length": 90.0, "gap": g, "number_parts": false}}));
        gr["edges"]
            .as_array_mut()
            .unwrap()
            .push(json!({"from": ["ex", "parts"], "to": ["pd", "parts"]}));
        gr["edges"]
            .as_array_mut()
            .unwrap()
            .push(json!({"from": ["pd", "parts"], "to": ["rg", "parts"]}));
        let gr = with_bridges(gr, &["st", "ex"]);
        let r = e.run(&gr, None, &|| 0.0);
        let key = r["nodes"]["rg"]["key"].as_str().unwrap().to_string();
        let Some(Value::Parts(p)) = e.value(&key, "parts") else {
            panic!("{r}")
        };
        let f = p
            .files
            .iter()
            .find(|f| f.0 == "ring_1_bottom_1.stl")
            .unwrap();
        let m = crate::mesh::Mesh::from_stl(&f.1).unwrap();
        assert!(m.is_watertight());
        let (lo, hi) = m.bounds();
        (hi[0] - lo[0], hi[1] - lo[1])
    };
    let (w0, h0) = size(0.0);
    let (w1, h1) = size(1.0);
    // half a millimetre off each end, and across the width a whole one towards the plate and half off the outer side
    assert!((w0 - w1 - 1.0).abs() < 0.01, "{w0} {w1}");
    assert!((h0 - h1 - 1.5).abs() < 0.01, "{h0} {h1}");
}

#[test]
fn pads_node_makes_a_joiner_centred_on_the_seam_holes() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut g = graph(&id, 6.0);
    g["nodes"][2]["params"] = json!({"thickness_mm": 6.0, "margin_mm": 12.0, "width_mm": 140.0});
    g["nodes"][3] = json!({"id": "ex", "type": "tiles", "params": {"max_x": 80.0, "max_y": 80.0}});
    g["nodes"].as_array_mut().unwrap().push(json!({"id": "pd", "type": "pads", "params": {"pad_thread": "none", "mount_screw": "M5", "pad_height": 5.0, "extend": 30.0, "hole_spacing": 60.0}}));
    g["edges"]
        .as_array_mut()
        .unwrap()
        .push(json!({"from": ["ex", "parts"], "to": ["pd", "parts"]}));
    let g = with_bridges(g, &["st", "ex"]);
    let r = e.run(&g, None, &|| 0.0);
    let key = r["nodes"]["pd"]["key"].as_str().unwrap().to_string();
    let Some(Value::Parts(p)) = e.value(&key, "parts") else {
        panic!("{r}")
    };
    let joins = p.meta["plate"]["joins"].as_array().unwrap();
    assert!(!joins.is_empty());
    // the two holes of a join are 2 x offset apart; the joiner's holes are the same distance apart, on its centre
    let j = &joins[0];
    let dist = |a: &serde_json::Value, b: &serde_json::Value| {
        (a[0].as_f64().unwrap() - b[0].as_f64().unwrap())
            .hypot(a[1].as_f64().unwrap() - b[1].as_f64().unwrap())
    };
    let span = dist(&j["a"], &j["b"]);
    assert!((span - 2.0 * p.meta["plate"]["mounting"]["offset"].as_f64().unwrap()).abs() < 1e-6);
    let get = |n: &str| {
        let f = p
            .files
            .iter()
            .find(|f| f.0 == n)
            .unwrap_or_else(|| panic!("{n}"));
        crate::mesh::Mesh::from_stl(&f.1).unwrap()
    };
    let (joiner, ext) = (get("joiner_M5.stl"), get("extender_M5.stl"));
    for m in [&joiner, &ext] {
        assert!(m.is_watertight());
        let (lo, hi) = m.bounds();
        assert!(
            (hi[2] - lo[2] - 5.0).abs() < 1e-3,
            "as thick as the pads are high"
        );
        // the plate is symmetric about the seam: a hole every `offset` from the centre line
        assert!((lo[0] + hi[0]).abs() < 1e-3, "{lo:?} {hi:?}");
        assert!(
            (hi[0] - lo[0] - (span + 2.0 * (2.5 + crate::hardware::JOIN_WALL_MM))).abs() < 1e-3
        );
    }
    assert!((ext.bounds().1[1] - joiner.bounds().1[1] - 30.0).abs() < 1e-3);
}

#[test]
fn margin_expansion_refuses_a_plate_without_margin_or_holes() {
    let (r, p) = ring_run(false, 0.0, false, "M4", 1);
    assert!(p.is_none() && r["nodes"]["rg"]["state"] != "done", "{r}");
    let (r, p) = ring_run(false, 12.0, false, "none", 1);
    assert!(
        p.is_none()
            && r["nodes"]["rg"]["error"]
                .as_str()
                .unwrap_or("")
                .contains("mounting hole"),
        "{r}"
    );
}

#[test]
fn margin_expansion_can_wrap_the_plate_in_several_rings() {
    let (r, p) = ring_run(false, 12.0, true, "M4", 2);
    let p = p.unwrap_or_else(|| panic!("{r}"));
    let ring = &p.meta["ring"];
    assert_eq!(ring["rings"], 2);
    let n = |pre: &str| p.files.iter().filter(|f| f.0.starts_with(pre)).count();
    assert!(n("ring_1_") >= 8 && n("ring_2_") >= 8, "{ring}");
    assert!(ring["wall_holes"].as_u64().unwrap() > 0);
    for (n, b) in p
        .files
        .iter()
        .filter(|f| f.0.starts_with("ring_1_") || f.0.starts_with("ring_2_"))
    {
        let m = crate::mesh::Mesh::from_stl(b).unwrap();
        assert!(m.is_watertight(), "{n}");
        assert_eq!(crate::tile_bridge::components(&m).0, 1, "{n}");
    }
}

#[test]
fn number_pockets_are_as_deep_as_asked() {
    // the deepest point of the cut is the pocket floor: compare the slab's face heights with and without numbers
    let floor = |depth: f64| -> Vec<f32> {
        let mut e = Engine::new();
        let id = e.add_image(test_png()).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let mut g = graph(&id, 6.0);
        g["nodes"][2]["params"] =
            json!({"thickness_mm": 6.0, "margin_mm": 12.0, "width_mm": 140.0});
        g["nodes"][3] =
            json!({"id": "ex", "type": "tiles", "params": {"max_x": 80.0, "max_y": 80.0}});
        g["nodes"].as_array_mut().unwrap().push(json!({"id": "pd", "type": "pads", "params": {"pad_thread": "none", "mount_screw": "M4", "hole_spacing": 40.0}}));
        g["nodes"].as_array_mut().unwrap().push(json!({"id": "rg", "type": "ring", "params": {"width": 30.0, "slab_length": 90.0, "pocket_depth": depth}}));
        g["edges"]
            .as_array_mut()
            .unwrap()
            .push(json!({"from": ["ex", "parts"], "to": ["pd", "parts"]}));
        g["edges"]
            .as_array_mut()
            .unwrap()
            .push(json!({"from": ["pd", "parts"], "to": ["rg", "parts"]}));
        let g = with_bridges(g, &["st", "ex"]);
        let r = e.run(&g, None, &|| 0.0);
        let key = r["nodes"]["rg"]["key"].as_str().unwrap_or("").to_string();
        let Some(Value::Parts(p)) = e.value(&key, "parts") else {
            panic!("{r}")
        };
        let f = p
            .files
            .iter()
            .find(|f| f.0 == "ring_1_corner_bl.stl")
            .unwrap();
        let m = crate::mesh::Mesh::from_stl(&f.1).unwrap();
        let mut zs: Vec<f32> = m.v.iter().map(|v| v[2] as f32).collect();
        zs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        zs.dedup_by(|a, b| (*a - *b).abs() < 1e-4);
        zs
    };
    let thick = *floor(0.4).last().unwrap();
    for d in [0.4, 1.0] {
        let zs = floor(d);
        assert!(
            zs.iter().any(|z| (thick - z - d as f32).abs() < 0.02),
            "{d}: {zs:?}"
        );
    }
}

#[test]
fn a_stencil_alone_succeeds_and_reports_its_islands() {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut g = graph(&id, 2.0);
    // the ring cuts out a disc that floats free unless a Bridges node joins it
    g["nodes"][1]["params"] = json!({});
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["st"]["state"], "done", "{r}");
    let key = r["nodes"]["st"]["key"].as_str().unwrap().to_string();
    let Some(Value::Solid(s)) = e.value(&key, "solid") else {
        panic!()
    };
    assert!(
        s.stats["islands_remaining"].as_u64().unwrap() > 0,
        "{:?}",
        s.stats
    );
    assert_eq!(s.stats["watertight"], true);
    let rep = e.report(&g, &r);
    assert!(rep.to_string().contains("remain"), "{rep}");
}

/// Runs a graph and returns the engine with the report.
fn run_collage(g: &Json) -> (Engine, Json) {
    let mut e = Engine::new();
    let id = e.add_image(test_png()).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut g = g.clone();
    for n in g["nodes"].as_array_mut().unwrap() {
        if n["type"] == "source" {
            n["params"] = json!({"image_id": id, "resolution": 120});
        }
    }
    let r = e.run(&g, None, &|| 0.0);
    (e, r)
}

fn collage_image(e: &Engine, r: &Json, node: &str) -> (usize, usize, Vec<u8>) {
    assert_eq!(r["nodes"][node]["state"], "done", "{r}");
    let key = r["nodes"][node]["key"].as_str().unwrap();
    let Some(Value::Image(i)) = e.value(key, "image") else {
        panic!("no image")
    };
    (i.w, i.h, i.rgb.clone())
}

fn source(id: &str) -> Json {
    json!({"id": id, "type": "source", "params": {}})
}

fn edge(a: &str, ao: &str, b: &str, bi: &str) -> Json {
    json!({"from": [a, ao], "to": [b, bi]})
}

/// The columns of the canvas that hold dark pixels.
fn dark_columns(w: usize, h: usize, rgb: &[u8]) -> Vec<usize> {
    (0..w)
        .filter(|&x| (0..h).any(|y| rgb[(y * w + x) * 3] < 128))
        .collect()
}

#[test]
fn collage_places_layers_at_the_corner_unless_moved_or_scaled() {
    let g = json!({
        "nodes": [source("a"), source("b"), {"id": "p", "type": "place", "params": {"move_x": 150, "move_y": 10, "width_px": 60}},
                  {"id": "c", "type": "canvas", "params": {}}],
        "edges": [edge("a", "image", "c", "layer_1"), edge("b", "image", "p", "item"), edge("p", "layer", "c", "layer_2")]
    });
    let (e, r) = run_collage(&g);
    let (w, h, rgb) = collage_image(&e, &r, "c");
    // the first layer is 120 px at the corner; the second is 60 px wide at x = 150, 10 down
    assert_eq!((w, h), (210, 120), "{r}");
    let cols = dark_columns(w, h, &rgb);
    assert!(cols.iter().any(|&x| x < 120) && cols.iter().any(|&x| x >= 150));
    assert!(
        !cols.iter().any(|&x| (120..150).contains(&x)),
        "the gap stays empty"
    );
    assert!(cols.iter().all(|&x| x < 210));
}

#[test]
fn collage_rows_columns_gaps_and_chained_places() {
    let row = json!({
        "nodes": [source("a"), source("b"), source("d"),
                  {"id": "c", "type": "canvas", "params": {"arrange": "row", "layer_gap": 10, "canvas_margin": 5}}],
        "edges": [edge("a", "image", "c", "layer_1"), edge("b", "image", "c", "layer_2"), edge("d", "image", "c", "layer_3")]
    });
    let (e, r) = run_collage(&row);
    let (w, h, _) = collage_image(&e, &r, "c");
    assert_eq!((w, h), (3 * 120 + 2 * 10 + 10, 120 + 10), "{r}");

    let col = json!({
        "nodes": [source("a"), source("b"), {"id": "c", "type": "canvas", "params": {"arrange": "column", "layer_gap": 4}}],
        "edges": [edge("a", "image", "c", "layer_1"), edge("b", "image", "c", "layer_2")]
    });
    let (e, r) = run_collage(&col);
    let (w, h, _) = collage_image(&e, &r, "c");
    assert_eq!((w, h), (120, 244), "{r}");

    // moves add up and scales multiply along a chain of Place nodes
    let chain = json!({
        "nodes": [source("a"), source("b"),
                  {"id": "p1", "type": "place", "params": {"move_x": 30, "scale_w_pct": 50, "scale_h_pct": 50}},
                  {"id": "p2", "type": "place", "params": {"move_x": 30, "scale_w_pct": 50, "scale_h_pct": 50}},
                  {"id": "c", "type": "canvas", "params": {}}],
        "edges": [edge("a", "image", "c", "layer_1"), edge("b", "image", "p1", "item"),
                  edge("p1", "layer", "p2", "item"), edge("p2", "layer", "c", "layer_2")]
    });
    let (e, r) = run_collage(&chain);
    let (w, h, _) = collage_image(&e, &r, "c");
    assert_eq!(
        (w, h),
        (120, 120),
        "a 30 px layer at x = 60 fits inside the first one: {r}"
    );
}

#[test]
fn collage_overlap_rules_and_a_fixed_canvas() {
    let text = |id: &str| json!({"id": id, "type": "text", "params": {"text": "I", "size": 60, "padding": 4}});
    let mk = |overlap: &str| {
        json!({
            "nodes": [source("a"), text("t"), {"id": "c", "type": "canvas", "params": {"overlap": overlap, "canvas_size": "fixed", "canvas_width": 200, "canvas_height": 150}}],
            "edges": [edge("a", "image", "c", "layer_1"), edge("t", "mask", "c", "layer_2")]
        })
    };
    let (e, r) = run_collage(&mk("darker wins"));
    let (w, h, under) = collage_image(&e, &r, "c");
    assert_eq!((w, h), (200, 150));
    let (e2, r2) = run_collage(&mk("later on top"));
    let (_, _, over) = collage_image(&e2, &r2, "c");
    let dark = |v: &[u8]| v.chunks(3).filter(|p| p[0] < 128).count();
    // darker wins keeps the ring under the letter; later on top blanks its box
    assert!(
        dark(&under) > dark(&over),
        "{} vs {}",
        dark(&under),
        dark(&over)
    );
}

#[test]
fn collage_offers_only_the_outputs_it_can_make_without_guessing() {
    let avail = |r: &Json, out: &str| {
        r["nodes"]["c"]["outputs"][out]["available"]
            .as_bool()
            .unwrap()
    };
    let text = |id: &str| json!({"id": id, "type": "text", "params": {"text": "A", "size": 60}});
    let masks = json!({
        "nodes": [text("t1"), text("t2"), {"id": "c", "type": "canvas", "params": {"arrange": "row"}}],
        "edges": [edge("t1", "mask", "c", "layer_1"), edge("t2", "mask", "c", "layer_2")]
    });
    let (_, r) = run_collage(&masks);
    assert!(
        avail(&r, "image") && avail(&r, "mask") && !avail(&r, "shapes"),
        "{r}"
    );

    let mixed = json!({
        "nodes": [source("a"), text("t"), {"id": "c", "type": "canvas", "params": {"arrange": "row"}}],
        "edges": [edge("a", "image", "c", "layer_1"), edge("t", "mask", "c", "layer_2")]
    });
    let (_, r) = run_collage(&mixed);
    assert!(
        avail(&r, "image") && !avail(&r, "mask") && !avail(&r, "shapes"),
        "{r}"
    );

    let outlines = |arrange: &str| {
        json!({
            "nodes": [source("a"), {"id": "th", "type": "threshold", "params": {}}, {"id": "tr", "type": "trace", "params": {}},
                      {"id": "c", "type": "canvas", "params": {"arrange": arrange, "layer_gap": 5}}],
            "edges": [edge("a", "image", "th", "image"), edge("th", "mask", "tr", "mask"),
                      edge("tr", "shapes", "c", "layer_1"), edge("tr", "shapes", "c", "layer_2")]
        })
    };
    let (e, r) = run_collage(&outlines("row"));
    assert!(avail(&r, "shapes") && avail(&r, "mask"), "{r}");
    let key = r["nodes"]["c"]["key"].as_str().unwrap();
    let Some(Value::Shapes(s)) = e.value(key, "shapes") else {
        panic!()
    };
    let single = r["nodes"]["tr"]["key"].as_str().unwrap();
    let Some(Value::Shapes(one)) = e.value(single, "shapes") else {
        panic!()
    };
    assert_eq!(s.loops.len(), 2 * one.loops.len());
    assert_eq!(s.w, 2 * one.w + 5);
    // two copies on top of each other would cancel by the even-odd rule, so no outlines are offered
    let (_, r) = run_collage(&outlines("manual"));
    assert!(!avail(&r, "shapes") && avail(&r, "mask"), "{r}");
}

#[test]
fn collage_refuses_a_canvas_too_big_and_needs_a_layer() {
    let big = json!({
        "nodes": [source("a"), source("b"), {"id": "p", "type": "place", "params": {"move_x": 15000, "move_y": 15000}}, {"id": "c", "type": "canvas", "params": {}}],
        "edges": [edge("a", "image", "c", "layer_1"), edge("b", "image", "p", "item"), edge("p", "layer", "c", "layer_2")]
    });
    let (_, r) = run_collage(&big);
    assert_eq!(r["nodes"]["c"]["state"], "error", "{r}");
    assert!(r["nodes"]["c"]["error"]
        .as_str()
        .unwrap()
        .contains("scale the layers down"));
    let none = json!({"nodes": [{"id": "c", "type": "canvas", "params": {}}], "edges": []});
    let (_, r) = run_collage(&none);
    assert_eq!(r["nodes"]["c"]["state"], "error");
}

#[test]
fn place_scales_width_and_height_separately() {
    let g = json!({
        "nodes": [source("a"), {"id": "p", "type": "place", "params": {"scale_w_pct": 50, "height_px": 60}},
                  {"id": "c", "type": "canvas", "params": {}}],
        "edges": [edge("a", "image", "p", "item"), edge("p", "layer", "c", "layer_1")]
    });
    let (e, r) = run_collage(&g);
    let (w, h, _) = collage_image(&e, &r, "c");
    assert_eq!((w, h), (60, 60), "{r}");
}

#[test]
fn repeat_tiles_a_grid_and_caps_copies() {
    let mk = |params: Json| {
        json!({
            "nodes": [source("a"), {"id": "r", "type": "repeat", "params": params}],
            "edges": [edge("a", "image", "r", "item")]
        })
    };
    let (e, r) = run_collage(&mk(
        json!({"columns": 3, "rows": 2, "gap_x": 10, "gap_y": 5}),
    ));
    let (w, h, _) = collage_image(&e, &r, "r");
    assert_eq!((w, h), (3 * 120 + 20, 2 * 120 + 5), "{r}");
    let (e, r) = run_collage(&mk(json!({"columns": 2, "rows": 1, "stagger_pct": 50})));
    let (w, _, _) = collage_image(&e, &r, "r");
    assert_eq!(w, 240, "one row is not shifted: {r}");
    let (_, r) = run_collage(&mk(json!({"columns": 50, "rows": 50})));
    assert_eq!(r["nodes"]["r"]["state"], "error", "{r}");
}

#[test]
fn collage_layer_moves_offset_a_layer_from_its_arranged_place() {
    let g = json!({
        "nodes": [source("a"), source("b"),
                  {"id": "c", "type": "canvas", "params": {"layer_moves": "{\"layer_2\":[200,-10]}"}}],
        "edges": [edge("a", "image", "c", "layer_1"), edge("b", "image", "c", "layer_2")]
    });
    let (e, r) = run_collage(&g);
    let (w, h, _) = collage_image(&e, &r, "c");
    assert_eq!((w, h), (320, 130), "{r}");
}

#[test]
fn collage_reports_layers_with_a_mask_first_and_a_picture_second() {
    let g = json!({
        "nodes": [source("a"), {"id": "t", "type": "text", "params": {"text": "HI"}}, {"id": "c", "type": "canvas", "params": {}}],
        "edges": [edge("t", "mask", "c", "layer_1"), edge("a", "image", "c", "layer_2")]
    });
    let (e, r) = run_collage(&g);
    let key = r["nodes"]["c"]["key"].as_str().unwrap();
    let info = e.value(key, "layout").expect("layout").info();
    assert_eq!(info["layers"].as_array().unwrap().len(), 2, "{info}");
    assert_eq!(info["layers"][0]["kind"], "mask");
}

#[test]
fn text_uses_a_registered_font_and_says_so_when_it_is_missing() {
    let g = json!({
        "nodes": [{"id": "t", "type": "text", "params": {"text": "Hi", "system_font": "My Font"}}],
        "edges": []
    });
    let mut e = Engine::new();
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["t"]["state"], "error", "{r}");
    assert!(
        r["nodes"]["t"]["error"]
            .as_str()
            .unwrap_or("")
            .contains("My Font"),
        "{r}"
    );
    assert!(e.add_font("My Font", vec![1, 2, 3]).is_err());
    e.add_font(
        "My Font",
        include_bytes!("../../fonts/DejaVuSerif-Bold.ttf").to_vec(),
    )
    .unwrap();
    assert!(e.has_font("My Font"));
    let r = e.run(&g, None, &|| 0.0);
    assert_eq!(r["nodes"]["t"]["state"], "done", "{r}");
}

#[test]
fn collage_layout_reports_the_hand_move_it_was_made_with() {
    let g = json!({
        "nodes": [source("a"), source("b"),
                  {"id": "c", "type": "canvas", "params": {"layer_moves": "{\"layer_2\":[200,-10]}"}}],
        "edges": [edge("a", "image", "c", "layer_1"), edge("b", "image", "c", "layer_2")]
    });
    let (e, r) = run_collage(&g);
    let key = r["nodes"]["c"]["key"].as_str().unwrap();
    let info = e.value(key, "layout").unwrap().info();
    assert_eq!(info["layers"][1]["move_x"], 200.0, "{info}");
    assert_eq!(info["layers"][0]["move_x"], 0.0, "{info}");
}
