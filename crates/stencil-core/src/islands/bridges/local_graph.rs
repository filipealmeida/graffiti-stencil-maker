use super::{
    aligned::Gap,
    almost_greedy::{junction, target_mask},
    Grid, Link, Planner,
};
use std::collections::{HashSet, VecDeque};

#[cfg(test)]
mod tests;

/// Build a sparse set of nearby piece pairs with a multi-source wavefront. The wavefront is
/// only a broad phase: every straight bridge is checked against the complete footprint.
pub(super) fn plan(
    planner: &mut Planner<'_>,
    g: &mut Grid,
    original: &[bool],
    rise: &mut [f32],
    boundaries: &[Vec<usize>],
    reach: &dyn Fn(usize) -> f64,
    landing: &[u32],
    avoid_bridges: bool,
) {
    let mut owner = vec![0u32; planner.label.len()];
    let mut seed = vec![0usize; planner.label.len()];
    let mut queue = VecDeque::new();
    for boundary in boundaries {
        for &i in boundary {
            owner[i] = planner.label[i];
            seed[i] = i;
            queue.push_back(i);
        }
    }

    let mut pairs = HashSet::new();
    let mut candidates = Vec::new();
    while let Some(i) = queue.pop_front() {
        let x = i % planner.w;
        let y = i / planner.w;
        for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
            let nx = x as isize + dx;
            let ny = y as isize + dy;
            if nx < 0 || ny < 0 || nx >= planner.w as isize || ny >= planner.h as isize {
                continue;
            }
            let j = ny as usize * planner.w + nx as usize;
            if planner.label[j] != 0 && owner[j] == 0 {
                continue;
            }
            if planner.label[j] == 0
                && ((avoid_bridges && planner.blocked[j])
                    || planner.avoid.is_some_and(|mask| mask[j])
                    || planner
                        .edge
                        .is_some_and(|edge| edge[j][0].min(edge[j][1]) < 1.0))
            {
                continue;
            }
            if owner[j] == 0 {
                owner[j] = owner[i];
                seed[j] = seed[i];
                queue.push_back(j);
            } else if owner[j] != owner[i] {
                let (a, b) = if seed[i] < seed[j] {
                    (seed[i], seed[j])
                } else {
                    (seed[j], seed[i])
                };
                if !pairs.insert((a, b)) {
                    continue;
                }
                let ends = [planner.label[a] as usize, planner.label[b] as usize];
                let axis = [
                    [(a % planner.w) as f64, (a / planner.w) as f64],
                    [(b % planner.w) as f64, (b / planner.w) as f64],
                ];
                let length = (axis[0][0] - axis[1][0]).hypot(axis[0][1] - axis[1][1]);
                if length > reach(ends[0]).max(reach(ends[1])) {
                    continue;
                }
                let cost = length
                    + landing.get(a).copied().unwrap_or(0) as f64
                    + landing.get(b).copied().unwrap_or(0) as f64;
                candidates.push(Gap { ends, axis, cost });
            }
        }
    }
    candidates.sort_by(|a, b| {
        a.cost
            .total_cmp(&b.cost)
            .then(a.ends.cmp(&b.ends))
            .then(a.axis[0][1].total_cmp(&b.axis[0][1]))
            .then(a.axis[0][0].total_cmp(&b.axis[0][0]))
            .then(a.axis[1][1].total_cmp(&b.axis[1][1]))
            .then(a.axis[1][0].total_cmp(&b.axis[1][0]))
    });
    let total = candidates.len().max(1);
    for (index, candidate) in candidates.into_iter().enumerate() {
        if index % 1024 == 0 {
            crate::progress::step("selecting nearby bridges", index as f64 / total as f64);
        }
        if planner.group(candidate.ends[0]) == planner.group(candidate.ends[1]) {
            continue;
        }
        let link = candidate.link(planner);
        if planner.valid(&link) {
            planner.add(g, original, rise, link);
        }
    }
    crate::progress::step("nearby bridges selected", 1.0);
}

struct Branch {
    link: Link,
    bridge: usize,
    t: f64,
    point: [f64; 2],
    cost: f64,
}

pub(super) fn connect_to_bridges(
    planner: &mut Planner<'_>,
    g: &mut Grid,
    original: &[bool],
    rise: &mut [f32],
    boundaries: &[Vec<usize>],
    reach: &dyn Fn(usize) -> f64,
    landing: &[u32],
    knots: &mut Vec<Vec<(f64, usize)>>,
    pass: usize,
) {
    for path in &planner.plan.paths[knots.len()..] {
        let a = planner.label[path.cells[0]] as usize;
        let b = planner.label[*path.cells.last().unwrap()] as usize;
        knots.push(vec![(0.0, a), (1.0, b)]);
    }
    let remaining = |planner: &Planner<'_>| {
        boundaries
            .iter()
            .enumerate()
            .skip(1)
            .filter(|(i, boundary)| !boundary.is_empty() && !planner.supported(*i))
            .count()
    };
    let initial = remaining(planner).max(1);
    let mut reported = 0;
    let mut limit = if pass == 1 { 8 } else { (32 * pass).min(256) };
    loop {
        let before = remaining(planner);
        for island in 1..boundaries.len() {
            if planner.supported(island) || boundaries[island].is_empty() {
                continue;
            }
            let centre = planner.centres[island];
            let mut targets: Vec<_> = planner
                .plan
                .paths
                .iter()
                .enumerate()
                .filter_map(|(bridge, path)| {
                    if !planner.supported(knots[bridge][0].1) {
                        return None;
                    }
                    let [a, b] = path.axis.or_else(|| {
                        path.straight.then(|| {
                            [path.cells[0], *path.cells.last().unwrap()]
                                .map(|i| [(i % planner.w) as f64, (i / planner.w) as f64])
                        })
                    })?;
                    let length = (b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2);
                    let t = (((centre[0] - a[0]) * (b[0] - a[0])
                        + (centre[1] - a[1]) * (b[1] - a[1]))
                        / length.max(1e-9))
                    .clamp(0.0, 1.0);
                    let distance = (a[0] + t * (b[0] - a[0]) - centre[0]).powi(2)
                        + (a[1] + t * (b[1] - a[1]) - centre[1]).powi(2);
                    Some((distance, bridge, [a, b]))
                })
                .collect();
            targets.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
            let mut best: Option<Branch> = None;
            for (_, bridge, [a, b]) in targets.into_iter().take(limit) {
                let mask = target_mask(planner, bridge);
                let boundary = &boundaries[island];
                let samples = boundary
                    .len()
                    .min(if limit == 8 { 8 } else { (16 * pass).min(128) });
                let length_sq = (b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2);
                for k in 0..samples {
                    let start = boundary[k * boundary.len() / samples];
                    let from = [(start % planner.w) as f64, (start / planner.w) as f64];
                    let nearest = (((from[0] - a[0]) * (b[0] - a[0])
                        + (from[1] - a[1]) * (b[1] - a[1]))
                        / length_sq.max(1e-9))
                    .clamp(0.01, 0.99);
                    let shift = planner.radius as f64 / length_sq.sqrt().max(1e-9);
                    for t in [
                        nearest,
                        0.5,
                        (nearest - shift).max(0.01),
                        (nearest + shift).min(0.99),
                    ] {
                        let point = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
                        let length = (point[0] - from[0]).hypot(point[1] - from[1]);
                        if length > reach(island) || length < 1e-9 {
                            continue;
                        }
                        let gap = Gap {
                            ends: [island, 0],
                            axis: [from, point],
                            cost: length,
                        };
                        let link = gap.link(planner);
                        if link.ends != [island as u32, 0]
                            || !planner.footprints[bridge].contains(&link.attachment(1))
                            || !planner.valid_to_bridge(&link, Some(&mask))
                        {
                            continue;
                        }
                        let cost = length + landing.get(start).copied().unwrap_or(0) as f64;
                        if best.as_ref().is_none_or(|old| cost < old.cost) {
                            best = Some(Branch {
                                link,
                                bridge,
                                t,
                                point,
                                cost,
                            });
                        }
                    }
                }
            }
            if let Some(mut branch) = best {
                let node = junction(planner, &mut knots[branch.bridge], branch.t, branch.point);
                branch.link.ends[1] = node as u32;
                let previous = planner.plan.paths.len();
                planner.add(g, original, rise, branch.link);
                if planner.plan.paths.len() > previous {
                    knots.push(vec![(0.0, island), (1.0, node)]);
                }
            }
            let connected = initial - remaining(planner);
            let percent = connected * 100 / initial;
            if percent > reported {
                reported = percent;
                crate::progress::step(
                    "connecting islands to bridges",
                    connected as f64 / initial as f64,
                );
            }
        }
        if remaining(planner) >= before {
            if limit == 8 && before > 0 {
                limit = 32;
            } else {
                break;
            }
        }
    }
    crate::progress::step("bridge connections complete", 1.0);
}
