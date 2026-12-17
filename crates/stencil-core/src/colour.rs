//! Colour nodes: reduction to a flat palette, splitting a palette into masks, and tone patterns.

use crate::graph::{Mask, RgbImage};
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};

pub(crate) fn srgb_to_lab(rgb: [u8; 3]) -> [f32; 3] {
    let lin = |c: u8| {
        let c = c as f32 / 255.0;
        if c > 0.04045 {
            ((c + 0.055) / 1.055).powf(2.4)
        } else {
            c / 12.92
        }
    };
    let (r, g, b) = (lin(rgb[0]), lin(rgb[1]), lin(rgb[2]));
    let x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
    let y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
    let f = |t: f32| {
        if t > 0.008856 {
            t.cbrt()
        } else {
            7.787 * t + 16.0 / 116.0
        }
    };
    let (fx, fy, fz) = (f(x), f(y), f(z));
    [116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)]
}

fn gaussian_blur(img: &RgbImage, sigma: f32) -> RgbImage {
    let r = (sigma * 3.0).ceil() as i32;
    let k: Vec<f32> = (-r..=r)
        .map(|i| (-(i * i) as f32 / (2.0 * sigma * sigma)).exp())
        .collect();
    let total: f32 = k.iter().sum();
    let (w, h) = (img.w as i32, img.h as i32);
    let pass = |src: &[f32], horizontal: bool| {
        let mut dst = vec![0f32; src.len()];
        for y in 0..h {
            for x in 0..w {
                for c in 0..3 {
                    let mut acc = 0.0;
                    for (i, kv) in k.iter().enumerate() {
                        let o = i as i32 - r;
                        let (sx, sy) = if horizontal {
                            ((x + o).clamp(0, w - 1), y)
                        } else {
                            (x, (y + o).clamp(0, h - 1))
                        };
                        acc += kv * src[((sy * w + sx) * 3) as usize + c];
                    }
                    dst[((y * w + x) * 3) as usize + c] = acc / total;
                }
            }
        }
        dst
    };
    let start: Vec<f32> = img.rgb.iter().map(|&v| v as f32).collect();
    let out = pass(&pass(&start, true), false);
    RgbImage {
        w: img.w,
        h: img.h,
        rgb: out
            .iter()
            .map(|v| v.round().clamp(0.0, 255.0) as u8)
            .collect(),
    }
}

fn edge_preserving_blur(img: &RgbImage, sigma: f32, sensitivity: f32) -> RgbImage {
    let radius = (sigma * 2.0).ceil() as i32;
    let spatial: Vec<f32> = (-radius..=radius)
        .map(|i| (-(i * i) as f32 / (2.0 * sigma * sigma)).exp())
        .collect();
    let (w, h) = (img.w as i32, img.h as i32);
    let pass = |src: &[u8], horizontal: bool| {
        let mut dst = vec![0u8; src.len()];
        for y in 0..h {
            for x in 0..w {
                let i = ((y * w + x) * 3) as usize;
                let mut sum = [0.0f32; 3];
                let mut total = 0.0;
                for (offset, spatial_weight) in (-radius..=radius).zip(&spatial) {
                    let (sx, sy) = if horizontal {
                        ((x + offset).clamp(0, w - 1), y)
                    } else {
                        (x, (y + offset).clamp(0, h - 1))
                    };
                    let j = ((sy * w + sx) * 3) as usize;
                    let colour_distance: f32 = (0..3)
                        .map(|c| (src[i + c] as f32 - src[j + c] as f32).powi(2))
                        .sum();
                    let weight = spatial_weight
                        * (-colour_distance / (2.0 * sensitivity * sensitivity)).exp();
                    for c in 0..3 {
                        sum[c] += weight * src[j + c] as f32;
                    }
                    total += weight;
                }
                for c in 0..3 {
                    dst[i + c] = (sum[c] / total).round().clamp(0.0, 255.0) as u8;
                }
            }
        }
        dst
    };
    RgbImage {
        w: img.w,
        h: img.h,
        rgb: pass(&pass(&img.rgb, true), false),
    }
}

/// Deterministic xorshift so the same picture always reduces to the same palette.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
}

fn dist2(a: &[f32; 3], b: &[f32; 3]) -> f32 {
    (a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)
}

/// Quantises to `k` colours with k-means in Lab space; every region ends up one flat colour.
pub fn reduce(img: &RgbImage, k: usize, blur_px: f32) -> RgbImage {
    reduce_with_smoothing(img, k, blur_px, 0.0, 30.0)
}

pub fn reduce_with_smoothing(
    img: &RgbImage,
    k: usize,
    blur_px: f32,
    edge_blur_px: f32,
    edge_sensitivity: f32,
) -> RgbImage {
    let src = if blur_px > 0.0 {
        gaussian_blur(img, blur_px)
    } else {
        RgbImage {
            w: img.w,
            h: img.h,
            rgb: img.rgb.clone(),
        }
    };
    let src = if edge_blur_px > 0.0 {
        edge_preserving_blur(&src, edge_blur_px, edge_sensitivity.max(1.0))
    } else {
        src
    };
    let lab: Vec<[f32; 3]> = src
        .rgb
        .chunks_exact(3)
        .map(|c| srgb_to_lab([c[0], c[1], c[2]]))
        .collect();
    let step = (lab.len() / 20000).max(1);
    let sample: Vec<[f32; 3]> = lab.iter().step_by(step).copied().collect();

    let mut rng = Rng(0x9E3779B97F4A7C15);
    let mut centres = vec![sample[(rng.next() * sample.len() as f64) as usize % sample.len()]];
    while centres.len() < k {
        let d: Vec<f32> = sample
            .iter()
            .map(|s| centres.iter().map(|c| dist2(s, c)).fold(f32::MAX, f32::min))
            .collect();
        let total: f32 = d.iter().sum();
        if total <= 0.0 {
            break;
        }
        let mut pick = rng.next() as f32 * total;
        let mut chosen = sample.len() - 1;
        for (i, v) in d.iter().enumerate() {
            if pick <= *v {
                chosen = i;
                break;
            }
            pick -= v;
        }
        centres.push(sample[chosen]);
    }
    let nearest = |p: &[f32; 3], centres: &[[f32; 3]]| {
        centres
            .iter()
            .enumerate()
            .map(|(i, c)| (i, dist2(p, c)))
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map_or(0, |x| x.0)
    };
    for _ in 0..25 {
        let mut sum = vec![[0f32; 3]; centres.len()];
        let mut cnt = vec![0usize; centres.len()];
        for s in &sample {
            let i = nearest(s, &centres);
            for c in 0..3 {
                sum[i][c] += s[c];
            }
            cnt[i] += 1;
        }
        let mut moved = 0.0;
        for i in 0..centres.len() {
            if cnt[i] > 0 {
                let n = [
                    sum[i][0] / cnt[i] as f32,
                    sum[i][1] / cnt[i] as f32,
                    sum[i][2] / cnt[i] as f32,
                ];
                moved += dist2(&n, &centres[i]);
                centres[i] = n;
            }
        }
        if moved < 1e-3 {
            break;
        }
    }
    let idx: Vec<usize> = lab.iter().map(|p| nearest(p, &centres)).collect();
    let mut sum = vec![[0f64; 3]; centres.len()];
    let mut cnt = vec![0usize; centres.len()];
    for (p, &i) in src.rgb.chunks_exact(3).zip(&idx) {
        for c in 0..3 {
            sum[i][c] += p[c] as f64;
        }
        cnt[i] += 1;
    }
    let palette: Vec<[u8; 3]> = (0..centres.len())
        .map(|i| {
            if cnt[i] == 0 {
                [0; 3]
            } else {
                [0, 1, 2].map(|c| (sum[i][c] / cnt[i] as f64).round() as u8)
            }
        })
        .collect();
    let mut rgb = Vec::with_capacity(src.rgb.len());
    for &i in &idx {
        rgb.extend_from_slice(&palette[i]);
    }
    RgbImage {
        w: src.w,
        h: src.h,
        rgb,
    }
}

fn luminance(c: [u8; 3]) -> f64 {
    0.299 * c[0] as f64 + 0.587 * c[1] as f64 + 0.114 * c[2] as f64
}

/// The flat colours of an image with the index of each pixel, darkest first (lightest first if `invert`).
pub fn palette_of(img: &RgbImage, invert: bool) -> (Vec<[u8; 3]>, Vec<usize>) {
    let mut seen: HashMap<[u8; 3], usize> = HashMap::new();
    let mut colours: Vec<[u8; 3]> = Vec::new();
    let raw: Vec<usize> = img
        .rgb
        .chunks_exact(3)
        .map(|c| {
            *seen.entry([c[0], c[1], c[2]]).or_insert_with(|| {
                colours.push([c[0], c[1], c[2]]);
                colours.len() - 1
            })
        })
        .collect();
    let mut order: Vec<usize> = (0..colours.len()).collect();
    order.sort_by(|&a, &b| {
        let (la, lb) = (luminance(colours[a]), luminance(colours[b]));
        let o = la.total_cmp(&lb);
        if invert {
            o.reverse()
        } else {
            o
        }
    });
    let mut rank = vec![0; colours.len()];
    for (r, &o) in order.iter().enumerate() {
        rank[o] = r;
    }
    (
        order.iter().map(|&o| colours[o]).collect(),
        raw.iter().map(|&i| rank[i]).collect(),
    )
}

/// Merge small four-connected colour regions into their largest shared-boundary neighbour.
pub fn clean_colour_regions(img: &RgbImage, min_area: usize) -> Result<RgbImage, String> {
    let mut distinct = std::collections::HashSet::new();
    for pixel in img.rgb.chunks_exact(3) {
        distinct.insert([pixel[0], pixel[1], pixel[2]]);
        if distinct.len() > 256 {
            return Err(
                "more than 256 colours found; reduce the image before removing colour specks"
                    .into(),
            );
        }
    }
    let (colours, pixels) = palette_of(img, false);
    if min_area <= 1 || pixels.is_empty() {
        return Ok(RgbImage {
            w: img.w,
            h: img.h,
            rgb: img.rgb.clone(),
        });
    }
    let mut labels = vec![usize::MAX; pixels.len()];
    let mut areas = Vec::new();
    let mut region_colours = Vec::new();
    let mut stack = Vec::new();
    for start in 0..pixels.len() {
        if labels[start] != usize::MAX {
            continue;
        }
        let id = areas.len();
        let colour = pixels[start];
        let mut area = 0;
        labels[start] = id;
        stack.push(start);
        while let Some(i) = stack.pop() {
            area += 1;
            let (x, y) = (i % img.w, i / img.w);
            let mut visit = |j| {
                if labels[j] == usize::MAX && pixels[j] == colour {
                    labels[j] = id;
                    stack.push(j);
                }
            };
            if x > 0 {
                visit(i - 1);
            }
            if x + 1 < img.w {
                visit(i + 1);
            }
            if y > 0 {
                visit(i - img.w);
            }
            if y + 1 < img.h {
                visit(i + img.w);
            }
        }
        areas.push(area);
        region_colours.push(colour);
    }
    let mut neighbours: Vec<HashMap<usize, usize>> = vec![HashMap::new(); areas.len()];
    for i in 0..pixels.len() {
        let (x, y) = (i % img.w, i / img.w);
        for j in [
            if x + 1 < img.w { Some(i + 1) } else { None },
            if y + 1 < img.h { Some(i + img.w) } else { None },
        ]
        .into_iter()
        .flatten()
        {
            let (a, b) = (labels[i], labels[j]);
            if a != b {
                *neighbours[a].entry(b).or_default() += 1;
                *neighbours[b].entry(a).or_default() += 1;
            }
        }
    }
    let mut parent: Vec<usize> = (0..areas.len()).collect();
    let mut queue: BinaryHeap<Reverse<(usize, usize)>> = areas
        .iter()
        .copied()
        .enumerate()
        .filter_map(|(id, area)| (area < min_area).then_some(Reverse((area, id))))
        .collect();
    while let Some(Reverse((area, id))) = queue.pop() {
        if parent[id] != id || areas[id] != area || area >= min_area {
            continue;
        }
        let Some(target) = neighbours[id]
            .iter()
            .max_by_key(|&(other, boundary)| (*boundary, areas[*other], Reverse(*other)))
            .map(|(&other, _)| other)
        else {
            continue;
        };
        let mut merge = vec![id];
        while let Some(source) = merge.pop() {
            let edges = std::mem::take(&mut neighbours[source]);
            neighbours[target].remove(&source);
            for (other, length) in edges {
                if other == target {
                    continue;
                }
                neighbours[other].remove(&source);
                *neighbours[other].entry(target).or_default() += length;
                *neighbours[target].entry(other).or_default() += length;
            }
            parent[source] = target;
            areas[target] += areas[source];
            let same_colour = neighbours[target]
                .keys()
                .copied()
                .filter(|&other| {
                    region_colours[other] == region_colours[target] && !merge.contains(&other)
                })
                .collect::<Vec<_>>();
            merge.extend(same_colour);
        }
        if areas[target] < min_area {
            queue.push(Reverse((areas[target], target)));
        }
    }
    let mut rgb = Vec::with_capacity(img.rgb.len());
    for &label in &labels {
        let mut root = label;
        while parent[root] != root {
            root = parent[root];
        }
        let mut current = label;
        while parent[current] != root {
            let next = parent[current];
            parent[current] = root;
            current = next;
        }
        rgb.extend_from_slice(&colours[region_colours[root]]);
    }
    Ok(RgbImage {
        w: img.w,
        h: img.h,
        rgb,
    })
}

fn keep_large_regions(m: &mut [bool], w: usize, h: usize, min_px: usize) {
    let mut seen = vec![false; m.len()];
    let mut stack = Vec::new();
    for s in 0..m.len() {
        if !m[s] || seen[s] {
            continue;
        }
        let mut region = vec![s];
        seen[s] = true;
        stack.push(s);
        while let Some(i) = stack.pop() {
            let (x, y) = (i % w, i / w);
            let mut visit = |j: usize| {
                if m[j] && !seen[j] {
                    seen[j] = true;
                    region.push(j);
                    stack.push(j);
                }
            };
            if x > 0 {
                visit(i - 1)
            }
            if x + 1 < w {
                visit(i + 1)
            }
            if y > 0 {
                visit(i - w)
            }
            if y + 1 < h {
                visit(i + w)
            }
        }
        if region.len() < min_px {
            for j in region {
                m[j] = false;
            }
        }
    }
}

pub struct Split {
    pub masks: Vec<Mask>,
    pub palette: RgbImage,
    pub notes: Vec<String>,
}

/// One mask per flat colour; an image with more colours than `max_colours` is reduced first.
pub fn split(img: &RgbImage, invert: bool, max_colours: usize, min_area_pct: f64) -> Split {
    let mut notes = Vec::new();
    let (mut colours, mut idx) = palette_of(img, invert);
    if colours.len() > max_colours {
        notes.push(format!(
            "{} colours found: reducing to {max_colours}",
            colours.len()
        ));
        let r = reduce(img, max_colours, 0.0);
        (colours, idx) = palette_of(&r, invert);
    }
    let total = img.w * img.h;
    let mut masks = Vec::new();
    for (k, c) in colours.iter().enumerate() {
        let mut paint: Vec<bool> = idx.iter().map(|&i| i == k).collect();
        if min_area_pct > 0.0 {
            keep_large_regions(
                &mut paint,
                img.w,
                img.h,
                (min_area_pct / 100.0 * total as f64).ceil() as usize,
            );
        }
        let pct = paint.iter().filter(|&&p| p).count() as f64 * 100.0 / total as f64;
        notes.push(format!(
            "colour {}: ({}, {}, {}), {pct:.1}% of the image",
            k + 1,
            c[0],
            c[1],
            c[2]
        ));
        masks.push(Mask {
            w: img.w,
            h: img.h,
            paint,
        });
    }
    let sw = 40;
    let (pw, ph) = (sw * colours.len().max(1), sw);
    let mut rgb = vec![0u8; pw * ph * 3];
    for y in 0..ph {
        for x in 0..pw {
            rgb[(y * pw + x) * 3..][..3]
                .copy_from_slice(&colours[(x / sw).min(colours.len().saturating_sub(1))]);
        }
    }
    Split {
        masks,
        palette: RgbImage { w: pw, h: ph, rgb },
        notes,
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Pattern {
    Lines,
    Dots,
    Cross,
    Checker,
    Solid,
    Empty,
}

impl Pattern {
    pub fn parse(s: &str) -> Option<Pattern> {
        Some(match s {
            "lines" => Pattern::Lines,
            "dots" => Pattern::Dots,
            "crosshatch" => Pattern::Cross,
            "checker" => Pattern::Checker,
            "solid" => Pattern::Solid,
            "empty" => Pattern::Empty,
            _ => return None,
        })
    }
    pub fn name(self) -> &'static str {
        match self {
            Pattern::Lines => "lines",
            Pattern::Dots => "dots",
            Pattern::Cross => "crosshatch",
            Pattern::Checker => "checker",
            Pattern::Solid => "solid",
            Pattern::Empty => "empty",
        }
    }
}

fn lines(x: f64, y: f64, spacing: f64, cov: f64, angle: f64) -> bool {
    let a = angle.to_radians();
    (x * a.cos() + y * a.sin()).rem_euclid(spacing) < cov * spacing
}

fn dots(x: f64, y: f64, spacing: f64, cov: f64, angle: f64) -> bool {
    let a = angle.to_radians();
    let (u, v) = (x * a.cos() + y * a.sin(), -x * a.sin() + y * a.cos());
    let row = spacing * 3f64.sqrt() / 2.0;
    let r = (cov * spacing * row / std::f64::consts::PI)
        .sqrt()
        .min(spacing * 0.5);
    [(0.0, 0.0), (spacing / 2.0, row)].iter().any(|&(ou, ov)| {
        let du = (u - ou + spacing / 2.0).rem_euclid(spacing) - spacing / 2.0;
        let dv = (v - ov + row).rem_euclid(2.0 * row) - row;
        du * du + dv * dv <= r * r
    })
}

fn checker(x: f64, y: f64, spacing: f64, angle: f64) -> bool {
    let a = angle.to_radians();
    let (u, v) = (x * a.cos() + y * a.sin(), -x * a.sin() + y * a.cos());
    ((u / spacing).floor() + (v / spacing).floor()).rem_euclid(2.0) == 0.0
}

pub fn pattern_at(kind: Pattern, x: f64, y: f64, spacing: f64, cov: f64, angle: f64) -> bool {
    match kind {
        Pattern::Lines => lines(x, y, spacing, cov, angle),
        Pattern::Dots => dots(x, y, spacing, cov, angle),
        Pattern::Cross => {
            let c = 1.0 - (1.0 - cov).sqrt();
            lines(x, y, spacing, c, angle) || lines(x, y, spacing, c, angle + 90.0)
        }
        Pattern::Checker => checker(x, y, spacing, angle),
        Pattern::Solid => true,
        Pattern::Empty => false,
    }
}

/// Per-tone overrides; `kind: None` means automatic, `spacing`/`cover` of 0 mean the defaults.
#[derive(Clone, Copy)]
pub struct Tone {
    pub kind: Option<Pattern>,
    pub spacing_mm: f64,
    pub cover_pct: f64,
}

pub struct ToneParams {
    pub plate_width_mm: f64,
    pub invert: bool,
    pub default_kind: Option<Pattern>,
    pub spacing_mm: f64,
    pub angle: f64,
    pub tones: Vec<Tone>,
}

pub struct Toned {
    pub mask: Mask,
    pub tones: RgbImage,
    pub notes: Vec<String>,
    pub colours: Vec<[u8; 3]>,
}

pub const MAX_RUNGS: usize = 8;

/// Ranks the colours by lightness: darkest solid, lightest empty, the tones between get thinning patterns.
pub fn tone_patterns(img: &RgbImage, p: &ToneParams) -> Result<Toned, String> {
    let (colours, tone_idx) = palette_of(img, p.invert);
    let n = colours.len();
    if n > MAX_RUNGS + 2 {
        return Err(format!(
            "{n} colours found, at most {} are supported: reduce the colours first",
            MAX_RUNGS + 2
        ));
    }
    let mm = p.plate_width_mm / img.w as f64;
    let mut notes = Vec::new();
    let mut levels: Vec<(Pattern, f64, f64)> = Vec::new();
    for r in 0..n {
        let (kind, mut cov, spacing);
        if r == 0 {
            (kind, cov) = (Some(Pattern::Solid), 1.0);
            spacing = 0.0;
        } else if r == n - 1 {
            (kind, cov) = (Some(Pattern::Empty), 0.0);
            spacing = 0.0;
        } else {
            let t = p.tones.get(r - 1).copied().unwrap_or(Tone {
                kind: None,
                spacing_mm: 0.0,
                cover_pct: 0.0,
            });
            kind = t.kind.or(p.default_kind);
            cov = t.cover_pct / 100.0;
            if cov == 0.0 {
                cov = 1.0 - r as f64 / (n - 1) as f64;
            }
            spacing = if t.spacing_mm > 0.0 {
                t.spacing_mm
            } else {
                p.spacing_mm
            };
        }
        let mut kind = kind.unwrap_or(if cov >= 0.5 {
            Pattern::Lines
        } else {
            Pattern::Dots
        });
        if spacing <= 0.0 && kind != Pattern::Solid && kind != Pattern::Empty {
            kind = Pattern::Solid;
        }
        if r > 0 && r < n - 1 {
            notes.push(format!(
                "tone {r}: {} {spacing} mm, {:.0}%",
                kind.name(),
                cov * 100.0
            ));
        }
        levels.push((kind, cov, spacing));
    }
    let mut paint = vec![false; img.w * img.h];
    for (i, &r) in tone_idx.iter().enumerate() {
        let (kind, cov, spacing) = levels[r];
        let angle = if kind == Pattern::Dots {
            p.angle
        } else {
            p.angle + (r % 2) as f64 * 90.0
        };
        let (x, y) = ((i % img.w) as f64 * mm, (i / img.w) as f64 * mm);
        paint[i] = pattern_at(kind, x, y, spacing, cov, angle);
    }
    let rgb = tone_idx
        .iter()
        .flat_map(|&r| {
            let g = (255.0 * (1.0 - levels[r].1)) as u8;
            [g, g, g]
        })
        .collect();
    Ok(Toned {
        mask: Mask {
            w: img.w,
            h: img.h,
            paint,
        },
        tones: RgbImage {
            w: img.w,
            h: img.h,
            rgb,
        },
        notes,
        colours,
    })
}

pub struct LatticeTone {
    pub kind: String,
    pub spacing_mm: f64,
    pub cover_pct: f64,
    pub angle: f64,
    pub invert: bool,
}

pub struct LatticeParams {
    pub plate_width_mm: f64,
    pub invert: bool,
    pub default_kind: String,
    pub spacing_mm: f64,
    pub angle: f64,
    pub tones: Vec<LatticeTone>,
}

fn automatic_lattice_kind(rank: usize, colour_count: usize) -> &'static str {
    if rank == 0 {
        "solid"
    } else if rank + 1 == colour_count {
        "empty"
    } else {
        crate::lattice::LATTICES[(rank - 1) % crate::lattice::LATTICES.len()]
    }
}

fn automatic_paint_coverage(brightness: f64) -> f64 {
    0.1 + 0.8 * brightness
}

/// Dark colours open fully, light colours retain material, and intermediate colours are latticed.
pub fn lattice_patterns(img: &RgbImage, p: &LatticeParams) -> Result<Toned, String> {
    let (colours, tone_idx) = palette_of(img, p.invert);
    if colours.len() > MAX_RUNGS + 2 {
        return Err(format!(
            "{} colours found, at most {} are supported: reduce the colours first",
            colours.len(),
            MAX_RUNGS + 2
        ));
    }
    struct Level {
        legacy: Option<Pattern>,
        coverage: f64,
        spacing: f64,
        angle: f64,
        sin: f64,
        cos: f64,
        tile: Option<crate::lattice::LatticeTile>,
        threshold: f64,
        invert: bool,
    }
    let mut notes = Vec::new();
    let mut levels = Vec::new();
    for (r, colour) in colours.iter().enumerate() {
        let tone = p.tones.get(r);
        let selected = tone
            .map(|t| t.kind.as_str())
            .filter(|s| *s != "auto")
            .or_else(|| (p.default_kind != "auto").then_some(p.default_kind.as_str()))
            .unwrap_or_else(|| automatic_lattice_kind(r, colours.len()));
        let brightness = luminance(*colour) / 255.0;
        let brightness = if p.invert {
            1.0 - brightness
        } else {
            brightness
        };
        let mut coverage = tone
            .map(|t| t.cover_pct / 100.0)
            .filter(|&c| c > 0.0)
            .unwrap_or_else(|| automatic_paint_coverage(brightness));
        let spacing = tone
            .map(|t| t.spacing_mm)
            .filter(|&s| s > 0.0)
            .unwrap_or(p.spacing_mm);
        let angle = tone
            .map(|t| t.angle)
            .filter(|&a| a >= 0.0)
            .unwrap_or(p.angle);
        let tile = crate::lattice::LatticeTile::new(selected);
        let legacy = Pattern::parse(selected);
        if tile.is_none() && legacy.is_none() {
            return Err(format!("unknown pattern '{selected}'"));
        }
        coverage = match legacy {
            Some(Pattern::Solid) => 1.0,
            Some(Pattern::Empty) => 0.0,
            Some(Pattern::Checker) if spacing > 0.0 => 0.5,
            _ if spacing <= 0.0 => 1.0,
            _ => coverage,
        };
        let threshold = tile.as_ref().map_or(0.0, |t| t.threshold(coverage));
        let (sin, cos) = angle.to_radians().sin_cos();
        notes.push(format!(
            "colour {}: {selected} {spacing} mm, {:.0}%",
            r + 1,
            if tone.is_some_and(|t| t.invert) {
                1.0 - coverage
            } else {
                coverage
            } * 100.0
        ));
        levels.push(Level {
            legacy,
            coverage,
            spacing,
            angle,
            sin,
            cos,
            tile,
            threshold,
            invert: tone.is_some_and(|t| t.invert),
        });
    }
    let mm = p.plate_width_mm / img.w as f64;
    let mut paint = vec![false; img.w * img.h];
    for (i, &r) in tone_idx.iter().enumerate() {
        let level = &levels[r];
        let x = (i % img.w) as f64 * mm;
        let y = (i / img.w) as f64 * mm;
        let patterned = if level.spacing <= 0.0 {
            level.legacy != Some(Pattern::Empty)
        } else if let Some(tile) = &level.tile {
            tile.sample(
                (x * level.cos + y * level.sin) / level.spacing,
                (-x * level.sin + y * level.cos) / level.spacing,
                level.threshold,
            )
        } else {
            pattern_at(
                level.legacy.expect("validated pattern"),
                x,
                y,
                level.spacing,
                level.coverage,
                level.angle,
            )
        };
        paint[i] = patterned ^ level.invert;
    }
    let rgb = tone_idx
        .iter()
        .flat_map(|&r| {
            let coverage = if levels[r].invert {
                1.0 - levels[r].coverage
            } else {
                levels[r].coverage
            };
            let g = (255.0 * (1.0 - coverage)) as u8;
            [g, g, g]
        })
        .collect();
    Ok(Toned {
        mask: Mask {
            w: img.w,
            h: img.h,
            paint,
        },
        tones: RgbImage {
            w: img.w,
            h: img.h,
            rgb,
        },
        notes,
        colours,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gradient() -> RgbImage {
        let (w, h) = (60, 20);
        let mut rgb = Vec::new();
        for _ in 0..h {
            for x in 0..w {
                let g = (x * 255 / (w - 1)) as u8;
                rgb.extend_from_slice(&[g, g, g]);
            }
        }
        RgbImage { w, h, rgb }
    }

    #[test]
    fn reduce_gives_n_flat_colours_and_split_orders_them() {
        let r = reduce(&gradient(), 3, 0.0);
        let (colours, _) = palette_of(&r, false);
        assert_eq!(colours.len(), 3);
        assert!(luminance(colours[0]) < luminance(colours[2]));
        let s = split(&r, false, 10, 0.0);
        assert_eq!(s.masks.len(), 3);
        let covered: usize = (0..r.w * r.h)
            .filter(|&i| s.masks.iter().filter(|m| m.paint[i]).count() == 1)
            .count();
        assert_eq!(covered, r.w * r.h);
    }

    #[test]
    fn colour_cleanup_merges_specks_without_erasing_large_regions() {
        let rows = ["AAAAABB", "ACAAABB", "AAAAABB", "AAAAABB"];
        let rgb = rows
            .iter()
            .flat_map(|row| row.bytes().flat_map(|c| [c, c, c]))
            .collect();
        let img = RgbImage { w: 7, h: 4, rgb };
        let cleaned = clean_colour_regions(&img, 3).unwrap();
        assert_eq!(&cleaned.rgb[(7 + 1) * 3..][..3], &[b'A'; 3]);
        assert_eq!(&cleaned.rgb[6 * 3..][..3], &[b'B'; 3]);
        assert_eq!(palette_of(&cleaned, false).0.len(), 2);
    }

    #[test]
    fn edge_smoothing_limits_blur_across_a_strong_boundary() {
        let img = RgbImage {
            w: 4,
            h: 1,
            rgb: [0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 255, 255].to_vec(),
        };
        let smoothed = edge_preserving_blur(&img, 2.0, 10.0);
        assert_eq!(smoothed.rgb, img.rgb);
        assert_ne!(gaussian_blur(&img, 2.0).rgb, img.rgb);
    }

    #[test]
    fn colour_cleanup_counts_regions_joined_by_a_merge() {
        let rows = ["AAABAAA", "AAABAAA", "AAACAAA"];
        let rgb = rows
            .iter()
            .flat_map(|row| row.bytes().flat_map(|c| [c, c, c]))
            .collect();
        let img = RgbImage { w: 7, h: 3, rgb };
        let cleaned = clean_colour_regions(&img, 4).unwrap();
        assert!(cleaned.rgb.chunks_exact(3).all(|c| c == [b'A'; 3]));
    }

    #[test]
    fn colour_cleanup_rejects_an_unreduced_image() {
        let rgb = (0..257)
            .flat_map(|c| [(c % 256) as u8, (c / 256) as u8, 0])
            .collect();
        let img = RgbImage { w: 257, h: 1, rgb };
        assert!(clean_colour_regions(&img, 2)
            .err()
            .unwrap()
            .contains("reduce"));
    }

    #[test]
    fn tones_make_darkest_solid_and_lightest_empty() {
        let r = reduce(&gradient(), 3, 0.0);
        let t = tone_patterns(
            &r,
            &ToneParams {
                plate_width_mm: 60.0,
                invert: false,
                default_kind: None,
                spacing_mm: 2.0,
                angle: 45.0,
                tones: vec![],
            },
        )
        .unwrap();
        assert!(t.mask.paint[0], "darkest is solid paint");
        assert!(!t.mask.paint[r.w - 1], "lightest is empty");
        let mid_count = (0..r.w).filter(|&x| t.mask.paint[x]).count();
        assert!(mid_count > 0 && mid_count < r.w);
    }

    #[test]
    fn lattice_tones_default_to_solid_and_empty_with_overridable_extremes() {
        let (w, h) = (600, 100);
        let rgb = (0..h)
            .flat_map(|_| {
                (0..w).flat_map(|x| {
                    [if x < 200 {
                        0
                    } else if x < 400 {
                        128
                    } else {
                        255
                    }; 3]
                })
            })
            .collect();
        let img = RgbImage { w, h, rgb };
        let mut p = LatticeParams {
            plate_width_mm: 400.0,
            invert: false,
            default_kind: "auto".into(),
            spacing_mm: 100.0,
            angle: 0.0,
            tones: vec![],
        };
        let result = lattice_patterns(&img, &p).unwrap();
        let fraction = |start: usize, end: usize| {
            (0..h)
                .flat_map(|y| (start..end).map(move |x| y * w + x))
                .filter(|&i| result.mask.paint[i])
                .count() as f64
                / ((end - start) * h) as f64
        };
        assert_eq!(fraction(0, 200), 1.0);
        assert!((fraction(200, 400) - 0.5).abs() < 0.05);
        assert_eq!(fraction(400, 600), 0.0);
        assert!(result.notes[1].contains("hexagon"));
        p.invert = true;
        let inverted = lattice_patterns(&img, &p).unwrap();
        assert!((0..h).all(|y| (0..200).all(|x| !inverted.mask.paint[y * w + x])));
        assert!((0..h).all(|y| (400..600).all(|x| inverted.mask.paint[y * w + x])));
        p.invert = false;
        p.tones = vec![
            LatticeTone {
                kind: "empty".into(),
                spacing_mm: 0.0,
                cover_pct: 0.0,
                angle: -1.0,
                invert: false,
            },
            LatticeTone {
                kind: "auto".into(),
                spacing_mm: 0.0,
                cover_pct: 0.0,
                angle: -1.0,
                invert: false,
            },
            LatticeTone {
                kind: "solid".into(),
                spacing_mm: 0.0,
                cover_pct: 0.0,
                angle: -1.0,
                invert: false,
            },
        ];
        let overridden = lattice_patterns(&img, &p).unwrap();
        assert!((0..h).all(|y| (0..200).all(|x| !overridden.mask.paint[y * w + x])));
        assert!((0..h).all(|y| (400..600).all(|x| overridden.mask.paint[y * w + x])));

        p.tones[0].kind = "dots".into();
        p.tones[2].kind = "lines".into();
        p.tones[0].cover_pct = 25.0;
        p.tones[2].cover_pct = 25.0;
        let patterned = lattice_patterns(&img, &p).unwrap();
        for (start, end) in [(0, 200), (400, 600)] {
            let count = (0..h)
                .flat_map(|y| (start..end).map(move |x| y * w + x))
                .filter(|&i| patterned.mask.paint[i])
                .count();
            assert!(count > 0 && count < (end - start) * h);
        }
        p.tones[0].invert = true;
        p.tones[1].invert = true;
        let inverted = lattice_patterns(&img, &p).unwrap();
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                assert_eq!(inverted.mask.paint[i], patterned.mask.paint[i] ^ (x < 400));
            }
        }
        p.tones[0].kind = "solid".into();
        p.tones[1].kind = "empty".into();
        let inverted_extremes = lattice_patterns(&img, &p).unwrap();
        assert!((0..h).all(|y| (0..200).all(|x| !inverted_extremes.mask.paint[y * w + x])));
        assert!((0..h).all(|y| (200..400).all(|x| inverted_extremes.mask.paint[y * w + x])));
        assert_eq!(&inverted_extremes.tones.rgb[..3], &[255, 255, 255]);
        assert_eq!(&inverted_extremes.tones.rgb[200 * 3..][..3], &[0, 0, 0]);
    }

    #[test]
    fn automatic_lattice_tones_leave_less_material_for_lighter_midtones() {
        let (w, h) = (1000, 500);
        let shades = [0, 64, 128, 192, 255];
        let rgb = (0..h)
            .flat_map(|_| {
                (0..w).flat_map(|x| {
                    let shade = shades[(x / 200).min(shades.len() - 1)];
                    [shade; 3]
                })
            })
            .collect();
        let result = lattice_patterns(
            &RgbImage { w, h, rgb },
            &LatticeParams {
                plate_width_mm: 1000.0,
                invert: false,
                default_kind: "auto".into(),
                spacing_mm: 50.0,
                angle: 0.0,
                tones: vec![],
            },
        )
        .unwrap();
        let paint_fraction = |start: usize, end: usize| {
            (0..h)
                .flat_map(|y| (start..end).map(move |x| y * w + x))
                .filter(|&i| result.mask.paint[i])
                .count() as f64
                / ((end - start) * h) as f64
        };
        assert!(result.notes[0].contains("solid"));
        assert!(result.notes[1].contains(crate::lattice::LATTICES[0]));
        assert!(result.notes[2].contains(crate::lattice::LATTICES[1]));
        assert!(result.notes[3].contains(crate::lattice::LATTICES[2]));
        assert!(result.notes[4].contains("empty"));
        let coverage = [
            paint_fraction(200, 400),
            paint_fraction(400, 600),
            paint_fraction(600, 800),
        ];
        assert!(
            coverage[0] < coverage[1] && coverage[1] < coverage[2],
            "brighter midtones should have more paint openings and less stencil material: {coverage:?}"
        );
    }

    #[test]
    fn tenth_lattice_colour_can_be_overridden() {
        let img = RgbImage {
            w: 10,
            h: 1,
            rgb: (0..10).flat_map(|i| [i * 25; 3]).collect(),
        };
        let tones = (0..10)
            .map(|i| LatticeTone {
                kind: if i == 9 { "empty" } else { "solid" }.into(),
                spacing_mm: 0.0,
                cover_pct: 0.0,
                angle: -1.0,
                invert: false,
            })
            .collect();
        let result = lattice_patterns(
            &img,
            &LatticeParams {
                plate_width_mm: 100.0,
                invert: false,
                default_kind: "auto".into(),
                spacing_mm: 2.5,
                angle: 45.0,
                tones,
            },
        )
        .unwrap();
        assert_eq!(
            result.mask.paint,
            [true, true, true, true, true, true, true, true, true, false]
        );
    }

    #[test]
    fn too_many_colours_for_tones_is_an_error() {
        assert!(tone_patterns(
            &gradient(),
            &ToneParams {
                plate_width_mm: 60.0,
                invert: false,
                default_kind: None,
                spacing_mm: 2.0,
                angle: 45.0,
                tones: vec![]
            }
        )
        .is_err());
    }
}
