import { create } from 'zustand';

import type { FilmExport } from './exports';

/** The browser preview shows the export screen but can't render: that needs the phone's video encoder. */

export type { FilmExport };

type ExportState = { running: { film: string; fraction: number } | null; failed: { film: string; message: string } | null };
export const useExportState = create<ExportState>(() => ({ running: null, failed: null }));

const phoneOnly = 'Export works in the phone app.';

export const listExports = async (_film: string): Promise<FilmExport[]> => [];
export const startExport = async (film: string) => useExportState.setState({ failed: { film, message: phoneOnly } });
export const cancelExport = async () => undefined;
export const saveExport = async (_item: FilmExport) => Promise.reject(new Error(phoneOnly));
export const shareExport = async (_item: FilmExport) => Promise.reject(new Error(phoneOnly));
export const deleteExport = async (_film: string, _item: FilmExport) => undefined;
