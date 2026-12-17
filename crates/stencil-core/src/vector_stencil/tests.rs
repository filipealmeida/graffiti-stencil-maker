use super::*;
use crate::trace::{trace, TraceParams};
use crate::ZBridging;

struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> f64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (self.0 >> 33) as f64 / (1u64 << 31) as f64
    }
}

/// Random discs, rings and rectangles: nested shapes and loose pieces both create islands.
fn blobs(rng: &mut Lcg, n: usize) -> Vec<bool> {
    let mut m = vec![false; n * n];
    for _ in 0..(3 + (rng.next() * 6.0) as usize) {
        let (cx, cy) = (rng.next() * n as f64, rng.next() * n as f64);
        let r = 4.0 + rng.next() * n as f64 * 0.25;
        let hole = if rng.next() < 0.5 {
            rng.next() * 0.7
        } else {
            0.0
        };
        let rect = rng.next() < 0.3;
        for y in 0..n {
            for x in 0..n {
                let (dx, dy) = (x as f64 + 0.5 - cx, y as f64 + 0.5 - cy);
                let d = if rect {
                    dx.abs().max(dy.abs())
                } else {
                    dx.hypot(dy)
                };
                if d < r && d >= r * hole {
                    m[y * n + x] = true;
                }
            }
        }
    }
    m
}

#[test]
fn random_shapes_always_build_island_free_watertight_plates() {
    let tp = TraceParams {
        smooth_px: 1.0,
        corner_deg: 60.0,
        tolerance_px: 0.4,
        min_area_px: 4.0,
    };
    let mut built = 0;
    for seed in 0..24u64 {
        let mut rng = Lcg(seed * 7919 + 1);
        let n = 90;
        let mask = blobs(&mut rng, n);
        let shapes = trace(&mask, n, n, &tp);
        for (raised, z) in [
            (false, ZBridging::Steps),
            (true, ZBridging::Steps),
            (true, ZBridging::Easy),
            (true, ZBridging::Chamfered),
        ] {
            let p = Params {
                width_mm: 80.0,
                thickness_mm: if z == ZBridging::Chamfered { 6.0 } else { 2.0 },
                margin_mm: 4.0,
                bridges_per_island: 1 + (seed as u32 % 5),
                bridge_min_angle_deg: if seed % 2 == 0 { 45.0 } else { 0.0 },
                raised_bridges: raised,
                z_bridging: z,
                ..Params::default()
            };
            match build(&shapes, 2.0, &p) {
                Ok(o) => {
                    assert_eq!(o.stats.islands_remaining, 0, "seed {seed} raised {raised}");
                    assert!(o.stats.watertight, "seed {seed} raised {raised}");
                    built += 1;
                }
                Err(e) => assert!(
                    shapes.loops.is_empty(),
                    "seed {seed} raised {raised} {z:?}: {e}"
                ),
            }
        }
    }
    assert!(built >= 40, "only {built} plates built");
}

#[test]
fn chamfered_bridge_tapers_from_its_full_width_perimeter() {
    let layers = bridge_steps(
        [0.0, 0.0],
        [20.0, 0.0],
        2.0,
        40,
        41,
        ZBridging::Chamfered,
        2.0,
        0.2,
        false,
    );
    assert_eq!(layers.first().unwrap().0, 26);
    assert_eq!(layers.last().unwrap().0, 40);
    let width = |layer: u32| {
        let poly = &layers.iter().find(|(k, _)| *k == layer).unwrap().1;
        let lo = poly.iter().map(|p| p.y).min().unwrap();
        let hi = poly.iter().map(|p| p.y).max().unwrap();
        (hi - lo) as f64 / UNITS_PER_MM
    };
    assert!((width(26) - 2.0).abs() < 1e-4);
    assert!((width(35) - 2.0).abs() < 1e-4);
    assert!((width(36) - 2.0).abs() < 1e-4);
    assert!((width(40) - 0.4).abs() < 1e-4);

    let flipped = bridge_steps(
        [0.0, 0.0],
        [20.0, 0.0],
        2.0,
        40,
        41,
        ZBridging::Chamfered,
        2.0,
        0.2,
        true,
    );
    assert_eq!(flipped.first().unwrap().0, 27);
    assert_eq!(flipped.last().unwrap().0, 41);
    let width = |layer: u32| {
        let poly = &flipped.iter().find(|(k, _)| *k == layer).unwrap().1;
        let lo = poly.iter().map(|p| p.y).min().unwrap();
        let hi = poly.iter().map(|p| p.y).max().unwrap();
        (hi - lo) as f64 / UNITS_PER_MM
    };
    assert!((width(27) - 0.4).abs() < 1e-4);
    assert!((width(30) - 1.6).abs() < 1e-4);
    assert!((width(31) - 2.0).abs() < 1e-4);
    assert!((width(41) - 2.0).abs() < 1e-4);
}

#[test]
fn extra_bridges_leave_an_island_in_different_directions() {
    let tp = TraceParams {
        smooth_px: 1.0,
        corner_deg: 60.0,
        tolerance_px: 0.4,
        min_area_px: 4.0,
    };
    let n = 120;
    let mask: Vec<bool> = (0..n * n)
        .map(|i| {
            let (x, y) = ((i % n) as f64 - 60.0, (i / n) as f64 - 60.0);
            (30.0..40.0).contains(&x.hypot(y))
        })
        .collect();
    let shapes = trace(&mask, n, n, &tp);
    let count = |k| {
        let p = Params {
            width_mm: 80.0,
            margin_mm: 4.0,
            bridges_per_island: k,
            ..Params::default()
        };
        build(&shapes, 2.0, &p).unwrap().stats.bridge_pixels
    };
    assert_eq!((count(1), count(3), count(5)), (1, 3, 5));
}

#[test]
fn spread_passes_bridge_every_island_for_any_pass_count() {
    let tp = TraceParams {
        smooth_px: 1.0,
        corner_deg: 60.0,
        tolerance_px: 0.4,
        min_area_px: 4.0,
    };
    let n = 120;
    // many small blobs on a grid, each an island once the frame is cut around them
    let mask: Vec<bool> = (0..n * n)
        .map(|i| {
            let (x, y) = (i % n, i / n);
            (x % 12 < 5 && y % 12 < 5 && x > 6 && y > 6 && x < 110 && y < 110)
                || (x as f64 - 60.0).hypot(y as f64 - 60.0) > 52.0
        })
        .collect();
    let shapes = trace(&mask, n, n, &tp);
    for passes in [1, 2, 4, 8] {
        for per in [1, 3] {
            let p = Params {
                width_mm: 100.0,
                margin_mm: 4.0,
                bridges_per_island: per,
                bridge_min_angle_deg: 60.0,
                bridge_passes: passes,
                ..Params::default()
            };
            let o = build(&shapes, 2.0, &p).unwrap();
            assert_eq!(o.stats.islands_remaining, 0, "{passes} passes, {per} each");
            assert!(o.stats.watertight, "{passes} passes, {per} each");
        }
    }
}

#[test]
fn spread_bridges_never_cost_an_island_a_bridge() {
    let tp = TraceParams {
        smooth_px: 1.0,
        corner_deg: 60.0,
        tolerance_px: 0.4,
        min_area_px: 4.0,
    };
    let n = 120;
    let mask: Vec<bool> = (0..n * n)
        .map(|i| {
            let (x, y) = ((i % n) as f64 - 60.0, (i / n) as f64 - 60.0);
            (30.0..40.0).contains(&x.hypot(y)) || (8.0..14.0).contains(&x.hypot(y))
        })
        .collect();
    let shapes = trace(&mask, n, n, &tp);
    for k in 1..=4 {
        let run = |angle| {
            let p = Params {
                width_mm: 80.0,
                margin_mm: 4.0,
                bridges_per_island: k,
                bridge_min_angle_deg: angle,
                ..Params::default()
            };
            build(&shapes, 2.0, &p).unwrap()
        };
        let (closest, spread) = (run(0.0), run(60.0));
        assert_eq!(
            closest.stats.bridge_pixels, spread.stats.bridge_pixels,
            "{k}"
        );
        assert_eq!(spread.stats.islands_remaining, 0);
        assert!(spread.stats.watertight);
    }
}

#[test]
fn delete_islands_threshold_is_in_square_millimetres() {
    let tp = TraceParams {
        smooth_px: 1.0,
        corner_deg: 60.0,
        tolerance_px: 0.4,
        min_area_px: 4.0,
    };
    let n = 120;
    // a ring: its inside is one island of about 25 mm² at 100 mm wide
    let mask: Vec<bool> = (0..n * n)
        .map(|i| {
            let (x, y) = ((i % n) as f64 - 60.0, (i / n) as f64 - 60.0);
            (20.0..30.0).contains(&x.hypot(y))
        })
        .collect();
    let shapes = trace(&mask, n, n, &tp);
    let run = |min: f64| {
        let p = Params {
            width_mm: 100.0,
            margin_mm: 4.0,
            min_island_mm2: min,
            ..Params::default()
        };
        build(&shapes, 2.0, &p).unwrap().stats
    };
    assert_eq!(run(0.0).islands_deleted, 0);
    assert_eq!(
        run(1.0).islands_deleted,
        0,
        "an island above the limit must stay"
    );
    assert_eq!(run(1.0e6).islands_deleted, 1);
}

#[test]
fn thin_rope_is_widened_by_minimum_contact() {
    let (w, h) = (200usize, 100usize);
    let mask: Vec<bool> = (0..w * h)
        .map(|i| {
            let (x, y) = (i % w, i / w);
            let blob = ((20..60).contains(&x) || (140..180).contains(&x)) && (30..70).contains(&y);
            !(blob || ((60..140).contains(&x) && (49..51).contains(&y)))
        })
        .collect();
    let tp = TraceParams {
        smooth_px: 0.0,
        corner_deg: 60.0,
        tolerance_px: 0.3,
        min_area_px: 4.0,
    };
    let shapes = trace(&mask, w, h, &tp);
    let run = |min_contact_mm: f64, raised: bool| {
        let p = Params {
            width_mm: 100.0,
            margin_mm: 4.0,
            min_contact_mm,
            raised_bridges: raised,
            ..Params::default()
        };
        build(&shapes, 4.0, &p).unwrap()
    };
    for raised in [false, true] {
        let (off, on) = (run(0.0, raised), run(3.0, raised));
        assert!(on.stats.watertight && on.stats.islands_remaining == 0);
        let (v0, v1) = (crate::stl_volume(&off.stl), crate::stl_volume(&on.stl));
        assert!(v1 - v0 > 100.0, "raised {raised}: grew by only {}", v1 - v0);
    }
}

#[test]
fn first_layer_flare_tapers_back_without_changing_bridge_selection() {
    let (w, h) = (200usize, 100usize);
    let mask: Vec<bool> = (0..w * h)
        .map(|i| {
            let (x, y) = (i % w, i / w);
            let blob = ((20..60).contains(&x) || (140..180).contains(&x)) && (30..70).contains(&y);
            !(blob || ((60..140).contains(&x) && (49..51).contains(&y)))
        })
        .collect();
    let tp = TraceParams {
        smooth_px: 0.0,
        corner_deg: 60.0,
        tolerance_px: 0.3,
        min_area_px: 4.0,
    };
    let shapes = trace(&mask, w, h, &tp);
    let run = |width: f64, taper: f64, raised_bridges: bool, flip: bool| {
        let p = Params {
            width_mm: 100.0,
            margin_mm: 4.0,
            raised_bridges,
            flip,
            min_first_layer_width_mm: width,
            first_layer_taper_mm: taper,
            ..Params::default()
        };
        build(&shapes, 4.0, &p).unwrap()
    };
    for raised in [false, true] {
        for flip in [false, true] {
            let (plain, short, long) = (
                run(0.0, 1.0, raised, flip),
                run(3.0, 0.4, raised, flip),
                run(3.0, 1.6, raised, flip),
            );
            assert!(short.stats.watertight && long.stats.watertight);
            assert_eq!(short.stats.islands_remaining, 0);
            assert_eq!(short.stats.bridge_pixels, plain.stats.bridge_pixels);
            let base = crate::stl_volume(&plain.stl);
            let short_gain = crate::stl_volume(&short.stl) - base;
            let long_gain = crate::stl_volume(&long.stl) - base;
            assert!(
                short_gain > 0.0,
                "raised {raised}, flip {flip}: no bottom flare was added"
            );
            assert!(
                long_gain > short_gain,
                "raised {raised}, flip {flip}: a taller taper should add more flare volume: short {short_gain}, long {long_gain}"
            );
        }
    }
}

#[test]
fn rejects_degenerate_input() {
    let empty = Shapes {
        w: 10,
        h: 10,
        width_mm: None,
        loops: vec![],
    };
    assert!(build(&empty, 2.0, &Params::default()).is_err());
    let tp = TraceParams {
        smooth_px: 1.0,
        corner_deg: 60.0,
        tolerance_px: 0.4,
        min_area_px: 1.0,
    };
    let mut m = vec![false; 400];
    for y in 5..15 {
        for x in 5..15 {
            m[y * 20 + x] = true;
        }
    }
    let s = trace(&m, 20, 20, &tp);
    assert!(build(&s, 0.0, &Params::default()).is_err());
    assert!(build(&s, f64::NAN, &Params::default()).is_err());
    assert!(build(
        &s,
        2.0,
        &Params {
            width_mm: 5.0,
            margin_mm: 4.0,
            ..Params::default()
        }
    )
    .is_err());
}

#[test]
fn vertex_on_nonadjacent_edge_is_noded_before_point_contact_repair() {
    let outer = to_int(&[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]]);
    let hole = to_int(&[
        [1.0, 1.0],
        [1.0, 9.0],
        [4.0, 9.0],
        [4.0, 4.0],
        [6.0, 1.0],
        [6.0, 9.0],
        [9.0, 9.0],
        [9.0, 1.0],
    ]);
    let shapes = vec![vec![outer, hole]];
    let repaired = repair_edge_contacts(&shapes);
    assert_ne!(repaired, shapes);
    let mesh = polygon_mesh(&repaired, 10.0, 2.0, false).unwrap();
    assert!(mesh.is_watertight());
    let before: f64 = shapes.iter().map(|s| shape_area(s)).sum();
    let after: f64 = repaired.iter().map(|s| shape_area(s)).sum();
    assert!((after - before).abs() <= 0.0004 + 1e-8);

    let mut near = shapes.clone();
    near[0][1][4].y += 1;
    assert_eq!(repair_edge_contacts(&near), near);
}

#[test]
fn physical_artwork_width_controls_plate_and_empty_artwork_is_solid() {
    let mut shapes = Shapes {
        w: 100,
        h: 50,
        width_mm: Some(80.0),
        loops: vec![],
    };
    let p = Params {
        width_mm: 120.0,
        margin_mm: 3.0,
        ..Params::default()
    };
    let output = build(&shapes, 2.0, &p).unwrap();
    assert_eq!(output.stats.width_mm, 86.0);
    assert_eq!(output.stats.height_mm, 46.0);
    assert!(output.stats.watertight);
    assert!(
        (crate::stl_volume(&output.stl) - 86.0 * 46.0 * output.stats.thickness_mm).abs() < 0.01
    );
    for width in [0.0, -1.0, f64::NAN, f64::INFINITY, 2000.0] {
        shapes.width_mm = Some(width);
        assert!(build(&shapes, 2.0, &p).is_err(), "{width}");
    }
    shapes.width_mm = None;
    assert!(build(&shapes, 2.0, &p).is_err());
}

#[test]
fn physical_artwork_width_keeps_artwork_scale() {
    let mask: Vec<bool> = (0..100 * 50)
        .map(|i| (20..40).contains(&(i % 100)) && (10..30).contains(&(i / 100)))
        .collect();
    let mut shapes = trace(
        &mask,
        100,
        50,
        &TraceParams {
            smooth_px: 0.0,
            corner_deg: 60.0,
            tolerance_px: 0.4,
            min_area_px: 1.0,
        },
    );
    let p = Params {
        width_mm: 120.0,
        margin_mm: 3.0,
        ..Params::default()
    };
    shapes.width_mm = Some(80.0);
    let physical = build(&shapes, 2.0, &p).unwrap();
    shapes.width_mm = None;
    let legacy = build(
        &shapes,
        2.0,
        &Params {
            width_mm: 86.0,
            ..p
        },
    )
    .unwrap();
    assert_eq!(physical.stats.width_mm, legacy.stats.width_mm);
    assert_eq!(physical.stats.height_mm, legacy.stats.height_mm);
    assert!((crate::stl_volume(&physical.stl) - crate::stl_volume(&legacy.stl)).abs() < 0.001);
}

#[test]
fn hairlines_along_a_bare_plate_side_do_not_join_parts() {
    let rect =
        |x0: f64, y0: f64, x1: f64, y1: f64| to_int(&[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
    let plate = rect(0.0, 0.0, 100.0, 50.0);
    let blocks = vec![
        vec![rect(5.0, 0.0, 45.0, 45.0)],
        vec![rect(55.0, 0.0, 95.0, 45.0)],
    ];
    let joined = |strip: Vec<IntPoint<i32>>| {
        blocks
            .as_slice()
            .overlay(&[strip], OverlayRule::Union, FillRule::NonZero)
    };
    let side = joined(rect(44.0, 0.0, 56.0, 0.1));
    assert_eq!(side.len(), 1);
    assert_eq!(drop_edge_strips(&side, &plate, 0.4).len(), 2);
    // thin art away from the sides is left alone
    let inside = joined(rect(44.0, 25.0, 56.0, 25.1));
    assert_eq!(drop_edge_strips(&inside, &plate, 0.4).len(), 1);
}
