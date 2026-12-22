import { app, type MenuItemConstructorOptions } from 'electron';
import { APP_NAME } from '../src/config.ts';

const EN = {
  file: 'File', edit: 'Edit', view: 'View', window: 'Window', help: 'Help',
  about: `About ${APP_NAME}`, hide: `Hide ${APP_NAME}`, others: 'Hide others', all: 'Show all', quit: `Quit ${APP_NAME}`, close: 'Close window',
  undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste', select: 'Select all',
  reload: 'Reload', bigger: 'Zoom in', smaller: 'Zoom out', normal: 'Actual size', full: 'Full screen', tools: 'Developer tools', minimise: 'Minimise', zoom: 'Zoom',
  website: 'Website', report: 'Report a problem', licences: 'Licences',
  failed: `${APP_NAME} could not start.`,
  crashed: 'The window stopped working twice in a short time. The open project may need too much memory.',
  noSandbox: `This system blocks the sandbox that keeps the code in projects away from your files, so ${APP_NAME} does not start.\n\nOn Ubuntu and Debian, install the .deb file instead of the AppImage: it sets up the sandbox.`,
  noDebug: 'Remote debugging needs a separate profile: add --user-data-dir with an empty folder.',
};
const DE: typeof EN = {
  file: 'Datei', edit: 'Bearbeiten', view: 'Ansicht', window: 'Fenster', help: 'Hilfe',
  about: `Über ${APP_NAME}`, hide: `${APP_NAME} ausblenden`, others: 'Andere ausblenden', all: 'Alle einblenden', quit: `${APP_NAME} beenden`, close: 'Fenster schließen',
  undo: 'Rückgängig', redo: 'Wiederholen', cut: 'Ausschneiden', copy: 'Kopieren', paste: 'Einfügen', select: 'Alles auswählen',
  reload: 'Neu laden', bigger: 'Vergrößern', smaller: 'Verkleinern', normal: 'Originalgröße', full: 'Vollbild', tools: 'Entwicklerwerkzeuge', minimise: 'Minimieren', zoom: 'Zoomen',
  website: 'Website', report: 'Problem melden', licences: 'Lizenzen',
  failed: `${APP_NAME} konnte nicht starten.`,
  crashed: 'Das Fenster ist zweimal kurz nacheinander abgestürzt. Vielleicht braucht das offene Projekt zu viel Speicher.',
  noSandbox: `Dieses System blockiert die Sandbox, die den Code in Projekten von deinen Dateien fernhält. Deshalb startet ${APP_NAME} nicht.\n\nInstalliere unter Ubuntu und Debian die .deb-Datei statt des AppImage: Sie richtet die Sandbox ein.`,
  noDebug: 'Zum Debuggen ist ein eigenes Profil nötig: Ergänze --user-data-dir mit einem leeren Ordner.',
};
export type Words = typeof EN;
export const words = (locale: string): Words => (/^de\b/i.test(locale) ? DE : EN);

const HOME = 'https://github.com/mihai-max/partsmith';

/** The standard entries. On a Mac, copy and paste work only if the menu has them. */
export function menu(t: Words, visit: (url: string) => void, licences: () => void): MenuItemConstructorOptions[] {
  const mac = process.platform === 'darwin', line = { type: 'separator' } as const;
  return [
    mac
      ? { label: app.name, submenu: [{ role: 'about', label: t.about }, line, { role: 'hide', label: t.hide }, { role: 'hideOthers', label: t.others }, { role: 'unhide', label: t.all }, line, { role: 'quit', label: t.quit }] }
      : { label: t.file, submenu: [{ role: 'quit', label: t.quit }] },
    { label: t.edit, submenu: [{ role: 'undo', label: t.undo }, { role: 'redo', label: t.redo }, line, { role: 'cut', label: t.cut }, { role: 'copy', label: t.copy }, { role: 'paste', label: t.paste }, { role: 'selectAll', label: t.select }] },
    { label: t.view, submenu: [{ role: 'reload', label: t.reload }, line, { role: 'zoomIn', label: t.bigger }, { role: 'zoomOut', label: t.smaller }, { role: 'resetZoom', label: t.normal }, line, { role: 'togglefullscreen', label: t.full }, { role: 'toggleDevTools', label: t.tools }] },
    { role: 'window', label: t.window, submenu: [{ role: 'minimize', label: t.minimise }, ...(mac ? [{ role: 'zoom', label: t.zoom } as const] : []), { role: 'close', label: t.close }] },
    {
      role: 'help', label: t.help,
      submenu: [
        { label: t.website, click: () => visit(HOME) }, { label: t.report, click: () => visit(`${HOME}/issues`) }, { label: t.licences, click: licences },
        ...(mac ? [] : [line, { role: 'about', label: t.about } as const]),
      ],
    },
  ];
}
