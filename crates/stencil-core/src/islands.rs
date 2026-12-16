//! Island analysis on the material grid: labelling, distance transform, diagonal repair and bridging.

use std::collections::HashMap;

pub(crate) mod bridges;
pub(crate) use bridges::{independent_routes, BridgePlan};

/// Material grid, row 0 at the bottom (y up). `true` = plate, `false` = hole (paint).
pub(crate) struct Grid {
    pub(crate) w: usize,
    pub(crate) h: usize,
    pub(crate) m: Vec<bool>,
}

/// 4-connected plate components. Returns (islands, label per pixel); the frame is the component at (0,0).
pub(crate) fn label_islands(g: &Grid) -> (usize, Vec<u32>) {
    let mut label = vec![0u32; g.w * g.h];
    let mut n = 0u32;
    let mut stack = Vec::new();
    for start in 0..g.w * g.h {
        if !g.m[start] || label[start] != 0 {
            continue;
        }
        n += 1;
        label[start] = n;
        stack.push(start);
        while let Some(i) = stack.pop() {
            let (x, y) = (i % g.w, i / g.w);
            let mut push = |j: usize| {
                if g.m[j] && label[j] == 0 {
                    label[j] = n;
                    stack.push(j);
                }
            };
            if x > 0 {
                push(i - 1);
            }
            if x + 1 < g.w {
                push(i + 1);
            }
            if y > 0 {
                push(i - g.w);
            }
            if y + 1 < g.h {
                push(i + g.w);
            }
        }
    }
    (n.saturating_sub(1) as usize, label)
}

/// Squared-distance transform (Felzenszwalb): distance in pixels from every pixel to the nearest `true` pixel.
pub(crate) fn edt_sq(src: &[bool], w: usize, h: usize) -> Vec<f32> {
    const INF: f32 = 1e12;
    let mut g: Vec<f32> = src.iter().map(|&b| if b { 0.0 } else { INF }).collect();
    let pass = |f: &[f32], n: usize| -> Vec<f32> {
        let mut d = vec![0f32; n];
        let mut v = vec![0usize; n];
        let mut z = vec![0f32; n + 1];
        let mut k = 0usize;
        z[0] = -INF;
        z[1] = INF;
        for q in 1..n {
            loop {
                let r = v[k];
                let s = ((f[q] + (q * q) as f32) - (f[r] + (r * r) as f32))
                    / (2.0 * (q as f32 - r as f32));
                if s <= z[k] && k > 0 {
                    k -= 1;
                    continue;
                }
                if s <= z[k] {
                    v[0] = q;
                    z[1] = INF;
                    break;
                }
                k += 1;
                v[k] = q;
                z[k] = s;
                z[k + 1] = INF;
                break;
            }
        }
        k = 0;
        #[allow(clippy::needless_range_loop)]
        for q in 0..n {
            while z[k + 1] < q as f32 {
                k += 1;
            }
            let r = v[k];
            d[q] = (q as f32 - r as f32).powi(2) + f[r];
        }
        d
    };
    let mut col = vec![0f32; h];
    for x in 0..w {
        for y in 0..h {
            col[y] = g[y * w + x];
        }
        let d = pass(&col, h);
        for y in 0..h {
            g[y * w + x] = d[y];
        }
    }
    for y in 0..h {
        let d = pass(&g[y * w..(y + 1) * w], w);
        g[y * w..(y + 1) * w].copy_from_slice(&d);
    }
    g
}

/// Area (mm2, summed over printed layers) that sticks out more than layer_height*tan(angle) past the layer below.
#[allow(clippy::too_many_arguments)]
pub(crate) fn overhang_area(
    kmin: &[u32],
    w: usize,
    h: usize,
    l: u32,
    s: f64,
    lh: f64,
    angle: f64,
    flip: bool,
) -> f64 {
    let angle = if angle <= 0.0 { 45.0 } else { angle.min(89.0) };
    let reach = lh * angle.to_radians().tan() / s + 1e-3;
    let mut total = 0usize;
    let layer = |k: u32| -> Vec<bool> { kmin.iter().map(|&q| q <= k).collect() };
    for j in 1..l {
        let (cur_k, prev_k) = if flip { (l - 1 - j, l - j) } else { (j, j - 1) };
        if (0..w * h).all(|i| (kmin[i] <= cur_k) == (kmin[i] <= prev_k)) {
            continue;
        }
        let (cur, prev) = (layer(cur_k), layer(prev_k));
        let d = edt_sq(&prev, w, h);
        total += (0..w * h)
            .filter(|&i| cur[i] && (d[i].sqrt() as f64) > reach)
            .count();
    }
    total as f64 * s * s
}

pub(crate) fn delete_small_islands(g: &mut Grid, label: &[u32], n: usize, min_px: f64) -> usize {
    let mut area = vec![0usize; n + 2];
    for &q in label {
        area[q as usize] += 1;
    }
    let frame = label[0];
    let mut deleted = 0;
    let mut gone = vec![false; n + 2];
    for q in 1..=n + 1 {
        if q as u32 != frame && area[q] > 0 && (area[q] as f64) < min_px {
            gone[q] = true;
            deleted += 1;
        }
    }
    for i in 0..label.len() {
        if label[i] != 0 && gone[label[i] as usize] {
            g.m[i] = false;
        }
    }
    deleted
}

/// Pixels in the kmin map that touch only diagonally in some layer would give a non-manifold edge: fill one.
pub(crate) fn fix_diagonals_k(k: &mut [u32], w: usize, h: usize, l: u32) {
    loop {
        let mut changed = false;
        for y in 0..h.saturating_sub(1) {
            for x in 0..w.saturating_sub(1) {
                let (ia, ib, ic, id) = (
                    y * w + x,
                    y * w + x + 1,
                    (y + 1) * w + x,
                    (y + 1) * w + x + 1,
                );
                let (a, b, c, d) = (k[ia], k[ib], k[ic], k[id]);
                let (hi_ad, lo_bc) = (a.max(d), b.min(c));
                if hi_ad < l && hi_ad < lo_bc {
                    k[ib] = hi_ad;
                    changed = true;
                }
                let (hi_bc, lo_ad) = (b.max(c), a.min(d));
                if hi_bc < l && hi_bc < lo_ad {
                    k[ia] = hi_bc;
                    changed = true;
                }
            }
        }
        if !changed {
            return;
        }
    }
}

/// Two plate pixels touching only at a corner would give a non-manifold edge. Fill one hole pixel.
pub(crate) fn fix_diagonals(g: &mut Grid) {
    loop {
        let mut changed = false;
        for y in 0..g.h.saturating_sub(1) {
            for x in 0..g.w.saturating_sub(1) {
                let (a, b, c, d) = (
                    g.m[y * g.w + x],
                    g.m[y * g.w + x + 1],
                    g.m[(y + 1) * g.w + x],
                    g.m[(y + 1) * g.w + x + 1],
                );
                if a && d && !b && !c {
                    g.m[y * g.w + x + 1] = true;
                    changed = true;
                } else if b && c && !a && !d {
                    g.m[y * g.w + x] = true;
                    changed = true;
                }
            }
        }
        if !changed {
            return;
        }
    }
}

/// Connect every island to the frame by the cheapest path (hole pixels cost 1, plate pixels 0).
/// `rise` gets, on every new bridge pixel, a value in (0,1): 0 at the island, 1 at the frame.
pub(crate) fn bridge_islands(
    g: &mut Grid,
    radius: i64,
    rise: &mut [f32],
    per_island: usize,
    min_angle: f64,
    max_length: f64,
    largest_frame: bool,
) -> usize {
    let (islands, label) = label_islands(g);
    if islands == 0 {
        return 0;
    }
    // without material in the corner there is no frame there to hold on to
    let frame = if largest_frame || label[0] == 0 {
        let mut size = vec![0usize; islands + 2];
        for &l in &label {
            size[l as usize] += 1;
        }
        (1..size.len()).max_by_key(|&l| size[l]).unwrap_or(1) as u32
    } else {
        label[0]
    };
    bridge_labelled(
        g,
        &label,
        frame,
        radius,
        rise,
        per_island,
        min_angle,
        max_length,
        None,
        None,
        0,
        if min_angle > 0.0 {
            crate::tile_bridge::BridgeSpacing::Spread
        } else {
            crate::tile_bridge::BridgeSpacing::Closest
        },
    )
    .carved
}

/// A `usize::MAX` endpoint lands on an existing bridge instead of a piece.
pub(crate) type BridgeEndpointValidator<'a> = dyn Fn([usize; 2], [[f64; 2]; 2]) -> bool + 'a;

#[allow(clippy::too_many_arguments)]
/// Like `bridge_islands`, for pieces already labelled by the caller (0 = empty) and a chosen frame piece. Pixels in
/// `avoid` are crossed only when nothing else connects a piece. `edge` holds each pixel's distance (in pixels) to the
/// nearest vertical and horizontal side of the tile: sides are cut edges, so no bridge may lie on or along one.
pub(crate) fn bridge_labelled(
    g: &mut Grid,
    label: &[u32],
    frame: u32,
    radius: i64,
    rise: &mut [f32],
    per_island: usize,
    min_angle: f64,
    max_length: f64,
    avoid: Option<&[bool]>,
    edge: Option<&[[f32; 2]]>,
    contact: i64,
    spacing: crate::tile_bridge::BridgeSpacing,
) -> BridgePlan {
    bridge_labelled_validated(
        g, label, frame, radius, rise, per_island, min_angle, max_length, avoid, edge, contact,
        spacing, 1, None, false, None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn bridge_labelled_validated(
    g: &mut Grid,
    label: &[u32],
    frame: u32,
    radius: i64,
    rise: &mut [f32],
    per_island: usize,
    min_angle: f64,
    max_length: f64,
    avoid: Option<&[bool]>,
    edge: Option<&[[f32; 2]]>,
    contact: i64,
    spacing: crate::tile_bridge::BridgeSpacing,
    passes: usize,
    endpoint_validator: Option<&BridgeEndpointValidator<'_>>,
    axis_angles: bool,
    on_add: Option<&dyn Fn([[f64; 2]; 2])>,
) -> BridgePlan {
    let (w, h) = (g.w, g.h);
    let landing = if contact > 0 {
        let mut area = vec![0u32; (w + 1) * (h + 1)];
        for y in 0..h {
            let mut row = 0;
            for x in 0..w {
                row += u32::from(g.m[y * w + x]);
                area[(y + 1) * (w + 1) + x + 1] = area[y * (w + 1) + x + 1] + row;
            }
        }
        (0..w * h)
            .map(|i| {
                let (x, y, r) = (i % w, i / w, contact as usize);
                let (xa, xb) = (x.saturating_sub(r), (x + r + 1).min(w));
                let (ya, yb) = (y.saturating_sub(r), (y + r + 1).min(h));
                let at = |x: usize, y: usize| area[y * (w + 1) + x] as i64;
                let solid = at(xb, yb) + at(xa, ya) - at(xa, yb) - at(xb, ya);
                let wanted = ((2 * r + 1).pow(2) / 2).max(1) as f64;
                let deficit = (1.0 - solid as f64 / wanted).max(0.0);
                (deficit * contact as f64 * 4.0).ceil() as u32
            })
            .collect::<Vec<_>>()
    } else {
        vec![]
    };
    let mut cost = vec![u32::MAX; w * h];
    let mut parent = vec![u32::MAX; w * h];
    let mut dq = std::collections::BinaryHeap::new();
    for i in 0..w * h {
        if label[i] == frame {
            cost[i] = 0;
            dq.push(std::cmp::Reverse((0u32, i)));
        }
    }
    let shortest_phase = crate::progress::scope("shortest paths", 0.0, 0.15);
    let mut visited = 0;
    let interval = (w * h / 20).max(1);
    while let Some(std::cmp::Reverse((c, i))) = dq.pop() {
        if c > cost[i] {
            continue;
        }
        visited += 1;
        if visited % interval == 0 {
            crate::progress::step(
                "finding routes to the main piece",
                visited as f64 / (w * h) as f64,
            );
        }
        let (x, y) = ((i % w) as i64, (i / w) as i64);
        for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
            let (nx, ny) = (x + dx, y + dy);
            if nx < 0 || ny < 0 || nx >= w as i64 || ny >= h as i64 {
                continue;
            }
            let j = ny as usize * w + nx as usize;
            if !g.m[j] && edge.is_some_and(|e| e[j][0].min(e[j][1]) < 1.0) {
                continue;
            }
            let mut step = if g.m[j] {
                0
            } else if avoid.is_some_and(|a| a[j]) {
                40
            } else {
                1
            };
            if contact > 0 && g.m[i] != g.m[j] {
                step += landing[if g.m[i] { i } else { j }];
            }
            if cost[i] + step < cost[j] {
                cost[j] = cost[i] + step;
                parent[j] = i as u32;
                dq.push(std::cmp::Reverse((cost[j], j)));
            }
        }
    }
    crate::progress::step("routes found", 1.0);
    drop(shortest_phase);
    let mut best: HashMap<u32, usize> = HashMap::new();
    for i in 0..w * h {
        if g.m[i] && label[i] != frame && cost[i] != u32::MAX {
            let e = best.entry(label[i]).or_insert(i);
            if cost[i] < cost[*e] {
                *e = i;
            }
        }
    }
    let mut starts: Vec<usize> = best.values().copied().collect();
    starts.sort_unstable();
    let original = g.m.clone();
    let mut primary = Vec::new();
    for start in starts {
        let mut path = vec![start];
        let mut i = start;
        while parent[i] != u32::MAX {
            i = parent[i] as usize;
            path.push(i);
        }
        primary.push(path);
    }
    let _phase = crate::progress::scope("bridge selection", 0.15, 1.0);
    bridges::plan(
        g,
        &original,
        label,
        frame,
        radius,
        rise,
        &primary,
        per_island,
        min_angle,
        max_length,
        avoid,
        edge,
        contact,
        &landing,
        spacing,
        passes,
        endpoint_validator,
        axis_angles,
        on_add,
    )
}

/// Paint one bridge along `holes` (ordered from the island to the frame); returns the pixels that became plate.
fn carve(
    g: &mut Grid,
    original: &[bool],
    rise: &mut [f32],
    holes: &[usize],
    radius: i64,
    contact: i64,
    avoid: Option<&[bool]>,
) -> Vec<usize> {
    let (w, h) = (g.w, g.h);
    let mut added = Vec::new();
    let n = holes.len() as f32;
    let mut end_distances = vec![0i64; holes.len()];
    if contact > 0 {
        let adjacent = |a: usize, b: usize| (a % w).abs_diff(b % w) + (a / w).abs_diff(b / w) == 1;
        for j in 1..holes.len() {
            if adjacent(holes[j - 1], holes[j]) {
                end_distances[j] = end_distances[j - 1] + 1;
            }
        }
        if let Some(last) = end_distances.last_mut() {
            *last = 0;
        }
        let mut distance = 0;
        for j in (0..holes.len().saturating_sub(1)).rev() {
            distance = if adjacent(holes[j], holes[j + 1]) {
                distance + 1
            } else {
                0
            };
            end_distances[j] = end_distances[j].min(distance);
        }
    }
    for (j, &q) in holes.iter().enumerate() {
        let r = (j as f32 + 1.0) / (n + 1.0);
        let (x, y) = ((q % w) as i64, (q / w) as i64);
        let end_distance = end_distances[j];
        let width = radius.max(contact - end_distance);
        for dy in 0..width {
            for dx in 0..width {
                let (cx, cy) = (x + dx - width / 2, y + dy - width / 2);
                if cx >= 0 && cy >= 0 && cx < w as i64 && cy < h as i64 {
                    let t = cy as usize * w + cx as usize;
                    if !original[t] && !(contact > 0 && avoid.is_some_and(|a| a[t])) {
                        if !g.m[t] {
                            g.m[t] = true;
                            added.push(t);
                        }
                        if rise[t].is_nan() || r < rise[t] {
                            rise[t] = r;
                        }
                    }
                }
            }
        }
    }
    added
}
