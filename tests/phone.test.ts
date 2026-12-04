import assert from "node:assert/strict";
import test from "node:test";
import { normalizePhone as normalizeServerPhone } from "../src/utils/phone";
import {
  normalizePhone as normalizeMobilePhone,
  splitPhoneNumbers
} from "../../mobile/utils/phone";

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

test("splits local and international phone numbers from message text", () => {
  assert.deepEqual(splitPhoneNumbers("call 0332 9610945 now"), [
    { text: "call " },
    { text: "0332 9610945", phone: "+923329610945" },
    { text: " now" }
  ]);
  assert.deepEqual(splitPhoneNumbers("+92 332 9610945"), [
    { text: "+92 332 9610945", phone: "+923329610945" }
  ]);
  assert.deepEqual(splitPhoneNumbers("03329610945"), [
    { text: "03329610945", phone: "+923329610945" }
  ]);
  assert.deepEqual(splitPhoneNumbers("0332.961.0945"), [
    { text: "0332.961.0945", phone: "+923329610945" }
  ]);
});

test("keeps dates, prices, and labeled reference numbers as plain text", () => {
  assert.deepEqual(splitPhoneNumbers("2026-12-04"), [
    { text: "2026-12-04" }
  ]);
  assert.deepEqual(splitPhoneNumbers("Rs 1,500,000"), [
    { text: "Rs 1,500,000" }
  ]);
  assert.deepEqual(splitPhoneNumbers("Order #12345678"), [
    { text: "Order #12345678" }
  ]);
  assert.deepEqual(splitPhoneNumbers("Order number is 12345678"), [
    { text: "Order number is 12345678" }
  ]);
  assert.deepEqual(splitPhoneNumbers("12345678"), [
    { text: "12345678" }
  ]);
});

test("splits two numbers and numbers at message boundaries", () => {
  assert.deepEqual(
    splitPhoneNumbers("Call 0332 9610945 or +92 300 1234567."),
    [
      { text: "Call " },
      { text: "0332 9610945", phone: "+923329610945" },
      { text: " or " },
      { text: "+92 300 1234567", phone: "+923001234567" },
      { text: "." }
    ]
  );
  assert.deepEqual(splitPhoneNumbers("03329610945 please"), [
    { text: "03329610945", phone: "+923329610945" },
    { text: " please" }
  ]);
  assert.deepEqual(splitPhoneNumbers("Call 03329610945"), [
    { text: "Call " },
    { text: "03329610945", phone: "+923329610945" }
  ]);
});
