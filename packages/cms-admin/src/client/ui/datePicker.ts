/**
 * Selector de fecha: un input de texto (DD/MM/AAAA, con máscara, escribible y pegable) más un botón con ícono
 * que abre un calendario flotante con vistas de días, meses y años. El panel se monta en `<body>` con
 * `position: fixed` (capa propia, encima del editor) pegado al control, así no desplaza el formulario ni lo
 * recorta el scroll o el `transform` del editor. Se reubica al hacer scroll o cambiar el tamaño, y se da vuelta hacia arriba si
 * abajo no entra. Trabaja con strings 'YYYY-MM-DD' (sin zonas horarias). Teclado: ←→ día, ↑↓ semana,
 * RePág/AvPág mes, Enter elige, Escape cierra.
 * Como el de Google: al tocar el campo se abre el calendario (el foco sigue en el texto) y lo que se va escribiendo
 * se marca en él: "15" marca el 15 del mes a la vista, "15/03" salta a marzo, "15/03/2028" a marzo de 2028.
 */
import { enter } from '../motion';
import { h } from '../dom';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MONTHS_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const WEEKDAYS = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number) => String(n).padStart(2, '0');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function parse(iso: string): [number, number, number] | null {
  const m = ISO.exec(iso);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
const toIso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d, 12));
function addDays(iso: string, n: number): string {
  const [y, m, d] = parse(iso)!;
  return toIso(utc(y, m, d + n));
}
function addMonths(iso: string, n: number): string {
  const [y, m, d] = parse(iso)!;
  const last = utc(y, m + n + 1, 0).getUTCDate();
  return toIso(utc(y, m + n, Math.min(d, last)));
}

/** 'YYYY-MM-DD' -> 'DD/MM/YYYY' ('' si no es válida). */
export function formatDisplayDate(iso: string): string {
  const p = parse(iso);
  return p ? `${pad(p[2])}/${pad(p[1])}/${String(p[0]).padStart(4, '0')}` : '';
}

function realDate(y: number, m: number, d: number): string | null {
  if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1) return null;
  return utc(y, m, d).getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** Interpreta lo escrito o pegado ("03/02/2027", "3-2-2027", "2027-02-03", "03022027") como 'YYYY-MM-DD'; null si no es una fecha real. */
export function parseTypedDate(text: string): string | null {
  const t = text.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t);
  if (m) return realDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t);
  if (m) return realDate(Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{2})(\d{2})(\d{4})$/.exec(t);
  return m ? realDate(Number(m[3]), Number(m[2]), Number(m[1])) : null;
}

/** Máscara suave: pegados completos se normalizan; si no, solo dígitos con barras tras día y mes. */
export function maskDateText(text: string): string {
  const t = text.trim();
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(t) || /^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$/.test(t)) {
    const iso = parseTypedDate(t);
    if (iso) return formatDisplayDate(iso);
    const parts = t.split(/[-/.]/);
    return (parts[0]!.length === 4 ? [parts[2], parts[1], parts[0]] : parts).map((x, i) => (i < 2 ? x!.padStart(2, '0') : x)).join('/');
  }
  const d = t.replace(/\D/g, '').slice(0, 8);
  if (d.length <= 2) return d;
  return d.length <= 4 ? `${d.slice(0, 2)}/${d.slice(2)}` : `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

/** "lunes 3 de marzo de 2027" ('' si no es una fecha válida). */
export function formatLongDate(iso: string): string {
  const p = parse(iso);
  if (!p) return '';
  return new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(utc(p[0], p[1], p[2]))
    .replace(/,/g, '');
}

function icon(paths: string[], cls = 'w-4 h-4'): SVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}
const calendarIcon = () => icon(['M5 4h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M16 2v4M8 2v4M3 10h18']);
const chevron = (dir: 'down' | 'left' | 'right') =>
  icon([dir === 'down' ? 'M6 9l6 6 6-6' : dir === 'left' ? 'M15 18l-6-6 6-6' : 'M9 18l6-6-6-6'], 'w-3.5 h-3.5');

export type DateIssue = 'format' | 'range';

export interface DatePickerOptions {
  /** Id del input (el botón usa `${id}-btn`). */
  id: string;
  value?: string;
  /** Mínimo / máximo permitidos ('YYYY-MM-DD'); lo de afuera se deshabilita o se rechaza al escribir. */
  min?: string;
  max?: string;
  /** Si es true no se ofrece "Limpiar". */
  required?: boolean;
  readonly?: boolean;
  /** Hoy en la zona del sitio. */
  today: () => string;
  placeholder?: string;
  dialogLabel?: string;
  /** Clases del input (las de un input del editor). */
  inputClass?: string;
  onChange?: (iso: string) => void;
  /** Se llama al confirmar lo escrito: el motivo si es inválido, o null si quedó bien. */
  onIssue?: (issue: DateIssue | null) => void;
}

export interface DatePicker {
  el: HTMLElement;
  /** Input de texto (recibe foco, `aria-invalid`, etc.). */
  input: HTMLInputElement;
  /** Botón del calendario. */
  button: HTMLButtonElement;
  getValue(): string;
  /** Cambia el valor sin llamar a `onChange`. */
  setValue(iso: string): void;
  /** Problema del texto escrito que todavía no se aplicó (o null). */
  issue(): DateIssue | null;
  isOpen(): boolean;
  close(): void;
  destroy(): void;
}

type View = 'days' | 'months' | 'years';

export function createDatePicker(opts: DatePickerOptions): DatePicker {
  let value = parse(opts.value ?? '') ? opts.value! : '';
  let open = false;
  let focusIso = '';
  let view: View = 'days';
  let yearStart = 0;
  let issue: DateIssue | null = null;
  /** Día que se está escribiendo (vista previa en el calendario, todavía sin guardar). */
  let typedIso = '';
  /** El panel devuelve el foco al input al cerrarse: ese foco no tiene que volver a abrirlo. */
  let refocusing = false;
  const disabled = (iso: string) => Boolean((opts.min && iso < opts.min) || (opts.max && iso > opts.max));
  const clamp = (iso: string) => (opts.min && iso < opts.min ? opts.min : opts.max && iso > opts.max ? opts.max : iso);
  const monthOff = (y: number, m: number) => {
    const first = `${y}-${pad(m)}-01`;
    const last = `${y}-${pad(m)}-${pad(utc(y, m + 1, 0).getUTCDate())}`;
    return Boolean((opts.min && last < opts.min) || (opts.max && first > opts.max));
  };
  const yearOff = (y: number) => Boolean((opts.min && `${y}-12-31` < opts.min) || (opts.max && `${y}-01-01` > opts.max));

  const input = h('input', {
    type: 'text',
    id: opts.id,
    inputmode: 'numeric',
    placeholder: opts.placeholder ?? 'DD/MM/AAAA',
    autocomplete: 'off',
    maxlength: '10',
    readonly: opts.readonly,
    class: `pr-10 ${opts.inputClass ?? ''}`,
  });
  const button = h(
    'button',
    {
      type: 'button',
      id: `${opts.id}-btn`,
      'aria-label': 'Abrir calendario',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      disabled: opts.readonly,
      class:
        'absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-cms-accent hover:bg-cms-accent/10 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-cms-accent disabled:opacity-60 disabled:cursor-not-allowed',
    },
    calendarIcon(),
  );
  const panel = h('div', {
    role: 'dialog',
    'aria-label': opts.dialogLabel ?? 'Elegir una fecha',
    hidden: true,
    class: 'fixed z-60 p-3 rounded-2xl bg-cms-surface border border-cms-border shadow-2xl',
    dataset: { datePickerPanel: opts.id },
  });
  const box = h('div', { class: 'relative' }, input, button);
  const el = h('div', { class: 'flex flex-col', dataset: { datePicker: '' } }, box);

  /** Ubica el panel pegado al control (abajo, o arriba si abajo no entra), dentro de la pantalla. */
  function place(): void {
    if (!open) return;
    // El campo salió del documento (se cerró el editor sin destruirlo): el panel no queda flotando.
    if (!box.isConnected) return close(false);
    const gap = 8;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    const r = box.getBoundingClientRect();
    const width = Math.min(320, vw - gap * 2);
    panel.style.width = `${width}px`;
    const height = panel.offsetHeight;
    const left = Math.min(Math.max(r.left, gap), vw - width - gap);
    const below = r.bottom + gap;
    const above = r.top - gap - height;
    const top = below + height <= vh - gap || above < gap ? Math.min(below, Math.max(gap, vh - gap - height)) : above;
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }
  const onReflow = () => place();

  const setIssue = (next: DateIssue | null) => {
    issue = next;
    if (next) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    opts.onIssue?.(next);
  };
  const showText = () => {
    input.value = formatDisplayDate(value);
  };

  const foot = 'px-3 py-1.5 rounded-lg text-xs transition-colors cursor-pointer';
  const titleBtn = 'px-2 h-9 rounded-xl text-sm font-bold text-cms-main hover:bg-cms-tertiary transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-cms-accent';

  function header(prevLabel: string, nextLabel: string, step: (dir: -1 | 1) => void, ...title: HTMLElement[]): HTMLElement {
    const nav = (dir: -1 | 1, text: string) =>
      h(
        'button',
        {
          type: 'button',
          'aria-label': text,
          dataset: { dateNav: String(dir) },
          class: 'w-9 h-9 rounded-xl flex items-center justify-center text-cms-muted hover:text-cms-main hover:bg-cms-tertiary transition-colors cursor-pointer',
          onclick: () => {
            step(dir);
            panel.querySelector<HTMLElement>(`[data-date-nav="${dir}"]`)?.focus({ preventScroll: true });
          },
        },
        chevron(dir === -1 ? 'left' : 'right'),
      );
    return h('div', { class: 'flex items-center justify-between gap-2 pb-2' }, nav(-1, prevLabel), h('div', { class: 'flex items-center justify-center gap-1', 'aria-live': 'polite' }, title), nav(1, nextLabel));
  }

  function footer(today: string): HTMLElement {
    return h(
      'div',
      { class: 'flex items-center justify-between gap-2 pt-3 mt-3 border-t border-cms-border' },
      h(
        'button',
        {
          type: 'button',
          disabled: disabled(today),
          dataset: { dateToday: '' },
          class: `${foot} font-bold text-cms-accent hover:bg-cms-accent/10 disabled:opacity-40 disabled:cursor-not-allowed`,
          onclick: () => choose(today),
        },
        'Hoy',
      ),
      !opts.required && value
        ? h('button', { type: 'button', dataset: { dateClear: '' }, class: `${foot} font-semibold text-cms-muted hover:text-cms-main hover:bg-cms-tertiary`, onclick: () => choose('') }, 'Limpiar')
        : h('button', { type: 'button', dataset: { dateClose: '' }, class: `${foot} font-semibold text-cms-muted hover:text-cms-main hover:bg-cms-tertiary`, onclick: () => close(true) }, 'Cerrar'),
    );
  }

  function cell(label: string, selected: boolean, off: boolean, dataset: Record<string, string>, pick: () => void, current = false, typing = false): HTMLElement {
    const tone = selected
      ? 'bg-cms-accent text-white font-bold shadow-sm'
      : typing && !off
        ? 'bg-cms-accent/20 text-cms-accent font-bold ring-2 ring-inset ring-cms-accent'
        : off
        ? 'text-cms-muted opacity-40 cursor-not-allowed'
        : current
          ? 'text-cms-accent font-bold ring-1 ring-inset ring-cms-accent hover:bg-cms-accent/10'
          : 'text-cms-main font-medium hover:bg-cms-tertiary';
    return h(
      'button',
      {
        type: 'button',
        'aria-pressed': String(selected),
        'aria-disabled': off ? 'true' : undefined,
        dataset,
        class: `h-10 rounded-xl text-sm transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-cms-accent ${tone}`,
        onclick: () => {
          if (!off) pick();
        },
      },
      label,
    );
  }

  function draw(focus: boolean): void {
    const [y, m] = parse(focusIso)!;
    const today = opts.today();
    const [ty, tm] = parse(today) ?? [0, 0];
    const [vy, vm] = parse(value) ?? [0, 0];
    const toView = (v: View) => () => {
      view = v;
      if (v === 'years') yearStart = y - (y % 12);
      draw(true);
    };
    const setFocus = (iso: string) => {
      focusIso = clamp(iso);
      view = 'days';
      draw(true);
    };

    if (view === 'months') {
      panel.replaceChildren(
        header('Año anterior', 'Año siguiente', (dir) => {
          focusIso = addMonths(focusIso, dir * 12);
          draw(false);
        }, h('button', { type: 'button', dataset: { dateViewYear: '' }, 'aria-label': `Año ${y}: elegir otro año`, class: titleBtn, onclick: toView('years') }, String(y))),
        h(
          'div',
          { class: 'grid grid-cols-3 gap-1', role: 'group', 'aria-label': `Meses de ${y}` },
          MONTHS_SHORT.map((name, i) =>
            cell(name, y === vy && i + 1 === vm, monthOff(y, i + 1), { dateMonth: String(i + 1) }, () => setFocus(addMonths(`${y}-${pad(m)}-${pad(parse(focusIso)![2])}`, i + 1 - m)), y === ty && i + 1 === tm),
          ),
        ),
        footer(today),
      );
    } else if (view === 'years') {
      const years = Array.from({ length: 12 }, (_, i) => yearStart + i);
      panel.replaceChildren(
        header('Años anteriores', 'Años siguientes', (dir) => {
          yearStart += dir * 12;
          draw(false);
        }, h('span', { class: 'text-sm font-bold text-cms-main px-2' }, `${yearStart} – ${yearStart + 11}`)),
        h(
          'div',
          { class: 'grid grid-cols-3 gap-1', role: 'group', 'aria-label': 'Años' },
          years.map((yr) => cell(String(yr), yr === vy, yearOff(yr), { dateYear: String(yr) }, () => setFocus(addMonths(focusIso, (yr - y) * 12)), yr === ty)),
        ),
        footer(today),
      );
    } else {
      const offset = (utc(y, m, 1).getUTCDay() + 6) % 7; // la semana arranca el lunes
      const days = utc(y, m + 1, 0).getUTCDate();
      const cells: HTMLElement[] = [];
      for (let i = 0; i < offset; i++) cells.push(h('span'));
      for (let day = 1; day <= days; day++) {
        const iso = `${y}-${pad(m)}-${pad(day)}`;
        const selected = iso === value;
        const off = disabled(iso);
        const btn = cell(String(day), selected, off, { dateDay: iso }, () => choose(iso), iso === today, iso === typedIso);
        if (iso === typedIso) btn.dataset.dateTyping = '';
        btn.className = btn.className.replace('h-10', 'h-9') + ' tabular-nums';
        btn.setAttribute('tabindex', iso === focusIso ? '0' : '-1');
        btn.setAttribute('aria-label', `${cap(formatLongDate(iso))}${iso === today ? ' (hoy)' : ''}`);
        if (iso === today) btn.setAttribute('aria-current', 'date');
        cells.push(btn);
      }
      panel.replaceChildren(
        header(
          'Mes anterior',
          'Mes siguiente',
          (dir) => {
            focusIso = addMonths(focusIso, dir);
            draw(false);
          },
          h('button', { type: 'button', dataset: { dateViewMonth: '' }, 'aria-label': `${cap(MONTHS[m - 1]!)}: elegir otro mes`, class: titleBtn, onclick: toView('months') }, cap(MONTHS[m - 1]!)),
          h('button', { type: 'button', dataset: { dateViewYear: '' }, 'aria-label': `Año ${y}: elegir otro año`, class: titleBtn, onclick: toView('years') }, String(y)),
        ),
        h(
          'div',
          { class: 'grid grid-cols-7 gap-1 pb-1', 'aria-hidden': 'true' },
          WEEKDAYS.map((w) => h('span', { class: 'h-7 flex items-center justify-center text-xs font-semibold text-cms-muted' }, w)),
        ),
        h('div', { class: 'grid grid-cols-7 gap-1', role: 'group', 'aria-label': `${cap(MONTHS[m - 1]!)} ${y}` }, cells),
        footer(today),
      );
    }
    // El alto cambia según la vista y el mes (5 o 6 semanas): se reubica antes de enfocar.
    place();
    if (focus) {
      const target =
        view === 'days'
          ? `[data-date-day="${focusIso}"]`
          : view === 'months'
            ? `[data-date-month="${m}"]`
            : `[data-date-year="${y}"]`;
      (panel.querySelector<HTMLElement>(target) ?? panel.querySelector<HTMLElement>('[data-date-nav="1"]'))?.focus({ preventScroll: true });
    }
  }

  const onOutside = (e: Event) => {
    const t = e.target as Node;
    if (!el.isConnected || !(el.contains(t) || panel.contains(t))) close(false);
  };
  function close(refocus = false): void {
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('scroll', onReflow, true);
    window.removeEventListener('resize', onReflow);
    if (!open) return;
    open = false;
    panel.hidden = true;
    panel.remove();
    button.setAttribute('aria-expanded', 'false');
    if (refocus) {
      refocusing = true;
      input.focus();
      refocusing = false;
    }
  }
  /** `keepTyping`: abierto desde el campo de texto (el foco se queda en el input para seguir escribiendo). */
  function show(keepTyping = false): void {
    if (opts.readonly || open) return;
    open = true;
    view = 'days';
    focusIso = value || opts.today();
    if (!parse(focusIso)) focusIso = toIso(new Date());
    typedIso = '';
    panel.hidden = false;
    document.body.appendChild(panel);
    button.setAttribute('aria-expanded', 'true');
    if (keepTyping) previewTyped(false);
    draw(false);
    enter(panel, 'fadeDown');
    if (!keepTyping) panel.querySelector<HTMLElement>(`[data-date-day="${focusIso}"]`)?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', onOutside, true);
    // Scroll de cualquier contenedor (captura) y cambios de tamaño: el panel sigue al control.
    window.addEventListener('scroll', onReflow, true);
    window.addEventListener('resize', onReflow);
  }
  function choose(iso: string): void {
    const changed = iso !== value;
    value = iso;
    showText();
    setIssue(null);
    close(true);
    if (changed) opts.onChange?.(iso);
  }

  /** Aplica lo escrito: vacío limpia; válido y dentro de rango lo guarda; si no, marca el error y no toca el valor. */
  function commit(): void {
    const text = input.value.trim();
    if (!text) {
      setIssue(null);
      if (value) {
        value = '';
        opts.onChange?.('');
        if (open) draw(false);
      }
      return;
    }
    const iso = parseTypedDate(text);
    if (!iso) return setIssue('format');
    if (disabled(iso)) return setIssue('range');
    const changed = iso !== value;
    value = iso;
    input.value = formatDisplayDate(iso);
    setIssue(null);
    if (open) {
      focusIso = iso;
      draw(false);
    }
    if (changed) opts.onChange?.(iso);
  }

  /**
   * Lo escrito a medias -> vista previa: "DD" marca ese día en el mes a la vista; con "/MM" salta a ese mes; con el
   * año completo, a ese año.
   */
  function previewTyped(redraw = true): void {
    const m = /^(\d{1,2})(?:\/(\d{1,2}))?(?:\/(\d{4}))?/.exec(input.value.trim());
    const base = parse(focusIso) ?? parse(opts.today()) ?? [new Date().getFullYear(), 1, 1];
    let next = '';
    if (m) {
      const d = Number(m[1]);
      const mo = m[2] ? Number(m[2]) : base[1];
      const y = m[3] ? Number(m[3]) : base[0];
      if (mo >= 1 && mo <= 12) {
        const last = utc(y, mo + 1, 0).getUTCDate();
        focusIso = `${y}-${pad(mo)}-${pad(Math.min(Math.max(d, 1), last))}`;
        if (d >= 1 && d <= last) next = `${y}-${pad(mo)}-${pad(d)}`;
      }
    }
    typedIso = next;
    view = 'days';
    if (redraw && open) draw(false);
  }

  // Tocar el campo abre el calendario sin sacarle el foco (para escribir o elegir).
  input.addEventListener('focus', () => {
    if (!refocusing) show(true);
  });
  input.addEventListener('click', () => show(true));

  input.addEventListener('input', () => {
    const masked = maskDateText(input.value);
    if (masked !== input.value) input.value = masked;
    if (open && masked.length < 10) previewTyped();
    if (masked.length === 10 || !masked) {
      commit();
      typedIso = '';
      if (open && masked.length === 10 && !issue) close(false);
    } else if (issue) {
      issue = null;
      input.removeAttribute('aria-invalid');
      opts.onIssue?.(null);
    }
  });
  input.addEventListener('change', () => commit());
  input.addEventListener('blur', (e) => {
    const next = (e as FocusEvent).relatedTarget as Node | null;
    if (next && (panel.contains(next) || button.contains(next))) return;
    if (input.value.trim() !== formatDisplayDate(value) || issue) commit();
    typedIso = '';
    // El foco se fue a otro campo (Tab): el calendario se cierra con él.
    if (next) close(false);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
      if (open && !issue) close(false);
    } else if (e.key === 'ArrowDown' && e.altKey) {
      e.preventDefault();
      show();
    }
  });

  button.addEventListener('click', () => (open ? close(true) : show()));
  const onKey = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    const target = e.target as HTMLElement;
    if (!target.closest('[data-date-day]')) return;
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in steps) focusIso = addDays(focusIso, steps[e.key]!);
    else if (e.key === 'PageUp' || e.key === 'PageDown') focusIso = addMonths(focusIso, e.key === 'PageUp' ? -1 : 1);
    else return;
    e.preventDefault();
    draw(true);
  };
  el.addEventListener('keydown', onKey);
  panel.addEventListener('keydown', onKey);

  showText();
  return {
    el,
    input,
    button,
    getValue: () => value,
    setValue(iso) {
      value = parse(iso) ? iso : '';
      showText();
      if (issue) {
        issue = null;
        input.removeAttribute('aria-invalid');
      }
      if (open) draw(false);
    },
    issue: () => issue,
    isOpen: () => open,
    close: () => close(false),
    destroy: () => close(false),
  };
}
