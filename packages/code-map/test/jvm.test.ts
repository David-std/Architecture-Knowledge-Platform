import { describe, expect, it } from "vitest";
import { javaExtractor, jvmExtractor, kotlinExtractor } from "../src/jvm.js";
import type { LanguageExtractor } from "../src/model.js";

async function read(
  sources: Record<string, string>,
  reader: LanguageExtractor = jvmExtractor(),
) {
  const { symbols, edges, gaps, libraries } = await reader.extract({
    root: ".",
    files: Object.entries(sources).map(([path, text]) => ({ path, text })),
    manifests: new Map(),
  });
  return {
    symbols: new Map(symbols.map((symbol) => [symbol.id, symbol])),
    edges: edges.map(({ from, to, kind }) => `${from} ${kind} ${to}`),
    lines: new Map(
      edges.map(({ from, to, kind, lines }) => [
        `${from} ${kind} ${to}`,
        lines,
      ]),
    ),
    gaps,
    libraries,
  };
}

describe("Java", () => {
  it("ties a call to the class of its receiver, never by name alone", async () => {
    const { edges, gaps } = await read(
      {
        "a/Orders.java": `package a; public class Orders { public void save() {} }`,
        "a/Users.java": `package a; public class Users { public void save() {} }`,
        "b/Service.java": `package b;
          import a.Orders;
          import a.*;
          class Service {
            private final Orders orders;
            Service(Orders orders) { this.orders = orders; }
            void byField() { orders.save(); }
            void byParameter(Users users) { users.save(); }
            void byLocal() { var made = new Users(); made.save(); }
            void byReturn() { var given = find(); given.save(); }
            Orders find() { return orders; }
            void lost(Missing missing) { missing.other().save(); }
          }`,
      },
      javaExtractor(),
    );
    expect(edges).toContain(
      "b/Service.java#Service.byField calls a/Orders.java#Orders.save",
    );
    expect(edges).not.toContain(
      "b/Service.java#Service.byField calls a/Users.java#Users.save",
    );
    expect(edges).toContain(
      "b/Service.java#Service.byParameter calls a/Users.java#Users.save",
    );
    expect(edges).toContain(
      "b/Service.java#Service.byLocal calls a/Users.java#Users.save",
    );
    expect(edges).toContain(
      "b/Service.java#Service.byLocal calls a/Users.java#Users",
    );
    expect(edges).toContain(
      "b/Service.java#Service.byReturn calls a/Orders.java#Orders.save",
    );
    expect(edges).toContain("b/Service.java imports a/Orders.java");
    expect(edges).toContain("b/Service.java imports a/Users.java");
    expect(edges.filter((edge) => edge.includes("Service.lost calls"))).toEqual(
      [],
    );
    expect(gaps).toEqual([]);
  });

  it("follows contracts, inheritance and generic parameters", async () => {
    const { edges, symbols } = await read({
      "Handler.java": `package h; public interface Handler<C> { /** Runs one command. It may fail. */ void handle(C command); default void log() {} }`,
      "Base.java": `package h; public abstract class Base { protected void check() {} abstract int size(); }`,
      "Create.java": `package h; public record Create(String name) {}`,
      "CreateHandler.java": `package h;
        public class CreateHandler extends Base implements Handler<Create> {
          @Override public void handle(Create command) { check(); command.name(); }
          int size() { return 1; }
        }`,
      "Bus.java": `package h; class Bus { Handler<Create> handler; void send() { handler.handle(new Create("a")); } }`,
    });
    expect(symbols.get("Handler.java#Handler.handle")).toMatchObject({
      kind: "contract",
      doc: "Runs one command.",
      signature: "void handle(C command)",
      owner: "Handler.java#Handler",
    });
    expect(symbols.get("Handler.java#Handler.log")?.kind).toBe("method");
    expect(edges).toEqual(
      expect.arrayContaining([
        "CreateHandler.java#CreateHandler extends Base.java#Base",
        "CreateHandler.java#CreateHandler implements Handler.java#Handler",
        "CreateHandler.java#CreateHandler.handle implements Handler.java#Handler.handle",
        "CreateHandler.java#CreateHandler.size implements Base.java#Base.size",
        "CreateHandler.java#CreateHandler.handle calls Base.java#Base.check",
        // A component has no symbol of its own: it counts for its record.
        "CreateHandler.java#CreateHandler.handle uses Create.java#Create",
        "Bus.java#Bus.send calls Handler.java#Handler.handle",
        "Bus.java#Bus.send calls Create.java#Create",
      ]),
    );
  });

  it("chooses the overload by its arguments", async () => {
    const { edges, symbols } = await read({
      "T.java": `class T {
        void go(String text) {}
        void go(Integer number) {}
        void go(String text, int more) {}
        void run() { go("a"); go(1, 2 > 1); }
        void one() { go(5); }
        void two() { go("a", 1); }
      }`,
    });
    expect([...symbols.keys()]).toContain("T.java#T.go@3");
    expect(edges).toContain("T.java#T.run calls T.java#T.go");
    expect(edges).toContain("T.java#T.one calls T.java#T.go@3");
    expect(edges).toContain("T.java#T.two calls T.java#T.go@4");
  });

  it("keeps the type through streams, optionals and lambdas", async () => {
    const { edges } = await read({
      "Item.java": `package s; public class Item { public Tag tag() { return null; } public static Item parse(String s) { return null; } }`,
      "Tag.java": `package s; public class Tag { public String label() { return ""; } }`,
      "Repo.java": `package s; import java.util.*; interface Repo { Optional<Item> find(String id); List<Item> all(); }`,
      "Use.java": `package s; import java.util.stream.Collectors; import static s.Tools.twice;
        class Use { Repo repo;
          Object labels() { return repo.all().stream().map(Item::tag).map(tag -> tag.label()).toList(); }
          Object one() { return repo.find("x").map(item -> item.tag()).orElseThrow().label(); }
          Object group() { return repo.all().stream().collect(Collectors.groupingBy(item -> item.tag().label())); }
          void loop() { for (var item : repo.all()) item.tag(); twice(Item.parse("a")); }
        }`,
      "Tools.java": `package s; class Tools { static void twice(Item item) {} }`,
    });
    for (const from of ["labels", "one", "group"])
      expect(edges).toContain(`Use.java#Use.${from} calls Tag.java#Tag.label`);
    expect(edges).toContain("Use.java#Use.labels uses Item.java#Item.tag");
    expect(edges).toContain("Use.java#Use.loop calls Item.java#Item.tag");
    expect(edges).toContain("Use.java#Use.loop calls Item.java#Item.parse");
    expect(edges).toContain("Use.java#Use.loop calls Tools.java#Tools.twice");
  });

  it("reads nested classes, patterns, constants, annotations and Lombok", async () => {
    const { edges, symbols, libraries } = await read({
      "Outer.java": `import lombok.Getter;
        import org.springframework.stereotype.Service;
        @Service @Mark
        public class Outer {
          public static final int LIMIT = 3;
          @Getter private String title;
          enum Kind { BIG, SMALL }
          static class Inner { void act() {} }
          static String text = """
            class NotCode { "quoted" } // no
            """;
        }`,
      "Mark.java": `@interface Mark {}`,
      "User.java": `class User {
        int use(Object given, Outer outer, Outer.Kind kind) {
          if (given instanceof Outer.Inner inner && Outer.LIMIT > 1) inner.act();
          outer.getTitle();
          return switch (kind) { case BIG -> 1; case SMALL -> 2; };
        }
      }`,
    });
    expect([...symbols.keys()]).not.toContain("Outer.java#NotCode");
    expect(symbols.get("Outer.java#Outer.Inner.act")?.owner).toBe(
      "Outer.java#Outer.Inner",
    );
    expect(symbols.get("Outer.java#Outer.LIMIT")?.kind).toBe("const");
    expect(symbols.get("Outer.java#Outer.Kind")?.kind).toBe("enum");
    expect(edges).toEqual(
      expect.arrayContaining([
        "Outer.java#Outer uses Mark.java#Mark",
        "User.java#User.use calls Outer.java#Outer.Inner.act",
        "User.java#User.use uses Outer.java#Outer.LIMIT",
        "User.java#User.use uses Outer.java#Outer",
        "User.java#User.use uses Outer.java#Outer.Kind",
      ]),
    );
    expect(libraries.get("Outer.java")).toEqual([
      "lombok",
      "org.springframework",
    ]);
  });

  it("counts what may be of the repository and could not be tied", async () => {
    const { gaps, edges } = await read({
      "A.java": `class A { void save() {} void go(java.util.Map raw) { raw.get("x").save(); } }`,
    });
    expect(edges).toEqual([]);
    expect(gaps).toEqual([
      "Java: 1 of 2 calls could not be tied to a declaration",
    ]);
  });

  it("reads what a method may say in less usual ways", async () => {
    const { symbols, edges, gaps, lines } = await read({
      "a/Odd.java": `package a;
class Odd {
  private String @Nullable [] names;
  private Odd made;
  Odd make() { return this; }
  Odd kept() {
    Odd found = made;
    return found == null ? made = make() : found;
  }
  Object built() {
    make();
    return java.util.stream.Stream.of(Box.Inner<String, Integer>::new);
  }
  boolean near(double v) {
    make();
    return v - 1. < 0x1.0p-53 && v > 1.e-3;
  }
  String long_text() {
    return """
      one \\
      two""";
  }
  void after() { make(); }
}`,
      "a/Box.java": `package a; class Box { static class Inner<A, B> {} }`,
      "module-info.java": `module a { exports a; requires java.sql; }`,
    });
    expect(gaps).toEqual([]);
    for (const name of ["kept", "built", "near", "after"])
      expect(edges).toContain(
        `a/Odd.java#Odd.${name} calls a/Odd.java#Odd.make`,
      );
    expect(symbols.get("a/Odd.java#Odd.after")?.line).toBe(23);
    expect(lines.get("a/Odd.java#Odd.after calls a/Odd.java#Odd.make")).toEqual(
      [23],
    );
  });
});

describe("Kotlin", () => {
  it("resolves members, extensions, data classes and smart casts", async () => {
    const { edges, symbols } = await read(
      {
        "State.kt": `package s
          sealed interface State {
            data object Loading : State
            data class Ready(val user: User) : State
          }
          data class User(val name: String) { fun greet() = "hi" }
          fun User.short(): String = name.take(3)
          const val LIMIT = 5`,
        "Model.kt": `package m
          import s.State
          import s.User
          import s.short
          import s.LIMIT as MOST
          class Model(private val load: Loader) {
            fun show(state: State): String = when (state) {
              is State.Ready -> state.user.greet() + state.user.short()
              State.Loading -> "\${MOST} \${load(1)?.name}"
            }
            fun many(users: List<User>) = users.filter { it.name.isNotBlank() }.map { user -> user.copy(name = "x") }.first().greet()
          }
          fun interface Loader { operator fun invoke(id: Int): User? }`,
      },
      kotlinExtractor(),
    );
    expect(symbols.get("State.kt#State")?.kind).toBe("interface");
    expect(symbols.get("Model.kt#Loader.invoke")?.kind).toBe("contract");
    expect(edges).toEqual(
      expect.arrayContaining([
        "State.kt#State.Ready implements State.kt#State",
        "Model.kt#Model.show calls State.kt#User.greet",
        "Model.kt#Model.show calls State.kt#short",
        "Model.kt#Model.show uses State.kt#LIMIT",
        "Model.kt#Model.show calls Model.kt#Loader.invoke",
        "Model.kt#Model.many calls State.kt#User.greet",
        "Model.kt#Model.many uses State.kt#User",
        "Model.kt imports State.kt",
      ]),
    );
  });

  it("uses companions, objects, delegates and scope functions", async () => {
    const { edges } = await read({
      "A.kt": `package a
        class Client private constructor() {
          fun send() {}
          companion object { fun create(): Client = Client() }
        }
        object Registry { val client by lazy { Client.create() } }
        class Screen : Base() {
          override fun draw() { Registry.client.send(); Client.create().apply { send() }.let { it.send() } }
        }
        abstract class Base { abstract fun draw() }`,
    });
    expect(edges).toEqual(
      expect.arrayContaining([
        "A.kt#Screen.draw calls A.kt#Client.send",
        "A.kt#Screen.draw calls A.kt#Client.create",
        "A.kt#Screen.draw uses A.kt#Registry",
        "A.kt#Screen extends A.kt#Base",
        "A.kt#Screen.draw implements A.kt#Base.draw",
      ]),
    );
  });

  it("ties Java and Kotlin to each other", async () => {
    const { edges } = await read({
      "Mail.java": `package x; public class Mail { public String getTitle() { return ""; } public void send() {} }`,
      "Box.kt": `package x
        class Box(val mail: Mail) { fun open() { mail.send(); mail.title } }
        fun shorten(text: String) = text`,
      "Main.java": `package x; class Main { void run(Box box) { box.getMail().send(); BoxKt.shorten("a"); } }`,
    });
    expect(edges).toEqual(
      expect.arrayContaining([
        "Box.kt#Box.open calls Mail.java#Mail.send",
        "Box.kt#Box.open uses Mail.java#Mail.getTitle",
        "Main.java#Main.run calls Mail.java#Mail.send",
        "Main.java#Main.run uses Box.kt#Box",
        "Main.java#Main.run calls Box.kt#shorten",
      ]),
    );
  });

  it("reads a lambda with a label and no parentheses", async () => {
    const { edges, gaps } = await read({
      "a.kt": `
fun used() {}
fun run(what: () -> Unit) = what()
fun glued() = run here@{ used() }
fun apart() = run here@ { used() }
`,
    });
    expect(gaps).toEqual([]);
    expect(edges).toContain("a.kt#glued calls a.kt#used");
    expect(edges).toContain("a.kt#apart calls a.kt#used");
  });
});
