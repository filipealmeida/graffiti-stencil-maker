//! Per-tile bridging: a tile cut from a bridged stencil can hold pieces that were only joined through another
//! tile. They are found as 3D components, rasterised on the plate's top layer and bridged to the tile's largest
//! piece with the same bridge rules as the stencil itself.
use crate::islands::{bridge_labelled_validated, Grid};
use crate::mesh::{Mesh, P3};
use std::cell::RefCell;

mod geometry;
mod pieces;
mod spans;
pub use pieces::{Pieces, SPECK_MM};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum BridgeSpacing {
    #[default]
    Closest,
    Spread,
    Aligned,
    AlmostGreedy,
    LocalGraph,
    TileSpans,
}

#[derive(Clone, Copy, Debug)]
pub struct BridgeParams {
    pub bridge_mm: f64,
    pub min_contact_mm: f64,
    pub per_island: usize,
    pub raised: bool,
    pub easy: bool,
    pub chamfered: bool,
    pub bridge_height_mm: f64,
    pub base_layers: u32,
    pub layer_height: f64,
    /// Total plate height of the stencil (top of the layered solid).
    pub plate_top: f64,
    pub flip: bool,
    /// Minimum attachment-position angle, or undirected line-axis angle for line strategies.
    pub min_angle_deg: f64,
    pub spacing: BridgeSpacing,
    pub max_length: f64,
    pub passes: usize,
}

impl Default for BridgeParams {
    fn default() -> Self {
        BridgeParams {
            bridge_mm: 1.6,
            min_contact_mm: 0.0,
            per_island: 1,
            raised: true,
            easy: true,
            chamfered: false,
            bridge_height_mm: 2.0,
            base_layers: 0,
            layer_height: 0.2,
            plate_top: 0.0,
            flip: false,
            min_angle_deg: 0.0,
            spacing: BridgeSpacing::Closest,
            max_length: 4.0,
            passes: 1,
        }
    }
}

/// Connected components over shared vertices: (count, component of every triangle).
pub fn components(m: &Mesh) -> (usize, Vec<usize>) {
    let mut parent: Vec<usize> = (0..m.v.len()).collect();
    fn find(p: &mut [usize], mut x: usize) -> usize {
        while p[x] != x {
            p[x] = p[p[x]];
            x = p[x];
        }
        x
    }
    for t in &m.t {
        let (a, b, c) = (
            find(&mut parent, t[0]),
            find(&mut parent, t[1]),
            find(&mut parent, t[2]),
        );
        parent[b] = a;
        let c = find(&mut parent, c);
        let a = find(&mut parent, a);
        parent[c] = a;
    }
    let mut ids = std::collections::HashMap::new();
    let mut of = Vec::with_capacity(m.t.len());
    for t in &m.t {
        let r = find(&mut parent, t[0]);
        let n = ids.len();
        of.push(*ids.entry(r).or_insert(n));
    }
    (ids.len(), of)
}

/// The narrowest strip that holds two parts together: the contact target, with a floor for projects without one.
/// A bridge is only widened to the target at its ends, so the join never exceeds most of the bridge's own width.
pub fn join_mm(bp: &BridgeParams) -> f64 {
    bp.min_contact_mm
        .min(bp.bridge_mm * 0.8)
        .max(pieces::SPECK_MM)
}

pub(crate) fn cell_mm(bridge_mm: f64, size: [f64; 2], spacing: BridgeSpacing) -> f64 {
    (bridge_mm
        / if spacing == BridgeSpacing::LocalGraph {
            8.0
        } else {
            4.0
        })
    .max(0.2)
    .max(size[0].max(size[1]) / 1500.0)
}

impl BridgeParams {
    pub(crate) fn contact_cells(&self, cell: f64) -> i64 {
        if self.min_contact_mm > 0.0 {
            (self.min_contact_mm / cell).ceil() as i64 + 4
        } else {
            0
        }
    }
}

/// A mesh that, unioned into `m`, joins its separate pieces; `None` when `m` is a single piece.
/// `avoid` boxes (connector pockets) remain open.
pub fn bridge_mesh(
    m: &Mesh,
    avoid: &[(P3, P3)],
    bp: &BridgeParams,
) -> Result<Option<Mesh>, String> {
    let plane = if bp.flip { 0.0 } else { bp.plate_top };
    let pieces = Pieces::new(m, plane, bp.flip, join_mm(bp));
    let (lo, hi) = m.bounds();
    bridge_pieces(m, &pieces, avoid, [[lo[0], lo[1]], [hi[0], hi[1]]], bp)
}

/// `bridge_mesh` for pieces already found in `m`. `outline` is the tile's rectangle on the bridging plane: its
/// sides are cut edges, not material, so no bridge may run along one.
pub fn bridge_pieces(
    m: &Mesh,
    pieces: &Pieces,
    avoid: &[(P3, P3)],
    outline: [[f64; 2]; 2],
    bp: &BridgeParams,
) -> Result<Option<Mesh>, String> {
    bridge_pieces_inner(m, pieces, avoid, outline, bp, None)
}

struct PreviousSpans<'a> {
    original: &'a Pieces,
    axes: &'a [[[f64; 2]; 2]],
    origin: [f64; 2],
    cell: f64,
}

fn bridge_pieces_inner(
    m: &Mesh,
    pieces: &Pieces,
    avoid: &[(P3, P3)],
    outline: [[f64; 2]; 2],
    bp: &BridgeParams,
    previous: Option<PreviousSpans<'_>>,
) -> Result<Option<Mesh>, String> {
    if pieces.count() < 2 {
        return Ok(None);
    }
    crate::progress::step("rasterizing islands", 0.0);
    let (lo, hi) = m.bounds();
    let cell = cell_mm(bp.bridge_mm, [hi[0] - lo[0], hi[1] - lo[1]], bp.spacing);
    let (w, h) = (
        (((hi[0] - lo[0]) / cell).ceil() as usize).max(1),
        (((hi[1] - lo[1]) / cell).ceil() as usize).max(1),
    );
    let label = pieces.raster([lo[0], lo[1]], cell, w, h);
    let mut count = vec![0usize; pieces.count()];
    for &l in &label {
        if l > 0 {
            count[l as usize - 1] += 1;
        }
    }
    if bp.spacing == BridgeSpacing::LocalGraph {
        let absent = count.iter().filter(|&&cells| cells == 0).count();
        crate::progress::step(
            &format!("preparing clearance masks; {absent} pieces absent from grid"),
            0.08,
        );
    } else {
        crate::progress::step("preparing clearance masks", 0.08);
    }
    // pieces smaller than a cell cannot be bridged here: the caller's final check reports them
    let Some(frame) = pieces.frame().filter(|&f| count[f] > 0) else {
        return Ok(None);
    };
    let to_cell = |x: f64, y: f64| -> (i64, i64) {
        (
            ((x - lo[0]) / cell).floor() as i64,
            ((y - lo[1]) / cell).floor() as i64,
        )
    };
    let mut grid = Grid {
        w,
        h,
        m: label.iter().map(|&l| l > 0).collect(),
    };
    let mut avoid_mask = vec![false; w * h];
    for (bl, bh) in avoid {
        let (x0, y0) = to_cell(bl[0], bl[1]);
        let (x1, y1) = to_cell(bh[0], bh[1]);
        for cy in y0.max(0)..=y1.min(h as i64 - 1) {
            for cx in x0.max(0)..=x1.min(w as i64 - 1) {
                avoid_mask[cy as usize * w + cx as usize] = true;
            }
        }
    }
    let [fl, fh] = outline;
    let edge: Vec<[f32; 2]> = (0..w * h)
        .map(|i| {
            let x = lo[0] + ((i % w) as f64 + 0.5) * cell;
            let y = lo[1] + ((i / w) as f64 + 0.5) * cell;
            [
                ((x - fl[0]).min(fh[0] - x) / cell) as f32,
                ((y - fl[1]).min(fh[1] - y) / cell) as f32,
            ]
        })
        .collect();
    let radius = ((bp.bridge_mm / cell).round() as i64).max(1);
    if bp.spacing == BridgeSpacing::TileSpans {
        let axes = {
            let _phase = crate::progress::scope("planning tile-wide strips", 0.1, 0.45);
            spans::plan(
                w,
                h,
                &label,
                frame + 1,
                radius.max(bp.contact_cells(cell)),
                &avoid_mask,
                bp.per_island.clamp(1, 5),
                bp.min_angle_deg,
            )
        };
        let mut strips = Vec::with_capacity(axes.len());
        for (i, &axis) in axes.iter().enumerate() {
            crate::progress::step(
                "building tile-wide strips",
                0.45 + 0.1 * i as f64 / axes.len() as f64,
            );
            strips.push(geometry::build_axis(axis, [lo[0], lo[1]], cell, bp)?);
        }
        let mut out = merge_nearby_bridges(strips)?;
        if !axes.is_empty() {
            for &(lo, hi) in avoid {
                out = out.subtract(&Mesh::cuboid(lo, hi))?;
            }
            let clip = Mesh::cuboid([fl[0], fl[1], -1.0], [fh[0], fh[1], bp.plate_top + 1.0]);
            out = out.intersect(&clip)?;
        }
        let merged = if axes.is_empty() {
            m.clone()
        } else {
            m.union(&out)?
        };
        let plane = if bp.flip { 0.0 } else { bp.plate_top };
        let remaining = Pieces::new(&merged, plane, bp.flip, join_mm(bp));
        if remaining.count() > 1 {
            let mut cleanup = *bp;
            cleanup.spacing = BridgeSpacing::LocalGraph;
            cleanup.passes = 1;
            let additional = {
                let _phase = crate::progress::scope("correcting remaining islands", 0.55, 0.98);
                bridge_pieces_inner(
                    &merged,
                    &remaining,
                    avoid,
                    outline,
                    &cleanup,
                    Some(PreviousSpans {
                        original: pieces,
                        axes: &axes,
                        origin: [lo[0], lo[1]],
                        cell,
                    }),
                )?
            };
            if let Some(mut additional) = additional {
                out = merge_bridge(out, &mut additional)?;
            }
        }
        return Ok((!out.t.is_empty()).then_some(out));
    }
    let mut rise = vec![f32::NAN; w * h];
    let angles = previous.as_ref().map(|p| {
        RefCell::new(spans::Angles::new(
            w,
            h,
            p.original.raster([lo[0], lo[1]], cell, w, h),
            p.original.frame().map(|i| i + 1),
            radius.max(bp.contact_cells(cell)),
            bp.min_angle_deg,
        ))
    });
    if let (Some(p), Some(angles)) = (&previous, &angles) {
        for &axis in p.axes {
            let axis = axis.map(|point| {
                [
                    (p.origin[0] + (point[0] + 0.5) * p.cell - lo[0]) / cell - 0.5,
                    (p.origin[1] + (point[1] + 0.5) * p.cell - lo[1]) / cell - 0.5,
                ]
            });
            angles.borrow_mut().record(axis);
        }
    }
    let validate = |ends, axis: [[f64; 2]; 2]| {
        if angles
            .as_ref()
            .is_some_and(|angles| !angles.borrow().allows(axis))
        {
            return false;
        }
        let axis = axis.map(|point| {
            [
                lo[0] + (point[0] + 0.5) * cell,
                lo[1] + (point[1] + 0.5) * cell,
            ]
        });
        let width = bp.bridge_mm.max(cell);
        let end_width = if bp.min_contact_mm > 0.0 {
            (bp.contact_cells(cell) as f64 * cell).max(width)
        } else {
            width
        };
        pieces.bridge_lands(ends, axis, cell, width, end_width)
    };
    let on_add = |axis| {
        if let Some(angles) = &angles {
            angles.borrow_mut().record(axis);
        }
    };
    let carved = {
        let _phase = crate::progress::scope("planning", 0.1, 0.7);
        bridge_labelled_validated(
            &mut grid,
            &label,
            frame as u32 + 1,
            radius,
            &mut rise,
            bp.per_island.clamp(1, 5),
            bp.min_angle_deg,
            bp.max_length,
            Some(&avoid_mask),
            Some(&edge),
            bp.contact_cells(cell),
            bp.spacing,
            bp.passes,
            (bp.spacing == BridgeSpacing::LocalGraph).then_some(&validate),
            previous.is_some(),
            previous.as_ref().map(|_| &on_add as &dyn Fn([[f64; 2]; 2])),
        )
    };
    if carved.carved == 0 {
        crate::progress::step("no feasible bridge spans", 1.0);
        return Ok(None);
    }

    let mut out = Mesh::default();
    let mut separate = Vec::new();
    crate::progress::step("building bridge meshes", 0.72);
    for (index, path) in carved.paths.iter().enumerate() {
        if index == 0 || index * 100 / carved.paths.len() != (index - 1) * 100 / carved.paths.len()
        {
            crate::progress::step(
                &format!("building bridge mesh {}/{}", index + 1, carved.paths.len()),
                0.72 + 0.25 * index as f64 / carved.paths.len() as f64,
            );
        }
        let mut bridge = if let Some(axis) = path.axis {
            geometry::build_axis(axis, [lo[0], lo[1]], cell, bp)?
        } else {
            geometry::build(&path.cells, w, [lo[0], lo[1]], cell, bp, path.straight)?
        };
        if bp.spacing == BridgeSpacing::LocalGraph {
            separate.push(bridge);
        } else {
            out = merge_bridge(out, &mut bridge)?;
        }
    }
    if bp.spacing == BridgeSpacing::LocalGraph {
        out = merge_nearby_bridges(separate)?;
    }
    crate::progress::step("keeping connector pockets open", 0.98);
    for &(lo, hi) in avoid {
        out = out.subtract(&Mesh::cuboid(lo, hi))?;
    }
    crate::progress::step("bridge meshes complete", 1.0);
    Ok(Some(out))
}

fn merge_bridge(out: Mesh, bridge: &mut Mesh) -> Result<Mesh, String> {
    let mut merged = out.union(bridge)?;
    let mut nudge = 1e-3;
    while !merged.is_edge_manifold() {
        if nudge > 0.1 {
            return Err("bridges could not be joined into a manifold solid".into());
        }
        bridge.translate([nudge, nudge, 0.0]);
        merged = out.union(bridge)?;
        nudge *= 2.0;
    }
    Ok(merged)
}

fn merge_nearby_bridges(bridges: Vec<Mesh>) -> Result<Mesh, String> {
    let bounds: Vec<_> = bridges.iter().map(Mesh::bounds).collect();
    let mut groups: Vec<usize> = (0..bridges.len()).collect();
    fn root(groups: &mut [usize], mut i: usize) -> usize {
        while groups[i] != i {
            groups[i] = groups[groups[i]];
            i = groups[i];
        }
        i
    }
    for i in 0..bridges.len() {
        for j in 0..i {
            // Allow for the largest possible cumulative nudge in merge_bridge.
            if (0..3).all(|k| {
                bounds[i].0[k] <= bounds[j].1[k] + 0.3 && bounds[j].0[k] <= bounds[i].1[k] + 0.3
            }) {
                let a = root(&mut groups, i);
                let b = root(&mut groups, j);
                groups[a] = b;
            }
        }
    }
    let mut batches: Vec<Vec<Mesh>> = (0..bridges.len()).map(|_| Vec::new()).collect();
    for (i, bridge) in bridges.into_iter().enumerate() {
        batches[root(&mut groups, i)].push(bridge);
    }
    let mut out = Mesh::default();
    for batch in batches {
        let mut merged = Mesh::default();
        for mut bridge in batch {
            merged = merge_bridge(merged, &mut bridge)?;
        }
        out.append(&merged);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nearby_bridge_batches_merge_overlaps_and_keep_separate_solids() {
        let a = Mesh::cuboid([0.0, 0.0, 0.0], [3.0, 3.0, 2.0]);
        let b = Mesh::cuboid([2.0, 0.0, 0.0], [5.0, 3.0, 2.0]);
        let c = Mesh::cuboid([20.0, 0.0, 0.0], [22.0, 3.0, 2.0]);
        let merged = merge_nearby_bridges(vec![a, b, c]).unwrap();
        assert!(merged.is_watertight());
        assert_eq!(components(&merged).0, 2);
        assert!((merged.volume() - 42.0).abs() < 1e-6);
    }
}
