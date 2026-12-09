import { evalWorkflow } from '@outputai/core/evals';
import { first, second, third } from './evaluators.js';

export default evalWorkflow( {
  name: 'eval_probe_eval',
  evals: [
    { evaluator: first, interpret: { type: 'boolean' } },
    { evaluator: second, criticality: 'informational', interpret: { type: 'boolean' } },
    { evaluator: third, interpret: { type: 'boolean' } }
  ]
} );
