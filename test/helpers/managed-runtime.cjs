const { ManagedEngine } = require('../../src/managed-engine.cjs');
const { ORBIT_BUILD } = require('../../src/native-identity.cjs');
const settings = process.env.ORBIT_TEST_MANAGED_DIR ? {
  nativeRuntime: ORBIT_BUILD, canvas: 'native',
  nativeNoise: { canvas: true, geometry: true, webgl: true, audio: true },
} : {};
function configure(manager) {
  if (process.env.ORBIT_TEST_MANAGED_DIR) manager.native.managed = new ManagedEngine(process.env.ORBIT_TEST_MANAGED_DIR);
}
module.exports = { settings, configure };
