import { useEffect, useRef, useState } from 'react';
import {
  getWorkflowIdResult,
  getWorkflowIdRunsRidResult,
  type WorkflowResultResponse
} from '#api/generated/api.js';
import { normalizeWorkflowStatus } from '#utils/normalize_workflow_status.js';
import { isTerminalStatus } from '#utils/format_workflow_result.js';
import { createBoundedCache } from '#views/dev/utils/bounded_cache.js';

export interface RunDetail {
  result: WorkflowResultResponse | null;
  loading: boolean;
}

const EMPTY_DETAIL: RunDetail = {
  result: null,
  loading: false
};
const RUN_DETAIL_CACHE_MAX = 50;
const runDetailCache = createBoundedCache<string, RunDetail>( RUN_DETAIL_CACHE_MAX );

// Result fetches are best-effort. Many statuses (in-progress, failed, cancelled)
// don't have a fully-formed result at any given moment, and that's expected —
// the caller falls back to EMPTY_DETAIL and the UI renders whatever's there.
const fetchResult = async ( workflowId: string, runId: string | undefined ): Promise<WorkflowResultResponse | null> => {
  try {
    const response = runId ?
      await getWorkflowIdRunsRidResult( workflowId, runId ) :
      await getWorkflowIdResult( workflowId );
    const data = response.data as WorkflowResultResponse;
    return {
      ...data,
      status: normalizeWorkflowStatus( data.status )
    } as WorkflowResultResponse;
  } catch {
    return null;
  }
};

// The cache is intentionally only populated for terminal statuses — partial results
// from a still-running workflow would otherwise stick and stall the UI when the run
// eventually finishes. `isTerminalStatus` is shared with `workflow monitor`.
export const isTerminalRunStatus = ( status: string | null | undefined ): boolean =>
  isTerminalStatus( status ) !== undefined;

/**
 * Loads the API result for a run selected in the Recent Runs list.
 *
 * @param workflowId - Selected workflow id, if any
 * @param runId - Selected run id, if any
 * @param status - Polled run status; a change re-fetches while the run is open
 */
export const useRunDetail = (
  workflowId: string | undefined,
  runId: string | undefined,
  status?: string
): RunDetail => {
  const [ detail, setDetail ] = useState<RunDetail>( EMPTY_DETAIL );
  const fetchIdRef = useRef( 0 );

  useEffect( () => {
    if ( !workflowId ) {
      setDetail( EMPTY_DETAIL );
      return;
    }

    // The cache only ever holds terminal-status entries (see below), so
    // a hit here is always safe to reuse without a network roundtrip.
    const key = `${workflowId}:${runId ?? 'latest'}`;
    const cached = runDetailCache.get( key );
    if ( cached ) {
      setDetail( cached );
      return;
    }

    const id = ++fetchIdRef.current;
    setDetail( { ...EMPTY_DETAIL, loading: true } );

    void fetchResult( workflowId, runId ).then( result => {
      if ( fetchIdRef.current !== id ) {
        return;
      }
      const next: RunDetail = {
        result,
        loading: false
      };
      // Only memoize the result once the workflow is done. While it's
      // still running the API returns partial data; a follow-up status
      // change re-fires this effect and we re-fetch fresh.
      if ( isTerminalRunStatus( result?.status ) ) {
        runDetailCache.set( key, next );
      }
      setDetail( next );
    } );
    // `status` is in the dep array so a run flipping running → completed
    // (the runs list polls every 2s) re-fires the effect and pulls the
    // fresh output, instead of pinning to the partial result captured
    // mid-run.
  }, [ workflowId, runId, status ] );

  return detail;
};
