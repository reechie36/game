/**
 * Installing, offline support and updates.
 *
 * The update prompt and install button live in the main menu, so neither can
 * interrupt a game.
 */

const UPDATE_CHECK_MS = 30 * 60 * 1000;

export function setupPwa() {
  setupInstall();
  // Only built versions carry this tag; see tools/build.mjs
  const built = document.querySelector('meta[name="app-version"]');
  if (built && "serviceWorker" in navigator) {
    setupUpdates().catch((err) => console.warn("Offline support unavailable:", err));
  }
}

function setupInstall() {
  const button = document.getElementById("btn-menu-install");
  const iosHelp = document.getElementById("ios-install-help");
  let prompt = null;

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    prompt = e;
    button.hidden = false;
  });
  window.addEventListener("appinstalled", () => {
    button.hidden = true;
  });

  // iPhone and iPad have no install prompt, only the Share menu
  const isIos =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed =
    navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
  if (isIos && !installed) button.hidden = false;

  button.addEventListener("click", async () => {
    if (!prompt) {
      iosHelp.hidden = !iosHelp.hidden;
      return;
    }
    const used = prompt;
    prompt = null; // each prompt works once
    button.hidden = true;
    await used.prompt();
  });
}

async function setupUpdates() {
  const bar = document.getElementById("update-bar");
  const container = navigator.serviceWorker;
  const registration = await container.register("sw.js", { updateViaCache: "none" });

  const offer = () => {
    // Without a controller this is the first install, not an update
    if (registration.waiting && container.controller) bar.hidden = false;
  };
  const watch = (worker) => worker?.addEventListener("statechange", offer);
  offer();
  watch(registration.installing);
  registration.addEventListener("updatefound", () => watch(registration.installing));

  document.getElementById("btn-update").addEventListener("click", () => {
    container.addEventListener("controllerchange", () => location.reload(), { once: true });
    registration.waiting?.postMessage("activate-update");
  });

  // Installed apps can stay open for days
  let checked = Date.now();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || Date.now() - checked < UPDATE_CHECK_MS) return;
    checked = Date.now();
    registration.update().catch(() => {});
  });
}
