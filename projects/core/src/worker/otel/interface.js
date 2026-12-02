/**
 * The pieces the worker plugs into Temporal to emit spans. The defaults are blank, used when OpenTelemetry is off.
 */
export class InstrumentationInterface {
  /** Activity interceptor factories, and the workflow interceptor module paths added to the bundle. */
  interceptors = {
    activity: [],
    workflow: []
  };
  /** Sinks the workflow interceptors call from the sandbox. */
  sinks = {};
  /**
   * Exports the spans still queued, waiting at most `timeoutMs`. Never throws.
   * @type {( timeoutMs: number ) => Promise<void> | void}
   */
  flush = () => {};
}
