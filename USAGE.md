# Usage

The project provides a Rust CLI and a browser-based node-graph studio. Both use the same Rust stencil engine.

## Command line

Build the CLI with `cargo build --release -p stencil-cli`, then run:

```sh
./target/release/stencil INPUT [OPTIONS]
```

Windows: `.\target\release\stencil.exe`. Use `stencil --help` for the complete, current flag list.

Examples:

```sh
stencil logo.png -o logo.stl
stencil artwork.svg --width 120 --thickness 3 --margin 10 --bridge 2 -o plate.stl
stencil artwork.svg --vector --bridges-per-island 3 -o plate.stl   # three bridges for every island
stencil artwork.svg --vector --bridges-per-island 2 --bridge-spread -o plate.stl   # distribute attachment positions around islands (--bridge-min-angle DEG)
stencil artwork.svg --bridge-spacing aligned --bridges-per-island 2 -o plate.stl  # share straight alignments across islands
stencil artwork.svg --z-bridging chamfered --bridge-height 2 -o plate.stl  # 2 mm bridges, chamfered at the top
stencil portrait.jpg --threshold 110 --invert
stencil logo.png --vector --detail 4
stencil tiled.png --tile-width 60 --tile-depth 60 --connector hex --pads 4 --pad-thread M6
stencil tiled.png --tile-width 60 --seam-clearance 0.3 -o tiled-parts.zip
stencil --project saved-studio-graph.json -o output/
stencil --project tiled.json --set tile_layout.max_x=60 --set bridges.bridge_mm=2.2 --layout layout.png --report --strict
```

Images can be PNG, JPG, BMP, or SVG (at most 100 MB and 100 megapixels). The CLI prints a `verified:` line with the
island and watertight check results and exits unsuccessfully if stencil validation fails. A single output part is
written as an STL; multi-part exports also produce a ZIP archive. Projects saved from the studio can be run with
`--project`; native builds cut tiles on all CPU cores (set `RAYON_NUM_THREADS` to limit it; output is identical);
picture ids are remapped automatically, including for projects saved by older versions.

Options that only apply to `--project`:

- `--set NODE.PARAM=VALUE` (repeatable) changes a node parameter before the run. NODE is a node id or a node type that
  appears once in the graph (`tile_layout.max_x=60`). Unknown nodes or parameters, out-of-range numbers and bad
  booleans or choices are rejected with a message that lists the valid names.
- `--tile-drawings DIR` writes every tile of each *Tile plan* as `stencil_rRcC.svg` and `.dxf` (mm, tile's lower-left origin; layers CUT, TILE, BLOCKS; blocks are not subtracted from the cut). `--layout FILE.svg` writes a vector plan picture when the plan comes from outlines.
- `--cut-sheets DIR` writes the parts and sheets of each *Cut sheet* node as SVG and DXF (mm). The node turns the tiles of a Tile plan (or outlines, as one tile) into flat parts for a laser (`machine=laser`, `tool_mm` = kerf) or a CNC router (`machine=router`, `tool_mm` = bit diameter): the material round the paint, islands tied with flat bridges (`bridge_mm`, `bridges_per_island`), connectors left out. Bridges are generated independently of the 3D Bridges node; raised bridges and passages underneath are not reproduced. By default paths are offset by half the tool size; set `compensate=false` for nominal material boundaries and apply compensation in CAM instead, never both. `tool_mm` still estimates inaccessible paint in nominal mode. Parts are packed on sheets of `sheet_w` × `sheet_h` in the plan's reading order (no rotation; 0 keeps the plan's rows) with `gap_mm` between their exported boundaries. For nominal paths, allow additional space for the compensated tool paths between parts and at sheet edges, and check the result in CAM. Layers: `CUT_1_INNER` (cut first) and `CUT_2_OUTER`; assign operations, depths and order in CAM. Example: `stencil --project p.json --set cut_sheet.machine=router --set cut_sheet.tool_mm=3 --set cut_sheet.compensate=false --cut-sheets out/`.
- `--layout FILE.png` writes the tile layout preview of each *Tile plan* node (paint dark, blocks blue, or orange
  where a block covers paint, seams red). With several layouts the node id is added to the file name. A graph that
  has only a layout and no stencil is accepted when this flag is given.
- `--report` prints the print-readiness verdict (`ready`, `check` or `blocked`), the findings and the slowest nodes.
  `--report-file FILE.json` writes the same report as JSON (`verdict`, `findings`, `timing`). `--strict` exits with an
  error unless the verdict is `ready`, which is useful in scripts. The findings match the badges in the studio.
- `--list-params [NODE]` prints every parameter `--set` accepts (type, default and range or choices) for all node
  types, or for one, and exits. `--params-format markdown` prints it as tables; the result is kept in
  [PARAMETERS.md](PARAMETERS.md).
- `--list-fonts` prints the installed fonts (PostScript name, family and style, path) and exits; with `--project` it
  lists only the fonts the project's Text nodes use, as `found` or `missing`.
- `--font NAME=PATH` (repeatable) uses a font file for a system font, `NAME` being the PostScript name the studio
  saved. `--font-dir DIR` (repeatable) adds a folder to search. Without them the project's fonts are looked up in the
  system's font folders; a font that cannot be found gives a warning and that Text node uses its built-in font.
- `--svg FILE.svg` and `--dxf FILE.dxf` write the outlines the graph holds (the `shapes` of a Trace node and of the
  nodes after it) as SVG or DXF. With several outline outputs the node and port are added to the name
  (`FILE-trace-shapes.dxf`). The DXF is for CAD and cutters: one closed polyline per outline on the layer `OUTLINE`,
  in picture pixels with y up. The studio has the same: on every node that takes or gives outlines, **Download SVG**
  and **Download DXF** sit side by side, and the other outlines of the node get an SVG / DXF pair each.
- `--source FILE` swaps the picture in the project's single Image node.
- `--batch DIR` runs the project once for every picture in DIR (png, jpg, bmp, svg); `--sweep NODE.PARAM=a,b,c`
  (repeatable, combinations are all run) runs it once for every value. With either, `-o` names a folder that gets one
  subfolder per run (STLs, ZIP and `report.json`) and a `summary.csv` (run, status, verdict, findings, seam step, paint under blocks, seconds). The
  report JSON also has a `metrics` object with those numbers, and a sweep names the run with the fewest seam steps.
  Multi-combination sweeps use a supervised worker to reuse unchanged graph results. Every combination reloads its
  input/project, picture override and required fonts into a fresh engine; reuse is allowed only when all registered
  asset bytes match, and node parameters and dependency keys still have to match. SVGs with linked image files run
  cold because those files can change independently. Reports keep the same format, with actual cache hits in
  `timing[].cached`. A failing worker is discarded and the next combination starts a fresh process; one failing run
  does not stop the rest, and the exit code is non-zero if any failed. Batch-only and single-combination runs retain
  separate processes.
  Other flags (`--set`, `--strict`, `--threads`) apply to every run.

```sh
stencil --list-params tile_layout
stencil --project tiled.json --sweep tile_layout.max_x=40,50,60 -o sweep/
stencil --project tiled.json --sweep tile_layout.seam_shift=0,4,8,12 -o seams/   # which seam position steps least
stencil --project tiled.json --batch pictures/ --strict -o batch/
stencil --project tiled.json --set vector_stencil.tile_method=cut_whole -o cut/   # fewer seam steps, slower
```

**Tile method** (Vector stencil with a Tile plan). `per_tile` (default) bridges each tile on its own. `cut_whole` bridges the
whole plate once, cuts the tiles from it so neighbours meet with the same bridges, and re-bridges only what the cut leaves loose.
On the mounting sandbox it cut seam steps from 78 mm to 12 mm but took about 4× longer (14 s against 3.5 s); on the inverted one
it made no difference (6 mm) and took 8× longer. Loose pieces of 10 mm or less that nothing can hold are dropped and reported as
a warning ("loose pieces dropped where tiles were cut"): paint may reach through there. Larger ones fail the build; use `per_tile`.

## Studio

### Start with a goal

On an empty canvas, choose what you want to make before opening or dropping an
image. **Smooth vector** is selected by default; **Quick STL** starts with a
single bridged plate, **Layered colours** creates registered plates, **Large
design** starts a tiled workflow with mounting parts, and **Laser / CNC**
creates flat parts on SVG/DXF sheets. The selected goal builds the graph for
you; you can inspect or change every node afterward. The
**Templates** menu remains available to rebuild the graph around its current
image, and **Ctrl+Z** undoes a template change.

Use **Export** to find the final, current printable outputs and see their print
readiness. Findings link back to the affected node and offer a suggested repair
when one is available. A blocked or warning result is still downloadable, but
review the findings before printing. Per-node downloads and **Project → Export
everything…** remain available for intermediate outputs and complete project
bundles.

### AI Image

Add **AI Image** from **+ prepare** (or **+ All**), then connect its `image` output
wherever you would connect an Image node. This is a Studio-only network integration;
it requires no changes to the Rust engine or CLI.

1. Select the image backend and enter its base URL (not an endpoint URL).
   ComfyUI uses a built-in **Z-Image Turbo FP8** workflow with
   `z_image_turbo_fp8_e4m3fn.safetensors`, `qwen_3_4b_fp8_mixed.safetensors`
   (Lumina2 encoder), and `ae.safetensors`. It includes VAE decoding before saving.
   Unsloth uses `POST /v1/images/generations`, with a configurable model identifier,
   defaulting to `unsloth/Qwen-Image-2.1-Turbo-GGUF`. Ensure the model is available
   in the server's Images subsystem, not its chat-model loader. OpenRouter uses
   `https://openrouter.ai/api/v1`; click **Load available image models** to discover
   its current catalogue or enter an image model ID manually. OpenRouter routes
   requests to online providers and may charge for generation; check availability,
   pricing and privacy terms before use. Not every online model is available there,
   and image-edit-only models requiring a reference image are not supported.
2. If authentication is required, enter the Bearer token in the masked **API key
   (this URL, session only)** field. Keys stay in page memory, scoped to the entered
   URL; they are not saved in projects, browser recovery drafts, presets, or logs,
   and must be re-entered after a reload. Do not put keys in URLs.
   A local project-root `.secrets` file with `STUDIO_KEY=...` is git-ignored and can
   be used for local backend testing; the browser does **not** automatically read it.
   Never put a secret in a `VITE_` build variable or commit it to source control.
3. Enter an image prompt. For ComfyUI and Unsloth, set width/height (multiples of 16, 256–2048), steps and seed.
   Seed `-1` chooses a new random seed; the last successful seed is displayed.
   ComfyUI defaults to 12 steps; selecting Unsloth defaults to 8, with guidance 1.
   For OpenRouter, available aspect ratio, resolution and quality choices appear after loading
   the catalogue and selecting a model. Other settings use provider defaults.
4. Optionally open **Chat backend settings** and set the Unsloth chat base URL,
   resident text-model identifier and key. Describe an image or change and click
   **Refine prompt**. This sends the conversation and current prompt to
   `/v1/chat/completions`; the reply becomes the editable image prompt. Review it,
   then click **Generate image** to submit an image request. Graph reruns, parameter
   edits and loading a project never make model-list, generation or chat requests automatically.

Use **Import image** to bring a PNG, JPEG, WebP, BMP or SVG generated by any other
service into this node, including services without a supported API. It replaces the
node's output without making a network request; WebP images are converted to PNG.
Claude can be used as a prompt
assistant through a compatible chat backend, but is not itself an image generator.

Chat is **prompt refinement plus text-to-image regeneration**, not image-to-image
editing or inpainting. These configured image models do not edit the previous
image, so regenerations may change details you wanted to preserve. No reference
images are sent. Conversation text and the last generated or imported image are saved with the
project; undo can restore earlier prompts/images in the current editing session.
Use **Download** to save the image. Failed or cancelled requests keep the
last successful image and downstream processing usable.

Only one image request per backend URL can run at a time in this page. Cancel stops
waiting locally and asks ComfyUI to delete only this request's queued job; already
running jobs (including Unsloth jobs) may continue on the server. Studio never sends
a global ComfyUI interrupt, which could stop another user's work. Requests time out
after 10 minutes; wait for the backend to finish before retrying a cancelled request.

**Browser access:** the servers must be reachable from the browser and allow the
Studio origin through CORS, including `Content-Type` and `Authorization` headers.
For example, start ComfyUI with
`--enable-cors-header http://127.0.0.1:5201` for that local Studio address.
An HTTPS-hosted Studio cannot contact an HTTP LAN backend: run Studio locally over
HTTP or serve the backends over HTTPS. There is no public relay or credential proxy.

**CLI boundary:** AI Image is not a CLI node, and projects containing it cannot
run directly with `stencil --project`. Download the generated PNG and pass that to
the CLI, or replace the AI Image node with an ordinary Image source before exporting
a CLI-compatible project. Stencil processing remains offline.

### Graph feedback

Nodes share a common width, with height determined by their ports. Inputs are on the
left and outputs on the right; primary ports come before optional inputs and diagnostic
outputs. Port positions and card dimensions stay fixed while processing, including when
thumbnails, warnings or errors arrive. Connecting another numbered input can add a row.

The card keeps a compact updating indicator, percentage, progress bar and elapsed-time
estimate. Hover or focus its status for the full processing message, or select the node
to read its status and findings in the inspector. Detailed steps remain in the console.
Previous results stay visible while updating and are marked as such. Stage colours identify
prepare/build/finish; connection colours and handle shapes identify data types.

### Bridges

The Bridges node targets independent bridge routes from each original island to the main
piece, not just a local attachment count. It also reinforces shared bottlenecks: several
well-connected islands must not all depend on one bridge to the main piece. Bridges may
land on supported islands; intermediate islands can need more attachments than the target.
Closest prefers short links; Spread prefers attachment positions distributed around islands.
Both enforce the minimum angle between rays from each island's area centre to its attachment
positions, without silently relaxing it. This is not the angle between bridge strips:
parallel bridges at different heights can qualify. Width/contact, length, angle or
pocket-clearance constraints can prevent the target being met. Solid and per-tile reports
include verified local attachment counts (`placed`), independent routes to the main piece
(`independent_routes`), and warnings for any route shortfall after clipping.

Aligned is the default spacing strategy. Explicit Closest and Spread settings are
preserved; projects without a spacing setting use Aligned. It greedily selects straight alignments that connect the
most unsupported islands, then reinforce deficient independent routes, preferring
shorter total gaps and better landings on ties. Only gaps between existing pieces receive
material. Selection is deterministic and sampled in 5-degree increments, not a guarantee
of the mathematical minimum number of lines. `bridge_max_length` limits each gap, not
the total alignment length, relative to a gap on a least-cost path toward the main piece.
For links between islands, the limit of either endpoint can permit the gap; a nearby
neighbour's shorter route does not prevent an island from reaching the main piece.
An island that no alignment can still reach once the others are
placed gets the best straight bridge that meets the same rules, off any shared axis.

**Almost greedy** is an experimental alternative (`--bridge-spacing "almost greedy"`).
It bounds the initial search to 18 directions and sampled offsets, then refines using
36 directions around every island still missing a requested route. Cleanup scores complete
tile-length lines through nearby established bridges, checks farther bridges when necessary,
then tries constrained off-axis connections. Junctions preserve shared bottlenecks when counting
independent routes. This heuristic can miss feasible connections; remaining islands,
weak contacts and unmet route targets are reported. Existing spacing defaults are unchanged.
Contact retries skip identical effective widths. The console and CLI report each tile,
the active phase, and advancing progress through planning, meshing and verification.

**Local graph** (`--bridge-spacing "local graph"`) searches nearby pieces with a grid wavefront,
then selects short valid connections between their components. It uses attachment-position angles
like Closest and Spread, and `bridge_max_length` as a limit relative to the shortest link. It
checks candidate landings against the vector piece outlines, searches further for disconnected
islands (including connections to established bridges), and adds routes across shared bottlenecks.
Set `local_graph_passes` from 1 to 4 to search again for
loose islands using the existing bridge network; the default is 1. Later passes search
further around existing bridges while keeping the original constraints. They stop early
when all grid-visible islands are supported, and can take longer without finding more bridges.
For a saved project use `--set bridges.local_graph_passes=2`; for an image use
`--local-graph-passes 2`.
The search is approximate and can miss feasible bridges; final connectivity, contact and route warnings
still apply. It does not try to place bridges on common alignment lines.

**Tile spans** (`--bridge-spacing "tile spans"`) samples straight lines across the whole
tile, choosing lines that connect the most islands and preferring fewer potential grazes and
wider separation on ties.
It adds continuous strips, including across paint openings, rather than only bridging gaps.
Lines may intersect. It checks the minimum undirected line angle at each island and avoids
connector pockets, then searches for short corrective bridges while retaining the original
island directions. The longest-gap setting limits the corrective bridges, not full-tile strips. Contact width,
watertightness and remaining islands are checked after clipping. The sampled search can miss
islands and does not guarantee an optimal arrangement. With one requested route, it switches
to corrective bridges once a new strip would reach at most one more island. For intersecting strips, the report
conservatively verifies at most one independent route per island; higher targets produce
warnings even if additional routes may exist.

In Aligned and Almost greedy, the minimum angle is the smaller angle between different undirected line
axes touching the same original island: parallel and opposite directions are 0 degrees,
perpendicular is 90 degrees. Both sides of one selected alignment share one direction;
their separate connections can still provide two independent routes to the main piece.
Attachment clearance remains a separate constraint. Impossible route/angle targets
produce warnings without relaxing the angle. A solid is planned as a whole; parts are
planned separately per tile, never relying on support across a seam. If splitting after
bridging, add a Bridges node after the split to repair any severed connections.

A tile's sides are cut edges, not material: no bridge runs along a side or ends on one, and
reaching a side never counts as support. Pieces count as joined only through material at
least as wide as **Minimum bridge contact** (at least 0.2 mm, at most 0.8 × **Bridge width**),
so a hairline strip along a side leaves the pieces it touches as separate islands to bridge.
Specks narrower than 0.2 mm are deleted and counted as `dropped_specks`. An island whose only
way across runs along a side or through a connector pocket is reported, not bridged.

Bridge placement uses a grid for routing and clearance checks, but the Bridges node
exports straight-sided strips, including diagonal bridges, rather than pixel staircases.
Reinforced ends taper into the span; Steps still changes height in whole print layers,
without introducing a staircase into the plan-view edges. Closest and Spread retain
real bends needed to route around obstacles; Aligned rejects blocked straight spans.

### Experimental roll-up stencils

**Roll-up seams** is marked **Experimental** in the node picker, canvas and inspector.
Connect a flat Vector stencil (or raster Stencil), with **Bridges before Roll-up seams**
if there are islands. Start with a 3 mm plate, a generous blank margin, 20 mm hinge
pitch and 0.25 mm radial clearance. `axis=x` makes hinge lines parallel to Y;
`axis=y` makes them parallel to X. Slats are distributed evenly so the last one
is not a tiny remainder; automatic seam shifts prefer continuous solid material.

The default rolls with the paint face outside. The paint-contact face remains flat;
bead/socket barrels protrude on the **back**, and a stepped overlap shields the
paint-side clearance line. Only full-material runs of at least 4 mm carry barrels;
apertures stay open. This is not a paint-tightness guarantee: spray angle, paint
viscosity, filament, wear and printer tolerances all matter. Print a small sample
first, inspect the slicer's sideways hinge overhangs, free the joints carefully,
and test for paint leakage before printing a full stencil.
The raised horizontal beads can begin above the plate without support. Assess
removable supports beneath their undersides in the slicer, keeping support out
of the moving clearance channels. A support-free print is **not** guaranteed.

The node outputs print-in-place assembly STLs, not one loose STL per slat.
**Largest printed assembly along roll** (200 mm by default) groups slats using
their actual geometry bounds, including the barrels. Internal seams stay captive
print-in-place hinges; seams between printed groups become slide-in hinges.
Use the **Parts** output to download these printable groups. The Solid output
shows the complete assembled scroll. For a plate too wide across the roll axis,
split into rows first; the length limit only applies along the roll direction.

**Stiffeners** is a separate downloadable Parts output: two slide-on
rails grip raised runners on blank border strips, without projecting below the
paint-contact face. Slide them on for painting and remove them before rolling.
Rails are split alongside the printable groups. With multiple groups, the output
also includes a coupler model: print **two copies per group junction**, then slide
one over each pair of rail ends to lock that boundary flat. Remove the couplers
and rails before rolling. Slide-in hinges have no integral axial end locks;
secure axial movement with removable tape/clamps. Check the assembly's dimension
across the roll axis and its height against your printer too.
With insufficient blank border, turn off stiffeners or enlarge the margin.
Paint-face-in currently requires stiffeners off and slicer reorientation.

The report includes seam material coverage, hinge height, fold limit and an
estimated roll diameter. A requested core smaller than the geometric fold limit
is increased with a warning. The diameter is not a collision-checked rolled-state
simulation, especially with raised runners. Geometry-changing nodes are blocked
after hinging so they cannot weld or erase the working clearances. Pads or geometry
above the described plate height are rejected. Hinge attachment bands must be
solid through the plate thickness; a cut that leaves a loose slat also fails.

Both **Split volume** and **Tile plan** also offer an experimental
`hinge (slide-in)` connector mode, with a separate hinge axis and radial clearance.
The hinge-axis seams get assemblable joints; perpendicular seams retain hex rods.
Use zero seam gap and zero bevel for hinged seams. The parts must slide together
along the hinge axis; leave assembly access and secure axial movement with an
external clamp or tape. Unlike the print-in-place joints, slide-in joints have no
integral captive end caps.
These are standalone connector modes: do not feed already-hinged output into
Roll-up seams. For print-in-place seams inside printable groups and slide-in
hinges between them, use Roll-up seams' assembly-length limit. If splitting
across the roll axis first, keep the existing non-hinge connectors there.

With a binary built with the `studio` feature, `stencil studio [--port N] [--no-open]` serves the studio locally and
opens it in your browser; everything still runs in the browser tab. Stop it with Ctrl+C.
The **Crop & rotate** node (Trace lane, image in, image out) crops each side by a percentage, flips, turns by 90° steps and rotates freely by up to ±45° (the canvas grows to fit and the corners are white, i.e. no paint). Place it right after the Image node.
The **Text** node (Trace lane, no input, mask out) renders typed text (multi-line, sans or serif bold, size, line spacing, padding) as a mask that can go straight into a Stencil node. Two DejaVu Bold fonts are built in, and in a Chromium-based browser (Chrome, Edge, Brave) **Use system fonts…** lists the fonts installed on your computer after the browser's one-time permission. A project that uses a system font needs the same font installed to open elsewhere, and the command line looks them up by name in the system's font folders (see `--font`, `--font-dir` and `--list-fonts` below); the letters' inner islands (O, A, B…) are bridged like any other.
Editing: select nodes and press Ctrl+C / Ctrl+V to copy and paste them (links between copied nodes are kept), Ctrl+D or the ⧉ button on a node to duplicate. The clipboard is internal to the tab. Every parameter has a number box beside its slider, a ↺ button when it differs from the default, and the panel has a "Reset changed settings" button. Dropping a picture on an empty studio builds the Vector template. New stencil nodes start at 200 mm wide, 5 mm thick, mesh detail 5, raised bridges on and easy Z bridging. The Image node defaults to full resolution; its working resolution slider sets 1–100% of the original dimensions. Existing projects keep their pixel resolution until the slider is changed. Selecting an Image node shows its properties (file name, format and size, colour model, dpi and print size where the file stores them, SVG size, viewBox and title, the working resolution and size, brightness, the automatic threshold and how many colours it has). The view fits the graph after a load, a drop or a template. The **Templates** menu rebuilds the graph (Simple, Colour tones, Vector) around the current picture. If the app ever fails to draw, a recovery page offers Reload, Download autosave, or Discard autosave.
The 3D viewers (Stencil and Post-process outputs) show the model size (width × depth × height in mm) in the corner, and per-file sizes in the file list; for tiled output the corner shows the assembled plate. The Trace node's output has an **Export SVG** button (workbench footer and inspector) that saves the vector outlines.

Build and run the studio as described in [INSTALL.md](INSTALL.md). Drop an image onto the canvas, or choose one of
the starter templates. The graph is evaluated in a Web Worker; node outputs can be inspected in the side panel. Nodes marked "(old)" are hidden from the menus and palette (graphs that already contain them still open and run), and templates never use them; a dropped image onto a graph that has one Image node swaps that picture. Every node has a Show help button: it reveals the explanation under each setting and unfolds the node description, which is cut at four lines. Conventions: the unit of a number shows beside its box, not in the label; a clearance says whether it is *radial* (per side, for threads) or *diametral* (added to the diameter, for plain holes); error messages read "what is wrong: what to do". Show help stays on or off as you move between nodes, and Escape steps back one level at a time (menu, preview, selection). Each node's panel opens with its findings (errors and warnings with a suggested fix, notes folded away), then a presets row (pick one, *Save as…* with an inline name, a ⋯ menu for delete, export and import), then the settings, with Delete node at the foot; deleting, deleting a preset and starting a new project can be undone from the toast. Downloads are named after the project (`<project>.stl`, `<project>-parts.zip`). Naming: nodes that bring in or build the main product are nouns (Image, Text, Stencil, Tile plan); nodes that change something are verbs (Threshold, Reshape paint, Border slabs, Add pads & mounting holes). What a value of 0 or 256 means is in the setting's help text, not its label. Bolt and nut fit settings (nut clearance, tip taper, tip length) are shared by every node that makes bolts, so parts from different nodes always mate. Drag the bar between the canvas and the side panel (or focus it and use the arrow keys; double-click resets) to change the panel width, which is remembered; under 1000 px wide the panel becomes a drawer that opens when a node is selected and the console starts closed. The studio is dark only. While a run is going the status line shows the step and the node being worked on; when a node fails it shows what went wrong and a *Go to* button that selects and centres the node that failed first. Bolt settings carry a *shared* tag, and Ctrl+K still finds a renamed node by its old name.
New nodes are placed in the first free spot, left to right by stage (Trace, Stencil, Post-process).

Every connection point has a colour and a shape for what it carries, and the links take the colour of their source:
round blue is an image, round orange a paint mask, a green square is outlines (vector shapes), a pink diamond a tile plan,
a yellow hexagon one 3D solid and a vermillion (deep orange-red) octagon a set of parts (tiles, slabs, hardware). Bridges
takes either (its input is half yellow, half vermillion). The colours follow the Okabe–Ito colour-blind-safe palette, and
each kind also has its own shape, so sockets can be told apart without colour. While you drag a link, the ports it can join light up and the rest fade. Hover a port for
what it carries. Where two inputs are alternatives (a Stencil takes a paint mask *or* a tile plan) the second reads "or ...".
A link that replaces the one already in an input shows a toast with Undo. The stages are shown as prepare (Trace),
build (Stencil) and finish (Post-process).

**Collage and Place** (prepare lane) put several pictures, paint masks and outlines on one canvas. Connect as many as
you like to a *Collage*: it always shows one empty input after the last connected one. Every layer sits at the top-left
corner at its own size until a *Place* node, wired between the source and the Collage, moves it (px right and down) or
scales it (% of its size, or a width in px). Place nodes chain: moves add up and scales multiply. The Collage can also
*arrange* the layers in a row or column with a gap, and Place then nudges a layer from its slot. The canvas fits the layers
(plus a margin) or has a fixed size, and where layers overlap the darker pixel wins, or the later layer covers. Its
*picture* output always exists (masks and outlines are drawn dark on white), *paint* needs layers that are all masks or
outlines, and *outlines* needs all layers to be outlines that do not overlap (overlapping outlines would cancel under the
even-odd fill). A picture is never turned into paint by the Collage: put a Threshold after it. The *Collage* template
builds the whole chain.

**Repeat** tiles one picture, paint mask or outlines into a grid of copies (columns, rows, gaps, an optional brick shift) with the same picture, paint and outlines outputs as Collage; at most 1000 copies. Place scales width and height separately. Opening a Collage shows a Layers panel on the right with each layer's position, size and scale, and buttons to open its Place node or its source. Drag a layer in the preview, or type its x and y, to move it; the moves are kept on the Collage as offsets from its arranged position, and Reset moves clears them.

The graph is arranged into three stages:

1. **Trace:** Image, Threshold, Reduce colours, Remove colour specks, Split colours, Apply tone patterns, Reshape paint, Smooth mask (blur + supersample for curved edges), Trace, **Round corners**, **Remove specks**, and Rasterise shapes.
   Round corners and Remove specks take traced shapes and give shapes, so they sit between Trace and Vector stencil.
   *Round corners* replaces corners sharper than the chosen angle with a tangent arc of the chosen radius (px); it rounds paint tips
   (losing material) and, optionally, empty spikes (gaining it), and its `rounded` output previews the cut-off tips.
   *Remove specks* deletes paint specks and/or fills holes smaller than an area (px²), together with anything nested inside,
   and can keep only the N largest shapes; its `removed` output shows what was dropped. Filling a hole removes a stencil island
   at the source, so fewer bridges are needed.
2. **Stencil:** Stencil accepts a raster mask; Vector stencil accepts traced outlines and builds polygon geometry
   directly. Both support bridge width, bridges per island (1–5) and island handling. Raised bridges use stepped Z geometry to retain the
   original artwork on the first layer (Vector stencil builds them from vectors, so curves stay smooth; mesh detail goes up to 20).
   **Minimum surface contact** (mm, default 0 = off; CLI `--min-contact`): a strip of material narrower than this that
   joins two different parts of the stencil (a thin "rope" the printer could not lay down on the build plate) is
   widened to the value, over the full height. Dead-end tips are left alone, and the widening grows into the paint
   side only, so the paint area shrinks slightly there.
   **Minimum first-layer width** (mm, default 0 = off; CLI `--min-first-layer-width`): detects narrow material at the
   build plate and flares it outward toward the requested width on the first layer. **Taper height** (mm, default 1;
   CLI `--first-layer-taper`) controls how far up the flare returns to the original outline, rounded up to whole
   layers. The height must be above 0 and no greater than the stencil thickness when the flare is enabled. This
   changes only the bottom footprint, not the stencil body; bridges are still selected using the original outline.
   The flare can consume some adjacent paint opening, but its added material is confined to the detected narrow
   features rather than expanding every edge.
   **Simplify mesh** (formerly *Complexity reducer*; solid in, solid out) goes right after a stencil node, before post-processing. It re-slices the
   STL into layers (layer 1 is on the plate; the layer height and the layer count come from the input stencil, and the
   interval `layer_from`–`layer_to` defaults to the real maximum, stored as `0`), then smooths and simplifies the outlines
   and rebuilds a watertight mesh. Outline chains shared between layers are simplified once, so layers stay consistent.
   `tolerance_mm` is the allowed outline deviation and `smoothing` (0–1) rounds the outline before it is simplified;
   smoothing helps little on already very dense outlines. With `keep_material` the outline may grow by up to the tolerance
   but loses at most a quarter of it ("never thinner"). `max_overhang_deg` (90 = no limit) keeps each layer's growth over the
   one below within that angle. Layers outside the interval are unchanged, so a partial interval saves few vertices.
   If the rebuild is not watertight the tolerance is halved (twice) before giving up. If nothing works, or nothing is saved,
   the input passes through unchanged and the stats show `skipped` with the reason. `max_deviation_mm` is an upper bound.
   The tolerance must be well above the outline point spacing to remove anything. Only vertical-walled plates are supported.
   **Decimation** (on by default, `decimate_mm` = largest surface shift, default 0.02 mm) then collapses vertices on flat faces
   and straight edges by quadric error, inside the layer interval. Creases survive, topology never changes and the mesh stays
   watertight; if a collapse set would break that the step is skipped. On a 307k-triangle plate it gave 225k at 0.02 mm and 142k
   at 0.1 mm. Old projects with the *Complexity reducer* are opened as Simplify mesh.
3. **Post-process:** Tiles & mounting (old) splits plates (the `depth` slider sets how far each connector sinks into each tile, 4–20 mm, default 10; the rod is `2 × depth − 1` mm long and tiles must be at least `depth / 0.4` mm wide), adds optional hardware features, and exports parts as a ZIP.
   Pieces that a seam cuts off from the rest of their tile are counted as `loose_pieces` in the tiling info and
   flagged; put a Bridges node after Split volume to join them.
   **Bridges: Minimum bridge contact** (mm, default 0.4 for new nodes; CLI
   `--set bridges.bridge_min_contact_mm=0.4`) prefers substantial landing sites and flares bridge ends locally,
   keeping the middle of long spans at **Bridge width**. It may reduce nearby paint openings. The algorithm
   retries larger ends when necessary and samples contiguous contact spans through the bridge height after
   clipping to the tile, including bevelled seams. Shortfalls appear as warnings with tile names and measured
   minimum spans; connectivity alone does not mean a strong joint. This geometric target is not a print-strength
   guarantee. Connector pockets stay clear. Existing projects open with contact 0 to preserve their geometry;
   raise the value on the Bridges node that creates the bridges to enable reinforcement. Already connected
   bridges supplied by an upstream node are not repaired. The existing Stencil **Minimum surface contact**
   setting applies before bridges are created and is independent of this setting.
   The Hardware node can produce fasteners and connector fit-test parts.

Use the Vector template for the traced-outline workflow. Use the Colour template for multi-colour/tone-pattern
workflows. Double-click a node to open its workbench. Save and reopen the graph and its embedded images with the
project controls.

The Colour regions template uses the vector colour workflow described below. Existing raster graphs can still place
**Remove colour specks** between Reduce colours and Apply tone patterns. It merges
four-connected regions smaller than the selected working-pixel area into the neighbour with the longest shared
boundary. Increase the area carefully: small intentional details can disappear. Set it to 1 to keep every region.
Reduce colours also offers optional edge-preserving smoothing: its radius controls spatial smoothing, and its colour
tolerance controls how readily smoothing crosses colour boundaries. Edge-preserving smoothing is off by default for
existing projects.

### Vector colour regions and lattices

The **Colour regions** template opens a preview-first workspace:

**Image → Build colour regions → Apply vector tone patterns → Vector stencil → Bridges**

Use the workspace navigation to edit colours, patterns or the model; the node graph remains available for advanced
connections. Existing projects keep their original raster tone nodes and settings; they are not silently converted.

- **Build colour regions** (`colour_regions`) reduces the palette and builds one shared vector partition. **Flatten
  regions** uses edge-aware smoothing and spatial cleanup; **Preserve shading** keeps quantized gradient bands.
  **Flatten shading**, **Boundary colour tolerance**, **Merge similar colours** (Lab distance), and **Minimum region
  area** control simplification. Small regions merge into neighbours rather than leaving unassigned pixels.
  Minimum area is in mm² at the artwork's physical scale. Boundaries preserve source pixel edges, simplifying
  straight runs rather than smoothing each colour independently and introducing gaps.
- To make a gradient one colour, select its palette colours (or Shift-click regions in the artwork), choose a
  **Merge target**, and use **Merge selected into target**. Merges are saved by hex colour ID. If changes to
  simplification remove an ID used by a merge, an explicit error asks you to **Reset merges**.
- **Artwork width** is the shared physical scale. A connected Vector stencil adds its margin without rescaling the
  artwork: 184 mm of artwork with an 8 mm margin makes a 200 mm plate. Changing thickness or margin therefore does
  not change lattice cell size. Tile plans and cut sheets also respect this scale. Placing outlines on a Collage
  creates a new, unscaled pixel canvas; set its eventual physical size deliberately.
- **Apply vector tone patterns** (`vector_tone_patterns`) generates native vector members, repeats them, unions
  junctions, and clips them to colour boundaries. Its **Shapes** output goes directly to Vector stencil: do not
  add Trace. Select a colour in the artwork or palette and choose **Open to paint**, **Keep material**, or a
  **Pattern**. Automatic treatment opens the darkest colour, keeps the lightest, and patterns intermediate colours.
  The **Lattice patterns** side panel lets you select a colour and assign it a pictured pattern; use **Show/Hide
  lattices** to toggle it. Pictures are illustrative raster examples, not previews of the current physical settings
  or polarity. The artwork preview shows the actual vector result.
- Cell size, member width and pattern origin are millimetres. Rotation is in degrees; origin is expressed along
  the unrotated pattern axes. Choose **Member width** for direct physical control, or **Paint coverage** to solve
  member width against the repeating cell. The panel reports actual coverage after clipping; small regions need
  not match the repeating-cell target. Impossible coverage targets produce an error instead of changing the
  requested lattice silently.
- **Lattice members are** selects paint openings or retained material. The template starts with retained members
  so a honeycomb forms a supporting lattice rather than thousands of isolated cell interiors. **Exact clip** preserves the region boundary
  but may leave loose material. **Boundary rim** reserves a strip of material around the region, intentionally
  changing the artwork. Inspect the final model and use Bridges where necessary; planar patterns alone do not
  guarantee that all retained pieces connect to the frame.
- **Lattice pattern** (`lattice_pattern`) supplies a reusable vector style through the optional Pattern input.
  Colour overrides take precedence. It stores a pattern definition, not an already tiled sheet.

The Regions and Pattern views support colour selection, highlighting, zoom and pan. Wheel zoom stays anchored to
the cursor; the zoom buttons keep the viewport centre fixed. **Fit artwork** resets zoom and pan. Alt-drag in the Pattern view
moves the selected colours' pattern origins. Patterns remain vector
geometry through clipping and are approximated only to a physical tolerance for polygon operations and meshing;
their detail does not depend on source image resolution. SVG and DXF outlines retain the artwork's physical scale.
Manufacturing checks still belong to the final mesh: watertightness is not the same as stencil connectivity, and
self-intersection or mechanical performance is not certified by the pattern preview.

Most lattice families, including re-entrant, chiral and curved designs, have native vector construction. Six
bitmap-decorated hierarchical designs remain raster-only: hexagonal, kagome and triangular substructures within a
hierarchical hexagon; re-entrant and hexachiral substructures within a hierarchical hexagon; and triangular
substructures within hierarchical kagome. They are not offered as vector choices and are never silently traced.
These are artistic stencil interpretations, not mechanically validated engineering lattices. Excessive cell or
vertex counts are refused with advice to increase cell size rather than freezing the browser.

### Legacy raster tone-pattern lattices

Apply tone patterns lists reduced colours from darkest to lightest. By default the darkest colour is solid, the
lightest empty, and intermediate colours get different lattices. Global Invert reverses the pattern assignments,
making the lightest solid and darkest empty, but the displayed colour order stays dark to light. Intermediate
colours use brightness-based paint coverage, from 10% at black to 90% at white; Invert also reverses that mapping.
Pattern lines are paint openings in the stencil. The patterns can leave isolated stencil material, so check the
Bridges output.

Double-click the node to see the lattice gallery on the right. Choose whether to apply a picture as the default or
to one numbered colour, then click it. Each colour can override the pattern, spacing, coverage and angle in the
controls. Each colour's **Invert pattern** checkbox swaps its paint and non-paint pixels, including for solid and
empty. A zero per-colour spacing or coverage uses the automatic setting; an angle of -1 uses the default angle.
The mask preview's **Input picture** slider blends the connected input picture over the mask, from 0% (mask only)
to 100% (picture only). Select a numbered colour and enable **Show selected colour only** to show its pattern
against the other colours in grey. These preview controls do not change the exported mask.
Lines, dots, crosshatch, checker, solid and empty are also available in the gallery and controls. Checker
always uses 50% coverage; solid and empty use 100% and 0%. Pattern detail is limited by the working image
resolution. These are visual stencil interpretations of lattice families, not mechanically validated structures.
Older projects are migrated to the unified pattern controls. Their explicit intermediate tone settings move to
the corresponding numbered colours; automatically selected intermediate patterns can change to lattices. A
previously selected default pattern now applies to all colours, including the extremes.

The generated examples below show two cells at 25% paint coverage, except checker (50%), solid (100%) and empty (0%).
Read the names left to right, row by row.
They are generated by `cargo run -p stencil-core --example lattice_gallery -- web/public/lattices.png`.

![Gallery of generated lattice patterns](web/public/lattices.png)

| 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|
| hexagon | square | rhombus | enhanced rhombus I | enhanced rhombus II | triangle | kagome |
| octagon | dodecagon | circle | petal nested circle | petal-shaped | C-shaped circle | six-arc |
| quadri-arc | re-entrant hexagon | double arrowhead | star-shaped | star-triangular | star-arrowhead | re-entrant star-shaped |
| missing rib | trichiral | tetrachiral | hexachiral | anti-trichiral | anti-tetrachiral | re-entrant anti-trichiral |
| bio-inspired re-entrant | hexachiral II | cross-shaped I | cross-shaped II | rotating triangle | rotating quadrangle | sheet with oval openings |
| hierarchical self-similar hexagon | hierarchical hexagon with hexagonal substructures | hierarchical hexagon with kagome substructures | hierarchical hexagon with triangular substructures | hierarchical triangle | hierarchical square | hierarchical spiderweb |
| pomelo peel inspired | horseshoe-shaped | hierarchical chiral | hierarchical hexagon with re-entrant substructures | hierarchical hexagon with hexachiral substructures | hierarchical vertex-based hexagon | hierarchical kagome with triangular substructures |
| curved hexagon | curved re-entrant hexagon | curved rhombus | curved rectangle | lines | dots | crosshatch |
| checker | solid | empty | | | | |

### Import an existing 3D model

Choose **+ build → 3D import**, then **Open…** in its inspector or workbench, or drop an `.stl` or `.obj`
on the canvas. Binary and ASCII STL are supported; OBJ must be triangulated (positive or negative face
indices, with optional texture/normal indices). Only geometry is imported, not materials.

The node outputs a regular **solid**, ready for **Split volume**, **Bridges**, **Simplify mesh** and STL
download. Coordinates are interpreted as millimetres; **Scale** converts other units (for example 25.4
for inches). Orientation is preserved, and the minimum X, Y and Z are moved to zero so the model sits
on the build plate. **Layer height** supplies the downstream printing metadata without reslicing the model.
If the model already has a solid border, set **Existing border width** in scaled millimetres to place
mounting pads or registration holes there. This describes existing material; it does not add a frame.
The maximum source file size is 100 MB. Parseable meshes with defects can be loaded for inspection,
but their **solid output is blocked** until the topology and volume checks pass. To try post-processing
an unrepaired model, explicitly enable **Allow damaged mesh (unsafe)** on the 3D import node. This does
not repair it: operations may fail or produce invalid output, so inspect and repair exports before
printing. Replacing the model turns the option off. Malformed files or non-finite coordinates are
still rejected, with the reason logged in the console.

**Repair tools** appear above the parameters, so statistics do not push actions down the panel.
In the workbench, controls stay on the left and a collapsible **Object information** panel on the right
shows validation, defect counts and mesh dimensions. **File and topology details** expands the remaining
statistics. On narrower screens, **Controls / Information** switches the side panel without closing the
preview; on phones the panel sits above the preview. The graph inspector keeps a single panel with
collapsible **Object information** below the parameters. On phones the viewer toolbar scrolls sideways
to leave room for the model. Expand **Defect markers · source coordinates** for the marker legend.

**Mesh properties** shows the current vertex/triangle counts, dimensions, signed volume, components,
degenerate/duplicate faces, open/non-manifold edges and winding conflicts, updating after repairs.
The source preview highlights bad edges in red and bad faces with amber points
(up to 2,000 markers of each kind; statistics always cover the entire mesh). The preview uses source
coordinates before Scale and zero-origin placement. These checks do not detect self-intersections.

Repairs are separate, explicit buttons:

- **Remove degenerate and duplicate faces:** removes zero-area faces, redundant duplicates and opposing
  coincident pairs without moving vertices. Identical vertex coordinates are already indexed together.
- **Stitch collinear boundary edges:** splits exactly overlapping boundary edges at existing vertices
  without moving the surface. Remove degenerate and duplicate faces first; this can fix T-junctions
  left by removing zero-area faces.
- **Fix winding:** orients neighboring faces consistently and reverses the whole mesh if its signed volume
  is negative. Non-manifold or non-orientable surfaces require other repairs first.
- **Weld nearby vertices:** merges vertices within the chosen tolerance; this can change dimensions and
  create degenerate faces, so inspect and clean afterwards.
- **Fill planar holes:** triangulates simple, unbranched boundary loops of up to 2,048 vertices. It refuses
  non-planar loops outside the tolerance and may close intentional openings. Fix winding first.

Welding and filling change geometry; tolerances are in **source millimetres**, before Scale. Each repair
recalculates the statistics, logs its outcome and creates an undoable working copy. Original disk files
are never modified. Save projects to preserve the current working mesh, including unfinished repairs.

Existing tools retain their geometry requirements: Bridges needs coplanar horizontal faces at the
model's top, and Simplify mesh's outline simplification needs vertical walls (otherwise it may leave
the mesh unchanged). Split volume can cut general closed meshes, but connector holes still need enough
solid material. Imported source models are embedded in saved projects, restored after reload or worker
restart, and can be reopened by the CLI with `--project`. **Open…** replaces the source in one undoable
edit; the source **Download** saves the current working source (the original until a repair is applied).

### Action console

The console records action requests and their outcomes, not just engine runs: file/project operations,
repairs, graph edits and connections, undo/redo, controls and downloads. Failures open the console
automatically and remain in its log even when a later run clears the toolbar status. Repeated edits
are summarized when they settle. Workbench consoles show the current node's engine messages and global
action results (such as saving and undo). Download messages mean the file was handed to the browser, which
does not report whether it was ultimately saved. Export the log to retain it beyond the session;
the most recent 500 lines are kept. The console follows the newest messages automatically,
including when the buffer is full. Expand it with **Show console** to toggle **Info**,
**Warnings** and **Errors** independently; Export includes only the messages currently shown.
Panning and zooming the canvas or previews do not add messages.

The **+ trace / + stencil / + post** menus add nodes by stage; long menus flow into several columns and scroll
inside themselves when they reach the bottom of the page. **+ All** lists every node, most used first; the badge
(and the tooltip) shows how many times you added that node in this browser. Select an Image node and its side panel has **Open…** (replaces the loaded picture) and **Download** (saves the original picture). The **Perf** button toggles an
overlay with the engine worker count, state and mode (multi-threaded, or single-threaded and why), the share of the last 10 s the engine was computing, how late the page's
timer fires (UI lag) and the CPU core count. Browsers do not expose real CPU use, so those figures are what the page
can measure, and the engine runs in a single worker.

Edits (parameters, nodes, links and swapping an Image node's picture) can be undone with **Undo**/**Redo** in the toolbar or Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y). Edits made within
half a second, such as a slider drag, count as one step; the last 100 steps are kept for the session.

Each settled edit starts one run, which evaluates the graph node by node; results appear as nodes finish and older
results stay visible (marked stale) until replaced. A new edit stops the run in progress at the next node boundary. If a
node has been computing for more than about 300 ms, the worker is restarted instead, which stops it at once (upstream nodes are
then recomputed). Long nodes (Stencil, Vector stencil, Smooth mask, Tiles & mounting) report their phases: the console shows
`↳ phase` lines with the time each took, the node's bar shows the current phase, and the top progress bar advances by the
fraction of the running node. The tile cutting phase is one step, because it runs on several threads. To run the browser tests: `cd web && npm run build && npx playwright install chromium-headless-shell && npm run e2e`.

## Island handling and output

Stencil nodes leave floating pieces (islands) as they are; the **Bridges** node joins them to the frame so the printed
part is connected. With raised bridges, the first layer keeps the unbridged artwork and upper layers grow bridges into
contact; this lets paint pass below. Z bridging can use a flat bridge at half height (Easy), a bridge that rises along
its span from the first layer (Steps), or a fixed-height rectangular bridge with a triangular cap (Chamfered, 2 mm by
default). Chamfered uses *Bridge height* for the rectangular base and adds a centered triangle half that height tall.
The cap starts at the full bridge-width perimeter and narrows away from the build plate, including when the model is
flipped. The complete profile is 1.5 times *Bridge height*.
The strategy is set on the Bridges node, which can be used more than once in a graph.
A stencil that still has islands is flagged "N islands remain" with an Add Bridges button. The one-shot command line
adds the Bridges node itself and fails if islands remain. Projects saved by older versions get a Bridges node
inserted after each stencil, carrying its old bridge settings.

## Colour sets, live preview and feedback

- **Multi-colour pack node** (post stage, or Templates → *Multi-colour pack*): takes up to six solids (one per colour) of the *same* plate size and drills matching registration holes (0–4, diagonal / L / corners) through every plate, so layers line up. With *pins* on it also outputs a pin STL sized to the holes. Holes must fit inside the margin, or the node reports why. Output: one STL per colour plus pins, exportable as a ZIP.

## Tiles, pads and screws (three post nodes)

Set the pad thread to **none** for a plate without pads (mounting holes still work).

Chain **Split volume → Add pads & mounting holes → Make screws, nuts & plates** (Templates → *Tiles, pads & screws*). *Split volume* and *Tiles & mounting (old)* are the older post-solid nodes and still work.

- **Split volume:** *Maximum X (width)* and *Maximum Y (depth)* limit tiles in model coordinates; Y is the depth across the printer bed, not height above it. In *3D object* mode, *Maximum Z (height)* optionally adds evenly spaced horizontal cuts; 0 leaves Z uncut. For example, `stencil --project object.stencil.json --set 'tiles.split_mode=3D object' --set tiles.max_z=80 -o parts/`. A rod can enter along any split axis; *Connector depth* is its insertion depth into each piece, not the tile's Y dimension. Local material and clearance are checked around each pocket, including at intersections. Spacing is a target, not a guarantee: warnings identify faces without connectors and loose pieces. Inspect the result, assembly and print orientation in a slicer. Z-split pieces are exported at local origins, with 3D assembly positions for the preview. Bridges on parts, pads and roll-up require flat plate tiles and cannot process Z-split objects; Remove fragments can process them. Transform the solid before splitting so assembly positions remain correct.

  *Stencil / plate* mode retains the original placement rules: the lowest pocket starts 0.8 mm above the build plate, with solid material down to the plate. *Add material* may reinforce an otherwise unjoinable seam. *Seam clearance* removes a total gap split evenly between neighbouring pieces; the default is 0.2 mm. Pockets retain their configured depth and rods extend across the gap. *Seam bevel angle* tilts the vertical faces in plate mode; 3D object mode requires straight faces. *Seam may move up to* shifts X/Y seams to cross more material while respecting the maximum; Z seams remain evenly spaced. All output tiles are checked watertight, and disconnected pieces are reported.
- **Remove fragments:** takes the parts of a Split volume node and, in every tile, finds the solids that are not connected to each other and keeps only the *Fragments to keep per tile* biggest ones by volume (default 1); the rest are removed. Tiles already within that number, connector rods and other files pass through unchanged, and every cleaned tile is checked watertight. The report lists the pieces and volume removed per tile, and the islands still left (pieces apart from each tile's biggest) with a pointer to Bridges; a Bridges report upstream is refreshed to match. With *Only remove floating fragments* on, a piece that touches the build plate (has a face on the tile's lowest plane) is kept however small, and only pieces floating above it are removed. Put it after Split volume and before Add pads & mounting holes.
- **Bridges:** takes a solid or parts. Every separate piece (island) is bridged to the biggest piece on the stencil's top layer, with the node's bridge width, bridges per island, spacing, raised bridges and Z bridging. Chamfered mode keeps the rectangular base level across its span; *Bridge height* (2 mm by default) sets that base's height. A centered triangular cap, half as tall as the base, starts at its full-width perimeter and narrows away from the build plate, including when the model is flipped, so the total profile height is 1.5 times *Bridge height*. A solid in gives the bridged solid plus the same plate as one part; parts in (for example from Split volume) bridge each tile and keep out of the connector pockets. Islands that cannot be bridged (no top face, or blocked by a pocket) are left and flagged in the report. It can be used more than once in a graph. Use it instead of Remove fragments when the pieces should stay. After a Split volume with a *Seam bevel angle*, each tile's bridges are cut to the leaning seam faces, so they end flush with the bevel and never poke into the neighbouring tile. Bridges placed *before* the split are cut by the seam like the rest of the artwork: a bridge that crosses a seam is severed, and the pieces it leaves are islands again, so put a Bridges node after Split volume as well (it is the one that makes every tile a single piece). Bridging only before, only after, or both all work.
- **Add pads & mounting holes:** takes the Tiles output. Pads go on the corners of the margin band and, on edges longer than *Add pads along edges longer than*, evenly between; through-holes follow every *Hole every* mm. On unflipped plates, each mounting hole has a centered, chamfered boss rising from the plate to support its base; its height follows *Pad & mounting height*, and its flared footprint stays within the margin and tile. Under every mounting hole (flipped or not) a solid column always fills down to the build plate, even where the artwork has an opening there. The through-hole remains open. Anything that would hit a seam or a connector slides along its edge until it is clear. *Joiner holes* adds a pair of holes either side of each seam that crosses the frame (widened automatically to clear the connectors) and the node then also writes `joiner_<screw>.stl` (two holes, centred on the two mounting holes either side of a seam; print one per seam crossing) and `extender_<screw>.stl` (four holes, a second row *Extender plate: distance between the two rows of holes* further out). They are as thick as the pads are high, with the mounting holes' clearance and thread. The margin must be at least the pad thread plus 4 mm.
- **Border slabs:** takes the Add pads & mounting holes output (needs a margin above zero and a mounting hole screw) and puts a border of blank slabs around the assembled plate: *Border width* wide, as thick as the plate, cut into slabs no longer than *Longest slab*, plus a corner slab at each corner. *Number of rings* (default 1) wraps further borders, each around the one inside it. Slabs are butt-jointed to the plate and to each other with joiner plates (`ring_joiner_<screw>.stl`, one per joint, turned for vertical seams; `ring_joiner_square_<screw>.stl` is a square plate with four holes for a stronger seam, two screws each side) screwed through holes that mirror the plate's own mounting holes (same screw as the Pads node). The plate's holes along its edge are used by the joints and no longer fix it to a wall; for further rings the matching holes are added to the ring inside (*Hole every* mm). Each slab is numbered by a pocket in its top face (*Number the slabs*, *Number size*, and *Pocket depth*, which is the plate's layer height when 0), numbering the inner ring first and corners first, clear of the screw holes. *Gap between parts* (0 by default, up to 1 mm) leaves a small space between the slabs and between the slabs and the plate, for printers whose parts come out slightly big: each slab gives up half of it on every side, the screw holes do not move. A slab seam never runs through a screw hole, and a hole that would fall between two slabs is an error. *Add a bolt and a nut* (on by default) also writes `ring_bolt_<screw>x<length>.stl` and `ring_nut_<screw>.stl`: a hex-head bolt with a real thread, as long as joiner + plate + nut by default (*Bolt length* overrides it), and a hex nut. Two of each are needed per joiner plate (the report gives the counts). The bolt is printed with no clearance; the plate holes get the Pads node's clearance and the nut gets *Nut thread clearance* (0.2 mm radial by default): raise it if the nut will not turn, lower it if it is sloppy. Print bolts head down and nuts flat. *Mounting holes along the outer edge* adds wall holes to the outermost ring. A slab left without a screw hole is an error.
- **Make screws, nuts & plates:** bolt, nut and the connector fit-test strip. The bolt tip narrows (*Bolt tip taper*, 1 mm of radius by default, 0 = plain end) over the last *Bolt tip taper length* thread pitches (1 by default, up to 4), so it finds the hole; the Border slabs bolt has the same two settings. Connect it after Add pads & mounting holes and it also prints a joiner and an extender plate sized for the mounting screw, to bridge the seams over the frame. The *Hand-sized plate* group always adds a plate you size by hand (untick *Make the hand-sized plates* to skip it), `joiner_plate_<screw>_<distance>mm.stl`: two holes (plain clearance holes, 0.4 mm diametral by default like the mounting holes, or real threads with *Threaded holes*) *Distance between hole centres* apart, with the chosen *Plate thickness* and *Padding* round the holes and rounded ends, plus a four-hole version (`joiner_plate_4holes_…`) whose second row is the *Extender plate: distance between the two rows of holes* further out.
- **Layout overlay:** open any of these nodes (double-click) and the 3D viewer draws seams (yellow), connector footprints (blue), pads (green), mounting holes (red) and joiner-plate lines (purple) on each tile, and they follow the tiles when you change the spacing. Untick *layout* to hide them.

### Tiling before bridging (Templates → *Tiles first*)

Chain **Tile plan → Stencil (or Vector stencil) → Pads → Screws**. The mask (or traced shapes) goes to both Tile plan and the stencil node; the layout's `tiles` output goes to the stencil's *tiles* input.

- **Tile plan:** fixes the plate width and margin and cuts it on an even grid no larger than *max width / height*. Along each seam it picks connector spots with the least paint under them and reserves a solid block there (end wall included), so connector holes never need extra material afterwards. The preview shows paint (dark), blocks (blue) and seams (red). Tiles narrower than the connector depth allows are refused.
- **No connectors, seam clearance:** *Connector shape* `none` (Tile plan, Split volume and its bevelled variant; CLI `--connector none`) reserves no blocks and drills no holes, so the tiles are only cut, and the SVG/DXF drawings have no BLOCKS layer. The connector settings that no longer apply are hidden; *Connector depth* stays because it still sets the smallest tile allowed. *Seam clearance* on the Tile plan takes material off the faces that meet (half from each tile); connector holes grow by the same amount so the rods still reach the full depth.
- **Tiles panel:** the workbench lists every tile with its size and SVG and DXF download buttons. With outlines plugged in the plan is built and drawn as vectors (the pocket search still samples coverage on a ~0.4 mm grid).
- **Editing the layout by hand:** open the Tile plan preview and drag a seam (dashed line with a dot) to move it, or a connector block to slide it along its seam. Blocks follow a seam as it moves. A drag that would break a rule (a tile under the minimum or over the *largest tile* size, a block off its seam or within 1.5 mm of another) turns red while you drag and snaps back on release, with the reason shown under the preview. Edits are stored as offsets from the automatic layout, so they follow when you change the plate width or tile size; one that stops fitting is ignored and flagged on the node. *Reset layout* (next to the zoom hint) clears them. Edits are saved with the project.
- **Stencil / Vector stencil with *tiles* connected:** runs once per tile, so every tile is cut from its own outline; put a **Bridges** node after it to make every tile island-free. The plate width and margin come from the layout (the stencil's own width and margin are ignored). A layout made from a mask works with Stencil, one made from shapes with Vector stencil. The *parts* output feeds Pads and Screws unchanged. Connector holes are drilled per tile and each tile is checked watertight. Tiles with loose pieces are reported, and a Bridges node after the stencil joins them.
- **Seam may move:** each inner seam may shift up to this many mm off the even grid, to wherever the pockets that then fit cover the least paint. Tiles never grow past the largest size, so a plate that divides exactly has no room to move. Pockets at the plate edge sit in the margin band, where they cost no artwork.
- **Cost preview:** blocks that cover paint are drawn orange in the layout preview, and the Tile plan node's badge and the workbench footer show the mm² of paint under blocks and its share of the artwork (a warning above 5%), so you can compare layouts before running the stencil.
- **Trade-offs:** blocks cost some artwork (the badge shows the mm² of paint under blocks), and neighbouring tiles bridge independently, so a bridge may differ across a seam. The Tiles badge also reports how many mm of seam have material on both sides at heights more than a layer apart (a bridge meeting a tile at full height), so you can compare layouts. A tile that needs it falls back to sideways bridges (shown in the badge). It is also faster than tiling afterwards (about 5–7 s versus 17–19 s on the sandbox projects). The older Tiles node remains for comparison.

- **Report panel** (toolbar → *Report*): the print-readiness verdict for the whole graph (`ready`, `check` or `blocked`), every finding with the node it came from (click one to select the node), and the time each node took (or *cached*). The same checks run in the CLI with `--report`; they live in `web/src/badges.ts` and `crates/stencil-core/src/report.rs` and must be changed together.
- **Problem highlight and counts**: a node with an error finding gets a red outline, one with only warnings an amber one, and the *Report* button shows the totals (`✖` errors, `▲` warnings). A node whose result is being recomputed has a dashed outline.
- **History** (toolbar): lists every edit in order ("Add Reshape paint", "Edit Stencil: bridge_mm", "Connect nodes", ...); pick one to jump straight to that state. Undo and redo still work as before.
- **Presets** (Inspector, under the parameters): *Save as…* stores the node's parameters under a name in this browser; choosing a preset applies every parameter it holds. Tile plan also has a built-in *Mounting challenge* preset (100 mm wide, 10 mm margin, 50 mm tiles). *Export* writes all your presets to `stencil-presets.json` and *Import* adds those from such a file (a name you already have is kept), so presets can be shared or backed up.
- **Toolbar:** Open image, Templates and Project have visible labels; the other top buttons use icons with names and shortcuts on hover. Report and Console show a small badge when there are errors or warnings. The console starts as a compact row on every screen size; expand it with Show console or the toolbar button. New error messages open it automatically, and it can be collapsed again without clearing the log. The first console line of every session names the running build (version, build number, commit, build time, engine version and thread count); `stencil --version` and the studio launcher report the version too.
- **Canvas and panels:** loading an image, project or template centres the graph at a readable zoom (at least 80%). Wide graphs may extend beyond the canvas: pan, use the minimap, or press Fit view to see the whole graph. Parameter edits preserve your zoom. Inspector and preview settings scroll independently of their bottom-anchored Delete node controls.
- **Island findings:** when every branch of a solid output goes directly to a successfully computed Bridges node with no islands left, its upstream island finding becomes an informational "bridged downstream" note. Missing, stale, failed or unresolved results, or another unbridged branch, keep the error visible. This applies to node cards, panels, Report and exported findings.
- **Status footer:** the one-line state of the engine (ready, working with step and time left, errors with a *Go to* button) and the run progress bar are in a footer below the console, so the toolbar never shifts while the text changes.
- **Insert on a connection:** drag a node that has no connections yet over a connection. If the node has an input that accepts what the connection carries and an output the connection's target accepts (the first of each that fits), the connection is highlighted; release to place the node in the middle. Otherwise nothing happens. Undo restores the original connection.
- **Rerun** (`Ctrl+Enter`): runs the whole graph again; unchanged nodes come from the cache.
- **Stop** (`Ctrl+.`, or *Stop all processing* in the command palette): while the graph is computing, Rerun turns into a red Stop button. It cancels the run at once, even in the middle of a long node; nodes that had finished keep their results and the others are marked stale. The engine restarts, so the next Rerun recomputes instead of using the cache. Nodes that took longest last time run last, so a slow node holds up only what depends on it, not the quick branches beside it.
- **Live preview**: while a slider is dragged a coarse draft (lower resolution, easy bridging, low vector detail) runs; releasing the slider runs the full quality pass. The status line says "draft preview" until then.
- **Progress and ETA**: each running node shows its message, elapsed time and an estimated time left; the top status line is announced to screen readers.
- **Badges** on nodes flag problems (islands remaining, not watertight, bridges under 1 mm, empty/full masks, heavy meshes).
- **Tooltips and units**: hover or focus a slider for a short explanation; ↺ resets it.
- **Performance**: the vector stencil uses a spatial index for bridge selection and near-contact repair and stops repairing once the mesh is watertight (a 287-island project: 19 s → 2.8 s easy, ~73 s → 10 s steps). Noding only re-checks edges a repair created, and the watertight check runs once. The CLI runs contours in parallel; in the browser, if a threaded WASM package is available and shared memory is allowed, the engine uses half the cores and leaves at least one free, else it falls back to one worker.
- **Fix**: *Delete islands under (mm²)* in the vector stencil now really uses mm².

- **Command palette**: press `Ctrl+K` (or the ⌘ button) and type a node or template name to insert it quickly.
- **3D viewer controls**: `shading` switches between smooth and flat normals, and `detail` can force high/low detail (or auto, which shows low detail while orbiting and high detail when still).
- **Threaded WebAssembly**: when `web/public/pkg-mt/` is built and the page is cross-origin isolated, the engine uses a worker pool sized to half the CPU cores and never all cores; otherwise it falls back to one worker automatically.
- **Two engines for wide graphs**: when a graph fans out into branches that cost enough (priced with the previous run's timings), a second engine computes one group of branches beside the first. Each engine keeps its own cache, so the split only happens when the time saved clearly outweighs what the second engine has to re-derive; chains and small graphs always stay on one engine.

## Projects

A new project gets a random name like `swift_turing` (**New** picks another; it is the first item of the menu). The **Project ▾** menu has New, Save (Ctrl+S; in browsers that can write files it asks for the file once and then overwrites that same file on every save, and *Save as…* opens the file dialog on every click so you can choose another name or directory; elsewhere it downloads, and you can enable your browser's “ask where to save” download setting to choose a directory; the file is `<project name>.stencil.json`), Open… (Ctrl+O, or drop a `.stencil.json` on the canvas), **Export everything…** (one zip: the project file, every final model, `findings.txt` and a README) and New. Cancelling the file dialog leaves the previous save destination unchanged; picker or write errors are reported rather than downloading to a different location. A dot beside the name means changes since the last file save. Separately, a debounced, versioned browser recovery draft is saved locally; its status appears in the footer and pending changes are flushed when the page is closed or reloaded. This is not a substitute for saving a project file. If a draft is malformed or from an unsupported version, the studio reports the problem and preserves it until you explicitly discard it. An empty canvas shows a card with Open image and Open a project.
