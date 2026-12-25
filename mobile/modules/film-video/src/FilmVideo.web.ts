import type { ExportRequest } from './FilmVideo';

export type { ExportRequest };

/** The browser preview has no native video tools; media.web.ts grabs its own frames. */
const phoneOnly = () => Promise.reject(new Error('Export works in the phone app.'));

export const frameAt = (_uri: string, _seconds: number, _options: { maxSide?: number; quality: number }): Promise<string> => phoneOnly();
export const exportFilm = (_request: ExportRequest, _onProgress: (fraction: number) => void): Promise<string> => phoneOnly();
export const cutOut = (_uri: string, _output: string, _ground: 'green' | 'magenta'): Promise<boolean> => phoneOnly();
export const cancelExport = (): Promise<void> => Promise.resolve();
export const saveToGallery = (_uri: string, _name: string): Promise<void> => phoneOnly();
export const isCancelled = (_error: unknown) => false;
