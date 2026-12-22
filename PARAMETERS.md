### 3D import (`mesh_import`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `model_id` | Model | text | `""` | text |
| `format` | Format | text | `"stl"` | text |
| `scale` | Scale (x) | float | `1.0` | 0.001 to 1000.0 |
| `layer_height_mm` | Layer height (mm) | float | `0.2` | 0.05 to 0.6 |
| `margin_mm` | Existing border width (mm) | float | `0.0` | 0.0 to 500.0 |
| `allow_damaged` | Allow damaged mesh (unsafe) | bool | `false` | true \| false |

### Image (`source`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `image_id` | Image | text | `""` | text |
| `resolution` | Working resolution (px) | int | `1000.0` | 20.0 to 2000.0 |
| `resolution_percent` | Working resolution (%) | int | `0.0` | 0.0 to 100.0 |

### Text (`text`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `text` | Text | string | `"STENCIL"` | text |
| `font` | Font | choice | `"sans bold"` | sans bold \| serif bold |
| `system_font` | System font | text | `""` | text |
| `size` | Letter height (px) | int | `160.0` | 20.0 to 600.0 |
| `line_spacing` | Line spacing (x) | float | `1.0` | 0.7 to 2.0 |
| `padding` | Padding (px) | int | `20.0` | 0.0 to 200.0 |

### Crop & rotate (`transform`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `crop_left` | Crop left (%) | float | `0.0` | 0.0 to 90.0 |
| `crop_top` | Crop top (%) | float | `0.0` | 0.0 to 90.0 |
| `crop_right` | Crop right (%) | float | `0.0` | 0.0 to 90.0 |
| `crop_bottom` | Crop bottom (%) | float | `0.0` | 0.0 to 90.0 |
| `turn` | Turn (deg) | choice | `"0"` | 0 \| 90 \| 180 \| 270 |
| `angle` | Fine rotation (deg) | float | `0.0` | -45.0 to 45.0 |
| `flip_h` | Flip horizontally | bool | `false` | true \| false |
| `flip_v` | Flip vertically | bool | `false` | true \| false |

### Place (`place`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `move_x` | Move right (px) | float | `0.0` | -20000.0 to 20000.0 |
| `move_y` | Move down (px) | float | `0.0` | -20000.0 to 20000.0 |
| `scale_w_pct` | Scale width (%) | float | `100.0` | 1.0 to 1000.0 |
| `scale_h_pct` | Scale height (%) | float | `100.0` | 1.0 to 1000.0 |
| `width_px` | Or set the width to (px, 0 = use the scale) | int | `0.0` | 0.0 to 20000.0 |
| `height_px` | Or set the height to (px, 0 = use the scale) | int | `0.0` | 0.0 to 20000.0 |

### Collage (`canvas`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `arrange` | Arrange | choice | `"manual"` | manual \| row \| column |
| `layer_moves` | Layer moves | text | `""` | text |
| `layer_gap` | Gap between layers (px) | int | `0.0` | 0.0 to 2000.0 |
| `layer_align` | Align | choice | `"start"` | start \| centre \| end |
| `canvas_size` | Canvas size | choice | `"fit layers"` | fit layers \| fixed |
| `canvas_width` | Width when fixed (px) | int | `1000.0` | 16.0 to 12000.0 |
| `canvas_height` | Height when fixed (px) | int | `1000.0` | 16.0 to 12000.0 |
| `canvas_margin` | Margin round the layers (px) | int | `0.0` | 0.0 to 2000.0 |
| `overlap` | Where layers overlap | choice | `"darker wins"` | darker wins \| later on top |

### Repeat (`repeat`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `columns` | Columns | int | `3.0` | 1.0 to 50.0 |
| `rows` | Rows | int | `3.0` | 1.0 to 50.0 |
| `gap_x` | Gap between columns (px) | int | `0.0` | -2000.0 to 2000.0 |
| `gap_y` | Gap between rows (px) | int | `0.0` | -2000.0 to 2000.0 |
| `stagger_pct` | Shift every second row by (% of a cell) | float | `0.0` | -100.0 to 100.0 |
| `repeat_margin` | Margin round the grid (px) | int | `0.0` | 0.0 to 2000.0 |
| `overlap` | Where copies overlap | choice | `"darker wins"` | darker wins \| later on top |

### Threshold (`threshold`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `threshold` | Threshold | int | `256.0` | 0.0 to 256.0 |
| `invert` | Invert | bool | `false` | true \| false |

### Reduce colours (`reduce`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `colours` | Colours | int | `3.0` | 2.0 to 10.0 |
| `smooth` | Pre-blur (px) | float | `0.0` | 0.0 to 6.0 |
| `edge_smooth` | Edge-preserving smoothing (px) | float | `0.0` | 0.0 to 6.0 |
| `edge_sensitivity` | Smoothing colour tolerance | float | `30.0` | 1.0 to 150.0 |

### Remove colour specks (`clean_colours`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `min_area` | Minimum region area (px²) | int | `20.0` | 1.0 to 100000.0 |

### Split colours (`split_colours`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `invert` | Invert order | bool | `false` | true \| false |
| `colours` | Most colours to keep | int | `10.0` | 2.0 to 10.0 |
| `min_area` | Drop specks smaller than (% of image) | float | `0.0` | 0.0 to 5.0 |

### Build colour regions (`colour_regions`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `colours` | Colours | int | `4.0` | 2.0 to 10.0 |
| `mode` | Treatment | choice | `"flatten regions"` | flatten regions \| preserve shading |
| `flatten` | Flatten shading (px) | float | `2.0` | 0.0 to 6.0 |
| `edge_sensitivity` | Boundary colour tolerance | float | `30.0` | 1.0 to 150.0 |
| `merge_distance` | Merge similar colours (Lab) | float | `0.0` | 0.0 to 50.0 |
| `min_area_mm2` | Minimum region area (mm²) | float | `0.1` | 0.0 to 100.0 |
| `width_mm` | Artwork width (mm) | float | `184.0` | 20.0 to 2000.0 |
| `merges` | Colour merges | string | `""` | text |

### Lattice pattern (`lattice_pattern`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `kind` | Lattice | choice | `"hexagon"` | lines \| dots \| crosshatch \| checker \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical vertex-based hexagon \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `cell_mm` | Cell size (mm) | float | `2.5` | 0.5 to 50.0 |
| `member_mm` | Member width (mm) | float | `0.6` | 0.05 to 10.0 |
| `angle` | Rotation (deg) | float | `45.0` | 0.0 to 360.0 |
| `phase_x_mm` | Origin X (mm) | float | `0.0` | -50.0 to 50.0 |
| `phase_y_mm` | Origin Y (mm) | float | `0.0` | -50.0 to 50.0 |

### Apply vector tone patterns (`vector_tone_patterns`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `default_kind` | Default treatment | choice | `"auto"` | auto \| solid \| empty \| lines \| dots \| crosshatch \| checker \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical vertex-based hexagon \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `cell_mm` | Cell size (mm) | float | `2.5` | 0.5 to 50.0 |
| `member_mm` | Member width (mm) | float | `0.6` | 0.05 to 10.0 |
| `angle` | Rotation (deg) | float | `45.0` | 0.0 to 360.0 |
| `phase_x_mm` | Origin X (mm) | float | `0.0` | -50.0 to 50.0 |
| `phase_y_mm` | Origin Y (mm) | float | `0.0` | -50.0 to 50.0 |
| `size_mode` | Control pattern by | choice | `"member width"` | member width \| paint coverage |
| `coverage_pct` | Target paint coverage (%) | float | `25.0` | 1.0 to 95.0 |
| `polarity` | Lattice members are | choice | `"paint openings"` | paint openings \| retained material |
| `boundary` | Region boundary | choice | `"exact clip"` | exact clip \| boundary rim |
| `rim_mm` | Boundary rim width (mm) | float | `0.6` | 0.05 to 10.0 |
| `assignments` | Colour treatments | string | `""` | text |

### Apply tone patterns (`tone_patterns`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `plate_width_mm` | Plate width (mm) | int | `100.0` | 20.0 to 2000.0 |
| `invert` | Invert | bool | `false` | true \| false |
| `lattice_default` | Default lattice type | choice | `"auto"` | auto \| lines \| dots \| crosshatch \| checker \| solid \| empty \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical hexagon with hexagonal substructures \| hierarchical hexagon with kagome substructures \| hierarchical hexagon with triangular substructures \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical hexagon with re-entrant substructures \| hierarchical hexagon with hexachiral substructures \| hierarchical vertex-based hexagon \| hierarchical kagome with triangular substructures \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `spacing_mm` | Default pattern spacing (mm) | float | `2.5` | 0.0 to 20.0 |
| `angle` | Default pattern angle (deg) | int | `45.0` | 0.0 to 90.0 |
| `lattice_kind_1` | Type | choice | `"auto"` | auto \| lines \| dots \| crosshatch \| checker \| solid \| empty \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical hexagon with hexagonal substructures \| hierarchical hexagon with kagome substructures \| hierarchical hexagon with triangular substructures \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical hexagon with re-entrant substructures \| hierarchical hexagon with hexachiral substructures \| hierarchical vertex-based hexagon \| hierarchical kagome with triangular substructures \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `lattice_spacing_1` | Spacing (mm) | float | `0.0` | 0.0 to 20.0 |
| `lattice_cover_1` | Coverage (%) | float | `0.0` | 0.0 to 95.0 |
| `lattice_angle_1` | Angle (deg) | float | `-1.0` | -1.0 to 360.0 |
| `lattice_invert_1` | Invert pattern | bool | `false` | true \| false |
| `lattice_kind_2` | Type | choice | `"auto"` | auto \| lines \| dots \| crosshatch \| checker \| solid \| empty \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical hexagon with hexagonal substructures \| hierarchical hexagon with kagome substructures \| hierarchical hexagon with triangular substructures \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical hexagon with re-entrant substructures \| hierarchical hexagon with hexachiral substructures \| hierarchical vertex-based hexagon \| hierarchical kagome with triangular substructures \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `lattice_spacing_2` | Spacing (mm) | float | `0.0` | 0.0 to 20.0 |
| `lattice_cover_2` | Coverage (%) | float | `0.0` | 0.0 to 95.0 |
| `lattice_angle_2` | Angle (deg) | float | `-1.0` | -1.0 to 360.0 |
| `lattice_invert_2` | Invert pattern | bool | `false` | true \| false |
| `lattice_kind_3` | Type | choice | `"auto"` | auto \| lines \| dots \| crosshatch \| checker \| solid \| empty \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical hexagon with hexagonal substructures \| hierarchical hexagon with kagome substructures \| hierarchical hexagon with triangular substructures \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical hexagon with re-entrant substructures \| hierarchical hexagon with hexachiral substructures \| hierarchical vertex-based hexagon \| hierarchical kagome with triangular substructures \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `lattice_spacing_3` | Spacing (mm) | float | `0.0` | 0.0 to 20.0 |
| `lattice_cover_3` | Coverage (%) | float | `0.0` | 0.0 to 95.0 |
| `lattice_angle_3` | Angle (deg) | float | `-1.0` | -1.0 to 360.0 |
| `lattice_invert_3` | Invert pattern | bool | `false` | true \| false |
| `lattice_kind_4` | Type | choice | `"auto"` | auto \| lines \| dots \| crosshatch \| checker \| solid \| empty \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical hexagon with hexagonal substructures \| hierarchical hexagon with kagome substructures \| hierarchical hexagon with triangular substructures \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical hexagon with re-entrant substructures \| hierarchical hexagon with hexachiral substructures \| hierarchical vertex-based hexagon \| hierarchical kagome with triangular substructures \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `lattice_spacing_4` | Spacing (mm) | float | `0.0` | 0.0 to 20.0 |
| `lattice_cover_4` | Coverage (%) | float | `0.0` | 0.0 to 95.0 |
| `lattice_angle_4` | Angle (deg) | float | `-1.0` | -1.0 to 360.0 |
| `lattice_invert_4` | Invert pattern | bool | `false` | true \| false |
| `lattice_kind_5` | Type | choice | `"auto"` | auto \| lines \| dots \| crosshatch \| checker \| solid \| empty \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical hexagon with hexagonal substructures \| hierarchical hexagon with kagome substructures \| hierarchical hexagon with triangular substructures \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical hexagon with re-entrant substructures \| hierarchical hexagon with hexachiral substructures \| hierarchical vertex-based hexagon \| hierarchical kagome with triangular substructures \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `lattice_spacing_5` | Spacing (mm) | float | `0.0` | 0.0 to 20.0 |
| `lattice_cover_5` | Coverage (%) | float | `0.0` | 0.0 to 95.0 |
| `lattice_angle_5` | Angle (deg) | float | `-1.0` | -1.0 to 360.0 |
| `lattice_invert_5` | Invert pattern | bool | `false` | true \| false |
| `lattice_kind_6` | Type | choice | `"auto"` | auto \| lines \| dots \| crosshatch \| checker \| solid \| empty \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical hexagon with hexagonal substructures \| hierarchical hexagon with kagome substructures \| hierarchical hexagon with triangular substructures \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical hexagon with re-entrant substructures \| hierarchical hexagon with hexachiral substructures \| hierarchical vertex-based hexagon \| hierarchical kagome with triangular substructures \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `lattice_spacing_6` | Spacing (mm) | float | `0.0` | 0.0 to 20.0 |
| `lattice_cover_6` | Coverage (%) | float | `0.0` | 0.0 to 95.0 |
| `lattice_angle_6` | Angle (deg) | float | `-1.0` | -1.0 to 360.0 |
| `lattice_invert_6` | Invert pattern | bool | `false` | true \| false |
| `lattice_kind_7` | Type | choice | `"auto"` | auto \| lines \| dots \| crosshatch \| checker \| solid \| empty \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical hexagon with hexagonal substructures \| hierarchical hexagon with kagome substructures \| hierarchical hexagon with triangular substructures \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical hexagon with re-entrant substructures \| hierarchical hexagon with hexachiral substructures \| hierarchical vertex-based hexagon \| hierarchical kagome with triangular substructures \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `lattice_spacing_7` | Spacing (mm) | float | `0.0` | 0.0 to 20.0 |
| `lattice_cover_7` | Coverage (%) | float | `0.0` | 0.0 to 95.0 |
| `lattice_angle_7` | Angle (deg) | float | `-1.0` | -1.0 to 360.0 |
| `lattice_invert_7` | Invert pattern | bool | `false` | true \| false |
| `lattice_kind_8` | Type | choice | `"auto"` | auto \| lines \| dots \| crosshatch \| checker \| solid \| empty \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical hexagon with hexagonal substructures \| hierarchical hexagon with kagome substructures \| hierarchical hexagon with triangular substructures \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical hexagon with re-entrant substructures \| hierarchical hexagon with hexachiral substructures \| hierarchical vertex-based hexagon \| hierarchical kagome with triangular substructures \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `lattice_spacing_8` | Spacing (mm) | float | `0.0` | 0.0 to 20.0 |
| `lattice_cover_8` | Coverage (%) | float | `0.0` | 0.0 to 95.0 |
| `lattice_angle_8` | Angle (deg) | float | `-1.0` | -1.0 to 360.0 |
| `lattice_invert_8` | Invert pattern | bool | `false` | true \| false |
| `lattice_kind_9` | Type | choice | `"auto"` | auto \| lines \| dots \| crosshatch \| checker \| solid \| empty \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical hexagon with hexagonal substructures \| hierarchical hexagon with kagome substructures \| hierarchical hexagon with triangular substructures \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical hexagon with re-entrant substructures \| hierarchical hexagon with hexachiral substructures \| hierarchical vertex-based hexagon \| hierarchical kagome with triangular substructures \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `lattice_spacing_9` | Spacing (mm) | float | `0.0` | 0.0 to 20.0 |
| `lattice_cover_9` | Coverage (%) | float | `0.0` | 0.0 to 95.0 |
| `lattice_angle_9` | Angle (deg) | float | `-1.0` | -1.0 to 360.0 |
| `lattice_invert_9` | Invert pattern | bool | `false` | true \| false |
| `lattice_kind_10` | Type | choice | `"auto"` | auto \| lines \| dots \| crosshatch \| checker \| solid \| empty \| hexagon \| square \| rhombus \| enhanced rhombus I \| enhanced rhombus II \| triangle \| kagome \| octagon \| dodecagon \| circle \| petal nested circle \| petal-shaped \| C-shaped circle \| six-arc \| quadri-arc \| re-entrant hexagon \| double arrowhead \| star-shaped \| star-triangular \| star-arrowhead \| re-entrant star-shaped \| missing rib \| trichiral \| tetrachiral \| hexachiral \| anti-trichiral \| anti-tetrachiral \| re-entrant anti-trichiral \| bio-inspired re-entrant \| hexachiral II \| cross-shaped I \| cross-shaped II \| rotating triangle \| rotating quadrangle \| sheet with oval openings \| hierarchical self-similar hexagon \| hierarchical hexagon with hexagonal substructures \| hierarchical hexagon with kagome substructures \| hierarchical hexagon with triangular substructures \| hierarchical triangle \| hierarchical square \| hierarchical spiderweb \| pomelo peel inspired \| horseshoe-shaped \| hierarchical chiral \| hierarchical hexagon with re-entrant substructures \| hierarchical hexagon with hexachiral substructures \| hierarchical vertex-based hexagon \| hierarchical kagome with triangular substructures \| curved hexagon \| curved re-entrant hexagon \| curved rhombus \| curved rectangle |
| `lattice_spacing_10` | Spacing (mm) | float | `0.0` | 0.0 to 20.0 |
| `lattice_cover_10` | Coverage (%) | float | `0.0` | 0.0 to 95.0 |
| `lattice_angle_10` | Angle (deg) | float | `-1.0` | -1.0 to 360.0 |
| `lattice_invert_10` | Invert pattern | bool | `false` | true \| false |

### Smooth mask (`smooth`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `radius` | Smoothing (px) | float | `1.5` | 0.0 to 10.0 |
| `supersample` | Supersample (x) | int | `2.0` | 1.0 to 4.0 |

### Reshape paint (`morphology`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `op` | Operation | choice | `"open"` | erode \| dilate \| open \| close \| gradient \| white_hat \| black_hat \| thin \| skeleton \| hit_or_miss |
| `kernel` | Kernel shape | choice | `"disc"` | square \| disc \| diamond \| cross \| line \| ring |
| `radius` | Kernel radius (px) | int | `2.0` | 1.0 to 30.0 |
| `angle` | Line angle (deg) | float | `0.0` | 0.0 to 179.0 |
| `iterations` | Iterations | int | `1.0` | 0.0 to 10.0 |
| `pattern` | Hit-or-miss pattern | choice | `"endpoints"` | isolated \| endpoints \| corners \| junctions \| custom |
| `custom` | Custom 3x3 pattern | string | `"x00 011 x1x"` | text |
| `rotate` | Also match 90° rotations | bool | `true` | true \| false |

### Trace (`trace`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `smooth` | Smoothing (px) | float | `1.5` | 0.0 to 8.0 |
| `corner_deg` | Sharp corner angle (deg) | float | `60.0` | 20.0 to 180.0 |
| `tolerance` | Simplify tolerance (px) | float | `0.4` | 0.05 to 3.0 |
| `min_area` | Drop specks smaller than (px²) | float | `4.0` | 0.0 to 1000.0 |

### Round corners (`round_corners`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `max_angle` | Corners sharper than (deg) | float | `60.0` | 10.0 to 170.0 |
| `radius` | Arc radius (px) | float | `3.0` | 0.5 to 50.0 |
| `round_concave` | Also round empty spikes poking into the paint | bool | `false` | true \| false |

### Remove specks (`remove_islands`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `delete_specks` | Delete small paint specks | bool | `true` | true \| false |
| `fill_holes` | Fill small holes | bool | `true` | true \| false |
| `max_area` | Smaller than (px²) | float | `50.0` | 1.0 to 100000.0 |
| `keep_largest` | Keep only the largest shapes | int | `0.0` | 0.0 to 1000.0 |

### Rasterise shapes (`shapes_to_mask`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `resolution` | Resolution (px) | int | `1000.0` | 20.0 to 4000.0 |

### Stencil (`stencil`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `width_mm` | Plate width (mm) | float | `200.0` | 20.0 to 2000.0 |
| `thickness_mm` | Thickness (mm) | float | `6.0` | 0.2 to 100.0 |
| `margin_mm` | Margin (mm) | float | `8.0` | 0.0 to 500.0 |
| `flip` | Print upside down | bool | `false` | true \| false |
| `layer_height_mm` | Layer height (mm) | float | `0.2` | 0.05 to 5.0 |
| `extra_top_layers` | Extra top layers | int | `1.0` | 0.0 to 50.0 |
| `max_overhang_deg` | Overhang check angle (deg) | float | `0.0` | 0.0 to 89.0 |
| `min_island_mm2` | Delete islands under (mm²) | float | `0.0` | 0.0 to 100000.0 |
| `min_contact_mm` | Minimum surface contact (mm) | float | `0.0` | 0.0 to 3.0 |
| `min_first_layer_width_mm` | Minimum first-layer width (mm) | float | `0.0` | 0.0 to 10.0 |
| `first_layer_taper_mm` | Taper height (mm) | float | `1.0` | 0.0 to 50.0 |

### Vector stencil (`vector_stencil`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `detail` | Mesh detail | float | `5.0` | 0.5 to 20.0 |
| `width_mm` | Plate width (mm) | float | `200.0` | 20.0 to 2000.0 |
| `thickness_mm` | Thickness (mm) | float | `6.0` | 0.2 to 100.0 |
| `margin_mm` | Margin (mm) | float | `8.0` | 0.0 to 500.0 |
| `flip` | Print upside down | bool | `false` | true \| false |
| `layer_height_mm` | Layer height (mm) | float | `0.2` | 0.05 to 5.0 |
| `extra_top_layers` | Extra top layers | int | `1.0` | 0.0 to 50.0 |
| `max_overhang_deg` | Overhang check angle (deg) | float | `0.0` | 0.0 to 89.0 |
| `min_island_mm2` | Delete islands under (mm²) | float | `0.0` | 0.0 to 100000.0 |
| `min_contact_mm` | Minimum surface contact (mm) | float | `0.0` | 0.0 to 3.0 |
| `min_first_layer_width_mm` | Minimum first-layer width (mm) | float | `0.0` | 0.0 to 10.0 |
| `first_layer_taper_mm` | Taper height (mm) | float | `1.0` | 0.0 to 50.0 |
| `tile_method` | Tile method | choice | `"per_tile"` | per_tile \| cut_whole |

### Tile plan (`tile_layout`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `width_mm` | Plate width (mm) | float | `100.0` | 20.0 to 2000.0 |
| `margin_mm` | Margin (mm) | float | `8.0` | 0.0 to 500.0 |
| `max_x` | Maximum X (width) (mm) | float | `150.0` | 0.0 to 2000.0 |
| `max_y` | Maximum Y (depth) (mm) | float | `150.0` | 0.0 to 2000.0 |
| `seam_shift` | Seam may move up to (mm) | float | `8.0` | 0.0 to 50.0 |
| `seam_gap` | Seam clearance (mm, total) | float | `0.0` | 0.0 to 1.0 |
| `connector` | Connector shape | choice | `"hex"` | hex \| round \| none \| hinge (slide-in) |
| `hinge_axis` | Hinge seam coordinate (experimental) | choice | `"x"` | x \| y |
| `hinge_clearance` | Hinge radial clearance (mm) | float | `0.25` | 0.15 to 0.5 |
| `hinge_paint_out` | Roll with paint face outside | bool | `true` | true \| false |
| `connector_d` | Connector diameter (mm) | choice | `"3"` | 2.5 \| 3 \| 4 \| 5 \| 6 |
| `depth` | Connector depth into each tile (mm) | float | `10.0` | 4.0 to 20.0 |
| `clearance` | Connector hole clearance (mm, diametral) | float | `0.2` | 0.0 to 0.6 |
| `spacing` | Pockets about every (mm) | float | `30.0` | 10.0 to 200.0 |
| `segments` | Round segments | int | `48.0` | 24.0 to 128.0 |
| `edits` | Layout edits | text | `""` | text |

### Cut sheet (`cut_sheet`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `machine` | Machine | choice | `"laser"` | laser \| router |
| `tool_mm` | Kerf or bit diameter (mm) | float | `0.2` | 0.05 to 20.0 |
| `compensate` | Compensate paths for tool | bool | `true` | true \| false |
| `bridge_mm` | Bridge width (mm) | float | `2.0` | 0.5 to 20.0 |
| `bridges_per_island` | Bridges per island | int | `1.0` | 1.0 to 6.0 |
| `sheet_w` | Sheet width (mm, 0 = no sheet) | float | `0.0` | 0.0 to 5000.0 |
| `sheet_h` | Sheet height (mm, 0 = no sheet) | float | `0.0` | 0.0 to 5000.0 |
| `gap_mm` | Gap between parts (mm) | float | `3.0` | 0.0 to 50.0 |
| `width_mm` | Plate width (mm, outlines only) | float | `100.0` | 20.0 to 2000.0 |
| `margin_mm` | Margin (mm, outlines only) | float | `8.0` | 0.0 to 500.0 |

### Simplify mesh (`remesh`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `layer_from` | First layer | int | `1.0` | 1.0 to 1000.0 |
| `layer_to` | Last layer | int | `0.0` | 0.0 to 1000.0 |
| `tolerance_mm` | Largest shift of an outline (mm) | float | `0.1` | 0.01 to 1.0 |
| `smoothing` | Smoothing | float | `0.5` | 0.0 to 1.0 |
| `keep_material` | Only round towards material | bool | `true` | true \| false |
| `max_overhang_deg` | Largest overhang (deg) | float | `45.0` | 10.0 to 90.0 |
| `decimate` | Decimate flat faces and straight edges | bool | `true` | true \| false |
| `decimate_mm` | Largest surface shift (mm) | float | `0.02` | 0.005 to 0.5 |

### Tiles & mounting (old) (`export`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `max_x` | Maximum X (width) (mm) | float | `0.0` | 0.0 to 2000.0 |
| `max_y` | Maximum Y (depth) (mm) | float | `0.0` | 0.0 to 2000.0 |
| `seam_gap` | Seam clearance (mm, total) | float | `0.0` | 0.0 to 1.0 |
| `connector` | Connector shape | choice | `"hex"` | hex \| round \| none |
| `connector_d` | Connector diameter (mm) | choice | `"3"` | 2.5 \| 3 \| 4 \| 5 \| 6 |
| `depth` | Connector depth into each tile (mm) | float | `10.0` | 4.0 to 20.0 |
| `clearance` | Connector hole clearance (mm, diametral) | float | `0.2` | 0.0 to 0.6 |
| `segments` | Round segments | int | `48.0` | 24.0 to 128.0 |
| `pad_count` | Raised pads | int | `0.0` | 0.0 to 4.0 |
| `pad_thread` | Pad thread | choice | `"M8"` | M3 \| M4 \| M5 \| M6 \| M8 \| M10 |
| `pad_height` | Pad height (mm) | float | `6.0` | 1.0 to 30.0 |
| `thread_clearance` | Pad thread clearance (mm, radial) | float | `0.2` | 0.0 to 0.6 |
| `mount_screw` | Mounting screw | choice | `"none"` | none \| M3 \| M4 \| M5 \| M6 \| M8 \| M10 |
| `mount_clearance` | Mounting hole clearance (mm, diametral) | float | `0.3` | 0.0 to 1.0 |
| `mount_threaded` | Cut a real thread | bool | `true` | true \| false |
| `mount_offset` | Distance from a seam to the hole (mm) | float | `10.0` | 4.0 to 60.0 |
| `mount_extend` | Extender plate: distance between the two rows of holes (mm) | float | `20.0` | 8.0 to 100.0 |

### Roll-up seams (`roll_up_seams`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `pitch` | Hinge pitch (mm) | float | `20.0` | 12.0 to 200.0 |
| `axis` | Seam coordinate | choice | `"x"` | x \| y |
| `seam_shift` | Seam may move up to (mm) | float | `2.0` | 0.0 to 10.0 |
| `clearance` | Radial clearance (mm) | float | `0.25` | 0.15 to 0.5 |
| `paint_out` | Roll with paint face outside | bool | `true` | true \| false |
| `core_diameter` | Requested inner roll diameter (mm) | float | `60.0` | 30.0 to 500.0 |
| `max_assembly_length` | Largest printed assembly along roll (mm) | float | `200.0` | 40.0 to 2000.0 |
| `stiffeners` | Make slide-on stiffener rails | bool | `true` | true \| false |
| `rail_clearance` | Stiffener clearance (mm, per side) | float | `0.25` | 0.15 to 0.5 |

### Split volume (`tiles`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `split_mode` | Split mode | choice | `"stencil / plate"` | stencil / plate \| 3D object |
| `max_x` | Maximum X (width) (mm) | float | `200.0` | 20.0 to 2000.0 |
| `max_y` | Maximum Y (depth) (mm) | float | `200.0` | 20.0 to 2000.0 |
| `max_z` | Maximum Z (height) (mm, 0 = off) | float | `0.0` | 0.0 to 2000.0 |
| `seam_shift` | Seam may move up to (mm) | float | `10.0` | 0.0 to 30.0 |
| `seam_gap` | Seam clearance (mm, total) | float | `0.2` | 0.0 to 1.0 |
| `seam_angle_deg` | Seam bevel angle (deg from vertical, 0 = straight) | float | `0.0` | 0.0 to 60.0 |
| `reinforce` | Add material where no connector fits | bool | `true` | true \| false |
| `connector` | Connector shape | choice | `"hex"` | hex \| round \| none \| hinge (slide-in) |
| `hinge_axis` | Hinge seam coordinate (experimental) | choice | `"x"` | x \| y |
| `hinge_clearance` | Hinge radial clearance (mm) | float | `0.25` | 0.15 to 0.5 |
| `hinge_paint_out` | Roll with paint face outside | bool | `true` | true \| false |
| `connector_d` | Connector diameter (mm) | choice | `"4"` | 2.5 \| 3 \| 4 \| 5 \| 6 |
| `volume_spacing` | 3D connector target spacing (mm) | float | `30.0` | 15.0 to 100.0 |
| `depth` | Connector depth into each tile (mm) | float | `10.0` | 4.0 to 20.0 |
| `clearance` | Connector hole clearance (mm, diametral) | float | `0.2` | 0.0 to 0.6 |
| `segments` | Round segments | int | `48.0` | 24.0 to 128.0 |

### Add pads & mounting holes (`pads`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `pad_thread` | Pad thread | choice | `"M4"` | none \| M3 \| M4 \| M5 \| M6 \| M8 \| M10 |
| `pad_height` | Pad & mounting height above the plate (mm) | float | `4.0` | 1.0 to 20.0 |
| `thread_clearance` | Pad thread clearance (mm, radial) | float | `0.2` | 0.0 to 0.6 |
| `long_edge` | Add pads along edges longer than (mm) | float | `300.0` | 0.0 to 2000.0 |
| `mount_screw` | Mounting hole screw | choice | `"M4"` | none \| M3 \| M4 \| M5 \| M6 \| M8 \| M10 |
| `mount_threaded` | Threaded mounting holes | bool | `false` | true \| false |
| `mount_clearance` | Mounting hole clearance (mm, diametral) | float | `0.4` | 0.0 to 1.5 |
| `hole_spacing` | Hole every (mm) | float | `120.0` | 0.0 to 1000.0 |
| `joiner_offset` | Joiner hole distance from a seam (mm) | float | `12.0` | 0.0 to 60.0 |
| `extend` | Extender plate: distance between the two rows of holes (mm) | float | `25.0` | 10.0 to 120.0 |
| `segments` | Round segments | int | `48.0` | 24.0 to 128.0 |

### Border slabs (`ring`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `width` | Border width (mm) | float | `40.0` | 20.0 to 400.0 |
| `rings` | Number of rings | int | `1.0` | 1.0 to 5.0 |
| `slab_length` | Longest slab (mm) | float | `200.0` | 40.0 to 1000.0 |
| `gap` | Gap between parts (mm) | float | `0.0` | 0.0 to 1.0 |
| `joiner_thickness` | Joiner plate thickness (mm) | float | `4.0` | 2.0 to 12.0 |
| `hardware` | Add a bolt and a nut for the joiner plates | bool | `true` | true \| false |
| `screw_length` | Bolt length (mm) | float | `0.0` | 0.0 to 120.0 |
| `nut_clearance` | Nut thread clearance (mm, radial) | float | `0.2` | 0.0 to 0.6 |
| `tip_taper` | Bolt tip taper (mm, radial) | float | `1.0` | 0.0 to 2.0 |
| `tip_pitches` | Bolt tip taper length (thread pitches) | float | `1.0` | 0.5 to 4.0 |
| `number_parts` | Number the slabs | bool | `true` | true \| false |
| `number_size` | Number size (mm) | float | `10.0` | 4.0 to 30.0 |
| `pocket_depth` | Pocket depth (mm) | float | `0.0` | 0.0 to 3.0 |
| `wall_holes` | Mounting holes along the outer edge | bool | `false` | true \| false |
| `hole_spacing` | Hole every (mm) | float | `120.0` | 20.0 to 1000.0 |
| `segments` | Round segments | int | `48.0` | 24.0 to 128.0 |

### Remove fragments (`fragments`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `keep` | Fragments to keep per tile | int | `1.0` | 1.0 to 20.0 |
| `only_floating` | Only remove floating fragments | bool | `false` | true \| false |

### Transform 3D (`transform_3d`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `scale_x` | Scale X (x) | float | `1.0` | 0.001 to 1000.0 |
| `scale_y` | Scale Y (x) | float | `1.0` | 0.001 to 1000.0 |
| `scale_z` | Scale Z (x) | float | `1.0` | 0.001 to 1000.0 |
| `rotate_x` | Rotate X (deg) | float | `0.0` | -360.0 to 360.0 |
| `rotate_y` | Rotate Y (deg) | float | `0.0` | -360.0 to 360.0 |
| `rotate_z` | Rotate Z (deg) | float | `0.0` | -360.0 to 360.0 |

### Bridges (`bridges`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `bridge_mm` | Bridge width (mm) | float | `1.6` | 0.4 to 6.0 |
| `bridge_min_contact_mm` | Minimum bridge contact (mm) | float | `0.4` | 0.0 to 12.0 |
| `bridges_per_island` | Bridges per island | int | `1.0` | 1.0 to 5.0 |
| `bridge_spacing` | Bridge spacing | choice | `"aligned"` | closest \| spread \| aligned \| almost greedy \| local graph \| tile spans |
| `local_graph_passes` | Local graph passes | int | `1.0` | 1.0 to 4.0 |
| `bridge_min_angle_deg` | Minimum angle between bridges (deg) | float | `45.0` | 15.0 to 90.0 |
| `bridge_max_length` | Longest bridge (x shortest) | float | `4.0` | 1.0 to 16.0 |
| `raised_bridges` | Raised bridges | bool | `true` | true \| false |
| `z_bridging` | Z bridging | choice | `"easy"` | easy \| steps \| chamfered |
| `bridge_height_mm` | Bridge height (mm) | float | `2.0` | 0.1 to 20.0 |

### Multi-colour pack (`colour_set`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `holes` | Registration holes | int | `3.0` | 0.0 to 4.0 |
| `hole_d` | Hole diameter (mm) | float | `4.0` | 2.0 to 12.0 |
| `inset` | Hole distance from the edge (mm) | float | `0.0` | 0.0 to 100.0 |
| `pins` | Add alignment pins to the set | bool | `true` | true \| false |
| `pin_clearance` | Pin clearance (mm, diametral) | float | `0.2` | 0.0 to 1.0 |
| `pin_length` | Pin length (mm) | float | `12.0` | 4.0 to 60.0 |

### Make screws, nuts & plates (`hardware`)

| Parameter | Label | Type | Default | Range or choices |
|---|---|---|---|---|
| `extend` | Extender plate: distance between the two rows of holes (mm) | float | `25.0` | 10.0 to 120.0 |
| `joiner_thickness` | Joiner plate thickness (mm) | float | `4.0` | 2.0 to 10.0 |
| `plate` | Make the hand-sized plates | bool | `true` | true \| false |
| `plate_distance` | Distance between hole centres (mm) | float | `30.0` | 8.0 to 300.0 |
| `plate_height` | Plate thickness (mm) | float | `4.0` | 1.0 to 20.0 |
| `plate_padding` | Padding round the holes (mm) | float | `3.0` | 1.0 to 20.0 |
| `plate_threaded` | Threaded holes | bool | `false` | true \| false |
| `plate_clearance` | Plate hole clearance (mm, diametral) | float | `0.4` | 0.0 to 1.5 |
| `screw` | Screw size | choice | `"M4"` | M3 \| M4 \| M5 \| M6 \| M8 \| M10 |
| `length` | Bolt length (mm) | float | `20.0` | 4.0 to 120.0 |
| `nut_clearance` | Nut thread clearance (mm, radial) | float | `0.2` | 0.0 to 0.6 |
| `tip_taper` | Bolt tip taper (mm, radial) | float | `1.0` | 0.0 to 2.0 |
| `tip_pitches` | Bolt tip taper length (thread pitches) | float | `1.0` | 0.5 to 4.0 |
| `fit_test` | Connector fit-test strip | bool | `true` | true \| false |
| `connector` | Connector shape | choice | `"hex"` | hex \| round |
| `connector_d` | Connector diameter (mm) | choice | `"3"` | 2.5 \| 3 \| 4 \| 5 \| 6 |
| `segments` | Round segments | int | `48.0` | 24.0 to 128.0 |
