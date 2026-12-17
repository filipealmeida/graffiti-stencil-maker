//! Tile-layout and cut-sheet adapters.

use super::super::types::Outputs;
use super::super::{Engine, Value, P};
use std::{collections::HashMap, rc::Rc};

pub(in crate::graph) fn run_tile_layout(
    _: &Engine,
    i: &HashMap<String, Value>,
    p: &P,
) -> Result<Outputs, String> {
    use crate::tile_first as tf;
    let diameter: f64 = p.s("connector_d").parse().unwrap_or(3.0);
    let lp = tf::LayoutParams {
        edits: tf::Edits::parse(p.s("edits"))?,
        width: match i.get("shapes") {
            Some(Value::Shapes(s)) => s
                .width_mm
                .map_or(p.f("width_mm"), |w| w + 2.0 * p.f("margin_mm")),
            _ => p.f("width_mm"),
        },
        margin: p.f("margin_mm"),
        max_x: p.f("max_x"),
        max_y: p.f("max_y"),
        seam_shift: p.f("seam_shift"),
        spec: tf::Connectors {
            shape: connector_shape(p),
            diameter,
            clearance: p.f("clearance"),
            depth: p.f("depth"),
            segments: p.f("segments") as usize,
            spacing: p.f("spacing"),
            seam_gap: p.f("seam_gap"),
        },
    };
    let mut layout = match (i.get("mask"), i.get("shapes")) {
        (Some(Value::Mask(m)), None) => tf::from_mask(&m.paint, m.w, m.h, &lp)?,
        (None, Some(Value::Shapes(s))) => tf::from_shapes(s, &lp)?,
        (None, None) => {
            return Err("connect a mask (for a Stencil) or shapes (for a Vector stencil)".into())
        }
        _ => return Err("connect either a mask or shapes, not both".into()),
    };
    if p.s("connector") == "hinge (slide-in)" {
        if p.f("seam_gap") != 0.0 || p.f("seam_angle_deg") != 0.0 {
            return Err("hinge (slide-in) requires zero seam gap and zero seam bevel angle".into());
        }
        layout.set_hinge(hinge_params(p, 0.0))?;
    }
    Ok(vec![("tiles", Value::Tiles(Rc::new(layout)))])
}

/// Slide-in hinges use hex rods on perpendicular seams, without adding a rod shape.
pub(super) fn connector_shape(p: &P) -> crate::tiles::Shape {
    match p.s("connector") {
        "round" => crate::tiles::Shape::Round,
        "none" => crate::tiles::Shape::None,
        _ => crate::tiles::Shape::Hex,
    }
}

pub(super) fn hinge_params(p: &P, thickness: f64) -> crate::hinge::Params {
    crate::hinge::Params {
        axis: if p.s("hinge_axis") == "y" { 1 } else { 0 },
        thickness,
        clearance: p.f("hinge_clearance"),
        paint_out: p.b("hinge_paint_out"),
    }
}

pub(in crate::graph) fn run_cut_sheet(
    _: &Engine,
    i: &HashMap<String, Value>,
    p: &P,
) -> Result<Outputs, String> {
    use crate::tile_first as tf;
    let owned;
    let layout: &tf::Layout = match (i.get("tiles"), i.get("shapes")) {
        (Some(Value::Tiles(l)), None) => l,
        (None, Some(Value::Shapes(s))) => {
            owned = tf::from_shapes(
                s,
                &tf::LayoutParams {
                    edits: tf::Edits::default(),
                    width: s
                        .width_mm
                        .map_or(p.f("width_mm"), |w| w + 2.0 * p.f("margin_mm")),
                    margin: p.f("margin_mm"),
                    max_x: 1e6,
                    max_y: 1e6,
                    seam_shift: 0.0,
                    spec: tf::Connectors {
                        shape: crate::tiles::Shape::None,
                        diameter: 3.0,
                        clearance: 0.2,
                        depth: 10.0,
                        segments: 48,
                        spacing: 30.0,
                        seam_gap: 0.0,
                    },
                },
            )?;
            &owned
        }
        (None, None) => return Err("connect a tile plan or outlines".into()),
        _ => return Err("connect either a tile plan or outlines, not both".into()),
    };
    let laser = p.s("machine") == "laser";
    let cuts = crate::cut_sheet::make(
        layout,
        &crate::cut_sheet::Params {
            laser,
            tool: p.f("tool_mm"),
            compensate: p.b("compensate"),
            bridge: p.f("bridge_mm"),
            bridges_per_island: p.f("bridges_per_island") as usize,
            sheet_w: p.f("sheet_w"),
            sheet_h: p.f("sheet_h"),
            gap: p.f("gap_mm"),
        },
    )?;
    let sheet = Value::Shapes(Rc::new(cuts.shapes()));
    Ok(vec![("sheet", sheet), ("cuts", Value::Cuts(Rc::new(cuts)))])
}
