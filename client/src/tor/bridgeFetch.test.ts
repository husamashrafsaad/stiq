import {fetchFreshBridges} from './bridgeFetch';

/**
 * A fetch stub that never settles on its own — it only rejects (like a real aborted fetch
 * would) once the RequestInit's AbortSignal fires. Lets us prove the moat attempts are
 * properly wired to an AbortController instead of racing a detached timeout that leaves the
 * losing fetch running in the background.
 */
function abortableFetchMock(): jest.Mock {
  return jest.fn((_url: string, opts?: RequestInit) => {
    return new Promise((_resolve, reject) => {
      opts?.signal?.addEventListener('abort', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  });
}

describe('fetchFreshBridges abort hygiene', () => {
  const realFetch = global.fetch;

  afterEach(() => {
    global.fetch = realFetch;
    jest.useRealTimers();
  });

  it('aborts each losing moat attempt via its own AbortController instead of leaking it', async () => {
    jest.useFakeTimers();
    const fetchMock = abortableFetchMock();
    global.fetch = fetchMock as unknown as typeof fetch;

    const promise = fetchFreshBridges('webtunnel');

    // The direct attempt has fired but must not be aborted before its timeout elapses.
    await jest.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const firstOpts = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const firstSignal = firstOpts.signal as AbortSignal;
    expect(firstSignal.aborted).toBe(false);

    // Once the 15s per-attempt budget elapses, the direct attempt's own controller aborts it
    // (rather than a detached `timeout()` promise racing ahead while the fetch keeps running),
    // and the code falls through to the domain-fronted attempt.
    await jest.advanceTimersByTimeAsync(15_000);
    expect(firstSignal.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondOpts = fetchMock.mock.calls[1]?.[1] as RequestInit;
    const secondSignal = secondOpts.signal as AbortSignal;
    expect(secondSignal.aborted).toBe(false);

    // Same for the fronted attempt.
    await jest.advanceTimersByTimeAsync(15_000);
    expect(secondSignal.aborted).toBe(true);

    // webtunnel has no github fallback, so both moat attempts failing means an empty result.
    await expect(promise).resolves.toEqual([]);
  });

  it('passes a Host override header on the fronted attempt without disturbing abort wiring', async () => {
    jest.useFakeTimers();
    const fetchMock = abortableFetchMock();
    global.fetch = fetchMock as unknown as typeof fetch;

    const promise = fetchFreshBridges('webtunnel');
    await jest.advanceTimersByTimeAsync(15_000); // fail the direct attempt
    await jest.advanceTimersByTimeAsync(0);

    const frontedOpts = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect((frontedOpts.headers as Record<string, string>)['Host']).toBe(
      'bridges.torproject.org',
    );

    await jest.advanceTimersByTimeAsync(15_000); // fail the fronted attempt too
    await expect(promise).resolves.toEqual([]);
  });
});
