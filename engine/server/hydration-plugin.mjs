import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { THEME_ROOT } from './config.mjs';

// Dev-only route decoration after TanStack's route splitting. Do not edit
// generated route files, fork router internals, or use arbitrary hydration delays.
export function studioHydrationPlugin() {
  const require = createRequire(path.join(THEME_ROOT, 'package.json'));
  const ts = require('typescript');
  const routeRoot = path.join(THEME_ROOT, 'app', 'routes') + path.sep;
  const adapter = fileURLToPath(new URL('../client/router-lifecycle.js', import.meta.url));
  return {
    name: 'shiboub-studio:page-hydration',
    enforce: 'post',
    apply: 'serve',
    transform(code, id) {
      const file = id.split('?')[0];
      const isRoute = file.startsWith(routeRoot)
        || file.includes('/@salla.sa/twilight-theme-engine/.twilight/');
      if (!isRoute || !/\.[jt]sx?(?:\?|$)/.test(id)) return null;
      const source = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const edits = [];
      const visit = (node) => {
        if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'component') {
          const call = node.parent?.parent;
          const factory = call && ts.isCallExpression(call) ? call.expression : null;
          if (factory && ts.isCallExpression(factory) && factory.expression.getText(source) === 'createFileRoute'
            && factory.arguments[0] && ts.isStringLiteral(factory.arguments[0])) {
            const routeId = factory.arguments[0].text;
            edits.push({ start: node.initializer.getStart(source), end: node.initializer.end, routeId });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      if (!edits.length) return null;
      let result = code;
      for (const edit of edits.sort((a, b) => b.start - a.start)) {
        result = result.slice(0, edit.start)
          + `__withStudioPageHydration(${result.slice(edit.start, edit.end)}, ${JSON.stringify(edit.routeId)})`
          + result.slice(edit.end);
      }
      return { code: `import { withStudioPageHydration as __withStudioPageHydration } from ${JSON.stringify(adapter)};\n${result}`, map: null };
    },
  };
}
