// Minimal contract for the Grafana-hosted k6 APIs used by the FA check.
// k6 supplies these modules at runtime; they are not Node dependencies.
declare module 'k6' {
  export function check<Value>(
    value: Value,
    checks: Record<string, (value: Value) => boolean>
  ): boolean;
}

declare module 'k6/execution' {
  const exec: { test: { abort(message: string): never } };
  export default exec;
}

declare module 'k6/http' {
  export interface ProbeResponse {
    status: number;
    body: string | null;
    json(selector: string): unknown;
  }

  export type ProbeRequest = ['GET', string, null, { redirects: number; timeout: string }];

  const http: {
    batch(requests: Record<string, ProbeRequest>): Record<string, ProbeResponse | undefined>;
  };
  export default http;
}
