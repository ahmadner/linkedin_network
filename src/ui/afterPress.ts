const LONG_PRESS_MS = 1000;
const RELEASES = ["pointerup", "pointercancel"];

let pressed = false;

if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", () => (pressed = true), true);
  for (const type of RELEASES) document.addEventListener(type, () => (pressed = false), true);
}

export function isPressed(): boolean {
  return pressed;
}

export function afterPress(task: () => void): void {
  if (!pressed) {
    setTimeout(task, 0);
    return;
  }
  const run = (): void => {
    clearTimeout(timer);
    for (const type of RELEASES) document.removeEventListener(type, run);
    setTimeout(task, 0);
  };
  const timer = setTimeout(run, LONG_PRESS_MS);
  for (const type of RELEASES) document.addEventListener(type, run);
}
