use super::{BridgeParams, Mesh};
use i_triangle::i_overlay::core::fill_rule::FillRule;
use i_triangle::i_overlay::core::overlay_rule::OverlayRule;
use i_triangle::i_overlay::core::single::SingleIntOverlay;
use i_triangle::i_overlay::i_float::int::point::IntPoint;
use i_triangle::int::triangulatable::IntTriangulatable;
use std::collections::BTreeMap;

type Point = [f64; 2];
const UNITS_PER_MM: f64 = 10_000.0;

fn polygon(points: &[Point]) -> Vec<IntPoint> {
    points.iter().map(|p| int_point(*p)).collect()
}

fn int_point(p: Point) -> IntPoint {
    IntPoint::new(
        (p[0] * UNITS_PER_MM).round() as i32,
        (p[1] * UNITS_PER_MM).round() as i32,
    )
}

fn distance(a: Point, b: Point) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

fn append_ring(mesh: &mut Mesh, points: &[Point], z: f64) -> Vec<usize> {
    points
        .iter()
        .map(|&p| {
            let p = int_point(p);
            mesh.v
                .push([p.x as f64 / UNITS_PER_MM, p.y as f64 / UNITS_PER_MM, z]);
            mesh.v.len() - 1
        })
        .collect()
}

fn add_horizontal_face(
    mesh: &mut Mesh,
    points: &[Point],
    ids: &[usize],
    facing_up: bool,
) -> Result<(), String> {
    let contour = polygon(points);
    let region = contour.as_slice().overlay(
        &[] as &[Vec<IntPoint>],
        OverlayRule::Union,
        FillRule::NonZero,
    );
    let lookup: std::collections::HashMap<_, _> = contour
        .iter()
        .zip(ids)
        .map(|(p, &id)| ((p.x, p.y), id))
        .collect();
    for shape in region {
        let tri = shape.triangulate().into_triangulation::<u32>();
        for t in tri.indices.chunks(3) {
            let mut face = [0; 3];
            for k in 0..3 {
                let p = tri.points[t[k] as usize];
                face[k] = *lookup
                    .get(&(p.x, p.y))
                    .ok_or("bridge face triangulation introduced a new vertex")?;
            }
            let [a, b, c] = face.map(|i| mesh.v[i]);
            let cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            if (cross > 0.0) != facing_up {
                face.swap(1, 2);
            }
            mesh.t.push(face);
        }
    }
    Ok(())
}

fn orient_bridge(mesh: &mut Mesh, bp: &BridgeParams, reverse_profile: bool) {
    if !bp.flip {
        return;
    }
    for p in &mut mesh.v {
        p[2] = bp.plate_top - p[2];
    }
    for t in &mut mesh.t {
        t.swap(1, 2);
    }
    if reverse_profile {
        let (_, hi) = mesh.bounds();
        for p in &mut mesh.v {
            p[2] = hi[2] - p[2];
        }
        for t in &mut mesh.t {
            t.swap(1, 2);
        }
    }
}

fn build_chamfered_straight(
    line: &[Point],
    cell: f64,
    bp: &BridgeParams,
    bridge_bottom: u32,
    cap_start: u32,
    span_width: f64,
    end_width: f64,
    total: f64,
) -> Result<Mesh, String> {
    let [a, b] = [line[0], line[1]];
    let len = distance(a, b);
    if len < 1e-9 {
        return Err("bridge path contains a zero-length segment".into());
    }
    let dir = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    let width = |s: f64| (end_width - s.max(0.0).min((total - s).max(0.0))).max(span_width);
    let flare = (end_width - span_width).min(total * 0.5);
    let mut stations = vec![-cell, total + cell];
    if flare > 1e-8 {
        stations.extend([0.0, flare, total - flare, total]);
    }
    stations.sort_by(f64::total_cmp);
    stations.dedup_by(|a, b| (*a - *b).abs() < 1e-8);

    let point = |s: f64, side: f64, scale: f64| {
        let half = width(s) * scale * 0.5 * side;
        [
            a[0] + dir[0] * s - dir[1] * half,
            a[1] + dir[1] * s + dir[0] * half,
        ]
    };
    let outline = |scale: f64| {
        stations
            .iter()
            .map(|&s| point(s, -1.0, scale))
            .chain(stations.iter().rev().map(|&s| point(s, 1.0, scale)))
            .collect::<Vec<_>>()
    };
    let base_outline = outline(1.0);
    let bottom_z = bridge_bottom as f64 * bp.layer_height;
    let cap_base_z = cap_start as f64 * bp.layer_height;
    let mut mesh = Mesh::default();
    let bottom = append_ring(&mut mesh, &base_outline, bottom_z);
    let base_top = append_ring(&mut mesh, &base_outline, cap_base_z);
    let cap_base = base_top.clone();
    let ridge: Vec<usize> = stations
        .iter()
        .map(|&s| {
            let p = int_point([a[0] + dir[0] * s, a[1] + dir[1] * s]);
            mesh.v.push([
                p.x as f64 / UNITS_PER_MM,
                p.y as f64 / UNITS_PER_MM,
                bp.plate_top,
            ]);
            mesh.v.len() - 1
        })
        .collect();

    add_horizontal_face(&mut mesh, &base_outline, &bottom, false)?;
    for i in 0..bottom.len() {
        let j = (i + 1) % bottom.len();
        mesh.t.extend([
            [bottom[i], bottom[j], base_top[j]],
            [bottom[i], base_top[j], base_top[i]],
        ]);
    }

    let n = stations.len();
    for i in 0..n - 1 {
        mesh.t.extend([
            [cap_base[i], cap_base[i + 1], ridge[i + 1]],
            [cap_base[i], ridge[i + 1], ridge[i]],
        ]);
        let upper = 2 * n - 1 - i;
        let upper_next = 2 * n - 2 - i;
        mesh.t.extend([
            [cap_base[upper_next], cap_base[upper], ridge[i]],
            [cap_base[upper_next], ridge[i], ridge[i + 1]],
        ]);
    }
    mesh.t.push([cap_base[n - 1], cap_base[n], ridge[n - 1]]);
    mesh.t.push([cap_base[2 * n - 1], cap_base[0], ridge[0]]);

    orient_bridge(&mut mesh, bp, true);
    if !mesh.is_watertight() {
        return Err("straight bridge mesh failed watertight verification".into());
    }
    Ok(mesh)
}

/// Remove the sampling staircase, but retain real bends needed to route around obstacles.
fn simplify(points: &[Point], tolerance: f64, out: &mut Vec<Point>) {
    let (a, b) = (points[0], points[points.len() - 1]);
    let d = [b[0] - a[0], b[1] - a[1]];
    let length_sq = d[0] * d[0] + d[1] * d[1];
    let farthest = points
        .iter()
        .enumerate()
        .skip(1)
        .take(points.len() - 2)
        .map(|(i, &p)| {
            let t = if length_sq > 0.0 {
                ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / length_sq
            } else {
                0.0
            }
            .clamp(0.0, 1.0);
            (i, distance(p, [a[0] + t * d[0], a[1] + t * d[1]]))
        })
        .max_by(|a, b| a.1.total_cmp(&b.1));
    if let Some((i, _)) = farthest.filter(|(_, gap)| *gap > tolerance) {
        simplify(&points[..=i], tolerance, out);
        simplify(&points[i..], tolerance, out);
    } else {
        out.push(b);
    }
}

pub(super) fn build(
    path: &[usize],
    w: usize,
    origin: Point,
    cell: f64,
    bp: &BridgeParams,
    straight: bool,
) -> Result<Mesh, String> {
    let points: Vec<Point> = path
        .iter()
        .map(|&i| {
            [
                origin[0] + (i % w) as f64 * cell + cell * 0.5,
                origin[1] + (i / w) as f64 * cell + cell * 0.5,
            ]
        })
        .collect();
    if points.len() < 2 {
        return Err("bridge path has fewer than two endpoints".into());
    }
    let mut line = vec![points[0]];
    if straight {
        line.push(*points.last().unwrap());
    } else {
        simplify(&points, cell * 0.8, &mut line);
    }
    build_line(&line, cell, bp)
}

pub(super) fn build_axis(
    axis: [[f64; 2]; 2],
    origin: Point,
    cell: f64,
    bp: &BridgeParams,
) -> Result<Mesh, String> {
    let line = axis.map(|p| {
        [
            origin[0] + (p[0] + 0.5) * cell,
            origin[1] + (p[1] + 0.5) * cell,
        ]
    });
    build_line(&line, cell, bp)
}

fn build_line(line: &[Point], cell: f64, bp: &BridgeParams) -> Result<Mesh, String> {
    let total: f64 = line.windows(2).map(|p| distance(p[0], p[1])).sum();
    let span_width = bp.bridge_mm.max(cell);
    let end_width = if bp.min_contact_mm > 0.0 {
        bp.contact_cells(cell) as f64 * cell
    } else {
        span_width
    };
    let end_width = end_width.max(span_width);
    let layers = ((bp.plate_top / bp.layer_height).round() as u32).max(1);
    let base = bp.base_layers.min(layers);
    let raised = bp.raised && base > 1;
    let base_height_layers =
        crate::bridge_height_layers(bp.bridge_height_mm, bp.layer_height, layers);
    let cap_layers = crate::bridge_cap_layers(bp.bridge_height_mm, bp.layer_height, layers);
    let bridge_layers = base_height_layers + cap_layers;
    if bp.chamfered
        && (!bp.bridge_height_mm.is_finite()
            || bp.bridge_height_mm <= 0.0
            || bridge_layers > layers)
    {
        return Err("bridge profile height must not exceed the plate height".into());
    }
    let bridge_bottom = layers.saturating_sub(bridge_layers);
    let cap_start = bridge_bottom + base_height_layers;
    if bp.chamfered && raised && line.len() == 2 {
        return build_chamfered_straight(
            line,
            cell,
            bp,
            bridge_bottom,
            cap_start,
            span_width,
            end_width,
            total,
        );
    }
    let extension = cell;
    let width = |s: f64| (end_width - s.max(0.0).min((total - s).max(0.0))).max(span_width);
    let mut events: BTreeMap<u32, Vec<Vec<IntPoint>>> = BTreeMap::new();
    let mut offset = 0.0;
    for (segment, points) in line.windows(2).enumerate() {
        let (a, b) = (points[0], points[1]);
        let len = distance(a, b);
        if len < 1e-9 {
            return Err("bridge path contains a zero-length segment".into());
        }
        let dir = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
        let at = |s: f64, side: f64, scale: f64| {
            let half = width(offset + s) * scale * 0.5 * side;
            [
                a[0] + dir[0] * s - dir[1] * half,
                a[1] + dir[1] * s + dir[0] * half,
            ]
        };
        let from = if segment == 0 { -extension } else { 0.0 };
        let to = if segment + 2 == line.len() {
            len + extension
        } else {
            len
        };
        let mut cuts = vec![from, to];
        let flare = (end_width - span_width).min(total * 0.5);
        if flare > 1e-8 {
            for s in [0.0, flare, total - flare, total] {
                let local = s - offset;
                if local > from && local < to {
                    cuts.push(local);
                }
            }
        }
        if raised && !bp.easy && !bp.chamfered {
            for k in 1..base.saturating_sub(1) {
                let local = total * k as f64 / base.saturating_sub(1) as f64 - offset;
                if local > from && local < to {
                    cuts.push(local);
                }
            }
        }
        cuts.sort_by(f64::total_cmp);
        cuts.dedup_by(|a, b| (*a - *b).abs() < 1e-8);
        for cut in cuts.windows(2) {
            let add = |k: u32, scale: f64, events: &mut BTreeMap<u32, Vec<Vec<IntPoint>>>| {
                let poly = [
                    at(cut[0], -1.0, scale),
                    at(cut[1], -1.0, scale),
                    at(cut[1], 1.0, scale),
                    at(cut[0], 1.0, scale),
                ];
                events.entry(k).or_default().push(polygon(&poly));
            };
            if !raised {
                add(0, 1.0, &mut events);
            } else if bp.easy {
                add((base / 2).max(1), 1.0, &mut events);
            } else if bp.chamfered {
                for k in bridge_bottom..cap_start {
                    add(k, 1.0, &mut events);
                }
                for k in cap_start..layers {
                    let progress = (k - cap_start) as f64 / cap_layers as f64;
                    add(k, (1.0 - progress).max(1e-4), &mut events);
                }
            } else {
                let span_layers = base.saturating_sub(1).max(1);
                let k = (((offset + (cut[0] + cut[1]) * 0.5) / total * span_layers as f64).floor()
                    as u32
                    + 1)
                .clamp(1, base.saturating_sub(1));
                add(k, 1.0, &mut events);
            }
        }
        // Adjacent strips overlap at real bends, rather than meeting at an edge.
        if segment + 2 < line.len() {
            let k = if raised {
                if bp.easy {
                    (base / 2).max(1)
                } else if bp.chamfered {
                    bridge_bottom
                } else {
                    (((offset + len) / total * base.saturating_sub(1) as f64).ceil() + 1.0)
                        .clamp(1.0, (base - 1) as f64) as u32
                }
            } else {
                0
            };
            if bp.chamfered && raised {
                for layer in bridge_bottom..layers {
                    let scale = if layer < cap_start {
                        1.0
                    } else {
                        let progress = (layer - cap_start) as f64 / cap_layers as f64;
                        (1.0 - progress).max(1e-4)
                    };
                    let half = width(offset + len) * scale * 0.5;
                    events.entry(layer).or_default().push(polygon(&[
                        [b[0] - half, b[1] - half],
                        [b[0] + half, b[1] - half],
                        [b[0] + half, b[1] + half],
                        [b[0] - half, b[1] + half],
                    ]));
                }
            } else {
                let half = width(offset + len) * 0.5;
                events.entry(k).or_default().push(polygon(&[
                    [b[0] - half, b[1] - half],
                    [b[0] + half, b[1] - half],
                    [b[0] + half, b[1] + half],
                    [b[0] - half, b[1] + half],
                ]));
            }
        }
        offset += len;
    }
    let mut planes = Vec::new();
    let mut runs = Vec::new();
    let mut cumulative = Vec::new();
    for (k, polygons) in events {
        if bp.chamfered && raised {
            runs.push(polygons.as_slice().overlay(
                &[] as &[Vec<IntPoint>],
                OverlayRule::Union,
                FillRule::NonZero,
            ));
        } else {
            cumulative.extend(polygons);
            runs.push(cumulative.as_slice().overlay(
                &[] as &[Vec<IntPoint>],
                OverlayRule::Union,
                FillRule::NonZero,
            ));
        }
        planes.push(k as f64 * bp.layer_height);
    }
    planes.push(bp.plate_top);
    let mut mesh = crate::remesh::build(&planes, &runs);
    orient_bridge(&mut mesh, bp, bp.chamfered && raised);
    if !mesh.is_watertight() {
        return Err("straight bridge mesh failed watertight verification".into());
    }
    Ok(mesh)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn diagonal(steps: usize) -> Vec<usize> {
        let w = 512;
        let (mut x, mut y) = (10, 10);
        let mut path = vec![y * w + x];
        for _ in 0..steps {
            x += 1;
            path.push(y * w + x);
            y += 1;
            path.push(y * w + x);
        }
        path
    }

    #[test]
    fn diagonal_spans_have_two_straight_sides_not_pixel_stairs() {
        for steps in [20, 200] {
            for flip in [false, true] {
                for raised in [false, true] {
                    for easy in [false, true] {
                        let bp = BridgeParams {
                            bridge_mm: 2.0,
                            plate_top: 8.2,
                            base_layers: 40,
                            flip,
                            raised,
                            easy,
                            ..Default::default()
                        };
                        let mesh = build(&diagonal(steps), 512, [0.0; 2], 0.5, &bp, false).unwrap();
                        assert!(mesh.is_watertight());
                        assert!(mesh.volume() > 0.0);
                        // All vertices must lie on one of the two exact side planes.
                        // A raster staircase has many different normal projections.
                        for p in &mesh.v {
                            let normal = (p[1] - p[0]) / 2f64.sqrt();
                            assert!(
                                (normal.abs() - 1.0).abs() < 0.00015,
                                "non-straight edge at {p:?}"
                            );
                        }
                        if !raised || easy {
                            assert_eq!(
                                mesh.t.len(),
                                12,
                                "flat spans must not get more triangles when longer"
                            );
                        }
                        let low = if raised {
                            if easy {
                                4.0
                            } else {
                                0.2
                            }
                        } else {
                            0.0
                        };
                        let (lo, hi) = mesh.bounds();
                        assert!((lo[2] - if flip { 0.0 } else { low }).abs() < 1e-6);
                        assert!((hi[2] - if flip { 8.2 - low } else { 8.2 }).abs() < 1e-6);
                    }
                }
            }
        }
    }

    #[test]
    fn chamfered_bridge_tapers_from_its_full_width_perimeter() {
        let bp = BridgeParams {
            bridge_mm: 2.0,
            plate_top: 8.2,
            base_layers: 40,
            raised: true,
            easy: false,
            chamfered: true,
            bridge_height_mm: 2.0,
            layer_height: 0.2,
            ..Default::default()
        };
        let mesh = build(&diagonal(20), 512, [0.0; 2], 0.5, &bp, false).unwrap();
        assert!(mesh.is_watertight());
        let (lo, hi) = mesh.bounds();
        assert!((lo[2] - 5.2).abs() < 1e-6);
        assert!((hi[2] - 8.2).abs() < 1e-6);
        let width_at = |mesh: &Mesh, z: f64| {
            let mut sides = Vec::new();
            for triangle in &mesh.t {
                for (i, j) in [(0, 1), (1, 2), (2, 0)] {
                    let (a, b) = (mesh.v[triangle[i]], mesh.v[triangle[j]]);
                    if (z - a[2]) * (z - b[2]) > 0.0 || (a[2] - b[2]).abs() < 1e-9 {
                        continue;
                    }
                    let t = (z - a[2]) / (b[2] - a[2]);
                    sides.push(
                        (a[1] + t * (b[1] - a[1]) - a[0] - t * (b[0] - a[0])) / 2.0_f64.sqrt(),
                    );
                }
            }
            sides.iter().copied().fold(f64::NEG_INFINITY, f64::max)
                - sides.iter().copied().fold(f64::INFINITY, f64::min)
        };
        assert!((width_at(&mesh, 5.3) - 2.0).abs() < 1e-3);
        assert!((width_at(&mesh, 7.1) - 2.0).abs() < 1e-3);
        assert!((width_at(&mesh, 7.3) - 1.8).abs() < 1e-3);
        assert!((width_at(&mesh, 8.1) - 0.2).abs() < 1e-3);
        assert!(width_at(&mesh, 8.2).abs() < 1e-3);

        let flipped_bp = BridgeParams { flip: true, ..bp };
        let flipped = build(&diagonal(20), 512, [0.0; 2], 0.5, &flipped_bp, false).unwrap();
        assert!(flipped.is_watertight());
        let (lo, hi) = flipped.bounds();
        assert!(lo[2].abs() < 1e-6);
        assert!((hi[2] - 3.0).abs() < 1e-6);
        assert!((width_at(&flipped, 0.1) - 2.0).abs() < 1e-3);
        assert!((width_at(&flipped, 1.9) - 2.0).abs() < 1e-3);
        assert!((width_at(&flipped, 2.1) - 1.8).abs() < 1e-3);
        assert!((width_at(&flipped, 2.9) - 0.2).abs() < 1e-3);
        let tip_width = width_at(&flipped, 2.999);
        assert!(tip_width.is_finite() && tip_width < 1e-2);
    }

    #[test]
    fn chamfered_axis_meshes_are_watertight_for_project_settings() {
        let bp = BridgeParams {
            bridge_mm: 2.0,
            min_contact_mm: 0.4,
            plate_top: 10.0,
            base_layers: 50,
            raised: true,
            easy: false,
            chamfered: true,
            bridge_height_mm: 1.0,
            layer_height: 0.2,
            flip: true,
            ..Default::default()
        };
        for n in 0..72 {
            let angle = n as f64 * std::f64::consts::TAU / 72.0;
            for length in [4.0, 8.0, 20.0, 100.0] {
                let axis = [
                    [20.0, 30.0],
                    [20.0 + angle.cos() * length, 30.0 + angle.sin() * length],
                ];
                let mesh = build_axis(axis, [0.0; 2], 0.213, &bp)
                    .unwrap_or_else(|e| panic!("axis {axis:?}, cell 0.213: {e}"));
                assert!(mesh.volume() > 0.0, "axis {axis:?} has invalid winding");
            }
        }
    }

    #[test]
    fn aligned_gap_meshes_share_the_exact_axis_not_rounded_cell_endpoints() {
        let bp = BridgeParams {
            bridge_mm: 2.0,
            raised: false,
            plate_top: 5.0,
            ..Default::default()
        };
        let direction = [0.8, 0.6];
        let origin = [12.0, -4.0];
        let cell = 0.5;
        let anchor = [3.25, 7.5];
        let physical = [
            origin[0] + (anchor[0] + 0.5) * cell,
            origin[1] + (anchor[1] + 0.5) * cell,
        ];
        for [start, end] in [[0.0, 12.0], [28.0, 49.0], [65.0, 100.0]] {
            let axis =
                [start, end].map(|s| [anchor[0] + s * direction[0], anchor[1] + s * direction[1]]);
            let mesh = build_axis(axis, origin, cell, &bp).unwrap();
            assert!(mesh.is_watertight());
            assert_eq!(mesh.t.len(), 12);
            for p in &mesh.v {
                let normal =
                    -(p[0] - physical[0]) * direction[1] + (p[1] - physical[1]) * direction[0];
                assert!((normal.abs() - 1.0).abs() < 0.00015, "{p:?}");
            }
        }
    }

    #[test]
    fn simplification_preserves_real_obstacle_avoiding_bends() {
        let points = [[0.0, 0.0], [1.0, 0.0], [2.0, 0.0], [2.0, 1.0], [2.0, 2.0]];
        let mut line = vec![points[0]];
        simplify(&points, 0.4, &mut line);
        assert_eq!(line, vec![[0.0, 0.0], [2.0, 0.0], [2.0, 2.0]]);
        let path = [0, 1, 2, 12, 22];
        for easy in [false, true] {
            let bp = BridgeParams {
                bridge_mm: 0.5,
                plate_top: 4.0,
                base_layers: 20,
                easy,
                ..Default::default()
            };
            let mesh = build(&path, 10, [0.0; 2], 0.5, &bp, false).unwrap();
            assert!(mesh.is_watertight());
            assert!(mesh.volume() > 0.0);
        }
    }

    #[test]
    fn sampled_rays_export_as_single_straight_strips_at_every_planned_angle() {
        let bp = BridgeParams {
            bridge_mm: 2.0,
            plate_top: 4.0,
            raised: false,
            ..Default::default()
        };
        for n in 0..72 {
            let angle = n as f64 * std::f64::consts::TAU / 72.0;
            let (dx, dy) = (angle.cos(), angle.sin());
            for reach in [5.0, 20.0, 100.0] {
                let (mut x, mut y) = (256i64, 256i64);
                let (mut tx, mut ty) = (0.5 / dx.abs(), 0.5 / dy.abs());
                let mut path = vec![(y * 512 + x) as usize];
                while tx.min(ty) < reach {
                    if tx <= ty {
                        x += if dx >= 0.0 { 1 } else { -1 };
                        tx += 1.0 / dx.abs();
                    } else {
                        y += if dy >= 0.0 { 1 } else { -1 };
                        ty += 1.0 / dy.abs();
                    }
                    path.push((y * 512 + x) as usize);
                }
                let mesh = build(&path, 512, [0.0; 2], 0.5, &bp, true).unwrap();
                assert_eq!(
                    mesh.t.len(),
                    12,
                    "ray at {angle} radians with reach {reach} was not straightened"
                );
            }
        }
    }

    #[test]
    fn reinforced_diagonal_spans_keep_a_straight_constant_width_middle() {
        let bp = BridgeParams {
            bridge_mm: 2.0,
            min_contact_mm: 3.0,
            plate_top: 8.2,
            base_layers: 40,
            ..Default::default()
        };
        let mesh = build(&diagonal(80), 512, [0.0; 2], 0.5, &bp, false).unwrap();
        assert!(mesh.is_watertight());
        for t in &mesh.t {
            for j in 0..3 {
                let (a, b) = (mesh.v[t[j]], mesh.v[t[(j + 1) % 3]]);
                let (sa, sb) = (a[0] + a[1], b[0] + b[1]);
                if (sa > 50.0) != (sb > 50.0) {
                    let f = (50.0 - sa) / (sb - sa);
                    let normal = (a[1] - a[0] + f * (b[1] - a[1] - b[0] + a[0])) / 2f64.sqrt();
                    assert!(
                        normal.abs() <= 1.0 + 0.00015,
                        "middle of bridge widened: {normal}"
                    );
                }
            }
        }
    }
}
