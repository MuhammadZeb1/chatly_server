import assert from "node:assert/strict";
import test from "node:test";
import { normalizePhone as normalizeServerPhone } from "../src/utils/phone";
import { normalizePhone as normalizeMobilePhone } from "../../mobile/utils/phone";

const validCases = [
  ["0300-1234567", "+923001234567"],
  ["+92 300 1234567", "+923001234567"],
  ["00923001234567", "+923001234567"],
  ["923001234567", "+923001234567"],
  ["3001234567", "+923001234567"]
] as const;

for (const [input, expected] of validCases) {
  test(`normalizes ${input}`, () => {
    assert.equal(normalizeServerPhone(input), expected);
    assert.equal(normalizeMobilePhone(input), expected);
  });
}

test("rejects invalid and out-of-range phone numbers", () => {
  for (const input of ["", "abc", "+1234567", "+1234567890123456"]) {
    assert.equal(normalizeServerPhone(input), null);
    assert.equal(normalizeMobilePhone(input), null);
  }
});
