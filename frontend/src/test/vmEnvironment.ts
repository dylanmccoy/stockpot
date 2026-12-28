import { builtinEnvironments, type Environment } from "vitest/environments";

const { jsdom } = builtinEnvironments;

// For a test that reads a body as a stream. jsdom has none, and Vitest does not copy them into a VM context.
const STREAMS = {
  CompressionStream,
  DecompressionStream,
  ReadableStream,
  TransformStream,
  WritableStream,
};

/** jsdom for Vitest's VM pools, with Node's web streams. */
export default {
  name: "jsdom-vm",
  transformMode: "web",
  setup: (global, options) => jsdom.setup(global, options),
  async setupVM(options) {
    if (!jsdom.setupVM) throw new Error("This Vitest has no jsdom VM support");
    const vm = await jsdom.setupVM(options);
    Object.assign(vm.getVmContext(), STREAMS);
    return vm;
  },
} satisfies Environment;
