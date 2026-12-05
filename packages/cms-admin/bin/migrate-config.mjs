#!/usr/bin/env node
// Convierte un gammacms.config.json v1 (o v2 incompleto) a v2 completo y validado.
//
//   cms-admin migrate-config <entrada.json> [salida.json] [--site-id <id>] [--slug nombre=slug] [--force] [--check]
//
// Sin `salida` escribe el JSON a stdout (los avisos van a stderr). Nunca pisa el original: si `salida`
// es el mismo archivo que la entrada, o ya existe, hace falta `--force` (y aun así la entrada solo se
// pisa con `--force` explícito). `--check` solo valida e informa, sin escribir.
//
// Requiere Node >= 22.18 (ejecuta los .ts del paquete con la transformación de tipos nativa) y correrse desde una
// copia del repo: Node no transforma .ts dentro de node_modules.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const USAGE = `Uso: cms-admin migrate-config <entrada.json> [salida.json] [--site-id <id>] [--slug nombre=slug] [--force] [--check]

  entrada.json     gammacms.config.json v1 (o v2 incompleto)
  salida.json      archivo a escribir; sin él, imprime en stdout
  --site-id <id>   site.id a usar si la config v1 no lo trae (por defecto se deriva de site.name)
  --force          permite sobrescribir un archivo existente
  --check          valida e informa sin escribir nada
  --slug nombre=slug  cambia el slug (y la URL /admin/cms/<slug>) de la pestaña "nombre"; se puede repetir
`;

export async function main(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  const args = [];
  const opts = { force: false, check: false, siteId: undefined, slugs: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') opts.force = true;
    else if (a === '--check') opts.check = true;
    else if (a === '--site-id') opts.siteId = argv[++i];
    else if (a === '--slug') {
      const [from, to] = String(argv[++i] ?? '').split('=');
      if (!from || !to) {
        io.stderr.write(`--slug necesita la forma nombre=slug.

${USAGE}`);
        return 2;
      }
      opts.slugs[from] = to;
    }
    else if (a === '-h' || a === '--help') return void io.stdout.write(USAGE);
    else if (a.startsWith('--')) {
      io.stderr.write(`Opción desconocida: ${a}\n\n${USAGE}`);
      return 2;
    } else args.push(a);
  }
  if (args.length < 1 || args.length > 2) {
    io.stderr.write(USAGE);
    return 2;
  }
  const [inputPath, outputPath] = args;

  let lib;
  try {
    lib = await import(pathToFileURL(path.resolve(import.meta.dirname, '../src/config/index.ts')).href);
  } catch (e) {
    io.stderr.write(`No se pudo cargar la librería de configuración (¿Node >= 22.18? ¿se corrió desde node_modules? Usala desde una copia del repo): ${e.message}\n`);
    return 1;
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  } catch (e) {
    io.stderr.write(`No se pudo leer ${inputPath}: ${e.message}\n`);
    return 1;
  }

  let result;
  try {
    result = lib.normalizeConfig(raw, { siteId: opts.siteId });
  } catch (e) {
    io.stderr.write(`${e.message}\n`);
    return 1;
  }
  // Todos los renombres se resuelven contra los slugs originales, en una sola pasada (sirve para cadenas e intercambios).
  const rename = (slug) => (Object.hasOwn(opts.slugs, slug) ? opts.slugs[slug] : slug);
  const renameSource = (src) => {
    if (typeof src !== 'string' || !src.startsWith('collection.')) return src;
    const [slug, ...rest] = src.slice(11).split('.');
    return ['collection', rename(slug), ...rest].join('.');
  };
  const renameSources = (v) => (Array.isArray(v) ? v.map(renameSource) : renameSource(v));
  const renamed = new Set(result.config.tabs.map((t) => t.slug).filter((slug) => Object.hasOwn(opts.slugs, slug)));
  for (const t of result.config.tabs) {
    if (t.type === 'view' && t.of) t.of = rename(t.of);
    if (t.type === 'category_tree') for (const c of t.cascade ?? []) c.tab = rename(c.tab);
    for (const r of t.referencedBy ?? []) r.tab = rename(r.tab);
    for (const f of [...(t.fields ?? []), ...(t.sections ?? []).flatMap((sec) => sec.fields ?? [])]) {
      if (f.optionsSource !== undefined) f.optionsSource = renameSources(f.optionsSource);
      if (f.suggestionsSource !== undefined) f.suggestionsSource = renameSources(f.suggestionsSource);
    }
    t.slug = rename(t.slug);
  }
  for (const from of Object.keys(opts.slugs)) {
    if (!renamed.has(from)) io.stderr.write(`aviso: --slug ${from}=${opts.slugs[from]}: no hay una pestaña "${from}".
`);
  }
  const validation = lib.validateConfig(result.config);
  const all = [...result.warnings, ...validation.issues];
  for (const issue of all) io.stderr.write(`${lib.formatIssue(issue)}\n`);
  io.stderr.write(
    `${result.migrated ? 'v1 -> v2' : 'v2'}: ${result.config.tabs.length} pestañas, ${validation.errors.length} errores, ${all.length - validation.errors.length} avisos.\n`,
  );
  if (!validation.valid) {
    io.stderr.write('La config resultante no es válida: corregí los errores de arriba (no se escribió nada).\n');
    return 1;
  }
  if (opts.check) return 0;

  const json = `${JSON.stringify(result.config, null, 2)}\n`;
  if (!outputPath) {
    io.stdout.write(json);
    return 0;
  }
  const same = path.resolve(outputPath) === path.resolve(inputPath);
  if ((same || fs.existsSync(outputPath)) && !opts.force) {
    io.stderr.write(`${outputPath} ya existe${same ? ' y es la entrada' : ''}: usá --force para sobrescribirlo.\n`);
    return 1;
  }
  fs.writeFileSync(outputPath, json);
  io.stderr.write(`Escrito ${outputPath}\n`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const code = await main(process.argv.slice(2));
  process.exitCode = typeof code === 'number' ? code : 0;
}
