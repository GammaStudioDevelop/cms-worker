/**
 * Lista de una pestaña `view` con `filter.temporal` ("Por vencer", "Vencidos", "Vigentes") de una colección con
 * `lifetime: "temporal"`. Cada fila muestra el estado de vigencia y permite extender N meses (1 a `extend.max`):
 *
 * - `extend.via: "draft"`: suma los meses al campo de fin en el borrador; se publica con "Guardar".
 * - `extend.via: "endpoint"` (solo con `capabilities.temporalEndpoints`): POST al servidor y se refresca el ítem.
 *   Si el servidor informa `settings` en `temporalEndpoints.list`, valen para esta lista (meses de vida y aviso).
 * El estado sale siempre de `temporal.ts`. `views/view.ts` elige esta vista o la grilla según el filtro.
 */
import { createDataGate, skeletonCards } from '../skeleton';
import { stagger } from '../motion';
import type { CollectionTab, TemporalConfig } from '../../config/types.ts';
import type { CmsViewContext, CmsViewCleanup } from '../api';
import { buildCard, matchesQuery, pickItem, searchFieldsOf, type Item } from '../collections';
import { h, slot } from '../dom';
import { formatDate, todayISO } from '../format';
import { adminFetch, CmsHttpError, describeError } from '../http';
import { getPath, setPath } from '../paths';
import {
  daysLeft,
  defaultExtension,
  endDateOf,
  extendedEnd,
  parseMonths,
  relativeDays,
  temporalState,
  toISODate,
  warningDaysOf,
  withServerSettings,
  type TemporalState,
} from '../temporal';
import { showToast } from '../ui/toast';
import { cloneTpl, thumbSrc, widgetContext } from '../viewKit';

const DATE_TONE: Record<TemporalState, string> = {
  expired: 'text-rose-500',
  expiring: 'text-amber-500',
  active: 'text-cms-accent',
};
const PRESET_CLASS =
  'px-2 py-0.5 rounded-lg bg-cms-tertiary hover:bg-cms-accent/15 border border-cms-border text-xs text-cms-muted hover:text-cms-accent transition-colors cursor-pointer';

const monthsWord = (n: number) => (n === 1 ? 'mes' : 'meses');

function intro(state: TemporalState, temporal: TemporalConfig, data: unknown): string {
  const warning = warningDaysOf(temporal, data);
  if (state === 'expiring') return `Pasan a estar vencidos en los próximos ${warning} días. Extendé el plazo para que sigan vigentes.`;
  if (state === 'expired') return 'Su fecha de fin ya pasó. Al extender, el plazo cuenta desde hoy.';
  return 'Tienen fecha de fin y todavía les queda más tiempo que el período de aviso.';
}

function emptyText(state: TemporalState): [string, string] {
  if (state === 'expiring') return ['Nada por vencer', 'Ningún elemento vence en el período de aviso.'];
  if (state === 'expired') return ['Nada vencido', 'Ningún elemento pasó su fecha de fin.'];
  return ['Nada vigente', 'Ningún elemento tiene fecha de fin vigente.'];
}

/** Monta la lista temporal de una pestaña `view` (el filtro `temporal` ya lo valida la config). */
export function mountTemporalList(ctx: CmsViewContext): CmsViewCleanup {
  const { root, store, signal, toolbar, config, tab } = ctx;
  const source = tab.type === 'view' ? config.tabs.find((t): t is CollectionTab => t.slug === tab.of && t.type === 'collection') : undefined;
  const wanted = tab.type === 'view' && 'temporal' in tab.filter ? tab.filter.temporal : null;
  if (!source?.temporal || !wanted) {
    root.replaceChildren(ctx.createEmptyState('Esta sección no está lista', 'Algo de su configuración no está bien. Avisale a quien administra el sitio.'));
    return () => {};
  }
  const base = source.temporal;
  const fieldCtx = widgetContext(ctx);
  const mountEl = root.querySelector<HTMLElement>('[data-cms-temporal-mount]') ?? root.appendChild(h('div', { 'data-cms-temporal-mount': '' }));
  const introEl = slot(root, 'intro');
  const endpoints = config.capabilities.temporalEndpoints;
  let eff: TemporalConfig = base;
  let query = '';

  const today = () => todayISO(config.site.timeZone);
  const list = (): Item[] => {
    const l = store.doc.collections[source.collection]?.[source.listKey];
    return Array.isArray(l) ? (l as Item[]) : [];
  };
  const dataDoc = () => store.doc.data;

  // --- Extender ---
  const afterExtend = (months: number, title: string, end: string, saved: boolean) => {
    showToast(
      `"${title}" extendido ${months} ${monthsWord(months)}: vence el ${formatDate(end)}.${saved ? '' : ' Tocá "Guardar" para publicarlo.'}`,
      saved ? 'success' : 'info',
    );
  };

  function extendDraft(item: Item, months: number, title: string): void {
    const end = extendedEnd(endDateOf(item, base), months, today());
    setPath(item, base.endField, end);
    store.notify('edit');
    afterExtend(months, title, end, false);
  }

  async function extendViaEndpoint(item: Item, months: number, title: string, button: HTMLButtonElement): Promise<void> {
    if (!endpoints || item.id === undefined) return extendDraft(item, months, title);
    button.disabled = true;
    const path = endpoints.extend.replace('{id}', encodeURIComponent(String(item.id)));
    const job = (async () => {
      try {
        const res = await adminFetch(path, { method: 'POST', json: { months }, signal });
        const updated = pickItem(res);
        const end = toISODate(updated ? getPath(updated, base.endField) : undefined, config.site.timeZone);
        if (!updated || !end) {
          // Respuesta sin el ítem: no se inventa el resultado, se refresca la lista del servidor.
          showToast(`"${title}" extendido ${months} ${monthsWord(months)}`, 'success');
          return;
        }
        const previousRev = typeof item._rev === 'string' ? item._rev : undefined;
        ctx.sync.applyServerChange(() => {
          setPath(item, base.endField, end);
          if (typeof updated._rev === 'string') item._rev = updated._rev;
          ctx.sync.rememberServerItem(updated, previousRev);
        });
        afterExtend(months, title, end, true);
        void loadSettings();
      } catch (err) {
        if (err instanceof CmsHttpError && err.status === 404) {
          // Todavía no está en el servidor: se extiende en el borrador y se publica con "Guardar".
          extendDraft(item, months, title);
          return;
        }
        console.error(err);
        showToast(`No se pudo extender: ${describeError(err)}`, 'error');
        button.disabled = false;
      }
    })();
    await ctx.work.track(job, { write: true });
  }

  // --- Dibujo ---
  function fillRow(item: Item, state: TemporalState): HTMLElement {
    const row = cloneTpl('temporal-row');
    const model = buildCard(item, source!, fieldCtx);
    const q = (name: string) => slot(row, name);
    const img = q('image') as HTMLImageElement | null;
    const url = model.image ? thumbSrc(fieldCtx, model.image, source!.fields.some((f) => f.name === source!.card.image && f.allowUrl === true)) : '';
    if (img && url) {
      img.setAttribute('src', url);
      img.alt = model.title;
      q('no-image')?.remove();
    } else img?.remove();
    const set = (name: string, text: string) => {
      const el = q(name);
      if (el) el.textContent = text;
    };
    set('title', model.title);
    set('subtitle', model.subtitle);

    const end = endDateOf(item, eff) ?? '';
    const left = daysLeft(item, eff, today()) ?? 0;
    const start = toISODate(getPath(item, eff.startField));
    set('status-before', `${start ? `Publicado el ${formatDate(start)} · ` : ''}${state === 'expired' ? 'venció el ' : 'vence el '}`);
    set('status-date', formatDate(end));
    q('status-date')?.classList.add(DATE_TONE[state]);
    set('status-after', ` (${relativeDays(left)})`);

    const max = eff.extend.max;
    const input = q('months') as HTMLInputElement;
    const label = q('months-label');
    const minus = row.querySelector<HTMLButtonElement>('[data-action="minus"]')!;
    const plus = row.querySelector<HTMLButtonElement>('[data-action="plus"]')!;
    const extend = row.querySelector<HTMLButtonElement>('[data-action="extend"]')!;
    input.value = String(defaultExtension(eff, dataDoc()));
    const sync = () => {
      const v = parseMonths(input.value, eff);
      minus.disabled = !(v !== null && v > 1);
      plus.disabled = v !== null && v >= max;
      if (label) label.textContent = monthsWord(Number(input.value));
    };
    const step = (delta: number) => {
      const v = parseMonths(input.value, eff) ?? defaultExtension(eff, dataDoc());
      input.value = String(Math.min(max, Math.max(1, v + delta)));
      sync();
    };
    minus.addEventListener('click', () => step(-1));
    plus.addEventListener('click', () => step(1));
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '');
      sync();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Enter') return;
      e.preventDefault();
      if (e.key === 'Enter') extend.click();
      else step(e.key === 'ArrowUp' ? 1 : -1);
    });
    const presets = q('presets');
    const shortcuts = eff.extend.options.filter((m) => m <= max);
    if (!shortcuts.length) presets?.remove();
    for (const months of shortcuts) {
      const chip = h('button', { type: 'button', class: PRESET_CLASS, dataset: { preset: months } }, `+${months}`);
      chip.addEventListener('click', () => {
        input.value = String(months);
        sync();
      });
      presets?.append(chip);
    }
    sync();
    extend.addEventListener('click', () => {
      const months = parseMonths(input.value, eff);
      if (months === null) {
        showToast(`Ingresá entre 1 y ${max} meses`, 'warning');
        return;
      }
      if (eff.extend.via === 'endpoint' && endpoints) void extendViaEndpoint(item, months, model.title, extend);
      else extendDraft(item, months, model.title);
    });
    return row;
  }

  let entered = false;
  const gate = createDataGate(ctx, mountEl, () => skeletonCards(3));
  function render(): void {
    const day = today();
    const data = dataDoc();
    const inState = list()
      .filter((item) => temporalState(item, eff, data, day) === wanted)
      .sort((a, b) => {
        const ea = endDateOf(a, eff) ?? '';
        const eb = endDateOf(b, eff) ?? '';
        return wanted === 'expired' ? eb.localeCompare(ea) : ea.localeCompare(eb);
      });
    ctx.setCount(inState.length);
    if (introEl) {
      introEl.textContent = intro(wanted!, eff, data);
      introEl.hidden = false;
    }
    const shown = inState.filter((item) => matchesQuery(item, query, searchFieldsOf(source!)));
    if (!shown.length) {
      const [title, text] = query.trim()
        ? ['No se encontraron resultados', `No hay coincidencias para "${query.trim()}".`]
        : emptyText(wanted!);
      mountEl.replaceChildren(ctx.createEmptyState(title, text));
      return;
    }
    const rows = shown.map((item) => fillRow(item, wanted!));
    mountEl.replaceChildren(...rows);
    if (!entered) {
      entered = true;
      stagger(rows, 'fadeUp', { signal });
    }
  }

  async function loadSettings(): Promise<void> {
    if (!endpoints) return;
    try {
      const res = (await ctx.work.track(adminFetch(endpoints.list, { signal }))) as { settings?: Record<string, unknown> } | undefined;
      eff = withServerSettings(base, res?.settings);
      if (!signal.aborted) render();
    } catch (err) {
      if (!signal.aborted) console.warn('cms-admin: no se pudo leer la configuración de vigencia del servidor', err);
    }
  }

  // --- Conexiones ---
  const { searchInput, clearSearch } = toolbar;
  const onSearch = () => {
    query = searchInput?.value ?? '';
    clearSearch?.classList.toggle('hidden', !query);
    render();
  };
  searchInput?.addEventListener('input', onSearch, { signal });
  clearSearch?.addEventListener(
    'click',
    () => {
      if (searchInput) searchInput.value = '';
      onSearch();
      searchInput?.focus();
    },
    { signal },
  );
  const unsubscribe = store.subscribe(render);
  gate.open(render);
  void loadSettings();
  return unsubscribe;
}
