"""Captions and a call-to-action card for short-form exports.

Marketing and micro-drama pipelines (formats.py) give each shot an
on_screen_text (a short headline) and a spoken_line (what is said). At
export those become text over the picture, and the brief's call to action
becomes a card over the last seconds of the video. A film has neither, so its
export is untouched.

The plan is computed once, when the export is requested, from the sequence
snapshot the export renders and the shots its clips came from, and stored on
the export item: a later edit to a shot does not change an export already
queued. Text is drawn by ffmpeg's drawtext filter, after the film itself is
rendered, so a machine whose ffmpeg lacks drawtext still gets the plain video
and a subtitle file beside it, with a note saying why the text is missing.
"""
from __future__ import annotations

import logging
import shutil
import subprocess
from fractions import Fraction
from pathlib import Path

from .. import formats

# How long the call-to-action card stays on screen at the end, in seconds.
CTA_SECONDS = 2.5

# Fonts tried in order; drawtext falls back to fontconfig's default when none
# exists. macOS first: that is where the portal usually runs.
FONT_CANDIDATES = (
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/Library/Fonts/Arial.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    'C:/Windows/Fonts/arialbd.ttf',
)


def plan(brief: dict | None, sequence, shot_of_media) -> dict | None:
    """What text goes where, in seconds from the start of the film; None if nothing.

    `shot_of_media(media_id)` returns the Shot a clip's media was generated
    for, or None (an upload, or a shot since removed).
    """
    flow = formats.of_brief(brief)
    if not flow.short_form:
        return None
    rate = sequence.rate
    seconds = lambda frames: float(Fraction(frames * rate.den, rate.num))
    headlines, captions, position = [], [], 0
    for clip in sequence.primary:
        start, end = seconds(position), seconds(position + clip.length)
        position += clip.length
        shot = shot_of_media(clip.take.media_id)
        if shot is None:
            continue
        if shot.on_screen_text.strip():
            headlines.append({'start': start, 'end': end, 'text': shot.on_screen_text.strip()[:120]})
        if shot.spoken_line.strip():
            captions.append({'start': start, 'end': end, 'text': shot.spoken_line.strip()[:400]})
    total = seconds(position)
    details = (brief or {}).get('flow_details') or {}
    cta = None
    if details.get('cta') and total > 0:
        cta = {'start': max(0.0, total - CTA_SECONDS), 'end': total,
               'text': details['cta'][:120], 'brand': details.get('brand', '')[:80]}
    if not headlines and not captions and cta is None:
        return None
    return {'headlines': headlines, 'captions': captions, 'cta': cta}


def film_subtitles(sequence, shot_of_clip) -> dict | None:
    """Subtitles for a film: each clip's spoken line under it; None if no clip has one.

    `shot_of_clip(clip)` returns the Shot a clip plays (see `story_shot`), or
    None. Neighbouring clips that play the same line show it once, across both.
    """
    rate = sequence.rate
    seconds = lambda frames: float(Fraction(frames * rate.den, rate.num))
    captions, position = [], 0
    for clip in sequence.primary:
        start, end = seconds(position), seconds(position + clip.length)
        position += clip.length
        shot = shot_of_clip(clip)
        line = (shot.spoken_line or '').strip()[:400] if shot is not None else ''
        if not line:
            continue
        if captions and captions[-1]['text'] == line and abs(captions[-1]['end'] - start) < 1e-6:
            captions[-1]['end'] = end
        else:
            captions.append({'start': start, 'end': end, 'text': line})
    if not captions:
        return None
    return {'headlines': [], 'captions': captions, 'cta': None}


def _timestamp(value: float) -> str:
    millis = int(round(value * 1000))
    hours, millis = divmod(millis, 3_600_000)
    minutes, millis = divmod(millis, 60_000)
    secs, millis = divmod(millis, 1000)
    return f'{hours:02}:{minutes:02}:{secs:02},{millis:03}'


def srt(overlay: dict) -> str:
    """A SubRip file of the spoken lines (falling back to headlines)."""
    cues = overlay.get('captions') or overlay.get('headlines') or []
    if overlay.get('cta'):
        cues = [*cues, overlay['cta']]
    return ''.join(f"{n}\n{_timestamp(c['start'])} --> {_timestamp(c['end'])}\n{c['text']}\n\n"
                   for n, c in enumerate(cues, 1))


def wrap(text: str, width: int) -> str:
    """Greedy word wrap, so long lines stay inside a vertical frame."""
    lines, line = [], ''
    for word in text.split():
        if line and len(line) + 1 + len(word) > width:
            lines.append(line)
            line = word
        else:
            line = f'{line} {word}' if line else word
    if line:
        lines.append(line)
    return '\n'.join(lines)


def _font_option(temp: Path) -> str:
    """drawtext's font option. The font is copied into `temp` so the filter
    names it by a bare file name: no path quoting in the filter at all."""
    for candidate in FONT_CANDIDATES:
        if Path(candidate).is_file():
            shutil.copyfile(candidate, temp / 'font.ttf')
            return 'fontfile=font.ttf:'
    return ''


def drawtext_filter(overlay: dict, width: int, height: int, temp: Path) -> str:
    """One filter chain drawing every headline, caption and the CTA card.

    Each text goes through a file (textfile=) rather than inline, so no
    caption can break the filter's own quoting however it is punctuated.
    Files are named relative to `temp`, which ffmpeg runs in.
    """
    font = _font_option(temp)
    short = min(width, height)

    def fit(size):
        # Characters per line that keep a line inside ~88% of the frame width,
        # at about 0.58 em per character for a bold sans.
        return max(8, int(width * 0.88 / (size * 0.58)))
    filters = []
    for kind, items in (('headline', overlay.get('headlines') or []), ('caption', overlay.get('captions') or [])):
        for n, item in enumerate(items):
            text_file = temp / f'{kind}{n}.txt'
            size = short // (13 if kind == 'headline' else 20)
            text_file.write_text(wrap(item['text'], fit(size)), encoding='utf-8')
            y = 'h*0.14' if kind == 'headline' else 'h*0.78-text_h/2'
            filters.append(
                f"drawtext={font}textfile={text_file.name}:expansion=none:fontsize={size}:fontcolor=white:"
                f"line_spacing={size // 4}:box=1:boxcolor=black@0.55:boxborderw={size // 3}:"
                f"x=(w-text_w)/2:y={y}:enable='between(t,{item['start']:.3f},{item['end']:.3f})'")
    cta = overlay.get('cta')
    if cta:
        filters.append(f"drawbox=x=0:y=0:w=iw:h=ih:color=black@0.6:t=fill:"
                       f"enable='between(t,{cta['start']:.3f},{cta['end'] + 1:.3f})'")
        lines = [(cta['brand'], short // 18, 'h*0.40')] if cta.get('brand') else []
        lines.append((cta['text'], short // 11, 'h*0.50'))
        for n, (text, size, y) in enumerate(lines):
            text_file = temp / f'cta{n}.txt'
            text_file.write_text(wrap(text, fit(size)), encoding='utf-8')
            filters.append(
                f"drawtext={font}textfile={text_file.name}:expansion=none:fontsize={size}:fontcolor=white:"
                f"line_spacing={size // 4}:x=(w-text_w)/2:y={y}:"
                f"enable='between(t,{cta['start']:.3f},{cta['end'] + 1:.3f})'")
    return ','.join(filters)


def burn(overlay: dict, video: Path, size: tuple[int, int], temp: Path, encoding: tuple[str, int] = ('fast', 23)) -> str:
    """Draw the overlay onto `video` in place; '' on success, else why not.

    Never raises: the plain export is already a complete film, and text over
    it is an addition that must not cost the person their export.
    """
    if not overlay.get('headlines') and not overlay.get('captions') and not overlay.get('cta'):
        return ''
    temp.mkdir(parents=True, exist_ok=True)
    out = temp / 'with-text.mp4'
    try:
        graph = drawtext_filter(overlay, size[0], size[1], temp)
        result = subprocess.run(
            ['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', str(video),
             '-vf', graph, '-map', '0:v:0', '-map', '0:a?', '-c:v', 'libx264', '-preset', encoding[0],
             '-crf', str(encoding[1]), '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', str(out)],
            capture_output=True, text=True, timeout=1800, cwd=temp)
    except (OSError, subprocess.SubprocessError) as exc:
        logging.getLogger(__name__).error('caption burn-in failed: %s', exc)
        return 'Captions could not be drawn on this computer. The subtitle file has them.'
    if result.returncode or not out.is_file():
        logging.getLogger(__name__).error('caption burn-in failed: %s', result.stderr[-2000:])
        if 'drawtext' in result.stderr or 'No such filter' in result.stderr:
            return ('This computer\'s ffmpeg cannot draw text (it was built without drawtext). '
                    'The video has no captions; the subtitle file has them.')
        return 'Captions could not be drawn on this video. The subtitle file has them.'
    out.replace(video)
    return ''
