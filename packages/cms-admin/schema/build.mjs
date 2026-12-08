#!/usr/bin/env node
// Genera schema/gammacms.config.schema.json (JSON Schema draft-07, descripciones en español).
//
//   node schema/build.mjs          escribe el archivo
//   buildSchema()                  devuelve el objeto (lo usa el test para detectar desvíos)
//
// Las listas cerradas (tipos de pestaña/campo, claves) salen de src/config/vocab.ts: el schema, `normalize`
// y `validate` comparten vocabulario y un test comprueba que no se desfasan. Cada tipo de pestaña, tipo de
// campo y clave tiene `description`: de ahí se genera la referencia del README (ver `docs`).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as V from '../src/config/vocab.ts';
import { ICON_NAMES } from '../src/icons.ts';

const out = path.resolve(import.meta.dirname, 'gammacms.config.schema.json');

// --- helpers --------------------------------------------------------------------
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const bool = (description, def) => ({ type: 'boolean', description, ...(def === undefined ? {} : { default: def }) });
const int = (description, extra = {}) => ({ type: 'integer', description, ...extra });
const nbr = (description, extra = {}) => ({ type: 'number', description, ...extra });
const arr = (items, description, extra = {}) => ({ type: 'array', items, description, ...extra });
const obj = (properties, description, extra = {}) => ({ type: 'object', description, properties, additionalProperties: false, ...extra });
const dict = (valueSchema, description) => ({ type: 'object', description, additionalProperties: valueSchema });
const choice = (values, description, def) => ({ enum: [...values], description, ...(def === undefined ? {} : { default: def }) });
const oneOfConst = (entries, description) => ({
  description,
  oneOf: Object.entries(entries).map(([value, text]) => ({ const: value, title: value, description: text })),
});
const ref = (name, description) => ({ $ref: `#/definitions/${name}`, ...(description ? { description } : {}) });

// --- descripciones de tipos de pestaña y de campo -------------------------------------
const TAB_TYPE_DOCS = {
  collection:
    'Lista de ítems de una colección del backend (productos, accesorios, trabajos...): grilla de tarjetas con búsqueda, filtros, alta, edición en un panel lateral, duplicado y borrado. Claves propias: collection, listKey, idStrategy, entryLabel, searchPlaceholder, searchFields, card, filters, filter, duplicate, newEntryPosition, temporal, fields.',
  single:
    'Un único objeto dentro de `data` (datos del sitio, contacto, textos): un formulario con sus campos. Sin `rootKey` edita la raíz de `data` (claves sueltas como listas de filtros). Con `sections` muestra varios bloques titulados en la misma página. Claves propias: rootKey, fields, sections.',
  object_list:
    'Lista de objetos dentro de `data` (reseñas, horarios, marcas, turnos, álbumes): filas con alta, edición y borrado. Claves propias: rootKey, itemLabel, displayField, secondaryTemplate, imageField, badgeField, newEntryPosition, referencedBy, onDelete, fields.',
  category_tree:
    'Árbol de categorías con alta, renombre, movimiento y filtros principales; al renombrar o borrar actualiza en cascada el campo que usa la categoría en las colecciones. Claves propias: treeKey, filtersKey, cascade, onDelete.',
  view:
    'Vista filtrada de otra pestaña `collection` (productos ocultos, por vencer): hereda sus campos y su tarjeta y solo muestra los ítems que cumplen `filter`. Puede ofrecer acciones rápidas. Claves propias: of, filter, quickActions.',
  extension:
    'Pestaña propia del sitio (invitados, papelera, reportes): el panel monta una extensión registrada con `defineExtensions` dentro de su shell. Claves propias: extension, options, usesSave, count, searchable.',
};

const FIELD_TYPE_DOCS = {
  string: 'Texto de una línea. Opciones: format (p. ej. "phone-ar"), suggestionsSource (sugerencias desde `data.<ruta>`), placeholder.',
  textarea: 'Texto largo de varias líneas. Opción: rows.',
  number: 'Número. Opciones: step, min, max, unit (sufijo visual), integer (solo enteros). Alias: int, integer (integer:true) y float.',
  boolean: 'Interruptor sí/no. Opción: labels {on, off}.',
  date: 'Fecha AAAA-MM-DD. `default: "today"` precarga hoy; minDays exige una fecha al menos N días en el futuro.',
  time: 'Hora HH:MM.',
  select: 'Lista desplegable. Origen: options (textos o { value, label }, con `{data.<ruta>}` en los labels) u optionsSource. Con multiple:true permite elegir varias.',
  tags: 'Lista de textos como chips, con opciones existentes para elegir (options / optionsSource) y alta libre. Alias: string_list.',
  color: 'Selector de color (guarda un #hex).',
  phone: 'Teléfono con formateo. Opciones: format ("phone-ar"), formattedName (dónde guardar la versión formateada), syncTo (campos que copian el valor), fallbackName.',
  image: 'Una imagen: subir (con optimización a WebP/AVIF y quitar fondo opcional) o elegir de la biblioteca. Opciones: avifName, preset, uploadPrefix, optimizeImages, removeBackground.',
  image_list: 'Galería ordenable de imágenes. Opciones: max, allowUrl, uploadPrefix, optimizeImages, removeBackground.',
  variants: 'Lista de variantes con stock por variante (`[{ name, stock }]`: talles, tamaños, colores). defaultVariants define las sugeridas (S, M, L si no se indica). Alias: talles.',
};
const FIELD_ALIAS_DOCS = {
  int: 'Alias de `number` con integer:true.',
  integer: 'Alias de `number` con integer:true.',
  float: 'Alias de `number` (decimales).',
  string_list: 'Alias de `tags`.',
  talles: 'Alias de `variants`.',
};

// --- esquema ----------------------------------------------------------------------
export function buildSchema() {
  const optimizeProps = {
    enabled: bool('Activa la optimización en el navegador antes de subir. Apagada por defecto.', false),
    maxSize: int('Lado máximo en píxeles de las imágenes comunes.', { minimum: 100, maximum: 8000, default: 1600 }),
    heroMaxSize: int('Lado máximo en píxeles de las imágenes "hero".', { minimum: 100, maximum: 8000, default: 1920 }),
    webpQuality: nbr('Calidad WebP (1 a 100).', { minimum: 1, maximum: 100, default: 80 }),
    formats: arr(
      { enum: [...V.IMAGE_FORMATS] },
      'Formatos de las imágenes comunes: ["webp"], ["avif"] o ["webp", "avif"] (no vacía, sin repetidos). Con "webp" en la lista, WebP es la imagen principal (la que se guarda en el campo) y AVIF es una versión extra que se guarda en `avifName` (si el campo no tiene `avifName`, no se genera). Con ["avif"] sola, AVIF es la principal. Las versiones livianas (`images.variants`) siguen siendo siempre WebP.',
      { minItems: 1, uniqueItems: true, default: ['webp'] },
    ),
    heroFormats: arr(
      { enum: [...V.IMAGE_FORMATS] },
      'Igual que `formats`, pero para campos con `preset: "hero"`. Por defecto WebP + AVIF (el AVIF solo se genera si el campo tiene `avifName`).',
      { minItems: 1, uniqueItems: true, default: ['webp', 'avif'] },
    ),
    avifQuality: nbr('Calidad AVIF (1 a 100).', { minimum: 1, maximum: 100, default: 55 }),
  };
  const removeBgDoc =
    'Quitar fondo. Default false. `true` (= "server") lo quita en el servidor con Cloudflare Images: el Worker del sitio necesita `images.removeBackground: true` y el binding `IMAGES`. "browser" es experimental (descarga el modelo desde un CDN externo en cada navegador).';

  const fieldProps = {
    name: str('Clave del dato dentro del objeto; con puntos para rutas anidadas ("owners.main.phone"). Única dentro de la lista.', { pattern: '^[^.\\s]+(\\.[^.\\s]+)*$' }),
    label: str('Texto de la etiqueta. Por defecto se deriva del nombre.'),
    type: oneOfConst({ ...FIELD_TYPE_DOCS, ...FIELD_ALIAS_DOCS }, 'Tipo de campo. Los alias se resuelven a su tipo canónico al normalizar.'),
    required: bool('El panel no deja guardar si está vacío.'),
    hint: str('Ayuda debajo del campo.'),
    placeholder: str('Texto de ejemplo dentro del campo.'),
    default: { description: 'Valor inicial al crear un ítem. En `date` admite "today".' },
    readonly: bool('Solo lectura: se muestra pero no se edita.'),
    showWhen: ref('showWhen', 'Muestra el campo solo si otro campo de la misma lista cumple la condición.'),
    suggestionsSource: { ...ref('source'), description: 'Solo `string`: sugerencias de autocompletado tomadas de `data.<ruta>` (si apunta a una lista de objetos usa su `name`).' },
    format: str('Formateador de texto: "phone-ar" (por defecto en `phone`).'),
    rows: int('Solo `textarea`: alto en líneas.', { minimum: 1, maximum: 40 }),
    step: nbr('Solo `number`: incremento del control (> 0).', { exclusiveMinimum: 0 }),
    min: nbr('Solo `number`: valor mínimo.'),
    max: nbr('`number`: valor máximo. `image_list`: cantidad máxima de imágenes.'),
    unit: str('Solo `number`: unidad que se muestra junto al valor ("km", "%").'),
    integer: bool('Solo `number`: acepta únicamente enteros. Los alias int/integer lo activan.'),
    labels: obj({ on: str('Texto cuando está activado.'), off: str('Texto cuando está desactivado.') }, 'Solo `boolean`: textos de los dos estados.'),
    minDays: int('Solo `date`: mínimo de días en el futuro permitido (p. ej. 7 = al menos una semana desde hoy).', { minimum: 0 }),
    options: arr(
      { oneOf: [str('Opción simple (valor = texto).'), obj({ value: str('Valor guardado (puede ser vacío).'), label: str('Texto visible; admite {data.<ruta>}.') }, 'Opción con valor y texto distintos.', { required: ['value', 'label'] })] },
      '`select`/`tags`: opciones fijas.',
    ),
    optionsSource: { ...ref('source'), description: '`select`/`tags`: opciones calculadas: "data.<ruta>" (lista en los datos), "collection.<slug>.<campo>" (valores de un campo de otra colección) o "tree:<treeKey>" (árbol de categorías). Admite una lista de orígenes.' },
    multiple: bool('Solo `select`: permite elegir varias opciones.'),
    validateOptions: bool('`select`: rechaza valores que no estén en las opciones actuales.'),
    selectLabel: str('`tags`: texto sobre la lista de opciones existentes.'),
    chipsLabel: str('`tags`: texto sobre los chips asignados.'),
    emptyLabel: str('`tags`: texto cuando no hay ninguno.'),
    formattedName: str('Solo `phone`: nombre del dato donde guardar la versión formateada.'),
    syncTo: arr(str('Nombre de campo.'), 'Solo `phone`: otros datos que copian el valor.'),
    fallbackName: str('Solo `phone`: dato desde el que se lee el valor si el propio está vacío.'),
    avifName: str('Solo `image`: nombre del dato donde guardar la ruta de la versión AVIF extra (se genera cuando los formatos incluyen "webp" y "avif").'),
    preset: str('`image`/`image_list`: preset de optimización ("hero" usa heroMaxSize y heroFormats). Hay que ponerlo explícito; solo la migración desde v1 lo infiere en las imágenes con "hero" en el nombre.'),
    uploadPrefix: str('`image`/`image_list`: prefijo del nombre de archivo al subir.', { pattern: '^[A-Za-z0-9_-]+$' }),
    optimizeImages: {
      description: '`image`/`image_list`: optimizar las fotos de este campo. Sin esta clave vale lo de `images.optimizeImages` (apagado por defecto). `true` la prende con los ajustes globales; un objeto parcial cambia ajustes solo para este campo.',
      oneOf: [{ type: 'boolean' }, obj(optimizeProps, 'Ajustes parciales de optimización.')],
    },
    removeBackground: { description: `\`image\`/\`image_list\`. ${removeBgDoc}`, oneOf: [{ type: 'boolean' }, choice(V.REMOVE_BG_MODES, 'Modo.')] },
    allowUrl: bool('`image_list`: permite agregar una foto pegando su URL.'),
    defaultVariants: arr(str('Nombre de variante.'), 'Solo `variants`: variantes sugeridas al crear (por defecto ["S","M","L"]).', { minItems: 1 }),
    immediate: bool('Solo `variants`: agrega el tercer estado "entrega inmediata" además de en stock / agotado.'),
  };

  const showWhen = obj(
    {
      field: str('Nombre del campo del que depende.'),
      equals: { description: 'Se muestra si el campo vale exactamente esto.' },
      in: arr({}, 'Se muestra si el valor del campo está en esta lista.'),
      notIn: arr({}, 'Se muestra si el valor del campo NO está en esta lista.'),
    },
    'Condición de visibilidad: `field` más exactamente uno de `equals`, `in`, `notIn`.',
    { required: ['field'] },
  );

  const source = {
    description: 'Origen de opciones.',
    oneOf: [
      str('"data.<ruta>", "collection.<slug>.<campo>" o "tree:<treeKey>".', { pattern: '^(data\\.[^.\\s]+(\\.[^.\\s]+)*|collection\\.[^.\\s]+\\.[^.\\s]+|tree:[^.\\s]+)$' }),
      arr(str('Origen.', { pattern: '^(data\\.[^.\\s]+(\\.[^.\\s]+)*|collection\\.[^.\\s]+\\.[^.\\s]+|tree:[^.\\s]+)$' }), 'Varios orígenes (se unen).', { minItems: 1 }),
    ],
  };

  const field = {
    description: 'Un campo editable del formulario.',
    type: 'object',
    required: ['name', 'type'],
    properties: fieldProps,
    additionalProperties: false,
    allOf: [
      {
        if: { properties: { type: { const: 'select' } }, required: ['type'] },
        then: { anyOf: [{ required: ['options'] }, { required: ['optionsSource'] }] },
      },
    ],
  };

  const tabFilter = obj(
    { field: str('Campo a comparar.'), equals: { description: 'El campo debe valer exactamente esto.' }, in: arr({}, 'El valor del campo debe estar en esta lista.') },
    'Filtro por valor: `field` más `equals` o `in`.',
    { required: ['field'] },
  );
  const viewFilter = {
    description: 'Filtro de la vista: por valor de campo ({ field, equals | in }) o por estado temporal ({ temporal }).',
    oneOf: [
      tabFilter,
      obj({ temporal: choice(V.TEMPORAL_STATES, 'Estado temporal de la pestaña origen: "active", "expiring" (dentro del aviso) o "expired".') }, 'Filtro por estado temporal.', { required: ['temporal'] }),
    ],
  };

  const fromDefault = (what, def) =>
    obj(
      {
        from: str('Ruta "data.<clave>" desde la que se lee el valor configurable por el cliente.', { pattern: '^data\\.[^.\\s]+(\\.[^.\\s]+)*$' }),
        default: int(`Valor si no hay dato (por defecto ${def}).`, { minimum: 1, default: def }),
      },
      what,
    );

  const cardDiscount = obj(
    {
      field: str('Campo del ítem de donde sale el porcentaje (o la clave que busca `map`).'),
      map: dict(
        { oneOf: [nbr('Porcentaje (mayor que 0 y menor que 100).', { exclusiveMinimum: 0, exclusiveMaximum: 100 }), str('Ruta "data.<ruta>" con el porcentaje (p. ej. "data.promotions.promoLow").', { pattern: '^data\\.[^.\\s]+(\\.[^.\\s]+)*$' })] },
        'Valor del campo (comparado como texto) -> porcentaje. Sin `map`, el valor del campo es el porcentaje (número o texto numérico).',
      ),
      basePrice: str('Campo con el precio base; si falta o está vacío se usa el campo de `card.subtitle`.'),
    },
    'Regla de descuento de la tarjeta.',
    { required: ['field'] },
  );

  const card = obj(
    {
      title: str('Campo que se muestra como título de la tarjeta (por defecto "name").'),
      subtitle: str('Campo del subtítulo (típicamente el precio).'),
      subtitleFormat: choice(V.SUBTITLE_FORMATS, 'Cómo formatear el subtítulo: "currency" (Intl con site.locale/currency), "text" o "date".'),
      emptySubtitle: str('Texto cuando el subtítulo está vacío o es 0 (p. ej. "Consultar").'),
      image: str('Campo de imágenes: se usa la primera como foto de la tarjeta.'),
      chips: str('Campo (lista de textos) que se muestra como chips.'),
      footer: str('Campo que se muestra abajo a la izquierda, separado con " · ": de un campo `variants` (talles) solo los que tienen stock; una lista de textos, unida; un texto o número, tal cual. Va después de `dates` si hay.'),
      badges: arr(
        obj(
          {
            field: str('Campo que dispara el badge.'),
            equals: { description: 'Muestra `label` cuando el campo vale esto.' },
            label: str('Texto del badge; admite {data.<ruta>} y {value} (valor del propio campo, p. ej. "-{value}%").'),
            map: dict(str('Texto del badge.'), 'Alternativa a `equals`/`label`: valor del campo -> texto (admite {data.<ruta>} y {value}).'),
            tone: choice(V.BADGE_TONES, 'Color del badge según el tema.'),
            position: choice(V.BADGE_POSITIONS, 'Dónde va sobre la foto: "top" (default, arriba a la izquierda con las categorías) o "bottom" (abajo a la derecha, frente al precio; p. ej. ofertas).'),
          },
          'Etiqueta sobre la tarjeta.',
          { required: ['field'] },
        ),
        'Etiquetas condicionales sobre la tarjeta (ofertas, sin stock).',
      ),
      flags: dict(str('Nombre del campo booleano.'), 'Estados que atenúan la tarjeta: { hidden: "hidden" } muestra "Oculto".'),
      dates: arr(str('Campo de fecha.'), 'Campos de fecha que se muestran en la tarjeta (fechas de publicación y vencimiento).'),
      discount: {
        description:
          'Precio con descuento sobre la foto: el precio original tachado y al lado el final (Math.round(base * (100 - porcentaje) / 100)). Una regla o una lista de reglas: gana la primera que da un porcentaje mayor que 0 y menor que 100 sobre un precio base mayor que 0. Sin descuento la tarjeta se ve igual que siempre.',
        anyOf: [{ $ref: '#/definitions/cardDiscount' }, arr({ $ref: '#/definitions/cardDiscount' }, 'Reglas en orden de prioridad.', { minItems: 1 })],
      },
    },
    'Qué mostrar en cada tarjeta de la grilla.',
  );

  const temporal = obj(
    {
      startField: str('Campo de fecha de inicio (se completa con hoy al crear). Por defecto "publishedAt".'),
      endField: str('Campo de fecha de fin. Por defecto "expiresAt".'),
      durationMonths: fromDefault('Meses de vida desde el inicio; calcula `endField` si está vacío. `from` permite que el cliente lo configure.', 6),
      warningDays: fromDefault('Días antes del fin en que pasa a "por vencer".', 14),
      minDays: int('Mínimo de días desde hoy para un `endField` editado a mano.', { minimum: 0, default: 7 }),
      extend: obj(
        {
          options: arr(int('Meses.', { minimum: 1 }), 'Atajos de meses (+1, +3…) junto a "Extender". [] = sin atajos.'),
          max: int('Máximo de meses acumulables.', { minimum: 1, default: 36 }),
          via: choice(V.EXTEND_VIA, '"draft" suma al borrador (se guarda con Guardar); "endpoint" llama a `capabilities.temporalEndpoints.extend`.', 'draft'),
        },
        'Cómo se extiende el plazo.',
      ),
    },
    'Ciclo de vida de los ítems (solo con `lifetime: "temporal"`). Calcula los estados activo / por vencer / vencido.',
  );

  const refList = (what) => arr(obj({ tab: str('Slug de la pestaña destino (`collection` u `object_list`).'), field: str('Campo del destino que guarda el valor; admite rutas con puntos.'), separator: str('Si el campo guarda varios valores en un solo texto, separador entre ellos (p. ej. ", "); la cascada actualiza cada parte.') }, 'Referencia a un campo de otra pestaña.', { required: ['tab', 'field'] }), what);

  const tabProps = {
    slug: str('Identificador de la pestaña; forma la URL (`/admin/cms/<slug>`). Único. La primera pestaña (o la de `default:true`) va en `/admin/cms`.', { pattern: '^[A-Za-z0-9][A-Za-z0-9_-]*$' }),
    title: str('Título de página y de menú, tal cual se escribe: el sitio elige si lleva emoji ("📦 Catálogo"), ícono (`icon`) o nada. En la pestaña del navegador se muestra siempre sin emojis. `{count}` (con o sin paréntesis) pide el número de elementos: se quita del texto y se muestra como badge en el menú (colecciones, listas y extensiones ya lo muestran sin pedirlo).'),
    description: str('Subtítulo bajo el título.'),
    icon: str(`Ícono de trazo que se muestra en el menú y en el título de la sección, a la izquierda del texto. Es independiente del \`title\`: el panel no agrega ni quita emojis (para no ver los dos, no pongas emoji en el título). Con un nombre desconocido no se dibuja nada (aviso al validar). Válidos: ${ICON_NAMES.join(', ')}.`),
    group: str('Agrupa pestañas en el menú ("⚙️ Configuración"); el orden es el del JSON.'),
    default: bool('Pestaña que se abre en `/admin/cms` (a lo sumo una). Por defecto, la primera.'),
    type: oneOfConst(TAB_TYPE_DOCS, 'Tipo de pestaña: define qué se edita y qué claves propias admite.'),
    lifetime: choice(V.LIFETIMES, '"permanent" (por defecto) o "temporal": los ítems vencen (solo `collection`; usa `temporal`).', 'permanent'),
    // collection
    collection: str('`collection`: clave de la colección en `/data` y `/save` del backend (por defecto "products").', { pattern: '^[A-Za-z0-9_-]+$' }),
    listKey: str('`collection`: clave de la lista dentro de la respuesta (por defecto igual a `collection`).'),
    idStrategy: choice(V.ID_STRATEGIES, '`collection`: cómo se generan los ids nuevos: "uuid" (por defecto) o "increment" (máximo + 1).', 'uuid'),
    entryLabel: str('`collection`: texto del botón de alta ("Nuevo producto").'),
    searchPlaceholder: str('`collection`: placeholder del buscador.'),
    searchFields: arr(str('Nombre de campo.'), '`collection`: campos donde busca el buscador (por defecto los de texto, lista y selección).', { minItems: 1 }),
    card,
    filters: obj(
      {
        category: bool('Desplegable "Todas las categorías (n)" con contadores (campo `category`). Default false.'),
        featured: bool('Botón "Destacados (n)" (campo `carousel`). Default false.'),
        sort: bool('Desplegable de orden ("Orden del sitio", nombre, precio...). Default false.'),
      },
      '`collection`: barra de filtros sobre la grilla. Todo apagado por defecto: se prende lo que se quiera mostrar.',
    ),
    filter: { ...viewFilter, description: '`collection`: solo lista los ítems que cumplen el filtro (p. ej. {field:"hidden",equals:false}); un ítem sin la clave cuenta como `false`. La pestaña `view` complementaria muestra el resto. En `view`: filtro de la vista. `temporal` solo vale en `view`.' },
    duplicate: obj(
      {
        suffix: str('Texto que se agrega al nombre al duplicar (por defecto " (Copia)").'),
        reset: dict(str('"today" u otro valor.'), 'Campos que se reinician al duplicar: { publishedAt: "today" }.'),
        omitFields: arr(str('Campo.'), 'Campos que no se copian (claves de negocio como `wholesaleId`).'),
      },
      '`collection`: comportamiento de "Duplicar".',
    ),
    newEntryPosition: choice(V.POSITIONS, '`collection`/`object_list`: dónde se inserta el ítem nuevo: "start" (por defecto) o "end".', 'start'),
    temporal,
    fields: arr(ref('field'), 'Campos del formulario.'),
    // single
    rootKey: str('`single`/`object_list`: ruta con puntos al objeto o lista dentro de `data` ("website", "kitchen.shifts"). En `single` sin `rootKey` edita la raíz de `data`.'),
    sections: arr(ref('section'), '`single`: varios bloques titulados en la misma página (en lugar de `fields`).'),
    // object_list
    itemLabel: str('`object_list`: nombre de un elemento para los botones ("turno" -> "Agregar turno").'),
    displayField: str('`object_list`: campo que se muestra como título de la fila.'),
    secondaryTemplate: str('`object_list`: plantilla de la segunda línea con campos entre llaves ("{from} a {to} hs").'),
    imageField: str('`object_list`: campo de imagen (o lista) que se muestra como miniatura.'),
    badgeField: str('`object_list`: campo que se muestra como badge.'),
    referencedBy: refList('`object_list`: campos de colecciones que guardan el nombre de estos elementos; al renombrar se actualizan.'),
    onDelete: choice(V.ON_DELETE, '`object_list`/`category_tree`: al borrar un elemento referenciado, "keep" conserva el valor en los ítems y "remove" lo quita.', 'keep'),
    // category_tree
    treeKey: str('`category_tree`: clave del árbol en `data` (por defecto "categoryTree").'),
    filtersKey: str('`category_tree`: clave de la lista de filtros principales en `data` (por defecto "filters").'),
    cascade: refList('`category_tree`: campos de colecciones que guardan la categoría; se actualizan al renombrar o borrar.'),
    // view
    of: str('`view`: slug de la pestaña `collection` de la que muestra ítems; hereda sus campos.'),
    quickActions: arr(
      obj({ label: str('Texto del botón.'), set: obj({}, 'Campos a modificar en el borrador: { hidden: false }.', { additionalProperties: true }) }, 'Botón por ítem que modifica campos en el borrador.', { required: ['label', 'set'] }),
      '`view`: acciones rápidas por ítem ("Mostrar").',
    ),
    // extension
    extension: str('`extension`: nombre registrado con `defineExtensions` en el sitio.', { pattern: '^[A-Za-z][A-Za-z0-9_-]*$' }),
    options: obj({}, '`extension`: opciones libres que se pasan a la extensión (p. ej. { apiPath: "/invitados" }).', { additionalProperties: true }),
    usesSave: bool('`extension`: true si la extensión escribe en el borrador común (usa Guardar).'),
    count: obj(
      {
        endpoint: str('Ruta de la API del sitio (relativa a `site.apiBase`, empieza con "/", sin "//" ni "https://"), p. ej. "/lifecycle". Se pide con GET.', { pattern: '^/(?!/)[^\\s\\\\]*$' }),
        path: str('Ruta con puntos dentro de la respuesta JSON ("trash", "stats.total"). Si el valor es una lista se usa su largo; si es un entero >= 0, ese número; otra cosa deja el menú sin número. Sin `path` se mira la respuesta entera.', { pattern: '^[^.\\s]+(\\.[^.\\s]+)*$' }),
      },
      '`extension`: número del menú lateral que el panel pide solo, en cada página, sin esperar a que se abra la pestaña. Se vuelve a pedir tras cada guardado y cuando la extensión llama `ctx.refreshCounts()`.',
      { required: ['endpoint'] },
    ),
    searchable: bool('`extension`: muestra el buscador de la barra superior; la extensión lee el texto con `ctx.search`.'),
  };

  const tabRules = [
    ['object_list', ['rootKey']],
    ['view', ['of', 'filter']],
    ['extension', ['extension']],
  ].map(([type, required]) => ({
    if: { properties: { type: { const: type } }, required: ['type'] },
    then: required.length ? { required } : {},
  }));

  const section = obj(
    {
      title: str('Título del bloque.'),
      description: str('Subtítulo del bloque.'),
      type: choice(V.SECTION_TYPES, '"single" (formulario) u "object_list" (lista).'),
      rootKey: str('Ruta con puntos dentro de `data`.'),
      itemLabel: str('Como en `object_list`.'),
      displayField: str('Como en `object_list`.'),
      secondaryTemplate: str('Como en `object_list`.'),
      imageField: str('Como en `object_list`.'),
      badgeField: str('Como en `object_list`.'),
      newEntryPosition: choice(V.POSITIONS, 'Como en `object_list`.'),
      fields: arr(ref('field'), 'Campos del bloque.'),
    },
    'Bloque titulado dentro de una pestaña `single`.',
    { required: ['title', 'type'] },
  );

  const tab = {
    description: 'Una página del panel (una URL). Todas llevan slug, title y type; el resto de las claves depende de `type`.',
    type: 'object',
    required: ['slug', 'title', 'type'],
    properties: tabProps,
    additionalProperties: false,
    allOf: tabRules,
  };

  const colorValue = str('Color: #hex, rgb(), hsl() u oklch().', { pattern: '^(#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|(rgba?|hsla?|oklch|oklab|lab|lch)\\([0-9a-zA-Z.,%\\s/+-]+\\))$' });
  const tokenKeys = { patternProperties: { '^[A-Za-z][A-Za-z0-9-]*$': colorValue }, additionalProperties: false };

  const colorsDoc = `Colores del panel; cada clave genera \`--color-cms-<clave>\` (clase \`bg-cms-<clave>\`). Conocidas: ${V.THEME_COLOR_KEYS.join(', ')}.`;
  const textDoc = `Colores de texto; cada clave genera \`--color-cms-<clave>\` (p. ej. \`main\` -> clase \`text-cms-main\`). Conocidas: ${V.THEME_TEXT_KEYS.join(', ')}.`;
  const theme = obj(
    {
      colors: { type: 'object', description: colorsDoc, properties: Object.fromEntries(V.THEME_COLOR_KEYS.map((k) => [k, { ...colorValue, description: `Color "${k}" del tema.` }])), ...tokenKeys },
      text: { type: 'object', description: textDoc, properties: Object.fromEntries(V.THEME_TEXT_KEYS.map((k) => [k, { ...colorValue, description: `Color de texto "${k}".` }])), ...tokenKeys },
      fonts: {
        type: 'object',
        description: `Tipografías; cada clave genera \`--font-cms-<clave>\`. Conocidas: ${V.THEME_FONT_KEYS.join(', ')}.`,
        patternProperties: {
          '^[A-Za-z][A-Za-z0-9-]*$': obj(
            {
              family: str('Nombre de la familia (letras, números, espacios, ".", "_", "\'" y "-").', { pattern: "^[A-Za-z0-9 ._'-]+$" }),
              src: str('Archivo de la fuente: ruta del sitio ("/fonts/x.woff2") o https://fonts.gstatic.com/... Sin `src` solo se usa `font-family` con fallback del sistema.', { pattern: '^(/[A-Za-z0-9._~/%-]+|https://fonts\\.gstatic\\.com/[^\\s"\'()<>]+)$' }),
              weight: str('Peso del `@font-face`: "400", o el rango de una fuente variable ("200 800") para que las negritas no salgan sintetizadas.', { pattern: '^[1-9]00( [1-9]00)?$' }),
            },
            'Una tipografía.',
            { required: ['family'] },
          ),
        },
        additionalProperties: false,
      },
      googleHref: str('Alternativa a `fonts.*.src`: hoja de Google Fonts (solo host fonts.googleapis.com).', { pattern: '^https://fonts\\.googleapis\\.com/[^\\s"\'<>]+$' }),
      titleWeight: str('Peso de los títulos del panel (los que usan la fuente `display`): "700" para negrita. Por defecto, el peso normal. La fuente tiene que tener ese peso (archivo o `googleHref`); si no, el navegador la engrosa a mano.', { pattern: '^[1-9]00$' }),
      dark: {
        description:
          'Modo oscuro: sigue la preferencia del sistema. Sin esta clave usa neutros oscuros del paquete (el acento se mantiene); un objeto pisa solo lo que cambia; `false` lo apaga.',
        oneOf: [
          { const: false },
          obj({ colors: { type: 'object', description: 'Colores para modo oscuro (pisan a los del paquete).', ...tokenKeys }, text: { type: 'object', description: 'Textos para modo oscuro.', ...tokenKeys } }, 'Solo lo que cambia en modo oscuro.'),
        ],
      },
    },
    'Tema propio del panel (no hereda `data.colors` del sitio). Lo emite CmsLayout como variables CSS; sin `theme` se usan los defaults del paquete.',
  );

  const root = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: V.SCHEMA_ID,
    title: 'gammacms.config.json (v2)',
    description:
      'Configuración del panel compartido @gammastudio/cms-admin: sitio, tema, imágenes, capacidades del backend y pestañas (cada pestaña = una página). Las configs v1 (`collections[]`) se leen con normalizeConfig y se convierten con `cms-admin migrate-config`.',
    type: 'object',
    required: ['version', 'site', 'tabs'],
    additionalProperties: false,
    properties: {
      $schema: str('Ruta o URL de este schema: `node_modules/@gammastudio/cms-worker/packages/cms-admin/schema/gammacms.config.schema.json` o la URL raw de GitHub del tag instalado.'),
      version: { const: 2, description: 'Versión del esquema. Sin `version` se asume v1 y se normaliza en memoria.' },
      site: obj(
        {
          id: str('Identificador fijo del sitio: minúsculas, números, "-" y "_". Es el prefijo de localStorage `cms:<id>:`; no lo cambies después de publicar.', { pattern: '^[a-z0-9][a-z0-9_-]*$' }),
          name: str('Nombre del sitio: `<title>` del panel (por defecto, el id).'),
          adminTitle: str('Texto de la barra superior (CmsNavBar).', { default: 'Panel de administración' }),
          homeUrl: str('Destino del botón "volver" (CmsNavBar).', { default: '/' }),
          adminHost: str(
            'Subdominio propio del panel, p. ej. "admin.ejemplo.com" (solo el host). Sin esta clave (default) el panel vive en el mismo dominio del sitio. Con la clave, `cmsHostRedirect` manda las páginas del panel a ese host (salvo en localhost). Requiere en Cloudflare: el subdominio apuntando al mismo Worker y la aplicación de Access en ese host (ver README).',
            { pattern: '^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$' },
          ),
          locale: str('Idioma para fechas y números (Intl).', { default: 'es-AR' }),
          currency: str('Moneda ISO 4217 para `subtitleFormat: "currency"`.', { default: 'ARS', pattern: '^[A-Z]{3}$' }),
          timeZone: str('Zona horaria IANA para "hoy" y los vencimientos.', { default: 'America/Argentina/Buenos_Aires' }),
          apiBase: str('Prefijo de los endpoints del backend.', { default: '/api/admin' }),
          basePath: str('Ruta base del panel en el sitio (sin "/" final).', { default: '/admin/cms' }),
          imagePrefix: str('Prefijo público de las imágenes subidas ("/images/", "/media/").', { default: '/images/' }),
          imageUrls: choice(V.IMAGE_URL_MODES, '"absolute" (reescribe a imagePrefix) o "relative" (deja rutas relativas, como "/media/...").', 'absolute'),
          labels: dict(str('Texto.'), 'Textos de la barra, el deploy y las confirmaciones; sobrescriben los defaults en español (CmsNavBar, CmsDeployModal, CmsConfirmDialog).'),
          unsavedWarning: bool('Avisa al cerrar la pestaña con cambios sin guardar (beforeunload).', false),
          poweredBy: bool('Muestra "Desarrollado por" + logo de Gamma Studio al pie del menú lateral. `false` lo oculta.', true),
          legacyDraftKeys: arr(str('Clave de localStorage.'), 'Claves de borrador del panel anterior que se migran una vez a `cms:<id>:*`.'),
        },
        'Datos del sitio. Solo `id` es obligatorio.',
        { required: ['id'] },
      ),
      theme,
      images: obj(
        {
          optimizeImages: { description: 'Optimización en el navegador (jSquash: WebP, AVIF según `formats`/`heroFormats`; las versiones livianas siempre WebP). Apagada por defecto: `true` (o `enabled: true`) la prende para todos los campos de imagen; cada campo puede prenderla o apagarla con su propio `optimizeImages`.', oneOf: [{ type: 'boolean' }, obj(optimizeProps, 'Ajustes de optimización.')] },
          variants: arr(str('Sufijo de variante, p. ej. "-w600".', { pattern: '^-?[A-Za-z0-9_-]+$' }), 'Sufijos de las versiones livianas (deben coincidir con `images.variants` del worker); siempre se generan en WebP, sea cual sea `formats`; el selector las respeta al hacer backfill.'),
          removeBackground: { description: `Valor global. ${removeBgDoc}`, oneOf: [{ type: 'boolean' }, choice(V.REMOVE_BG_MODES, 'Modo.')] },
        },
        'Imágenes: optimización, variantes y quitado de fondo (CmsImagePickerModal, optimizador).',
      ),
      capabilities: obj(
        {
          storage: choice(V.STORAGE_MODES, '"auto" detecta el backend por la respuesta de `/data` (`dataRev` -> d1, `rev` -> r2-json); o fíjalo.', 'auto'),
          itemEndpoint: { description: 'Ruta de un ítem ("/products/{id}", GET/PUT inmediato) para acciones que no esperan a "Guardar" (p. ej. "Mostrar" un oculto). false = sin endpoint.', oneOf: [{ const: false }, str('Ruta con {id}.')] },
          temporalEndpoints: { description: 'Endpoints del ciclo de vida del backend: `list` (estado y parámetros) y `extend` (extender un ítem). false = no hay.', oneOf: [{ const: false }, obj({ list: str('Ruta de la lista.'), extend: str('Ruta de extensión, con {id}.') }, 'Endpoints.', { required: ['list', 'extend'] })] },
        },
        'Funciones que ofrece el backend del sitio.',
      ),
      tabs: arr(ref('tab'), 'Pestañas del panel; cada una es una página (`/admin/cms/<slug>`). El orden del JSON es el del menú.', { minItems: 1 }),
    },
    definitions: { tab, field, section, showWhen, source, cardDiscount },
    // Referencia por componente (de ahí sale el README).
    'x-components': [
      ['CmsLayout', 'Shell de la página: tema, fuentes, datos iniciales y arranque.', ['site.name', 'site.adminTitle', 'theme.*']],
      ['CmsNavBar', 'Barra superior: volver, menú móvil, borrador, Desplegar, Restablecer, Guardar, Salir.', ['site.homeUrl', 'site.adminTitle', 'site.labels', 'site.unsavedWarning']],
      ['CmsSideBar / CmsSideBarLink', 'Menú de pestañas con contadores.', ['tabs[].slug', 'tabs[].title', 'tabs[].group', 'tabs[].icon', '{count}']],
      ['CmsToolbar', 'Título de la pestaña, buscador y botón "Nuevo".', ['title', 'searchPlaceholder', 'entryLabel', 'itemLabel']],
      ['CmsSectionBlock', 'Bloque titulado en pestañas con varias secciones.', ['sections[].title', 'sections[].description']],
      ['CmsCollectionGrid / CmsCard', 'Grilla de ítems con filtros, duplicado y borrado.', ['collection', 'listKey', 'card', 'filters', 'filter', 'searchFields', 'duplicate', 'idStrategy', 'newEntryPosition']],
      ['CmsObjectList / CmsListRow', 'Lista simple de objetos dentro de `data`.', ['rootKey', 'displayField', 'secondaryTemplate', 'imageField', 'badgeField', 'itemLabel', 'referencedBy']],
      ['CmsSingleForm', 'Formulario de un objeto.', ['rootKey', 'fields']],
      ['CmsCategoryTree', 'Árbol de categorías: alta, renombre, mover, filtros principales, contadores.', ['treeKey', 'filtersKey', 'cascade', 'onDelete']],
      ['CmsTemporalList / CmsTemporalRow', 'Vistas por estado temporal y extensión de plazos.', ['lifetime', 'temporal', 'view.filter.temporal', 'capabilities.temporalEndpoints']],
      ['CmsEntryEditorModal', 'Panel lateral de edición de un ítem.', ['fields', 'entryLabel']],
      ['Widgets de campo', 'Un widget por tipo de campo.', ['fields[].type', 'fields[].*']],
      ['CmsImagePickerModal', 'Biblioteca de imágenes, "solo este ítem" y backfill de variantes.', ['images.variants', 'site.imagePrefix', 'site.imageUrls']],
      ['Optimizador de imágenes', 'WebP/AVIF en el navegador antes de subir.', ['images.optimizeImages', 'fields[].optimizeImages']],
      ['Quitar fondo', 'En el navegador o en el servidor.', ['images.removeBackground', 'fields[].removeBackground']],
      ['CmsDeployModal', 'Estado y disparo del deploy.', ['site.labels.deploy*']],
      ['CmsConfirmDialog / CmsToasts', 'Confirmaciones y avisos del panel.', ['site.labels']],
      ['CmsExtensionHost', 'Monta una extensión del sitio.', ['type:"extension"', 'extension', 'options', 'usesSave', 'count', 'searchable']],
    ].map(([component, does, keys]) => ({ component, description: does, keys })),
  };
  return root;
}

export function serializeSchema() {
  return `${JSON.stringify(buildSchema(), null, 2)}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  fs.writeFileSync(out, serializeSchema());
  process.stdout.write(`Escrito ${path.relative(process.cwd(), out)}\n`);
}
