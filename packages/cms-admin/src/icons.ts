/**
 * Íconos de trazo del menú (viewBox 24, sin relleno). Datos puros —sin HTML— para que los use tanto el
 * servidor (`CmsIcon.astro`) como el cliente (createElementNS). La clave `icon` de una pestaña elige uno.
 */
export type IconPrimitive =
  | { tag: 'path'; d: string }
  | { tag: 'circle'; cx: number; cy: number; r: number }
  | { tag: 'rect'; x: number; y: number; width: number; height: number; rx?: number }
  | { tag: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { tag: 'polyline'; points: string };

const p = (d: string): IconPrimitive => ({ tag: 'path', d });
const c = (cx: number, cy: number, r: number): IconPrimitive => ({ tag: 'circle', cx, cy, r });
const rect = (x: number, y: number, width: number, height: number, rx?: number): IconPrimitive => ({ tag: 'rect', x, y, width, height, ...(rx === undefined ? {} : { rx }) });
const line = (x1: number, y1: number, x2: number, y2: number): IconPrimitive => ({ tag: 'line', x1, y1, x2, y2 });
const poly = (points: string): IconPrimitive => ({ tag: 'polyline', points });

const TAG: IconPrimitive[] = [p('M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z'), c(7.5, 7.5, 1.5)];

export const ICONS: Record<string, IconPrimitive[]> = {
  settings: [p('M4 6h9m4 0h3M4 12h3m4 0h9M4 18h11m4 0h1'), c(15, 6, 2), c(9, 12, 2), c(17, 18, 2)],
  tags: TAG,
  tag: TAG,
  star: [p('M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z')],
  clock: [c(12, 12, 9), p('M12 7v5l3 3')],
  'eye-off': [p('M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A9.8 9.8 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.2 2.3-2.4 3.5M6.6 6.6C4.4 8 2.7 10.2 2 12c1 2.5 5 7 10 7 1.8 0 3.4-.5 4.9-1.3')],
  trash: [p('M4 7h16M10 11v6M14 11v6M5 7l1 13a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-13M9 7V4h6v3')],
  shirt: [p('M8 4L3 6.5l1.5 4 2-1V20h11V9.5l2 1 1.5-4L16 4c0 1.7-1.8 3-4 3S8 5.7 8 4z')],
  palette: [p('M12 3a9 9 0 0 0 0 18c1.4 0 2-1 2-2 0-1.5-1-1.8-1-3 0-1 .8-2 2-2h3a3 3 0 0 0 3-3c0-4.4-4-8-9-8z'), c(7.5, 11, 1), c(10, 7, 1), c(15, 7, 1)],
  image: [rect(3, 4, 18, 16, 2), c(9, 10, 1.5), p('M21 16l-5-5-9 9')],
  brand: [p('M5 21V4'), p('M5 4h13l-2.5 4 2.5 4H5')],
  box: [p('M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8')],
  wrench: [p('M14.7 6.300a4 4 0 0 0 5 5L21 12.600a1 1 0 0 1 0 1.400l-7 7a1 1 0 0 1-1.4 0L3 11.400a1 1 0 0 1 0-1.400l7-7a1 1 0 0 1 1.4 0z')],
  truck: [p('M2 6h12v10H2zM14 9h4l4 4v3h-8'), c(7, 18, 2), c(17, 18, 2)],
  scale: [p('M12 3v18M7 21h10M4 7h16'), p('M4 7l-2 7a3 3 0 0 0 6 0zM20 7l-2 7a3 3 0 0 0 6 0z')],
  review: [p('M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H10l-5 4v-4H6a2 2 0 0 1-2-2z'), p('M8 8h8M8 11h5')],
  pin: [p('M12 21s7-6.2 7-11.500A7 7 0 0 0 5 9.500C5 14.8 12 21 12 21z'), c(12, 9.5, 2.5)],
  moto: [c(5.5, 16, 3), c(18.5, 16, 3), p('M5.5 16L9 9h4l3 4 2.5 3M13 9l-1-3H9M10 16h5')],
  kitchen: [p('M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 21V3c-2.5 1.5-3 5-3 8h3')],
  guests: [p('M3 8a2 2 0 0 0 0 4v4a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-4a2 2 0 0 1 0-4V6a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1z'), p('M14 5v2M14 11v2M14 17v-2')],
  camera: [p('M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z'), c(12, 13, 3.5)],
  bolt: [p('M13 2L4 14h7l-1 8 9-12h-7z')],
  gear: [p('M12.22 2h-.440a2 2 0 0 0-2 2v.180a2 2 0 0 1-1 1.730l-.430.250a2 2 0 0 1-2 0l-.150-.080a2 2 0 0 0-2.73.730l-.220.380a2 2 0 0 0 .730 2.730l.150.100a2 2 0 0 1 1 1.720v.510a2 2 0 0 1-1 1.740l-.150.090a2 2 0 0 0-.730 2.730l.220.380a2 2 0 0 0 2.73.730l.150-.080a2 2 0 0 1 2 0l.430.250a2 2 0 0 1 1 1.730V20a2 2 0 0 0 2 2h.440a2 2 0 0 0 2-2v-.180a2 2 0 0 1 1-1.730l.430-.250a2 2 0 0 1 2 0l.150.080a2 2 0 0 0 2.73-.730l.220-.390a2 2 0 0 0-.730-2.730l-.150-.080a2 2 0 0 1-1-1.740v-.500a2 2 0 0 1 1-1.740l.150-.090a2 2 0 0 0 .730-2.730l-.220-.380a2 2 0 0 0-2.73-.730l-.150.080a2 2 0 0 1-2 0l-.430-.250a2 2 0 0 1-1-1.730V4a2 2 0 0 0-2-2z'), c(12, 12, 3)],
  // Genéricos.
  home: [p('M3 11l9-8 9 8'), p('M5 10v10h14V10'), p('M10 20v-6h4v6')],
  info: [c(12, 12, 9), line(12, 11, 12, 16), line(12, 8, 12.01, 8)],
  users: [c(9, 8, 3.5), p('M2.5 20a6.5 6.5 0 0 1 13 0'), p('M16 4.500a3.5 3.5 0 0 1 0 7M18 14.500a6.5 6.5 0 0 1 3.5 5.5')],
  gift: [rect(3, 8, 18, 4, 1), p('M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7'), p('M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5')],
  calendar: [rect(3, 5, 18, 16, 2), p('M3 10h18M8 3v4M16 3v4')],
  list: [line(9, 6, 20, 6), line(9, 12, 20, 12), line(9, 18, 20, 18), line(4, 6, 4.01, 6), line(4, 12, 4.01, 12), line(4, 18, 4.01, 18)],
  phone: [p('M5 4h4l2 5-2.5 1.500a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z')],
  file: [p('M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z'), poly('14 3 14 8 19 8'), p('M9 13h6M9 17h6')],
  link: [p('M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.700l-1 1'), p('M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.700l1-1')],
};

export const ICON_NAMES: readonly string[] = Object.keys(ICONS);

export function hasIcon(name: unknown): name is string {
  return typeof name === 'string' && Object.hasOwn(ICONS, name);
}

/** Primitivas del ícono, o `undefined` si el nombre no existe. */
export function iconPrimitives(name: unknown): IconPrimitive[] | undefined {
  return hasIcon(name) ? ICONS[name] : undefined;
}
