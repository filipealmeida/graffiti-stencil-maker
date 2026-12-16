use crate::islands::bridges::aligned::{clipped_axis, walk};

pub(super) struct Angles {
    w: usize,
    h: usize,
    labels: Vec<u32>,
    frame: Option<usize>,
    radius: i64,
    cosine: f64,
    directions: Vec<Vec<[f64; 2]>>,
}

impl Angles {
    pub(super) fn new(
        w: usize,
        h: usize,
        labels: Vec<u32>,
        frame: Option<usize>,
        radius: i64,
        min_angle: f64,
    ) -> Self {
        let n = labels.iter().copied().max().unwrap_or(0) as usize + 1;
        Self {
            w,
            h,
            labels,
            frame,
            radius,
            cosine: min_angle.to_radians().cos(),
            directions: vec![Vec::new(); n],
        }
    }

    fn direction(axis: [[f64; 2]; 2]) -> [f64; 2] {
        let d = [axis[1][0] - axis[0][0], axis[1][1] - axis[0][1]];
        let length = d[0].hypot(d[1]).max(1e-9);
        [d[0] / length, d[1] / length]
    }

    pub(super) fn allows(&self, axis: [[f64; 2]; 2]) -> bool {
        let d = Self::direction(axis);
        touched(self.w, self.h, &self.labels, axis, self.radius)
            .iter()
            .all(|&id| {
                Some(id) == self.frame
                    || self.directions[id]
                        .iter()
                        .all(|old| (old[0] * d[0] + old[1] * d[1]).abs() <= self.cosine + 1e-9)
            })
    }

    pub(super) fn record(&mut self, axis: [[f64; 2]; 2]) {
        let d = Self::direction(axis);
        for id in touched(self.w, self.h, &self.labels, axis, self.radius) {
            if Some(id) != self.frame {
                self.directions[id].push(d);
            }
        }
    }
}

pub(super) fn touched(
    w: usize,
    h: usize,
    label: &[u32],
    axis: [[f64; 2]; 2],
    radius: i64,
) -> Vec<usize> {
    let d = [axis[1][0] - axis[0][0], axis[1][1] - axis[0][1]];
    let length = d[0].hypot(d[1]).max(1e-9);
    let d = [d[0] / length, d[1] / length];
    let pad = (radius + 1) / 2 + 1;
    let mut ids = Vec::new();
    walk(axis[0], axis[1], w, h, |i, _| {
        let (x, y) = ((i % w) as i64, (i / w) as i64);
        for shift in -pad..=pad {
            let xx = x + (-d[1] * shift as f64).round() as i64;
            let yy = y + (d[0] * shift as f64).round() as i64;
            if xx >= 0 && yy >= 0 && xx < w as i64 && yy < h as i64 {
                let id = label[yy as usize * w + xx as usize] as usize;
                if id > 0 {
                    ids.push(id);
                }
            }
        }
    });
    ids.sort_unstable();
    ids.dedup();
    ids
}

struct Candidate {
    axis: [[f64; 2]; 2],
    direction: [f64; 2],
    islands: Vec<usize>,
    near: Vec<usize>,
}

fn root(groups: &[usize], mut i: usize) -> usize {
    while groups[i] != i {
        i = groups[i];
    }
    i
}

fn intersects(a: [[f64; 2]; 2], b: [[f64; 2]; 2]) -> bool {
    let cross = |a: [f64; 2], b: [f64; 2]| a[0] * b[1] - a[1] * b[0];
    let sub = |a: [f64; 2], b: [f64; 2]| [a[0] - b[0], a[1] - b[1]];
    let (u, v) = (sub(a[1], a[0]), sub(b[1], b[0]));
    let den = cross(u, v);
    if den.abs() < 1e-9 {
        return false;
    }
    let d = sub(b[0], a[0]);
    let (t, s) = (cross(d, v) / den, cross(d, u) / den);
    (0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&s)
}

/// Search bounded, tile-wide line samples. Each selected strip keeps its whole axis.
pub(super) fn plan(
    w: usize,
    h: usize,
    label: &[u32],
    frame: usize,
    radius: i64,
    avoid: &[bool],
    requested: usize,
    min_angle: f64,
) -> Vec<[[f64; 2]; 2]> {
    let n = label.iter().copied().max().unwrap_or(0) as usize + 1;
    let mut centres = vec![[0.0; 2]; n];
    let mut areas = vec![0usize; n];
    for (i, &id) in label.iter().enumerate() {
        if id > 0 {
            let id = id as usize;
            centres[id][0] += (i % w) as f64;
            centres[id][1] += (i / w) as f64;
            areas[id] += 1;
        }
    }
    for (centre, &area) in centres.iter_mut().zip(&areas) {
        if area > 0 {
            centre[0] /= area as f64;
            centre[1] /= area as f64;
        }
    }
    let mut angles: Vec<f64> = (0..18)
        .map(|i| i as f64 * std::f64::consts::PI / 18.0)
        .collect();
    let diagonal = (h as f64).atan2(w as f64);
    angles.extend([diagonal, std::f64::consts::PI - diagonal]);
    let mut candidates = Vec::new();
    let mut seen = vec![0usize; n];
    let mut seen_near = vec![0usize; n];
    let mut generation = 0usize;
    let pad = (radius + 1) / 2 + 1;
    let available: Vec<_> = (1..n).filter(|&i| areas[i] > 0).collect();
    for (direction_index, theta) in angles.into_iter().enumerate() {
        let d = [theta.cos(), theta.sin()];
        let project = |p: [f64; 2]| -d[1] * p[0] + d[0] * p[1];
        let corners = [
            [0.0, 0.0],
            [w as f64 - 1.0, 0.0],
            [0.0, h as f64 - 1.0],
            [w as f64 - 1.0, h as f64 - 1.0],
        ]
        .map(project);
        let low = corners.into_iter().fold(f64::INFINITY, f64::min);
        let high = corners.into_iter().fold(f64::NEG_INFINITY, f64::max);
        let mut offsets: Vec<i64> = (0..128)
            .map(|k| ((low + (high - low) * k as f64 / 127.0) * 2.0).round() as i64)
            .collect();
        let samples = available.len().min(128);
        for k in 0..samples {
            offsets.push(
                (project(centres[available[k * available.len() / samples]]) * 2.0).round() as i64,
            );
        }
        offsets.sort_unstable();
        offsets.dedup();
        for offset in offsets {
            let Some(axis) = clipped_axis(w, h, d, offset as f64 * 0.5) else {
                continue;
            };
            generation += 1;
            let mut islands = Vec::new();
            let mut near = Vec::new();
            let mut blocked = false;
            walk(axis[0], axis[1], w, h, |i, _| {
                let id = label[i] as usize;
                if id > 0 && seen[id] != generation {
                    seen[id] = generation;
                    islands.push(id);
                }
                let (x, y) = ((i % w) as i64, (i / w) as i64);
                for shift in -pad..=pad {
                    let xx = x + (-d[1] * shift as f64).round() as i64;
                    let yy = y + (d[0] * shift as f64).round() as i64;
                    if xx < 0 || yy < 0 || xx >= w as i64 || yy >= h as i64 {
                        continue;
                    }
                    let j = yy as usize * w + xx as usize;
                    blocked |= avoid[j];
                    let id = label[j] as usize;
                    if id > 0 && seen_near[id] != generation {
                        seen_near[id] = generation;
                        near.push(id);
                    }
                }
            });
            if !blocked && islands.iter().any(|&id| id != frame) {
                islands.sort_unstable();
                candidates.push(Candidate {
                    axis,
                    direction: d,
                    islands,
                    near,
                });
            }
        }
        crate::progress::step(
            &format!("sampling tile-wide lines {}/20", direction_index + 1),
            0.35 * (direction_index + 1) as f64 / 20.0,
        );
    }
    let mut groups: Vec<_> = (0..n).collect();
    let mut selected: Vec<usize> = Vec::new();
    let mut directions = vec![Vec::<[f64; 2]>::new(); n];
    let mut counts = vec![0usize; n];
    let cosine = min_angle.to_radians().cos();
    let mut used = vec![false; candidates.len()];
    loop {
        let frame_group = root(&groups, frame);
        let mut sizes = vec![0usize; n];
        for &id in &available {
            sizes[root(&groups, id)] += 1;
        }
        let mut best: Option<(usize, usize, usize, f64, usize)> = None;
        for (i, candidate) in candidates.iter().enumerate() {
            if used[i]
                || candidate.near.iter().any(|&id| {
                    id != frame
                        && directions[id].iter().any(|d| {
                            (d[0] * candidate.direction[0] + d[1] * candidate.direction[1]).abs()
                                > cosine + 1e-9
                        })
                })
            {
                continue;
            }
            let mut roots: Vec<usize> = candidate
                .islands
                .iter()
                .map(|&id| root(&groups, id))
                .collect();
            for &j in &selected {
                if intersects(candidate.axis, candidates[j].axis) {
                    roots.push(root(&groups, candidates[j].islands[0]));
                }
            }
            roots.sort_unstable();
            roots.dedup();
            if candidate.islands.len() == 1 && !roots.contains(&frame_group) {
                continue;
            }
            let gain = if roots.contains(&frame_group) {
                roots
                    .iter()
                    .filter(|&&r| r != frame_group)
                    .map(|&r| sizes[r])
                    .sum()
            } else {
                0
            };
            let coverage = candidate
                .islands
                .iter()
                .filter(|&&id| id != frame && counts[id] < requested)
                .count();
            if gain == 0 && coverage == 0 {
                continue;
            }
            let grazes = candidate.near.len().saturating_sub(candidate.islands.len());
            let middle = [
                (candidate.axis[0][0] + candidate.axis[1][0]) * 0.5,
                (candidate.axis[0][1] + candidate.axis[1][1]) * 0.5,
            ];
            let spacing = selected
                .iter()
                .map(|&j| {
                    let old = &candidates[j];
                    ((middle[0] - old.axis[0][0]) * old.direction[1]
                        - (middle[1] - old.axis[0][1]) * old.direction[0])
                        .abs()
                })
                .fold(f64::INFINITY, f64::min);
            if best.is_none_or(|b| {
                (gain, coverage) > (b.0, b.1)
                    || ((gain, coverage) == (b.0, b.1)
                        && (grazes < b.2 || (grazes == b.2 && spacing > b.3)))
            }) {
                best = Some((gain, coverage, grazes, spacing, i));
            }
        }
        let Some((gain, coverage, _, _, index)) = best else {
            break;
        };
        if requested == 1 && !selected.is_empty() && gain <= 1 && coverage <= 1 {
            break;
        }
        used[index] = true;
        let candidate = &candidates[index];
        let a = root(&groups, candidate.islands[0]);
        for &id in &candidate.islands {
            let b = root(&groups, id);
            groups[b] = a;
            counts[id] += 1;
        }
        for &id in &candidate.near {
            if id != frame {
                directions[id].push(candidate.direction);
            }
        }
        for &j in &selected {
            if intersects(candidate.axis, candidates[j].axis) {
                let a = root(&groups, a);
                let b = root(&groups, candidates[j].islands[0]);
                groups[b] = a;
            }
        }
        selected.push(index);
        let remaining = available
            .iter()
            .filter(|&&id| root(&groups, id) != root(&groups, frame))
            .count();
        crate::progress::step(
            &format!(
                "selected {} tile-wide lines; {remaining} islands disconnected",
                selected.len()
            ),
            0.35 + 0.65 * (1.0 - remaining as f64 / available.len().max(1) as f64),
        );
        if remaining == 0
            && available
                .iter()
                .all(|&id| id == frame || counts[id] >= requested)
        {
            break;
        }
    }
    selected.into_iter().map(|i| candidates[i].axis).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (usize, usize, Vec<u32>) {
        let (w, h) = (70, 50);
        let label = (0..w * h)
            .map(|i| {
                let (x, y) = (i % w, i / w);
                if x < 3 || y < 3 || x >= w - 3 || y >= h - 3 {
                    1
                } else if (20..25).contains(&x) && (22..28).contains(&y) {
                    2
                } else if (33..38).contains(&x) && (22..28).contains(&y) {
                    3
                } else if (46..51).contains(&x) && (22..28).contains(&y) {
                    4
                } else {
                    0
                }
            })
            .collect();
        (w, h, label)
    }

    #[test]
    fn spans_the_tile_and_supports_a_row_of_islands() {
        let (w, h, label) = fixture();
        let axes = plan(w, h, &label, 1, 2, &vec![false; w * h], 1, 45.0);
        assert_eq!(axes.len(), 1);
        let mut touched = [false; 5];
        walk(axes[0][0], axes[0][1], w, h, |i, _| {
            touched[label[i] as usize] = true;
        });
        assert!(touched[1..].iter().all(|&v| v));
        let length = (axes[0][1][0] - axes[0][0][0]).hypot(axes[0][1][1] - axes[0][0][1]);
        assert!(length > 65.0);
    }

    #[test]
    fn pocket_crossings_are_rejected() {
        let (w, h, label) = fixture();
        let avoid: Vec<_> = (0..w * h).map(|i| (8..62).contains(&(i % w))).collect();
        assert!(plan(w, h, &label, 1, 2, &avoid, 1, 45.0).is_empty());
    }

    #[test]
    fn strips_respect_angles_at_every_touched_island() {
        let (w, h, label) = fixture();
        let axes = plan(w, h, &label, 1, 2, &vec![false; w * h], 2, 45.0);
        assert!(axes.len() >= 2);
        let mut per_island = vec![Vec::<[f64; 2]>::new(); 5];
        for axis in axes {
            let d = [axis[1][0] - axis[0][0], axis[1][1] - axis[0][1]];
            let length = d[0].hypot(d[1]);
            let d = [d[0] / length, d[1] / length];
            for id in touched(w, h, &label, axis, 2) {
                if id == 1 {
                    continue;
                }
                for old in &per_island[id] {
                    assert!(
                        (d[0] * old[0] + d[1] * old[1]).abs() <= 45f64.to_radians().cos() + 1e-9
                    );
                }
                per_island[id].push(d);
            }
        }
    }

    #[test]
    fn corrective_bridges_check_all_previous_directions() {
        let (w, h, labels) = fixture();
        let mut angles = Angles::new(w, h, labels, Some(1), 2, 45.0);
        let horizontal = [[10.0, 25.0], [60.0, 25.0]];
        let vertical = [[22.0, 5.0], [22.0, 45.0]];
        let diagonal = [[15.0, 5.0], [29.0, 45.0]];
        angles.record(horizontal);
        assert!(!angles.allows(horizontal));
        assert!(angles.allows(vertical));
        angles.record(vertical);
        assert!(!angles.allows(diagonal));
        assert!(!angles.allows(horizontal));
    }
}
