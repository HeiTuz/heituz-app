import type { NodeCommandDescriptor } from "../components/node-canvas/NodeCommandPalette";
import { FAL_NODE_COMMANDS } from './falModelNodes';
import { CHARACTER_SHEET_DEFAULTS } from "../../../shared/workflow/characterSheet";
import { composeCharacterSheetPrompt } from "../../../shared/workflow/characterSheetPrompt";
import { stylingNodeData } from "./stylingModel";

/** A text node that carries the character sheet form; the engine still reads only its prompt. */
export const characterSheetNodeData = () => ({ nodeType: "text-input" as const, characterSheet: { ...CHARACTER_SHEET_DEFAULTS }, prompt: composeCharacterSheetPrompt(CHARACTER_SHEET_DEFAULTS) });

export const NODE_STUDIO_COMMANDS: readonly NodeCommandDescriptor[] = [
  { type: "image-load", label: "Load Image", description: "Reference photos", category: "input", keywords: ["image", "load", "reference"], inputPorts: [], outputPorts: [{ id: "refs", type: "images" }], createData: () => ({ nodeType: "element-reference", elementId: null, missing: true, refCount: 0 }) },
  { type: "image-save", label: "Save Image", description: "Slides · download", category: "output", keywords: ["image", "save", "zip"], inputPorts: [{ id: "images", type: "images" }], outputPorts: [], createData: () => ({ nodeType: "image-save" }) },
  { type: "text-save", label: "Save Text", description: "View · copy · .txt", category: "output", keywords: ["text", "save", "txt", "prompt"], inputPorts: [{ id: "prompt", type: "prompt" }], outputPorts: [], createData: () => ({ nodeType: "text-save" }) },
  { type: "text-input", label: "Text", description: "Prompt input", category: "input", keywords: ["text", "prompt"], inputPorts: [], outputPorts: [{ id: "prompt-output", type: "prompt" }], createData: () => ({ nodeType: "text-input" }) },
  { type: "character-sheet", label: "Character Sheet", description: "Character sheet prompt form", category: "input", keywords: ["character", "sheet", "prompt"], inputPorts: [], outputPorts: [{ id: "prompt-output", type: "prompt" }], createData: () => characterSheetNodeData() },
  { type: "styling", label: "Styling Try-on", description: "Outfit photo slots and options", category: "input", keywords: ["styling", "outfit", "wear", "lookbook", "prompt"], inputPorts: [], outputPorts: [{ id: "prompt-output", type: "prompt" }], createData: () => stylingNodeData() },
  { type: "mpw", label: "MPW", description: "Prompt refine", category: "transform", keywords: ["mpw", "prompt"], inputPorts: [{ id: "prompt-input", type: "prompt" }, { id: "refs", type: "images" }], outputPorts: [{ id: "prompt-output", type: "prompt" }], createData: () => ({ nodeType: "mpw" }) },
  { type: "video-generate", label: "Grok Video", description: "Make a video with Grok Video 1.5 from text and prepared images.", category: "generate", billing: "subscription", keywords: ["video", "grok", "movie", "animate"], inputPorts: [{ id: "prompt-input", type: "prompt" }, { id: "image-input", type: "image" }], outputPorts: [{ id: "video", type: "video" }], createData: () => ({ nodeType: "video-generate" }) },
  {
    type: "image-generate",
    label: "Generate Image",
    description: "ChatGPT · Grok account",
    category: "generate",
    billing: "subscription",
    keywords: ["image", "generate", "prompt"],
    inputPorts: [{ id: "image-input", type: "image" }, { id: "prompt-input", type: "prompt" }],
    outputPorts: [{ id: "image-output", type: "image" }, { id: "images", type: "images" }],
    createData: () => ({}),
  },
  ...FAL_NODE_COMMANDS,
  { type: "image-segment", label: "Segment Image", description: "Cloud account", category: "split", billing: "cloud", keywords: ["segment", "cutout", "cut-out", "mask", "split", "separate", "people", "clothes"], inputPorts: [{ id: "image-input", type: "image" }], outputPorts: [{ id: "image-output", type: "image" }, { id: "images", type: "images" }], createData: () => ({ nodeType: "image-segment" }) },
  // The split nodes and the pick node that reads their result list share one "split" heading. A split node still names who pays (billing "fal" / "cloud": the
  // palette's lock and the node's description read it); a pick node makes nothing and costs nothing, so it has none.
  { type: "image-pick", label: "Pick Result", description: "One layer or cut-out", category: "split", keywords: ["pick", "choose", "select", "layer", "cutout", "cut-out", "result"], inputPorts: [{ id: "images", type: "images" }], outputPorts: [{ id: "image-output", type: "image" }], createData: () => ({ nodeType: "image-pick", pickIndex: null }) },
];

// fal is retired: of the fal-billed commands only Seedream 5.5 (served by KIE) is offered; saved nodes of the others still open.
const OFFERED_COMMANDS: readonly NodeCommandDescriptor[] = NODE_STUDIO_COMMANDS.filter((command) => command.billing !== "fal" || command.type === "fal-seedream-5-5");

export const nodeStudioCommandsFor = (): readonly NodeCommandDescriptor[] => OFFERED_COMMANDS;
