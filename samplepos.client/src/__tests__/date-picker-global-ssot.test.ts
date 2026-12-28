import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const root = resolve(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path);
    if (!/\.(tsx|ts|jsx|js)$/.test(entry.name)) return [];
    if (/\.(test|spec)\./.test(entry.name)) return [];
    return [path];
  });
}

function audit() {
  const violations: string[] = [];
  let sharedUsages = 0;
  const consumers = new Set<string>();

  for (const file of sourceFiles(root)) {
    const name = relative(root, file).replace(/\\/g, '/');
    const text = readFileSync(file, 'utf8');
    // Skip files that cannot contain a date control or a calendar import.
    if (!/(DatePicker|DateTimePicker|YearPicker|[Yy]ear|react-day-picker|react-datepicker|react-calendar|@fullcalendar|flatpickr|['"`](date|datetime-local|month|week)['"`])/.test(text)) {
      continue;
    }
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const report = (node: ts.Node, message: string) => {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      violations.push(`${name}:${line}: ${message}`);
    };

    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const source = node.moduleSpecifier.text;
        if (
          /^(react-day-picker|react-datepicker|react-calendar|@fullcalendar\/.*|flatpickr)(\/|$)/.test(source) &&
          name !== 'components/ui/date-picker.tsx'
        ) {
          report(node, `Calendar library imported outside shared DatePicker: ${source}`);
        }
        if (node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
          const bindings = node.importClause!.namedBindings as ts.NamedImports;
          for (const binding of bindings.elements) {
            const imported = (binding.propertyName ?? binding.name).text;
            if (
              ['DatePicker', 'DateTimePicker', 'YearPicker'].includes(imported) &&
              !/(^|\/)components\/ui\/date-picker$/.test(source) &&
              !(source.startsWith('.') && resolve(file, '..', source) === join(root, 'components/ui/date-picker'))
            ) {
              report(binding, `${imported} imported from ${source}`);
            }
          }
        }
      }

      if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
        const tag = node.tagName.getText(sf);
        if (['DatePicker', 'DateTimePicker', 'YearPicker'].includes(tag)) {
          sharedUsages++;
          consumers.add(name);
        }
        if ((tag === 'input' || tag === 'Input' || tag === 'select') && name !== 'components/ui/date-picker.tsx') {
          for (const attr of node.attributes.properties) {
            if (!ts.isJsxAttribute(attr) || attr.name.getText(sf) !== 'value' || !attr.initializer) continue;
            const value = attr.initializer.getText(sf);
            if (/^\{\s*(?:[\w]+\.)*(?:year|\w*Year)\s*\}$/.test(value)) {
              report(node, `Separate year control ${value}; use the shared YearPicker`);
            }
          }
        }
        if (tag === 'input' || tag === 'Input') {
          for (const attr of node.attributes.properties) {
            if (!ts.isJsxAttribute(attr) || attr.name.getText(sf) !== 'type' || !attr.initializer) continue;
            const type = attr.initializer.getText(sf);
            if (/(['"`])(date|datetime-local|month|week)\1/.test(type)) {
              report(node, `Separate date control ${type}; use the shared DatePicker`);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { violations, sharedUsages, consumers };
}

describe('Global shared date picker', () => {
  it('routes every date control through the shared date picker', () => {
    const result = audit();
    expect(result.violations).toEqual([]);
    expect(result.sharedUsages).toBeGreaterThan(100);
    expect(result.consumers.size).toBeGreaterThan(50);
  }, 30000);

  it('delegates generic date inputs and date ranges to the shared picker', () => {
    const read = (path: string) => readFileSync(join(root, path), 'utf8');
    expect(read('components/ui/input.tsx')).toContain('<DateInputAdapter');
    expect(read('components/ui/temp-ui-components.tsx')).toContain('<DateInputAdapter');
    expect(read('components/ui/date-input-adapter.tsx')).toContain('<DatePicker');
    expect(read('components/ui/DateRangeFilter.tsx')).toContain('<DatePicker');
    expect(read('components/DateRangeFilter.tsx')).toContain('<DatePicker');
  });
});
