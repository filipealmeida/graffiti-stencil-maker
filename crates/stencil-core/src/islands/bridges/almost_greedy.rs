use super::{
    aligned::{self, Alignment, Gap},
    connect, Grid, Link, Planner,
};
use std::collections::BTreeSet;

const OFFSET_SAMPLES: usize = 64;

#[cfg(test)]
mod tests;

fn candidates(
    planner: &Planner<'_>,
    shortest: &[f64],
    max_length: f64,
    landing: &[u32],
    refine: bool,
    requested: usize,
) -> Vec<Alignment> {
    let mut result = Vec::new();
    let islands = shortest.len().saturating_sub(1);
    let centres: Vec<_> = if refine {
        (1..shortest.len())
            .filter(|&i| {
                i != planner.plan.frame as usize && planner.routes(i, requested).0 < requested
            })
            .collect()
    } else {
        (0..islands.min(OFFSET_SAMPLES))
            .map(|k| 1 + k * islands / islands.min(OFFSET_SAMPLES))
            .collect()
    };
    for n in 0..if refine { 36 } else { 18 } {
        let theta = n as f64 * std::f64::consts::PI / if refine { 36.0 } else { 18.0 };
        let d = [theta.cos(), theta.sin()];
        let project = |p: [f64; 2]| -d[1] * p[0] + d[0] * p[1];
        let corners = [
            [0.0, 0.0],
            [planner.w as f64 - 1.0, 0.0],
            [0.0, planner.h as f64 - 1.0],
            [planner.w as f64 - 1.0, planner.h as f64 - 1.0],
        ]
        .map(project);
        let low = corners.into_iter().fold(f64::INFINITY, f64::min);
        let high = corners.into_iter().fold(f64::NEG_INFINITY, f64::max);
        let mut offsets = BTreeSet::new();
        if !refine {
            for k in 0..OFFSET_SAMPLES {
                let offset = low + (high - low) * k as f64 / (OFFSET_SAMPLES - 1) as f64;
                offsets.insert((offset * 2.0).round() as i64);
            }
        }
        for &island in &centres {
            let centre = project(planner.centres[island]);
            for shift in if refine { -1..=1 } else { 0..=0 } {
                offsets
                    .insert(((centre + shift as f64 * planner.radius as f64) * 2.0).round() as i64);
            }
        }
        for offset in offsets {
            if let Some(axis) = aligned::clipped_axis(planner.w, planner.h, d, offset as f64 * 0.5)
            {
                let alignment = aligned::along_axis(planner, shortest, max_length, landing, axis);
                if !alignment.gaps.is_empty() {
                    result.push(alignment);
                }
            }
        }
        crate::progress::step(
            &format!(
                "searching direction {}/{}",
                n + 1,
                if refine { 36 } else { 18 }
            ),
            (n + 1) as f64 / if refine { 36.0 } else { 18.0 },
        );
    }
    result
}

pub(super) fn target_mask(planner: &Planner<'_>, bridge: usize) -> Vec<bool> {
    let mut mask = vec![false; planner.w * planner.h];
    for &i in &planner.footprints[bridge] {
        let (x, y) = (i % planner.w, i / planner.w);
        for cy in y.saturating_sub(1)..=(y + 1).min(planner.h - 1) {
            for cx in x.saturating_sub(1)..=(x + 1).min(planner.w - 1) {
                mask[cy * planner.w + cx] = true;
            }
        }
    }
    mask
}

// Splitting the graph edge preserves shared bottlenecks when branches land on a bridge.
pub(super) fn junction(
    planner: &mut Planner<'_>,
    knots: &mut Vec<(f64, usize)>,
    t: f64,
    point: [f64; 2],
) -> usize {
    if let Some(&(_, node)) = knots.iter().find(|&&(at, _)| (at - t).abs() < 1e-9) {
        return node;
    }
    let segment = knots
        .windows(2)
        .position(|pair| pair[0].0 < t && t < pair[1].0)
        .expect("junction lies inside its bridge");
    let (a, b) = (knots[segment].1, knots[segment + 1].1);
    let edge = planner
        .links
        .iter()
        .position(|&ends| ends == [a, b] || ends == [b, a])
        .expect("bridge segment has a graph edge");
    let node = planner.groups.len();
    planner.groups.push(planner.group(a));
    planner.centres.push(point);
    planner.attachments.push(Vec::new());
    planner.plan.directions.push(Vec::new());
    planner.links[edge] = [a, node];
    planner.links.push([node, b]);
    knots.insert(segment + 1, (t, node));
    node
}

#[allow(clippy::too_many_arguments)]
pub(super) fn plan(
    planner: &mut Planner<'_>,
    g: &mut Grid,
    original: &[bool],
    rise: &mut [f32],
    shortest: &[f64],
    max_length: f64,
    landing: &[u32],
    requested: usize,
    boundaries: &[Vec<usize>],
) {
    let coarse = {
        let _phase = crate::progress::scope("coarse line search", 0.0, 0.1);
        candidates(planner, shortest, max_length, landing, false, requested)
    };
    {
        let _phase = crate::progress::scope("coarse line selection", 0.1, 0.4);
        aligned::select(planner, g, original, rise, shortest, requested, coarse);
    }
    let fine = {
        let _phase = crate::progress::scope("refining missing islands", 0.4, 0.5);
        candidates(planner, shortest, max_length, landing, true, requested)
    };
    {
        let _phase = crate::progress::scope("refined line selection", 0.5, 0.65);
        aligned::select(planner, g, original, rise, shortest, requested, fine);
    }
    {
        let _phase = crate::progress::scope("bridge-network cleanup", 0.65, 0.9);
        cleanup(
            planner, g, original, rise, shortest, max_length, boundaries, landing,
        );
    }
    {
        let _phase = crate::progress::scope("off-axis connections", 0.9, 1.0);
        let radius = planner.radius;
        let reach = |i| reach(radius, shortest[i], max_length);
        connect(planner, g, original, rise, boundaries, &reach, landing);
        crate::progress::step("connection search complete", 1.0);
    }
}

fn reach(radius: i64, shortest: f64, max_length: f64) -> f64 {
    let nearest = if shortest.is_finite() {
        shortest
    } else {
        radius as f64
    };
    max_length * nearest.max(radius as f64) + 4.0 * radius as f64
}

struct CleanupLine {
    links: Vec<Link>,
    bridge: usize,
    t: f64,
    point: [f64; 2],
    connected: usize,
    cost: f64,
}

#[allow(clippy::too_many_arguments)]
fn line(
    planner: &Planner<'_>,
    shortest: &[f64],
    max_length: f64,
    landing: &[u32],
    bridge: usize,
    t: f64,
    from: [f64; 2],
    point: [f64; 2],
    mask: &[bool],
) -> Option<CleanupLine> {
    let length = (point[0] - from[0]).hypot(point[1] - from[1]);
    if length < 1e-9 {
        return None;
    }
    let d = [(point[0] - from[0]) / length, (point[1] - from[1]) / length];
    let axis = aligned::clipped_axis(planner.w, planner.h, d, -d[1] * from[0] + d[0] * from[1])?;
    let mut neighbours = [None, None];
    aligned::walk(axis[0], axis[1], planner.w, planner.h, |i, at| {
        let label = planner.label[i] as usize;
        if label == 0 {
            return;
        }
        let distance = (at[0] - point[0]) * d[0] + (at[1] - point[1]) * d[1];
        let side = usize::from(distance >= 0.0);
        if neighbours[side].is_none_or(|(_, _, old): (usize, [f64; 2], f64)| distance.abs() < old) {
            neighbours[side] = Some((label, at, distance.abs()));
        }
    });
    let node = planner.groups.len();
    let mut links = Vec::new();
    for (source, at, distance) in neighbours.into_iter().flatten() {
        if planner.supported(source)
            || distance > reach(planner.radius, shortest[source], max_length)
        {
            continue;
        }
        let gap = Gap {
            ends: [source, 0],
            axis: [at, point],
            cost: distance,
        };
        let mut link = gap.link(planner);
        if planner.footprints[bridge].contains(&link.attachment(1))
            && planner.valid_to_bridge(&link, Some(mask))
        {
            link.ends[1] = node as u32;
            links.push(link);
        }
    }
    for gap in aligned::along_axis(planner, shortest, max_length, landing, axis).gaps {
        if planner.group(gap.ends[0]) == planner.group(gap.ends[1]) {
            continue;
        }
        let link = gap.link(planner);
        if planner.valid(&link) {
            links.push(link);
        }
    }
    let mut groups: Vec<_> = (0..node).map(|i| planner.group(i)).collect();
    groups.push(planner.group(planner.plan.frame as usize));
    for link in &links {
        let a = aligned::root(&groups, link.ends[0] as usize);
        let b = aligned::root(&groups, link.ends[1] as usize);
        groups[b] = a;
    }
    let frame = aligned::root(&groups, planner.plan.frame as usize);
    let connected = (1..shortest.len())
        .filter(|&i| !planner.supported(i) && aligned::root(&groups, i) == frame)
        .count();
    if connected == 0 {
        return None;
    }
    links.retain(|link| aligned::root(&groups, link.ends[0] as usize) == frame);
    let cost = links
        .iter()
        .map(|link| {
            let [a, b] = link.axis.expect("cleanup links are straight");
            (b[0] - a[0]).hypot(b[1] - a[1])
                + landing.get(link.attachment(0)).copied().unwrap_or(0) as f64
                + landing.get(link.attachment(1)).copied().unwrap_or(0) as f64
        })
        .sum();
    Some(CleanupLine {
        links,
        bridge,
        t,
        point,
        connected,
        cost,
    })
}

#[allow(clippy::too_many_arguments)]
fn cleanup(
    planner: &mut Planner<'_>,
    g: &mut Grid,
    original: &[bool],
    rise: &mut [f32],
    shortest: &[f64],
    max_length: f64,
    boundaries: &[Vec<usize>],
    landing: &[u32],
) {
    let mut knots: Vec<Vec<(f64, usize)>> = planner
        .links
        .iter()
        .map(|&[a, b]| vec![(0.0, a), (1.0, b)])
        .collect();
    let initial_missing = (1..shortest.len())
        .filter(|&i| !planner.supported(i))
        .count()
        .max(1);
    let mut exhaustive = false;
    let mut reported = None;
    loop {
        let mut best: Option<CleanupLine> = None;
        let missing: Vec<_> = (1..shortest.len())
            .filter(|&i| i != planner.plan.frame as usize && !planner.supported(i))
            .collect();
        if missing.is_empty() {
            break;
        }
        let bridge_count = planner.plan.paths.len();
        let targets: Vec<Vec<usize>> = missing
            .iter()
            .map(|&island| {
                let centre = planner.centres[island];
                let mut order: Vec<_> = (0..bridge_count)
                    .filter_map(|bridge| {
                        let [a, b] = planner.plan.paths[bridge].axis?;
                        let length = (b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2);
                        let t = (((centre[0] - a[0]) * (b[0] - a[0])
                            + (centre[1] - a[1]) * (b[1] - a[1]))
                            / length.max(1e-9))
                        .clamp(0.0, 1.0);
                        let distance = (a[0] + t * (b[0] - a[0]) - centre[0]).powi(2)
                            + (a[1] + t * (b[1] - a[1]) - centre[1]).powi(2);
                        Some((distance, bridge))
                    })
                    .collect();
                order.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
                order
                    .into_iter()
                    .take(if exhaustive { bridge_count } else { 8 })
                    .map(|(_, bridge)| bridge)
                    .collect()
            })
            .collect();
        for bridge in 0..bridge_count {
            let Some([a, b]) = planner.plan.paths[bridge].axis else {
                continue;
            };
            if !targets.iter().any(|v| v.contains(&bridge)) {
                continue;
            }
            let mask = target_mask(planner, bridge);
            for (position, &island) in missing.iter().enumerate() {
                if !targets[position].contains(&bridge) || boundaries[island].is_empty() {
                    continue;
                }
                let boundary = &boundaries[island];
                let samples = boundary.len().min(8);
                for k in 0..=samples {
                    let from = if k == samples {
                        planner.centres[island]
                    } else {
                        let start = boundary[k * boundary.len() / samples];
                        [(start % planner.w) as f64, (start / planner.w) as f64]
                    };
                    let length = (b[0] - a[0]).hypot(b[1] - a[1]);
                    let nearest = (((from[0] - a[0]) * (b[0] - a[0])
                        + (from[1] - a[1]) * (b[1] - a[1]))
                        / length.powi(2).max(1e-9))
                    .clamp(0.01, 0.99);
                    for t in [
                        nearest,
                        0.5,
                        (nearest - planner.radius as f64 / length.max(1e-9)).max(0.01),
                        (nearest + planner.radius as f64 / length.max(1e-9)).min(0.99),
                    ] {
                        let to = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
                        if (to[0] - from[0]).hypot(to[1] - from[1])
                            > reach(planner.radius, shortest[island], max_length)
                                + planner.radius as f64
                        {
                            continue;
                        }
                        if let Some(candidate) = line(
                            planner, shortest, max_length, landing, bridge, t, from, to, &mask,
                        ) {
                            if best.as_ref().is_none_or(|old| {
                                candidate.connected > old.connected
                                    || (candidate.connected == old.connected
                                        && candidate.cost < old.cost)
                            }) {
                                best = Some(candidate);
                            }
                        }
                    }
                }
            }
            let fraction = 1.0 - missing.len() as f64 / initial_missing as f64
                + (bridge + 1) as f64 / bridge_count.max(1) as f64 / initial_missing as f64;
            let percent = (fraction.clamp(0.0, 1.0) * 100.0) as usize;
            if reported.is_none_or(|old| percent > old) {
                crate::progress::step(
                    &format!(
                        "checking bridge {}/{}; {} islands disconnected",
                        bridge + 1,
                        bridge_count,
                        missing.len()
                    ),
                    fraction,
                );
                reported = Some(percent);
            }
        }
        let Some(mut selected) = best else {
            if !exhaustive && bridge_count > 8 {
                exhaustive = true;
                crate::progress::step(
                    "checking all established bridges",
                    1.0 - missing.len() as f64 / initial_missing as f64,
                );
                continue;
            }
            break;
        };
        let virtual_node = planner.groups.len() as u32;
        let node = if selected
            .links
            .iter()
            .any(|link| link.ends[1] == virtual_node)
        {
            junction(
                planner,
                &mut knots[selected.bridge],
                selected.t,
                selected.point,
            ) as u32
        } else {
            virtual_node
        };
        let before = planner.plan.paths.len();
        let directions: Vec<_> = planner.plan.directions.iter().map(Vec::len).collect();
        for link in &mut selected.links {
            if link.ends[1] == virtual_node {
                link.ends[1] = node;
            }
        }
        for link in selected.links {
            let ends = link.ends.map(|i| i as usize);
            let old = planner.plan.paths.len();
            planner.add(g, original, rise, link);
            if planner.plan.paths.len() > old {
                knots.push(vec![(0.0, ends[0]), (1.0, ends[1])]);
            }
        }
        for (d, old) in planner.plan.directions.iter_mut().zip(directions) {
            d.truncate((old + 1).min(d.len()));
        }
        if planner.plan.paths.len() == before {
            break;
        }
        exhaustive = false;
    }
    crate::progress::step("bridge-network search complete", 1.0);
}
