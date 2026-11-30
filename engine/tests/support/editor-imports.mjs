// Resolve browser-served shared modules when importing the actual editor in Node/JSDOM tests.
import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('/__studio/client/')) {
      return nextResolve(new URL('../../client/' + specifier.slice('/__studio/client/'.length), import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});
