export const ACTIVITY_GET_TRACE_DESTINATIONS = '__internal#getTraceDestinations';
export const ACTIVITY_SEND_HTTP_REQUEST = '__internal#sendHttpRequest';
export const WORKFLOW_CATALOG = '$catalog';

export const INVOKE_ACTIVITY_SYMBOL = Symbol.for( '@outputai/core:__invoke_activity' );
export const METADATA_ACCESS_SYMBOL = Symbol( '__metadata' );
export const WORKER_LOGGER_SYMBOL = Symbol.for( '@outputai/core:__worker_logger' );

export const ComponentType = {
  EVALUATOR: 'evaluator',
  INTERNAL_STEP: 'internal_step',
  STEP: 'step',
  WORKFLOW: 'workflow'
};

export const LifecycleEvent = {
  START: 'start',
  END: 'end',
  ERROR: 'error'
};

export const BusEventType = {
  WORKFLOW_END: 'workflow:end',
  WORKFLOW_ERROR: 'workflow:error',
  WORKFLOW_LOG: 'workflow:log',
  WORKFLOW_START: 'workflow:start',

  ACTIVITY_END: 'activity:end',
  ACTIVITY_ERROR: 'activity:error',
  ACTIVITY_LOG: 'activity:log',
  ACTIVITY_START: 'activity:start',

  WORKER_ERROR: 'worker:error',
  WORKER_LOG: 'worker:log',

  HTTP_REQUEST: 'http:request',
  HTTP_COST: 'http:cost',

  LLM_REQUEST: 'llm:request',
  LLM_METERING: 'llm:metering',
  LLM_COST_LEGACY: 'llm:cost'
};

export const WorkflowSpecialOutput = {
  CONTINUED_AS_NEW: '<<continued_as_new>>'
};

export const ActivitySpecialOutput = {
  ASYNC_HANDOFF: '<<async_handoff>>'
};
