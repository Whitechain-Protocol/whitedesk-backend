const { getDefaultConfig } = require('expo/metro-config');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Enable inlineRequires so Hermes AOT mmap bytecode defers evaluating non-critical
// modules (WebRTC, QR, camera, file pickers, 59 inactive locales, and station modals)
// until first invocation, minimizing cold-start JS execution latency.
config.transformer = {
  ...config.transformer,
  getTransformOptions: async () => ({
    transform: {
      experimentalImportSupport: false,
      inlineRequires: true,
    },
  }),
};

module.exports = config;
