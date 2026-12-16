use crate::{mesh::Mesh, tile_bridge::components};
use std::collections::{BTreeMap, HashMap};

type Point = [f64; 2];
type Segment = [Point; 2];
const EPS: f64 = 1e-5;

#[derive(Default)]
pub(super) struct Contacts {
    pub widths: Vec<f64>,
    pub counts: Vec<(usize, usize)>,
    pub routes: Vec<(usize, usize)>,
}

impl Contacts {
    pub fn weak(&self, target: f64) -> usize {
        self.widths.iter().filter(|&&w| w + EPS < target).count()
    }

    pub fn minimum(&self) -> Option<f64> {
        self.widths.iter().copied().reduce(f64::min)
    }
}

fn cross(a: Point, b: Point) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

fn length(a: Point) -> f64 {
    a[0].hypot(a[1])
}

fn bounds(edges: &[Segment]) -> ([f64; 2], [f64; 2]) {
    let mut low = [f64::MAX; 2];
    let mut high = [f64::MIN; 2];
    for p in edges.iter().flatten() {
        for axis in 0..2 {
            low[axis] = low[axis].min(p[axis]);
            high[axis] = high[axis].max(p[axis]);
        }
    }
    (low, high)
}

fn overlaps(a: ([f64; 2], [f64; 2]), b: ([f64; 2], [f64; 2])) -> bool {
    (0..2).all(|axis| a.0[axis] <= b.1[axis] + EPS && b.0[axis] <= a.1[axis] + EPS)
}

fn slice(m: &Mesh, labels: &[usize], z: f64) -> BTreeMap<usize, Vec<Segment>> {
    let mut out: BTreeMap<usize, Vec<Segment>> = BTreeMap::new();
    for (t, &label) in m.t.iter().zip(labels) {
        let p = t.map(|i| m.v[i]);
        let mut hits = Vec::new();
        for i in 0..3 {
            let (a, b) = (p[i], p[(i + 1) % 3]);
            if (a[2] > z) != (b[2] > z) {
                let f = (z - a[2]) / (b[2] - a[2]);
                hits.push([a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]);
            }
        }
        if hits.len() == 2 && length(sub(hits[0], hits[1])) > EPS {
            out.entry(label).or_default().push([hits[0], hits[1]]);
        }
    }
    out
}

struct BoundaryIndex<'a> {
    edges: &'a [Segment],
    bins: Vec<Vec<usize>>,
    low: f64,
    high: f64,
    margin: f64,
}

impl<'a> BoundaryIndex<'a> {
    fn new(edges: &'a [Segment]) -> Self {
        let (low, high) = bounds(edges);
        let mut index = Self {
            edges,
            bins: vec![Vec::new(); (edges.len() / 32).clamp(1, 256)],
            low: low[1],
            high: high[1],
            margin: edges
                .iter()
                .map(|&[a, b]| (a[0] - b[0]).abs().max((a[1] - b[1]).abs()))
                .fold(1.0, f64::max)
                * EPS,
        };
        for (i, edge) in edges.iter().enumerate() {
            let a = index.bin(edge[0][1].min(edge[1][1]));
            let b = index.bin(edge[0][1].max(edge[1][1]));
            for bin in &mut index.bins[a..=b] {
                bin.push(i);
            }
        }
        index
    }

    fn bin(&self, y: f64) -> usize {
        (((y - self.low) / (self.high - self.low).max(EPS) * self.bins.len() as f64) as usize)
            .min(self.bins.len() - 1)
    }

    fn inside(&self, p: Point) -> bool {
        if p[1] < self.low || p[1] > self.high {
            return false;
        }
        self.bins[self.bin(p[1])].iter().fold(false, |odd, &i| {
            let [a, b] = self.edges[i];
            odd ^ ((a[1] > p[1]) != (b[1] > p[1])
                && p[0] < a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]))
        })
    }
}

fn covered([a, b]: Segment, index: &BoundaryIndex<'_>) -> Vec<Segment> {
    let d = sub(b, a);
    let mut cuts = vec![0.0, 1.0];
    let low = a[1].min(b[1]);
    let high = a[1].max(b[1]);
    if high < index.low - index.margin || low > index.high + index.margin {
        return Vec::new();
    }
    let first = index.bin(low - index.margin);
    let last = index.bin(high + index.margin);
    for &i in index.bins[first..=last].iter().flatten() {
        let [c, e] = index.edges[i];
        let margin = (c[0] - e[0]).abs().max((c[1] - e[1]).abs()).max(1.0) * EPS;
        if c[0].min(e[0]) > a[0].max(b[0]) + margin
            || c[0].max(e[0]) < a[0].min(b[0]) - margin
            || c[1].min(e[1]) > high + margin
            || c[1].max(e[1]) < low - margin
        {
            continue;
        }
        let v = sub(e, c);
        let den = cross(d, v);
        if den.abs() < 1e-12 {
            continue;
        }
        let t = cross(sub(c, a), v) / den;
        let u = cross(sub(c, a), d) / den;
        if (0.0..=1.0).contains(&t) && (-EPS..=1.0 + EPS).contains(&u) {
            cuts.push(t);
        }
    }
    cuts.sort_by(f64::total_cmp);
    cuts.dedup_by(|a, b| (*a - *b).abs() < 1e-10);
    let at = |t: f64| [a[0] + t * d[0], a[1] + t * d[1]];
    cuts.windows(2)
        .filter(|t| index.inside(at((t[0] + t[1]) * 0.5)))
        .map(|t| [at(t[0]), at(t[1])])
        .filter(|s| length(sub(s[0], s[1])) > EPS)
        .collect()
}

fn patches(segments: Vec<Segment>) -> Vec<Vec<Point>> {
    let key = |p: Point| ((p[0] / EPS).round() as i64, (p[1] / EPS).round() as i64);
    let mut ends: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    for (i, segment) in segments.iter().enumerate() {
        for &p in segment {
            ends.entry(key(p)).or_default().push(i);
        }
    }
    let mut seen = vec![false; segments.len()];
    let mut patches = Vec::new();
    for start in 0..segments.len() {
        if seen[start] {
            continue;
        }
        seen[start] = true;
        let mut stack = vec![start];
        let mut points = Vec::new();
        while let Some(i) = stack.pop() {
            for &p in &segments[i] {
                points.push(p);
                let (x, y) = key(p);
                for dx in -1..=1 {
                    for dy in -1..=1 {
                        for &j in ends.get(&(x + dx, y + dy)).into_iter().flatten() {
                            if !seen[j] && segments[j].iter().any(|&q| length(sub(p, q)) < EPS) {
                                seen[j] = true;
                                stack.push(j);
                            }
                        }
                    }
                }
            }
        }
        patches.push(points);
    }
    patches
}

fn narrowest_patch(segments: Vec<Segment>) -> Option<f64> {
    let mut minimum: Option<f64> = None;
    for mut points in patches(segments) {
        // Projected span avoids counting a jagged staircase as a wide attachment.
        points.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
        points.dedup();
        let mut hull: Vec<Point> = Vec::new();
        for &p in &points {
            while hull.len() >= 2
                && cross(
                    sub(hull[hull.len() - 1], hull[hull.len() - 2]),
                    sub(p, hull[hull.len() - 1]),
                ) <= 0.0
            {
                hull.pop();
            }
            hull.push(p);
        }
        let lower = hull.len();
        for &p in points.iter().rev().skip(1) {
            while hull.len() > lower
                && cross(
                    sub(hull[hull.len() - 1], hull[hull.len() - 2]),
                    sub(p, hull[hull.len() - 1]),
                ) <= 0.0
            {
                hull.pop();
            }
            hull.push(p);
        }
        let mut span: f64 = 0.0;
        for &a in &hull {
            for &b in &hull {
                span = span.max(length(sub(a, b)));
            }
        }
        minimum = Some(minimum.map_or(span, |v| v.min(span)));
    }
    minimum
}

/// Measure contiguous original-solid/bridge contacts after clipping. Sample both ends and the middle
/// of every mesh-height interval and every printed layer; do not infer strength from vertex connectivity.
pub(super) fn measure(original: &Mesh, bridge: &Mesh, layer: f64) -> Contacts {
    if bridge.t.is_empty() {
        return Contacts::default();
    }
    let (_, original_labels) = components(original);
    let (_, bridge_labels) = components(bridge);
    let (lo, hi) = bridge.bounds();
    let mut heights: Vec<f64> = original
        .v
        .iter()
        .chain(&bridge.v)
        .map(|v| v[2])
        .filter(|&z| z >= lo[2] && z <= hi[2])
        .collect();
    for k in (lo[2] / layer).floor() as i64..=(hi[2] / layer).ceil() as i64 {
        let z = k as f64 * layer;
        if z >= lo[2] && z <= hi[2] {
            heights.push(z);
        }
    }
    heights.sort_by(f64::total_cmp);
    heights.dedup_by(|a, b| (*a - *b).abs() < EPS);
    let mut widths: BTreeMap<(usize, usize), f64> = BTreeMap::new();
    for band in heights.windows(2).filter(|b| b[1] - b[0] > EPS) {
        for fraction in [0.001, 0.5, 0.999] {
            let z = band[0] + fraction * (band[1] - band[0]);
            let solids = slice(original, &original_labels, z);
            let bridges = slice(bridge, &bridge_labels, z);
            let solid_bounds: BTreeMap<_, _> = solids
                .iter()
                .map(|(&s, edges)| (s, bounds(edges)))
                .collect();
            for (&b, edges) in &bridges {
                let (low, high) = bounds(edges);
                let index = BoundaryIndex::new(edges);
                for (&s, boundary) in &solids {
                    if !overlaps((low, high), solid_bounds[&s]) {
                        continue;
                    }
                    let contacts = boundary
                        .iter()
                        .filter(|e| {
                            (0..2).all(|axis| {
                                e[0][axis].max(e[1][axis]) >= low[axis]
                                    && e[0][axis].min(e[1][axis]) <= high[axis]
                            })
                        })
                        .flat_map(|&e| covered(e, &index))
                        .collect();
                    if let Some(width) = narrowest_patch(contacts) {
                        widths
                            .entry((b, s))
                            .and_modify(|v| *v = v.min(width))
                            .or_insert(width);
                    }
                }
            }
        }
    }
    Contacts {
        widths: widths.into_values().collect(),
        counts: vec![],
        routes: vec![],
    }
}

/// Count distinct attachments on the original components at the bridging face, after clipping.
pub(super) fn attachments(
    original: &Mesh,
    bridge: &Mesh,
    plane: f64,
    layer: f64,
    flip: bool,
) -> Contacts {
    let (n, original_labels) = components(original);
    let (_, bridge_labels) = components(bridge);
    let mut area = vec![0.0; n];
    for (t, &l) in original.t.iter().zip(&original_labels) {
        let [a, b, c] = t.map(|i| original.v[i]);
        if [a, b, c].iter().all(|p| (p[2] - plane).abs() < 1e-3) {
            area[l] += ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs();
        }
    }
    let frame = (0..n).max_by(|&a, &b| area[a].total_cmp(&area[b]));
    let z = plane + if flip { layer * 0.01 } else { -layer * 0.01 };
    let solids = slice(original, &original_labels, z);
    let bridges = slice(bridge, &bridge_labels, z);
    let solid_bounds: BTreeMap<_, _> = solids
        .iter()
        .map(|(&s, edges)| (s, bounds(edges)))
        .collect();
    let mut counts = vec![0; n];
    let mut links = Vec::new();
    for (junction, edges) in bridges.values().enumerate() {
        let bridge_bounds = bounds(edges);
        let index = BoundaryIndex::new(edges);
        let contacts: Vec<_> = solids
            .iter()
            .filter_map(|(&s, boundary)| {
                if !overlaps(bridge_bounds, solid_bounds[&s]) {
                    return None;
                }
                let contact: Vec<_> = boundary.iter().flat_map(|&e| covered(e, &index)).collect();
                (!contact.is_empty()).then_some((s, patches(contact).len()))
            })
            .collect();
        // A clipped strip touching only one solid is not a bridge.
        if contacts.len() >= 2 {
            for (s, count) in contacts {
                counts[s] += count;
                for _ in 0..count {
                    links.push([s, n + junction]);
                }
            }
        }
    }
    let counts: Vec<_> = counts
        .into_iter()
        .enumerate()
        .filter(|(i, _)| Some(*i) != frame)
        .collect();
    let routes = counts
        .iter()
        .map(|&(island, _)| {
            let routes = frame.map_or(0, |frame| {
                crate::islands::independent_routes(
                    n + bridges.len(),
                    &links,
                    frame,
                    island,
                    usize::MAX,
                )
                .0
            });
            (island, routes)
        })
        .collect();
    Contacts {
        counts,
        routes,
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexed_boundary_matches_full_scan() {
        let mut edges = Vec::new();
        for i in 0..64 {
            let a = i as f64;
            let b = a + 1.0;
            edges.extend([
                [[a, 0.0], [b, 0.0]],
                [[64.0, a], [64.0, b]],
                [[b, 64.0], [a, 64.0]],
                [[0.0, b], [0.0, a]],
            ]);
        }
        let index = BoundaryIndex::new(&edges);
        let slow = |[a, b]: Segment| {
            let d = sub(b, a);
            let mut cuts = vec![0.0, 1.0];
            for &[c, e] in &edges {
                let v = sub(e, c);
                let den = cross(d, v);
                if den.abs() < 1e-12 {
                    continue;
                }
                let t = cross(sub(c, a), v) / den;
                let u = cross(sub(c, a), d) / den;
                if (0.0..=1.0).contains(&t) && (-EPS..=1.0 + EPS).contains(&u) {
                    cuts.push(t);
                }
            }
            cuts.sort_by(f64::total_cmp);
            cuts.dedup_by(|a, b| (*a - *b).abs() < 1e-10);
            let at = |t: f64| [a[0] + t * d[0], a[1] + t * d[1]];
            cuts.windows(2)
                .filter(|t| {
                    let p = at((t[0] + t[1]) * 0.5);
                    edges.iter().fold(false, |odd, &[a, b]| {
                        odd ^ ((a[1] > p[1]) != (b[1] > p[1])
                            && p[0] < a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]))
                    })
                })
                .map(|t| [at(t[0]), at(t[1])])
                .filter(|s| length(sub(s[0], s[1])) > EPS)
                .collect::<Vec<_>>()
        };
        for x in [-1.0, 0.0, 0.5, 15.0, 63.5, 64.0, 65.0] {
            for y in [-1.0, 0.0, 0.5, 31.0, 63.5, 64.0, 65.0] {
                for end in [[65.0, y], [x, 65.0], [65.0, 65.0], [-1.0, -1.0]] {
                    let segment = [[x, y], end];
                    assert_eq!(covered(segment, &index), slow(segment), "{segment:?}");
                }
            }
        }
    }

    #[test]
    fn attachments_on_neighbours_do_not_hide_the_only_route_to_the_main_piece() {
        let mut original = Mesh::cuboid([0.0; 3], [10.0, 30.0, 5.0]);
        original.append(&Mesh::cuboid([20.0, 0.0, 0.0], [30.0, 20.0, 5.0]));
        original.append(&Mesh::cuboid([40.0, 0.0, 0.0], [50.0, 20.0, 5.0]));
        let mut bridge = Mesh::cuboid([9.0, 15.0, 2.0], [21.0, 17.0, 5.0]);
        for y in [2.0, 6.0, 10.0] {
            bridge.append(&Mesh::cuboid([29.0, y, 2.0], [41.0, y + 1.0, 5.0]));
        }
        let report = attachments(&original, &bridge, 5.0, 0.2, false);
        assert_eq!(report.counts, vec![(1, 4), (2, 3)]);
        assert_eq!(report.routes, vec![(1, 1), (2, 1)]);
    }

    #[test]
    fn clipped_single_ended_strips_do_not_count_as_bridges() {
        let mut original = Mesh::cuboid([0.0; 3], [10.0, 20.0, 5.0]);
        original.append(&Mesh::cuboid([20.0, 0.0, 0.0], [25.0, 20.0, 5.0]));
        let bridge = Mesh::cuboid([9.0, 4.0, 2.0], [21.0, 6.0, 5.0]);
        assert_eq!(
            attachments(&original, &bridge, 5.0, 0.2, false).counts[0].1,
            1
        );
        let clipped = bridge
            .intersect(&Mesh::cuboid([0.0; 3], [19.0, 20.0, 5.0]))
            .unwrap();
        assert_eq!(
            attachments(&original, &clipped, 5.0, 0.2, false).counts[0].1,
            0
        );
    }

    #[test]
    fn measures_the_small_end_not_the_nominal_bridge_width() {
        let mut solid = Mesh::cuboid([0.0, 0.0, 0.0], [10.0, 10.0, 8.0]);
        solid.append(&Mesh::cuboid([20.0, 9.2, 0.0], [30.0, 20.0, 8.0]));
        let bridge = Mesh::cuboid([9.0, 8.0, 4.0], [21.0, 10.0, 8.0]);
        let contacts = measure(&solid, &bridge, 0.2);
        assert_eq!(contacts.widths.len(), 2);
        assert!(
            (contacts.minimum().unwrap() - 1.0f64.hypot(0.8)).abs() < EPS,
            "{:?}",
            contacts.widths
        );
        assert_eq!(contacts.weak(1.5), 1);
    }

    #[test]
    fn disconnected_contacts_do_not_add_up_to_a_strong_contact() {
        let patches = vec![[[0.0, 0.0], [0.5, 0.0]], [[0.0, 2.0], [0.5, 2.0]]];
        assert_eq!(narrowest_patch(patches), Some(0.5));
    }

    #[test]
    fn measures_contact_through_the_height_not_only_at_the_top() {
        let mut solid = Mesh::cuboid([0.0, 0.0, 0.0], [10.0, 10.0, 8.0]);
        solid.append(&Mesh::cuboid([20.0, 0.0, 0.0], [30.0, 10.0, 8.0]));
        let bridge = Mesh::loft_quads(
            [[9.0, 9.5], [21.0, 9.5], [21.0, 10.0], [9.0, 10.0]],
            4.0,
            [[9.0, 8.0], [21.0, 8.0], [21.0, 10.0], [9.0, 10.0]],
            8.0,
        );
        let contacts = measure(&solid, &bridge, 0.2);
        assert_eq!(contacts.widths.len(), 2);
        assert!(
            (0.49..0.51).contains(&contacts.minimum().unwrap()),
            "{:?}",
            contacts.widths
        );
        assert_eq!(contacts.weak(1.0), 2);
    }
}
