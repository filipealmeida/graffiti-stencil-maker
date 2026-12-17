//! Periodic, rasterised lattice centre lines used by tone patterns.
//!
//! The named designs are stencil-oriented interpretations, not mechanical models.

use std::f64::consts::PI;

pub const LATTICES: &[&str] = &[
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
    "hierarchical hexagon with hexagonal substructures",
    "hierarchical hexagon with kagome substructures",
    "hierarchical hexagon with triangular substructures",
    "hierarchical triangle",
    "hierarchical square",
    "hierarchical spiderweb",
    "pomelo peel inspired",
    "horseshoe-shaped",
    "hierarchical chiral",
    "hierarchical hexagon with re-entrant substructures",
    "hierarchical hexagon with hexachiral substructures",
    "hierarchical vertex-based hexagon",
    "hierarchical kagome with triangular substructures",
    "curved hexagon",
    "curved re-entrant hexagon",
    "curved rhombus",
    "curved rectangle",
];

const SIZE: usize = 384;

struct Drawing {
    pixels: Vec<bool>,
    paths: Option<Vec<(Vec<[f64; 2]>, bool)>>,
    curve_steps: usize,
}

impl Drawing {
    fn new() -> Self {
        Self {
            pixels: vec![false; SIZE * SIZE],
            paths: None,
            curve_steps: 96,
        }
    }

    fn vector(curve_steps: usize) -> Self {
        Self {
            pixels: Vec::new(),
            paths: Some(Vec::new()),
            curve_steps,
        }
    }

    fn point(&mut self, x: f64, y: f64) {
        let x = ((x * SIZE as f64).round() as i32).rem_euclid(SIZE as i32) as usize;
        let y = ((y * SIZE as f64).round() as i32).rem_euclid(SIZE as i32) as usize;
        self.pixels[y * SIZE + x] = true;
    }

    fn line(&mut self, a: (f64, f64), b: (f64, f64)) {
        if let Some(paths) = &mut self.paths {
            paths.push((vec![[a.0, a.1], [b.0, b.1]], false));
            return;
        }
        let steps =
            (((a.0 - b.0).abs().max((a.1 - b.1).abs()) * SIZE as f64 * 2.0).ceil() as usize).max(1);
        for i in 0..=steps {
            let t = i as f64 / steps as f64;
            self.point(a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t);
        }
    }

    fn path(&mut self, pts: &[(f64, f64)], closed: bool) {
        if let Some(paths) = &mut self.paths {
            paths.push((pts.iter().map(|p| [p.0, p.1]).collect(), closed));
            return;
        }
        for p in pts.windows(2) {
            self.line(p[0], p[1]);
        }
        if closed && pts.len() > 2 {
            self.line(pts[pts.len() - 1], pts[0]);
        }
    }

    fn ellipse(&mut self, x: f64, y: f64, rx: f64, ry: f64) {
        if self.paths.is_some() {
            let pts: Vec<_> = (0..self.curve_steps)
                .map(|i| {
                    let a = 2.0 * PI * i as f64 / self.curve_steps as f64;
                    (x + rx * a.cos(), y + ry * a.sin())
                })
                .collect();
            self.path(&pts, true);
            return;
        }
        let mut last = (x + rx, y);
        for i in 1..=96 {
            let a = 2.0 * PI * i as f64 / 96.0;
            let next = (x + rx * a.cos(), y + ry * a.sin());
            self.line(last, next);
            last = next;
        }
    }

    fn polygon(&mut self, x: f64, y: f64, rx: f64, ry: f64, sides: usize, rotation: f64) {
        let pts: Vec<_> = (0..sides)
            .map(|i| {
                let a = rotation + 2.0 * PI * i as f64 / sides as f64;
                (x + rx * a.cos(), y + ry * a.sin())
            })
            .collect();
        self.path(&pts, true);
    }

    fn wave(&mut self, y: f64, amplitude: f64, phase: f64) {
        if self.paths.is_some() {
            let pts: Vec<_> = (0..=self.curve_steps)
                .map(|i| {
                    let x = i as f64 / self.curve_steps as f64;
                    (x, y + amplitude * (2.0 * PI * x + phase).sin())
                })
                .collect();
            self.path(&pts, false);
            return;
        }
        let mut last = (0.0, y + amplitude * phase.sin());
        for i in 1..=96 {
            let x = i as f64 / 96.0;
            let next = (x, y + amplitude * (2.0 * PI * x + phase).sin());
            self.line(last, next);
            last = next;
        }
    }

    fn grid(&mut self) {
        self.line((0.0, 0.0), (1.0, 0.0));
        self.line((0.0, 0.0), (0.0, 1.0));
    }

    fn hex(&mut self) {
        for (x, y) in [(0.0, 0.0), (0.5, 0.25), (0.0, 0.5), (0.5, 0.75)] {
            self.path(
                &[
                    (x - 1.0 / 3.0, y),
                    (x - 1.0 / 6.0, y - 0.25),
                    (x + 1.0 / 6.0, y - 0.25),
                    (x + 1.0 / 3.0, y),
                    (x + 1.0 / 6.0, y + 0.25),
                    (x - 1.0 / 6.0, y + 0.25),
                ],
                true,
            );
        }
    }

    fn rhombus(&mut self) {
        self.path(&[(0.0, 0.5), (0.5, 0.0), (1.0, 0.5), (0.5, 1.0)], true);
    }

    fn triangle(&mut self) {
        self.line((0.0, 0.0), (1.0, 0.0));
        self.line((0.0, 0.5), (1.0, 0.5));
        self.line((0.0, 0.0), (1.0, 1.0));
        self.line((1.0, 0.0), (0.0, 1.0));
    }

    fn kagome(&mut self) {
        self.hex();
        for (x, y) in [(0.0, 0.0), (0.5, 0.25), (0.0, 0.5), (0.5, 0.75)] {
            self.line((x - 1.0 / 3.0, y), (x - 0.5, y + 0.25));
            self.line((x + 1.0 / 3.0, y), (x + 0.5, y + 0.25));
        }
    }

    fn reentrant(&mut self) {
        for x in [0.0, 0.5, 1.0] {
            self.path(
                &[
                    (x, 0.0),
                    (x + 0.14, 0.25),
                    (x, 0.5),
                    (x + 0.14, 0.75),
                    (x, 1.0),
                ],
                false,
            );
        }
        for y in [0.0, 0.5] {
            self.line((0.0, y), (1.0, y));
        }
    }

    fn star(&mut self, x: f64, y: f64, radius: f64, points: usize) {
        let pts: Vec<_> = (0..points * 2)
            .map(|i| {
                let a = PI * i as f64 / points as f64;
                let r = radius * if i % 2 == 0 { 1.0 } else { 0.38 };
                (x + r * a.cos(), y + r * a.sin())
            })
            .collect();
        self.path(&pts, true);
    }

    fn chiral(&mut self, sides: usize, reverse: bool) {
        let centres = [(0.0, 0.0), (0.5, 0.5)];
        let directions: &[(f64, f64)] = match sides {
            3 => &[(1.0, 0.0), (-0.5, 0.5), (-0.5, -0.5)],
            4 => &[(0.5, 0.5), (-0.5, 0.5), (-0.5, -0.5), (0.5, -0.5)],
            6 => &[
                (1.0, 0.0),
                (0.5, 0.5),
                (-0.5, 0.5),
                (-1.0, 0.0),
                (-0.5, -0.5),
                (0.5, -0.5),
            ],
            _ => unreachable!("unsupported chiral lattice"),
        };
        for (x, y) in centres {
            self.ellipse(x, y, 0.085, 0.085);
            for &(dx, dy) in directions {
                let dir = if reverse { -1.0 } else { 1.0 };
                let length = dx.hypot(dy);
                let offset = (-dy / length * 0.085 * dir, dx / length * 0.085 * dir);
                let start = (x + offset.0, y + offset.1);
                let end = (x + dx + offset.0, y + dy + offset.1);
                self.line(start, end);
            }
        }
    }

    fn curved_line(&mut self, mut a: (f64, f64), mut b: (f64, f64), amount: f64) {
        if a.0 > b.0 || (a.0 == b.0 && a.1 > b.1) {
            std::mem::swap(&mut a, &mut b);
        }
        if self.paths.is_some() {
            let pts: Vec<_> = (0..=self.curve_steps)
                .map(|i| {
                    let t = i as f64 / self.curve_steps as f64;
                    let bend = amount * (PI * t).sin();
                    (
                        a.0 + (b.0 - a.0) * t - (b.1 - a.1) * bend,
                        a.1 + (b.1 - a.1) * t + (b.0 - a.0) * bend,
                    )
                })
                .collect();
            self.path(&pts, false);
            return;
        }
        let mut last = a;
        for i in 1..=24 {
            let t = i as f64 / 24.0;
            let bend = amount * (PI * t).sin();
            let next = (
                a.0 + (b.0 - a.0) * t - (b.1 - a.1) * bend,
                a.1 + (b.1 - a.1) * t + (b.0 - a.0) * bend,
            );
            self.line(last, next);
            last = next;
        }
    }

    fn curved_polygon(&mut self, points: &[(f64, f64)], amount: f64) {
        for i in 0..points.len() {
            self.curved_line(points[i], points[(i + 1) % points.len()], amount);
        }
    }

    fn curved_hex(&mut self) {
        for (x, y) in [(0.0, 0.0), (0.5, 0.25), (0.0, 0.5), (0.5, 0.75)] {
            self.curved_polygon(
                &[
                    (x - 1.0 / 3.0, y),
                    (x - 1.0 / 6.0, y - 0.25),
                    (x + 1.0 / 6.0, y - 0.25),
                    (x + 1.0 / 3.0, y),
                    (x + 1.0 / 6.0, y + 0.25),
                    (x - 1.0 / 6.0, y + 0.25),
                ],
                0.17,
            );
        }
    }

    fn decorate(&mut self, detail: &Drawing, repetitions: usize) {
        let radius = 7i32;
        let mut horizontal = vec![false; SIZE * SIZE];
        for y in 0..SIZE {
            for x in 0..SIZE {
                horizontal[y * SIZE + x] = (-radius..=radius).any(|dx| {
                    let xx = (x as i32 + dx).rem_euclid(SIZE as i32) as usize;
                    self.pixels[y * SIZE + xx]
                });
            }
        }
        for y in 0..SIZE {
            for x in 0..SIZE {
                let near = (-radius..=radius).any(|dy| {
                    let yy = (y as i32 + dy).rem_euclid(SIZE as i32) as usize;
                    horizontal[yy * SIZE + x]
                });
                if near && detail.pixels[(y * repetitions % SIZE) * SIZE + x * repetitions % SIZE] {
                    self.pixels[y * SIZE + x] = true;
                }
            }
        }
    }
}

fn draw_on(index: usize, mut d: Drawing) -> Drawing {
    match index {
        0 => d.hex(),
        1 => d.grid(),
        2 => d.rhombus(),
        3 => {
            d.rhombus();
            d.line((0.0, 0.5), (1.0, 0.5));
        }
        4 => {
            d.rhombus();
            d.grid();
        }
        5 => d.triangle(),
        6 => d.kagome(),
        7 => d.polygon(0.5, 0.5, 0.54, 0.54, 8, PI / 8.0),
        8 => d.polygon(0.5, 0.5, 0.51, 0.51, 12, PI / 12.0),
        9 => d.ellipse(0.5, 0.5, 0.5, 0.5),
        10 => {
            d.ellipse(0.5, 0.5, 0.5, 0.5);
            d.ellipse(0.35, 0.5, 0.28, 0.5);
            d.ellipse(0.65, 0.5, 0.28, 0.5);
        }
        11 => {
            for x in [0.25, 0.75] {
                for y in [0.25, 0.75] {
                    d.ellipse(x, y, 0.25, 0.25);
                    d.ellipse(x, y, 0.12, 0.25);
                    d.ellipse(x, y, 0.25, 0.12);
                }
            }
        }
        12 => {
            for (y, phase) in [(0.0, 0.0), (0.25, PI), (0.5, 0.0), (0.75, PI)] {
                d.wave(y, 0.12, phase);
            }
        }
        13 => {
            d.hex();
            for y in [0.0, 0.5] {
                d.wave(y, 0.08, 0.0);
            }
        }
        14 => {
            d.ellipse(0.5, 0.0, 0.5, 0.5);
            d.ellipse(0.0, 0.5, 0.5, 0.5);
        }
        15 => d.reentrant(),
        16 => {
            for y in [0.0, 0.5] {
                d.path(
                    &[
                        (0.0, y),
                        (0.25, y + 0.20),
                        (0.5, y),
                        (0.75, y + 0.20),
                        (1.0, y),
                    ],
                    false,
                );
                d.path(
                    &[
                        (0.0, y + 0.10),
                        (0.25, y + 0.30),
                        (0.5, y + 0.10),
                        (0.75, y + 0.30),
                        (1.0, y + 0.10),
                    ],
                    false,
                );
            }
        }
        17 => {
            d.grid();
            d.star(0.0, 0.0, 0.18, 4);
        }
        18 => {
            d.triangle();
            d.star(0.0, 0.0, 0.15, 6);
            d.star(0.5, 0.5, 0.15, 6);
        }
        19 => {
            d.rhombus();
            d.star(0.0, 0.5, 0.18, 4);
            d.star(0.5, 0.0, 0.18, 4);
        }
        20 => {
            d.reentrant();
            d.star(0.25, 0.25, 0.16, 4);
            d.star(0.75, 0.75, 0.16, 4);
        }
        21 => {
            for y in [0.0, 0.5] {
                d.path(
                    &[
                        (0.0, y + 0.15),
                        (0.2, y + 0.35),
                        (0.4, y + 0.15),
                        (0.6, y + 0.35),
                        (0.8, y + 0.15),
                        (1.0, y + 0.35),
                    ],
                    false,
                );
            }
        }
        22 => d.chiral(3, false),
        23 => d.chiral(4, false),
        24 => d.chiral(6, false),
        25 => d.chiral(3, true),
        26 => {
            d.chiral(4, true);
            d.grid();
        }
        27 => {
            d.chiral(3, true);
            d.reentrant();
        }
        28 => {
            d.reentrant();
            d.ellipse(0.25, 0.25, 0.13, 0.25);
            d.ellipse(0.75, 0.75, 0.13, 0.25);
        }
        29 => {
            d.chiral(6, true);
            d.ellipse(0.5, 0.0, 0.09, 0.09);
            d.ellipse(0.0, 0.5, 0.09, 0.09);
        }
        30 => {
            d.grid();
            d.star(0.0, 0.0, 0.10, 4);
        }
        31 => {
            d.grid();
            d.star(0.0, 0.0, 0.16, 4);
            d.star(0.5, 0.5, 0.12, 4);
        }
        32 => {
            d.triangle();
            d.line((0.0, 0.0), (0.0, 1.0));
        }
        33 => {
            for x in [0.0, 0.5] {
                for y in [0.0, 0.5] {
                    d.path(
                        &[
                            (x + 0.03, y + 0.08),
                            (x + 0.42, y + 0.03),
                            (x + 0.47, y + 0.42),
                            (x + 0.08, y + 0.47),
                        ],
                        true,
                    );
                }
            }
        }
        34 => {
            d.grid();
            d.ellipse(0.25, 0.25, 0.18, 0.08);
            d.ellipse(0.75, 0.75, 0.08, 0.18);
        }
        35 => {
            d.hex();
            for (x, y) in [(0.0, 0.0), (0.5, 0.25), (0.0, 0.5), (0.5, 0.75)] {
                for (dx, dy) in [
                    (-1.0 / 3.0, 0.0),
                    (1.0 / 3.0, 0.0),
                    (-1.0 / 6.0, -0.25),
                    (1.0 / 6.0, -0.25),
                    (-1.0 / 6.0, 0.25),
                    (1.0 / 6.0, 0.25),
                ] {
                    d.polygon(x + dx, y + dy, 0.05, 0.05, 6, 0.0);
                }
            }
        }
        36 => {
            d.hex();
            let mut micro = Drawing::new();
            micro.hex();
            d.decorate(&micro, 5);
        }
        37 => {
            d.hex();
            let mut micro = Drawing::new();
            micro.kagome();
            d.decorate(&micro, 5);
        }
        38 => {
            d.hex();
            let mut micro = Drawing::new();
            micro.triangle();
            d.decorate(&micro, 5);
        }
        39 => {
            d.triangle();
            d.rhombus();
        }
        40 => {
            d.grid();
            for i in 0..8 {
                let p = i as f64 / 8.0;
                d.line((p, -0.04), (p, 0.04));
                d.line((-0.04, p), (0.04, p));
            }
        }
        41 => {
            d.hex();
            for (x, y) in [(0.0, 0.0), (0.5, 0.5)] {
                d.polygon(x, y, 0.22, 0.16, 6, 0.0);
                d.polygon(x, y, 0.14, 0.10, 6, 0.0);
            }
        }
        42 => {
            d.hex();
            for (x, y) in [(0.0, 0.0), (0.5, 0.5)] {
                d.polygon(x, y, 0.13, 0.13, 6, 0.0);
                d.star(x, y, 0.13, 6);
            }
        }
        43 => {
            for y in [0.0, 0.5] {
                d.wave(y, 0.16, 0.0);
                d.wave(y + 0.25, 0.16, PI);
            }
        }
        44 => {
            d.chiral(6, false);
            d.triangle();
        }
        45 => {
            d.hex();
            let mut micro = Drawing::new();
            micro.reentrant();
            d.decorate(&micro, 5);
        }
        46 => {
            d.hex();
            let mut micro = Drawing::new();
            micro.chiral(6, false);
            d.decorate(&micro, 5);
        }
        47 => {
            d.hex();
            d.triangle();
            d.line((0.0, 0.0), (0.0, 1.0));
        }
        48 => {
            d.kagome();
            let mut micro = Drawing::new();
            micro.triangle();
            d.decorate(&micro, 5);
        }
        49 => d.curved_hex(),
        50 => {
            d.reentrant();
            for y in [0.0, 0.5] {
                d.wave(y + 0.25, 0.1, 0.0);
            }
        }
        51 => d.curved_polygon(&[(0.0, 0.5), (0.5, 0.0), (1.0, 0.5), (0.5, 1.0)], 0.2),
        52 => {
            d.curved_polygon(&[(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)], 0.14);
        }
        _ => unreachable!("invalid lattice index"),
    }
    d
}

fn draw(index: usize) -> Drawing {
    draw_on(index, Drawing::new())
}

/// Native centreline paths in unit-cell coordinates, without bitmap sampling.
pub(crate) fn vector_paths(
    name: &str,
    curve_steps: usize,
) -> Result<Vec<(Vec<[f64; 2]>, bool)>, String> {
    let index = LATTICES
        .iter()
        .position(|&n| n == name)
        .ok_or_else(|| format!("unknown lattice: {name}"))?;
    if matches!(index, 36..=38 | 45 | 46 | 48) {
        return Err(format!(
            "lattice '{name}' uses raster decoration and is unsupported in vector output"
        ));
    }
    Ok(draw_on(index, Drawing::vector(curve_steps)).paths.unwrap())
}

fn distance_transform(input: &[f64]) -> Vec<f64> {
    let n = input.len();
    let mut v = vec![0usize; n];
    let mut z = vec![0.0; n + 1];
    let mut out = vec![0.0; n];
    let mut k = 0usize;
    z[0] = f64::NEG_INFINITY;
    z[1] = f64::INFINITY;
    for q in 1..n {
        let mut s;
        loop {
            let vk = v[k];
            s = ((input[q] + (q * q) as f64) - (input[vk] + (vk * vk) as f64))
                / (2.0 * (q - vk) as f64);
            if s > z[k] || k == 0 {
                break;
            }
            k -= 1;
        }
        k += 1;
        v[k] = q;
        z[k] = s;
        z[k + 1] = f64::INFINITY;
    }
    k = 0;
    for (q, output) in out.iter_mut().enumerate() {
        while z[k + 1] < q as f64 {
            k += 1;
        }
        *output = (q as f64 - v[k] as f64).powi(2) + input[v[k]];
    }
    out
}

/// One periodic distance field. Coverage is calibrated against its whole repeating cell.
pub struct LatticeTile {
    distances: Vec<f64>,
    sorted: Vec<f64>,
}

impl LatticeTile {
    pub fn new(name: &str) -> Option<Self> {
        let index = LATTICES.iter().position(|&n| n == name)?;
        let drawing = draw(index);
        let mut row_pass = vec![0.0; SIZE * SIZE];
        let mut values = vec![0.0; SIZE * 3];
        for y in 0..SIZE {
            for x in 0..SIZE * 3 {
                values[x] = if drawing.pixels[y * SIZE + x % SIZE] {
                    0.0
                } else {
                    1e9
                };
            }
            let transformed = distance_transform(&values);
            row_pass[y * SIZE..(y + 1) * SIZE].copy_from_slice(&transformed[SIZE..2 * SIZE]);
        }
        let mut distances = vec![0.0; SIZE * SIZE];
        for x in 0..SIZE {
            for y in 0..SIZE * 3 {
                values[y] = row_pass[(y % SIZE) * SIZE + x];
            }
            let transformed = distance_transform(&values);
            for y in 0..SIZE {
                distances[y * SIZE + x] = transformed[SIZE + y];
            }
        }
        let mut sorted = distances.clone();
        sorted.sort_unstable_by(f64::total_cmp);
        Some(Self { distances, sorted })
    }

    pub fn threshold(&self, coverage: f64) -> f64 {
        let i = (coverage.clamp(0.0, 1.0) * (self.sorted.len() - 1) as f64).round() as usize;
        self.sorted[i]
    }

    pub fn sample(&self, x: f64, y: f64, threshold: f64) -> bool {
        let x = ((x.rem_euclid(1.0) * SIZE as f64) as usize).min(SIZE - 1);
        let y = ((y.rem_euclid(1.0) * SIZE as f64) as usize).min(SIZE - 1);
        self.distances[y * SIZE + x] <= threshold
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_lattices_are_periodic_and_respond_to_coverage() {
        let mut designs = std::collections::HashMap::new();
        let mut previews = std::collections::HashMap::new();
        for name in LATTICES {
            let tile = LatticeTile::new(name).unwrap();
            let centre_lines: Vec<bool> = tile.distances.iter().map(|&d| d == 0.0).collect();
            assert!(
                designs.insert(centre_lines, name).is_none(),
                "duplicate lattice: {name}"
            );
            let threshold = tile.threshold(0.25);
            let preview: Vec<bool> = tile.distances.iter().map(|&d| d <= threshold).collect();
            if let Some(other) = previews.insert(preview, name) {
                panic!("{name} and {other} have identical previews");
            }
            for requested in [0.1, 0.5, 0.9] {
                let threshold = tile.threshold(requested);
                let actual = tile.distances.iter().filter(|&&d| d <= threshold).count() as f64
                    / tile.distances.len() as f64;
                assert!(
                    (actual - requested).abs() < 0.05,
                    "{name}: requested {requested}, got {actual}"
                );
            }
            let low = tile.threshold(0.2);
            let high = tile.threshold(0.8);
            let mut counts = [0usize; 2];
            for y in 0..SIZE {
                for x in 0..SIZE {
                    let (u, v) = (
                        (x as f64 + 0.5) / SIZE as f64,
                        (y as f64 + 0.5) / SIZE as f64,
                    );
                    let a = tile.sample(u, v, low);
                    assert_eq!(a, tile.sample(u + 1.0, v - 1.0, low), "{name}");
                    counts[0] += a as usize;
                    counts[1] += tile.sample(u, v, high) as usize;
                }
            }
            let total = (SIZE * SIZE) as f64;
            assert!(
                (counts[0] as f64 / total - 0.2).abs() < 0.05,
                "{name}: {counts:?}"
            );
            assert!(
                (counts[1] as f64 / total - 0.8).abs() < 0.05,
                "{name}: {counts:?}"
            );
        }
    }
}
