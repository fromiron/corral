# Call-site fixtures

The [protocol test](../../protocol.rs) compares `FileRecord.calls` with
`<lang>/expected.json` for each `<lang>/sample.<ext>`. Define the expected
calls from the language rules below, independently of extractor output.

`tsx/` is a TypeScript graph-language file parsed with the TSX grammar
(`.tsx`). That is the 25th fixture for 24 extraction languages.

## Shared scenario

Where the language can express the construct, the sample contains:

| Role | Typical shape | Expected |
| --- | --- | --- |
| Top-level plain call | `plain()` | `kind: call`, `inSymbol: ""` when the call is not inside an outline symbol |
| Call in a function | `inner()` in `run` | `inSymbol: "run"` |
| Nested argument | `nest(leaf(1))` | both `nest` and `leaf` |
| Chain | `a.b().c()` | `b` receives `a` and `c` receives `a.b()` |
| Class method | `helper()` in `act` | `inSymbol: "act"` (method name, not the class) |
| Method with receiver | `this.ping()` / `self.ping()` / … | `kind: method`, `recv` = receiver source text |
| Instantiation | `new Widget()` or the language's form | see constructor table |
| Negatives | `hidden()` in a comment **and** a string | absent from `expected.json` |
| Column pin | `"μ"` (U+03BC) earlier on a call line | character columns, not bytes |

The [helper](../../../src/calls.rs) sends a v2 tuple
`[name, line, col, kind, recv, inSymbol]` for each call in `(line, col)` order.
The test converts it to the readable object in `expected.json`. It maps
`0/1/2` to `call/method/new` and omits an empty `recv`. Receiver whitespace
collapses to single spaces. A receiver over 64 characters becomes the first
63 characters plus `…`.

`name` is the last identifier segment. Lines start at 1. Columns start at 0
and count Unicode scalars. The test derives the exclusive `endCol` by adding
the length of `name` to `col`.

`inSymbol` is the **simple name** of the innermost enclosing FileRecord
outline symbol by **span containment**, with no exceptions (decorator call
syntax included as calls; their `inSymbol` is whichever outline span actually
covers them). It is not a qualified path (`act`, never `Widget.act`). Graph
extraction drops fields, imports, and similar non-symbols; a call in a Java
field initializer is therefore inside the class, not `""`. A call inside a
JS/TS `const`/`let`/`var` initializer is inside that binding (`const view =`
→ `inSymbol: "view"`).

## Constructor / instantiation

| Syntax | `name` | `kind` | `recv` |
| --- | --- | --- | --- |
| `new Widget()` (JS/TS/TSX/Java/C#/PHP/C++/Dart/Scala/Solidity) | `Widget` | `new` | omitted |
| `Widget()` Python / Kotlin / Swift / R | `Widget` | `call` | omitted |
| `Widget::new()` Rust | `new` | `method` | `Widget` |
| `Widget.new()` Ruby / Lua / Elixir | `new` | `method` | `Widget` |
| `Widget.init()` Zig | `init` | `method` | `Widget` |
| `new(Widget)` Go builtin | `new` | `call` | omitted |
| `[Widget new]` ObjC | `new` | `method` | `Widget` |
| `Widget 1` Haskell data constructor | `Widget` | `call` | omitted |

Kotlin/Swift/Python bare type call is `call` per contract, not `new`.

## Regenerate expected calls

After changing a sample, update the matching source lines and call rules in
[`_gen_expected.mjs`](_gen_expected.mjs). Run this from the repository root.

```sh
node packages/code-intelligence/helper/tests/fixtures/calls/_gen_expected.mjs
```

The generator rewrites each language's `expected.json`. Review the changes
before accepting them. It counts Unicode scalars with `[...line]`, so `μ`
advances the column by one even though it takes two UTF-8 bytes.

## Per-language decisions

### javascript / typescript / tsx

Full matrix. `new Widget()` is `kind: new`. Object/class method **definitions**
(`b() { return this; }`) are not calls. TSX `{seed()}` inside JSX is a call;
`<span>` / JSX tags are **not** calls (not `call_expression` / `new`).
No `@foo()` decorator: `node --check` would reject it on `.js`.

JS/TS outline **does** emit `const`/`let`/`var` bindings. Expression-statement
calls (`plain();`, `new Widget();`) stay `inSymbol: ""`. A call in a binding
initializer is inside that binding: TSX `{seed()}` in
`const view = <span …>{seed()}</span>` has `inSymbol: "view"`. JSX tags
(`<span>`, `<Widget />`) are not calls.

### python

`Widget()` is `kind: call`. `@deco()` is a decorator **call** (call syntax is
included; `inSymbol` follows span containment — here `""`, outside `run`'s
outline span). Bare `@deco` is not present. `self.ping()` recv `self`.

### go

No `new T` constructor syntax. Instantiation is the builtin `new(Widget)`:
`name: new`, `kind: call`. Composite literals `Chain{}` are not calls.
Package-level `var g = plain()` has `inSymbol: ""` (var specs are not graph
symbols). Method recv on `act` is `w` (`w.ping()`).

### rust

No file-level expression statements. File-scope call is
`const T: i32 = plain()` with `inSymbol: "T"` (const items **are** symbols).
`println!` is `name: println`, `kind: call` (no `!`). `Widget::new()` is
`name: new`, `kind: method`, recv `Widget`. `#![allow(...)]` is not a call.

### java

No package-level statements. `plain()` lives in a static field initializer
(`inSymbol: "Widget"`; fields are not symbols). `new Widget()` is `kind: new`
inside `run`. Filename is `sample.java` with non-public classes.

### kotlin

Top-level `val g = plain()` is `inSymbol: ""` (properties are not graph
symbols). `Widget()` is `kind: call`.

### csharp

Top-level statements + local function `run` + class `Widget`.
`new Widget()` is `kind: new`.

### ruby

`Widget.new()` is `name: new`, `kind: method`, recv `Widget` — not `kind: new`
(`new X` is invalid Ruby). Calls use parentheses so they are unambiguous.

### php

Chain is `$a->b()->c()` with recv `$a` and `$a->b()`. Method recv is `$this`.
`new Widget()` is `kind: new`.

### swift

Top-level `plain()`. `Widget()` is `kind: call`. recv `self`.

### c

The C sample covers nested `nest(leaf(1))`, file-scope `int g = plain()`
and a call inside `seed_line`. It uses `μ` in a string. The fixture has no
class methods, receiver chains or `new T` expressions.

### cpp

`new Widget()` is `kind: new`. `this->ping()` recv `this` (source text `this`,
not `this->`). Chain `a.b().c()`. File-scope `int g = plain()` is `inSymbol: ""`.

### objc

C calls plus message sends. `[self ping]` recv `self`. Chain `[[a b] c]`:
`b` recv `a`, `c` recv `[a b]`. `[Widget new]` is `kind: method` (not `new X`).
Selector is a single segment (`ping`, `new`, `b`, `c`).

### scala

Scala 3 top-level. `new Widget()` is `kind: new`.

### bash

The [Bash rule](../../../rules/calls/bash.yml) counts named commands,
including functions, external programs and builtins, as `call`. It excludes
the null command `:` in `{ :; }`. The sample uses functions only.
`nest "$(leaf)"` emits both `nest` and `leaf`.

### lua

Dot-chain `a.b().c()` matches the contract recv `a.b()`. Colon method
`self:ping()` recv `self`. `Widget.new()` is `kind: method`. `require` is
omitted so import-calls are not mixed in.

### dart

Library-level `var g = plain()` (`inSymbol: ""`). Instantiation uses the
`new` keyword (`new Widget()`, `kind: new`) so it is distinct from a bare
function call.

### elixir

**Declaration macros are not calls in this golden:** `defmodule` / `def` /
`defp` / `defstruct` / `import` / `alias` / `require` / `use` are Elixir
call-nodes but they are the outline declarations, not call-sites. Expected
holds expression-level calls only (`plain()`, `inner()`, `a.b().c()`,
`Foo.ping()`, `Widget.new()`, `seed()`). `%Widget{}` is a struct literal, not
a call; construction is `Widget.new()` (`kind: method`).

### zig

No runtime statements at container scope. File-scope call is
`comptime { plain(); }` with `inSymbol: ""` (comptime blocks are not
symbols). Instantiation is `Widget.init()` (`kind: method`). `Widget{}` is a
struct literal, not a call. `@import` / other `@` builtins are omitted.

### r

`.` is part of identifiers, so chain/method use `$`: `a$b()$c()` recv `a` and
`a$b()`; `self$ping()` recv `self`. Outline only extracts `name <- function`,
so a top-level `act <- function` stands in for an R6 or S3 method. `Widget()` is
`kind: call`. `invisible(NULL)` in stub bodies is a genuine `call` named
`invisible` (no builtin exclusion outside bash `:`).

### solidity

No file-level statements. `plain()` is a contract state initializer
(`inSymbol: "Widget"`). `new Chain()` is `kind: new`. `this.ping()` recv
`this`. `μ` is in a string (Solidity identifiers are ASCII).

### haskell

The [Haskell rules](../../../rules/calls/haskell.yml) count the head
identifier of a function application once and exclude operator expressions.
`nest (leaf x)` emits `nest` and `leaf`. Qualified `Foo.bar x` is `name: bar`,
`kind: method`, recv `Foo`. Data constructor `Widget 1` is `kind: call`.
**No** JS-style `a.b().c()` (`.` is module qualification / composition).
**No** file-level expression: a module is a list of declarations, so the
nearest “top-level” call is `top = plain 1` with `inSymbol: "top"`.
Class-method body is the instance `act n = helper n` (`inSymbol: "act"`).

### hcl

Per contract: expression functions (`file`, `lookup`, `format`). Nested
`file(lookup(...))` emits both. **No** methods, `new`, JS-style chains, or
class methods. Everything lives in a block:

- `file(...)` in `locals` → `inSymbol: "locals"`
- `lookup(...)` in `variable "run"` → `inSymbol: "run"`
- nested + `format` in `resource "aws_instance" "web"` → `inSymbol: "aws_instance.web"`

`μ` is in the interpolation string on the `format` line.
