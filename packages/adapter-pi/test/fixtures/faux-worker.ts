import { createFauxCore, fauxAssistantMessage } from '@earendil-works/pi-ai';
import { runWorker } from '../../src/worker.ts';
import { processPort } from '../../src/worker-process.ts';

// A worker process on pi-ai's faux model, for lifecycle tests. CORRAL_FIXTURE picks a script.
const faux = createFauxCore({});
if (process.env.CORRAL_FIXTURE === 'crash') {
  faux.setResponses([
    () => {
      process.exit(3);
    },
  ]);
} else {
  faux.setResponses([fauxAssistantMessage(`env-has-key=${Boolean(process.env.OPENAI_API_KEY)}`)]);
}

runWorker(processPort(), { streamFn: faux.streamSimple, resolveModel: () => faux.getModel() });
