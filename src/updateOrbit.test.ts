import { expect, test } from "vitest";
import { type Item } from "./library";
import { createOrbit, updateScene } from "./updateOrbit";

const ready: Item = {
  id: "agy", phase: "", skip: "", fresh: true,
  local: { version: "1.6.0", path: "fixture" },
  remote: { version: "1.6.1", checked: 1 },
};

test("only actionable releases and queued jobs orbit before the update starts", () => {
  expect(updateScene(ready)).toBe("ready");
  for (const change of [
    { skip: "1.6.1" }, { fresh: false }, { phase: "checking" as const },
    { local: { ...ready.local!, conflict: "two installs" } },
    { local: { ...ready.local!, version: "1.6.1" } },
  ]) expect(updateScene({ ...ready, ...change })).toBe("quiet");
  expect(updateScene({ ...ready, phase: "queued", paused: true })).toBe("ready");
  expect(updateScene({ ...ready, phase: "verifying", started: 100 })).toBe("running");
});

test("a slow update holds until verified, then absorbs and emits a single wave", () => {
  const frame = createOrbit();
  frame("agy", "running", 0, false);
  const hold = frame("agy", "running", 60000, false)!;
  expect(hold.approach).toBeGreaterThan(.95);
  expect(hold.dive).toBe(0);
  frame("agy", "success", 60100, false);
  expect(frame("agy", "success", 60300, false)!.dive).toBeGreaterThan(0);
  expect(frame("agy", "success", 60500, false)!.wave).toBeGreaterThan(0);
  expect(frame("agy", "success", 60900, false)).toBeNull();
});

test("failure stops the comet without a success wave or permanent alert", () => {
  const frame = createOrbit();
  frame("kimi", "running", 0, false);
  const failed = frame("kimi", "failure", 500, false)!;
  const fading = frame("kimi", "failure", 900, false)!;
  expect(fading.angle).toBe(failed.angle);
  expect(fading.amber).toBe(.5);
  expect(fading.wave).toBe(0);
  expect(frame("kimi", "failure", 1300, false)).toBeNull();
});

test("switching, reduced motion and resuming do not replay another result", () => {
  const frame = createOrbit();
  frame("agy", "running", 0, false);
  expect(frame("kimi", "success", 1, false)).toBeNull();
  expect(frame("agy", "failure", 2, false)).toBeNull();
  frame("agy", "running", 3, false);
  expect(frame("agy", "success", 4, true)).toBeNull();
  expect(frame("agy", "success", 5, false)).toBeNull();
});
