// Recheck on return because background tabs can suspend timers.
export function watchDeadline(deadline: number, notify: () => void) {
  let timer: number;
  function schedule() {
    window.clearTimeout(timer);
    const remaining = deadline - Date.now();
    if (remaining > 0) {
      timer = window.setTimeout(update, Math.min(remaining, 2_147_483_647));
      return true;
    }
    return false;
  }
  function update() {
    if (!schedule()) {
      stop();
    }
    notify();
  }
  function stop() {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", update);
    window.removeEventListener("pageshow", update);
  }
  if (schedule()) {
    document.addEventListener("visibilitychange", update);
    window.addEventListener("pageshow", update);
  } else {
    notify();
  }
  return stop;
}
