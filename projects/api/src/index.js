import express from 'express';
import { z } from 'zod';
import temporalClient from './clients/temporal/index.js';
import { api as apiConfig, isProduction } from '#configs';
import { logger } from '#logger';
import requestIdMiddleware from './middleware/request_id.js';
import { createHttpLoggingMiddleware } from './middleware/http_logger.js';
import errorHandler from './middleware/error_handler.js';
import deprecated from './middleware/deprecated.js';
import { createTraceLogHandler } from './handlers/trace_log.js';
import { createStopHandler, createTerminateHandler, createResultHandler, createInputHandler } from './handlers/workflow_run.js';
import { createWorkflowHistoryHandler } from './handlers/workflow_history.js';
import { createWorkflowHistoryStreamHandler } from './handlers/workflow_history_stream.js';
import { readPinnedRunId } from './handlers/utils.js';
import { runOnce } from '#utils';
import { promisify } from 'node:util';

// Sunset date for the three deprecated `/workflow/:id/{stop,terminate,reset}` shortcuts.
// 90 days after the PR that introduces the pinned-run scheme.
const PINNED_MUTATION_SUNSET = new Date( '2026-07-16T00:00:00Z' ).toUTCString();

// Sunset date for the deprecated `/workflow/.../trace-log` endpoints. Trace-backed tooling
// is replaced by OpenTelemetry; see https://docs.output.ai/operations/opentelemetry.
const TRACE_LOG_SUNSET = new Date( '2027-01-01T00:00:00Z' ).toUTCString();
const TRACE_LOG_SUCCESSOR = 'https://docs.output.ai/operations/opentelemetry';

// Sunset date for the deprecated `/workflow/.../history` and `/history/stream` endpoints.
// Callers should read history from the Temporal TypeScript SDK instead.
const HISTORY_SUNSET = new Date( '2027-02-01T00:00:00Z' ).toUTCString();
const HISTORY_SUCCESSOR = 'https://typescript.temporal.io/api/interfaces/client.WorkflowHandle#fetchhistory';
const HISTORY_STREAM_SUCCESSOR =
  'https://typescript.temporal.io/api/interfaces/proto.temporal.api.workflowservice.v1.IGetWorkflowExecutionHistoryRequest';

// Identifier shape for values that flow into Temporal visibility queries
// (`catalog` and `workflowType`). Mirrors the `OUTPUT_CATALOG_ID` regex from
// `@outputai/core` so a worker-routable id always satisfies the API too.
// Restricting to `[a-z0-9_.@-]` prevents query injection via embedded quotes
// or operators since the value is interpolated into the visibility query string.
const QUERY_IDENTIFIER = /^[a-z0-9_.@-]+$/i;
const queryIdentifier = z.string().regex( QUERY_IDENTIFIER );
const searchAttributesSchema = z.record(
  z.string(),
  z.union( [ z.string(), z.number(), z.boolean(), z.array( z.string() ) ] )
);

/**
 * Resolve the catalog field on workflow run/start request bodies, accepting
 * both `catalog` and the deprecated `taskQueue` alias. When `taskQueue` is
 * supplied, log a deprecation warning so callers can migrate.
 *
 * @param {{ catalog?: string, taskQueue?: string }} body
 * @param {string} route
 * @returns {string|undefined}
 */
const resolveCatalogField = ( body, route ) => {
  if ( body.taskQueue !== undefined ) {
    logger.warn( 'Deprecated body field', { field: 'taskQueue', successor: 'catalog', route } );
  }
  return body.catalog ?? body.taskQueue;
};

const app = express();

const client = await temporalClient.init().catch( e => {
  logger.error( 'Failed to initialize Temporal client', { error: e.message, errorType: e.constructor.name, stack: e.stack } );
  process.exit( 1 );
} );

const stopHandler = createStopHandler( client );
const terminateHandler = createTerminateHandler( client );
const resultHandler = createResultHandler( client );
const inputHandler = createInputHandler( client );
const traceLogHandler = createTraceLogHandler( client );

// Sets payload limit for POST in application/json format. Some workflow have very large payloads
app.use( express.json( { limit: '2mb' } ) );
// Also sets payload limit for POST in application/x-www-form-urlencode format,
app.use( express.urlencoded( { extended: true, limit: '2mb' } ) );
// Request ID tracking
app.use( requestIdMiddleware );
// HTTP request logging via Morgan → Winston
app.use( createHttpLoggingMiddleware() );

/**
 * @swagger
 * /health:
 *   get:
 *     summary: Health check the API
 *     responses:
 *       200:
 *         description: It is healthy
 */
app.get( '/health', ( _req, res ) => {
  res.sendStatus( 200 );
} );

/**
 * @swagger
 * /ready:
 *   get:
 *     summary: Check if the API is ready to answer requests
 *     responses:
 *       200:
 *         description: It is ready
 *       503:
 *         description: It is having problems
 */
app.get( '/ready', ( _req, res ) => {
  res.sendStatus( client.isReady() ? 200 : 503 );
} );

// Auth logic (skip in development mode or for /health endpoint)
app.use( ( req, res, next ) => {
  if ( !isProduction || [ '/health', '/ready' ].includes( req.path ) ) {
    return next();
  }

  const token = req.headers.authorization?.replace( /^Basic\s/, '' );
  return token === apiConfig.authToken ? next() : res.sendStatus( 401 );
} );

// CORS middleware
app.use( ( req, res, next ) => {
  res.header( 'Access-Control-Allow-Origin', '*' );
  res.header( 'Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS' );
  res.header( 'Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization, Last-Event-ID' );

  return req.method === 'OPTIONS' ? res.sendStatus( 200 ) : next();
} );

/**
 * @typedef {Object} TraceData
 * @property {string} [workflowId] - The workflow execution ID
 * @property {Object} [input] - The workflow input
 * @property {Object} [output] - The workflow output
 * @property {Array} [steps] - The workflow execution steps
 */

/**
 * @typedef {Object} TraceLogRemoteResponse
 * @property {"remote"} source - Source type indicator for remote trace
 * @property {TraceData} data - Trace data fetched from S3
 */

/**
 * @typedef {Object} TraceLogLocalResponse
 * @property {"local"} source - Source type indicator for local trace
 * @property {string} localPath - Absolute path to local trace file
 */

/**
 * @typedef {TraceLogRemoteResponse | TraceLogLocalResponse} TraceLogResponse
 */

/**
 * @swagger
 * components:
 *   schemas:
 *     ErrorResponse:
 *       type: object
 *       description: API error body (WorkflowNotFoundError, UnsupportedWorkflowError, WorkflowExecutionTimedOutError, WorkflowNotCompletedError, CatalogNotAvailableError, or server error)
 *       properties:
 *         error:
 *           type: string
 *           description: Error type name (e.g. WorkflowNotFoundError, UnsupportedWorkflowError, CatalogNotAvailableError)
 *         message:
 *           type: string
 *           description: Human-readable error message
 *         workflowId:
 *           type: string
 *           description: Workflow ID when the error is tied to a specific execution (e.g. timeout)
 *           nullable: true
 *     TraceFileTooLargeResponse:
 *       type: object
 *       description: The trace file is bigger than the API serves inline. Download it directly with `downloadUrl`.
 *       required:
 *         - error
 *         - message
 *         - size
 *         - maxSize
 *         - downloadUrl
 *         - expiresAt
 *       properties:
 *         error:
 *           type: string
 *           enum: [TraceFileTooLargeError]
 *         message:
 *           type: string
 *           description: Human-readable error message
 *         size:
 *           type: integer
 *           description: Trace file size in bytes
 *         maxSize:
 *           type: integer
 *           description: Maximum trace file size served inline, in bytes
 *         downloadUrl:
 *           type: string
 *           description: Signed S3 URL to download the trace file directly. Treat it as a secret, it grants read access until it expires.
 *         expiresAt:
 *           type: string
 *           format: date-time
 *           description: When `downloadUrl` stops working
 *     ValidationErrorResponse:
 *       type: object
 *       description: Request body validation failure (Zod)
 *       properties:
 *         error:
 *           type: string
 *           enum: [ValidationError]
 *         message:
 *           type: string
 *           example: Invalid Payload
 *         issues:
 *           type: array
 *           description: Zod validation issues
 *           items:
 *             type: object
 *     JSONSchema:
 *       type: object
 *       additionalProperties: true
 *       properties:
 *         $schema:
 *           type: string
 *         type:
 *           type: string
 *         properties:
 *           type: object
 *           additionalProperties:
 *             $ref: '#/components/schemas/JSONSchema'
 *         items:
 *           $ref: '#/components/schemas/JSONSchema'
 *         required:
 *           type: array
 *           items:
 *             type: string
 *         description:
 *           type: string
 *         additionalProperties:
 *           type: boolean
 *         propertyNames:
 *           type: object
 *           properties:
 *             type:
 *               type: string
 *         anyOf:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/JSONSchema'
 *     Workflow:
 *       type: object
 *       required:
 *         - name
 *       properties:
 *         name:
 *           type: string
 *           description: The name of the workflow
 *         description:
 *           type: string
 *           description: The description of the workflow
 *         path:
 *           type: string
 *           description: Absolute path to the workflow file
 *         inputSchema:
 *           $ref: '#/components/schemas/JSONSchema'
 *         outputSchema:
 *           $ref: '#/components/schemas/JSONSchema'
 *         aliases:
 *           type: array
 *           description: Alternative names that resolve to this workflow
 *           items:
 *             type: string
 *         activities:
 *           type: array
 *           description: The steps and evaluators this workflow can call, sorted by name. Shared steps and evaluators are listed under every workflow.
 *           items:
 *             $ref: '#/components/schemas/Activity'
 *     Activity:
 *       type: object
 *       required:
 *         - name
 *       properties:
 *         name:
 *           type: string
 *           description: The name of the step or evaluator
 *         description:
 *           type: string
 *           description: The description of the step or evaluator
 *         inputSchema:
 *           $ref: '#/components/schemas/JSONSchema'
 *         outputSchema:
 *           $ref: '#/components/schemas/JSONSchema'
 *     TraceInfoV1:
 *       type: object
 *       nullable: true
 *       description: Legacy trace information containing nested destinations
 *       properties:
 *         destinations:
 *           type: object
 *           description: Available destinations for trace data
 *           properties:
 *             local:
 *               type: string
 *               description: Absolute path to local trace file, omitted if not saved locally
 *             remote:
 *               type: string
 *               description: Remote trace location (e.g., S3 URI), omitted if not saved remotely
 *     TraceInfoV2:
 *       type: object
 *       nullable: true
 *       description: Available destinations for trace data
 *       properties:
 *         local:
 *           type: string
 *           description: Absolute path to local trace file, omitted if not saved locally
 *         remote:
 *           type: string
 *           description: Remote trace location (e.g., S3 URI), omitted if not saved remotely
 *     TraceData:
 *       type: object
 *       description: Trace data containing workflow execution details
 *       additionalProperties: true
 *       properties:
 *         workflowId:
 *           type: string
 *           description: The workflow execution ID
 *         input:
 *           type: object
 *           description: The workflow input
 *         output:
 *           type: object
 *           description: The workflow output
 *         steps:
 *           type: array
 *           description: The workflow execution steps
 *           items:
 *             type: object
 *     TraceLogRemoteResponse:
 *       type: object
 *       required:
 *         - source
 *         - runId
 *         - data
 *       properties:
 *         source:
 *           type: string
 *           enum: [remote]
 *           description: Indicates trace was fetched from remote storage
 *         runId:
 *           type: string
 *           description: The specific run id this trace belongs to
 *         data:
 *           $ref: '#/components/schemas/TraceData'
 *     TraceLogLocalResponse:
 *       type: object
 *       required:
 *         - source
 *         - runId
 *         - localPath
 *       properties:
 *         source:
 *           type: string
 *           enum: [local]
 *           description: Indicates trace is available locally
 *         runId:
 *           type: string
 *           description: The specific run id this trace belongs to
 *         localPath:
 *           type: string
 *           description: Absolute path to local trace file
 *     WorkflowRunInfo:
 *       type: object
 *       properties:
 *         workflowId:
 *           type: string
 *           description: Unique identifier for this run
 *         runId:
 *           type: string
 *           description: The specific run id for this execution
 *         workflowType:
 *           type: string
 *           description: Name of the workflow definition
 *         status:
 *           type: string
 *           enum: [running, completed, failed, cancelled, terminated, timed_out, continued_as_new]
 *           description: Current run status
 *         startedAt:
 *           type: string
 *           format: date-time
 *           description: ISO 8601 timestamp of run start
 *         completedAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *           description: ISO 8601 timestamp of completion, or null if still running
 *     WorkflowRunsResponse:
 *       type: object
 *       properties:
 *         runs:
 *           type: array
 *           items:
 *             $ref: '#/components/schemas/WorkflowRunInfo'
 *         count:
 *           type: integer
 *           description: Total number of runs returned
 *     WorkflowStatusResponse:
 *       type: object
 *       properties:
 *         workflowId:
 *           type: string
 *           description: The id of workflow
 *         runId:
 *           type: string
 *           description: The specific run id for this execution
 *         status:
 *           type: string
 *           enum: [cancelled, completed, continued_as_new, failed, running, terminated, timed_out, unspecified]
 *           description: The workflow execution status
 *         startedAt:
 *           type: number
 *           description: An epoch timestamp representing when the workflow started
 *         completedAt:
 *           type: number
 *           description: An epoch timestamp representing when the workflow ended
 *     WorkflowResultStatus:
 *       type: string
 *       enum: [completed, failed, cancelled, terminated, timed_out, continued_as_new]
 *       description: The workflow execution status
 *     SerializedWorkflowError:
 *       type: object
 *       nullable: true
 *       additionalProperties: true
 *       description: Structured error details captured from the workflow or activity failure
 *       properties:
 *         activityType:
 *           type: string
 *           description: Failing activity type, omitted when the failure did not originate in an activity
 *         name:
 *           type: string
 *           description: Original error class name
 *         message:
 *           type: string
 *           description: Original error message
 *     WorkflowResultV1Response:
 *       type: object
 *       deprecated: true
 *       additionalProperties: false
 *       description: Legacy wrapped workflow result
 *       required: [workflowId, runId, status, input, output, trace, error, errorDetails]
 *       properties:
 *         workflowId:
 *           type: string
 *           description: The workflow execution id
 *         runId:
 *           type: string
 *           nullable: true
 *           description: The specific run id for this execution
 *         status:
 *           $ref: '#/components/schemas/WorkflowResultStatus'
 *         input:
 *           nullable: true
 *           description: The original input passed to the workflow, null if unavailable
 *         output:
 *           nullable: true
 *           description: The result of workflow, null if workflow failed
 *         trace:
 *           $ref: '#/components/schemas/TraceInfoV1'
 *         error:
 *           type: string
 *           nullable: true
 *           description: Error message if workflow failed, null otherwise
 *         errorDetails:
 *           type: object
 *           nullable: true
 *           description: Structured failure details if the workflow failed, null otherwise
 *           properties:
 *             message:
 *               type: string
 *               nullable: true
 *               description: Friendly failure message (from the underlying application error)
 *             name:
 *               type: string
 *               nullable: true
 *               description: Error name/type (the original error's class)
 *             retryable:
 *               type: boolean
 *               nullable: true
 *               description: Whether Temporal flagged the failure retryable; null if unknown
 *             activityId:
 *               type: string
 *               nullable: true
 *               description: Failing activity key ("workflow#step"); null if no activity failed
 *             cause:
 *               type: object
 *               nullable: true
 *               additionalProperties: true
 *               description: Sanitized error cause chain (name/message per level, no stack)
 *     WorkflowResultV2Response:
 *       type: object
 *       additionalProperties: false
 *       description: Current workflow result with direct output and memo-based trace information
 *       required: [v, workflowId, runId, status, input, output, trace, error]
 *       properties:
 *         v:
 *           type: string
 *           enum: ['2']
 *           description: Workflow result response version
 *         workflowId:
 *           type: string
 *           description: The workflow execution id
 *         runId:
 *           type: string
 *           nullable: true
 *           description: The specific run id for this execution
 *         status:
 *           $ref: '#/components/schemas/WorkflowResultStatus'
 *         input:
 *           nullable: true
 *           description: The original input passed to the workflow, null if unavailable
 *         output:
 *           nullable: true
 *           description: Direct workflow output, null if no output is available
 *         trace:
 *           $ref: '#/components/schemas/TraceInfoV2'
 *         error:
 *           allOf:
 *             - $ref: '#/components/schemas/SerializedWorkflowError'
 *           nullable: true
 *     WorkflowResultResponse:
 *       oneOf:
 *         - $ref: '#/components/schemas/WorkflowResultV2Response'
 *         - $ref: '#/components/schemas/WorkflowResultV1Response'
 *     WorkflowInputResponse:
 *       type: object
 *       required: [workflowId, runId, input]
 *       properties:
 *         workflowId:
 *           type: string
 *           description: The workflow execution id
 *         runId:
 *           type: string
 *           description: The specific run id the input was read from
 *         input:
 *           description: The first input argument the workflow was started with, null if unavailable
 *     StopWorkflowResponse:
 *       type: object
 *       properties:
 *         workflowId:
 *           type: string
 *         runId:
 *           type: string
 *     TerminateWorkflowResponse:
 *       type: object
 *       properties:
 *         terminated:
 *           type: boolean
 *         workflowId:
 *           type: string
 *         runId:
 *           type: string
 *     ResetWorkflowRequest:
 *       type: object
 *       required: [stepName]
 *       properties:
 *         stepName:
 *           type: string
 *           description: The name of the step to reset after
 *         reason:
 *           type: string
 *           description: Optional reason for the reset
 *     ResetWorkflowResponse:
 *       type: object
 *       properties:
 *         workflowId:
 *           type: string
 *           description: The original workflow ID
 *         runId:
 *           type: string
 *           description: The run ID of the new execution created by the reset
 *   responses:
 *     BadRequest:
 *       description: Invalid request body, query, or pagination token
 *       content:
 *         application/json:
 *           schema:
 *             oneOf:
 *               - $ref: '#/components/schemas/ValidationErrorResponse'
 *               - $ref: '#/components/schemas/ErrorResponse'
 *     NotFound:
 *       description: Workflow execution, workflow type, or catalog not found
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ErrorResponse'
 *     PayloadTooLarge:
 *       description: The trace file is bigger than the API serves inline. The body carries a signed `downloadUrl`.
 *       headers:
 *         X-Trace-Size:
 *           description: Trace file size in bytes
 *           schema:
 *             type: integer
 *         X-Trace-Max-Size:
 *           description: Maximum trace file size served inline, in bytes
 *           schema:
 *             type: integer
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/TraceFileTooLargeResponse'
 *     RequestTimeout:
 *       description: Synchronous execution timed out before workflow completed
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ErrorResponse'
 *     FailedDependency:
 *       description: Workflow dependency failed (e.g. workflow not in a terminal state, or workflow type is unsupported by the selected catalog)
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ErrorResponse'
 *     Conflict:
 *       description: Workflow run is in a state that conflicts with the requested operation (e.g. operating on an already-terminal run, or resetting to an incomplete step).
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ErrorResponse'
 *     ServiceUnavailable:
 *       description: Catalog workflow unavailable (worker not running or still starting). Retry-After header may be set.
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ErrorResponse'
 *     InternalServerError:
 *       description: Internal server error (e.g. Temporal connection failure)
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ErrorResponse'
 */

/**
 * @swagger
 * /workflow/run:
 *   post:
 *     summary: Execute a workflow synchronously
 *     description: Executes a workflow and waits for it to complete before returning the result
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - workflowName
 *               - input
 *             properties:
 *               workflowName:
 *                 type: string
 *                 description: The name of the workflow to execute
 *               input:
 *                 description: The payload to send to the workflow
 *               workflowId:
 *                 type: string
 *                 description: (Optional) The workflowId to use. Must be unique
 *               catalog:
 *                 type: string
 *                 description: The catalog (Temporal task queue) to route the execution to. Falls back to the default catalog.
 *               taskQueue:
 *                 type: string
 *                 deprecated: true
 *                 description: Deprecated alias for `catalog`. If both are sent, `catalog` wins.
 *               searchAttributes:
 *                 type: object
 *                 description: (Optional) Temporal search attributes to set on the execution. Each attribute must be registered on the namespace. Values are scalars (string, number, boolean) or string arrays (KeywordList). Unregistered names or values that do not match the registered type are rejected with 400.
 *                 additionalProperties:
 *                   oneOf:
 *                     - type: string
 *                     - type: number
 *                     - type: boolean
 *                     - type: array
 *                       items:
 *                         type: string
 *               timeout:
 *                 type: number
 *                 description: (Optional) The max time to wait for the execution, defaults to 30s
 *     responses:
 *       200:
 *         description: The workflow result
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/WorkflowResultResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       408:
 *         $ref: '#/components/responses/RequestTimeout'
 *       424:
 *         $ref: '#/components/responses/FailedDependency'
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.post( '/workflow/run', async ( req, res ) => {
  const parsed = z.object( {
    workflowName: z.string(),
    input: z.any().optional(),
    workflowId: z.string().optional(),
    catalog: queryIdentifier.optional(),
    taskQueue: queryIdentifier.optional(),
    timeout: z.coerce.number().int().min( 250 ).optional(),
    searchAttributes: searchAttributesSchema.optional()
  } ).parse( req.body );
  const catalog = resolveCatalogField( parsed, '/workflow/run' );
  const result = await client.workflow.run( parsed.workflowName, parsed.input, {
    workflowId: parsed.workflowId,
    taskQueue: catalog,
    timeout: parsed.timeout,
    searchAttributes: parsed.searchAttributes
  } );
  res.json( result );
} );

/**
 * @swagger
 * /workflow/start:
 *   post:
 *     summary: Start a workflow asynchronously
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - workflowName
 *               - input
 *             properties:
 *               workflowName:
 *                 type: string
 *                 description: The name of the workflow to execute
 *               input:
 *                 description: The payload to send to the workflow
 *               workflowId:
 *                 type: string
 *                 description: (Optional) The workflowId to use. Must be unique
 *               catalog:
 *                 type: string
 *                 description: The catalog (Temporal task queue) to route the execution to. Falls back to the default catalog.
 *               taskQueue:
 *                 type: string
 *                 deprecated: true
 *                 description: Deprecated alias for `catalog`. If both are sent, `catalog` wins.
 *               searchAttributes:
 *                 type: object
 *                 description: (Optional) Temporal search attributes to set on the execution. Each attribute must be registered on the namespace. Values are scalars (string, number, boolean) or string arrays (KeywordList). Unregistered names or values that do not match the registered type are rejected with 400.
 *                 additionalProperties:
 *                   oneOf:
 *                     - type: string
 *                     - type: number
 *                     - type: boolean
 *                     - type: array
 *                       items:
 *                         type: string
 *     responses:
 *       200:
 *         description: The workflow start result
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 workflowId:
 *                   type: string
 *                   description: The id of the started workflow
 *                 runId:
 *                   type: string
 *                   nullable: true
 *                   description: The first execution's run id for this workflow
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       424:
 *         $ref: '#/components/responses/FailedDependency'
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.post( '/workflow/start', async ( req, res ) => {
  const parsed = z.object( {
    workflowName: z.string(),
    input: z.any().optional(),
    workflowId: z.string().optional(),
    catalog: queryIdentifier.optional(),
    taskQueue: queryIdentifier.optional(),
    searchAttributes: searchAttributesSchema.optional()
  } ).parse( req.body );
  const catalog = resolveCatalogField( parsed, '/workflow/start' );

  res.json( await client.workflow.start( parsed.workflowName, parsed.input, {
    workflowId: parsed.workflowId,
    taskQueue: catalog,
    searchAttributes: parsed.searchAttributes
  } ) );
} );

/**
 * @swagger
 * /workflow/{id}/status:
 *   get:
 *     summary: Get workflow execution status (latest run)
 *     description: Returns the status of the latest run for the given workflow. To pin a specific run, use `/workflow/{id}/runs/{rid}/status`.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The id of workflow to retrieve the status
 *     responses:
 *       200:
 *         description: The workflow status
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/WorkflowStatusResponse'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 *
 * /workflow/{id}/runs/{rid}/status:
 *   get:
 *     summary: Get workflow execution status for a specific run
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The id of workflow
 *      - in: path
 *        name: rid
 *        required: true
 *        schema:
 *          type: string
 *          format: uuid
 *        description: The specific run id to target
 *     responses:
 *       200:
 *         description: The workflow status
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/WorkflowStatusResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
const statusHandler = async ( req, res ) => {
  res.json( await client.workflow.getStatus( req.params.id, readPinnedRunId( req ) ) );
};
app.get( '/workflow/:id/status', statusHandler );
app.get( '/workflow/:id/runs/:rid/status', statusHandler );

/**
 * @swagger
 * /workflow/{id}/runs/{rid}/stop:
 *   patch:
 *     summary: Stop a specific workflow run
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *      - in: path
 *        name: rid
 *        required: true
 *        schema:
 *          type: string
 *          format: uuid
 *        description: The specific run id to stop
 *     responses:
 *       200:
 *         description: The workflow run was stopped
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/StopWorkflowResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       409:
 *         $ref: '#/components/responses/Conflict'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 *
 * /workflow/{id}/stop:
 *   patch:
 *     deprecated: true
 *     summary: "[Deprecated] Stop the latest workflow run"
 *     description: Stops the latest run of the given workflow. The returned `runId` reflects the run at describe-time and may differ from the cancelled run if a new execution started concurrently. Deprecated; use `PATCH /workflow/{id}/runs/{rid}/stop` to pin a specific run. Scheduled for removal after 2026-07-16.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *     responses:
 *       200:
 *         description: The workflow run was stopped
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/StopWorkflowResponse'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       409:
 *         $ref: '#/components/responses/Conflict'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.patch( '/workflow/:id/runs/:rid/stop', stopHandler );
app.patch(
  '/workflow/:id/stop',
  deprecated( { successor: '/workflow/{id}/runs/{rid}/stop', sunset: PINNED_MUTATION_SUNSET } ),
  stopHandler
);

/**
 * @swagger
 * /workflow/{id}/runs/{rid}/terminate:
 *   post:
 *     summary: Terminate a specific workflow run (force stop)
 *     description: Force terminates a workflow run. Unlike stop/cancel, terminate immediately stops the run without allowing cleanup.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *      - in: path
 *        name: rid
 *        required: true
 *        schema:
 *          type: string
 *          format: uuid
 *        description: The specific run id to terminate
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason:
 *                 type: string
 *                 description: Optional reason for termination
 *     responses:
 *       200:
 *         description: The workflow run was terminated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/TerminateWorkflowResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       409:
 *         $ref: '#/components/responses/Conflict'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 *
 * /workflow/{id}/terminate:
 *   post:
 *     deprecated: true
 *     summary: "[Deprecated] Terminate the latest workflow run"
 *     description: Force terminates the latest run. Deprecated; use `POST /workflow/{id}/runs/{rid}/terminate` to target a specific run. Scheduled for removal after 2026-07-16.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: The workflow run was terminated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/TerminateWorkflowResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       409:
 *         $ref: '#/components/responses/Conflict'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.post( '/workflow/:id/runs/:rid/terminate', terminateHandler );
app.post(
  '/workflow/:id/terminate',
  deprecated( { successor: '/workflow/{id}/runs/{rid}/terminate', sunset: PINNED_MUTATION_SUNSET } ),
  terminateHandler
);

/**
 * @swagger
 * /workflow/{id}/runs/{rid}/reset:
 *   post:
 *     summary: Reset a specific workflow run to re-run from after a completed step
 *     description: Resets a pinned workflow run to the point after a completed step, creating a new run that replays from that point. The current execution is terminated.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The workflow ID to reset
 *      - in: path
 *        name: rid
 *        required: true
 *        schema:
 *          type: string
 *          format: uuid
 *        description: The specific run id to reset
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ResetWorkflowRequest'
 *     responses:
 *       200:
 *         description: The workflow was reset successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ResetWorkflowResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       409:
 *         $ref: '#/components/responses/Conflict'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 *
 * /workflow/{id}/reset:
 *   post:
 *     deprecated: true
 *     summary: "[Deprecated] Reset the latest workflow run"
 *     description: Resets the latest run. Deprecated; use `POST /workflow/{id}/runs/{rid}/reset` to target a specific run. Scheduled for removal after 2026-07-16.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ResetWorkflowRequest'
 *     responses:
 *       200:
 *         description: The workflow was reset successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ResetWorkflowResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       409:
 *         $ref: '#/components/responses/Conflict'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
const resetHandler = async ( req, res ) => {
  const { stepName, reason } = z.object( {
    stepName: z.string(),
    reason: z.string().optional()
  } ).parse( req.body );
  res.json( await client.workflow.reset( req.params.id, stepName, reason, readPinnedRunId( req ) ) );
};
app.post( '/workflow/:id/runs/:rid/reset', resetHandler );
app.post(
  '/workflow/:id/reset',
  deprecated( { successor: '/workflow/{id}/runs/{rid}/reset', sunset: PINNED_MUTATION_SUNSET } ),
  resetHandler
);

/**
 * @swagger
 * /workflow/{id}/result:
 *   get:
 *     summary: Return the result of a workflow (latest run)
 *     description: Returns the result of the latest run for the given workflow. To pin a specific run, use `/workflow/{id}/runs/{rid}/result`.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The id of workflow to retrieve the result
 *     responses:
 *       200:
 *         description: The workflow result
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/WorkflowResultResponse'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       424:
 *         $ref: '#/components/responses/FailedDependency'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 *
 * /workflow/{id}/runs/{rid}/result:
 *   get:
 *     summary: Return the result of a specific workflow run
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *      - in: path
 *        name: rid
 *        required: true
 *        schema:
 *          type: string
 *          format: uuid
 *        description: The specific run id to target
 *     responses:
 *       200:
 *         description: The workflow result
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/WorkflowResultResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       424:
 *         $ref: '#/components/responses/FailedDependency'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.get( '/workflow/:id/result', resultHandler );
app.get( '/workflow/:id/runs/:rid/result', resultHandler );

/**
 * @swagger
 * /workflow/{id}/input:
 *   get:
 *     summary: Return the original input of a workflow (latest run)
 *     description: Returns the original input passed to the latest run of the given workflow. Works for workflows in any state, including running. To pin a specific run, use `/workflow/{id}/runs/{rid}/input`.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The id of workflow to retrieve the input
 *     responses:
 *       200:
 *         description: The workflow input
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/WorkflowInputResponse'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 *
 * /workflow/{id}/runs/{rid}/input:
 *   get:
 *     summary: Return the original input of a specific workflow run
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The id of workflow to retrieve the input
 *      - in: path
 *        name: rid
 *        required: true
 *        schema:
 *          type: string
 *          format: uuid
 *        description: The specific run id to target
 *     responses:
 *       200:
 *         description: The workflow input
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/WorkflowInputResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.get( '/workflow/:id/input', inputHandler );
app.get( '/workflow/:id/runs/:rid/input', inputHandler );

/**
 * @swagger
 * /workflow/{id}/trace-log:
 *   get:
 *     deprecated: true
 *     summary: "[Deprecated] Get workflow trace log data (latest run)"
 *     description: Returns trace data for the latest run of the given workflow. If trace is stored remotely (S3), fetches and returns the data inline, unless it is over 256 MB, in which case it responds 413 with a signed `downloadUrl` and `X-Trace-Size` and `X-Trace-Max-Size` headers. If trace is local only, returns the local path. To pin a specific run, use `/workflow/{id}/runs/{rid}/trace-log`. Deprecated; use OpenTelemetry instead (https://docs.output.ai/operations/opentelemetry). Scheduled for removal after 2027-01-01.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The id of workflow to retrieve trace log
 *     responses:
 *       200:
 *         description: The trace log response
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - $ref: '#/components/schemas/TraceLogRemoteResponse'
 *                 - $ref: '#/components/schemas/TraceLogLocalResponse'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       413:
 *         $ref: '#/components/responses/PayloadTooLarge'
 *       424:
 *         $ref: '#/components/responses/FailedDependency'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 *
 * /workflow/{id}/runs/{rid}/trace-log:
 *   get:
 *     deprecated: true
 *     summary: "[Deprecated] Get workflow trace log data for a specific run"
 *     description: Returns trace data for a pinned workflow run. If trace is stored remotely (S3), fetches and returns the data inline, unless it is over 256 MB, in which case it responds 413 with a signed `downloadUrl` and `X-Trace-Size` and `X-Trace-Max-Size` headers. If trace is local only, returns the local path. Deprecated; use OpenTelemetry instead (https://docs.output.ai/operations/opentelemetry). Scheduled for removal after 2027-01-01.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *      - in: path
 *        name: rid
 *        required: true
 *        schema:
 *          type: string
 *          format: uuid
 *        description: The specific run id to target
 *     responses:
 *       200:
 *         description: The trace log response
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - $ref: '#/components/schemas/TraceLogRemoteResponse'
 *                 - $ref: '#/components/schemas/TraceLogLocalResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       413:
 *         $ref: '#/components/responses/PayloadTooLarge'
 *       424:
 *         $ref: '#/components/responses/FailedDependency'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.get(
  '/workflow/:id/trace-log',
  deprecated( { successor: TRACE_LOG_SUCCESSOR, sunset: TRACE_LOG_SUNSET, rel: 'deprecation' } ),
  traceLogHandler
);
app.get(
  '/workflow/:id/runs/:rid/trace-log',
  deprecated( { successor: TRACE_LOG_SUCCESSOR, sunset: TRACE_LOG_SUNSET, rel: 'deprecation' } ),
  traceLogHandler
);

/**
 * @swagger
 * /workflow/{id}/history:
 *   get:
 *     deprecated: true
 *     summary: "[Deprecated] Get paginated workflow execution history"
 *     description: Returns decoded Temporal history events with optional payload inclusion. First page includes workflow metadata; subsequent pages return events only. Deprecated; use the Temporal TypeScript SDK `WorkflowHandle.fetchHistory()` instead (https://typescript.temporal.io/api/interfaces/client.WorkflowHandle#fetchhistory). Scheduled for removal after 2027-02-01.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: The workflow execution ID
 *       - in: query
 *         name: runId
 *         schema:
 *           type: string
 *         description: Specific run ID. Required when using pageToken.
 *       - in: query
 *         name: pageSize
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *         description: Number of events per page
 *       - in: query
 *         name: pageToken
 *         schema:
 *           type: string
 *         description: Base64 pagination token from previous response
 *       - in: query
 *         name: includePayloads
 *         schema:
 *           type: boolean
 *           default: false
 *         description: Include decoded input/output payloads in events
 *       - in: query
 *         name: longPollTimeoutMs
 *         schema:
 *           type: integer
 *           minimum: 1
 *         description: >
 *           When set, long-poll for a new event once caught up to the end of history instead of
 *           returning immediately, bounding the block by this many milliseconds. Clamped to the
 *           server's configured maximum — a caller can shorten the wait but never exceed it. Omit
 *           for an immediate response; on timeout returns the same page's cursor unchanged with an
 *           empty events array so the caller can retry. Lets a poller keep the block roughly
 *           aligned with its own tick interval.
 *     responses:
 *       200:
 *         description: Paginated history events
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 workflow:
 *                   type: object
 *                   nullable: true
 *                   description: Workflow metadata (null on subsequent pages)
 *                 events:
 *                   type: array
 *                   items:
 *                     type: object
 *                 runId:
 *                   type: string
 *                   description: Resolved run ID. Echo this value as the runId query parameter when fetching subsequent pages.
 *                 nextPageToken:
 *                   type: string
 *                   nullable: true
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 *
 * /workflow/{id}/runs/{rid}/history:
 *   get:
 *     deprecated: true
 *     summary: "[Deprecated] Get paginated workflow execution history for a specific run"
 *     description: Deprecated; use the Temporal TypeScript SDK `WorkflowHandle.fetchHistory()` instead (https://typescript.temporal.io/api/interfaces/client.WorkflowHandle#fetchhistory). Scheduled for removal after 2027-02-01.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: The workflow execution ID
 *       - in: path
 *         name: rid
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: The specific run id to target
 *       - in: query
 *         name: pageSize
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 50
 *           default: 20
 *         description: Number of events per page
 *       - in: query
 *         name: pageToken
 *         schema:
 *           type: string
 *         description: Base64 pagination token from previous response
 *       - in: query
 *         name: includePayloads
 *         schema:
 *           type: boolean
 *           default: false
 *         description: Include decoded input/output payloads in events
 *       - in: query
 *         name: longPollTimeoutMs
 *         schema:
 *           type: integer
 *           minimum: 1
 *         description: >
 *           When set, long-poll for a new event once caught up to the end of history instead of
 *           returning immediately, bounding the block by this many milliseconds. Clamped to the
 *           server's configured maximum — a caller can shorten the wait but never exceed it. Omit
 *           for an immediate response; on timeout returns the same page's cursor unchanged with an
 *           empty events array so the caller can retry. Lets a poller keep the block roughly
 *           aligned with its own tick interval.
 *     responses:
 *       200:
 *         description: Paginated history events
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 workflow:
 *                   type: object
 *                   nullable: true
 *                   description: Workflow metadata (null on subsequent pages)
 *                 events:
 *                   type: array
 *                   items:
 *                     type: object
 *                 runId:
 *                   type: string
 *                   description: The pinned run ID
 *                 nextPageToken:
 *                   type: string
 *                   nullable: true
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
const historyHandler = createWorkflowHistoryHandler( client );
app.get(
  '/workflow/:id/history',
  deprecated( { successor: HISTORY_SUCCESSOR, sunset: HISTORY_SUNSET, rel: 'deprecation' } ),
  historyHandler
);
app.get(
  '/workflow/:id/runs/:rid/history',
  deprecated( { successor: HISTORY_SUCCESSOR, sunset: HISTORY_SUNSET, rel: 'deprecation' } ),
  historyHandler
);

/**
 * @swagger
 * /workflow/{id}/history/stream:
 *   get:
 *     deprecated: true
 *     summary: "[Deprecated] Stream workflow history events via Server-Sent Events"
 *     description: >
 *       Opens a persistent SSE connection that delivers Temporal workflow history
 *       events in real time. Emits named events: `workflow` (metadata, once),
 *       `history` (event batches), `done` (terminal state), `server_error` (post-flush errors).
 *       The `done` event carries `{ reason, newRunId? }` where `reason` is the terminal
 *       Temporal event type (`WORKFLOW_EXECUTION_COMPLETED`, `WORKFLOW_EXECUTION_FAILED`,
 *       `WORKFLOW_EXECUTION_TIMED_OUT`, `WORKFLOW_EXECUTION_CANCELED`,
 *       `WORKFLOW_EXECUTION_TERMINATED`, `WORKFLOW_EXECUTION_CONTINUED_AS_NEW`) and `newRunId`
 *       is present only when the terminal event chains a follow-on run. `server_error` carries
 *       `{ error, message, workflowId, runId }`. Errors before the stream opens are returned as
 *       JSON HTTP responses (400/404); once open, failures arrive as a `server_error` event.
 *       Supports reconnect via `Last-Event-ID` header or `lastEventId` query param.
 *       Deprecated; use Temporal `Connection.workflowService.getWorkflowExecutionHistory` with
 *       `waitNewEvent` instead
 *       (https://typescript.temporal.io/api/interfaces/proto.temporal.api.workflowservice.v1.IGetWorkflowExecutionHistoryRequest).
 *       Scheduled for removal after 2027-02-01.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: The workflow execution ID
 *       - in: query
 *         name: includePayloads
 *         schema:
 *           type: boolean
 *           default: false
 *         description: Include decoded input/output payloads in events
 *       - in: query
 *         name: lastEventId
 *         schema:
 *           type: integer
 *         description: Resume from this event ID (alternative to Last-Event-ID header)
 *     responses:
 *       200:
 *         description: SSE stream of workflow history events
 *         content:
 *           text/event-stream:
 *             schema:
 *               type: string
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 * /workflow/{id}/runs/{rid}/history/stream:
 *   get:
 *     deprecated: true
 *     summary: "[Deprecated] Stream pinned-run workflow history events via Server-Sent Events"
 *     description: >
 *       Same as /workflow/{id}/history/stream but targets a specific run ID. Deprecated; use
 *       Temporal `Connection.workflowService.getWorkflowExecutionHistory` with `waitNewEvent`
 *       instead
 *       (https://typescript.temporal.io/api/interfaces/proto.temporal.api.workflowservice.v1.IGetWorkflowExecutionHistoryRequest).
 *       Scheduled for removal after 2027-02-01.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: The workflow execution ID
 *       - in: path
 *         name: rid
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *         description: The specific run ID to target
 *       - in: query
 *         name: includePayloads
 *         schema:
 *           type: boolean
 *           default: false
 *         description: Include decoded input/output payloads in events
 *       - in: query
 *         name: lastEventId
 *         schema:
 *           type: integer
 *         description: Resume from this event ID (alternative to Last-Event-ID header)
 *     responses:
 *       200:
 *         description: SSE stream of workflow history events
 *         content:
 *           text/event-stream:
 *             schema:
 *               type: string
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
const historyStreamHandler = createWorkflowHistoryStreamHandler( client );
app.get(
  '/workflow/:id/history/stream',
  deprecated( { successor: HISTORY_STREAM_SUCCESSOR, sunset: HISTORY_SUNSET, rel: 'deprecation' } ),
  historyStreamHandler
);
app.get(
  '/workflow/:id/runs/:rid/history/stream',
  deprecated( { successor: HISTORY_STREAM_SUCCESSOR, sunset: HISTORY_SUNSET, rel: 'deprecation' } ),
  historyStreamHandler
);

/**
 * @swagger
 * /workflow/catalog/{id}:
 *   get:
 *     summary: Get a specific workflow catalog by ID
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The id of the catalog
 *     responses:
 *       200:
 *         description: The catalog
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 workflows:
 *                   type: array
 *                   description: Each workflow available in this catalog, sorted by name
 *                   items:
 *                     $ref: '#/components/schemas/Workflow'
 *                 workflowNames:
 *                   type: object
 *                   description: Maps each workflow name and alias to the workflow name it resolves to
 *                   additionalProperties:
 *                     type: string
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.get( '/workflow/catalog/:id', async ( req, res ) => {
  res.json( await client.workflow.query( req.params.id, 'get' ) );
} );

/**
 * @swagger
 * /workflow/catalog:
 *   get:
 *     summary: Get the default workflow catalog
 *     responses:
 *       200:
 *         description: The catalog
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 workflows:
 *                   type: array
 *                   description: Each workflow available in this catalog, sorted by name
 *                   items:
 *                     $ref: '#/components/schemas/Workflow'
 *                 workflowNames:
 *                   type: object
 *                   description: Maps each workflow name and alias to the workflow name it resolves to
 *                   additionalProperties:
 *                     type: string
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.get( '/workflow/catalog', async ( _req, res ) => {
  res.json( await client.workflow.query( apiConfig.defaultCatalogWorkflow, 'get' ) );
} );

/**
 * @swagger
 * /workflow/runs:
 *   get:
 *     summary: List workflow runs
 *     description: Returns a list of workflow runs with optional filtering by workflow type
 *     parameters:
 *       - in: query
 *         name: workflowType
 *         schema:
 *           type: string
 *         description: Filter by workflow type/name
 *       - in: query
 *         name: catalog
 *         schema:
 *           type: string
 *         description: Filter by catalog ID (scopes runs to a single worker's catalog/session)
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 100
 *           minimum: 1
 *           maximum: 1000
 *         description: Maximum number of runs to return
 *     responses:
 *       200:
 *         description: List of workflow runs
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/WorkflowRunsResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.get( '/workflow/runs', async ( req, res ) => {
  const { workflowType, catalog, limit } = z.object( {
    workflowType: queryIdentifier.optional(),
    catalog: queryIdentifier.optional(),
    limit: z.coerce.number().int().min( 1 ).max( 1000 ).default( 100 )
  } ).parse( req.query );
  res.json( await client.workflow.listRuns( { workflowType, taskQueue: catalog, limit } ) );
} );

/**
 * @swagger
 * /workflow/{id}/feedback:
 *   post:
 *     summary: Send feedback to a workflow
 *     description: Always targets the latest run; `runId` cannot be pinned for Temporal signal operations.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The workflow id
 *     requestBody:
 *       description: Body must contain payload; payload is sent to Temporal
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               payload:
 *                 description: The payload sent to the workflow
 *                 type: object
 *     responses:
 *       200:
 *         description: Success
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.post( '/workflow/:id/feedback', async ( req, res ) => {
  const { payload } = z.object( { payload: z.looseObject().optional() } ).optional().default( {} ).parse( req.body );

  await client.workflow.signal( req.params.id, 'resume', payload );
  res.sendStatus( 200 );
} );

/**
 * @swagger
 * /workflow/{id}/signal/{signal}:
 *   post:
 *     summary: Send a signal to an workflow
 *     description: Always targets the latest run; `runId` cannot be pinned for Temporal signal operations.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The workflow id
 *      - in: path
 *        name: signal
 *        required: true
 *        schema:
 *          type: string
 *        description: The signal name
 *     requestBody:
 *       description: Body must contain payload; payload is sent to Temporal
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               payload:
 *                 description: The payload sent to the signal operation
 *                 type: object
 *     responses:
 *       200:
 *         description: Success
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.post( '/workflow/:id/signal/:signal', async ( req, res ) => {
  const { payload } = z.object( { payload: z.looseObject().optional() } ).optional().default( {} ).parse( req.body );

  await client.workflow.signal( req.params.id, req.params.signal, payload );
  res.sendStatus( 200 );
} );

/**
 * @swagger
 * /workflow/{id}/query/{query}:
 *   post:
 *     summary: Send a query to an workflow
 *     description: Always targets the latest run; `runId` cannot be pinned for Temporal query operations.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The workflow id
 *      - in: path
 *        name: query
 *        required: true
 *        schema:
 *          type: string
 *        description: The query name
 *     requestBody:
 *       description: Body must contain payload; payload is sent to Temporal
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               payload:
 *                 description: The payload sent to the query operation
 *                 type: object
 *     responses:
 *       200:
 *         description: Success
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.post( '/workflow/:id/query/:query', async ( req, res ) => {
  const { payload } = z.object( { payload: z.looseObject().optional() } ).optional().default( {} ).parse( req.body );

  const result = await client.workflow.query( req.params.id, req.params.query, payload );
  res.status( 200 ).json( result );
} );

/**
 * @swagger
 * /workflow/{id}/update/{update}:
 *   post:
 *     summary: Execute an update on an workflow
 *     description: Always targets the latest run; `runId` cannot be pinned for Temporal update operations.
 *     parameters:
 *      - in: path
 *        name: id
 *        required: true
 *        schema:
 *          type: string
 *        description: The workflow id
 *      - in: path
 *        name: update
 *        required: true
 *        schema:
 *          type: string
 *        description: The update name
 *     requestBody:
 *       description: Body must contain payload; payload is sent to Temporal
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               payload:
 *                 description: The payload sent to the update operation
 *                 type: object
 *     responses:
 *       200:
 *         description: Success
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
app.post( '/workflow/:id/update/:update', async ( req, res ) => {
  const { payload } = z.object( { payload: z.looseObject().optional() } ).optional().default( {} ).parse( req.body );

  const result = await client.workflow.executeUpdate( req.params.id, req.params.update, payload );
  res.status( 200 ).json( result );
} );

/**
 * @swagger
 * /heartbeat:
 *   post:
 *     summary: A dummy post endpoint for test only
 *     responses:
 *       204:
 *         description: Success
 */
app.post( '/heartbeat', async ( _req, res ) => {
  res.sendStatus( 204 );
} );

// all other requests are 404
app.use( ( _, res ) => {
  res.sendStatus( 404 );
} );

// default error handling
app.use( errorHandler );

const server = app.listen( apiConfig.port, () => {
  logger.info( 'API server started', { port: apiConfig.port, environment: apiConfig.envName } );
} );

const closeServer = promisify( server.close.bind( server ) );
const INTERRUPTION_SIGNALS = [ 'SIGTERM', 'SIGINT', 'SIGUSR2' ];
// Grace window for normal in-flight requests to finish before open sockets are force-closed.
const SHUTDOWN_GRACE_MS = 5_000;

const shutdown = runOnce( async () => {
  logger.info( 'Closing HTTP server...' );
  // Stop accepting new connections, then free idle keep-alive sockets immediately so they
  // don't hold the server open. Normal in-flight requests get up to SHUTDOWN_GRACE_MS to
  // drain; only then do we force the rest shut — SSE responses never drain on their own
  // (parked in a long poll, 15s keepalive holding the socket), so they always hit the grace
  // deadline. Force-closing everything up front would drop ordinary requests mid-response.
  const closed = closeServer().catch( e => logger.warn( 'Error closing HTTP server', { error: e.message } ) );
  server.closeIdleConnections();
  const graceTimer = setTimeout( () => server.closeAllConnections(), SHUTDOWN_GRACE_MS );
  await closed;
  clearTimeout( graceTimer );

  logger.info( 'Closing Temporal client...' );
  await client.close().catch( e => logger.warn( 'Error closing Temporal client', { error: e.message } ) );
} );

const handleInterruption = async signal => {
  logger.info( `${signal} received, shutting down gracefully` );
  await shutdown();
  logger.info( 'Bye' );
};

client.onConnectionLost( async e => {
  logger.error( 'Temporal connection lost', { error: e.message } );
  await shutdown();
  logger.error( 'Exiting with code 1' );
  process.exit( 1 );
} );

INTERRUPTION_SIGNALS.forEach( signal => process.on( signal, () => handleInterruption( signal ) ) );
