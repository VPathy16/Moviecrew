# Movie editor

## One editor

The film is edited in one place: the timeline editor at `/edit?project=<id>`.
The studio's **Final edit** step and its "Next: Final edit" button open it, and
**Add to final edit** on a finished shot appends that video to the timeline.

Right-click a clip (or select it and press **Make more** in the toolbar) for
the AI tools that used to live in the studio's own cut view:

| Tool | What it makes | When it is ready |
| --- | --- | --- |
| Extend before / after | A new clip that ends on the clip's first frame, or starts on its last | Insert before / after the clip |
| Connect to the next clip | A bridge from this clip's last frame to the next clip's first | Insert between the two |
| Regenerate | The same shot again | Added as a take and switched to |
| Expand the canvas | New picture around the clip, to fill the film's shape | Added as a take and switched to |
| Upscale | A sharper, larger copy | Added as a take and switched to |

Each tool only starts a job. The result appears under **Made with AI** in the
Media panel; the film does not change until you press its button there, and
that change is one undoable step. "Not now" leaves the video in Media. Jobs in
flight are remembered in the browser, so a reload picks them up.

### Sound

Under the picture the timeline has three sound rows: **Music**, **Dialogue**
and **Effects**. In the Media panel, switch to **Sounds**, upload a file, put
the playhead where it should start and choose which row it goes in.

- Drag a sound to move it; drag either end to trim it.
- Music stays at its place in the film. Dialogue and effects follow the shot
  under them, so they move with it when the cut changes.
- Select a sound for its volume, mute, fade in and fade out. Music is added
  at −10 dB so it sits under speech. "End with the film" trims a sound that
  runs past the last shot and gives it a 1.5 s fade out.
- Sound plays with the picture in the editor and is mixed into the export.
  Anything past the last shot is not heard.

### AI edit layers

**Edit a range** changes part of a shot with AI and keeps the result as a
layer above it, so the shot itself never changes.

1. Mark the range: put the playhead on its first frame and press **I**, then
   on its last frame and press **O** (Esc clears the marks). Without marks
   the whole selected shot is used. A range stays inside one shot and is at
   most 15 seconds long.
2. Choose **Edit a range** in the toolbar, or **Relight** / **Edit with a
   prompt** in a clip's right-click menu. Relight offers looks (Golden hour,
   Moonlight, Neon night…) and up to three lights you can set yourself:
   colour, direction, height, strength and softness. Edit with a prompt takes
   one described change.
3. Pick the model. The dialog shows the price before anything is sent:
   FLUX Video Edit (about $0.03 a second) or Runway Aleph 2 (about $0.28 a
   second, $0.56 at least), both through OpenRouter and needing media storage.
   **Offline preview** is free and makes a stand-in on this computer (a tint
   for Relight, black and white for an edit) so you can try the flow.

To change only part of the picture, choose **Only an area** under *Where in
the frame* and drag a box on the range's first frame. The model is told the
area in words, and the result is blended over the original only inside it,
with a soft edge you can adjust, so nothing outside changes even if the model
strays. The area is fixed in the frame, so it suits shots where the camera
holds still. A layer's area can be changed later (**Change the area** in its
inspector) for free: the edit you already have is blended in again, without
asking the model.

While the edit is made, a striped placeholder sits over the range; keep
editing meanwhile. When it is ready it is added as a layer in an **AI** row
above the storyline, as one undoable step. Layers that overlap go in separate
rows; the top visible one is what the film shows.

- Select a layer to show or hide it, change its dissolve in and out (¼ s by
  default, so the seam with the original is soft), redo it with the same or
  new settings, or remove it.
- Drag either end of a layer to make it shorter. It can't grow past the
  frames that were made.
- A layer is tied to its shot: it moves with the shot when the cut changes,
  and deleting the shot deletes its layers. If the shot switches to another
  take, the layer is striped and its inspector suggests redoing it.
- Layers are silent; the shot's own sound keeps playing. The viewer and the
  export both composite the visible layers over the picture.

The sections below describe the server side of these tools and the older cut
view they came from.

The Final edit workspace previews the saved cut and supports trim in/out, split,
reorder, mute, removal and in-session undo. The + buttons insert library videos,
uploaded videos or new generations. Continue previous clip extracts its **trimmed**
last frame; selecting the next clip extracts its trimmed first frame. An image
chosen from the library or uploaded locally is copied into an owned starting-frame
version. The prompt stays editable in the existing generation workspace. A generated
candidate enters the cut only when the user chooses Add to edit.

Canvas settings persist with the cut: landscape, portrait or square; fit with black
bars or centre crop; export sizes 720p, 1080p and 4K. Export size is ordinary resizing,
not AI enhancement. The browser preview loads each clip sequentially and may briefly
buffer at a cut; export produces the continuous file.

## Optional AI processing

Set **FAL_KEY** using Settings → Generation, or the server environment. This is a
fal key, not an OpenRouter or Topaz desktop licence. Existing R2/S3 storage publishes
temporary provider inputs. Keys and signed input URLs stay on the server.

- AI expand: `fal-ai/luma-dream-machine/ray-2-flash/reframe`; selected ranges up to
  30 seconds / 100 MB. Target ratio follows the canvas. The default Keep original
  picture option composites the original source rectangle over the generated video.
  Review seams and surrounding motion. This is not pixel-exact restoration after
  scaling and encoding. Process individual shots, not a film containing cuts.
- Topaz: `topaz/upscale/video/precision`, Proteus, 2× or 4× dimensions; up to five
  minutes. Original frame rate is requested by omitting interpolation. H.264 output
  is requested for browser playback.

Both operations trim the source before submitting, restore source audio, verify the
returned duration and save separate project-owned video versions. They never replace
an edit automatically. Replace matching selection refuses if the trim has since
changed. Finished film exports can also be upscaled. Export at an appropriate canvas
resolution when incorporating an upscaled clip so it is not reduced again.

Submission is idempotent by request UUID. Unknown submission outcomes remain
uncertain, and known provider jobs resume polling without resubmitting. No hard-coded
price is shown; the UI explicitly says an estimate is unavailable. Paid processing
requires a configured key and an explicit Create new version action.

Contracts verified against provider documentation:
- https://fal.ai/models/topaz/upscale/video/precision/api
- https://fal.ai/models/fal-ai/luma-dream-machine/ray-2-flash/reframe/api
- https://fal.ai/docs/documentation/model-apis/inference/queue

Tests use controlled provider responses and real FFmpeg media. Live processing must
be verified with the owner's fal credentials before claiming production readiness.

## Extend before / after

Each selected timeline clip has Extend before (prequel) and Extend after (sequel).
The generation panel remains in the editor and displays the actual boundary image,
prompt, model, duration, ratio, resolution and audio controls. Only models advertising
the needed frame position are listed. Catalogue support is validated again on the
server; provider-specific restrictions may still reject a live request.

Prequels send the trimmed opening image as `last_frame`. Sequels send the final
visible frame inside the trimmed range as `first_frame`; frame timestamps are read
from the actual video rather than assuming 24 fps. Character appearance is carried
by this boundary; separate character-reference images are not attached in this mode.
No boundary preparation or cost estimate submits a generation. Users explicitly
Generate, preview the saved result and Insert before/after source clip. Insertion
refuses to guess when the source range changed or appears multiple times. Candidates
and their source ranges persist across reloads and remain available in the library.

## Visual timeline

The video track uses a shared pixels-per-second scale for clip widths, ruler ticks,
insertion points and the playhead. Zoom changes that scale without changing the edit.
Drag the ruler/playhead to scrub; drag clip edges to trim with ripple movement of
following clips; drag a clip onto the left/right half of another to insert before/after.
Edge handles also accept arrow keys in 0.05-second steps. Numeric trim controls remain
available for very short clips. Undo restores a completed trim or move.

Clip actions open in a compact right-click menu, also available from each clip’s ⋯ button or Shift+F10. Trim opens a small popup with precise in/out values; drag handles remain available on the timeline. Escape and outside clicks dismiss the menu. Undo stays in the timeline toolbar.
