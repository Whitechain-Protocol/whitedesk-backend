import { markStartupStage } from './src/services/startupTelemetry';
markStartupStage('app_boot');

import * as Crypto from 'expo-crypto';

// Polyfill crypto.getRandomValues for Hermes / React Native cryptographic operations
if (typeof globalThis.crypto !== 'object' || !globalThis.crypto) {
  globalThis.crypto = {};
}
if (typeof globalThis.crypto.getRandomValues !== 'function') {
  globalThis.crypto.getRandomValues = function (array) {
    return Crypto.getRandomValues(array);
  };
}

import { AppRegistry } from 'react-native';
import { registerRootComponent } from 'expo';
import App from './App';
import { helpDeskAuthService } from './src/services/helpdesk/helpDeskAuthService';
import { finishHarvestWork } from './src/services/harvest/harvestWork';
import { runSlaWork } from './src/services/helpdesk/slaWork';

// Started by a silent signal (data harvest, response time), also when the app is closed (WhiteDeskHarvestTaskService)
AppRegistry.registerHeadlessTask('WhiteDeskHarvest', () => async () => {
  await helpDeskAuthService.syncAuthoritativeRoleFromServer();
  await finishHarvestWork();
  await runSlaWork();
});

registerRootComponent(App);
