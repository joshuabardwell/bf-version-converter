// "Latest wins" for requests answered out of order: an answer lands only if no later request has
// started since, and cancel() retires everything in flight. Pure, so useEngine's guard is testable.

export interface Latest {
  /** Starts a request: `ok` or `fail` runs with its answer unless a later request (or a cancel) came
   *  first. Resolves once the answer has been handled, landed or not. */
  run<T>(request: Promise<T>, ok: (r: T) => void, fail: (e: Error) => void): Promise<void>;
  /** Retires every request in flight: none of their answers land. */
  cancel(): void;
}

export function latestWins(): Latest {
  let last = 0;
  return {
    run(request, ok, fail) {
      const id = ++last;
      return request.then((r) => { if (id === last) ok(r); },
                          (e: Error) => { if (id === last) fail(e); });
    },
    cancel() { last++; },
  };
}
