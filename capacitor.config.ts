import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.omuxvi.muxi',
  appName: 'Muxi',
  webDir: 'dist',
  backgroundColor: '#0a1020',
  server: {
    androidScheme: 'https',
  },
  plugins: { SystemBars: { style: 'DARK', insetsHandling: 'native' } },
};
export default config;
