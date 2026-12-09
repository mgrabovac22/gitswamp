import { describe, expect, it } from "vitest";
import {
  PRE_REQUEST_SCRIPT_HINT,
  TEST_SCRIPT_HINT,
  runPreRequestScript,
  runTests,
} from "@/features/repository/http-client/httpClientScripts";
import type { HttpResponseData } from "@/features/repository/http-client/httpClient.types";

function response(overrides: Partial<HttpResponseData> = {}): HttpResponseData {
  return {
    status: 200,
    statusText: "OK",
    headers: [
      { name: "Content-Type", value: "application/json" },
      { name: "Set-Cookie", value: "a=1" },
      { name: "Set-Cookie", value: "b=2" },
    ],
    body: JSON.stringify({ user: { id: 7 }, items: [1, 2] }),
    bodyBase64: null,
    isBinary: false,
    sizeBytes: 123,
    durationMs: 45,
    finalUrl: "https://example.com/api",
    ...overrides,
  };
}

describe("pre-request scripts", () => {
  it("reports not ran for empty scripts", () => {
    expect(runPreRequestScript("", {})).toEqual({ ran: false, error: null });
    expect(runPreRequestScript("   \n  ", {})).toEqual({ ran: false, error: null });
  });

  it("sets, gets, unsets and stringifies variables", () => {
    const variables: Record<string, string> = { existing: "value" };
    const result = runPreRequestScript(`
      pm.environment.set("token", 42);
      pm.variables.set("missing", undefined);
      pm.environment.set("object", { a: 1 });
      pm.environment.unset("existing");
      pm.variables.set("copy", pm.environment.get("token"));
    `, variables);
    expect(result).toEqual({ ran: true, error: null });
    expect(variables).toEqual({ token: "42", missing: "", object: "[object Object]", copy: "42" });
  });

  it("returns errors thrown by the script", () => {
    const result = runPreRequestScript("throw new Error('pre failed');", {});
    expect(result).toEqual({ ran: true, error: "pre failed" });
    expect(runPreRequestScript("throw 'plain';", {})).toEqual({ ran: true, error: "plain" });
  });

  it("exposes console-safe logging functions", () => {
    expect(runPreRequestScript("console.log('a'); console.warn('b'); console.error('c');", {})).toEqual({
      ran: true, error: null,
    });
  });

  it("ships non-empty hint constants", () => {
    expect(TEST_SCRIPT_HINT).toContain("pm.test");
    expect(PRE_REQUEST_SCRIPT_HINT).toContain("pm.environment.set");
  });
});

describe("test scripts", () => {
  it("returns no results for an empty script", () => {
    expect(runTests("", { response: response(), variables: {} })).toEqual([]);
    expect(runTests("   ", { response: response(), variables: {} })).toEqual([]);
  });

  it("records passing status and response assertions", () => {
    const results = runTests(`
      pm.test("status", () => {
        pm.expect(pm.response.code).toBe(200);
        pm.expect(pm.response.status).toBe("OK");
        pm.expect(pm.response.responseTime).toBeGreaterThan(10);
        pm.expect(pm.response.responseTime).toBeLessThan(100);
        pm.expect(pm.response.responseSize).toBe(123);
        pm.expect(pm.response.text()).toInclude("user");
      });
    `, { response: response(), variables: {} });
    expect(results).toEqual([{ name: "status", passed: true, message: "" }]);
  });

  it("parses JSON and reports invalid JSON", () => {
    const valid = runTests(`
      pm.test("json", () => {
        pm.expect(pm.response.json().user.id).toBe(7);
      });
    `, { response: response(), variables: {} });
    expect(valid[0]).toEqual({ name: "json", passed: true, message: "" });

    const invalid = runTests(`
      pm.test("json", () => {
        pm.response.json();
      });
    `, { response: response({ body: "not json" }), variables: {} });
    expect(invalid[0]).toMatchObject({
      name: "json",
      passed: false,
      message: "Response body is not valid JSON.",
    });
  });

  it("merges duplicate response headers case-insensitively", () => {
    const results = runTests(`
      pm.test("headers", () => {
        pm.expect(pm.response.headers["set-cookie"]).toBe("a=1, b=2");
        pm.expect(pm.response.headers["content-type"]).toBe("application/json");
      });
    `, { response: response(), variables: {} });
    expect(results[0].passed).toBe(true);
  });

  it("supports deep equality and include checks", () => {
    const results = runTests(`
      pm.test("deep", () => {
        pm.expect(pm.response.json()).toEql({ user: { id: 7 }, items: [1, 2] });
        pm.expect([{ a: 1 }, { b: 2 }]).toInclude({ b: 2 });
        pm.expect("hello world").toInclude("world");
        pm.expect(1).toBeTruthy();
        pm.expect(0).toBeFalsy();
      });
    `, { response: response(), variables: {} });
    expect(results).toEqual([{ name: "deep", passed: true, message: "" }]);
  });

  it("records failures for each expectation", () => {
    const results = runTests(`
      pm.test("eql", () => pm.expect({ a: 1 }).toEql({ a: 2 }));
      pm.test("be", () => pm.expect(1).toBe(2));
      pm.test("truthy", () => pm.expect(0).toBeTruthy());
      pm.test("falsy", () => pm.expect(1).toBeFalsy());
      pm.test("greater", () => pm.expect(1).toBeGreaterThan(2));
      pm.test("less", () => pm.expect(2).toBeLessThan(1));
      pm.test("include string", () => pm.expect("abc").toInclude("z"));
      pm.test("include array", () => pm.expect([1]).toInclude(2));
      pm.test("include invalid type", () => pm.expect(1).toInclude(1));
    `, { response: response(), variables: {} });

    expect(results.map(result => [result.name, result.passed])).toEqual([
      ["eql", false], ["be", false], ["truthy", false], ["falsy", false],
      ["greater", false], ["less", false], ["include string", false],
      ["include array", false], ["include invalid type", false],
    ]);
    expect(results[0].message).toContain("Expected");
    expect(results[2].message).toContain("truthy");
    expect(results[3].message).toContain("falsy");
    expect(results[4].message).toContain("greater than 2");
    expect(results[5].message).toContain("less than 1");
    expect(results[6].message).toContain('include "z"');
    expect(results[7].message).toContain("include 2");
    expect(results[8].message).toContain("toInclude expects");
  });

  it("handles null and non-serialisable actual values", () => {
    const results = runTests(`
      pm.test("null", () => pm.expect(null).toBe(1));
      pm.test("circular", () => {
        const value = {};
        value.self = value;
        pm.expect(value).toEql({ self: {} });
      });
    `, { response: response(), variables: {} });
    expect(results[0]).toMatchObject({ name: "null", passed: false });
    expect(results[1]).toMatchObject({ name: "circular", passed: false });
  });

  it("sets, gets and unsets test variables", () => {
    const variables: Record<string, string> = { existing: "a" };
    const results = runTests(`
      pm.test("variables", () => {
        pm.environment.set("token", 99);
        pm.environment.set("empty", undefined);
        pm.environment.unset("existing");
        pm.variables.set("copy", pm.environment.get("token"));
        pm.expect(pm.variables.get("copy")).toBe("99");
      });
    `, { response: response(), variables });
    expect(results[0].passed).toBe(true);
    expect(variables).toEqual({ token: "99", empty: "", copy: "99" });
  });

  it("records a script-level error", () => {
    const results = runTests("throw new Error('boom');", { response: response(), variables: {} });
    expect(results).toEqual([{ name: "Script error", passed: false, message: "boom" }]);
    expect(runTests("throw 'plain';", { response: response(), variables: {} })[0]).toEqual({
      name: "Script error", passed: false, message: "plain",
    });
  });

  it("keeps the results from tests that ran before a script error", () => {
    const results = runTests(`
      pm.test("first", () => {});
      throw new Error("late");
    `, { response: response(), variables: {} });
    expect(results.map(result => result.name)).toEqual(["first", "Script error"]);
  });

  it("exposes console-safe logging functions", () => {
    const results = runTests("console.log('a'); console.warn('b'); console.error('c');", {
      response: response(), variables: {},
    });
    expect(results).toEqual([]);
  });

  it("uses response defaults for missing bodies", () => {
    const results = runTests(`
      pm.test("body", () => {
        pm.expect(pm.response.text()).toBe("");
      });
    `, { response: response({ body: "" }), variables: {} });
    expect(results[0].passed).toBe(true);
  });
});
