//! Vector patterns clipped against a shared colour partition, in physical coordinates.

use crate::colour_regions::{hex, ColourRegions, Polygons};
use crate::trace::{Cubic, Loop, Shapes};
use crate::vector_lattice::{self, Pattern};
use i_triangle::i_overlay::core::{fill_rule::FillRule, overlay_rule::OverlayRule};
use i_triangle::i_overlay::float::single::SingleFloatOverlay;
use i_triangle::i_overlay::mesh::float::outline::offset::OutlineOffset;
use i_triangle::i_overlay::mesh::float::style::{LineJoin, OutlineStyle};
use serde_json::{json, Map, Value as Json};
use std::collections::HashMap;

pub fn pattern_info(p: &Pattern) -> Json {
    json!({"kind": "pattern", "pattern_kind": p.kind, "cell_mm": p.cell_mm,
        "member_mm": p.member_mm, "angle": p.angle,
        "phase_x_mm": p.phase_x_mm, "phase_y_mm": p.phase_y_mm})
}

fn number(config: &Json, name: &str, min: f64, max: f64) -> Result<f64, String> {
    let value = config[name]
        .as_f64()
        .filter(|v| v.is_finite() && *v >= min && *v <= max)
        .ok_or_else(|| format!("invalid {name}: use a value from {min} to {max}"))?;
    Ok(value)
}

fn choice<'a>(config: &'a Json, name: &str, options: &[&str]) -> Result<&'a str, String> {
    config[name]
        .as_str()
        .filter(|s| options.contains(s))
        .ok_or_else(|| format!("invalid {name}: choose {}", options.join(", ")))
}

pub fn area(polygons: &Polygons) -> f64 {
    polygons
        .iter()
        .map(|shape| {
            shape
                .iter()
                .enumerate()
                .map(|(i, contour)| {
                    let a = contour
                        .iter()
                        .zip(contour.iter().cycle().skip(1))
                        .take(contour.len())
                        .map(|(a, b)| a[0] * b[1] - a[1] * b[0])
                        .sum::<f64>()
                        .abs()
                        * 0.5;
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

fn member_for_coverage(p: &Pattern, target: f64) -> Result<f64, String> {
    let (width, height) = match p.kind.as_str() {
        "dots" => (p.cell_mm, p.cell_mm * 3.0_f64.sqrt()),
        "checker" => (2.0 * p.cell_mm, 2.0 * p.cell_mm),
        _ => (p.cell_mm, p.cell_mm),
    };
    let (mut low, mut high) = (0.0001, p.cell_mm);
    let coverage = |member| {
        let sample = Pattern {
            kind: p.kind.clone(),
            cell_mm: p.cell_mm,
            member_mm: member,
            angle: 0.0,
            phase_x_mm: 0.0,
            phase_y_mm: 0.0,
        };
        vector_lattice::generate(&sample, width, height).map(|p| area(&p) / (width * height))
    };
    let maximum = coverage(high)?;
    if target > maximum + 0.005 {
        return Err(format!("{} cannot reach {:.0}% member coverage without exceeding its cell size (maximum {:.1}%): change coverage, polarity or lattice",
            p.kind, target*100.0, maximum*100.0));
    }
    for _ in 0..14 {
        let member = (low + high) * 0.5;
        if coverage(member)? < target {
            low = member;
        } else {
            high = member;
        }
    }
    Ok((low + high) * 0.5)
}

pub fn apply(
    regions: &ColourRegions,
    defaults: &Json,
    assignments: &str,
    linked: Option<&Pattern>,
) -> Result<(Shapes, Json), String> {
    let assignments: Map<String, Json> = if assignments.trim().is_empty() {
        Map::new()
    } else {
        serde_json::from_str(assignments)
            .map_err(|e| format!("invalid pattern assignments: {e}"))?
    };
    let fields = [
        "kind",
        "cell_mm",
        "member_mm",
        "angle",
        "phase_x_mm",
        "phase_y_mm",
        "polarity",
        "boundary",
        "rim_mm",
        "size_mode",
        "coverage_pct",
    ];
    if assignments.len() > 100 {
        return Err("too many pattern assignments: reset unused assignments".into());
    }
    for (id, value) in &assignments {
        if !id.starts_with('#') || id.len() != 7 || !id[1..].bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(format!("invalid pattern colour '{id}': use #rrggbb"));
        }
        let object = value
            .as_object()
            .ok_or("each pattern assignment must be an object")?;
        if let Some(key) = object.keys().find(|k| !fields.contains(&k.as_str())) {
            return Err(format!("unknown pattern setting '{key}'"));
        }
    }
    let scale = regions.width_mm / regions.w as f64;
    let mut paint: Polygons = Vec::new();
    let mut cache: HashMap<String, Polygons> = HashMap::new();
    let mut summaries = Vec::new();
    for (i, colour) in regions.colours.iter().enumerate() {
        crate::progress::step(
            "clip vector patterns",
            i as f64 / regions.colours.len().max(1) as f64,
        );
        let id = hex(colour.colour);
        let mut config = defaults.clone();
        if let Some(p) = linked {
            config["kind"] = json!(p.kind);
            config["cell_mm"] = json!(p.cell_mm);
            config["member_mm"] = json!(p.member_mm);
            config["angle"] = json!(p.angle);
            config["phase_x_mm"] = json!(p.phase_x_mm);
            config["phase_y_mm"] = json!(p.phase_y_mm);
        }
        if let Some(overrides) = assignments.get(&id) {
            for (key, value) in overrides.as_object().ok_or("invalid pattern assignment")? {
                config[key] = value.clone();
            }
        }
        let kind = config["kind"]
            .as_str()
            .ok_or("pattern kind must be a name")?;
        let kind = if kind == "auto" {
            if i == 0 {
                "solid"
            } else if i == regions.colours.len() - 1 {
                "empty"
            } else {
                "hexagon"
            }
        } else {
            kind
        };
        let region: Polygons = colour
            .polygons
            .iter()
            .map(|s| {
                s.iter()
                    .map(|c| c.iter().map(|p| [p[0] * scale, p[1] * scale]).collect())
                    .collect()
            })
            .collect();
        let mut member = number(&config, "member_mm", 0.0001, 100.0)?;
        let mut cuts = if kind == "solid" {
            region.clone()
        } else if kind == "empty" {
            Vec::new()
        } else {
            let polarity = choice(
                &config,
                "polarity",
                &["paint openings", "retained material"],
            )?;
            let mut pattern = Pattern {
                kind: kind.to_string(),
                member_mm: member,
                cell_mm: number(&config, "cell_mm", 0.5, 50.0)?,
                angle: number(&config, "angle", -360.0, 360.0)?,
                phase_x_mm: number(&config, "phase_x_mm", -2000.0, 2000.0)?,
                phase_y_mm: number(&config, "phase_y_mm", -2000.0, 2000.0)?,
            };
            if choice(&config, "size_mode", &["member width", "paint coverage"])?
                == "paint coverage"
            {
                let target = number(&config, "coverage_pct", 1.0, 95.0)? / 100.0;
                pattern.member_mm = member_for_coverage(
                    &pattern,
                    if polarity == "retained material" {
                        1.0 - target
                    } else {
                        target
                    },
                )?;
                member = pattern.member_mm;
            }
            let key = pattern_info(&pattern).to_string();
            if !cache.contains_key(&key) {
                cache.insert(
                    key.clone(),
                    vector_lattice::generate(&pattern, regions.width_mm, regions.height_mm())?,
                );
            }
            let lattice = &cache[&key];
            region.overlay(
                lattice,
                if polarity == "retained material" {
                    OverlayRule::Difference
                } else {
                    OverlayRule::Intersect
                },
                FillRule::NonZero,
            )
        };
        if choice(&config, "boundary", &["exact clip", "boundary rim"])? == "boundary rim"
            && !cuts.is_empty()
        {
            let rim = number(&config, "rim_mm", 0.01, 100.0)?;
            let interior =
                region.outline(&OutlineStyle::new(-rim).line_join(LineJoin::Round(0.01)));
            cuts = cuts.overlay(&interior, OverlayRule::Intersect, FillRule::NonZero);
        }
        let region_area = area(&region);
        let coverage = area(&cuts) / region_area.max(1e-12);
        summaries.push(json!({"colour":id,"kind":kind,"member_mm":member,
            "paint_coverage_pct":coverage*100.0,"cutout_components":cuts.len()}));
        paint.extend(cuts);
    }
    let empty: Polygons = Vec::new();
    let paint = paint.overlay(&empty, OverlayRule::Union, FillRule::NonZero);
    let vertex_count: usize = paint.iter().flatten().map(Vec::len).sum();
    if vertex_count > 2_000_000 {
        return Err(
            "vector pattern is too complex: increase cell size or simplify colour regions".into(),
        );
    }
    let loops = paint
        .iter()
        .flatten()
        .map(|c| Loop {
            segs: c
                .iter()
                .zip(c.iter().cycle().skip(1))
                .take(c.len())
                .map(|(a, b)| {
                    let a = [a[0] / scale, a[1] / scale];
                    let b = [b[0] / scale, b[1] / scale];
                    Cubic([
                        a,
                        [a[0] + (b[0] - a[0]) / 3.0, a[1] + (b[1] - a[1]) / 3.0],
                        [
                            a[0] + 2.0 * (b[0] - a[0]) / 3.0,
                            a[1] + 2.0 * (b[1] - a[1]) / 3.0,
                        ],
                        b,
                    ])
                })
                .collect(),
        })
        .collect();
    let unused: Vec<&str> = assignments
        .keys()
        .filter(|id| !regions.colours.iter().any(|c| hex(c.colour) == **id))
        .map(String::as_str)
        .collect();
    Ok((
        Shapes {
            w: regions.w,
            h: regions.h,
            width_mm: Some(regions.width_mm),
            loops,
        },
        json!({"colours":summaries,"unused_assignments":unused,"vertices":vertex_count,
            "checks":"Planar unions and clipping; final mesh and stencil connectivity are checked downstream."}),
    ))
}

pub fn pattern_svg(p: &Pattern) -> Result<String, String> {
    let size = p.cell_mm * 3.0;
    let polygons = vector_lattice::generate(p, size, size)?;
    Ok(format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"300\" height=\"300\" viewBox=\"0 0 {size} {size}\"><rect width=\"{size}\" height=\"{size}\" fill=\"white\"/><path fill=\"black\" fill-rule=\"evenodd\" d=\"{}\"/></svg>",
        crate::colour_regions::path(&polygons)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::colour_regions::RegionColour;

    fn regions() -> ColourRegions {
        ColourRegions {
            w: 20,
            h: 20,
            width_mm: 20.0,
            colours: vec![RegionColour {
                colour: [0; 3],
                pixels: 400,
                polygons: vec![vec![vec![
                    [0.0, 0.0],
                    [0.0, 20.0],
                    [20.0, 20.0],
                    [20.0, 0.0],
                ]]],
            }],
        }
    }

    fn defaults() -> Json {
        json!({"kind":"lines","cell_mm":4.0,"member_mm":0.8,"angle":0.0,
            "phase_x_mm":0.0,"phase_y_mm":0.0,"polarity":"paint openings",
            "boundary":"exact clip","rim_mm":0.6,"size_mode":"member width","coverage_pct":25.0})
    }

    #[test]
    fn vector_polarity_and_boundary_rim_have_geometric_meaning() {
        let (_, open) = apply(&regions(), &defaults(), "", None).unwrap();
        let mut config = defaults();
        config["polarity"] = json!("retained material");
        let (_, material) = apply(&regions(), &config, "", None).unwrap();
        let a = open["colours"][0]["paint_coverage_pct"].as_f64().unwrap();
        let b = material["colours"][0]["paint_coverage_pct"]
            .as_f64()
            .unwrap();
        assert!((a - 20.0).abs() < 0.01, "{a}");
        assert!((a + b - 100.0).abs() < 0.01, "{a}+{b}");
        config["boundary"] = json!("boundary rim");
        config["rim_mm"] = json!(1.0);
        let (shapes, _) = apply(&regions(), &config, "", None).unwrap();
        assert!(shapes
            .flatten(0.001)
            .iter()
            .flatten()
            .all(|p| p[0] >= 0.999 && p[0] <= 19.001 && p[1] >= 0.999 && p[1] <= 19.001));
    }

    #[test]
    fn coverage_is_measured_and_impossible_targets_are_rejected() {
        let mut config = defaults();
        config["size_mode"] = json!("paint coverage");
        config["coverage_pct"] = json!(33.0);
        let (_, info) = apply(&regions(), &config, "", None).unwrap();
        let actual = info["colours"][0]["paint_coverage_pct"].as_f64().unwrap();
        assert!((actual - 33.0).abs() < 0.05, "{actual}");
        config["kind"] = json!("checker");
        config["coverage_pct"] = json!(90.0);
        assert!(apply(&regions(), &config, "", None)
            .err()
            .unwrap()
            .contains("cannot reach"));
    }

    #[test]
    fn assignments_are_colour_identified_and_invalid_settings_are_reported() {
        let (shapes, _) = apply(
            &regions(),
            &defaults(),
            r##"{"#000000":{"kind":"empty"}}"##,
            None,
        )
        .unwrap();
        assert!(shapes.loops.is_empty());
        assert!(apply(
            &regions(),
            &defaults(),
            r##"{"#000000":{"cell_mm":"bad"}}"##,
            None
        )
        .is_err());
        assert!(apply(
            &regions(),
            &defaults(),
            r##"{"#000000":{"spacing":3}}"##,
            None
        )
        .is_err());
    }

    #[test]
    fn clipped_lattice_families_export_closed_manifold_edges_at_multiple_angles() {
        let mut regions = regions();
        regions.colours[0].polygons = vec![vec![vec![
            [0.0, 0.0],
            [0.0, 20.0],
            [20.0, 20.0],
            [20.0, 12.0],
            [11.0, 12.0],
            [11.0, 7.0],
            [20.0, 7.0],
            [20.0, 0.0],
        ]]];
        for kind in [
            "lines",
            "dots",
            "hexagon",
            "re-entrant hexagon",
            "hexachiral",
            "curved rectangle",
        ] {
            for angle in [0.0, 17.0, 45.0] {
                let mut config = defaults();
                config["kind"] = json!(kind);
                config["cell_mm"] = json!(6.0);
                config["angle"] = json!(angle);
                config["phase_x_mm"] = json!(0.7);
                let (shapes, _) = apply(&regions, &config, "", None).unwrap();
                let output = crate::vector_stencil::build(
                    &shapes,
                    5.0,
                    &crate::Params {
                        width_mm: 200.0,
                        margin_mm: 3.0,
                        thickness_mm: 2.0,
                        bridging: false,
                        ..crate::Params::default()
                    },
                )
                .unwrap_or_else(|e| panic!("{kind} {angle}: {e}"));
                let mesh = crate::mesh::Mesh::from_stl(&output.stl).unwrap();
                assert!(
                    mesh.is_watertight() && mesh.is_edge_manifold(),
                    "{kind} {angle}"
                );
            }
        }
    }
}
