import { describe, expect, test } from "vitest";
import { checkAnswers, STEPS, stepText } from "./flow.ts";

// The guided flow: build your own prior authorization flow. The owner's
// questions, in his order, relayed on 6 December 2026: which EHR, does it
// have an API, save the key safely, one test patient ID, earlier letters
// that worked, and a large company with microservices or a small job with
// one button. Then the plan, with his defaults.
//
// The server must never be handed a key or patient data. Its answers are
// short choices, and one EHR name.

describe("the steps", () => {
  test("are his six questions in his order, and then the plan", () => {
    expect(STEPS.map((step) => step.id)).toEqual([
      "ehr",
      "api",
      "key",
      "patient",
      "letters",
      "size",
      "plan",
    ]);
  });

  test("the key and the test patient stay on the visitor's machine, never in the chat", () => {
    for (const id of ["key", "patient"]) {
      const text = stepText(STEPS.findIndex((step) => step.id === id) + 1, {});
      expect(text, id).toMatch(/\.env/);
      expect(text, id).toMatch(/new terminal/);
      expect(text, id).toMatch(
        /Do not paste it into this chat|not into this chat/i,
      );
    }
  });

  test("the earlier letters stay in the visitor's own project, with patient details taken out", () => {
    const text = stepText(5, {});
    expect(text).toMatch(/your own project/);
    expect(text).toMatch(/patient details taken out/);
    expect(text).toMatch(/not into this chat/i);
  });

  test("every step says which step it is, and what to call next", () => {
    for (let step = 1; step <= 6; step += 1) {
      const text = stepText(step, {});
      expect(text).toContain(`Step ${String(step)} of 7`);
      expect(text).toContain(`step ${String(step + 1)}`);
    }
    expect(stepText(7, { size: "small" })).toContain("Step 7 of 7");
  });

  test("the plan for a small job is one function behind one button", () => {
    const text = stepText(7, { size: "small", has_api: "yes" });
    expect(text).toMatch(/One function behind one button/);
    expect(text).not.toMatch(/POST \/v1\/letters/);
  });

  test("the plan for a large company is still one service to start, split when there is a reason", () => {
    const text = stepText(7, { size: "large", has_api: "yes" });
    expect(text).toMatch(/one service to start/i);
    expect(text).toMatch(/split it when there is a reason/i);
    expect(text).toMatch(/POST \/v1\/letters/);
  });

  test("the plan holds his defaults, whatever the size", () => {
    for (const size of ["small", "large"] as const) {
      const text = stepText(7, { size });
      expect(text, size).toMatch(/Idempotency-Key/);
      expect(text, size).toMatch(/a person checks and signs every letter/i);
      expect(text, size).toMatch(/timeout/i);
      expect(text, size).toMatch(/request ID/);
      expect(text, size).toMatch(/\.env/);
      expect(text, size).toMatch(/no patient data in the logs/i);
    }
  });

  test("the plan marks what still waits on him", () => {
    const text = stepText(7, { size: "small" });
    expect(text).toMatch(/Waits on Jeremiah/);
    for (const open of ["language", "model"]) {
      expect(text).toMatch(new RegExp(open, "i"));
    }
  });

  test("with no API, the plan starts from an export", () => {
    expect(stepText(7, { size: "small", has_api: "no" })).toMatch(/export/i);
  });

  test("the plan before the size is known asks for it first", () => {
    expect(stepText(7, {})).toMatch(/answer step 6 first/i);
  });

  test("never speaks as him: no first person, and his choices are named as his", () => {
    for (let step = 1; step <= 7; step += 1) {
      const text = stepText(step, { size: "small" });
      expect(text, String(step)).not.toMatch(/\b(I|I'm|I've|my|me)\b/);
    }
    expect(stepText(7, { size: "small" })).toMatch(/Jeremiah's defaults/);
  });

  test("the EHR's name, when given, is said back, as plain text", () => {
    expect(stepText(2, { ehr: "Sample EHR" })).toContain("Sample EHR");
  });
});

describe("the answers it takes", () => {
  test("takes a step and the answers so far", () => {
    expect(
      checkAnswers({
        step: 3,
        answers: { ehr: "Sample EHR", has_api: "yes" },
      }),
    ).toEqual({
      ok: true,
      step: 3,
      answers: { ehr: "Sample EHR", has_api: "yes" },
    });
  });

  test("takes a step with no answers", () => {
    expect(checkAnswers({ step: 1 })).toEqual({
      ok: true,
      step: 1,
      answers: {},
    });
  });

  test.each([
    ["no step", {}],
    ["a step below 1", { step: 0 }],
    ["a step above 7", { step: 8 }],
    ["a step that is not a whole number", { step: 2.5 }],
    ["a step as text", { step: "2" }],
    ["answers that are not an object", { step: 2, answers: "yes" }],
    ["an answer it does not know", { step: 2, answers: { notes: "x" } }],
    ["a choice it does not know", { step: 2, answers: { size: "medium" } }],
    ["more than it asks for", { step: 2, extra: true }],
  ])("refuses %s", (_, input) => {
    const result = checkAnswers(input);
    expect(result.ok).toBe(false);
  });

  test.each([
    ["an API key", "sk-live-0123456789abcdefABCDEF"],
    ["a token", "Bearer abcdefghijklmnop"],
    ["a long run of letters and digits", "a1b2c3d4e5f6g7h8i9j0"],
    ["an ID number", "Patient 12345"],
    ["a date", "1970-01-01"],
    ["an email address", "someone@example.com"],
    ["a name that is too long", "A".repeat(41)],
    ["a line break", "Sample\nEHR"],
  ])(
    "refuses %s as an EHR's name, and says to keep it on the visitor's machine",
    (_, ehr) => {
      const result = checkAnswers({ step: 2, answers: { ehr } });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toMatch(/not into this chat/i);
        // The refusal never says the value back.
        expect(result.reason).not.toContain(ehr);
      }
    },
  );

  test.each([
    "Sample EHR",
    "Example Health Records",
    "O'Neil Charts",
    "EHR-One (cloud)",
  ])("takes %j as an EHR's name", (ehr) => {
    expect(checkAnswers({ step: 2, answers: { ehr } }).ok).toBe(true);
  });
});
