import { defineExtensions } from '@gammastudio/cms-worker/admin';
import Notes from './Notes.astro';

/** Extensiones del sitio de ejemplo: una pestaña mínima que lee datos del panel y usa su API segura. */
export default defineExtensions({
  notas: { component: Notes },
});
