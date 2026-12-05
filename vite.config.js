import { defineConfig } from 'vite';
import { multiplayerPlugin } from './server/multiplayer.js';

export default defineConfig({
  base: './',
  plugins: [multiplayerPlugin()],
  // host: true -> yerel ağdaki diğer bilgisayarlar da bağlanabilir
  server: { open: true, host: true, port: 5173 },
  preview: { host: true, port: 4173 },
  build: {
    chunkSizeWarningLimit: 800,
    // rc.html: phone page that forwards a DJI remote to the game
    rolldownOptions: { input: { main: 'index.html', rc: 'rc.html' } },
  },
});
