import { Forces, type Bodies } from "../../lib/graph-forces";

/** Places the elements beside the page, which goes on answering meanwhile. */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Bodies>) => void) | null;
  postMessage: (message: unknown) => void;
};

scope.onmessage = ({ data }) => {
  const forces = new Forces(data);
  let said = 0;
  const say = (done: boolean) => {
    said = performance.now();
    scope.postMessage({ x: forces.x.slice(), y: forces.y.slice(), done });
  };
  while (forces.settling) {
    forces.tick();
    if (performance.now() - said > 160) say(false);
  }
  say(true);
};
