// Lets Node (>= 22.18, native type stripping) run the TypeScript sources unchanged:
// `import './util.js'` in .ts files is resolved to util.ts.
import { register } from 'node:module';
register('./resolve-hooks.mjs', import.meta.url);
