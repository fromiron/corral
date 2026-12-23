export function focusOrigin(): HTMLElement | null {
  const active = document.activeElement;
  const focused = active instanceof HTMLElement && active !== document.body ? active : null;
  const menu = focused ? focused.closest('[role="menu"]') : document.querySelector('[role="menu"]');
  if (!menu?.id) return focused;
  return (
    [...document.querySelectorAll<HTMLElement>('[aria-controls]')].find(
      (control) => control.getAttribute('aria-controls') === menu.id,
    ) ?? focused
  );
}
