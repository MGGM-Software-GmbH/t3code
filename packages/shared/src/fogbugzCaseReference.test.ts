import { describe, expect, it } from "vite-plus/test";
import { extractSingleFogBugzCaseId } from "./fogbugzCaseReference.ts";

const baseUrl = "https://fogbugz.example/";

describe("extractSingleFogBugzCaseId", () => {
  it.each([
    ["Bitte Fall 54013 zusammenfassen", 54013],
    ["Bearbeite Fall #54013.", 54013],
    ["Fall: 42 analysieren", 42],
    ["Fallnummer 54013 prüfen", 54013],
    ["Fall-Nr. 54013 prüfen", 54013],
    ["FB54013 kurz erklären", 54013],
    ["FB-54013 kurz erklären", 54013],
    ["FB 54013 kurz erklären", 54013],
    ["Read Case 54013", 54013],
    ["Inspect FogBugz #54013", 54013],
    ["See https://fogbugz.example/default.asp?54013.", 54013],
    [
      "See https://fogbugz.example/default.asp?pg=pgEditBug&command=view&ixBug=54013#BugEvent.9",
      54013,
    ],
    ["See https://fogbugz.example/f/cases/54013/some-title", 54013],
    ['Open [FogBugz #42](https://fogbugz.example/default.asp?42 "Read the case")', 42],
    ["Compare notes on Fall 42 (https://fogbugz.example/default.asp?42)", 42],
    ["Im Fall 42 fehlt ein Index", 42],
    ["Fall 42 - Login schlägt fehl", 42],
    ["Fall 42 und Tests prüfen", 42],
    ["Fall 42 und 42", 42],
    ["~~~\ncase 99:\n~~~~\nBitte Fall 42 prüfen", 42],
    ["````ts\ncase 99:\n`````\nBitte Fall 42 prüfen", 42],
  ])("extracts %s -> %s", (text, expected) => {
    expect(extractSingleFogBugzCaseId(text, baseUrl)).toBe(expected);
  });

  it.each([
    "Vergleiche Fall 42 mit Fall 43",
    "Vergleiche Fall 42 und 43",
    "Summarize FogBugz ticket #42 and #43",
    "Siehe Fall 42, 43 und 44",
    "Bearbeite Fall 42-43",
    "Siehe FB 42/43",
    "Siehe Fall 42 bis 45",
    "Fall 42 und https://fogbugz.example/default.asp?43",
    "[FogBugz #42](https://fogbugz.example/default.asp?43)",
    "Review #42 on GitHub",
    "Check Testfall 42 in Playwright",
    "Read docs/prp/FB54013-demo/PRP.md",
    "Wir müssen auf jeden Fall 2 Tests ergänzen",
    "In diesem Fall 3 Spalten prüfen",
    "In this case 2 retries are enough",
    "See https://other.example/default.asp?42",
    "See [Case 42](https://github.com/acme/repo/issues/42)",
    "Log line `Fall 42` crashed",
    "```\ncase 42:\n  break;\n```",
    "    case 42:",
    "\tFall 42",
    "Log:\n\n    Fall 42 failed",
    "Fall 0 is invalid",
    "Fall 9999999999 overflows 32-bit int",
    "In Fall 1.5 Prozent Differenz",
  ])("returns null for ambiguous or non-case input: %s", (text) => {
    expect(extractSingleFogBugzCaseId(text, baseUrl)).toBeNull();
  });
});
