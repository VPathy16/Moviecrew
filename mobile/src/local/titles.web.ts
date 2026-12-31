import { font } from '@/design/tokens';
import { titleDetail, titleLook, titleWidth, type Title } from '@/lib/layers';
import { pitchOf, scriptOf } from '@/lib/lettering';

/** Titles drawn by the browser, laid out as the phones do in modules/film-video (Titles.kt, Titles.swift). */

export type TitlePicture = { uri: string; width: number; height: number };

export async function titlePicture(title: Title, aspectRatio: string): Promise<TitlePicture> {
  const look = titleLook(title);
  const script = scriptOf(title.text);
  const family = script === 'tamil' ? font.displayTamil : look.face === 'poster' ? font.display : font.bold;
  const text = look.face === 'poster' ? title.text.trim().toLocaleUpperCase() : title.text.trim();
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  const face = `${look.size}px ${family}`;
  await document.fonts.load(face, text);
  context.font = face;
  const lines = text.split('\n').flatMap((paragraph) => {
    const rows: string[] = [];
    let row = '';
    for (const word of paragraph.split(' ')) {
      const longer = row ? `${row} ${word}` : word;
      if (row && context.measureText(longer).width > titleWidth(aspectRatio)) {
        rows.push(row);
        row = word;
      } else row = longer;
    }
    return [...rows, row];
  });
  const pitch = look.size * pitchOf(text) * 1.08;
  const side = look.size * 0.35;
  const over = look.size * 0.2;
  const width = Math.max(...lines.map((l) => context.measureText(l).width)) + side * 2;
  const height = pitch * lines.length + over * 2;
  const detail = titleDetail(title.scale);
  canvas.width = Math.ceil(width * detail);
  canvas.height = Math.ceil(height * detail);
  context.scale(detail, detail);
  if (look.ground) {
    context.fillStyle = look.ground;
    context.fillRect(0, 0, width, height);
  }
  if (look.shadow) {
    context.shadowColor = 'rgba(0,0,0,0.6)';
    context.shadowBlur = look.size * 0.12 * detail;
    context.shadowOffsetY = look.size * 0.03 * detail;
  }
  context.font = face;
  context.fillStyle = look.ink;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  lines.forEach((line, i) => context.fillText(line, width / 2, over + pitch * (i + 0.5)));
  return { uri: canvas.toDataURL('image/png'), width, height };
}

export const titleKey = (t: Title, aspectRatio: string) => [t.text, t.style, t.ink, titleDetail(t.scale), aspectRatio].join('|');
