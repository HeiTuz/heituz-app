import { registerFormLanguageShards } from "./fixtures/form-language/_run";
import { probes as B7a } from "./fixtures/form-language/B7a";
import { probes as B5 } from "./fixtures/form-language/B5";
import { probes as BC } from "./fixtures/form-language/BC";
import { probes as B9 } from "./fixtures/form-language/B9";

/** The form-language probes of the later shards (second file: one preview server's API budget holds about thirty probes). */
registerFormLanguageShards([["B5", B5], ["B7a", B7a], ["B9", B9], ["BC", BC]]);
