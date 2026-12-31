"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const textmate = require("vscode-textmate");
const oniguruma = require("vscode-oniguruma");
let grammar;

test.before(async () => {
  const wasm = fs.readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm"));
  await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
  const grammarPath = path.join(__dirname, "../syntaxes/sage.tmLanguage.json");
  const registry = new textmate.Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
      createOnigString: (text) => new oniguruma.OnigString(text)
    }),
    loadGrammar: async (scope) => scope === "source.sg"
      ? textmate.parseRawGrammar(fs.readFileSync(grammarPath, "utf8"), grammarPath)
      : null
  });
  grammar = await registry.loadGrammar("source.sg");
  assert.ok(grammar);
});

function scopesAt(line, needle) {
  const offset = line.indexOf(needle);
  assert.notEqual(offset, -1);
  return grammar.tokenizeLine(line, textmate.INITIAL).tokens
    .find((token) => token.startIndex <= offset && token.endIndex > offset).scopes;
}

test("tokenizes imported module names with the real VS Code regex engine", () => {
  assert.ok(scopesAt("use console;", "console").includes("entity.name.namespace.sage"));
});

test("highlights an explicit mutable borrow", () => {
  const line = "func update(value: &mut Counter): none";
  assert.ok(scopesAt(line, "&").includes("keyword.operator.borrow.sage"));
  assert.ok(scopesAt(line, "mut").includes("storage.modifier.borrow.sage"));
});

test("tokenizes borrowed local bindings and their initializers", () => {
  const line = "var view: &mut Counter = &mut owner;";
  const tokens = grammar.tokenizeLine(line, textmate.INITIAL).tokens;
  assert.equal(tokens.filter((token) => token.scopes.includes("keyword.operator.borrow.sage")).length, 2);
  assert.equal(tokens.filter((token) => token.scopes.includes("storage.modifier.borrow.sage")).length, 2);
  assert.ok(scopesAt(line, "view").includes("variable.other.sage"));
});

test("keeps mut contextual and distinguishes logical and from borrowing", () => {
  assert.ok(scopesAt("var mut: i32 = 1;", "mut").includes("variable.other.sage"));
  assert.ok(!scopesAt("var both: b8 = true && false;", "&&").includes("keyword.operator.borrow.sage"));
});

test("does not parse borrowing inside strings and comments", () => {
  assert.ok(scopesAt('var text: str = "&mut value";', "&").includes("string.quoted.double.sage"));
  assert.ok(scopesAt("// &mut value", "&").includes("comment.line.double-slash.sage"));
});

test("highlights nested ternaries without treating namespace or type colons as operators", () => {
  const line = "var x: i32 = ready ? active ? math::one() : 2 : 3;";
  const operator = "keyword.operator.conditional.sage";
  const tokens = grammar.tokenizeLine(line, textmate.INITIAL).tokens;
  assert.deepEqual(tokens.filter((token) => token.scopes.includes(operator))
    .map((token) => line.slice(token.startIndex, token.endIndex)), ["?", "?", ":", ":"]);
  assert.ok(scopesAt(line, "math").includes("entity.name.namespace.sage"));
});

test("highlights multiline and interpolated ternaries but leaves format colons alone", () => {
  const operator = "keyword.operator.conditional.sage";
  const start = grammar.tokenizeLine("var x: i32 = ready ?", textmate.INITIAL);
  const tail = "  math::one() : 2;";
  const end = grammar.tokenizeLine(tail, start.ruleStack);
  assert.deepEqual(end.tokens.filter((token) => token.scopes.includes(operator))
    .map((token) => tail.slice(token.startIndex, token.endIndex)), [":"]);
  const interpolation = '$"{ready ? 1 : 2:03d}"';
  const tokens = grammar.tokenizeLine(interpolation, textmate.INITIAL).tokens;
  assert.deepEqual(tokens.filter((token) => token.scopes.includes(operator))
    .map((token) => token.startIndex), [interpolation.indexOf("?"), interpolation.indexOf(":")]);
  assert.ok(!scopesAt("// ready ? 1 : 2", "?").includes(operator));
  assert.ok(!scopesAt('var msg: str = "ready ? 1 : 2";', "?").includes(operator));
});

test("highlights a contextual native resource declaration", () => {
  const line = "resource OwnedFile: FILE* drop fclose;";
  assert.ok(scopesAt(line, "resource").includes("keyword.other.resource.sage"));
  assert.ok(scopesAt(line, "OwnedFile").includes("entity.name.type.resource.sage"));
  assert.ok(scopesAt(line, "FILE").includes("entity.name.type.native.sage"));
  assert.ok(scopesAt(line, "drop").includes("keyword.other.resource.sage"));
  assert.ok(scopesAt(line, "fclose").includes("entity.name.function.destructor.sage"));
});

test("highlights safe resource presence queries", () => {
  assert.ok(scopesAt("var empty: b8 = owner == null;", "null").includes("constant.language.sage"));
  assert.ok(scopesAt("var present: b8 = null != owner;", "owner").includes("variable.other.sage"));
});

test("keeps resource declaration scopes across lines and ends at the semicolon", () => {
  let state = textmate.INITIAL;
  const lines = ["resource OwnedFile:", "    FILE*", "    drop", "    fclose;", "var drop: i32 = 1;"];
  const tokens = lines.map((line) => {
    const result = grammar.tokenizeLine(line, state);
    state = result.ruleStack;
    return result.tokens;
  });
  assert.ok(tokens[1].some((token) => token.scopes.includes("entity.name.type.native.sage")));
  assert.ok(tokens[2].some((token) => token.scopes.includes("keyword.other.resource.sage")));
  assert.ok(tokens[3].some((token) => token.scopes.includes("entity.name.function.destructor.sage")));
  assert.ok(!tokens[4].some((token) => token.scopes.includes("meta.declaration.resource.sage")));
});

test("keeps resource words ordinary outside declarations and ignores quoted or commented declarations", () => {
  assert.ok(scopesAt("var resource: i32 = 1;", "resource").includes("variable.other.sage"));
  assert.ok(scopesAt("var drop: i32 = 1;", "drop").includes("variable.other.sage"));
  assert.ok(scopesAt('var text: str = "resource OwnedFile: FILE* drop fclose;";', "resource").includes("string.quoted.double.sage"));
  assert.ok(scopesAt("// resource OwnedFile: FILE* drop fclose;", "resource").includes("comment.line.double-slash.sage"));
});

test("highlights contextual C++ interop declarations", () => {
  const block = 'extern cpp geo("counter.hpp") {';
  assert.ok(scopesAt(block, "extern").includes("keyword.other.sage"));
  assert.ok(scopesAt(block, "cpp").includes("storage.modifier.cpp.sage"));
  assert.ok(scopesAt(block, "geo").includes("entity.name.namespace.sage"));
  const handle = "class Counter = demo::Counter;";
  assert.ok(scopesAt(handle, "class").includes("keyword.other.class.sage"));
  assert.ok(scopesAt(handle, "Counter").includes("entity.name.type.class.sage"));
  assert.ok(scopesAt(handle, "demo").includes("entity.name.namespace.sage"));
  assert.ok(scopesAt('source "counter.cpp";', "source").includes("keyword.other.source.sage"));
  assert.ok(scopesAt("func create(start: c_int): Counter* = new;", "new").includes("keyword.control.sage"));
});

test("keeps C++ interop words ordinary outside their declarations", () => {
  assert.ok(!scopesAt('extern cpp("stdlib.h") {', "cpp").includes("storage.modifier.cpp.sage"));
  assert.ok(scopesAt("var class: i32 = 1;", "class").includes("variable.other.sage"));
  assert.ok(scopesAt("var source: i32 = 1;", "source").includes("variable.other.sage"));
  assert.ok(scopesAt('var text: str = "source x";', "source").includes("string.quoted.double.sage"));
});
