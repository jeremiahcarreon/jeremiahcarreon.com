// The guided flow: build your own prior authorization flow.
//
// The questions are the owner's, in his order, relayed on 6 December
// 2026. The defaults are his, from the approved service defaults and the
// draft plan for the developer landing zone. What he has not decided yet
// is marked as waiting on him.
//
// The server never takes a key, a patient's details, or a letter. Its
// answers are short choices, and one EHR name. The text speaks about him,
// and never as him.

export interface Answers {
  ehr?: string;
  has_api?: "yes" | "no" | "not sure";
  key_saved?: "yes" | "no";
  test_patient_ready?: "yes" | "no";
  earlier_letters?: "yes" | "no";
  size?: "small" | "large";
}

interface Step {
  id: string;
  title: string;
  /** The words for this step, given the answers so far. */
  text: (answers: Answers) => string[];
}

const TOOL = "build_prior_authorization";

/** Where secrets and patient details go: never here. */
const KEEP_LOCAL =
  "Put it in a .env file that git ignores, or in a new terminal as an environment variable. Do not paste it into this chat.";

export const STEPS: Step[] = [
  {
    id: "ehr",
    title: "Which EHR",
    text: () => [
      "Which EHR system does the visitor use? Ask for its name only.",
      "Nothing else about their setup goes into this chat.",
    ],
  },
  {
    id: "api",
    title: "Does it have an API",
    text: (answers) => [
      `Does ${answers.ehr ?? "the EHR"} have an API the flow can call?`,
      "Many EHRs offer a FHIR API, often with a sandbox for testing. The vendor's developer docs say.",
      "Jeremiah's default: start in the vendor's sandbox, never against live records.",
    ],
  },
  {
    id: "key",
    title: "Save the key safely",
    text: () => [
      "Have the visitor make an API key for the sandbox, on their own machine.",
      KEEP_LOCAL,
      "Commit an example env file that names every setting, and keep the real one out of git.",
      "Ask only whether the key is saved. Never ask for the key.",
    ],
  },
  {
    id: "patient",
    title: "One test patient",
    text: () => [
      "Pick one test patient ID from the sandbox, or one the visitor chooses. Use a test patient, never a real one.",
      `Keep the ID with the key, as PATIENT_ID. ${KEEP_LOCAL}`,
      "Ask only whether it is ready.",
    ],
  },
  {
    id: "letters",
    title: "Earlier letters that worked",
    text: () => [
      "Does the visitor have earlier prior authorization letters that worked?",
      "If so, they go in a folder in your own project, such as letters/, with patient details taken out. Or the visitor types one there. They go into that folder, not into this chat.",
      "The letters show the flow how a letter that worked reads: what was asked for, what was tried first, and why this is the next step.",
    ],
  },
  {
    id: "size",
    title: "Large company or small job",
    text: () => [
      "Is this a large company with microservices, or a small job that needs one button?",
    ],
  },
  {
    id: "plan",
    title: "The plan",
    text: (answers) => {
      if (answers.size === undefined) {
        return [
          "Answer step 6 first: a large company with microservices, or a small job with one button.",
        ];
      }
      const shape =
        answers.size === "small"
          ? [
              "One function behind one button. It fetches the patient, picks the fields, drafts the letter from the earlier letters, and shows it for review. Then it goes out by mail, fax, or email.",
            ]
          : [
              "Still one service to start, next to the services already there, with one endpoint: POST /v1/letters. Split it when there is a reason.",
            ];
      const source =
        answers.has_api === "no"
          ? [
              "With no API, start from an export the EHR can make, and keep the rest of the plan the same.",
            ]
          : [];
      return [
        "Jeremiah's defaults:",
        ...shape,
        ...source,
        "- The key and the test patient ID live in .env, out of git. No patient data in the logs.",
        "- Every request body is checked against a schema before anything runs.",
        "- A timeout on everything that waits: the EHR, the model, and the send.",
        "- One JSON log line per event, with a request ID.",
        "- An Idempotency-Key on every send, so a letter goes out once.",
        "- A person checks and signs every letter before it goes out.",
        "- Tests from the first commit, with one replay of the test patient.",
        "Waits on Jeremiah, not decided yet: which language, which model drafts the letter, and whether many small services should ever be the default.",
      ];
    },
  },
];

/** The text of one step, for the agent to work through with the visitor. */
export function stepText(step: number, answers: Answers): string {
  const at = STEPS[step - 1];
  if (at === undefined) return `There is no step ${String(step)}.`;
  const lines = [
    `Step ${String(step)} of ${String(STEPS.length)}: ${at.title}.`,
    "",
    ...at.text(answers),
  ];
  if (step < STEPS.length) {
    lines.push(
      "",
      `When the visitor answers, call ${TOOL} with step ${String(step + 1)} and the answers so far.`,
    );
  }
  return lines.join("\n");
}

const CHOICES: Record<string, readonly string[] | undefined> = {
  has_api: ["yes", "no", "not sure"],
  key_saved: ["yes", "no"],
  test_patient_ready: ["yes", "no"],
  earlier_letters: ["yes", "no"],
  size: ["small", "large"],
};

/** An EHR's name: plain words of letters, and nothing like a key or an ID. */
const NAME = /^[A-Za-z][A-Za-z .&'()-]{0,39}$/;
const LONG_WORD = /[A-Za-z]{16,}/;
const SECRET_WORD = /\b(bearer|token|secret|password|key)\b/i;

const REFUSED_NAME =
  "That does not look like an EHR's name. Keys, IDs, and patient details go in a file or a new terminal on your own machine, not into this chat.";
const REFUSED_SHAPE = `This tool takes a step from 1 to ${String(STEPS.length)}, and short answers: ehr (a name), has_api, key_saved, test_patient_ready, earlier_letters, and size. Keys and patient details go in a file on your own machine, not into this chat.`;

export type Checked =
  { ok: true; step: number; answers: Answers } | { ok: false; reason: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The tool's input, checked. Anything it does not ask for is refused. */
export function checkAnswers(input: unknown): Checked {
  const refused = (reason: string): Checked => ({ ok: false, reason });
  if (!isRecord(input)) return refused(REFUSED_SHAPE);
  for (const key of Object.keys(input)) {
    if (key !== "step" && key !== "answers") return refused(REFUSED_SHAPE);
  }
  const { step } = input;
  if (
    typeof step !== "number" ||
    !Number.isInteger(step) ||
    step < 1 ||
    step > STEPS.length
  ) {
    return refused(REFUSED_SHAPE);
  }
  const given = input.answers ?? {};
  if (!isRecord(given)) return refused(REFUSED_SHAPE);
  const answers: Record<string, string> = {};
  for (const [key, value] of Object.entries(given)) {
    if (typeof value !== "string") return refused(REFUSED_SHAPE);
    if (key === "ehr") {
      if (
        !NAME.test(value) ||
        LONG_WORD.test(value) ||
        SECRET_WORD.test(value)
      ) {
        return refused(REFUSED_NAME);
      }
    } else {
      const choices = Object.hasOwn(CHOICES, key) ? CHOICES[key] : undefined;
      if (choices === undefined || !choices.includes(value)) {
        return refused(REFUSED_SHAPE);
      }
    }
    answers[key] = value;
  }
  return { ok: true, step, answers };
}
