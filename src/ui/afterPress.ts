const LONG_PRESS_MS = 1000;

export function afterPress(task: () => void): void {
  if (!document.querySelector(":active")) {
    setTimeout(task, 0);
    return;
  }
  const run = (): void => {
    clearTimeout(timer);
    document.removeEventListener("mouseup", run);
    setTimeout(task, 0);
  };
  const timer = setTimeout(run, LONG_PRESS_MS);
  document.addEventListener("mouseup", run);
}
