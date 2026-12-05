// ESLint flat config del panel. Las extensiones del sitio pueden reutilizarla:
//   import cmsAdmin, { cmsClientRules } from '@gammastudio/cms-admin/eslint.config.js'
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const ALT_DIALOG = 'Usá la modal del panel (client/ui/confirm.ts): cmsAlert / cmsConfirm / cmsPrompt (con await).';
const ALT_HTML = 'Construí el DOM con h()/setText() de client/dom.ts (createElement + textContent) o un <template> con data-slot. Nunca HTML con datos.';

const dialogGlobals = ['alert', 'confirm', 'prompt'].map((name) => ({
  name,
  message: `${name}() está prohibido. ${ALT_DIALOG}`,
}));

/** Reglas de seguridad/UX del cliente del panel (se aplican a src/client/** y a extensiones). */
export const cmsClientRules = {
  'no-restricted-globals': ['error', ...dialogGlobals],
  'no-restricted-properties': [
    'error',
    ...['alert', 'confirm', 'prompt'].flatMap((property) =>
      ['window', 'globalThis', 'self'].map((object) => ({
        object,
        property,
        message: `${object}.${property}() está prohibido. ${ALT_DIALOG}`,
      })),
    ),
    ...['innerHTML', 'outerHTML'].map((property) => ({ property, message: `.${property} está prohibido. ${ALT_HTML}` })),
    { property: 'insertAdjacentHTML', message: `insertAdjacentHTML está prohibido. ${ALT_HTML}` },
    { property: 'setHTMLUnsafe', message: `setHTMLUnsafe está prohibido. ${ALT_HTML}` },
    { property: 'createContextualFragment', message: `createContextualFragment está prohibido. ${ALT_HTML}` },
    { property: 'srcdoc', message: 'srcdoc está prohibido: inserta HTML sin filtrar.' },
    { object: 'document', property: 'write', message: 'document.write() está prohibido.' },
    { object: 'document', property: 'writeln', message: 'document.writeln() está prohibido.' },
  ],
  // Sumideros que el filtrado de `h()` no ve si se usan directo: handlers por atributo y reflexión sobre HTML.
  'no-restricted-syntax': [
    'error',
    {
      selector: "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^on/i]",
      message: 'setAttribute("on...") está prohibido: usá addEventListener.',
    },
    {
      selector: "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^srcdoc$/i]",
      message: 'setAttribute("srcdoc") está prohibido.',
    },
    {
      selector: "CallExpression[callee.object.name='Reflect'][callee.property.name=/^(set|defineProperty)$/][arguments.1.value=/^(innerHTML|outerHTML|srcdoc)$/]",
      message: `Reflect sobre innerHTML/outerHTML está prohibido. ${ALT_HTML}`,
    },
    {
      selector: "ObjectPattern > Property[key.name=/^(alert|confirm|prompt)$/]",
      message: `No saques alert/confirm/prompt por desestructuración. ${ALT_DIALOG}`,
    },
  ],
  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-new-func': 'error',
};

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', 'playground/**', 'test/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: { globals: { window: 'readonly', document: 'readonly', navigator: 'readonly', location: 'readonly' } },
    rules: cmsClientRules,
  },
);
