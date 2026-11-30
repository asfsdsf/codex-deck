import assert from "node:assert/strict";
import test from "node:test";
import {
  compareVersions,
  isValidVersionRange,
  parseVersion,
  satisfiesVersionRange,
} from "../../api/plugins/semver";

const satisfies = (version: string, range: string) =>
  satisfiesVersionRange(version, range);

test("versions compare by semantic version precedence", () => {
  const order = [
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.0.1",
    "1.2.0",
    "2.0.0",
  ];
  for (let index = 1; index < order.length; index++)
    assert.equal(
      compareVersions(
        parseVersion(order[index - 1])!,
        parseVersion(order[index])!,
      ),
      -1,
      `${order[index - 1]} < ${order[index]}`,
    );
  assert.equal(
    compareVersions(parseVersion("1.2.3+build.1")!, parseVersion("v1.2.3")!),
    0,
  );
  assert.equal(parseVersion("1.2"), null);
  assert.equal(parseVersion("01.2.3"), null);
});

test("comparators: >=, >, <, <=, = and bare versions", () => {
  assert.equal(satisfies("1.2.1", ">=1.2.1"), true);
  assert.equal(satisfies("1.2.0", ">=1.2.1"), false);
  assert.equal(satisfies("1.10.0", ">=1.2.1"), true);
  assert.equal(satisfies("1.2.1", ">1.2.1"), false);
  assert.equal(satisfies("1.2.1", "<=1.2.1"), true);
  assert.equal(satisfies("1.2.1", "=1.2.1"), true);
  assert.equal(satisfies("1.2.2", "1.2.1"), false);
  assert.equal(satisfies("1.2.1", ">= 1.2.1"), true);
});

test("ranges: larger than 2.1 and less than 3.0.0", () => {
  for (const range of [">2.1 <3.0.0", ">2.1, <3.0.0", "> 2.1 < 3.0.0"]) {
    assert.equal(satisfies("2.1.0", range), false, range);
    assert.equal(satisfies("2.1.1", range), true, range);
    assert.equal(satisfies("2.9.9", range), true, range);
    assert.equal(satisfies("3.0.0", range), false, range);
    assert.equal(satisfies("3.0.0-beta.1", range), true, range);
  }
});

test("caret, tilde, x-ranges, hyphen ranges and alternatives", () => {
  assert.equal(satisfies("1.9.0", "^1.2.3"), true);
  assert.equal(satisfies("2.0.0", "^1.2.3"), false);
  assert.equal(satisfies("0.2.9", "^0.2.3"), true);
  assert.equal(satisfies("0.3.0", "^0.2.3"), false);
  assert.equal(satisfies("1.2.9", "~1.2.3"), true);
  assert.equal(satisfies("1.3.0", "~1.2.3"), false);
  assert.equal(satisfies("1.2.7", "1.2.x"), true);
  assert.equal(satisfies("1.3.0", "1.2"), false);
  assert.equal(satisfies("1.99.0", "1.x"), true);
  assert.equal(satisfies("5.0.0", "*"), true);
  assert.equal(satisfies("5.0.0", ""), true);
  assert.equal(satisfies("1.5.0", "1.2.3 - 1.5"), true);
  assert.equal(satisfies("1.6.0", "1.2.3 - 1.5"), false);
  assert.equal(satisfies("2.0.0", "1.2.3 - 2.0.0"), true);
  assert.equal(satisfies("3.1.0", "^1.0.0 || ^3.0.0"), true);
  assert.equal(satisfies("2.1.0", "^1.0.0 || ^3.0.0"), false);
});

test("invalid ranges are rejected and never satisfied", () => {
  for (const range of [">=", "1.2.3.4", "abc", "^1.0.0 ||", ">=1.0.0 <"])
    assert.equal(isValidVersionRange(range), false, range);
  assert.equal(satisfies("1.0.0", "abc"), false);
  assert.equal(satisfies("not-a-version", ">=1.0.0"), false);
  assert.equal(satisfiesVersionRange("1.0.0", null), true);
});
