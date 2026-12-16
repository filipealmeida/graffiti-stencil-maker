use super::*;
use crate::{
    islands::{bridge_labelled, BridgePlan},
    tile_bridge::BridgeSpacing,
};

#[test]
fn impossible_route_targets_never_relax_the_axis_angle() {
    let w = 61;
    let label: Vec<_> = (0..w * w)
        .map(|i| {
            let (x, y) = (i % w, i / w);
            if !(5..56).contains(&x) || !(5..56).contains(&y) {
                1
            } else if (24..37).contains(&x) && (24..37).contains(&y) {
                2
            } else {
                0
            }
        })
        .collect();
    let mut grid = Grid {
        w,
        h: w,
        m: label.iter().map(|&l| l > 0).collect(),
    };
    let mut rise = vec![f32::NAN; label.len()];
    let plan = bridge_labelled(
        &mut grid,
        &label,
        1,
        2,
        &mut rise,
        5,
        90.0,
        4.0,
        None,
        None,
        0,
        BridgeSpacing::AlmostGreedy,
    );
    assert_eq!(plan.routes[2], 4);
    assert_eq!(plan.directions[2].len(), 2);
    let [a, b] = [plan.directions[2][0], plan.directions[2][1]];
    assert!((a[0] * b[0] + a[1] * b[1]).abs() < 1e-9);
}

#[test]
fn line_strategy_connects_a_row_and_keeps_pockets_open() {
    let w = 100;
    let label: Vec<u32> = (0..w * 60)
        .map(|i| {
            let (x, y) = (i % w, i / w);
            if x < 8 {
                1
            } else if (24..36).contains(&y) {
                match x {
                    20..=29 => 2,
                    45..=54 => 3,
                    70..=79 => 4,
                    _ => 0,
                }
            } else {
                0
            }
        })
        .collect();
    for blocked in [false, true] {
        let avoid: Vec<_> = (0..label.len())
            .map(|i| blocked && (8..20).contains(&(i % w)))
            .collect();
        let mut grid = Grid {
            w,
            h: 60,
            m: label.iter().map(|&l| l > 0).collect(),
        };
        let mut rise = vec![f32::NAN; label.len()];
        let plan = bridge_labelled(
            &mut grid,
            &label,
            1,
            2,
            &mut rise,
            1,
            25.0,
            4.0,
            Some(&avoid),
            None,
            0,
            BridgeSpacing::AlmostGreedy,
        );
        assert_eq!(
            &plan.routes[2..],
            if blocked { &[0, 0, 0] } else { &[1, 1, 1] }
        );
        assert!(grid
            .m
            .iter()
            .zip(&avoid)
            .all(|(&solid, &pocket)| !solid || !pocket));
    }
}

#[test]
fn cleanup_uses_a_complete_line_and_preserves_shared_bottlenecks() {
    let w = 80;
    let label: Vec<u32> = (0..w * 80)
        .map(|i| {
            let (x, y) = (i % w, i / w);
            if x < 8 && (20..40).contains(&y) {
                1
            } else if (65..75).contains(&x) && (20..40).contains(&y) {
                2
            } else if (35..45).contains(&x) && (50..60).contains(&y) {
                3
            } else if (35..45).contains(&x) && (65..75).contains(&y) {
                4
            } else {
                0
            }
        })
        .collect();
    let original: Vec<_> = label.iter().map(|&l| l > 0).collect();
    let mut grid = Grid {
        w,
        h: 80,
        m: original.clone(),
    };
    let mut rise = vec![f32::NAN; label.len()];
    let mut planner = Planner {
        w,
        h: 80,
        label: &label,
        radius: 2,
        contact: 0,
        avoid: None,
        blocked: vec![false; label.len()],
        edge: None,
        attachments: vec![vec![]; 5],
        groups: (0..5).collect(),
        centres: vec![[0.0; 2]; 5],
        links: Vec::new(),
        plan: BridgePlan {
            frame: 1,
            directions: vec![vec![]; 5],
            ..Default::default()
        },
        min_angle: 25.0,
        aligned: true,
        footprints: Vec::new(),
        record_footprints: true,
        endpoint_validator: None,
        on_add: None,
    };
    let bridge = Gap {
        ends: [1, 2],
        axis: [[7.0, 30.0], [65.0, 30.0]],
        cost: 58.0,
    };
    let link = bridge.link(&planner);
    assert!(planner.valid(&link));
    planner.add(&mut grid, &original, &mut rise, link);
    let boundaries = vec![
        vec![],
        vec![],
        vec![],
        (35..45).map(|x| 50 * w + x).collect(),
        (35..45).map(|x| 65 * w + x).collect(),
    ];
    cleanup(
        &mut planner,
        &mut grid,
        &original,
        &mut rise,
        &[0.0, 0.0, 58.0, 25.0, 10.0],
        4.0,
        &boundaries,
        &[],
    );
    assert_eq!(planner.plan.paths.len(), 3);
    assert_eq!(planner.routes(4, 2).0, 1);
    assert_eq!(planner.routes(3, 2).0, 1);
    assert_eq!(planner.routes(2, 2).0, 1);
    assert_eq!(planner.plan.directions[3].len(), 1);
    let [a, b] = planner.plan.paths[1].axis.unwrap();
    assert!(planner.plan.paths[1..]
        .iter()
        .all(|p| p.axis.unwrap().iter().all(|at| {
            ((at[0] - a[0]) * (b[1] - a[1]) - (at[1] - a[1]) * (b[0] - a[0])).abs() < 1e-8
        })));
}
