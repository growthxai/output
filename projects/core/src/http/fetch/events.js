import { stepEventBus } from '#bus';
import { BusEventType } from '#consts';

export const emitError = ( { requestId, method, url, status, durationMs } ) =>
  stepEventBus.emit( BusEventType.HTTP_REQUEST, { requestId, method, url, status, durationMs, outcome: 'error' } );

export const emitSuccess = ( { requestId, method, url, status, durationMs } ) =>
  stepEventBus.emit( BusEventType.HTTP_REQUEST, { requestId, method, url, status, durationMs, outcome: 'success' } );

export const emitFailure = ( { requestId, method, url, error, durationMs } ) =>
  stepEventBus.emit( BusEventType.HTTP_REQUEST, { requestId, method, url, status: undefined, durationMs, error, outcome: 'failure' } );
