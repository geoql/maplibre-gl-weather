import { defineConfig } from 'vite-plus';

export default defineConfig({
  build: {
    // maplibre-gl ships one prebuilt bundle that cannot be split further; the
    // limit sits just above that vendor floor so our own growth still warns.
    chunkSizeWarningLimit: 1100,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'maplibre-gl', test: /node_modules[\\/].*maplibre-gl/ },
          ],
        },
      },
    },
  },
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
});
