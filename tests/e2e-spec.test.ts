import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const e2eDir = join(repoRoot, "e2e");

const BROWSER_GLOBALS = new Set([
  "Array",
  "Boolean",
  "Date",
  "Error",
  "Headers",
  "JSON",
  "Map",
  "Math",
  "Number",
  "Object",
  "Promise",
  "RegExp",
  "Request",
  "Response",
  "Set",
  "String",
  "URL",
  "URLSearchParams",
  "clearTimeout",
  "console",
  "crypto",
  "decodeURIComponent",
  "document",
  "encodeURIComponent",
  "fetch",
  "globalThis",
  "location",
  "localStorage",
  "navigator",
  "performance",
  "sessionStorage",
  "setTimeout",
  "undefined",
  "window",
]);

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) {
    return [name.text];
  }
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : bindingNames(element.name),
  );
}

function collectLocalBindings(callback: ts.FunctionLikeDeclaration): Set<string> {
  const names = new Set<string>();
  for (const parameter of callback.parameters) {
    for (const name of bindingNames(parameter.name)) {
      names.add(name);
    }
  }

  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node)
    ) {
      if (node.name !== undefined) {
        for (const name of bindingNames(node.name)) {
          names.add(name);
        }
      }
    }
    if (ts.isCatchClause(node) && node.variableDeclaration !== undefined) {
      for (const name of bindingNames(node.variableDeclaration.name)) {
        names.add(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(callback, visit);
  return names;
}

function collectFreeIdentifiers(
  callback: ts.FunctionLikeDeclaration,
): string[] {
  const localNames = collectLocalBindings(callback);
  const free = new Set<string>();

  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) {
      return;
    }
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const isPropertyName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node);
      const isDeclarationName =
        (ts.isVariableDeclaration(parent) ||
          ts.isParameter(parent) ||
          ts.isFunctionDeclaration(parent) ||
          ts.isClassDeclaration(parent) ||
          ts.isBindingElement(parent)) &&
        parent.name === node;
      const isBindingProperty =
        ts.isBindingElement(parent) && parent.propertyName === node;
      if (!isPropertyName && !isDeclarationName && !isBindingProperty && !localNames.has(node.text)) {
        free.add(node.text);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(callback, visit);
  return [...free].sort();
}

describe("Playwright E2E browser callbacks", () => {
  it("passes Node constants into page.evaluate instead of closing over them", () => {
    const files = readdirSync(e2eDir).filter((name) => name.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    let evaluateCallbacks = 0;

    for (const file of files) {
      const filePath = join(e2eDir, file);
      const sourceText = readFileSync(filePath, "utf8");
      const sourceFile = ts.createSourceFile(
        filePath,
        sourceText,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
      );

      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "evaluate"
        ) {
          const callback = node.arguments[0];
          if (
            callback !== undefined &&
            (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
          ) {
            evaluateCallbacks += 1;
            const free = collectFreeIdentifiers(callback).filter(
              (name) => !BROWSER_GLOBALS.has(name),
            );
            if (free.length > 0) {
              const line =
                sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
              violations.push(`${file}:${line} free identifier(s): ${free.join(", ")}`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }

    expect(evaluateCallbacks).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });
});
