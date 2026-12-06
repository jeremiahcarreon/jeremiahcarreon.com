import { expect, test } from "vitest";
import { isOn, SWITCHES } from "./switches";

test("a switch that is not in the file is off", () => {
  expect(isOn("not-a-switch")).toBe(false);
});

test("each switch is on or off, and reads as it is set", () => {
  for (const [name, on] of Object.entries(SWITCHES)) {
    expect(typeof on, name).toBe("boolean");
    expect(isOn(name), name).toBe(on);
  }
});
