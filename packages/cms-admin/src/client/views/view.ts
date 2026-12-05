/**
 * Vista `view`: lista filtrada de otra pestaña `collection`. Con `filter.temporal` ("Por vencer", "Vencidos") es la
 * lista temporal con "Extender" (`views/temporal.ts`); con `{ field, equals | in }` ("Ocultos") comparte la grilla
 * con `collection` y sus `quickActions` (p. ej. "Mostrar").
 */
import { registerView, type CmsViewContext } from '../api';
import { mountCollectionGrid } from './collection';
import { mountTemporalList } from './temporal';

export function mountView(ctx: CmsViewContext) {
  const filter = ctx.tab.type === 'view' ? ctx.tab.filter : null;
  return filter && 'temporal' in filter ? mountTemporalList(ctx) : mountCollectionGrid(ctx);
}

registerView('view', mountView);
