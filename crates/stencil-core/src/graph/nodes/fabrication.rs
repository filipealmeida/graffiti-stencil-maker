//! Hardware, legacy export, split-volume, pads and ring adapters.

use super::super::types::Outputs;
use super::super::{Engine, Parts, Solid, Value, P};
use super::tiling::connector_shape;
use serde_json::{json, Value as Json};
use std::{collections::HashMap, rc::Rc};

pub(in crate::graph) fn run_transform_3d(
    _: &Engine,
    i: &HashMap<String, Value>,
    p: &P,
) -> Result<Outputs, String> {
    let transform = |bytes: &[u8], name: &str| {
        let mut mesh = crate::mesh::Mesh::from_stl(bytes).map_err(|e| format!("{name}: {e}"))?;
        let (sx, sy, sz) = (p.f("scale_x"), p.f("scale_y"), p.f("scale_z"));
        let (rx, ry, rz) = (
            p.f("rotate_x").to_radians(),
            p.f("rotate_y").to_radians(),
            p.f("rotate_z").to_radians(),
        );
        let (sin_x, cos_x) = rx.sin_cos();
        let (sin_y, cos_y) = ry.sin_cos();
        let (sin_z, cos_z) = rz.sin_cos();
        for point in &mut mesh.v {
            let [x, y, z] = [point[0] * sx, point[1] * sy, point[2] * sz];
            let (y, z) = (y * cos_x - z * sin_x, y * sin_x + z * cos_x);
            let (x, z) = (x * cos_y + z * sin_y, -x * sin_y + z * cos_y);
            let (x, y) = (x * cos_z - y * sin_z, x * sin_z + y * cos_z);
            if [x, y, z]
                .iter()
                .any(|v| !v.is_finite() || v.abs() > f32::MAX as f64)
            {
                return Err(format!("{name}: transform exceeds STL coordinate limits"));
            }
            *point = [x, y, z];
        }
        Ok(mesh.to_stl())
    };

    match i.get("body") {
        Some(Value::Solid(s)) => {
            let stl = transform(&s.stl, "solid")?;
            let mut stats = s.stats.clone();
            let mesh = crate::mesh::Mesh::from_stl(&stl)?;
            let (lo, hi) = mesh.bounds();
            let size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
            stats["size_mm"] = json!(size);
            stats["width_mm"] = json!(size[0]);
            stats["height_mm"] = json!(size[1]);
            stats["thickness_mm"] = json!(size[2]);
            stats["plate_top_mm"] = json!(hi[2]);
            stats["triangles"] = json!(mesh.t.len());
            stats["stl_bytes"] = json!(stl.len());
            stats["watertight"] = json!(mesh.is_watertight());
            let parts = Parts {
                files: vec![("stencil.stl".into(), stl.clone())],
                meta: json!({}),
            };
            Ok(vec![
                ("solid", Value::Solid(Rc::new(Solid { stl, stats }))),
                ("parts", Value::Parts(Rc::new(parts))),
            ])
        }
        Some(Value::Parts(src)) => {
            if src.meta["volume"].is_object() {
                return Err("Transform 3D cannot preserve assembly positions for Z-split parts; transform the solid before splitting".into());
            }
            let files = src
                .files
                .iter()
                .map(|(name, bytes)| {
                    if name.to_ascii_lowercase().ends_with(".stl") {
                        transform(bytes, name).map(|data| (name.clone(), data))
                    } else {
                        Ok((name.clone(), bytes.clone()))
                    }
                })
                .collect::<Result<_, _>>()?;
            Ok(vec![(
                "parts",
                Value::Parts(Rc::new(Parts {
                    files,
                    meta: src.meta.clone(),
                })),
            )])
        }
        _ => Err("nothing is connected to the 'body' input: connect a solid or parts".into()),
    }
}

pub(in crate::graph) fn run_hardware(
    _: &Engine,
    i: &HashMap<String, Value>,
    p: &P,
) -> Result<Outputs, String> {
    use crate::hardware as hw;
    let seg = p.f("segments") as usize;
    let (bolt, nut) = hw::screw_parts(
        p.s("screw"),
        p.f("length"),
        p.f("nut_clearance"),
        seg,
        p.f("tip_taper"),
        p.f("tip_pitches"),
    )?;
    let mut files = vec![];
    for (m, n) in [
        (bolt, format!("bolt_{}x{}.stl", p.s("screw"), p.f("length"))),
        (nut, format!("nut_{}.stl", p.s("screw"))),
    ] {
        if !m.is_watertight() {
            return Err(format!("verification failed: {n} is not watertight"));
        }
        files.push((n, m.to_stl()));
    }
    if p.b("plate") {
        let dist = p.f("plate_distance");
        let (two, four) = hw::join_plates_padded(
            p.s("screw"),
            p.b("plate_threaded"),
            p.f("plate_clearance"),
            dist / 2.0,
            p.f("extend"),
            p.f("plate_height"),
            seg,
            p.f("plate_padding"),
        )?;
        let (name2, name4) = (
            format!("joiner_plate_{}_{}mm.stl", p.s("screw"), dist),
            format!(
                "joiner_plate_4holes_{}_{}x{}mm.stl",
                p.s("screw"),
                dist,
                p.f("extend")
            ),
        );
        for (mesh, n) in [(two, name2), (four, name4)] {
            if !mesh.is_watertight() {
                return Err(format!("verification failed: {n} is not watertight"));
            }
            files.push((n, mesh.to_stl()));
        }
    }
    if p.b("fit_test") {
        let d: f64 = p.s("connector_d").parse().unwrap_or(3.0);
        let m = hw::fit_test(
            p.s("connector") == "hex",
            d,
            &[0.0, 0.1, 0.2, 0.3, 0.4, 0.5],
            seg,
        )?;
        if !m.is_watertight() {
            return Err("verification failed: fit-test strip is not watertight".into());
        }
        files.push((
            format!(
                "fit_test_{}_d{}mm.stl",
                p.s("connector"),
                p.s("connector_d")
            ),
            m.to_stl(),
        ));
    }
    let mut meta = json!({});
    if let Some(Value::Parts(src)) = i.get("parts") {
        let plate = &src.meta["plate"];
        let joins = plate["joins"].as_array().map_or(0, |j| j.len());
        let m = &plate["mounting"];
        if plate.is_null() || m.is_null() {
            return Err(
                "the parts have no mounting description: connect the Add pads & mounting holes node"
                    .into(),
            );
        }
        if joins > 0 {
            let screw = m["screw"].as_str().unwrap_or("M4");
            let (j, e) = hw::join_plates(
                screw,
                m["threaded"] == true,
                m["clearance"].as_f64().unwrap_or(0.4) / 2.0,
                m["offset"].as_f64().unwrap_or(0.0),
                p.f("extend"),
                p.f("joiner_thickness"),
                seg,
            )?;
            for (mesh, n) in [(j, "joiner"), (e, "extender")] {
                if !mesh.is_watertight() {
                    return Err(format!("verification failed: {n} plate is not watertight"));
                }
                files.push((format!("{n}_{screw}.stl"), mesh.to_stl()));
            }
        }
        meta["joiners"] = json!({"seams_joined": joins, "screw": m["screw"]});
    }
    Ok(vec![(
        "parts",
        Value::Parts(Rc::new(Parts { files, meta })),
    )])
}

pub(in crate::graph) fn run_export(
    _: &Engine,
    i: &HashMap<String, Value>,
    p: &P,
) -> Result<Outputs, String> {
    use crate::{hardware as hw, tiles};
    let Some(Value::Solid(s)) = i.get("solid") else {
        return Err("nothing is connected to the 'solid' input: connect a solid".into());
    };
    let tp = tiles::TileParams {
        max_x: p.f("max_x"),
        max_y: p.f("max_y"),
        max_z: 0.0,
        volume: false,
        volume_spacing: tiles::SPACING_TARGET_MM,
        shape: connector_shape(p),
        diameter: p.s("connector_d").parse().unwrap_or(3.0),
        depth: p.f("depth"),
        clearance: p.f("clearance"),
        seam_gap: p.f("seam_gap"),
        seam_angle_deg: 0.0,
        segments: p.f("segments") as usize,
        thickness: s.stats["thickness_mm"].as_f64().unwrap_or(0.0),
        shift_mm: 0.0,
        avoid: Vec::new(),
        reinforce: false,
        bridge: None,
    };
    let (pads, mount) = (p.f("pad_count") as usize, p.s("mount_screw") != "none");
    let tiled = tp.max_x > 0.0 || tp.max_y > 0.0;
    if !tiled && pads == 0 && !mount {
        let parts = Parts {
            files: vec![("stencil.stl".into(), s.stl.clone())],
            meta: json!({}),
        };
        return Ok(vec![
            ("parts", Value::Parts(Rc::new(parts))),
            ("solid", Value::Solid(s.clone())),
        ]);
    }
    let seg = p.f("segments") as usize;
    let margin = s.stats["margin_mm"].as_f64().unwrap_or(0.0);
    let flip = s.stats["flip"].as_bool().unwrap_or(false);
    let layer = s.stats["layer_height_mm"].as_f64().unwrap_or(0.2);
    let mut mesh = crate::mesh::Mesh::from_stl(&s.stl)?;
    crate::progress::step("read plate", 0.02);
    let (lo, hi) = mesh.bounds();
    let (w, h) = (hi[0] - lo[0], hi[1] - lo[1]);
    let mut meta = json!({});
    let mut pad_r = vec![];
    if pads > 0 {
        let pp = hw::PadParams {
            count: pads,
            thread: p.s("pad_thread").into(),
            height: p.f("pad_height"),
            clearance: p.f("thread_clearance"),
            flip,
            segments: seg,
        };
        let (m, info) = hw::add_pads(&mesh, &pp, margin, layer)?;
        mesh = m;
        crate::progress::step("add pads", 0.05);
        meta["pads"] = info;
        let r = hw::pad_diameter(p.s("pad_thread"))? / 2.0;
        pad_r = hw::pad_centres(pads, w, h, margin)
            .into_iter()
            .map(|(x, y)| (x, y, r))
            .collect();
    }
    let mut pairs = 0;
    if mount {
        let (xs, ys) = (tiles::grid(w, tp.max_x), tiles::grid(h, tp.max_y));
        let d = hw::thread(p.s("mount_screw"))?.0 + p.f("mount_clearance");
        if tiled && p.f("mount_offset") < tp.diameter / 2.0 + d / 2.0 + 2.0 {
            return Err(format!("mounting holes would hit the seam connectors: use a hole offset of at least {:.1} mm", tp.diameter / 2.0 + d / 2.0 + 2.0));
        }
        let mp = hw::MountParams {
            screw: p.s("mount_screw").into(),
            clearance: p.f("mount_clearance"),
            threaded: p.b("mount_threaded"),
            offset: p.f("mount_offset"),
            segments: seg,
        };
        let (m, mounts, info) = hw::drill_mounts(&mesh, &mp, margin, &xs, &ys, &pad_r)?;
        mesh = m;
        crate::progress::step("drill mounting holes", 0.08);
        pairs = mounts.pairs.len();
        meta["mounting"] = info;
    }
    crate::progress::step("hardware", 0.1);
    let t = tiles::tile(&mesh, &tp)?;
    crate::progress::step("cut tiles", 0.9);
    if tiled {
        meta["tiling"] = t.info.clone();
    }
    let mut files = Vec::new();
    for x in &t.tiles {
        if !x.mesh.is_watertight() {
            return Err(format!("verification failed: {} is not watertight", x.name));
        }
        files.push((format!("{}.stl", x.name), x.mesh.to_stl()));
    }
    if let Some(r) = &t.rod {
        files.push((
            format!(
                "connector_{}_d{}mm.stl",
                p.s("connector"),
                p.s("connector_d")
            ),
            r.to_stl(),
        ));
    }
    if pairs > 0 {
        let (j, e) = hw::join_plates(
            p.s("mount_screw"),
            p.b("mount_threaded"),
            p.f("mount_clearance") / 2.0,
            p.f("mount_offset"),
            p.f("mount_extend"),
            4.0,
            seg,
        )?;
        for (m, n) in [(j, "joiner"), (e, "extender")] {
            if !m.is_watertight() {
                return Err(format!("verification failed: {n} plate is not watertight"));
            }
            files.push((format!("{n}_{}.stl", p.s("mount_screw")), m.to_stl()));
        }
    }
    let parts = Parts { files, meta };
    Ok(vec![
        ("parts", Value::Parts(Rc::new(parts))),
        ("solid", Value::Solid(s.clone())),
    ])
}

pub(in crate::graph) fn run_tiles(
    _: &Engine,
    i: &HashMap<String, Value>,
    p: &P,
) -> Result<Outputs, String> {
    use crate::tiles;
    let Some(Value::Solid(s)) = i.get("solid") else {
        return Err("nothing is connected to the 'solid' input: connect a solid".into());
    };
    let st = &s.stats;
    if ["roll_up", "roll_up_seams", "hinge"]
        .iter()
        .any(|key| st.get(*key).is_some_and(|v| !v.is_null()))
    {
        return Err("cannot split an already-hinged Roll-up stencil: splitting would cut or weld its joints; split the flat plate before adding hinges".into());
    }
    let (lh, thickness) = (
        st["layer_height_mm"].as_f64().unwrap_or(0.2),
        st["thickness_mm"].as_f64().unwrap_or(0.0),
    );
    let tp = tiles::TileParams {
        max_x: p.f("max_x"),
        max_y: p.f("max_y"),
        max_z: p.f("max_z"),
        volume: p.s("split_mode") == "3D object",
        volume_spacing: p.f("volume_spacing"),
        shape: connector_shape(p),
        diameter: p.s("connector_d").parse().unwrap_or(3.0),
        depth: p.f("depth"),
        clearance: p.f("clearance"),
        seam_gap: p.f("seam_gap"),
        seam_angle_deg: p.f("seam_angle_deg"),
        segments: p.f("segments") as usize,
        thickness,
        shift_mm: p.f("seam_shift"),
        avoid: Vec::new(),
        reinforce: p.b("reinforce"),
        bridge: None,
    };
    let mesh = crate::mesh::Mesh::from_stl(&s.stl)?;
    crate::progress::step("read plate", 0.05);
    let t = if p.s("connector") == "hinge (slide-in)" {
        if tp.volume {
            return Err("hinge (slide-in) is only available in stencil / plate mode".into());
        }
        let hp = super::tiling::hinge_params(p, st["plate_top_mm"].as_f64().unwrap_or(thickness));
        tiles::tile_with_hinge(&mesh, &tp, &hp)?
    } else {
        tiles::tile(&mesh, &tp)?
    };
    crate::progress::step("cut tiles", 0.9);
    let mut files = Vec::new();
    let mut parts = Vec::new();
    let mut volume_parts = Vec::new();
    for x in &t.tiles {
        if !x.mesh.is_watertight() {
            return Err(format!("verification failed: {} is not watertight", x.name));
        }
        let file = format!("{}.stl", x.name);
        parts.push(json!({"file": file, "role": "tile", "origin": x.origin, "size": x.size}));
        volume_parts.push(json!({"file": file, "role": "tile",
            "origin": [x.origin[0], x.origin[1], x.origin_z],
            "size": [x.size[0], x.size[1], x.size_z]}));
        files.push((file, x.mesh.to_stl()));
    }
    if let Some(r) = &t.rod {
        files.push((
            format!(
                "connector_{}_d{}mm.stl",
                if p.s("connector") == "hinge (slide-in)" {
                    "hex"
                } else {
                    p.s("connector")
                },
                p.s("connector_d")
            ),
            r.to_stl(),
        ));
    }
    let (lo, hi) = mesh.bounds();
    let mut meta = json!({
        "tiling": t.info,
        "plate": {
            "w": hi[0] - lo[0], "h": hi[1] - lo[1], "thickness": thickness, "layer": lh,
            "top": st["plate_top_mm"], "flip": st["flip"], "margin": st["margin_mm"],
            "seams": t.seams, "connectors": t.connectors, "parts": parts,
        },
    });
    if t.info["grid"]
        .as_array()
        .is_some_and(|grid| grid.len() == 3)
    {
        meta["volume"] = json!({"parts": volume_parts});
        meta.as_object_mut().unwrap().remove("plate");
    }
    if p.s("connector") == "hinge (slide-in)" {
        let hp = super::tiling::hinge_params(p, st["plate_top_mm"].as_f64().unwrap_or(thickness));
        meta["hinge"] = json!({
            "connector": "hinge (slide-in)", "axis": hp.axis,
            "clearance_mm": p.f("hinge_clearance"), "paint_out": p.b("hinge_paint_out"),
            "captive": false, "raised_back": true, "axially_locked": false,
            "thickness_mm": hp.thickness, "back_height_mm": hp.back_height(),
            "seams": t.seams.iter().filter(|s| s[0] == hp.axis as f64).collect::<Vec<_>>(),
        });
        meta["plate"]["top"] = json!(t
            .tiles
            .iter()
            .map(|t| t.mesh.bounds().1[2])
            .fold(f64::NEG_INFINITY, f64::max));
    }
    Ok(vec![(
        "parts",
        Value::Parts(Rc::new(Parts { files, meta })),
    )])
}

pub(in crate::graph) fn run_pads(
    _: &Engine,
    i: &HashMap<String, Value>,
    p: &P,
) -> Result<Outputs, String> {
    use crate::hardware as hw;
    let Some(Value::Parts(src)) = i.get("parts") else {
        return Err("nothing is connected to the 'parts' input: connect parts".into());
    };
    if src.meta["volume"].is_object() {
        return Err("Add pads & mounting holes requires flat plate tiles; it does not support Z-split 3D objects".into());
    }
    let plate = &src.meta["plate"];
    if plate.is_null() {
        return Err(
            "the parts have no plate description: connect a Split volume or Tile plan node".into(),
        );
    }
    let num = |v: &Json| v.as_f64().unwrap_or(0.0);
    let entries = plate["parts"].as_array().cloned().unwrap_or_default();
    let tiles: Vec<(String, [f64; 2], [f64; 2])> = entries
        .iter()
        .filter(|e| e["role"] == "tile")
        .map(|e| {
            (
                e["file"].as_str().unwrap_or("").to_string(),
                [num(&e["origin"][0]), num(&e["origin"][1])],
                [num(&e["size"][0]), num(&e["size"][1])],
            )
        })
        .collect();
    if tiles.is_empty() {
        return Err("the plate has no tiles: connect a Split volume node (or a Tile plan) that cuts it into tiles first".into());
    }
    let quad = |k: &str| -> Vec<[f64; 4]> {
        plate[k]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|r| [num(&r[0]), num(&r[1]), num(&r[2]), num(&r[3])])
                    .collect()
            })
            .unwrap_or_default()
    };
    let (seams, boxes) = (quad("seams"), quad("connectors"));
    let lo = [
        tiles.iter().map(|t| t.1[0]).fold(f64::MAX, f64::min),
        tiles.iter().map(|t| t.1[1]).fold(f64::MAX, f64::min),
    ];
    let (w, h) = (num(&plate["w"]), num(&plate["h"]));
    let margin = num(&plate["margin"]);
    let (layer, flip) = (num(&plate["layer"]).max(0.05), plate["flip"] == true);
    let no_pads = p.s("pad_thread") == "none";
    let (thread_d, pitch) = if no_pads {
        (0.0, 0.0)
    } else {
        hw::thread(p.s("pad_thread"))?
    };
    let dia = if no_pads {
        0.0
    } else {
        hw::pad_diameter(p.s("pad_thread"))?
    };
    if !no_pads && margin < dia - 1e-6 {
        return Err(format!(
            "the margin is {margin:.1} mm but a {} pad is {dia:.0} mm wide: raise the margin on the stencil node",
            p.s("pad_thread")
        ));
    }
    let height = p.f("pad_height");
    let thick = num(&plate["thickness"]);
    if !no_pads && !flip && (height < layer || thick + height < 4.0 * pitch) {
        return Err(format!(
            "pad height too small for an {} thread: plate + pad must be at least {} mm",
            p.s("pad_thread"),
            4.0 * pitch
        ));
    }
    let mount = p.s("mount_screw") != "none";
    let mp = hw::MountParams {
        screw: p.s("mount_screw").into(),
        clearance: p.f("mount_clearance"),
        threaded: p.b("mount_threaded"),
        offset: 0.0,
        segments: p.f("segments") as usize,
    };
    let hole_d = if mount {
        hw::thread(&mp.screw)?.0 + mp.clearance
    } else {
        0.0
    };
    let hole_r = hole_d / 2.0;
    let mount_boss_r = if mount && !flip {
        (hole_r + 1.5 + height).min(margin / 2.0)
    } else {
        hole_r
    };
    let mut warnings = vec![];
    let hole_spacing = if mount && margin < hole_d + 3.0 {
        warnings.push(format!(
            "margin of {margin:.1} mm is too small for {} holes (needs {:.1} mm)",
            mp.screw,
            hole_d + 3.0
        ));
        0.0
    } else if mount {
        p.f("hole_spacing")
    } else {
        0.0
    };
    let pad_r = dia / 2.0;
    // a bevelled or clear seam face reaches past the seam line at the plate's faces, where pads and bosses stand
    let reach = {
        let t = &src.meta["tiling"];
        let secant = 1.0 / num(&t["seam_angle_deg"]).to_radians().cos();
        let lean = num(&t["seam_angle_deg"]).to_radians().tan();
        lean * thick / 2.0 + num(&t["seam_gap_mm"]) / 2.0 * secant
    };
    let keep = hw::Keepout {
        seams: &seams,
        boxes: &boxes,
        reach,
    };
    let layout_args = |spacing: f64, fixed: &[(f64, f64)]| {
        hw::frame_layout(
            lo,
            w,
            h,
            margin,
            p.f("long_edge"),
            spacing,
            pad_r,
            mount_boss_r,
            fixed,
            &keep,
        )
    };
    let mut layout = layout_args(0.0, &[])?;
    if no_pads {
        layout.pads.clear();
    }
    let mut joins: Vec<Json> = vec![];
    let mut off = p.f("joiner_offset");
    if mount && off > 0.0 && hole_spacing > 0.0 {
        let c = margin / 2.0;
        let tol = 0.5;
        // one offset serves every joiner plate, so widen it until the connectors at the seams are cleared
        let place = |off: f64| -> (Vec<(f64, f64)>, Vec<Json>, usize) {
            let (mut holes, mut joins, mut skipped) = (vec![], vec![], 0);
            for s in &seams {
                let (across, from, to) = (s[1], s[2], s[3]);
                let (lo_a, hi_a) = if s[0] == 0.0 {
                    (lo[1], lo[1] + h)
                } else {
                    (lo[0], lo[0] + w)
                };
                let (lo_c, hi_c) = if s[0] == 0.0 {
                    (lo[1] + c, lo[1] + h - c)
                } else {
                    (lo[0] + c, lo[0] + w - c)
                };
                for (touches, band) in [
                    ((from - lo_a).abs() < tol, lo_c),
                    ((to - hi_a).abs() < tol, hi_c),
                ] {
                    if !touches {
                        continue;
                    }
                    let pt = |t: f64| if s[0] == 0.0 { (t, band) } else { (band, t) };
                    let (a, b) = (pt(across - off), pt(across + off));
                    let ok =
                        [a, b].iter().all(|&q| {
                            !keep.hits(q.0, q.1, mount_boss_r + 1.5)
                                && layout.holes.iter().chain(&holes).all(|o| {
                                    (q.0 - o.0).hypot(q.1 - o.1) >= 2.0 * mount_boss_r + 1.5
                                })
                                && layout.pads.iter().all(|o| {
                                    (q.0 - o.0).hypot(q.1 - o.1) >= mount_boss_r + pad_r + 1.5
                                })
                        });
                    if ok {
                        holes.push(a);
                        holes.push(b);
                        joins.push(json!({"axis": s[0], "a": [a.0, a.1], "b": [b.0, b.1]}));
                    } else {
                        skipped += 1;
                    }
                }
            }
            (holes, joins, skipped)
        };
        let mut best = place(off);
        let mut best_off = off;
        let mut k = 1.0;
        while best.2 > 0 && k <= 20.0 {
            let t = place(off + k);
            if t.2 < best.2 {
                best = t;
                best_off = off + k;
            }
            k += 1.0;
        }
        off = best_off;
        if best.2 > 0 {
            warnings.push(format!(
                "{} seam(s) crossing the frame have no clear spot for a joiner plate",
                best.2
            ));
        }
        layout.holes = best.0;
        joins = best.1;
    }
    if hole_spacing > 0.0 {
        layout = layout_args(hole_spacing, &layout.holes)?;
        if no_pads {
            layout.pads.clear();
        }
    }
    crate::progress::step("lay out pads", 0.05);
    let pp = hw::PadParams {
        count: 0,
        thread: p.s("pad_thread").into(),
        height,
        clearance: p.f("thread_clearance"),
        flip,
        segments: p.f("segments") as usize,
    };
    let inside = |t: &(String, [f64; 2], [f64; 2]), c: (f64, f64), r: f64| {
        c.0 - r >= t.1[0]
            && c.0 + r <= t.1[0] + t.2[0]
            && c.1 - r >= t.1[1]
            && c.1 + r <= t.1[1] + t.2[1]
    };
    for (list, r, what) in [
        (&layout.pads, pad_r, "pad"),
        (&layout.holes, mount_boss_r, "hole"),
    ] {
        for &c in list {
            if !tiles.iter().any(|t| inside(t, c, r)) {
                return Err(format!(
                    "a {what} at ({:.0}, {:.0}) mm would cross the edge of a tile: use another tile size",
                    c.0, c.1
                ));
            }
        }
    }
    let done = crate::par::map(
        &src.files,
        |(name, data)| -> Result<((String, Vec<u8>), bool), String> {
            let Some(t) = tiles.iter().find(|t| &t.0 == name) else {
                return Ok(((name.clone(), data.clone()), false));
            };
            let local = |list: &[(f64, f64)], r: f64| -> Vec<(f64, f64)> {
                list.iter()
                    .filter(|&&c| inside(t, c, r))
                    .map(|&c| (c.0 - t.1[0], c.1 - t.1[1]))
                    .collect()
            };
            let (ps, hs) = (
                local(&layout.pads, pad_r),
                local(&layout.holes, mount_boss_r),
            );
            if ps.is_empty() && hs.is_empty() {
                return Ok(((name.clone(), data.clone()), false));
            }
            let mut m = crate::mesh::Mesh::from_stl(data)?;
            let plate_top = m.bounds().1[2];
            if !ps.is_empty() {
                m = hw::add_pads_at(&m, &ps, &pp, pad_r, layer)?;
            }
            if !hs.is_empty() {
                m = hw::add_mount_columns(
                    &m,
                    &hs,
                    (mount_boss_r - 0.4).max(hole_r + 1.0),
                    mp.segments,
                    plate_top,
                )?;
                if !flip {
                    m = hw::add_mount_bosses(
                        &m,
                        &hs,
                        hole_r,
                        height,
                        margin,
                        mp.segments,
                        plate_top,
                    )?;
                }
                m = hw::drill_at(&m, &hs, &mp)?;
            }
            if !m.is_watertight() {
                m.quantize_f32();
            }
            if !m.is_watertight() {
                return Err(format!("verification failed: {name} is not watertight"));
            }
            if crate::tile_bridge::components(&m).0 != 1 {
                return Err(format!("verification failed: {name} fell apart"));
            }
            Ok(((name.clone(), m.to_stl()), true))
        },
    );
    let mut files = Vec::new();
    for r in done {
        files.push(r?.0);
    }
    crate::progress::step("fit pads", 0.95);
    // the plates that screw two tiles together across a seam, on the mounting holes either side of it
    if !joins.is_empty() {
        let (j, e) = hw::join_plates(
            p.s("mount_screw"),
            p.b("mount_threaded"),
            p.f("mount_clearance") / 2.0,
            off,
            p.f("extend"),
            height,
            p.f("segments") as usize,
        )?;
        for (mesh, n) in [(j, "joiner"), (e, "extender")] {
            if !mesh.is_watertight() {
                return Err(format!("verification failed: {n} plate is not watertight"));
            }
            files.push((format!("{n}_{}.stl", p.s("mount_screw")), mesh.to_stl()));
        }
    }
    let pts = |l: &[(f64, f64)], r: f64| -> Vec<Json> {
        l.iter()
            .map(|c| json!({"x": c.0, "y": c.1, "r": r}))
            .collect()
    };
    let mut meta = src.meta.clone();
    meta["plate"]["pads"] = json!(pts(&layout.pads, pad_r));
    meta["plate"]["holes"] = json!(pts(&layout.holes, hole_d / 2.0));
    meta["plate"]["joins"] = json!(joins);
    meta["plate"]["mounting"] = json!({
        "screw": p.s("mount_screw"), "threaded": p.b("mount_threaded"),
        "clearance": p.f("mount_clearance"), "offset": off,
    });
    meta["pads"] = json!({
        "pads": layout.pads.len(), "pad_diameter_mm": dia, "pad_thread": p.s("pad_thread"),
        "thread_major_mm": thread_d, "joins": joins.len(), "holes": layout.holes.len(), "hole_diameter_mm": hole_d,
        "warnings": warnings,
    });
    Ok(vec![(
        "parts",
        Value::Parts(Rc::new(Parts { files, meta })),
    )])
}

pub(in crate::graph) fn run_ring(
    _: &Engine,
    i: &HashMap<String, Value>,
    p: &P,
) -> Result<Outputs, String> {
    use crate::{hardware as hw, ring};
    let Some(Value::Parts(src)) = i.get("parts") else {
        return Err("nothing is connected to the 'parts' input: connect parts".into());
    };
    let plate = &src.meta["plate"];
    let m = &plate["mounting"];
    if plate.is_null() || m.is_null() {
        return Err(
            "the parts have no mounting description: connect the Add pads & mounting holes node"
                .into(),
        );
    }
    let screw = m["screw"].as_str().unwrap_or("none").to_string();
    if screw == "none" {
        return Err("the plate has no mounting holes to join the ring to: pick a mounting hole screw in the Pads node".into());
    }
    let num = |v: &Json| v.as_f64().unwrap_or(0.0);
    let margin = num(&plate["margin"]);
    let threaded = m["threaded"] == true;
    let clearance = m["clearance"].as_f64().unwrap_or(0.4);
    let seg = p.f("segments") as usize;
    let lo = {
        let t: Vec<&Json> = plate["parts"]
            .as_array()
            .map(|a| a.iter().filter(|e| e["role"] == "tile").collect())
            .unwrap_or_default();
        if t.is_empty() {
            return Err("the plate has no tiles: connect a Split volume node (or a Tile plan) that cuts it into tiles first".into());
        }
        [
            t.iter()
                .map(|e| num(&e["origin"][0]))
                .fold(f64::MAX, f64::min),
            t.iter()
                .map(|e| num(&e["origin"][1]))
                .fold(f64::MAX, f64::min),
        ]
    };
    let at = |v: &Json| (num(&v["x"]), num(&v["y"]));
    let joined: Vec<(f64, f64)> = plate["joins"]
        .as_array()
        .map(|a| {
            a.iter()
                .flat_map(|j| [&j["a"], &j["b"]])
                .map(|v| (num(&v[0]), num(&v[1])))
                .collect()
        })
        .unwrap_or_default();
    let holes: Vec<(f64, f64)> = plate["holes"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(at)
                .filter(|h| joined.iter().all(|j| (j.0 - h.0).hypot(j.1 - h.1) > 0.05))
                .collect()
        })
        .unwrap_or_default();
    let (d, _) = hw::thread(&screw)?;
    let c = margin / 2.0;
    let (pw, ph) = (num(&plate["w"]), num(&plate["h"]));
    let width = p.f("width");
    let rings = p.f("rings").max(1.0) as usize;
    let thick = num(&plate["thickness"]);
    let mp = hw::MountParams {
        screw: screw.clone(),
        clearance,
        threaded,
        offset: 0.0,
        segments: seg,
    };
    let mut slabs: Vec<ring::Slab> = vec![];
    let (mut plate_joints, mut joiner_plates, mut wall_holes, mut unused) = (0, 0, 0, 0);
    let mut cands = holes;
    for k in 1..=rings {
        let grow = (k - 1) as f64 * width;
        let (rlo, rw, rh) = (
            [lo[0] - grow, lo[1] - grow],
            pw + 2.0 * grow,
            ph + 2.0 * grow,
        );
        let first = slabs.len();
        let prev: Vec<_> = slabs.iter().map(|s| (s.lo, s.hi)).collect();
        let avoid: Vec<(f64, f64)> = slabs.iter().flat_map(|s| s.holes.clone()).collect();
        if k > 1 {
            cands = ring::side_holes(rlo, rw, rh, c, 5.0);
        }
        let layout = ring::plan(&ring::RingParams {
            lo: rlo,
            w: rw,
            h: rh,
            c,
            ring: width,
            max_x: p.f("slab_length"),
            max_y: p.f("slab_length"),
            hole_r: (d + clearance) / 2.0,
            join_r: d / 2.0 + hw::JOIN_WALL_MM,
            holes: cands.clone(),
            wall_spacing: if p.b("wall_holes") && k == rings {
                p.f("hole_spacing").max(10.0)
            } else {
                0.0
            },
            ring_no: k,
            prev,
            avoid,
            min_gap: if k > 1 { p.f("hole_spacing") } else { 0.0 },
        })
        .map_err(|e| {
            if rings > 1 {
                format!("ring {k}: {e}")
            } else {
                e
            }
        })?;
        // the inner side of each joint is a hole in the ring inside this one
        for &old in &layout.used {
            if let Some(sl) = slabs[..first]
                .iter_mut()
                .find(|s| old.0 > s.lo[0] && old.0 < s.hi[0] && old.1 > s.lo[1] && old.1 < s.hi[1])
            {
                sl.holes.push(old);
            }
        }
        plate_joints += layout.used.len();
        joiner_plates += layout.joints.len();
        wall_holes += layout.wall_holes;
        unused += layout.unused;
        slabs.extend(layout.slabs);
    }
    let mut files = src.files.clone();
    // 0 = one layer of the plate, which is what a printed number needs to show
    let depth = match (p.f("pocket_depth"), num(&plate["layer"])) {
        (d, _) if d > 0.0 => d,
        (_, l) if l > 0.0 => l,
        _ => 0.2,
    };
    if p.b("number_parts") && depth > thick - 1.0 {
        return Err(format!(
            "the number pockets are {depth} mm deep but the slabs are only {thick} mm thick: lower the pocket depth"
        ));
    }
    let mut unnumbered: Vec<String> = vec![];
    let gap = p.f("gap");
    for sl_full in &slabs {
        // each slab gives up half the gap on every side, the first ring the whole gap towards the plate; the
        // holes stay where they are, so the joiner plates stay centred on the seams
        let mut sl = sl_full.clone();
        for a in 0..2 {
            sl.lo[a] += gap / 2.0;
            sl.hi[a] -= gap / 2.0;
        }
        if let Some(rest) = sl.name.strip_prefix("ring_1_") {
            match rest.split('_').next() {
                Some("bottom") => sl.hi[1] -= gap / 2.0,
                Some("top") => sl.lo[1] += gap / 2.0,
                Some("left") => sl.hi[0] -= gap / 2.0,
                Some("right") => sl.lo[0] += gap / 2.0,
                _ => {}
            }
        }
        let sl = &sl;
        // drilled around the origin: the boolean is robust there, far from it it can fail
        let (cx, cy) = ((sl.lo[0] + sl.hi[0]) / 2.0, (sl.lo[1] + sl.hi[1]) / 2.0);
        let block = crate::mesh::Mesh::cuboid(
            [sl.lo[0] - cx, sl.lo[1] - cy, 0.0],
            [sl.hi[0] - cx, sl.hi[1] - cy, thick],
        );
        let local: Vec<(f64, f64)> = sl.holes.iter().map(|h| (h.0 - cx, h.1 - cy)).collect();
        let mut mesh = hw::drill_at(&block, &local, &mp)?;
        if p.b("number_parts") {
            let no = slabs.iter().position(|s| s.name == sl.name).unwrap() + 1;
            match ring::place_number(sl, no, p.f("number_size"), (d + clearance) / 2.0) {
                Some(((nx, ny), rects)) => {
                    // a pocket one layer deep in the top face
                    // one stroke at a time: overlapping strokes in one cutter break the boolean
                    for r in &rects {
                        let stroke = crate::mesh::Mesh::cuboid(
                            [r[0] + nx - cx, r[1] + ny - cy, thick - depth],
                            [r[2] + nx - cx, r[3] + ny - cy, thick + 1.0],
                        );
                        mesh = mesh.subtract(&stroke)?;
                    }
                }
                None => unnumbered.push(sl.name.clone()),
            }
        }
        mesh.translate([cx, cy, 0.0]);
        mesh.quantize_f32();
        if !mesh.is_watertight() || crate::tile_bridge::components(&mesh).0 != 1 {
            return Err(format!(
                "verification failed: slab {} is not one watertight piece",
                sl.name
            ));
        }
        files.push((format!("{}.stl", sl.name), mesh.to_stl()));
    }
    // the pair plate joins one seam; the square one has four holes, two each side, for a stronger seam
    let (joiner, square) = hw::join_plates(
        &screw,
        threaded,
        clearance / 2.0,
        c,
        2.0 * c,
        p.f("joiner_thickness"),
        seg,
    )?;
    for (mesh, name) in [(joiner, "ring_joiner"), (square, "ring_joiner_square")] {
        if !mesh.is_watertight() {
            return Err(format!(
                "verification failed: {name} plate is not watertight"
            ));
        }
        files.push((format!("{name}_{screw}.stl"), mesh.to_stl()));
    }
    // bolt and nut for the joiner plates: the head sits on the plate, the nut ends flush with the far face
    let mut hardware = json!(null);
    if p.b("hardware") {
        let nut_h = (0.8 * hw::thread(&screw)?.0 * 10.0).round() / 10.0;
        let auto = (p.f("joiner_thickness") + thick + nut_h).ceil();
        let length = if p.f("screw_length") > 0.0 {
            p.f("screw_length")
        } else {
            auto
        };
        let (bolt, nut) = hw::screw_parts(
            &screw,
            length,
            p.f("nut_clearance"),
            seg,
            p.f("tip_taper"),
            p.f("tip_pitches"),
        )?;
        let (bn, nn) = (
            format!("ring_bolt_{screw}x{length}.stl"),
            format!("ring_nut_{screw}.stl"),
        );
        for (mesh, name) in [(bolt, &bn), (nut, &nn)] {
            if !mesh.is_watertight() {
                return Err(format!("verification failed: {name} is not watertight"));
            }
            files.push((name.clone(), mesh.to_stl()));
        }
        hardware = json!({
            "bolt_file": bn, "nut_file": nn, "length_mm": length, "auto_length_mm": auto,
            "bolts_needed": 2 * joiner_plates, "nuts_needed": 2 * joiner_plates,
            "nut_clearance_mm": p.f("nut_clearance"),
        });
    }
    let mut meta = src.meta.clone();
    meta["ring"] = json!({
        "hardware": hardware,
        "rings": rings, "slabs": slabs.len(), "joiner_plates": joiner_plates, "plate_joints": plate_joints,
        "wall_holes": wall_holes, "unused_plate_holes": unused, "width_mm": width,
        "numbered": p.b("number_parts"), "unnumbered": unnumbered,
        "thickness_mm": thick, "gap_mm": gap, "screw": screw, "joiner_file": format!("ring_joiner_{screw}.stl"), "square_joiner_file": format!("ring_joiner_square_{screw}.stl"),
    });
    Ok(vec![(
        "parts",
        Value::Parts(Rc::new(Parts { files, meta })),
    )])
}

#[cfg(test)]
mod transform_3d_tests {
    use super::*;
    use crate::mesh::Mesh;

    fn transformed(body: Value, params: Json) -> Outputs {
        let mut inputs = HashMap::new();
        inputs.insert("body".into(), body);
        let p = crate::graph::P(params.as_object().unwrap().clone());
        run_transform_3d(&Engine::new(), &inputs, &p).unwrap()
    }

    fn bounds(bytes: &[u8]) -> ([f64; 3], [f64; 3]) {
        Mesh::from_stl(bytes).unwrap().bounds()
    }

    #[test]
    fn scales_and_rotates_solids_and_only_stl_files_in_parts() {
        let stl = Mesh::cuboid([1.0, 2.0, 3.0], [3.0, 5.0, 7.0]).to_stl();
        let params = json!({
            "scale_x": 2.0, "scale_y": 1.0, "scale_z": 1.0,
            "rotate_x": 0.0, "rotate_y": 0.0, "rotate_z": 90.0
        });
        let solid = Solid {
            stl: stl.clone(),
            stats: json!({}),
        };
        let output = transformed(Value::Solid(Rc::new(solid)), params.clone());
        let Some(Value::Solid(solid)) = output
            .iter()
            .find(|(name, _)| *name == "solid")
            .map(|(_, value)| value)
        else {
            panic!("missing transformed solid");
        };
        let (lo, hi) = bounds(&solid.stl);
        for (actual, expected) in lo.into_iter().zip([-5.0, 2.0, 3.0]) {
            assert!((actual - expected).abs() < 1e-5);
        }
        for (actual, expected) in hi.into_iter().zip([-2.0, 6.0, 7.0]) {
            assert!((actual - expected).abs() < 1e-5);
        }
        assert_eq!(solid.stats["size_mm"], json!([3.0, 4.0, 4.0]));

        let meta = json!({"parts": "kept"});
        let parts = Parts {
            files: vec![
                ("piece.STL".into(), stl),
                ("drawing.svg".into(), b"<svg/>".to_vec()),
            ],
            meta: meta.clone(),
        };
        let output = transformed(Value::Parts(Rc::new(parts)), params);
        let Some(Value::Parts(parts)) = output
            .iter()
            .find(|(name, _)| *name == "parts")
            .map(|(_, value)| value)
        else {
            panic!("missing transformed parts");
        };
        assert_eq!(bounds(&parts.files[0].1), (lo, hi));
        assert_eq!(parts.files[1].1, b"<svg/>");
        assert_eq!(parts.meta, meta);
    }
}
