import { registerFormLanguageShards } from "./fixtures/form-language/_run";
import { probes as B0 } from "./fixtures/form-language/B0";
import { probes as B1 } from "./fixtures/form-language/B1";
import { probes as B2a } from "./fixtures/form-language/B2a";
import { probes as B3a } from "./fixtures/form-language/B3a";
import { probes as B3b } from "./fixtures/form-language/B3b";
import { probes as B4 } from "./fixtures/form-language/B4";

/** The form-language probes of the first shards (see fixtures/form-language/_run.ts for what a probe is and why the shards are spread over two files). The integrator adds a shard's import and name here when its bundle merges; the next file takes the shards after these. */
registerFormLanguageShards([["B0", B0], ["B1", B1], ["B2a", B2a], ["B3a", B3a], ["B3b", B3b], ["B4", B4]]);
