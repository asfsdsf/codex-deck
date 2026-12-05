export interface ComposerToolbarMeasurements {
  /**
   * Width left for the toolbar's controls when every composer button
   * (voice, audio, image, translate, Send) sits in the corner beside it.
   */
  availableWidth: number;
  /** Plan, model, effort and context meter in one row. */
  fullRowWidth: number;
  /** The "Show controls" toggle, Plan and the context meter in one row. */
  compactRowWidth: number;
}

export interface ComposerToolbarLayout {
  /** Model, effort and tier move behind the "Show controls" toggle. */
  toolbarCompact: boolean;
  /** The composer's voice/audio/image/translate buttons move there too. */
  actionsCompact: boolean;
}

// Width of the "Show controls" toggle (h-7 w-7).
export const COMPOSER_TOOLBAR_TOGGLE_WIDTH = 28;

// Leaving the compact layout needs this much spare room, so rounding in
// the measurements cannot flip the buttons back and forth.
const ACTIONS_COMPACT_HYSTERESIS = 2;

/**
 * Decides which composer controls fit beside each other. Both levels are
 * judged as if every composer button stayed in the corner, so moving the
 * buttons out never changes the answer.
 */
export function resolveComposerToolbarLayout(
  measurements: ComposerToolbarMeasurements,
  current: { actionsCompact: boolean },
): ComposerToolbarLayout {
  const { availableWidth, fullRowWidth, compactRowWidth } = measurements;
  const toolbarCompact = fullRowWidth > availableWidth + 0.5;
  if (!toolbarCompact) {
    return { toolbarCompact, actionsCompact: false };
  }
  const actionsCompact = current.actionsCompact
    ? compactRowWidth > availableWidth - ACTIONS_COMPACT_HYSTERESIS
    : compactRowWidth > availableWidth + 0.5;
  return { toolbarCompact, actionsCompact };
}
