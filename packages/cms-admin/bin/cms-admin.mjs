#!/usr/bin/env node
// Punto de entrada de la CLI: `cms-admin <comando> ...`
import { main as migrateConfig } from './migrate-config.mjs';

const [command, ...rest] = process.argv.slice(2);
const commands = { 'migrate-config': migrateConfig };

if (!command || !commands[command]) {
  process.stderr.write(`Uso: cms-admin <comando>\n\nComandos:\n  migrate-config   convierte gammacms.config.json v1 a v2\n`);
  process.exitCode = command ? 2 : 0;
} else {
  const code = await commands[command](rest);
  process.exitCode = typeof code === 'number' ? code : 0;
}
