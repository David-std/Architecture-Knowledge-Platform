import { describe, expect, it } from "vitest";
import { pythonExtractor } from "../src/python.js";

async function read(
  sources: Record<string, string>,
  manifests: Record<string, string> = {},
) {
  const found = await pythonExtractor().extract({
    root: ".",
    files: Object.entries(sources).map(([path, text]) => ({ path, text })),
    manifests: new Map(Object.entries(manifests)),
  });
  return {
    ...found,
    symbols: new Map(found.symbols.map((symbol) => [symbol.id, symbol])),
    edges: found.edges.map(({ from, to, kind }) => `${from} ${kind} ${to}`),
  };
}

describe("Python", () => {
  it("ties a call to the class of its receiver, never by name alone", async () => {
    const { edges } = await read({
      "app/__init__.py": "",
      "app/stores.py": `
class Orders:
    def save(self) -> None: ...

class Users:
    def save(self) -> None: ...

def open_users() -> Users:
    return Users()
`,
      "app/service.py": `
from app.stores import Orders, open_users
from .stores import Users as People
from . import stores as shelf

class Service:
    def __init__(self, orders: Orders, given=None):
        self.orders = orders
        self.people = People()

    def by_field(self):
        self.orders.save()

    def by_made(self):
        self.people.save()

    def by_return(self):
        users = open_users()
        users.save()

    def by_module(self):
        shelf.Orders().save()

    def by_text(self, given: "People | None"):
        if given:
            given.save()

    def unknown(self, thing):
        thing.save()
`,
    });
    const call = (from: string) =>
      edges.filter(
        (edge) =>
          edge.startsWith(`app/service.py#Service.${from} calls`) &&
          edge.endsWith("save"),
      );
    const to = (name: string) => `calls app/stores.py#${name}.save`;
    expect(call("by_field")).toEqual([expect.stringContaining(to("Orders"))]);
    expect(call("by_made")).toEqual([expect.stringContaining(to("Users"))]);
    expect(call("by_return")).toEqual([expect.stringContaining(to("Users"))]);
    expect(call("by_module")).toEqual([expect.stringContaining(to("Orders"))]);
    expect(call("by_text")).toEqual([expect.stringContaining(to("Users"))]);
    expect(call("unknown")).toEqual([]);
    expect(edges).toContain("app/service.py imports app/stores.py");
  });

  it("counts what could not be tied", async () => {
    const { gaps } = await read({
      "a.py": "def save(): ...\ndef go(thing):\n    thing.save()\n    save()\n",
    });
    expect(gaps).toEqual([
      "Python: 1 of 2 calls could not be tied to a declaration",
    ]);
  });

  it("follows inheritance, protocols and overridden members", async () => {
    const { edges, symbols } = await read({
      "m.py": `
from abc import ABC, abstractmethod
from enum import Enum
from typing import Protocol

class Port(Protocol):
    """What a store must do. Nothing else."""
    def load(self, key: str) -> "Row": ...

class Row:
    def show(self) -> str:
        return ""

class Base(ABC):
    @abstractmethod
    def run(self) -> None: ...
    def shared(self) -> None: ...

class Child(Base):
    def run(self) -> None:
        super().shared()
        self.shared()

class Disk:
    def load(self, key: str) -> Row:
        return Row()

class Kind(Enum):
    BIG = "big"

def use(port: Port, kind: Kind) -> str:
    return port.load("a").show()

def main() -> None:
    use(Disk(), Kind.BIG)
`,
    });
    expect(symbols.get("m.py#Port")).toMatchObject({
      kind: "interface",
      doc: "What a store must do.",
    });
    expect(symbols.get("m.py#Port.load")?.kind).toBe("contract");
    expect(symbols.get("m.py#Base.run")?.kind).toBe("contract");
    expect(symbols.get("m.py#Kind")?.kind).toBe("enum");
    expect(symbols.get("m.py#use")?.signature).toBe(
      "def use(port: Port, kind: Kind) -> str",
    );
    expect(edges).toEqual(
      expect.arrayContaining([
        "m.py#Child extends m.py#Base",
        "m.py#Child.run implements m.py#Base.run",
        "m.py#Child.run calls m.py#Base.shared",
        "m.py#use calls m.py#Port.load",
        "m.py#use calls m.py#Row.show",
        "m.py#main calls m.py#Disk",
        // Nobody wrote it down: handing a Disk over as a Port shows it.
        "m.py#Disk implements m.py#Port",
        "m.py#Disk.load implements m.py#Port.load",
      ]),
    );
  });

  it("reads decorators, containers, narrowing and templates", async () => {
    const { edges, symbols } = await read({
      "d.py": `
from contextlib import contextmanager
from dataclasses import dataclass, field

LIMIT = 3

def traced(run):
    return run

@dataclass
class Part:
    size: int
    def weigh(self) -> int:
        return self.size

@dataclass
class Whole:
    parts: list[Part] = field(default_factory=list)
    @property
    def first(self) -> Part:
        return self.parts[0]

@contextmanager
def opened():
    yield Whole()

@traced
def go(whole: Whole, other: object) -> str:
    text = "class NotCode: pass"  # def nor_this(): ...
    total = sum(part.weigh() for part in whole.parts)
    if isinstance(other, Part):
        other.weigh()
    with opened() as made:
        made.first.weigh()
    return f"{whole.first.weigh():>{LIMIT}} {{no}} {total}"
`,
    });
    expect([...symbols.keys()]).toEqual([
      "d.py#LIMIT",
      "d.py#traced",
      "d.py#Part",
      "d.py#Part.weigh",
      "d.py#Whole",
      "d.py#Whole.first",
      "d.py#opened",
      "d.py#go",
    ]);
    expect(edges).toEqual(
      expect.arrayContaining([
        "d.py#go uses d.py#traced",
        "d.py#go uses d.py#Whole",
        "d.py#go uses d.py#Whole.first",
        "d.py#go calls d.py#Part.weigh",
        "d.py#go calls d.py#opened",
        "d.py#go uses d.py#LIMIT",
      ]),
    );
  });

  it("knows what pytest gives and what comes from outside", async () => {
    const { edges, libraries, docs } = await read(
      {
        "pkg/__init__.py": "from .core import Engine\n",
        "pkg/core.py":
          '"""The engine. And more."""\nimport json\nfrom PIL import Image\nclass Engine:\n    def start(self): ...\n',
        "tests/conftest.py":
          "import pytest\nfrom pkg import Engine\n@pytest.fixture\ndef engine():\n    return Engine()\n",
        "tests/test_engine.py": "def test_start(engine):\n    engine.start()\n",
      },
      { "pyproject.toml": 'dependencies = [\n  "Pillow>=10"\n]\n' },
    );
    expect(edges).toContain(
      "tests/test_engine.py#test_start uses tests/conftest.py#engine",
    );
    expect(edges).toContain(
      "tests/test_engine.py#test_start calls pkg/core.py#Engine.start",
    );
    expect(edges).toContain(
      "tests/conftest.py#engine calls pkg/core.py#Engine",
    );
    expect(libraries.get("pkg/core.py")).toEqual(["pillow", "python"]);
    expect(docs.get("pkg/core.py")).toBe("The engine.");
  });

  it("does not take a text for the sign it spells", async () => {
    const { symbols, gaps } = await read({
      "app/writer.py": `
def pieces():
    yield "("
    yield ")"
def after_pieces(): ...

def signs():
    found = "a", ":"
    return found, "in"
def after_signs(): ...
`,
    });
    expect(gaps).toEqual([]);
    expect(symbols.get("app/writer.py#pieces")?.end).toBe(4);
    expect(symbols.get("app/writer.py#signs")?.end).toBe(9);
  });

  it("reads the expression after a backslash in a template", async () => {
    const { edges } = await read({
      "app/pattern.py": String.raw`
def width(): ...
def rule():
    return rf"(@\{{[0-9]+\}})(\{width()})"
def after():
    return width()
`,
    });
    expect(edges).toContain("app/pattern.py#rule calls app/pattern.py#width");
    expect(edges).toContain("app/pattern.py#after calls app/pattern.py#width");
  });

  it("reads the same with the line ends of Windows", async () => {
    const text = `"""What it is.

And the rest.
"""
def used(): ...
def first():
    print("one \\
two")
def second():
    used()
`;
    const unix = await read({ "app/a.py": text });
    const windows = await read({ "app/a.py": text.replaceAll("\n", "\r\n") });
    expect(unix.symbols.has("app/a.py#second")).toBe(true);
    expect([...windows.symbols.keys()]).toEqual([...unix.symbols.keys()]);
    expect(windows.edges).toEqual(unix.edges);
  });

  it("walks a value whose __next__ is the builtin", async () => {
    const { symbols } = await read({
      "app/walk.py": `
class Walk:
    def __iter__(self): return self
    __next__ = next

def every():
    return [one for one in Walk()]
`,
    });
    expect(symbols.has("app/walk.py#every")).toBe(true);
  });
});
