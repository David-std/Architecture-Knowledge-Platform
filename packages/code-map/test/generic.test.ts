import { describe, expect, it } from "vitest";
import { genericExtractor } from "../src/generic.js";

async function read(
  sources: Record<string, string>,
  manifests: Record<string, string> = {},
) {
  const reader = genericExtractor();
  const found = await reader.extract({
    root: "/nowhere",
    files: Object.entries(sources).map(([path, text]) => ({ path, text })),
    manifests: new Map(Object.entries(manifests)),
  });
  return {
    ...found,
    reader,
    names: found.symbols.map(({ id }) => id).sort(),
    symbol: (id: string) => found.symbols.find((one) => one.id === id),
    links: found.edges
      .map(({ from, to, kind, lines }) => `${from} ${kind} ${to} ${lines}`)
      .sort(),
  };
}

describe("Go", () => {
  const sources = {
    "store/store.go": `// Package store keeps things.
package store

import "fmt"

// Store keeps the orders. It is safe.
type Store struct {
	path string
}

// Reader reads.
type Reader interface {
	Fetch(id string) string
}

const Limit = 10

// NewStore opens "func Fake() {" at a path.
func NewStore(path string) (*Store, error) {
	fmt.Println(\`func Raw() { NewStore("x") }\`)
	return &Store{path: path}, nil
}

/* func Hidden() {} */
func (s *Store) Fetch(id string) string {
	return s.join(id)
}

func (s *Store) join(id string) string { return s.path + id }
`,
    "cache/cache.go": `package cache

type Cache struct{}

func (c Cache) Fetch(id string) string { return id }
`,
    "main.go": `package main

import (
	"github.com/spf13/cobra"
	"example.com/shop/store"
	"example.com/shop/cache"
)

func main() {
	s, err := store.NewStore("a")
	s.Fetch("1")
	var c cache.Cache
	c.Fetch("2")
	unknown().Fetch("3")
	cobra.Fetch()
	_ = store.Limit
}
`,
  };
  const manifests = { "go.mod": "module example.com/shop\n\ngo 1.22\n" };

  it("finds definitions with owner, lines, signature and documentation", async () => {
    const { names, symbol, docs, libraries } = await read(sources, manifests);
    expect(names).toEqual([
      "cache/cache.go#Cache",
      "cache/cache.go#Cache.Fetch",
      "main.go#main",
      "store/store.go#Limit",
      "store/store.go#NewStore",
      "store/store.go#Reader",
      "store/store.go#Reader.Fetch",
      "store/store.go#Store",
      "store/store.go#Store.Fetch",
      "store/store.go#Store.join",
    ]);
    expect(symbol("store/store.go#Store")).toMatchObject({
      kind: "class",
      line: 7,
      end: 9,
      exported: true,
      doc: "Store keeps the orders.",
    });
    expect(symbol("store/store.go#Store.Fetch")).toMatchObject({
      kind: "method",
      owner: "store/store.go#Store",
      line: 25,
      end: 27,
      signature: "func (s *Store) Fetch(id string) string",
    });
    expect(symbol("store/store.go#Store.join")?.exported).toBe(false);
    expect(symbol("store/store.go#Reader.Fetch")?.kind).toBe("contract");
    expect(docs.get("store/store.go")).toBe("Package store keeps things.");
    expect(libraries.get("main.go")).toEqual(["github.com/spf13/cobra"]);
  });

  it("ties a method to the type of its receiver, and doubts are only counted", async () => {
    const { links, gaps } = await read(sources, manifests);
    expect(links).toEqual([
      "main.go imports cache/cache.go 6",
      "main.go imports store/store.go 5",
      "main.go#main calls cache/cache.go#Cache.Fetch 13",
      "main.go#main calls store/store.go#NewStore 10",
      "main.go#main calls store/store.go#Store.Fetch 11",
      "main.go#main uses cache/cache.go#Cache 12",
      "main.go#main uses store/store.go#Limit 16",
      "store/store.go#NewStore uses store/store.go#Store 19,21",
      "store/store.go#Store.Fetch calls store/store.go#Store.join 26",
    ]);
    expect(gaps).toEqual([
      "Go: 1 uses had several candidates, or a name too common to be sure, and were left out.",
    ]);
  });
});

describe("C#", () => {
  it("reads classes, contracts, fields and texts with code inside", async () => {
    const { names, symbol, links } = await read({
      "Orders/IStore.cs": `namespace Shop.Orders;

/// <summary>Keeps <see cref="Order"/> things. More.</summary>
public interface IStore
{
    Order Find(int id);
}

public record Order(int Id);
`,
      "Orders/Service.cs": `using Shop.Orders;
using System.Text.Json;

namespace Shop.Web
{
    [Route("orders")]
    public class Service : IStore
    {
        private readonly IStore _store;
        private const string Path = @"c:\\";

        public Service(IStore store) => _store = store;

        // Find("comment");
        [HttpGet]
        public Order Find(int id)
        {
            var text = $"found {Label(id)} {{Label(2)}}";
            return _store.Find(id);
        }

        string Label(int id) => "Label(3)";
        string Label(int id, bool wide) => Label(id);
    }

    class Other { public void Find(int id) { } }
}
`,
    });
    expect(names).toEqual([
      "Orders/IStore.cs#IStore",
      "Orders/IStore.cs#IStore.Find",
      "Orders/IStore.cs#Order",
      "Orders/Service.cs#Other",
      "Orders/Service.cs#Other.Find",
      "Orders/Service.cs#Service",
      "Orders/Service.cs#Service.Find",
      "Orders/Service.cs#Service.Label",
      "Orders/Service.cs#Service.Label@23",
      "Orders/Service.cs#Service.Path",
      "Orders/Service.cs#Service.Service",
    ]);
    expect(symbol("Orders/IStore.cs#IStore")?.doc).toBe("Keeps Order things.");
    expect(symbol("Orders/Service.cs#Service.Find")).toMatchObject({
      line: 16,
      end: 20,
      exported: true,
      signature: "public Order Find(int id)",
    });
    expect(links).toEqual(
      expect.arrayContaining([
        "Orders/Service.cs imports Orders/IStore.cs 1",
        "Orders/Service.cs#Service implements Orders/IStore.cs#IStore 7",
        "Orders/Service.cs#Service.Find implements Orders/IStore.cs#IStore.Find 16",
        "Orders/Service.cs#Service.Find calls Orders/IStore.cs#IStore.Find 19",
        "Orders/Service.cs#Service.Find calls Orders/Service.cs#Service.Label 18",
        "Orders/Service.cs#Service.Label@23 calls Orders/Service.cs#Service.Label 23",
      ]),
    );
    expect(links.join("\n")).not.toContain("Other.Find ");
  });
});

describe("C# types of one name", () => {
  it("tells them apart by how many types they take, and joins partial ones", async () => {
    const { names, links } = await read({
      "Result.cs": `namespace Shop;
#pragma warning disable CA1815
public partial class Result
#pragma warning restore CA1815
{
    public void Finish() { }
}
public partial class Result<T> { public void Collect() { } }
`,
      "Result.More.cs": `namespace Shop;
public partial class Result { public void Archive() { } }
`,
      "Use.cs": `namespace Shop;
class Use
{
    void Go(Result one, Result<int> two)
    {
        one.Archive();
        two.Collect();
        two.Finish();
        void Inner(int a) { one.Finish(); }
        Inner(1);
    }
}
`,
    });
    expect(names).toContain("Use.cs#Inner");
    expect(links.filter((link) => link.startsWith("Use.cs"))).toEqual([
      "Use.cs#Inner calls Result.cs#Result.Finish 9",
      "Use.cs#Use.Go calls Result.More.cs#Result.Archive 6",
      "Use.cs#Use.Go calls Result.cs#Result.Collect 7",
      "Use.cs#Use.Go calls Use.cs#Inner 10",
      "Use.cs#Use.Go uses Result.cs#Result 4",
      "Use.cs#Use.Go uses Result.cs#Result@8 4",
    ]);
  });
});

describe("Rust", () => {
  it("gives methods of impl blocks to their type and follows paths", async () => {
    const { names, symbol, links, libraries } = await read(
      {
        "src/lib.rs": `//! A small shop.
mod store;
use crate::store::{Keep, Store as Shelf};
use std::collections::HashMap;

/// Opens it.
pub fn open<'a>(name: &'a str) -> Shelf {
    let raw = r#"Store::create("}")"#;
    let quote = '"';
    let shelf = Shelf::create(name);
    shelf.keep();
    let map: HashMap<u8, u8> = HashMap::new();
    map.keep();
    shelf
}
`,
        "src/store.rs": `/* outer /* fn nested() {} */ still */
pub struct Store { name: String }

pub trait Keep {
    fn keep(&self);
}

impl Store {
    pub fn create(name: &str) -> Self { Self { name: name.to_string() } }
}

impl Keep for Store {
    fn keep(&self) { helper(&self.name) }
}

fn helper(text: &str) {}

struct Other;
impl Other { fn keep(&self) {} }
`,
      },
      { "Cargo.toml": '[package]\nname = "shop"\n' },
    );
    expect(names).toEqual([
      "src/lib.rs#open",
      "src/store.rs#Keep",
      "src/store.rs#Keep.keep",
      "src/store.rs#Other",
      "src/store.rs#Other.keep",
      "src/store.rs#Store",
      "src/store.rs#Store.create",
      "src/store.rs#Store.keep",
      "src/store.rs#helper",
    ]);
    expect(symbol("src/lib.rs#open")).toMatchObject({
      line: 7,
      end: 15,
      doc: "Opens it.",
      exported: true,
      signature: "pub fn open<'a>(name: &'a str) -> Shelf",
    });
    expect(symbol("src/store.rs#helper")?.exported).toBe(false);
    expect(libraries.get("src/lib.rs")).toEqual(["std"]);
    expect(links).toEqual(
      expect.arrayContaining([
        "src/lib.rs imports src/store.rs 2,3",
        "src/lib.rs#open calls src/store.rs#Store.create 10",
        "src/lib.rs#open calls src/store.rs#Store.keep 11",
        "src/store.rs#Store implements src/store.rs#Keep 12",
        "src/store.rs#Store.keep implements src/store.rs#Keep.keep 13",
        "src/store.rs#Store.keep calls src/store.rs#helper 13",
      ]),
    );
    expect(links.join("\n")).not.toContain("Other.keep ");
  });
});

describe("PHP", () => {
  it("reads only between its tags and follows namespaces", async () => {
    const { names, symbol, links } = await read({
      "src/Store.php": `<?php
namespace App\\Data;

/** Keeps orders. */
final class Store implements Keeps
{
    public const SIZE = 3;

    public function find(int $id): ?Order
    {
        $text = <<<SQL
        function fake() { $this->hide(); }
        SQL;
        return $this->hide($id);
    }

    private function hide(int $id): Order { return new Order(); }
}

interface Keeps { public function find(int $id); }
class Order {}
`,
      "public/page.php": `<html>function inHtml() {}
<?php
use App\\Data\\Store;
use Vendor\\Thing\\Other;

function show(Store $store) {
    # $store->hide();
    $store->find(1);
    Store::SIZE;
    $o = new Other();
    $o->find(2);
}
?>
<p>show();</p>
`,
    });
    expect(names).toEqual([
      "public/page.php#show",
      "src/Store.php#Keeps",
      "src/Store.php#Keeps.find",
      "src/Store.php#Order",
      "src/Store.php#Store",
      "src/Store.php#Store.SIZE",
      "src/Store.php#Store.find",
      "src/Store.php#Store.hide",
    ]);
    expect(symbol("src/Store.php#Store")).toMatchObject({
      line: 5,
      end: 18,
      doc: "Keeps orders.",
    });
    expect(symbol("src/Store.php#Store.hide")?.exported).toBe(false);
    expect(links).toEqual([
      "public/page.php imports src/Store.php 3",
      "public/page.php#show calls src/Store.php#Store.find 8",
      "public/page.php#show uses src/Store.php#Store 6,9",
      "public/page.php#show uses src/Store.php#Store.SIZE 9",
      "src/Store.php#Store implements src/Store.php#Keeps 5",
      "src/Store.php#Store.find calls src/Store.php#Store.hide 14",
      "src/Store.php#Store.find implements src/Store.php#Keeps.find 9",
      "src/Store.php#Store.find uses src/Store.php#Order 9",
      "src/Store.php#Store.hide calls src/Store.php#Order 17",
      "src/Store.php#Store.hide uses src/Store.php#Order 17",
    ]);
  });
});

describe("Ruby", () => {
  it("closes blocks by their words", async () => {
    const { names, symbol, links } = await read({
      "lib/store.rb": `require "json"
require_relative "order"

module Shop
  # Keeps orders.
  class Store < Base
    LIMIT = 3

    def find_order(id)
      return if id.nil?
      text = <<~SQL
        def fake
        end
      SQL
      items.each do |item|
        check_item(item) unless item == %q(end)
      end
      while id > LIMIT do id -= 1 end
      Order.build_from(id)
    end

    def size = 3

    private

    def check_item(item)
      "#{find_order(1)} find_order(2)"
    end
  end
end
`,
      "lib/order.rb": `class Order
  def self.build_from(id)
  end
end

class Cart
  def self.build_from(id); end
end
`,
    });
    expect(names).toEqual([
      "lib/order.rb#Cart",
      "lib/order.rb#Cart.build_from",
      "lib/order.rb#Order",
      "lib/order.rb#Order.build_from",
      "lib/store.rb#Shop",
      "lib/store.rb#Shop.Store",
      "lib/store.rb#Shop.Store.LIMIT",
      "lib/store.rb#Shop.Store.check_item",
      "lib/store.rb#Shop.Store.find_order",
      "lib/store.rb#Shop.Store.size",
    ]);
    expect(symbol("lib/store.rb#Shop.Store.find_order")).toMatchObject({
      line: 9,
      end: 20,
      signature: "def find_order(id)",
    });
    expect(symbol("lib/store.rb#Shop.Store")).toMatchObject({
      end: 29,
      doc: "Keeps orders.",
    });
    expect(symbol("lib/store.rb#Shop.Store.check_item")?.exported).toBe(false);
    expect(links).toEqual(
      expect.arrayContaining([
        "lib/store.rb imports lib/order.rb 2",
        "lib/store.rb#Shop.Store.find_order calls lib/order.rb#Order.build_from 19",
        "lib/store.rb#Shop.Store.find_order calls lib/store.rb#Shop.Store.check_item 16",
        "lib/store.rb#Shop.Store.check_item calls lib/store.rb#Shop.Store.find_order 27",
      ]),
    );
    expect(links.join("\n")).not.toContain("Cart.build_from ");
  });
});

describe("C and C++", () => {
  it("joins what a header announces with what a source defines", async () => {
    const { names, symbol, links, reader } = await read({
      "store.h": `#pragma once
#define LIMIT 10
class Shape { public: virtual double area() const = 0; };

/// Keeps things.
class Store : public Shape {
public:
  Store(int size);
  /// Finds one.
  int find(int id);
  double area() const override { return 1; }
private:
  int hide();
  int size_;
};
int helper(int value);
`,
      "store.cpp": `#include "store.h"
#include <vector>

Store::Store(int size) : size_{size} {}

int Store::find(int id) {
#ifdef FAST
  if (id > LIMIT) {
#else
  if (id > 3) {
#endif
    return hide();
  }
  const char* text = R"(helper(1); })";
  return helper(id);
}

int Store::hide() { return 0; }

int helper(int value) { return value; }
`,
      "main.cpp": `#include "store.h"
int main() {
  Store store(3);
  store.find(1); // store.hide()
  std::vector<int> v;
  v.find(2);
  return helper(2);
}
`,
      "plain.h": "int twice(int value);\n",
    });
    expect(names).toEqual([
      "main.cpp#main",
      "store.cpp#Store.Store",
      "store.cpp#Store.find",
      "store.cpp#Store.hide",
      "store.cpp#helper",
      "store.h#LIMIT",
      "store.h#Shape",
      "store.h#Shape.area",
      "store.h#Store",
      "store.h#Store.area",
    ]);
    expect(symbol("store.cpp#Store.find")).toMatchObject({
      owner: "store.h#Store",
      doc: "Finds one.",
      line: 6,
      end: 16,
      exported: true,
    });
    expect(symbol("store.cpp#Store.hide")?.exported).toBe(false);
    expect(links).toEqual(
      expect.arrayContaining([
        "main.cpp imports store.h 1",
        "main.cpp#main calls store.cpp#Store.find 4",
        "main.cpp#main calls store.cpp#helper 7",
        "store.cpp#Store.find calls store.cpp#Store.hide 12",
        "store.cpp#Store.find calls store.cpp#helper 15",
        "store.h#Store extends store.h#Shape 6",
        "store.h#Store.area implements store.h#Shape.area 11",
      ]),
    );
    expect(reader.languageOf?.("store.h")).toBe("C++");
    expect(reader.languageOf?.("plain.h")).toBe("C");
  });
});

describe("Swift", () => {
  it("adds extensions to their type", async () => {
    const { names, symbol, links } = await read({
      "Sources/App/Store.swift": `import Foundation

public protocol Keeps {
    func fetchOrder(id: Int) -> String
}

/// Keeps orders.
public struct Store {
    let name: String
    init(name: String) { self.name = name }
}

extension Store: Keeps {
    public func fetchOrder(id: Int) -> String {
        return "\\(describe(id)) describe(9)"
    }
    func describe(_ id: Int) -> String { """
        func fake() { }
        """ }
}
`,
      "Sources/App/Main.swift": `func launch() {
    let store = Store(name: "a")
    store.fetchOrder(id: 1)
}
`,
    });
    expect(names).toEqual([
      "Sources/App/Main.swift#launch",
      "Sources/App/Store.swift#Keeps",
      "Sources/App/Store.swift#Keeps.fetchOrder",
      "Sources/App/Store.swift#Store",
      "Sources/App/Store.swift#Store.describe",
      "Sources/App/Store.swift#Store.fetchOrder",
      "Sources/App/Store.swift#Store.init",
    ]);
    expect(symbol("Sources/App/Store.swift#Store.fetchOrder")).toMatchObject({
      line: 14,
      end: 16,
      owner: "Sources/App/Store.swift#Store",
    });
    expect(links).toEqual(
      expect.arrayContaining([
        "Sources/App/Main.swift#launch calls Sources/App/Store.swift#Store 2",
        "Sources/App/Main.swift#launch calls Sources/App/Store.swift#Store.fetchOrder 3",
        "Sources/App/Store.swift#Store implements Sources/App/Store.swift#Keeps 13",
        "Sources/App/Store.swift#Store.fetchOrder implements Sources/App/Store.swift#Keeps.fetchOrder 14",
        "Sources/App/Store.swift#Store.fetchOrder calls Sources/App/Store.swift#Store.describe 15",
      ]),
    );
  });
});

describe("SQL", () => {
  it("knows tables and functions, and reads the body of a function", async () => {
    const { names, symbol, links } = await read({
      "db/001.sql": `-- The orders of a shop.
create table if not exists shop.orders (
  id uuid primary key,
  note text default 'create table fake (x int);'
);
/* create table hidden (id int); */
create table order_lines (
  order_id uuid references shop.orders(id)
);
create or replace function close_order(target uuid) returns void as $$
begin
  update shop.orders set note = 'x' where id = target;
end;
$$ language plpgsql;
`,
      "db/002.sql": `create view open_orders as
  select orders.id from orders join order_lines on true;
select close_order('1');
with order_lines as (select 1) select note from "order_lines";
`,
    });
    expect(names).toEqual([
      "db/001.sql#close_order",
      "db/001.sql#order_lines",
      "db/001.sql#orders",
      "db/002.sql#open_orders",
    ]);
    expect(symbol("db/001.sql#orders")).toMatchObject({
      kind: "class",
      line: 2,
      end: 5,
      doc: "The orders of a shop.",
    });
    expect(symbol("db/001.sql#close_order")).toMatchObject({
      line: 10,
      end: 14,
      signature:
        "create or replace function close_order(target uuid) returns void",
    });
    expect(links).toEqual([
      "db/001.sql#close_order uses db/001.sql#orders 12",
      "db/001.sql#order_lines uses db/001.sql#orders 8",
      "db/002.sql calls db/001.sql#close_order 3",
      "db/002.sql#open_orders uses db/001.sql#order_lines 2",
      "db/002.sql#open_orders uses db/001.sql#orders 2",
    ]);
  });
});

describe("Shell and PowerShell", () => {
  it("takes a name for a use only where a command stands", async () => {
    const { names, symbol, links } = await read({
      "scripts/lib.sh": `#!/usr/bin/env bash
# Says it out loud.
say_it() {
  echo "say_it"
}
function clean_up { rm -rf "$1"; }
`,
      "scripts/run.sh": `#!/usr/bin/env bash
source "$(dirname "$0")/lib.sh"
start() {
  local text="$(say_it one)"
  cat <<EOF
say_it
}
EOF
  case "$1" in
    a) say_it two ;;
  esac
}
trap clean_up EXIT
echo say_it 'clean_up' # clean_up
start | say_it
`,
      "tools/Do.ps1": `<#
.SYNOPSIS
Does it.
#>
function Invoke-Thing {
  param([string]$Name)
  Write-Host "Invoke-Thing $(Get-Label $Name)"
}
function Get-Label($Name) { return @"
Invoke-Thing
"@ }
$x = invoke-thing -Name 'a'
`,
    });
    expect(names).toEqual([
      "scripts/lib.sh#clean_up",
      "scripts/lib.sh#say_it",
      "scripts/run.sh#start",
      "tools/Do.ps1#Get-Label",
      "tools/Do.ps1#Invoke-Thing",
    ]);
    expect(symbol("scripts/lib.sh#say_it")?.doc).toBe("Says it out loud.");
    expect(symbol("scripts/run.sh#start")).toMatchObject({ line: 3, end: 12 });
    expect(links).toEqual([
      "scripts/run.sh calls scripts/lib.sh#clean_up 13",
      "scripts/run.sh calls scripts/lib.sh#say_it 15",
      "scripts/run.sh calls scripts/run.sh#start 15",
      "scripts/run.sh imports scripts/lib.sh 2",
      "scripts/run.sh#start calls scripts/lib.sh#say_it 4,10",
      "tools/Do.ps1 calls tools/Do.ps1#Invoke-Thing 12",
      "tools/Do.ps1#Invoke-Thing calls tools/Do.ps1#Get-Label 7",
    ]);
  });
});

describe("Vue", () => {
  it("reads the script with the lines of the file and ties components", async () => {
    const { names, symbol, links, libraries } = await read({
      "src/Page.vue": `<template>
  <!-- <Price /> -->
  <price-tag :value="total" />
</template>

<script setup lang="ts">
import { ref } from "vue";
import PriceTag from "./PriceTag.vue";

/** Adds them up. */
function sumAll(list: number[]) {
  return list.length;
}
const total = (list: number[]) => sumAll(list);
</script>
`,
      "src/PriceTag.vue": `<script>
export default { methods: { paint() { return "sumAll()"; } } };
</script>
`,
    });
    expect(names).toEqual([
      "src/Page.vue#Page",
      "src/Page.vue#sumAll",
      "src/Page.vue#total",
      "src/PriceTag.vue#PriceTag",
      "src/PriceTag.vue#paint",
    ]);
    expect(symbol("src/Page.vue#sumAll")).toMatchObject({
      line: 11,
      end: 13,
      doc: "Adds them up.",
    });
    expect(libraries.get("src/Page.vue")).toEqual(["vue"]);
    expect(links).toEqual([
      "src/Page.vue imports src/PriceTag.vue 8",
      "src/Page.vue#Page uses src/PriceTag.vue#PriceTag 3",
      "src/Page.vue#total calls src/Page.vue#sumAll 14",
    ]);
  });
});

describe("the other languages of the table", () => {
  const cases: Record<string, [string, string[]]> = {
    "a.dart": [
      "abstract class Repo { Future<int> load(String id); }\nclass Impl implements Repo {\n  final int size;\n  Impl(this.size);\n  Impl.empty() : size = 0;\n  @override\n  Future<int> load(String id) async => size;\n  int get total => size;\n}\nvoid main() { Impl(1).load('$main'); }\n",
      [
        "Impl",
        "Impl.Impl",
        "Impl.empty",
        "Impl.load",
        "Impl.total",
        "Repo",
        "Repo.load",
        "main",
      ],
    ],
    "a.scala": [
      "package shop\ntrait Keeps { def keep(id: Int): Int }\nclass Store(size: Int) extends Keeps {\n  def keep(id: Int): Int =\n    id + 1\n}\nobject Main:\n  def launch(): Unit =\n    new Store(1).keep(2)\n",
      ["Keeps", "Keeps.keep", "Main", "Main.launch", "Store", "Store.keep"],
    ],
    "a.lua": [
      "local M = {}\n--[[ function no() end ]]\nfunction M.open(a)\n  if a then return 1 end\nend\nlocal function hide() M.open(1) end\nreturn M\n",
      ["M.open", "hide"],
    ],
    "a.ex": [
      'defmodule Shop.Store do\n  @doc "Finds."\n  def find(1), do: 1\n  def find(x) do\n    if x, do: 2\n  end\n  defp hide(x), do: x\nend\n',
      ["Shop.Store", "Shop.Store.find", "Shop.Store.hide"],
    ],
    "a.hs": [
      "module Shop (find) where\ndata Item = Item Int\nfind :: Int -> Int\nfind 0 = 1\nfind x = hide x\n\nhide y = y {- find = 1 -}\n",
      ["Item", "find", "hide"],
    ],
    "a.R": [
      "# Adds.\nadd_up <- function(a, b = 2) {\n  a + b\n}\n",
      ["add_up"],
    ],
    "a.jl": [
      "struct Store\n  a\nend\nfunction find(s::Store)\n  s.a\nend\narea(x) = x\n",
      ["Store", "area", "find"],
    ],
    "a.pm": [
      "package Shop;\nsub find { my $x = shift; return qq{sub no {}}; }\n=pod\nsub no {}\n=cut\nsub hide { find(1); }\n1;\n",
      ["find", "hide"],
    ],
    "a.m": [
      "@interface Store : NSObject\n- (int)find:(int)a;\n@end\n@implementation Store\n- (int)find:(int)a { return a; }\n@end\n",
      ["Store", "Store.find"],
    ],
    "a.zig": [
      "const Store = struct {\n  size: u8,\n  pub fn find(self: Store) u8 { return self.size; }\n};\npub fn main() void {}\n",
      ["Store", "Store.find", "main"],
    ],
    "a.groovy": [
      "class Store {\n  def find(int a) { a }\n  String name() { 'def no() {}' }\n}\n",
      ["Store", "Store.find", "Store.name"],
    ],
    "a.sol": [
      "contract Store is Base {\n  event Saved(uint a);\n  function find(uint a) public returns (uint) { return a; }\n}\n",
      ["Store", "Store.Saved", "Store.find"],
    ],
    "a.tf": [
      'variable "region" {}\nresource "aws_s3_bucket" "main" { name = "x-${var.region}" }\nlocals {\n  size = 1\n}\n',
      ["aws_s3_bucket.main", "local.size", "var.region"],
    ],
    "a.proto": [
      "package shop;\nmessage Order { int32 id = 1; }\nservice Orders {\n  rpc Find (Order) returns (Order);\n}\n",
      ["Order", "Orders", "Orders.Find"],
    ],
    "a.graphql": [
      '"""An order."""\ntype Order implements Node { id: ID! }\ninterface Node { id: ID! }\nenum Size { BIG }\n',
      ["Node", "Order", "Size"],
    ],
    "a.svelte": [
      "<script>\n  const add = (a) => a;\n</script>\n<b on:click={add}>x</b>\n",
      ["a", "add"],
    ],
  };
  it.each(Object.entries(cases))("%s", async (file, [text, expected]) => {
    const { symbols, gaps } = await read({ [file]: text });
    expect(symbols.map(({ name }) => name).sort()).toEqual(expected);
    expect(gaps).toEqual([]);
  });

  it("does not hang on hostile text", async () => {
    const start = Date.now();
    for (const file of ["a.cs", "a.cpp", "a.rs", "a.sql", "a.vue", "a.rb"])
      for (const piece of [
        "(",
        "{",
        "<",
        "a ",
        '"',
        "/*",
        "static ",
        "a<",
        "const a",
        "#{",
        "<script>(",
      ])
        await read({ [file]: piece.repeat(20_000) });
    expect(Date.now() - start).toBeLessThan(40_000);
  }, 60_000);
});
