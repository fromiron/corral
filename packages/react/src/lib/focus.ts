// The two placements of the kit's focus ring. theme.css owns how it looks and draws the first one
// on everything already; name a class here to choose a placement or to beat an outline utility.

/** Just inside the edge, so no scroller or clipped container can cut it. */
export const focusRing = 'focus-visible:focus-ring';

/** Around the edge, for what leaves no room inside: bare text, a switch, a color swatch. Its
 *  container keeps 4px clear. */
export const focusRingOutside = 'focus-visible:focus-ring-outside';
