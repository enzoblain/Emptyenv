// Read-only GitHub REST calls that wait for the rate limit instead of failing.
// The token is only ever put in the request header.

/** Most rate limits waited out for one request: each wait should be the last. */
const MAX_WAITS = 10;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export type Get = (path: string, accept?: string) => Promise<Response | null>;

/**
 * A client for `GET` requests on api.github.com.
 *
 * @param request and wait are replaced in tests.
 */
export function github(token: string, log: (line: string) => void, request: typeof fetch = fetch, wait = pause): Get {
  /**
   * @returns the response, or `null` when the repository is gone, empty or blocked.
   * @throws on any other answer, so that nothing unread is counted as not asking,
   * after five attempts for network and server errors, and ten waits for the rate limit.
   */
  return async function get(path: string, accept = "application/vnd.github+json"): Promise<Response | null> {
    for (let failures = 0, waits = 0; ; ) {
      let response: Response;
      try {
        response = await request(`https://api.github.com${path}`, {
          headers: { authorization: `Bearer ${token}`, accept, "user-agent": "problem-count" },
          signal: AbortSignal.timeout(60_000),
        });
      } catch (error) {
        if (++failures === 5) throw error;
        await wait(2000 * failures);
        continue;
      }
      if (response.ok) return response;
      if ([404, 409, 451].includes(response.status)) return null;
      const retryAfter = Number(response.headers.get("retry-after"));
      const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
      const refusal = response.status === 403 || response.status === 429;
      const message = refusal ? await response.text() : "";
      if (response.status === 403 && /repository access blocked/i.test(message)) return null;
      const limited = refusal && (retryAfter || exhausted || response.status === 429 || /rate limit/i.test(message));
      if (limited && ++waits > MAX_WAITS) throw new Error(`GitHub still refuses after ${MAX_WAITS} waits for its rate limit`);
      // The headers decide: a rate limit can come with an empty body.
      if (refusal && (retryAfter || exhausted)) {
        const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
        const delay = retryAfter ? retryAfter * 1000 : Math.max(reset - Date.now(), 0) + 1000;
        log(`rate limit: waiting ${Math.ceil(delay / 1000)} s`);
        await wait(delay);
      } else if (response.status === 429 || /rate limit/i.test(message)) {
        // The secondary limit does not always say how long to wait.
        log("rate limit: waiting 60 s");
        await wait(60_000);
      } else if (response.status < 500 || ++failures === 5) {
        throw new Error(`GitHub answered ${response.status} to a ${path.split("?")[0]!.split("/")[1]} request`);
      } else {
        await wait(2000 * failures);
      }
    }
  };
}
