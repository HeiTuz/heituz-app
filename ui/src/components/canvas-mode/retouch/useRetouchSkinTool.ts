import { useState } from "react";

/** Largest spot brush size on the slider; one step is this many percent of the image width. */
export const SPOT_SIZE_STEP = 0.2;

/** UI state of the blemish brush: on or off, and its size in slider steps. */
export function useRetouchSkinTool() {
  const [spotOn, setSpotOn] = useState(false);
  const [spotSize, setSpotSize] = useState(4);
  return { spotOn, setSpotOn, spotSize, setSpotSize };
}
