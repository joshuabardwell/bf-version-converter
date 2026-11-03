import { test } from "node:test";
import assert from "node:assert/strict";
import { latestWins } from "./latest.ts";

// A promise settled by hand, so answers can arrive in any order.
const deferred = <T,>() => {
  let resolve!: (v: T) => void, reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const spy = () => {
  const calls: unknown[] = [];
  return { calls, fn: (v: unknown) => { calls.push(v); } };
};

test("a lone request's answer lands, success or failure", async () => {
  const seq = latestWins();
  const ok = spy(), fail = spy();
  await seq.run(Promise.resolve("a"), ok.fn, fail.fn);
  assert.deepEqual(ok.calls, ["a"]);
  await seq.run(Promise.reject(new Error("boom")), ok.fn, fail.fn);
  assert.deepEqual(fail.calls.map((e) => (e as Error).message), ["boom"]);
  assert.deepEqual(ok.calls, ["a"]);
});

test("an earlier request's late answer is dropped; the latest lands whichever order they settle", async () => {
  const seq = latestWins();
  const first = deferred<string>(), second = deferred<string>();
  const ok = spy(), fail = spy();
  const p1 = seq.run(first.promise, ok.fn, fail.fn);
  const p2 = seq.run(second.promise, ok.fn, fail.fn);
  second.resolve("second");
  first.resolve("first");  // arrives after the newer request was answered
  await Promise.all([p1, p2]);
  assert.deepEqual(ok.calls, ["second"]);
  assert.deepEqual(fail.calls, []);
});

test("a stale failure is dropped too, and a stale success never clears a newer failure", async () => {
  const seq = latestWins();
  const first = deferred<string>(), second = deferred<string>();
  const ok = spy(), fail = spy();
  const p1 = seq.run(first.promise, ok.fn, fail.fn);
  const p2 = seq.run(second.promise, ok.fn, fail.fn);
  first.reject(new Error("old failure"));
  second.reject(new Error("new failure"));
  await Promise.all([p1, p2]);
  assert.deepEqual(fail.calls.map((e) => (e as Error).message), ["new failure"]);
  const third = deferred<string>(), fourth = deferred<string>();
  const p3 = seq.run(third.promise, ok.fn, fail.fn);
  const p4 = seq.run(fourth.promise, ok.fn, fail.fn);
  fourth.reject(new Error("newest failure"));
  third.resolve("stale success");
  await Promise.all([p3, p4]);
  assert.deepEqual(ok.calls, []);
  assert.deepEqual(fail.calls.map((e) => (e as Error).message), ["new failure", "newest failure"]);
});

test("cancel retires what is in flight; the next request lands as usual", async () => {
  const seq = latestWins();
  const d = deferred<string>();
  const ok = spy(), fail = spy();
  const p = seq.run(d.promise, ok.fn, fail.fn);
  seq.cancel();
  d.resolve("cancelled");
  await p;
  assert.deepEqual(ok.calls, []);
  await seq.run(Promise.resolve("after"), ok.fn, fail.fn);
  assert.deepEqual(ok.calls, ["after"]);
  seq.cancel();  // nothing in flight: harmless
  await seq.run(Promise.resolve("again"), ok.fn, fail.fn);
  assert.deepEqual(ok.calls, ["after", "again"]);
});
