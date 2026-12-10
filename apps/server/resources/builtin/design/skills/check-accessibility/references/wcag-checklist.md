# WCAG 2.2-oriented checklist

This is a focused design and interaction checklist, not the complete standard.
Use the official WCAG 2.2 Quick Reference for full criteria and techniques.

## Perceivable

### 1.1.1 Non-text Content — A

- Informative images have equivalent alternatives.
- Decorative images are ignored by assistive technology.
- Image controls have accessible names.

### 1.3.1 Info and Relationships — A

- Visual headings, lists, tables, labels, and groups are represented
  programmatically.
- Minimal visual styling does not flatten semantic structure.

### 1.3.2 Meaningful Sequence — A

- Reading and focus order preserve meaning when layout changes.

### 1.4.1 Use of Color — A

- Color is not the only way to communicate state, error, category, or action.

### 1.4.3 Contrast Minimum — AA

- Normal text: at least 4.5:1.
- Large text: at least 3:1.
- Record actual colors and measurement method.

### 1.4.4 Resize Text — AA

- Text can be resized up to 200% without assistive technology and without
  loss of content or functionality; captions and images of text are excepted.
- Test with browser zoom or a larger default text size, and check controls,
  fixed-height containers, and truncated labels as well as body copy.

### 1.4.10 Reflow — AA

- Content remains usable without loss or two-dimensional scrolling at the
  equivalent of 320 CSS pixels, except content that genuinely requires a
  two-dimensional layout.

### 1.4.11 Non-text Contrast — AA

- Essential component boundaries, states, and graphical information meet the
  applicable contrast requirement.

### 1.4.12 Text Spacing — AA

- User-applied text spacing does not cause loss of content or functionality.
- Treat this as a resilience test, not a prescription for the design's default
  letter spacing or line height. Evaluate default typography with the actual
  font, fallback, script, language, size, weight, role, and rendered evidence.

### 1.4.13 Content on Hover or Focus — AA

- Tooltips, popovers, and other content that appears on hover or focus can be
  dismissed without moving the pointer or focus, such as with Escape, unless
  it reports an input error or covers no other content.
- The pointer can move onto the new content without it disappearing.
- The content stays visible until it is dismissed, hover or focus leaves, or
  it is no longer valid.
- Content controlled by the user agent, such as a native `title` tooltip, is
  excepted.

## Operable

### 2.1.1 Keyboard — A

- Every function is keyboard operable unless it inherently depends on a path
  of movement.

### 2.1.2 No Keyboard Trap — A

- Focus can enter and leave components using standard or documented methods.

### 2.2.2 Pause, Stop, Hide — A

- Automatically moving, blinking, scrolling, or updating content has required
  controls where applicable.

### 2.3.1 Three Flashes or Below Threshold — A

- Content does not flash above the allowed threshold.

### 2.4.1 Bypass Blocks — A

- Repeated blocks can be bypassed where applicable.

### 2.4.2 Page Titled — A

- Each page has a title that describes its topic or purpose.
- Where a single-page application presents distinct views, check that the
  title follows the view.

### 2.4.3 Focus Order — A

- Focus order preserves meaning and operability.

### 2.4.4 Link Purpose — A

- Link purpose is understandable in context.

### 2.4.6 Headings and Labels — AA

- Headings and labels describe their topic or purpose.

### 2.4.7 Focus Visible — AA

- Keyboard focus has a persistent visible indicator.

### 2.4.11 Focus Not Obscured Minimum — AA

- Focused components are not entirely hidden by sticky headers, overlays, or
  authored content.

### 2.5.1 Pointer Gestures — A

- Functions that use multipoint or path-based gestures, such as pinch or
  swipe, can also be operated with a single pointer without a path, unless the
  gesture is essential.

### 2.5.2 Pointer Cancellation — A

- A single-pointer function does not complete on the down-event, or it can be
  aborted or undone, or the up-event reverses it, unless completing on the
  down-event is essential.

### 2.5.3 Label in Name — A

- Visible control text is included in the accessible name.

### 2.5.7 Dragging Movements — AA

- Drag-only functions have a non-drag alternative unless dragging is essential.

### 2.5.8 Target Size Minimum — AA

- Pointer targets meet the minimum or an allowed exception.

## Understandable

### 3.1.1 Language of Page — A

- The page's default human language is programmatically determinable, usually
  through `lang` on the `html` element.
- Screen readers use the page language to choose a voice, whatever the
  language.
- For `ko` and `ja` content, the language also lets browsers choose fonts and
  glyph forms suited to the locale for shared Han characters.

### 3.1.2 Language of Parts — AA

- Passages in another language carry their own `lang`, except proper names,
  technical terms, words of indeterminate language, and words that have
  become part of the surrounding language.

### 3.2.3 Consistent Navigation — AA

- Navigation repeated across pages keeps the same relative order unless the
  user changes it; simplification does not reorder it page by page.

### 3.2.4 Consistent Identification — AA

- Components with the same function are identified consistently across pages,
  in their labels, icons, and accessible names.

### 3.2.6 Consistent Help — A

- Help mechanisms repeated across pages, such as contact details, a contact
  form, a chat, or a help page link, appear in the same order relative to the
  rest of the page content unless the user changes it.

### 3.3.1 Error Identification — A

- Errors are identified in text and associated with the relevant input.

### 3.3.2 Labels or Instructions — A

- Inputs have persistent labels or necessary instructions.

### 3.3.3 Error Suggestion — AA

- Suggestions are provided when known and appropriate.

### 3.3.7 Redundant Entry — A

- Information the user already entered or was given in the same process is
  filled in or available to select when asked for again, unless re-entry is
  essential, required for security, or the earlier information is no longer
  valid.

### 3.3.8 Accessible Authentication Minimum — AA

- No authentication step requires a cognitive function test, such as
  remembering a password or transcribing a code, unless an alternative method
  or a mechanism to assist exists, or the test only asks the user to recognize
  objects or identify content they supplied.
- Paste and password-manager autofill in password and code fields are the usual
  mechanism to assist; blocking them fails this criterion when no alternative
  exists.

## Robust

### 4.1.2 Name, Role, Value — A

- Custom components expose accessible names, roles, states, and values.

### 4.1.3 Status Messages — AA

- Important status changes are available to assistive technology without
  moving focus unnecessarily.

## Strong project guardrails

### 2.3.3 Animation from Interactions — AAA

- Nonessential interaction motion can be disabled or reduced.
- Motion preference is supported.
- Meaning remains available without animation.

### Forced colors and focus contrast

- In forced-colors mode, such as a Windows contrast theme, control and input
  boundaries, focus indicators, and selected states stay visible. A check in a
  forced-colors emulation is `observed`.
- A focus indicator reaches 3:1 against each color it touches: the control's
  fill where the indicator sits on or directly against the control, and the
  surface wherever it borders the indicator. An indicator drawn outside with
  an offset that shows the surface in between is measured against the surface
  alone.
- This is a project guardrail, not a WCAG success criterion. Record it under a
  criterion name with no WCAG number, such as `Forced colors and focus
  contrast`, with level `project`, separately from conformance.

## Required manual evidence

Automated checks cannot fully establish:

- keyboard reachability and traps;
- logical reading and focus order;
- usefulness of alternative text;
- heading clarity;
- status announcement quality;
- zoom and reflow usability;
- screen-reader interaction;
- whether motion is essential.
