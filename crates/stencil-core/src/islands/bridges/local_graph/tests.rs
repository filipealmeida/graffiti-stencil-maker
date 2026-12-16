use super::*;
use crate::{
    islands::{bridge_labelled, bridge_labelled_validated},
    tile_bridge::BridgeSpacing,
};

#[test]
fn wavefront_connects_neighbouring_pieces_without_fallback() {
    let (w, h) = (70, 30);
    let label: Vec<u32> = (0..w * h)
        .map(|i| match i % w {
            0..=9 => 1,
            20..=29 => 2,
            40..=49 => 3,
            _ => 0,
        })
        .collect();
    let original: Vec<_> = label.iter().map(|&l| l > 0).collect();
    let mut grid = Grid {
        w,
        h,
        m: original.clone(),
    };
    let mut rise = vec![f32::NAN; label.len()];
    let mut planner = Planner {
        w,
        h,
        label: &label,
        radius: 2,
        contact: 0,
        avoid: None,
        blocked: vec![false; label.len()],
        edge: None,
        attachments: vec![vec![]; 4],
        groups: (0..4).collect(),
        centres: vec![[0.0, 0.0], [4.5, 14.5], [24.5, 14.5], [44.5, 14.5]],
        links: Vec::new(),
        plan: super::super::BridgePlan {
            frame: 1,
            directions: vec![vec![]; 4],
            ..Default::default()
        },
        min_angle: 0.0,
        aligned: false,
        footprints: Vec::new(),
        record_footprints: false,
        endpoint_validator: None,
        on_add: None,
    };
    let gap = Gap {
        ends: [2, 1],
        axis: [[20.0, 10.0], [9.0, 10.0]],
        cost: 0.0,
    };
    let direction = planner.direction(&gap.link(&planner), 0);
    assert!((direction[0] - direction[1]).abs() < 1e-9);
    assert!(direction[0] < -0.7);
    let mut boundaries = vec![Vec::new(); 4];
    for (i, &l) in label.iter().enumerate() {
        let x = i % w;
        if l > 0 && (x == 0 || x + 1 == w || label[i - 1] == 0 || label[i + 1] == 0) {
            boundaries[l as usize].push(i);
        }
    }
    plan(
        &mut planner,
        &mut grid,
        &original,
        &mut rise,
        &boundaries,
        &|_| 100.0,
        &[],
        false,
    );
    assert!(planner.supported(2));
    assert!(planner.supported(3));
    assert_eq!(planner.plan.paths.len(), 2);
}

#[test]
fn branch_to_a_bridge_preserves_its_shared_bottleneck() {
    let (w, h) = (60, 60);
    let label: Vec<u32> = (0..w * h)
        .map(|i| {
            let (x, y) = (i % w, i / w);
            if x < 5 {
                1
            } else if (50..55).contains(&x) && (20..30).contains(&y) {
                2
            } else if (25..30).contains(&x) && (40..45).contains(&y) {
                3
            } else {
                0
            }
        })
        .collect();
    let original: Vec<_> = label.iter().map(|&l| l > 0).collect();
    let avoid: Vec<_> = (0..label.len())
        .map(|i| i % w >= 5 && (30..40).contains(&(i / w)))
        .collect();
    let mut grid = Grid {
        w,
        h,
        m: original.clone(),
    };
    let mut rise = vec![f32::NAN; label.len()];
    let saw_junction = std::cell::Cell::new(false);
    let validate = |ends: [usize; 2], _| {
        saw_junction.set(saw_junction.get() || ends[1] == usize::MAX);
        true
    };
    let mut planner = Planner {
        w,
        h,
        label: &label,
        radius: 2,
        contact: 0,
        avoid: Some(&avoid),
        blocked: vec![false; label.len()],
        edge: None,
        attachments: vec![vec![]; 4],
        groups: (0..4).collect(),
        centres: vec![[0.0, 0.0], [2.0, 30.0], [52.0, 24.5], [27.0, 42.0]],
        links: Vec::new(),
        plan: super::super::BridgePlan {
            frame: 1,
            directions: vec![vec![]; 4],
            ..Default::default()
        },
        min_angle: 0.0,
        aligned: false,
        footprints: Vec::new(),
        record_footprints: true,
        endpoint_validator: Some(&validate),
        on_add: None,
    };
    let gap = Gap {
        ends: [1, 2],
        axis: [[4.0, 25.0], [50.0, 25.0]],
        cost: 46.0,
    };
    let link = gap.link(&planner);
    assert!(planner.valid(&link));
    planner.add(&mut grid, &original, &mut rise, link);
    let mut boundaries = vec![Vec::new(); 4];
    for (i, &l) in label.iter().enumerate() {
        if l == 3 {
            boundaries[3].push(i);
        }
    }
    let mut knots = Vec::new();
    connect_to_bridges(
        &mut planner,
        &mut grid,
        &original,
        &mut rise,
        &boundaries,
        &|_| 60.0,
        &[],
        &mut knots,
        1,
    );
    assert!(!planner.supported(3));
    assert!(grid
        .m
        .iter()
        .zip(&avoid)
        .all(|(&solid, &blocked)| !solid || !blocked));
    planner.avoid = None;
    connect_to_bridges(
        &mut planner,
        &mut grid,
        &original,
        &mut rise,
        &boundaries,
        &|_| 60.0,
        &[],
        &mut knots,
        2,
    );
    assert!(planner.supported(3));
    assert_eq!(planner.routes(3, 2).0, 1);
    assert!(saw_junction.get());
}

#[test]
fn second_pass_finds_a_landing_missed_by_the_first() {
    let (w, h) = (70, 85);
    let label: Vec<u32> = (0..w * h)
        .map(|i| {
            let (x, y) = (i % w, i / w);
            if x < 5 {
                1
            } else if (50..55).contains(&x) && (20..30).contains(&y) {
                2
            } else if (25..30).contains(&x) && (40..72).contains(&y) {
                3
            } else if (42..47).contains(&x) && (40..72).contains(&y) {
                4
            } else {
                0
            }
        })
        .collect();
    let original: Vec<_> = label.iter().map(|&l| l > 0).collect();
    let mut grid = Grid {
        w,
        h,
        m: original.clone(),
    };
    let mut rise = vec![f32::NAN; label.len()];
    let validate = |ends: [usize; 2], axis: [[f64; 2]; 2]| {
        ends[1] != usize::MAX || (axis[0][1] - 41.0).abs() < 1e-9
    };
    let mut planner = Planner {
        w,
        h,
        label: &label,
        radius: 2,
        contact: 0,
        avoid: None,
        blocked: vec![false; label.len()],
        edge: None,
        attachments: vec![vec![]; 5],
        groups: (0..5).collect(),
        centres: vec![
            [0.0, 0.0],
            [2.0, 42.0],
            [52.0, 24.5],
            [27.0, 55.5],
            [44.0, 55.5],
        ],
        links: Vec::new(),
        plan: super::super::BridgePlan {
            frame: 1,
            directions: vec![vec![]; 5],
            ..Default::default()
        },
        min_angle: 25.0,
        aligned: false,
        footprints: Vec::new(),
        record_footprints: true,
        endpoint_validator: Some(&validate),
        on_add: None,
    };
    let initial = Gap {
        ends: [1, 2],
        axis: [[4.0, 25.0], [50.0, 25.0]],
        cost: 46.0,
    }
    .link(&planner);
    assert!(planner.valid(&initial));
    planner.add(&mut grid, &original, &mut rise, initial);
    let mut boundaries = vec![Vec::new(); 5];
    boundaries[3] = (40..72).map(|y| y * w + 25).collect();
    let mut knots = Vec::new();
    connect_to_bridges(
        &mut planner,
        &mut grid,
        &original,
        &mut rise,
        &boundaries,
        &|_| 60.0,
        &[],
        &mut knots,
        1,
    );
    assert!(!planner.supported(3));
    connect_to_bridges(
        &mut planner,
        &mut grid,
        &original,
        &mut rise,
        &boundaries,
        &|_| 60.0,
        &[],
        &mut knots,
        2,
    );
    assert!(planner.supported(3));
    assert_eq!(planner.routes(3, 2).0, 1);
    boundaries[4] = (40..72).map(|y| y * w + 42).collect();
    connect_to_bridges(
        &mut planner,
        &mut grid,
        &original,
        &mut rise,
        &boundaries,
        &|_| 60.0,
        &[],
        &mut knots,
        3,
    );
    assert!(planner.supported(4));
    assert_eq!(planner.routes(3, 2).0, 1);
    assert_eq!(planner.routes(4, 2).0, 1);
}

#[test]
fn connects_neighbours_and_reinforces_shared_bottlenecks() {
    let (w, h) = (100, 100);
    let label: Vec<u32> = (0..w * h)
        .map(|i| match i % w {
            0..=19 => 1,
            30..=49 => 2,
            60..=79 => 3,
            _ => 0,
        })
        .collect();
    let mut grid = Grid {
        w,
        h,
        m: label.iter().map(|&l| l > 0).collect(),
    };
    let mut rise = vec![f32::NAN; label.len()];
    let phases = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let observed = phases.clone();
    crate::progress::set_hook(Some(std::rc::Rc::new(move |phase, _| {
        observed.borrow_mut().push(phase.to_string());
    })));
    let plan = bridge_labelled(
        &mut grid,
        &label,
        1,
        2,
        &mut rise,
        2,
        30.0,
        4.0,
        None,
        None,
        0,
        BridgeSpacing::LocalGraph,
    );
    crate::progress::set_hook(None);
    assert!(phases
        .borrow()
        .iter()
        .any(|phase| phase.contains("connecting to bridges")));
    assert_eq!(&plan.routes[2..], &[2, 2]);
    for directions in &plan.directions[2..] {
        for (i, a) in directions.iter().enumerate() {
            for b in &directions[i + 1..] {
                assert!(a[0] * b[0] + a[1] * b[1] <= 30f64.to_radians().cos() + 1e-9);
            }
        }
    }
}

#[test]
fn does_not_cross_connector_pockets() {
    let (w, h) = (60, 40);
    let label: Vec<u32> = (0..w * h)
        .map(|i| match i % w {
            0..=9 => 1,
            30..=39 => 2,
            _ => 0,
        })
        .collect();
    let avoid: Vec<_> = (0..label.len())
        .map(|i| (10..30).contains(&(i % w)))
        .collect();
    let mut grid = Grid {
        w,
        h,
        m: label.iter().map(|&l| l > 0).collect(),
    };
    let mut rise = vec![f32::NAN; label.len()];
    let phases = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let observed = phases.clone();
    crate::progress::set_hook(Some(std::rc::Rc::new(move |phase, _| {
        observed.borrow_mut().push(phase.to_string());
    })));
    let plan = bridge_labelled_validated(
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
        BridgeSpacing::LocalGraph,
        2,
        None,
        false,
        None,
    );
    crate::progress::set_hook(None);
    assert!(phases
        .borrow()
        .iter()
        .any(|phase| phase.contains("pass 2/2")));
    assert_eq!(plan.routes[2], 0);
    assert!(grid
        .m
        .iter()
        .zip(&avoid)
        .all(|(&solid, &blocked)| !solid || !blocked));
}
