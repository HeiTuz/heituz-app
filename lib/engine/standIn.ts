/**
 * A valid 1x1 PNG. The planner reads a request before the images it builds on exist (an earlier step of the
 * same run has yet to write them); this stands in for them so the request can be validated and its other
 * inputs hashed. It never reaches a provider: a step is prepared again from the real files right before it is sent.
 */
export const STAND_IN_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
