import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'xyz.limuxiu.zeropointwave',
  appName: '零点波动',
  webDir: 'dist',
  backgroundColor: '#071116',
  android: {
    allowMixedContent: false,
    backgroundColor: '#071116'
  },
  plugins: {
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#071116'
    },
    LocalNotifications: {
      smallIcon: 'ic_stat_wave',
      iconColor: '#37dfa0'
    }
  }
};

export default config;
