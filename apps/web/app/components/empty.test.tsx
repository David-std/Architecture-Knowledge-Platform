import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Empty } from "./ui";

it("keeps an action with a form out of a paragraph, where a browser moves it", () => {
  const page = renderToStaticMarkup(
    <Empty action={<form>Open it</form>}>Nothing yet</Empty>,
  );
  expect(page).toContain("<p>Nothing yet</p>");
  expect(page).toContain("<div><form>Open it</form></div>");
});
