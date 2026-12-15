// In its own JSContext. Only the transpiled source crosses into the program.
(code) => {
  const source = ts.createSourceFile(
    "program.ts",
    code,
    ts.ScriptTarget.Latest,
    true,
  );
  const bindings = new Set();
  function bind(name) {
    if (ts.isIdentifier(name)) bindings.add(name.text);
    else for (const entry of name.elements) if (entry.name) bind(entry.name);
  }
  for (const statement of source.statements) {
    if (
      ts.isImportDeclaration(statement) ||
      ts.isExportDeclaration(statement) ||
      ts.isReturnStatement(statement) ||
      statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      throw Error(
        "Use top-level statements without imports, exports or return. Use inspect(value) for output.",
      );
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations)
        bind(declaration.name);
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name
    ) {
      bind(statement.name);
    }
  }
  const result = ts.transpileModule(code, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
    reportDiagnostics: true,
  });
  if (result.diagnostics.length)
    throw Error(
      ts.flattenDiagnosticMessageText(result.diagnostics[0].messageText, "\n"),
    );
  const save = Array.from(bindings, (name) => {
    if (["cua", "inspect", "globalThis", "console"].includes(name))
      throw Error(`${name} is reserved`);
    const param = name === "value" ? "next" : "value";
    return `Object.defineProperty(globalThis, ${JSON.stringify(name)}, { configurable:true, get:()=>${name}, set:${param}=>{ ${name}=${param}; } });`;
  });
  return `(async () => { "use strict";\n${result.outputText}\n${save.join("\n")}\n})()`;
};
