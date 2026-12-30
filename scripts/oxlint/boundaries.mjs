const propertyName = (node) => node.computed ? node.property.value : node.property.name;
const runtimeImport = (node) => node.importKind !== 'type' && node.exportKind !== 'type' &&
  (!node.specifiers?.length || node.specifiers.some((item) => item.importKind !== 'type' && item.exportKind !== 'type'));

export default {
  meta: {type: 'problem', schema: []},
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    const ui = /(?:^|\/)src\/(?:components|pages|hooks|stores)\//.test(file);
    const story = file.includes('/components/popupSandbox/stories/');
    const registry = file.endsWith('/helpers/hotRegistry.ts');
    const stream = file.endsWith('/lib/calls/helpers/getStream.ts');
    const report = (node, message) => context.report({node, message});

    function checkImport(node) {
      const path = node.source?.value;
      if(!path) return;
      if(/^react(?:-dom)?(?:\/|$)/.test(path)) {
        report(node, 'Use solid-js or solid-js/web and Solid signals.');
      }
      if(!runtimeImport(node)) return;
      if(registry) report(node, 'Keep hotRegistry self-contained. Move dependencies to hotModule.');
      if(story && node.type !== 'ImportExpression' && /(?:^|\/|@components\/)popups\//.test(path) &&
        !(file.endsWith('/stories/confirmations.ts') && path === '@components/popups/peer')) {
        report(node, 'Load the popup with await import() inside the story’s open(ctx).');
      }
    }

    function checkBinding(node, name) {
      if(ui && /^invokeApi(?!Args$)/.test(name)) {
        report(node, 'Call a domain method on the appropriate app manager. Put the RPC in src/lib/appManagers/.');
      }
      if(!stream && name === 'getUserMedia') {
        report(node, 'Acquire the selected devices through getStream from @lib/calls/helpers/getStream.');
      }
    }

    return {
      ObjectPattern(node) {
        for(const prop of node.properties) {
          if(prop.type === 'Property') checkBinding(prop, prop.computed ? prop.key.value : prop.key.name ?? prop.key.value);
        }
      },
      ImportDeclaration: checkImport,
      ImportExpression: checkImport,
      ExportNamedDeclaration: checkImport,
      ExportAllDeclaration: checkImport,
      CallExpression(node) {
        const callee = node.callee;
        const name = callee.type === 'MemberExpression' ? propertyName(callee) : callee.name;
        if(callee.type !== 'MemberExpression') checkBinding(node, name);
        if(registry && /^(setTimeout|setInterval|requestAnimationFrame)$/.test(name)) {
          const parent = node.parent.parent;
          const test = parent.type === 'IfStatement' && parent.test;
          if(test?.operator === '===' && test.left.operator === 'typeof' &&
            test.left.argument.name === name && test.right.value === 'function' && parent.alternate) return;
          report(node, 'Move scheduling out of hotRegistry into a page-side hotEffect.');
        }
      },
      MemberExpression(node) {
        const name = propertyName(node);
        if(name !== 'getUserMedia' || ['CallExpression', 'VariableDeclarator', 'AssignmentExpression', 'TaggedTemplateExpression'].includes(node.parent.type) ||
          (node.parent.type === 'MemberExpression' && ['bind', 'apply', 'call'].includes(propertyName(node.parent)))) {
          checkBinding(node, name);
        }
        if(registry && name === 'hot' && node.object.type === 'MetaProperty') {
          report(node, 'Pass import.meta.hot to a page-side helper in hotModule.');
        }
      }
    };
  }
};
