use super::super::{types::Outputs, Engine, Value, P};
use crate::{colour_regions, vector_lattice::Pattern, vector_tones};
use serde_json::json;
use std::{collections::HashMap, rc::Rc};

pub(in crate::graph) fn run_colour_regions(
    _: &Engine,
    inputs: &HashMap<String, Value>,
    p: &P,
) -> Result<Outputs, String> {
    let image = super::raster::input_image(inputs)?;
    let (regions, image) = colour_regions::build(
        image,
        &colour_regions::Params {
            colours: p.f("colours") as usize,
            flatten_regions: p.s("mode") == "flatten regions",
            flatten: p.f("flatten") as f32,
            edge_sensitivity: p.f("edge_sensitivity") as f32,
            merge_distance: p.f("merge_distance") as f32,
            min_area_mm2: p.f("min_area_mm2"),
            width_mm: p.f("width_mm"),
            merges: p.s("merges"),
        },
    )?;
    Ok(vec![
        ("regions", Value::Regions(Rc::new(regions))),
        ("image", Value::Image(Rc::new(image))),
    ])
}

fn pattern_from(p: &P) -> Pattern {
    Pattern {
        kind: p.s("kind").to_string(),
        cell_mm: p.f("cell_mm"),
        member_mm: p.f("member_mm"),
        angle: p.f("angle"),
        phase_x_mm: p.f("phase_x_mm"),
        phase_y_mm: p.f("phase_y_mm"),
    }
}

pub(in crate::graph) fn run_lattice_pattern(
    _: &Engine,
    _: &HashMap<String, Value>,
    p: &P,
) -> Result<Outputs, String> {
    let pattern = pattern_from(p);
    crate::vector_lattice::generate(&pattern, pattern.cell_mm, pattern.cell_mm)?;
    Ok(vec![("pattern", Value::Pattern(Rc::new(pattern)))])
}

pub(in crate::graph) fn run_vector_tones(
    _: &Engine,
    inputs: &HashMap<String, Value>,
    p: &P,
) -> Result<Outputs, String> {
    let Some(Value::Regions(regions)) = inputs.get("regions") else {
        return Err("connect Build colour regions to the regions input".into());
    };
    let linked = match inputs.get("pattern") {
        Some(Value::Pattern(p)) => Some(p.as_ref()),
        None => None,
        _ => return Err("connect a Lattice pattern to the pattern input".into()),
    };
    let defaults = json!({
        "kind":p.s("default_kind"), "cell_mm":p.f("cell_mm"),
        "member_mm":p.f("member_mm"), "angle":p.f("angle"),
        "phase_x_mm":p.f("phase_x_mm"), "phase_y_mm":p.f("phase_y_mm"),
        "polarity":p.s("polarity"), "boundary":p.s("boundary"),
        "rim_mm":p.f("rim_mm"), "size_mode":p.s("size_mode"),
        "coverage_pct":p.f("coverage_pct"),
    });
    let (shapes, diagnostics) =
        vector_tones::apply(regions, &defaults, p.s("assignments"), linked)?;
    Ok(vec![
        ("shapes", Value::Shapes(Rc::new(shapes))),
        ("regions", Value::Regions(regions.clone())),
        ("diagnostics", Value::Layout(Rc::new(diagnostics))),
    ])
}
