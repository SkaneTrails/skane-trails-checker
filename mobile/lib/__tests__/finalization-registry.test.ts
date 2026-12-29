afterEach(() => {
  vi.unstubAllGlobals();
});

it('provides FinalizationRegistry where the engine has none', async () => {
  vi.stubGlobal('FinalizationRegistry', undefined);

  await import('../polyfills/finalization-registry');

  const registry = new FinalizationRegistry(() => {});
  expect(() => registry.register({}, 1)).not.toThrow();
  expect(registry.unregister({})).toBe(false);
});
