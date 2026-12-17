//! Physical, periodic vector patterns. Coordinates are millimetres, with y down.
//! `angle` is in degrees; phase translates the pattern in its unrotated axes.
//! Curves are flattened to at most 0.01 mm deviation from their centreline.
//! The six catalogue designs that use raster `decorate` have no vector equivalent.

use crate::lattice;
use i_triangle::i_overlay::core::fill_rule::FillRule;
use i_triangle::i_overlay::core::overlay_rule::OverlayRule;
use i_triangle::i_overlay::float::single::SingleFloatOverlay;
use i_triangle::i_overlay::mesh::float::stroke::offset::StrokeOffset;
use i_triangle::i_overlay::mesh::float::style::{LineCap, LineJoin, StrokeStyle};
use std::f64::consts::PI;

pub struct Pattern {
    pub kind: String,
    pub cell_mm: f64,
    pub member_mm: f64,
    pub angle: f64,
    pub phase_x_mm: f64,
    pub phase_y_mm: f64,
}

pub const KINDS: &[&str] = &[
    "lines",
    "dots",
    "crosshatch",
    "checker",
    "hexagon",
    "square",
    "rhombus",
    "enhanced rhombus I",
    "enhanced rhombus II",
    "triangle",
    "kagome",
    "octagon",
    "dodecagon",
    "circle",
    "petal nested circle",
    "petal-shaped",
    "C-shaped circle",
    "six-arc",
    "quadri-arc",
    "re-entrant hexagon",
    "double arrowhead",
    "star-shaped",
    "star-triangular",
    "star-arrowhead",
    "re-entrant star-shaped",
    "missing rib",
    "trichiral",
    "tetrachiral",
    "hexachiral",
    "anti-trichiral",
    "anti-tetrachiral",
    "re-entrant anti-trichiral",
    "bio-inspired re-entrant",
    "hexachiral II",
    "cross-shaped I",
    "cross-shaped II",
    "rotating triangle",
    "rotating quadrangle",
    "sheet with oval openings",
    "hierarchical self-similar hexagon",
    "hierarchical triangle",
    "hierarchical square",
    "hierarchical spiderweb",
    "pomelo peel inspired",
    "horseshoe-shaped",
    "hierarchical chiral",
    "hierarchical vertex-based hexagon",
    "curved hexagon",
    "curved re-entrant hexagon",
    "curved rhombus",
    "curved rectangle",
];

type Point = [f64; 2];
type Shapes = Vec<Vec<Vec<Point>>>;
const MAX_VERTICES: usize = 500_000;
const MAX_TILES: f64 = 20_000.0;

fn rectangle(x0: f64, y0: f64, x1: f64, y1: f64) -> Vec<Point> {
    vec![[x0, y0], [x0, y1], [x1, y1], [x1, y0]]
}

/// Return unioned polygons (outer contour followed by holes), clipped to the image rectangle.
/// `member_mm` is the line width, dot diameter, or checker square side; checker cells repeat
/// every two pitches. Pattern phase is periodic and measured in the local, unrotated frame.
pub fn generate(p: &Pattern, width_mm: f64, height_mm: f64) -> Result<Shapes, String> {
    if ![
        p.cell_mm,
        p.member_mm,
        p.angle,
        p.phase_x_mm,
        p.phase_y_mm,
        width_mm,
        height_mm,
    ]
    .iter()
    .all(|v| v.is_finite())
        || p.cell_mm <= 0.0
        || p.member_mm <= 0.0
        || width_mm <= 0.0
        || height_mm <= 0.0
    {
        return Err(
            "pattern dimensions and member width must be positive and all parameters finite".into(),
        );
    }
    if p.member_mm > p.cell_mm {
        return Err("member width must not exceed the cell pitch".into());
    }
    if [p.cell_mm, p.member_mm, width_mm, height_mm]
        .iter()
        .any(|&v| !(1e-6..=1e6).contains(&v))
    {
        return Err("pattern dimensions must be between 0.000001 and 1000000 mm".into());
    }
    if width_mm.max(height_mm).max(p.cell_mm)
        / p.member_mm.min(p.cell_mm).min(width_mm).min(height_mm)
        > 1e7
    {
        return Err("pattern dimensions exceed vector precision limits".into());
    }
    if !KINDS.contains(&p.kind.as_str()) {
        if lattice::LATTICES.contains(&p.kind.as_str()) {
            return Err(format!(
                "lattice '{}' uses raster decoration and is unsupported in vector output",
                p.kind
            ));
        }
        return Err(format!("unknown vector pattern '{}'", p.kind));
    }

    // The second derivative bounds for the catalogue's ellipses, sine waves and bent
    // segments are below 4*pi^2 in unit coordinates. Linear interpolation error is
    // bounded by max(|f''|)*step^2/8.
    let n = (PI * (p.cell_mm / 0.02).sqrt()).ceil().max(12.0);
    if n > 4096.0 {
        return Err("curve tessellation exceeds vector workload limit; decrease cell size or simplify the pattern".into());
    }
    let steps = n as usize;
    let mut base: Shapes = Vec::new();
    let mut period = [p.cell_mm, p.cell_mm];
    match p.kind.as_str() {
        "dots" => {
            period[1] *= 3.0_f64.sqrt();
            let r = p.member_mm / 2.0;
            for centre in [[0.0, 0.0], [p.cell_mm / 2.0, period[1] / 2.0]] {
                let circle = (0..steps)
                    .map(|i| {
                        let a = 2.0 * PI * i as f64 / steps as f64;
                        [centre[0] + r * a.cos(), centre[1] + r * a.sin()]
                    })
                    .collect();
                base.push(vec![circle]);
            }
        }
        "checker" => {
            period = [2.0 * p.cell_mm, 2.0 * p.cell_mm];
            for (x, y) in [(0.0, 0.0), (p.cell_mm, p.cell_mm)] {
                base.push(vec![rectangle(x, y, x + p.member_mm, y + p.member_mm)]);
            }
        }
        kind => {
            let paths = match kind {
                "lines" => vec![(vec![[0.0, 0.0], [0.0, 1.0]], false)],
                "crosshatch" => vec![
                    (vec![[0.0, 0.0], [0.0, 1.0]], false),
                    (vec![[0.0, 0.0], [1.0, 0.0]], false),
                ],
                _ => lattice::vector_paths(kind, steps)?,
            };
            // Square caps and bevel joins keep each member's transverse width exact.
            let style = StrokeStyle::new(p.member_mm)
                .start_cap(LineCap::Square)
                .end_cap(LineCap::Square)
                .line_join(LineJoin::Bevel);
            for (path, closed) in paths {
                let path: Vec<Point> = path
                    .iter()
                    .map(|q| [q[0] * p.cell_mm, q[1] * p.cell_mm])
                    .collect();
                base.extend(path.stroke(style.clone(), closed));
            }
        }
    }
    if base.is_empty() {
        return Err("pattern geometry vanished at the requested scale".into());
    }
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let mut base_vertices = 0usize;
    for q in base.iter().flatten().flatten() {
        bounds[0] = bounds[0].min(q[0]);
        bounds[1] = bounds[1].min(q[1]);
        bounds[2] = bounds[2].max(q[0]);
        bounds[3] = bounds[3].max(q[1]);
        base_vertices += 1;
    }
    let theta = p.angle.rem_euclid(360.0).to_radians();
    let (s, c) = theta.sin_cos();
    let phase = [
        p.phase_x_mm.rem_euclid(period[0]),
        p.phase_y_mm.rem_euclid(period[1]),
    ];
    let mut target = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for [x, y] in [
        [0.0, 0.0],
        [width_mm, 0.0],
        [width_mm, height_mm],
        [0.0, height_mm],
    ] {
        let u = c * x + s * y - phase[0];
        let v = -s * x + c * y - phase[1];
        target[0] = target[0].min(u);
        target[1] = target[1].min(v);
        target[2] = target[2].max(u);
        target[3] = target[3].max(v);
    }
    let x0 = ((target[0] - bounds[2]) / period[0]).ceil();
    let x1 = ((target[2] - bounds[0]) / period[0]).floor();
    let y0 = ((target[1] - bounds[3]) / period[1]).ceil();
    let y1 = ((target[3] - bounds[1]) / period[1]).floor();
    let tiles = (x1 - x0 + 1.0).max(0.0) * (y1 - y0 + 1.0).max(0.0);
    if !tiles.is_finite() || tiles > MAX_TILES {
        return Err("pattern exceeds vector geometry workload limit; increase cell size".into());
    }
    // The local-axis bounding box of a rotated plate contains large empty corners. Cull
    // cells whose rotated primitive bounds cannot touch the plate before budgeting them.
    let mut rotated_bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for [x, y] in [
        [bounds[0], bounds[1]],
        [bounds[0], bounds[3]],
        [bounds[2], bounds[1]],
        [bounds[2], bounds[3]],
    ] {
        let (x, y) = (c * x - s * y, s * x + c * y);
        rotated_bounds[0] = rotated_bounds[0].min(x);
        rotated_bounds[1] = rotated_bounds[1].min(y);
        rotated_bounds[2] = rotated_bounds[2].max(x);
        rotated_bounds[3] = rotated_bounds[3].max(y);
    }
    let mut candidates = Vec::new();
    for iy in y0 as i64..=y1 as i64 {
        for ix in x0 as i64..=x1 as i64 {
            let x = ix as f64 * period[0] + phase[0];
            let y = iy as f64 * period[1] + phase[1];
            let (x, y) = (c * x - s * y, s * x + c * y);
            if x + rotated_bounds[2] <= 0.0
                || y + rotated_bounds[3] <= 0.0
                || x + rotated_bounds[0] >= width_mm
                || y + rotated_bounds[1] >= height_mm
            {
                continue;
            }
            candidates.push((ix, iy));
        }
    }
    if candidates.len().saturating_mul(base_vertices) > MAX_VERTICES {
        return Err("pattern exceeds vector geometry workload limit; increase cell size".into());
    }
    let mut all: Shapes = Vec::with_capacity(candidates.len().saturating_mul(base.len()));
    for (ix, iy) in candidates {
        for shape in &base {
            all.push(
                shape
                    .iter()
                    .map(|contour| {
                        contour
                            .iter()
                            .map(|q| {
                                let x = q[0] + ix as f64 * period[0] + phase[0];
                                let y = q[1] + iy as f64 * period[1] + phase[1];
                                [c * x - s * y, s * x + c * y]
                            })
                            .collect()
                    })
                    .collect(),
            );
        }
    }
    if all.is_empty() {
        return Ok(Vec::new());
    }
    let clip = rectangle(0.0, 0.0, width_mm, height_mm);
    let mut result = all.overlay_as::<i64>(&clip, OverlayRule::Intersect, FillRule::NonZero);
    for q in result.iter_mut().flatten().flatten() {
        q[0] = q[0].clamp(0.0, width_mm);
        q[1] = q[1].clamp(0.0, height_mm);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pattern(kind: &str) -> Pattern {
        Pattern {
            kind: kind.into(),
            cell_mm: 10.0,
            member_mm: 2.0,
            angle: 0.0,
            phase_x_mm: 0.0,
            phase_y_mm: 0.0,
        }
    }

    fn area(shapes: &Shapes) -> f64 {
        shapes
            .iter()
            .map(|s| {
                s.iter()
                    .enumerate()
                    .map(|(i, c)| {
                        let a = (0..c.len())
                            .map(|j| {
                                let p = c[j];
                                let q = c[(j + 1) % c.len()];
                                p[0] * q[1] - q[0] * p[1]
                            })
                            .sum::<f64>()
                            .abs()
                            / 2.0;
                        if i == 0 {
                            a
                        } else {
                            -a
                        }
                    })
                    .sum::<f64>()
            })
            .sum()
    }

    #[test]
    fn physical_width_phase_rotation_and_clip() {
        let mut p = pattern("lines");
        p.phase_x_mm = 5.0;
        let shapes = generate(&p, 10.0, 10.0).unwrap();
        assert!((area(&shapes) - 20.0).abs() < 0.001);
        let xs: Vec<_> = shapes.iter().flatten().flatten().map(|q| q[0]).collect();
        assert!((xs.iter().copied().fold(f64::INFINITY, f64::min) - 4.0).abs() < 0.001);
        p.angle = 90.0;
        let rotated = generate(&p, 7.0, 10.0).unwrap();
        assert!((area(&rotated) - 14.0).abs() < 0.001);
        assert!(rotated
            .iter()
            .flatten()
            .flatten()
            .all(|q| q[0] >= 0.0 && q[0] <= 7.0 && q[1] >= 0.0 && q[1] <= 10.0));
    }

    #[test]
    fn reentrant_uses_sloped_native_members_and_repeats() {
        let p = pattern("re-entrant hexagon");
        let shapes = generate(&p, 10.0, 10.0).unwrap();
        assert!(shapes.iter().flatten().any(|c| (0..c.len()).any(|i| {
            let a = c[i];
            let b = c[(i + 1) % c.len()];
            (a[0] - b[0]).abs() > 0.1 && (a[1] - b[1]).abs() > 0.1
        })));
        let mut shifted = pattern("re-entrant hexagon");
        shifted.phase_x_mm = 10.0;
        assert!((area(&shapes) - area(&generate(&shifted, 10.0, 10.0).unwrap())).abs() < 0.001);
    }

    #[test]
    fn rejects_invalid_and_raster_only_designs() {
        let mut p = pattern("lines");
        p.member_mm = f64::NAN;
        assert!(generate(&p, 10.0, 10.0).is_err());
        p.member_mm = 2.0;
        assert!(generate(&p, 1e9, 1e9).is_err());
        p.kind = "hierarchical hexagon with kagome substructures".into();
        assert!(generate(&p, 10.0, 10.0).unwrap_err().contains("raster"));
    }

    #[test]
    fn catalogue_patterns_produce_clipped_geometry() {
        for &kind in KINDS {
            let shapes =
                generate(&pattern(kind), 11.0, 9.0).unwrap_or_else(|e| panic!("{kind}: {e}"));
            assert!(area(&shapes) > 0.01, "{kind} is empty");
            assert!(
                shapes.iter().flatten().flatten().all(|q| {
                    q[0].is_finite()
                        && q[1].is_finite()
                        && (0.0..=11.0).contains(&q[0])
                        && (0.0..=9.0).contains(&q[1])
                }),
                "{kind}"
            );
        }
    }

    #[test]
    fn dot_and_grid_boundaries_are_periodic() {
        let p = pattern("dots");
        let full = area(&generate(&p, 10.0, 10.0 * 3.0_f64.sqrt()).unwrap());
        assert!((full - 2.0 * PI).abs() < 0.08, "{full}");
        let shapes = generate(&pattern("square"), 20.0, 20.0).unwrap();
        assert!(
            shapes.iter().any(|s| s.len() > 1),
            "grid holes must survive union"
        );
    }

    #[test]
    fn default_rotated_hexagon_fits_a_full_artwork() {
        let mut p = pattern("hexagon");
        p.cell_mm = 2.5;
        p.member_mm = 0.6;
        p.angle = 45.0;
        let shapes = generate(&p, 184.0, 184.0).unwrap();
        let a = area(&shapes);
        assert!(a > 1.0 && a < 184.0 * 184.0);
        assert!(shapes.iter().any(|s| s.len() > 1));
        assert!(shapes
            .iter()
            .flatten()
            .flatten()
            .all(|q| { (0.0..=184.0).contains(&q[0]) && (0.0..=184.0).contains(&q[1]) }));

        p.kind = "curved hexagon".into();
        assert!(generate(&p, 184.0, 184.0)
            .unwrap_err()
            .contains("increase cell size"));
    }

    #[test]
    fn rotated_cell_culling_keeps_boundary_geometry() {
        for kind in ["hexagon", "dots", "lines"] {
            let mut p = pattern(kind);
            p.angle = 37.0;
            p.phase_x_mm = 3.2;
            p.phase_y_mm = -4.1;
            let direct = generate(&p, 13.0, 11.0).unwrap();
            let larger = generate(&p, 30.0, 30.0).unwrap();
            let clip = rectangle(0.0, 0.0, 13.0, 11.0);
            let cropped =
                larger.overlay_as::<i64>(&clip, OverlayRule::Intersect, FillRule::NonZero);
            let missing =
                direct.overlay_as::<i64>(&cropped, OverlayRule::Difference, FillRule::NonZero);
            let extra =
                cropped.overlay_as::<i64>(&direct, OverlayRule::Difference, FillRule::NonZero);
            assert!(area(&missing) + area(&extra) < 1e-5, "{kind}");
        }
    }
}
