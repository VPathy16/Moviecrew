# MovieCrew identity

MovieCrew is bright, bold and playful: a film studio that feels like a toy box, not a control room.

## Logo

The mark is a clapperboard: an Ember body with a white play triangle, and a Sun-yellow arm lifted as if about to clap, all outlined in Ink. The master is `moviecrew/portal/static/moviecrew-mark.svg`; the app bar, the editor page and the browser icon use the same shapes. Keep its proportions and its colours.

The wordmark is "MovieCrew" set in Bricolage Grotesque at weight 800 with tight tracking, "Movie" in Ink and "Crew" in Ember.

## Colour

| Token | Colour | Use |
| --- | --- | --- |
| Ink | #17191D | Text, outlines and the "lip" under anything pressable |
| Cream | #FBF6EE | Page background |
| White | #FFFFFF | Cards, dialogs and inputs |
| Ember | #F27656 | The primary action on a screen, and the Final edit step |
| Sun | #FFCB47 | Hero, highlights, the Storyboard step |
| Sky | #5B8CFF | Focus ring, the Shots step |
| Mint | #37C9A0 | Success, the Cast & world step |
| Grape | #9B7BFF | The Crew step |
| Pink | #FF8FC7 | Decoration |

Each bright colour has a pale tint for tile backgrounds. Coral buttons carry Ink text. Error and success states also say what happened in words. Footage and generated images keep their own colours; the cut editor and the timeline editor stay dark around them.

## Interface system

The studio's look lives in one stylesheet, `moviecrew/portal/static/studio.css`, loaded after the page's older inline styles. Those older styles no longer hold colours of their own: every colour in them is a `--k0` to `--k7` token that `studio.css` defines, so the theme is set in one place. New work goes in `studio.css` and uses its tokens.

- **Shape.** Cards and tiles have a 2px Ink outline, large radii and a solid Ink lip beneath them. Buttons lift on hover and sink when pressed.
- **Type.** Bricolage Grotesque for titles, buttons and numbers; Inter for reading text. Both are bundled in `static/fonts` so the app works offline. Sentence case everywhere.
- **Steps.** A film is five steps (Crew, Cast & world, Storyboard, Shots, Final edit), each with its own colour, shown as pills in the film bar with a "Next" button on the right. On phones they become a tab bar along the bottom.
- **Empty states.** No grey boxes. A frame without a picture is a tinted tile with the shot's number; a film without a cover gets one of the genre illustrations.
- **Themes.** Bright is the default. The moon button in the app bar (and in the timeline editor) switches to the black theme, remembered in the browser. The black theme keeps every shape and colour; the page turns near-black, outlines and lips turn Ivory, tints turn deep, and text on a bright fill stays Ink (`--on`). The hero and the illustrated tiles stay bright in both.
- **Icons.** The line set in the sprite at the top of `studio.html`. Add a symbol there and use it by id; no text glyphs or emoji as icons.
