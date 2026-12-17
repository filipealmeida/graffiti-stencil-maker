//! A shared colour partition: edits operate on labels before any boundaries are traced.

use crate::colour;
use crate::graph::RgbImage;
use crate::trace::Pt;
use i_triangle::i_overlay::core::{fill_rule::FillRule, overlay_rule::OverlayRule};
use i_triangle::i_overlay::float::single::SingleFloatOverlay;
use serde_json::{json, Value as Json};
use std::collections::{BTreeMap, HashMap};

pub type Polygons = Vec<Vec<Vec<Pt>>>;

pub struct RegionColour {
    pub colour: [u8; 3],
    pub polygons: Polygons,
    pub pixels: usize,
}

pub struct ColourRegions {
    pub w: usize,
    pub h: usize,
    pub width_mm: f64,
    pub colours: Vec<RegionColour>,
}

pub struct Params<'a> {
    pub colours: usize,
    pub flatten_regions: bool,
    pub flatten: f32,
    pub edge_sensitivity: f32,
    pub merge_distance: f32,
    pub min_area_mm2: f64,
    pub width_mm: f64,
    pub merges: &'a str,
}

pub fn hex(c: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])
}

fn parse_hex(s: &str) -> Result<[u8; 3], String> {
    if s.len() != 7 || !s.starts_with('#') || !s[1..].bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!("invalid colour '{s}': use #rrggbb"));
    }
    let c = u32::from_str_radix(&s[1..], 16).map_err(|e| e.to_string())?;
    Ok([(c >> 16) as u8, (c >> 8) as u8, c as u8])
}

fn delta(a: [u8; 3], b: [u8; 3]) -> f32 {
    let (a, b) = (colour::srgb_to_lab(a), colour::srgb_to_lab(b));
    (0..3).map(|i| (a[i] - b[i]).powi(2)).sum::<f32>().sqrt()
}

fn remap(img: &mut RgbImage, map: &HashMap<[u8; 3], [u8; 3]>) {
    for pixel in img.rgb.chunks_exact_mut(3) {
        if let Some(c) = map.get(&[pixel[0], pixel[1], pixel[2]]) {
            pixel.copy_from_slice(c);
        }
    }
}

fn majority(img: &mut RgbImage) {
    let (colours, labels) = colour::palette_of(img, false);
    for y in 1..img.h.saturating_sub(1) {
        for x in 1..img.w.saturating_sub(1) {
            let i = y * img.w + x;
            let mut votes = vec![0; colours.len()];
            for j in [i - 1, i + 1, i - img.w, i + img.w] {
                votes[labels[j]] += 1;
            }
            if let Some(target) = votes.iter().position(|&n| n >= 3) {
                img.rgb[i * 3..i * 3 + 3].copy_from_slice(&colours[target]);
            }
        }
    }
}

pub fn build(img: &RgbImage, p: &Params<'_>) -> Result<(ColourRegions, RgbImage), String> {
    if img.w == 0 || img.h == 0 || img.rgb.len() != img.w.saturating_mul(img.h).saturating_mul(3) {
        return Err("cannot build regions from an empty or malformed image".into());
    }
    if !(2..=10).contains(&p.colours)
        || !p.width_mm.is_finite()
        || !(1.0..=2000.0).contains(&p.width_mm)
        || !p.min_area_mm2.is_finite()
        || p.min_area_mm2 < 0.0
        || !p.flatten.is_finite()
        || !(0.0..=6.0).contains(&p.flatten)
        || !p.edge_sensitivity.is_finite()
        || p.edge_sensitivity <= 0.0
        || !p.merge_distance.is_finite()
        || !(0.0..=50.0).contains(&p.merge_distance)
    {
        return Err(
            "invalid colour-region settings: check colour count, scale and smoothing".into(),
        );
    }
    crate::progress::step("simplify colours", 0.05);
    let mut image = colour::reduce_with_smoothing(
        img,
        p.colours,
        0.0,
        if p.flatten_regions { p.flatten } else { 0.0 },
        p.edge_sensitivity,
    );
    if p.flatten_regions && p.flatten > 0.0 {
        majority(&mut image);
        majority(&mut image);
    }
    let (palette, _) = colour::palette_of(&image, false);
    let mut map = HashMap::new();
    for (i, &c) in palette.iter().enumerate() {
        let target = palette[..i]
            .iter()
            .copied()
            .filter(|&b| delta(c, b) <= p.merge_distance)
            .min_by(|&a, &b| delta(c, a).total_cmp(&delta(c, b)));
        let target = target.map(|t| *map.get(&t).unwrap_or(&t)).unwrap_or(c);
        map.insert(c, target);
    }
    if p.merge_distance > 0.0 {
        remap(&mut image, &map);
    }
    if !p.merges.trim().is_empty() {
        let edits: BTreeMap<String, String> =
            serde_json::from_str(p.merges).map_err(|e| format!("invalid colour merges: {e}"))?;
        if edits.len() > 100 {
            return Err("too many colour merges: reset the merge list".into());
        }
        let palette = colour::palette_of(&image, false).0;
        let mut links = HashMap::new();
        for (from, to) in edits {
            let (from, to) = (parse_hex(&from)?, parse_hex(&to)?);
            if !palette.contains(&from) || !palette.contains(&to) {
                return Err("a merged colour is no longer in the palette: reset colour merges after changing simplification settings".into());
            }
            if from != to {
                links.insert(from, to);
            }
        }
        let mut resolved = HashMap::new();
        for &c in &palette {
            let mut to = c;
            let mut seen = Vec::new();
            while let Some(&next) = links.get(&to) {
                if seen.contains(&to) {
                    return Err(
                        "colour merges contain a cycle: reset the conflicting merges".into(),
                    );
                }
                seen.push(to);
                to = next;
            }
            resolved.insert(c, to);
        }
        remap(&mut image, &resolved);
    }
    let mm = p.width_mm / img.w as f64;
    let min_pixels = (p.min_area_mm2 / (mm * mm)).ceil() as usize;
    if min_pixels > 1 {
        image = colour::clean_colour_regions(&image, min_pixels)?;
    }
    crate::progress::step("build shared boundaries", 0.6);
    let (palette, labels) = colour::palette_of(&image, false);
    let mut colours = Vec::new();
    for (k, c) in palette.into_iter().enumerate() {
        let mask: Vec<bool> = labels.iter().map(|&v| v == k).collect();
        let pixels = mask.iter().filter(|&&b| b).count();
        let contours: Vec<Vec<Pt>> = crate::trace::crack_loops(&mask, img.w, img.h)
            .into_iter()
            .map(|contour| {
                let n = contour.len();
                (0..n)
                    .filter_map(|i| {
                        let (a, b, c) =
                            (contour[(i + n - 1) % n], contour[i], contour[(i + 1) % n]);
                        (((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])).abs()
                            > 0.0)
                            .then_some(b)
                    })
                    .collect()
            })
            .collect();
        let empty: Vec<Vec<Pt>> = Vec::new();
        let polygons = contours.overlay(&empty, OverlayRule::Union, FillRule::EvenOdd);
        colours.push(RegionColour {
            colour: c,
            polygons,
            pixels,
        });
    }
    Ok((
        ColourRegions {
            w: img.w,
            h: img.h,
            width_mm: p.width_mm,
            colours,
        },
        image,
    ))
}

pub(crate) fn path(polygons: &[Vec<Vec<Pt>>]) -> String {
    use std::fmt::Write;
    let mut out = String::new();
    for contour in polygons.iter().flatten().filter(|c| !c.is_empty()) {
        let _ = write!(out, "M{} {}", contour[0][0], contour[0][1]);
        for p in &contour[1..] {
            let _ = write!(out, "L{} {}", p[0], p[1]);
        }
        out.push('Z');
    }
    out
}

impl ColourRegions {
    pub fn height_mm(&self) -> f64 {
        self.width_mm * self.h as f64 / self.w as f64
    }

    pub fn info(&self) -> Json {
        let mm2 = (self.width_mm / self.w as f64).powi(2);
        json!({
            "kind": "regions", "width": self.w, "height": self.h,
            "width_mm": self.width_mm, "height_mm": self.height_mm(),
            "colours": self.colours.iter().map(|c| json!({
                "id": hex(c.colour), "hex": hex(c.colour),
                "area_mm2": c.pixels as f64 * mm2, "regions": c.polygons.len()
            })).collect::<Vec<_>>(),
            "regions": self.colours.iter().flat_map(|c| c.polygons.iter().map(|s| json!({
                "colour": hex(c.colour), "path": path(std::slice::from_ref(s))
            }))).collect::<Vec<_>>()
        })
    }

    pub fn to_svg(&self) -> String {
        let paths = self
            .colours
            .iter()
            .map(|c| {
                format!(
                    "<path fill=\"{}\" fill-rule=\"evenodd\" d=\"{}\"/>",
                    hex(c.colour),
                    path(&c.polygons)
                )
            })
            .collect::<String>();
        format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\" viewBox=\"0 0 {} {}\">{paths}</svg>",
            self.w, self.h, self.w, self.h)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings() -> Params<'static> {
        Params {
            colours: 3,
            flatten_regions: false,
            flatten: 0.0,
            edge_sensitivity: 30.0,
            merge_distance: 0.0,
            min_area_mm2: 0.0,
            width_mm: 12.0,
            merges: "",
        }
    }

    #[test]
    fn manual_merge_flattens_gradient_bands_and_preserves_a_partition() {
        let img = RgbImage {
            w: 12,
            h: 2,
            rgb: (0..24)
                .flat_map(|i| {
                    let v = [40, 100, 180][i % 12 / 4];
                    [v, v, v]
                })
                .collect(),
        };
        let (r, _) = build(&img, &settings()).unwrap();
        assert_eq!(r.colours.len(), 3);
        let merge = format!(
            "{{\"{}\":\"{}\",\"{}\":\"{}\"}}",
            hex(r.colours[0].colour),
            hex(r.colours[1].colour),
            hex(r.colours[2].colour),
            hex(r.colours[1].colour)
        );
        let (r, out) = build(
            &img,
            &Params {
                merges: &merge,
                ..settings()
            },
        )
        .unwrap();
        assert_eq!(r.colours.len(), 1);
        assert_eq!(r.colours[0].pixels, 24);
        assert!(out.rgb.chunks_exact(3).all(|c| c == [100; 3]));
        assert_eq!(r.colours[0].polygons[0][0].len(), 4);
    }

    #[test]
    fn cleanup_uses_physical_area_and_keeps_regions_covered() {
        let mut img = RgbImage {
            w: 10,
            h: 10,
            rgb: vec![255; 300],
        };
        img.rgb[165..168].copy_from_slice(&[0; 3]);
        let (regions, _) = build(
            &img,
            &Params {
                min_area_mm2: 2.0,
                width_mm: 10.0,
                ..settings()
            },
        )
        .unwrap();
        assert_eq!(regions.colours.len(), 1);
        assert_eq!(regions.colours[0].pixels, 100);
        assert!(build(
            &img,
            &Params {
                merges: "{\"#ffffff\":\"#000000\",\"#000000\":\"#ffffff\"}",
                ..settings()
            }
        )
        .err()
        .unwrap()
        .contains("cycle"));
    }
}
