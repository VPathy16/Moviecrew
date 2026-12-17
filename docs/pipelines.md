# Pipelines

The new-project dialog in Studio offers three pipelines. Each is a preset over
the same crew (director, writer, designer, cinematographer, editor, prompter),
defined in `moviecrew/formats.py`.

| Pipeline | Type | Shape | Default length | Shot length | Beats |
| --- | --- | --- | --- | --- | --- |
| Marketing | UGC ad | 9:16 | 30 s | 3-8 s | hook, problem, demo, proof, cta |
| Marketing | Content creator | 9:16 | 45 s | 3-8 s | hook, value, payoff, cta |
| Marketing | Ad | 9:16 | 15 s | 2-6 s | hook, hero, benefit, offer, cta |
| Short stories | Micro drama | 9:16 | 90 s | 3-8 s | hook, conflict, twist, cliffhanger |
| Short stories | Short film | 16:9 | 180 s | 4-12 s | |
| Movies | Movie | 16:9 | none | 5-15 s | |

A preset sets:

- **Crew instructions** per role, added to the creative brief every role
  already receives (`BriefedLLM`).
- **Extra brief fields** (product, benefit, brand, offer, audience, platform,
  presenter, style, call to action). They reach the crew as "Brief details".
- **Shot length range** for the cinematographer and the pacing check.
- **Aspect ratio** of every shot intent, the default video and image ratio in
  Studio, and the default shape of the final edit.

Pipelines with beats give every shot `beat_role`, `spoken_line` and
`on_screen_text`. At export, `on_screen_text` is drawn as a headline,
`spoken_line` as a caption, and the brief's call to action as a card over the
last 2.5 seconds (`moviecrew/portal/overlays.py`). A `.srt` subtitle file is
written beside the export. Pass `?captions=false` to
`POST /api/projects/{id}/exports` for a clean export. If the local ffmpeg has
no `drawtext` filter, the export still completes without text and says so.

Products: a marketing brief with a product adds a `product` prop to the world,
so its sheet can hold uploaded product photos, and every shot showing the
product gets them as references.

A project without a pipeline in its brief is a Movie and behaves exactly as
before.
