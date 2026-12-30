import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'my.bijaklaras.app',
  appName: 'Bijak Laras',
  webDir: 'dist',
  android: {
    backgroundColor: '#141416',
    allowMixedContent: false,
  },
  plugins: {
    StatusBar: {
      overlaysWebView: false,
      style: 'DARK',
      backgroundColor: '#141416',
    },
  },
};

export default config;
