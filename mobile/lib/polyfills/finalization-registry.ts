// Hermes has no FinalizationRegistry, and three's WebGLRenderer creates one (0.187+).
// three only uses it to drop bookkeeping for garbage-collected objects, so doing nothing is safe:
// each renderer is discarded with its trail card.
if (typeof globalThis.FinalizationRegistry === 'undefined') {
  globalThis.FinalizationRegistry = class {
    register() {}
    unregister() {
      return false;
    }
  } as unknown as FinalizationRegistryConstructor;
}
