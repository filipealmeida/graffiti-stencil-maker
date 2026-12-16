use image::{Rgb, RgbImage};
use stencil_core::colour::{pattern_at, Pattern};
use stencil_core::lattice::{LatticeTile, LATTICES};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args()
        .nth(1)
        .ok_or("provide the output PNG path")?;
    let (columns, cell) = (7u32, 160u32);
    let names = LATTICES.iter().copied().chain([
        "lines",
        "dots",
        "crosshatch",
        "checker",
        "solid",
        "empty",
    ]);
    let rows = ((LATTICES.len() + 6) as u32).div_ceil(columns);
    let mut image = RgbImage::from_pixel(columns * cell, rows * cell, Rgb([235, 235, 235]));
    for (i, name) in names.enumerate() {
        let tile = LatticeTile::new(name);
        let pattern = Pattern::parse(name);
        if tile.is_none() && pattern.is_none() {
            return Err(format!("unknown pattern: {name}").into());
        }
        let threshold = tile.as_ref().map_or(0.0, |t| t.threshold(0.25));
        let (left, top) = ((i as u32 % columns) * cell, (i as u32 / columns) * cell);
        for y in 2..cell - 2 {
            for x in 2..cell - 2 {
                let u = (x - 2) as f64 * 2.0 / (cell - 4) as f64;
                let v = (y - 2) as f64 * 2.0 / (cell - 4) as f64;
                let paint = if let Some(tile) = &tile {
                    tile.sample(u, v, threshold)
                } else {
                    pattern_at(pattern.expect("validated pattern"), u, v, 1.0, 0.25, 0.0)
                };
                let shade = if paint { 0 } else { 255 };
                image.put_pixel(left + x, top + y, Rgb([shade; 3]));
            }
        }
    }
    image.save(path)?;
    Ok(())
}
