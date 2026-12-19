// Lets tsx run the same Vite ?raw imports that the server bundle understands.
const { readFileSync } = require('node:fs');
const { registerHooks } = require('node:module');
const { fileURLToPath } = require('node:url');

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('?raw')) return nextLoad(url, context);
    const path = fileURLToPath(url.slice(0, -4));
    return { format: 'module', source: `export default ${JSON.stringify(readFileSync(path, 'utf8'))}`, shortCircuit: true };
  },
});
