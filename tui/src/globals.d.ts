// termcn registry sources guard for browser runtimes (`typeof window`); the tui
// is Node-only, so a stub declaration satisfies the check without pulling in DOM libs.
declare const window: unknown;
