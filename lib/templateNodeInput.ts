import { RUNTIME_DATA_FIELDS } from '../shared/workflow/runtimeFields.js';
import { migrateLegacyKieSeedreamData } from '../shared/workflow/legacyKieSeedream.js';

/** A reusable workflow carries inputs, never a previous execution or result. */
export function templateNodeInput(data:Record<string,unknown>):Record<string,unknown> {
 // A template saved with the KIE Seedream 5.5 model opens on the fal one (shared/workflow/legacyKieSeedream.ts).
 const input=Object.fromEntries(Object.entries(migrateLegacyKieSeedreamData(data)).filter(([key])=>!RUNTIME_DATA_FIELDS.has(key)));
 if('status' in input)input.status='idle';
 return input;
}
