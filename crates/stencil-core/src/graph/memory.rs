//! Estimates retained output allocations, not allocator usage or process RSS.

use super::{types::Outputs, Art, Value};
use serde_json::Value as Json;
use std::mem::{size_of, size_of_val};

pub(crate) fn vec_bytes<T>(v: &Vec<T>) -> usize {
    v.capacity() * size_of::<T>()
}

pub(crate) fn json_bytes(j: &Json) -> usize {
    size_of::<Json>()
        + match j {
            Json::String(s) => s.capacity(),
            Json::Array(a) => vec_bytes(a) + a.iter().map(json_bytes).sum::<usize>(),
            Json::Object(o) => o
                .iter()
                .map(|(k, v)| size_of::<String>() + k.capacity() + json_bytes(v) + 32)
                .sum(),
            _ => 0,
        }
}

pub(crate) fn shapes_bytes(s: &crate::trace::Shapes) -> usize {
    size_of_val(s) + vec_bytes(&s.loops) + s.loops.iter().map(|l| vec_bytes(&l.segs)).sum::<usize>()
}

pub(crate) fn polygons_bytes(p: &crate::colour_regions::Polygons) -> usize {
    vec_bytes(p)
        + p.iter()
            .map(|polygon| vec_bytes(polygon) + polygon.iter().map(vec_bytes).sum::<usize>())
            .sum::<usize>()
}

impl Value {
    /// Conservative per-value charge: aliases in different outputs/entries are charged again.
    /// Includes buffer capacities and approximate JSON/container overhead, but not allocator overhead.
    pub fn estimated_bytes(&self) -> usize {
        2 * size_of::<usize>()
            + match self {
                Value::Image(i) => size_of_val(&**i) + vec_bytes(&i.rgb),
                Value::Mask(m) => size_of_val(&**m) + vec_bytes(&m.paint),
                Value::Shapes(s) => shapes_bytes(s),
                Value::Regions(r) => {
                    size_of_val(&**r)
                        + vec_bytes(&r.colours)
                        + r.colours
                            .iter()
                            .map(|c| polygons_bytes(&c.polygons))
                            .sum::<usize>()
                }
                Value::Pattern(p) => size_of_val(&**p) + p.kind.capacity(),
                Value::Solid(s) => size_of_val(&**s) + vec_bytes(&s.stl) + json_bytes(&s.stats),
                Value::Parts(p) => {
                    size_of_val(&**p)
                        + vec_bytes(&p.files)
                        + p.files
                            .iter()
                            .map(|(n, b)| n.capacity() + vec_bytes(b))
                            .sum::<usize>()
                        + json_bytes(&p.meta)
                }
                Value::Tiles(l) => l.estimated_bytes(),
                Value::Layer(l) => {
                    size_of_val(&**l)
                        + match &l.art {
                            Art::Image(i) => Value::Image(i.clone()).estimated_bytes(),
                            Art::Mask(m) => Value::Mask(m.clone()).estimated_bytes(),
                            Art::Shapes(s) => Value::Shapes(s.clone()).estimated_bytes(),
                        }
                }
                Value::Layout(j) => json_bytes(j),
                Value::Cuts(c) => {
                    size_of_val(&**c)
                        + vec_bytes(&c.pieces)
                        + c.pieces
                            .iter()
                            .map(|p| p.name.capacity() + polygons_bytes(&p.shapes))
                            .sum::<usize>()
                        + vec_bytes(&c.sheets)
                        + c.sheets
                            .iter()
                            .map(|s| s.name.capacity() + vec_bytes(&s.items))
                            .sum::<usize>()
                }
            }
    }
}

pub(super) fn outputs_bytes(key: &str, outputs: &Outputs) -> usize {
    // Key copies, map/queue slots and Rc headers are small but matter for tiny entries.
    key.len() * 2
        + 128
        + vec_bytes(outputs)
        + outputs
            .iter()
            .map(|(_, v)| v.estimated_bytes())
            .sum::<usize>()
}
